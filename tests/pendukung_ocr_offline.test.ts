import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeSafeUpscaleFactor,
  detectTabletSettlementModal,
  evaluateOfflineOcrTextQuality,
  extractCategoryAnchorsFromTsv,
  extractSummaryTargets,
  fitDimensionsToBudget,
  fixBumbuAndToppingTypos,
  fixTabletAndModifierTypos,
  getOfflineReceiptCanvasBudget,
  hasStructuredModifierSection,
  inspectSummaryBalance,
  isCandidateTouchingStrip,
  isLikelyCategoryAnchorText,
  isSummaryOcrBalancedText,
  isValidStripDimension,
  measureComponentAspect,
  normalizeMenuItemDisplayName,
  normalizeModifierLineText,
  parseModifierEntries,
  parseTsvLinesAtScale,
  shouldPreferSingleFrameCandidate,
  shouldSkipBinarizationFallback,
  shouldSplitWideInterval,
  scoreSingleFrameOcrCandidate,
  countMoireNoiseLines,
  dedupeAdjacentCategoryItemLines,
  isCorruptedBorderFragmentLine,
  sanitizeOfflineReceiptLines,
  splitGluedCategoryAndHeaderLines,
  stripTabletModalChromeNoise,
} from '../src/utils/PendukungOCRoffline';

test('PendukungOCRoffline/stripSegmentValidator: bedakan struk thermal bersentuhan vs layar tablet modal', () => {
  const modalBox = {minX: 200, maxX: 1299, minY: 300, maxY: 1699};
  assert.ok(measureComponentAspect(modalBox).aspectRatio < 1.45);
  assert.equal(isCandidateTouchingStrip(modalBox, 1500, 2000), false);
  assert.equal(shouldSplitWideInterval(1100, 1400, 1500, 2000), false);

  const touchingStrips = {minX: 200, maxX: 899, minY: 100, maxY: 1899};
  assert.ok(measureComponentAspect(touchingStrips).aspectRatio >= 1.45);
  assert.equal(isCandidateTouchingStrip(touchingStrips, 1500, 2000), true);
  assert.equal(shouldSplitWideInterval(700, 1800, 1500, 2000), true);

  assert.equal(isValidStripDimension(220, 400, 1500, 2000), true);
  assert.equal(isValidStripDimension(40, 100, 1500, 2000), false);
});

test('PendukungOCRoffline/canvasMemoryBudget: batas memori adaptif HP RAM kecil & upscale aman', () => {
  const lowRam = getOfflineReceiptCanvasBudget(2);
  assert.equal(lowRam.isLowRam, true);
  assert.equal(lowRam.maxDim, 2000);

  const standard = getOfflineReceiptCanvasBudget(8);
  assert.equal(standard.isLowRam, false);
  assert.equal(standard.maxDim, 2400);

  const fitted = fitDimensionsToBudget(4000, 3000, lowRam);
  assert.ok(fitted.width <= 2000 && fitted.height <= 2000);
  assert.ok(fitted.width * fitted.height <= 4_000_000);

  assert.equal(computeSafeUpscaleFactor(450, 1200, false, true), 2.0);
  assert.equal(computeSafeUpscaleFactor(1200, 2200, true, false), 1.0);
});

test('PendukungOCRoffline/thermalTypoDictionary & tabletScreenDetector: bersihkan typo & chrome UI tanpa mengarang cabang', () => {
  const raw = [
    'Pratinjau Settiement',
    'SUNNMARY SALES',
    'ITEM SALES 383.000',
    'NETHDD OF PAYMENT',
    'JENTS-PEMESANAN',
    'Toping Untuk Porsi Besar 27',
    '-Tidak Pakal 2',
    'Jumlah Uang Tuna ~ Rp',
    'Konfirmasi Settlement',
  ].join('\n');

  const detection = detectTabletSettlementModal(raw);
  assert.equal(detection.isTabletModal, true);
  assert.equal(detection.hasSettlementHeader, true);
  assert.equal(detection.hasConfirmFooter, true);

  const fixed = fixTabletAndModifierTypos(raw);
  assert.ok(fixed.includes('Pratinjau Settlement'));
  assert.ok(fixed.includes('SUMMARY SALES'));
  assert.ok(fixed.includes('METHOD OF PAYMENT'));
  assert.ok(fixed.includes('JENIS PEMESANAN'));
  assert.ok(fixed.includes('Topping Untuk Porsi Besar 27'));
  assert.ok(fixed.includes('Tidak Pakai 2'));
  assert.ok(!/alun-alun bekasi/i.test(fixed));

  const stripped = stripTabletModalChromeNoise(fixed);
  assert.ok(stripped.includes('ITEM SALES 383.000'));
  assert.ok(!/Konfirmasi Settlement/i.test(stripped));
  assert.ok(!/^Pratinjau Settlement$/im.test(stripped));
});

