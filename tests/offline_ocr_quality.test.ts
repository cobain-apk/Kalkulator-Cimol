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

test('OCR SO offline non-kuah: kalibrasi kolom asimetris, anti-geser border/6001, dan typo nama barang inti', async () => {
  const {
    calibrateSoTableColumns,
    mapRowWordsToColumns,
    parseStockOpnameTableFromOcrText,
  } = await import('../src/utils/stockOpnameOfflineOcr');

  const mkWord = (text: string, x0: number, x1: number, y0: number, y1: number) => ({
    text,
    x0,
    x1,
    y0,
    y1,
    xCenter: (x0 + x1) / 2,
    yCenter: (y0 + y1) / 2,
    width: x1 - x0,
    height: y1 - y0,
    confidence: 92,
  });

  // Koordinat aktual StockOpnameSheet (980px): 30 / 160 / 131 / 131 / 131 / 92 / 131 / 58 / 68 (padding 24px)
  const headerWords = [
    mkWord('PENJUALAN', 505, 578, 120, 140),
    mkWord('SEHARUSNYA', 612, 694, 120, 140),
    mkWord('FISIK', 745, 784, 120, 140),
    mkWord('SELISIH', 834, 884, 120, 140),
    mkWord('AKSI', 905, 939, 120, 140),
  ];

  // Baris Cimol Bojot punya border noise "1" tepat di tepi kiri kolom Sisa Kemarin (x=218)
  const bojotWords = [
    mkWord('1', 35, 44, 180, 200),
    mkWord('Cimol', 60, 100, 180, 200),
    mkWord('Bojot', 104, 142, 180, 200),
    mkWord('1', 216, 222, 180, 200), // noise garis kotak kiri
    mkWord('37', 270, 289, 180, 200),
    mkWord('0', 405, 416, 180, 200),
    mkWord('37', 532, 551, 180, 200),
    mkWord('0', 648, 658, 180, 200),
    mkWord('0', 759, 770, 180, 200),
    mkWord('0', 854, 864, 180, 200),
    mkWord('Hapus', 902, 942, 180, 200),
  ];

  // Baris Air Mineral 600 mL dengan "600mL" terbaca "6001" oleh digit whitelist
  const mineralWords = [
    mkWord('6', 35, 44, 240, 260),
    mkWord('Air', 60, 80, 240, 260),
    mkWord('Mineral', 84, 134, 240, 260),
    mkWord('6001', 180, 212, 240, 260),
    mkWord('5', 274, 284, 240, 260),
    mkWord('0', 405, 416, 240, 260),
    mkWord('2', 536, 547, 240, 260),
    mkWord('3', 648, 658, 240, 260),
    mkWord('3', 759, 770, 240, 260),
    mkWord('0', 854, 864, 240, 260),
    mkWord('Hapus', 902, 942, 240, 260),
  ];

  const rows = [
    {y0: 120, y1: 140, yCenter: 130, words: headerWords, text: headerWords.map((w) => w.text).join(' ')},
    {y0: 180, y1: 200, yCenter: 190, words: bojotWords, text: bojotWords.map((w) => w.text).join(' ')},
    {y0: 240, y1: 260, yCenter: 250, words: mineralWords, text: mineralWords.map((w) => w.text).join(' ')},
  ];
  const cal = calibrateSoTableColumns([...headerWords, ...bojotWords, ...mineralWords], rows, 980);

  // Kolom kiri Sisa Kemarin (center ~279.5) harus akurat meski header KEMARIN & DC hilang
  assert.ok(
    Math.abs(cal.colCenters[0] - 279.5) <= 22,
    `col0 meleset: ${cal.colCenters[0]} (ekspektasi ~279.5)`,
  );

  const bojotCols = mapRowWordsToColumns(rows[1], cal, 142);
  assert.ok(bojotCols);
  assert.deepEqual(
    [
      bojotCols.sisaKemarin,
      bojotCols.dcHariIni,
      bojotCols.penjualan,
      bojotCols.stockSeharusnya,
      bojotCols.stockFisik,
      bojotCols.selisihQty,
    ],
    [37, 0, 37, 0, 0, 0],
  );

  const mineralCols = mapRowWordsToColumns(rows[2], cal, 134);
  assert.ok(mineralCols);
  assert.deepEqual(
    [
      mineralCols.sisaKemarin,
      mineralCols.dcHariIni,
      mineralCols.penjualan,
      mineralCols.stockSeharusnya,
      mineralCols.stockFisik,
      mineralCols.selisihQty,
    ],
    [5, 0, 2, 3, 3, 0],
  );

  const typoRows = parseStockOpnameTableFromOcrText(
    [
      '1 Cimol 8ojot 10 0 4 6 6 0 Hapus',
      '2 Cimol Moz2a 20 5 10 15 15 0 Hapus',
      '3 Cimol Avam 8 0 3 5 5 0 Hapus',
      '4 Cimol 8ef 6 0 2 4 4 0 Hapus',
      '5 Cimol Fr0zen 4 0 1 3 3 0 Hapus',
      '7 Paper 8a9 100 0 20 80 80 0 Hapus',
    ].join('\n'),
  );
  const byName = new Map(typoRows.map((r) => [r.name, r]));
  assert.equal(byName.get('Cimol Bojot')?.stockSisaKemarin, 10);
  assert.equal(byName.get('Cimol Keju (Mozza)')?.stockDcHariIni, 5);
  assert.equal(byName.get('Cimol Ayam')?.penjualan, 3);
  assert.equal(byName.get('Cimol Beef')?.stockFisik, 4);
  assert.equal(byName.get('Cimol Frozen')?.stockSisaKemarin, 4);
  assert.equal(byName.get('Paper Bag')?.stockFisik, 80);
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

test('Audit OCR offline struk nyata (granit 26-0287, diskon 500 26-0286, silau miring 26-0285)', async () => {
  const {
    classifyReceiptPaperMask,
    detectReceiptStripComponents,
    fixThermalFragmentText,
  } = await import('../src/utils/offlineReceiptOcr');
  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');
  const {parseReceiptFromText} = await import('../src/utils/receiptParser');
  const {parseSalesReceiptWithRules} = await import('../src/constants/categories');

  // 1. Latar granit hitam berbintik + 3 strip miring dengan teks tebal di tengah tidak boleh terlubangi
  const W = 360;
  const H = 300;
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const speck = (x * 13 + y * 17) % 19 === 0 ? 70 : 28;
      const i = (y * W + x) * 4;
      rgba[i] = speck;
      rgba[i + 1] = speck;
      rgba[i + 2] = speck + 2;
      rgba[i + 3] = 255;
    }
  }
  const strips: Array<[number, number, number, number]> = [
    [18, 108, 30, 260],
    [122, 214, 24, 270],
    [228, 336, 48, 250],
  ];
  for (const [x0, x1, y0, y1] of strips) {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = (y * W + x) * 4;
        const isDarkInk = y >= 110 && y <= 122 && x >= x0 + 18 && x <= x1 - 18;
        const v = isDarkInk ? 22 : 235;
        rgba[i] = v;
        rgba[i + 1] = v;
        rgba[i + 2] = v;
      }
    }
  }
  const mask = classifyReceiptPaperMask(rgba, W, H);
  assert.ok(mask.paperRatio < 0.72, `Bintik granit harus ditolak (paperRatio=${mask.paperRatio})`);
  const comps = detectReceiptStripComponents(mask.isPaper, W, H);
  assert.equal(comps.length, 3, 'Harus mendeteksi tepat 3 komponen struk terpisah');
  // Pastikan area tinta tebal di tengah Strip 0 tetap owned (tidak berlubang putih)
  const c0 = comps[0];
  const inkLx = 60 - c0.box.x0;
  const inkLy = 116 - c0.box.y0;
  assert.equal(c0.ownerMask[inkLy * c0.cw + inkLx], 1, 'Area tinta tebal dalam struk wajib tetap tertutup ownerMask');

  // 2. Normalisasi typo termal tanpa memalsukan angka
  const fixed = fixThermalFragmentText(
    [
      'Category:Cimo] Bojot',
      'MIX BQO 17.000 1 17.000',
      'T AVM',
      'DISCOUNT BLL (6.000)',
      'GWOSS SALES 814.000',
      'GR BCA 456.000',
      'TIKTOK 60 65.000',
      'HETHOD OF PAYMENT',
      'Tota) Omsst 814.000',
      'Junlah lang 293.000',
      'Selisth Uang -0',
    ].join('\n'),
  );
  assert.ok(fixed.includes('Category:Cimol Bojot'));
  assert.ok(fixed.includes('MIX BOJO 17.000 1 17.000'));
  assert.ok(fixed.includes('T AYAM'));
  assert.ok(fixed.includes('DISCOUNT BILL (6.000)'));
  assert.ok(fixed.includes('GROSS SALES 814.000'));
  assert.ok(fixed.includes('QR BCA 456.000'));
  assert.ok(fixed.includes('TIKTOK GO 65.000'));
  assert.ok(fixed.includes('METHOD OF PAYMENT'));
  assert.ok(fixed.includes('Total Omset 814.000'));
  assert.ok(fixed.includes('Jumlah Uang 293.000'));
  assert.ok(fixed.includes('Selisih Uang -0'));

  // 3. DISCOUNT BILL (500) (26-0286) harus tetap terbaca 500 dengan selisih kas 0
  const raw260286 = [
    'ReportNo : 26-0286',
    '---SUMMARY SALES---',
    'ITEM SALES 423.000',
    'DISCOUNT BILL (500)',
    'GROSS SALES 422.500',
    'OMSET 422.500',
    'CASH 174.000',
    'QR BCA 209.000',
    'TIKTOK GO 39.500',
    'Total 422.500',
    'Total Omset 422.500',
    'Total Qty Item Penjualan 28',
    'Total Settlement Cash 174.000',
    'Selisih Uang -0',
  ].join('\n');
  const norm286 = normalizeOfflineReceiptText(raw260286);
  assert.ok(!norm286.includes('TotalOMSET'), 'Total Omset tidak boleh menyatu menjadi TotalOMSET');
  const parsed286 = parseSalesReceiptWithRules(raw260286, parseReceiptFromText);
  assert.equal(parsed286.detectedPayments.printedDiscount, 500);
  assert.equal(parsed286.detectedPayments.tiktokGoDiscount, 500);
  assert.equal(parsed286.detectedPayments.totalOmset, 422500);
  assert.equal(parsed286.detectedPayments.cashValidationDiff, 0);

  // 4. Ketika ITEM SALES terpotong silau tetapi OMSET cocok dengan total pembayaran (26-0285),
  // jangan menimpa OMSET dengan penjumlahan item parsial
  const raw260285PartialItems = [
    'Category:Cimol Bojot',
    'CIMOL BOJOT PORSI BESAR 12.000 13 156.000',
    'CIMOL BOJOT PORSI KECIL 6.000 8 48.000',
    '---SUMMARY SALES---',
    'OMSET 769.500',
    'CASH 362.000',
    'QR BCA 312.000',
    'TIKTOK GO 95.500',
    'Total 769.500',
    'Total Settlement Cash 362.000',
  ].join('\n');
  const parsed285 = parseSalesReceiptWithRules(raw260285PartialItems, parseReceiptFromText);
  assert.equal(parsed285.detectedPayments.totalOmset, 769500);
  assert.equal(parsed285.detectedPayments.cashValidationDiff, 0);
});

test('Audit OCR offline ronde 2: cegah total kategori jadi item fiktif, jaga Kuah 15k, pulihkan ekor terpotong & prioritaskan harga eksak', async () => {
  const {fixThermalFragmentText} = await import('../src/utils/offlineReceiptOcr');
  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');
  // 1. Baris total kategori "14 275,000" di bawah Category:Cimol Mozza DILARANG menjadi item fiktif "25 x 11.000",
  //    label BESAR yang tumpah pada harga 11.000 wajib tetap KECIL, dan Category:Cimol Kuah (15.000) tidak boleh tertimpa Ayam.
  const raw260285MixKuahMozza = [
    'Shift Report Settlement',
    'ReportNo : 26-0285',
    'Category:Bund] ing',
    'Double Ngeju 30.000 1 30.000',
    'Ngeju Ayam SMALL 20.000 1 20.000',
    'Category:Cimol Kuah',
    'Cimol Ay 15.000 1 15.000',
    'am Kuah Keju',
    'CIMOL MO 15.000 5 75.000',
    'ZARELLA KUAH KEJU',
    'Category:Cimol Mix',
    'MIX AYAM 22.000 1 22.000',
    'SEF',
    'MIX MOZZ 22.000 1 22.000',
    'A AYMAN',
    'MIX BOJO 17.000 1 17.000',
    'T BEEF',
    'Category:Cimol Mozza',
    'CIMOL MO 22.000 11 242.000',
    'ZZA PORSI BESAR',
    '"781 BESAR "9 11.000 3 33.000',
    '"T KECIL',
    '14 275,000',
  ].join('\n');

  const fixed285 = fixThermalFragmentText(raw260285MixKuahMozza);
  const parsed285 = parseSalesReceiptWithRules(
    fixed285,
    (t) => parseReceiptFromText(normalizeOfflineReceiptText(t)),
  );
  const mozzaKecil = parsed285.subItems.filter((it) => it.category === 'mozza' && it.size === 'kecil');
  assert.equal(mozzaKecil.reduce((s, it) => s + it.qty, 0), 3, 'Total kategori "14 275,000" tidak boleh membuat item fiktif 25x11.000 & harga 11.000 harus KECIL');
  assert.equal(
    parsed285.subItems.filter((it) => it.category === 'kuah').reduce((s, it) => s + it.qty, 0),
    6,
    'Category:Cimol Kuah 15.000 (Ayam + Mozza) harus tetap 6',
  );
  assert.ok(
    parsed285.subItems.some((it) => it.category === 'mix' && /AYAM\s+BEEF/i.test(it.name) && it.qty === 1),
    'MIX AYAM + SEF harus dikenali sebagai MIX AYAM BEEF',
  );
  assert.ok(
    parsed285.subItems.some((it) => it.category === 'mix' && /MOZZA\s+AYAM/i.test(it.name) && it.qty === 1),
    'MIX MOZZ + A AYMAN harus dikenali sebagai MIX MOZZA AYAM (bukan BEEF)',
  );
  assert.ok(
    parsed285.subItems.some((it) => it.category === 'bundling' && /Double\s+Ngeju/i.test(it.name)),
    'Category:Bund] ing harus ternormalisasi menjadi Category:Bundling',
  );

  // 2. Pulihkan 26-0286 & 26-0287: tail subtotal rusak ("22.000 2 4.00 ="), CIMOL MO terpotong (22. 711 / 11. 1577A / |77A), dan qty "|"
  const rawTruncated286And287 = [
    'Shift Report Settlement',
    'ReportNo : 26-0286',
    'Category Bundling',
    'hoedu Ay 40.000 0.00am',
    'Total 1 40.000',
    'Category:Cimol Ayam',
    'CIMOL AY 22.000 | 22.000',
    'AM PORSI BESAR',
    'Category:Cimol Mix',
    'MIX BOJO 17.000 1 17.000',
    'T BEEF',
    'MIX MOZZ 22.000 2 4.00 =',
    'A AYAM',
    'Category:Cimol Mozza',
    'CIMOL MO 22.000 7 |',
    '77A PORSI BESAR Mon',
    'CIMOL MO 11.000 4',
    '77A PORSI KECIL #.000',
  ].join('\n');

  const parsed286 = parseSalesReceiptWithRules(
    fixThermalFragmentText(rawTruncated286And287),
    (t) => parseReceiptFromText(normalizeOfflineReceiptText(t)),
  );
  assert.equal(parsed286.subItems.filter((it) => it.category === 'bundling').reduce((s, it) => s + (it.lineTotal ?? 0), 0), 40000);
  assert.equal(parsed286.subItems.filter((it) => it.category === 'ayam').reduce((s, it) => s + it.qty, 0), 1);
  assert.equal(parsed286.subItems.filter((it) => it.category === 'mix').reduce((s, it) => s + it.qty, 0), 3);
  assert.equal(parsed286.subItems.filter((it) => it.category === 'mozza' && it.size === 'besar').reduce((s, it) => s + it.qty, 0), 7);
  assert.equal(parsed286.subItems.filter((it) => it.category === 'mozza' && it.size === 'kecil').reduce((s, it) => s + it.qty, 0), 4);
  assert.equal(parsed286.parsedItemsOmset, 321000);

  // 3. Payment-after-modifier recovery (26-0285): baris pembayaran nyata keluar dari blok modifier
  const rawModThenPay = [
    'Shift Report Settlement',
    'Category:Cimol Bojot',
    'CIMOL BOJOT PORSI BESAR 12.000 1 12.000',
    '---MODIFIER---',
    'Topping Untuk Porsi Kecil',
    '-Tidak Pakai 1',
    '-INT BILL (8.500)',
    '3 SMES 789.500',
    'OMSET 769.500',
    'CASH 362.000',
    'QR BCA 312.000',
    'TIKTOK GO 95.500',
    'Total 769.500',
    'Total Settlement Cash 362.000',
  ].join('\n');
  const parsedModPay = parseSalesReceiptWithRules(
    fixThermalFragmentText(rawModThenPay),
    (t) => parseReceiptFromText(normalizeOfflineReceiptText(t)),
  );
  assert.equal(parsedModPay.detectedPayments.totalOmset, 769500);
  assert.equal(parsedModPay.detectedPayments.totalCash, 362000);
  assert.equal(parsedModPay.detectedPayments.qrBca, 312000);
  assert.equal(parsedModPay.detectedPayments.tiktokGo, 95500);
  assert.equal(parsedModPay.detectedPayments.cashValidationDiff, 0);
});

