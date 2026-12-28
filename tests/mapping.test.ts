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

