import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  assessSalesOcrTextQuality,
  cleanOcrNoiseAndStandardizeTerms,
  neatSalesOcrText,
} from '../src/utils/salesOcrCanvas';
import {parseSalesReceiptWithRules} from '../src/constants/categories';
import {parseReceiptFromText} from '../src/utils/receiptParser';

test('Offline OCR quality: menolak hasil kosong, noise simbol sampah, dan teks terlalu pendek', () => {
  assert.equal(assessSalesOcrTextQuality('').isReadable, false);
  assert.equal(assessSalesOcrTextQuality('   \n~~~ ||| ^^^\n___').isReadable, false);
  assert.equal(assessSalesOcrTextQuality('|| @@@ ###\n~~ ===\nabc?').isReadable, false);

  const shortNoise = assessSalesOcrTextQuality('Halo dunia\n12345');
  assert.equal(shortNoise.isReadable, false);
  assert.ok(shortNoise.reason);
});

test('Offline OCR quality: menerima teks struk Shift Report Settlement valid (termasuk 1 baris koma)', () => {
  const validComma =
    'Shift Report Settlement, OP: Jasir14, Report No: 26-0283, Start: 20-12-26 18:42:05, Category: Cimol Ayam, CIMOL AY 22.000 1 22.000, AM PORSI BESAR, Category: Cimol Mozza, CIMOL MO 22.000 7 154.000, ZZA PORSI BESAR, SUMMARY SALES: ITEM SALES 176.000, OMSET 176.000, METHOD OF PAYMENT: CASH 100.000, QR BCA 76.000, Total 176.000';
  const report = assessSalesOcrTextQuality(validComma);
  assert.equal(report.isReadable, true);
  assert.equal(report.hasStructuredItemOrAmount, true);
  assert.ok(report.score >= 60);
});

test('Normalisasi OCR: bersihkan sampah simbol, gabungkan 6 pola wrap menu, dan standarkan istilah domain tanpa mengarang angka/cabang', () => {
  const noisy = [
    '~~~ ||| ^^^',
    'Shift Report Settlement | OP: Jasir14',
    'category: cihol ayam',
    'CIMOL AY 22.000 1 22.000',
    'AM PORSI BESAR',
    'category: cimol beef',
    'CIMOL BE 11.000 1 11.000',
    'EF PORSI KECIL',
    'category: cimol bojot',
    'CIMOL BO 12.000 2 24.000',
    'JOT PORSI BESAR',
    'category: cimol mix',
    'MIX BOJO 17.000 1 17.000',
    'T BEEF',
    'MIX BOJO 17.000 1 17.000',
    'T MOZZA',
    'MIX MOZZ 22.000 1 22.000',
    'A AYAM',
    'category: cimol mozza',
    'CIMOL MO 22.000 2 44.000',
    'ZZA PORSI BESAR',
    'cimol froz3n   1   26.000',
    'air mineral   1   5.000',
    'paper bag   5',
    'paper bowl   2',
    'SUMMARY SALES: ITEM SALES 171.000',
    'MODIFIER: Bumbu Porsi Besar 10',
    'METHOD OF PAYMENT: cash 100.000',
    'qr bca 50.000',
    'tik tok go 21.000',
  ].join('\n');

  const cleaned = cleanOcrNoiseAndStandardizeTerms(noisy);
  assert.ok(!cleaned.includes('~~~'));
  assert.ok(!cleaned.includes('^^^'));
  assert.ok(cleaned.includes('Category: Cimol Ayam'));
  assert.ok(cleaned.includes('Category: Cimol Beef'));
  assert.ok(cleaned.includes('Category: Cimol Bojot'));
  assert.ok(cleaned.includes('Category: Cimol Mix'));
  assert.ok(cleaned.includes('Category: Cimol Mozza'));
  assert.ok(cleaned.includes('Cimol Frozen'));
  assert.ok(cleaned.includes('Air Mineral 600 ML'));
  assert.ok(cleaned.includes('Paper Bag'));
  assert.ok(cleaned.includes('Paper Bowl (Kuah)'));
  assert.ok(cleaned.includes('CASH 100.000'));
  assert.ok(cleaned.includes('QR BCA 50.000'));
  assert.ok(cleaned.includes('TIKTOK GO 21.000'));

  const neat = neatSalesOcrText(noisy);
  assert.ok(neat.includes('CIMOL AYAM PORSI BESAR'));
  assert.ok(neat.includes('CIMOL BEEF PORSI KECIL'));
  assert.ok(neat.includes('CIMOL BOJOT PORSI BESAR'));
  assert.ok(neat.includes('CIMOL MOZZA PORSI BESAR'));
  assert.ok(neat.includes('MIX BOJOT BEEF'));
  assert.ok(neat.includes('MIX BOJOT MOZZA'));
  assert.ok(neat.includes('MIX MOZZA AYAM'));
  assert.ok(neat.includes('MODIFIER:\n'));

  // Tidak boleh mengarang nama cabang bila tidak ada di struk
  assert.ok(!neat.toLowerCase().includes('alun-alun bekasi'));

  const parsed = parseSalesReceiptWithRules(neat, parseReceiptFromText);
  assert.equal(parsed.detectedBreakdown.ayam.besar, 1);
  assert.equal(parsed.detectedBreakdown.beef.kecil, 1);
  assert.equal(parsed.detectedBreakdown.bojot.besar, 2);
  assert.equal(parsed.detectedBreakdown.mozza.besar, 2);
  assert.equal(parsed.mixSales.bojotBeef, 1);
  assert.equal(parsed.mixSales.bojotMozza, 1);
  assert.equal(parsed.mixSales.mozzaAyam, 1);
});

test('SalesPhotoOcrPanel memisahkan badge Data Sesi Sebelumnya vs Terdeteksi dari Struk & merapikan copy', () => {
  const src = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/SalesPhotoOcrPanel.tsx'),
    'utf8',
  );
  assert.ok(src.includes('assessSalesOcrTextQuality'));
  assert.ok(src.includes('Data Sesi Sebelumnya'));
  assert.ok(src.includes('Terdeteksi dari Struk'));
  assert.ok(src.includes('Scan Ulang'));
  assert.ok(src.includes('<span>Reset</span>'));
  assert.ok(!src.includes('Hasil redraw'));
  assert.ok(!src.includes('Cocok dgn OMSET'));
});

