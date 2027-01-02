import 'dotenv/config';
import express from 'express';
import path from 'path';
import {fileURLToPath} from 'url';
import {GoogleGenAI, ThinkingLevel, Type} from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveListenPort(): number {
  const idx = process.argv.indexOf('--port');
  if (idx !== -1 && process.argv[idx + 1]) {
    const cliPort = Number(process.argv[idx + 1]);
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  const eqArg = process.argv.find((a) => /^--port=\d+$/.test(a));
  if (eqArg) {
    const cliPort = Number(eqArg.split('=')[1]);
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  const envPort = Number(process.env.PORT);
  if (Number.isFinite(envPort) && envPort > 0 && envPort !== 8080) {
    return envPort;
  }
  return 3000;
}

const PORT = resolveListenPort();

interface ApiKeysPayload {
  primaryApiKey?: string;
  geminiApiKey?: string;
  backupApiKey?: string;
}

function createGenAIClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function resolveCandidateApiKeys(apiKeys?: ApiKeysPayload): string[] {
  const candidates: string[] = [];
  const addKey = (val?: string) => {
    const cleaned = typeof val === 'string' ? val.trim() : '';
    if (cleaned && !candidates.includes(cleaned)) {
      candidates.push(cleaned);
    }
  };
  const customPrimary =
    typeof apiKeys?.primaryApiKey === 'string' ? apiKeys.primaryApiKey.trim() : '';
  const legacyGemini =
    typeof apiKeys?.geminiApiKey === 'string' ? apiKeys.geminiApiKey.trim() : '';
  const customBackup =
    typeof apiKeys?.backupApiKey === 'string' ? apiKeys.backupApiKey.trim() : '';
  const envKey = process.env.GEMINI_API_KEY?.trim() ?? '';
  const envBackup = process.env.GEMINI_BACKUP_API_KEY?.trim() ?? '';

  if (customPrimary || legacyGemini) {
    addKey(customPrimary);
    addKey(legacyGemini);
    addKey(envKey);
    addKey(envBackup);
    addKey(customBackup);
  } else {
    addKey(envKey);
    addKey(envBackup);
    addKey(customBackup);
  }
  return candidates;
}

const DEFAULT_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-4-hydrogen',
  'gemini-helium',
] as const;
const PRIMARY_MODEL = DEFAULT_MODELS[0];

function getConfiguredModels(): string[] {
  const envModels = (process.env.GEMINI_MODELS || '')
    .split(/[\r\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return envModels.length > 0 ? envModels : [...DEFAULT_MODELS];
}

interface OcrAttemptEntry {
  model: string;
  keySlot: number;
  status: number;
  finishReason?: string;
  durationMs: number;
  error?: string;
}

function extractErrorDetails(error: unknown): {statusCode: number; rawMessage: string} {
  const rawMessage = error instanceof Error ? error.message : String(error ?? '');
  const obj = error as {status?: unknown; code?: unknown} | null;
  let statusCode =
    typeof obj?.status === 'number'
      ? obj.status
      : typeof obj?.code === 'number'
        ? obj.code
        : 500;

  if (
    statusCode === 500 &&
    (rawMessage.includes('"code":429') ||
      rawMessage.includes('RESOURCE_EXHAUSTED') ||
      rawMessage.includes('Quota exceeded'))
  ) {
    statusCode = 429;
  } else if (
    statusCode === 500 &&
    (rawMessage.includes('"code":403') || rawMessage.includes('PERMISSION_DENIED'))
  ) {
    statusCode = 403;
  } else if (
    statusCode === 500 &&
    (rawMessage.includes('"code":400') || rawMessage.includes('API_KEY_INVALID'))
  ) {
    statusCode = 400;
  } else if (
    statusCode === 500 &&
    (rawMessage.includes('"code":404') || rawMessage.includes('NOT_FOUND'))
  ) {
    statusCode = 404;
  }

  return {statusCode, rawMessage};
}

function formatGeminiUserError(error: unknown, fallbackMessage: string): {
  statusCode: number;
  message: string;
} {
  const {statusCode, rawMessage} = extractErrorDetails(error);

  if (statusCode === 429 || rawMessage.includes('RESOURCE_EXHAUSTED')) {
    return {
      statusCode: 429,
      message:
        'Kuota Gemini API habis atau mencapai batas limit. Tunggu beberapa saat untuk reset kuota atau periksa kuota GEMINI_API_KEY di server/proxy Gemini.',
    };
  }
  if (
    statusCode === 403 ||
    rawMessage.includes('PERMISSION_DENIED') ||
    rawMessage.includes('API_KEY_INVALID')
  ) {
    return {
      statusCode: statusCode === 400 ? 400 : 403,
      message:
        'API key Gemini tidak valid atau belum memiliki izin. Periksa GEMINI_API_KEY di environment server/proxy Gemini.',
    };
  }
  if (statusCode === 404 || rawMessage.includes('NOT_FOUND')) {
    return {
      statusCode: 404,
      message: 'Model Gemini tidak ditemukan atau sedang tidak tersedia.',
    };
  }
  if (statusCode === 503 || statusCode === 504 || rawMessage.includes('UNAVAILABLE')) {
    return {
      statusCode: statusCode === 504 ? 504 : 503,
      message:
        'Server Gemini sedang sibuk sementara (503). Silakan tunggu beberapa detik lalu coba lagi.',
    };
  }
  if (rawMessage.includes('GEMINI_API_KEY')) {
    return {
      statusCode: 503,
      message: rawMessage,
    };
  }
  return {
    statusCode: statusCode >= 400 && statusCode < 600 ? statusCode : 500,
    message: fallbackMessage,
  };
}

const SALES_FAST_OCR_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    rawText: {type: Type.STRING},
    needsReview: {type: Type.BOOLEAN},
    blurWarnings: {type: Type.ARRAY, items: {type: Type.STRING}},
    reviewItems: {type: Type.ARRAY, items: {type: Type.STRING}},
  },
  required: ['rawText'],
};

const FAST_SALES_OCR_SYSTEM_INSTRUCTION =
  'OCR kilat & presisi Dretail (struk termal & layar tablet Pratinjau Settlement) serta Z-Report Klikit. Foto sudah tegak lurus; tembus silau lampu/moiré, pertahankan BIG/SMALL/LARGE/BESAR/KECIL & kurung diskon (500) apa adanya. Salin utuh ---MODIFIER--- & sub-item bundling. Dilarang mengarang; buram = [CEK STRUK] & BLUR_WARNING: <bagian>.';

const FAST_SALES_OCR_BASE_PROMPT = [
  'Transkripsikan persis ke rawText per baris (newline asli, bukan "\\n").',
  '1. Header: outlet, alamat, OP, Sales Receipt, Total Customer, Report No/ReportNo, First Login, Start, End.',
  '2. Abaikan frame gelap layar & tombol UI (Pratinjau Settlement, RINGKASAN, X, Konfirmasi Settlement, label kosong Jumlah Uang/Selisih uang).',
  '3. Gabung menu 2 baris (CIMOL AY+AM, BE+EF, BO+JOT, MO+ZZA, MIX BOJO+T AYAM/BEEF/MOZZA, MIX MOZZ+A AYAM/BEEF) -> NAMA HARGA QTY SUBTOTAL; jaga urutan pasangan MIX apa adanya tanpa menukar rasa antarbaris.',
  '4. Blok wajib: Category:, ---MODIFIER--- s/d ---SUMMARY SALES--- (utuh Menu 1/2 & "-Cimol ..." persis ukuran Porsi Besar/Kecil, BIG/SMALL), SUMMARY SALES, METHOD OF PAYMENT, JENIS PEMESANAN, VOID, Cash In Cash Out.',
  '5. Multi-kolom: kiri->tengah->kanan sejajar baris; teliti digit 5/6/8/0 & kurung mis. DISCOUNT BILL (500) (ITEM SALES - DISCOUNT BILL == OMSET). Kosong/gelap: "".',
  '6. Buram: isi blurWarnings, reviewItems ("[CEK STRUK] ..."), BLUR_WARNING, needsReview:true.',
].join('\n');

const OCR_NOISE_RX =
  /^(Pratinjau\s+Settlement|RINGKASAN|X|Rp\.?|Jumlah Uang Tunai(\s+Rp)?|Selisih uang tunai(\s+Rp)?|Konfirmasi Settlement)$/i;

function buildFastSalesOcrPrompt(photoCount: number, customPrompt?: string): string {
  const base =
    customPrompt && customPrompt.trim()
      ? `${customPrompt.trim()}\nWAJIB sertakan penuh ---MODIFIER--- s/d ---SUMMARY SALES--- (bundling Menu 1/2 & sub-item terpisah, pertahankan BIG/SMALL).`
      : FAST_SALES_OCR_BASE_PROMPT;
  return base + (photoCount > 1 ? '\nPisahkan tiap foto dengan [Foto 1], [Foto 2], dst.' : '');
}

function normalizeUniqueStrings(input: unknown, stripBlurPrefix = false): string[] {
  if (!Array.isArray(input)) return [];
  const out = new Set<string>();
  for (const item of input) {
    let text = '';
    if (typeof item === 'string') {
      text = item.trim();
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      text = [rec.rawName ?? rec.name ?? rec.label, rec.reason ?? rec.warning ?? rec.note]
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .map((v) => v.trim())
        .join(' — ')
        .trim();
    }
    if (stripBlurPrefix) {
      text = text.replace(/^BLUR_WARNING\s*:\s*/i, '').trim();
    }
    if (text) out.add(text);
  }
  return [...out];
}

// <SYNC_NORMALIZER_RULES_START> — disinkronkan dengan Code.gs & src/utils/Normalizer/appsScriptTypoRules.ts
function fixOcrTypos(text: string): string {
  const out = String(text || '')
    .replace(/\\r\\n|\\n/g, '\n')
    .replace(/\r\n/g, '\n')
    .replace(/\bDouble\s+N\s*\n+\s*geju\b/gi, 'Double Ngeju')
    .replace(/\bNgeju\s+Ay\s*\n+\s*am\b/gi, 'Ngeju Ayam')
    .replace(/\bNgeju\s+Be\s*\n+\s*ef\b/gi, 'Ngeju Beef')
    .replace(/\b(?:naeju|neu)\s+(?:ayam|avan)\b/gi, 'Ngeju Ayam')
    .replace(/\b(ngeju\s+ayam)\s+shall\b/gi, '$1 SMALL')
    .replace(/\bMIX\s+BOJO\s*\n+\s*T\s+(AYAM|BEEF|MOZZA)\b/gi, 'MIX BOJOT $1')
    .replace(/\bMIX\s+MOZZ\s*\n+\s*A\s+(AYAM|BEEF)\b/gi, 'MIX MOZZA $1')
    .replace(
      /\b(CIMOL\s+AY|CIMOL\s+BE|CIMOL\s+BO|CIMOL\s+MO)\s*\n+\s*(AM|EF|JOT|ZZA)\b/gi,
      (_, a: string, b: string) => `${a}${b}`.replace(/\s+/g, ' '),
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
    .replace(/\b(?:eo)?v[o0][i1l]d\s+(b[i1l]{2,3}|[i1]?te[mnrs])\b/gi, (_, kind: string) =>
      /b/i.test(kind) ? 'Void Bill' : 'Void Item',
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
    .map((line) => {
      const s = line.replace(/\s{2,}/g, ' ').trim();
      if (!s || OCR_NOISE_RX.test(s)) return '';
      if (/Report\s*No|\d{1,2}:\d{2}/i.test(s)) return s;
      return s
        .replace(/\b(\d{1,3})\s+(\d{3})(?=\s+(\d{3})(?:\s|$|\|))/g, '$1.$2')
        .replace(/\b(\d{1,3})\s+(\d{3})(?=\s|$|\|)/g, '$1.$2');
    })
    .filter(Boolean)
    .join('\n');
}
// <SYNC_NORMALIZER_RULES_END>

interface ParsedOcrPayload {
  rawText?: unknown;
  needsReview?: unknown;
  blurWarnings?: unknown;
  reviewItems?: unknown;
}

function parseOcrResponseWithSalvage(
  text: string,
): {parsed: ParsedOcrPayload; salvaged: boolean} | null {
  const clean = String(text || '')
    .trim()
    .replace(/^```json\s*|\s*```$/gi, '')
    .trim();
  if (!clean) return null;
  try {
    return {parsed: JSON.parse(clean) as ParsedOcrPayload, salvaged: false};
  } catch {
    const match = /"rawText"\s*:\s*"((?:\\.|[^"\\])*)/.exec(clean);
    if (!match) return null;
    const partial = match[1]
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
    return {
      parsed: {
        rawText: partial,
        needsReview: true,
        blurWarnings: ['Hasil OCR terpotong (MAX_TOKENS).'],
      },
      salvaged: true,
    };
  }
}

