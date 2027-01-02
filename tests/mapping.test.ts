import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  assembleMappedStripSections,
  buildMultiStripPlan,
  classifyStripSection,
  computeSafeOnlineStripCropBounds,
  countTotalDetectedStrips,
  formatStripSlotLabel,
  formatTabletBannerSummary,
  formatTabletSlotLabel,
  getStripRoleLabel,
  isTabletAspectBox,
  mapRotatedStripCropToSource,
  mapTabletSettlementLayout,
  remapBoxesFor270CW,
  resolveReceiptSourceMapping,
  rotateMask270CW,
  rotateMask90CW,
  shouldAutoSplitMultiReceiptStrips,
  type StripBox,
} from '../src/utils/Mapping';

const THREE_STRIP_BOXES: StripBox[] = [
  {x0: 20, y0: 40, x1: 180, y1: 680, paperFraction: 0.91},
  {x0: 210, y0: 35, x1: 370, y1: 685, paperFraction: 0.89},
  {x0: 400, y0: 42, x1: 560, y1: 678, paperFraction: 0.90},
];

const TABLET_MODAL_BOX: StripBox = {
  x0: 200,
  y0: 300,
  x1: 1299,
  y1: 1699,
  paperFraction: 0.93,
};

test('Mapping/stripGeometryMapper: deteksi 3 potongan, batas potong tilt-safe, dan rotasi 90/270', () => {
  assert.equal(shouldAutoSplitMultiReceiptStrips(THREE_STRIP_BOXES, 720, 0.56), true);
  assert.equal(
    shouldAutoSplitMultiReceiptStrips([THREE_STRIP_BOXES[0]], 720, 0.56),
    false,
  );

  const leftBounds = computeSafeOnlineStripCropBounds(THREE_STRIP_BOXES, 0, 2160, 2880, 720, 960);
  const midBounds = computeSafeOnlineStripCropBounds(THREE_STRIP_BOXES, 1, 2160, 2880, 720, 960);
  assert.ok(leftBounds.sx < 20 * 3);
  assert.ok(midBounds.sw > (370 - 210) * 3);

  const back90 = mapRotatedStripCropToSource({sx: 10, sy: 20, sw: 40, sh: 60}, 200, 100, 90);
  assert.equal(back90.sx, 20);
  assert.equal(back90.sw, 60);

  const src = new Uint8Array([1, 2, 3, 4, 5, 6]); // 3x2
  const r90 = rotateMask90CW(src, 3, 2);
  assert.deepEqual(Array.from(r90), [4, 1, 5, 2, 6, 3]);
  const r270 = rotateMask270CW(src, 3, 2);
  assert.deepEqual(Array.from(r270), [3, 6, 2, 5, 1, 4]);

  const mapped270 = remapBoxesFor270CW(THREE_STRIP_BOXES, 720, 960);
  assert.equal(mapped270.length, 3);
  assert.ok(mapped270[0].x0 < mapped270[1].x0 && mapped270[1].x0 < mapped270[2].x0);
});

test('Mapping/stripSectionMapper: klasifikasi 3 potongan (items, modifier, summary) dan perakitan baku', () => {
  assert.equal(classifyStripSection('Shift Report\nCategory:Cimol Bojot', 0, 3), 'items');
  assert.equal(classifyStripSection('Bumbu Porsi Kecil\n-Asin Pedas 2', 1, 3), 'modifier');
  assert.equal(classifyStripSection('SUMMARY SALES\nITEM SALES 491.000', 2, 3), 'summary');
  // Fallback posisi untuk 3 potongan jika kata kunci pudar
  assert.equal(classifyStripSection('baris buram 1', 0, 3), 'items');
  assert.equal(classifyStripSection('baris buram 2', 1, 3), 'modifier');
  assert.equal(classifyStripSection('baris buram 3', 2, 3), 'summary');

  assert.equal(getStripRoleLabel('items'), 'Menu & Item');
  assert.equal(getStripRoleLabel('modifier'), 'Bumbu & Modifier');
  assert.equal(getStripRoleLabel('summary'), 'Ringkasan & Bayar');

  const assembled = assembleMappedStripSections([
    {section: 'summary', text: 'ITEM SALES 491.000', conf: 88},
    {section: 'items', text: 'CIMOL BOJOT PORSI BESAR 12.000 5 60.000', conf: 92},
    {section: 'modifier', text: '-Asin Pedas 2', conf: 84},
  ]);

  assert.equal(assembled.averageConfidence, 88);
  assert.deepEqual(assembled.roleCounts, {items: 1, modifier: 1, summary: 1});
  assert.ok(
    assembled.assembledText.indexOf('CIMOL BOJOT') <
      assembled.assembledText.indexOf('---MODIFIER---'),
  );
  assert.ok(
    assembled.assembledText.indexOf('---MODIFIER---') <
      assembled.assembledText.indexOf('---SUMMARY SALES---'),
  );
});

