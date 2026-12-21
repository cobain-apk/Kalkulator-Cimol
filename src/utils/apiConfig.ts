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

/**
 * Menyiapkan RequestInit yang aman untuk Google Apps Script (`/exec`):
 * - Menggunakan `Content-Type: text/plain;charset=utf-8` untuk menghindari CORS preflight OPTIONS yang ditolak Apps Script.
 * - Memasang `redirect: 'follow'` dan menyisipkan metadata `endpoint`/`route` ke JSON body.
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
        if (
          typeof sanitizedPayload.imageBase64 === 'string' &&
          /^data:application\/pdf;base64,/i.test(sanitizedPayload.imageBase64)
        ) {
          sanitizedPayload.imageBase64 = sanitizedPayload.imageBase64.replace(
            /^data:application\/pdf;base64,/i,
            '',
          );
          if (!sanitizedPayload.mimeType) {
            sanitizedPayload.mimeType = 'application/pdf';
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

/**
 * Mengekstrak teks struk dan informasi status/error dari berbagai format respons proxy Gemini:
 * - Format A: { ok: true, model: '...', data: '...' } atau { ok: true, data: { text: '...', rawText: '...' } }
 * - Format B: { text: '...', rawText: '...' } atau { rawText: '...' } atau { text: '...' }
 * - Format C: { ok: false, error: '...', message: '...' }
 * - Format D: raw string / kandidat Gemini
 */
export function extractTextFromGeminiProxyResponse(json: unknown): {
  rawText?: string;
  text?: string;
  error?: string;
  model?: string;
  ok?: boolean;
} {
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
  const model = typeof obj.model === 'string' ? obj.model : undefined;
  const isOkExplicitFalse = obj.ok === false;

  // Jika proxy secara eksplisit mengembalikan { ok: false, ... }
  if (isOkExplicitFalse) {
    const errorMsg =
      (typeof obj.error === 'string' && obj.error.trim()) ||
      (typeof obj.message === 'string' && obj.message.trim()) ||
      (typeof obj.data === 'string' && obj.data.trim()) ||
      (typeof (obj.data as Record<string, unknown> | undefined)?.error === 'string' &&
        ((obj.data as Record<string, unknown>).error as string).trim()) ||
      (typeof (obj.data as Record<string, unknown> | undefined)?.message === 'string' &&
        ((obj.data as Record<string, unknown>).message as string).trim()) ||
      'Server proxy Gemini mengembalikan status ok: false.';
    return {ok: false, error: errorMsg, model};
  }

  let extracted = '';

  // 1. Cek obj.data (format { ok, model, data })
  if (typeof obj.data === 'string' && obj.data.trim()) {
    extracted = obj.data.trim();
  } else if (obj.data && typeof obj.data === 'object') {
    const d = obj.data as Record<string, unknown>;
    if (typeof d.rawText === 'string' && d.rawText.trim()) {
      extracted = d.rawText.trim();
    } else if (typeof d.text === 'string' && d.text.trim()) {
      extracted = d.text.trim();
    } else if (typeof d.content === 'string' && d.content.trim()) {
      extracted = d.content.trim();
    } else if (typeof d.result === 'string' && d.result.trim()) {
      extracted = d.result.trim();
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

  // Jika tidak ada teks terambil namun terdapat pesan error
  if (!extracted) {
    const errCandidate =
      (typeof obj.error === 'string' && obj.error.trim()) ||
      (typeof obj.message === 'string' && obj.message.trim());
    if (errCandidate) {
      return {ok: false, error: errCandidate, model};
    }
  }

  return {
    ok: obj.ok !== false,
    rawText: extracted,
    text: extracted,
    model,
    error: typeof obj.error === 'string' ? obj.error : undefined,
  };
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
          // Jika proxy mengembalikan status HTTP 200 namun ok === false
          if (parsed.ok === false) {
            const err =
              (typeof parsed.error === 'string' && parsed.error.trim()) ||
              (typeof parsed.message === 'string' && parsed.message.trim()) ||
              (typeof parsed.data === 'string' && parsed.data.trim()) ||
              'Server proxy Gemini mengembalikan status ok: false';
            const status =
              typeof parsed.status === 'number' && parsed.status >= 400
                ? parsed.status
                : 502;
            return new Response(
              JSON.stringify({
                error: `Error dari server proxy Gemini [${targetUrl}] [HTTP ${status}]: ${err}`,
                message: err,
                status,
                endpoint: targetUrl,
                ok: false,
                model: parsed.model,
              }),
              {status, headers: {'Content-Type': 'application/json'}},
            );
          }

          // Format { ok, model, data } atau { text } atau { rawText }:
          // pastikan field rawText dan text selalu terisi agar konsumen apa pun membacanya dengan mulus
          const extracted = extractTextFromGeminiProxyResponse(parsed);
          if (extracted.rawText && (!parsed.rawText || !parsed.text)) {
            return new Response(
              JSON.stringify({
                ...parsed,
                rawText: extracted.rawText,
                text: extracted.rawText,
                model: parsed.model ?? extracted.model,
                ok: true,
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

  // Response non-OK (!res.ok): pastikan jika body bukan JSON tetap membawa status + endpoint URL + ringkasan error
  try {
    const bodyText = await res.clone().text();
    const trimmed = bodyText.trim();
    if (trimmed.startsWith('{')) {
      const parsed = JSON.parse(trimmed) as {
        error?: string;
        message?: string;
        ok?: boolean;
        status?: number;
      } | null;
      if (parsed && (parsed.error || parsed.message)) {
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
 * Mendeteksi kegagalan endpoint Gemini OCR (HTTP 404/405/401/403/5xx, CORS, atau network/offline error).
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
    /method\s+not\s+allowed|not\s+found|failed\s+to\s+fetch|networkerror|load\s+failed|cors|err_failed|fetch\s+error|terlalu\s+lambat|melebihi\s+65\s+detik|offline|koneksi\s+internet|unexpected\s+token\s*'<'|server\s+tujuan.*menolak|tidak\s+dapat\s+terhubung|belum\s+dikonfigurasi|apps\s+script/i.test(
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

