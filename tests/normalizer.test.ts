import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  normalizeBumbuAndModifierText,
  normalizeBumbuOrModifierLine,
  normalizeHeaderAndPaymentTypos,
  normalizeMenuItemDisplayName,
  normalizeMenuWordTypos,
  normalizeOcrTypos,
  normalizeOcrTyposWithStats,
  normalizeOnlineAndAppsScriptText,
  normalizeOnlineReceiptLineTypos,
  normalizeStockOpnameWords,
} from '../src/utils/Normalizer';

test('Normalizer/headerAndPaymentNormalizer: bersihkan header, kategori, ringkasan, & kanal bayar tanpa ubah angka', () => {
  const raw = [
    '5hift Report Settlesent',
    'OP : Jasir14',
    'Totes Receipt : 32',
    'Total Cust0mer : 32',
    'F1rst Login : -',
    'Categ0rv : Cimol M077a',
    'SUMNARY SALES',
    '1tem Sales 383.000',
    'GW0SS SALES 382.500',
    'HEH OF PAYMENT',
    'qr_bca 209.000',
    'Tiktok 60 39.500',
    'Go Food 45.000',
    'D1ne 1n 45.000',
  ].join('\n');

  const out = normalizeHeaderAndPaymentTypos(raw);
  assert.ok(out.includes('Shift Report Settlement'), out);
  assert.ok(out.includes('Sales Receipt : 32'), out);
  assert.ok(out.includes('Total Customer : 32'), out);
  assert.ok(out.includes('First Login : -'), out);
  assert.ok(out.includes('Category: Cimol Mozza'), out);
  assert.ok(out.includes('SUMMARY SALES'), out);
  assert.ok(out.includes('ITEM SALES 383.000'), out);
  assert.ok(out.includes('GROSS SALES 382.500'), out);
  assert.ok(out.includes('METHOD OF PAYMENT'), out);
  assert.ok(out.includes('QR BCA 209.000'), out);
  assert.ok(out.includes('TIKTOK GO 39.500'), out);
  assert.ok(out.includes('GOFOOD 45.000'), out);
  assert.ok(out.includes('DINE IN 45.000'), out);
});

test('Normalizer/menuNameNormalizer: rapikan typo menu & tampilan item UI tanpa ubah harga/qty', () => {
  const raw = [
    'CTMOL 0JOT BE5AR 12.000 5 60.000',
    'CIMOL MO77A PORSJ KECII 11.000 4 44.000',
    'MIX BOJO T BEEF 17.000 1 17.000',
    'MIX MOZZ A AYAM 22.000 2 44.000',
    'Naeju Ayam BIG 40.000 1 40.000',
    'Double Cremy 30.000 1 30.000',
    'A1r M1neral 5.000 1 5.000',
  ].join('\n');

  const out = normalizeMenuWordTypos(raw);
  assert.ok(out.includes('CIMOL BOJOT BESAR 12.000 5 60.000'), out);
  assert.ok(out.includes('CIMOL MOZZA PORSI KECIL 11.000 4 44.000'), out);
  assert.ok(out.includes('MIX BOJOT BEEF 17.000 1 17.000'), out);
  assert.ok(out.includes('MIX MOZZA AYAM 22.000 2 44.000'), out);
  assert.ok(out.includes('Ngeju Ayam BIG 40.000 1 40.000'), out);
  assert.ok(out.includes('Double Creamy 30.000 1 30.000'), out);
  assert.ok(out.includes('AIR MINERAL 5.000 1 5.000'), out);

  assert.equal(normalizeMenuItemDisplayName('CIMOL AY', 22000), 'CIMOL AYAM PORSI BESAR');
  assert.equal(normalizeMenuItemDisplayName('MIX MOZZA ayam'), 'MIX MOZZA AYAM');
});

test('Normalizer/bumbuAndModifierNormalizer: rapikan semua varian bumbu, level & prefix tanpa ganggu qty', () => {
  assert.equal(normalizeBumbuOrModifierLine('_-Asin Pegag 4'), '-Asin Pedas 4');
  assert.equal(normalizeBumbuOrModifierLine('• Barbece 3'), '-Barbeque 3');
  assert.equal(normalizeBumbuOrModifierLine('co-lv.2 11'), 'Lv 2 11');

  const modBlock = [
    'Gumbu pore: keoi] 56',
    '-Avan Bavang 2',
    '-Balad0 12',
    '-Jagung Bkr 3',
    '-Daun Jerux 13',
    '-Bawang fo Goreg 12',
    '-Tdk Paka1 Bunbu 1',
    '-Ekstra Pedag 2',
  ].join('\n');

  const out = normalizeBumbuAndModifierText(modBlock);
  assert.ok(out.includes('Bumbu Porsi Kecil 56'), out);
  assert.ok(out.includes('-Ayam Bawang 2'), out);
  assert.ok(out.includes('-Balado 12'), out);
  assert.ok(out.includes('-Jagung Bakar 3'), out);
  assert.ok(out.includes('-Daun Jeruk 13'), out);
  assert.ok(out.includes('-Bawang Putih Goreng 12'), out);
  assert.ok(out.includes('-Tidak Pakai Bumbu 1'), out);
  assert.ok(out.includes('-Extra Pedas 2'), out);
});

