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

test('Kontrak Code.gs: buildProxyFetchInit menormalkan images[] multi-foto + apiKeys & parser membaca seluruh field diagnostik termasuk HTTP 422 / truncated', async () => {
  const {extractOcrDiagnosticMarkersFromText} = await import('../src/utils/apiConfig');
  const gasUrl = 'https://script.google.com/macros/s/AKfycbTestFreshDeployment123/exec';

  // 1. Payload multi-foto images[] + mimeType + apiKeys + endpoint
  const multiInit = buildProxyFetchInit(gasUrl, '/api/ocr-sales', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      images: [
        {imageBase64: 'data:image/jpeg;base64,fotoSatuBase64==', mimeType: 'image/jpeg'},
        {imageBase64: 'data:image/png;base64,fotoDuaBase64=='},
      ],
      apiKeys: {geminiApiKey: 'test-key-1'},
    }),
  });
  const multiBody = JSON.parse(String(multiInit.body)) as {
    endpoint?: string;
    mimeType?: string;
    apiKeys?: {geminiApiKey?: string};
    images?: Array<{imageBase64?: string; mimeType?: string}>;
  };
  assert.equal(multiBody.endpoint, '/api/ocr-sales');
  assert.equal(multiBody.mimeType, 'image/jpeg');
  assert.equal(multiBody.apiKeys?.geminiApiKey, 'test-key-1');
  assert.equal(multiBody.images?.length, 2);
  assert.equal(multiBody.images?.[0]?.imageBase64, 'fotoSatuBase64==');
  assert.equal(multiBody.images?.[0]?.mimeType, 'image/jpeg');
  assert.equal(multiBody.images?.[1]?.imageBase64, 'fotoDuaBase64==');
  assert.equal(multiBody.images?.[1]?.mimeType, 'image/png');

  // 2. Respons sukses Code.gs dengan needsReview, blurWarnings, reviewItems, finishReason, truncated=false, attempts
  const parsedOk = extractTextFromGeminiProxyResponse({
    ok: true,
    model: 'gemini-3.5-flash-lite',
    data: 'Category:Bundling\nDouble Ngeju 30.000 1 30.000\nBLUR_WARNING: Bagian bawah struk agak buram\n[CEK STRUK] Double Ngeju Menu 2',
    needsReview: true,
    blurWarnings: ['Bagian kanan atas sedikit silau'],
    reviewItems: [{rawName: 'Double Ngeju Menu 2', reason: 'Angka kecil buram'}],
    finishReason: 'STOP',
    truncated: false,
    attempts: [{model: 'gemini-3.5-flash-lite', status: 200}],
  });
  assert.equal(parsedOk.ok, true);
  assert.equal(parsedOk.model, 'gemini-3.5-flash-lite');
  assert.equal(parsedOk.needsReview, true);
  assert.equal(parsedOk.finishReason, 'STOP');
  assert.equal(parsedOk.truncated, false);
  assert.deepEqual(parsedOk.blurWarnings, ['Bagian kanan atas sedikit silau']);
  assert.deepEqual(parsedOk.reviewItems, ['Double Ngeju Menu 2 — Angka kecil buram']);
  assert.equal(Array.isArray(parsedOk.attempts), true);

  const textMarkers = extractOcrDiagnosticMarkersFromText(parsedOk.rawText ?? '');
  assert.deepEqual(textMarkers.blurWarnings, ['Bagian bawah struk agak buram']);
  assert.deepEqual(textMarkers.reviewItems, ['[CEK STRUK] Double Ngeju Menu 2']);

  // 3. Respons HTTP 422 / truncated dari executeProxyFetch wajib mempertahankan rawText parsial + diagnostik tanpa membuang Draft
  const normalized422 = await executeProxyFetch(
    gasUrl,
    '/api/ocr-sales',
    {method: 'POST', body: JSON.stringify({imageBase64: 'abc'})},
    async () =>
      new Response(
        JSON.stringify({
          ok: false,
          status: 422,
          model: 'gemini-3.8-flash',
          rawText: 'Category: Cimol Ayam\nCIMOL AYAM PORSI BESAR 22.000 1 22.000',
          needsReview: true,
          truncated: true,
          finishReason: 'MAX_TOKENS',
          blurWarnings: ['Terpotong di akhir struk'],
          reviewItems: ['[CEK STRUK] Total item belum lengkap'],
          attempts: [
            {model: 'gemini-3.5-flash-lite', status: 429},
            {model: 'gemini-3.8-flash', status: 422},
          ],
          error: 'Hasil OCR terpotong sebelum summary selesai.',
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}},
      ),
  );
  assert.equal(normalized422.status, 422);
  const body422 = (await normalized422.json()) as Record<string, unknown>;
  assert.equal(body422.ok, false);
  assert.equal(body422.truncated, true);
  assert.equal(body422.finishReason, 'MAX_TOKENS');
  assert.equal(body422.needsReview, true);
  assert.match(String(body422.rawText), /CIMOL AYAM PORSI BESAR/);
  assert.deepEqual(body422.blurWarnings, ['Terpotong di akhir struk']);
  assert.equal(Array.isArray(body422.attempts), true);

  // 4. Pastikan panel OCR & App.tsx mengirim endpoint + apiKeys serta memiliki guard Draft (422/truncated)
  const panelSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/SalesPhotoOcrPanel.tsx'),
    'utf8',
  );
  const appSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/App.tsx'),
    'utf8',
  );
  assert.match(panelSource, /endpoint:\s*'\/api\/ocr-sales'/);
  assert.match(panelSource, /images:\s*entries\.map/);
  assert.match(panelSource, /Draft · Tidak Disinkronkan/);
  assert.match(panelSource, /if\s*\(diag\?\.isDraft\)/);
  assert.match(panelSource, /apiKeys:\s*getApiKeysPayload\(\)/);
  // Audit batasan ketat: App.tsx tidak boleh memanggil endpoint online di luar sales
  assert.doesNotMatch(appSource, /endpoint:\s*'\/api\/count-physical-stock'/);
  assert.doesNotMatch(appSource, /endpoint:\s*'\/api\/ocr-bca'/);
});

