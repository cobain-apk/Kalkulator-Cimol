/**
 * Google Apps Script Proxy (Code.gs) — OCR Penjualan (Dretail Termik/Tablet & Z-Report Klikit)
 * Fallback model: gemini-3.5-flash-lite -> gemini-3.8-flash -> gemini-4-hydrogen -> gemini-helium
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
  'OCR kilat & presisi Dretail (struk termal & layar tablet Pratinjau Settlement) serta Z-Report Klikit. Foto sudah tegak lurus; tembus silau lampu/moiré, pertahankan BIG/SMALL/LARGE/BESAR/KECIL & kurung diskon (500) apa adanya. Salin utuh ---MODIFIER--- & sub-item bundling. Dilarang mengarang; buram = [CEK STRUK] & BLUR_WARNING: <bagian>.';
const OCR_PROMPT = [
  'Transkripsikan persis ke rawText per baris (newline asli, bukan "\\n").',
  '1. Header: outlet, alamat, OP, Sales Receipt, Total Customer, Report No/ReportNo, First Login, Start, End.',
  '2. Abaikan frame gelap layar & tombol UI (Pratinjau Settlement, RINGKASAN, X, Konfirmasi Settlement, label kosong Jumlah Uang/Selisih uang).',
  '3. Gabung menu 2 baris (CIMOL AY+AM, BE+EF, BO+JOT, MO+ZZA, MIX BOJO+T AYAM/BEEF/MOZZA, MIX MOZZ+A AYAM/BEEF) -> NAMA HARGA QTY SUBTOTAL; jaga urutan pasangan MIX apa adanya tanpa menukar rasa antarbaris.',
  '4. Blok wajib: Category:, ---MODIFIER--- s/d ---SUMMARY SALES--- (utuh Menu 1/2 & "-Cimol ..." persis ukuran Porsi Besar/Kecil, BIG/SMALL), SUMMARY SALES, METHOD OF PAYMENT, JENIS PEMESANAN, VOID, Cash In Cash Out.',
  '5. Multi-kolom: kiri->tengah->kanan sejajar baris; teliti digit 5/6/8/0 & kurung mis. DISCOUNT BILL (500) (ITEM SALES - DISCOUNT BILL == OMSET). Kosong/gelap: "".',
  '6. Buram: isi blurWarnings, reviewItems ("[CEK STRUK] ..."), BLUR_WARNING, needsReview:true.',
].join('\n');
const NOISE_RX = /^(Pratinjau\s+Settlement|RINGKASAN|X|Rp\.?|Jumlah Uang Tunai(\s+Rp)?|Selisih uang tunai(\s+Rp)?|Konfirmasi Settlement)$/i;

const props_ = () => PropertiesService.getScriptProperties();
const json_ = (p, c = 200) => ContentService.createTextOutput(JSON.stringify({ ok: c < 300, ...p })).setMimeType(ContentService.MimeType.JSON);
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
const uniq_ = (a = [], stripBlur = false) => [...new Set((Array.isArray(a) ? a : []).map(x => {
  const raw = typeof x === 'string' ? x.trim() : (x ? [x.rawName || x.name || x.label, x.reason || x.warning || x.note].filter(Boolean).join(' — ').trim() : '');
  return stripBlur ? raw.replace(/^BLUR_WARNING\s*:\s*/i, '').trim() : raw;
}).filter(Boolean))];
const buildCfg_ = (model, disableThinking, isFast) => {
  const cfg = { temperature: 0, maxOutputTokens: 8192, responseMimeType: 'application/json', responseSchema: SCHEMA };
  if (disableThinking) return cfg;
  if (/^gemini-2\.5/i.test(model)) cfg.thinkingConfig = { thinkingBudget: 0 };
  else if (/^gemini-3\.5/i.test(model) || (isFast && /^gemini-(?:3|4|helium)/i.test(model))) cfg.thinkingConfig = { thinkingLevel: 'MINIMAL' };
  else if (/^gemini-(?:3|4|helium)/i.test(model)) cfg.thinkingConfig = { thinkingLevel: 'LOW' };
  return cfg;
};