test('offlineReceiptOcr: pisahkan 3 lembar struk di atas meja merah gelap & deteksi kemiringan', async () => {
  const {
    classifyReceiptPaperMask,
    detectReceiptStripBoxes,
    binarizePaperStrip,
    findStripSkewAngle,
  } = await import('../src/utils/offlineReceiptOcr');

  const w = 600;
  const h = 400;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Isi latar merah gelap + sedikit bintik hitam
  for (let p = 0, i = 0; p < w * h; p++, i += 4) {
    rgba[i] = 120;
    rgba[i + 1] = 18;
    rgba[i + 2] = 18;
    rgba[i + 3] = 255;
  }
  // Gambar 3 lembar kertas termal netral dengan tinggi berbeda (seperti foto 3 struk)
  const drawStrip = (x0: number, y0: number, x1: number, y1: number) => {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = (y * w + x) * 4;
        rgba[i] = 205;
        rgba[i + 1] = 202;
        rgba[i + 2] = 198;
        rgba[i + 3] = 255;
      }
    }
    // Tambah baris teks gelap tipis
    for (let y = y0 + 20; y < y1 - 20; y += 16) {
      for (let x = x0 + 16; x < x1 - 16; x++) {
        const i = (y * w + x) * 4;
        rgba[i] = 45;
        rgba[i + 1] = 45;
        rgba[i + 2] = 45;
      }
    }
  };
  drawStrip(35, 60, 175, 360);
  drawStrip(215, 110, 355, 330);
  drawStrip(395, 120, 545, 320);

  // Tambah pantulan silau merah terang di kanan atas (harus diabaikan)
  for (let y = 10; y < 40; y++) {
    for (let x = 480; x < 530; x++) {
      const i = (y * w + x) * 4;
      rgba[i] = 255;
      rgba[i + 1] = 160;
      rgba[i + 2] = 160;
    }
  }

  const {isPaper, gray} = classifyReceiptPaperMask(rgba, w, h);
  const boxes = detectReceiptStripBoxes(isPaper, w, h);
  assert.equal(boxes.length, 3, 'Harus mendeteksi tepat 3 lembar struk');
  assert.ok(boxes[1].y0 > boxes[0].y0, 'Batas atas Strip 2 harus lebih ketat (tidak ikut tinggi Strip 1)');

  const s1 = binarizePaperStrip(gray, isPaper, w, boxes[0]);
  assert.equal(s1.bin[0], 255, 'Sudut latar belakang meja wajib putih murni 255');
  assert.ok(s1.bin.some((v) => v === 0), 'Teks gelap di atas kertas harus dipertahankan');
  assert.equal(s1.flatGray[0], 255, 'flatGray luar kertas wajib putih murni 255');
  assert.ok(s1.flatGray.some((v) => v < 100), 'flatGray harus mempertahankan tinta gelap anti-aliased');
  assert.equal(findStripSkewAngle(s1.w, s1.h, s1.bin, 8, 1), 0);
});

test('Pre-check ketajaman kanvas membedakan struk tajam, foto blur, kontras rendah, dan resolusi kecil', async () => {
  const {analyzeCanvasSharpnessMetrics} = await import('../src/utils/salesOcrCanvas');

  const w = 480;
  const h = 480;
  const sharpRgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const isTextStroke =
        y >= 60 &&
        y <= 420 &&
        y % 18 >= 0 &&
        y % 18 <= 3 &&
        x >= 60 &&
        x <= 400 &&
        x % 10 >= 0 &&
        x % 10 <= 3;
      const val = isTextStroke ? 22 : 242;
      sharpRgba[idx] = val;
      sharpRgba[idx + 1] = val;
      sharpRgba[idx + 2] = val;
      sharpRgba[idx + 3] = 255;
    }
  }

  const sharpReport = analyzeCanvasSharpnessMetrics(sharpRgba, w, h, 960, 1280);
  assert.equal(sharpReport.isBlurry, false);
  assert.equal(sharpReport.isLowResolution, false);
  assert.equal(sharpReport.isLowContrast, false);
  assert.ok(sharpReport.sharpnessScore >= 50);
  assert.equal(sharpReport.warnings.length, 0);

  // Simulasikan foto buram dengan box blur radius 5 pada buffer tajam
  const blurredRgba = new Uint8ClampedArray(w * h * 4);
  const radius = 5;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      let count = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const ny = Math.max(0, Math.min(h - 1, y + dy));
        for (let dx = -radius; dx <= radius; dx++) {
          const nx = Math.max(0, Math.min(w - 1, x + dx));
          sum += sharpRgba[(ny * w + nx) * 4];
          count += 1;
        }
      }
      const avg = Math.round(sum / count);
      const idx = (y * w + x) * 4;
      blurredRgba[idx] = avg;
      blurredRgba[idx + 1] = avg;
      blurredRgba[idx + 2] = avg;
      blurredRgba[idx + 3] = 255;
    }
  }

  const blurReport = analyzeCanvasSharpnessMetrics(blurredRgba, w, h, 960, 1280);
  assert.equal(blurReport.isBlurry, true);
  assert.ok(blurReport.sharpnessScore < sharpReport.sharpnessScore);
  assert.ok(blurReport.warnings.length > 0);

  // Simulasikan foto beresolusi kecil (< 400px) & kontras sangat rendah
  const lowContrastRgba = new Uint8ClampedArray(240 * 240 * 4);
  lowContrastRgba.fill(210);
  const lowReport = analyzeCanvasSharpnessMetrics(lowContrastRgba, 240, 240, 240, 240);
  assert.equal(lowReport.isLowResolution, true);
  assert.equal(lowReport.isLowContrast, true);
  assert.equal(lowReport.isBlurry, true);
  assert.ok(lowReport.warnings.length >= 2);
});

test('Kompresi kanvas & utilitas crop: batasi sisi panjang tetap tajam tanpa upscale dan clamp area crop aman', async () => {
  const {
    computeSalesOcrCanvasDimensions,
    normalizeCropRect,
    SALES_OCR_MAX_LONG_EDGE,
  } = await import('../src/utils/salesOcrCanvas');

  const tall = computeSalesOcrCanvasDimensions(1200, 3600, 1000, 2200, 2_000_000, SALES_OCR_MAX_LONG_EDGE);
  assert.ok(Math.max(tall.width, tall.height) <= SALES_OCR_MAX_LONG_EDGE);
  assert.equal(tall.height, SALES_OCR_MAX_LONG_EDGE);
  assert.equal(tall.width, 480);

  const small = computeSalesOcrCanvasDimensions(640, 960, 1000, 2200, 2_000_000, SALES_OCR_MAX_LONG_EDGE);
  assert.equal(small.width, 640);
  assert.equal(small.height, 960);

  const clampedTiny = normalizeCropRect({x: 0.98, y: -0.2, width: 0.01, height: 1.5});
  assert.ok(clampedTiny.x <= 0.92);
  assert.equal(clampedTiny.y, 0);
  assert.ok(clampedTiny.width >= 0.08);
  assert.ok(clampedTiny.x + clampedTiny.width <= 1);
  assert.ok(clampedTiny.y + clampedTiny.height <= 1);
});

