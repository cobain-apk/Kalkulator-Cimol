import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_REMOTE_OCR_API_BASE,
  formatOcrServerError,
  installApiFetchRewrite,
  normalizeApiBaseUrl,
  resolveApiBaseUrl,
  resolveApiUrl,
} from '../src/utils/apiConfig';

test('normalizeApiBaseUrl membersihkan trailing slash dan akhiran /api', () => {
  assert.equal(normalizeApiBaseUrl('https://example.run.app/'), 'https://example.run.app');
  assert.equal(normalizeApiBaseUrl('https://example.run.app/api/'), 'https://example.run.app');
  assert.equal(normalizeApiBaseUrl('  https://example.run.app/api  '), 'https://example.run.app');
  assert.equal(normalizeApiBaseUrl(''), '');
});

test('GitHub Pages mengarahkan /api/ocr-sales ke backend remote (bukan path relatif github.io yang memicu HTTP 405)', () => {
  const ghLoc = {
    protocol: 'https:',
    hostname: 'username.github.io',
    port: '',
    origin: 'https://username.github.io',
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

test('formatOcrServerError memberi pesan jelas untuk HTTP 405 dan error jaringan/CORS', () => {
  const msg405 = formatOcrServerError(new Error('HTTP Error 405 saat membaca foto di server.'));
  assert.match(msg405, /405/i);
  assert.match(msg405, /GitHub Pages/i);
  assert.match(msg405, /Data di layar tetap aman/i);

  const msgNet = formatOcrServerError(new TypeError('Failed to fetch'));
  assert.match(msgNet, /Tidak dapat terhubung ke server OCR online/i);
  assert.match(msgNet, /Data di layar tetap aman/i);
});

test('installApiFetchRewrite aman saat window.fetch berupa getter-only', () => {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const mockWin: Record<string, unknown> = {
    location: {
      protocol: 'https:',
      hostname: 'username.github.io',
      port: '',
      origin: 'https://username.github.io',
      href: 'https://username.github.io/hitung-cimol/',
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

test('public/sw.js mem-bypass semua request non-GET, cross-origin, dan endpoint /api/', () => {
  const swSource = fs.readFileSync(path.resolve(process.cwd(), 'public/sw.js'), 'utf8');
  assert.match(swSource, /if\s*\(request\.method\s*!==\s*'GET'\)\s*\{\s*return;\s*\}/);
  assert.match(swSource, /if\s*\(url\.origin\s*!==\s*self\.location\.origin\)\s*\{\s*return;\s*\}/);
  assert.match(swSource, /if\s*\(isApiOrOnlineOcrPath\(url\.pathname\)\)\s*\{\s*return;\s*\}/);
  assert.match(swSource, /ocr-sales/);
  assert.match(swSource, /count-physical-stock/);
});