test('Normalizer/stockOpnameWordNormalizer & pipeline terpadu: dukung Stock Opname + anti-halusinasi & statistik baris', () => {
  const soRaw = [
    'P4per B4g 180',
    'Paper Bow1 (Kuah) 23',
    'Burnbu Ka1du 5',
    'Bumbv Keju Pedas 4',
    'Chi1i O1l 6',
    'Pi1us C1kur 7',
    'Send0k 15',
  ].join('\n');

  const soOut = normalizeStockOpnameWords(soRaw);
  assert.ok(soOut.includes('Paper Bag 180'), soOut);
  assert.ok(soOut.includes('Paper Bowl (Kuah) 23'), soOut);
  assert.ok(soOut.includes('Bumbu Kaldu 5'), soOut);
  assert.ok(soOut.includes('Bumbu Keju Pedas 4'), soOut);
  assert.ok(soOut.includes('Chili Oil 6'), soOut);
  assert.ok(soOut.includes('Pilus Cikur 7'), soOut);
  assert.ok(soOut.includes('Sendok 15'), soOut);

  const combined = normalizeOcrTyposWithStats(
    'SUNNARY SALES\nCTMOL MO77A PORSJ KECII 11.000 4 44.000\n-Avan Bavang 2\nP4per B4g 100',
    {includeStockOpname: true},
  );
  assert.equal(combined.totalLines, 4);
  assert.equal(combined.changedLines, 4);
  assert.ok(combined.text.includes('---SUMMARY SALES---'), combined.text);
  assert.ok(combined.text.includes('CIMOL MOZZA PORSI KECIL 11.000 4 44.000'), combined.text);
  assert.ok(combined.text.includes('-Ayam Bawang 2'), combined.text);
  assert.ok(combined.text.includes('Paper Bag 100'), combined.text);

  // Aman terhadap string kosong
  assert.equal(normalizeOcrTypos(''), '');
  assert.deepEqual(normalizeOcrTyposWithStats(''), {text: '', changedLines: 0, totalLines: 0});
});