test('Audit artifact nyata: Quick Crop memakai file asli, deteksi blur adaptif HD tidak false positive, dan Z-Report PDF tidak double-count Double Ngeju', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const {extractOfflinePdfTextFromDataUrl} = await import('../src/utils/salesOcrCanvas');
  const {parseReceiptFromText} = await import('../src/utils/receiptParser');

  // 1. Pastikan Quick Crop mengambil sumber resolusi penuh dari originalFilesRef
  const panelSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/SalesPhotoOcrPanel.tsx'),
    'utf8',
  );
  assert.match(panelSource, /const highResCropSource = originalFilesRef\.current\.get\(target\.id\) \?\? target\.dataUrl;/);
  assert.match(panelSource, /cropSalesOcrImage\(highResCropSource,/);

  // 2. Pastikan radius tepi adaptif aktif di analyzeCanvasSharpnessMetrics
  const canvasSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/utils/salesOcrCanvas.ts'),
    'utf8',
  );
  assert.match(canvasSource, /const edgeRadius = Math\.max\(1, Math\.min\(3, Math\.round\(Math\.max\(safeW, safeH\) \/ 700\)\)\);/);

  // 3. Verifikasi langsung file PDF Z-Report di public/assets/aistudio
  const pdfPath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/zreport_2026-12-16_21_51_16.627360_e16aa712.pdf',
  );
  if (fs.existsSync(pdfPath)) {
    const pdfBuf = fs.readFileSync(pdfPath);
    const pdfText = await extractOfflinePdfTextFromDataUrl(
      `data:application/pdf;base64,${pdfBuf.toString('base64')}`,
    );
    const parsed = parseReceiptFromText(pdfText);
    assert.equal(parsed.parsedItemsOmset, 588000);
    assert.equal(parsed.detectedBreakdown.mozza.besar, 10);
    assert.equal(parsed.detectedBreakdown.mozza.kecil, 20);
    assert.equal(parsed.detectedPayments.posCash, 411000);
    assert.equal(parsed.detectedPayments.qrBca, 177000);
    assert.equal(parsed.detectedPayments.cashOut, 100000);
    assert.equal(parsed.detectedPayments.totalCash, 311000);
    assert.equal(parsed.operatorName, 'Cimahpar Staff');
  }
});

test('Auto-crop multi-strip OCR online: pisahkan 3 struk sempit meja merah, abaikan 1 struk, dan akurasi penuh 26-0285', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const {shouldAutoSplitMultiReceiptStrips} = await import('../src/utils/offlineReceiptOcr');
  const {parseReceiptFromText} = await import('../src/utils/receiptParser');
  const {parseSalesReceiptWithRules} = await import('../src/constants/categories');

  // 3 strip khas 26-0285 di kanvas deteksi 540x720 -> WAJIB auto-split
  assert.equal(
    shouldAutoSplitMultiReceiptStrips(
      [
        {x0: 45, y0: 108, x1: 188, y1: 638, paperFraction: 0.89},
        {x0: 193, y0: 39, x1: 334, y1: 719, paperFraction: 0.84},
        {x0: 338, y0: 227, x1: 461, y1: 518, paperFraction: 0.89},
      ],
      540,
      0.435,
    ),
    true,
  );
  // 1 struk / kertas memenuhi layar -> JANGAN auto-split
  assert.equal(
    shouldAutoSplitMultiReceiptStrips(
      [{x0: 10, y0: 20, x1: 200, y1: 700, paperFraction: 0.9}],
      210,
      0.75,
    ),
    false,
  );
  assert.equal(
    shouldAutoSplitMultiReceiptStrips(
      [
        {x0: 10, y0: 10, x1: 300, y1: 700, paperFraction: 0.92},
        {x0: 310, y0: 10, x1: 530, y1: 700, paperFraction: 0.92},
      ],
      540,
      0.85,
    ),
    false,
  );

  // Pastikan SalesPhotoOcrPanel memakai preserveTallStrips agar strip tinggi-sempit tidak diperkecil lagi ke 1280px
  const panelSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/SalesPhotoOcrPanel.tsx'),
    'utf8',
  );
  assert.match(panelSource, /splitMultiReceiptStripsForOnline/);
  assert.match(panelSource, /preserveTallStrips:\s*true/);
  assert.match(panelSource, /compactEntries:\s*autoStrips\.compactStrips\.map/);
  assert.match(panelSource, /if\s*\(ocrMode\s*!==\s*'offline'\s*\|\|\s*lastOcrSource\s*===\s*'online'\)\s*return null;/);
  assert.match(panelSource, /detectedStripCount:\s*autoStrips\.detectedStripCount,\s*\n\s*stripPreviews:\s*undefined/);

  // Verifikasi hasil parse struk 26-0285 lengkap dengan modifier 3 bundling & ZARELLA KUAH KEJ
  const raw260285 = [
    'CIMOL BOJOT AA ALUN ALUN BEKASI',
    'OP : Jasir14',
    'ReportNo : 26-0285',
    'First Login : 22-12-26 16:06:39',
    'Category:Bundling',
    'Double N 30.000 1 30.000',
    'geju',
    'Ngeju Ay 20.000 1 20.000',
    'am SMALL',
    'Ngeju Be 20.000 1 20.000',
    'ef SMALL',
    'Category:Cimol Ayam',
    'CIMOL AY 22.000 1 22.000',
    'AM PORSI BESAR',
    'Category:Cimol Bojot',
    'CIMOL BO 12.000 13 156.000',
    'JOT PORSI BESAR',
    'CIMOL BO 6.000 8 48.000',
    'JOT PORSI KECIL',
    'Category:Cimol Kuah',
    'Cimol Ay 15.000 1 15.000',
    'am Kuah Keju',
    'CIMOL MO 15.000 5 75.000',
    'ZARELLA KUAH KEJ',
    'Category:Cimol Mix',
    'MIX AYAM 22.000 1 22.000',
    'BEEF',
    'MIX BOJO 17.000 1 17.000',
    'T BEEF',
    'MIX BOJO 17.000 2 34.000',
    'T MOZZA',
    'MIX MOZZ 22.000 1 22.000',
    'A AYAM',
    'MIX MOZZ 22.000 1 22.000',
    'A BEEF',
    'Category:Cimol Mozza',
    'CIMOL MO 22.000 11 242.000',
    'ZZA PORSI BESAR',
    'CIMOL MO 11.000 3 33.000',
    'ZZA PORSI KECIL',
    '---MODIFIER---',
    'Double Ngeju Menu 1 1',
    '-Cimol Mozzarella Porsi Besar 1',
    'Double Ngeju Menu 2 1',
    '-Cimol Mozzarella Porsi Kecil 1',
    'Ngeju Ayam SMALL Menu 1 1',
    '-Cimol Ayam Porsi Kecil 1',
    'Ngeju Ayam SMALL Menu 2 1',
    '-Cimol Mozzarella Porsi Kecil 1',
    'Ngeju Beef SMALL Menu 1 1',
    '-Cimol Beef Porsi Kecil 1',
    'Ngeju Beef SMALL Menu 2 1',
    '-Cimol Mozzarella Porsi Kecil 1',
    '---SUMMARY SALES---',
    'ITEM SALES 778.000',
    'DISCOUNT BILL (8.500)',
    'GROSS SALES 769.500',
    'OMSET 769.500',
    'CASH 362.000',
    'QR BCA 312.000',
    'TIKTOK GO 95.500',
    'Total Qty Item Penjualan 51',
    'Total Settlement Cash 362.000',
    'Selisih Uang -0',
  ].join('\n');

  const parsed = parseSalesReceiptWithRules(raw260285, parseReceiptFromText);
  assert.deepEqual(parsed.kuahVariants, {bojot: 0, mozza: 5, ayam: 1, beef: 0});
  assert.deepEqual(parsed.detectedBreakdown.mozza, {besar: 12, kecil: 6});
  assert.deepEqual(parsed.detectedBreakdown.bojot, {besar: 13, kecil: 8});
  assert.deepEqual(parsed.detectedBreakdown.ayam, {besar: 1, kecil: 1});
  assert.deepEqual(parsed.detectedBreakdown.beef, {besar: 0, kecil: 1});
  assert.equal(parsed.parsedItemsOmset, 778000);
  assert.equal(parsed.totalItemSoldReceipt, 51);
  assert.equal(parsed.detectedPayments.tiktokGo, 95500);
  assert.equal(parsed.detectedPayments.printedDiscount, 8500);
  assert.equal(parsed.detectedPayments.cashValidationDiff, 0);

  // Verifikasi margin aman (tilt-safe) pada batas potong online multi-strip
  const {computeSafeOnlineStripCropBounds} = await import('../src/utils/offlineReceiptOcr');
  const demoBoxes = [
    {x0: 45, y0: 108, x1: 188, y1: 638, paperFraction: 0.89},
    {x0: 193, y0: 39, x1: 334, y1: 719, paperFraction: 0.84},
    {x0: 338, y0: 227, x1: 461, y1: 518, paperFraction: 0.89},
  ];
  const s1 = computeSafeOnlineStripCropBounds(demoBoxes, 0, 3072, 4096, 540, 720);
  const s2 = computeSafeOnlineStripCropBounds(demoBoxes, 1, 3072, 4096, 540, 720);
  const s3 = computeSafeOnlineStripCropBounds(demoBoxes, 2, 3072, 4096, 540, 720);
  // Strip luar kiri & kanan wajib punya ruang napas >= 100 px di sisi luar dan >= 48 px di atas/bawah
  assert.ok(demoBoxes[0].x0 * (3072 / 540) - s1.sx >= 100, 'Strip 1 harus punya margin kiri lega');
  assert.ok(s3.sx + s3.sw - demoBoxes[2].x1 * (3072 / 540) >= 100, 'Strip 3 harus punya margin kanan lega');
  assert.ok(demoBoxes[0].y0 * (4096 / 720) - s1.sy >= 48, 'Strip 1 harus punya margin atas lega');
  assert.ok(demoBoxes[1].x0 * (3072 / 540) - s2.sx >= 28, 'Strip tengah harus punya kelonggaran sisi dalam');
  // Tidak boleh melewati batas resolusi asli
  for (const s of [s1, s2, s3]) {
    assert.ok(s.sx >= 0 && s.sy >= 0);
    assert.ok(s.sx + s.sw <= 3072 && s.sy + s.sh <= 4096);
  }
});

