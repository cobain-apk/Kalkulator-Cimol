import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  SO_DRAFT_STORAGE_PREFIX,
  STORAGE_SCHEMA_VERSION_KEY,
  BoundedLruCache,
  ObjectUrlPool,
  clearActiveSoId,
  createDebouncedTask,
  estimateStorageUsageBytes,
  getDeviceResourceProfile,
  getRecommendedOcrConcurrency,
  migrateLegacyStorageIfNeeded,
  pruneOrphanSoDrafts,
  readActiveSoId,
  readSoDraftRaw,
  readStorageJson,
  removeSoDraft,
  resetStorageWriteCache,
  runInChunkedBatches,
  safeReadStorage,
  safeRemoveStorage,
  scheduleIdleTask,
  shallowEqualRecord,
  writeActiveSoId,
  writeSoDraft,
  writeStorageIfChanged,
  writeStorageWithQuotaRecovery,
  type StorageLike,
} from '../src/utils/Optimize';
import {OCR_PSM} from '../src/utils/tesseractWorker';

test('getDeviceResourceProfile mengklasifikasikan RAM rendah, seimbang, dan tinggi secara offline', () => {
  const lowMem = getDeviceResourceProfile({deviceMemoryGb: 2, hardwareConcurrency: 4});
  assert.equal(lowMem.tier, 'low');
  assert.equal(lowMem.isLowRam, true);
  assert.equal(lowMem.maxCacheEntries, 16);
  assert.equal(lowMem.recommendedOcrConcurrency, 1);

  const saveData = getDeviceResourceProfile({
    deviceMemoryGb: 8,
    hardwareConcurrency: 8,
    saveData: true,
  });
  assert.equal(saveData.tier, 'low');
  assert.equal(saveData.isLowRam, true);

  const balanced = getDeviceResourceProfile({deviceMemoryGb: 4, hardwareConcurrency: 4});
  assert.equal(balanced.tier, 'balanced');
  assert.equal(balanced.isLowRam, false);
  assert.equal(balanced.maxCacheEntries, 32);

  const high = getDeviceResourceProfile({deviceMemoryGb: 8, hardwareConcurrency: 8});
  assert.equal(high.tier, 'high');
  assert.equal(high.maxCacheEntries, 48);
  assert.equal(getRecommendedOcrConcurrency({deviceMemoryGb: 8, hardwareConcurrency: 8}), 2);
});

test('BoundedLruCache membatasi jumlah entri, memperbarui urutan LRU, dan memanggil onEvict', () => {
  const evicted: Array<[string, number]> = [];
  const cache = new BoundedLruCache<string, number>({
    maxEntries: 2,
    onEvict: (key, val) => evicted.push([key, val]),
  });

  cache.set('a', 1);
  cache.set('b', 2);
  // Akses 'a' supaya 'b' menjadi entri terlama
  assert.equal(cache.get('a'), 1);

  cache.set('c', 3);
  assert.equal(cache.size, 2);
  assert.equal(cache.has('b'), false);
  assert.equal(cache.has('a'), true);
  assert.equal(cache.has('c'), true);
  assert.deepEqual(evicted, [['b', 2]]);

  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(evicted.length, 3);
});

test('ObjectUrlPool mengganti URL lama dan melepaskan seluruh URL saat revokeAll', () => {
  let seq = 0;
  const revoked: string[] = [];
  const pool = new ObjectUrlPool({
    createObjectURL: () => `blob:mock-${++seq}`,
    revokeObjectURL: (url) => revoked.push(url),
  });

  const url1 = pool.replace('preview', new Blob(['one']));
  assert.equal(url1, 'blob:mock-1');
  assert.equal(pool.size, 1);

  const url2 = pool.replace('preview', new Blob(['two']));
  assert.equal(url2, 'blob:mock-2');
  assert.deepEqual(revoked, ['blob:mock-1']);

  const created = pool.create(new Blob(['three']), 'thumb');
  assert.equal(created.url, 'blob:mock-3');
  assert.equal(pool.size, 2);

  pool.revokeAll();
  assert.equal(pool.size, 0);
  assert.deepEqual(revoked, ['blob:mock-1', 'blob:mock-2', 'blob:mock-3']);
});