test('Timeout fetch per percobaan memakai AbortController (HTTP 408), info model/attempt gagal tampil, dan fitur potong cepat tersedia', async () => {
  const {executeProxyFetchWithTimeout} = await import('../src/utils/apiConfig');
  const gasUrl = 'https://script.google.com/macros/s/AKfycbTestFreshDeployment123/exec';

  let sawAbort = false;
  await assert.rejects(
    () =>
      executeProxyFetchWithTimeout(
        gasUrl,
        '/api/ocr-sales',
        {method: 'POST', body: '{}'},
        1000,
        async (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              sawAbort = true;
              const abortErr = new Error('Aborted');
              abortErr.name = 'AbortError';
              reject(abortErr);
            });
          }),
      ),
    (err: unknown) => {
      assert(err instanceof Error);
      assert.match(err.message, /HTTP 408/);
      assert.match(err.message, /AKfycbTestFreshDeployment123\/exec/);
      return true;
    },
  );
  assert.equal(sawAbort, true);

  const formatted408 = formatOcrServerError(
    new Error(`Waktu permintaan ke endpoint ${gasUrl} habis (HTTP 408 Request Timeout).`),
    'Gagal',
    gasUrl,
  );
  assert.match(formatted408, /HTTP 408/);
  assert.match(formatted408, /Potong bagian struk/i);
  assert.match(formatted408, /Coba OCR Lokal \(Tesseract\)/);
  assert.match(formatted408, /Data di layar tetap aman/);

  const panelSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/SalesPhotoOcrPanel.tsx'),
    'utf8',
  );
  assert.match(panelSource, /ONLINE_PER_ATTEMPT_TIMEOUT_MS\s*=\s*28_000/);
  assert.match(panelSource, /executeProxyFetchWithTimeout/);
  assert.match(panelSource, /compressSalesOcrImageForUpload/);
  assert.match(panelSource, /Model terakhir:/);
  assert.match(panelSource, /Attempt gagal:/);
  assert.match(panelSource, /Potong Bagian Struk/);
});