test('Deteksi multi-strip horizontal (+90°/+270°), ukuran kanvas landscape 1440px, dan koreksi noda GROSS SALES pada 26-0283', async () => {
  const {
    classifyReceiptPaperMask,
    detectOrientedReceiptStrips,
    shouldAutoSplitMultiReceiptStrips,
    mapRotatedStripCropToSource,
  } = await import('../src/utils/offlineReceiptOcr');
  const {
    computeSalesOcrCanvasDimensions,
    SALES_OCR_MAX_LONG_EDGE,
  } = await import('../src/utils/salesOcrCanvas');
  const {parseReceiptFromText} = await import('../src/utils/receiptParser');
  const {parseSalesReceiptWithRules} = await import('../src/constants/categories');

  // 1. Foto landscape 4096x3072 harus mempertahankan sisi panjang hingga 1440px (bukan terpotong 1000x750)
  const landscapeDim = computeSalesOcrCanvasDimensions(
    4096,
    3072,
    SALES_OCR_MAX_LONG_EDGE,
    2200,
    2_000_000,
    SALES_OCR_MAX_LONG_EDGE,
  );
  assert.equal(landscapeDim.width, 1440);
  assert.equal(landscapeDim.height, 1080);

  // 2. Simulasi kanvas landscape 360x270 dengan 3 strip kertas horizontal (rotasi -90° / +90°)
  const buildHorizontalStripsRgba = (inkSide: 'bottomHalfIn90' | 'topHalfIn90') => {
    const W = 360;
    const H = 270;
    const rgba = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      rgba[i * 4] = 85;
      rgba[i * 4 + 1] = 22;
      rgba[i * 4 + 2] = 22;
      rgba[i * 4 + 3] = 255;
    }
    const yRanges: Array<[number, number]> = [
      [25, 92],
      [98, 165],
      [172, 238],
    ];
    for (const [y0, y1] of yRanges) {
      for (let y = y0; y <= y1; y++) {
        for (let x = 40; x <= 320; x++) {
          const idx = (y * W + x) * 4;
          rgba[idx] = 242;
          rgba[idx + 1] = 240;
          rgba[idx + 2] = 236;
          // Di rotasi +90° CW: y besar menjadi x kecil (sisi kiri strip).
          const isInkRow =
            inkSide === 'bottomHalfIn90'
              ? y >= Math.floor(y0 + (y1 - y0) * 0.58) && y <= y1 - 5
              : y >= y0 + 5 && y <= Math.floor(y0 + (y1 - y0) * 0.35);
          if (isInkRow && x % 4 === 0) {
            rgba[idx] = 35;
            rgba[idx + 1] = 35;
            rgba[idx + 2] = 35;
          }
        }
      }
    }
    return {rgba, W, H};
  };

  const sim90 = buildHorizontalStripsRgba('bottomHalfIn90');
  const mask90 = classifyReceiptPaperMask(sim90.rgba, sim90.W, sim90.H);
  const oriented90 = detectOrientedReceiptStrips(
    mask90.isPaper,
    mask90.gray,
    sim90.W,
    sim90.H,
    mask90.paperRatio,
  );
  assert.equal(oriented90.orientation, 'horizontal');
  assert.equal(oriented90.rotationDeg, 90);
  assert.equal(oriented90.boxes.length, 3);
  assert.equal(shouldAutoSplitMultiReceiptStrips(oriented90.boxes, oriented90.rotW, mask90.paperRatio), true);

  const mapped90 = mapRotatedStripCropToSource({sx: 35, sy: 40, sw: 60, sh: 260}, sim90.W, sim90.H, 90);
  assert.ok(mapped90.sx >= 0 && mapped90.sy >= 0);
  assert.ok(mapped90.sx + mapped90.sw <= sim90.W && mapped90.sy + mapped90.sh <= sim90.H);

  const sim270 = buildHorizontalStripsRgba('topHalfIn90');
  const mask270 = classifyReceiptPaperMask(sim270.rgba, sim270.W, sim270.H);
  const oriented270 = detectOrientedReceiptStrips(
    mask270.isPaper,
    mask270.gray,
    sim270.W,
    sim270.H,
    mask270.paperRatio,
  );
  assert.equal(oriented270.orientation, 'horizontal');
  assert.equal(oriented270.rotationDeg, 270);
  assert.equal(oriented270.boxes.length, 3);

  const mapped270 = mapRotatedStripCropToSource({sx: 35, sy: 40, sw: 60, sh: 260}, sim270.W, sim270.H, 270);
  assert.ok(mapped270.sx >= 0 && mapped270.sy >= 0);
  assert.ok(mapped270.sx + mapped270.sw <= sim270.W && mapped270.sy + mapped270.sh <= sim270.H);

  // 3. Report 26-0283 dengan noda angka 6->8 pada GROSS SALES (584.000 terbaca padahal ITEM SALES 569k - DISCOUNT 5k = OMSET 564k)
  const raw260283SmudgedGross = [
    'CIMOL BOJOT AA ALUN ALUN BEKASI',
    'OP : Jasir14',
    'ReportNo : 26-0283',
    'Start : 20-12-26 16:42:05',
    'End : 20-12-26 22:17:06',
    'Category:Cimol Ayam',
    'CIMOL AYAM PORSI BESAR 22.000 1 22.000',
    'CIMOL AYAM PORSI KECIL 11.000 1 11.000',
    'Category:Cimol Beef',
    'CIMOL BEEF PORSI KECIL 11.000 1 11.000',
    'Category:Cimol Bojot',
    'CIMOL BOJOT PORSI BESAR 12.000 8 96.000',
    'CIMOL BOJOT PORSI KECIL 6.000 6 36.000',
    'Category:Cimol Mix',
    'MIX BOJOT BEEF 17.000 2 34.000',
    'MIX BOJOT MOZZA 17.000 3 51.000',
    'MIX MOZZA AYAM 22.000 2 44.000',
    'Category:Cimol Mozza',
    'CIMOL MOZZA PORSI BESAR 22.000 7 154.000',
    'CIMOL MOZZA PORSI KECIL 11.000 10 110.000',
    '---SUMMARY SALES---',
    'ITEM SALES 569.000',
    'DISCOUNT BILL (5.000)',
    'GROSS SALES 584.000',
    'OMSET 564.000',
    '---METHOD OF PAYMENT---',
    'CASH 137.000',
    'QR BCA 398.000',
    'TIKTOK GO 29.000',
    'Total 564.000',
    '---Cash In Cash Out---',
    'Cash Out 22.000',
    'GAS -22.000',
    'Total Omset 564.000',
    'Total Qty Item Penjualan 41',
    'Total Settlement Cash 115.000',
    'Selisih Uang -0',
  ].join('\n');

  const parsed260283 = parseSalesReceiptWithRules(raw260283SmudgedGross, parseReceiptFromText);
  assert.equal(parsed260283.parsedItemsOmset, 569000);
  assert.equal(parsed260283.totalItemSoldReceipt, 41);
  assert.equal(parsed260283.detectedPayments.itemSalesAmount, 569000);
  assert.equal(parsed260283.detectedPayments.tiktokGoDiscount, 5000, 'Diskon harus tetap 5.000 (tidak tertimpa 584k - 564k = 20k)');
  assert.equal(parsed260283.detectedPayments.printedGrossSales, 564000, 'Noda GROSS SALES 584.000 dikoreksi ke OMSET 564.000');
  assert.equal(parsed260283.detectedPayments.totalOmset, 564000);
  assert.equal(parsed260283.detectedPayments.cashValidationDiff, 0);
});

