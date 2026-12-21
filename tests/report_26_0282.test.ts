import assert from 'node:assert/strict';
import {
  DEFAULT_PORTION_PRICES,
  EMPTY_STOCK,
  breakdownWithKuahToTotals,
  calcPaperBagFromSales,
  calcTotalOmsetFromBreakdown,
  computePaymentMetrics,
  computeSalesReconciliation,
  detectTruncatedOrMissingOcrItems,
  getVarianceItems,
  mergeWrappedOcrMenuLines,
  normalizeDretailKuahItemName,
  parseSalesReceiptWithRules,
  preprocessDretailByReportNo,
  sumCimolVariantStock,
  sumKuahVariants,
} from '../src/constants/categories';
import {parseReceiptFromText} from '../src/utils/receiptParser';

// Baseline tanpa OCR yang sudah tervalidasi (OP Jasir14, Cimol Bojot AA Alun Alun Bekasi)
const BASELINE_OLD_STOCK = {
  ...EMPTY_STOCK,
  mozza: 111,
  ayam: 24,
  beef: 15,
};
const BASELINE_PAPER_BAG_OLD = 196;
const BASELINE_PAPER_BOWL_OLD = 33;

const BASELINE_26_0282_OCR = `------------Shift Report Settlement------------
OP : Jasir14
Sales Receipt : 22
Total Customer : 22
ReportNo : 26-0282
First Login : 19-12-26 17:13:19
Start : 19-12-26 17:14:39
End : 19-12-26 22:20:37
--------------------------------------------
Category:Cimol Ayam
CIMOL AYAM PORSI BESAR  22.000  1  22.000
CIMOL AYAM PORSI KECIL  11.000  3  33.000
Total  4  55.000

RINGKASAN
Pratinjau Settlement
Category:Cimol Ayam
CIMOL AYAM PORSI BESAR
22.000
1
22.000
CIMOL AYAM PORSI KECIL
11.000
3
33.000
Total
4
55.000
Category:Cimol Beef
CIMOL BEEF PORSI BESAR
22.000
4
88.000
CIMOL BEEF PORSI KECIL
11.000
1
11.000
Total
5
99.000
Category:Cimol Kuah
Cimol Ayam Kuah Keju
15.000
1
15.000
Cimol Beef Kuah Keju
15.000
3
45.000
CIMOL MOZARELLA KUAH KEJU-
15.000
6
90.000
Total
10
150.000

RINGKASAN
Cimol Ayam Kuah Keju
15.000
1
15.000
Cimol Beef Kuah Keju
15.000
3
45.000
CIMOL MOZARELLA KUAH KEJU
15.000
6
90.000
Total
10
150.000
------------------------------------------------------------
Category:Cimol Mix
MIX MOZZA BEEF
22.000
1
22.000
Total
1
22.000
------------------------------------------------------------
Category:Cimol Mozza
CIMOL MOZZA PORSI BESAR
22.000
4
88.000
CIMOL MOZZA PORSI KECIL
11.000
3
33.000
Total
7
121.000
------------------------------------------------------------
--------------------MODIFIER--------------------
Dumbu Porci Bocor
21
----------------SUMMARY SALES--------------------
ITEM SALES
447.000
GROSS SALES
447.000
OMSET
447.000
----------------METHOD OF PAYMENT--------------------
CASH
74.000
QR BCA
373.000
Total
447.000
----------------JENIS PEMESANAN--------------------
TAKE AWAY
447.000
Total
447.000`;

const BASELINE_26_0282_MULTI_PHOTO_TYPO = `[Foto 1]
ReportNo : 26-0282
Category:Cimol Ayam
CIMOL AY
AM PORSI BESAR   22.000   1   22.000
CIMOL AYAM  PORSI KECIL  11.000  3  33.000
Total 4 55.000
Category:Cimol Beef
CIMOL BE
EF PORSI BESAR  22.000  4  88.000
CIMOL BE
EF PORSI KECIL  11.000  1  11.000
Total 5 99.000
[Foto 2]
ReportNo : 26-028Z
Category:Cimol Kuah
Cimol Ayam Kuah Keju
15.000
1
15.000
Cimol Beef Kuah Keju
15.000
3
45.000
ZARELLA KUAH KEJ-
15.000
6
90.000
Total
10
150.000
Category:Cimol Mix
MIX MOZ
ZA BEEF-
22.000
1
22.000
Total
1
22.000
[Foto 3]
ReportNo : 26-O282
Category:Cimol Mix
MOZZA MIX BEEF
22.000
1
22.000
Total
1
22.000
Category:Cimol Mozza
CIMOL MO
ZZA PORSI BESAR  22.000  4  88.000
CIMOL MO
ZZA PORSI KECIL  11.000  3  33.000
Total 7 121.000
RINGKASAN
MIX MOZZA BEEF
22.000
3
66.000
---MODIFIER---
Dumbu Porci Bocor 21
---SUMMARY SALES---
ITEM SALES 447.000
GROSS SALES 447.000
OMSET 447.000
---METHOD OF PAYMENT---
CASH 74.000
QR BCA 373.000
Total 447.000`;

const DISCREPANCY_MIX3_VS_447 = BASELINE_26_0282_OCR.replace(
  'Category:Cimol Mix\nMIX MOZZA BEEF\n22.000\n1\n22.000\nTotal\n1\n22.000',
  'Category:Cimol Mix\nMIX MOZZA BEEF\n22.000\n3\n66.000\nTotal\n3\n66.000',
);

const MIX_NOISY_ROW_WITH_TOTAL_1 = `ReportNo : 26-0282
Category:Cimol Ayam
CIMOL AYAM PORSI BESAR 22.000 1 22.000
CIMOL AYAM PORSI KECIL 11.000 3 33.000
Total 4 55.000
Category:Cimol Beef
CIMOL BEEF PORSI BESAR 22.000 4 88.000
CIMOL BEEF PORSI KECIL 11.000 1 11.000
Total 5 99.000
Category:Cimol Kuah
Cimol Ayam Kuah Keju 15.000 1 15.000
Cimol Beef Kuah Keju 15.000 3 45.000
CIMOL MOZARELLA KUAH KEJU 15.000 6 90.000
Total 10 150.000
Category:Cimol Mix
MIX MOZZA BEEF 22.000 3 66.000
Total 1 22.000
Category:Cimol Mozza
CIMOL MOZZA PORSI BESAR 22.000 4 88.000
CIMOL MOZZA PORSI KECIL 11.000 3 33.000
Total 7 121.000
---SUMMARY SALES---
ITEM SALES 447.000
GROSS SALES 447.000
OMSET 447.000`;