function resolveAllowedMime(rawMime?: string, rawDataUrl?: string): string {
  const candidate =
    rawMime && (rawMime.startsWith('image/') || rawMime === 'application/pdf')
      ? rawMime
      : typeof rawDataUrl === 'string' && /^data:application\/pdf/i.test(rawDataUrl)
        ? 'application/pdf'
        : (/^data:(image\/[a-zA-Z0-9+.-]+);base64,/i.exec(rawDataUrl || '') || [])[1] ||
          'image/jpeg';
  return candidate.toLowerCase();
}

async function generateOcrWithModelAndKeyFallback(
  apiKeys: ApiKeysPayload | undefined,
  contents: Array<Record<string, unknown>>,
  skipModifierCheck = false,
  isFast = false,
): Promise<
  | {
      ok: true;
      model: string;
      rawText: string;
      needsReview: boolean;
      blurWarnings: string[];
      reviewItems: string[];
      finishReason: string;
      truncated: boolean;
      attempts: OcrAttemptEntry[];
    }
  | {
      ok: false;
      statusCode: number;
      error: string;
      model?: string;
      needsReview?: boolean;
      blurWarnings?: string[];
      reviewItems?: string[];
      finishReason?: string;
      truncated?: boolean;
      attempts: OcrAttemptEntry[];
    }
