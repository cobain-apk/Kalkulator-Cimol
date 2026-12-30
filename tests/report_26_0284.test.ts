import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  calcPaperBagFromSales,
  calcTotalOmsetFromBreakdown,
  DEFAULT_PORTION_PRICES,
  detectTruncatedOrMissingOcrItems,
  parseSalesReceiptWithRules,
  preprocessDretailByReportNo,
  sanitizeParsedReceiptResult,
} from '../src/constants/categories';
import {parseReceiptFromText} from '../src/utils/receiptParser';
import {neatSalesOcrText} from '../src/utils/salesOcrCanvas';

const RAW_26_0284 = `[Foto 1]
CIMOL BOJOT AA ALUN ALUN BEKASI
Jl. Pramuka No.59, RT.006/RW.00
----------------------------------------
----------Shift Report Settlement----------
OP : Jasir14
Sales Receipt : 25
Total Customer : 25
ReportNo : 26-0284
First Login : 21-12-26 16:25:22
Start : 21-12-26 16:57:26
End : 21-12-26 22:16:05
----------------------------------------
Category:Bundling
Double Ngeju\t30.000\t1\t30.000

[Foto 2]
Pratinjau Settlement
RINGKASAN
X
Category:Bundling
Double Ngeju
Ngeju Ayam SMALL
Total
30.000
20.000
1
1
2
30.000
20.000
50.000
Category: Cimol Ayam
CIMOL AYAM PORSI BESAR
CIMOL AYAM PORSI KECIL
Total
22.000
11.000
1
1
2
22.000
11.000
33.000
Category: Cimol Bojot
CIMOL BOJOT PORSI BESAR
CIMOL BOJOT PORSI KECIL
Total
12.000
6.000
6
5
11
72.000
30.000
102.000
Rp
Jumlah Uang Tunai
Rp
Selisih uang tunai
Konfirmasi Settlement

[Foto 3]
Pratinjau Settlement
RINGKASAN
X
Category: Cimol Kuah
Cimol Ayam Kuah Keju
15.000
1
15.000
CIMOL MOZARELLA KUAH KEJU
15.000
2
30.000
Total
3
45.000
Category: Cimol Mix
MIX AYAM BEEF
22.000
2
44.000
MIX BOJOT BEEF
17.000
1
17.000
MIX BOJOT MOZZA
17.000
2
34.000
MIX MOZZA BEEF
22.000
2
44.000
Total
7
139.000
Category: Cimol Mozza
CIMOL MOZZA PORSI BESAR
22.000
8
176.000
CIMOL MO77A PORSJ KECII
11 000
5
55 000
Jumlah Uang Tunai
Rp
Selisih uang tunai
Rp
Konfirmasi Settlement

[Foto 4]
Pratinjau Settlement
RINGKASAN
X
MIX BOJOT BEEF
17.000
1
17.000
MIX BOJOT MOZZA
17.000
2
34.000
MIX MOZZA BEEF
22.000
2
44.000
Total
7
139.000
Category: Cimol Mozza
CIMOL MOZZA PORSI BESAR
22.000
8
176.000
CIMOL MOZZA PORSI KECIL
11.000
5
55.000
Total
13
231.000
---MODIFIER---
2
Bumbu 1
1
-Asin Pedas
1
-Jagung Bakar
2
Bumbu 2
Jumlah Uang Tunai
Rp
Selisih uang tunai
Rp
Konfirmasi Settlement

[Foto 7]
[Foto 1]
Pratinjau Settlement
----------------------------------------
------------SUMMARY SALES------------
ITEM SALES 600.000
DISCOUNT BILL (12.000)
----------------------------------------
GROSS SALES 588.000
OMSET 588.000
----------------------------------------
------------METHOD OF PAYMENT------------
CASH 163.000
QR BCA 319.000
TIKTOK GO 106.000
Total 588.000
----------------------------------------
------------JENIS PEMESANAN------------
TAKE AWAY 588 000
Jumlah Uang Tunai Rp
Selisih uang tunai Rp
Konfirmasi Settlement`;