const FIXTURE_26_0280 = `[Foto 1]
ReportNo : 26-0280
Category:Cimol Ayam
CIMOL AYAM PORSI BESAR 22.000 2 44.000
Total 2 44.000
Category:Cimol Beef
CIMOL BEEF PORSI KECIL 11.000 1 11.000
Total 1 11.000
Category:Cimol Bojot
CIMOL BOJOT PORSI BESAR 20.000 7 140.000
CIMOL BOJOT PORSI KECIL 10.000 3 30.000
Total 10 170.000
[Foto 2]
ReportNo : 26-0280
Category:Cimol Bojot
CIMOL BOJOT PORSI BESAR 20.000 7 140.000
CIMOL BOJOT PORSI KECIL 10.000 3 30.000
Total 10 170.000
Category:Cimol Mix
MIX AYAM BEEF 22.000 1 22.000
MIX MOZZA BEEF 22.000 3 66.000
Total 4 88.000
Category:Cimol Mozza
CIMOL MOZZA PORSI BESAR 22.000 7 154.000
CIMOL MOZZA PORSI KECIL 11.000 5 55.000
Total 12 209.000
---MODIFIER---
Bumbu Porsi Besar 16
---SUMMARY SALES---
ITEM SALES 522.000
DISCOUNT BILL 7.400
GROSS SALES 522.000
OMSET 514.600`;

function assertMatchesBaseline260282(label: string, text: string) {
  const groups = preprocessDretailByReportNo(text);
  assert.equal(groups.length, 1, `${label}: must collapse into 1 ReportNo group`);
  const stitched = groups[0];
  assert.ok(!/\bRINGKASAN\b/i.test(stitched), `${label}: RINGKASAN must be stripped`);
  assert.ok(!/\bTAKE AWAY\b/i.test(stitched), `${label}: TAKE AWAY must be ignored`);

  const parsed = parseSalesReceiptWithRules(text, parseReceiptFromText);
  const parsedAgain = parseSalesReceiptWithRules(text, parseReceiptFromText);
  assert.deepEqual(parsed.detectedBreakdown, parsedAgain.detectedBreakdown, `${label}: idempotent`);
  assert.deepEqual(parsed.mixSales, parsedAgain.mixSales, `${label}: mix idempotent`);
  assert.equal(Boolean(parsed.soData?.detected), false, `${label}: must NOT trigger SO Lama overwrite`);

  assert.deepEqual(parsed.detectedBreakdown.ayam, {besar: 1, kecil: 3}, `${label}: Ayam`);
  assert.deepEqual(parsed.detectedBreakdown.beef, {besar: 4, kecil: 1}, `${label}: Beef`);
  assert.deepEqual(parsed.detectedBreakdown.mozza, {besar: 4, kecil: 3}, `${label}: Mozza`);
  assert.deepEqual(parsed.detectedBreakdown.bojot, {besar: 0, kecil: 0}, `${label}: Bojot`);
  assert.deepEqual(parsed.kuahVariants, {bojot: 0, mozza: 6, ayam: 1, beef: 3}, `${label}: Kuah`);
  assert.equal(sumKuahVariants(parsed.kuahVariants), 10, `${label}: Kuah = 10`);
  assert.equal(parsed.mixSales.mozzaBeef, 1, `${label}: Mix Mozza Beef MUST be 1 (not 3)`);
  assert.ok(
    !parsed.subItems.some((it) => /ringkasan|dumbu|bumbu|take\s*away/i.test(it.name)),
    `${label}: no modifier/ringkasan/order-type leaks`,
  );

  const sales = breakdownWithKuahToTotals(
    parsed.detectedBreakdown,
    parsed.kuahVariants,
    parsed.mixSales,
  );
  // Bandingkan tepat dengan baseline manual tervalidasi
  assert.equal(sales.mozza, 18, `${label}: Mozza pakai 18 (11 reg + 1 mix + 6 kuah)`);
  assert.equal(sales.ayam, 6, `${label}: Ayam pakai 6 (5 reg + 1 kuah)`);
  assert.equal(sales.beef, 13, `${label}: Beef pakai 13 (9 reg + 1 mix + 3 kuah)`);
  assert.equal(sales.kuah, 10, `${label}: Kuah 10`);
  assert.equal(sales.frozen, 0, `${label}: Frozen 0`);

  const recon = computeSalesReconciliation(
    parsed.detectedBreakdown,
    parsed.kuahVariants,
    parsed.mixSales,
  );
  assert.equal(recon.regPortions, 16);
  assert.equal(recon.regStock, 25);
  assert.equal(recon.mixPortions, 1);
  assert.equal(recon.mixStock, 2);
  assert.equal(recon.totalCimolPortions, 27, `${label}: 27 total porsi`);
  assert.equal(recon.totalCimolStock, 37, `${label}: 37 total stok`);
  assert.equal(recon.internalStockDiff, 0);
  assert.equal(recon.paperBagAuto, 17, `${label}: Paper Bag 17 (16 reg + 1 mix)`);
  assert.equal(recon.paperBowlAuto, 10, `${label}: Paper Bowl 10`);

  // Verify Frozen & Air Mineral 600 ML excluded from Paper Bag
  assert.equal(
    calcPaperBagFromSales(
      {...parsed.detectedBreakdown, frozen: 2, airMineral: 3},
      parsed.mixSales,
    ),
    17,
    `${label}: Frozen & Air Mineral excluded from Paper Bag`,
  );

  // Verify Stock Tersisa & Selisih 0 (Stok Pas) against baseline Lama
  const available = {
    ...EMPTY_STOCK,
    mozza: BASELINE_OLD_STOCK.mozza - sales.mozza,
    ayam: BASELINE_OLD_STOCK.ayam - sales.ayam,
    beef: BASELINE_OLD_STOCK.beef - sales.beef,
    kuah: 0,
    frozen: 0,
    airMineral: 0,
  };
  assert.equal(available.mozza, 93, `${label}: Sisa Mozza 93`);
  assert.equal(available.ayam, 18, `${label}: Sisa Ayam 18`);
  assert.equal(available.beef, 2, `${label}: Sisa Beef 2`);
  assert.equal(sumCimolVariantStock(available), 113, `${label}: Sisa Cimol 113`);

  const paperBag = {
    old: BASELINE_PAPER_BAG_OLD,
    baseOld: BASELINE_PAPER_BAG_OLD,
    addedNew: 0,
    used: recon.paperBagAuto,
    available: BASELINE_PAPER_BAG_OLD - recon.paperBagAuto,
  };
  assert.equal(paperBag.available, 179, `${label}: Sisa Paper Bag 179`);

  const paperBowl = {
    old: BASELINE_PAPER_BOWL_OLD,
    baseOld: BASELINE_PAPER_BOWL_OLD,
    addedNew: 0,
    used: recon.paperBowlAuto,
    available: BASELINE_PAPER_BOWL_OLD - recon.paperBowlAuto,
  };
  assert.equal(paperBowl.available, 23, `${label}: Sisa Paper Bowl 23`);

  const variances = getVarianceItems(BASELINE_OLD_STOCK, sales, available, paperBag, {
    paperBowl,
    bumbuKaldu: {baseOld: 0, addedNew: 0, old: 0, used: 0, available: 0},
    bumbuKejuPedas: {baseOld: 0, addedNew: 0, old: 0, used: 0, available: 0},
    chiliOil: {baseOld: 0, addedNew: 0, old: 0, used: 0, available: 0},
    pilusCikur: {baseOld: 0, addedNew: 0, old: 0, used: 0, available: 0},
    sendok: {baseOld: 0, addedNew: 0, old: 0, used: 0, available: 0},
  });
  assert.equal(variances.length, 0, `${label}: Selisih 0 (Stok Pas)`);

  assert.equal(parsed.parsedItemsOmset, 447000);
  assert.equal(parsed.detectedPayments.grossSales, 447000);
  assert.equal(
    calcTotalOmsetFromBreakdown(
      parsed.detectedBreakdown,
      parsed.kuahVariants,
      parsed.mixSales,
      DEFAULT_PORTION_PRICES,
    ),
    447000,
  );
  console.log(
    `PASS ${label}: 27 porsi = 37 stok (Sisa 113), Mix 1 (2 stok), Bag 17 (Sisa 179), Bowl 10 (Sisa 23), Selisih 0`,
  );
}