test('Audit OCR offline ronde 3: dark-mode payment inversion, GoFood Bulan ini, konsensus summary lintas pass, Mix disambiguation & penolakan total kategori >40k', async () => {
  const {getRgbCanvasBrightness, invertRgbCanvasColors} = await import('../src/utils/paymentOfflineOcr');
  const {extractPaymentAmountFromOfflineOcrText} = await import('../src/utils/paymentOcrParser');
  const {
    detectReceiptStripComponents,
    fixThermalFragmentText,
    scoreSummaryOcrPass,
    isSummaryOcrBalanced,
    synthesizeBalancedSummaryFromPasses,
  } = await import('../src/utils/offlineReceiptOcr');
  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');

  // 1. Payment dark-mode canvas brightness & color inversion
  const makeMockCanvas = (fillByte: number) => {
    const data = new Uint8ClampedArray(16 * 16 * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = fillByte;
      data[i + 1] = fillByte;
      data[i + 2] = fillByte;
      data[i + 3] = 255;
    }
    const ctx = {
      getImageData: () => ({data}),
      putImageData: (img: {data: Uint8ClampedArray}) => {
        data.set(img.data);
      },
    };
    return {
      width: 16,
      height: 16,
      data,
      getContext: () => ctx,
    } as unknown as HTMLCanvasElement & {data: Uint8ClampedArray};
  };

  const darkCanvas = makeMockCanvas(24);
  const lightCanvas = makeMockCanvas(240);
  assert.ok(getRgbCanvasBrightness(darkCanvas) < 105);
  assert.ok(getRgbCanvasBrightness(lightCanvas) > 170);
  assert.equal(invertRgbCanvasColors(darkCanvas), true);
  assert.equal(darkCanvas.data[0], 231);

  // GoFood "Bulan ini" tahan noise b/8, l/1, a/@ (nilai kumulatif bulan ini dilewati -> ambil Hari ini Rp 42.000)
  const gofoodParsed = extractPaymentAmountFromOfflineOcrText(
    ['Outlet Bekasi', '8u|@n 1ni', 'Rp 284.500', 'Hari ini Rp 42.000'].join('\n'),
    'gofood',
  );
  assert.equal(gofoodParsed, 42000);

  // 2. Strip segmentation pada kanvas sempit (simulasi Low-RAM) menjaga 3 komponen terpisah
  const gw = 150;
  const gh = 200;
  const paper = new Uint8Array(gw * gh);
  for (const [x0, x1] of [[6, 46], [52, 92], [98, 142]]) {
    for (let y = 16; y < 184; y++) {
      for (let x = x0; x <= x1; x++) {
        paper[y * gw + x] = 1;
      }
    }
  }
  const narrowComps = detectReceiptStripComponents(paper, gw, gh);
  assert.equal(narrowComps.length, 3);

  // 3. Summary balance scoring & multi-pass consensus (QR/TikTok ink-contrast split)
  const passA = fixThermalFragmentText(
    [
      '---SUMMARY SALES---',
      'ITEM SALES 820.000',
      'DISCOUNT BILL (6.000)',
      'GROSS SALES 814.000',
      'OMSET 814.000',
      'CASH 293.000',
      'QR BCA 456.000',
      'TIKTOK GO 85.000',
      'Total 814.000',
      'Total Settlement Cash 293.000',
    ].join('\n'),
  );
  const passB = fixThermalFragmentText(
    [
      '---SUMMARY SALES---',
      'ITEM SALES 820.000',
      'DISCOUNT BILL (6.000)',
      'GROSS SALES 814.000',
      'OMSET 814.000',
      'CASH 293.000',
      'QR BCA 458.000',
      'TIKTOK GO 65.000',
      'Total 814.000',
      'Total Settlement Cash 293.000',
    ].join('\n'),
  );
  assert.equal(isSummaryOcrBalanced(passA), false);
  assert.equal(isSummaryOcrBalanced(passB), false);
  const balancedPass = synthesizeBalancedSummaryFromPasses(passA, [passA, passB]);
  assert.equal(isSummaryOcrBalanced(balancedPass), true);
  assert.ok(scoreSummaryOcrPass(balancedPass, 75) > scoreSummaryOcrPass(passA, 85));

  // 4. 26-0287 Mix tokens (MIX W022, MIX MLZ, 34 gop, 7114 PORSI BESAR, Mix duplicate disambiguation)
  const raw260287MixAndMozza = [
    'Shift Report Settlement',
    'ReportNo : 26-0287',
    'Category:Cimol Mix',
    'MIX AYAM 22.000 1 22.000',
    'BEEF',
    'MIX BOJO 17.000 1 17.000',
    'MIX BOJO- 17.000 2 34 gop',
    'T MOZZA',
    'MIX W022 2.00 2 40 |',
    'MIX MLZ 22.000 3 65000',
    'Total 9 183.000',
    'Category:Cimol Mozza',
    'CIMOL MO 22. 7 7114 PORSI BESAR 154.000',
    'CIMOL MO 11.000 15 165.000',
    'ZZA PORSI KECIL',
    balancedPass,
  ].join('\n');

  const norm287 = normalizeOfflineReceiptText(fixThermalFragmentText(raw260287MixAndMozza));
  const parsed287 = parseSalesReceiptWithRules(norm287, parseReceiptFromText);
  assert.equal(parsed287.mixSales.ayamBeef, 1);
  assert.equal(parsed287.mixSales.bojotAyam, 1);
  assert.equal(parsed287.mixSales.bojotMozza, 2);
  assert.equal(parsed287.mixSales.mozzaAyam, 2);
  assert.equal(parsed287.mixSales.mozzaBeef, 3);
  assert.equal(parsed287.detectedBreakdown.mozza.besar, 7);
  assert.equal(parsed287.detectedBreakdown.mozza.kecil, 15);
  assert.equal(parsed287.detectedPayments.cashValidationDiff, 0);

  // 5. 26-0285 Kuah Ayam vs Keju, SL EF, Touble Ngeju, 4 215,000 rejection, LTEM SALES + GROSS sMgs + Total Qty 5 -> 51
  const raw260285EdgeCases = [
    'Shift Report Settlement',
    'ReportNo : 26-0285',
    'Category:Bundling',
    'Touble Ngeju 30.000 1 30.000',
    'Category:Cimol Kuah',
    'Cimol Ay 15.000 1 15.000',
    'am Kuah Keju',
    'Category:Cimol Mix',
    'MIX AYAM 22.000 1 22.000',
    'SL EF',
    'Category:Cimol Mozza',
    'CIMOL MO 22.000 11 242.000',
    'ZZA PORSI BESAR',
    '1-szzarella PORSI Keeil 1',
    '"9 11.000 3 33,000 !',
    '4 215,000',
    '---SUMMARY SALES---',
    'LTEM SALES 342.000',
    'DISCOUNT BILL (8.500)',
    'GROSS sMgs 333.500',
    'OMSET 333.500',
    'CASH 150.000',
    'QR BCA 120.000',
    'TIKTOK GO 63.500',
    'Total 333.500',
    'Total Omset 327.500',
    'Total Qty Item Penjualan 1',
    'Total Settlement Cash 150.000',
  ].join('\n');

  const norm285Edge = normalizeOfflineReceiptText(fixThermalFragmentText(raw260285EdgeCases));
  assert.ok(!norm285Edge.includes('53.750'), 'Total kategori "4 215,000" tidak boleh menjadi item Rp 53.750');
  const parsed285Edge = parseSalesReceiptWithRules(norm285Edge, parseReceiptFromText);
  assert.equal(parsed285Edge.kuahVariants.ayam, 1);
  assert.ok(parsed285Edge.subItems.some((it) => it.category === 'mix' && /AYAM\s+BEEF/i.test(it.name)));
  assert.ok(parsed285Edge.subItems.some((it) => it.category === 'bundling' && /Double\s+Ngeju/i.test(it.name)));
  assert.equal(parsed285Edge.totalItemSoldReceipt, 17);
  assert.equal(parsed285Edge.detectedPayments.itemSalesAmount, 342000);
  assert.equal(parsed285Edge.detectedPayments.totalOmset, 333500);
  assert.equal(parsed285Edge.detectedPayments.cashValidationDiff, 0);
});

test('Audit Struk Nyata 26-0287: 61 item, 820k/814k, diskon 6k, rekonsiliasi Beef 3 porsi, First Login 2026, 0 selisih kas & 0 warning', async () => {
  const {fixThermalFragmentText, synthesizeBalancedSummaryFromPasses} = await import('../src/utils/offlineReceiptOcr');
  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');
  const {parseReceiptFromText, extractReceiptHeaderMeta} = await import('../src/utils/receiptParser');
  const {parseSalesReceiptWithRules} = await import('../src/constants/categories');

  // Strip 2 summary passes (pass A membaca diskon 8k & tiktok 85k, pass B membaca diskon 6k & tiktok 65k)
  const passA = [
    '---SUMMARY SALES---',
    'ITEM SALES 820.000',
    'DISCOUNT BILL (8.000)',
    'GROSS SALES 814.000',
    'OMSET 814.000',
    'CASH 293.000',
    'QR BCA 456.000',
    'TIKTOK GO 85.000',
    'Total 814.000',
    'Total Settlement Cash 293.000',
  ].join('\n');
  const passB = [
    '---SUMMARY SALES---',
    'ITEM SALES 820.000',
    'DISCOUNT BILL (6.000)',
    'GROSS SALES 814.000',
    'OMSET 814.000',
    'CASH 293.000',
    'QR BCA 456.000',
    'TIKTOK GO 65.000',
    'Total 814.000',
    'Total Settlement Cash 293.000',
  ].join('\n');
  const balancedSummary = synthesizeBalancedSummaryFromPasses(passA, [passA, passB]);

  const raw260287 = [
    'CIMOL BOJOT AA ALUN ALUN BEKASI',
    'OP : Jasir14',
    'Sales Receipt : 32',
    'Total Customer : 32',
    'ReportNo : 26-0287',
    'First Login : 24-12-28 20:11:35',
    'Start : 24-12-26 16:56:21',
    'End : 24-12-26 23:15:25',
    'Category:Cimol Ayam',
    'CIMOL AYAM PORSI BESAR 22.000 2 44.000',
    'Total 2 44.000',
    'Category:Cimol Beef',
    'CIMOL BE 22.000 2 44.000',
    'EF PORSI BESAR',
    'CIMOL BE 11.000 1 11.000',
    'EF PORSI KECIL',
    'Total 7 55.000',
    'Category:Cimol Bojot',
    'CIMOL BOJOT PORSI BESAR 12.000 7 84.000',
    'CIMOL BOJOT PORSI KECIL 6.000 15 90.000',
    'Total 22 174.000',
    'Category:Cimol Kuah',
    'CIMOL MOZARELLA KUAH KEJ 15.000 3 45.000',
    'Total 3 45.000',
    'Category:Cimol Mix',
    'MIX AYAM 22.000 1 22.000',
    'BEEF',
    'MIX BOJO 17.000 1 17.000',
    'T AYAM',
    'MIX BOJO 17.000 2 34.000',
    'T MOZZA',
    'NIX W022 22.000 2 44.000',
    'A AYAM',
    'NIX MLZ 22.000 3 66.000',
    'Total 9 183.000',
    'Category:Cimol Mozza',
    'CIMOL MO 22. 7114 PORST BESAR 154.000',
    'CIMOL MO 11. 1577A PORST KECIL 165.000',
    'Total 22 319.000',
    '---MODIFIER---',
    'Bumbu Porsi Besar 62',
    'Bumbu Porsi Kecil 76',
    'Level Pedas Porsi Besar 27',
    'Level Pedas Porsi Kecil 31',
    'Toping Untuk Porsi Besar 41',
    'Topping Untuk Porsi Kecil 38',
    balancedSummary,
    'Total 814.000',
    'Total Qty Item Penjualan 61',
    'Total Settlement Cash 293.000',
    'Jumlah Uang 293.000',
    'Selisih Uang -0',
  ].join('\n');

  const norm = normalizeOfflineReceiptText(fixThermalFragmentText(raw260287));
  const meta = extractReceiptHeaderMeta(norm);

  assert.equal(meta.reportNo, '26-0287');
  assert.equal(meta.rawIsoDate, '2026-12-24');
  assert.equal(meta.shiftDate, 'Kamis, 24 Des 2026');
  assert.equal(meta.shiftTimeRange, '16:56 - 23:15');

  const parsed = parseSalesReceiptWithRules(norm, parseReceiptFromText);

  // 1. Total Qty & Omset
  assert.equal(parsed.totalItemSoldReceipt, 61);
  assert.equal(parsed.subItems.reduce((s, it) => s + it.qty, 0), 61);
  assert.equal(parsed.parsedItemsOmset, 820000);

  // 2. Breakdown per kategori
  assert.equal(parsed.detectedBreakdown.ayam.besar, 2);
  assert.equal(parsed.detectedBreakdown.beef.besar, 2);
  assert.equal(parsed.detectedBreakdown.beef.kecil, 1);
  assert.equal(parsed.detectedBreakdown.bojot.besar, 7);
  assert.equal(parsed.detectedBreakdown.bojot.kecil, 15);
  assert.equal(parsed.detectedBreakdown.kuah, 3);
  assert.equal(parsed.detectedBreakdown.mozza.besar, 7);
  assert.equal(parsed.detectedBreakdown.mozza.kecil, 15);

  // 3. Mix Breakdown (9 items total)
  assert.equal(parsed.mixSales.ayamBeef, 1);
  assert.equal(parsed.mixSales.bojotAyam, 1);
  assert.equal(parsed.mixSales.bojotMozza, 2);
  assert.equal(parsed.mixSales.mozzaAyam, 2);
  assert.equal(parsed.mixSales.mozzaBeef, 3);

  // 4. Pembayaran & Kas
  assert.equal(parsed.detectedPayments.itemSalesAmount, 820000);
  assert.equal(parsed.detectedPayments.printedDiscount, 6000);
  assert.equal(parsed.detectedPayments.totalOmset, 814000);
  assert.equal(parsed.detectedPayments.totalCash, 293000);
  assert.equal(parsed.detectedPayments.qrBca, 456000);
  assert.equal(parsed.detectedPayments.tiktokGo, 65000);
  assert.equal(parsed.detectedPayments.cashValidationDiff, 0);

  // 5. Zero false deficits & zero issues
  const {detectTruncatedOrMissingOcrItems} = await import('../src/constants/categories');
  const issues = detectTruncatedOrMissingOcrItems(
    norm,
    parsed.subItems,
    parsed.kuahVariants,
    parsed.detectedPayments.itemSalesAmount,
    parsed.parsedItemsOmset,
    parsed.totalItemSoldReceipt,
  );
  const deficitIssues = issues.filter((i) => i.id?.startsWith('cat-deficit-'));
  assert.equal(deficitIssues.length, 0, 'Tidak boleh ada warning false deficit untuk Beef atau kategori lain');
  assert.equal(issues.length, 0, 'Hasil parse harus 100% bersih tanpa warning');
});

test('Regresi output Tesseract nyata 26-0287: Mozza terpecah newline, eportNo terpotong, Jumlah Uang konsensus & skor items', async () => {
  const {
    fixThermalFragmentText,
    synthesizeBalancedSummaryFromPasses,
    scoreSummaryOcrPass,
    extractItemsSummaryTargets,
    scoreItemsStripAgainstTargets,
  } = await import('../src/utils/offlineReceiptOcr');
  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');
  const {parseReceiptFromText, extractReceiptHeaderMeta} = await import('../src/utils/receiptParser');
  const {parseSalesReceiptWithRules, detectTruncatedOrMissingOcrItems} = await import('../src/constants/categories');

  // Actual raw Tesseract output on IMG_20261224_234936_604e6cc0.jpg (strip 0, PSM 6)
  const realRawStrip0 = [
    'CIMOL BOJOT AA ALUN ALUN. 00',
    'J1. Pramika No.59, R00',
    '----Shift Report Settle”',
    'OP : Jasirl4',
    'Sales Receipt : 32',
    'otal Customer : 37          |',
    'eportNo : 26-0287    11:5',
    'First Login : 24-12-28 20:11',
    'Start : 24-12-26 16:56:',
    'End : 24-12-26 93:15:20',
    'Category:Cino] Ayan          |',
    'CML AY 22.000 2 400',
    'AM PORSI BESAR',
    'Total           y 44.000',
    'Category:Cimol Beef       "',
    'CIMOL BE 22.000 2 44.00',
    'EF PORSI BESAR',
    'CIMOL BE 11.000 1! 11.000',
    'EF PORSI KECIL',
    'Total           7 55.000',
    'Category:Cimol Bojot          |',
    'CIMOL BO 12.000 7 84.000',
    'JOT PORSI BESAR',
    'CIMOL BO 6.000 15 90.000',
    'JOT PORSI KECIL',
    'Total           22 174.000',
    'Category:Cimol Kuah',
    'CIMOL MO 15.000 3 45.006',
    'ZARELLA KUAH KEJ',
    'Total           3 45.000',
    'Category:Cimol Mix      oo',
    'MIX AYAM 22.000 1 22.000',
    'BEEF',
    'MIX B00  17.000 1 17.000',
    'MIX BOJO- 17.000 2 34 gop',
    'T MOZZA',
    ' NIX W022  2.00 2 40 |',
    'NIX MLZ  22.000 3 65000',
    'Total FB',
    'Category :Cinol Hozze    oo',
    'CIMOL MO 22.     7',
    '114 PORST BESAR       154.000',
    'CIMOL MO 11.    15',
    '77A PORST KECIL         165.000',
  ].join('\n');

  const summaryPassBad = [
    'ITEM SALES 820.000',
    'DISCOUNT BILL (6.000)',
    'GROSS SALES 814.000',
    'OMSET 814.000',
    'CASH 293.000',
    'QR BCA 456.000',
    'TIKTOK GO 85.000',
    'Total 814.000',
    'Total Omset 814.000',
    'Total Qty Item Penjualan 61',
    'Total Settlement Cash 293.000',
    'Jumlah Uang 233.000',
    'Selisih Uang -0',
  ].join('\n');
  const summaryPassGoodCash = [
    'ITEM SALES 820.000',
    'DISCOUNT BILL (8.000)',
    'GROSS SALES 814.000',
    'OMSET 814.000',
    'CASH 293.000',
    'QR BCA 456.000',
    'TIKTOK GO 65.000',
    'Total 814.000',
    'Total Omset 814.000',
    'Total Qty Item Penjualan 61',
    'Total Settlement Cash 293.000',
    'Jumlah Uang 293.000',
    'Selisih Uang -0',
  ].join('\n');

  assert.ok(
    scoreSummaryOcrPass(summaryPassGoodCash, 70) > scoreSummaryOcrPass(summaryPassBad, 70),
    'Pass dengan Jumlah Uang === Settlement Cash harus mendapat skor lebih tinggi',
  );
  const synthesized = synthesizeBalancedSummaryFromPasses(summaryPassBad, [summaryPassBad, summaryPassGoodCash]);
  assert.ok(synthesized.includes('TIKTOK GO 65.000'));
  assert.ok(synthesized.includes('Jumlah Uang 293.000'));
  assert.ok(!synthesized.includes('233.000'));

  const fixedStrip0 = fixThermalFragmentText(realRawStrip0);
  const norm = normalizeOfflineReceiptText(`${fixedStrip0}\n---SUMMARY SALES---\n${synthesized}`);
  const meta = extractReceiptHeaderMeta(norm);
  assert.equal(meta.reportNo, '26-0287');

  const parsed = parseSalesReceiptWithRules(norm, parseReceiptFromText);
  assert.equal(parsed.totalItemSoldReceipt, 61);
  assert.equal(parsed.subItems.reduce((s, it) => s + it.qty, 0), 61);
  assert.equal(parsed.parsedItemsOmset, 820000);
  assert.equal(parsed.detectedBreakdown.mozza.besar, 7);
  assert.equal(parsed.detectedBreakdown.mozza.kecil, 15);
  assert.equal(parsed.mixSales.ayamBeef, 1);
  assert.equal(parsed.mixSales.bojotAyam, 1);
  assert.equal(parsed.mixSales.bojotMozza, 2);
  assert.equal(parsed.mixSales.mozzaAyam, 2);
  assert.equal(parsed.mixSales.mozzaBeef, 3);
  assert.equal(parsed.detectedPayments.cashValidationDiff, 0);

  const issues = detectTruncatedOrMissingOcrItems(
    norm,
    parsed.subItems,
    parsed.kuahVariants,
    parsed.detectedPayments.itemSalesAmount ?? 0,
    parsed.parsedItemsOmset,
    parsed.totalItemSoldReceipt,
  );
  assert.equal(issues.length, 0);

  // Also verify split "154\n771A PORSI BESAR 000" shape
  const splitFixed = fixThermalFragmentText('CIMOL MO 22.000 7  154\n771A PORSI BESAR           000');
  assert.ok(splitFixed.includes('CIMOL MO 22.000 7 154.000'));

  // Verify items strip target scoring prefers exact summary match over partial pass
  const targets = extractItemsSummaryTargets(synthesized);
  assert.deepEqual(targets, {targetItemSales: 820000, targetTotalQty: 61});
  const goodEv = scoreItemsStripAgainstTargets(
    normalizeOfflineReceiptText(fixedStrip0),
    70,
    targets.targetItemSales,
    targets.targetTotalQty,
  );
  const badEv = scoreItemsStripAgainstTargets(
    'Category:Cimol Ayam\nCIMOL AYAM PORSI BESAR 22.000 2 44.000',
    75,
    targets.targetItemSales,
    targets.targetTotalQty,
  );
  assert.equal(goodEv.matched, true);
  assert.equal(badEv.matched, false);
  assert.ok(goodEv.score > badEv.score);
});

