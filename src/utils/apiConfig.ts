export const DEFAULT_REMOTE_OCR_API_BASE = '';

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
 * Membersihkan base URL API/proxy Gemini agar tidak memiliki trailing slash atau akhiran `/api`.
 */
export function normalizeApiBaseUrl(raw?: string | null): string {
  if (typeof raw !== 'string') return '';
  let trimmed = raw.trim();
  if (!trimmed) return '';
  trimmed = trimmed.replace(/\/+$/, '');
  if (/\/api$/i.test(trimmed)) {
    trimmed = trimmed.slice(0, -4).replace(/\/+$/, '');
  }
  return trimmed;
}

/**
 * Memvalidasi URL proxy Gemini yang diinput manual agar hanya menerima http/https yang valid.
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

export function getConfiguredGeminiProxyUrl(): string {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return '';
  }
  try {
    const stored = window.localStorage.getItem(STORAGE_GEMINI_PROXY_URL_KEY) ?? '';
    const normalized = normalizeApiBaseUrl(stored);
    return normalized && isValidProxyHttpUrl(normalized) ? normalized : '';
  } catch {
    return '';
  }
}

export function setConfiguredGeminiProxyUrl(rawUrl: string): string {
  const normalized = normalizeApiBaseUrl(rawUrl);
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return normalized;
  }
  try {
    if (!normalized) {
      window.localStorage.removeItem(STORAGE_GEMINI_PROXY_URL_KEY);
      return '';
    }
    if (!isValidProxyHttpUrl(normalized)) {
      throw new Error('URL proxy Gemini harus diawali https:// atau http://');
    }
    window.localStorage.setItem(STORAGE_GEMINI_PROXY_URL_KEY, normalized);
    return normalized;
  } catch (err) {
    if (err instanceof Error && /https?:\/\//i.test(err.message)) {
      throw err;
    }
    return normalized;
  }
}

function readEnvConfiguredApiBaseUrl(): string {
  const viteEnv =
    typeof import.meta !== 'undefined'
      ? (import.meta as unknown as {env?: Record<string, string | undefined>}).env
      : undefined;
  return normalizeApiBaseUrl(
    viteEnv?.VITE_GEMINI_PROXY_URL ??
      viteEnv?.VITE_GEMINI_OCR_ENDPOINT ??
      viteEnv?.VITE_OCR_API_BASE_URL ??
      viteEnv?.VITE_OCR_API_URL ??
      '',
  );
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
 * - Jika berjalan di hosting statis seperti `*.github.io`, kembalikan URL proxy yang dikonfigurasi
 *   (`localStorage` / `VITE_GEMINI_PROXY_URL` / `VITE_OCR_API_BASE_URL`), atau '' jika belum dikonfigurasi
 *   (tanpa pernah hardcode URL preview Cloud Run yang mati).
 */
export function resolveApiBaseUrl(options: ResolveApiBaseOptions = {}): string {
  const configured =
    options.configuredBase !== undefined
      ? normalizeApiBaseUrl(options.configuredBase)
      : getConfiguredGeminiProxyUrl() || readEnvConfiguredApiBaseUrl();

  const runtimeLocation =
    options.location ??
    (typeof window !== 'undefined' ? window.location : undefined);

  if (isSameOriginExpressLocation(runtimeLocation)) {
    return '';
  }

  if (!isKnownStaticOrPreviewLocation(runtimeLocation) && !configured) {
    return '';
  }

  const candidate = configured || DEFAULT_REMOTE_OCR_API_BASE;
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
 * atau URL proxy Gemini yang telah dikonfigurasi).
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
 * Mengubah path endpoint `/api/...` menjadi URL tujuan lengkap sesuai konfigurasi Gemini proxy / runtime.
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
  return base ? `${base}${relPath}` : relPath;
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
 * Mendeteksi kegagalan endpoint Gemini OCR (HTTP 404/405/401/403/5xx, CORS, atau network/offline error).
 */
export function isCloudEndpointUnavailableError(errOrStatus: unknown): boolean {
  if (typeof errOrStatus === 'number') {
    return [401, 403, 404, 405, 408, 500, 502, 503, 504].includes(errOrStatus);
  }
  const msg =
    errOrStatus instanceof Error
      ? errOrStatus.message
      : typeof errOrStatus === 'string'
        ? errOrStatus
        : '';
  if (!msg) return false;
  return (
    /\bHTTP\s*(?:Error\s*)?(?:401|403|404|405|408|500|502|503|504)\b/i.test(msg) ||
    /\b(?:405|404)\b.*(?:not\s+allowed|not\s+found|saat\s+membaca)/i.test(msg) ||
    /method\s+not\s+allowed|not\s+found|failed\s+to\s+fetch|networkerror|load\s+failed|cors|err_failed|fetch\s+error|terlalu\s+lambat|melebihi\s+65\s+detik|offline|koneksi\s+internet|unexpected\s+token\s*'<'|server\s+tujuan.*menolak|tidak\s+dapat\s+terhubung|belum\s+dikonfigurasi/i.test(
      msg,
    )
  );
}