// 1. Standard baseline OCR vs manual baseline
assertMatchesBaseline260282('26-0282 baseline (standard)', BASELINE_26_0282_OCR);

// 2. Multi-photo ReportNo OCR typos (26-0282 / 26-028Z / 26-O282) + wrapped lines + RINGKASAN Mix 3
assertMatchesBaseline260282(
  '26-0282 baseline (multi-photo ReportNo typo + wrapped + RINGKASAN)',
  BASELINE_26_0282_MULTI_PHOTO_TYPO,
);

// 3. Noisy Mix row (qty 3 / 66.000) overridden by printed Category Total (1 / 22.000)
assertMatchesBaseline260282(
  '26-0282 baseline (noisy Mix row reconciled to Total 1)',
  MIX_NOISY_ROW_WITH_TOTAL_1,
);

// 4. Discrepancy warning case: OCR Mix=3 (491.000) vs printed ITEM SALES=447.000
const discrepancy = parseSalesReceiptWithRules(DISCREPANCY_MIX3_VS_447, parseReceiptFromText);
assert.notEqual(
  discrepancy.parsedItemsOmset,
  discrepancy.detectedPayments.grossSales,
  'Discrepancy between parsedItemsOmset (491.000) and ITEM SALES (447.000) must be flagged',
);
console.log(
  `PASS discrepancy detection: parsedItemsOmset=${discrepancy.parsedItemsOmset} vs ITEM SALES=${discrepancy.detectedPayments.grossSales}`,
);

// 5. Direct wrapped-line normalization unit check
const merged = mergeWrappedOcrMenuLines(
  'CIMOL AY\nAM PORSI BESAR\nCIMOL BE\nEF\nCIMOL MO\nZZA\nMIX MOZ\nZA BEEF-\nZARELLA KUAH KEJ-\nCIMOL   MOZZA   KECIL',
);
assert.ok(merged.includes('CIMOL AYAM PORSI BESAR'));
assert.ok(merged.includes('CIMOL BEEF'));
assert.ok(merged.includes('CIMOL MOZZA'));
assert.ok(merged.includes('MIX MOZZA BEEF'));
assert.ok(merged.includes('MOZARELLA KUAH KEJU'));
assert.ok(!merged.includes('  '));
console.log('PASS mergeWrappedOcrMenuLines');

// 6. ReportNo 26-0280 regression check
const r280 = parseSalesReceiptWithRules(FIXTURE_26_0280, parseReceiptFromText);
assert.deepEqual(r280.detectedBreakdown.bojot, {besar: 7, kecil: 3});
assert.deepEqual(r280.detectedBreakdown.mozza, {besar: 7, kecil: 5});
assert.deepEqual(r280.detectedBreakdown.ayam, {besar: 2, kecil: 0});
assert.deepEqual(r280.detectedBreakdown.beef, {besar: 0, kecil: 1});
assert.equal(r280.detectedBreakdown.kuah, 0);
assert.equal(r280.mixSales.ayamBeef, 1);
assert.equal(r280.mixSales.mozzaBeef, 3);
assert.equal(r280.parsedItemsOmset, 522000);
console.log('PASS 26-0280 regression');

// 7. Empty input safety
const rEmpty = parseSalesReceiptWithRules('', parseReceiptFromText);
assert.equal(rEmpty.subItems.length, 0);
console.log('PASS empty input safety');

// 8. Truncated Kuah names ("CIMOL Be", "CIMOL MOZZA" without KUAH) + recovery of missing Cimol Ayam Kuah Keju from RINGKASAN (ReportNo 26-0282, 491.000)
const KUAH_TRUNCATED_RINGKASAN_RECOVERY = `ReportNo : 26-0282
Category:Cimol Ayam
CIMOL AYAM PORSI BESAR 22.000 1 22.000
CIMOL AYAM PORSI KECIL 11.000 3 33.000
Total 4 55.000
Category:Cimol Beef
CIMOL BEEF PORSI BESAR 22.000 4 88.000
CIMOL BEEF PORSI KECIL 11.000 1 11.000
Total 5 99.000
Category:Cimol Kuah
CIMOL Be
15.000
3
45.000
CIMOL MOZZA
15.000
6
90.000
Total
10
150.000

RINGKASAN
Cimol Ayam Kuah Keju
15.000
1
15.000
Cimol Beef Kuah Keju
15.000
3
45.000
CIMOL MOZARELLA KUAH KEJU
15.000
6
90.000
Total
10
150.000
Category:Cimol Mix
MIX MOZZA BEEF 22.000 3 66.000
Total 3 66.000
Category:Cimol Mozza
CIMOL MOZZA PORSI BESAR 22.000 4 88.000
CIMOL MOZZA PORSI KECIL 11.000 3 33.000
Total 7 121.000
---SUMMARY SALES---
ITEM SALES 491.000
GROSS SALES 491.000
OMSET 491.000`;