test('Per-category blocking: distorted-strip refinement, un-arch, TSV anchors, split-line merge, dan evaluasi blok kategori', async () => {
  const {
    classifyReceiptPaperMask,
    refineDistortedStripComponent,
    unarchCategoryBlock,
    parseCategoryAnchorsFromTsv,
    mergeSplitPriceAndTotalLines,
    evaluateCategoryBlock,
    fixThermalFragmentText,
    extractItemsSummaryTargets,
  } = await import('../src/utils/offlineReceiptOcr');
  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');
  const {detectTruncatedOrMissingOcrItems} = await import('../src/constants/categories');

  // 1. classifyReceiptPaperMask returns neutralFloor & refineDistortedStripComponent protects uniform strips
  const w = 120;
  const h = 160;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let p = 0, i = 0; p < w * h; p++, i += 4) {
    rgba[i] = 200;
    rgba[i + 1] = 200;
    rgba[i + 2] = 200;
    rgba[i + 3] = 255;
  }
  const maskRes = classifyReceiptPaperMask(rgba, w, h);
  assert.equal(maskRes.neutralFloor.length, w * h);
  assert.equal(maskRes.neutralFloor[0], 1);

  const uniformComp = {
    box: {x0: 10, y0: 0, x1: 69, y1: 119, paperFraction: 1},
    ownerMask: new Uint8Array(60 * 120).fill(1),
    cw: 60,
    ch: 120,
  };
  const uniformRef = refineDistortedStripComponent(
    uniformComp,
    maskRes.isPaper,
    maskRes.neutralFloor,
    w,
    3,
  );
  assert.equal(uniformRef.triggered, false);

  // Distorted strip (wide flare on some rows + narrow shaded rows) MUST trigger refinement
  const distMask = new Uint8Array(100 * 120);
  for (let y = 0; y < 120; y++) {
    const rw = y < 15 ? 95 : y > 100 ? 36 : 60;
    for (let x = 20; x < Math.min(100, 20 + rw); x++) distMask[y * 100 + x] = 1;
  }
  const distRef = refineDistortedStripComponent(
    {box: {x0: 10, y0: 0, x1: 109, y1: 119, paperFraction: 0.6}, ownerMask: distMask, cw: 100, ch: 120},
    maskRes.isPaper,
    maskRes.neutralFloor,
    w,
    3,
  );
  assert.equal(distRef.triggered, true);

  // 2. unarchCategoryBlock detects opposite left/right slope on synthetic ∩-curved text rows
  const uw = 280;
  const uh = 120;
  const uGray = new Uint8Array(uw * uh).fill(255);
  const uBin = new Uint8Array(uw * uh).fill(255);
  const archRad = (4 * Math.PI) / 180;
  const archSlope = Math.tan(archRad);
  for (const baseRow of [26, 52, 78]) {
    for (let x = 16; x < uw - 16; x++) {
      const dx = Math.abs(x - uw / 2);
      const y = Math.round(baseRow + dx * archSlope);
      for (let t = 0; t < 3; t++) {
        if (y + t >= 0 && y + t < uh) {
          uGray[(y + t) * uw + x] = 30;
          uBin[(y + t) * uw + x] = 0;
        }
      }
    }
  }
  const unarched = unarchCategoryBlock(uw, uh, uGray, uBin, 16);
  assert.ok(unarched.leftDeg > 1.5, `leftDeg harus positif pada lengkungan ∩, dapat ${unarched.leftDeg}`);
  assert.ok(unarched.rightDeg < -1.5, `rightDeg harus negatif pada lengkungan ∩, dapat ${unarched.rightDeg}`);

  // 3. parseCategoryAnchorsFromTsv scales y coords and excludes outlet header words
  const sampleTsv = [
    'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
    '5\t1\t1\t1\t1\t1\t20\t100\t80\t24\t90\tAlun-alun',
    '5\t1\t1\t1\t1\t2\t110\t100\t70\t24\t90\tBekasi',
    '5\t1\t1\t1\t2\t1\t20\t890\t160\t36\t88\tCategory:Bundling',
    '5\t1\t1\t1\t3\t1\t20\t1320\t180\t36\t88\tCategory:Cimol',
    '5\t1\t1\t1\t3\t2\t210\t1320\t60\t36\t88\tMix',
  ].join('\n');
  const anchors = parseCategoryAnchorsFromTsv(sampleTsv, 2.0);
  assert.equal(anchors.length, 2);
  assert.equal(anchors[0].y0, 445);
  assert.equal(anchors[1].y0, 660);

  // 4. fixThermalFragmentText & extractItemsSummaryTargets handle real 26-0288 / 26-0287 OCR glitches
  const frag = [
    'Category:Cinol Mix',
    'Exclusiv 35.000 { 35.000',
    'CIMOL BE 11.000 1! 11.000',
    'CIMOL MO 22.000 § 132.000',
    'CIMOL MO 11.000 1s 165.000',
    'Noeju Ayam 20.000 1 20.000',
    'Tota] 2 55.000',
    'Tota] Qty Item Penjualan 59',
  ].join('\n');
  const fixedFrag = fixThermalFragmentText(frag);
  assert.ok(fixedFrag.includes('Category:Cimol Mix'));
  assert.ok(fixedFrag.includes('35.000 1 35.000'));
  assert.ok(fixedFrag.includes('11.000 1 11.000'));
  assert.ok(fixedFrag.includes('22.000 6 132.000'));
  assert.ok(fixedFrag.includes('11.000 15 165.000'));
  assert.ok(fixedFrag.includes('Ngeju Ayam'));
  assert.ok(fixedFrag.includes('Total 2 55.000'));
  assert.equal(extractItemsSummaryTargets('ITEM SALES 773.000\nTota] Qty Item Penjualan 59').targetTotalQty, 59);

  // 5. mergeSplitPriceAndTotalLines covers all 3 curved-receipt split patterns + garbled split qty
  const splitMix = [
    'MIX AYAM 22.000 1',
    '55 22.000',
    'X BOJO 17.000',
    'en 2 34,000',
    'MIX MOZZ 22.000 3',
    '\\ YAN 66.000',
    'MIX MOZZ 22.000',
    'B BEEF 22.000',
    'CIMOL MO 11.000 1s',
    '717A PORSI KECIL 165.000',
  ].join('\n');
  const mergedMix = mergeSplitPriceAndTotalLines(splitMix);
  assert.ok(mergedMix.includes('22.000 1 22.000'));
  assert.ok(mergedMix.includes('17.000 2 34.000'));
  assert.ok(mergedMix.includes('22.000 3 66.000'));
  assert.ok(mergedMix.includes('11.000 15 165.000'));

  // 6. evaluateCategoryBlock reconciles 1 garbled lineTotal + dropped repeated digit in Total qty + missing header
  const mixBlock = [
    'TITRE',
    'MIX AYAM 22.000 1 22.000',
    'MIX BOJO 17.000 1 17.000',
    'MIX BOJO 17.000 2 34.000',
    'MIX MOZZ 22.000 2 44.000',
    'MIX MOZZ 22.000 3 &5.000',
    'Total 9 183.000',
  ].join('\n');
  const mixEval = evaluateCategoryBlock(mixBlock, 75, 'Category:Cimol Mix');
  assert.equal(mixEval.matched, true);
  assert.equal(mixEval.sumQty, 9);
  assert.equal(mixEval.sumAmt, 183000);
  assert.ok(mixEval.cleanedText.startsWith('Category:Cimol Mix'));
  assert.ok(mixEval.cleanedText.includes('22.000 3 66.000'));

  const mozzaDropDigit = [
    'Category:Cimol Mozza',
    'CIMOL MO 22.000 7 154.000',
    'CIMOL MO 11.000 15 165.000',
    'Total 2 319.000',
  ].join('\n');
  const mozzaEval = evaluateCategoryBlock(mozzaDropDigit, 70);
  assert.equal(mozzaEval.matched, true);
  assert.equal(mozzaEval.sumQty, 22);
  assert.ok(mozzaEval.cleanedText.includes('Total 22 319.000'));

  // 7. Exclusive Tiktok 3in1 Pack parses cleanly under bundling (NOT dropped as order type)
  const bundlingRaw = [
    'Category:Bundling',
    'Exclusiv 35.000 1 35.000',
    'e Tiktok 3in1 Pa',
    'Ngeju Ay 20.000 1 20.000',
    'am SMALL',
    'Total 2 55.000',
    '',
    '---SUMMARY SALES---',
    'ITEM SALES 90.000',
    'OMSET 90.000',
    'CASH 90.000',
    'Total Qty Item Penjualan 5',
  ].join('\n');
  const bundlingNorm = normalizeOfflineReceiptText(bundlingRaw);
  const bundlingParsed = parseReceiptFromText(bundlingNorm);
  assert.equal(bundlingParsed.subItems.length, 2);
  assert.equal(bundlingParsed.subItems[0].category, 'bundling');
  assert.equal(bundlingParsed.subItems[0].lineTotal, 35000);
  assert.equal(bundlingParsed.subItems[1].category, 'bundling');
  assert.equal(bundlingParsed.subItems[1].lineTotal, 20000);

  // 8. bundling-missing-modifier advisory MUST NOT suppress real item-sales-diff-neutral warning
  const issues = detectTruncatedOrMissingOcrItems(
    bundlingNorm,
    bundlingParsed.subItems,
    bundlingParsed.kuahVariants,
    90000,
    55000,
    5,
  );
  assert.ok(issues.some((i) => i.id === 'bundling-missing-modifier'));
  assert.ok(issues.some((i) => i.id === 'item-sales-diff-neutral'));

  // 9. Polish checks: header scoring, OP Jasiri4/Jasirl4, Mix KIX VIZ / T MOTTA, divider noise, Full Offline UI copy
  const {scoreHeaderOcrPass} = await import('../src/utils/offlineReceiptOcr');
  assert.ok(
    scoreHeaderOcrPass('CIMOL BOJOT AA ALUN ALUN BEKASI\nOP : Jasiri4\nReportNo : 26-0288\nEnd : 25-12-26 23:00:21', 71) >
      scoreHeaderOcrPass('L IMU | ALUN BEKAS]\n“POrtNo ; 2g-0268', 40),
  );
  const opParsed = parseReceiptFromText('OP : Jasiri4\nReportNo : 26-0288');
  assert.equal(opParsed.operatorName, 'Jasir14');
  assert.equal(opParsed.headerMeta.reportNo, '26-0288');
  assert.equal(parseReceiptFromText('OP : Jasirl4\nReportNo : 26-0287').operatorName, 'Jasir14');

  const mixFixed = fixThermalFragmentText('Category:Cimo] Mix\nMIX BOJO 17.000 2 34.000\nT MOTTA\nKIX VIZ 22.000 3 66.000\nA AYAM');
  assert.ok(mixFixed.includes('Category:Cimol Mix'));
  assert.ok(mixFixed.includes('T MOZZA'));
  assert.ok(mixFixed.includes('MIX MOZZA 22.000 3 66.000'));

  const cleanBund = evaluateCategoryBlock(
    '|   EE\nCategory:Bundling\nNgeju Ayam SMALL 20.000 1 20.000\nTotal 1 20.000\n|   _',
    75,
  );
  assert.ok(!cleanBund.cleanedText.includes('|   EE'));
  assert.ok(!cleanBund.cleanedText.includes('|   _'));

  const panelSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/SalesPhotoOcrPanel.tsx'),
    'utf8',
  );
  assert.ok(panelSrc.includes('Full Offline · diproses langsung di perangkat tanpa internet'));
  assert.ok(panelSrc.includes('Full Offline'));
});

test('Audit Struk Nyata 26-0288 (IMG_20261226_001257): 59 item, 773k/767.7k, diskon 5.3k, 0 selisih kas & 0 warning terpotong', async () => {
  const {evaluateCategoryBlock} = await import('../src/utils/offlineReceiptOcr');
  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');
  const {parseReceiptFromText, extractReceiptHeaderMeta} = await import('../src/utils/receiptParser');
  const {parseSalesReceiptWithRules, detectTruncatedOrMissingOcrItems} = await import('../src/constants/categories');

  // 1. Verify Mix block mathematical recovery of missing MIX MOZZA BEEF
  const rawMix = [
    'Category:Cimol Mix',
    'MIX AYAM 22.000 1 22.000',
    'BEEF',
    'MIX BOJO 17.000 2 34.000',
    'T MOZZA',
    'MIX MOZZ 22.000 3 66.000',
    'A AYAM',
    'M 2.00 122,000',
    'Total 7 144.000',
  ].join('\n');
  const mixEv = evaluateCategoryBlock(rawMix, 70, 'Category:Cimol Mix');
  assert.equal(mixEv.matched, true);
  assert.equal(mixEv.totalQty, 7);
  assert.equal(mixEv.sumQty, 7);
  assert.equal(mixEv.totalAmt, 144000);
  assert.equal(mixEv.sumAmt, 144000);
  assert.ok(mixEv.cleanedText.includes('MIX MOZZA BEEF 22.000 1 22.000'));

  // 2. Verify Bundling block mathematical recovery of missing Exclusive Tiktok 3in1 Pack
  const rawBundling = [
    'Category:Bundling 35.000',
    'belisty so 1 S003',
    'Ngeju Ayam SMALL 20.000 1 20.000',
    'Total 2 55.000',
  ].join('\n');
  const bundEv = evaluateCategoryBlock(rawBundling, 70, 'Category:Bundling');
  assert.equal(bundEv.matched, true);
  assert.equal(bundEv.totalQty, 2);
  assert.equal(bundEv.sumQty, 2);
  assert.equal(bundEv.totalAmt, 55000);
  assert.equal(bundEv.sumAmt, 55000);
  assert.ok(bundEv.cleanedText.includes('Exclusive Tiktok 3in1 Pack 35.000 1 35.000'));

  // 3. Verify Mozza block Total qty typo reconciliation (18 corrected to 16 when amt is 242.000)
  const rawMozza = [
    'Category:Cimol Mozza',
    'CIMOL MO 22.000 6 132.000',
    'ZZA PORSI BESAR',
    'CIMOL MO 11.000 10 110.000',
    'ZZA PORSI KECIL',
    'Total 18 242.000',
  ].join('\n');
  const mozzaEv = evaluateCategoryBlock(rawMozza, 70, 'Category:Cimol Mozza');
  assert.equal(mozzaEv.matched, true);
  assert.equal(mozzaEv.totalQty, 16);
  assert.equal(mozzaEv.sumQty, 16);
  assert.equal(mozzaEv.totalAmt, 242000);
  assert.equal(mozzaEv.sumAmt, 242000);
  assert.ok(mozzaEv.cleanedText.includes('Total 16 242.000'));

  // 4. Full shift 26-0288 end-to-end audit: exactly 59 porsi, 773.000 omset, 0 selisih kas, 0 warning
  const fullReceiptText = [
    'CIMOL BOJOT AA ALUN ALUN BEKASI',
    'Jl. Pramuka No.59, RT.006/RW.00',
    '---Shift Report Settlement---',
    'OP : Jasir14',
    'Sales Receipt : 36',
    'Total Customer : 36',
    'ReportNo : 26-0288',
    'First Login : 25-12-26 16:34:27',
    'Start : 25-12-26 16:34:27',
    'End : 25-12-26 23:00:21',
    bundEv.cleanedText,
    'Category:Cimol Ayam',
    'CIMOL AY 22.000 1 22.000',
    'AM PORSI BESAR',
    'CIMOL AY 11.000 1 11.000',
    'AM PORSI KECIL',
    'Total 2 33.000',
    'Category:Cimol Beef',
    'CIMOL BE 11.000 1 11.000',
    'EF PORSI KECIL',
    'Total 1 11.000',
    'Category:Cimol Bojot',
    'CIMOL BO 12.000 8 96.000',
    'JOT PORSI BESAR',
    'CIMOL BO 6.000 17 102.000',
    'JOT PORSI KECIL',
    'Total 25 198.000',
    'Category:Cimol Kuah',
    'Cimol Ay 15.000 1 15.000',
    'am Kuah Keju',
    'Cimol Be 15.000 1 15.000',
    'ef Kuah Keju',
    'CIMOL MO 15.000 4 60.000',
    'ZARELLA KUAH KEJ',
    'Total 6 90.000',
    mixEv.cleanedText,
    mozzaEv.cleanedText,
    '---MODIFIER---',
    'Bumbu 1 1',
    '-Asin Pedas 1',
    'Bumbu Porsi Besar 35',
    'Bumbu Porsi Kecil 56',
    'Level Pedas 1 1',
    'Level Pedas Porsi Besar 22',
    'Level Pedas Porsi Kecil 29',
    'Ngeju Ayam SMALL Menu 1 1',
    '-Cimol Ayam Porsi Kecil 1',
    'Ngeju Ayam SMALL Menu 2 1',
    '-Cimol Mozzarella Porsi Kecil 1',
    'Toping Untuk Porsi Besar 22',
    'Toping Untuk Porsi Kecil 29',
    '---SUMMARY SALES---',
    'ITEM SALES 773.000',
    'DISCOUNT BILL (5.300)',
    'GROSS SALES 767.700',
    'OMSET 767.700',
    'CASH 369.000',
    'QR BCA 314.000',
    'TIKTOK GO 84.700',
    'Total 767.700',
    'Total Omset 767.700',
    'Total Qty Item Penjualan 59',
    'Total Settlement Cash 369.000',
    'Jumlah Uang 369.000',
    'Selisih Uang -0',
  ].join('\n');

  const norm = normalizeOfflineReceiptText(fullReceiptText);
  const meta = extractReceiptHeaderMeta(norm);
  assert.equal(meta.reportNo, '26-0288');
  assert.equal(meta.operator, 'Jasir14');

  const parsed = parseSalesReceiptWithRules(norm, parseReceiptFromText);
  assert.equal(parsed.totalItemSoldReceipt, 59);
  assert.equal(parsed.subItems.reduce((s, it) => s + it.qty, 0), 59);
  assert.equal(parsed.parsedItemsOmset, 773000);
  assert.equal(parsed.detectedBreakdown.ayam.besar, 1);
  assert.equal(parsed.detectedBreakdown.ayam.kecil, 2); // 1 normal + 1 from Ngeju Ayam Menu 1
  assert.equal(parsed.detectedBreakdown.beef.besar, 0);
  assert.equal(parsed.detectedBreakdown.beef.kecil, 1);
  assert.equal(parsed.detectedBreakdown.bojot.besar, 8);
  assert.equal(parsed.detectedBreakdown.bojot.kecil, 17);
  assert.equal(parsed.detectedBreakdown.mozza.besar, 7); // 6 normal + 1 from Exclusive 3in1 fallback
  assert.equal(parsed.detectedBreakdown.mozza.kecil, 11); // 10 normal + 1 from Ngeju Ayam Menu 2
  assert.equal(parsed.mixSales.ayamBeef, 1);
  assert.equal(parsed.mixSales.bojotMozza, 2);
  assert.equal(parsed.mixSales.mozzaAyam, 3);
  assert.equal(parsed.mixSales.mozzaBeef, 1);
  assert.equal(parsed.detectedPayments.cashValidationDiff, 0);

  const issues = detectTruncatedOrMissingOcrItems(
    norm,
    parsed.subItems,
    parsed.kuahVariants,
    parsed.detectedPayments.itemSalesAmount ?? 0,
    parsed.parsedItemsOmset,
    parsed.totalItemSoldReceipt,
  );
  assert.equal(issues.length, 0, `Issues harus 0, dapat: ${JSON.stringify(issues)}`);
});

