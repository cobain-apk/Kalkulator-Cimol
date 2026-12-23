const CACHE_VERSION = 'hitung-cimol-bojot-aa-v8';
const BASE_URL = new URL('./', self.location.href);

const resolveRelativeUrl = (relPath) => new URL(relPath, BASE_URL).href;

const APP_SHELL_PATHS = [
  './',
  './index.html',
  './manifest.json',
  './icon.svg',
  './pwa-192x192.png',
  './pwa-512x512.png',
  './pwa-maskable-512x512.png',
  './apple-touch-icon.png',
  './vendor/html-to-image.min.js',
];

const STATIC_EXT_RE =
  /\.(?:js|mjs|css|png|jpg|jpeg|webp|svg|ico|woff2?|ttf|wasm|gz|json)$/i;

const DEV_SOURCE_EXT_RE = /\.(?:tsx?|jsx?|map)$/i;

function isApiOrOnlineOcrPath(pathname) {
  const lower = pathname.toLowerCase();
  return (
    lower.includes('/api/') ||
    /(?:^|\/)(?:ocr|ocr-sales|parse-sales-text|ocr-bca|ocr-tiktok|ocr-gofood|count-physical-stock|ocr-stock-opname|health|gemini|generativelanguage|openai|anthropic|vision)(?:\/|$|\.)/i.test(
      lower,
    )
  );
}

function isDevModulePath(pathname) {
  return (
    pathname.startsWith('/@') ||
    pathname.includes('/node_modules/') ||
    DEV_SOURCE_EXT_RE.test(pathname)
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) =>
        Promise.allSettled(
          APP_SHELL_PATHS.map((relPath) =>
            cache
              .add(new Request(resolveRelativeUrl(relPath), { cache: 'reload' }))
              .catch(() => undefined),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_VERSION)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // 1. Network-only / bypass cache for ALL non-GET requests (POST, PUT, DELETE, etc.)
  if (request.method !== 'GET') {
    return;
  }

  const url = new URL(request.url);

  // 2. Network-only / bypass cache for ALL external origins & external APIs
  if (url.origin !== self.location.origin) {
    return;
  }

  // 3. Network-only / NEVER cache online OCR & API endpoints
  if (isApiOrOnlineOcrPath(url.pathname)) {
    return;
  }

  // 4. Bypass Vite dev server module/HMR routes
  if (isDevModulePath(url.pathname)) {
    return;
  }

  // 5. Navigation requests: Network-first with offline App Shell fallback (jangan cache HTML dev Vite)
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(async (res) => {
          if (res && res.ok) {
            const copy = res.clone();
            copy
              .text()
              .then((html) => {
                if (html && !html.includes('/@vite/client')) {
                  return caches
                    .open(CACHE_VERSION)
                    .then((cache) => cache.put(resolveRelativeUrl('./index.html'), res.clone()));
                }
              })
              .catch(() => {});
          }
          return res;
        })
        .catch(async () => {
          const cachedIndex = await caches.match(resolveRelativeUrl('./index.html'));
          if (cachedIndex) return cachedIndex;
          const cachedRoot = await caches.match(resolveRelativeUrl('./'));
          return cachedRoot || Response.error();
        }),
    );
    return;
  }

  // 6. Static assets (HTML, CSS, JS, images, icons, Tesseract local files): Cache-First
  const isSrcAsset = url.pathname.includes('/src/assets/');
  const isUnbundledSrcCode = url.pathname.includes('/src/') && !isSrcAsset;
  const isStaticAsset =
    url.pathname.includes('/assets/') ||
    isSrcAsset ||
    url.pathname.includes('/tesseract/') ||
    url.pathname.includes('/vendor/') ||
    (!isUnbundledSrcCode && STATIC_EXT_RE.test(url.pathname));

  if (isStaticAsset) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((res) => {
          const ct = (res.headers && res.headers.get('content-type')) || '';
          const isHtmlResponse = /text\/html/i.test(ct);
          if (res && res.ok && !isHtmlResponse && !isApiOrOnlineOcrPath(url.pathname)) {
            const copy = res.clone();
            caches
              .open(CACHE_VERSION)
              .then((cache) => cache.put(request, copy))
              .catch(() => {});
          }
          return res;
        });
      }),
    );
    return;
  }

  // 7. Other same-origin non-API GET requests: Network falling back to Cache
  event.respondWith(
    fetch(request)
      .then((res) => {
        const ct = (res.headers && res.headers.get('content-type')) || '';
        const looksLikeFile = STATIC_EXT_RE.test(url.pathname);
        if (res && res.ok && !(looksLikeFile && /text\/html/i.test(ct)) && !isApiOrOnlineOcrPath(url.pathname)) {
          const copy = res.clone();
          caches
            .open(CACHE_VERSION)
            .then((cache) => cache.put(request, copy))
            .catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(request)),
  );
});