test('26-0284 multi-foto: dedup, bersih noise UI, kolom terpisah, typo MO77A/spasi ribuan, ITEM SALES 600k & peringatan MODIFIER', () => {
  const neat = neatSalesOcrText(RAW_26_0284);
  assert.ok(!/pratinjau settlement/i.test(neat));
  assert.ok(!/^ringkasan$/im.test(neat));
  assert.ok(!/^x$/im.test(neat));
  assert.ok(!/konfirmasi settlement/i.test(neat));
  assert.ok(neat.includes('CIMOL MOZZA PORSI KECIL'));
  assert.ok(neat.includes('11.000'));
  assert.ok(neat.includes('55.000'));
  assert.ok(neat.includes('588.000'));

  const stitched = preprocessDretailByReportNo(neat)[0];
  assert.ok(stitched.includes('Double Ngeju 30.000 1 30.000'));
  assert.ok(stitched.includes('Ngeju Ayam SMALL 20.000 1 20.000'));
  assert.ok(stitched.includes('Total 2 50.000'));
  assert.ok(stitched.includes('Total 2 33.000'));
  assert.ok(stitched.includes('Total 11 102.000'));

  const parsed = parseSalesReceiptWithRules(neat, parseReceiptFromText);
  assert.equal(parsed.parsedItemsOmset, 600000);
  assert.equal(
    parsed.subItems.reduce((sum, it) => sum + it.qty, 0),
    38,
  );

  // Deduplikasi per kategori (Cimol Mix 7 / 139.000, Cimol Mozza 13 / 231.000, Bundling 2 / 50.000)
  const sumCat = (cat: string) => {
    const rows = parsed.subItems.filter((it) => it.category === cat);
    return {
      qty: rows.reduce((s, r) => s + r.qty, 0),
      amt: rows.reduce((s, r) => s + (r.lineTotal ?? 0), 0),
    };
  };
  assert.deepEqual(sumCat('bundling'), {qty: 2, amt: 50000});
  assert.deepEqual(sumCat('ayam'), {qty: 2, amt: 33000});
  assert.deepEqual(sumCat('bojot'), {qty: 11, amt: 102000});
  assert.deepEqual(sumCat('kuah'), {qty: 3, amt: 45000});
  assert.deepEqual(sumCat('mix'), {qty: 7, amt: 139000});
  assert.deepEqual(sumCat('mozza'), {qty: 13, amt: 231000});

  // Kemasan & pembayaran (Besar=1, Kecil=1, Mix=1; Ngeju Ayam SMALL=+2 Bag, Double Ngeju default 1B+1K=+2 Bag)
  assert.equal(calcPaperBagFromSales(parsed.detectedBreakdown, parsed.mixSales), 37);
  assert.equal(parsed.detectedBreakdown.kuah, 3);
  assert.equal(parsed.detectedPayments.itemSalesAmount, 600000);
  assert.equal(parsed.detectedPayments.printedDiscount, 12000);
  assert.equal(parsed.detectedPayments.totalOmset, 588000);
  assert.equal(parsed.detectedPayments.posCash, 163000);
  assert.equal(parsed.detectedPayments.qrBca, 319000);
  assert.equal(parsed.detectedPayments.tiktokGo, 106000);
  assert.equal(parsed.detectedPayments.cashValidationDiff, 0);
  assert.equal(
    calcTotalOmsetFromBreakdown(
      parsed.detectedBreakdown,
      parsed.kuahVariants,
      parsed.mixSales,
      DEFAULT_PORTION_PRICES,
    ),
    600000,
  );

  // Peringatan eksplisit saat blok MODIFIER terpotong (tidak ada rincian Menu 1/2)
  const issues = detectTruncatedOrMissingOcrItems(
    neat,
    parsed.subItems,
    parsed.kuahVariants,
    parsed.detectedPayments.itemSalesAmount ?? 0,
    parsed.parsedItemsOmset,
    parsed.totalItemSoldReceipt,
  );
  const modIssue = issues.find((i) => i.kind === 'missing_modifier');
  assert.ok(modIssue, 'Harus memunculkan catatan missing_modifier saat rincian Menu 1/2 kosong');
  assert.ok(modIssue.rawName.includes('Category:Bundling'));
  assert.ok(modIssue.rawName.includes('Double Ngeju'));
  assert.ok(modIssue.rawName.includes('Ngeju Ayam SMALL'));
  assert.ok(modIssue.reason.includes('rincian Menu 1/2 di MODIFIER'));
  assert.ok(!/hilang total/i.test(modIssue.reason));

  // Pastikan card validasi terpadu di SalesPhotoOcrPanel.tsx tidak menampilkan centang hijau saat ada catatan missing_modifier
  // dan blok validasi ganda di bawah Paper Bag pada App.tsx sudah dihapus
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  const panelSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/SalesPhotoOcrPanel.tsx'),
    'utf8',
  );
  assert.ok(panelSrc.includes('hasMissingModifierNote'));
  assert.ok(/hasAnyWarning\s*=\s*[\s\S]*?hasMissingModifierNote/.test(panelSrc));
  assert.ok(panelSrc.includes('Catatan komposisi bundling (Menu 1/2 di MODIFIER belum terbaca):'));
  assert.ok(appSrc.includes('liveSummary={{'));
  assert.ok(!appSrc.includes('Cek Item — Stok:'));
  assert.ok(!appSrc.includes('Cek Pembayaran:'));
});