test('Seluruh canvas termasuk ekspor JPG Stock Opname memakai aset lokal offline tanpa CDN luar', () => {
  const localVendorPath = path.resolve(process.cwd(), 'public/vendor/html-to-image.min.js');
  assert.equal(fs.existsSync(localVendorPath), true);
  assert.ok(fs.statSync(localVendorPath).size > 5_000);

  const indexSource = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
  const swSource = fs.readFileSync(path.resolve(process.cwd(), 'public/sw.js'), 'utf8');
  const soSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/StockOpnameSheet.tsx'),
    'utf8',
  );

  assert.doesNotMatch(indexSource, /cdnjs\.cloudflare\.com/i);
  assert.doesNotMatch(soSource, /cdnjs\.cloudflare\.com/i);
  assert.match(indexSource, /\.\/vendor\/html-to-image\.min\.js/);
  assert.match(soSource, /\.\/vendor\/html-to-image\.min\.js/);
  assert.match(swSource, /\.\/vendor\/html-to-image\.min\.js/);
});

test('SW precache ringan tanpa 6 core Tesseract sekaligus, caching on-demand tetap aktif, dan batas memori canvas aman untuk HP RAM kecil', () => {
  const swSource = fs.readFileSync(path.resolve(process.cwd(), 'public/sw.js'), 'utf8');
  const appShellMatch = swSource.match(/const APP_SHELL_PATHS = \[([\s\S]*?)\];/);
  assert.ok(appShellMatch, 'APP_SHELL_PATHS harus ditemukan di public/sw.js');
  const appShellBlock = appShellMatch[1];

  // Tidak mem-precache seluruh core Tesseract (~28 MB) saat instalasi awal
  assert.doesNotMatch(appShellBlock, /tesseract-core|eng\.traineddata\.gz|worker\.min\.js/);
  assert.match(appShellBlock, /\.\/vendor\/html-to-image\.min\.js/);
  // Caching on-demand Cache-First untuk /tesseract/ tetap aktif
  assert.match(swSource, /url\.pathname\.includes\('\/tesseract\/'\)/);

  const receiptOcrSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/utils/offlineReceiptOcr.ts'),
    'utf8',
  );
  const budgetSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/utils/PendukungOCRoffline/canvasMemoryBudget.ts'),
    'utf8',
  );
  assert.match(budgetSource, /export const MAX_HIGHRES_DIM = 2400;/);
  assert.match(budgetSource, /export const MAX_HIGHRES_PIXELS = 6_000_000;/);
  assert.match(receiptOcrSource, /getOfflineReceiptCanvasBudget/);

  const soOcrSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/utils/stockOpnameOfflineOcr.ts'),
    'utf8',
  );
  assert.match(soOcrSource, /const MAX_CANVAS_PIXELS = 6_000_000;/);
  assert.match(soOcrSource, /const MAX_CANVAS_DIM = 3200;/);

  const soSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/StockOpnameSheet.tsx'),
    'utf8',
  );
  assert.match(soSource, /adaptivePixelRatio = isLowMemoryMobile \? 1\.5 : 2;/);
});