test('PendukungOCRoffline/modifierSectionParser & ocrQualityEvaluator: dukung foto modifier tanpa nominal rupiah', () => {
  const modifierText = [
    'lv 2 11',
    'Lv 1 5',
    'Ngeju Ayam BIG Menu 1 1',
    'Toping Untuk Porsi Besar 27',
    '-Tidak Pakal 2',
    '-Daun Jeruk 13',
    '-Bawang Putih Goreng 12',
  ].join('\n');

  assert.equal(hasStructuredModifierSection(modifierText), true);
  assert.equal(normalizeModifierLineText('Toping -Tidak Pakal lv 2'), 'Topping -Tidak Pakai Lv 2');

  const entries = parseModifierEntries(modifierText);
  assert.ok(entries.some((e) => e.kind === 'level' && e.label === 'Lv 2' && e.qty === 11));
  assert.ok(entries.some((e) => e.kind === 'bundling_menu' && /Ngeju Ayam BIG Menu 1/i.test(e.label)));
  assert.ok(entries.some((e) => e.kind === 'topping' && /Daun Jeruk/i.test(e.label) && e.qty === 13));

  const quality = evaluateOfflineOcrTextQuality(modifierText);
  assert.equal(quality.isReadable, true);
  assert.equal(quality.hasStructuredItemOrAmount, true);
  assert.equal(evaluateOfflineOcrTextQuality('~~ ||| ^^^').isReadable, false);
});

test('PendukungOCRoffline/summaryBalanceGuard: verifikasi keseimbangan aritmetika & target qty/item sales', () => {
  const balanced = [
    'ITEM SALES 383.000',
    'DISCOUNT BILL (500)',
    'OMSET 382.500',
    'CASH 134.000',
    'QR BCA 209.000',
    'TIKTOK GO 39.500',
    'Total Qty Item Penjualan 25',
  ].join('\n');

  const snap = inspectSummaryBalance(balanced);
  assert.equal(snap.isBalanced, true);
  assert.equal(snap.cash, 134000);
  assert.equal(isSummaryOcrBalancedText(balanced), true);
  assert.deepEqual(extractSummaryTargets(balanced), {
    targetItemSales: 383000,
    targetTotalQty: 25,
  });

  const unbalanced = balanced.replace('TIKTOK GO 39.500', 'TIKTOK GO 35.000');
  assert.equal(isSummaryOcrBalancedText(unbalanced), false);
});

test('PendukungOCRoffline/categoryAnchorHelper: skala baris TSV & deteksi anchor kategori', () => {
  const header = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext';
  const rows = [
    '5\t1\t1\t1\t1\t1\t10\t200\t120\t24\t90\tCategory:Cimol',
    '5\t1\t1\t1\t1\t2\t140\t200\t60\t24\t90\tAyam',
    '5\t1\t1\t1\t2\t1\t10\t260\t120\t24\t90\tAlun-Alun',
    '5\t1\t1\t1\t2\t2\t140\t260\t60\t24\t90\tBekasi',
    '5\t1\t1\t1\t3\t1\t10\t320\t120\t24\t90\tCategory:Bundling',
  ];
  const tsv = [header, ...rows].join('\n');
  const scaled = parseTsvLinesAtScale(tsv, 2);
  assert.equal(scaled.length, 3);
  assert.equal(scaled[0].y0, 100);

  const anchors = extractCategoryAnchorsFromTsv(tsv, 2);
  assert.equal(anchors.length, 2);
  assert.equal(anchors[0].text, 'Category:Cimol Ayam');
  assert.equal(anchors[1].text, 'Category:Bundling');
  assert.equal(isLikelyCategoryAnchorText('Jl. Pramuka Bekasi'), false);
});

test('Regresi audit nyata 26-0286: cegah 132.000x4=528.000, pulihkan qty dash 4, jaga Topping 27 a, dan rapikan header modal', async () => {
  const {neatOfflineSalesOcrText} = await import('../src/utils/offlineReceiptOcr');
  const {parseReceiptFromText} = await import('../src/utils/receiptParser');
  const {parseSalesReceiptWithRules} = await import('../src/constants/categories');

  const rawPhoto345 = [
    'Category:Bundling',
    'Ngeju Ayam BIG 40.000 1 40.000',
    'Category:Cimol Ayam',
    'CIMOL AYAM PORSI BESAR 22.000 1 22.000',
    'Category:Cimol Bojot',
    'CIMOL BOJOT PORSI BESAR 12.000 5 60.000',
    'CIMOL BOJOT PORSI KECIL 6.000 4 24.000',
    'Category:Cimol Mix',
    'MIX BOJOT BEEF 17.000 1 17.000',
    'MIX MOZZA AYAM 22.000 2 44.000',
    'Category:Cimol Mozza 3§ CIMOL MOZZA PORSI BESAR 22.000 6 132.000 4= CIMOL MOZZA PORSI KECIL 11.000 - 44.000 FETotal 10 176.000 FE',
    '_ Ctee------———-MODIFIER---------=-=----o-===',
    'Toping Untuk Porsi Besar 27 a',
    '-Tidak Pakal 2',
    '-Daun Jeruk 13',
    '-Bawang Putih Goreng 12',
    'Pratinjau SettiementBE ____SUNNMARY SALES-=-—- =ITEM SALES 383.000',
    'DISCOUNT BILL (500)',
    'GROSS SALES 382.500',
    'OMSET 382.500',
    '__NETHDD OF PAYMENT-------———C SR a',
    'CASH 134.000',
    'QR BCA 209.000',
    'TIKTOK GO 39.500',
    'gETotal 382.500',
    'BE _._ _JENTS-PEMESANAN=-----=-=-1=T Ey FE',
    'FETAKE AWAY 382.500Eo',
    'i Konfirmasi Settlement',
  ].join('\n');

  const neat = neatOfflineSalesOcrText(rawPhoto345);
  assert.ok(!neat.includes('528.000'), `Tidak boleh muncul angka fiktif 528.000:\n${neat}`);
  assert.ok(neat.includes('Topping Untuk Porsi Besar 27'), `Qty 27 pada modifier wajib bertahan:\n${neat}`);
  assert.ok(neat.includes('---SUMMARY SALES---'), neat);
  assert.ok(neat.includes('---METHOD OF PAYMENT---'), neat);
  assert.ok(neat.includes('---JENIS PEMESANAN---'), neat);
  assert.ok(neat.includes('TAKE AWAY 382.500'), neat);
  assert.ok(!/Category:e/i.test(neat), neat);
  assert.ok(!/Konfirmasi Settlement/i.test(neat), neat);

  const parsed = parseSalesReceiptWithRules(neat, parseReceiptFromText);
  assert.equal(parsed.parsedItemsOmset, 383000);
  assert.equal(parsed.detectedBreakdown.mozza.besar, 7); // 6 regular + 1 bundling
  assert.equal(parsed.detectedBreakdown.mozza.kecil, 4);
  assert.equal(parsed.detectedBreakdown.ayam.besar, 2); // 1 regular + 1 bundling
  assert.equal(parsed.detectedPayments.totalOmset, 382500);
  assert.equal(parsed.detectedPayments.cashValidationDiff, 0);
});