test('Normalizer/appsScriptTypoRules & Code.gs: paritas penuh aturan typo Online OCR & Apps Script', async () => {
  const codeGsSource = fs.readFileSync(path.resolve(process.cwd(), 'Code.gs'), 'utf8');
  assert.match(codeGsSource, /\/\/ <SYNC_NORMALIZER_RULES_START>/);
  assert.match(codeGsSource, /\/\/ <SYNC_NORMALIZER_RULES_END>/);

  const sandbox: Record<string, unknown> = {Date, Math, JSON, Number, String, Array, Object, RegExp};
  vm.createContext(sandbox);
  vm.runInContext(codeGsSource, sandbox);
  const fixTypos = sandbox.fixTypos_ as (txt: string) => string;

  const sample = [
    'Sunnmary Sales',
    '1tem Sales 569 000',
    'GW0SS SALES 569 000',
    'HEH OF PAYMENT',
    'OR BCA 209 000',
    'Tiktok 60 65 000',
    'jents pemesanan',
    'discount b1l',
    'Category: Cimo] Frozen',
    'CIMOL MO77A PORSJ KECII 11.000 4 44.000',
    'Double N\ngeju 45.000 1 45.000',
    'MIX BOJO\nT AYAM 17.000 1 17.000',
    'MIX BOJO\nT BEEF 17.000 2 34.000',
    'MIX BOJO\nT MOZZA 17.000 3 51.000',
    'MIX MOZZ\nA AYAM 22.000 2 44.000',
    'MIX MOZZ\nA BEEF 22.000 1 22.000',
    'Bunby Asin pegag 2',
    'Bavvang Pth Goreng 1',
    'co-lv 3 5',
  ].join('\n');

  const codeGsOut = fixTypos(sample);
  const normalizerOut = normalizeOnlineAndAppsScriptText(sample);

  for (const expected of [
    'SUMMARY SALES',
    'ITEM SALES 569.000',
    'GROSS SALES 569.000',
    'METHOD OF PAYMENT',
    'QR BCA 209.000',
    'TIKTOK GO 65.000',
    'JENIS PEMESANAN',
    'DISCOUNT BILL',
    'Category: Cimol Frozen',
    'CIMOL MOZZA PORSI KECIL 11.000 4 44.000',
    'Double Ngeju 45.000 1 45.000',
    'MIX BOJOT AYAM 17.000 1 17.000',
    'MIX BOJOT BEEF 17.000 2 34.000',
    'MIX BOJOT MOZZA 17.000 3 51.000',
    'MIX MOZZA AYAM 22.000 2 44.000',
    'MIX MOZZA BEEF 22.000 1 22.000',
    'Bumbu Asin Pedas 2',
    'Bawang Putih Goreng 1',
    'Lv 3 5',
  ]) {
    assert.ok(codeGsOut.includes(expected), `Code.gs harus menghasilkan "${expected}", aktual:\n${codeGsOut}`);
    assert.ok(normalizerOut.includes(expected), `Normalizer harus menghasilkan "${expected}", aktual:\n${normalizerOut}`);
  }

  // Pastikan kapitalisasi campuran "Porsi" / "Kecil" pada modifier tidak ikut di-uppercase di normalizeOnlineReceiptLineTypos
  assert.equal(normalizeOnlineReceiptLineTypos('Bumbu Porsi Kecil 56'), 'Bumbu Porsi Kecil 56');
  assert.equal(normalizeOnlineReceiptLineTypos('CIMOL MO77A PORSJ KECII 11.000 4 44.000'), 'CIMOL MOZZA PORSI KECIL 11.000 4 44.000');

  // Regression: Online neatSalesOcrText + parseSalesReceiptWithRules for wrapped Mix rows (no "MIX MOZZA A BEEF" or swapped counts)
  const {neatSalesOcrText} = await import('../src/utils/salesOcrCanvas');
  const {parseSalesReceiptWithRules} = await import('../src/constants/categories');
  const {parseReceiptFromText} = await import('../src/utils/receiptParser');
  const onlineMixRaw = [
    'Category:Cimol Mix',
    'MIX BOJO 17.000 1 17.000',
    'T AYAM',
    'MIX BOJO- 17.000 2 34.000',
    'T BEEF',
    'MIX MOZZ\nA BEEF 22.000 1 22.000',
    'MIX MOZZ 22.000 2 44.000',
    'A AYAM',
    'Total 6 117.000',
  ].join('\n');
  const neated = neatSalesOcrText(onlineMixRaw);
  assert.ok(!/MIX\s+MOZZA\s+A\s+BEEF/i.test(neated), `Tidak boleh ada huruf A ganda: ${neated}`);
  assert.ok(!/MIX\s+BOJOTBEEF/i.test(neated), `Harus ada spasi antara BOJOT dan BEEF: ${neated}`);
  const parsedOnline = parseSalesReceiptWithRules(neated, parseReceiptFromText);
  assert.equal(parsedOnline.mixSales.bojotAyam, 1);
  assert.equal(parsedOnline.mixSales.bojotBeef, 2);
  assert.equal(parsedOnline.mixSales.mozzaBeef, 1);
  assert.equal(parsedOnline.mixSales.mozzaAyam, 2);
  assert.equal(parsedOnline.parsedItemsOmset, 117000);
});