// <SYNC_NORMALIZER_RULES_START> — disinkronkan dengan src/utils/Normalizer/appsScriptTypoRules.ts
function fixTypos_(text) {
  let out = String(text || '')
    .replace(/\\r\\n|\\n/g, '\n')
    .replace(/\r\n/g, '\n')
    .replace(/\bDouble\s+N\s*\n+\s*geju\b/gi, 'Double Ngeju')
    .replace(/\bNgeju\s+Ay\s*\n+\s*am\b/gi, 'Ngeju Ayam')
    .replace(/\bNgeju\s+Be\s*\n+\s*ef\b/gi, 'Ngeju Beef')
    .replace(/\b(?:naeju|neu)\s+(?:ayam|avan)\b/gi, 'Ngeju Ayam')
    .replace(/\b(ngeju\s+ayam)\s+shall\b/gi, '$1 SMALL')
    .replace(/\bMIX\s+BOJO\s*\n+\s*T\s+(AYAM|BEEF|MOZZA)\b/gi, 'MIX BOJOT $1')
    .replace(/\bMIX\s+MOZZ\s*\n+\s*A\s+(AYAM|BEEF)\b/gi, 'MIX MOZZA $1')
    .replace(/\b(CIMOL\s+AY|CIMOL\s+BE|CIMOL\s+BO|CIMOL\s+MO)\s*\n+\s*(AM|EF|JOT|ZZA)\b/gi, (_, a, b) =>
      `${a}${b}`.replace(/\s+/g, ' ')
    )
    .replace(/\b(?:ctm[o0]l|cin[o0]l|cih[o0]l|cim[a4]l|c1m[o0]l|cl[o0]l|cim[l\]]|cm[o0]l)\b/gi, 'CIMOL')
    .replace(/\bCIMOL\s+MO77A\s+PORSJ\s+KECII\b/gi, 'CIMOL MOZZA PORSI KECIL')
    .replace(/\bMO77A\b|\bm[o0][z27]{2}a?\b/gi, 'MOZZA')
    .replace(/\bPORS[IJ1!]\b/gi, 'PORSI')
    .replace(/\bKEC[IJ1!]{2}\b/gi, 'KECIL')
    .replace(/\b(?:be5ar|8esar|bes4r)\b/gi, 'BESAR')
    .replace(/\b0jot\b/gi, 'BOJOT')
    .replace(/\bCIMOL\s+MOZARELLA\b/gi, 'CIMOL MOZZARELLA')
    .replace(/\bmix\s+bojot\s+mozza\s+t\s+(?=\d)/gi, 'MIX BOJOT MOZZA ')
    .replace(/\bmix\s+hv\s+a\s+ay\b/gi, 'MIX MOZZA AYAM')
    .replace(/\bkuah\s+kej(?=\s|$)/gi, 'KUAH KEJU')
    .replace(/\bcategory\s*:\s*(?:cim[o0]l|cih[o0]l|cimo\]|cin[o0\]]?)\s+fr[o0]z[e3]n\b/gi, 'Category: Cimol Frozen')
    .replace(/\bcim[o0]l\s+fr[o0]z[e3]n\b/gi, 'Cimol Frozen')
    .replace(/\bair\s+mineral(?:\s*600\s*ml)?\b/gi, 'Air Mineral 600 ML')
    .replace(/\bpaper\s*bag\b/gi, 'Paper Bag')
    .replace(/\bpaper\s*bowl(?:\s*\(\s*kuah\s*\))?\b/gi, 'Paper Bowl (Kuah)')
    .replace(/pratinjau\s+sett[i1l]e[mn]ent(?:[BF]E)?/gi, 'Pratinjau Settlement')
    .replace(/konf[i1l]rmas[i1l]\s+(?:sett\w*|sewt\w*)/gi, 'Konfirmasi Settlement')
    .replace(/\bsettlesent\b/gi, 'Settlement')
    .replace(/\b(?:gr|or|0r|qr)[\s_./-]*b[\s_./-]*ca\b/gi, 'QR BCA')
    .replace(/\btik\s*tok\s*(?:go|60|g0)\b|\btiktok\s*(?:60|g0)\b/gi, 'TIKTOK GO')
    .replace(/\b(?:gummary|sumnary|sunnmary|sunnare|s[uv][mn]{2,4}[ae]r[ye]?)\s*sales\b/gi, 'SUMMARY SALES')
    .replace(/\b(?:nethod|hethod|nethdd|hethd|methd|heh|[nm]eth[do]{2})\s*o[fe]\s*payment\b|\bheth\w*\s+yment\b/gi, 'METHOD OF PAYMENT')
    .replace(/j[ef]n[ti1l]s[\s_-]+pemesanan/gi, 'JENIS PEMESANAN')
    .replace(/\b(?:gw[o0]ss|gr[o0]ss|goss)\s*(?:s[ae3]l[e3]s[a-z]{0,2}|ses|shles|shes|wes|s[mn][gq][s5]|sags)\b/gi, 'GROSS SALES')
    .replace(/\b(?:[1il|]?tem|iten|iteh)\s*sales\b/gi, 'ITEM SALES')
    .replace(/\bdiscount\s*b(?:[il1]{1,3}|ry)\b,?/gi, 'DISCOUNT BILL')
    .replace(/\btota[l1\]\)!]?\s+qty\s+[i1l]?te[mnrs]\b/gi, 'Total Qty Item')
    .replace(/\btota[l1\]\)!]?\s+qty\b/gi, 'Total Qty')
    .replace(/\b(?:selis[i1l][nh]|selisth|sel1sih|selish|salish|sel1eth)\s+(?:u?ang|lang)\b/gi, 'Selisih Uang')
    .replace(/\b(?:jumlah|juslah|junlah|yuma)\s+(?:u?ang|lang)\b/gi, 'Jumlah Uang')
    .replace(/\b(?:tota[l1\]\)!]\s+(?:[o0][mn][sz]s?[e3s]{1,2}[t!]|met|set)|otal\s+set)\b/gi, 'Total Omset')
    .replace(/\btota[l1\]\)!]\s+settlement\s+c(?:ash|oon|ozi)\b/gi, 'Total Settlement Cash')
    .replace(/\breport\s*no\s*[:;]/gi, 'ReportNo :')
    .replace(/\b(?:take\s*away|takeaway)\b/gi, 'TAKE AWAY')
    .replace(/\bcash\b(?=\s+\d)/gi, 'CASH')
    .replace(/\b(?:eo)?v[o0][i1l]d\s+(b[i1l]{2,3}|[i1]?te[mnrs])\b/gi, (_, kind) =>
      /b/i.test(kind) ? 'Void Bill' : 'Void Item'
    )
    .replace(/\b(?:bunby|bumby|bunbu|bumbv|bumb0|burnbu|burbu|buby|bunbo|gumbu|bumpu)\b/gi, 'Bumbu')
    .replace(/\btop+ing\b/gi, 'Topping')
    .replace(/\bt[i1l]?d[a4]?k\s+p[a4]?k[a4]?[i1l!]?(?=\s|$|\d)/gi, 'Tidak Pakai')
    .replace(/\b[a4][s5][i1l]n\s+[pf]e[dg][a4]?[s5g9]?\b/gi, 'Asin Pedas')
    .replace(/\b(?:[eg]xtr[ae]|ekstra)\s+[pf]e[dg][a4]?[s5g9]?\b/gi, 'Extra Pedas')
    .replace(/\b(?:t?[a4][yv][a4]?[mnr]|[a4][yv][a4])\s+[b8][a4][wv][a4][mn]?[gq9]\b/gi, 'Ayam Bawang')
    .replace(/\b(?:[b8][a4]l[a4]d[o0qgda]|b[a4]l[a4]ao)\b/gi, 'Balado')
    .replace(/\b(?:[b8e][a4e]rb[e3]?q[uv]?e?|b[a4]rbe[qg][uv]?e?|b[a4]rb[e3]?[ck]u|b[a4]rbece|b[a4]rbque)\b/gi, 'Barbeque')
    .replace(/\b(?:j[a4]?g[uvo]n[gq]?|j[a4]gun|jong)\s+(?:[b8r][a4][kx][a4]?r?|[b8]kr)\b/gi, 'Jagung Bakar')
    .replace(/\b(?:[do][a4][uv][nm]|daum)\s+j[e3a]?r[uv][kx1l]?\b/gi, 'Daun Jeruk')
    .replace(/\b[b8][a4](?:[wv]|vv)[a4]?n[gq]\s+(?:put\s*[i1l]?h?|pth|fo)\s+g[o0]r[e3]?n?[gq9]?\b/gi, 'Bawang Putih Goreng')
    .replace(/\b[b8][a4](?:[wv]|vv)[a4]?n[gq]\s+put[i1l]h\s+grg\b/gi, 'Bawang Putih Goreng')
    .replace(/\b[b8][a4](?:[wv]|vv)[a4]?n[gq]\s+put\s+[i1l]?h?\b/gi, 'Bawang Putih')
    .replace(/\bl[ae]vel\s*pedas\b/gi, 'Level Pedas')
    .replace(/\b(?:co-)?ll?v\.?\s*(\d)\b/gi, 'Lv $1');

  return out
    .split('\n')
    .map(l => {
      const s = l.replace(/\s{2,}/g, ' ').trim();
      if (!s || NOISE_RX.test(s)) return '';
      if (/Report\s*No|\d{1,2}:\d{2}/i.test(s)) return s;
      return s
        .replace(/\b(\d{1,3})\s+(\d{3})(?=\s+(\d{3})(?:\s|$|\|))/g, '$1.$2')
        .replace(/\b(\d{1,3})\s+(\d{3})(?=\s|$|\|)/g, '$1.$2');
    })
    .filter(Boolean)
    .join('\n');
}
// <SYNC_NORMALIZER_RULES_END>