test('PendukungOCRoffline/singleFrameOcrGuard: deteksi artefak moiré layar tablet & utamakan pass grayscale bersih', () => {
  const garbledMoire = [
    'i B oo Co So oo N',
    '= ey (- ttl Ne cope',
    'a a RE EYE = EE Ty SE',
    'B T= _— Fs Ee = es m= re',
    'QR BCA B = —————2 2009',
  ].join('\n');

  const cleanTabletSummary = [
    'Pratinjau Settlement',
    'i __.__SUNNARESALES =',
    'ITEM SALES 383.000',
    'DISCOUNT BILL (500)',
    'GROSS SALES 382.500',
    'OMSET 382.500',
    'METHOD OF PAYMENT',
    'CASH 134.000',
    'QR BCA 209.000',
    'TIKTOK GO 39.500',
    'Total 382.500',
    'EBE JFNTS-PEMESANAN------=="=T EE 3',
    'TAKE AWAY 382.500',
  ].join('\n');

  assert.ok(countMoireNoiseLines(garbledMoire) >= 3);
  assert.equal(countMoireNoiseLines(cleanTabletSummary), 0);

  const badScore = scoreSingleFrameOcrCandidate(garbledMoire, 28);
  const goodScore = scoreSingleFrameOcrCandidate(cleanTabletSummary, 58);
  assert.equal(goodScore.isBalancedSummary, true);
  assert.equal(badScore.isBalancedSummary, false);
  assert.ok(goodScore.totalScore > badScore.totalScore);

  assert.equal(shouldSkipBinarizationFallback(cleanTabletSummary, 58), true);
  assert.equal(shouldSkipBinarizationFallback(garbledMoire, 28), false);
  assert.equal(shouldPreferSingleFrameCandidate(cleanTabletSummary, 58, garbledMoire, 28), true);

  const fixedSummary = fixTabletAndModifierTypos(cleanTabletSummary);
  assert.ok(fixedSummary.includes('---SUMMARY SALES---'), fixedSummary);
  assert.ok(fixedSummary.includes('---JENIS PEMESANAN---'), fixedSummary);
});

test('PendukungOCRoffline/ocrOutputSanitizer: rapikan output nyata Foto 1-5 tablet & jaga baris termal/modifier valid', () => {
  assert.equal(detectTabletSettlementModal('Pratir omal . AN p\nJumlah Uang ur Rp oe\nSelisih Uang Tunai Re F').isTabletModal, true);
  assert.equal(isCorruptedBorderFragmentLine('MTY RN INT RFFFE 17 0NnNn 1 17 non'), true);
  assert.equal(isCorruptedBorderFragmentLine('MIX BOJOT BEEF 17.000 1 17.000'), false);

  const messyFoto3 = [
    'i‘ po =',
    '---Shift Report Settlement---',
    'Category: Cimol Mozza; CIMOL MOZZA PORSI BESAR 22.000 6 132.000 4CIMOL MOZZA PORSI KECIL 11.000 4 44.000',
    '; CIMOL MOZZA PORSI BESAR 22.000 6 132.000 4',
    'CIMOL MOZZA PORSI BESAR 22.000 6 132.000',
    'Total 10 176.000 :——— moe---MODIFIER----',
    '——— moe',
    '-Bumbu 1',
    '-Asin Pedas 1',
    '-Jumlah Uang Tunai ‘Rp i',
    '-Selisih Uang Tunai Rp 3',
    '-. Bi Ee v',
    'Rep12 CE a a E',
  ].join('\n');

  const split = splitGluedCategoryAndHeaderLines(messyFoto3);
  assert.ok(split.includes('Category: Cimol Mozza\nCIMOL MOZZA PORSI BESAR'), split);
  assert.ok(split.includes('Total 10 176.000\n---MODIFIER---'), split);
  assert.ok(split.includes('---Shift Report Settlement---'), split);

  const deduped = dedupeAdjacentCategoryItemLines(split);
  const mozzaBesarMatches = deduped.match(/CIMOL MOZZA PORSI BESAR 22\.000 6 132\.000/g) ?? [];
  assert.equal(mozzaBesarMatches.length, 1, deduped);

  const sanitized = sanitizeOfflineReceiptLines(messyFoto3, {isTabletModal: true});
  assert.ok(!sanitized.includes('i‘ po ='), sanitized);
  assert.ok(!sanitized.includes('——— moe'), sanitized);
  assert.ok(!sanitized.includes('Jumlah Uang Tunai'), sanitized);
  assert.ok(!sanitized.includes('Selisih Uang Tunai'), sanitized);
  assert.ok(!sanitized.includes('Rep12 CE a a E'), sanitized);
  assert.ok(!sanitized.includes('-. Bi Ee v'), sanitized);
  assert.ok(sanitized.includes('CIMOL MOZZA PORSI BESAR 22.000 6 132.000'), sanitized);
  assert.ok(sanitized.includes('Bumbu 1'), sanitized);
  assert.ok(sanitized.includes('Asin Pedas 1'), sanitized);

  // Keamanan: struk termal dengan Rp 0 dan item identik di dalam MODIFIER wajib tetap utuh
  const thermalWithZeroAndDupMod = [
    '---MODIFIER---',
    'Ngeju Ayam BIG Menu 1 1',
    'Ngeju Ayam BIG Menu 1 1',
    '---SUMMARY SALES---',
    'Selisih Uang Rp 0',
  ].join('\n');
  const safeThermal = sanitizeOfflineReceiptLines(thermalWithZeroAndDupMod, {isTabletModal: false});
  assert.ok(safeThermal.includes('Selisih Uang Rp 0'), safeThermal);
  assert.equal((safeThermal.match(/Ngeju Ayam BIG Menu 1 1/g) ?? []).length, 2, safeThermal);
});