test('Audit OCR SO offline Alun-alun Bekasi 2026-12-22: 3/3 header & 12/12 baris tepat termasuk 14->4/1, u->4, ug->48, dan sisa 1-12', async () => {
  const {
    parseStockOpnameHeaderText,
    parseStockOpnameTableFromOcrText,
    validateAndRepairSoCols,
  } = await import('../src/utils/stockOpnameOfflineOcr');

  const header = parseStockOpnameHeaderText(
    [
      'Kalkulator Stock Opname',
      'Nama Outlet',
      'Alun-alun Bekasi',
      'Tanggal SO Petugas SO',
      '22/12/2026 (m] Achmad Hidayat Jasir',
    ].join('\n'),
  );
  assert.deepEqual(header, {
    outletName: 'Alun-alun Bekasi',
    soDate: '2026-12-22',
    petugasSo: 'Achmad Hidayat Jasir',
  });

  const rows = parseStockOpnameTableFromOcrText(
    [
      '1 Cimol Bojot 37 0 37 0 0 0 Hapus',
      '2 Cimol Keju (Mozza) 25 1 39 0 0 0 Hapus',
      '3 Cimol Ayam 6 0 6 0 0 0 Hapus',
      '4 Cimol Beef u 0 u 0 0 0 Hapus',
      '5 Cimol Frozen 0 0 0 0 0 0 Hapus',
      '6 Air Mineral 600 mL 0 0 0 0 0 0 Hapus',
      '7 Paper Bag 183 0 ug 135 135 0 Hapus',
      '8 Bumbu Kaldu 20 0 6 u 1 0 Hapus',
      '9 Bumbu Keju Pedas 20 0 6 u 1 0 Hapus',
      '10 Chili oil 20 0 6 u u 0 Hapus',
      '11 Pilus Cikur 20 0 6 u 1 0 Hapus',
      '12 Sendok 20 0 6 u 1 0 Hapus',
    ].join('\n'),
  );

  const expected: Array<[string, number, number, number, number]> = [
    ['Cimol Bojot', 37, 0, 37, 0],
    ['Cimol Keju (Mozza)', 25, 14, 39, 0],
    ['Cimol Ayam', 6, 0, 6, 0],
    ['Cimol Beef', 4, 0, 4, 0],
    ['Cimol Frozen', 0, 0, 0, 0],
    ['Air Mineral 600 mL', 0, 0, 0, 0],
    ['Paper Bag', 183, 0, 48, 135],
    ['Bumbu Kaldu', 20, 0, 6, 14],
    ['Bumbu Keju Pedas', 20, 0, 6, 14],
    ['Chili Oil', 20, 0, 6, 14],
    ['Pilus Cikur', 20, 0, 6, 14],
    ['Sendok', 20, 0, 6, 14],
  ];
  assert.equal(rows.length, 12);
  for (const [name, sisa, dc, jual, fisik] of expected) {
    const hit = rows.find((r) => (r.name ?? '').toLowerCase() === name.toLowerCase());
    assert.ok(hit, `Baris hilang: ${name}`);
    assert.equal(hit.stockSisaKemarin, sisa, `${name} sisa`);
    assert.equal(hit.stockDcHariIni, dc, `${name} dc`);
    assert.equal(hit.penjualan, jual, `${name} jual`);
    assert.equal(hit.stockFisik, fisik, `${name} fisik`);
  }

  // Pass 3A case: 20 | 0 | 6 | 4 | 4 | 0 harus pulih menjadi 20 | 0 | 6 | 14 | 14 | 0 (bukan penjualan 16!)
  const repairedExtra = validateAndRepairSoCols({
    sisaKemarin: 20,
    dcHariIni: 0,
    penjualan: 6,
    stockSeharusnya: 4,
    stockFisik: 4,
    selisihQty: 0,
    hasExplicitSisa: true,
    hasExplicitDc: true,
    hasExplicitPenjualan: true,
    hasExplicitSeharusnya: true,
    hasExplicitFisik: true,
    hasExplicitSelisih: true,
  });
  assert.deepEqual(
    [
      repairedExtra.sisaKemarin,
      repairedExtra.dcHariIni,
      repairedExtra.penjualan,
      repairedExtra.stockSeharusnya,
      repairedExtra.stockFisik,
      repairedExtra.selisihQty,
    ],
    [20, 0, 6, 14, 14, 0],
  );
});