test('Offline OCR low-RAM recovery: hasCleanNames, missingTotal, qty 1->7, dropped Total digit, TEM SALES, dan Settlement Cash terverifikasi', async () => {
  const {
    evaluateCategoryBlock,
    extractItemsSummaryTargets,
    isSummaryOcrBalanced,
    synthesizeBalancedSummaryFromPasses,
  } = await import('../src/utils/offlineReceiptOcr');

  // 1. Garbled Mix item name ("T) Xb)") harus ditandai hasCleanNames=false & kena penalti skor
  const garbledMix = evaluateCategoryBlock(
    [
      'Category:Cimol Mix',
      'MIX AYAM NX 22.000 1 22.000',
      'MIX BOJO ah 17.000 2 34.000',
      'T) Xb) 22.000 3 66.000',
      'MIX MOZZ 22.000 1 22.000',
      'Total 7 144.000',
    ].join('\n'),
    67,
    'Category:Cimol Mix',
  );
  assert.equal(garbledMix.matched, true);
  assert.equal(garbledMix.hasCleanNames, false);

  const cleanMix = evaluateCategoryBlock(
    [
      'Category:Cimol Mix',
      'MIX AYAM 22.000 1 22.000',
      'BEEF',
      'MIX BOJO 17.000 2 34.000',
      'T MOZZA',
      'MIX MOZZA 22.000 3 66.000',
      'A AYAM',
      'MIX MOZZ 22.000 1 22.000',
      'A BEEF',
      'Total 7 144.000',
    ].join('\n'),
    65,
    'Category:Cimol Mix',
  );
  assert.equal(cleanMix.matched, true);
  assert.equal(cleanMix.hasCleanNames, true);
  assert.ok(cleanMix.score > garbledMix.score);

  // 2. Cimol Ayam: pulihkan lineTotal hilang pada CIMOL AY 11.000 1 . & bersihkan 1.000 pada baris sebelumnya
  const ayamEv = evaluateCategoryBlock(
    [
      'Category:Cimol Ayam',
      'CIMOL AY 22.000 1 22.000',
      'AM PORSI BESAR 1.000',
      'CIMOL AY 11.000 1 .',
      'AM PORSI KECIL',
      'Total 2 33.000',
    ].join('\n'),
    75,
    'Category:Cimol Ayam',
  );
  assert.equal(ayamEv.matched, true);
  assert.equal(ayamEv.sumQty, 2);
  assert.equal(ayamEv.sumAmt, 33000);
  assert.ok(ayamEv.cleanedText.includes('CIMOL AY 11.000 1 11.000'));
  assert.ok(!ayamEv.cleanedText.includes('AM PORSI BESAR 1.000'));

  // 3. Cimol Mozza 26-0287 low-RAM: 154 000, qty 1->7, missingTotal 11.000 15, strip 65.000, Total 2->22
  const mozzaEv = evaluateCategoryBlock(
    [
      'Category:Cimol Mozza',
      'CIMOL MO   22.000   1   154 000   |',
      '11A PORSI BESAR',
      'CIMOL MO 11.000 15       |',
      '17A PORSI KECIL        65.000   |',
      'Total 2 319,000',
    ].join('\n'),
    74,
    'Category:Cimol Mozza',
  );
  assert.equal(mozzaEv.matched, true);
  assert.equal(mozzaEv.hasCleanNames, true);
  assert.equal(mozzaEv.sumQty, 22);
  assert.equal(mozzaEv.sumAmt, 319000);
  assert.equal(mozzaEv.totalQty, 22);
  assert.ok(mozzaEv.cleanedText.includes('CIMOL MO 22.000 7 154.000'));
  assert.ok(mozzaEv.cleanedText.includes('CIMOL MO 11.000 15 165.000'));
  assert.ok(!/(?<!\d)65\.000\b/.test(mozzaEv.cleanedText));

  // 4. TEM SALES (huruf I terpotong) tetap dikenali sebagai target ITEM SALES
  const targets = extractItemsSummaryTargets('TEM SALES 773.000\nTotal Qty Item Penjualan 59');
  assert.equal(targets.targetItemSales, 773000);
  assert.equal(targets.targetTotalQty, 59);

  // 5. Settlement Cash salah baca 363.000 vs CASH & Jumlah Uang 369.000 (saat Selisih Uang -0) harus diperbaiki
  const badSettlementSummary = [
    'ITEM SALES 773.000',
    'DISCOUNT BILL (5.300)',
    'GROSS SALES 767.700',
    'OMSET 767.700',
    'CASH 369.000',
    'QR BCA 314.000',
    'TIKTOK GO 84.700',
    'Total 767.700',
    'Total Settlement Cash 363.000',
    'Jumlah Uang 369.000',
    'Selisih Uang -0',
  ].join('\n');
  assert.equal(isSummaryOcrBalanced(badSettlementSummary), false);
  const repairedSummary = synthesizeBalancedSummaryFromPasses(badSettlementSummary, [badSettlementSummary]);
  assert.ok(repairedSummary.includes('Total Settlement Cash 369.000'));

  // Jangan pernah menutupi selisih kas nyata (Selisih Uang != 0 dan Jumlah Uang != CASH)
  const realShortageSummary = [
    'ITEM SALES 773.000',
    'DISCOUNT BILL (5.300)',
    'GROSS SALES 767.700',
    'OMSET 767.700',
    'CASH 369.000',
    'QR BCA 314.000',
    'TIKTOK GO 84.700',
    'Total 767.700',
    'Total Settlement Cash 369.000',
    'Jumlah Uang 360.000',
    'Selisih Uang -9.000',
  ].join('\n');
  assert.equal(isSummaryOcrBalanced(realShortageSummary), true);
  const keptShortage = synthesizeBalancedSummaryFromPasses(realShortageSummary, [realShortageSummary]);
  assert.ok(keptShortage.includes('Jumlah Uang 360.000'));
});

test('Offline OCR binarized un-arch & Mix disambiguation: Total T->7, MIX MOZZ MEF->BEEF, Total Qty Ites, dan 4/4 Mix 26-0288', async () => {
  const {evaluateCategoryBlock, fixThermalFragmentText} = await import('../src/utils/offlineReceiptOcr');
  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');
  const {parseSalesReceiptWithRules} = await import('../src/constants/categories');
  const {parseReceiptFromText} = await import('../src/utils/receiptParser');

  // 1. Total T -> 7 glyph & skip short wrap fragment "T 724" when replacing garbled multi-column row
  const midBinMix = evaluateCategoryBlock(
    [
      'Category:Cimol Mix',
      'MIX AYAN 22.000 1 22.000',
      'BEEF',
      'MIX BOJD 17.000 2 34.000',
      'T 724',
      'KXVNZ 2000 3 88.000',
      'A AYA',
      'MIX MOZZ 22.000 1 22.000',
      'A BEEF',
      'Total T 144.000',
    ].join('\n'),
    71,
    'Category:Cimol Mix',
  );
  assert.equal(midBinMix.matched, true);
  assert.equal(midBinMix.totalQty, 7);
  assert.equal(midBinMix.sumAmt, 144000);
  assert.ok(midBinMix.cleanedText.includes('Total 7 144.000'));
  assert.ok(midBinMix.cleanedText.includes('T 724'));
  assert.ok(!midBinMix.cleanedText.includes('KXVNZ'));

  // 2. fixThermalFragmentText: Total Qty Ites -> Total Qty Item, MIX MOZZ MEF -> MIX MOZZA BEEF
  assert.equal(fixThermalFragmentText('Total Qty Ites Penjualan 61'), 'Total Qty Item Penjualan 61');
  assert.equal(fixThermalFragmentText('MIX MOZZ MEF 22.000 1 22.000'), 'MIX MOZZA BEEF 22.000 1 22.000');

  // 3. disambiguateMixCategoryBlock: earlier MIX AYAM re + explicit MIX MOZZA AYAM 3x -> 4/4 Mix lengkap (7/144k)
  const raw288Mix = [
    'Category:Cimol Mix',
    'MIX AYAM re 22.000 1 22.000',
    'MIX BOJO Tio 17.000 2 34.000',
    'NIL 22.',
    'MIX MOZZA AYAM 22.000 3 66.000',
    'MIX MOZZ MEF 22.000 1 22.000',
    'Total 7 144.000',
  ].join('\n');
  const norm = normalizeOfflineReceiptText(fixThermalFragmentText(raw288Mix));
  const parsed = parseSalesReceiptWithRules(norm, parseReceiptFromText);
  assert.equal(parsed.mixSales.ayamBeef, 1);
  assert.equal(parsed.mixSales.bojotMozza, 2);
  assert.equal(parsed.mixSales.mozzaAyam, 3);
  assert.equal(parsed.mixSales.mozzaBeef, 1);
  assert.equal(parsed.parsedItemsOmset, 144000);
});

test('Offline OCR block isolation, Mix/Mozza recovery, Kuah/Modifier fragments, dan Summary false-balance guard', async () => {
  const {evaluateCategoryBlock, fixThermalFragmentText, isSummaryOcrBalanced} = await import(
    '../src/utils/offlineReceiptOcr'
  );
  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');
  const {parseSalesReceiptWithRules, detectTruncatedOrMissingOcrItems} = await import(
    '../src/constants/categories'
  );
  const {parseReceiptFromText} = await import('../src/utils/receiptParser');

  // 1. Leaked previous-category Total above Category:Cimol Mix + MIX MOZZ 22.000 5 #6.000 / A BEEF + Total 8 -> 9
  const leakedAndMix = evaluateCategoryBlock(
    [
      'Total 3 45.000',
      'Category:Cimo] Hix',
      'MIX AYAM 22.000 1 22.000',
      'BEEF',
      'MIX BOJO 17.000 1 17.000',
      'T AYAM',
      'MIX BOJO 17.000 2 34.000',
      'T MOZZA',
      'MIX MOZZA 22.000 2 44.000',
      'AYAM',
      'MIX MOZZ 22.000 5 #6.000',
      'A BEEF',
      'Total 8 183.000',
    ].join('\n'),
    74,
    'Category:Cimol Mix',
  );
  assert.equal(leakedAndMix.matched, true);
  assert.equal(leakedAndMix.totalQty, 9);
  assert.equal(leakedAndMix.sumAmt, 183000);
  assert.ok(!leakedAndMix.cleanedText.includes('Total 3 45.000'));
  const mixNorm = normalizeOfflineReceiptText(leakedAndMix.cleanedText);
  const mixParsed = parseSalesReceiptWithRules(mixNorm, parseReceiptFromText);
  assert.equal(mixParsed.mixSales.ayamBeef, 1);
  assert.equal(mixParsed.mixSales.bojotAyam, 1);
  assert.equal(mixParsed.mixSales.bojotMozza, 2);
  assert.equal(mixParsed.mixSales.mozzaAyam, 2);
  assert.equal(mixParsed.mixSales.mozzaBeef, 3);

  // 2. Total § symbol qty + garbled Mozza 1s71A + dropped-digit Total 2 319.000
  const garbledSymMix = evaluateCategoryBlock(
    [
      'Category:Cimol Nix',
      'MIX AYAM 22.000 1 22.000',
      'BEEF',
      'MIX BOJO 17.000 1 17.000',
      'T AYAM',
      'MIX BOJO 17.000 2 34.000',
      'T MOZZA',
      'MIX MOZZ 22.000 2 44.000',
      'A AYAM',
      'MIX MOZZ 22.000 3 66.000',
      'A BEEF',
      'Total § 183.000',
    ].join('\n'),
    72,
    'Category:Cimol Mix',
  );
  assert.equal(garbledSymMix.matched, true);
  assert.equal(garbledSymMix.totalQty, 9);
  assert.ok(garbledSymMix.cleanedText.includes('Total 9 183.000'));

  const mozzaRecovered = evaluateCategoryBlock(
    [
      'Category:Cimol Mozza',
      'CIMOL MO 22.000 7 154.000',
      'ZZA PORSI BESAR',
      'CIMOL MO 11.000 1s71A PORSI KECIL 185.000',
      'Total 2 319.000',
    ].join('\n'),
    68,
    'Category:Cimol Mozza',
  );
  assert.equal(mozzaRecovered.matched, true);
  assert.equal(mozzaRecovered.totalQty, 22);
  assert.equal(mozzaRecovered.sumAmt, 319000);

  // 3. Post-merge Kuah MO IARELLA + Modifier Nae;/Cimo]/Keci] + Tota! Qty Item Penjualan
  const kuahBlock = evaluateCategoryBlock(
    [
      'Category:Cimol Kuah',
      'CIMOL MO 15.000 4',
      'IARELLA KUAH KEJ 60.000',
      'Total 4 60.000',
    ].join('\n'),
    75,
    'Category:Cimol Kuah',
  );
  assert.equal(kuahBlock.matched, true);
  assert.ok(kuahBlock.cleanedText.includes('MOZARELLA KUAH KEJU'));
  const kuahNorm = normalizeOfflineReceiptText(kuahBlock.cleanedText);
  const kuahParsed = parseSalesReceiptWithRules(kuahNorm, parseReceiptFromText);
  const kuahIssues = detectTruncatedOrMissingOcrItems(kuahNorm, kuahParsed.subItems, kuahParsed.kuahVariants, 60000, kuahParsed.parsedItemsOmset, 4);
  assert.equal(kuahIssues.length, 0);

  assert.equal(fixThermalFragmentText('Tota! Qty Item Penjualan 61'), 'Total Qty Item Penjualan 61');
  const modNorm = normalizeOfflineReceiptText('---MODIFIER---\nNae; Ayam SMALL\n-Cimo] Ayam Porsi Keci] 1');
  assert.ok(modNorm.includes('Ngeju Ayam SMALL'));
  assert.ok(modNorm.includes('Cimol Ayam Porsi Kecil'));

  // 4. Summary balance guard rejects missing ITEM SALES / mismatched settlementCash
  const falseBalancedMissingItemSales = [
    'SUMMARY SALES',
    'GROSS SALES 787.700',
    'OMSET 787.700',
    'CASH 389.000',
    'QR BCA 314.000',
    'TIKTOK GO 84.700',
    'Total 787.700',
    'Total Settlement Cash 369.000',
    'Selisih Uang 0',
  ].join('\n');
  assert.equal(isSummaryOcrBalanced(falseBalancedMissingItemSales), false);
});

test('Regresi struk 26-0289: anchor Category:Cimol Ayam menempel, wrap Mix berbaris kosong, geser diagonal, dan Total terpotong', async () => {
  const {parseCategoryAnchorsFromTsv, normalizeAnchorCategoryLine, evaluateCategoryBlock} = await import('../src/utils/offlineReceiptOcr');
  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');
  const {parseReceiptFromText} = await import('../src/utils/receiptParser');
  const {parseSalesReceiptWithRules} = await import('../src/constants/categories');

  // 1. Glued header+anchor without colon: "End : 26-12-26 23:43:13 CoCotesory Como) yan"
  const tsv = [
    'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
    '5\t1\t1\t1\t1\t1\t10\t400\t40\t20\t90\tEnd',
    '5\t1\t1\t1\t1\t2\t55\t400\t10\t20\t90\t:',
    '5\t1\t1\t1\t1\t3\t70\t400\t80\t20\t90\t26-12-26',
    '5\t1\t1\t1\t1\t4\t160\t400\t80\t20\t90\t23:43:13',
    '5\t1\t1\t1\t1\t5\t250\t400\t100\t20\t50\tCoCotesory',
    '5\t1\t1\t1\t1\t6\t355\t400\t50\t20\t50\tComo)',
    '5\t1\t1\t1\t1\t7\t410\t400\t40\t20\t50\tyan',
    '5\t1\t1\t1\t2\t1\t10\t520\t160\t20\t85\tCategory:Cimol',
    '5\t1\t1\t1\t2\t2\t180\t520\t40\t20\t85\tBeef',
  ].join('\n');
  const anchors = parseCategoryAnchorsFromTsv(tsv, 1.0);
  assert.equal(anchors.length, 2);
  assert.equal(normalizeAnchorCategoryLine(anchors[0].text), 'Category:Cimol Ayam');
  assert.equal(normalizeAnchorCategoryLine(anchors[1].text), 'Category:Cimol Beef');

  // 2. Blank-line-separated 2-line Mix wraps must merge cleanly into 4/4 variants
  const mixRaw = [
    'Category:Cimol Mix',
    'MIX AYAM 22.000 1 22.000',
    '',
    'BEEF',
    '',
    'MIX BOJO 17.000 2 34.000',
    '',
    'T MOZZA',
    'MIX MOZZ 22.000 3 66.000',
    '',
    'A AYAM',
    'MIX MOZZ 22.000 5 110.000',
    'A BEEF',
    'Total 11 232.000',
  ].join('\n');
  const mixParsed = parseSalesReceiptWithRules(normalizeOfflineReceiptText(mixRaw), parseReceiptFromText);
  assert.equal(mixParsed.mixSales.ayamBeef, 1);
  assert.equal(mixParsed.mixSales.bojotMozza, 2);
  assert.equal(mixParsed.mixSales.mozzaAyam, 3);
  assert.equal(mixParsed.mixSales.mozzaBeef, 5);
  assert.equal(mixParsed.parsedItemsOmset, 232000);

  // 3. Diagonal-shifted right-column Ayam block with missing totals
  const ayamShifted = evaluateCategoryBlock(
    [
      'Category:Cimol Ayam 66.000',
      'CIMOL AY 22.000 3',
      'AM PORSI BESAR 11.000',
      'CIMOL AY 11.000 1',
      'AM PORSI KECIL',
      'Total 4 77.000',
    ].join('\n'),
    70,
    'Category:Cimol Ayam',
  );
  assert.equal(ayamShifted.matched, true);
  assert.equal(ayamShifted.sumQty, 4);
  assert.equal(ayamShifted.sumAmt, 77000);

  // 4. Ayam block with garbled Total qty ("¢"), clipped 2-decimal total ("66.00"), and border noise ("1!", "1 II.")
  const ayamGarbledTot = evaluateCategoryBlock(
    [
      'Category:Cimol Ayam',
      'CIMOL AY 22.000 3 66.000',
      'AM PORSI BESAR 11.000',
      'CIMOL AY 11.000 1 II.',
      'AM PORSI KECIL',
      '| Total ¢ 77.000',
    ].join('\n'),
    70,
    'Category:Cimol Ayam',
  );
  assert.equal(ayamGarbledTot.matched, true);
  assert.equal(ayamGarbledTot.totalQty, 4);
  assert.equal(ayamGarbledTot.sumAmt, 77000);

  const ayamClippedDec = evaluateCategoryBlock(
    [
      'Category:Cimol Ayam 0',
      'CIMOL AY 22.000 3 66.00',
      'AM PORSI BESAR 11.000',
      'CIMOL AY 11.000 1!',
      'AM PORSI KECIL',
      'Total 4 77.000',
    ].join('\n'),
    70,
    'Category:Cimol Ayam',
  );
  assert.equal(ayamClippedDec.matched, true);
  assert.equal(ayamClippedDec.sumQty, 4);
  assert.equal(ayamClippedDec.sumAmt, 77000);

  // 5. Clipped trailing Total line with border noise
  const mozzaClippedTot = evaluateCategoryBlock(
    [
      'Category:Cimol Mozza',
      'CIMOL MO 22.000 9 198.000',
      'ZZA PORSI BESAR',
      'CIMOL MO 11.000 26 286.000',
      'TTT YECIL 35 484.000 ST A —————',
    ].join('\n'),
    70,
    'Category:Cimol Mozza',
  );
  assert.equal(mozzaClippedTot.matched, true);
  assert.equal(mozzaClippedTot.totalQty, 35);
  assert.equal(mozzaClippedTot.totalAmt, 484000);
});