> {
  const keys = resolveCandidateApiKeys(apiKeys);
  if (keys.length === 0) {
    return {
      ok: false,
      statusCode: 503,
      error: 'GEMINI_API_KEY belum diatur.',
      attempts: [],
    };
  }

  const models = getConfiguredModels();
  const attempts: OcrAttemptEntry[] = [];
  const badKeys = new Set<number>();
  const reqT0 = Date.now();
  let lastStatus = 502;
  let lastError = 'Semua model fallback gagal merespons';

  outer: for (const model of models) {
    let stripThinking = false;
    for (let ki = 0; ki < keys.length; ki++) {
      if (badKeys.has(ki)) continue;
      if (Date.now() - reqT0 > 24_000) {
        lastStatus = 504;
        lastError = 'Batas waktu server OCR hampir habis saat fallback model.';
        break outer;
      }
      const t0 = Date.now();
      const ai = createGenAIClient(keys[ki]);
      const thinkingConfig = stripThinking
        ? undefined
        : /^gemini-2\.5/i.test(model)
          ? {thinkingBudget: 0}
          : /^gemini-3\.5/i.test(model) || (isFast && /^gemini-(?:3|4|helium)/i.test(model))
            ? {thinkingLevel: ThinkingLevel.MINIMAL}
            : /^gemini-(?:3|4|helium)/i.test(model)
              ? {thinkingLevel: ThinkingLevel.LOW}
              : undefined;
      try {
        const response = await ai.models.generateContent({
          model,
          contents: [{role: 'user', parts: contents}] as Parameters<
            typeof ai.models.generateContent
          >[0]['contents'],
          config: {
            systemInstruction: FAST_SALES_OCR_SYSTEM_INSTRUCTION,
            temperature: 0,
            maxOutputTokens: 8192,
            responseMimeType: 'application/json',
            responseSchema: SALES_FAST_OCR_SCHEMA,
            ...(thinkingConfig ? {thinkingConfig} : {}),
          },
        });
        const dur = Date.now() - t0;
        const finishReason =
          (response.candidates?.[0]?.finishReason as string | undefined) || 'STOP';
        const out = (response.text ?? '').trim();
        attempts.push({model, keySlot: ki + 1, status: 200, finishReason, durationMs: dur});

        if (!out) {
          lastStatus = 422;
          lastError = 'Model mengembalikan hasil kosong.';
          continue;
        }

        const hit = parseOcrResponseWithSalvage(out);
        if (!hit) {
          lastStatus = 502;
          lastError = 'Respons OCR tidak dapat di-parse.';
          continue;
        }

        const rawText = fixOcrTypos(
          typeof hit.parsed.rawText === 'string' ? hit.parsed.rawText.trim() : '',
        );
        const lines = rawText.split('\n').map((s) => s.trim());
        const missingMod =
          !skipModifierCheck &&
          /shift report settlement/i.test(rawText) &&
          !/modifier/i.test(rawText);
        const truncated = finishReason === 'MAX_TOKENS' || hit.salvaged || missingMod;
        const blurWarnings = normalizeUniqueStrings(
          [
            ...normalizeUniqueStrings(hit.parsed.blurWarnings, true),
            ...lines
              .filter((l) => /^BLUR_WARNING\s*:/i.test(l))
              .map((l) => l.replace(/^BLUR_WARNING\s*:\s*/i, '').trim()),
            ...(finishReason === 'MAX_TOKENS' || hit.salvaged
              ? ['Hasil OCR terpotong (MAX_TOKENS).']
              : []),
            ...(missingMod ? ['Blok MODIFIER tidak terbaca/terpotong'] : []),
          ],
          true,
        );
        const reviewItems = normalizeUniqueStrings([
          ...normalizeUniqueStrings(hit.parsed.reviewItems),
          ...lines.filter((l) => /\[CEK STRUK\]/i.test(l)),
        ]);

        if (!rawText || rawText.replace(/[^A-Za-z0-9]/g, '').length < 3) {
          return {
            ok: false,
            statusCode: 422,
            error: 'Teks struk/Z-Report tidak terbaca.',
            model,
            needsReview: true,
            blurWarnings,
            reviewItems,
            finishReason,
            truncated,
            attempts,
          };
        }

        return {
          ok: true,
          model,
          rawText,
          needsReview: Boolean(
            hit.parsed.needsReview || truncated || blurWarnings.length || reviewItems.length,
          ),
          blurWarnings,
          reviewItems,
          finishReason,
          truncated,
          attempts,
        };
      } catch (err) {
        const dur = Date.now() - t0;
        const {statusCode, rawMessage} = extractErrorDetails(err);
        lastStatus = statusCode >= 400 && statusCode < 600 ? statusCode : 502;
        lastError = rawMessage.slice(0, 240) || `HTTP ${lastStatus}`;
        attempts.push({model, keySlot: ki + 1, status: lastStatus, durationMs: dur, error: lastError});
        if (lastStatus === 400 && thinkingConfig && !stripThinking && /thinking/i.test(lastError)) {
          stripThinking = true;
          ki -= 1;
          continue;
        }
        if (lastStatus === 401 || lastStatus === 403) {
          badKeys.add(ki);
          if (badKeys.size >= keys.length) break outer;
          continue;
        }
        if (lastStatus === 404) break;
      }
    }
  }

  return {
    ok: false,
    statusCode: lastStatus || 502,
    error: lastError,
    attempts,
  };
}

