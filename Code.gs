/**
 * Google Apps Script Web App Proxy (Code.gs) — Kalkulator Cimol Bojot AA
 *
 * Sinkronisasi penuh dengan model fallback Gemini:
 * - gemini-3.5-flash-lite, gemini-3.8-flash, gemini-4-hydrogen, gemini-helium
 * - Khusus melayani OCR Penjualan online: Struk Dretail & Z-Report Klikit (foto & PDF)
 */

const DEFAULT_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-helium'];
const SCHEMA = {
  type: 'OBJECT',
  properties: {
    rawText: { type: 'STRING' },
    needsReview: { type: 'BOOLEAN' },
    blurWarnings: { type: 'ARRAY', items: { type: 'STRING' } },
    reviewItems: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['rawText'],
};
const SYS_OCR =
  'OCR cepat & presisi Shift Report Settlement Dretail & Z-Report Klikit (foto/PDF). Orientasi otomatis (0°,-90°,+90°,180°). Salin utuh ---MODIFIER--- & sub-item bundling. Dilarang mengarang; buram = [CEK STRUK] & BLUR_WARNING: <bagian>.';
const OCR_PROMPT = [
  'Transkripsikan ke rawText per baris (newline asli, bukan "\\n").',
  '1. Header: outlet, alamat, OP, Sales Receipt, Total Customer, Report No/ReportNo, First Login, Start, End.',
  '2. Gabung menu 2 baris (CIMOL AY+AM, BE+EF, BO+JOT, MO+ZZA, MIX BOJO+T, MIX MOZZ+A) -> NAMA_MENU HARGA QTY SUBTOTAL.',
  '3. Blok: Category:, MODIFIER:, SUMMARY SALES:, METHOD OF PAYMENT:, JENIS PEMESANAN:, VOID:, Total Qty Item Penjualan, Cash In Cash Out:.',
  '4. WAJIB utuh ---MODIFIER--- s/d ---SUMMARY SALES--- (Double Ngeju, Ngeju Ayam/Beef SMALL, Double Creamy Menu 1/2 & "-Cimol ..." terpisah).',
  '5. Multi-kolom: kiri->tengah->kanan; teliti 6/8, 5/8, 0/6/8 (ITEM SALES - DISCOUNT BILL == OMSET). Z-Report: 1 baris/item. Kosong/gelap: "".',
  '6. Buram: blurWarnings, reviewItems ("[CEK STRUK] ..."), BLUR_WARNING, needsReview:true.',
].join('\n');
const NOISE_RX = /^(RINGKASAN|X|Jumlah Uang Tunai(\s+Rp)?|Selisih uang tunai(\s+Rp)?|Konfirmasi Settlement)$/i;

const props_ = () => PropertiesService.getScriptProperties();
const json_ = (p, c = 200) => ContentService.createTextOutput(JSON.stringify({ ok: c < 300, status: c, ...p })).setMimeType(ContentService.MimeType.JSON);
const getModels_ = () => {
  const m = (props_().getProperty('GEMINI_MODELS') || '').split(/[\r\n,;]+/).map(s => s.trim()).filter(Boolean);
  return m.length ? m : DEFAULT_MODELS;
};
const getKeys_ = (k = {}) => {
  const p = props_(), out = [];
  [
    k.primaryApiKey, k.geminiApiKey,
    p.getProperty('GEMINI_API_KEY'), p.getProperty('GEMINI_BACKUP_API_KEY'), p.getProperty('BACKUP_GEMINI_API_KEY'),
    k.backupApiKey, ...(p.getProperty('GEMINI_API_KEYS') || '').split(/[\r\n,;]+/),
  ].forEach(v => {
    const t = typeof v === 'string' ? v.trim() : '';
    if (t && !out.includes(t)) out.push(t);
  });
  return out;
};
const mime_ = (m, s) =>
  (m && (m.startsWith('image/') || m === 'application/pdf')
    ? m
    : /^data:application\/pdf/i.test(s)
      ? 'application/pdf'
      : ((/^data:(image\/[a-zA-Z0-9+.-]+);base64,/i.exec(s) || [])[1] || 'image/jpeg')).toLowerCase();
const uniq_ = (a = []) => [...new Set((Array.isArray(a) ? a : []).map(x =>
  typeof x === 'string' ? x.trim() : (x ? [x.rawName || x.name || x.label, x.reason || x.warning || x.note].filter(Boolean).join(' — ').trim() : '')
).filter(Boolean))];

function fixTypos_(text) {
  let out = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\bDouble\s+N\s*\n+\s*geju\b/gi, 'Double Ngeju')
    .replace(/\bCIMOL\s+MO77A\s+PORSJ\s+KECII\b/gi, 'CIMOL MOZZA PORSI KECIL')
    .replace(/\bCIMOL\s+MOZARELLA\b/gi, 'CIMOL MOZZARELLA')
    .replace(/\bMIX\s+BOJO\s*\n+\s*T\s+(BEEF|MOZZA)\b/gi, 'MIX BOJOT $1')
    .replace(/\bMIX\s+MOZZ\s*\n+\s*A\s+AYAM\b/gi, 'MIX MOZZA AYAM')
    .replace(/\b(CIMOL\s+AY|CIMOL\s+BE|CIMOL\s+BO|CIMOL\s+MO)\s*\n+\s*(AM|EF|JOT|ZZA)\b/gi, (_, a, b) =>
      `${a}${b}`.replace(/\s+/g, ' ')
    );

  return out
    .split('\n')
    .map(l => {
      const s = l.replace(/\s{2,}/g, ' ').trim();
      if (!s || NOISE_RX.test(s)) return '';
      return /Report\s*No|\d{1,2}:\d{2}/i.test(s) ? s : s.replace(/\b(\d{1,3})\s+(\d{3})(?=\s|$|\|)/g, '$1.$2');
    })
    .filter(Boolean)
    .join('\n');
}

