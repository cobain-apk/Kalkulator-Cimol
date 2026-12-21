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