const rKuahRec = parseSalesReceiptWithRules(
  KUAH_TRUNCATED_RINGKASAN_RECOVERY,
  parseReceiptFromText,
);
assert.deepEqual(rKuahRec.kuahVariants, {bojot: 0, mozza: 6, ayam: 1, beef: 3});
assert.equal(sumKuahVariants(rKuahRec.kuahVariants), 10);
assert.equal(rKuahRec.parsedItemsOmset, 491000);
assert.equal(rKuahRec.detectedPayments.grossSales, 491000);
assert.equal(rKuahRec.detectedBreakdown.mozza.kecil, 3, 'No phantom dry mozza from Kuah');
assert.ok(
  rKuahRec.subItems.some((it) => it.category === 'kuah' && /Cimol Ayam Kuah Keju/i.test(it.name) && it.qty === 1),
  'Must recover Cimol Ayam Kuah Keju x1',
);
assert.ok(
  rKuahRec.subItems.some((it) => it.category === 'kuah' && /Cimol Beef Kuah Keju/i.test(it.name) && it.qty === 3),
  'Must normalize CIMOL Be -> Cimol Beef Kuah Keju x3',
);
assert.ok(
  rKuahRec.subItems.some((it) => it.category === 'kuah' && /Cimol Mozzarella Kuah Keju/i.test(it.name) && it.qty === 6),
  'Must normalize CIMOL MOZZA -> Cimol Mozzarella Kuah Keju x6',
);
const reconRec = computeSalesReconciliation(
  rKuahRec.detectedBreakdown,
  rKuahRec.kuahVariants,
  rKuahRec.mixSales,
);
assert.equal(reconRec.totalCimolPortions, 29);
assert.equal(reconRec.paperBowlAuto, 10);
console.log('PASS 26-0282 truncated Kuah + RINGKASAN recovery (29 porsi, Bowl 10, Rp 491.000)');

// 9. Truncated Kuah-only block with × notation and missing label (no phantom dry Mozza)
const KUAH_CROSS_NOTATION = `ReportNo : 26-0282
Category:Cimol Kuah
Cimol Ayam Kuah Keju ×1 15.000
CIMOL Be ×3 45.000
CIMOL MOZZA ×6
Total 10 150.000
---SUMMARY SALES---
ITEM SALES 150.000`;
const rCross = parseSalesReceiptWithRules(KUAH_CROSS_NOTATION, parseReceiptFromText);
assert.deepEqual(rCross.kuahVariants, {bojot: 0, mozza: 6, ayam: 1, beef: 3});
assert.equal(rCross.detectedBreakdown.mozza.kecil, 0, 'No phantom dry mozza from CIMOL MOZZA ×6');
assert.equal(rCross.parsedItemsOmset, 150000);
console.log('PASS Kuah × notation & missing KUAH label normalization');

// 10. True missing Cimol Ayam Kuah Keju (-1 / Rp 15.000): detectTruncatedOrMissingOcrItems flags quick-fix
const KUAH_MISSING_AYAM_TRUE = `ReportNo : 26-0282
Category:Cimol Ayam
CIMOL AYAM PORSI BESAR 22.000 1 22.000
CIMOL AYAM PORSI KECIL 11.000 3 33.000
Total 4 55.000
Category:Cimol Beef
CIMOL BEEF PORSI BESAR 22.000 4 88.000
CIMOL BEEF PORSI KECIL 11.000 1 11.000
Total 5 99.000
Category:Cimol Kuah
CIMOL Be 15.000 3 45.000
CIMOL MOZZA 15.000 6 90.000
Total 10 150.000
Category:Cimol Mix
MIX MOZZA BEEF 22.000 3 66.000
Total 3 66.000
Category:Cimol Mozza
CIMOL MOZZA PORSI BESAR 22.000 4 88.000
CIMOL MOZZA PORSI KECIL 11.000 3 33.000
Total 7 121.000
---SUMMARY SALES---
ITEM SALES 491.000`;
const rMiss = parseSalesReceiptWithRules(KUAH_MISSING_AYAM_TRUE, parseReceiptFromText);
assert.equal(sumKuahVariants(rMiss.kuahVariants), 9);
assert.equal(rMiss.parsedItemsOmset, 476000);
assert.equal(rMiss.detectedPayments.grossSales, 491000);
const missIssues = detectTruncatedOrMissingOcrItems(
  KUAH_MISSING_AYAM_TRUE,
  rMiss.subItems,
  rMiss.kuahVariants,
  rMiss.detectedPayments.grossSales,
  rMiss.parsedItemsOmset,
  29,
);
assert.ok(
  missIssues.some((x) => x.kind === 'missing_kuah' && x.suggestedKuahVariant === 'ayam' && x.suggestedQty === 1),
  'Must suggest +1 Kuah Ayam quick fix when Bowl=9 and totalMenu=476.000 vs ITEM SALES=491.000',
);
assert.ok(
  missIssues.some((x) => x.kind === 'truncated_name' && /CIMOL Be/i.test(x.rawName)),
  'Must list truncated CIMOL Be line',
);
assert.ok(
  missIssues.some((x) => x.kind === 'truncated_name' && /CIMOL MOZZA/i.test(x.rawName)),
  'Must list CIMOL MOZZA line missing KUAH label',
);
assert.equal(normalizeDretailKuahItemName('CIMOL Be', 15000).name, 'Cimol Beef Kuah Keju');
assert.equal(normalizeDretailKuahItemName('CIMOL MOZZA', 15000).name, 'Cimol Mozzarella Kuah Keju');
console.log('PASS missing Kuah Ayam (-1 / Rp 15.000) diagnostic & quick-fix suggestion');

// 11. Narrow-paper Dretail 2-line wrap (tail after price/qty/total) — previously yielded Bowl 4, 16 porsi / 19 stok, Rp 324.000, BESARZZA
const NARROW_PAPER_26_0282 = `ReportNo : 26-0282
Category:Cimol Ayam
CIMOL AY 22.000 1 22.000
AM PORSI BESAR
CIMOL AY 11.000 3 33.000
AM PORSI KECIL
Total 4 55.000
Category:Cimol Beef
CIMOL BE 22.000 4 88.000
EF PORSI BESAR
CIMOL BE 11.000 1 11.000
EF PORSI KECIL
Total 5 99.000
Category:Cimol Kuah
Cimol Ay 15.000 1 15.000
am Kuah Keju
Cimol Be 15.000 3 45.000
ef Kuah Keju
CIMOL MO 15.000 6 90.000
ZARELLA KUAH KEJU
Total 10 150.000
Category:Cimol Mix
MIX MOZZ 22.000 3 66.000
A BEEF
Total 3 66.000
Category:Cimol Mozza
CIMOL MO 22.000 4 88.000
ZZA PORSI BESAR
CIMOL MO 11.000 3 33.000
ZZA PORSI KECIL
Total 7 121.000
---SUMMARY SALES---
ITEM SALES 491.000
GROSS SALES 491.000
OMSET 491.000`;