test('Offline OCR typo cleanup: bersihkan typo kata struk offline di tampilan & parser tanpa mengarang angka/cabang', async () => {
  const {neatOfflineSalesOcrText, evaluateCategoryBlock} = await import(
    '../src/utils/offlineReceiptOcr'
  );

  const noisyOfflineRaw = [
    'TWPCINGL BOUD UN ALUN BEKASI',
    'Jl. Prams oR RT.006/RH.00',
    'Shit Report Settlesent',
    'OP : Jasirl4 || Sales Receipt : 45',
    'First Login D-',
    'End : 26-12-26 23:43:13 Co',
    'Category:Cimol Ayam',
    'Category Cin] Avan',
    'CTMOL AYAM PORST KECTL 11.000 2 22.000',
    'Category:Cimol Mozza',
    'CIMOL MO 22.000 4 88.000',
    '1ZA PORSI BESAR',
    'CIMOL MO 11.000 6 66.000',
    'TTT YECIL',
    'CIMOL MO 15.000 1 15.000',
    'ZARELLA KUAH KEJ',
    'Total 11 169.000',
    'TT WODIFIER ~~ —',
    'Bumby Porsi Besar 52',
    'Lavel Pedas Porsi Kecil 19',
    'Ayan Bawang 6',
    'Barbeque ~~ —',
    '-Tidak Pakai Bumbu 1',
    'Tm ———— Ba «fit —SUMMARY SALES——— ~ —',
    'eoVoid Bill 0',
    'Void Item 0 |',
    'Gwoss Sales 191.000',
    '1tem Sales 191.000',
    'Total Qty Ites Penjualan 13',
    'Junlah Uang 100.000',
    'Selisth Uang 0',
    'Total Omsst 191.000',
    'ee~=--METHOD OF PAYMENT————-',
    'CASH 100.000',
    'Gr Bca 91.000',
    'T====-JENIS PEMESANAN-————',
    'Tiktok 60 91.000',
  ].join('\n');

  const displayCleaned = neatOfflineSalesOcrText(noisyOfflineRaw);

  // Header & outlet cleanup
  assert.ok(displayCleaned.includes('CIMOL BOJOT AA ALUN ALUN BEKASI'), displayCleaned);
  assert.ok(displayCleaned.includes('Jl. Pramuka RT.006/RW.00'), displayCleaned);
  assert.ok(!displayCleaned.includes('No.59'), 'Tidak boleh mengarang nomor rumah jika tidak ada di struk');
  assert.ok(displayCleaned.includes('Shift Report Settlement'), displayCleaned);
  assert.ok(displayCleaned.includes('OP : Jasir14'), displayCleaned);
  assert.ok(displayCleaned.includes('Sales Receipt : 45'), displayCleaned);
  assert.ok(displayCleaned.includes('First Login : -'), displayCleaned);
  assert.ok(displayCleaned.includes('End : 26-12-26 23:43:13'), displayCleaned);

  // Typo & duplicate category cleanup
  assert.equal(displayCleaned.match(/Category:\s*Cimol Ayam/gi)?.length, 1, displayCleaned);
  assert.ok(!/\b(?:CTMOL|PORST|KECTL|YECIL|AECTL|Cin\]|Avan)\b/i.test(displayCleaned), displayCleaned);
  assert.ok(displayCleaned.includes('CIMOL AYAM PORSI KECIL'), displayCleaned);
  assert.ok(displayCleaned.includes('CIMOL MOZZA PORSI BESAR 22.000 4 88.000'), displayCleaned);
  assert.ok(displayCleaned.includes('CIMOL MOZZA PORSI KECIL 11.000 6 66.000'), displayCleaned);
  assert.ok(displayCleaned.includes('CIMOL KUAH KEJU 15.000 1 15.000'), displayCleaned);

  // Additional Mozza wrap typo variants (117A, “1 KECTL, ET AECTL)
  for (const [tail, expected] of [
    ['117A PORSI BESAR', 'CIMOL MOZZA PORSI BESAR 22.000 1 22.000'],
    ['“1 KECTL', 'CIMOL MOZZA PORSI KECIL 11.000 1 11.000'],
    ['ET AECTL', 'CIMOL MOZZA PORSI KECIL 11.000 1 11.000'],
  ]) {
    const cleanedVariant = neatOfflineSalesOcrText(
      `Category:Cimol Mozza\nCIMOL MO ${expected.includes('BESAR') ? '22.000 1 22.000' : '11.000 1 11.000'}\n${tail}`,
    );
    assert.ok(cleanedVariant.includes(expected), `${tail} -> ${cleanedVariant}`);
  }

  // Modifier & Summary & Payment cleanup
  assert.ok(displayCleaned.includes('---MODIFIER---'), displayCleaned);
  assert.ok(displayCleaned.includes('Bumbu Porsi Besar 52'), displayCleaned);
  assert.ok(displayCleaned.includes('Level Pedas Porsi Kecil 19'), displayCleaned);
  assert.ok(displayCleaned.includes('-Ayam Bawang 6'), displayCleaned);
  assert.ok(!displayCleaned.includes('~~ —'), displayCleaned);
  assert.ok(displayCleaned.includes('-Tidak Pakai Bumbu 1'), displayCleaned);
  assert.ok(displayCleaned.includes('---SUMMARY SALES---'), displayCleaned);
  assert.ok(displayCleaned.includes('Void Bill 0'), displayCleaned);
  assert.ok(displayCleaned.includes('Void Item 0'), displayCleaned);
  assert.ok(displayCleaned.includes('GROSS SALES 191.000'), displayCleaned);
  assert.ok(displayCleaned.includes('ITEM SALES 191.000'), displayCleaned);
  assert.ok(displayCleaned.includes('Total Qty Item Penjualan 13'), displayCleaned);
  assert.ok(displayCleaned.includes('Jumlah Uang 100.000'), displayCleaned);
  assert.ok(displayCleaned.includes('Selisih Uang 0'), displayCleaned);
  assert.ok(displayCleaned.includes('OMSET 191.000'), displayCleaned);
  assert.ok(displayCleaned.includes('---METHOD OF PAYMENT---'), displayCleaned);
  assert.ok(displayCleaned.includes('QR BCA 91.000'), displayCleaned);
  assert.ok(displayCleaned.includes('---JENIS PEMESANAN---'), displayCleaned);
  assert.ok(displayCleaned.includes('TIKTOK GO 91.000'), displayCleaned);

  // Parsing accuracy
  const parsed = parseSalesReceiptWithRules(displayCleaned, parseReceiptFromText);
  assert.match(parsed.outletName ?? '', /Alun-alun Bekasi/i);
  assert.equal(parsed.operatorName, 'Jasir14');
  assert.equal(parsed.parsedItemsOmset, 191000);
  assert.equal(parsed.totalItemSoldReceipt, 13);

  // Colon-less category deduplication in evaluateCategoryBlock
  const dedupBlock = evaluateCategoryBlock(
    [
      'Category:Cimol Ayam',
      'Category Cin] Avan',
      'CIMOL AYAM PORSI KECIL 11.000 2 22.000',
      'Total 2 22.000',
    ].join('\n'),
    70,
    'Category:Cimol Ayam',
  );
  assert.equal(dedupBlock.matched, true);
  assert.equal(dedupBlock.cleanedText.match(/Category:Cimol Ayam/gi)?.length, 1);

  // Branchless guardrail: never fabricate Alun-Alun Bekasi when absent
  const branchless = neatOfflineSalesOcrText(
    'Shit Report Settlesent\nCategory Cin] Avan\nCTMOL AYAM PORST KECTL 11.000 1 11.000',
  );
  assert.ok(!/alun-alun bekasi/i.test(branchless), branchless);
});

test('Audit OCR offline foto layar tablet / modal POS: komponen tetap utuh 1 lembar & bagian modifier terbaca valid', async () => {
  const {detectReceiptStripComponents, detectReceiptStripBoxes} = await import(
    '../src/utils/offlineReceiptOcr'
  );

  // 1. Uji keterbacaan teks foto bagian MODIFIER (scrolled view dari layar tablet modal POS)
  // Tidak memuat angka .000 (mata uang), namun memuat kuantitas modifier & bundling
  const modifierScrolledText = [
    'EE ——2 is clit',
    'lv 2 11 -',
    'Lv 1 5',
    'Ngeju Ayam BIG Menu 1 1',
    '-Cimol Ayam Porsi Besar 1',
    'Ngeju Ayam BIG Menu 2',
    '_Cimol Mozzarella Porsi Besar :',
    'Toping Untuk Porsi Besar 27 a',
    '-Tidak Pakal 2 EF',
    '= -Daun Jeruk 13 3',
    '= -Bawang Putih Goreng 12',
    '-Topping 1 FE',
    '| Jumlah Uang Tunai Rp~ Selisih uang tuna Rp |Konfi',
  ].join('\n');

  const quality = assessSalesOcrTextQuality(modifierScrolledText);
  assert.equal(quality.isReadable, true, 'Bagian modifier layar POS harus terbaca valid');
  assert.equal(quality.hasStructuredItemOrAmount, true);
  assert.ok(quality.score >= 70, `Skor kualitas harus tinggi (aktual: ${quality.score})`);
  assert.ok(
    quality.matchedKeywords.includes('Modifier') ||
      quality.matchedKeywords.includes('Bundling') ||
      quality.matchedKeywords.includes('Ringkasan Penjualan'),
  );

  // 2. Layar tablet / modal dialog POS (lebar 1100, tinggi 1400 pada resolusi 1500x2000):
  // Rasio aspek ch / cw = 1.27 (< 1.45). Detektor DILARANG membelah modal menjadi 2 komponen!
  const dw = 1500;
  const dh = 2000;
  const tabletMask = new Uint8Array(dw * dh);
  for (let y = 300; y < 1700; y++) {
    for (let x = 200; x < 1300; x++) {
      // Ada celah kolom teks di tengah modal
      if (Math.abs(x - 750) < 6 && y > 500 && y < 1500) {
        continue;
      }
      tabletMask[y * dw + x] = 1;
    }
  }

  const comps = detectReceiptStripComponents(tabletMask, dw, dh);
  assert.equal(
    comps.length,
    1,
    `Layar tablet modal harus tetap dipertahankan utuh 1 komponen (aktual: ${comps.length})`,
  );
  assert.ok(comps[0].box.x0 <= 210);
  assert.ok(comps[0].box.x1 >= 1290);

  // 3. detectReceiptStripBoxes juga tidak boleh membelah modal lebar tunggal
  const boxes = detectReceiptStripBoxes(tabletMask, dw, dh);
  assert.equal(boxes.length, 1, `Kotak strip vertikal harus tetap 1 (aktual: ${boxes.length})`);
});

test('Audit menyeluruh OCR offline tablet: dark-mode invert, crop backdrop modal, LCD tint, anti-rotasi landscape, merge komponen terbelah & guard moiré', async () => {
  const {
    classifyReceiptPaperMask,
    detectOrientedReceiptStrips,
    neatOfflineSalesOcrText,
  } = await import('../src/utils/offlineReceiptOcr');
  const {
    prepareCleanSingleFrameGray,
    shouldMergeSingleScreenComponents,
    shouldSkipBinarizationFallback,
  } = await import('../src/utils/PendukungOCRoffline');

  // 1. Dark-mode tablet screenshot: latar gelap (~26) dengan teks putih (~235) harus dibalik otomatis
  const dmW = 200;
  const dmH = 200;
  const darkGray = new Uint8Array(dmW * dmH).fill(26);
  for (let y = 40; y < 160; y += 20) {
    for (let x = 30; x < 170; x++) {
      darkGray[y * dmW + x] = 235;
      darkGray[(y + 1) * dmW + x] = 235;
    }
  }
  const darkPrep = prepareCleanSingleFrameGray(darkGray, dmW, dmH);
  assert.equal(darkPrep.invertedDarkMode, true, 'Screenshot dark-mode wajib dibalik warnanya');
  assert.ok(darkPrep.data[0] >= 220, 'Latar gelap setelah invert wajib menjadi putih');
  assert.ok(darkPrep.data[40 * dmW + 50] <= 40, 'Teks putih setelah invert wajib menjadi gelap');

  // 2. Modal putih di tengah backdrop gelap: wajib di-crop ketat tanpa membalik warna
  const bgW = 300;
  const bgH = 300;
  const modalGray = new Uint8Array(bgW * bgH).fill(35);
  for (let y = 60; y < 240; y++) {
    for (let x = 60; x < 240; x++) {
      modalGray[y * bgW + x] = 242;
    }
  }
  const modalPrep = prepareCleanSingleFrameGray(modalGray, bgW, bgH, {
    x0: 60,
    y0: 60,
    x1: 239,
    y1: 239,
  });
  assert.equal(modalPrep.cropped, true, 'Area modal wajib di-crop dari backdrop gelap');
  assert.equal(modalPrep.invertedDarkMode, false, 'Modal putih tidak boleh salah dibalik');
  assert.ok(modalPrep.w < bgW && modalPrep.h < bgH, 'Dimensi hasil crop harus lebih rapat');
  assert.ok(modalPrep.data[Math.floor(modalPrep.h / 2) * modalPrep.w + Math.floor(modalPrep.w / 2)] >= 230);

  // 3. Layar LCD kebiruan/redup diterima mask kertas sementara meja merah, kayu, & granit gelap tetap ditolak
  const testPixels: Array<[string, number, number, number, number]> = [
    ['LCD dingin redup', 115, 145, 180, 1],
    ['LCD putih hangat', 155, 150, 100, 1],
    ['Meja merah gelap', 120, 18, 18, 0],
    ['Silau merah', 255, 160, 160, 0],
    ['Meja kayu hangat', 140, 100, 60, 0],
    ['Granit gelap', 45, 45, 48, 0],
  ];
  for (const [label, r, g, b, expected] of testPixels) {
    const rgba = new Uint8ClampedArray([r, g, b, 255]);
    const res = classifyReceiptPaperMask(rgba, 1, 1);
    assert.equal(res.isPaper[0], expected, `Mask kertas salah untuk ${label}`);
  }

  // 4. Tablet landscape dengan 2 kartu lebar bertumpuk vertikal TIDAK boleh diputar 90° menyamping
  const landW = 400;
  const landH = 260;
  const landMask = new Uint8Array(landW * landH);
  const landGray = new Uint8Array(landW * landH).fill(30);
  for (let y = 20; y < 120; y++) {
    for (let x = 25; x < 375; x++) {
      landMask[y * landW + x] = 1;
      landGray[y * landW + x] = 240;
    }
  }
  for (let y = 140; y < 240; y++) {
    for (let x = 25; x < 375; x++) {
      landMask[y * landW + x] = 1;
      landGray[y * landW + x] = 240;
    }
  }
  const landRatio = landMask.reduce((s, v) => s + v, 0) / (landW * landH);
  const landOriented = detectOrientedReceiptStrips(landMask, landGray, landW, landH, landRatio);
  assert.equal(landOriented.rotationDeg, 0, 'Tablet landscape tidak boleh diputar 90°/270°');

  // 5. Komponen modal terbelah horizontal wajib digabung; 3 struk termal sejajar wajib tetap terpisah
  assert.equal(
    shouldMergeSingleScreenComponents(
      [
        {x0: 100, y0: 60, x1: 900, y1: 500},
        {x0: 110, y0: 540, x1: 890, y1: 1100},
      ],
      1000,
      1200,
    ),
    true,
  );
  assert.equal(
    shouldMergeSingleScreenComponents(
      [
        {x0: 35, y0: 60, x1: 175, y1: 360},
        {x0: 215, y0: 110, x1: 355, y1: 330},
        {x0: 395, y0: 120, x1: 545, y1: 320},
      ],
      600,
      400,
    ),
    false,
  );

  // 6. shouldSkipBinarizationFallback melindungi hasil tablet terbaca (conf >= 40) & tetap menolak moiré parah
  const readableTabletModal = [
    'Pratinjau Settlement',
    'Shift Report Settlement',
    'Category: Cimol Bojot',
    'CIMOL BOJOT PORSI BESAR 12.000 5 60.000',
    'CIMOL BOJOT PORSI KECIL 6.000 4 24.000',
    'Konfirmasi Settlement',
  ].join('\n');
  assert.equal(shouldSkipBinarizationFallback(readableTabletModal, 44), true);
  assert.equal(
    shouldSkipBinarizationFallback('i B oo Co So oo N\n= ey (- ttl Ne cope\na a RE EYE = EE Ty SE', 28),
    false,
  );

  // 7. Typo header tablet "Pratinjau Settiement" tetap dikenali sebagai modal tablet dan dibersihkan chrome-nya
  const cleanedTypoTablet = neatOfflineSalesOcrText(
    [
      'Pratinjau Settiement',
      'Category: Cimol Mix',
      'MIX BOJOT BEEF 17.000 1 17.000',
      'Jumlah Uang Tuna Rp',
      'Konf1rmasi Settlement',
    ].join('\n'),
  );
  assert.ok(cleanedTypoTablet.includes('MIX BOJOT BEEF 17.000 1 17.000'));
  assert.ok(!/Konfirmasi Settlement/i.test(cleanedTypoTablet));
  assert.ok(!/Jumlah Uang Tunai/i.test(cleanedTypoTablet));
});

test('Optimasi kecepatan & akurasi OCR offline (white border, clean scale, downscale, fast-exit, summary retry guard, MIX tier consistency)', async () => {
  const {downscaleGrayBilinear} = await import('../src/utils/offlineReceiptOcr');
  const {
    computeCleanSingleFrameScale,
    prepareCleanSingleFrameGray,
    shouldSkipBinarizationFallback,
  } = await import('../src/utils/PendukungOCRoffline');
  const {shouldRunFullSummaryRetryLoop} = await import('../src/utils/Mapping');
  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');
  const {classifyMixVariantFromName} = await import('../src/constants/categories');

  // 1. White border padding mencegah karakter tepi terpotong oleh LSTM Tesseract
  const edgeW = 60;
  const edgeH = 40;
  const edgeGray = new Uint8Array(edgeW * edgeH).fill(240);
  edgeGray[0] = 20; // teks menyentuh sudut kiri atas
  const padded = prepareCleanSingleFrameGray(edgeGray, edgeW, edgeH, undefined, {
    whiteBorderPad: 16,
  });
  assert.equal(padded.w, edgeW + 32);
  assert.equal(padded.h, edgeH + 32);
  assert.equal(padded.data[0], 255, 'Sudut margin luar wajib putih murni');
  assert.equal(padded.data[16 * padded.w + 16], 20, 'Konten asli wajib bergeser rapi sebesar whiteBorderPad');

  // 2. Skala optimal pass bersih: besar di-downscale, kecil di-upscale, ideal tetap 1.0
  assert.ok(computeCleanSingleFrameScale(2400, 1800, false) < 0.75, 'Foto 2400px harus diperkecil agar cepat');
  assert.ok(computeCleanSingleFrameScale(2400, 1800, true) <= 0.65, 'HP RAM kecil harus diperkecil <= 1500px');
  assert.equal(computeCleanSingleFrameScale(1200, 1600, false), 1.0, 'Dimensi ideal tidak boleh di-bloat');
  assert.equal(computeCleanSingleFrameScale(700, 900, false), 1.5, 'Crop kecil diperbesar ringan');
  assert.equal(computeCleanSingleFrameScale(480, 640, false), 1.75, 'Crop sangat kecil diperbesar 1.75x');

  // 3. downscaleGrayBilinear mempertahankan area teks gelap tanpa NaN/overflow
  const bigW = 100;
  const bigH = 100;
  const bigGray = new Uint8Array(bigW * bigH).fill(255);
  for (let y = 40; y < 60; y++) {
    for (let x = 20; x < 80; x++) {
      bigGray[y * bigW + x] = 0;
    }
  }
  const small = downscaleGrayBilinear(bigW, bigH, bigGray, 0.5);
  assert.equal(small.w, 50);
  assert.equal(small.h, 50);
  assert.equal(small.data[0], 255);
  assert.equal(small.data[25 * 50 + 25], 0);

  // 4. shouldSkipBinarizationFallback: teks POS Indonesia rapi dengan conf=43 langsung lolos (cepat), moiré tetap ditolak
  const crispIndonesianReceipt = [
    'CIMOL BOJOT AA BEKASI',
    'Category: Cimol Bojot',
    'CIMOL BOJOT PORSI BESAR 12.000 5 60.000',
    'CIMOL BOJOT PORSI KECIL 6.000 4 24.000',
    'Category: Cimol Mozza',
    'CIMOL MOZZA PORSI BESAR 22.000 3 66.000',
    'CIMOL MOZZA PORSI KECIL 11.000 2 22.000',
  ].join('\n');
  assert.equal(shouldSkipBinarizationFallback(crispIndonesianReceipt, 43), true);
  assert.equal(
    shouldSkipBinarizationFallback('i B oo Co So oo N\n= ey (- ttl Ne cope\na a RE EYE = EE Ty SE', 28),
    false,
  );

  // 5. shouldRunFullSummaryRetryLoop: cegah 5x retry full-image pada foto tunggal utuh / modal tablet
  const singleFullDoc = [
    'Shift Report Settlement',
    'Category: Cimol Bojot',
    'CIMOL BOJOT PORSI BESAR 12.000 2 24.000',
    'SUMMARY SALES',
    'ITEM SALES 24.000',
  ].join('\n');
  assert.equal(shouldRunFullSummaryRetryLoop(singleFullDoc, 1), false);
  assert.equal(shouldRunFullSummaryRetryLoop('Pratinjau Settlement\nSUMMARY SALES\nCASH 24.000', 1), false);
  assert.equal(shouldRunFullSummaryRetryLoop('SUMMARY SALES\nITEM SALES 24.000', 3), true);

  // 6. Konsistensi fallback MIX terpotong antara offline normalizer dan classifier categories.ts
  const truncatedMix = normalizeOfflineReceiptText(
    [
      'Category:Cimol Mix',
      'MIX AYAM 17.000 1 17.000',
      'MIX BEEF 17.000 1 17.000',
      'MIX MOZZA 22.000 1 22.000',
      'MIX AYAM 22.000 1 22.000',
      'MIX BEEF 22.000 1 22.000',
    ].join('\n'),
  );
  assert.ok(truncatedMix.includes('MIX BOJOT AYAM 17.000 1 17.000'), truncatedMix);
  assert.ok(truncatedMix.includes('MIX BOJOT BEEF 17.000 1 17.000'), truncatedMix);
  assert.ok(truncatedMix.includes('MIX MOZZA BEEF 22.000 1 22.000'), truncatedMix);
  assert.ok(truncatedMix.includes('MIX AYAM BEEF 22.000 1 22.000'), truncatedMix);

  assert.equal(classifyMixVariantFromName('MIX AYAM', 17000, true), 'bojotAyam');
  assert.equal(classifyMixVariantFromName('MIX BEEF', 17000, true), 'bojotBeef');
  assert.equal(classifyMixVariantFromName('MIX MOZZA', 17000, true), 'bojotMozza');
  assert.equal(classifyMixVariantFromName('MIX MOZZA', 22000, true), 'mozzaBeef');
  assert.equal(classifyMixVariantFromName('MIX MOZZA AYMAN', 22000, true), 'mozzaAyam');
  assert.equal(classifyMixVariantFromName('MIX AYAM', 22000, true), 'ayamBeef');
  assert.equal(classifyMixVariantFromName('MIX BEEF', 22000, true), 'mozzaBeef');
});