test('26-0284 dengan blok MODIFIER lengkap: Menu 1/2 identik tidak ter-dedup & warning bundling hilang', () => {
  const withCompleteMod = RAW_26_0284.replace(
    /---MODIFIER---[\s\S]*?Bumbu 2/,
    [
      '---MODIFIER---',
      'Double Ngeju Menu 1',
      '-Cimol Mozza Porsi Kecil 1',
      'Double Ngeju Menu 2',
      '-Cimol Mozza Porsi Kecil 1',
      'Ngeju Ayam SMALL Menu 1',
      '-Cimol Ayam Porsi Kecil 1',
      'Ngeju Ayam SMALL Menu 2',
      '-Cimol Mozza Porsi Kecil 1',
    ].join('\n'),
  );
  const neat = neatSalesOcrText(withCompleteMod);
  const stitched = preprocessDretailByReportNo(neat)[0];
  const mozzaSmallMatches = stitched.match(/-Cimol Mozza Porsi Kecil 1/gi) ?? [];
  assert.equal(
    mozzaSmallMatches.length,
    3,
    'Sub-item identik di bawah Menu 1/2 berbeda tidak boleh ter-drop oleh deduplikasi',
  );

  const parsed = parseSalesReceiptWithRules(neat, parseReceiptFromText);
  // Double Ngeju (1x) = 2 Mozza Kecil, Ngeju Ayam SMALL (1x) = 1 Ayam Kecil + 1 Mozza Kecil
  assert.deepEqual(parsed.detectedBreakdown.bundlingBreakdown, {
    mozza: {besar: 0, kecil: 3},
    ayam: {besar: 0, kecil: 1},
  });
  // Tidak ada double-counting ke kategori reguler untuk hitung omset
  assert.equal(
    calcTotalOmsetFromBreakdown(
      parsed.detectedBreakdown,
      parsed.kuahVariants,
      parsed.mixSales,
      DEFAULT_PORTION_PRICES,
    ),
    600000,
  );
  const issues = detectTruncatedOrMissingOcrItems(
    neat,
    parsed.subItems,
    parsed.kuahVariants,
    parsed.detectedPayments.itemSalesAmount ?? 0,
    parsed.parsedItemsOmset,
    parsed.totalItemSoldReceipt,
  );
  assert.equal(
    issues.some((i) => i.kind === 'missing_modifier'),
    false,
    'Peringatan missing_modifier tidak boleh muncul saat blok MODIFIER lengkap',
  );
});