/**
 * Memformat pesan error OCR/Gemini agar jelas bagi pengguna (endpoint belum dikonfigurasi, HTTP 404/405, CORS, kuota/key Gemini)
 * tanpa menyentuh/merusak data yang sudah ada di layar maupun localStorage.
 */
export function formatOcrServerError(
  errOrStatus: unknown,
  fallbackMessage = 'Gagal menghubungi endpoint Gemini OCR.',
): string {
  const statusCode =
    typeof errOrStatus === 'number'
      ? errOrStatus
      : undefined;

  const rawMsg =
    errOrStatus instanceof Error
      ? errOrStatus.message.trim()
      : typeof errOrStatus === 'string'
        ? errOrStatus.trim()
        : '';

  if (/belum dikonfigurasi/i.test(rawMsg) && /gemini|proxy/i.test(rawMsg)) {
    return rawMsg;
  }

  const is405 =
    statusCode === 405 ||
    /\bHTTP\s*(?:Error\s*)?405\b/i.test(rawMsg) ||
    /method\s+not\s+allowed/i.test(rawMsg);

  const apiBase = getActiveApiBaseLabel();

  if (is405) {
    return `Endpoint tujuan (${apiBase}) menolak permintaan POST (HTTP 405 Method Not Allowed). Pastikan URL Proxy Gemini mengarah ke proxy backend aktif (bukan hosting statis GitHub Pages), atau gunakan mode Offline di header. Data di layar tetap aman.`;
  }

  const is404 =
    statusCode === 404 ||
    /\bHTTP\s*(?:Error\s*)?404\b/i.test(rawMsg);

  if (is404) {
    return `Endpoint Gemini OCR (${apiBase}) tidak ditemukan (HTTP 404). Periksa konfigurasi URL Proxy Gemini atau gunakan mode Offline di header. Data di layar tetap aman.`;
  }

  const isNetworkOrCors =
    /failed to fetch|networkerror|load failed|cors|err_failed|fetch error/i.test(rawMsg);

  if (isNetworkOrCors) {
    if (!isOnlineGeminiEndpointAvailable()) {
      return MISSING_GEMINI_PROXY_MESSAGE;
    }
    return `Tidak dapat terhubung ke endpoint Gemini OCR (${apiBase}). Pastikan koneksi internet lancar dan proxy Gemini aktif, atau gunakan toggle Offline di header. Data di layar tetap aman.`;
  }

  if (statusCode === 401 || statusCode === 403 || /\bHTTP\s*(?:Error\s*)?(?:401|403)\b/i.test(rawMsg)) {
    return `Akses ke endpoint Gemini OCR (${apiBase}) ditolak (HTTP ${statusCode ?? '401/403'}). Periksa GEMINI_API_KEY / akses proxy Gemini Anda, atau gunakan tombol "Coba OCR Lokal (Tesseract)". Data di layar tetap aman.`;
  }

  const server5xxMatch = rawMsg.match(/\bHTTP\s*(?:Error\s*)?(5\d{2})\b/i);
  const resolved5xx =
    statusCode && statusCode >= 500 && statusCode <= 599
      ? statusCode
      : server5xxMatch
        ? Number(server5xxMatch[1])
        : null;
  if (resolved5xx) {
    return `Endpoint Gemini OCR (${apiBase}) sedang mengalami gangguan (HTTP ${resolved5xx}). Coba ulangi beberapa saat lagi atau gunakan tombol "Coba OCR Lokal (Tesseract)". Data di layar tetap aman.`;
  }

  if (rawMsg) {
    return rawMsg;
  }
  return fallbackMessage;
}

function createMissingProxyErrorResponse(): Response {
  return new Response(
    JSON.stringify({error: MISSING_GEMINI_PROXY_MESSAGE}),
    {
      status: 503,
      headers: {'Content-Type': 'application/json'},
    },
  );
}

/**
 * Menginstal pembungkus `window.fetch` ringan & idempoten agar modul terkunci seperti `onlineAiOcr.ts`
 * yang memanggil `fetch('/api/ocr-sales', ...)`:
 * - diarahkan ke endpoint/proxy Gemini yang dikonfigurasi (`VITE_GEMINI_PROXY_URL` / `VITE_OCR_API_BASE_URL` / `localStorage`), atau
 * - dicegah agar tidak melempar POST ke static host GitHub Pages (HTTP 405) saat belum ada proxy yang dikonfigurasi.
 */
export function installApiFetchRewrite(): void {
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
          if (!base && !isOnlineGeminiEndpointAvailable()) {
            return Promise.resolve(createMissingProxyErrorResponse());
          }
          if (base) {
            if (isApiString) {
              return originalFetch(resolveApiUrl(input as string), init);
            }
            if (isApiUrl) {
              const urlObj = input as URL;
              return originalFetch(`${base}${urlObj.pathname}${urlObj.search}`, init);
            }
            if (isApiRequest && parsedRequestUrl) {
              const rewritten = `${base}${parsedRequestUrl.pathname}${parsedRequestUrl.search}`;
              const clonedReq = new Request(rewritten, input as Request);
              return originalFetch(clonedReq, init);
            }
          }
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