test('Mapping/tabletScreenMapper & resolveReceiptSourceMapping: layar tablet POS dijaga utuh dan terpetakan bagiannya', () => {
  assert.equal(isTabletAspectBox(TABLET_MODAL_BOX, 1500, 2000), true);
  assert.equal(isTabletAspectBox(THREE_STRIP_BOXES[0], 720, 960), false);

  const tabletSampleText = [
    'Pratinjau Settlement',
    'Category:Cimol Bojot',
    'CIMOL BOJOT PORSI BESAR 12.000 5 60.000',
    'Toping Untuk Porsi Besar',
    '-Daun Jeruk 4',
    'SUMMARY SALES',
    'ITEM SALES 491.000',
    'Jumlah Uang Tunai Rp ~',
    'Konfirmasi Settlement',
  ].join('\n');

  const mappedTablet = mapTabletSettlementLayout(tabletSampleText);
  assert.equal(mappedTablet.isTabletModal, true);
  assert.equal(mappedTablet.shouldSplitStrips, false);
  assert.equal(mappedTablet.layoutKind, 'tablet-modal');
  assert.deepEqual(mappedTablet.detectedSections, ['items', 'modifier', 'summary']);
  assert.deepEqual(mappedTablet.sectionLabels, [
    'Menu & Item',
    'Bumbu & Modifier',
    'Ringkasan & Bayar',
  ]);
  assert.ok(mappedTablet.cleanText.includes('ITEM SALES 491.000'));
  assert.ok(!mappedTablet.cleanText.includes('Konfirmasi Settlement'));

  const resolvedTablet = resolveReceiptSourceMapping({
    boxes: [TABLET_MODAL_BOX],
    detWidth: 1500,
    detHeight: 2000,
    paperRatio: 0.51,
    rawText: tabletSampleText,
  });
  assert.equal(resolvedTablet.sourceType, 'tablet-modal');
  assert.equal(resolvedTablet.isTabletModal, true);
  assert.equal(resolvedTablet.isMultiStrip, false);
  assert.equal(resolvedTablet.stripCount, 1);
  assert.deepEqual(resolvedTablet.expectedRoles, ['items', 'modifier', 'summary']);

  const resolvedStrips = resolveReceiptSourceMapping({
    boxes: THREE_STRIP_BOXES,
    detWidth: 720,
    detHeight: 960,
    paperRatio: 0.56,
  });
  assert.equal(resolvedStrips.sourceType, 'multi-strip');
  assert.equal(resolvedStrips.isMultiStrip, true);
  assert.equal(resolvedStrips.isTabletModal, false);
  assert.equal(resolvedStrips.stripCount, 3);

  const singleTabletBanner = formatTabletBannerSummary(tabletSampleText, 1, [
    {detectedStripCount: 1, stripPreviews: ['data:image/jpeg;base64,abc']},
  ]);
  assert.equal(singleTabletBanner.isTablet, true);
  assert.match(singleTabletBanner.title, /layar tablet POS \(utuh 1 lembar\)/i);
  assert.deepEqual(singleTabletBanner.sectionBadges, [
    'Menu & Item',
    'Bumbu & Modifier',
    'Ringkasan & Bayar',
  ]);

  const multiTabletBanner = formatTabletBannerSummary(tabletSampleText, 3, [
    {detectedStripCount: 1, stripPreviews: ['a']},
    {detectedStripCount: 1, stripPreviews: ['b']},
    {detectedStripCount: 1, stripPreviews: ['c']},
  ]);
  assert.equal(multiTabletBanner.isTablet, true);
  assert.match(multiTabletBanner.title, /3 tangkapan layar utuh/i);
  assert.equal(formatTabletSlotLabel(0, 3), 'Layar Tablet 1');
  assert.equal(formatTabletSlotLabel(0, 1, ['Menu & Item']), 'Layar Tablet (Utuh) · Menu & Item');
});

