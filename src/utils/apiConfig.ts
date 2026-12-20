export const DEFAULT_REMOTE_OCR_API_BASE =
  'https://ais-pre-f26rbuczwwmzcrxggxzied-153483824817.asia-east1.run.app';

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

/**
 * Membersihkan base URL API agar tidak memiliki trailing slash atau akhiran `/api`.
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

function readConfiguredApiBaseUrl(): string {
  const viteEnv =
    typeof import.meta !== 'undefined'
      ? (import.meta as unknown as {env?: Record<string, string | undefined>}).env
      : undefined;
  return normalizeApiBaseUrl(viteEnv?.VITE_OCR_API_BASE_URL ?? '');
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

  // Express + Vite dev / Cloud Run berjalan di *.run.app atau localhost:3000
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

/**
 * Menentukan base URL backend OCR/Express.
 * - Jika berjalan same-origin dengan server Express (`localhost:3000` atau `*.run.app`), kembalikan '' (path relatif `/api/...`).
 * - Jika berjalan di hosting statis seperti `*.github.io`, kembalikan `VITE_OCR_API_BASE_URL` atau fallback Cloud Run proxy.
 */
export function resolveApiBaseUrl(options: ResolveApiBaseOptions = {}): string {
  const configured =
    options.configuredBase !== undefined
      ? normalizeApiBaseUrl(options.configuredBase)
      : readConfiguredApiBaseUrl();

  const runtimeLocation =
    options.location ??
    (typeof window !== 'undefined' ? window.location : undefined);

  if (isSameOriginExpressLocation(runtimeLocation)) {
    return '';
  }

  const protocol = (runtimeLocation?.protocol ?? '').toLowerCase();
  const hostname = (runtimeLocation?.hostname ?? '').toLowerCase();
  const isKnownStaticOrPreview =
    !runtimeLocation ||
    protocol === 'file:' ||
    isStaticHostingHostname(hostname) ||
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '0.0.0.0';

  if (!isKnownStaticOrPreview && !configured) {
    return '';
  }

  const candidate = configured || DEFAULT_REMOTE_OCR_API_BASE;
  if (runtimeLocation?.origin && candidate === normalizeApiBaseUrl(runtimeLocation.origin)) {
    return '';
  }
  return candidate;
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
 * Mengubah path endpoint `/api/...` menjadi URL tujuan lengkap sesuai lingkungan runtime.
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
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return 'server lokal';
}

/**
 * Memformat pesan error OCR/API agar jelas bagi pengguna (termasuk HTTP 405 dari static host atau kendala CORS/jaringan)
 * tanpa menyentuh/merusak data yang sudah ada di layar maupun localStorage.
 */
export function formatOcrServerError(
  errOrStatus: unknown,
  fallbackMessage = 'Gagal menghubungi server OCR.',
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

  const is405 =
    statusCode === 405 ||
    /\bHTTP\s*(?:Error\s*)?405\b/i.test(rawMsg) ||
    /method\s+not\s+allowed/i.test(rawMsg);

  const apiBase = getActiveApiBaseLabel();

  if (is405) {
    return `Server tujuan (${apiBase}) menolak permintaan POST (HTTP 405 Method Not Allowed). Pastikan endpoint OCR mengarah ke server backend Express/Cloud Run yang aktif (bukan hosting statis GitHub Pages), atau gunakan mode Offline di header. Data di layar tetap aman.`;
  }

  const isNetworkOrCors =
    /failed to fetch|networkerror|load failed|cors|err_failed|fetch error/i.test(rawMsg);

  if (isNetworkOrCors) {
    return `Tidak dapat terhubung ke server OCR online (${apiBase}). Pastikan koneksi internet lancar dan server backend sudah aktif/terpublikasi, atau beralih sementara ke mode Offline di header. Data di layar tetap aman.`;
  }

  if (statusCode === 401 || statusCode === 403 || /\bHTTP\s*(?:Error\s*)?(?:401|403)\b/i.test(rawMsg)) {
    return `Akses ke server OCR (${apiBase}) ditolak (HTTP ${statusCode ?? '401/403'}). Pastikan aplikasi backend sudah dipublikasikan untuk akses publik, atau gunakan mode Offline di header. Data di layar tetap aman.`;
  }

  if (rawMsg) {
    return rawMsg;
  }
  return fallbackMessage;
}

/**
 * Menginstal pembungkus `window.fetch` ringan & idempoten agar modul terkunci seperti `onlineAiOcr.ts`
 * yang memanggil `fetch('/api/ocr-sales', ...)` otomatis diarahkan ke backend Cloud Run / `VITE_OCR_API_BASE_URL`
 * saat aplikasi dijalankan dari GitHub Pages atau hosting statis lain.
 */
export function installApiFetchRewrite(): void {
  try {
    if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
      return;
    }
    if (!resolveApiBaseUrl()) {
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
        if (base) {
          if (typeof input === 'string') {
            if (input.startsWith('/api/') || input.startsWith('./api/')) {
              return originalFetch(resolveApiUrl(input), init);
            }
          } else if (input instanceof URL) {
            if (
              input.origin === window.location.origin &&
              input.pathname.startsWith('/api/')
            ) {
              const rewritten = `${base}${input.pathname}${input.search}`;
              return originalFetch(rewritten, init);
            }
          } else if (typeof Request !== 'undefined' && input instanceof Request) {
            const parsedUrl = new URL(input.url, window.location.href);
            if (
              parsedUrl.origin === window.location.origin &&
              parsedUrl.pathname.startsWith('/api/')
            ) {
              const rewritten = `${base}${parsedUrl.pathname}${parsedUrl.search}`;
              const clonedReq = new Request(rewritten, input);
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