test('PendukungOCRoffline: koreksi typo nyata 26-0286/26-0287/26-0288 & buang kata aneh pendek tanpa mengarang angka', () => {
  const realTypos = [
    'KASI',
    'CIMOL BOJOT AA ALUN ALUN BEKASI',
    'Totes Receipt : 36',
    'Repo Stoner : 36',
    'MIX BOJOT MOZZA T 17.000 2 34.000',
    'MIX hv A AY 22.000 3 66.000',
    'Total Co 7 144.000',
    'Total - 6 90.000',
    'Bunby MODIFIER ok',
    'Bunbu pore; keoi] 56',
    '-Asin Pedag 1',
    '-Asin Pegag 1',
    '-Avan Bavang 2',
    '-Baladg 1',
    'Co-lv 2 16',
    'Llv 2 9',
    'Naeju Avan SHALL Menu 1 1',
    'Neu Avan SHALL Menu 2 1',
    '==---HETHD OF PAYMENT--—-',
    'TAKE AWAY - 814.000',
    'otal set 814.000',
    'Selisih Uang -0',
    '5 = emer YEE o',
    'a Core .',
    'Pratir om',
    'ee',
    'EE _',
    'fT',
    '“oo',
    'mm',
    'oh TTT',
    'pia OW',
    '-er ——',
  ].join('\n');

  const fixed = fixTabletAndModifierTypos(realTypos);
  const cleaned = sanitizeOfflineReceiptLines(fixed, {isTabletModal: false});

  assert.ok(!/^KASI$/m.test(cleaned), cleaned);
  assert.ok(cleaned.includes('CIMOL BOJOT AA ALUN ALUN BEKASI'), cleaned);
  assert.ok(cleaned.includes('Sales Receipt : 36'), cleaned);
  assert.ok(cleaned.includes('Total Customer : 36'), cleaned);
  assert.ok(cleaned.includes('MIX BOJOT MOZZA 17.000 2 34.000'), cleaned);
  assert.ok(cleaned.includes('MIX MOZZA AYAM 22.000 3 66.000'), cleaned);
  assert.ok(cleaned.includes('Total 7 144.000'), cleaned);
  assert.ok(cleaned.includes('Total 6 90.000'), cleaned);
  assert.ok(cleaned.includes('---MODIFIER---'), cleaned);
  assert.ok(cleaned.includes('Bumbu Porsi Kecil 56'), cleaned);
  assert.ok(cleaned.includes('Asin Pedas 1'), cleaned);
  assert.ok(cleaned.includes('Ayam Bawang 2'), cleaned);
  assert.ok(cleaned.includes('Balado 1'), cleaned);
  assert.ok(cleaned.includes('Lv 2 16'), cleaned);
  assert.ok(cleaned.includes('Lv 2 9'), cleaned);
  assert.ok(cleaned.includes('Ngeju Ayam SMALL Menu 1 1'), cleaned);
  assert.ok(cleaned.includes('Ngeju Ayam SMALL Menu 2 1'), cleaned);
  assert.ok(cleaned.includes('---METHOD OF PAYMENT---'), cleaned);
  assert.ok(cleaned.includes('TAKE AWAY 814.000'), cleaned);
  assert.ok(cleaned.includes('Total Omset 814.000'), cleaned);
  assert.ok(cleaned.includes('Selisih Uang 0'), cleaned);

  for (const noise of ['emer YEE', 'a Core', 'Pratir om', 'oh TTT', 'pia OW', '-er ——', 'EE _', '“oo', 'fT']) {
    assert.ok(!cleaned.includes(noise), `Noise masih lolos (${noise}):\n${cleaned}`);
  }
});