test('26-0284 full shift: Double Ngeju campuran (1B+1K), 55 menu, 54 Paper Bag, 3 Bowl, 831k/819k, stok 89', () => {
  const full260284 = [
    'CIMOL BOJOT AA ALUN ALUN BEKASI',
    'Jl. Pramuka No.59, RT.006/RW.00',
    '---Shift Report Settlement---',
    'OP : Jasirl4',
    'Sales Receipt : 32',
    'Total Customer : 32',
    'ReportNo : 26-0284',
    'First Login : 21-12-26 16:25:22',
    'Start : 21-12-26 16:57:26',
    'End : 21-12-26 23:27:11',
    'Category:Bundling',
    'Double N 30.000 1 30.000',
    'geju',
    'Ngeju Ayam SMALL 20.000 1 20.000',
    'Total 2 50.000',
    'Category: Cimol Ayam',
    'CIMOL AYAM PORSI BESAR 22.000 1 22.000',
    'CIMOL AYAM PORSI KECIL 11.000 5 55.000',
    'Total 6 77.000',
    'Category: Cimol Beef',
    'CIMOL BEEF PORSI KECIL 11.000 3 33.000',
    'Total 3 33.000',
    'Category: Cimol Bojot',
    'CIMOL BOJOT PORSI BESAR 12.000 11 132.000',
    'CIMOL BOJOT PORSI KECIL 6.000 5 30.000',
    'Total 16 162.000',
    'Category: Cimol Kuah',
    'Cimol Ayam Kuah Keju 15.000 1 15.000',
    'CIMOL MOZARELLA KUAH KEJU 15.000 2 30.000',
    'Total 3 45.000',
    'Category: Cimol Mix',
    'MIX AYAM BEEF 22.000 2 44.000',
    'MIX BOJOT BEEF 17.000 2 34.000',
    'MIX BOJOT MOZZA 17.000 2 34.000',
    'MIX MOZZA AYAM 22.000 1 22.000',
    'MIX MOZZA BEEF 22.000 2 44.000',
    'Total 9 178.000',
    'Category: Cimol Mozza',
    'CIMOL MOZZA PORSI BESAR 22.000 10 220.000',
    'CIMOL MOZZA PORSI KECIL 11.000 6 66.000',
    'Total 16 286.000',
    '---MODIFIER---',
    'Bumbu 1 2',
    '-Asin Pedas 1',
    '-Jagung Bakar 1',
    'Bumbu 2 2',
    '-Jagung Bakar 1',
    '-Asin Pedas 1',
    'Bumbu PORSI Besar 52',
    '-Balado 18',
    '-Barbeque 8',
    '-Ayam Bawang 6',
    '-Asin Pedas 14',
    '-Tidak Pakai Bumbu 1',
    '-Jagung Bakar 5',
    'Bumbu PORSI KECIL 34',
    '-Ayam Bawang 2',
    '-Jagung Bakar 1',
    '-Balado 12',
    '-Asin Pedas 14',
    '-Barbeque 5',
    'Double Ngeju Menu 1 1',
    '-Cimol Mozzarella PORSI Besar 1',
    'Double Ngeju Menu 2 1',
    '-Cimol Mozzarella PORSI Kecil 1',
    'Ngeju Ayam SMALL Menu 1 1',
    '-Cimol Ayam PORSI Kecil 1',
    'Ngeju Ayam SMALL Menu 2 1',
    '-Cimol Mozzarella PORSI Kecil 1',
    '---SUMMARY SALES---',
    'ITEM SALES 831.000',
    'DISCOUNT BILL (12.000)',
    'GROSS SALES 819.000',
    'OMSET 819.000',
    '---METHOD OF PAYMENT---',
    'CASH 361.000',
    'QR BCA 352.000',
    'TIKTOK GO 106.000',
    'Total 819.000',
    'Total Qty Item Penjualan 55',
    'Selisih Uang -0',
  ].join('\n');

  const neat = neatSalesOcrText(full260284);
  const parsed = parseSalesReceiptWithRules(neat, parseReceiptFromText);

  // Baris menu struk & nominal
  assert.equal(
    parsed.subItems.reduce((sum, it) => sum + it.qty, 0),
    55,
  );
  assert.equal(parsed.parsedItemsOmset, 831000);
  assert.equal(
    calcTotalOmsetFromBreakdown(
      parsed.detectedBreakdown,
      parsed.kuahVariants,
      parsed.mixSales,
      DEFAULT_PORTION_PRICES,
    ),
    831000,
  );

  // Pembayaran & selisih
  assert.equal(parsed.detectedPayments.itemSalesAmount, 831000);
  assert.equal(parsed.detectedPayments.printedDiscount, 12000);
  assert.equal(parsed.detectedPayments.totalOmset, 819000);
  assert.equal(parsed.detectedPayments.posCash, 361000);
  assert.equal(parsed.detectedPayments.qrBca, 352000);
  assert.equal(parsed.detectedPayments.tiktokGo, 106000);
  assert.equal(parsed.detectedPayments.cashValidationDiff, 0);

  // Bundling campuran: Double Ngeju (1B+1K Mozza) + Ngeju Ayam SMALL (1K Ayam + 1K Mozza)
  assert.deepEqual(parsed.detectedBreakdown.bundlingBreakdown, {
    mozza: {besar: 1, kecil: 2},
    ayam: {besar: 0, kecil: 1},
  });

  // Kemasan (aturan Besar=1, Kecil=1, Mix=1; Kuah -> Paper Bowl, bukan Paper Bag)
  assert.equal(calcPaperBagFromSales(parsed.detectedBreakdown, parsed.mixSales), 54);
  assert.equal(parsed.detectedBreakdown.kuah, 3);

  // Stok Cimol per varian (termasuk kuah, mix, dan bundling)
  assert.equal(parsed.detectedBreakdown.mozza.besar, 11);
  assert.equal(parsed.detectedBreakdown.mozza.kecil, 8);
  assert.equal(parsed.detectedBreakdown.ayam.besar, 1);
  assert.equal(parsed.detectedBreakdown.ayam.kecil, 6);
  assert.equal(parsed.detectedBreakdown.bojot.besar, 11);
  assert.equal(parsed.detectedBreakdown.bojot.kecil, 5);
  assert.equal(parsed.detectedBreakdown.beef.besar, 0);
  assert.equal(parsed.detectedBreakdown.beef.kecil, 3);

  // Tidak ada peringatan karena blok MODIFIER lengkap
  const issues = detectTruncatedOrMissingOcrItems(
    neat,
    parsed.subItems,
    parsed.kuahVariants,
    parsed.detectedPayments.itemSalesAmount ?? 0,
    parsed.parsedItemsOmset,
    parsed.totalItemSoldReceipt,
  );
  assert.deepEqual(issues, []);
});