test('writeStorageIfChanged menghindari penulisan ulang identik dan tahan error kuota', () => {
  const store = new Map<string, string>();
  let writeCount = 0;
  const mockStorage: StorageLike = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, val) => {
      writeCount += 1;
      store.set(key, val);
    },
  };

  resetStorageWriteCache('draft-test');
  const first = writeStorageIfChanged('draft-test', {qty: 5}, {storage: mockStorage});
  const duplicate = writeStorageIfChanged('draft-test', {qty: 5}, {storage: mockStorage});
  const changed = writeStorageIfChanged('draft-test', {qty: 6}, {storage: mockStorage});

  assert.equal(first, true);
  assert.equal(duplicate, false);
  assert.equal(changed, true);
  assert.equal(writeCount, 2);
  assert.equal(safeReadStorage('draft-test', mockStorage), '{"qty":6}');

  const fullStorage: StorageLike = {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  };
  assert.equal(writeStorageIfChanged('quota-key', {ok: true}, {storage: fullStorage}), false);
});

test('createDebouncedTask, shallowEqualRecord, runInChunkedBatches, dan scheduleIdleTask bekerja konsisten', async () => {
  const calls: number[] = [];
  const task = createDebouncedTask((val: number) => calls.push(val), 40);

  task.run(1);
  task.run(2);
  assert.equal(task.pending(), true);
  task.flush();
  assert.equal(task.pending(), false);
  assert.deepEqual(calls, [2]);

  task.run(3);
  task.cancel();
  assert.equal(task.pending(), false);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(calls, [2]);

  assert.equal(shallowEqualRecord({a: 1, b: 'x'}, {a: 1, b: 'x'}), true);
  assert.equal(shallowEqualRecord({a: 1, b: 'x'}, {a: 1, b: 'y'}), false);

  const squared = await runInChunkedBatches([1, 2, 3, 4, 5], 2, (n) => n * n, {
    yieldBetweenBatches: false,
  });
  assert.deepEqual(squared, [1, 4, 9, 16, 25]);

  let cancelled = false;
  const cancelIdle = scheduleIdleTask(() => {
    cancelled = true;
  }, 80);
  cancelIdle();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(cancelled, false);
});

