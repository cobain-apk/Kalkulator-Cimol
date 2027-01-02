export const DEFAULT_REMOTE_OCR_API_BASE =
  'https://script.google.com/macros/s/AKfycbzcl78T0PAReIAY-gR7K5BK0Pg5ynY2xoM91irlOkDwqc4F0KsKV89fwMFKD0w0UgXrVA/exec';

export const STORAGE_GEMINI_PROXY_URL_KEY = 'hitung_cimol_gemini_proxy_url_v1';

const STATIC_HOST_SUFFIXES = [
  '.github.io',
  '.pages.dev',
  '.netlify.app',
  '.vercel.app',
  '.surge.sh',
  '.web.app',
  '.firebaseapp.com',
];

const API_FETCH_PATCHED_FLAG = '__hitungCimolApiFetchPatched__';

const MISSING_GEMINI_PROXY_MESSAGE =
  'Endpoint/proxy Gemini untuk OCR Online belum dikonfigurasi pada hosting statis ini. Atur variabel VITE_GEMINI_PROXY_URL saat build, atau gunakan toggle Offline di header / tombol "Coba OCR Lokal (Tesseract)". Data di layar dan localStorage tetap aman.';

/**
 * Membersihkan base URL API/proxy Gemini agar tidak memiliki kutip, whitespace, trailing slash, atau akhiran `/api`.
 */