test('Pembersihan bezel gelap modal tablet & typo OCR foto nyata (26-0286, 26-0287, 26-0288)', async () => {
  const {whitenDarkOuterBezelEdges, fixTabletAndModifierTypos} = await import(
    '../src/utils/PendukungOCRoffline'
  );
  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');

  // 1. whitenDarkOuterBezelEdges memutihkan frame hitam tepi modal tanpa menghapus teks di tengah
  const w = 100;
  const h = 80;
  const frame = new Uint8Array(w * h).fill(238);
  for (let y = 0; y < h; y++) {
    frame[y * w] = 28;
    frame[y * w + 1] = 35;
    frame[y * w + w - 1] = 30;
    frame[y * w + w - 2] = 40;
  }
  frame[40 * w + 50] = 20; // teks di dalam modal
  const cleanedPixels = whitenDarkOuterBezelEdges(w, h, frame);
  assert.ok(cleanedPixels >= h * 4, 'Bezel gelap kiri & kanan wajib diputihkan');
  assert.equal(frame[40 * w], 255);
  assert.equal(frame[40 * w + w - 1], 255);
  assert.equal(frame[40 * w + 50], 20, 'Piksel teks interior tidak boleh tersentuh');

  // 2. Typo nyata dari output Tesseract pada foto 26-0286/26-0287/26-0288
  const realTyposFixed = fixTabletAndModifierTypos(
    [
      'TEN SALES 820.000',
      'GROSS SAEs 814.000',
      'BR _\\ETHOD OF PAYMENT',
      '-Ayam Bavang 2',
    ].join('\n'),
  );
  assert.ok(realTyposFixed.includes('ITEM SALES 820.000'), realTyposFixed);
  assert.ok(realTyposFixed.includes('GROSS SALES 814.000'), realTyposFixed);
  assert.ok(realTyposFixed.includes('METHOD OF PAYMENT'), realTyposFixed);
  assert.ok(realTyposFixed.includes('-Ayam Bawang 2'), realTyposFixed);

  // 3. Pemulihan qty huruf akibat glare layar tablet: 12.000 D 60.000 -> 12.000 5 60.000
  const qtyRecovered = normalizeOfflineReceiptText(
    'Category:Cimol Bojot\nCIMOL BOJOT PORSI BESAR 12.000 D 60.000\nCIMOL BOJOT PORSI KECIL 6.000 4 24.000',
  );
  assert.ok(qtyRecovered.includes('CIMOL BOJOT PORSI BESAR 12.000 5 60.000'), qtyRecovered);

  // 4. Bug nyata 26-0286 Foto 3: "17-000 Su" tidak boleh menempelkan MIX BOJOT BEEF & MIX MOZZA AYAM menjadi bojotMozza
  const {parseReceiptFromText} = await import('../src/constants/receiptParser');
  const {parseSalesReceiptWithRules} = await import('../src/constants/categories');
  const gluedMixNorm = normalizeOfflineReceiptText(
    [
      'Category:Cimol Mix',
      'MIX BOJOT BEEF 17.000 1 17-000 Su',
      'MIX MOZZA AYAM 22.000 2 44.000',
      'Total 3 61.000',
    ].join('\n'),
  );
  assert.ok(gluedMixNorm.includes('MIX BOJOT BEEF 17.000 1 17.000'), gluedMixNorm);
  assert.ok(gluedMixNorm.includes('MIX MOZZA AYAM 22.000 2 44.000'), gluedMixNorm);
  const gluedMixParsed = parseSalesReceiptWithRules(gluedMixNorm, parseReceiptFromText);
  assert.equal(gluedMixParsed.mixSales.bojotBeef, 1);
  assert.equal(gluedMixParsed.mixSales.mozzaAyam, 2);
  assert.equal(gluedMixParsed.mixSales.bojotMozza, 0);

  // 5. Bug nyata 26-0286 Foto 3: leading "—" + trailing digit bezel " 3" tidak boleh menjatuhkan MIX MOZZA AYAM
  const tabletBezelMix = normalizeOfflineReceiptText(
    [
      'Category:Cimol Mix',
      'MIX BOJOT BEEF 17.000 1 17.000 3',
      '— MIX MOZZA AYAM 22.000 2 44.000 3',
      'EF Total 3 61.000 3',
    ].join('\n'),
  );
  const tabletBezelParsed = parseSalesReceiptWithRules(tabletBezelMix, parseReceiptFromText);
  assert.equal(tabletBezelParsed.mixSales.bojotBeef, 1);
  assert.equal(tabletBezelParsed.mixSales.mozzaAyam, 2);
  assert.equal(tabletBezelParsed.parsedItemsOmset, 61000);

  // 6. Bug nyata 26-0286 Foto 4: bezel kanan "1 4" pada modifier Ngeju Ayam BIG qty=1 tidak boleh menggelembungkan Mozza Besar menjadi 4
  const bezelBundleParsed = parseSalesReceiptWithRules(
    [
      'Category:Bundling',
      'Ngeju Ayam BIG 40.000 1 40.000',
      '---MODIFIER---',
      'Ngeju Ayam BIG Menu 1 1',
      '-Cimol Ayam Porsi Besar 1 4',
      'Ngeju Ayam BIG Menu 2 1',
      '-Cimol Mozzarella Porsi Besar 1 4',
    ].join('\n'),
    parseReceiptFromText,
  );
  assert.equal(bezelBundleParsed.detectedBreakdown.ayam.besar, 1);
  assert.equal(bezelBundleParsed.detectedBreakdown.mozza.besar, 1);
});

test('Audit kecepatan & ketelitian struk termal 26-0287/26-0288: anchor klip, Mix 0JZZ wrap, Total ~~~, ITEM SALES, & upscale adaptif', async () => {
  const {extractCategoryAnchorsFromTsv, computeSafeUpscaleFactor} = await import(
    '../src/utils/PendukungOCRoffline'
  );
  const {
    normalizeAnchorCategoryLine,
    evaluateCategoryBlock,
    fixThermalFragmentText,
    synthesizeBalancedSummaryFromPasses,
  } = await import('../src/utils/offlineReceiptOcr');
  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');
  const {parseReceiptFromText} = await import('../src/constants/receiptParser');
  const {parseSalesReceiptWithRules} = await import('../src/constants/categories');

  // 1. Anchor kategori terklip ("Categor “Bum oo", "imo] Mozza") terdeteksi & alamat Alun-Alun dikecualikan
  const mockTsv = [
    'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
    '5\t1\t1\t1\t1\t1\t10\t20\t200\t24\t80\tCIMOL',
    '5\t1\t1\t1\t1\t2\t220\t20\t200\t24\t80\tBOJOT',
    '5\t1\t1\t1\t1\t3\t430\t20\t100\t24\t80\tALUN',
    '5\t1\t1\t1\t1\t4\t540\t20\t100\t24\t80\tALUN',
    '5\t1\t1\t2\t1\t1\t10\t220\t110\t24\t82\tCategor',
    '5\t1\t1\t2\t1\t2\t130\t220\t90\t24\t75\t“Bum',
    '5\t1\t1\t2\t1\t3\t230\t220\t40\t24\t70\too',
    '5\t1\t1\t3\t1\t1\t10\t920\t70\t24\t78\timo]',
    '5\t1\t1\t3\t1\t2\t90\t920\t90\t24\t85\tMozza',
  ].join('\n');
  const anchors = extractCategoryAnchorsFromTsv(mockTsv, 1);
  assert.equal(anchors.length, 2);
  assert.equal(normalizeAnchorCategoryLine(anchors[0].text), 'Category:Bundling');
  assert.equal(normalizeAnchorCategoryLine(anchors[1].text), 'Category:Cimol Mozza');

  // 2. Noise perforasi pada Total ("Total ~~~ 7 144.000") & baris rusak di bawah Total ("[EEE Co") dibersihkan
  const blockEval = evaluateCategoryBlock(
    [
      'Category:Cimol Mix',
      'MIX BOJOT MOZZA 17.000 2 34.000',
      'MIX MOZZA AYAM 22.000 3 66.000',
      'MIX MOZZA BEEF 24.000 1 24.000',
      'MIX AYAM BEEF 20.000 1 20.000',
      'Total ~~~ 7 144.000',
      '[EEE Co',
      'CT mia a',
    ].join('\n'),
    88,
  );
  assert.equal(blockEval.hasTot, true);
  assert.equal(blockEval.matched, true);
  assert.equal(blockEval.totalQty, 7);
  assert.equal(blockEval.totalAmt, 144000);
  assert.ok(blockEval.cleanedText.includes('Total 7 144.000'), blockEval.cleanedText);
  assert.ok(!blockEval.cleanedText.includes('[EEE Co'), blockEval.cleanedText);

  // 3. Wrap Mix 26-0288: MIX 0JZZ / A AYAM -> MIX MOZZA AYAM & MIX BOJO / T MCITA -> MIX BOJOT MOZZA
  const mixRawFixed = fixThermalFragmentText(
    [
      'Category:Cimol Mix',
      'MIX BOJO 17.000 2 34.000',
      'T MCITA',
      'MIX 0JZZ 22.000 3 66.000',
      'A AYAM',
      'MIX MOZZA BEEF 24.000 1 24.000',
      'MIX AYAM BEEF 20.000 1 20.000',
      'Total 7 144.000',
    ].join('\n'),
  );
  const mixNormalized = normalizeOfflineReceiptText(mixRawFixed);
  const mixParsed = parseSalesReceiptWithRules(mixNormalized, parseReceiptFromText);
  assert.equal(mixParsed.mixSales.bojotMozza, 2);
  assert.equal(mixParsed.mixSales.mozzaAyam, 3);
  assert.equal(mixParsed.mixSales.mozzaBeef, 1);
  assert.equal(mixParsed.mixSales.ayamBeef, 1);
  assert.equal(mixParsed.parsedItemsOmset, 144000);

  // 4. Summary synthesis mengambil ITEM SALES & memperbaiki CASH salah baca dari pass lain saat pass terbaik tidak seimbang
  const passA = [
    'SUMMARY SALES',
    'DISCOUNT BILL (5.300)',
    'GROSS SALES 767.700',
    'METHOD OF PAYMENT',
    'CASH 389.000',
    'QR BCA 314.000',
    'TIKTOK GO 84.700',
    'Total Settlement Cash 389.000',
    'Jumlah Uang 369.000',
    'Selisih Uang 0',
  ].join('\n');
  const passB = [
    'SUMMARY SALES',
    'ITEM SALES 773.000',
    'CASH 369.000',
    'QR BCA 314.000',
    'TIKTOK GO 84.700',
  ].join('\n');
  const synth = synthesizeBalancedSummaryFromPasses(passA, [passA, passB]);
  assert.ok(synth.includes('ITEM SALES 773.000'), synth);
  assert.ok(synth.includes('CASH 369.000'), synth);
  const fixedSum = fixThermalFragmentText('TEN SALES 773.000\nGROSS SAEs 767.700\nSelisih Uang ®');
  assert.ok(fixedSum.includes('ITEM SALES 773.000'), fixedSum);
  assert.ok(fixedSum.includes('GROSS SALES 767.700'), fixedSum);
  assert.ok(fixedSum.includes('Selisih Uang 0'), fixedSum);

  // 5. Safe upscale adaptif: strip items lebar -> 1.0x, modifier tinggi -> 1.5x, summary pendek -> 2.0x
  assert.equal(computeSafeUpscaleFactor(540, 2100, false, true), 1.0);
  assert.equal(computeSafeUpscaleFactor(544, 1981, false, false), 1.5);
  assert.equal(computeSafeUpscaleFactor(569, 1091, false, false), 2.0);
});

test('explicit Ngeju Ayam/Beef bundling enforces deterministic breakdown and paper bag impacts even with garbled/missing modifier', async () => {
  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');
  const {parseReceiptFromText} = await import('../src/constants/receiptParser');
  const {parseSalesReceiptWithRules, calcPaperBagFromSales} = await import('../src/constants/categories');

  const rawSmall = [
    'Category:Bundling',
    'Ngeju Ayam SMALL 23.000 1 23.000',
    'MODIFIER',
    '-Cimol Ayam Porsi Kei] 1',
    '-Cimol Mozza Porsi Kecil 1',
    'Total 1 23.000',
  ].join('\n');
  const normSmall = normalizeOfflineReceiptText(rawSmall);
  assert.ok(normSmall.includes('Porsi Kecil'), normSmall);
  const parsedSmall = parseSalesReceiptWithRules(normSmall, parseReceiptFromText);
  assert.equal(parsedSmall.detectedBreakdown.ayam.kecil, 1);
  assert.equal(parsedSmall.detectedBreakdown.ayam.besar, 0);
  assert.equal(parsedSmall.detectedBreakdown.mozza.kecil, 1);
  assert.equal(parsedSmall.detectedBreakdown.mozza.besar, 0);
  assert.equal(calcPaperBagFromSales(parsedSmall.detectedBreakdown, parsedSmall.mixSales), 2);
  const ngejuSmallLine = parsedSmall.itemImpacts.find(item => item.name.includes('Ngeju Ayam SMALL'));
  assert.ok(ngejuSmallLine, 'Expected Ngeju Ayam SMALL in itemImpacts');
  assert.equal(ngejuSmallLine.impactsText, '+1 Ayam, +1 Mozza, +2 Bag');

  const rawBigTablet = [
    'Category:Bundling',
    'Ngeju Ayam BIG 37.000 1 37.000',
    'Ngeju Ayam BIG Menu 1 1 3A',
    '-Cimol Ayam Porsi Besar 1 4F',
    '-Cimol Mozza Porsi Besar 1 1 Ea',
    'Total 1 37.000',
  ].join('\n');
  const normBig = normalizeOfflineReceiptText(rawBigTablet);
  assert.ok(!normBig.includes('1 4F'), normBig);
  assert.ok(!normBig.includes('1 3A'), normBig);
  const parsedBig = parseSalesReceiptWithRules(normBig, parseReceiptFromText);
  assert.equal(parsedBig.detectedBreakdown.ayam.besar, 1);
  assert.equal(parsedBig.detectedBreakdown.mozza.besar, 1);
  assert.equal(calcPaperBagFromSales(parsedBig.detectedBreakdown, parsedBig.mixSales), 2);
  const ngejuBigLine = parsedBig.itemImpacts.find(item => item.name.includes('Ngeju Ayam BIG'));
  assert.ok(ngejuBigLine, 'Expected Ngeju Ayam BIG in itemImpacts');
  assert.equal(ngejuBigLine.impactsText, '+2 Ayam, +2 Mozza, +2 Bag');

  const rawNoModifier = [
    'Category:Bundling',
    'Ngeju Ayam SMALL 23.000 2 46.000',
    'Ngeju Beef BIG 43.000 1 43.000',
    'Total 3 89.000',
  ].join('\n');
  const parsedNoMod = parseSalesReceiptWithRules(normalizeOfflineReceiptText(rawNoModifier), parseReceiptFromText);
  assert.equal(parsedNoMod.detectedBreakdown.ayam.kecil, 2);
  assert.equal(parsedNoMod.detectedBreakdown.beef.besar, 1);
  assert.equal(parsedNoMod.detectedBreakdown.mozza.kecil, 2);
  assert.equal(parsedNoMod.detectedBreakdown.mozza.besar, 1);
  assert.equal(calcPaperBagFromSales(parsedNoMod.detectedBreakdown, parsedNoMod.mixSales), 6);
});

test('offline recovery handles 26-0288 Mix, 26-0287 Mozza/Tiktok, and 26-0286 @R BCA edge cases', async () => {
  const {
    normalizeAnchorCategoryLine,
    evaluateCategoryBlock,
    fixThermalFragmentText,
    synthesizeBalancedSummaryFromPasses,
  } = await import('../src/utils/offlineReceiptOcr');
  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');
  const {parseReceiptFromText} = await import('../src/constants/receiptParser');
  const {parseSalesReceiptWithRules} = await import('../src/constants/categories');

  // Category:Cino] ix -> Category:Cimol Mix & garbled MIX MOZZA AYAM + ota\nCT 144.000
  assert.equal(normalizeAnchorCategoryLine('Category:Cino] ix'), 'Category:Cimol Mix');
  const mix288Eval = evaluateCategoryBlock(
    [
      'Category:Cino] ix',
      'MIX BOJOT MOZZA 17.000 2 34.000',
      ', 1 2.',
      'i 000 3 66.000',
      'MIX MOZZA BEEF 24.000 1 24.000',
      'MIX AYAM BEEF 20.000 1 20.000',
      'ota',
      'CT 144.000',
    ].join('\n'),
    78,
  );
  assert.equal(mix288Eval.hasTot, true);
  assert.equal(mix288Eval.totalQty, 7);
  assert.equal(mix288Eval.totalAmt, 144000);
  const mix288Norm = normalizeOfflineReceiptText(fixThermalFragmentText(mix288Eval.cleanedText));
  const mix288Parsed = parseSalesReceiptWithRules(mix288Norm, parseReceiptFromText);
  assert.equal(mix288Parsed.mixSales.bojotMozza, 2);
  assert.equal(mix288Parsed.mixSales.mozzaAyam, 3);
  assert.equal(mix288Parsed.mixSales.mozzaBeef, 1);
  assert.equal(mix288Parsed.mixSales.ayamBeef, 1);
  assert.equal(mix288Parsed.parsedItemsOmset, 144000);

  // Also cover oO 22.000 3 66.000 placeholder disambiguation
  const ooNorm = normalizeOfflineReceiptText(
    [
      'Category:Cimol Mix',
      'MIX BOJOT MOZZA 17.000 2 34.000',
      'oO 22.000 3 66.000',
      'MIX MOZZA BEEF 24.000 1 24.000',
      'MIX AYAM BEEF 20.000 1 20.000',
      'Total 7 144.000',
    ].join('\n'),
  );
  const ooParsed = parseSalesReceiptWithRules(ooNorm, parseReceiptFromText);
  assert.equal(ooParsed.mixSales.mozzaAyam, 3);

  // 26-0287 Cimol Mozza truncated total 154.00, wrapped IZA PORSI KECIL 0, and 313.000 -> 319.000
  const mozza287Eval = evaluateCategoryBlock(
    [
      'Category:Cimol Mozza',
      'CIMOL MOZZA PORSI BESAR 22.000 7 154.00',
      'CIMOL MO 11.000 15',
      'IZA PORSI KECIL 0',
      'Total 22 313.000',
    ].join('\n'),
    76,
  );
  assert.equal(mozza287Eval.matched, true);
  assert.equal(mozza287Eval.totalQty, 22);
  assert.equal(mozza287Eval.totalAmt, 319000);
  const mozza287Parsed = parseSalesReceiptWithRules(
    normalizeOfflineReceiptText(mozza287Eval.cleanedText),
    parseReceiptFromText,
  );
  assert.equal(mozza287Parsed.detectedBreakdown.mozza.besar, 7);
  assert.equal(mozza287Parsed.detectedBreakdown.mozza.kecil, 15);
  assert.equal(mozza287Parsed.parsedItemsOmset, 319000);

  // 26-0288 Selisih Lang Co -0 + Total Settlement Cash 389.000 -> 369.000
  const footer288Norm = normalizeOfflineReceiptText(
    [
      'SUMMARY SALES',
      'ITEM SALES 773.000',
      'DISCOUNT BILL (5.300)',
      'GROSS SALES 767.700',
      'METHOD OF PAYMENT',
      'CASH 369.000',
      'QR BCA 314.000',
      'TIKTOK GO 84.700',
      'Cash In 0',
      'Cash Out 0',
      'Total Settlement Cash 389.000',
      'Jumlah Uang 369.000',
      'Selisih Lang Co -0',
    ].join('\n'),
  );
  assert.ok(footer288Norm.includes('Total Settlement Cash 369.000'), footer288Norm);
  const footer288Parsed = parseSalesReceiptWithRules(footer288Norm, parseReceiptFromText);
  assert.equal(footer288Parsed.detectedPayments.cashValidationDiff, 0);

  // 26-0286 @R BCA 209.000
  const qr286Norm = normalizeOfflineReceiptText(
    [
      'SUMMARY SALES',
      'OMSET 435.000',
      'METHOD OF PAYMENT',
      'CASH 226.000',
      '@R BCA 209.000',
      'Total Settlement Cash 226.000',
    ].join('\n'),
  );
  const qr286Parsed = parseSalesReceiptWithRules(qr286Norm, parseReceiptFromText);
  assert.equal(qr286Parsed.detectedPayments.qrBca, 209000);
  assert.equal(qr286Parsed.detectedPayments.cashValidationDiff, 0);

  // 26-0287 TIKTOK GO 85.000 -> 65.000 when OMSET 814.000 = 293.000 + 456.000 + 65.000
  const sum287Pass = [
    'SUMMARY SALES',
    'OMSET 814.000',
    'METHOD OF PAYMENT',
    'CASH 293.000',
    'QR BCA 456.000',
    'TIKTOK GO 85.000',
    'Total Settlement Cash 293.000',
  ].join('\n');
  const sum287Synth = synthesizeBalancedSummaryFromPasses(sum287Pass, [sum287Pass]);
  const sum287Parsed = parseSalesReceiptWithRules(normalizeOfflineReceiptText(sum287Synth), parseReceiptFromText);
  assert.equal(sum287Parsed.detectedPayments.tiktokGo, 65000);
  assert.equal(sum287Parsed.detectedPayments.cashValidationDiff, 0);
});