const rNarrowGroups = preprocessDretailByReportNo(NARROW_PAPER_26_0282);
assert.equal(rNarrowGroups.length, 1);
assert.ok(!/BESARZZA/i.test(rNarrowGroups[0]), 'Must NOT glue BESARZZA artifact');
assert.ok(!/MIX MOZZA A BEEF/i.test(rNarrowGroups[0]), 'Must NOT duplicate A in MIX MOZZA BEEF');

const rNarrow = parseSalesReceiptWithRules(NARROW_PAPER_26_0282, parseReceiptFromText);
assert.deepEqual(rNarrow.detectedBreakdown.ayam, {besar: 1, kecil: 3}, 'Narrow Ayam 1B+3K');
assert.deepEqual(rNarrow.detectedBreakdown.beef, {besar: 4, kecil: 1}, 'Narrow Beef 4B+1K');
assert.deepEqual(rNarrow.detectedBreakdown.mozza, {besar: 4, kecil: 3}, 'Narrow Mozza 4B+3K');
assert.deepEqual(rNarrow.kuahVariants, {bojot: 0, mozza: 6, ayam: 1, beef: 3}, 'Narrow Kuah 1+3+6=10');
assert.equal(rNarrow.mixSales.mozzaBeef, 3, 'Narrow Mix 3');
assert.equal(rNarrow.parsedItemsOmset, 491000, 'Narrow omset must equal 491.000');
assert.equal(rNarrow.detectedPayments.grossSales, 491000);
assert.ok(
  !rNarrow.subItems.some((it) => /BESARZZA/i.test(it.name)),
  'No BESARZZA in parsed subItems',
);
const reconNarrow = computeSalesReconciliation(
  rNarrow.detectedBreakdown,
  rNarrow.kuahVariants,
  rNarrow.mixSales,
);
assert.equal(reconNarrow.totalCimolPortions, 29, 'Narrow total 29 porsi');
assert.equal(reconNarrow.totalCimolStock, 41, 'Narrow total 41 stok');
assert.equal(reconNarrow.paperBowlAuto, 10, 'Narrow Bowl 10');
const narrowIssues = detectTruncatedOrMissingOcrItems(
  NARROW_PAPER_26_0282,
  rNarrow.subItems,
  rNarrow.kuahVariants,
  rNarrow.detectedPayments.grossSales,
  rNarrow.parsedItemsOmset,
  29,
);
assert.ok(
  !narrowIssues.some((x) => x.kind === 'missing_kuah'),
  'Must NOT emit false Kategori Kuah kurang warning when Bowl=10 (1+3+6)',
);
assert.ok(
  !narrowIssues.some((x) => x.kind === 'unparsed_line'),
  'Must NOT emit false category deficit warning when all categories match Total',
);
console.log('PASS narrow-paper 2-line wrap (29 porsi, 41 stok, Bowl 10, Rp 491.000, zero BESARZZA / false warnings)');

// 12. mergeWrappedOcrMenuLines regression: MO must not be dropped, BESARZZA stripped
const mergedMo = mergeWrappedOcrMenuLines('CIMOL MO\nZZA PORSI BESAR\nCIMOL MOZZA PORSI BESARZZA');
assert.ok(mergedMo.includes('CIMOL MOZZA PORSI BESAR'), 'MO must NOT be dropped when joining CIMOL MO + ZZA');
assert.ok(!/BESARZZA/i.test(mergedMo), 'BESARZZA artifact must be stripped');
console.log('PASS mergeWrappedOcrMenuLines MO-preserve & BESARZZA strip');

// 13. True regular/Mix category deficit detection (e.g. Mozza & Mix missing rows, Rp 324.000 vs 491.000)
const REGULAR_AND_MIX_DEFICIT = `ReportNo : 26-0282
Category:Cimol Ayam
CIMOL AYAM PORSI BESAR 22.000 1 22.000
CIMOL AYAM PORSI KECIL 11.000 3 33.000
Total 4 55.000
Category:Cimol Beef
CIMOL BEEF PORSI BESAR 22.000 4 88.000
CIMOL BEEF PORSI KECIL 11.000 1 11.000
Total 5 99.000
Category:Cimol Kuah
Cimol Ayam Kuah Keju 15.000 1 15.000
Cimol Beef Kuah Keju 15.000 3 45.000
CIMOL MOZARELLA KUAH KEJU 15.000 6 90.000
Total 10 150.000
Category:Cimol Mix
Total 3 66.000
Category:Cimol Mozza
CIMOL MOZZA PORSI BESAR 22.000 4 88.000
Total 7 121.000
---SUMMARY SALES---
ITEM SALES 491.000`;
const rDef = parseSalesReceiptWithRules(REGULAR_AND_MIX_DEFICIT, parseReceiptFromText);
assert.equal(rDef.detectedPayments.grossSales, 491000);
const defIssues = detectTruncatedOrMissingOcrItems(
  REGULAR_AND_MIX_DEFICIT,
  rDef.subItems,
  rDef.kuahVariants,
  rDef.detectedPayments.grossSales,
  rDef.parsedItemsOmset,
  29,
);
assert.ok(
  defIssues.some((x) => x.kind === 'unparsed_line' && x.id === 'cat-deficit-mix'),
  'Must emit unparsed_line deficit for missing Mix category rows',
);
assert.ok(
  defIssues.some((x) => x.kind === 'unparsed_line' && x.id === 'cat-deficit-mozza'),
  'Must emit unparsed_line deficit for missing Mozza category rows',
);
console.log('PASS regular/Mix category deficit detection (unparsed_line)');

// 14. Two-line wrapped Shift Report Settlement items (6 patterns) + Payment Check + Cash Out GAS
const SHIFT_REPORT_WRAPPED_AND_CASHOUT = `------------Shift Report Settlement------------
OP : Kasir Shift 1
ReportNo : 26-0301
Category:Cimol Ayam
CIMOL AY 22.000 1 22.000
AM PORSI BESAR
Total 1 22.000
Category:Cimol Bojot
CIMOL BO 12.000 8 96.000
JOT PORSI BESAR
Total 8 96.000
Category:Cimol Mozza
CIMOL MO 22.000 7 154.000
ZZA PORSI BESAR
Total 7 154.000
Category:Cimol Beef
CIMOL BE 11.000 1 11.000
EF PORSI KECIL
Total 1 11.000
Category:Cimol Mix
MIX BOJO 17.000 2 34.000
T BEEF
MIX MOZZ 22.000 2 44.000
A AYAM
Total 4 78.000
----------------SUMMARY SALES--------------------
ITEM SALES 584.000
DISCOUNT BILL 15.000
GROSS SALES 584.000
OMSET 584.000
----------------METHOD OF PAYMENT--------------------
CASH 137.000
QR BCA 368.000
TIKTOK GO 79.000
Total 584.000
----------------CASH MANAGEMENT--------------------
Cash Out 22.000 GAS
Total Settlement Cash 115.000`;