export function normalizeApiBaseUrl(raw?: string | null): string {
  if (typeof raw !== 'string') return '';
  let trimmed = raw.trim().replace(/^['"]+|['"]+$/g, '').trim();
  if (!trimmed) return '';
  trimmed = trimmed.replace(/\/+$/, '');
  if (/\/api$/i.test(trimmed)) {
    trimmed = trimmed.slice(0, -4).replace(/\/+$/, '');
  }
  return trimmed;
}

/**
 * Memvalidasi URL proxy Gemini yang dikonfigurasi agar hanya menerima http/https yang valid.
 */
export function isValidProxyHttpUrl(raw: string): boolean {
  const cleaned = raw.trim();
  if (!cleaned) return false;
  try {
    const parsed = new URL(cleaned);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Mendeteksi apakah URL merupakan endpoint Web App Google Apps Script (`/exec` atau `/dev`).
 */
export function isAppsScriptExecUrl(raw?: string | null): boolean {
  if (typeof raw !== 'string') return false;
  const cleaned = raw.trim();
  if (!cleaned) return false;
  try {
    const parsed = new URL(cleaned);
    const host = parsed.hostname.toLowerCase();
    const isGasHost =
      host === 'script.google.com' ||
      host === 'script.googleusercontent.com' ||
      host.endsWith('.script.google.com');
    if (!isGasHost) return false;
    return /\/(?:exec|dev)\/?$/i.test(parsed.pathname);
  } catch {
    return /^https?:\/\/script\.google(?:usercontent)?\.com\/macros\/.*\/(?:exec|dev)(?:[/?#]|$)/i.test(
      cleaned,
    );
  }
}

export function clearStaleGeminiProxyStorage(): void {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return;
  }
  try {
    window.localStorage.removeItem(STORAGE_GEMINI_PROXY_URL_KEY);
  } catch {
    // Abaikan error akses localStorage (misal private mode)
  }
}

function readEnvConfiguredApiBaseUrl(): string {
  // Akses properti import.meta.env.VITE_* secara langsung agar Vite melakukan substitusi statis saat vite build.
  const candidates = [
    typeof import.meta !== 'undefined' ? import.meta.env?.VITE_GEMINI_PROXY_URL : undefined,
    typeof import.meta !== 'undefined' ? import.meta.env?.VITE_GEMINI_OCR_ENDPOINT : undefined,
    typeof import.meta !== 'undefined' ? import.meta.env?.VITE_OCR_API_BASE_URL : undefined,
    typeof import.meta !== 'undefined' ? import.meta.env?.VITE_OCR_API_URL : undefined,
  ];
  for (const rawCandidate of candidates) {
    const normalized = normalizeApiBaseUrl(rawCandidate);
    if (normalized && isValidProxyHttpUrl(normalized)) {
      return normalized;
    }
  }
  return DEFAULT_REMOTE_OCR_API_BASE;
}

export function getConfiguredGeminiProxyUrl(): string {
  return readEnvConfiguredApiBaseUrl();
}

export function setConfiguredGeminiProxyUrl(_rawUrl: string): string {
  clearStaleGeminiProxyStorage();
  return readEnvConfiguredApiBaseUrl();
}

/**
 * Mengembalikan base URL folder `/tesseract` yang aman untuk subpath GitHub Pages
 * (misal `https://cobain-apk.github.io/Kalkulator-Cimol/tesseract`).
 */
export function resolveTesseractAssetBase(): string {
  if (typeof document !== 'undefined' && document.baseURI) {
    try {
      return new URL('./tesseract', document.baseURI).href.replace(/\/+$/, '');
    } catch {
      // Fallback ke window.location
    }
  }
  if (typeof window !== 'undefined' && window.location) {
    try {
      return new URL('./tesseract', window.location.href).href.replace(/\/+$/, '');
    } catch {
      return `${window.location.origin}/tesseract`;
    }
  }
  return './tesseract';
}

export function isStaticHostingHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  if (!lower) return true;
  return STATIC_HOST_SUFFIXES.some(
    (suffix) => lower === suffix.slice(1) || lower.endsWith(suffix),
  );
}

export function isSameOriginExpressLocation(loc?: {
  protocol?: string;
  hostname?: string;
  port?: string;
}): boolean {
  if (!loc) return false;
  const protocol = (loc.protocol ?? '').toLowerCase();
  const hostname = (loc.hostname ?? '').toLowerCase();
  const port = loc.port ?? '';

  if (protocol === 'file:') return false;
  if (isStaticHostingHostname(hostname)) return false;

  // Server Express + Gemini berjalan same-origin di *.run.app atau localhost:3000
  if (hostname.endsWith('.run.app')) return true;
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '0.0.0.0') {
    return port === '3000';
  }
  return false;
}

export interface ResolveApiBaseOptions {
  configuredBase?: string;
  location?: {
    protocol?: string;
    hostname?: string;
    port?: string;
    origin?: string;
  };
}

function isKnownStaticOrPreviewLocation(loc?: ResolveApiBaseOptions['location']): boolean {
  if (!loc) return true;
  const protocol = (loc.protocol ?? '').toLowerCase();
  const hostname = (loc.hostname ?? '').toLowerCase();
  return (
    protocol === 'file:' ||
    isStaticHostingHostname(hostname) ||
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '0.0.0.0'
  );
}

/**
 * Menentukan base URL proxy/server Gemini OCR.
 * - Jika berjalan same-origin dengan server Express (`localhost:3000` atau `*.run.app`), kembalikan '' (path relatif `/api/...`).
 * - Jika berjalan di hosting statis seperti `*.github.io`, selalu baca nilai build/runtime terbaru dari `VITE_GEMINI_PROXY_URL`
 *   (tanpa mengunci atau menampilkan URL fallback deployment lama dari localStorage).
 */
export function resolveApiBaseUrl(options: ResolveApiBaseOptions = {}): string {
  const configured =
    options.configuredBase !== undefined
      ? normalizeApiBaseUrl(options.configuredBase)
      : readEnvConfiguredApiBaseUrl();

  const runtimeLocation =
    options.location ??
    (typeof window !== 'undefined' ? window.location : undefined);

  if (isSameOriginExpressLocation(runtimeLocation)) {
    return '';
  }

  if (!isKnownStaticOrPreviewLocation(runtimeLocation) && !configured) {
    return '';
  }

  const candidate =
    options.configuredBase !== undefined
      ? configured
      : (configured || DEFAULT_REMOTE_OCR_API_BASE);
  if (!candidate) {
    return '';
  }
  if (runtimeLocation?.origin && candidate === normalizeApiBaseUrl(runtimeLocation.origin)) {
    return '';
  }
  return candidate;
}

/**
 * Mengembalikan true bila target Gemini Online OCR tersedia (same-origin Express server
 * atau URL proxy Gemini yang telah dikonfigurasi lewat `VITE_GEMINI_PROXY_URL`).
 */
export function isOnlineGeminiEndpointAvailable(
  options: ResolveApiBaseOptions = {},
): boolean {
  const runtimeLocation =
    options.location ??
    (typeof window !== 'undefined' ? window.location : undefined);

  if (isSameOriginExpressLocation(runtimeLocation)) {
    return true;
  }
  if (!isKnownStaticOrPreviewLocation(runtimeLocation)) {
    return true;
  }
  return Boolean(resolveApiBaseUrl(options));
}

export function getMissingGeminiProxyErrorMessage(): string {
  return MISSING_GEMINI_PROXY_MESSAGE;
}

function extractApiRelativePath(inputPath: string): string | null {
  const trimmed = inputPath.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/api/')) return trimmed;
  if (trimmed.startsWith('./api/')) return trimmed.slice(1);
  if (trimmed === '/api' || trimmed === './api') return '/api';
  return null;
}

/**
 * Mengubah path endpoint `/api/...` menjadi URL tujuan lengkap sesuai konfigurasi `VITE_GEMINI_PROXY_URL`.
 * Khusus endpoint Google Apps Script (`/exec` atau `/dev`), path `/api/...` TIDAK ditempelkan setelah `/exec`.
 */
export function resolveApiUrl(
  path: string,
  options: ResolveApiBaseOptions = {},
): string {
  const relPath = extractApiRelativePath(path);
  if (!relPath) {
    return path;
  }
  const base = resolveApiBaseUrl(options);
  if (!base) {
    return relPath;
  }
  if (isAppsScriptExecUrl(base)) {
    return base;
  }
  return `${base}${relPath}`;
}

export function getActiveApiBaseLabel(options: ResolveApiBaseOptions = {}): string {
  const base = resolveApiBaseUrl(options);
  if (base) return base;
  if (!isOnlineGeminiEndpointAvailable(options)) {
    return 'belum dikonfigurasi';
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return 'server Gemini lokal';
}

const DATA_URI_BASE64_PREFIX_RE =
  /^data:(image\/[a-zA-Z0-9+.-]+|application\/pdf);base64,/i;

function sanitizeBase64PayloadField(
  rawValue: unknown,
  currentMime?: unknown,
): {base64?: string; mimeType?: string} {
  if (typeof rawValue !== 'string') return {};
  const trimmed = rawValue.trim();
  if (!trimmed) return {};
  const match = trimmed.match(DATA_URI_BASE64_PREFIX_RE);
  if (match) {
    return {
      base64: trimmed.replace(DATA_URI_BASE64_PREFIX_RE, ''),
      mimeType:
        typeof currentMime === 'string' && currentMime.trim()
          ? currentMime.trim()
          : match[1].toLowerCase(),
    };
  }
  return {
    base64: trimmed,
    mimeType:
      typeof currentMime === 'string' && currentMime.trim()
        ? currentMime.trim()
        : undefined,
  };
}

/**
 * Menyiapkan RequestInit yang aman untuk Google Apps Script (`/exec`):
 * - Menggunakan `Content-Type: text/plain;charset=utf-8` untuk menghindari CORS preflight OPTIONS yang ditolak Apps Script.
 * - Memasang `redirect: 'follow'` dan menyisipkan metadata `endpoint`/`route`, `images[]`/`imageBase64`, `mimeType`, dan `apiKeys`.
 */
export function buildProxyFetchInit(
  targetUrl: string,
  relApiPath: string,
  init?: RequestInit,
): RequestInit {
  if (!isAppsScriptExecUrl(targetUrl)) {
    return {
      ...init,
      redirect: init?.redirect ?? 'follow',
    };
  }

  let nextBody = init?.body;
  if (typeof init?.body === 'string' && relApiPath) {
    try {
      const parsed = JSON.parse(init.body) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const sanitizedPayload: Record<string, unknown> = {
          ...parsed,
          endpoint: parsed.endpoint ?? relApiPath,
          route: parsed.route ?? relApiPath,
        };

        // Normalisasi single imageBase64 / base64
        const rawSingle =
          typeof sanitizedPayload.imageBase64 === 'string'
            ? sanitizedPayload.imageBase64
            : typeof sanitizedPayload.base64 === 'string'
              ? sanitizedPayload.base64
              : undefined;
        if (rawSingle !== undefined) {
          const single = sanitizeBase64PayloadField(rawSingle, sanitizedPayload.mimeType);
          if (single.base64 !== undefined) {
            if (typeof sanitizedPayload.imageBase64 === 'string') {
              sanitizedPayload.imageBase64 = single.base64;
            }
            if (typeof sanitizedPayload.base64 === 'string') {
              sanitizedPayload.base64 = single.base64;
            }
          }
          if (single.mimeType && !sanitizedPayload.mimeType) {
            sanitizedPayload.mimeType = single.mimeType;
          }
        }

        // Normalisasi images[] multi-foto sesuai kontrak Code.gs
        if (Array.isArray(sanitizedPayload.images)) {
          let firstDetectedMime: string | undefined;
          sanitizedPayload.images = sanitizedPayload.images.map((entry) => {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
              return entry;
            }
            const imgObj = entry as Record<string, unknown>;
            const rawImg =
              typeof imgObj.imageBase64 === 'string'
                ? imgObj.imageBase64
                : typeof imgObj.base64 === 'string'
                  ? imgObj.base64
                  : undefined;
            if (rawImg === undefined) return imgObj;
            const norm = sanitizeBase64PayloadField(
              rawImg,
              imgObj.mimeType ?? sanitizedPayload.mimeType,
            );
            const resolvedMime = norm.mimeType || 'image/jpeg';
            if (!firstDetectedMime) firstDetectedMime = resolvedMime;
            const nextImg: Record<string, unknown> = {
              ...imgObj,
              mimeType: resolvedMime,
            };
            if (typeof imgObj.imageBase64 === 'string' || typeof imgObj.base64 !== 'string') {
              nextImg.imageBase64 = norm.base64 ?? rawImg;
            }
            if (typeof imgObj.base64 === 'string') {
              nextImg.base64 = norm.base64 ?? rawImg;
            }
            return nextImg;
          });
          if (!sanitizedPayload.mimeType && firstDetectedMime) {
            sanitizedPayload.mimeType = firstDetectedMime;
          }
        }

        nextBody = JSON.stringify(sanitizedPayload);
      }
    } catch {
      // Biarkan body apa adanya jika bukan JSON string
    }
  }

  return {
    ...init,
    method: init?.method ?? 'POST',
    mode: 'cors',
    redirect: 'follow',
    headers: {
      'Content-Type': 'text/plain;charset=utf-8',
    },
    body: nextBody,
  };
}

function summarizeHtmlErrorBody(htmlText: string): string {
  const titleMatch = htmlText.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const rawTitle = titleMatch ? titleMatch[1] : '';
  const stripped = (rawTitle || htmlText.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return '';
  return stripped.length > 140 ? `${stripped.slice(0, 140)}...` : stripped;
}

export interface GeminiProxyParsedResponse {
  rawText?: string;
  text?: string;
  data?: unknown;
  error?: string;
  model?: string;
  ok?: boolean;
  status?: number;
  needsReview?: boolean;
  blurWarnings?: string[];
  reviewItems?: string[];
  finishReason?: string;
  truncated?: boolean;
  attempts?: Array<Record<string, unknown> | string> | number;
}

function normalizeStringListField(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  const items: string[] = [];
  const pushText = (raw: string) => {
    const cleaned = raw.trim();
    if (cleaned && !items.includes(cleaned)) {
      items.push(cleaned);
    }
  };
  if (typeof value === 'string') {
    for (const line of value.split(/\r?\n/)) {
      pushText(line);
    }
  } else if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry === 'string') {
        pushText(entry);
      } else if (entry && typeof entry === 'object') {
        const rec = entry as Record<string, unknown>;
        const label =
          (typeof rec.rawName === 'string' && rec.rawName.trim()) ||
          (typeof rec.name === 'string' && rec.name.trim()) ||
          (typeof rec.item === 'string' && rec.item.trim()) ||
          (typeof rec.label === 'string' && rec.label.trim()) ||
          (typeof rec.line === 'string' && rec.line.trim()) ||
          (typeof rec.text === 'string' && rec.text.trim()) ||
          (typeof rec.message === 'string' && rec.message.trim()) ||
          '';
        const reason =
          (typeof rec.reason === 'string' && rec.reason.trim()) ||
          (typeof rec.warning === 'string' && rec.warning.trim()) ||
          (typeof rec.note === 'string' && rec.note.trim()) ||
          '';
        if (label && reason) {
          pushText(`${label} — ${reason}`);
        } else if (label || reason) {
          pushText(label || reason);
        }
      }
    }
  }
  return items.length > 0 ? items : Array.isArray(value) ? [] : undefined;
}