test('Perkuahan SO (Bumbu Kaldu..Sendok): enforceImportedSoPayloadMath anti-korupsi 6->16 & konsensus sinkron ke Paper Bowl/Kuah', async () => {
  const {enforceImportedSoPayloadMath, buildRecordFromImportedSoImage} = await import(
    '../src/constants/stockOpname'
  );

  const repairedPayload = enforceImportedSoPayloadMath({
    outletName: 'Alun-alun Bekasi',
    soDate: '2026-12-22',
    petugasSo: 'Achmad Hidayat Jasir',
    rows: [
      {no: 1, name: 'Cimol Bojot', stockSisaKemarin: 37, stockDcHariIni: 0, penjualan: 37, stockSeharusnya: 0, stockFisik: 0, selisihQty: 0},
      {no: 2, name: 'Cimol Keju (Mozza)', stockSisaKemarin: 25, stockDcHariIni: 14, penjualan: 39, stockSeharusnya: 0, stockFisik: 0, selisihQty: 0},
      {no: 3, name: 'Cimol Ayam', stockSisaKemarin: 6, stockDcHariIni: 0, penjualan: 6, stockSeharusnya: 0, stockFisik: 0, selisihQty: 0},
      {no: 4, name: 'Cimol Beef', stockSisaKemarin: 4, stockDcHariIni: 0, penjualan: 4, stockSeharusnya: 0, stockFisik: 0, selisihQty: 0},
      {no: 5, name: 'Cimol Frozen', stockSisaKemarin: 0, stockDcHariIni: 0, penjualan: 0, stockSeharusnya: 0, stockFisik: 0, selisihQty: 0},
      {no: 6, name: 'Air Mineral 600 mL', stockSisaKemarin: 0, stockDcHariIni: 0, penjualan: 0, stockSeharusnya: 0, stockFisik: 0, selisihQty: 0},
      {no: 7, name: 'Paper Bag', stockSisaKemarin: 183, stockDcHariIni: 0, penjualan: 48, stockSeharusnya: 135, stockFisik: 135, selisihQty: 0},
      {no: 8, name: 'Bumbu Kaldu', stockSisaKemarin: 20, stockDcHariIni: 0, penjualan: 6, stockSeharusnya: 4, stockFisik: 4, selisihQty: 0},
      {no: 9, name: 'Bumbu Keju Pedas', stockSisaKemarin: 20, stockDcHariIni: 0, penjualan: 6, stockSeharusnya: 1, stockFisik: 4, selisihQty: 0},
      {no: 10, name: 'Chili Oil', stockSisaKemarin: 20, stockDcHariIni: 0, penjualan: 6, stockSeharusnya: 4, stockFisik: 1, selisihQty: 0},
      {no: 11, name: 'Pilus Cikur', stockSisaKemarin: 20, stockDcHariIni: 0, penjualan: 6, stockSeharusnya: 4, stockFisik: 4, selisihQty: 0},
      {no: 12, name: 'Sendok', stockSisaKemarin: 20, stockDcHariIni: 0, penjualan: 6, stockSeharusnya: 4, stockFisik: 4, selisihQty: 0},
    ],
  });

  for (const extraName of ['Bumbu Kaldu', 'Bumbu Keju Pedas', 'Chili Oil', 'Pilus Cikur', 'Sendok']) {
    const row = repairedPayload.rows.find((r) => r.name === extraName);
    assert.ok(row, `Baris hilang: ${extraName}`);
    assert.deepEqual(
      [row.stockSisaKemarin, row.stockDcHariIni, row.penjualan, row.stockSeharusnya, row.stockFisik, row.selisihQty],
      [20, 0, 6, 14, 14, 0],
      `${extraName} harus tetap 20|0|6|14|14|0 (bukan 6->16)`,
    );
  }

  // Konsensus perkuahan: jika 1 dari 5 baris meleset (20|0|5|15), Paper Bowl (Kuah) & sales.kuah tetap pakai mayoritas (20|0|6|14)
  const recordWithNoise = buildRecordFromImportedSoImage({
    outletName: 'Alun-alun Bekasi',
    soDate: '2026-12-22',
    petugasSo: 'Achmad Hidayat Jasir',
    rows: [
      {no: 8, name: 'Bumbu Kaldu', stockSisaKemarin: 20, stockDcHariIni: 0, penjualan: 5, stockSeharusnya: 15, stockFisik: 15, selisihQty: 0},
      {no: 9, name: 'Bumbu Keju Pedas', stockSisaKemarin: 20, stockDcHariIni: 0, penjualan: 6, stockSeharusnya: 14, stockFisik: 14, selisihQty: 0},
      {no: 10, name: 'Chili Oil', stockSisaKemarin: 20, stockDcHariIni: 0, penjualan: 6, stockSeharusnya: 14, stockFisik: 14, selisihQty: 0},
      {no: 11, name: 'Pilus Cikur', stockSisaKemarin: 20, stockDcHariIni: 0, penjualan: 6, stockSeharusnya: 14, stockFisik: 14, selisihQty: 0},
      {no: 12, name: 'Sendok', stockSisaKemarin: 20, stockDcHariIni: 0, penjualan: 6, stockSeharusnya: 14, stockFisik: 14, selisihQty: 0},
    ],
  });

  assert.ok(recordWithNoise.kuahPackaging);
  assert.ok(recordWithNoise.salesBreakdown);
  assert.deepEqual(recordWithNoise.kuahPackaging.bumbuKaldu, {old: 20, baseOld: 20, addedNew: 0, used: 5, available: 15});
  assert.deepEqual(recordWithNoise.kuahPackaging.bumbuKejuPedas, {old: 20, baseOld: 20, addedNew: 0, used: 6, available: 14});
  assert.deepEqual(recordWithNoise.kuahPackaging.chiliOil, {old: 20, baseOld: 20, addedNew: 0, used: 6, available: 14});
  assert.deepEqual(recordWithNoise.kuahPackaging.pilusCikur, {old: 20, baseOld: 20, addedNew: 0, used: 6, available: 14});
  assert.deepEqual(recordWithNoise.kuahPackaging.sendok, {old: 20, baseOld: 20, addedNew: 0, used: 6, available: 14});
  assert.deepEqual(recordWithNoise.kuahPackaging.paperBowl, {old: 20, baseOld: 20, addedNew: 0, used: 6, available: 14});
  assert.equal(recordWithNoise.sales.kuah, 6);
  assert.equal(recordWithNoise.salesBreakdown.kuah, 6);
  assert.equal(recordWithNoise.availableStock.kuah, 14);
  assert.equal(recordWithNoise.oldStock.kuah, 20);

  // normalizeKuahPackagingStocks tidak boleh menghapus 5 item perkuahan menjadi 0
  const {normalizeKuahPackagingStocks} = await import('../src/constants/categories');
  const normKp = normalizeKuahPackagingStocks(recordWithNoise.kuahPackaging);
  assert.deepEqual(normKp.bumbuKaldu, {old: 20, baseOld: 20, addedNew: 0, used: 5, available: 15});
  assert.deepEqual(normKp.bumbuKejuPedas, {old: 20, baseOld: 20, addedNew: 0, used: 6, available: 14});
  assert.deepEqual(normKp.chiliOil, {old: 20, baseOld: 20, addedNew: 0, used: 6, available: 14});
  assert.deepEqual(normKp.pilusCikur, {old: 20, baseOld: 20, addedNew: 0, used: 6, available: 14});
  assert.deepEqual(normKp.sendok, {old: 20, baseOld: 20, addedNew: 0, used: 6, available: 14});
  assert.deepEqual(normKp.paperBowl, {old: 20, baseOld: 20, addedNew: 0, used: 6, available: 14});

  // syncRecordWithSoData menyinkronkan edit baris perkuahan kembali ke paperBowl & kuah
  const {syncRecordWithSoData} = await import('../src/constants/stockOpname');
  const synced = syncRecordWithSoData(recordWithNoise, {
    outletName: 'Alun-alun Bekasi',
    soDate: '2026-12-22',
    petugasSo: 'Achmad Hidayat Jasir',
    soRows: [
      {id: 'extra-bumbuKaldu', name: 'Bumbu Kaldu', stockSisaKemarin: 20, stockDcHariIni: 0, penjualan: 8, stockFisik: 12},
      {id: 'extra-bumbuKejuPedas', name: 'Bumbu Keju Pedas', stockSisaKemarin: 20, stockDcHariIni: 0, penjualan: 8, stockFisik: 12},
      {id: 'extra-chiliOil', name: 'Chili Oil', stockSisaKemarin: 20, stockDcHariIni: 0, penjualan: 8, stockFisik: 12},
      {id: 'extra-pilusCikur', name: 'Pilus Cikur', stockSisaKemarin: 20, stockDcHariIni: 0, penjualan: 8, stockFisik: 12},
      {id: 'extra-sendok', name: 'Sendok', stockSisaKemarin: 20, stockDcHariIni: 0, penjualan: 8, stockFisik: 12},
    ],
  });
  assert.ok(synced.kuahPackaging);
  assert.deepEqual(synced.kuahPackaging.paperBowl, {old: 20, baseOld: 20, addedNew: 0, used: 8, available: 12});
  assert.equal(synced.sales.kuah, 8);
  assert.equal(synced.availableStock.kuah, 12);

  // 5-kolom tanpa selisih (20 0 6 14 14) tidak boleh bergeser menjadi seharusnya=6 fisik=14
  const {parseStockOpnameTableFromOcrText} = await import('../src/utils/stockOpnameOfflineOcr');
  const fiveColRows = parseStockOpnameTableFromOcrText(
    '8 Bumbu Kaldu 20 0 6 14 14 Hapus',
  );
  const kaldu5 = fiveColRows.find((r) => r.name === 'Bumbu Kaldu');
  assert.ok(kaldu5);
  assert.deepEqual(
    [kaldu5.stockSisaKemarin, kaldu5.stockDcHariIni, kaldu5.penjualan, kaldu5.stockSeharusnya, kaldu5.stockFisik, kaldu5.selisihQty],
    [20, 0, 6, 14, 14, 0],
  );

  // Kasus nyata: 14 terbaca 5 (20 | 0 | 6 | 5 | 5 | 0) harus pulih ke 20 | 0 | 6 | 14 | 14 | 0 (bukan sisa Paper Bowl 5!)
  const {validateAndRepairSoCols} = await import('../src/utils/stockOpnameOfflineOcr');
  const fixed5 = validateAndRepairSoCols({
    sisaKemarin: 20,
    dcHariIni: 0,
    penjualan: 6,
    stockSeharusnya: 5,
    stockFisik: 5,
    selisihQty: 0,
    hasExplicitSisa: true,
    hasExplicitDc: true,
    hasExplicitPenjualan: true,
    hasExplicitSeharusnya: true,
    hasExplicitFisik: true,
    hasExplicitSelisih: true,
  });
  assert.deepEqual(
    [fixed5.sisaKemarin, fixed5.dcHariIni, fixed5.penjualan, fixed5.stockSeharusnya, fixed5.stockFisik, fixed5.selisihQty],
    [20, 0, 6, 14, 14, 0],
  );

  const enforced5 = enforceImportedSoPayloadMath({
    soDate: '2026-12-22',
    rows: [
      {no: 8, name: 'Bumbu Kaldu', stockSisaKemarin: 20, stockDcHariIni: 0, penjualan: 6, stockSeharusnya: 5, stockFisik: 5, selisihQty: 0},
      {no: 9, name: 'Bumbu Keju Pedas', stockSisaKemarin: 20, stockDcHariIni: 0, penjualan: 6, stockSeharusnya: 5, stockFisik: null, selisihQty: 0},
    ],
  });
  for (const r of enforced5.rows) {
    assert.deepEqual(
      [r.stockSisaKemarin, r.stockDcHariIni, r.penjualan, r.stockSeharusnya, r.stockFisik, r.selisihQty],
      [20, 0, 6, 14, 14, 0],
    );
  }
});