const merged6Patterns = mergeWrappedOcrMenuLines(
  [
    'CIMOL AY 22.000 1 22.000',
    'AM PORSI BESAR',
    'CIMOL BO 12.000 8 96.000',
    'JOT PORSI BESAR',
    'CIMOL MO 22.000 7 154.000',
    'ZZA PORSI BESAR',
    'CIMOL BE 11.000 1 11.000',
    'EF PORSI KECIL',
    'MIX BOJO 17.000 2 34.000',
    'T BEEF',
    'MIX MOZZ 22.000 2 44.000',
    'A AYAM',
  ].join('\n'),
);
assert.ok(merged6Patterns.includes('CIMOL AYAM PORSI BESAR 22.000 1 22.000'), 'Join AY+AM PORSI BESAR');
assert.ok(merged6Patterns.includes('CIMOL BOJOT PORSI BESAR 12.000 8 96.000'), 'Join BO+JOT PORSI BESAR');
assert.ok(merged6Patterns.includes('CIMOL MOZZA PORSI BESAR 22.000 7 154.000'), 'Join MO+ZZA PORSI BESAR');
assert.ok(merged6Patterns.includes('CIMOL BEEF PORSI KECIL 11.000 1 11.000'), 'Join BE+EF PORSI KECIL');
assert.ok(merged6Patterns.includes('MIX BOJOT BEEF 17.000 2 34.000'), 'Join MIX BOJO+T BEEF');
assert.ok(merged6Patterns.includes('MIX MOZZA AYAM 22.000 2 44.000'), 'Join MIX MOZZ+A AYAM');

const rShift = parseSalesReceiptWithRules(SHIFT_REPORT_WRAPPED_AND_CASHOUT, parseReceiptFromText);
assert.deepEqual(rShift.detectedBreakdown.ayam, {besar: 1, kecil: 0}, 'Wrapped Ayam 1 Besar');
assert.deepEqual(rShift.detectedBreakdown.bojot, {besar: 8, kecil: 0}, 'Wrapped Bojot 8 Besar');
assert.deepEqual(rShift.detectedBreakdown.mozza, {besar: 7, kecil: 0}, 'Wrapped Mozza 7 Besar');
assert.deepEqual(rShift.detectedBreakdown.beef, {besar: 0, kecil: 1}, 'Wrapped Beef 1 Kecil');
assert.equal(rShift.mixSales.bojotBeef, 2, 'Wrapped Mix Bojot Beef = 2');
assert.equal(rShift.mixSales.mozzaAyam, 2, 'Wrapped Mix Mozza Ayam = 2');
assert.deepEqual(rShift.kuahVariants, {bojot: 0, mozza: 0, ayam: 0, beef: 0}, 'NO phantom Kuah when Kuah/Bowl absent');
assert.equal(rShift.detectedBreakdown.kuah, 0, 'Kuah count MUST stay 0');

const reconShift = computeSalesReconciliation(
  rShift.detectedBreakdown,
  rShift.kuahVariants,
  rShift.mixSales,
);
assert.equal(reconShift.paperBowlAuto, 0, 'Paper Bowl MUST stay 0 when Kuah/Bowl absent');

// 15. Rp 15.000 difference without Kuah/Bowl keyword -> neutral Cek Item warning, NO +1 Kuah Ayam suggestion
const DIFF_15K_NO_KUAH = `ReportNo : 26-0302
Category:Cimol Ayam
CIMOL AYAM PORSI BESAR 22.000 1 22.000
Total 1 22.000
Category:Cimol Mozza
CIMOL MOZZA PORSI BESAR 22.000 7 154.000
Total 7 154.000
---SUMMARY SALES---
ITEM SALES 191.000
GROSS SALES 191.000
OMSET 191.000`;
const rDiffNoKuah = parseSalesReceiptWithRules(DIFF_15K_NO_KUAH, parseReceiptFromText);
assert.equal(rDiffNoKuah.parsedItemsOmset, 176000);
assert.equal(rDiffNoKuah.detectedPayments.itemSalesAmount, 191000);
assert.deepEqual(rDiffNoKuah.kuahVariants, {bojot: 0, mozza: 0, ayam: 0, beef: 0});
const noKuahIssues = detectTruncatedOrMissingOcrItems(
  DIFF_15K_NO_KUAH,
  rDiffNoKuah.subItems,
  rDiffNoKuah.kuahVariants,
  rDiffNoKuah.detectedPayments.itemSalesAmount ?? rDiffNoKuah.detectedPayments.grossSales,
  rDiffNoKuah.parsedItemsOmset,
  null,
);
assert.ok(
  !noKuahIssues.some((x) => x.kind === 'missing_kuah' || Boolean(x.suggestedKuahVariant)),
  'MUST NEVER guess Kuah or suggest +1 Kuah Ayam when Kuah/Bowl absent from text',
);
assert.ok(
  noKuahIssues.some(
    (x) =>
      x.id === 'item-sales-diff-neutral' &&
      /Selisih menu vs ITEM SALES:\s*Rp\s*15\.000/i.test(x.rawName) &&
      /cek item yang terpotong\/belum terbaca/i.test(x.reason),
  ),
  'MUST emit neutral Selisih menu vs ITEM SALES: Rp 15.000 warning',
);

// 16. Cek Pembayaran preserves GROSS SALES == OMSET == (CASH + QR BCA + TIKTOK GO) & Cash Out 22.000 GAS
assert.equal(rShift.detectedPayments.itemSalesAmount, 584000);
assert.equal(rShift.detectedPayments.printedGrossSales, 584000);
assert.equal(rShift.detectedPayments.totalOmset, 584000, 'Must NOT subtract DISCOUNT BILL when GROSS SALES == OMSET == methods');
assert.equal(rShift.detectedPayments.posCash, 137000, 'POS CASH = 137.000');
assert.equal(rShift.detectedPayments.qrBca, 368000, 'QR BCA = 368.000');
assert.equal(rShift.detectedPayments.tiktokGo, 79000, 'TIKTOK GO = 79.000');
assert.equal(rShift.detectedPayments.cashOut, 22000, 'Cash Out = 22.000');
assert.equal(rShift.detectedPayments.cashOutNote, 'GAS', 'Cash Out note = GAS');
assert.equal(rShift.detectedPayments.settlementCash, 115000, 'Total Settlement Cash = 115.000');
assert.equal(rShift.detectedPayments.expectedTotalCash, 115000, 'Expected Cash = 137.000 - 22.000 = 115.000');
assert.equal(rShift.detectedPayments.cashValidationDiff, 0, 'Cash Settlement diff = 0');