test('offline recovery handles 26-0291 Category .cimui pes, Cimol Ayam kecil 4 = 44.000, and ITN SALES summary balance', async () => {
  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');
  const {parseReceiptFromText} = await import('../src/constants/receiptParser');
  const {parseSalesReceiptWithRules} = await import('../src/constants/categories');

  const receipt291Text = [
    'ReportNo : 26-029!',
    'OP : Jasir14',
    'Start: 28-12-26',
    'Sales Receipt: 22',
    'Category:Bundling',
    'Ngeju Ayam SMALL 20.000 1 20.000',
    'Category:Cimol Ayam',
    'CIMOL AY 17.000 4 44.000',
    'Category .cimui pes',
    'CIMOL BEEF PORSI BESAR 22.000 1 22.000',
    'CIMOL BEEF PORSI KECIL 11.000 1 11.000',
    'Category:Cimol Bojot',
    'CIMOL BOJOT PORSI BESAR 12.000 4 48.000',
    'CIMOL BOJOT PORSI KECIL 6.000 11 66.000',
    'Category:Cimol Mix',
    'MIX AYAM BEEF 22.000 1 22.000',
    'MIX BOJOT AYAM 17.000 2 34.000',
    'MIX BOJOT MOZZA 17.000 2 34.000',
    'Category:Cimol Mozza',
    'CIMOL MOZZA PORSI BESAR 22.000 4 88.0',
    'CIMOL MOZZA PORSI KECIL 11.000 5 55.000',
    'SUMMARY SALES',
    'ITN SALES 444.000',
    'DISCOUNT BILL (3.900)',
    'GROSS SALES 440.100',
    'OMSET 440.100',
    'METHOD OF PAYMENT',
    'CASH 143.000',
    'QR BCA 247.000',
    'TIKTOK GO 50.100',
    'TotalSettlement Cash 143.000',
    'Jumlah Uang 143.000',
    'Selisih Uang 0',
  ].join('\n');
  const norm291 = normalizeOfflineReceiptText(receipt291Text);
  assert.match(norm291, /ReportNo\s*:\s*26-0291\b/i);
  assert.match(norm291, /Category:Cimol Beef/i);
  assert.match(norm291, /11\.000\s+4\s+44\.000/);
  assert.match(norm291, /MIX BOJOT AYAM\s+17\.000\s+2\s+34\.000/i);
  assert.match(norm291, /88\.000/);
  const parsed291 = parseSalesReceiptWithRules(norm291, parseReceiptFromText);
  const totalSold291 = parsed291.itemImpacts.reduce((acc, it) => acc + it.qty, 0);
  const ngejuImpact = parsed291.itemImpacts.find((it) => /ngeju\s+ayam\s+small/i.test(it.name));
  const cimolAyamImpact = parsed291.itemImpacts.find((it) => /cimol\s+ay/i.test(it.name));
  assert.equal(parsed291.headerMeta.reportNo, '26-0291');
  assert.equal(totalSold291, 36);
  assert.equal(parsed291.parsedItemsOmset, 444000);
  assert.equal(ngejuImpact?.impactsText, '+1 Ayam, +1 Mozza, +2 Bag');
  assert.equal(cimolAyamImpact?.qty, 4);
  assert.equal(cimolAyamImpact?.price, 11000);
  assert.equal(cimolAyamImpact?.lineTotal, 44000);
  assert.equal(parsed291.detectedBreakdown.ayam.kecil, 5);
  assert.equal(parsed291.detectedBreakdown.beef.besar, 1);
  assert.equal(parsed291.detectedBreakdown.beef.kecil, 1);
  assert.equal(parsed291.detectedBreakdown.bojot.besar, 4);
  assert.equal(parsed291.detectedBreakdown.bojot.kecil, 11);
  assert.equal(parsed291.detectedBreakdown.mozza.besar, 4);
  assert.equal(parsed291.detectedBreakdown.mozza.kecil, 6);
  assert.equal(parsed291.mixSales.ayamBeef, 1);
  assert.equal(parsed291.mixSales.bojotAyam, 2);
  assert.equal(parsed291.mixSales.bojotMozza, 2);
  assert.equal(parsed291.detectedPayments.cashValidationDiff, 0);
});

test('PendukungOCRoffline: categoryStopController, mozzaFragmentReconstructor, dan stripTextArtifactCleaner bekerja presisi & hemat call', async () => {
  const {
    cleanAssembledStripText,
    cleanParsedMenuDisplayNoise,
    decideCategoryEarlyStop,
    extractRupiahAmountsFromSlice,
    hasCompleteMixFlavorPairs,
    reconstructMozzaAndTotalFragments,
    resolveCategoryCandidateLimit,
  } = await import('../src/utils/PendukungOCRoffline');
  const {mergeWrappedOcrMenuLines} = await import('../src/constants/categories');

  // 1) categoryStopController: Pass-1 rupiah cross-confirmation stops single-item faded categories at call #0
  const pass1AyamAmounts = extractRupiahAmountsFromSlice('Category:Cimol Ayam\n44.000');
  assert.equal(pass1AyamAmounts.has(44000), true);
  assert.deepEqual(
    decideCategoryEarlyStop({
      evalSnap: {
        matched: false,
        hasTot: false,
        lineCount: 1,
        sumQty: 4,
        sumAmt: 44000,
        hasCleanNames: true,
        hasCompleteMixPairs: true,
      },
      candidateIndex: 0,
      prevCandidateKey: '',
      pass1Amounts: pass1AyamAmounts,
      isMixCategory: false,
    }),
    {shouldStop: true, reason: 'pass1_amount_confirmed'},
  );
  // Mix with missing Total must NOT stop solely on pass1_amount_confirmed
  assert.deepEqual(
    decideCategoryEarlyStop({
      evalSnap: {
        matched: false,
        hasTot: false,
        lineCount: 1,
        sumQty: 2,
        sumAmt: 34000,
        hasCleanNames: true,
        hasCompleteMixPairs: true,
      },
      candidateIndex: 0,
      prevCandidateKey: '',
      pass1Amounts: new Set([34000]),
      isMixCategory: true,
    }),
    {shouldStop: false, reason: 'none'},
  );
  assert.equal(
    resolveCategoryCandidateLimit({isLowRamDevice: true, totalCategoryCount: 6, isMixOrMozza: false}),
    3,
  );
  assert.equal(
    resolveCategoryCandidateLimit({isLowRamDevice: true, totalCategoryCount: 6, isMixOrMozza: true}),
    4,
  );

  // 2) mozzaFragmentReconstructor: Total | oo 9 143.00 & §71A / CIMOL MD
  const repairedMozza = reconstructMozzaAndTotalFragments(
    [
      '© CIMOL MD 22.000 471A PORSI BESAR',
      'CIMOL MO 11.000 §71A PORSI KECIL',
      'Total |   oo    9  143.00 |— ttle,',
    ].join('\n'),
  );
  assert.match(repairedMozza, /CIMOL MO 22\.000 4\nZZA PORSI BESAR/);
  assert.match(repairedMozza, /CIMOL MO 11\.000 5\nZZA PORSI KECIL/);
  assert.match(repairedMozza, /Total 9 143\.000/);

  assert.equal(
    hasCompleteMixFlavorPairs(
      'MIX AYAM 22.000 1 22.000\nBEEF\nMIX BOJOT 17.000 2 34.000\nAYAM',
      mergeWrappedOcrMenuLines,
    ),
    true,
  );

  // 3) stripTextArtifactCleaner: clean thermal edge noise without touching prices/qty
  const cleanedBlock = cleanAssembledStripText(
    [
      '«#4 CIMOL BE 22.000 1 22.000',
      '==) EF PORSI BESAR J',
      'J CIMOL BOJOT PORSI KECIL 6.000 11 66.000 _',
    ].join('\n'),
  );
  assert.equal(cleanedBlock, [
    'CIMOL BE 22.000 1 22.000',
    'EF PORSI BESAR',
    'CIMOL BOJOT PORSI KECIL 6.000 11 66.000',
  ].join('\n'));
  assert.equal(cleanParsedMenuDisplayNoise('CIMOL BEEF PORSI BESAR J'), 'CIMOL BEEF PORSI BESAR');
});

test('Audit fixes: tabletScreenDetector thermal guard, ocrOutputSanitizer retention & cleanup, modifierStripEvaluator, and lone Total recovery', async () => {
  const {
    detectTabletSettlementModal,
    sanitizeOfflineReceiptLines,
    scoreModifierStripPass,
  } = await import('../src/utils/PendukungOCRoffline');
  const {evaluateCategoryBlock, fixThermalFragmentText} = await import('../src/utils/offlineReceiptOcr');

  // 1. Printed paper receipt with Sales Receipt / Total Customer / Jenis Pemesanan + MODIFIER/SUMMARY must NOT be treated as tablet modal
  const printed291 = [
    'CIMOL BOJOT AA ALUN ALUN BEKASI',
    'Shit peport 11',
    'Sales Receipt : 22',
    'Total Customer : 22',
    '---MODIFIER---',
    'Bumbu Porsi Besar 25',
    '---SUMMARY SALES---',
    '---JENIS PEMESANAN---',
    'Jumlah Uang 143. 000',
    'Selisih Uang -0',
  ].join('\n');
  const fixed291 = fixThermalFragmentText(printed291);
  assert.ok(fixed291.includes('---Shift Report Settlement---'));
  assert.ok(fixed291.includes('Jumlah Uang 143.000'));
  assert.equal(detectTabletSettlementModal(fixed291).isTabletModal, false);

  // 2. ocrOutputSanitizer retains Jumlah/Selisih Uang, normalizes spaced dot/comma & noisy section headers, removes Gy ver™ & duplicate lone Total
  const dirtyText = [
    '—- Gy ver™',
    'Shit peport 11',
    'CIMOL BOJOT PORSI KECIL 6.000 11 66.000',
    'CIMOL BOJOT PORSI BESAR 12.000 4 48.000',
    'Total 15 114,000',
    'aJENIS PEMESANAN---——----',
    '{ emememceeeeeeevoIp--———---e',
    '-— TTmeeeeMETHOD OF PAYMENT ———————=',
    '=5 otal 440. 100',
    'Total',
    'Total Settlement CASH 143. 000',
    'Jumlah Uang 143. 000',
    'Selisih Uang -0',
  ].join('\n');
  const cleaned = sanitizeOfflineReceiptLines(dirtyText, {isTabletModal: false});
  assert.ok(!cleaned.includes('Gy ver'));
  assert.ok(cleaned.includes('---Shift Report Settlement---'));
  assert.ok(cleaned.includes('Total 15 114.000'));
  assert.ok(cleaned.includes('---JENIS PEMESANAN---'));
  assert.ok(cleaned.includes('---VOID---'));
  assert.ok(cleaned.includes('---METHOD OF PAYMENT---'));
  assert.ok(cleaned.includes('Total 440.100'));
  assert.ok(!/^Total$/m.test(cleaned), 'Lone Total before Total Settlement Cash must be removed');
  assert.ok(cleaned.includes('Total Settlement Cash 143.000'));
  assert.ok(cleaned.includes('Jumlah Uang 143.000'));
  assert.ok(cleaned.includes('Selisih Uang 0'));

  // 3. Single-item Bundling lone Total recovery
  const bundlingEval = evaluateCategoryBlock(
    [
      'Category:Bundling',
      'Ngeju Ayam SMALL 20.000 1 20.000',
      'Total',
    ].join('\n'),
    75,
  );
  assert.equal(bundlingEval.hasTot, true);
  assert.equal(bundlingEval.totalQty, 1);
  assert.equal(bundlingEval.totalAmt, 20000);
  assert.ok(bundlingEval.cleanedText.includes('Total 1 20.000'));

  // 4. modifierStripEvaluator distinguishes detailed vs degraded modifier passes
  const poorMod = scoreModifierStripPass('Bumbu\nAsin Pedas\nBalado', 40);
  const goodMod = scoreModifierStripPass(
    [
      'Bumbu Porsi Besar 25',
      'Ayam Bawang 2',
      'Asin Pedas 3',
      'Jagung Bakar 7',
      'Balado 2',
      'Barbeque 11',
      'Bumbu Porsi Kecil 62',
      'Ayam Bawang 14',
      'Asin Pedas 10',
      'Jagung Bakar 17',
      'Level Pedas Porsi Besar 14',
      'Topping Untuk Porsi Kecil 21',
    ].join('\n'),
    78,
  );
  assert.equal(poorMod.isDetailed, false);
  assert.equal(goodMod.isDetailed, true);
  assert.ok(goodMod.score > poorMod.score);
});

test('Audit fixes 26-0291: modifier normalizer, strip classification, sanitizer banners, Mozza/Bojot totals & header scoring', async () => {
  const {normalizeModifierLineNoise, sanitizeOfflineReceiptLines} = await import(
    '../src/utils/PendukungOCRoffline'
  );
  const {classifyCanonicalLineRole} = await import('../src/utils/Mapping/stripSectionMapper');
  const {evaluateCategoryBlock, scoreHeaderOcrPass, neatOfflineSalesOcrText} = await import(
    '../src/utils/offlineReceiptOcr'
  );

  // 1. modifierLineNormalizer
  const modClean = normalizeModifierLineNoise(
    [
      '-won F167 1 En',
      '-Bumpy Porsi Besa',
      '-Avan Bawang',
      '-Asin Pedag',
      '-evel Peas Porsi Kecil 21',
      '-Bawang Putih Foring',
      '-1 o-',
      '-) ow',
      '-Jor B 1 5',
      '-I ,',
      'ge lt Lo',
    ].join('\n'),
  );
  assert.ok(modClean.includes('-Bumbu Porsi Besar'));
  assert.ok(modClean.includes('-Ayam Bawang'));
  assert.ok(modClean.includes('-Asin Pedas'));
  assert.ok(modClean.includes('-Level Pedas Porsi Kecil 21'));
  assert.ok(modClean.includes('-Bawang Putih Goreng'));
  assert.ok(!/won F167|Jor B|ge lt Lo|-\) ow|-1 o-|-I ,/i.test(modClean));

  // 2. stripSectionMapper keeps bundling/modifier lines inside modifier section
  assert.equal(classifyCanonicalLineRole('Ngeju Ayam SMALL Menu 1 1', 'items'), 'modifier');
  assert.equal(classifyCanonicalLineRole('-Cimol Ayam Porsi Kecil 1', 'items'), 'modifier');

  // 3. ocrOutputSanitizer neat text polish & banner deduplication
  const sanitized = sanitizeOfflineReceiptLines(
    [
      'Jl. Pramuka “ 59, RT ‘',
      'Jl. Pramuka No.59, RT 006/',
      '«w=',
      '---MODIFIER---',
      '-MODIFIER a.',
      '-Bumbu Porsi Besar',
      'Total 9 Wan',
      'RT ESSN —',
      '---SUMMARY SALES---',
      'OUMMARY GALES',
      'weMETHOD CF PAYMENT-—-',
      '---JENIS PEMESANAN---',
      '---SUMMARY SALES---',
      'Total Un',
      'OMSET 440.100',
    ].join('\n'),
  );
  assert.ok(sanitized.includes('Jl. Pramuka No.59'));
  assert.ok(sanitized.includes('Jl. Pramuka No.59, RT 006'));
  assert.ok(!sanitized.includes('RT 006/'));
  assert.ok(!sanitized.includes('«w='));
  assert.ok(!sanitized.includes('-MODIFIER a.'));
  assert.ok(!sanitized.includes('Wan'));
  assert.ok(!sanitized.includes('RT ESSN'));
  assert.ok(sanitized.includes('Total Omset 440.100'));
  assert.ok(sanitized.includes('---METHOD OF PAYMENT---'));
  assert.equal((sanitized.match(/---SUMMARY SALES---/g) || []).length, 1);

  // 4. evaluateCategoryBlock: Bojot dropped leading digit + Mozza spaced Total with trailing pipe
  const bojotEv = evaluateCategoryBlock(
    [
      'Category:Cimol Bojot',
      'CIMOL BO 12.000 4 48.000',
      'JOT PORSI BESAR',
      'CIMOL BO 6.000 11 66.000',
      'JOT PORSI KECIL',
      'Total 15 14.000 -',
    ].join('\n'),
    82,
  );
  assert.equal(bojotEv.matched, true);
  assert.equal(bojotEv.totalAmt, 114000);
  assert.ok(bojotEv.cleanedText.includes('Total 15 114.000'));

  const mozzaEv = evaluateCategoryBlock(
    [
      'Category:Cimol Mozza',
      'CIMOL MO 22.000 4',
      'Z1A PORSI BESAR 000',
      'CIMOL MO 11.000 5',
      '711A PORSI KECIL 3.000',
      'Total 9 143 0, |',
      '———',
    ].join('\n'),
    61,
  );
  assert.equal(mozzaEv.matched, true);
  assert.equal(mozzaEv.totalQty, 9);
  assert.equal(mozzaEv.totalAmt, 143000);
  assert.ok(mozzaEv.cleanedText.includes('Total 9 143.000'));
  assert.ok(!/Z1A PORSI BESAR 000|711A PORSI KECIL 3\.000/.test(mozzaEv.cleanedText));

  // 5. scoreHeaderOcrPass prefers 2-digit counts + Settlement + RT 006 even at slightly lower OCR conf
  const hdrWeak = [
    'CIMOL BOJOT AA ALUN ALUN',
    'Jl. Pramuka No.59, R1.000 RW',
    'Shift Report Settler',
    'OP : Jasir14',
    'Sales Receipt : 22',
    'Total Customer : 2',
    'ReportNo : 26-0281',
    'Start : 28-12-26 16:36:03',
    'End : 28-12-26 22:17:53',
  ].join('\n');
  const hdrStrong = [
    'CIMOL BOJOT AA ALUN ALUN',
    'Jl. Pramuka No.59, RT 006',
    'Shift Report settlement',
    'OP : Jasir14',
    'Sales Receipt : 22',
    'Total Customer : 22',
    'ReportNo : 26-0291',
    'Start : 28-12-26 16:36:03',
    'End : 28-12-26 22:17:53',
  ].join('\n');
  assert.ok(scoreHeaderOcrPass(hdrStrong, 73) > scoreHeaderOcrPass(hdrWeak, 75));

  // 6. Sales Receipt trailing comma must NOT truncate 22 -> 2
  const neatHdr = neatOfflineSalesOcrText(
    [
      'CIMOL BOJOT AA ALUN ALUN',
      'Jl. Pramuka No.59, RT 006/',
      'Shift Report settlement',
      'OP : Jasir14',
      'Sales Receipt : 22,',
      'Total Customer : 22',
      'ReportNo : 26-0291',
      'Start : 28-12-26 16:36:03',
      'End : 28-12-26 22:17:53',
      'Category:Bundling',
      'Ngeju Ayam SMALL 20.000 1 20.000',
      'Total 1 20.000',
    ].join('\n'),
  );
  assert.ok(neatHdr.includes('Sales Receipt : 22'), `Expected Sales Receipt : 22 in:\n${neatHdr}`);
  assert.ok(neatHdr.includes('Total Customer : 22'));
  assert.ok(neatHdr.includes('ReportNo : 26-0291'));
});