test('buildDefaultSoRows mewariskan stok Paper Bowl ke 5 baris perkuahan saat perkuahan belum punya stok sendiri', async () => {
  const {buildDefaultSoRows} = await import('../src/constants/stockOpname');
  const baseStock = {bojot: 0, mozza: 0, ayam: 0, beef: 0, kuah: 0, frozen: 0, airMineral: 0};

  // Kasus 1: Paper Bowl = 11, penjualan kuah = 3, perkuahan hanya terisi used=3 otomatis
  const rowsFromBowl = buildDefaultSoRows({
    oldStock: baseStock,
    baseOldStock: baseStock,
    addedNewStock: baseStock,
    sales: {...baseStock, kuah: 3},
    availableStock: baseStock,
    kuahPackaging: {
      paperBowl: {baseOld: 11, addedNew: 0, old: 11, used: 3, available: 8},
      bumbuKaldu: {baseOld: 0, addedNew: 0, old: 0, used: 3, available: 0},
      bumbuKejuPedas: {baseOld: 0, addedNew: 0, old: 0, used: 3, available: 0},
      chiliOil: {baseOld: 0, addedNew: 0, old: 0, used: 3, available: 0},
      pilusCikur: {baseOld: 0, addedNew: 0, old: 0, used: 3, available: 0},
      sendok: {baseOld: 0, addedNew: 0, old: 0, used: 3, available: 0},
    },
  });
  for (const name of ['Bumbu Kaldu', 'Bumbu Keju Pedas', 'Chili Oil', 'Pilus Cikur', 'Sendok']) {
    const row = rowsFromBowl.find((r) => r.name === name);
    assert.ok(row, `Baris hilang: ${name}`);
    assert.deepEqual(
      [row.stockSisaKemarin, row.stockDcHariIni, row.penjualan, row.stockFisik],
      [11, 0, 3, 8],
      `${name} harus mengikuti stok Paper Bowl 11|0|3|8`,
    );
  }

  // Kasus 2: Paper Bowl hanya stok baru 11, penjualan kuah = 2, perkuahan kosong kecuali used=2
  const rowsFromNewBowl = buildDefaultSoRows({
    oldStock: baseStock,
    baseOldStock: baseStock,
    addedNewStock: baseStock,
    sales: {...baseStock, kuah: 2},
    availableStock: baseStock,
    kuahPackaging: {
      paperBowl: {baseOld: 0, addedNew: 11, old: 11, used: 2, available: 9},
      bumbuKaldu: {baseOld: 0, addedNew: 0, old: 0, used: 2, available: 0},
      bumbuKejuPedas: {baseOld: 0, addedNew: 0, old: 0, used: 2, available: 0},
      chiliOil: {baseOld: 0, addedNew: 0, old: 0, used: 2, available: 0},
      pilusCikur: {baseOld: 0, addedNew: 0, old: 0, used: 2, available: 0},
      sendok: {baseOld: 0, addedNew: 0, old: 0, used: 2, available: 0},
    },
  });
  for (const name of ['Bumbu Kaldu', 'Bumbu Keju Pedas', 'Chili Oil', 'Pilus Cikur', 'Sendok']) {
    const row = rowsFromNewBowl.find((r) => r.name === name);
    assert.ok(row);
    assert.deepEqual(
      [row.stockSisaKemarin, row.stockDcHariIni, row.penjualan, row.stockFisik],
      [0, 11, 2, 9],
    );
  }

  // Kasus 3: Perkuahan dengan stok mandiri tetap dipertahankan
  const rowsIndependent = buildDefaultSoRows({
    oldStock: baseStock,
    baseOldStock: baseStock,
    addedNewStock: baseStock,
    sales: {...baseStock, kuah: 3},
    availableStock: baseStock,
    kuahPackaging: {
      paperBowl: {baseOld: 11, addedNew: 0, old: 11, used: 3, available: 8},
      bumbuKaldu: {baseOld: 20, addedNew: 0, old: 20, used: 5, available: 15},
      bumbuKejuPedas: {baseOld: 0, addedNew: 0, old: 0, used: 3, available: 0},
      chiliOil: {baseOld: 0, addedNew: 0, old: 0, used: 3, available: 0},
      pilusCikur: {baseOld: 0, addedNew: 0, old: 0, used: 3, available: 0},
      sendok: {baseOld: 0, addedNew: 0, old: 0, used: 3, available: 0},
    },
  });
  const kaldu = rowsIndependent.find((r) => r.name === 'Bumbu Kaldu');
  const sendok = rowsIndependent.find((r) => r.name === 'Sendok');
  assert.deepEqual(
    [kaldu?.stockSisaKemarin, kaldu?.stockDcHariIni, kaldu?.penjualan, kaldu?.stockFisik],
    [20, 0, 5, 15],
  );
  assert.deepEqual(
    [sendok?.stockSisaKemarin, sendok?.stockDcHariIni, sendok?.penjualan, sendok?.stockFisik],
    [11, 0, 3, 8],
  );

  // Kasus 4: Paper Bowl kosong kecuali used=3, fallback ke stok kategori kuah (11|0|3|8)
  const rowsFromKuahFallback = buildDefaultSoRows({
    oldStock: {...baseStock, kuah: 11},
    baseOldStock: {...baseStock, kuah: 11},
    addedNewStock: baseStock,
    sales: {...baseStock, kuah: 3},
    availableStock: {...baseStock, kuah: 8},
    kuahPackaging: {
      paperBowl: {baseOld: 0, addedNew: 0, old: 0, used: 3, available: 0},
      bumbuKaldu: {baseOld: 0, addedNew: 0, old: 0, used: 3, available: 0},
      bumbuKejuPedas: {baseOld: 0, addedNew: 0, old: 0, used: 3, available: 0},
      chiliOil: {baseOld: 0, addedNew: 0, old: 0, used: 3, available: 0},
      pilusCikur: {baseOld: 0, addedNew: 0, old: 0, used: 3, available: 0},
      sendok: {baseOld: 0, addedNew: 0, old: 0, used: 3, available: 0},
    },
  });
  const chili = rowsFromKuahFallback.find((r) => r.name === 'Chili Oil');
  assert.deepEqual(
    [chili?.stockSisaKemarin, chili?.stockDcHariIni, chili?.penjualan, chili?.stockFisik],
    [11, 0, 3, 8],
  );
});