function normalizeAttemptsField(
  value: unknown,
): Array<Record<string, unknown> | string> | number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.filter(
      (v): v is Record<string, unknown> | string =>
        typeof v === 'string' || (Boolean(v) && typeof v === 'object'),
    );
  }
  return undefined;
}

/**
 * Mengekstrak penanda `BLUR_WARNING:` dan `[CEK STRUK]` yang ditulis oleh Code.gs di dalam teks OCR.
 */
export function extractOcrDiagnosticMarkersFromText(rawText: string): {
  blurWarnings: string[];
  reviewItems: string[];
} {
  if (!rawText || typeof rawText !== 'string') {
    return {blurWarnings: [], reviewItems: []};
  }
  const blurWarnings: string[] = [];
  const reviewItems: string[] = [];
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^BLUR_WARNING\s*:/i.test(trimmed)) {
      const msg = trimmed.replace(/^BLUR_WARNING\s*:\s*/i, '').trim() || trimmed;
      if (!blurWarnings.includes(msg)) blurWarnings.push(msg);
    } else if (/\[CEK\s+STRUK\]/i.test(trimmed)) {
      if (!reviewItems.includes(trimmed)) reviewItems.push(trimmed);
    }
  }
  return {blurWarnings, reviewItems};
}

/**
 * Mengekstrak teks struk dan seluruh metadata diagnostik/status dari berbagai format respons proxy Gemini / Code.gs:
 * - Format A: { ok: true, model: '...', data: '...', needsReview, blurWarnings, reviewItems, finishReason, truncated, attempts }
 * - Format B: { text: '...', rawText: '...' } atau { data: { text: '...', rawText: '...' } }
 * - Format C: { ok: false, status: 422, error: '...', rawText/data (parsial), truncated, blurWarnings, ... }
 * - Format D: raw string / kandidat Gemini
 */