test('Regresi tempelan nyata pengguna [Foto 1]-[Foto 5]: bundling parsial terbaca tepat & teks bersih tanpa duplikat Mozza =', async () => {
  const {neatOfflineSalesOcrText} = await import('../src/utils/offlineReceiptOcr');
  const {parseReceiptFromText} = await import('../src/utils/receiptParser');
  const {parseSalesReceiptWithRules} = await import('../src/constants/categories');

  const userPaste = [
    '[Foto 1]',
    'CIMOL BOJOT AA ALUN ALUN BEKASI',
    'Jl. Pramuka No.59, RT.006/RW.00',
    '---Shift Report Settlement---',
    'OP : Jasir14',
    'Sales Receipt : 19',
    'Total Customer : 19',
    'ReportNo : 26-0286',
    'First Login : -',
    'Start : 23-12-26 17:09:28',
    'End : 23-12-26 22:34:11',
    'Category:Bundling',
    'Ngeju Ayam BIG 40.000 1 40.000',
    '[Foto 2]',
    '. ; Ey Fes fi SEE esse',
    'Category:Bundling',
    'Ngeju Ayam BIG 40.000 1 40.000',
    'Total 1 40.000',
    'Category: Cimol Ayam',
    'CIMOL AYAM PORSI BESAR 22.000 1 22.000',
    'Total 1 22.000',
    'Category: Cimol Bojot',
    'CIMOL BOJOT PORSI BESAR 12.000 5 60.000',
    'CIMOL BOJOT PORSI KECIL 6.000 4 24.000',
    'Total 9 84.000',
    'Category: Cimol Mix',
    'MTY RN INT RFFFE 1T7-0NN 1 17 aon',
    'Konfirmasi Settl, coo',
    '[Foto 3]',
    '---Shift Report Settlement---',
    '= Total 9 84.000',
    'Category: Cimol Mix',
    'MIX BOJOT BEEF 17.000 1 17.000',
    'MIX MOZZA AYAM 22.000 2 44.000',
    'Total 3 61.600',
    'Category: Cimol Mozza',
    'CIMOL MOZZA PORSI BESAR 22.000 6 132.000',
    'CIMOL MOZZA PORSI KECIL 11.000 = 44.000 3',
    'Total 10 176.000 =',
    'Bumbu 1 ) 3',
    '-Asin Pedas 1 E',
    '[Foto 4]',
    ': Rp# i IH lil',
    'Lv 2 ‘',
    '-1v-3 6',
    'Ngeju Ayam BIG Menu 1 1',
    '-Cimol Ayam Porsi Besar 1',
    'Ngeju Ayam BIG Menu 2 1',
    '_Cimol Mozzarella Porsi Besar 1',
    'Topping Untuk Porsi Besar 27',
    '-Tidak Pakai',
    '-Daun Jeruk 13',
    '-Bawang Putih Goreng 12',
    '-Topping 1 2',
    '-Selisin uang tunal Re EF',
    '-= Konfirmasi Sewtieit CR-EE Re a',
    '[Foto 5]',
    '---Shift Report Settlement---',
    '---SUMMARY SALES---',
    'ITEM SALES 383.000',
    'DISCOUNT BILL (500)',
    'GROSS SALES 382.500',
    'OMSET 382.500',
    '= NETHOD OE PAYMENT-—-----—-————" E',
    'CASH 134.000',
    'QR BCA 209.000',
    'TIKTOK GO 39.500',
    'Total 382.500',
    'TAKE AWAY 382.500',
  ].join('\n');

  const neat = neatOfflineSalesOcrText(userPaste);
  assert.ok(neat.includes('[Foto 2]'), neat);
  assert.ok(neat.includes('[Foto 3]'), neat);
  assert.ok(neat.includes('[Foto 4]'), neat);
  assert.ok(neat.includes('[Foto 5]'), neat);
  assert.ok(neat.includes('---METHOD OF PAYMENT---'), neat);
  assert.ok(neat.includes('CASH 134.000') && !neat.includes('ECASH'), neat);
  assert.ok(neat.includes('-Cimol Mozzarella Porsi Besar 1'), neat);
  assert.ok(neat.includes('-Lv-3 6'), neat);
  assert.ok(!neat.includes('11.000 = 44.000'), neat);
  assert.ok(!neat.includes('1T7-0NN'), neat);
  assert.ok(!neat.includes('Konfirmasi'), neat);
  assert.ok(!neat.includes('Selisih Uang Tunai'), neat);
  assert.ok(!neat.includes('Rp#'), neat);
  assert.ok(!neat.includes('Ey Fes'), neat);

  const parsed = parseSalesReceiptWithRules(neat, parseReceiptFromText);
  assert.equal(parsed.parsedItemsOmset, 383000);
  assert.equal(parsed.detectedBreakdown.mozza.besar, 7);
  assert.equal(parsed.detectedBreakdown.mozza.kecil, 4);
  assert.equal(parsed.detectedBreakdown.ayam.besar, 2);
  assert.equal(parsed.detectedBreakdown.bundlingOmset, 40000);
  assert.deepEqual(parsed.detectedBreakdown.bundlingBreakdown, {
    mozza: {besar: 1, kecil: 0},
    ayam: {besar: 1, kecil: 0},
  });
  assert.equal(parsed.detectedPayments.cashValidationDiff, 0);
  const mozzaKecilItem = parsed.subItems.find((s) => s.category === 'mozza' && s.size === 'kecil');
  assert.equal(mozzaKecilItem?.name, 'CIMOL MOZZA PORSI KECIL');
  assert.equal(mozzaKecilItem?.qty, 4);
});