const paymentMetricsShift = computePaymentMetrics(
  {
    grossSales: rShift.detectedPayments.printedGrossSales ?? rShift.detectedPayments.grossSales,
    tiktokGoDiscount: rShift.detectedPayments.tiktokGoDiscount,
    qrBca: rShift.detectedPayments.qrBca,
    qrBcaDretail: rShift.detectedPayments.qrBca,
    tiktokGo: rShift.detectedPayments.tiktokGo,
    tiktokScanAmount: rShift.detectedPayments.tiktokGo,
    gofood: rShift.detectedPayments.gofood,
    posGofood: rShift.detectedPayments.gofood,
    gofoodScanAmount: rShift.detectedPayments.gofood,
    cashOut: rShift.detectedPayments.cashOut,
    cashOutNote: rShift.detectedPayments.cashOutNote,
    cashIn: rShift.detectedPayments.cashIn,
    totalCash: rShift.detectedPayments.totalCash,
    manualTotalCash: true,
    customTotalOmset: rShift.detectedPayments.totalOmset,
    manualTotalOmset: true,
  },
  rShift.parsedItemsOmset,
);
assert.equal(paymentMetricsShift.netOmset, 584000, 'computePaymentMetrics keeps netOmset=584000');
assert.equal(paymentMetricsShift.expectedCash, 115000, 'computePaymentMetrics calculates 137k - 22k = 115k');
assert.equal(paymentMetricsShift.cashDiff, 0, 'computePaymentMetrics cashDiff = 0');
console.log('PASS 6 two-line wrapped joins, no phantom Kuah, separated Cek Item vs Cek Pembayaran, & Cash Out 22.000 GAS');

// 17. Comprehensive Audit Case Test: Qty 41, subtotal 569.000 vs ITEM SALES 589.000, Discount 5.000, OMSET 584.000
const AUDIT_CASE_TEXT = `------------Shift Report Settlement------------
OP : Jasir14
Sales Receipt : 41
Total Customer : 41
ReportNo : 26-0350
Start : 20-12-26 12:00:00
End : 20-12-26 21:00:00
--------------------------------------------
Category:Cimol Bojot
CIMOL BOJOT PORSI BESAR 12.000 10 120.000
Total 10 120.000
Category:Cimol Mozza
CIMOL MOZZA PORSI BESAR 22.000 10 220.000
Total 10 220.000
Category:Cimol Ayam
CIMOL AYAM PORSI BESAR 22.000 10 220.000
Total 10 220.000
Category:Cimol Kuah
Cimol Ayam Kuah Keju 15.000 1 15.000
Total 1 15.000
--------------------------------------------
---SUMMARY SALES---
ITEM SALES 589.000
GROSS SALES 589.000
DISCOUNT BILL 5.000
OMSET 584.000
----------------METHOD OF PAYMENT--------------------
CASH 137.000
QR BCA 398.000
TIKTOK GO 25.000
Total 560.000
----------------CASH MANAGEMENT--------------------
Cash Out 22.000 GAS
Total Settlement Cash 115.000`;

const parsedAudit = parseSalesReceiptWithRules(AUDIT_CASE_TEXT, parseReceiptFromText);
assert.equal(parsedAudit.subItems.reduce((s, x) => s + x.qty, 0), 31, 'Parsed items subtotal qty');
assert.equal(parsedAudit.parsedItemsOmset, 575000, 'Parsed items omset = 575.000');
assert.equal(parsedAudit.detectedPayments.itemSalesAmount, 589000, 'ITEM SALES = 589.000');
assert.equal(parsedAudit.detectedPayments.printedGrossSales, 589000, 'GROSS SALES = 589.000');
assert.equal(parsedAudit.detectedPayments.tiktokGoDiscount, 5000, 'DISCOUNT BILL = 5.000');
assert.equal(parsedAudit.detectedPayments.totalOmset, 584000, 'OMSET = 584.000');
assert.equal(parsedAudit.detectedPayments.posCash, 137000, 'CASH = 137.000');
assert.equal(parsedAudit.detectedPayments.qrBca, 398000, 'QR BCA = 398.000');
assert.equal(parsedAudit.detectedPayments.tiktokGo, 25000, 'Initial TIKTOK GO = 25.000');
assert.equal(parsedAudit.detectedPayments.cashOut, 22000, 'Cash Out = 22.000');
assert.equal(parsedAudit.detectedPayments.cashOutNote, 'GAS', 'Cash Out note = GAS');
assert.equal(parsedAudit.detectedPayments.settlementCash, 115000, 'Settlement Cash = 137.000 - 22.000 = 115.000');

// Simulasi koreksi TIKTOK GO dari 25.000 ke 29.000
const correctedTiktokGo = 29000;
const totalKanalCorrected = parsedAudit.detectedPayments.posCash + parsedAudit.detectedPayments.qrBca + correctedTiktokGo;
assert.equal(totalKanalCorrected, 564000, 'Total kanal bayar terkoreksi = 137k + 398k + 29k = 564.000');

const metricsAudit = computePaymentMetrics(
  {
    grossSales: parsedAudit.detectedPayments.printedGrossSales ?? parsedAudit.detectedPayments.grossSales,
    tiktokGoDiscount: parsedAudit.detectedPayments.tiktokGoDiscount,
    qrBca: parsedAudit.detectedPayments.qrBca,
    qrBcaDretail: parsedAudit.detectedPayments.qrBca,
    tiktokGo: correctedTiktokGo,
    tiktokScanAmount: correctedTiktokGo,
    gofood: parsedAudit.detectedPayments.gofood,
    posGofood: parsedAudit.detectedPayments.gofood,
    gofoodScanAmount: parsedAudit.detectedPayments.gofood,
    cashOut: parsedAudit.detectedPayments.cashOut,
    cashOutNote: parsedAudit.detectedPayments.cashOutNote,
    cashIn: parsedAudit.detectedPayments.cashIn,
    totalCash: parsedAudit.detectedPayments.totalCash,
    manualTotalCash: true,
    customTotalOmset: parsedAudit.detectedPayments.totalOmset,
    manualTotalOmset: true,
  },
  parsedAudit.parsedItemsOmset,
);
assert.equal(metricsAudit.netOmset, 584000, 'Net omset stays 584.000');
assert.equal(metricsAudit.qrBca, 398000, 'QR BCA = 398.000');
assert.equal(metricsAudit.tiktokGoNet, 29000, 'TikTok Go = 29.000');
assert.equal(metricsAudit.totalNonTunai, 427000, 'Total non tunai = 398k + 29k = 427.000');
assert.equal(metricsAudit.expectedCash, 135000, 'Expected cash = 584k - 427k - 22k = 135k');
console.log('PASS Comprehensive Audit Case Test successfully verified!');

