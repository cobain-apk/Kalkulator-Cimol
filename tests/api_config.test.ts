import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_REMOTE_OCR_API_BASE,
  formatOcrServerError,
  installApiFetchRewrite,
  isCloudEndpointUnavailableError,
  normalizeApiBaseUrl,
  resolveApiBaseUrl,
  resolveApiUrl,
  resolveTesseractAssetBase,
} from '../src/utils/apiConfig';
import {
  extractOutletNameFromText,
  formatOutletDisplayLabel,
  isLegacySeededOutletOrPetugas,
} from '../src/utils/receiptParser';

test('normalizeApiBaseUrl membersihkan trailing slash dan akhiran /api', () => {
  assert.equal(normalizeApiBaseUrl('https://example.run.app/'), 'https://example.run.app');
  assert.equal(normalizeApiBaseUrl('https://example.run.app/api/'), 'https://example.run.app');
  assert.equal(normalizeApiBaseUrl('  https://example.run.app/api  '), 'https://example.run.app');
  assert.equal(normalizeApiBaseUrl(''), '');
});

test('GitHub Pages (cobain-apk.github.io/Kalkulator-Cimol) mengarahkan /api/* ke backend remote dan /tesseract ke subpath repo', () => {
  const ghLoc = {
    protocol: 'https:',
    hostname: 'cobain-apk.github.io',
    port: '',
    origin: 'https://cobain-apk.github.io',
    href: 'https://cobain-apk.github.io/Kalkulator-Cimol/',
  };

  assert.equal(
    resolveApiUrl('/api/ocr-sales', {location: ghLoc, configuredBase: ''}),
    `${DEFAULT_REMOTE_OCR_API_BASE}/api/ocr-sales`,
  );
  assert.equal(
    resolveApiUrl('/api/count-physical-stock', {
      location: ghLoc,
      configuredBase: 'https://my-custom-backend.run.app/',
    }),
    'https://my-custom-backend.run.app/api/count-physical-stock',
  );

  const prevDoc = (globalThis as Record<string, unknown>).document;
  (globalThis as Record<string, unknown>).document = {
    baseURI: 'https://cobain-apk.github.io/Kalkulator-Cimol/',
  };
  try {
    assert.equal(
      resolveTesseractAssetBase(),
      'https://cobain-apk.github.io/Kalkulator-Cimol/tesseract',
    );
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      (globalThis as Record<string, unknown>).document = prevDoc;
    }
  }
});

test('Server Express lokal (localhost:3000) dan Cloud Run (*.run.app) tetap memakai same-origin /api/*', () => {
  const localExpressLoc = {
    protocol: 'http:',
    hostname: 'localhost',
    port: '3000',
    origin: 'http://localhost:3000',
  };
  assert.equal(resolveApiBaseUrl({location: localExpressLoc, configuredBase: 'https://remote.run.app'}), '');
  assert.equal(resolveApiUrl('/api/ocr-sales', {location: localExpressLoc}), '/api/ocr-sales');

  const cloudRunLoc = {
    protocol: 'https:',
    hostname: 'ais-pre-f26rbuczwwmzcrxggxzied-153483824817.asia-east1.run.app',
    port: '',
    origin: 'https://ais-pre-f26rbuczwwmzcrxggxzied-153483824817.asia-east1.run.app',
  };
  assert.equal(resolveApiBaseUrl({location: cloudRunLoc}), '');
  assert.equal(resolveApiUrl('/api/ocr-sales', {location: cloudRunLoc}), '/api/ocr-sales');
});

test('isCloudEndpointUnavailableError mendeteksi HTTP 404/405/CORS/network error untuk fallback otomatis Tesseract.js', () => {
  assert.equal(isCloudEndpointUnavailableError(405), true);
  assert.equal(isCloudEndpointUnavailableError(404), true);
  assert.equal(isCloudEndpointUnavailableError(502), true);
  assert.equal(isCloudEndpointUnavailableError(new Error('HTTP Error 405 saat membaca foto di server.')), true);
  assert.equal(isCloudEndpointUnavailableError(new Error('HTTP Error 404 saat membaca PDF di server.')), true);
  assert.equal(isCloudEndpointUnavailableError(new TypeError('Failed to fetch')), true);
  assert.equal(isCloudEndpointUnavailableError(new Error('CORS policy blocked')), true);
  assert.equal(isCloudEndpointUnavailableError(new Error('Teks struk kosong')), false);
});