export function extractTextFromGeminiProxyResponse(
  json: unknown,
): GeminiProxyParsedResponse {
  if (!json) return {};
  if (typeof json === 'string') {
    const trimmed = json.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return extractTextFromGeminiProxyResponse(JSON.parse(trimmed));
      } catch {
        return {rawText: trimmed, text: trimmed, ok: true};
      }
    }
    return {rawText: trimmed, text: trimmed, ok: true};
  }

  if (typeof json !== 'object' || json === null) return {};

  const obj = json as Record<string, unknown>;
  const objData =
    obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
      ? (obj.data as Record<string, unknown>)
      : null;

  const model =
    (typeof obj.model === 'string' && obj.model.trim()) ||
    (typeof objData?.model === 'string' && objData.model.trim()) ||
    undefined;
  const status =
    typeof obj.status === 'number' && Number.isFinite(obj.status)
      ? obj.status
      : typeof objData?.status === 'number' && Number.isFinite(objData.status)
        ? objData.status
        : undefined;
  const finishReason =
    (typeof obj.finishReason === 'string' && obj.finishReason.trim()) ||
    (typeof objData?.finishReason === 'string' && objData.finishReason.trim()) ||
    undefined;
  const truncated =
    typeof obj.truncated === 'boolean'
      ? obj.truncated
      : typeof objData?.truncated === 'boolean'
        ? objData.truncated
        : undefined;
  const needsReview =
    typeof obj.needsReview === 'boolean'
      ? obj.needsReview
      : typeof objData?.needsReview === 'boolean'
        ? objData.needsReview
        : undefined;
  const blurWarnings = normalizeStringListField(
    obj.blurWarnings !== undefined ? obj.blurWarnings : objData?.blurWarnings,
  );
  const reviewItems = normalizeStringListField(
    obj.reviewItems !== undefined ? obj.reviewItems : objData?.reviewItems,
  );
  const attempts = normalizeAttemptsField(
    obj.attempts !== undefined ? obj.attempts : objData?.attempts,
  );

  let extracted = '';

  // 1. Cek obj.data (format { ok, model, data })
  if (typeof obj.data === 'string' && obj.data.trim()) {
    extracted = obj.data.trim();
  } else if (objData) {
    if (typeof objData.rawText === 'string' && objData.rawText.trim()) {
      extracted = objData.rawText.trim();
    } else if (typeof objData.text === 'string' && objData.text.trim()) {
      extracted = objData.text.trim();
    } else if (typeof objData.content === 'string' && objData.content.trim()) {
      extracted = objData.content.trim();
    } else if (typeof objData.result === 'string' && objData.result.trim()) {
      extracted = objData.result.trim();
    }
  }

  // 2. Cek obj.rawText
  if (!extracted && typeof obj.rawText === 'string' && obj.rawText.trim()) {
    extracted = obj.rawText.trim();
  }

  // 3. Cek obj.text
  if (!extracted && typeof obj.text === 'string' && obj.text.trim()) {
    extracted = obj.text.trim();
  }

  // 4. Cek obj.result
  if (!extracted && typeof obj.result === 'string' && obj.result.trim()) {
    extracted = obj.result.trim();
  } else if (!extracted && obj.result && typeof obj.result === 'object') {
    const r = obj.result as Record<string, unknown>;
    if (typeof r.text === 'string' && r.text.trim()) extracted = r.text.trim();
    else if (typeof r.rawText === 'string' && r.rawText.trim()) extracted = r.rawText.trim();
  }

  // 5. Cek format raw Gemini candidates: { candidates: [{ content: { parts: [{ text: "..." }] } }] }
  if (!extracted && Array.isArray(obj.candidates) && obj.candidates.length > 0) {
    const c0 = obj.candidates[0] as {content?: {parts?: Array<{text?: string}>}} | undefined;
    const parts = c0?.content?.parts;
    if (Array.isArray(parts)) {
      const partTexts = parts
        .map((p) => (typeof p?.text === 'string' ? p.text : ''))
        .filter(Boolean);
      if (partTexts.length > 0) {
        extracted = partTexts.join('\n').trim();
      }
    }
  }

  // Jika teks berupa JSON markdown/stringified: bongkar jika ada field rawText/text di dalamnya
  if (extracted && (extracted.startsWith('{') || extracted.startsWith('```json'))) {
    try {
      const cleanJson = extracted.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
      const inner = JSON.parse(cleanJson) as Record<string, unknown>;
      if (inner && typeof inner === 'object') {
        if (typeof inner.rawText === 'string' && inner.rawText.trim()) {
          extracted = inner.rawText.trim();
        } else if (typeof inner.text === 'string' && inner.text.trim()) {
          extracted = inner.text.trim();
        }
      }
    } catch {
      // Pertahankan string extracted apa adanya
    }
  }

  const diagnostics = {
    ...(status !== undefined ? {status} : {}),
    ...(needsReview !== undefined ? {needsReview} : {}),
    ...(blurWarnings !== undefined ? {blurWarnings} : {}),
    ...(reviewItems !== undefined ? {reviewItems} : {}),
    ...(finishReason !== undefined ? {finishReason} : {}),
    ...(truncated !== undefined ? {truncated} : {}),
    ...(attempts !== undefined ? {attempts} : {}),
    ...(obj.data !== undefined ? {data: obj.data} : {}),
  };

  // Jika proxy secara eksplisit mengembalikan { ok: false, ... }
  if (obj.ok === false) {
    const errorMsg =
      (typeof obj.error === 'string' && obj.error.trim()) ||
      (typeof obj.message === 'string' && obj.message.trim()) ||
      (typeof obj.data === 'string' && obj.data.trim()) ||
      (typeof objData?.error === 'string' && objData.error.trim()) ||
      (typeof objData?.message === 'string' && objData.message.trim()) ||
      'Server proxy Gemini mengembalikan status ok: false.';
    return {
      ok: false,
      error: errorMsg,
      model,
      ...(extracted ? {rawText: extracted, text: extracted} : {}),
      ...diagnostics,
    };
  }

  // Jika tidak ada teks terambil namun terdapat pesan error
  if (!extracted) {
    const errCandidate =
      (typeof obj.error === 'string' && obj.error.trim()) ||
      (typeof obj.message === 'string' && obj.message.trim());
    if (errCandidate) {
      return {
        ok: false,
        error: errCandidate,
        model,
        ...diagnostics,
      };
    }
  }

  return {
    ok: obj.ok !== false,
    rawText: extracted,
    text: extracted,
    model,
    error: typeof obj.error === 'string' ? obj.error : undefined,
    ...diagnostics,
  };
}