// 18. Regression test: single-line comma-separated Online OCR (GitHub Pages Apps Script proxy) for Report 28-0283
const ONLINE_COMMA_SEPARATED_28_0283 =
  'Shift Report Settlement, OP: Jasir14, Sales Receipt: 25, Total Customer: 29, Report No: 28-0283, First Login: -, Start: 20-12-28 18:42:05, End: 20-12-28 23:17:06, Category: Cimol Ayam, CIMOL AY 22.000 1 22.000, AM PORSI BESAR, CIMOL AY 11.000 1 11.000, AM PORSI KECIL, Total 2 33.000, Category: Cimol Beef, CIMOL BE 11.000 1 11.000, EF PORSI KECIL, Total 1 11.000, Category: Cimol Bojot, CIMOL BO 12.000 8 96.000, JOT PORSI BESAR, CIMOL BO 6.000 6 36.000, JOT PORSI KECIL, Total 14 132.000, Category: Cimol Mix, MIX BOJO 17.000 2 34.000, T BEEF, MIX BOJO 17.000 3 51.000, T MOZZA, MIX MOZZ 22.000 2 44.000, A AYAM, Total 7 129.000, Category: Cimol Mozza, CIMOL MO 22.000 7 154.000, ZZA PORSI BESAR, CIMOL MO 11.000 10 110.000, ZZA PORSI KECIL, Total 17 264.000, SUMMARY SALES: ITEM SALES 569.000, DISCOUNT BILL (5.000), GROSS SALES 564.000, OMSET 564.000, METHOD OF PAYMENT: CASH 137.000, QR BCA 398.000, TIKTOK GO 29.000, Total 564.000, JENIS PEMESANAN: TAKE AWAY 564.000, Total 564.000, VOID: Void Bill 0, Void Item 0, Total 0, Cash In Cash Out: Cash Out 22.000, GAS -22.000, Total Cash In Out 0, Total Omset 564.000, Total Qty Item Penjualan 41, Total Settlement Cash 115.000, Jumlah Uang 115.000, Selisih Uang 0';

const parsedOnline28 = parseSalesReceiptWithRules(ONLINE_COMMA_SEPARATED_28_0283, parseReceiptFromText);
assert.equal(parsedOnline28.parsedItemsOmset, 569000, 'Comma-separated Online OCR MUST match ITEM SALES 569.000 (Mozza NOT dropped)');
assert.equal(parsedOnline28.totalItemSoldReceipt, 41, 'Total Qty Item Penjualan = 41');
assert.deepEqual(parsedOnline28.detectedBreakdown.ayam, {besar: 1, kecil: 1}, 'Ayam 1B + 1K');
assert.deepEqual(parsedOnline28.detectedBreakdown.beef, {besar: 0, kecil: 1}, 'Beef 1K');
assert.deepEqual(parsedOnline28.detectedBreakdown.bojot, {besar: 8, kecil: 6}, 'Bojot 8B + 6K');
assert.deepEqual(parsedOnline28.detectedBreakdown.mozza, {besar: 7, kecil: 10}, 'Mozza 7B + 10K MUST be preserved');
assert.equal(parsedOnline28.mixSales.bojotBeef, 2, 'Mix Bojot Beef = 2');
assert.equal(parsedOnline28.mixSales.bojotMozza, 3, 'Mix Bojot Mozza = 3');
assert.equal(parsedOnline28.mixSales.mozzaAyam, 2, 'Mix Mozza Ayam = 2');
assert.equal(parsedOnline28.detectedPayments.itemSalesAmount, 569000, 'ITEM SALES = 569.000');
assert.equal(parsedOnline28.detectedPayments.tiktokGoDiscount, 5000, 'DISCOUNT BILL = 5.000');
assert.equal(parsedOnline28.detectedPayments.totalOmset, 564000, 'OMSET = 564.000');
assert.equal(parsedOnline28.detectedPayments.posCash, 137000, 'CASH = 137.000');
assert.equal(parsedOnline28.detectedPayments.qrBca, 398000, 'QR BCA = 398.000');
assert.equal(parsedOnline28.detectedPayments.tiktokGo, 29000, 'TIKTOK GO = 29.000');
assert.equal(parsedOnline28.detectedPayments.cashOut, 22000, 'Cash Out = 22.000 (VOID must NOT swallow Cash In Cash Out)');
assert.equal(parsedOnline28.detectedPayments.cashOutNote, 'GAS', 'Cash Out note = GAS');
assert.equal(parsedOnline28.detectedPayments.settlementCash, 115000, 'Settlement Cash = 115.000');
assert.equal(parsedOnline28.detectedPayments.cashValidationDiff, 0, 'Cash validation diff = 0');
assert.equal(parsedOnline28.operatorName, 'Jasir14', 'OP = Jasir14');
assert.equal(parsedOnline28.headerMeta.reportNo, '28-0283', 'Report No = 28-0283');
assert.equal(parsedOnline28.headerMeta.shiftTimeRange, '18:42 - 23:17', 'Shift time range preserved');

const reconOnline28 = computeSalesReconciliation(
  parsedOnline28.detectedBreakdown,
  parsedOnline28.kuahVariants,
  parsedOnline28.mixSales,
);
assert.equal(reconOnline28.totalAllPortions, 41, 'Total all portions = 41 (selisih qty 0)');
assert.equal(reconOnline28.totalCimolStock, 64, 'Total stok cimol = 64 (50 reg + 14 mix)');
assert.equal(reconOnline28.internalStockDiff, 0, 'Internal stock diff = 0');
assert.equal(reconOnline28.paperBagAuto, 41, 'Paper Bag = 41');
assert.equal(reconOnline28.paperBowlAuto, 0, 'Paper Bowl = 0 (no Kuah/Bowl)');
console.log('PASS Comma-separated Online OCR 28-0283 (Mozza 17/264k, Cash Out 22k GAS, 41 porsi, Rp 569k/564k, diff 0)');

console.log('\nALL BASELINE & REGRESSION UNIT TESTS PASSED!');