function parseSalvage_(text) {
  const c = String(text || '').trim().replace(/^```json\s*|\s*```$/gi, '').trim();
  if (!c) return null;
  try {
    return { parsed: JSON.parse(c), salvaged: false };
  } catch (_) {
    const m = /"rawText"\s*:\s*"([\s\S]*)/.exec(c);
    if (!m) return null;
    const partial = m[1]
      .replace(/"\s*\}?\s*$/, '')
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
    return { parsed: { rawText: partial, needsReview: true, blurWarnings: ['Hasil OCR terpotong (MAX_TOKENS).'] }, salvaged: true };
  }
}

function doGet() {
  const k = getKeys_().length > 0;
  return json_({
    service: 'hitung-cimol-ocr-proxy',
    geminiConfigured: k,
    hasApiKey: k,
    models: getModels_(),
    supportedEndpoints: ['/api/ocr-sales', '/api/ocr-sales-fast', '/api/health'],
  });
}

function doPost(e) {
  try {
    const b = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const ep = ('/' + String(b.endpoint || b.route || '/api/ocr-sales').replace(/^\.?\/?/, ''))
      .replace(/^\/(?!api\/)/, '/api/')
      .replace(/\/+$/, '')
      .toLowerCase();
    if (ep === '/api/health') return doGet();
    if (ep !== '/api/ocr-sales' && ep !== '/api/ocr-sales-fast') return json_({ error: 'Endpoint tidak dikenal: ' + ep }, 404);

    const keys = getKeys_(b.apiKeys);
    if (!keys.length) return json_({ error: 'GEMINI_API_KEY belum diatur.' }, 503);

    const imgs = (Array.isArray(b.images) && b.images.length ? b.images : [b])
      .map(it => {
        const r = (it && (it.imageBase64 || it.base64)) || '';
        return { mimeType: mime_((it && it.mimeType) || b.mimeType, r), data: String(r).replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '') };
      })
      .filter(f => f.data.length >= 16);
    if (!imgs.length) return json_({ error: 'NO_IMAGE' }, 400);

    const prompt =
      ((b.prompt && String(b.prompt).trim())
        ? b.prompt.trim() + '\nWAJIB sertakan penuh ---MODIFIER--- s/d ---SUMMARY SALES--- (bundling Menu 1/2 & sub-item terpisah).'
        : OCR_PROMPT) + (imgs.length > 1 ? '\nPisahkan tiap foto dengan [Foto 1], [Foto 2], dst.' : '');
    const parts = [{ text: prompt }];
    imgs.forEach((f, i) => {
      if (imgs.length > 1) parts.push({ text: 'Foto ' + (i + 1) + ':' });
      parts.push({ inlineData: { mimeType: f.mimeType, data: f.data } });
    });

    const models = getModels_(), attempts = [];
    let lastStatus = 502, lastError = 'Semua model fallback gagal merespons';

    for (const model of models) {
      for (let ki = 0; ki < keys.length; ki++) {
        const t0 = Date.now();
        const cfg = { temperature: 0, maxOutputTokens: 8192, responseMimeType: 'application/json', responseSchema: SCHEMA };
        if (/^gemini-2\.5-flash/i.test(model)) cfg.thinkingConfig = { thinkingBudget: 0 };
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(keys[ki])}`;
          const res = UrlFetchApp.fetch(url, {
            method: 'post',
            contentType: 'application/json',
            muteHttpExceptions: true,
            payload: JSON.stringify({ systemInstruction: { parts: [{ text: SYS_OCR }] }, contents: [{ role: 'user', parts }], generationConfig: cfg }),
          });
          const code = res.getResponseCode(), raw = res.getContentText() || '', dur = Date.now() - t0;
          if (code >= 200 && code < 300) {
            const j = JSON.parse(raw), c = j.candidates && j.candidates[0], fin = (c && c.finishReason) || 'STOP';
            const out = ((c && c.content && c.content.parts) || []).map(p => p.text || '').join('\n').trim();
            attempts.push({ model, keySlot: ki + 1, status: code, finishReason: fin, durationMs: dur });
            if (!out) { lastStatus = 422; lastError = 'Model mengembalikan hasil kosong.'; continue; }

            const hit = parseSalvage_(out);
            if (!hit) { lastStatus = 502; lastError = 'Respons OCR tidak dapat di-parse.'; continue; }

            const rawText = fixTypos_(String((hit.parsed && hit.parsed.rawText) || '').trim());
            const lines = rawText.split('\n').map(s => s.trim());
            const missingMod = /shift report settlement/i.test(rawText) && !/modifier/i.test(rawText);
            const trunc = fin === 'MAX_TOKENS' || hit.salvaged || missingMod;
            const bw = uniq_([
              ...uniq_(hit.parsed.blurWarnings),
              ...lines.filter(l => /^BLUR_WARNING\s*:/i.test(l)).map(l => l.replace(/^BLUR_WARNING\s*:\s*/i, '').trim()),
              ...(fin === 'MAX_TOKENS' || hit.salvaged ? ['Hasil OCR terpotong (MAX_TOKENS).'] : []),
              ...(missingMod ? ['Blok MODIFIER tidak terbaca/terpotong'] : []),
            ]);
            const ri = uniq_([...uniq_(hit.parsed.reviewItems), ...lines.filter(l => /\[CEK STRUK\]/i.test(l))]);

            if (!rawText || rawText.replace(/[^A-Za-z0-9]/g, '').length < 3) {
              return json_({ error: 'Teks struk/Z-Report tidak terbaca.', model, rawText: '', data: '', text: '', needsReview: true, blurWarnings: bw, reviewItems: ri, finishReason: fin, truncated: trunc, attempts }, 422);
            }
            return json_({
              model, data: rawText, rawText, text: rawText,
              needsReview: Boolean(hit.parsed.needsReview || trunc || bw.length || ri.length),
              blurWarnings: bw, reviewItems: ri, finishReason: fin, truncated: trunc, attempts,
            });
          }
          lastStatus = code;
          lastError = (() => {
            try { return JSON.parse(raw).error.message || raw.slice(0, 240); } catch (_) { return raw.slice(0, 240) || `HTTP ${code}`; }
          })();
          attempts.push({ model, keySlot: ki + 1, status: code, durationMs: dur, error: lastError });
          if (code === 401 || code === 403 || code === 404) break;
        } catch (err) {
          lastStatus = 502;
          lastError = String((err && err.message) || err);
          attempts.push({ model, keySlot: ki + 1, status: 0, durationMs: Date.now() - t0, error: lastError });
        }
      }
    }
    return json_({ error: lastError, attempts }, lastStatus || 502);
  } catch (err) {
    return json_({ error: String((err && err.message) || err) }, 500);
  }
}