test('PendukungOCRoffline/menuItemDisplay: normalisasi CIMOL AY/BE/BO/MO, kapitalisasi seragam, mapping stok/bag, & header/list bebas ellipsis', async () => {
  const fs = await import('node:fs');
  const {parseReceiptFromText} = await import('../src/utils/receiptParser');
  const {parseSalesReceiptWithRules} = await import('../src/constants/categories');

  assert.equal(normalizeMenuItemDisplayName('CIMOL AY'), 'CIMOL AYAM PORSI BESAR');
  assert.equal(normalizeMenuItemDisplayName('CIMOL AY', 11000), 'CIMOL AYAM PORSI KECIL');
  assert.equal(normalizeMenuItemDisplayName('CIMOL BE'), 'CIMOL BEEF PORSI BESAR');
  assert.equal(normalizeMenuItemDisplayName('CIMOL BE', 11000), 'CIMOL BEEF PORSI KECIL');
  assert.equal(normalizeMenuItemDisplayName('CIMOL BO'), 'CIMOL BOJOT PORSI BESAR');
  assert.equal(normalizeMenuItemDisplayName('CIMOL BO', 6000), 'CIMOL BOJOT PORSI KECIL');
  assert.equal(normalizeMenuItemDisplayName('CIMOL MO'), 'CIMOL MOZZA PORSI BESAR');
  assert.equal(normalizeMenuItemDisplayName('CIMOL MO', 11000), 'CIMOL MOZZA PORSI KECIL');
  assert.equal(normalizeMenuItemDisplayName('MIX MOZZA ayam'), 'MIX MOZZA AYAM');
  assert.equal(normalizeMenuItemDisplayName('Ngeju Ayam BIG'), 'Ngeju Ayam BIG');

  const cases: Array<[string, string, string]> = [
    ['CIMOL AY 22.000 1 22.000', 'CIMOL AYAM PORSI BESAR', '+2 Ayam, +1 Bag'],
    ['CIMOL AY 11.000 1 11.000', 'CIMOL AYAM PORSI KECIL', '+1 Ayam, +1 Bag'],
    ['CIMOL BE 22.000 1 22.000', 'CIMOL BEEF PORSI BESAR', '+2 Beef, +1 Bag'],
    ['CIMOL BO 12.000 1 12.000', 'CIMOL BOJOT PORSI BESAR', '+2 Bojot, +1 Bag'],
    ['CIMOL BO 6.000 1 6.000', 'CIMOL BOJOT PORSI KECIL', '+1 Bojot, +1 Bag'],
    ['CIMOL MO 22.000 1 22.000', 'CIMOL MOZZA PORSI BESAR', '+2 Mozza, +1 Bag'],
    ['MIX MOZZA ayam 22.000 2 44.000', 'MIX MOZZA AYAM', '+2 Mozza, +2 Ayam, +2 Bag'],
  ];

  for (const [line, expectedName, expectedImpact] of cases) {
    const parsed = parseSalesReceiptWithRules(line, parseReceiptFromText);
    assert.equal(parsed.itemImpacts.length, 1, `Gagal parse: ${line}`);
    assert.equal(
      normalizeMenuItemDisplayName(parsed.itemImpacts[0].name, parsed.itemImpacts[0].price),
      expectedName,
      line,
    );
    assert.equal(parsed.itemImpacts[0].impactsText, expectedImpact, line);
  }

  const panelSource = fs.readFileSync('src/components/SalesPhotoOcrPanel.tsx', 'utf8');
  assert.ok(panelSource.includes('normalizeMenuItemDisplayName('));
  const accordionIdx = panelSource.indexOf('Item yang Ditambahkan ke Penjualan (');
  assert.ok(accordionIdx > 0);
  const accordionEndIdx = panelSource.indexOf('{showUnifiedCard &&', accordionIdx);
  assert.ok(accordionEndIdx > accordionIdx);
  const accordionSnippet = panelSource.slice(accordionIdx - 500, accordionEndIdx);
  assert.ok(!accordionSnippet.includes('truncate'), 'Header & item list tidak boleh memakai truncate/ellipsis');
  assert.ok(accordionSnippet.includes('normalizeMenuItemDisplayName('));
  assert.ok(accordionSnippet.includes('Qty Cocok'));
  assert.ok(accordionSnippet.includes('whitespace-nowrap'));
});