test('26-0284 teks 1 baris menempel tanpa newline: raw & neatSalesOcrText identik (55 menu, 54 Bag, 3 Bowl, stok 89, issues [])', () => {
  const glued =
    'CIMOL BOJOT AA ALUN ALUN BEKASIJl. Pramuka No.59, RT.006/RW.00---Shift Report Settlement---OP : Jasirl4Sales Receipt : 32Total Customer : 32ReportNo : 26-0284First Login : 21-12-26 16:25:22Start : 21-12-26 16:57:26End : 21-12-26 23:27:11Category:BundlingDouble N 30.000 1 30.000gejuNgeju Ayam SMALL 20.000 1 20.000Total 2 50.000Category: Cimol AyamCIMOL AYAM PORSI BESAR 22.000 1 22.000CIMOL AYAM PORSI KECIL 11.000 5 55.000Total 6 77.000Category: Cimol BeefCIMOL BEEF PORSI KECIL 11.000 3 33.000Total 3 33.000Category: Cimol BojotCIMOL BOJOT PORSI BESAR 12.000 11 132.000CIMOL BOJOT PORSI KECIL 6.000 5 30.000Total 16 162.000Category: Cimol KuahCimol Ayam Kuah Keju 15.000 1 15.000CIMOL MOZARELLA KUAH KEJU 15.000 2 30.000Total 3 45.000Category: Cimol MixMIX AYAM BEEF 22.000 2 44.000MIX BOJOT BEEF 17.000 2 34.000MIX BOJOT MOZZA 17.000 2 34.000MIX MOZZA AYAM 22.000 1 22.000MIX MOZZA BEEF 22.000 2 44.000Total 9 178.000Category: Cimol MozzaCIMOL MOZZA PORSI BESAR 22.000 10 220.000CIMOL MOZZA PORSI KECIL 11.000 6 66.000Total 16 286.000---MODIFIER---Bumbu 1 2-Asin Pedas 1-Jagung Bakar 1Bumbu 2 2-Jagung Bakar 1-Asin Pedas 1Bumbu PORSI Besar 52-Balado 18-Barbeque 8-Ayam Bawang 6-Asin Pedas 14-Tidak Pakai Bumbu 1-Jagung Bakar 5Bumbu PORSI KECIL 34-Ayam Bawang 2-Jagung Bakar 1-Balado 12-Asin Pedas 14-Barbeque 5Double Ngeju Menu 1 1-Cimol Mozzarella PORSI Besar 1Double Ngeju Menu 2 1-Cimol Mozzarella PORSI KECIL 1Level Pedas 1 2-Lv 0 1-Lv 3 1Level Pedas 2 2-Lv 0 1-Lv 3 1Level Pedas PORSI Besar 31-Lv 0 7-Lv 2 11-Lv 3 1-Lv 1 11-Extra Pedas 1Level Pedas PORSI KECIL 19-Lv 0 1-Extra Pedas 1-Lv 2 1-Lv 1 16Ngeju Ayam SMALL Menu 1 1-Cimol Ayam PORSI KECIL 1Ngeju Ayam SMALL Menu 2 1-Cimol Mozzarella PORSI KECIL 1Toping Untuk PORSI Besar 53-Daun Jeruk 27-Bawang Putih Goreng 25-Tidak Pakai 1Toping 1 4-Daun Jeruk 2-Bawang Putih Goreng 2Toping 2 4-Daun Jeruk 2-Bawang Putih Goreng 2Toping Untuk PORSI KECIL 38-Bawang Putih Goreng 19-Daun Jeruk 19---SUMMARY SALES---ITEM SALES 831.000DISCOUNT BILL (12.000)GROSS SALES 819.000OMSET 819.000---METHOD OF PAYMENT---CASH 361.000QR BCA 352.000TIKTOK GO 106.000Total 819.000---JENIS PEMESANAN---TAKE AWAY 819.000Total 819.000---VOID---Void Bill 0Void Item 0Total 0Total Omset 819.000Total Qty Item Penjualan 55Total Settlement CASH 361.000Jumlah Uang 361.000Selisih Uang -0';

  for (const input of [glued, neatSalesOcrText(glued)]) {
    const parsed = parseSalesReceiptWithRules(input, parseReceiptFromText);
    assert.equal(
      parsed.subItems.reduce((sum, it) => sum + it.qty, 0),
      55,
    );
    assert.equal(parsed.totalItemSoldReceipt, 55);
    assert.equal(parsed.parsedItemsOmset, 831000);
    assert.equal(parsed.detectedPayments.itemSalesAmount, 831000);
    assert.equal(parsed.detectedPayments.printedDiscount, 12000);
    assert.equal(parsed.detectedPayments.totalOmset, 819000);
    assert.equal(parsed.detectedPayments.posCash, 361000);
    assert.equal(parsed.detectedPayments.qrBca, 352000);
    assert.equal(parsed.detectedPayments.tiktokGo, 106000);
    assert.equal(parsed.detectedPayments.cashValidationDiff, 0);
    assert.deepEqual(parsed.detectedBreakdown.bundlingBreakdown, {
      mozza: {besar: 1, kecil: 2},
      ayam: {besar: 0, kecil: 1},
    });
    assert.equal(calcPaperBagFromSales(parsed.detectedBreakdown, parsed.mixSales), 54);
    assert.equal(parsed.detectedBreakdown.kuah, 3);
    const issues = detectTruncatedOrMissingOcrItems(
      input,
      parsed.subItems,
      parsed.kuahVariants,
      parsed.detectedPayments.itemSalesAmount ?? 0,
      parsed.parsedItemsOmset,
      parsed.totalItemSoldReceipt,
    );
    assert.deepEqual(issues, []);
  }
});