function parseSalvage_(text) {
  const c = String(text || '').trim().replace(/^```json\s*|\s*```$/gi, '').trim();
  if (!c) return null;
  try {
    return { parsed: JSON.parse(c), salvaged: false };
  } catch (_) {
    const m = /"rawText"\s*:\s*"((?:\\.|[^"\\])*)/.exec(c);
    if (!m) return null;
    const partial = m[1]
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
  const reqT0 = Date.now();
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

    const skipModCheck = Boolean(b.isPartialBatch || b.partialBatch || b.skipModifierCheck);
    const prompt =
      ((b.prompt && String(b.prompt).trim())
        ? b.prompt.trim() + '\nWAJIB sertakan penuh ---MODIFIER--- s/d ---SUMMARY SALES--- (bundling Menu 1/2 & sub-item terpisah, pertahankan BIG/SMALL).'
        : OCR_PROMPT) + (imgs.length > 1 ? '\nPisahkan tiap foto dengan [Foto 1], [Foto 2], dst.' : '');
    const parts = [{ text: prompt }];
    imgs.forEach((f, i) => {
      if (imgs.length > 1) parts.push({ text: 'Foto ' + (i + 1) + ':' });
      parts.push({ inlineData: { mimeType: f.mimeType, data: f.data } });
    });

    const isFast = ep === '/api/ocr-sales-fast';
    const models = getModels_(), attempts = [], badKeys = {};
    let lastStatus = 502, lastError = 'Semua model fallback gagal merespons';

    outer: for (const model of models) {
      let stripThinking = false;
      for (let ki = 0; ki < keys.length; ki++) {
        if (badKeys[ki]) continue;
        if (Date.now() - reqT0 > 24000) {
          lastStatus = 504;
          lastError = 'Batas waktu proxy Apps Script hampir habis saat fallback model.';
          break outer;
        }
        const t0 = Date.now();
        const cfg = buildCfg_(model, stripThinking, isFast);
        const retryMode = stripThinking ? 'no-thinking' : undefined;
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
            attempts.push({ model, keySlot: ki + 1, retry: retryMode, status: code, finishReason: fin, durationMs: dur });
            if (!out) { lastStatus = 422; lastError = 'Model mengembalikan hasil kosong.'; continue; }

            const hit = parseSalvage_(out);
            if (!hit) { lastStatus = 502; lastError = 'Respons OCR tidak dapat di-parse.'; continue; }

            const rawText = fixTypos_(String((hit.parsed && hit.parsed.rawText) || '').trim());
            const lines = rawText.split('\n').map(s => s.trim());
            const missingMod = !skipModCheck && /shift report settlement/i.test(rawText) && !/modifier/i.test(rawText);
            const trunc = fin === 'MAX_TOKENS' || hit.salvaged || missingMod;
            const bw = uniq_([
              ...uniq_(hit.parsed.blurWarnings, true),
              ...lines.filter(l => /^BLUR_WARNING\s*:/i.test(l)).map(l => l.replace(/^BLUR_WARNING\s*:\s*/i, '').trim()),
              ...(fin === 'MAX_TOKENS' || hit.salvaged ? ['Hasil OCR terpotong (MAX_TOKENS).'] : []),
              ...(missingMod ? ['Blok MODIFIER tidak terbaca/terpotong'] : []),
            ], true);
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
          attempts.push({ model, keySlot: ki + 1, retry: retryMode, status: code, durationMs: dur, error: lastError });
          if (code === 400 && cfg.thinkingConfig && !stripThinking && /thinking/i.test(lastError)) {
            stripThinking = true;
            ki -= 1;
            continue;
          }
          if (code === 401 || code === 403) {
            badKeys[ki] = true;
            if (Object.keys(badKeys).length >= keys.length) break outer;
            continue;
          }
          if (code === 404) break;
        } catch (err) {
          lastStatus = 502;
          lastError = String((err && err.message) || err);
          attempts.push({ model, keySlot: ki + 1, retry: retryMode, status: 0, durationMs: Date.now() - t0, error: lastError });
        }
      }
    }
    return json_({ error: lastError, attempts }, lastStatus || 502);
  } catch (err) {
    return json_({ error: String((err && err.message) || err) }, 500);
  }
}