function inferProxyErrorStatus(errorMessage: string): number {
  const msg = String(errorMessage || '');
  if (/Endpoint tidak dikenal/i.test(msg)) return 404;
  if (/^NO_IMAGE$|gambar tidak ditemukan|no image/i.test(msg)) return 400;
  if (/GEMINI_API_KEY\s+belum\s+(?:diatur|dikonfigurasi)/i.test(msg)) return 503;
  if (/batas\s+waktu|request\s*timeout|timed?\s*out/i.test(msg)) return 504;
  if (/tidak\s+terbaca|hasil\s+kosong/i.test(msg)) return 422;
  if (/RESOURCE_EXHAUSTED|quota|limit/i.test(msg)) return 429;
  if (/API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) return 403;
  return 502;
}

async function normalizeProxyHttpResponse(
  res: Response,
  targetUrl: string,
): Promise<Response> {
  const contentType = res.headers?.get?.('content-type') ?? '';
  const redirectedToAuth =
    Boolean(res.url) && /accounts\.google\.com/i.test(res.url);

  if (res.ok) {
    let bodyText = '';
    try {
      bodyText = await res.clone().text();
    } catch {
      return res;
    }
    const trimmed = bodyText.trim();
    if (!trimmed) {
      return new Response(
        JSON.stringify({
          error: `Endpoint proxy Gemini ${targetUrl} mengembalikan respons kosong (HTTP ${res.status}).`,
          status: res.status,
          endpoint: targetUrl,
          ok: false,
        }),
        {status: 502, headers: {'Content-Type': 'application/json'}},
      );
    }

    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const extracted = extractTextFromGeminiProxyResponse(parsed);

          // Jika proxy mengembalikan status HTTP 200 namun ok === false
          if (parsed.ok === false) {
            const err =
              extracted.error ||
              (typeof parsed.error === 'string' && parsed.error.trim()) ||
              (typeof parsed.message === 'string' && parsed.message.trim()) ||
              (typeof parsed.data === 'string' && parsed.data.trim()) ||
              'Server proxy Gemini mengembalikan status ok: false';
            const status =
              typeof parsed.status === 'number' && parsed.status >= 400
                ? parsed.status
                : inferProxyErrorStatus(err);
            return new Response(
              JSON.stringify({
                ...parsed,
                error: `Error dari server proxy Gemini [${targetUrl}] [HTTP ${status}]: ${err}`,
                message: err,
                status,
                endpoint: targetUrl,
                ok: false,
                model: parsed.model ?? extracted.model,
                ...(extracted.rawText
                  ? {rawText: extracted.rawText, text: extracted.rawText}
                  : {}),
                ...(extracted.needsReview !== undefined
                  ? {needsReview: extracted.needsReview}
                  : {}),
                ...(extracted.blurWarnings !== undefined
                  ? {blurWarnings: extracted.blurWarnings}
                  : {}),
                ...(extracted.reviewItems !== undefined
                  ? {reviewItems: extracted.reviewItems}
                  : {}),
                ...(extracted.finishReason !== undefined
                  ? {finishReason: extracted.finishReason}
                  : {}),
                ...(extracted.truncated !== undefined
                  ? {truncated: extracted.truncated}
                  : {}),
                ...(extracted.attempts !== undefined
                  ? {attempts: extracted.attempts}
                  : {}),
              }),
              {status, headers: {'Content-Type': 'application/json'}},
            );
          }

          // Format { ok, model, data, needsReview, blurWarnings, reviewItems, finishReason, truncated, attempts }:
          // pastikan field rawText, text, dan seluruh diagnostik selalu terisi utuh
          if (
            (extracted.rawText && (!parsed.rawText || !parsed.text)) ||
            extracted.blurWarnings !== undefined ||
            extracted.reviewItems !== undefined ||
            extracted.truncated !== undefined ||
            extracted.finishReason !== undefined ||
            extracted.needsReview !== undefined ||
            extracted.attempts !== undefined
          ) {
            return new Response(
              JSON.stringify({
                ...parsed,
                ...(extracted.rawText
                  ? {rawText: extracted.rawText, text: extracted.rawText}
                  : {}),
                model: parsed.model ?? extracted.model,
                ok: true,
                ...(extracted.needsReview !== undefined
                  ? {needsReview: extracted.needsReview}
                  : {}),
                ...(extracted.blurWarnings !== undefined
                  ? {blurWarnings: extracted.blurWarnings}
                  : {}),
                ...(extracted.reviewItems !== undefined
                  ? {reviewItems: extracted.reviewItems}
                  : {}),
                ...(extracted.finishReason !== undefined
                  ? {finishReason: extracted.finishReason}
                  : {}),
                ...(extracted.truncated !== undefined
                  ? {truncated: extracted.truncated}
                  : {}),
                ...(extracted.attempts !== undefined
                  ? {attempts: extracted.attempts}
                  : {}),
              }),
              {status: res.status, headers: {'Content-Type': 'application/json'}},
            );
          }
        }
      } catch {
        // Lanjutkan
      }
      return res;
    }

    const isHtml =
      /text\/html/i.test(contentType) ||
      /^<(?:!doctype|html|head|body)/i.test(trimmed) ||
      redirectedToAuth;
    if (!isHtml) {
      // Plain text response dari server proxy: bungkus ke JSON terstandar
      return new Response(
        JSON.stringify({
          rawText: trimmed,
          text: trimmed,
          data: trimmed,
          ok: true,
        }),
        {status: res.status, headers: {'Content-Type': 'application/json'}},
      );
    }

    const snippet = summarizeHtmlErrorBody(trimmed);
    const needsAuth =
      redirectedToAuth ||
      /memerlukan otorisasi|authorization required|sign in|login|akses ditolak/i.test(
        `${res.url} ${snippet}`,
      );
    const effectiveStatus = needsAuth ? 401 : 502;
    const reason = needsAuth
      ? 'Endpoint Apps Script (/exec) mengarahkan ke halaman otorisasi Google. Pastikan Deploy Web App diatur "Who has access: Anyone" (Siapa saja).'
      : `Endpoint Apps Script (/exec) mengembalikan HTML bukan JSON${snippet ? ` (${snippet})` : ''}.`;
    return new Response(
      JSON.stringify({
        error: `${reason} [Endpoint: ${targetUrl}] [HTTP ${effectiveStatus}]`,
        status: effectiveStatus,
        endpoint: targetUrl,
        ok: false,
      }),
      {
        status: effectiveStatus,
        headers: {'Content-Type': 'application/json'},
      },
    );
  }

  // Response non-OK (!res.ok, mis. HTTP 422): pertahankan teks parsial & diagnostik jika JSON,
  // atau bungkus ringkasan error terstruktur jika bukan JSON.
  try {
    const bodyText = await res.clone().text();
    const trimmed = bodyText.trim();
    if (trimmed.startsWith('{')) {
      const parsed = JSON.parse(trimmed) as Record<string, unknown> | null;
      if (parsed && (parsed.error || parsed.message || parsed.data || parsed.rawText || parsed.text)) {
        const extracted = extractTextFromGeminiProxyResponse(parsed);
        if (extracted.rawText && (!parsed.rawText || !parsed.text)) {
          return new Response(
            JSON.stringify({
              ...parsed,
              rawText: extracted.rawText,
              text: extracted.rawText,
              status: parsed.status ?? res.status,
              ok: false,
            }),
            {status: res.status, headers: {'Content-Type': 'application/json'}},
          );
        }
        return res;
      }
    }
    const snippet = /^</.test(trimmed)
      ? summarizeHtmlErrorBody(trimmed)
      : trimmed.slice(0, 180);
    const statusLabel = res.statusText ? ` ${res.statusText}` : '';
    const errorMsg = snippet
      ? `HTTP Error ${res.status}${statusLabel} pada endpoint ${targetUrl} — ${snippet}`
      : `HTTP Error ${res.status}${statusLabel} pada endpoint ${targetUrl}`;
    return new Response(
      JSON.stringify({
        error: errorMsg,
        message: errorMsg,
        status: res.status,
        endpoint: targetUrl,
        ok: false,
      }),
      {
        status: res.status,
        headers: {'Content-Type': 'application/json'},
      },
    );
  } catch {
    return res;
  }
}