test('Core OCR normalization: gabung wrap harga tanpa titik, perbaiki typo aman, & jaga anti-halusinasi angka/cabang', async () => {
  const {normalizeOcrTextSpaces} = await import('../src/constants/categories');
  const {neatOfflineSalesOcrText} = await import('../src/utils/offlineReceiptOcr');

  // 1. Wrap 2 baris walau angka harga tidak pakai titik (22000)
  const wrappedAy = 'CIMOL AY 22000 1 22000\nAM PORSI BESAR';
  assert.equal(normalizeOcrTextSpaces(wrappedAy), 'CIMOL AYAM PORSI BESAR 22000 1 22000');
  assert.equal(neatOfflineSalesOcrText(wrappedAy), 'CIMOL AYAM PORSI BESAR 22000 1 22000');

  const wrappedMix = 'MIX AYAM 22000 1 22000\nBEEF';
  assert.equal(normalizeOcrTextSpaces(wrappedMix), 'MIX AYAM BEEF 22000 1 22000');
  assert.equal(neatOfflineSalesOcrText(wrappedMix), 'MIX AYAM BEEF 22000 1 22000');

  // 2. Typo domain umum & noise awal/akhir baris aman (tanpa mengarang cabang/alamat)
  const raw = [
    'CIMOL 0JOT AA',
    'GROSS SALESCT 812.500',
    'HEH OF PAYMENT',
    'Selisih lang 0',
    'Bawang fo Goreng 12',
    'CASH 134.000 RNR',
    '© ITEM SALES 383.000 {',
    'Void Bill ., GO',
    'OMSET 812.500',
    '---JENIS PEMESANAN---',
    'TAKE AWAY 812.500',
    'Total 612.500',
  ].join('\n');

  const off = neatOfflineSalesOcrText(raw);
  assert.ok(off.includes('CIMOL BOJOT AA'), off);
  assert.ok(!/alun\s*alun\s*bekasi|pramuka/i.test(off), off);
  assert.ok(off.includes('GROSS SALES 812.500'), off);
  assert.ok(off.includes('---METHOD OF PAYMENT---'), off);
  assert.ok(off.includes('Selisih Uang 0'), off);
  assert.ok(off.includes('Bawang Putih Goreng 12'), off);
  assert.ok(off.includes('CASH 134.000') && !off.includes('RNR'), off);
  assert.ok(off.includes('ITEM SALES 383.000') && !off.includes('©') && !off.includes('{'), off);
  // Anti-fabrikasi angka: Void Bill ., GO tidak dipaksa 0 & Total 612.500 tidak ditimpa OMSET 812.500
  assert.ok(!/Void\s+Bill\s+0\b/i.test(off), off);
  assert.ok(off.includes('Total 612.500'), off);

  const shared = normalizeOcrTextSpaces(raw);
  assert.ok(shared.includes('CIMOL BOJOT AA'), shared);
  assert.ok(shared.includes('GROSS SALES 812.500'), shared);
  assert.ok(shared.includes('METHOD OF PAYMENT'), shared);
  assert.ok(shared.includes('Selisih Uang 0'), shared);
  assert.ok(shared.includes('Bawang Putih Goreng 12'), shared);
  assert.ok(shared.includes('Total 612.500'), shared);
});

test('PendukungOCRoffline/fixBumbuAndToppingTypos: bersihkan typo seluruh bumbu & topping di offline maupun online tanpa ubah qty/menu', async () => {
  const {neatSalesOcrText} = await import('../src/utils/salesOcrCanvas');
  const {neatOfflineSalesOcrText} = await import('../src/utils/offlineReceiptOcr');

  const cases: Array<[string, string]> = [
    ['-Asin Pegag 4', '-Asin Pedas 4'],
    ['-Asin Peds 2', '-Asin Pedas 2'],
    ['-As1n Peda5 3', '-Asin Pedas 3'],
    ['-Ekstra Pedag 1', '-Extra Pedas 1'],
    ['-Ayan Bawang 6', '-Ayam Bawang 6'],
    ['-Avan Bawag 2', '-Ayam Bawang 2'],
    ['-Balad0 12', '-Balado 12'],
    ['-Balada 5', '-Balado 5'],
    ['-8arbeque 3', '-Barbeque 3'],
    ['-Barbece 4', '-Barbeque 4'],
    ['-Barbeku 1', '-Barbeque 1'],
    ['-Jagung Bkr 2', '-Jagung Bakar 2'],
    ['-Jagung 8akar 5', '-Jagung Bakar 5'],
    ['-Daun Jerux 13', '-Daun Jeruk 13'],
    ['-Davn Jaruk 9', '-Daun Jeruk 9'],
    ['-Bawang Puti Goreng 12', '-Bawang Putih Goreng 12'],
    ['-Bawang fo Goreg 7', '-Bawang Putih Goreng 7'],
    ['-Tidak Pakal Bunbu 1', '-Tidak Pakai Bumbu 1'],
    ['-Tdk Paka1 2', '-Tidak Pakai 2'],
    ['-Toping Untuk Porsi Besar 27', '-Topping Untuk Porsi Besar 27'],
    ['Gumbu Porsi Kecil 34', 'Bumbu Porsi Kecil 34'],
  ];

  for (const [input, expected] of cases) {
    assert.equal(fixBumbuAndToppingTypos(input), expected, `fixBumbuAndToppingTypos: ${input}`);
  }

  // Pastikan tidak merusak nama menu reguler / angka
  assert.equal(
    fixBumbuAndToppingTypos('CIMOL AYAM PORSI BESAR 22.000 1 22.000'),
    'CIMOL AYAM PORSI BESAR 22.000 1 22.000',
  );
  assert.equal(
    fixBumbuAndToppingTypos('MIX BOJOT BEEF 17.000 1 17.000'),
    'MIX BOJOT BEEF 17.000 1 17.000',
  );

  // Terintegrasi penuh di neatSalesOcrText (online) dan neatOfflineSalesOcrText (offline)
  const modBlock = [
    '---MODIFIER---',
    'Gumbu Porsi Besar 10',
    '-Asin Peds 2',
    '-Ayan Bawang 3',
    '-Balad0 1',
    '-Barbece 1',
    '-Jagung Bkr 1',
    '-Daun Jerux 5',
    '-Bawang Puti Goreng 4',
    '-Tdk Paka1 Bunbu 1',
  ].join('\n');

  for (const cleaned of [neatSalesOcrText(modBlock), neatOfflineSalesOcrText(modBlock)]) {
    assert.ok(cleaned.includes('Bumbu Porsi Besar 10'), cleaned);
    assert.ok(cleaned.includes('Asin Pedas 2'), cleaned);
    assert.ok(cleaned.includes('Ayam Bawang 3'), cleaned);
    assert.ok(cleaned.includes('Balado 1'), cleaned);
    assert.ok(cleaned.includes('Barbeque 1'), cleaned);
    assert.ok(cleaned.includes('Jagung Bakar 1'), cleaned);
    assert.ok(cleaned.includes('Daun Jeruk 5'), cleaned);
    assert.ok(cleaned.includes('Bawang Putih Goreng 4'), cleaned);
    assert.ok(cleaned.includes('Tidak Pakai Bumbu 1'), cleaned);
  }
});

