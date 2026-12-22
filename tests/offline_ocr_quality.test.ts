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