/**
 * Menjalankan fetch ke endpoint `/api/...` atau proxy URL dengan proteksi penuh CORS/redirect GAS `/exec`
 * dan pelaporan URL + HTTP status yang lengkap bila gagal.
 */
export async function executeProxyFetch(
  targetUrl: string,
  relApiPath: string,
  init?: RequestInit,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const effectiveInit = buildProxyFetchInit(targetUrl, relApiPath, init);
  try {
    const res = await fetchImpl(targetUrl, effectiveInit);
    return await normalizeProxyHttpResponse(res, targetUrl);
  } catch (err) {
    const isAbortErr =
      (err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message))) ||
      (typeof err === 'object' &&
        err !== null &&
        'name' in err &&
        (err as {name?: string}).name === 'AbortError');
    if (isAbortErr) {
      throw new Error(
        `Waktu permintaan ke endpoint ${targetUrl} habis / dibatalkan (HTTP 408 Request Timeout).`,
      );
    }
    const rawMsg =
      err instanceof Error ? err.message : typeof err === 'string' ? err : 'Failed to fetch';
    const isGas = isAppsScriptExecUrl(targetUrl);
    const hint = isGas
      ? 'Kemungkinan diblokir CORS/redirect Google Apps Script (/exec) atau koneksi terputus.'
      : 'Kemungkinan diblokir CORS, proxy tidak aktif, atau koneksi internet terputus.';
    throw new Error(
      `Gagal menghubungi endpoint ${targetUrl} (HTTP 0 — Network/CORS/Redirect: ${rawMsg}). ${hint}`,
    );
  }
}

/**
 * Membungkus `executeProxyFetch` dengan AbortController per percobaan sehingga koneksi yang macet
 * berhenti tepat waktu (`timeoutMs`), tidak menumpuk di latar belakang melebihi 65 detik.
 */
