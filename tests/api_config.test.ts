import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_REMOTE_OCR_API_BASE,
  STORAGE_GEMINI_PROXY_URL_KEY,
  buildProxyFetchInit,
  executeProxyFetch,
  extractTextFromGeminiProxyResponse,
  formatOcrServerError,
  getMissingGeminiProxyErrorMessage,
  installApiFetchRewrite,
  isAppsScriptExecUrl,
  isCloudEndpointUnavailableError,
  isOnlineGeminiEndpointAvailable,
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

test('Konfigurasi default & workflow memakai URL proxy Google Apps Script terbaru tanpa URL lama / Cloud Run mati', () => {
  assert.equal(
    DEFAULT_REMOTE_OCR_API_BASE,
    'https://script.google.com/macros/s/AKfycbzcl78T0PAReIAY-gR7K5BK0Pg5ynY2xoM91irlOkDwqc4F0KsKV89fwMFKD0w0UgXrVA/exec',
  );

  const workflowSource = fs.readFileSync(
    path.resolve(process.cwd(), '.github/workflows/deploy-pages.yml'),
    'utf8',
  );
  const envExampleSource = fs.readFileSync(
    path.resolve(process.cwd(), '.env.example'),
    'utf8',
  );
  const apiConfigSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/utils/apiConfig.ts'),
    'utf8',
  );

  // Pastikan tidak ada referensi URL deployment lama
  assert.doesNotMatch(workflowSource, /ais-pre-[^'"]+\.run\.app|AKfycbYSHgZb29dCC|AKfycbyWzYv/i);
  assert.doesNotMatch(envExampleSource, /ais-pre-[^'"]+\.run\.app|AKfycbYSHgZb29dCC|AKfycbyWzYv/i);
  assert.doesNotMatch(apiConfigSource, /ais-pre-[^'"]+\.run\.app|AKfycbYSHgZb29dCC|AKfycbyWzYv/i);

  // Pastikan URL deployment terbaru aktif di workflow, env example, dan config
  const newProxyUrl =
    'https://script.google.com/macros/s/AKfycbzcl78T0PAReIAY-gR7K5BK0Pg5ynY2xoM91irlOkDwqc4F0KsKV89fwMFKD0w0UgXrVA/exec';
  assert.match(workflowSource, new RegExp(newProxyUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(envExampleSource, new RegExp(newProxyUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(apiConfigSource, new RegExp(newProxyUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('normalizeApiBaseUrl membersihkan trailing slash dan akhiran /api', () => {
  assert.equal(
    normalizeApiBaseUrl('https://gemini-proxy.example.com/'),
    'https://gemini-proxy.example.com',
  );
  assert.equal(
    normalizeApiBaseUrl('https://gemini-proxy.example.com/api/'),
    'https://gemini-proxy.example.com',
  );
  assert.equal(
    normalizeApiBaseUrl('  https://gemini-proxy.example.com/api  '),
    'https://gemini-proxy.example.com',
  );
  assert.equal(normalizeApiBaseUrl(''), '');
});

test('GitHub Pages mengarahkan /api/* ke proxy Gemini bila dikonfigurasi & menolak POST saat belum dikonfigurasi', async () => {
  const ghLoc = {
    protocol: 'https:',
    hostname: 'cobain-apk.github.io',
    port: '',
    origin: 'https://cobain-apk.github.io',
    href: 'https://cobain-apk.github.io/Kalkulator-Cimol/',
  };

  assert.equal(isOnlineGeminiEndpointAvailable({location: ghLoc, configuredBase: ''}), false);
  assert.equal(resolveApiBaseUrl({location: ghLoc, configuredBase: ''}), '');

  assert.equal(
    isOnlineGeminiEndpointAvailable({
      location: ghLoc,
      configuredBase: 'https://gemini-proxy.example.com/',
    }),
    true,
  );
  assert.equal(
    resolveApiUrl('/api/ocr-sales', {
      location: ghLoc,
      configuredBase: 'https://gemini-proxy.example.com/',
    }),
    'https://gemini-proxy.example.com/api/ocr-sales',
  );
  assert.equal(
    resolveApiUrl('/api/count-physical-stock', {
      location: ghLoc,
      configuredBase: 'https://gemini-proxy.example.com/',
    }),
    'https://gemini-proxy.example.com/api/count-physical-stock',
  );

  // Subpath Tesseract aman untuk cobain-apk.github.io/Kalkulator-Cimol/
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

  // Tanpa konfigurasi khusus, default otomatis memakai DEFAULT_REMOTE_OCR_API_BASE
  assert.equal(isOnlineGeminiEndpointAvailable({location: ghLoc}), true);
  assert.equal(resolveApiBaseUrl({location: ghLoc}), DEFAULT_REMOTE_OCR_API_BASE);
  assert.equal(resolveApiUrl('/api/ocr-sales', {location: ghLoc}), DEFAULT_REMOTE_OCR_API_BASE);

  // Simulasi fetch('/api/ocr-sales') di GitHub Pages: otomatis diarahkan ke DEFAULT_REMOTE_OCR_API_BASE
  const prevWin = (globalThis as Record<string, unknown>).window;
  let interceptedUrl = '';
  let interceptedInit: RequestInit | undefined;
  const mockWin: Record<string, unknown> = {
    location: ghLoc,
    fetch: async (u: string, init?: RequestInit) => {
      interceptedUrl = u;
      interceptedInit = init;
      return new Response(JSON.stringify({ok: true, text: 'HASIL OCR'}));
    },
  };
  (globalThis as Record<string, unknown>).window = mockWin;
  try {
    installApiFetchRewrite();
    const res = await (mockWin.fetch as (u: string, init?: RequestInit) => Promise<Response>)(
      '/api/ocr-sales',
      {method: 'POST', body: JSON.stringify({imageBase64: 'abc', mimeType: 'image/jpeg'})},
    );
    assert.equal(res.status, 200);
    assert.equal(interceptedUrl, DEFAULT_REMOTE_OCR_API_BASE);
    assert.equal(interceptedInit?.redirect, 'follow');
  } finally {
    if (prevWin === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWin;
    }
  }
});

test('Server Express lokal (localhost:3000) tetap memakai same-origin /api/* untuk Gemini', () => {
  const localExpressLoc = {
    protocol: 'http:',
    hostname: 'localhost',
    port: '3000',
    origin: 'http://localhost:3000',
  };
  assert.equal(isOnlineGeminiEndpointAvailable({location: localExpressLoc}), true);
  assert.equal(
    resolveApiBaseUrl({location: localExpressLoc, configuredBase: 'https://gemini-proxy.example.com'}),
    '',
  );
  assert.equal(resolveApiUrl('/api/ocr-sales', {location: localExpressLoc}), '/api/ocr-sales');
});

test('isCloudEndpointUnavailableError mendeteksi HTTP 404/405/CORS/network error', () => {
  assert.equal(isCloudEndpointUnavailableError(405), true);
  assert.equal(isCloudEndpointUnavailableError(404), true);
  assert.equal(isCloudEndpointUnavailableError(502), true);
  assert.equal(isCloudEndpointUnavailableError(new Error('HTTP Error 405 saat membaca foto di server.')), true);
  assert.equal(isCloudEndpointUnavailableError(new Error('HTTP Error 404 saat membaca PDF di server.')), true);
  assert.equal(isCloudEndpointUnavailableError(new TypeError('Failed to fetch')), true);
  assert.equal(isCloudEndpointUnavailableError(new Error('CORS policy blocked')), true);
  assert.equal(isCloudEndpointUnavailableError(new Error('Teks struk kosong')), false);
});

test('formatOcrServerError memberi pesan jelas untuk HTTP 405, 502, dan jaringan/CORS tanpa menghapus data', () => {
  const msg405 = formatOcrServerError(new Error('HTTP Error 405 saat membaca foto di server.'));
  assert.match(msg405, /405/i);
  assert.match(msg405, /Proxy Gemini/i);
  assert.match(msg405, /Data di layar tetap aman/i);

  const msgNet = formatOcrServerError(new TypeError('Failed to fetch'));
  assert.match(msgNet, /Gemini/i);
  assert.match(msgNet, /Data di layar.*tetap aman/i);

  const msg502 = formatOcrServerError(502);
  assert.match(msg502, /HTTP 502/i);
  assert.match(msg502, /Coba OCR Lokal/i);
  assert.match(msg502, /Data di layar tetap aman/i);
});

test('Aturan Outlet otomatis dari struk + Petugas SO tidak dihapus oleh isLegacySeededOutletOrPetugas', () => {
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

test('public/sw.js mem-bypass semua request non-GET, cross-origin, dan endpoint /api/ / Gemini dengan cache v8', () => {
  const swSource = fs.readFileSync(path.resolve(process.cwd(), 'public/sw.js'), 'utf8');
  assert.match(swSource, /hitung-cimol-bojot-aa-v8/);
  assert.match(swSource, /if\s*\(request\.method\s*!==\s*'GET'\)\s*\{\s*return;\s*\}/);
  assert.match(swSource, /if\s*\(url\.origin\s*!==\s*self\.location\.origin\)\s*\{\s*return;\s*\}/);
  assert.match(swSource, /if\s*\(isApiOrOnlineOcrPath\(url\.pathname\)\)\s*\{\s*return;\s*\}/);
  assert.match(swSource, /ocr-sales/);
  assert.match(swSource, /gemini/);
  assert.match(swSource, /count-physical-stock/);
});

test('Google Apps Script (/exec) mempertahankan URL utuh, memakai text/plain CORS-safe + redirect follow, dan menghapus cache localStorage lama', async () => {
  const gasUrl = 'https://script.google.com/macros/s/AKfycbTestFreshDeployment123/exec';
  const ghLoc = {
    protocol: 'https:',
    hostname: 'cobain-apk.github.io',
    port: '',
    origin: 'https://cobain-apk.github.io',
  };

  assert.equal(isAppsScriptExecUrl(gasUrl), true);
  assert.equal(isAppsScriptExecUrl('https://gemini-proxy.example.com'), false);

  // /exec tidak boleh ditambah /api/ocr-sales di belakangnya
  assert.equal(resolveApiUrl('/api/ocr-sales', {location: ghLoc, configuredBase: gasUrl}), gasUrl);
  assert.equal(
    resolveApiUrl('/api/count-physical-stock', {location: ghLoc, configuredBase: gasUrl}),
    gasUrl,
  );

  // Cache localStorage lama tidak boleh mengunci / meng-override build runtime
  const prevWin = (globalThis as Record<string, unknown>).window;
  const storageMap = new Map<string, string>([
    [STORAGE_GEMINI_PROXY_URL_KEY, 'https://script.google.com/macros/s/AKfycbOldCached/exec'],
  ]);
  const mockWin: Record<string, unknown> = {
    location: ghLoc,
    localStorage: {
      getItem: (k: string) => storageMap.get(k) ?? null,
      removeItem: (k: string) => {
        storageMap.delete(k);
      },
    },
    fetch: async () => new Response('{}'),
  };
  (globalThis as Record<string, unknown>).window = mockWin;
  try {
    installApiFetchRewrite();
    assert.equal(storageMap.has(STORAGE_GEMINI_PROXY_URL_KEY), false);
    assert.equal(resolveApiBaseUrl({location: ghLoc}), DEFAULT_REMOTE_OCR_API_BASE);
    assert.notEqual(
      resolveApiBaseUrl({location: ghLoc}),
      'https://script.google.com/macros/s/AKfycbOldCached/exec',
    );
  } finally {
    if (prevWin === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWin;
    }
  }

  // Request init untuk GAS /exec memakai text/plain + redirect: follow + metadata endpoint
  const gasInit = buildProxyFetchInit(gasUrl, '/api/ocr-sales', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({imageBase64: 'data:image/jpeg;base64,abc', mimeType: 'image/jpeg'}),
  });
  assert.equal(gasInit.redirect, 'follow');
  assert.equal(gasInit.mode, 'cors');
  assert.deepEqual(gasInit.headers, {'Content-Type': 'text/plain;charset=utf-8'});
  const parsedBody = JSON.parse(String(gasInit.body)) as {endpoint?: string; route?: string};
  assert.equal(parsedBody.endpoint, '/api/ocr-sales');
  assert.equal(parsedBody.route, '/api/ocr-sales');

  const gasPdfInit = buildProxyFetchInit(gasUrl, '/api/ocr-sales', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({imageBase64: 'data:application/pdf;base64,JVBERi0xLjU='}),
  });
  const parsedPdfBody = JSON.parse(String(gasPdfInit.body)) as {
    imageBase64?: string;
    mimeType?: string;
  };
  assert.equal(parsedPdfBody.imageBase64, 'JVBERi0xLjU=');
  assert.equal(parsedPdfBody.mimeType, 'application/pdf');

  // Kegagalan fetch/CORS pada GAS /exec menyertakan URL lengkap + HTTP 0
  await assert.rejects(
    () =>
      executeProxyFetch(
        gasUrl,
        '/api/ocr-sales',
        {method: 'POST', body: '{}'},
        async () => {
          throw new TypeError('Failed to fetch');
        },
      ),
    (err: unknown) => {
      assert(err instanceof Error);
      assert.match(err.message, /AKfycbTestFreshDeployment123\/exec/);
      assert.match(err.message, /HTTP 0/);
      return true;
    },
  );

  // Respon HTML otorisasi Google (200 OK text/html) dikonversi menjadi error terstruktur HTTP 401 dengan URL lengkap
  const authRes = await executeProxyFetch(
    gasUrl,
    '/api/ocr-sales',
    {method: 'POST', body: '{}'},
    async () =>
      new Response('<html><title>Sign in - Google Accounts</title></html>', {
        status: 200,
        headers: {'Content-Type': 'text/html'},
      }),
  );
  assert.equal(authRes.status, 401);
  const authPayload = (await authRes.json()) as {error?: string};
  assert.match(authPayload.error ?? '', /AKfycbTestFreshDeployment123\/exec/);
  assert.match(authPayload.error ?? '', /HTTP 401/);

  // formatOcrServerError menampilkan URL lengkap, HTTP status, dan menjaga data tetap aman
  const formattedCors = formatOcrServerError(new TypeError('Failed to fetch'), 'Gagal', gasUrl);
  assert.match(formattedCors, /AKfycbTestFreshDeployment123\/exec/);
  assert.match(formattedCors, /HTTP 0/);
  assert.match(formattedCors, /Anyone/i);
  assert.match(formattedCors, /Data di layar tetap aman/);
});

test('Parser respons proxy Gemini OCR menerima format { ok, model, data } maupun { text, rawText }, dan mempertahankan error asli server', async () => {
  // 1. Format A: { ok: true, model: '...', data: '...' }
  const resA = extractTextFromGeminiProxyResponse({
    ok: true,
    model: 'gemini-2.5-flash',
    data: 'CIMOL BOJOT AA - Alun-alun Bekasi\nTotal 10 120.000',
  });
  assert.equal(resA.ok, true);
  assert.equal(resA.model, 'gemini-2.5-flash');
  assert.equal(resA.rawText, 'CIMOL BOJOT AA - Alun-alun Bekasi\nTotal 10 120.000');
  assert.equal(resA.text, 'CIMOL BOJOT AA - Alun-alun Bekasi\nTotal 10 120.000');

  // 2. Format A dengan data object: { ok: true, model: '...', data: { text: '...' } }
  const resAObj = extractTextFromGeminiProxyResponse({
    ok: true,
    model: 'gemini-1.5-flash',
    data: {text: 'CIMOL MOZZA PORSI BESAR 22.000 1 22.000'},
  });
  assert.equal(resAObj.ok, true);
  assert.equal(resAObj.rawText, 'CIMOL MOZZA PORSI BESAR 22.000 1 22.000');

  // 3. Format B: { text: '...', rawText: '...' }
  const resB = extractTextFromGeminiProxyResponse({
    text: 'CIMOL AYAM PORSI BESAR',
    rawText: 'CIMOL AYAM PORSI BESAR',
  });
  assert.equal(resB.ok, true);
  assert.equal(resB.rawText, 'CIMOL AYAM PORSI BESAR');

  // 4. Format B variasi text saja / rawText saja
  const resBTextOnly = extractTextFromGeminiProxyResponse({text: 'CIMOL BEEF 11.000'});
  assert.equal(resBTextOnly.rawText, 'CIMOL BEEF 11.000');

  const resBRawOnly = extractTextFromGeminiProxyResponse({rawText: 'CIMOL BOJOT 12.000'});
  assert.equal(resBRawOnly.rawText, 'CIMOL BOJOT 12.000');

  // 5. Format C: { ok: false, error: '...', model: '...' }
  const resErr = extractTextFromGeminiProxyResponse({
    ok: false,
    error: 'Quota Gemini API terlampaui untuk project ini.',
    model: 'gemini-2.5-flash',
  });
  assert.equal(resErr.ok, false);
  assert.equal(resErr.error, 'Quota Gemini API terlampaui untuk project ini.');
  assert.equal(resErr.model, 'gemini-2.5-flash');

  // 6. Normalisasi executeProxyFetch mengubah { ok, model, data } menjadi response dengan rawText
  const proxyUrl = 'https://my-proxy.example.com/api/ocr-sales';
  const fetchMockSuccess = async () =>
    new Response(
      JSON.stringify({
        ok: true,
        model: 'gemini-2.5-flash',
        data: 'CIMOL BOJOT AA Alun-alun Bekasi\nTotal 1 22.000',
      }),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    );
  const normalizedSuccess = await executeProxyFetch(proxyUrl, '/api/ocr-sales', {}, fetchMockSuccess);
  assert.equal(normalizedSuccess.status, 200);
  const jsonSuccess = (await normalizedSuccess.json()) as {rawText?: string; text?: string; ok?: boolean};
  assert.equal(jsonSuccess.ok, true);
  assert.equal(jsonSuccess.rawText, 'CIMOL BOJOT AA Alun-alun Bekasi\nTotal 1 22.000');
  assert.equal(jsonSuccess.text, 'CIMOL BOJOT AA Alun-alun Bekasi\nTotal 1 22.000');

  // 7. Normalisasi executeProxyFetch mengubah respons { ok: false, error: '...' } menjadi status error dan pesan asli
  const fetchMockFail = async () =>
    new Response(
      JSON.stringify({
        ok: false,
        error: 'API Key Gemini invalid atau belum diizinkan',
        model: 'gemini-2.5-flash',
      }),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    );
  const normalizedFail = await executeProxyFetch(proxyUrl, '/api/ocr-sales', {}, fetchMockFail);
  assert.equal(normalizedFail.status, 502);
  const jsonFail = (await normalizedFail.json()) as {error?: string; ok?: boolean};
  assert.equal(jsonFail.ok, false);
  assert.match(jsonFail.error ?? '', /API Key Gemini invalid/);

  // 8. formatOcrServerError menampilkan pesan error asli server (bukan sekadar kosong)
  const formatted502 = formatOcrServerError(
    new Error('Resource has been exhausted (e.g. check quota)'),
    'Gagal membaca foto',
    proxyUrl,
  );
  assert.match(formatted502, /Resource has been exhausted/);
  assert.match(formatted502, /my-proxy\.example\.com/);
  assert.match(formatted502, /Data di layar tetap aman/);
});

test('Bagian 2. Penjualan: Panduan multi-kolom dihapus & panel Hasil Teks foto auto-hide / collapsed default', () => {
  const panelSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/SalesPhotoOcrPanel.tsx'),
    'utf8',
  );

  // 1. Blok panduan foto struk multi-kolom telah dihapus
  assert.doesNotMatch(panelSource, /Panduan Foto Struk Multi-Kolom/);
  assert.doesNotMatch(panelSource, /showMultiColGuide/);

  // 2. isOcrTextOpen default false (collapsed) & tidak auto-open saat scan atau ada teks
  assert.match(panelSource, /const\s*\[isOcrTextOpen,\s*setIsOcrTextOpen\]\s*=\s*useState\(false\);/);
  assert.doesNotMatch(panelSource, /setIsOcrTextOpen\(true\)/);

  // 3. Header accordion Hasil Teks dari Foto tetap tersedia untuk dibuka manual
  assert.match(panelSource, /Hasil Teks dari Foto \(Bisa Diedit\)/);
  assert.match(panelSource, /onClick=\{\(\)\s*=>\s*setIsOcrTextOpen\(\(prev\)\s*=>\s*!prev\)\}/);
});