test('Mapping/multiStripPlan: ringkasan rencana 3 potongan dan label UI konsisten serta 100% offline', () => {
  const plan = buildMultiStripPlan({
    boxes: THREE_STRIP_BOXES,
    detWidth: 720,
    paperRatio: 0.56,
    orientation: 'vertical',
    rotationDeg: 0,
  });

  assert.equal(plan.isMultiStrip, true);
  assert.equal(plan.stripCount, 3);
  assert.deepEqual(plan.expectedRoles, ['items', 'modifier', 'summary']);
  assert.deepEqual(plan.roleLabels, ['Menu & Item', 'Bumbu & Modifier', 'Ringkasan & Bayar']);

  assert.equal(
    countTotalDetectedStrips([
      {status: 'done', detectedStripCount: 3, stripPreviews: ['a', 'b', 'c']},
      {status: 'error', detectedStripCount: 2, stripPreviews: ['x', 'y']},
    ]),
    3,
  );
  assert.equal(formatStripSlotLabel(0, 3), 'Potongan 1 · Menu & Item');
  assert.equal(formatStripSlotLabel(1, 3), 'Potongan 2 · Bumbu & Modifier');
  assert.equal(formatStripSlotLabel(2, 3), 'Potongan 3 · Ringkasan & Bayar');

  const mappingDir = path.resolve(process.cwd(), 'src/utils/Mapping');
  const tsFiles = fs.readdirSync(mappingDir).filter((n) => n.endsWith('.ts'));
  assert.ok(tsFiles.length >= 6);
  for (const file of tsFiles) {
    const src = fs.readFileSync(path.join(mappingDir, file), 'utf8');
    assert.doesNotMatch(
      src,
      /\bfetch\s*\(|https?:\/\/|XMLHttpRequest|WebSocket|sendBeacon|EventSource|onlineAiOcr|apiConfig|apiKeys|@google\/genai|tesseract\.js/,
      `Mapping/${file} wajib 100% offline`,
    );
  }
});

test('Mapping/ocrPrecisionCoordinator: harmonisasi seksi, klasifikasi baris, dan koordinasi kooperatif 100% offline', async () => {
  const {
    classifyCanonicalLineRole,
    harmonizeSectionLinesAcrossStrips,
    executeCoordinatedMultiStripTask,
  } = await import('../src/utils/Mapping');

  assert.equal(classifyCanonicalLineRole('CIMOL BOJOT 10.000 2 20.000', 'items'), 'items');
  assert.equal(classifyCanonicalLineRole('-Asin Pedas 2', 'items'), 'modifier');
  assert.equal(classifyCanonicalLineRole('SUMMARY SALES', 'items'), 'summary');

  const harmonized = harmonizeSectionLinesAcrossStrips([
    {section: 'items', text: 'CIMOL BOJOT PORSI BESAR 12.000 5 60.000'},
    {section: 'modifier', text: '-Asin Pedas 2\nCIMOL MOZZA 11.000 1 11.000'},
    {section: 'summary', text: 'SUMMARY SALES\nITEM SALES 71.000'},
  ]);

  assert.ok(harmonized.assembledText.includes('CIMOL MOZZA'));
  assert.ok(harmonized.assembledText.indexOf('CIMOL MOZZA') < harmonized.assembledText.indexOf('---MODIFIER---'));
  assert.equal(harmonized.itemsCount, 2);
  assert.equal(harmonized.modifierCount, 1);
  assert.equal(harmonized.summaryCount, 2);

  const tracker: number[] = [];
  await executeCoordinatedMultiStripTask([10, 20, 30], async (val, idx) => {
    tracker.push(val + idx);
  });
  assert.deepEqual(tracker, [10, 21, 32]);

  // Regression: wrapped Mix flavor tails MUST stay in items (never ripped into ---MODIFIER---)
  for (const tail of ['T AYAM', 'T BEEF', 'T MOZZA', 'A AYAM', 'A BEEF', 'JOT PORSI BESAR', 'ZZA PORSI KECIL']) {
    assert.equal(classifyCanonicalLineRole(tail, 'items'), 'items', `"${tail}" harus tetap di items`);
  }
  assert.equal(classifyCanonicalLineRole('-Cimol Mozzarella Porsi Besar 1', 'modifier'), 'modifier');

  const assembledMix = assembleMappedStripSections([
    {
      section: 'items',
      conf: 90,
      text: [
        'Category:Cimol Mix',
        'MIX BOJO 17.000 1 17.000',
        'T AYAM',
        'MIX BOJO 17.000 2 34.000',
        'T BEEF',
        'MIX BOJO 17.000 3 51.000',
        'T MOZZA',
        'MIX MOZZ 22.000 2 44.000',
        'A AYAM',
        'MIX MOZZ 22.000 1 22.000',
        'A BEEF',
        'Total 9 168.000',
      ].join('\n'),
    },
    {section: 'modifier', conf: 86, text: 'Bumbu Porsi Kecil 5\n-Asin Pedas 5'},
    {section: 'summary', conf: 88, text: 'SUMMARY SALES\nITEM SALES 168.000'},
  ]);

  const modPos = assembledMix.assembledText.indexOf('---MODIFIER---');
  for (const tail of ['T AYAM', 'T BEEF', 'T MOZZA', 'A AYAM', 'A BEEF']) {
    const pos = assembledMix.assembledText.indexOf(tail);
    assert.ok(pos >= 0 && pos < modPos, `"${tail}" wajib berada sebelum ---MODIFIER---`);
  }

  const {normalizeOfflineReceiptText} = await import('../src/utils/offlineReceiptNormalizer');
  const {parseSalesReceiptWithRules} = await import('../src/constants/categories');
  const {parseReceiptFromText} = await import('../src/utils/receiptParser');
  const parsedMix = parseSalesReceiptWithRules(
    normalizeOfflineReceiptText(assembledMix.assembledText),
    parseReceiptFromText,
  );
  assert.equal(parsedMix.mixSales.bojotAyam, 1);
  assert.equal(parsedMix.mixSales.bojotBeef, 2);
  assert.equal(parsedMix.mixSales.bojotMozza, 3);
  assert.equal(parsedMix.mixSales.mozzaAyam, 2);
  assert.equal(parsedMix.mixSales.mozzaBeef, 1);
  assert.equal(parsedMix.parsedItemsOmset, 168000);
});

test('Mapping/previewClassification: membedakan potongan struk vs layar tablet (close-up, campuran, dan crop)', async () => {
  const {
    classifyCropPreviewKind,
    formatSingleReceiptSlotLabel,
  } = await import('../src/utils/Mapping');
  const {isPrintedThermalReceiptText} = await import(
    '../src/utils/PendukungOCRoffline/tabletScreenDetector'
  );

  // Struk termal cetak close-up (rasio 3:4 < 1.45) TIDAK boleh salah dianggap layar tablet
  const closeUpThermalText = [
    'CIMOL BOJOT AA PONDOK TIMUR INDAH',
    'ReportNo : 27-0001',
    'First Login : 01-01-27 16:00:00',
    'Category:Cimol Mozza',
    'CIMOL MOZZA PORSI BESAR 18.000 13 234.000',
    '---MODIFIER---',
    '-Asin Pedas 5',
    '---SUMMARY SALES---',
    'ITEM SALES 506.000',
  ].join('\n');
  assert.equal(isPrintedThermalReceiptText(closeUpThermalText), true);
  const resolvedCloseUpThermal = resolveReceiptSourceMapping({
    boxes: [{x0: 80, y0: 60, x1: 920, y1: 1120, paperFraction: 0.92}],
    detWidth: 1000,
    detHeight: 1200,
    paperRatio: 0.74,
    rawText: closeUpThermalText,
  });
  assert.equal(resolvedCloseUpThermal.sourceType, 'single-receipt');
  assert.equal(resolvedCloseUpThermal.isTabletModal, false);

  // Batch campuran (1 foto layar tablet + 1 foto multi-potongan struk) harus terdeteksi 'mixed'
  const mixedBanner = formatTabletBannerSummary(closeUpThermalText, 4, [
    {
      detectedStripCount: 1,
      stripPreviews: ['data:image/jpeg;base64,tab'],
      sourceType: 'tablet-modal',
      isTabletModal: true,
      detectedSectionLabels: ['Menu & Item', 'Ringkasan & Bayar'],
    },
    {
      detectedStripCount: 3,
      stripPreviews: ['s1', 's2', 's3'],
      sourceType: 'multi-strip',
      isTabletModal: false,
    },
  ]);
  assert.equal(mixedBanner.mode, 'mixed');
  assert.equal(mixedBanner.tabletCount, 1);
  assert.equal(mixedBanner.stripCount, 3);
  assert.match(mixedBanner.title, /1 layar tablet & 3 potongan struk/i);
  assert.deepEqual(mixedBanner.sectionBadges, ['Menu & Item', 'Ringkasan & Bayar']);

  // Metadata per-foto tablet tetap menang meski teks OCR global tidak memuat kata kunci tablet
  const tabletByMetaOnly = formatTabletBannerSummary('CIMOL BOJOT 12.000 1 12.000', 1, [
    {
      detectedStripCount: 1,
      stripPreviews: ['tab1'],
      sourceType: 'tablet-modal',
      isTabletModal: true,
      detectedSectionLabels: ['Menu & Item'],
    },
  ]);
  assert.equal(tabletByMetaOnly.mode, 'tablet');
  assert.equal(tabletByMetaOnly.isTablet, true);
  assert.equal(tabletByMetaOnly.tabletCount, 1);

  // Klasifikasi rasio kotak crop interaktif (lebar = tablet, tinggi sempit = potongan struk)
  assert.equal(classifyCropPreviewKind(900, 700), 'tablet');
  assert.equal(classifyCropPreviewKind(800, 1000), 'tablet');
  assert.equal(classifyCropPreviewKind(320, 960), 'strip');
  assert.equal(classifyCropPreviewKind(400, 700), 'strip');
  assert.equal(formatSingleReceiptSlotLabel(0, 1), 'Struk Kertas (Utuh)');
  assert.equal(formatSingleReceiptSlotLabel(1, 2), 'Struk Utuh 2');
});

test('Mapping/detailedPreviewCanvas: isolasi struk meja terang, anti-false-positive tablet, dan ekstrak kategori 27-0001', async () => {
  const {
    describeReceiptSourceReason,
    extractReceiptPreviewCategories,
    extractReceiptReportNo,
  } = await import('../src/utils/Mapping');
  const {detectTabletSettlementModal} = await import(
    '../src/utils/PendukungOCRoffline/tabletScreenDetector'
  );
  const {refineLightDeskSingleReceiptBounds} = await import(
    '../src/utils/offlineReceiptOcr'
  );

  // "Sales Receipt" + "Total Customer" tanpa UI chrome tablet tidak boleh dianggap layar tablet
  const receipt270001NoReportNo = [
    'CIMOL BOJOT AA PONDOK TIMUR IND',
    'Sales Receipt : 39',
    'Total Customer : 39',
    'Category:Cimol Ayam',
    'CIMOL AY 22.000 2 44.000',
    'Category:Cimol Bojot',
    'CIMOL BO 12.000 5 60.000',
    'Category:Cimol Kuah',
    'Cimol Ay 15.000 1 15.000',
    'am Kuah Keju',
    'Category:Cimol Mix',
    'MIX BOJO 17.000 3 51.000',
    'Category:Cimol Mozza',
    'CIMOL MO 22.000 13 286.000',
    'ZZA PORSI BESAR',
    'Total 33 506.000',
  ].join('\n');
  assert.equal(detectTabletSettlementModal(receipt270001NoReportNo).isTabletModal, false);

  const cats = extractReceiptPreviewCategories(receipt270001NoReportNo);
  assert.deepEqual(cats, [
    'Cimol Ayam',
    'Cimol Bojot',
    'Cimol Kuah',
    'Cimol Mix',
    'Cimol Mozza',
  ]);
  assert.equal(extractReceiptReportNo('ReportNo : 27-0001'), '27-0001');
  assert.match(
    describeReceiptSourceReason({
      sourceType: 'single-receipt',
      stripCount: 1,
      boxAspectRatio: 2.6,
      deskMarginTrimmed: true,
    }),
    /terisolasi dari meja.*1:2\.6/i,
  );
  assert.match(
    describeReceiptSourceReason({
      sourceType: 'tablet-modal',
      stripCount: 1,
      boxAspectRatio: 0.9,
      matchedSignals: ['Pratinjau Settlement', 'Konfirmasi Settlement'],
    }),
    /modal POS.*Pratinjau Settlement/i,
  );

  // Sintetik meja abu-abu hangat + struk vertikal sempit berteks harus dirapikan
  const sw = 240;
  const sh = 320;
  const synthRgba = new Uint8ClampedArray(sw * sh * 4);
  const synthGray = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const inPaper = x >= 76 && x <= 164 && y >= 16 && y <= 300;
      let r = inPaper ? 212 : 178;
      let g = inPaper ? 212 : 174;
      let b = inPaper ? 210 : 164;
      if (inPaper && x >= 86 && x <= 154 && y >= 32 && y <= 284 && y % 14 < 6 && x % 4 < 2) {
        r = 55;
        g = 55;
        b = 55;
      }
      const i = (y * sw + x) * 4;
      synthRgba[i] = r;
      synthRgba[i + 1] = g;
      synthRgba[i + 2] = b;
      synthRgba[i + 3] = 255;
      synthGray[y * sw + x] = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
    }
  }
  const trimmedReceipt = refineLightDeskSingleReceiptBounds(synthRgba, synthGray, sw, sh, {
    x0: 0,
    y0: 0,
    x1: sw - 1,
    y1: sh - 1,
    paperFraction: 0.85,
  });
  assert.equal(trimmedReceipt.trimmed, true);
  assert.ok(trimmedReceipt.box.x0 > 40 && trimmedReceipt.box.x1 < sw - 40);

  // Sintetik layar tablet dengan teks sampai dekat tepi TIDAK boleh dipangkas
  const tabRgba = new Uint8ClampedArray(sw * sh * 4);
  const tabGray = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const isInk = y >= 20 && y <= 300 && y % 12 < 5 && x % 6 < 3;
      const v = isInk ? 60 : 240;
      const i = (y * sw + x) * 4;
      tabRgba[i] = v;
      tabRgba[i + 1] = v;
      tabRgba[i + 2] = v;
      tabRgba[i + 3] = 255;
      tabGray[y * sw + x] = v;
    }
  }
  const tabletKeepWhole = refineLightDeskSingleReceiptBounds(tabRgba, tabGray, sw, sh, {
    x0: 0,
    y0: 0,
    x1: sw - 1,
    y1: sh - 1,
    paperFraction: 0.95,
  });
  assert.equal(tabletKeepWhole.trimmed, false);
});