async function handleOcrSalesRequest(req: express.Request, res: express.Response) {
  try {
    if (!req.body || typeof req.body !== 'object') {
      res.status(400).json({ok: false, error: 'Payload permintaan tidak valid.'});
      return;
    }

    const {imageBase64, mimeType, images, apiKeys, prompt, isPartialBatch, partialBatch, skipModifierCheck} = req.body as {
      imageBase64?: string;
      mimeType?: string;
      images?: Array<{imageBase64?: string; base64?: string; mimeType?: string}>;
      apiKeys?: ApiKeysPayload;
      prompt?: string;
      isPartialBatch?: boolean;
      partialBatch?: boolean;
      skipModifierCheck?: boolean;
    };

    const rawList = Array.isArray(images) && images.length > 0 ? images : [{imageBase64, mimeType}];
    const normalizedImages = rawList
      .map((it) => {
        const raw = it?.imageBase64 || (it as {base64?: string} | undefined)?.base64 || '';
        const data = String(raw).replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
        return {
          mimeType: resolveAllowedMime(it?.mimeType || mimeType, raw),
          data,
        };
      })
      .filter((f) => f.data.length >= 16);

    if (normalizedImages.length === 0) {
      res.status(400).json({ok: false, error: 'NO_IMAGE'});
      return;
    }

    const parts: Array<Record<string, unknown>> = [
      {text: buildFastSalesOcrPrompt(normalizedImages.length, prompt)},
    ];
    normalizedImages.forEach((img, index) => {
      if (normalizedImages.length > 1) {
        parts.push({text: `Foto ${index + 1}:`});
      }
      parts.push({
        inlineData: {
          mimeType: img.mimeType,
          data: img.data,
        },
      });
    });

    const skipMod = Boolean(isPartialBatch || partialBatch || skipModifierCheck);
    const isFast = req.path === '/api/ocr-sales-fast';
    const result = await generateOcrWithModelAndKeyFallback(apiKeys, parts, skipMod, isFast);
    if (!result.ok) {
      if (result.statusCode === 422 && result.model) {
        res.status(422).json({
          ok: false,
          error: result.error,
          model: result.model,
          rawText: '',
          data: '',
          text: '',
          needsReview: result.needsReview ?? true,
          blurWarnings: result.blurWarnings ?? [],
          reviewItems: result.reviewItems ?? [],
          finishReason: result.finishReason,
          truncated: result.truncated ?? false,
          attempts: result.attempts,
        });
        return;
      }
      const {statusCode, message} = formatGeminiUserError(
        {status: result.statusCode, message: result.error},
        result.error,
      );
      res.status(statusCode).json({
        ok: false,
        error: message,
        attempts: result.attempts,
      });
      return;
    }

    res.json({
      ok: true,
      model: result.model || PRIMARY_MODEL,
      data: result.rawText,
      rawText: result.rawText,
      text: result.rawText,
      needsReview: result.needsReview,
      blurWarnings: result.blurWarnings,
      reviewItems: result.reviewItems,
      finishReason: result.finishReason,
      truncated: result.truncated,
      attempts: result.attempts,
    });
  } catch (error) {
    const {statusCode, message} = formatGeminiUserError(
      error,
      'Gagal membaca foto penjualan. Periksa koneksi atau API key Gemini.',
    );
    console.warn(`OCR sales warning (${statusCode}): ${message}`);
    res.status(statusCode).json({
      ok: false,
      error: message,
    });
  }
}