test('26-0284 variasi format MODIFIER dari Apps Script /exec (sebaris spasi/titik-dua, wrap Double N/geju, header terpisah, multi-foto) tetap terbaca akurat', () => {
  const baseHeader = [
    'CIMOL BOJOT AA ALUN ALUN BEKASI',
    '---Shift Report Settlement---',
    'ReportNo : 26-0284',
    'Category:Bundling',
    'Double Ngeju 30.000 1 30.000',
    'Ngeju Ayam SMALL 20.000 1 20.000',
    'Total 2 50.000',
  ].join('\n');
  const baseFooter = [
    '---SUMMARY SALES---',
    'ITEM SALES 50.000',
    'OMSET 50.000',
    '---METHOD OF PAYMENT---',
    'CASH 50.000',
    'Total Qty Item Penjualan 2',
  ].join('\n');

  const modifierVariants = [
    [
      '---MODIFIER---',
      'Double Ngeju Menu 1 1 -Cimol Mozzarella PORSI Besar 1',
      'Double Ngeju Menu 2 1 -Cimol Mozzarella PORSI KECIL 1',
      'Ngeju Ayam SMALL Menu 1 1 -Cimol Ayam PORSI KECIL 1',
      'Ngeju Ayam SMALL Menu 2 1 -Cimol Mozzarella PORSI KECIL 1',
    ].join('\n'),
    [
      '---MODIFIER---',
      'Double Ngeju Menu 1: Cimol Mozzarella PORSI Besar 1',
      'Double Ngeju Menu 2: Cimol Mozzarella PORSI KECIL 1',
      'Ngeju Ayam SMALL Menu 1: Cimol Ayam PORSI KECIL 1',
      'Ngeju Ayam SMALL Menu 2: Cimol Mozzarella PORSI KECIL 1',
    ].join('\n'),
    [
      '---MODIFIER---',
      'Double Ngeju',
      'Menu 1 1',
      '-Cimol Mozzarella PORSI Besar 1',
      'Menu 2 1',
      '-Cimol Mozzarella PORSI KECIL 1',
      'Ngeju Ayam SMALL',
      'Menu 1 1',
      '-Cimol Ayam PORSI KECIL 1',
      'Menu 2 1',
      '-Cimol Mozzarella PORSI KECIL 1',
    ].join('\n'),
    [
      '---MODIFIER---',
      'Double N',
      'geju Menu 1 1',
      '-Cimol Mozzarella PORSI Besar 1',
      'Double N',
      'geju Menu 2 1',
      '-Cimol Mozzarella PORSI KECIL 1',
      'Ngeju Ay',
      'am SMALL Menu 1 1',
      '-Cimol Ayam PORSI KECIL 1',
      'Ngeju Ayam SMALL Menu 2 1',
      '-Cimol Mozzarella PORSI KECIL 1',
    ].join('\n'),
  ];

  for (const mod of modifierVariants) {
    const text = neatSalesOcrText(`${baseHeader}\n${mod}\n${baseFooter}`);
    const parsed = parseSalesReceiptWithRules(text, parseReceiptFromText);
    assert.deepEqual(parsed.detectedBreakdown.bundlingBreakdown, {
      mozza: {besar: 1, kecil: 2},
      ayam: {besar: 0, kecil: 1},
    });
    assert.equal(calcPaperBagFromSales(parsed.detectedBreakdown, parsed.mixSales), 4);
    const issues = detectTruncatedOrMissingOcrItems(
      text,
      parsed.subItems,
      parsed.kuahVariants,
      parsed.detectedPayments.itemSalesAmount ?? 0,
      parsed.parsedItemsOmset,
      parsed.totalItemSoldReceipt,
    );
    assert.deepEqual(issues, []);
  }
});

test('26-0286 tablet 5 foto: Ngeju Ayam BIG dipertahankan BIG & terhitung 1 Ayam Besar + 1 Mozza Besar, total 25 Bag & omset 382.500', () => {
  const raw260286 = `[Foto 1]
Pratinjau Settlement
RINGKASAN
X
----------Shift Report Settlement----------
OP : Jasir14
Sales Receipt : 23
Total Customer : 23
ReportNo : 26-0286
First Login : 23-12-26 15:23:02
Start : 23-12-26 15:23:18
End : 23-12-26 22:01:28
Category:Bundling
Ngeju Ayam BIG 40.000 1 40.000

[Foto 2]
Category:Bundling
Total 1 40.000
Category:Cimol Ayam
CIMOL AYAM PORSI BESAR 17.000 1 17.000
Total 1 17.000
Category:Cimol Bojot
CIMOL BOJOT PORSI BESAR 12.000 5 60.000
CIMOL BOJOT PORSI KECIL 6.000 4 24.000
Category:Cimol Mix

[Foto 3]
Total 9 84.000
Category:Cimol Mix
MIX BOJOT BEEF 18.000 1 18.000
MIX MOZZA AYAM 20.000 2 40.000
Total 3 58.000
Category:Cimol Mozza
CIMOL MOZZA PORSI BESAR 22.000 6 132.000
CIMOL MOZZA PORSI KECIL 13.000 4 52.000
Total 10 184.000
---MODIFIER---
Bumbu 1
-Asin Pedas 1

[Foto 4]
-Lv 2 1
-Lv 1 6
Ngeju Ayam BIG Menu 1 1
-Cimol Ayam Porsi Besar 1
Ngeju Ayam BIG Menu 2 1
-Cimol Mozzarella Porsi Besar 1
Toping Untuk Porsi Besar 27
-Tidak Pakai 2
-Daun Jeruk 13
-Bawang Putih Goreng 12
Topping 1 1

[Foto 5]
---SUMMARY SALES---
ITEM SALES 383.000
DISCOUNT BILL (500)
GROSS SALES 382.500
OMSET 382.500
---METHOD OF PAYMENT---
CASH 134.000
QR BCA 209.000
TIKTOK GO 39.500
Total 382.500
---JENIS PEMESANAN---
TAKE AWAY 382.500
Total 382.500`;

  const cleaned = neatSalesOcrText(raw260286);
  const parsed = parseSalesReceiptWithRules(cleaned, parseReceiptFromText);
  assert.equal(parsed.headerMeta?.reportNo, '26-0286');
  assert.equal(parsed.headerMeta?.operator, 'Jasir14');

  const bundlingItem = parsed.subItems.find((it) => it.category === 'bundling');
  assert.ok(bundlingItem);
  assert.match(bundlingItem!.name, /Ngeju Ayam BIG/i);
  assert.equal(bundlingItem!.size, 'besar');

  assert.deepEqual(parsed.detectedBreakdown.ayam, {besar: 2, kecil: 0});
  assert.deepEqual(parsed.detectedBreakdown.bojot, {besar: 5, kecil: 4});
  assert.deepEqual(parsed.detectedBreakdown.mozza, {besar: 7, kecil: 4});
  assert.deepEqual(parsed.detectedBreakdown.bundlingBreakdown, {
    ayam: {besar: 1, kecil: 0},
    mozza: {besar: 1, kecil: 0},
  });
  assert.equal(parsed.mixSales.bojotBeef, 1);
  assert.equal(parsed.mixSales.mozzaAyam, 2);
  assert.equal(calcPaperBagFromSales(parsed.detectedBreakdown, parsed.mixSales), 25);
  assert.equal(parsed.detectedPayments.totalOmset, 382500);
  assert.equal(parsed.detectedPayments.totalCash, 134000);
  assert.equal(parsed.detectedPayments.qrBca, 209000);
  assert.equal(parsed.detectedPayments.tiktokGo, 39500);
  assert.equal(parsed.detectedPayments.cashValidationDiff, 0);
});