export async function executeProxyFetchWithTimeout(
  targetUrl: string,
  relApiPath: string,
  init?: RequestInit,
  timeoutMs = 28_000,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const safeTimeoutMs = Math.max(1_000, Math.round(timeoutMs || 28_000));
  const startedAt = Date.now();
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timedOut = false;

  const externalSignal = init?.signal;
  const onExternalAbort = () => {
    controller?.abort();
  };
  if (externalSignal && controller) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, {once: true});
    }
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller?.abort();
      const secs = Math.max(1, Math.round(safeTimeoutMs / 1000));
      reject(
        new Error(
          `Waktu permintaan ke endpoint ${targetUrl} habis setelah ${secs} detik (HTTP 408 Request Timeout).`,
        ),
      );
    }, safeTimeoutMs);
  });

  const nextInit: RequestInit = {
    ...(init ?? {}),
    ...(controller ? {signal: controller.signal} : {}),
  };

  try {
    return await Promise.race([
      executeProxyFetch(targetUrl, relApiPath, nextInit, fetchImpl),
      timeoutPromise,
    ]);
  } catch (err) {
    if (timedOut) {
      const secs = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
      throw new Error(
        `Waktu permintaan ke endpoint ${targetUrl} habis setelah ${secs} detik (HTTP 408 Request Timeout).`,
      );
    }
    throw err;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
    if (externalSignal) {
      try {
        externalSignal.removeEventListener('abort', onExternalAbort);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

/**
 * Mendeteksi kegagalan endpoint Gemini OCR (HTTP 404/405/401/403/408/5xx, CORS, atau network/offline error).
 */
export function isCloudEndpointUnavailableError(errOrStatus: unknown): boolean {
  if (typeof errOrStatus === 'number') {
    return [401, 403, 404, 405, 408, 429, 500, 502, 503, 504].includes(errOrStatus);
  }
  const msg =
    errOrStatus instanceof Error
      ? errOrStatus.message
      : typeof errOrStatus === 'string'
        ? errOrStatus
        : '';
  if (!msg) return false;
  return (
    /\bHTTP\s*(?:Error\s*|Status:\s*)?(?:0|302|401|403|404|405|408|429|500|502|503|504)\b/i.test(
      msg,
    ) ||
    /\b(?:405|404)\b.*(?:not\s+allowed|not\s+found|saat\s+membaca)/i.test(msg) ||
    /method\s+not\s+allowed|not\s+found|failed\s+to\s+fetch|networkerror|load\s+failed|cors|err_failed|fetch\s+error|request\s*timeout|waktu\s+(?:permintaan|baca|scan).*habis|terlalu\s+lambat|melebihi\s+(?:\d+\s*)?detik|offline|koneksi\s+internet|unexpected\s+token\s*'<'|server\s+tujuan.*menolak|tidak\s+dapat\s+terhubung|belum\s+dikonfigurasi|apps\s+script/i.test(
      msg,
    )
  );
}

function resolveDisplayEndpointUrl(rawMsg: string, explicitEndpointUrl?: string): string {
  const explicit = explicitEndpointUrl?.trim();
  if (explicit) {
    if (explicit.startsWith('/') && typeof window !== 'undefined' && window.location?.origin) {
      return `${window.location.origin}${explicit}`;
    }
    return explicit;
  }
  const urlMatch = rawMsg.match(/https?:\/\/[^\s\]\)]+/i);
  if (urlMatch) {
    return urlMatch[0].replace(/[.,;]+$/, '');
  }
  const resolved = resolveApiUrl('/api/ocr-sales');
  if (resolved.startsWith('/') && typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${resolved}`;
  }
  if (resolved && !resolved.startsWith('/')) {
    return resolved;
  }
  return getActiveApiBaseLabel();
}

function extractHttpStatusCode(errOrStatus: unknown, rawMsg: string): number | null {
  if (typeof errOrStatus === 'number' && Number.isFinite(errOrStatus)) {
    return errOrStatus;
  }
  const match = rawMsg.match(/\bHTTP\s*(?:Error\s*|Status:\s*)?(\d{3}|0)\b/i);
  if (match) {
    return Number(match[1]);
  }
  return null;
}

/**
 * Memformat pesan error OCR/Gemini agar jelas bagi pengguna:
 * selalu menyertakan URL endpoint lengkap yang dipakai, HTTP status, dan pesan singkat
 * tanpa menyentuh/merusak data yang sudah ada di layar maupun localStorage.
 */
export function formatOcrServerError(
  errOrStatus: unknown,
  fallbackMessage = 'Gagal menghubungi endpoint Gemini OCR.',
  endpointUrl?: string,
): string {
  const rawMsg =
    errOrStatus instanceof Error
      ? errOrStatus.message.trim()
      : typeof errOrStatus === 'string'
        ? errOrStatus.trim()
        : '';

  if (/belum dikonfigurasi/i.test(rawMsg) && /gemini|proxy/i.test(rawMsg)) {
    return rawMsg;
  }

  const statusCode = extractHttpStatusCode(errOrStatus, rawMsg);
  const displayUrl = resolveDisplayEndpointUrl(rawMsg, endpointUrl);
  const isGasTarget = isAppsScriptExecUrl(displayUrl);

  const is405 =
    statusCode === 405 ||
    /method\s+not\s+allowed/i.test(rawMsg);

  if (is405) {
    return `Endpoint Proxy Gemini OCR gagal [${displayUrl}] (HTTP 405 Method Not Allowed). Target menolak permintaan POST—periksa VITE_GEMINI_PROXY_URL atau gunakan mode Offline di header / "Coba OCR Lokal (Tesseract)". Data di layar tetap aman.`;
  }

  const is404 = statusCode === 404 || /\bnot\s+found\b/i.test(rawMsg);
  if (is404) {
    return `Endpoint Gemini OCR tidak ditemukan [${displayUrl}] (HTTP 404). Periksa nilai VITE_GEMINI_PROXY_URL saat deploy atau gunakan "Coba OCR Lokal (Tesseract)". Data di layar tetap aman.`;
  }

  const is408Timeout =
    statusCode === 408 ||
    /request\s*timeout|waktu\s+(?:permintaan|baca|scan).*habis|terlalu\s+lambat|melebihi\s+(?:\d+\s*)?detik/i.test(
      rawMsg,
    );
  if (is408Timeout) {
    return `Koneksi ke server Gemini OCR melebihi batas waktu [${displayUrl}] (HTTP 408 Timeout). Potong bagian struk yang gagal lalu "Scan Ulang", atau gunakan "Coba OCR Lokal (Tesseract)". Data di layar tetap aman.`;
  }

  const isAuthErr = statusCode === 401 || statusCode === 403;
  if (isAuthErr) {
    const gasHint = isGasTarget
      ? ' Pastikan deployment Google Apps Script (/exec) diatur akses "Anyone" (Siapa saja).'
      : ' Periksa GEMINI_API_KEY atau akses proxy Gemini.';
    return `Akses endpoint Gemini OCR ditolak [${displayUrl}] (HTTP ${statusCode}).${gasHint} Atau gunakan "Coba OCR Lokal (Tesseract)". Data di layar tetap aman.`;
  }

  const isNetworkOrCors =
    statusCode === 0 ||
    /failed to fetch|networkerror|load failed|cors|err_failed|fetch error|redirect/i.test(rawMsg);

  if (isNetworkOrCors) {
    if (!isOnlineGeminiEndpointAvailable() && !endpointUrl) {
      return MISSING_GEMINI_PROXY_MESSAGE;
    }
    const statusLabel = 'HTTP 0 — Fetch/CORS/Redirect';
    const gasHint = isGasTarget
      ? ' Untuk Apps Script (/exec), pastikan Web App di-deploy "Execute as: Me" & "Who has access: Anyone" serta URL deployment terbaru benar.'
      : ' Pastikan URL proxy Gemini aktif, mendukung CORS, dan koneksi internet lancar.';
    return `Gagal menghubungi endpoint Gemini OCR [${displayUrl}] (${statusLabel}).${gasHint} Gunakan "Coba OCR Lokal (Tesseract)" atau toggle Offline. Data di layar tetap aman.`;
  }

  if (statusCode !== null && statusCode >= 500 && statusCode <= 599) {
    const brief = rawMsg
      ? rawMsg.replace(/\s*Data di layar(?: dan localStorage)? tetap aman\.?/gi, '').trim()
      : '';
    const detail = brief && !/gagal menghubungi/i.test(brief) ? ` — ${brief}` : '';
    return `Endpoint Gemini OCR bermasalah [${displayUrl}] (HTTP ${statusCode})${detail}. Coba ulangi beberapa saat lagi atau gunakan tombol "Coba OCR Lokal (Tesseract)". Data di layar tetap aman.`;
  }

  if (statusCode !== null) {
    const brief = rawMsg
      ? rawMsg.replace(/\s*Data di layar(?: dan localStorage)? tetap aman\.?/gi, '').trim()
      : fallbackMessage;
    return `${brief} [${displayUrl}] (HTTP ${statusCode}). Data di layar tetap aman.`;
  }

  if (rawMsg) {
    const hasUrl = /https?:\/\//i.test(rawMsg);
    const hasSafety = /data di layar.*tetap aman/i.test(rawMsg);
    const withUrl = hasUrl || !displayUrl || displayUrl === 'belum dikonfigurasi'
      ? rawMsg
      : `${rawMsg} [${displayUrl}]`;
    return hasSafety ? withUrl : `${withUrl} Data di layar tetap aman.`;
  }

  return `${fallbackMessage} [${displayUrl}] Data di layar tetap aman.`;
}

function createMissingProxyErrorResponse(requestedUrl = '/api/ocr-sales'): Response {
  return new Response(
    JSON.stringify({
      error: MISSING_GEMINI_PROXY_MESSAGE,
      target: requestedUrl,
    }),
    {
      status: 503,
      headers: {'Content-Type': 'application/json'},
    },
  );
}

/**
 * Menginstal pembungkus `window.fetch` ringan & idempoten agar modul terkunci seperti `onlineAiOcr.ts`
 * yang memanggil `fetch('/api/ocr-sales', ...)`:
 * - selalu diarahkan ke `VITE_GEMINI_PROXY_URL` build/runtime terbaru (termasuk Google Apps Script `/exec`),
 * - membersihkan sisa cache proxy lama di localStorage agar tidak mengunci URL deployment lawas,
 * - mengubah request ke Apps Script `/exec` menjadi CORS-safe (`text/plain;charset=utf-8` + `redirect: 'follow'`) dan melaporkan URL + HTTP status saat gagal.
 */
export function installApiFetchRewrite(): void {
  clearStaleGeminiProxyStorage();

  try {
    if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
      return;
    }
    if (isSameOriginExpressLocation(window.location)) {
      return;
    }
    const win = window as unknown as Record<string, unknown>;
    if (win[API_FETCH_PATCHED_FLAG]) {
      return;
    }

    const descriptor = Object.getOwnPropertyDescriptor(window, 'fetch');
    if (descriptor && descriptor.configurable === false && descriptor.writable === false) {
      return;
    }
    if (descriptor && descriptor.configurable === false && !descriptor.set) {
      return;
    }

    const originalFetch = window.fetch.bind(window);
    const wrappedFetch = (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      try {
        const base = resolveApiBaseUrl();
        const isApiString =
          typeof input === 'string' &&
          (input.startsWith('/api/') || input.startsWith('./api/'));
        const isApiUrl =
          input instanceof URL &&
          input.origin === window.location.origin &&
          input.pathname.startsWith('/api/');
        let isApiRequest = false;
        let parsedRequestUrl: URL | null = null;
        if (!isApiString && !isApiUrl && typeof Request !== 'undefined' && input instanceof Request) {
          parsedRequestUrl = new URL(input.url, window.location.href);
          isApiRequest =
            parsedRequestUrl.origin === window.location.origin &&
            parsedRequestUrl.pathname.startsWith('/api/');
        }

        if (isApiString || isApiUrl || isApiRequest) {
          const relPath = isApiString
            ? extractApiRelativePath(input as string) || '/api/ocr-sales'
            : isApiUrl
              ? `${(input as URL).pathname}${(input as URL).search}`
              : parsedRequestUrl
                ? `${parsedRequestUrl.pathname}${parsedRequestUrl.search}`
                : '/api/ocr-sales';

          if (!base && !isOnlineGeminiEndpointAvailable()) {
            return Promise.resolve(createMissingProxyErrorResponse(relPath));
          }
          if (base) {
            const targetUrl = isAppsScriptExecUrl(base)
              ? base
              : `${base}${relPath}`;
            if (isApiRequest && typeof Request !== 'undefined' && input instanceof Request) {
              return (input as Request)
                .clone()
                .text()
                .then((bodyText) =>
                  executeProxyFetch(
                    targetUrl,
                    relPath,
                    {
                      method: input.method,
                      headers: init?.headers ?? input.headers,
                      body: init?.body ?? (bodyText || undefined),
                      signal: init?.signal ?? input.signal,
                    },
                    originalFetch,
                  ),
                );
            }
            return executeProxyFetch(targetUrl, relPath, init, originalFetch);
          }
        }

        // Tangani juga pemanggilan langsung ke URL Apps Script `/exec` atau proxy terkonfigurasi
        const rawUrl =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : typeof Request !== 'undefined' && input instanceof Request
                ? input.url
                : '';
        if (rawUrl && (isAppsScriptExecUrl(rawUrl) || (base && rawUrl.startsWith(base)))) {
          return executeProxyFetch(rawUrl, '', init, originalFetch);
        }
      } catch {
        // Abaikan error rewrite URL dan lanjutkan dengan fetch asli
      }
      return originalFetch(input, init);
    };

    Object.defineProperty(window, 'fetch', {
      value: wrappedFetch,
      configurable: true,
      writable: true,
      enumerable: true,
    });
    win[API_FETCH_PATCHED_FLAG] = true;
  } catch {
    // Jangan gagalkan boot aplikasi bila environment mengunci window.fetch (getter-only)
  }
}