test('Audit fixes 26-0287 & TABLET_3: Mozza 154 gq/165. q00, duplicate prefix cleanup, CT AYAM mix wrap, and TABLET_3 single-frame skip', async () => {
  const {
    sanitizeOfflineReceiptLines,
    shouldSkipBinarizationFallback,
  } = await import('../src/utils/PendukungOCRoffline');
  const {evaluateCategoryBlock, fixThermalFragmentText} = await import(
    '../src/utils/offlineReceiptOcr'
  );

  // 1. Mozza garbled tail amounts ("154 gq", "165. q00") verified strictly by up * q === amtK * 1000
  const mozza287 = evaluateCategoryBlock(
    [
      'Category:Cimol Mozza',
      'CIMOL MO 22.000 7 154 gq',
      '171A PORSI BESAR',
      'CIMOL MO 11.000 15 165. q00',
      'IZA PORSI KECIL',
      'Total 22 319.000',
    ].join('\n'),
    55,
  );
  assert.equal(mozza287.matched, true);
  assert.equal(mozza287.totalQty, 22);
  assert.equal(mozza287.totalAmt, 319000);
  assert.ok(mozza287.cleanedText.includes('22.000 7 154.000'));
  assert.ok(mozza287.cleanedText.includes('11.000 15 165.000'));

  // 2. CT AYAM / A AYA Mix continuation lines
  assert.equal(fixThermalFragmentText('MIX BQO 17.000 1 17.000\nCT AYAM |'), 'MIX BOJO 17.000 1 17.000\nT AYAM');
  assert.equal(fixThermalFragmentText('A AYA |'), 'A AYAM');

  // 3. Sanitizer removes duplicate garbled Bojot & TABLET_3 UI chrome
  const cleaned = sanitizeOfflineReceiptLines(
    [
      'atinjau Settlement NGBE Total 9 84.000',
      'Category: Cimol Bojot',
      'CIMOL BOJOT PORSI BESAR 12.000 7 84.000',
      'CIMOL BO 6.000 15 90.000 [JOT PORSI KECIL',
      'CIMOL BOJOT PORSI KECIL 6.000 15 90.000',
      'Total 22 174.000',
      'Category: Cimol Mozza',
      '_ CIMOL MOZZA PORSI BESAR 22.000 6 132.000 —=2',
      'CIMOL MOZZA PORSI KECIL 11.000 4 44.000',
      'CIMOL MOZZA PORSI BESAR 22.000 6 132.000',
      '. Total 10 176.000 E= =3 BE',
      '= =3 BE',
      '---MODIFIER---',
      '-eT MODIFIER',
      '-FE Bumbu 1 = 1',
      '-Asin Pedas',
      '-E 3',
      '-ymlah Uang Tunai TH',
      '-ang tunai E-E 3',
      '—1] ) D',
      'Void Bill 0',
    ].join('\n'),
  );
  assert.ok(cleaned.includes('Total 9 84.000'));
  assert.ok(!cleaned.includes('atinjau'));
  assert.ok(!cleaned.includes('[JOT PORSI KECIL'));
  assert.equal((cleaned.match(/6\.000 15 90\.000/g) || []).length, 1);
  assert.equal((cleaned.match(/22\.000 6 132\.000/g) || []).length, 1);
  assert.ok(cleaned.includes('Total 10 176.000'));
  assert.ok(cleaned.includes('Bumbu 1 1'));
  assert.ok(!cleaned.includes('-eT MODIFIER'));
  assert.ok(!cleaned.includes('ymlah Uang'));
  assert.ok(!cleaned.includes('ang tunai'));
  assert.ok(!cleaned.includes('= =3 BE'));
  assert.ok(!cleaned.includes('-E 3'));
  assert.ok(cleaned.includes('---VOID---'));

  // 4. TABLET_3 single-frame fast path skips slow binarization retries at conf=60 with 6 rupiah amounts
  const t3Raw = [
    'atinjau Settlement NG',
    'BE Total 9 84.000',
    '= ~~ Category:Cimol Mix : =',
    'MIX BOJOT BEEF 17.000 1 17.000',
    'MIX MOZZA AYAM 22.000 2 44.000',
    'BE Total 3 61.000',
    'Category:Cimol Mozza',
    'CIMOL MOZZA PORSI BESAR 22.000 6 132.000',
    'CIMOL MOZZA PORSI KECIL 11.000 4 44.000',
    'Total 10 176.000',
    '= =3 BE',
    '---MODIFIER---',
    'Bumbu 1 1',
    '-Asin Pedas',
  ].join('\n');
  assert.equal(shouldSkipBinarizationFallback(t3Raw, 60), true);

  // 5. Same price+qty+subtotal different variants (MIX BOJOT AYAM vs MIX BOJOT MOZZA) must never collide,
  //    while tablet Bratinjau / Selisih Uang Tunai 3 chrome is stripped and 1ARELLA Kuah Keju merges cleanly.
  const noCollision = sanitizeOfflineReceiptLines(
    [
      '§ Bratinjau Settlement',
      '— Total 9 84.000',
      'Category: Cimol Mix',
      'MIX BOJOT AYAM 17.000 2 34.000',
      'MIX BOJOT MOZZA 17.000 2 34.000',
      'Total 4 68.000',
      '= EE _— ———— —MODIFIER—- =n FE',
      '= Bumbu 1 1 =',
      'i -Asin Pedas 1 =',
      'J Uang Tunai B',
      '_ Selisih Uang Tunai 3',
    ].join('\n'),
  );
  assert.ok(noCollision.includes('MIX BOJOT AYAM 17.000 2 34.000'));
  assert.ok(noCollision.includes('MIX BOJOT MOZZA 17.000 2 34.000'));
  assert.ok(!noCollision.includes('Bratinjau'));
  assert.ok(!noCollision.includes('Uang Tunai'));
  assert.ok(noCollision.includes('Total 9 84.000'));
  assert.ok(noCollision.includes('---MODIFIER---'));
  assert.ok(noCollision.includes('Bumbu 1 1'));
  assert.ok(noCollision.includes('-Asin Pedas 1'));

  // 6. Single-quote qty token in Mix block does NOT allow illusory early-match when another item is misread
  const mixQuote = evaluateCategoryBlock(
    [
      'Category:Cimol Mix',
      "MIX AYAM 22.000 ' 22.000",
      'BEEF',
      'MIX BOJOT AYAM 17.000 1 17.000',
      'MIX BOJOT MOZZA 17.000 2 34.000',
      'MIX MOZZA AYAM 22.000 2 44.000',
      'MIX MOZZA BEEF 22.000 4 88.000',
      'Total 9 183.000',
    ].join('\n'),
    65,
  );
  assert.equal(mixQuote.matched, false);
  assert.equal(mixQuote.sumQty, 10);
  assert.equal(mixQuote.sumAmt, 205000);
});

test('Audit fixes 8-foto: 26-0288 blank-line Mix & 713/167.7 consensus, TABLET_5 FOR BCA, TABLET_4 modifiers, & 26-0291 [TEM § ALES', async () => {
  const {
    mergeSplitPriceAndTotalLines,
    synthesizeBalancedSummaryFromPasses,
    evaluateCategoryBlock,
    neatOfflineSalesOcrText,
  } = await import('../src/utils/offlineReceiptOcr');
  const {fixTabletAndModifierTypos} = await import('../src/utils/PendukungOCRoffline');

  // 1. mergeSplitPriceAndTotalLines handles blank lines between split Mix pairs (26-0288)
  const splitBlankMix = [
    'Category:Cimol Mix',
    'MIX AYAM |',
    '',
    '22.000 1 22.000',
    '',
    'BEEF',
    '',
    'MIX BOJO ]',
    '',
    '17.000 2 34.000',
    '',
    'T MOZZA',
    'Total 3 56.000',
  ].join('\n');
  const mergedMix = mergeSplitPriceAndTotalLines(splitBlankMix);
  assert.ok(mergedMix.includes('22.000 1 22.000'), mergedMix);
  assert.ok(mergedMix.includes('17.000 2 34.000'), mergedMix);
  const evalMix = evaluateCategoryBlock(mergedMix, 70);
  assert.equal(evalMix.sumAmt, 56000);
  assert.equal(evalMix.sumQty, 3);
  assert.equal(evalMix.matched, true);

  // 2. synthesizeBalancedSummaryFromPasses repairs ITEM SALES 713->773 via cross-pass & TAKE AWAY Total 167.7->767.7
  const best288 = [
    'SUMMARY SALES',
    'ITEM SALES 713.000',
    'DISCOUNT BILL (5.300)',
    'OMSET 767.700',
    'CASH 369.000',
    'QR BCA 314.000',
    'TIKTOK GO 84.700',
    'TAKE AWAY 767.700',
    'Total 167.700',
    'Total Omset 167.700',
  ].join('\n');
  const alt288 = [
    'SUMMARY SALES',
    'ITEM SALES 773.000',
    'DISCOUNT BILL (5.300)',
    'OMSET 767.700',
    'CASH 369.000',
    'QR BCA 314.000',
    'TIKTOK GO 84.700',
    'Total Omset 767.700',
  ].join('\n');
  const synth288 = synthesizeBalancedSummaryFromPasses(best288, [alt288]);
  assert.ok(synth288.includes('ITEM SALES 773.000'), synth288);
  assert.ok(synth288.includes('TAKE AWAY 767.700\nTotal 767.700'), synth288);
  assert.ok(synth288.includes('Total Omset 767.700'), synth288);

  // 3. TABLET_5 FOR BCA -> QR BCA balances cashValidationDiff === 0 and strips i= TAKE AWAY noise
  const t5Fixed = fixTabletAndModifierTypos('CASH 134.000\nFOR BCA 209.000\nTIKTOK GO 39.500\nTotal 382.500');
  assert.ok(t5Fixed.includes('QR BCA 209.000'), t5Fixed);
  const t5Neat = neatOfflineSalesOcrText([
    '---Shift Report Settlement---',
    '---SUMMARY SALES---',
    'ITEM SALES 383.000',
    'DISCOUNT BILL (500)',
    'GROSS SALES 382.500',
    'OMSET 382.500',
    '---METHOD OF PAYMENT---',
    'CASH 134.000',
    'FOR BCA 209.000',
    'TIKTOK GO 39.500',
    'Total 382.500',
    '---JENIS PEMESANAN---',
    'i= TAKE AWAY 332.500',
  ].join('\n'));
  const t5Parsed = parseReceiptFromText(t5Neat);
  assert.equal(t5Parsed.detectedPayments.qrBca, 209000);
  assert.equal(t5Parsed.detectedPayments.cashValidationDiff, 0);
  assert.ok(t5Neat.includes('TAKE AWAY 332.500'), t5Neat);
  assert.ok(!t5Neat.includes('i= TAKE AWAY'), t5Neat);

  // 4. TABLET_4 headless modifier screen & 26-0291 [TEM § ALES + deferred JENIS PEMESANAN banner
  const t4Neat = neatOfflineSalesOcrText([
    'L -Lv 1 6 E',
    'BB Topping Untuk Porsi Besar 27',
    '. -Tidak Pakai 2',
    'EE -Daun Jeruk 13',
    'E— -Bawang Putih Goreng 12 =',
  ].join('\n'));
  assert.ok(t4Neat.includes('-Lv 1 6\n'), t4Neat);
  assert.ok(t4Neat.includes('Topping Untuk Porsi Besar 27'), t4Neat);
  assert.ok(t4Neat.includes('-Tidak Pakai 2'), t4Neat);
  assert.ok(t4Neat.includes('-Daun Jeruk 13'), t4Neat);
  assert.ok(t4Neat.includes('-Bawang Putih Goreng 12'), t4Neat);
  assert.ok(!t4Neat.includes('BB '), t4Neat);

  const r291Neat = neatOfflineSalesOcrText([
    '---JENIS PEMESANAN---',
    '---SUMMARY SALES---',
    'ITEM SALES 444.000',
    '[TEM § ALES 444.000',
    'DISCOUNT BILL (3.900)',
    'OMSET 440.100',
    '---METHOD OF PAYMENT---',
    'CASH 143.000',
    'QR BCA 247.000',
    'TIKTOK GO 50.100',
    'Total 440.100',
    'TAKE AWAY 440.100',
    'Total 440.100',
  ].join('\n'));
  assert.equal((r291Neat.match(/ITEM SALES 444\.000/g) || []).length, 1);
  assert.ok(!r291Neat.includes('[TEM'));
  assert.ok(r291Neat.includes('---JENIS PEMESANAN---\nTAKE AWAY 440.100'), r291Neat);
});

test('Regresi Total Pembayaran, TIKTOK GO, DISCOUNT BILL, klip kanan, & penjaga outlier GROSS SALES', async () => {
  const {synthesizeBalancedSummaryFromPasses, neatOfflineSalesOcrText} = await import(
    '../src/utils/offlineReceiptOcr'
  );
  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');
  const {computePaymentMetrics, EMPTY_PAYMENT_SUMMARY} = await import('../src/constants/categories');
  const {parseReceiptFromText} = await import('../src/utils/receiptParser');

  // 1. 26-0295: GROSS SALES outlier (768.500), ITEM Sales smear (288.900), DISCOUNT BIui, spaced thousands
  const pass295Noisy = [
    'SUMMARY SALES',
    'ITEM Sales 288.900',
    'DISCOUNT BIui (1.500)',
    'GROSS SALES 768.500',
    'ONSET 286 . 500',
    'METHOD OF PAYMENT',
    'CASH 150 . 000',
    'QR BCA 127 . 000',
    'TIKTOK GO 9 . 500',
    'Tota] 286 . 500',
    'Total Settlement Cash 159.000',
    'Jumlah Uang 150.000',
    'Selisih Uang -0',
  ].join('\n');
  const pass295Clean = [
    'SUMMARY SALES',
    'ITEM SALES 288.000',
    'DISCOUNT BILL (1.500)',
    'GROSS Sat cs 286 . 500',
    'OMSET 286.500',
    'CASH 150.000',
    'QR BCA 127.000',
    'TIKTOK GO 9.500',
    'Total 286.500',
    'Total Settlement Cash 150.000',
    'Jumlah Uang 150.000',
    'Selisih Uang 0',
  ].join('\n');
  const synth295 = synthesizeBalancedSummaryFromPasses(pass295Noisy, [pass295Clean]);
  const parsed295 = parseReceiptFromText(neatOfflineSalesOcrText(synth295));
  assert.equal(parsed295.detectedPayments.itemSalesAmount, 288000);
  assert.equal(parsed295.detectedPayments.tiktokGoDiscount, 1500);
  assert.equal(parsed295.detectedPayments.totalOmset, 286500);
  assert.equal(parsed295.detectedPayments.posCash, 150000);
  assert.equal(parsed295.detectedPayments.qrBca, 127000);
  assert.equal(parsed295.detectedPayments.tiktokGo, 9500);
  assert.equal(parsed295.detectedPayments.cashValidationDiff, 0);

  // Even without pass consensus, parseReceiptFromText guards against bogus GROSS SALES 768.500 manufacturing fake 482.000 discount
  const parsed295Direct = parseReceiptFromText(normalizeOfflineReceiptText(pass295Noisy));
  assert.equal(parsed295Direct.detectedPayments.totalOmset, 286500);
  assert.equal(parsed295Direct.detectedPayments.tiktokGoDiscount, 1500);
  assert.equal(parsed295Direct.detectedPayments.tiktokGo, 9500);

  // 2. 26-0291: non-500 discount (3.900) & dropped TIKTOK GO line recovered via consensus
  const pass291DroppedTik = [
    'SUMMARY SALES',
    'ITEM SALES 444.000',
    'DISCOUNT BILL (3.900)',
    'OMSET 440.100',
    'METHOD OF PAYMENT',
    'CASH 143.000',
    'QR BCA 247.000',
    'TIKTOK GO',
    'Total 440.100',
  ].join('\n');
  const pass291Alt = [
    'SUMMARY SALES',
    'ITEM SALES 444.000',
    'OMSET 440.100',
    'CASH 143.000',
    'QR BCA 247.000',
    'TIKTOK GO 50.100',
  ].join('\n');
  const synth291 = synthesizeBalancedSummaryFromPasses(pass291DroppedTik, [pass291Alt]);
  const parsed291 = parseReceiptFromText(neatOfflineSalesOcrText(synth291));
  assert.equal(parsed291.detectedPayments.tiktokGoDiscount, 3900);
  assert.equal(parsed291.detectedPayments.tiktokGo, 50100);
  assert.equal(parsed291.detectedPayments.totalOmset, 440100);

  // 3. 26-0293: right-edge clipped payment decimals ("CASH 258.00", "QR BCA 258.00", "TIKTOK GO 76.5")
  const pass293Clipped = [
    'SUMMARY SALES',
    'ITEM SALES 596.000',
    'DISCOUNT BILL (3.500)',
    'GROSS SALES 592.500',
    'OMSET 592.500',
    'METHOD OF PAYMENT',
    'CASH 258.00',
    'QR BCA 258.00',
    'TIKTOK GO 76.5',
    'Total 592.500',
  ].join('\n');
  const synth293Clipped = synthesizeBalancedSummaryFromPasses(pass293Clipped, [pass293Clipped]);
  const parsed293Clipped = parseReceiptFromText(neatOfflineSalesOcrText(synth293Clipped));
  assert.equal(parsed293Clipped.detectedPayments.posCash, 258000);
  assert.equal(parsed293Clipped.detectedPayments.qrBca, 258000);
  assert.equal(parsed293Clipped.detectedPayments.tiktokGo, 76500);
  assert.equal(parsed293Clipped.detectedPayments.tiktokGoDiscount, 3500);
  assert.equal(parsed293Clipped.detectedPayments.totalOmset, 592500);

  // 4. Tablet modal tail-zero smears (569.509 / 235.006)
  const passTabletSmeared = [
    'SUMMARY SALES',
    'ITEM SALES 573.000',
    'DISCOUNT BILL (3.500)',
    'GROSS SALES 569.509',
    'OMSET 569.509',
    'CASH 235.006',
    'QR BCA 258.000',
    'TIKTOK GO 76.500',
    'Total 569.500',
  ].join('\n');
  const synthTablet = synthesizeBalancedSummaryFromPasses(passTabletSmeared, [passTabletSmeared]);
  const parsedTablet = parseReceiptFromText(neatOfflineSalesOcrText(synthTablet));
  assert.equal(parsedTablet.detectedPayments.totalOmset, 569500);
  assert.equal(parsedTablet.detectedPayments.posCash, 235000);
  assert.equal(parsedTablet.detectedPayments.tiktokGo, 76500);

  // 5. computePaymentMetrics preserves customTotalOmset & does not compute fake discount from low grossSales
  const metrics = computePaymentMetrics(
    {
      ...EMPTY_PAYMENT_SUMMARY,
      grossSales: 288900,
      tiktokGoDiscount: 1500,
      customTotalOmset: 286500,
      manualTotalOmset: true,
      qrBca: 127000,
      tiktokGo: 9500,
    },
    288000,
  );
  assert.equal(metrics.netOmset, 286500);
  assert.equal(metrics.discountBill, 1500);
  assert.equal(metrics.tiktokGoNet, 9500);
  assert.equal(metrics.expectedCash, 150000);

  const metricsOutlier = computePaymentMetrics(
    {
      ...EMPTY_PAYMENT_SUMMARY,
      grossSales: 1000,
      tiktokGoDiscount: 0,
      customTotalOmset: 286500,
      manualTotalOmset: true,
      qrBca: 127000,
      tiktokGo: 9500,
    },
    286500,
  );
  assert.equal(metricsOutlier.netOmset, 286500);
  assert.equal(metricsOutlier.discountBill, 0);
});