test('Normalizer/* & PendukungOCRoffline/*: seluruh modul normalisasi 100% offline tanpa jaringan/API online', () => {
  for (const dirRel of ['src/utils/Normalizer', 'src/utils/PendukungOCRoffline']) {
    const dirAbs = path.resolve(process.cwd(), dirRel);
    const tsFiles = fs.readdirSync(dirAbs).filter((n) => n.endsWith('.ts'));
    assert.ok(tsFiles.length >= 5, `${dirRel} minimal 5 berkas`);
    for (const file of tsFiles) {
      const src = fs.readFileSync(path.join(dirAbs, file), 'utf8');
      assert.doesNotMatch(
        src,
        /\bfetch\s*\(|https?:\/\/|XMLHttpRequest|WebSocket|sendBeacon|EventSource|onlineAiOcr|apiConfig|apiKeys|@google\/genai|tesseract\.js/,
        `${dirRel}/${file} wajib 100% offline`,
      );
    }
  }
});

test('OCR Online Penjualan: paritas penuh server.ts vs Code.gs, prompt MIX, ribuan jutaan, 504 timeout, dan isPartialBatch auto-strip', async () => {
  const serverSource = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
  const codeGsSource = fs.readFileSync(path.resolve(process.cwd(), 'Code.gs'), 'utf8');
  const panelSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/SalesPhotoOcrPanel.tsx'),
    'utf8',
  );

  // 1. Paritas marker sinkronisasi normalizer & prompt anti-swap MIX di server.ts
  assert.match(serverSource, /\/\/ <SYNC_NORMALIZER_RULES_START>/);
  assert.match(serverSource, /\/\/ <SYNC_NORMALIZER_RULES_END>/);
  assert.match(serverSource, /MIX BOJO\+T AYAM\/BEEF\/MOZZA/);
  assert.match(serverSource, /MIX MOZZ\+A AYAM\/BEEF/);
  assert.match(serverSource, /tanpa menukar rasa antarbaris/);
  assert.match(serverSource, /geminiApiKey/);
  assert.match(serverSource, /reqT0/);

  // 2. Uji eksekusi fixTypos_ (Code.gs) & fixOcrTypos (server.ts) terhadap sample jutaan, literal \n, dan seluruh kategori
  const serverBlockMatch = serverSource.match(
    /\/\/ <SYNC_NORMALIZER_RULES_START>[\s\S]*?function fixOcrTypos\(text: string\): string \{([\s\S]*?)\n\}\n\/\/ <SYNC_NORMALIZER_RULES_END>/,
  );
  assert.ok(serverBlockMatch, 'Blok fixOcrTypos harus ditemukan di server.ts');
  const serverFnJs = serverBlockMatch[1]
    .replace(/\(_, a: string, b: string\)/g, '(_, a, b)')
    .replace(/\(_, kind: string\)/g, '(_, kind)')
    .replace(/\(line\) =>/g, '(line) =>');
  const serverSandbox: Record<string, unknown> = {
    OCR_NOISE_RX:
      /^(Pratinjau\s+Settlement|RINGKASAN|X|Rp\.?|Jumlah Uang Tunai(\s+Rp)?|Selisih uang tunai(\s+Rp)?|Konfirmasi Settlement)$/i,
  };
  vm.createContext(serverSandbox);
  const serverFix = vm.runInContext(`(function fixOcrTypos(text){${serverFnJs}})`, serverSandbox) as (
    txt: string,
  ) => string;

  const gasSandbox: Record<string, unknown> = {Date, Math, JSON, Number, String, Array, Object, RegExp};
  vm.createContext(gasSandbox);
  vm.runInContext(codeGsSource, gasSandbox);
  const gasFix = gasSandbox.fixTypos_ as (txt: string) => string;

  const trickyInput =
    'Sunnmary Sales\\nITEM SALES 1 250 000\\nOR BCA 209 000\\nMIX BOJO\nT AYAM 17 000 1 17 000\\nMIX MOZZ\nA BEEF 22 000 1 22 000\\nCTMOL MO77A PORSJ KECII 11 000 4 44 000\\nBunby Asin pegag 2\\nair mineral 1 3 000\\npaper bowl 2 0\\neovoid bill 1 0';
  const serverOut = serverFix(trickyInput);
  const gasOut = gasFix(trickyInput);

  for (const expected of [
    'SUMMARY SALES',
    'ITEM SALES 1.250.000',
    'QR BCA 209.000',
    'MIX BOJOT AYAM 17.000 1 17.000',
    'MIX MOZZA BEEF 22.000 1 22.000',
    'CIMOL MOZZA PORSI KECIL 11.000 4 44.000',
    'Bumbu Asin Pedas 2',
    'Air Mineral 600 ML 1 3.000',
    'Paper Bowl (Kuah) 2 0',
    'Void Bill 1 0',
  ]) {
    assert.ok(serverOut.includes(expected), `server.ts harus menghasilkan "${expected}", aktual:\n${serverOut}`);
    assert.ok(gasOut.includes(expected), `Code.gs harus menghasilkan "${expected}", aktual:\n${gasOut}`);
  }

  // 3. apiConfig.ts memetakan timeout proxy Apps Script menjadi HTTP 504
  const {executeProxyFetch} = await import('../src/utils/apiConfig');
  const timeoutRes = await executeProxyFetch(
    'https://script.google.com/macros/s/TEST/exec',
    '/api/ocr-sales',
    {},
    async () =>
      new Response(
        JSON.stringify({
          ok: false,
          error: 'Batas waktu proxy Apps Script hampir habis saat fallback model.',
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}},
      ),
  );
  assert.equal(timeoutRes.status, 504);

  // 4. Jalur autoStrips online mengirim isPartialBatch saat multi-foto & cegah double-compress di salesOcrCanvas.ts
  assert.match(panelSource, /preserveTallStrips:\s*true,\s*\n\s*\.\.\.\(photosRef\.current\.length > 1 \? \{isPartialBatch: true\} : \{\}\)/);
  assert.match(panelSource, /Server Gemini \(auto-fallback\)/);

  const canvasSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/utils/salesOcrCanvas.ts'),
    'utf8',
  );
  assert.match(canvasSource, /preparedDimsByUrl/);
});