test('26-0292: Double Ngeju default 1 Besar + 1 Kecil Mozzarella & Kuah impactsText menyertakan varian cimol (Mozza/Beef/Ayam)', () => {
  const full260292 = [
    'CIMOL BOJOT AA ALUN ALUN BEKASI',
    'Jl. Pramuka No.59, RT.006/RW.00',
    '---Shift Report Settlement---',
    'OP : Jasir14',
    'Sales Receipt : 38',
    'Total Customer : 38',
    'ReportNo : 26-0292',
    'First Login : -',
    'Start : 29-12-26 17:24:04',
    'End : 29-12-26 22:38:43',
    'Category:Bundling',
    'Double N 30.000 1 30.000',
    'geju',
    'Ngeju Ayam SMALL 20.000 2 40.000',
    'Ngeju Beef SMALL 20.000 2 40.000',
    'Total 5 110.000',
    'Category:Cimol Ayam',
    'BESAR 22.000 2 44.000',
    'KECIL 11.000 6 66.000',
    'Total 8 110.000',
    'Category:Cimol Beef',
    'KECIL 11.000 3 33.000',
    'Total 3 33.000',
    'Category:Cimol Bojot',
    'BESAR 12.000 1 12.000',
    'KECIL 6.000 12 72.000',
    'Total 13 84.000',
    'Category:Cimol Kuah',
    'Cimol Be 15.000 3 45.000',
    'ef Kuah Keju',
    'CIMOL MO 15.000 3 45.000',
    'ZARELLA KUAH KEJ',
    'Total 6 90.000',
    'Category:Cimol Mix',
    'MIX BOJOT AYAM 17.000 1 17.000',
    'MIX BOJOT MOZZA 17.000 5 85.000',
    'MIX MOZZA BEEF 22.000 1 22.000',
    'Total 7 124.000',
    'Category:Cimol Mozza',
    'BESAR 22.000 5 110.000',
    'KECIL 11.000 14 154.000',
    'Total 19 264.000',
    '---SUMMARY SALES---',
    'ITEM SALES 815.000',
    'DISCOUNT BILL (8.000)',
    'GROSS SALES 807.000',
    'OMSET 807.000',
    '---METHOD OF PAYMENT---',
    'CASH 304.000',
    'QR BCA 379.000',
    'TIKTOK GO 124.000',
    'Total 807.000',
    'Total Qty Item Penjualan 61',
    'Total Settlement Cash 304.000',
    'Jumlah Uang 304.000',
    'Selisih Uang -0',
  ].join('\n');

  // Tanpa blok MODIFIER, Double Ngeju tetap terhitung 1 Besar + 1 Kecil Mozzarella (+3 Mozza, +2 Bag)
  const neat = neatSalesOcrText(full260292);
  const parsed = parseSalesReceiptWithRules(neat, parseReceiptFromText);

  assert.equal(parsed.headerMeta?.reportNo, '26-0292');
  assert.equal(parsed.totalItemSoldReceipt, 61);
  assert.equal(parsed.parsedItemsOmset, 815000);
  assert.equal(parsed.detectedPayments.totalOmset, 807000);
  assert.equal(parsed.detectedPayments.cashValidationDiff, 0);

  // Double Ngeju (1B+1K Mozza) + Ngeju Ayam SMALL x2 (2K Ayam + 2K Mozza) + Ngeju Beef SMALL x2 (2K Beef + 2K Mozza)
  assert.deepEqual(parsed.detectedBreakdown.bundlingBreakdown, {
    mozza: {besar: 1, kecil: 5},
    ayam: {besar: 0, kecil: 2},
    beef: {besar: 0, kecil: 2},
  });
  assert.deepEqual(parsed.kuahVariants, {bojot: 0, mozza: 3, ayam: 0, beef: 3});
  assert.equal(calcPaperBagFromSales(parsed.detectedBreakdown, parsed.mixSales), 60);
  assert.equal(parsed.detectedBreakdown.kuah, 6);

  const doubleNgejuImpact = parsed.itemImpacts.find((it) => /double\s*ngeju/i.test(it.name));
  assert.equal(doubleNgejuImpact?.impactsText, '+3 Mozza, +2 Bag');

  const beefKuahImpact = parsed.itemImpacts.find((it) => /beef.*kuah/i.test(it.name));
  assert.equal(beefKuahImpact?.impactsText, '+3 Beef, +3 Kuah (Bowl)');

  const mozzaKuahImpact = parsed.itemImpacts.find((it) => /mozz?a.*kuah/i.test(it.name));
  assert.equal(mozzaKuahImpact?.impactsText, '+3 Mozza, +3 Kuah (Bowl)');

  // Dengan tambahan blok MODIFIER lengkap 26-0292
  const withMod260292 = full260292.replace(
    '---SUMMARY SALES---',
    [
      '---MODIFIER---',
      'Double Ngeju Menu 1 1',
      '-Cimol Mozzarella Porsi Besar 1',
      'Double Ngeju Menu 2 1',
      '-Cimol Mozzarella Porsi Kecil 1',
      'Ngeju Ayam SMALL Menu 1 2',
      '-Cimol Ayam Porsi Kecil 2',
      'Menu 2 2',
      '-Cimol Mozzarella Porsi Kecil 2',
      'Ngeju Beef SMALL Menu 1 2',
      '-Cimol Beef Porsi Kecil 2',
      'Menu 2 2',
      '-Cimol Mozzarella Porsi Kecil 2',
      '---SUMMARY SALES---',
    ].join('\n'),
  );
  const parsedWithMod = parseSalesReceiptWithRules(
    neatSalesOcrText(withMod260292),
    parseReceiptFromText,
  );
  assert.deepEqual(parsedWithMod.detectedBreakdown.bundlingBreakdown, {
    mozza: {besar: 1, kecil: 5},
    ayam: {besar: 0, kecil: 2},
    beef: {besar: 0, kecil: 2},
  });
  assert.equal(calcPaperBagFromSales(parsedWithMod.detectedBreakdown, parsedWithMod.mixSales), 60);

  // Kasus screenshot bug: Double Ngeju Menu 1 terpotong & Ngeju Ayam SMALL terpecah + Bumbu di antaranya
  // tidak boleh membocorkan +2 Ayam ke Double Ngeju (+1 Mozza, +2 Ayam, +3 Bag -> HARUS +3 Mozza, +2 Bag)
  const leakedMod260292 = full260292.replace(
    '---SUMMARY SALES---',
    [
      '---MODIFIER---',
      'Double Ngeju',
      'Menu 2 1',
      '-Cimol Mozzarella Porsi Kecil 1',
      'Ngeju Ayam SMALL',
      'Menu 1 2',
      '-Cimol Ayam Porsi Kecil 2',
      'Menu 2 2',
      '-Cimol Mozzarella Porsi Kecil 2',
      '---SUMMARY SALES---',
    ].join('\n'),
  );
  const parsedLeakedMod = parseSalesReceiptWithRules(
    neatSalesOcrText(leakedMod260292),
    parseReceiptFromText,
  );
  const fixedDoubleNgejuImpact = parsedLeakedMod.itemImpacts.find((it) =>
    /double\s*ngeju/i.test(it.name),
  );
  assert.equal(fixedDoubleNgejuImpact?.impactsText, '+3 Mozza, +2 Bag');
  assert.deepEqual(parsedLeakedMod.detectedBreakdown.bundlingBreakdown, {
    mozza: {besar: 1, kecil: 5},
    ayam: {besar: 0, kecil: 2},
    beef: {besar: 0, kecil: 2},
  });
  assert.equal(calcPaperBagFromSales(parsedLeakedMod.detectedBreakdown, parsedLeakedMod.mixSales), 60);

  // Sanitizer fallback: bila impactsText Double Ngeju/Creamy korup (berisi +Ayam atau +3 Bag) tetap diperbaiki
  const corruptedParsed = parseSalesReceiptWithRules(neat, parseReceiptFromText);
  const dnIdx = corruptedParsed.itemImpacts.findIndex((it) => /double\s*ngeju/i.test(it.name));
  assert.ok(dnIdx >= 0);
  corruptedParsed.itemImpacts[dnIdx] = {
    ...corruptedParsed.itemImpacts[dnIdx],
    impactsText: '+1 Mozza, +2 Ayam, +3 Bag',
  };
  const sanitizedCorrupted = sanitizeParsedReceiptResult(corruptedParsed, neat);
  assert.equal(sanitizedCorrupted.itemImpacts[dnIdx].impactsText, '+3 Mozza, +2 Bag');
});