test('Code.gs: validasi sintaks, multi-foto /api/ocr-sales dengan fallback key, fixTypos_, missingMod, dan endpoint ditolak', async () => {
  const vm = await import('node:vm');
  const codeGsSource = fs.readFileSync(path.resolve(process.cwd(), 'Code.gs'), 'utf8');

  let fetchCallUrls: string[] = [];
  let fetchPayloads: Array<Record<string, unknown>> = [];
  let mockFetchQueue: Array<{code: number; body: string}> = [];

  const sandbox: Record<string, unknown> = {
    console,
    Date,
    Math,
    JSON,
    Number,
    String,
    Array,
    Object,
    RegExp,
    parseInt,
    isFinite,
    encodeURIComponent,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k: string) => {
          if (k === 'GEMINI_API_KEY') return 'prop-key-1';
          if (k === 'GEMINI_BACKUP_API_KEY') return 'prop-key-2';
          return null;
        },
      }),
    },
    ContentService: {
      MimeType: {JSON: 'application/json'},
      createTextOutput: (txt: string) => ({
        setMimeType: () => ({
          getContent: () => txt,
        }),
      }),
    },
    UrlFetchApp: {
      fetch: (url: string, init: {payload?: string}) => {
        fetchCallUrls.push(url);
        if (init?.payload) {
          fetchPayloads.push(JSON.parse(init.payload));
        }
        const next = mockFetchQueue.shift() ?? {code: 500, body: '{}'};
        return {
          getResponseCode: () => next.code,
          getContentText: () => next.body,
        };
      },
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(codeGsSource, sandbox);

  const doGet = sandbox.doGet as () => {getContent: () => string};
  const doPost = sandbox.doPost as (e: {postData: {contents: string}}) => {getContent: () => string};

  // 1. doGet healthcheck
  const health = JSON.parse(doGet().getContent());
  assert.equal(health.ok, true);
  assert.equal(health.geminiConfigured, true);
  assert.equal(health.hasApiKey, true);
  assert.deepEqual(health.models, [
    'gemini-3.5-flash-lite',
    'gemini-3.8-flash',
    'gemini-4-hydrogen',
    'gemini-helium',
  ]);
  assert.ok(health.supportedEndpoints.includes('/api/ocr-sales'));
  assert.ok(health.supportedEndpoints.includes('/api/ocr-sales-fast'));

  // 2. Multi-foto /api/ocr-sales: attempt 1 (key client) kena 429, fallback ke key script property sukses dengan fixTypos_ & NOISE_RX
  fetchCallUrls = [];
  fetchPayloads = [];
  mockFetchQueue = [
    {code: 429, body: JSON.stringify({error: {message: 'RESOURCE_EXHAUSTED'}})},
    {
      code: 200,
      body: JSON.stringify({
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    rawText:
                      '[Foto 1]\nRINGKASAN\nReportNo : 26-0283\nDouble N\ngeju\nCIMOL MO77A PORSJ KECII\nMIX BOJO\nT BEEF\nITEM SALES 569 000\nOMSET 564 000',
                    needsReview: true,
                    blurWarnings: ['Sudut kanan bawah agak tipis'],
                    reviewItems: ['[CEK STRUK] Pastikan nominal GROSS SALES 564.000'],
                  }),
                },
              ],
            },
          },
        ],
      }),
    },
  ];

  const multiOut = JSON.parse(
    doPost({
      postData: {
        contents: JSON.stringify({
          endpoint: '/api/ocr-sales',
          apiKeys: {primaryApiKey: 'client-key-A'},
          images: [
            {imageBase64: 'data:image/jpeg;base64,AAAAAAAAAAAAAAAAAAAA', mimeType: 'image/jpeg'},
            {imageBase64: 'data:image/jpeg;base64,BBBBBBBBBBBBBBBBBBBB', mimeType: 'image/jpeg'},
          ],
        }),
      },
    }).getContent(),
  );
  assert.equal(multiOut.ok, true);
  assert.equal('status' in multiOut, false);
  assert.match(multiOut.rawText, /ReportNo : 26-0283/);
  assert.match(multiOut.rawText, /Double Ngeju/);
  assert.match(multiOut.rawText, /CIMOL MOZZA PORSI KECIL/);
  assert.match(multiOut.rawText, /MIX BOJOT BEEF/);
  assert.match(multiOut.rawText, /ITEM SALES 569\.000/);
  assert.doesNotMatch(multiOut.rawText, /^RINGKASAN$/m);
  assert.equal(multiOut.needsReview, true);
  assert.equal(multiOut.truncated, false);
  assert.deepEqual(multiOut.blurWarnings, ['Sudut kanan bawah agak tipis']);
  assert.equal(multiOut.attempts.length, 2);
  assert.equal(fetchCallUrls.length, 2);
  assert.match(fetchCallUrls[0], /key=client-key-A/);
  assert.match(fetchCallUrls[1], /key=prop-key-1/);

  // 3. MAX_TOKENS truncated -> ok: true, truncated: true, needsReview: true
  mockFetchQueue = [
    {
      code: 200,
      body: JSON.stringify({
        candidates: [
          {
            finishReason: 'MAX_TOKENS',
            content: {
              parts: [{text: '{"rawText":"Category:Cimol Bojot\\nCIMOL BOJOT PORSI BESAR 12.000 5'}],
            },
          },
        ],
      }),
    },
  ];
  const truncOut = JSON.parse(
    doPost({
      postData: {
        contents: JSON.stringify({
          endpoint: '/api/ocr-sales',
          imageBase64: 'AAAAAAAAAAAAAAAAAAAA',
          mimeType: 'image/jpeg',
        }),
      },
    }).getContent(),
  );
  assert.equal(truncOut.ok, true);
  assert.equal(truncOut.truncated, true);
  assert.equal(truncOut.finishReason, 'MAX_TOKENS');
  assert.equal(truncOut.needsReview, true);
  assert.match(truncOut.rawText, /CIMOL BOJOT PORSI BESAR/);

  // 4. Shift Report Settlement tanpa blok MODIFIER -> missingMod memicu truncated: true & needsReview: true
  mockFetchQueue = [
    {
      code: 200,
      body: JSON.stringify({
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    rawText: 'Shift Report Settlement\nCategory:Cimol Bojot\nCIMOL BOJOT PORSI BESAR 17.000 2 34.000',
                  }),
                },
              ],
            },
          },
        ],
      }),
    },
  ];
  const missingModOut = JSON.parse(
    doPost({
      postData: {
        contents: JSON.stringify({
          endpoint: '/api/ocr-sales-fast',
          imageBase64: 'AAAAAAAAAAAAAAAAAAAA',
          mimeType: 'image/jpeg',
        }),
      },
    }).getContent(),
  );
  assert.equal(missingModOut.ok, true);
  assert.equal(missingModOut.truncated, true);
  assert.equal(missingModOut.needsReview, true);
  assert.ok(missingModOut.blurWarnings.some((w: string) => /MODIFIER/i.test(w)));

  // 5. Endpoint di luar Sales OCR mengembalikan ok: false tanpa status field (dan apiConfig.ts menyimpulkannya sebagai 404)
  const unknownOut = JSON.parse(
    doPost({
      postData: {
        contents: JSON.stringify({
          endpoint: '/api/count-physical-stock',
          imageBase64: 'CCCCCCCCCCCCCCCCCCCC',
          mimeType: 'image/jpeg',
        }),
      },
    }).getContent(),
  );
  assert.equal(unknownOut.ok, false);
  assert.equal('status' in unknownOut, false);
  assert.match(unknownOut.error, /Endpoint tidak dikenal/);

  const proxyUrl = 'https://script.google.com/macros/s/TEST/exec';
  const res404 = await executeProxyFetch(
    proxyUrl,
    '/api/count-physical-stock',
    {},
    async () =>
      new Response(JSON.stringify(unknownOut), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      }),
  );
  assert.equal(res404.status, 404);

  // 6. Multi-batch isPartialBatch: true tidak kena false missingMod + 401 mencoba backup key berikutnya
  fetchCallUrls = [];
  fetchPayloads = [];
  mockFetchQueue = [
    {code: 401, body: JSON.stringify({error: {message: 'API key invalid'}})},
    {
      code: 200,
      body: JSON.stringify({
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    rawText:
                      'Pratinjau Settlement\nShift Report Settlement\nCategory:Bundling\nNgeju Ayam BIG 40.000 1 40.000',
                  }),
                },
              ],
            },
          },
        ],
      }),
    },
  ];
  const partialBatchOut = JSON.parse(
    doPost({
      postData: {
        contents: JSON.stringify({
          endpoint: '/api/ocr-sales',
          isPartialBatch: true,
          images: [
            {imageBase64: 'AAAAAAAAAAAAAAAAAAAA', mimeType: 'image/jpeg'},
            {imageBase64: 'BBBBBBBBBBBBBBBBBBBB', mimeType: 'image/jpeg'},
          ],
        }),
      },
    }).getContent(),
  );
  assert.equal(partialBatchOut.ok, true);
  assert.equal(partialBatchOut.truncated, false);
  assert.equal(partialBatchOut.needsReview, false);
  assert.doesNotMatch(partialBatchOut.rawText, /^Pratinjau Settlement$/m);
  assert.equal(fetchCallUrls.length, 2);
  assert.match(fetchCallUrls[0], /key=prop-key-1/);
  assert.match(fetchCallUrls[1], /key=prop-key-2/);
});