test('Double Ngeju & Double Creamy (1 Besar + 1 Kecil Mozzarella) & label varian Kuah di Item yang Ditambahkan ke Penjualan', async () => {
  const {parseReceiptFromText} = await import('../src/utils/receiptParser');
  const {parseSalesReceiptWithRules, sanitizeParsedReceiptResult} = await import(
    '../src/constants/categories'
  );
  const cases: Array<[string, string]> = [
    ['Category:Bundling\nDouble Ngeju 30.000 1 30.000', '+3 Mozza, +2 Bag'],
    ['Category:Bundling\nDouble N 30.000 1 30.000\ngeju', '+3 Mozza, +2 Bag'],
    ['Category:Bundling\nDouble Creamy 30.000 1 30.000', '+3 Mozza, +2 Bag'],
    ['Category:Bundling\nDouble C 30.000 1 30.000\nreamy', '+3 Mozza, +2 Bag'],
    ['Category:Cimol Kuah\nCimol Mozzarella Kuah Keju 15.000 3 45.000', '+3 Mozza, +3 Kuah (Bowl)'],
    ['Category:Cimol Kuah\nCimol Beef Kuah Keju 15.000 3 45.000', '+3 Beef, +3 Kuah (Bowl)'],
    ['Category:Cimol Kuah\nCimol Ayam Kuah Keju 15.000 2 30.000', '+2 Ayam, +2 Kuah (Bowl)'],
    ['Category:Cimol Kuah\nCimol Bojot Kuah Keju 15.000 1 15.000', '+1 Bojot, +1 Kuah (Bowl)'],
  ];

  for (const [snippet, expectedImpact] of cases) {
    const parsed = parseSalesReceiptWithRules(snippet, parseReceiptFromText);
    assert.equal(parsed.itemImpacts.length, 1, snippet);
    assert.equal(parsed.itemImpacts[0].impactsText, expectedImpact, snippet);
    if (/double\s*(?:ngeju|creamy)/i.test(snippet)) {
      assert.deepEqual(parsed.detectedBreakdown.bundlingBreakdown, {
        mozza: {besar: 1, kecil: 1},
      });
    }
  }

  // Upgrade impactsText lama "+3 Kuah (Bowl)" bila masuk melalui sanitizeParsedReceiptResult
  const legacyKuahParsed = parseSalesReceiptWithRules(
    'Category:Cimol Kuah\nCimol Beef Kuah Keju 15.000 3 45.000',
    parseReceiptFromText,
  );
  legacyKuahParsed.itemImpacts[0].impactsText = '+3 Kuah (Bowl)';
  const upgraded = sanitizeParsedReceiptResult(
    legacyKuahParsed,
    'Category:Cimol Kuah\nCimol Beef Kuah Keju 15.000 3 45.000',
  );
  assert.equal(upgraded.itemImpacts[0].impactsText, '+3 Beef, +3 Kuah (Bowl)');
});

test('Offline modifier normalizer & sanitizer menangani typo Double Ngeju, Double Creamy, Menu 1/2, dan Porsi Besa', async () => {
  const {scoreModifierStripPass} = await import('../src/utils/PendukungOCRoffline/modifierStripEvaluator');
  const rawMod = [
    '---MODIFIER---',
    'Doble Noeju meru 1 1',
    '-Cimol Mozzarella Porsi Besa 1',
    'Double Creamy memu 2 1',
    '-Cimol Mozzarella Porsi Kecil 1',
    'Naeiu Ayam SMALL meru 1 2',
    '-Cimol Ayam Porsi Kecil 2',
  ].join('\n');

  const sanitized = sanitizeOfflineReceiptLines(rawMod, {isTabletModal: true});
  assert.ok(sanitized.includes('Double Ngeju Menu 1 1'), sanitized);
  assert.ok(sanitized.includes('-Cimol Mozzarella Porsi Besar 1'), sanitized);
  assert.ok(sanitized.includes('Double Creamy Menu 2 1'), sanitized);
  assert.ok(sanitized.includes('Ngeju Ayam SMALL Menu 1 2'), sanitized);

  const scored = scoreModifierStripPass(sanitized, 88);
  assert.ok(scored.headerCount >= 3, `headerCount expected >=3, got ${scored.headerCount}`);
});