test('formatOcrServerError memberi pesan jelas untuk HTTP 405 dan error jaringan/CORS', () => {
  const msg405 = formatOcrServerError(new Error('HTTP Error 405 saat membaca foto di server.'));
  assert.match(msg405, /405/i);
  assert.match(msg405, /GitHub Pages/i);
  assert.match(msg405, /Data di layar tetap aman/i);

  const msgNet = formatOcrServerError(new TypeError('Failed to fetch'));
  assert.match(msgNet, /Tidak dapat terhubung ke server OCR online/i);
  assert.match(msgNet, /Data di layar tetap aman/i);
  const msg502 = formatOcrServerError(502);
  assert.match(msg502, /HTTP 502/i);
  assert.match(msg502, /Coba OCR Lokal/i);
  assert.match(msg502, /Data di layar tetap aman/i);
});

test('Aturan Outlet otomatis dari struk + Alun-alun Bekasi & Petugas SO tidak dihapus oleh isLegacySeededOutletOrPetugas', () => {
  const extracted = extractOutletNameFromText('CIMOL BOJOT AA ALUN ALUN BEKASI\nJl. Pramuka No.59');
  assert.equal(formatOutletDisplayLabel(extracted), 'Cimol Bojot AA — Alun-alun Bekasi');
  assert.equal(isLegacySeededOutletOrPetugas('Alun-alun Bekasi'), false);
  assert.equal(isLegacySeededOutletOrPetugas('Jasir14'), false);
});

test('Outlet tidak memakai fallback default Alun-alun Bekasi dan OCR online tidak otomatis pindah ke offline', () => {
  const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  const soSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/StockOpnameSheet.tsx'), 'utf8');
  const panelSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/SalesPhotoOcrPanel.tsx'), 'utf8');

  assert.doesNotMatch(appSource, /DEFAULT_FALLBACK_OUTLET|Alun-alun Bekasi/);
  assert.doesNotMatch(soSource, /Alun-alun Bekasi/);
  assert.doesNotMatch(panelSource, /Alun-alun Bekasi|cloudFallbackNotice|Fallback Default/);
  assert.match(panelSource, /forceLocalOnce/);
  assert.match(panelSource, /Coba OCR Lokal \(Tesseract\)/);
});

test('installApiFetchRewrite aman saat window.fetch berupa getter-only', () => {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const mockWin: Record<string, unknown> = {
    location: {
      protocol: 'https:',
      hostname: 'cobain-apk.github.io',
      port: '',
      origin: 'https://cobain-apk.github.io',
      href: 'https://cobain-apk.github.io/Kalkulator-Cimol/',
    },
  };
  Object.defineProperty(mockWin, 'fetch', {
    get() {
      return async () => new Response('{}');
    },
    configurable: false,
  });
  (globalThis as Record<string, unknown>).window = mockWin;
  try {
    assert.doesNotThrow(() => installApiFetchRewrite());
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  }
});

test('public/sw.js mem-bypass semua request non-GET, cross-origin, dan endpoint /api/ dengan cache v6', () => {
  const swSource = fs.readFileSync(path.resolve(process.cwd(), 'public/sw.js'), 'utf8');
  assert.match(swSource, /hitung-cimol-bojot-aa-v6/);
  assert.match(swSource, /if\s*\(request\.method\s*!==\s*'GET'\)\s*\{\s*return;\s*\}/);
  assert.match(swSource, /if\s*\(url\.origin\s*!==\s*self\.location\.origin\)\s*\{\s*return;\s*\}/);
  assert.match(swSource, /if\s*\(isApiOrOnlineOcrPath\(url\.pathname\)\)\s*\{\s*return;\s*\}/);
  assert.match(swSource, /ocr-sales/);
  assert.match(swSource, /count-physical-stock/);
});