test('Modul Optimize 100% offline dan pemecahan lazy-load terpasang di App & tesseractWorker', () => {
  const optimizeDir = path.resolve(process.cwd(), 'src/utils/Optimize');
  const tsFiles = fs
    .readdirSync(optimizeDir)
    .filter((name) => name.endsWith('.ts'));

  assert.ok(tsFiles.length >= 6);
  for (const file of tsFiles) {
    const src = fs.readFileSync(path.join(optimizeDir, file), 'utf8');
    assert.doesNotMatch(
      src,
      /\bfetch\s*\(|https?:\/\/|XMLHttpRequest|WebSocket|sendBeacon|EventSource|onlineAiOcr|apiConfig|apiKeys|@google\/genai/,
      `Optimize/${file} wajib 100% offline`,
    );
  }

  const tesseractWorkerSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/utils/tesseractWorker.ts'),
    'utf8',
  );
  assert.doesNotMatch(tesseractWorkerSrc, /import\s+\{createWorker\}\s+from\s+['"]tesseract\.js['"]/);
  assert.match(tesseractWorkerSrc, /import\(['"]tesseract\.js['"]\)/);

  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.match(appSrc, /lazy\(\(\)\s*=>[\s\S]*HistoryView/);
  assert.match(appSrc, /lazy\(\(\)\s*=>[\s\S]*StockOpnameSheet/);
  assert.match(appSrc, /lazy\(\(\)\s*=>[\s\S]*ReconciliationReport/);
  assert.match(appSrc, /writeStorageIfChanged/);
  assert.match(appSrc, /pruneOrphanSoDrafts/);

  const panelSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/SalesPhotoOcrPanel.tsx'),
    'utf8',
  );
  assert.doesNotMatch(panelSrc, /^import\s+\{[\s\S]*\}\s+from\s+['"]\.\.\/utils\/offlineReceiptOcr['"]/m);
  assert.doesNotMatch(panelSrc, /^import\s+\{routeOcr\}\s+from\s+['"]\.\.\/ocr\/ocrRouter['"]/m);
  assert.match(panelSrc, /import\(['"]\.\.\/utils\/offlineReceiptOcr['"]\)/);
  assert.match(panelSrc, /import\(['"]\.\.\/ocr\/ocrRouter['"]\)/);

  const historySrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/HistoryView.tsx'),
    'utf8',
  );
  assert.doesNotMatch(historySrc, /^import\s+\{scanStockOpnameImageOffline\}\s+from\s+['"]\.\.\/utils\/stockOpnameOfflineOcr['"]/m);
  assert.match(historySrc, /import\(['"]\.\.\/utils\/stockOpnameOfflineOcr['"]\)/);

  const paySrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/PaymentChannelCard.tsx'),
    'utf8',
  );
  assert.doesNotMatch(paySrc, /^import\s+\{runOfflinePaymentOcrWithRoi\}\s+from\s+['"]\.\.\/utils\/paymentOfflineOcr['"]/m);
  assert.match(paySrc, /import\(['"]\.\.\/utils\/paymentOfflineOcr['"]\)/);
});

test('pruneOrphanSoDrafts & estimateStorageUsageBytes membersihkan draf yatim dengan aman', () => {
  const backing = new Map<string, string>([
    [`${SO_DRAFT_STORAGE_PREFIX}rec-1`, '{"rows":[]}'],
    [`${SO_DRAFT_STORAGE_PREFIX}rec-old-orphan`, '{"rows":[1,2,3]}'],
    [`${SO_DRAFT_STORAGE_PREFIX}rec-active-unsaved`, '{"rows":[4]}'],
    ['hitung_cimol_draft_v1', '{"ok":true}'],
  ]);
  const mockStorage: StorageLike & {length: number; key: (i: number) => string | null} = {
    get length() {
      return backing.size;
    },
    key: (i) => Array.from(backing.keys())[i] ?? null,
    getItem: (k) => backing.get(k) ?? null,
    setItem: (k, v) => {
      backing.set(k, v);
    },
    removeItem: (k) => {
      backing.delete(k);
    },
  };

  const bytesBefore = estimateStorageUsageBytes(mockStorage);
  assert.ok(bytesBefore > 0);

  const res = pruneOrphanSoDrafts(['rec-1'], {
    storage: mockStorage,
    keepLastActiveId: 'rec-active-unsaved',
  });
  assert.deepEqual(res.removedKeys, [`${SO_DRAFT_STORAGE_PREFIX}rec-old-orphan`]);
  assert.equal(res.keptCount, 2);
  assert.equal(backing.has(`${SO_DRAFT_STORAGE_PREFIX}rec-old-orphan`), false);
  assert.equal(backing.has(`${SO_DRAFT_STORAGE_PREFIX}rec-1`), true);
  assert.equal(backing.has(`${SO_DRAFT_STORAGE_PREFIX}rec-active-unsaved`), true);
  assert.equal(backing.has('hitung_cimol_draft_v1'), true);
});

test('Thumbnail menu terkompresi ringan (< 40 KB/file) dan memakai lazy/async decoding', () => {
  const imgDir = path.resolve(process.cwd(), 'src/assets/images');
  if (fs.existsSync(imgDir)) {
    const jpgFiles = fs.readdirSync(imgDir).filter((n) => n.endsWith('.jpg'));
    for (const name of jpgFiles) {
      const stat = fs.statSync(path.join(imgDir, name));
      assert.ok(stat.size < 40_000, `${name} masih terlalu besar (${stat.size} bytes)`);
    }
  }

  const thumbThumbPath = path.resolve(process.cwd(), 'src/components/CategoryThumbnail.tsx');
  if (fs.existsSync(thumbThumbPath)) {
    const thumbSrc = fs.readFileSync(thumbThumbPath, 'utf8');
    assert.match(thumbSrc, /loading="lazy"/);
    assert.match(thumbSrc, /decoding="async"/);
  }
});

test('Code.gs sinkron dengan aturan Normalizer bumbu, header, dan kanal pembayaran tanpa ubah angka', async () => {
  const vm = await import('node:vm');
  const codeGsSource = fs.readFileSync(path.resolve(process.cwd(), 'Code.gs'), 'utf8');
  const sandbox: Record<string, unknown> = {Date, Math, JSON, Number, String, Array, Object, RegExp};
  vm.createContext(sandbox);
  vm.runInContext(codeGsSource, sandbox);
  const fixTypos = sandbox.fixTypos_ as (txt: string) => string;

  const sample = [
    'Sunnmary Sales',
    'OR BCA 456 000',
    'Tiktok 60 85 000',
    'Bunby Asin pegag 2',
    'Bavvang Pth Goreng 1',
    'Daum Jervk 1',
    'Tdk Pkai 1',
    'co-llv 3',
  ].join('\n');

  const cleaned = fixTypos(sample);
  assert.match(cleaned, /SUMMARY SALES/);
  assert.match(cleaned, /QR BCA 456\.000/);
  assert.match(cleaned, /TIKTOK GO 85\.000/);
  assert.match(cleaned, /Bumbu Asin Pedas 2/);
  assert.match(cleaned, /Bawang Putih Goreng 1/);
  assert.match(cleaned, /Daun Jeruk 1/);
  assert.match(cleaned, /Tidak Pakai 1/);
  assert.match(cleaned, /Lv 3/);
});

test('Keterhubungan lintas modul: Tesseract murni lazy via OCR_PSM, safeRemoveStorage sinkron, dan Canvas/Normalizer terhubung', () => {
  assert.equal(OCR_PSM.AUTO, '3');
  assert.equal(OCR_PSM.SINGLE_COLUMN, '4');
  assert.equal(OCR_PSM.SINGLE_BLOCK, '6');
  assert.equal(OCR_PSM.SINGLE_LINE, '7');

  for (const rel of [
    'src/utils/offlineReceiptOcr.ts',
    'src/utils/paymentOfflineOcr.ts',
    'src/utils/stockOpnameOfflineOcr.ts',
  ]) {
    const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
    assert.doesNotMatch(src, /^import\s+\{[^}]*\bPSM\b[^}]*\}\s+from\s+['"]tesseract\.js['"]/m);
    assert.match(src, /OCR_PSM/);
  }

  const soSheetSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/StockOpnameSheet.tsx'),
    'utf8',
  );
  assert.match(soSheetSrc, /writeSoDraft|writeStorageIfChanged/);
  assert.match(soSheetSrc, /getDeviceResourceProfile/);
  assert.match(soSheetSrc, /dataUrlToFileSafe/);
  assert.match(soSheetSrc, /triggerSafeBlobOrDataUrlDownload/);

  const soOcrSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/utils/stockOpnameOfflineOcr.ts'),
    'utf8',
  );
  assert.match(soOcrSrc, /normalizeStockOpnameWords/);
  assert.match(soOcrSrc, /estimateCanvasBrightness/);
  assert.match(soOcrSrc, /invertCanvasPixels/);
  assert.match(soOcrSrc, /normalizeDarkCanvasIfNeeded/);
  assert.match(soOcrSrc, /clearAndReleaseCanvas/);

  const payOcrSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/utils/paymentOfflineOcr.ts'),
    'utf8',
  );
  assert.match(payOcrSrc, /normalizeDarkCanvasIfNeeded/);

  const canvasSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/utils/salesOcrCanvas.ts'),
    'utf8',
  );
  assert.match(canvasSrc, /clearAndReleaseCanvas/);
  assert.match(canvasSrc, /normalizeOnlineReceiptLineTypos/);

  // safeRemoveStorage wajib membatalkan cache agar write berikutnya dengan nilai lama tetap tersimpan
  const backing = new Map<string, string>();
  const mockStorage: StorageLike = {
    getItem: (k) => backing.get(k) ?? null,
    setItem: (k, v) => {
      backing.set(k, v);
    },
    removeItem: (k) => {
      backing.delete(k);
    },
  };
  resetStorageWriteCache('outlet-test');
  assert.equal(writeStorageIfChanged('outlet-test', 'Cimahpar', {storage: mockStorage}), true);
  assert.equal(writeStorageIfChanged('outlet-test', 'Cimahpar', {storage: mockStorage}), false);
  safeRemoveStorage('outlet-test', mockStorage);
  assert.equal(backing.has('outlet-test'), false);
  assert.equal(writeStorageIfChanged('outlet-test', 'Cimahpar', {storage: mockStorage}), true);
  assert.equal(backing.get('outlet-test'), 'Cimahpar');
});

test('Optimize/sessionDraftStore: migrasi kunci lama, CRUD draf SO, & pemulihan kuota otomatis', () => {
  // 1. Migrasi harga v1 -> v2 berjalan aman dan idempoten
  const migrateBacking = new Map<string, string>([
    ['hitung_cimol_prices_v1', '{"bojot":12000}'],
  ]);
  const migrateStorage: StorageLike & {length: number; key: (i: number) => string | null} = {
    get length() {
      return migrateBacking.size;
    },
    key: (i) => Array.from(migrateBacking.keys())[i] ?? null,
    getItem: (k) => migrateBacking.get(k) ?? null,
    setItem: (k, v) => {
      migrateBacking.set(k, v);
    },
    removeItem: (k) => {
      migrateBacking.delete(k);
    },
  };
  resetStorageWriteCache();
  assert.equal(migrateLegacyStorageIfNeeded(migrateStorage), true);
  assert.equal(migrateBacking.get('hitung_cimol_prices_v2'), '{"bojot":12000}');
  assert.equal(migrateBacking.get(STORAGE_SCHEMA_VERSION_KEY), '1');
  assert.equal(migrateLegacyStorageIfNeeded(migrateStorage), false);

  // 2. Pemulihan QuotaExceededError otomatis membuang draf SO yatim lalu menulis ulang data utama
  const quotaBacking = new Map<string, string>([
    ['hitung_cimol_history_v1', JSON.stringify([{id: 'rec-active'}])],
    [`${SO_DRAFT_STORAGE_PREFIX}rec-active`, '{"outletName":"Cimahpar"}'],
    [`${SO_DRAFT_STORAGE_PREFIX}rec-orphan-old`, '{"rows":[1,2,3]}'],
  ]);
  const quotaStorage: StorageLike & {length: number; key: (i: number) => string | null} = {
    get length() {
      return quotaBacking.size;
    },
    key: (i) => Array.from(quotaBacking.keys())[i] ?? null,
    getItem: (k) => quotaBacking.get(k) ?? null,
    setItem: (k, v) => {
      if (quotaBacking.has(`${SO_DRAFT_STORAGE_PREFIX}rec-orphan-old`)) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      quotaBacking.set(k, v);
    },
    removeItem: (k) => {
      quotaBacking.delete(k);
    },
  };

  resetStorageWriteCache();
  const savedAfterRecovery = writeStorageWithQuotaRecovery(
    'hitung_cimol_draft_v1',
    {outletName: 'Bogor'},
    {storage: quotaStorage},
  );
  assert.equal(savedAfterRecovery, true);
  assert.equal(quotaBacking.has(`${SO_DRAFT_STORAGE_PREFIX}rec-orphan-old`), false);
  assert.equal(quotaBacking.has(`${SO_DRAFT_STORAGE_PREFIX}rec-active`), true);
  assert.deepEqual(
    readStorageJson<{outletName: string}>('hitung_cimol_draft_v1', {outletName: ''}, quotaStorage),
    {outletName: 'Bogor'},
  );

  // 3. Helper SO Draft & Active SO ID konsisten
  assert.equal(writeActiveSoId('rec-active', quotaStorage), true);
  assert.equal(readActiveSoId(quotaStorage), 'rec-active');
  assert.equal(writeSoDraft('rec-active', {outletName: 'Dramaga'}, {storage: quotaStorage}), true);
  assert.equal(readSoDraftRaw('rec-active', quotaStorage), '{"outletName":"Dramaga"}');
  removeSoDraft('rec-active', quotaStorage);
  assert.equal(readSoDraftRaw('rec-active', quotaStorage), null);
  clearActiveSoId(quotaStorage);
  assert.equal(readActiveSoId(quotaStorage), null);
});

test('Zero-PNG PGM/PPM encoder, deduplikasi setWorkerParametersCached, dan fast polish/dash suppression', async () => {
  const {
    encodeGrayAsPgmBytes,
    encodeRgbaAsPpmBytes,
    setWorkerParametersCached,
  } = await import('../src/utils/tesseractWorker');
  const {
    applyGentleStrokePolish,
    suppressHorizontalDashDividers,
  } = await import('../src/utils/PendukungOCRoffline/receiptImagePolish');

  // 1. PGM P5 exact byte layout
  const gray = new Uint8Array([10, 20, 30, 40, 50, 60]);
  const pgm = encodeGrayAsPgmBytes(3, 2, gray);
  const pgmHeader = new TextDecoder().decode(pgm.subarray(0, 11));
  assert.equal(pgmHeader, 'P5\n3 2\n255\n');
  assert.deepEqual(Array.from(pgm.subarray(11)), [10, 20, 30, 40, 50, 60]);

  // 2. PPM P6 exact byte layout
  const rgba = new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 128]);
  const ppm = encodeRgbaAsPpmBytes(2, 1, rgba);
  const ppmHeader = new TextDecoder().decode(ppm.subarray(0, 11));
  assert.equal(ppmHeader, 'P6\n2 1\n255\n');
  assert.deepEqual(Array.from(ppm.subarray(11)), [1, 2, 3, 4, 5, 6]);

  // 3. setWorkerParametersCached skips duplicate IPC calls
  let ipcCalls = 0;
  const mockWorker = {
    setParameters: async () => {
      ipcCalls += 1;
    },
  } as unknown as Parameters<typeof setWorkerParametersCached>[0];
  await setWorkerParametersCached(mockWorker, {tessedit_pageseg_mode: '6', preserve_interword_spaces: '1'});
  await setWorkerParametersCached(mockWorker, {tessedit_pageseg_mode: '6', preserve_interword_spaces: '1'});
  await setWorkerParametersCached(mockWorker, {tessedit_pageseg_mode: '6'});
  assert.equal(ipcCalls, 1);
  await setWorkerParametersCached(mockWorker, {tessedit_pageseg_mode: '7'});
  assert.equal(ipcCalls, 2);

  // 4. applyGentleStrokePolish identity gamma vs non-identity gamma preserves dimensions & sharp text
  const w = 40;
  const h = 40;
  const img = new Uint8Array(w * h).fill(255);
  for (let y = 10; y < 30; y++) img[y * w + 10] = 20;
  const polId = applyGentleStrokePolish(w, h, img, {smoothBlend: 0.25, gamma: 1.0});
  const polGam = applyGentleStrokePolish(w, h, img, {smoothBlend: 0.25, gamma: 1.48});
  assert.equal(polId.length, w * h);
  assert.equal(polGam.length, w * h);
  assert.ok(polGam[20 * w + 10] < 60);
  assert.equal(polGam[0], 255);

  // 5. suppressHorizontalDashDividers removes wide dashed rule without erasing tall glyph or inline hyphen
  const dw = 140;
  const dh = 60;
  const dImg = new Uint8Array(dw * dh).fill(255);
  // Row of 8 dashes across width
  for (let k = 0; k < 8; k++) {
    const sx = 6 + k * 16;
    for (let y = 12; y <= 14; y++) {
      for (let x = sx; x < sx + 9; x++) dImg[y * dw + x] = 10;
    }
  }
  // Tall glyph + inline hyphen + tall glyph on lower row
  for (let y = 32; y <= 48; y++) {
    dImg[y * dw + 30] = 10;
    dImg[y * dw + 31] = 10;
    dImg[y * dw + 46] = 10;
    dImg[y * dw + 47] = 10;
  }
  for (let y = 39; y <= 40; y++) {
    for (let x = 35; x <= 42; x++) dImg[y * dw + x] = 10;
  }
  const res = suppressHorizontalDashDividers(dw, dh, dImg, {
    inkThresh: 215,
    minClusterDashes: 4,
    minClusterSpanRatio: 0.1,
  });
  assert.ok(res.removedCount >= 8);
  assert.equal(res.data[13 * dw + 8], 255); // dash erased
  assert.equal(res.data[40 * dw + 38], 10); // inline hyphen preserved
});