async function startServer() {
  const app = express();

  app.use('/api', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization');
    res.setHeader('Access-Control-Max-Age', '86400');
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  app.use(express.json({limit: '25mb'}));

  app.get('/api/health', (_req, res) => {
    const hasKey = resolveCandidateApiKeys().length > 0;
    res.json({
      ok: true,
      service: 'hitung-cimol-ocr-proxy',
      geminiConfigured: hasKey,
      hasApiKey: hasKey,
      models: getConfiguredModels(),
      supportedEndpoints: ['/api/ocr-sales', '/api/ocr-sales-fast', '/api/health'],
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/api/ocr-sales', handleOcrSalesRequest);
  app.post('/api/ocr-sales-fast', handleOcrSalesRequest);
  app.all('/api/*', (req, res) => {
    res.status(404).json({ok: false, error: `Endpoint tidak dikenal: ${req.path}`});
  });


  if (process.env.NODE_ENV !== 'production') {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) {
            res.setHeader('Cache-Control', 'no-store');
          }
        },
      }),
    );
    app.get('*', (req, res) => {
      const reqPath = req.path || '';
      const isStaticRequest =
        /^\/(?:assets|vendor|tesseract|src)\//i.test(reqPath) ||
        /\.(?:js|mjs|css|map|png|jpe?g|webp|svg|ico|json|wasm|gz|woff2?|ttf)$/i.test(reqPath);
      if (isStaticRequest) {
        res.status(404).end();
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
