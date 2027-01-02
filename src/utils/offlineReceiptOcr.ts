import type Tesseract from 'tesseract.js';
import {
  OCR_PSM,
  acquireReusableTesseractWorker,
  encodeGrayAsPgmBytes,
  releaseReusableTesseractWorker,
  setWorkerParametersCached,
  type OcrPsmMode,
  type TesseractImageInput,
} from './tesseractWorker';
import {
  estimateSalesOcrDataUrlBytes,
  getDrawableSize,
  loadDrawableSafe,
  neatSalesOcrText,
  type DrawableSource,
} from './salesOcrCanvas';
import {mergeWrappedOcrMenuLines} from '../constants/categories';
import {normalizeOfflineReceiptText} from './offlineReceiptNormalizer';
import {
  LOW_RAM_HIGHRES_DIM,
  cleanAssembledStripText,
  computeSafeUpscaleFactor,
  computeCleanSingleFrameScale,
  countMoireNoiseLines,
  decideCategoryEarlyStop,
  extractCategoryAnchorsFromTsv,
  extractRupiahAmountsFromSlice,
  extractSummaryMoney,
  extractSummaryTargets,
  fitDimensionsToBudget,
  fixTabletAndModifierTypos,
  getOfflineReceiptCanvasBudget,
  hasCompleteMixFlavorPairs,
  inspectSummaryBalance,
  isCandidateTouchingStrip,
  isSummaryOcrBalancedText,
  isValidUnitPriceForCategory,
  normalizeModifierLineNoise,
  parseTsvLinesAtScale,
  pickConsensusTotalQtyFromPasses,
  prepareCleanSingleFrameGray,
  reconcileCategoryAwarePriceQtyTotal,
  reconcileSummaryTotalQtyText,
  reconstructMozzaAndTotalFragments,
  releaseCanvasMemory,
  resolveCategoryCandidateLimit,
  sanitizeOfflineReceiptLines,
  scoreModifierStripPass,
  shouldMergeSingleScreenComponents,
  shouldPreferSingleFrameCandidate,
  shouldSkipBinarizationFallback,
  shouldSplitWideInterval,
  applyGentleStrokePolish,
  suppressHorizontalDashDividers,
  whitenDarkOuterBezelEdges,
  whitenThinOuterMargin,
} from './PendukungOCRoffline';
import {
  assembleMappedStripSections,
  classifyStripSection,
  computeSafeOnlineStripCropBounds,
  describeReceiptSourceReason,
  extractReceiptPreviewCategories,
  extractReceiptReportNo,
  mapRotatedStripCropToSource,
  mapTabletSettlementLayout,
  remapBoxesFor270CW,
  resolveReceiptSourceMapping,
  rotateMask270CW,
  rotateMask90CW,
  shouldAutoSplitMultiReceiptStrips,
  shouldRunFullSummaryRetryLoop,
  type ReceiptSourceType,
  type StripBox,
} from './Mapping';
import type {ReceiptPreviewDetail} from '../types/cimol';
import {isPrintedThermalReceiptText} from './PendukungOCRoffline/tabletScreenDetector';
import {normalizeDarkCanvasIfNeeded} from './Canvas';
import {yieldToMainThread} from './Optimize';

export {
  computeSafeOnlineStripCropBounds,
  mapRotatedStripCropToSource,
  shouldAutoSplitMultiReceiptStrips,
  type StripBox,
};

export interface OfflineReceiptOcrOutput {
  rawText: string;
  engine: 'offline';
  detectedStripCount: number;
  stripPreviews: string[];
  sourceType?: ReceiptSourceType;
  isTabletModal?: boolean;
  detectedSectionLabels?: string[];
  previewDetail?: ReceiptPreviewDetail;
  skewAngles: number[];
  averageConfidence: number;
}

/**
 * Mengidentifikasi piksel kertas struk termal (netral / saturasi rendah) dan membuang
 * latar belakang meja berwarna (mis. merah gelap, kayu, biru), pantulan silau merah,
 * maupun meja netral gelap (mis. granit hitam / batu abu-abu tua) dengan threshold Otsu adaptif.
 */
export function classifyReceiptPaperMask(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
): {isPaper: Uint8Array; gray: Uint8Array; paperRatio: number; neutralFloor: Uint8Array} {
  const total = w * h;
  const isPaper = new Uint8Array(total);
  const neutralFloor = new Uint8Array(total);
  const gray = new Uint8Array(total);
  const neutralHist = new Uint32Array(256);
  let neutralCount = 0;
  let darkNeutralCount = 0;
  let brightNeutralCount = 0;

  for (let p = 0, i = 0; p < total; p++, i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
    const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
    const sat = maxC - minC;
    const redExcess = r - Math.max(g, b);
    const lum = (19595 * r + 38470 * g + 7471 * b + 32768) >> 16;
    gray[p] = lum;

    // Kertas termal & layar tablet putih/netral/dingin/redup, tolak meja/silau merah, kayu, & granit gelap
    const isWarmWhiteScreenHighlight =
      redExcess < 28 && minC > 110 && lum > 155 && sat < 110;
    const isCoolOrDimTabletScreen =
      redExcess < 20 && minC > 85 && lum > 118 && sat < 95;
    const isNeutralCandidate =
      (redExcess < 28 && sat < 52 && minC > 48) ||
      isWarmWhiteScreenHighlight ||
      isCoolOrDimTabletScreen;
    if (isNeutralCandidate) {
      isPaper[p] = 1;
      neutralFloor[p] = 1;
      neutralHist[lum]++;
      neutralCount++;
      if (lum < 95) darkNeutralCount++;
      else if (lum > 140) brightNeutralCount++;
    } else if (sat < 48 && lum < 95) {
      // Ikut hitung meja gelap netral (mis. granit hitam 0..48) untuk mendeteksi latar bimodal
      darkNeutralCount++;
    }
  }

  // Jika ada latar netral gelap yang signifikan (seperti granit hitam) DAN kertas terang jelas terpisah,
  // terapkan ambang Otsu pada kandidat netral agar bintik granit/bayangan gelap tidak dianggap kertas.
  let paperCount = neutralCount;
  if (
    total > 0 &&
    neutralCount > 0 &&
    darkNeutralCount >= total * 0.12 &&
    brightNeutralCount >= total * 0.10
  ) {
    // Otsu pada histogram neutralHist (kandidat netral + gelap)
    let sumTotal = 0;
    for (let v = 0; v < 256; v++) sumTotal += v * neutralHist[v];
    let sumB = 0;
    let wB = 0;
    let bestVar = -1;
    let otsuThresh = 120;
    for (let t = 0; t < 256; t++) {
      wB += neutralHist[t];
      if (wB === 0) continue;
      const wF = neutralCount - wB;
      if (wF === 0) break;
      sumB += t * neutralHist[t];
      const mB = sumB / wB;
      const mF = (sumTotal - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > bestVar) {
        bestVar = between;
        otsuThresh = t;
      }
    }
    const adaptiveMinLum = Math.max(92, Math.min(155, otsuThresh));
    // Hitung ulang hanya jika benar-benar bimodal (ada cukup piksel di atas & di bawah ambang)
    let belowCnt = 0;
    for (let v = 0; v < adaptiveMinLum; v++) belowCnt += neutralHist[v];
    if (belowCnt >= total * 0.04 && neutralCount - belowCnt >= total * 0.10) {
      paperCount = 0;
      for (let p = 0; p < total; p++) {
        if (isPaper[p] && gray[p] >= adaptiveMinLum) {
          paperCount++;
        } else {
          isPaper[p] = 0;
        }
      }
    }
  }

  return {
    isPaper,
    gray,
    paperRatio: total > 0 ? paperCount / total : 0,
    neutralFloor,
  };
}

/**
 * Mengisolasi 1 lembar struk termal vertikal di atas meja abu-abu/krem terang
 * (yang lolos sebagai "kertas" di classifyReceiptPaperMask karena saturasi meja rendah)
 * menggunakan kombinasi kepadatan goresan teks + kontras kehangatan warna (r-b / saturasi)
 * tanpa menyentuh layar tablet lebar maupun screenshot full-frame.
 */
export function refineLightDeskSingleReceiptBounds(
  rgba: Uint8ClampedArray,
  gray: Uint8Array,
  w: number,
  h: number,
  box: StripBox,
): {box: StripBox; trimmed: boolean} {
  const cw = box.x1 - box.x0 + 1;
  const ch = box.y1 - box.y0 + 1;
  if (w < 120 || h < 160 || cw < w * 0.78 || ch < h * 0.55) {
    return {box, trimmed: false};
  }

  const yScan0 = Math.max(0, Math.floor(h * 0.06));
  const yScan1 = Math.min(h - 1, Math.ceil(h * 0.92));
  const scanRows = Math.max(1, yScan1 - yScan0 + 1);
  const colEdge = new Float32Array(w);
  const colSat = new Float32Array(w);
  const colRmb = new Float32Array(w);
  const colLum = new Float32Array(w);

  const gradStep = Math.max(1, Math.round(w / 270));
  for (let x = gradStep; x < w - gradStep; x++) {
    let edges = 0;
    let sumSat = 0;
    let sumRmb = 0;
    let sumLum = 0;
    for (let y = yScan0; y <= yScan1; y++) {
      const ro = y * w;
      const gL = gray[ro + x - gradStep];
      const gR = gray[ro + x + gradStep];
      if (Math.abs(gR - gL) >= 24) edges++;
      const idx = (ro + x) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
      const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
      sumSat += maxC - minC;
      sumRmb += r - b;
      sumLum += gray[ro + x];
    }
    colEdge[x] = edges / scanRows;
    colSat[x] = sumSat / scanRows;
    colRmb[x] = sumRmb / scanRows;
    colLum[x] = sumLum / scanRows;
  }

  // Jika tepi kiri/kanan memuat banyak teks/UI (screenshot tablet), jangan pangkas.
  const marginW = Math.max(6, Math.round(w * 0.1));
  let outerEdgeSum = 0;
  let outerSatSum = 0;
  let outerRmbSum = 0;
  let outerLumSum = 0;
  let outerCnt = 0;
  for (let x = gradStep; x < w - gradStep; x++) {
    if (x < marginW || x >= w - marginW) {
      outerEdgeSum += colEdge[x];
      outerSatSum += colSat[x];
      outerRmbSum += colRmb[x];
      outerLumSum += colLum[x];
      outerCnt++;
    }
  }
  if (outerCnt === 0) return {box, trimmed: false};
  const outerEdgeAvg = outerEdgeSum / outerCnt;
  const outerSatAvg = outerSatSum / outerCnt;
  const outerRmbAvg = outerRmbSum / outerCnt;
  const outerLumAvg = outerLumSum / outerCnt;
  if (outerEdgeAvg > 0.045) {
    return {box, trimmed: false};
  }

  // Haluskan profil tepi teks agar celah huruf kecil tidak memutus rentang kolom struk.
  const win = Math.max(3, Math.round(w * 0.025));
  const smooth = new Float32Array(w);
  let peakEdge = 0;
  for (let x = 0; x < w; x++) {
    const a = Math.max(0, x - win);
    const b = Math.min(w - 1, x + win);
    let s = 0;
    for (let k = a; k <= b; k++) s += colEdge[k];
    const v = s / (b - a + 1);
    smooth[x] = v;
    if (v > peakEdge) peakEdge = v;
  }
  if (peakEdge < 0.08) {
    return {box, trimmed: false};
  }

  const edgeThresh = Math.max(0.028, peakEdge * 0.16);
  let tx0 = -1;
  let tx1 = -1;
  for (let x = 0; x < w; x++) {
    if (smooth[x] >= edgeThresh) {
      if (tx0 < 0) tx0 = x;
      tx1 = x;
    }
  }
  if (tx0 < 0 || tx1 <= tx0) return {box, trimmed: false};

  const coreW = tx1 - tx0 + 1;
  if (coreW < w * 0.14 || coreW > w * 0.72) {
    return {box, trimmed: false};
  }

  // Pastikan area inti benar-benar kertas termal (lebih netral/terang dari meja luar).
  let innerSatSum = 0;
  let innerRmbSum = 0;
  let innerLumSum = 0;
  for (let x = tx0; x <= tx1; x++) {
    innerSatSum += colSat[x];
    innerRmbSum += colRmb[x];
    innerLumSum += colLum[x];
  }
  const innerSatAvg = innerSatSum / coreW;
  const innerRmbAvg = innerRmbSum / coreW;
  const innerLumAvg = innerLumSum / coreW;
  const looksThermalCore =
    outerSatAvg - innerSatAvg >= 2.2 ||
    outerRmbAvg - innerRmbAvg >= 2.5 ||
    innerLumAvg - outerLumAvg >= 12;
  if (!looksThermalCore) {
    return {box, trimmed: false};
  }

  // Deteksi juga batas atas/bawah dengan padding aman agar baris paling bawah (mis. Cimol Mozza) utuh.
  let ty0 = Math.max(0, box.y0);
  let ty1 = Math.min(h - 1, box.y1);
  const rowStepY = Math.max(1, Math.round(h / 360));
  let firstTextY = -1;
  let lastTextY = -1;
  for (let y = 0; y < h; y += rowStepY) {
    const ro = y * w;
    let rEdges = 0;
    for (let x = tx0; x <= tx1 - gradStep; x += gradStep) {
      if (Math.abs(gray[ro + x + gradStep] - gray[ro + x]) >= 24) rEdges++;
    }
    const density = rEdges / Math.max(1, Math.ceil(coreW / gradStep));
    if (density >= 0.05) {
      if (firstTextY < 0) firstTextY = y;
      lastTextY = y;
    }
  }
  if (firstTextY >= 0 && lastTextY > firstTextY) {
    const padY = Math.max(12, Math.round((lastTextY - firstTextY) * 0.045));
    ty0 = Math.max(0, Math.min(box.y0, firstTextY - padY));
    ty1 = Math.min(h - 1, Math.max(box.y1, lastTextY + padY));
  }

  // Tambahkan margin samping aman ~14% lebar inti untuk mengantisipasi lengkungan/miring kertas.
  const padX = Math.max(14, Math.round(coreW * 0.14));
  const rx0 = Math.max(0, tx0 - padX);
  const rx1 = Math.min(w - 1, tx1 + padX);
  const rw = rx1 - rx0 + 1;
  const rh = ty1 - ty0 + 1;

  // Harus tetap berproporsi struk vertikal (>= 1.5) dan jelas lebih sempit dari kanvas awal.
  if (rw >= cw * 0.86 || rh / rw < 1.5) {
    return {box, trimmed: false};
  }

  return {
    box: {
      x0: rx0,
      y0: ty0,
      x1: rx1,
      y1: ty1,
      paperFraction: Math.min(1, Math.max(0.82, box.paperFraction)),
    },
    trimmed: true,
  };
}

/**
 * Mendeteksi kotak potong (bounding box) untuk 1, 2, atau 3+ lembar struk yang
 * diletakkan berdampingan, dengan batas atas-bawah ketat per lembar agar area
 * latar belakang tidak ikut terproses oleh Tesseract.
 */
export function detectReceiptStripBoxes(
  isPaper: Uint8Array,
  w: number,
  h: number,
): StripBox[] {
  if (w < 80 || h < 80) {
    return [{x0: 0, y0: 0, x1: w - 1, y1: h - 1, paperFraction: 1}];
  }

  // Hitung kepadatan kertas per kolom lalu haluskan dengan moving average
  const colRaw = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    let cnt = 0;
    for (let y = 0; y < h; y++) {
      cnt += isPaper[y * w + x];
    }
    colRaw[x] = cnt / h;
  }

  const win = Math.max(1, Math.round(w * 0.002));
  const colSmooth = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const a = Math.max(0, x - win);
    const b = Math.min(w - 1, x + win);
    let s = 0;
    for (let k = a; k <= b; k++) s += colRaw[k];
    colSmooth[x] = s / (b - a + 1);
  }

  // Ambang kolom berisi kertas cukup tinggi agar celah sempit miring antar lembar (Strip 1 & 2) tetap terpisah
  const colThreshold = 0.28;
  const rawIntervals: Array<{x0: number; x1: number}> = [];
  let inStrip = false;
  let curStart = 0;
  for (let x = 0; x < w; x++) {
    if (colSmooth[x] >= colThreshold) {
      if (!inStrip) {
        inStrip = true;
        curStart = x;
      }
    } else if (inStrip) {
      inStrip = false;
      rawIntervals.push({x0: curStart, x1: x - 1});
    }
  }
  if (inStrip) {
    rawIntervals.push({x0: curStart, x1: w - 1});
  }

  // Gabungkan hanya celah sangat tipis (< 0.8% lebar gambar) agar tidak menggabungkan dua struk terpisah
  const mergeGap = Math.max(2, Math.round(w * 0.008));
  const merged: Array<{x0: number; x1: number}> = [];
  for (const seg of rawIntervals) {
    const prev = merged[merged.length - 1];
    if (prev && seg.x0 - prev.x1 <= mergeGap) {
      prev.x1 = seg.x1;
    } else {
      merged.push({...seg});
    }
  }

  // Jika ada interval yang terlalu lebar (mis. 2 struk berdampingan hampir menempel), belah di lembah kertas terdalam.
  // Hanya belah jika rasio tinggi terhadap lebar cukup tinggi (kandidat 2 struk thermal menempel).
  // Layar tablet / modal struk lebar memiliki rasio segH / segW < 1.45 sehingga tidak boleh dibelah.
  const splitIntervals: Array<{x0: number; x1: number}> = [];
  const trySplitWide = (seg: {x0: number; x1: number}) => {
    const segW = seg.x1 - seg.x0 + 1;
    let segPaperTop = -1;
    let segPaperBottom = -1;
    for (let y = 0; y < h; y++) {
      const ro = y * w;
      let rowCnt = 0;
      for (let x = seg.x0; x <= seg.x1; x++) {
        rowCnt += isPaper[ro + x];
      }
      if (rowCnt >= segW * 0.20) {
        if (segPaperTop < 0) segPaperTop = y;
        segPaperBottom = y;
      }
    }
    const segH = segPaperTop >= 0 ? segPaperBottom - segPaperTop + 1 : h;
    if (!shouldSplitWideInterval(segW, segH, w, h)) {
      splitIntervals.push(seg);
      return;
    }
    const s0 = seg.x0 + Math.round(segW * 0.25);
    const s1 = seg.x1 - Math.round(segW * 0.25);
    let minVal = 999;
    let minX = Math.round((seg.x0 + seg.x1) / 2);
    for (let x = s0; x <= s1; x++) {
      if (colSmooth[x] < minVal) {
        minVal = colSmooth[x];
        minX = x;
      }
    }
    if (minVal < 0.45) {
      trySplitWide({x0: seg.x0, x1: minX - 1});
      trySplitWide({x0: minX + 1, x1: seg.x1});
    } else {
      splitIntervals.push(seg);
    }
  };
  for (const seg of merged) {
    trySplitWide(seg);
  }

  const minStripW = Math.max(36, Math.round(w * 0.12));
  const minStripH = Math.max(48, Math.round(h * 0.14));
  const validSegs = splitIntervals.filter((seg) => seg.x1 - seg.x0 + 1 >= minStripW);
  const boxes: StripBox[] = [];

  for (let sIdx = 0; sIdx < validSegs.length; sIdx++) {
    const seg = validSegs[sIdx];
    const segW = seg.x1 - seg.x0 + 1;

    // Cari rentang vertikal kontigu terpanjang berisi kertas agar bintik silau terpisah (mis. di kanan atas meja)
    // tidak memperluas kotak potong Strip 3 ke atas.
    let bestY0 = -1;
    let bestY1 = -1;
    let bestLen = 0;
    let curY0 = -1;
    let gapAllowance = 0;
    const maxVerticalGap = Math.max(4, Math.round(h * 0.02));
    for (let y = 0; y < h; y++) {
      let rowCnt = 0;
      const ro = y * w;
      for (let x = seg.x0; x <= seg.x1; x++) rowCnt += isPaper[ro + x];
      const hasPaperRow = rowCnt >= segW * 0.25;
      if (hasPaperRow) {
        if (curY0 < 0) curY0 = y;
        gapAllowance = maxVerticalGap;
        const len = y - curY0 + 1;
        if (len > bestLen) {
          bestLen = len;
          bestY0 = curY0;
          bestY1 = y;
        }
      } else if (curY0 >= 0) {
        if (gapAllowance > 0) {
          gapAllowance--;
        } else {
          curY0 = -1;
        }
      }
    }

    if (bestY0 < 0 || bestY1 <= bestY0) continue;
    const segH = bestY1 - bestY0 + 1;
    if (segH < minStripH) continue;

    // Perlebar margin kiri/kanan agar sudut lembar miring (mis. digit 000 di kanan Strip 3
    // atau sisi kiri Strip 1) tidak terpotong; pada celah antar strip tetap aman tidak menabrak teks tetangga.
    const prevSeg = sIdx > 0 ? validSegs[sIdx - 1] : null;
    const nextSeg = sIdx + 1 < validSegs.length ? validSegs[sIdx + 1] : null;
    const maxExpandLeft = prevSeg
      ? Math.max(0, Math.floor((seg.x0 - prevSeg.x1) / 2))
      : Math.round(segW * 0.2);
    const maxExpandRight = nextSeg
      ? Math.max(0, Math.floor((nextSeg.x0 - seg.x1) / 2))
      : Math.round(segW * 0.2);
    const expandLeft = Math.max(0, Math.min(Math.round(segW * 0.16), maxExpandLeft));
    const expandRight = Math.max(0, Math.min(Math.round(segW * 0.18), maxExpandRight));
    const x0 = Math.max(0, seg.x0 - expandLeft);
    const x1 = Math.min(w - 1, seg.x1 + expandRight);

    // Hitung rasio piksel kertas di dalam kotak inti untuk menolak bintik silau meja
    let paperInBox = 0;
    for (let y = bestY0; y <= bestY1; y++) {
      const ro = y * w;
      for (let x = seg.x0; x <= seg.x1; x++) paperInBox += isPaper[ro + x];
    }
    const paperFraction = paperInBox / (segW * segH);
    if (paperFraction < 0.35) continue;

    const padY = Math.max(8, Math.round(segH * 0.025));
    boxes.push({
      x0,
      y0: Math.max(0, bestY0 - padY),
      x1,
      y1: Math.min(h - 1, bestY1 + padY),
      paperFraction,
    });
  }

  return boxes.length > 0
    ? boxes
    : [{x0: 0, y0: 0, x1: w - 1, y1: h - 1, paperFraction: 1}];
}

export interface StripComponent {
  box: StripBox;
  /** Masker biner (0/1) pada sistem koordinat lokal box (`cw x ch`) agar strip miring tidak tercampur tetangga/bintik meja. */
  ownerMask: Uint8Array;
  cw: number;
  ch: number;
}

/**
 * Segmentasi 2D berbasis Connected Components pada mask kertas (downsampled agar cepat di HP).
 * Unggul untuk foto 2–4 struk yang miring/bergeser secara diagonal sehingga celah antar struk
 * tidak membentuk garis vertikal lurus (mis. 26-0286 & 26-0287).
 */
export function detectReceiptStripComponents(
  isPaper: Uint8Array,
  w: number,
  h: number,
): StripComponent[] {
  if (w < 80 || h < 80) {
    return [
      {
        box: {x0: 0, y0: 0, x1: w - 1, y1: h - 1, paperFraction: 1},
        ownerMask: isPaper,
        cw: w,
        ch: h,
      },
    ];
  }

  // Downsample ke grid maks ~360px sisi panjang agar flood-fill + opening < 10ms
  const scale = Math.max(1, Math.round(Math.max(w, h) / 360));
  const dw = Math.max(16, Math.floor(w / scale));
  const dh = Math.max(16, Math.floor(h / scale));
  const dTotal = dw * dh;
  const dMask = new Uint8Array(dTotal);

  for (let dy = 0; dy < dh; dy++) {
    const sy0 = dy * scale;
    const sy1 = Math.min(h, sy0 + scale);
    for (let dx = 0; dx < dw; dx++) {
      const sx0 = dx * scale;
      const sx1 = Math.min(w, sx0 + scale);
      let cnt = 0;
      let area = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        const ro = sy * w;
        for (let sx = sx0; sx < sx1; sx++) {
          cnt += isPaper[ro + sx];
          area++;
        }
      }
      if (cnt * 2 >= area) dMask[dy * dw + dx] = 1;
    }
  }

  // Helper: erosi N iterasi lalu 4-connected labeling
  const runErodeAndLabel = (passes: number) => {
    let cur = dMask;
    for (let p = 0; p < passes; p++) {
      const next = new Uint8Array(dTotal);
      for (let y = 1; y < dh - 1; y++) {
        const ro = y * dw;
        for (let x = 1; x < dw - 1; x++) {
          const i = ro + x;
          if (cur[i] && cur[i - 1] && cur[i + 1] && cur[i - dw] && cur[i + dw]) {
            next[i] = 1;
          }
        }
      }
      cur = next;
    }

    const labels = new Int32Array(dTotal);
    const queue = new Int32Array(dTotal);
    interface CompStats {
      id: number;
      area: number;
      minX: number;
      maxX: number;
      minY: number;
      maxY: number;
      sumX: number;
    }
    const comps: CompStats[] = [];
    let nextId = 1;
    const minCompArea = Math.max(40, Math.round(dTotal * 0.025));

    for (let start = 0; start < dTotal; start++) {
      if (!cur[start] || labels[start] !== 0) continue;
      const id = nextId++;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      labels[start] = id;
      let area = 0;
      let minX = dw;
      let maxX = 0;
      let minY = dh;
      let maxY = 0;
      let sumX = 0;

      while (head < tail) {
        const idx = queue[head++];
        const cy = Math.floor(idx / dw);
        const cx = idx - cy * dw;
        area++;
        sumX += cx;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        if (cx > 0 && cur[idx - 1] && labels[idx - 1] === 0) {
          labels[idx - 1] = id;
          queue[tail++] = idx - 1;
        }
        if (cx + 1 < dw && cur[idx + 1] && labels[idx + 1] === 0) {
          labels[idx + 1] = id;
          queue[tail++] = idx + 1;
        }
        if (cy > 0 && cur[idx - dw] && labels[idx - dw] === 0) {
          labels[idx - dw] = id;
          queue[tail++] = idx - dw;
        }
        if (cy + 1 < dh && cur[idx + dw] && labels[idx + dw] === 0) {
          labels[idx + dw] = id;
          queue[tail++] = idx + dw;
        }
      }

      const compW = maxX - minX + 1;
      const compH = maxY - minY + 1;
      if (
        area >= minCompArea &&
        compW >= dw * 0.09 &&
        compH >= dh * 0.14 &&
        area / Math.max(1, compW * compH) >= 0.30
      ) {
        comps.push({id, area, minX, maxX, minY, maxY, sumX});
      }
    }
    return {labels, comps};
  };

  // Coba erosi 1 pass dulu; jika masih ada komponen gemuk (>42% lebar gambar, tanda 2 struk
  // miring bersentuhan tipis seperti 26-0285), coba erosi bertingkat sampai terpisah bersih.
  // Hanya proses jika komponen adalah kandidat struk thermal tinggi yang menempel (ch / cw >= 1.45 && ch >= dh * 0.40).
  // Layar tablet / modal struk lebar memiliki aspek rasio lebih lebar sehingga tidak boleh dierosi/dibelah.
  const isCandidateTouching = (c: {minX: number; maxX: number; minY: number; maxY: number}) =>
    isCandidateTouchingStrip(c, dw, dh);

  let usedPasses = 1;
  let {labels, comps} = runErodeAndLabel(1);
  if (comps.some(isCandidateTouching)) {
    for (const p of [2, 3, 4, 5, 6]) {
      const attempt = runErodeAndLabel(p);
      if (attempt.comps.length > comps.length) {
        labels = attempt.labels;
        comps = attempt.comps;
        usedPasses = p;
        if (!comps.some(isCandidateTouching)) break;
      }
    }
  }

  // Fallback pembelahan lembah jika pada resolusi rendah (mis. Low-RAM 1500x2000) dua struk masih menempel
  if (comps.some(isCandidateTouching)) {
    let nextLabelId = comps.reduce((m, c) => Math.max(m, c.id), 0) + 1;
    const minCompArea = Math.max(40, Math.round(dTotal * 0.025));
    const finalComps: typeof comps = [];
    for (const c of comps) {
      const cw = c.maxX - c.minX + 1;
      const ch = c.maxY - c.minY + 1;
      if (!isCandidateTouching(c)) {
        finalComps.push(c);
        continue;
      }
      const s0 = c.minX + Math.round(cw * 0.25);
      const s1 = c.maxX - Math.round(cw * 0.25);
      let minColCnt = ch + 1;
      let minColX = -1;
      for (let x = s0; x <= s1; x++) {
        let cnt = 0;
        for (let y = c.minY; y <= c.maxY; y++) {
          if (labels[y * dw + x] === c.id) cnt++;
        }
        if (cnt < minColCnt) {
          minColCnt = cnt;
          minColX = x;
        }
      }
      if (minColX > s0 && minColX < s1 && minColCnt <= ch * 0.42) {
        const leftStat = {id: c.id, area: 0, minX: dw, maxX: 0, minY: dh, maxY: 0, sumX: 0};
        const rightStat = {id: nextLabelId++, area: 0, minX: dw, maxX: 0, minY: dh, maxY: 0, sumX: 0};
        for (let y = c.minY; y <= c.maxY; y++) {
          const ro = y * dw;
          for (let x = c.minX; x <= c.maxX; x++) {
            const idx = ro + x;
            if (labels[idx] !== c.id) continue;
            if (Math.abs(x - minColX) <= 1) {
              labels[idx] = 0;
              continue;
            }
            const st = x < minColX ? leftStat : rightStat;
            labels[idx] = st.id;
            st.area++;
            st.sumX += x;
            if (x < st.minX) st.minX = x;
            if (x > st.maxX) st.maxX = x;
            if (y < st.minY) st.minY = y;
            if (y > st.maxY) st.maxY = y;
          }
        }
        for (const st of [leftStat, rightStat]) {
          const sw = st.maxX - st.minX + 1;
          const sh = st.maxY - st.minY + 1;
          if (st.area >= minCompArea && sw >= dw * 0.09 && sh >= dh * 0.14) {
            finalComps.push(st);
          }
        }
      } else {
        finalComps.push(c);
      }
    }
    if (finalComps.length > comps.length) {
      comps = finalComps;
    }
  }

  // Jika tidak menemukan >= 2 komponen bersih, fallback ke detektor vertikal standar
  if (comps.length < 2) {
    return detectReceiptStripBoxes(isPaper, w, h).map((box) => {
      const cw = Math.max(1, box.x1 - box.x0 + 1);
      const ch = Math.max(1, box.y1 - box.y0 + 1);
      const ownerMask = new Uint8Array(cw * ch);
      for (let y = 0; y < ch; y++) {
        const sr = (box.y0 + y) * w + box.x0;
        const dr = y * cw;
        for (let x = 0; x < cw; x++) {
          ownerMask[dr + x] = isPaper[sr + x];
        }
      }
      return {box, ownerMask, cw, ch};
    });
  }

  // Urutkan komponen kiri -> kanan berdasarkan centroid X
  comps.sort((a, b) => a.sumX / a.area - b.sumX / b.area);

  // Ekspansi BFS multi-source HANYA ke piksel dMask === 1 agar seluruh kertas (termasuk tepi
  // yang tergerus bayangan/silau seperti 26-0285) kembali 100% utuh tanpa pernah menabrak tetangga
  // maupun meluber ke latar meja.
  const validIdSet = new Set(comps.map((c) => c.id));
  const dilatedLabels = new Int32Array(dTotal);
  const bfsQueue = new Int32Array(dTotal);
  let qHead = 0;
  let qTail = 0;
  for (let i = 0; i < dTotal; i++) {
    if (validIdSet.has(labels[i])) {
      dilatedLabels[i] = labels[i];
      bfsQueue[qTail++] = i;
    }
  }
  const maxGrowDist = Math.max(usedPasses + 2, 5);
  const bfsDist = new Uint16Array(dTotal);
  while (qHead < qTail) {
    const idx = bfsQueue[qHead++];
    const curD = bfsDist[idx];
    if (curD >= maxGrowDist) continue;
    const lbl = dilatedLabels[idx];
    const cy = Math.floor(idx / dw);
    const cx = idx - cy * dw;
    const tryPush = (nIdx: number) => {
      if (dilatedLabels[nIdx] === 0 && dMask[nIdx] === 1) {
        dilatedLabels[nIdx] = lbl;
        bfsDist[nIdx] = curD + 1;
        bfsQueue[qTail++] = nIdx;
      }
    };
    if (cx > 0) tryPush(idx - 1);
    if (cx + 1 < dw) tryPush(idx + 1);
    if (cy > 0) tryPush(idx - dw);
    if (cy + 1 < dh) tryPush(idx + dw);
  }

  // KRITIS: Isi penuh lubang tinta di DALAM tiap lembar struk per baris (row-wise hull)
  // supaya huruf gelap tebal (mis. OP : Jasir14, CIMOL BO, QR BCA, TIKTOK GO) tidak pernah
  // terlubangi menjadi putih! Hanya mengisi celah yang tidak berisi komponen lain.
  for (const comp of comps) {
    for (let y = 0; y < dh; y++) {
      const ro = y * dw;
      let firstX = -1;
      let lastX = -1;
      for (let x = 0; x < dw; x++) {
        if (dilatedLabels[ro + x] === comp.id) {
          if (firstX < 0) firstX = x;
          lastX = x;
        }
      }
      if (firstX >= 0 && lastX > firstX) {
        // Isi segmen kosong antar ujung kiri & kanan milik komponen yang sama
        for (let x = firstX; x <= lastX; x++) {
          const i = ro + x;
          if (dilatedLabels[i] === 0) {
            dilatedLabels[i] = comp.id;
          }
        }
      }
    }

    // Perbaiki takik (notch) ke dalam di tepi kiri/kanan strip miring akibat teks gelap
    // di pinggir kertas (mis. ITEM SALES, DISCOUNT BILL, Total Qty pada 26-0285 Strip 2)
    // yang membuat dMask 7x7 turun <50% tepat di tepi. Hanya mengisi piksel kosong (0)
    // dan dibatasi 2..10 sel agar tidak pernah meluber ke latar meja maupun strip tetangga.
    const rowLeft = new Int32Array(dh);
    const rowRight = new Int32Array(dh);
    rowLeft.fill(-1);
    rowRight.fill(-1);
    for (let y = 0; y < dh; y++) {
      const ro = y * dw;
      for (let x = 0; x < dw; x++) {
        if (dilatedLabels[ro + x] === comp.id) {
          if (rowLeft[y] < 0) rowLeft[y] = x;
          rowRight[y] = x;
        }
      }
    }

    const fillEdgeNotches = (isLeft: boolean) => {
      const maxGapRows = 28;
      const maxNotchDepth = 12;
      let y = 0;
      while (y < dh) {
        if (rowLeft[y] < 0) {
          y++;
          continue;
        }
        // Cari puncak lokal keluar (paling kiri untuk left edge, paling kanan untuk right edge)
        const baseVal = isLeft ? rowLeft[y] : rowRight[y];
        let matchedEnd = -1;
        for (let dy = 2; dy <= maxGapRows && y + dy < dh; dy++) {
          if (rowLeft[y + dy] < 0) break;
          const endVal = isLeft ? rowLeft[y + dy] : rowRight[y + dy];
          // Pastikan ada setidaknya 1 baris di tengah yang melesak ke dalam
          let hasNotch = false;
          let maxDepth = 0;
          for (let k = 1; k < dy; k++) {
            const expected = baseVal + ((endVal - baseVal) * k) / dy;
            const cur = isLeft ? rowLeft[y + k] : rowRight[y + k];
            const depth = isLeft ? cur - expected : expected - cur;
            if (depth >= 1.5) hasNotch = true;
            if (depth > maxDepth) maxDepth = depth;
          }
          if (hasNotch && maxDepth <= maxNotchDepth && Math.abs(endVal - baseVal) <= maxGapRows) {
            matchedEnd = y + dy;
            // Jangan berhenti terlalu cepat jika notch berlanjut tipis
            let stillNotched = false;
            if (y + dy + 1 < dh && rowLeft[y + dy + 1] >= 0) {
              const nextVal = isLeft ? rowLeft[y + dy + 1] : rowRight[y + dy + 1];
              const nextOuter = isLeft ? nextVal < endVal - 1 : nextVal > endVal + 1;
              if (nextOuter) stillNotched = true;
            }
            if (!stillNotched) break;
          }
        }
        if (matchedEnd > y) {
          const endVal = isLeft ? rowLeft[matchedEnd] : rowRight[matchedEnd];
          const span = matchedEnd - y;
          for (let k = 1; k < span; k++) {
            const ry = y + k;
            const ro = ry * dw;
            const target = Math.round(baseVal + ((endVal - baseVal) * k) / span);
            if (isLeft) {
              const curL = rowLeft[ry];
              if (target < curL && curL - target <= maxNotchDepth) {
                for (let x = curL - 1; x >= Math.max(0, target); x--) {
                  if (dilatedLabels[ro + x] === 0) {
                    dilatedLabels[ro + x] = comp.id;
                    rowLeft[ry] = x;
                  } else {
                    break; // Jangan pernah menimpa komponen tetangga
                  }
                }
              }
            } else {
              const curR = rowRight[ry];
              if (target > curR && target - curR <= maxNotchDepth) {
                for (let x = curR + 1; x <= Math.min(dw - 1, target); x++) {
                  if (dilatedLabels[ro + x] === 0) {
                    dilatedLabels[ro + x] = comp.id;
                    rowRight[ry] = x;
                  } else {
                    break; // Jangan pernah menimpa komponen tetangga
                  }
                }
              }
            }
          }
          y = matchedEnd;
        } else {
          y++;
        }
      }
    };

    fillEdgeNotches(true);
    fillEdgeNotches(false);
  }

  // Rapikan celah geometris antar strip bersebelahan: buang piksel batas yang dicuri melintasi
  // titik tengah garis tepi lurus dan pulihkan sudut terpotong (mis. ITEM SALES / DISCOUNT BILL
  // di kiri atas 26-0285 Strip 2) tanpa pernah menyentuh strip tetangga.
  if (comps.length >= 2) {
    const fitRobustLine = (pts: Array<{y: number; x: number}>): {slope: number; intercept: number} | null => {
      if (pts.length < 8) return null;
      const slopes: number[] = [];
      const stride = Math.max(1, Math.floor(pts.length / 16));
      for (let i = 0; i < pts.length; i += stride) {
        for (let j = i + stride; j < pts.length; j += stride) {
          const dy = pts[j].y - pts[i].y;
          if (Math.abs(dy) >= 6) {
            const s = (pts[j].x - pts[i].x) / dy;
            if (Math.abs(s) <= 0.35) slopes.push(s);
          }
        }
      }
      if (slopes.length === 0) return null;
      slopes.sort((a, b) => a - b);
      const slope = slopes[Math.floor(slopes.length / 2)];
      const intercepts = pts.map((p) => p.x - slope * p.y).sort((a, b) => a - b);
      const intercept = intercepts[Math.floor(intercepts.length / 2)];
      return {slope, intercept};
    };

    for (let cIdx = 0; cIdx < comps.length - 1; cIdx++) {
      const leftC = comps[cIdx];
      const rightC = comps[cIdx + 1];
      const yStart = Math.max(leftC.minY, rightC.minY);
      const yEnd = Math.min(leftC.maxY, rightC.maxY);
      if (yEnd - yStart < 12) continue;

      const leftRightPts: Array<{y: number; x: number}> = [];
      const rightLeftPts: Array<{y: number; x: number}> = [];
      const rSpanL = new Int32Array(dh).fill(-1);
      const rSpanR = new Int32Array(dh).fill(-1);

      for (let y = 0; y < dh; y++) {
        const ro = y * dw;
        let lMax = -1;
        let rMin = dw;
        for (let x = 0; x < dw; x++) {
          const lbl = dilatedLabels[ro + x];
          if (lbl === leftC.id && x > lMax) lMax = x;
          if (lbl === rightC.id && x < rMin) rMin = x;
        }
        rSpanL[y] = lMax;
        rSpanR[y] = rMin < dw ? rMin : -1;
        if (lMax >= 0 && rMin < dw && rMin - lMax >= 3) {
          leftRightPts.push({y, x: lMax});
          rightLeftPts.push({y, x: rMin});
        } else if (lMax >= 0 && rMin === dw) {
          leftRightPts.push({y, x: lMax});
        } else if (rMin < dw && lMax < 0) {
          rightLeftPts.push({y, x: rMin});
        }
      }

      const lineL = fitRobustLine(leftRightPts);
      const lineR = fitRobustLine(rightLeftPts);
      if (!lineL || !lineR) continue;

      for (let y = rightC.minY; y <= rightC.maxY; y++) {
        const predL = Math.round(lineL.slope * y + lineL.intercept);
        const predR = Math.round(lineR.slope * y + lineR.intercept);
        if (predR - predL < 1) continue;
        const seam = Math.floor((predL + predR) / 2);
        const ro = y * dw;

        // Buang piksel leftC yang meluber melewati garis seam ke area rightC
        if (rSpanL[y] >= seam) {
          for (let x = Math.max(0, seam); x <= Math.min(dw - 1, rSpanL[y]); x++) {
            if (dilatedLabels[ro + x] === leftC.id) {
              dilatedLabels[ro + x] = x >= predR ? rightC.id : 0;
            }
          }
        }

        // Pulihkan sudut kiri rightC yang terpotong notch hingga garis lurus predR (tetap >= seam + 1)
        const curRightL = rSpanR[y];
        if (curRightL >= 0 && curRightL - predR >= 2 && curRightL - predR <= 16) {
          const fillFrom = Math.max(seam + 1, predR);
          for (let x = fillFrom; x < curRightL; x++) {
            if (dilatedLabels[ro + x] === 0) {
              dilatedLabels[ro + x] = rightC.id;
            }
          }
        }
      }
    }
  }

  // Hitung ulang bounding box presisi dari dilatedLabels setelah hull-fill
  const results: StripComponent[] = [];
  const padPx = Math.max(8, Math.round(Math.min(w, h) * 0.008));
  for (const comp of comps) {
    let minDx = dw;
    let maxDx = 0;
    let minDy = dh;
    let maxDy = 0;
    let found = false;
    for (let y = 0; y < dh; y++) {
      const ro = y * dw;
      for (let x = 0; x < dw; x++) {
        if (dilatedLabels[ro + x] === comp.id) {
          if (x < minDx) minDx = x;
          if (x > maxDx) maxDx = x;
          if (y < minDy) minDy = y;
          if (y > maxDy) maxDy = y;
          found = true;
        }
      }
    }
    if (!found) continue;

    // Perluas margin kiri/kanan pada resolusi penuh (proporsional, maks ~64px) melintasi huruf tinta gelap
    // tepat di tepi kertas selama masih ada kertas asli (isPaper === 1), dengan batas ketat
    // titik tengah agar tidak pernah menyeberang ke komponen struk tetangga.
    const expandMargin = Math.max(20, Math.min(64, Math.round(w * 0.025)));
    const x0 = Math.max(0, minDx * scale - expandMargin);
    const y0 = Math.max(0, minDy * scale - padPx);
    const x1 = Math.min(w - 1, (maxDx + 1) * scale + expandMargin);
    const y1 = Math.min(h - 1, (maxDy + 1) * scale + padPx);
    const cw = Math.max(1, x1 - x0 + 1);
    const ch = Math.max(1, y1 - y0 + 1);
    const ownerMask = new Uint8Array(cw * ch);

    // Prekomputasi peta jarak komponen lain (dilasi 3x2 pada grid dw*dh) agar cek tetangga O(1)
    const otherNearMask = new Uint8Array(dTotal);
    for (let cy = 0; cy < dh; cy++) {
      const r = cy * dw;
      for (let cx = 0; cx < dw; cx++) {
        const lbl = dilatedLabels[r + cx];
        if (lbl !== 0 && lbl !== comp.id) {
          const yA = cy > 2 ? cy - 2 : 0;
          const yB = cy + 2 < dh ? cy + 2 : dh - 1;
          const xA = cx > 3 ? cx - 3 : 0;
          const xB = cx + 3 < dw ? cx + 3 : dw - 1;
          for (let ny = yA; ny <= yB; ny++) {
            const nr = ny * dw;
            for (let nx = xA; nx <= xB; nx++) {
              otherNearMask[nr + nx] = 1;
            }
          }
        }
      }
    }

    const rowBoundsL = new Int32Array(dh).fill(-1);
    const rowBoundsR = new Int32Array(dh).fill(dw);
    for (let dy = 0; dy < dh; dy++) {
      let lMax = -1;
      let rMin = dw;
      const yA = dy > 2 ? dy - 2 : 0;
      const yB = dy + 2 < dh ? dy + 2 : dh - 1;
      for (let ny = yA; ny <= yB; ny++) {
        const r = ny * dw;
        for (let x = 0; x < dw; x++) {
          const lbl = dilatedLabels[r + x];
          if (lbl !== 0 && lbl !== comp.id) {
            if (x < minDx && x > lMax) lMax = x;
            if (x > maxDx && x < rMin) rMin = x;
          }
        }
      }
      rowBoundsL[dy] = lMax;
      rowBoundsR[dy] = rMin;
    }

    let ownedPixels = 0;
    let tightMinX = cw;
    let tightMaxX = -1;
    const maxGapPx = 12;
    const maxWalkPx = expandMargin;
    for (let y = 0; y < ch; y++) {
      const gy = y0 + y;
      const dy = Math.min(dh - 1, Math.floor(gy / scale));
      const dRow = dy * dw;
      const pRow = gy * w;
      const oRow = y * cw;
      let firstOwned = -1;
      let lastOwned = -1;
      for (let x = 0; x < cw; x++) {
        const dx = Math.min(dw - 1, Math.floor((x0 + x) / scale));
        if (dilatedLabels[dRow + dx] === comp.id) {
          ownerMask[oRow + x] = 1;
          ownedPixels++;
          if (firstOwned < 0) firstOwned = x;
          lastOwned = x;
        }
      }
      if (firstOwned < 0) continue;

      const leftOtherMaxDx = rowBoundsL[dy];
      const rightOtherMinDx = rowBoundsR[dy];
      const minWalkGxL =
        leftOtherMaxDx >= 0
          ? Math.min(
              x0 + firstOwned,
              Math.ceil(((leftOtherMaxDx + 1) * scale + (x0 + firstOwned)) / 2) + 2,
            )
          : 0;
      const maxWalkGxR =
        rightOtherMinDx < dw
          ? Math.max(
              x0 + lastOwned,
              Math.floor(((x0 + lastOwned) + rightOtherMinDx * scale) / 2) - 2,
            )
          : w - 1;

      const curL = firstOwned;
      let gap = 0;
      const limitL = Math.min(curL, maxWalkPx, Math.max(0, x0 + curL - minWalkGxL));
      for (let d = 1; d <= limitL; d++) {
        const tx = curL - d;
        const gx = x0 + tx;
        const cdx = Math.min(dw - 1, Math.floor(gx / scale));
        if (otherNearMask[dRow + cdx]) break;
        if (isPaper[pRow + gx]) {
          for (let k = tx; k < firstOwned; k++) {
            if (!ownerMask[oRow + k]) {
              ownerMask[oRow + k] = 1;
              ownedPixels++;
            }
          }
          firstOwned = tx;
          gap = 0;
        } else {
          gap++;
          if (gap > maxGapPx) break;
        }
      }

      const curR = lastOwned;
      gap = 0;
      const limitR = Math.min(cw - 1 - curR, maxWalkPx, Math.max(0, maxWalkGxR - (x0 + curR)));
      for (let d = 1; d <= limitR; d++) {
        const tx = curR + d;
        const gx = x0 + tx;
        const cdx = Math.min(dw - 1, Math.floor(gx / scale));
        if (otherNearMask[dRow + cdx]) break;
        if (isPaper[pRow + gx]) {
          for (let k = lastOwned + 1; k <= tx; k++) {
            if (!ownerMask[oRow + k]) {
              ownerMask[oRow + k] = 1;
              ownedPixels++;
            }
          }
          lastOwned = tx;
          gap = 0;
        } else {
          gap++;
          if (gap > maxGapPx) break;
        }
      }
      if (firstOwned < tightMinX) tightMinX = firstOwned;
      if (lastOwned > tightMaxX) tightMaxX = lastOwned;
    }

    if (tightMaxX >= tightMinX && (tightMinX > 6 || cw - 1 - tightMaxX > 6)) {
      const tx0 = Math.max(0, x0 + tightMinX - 4);
      const tx1 = Math.min(w - 1, x0 + tightMaxX + 4);
      const tcw = Math.max(1, tx1 - tx0 + 1);
      const tightMask = new Uint8Array(tcw * ch);
      const copyOffset = tx0 - x0;
      for (let y = 0; y < ch; y++) {
        const srcOff = y * cw + copyOffset;
        const dstOff = y * tcw;
        tightMask.set(ownerMask.subarray(srcOff, srcOff + tcw), dstOff);
      }
      const paperFraction = ownedPixels / Math.max(1, tcw * ch);
      results.push({
        box: {x0: tx0, y0, x1: tx1, y1, paperFraction},
        ownerMask: tightMask,
        cw: tcw,
        ch,
      });
    } else {
      const paperFraction = ownedPixels / Math.max(1, cw * ch);
      results.push({
        box: {x0, y0, x1, y1, paperFraction},
        ownerMask,
        cw,
        ch,
      });
    }
  }

  return results;
}

function fitQuadraticEdge(pts: Array<{y: number; x: number}>): ((y: number) => number) | null {
  if (pts.length < 15) return null;
  const minY = pts[0].y;
  const maxY = pts[pts.length - 1].y;
  const spanY = maxY - minY;
  if (spanY < 60) return null;
  const nBins = 12;
  const binned: Array<{y: number; x: number}> = [];
  for (let b = 0; b < nBins; b++) {
    const by0 = minY + (b * spanY) / nBins;
    const by1 = minY + ((b + 1) * spanY) / nBins;
    const xs: number[] = [];
    const ys: number[] = [];
    for (const p of pts) {
      if (p.y >= by0 && p.y <= by1) {
        xs.push(p.x);
        ys.push(p.y);
      }
    }
    if (xs.length >= 3) {
      xs.sort((a, c) => a - c);
      ys.sort((a, c) => a - c);
      binned.push({x: xs[Math.floor(xs.length / 2)], y: ys[Math.floor(ys.length / 2)]});
    }
  }
  if (binned.length < 4) return null;
  const s0 = binned.length;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let s4 = 0;
  let sx0 = 0;
  let sx1 = 0;
  let sx2 = 0;
  for (const p of binned) {
    const t = (p.y - minY) / spanY;
    const t2 = t * t;
    s1 += t;
    s2 += t2;
    s3 += t2 * t;
    s4 += t2 * t2;
    sx0 += p.x;
    sx1 += p.x * t;
    sx2 += p.x * t2;
  }
  const A = [
    [s0, s1, s2, sx0],
    [s1, s2, s3, sx1],
    [s2, s3, s4, sx2],
  ];
  for (let col = 0; col < 3; col++) {
    let piv = col;
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    }
    [A[col], A[piv]] = [A[piv], A[col]];
    if (Math.abs(A[col][col]) < 1e-8) return null;
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const f = A[r][col] / A[col][col];
      for (let k = col; k < 4; k++) A[r][k] -= f * A[col][k];
    }
  }
  const c0 = A[0][3] / A[0][0];
  const c1 = A[1][3] / A[1][1];
  const c2 = A[2][3] / A[2][2];
  return (y: number) => {
    const t = Math.max(-0.08, Math.min(1.08, (y - minY) / spanY));
    return c0 + c1 * t + c2 * t * t;
  };
}

/**
 * Merapikan komponen struk yang mengalami distorsi lebar ekstrem akibat silau meja atau
 * bayangan sudut gelap (memicu hanya bila lebar baris tidak seragam).
 * Strip yang tepinya stabil tidak tersentuh agar tidak terjadi regresi.
 */
export function refineDistortedStripComponent(
  comp: StripComponent,
  isPaper: Uint8Array,
  neutralFloor: Uint8Array | undefined,
  fullW: number,
  inset = 3,
): {comp: StripComponent; paper: Uint8Array; triggered: boolean} {
  const {box, ownerMask, cw, ch} = comp;
  if (!neutralFloor || neutralFloor.length !== isPaper.length || ownerMask.length !== cw * ch) {
    return {comp, paper: isPaper, triggered: false};
  }
  const rowLeftRaw = new Int32Array(ch).fill(-1);
  const rowRightRaw = new Int32Array(ch).fill(-1);
  const widths: number[] = [];
  for (let y = 0; y < ch; y++) {
    let l = -1;
    let r = -1;
    const ro = y * cw;
    for (let x = 0; x < cw; x++) {
      if (ownerMask[ro + x]) {
        if (l < 0) l = x;
        r = x;
      }
    }
    rowLeftRaw[y] = l;
    rowRightRaw[y] = r;
    if (l >= 0 && r > l) widths.push(r - l + 1);
  }
  if (widths.length < 20) {
    return {comp, paper: isPaper, triggered: false};
  }
  const sortedW = [...widths].sort((a, b) => a - b);
  const p10 = sortedW[Math.floor(sortedW.length * 0.10)] || 0;
  const medW = sortedW[Math.floor(sortedW.length * 0.50)] || 0;
  const p75W = sortedW[Math.floor(sortedW.length * 0.75)] || 0;
  const p90 = sortedW[Math.floor(sortedW.length * 0.90)] || 0;
  const maxW = sortedW[sortedW.length - 1] || 0;
  if (!(medW >= 40 && (p90 > medW * 1.10 || p10 < medW * 0.86 || maxW > medW * 1.16))) {
    return {comp, paper: isPaper, triggered: false};
  }

  const refMinW = Math.max(medW * 0.94, p75W * 0.96);
  const leftPts: Array<{y: number; x: number}> = [];
  const rightPts: Array<{y: number; x: number}> = [];
  for (let y = 0; y < ch; y++) {
    if (rowLeftRaw[y] >= 0 && rowRightRaw[y] > rowLeftRaw[y]) {
      const rw = rowRightRaw[y] - rowLeftRaw[y] + 1;
      if (rw >= refMinW && rw <= medW * 1.03) {
        leftPts.push({y: box.y0 + y, x: box.x0 + rowLeftRaw[y]});
        rightPts.push({y: box.y0 + y, x: box.x0 + rowRightRaw[y]});
      }
    }
  }
  if (leftPts.length < 12) {
    leftPts.length = 0;
    rightPts.length = 0;
    for (let y = 0; y < ch; y++) {
      if (rowLeftRaw[y] >= 0 && rowRightRaw[y] > rowLeftRaw[y]) {
        const rw = rowRightRaw[y] - rowLeftRaw[y] + 1;
        if (rw >= medW * 0.88 && rw <= medW * 1.03) {
          leftPts.push({y: box.y0 + y, x: box.x0 + rowLeftRaw[y]});
          rightPts.push({y: box.y0 + y, x: box.x0 + rowRightRaw[y]});
        }
      }
    }
  }
  const predL = fitQuadraticEdge(leftPts);
  const predR = fitQuadraticEdge(rightPts);
  if (!predL || !predR) {
    return {comp, paper: isPaper, triggered: false};
  }

  const rowL = new Int32Array(ch).fill(-1);
  const rowR = new Int32Array(ch).fill(-1);
  const rowShaded = new Uint8Array(ch);
  const refinedPaper = new Uint8Array(isPaper);
  let minGx = fullW - 1;
  let maxGx = 0;
  for (let y = 0; y < ch; y++) {
    if (rowRightRaw[y] < 0) continue;
    const gy = box.y0 + y;
    const curW = rowRightRaw[y] - rowLeftRaw[y] + 1;
    const curRightGx = box.x0 + rowRightRaw[y];
    const boundL = Math.max(0, Math.round(predL(gy)) + inset);
    const boundR = Math.min(fullW - 1, Math.round(predR(gy)) - inset);
    const isShaded = curW < medW * 0.96 || boundR - curRightGx >= 6;
    let fX = -1;
    let lX = -1;
    for (let gx = boundL; gx <= boundR; gx++) {
      const oldX = gx - box.x0;
      const wasOwned = oldX >= 0 && oldX < cw && ownerMask[y * cw + oldX] === 1;
      const canRecover = isShaded && neutralFloor[gy * fullW + gx] === 1;
      if (wasOwned || canRecover) {
        if (fX < 0) fX = gx;
        lX = gx;
      }
    }
    if (fX >= 0 && lX > fX) {
      rowL[y] = fX;
      rowR[y] = lX;
      if (isShaded) {
        rowShaded[y] = 1;
        for (let gx = fX; gx <= lX; gx++) {
          if (neutralFloor[gy * fullW + gx] === 1) {
            refinedPaper[gy * fullW + gx] = 1;
          }
        }
      }
      if (fX < minGx) minGx = fX;
      if (lX > maxGx) maxGx = lX;
    }
  }
  if (maxGx <= minGx) {
    return {comp, paper: isPaper, triggered: false};
  }
  const refBox: StripBox = {
    x0: minGx,
    y0: box.y0,
    x1: maxGx,
    y1: box.y1,
    paperFraction: box.paperFraction,
  };
  const rcw = refBox.x1 - refBox.x0 + 1;
  const rch = refBox.y1 - refBox.y0 + 1;
  const refinedMask = new Uint8Array(rcw * rch);
  let owned = 0;
  for (let y = 0; y < rch; y++) {
    if (rowL[y] < 0) continue;
    for (let gx = rowL[y]; gx <= rowR[y]; gx++) {
      const oldX = gx - box.x0;
      if (rowShaded[y] || (oldX >= 0 && oldX < cw && ownerMask[y * cw + oldX])) {
        refinedMask[y * rcw + (gx - refBox.x0)] = 1;
        owned++;
      }
    }
  }
  refBox.paperFraction = owned / Math.max(1, rcw * rch);
  return {
    comp: {box: refBox, ownerMask: refinedMask, cw: rcw, ch: rch},
    paper: refinedPaper,
    triggered: true,
  };
}

/**
 * Mengubah 1 potongan struk menjadi gambar biner + flatGray anti-aliased di atas putih murni 255.
 * Bila `ownerMask` diberikan (dari segmentasi komponen 2D), piksel dari struk tetangga & bintik meja
 * otomatis diabaikan sehingga bebas garis zebra hitam dan aman untuk struk miring.
 */
export function binarizePaperStrip(
  gray: Uint8Array,
  isPaper: Uint8Array,
  fullW: number,
  box: StripBox,
  options?: {
    radius?: number;
    kOffset?: number;
    edgeErode?: number;
    loRatio?: number;
    hiRatio?: number;
    ownerMask?: Uint8Array;
  },
): {w: number; h: number; bin: Uint8Array; flatGray: Uint8Array} {
  const cw = Math.max(1, box.x1 - box.x0 + 1);
  const ch = Math.max(1, box.y1 - box.y0 + 1);
  const total = cw * ch;
  const ownerMask = options?.ownerMask;
  const hasOwnerMask = Boolean(ownerMask && ownerMask.length === total);

  const subGray = new Uint8Array(total);
  const subPaper = new Uint8Array(total);
  for (let y = 0; y < ch; y++) {
    const srcRow = (box.y0 + y) * fullW + box.x0;
    const dstRow = y * cw;
    for (let x = 0; x < cw; x++) {
      const idx = dstRow + x;
      const owned = !hasOwnerMask || ownerMask![idx] === 1;
      subPaper[idx] = owned ? isPaper[srcRow + x] : 0;
      subGray[idx] = gray[srcRow + x];
    }
  }

  const rE = options?.edgeErode ?? Math.max(1, Math.min(3, Math.round(cw / 260)));
  const eroded = new Uint8Array(total);
  const yStartAll = Math.min(ch - 1, rE);
  const yEndAll = Math.max(yStartAll, ch - 1 - rE);
  const minValidSpan = hasOwnerMask ? cw * 0.12 : cw * 0.25;
  for (let y = yStartAll; y <= yEndAll; y++) {
    const ro = y * cw;
    let firstX = -1;
    let lastX = -1;
    for (let x = 0; x < cw; x++) {
      const idx = ro + x;
      const isValidPaper = hasOwnerMask ? ownerMask![idx] === 1 : subPaper[idx] === 1;
      if (isValidPaper) {
        if (firstX < 0) firstX = x;
        lastX = x;
      }
    }
    if (firstX >= 0 && lastX - firstX > minValidSpan) {
      const xStart = Math.min(lastX, firstX + rE);
      const xEnd = Math.max(xStart, lastX - rE);
      for (let x = xStart; x <= xEnd; x++) {
        const idx = ro + x;
        if (!hasOwnerMask || ownerMask![idx] === 1) {
          eroded[idx] = 1;
        }
      }
    }
  }

  const rad = options?.radius ?? Math.max(14, Math.min(22, Math.round(cw / 28)));
  const kOffset = options?.kOffset ?? 14;
  const loRatio = options?.loRatio ?? 0.30;
  const hiRatio = options?.hiRatio ?? 0.95;
  const ratioSpan = Math.max(0.1, hiRatio - loRatio);
  const invRatioSpan255 = 255 / ratioSpan;
  const bin = new Uint8Array(total);
  const flatGray = new Uint8Array(total);
  bin.fill(255);
  flatGray.fill(255);

  // Hitung box sum 1D terpisah (horizontal + vertical sliding window) dalam Uint16/Uint32
  // agar cache-friendly & nol Float64Array ketika ukuran aman (<= 8M piksel, rad <= 60).
  if (rad <= 60 && cw > rad * 2 + 2 && ch > rad * 2 + 2) {
    const hSum = new Uint16Array(total);
    const hCnt = new Uint8Array(total);
    const sumBox = new Uint32Array(total);
    const cntBox = new Uint16Array(total);
    const wSpan = cw - rad;

    for (let y = 0; y < ch; y++) {
      const ro = y * cw;
      let rs = 0;
      let rc = 0;
      for (let x = 0; x <= rad; x++) {
        const i = ro + x;
        if (subPaper[i]) {
          rs += subGray[i];
          rc++;
        }
      }
      hSum[ro] = rs;
      hCnt[ro] = rc;
      for (let x = 1; x <= rad; x++) {
        const addI = ro + x + rad;
        if (subPaper[addI]) {
          rs += subGray[addI];
          rc++;
        }
        hSum[ro + x] = rs;
        hCnt[ro + x] = rc;
      }
      for (let x = rad + 1; x < wSpan; x++) {
        const addI = ro + x + rad;
        const remI = ro + x - rad - 1;
        if (subPaper[addI]) {
          rs += subGray[addI];
          rc++;
        }
        if (subPaper[remI]) {
          rs -= subGray[remI];
          rc--;
        }
        hSum[ro + x] = rs;
        hCnt[ro + x] = rc;
      }
      for (let x = wSpan; x < cw; x++) {
        const remI = ro + x - rad - 1;
        if (subPaper[remI]) {
          rs -= subGray[remI];
          rc--;
        }
        hSum[ro + x] = rs;
        hCnt[ro + x] = rc;
      }
    }

    const colS = new Uint32Array(cw);
    const colC = new Uint16Array(cw);
    for (let y = 0; y <= rad; y++) {
      const ro = y * cw;
      for (let x = 0; x < cw; x++) {
        colS[x] += hSum[ro + x];
        colC[x] += hCnt[ro + x];
      }
    }
    const isBrightBg = new Uint8Array(total);
    const chSpan = ch - rad;
    const processPass1Row = (y: number) => {
      const ro = y * cw;
      for (let x = 0; x < cw; x++) {
        const idx = ro + x;
        const s = colS[x];
        const c = colC[x];
        sumBox[idx] = s;
        cntBox[idx] = c;
        if (subPaper[idx] && c >= 8 && subGray[idx] * c >= s * 0.85) {
          isBrightBg[idx] = 1;
        }
      }
    };
    processPass1Row(0);
    for (let y = 1; y <= rad; y++) {
      const addOff = (y + rad) * cw;
      for (let x = 0; x < cw; x++) {
        colS[x] += hSum[addOff + x];
        colC[x] += hCnt[addOff + x];
      }
      processPass1Row(y);
    }
    for (let y = rad + 1; y < chSpan; y++) {
      const addOff = (y + rad) * cw;
      const remOff = (y - rad - 1) * cw;
      for (let x = 0; x < cw; x++) {
        colS[x] += hSum[addOff + x] - hSum[remOff + x];
        colC[x] += hCnt[addOff + x] - hCnt[remOff + x];
      }
      processPass1Row(y);
    }
    for (let y = chSpan; y < ch; y++) {
      const remOff = (y - rad - 1) * cw;
      for (let x = 0; x < cw; x++) {
        colS[x] -= hSum[remOff + x];
        colC[x] -= hCnt[remOff + x];
      }
      processPass1Row(y);
    }

    // Reuse hSum & hCnt for Pass 2 bright-background sum
    for (let y = 0; y < ch; y++) {
      const ro = y * cw;
      let rs = 0;
      let rc = 0;
      for (let x = 0; x <= rad; x++) {
        const i = ro + x;
        if (isBrightBg[i]) {
          rs += subGray[i];
          rc++;
        }
      }
      hSum[ro] = rs;
      hCnt[ro] = rc;
      for (let x = 1; x <= rad; x++) {
        const addI = ro + x + rad;
        if (isBrightBg[addI]) {
          rs += subGray[addI];
          rc++;
        }
        hSum[ro + x] = rs;
        hCnt[ro + x] = rc;
      }
      for (let x = rad + 1; x < wSpan; x++) {
        const addI = ro + x + rad;
        const remI = ro + x - rad - 1;
        if (isBrightBg[addI]) {
          rs += subGray[addI];
          rc++;
        }
        if (isBrightBg[remI]) {
          rs -= subGray[remI];
          rc--;
        }
        hSum[ro + x] = rs;
        hCnt[ro + x] = rc;
      }
      for (let x = wSpan; x < cw; x++) {
        const remI = ro + x - rad - 1;
        if (isBrightBg[remI]) {
          rs -= subGray[remI];
          rc--;
        }
        hSum[ro + x] = rs;
        hCnt[ro + x] = rc;
      }
    }

    colS.fill(0);
    colC.fill(0);
    for (let y = 0; y <= rad; y++) {
      const ro = y * cw;
      for (let x = 0; x < cw; x++) {
        colS[x] += hSum[ro + x];
        colC[x] += hCnt[ro + x];
      }
    }
    const finalizePass2Row = (y: number) => {
      const ro = y * cw;
      for (let x = 0; x < cw; x++) {
        const idx = ro + x;
        if (!eroded[idx]) continue;
        const pCnt = cntBox[idx];
        if (pCnt < 8) continue;
        const bgCnt = colC[x];
        const paperWhite = bgCnt >= 12 ? colS[x] / bgCnt : sumBox[idx] / pCnt;
        const v = subGray[idx];
        bin[idx] = v < paperWhite - kOffset && paperWhite > 52 ? 0 : 255;
        if (paperWhite > 35) {
          const gOut = (((v / paperWhite - loRatio) * invRatioSpan255) + 0.5) | 0;
          flatGray[idx] = gOut < 0 ? 0 : gOut > 255 ? 255 : gOut;
        }
      }
    };
    finalizePass2Row(0);
    for (let y = 1; y <= rad; y++) {
      const addOff = (y + rad) * cw;
      for (let x = 0; x < cw; x++) {
        colS[x] += hSum[addOff + x];
        colC[x] += hCnt[addOff + x];
      }
      finalizePass2Row(y);
    }
    for (let y = rad + 1; y < chSpan; y++) {
      const addOff = (y + rad) * cw;
      const remOff = (y - rad - 1) * cw;
      for (let x = 0; x < cw; x++) {
        colS[x] += hSum[addOff + x] - hSum[remOff + x];
        colC[x] += hCnt[addOff + x] - hCnt[remOff + x];
      }
      finalizePass2Row(y);
    }
    for (let y = chSpan; y < ch; y++) {
      const remOff = (y - rad - 1) * cw;
      for (let x = 0; x < cw; x++) {
        colS[x] -= hSum[remOff + x];
        colC[x] -= hCnt[remOff + x];
      }
      finalizePass2Row(y);
    }
    return {w: cw, h: ch, bin, flatGray};
  }

  // Fallback integral-image path untuk strip sangat kecil (< 2*rad+2)
  const integral = new Uint32Array(total);
  const pInt = new Uint32Array(total);
  for (let y = 0; y < ch; y++) {
    let rs = 0;
    let rp = 0;
    const ro = y * cw;
    for (let x = 0; x < cw; x++) {
      const idx = ro + x;
      const p = subPaper[idx];
      rs += p ? subGray[idx] : 0;
      rp += p;
      integral[idx] = (y > 0 ? integral[idx - cw] : 0) + rs;
      pInt[idx] = (y > 0 ? pInt[idx - cw] : 0) + rp;
    }
  }
  const bgIntegral = new Uint32Array(total);
  const bgInt = new Uint32Array(total);
  for (let y = 0; y < ch; y++) {
    const y1 = Math.max(0, y - rad);
    const y2 = Math.min(ch - 1, y + rad);
    const r1Off = (y1 - 1) * cw;
    const r2Off = y2 * cw;
    const ro = y * cw;
    const prevRow = ro - cw;
    let rs = 0;
    let rp = 0;
    for (let x = 0; x < cw; x++) {
      const idx = ro + x;
      let isBrightBg = 0;
      if (subPaper[idx]) {
        const x1 = x > rad ? x - rad : 0;
        const x2 = x + rad < cw ? x + rad : cw - 1;
        let sum = integral[r2Off + x2];
        let pCnt = pInt[r2Off + x2];
        if (y1 > 0) {
          sum -= integral[r1Off + x2];
          pCnt -= pInt[r1Off + x2];
          if (x1 > 0) {
            sum += integral[r1Off + x1 - 1];
            pCnt += pInt[r1Off + x1 - 1];
          }
        }
        if (x1 > 0) {
          sum -= integral[r2Off + x1 - 1];
          pCnt -= pInt[r2Off + x1 - 1];
        }
        if (pCnt >= 8 && subGray[idx] * pCnt >= sum * 0.85) {
          isBrightBg = 1;
        }
      }
      rs += isBrightBg ? subGray[idx] : 0;
      rp += isBrightBg;
      bgIntegral[idx] = (y > 0 ? bgIntegral[prevRow + x] : 0) + rs;
      bgInt[idx] = (y > 0 ? bgInt[prevRow + x] : 0) + rp;
    }
  }
  for (let y = 0; y < ch; y++) {
    const y1 = Math.max(0, y - rad);
    const y2 = Math.min(ch - 1, y + rad);
    const r1Off = (y1 - 1) * cw;
    const r2Off = y2 * cw;
    const ro = y * cw;
    for (let x = 0; x < cw; x++) {
      const idx = ro + x;
      if (!eroded[idx]) continue;
      const x1 = x > rad ? x - rad : 0;
      const x2 = x + rad < cw ? x + rad : cw - 1;
      let sum = integral[r2Off + x2];
      let pCnt = pInt[r2Off + x2];
      let bgSum = bgIntegral[r2Off + x2];
      let bgCnt = bgInt[r2Off + x2];
      if (y1 > 0) {
        sum -= integral[r1Off + x2];
        pCnt -= pInt[r1Off + x2];
        bgSum -= bgIntegral[r1Off + x2];
        bgCnt -= bgInt[r1Off + x2];
        if (x1 > 0) {
          sum += integral[r1Off + x1 - 1];
          pCnt += pInt[r1Off + x1 - 1];
          bgSum += bgIntegral[r1Off + x1 - 1];
          bgCnt += bgInt[r1Off + x1 - 1];
        }
      }
      if (x1 > 0) {
        sum -= integral[r2Off + x1 - 1];
        pCnt -= pInt[r2Off + x1 - 1];
        bgSum -= bgIntegral[r2Off + x1 - 1];
        bgCnt -= bgInt[r2Off + x1 - 1];
      }
      if (pCnt < 8) continue;
      const paperWhite = bgCnt >= 12 ? bgSum / bgCnt : sum / pCnt;
      const v = subGray[idx];
      bin[idx] = v < paperWhite - kOffset && paperWhite > 52 ? 0 : 255;
      if (paperWhite > 35) {
        const gOut = (((v / paperWhite - loRatio) * invRatioSpan255) + 0.5) | 0;
        flatGray[idx] = gOut < 0 ? 0 : gOut > 255 ? 255 : gOut;
      }
    }
  }

  return {w: cw, h: ch, bin, flatGray};
}

/**
 * Mencari sudut kemiringan (deskew) tiap lembar struk menggunakan varians proyeksi
 * horizontal piksel tinta (pencarian coarse-to-fine 2 tahap). Mengembalikan derajat rotasi koreksi.
 */
export function findStripSkewAngle(
  w: number,
  h: number,
  bin: Uint8Array,
  maxDeg = 10,
  stepDeg = 0.5,
): number {
  const scale = Math.max(1, Math.floor(w / 220));
  const sw = Math.floor(w / scale);
  const sh = Math.floor(h / scale);
  if (sw < 20 || sh < 20) return 0;

  const pts: number[] = [];
  for (let y = 0; y < sh; y++) {
    const sy = y * scale;
    const ro = sy * w;
    for (let x = 0; x < sw; x++) {
      if (bin[ro + x * scale] < 128) {
        pts.push(x - sw / 2, y - sh / 2);
      }
    }
  }
  if (pts.length < 120) return 0;

  const maxDim = Math.ceil(Math.hypot(sw, sh));
  const hist = new Uint32Array(maxDim + 4);
  const offset = Math.floor(maxDim / 2);
  const nPts = pts.length;

  const evalAngle = (deg: number): number => {
    const rad = (deg * Math.PI) / 180;
    const sinA = Math.sin(rad);
    const cosA = Math.cos(rad);
    hist.fill(0);
    for (let i = 0; i < nPts; i += 2) {
      const ny = Math.round(pts[i] * sinA + pts[i + 1] * cosA) + offset;
      if (ny >= 0 && ny < hist.length) hist[ny]++;
    }
    let sumSq = 0;
    for (let y = 0; y < hist.length; y++) {
      const v = hist[y];
      sumSq += v * v;
    }
    return sumSq;
  };

  let bestAngle = 0;
  let bestVar = -1;
  const totalSteps = Math.floor((maxDeg * 2) / Math.max(0.05, stepDeg)) + 1;
  if (totalSteps <= 15) {
    for (let deg = -maxDeg; deg <= maxDeg + 1e-6; deg += stepDeg) {
      const s = evalAngle(deg);
      if (s > bestVar) {
        bestVar = s;
        bestAngle = deg;
      }
    }
    return Number(bestAngle.toFixed(1));
  }

  const coarseMult = Math.max(3, Math.round(1.0 / Math.max(0.05, stepDeg)));
  const coarseStep = stepDeg * coarseMult;
  const coarseScored: Array<{deg: number; score: number}> = [];
  for (let deg = -maxDeg; deg <= maxDeg + 1e-6; deg += coarseStep) {
    const s = evalAngle(deg);
    coarseScored.push({deg, score: s});
    if (s > bestVar) {
      bestVar = s;
      bestAngle = deg;
    }
  }
  coarseScored.sort((a, b) => b.score - a.score);
  const tested = new Set<number>(coarseScored.map((c) => Math.round(c.deg * 1000)));
  for (let c = 0; c < Math.min(2, coarseScored.length); c++) {
    const center = coarseScored[c].deg;
    const minFine = Math.max(-maxDeg, center - coarseStep + stepDeg);
    const maxFine = Math.min(maxDeg, center + coarseStep - stepDeg);
    for (let deg = minFine; deg <= maxFine + 1e-6; deg += stepDeg) {
      const k = Math.round(deg * 1000);
      if (tested.has(k)) continue;
      tested.add(k);
      const s = evalAngle(deg);
      if (s > bestVar) {
        bestVar = s;
        bestAngle = deg;
      }
    }
  }

  return Number(bestAngle.toFixed(1));
}

function trimWhiteBorderGray(
  w: number,
  h: number,
  data: Uint8Array,
  pad = 24,
  inkThresh = 210,
): {w: number; h: number; data: Uint8Array} {
  let minX = w;
  let maxX = 0;
  let minY = h;
  let maxY = 0;
  let found = false;
  for (let y = 0; y < h; y++) {
    const ro = y * w;
    for (let x = 0; x < w; x++) {
      if (data[ro + x] < inkThresh) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        found = true;
      }
    }
  }
  if (!found || maxX <= minX || maxY <= minY) {
    return {w, h, data};
  }
  const x0 = Math.max(0, minX - pad);
  const y0 = Math.max(0, minY - pad);
  const x1 = Math.min(w - 1, maxX + pad);
  const y1 = Math.min(h - 1, maxY + pad);
  const cw = x1 - x0 + 1;
  const ch = y1 - y0 + 1;
  const out = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) {
    out.set(data.subarray((y0 + y) * w + x0, (y0 + y) * w + x0 + cw), y * cw);
  }
  return {w: cw, h: ch, data: out};
}

export function rotateAndCropGrayBilinear(
  w: number,
  h: number,
  src: Uint8Array,
  deg: number,
  pad = 28,
  binForPiecewise?: Uint8Array,
  applyPiecewise = true,
): {w: number; h: number; data: Uint8Array; bin?: Uint8Array} {
  const rotatePair = (
    buf: Uint8Array,
    optBin: Uint8Array | undefined,
    angleDeg: number,
  ): {w: number; h: number; data: Uint8Array; bin?: Uint8Array} => {
    if (Math.abs(angleDeg) < 0.35) {
      return {w, h, data: buf, bin: optBin};
    }
    const rad = (angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const rw = Math.ceil(Math.abs(w * cos) + Math.abs(h * sin));
    const rh = Math.ceil(Math.abs(w * sin) + Math.abs(h * cos));
    const dst = new Uint8Array(rw * rh);
    dst.fill(255);
    const dstBin = optBin ? new Uint8Array(rw * rh) : undefined;
    if (dstBin) dstBin.fill(255);
    const cx = w / 2;
    const cy = h / 2;
    const ncx = rw / 2;
    const ncy = rh / 2;
    const wMax = w - 1;
    const hMax = h - 1;
    for (let y = 0; y < rh; y++) {
      const dy = y - ncy;
      const dstRow = y * rw;
      const baseFx = dy * sin + cx - ncx * cos;
      const baseFy = dy * cos + cy + ncx * sin;
      for (let x = 0; x < rw; x++) {
        const fx = x * cos + baseFx;
        const fy = -x * sin + baseFy;
        if (fx >= 0 && fx < wMax && fy >= 0 && fy < hMax) {
          const x0 = fx | 0;
          const y0 = fy | 0;
          const tx = fx - x0;
          const ty = fy - y0;
          const r0 = y0 * w + x0;
          const r1 = r0 + w;
          const p00 = buf[r0];
          const p10 = buf[r1];
          const top = p00 + tx * (buf[r0 + 1] - p00);
          const bot = p10 + tx * (buf[r1 + 1] - p10);
          dst[dstRow + x] = (top + ty * (bot - top) + 0.5) | 0;
          if (dstBin && optBin) {
            const b00 = optBin[r0];
            const b10 = optBin[r1];
            const bTop = b00 + tx * (optBin[r0 + 1] - b00);
            const bBot = b10 + tx * (optBin[r1 + 1] - b10);
            dstBin[dstRow + x] = bTop + ty * (bBot - bTop) < 176 ? 0 : 255;
          }
        }
      }
    }
    return {w: rw, h: rh, data: dst, bin: dstBin};
  };

  const hasBin = Boolean(binForPiecewise && binForPiecewise.length === w * h);
  const rotated = rotatePair(src, hasBin ? binForPiecewise : undefined, deg);
  const rotW = rotated.w;
  const rotH = rotated.h;
  let rotData = rotated.data;
  let rotBinData = rotated.bin;

  if (applyPiecewise && rotBinData && rotH >= 240) {
    let inkTop = rotH;
    let inkBot = 0;
    for (let y = 0; y < rotH; y++) {
      const ro = y * rotW;
      for (let x = 0; x < rotW; x++) {
        if (rotData[ro + x] < 200) {
          if (y < inkTop) inkTop = y;
          if (y > inkBot) inkBot = y;
          break;
        }
      }
    }
    const spanY = inkBot - inkTop;
    if (spanY >= 180) {
      const nBands = 5;
      const centers: number[] = [];
      const slopes: number[] = [];
      for (let b = 0; b < nBands; b++) {
        const cy = inkTop + ((b + 0.5) * spanY) / nBands;
        const half = Math.max(60, (spanY / nBands) * 0.75);
        const by0 = Math.max(0, Math.floor(cy - half));
        const by1 = Math.min(rotH, Math.ceil(cy + half));
        const subBin = rotBinData.subarray(by0 * rotW, by1 * rotW);
        const bandDeg = Math.max(-4.5, Math.min(4.5, findStripSkewAngle(rotW, by1 - by0, subBin, 5, 0.25)));
        centers.push(cy);
        slopes.push(Math.tan((bandDeg * Math.PI) / 180));
      }
      const maxAbsSlope = slopes.reduce((m, s) => Math.max(m, Math.abs(s)), 0);
      if (maxAbsSlope >= 0.008) {
        const smoothSlopes = slopes.map((s, idx) => {
          const prev = slopes[Math.max(0, idx - 1)];
          const next = slopes[Math.min(slopes.length - 1, idx + 1)];
          return (prev + 2 * s + next) / 4;
        });
        const slopeAtY = (y: number): number => {
          if (y <= centers[0]) return smoothSlopes[0];
          if (y >= centers[nBands - 1]) return smoothSlopes[nBands - 1];
          for (let i = 0; i < nBands - 1; i++) {
            if (y >= centers[i] && y <= centers[i + 1]) {
              const t = (y - centers[i]) / (centers[i + 1] - centers[i]);
              return smoothSlopes[i] * (1 - t) + smoothSlopes[i + 1] * t;
            }
          }
          return 0;
        };
        const cx = rotW / 2;
        const sheared = new Uint8Array(rotW * rotH);
        sheared.fill(255);
        const shearedBin = new Uint8Array(rotW * rotH);
        shearedBin.fill(255);
        const rotHMinus1 = rotH - 1;
        for (let y = 0; y < rotH; y++) {
          const s = slopeAtY(y);
          const dstRow = y * rotW;
          for (let x = 0; x < rotW; x++) {
            const fy = y - (x - cx) * s;
            if (fy >= 0 && fy < rotHMinus1) {
              const y0 = fy | 0;
              const ty = fy - y0;
              const idx0 = y0 * rotW + x;
              const v0 = rotData[idx0];
              sheared[dstRow + x] = (v0 + ty * (rotData[idx0 + rotW] - v0) + 0.5) | 0;
              const b0 = rotBinData[idx0];
              shearedBin[dstRow + x] = b0 + ty * (rotBinData[idx0 + rotW] - b0) < 176 ? 0 : 255;
            }
          }
        }
        rotData = sheared;
        rotBinData = shearedBin;
      }
    }
  }

  let minX = rotW;
  let maxX = 0;
  let minY = rotH;
  let maxY = 0;
  let found = false;
  for (let y = 0; y < rotH; y++) {
    const ro = y * rotW;
    for (let x = 0; x < rotW; x++) {
      if (rotData[ro + x] < 210) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        found = true;
      }
    }
  }
  if (!found || maxX <= minX || maxY <= minY) {
    return {w: rotW, h: rotH, data: rotData, bin: rotBinData};
  }

  const x0 = Math.max(0, minX - pad);
  const y0 = Math.max(0, minY - pad);
  const x1 = Math.min(rotW - 1, maxX + pad);
  const y1 = Math.min(rotH - 1, maxY + pad);
  const cw = x1 - x0 + 1;
  const ch = y1 - y0 + 1;
  const out = new Uint8Array(cw * ch);
  const outBin = rotBinData ? new Uint8Array(cw * ch) : undefined;
  for (let y = 0; y < ch; y++) {
    const sStart = (y0 + y) * rotW + x0;
    out.set(rotData.subarray(sStart, sStart + cw), y * cw);
    if (outBin && rotBinData) {
      outBin.set(rotBinData.subarray(sStart, sStart + cw), y * cw);
    }
  }
  return {w: cw, h: ch, data: out, bin: outBin};
}

export function cropGraySubRect(
  w: number,
  h: number,
  buf: Uint8Array,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): {w: number; h: number; data: Uint8Array} {
  const cx0 = Math.max(0, x0);
  const cy0 = Math.max(0, y0);
  const cx1 = Math.min(w - 1, x1);
  const cy1 = Math.min(h - 1, y1);
  const cw = Math.max(1, cx1 - cx0 + 1);
  const ch = Math.max(1, cy1 - cy0 + 1);
  const out = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) {
    out.set(buf.subarray((cy0 + y) * w + cx0, (cy0 + y) * w + cx0 + cw), y * cw);
  }
  return {w: cw, h: ch, data: out};
}

/**
 * Estimasi sudut lokal berbasis proyeksi Radon terhalus bilinear coarse-to-fine pada sub-blok kecil.
 */
export function findLocalBlockSkew(
  w: number,
  h: number,
  bin: Uint8Array,
  maxDeg = 5.5,
  stepDeg = 0.25,
): number {
  const scale = Math.max(1, Math.floor(w / 180));
  const sw = Math.floor(w / scale);
  const sh = Math.floor(h / scale);
  if (sw < 16 || sh < 16) return 0;
  const pts: number[] = [];
  for (let y = 0; y < sh; y++) {
    const sy = y * scale;
    const ro = sy * w;
    for (let x = 0; x < sw; x++) {
      if (bin[ro + x * scale] < 128) pts.push(x - sw / 2, y - sh / 2);
    }
  }
  if (pts.length < 40) return 0;
  const maxDim = Math.ceil(Math.hypot(sw, sh)) + 6;
  const hist = new Float64Array(maxDim);
  const offset = Math.floor(maxDim / 2) + 1;
  const nPts = pts.length;
  const maxD2 = maxDim - 2;

  const evalAngle = (deg: number): number => {
    const rad = (deg * Math.PI) / 180;
    const sinA = Math.sin(rad);
    const cosA = Math.cos(rad);
    hist.fill(0);
    for (let i = 0; i < nPts; i += 2) {
      const f = pts[i] * sinA + pts[i + 1] * cosA + offset;
      const y0 = Math.floor(f);
      const t = f - y0;
      if (y0 >= 0 && y0 + 1 < maxDim) {
        hist[y0] += 1 - t;
        hist[y0 + 1] += t;
      }
    }
    let sumSq = 0;
    for (let y = 2; y < maxD2; y++) {
      const v = (hist[y - 2] + 4 * hist[y - 1] + 6 * hist[y] + 4 * hist[y + 1] + hist[y + 2]) * 0.0625;
      sumSq += v * v;
    }
    return sumSq;
  };

  let bestAngle = 0;
  let bestVar = -1;
  const totalSteps = Math.floor((maxDeg * 2) / Math.max(0.05, stepDeg)) + 1;
  if (totalSteps <= 15) {
    for (let deg = -maxDeg; deg <= maxDeg + 1e-6; deg += stepDeg) {
      const s = evalAngle(deg);
      if (s > bestVar) {
        bestVar = s;
        bestAngle = deg;
      }
    }
    return Number(bestAngle.toFixed(2));
  }

  const coarseMult = Math.max(3, Math.round(1.0 / Math.max(0.05, stepDeg)));
  const coarseStep = stepDeg * coarseMult;
  const coarseScored: Array<{deg: number; score: number}> = [];
  for (let deg = -maxDeg; deg <= maxDeg + 1e-6; deg += coarseStep) {
    const s = evalAngle(deg);
    coarseScored.push({deg, score: s});
    if (s > bestVar) {
      bestVar = s;
      bestAngle = deg;
    }
  }
  coarseScored.sort((a, b) => b.score - a.score);
  const tested = new Set<number>(coarseScored.map((c) => Math.round(c.deg * 1000)));
  for (let c = 0; c < Math.min(2, coarseScored.length); c++) {
    const center = coarseScored[c].deg;
    const minFine = Math.max(-maxDeg, center - coarseStep + stepDeg);
    const maxFine = Math.min(maxDeg, center + coarseStep - stepDeg);
    for (let deg = minFine; deg <= maxFine + 1e-6; deg += stepDeg) {
      const k = Math.round(deg * 1000);
      if (tested.has(k)) continue;
      tested.add(k);
      const s = evalAngle(deg);
      if (s > bestVar) {
        bestVar = s;
        bestAngle = deg;
      }
    }
  }
  return Number(bestAngle.toFixed(2));
}

/**
 * Meluruskan lengkungan U / ∩ di dalam satu blok kategori dengan mengukur kemiringan
 * separuh kiri [0..48%] dan kanan [40..100%] secara terpisah lalu mengintegrasikan kurva
 * kemiringan halus (smoothstep pada 30%..70% lebar) tanpa garis sambungan.
 */
export function unarchCategoryBlock(
  w: number,
  h: number,
  flatGray: Uint8Array,
  bin: Uint8Array,
  pad = 20,
): {w: number; h: number; data: Uint8Array; leftDeg: number; rightDeg: number} {
  if (w < 40 || h < 24) {
    return {w, h, data: flatGray, leftDeg: 0, rightDeg: 0};
  }
  const leftSplit = Math.floor(w * 0.48);
  const rightStart = Math.floor(w * 0.40);
  const lBin = cropGraySubRect(w, h, bin, 0, 0, leftSplit, h - 1);
  const rBin = cropGraySubRect(w, h, bin, rightStart, 0, w - 1, h - 1);
  const leftDeg = findLocalBlockSkew(lBin.w, lBin.h, lBin.data, 5.5, 0.25);
  const rightDeg = findLocalBlockSkew(rBin.w, rBin.h, rBin.data, 5.5, 0.25);
  const sL = Math.tan((leftDeg * Math.PI) / 180);
  const sR = Math.tan((rightDeg * Math.PI) / 180);

  const shiftY = new Float32Array(w);
  const cx = Math.floor(w / 2);
  const slopeAtX = (x: number): number => {
    const xf = x / Math.max(1, w - 1);
    if (xf <= 0.30) return sL;
    if (xf >= 0.70) return sR;
    const t = (xf - 0.30) / 0.40;
    const smooth = t * t * (3 - 2 * t);
    return sL * (1 - smooth) + sR * smooth;
  };
  for (let x = cx + 1; x < w; x++) shiftY[x] = shiftY[x - 1] - slopeAtX(x);
  for (let x = cx - 1; x >= 0; x--) shiftY[x] = shiftY[x + 1] + slopeAtX(x);

  const outH = h + pad * 2;
  const outW = w + pad * 2;
  const out = new Uint8Array(outW * outH);
  out.fill(255);
  for (let y = 0; y < outH; y++) {
    const dstRow = y * outW;
    for (let x = 0; x < w; x++) {
      const fy = y - pad + shiftY[x];
      if (fy >= 0 && fy < h - 1) {
        const y0 = Math.floor(fy);
        const ty = fy - y0;
        const v = flatGray[y0 * w + x] * (1 - ty) + flatGray[(y0 + 1) * w + x] * ty;
        out[dstRow + x + pad] = Math.round(v);
      }
    }
  }
  const cropped = trimWhiteBorderGray(outW, outH, out, 20);
  return {...cropped, leftDeg, rightDeg};
}

export interface CategoryAnchorLine {
  y0: number;
  y1: number;
  text: string;
}

/**
 * Mengurai output TSV Tesseract menjadi daftar baris beserta koordinat vertikal pada skala
 * gambar belum diperbesar (`upscaleFactor`).
 */
export function parseTsvLinesScaled(
  tsv: string,
  upscaleFactor = 1,
): CategoryAnchorLine[] {
  return parseTsvLinesAtScale(tsv, upscaleFactor);
}

/**
 * Mendeteksi baris jangkar header `Category:...` dari TSV Pass-1 untuk pemotongan per kategori.
 */
export function parseCategoryAnchorsFromTsv(
  tsv: string,
  upscaleFactor = 1,
): CategoryAnchorLine[] {
  return extractCategoryAnchorsFromTsv(tsv, upscaleFactor);
}

/**
 * Menggabungkan baris harga & subtotal yang terbelah oleh lengkungan kertas menjadi 1 baris utuh
 * hanya ketika `unitPrice * qty === lineTotal` (toleransi <= 100), mis.:
 *   "MIX AYAM 22.000 1\nBEEF 22.000" -> "MIX AYAM BEEF 22.000 1 22.000".
 */
export function mergeSplitPriceAndTotalLines(text: string): string {
  if (!text) return '';
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const out: string[] = [];
  const headWithQtyRe = /^(.+?)\s+(\d{1,3})[.,](\d{3})\s+(\d{1,2})[^\d\n]{0,3}\s*$/;
  const headNoQtyRe = /^(.+?)\s+(\d{1,3})[.,](\d{3})(?:\s*[|\]\)'"]+)?\s*$/;
  const tailQtyTotalRe = /^(?:[^\d\n]{0,20}\s+)?(\d{1,2})\s+(\d{1,3})[.,](\d{3})\s*$/;
  const tailTotalRe = /^(?:.{0,24}?\s+)?(\d{1,3})[.,](\d{3})\s*$/;
  const alreadyCompleteRe = /\b\d{1,3}[.,]\d{3}\s+\d{1,2}\s+\d{1,3}[.,]\d{3}\b/;
  const cleanTailLabel = (rawTail: string): string => {
    const cleaned = rawTail
      .replace(/^[^A-Za-z]+/, '')
      .replace(/[^A-Za-z\s]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || /^(?:[17Il|!]{1,3}a|zz?a)\s+pors[it]\b/i.test(cleaned)) return '';
    if (!/[A-Za-z]{2,}/.test(cleaned)) return '';
    return cleaned;
  };
  for (let i = 0; i < lines.length; i++) {
    const cur = lines[i];
    const trimmed = cur.trim();
    if (
      i + 1 < lines.length &&
      trimmed &&
      !alreadyCompleteRe.test(trimmed) &&
      !/^\(?total\b/i.test(trimmed) &&
      !/\bcategory\s*:/i.test(trimmed)
    ) {
      const nextTrimmed = lines[i + 1].trim();
      const canMergeNext =
        Boolean(nextTrimmed) &&
        !/^\(?total\b/i.test(nextTrimmed) &&
        !/\bcategory\s*:/i.test(nextTrimmed) &&
        !alreadyCompleteRe.test(nextTrimmed);
      if (canMergeNext) {
        // Pattern 1: "name1 unitPrice qty\n[frag] lineTotal" (also handles garbled split qty like "1s" when tot / up is exact)
        const hm = headWithQtyRe.exec(trimmed);
        if (hm) {
          const tm = tailTotalRe.exec(nextTrimmed);
          if (tm) {
            const up = parseInt(hm[2], 10) * 1000 + parseInt(hm[3], 10);
            let q = parseInt(hm[4], 10);
            const tot = parseInt(tm[1], 10) * 1000 + parseInt(tm[2], 10);
            const exactOk = up > 0 && q > 0 && q <= 60 && tot > 0 && Math.abs(up * q - tot) <= 100;
            let inferredOk = false;
            if (!exactOk && up > 0 && tot > 0 && tot % up === 0) {
              const tailTok = trimmed.slice(trimmed.lastIndexOf(hm[4])).trim();
              const expectedQ = tot / up;
              if (
                expectedQ >= 1 &&
                expectedQ <= 60 &&
                /[sSgGqQbBoO!|lI\]§]/.test(tailTok) &&
                String(expectedQ).startsWith(hm[4])
              ) {
                q = expectedQ;
                inferredOk = true;
              }
            }
            if (exactOk || inferredOk) {
              const rawTail = nextTrimmed.slice(0, nextTrimmed.lastIndexOf(tm[1])).trim();
              const nameTail = cleanTailLabel(rawTail);
              const joinedName = nameTail ? `${hm[1].trim()} ${nameTail}` : hm[1].trim();
              out.push(`${joinedName} ${hm[2]}.${hm[3]} ${q} ${tm[1]}.${tm[2]}`);
              i++;
              continue;
            }
          }
        }
        // Pattern 2: "name1 unitPrice\n[frag] qty lineTotal"
        const hnq = headNoQtyRe.exec(trimmed);
        if (hnq) {
          const tq = tailQtyTotalRe.exec(nextTrimmed);
          if (tq) {
            const up = parseInt(hnq[2], 10) * 1000 + parseInt(hnq[3], 10);
            const q = parseInt(tq[1], 10);
            const tot = parseInt(tq[2], 10) * 1000 + parseInt(tq[3], 10);
            if (up > 0 && q > 0 && q <= 60 && tot > 0 && Math.abs(up * q - tot) <= 100) {
              const qtyPos = nextTrimmed.lastIndexOf(tq[1], Math.max(0, nextTrimmed.lastIndexOf(tq[2]) - 1));
              const nameTail = cleanTailLabel(qtyPos > 0 ? nextTrimmed.slice(0, qtyPos) : '');
              const joinedName = nameTail ? `${hnq[1].trim()} ${nameTail}` : hnq[1].trim();
              out.push(`${joinedName} ${hnq[2]}.${hnq[3]} ${q} ${tq[2]}.${tq[3]}`);
              i++;
              continue;
            }
          }
          // Pattern 3: "name1 unitPrice\n[frag] lineTotal" where unitPrice === lineTotal (qty = 1)
          const t1 = tailTotalRe.exec(nextTrimmed);
          if (t1) {
            const up = parseInt(hnq[2], 10) * 1000 + parseInt(hnq[3], 10);
            const tot = parseInt(t1[1], 10) * 1000 + parseInt(t1[2], 10);
            if (up > 0 && tot === up) {
              const rawTail = nextTrimmed.slice(0, nextTrimmed.lastIndexOf(t1[1])).trim();
              const nameTail = cleanTailLabel(rawTail);
              const joinedName = nameTail ? `${hnq[1].trim()} ${nameTail}` : hnq[1].trim();
              out.push(`${joinedName} ${hnq[2]}.${hnq[3]} 1 ${t1[1]}.${t1[2]}`);
              i++;
              continue;
            }
          }
        }
      }
    }
    out.push(cur);
  }
  return out.join('\n');
}

export function normalizeAnchorCategoryLine(rawAnchor: string): string | null {
  const s = rawAnchor.toLowerCase();
  if (/bund|bung[1l]|\bbum\b|\bb[a4][il]g\b|\bcategory\s*[:\s]\s*b[uy]\b/.test(s)) return 'Category:Bundling';
  if (/mix|m[i1l]x|h[i1l]x|n[i1l]x|col\s*mc|\b[nhk][i1l]x\b|c[i1]n[o0][l1\]\)]?[\]\s]*[i1l]x\b/.test(s)) return 'Category:Cimol Mix';
  if (/moz+a|noz+a|hoz+e|maz+a|muzz?a|mazz/.test(s)) return 'Category:Cimol Mozza';
  if (/kuah|kuch|xuah/.test(s)) return 'Category:Cimol Kuah';
  if (/bojot/.test(s)) return 'Category:Cimol Bojot';
  if (/(?:beef|beet|\bbee\b|cim[uo][i1l]\s*[pb]?e[sf]?\b)/.test(s)) return 'Category:Cimol Beef';
  if (/ayam|ayan|ayar|av[a4][mn]|\by[a4][mn]\b/.test(s)) return 'Category:Cimol Ayam';
  if (/frozen/.test(s)) return 'Category:Cimol Frozen';
  if (/mineral|aqua/.test(s)) return 'Category:Air Mineral';
  return null;
}

export function scoreHeaderOcrPass(text: string, conf: number): number {
  if (!text || !text.trim()) return -1;
  let score = conf * 0.15;
  if (/\breport\s*n[o0]\s*[:;=-]?\s*\d{2}-\d{4}\b/i.test(text)) score += 35;
  else if (/\breport\s*n[o0]\b/i.test(text)) score += 10;
  if (/\b(?:op|operator|kasir)\s*[:;=-]\s*[A-Za-z0-9_.-]{2,}/i.test(text)) score += 20;
  if (/\bsales\s+receipt\s*[:;=-]?\s*\d{2,4}\b/i.test(text)) score += 10;
  else if (/\bsales\s+receipt\s*[:;=-]?\s*\d{1}\b/i.test(text)) score += 6;
  if (/\btotal\s+customer\s*[:;=-]?\s*\d{2,4}\b/i.test(text)) score += 10;
  else if (/\btotal\s+customer\s*[:;=-]?\s*\d{1}\b/i.test(text)) score += 6;
  if (/\bfirst\s+login\s*[:;=-]?\s*\d{2}-\d{2}-\d{2}/i.test(text)) score += 10;
  if (/\bstart\s*[:;=-]?\s*\d{2}-\d{2}-\d{2}/i.test(text)) score += 10;
  if (/\bend\s*[:;=-]?\s*\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}/i.test(text)) score += 12;
  if (/\bshift\s+report\s+settlement\b/i.test(text)) score += 6;
  if (/\bcimol\s+bojot\b/i.test(text)) score += 10;
  if (/\b(?:alun[\s-]+alun|pramuka|bekasi|outlet|cabang)\b/i.test(text)) score += 8;
  if (/\b(?:jl\.?|pramuka)\b.*\br[t1i]\.?\s*00[1-9]\b/i.test(text)) score += 5;
  return score;
}

export function evaluateCategoryBlock(
  rawText: string,
  conf: number,
  fallbackCategoryHeader?: string | null,
): {
  matched: boolean;
  hasTot: boolean;
  totalQty: number;
  totalAmt: number;
  sumQty: number;
  sumAmt: number;
  lineCount: number;
  hasCleanNames: boolean;
  cleanedText: string;
  score: number;
} {
  let fixed = reconstructMozzaAndTotalFragments(
    fixThermalFragmentText(mergeSplitPriceAndTotalLines(fixThermalFragmentText(rawText))),
  )
    .replace(/\b(?:mix\s+mozz?a?)\s+(?:mef|b[i1l]ef|b[e3]ep)\b/gi, 'MIX MOZZA BEEF')
    .replace(/^\s*[|'"`~=\-]*\s*(?:tota[l1\]\)]?|ota[l1]?)(?:\s*[~=\-|]{1,6}\s*|\s+)(?=[Tt\d]|CT\b)/gim, 'Total ')
    .replace(/\s+\|\s*$/gm, '')
    .replace(/(\b\d{1,3})\s+(000|500)\b(?=\s*$)/gm, '$1.$2')
    .replace(
      /\b(\d{1,3})[.,](\d{3})\s+(\d{1,2})\s+(\d{1,3})[.,]?\s*(?:0{1,2}|[gqQ]{1,2}|[gqQ]0{1,2})(?![0-9])\b/g,
      (full, pK: string, pR: string, qStr: string, tK: string) => {
        const up = parseInt(pK, 10) * 1000 + parseInt(pR, 10);
        const q = parseInt(qStr, 10);
        const expected = parseInt(tK, 10) * 1000;
        return q >= 1 && q <= 60 && up * q === expected ? `${pK}.${pR} ${q} ${tK}.000` : full;
      },
    )
    .replace(
      /\b(Total\s+\d{1,3}\s+\d{1,3})[.,]00(?![0-9])/gi,
      '$1.000',
    );
  // Drop empty lines so Tesseract blank lines ("\n\n") never split 2-line wrapped items or totals
  const rawLines = fixed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const catLineRe =
    /\b(?:category|c[ao]te?[gs]?[o0]r[vy]|catggy)\s*(?::|\s+(?:c[i1][mn][o0]|cimo|cin|bund|mix|kuah|air))/i;
  // Isolate category block strictly from its own Category: header downward, stopping before any next Category:
  // so leaked Total lines from previous categories (e.g. "Total 3 45.000" above "Category:Cimol Mix") NEVER hijack this block.
  const exactColonFirstIdx = rawLines.findIndex((ln) => /\bcategory\s*:/i.test(ln));
  const firstCatIdx =
    exactColonFirstIdx >= 0 ? exactColonFirstIdx : rawLines.findIndex((ln) => catLineRe.test(ln));
  let lines = firstCatIdx > 0 ? rawLines.slice(firstCatIdx) : rawLines;
  const secondCatIdx = lines.findIndex((ln, idx) => idx > 0 && /\bcategory\s*:/i.test(ln));
  if (secondCatIdx > 0) {
    lines = lines.slice(0, secondCatIdx);
  }
  let totalQty = 0;
  let totalAmt = 0;
  let hasTot = false;
  let totalLineIdx = -1;
  let sumQty = 0;
  let sumAmt = 0;
  let lineCount = 0;
  let hasCategoryLine = false;
  const lineRe = /\b(\d{1,3})[.,](\d{3})\s+(\d{1,2})\s+(\d{1,3})[.,](\d{3})\b/;
  const missingQtyLineRe = /^(.+?)\s+(\d{1,3})[.,](\d{3})(?:\s*[;,:]?\s+(?:[a-z]{1,8}(?:\s+[a-z]{1,8})?)?)?\s+(\d{1,3})[.,](\d{3})(?:\s+[^\d\n]{0,18})?$/i;
  const garbledQtyLineRe = /^(.+?)\s+(\d{1,3})[.,](\d{3})\s+([Il|!i\]\)'‘’",.;:\-]{1,2})\s+(\d{1,3})[.,](\d{3})\s*$/;
  const garbledTotalLineRe = /^(.+?)\s+(\d{1,3})[.,](\d{3})\s+(\d{1,2})\s+([^\s]+)[.,](\d{2,3})\s*$/;
  const missingTotalLineRe = /^(.+?)\s+(\d{1,3})[.,](\d{3})\s+(\d{1,2})(?:[!|\]\)]?(?:\s+[.,'"`|_\-!Il]{1,3})?)\s*$/;
  const totRe = /\btotal\s+(\d{1,3}|[Tt])\s+(\d{1,3})[.,](\d{3})\b/i;
  const totGarbledQtyRe = /\btotal\s+([^\d\s]{1,2})\s+(\d{1,3})[.,](\d{3})\b/i;
  const garbledQtyMissingTotRe = /^(.+?)\s+(\d{1,3})[.,](\d{3})\s+(\d)([sSgGqQbB])\s*$/;
  const incompleteIndices: Array<{
    idx: number;
    name: string;
    up: number;
    q: number;
    missingTotal?: boolean;
    qHintDigit?: number;
  }> = [];
  const parsedIndices = new Set<number>();
  const unparsedIndices: number[] = [];

  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t) continue;
    if (/\bcategory\s*:/i.test(t) || (catLineRe.test(t) && !/\d{1,3}[.,]\d{3}/.test(t))) {
      if (hasCategoryLine && i <= 2) {
        // Hapus baris Category duplikat tanpa titik dua tepat di bawah header Category utama (mis. "Category Cin] Avan")
        lines[i] = '';
        continue;
      }
      hasCategoryLine = true;
      lines[i] =
        normalizeAnchorCategoryLine(t) ||
        fallbackCategoryHeader ||
        t.replace(/^(category\s*:\s*[A-Za-z\s-]+?)(?:\s+\d.*|$)/i, '$1').trim();
      continue;
    }
    const tm = totRe.exec(t);
    if (tm) {
      hasTot = true;
      totalLineIdx = i;
      const isTGlyph = tm[1].toUpperCase() === 'T';
      totalQty = isTGlyph ? 7 : parseInt(tm[1], 10);
      totalAmt = parseInt(tm[2], 10) * 1000 + parseInt(tm[3], 10);
      if (isTGlyph) {
        const fmtTot = String(totalAmt).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        lines[i] = `Total ${totalQty} ${fmtTot}`;
      }
      continue;
    }
    const tgm = totGarbledQtyRe.exec(t);
    if (tgm) {
      hasTot = true;
      totalLineIdx = i;
      totalQty = -1;
      totalAmt = parseInt(tgm[2], 10) * 1000 + parseInt(tgm[3], 10);
      continue;
    }
    const m = lineRe.exec(t);
    if (m) {
      const up = parseInt(m[1], 10) * 1000 + parseInt(m[2], 10);
      const q = parseInt(m[3], 10);
      const amt = parseInt(m[4], 10) * 1000 + parseInt(m[5], 10);
      if (up >= 5000 && up % 1000 === 0 && q > 0 && q <= 60 && amt > 0 && Math.abs(up * q - amt) <= 100) {
        sumQty += q;
        sumAmt += amt;
        lineCount++;
        parsedIndices.add(i);
        continue;
      }
      // Recover category-aware unitPrice misread (e.g. "CIMOL AY 17.000 4 44.000" -> "11.000 4 44.000")
      const itemPrefix = t.slice(0, m.index).trim();
      const catRec = reconcileCategoryAwarePriceQtyTotal(up, q, amt, {
        categoryHint: fallbackCategoryHeader,
        itemName: itemPrefix,
        maxQty: 60,
      });
      if (catRec.repairedField === 'unitPrice' && catRec.unitPrice * catRec.qty === catRec.lineTotal) {
        const fmtUp = String(catRec.unitPrice).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        const fmtAmt = String(catRec.lineTotal).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        lines[i] = `${itemPrefix} ${fmtUp} ${catRec.qty} ${fmtAmt}`;
        sumQty += catRec.qty;
        sumAmt += catRec.lineTotal;
        lineCount++;
        parsedIndices.add(i);
        continue;
      }
      // Recover single-digit OCR qty misread (e.g. "22.000 1 154.000" where 7 was read as 1)
      if (up >= 5000 && up % 1000 === 0 && amt > 0 && amt % up === 0) {
        const expectedQ = amt / up;
        const qStr = String(q);
        const eStr = String(expectedQ);
        const ocrConfusable = (a: string, b: string): boolean => {
          if (a.length !== b.length) return false;
          const pairs = ['17', '71', '14', '41', '38', '83', '56', '65', '68', '86', '08', '80', '27', '72', '49', '94'];
          let diffs = 0;
          for (let k = 0; k < a.length; k++) {
            if (a[k] === b[k]) continue;
            if (!pairs.includes(a[k] + b[k])) return false;
            diffs++;
          }
          return diffs === 1;
        };
        if (expectedQ >= 1 && expectedQ <= 60 && ocrConfusable(qStr, eStr)) {
          const fmtUp = String(up).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
          const fmtAmt = String(amt).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
          lines[i] = `${itemPrefix} ${fmtUp} ${expectedQ} ${fmtAmt}`;
          sumQty += expectedQ;
          sumAmt += amt;
          lineCount++;
          parsedIndices.add(i);
          continue;
        }
      }
    }
    const mqm = missingQtyLineRe.exec(t);
    if (mqm && !/^(?:total|category)\b/i.test(mqm[1].trim())) {
      const up = parseInt(mqm[2], 10) * 1000 + parseInt(mqm[3], 10);
      const amt = parseInt(mqm[4], 10) * 1000 + parseInt(mqm[5], 10);
      const rawPrefix = mqm[1].trim();
      const catIsValidUp =
        up >= 5000 &&
        up % 1000 === 0 &&
        (isValidUnitPriceForCategory(up, fallbackCategoryHeader, rawPrefix) || up === amt);
      if (catIsValidUp && amt > 0 && amt % up === 0) {
        const q = amt / up;
        if (q >= 1 && q <= 60) {
          const fmtUp = String(up).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
          const fmtAmt = String(amt).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
          let cleanName = rawPrefix;
          const catLower = (fallbackCategoryHeader || '').toLowerCase();
          if (/cimol\s*ayam/.test(catLower) && !/\bcimol\s+ayam\b/i.test(cleanName)) {
            cleanName = up === 22000 ? 'CIMOL AYAM PORSI BESAR' : 'CIMOL AYAM PORSI KECIL';
          } else if (/bundl/.test(catLower) && /ngeju\s+ay/i.test(t) && /small/i.test(t)) {
            cleanName = 'Ngeju Ayam SMALL';
          }
          lines[i] = `${cleanName} ${fmtUp} ${q} ${fmtAmt}`;
          sumQty += q;
          sumAmt += amt;
          lineCount++;
          parsedIndices.add(i);
          continue;
        }
      }
    }
    const gqm = garbledQtyLineRe.exec(t);
    if (gqm) {
      const up = parseInt(gqm[2], 10) * 1000 + parseInt(gqm[3], 10);
      const amt = parseInt(gqm[5], 10) * 1000 + parseInt(gqm[6], 10);
      if (up >= 5000 && up % 1000 === 0 && amt > 0 && amt % up === 0) {
        const q = amt / up;
        if (q >= 1 && q <= 60) {
          const fmtUp = String(up).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
          const fmtAmt = String(amt).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
          lines[i] = `${gqm[1].trim()} ${fmtUp} ${q} ${fmtAmt}`;
          sumQty += q;
          sumAmt += amt;
          lineCount++;
          parsedIndices.add(i);
          continue;
        }
      }
    }
    const gm = garbledTotalLineRe.exec(t);
    if (gm) {
      const up = parseInt(gm[2], 10) * 1000 + parseInt(gm[3], 10);
      const q = parseInt(gm[4], 10);
      if (up > 0 && q > 0 && q <= 60) {
        incompleteIndices.push({idx: i, name: gm[1].trim(), up, q});
        continue;
      }
    }
    const mm = missingTotalLineRe.exec(t);
    if (mm && !/^(?:total|category)\b/i.test(mm[1].trim())) {
      const up = parseInt(mm[2], 10) * 1000 + parseInt(mm[3], 10);
      const q = parseInt(mm[4], 10);
      if (up >= 5000 && up % 1000 === 0 && q > 0 && q <= 60) {
        incompleteIndices.push({idx: i, name: mm[1].trim(), up, q, missingTotal: true});
        continue;
      }
    }
    const gqmNoTot = garbledQtyMissingTotRe.exec(t);
    if (gqmNoTot && !/^(?:total|category)\b/i.test(gqmNoTot[1].trim())) {
      const up = parseInt(gqmNoTot[2], 10) * 1000 + parseInt(gqmNoTot[3], 10);
      const qHintDigit = parseInt(gqmNoTot[4], 10);
      if (up >= 5000 && up % 1000 === 0) {
        incompleteIndices.push({idx: i, name: gqmNoTot[1].trim(), up, q: -1, missingTotal: true, qHintDigit});
        continue;
      }
    }
    unparsedIndices.push(i);
  }

  const isPureWrapContLine = (ln: string): boolean => {
    const trimmed = ln.replace(/\s+\d{1,2}$/, '').trim();
    if (!trimmed || /\d{1,3}[.,]\d{3}/.test(trimmed) || /^(?:total|category)\b/i.test(trimmed)) {
      return false;
    }
    return /^(?:[A-Za-z]\s+|(?:[17Il|!]?zz?a|[17Il|!]{2,4}[a4])\s+)?(?:ayam|beef|bojot|jot|moz+a|zarella|porsi\s+(?:besar|kecil)|besar|kecil|kuah\s+kej[u]?|small|big)\b/i.test(
      trimmed,
    );
  };

  // Exact single-line total reconciliation against printed category Total:
  // If ALL other lines match except 1 garbled/missing lineTotal (e.g. "22.000 3 &5.000", "22.000 5 #6.000", or "CIMOL AY 11.000 1 .")
  // and unitPrice * amtImpliedQty === remainingAmt, prove & restore that lineTotal (and qty if OCR misread) directly on THAT line.
  let resolvedIncomplete = false;
  if (hasTot && totalAmt > sumAmt && incompleteIndices.length === 1) {
    const inc = incompleteIndices[0];
    const remQty = totalQty - sumQty;
    const remAmt = totalAmt - sumAmt;
    if (remAmt > 0 && inc.up > 0 && remAmt % inc.up === 0) {
      const amtImpliedQty = remAmt / inc.up;
      const newSumQty = sumQty + amtImpliedQty;
      const qtyProven =
        amtImpliedQty >= 1 &&
        amtImpliedQty <= 60 &&
        (amtImpliedQty === remQty ||
          (inc.q < 0 &&
            inc.qHintDigit !== undefined &&
            String(amtImpliedQty).startsWith(String(inc.qHintDigit)) &&
            (totalQty < 0 ||
              Math.abs(newSumQty - totalQty) <= 2 ||
              (totalQty < newSumQty &&
                String(totalQty).length < String(newSumQty).length &&
                String(newSumQty).includes(String(totalQty))))) ||
          (inc.q > 0 &&
            amtImpliedQty === inc.q &&
            (totalQty < 0 ||
              Math.abs(newSumQty - totalQty) <= 2 ||
              (totalQty < newSumQty &&
                String(totalQty).length < String(newSumQty).length &&
                String(newSumQty).includes(String(totalQty))))) ||
          (inc.q > 0 && totalQty > 0 && Math.abs(newSumQty - totalQty) <= 2));
      if (qtyProven) {
        const fmtAmt = String(remAmt).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        const fmtUp = String(inc.up).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        let restoredName = inc.name;
        if (inc.idx + 1 < lines.length && !parsedIndices.has(inc.idx + 1) && isPureWrapContLine(lines[inc.idx + 1])) {
          const contTxt = lines[inc.idx + 1].replace(/\s+\d{1,2}$/, '').trim();
          restoredName = fixThermalFragmentText(`${restoredName} ${contTxt}`).trim();
          lines[inc.idx + 1] = '';
        }
        lines[inc.idx] = `${restoredName} ${fmtUp} ${amtImpliedQty} ${fmtAmt}`;
        // Strip clipped trailing price fragment on adjacent continuation line
        // (e.g. "AM PORSI BESAR 1.000" before or "17A PORSI KECIL 65.000" after)
        if (inc.missingTotal) {
          const contRe = /\b(?:porsi|besar|kecil|small|large|zarella|kuah|beef|ayam|mozza)\b/i;
          for (const adj of [inc.idx - 1, inc.idx + 1]) {
            if (adj < 0 || adj >= lines.length || parsedIndices.has(adj) || !lines[adj]) continue;
            const adjTrim = lines[adj].trim();
            if (contRe.test(adjTrim) && /\s+\d{1,3}[.,]\d{3}\s*$/.test(adjTrim)) {
              lines[adj] = adjTrim.replace(/\s+\d{1,3}[.,]\d{3}\s*$/, '').trim();
            }
          }
        }
        sumQty += amtImpliedQty;
        sumAmt += remAmt;
        lineCount++;
        parsedIndices.add(inc.idx);
        resolvedIncomplete = true;
      }
    } else if (
      inc.q > 0 &&
      totalQty > 0 &&
      sumQty + inc.q === totalQty &&
      inc.up >= 5000 &&
      inc.up % 1000 === 0
    ) {
      // Single-digit OCR confusion on printed category Total (e.g. Total 22 313.000 when 154.000 + 15*11.000 = 319.000, 9 <-> 3)
      const expectedLineAmt = inc.up * inc.q;
      const expectedTotalAmt = sumAmt + expectedLineAmt;
      const sRead = String(Math.round(totalAmt / 1000));
      const sExp = String(Math.round(expectedTotalAmt / 1000));
      const confPairs = [
        '17', '71', '14', '41', '38', '83', '39', '93',
        '56', '65', '58', '85', '68', '86', '08', '80',
        '06', '60', '27', '72', '49', '94',
      ];
      let diffs = 0;
      let isSingleDigitConfusable = totalAmt % 1000 === 0 && sRead.length === sExp.length;
      if (isSingleDigitConfusable) {
        for (let k = 0; k < sRead.length; k++) {
          if (sRead[k] === sExp[k]) continue;
          if (!confPairs.includes(sRead[k] + sExp[k])) {
            isSingleDigitConfusable = false;
            break;
          }
          diffs++;
        }
        isSingleDigitConfusable = isSingleDigitConfusable && diffs === 1;
      }
      if (isSingleDigitConfusable) {
        const fmtAmt = String(expectedLineAmt).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        const fmtUp = String(inc.up).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        let restoredName = inc.name;
        if (inc.idx + 1 < lines.length && !parsedIndices.has(inc.idx + 1) && isPureWrapContLine(lines[inc.idx + 1])) {
          const contTxt = lines[inc.idx + 1].replace(/\s+\d{1,2}$/, '').trim();
          restoredName = fixThermalFragmentText(`${restoredName} ${contTxt}`).trim();
          lines[inc.idx + 1] = '';
        }
        lines[inc.idx] = `${restoredName} ${fmtUp} ${inc.q} ${fmtAmt}`;
        if (totalLineIdx >= 0) {
          const fmtTot = String(expectedTotalAmt).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
          lines[totalLineIdx] = `Total ${totalQty} ${fmtTot}`;
        }
        totalAmt = expectedTotalAmt;
        sumQty += inc.q;
        sumAmt += expectedLineAmt;
        lineCount++;
        parsedIndices.add(inc.idx);
        resolvedIncomplete = true;
      }
    }
  }
  // Exact multi-line missing-total reconciliation against printed category Total:
  // Handles diagonal right-column upward shift (e.g. "Category:Cimol Ayam 66.000 / CIMOL AY 22.000 3 / AM PORSI BESAR 11.000 / CIMOL AY 11.000 1 / Total 4 77.000").
  // ONLY triggers when sum(inc.q) === remQty AND sum(inc.up * inc.q) === remAmt EXACTLY.
  if (
    !resolvedIncomplete &&
    hasTot &&
    totalQty > 0 &&
    totalAmt > sumAmt &&
    incompleteIndices.length >= 2 &&
    incompleteIndices.every((inc) => inc.q > 0 && inc.up >= 5000 && inc.up % 1000 === 0)
  ) {
    const remQty = totalQty - sumQty;
    const remAmt = totalAmt - sumAmt;
    const incQtySum = incompleteIndices.reduce((s, inc) => s + inc.q, 0);
    const incAmtSum = incompleteIndices.reduce((s, inc) => s + inc.up * inc.q, 0);
    if (incQtySum === remQty && incAmtSum === remAmt) {
      const contRe = /\b(?:porsi|besar|kecil|small|large|zarella|kuah|beef|ayam|mozza)\b/i;
      for (const inc of incompleteIndices) {
        const lineAmt = inc.up * inc.q;
        const fmtAmt = String(lineAmt).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        const fmtUp = String(inc.up).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        lines[inc.idx] = `${inc.name} ${fmtUp} ${inc.q} ${fmtAmt}`;
        if (inc.missingTotal) {
          for (const adj of [inc.idx - 1, inc.idx + 1]) {
            if (adj < 0 || adj >= lines.length || parsedIndices.has(adj) || !lines[adj]) continue;
            const adjTrim = lines[adj].trim();
            if (
              (contRe.test(adjTrim) || /\bcategory\s*:/i.test(adjTrim)) &&
              /\s+\d{1,3}[.,]\d{3}\s*$/.test(adjTrim)
            ) {
              lines[adj] = adjTrim.replace(/\s+\d{1,3}[.,]\d{3}\s*$/, '').trim();
            }
          }
        }
        sumQty += inc.q;
        sumAmt += lineAmt;
        lineCount++;
        parsedIndices.add(inc.idx);
      }
      resolvedIncomplete = true;
    }
  }
  if (!resolvedIncomplete && incompleteIndices.length > 0) {
    for (const inc of incompleteIndices) {
      unparsedIndices.push(inc.idx);
    }
    unparsedIndices.sort((a, b) => a - b);
  }

  // Handle dropped repeated digit or typo in printed Total qty when sumAmt === totalAmt
  // (e.g. "Total 2 319.000" when sum is 22 / 319.000, or "Total 18 242.000" when sum is 16 / 242.000)
  if (
    hasTot &&
    totalAmt > 0 &&
    sumAmt === totalAmt &&
    sumQty > 0 &&
    totalQty !== sumQty &&
    totalLineIdx >= 0
  ) {
    const fmtTot = String(totalAmt).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    lines[totalLineIdx] = `Total ${sumQty} ${fmtTot}`;
    totalQty = sumQty;
  }

  // Handle dropped leading digit in printed Total amount when qty already matches exactly
  // (e.g. "Total 15 14.000" when parsed items sum to 15 / 114.000)
  if (
    hasTot &&
    totalLineIdx >= 0 &&
    totalQty === sumQty &&
    sumAmt > totalAmt &&
    totalAmt > 0 &&
    String(sumAmt).length === String(totalAmt).length + 1 &&
    String(sumAmt).endsWith(String(totalAmt))
  ) {
    const fmtTot = String(sumAmt).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    lines[totalLineIdx] = `Total ${sumQty} ${fmtTot}`;
    totalAmt = sumAmt;
  }

  // Handle completely garbled or missing single line when sumAmt < totalAmt and remainder is an exact multiple
  if (hasTot && totalQty > 0 && totalAmt > 0 && sumQty < totalQty && sumAmt < totalAmt) {
    const remQty = totalQty - sumQty;
    const remAmt = totalAmt - sumAmt;
    if (remQty > 0 && remAmt > 0 && remAmt % remQty === 0) {
      const unitPrice = remAmt / remQty;
      const fmtAmt = String(remAmt).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
      const fmtUp = String(unitPrice).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
      const activeCat = (fallbackCategoryHeader || lines[0] || '').toLowerCase();
      const isWrapContinuation = (ln: string) =>
        /\b(?:porsi|besar|kecil|small|large|zarella|kuah\s+keju)\b/i.test(ln) &&
        !/\bcimol\b|\bmix\b|\bngeju\b|\bexclusiv/i.test(ln);
      const nonContUnparsed = unparsedIndices.filter((idx) => !isWrapContinuation(lines[idx]));
      // Prefer a garbled multi-column item row (e.g. "MIX MOZZ 22.000 5 #6.000" or "KXVNZ 2000 3 88.000") over a short wrap fragment
      const targetIdx =
        nonContUnparsed.find((idx) => /\b\d{1,3}[.,]\d{3}\s+\d{1,2}\b/.test(lines[idx])) ??
        nonContUnparsed.find((idx) =>
          /\b\d{1,2}\s+\d{1,3}[.,]\d{3}\b|\b\d{4}\s+\d{1,2}\b/.test(lines[idx]),
        ) ??
        nonContUnparsed.find(
          (idx) => /\d{3,}/.test(lines[idx]) && !/^[A-Z]\s+\d{3}$/.test(lines[idx].trim()),
        ) ??
        nonContUnparsed.find((idx) => /\d/.test(lines[idx])) ??
        nonContUnparsed[0];

      let inferredName = '';
      let consumedNextIdx = -1;
      if (activeCat.includes('mix')) {
        const targetRaw = targetIdx !== undefined ? lines[targetIdx] : '';
        const nextRaw =
          targetIdx !== undefined && targetIdx + 1 < lines.length && !parsedIndices.has(targetIdx + 1)
            ? lines[targetIdx + 1]
            : '';
        const hint = `${targetRaw} ${isPureWrapContLine(nextRaw) ? nextRaw : ''}`.toLowerCase();
        if (unitPrice === 22000) {
          if (/m[o0]zz/.test(hint) && /beef/.test(hint)) {
            inferredName = 'MIX MOZZA BEEF';
          } else if (/m[o0]zz/.test(hint) && /ayam/.test(hint)) {
            inferredName = 'MIX MOZZA AYAM';
          } else if (/ayam/.test(hint) && /beef/.test(hint)) {
            inferredName = 'MIX AYAM BEEF';
          } else {
            const parsedJoined = [...parsedIndices]
              .map((pi) => {
                const pName = lines[pi].replace(/\s+\d{1,3}[.,]\d{3}.*$/, '').trim();
                const pNext =
                  pi + 1 < lines.length && !parsedIndices.has(pi + 1) && isPureWrapContLine(lines[pi + 1])
                    ? ` ${lines[pi + 1].trim()}`
                    : '';
                return fixThermalFragmentText(`${pName}${pNext}`).toLowerCase();
              })
              .join(' | ');
            if (!parsedJoined.includes('mozza beef')) inferredName = 'MIX MOZZA BEEF';
            else if (!parsedJoined.includes('mozza ayam')) inferredName = 'MIX MOZZA AYAM';
            else if (!parsedJoined.includes('ayam beef')) inferredName = 'MIX AYAM BEEF';
            else inferredName = 'MIX MOZZA BEEF';
          }
        } else if (unitPrice === 17000) {
          if (/boj/.test(hint) && /ayam/.test(hint)) {
            inferredName = 'MIX BOJOT AYAM';
          } else if (/boj/.test(hint) && /m[o0]zz/.test(hint)) {
            inferredName = 'MIX BOJOT MOZZA';
          } else if (/boj/.test(hint) && /beef/.test(hint)) {
            inferredName = 'MIX BOJOT BEEF';
          } else {
            const parsedJoined = [...parsedIndices]
              .map((pi) => {
                const pName = lines[pi].replace(/\s+\d{1,3}[.,]\d{3}.*$/, '').trim();
                const pNext =
                  pi + 1 < lines.length && !parsedIndices.has(pi + 1) && isPureWrapContLine(lines[pi + 1])
                    ? ` ${lines[pi + 1].trim()}`
                    : '';
                return fixThermalFragmentText(`${pName}${pNext}`).toLowerCase();
              })
              .join(' | ');
            if (!parsedJoined.includes('bojot ayam')) inferredName = 'MIX BOJOT AYAM';
            else if (!parsedJoined.includes('bojot mozza')) inferredName = 'MIX BOJOT MOZZA';
            else if (!parsedJoined.includes('bojot beef')) inferredName = 'MIX BOJOT BEEF';
            else inferredName = 'MIX BOJOT MOZZA';
          }
        }
        if (inferredName && targetIdx !== undefined && isPureWrapContLine(nextRaw)) {
          consumedNextIdx = targetIdx + 1;
        }
      } else if (activeCat.includes('bundl')) {
        const targetRaw = targetIdx !== undefined ? lines[targetIdx] : '';
        const nextRaw =
          targetIdx !== undefined && targetIdx + 1 < lines.length && !parsedIndices.has(targetIdx + 1)
            ? lines[targetIdx + 1]
            : '';
        const bundHint = `${targetRaw} ${isPureWrapContLine(nextRaw) ? nextRaw : ''}`.toLowerCase();
        if (unitPrice === 35000) inferredName = 'Exclusive Tiktok 3in1 Pack';
        else if (unitPrice === 20000) inferredName = /beef|sapi|\bbe\b/i.test(bundHint) ? 'Ngeju Beef SMALL' : 'Ngeju Ayam SMALL';
        else if (unitPrice === 22000) inferredName = 'Ngeju Beef SMALL';
        else if (unitPrice === 25000) inferredName = 'Double Ngeju';
        else if (unitPrice === 30000) {
          inferredName = /creamy/i.test(bundHint) ? 'Double Creamy' : 'Double Ngeju';
        }
        else if (unitPrice === 38000) inferredName = 'Ngeju Ayam BIG';
        else if (unitPrice === 40000) {
          inferredName = /beef|sapi/i.test(bundHint) ? 'Ngeju Beef BIG' : 'Ngeju Ayam BIG';
        }
      } else if (activeCat.includes('bojot')) {
        if (unitPrice === 12000) inferredName = 'CIMOL BOJOT PORSI BESAR';
        else if (unitPrice === 6000) inferredName = 'CIMOL BOJOT PORSI KECIL';
      } else if (activeCat.includes('mozza')) {
        if (unitPrice === 22000) inferredName = 'CIMOL MOZZA PORSI BESAR';
        else if (unitPrice === 11000) inferredName = 'CIMOL MOZZA PORSI KECIL';
      } else if (activeCat.includes('ayam')) {
        if (unitPrice === 22000) inferredName = 'CIMOL AYAM PORSI BESAR';
        else if (unitPrice === 11000) inferredName = 'CIMOL AYAM PORSI KECIL';
      } else if (activeCat.includes('beef')) {
        if (unitPrice === 22000) inferredName = 'CIMOL BEEF PORSI BESAR';
        else if (unitPrice === 11000) inferredName = 'CIMOL BEEF PORSI KECIL';
      } else if (activeCat.includes('kuah')) {
        inferredName = 'CIMOL KUAH';
      }

      if (inferredName) {
        const reconstructed = `${inferredName} ${fmtUp} ${remQty} ${fmtAmt}`;
        if (targetIdx !== undefined) {
          lines[targetIdx] = reconstructed;
          parsedIndices.add(targetIdx);
          if (consumedNextIdx >= 0) {
            lines[consumedNextIdx] = '';
          }
        } else if (totalLineIdx >= 0) {
          lines.splice(totalLineIdx, 0, reconstructed);
          totalLineIdx++;
        } else {
          lines.push(reconstructed);
        }
        sumQty += remQty;
        sumAmt += remAmt;
        lineCount++;
      }
    }
  }

  // Recover clipped/garbled category Total word on final line (e.g. "ET AECTL35 484.000", "35 484.000", or "Total 9 143 0, |")
  // strictly when the printed qty and amount EXACTLY equal the sum of parsed (or verified incomplete) item lines above.
  const canUseIncForSpacedTot =
    incompleteIndices.length >= 1 &&
    incompleteIndices.every((inc) => inc.missingTotal && inc.q > 0 && inc.up >= 5000 && inc.up % 1000 === 0);
  const incQtyForTot = canUseIncForSpacedTot ? incompleteIndices.reduce((s, inc) => s + inc.q, 0) : 0;
  const incAmtForTot = canUseIncForSpacedTot ? incompleteIndices.reduce((s, inc) => s + inc.up * inc.q, 0) : 0;
  const effSumQty = sumQty + incQtyForTot;
  const effSumAmt = sumAmt + incAmtForTot;
  if (!hasTot && effSumQty > 0 && effSumAmt > 0 && (lineCount >= 1 || canUseIncForSpacedTot)) {
    for (let li = lines.length - 1; li >= 0; li--) {
      const lt = lines[li].trim();
      if (!lt) continue;
      if (parsedIndices.has(li)) break;
      if (!/\d/.test(lt) && !/total|ota[l1]?/i.test(lt) && lt.length <= 14) continue;
      const tailTotM = /(?:^|[^0-9])(\d{1,3})\s+(\d{1,3})[.,](\d{3})(?:\s+[^\d\n]{1,16})?\s*$/.exec(lt);
      const spacedTotM = !tailTotM
        ? /(?:^|[^0-9])(\d{1,3})\s+(\d{2,3})\s+0[,.\s|'"`]*$/.exec(lt)
        : null;
      if (tailTotM) {
        const tq = parseInt(tailTotM[1], 10);
        const ta = parseInt(tailTotM[2], 10) * 1000 + parseInt(tailTotM[3], 10);
        const sSum = String(sumAmt);
        const sTa = String(ta);
        const droppedLeadingDigit =
          tq === sumQty &&
          sSum.length === sTa.length + 1 &&
          sSum.endsWith(sTa);
        if (tq === sumQty && (ta === sumAmt || droppedLeadingDigit)) {
          const fmtTot = String(sumAmt).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
          hasTot = true;
          totalLineIdx = li;
          totalQty = tq;
          totalAmt = sumAmt;
          lines[li] = `Total ${tq} ${fmtTot}`;
        }
      } else if (spacedTotM) {
        const tq = parseInt(spacedTotM[1], 10);
        const prefix = spacedTotM[2];
        const exactWithParsed =
          sumQty > 0 && tq === sumQty && String(sumAmt).startsWith(prefix) && sumAmt % 1000 === 0;
        const exactWithIncomplete =
          !exactWithParsed &&
          canUseIncForSpacedTot &&
          tq === effSumQty &&
          String(effSumAmt).startsWith(prefix) &&
          effSumAmt % 1000 === 0;
        if (exactWithParsed || exactWithIncomplete) {
          if (exactWithIncomplete) {
            const contRe = /\b(?:porsi|besar|kecil|small|large|zarella|kuah|beef|ayam|mozza)\b/i;
            for (const inc of incompleteIndices) {
              const lineAmt = inc.up * inc.q;
              const fmtAmt = String(lineAmt).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
              const fmtUp = String(inc.up).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
              lines[inc.idx] = `${inc.name} ${fmtUp} ${inc.q} ${fmtAmt}`;
              for (const adj of [inc.idx + 1]) {
                if (adj < 0 || adj >= lines.length || parsedIndices.has(adj) || !lines[adj]) continue;
                const adjTrim = lines[adj].trim();
                if (contRe.test(adjTrim) && /\s+(?:0{3}|\d{1,3}[.,]\d{3})\s*$/.test(adjTrim)) {
                  lines[adj] = '';
                }
              }
              sumQty += inc.q;
              sumAmt += lineAmt;
              lineCount++;
              parsedIndices.add(inc.idx);
            }
          }
          const finalAmt = exactWithIncomplete ? effSumAmt : sumAmt;
          const fmtTot = String(finalAmt).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
          hasTot = true;
          totalLineIdx = li;
          totalQty = tq;
          totalAmt = finalAmt;
          lines[li] = `Total ${tq} ${fmtTot}`;
        }
      } else {
        const garbledQtyTotM = /^(?:total|ota[l1]?)\s+[A-Za-z]{1,3}\s+(\d{1,3})[.,](\d{3})\s*$/i.exec(lt);
        if (garbledQtyTotM) {
          const ta = parseInt(garbledQtyTotM[1], 10) * 1000 + parseInt(garbledQtyTotM[2], 10);
          if (ta === sumAmt) {
            const fmtTot = String(ta).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
            hasTot = true;
            totalLineIdx = li;
            totalQty = sumQty;
            totalAmt = ta;
            lines[li] = `Total ${sumQty} ${fmtTot}`;
          }
        } else if (
          hasTot === false &&
          lineCount >= 1 &&
          sumQty >= 1 &&
          sumAmt >= 5000 &&
          (
            (lineCount === 1 && /^(?:total|ota[l1]?)$/i.test(lt)) ||
            (new RegExp(`^(?:total|ota[l1]?)\\s+${sumQty}\\s+[A-Za-z]`, 'i').test(lt))
          )
        ) {
          const fmtTot = String(sumAmt).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
          hasTot = true;
          totalLineIdx = li;
          totalQty = sumQty;
          totalAmt = sumAmt;
          lines[li] = `Total ${sumQty} ${fmtTot}`;
        }
      }
      break;
    }
  }

  if (!hasCategoryLine && fallbackCategoryHeader) {
    lines.unshift(fallbackCategoryHeader);
  }
  const isDividerNoise = (ln: string): boolean => {
    const t = ln.trim();
    if (!t) return true;
    if (/\d/.test(t) || /\bcategory\s*:/i.test(t) || /\btotal\b/i.test(t)) return false;
    return /^[|_\-=—~`.,'":;©•*!\\/\s]+(?:[A-Za-z]{1,2}[\s|_\-=—~`.,'":;©•*!\\/]*){0,1}$/.test(t) &&
      /[|_\-=—~`©•*]/.test(t);
  };
  let startTrim = 0;
  let endTrim = lines.length - 1;
  while (startTrim < lines.length && isDividerNoise(lines[startTrim])) startTrim++;
  while (endTrim > startTrim && isDividerNoise(lines[endTrim])) endTrim--;
  const trimmedLines = lines.slice(startTrim, endTrim + 1);
  // Remove trailing non-numeric divider/perforation noise below printed category Total
  // (e.g. "[EEE Co", "CT mia a") so it never glues onto the final menu item line,
  // and ensure the line immediately before a Category: header isn't border noise.
  const totalPosInTrimmed =
    hasTot && totalLineIdx >= startTrim && totalLineIdx <= endTrim
      ? totalLineIdx - startTrim
      : -1;
  fixed = cleanAssembledStripText(
    trimmedLines
      .filter((ln, idx) => {
        const t = ln.trim();
        if (!t) return false;
        if (idx === 1 && /^\s*category\s*:/i.test(trimmedLines[0]) && isDividerNoise(ln)) return false;
        if (totalPosInTrimmed >= 0 && idx > totalPosInTrimmed && !/\d/.test(t) && !/\bcategory\s*:/i.test(t)) {
          return false;
        }
        return true;
      })
      .join('\n')
      .trim(),
  );
  const hasUnparsedMoneyLine = unparsedIndices.some((idx) => {
    if (parsedIndices.has(idx) || idx === totalLineIdx) return false;
    const t = (lines[idx] ?? '').trim();
    return Boolean(t && /\d{1,3}[.,]\d{3}/.test(t) && !/^(?:total|category)\b/i.test(t));
  });
  const matched =
    hasTot && totalQty > 0 && sumQty === totalQty && sumAmt === totalAmt && !hasUnparsedMoneyLine;

  // Penalize garbled item names (e.g. "T) Xb) 22.000 3 66.000" inside Mix) so cleaner flat/boost passes win
  const activeCatLow = (fallbackCategoryHeader || trimmedLines[0] || '').toLowerCase();
  let garbledNameCount = 0;
  for (const ln of trimmedLines) {
    const t = ln.trim();
    if (!t || /\bcategory\s*:/i.test(t) || /\btotal\b/i.test(t)) continue;
    const lm = lineRe.exec(t);
    if (!lm) continue;
    const namePart = t.slice(0, lm.index).replace(/^[^A-Za-z]+/, '').trim();
    if (!namePart || namePart.length < 4 || !/[A-Za-z]{3,}/.test(namePart)) {
      garbledNameCount++;
    } else if (
      activeCatLow.includes('mix') &&
      !/\b(?:mix|mozz|bojo|ayam|beef)\b/i.test(namePart)
    ) {
      garbledNameCount++;
    } else if (
      /\b(?:mix|cimol|ngeju)\b/i.test(namePart) &&
      /[)\]}>\\]/.test(namePart)
    ) {
      garbledNameCount++;
    }
  }
  const hasCleanNames = garbledNameCount === 0;
  const score =
    (matched ? 300 : 0) +
    (hasTot ? 40 : 0) +
    lineCount * 25 +
    conf * 0.5 -
    garbledNameCount * 45;
  return {
    matched,
    hasTot,
    totalQty,
    totalAmt,
    sumQty,
    sumAmt,
    lineCount,
    hasCleanNames,
    cleanedText: fixed,
    score,
  };
}

function makePreviewDataUrl(srcCanvas: HTMLCanvasElement, maxH = 880): string {
  try {
    if (typeof document === 'undefined' || srcCanvas.width < 1 || srcCanvas.height < 1) return '';
    const isTallStrip = srcCanvas.height / Math.max(1, srcCanvas.width) >= 1.65;
    const effectiveMaxW = isTallStrip ? 720 : 1200;
    const effectiveMaxH = isTallStrip ? Math.max(maxH, 1600) : maxH;
    const scale = Math.min(1, effectiveMaxW / srcCanvas.width, effectiveMaxH / srcCanvas.height);
    const pw = Math.max(1, Math.round(srcCanvas.width * scale));
    const ph = Math.max(1, Math.round(srcCanvas.height * scale));
    const pCanvas = document.createElement('canvas');
    pCanvas.width = pw;
    pCanvas.height = ph;
    const pCtx = pCanvas.getContext('2d');
    if (!pCtx) return '';
    pCtx.imageSmoothingEnabled = true;
    pCtx.imageSmoothingQuality = 'high';
    pCtx.fillStyle = '#FFFFFF';
    pCtx.fillRect(0, 0, pw, ph);
    pCtx.drawImage(srcCanvas, 0, 0, pw, ph);
    const url = pCanvas.toDataURL('image/jpeg', 0.88);
    releaseCanvasMemory(pCanvas);
    return url;
  } catch {
    return '';
  }
}

function makePreviewDataUrlFromGray(w: number, h: number, gray: Uint8Array, maxH = 880): string {
  try {
    if (typeof document === 'undefined' || w < 1 || h < 1) return '';
    const isTallStrip = h / Math.max(1, w) >= 1.65;
    const effectiveMaxW = isTallStrip ? 720 : 1200;
    const effectiveMaxH = isTallStrip ? Math.max(maxH, 1600) : maxH;
    const scale = Math.min(1, effectiveMaxW / w, effectiveMaxH / h);
    const pw = Math.max(1, Math.round(w * scale));
    const ph = Math.max(1, Math.round(h * scale));

    // Render ke kanvas sumber lalu downscale dengan smoothing 'high' agar teks struk tetap halus & terbaca
    // (menghindari aliasing nearest-neighbor yang membuat huruf tipis terputus).
    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = w;
    srcCanvas.height = h;
    const srcCtx = srcCanvas.getContext('2d');
    if (!srcCtx) return '';
    const imgData = srcCtx.createImageData(w, h);
    const dst = imgData.data;
    const total = w * h;
    for (let p = 0, di = 0; p < total; p++, di += 4) {
      const v = gray[p];
      dst[di] = v;
      dst[di + 1] = v;
      dst[di + 2] = v;
      dst[di + 3] = 255;
    }
    srcCtx.putImageData(imgData, 0, 0);

    const pCanvas = document.createElement('canvas');
    pCanvas.width = pw;
    pCanvas.height = ph;
    const pCtx = pCanvas.getContext('2d');
    if (!pCtx) {
      releaseCanvasMemory(srcCanvas);
      return '';
    }
    pCtx.imageSmoothingEnabled = true;
    pCtx.imageSmoothingQuality = 'high';
    pCtx.fillStyle = '#FFFFFF';
    pCtx.fillRect(0, 0, pw, ph);
    pCtx.drawImage(srcCanvas, 0, 0, w, h, 0, 0, pw, ph);
    releaseCanvasMemory(srcCanvas);

    const url = pCanvas.toDataURL('image/jpeg', 0.88);
    releaseCanvasMemory(pCanvas);
    return url;
  } catch {
    return '';
  }
}

export function upscaleGrayBilinear(
  w: number,
  h: number,
  src: Uint8Array,
  scale = 1.5,
): {w: number; h: number; data: Uint8Array} {
  if (scale <= 1.01 || w < 2 || h < 2) return {w, h, data: src};
  const nw = Math.max(2, Math.round(w * scale));
  const nh = Math.max(2, Math.round(h * scale));
  const out = new Uint8Array(nw * nh);
  const invX = (w - 1) / (nw - 1);
  const invY = (h - 1) / (nh - 1);
  const wMinus1 = w - 1;
  const hMinus1 = h - 1;
  const x0Arr = new Int32Array(nw);
  const txArr = new Float32Array(nw);
  for (let x = 0; x < nw; x++) {
    const fx = x * invX;
    const x0 = fx | 0;
    x0Arr[x] = x0 < wMinus1 ? x0 : wMinus1 - 1;
    txArr[x] = fx - x0Arr[x];
  }
  for (let y = 0; y < nh; y++) {
    const fy = y * invY;
    const y0 = fy | 0;
    const y1 = y0 < hMinus1 ? y0 + 1 : hMinus1;
    const ty = fy - y0;
    const r0 = y0 * w;
    const r1 = y1 * w;
    const dstRow = y * nw;
    for (let x = 0; x < nw; x++) {
      const x0 = x0Arr[x];
      const tx = txArr[x];
      const p00 = src[r0 + x0];
      const p10 = src[r1 + x0];
      const top = p00 + tx * (src[r0 + x0 + 1] - p00);
      const bot = p10 + tx * (src[r1 + x0 + 1] - p10);
      out[dstRow + x] = (top + ty * (bot - top) + 0.5) | 0;
    }
  }
  return {w: nw, h: nh, data: out};
}

/**
 * Memperkecil citra grayscale secara rata-rata area (box average) agar huruf tipis
 * pada foto layar tablet beresolusi besar (mis. 2400px -> 1600px) tidak bergerigi
 * sekaligus memangkas waktu proses WASM Tesseract lebih dari 2x.
 */
export function downscaleGrayBilinear(
  w: number,
  h: number,
  src: Uint8Array,
  scale: number,
): {w: number; h: number; data: Uint8Array} {
  if (scale >= 0.99 || scale <= 0 || w < 2 || h < 2) return {w, h, data: src};
  const nw = Math.max(2, Math.round(w * scale));
  const nh = Math.max(2, Math.round(h * scale));
  const out = new Uint8Array(nw * nh);
  const ratioX = w / nw;
  const ratioY = h / nh;
  for (let y = 0; y < nh; y++) {
    const fy0 = y * ratioY;
    const fy1 = Math.min(h, (y + 1) * ratioY);
    const sy0 = Math.floor(fy0);
    const sy1 = Math.min(h - 1, Math.ceil(fy1) - 1);
    const dstRow = y * nw;
    for (let x = 0; x < nw; x++) {
      const fx0 = x * ratioX;
      const fx1 = Math.min(w, (x + 1) * ratioX);
      const sx0 = Math.floor(fx0);
      const sx1 = Math.min(w - 1, Math.ceil(fx1) - 1);
      let sum = 0;
      let wSum = 0;
      for (let sy = sy0; sy <= sy1; sy++) {
        const wy = Math.min(sy + 1, fy1) - Math.max(sy, fy0);
        if (wy <= 0) continue;
        const rowOff = sy * w;
        for (let sx = sx0; sx <= sx1; sx++) {
          const wx = Math.min(sx + 1, fx1) - Math.max(sx, fx0);
          if (wx <= 0) continue;
          const wt = wx * wy;
          sum += src[rowOff + sx] * wt;
          wSum += wt;
        }
      }
      out[dstRow + x] = wSum > 0 ? Math.min(255, Math.max(0, Math.round(sum / wSum))) : 255;
    }
  }
  return {w: nw, h: nh, data: out};
}

/**
 * Mengukur sudut kemiringan ringan foto layar tunggal (mis. tablet dipotret miring 2-8°)
 * pada salinan kecil (~480px) menggunakan threshold Otsu cepat tanpa binarisasi destruktif.
 */
function estimateCleanFrameSkewAngle(w: number, h: number, gray: Uint8Array): number {
  const longSide = Math.max(1, w, h);
  const sampleScale = longSide > 480 ? 480 / longSide : 1;
  const small =
    sampleScale < 0.99
      ? downscaleGrayBilinear(w, h, gray, sampleScale)
      : {w, h, data: gray};
  const total = small.w * small.h;
  if (total < 100) return 0;

  const hist = new Uint32Array(256);
  let sumAll = 0;
  for (let p = 0; p < total; p++) {
    const v = small.data[p];
    hist[v]++;
    sumAll += v;
  }
  let sumBg = 0;
  let wBg = 0;
  let maxVar = -1;
  let thresh = 160;
  for (let t = 0; t < 256; t++) {
    wBg += hist[t];
    if (wBg === 0) continue;
    const wFg = total - wBg;
    if (wFg === 0) break;
    sumBg += t * hist[t];
    const mBg = sumBg / wBg;
    const mFg = (sumAll - sumBg) / wFg;
    const between = wBg * wFg * (mBg - mFg) * (mBg - mFg);
    if (between > maxVar) {
      maxVar = between;
      thresh = t;
    }
  }
  const bin = new Uint8Array(total);
  for (let p = 0; p < total; p++) {
    bin[p] = small.data[p] < thresh ? 0 : 255;
  }
  return findStripSkewAngle(small.w, small.h, bin, 8, 0.5);
}

export function scoreSummaryOcrPass(text: string, conf: number): number {
  const kwPatterns = [
    /\bitem\s*sales\b/i,
    /\b(?:discount\s*bill|dissount\s*bill)\b/i,
    /\bgross\s*sales\b/i,
    /\bomset\b/i,
    /\bcash\b/i,
    /\bqr\s*bca\b/i,
    /\btiktok\s*go\b/i,
    /\btotal\s*omset\b/i,
    /\btotal\s*qty\s*item\s*penjualan\b/i,
    /\btotal\s*settlement\s*cash\b/i,
    /\bselisih\s*uang\b/i,
  ];
  const inlineAmountPatterns = [
    /\bitem\s*sales\s*[:=-]?\s*\d{1,3}(?:[.,]\d{3})+/i,
    /\bgross\s*sales\s*[:=-]?\s*\d{1,3}(?:[.,]\d{3})+/i,
    /\bomset\s*[:=-]?\s*\d{1,3}(?:[.,]\d{3})+/i,
    /\bcash\s*[:=-]?\s*\d{1,3}(?:[.,]\d{3})+/i,
    /\bqr\s*bca\s*[:=-]?\s*\d{1,3}(?:[.,]\d{3})+/i,
    /\btiktok\s*go\s*[:=-]?\s*\d{1,3}(?:[.,]\d{3})+/i,
    /\btotal\s*omset\s*[:=-]?\s*\d{1,3}(?:[.,]\d{3})+/i,
    /\btotal\s*settlement\s*cash\s*[:=-]?\s*\d{1,3}(?:[.,]\d{3})+/i,
  ];
  const normText = text
    .replace(/(\d{1,3})\s*([.,])\s*(\d{3})\b/g, '$1$2$3')
    .replace(/(\d{1,3})\s*([.,])\s*(\d{3})\b/g, '$1$2$3');
  let kwHits = 0;
  for (const re of kwPatterns) {
    if (re.test(normText)) kwHits++;
  }
  let inlineHits = 0;
  for (const re of inlineAmountPatterns) {
    if (re.test(normText)) inlineHits++;
  }
  const rupiahCount = (normText.match(/\b\d{1,3}(?:[.,]\d{3})+\b/g) ?? []).length;

  // Real arithmetic balance check (strictly selects between actual OCR passes; never alters digits)
  const itemSales = extractSummaryMoney(
    normText,
    /\b(?:[i1l]?t[e3]?[mnrh]|[i1l]tn)\s*sales\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const discM =
    /\bd[i1][sc]+[o0]u?n[ti]?\s*(?:b[il1]{1,3}|b[i1]u[i1]?|bru|ari)\s*,?\s*[:=-]?\s*\(?\s*(\d{1,3}(?:[.,]\d{3})*)\s*\)?/i.exec(
      normText,
    );
  const discount = discM ? parseInt(discM[1].replace(/[.,]/g, ''), 10) || 0 : 0;
  const totalOmset = extractSummaryMoney(
    normText,
    /\b(?:total|tota[\])!])\s+(?:om[sz]et|onset|0nset|wset|0mset)\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const methodTotal = extractSummaryMoney(
    normText,
    /(?:[mw]ethod\s+of\s+payment[\s\S]{0,160}?)?\b(?:total|tota[\])!])\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const omsetCandidates = [
    extractSummaryMoney(
      normText,
      /(?<!total\s)(?<!tota[\])!]\s)\b(?:om[sz]et|onset|0nset|wset|0mset)\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
    ),
    totalOmset,
    extractSummaryMoney(
      normText,
      /\bg(?:ross|oss)\s*(?:sat\s*cs|sa[lt]\s*c?s|shles|ses|s[a-z]{2,5})\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
    ),
    methodTotal,
  ].filter((v) => v > 0);
  const cash = extractSummaryMoney(
    normText,
    /(?<!settlement\s)(?<!total\s)(?<!tota[\])!]\s)\bcash\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const qrBca = extractSummaryMoney(normText, /(?<![A-Za-z0-9])(?:qr|gr|or|0r|@r)[\s_./-]*b[\s_./-]*ca\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i);
  const tiktokGo = extractSummaryMoney(
    normText,
    /\bt[i1]k\s*[ti1]?[o0]k\s*(?:g[o0d@(\[]|60|c[o0]|gq)\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const settlementCash = extractSummaryMoney(
    normText,
    /\btotal\s+settlement\s+cash\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const jumlahUang = extractSummaryMoney(
    normText,
    /\bjumlah\s+uang\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );

  let balanceBonus = 0;
  if (cash > 0 && qrBca > 0 && omsetCandidates.some((o) => cash + qrBca + tiktokGo === o)) {
    balanceBonus += 45;
  }
  if (itemSales > 0 && omsetCandidates.some((o) => itemSales - discount === o)) {
    balanceBonus += 20;
  }
  if (settlementCash > 0 && cash > 0 && settlementCash === cash) {
    balanceBonus += 15;
  }
  if (jumlahUang > 0 && settlementCash > 0 && jumlahUang === settlementCash) {
    balanceBonus += 10;
  }
  if (cash > 0 && qrBca > 0) {
    balanceBonus += tiktokGo > 0 ? 25 : 15;
  }
  if (itemSales > 0) {
    balanceBonus += 8;
  }
  if (/\btotal\s+qty\s+item\s+penjualan\s*[:=-]?\s*\d{1,4}\b/i.test(normText)) {
    balanceBonus += 8;
  }
  if (/\bselisih\s+uang\b[^\n\d]{0,12}[~<\-]?\s*0(?:\b|$)/i.test(normText)) {
    balanceBonus += 6;
  }
  if (/\bvoid\s+item\s+\d+\b/i.test(normText)) {
    balanceBonus += 4;
  }

  const noisePenalty = countMoireNoiseLines(normText) * 8;
  return kwHits * 5 + inlineHits * 4 + Math.min(12, rupiahCount) * 2 + balanceBonus + conf * 0.35 - noisePenalty;
}

export function isSummaryOcrBalanced(text: string): boolean {
  return isSummaryOcrBalancedText(text);
}

export function extractItemsSummaryTargets(summaryText: string): {
  targetItemSales: number;
  targetTotalQty: number;
} {
  return extractSummaryTargets(summaryText);
}

export function scoreItemsStripAgainstTargets(
  text: string,
  conf: number,
  targetItemSales: number,
  targetTotalQty: number,
): {score: number; matched: boolean; sumQty: number; sumAmt: number} {
  let sumQty = 0;
  let sumAmt = 0;
  let lineCount = 0;
  let categoryCount = 0;
  let totalLineCount = 0;
  const lineRe = /\b(\d{1,3})[.,](\d{3})\s+(\d{1,2})\s+(\d{1,3})[.,](\d{3})\b/;
  for (const raw of text.split(/\r?\n/)) {
    const t = raw.trim();
    if (!t) continue;
    if (/\bcategory\s*:/i.test(t)) {
      categoryCount++;
      continue;
    }
    if (/^\(?total\b/i.test(t)) {
      totalLineCount++;
      continue;
    }
    const m = lineRe.exec(t);
    if (m) {
      const up = parseInt(m[1], 10) * 1000 + parseInt(m[2], 10);
      const q = parseInt(m[3], 10);
      const amt = parseInt(m[4], 10) * 1000 + parseInt(m[5], 10);
      if (up > 0 && q > 0 && q <= 60 && amt > 0 && Math.abs(up * q - amt) <= 100) {
        sumQty += q;
        sumAmt += amt;
        lineCount++;
      }
    }
  }
  const qtyOk = targetTotalQty > 0 && sumQty === targetTotalQty;
  const amtOk = targetItemSales > 0 && sumAmt === targetItemSales;
  let score = lineCount * 4 + categoryCount * 3 + totalLineCount * 3 + conf * 0.25;
  if (qtyOk) score += 60;
  else if (targetTotalQty > 0) score -= Math.min(35, Math.abs(sumQty - targetTotalQty) * 1.5);
  if (amtOk) score += 60;
  else if (targetItemSales > 0) score -= Math.min(35, Math.abs(sumAmt - targetItemSales) / 10000);
  const matched =
    (targetTotalQty > 0 || targetItemSales > 0) &&
    (targetTotalQty <= 0 || qtyOk) &&
    (targetItemSales <= 0 || amtOk);
  return {score, matched, sumQty, sumAmt};
}

export function fixThermalFragmentText(text: string): string {
  if (!text) return '';
  return text
    .replace(/(\d{1,3})\s*([.,])\s*(\d{3})\b/g, '$1$2$3')
    .replace(/(\d{1,3})\s*([.,])\s*(\d{3})\b/g, '$1$2$3')
    .replace(/^[ \t]*[-—*•!|.,~“”'"]+\s*(?=(?:report\s*n[o0]|op\s*:|sales\s*receipt|total\s*(?:customer|omset|qty|settlement)|selisih\s*uang|jumlah\s*uang|jl\.)\b)/gim, '')
    .replace(/\bt[o0]t[ae4][)\]|!1l]\s*(?=(?:om[sz]et|onset|0nset|wset|qty|settlement|cash|\d))/gi, 'Total ')
    .replace(/\bd[i1][sc]+[o0]u?n[ti]?\s*(?:b[i1l]{1,3}|b[i1]u[i1]?|bru|ari)\b/gi, 'DISCOUNT BILL')
    .replace(/\bt[i1]k\s*[ti1]?[o0]k\s*(?:g[o0d@(\[]|60|c[o0]|gq)\b/gi, 'TIKTOK GO')
    .replace(/\bg(?:ross|oss)\s*(?:sat\s*cs|sa[lt]\s*c?s|shles|ses|sales[a-z]{1,2})\b/gi, 'GROSS SALES')
    .replace(/\bR1\.(\d{3})\s*\/\s*RW\s*\.?\s*(\d{2,3})\b/gi, 'RT.$1/RW.$2')
    .replace(/\b(?:cihol|ctmol|c1mol|cimol|cimal|cinol|c[i1]kol|clol)\s+bo\s*\n+\s*jot\s+p[o0]r[s5][t1l\]]?\s*bes[a4]r\b/gi, 'CIMOL BOJOT PORSI BESAR')
    .replace(/\b(?:cihol|ctmol|c1mol|cimol|cimal|cinol|c[i1]kol|clol)\s+bo\s*\n+\s*jot\s+p[o0]r[s5][t1l\]]?\s*(?:kecil|kectl|yecil|aectl)\b/gi, 'CIMOL BOJOT PORSI KECIL')
    .replace(/\b(?:cihol|ctmol|c1mol|cimol|cimal|cinol|c[i1]kol|clol)\s+ay\s*\n+\s*am\s+p[o0]r[s5][t1l\]]?\s*bes[a4]r\b/gi, 'CIMOL AYAM PORSI BESAR')
    .replace(/\b(?:cihol|ctmol|c1mol|cimol|cimal|cinol|c[i1]kol|clol)\s+ay\s*\n+\s*am\s+p[o0]r[s5][t1l\]]?\s*(?:kecil|kectl|yecil|aectl)\b/gi, 'CIMOL AYAM PORSI KECIL')
    .replace(/\b(?:cihol|ctmol|c1mol|cimol|cimal|cinol|c[i1]kol|clol)\s+be\s*\n+\s*ef\s+p[o0]r[s5][t1l\]]?\s*bes[a4]r\b/gi, 'CIMOL BEEF PORSI BESAR')
    .replace(/\b(?:cihol|ctmol|c1mol|cimol|cimal|cinol|c[i1]kol|clol)\s+be\s*\n+\s*ef\s+p[o0]r[s5][t1l\]]?\s*(?:kecil|kectl|yecil|aectl)\b/gi, 'CIMOL BEEF PORSI KECIL')
    .replace(/\b(?:mol\s+md|cimol\s+mo)\s*\n+\s*(?:ia|za|zza)\s+p[o0]r[s5][t1l\]]?\s*bes[a4]r\b/gi, 'CIMOL MOZZA PORSI BESAR')
    .replace(/\b(?:mol\s+md|cimol\s+mo)\s*\n+\s*(?:ia|za|zza)\s+p[o0]r[s5][t1l\]]?\s*(?:kecil|kectl|yecil|aectl)\b/gi, 'CIMOL MOZZA PORSI KECIL')
    .replace(/\b(?:cc?imol|cihol|ctmol|c1mol|cinol|cimal|c[i1]kol|clol|ciml)\b/gi, 'CIMOL')
    .replace(/\bbojut\b/gi, 'BOJOT')
    .replace(/\b(?:wset|0mset|onset|0nset)(?=\s*[:=-]?\s*\d{1,3}[.,]\d{3})/gi, 'OMSET')
    .replace(/\bwethod\s+of\s+payment\b/gi, 'METHOD OF PAYMENT')
    .replace(/(?<![A-Za-z])(?:cenbl|cimbl|jimul|c[i1]n[gq]l|s[i1]n[gq]l)(?=\s+(?:8[23]|be|bo|go|ho|mo|ay)\b)/gi, 'CIMOL')
    .replace(/\b(CIMOL)\s+(?:8[23]|b[23])(?=\s|\d|$)/gi, '$1 BE')
    .replace(/\b(CIMOL)\s+[gh]o(?=[^\n]*\r?\n\s*(?:jot|j0t)\b)/gi, '$1 BO')
    .replace(/\b(CIMOL)\s+[gh]o(?=[^\n]*\r?\n\s*(?:zza|zia|11x|iix)\b)/gi, '$1 MO')
    .replace(/\b(?:c[i1]n[o0]l|cim[o0]l|mol)\s+m[d0]\b/gi, 'CIMOL MO')
    .replace(/\b(Ngeju\s+Ay)\s+(20\.000)\s*[;,:]?\s*am\s+(SMALL|BIG)\s+(20\.000)\b/gi, 'Ngeju Ayam $3 $2 1 $4')
    .replace(/\b(Ngeju\s+Ay)\s+(20\.000)\s*[!,;:]?\s*am\s+(SMALL|BIG)\b/gi, 'Ngeju Ayam $3 $2 1 $2')
    .replace(/\b(?:c[i1]n[o0]l|cim[o0]l)\s+m0\b/gi, 'CIMOL MO')
    .replace(/\b(?:porst|pors1|por5i|pors\]|p0rsi)\b/gi, 'PORSI')
    .replace(/\b(?:be5ar|8esar|bes4r|5e[s5][ao]r|se[s5][ao]r)\b/gi, 'BESAR')
    .replace(/\b(?:kectl|kbcil|kec\]l|yec[i1]l|aectl)\b/gi, 'KECIL')
    .replace(
      /^([ \t]*)(?:["“”'`(\[]*\s*)?(?:[17Il|!]z[a4]|[17Il|!]{2,4}[A4]?|[17Il|!]{1,3}h|I[A4])\s+(?=p[o0]r[s5][it1l\]]\s+(?:bes[a4]r|kecil)\b(?![^\n]*\d{1,3}[.,]\d{3}))/gim,
      '$1ZZA ',
    )
    .replace(
      /^([ \t]*)[“”"'`]+\s*(?=(?:am|ef|jot|zza)\s+p[o0]r[s5][it1l\]]\s+(?:bes[a4]r|kecil)\b)/gim,
      '$1',
    )
    .replace(
      /^([ \t]*)(?:["“”'`(\[]+\s*1|ttt|et)\s+(?=kecil\b(?![^\n]*\d{1,3}[.,]\d{3}))/gim,
      '$1ZZA PORSI ',
    )
    .replace(/(\breport\s*n[o0]\s*[:;=-]?\s*\d{2}-\d{3})[!|Il\]](?=$|[\s,;|])/gi, '$11')
    .replace(/\b(End\s*:\s*\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})\s+C[oa]\b/gi, '$1')
    .replace(/\bjas[i1l]r[t1il!]?4\b/gi, 'Jasir14')
    .replace(/\bsettlesent\b/gi, 'Settlement')
    .replace(/\btotal\s*settlement\b/gi, 'Total Settlement')
    .replace(/\b(?:[tT]{1,3}\s+)?[wv]odif[i1l]er\b/gi, 'MODIFIER')
    .replace(/\b(?:bumby|bumbv|bumb0|burnbu)\b/gi, 'Bumbu')
    .replace(/\bl[ae]vel\s*pedas\b/gi, 'Level Pedas')
    .replace(/\b(?:eo)?v[o0][i1l]d\s+(b[i1l]{2,3}|[i1]?t[ae][mnrs])\b/gi, (_, k) =>
      /b/i.test(k) ? 'Void Bill' : 'Void Item',
    )
    .replace(/\bmix\s+(?:bqo|bjo|b0[0o]|bo0)\b/gi, 'MIX BOJO')
    .replace(/\bmix\s+bojg[-\s]*/gi, 'MIX BOJO ')
    .replace(/^\s*n[i1]x\s+/gim, 'MIX ')
    .replace(/^\s*ct\s+aya[mn]?\s*\|?\s*$/gim, 'T AYAM')
    .replace(/^\s*a\s+aya\s*\|?\s*$/gim, 'A AYAM')
    .replace(/\b(?:n[o0]7{2}a|m[o0]7{2}a)\b/gi, 'MOZZA')
    .replace(/\b(?:t\s+avm|ayman)\b/gi, (m) => (/ayman/i.test(m) ? 'AYAM' : 'T AYAM'))
    .replace(/\b(?:jarella|zarella|1arella)\s+kua[hn]\s+kej[u]?\b/gi, 'ZARELLA KUAH KEJU')
    .replace(/\bm[o0]\s*[1il]arella\s+kuah\s+kej[u]?\b/gi, 'MOZARELLA KUAH KEJU')
    .replace(/(\b\d{1,3}[.,]\d{3}\s+\d{1,2})\s*[=—–]+\s*(\d{1,3}[.,]\d{3})\b/g, '$1 $2')
    .replace(/(\b\d{1,3}[.,]\d{3})\s*[©®™]+\s*$/gm, '$1')
    .replace(/(\b(?:cimol|mix|ngeju|kuah|frozen)\b[^\n]*?\d{1,3}[.,]\d{3}\s+\d{1,3}\s+\d{1,3}[.,]\d{3})\s+[\[\]|]+(?=\s*$)/gim, '$1')
    .replace(/\bco(mix)\b/gi, '$1')
    .replace(/\b(?:[mnkh][i1l]x)\s+(boj[o0]?|bqo|mozz?a?|ayam|beef)\b/gi, 'MIX $1')
    .replace(/\b(?:mix\s+moll|[mn][i1l]x\s+(?:w0[12]2|mlz|m0zz?a?)|[km][i1]x\s+[vw][i1][z2]|mix\s+[0o]?j[z2]{2}|m[i1]x\s+m[o0][z2][il1])\b/gi, 'MIX MOZZA')
    .replace(/\b([tm])\s+(?:mezz?a|mot+a|mc[iz1]ta|mczta)\b/gi, 'T MOZZA')
    .replace(/\bm[e3]{2}f\b/gi, 'BEEF')
    .replace(/\b(?:mix\s+)?mozz\s+a\s+(ayam|beef)\b/gi, 'MIX MOZZA $1')
    .replace(/\bmozz\s+a\s+(ayam|beef)\b/gi, 'MOZZA $1')
    .replace(/^\s*s[li]\s*ef\s*$/gim, 'BEEF')
    .replace(/^([A-Z]\s+MOZZ?A?)\s+(MIX\s+(?:MOZZ?A|BOJO|AYAM|BEEF)\b)/gim, '$1\n$2')
    .replace(/\btouble\s+ngeju\b/gi, 'Double Ngeju')
    .replace(/(?<![A-Za-z])(?:hoedu|noedu|noeu|noeju|n[gq]e[li1\]j]u|n[ao]e[li1j]u|n[gq]piu|neelu)\s*(ay(?:am)?|be(?:ef)?)(?=\s|$|\d)/gi, 'Ngeju $1')
    .replace(/\b(?:hoedu|noedu|noeu|noeju|n[gq]e[li1\]j]u|n[ao]e[li1j]u|n[gq]piu|neelu)\b/gi, 'Ngeju')
    .replace(/\bnae[;,]?\s+(ayam|beef|small|big)\b/gi, 'Ngeju $1')
    .replace(/\b(Ngeju\s+(?:Ay|Ayam))\b([^\n]*?)\r?\n\s*(?:[onm]{1,2}[fmn]?)\s+(shall|smal+l?)\b/gi, '$1$2\nam SMALL')
    .replace(/\b(Ngeju\s+(?:Be|Beef))\b([^\n]*?)\r?\n\s*(?:[oae]?[fmn]{1,2})\s+(shall|smal+l?)\b/gi, '$1$2\nef SMALL')
    .replace(/\b(Ngeju\s+Ay)\b([^\n]*?)\r?\n\s*(?:[onm]{1,2})\s+(?:r1[08]|rib|b1g|btg)\b/gi, '$1$2\nam BIG')
    .replace(/\b(Ngeju\s+Be)\b([^\n]*?)\r?\n\s*(?:[oae]?[fmn]{1,2})\s+(?:r1[08]|rib|b1g|btg)\b/gi, '$1$2\nef BIG')
    .replace(/\b(?:c[i1]mo\]|cimo\))\s+(ayam|beef|bojot|moz+a|mozz?arella)\b/gi, 'Cimol $1')
    .replace(/\bpors[il]\s+keci[\])!1]/gi, 'Porsi Kecil')
    .replace(/\b(Ngeju\s+Ay)\s+(40\.000)\s+0\.00\s*am\b/gi, 'Ngeju Ayam 40.000 1 40.000')
    .replace(/\bcategory\s*[:\s]\s*(?:bund|bung)[\]\s1l)]*(?:ing|i)\b/gi, 'Category:Bundling')
    .replace(/^\s*category\s*[:\s]\s*b[uy]\s*$/gim, 'Category:Bundling')
    .replace(/\bcategory\s+bundling\b/gi, 'Category:Bundling')
    .replace(/\b(?:category|c[ao]te?[gs]ory)\s*[:\s]\s*c[i1][smn][o0][l1\]!I|]?\s+(?:h[o0]zz[ea]|n[o0]zz[ea]|m[a4]zz[ea]|moz+a)\b/gi, 'Category:Cimol Mozza')
    .replace(/\b(?:category|c[ao]te?[gs]ory)\s*[:\s]\s*c[i1][nm][o0][l1\]!I|]?\s+ay[a4v][mnr]\b/gi, 'Category:Cimol Ayam')
    .replace(/\b(?:category|c[ao]te?[gs]ory)\s*[:\s]\s*c[i1][mn][o0a][l1\]!I|)]?\s*l?\s*[mnkh][i1l]x\b/gi, 'Category:Cimol Mix')
    .replace(/\bcategory\s*:\s*c[i1]m[o0]\]\s*l?\s*moz+a\b/gi, 'Category:Cimol Mozza')
    .replace(/\b(?:category|c[ao]te?[gs]ory)\s*[:\s]\s*c[i1][mn][o0][l1\]!I|]?\s*l?\s*b[o0]j[o0][t!]\b/gi, 'Category:Cimol Bojot')
    .replace(/\b(?:category|ca[it1r]e[gq]or[yv]|c[ao]te?[gs]ory)\s*[:.\s]\s*c[i1][mn][uo][i1l]\s*[pb]?e[sf]?\b/gi, 'Category:Cimol Beef')
    .replace(/\b(\d{1,3})\.00c\b/gi, '$1.000')
    // Strip OCR quote/bang noise directly attached to qty before lineTotal (e.g. "22.000 1\" 22,000", "11.000 1! 11.000")
    .replace(/(\d{1,3}[.,]\d{3}\s+\d{1,3})["'”’`!]+(?=\s+\d{1,3}[.,]\d{3})/g, '$1')
    // Automatic arithmetic quantity correction when lineTotal % unitPrice === 0 (e.g. "22.000 8 132.009" -> "22.000 6 132.000")
    .replace(
      /\b(\d{1,3})[.,](\d{3})\s+(\d{1,2})\s+(\d{1,3})[.,](\d{3})\b/g,
      (full, pK: string, pR: string, qStr: string, tK: string, tR: string) => {
        const up = parseInt(pK, 10) * 1000 + parseInt(pR, 10);
        const q = parseInt(qStr, 10);
        const tot = parseInt(tK, 10) * 1000 + parseInt(tR, 10);
        if (up <= 0 || tot <= 0) return full;
        if (tot % up === 0) {
          const expectedQty = tot / up;
          if (expectedQty >= 1 && expectedQty <= 60 && expectedQty !== q) {
            return `${pK}.${pR} ${expectedQty} ${tK}.${tR}`;
          }
        }
        return full;
      },
    )
    // Verified '.006' -> '.000' when unitPrice * qty === totK * 1000 (e.g. "15.000 3 45.006")
    .replace(
      /\b(\d{1,3})[.,](\d{3})\s+(\d{1,2})\s+(\d{1,3})\.006\b/g,
      (full, pK: string, pR: string, qStr: string, totK: string) => {
        const up = parseInt(pK, 10) * 1000 + parseInt(pR, 10);
        const q = parseInt(qStr, 10);
        const expected = parseInt(totK, 10) * 1000;
        return q > 0 && up * q === expected ? `${pK}.${pR} ${q} ${totK}.000` : full;
      },
    )
    // Verified 'gg 000' / 'gg.0gq' -> '66.000' when unitPrice * qty === 66000 (e.g. "MIX MOZZA 22.000 3 gg 000")
    .replace(
      /\b(\d{1,3})[.,](\d{3})\s+(\d{1,2})\s+gg[\s.]*[0o][gq0][gq0]\b/gi,
      (full, pK: string, pR: string, qStr: string) => {
        const up = parseInt(pK, 10) * 1000 + parseInt(pR, 10);
        const q = parseInt(qStr, 10);
        return up * q === 66000 ? `${pK}.${pR} ${q} 66.000` : full;
      },
    )
    // Fix garbled '.000' as 'op' before ZZA continuation line (e.g. "22.000 7 154 op\n11A PORSI BESAR")
    .replace(
      /\b(\d{1,3})\s+[o0][p0]\b(?=\s*\r?\n\s*(?:[|I!]?(?:[17Il]{1,4}[A4]|Z{1,2}[A4]))\s+PORS[IT])/gi,
      '$1.000',
    )
    // Split glued qty + ZZA continuation onto next line (e.g. "11.000 15114 PORSI KECIL 165.000", "22.000 471A PORSI BESAR", "11.000 §71A PORSI KECIL", "11.000 5774 PORSI KECIL")
    .replace(
      /(\b\d{1,3}[.,]\d{3}\s+)(\d[0-9sSgGqQoO]?|§)\s*([17Il]{2,3}[A4]|774|ZZA)\s+(PORS[IT]\s+(?:BESAR|KECIL)(?:\s+\d{1,3}[.,]\d{3})?)/gi,
      (_m, pfx: string, qTok: string, zTok: string, rest: string) =>
        `${pfx}${qTok === '§' ? '5' : qTok}\n${zTok} ${rest}`,
    )
    .replace(/(\b\d{1,3}[.,]\d{3}\s+)§(?=\s*(?:\r?\n\s*)?(?:ZZA|71A|771A|774|PORS[IT])\b)/gi, '$15')
    // Split glued or wrapped 'ZZA' misread '|77A' / '77A PORSI BESAR ...' / 'ZZA PORSI BESAR ...' onto its own continuation line
    .replace(
      /\b(\d{1,3}[.,]\d{3}\s+\d{1,3})[ \t]*[|I!]?\s*(?:77A|ZZA)\s+PORS[IT]\s+(BESAR|KECIL)\b[^\n]*/gi,
      '$1\nZZA PORSI $2',
    )
    // Single-qty symbol noise read between identical price & total (e.g. "35.000 { 35.000", "22.000 | 22.000")
    .replace(/\b(\d{1,3}[.,]\d{3})\s+[{}\[\](|!lI\]]\s*(\1)\b/g, '$1 1 $2')
    // Verified garbled qty token (e.g. "22.000 § 132.000", "11.000 1g 110.000", "11.000 1s 165.000") ONLY when lineTotal / unitPrice is an exact integer 1..60
    .replace(
      /\b(\d{1,3})[.,](\d{3})\s+([^{}\s\d][^\s]{0,2}|\d[^\s\d]{1,2})\s+(\d{1,3})[.,](\d{3})\b/g,
      (full, pK: string, pR: string, midTok: string, tK: string, tR: string) => {
        if (!/[§£$gqbos!{}\[\]()|lI\]°]/i.test(midTok)) return full;
        const up = parseInt(pK, 10) * 1000 + parseInt(pR, 10);
        const tot = parseInt(tK, 10) * 1000 + parseInt(tR, 10);
        if (up <= 0 || tot <= 0 || tot % up !== 0) return full;
        const expectedQty = tot / up;
        return expectedQty >= 1 && expectedQty <= 60 ? `${pK}.${pR} ${expectedQty} ${tK}.${tR}` : full;
      },
    )
    // Truncated ".000" on unit price verified by exact arithmetic unit * qty === lineTotal
    // Handles single-line ('7114' / '1577A') AND newline-split real Tesseract output:
    //   "CIMOL MO 22.     7\n114 PORST BESAR       154.000"
    //   "CIMOL MO 11.    15\n77A PORST KECIL         165.000"
    //   "CIMOL MO 22.000 7  154\n771A PORSI BESAR           000"
    .replace(
      /\b(CIMOL\s+MO)\s+(22|11)\.?(?:000)?[ \t]+([^\n]+?)(?:[ \t]*\r?\n[ \t]*(?:[|I!]?(?:[17I]{1,4}[A4]|Z{1,2}[A4]|I[A4]))[ \t]+|[ \t]+)PORS[IT][ \t]+(BESAR|KECIL)[ \t]+(\d{1,3})(?:[.,](\d{3}))?\b/gi,
      (
        full,
        name: string,
        unitK: string,
        mid: string,
        size: string,
        totK: string,
        totR: string | undefined,
      ) => {
        const up = parseInt(unitK, 10) * 1000;
        const midNums = mid.match(/\d+/g) ?? [];
        const tailNum = midNums.length >= 2 ? parseInt(midNums[midNums.length - 1], 10) : 0;
        // Case A: "CIMOL MO 22.000 7  154\n771A PORSI BESAR  000"
        if (!totR && totK === '000' && tailNum >= 10 && tailNum <= 999) {
          const splitTot = tailNum * 1000;
          if (splitTot % up === 0) {
            const expectedQty = Math.round(splitTot / up);
            if (
              expectedQty >= 1 &&
              expectedQty <= 50 &&
              midNums.slice(0, -1).some((n) => parseInt(n, 10) === expectedQty)
            ) {
              return `${name} ${unitK}.000 ${expectedQty} ${tailNum}.000\nZZA PORSI ${size.toUpperCase()}`;
            }
          }
        }
        // Case B: "CIMOL MO 22.     7\n114 PORST BESAR  154.000"
        if (totR) {
          const tot = parseInt(totK, 10) * 1000 + parseInt(totR, 10);
          if (tot % up === 0) {
            const expectedQty = Math.round(tot / up);
            if (expectedQty >= 1 && expectedQty <= 50) {
              const hasQty =
                midNums.some((n: string) => parseInt(n, 10) === expectedQty) ||
                midNums.some((n: string) => n.startsWith(String(expectedQty)));
              if (hasQty) {
                return `${name} ${unitK}.000 ${expectedQty} ${totK}.${totR}\nZZA PORSI ${size.toUpperCase()}`;
              }
            }
          }
        }
        return full;
      },
    )
    .replace(
      /(^|\n)[ \t]*[^\w\n]{0,4}\s*\d[\d\s]{0,3}[.,][ \t]*\r?\n[ \t]*[i1l!\|]\s+000[ \t]+(\d{1,2})[ \t]+(\d{1,3})[.,](\d{3})\b/gi,
      (full, pfx: string, qStr: string, tK: string, tR: string) => {
        const q = parseInt(qStr, 10);
        const tot = parseInt(tK, 10) * 1000 + parseInt(tR, 10);
        if (q >= 1 && q <= 50 && tot >= 10000 && tot % q === 0) {
          const up = tot / q;
          if (up >= 6000 && up <= 40000 && up % 1000 === 0) {
            const fmtUp = String(up).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
            return `${pfx}MIX ${fmtUp} ${q} ${tK}.${tR}`;
          }
        }
        return full;
      },
    )
    .replace(
      /^([ \t]*)(?:t?ota[l1]?)[ \t]*\r?\n[ \t]*(CT|[Tt]|\d{1,3})[ \t]+(\d{1,3})[.,](\d{3})\s*$/gim,
      '$1Total $2 $3.$4',
    )
    .replace(/\b(?:mix\s+mozz?a?)\s+(?:mef|b[i1l]ef|b[e3]ep)\b/gi, 'MIX MOZZA BEEF')
    .replace(/\btota[l1\]\)!]\s+[oq]ty\s+[i1l|]?te[mnrsw]\b/gi, 'Total Qty Item')
    .replace(/\bcategory\s*:\s*cim[o0][l1\]!I|]\s+(?:kuah|kuch|xuah|kush|kuzh)\b/gi, 'Category:Cimol Kuah')
    .replace(/\bcategory\s*:\s*cim[o0][l1\]!I|]\s+(?:bojot|bojo[t!])\b/gi, 'Category:Cimol Bojot')
    .replace(/\bcategory\s*:\s*cim[o0][l1\]!I|]\s+(?:beef|bee|b[e3]mf|tee!|be[e3]t)\b/gi, 'Category:Cimol Beef')
    .replace(/\bcategory\s*:\s*c[i1][nm][o0][l1\]!I|)]?\s*[\]\s]*[mnkh]?[i1l]x\b/gi, 'Category:Cimol Mix')
    .replace(/\bcategory\s*:\s*cim[o0][l1\]!I|]\s+(?:moz+a|m[o0]z+a)\b/gi, 'Category:Cimol Mozza')
    .replace(/\bcategory\s*:\s*cim[o0][l1\]!I|]\s+(?:ayam|ay[a4]n|ay[a4]m)\b/gi, 'Category:Cimol Ayam')
    .replace(/(?<![A-Za-z0-9])(?:qr|gr|or|0r|@r)[\s_./-]*b[\s_./-]*ca(?![A-Za-z0-9])/gi, 'QR BCA')
    .replace(/\btiktok\s*(?:60|g[(@C0])(?=\s*[:=-]?\s*\d|\s|$)/gi, 'TIKTOK GO')
    .replace(/(?<![A-Za-z0-9])(?:ash|suash|sash|cuash|cah|c4sh|ca5h)(?=\s*[:=-]?\s*\d{1,3}[.,]\d{3})/gi, 'CASH')
    .replace(/\b(?:gummary|sumnary)\s*sales\b/gi, 'SUMMARY SALES')
    .replace(/\b(?:nethod|hethod|netung|het)\s*of\s*pa[ty]m?[e3]nt\b|\bheth\w*\s+yment\b/gi, 'METHOD OF PAYMENT')
    .replace(/\b(?:gwoss|gr[o0]ss|goss)\s*(?:s[ae3]l[e3]s|ses|shles|shes|wes|s[mn][gq][s5]|sags|s[ae][e3]s|sLs|sas)\b/gi, 'GROSS SALES')
    .replace(/(?:^|\b|\[)(?:[\[\]|1il!]*t[e3]m|[1il|]?tem|1?ten|iten|iteh|[i1l]tn)\s*[§$s5]?\s*(?:sales|ales)\b/gi, 'ITEM SALES')
    .replace(/\bdis[cs][o0]unt\s*b(?:[il1]{1,3}|ry)\b,?/gi, 'DISCOUNT BILL')
    .replace(/\b(?:sel[i1l]s[i1l][nh]|selish|salish|sel1eth|selisth)\s+(?:u?ang|lang)\b/gi, 'Selisih Uang')
    .replace(/\bselisih\s+uang\s*[:=-]?\s*[®©](?=\s|$)/gi, 'Selisih Uang 0')
    .replace(/\b(?:jumlah|juslah|junlah)\s+(?:u?ang|lang)\b/gi, 'Jumlah Uang')
    .replace(/\btota[l1\]\)!]\s+(?:[o0][mn][sz]s?[e3s]{1,2}[t!]|met|set)\b/gi, 'Total Omset')
    .replace(/\btota[l1\]\)!]\s*settlement\s+c(?:ash|oon|ozi)\b/gi, 'Total Settlement Cash')
    .replace(/\btota[l1\]\)!]\s+[oq]ty\b/gi, 'Total Qty')
    .replace(/^\s*[|'"`]?\s*tota[l1\]\)!]\s+(?=\d{1,3}\s+\d{1,3}[.,]\d{3})/gim, 'Total ')
    .replace(/^[^\w\n]{0,8}sh[i1l]t\s+[pr]eport\b[^\n]*$/gim, '---Shift Report Settlement---')
    .replace(/\b[cl1i][i1l]m[ou0]l\s*b[ou0]j[ou0]t\s+aa\b/gi, 'CIMOL BOJOT AA')
    .replace(/\b[j1i][l1i]\.?\s*pramuk[agq]\b/gi, 'Jl. Pramuka')
    .replace(/\b(?:bunty|bumby)\b/gi, 'Bumbu')
    .replace(/\bavan\s+(?:bawang|bayang)\b/gi, 'Ayam Bawang')
    .replace(/\basin\s+pedag\b/gi, 'Asin Pedas')
    .replace(/\bnaeiu\s+avan\s+small\b/gi, 'Ngeju Ayam SMALL')
    .replace(/\btidak\s+paka\}\s*/gi, 'Tidak Pakai ')
    .replace(/\b(\d{1,3})\.\s+(\d{3})(?!\d)/g, '$1.$2')
    .replace(/\b(\d{1,3}),(\d{3})(?!\d)/g, '$1.$2');
}

/**
 * Normalisasi menyeluruh teks hasil OCR Offline untuk tampilan "Hasil Teks dari Foto (Bisa Diedit)"
 * maupun pemrosesan parser tanpa mengarang angka atau nama cabang:
 * - Memperbaiki typo kata per kata di header, kategori, item menu (termasuk Mozza terpotong), modifier, dan summary.
 * - Tidak mengubah dokumen Stock Opname maupun Z-Report Klikit.
 */
export function neatOfflineSalesOcrText(rawText: string): string {
  if (!rawText) return '';
  if (
    /\[STOCK\s*OPNAME\]|\bSO_ROW\s*:/i.test(rawText) ||
    /\b(?:z[-\s]*report|powered\s+by\s+klikit|rekap\s+(?:penjualan|item|metode\s+pembayaran|channel\s+pembayaran))\b/i.test(
      rawText,
    )
  ) {
    return neatSalesOcrText(rawText);
  }
  const preFixed = fixTabletAndModifierTypos(rawText);
  const fixed = fixThermalFragmentText(preFixed);
  const preMerged = mergeWrappedOcrMenuLines(fixed);
  const normalized = normalizeOfflineReceiptText(preMerged);
  const neated = neatSalesOcrText(normalized || preMerged);
  const tabletMappedFromFixed = mapTabletSettlementLayout(fixed, {cleanChrome: false});
  const tabletMapped = tabletMappedFromFixed.isTabletModal
    ? tabletMappedFromFixed
    : mapTabletSettlementLayout(rawText, {cleanChrome: false});
  const isTabletModal = tabletMapped.isTabletModal;
  const chromeStripped = isTabletModal ? mapTabletSettlementLayout(neated).cleanText : neated;
  return sanitizeOfflineReceiptLines(chromeStripped, {isTabletModal});
}

/**
 * Ketika setiap pass OCR SUMMARY SALES memiliki angka berbeda per baris karena kontras tinta
 * (mis. pass A membaca QR BCA 456.000 & TIKTOK 85.000, sementara pass B membaca QR BCA 458.000 & TIKTOK 65.000),
 * cari satu-satunya kombinasi nilai NYATA yang pernah terbaca OCR untuk tiap field yang jumlahnya tepat sama dengan OMSET terverifikasi.
 * Tidak mengarang angka baru — hanya konsensus lintas pass OCR yang sudah berjalan.
 */
function reconcileModifierStripFromPasses(bestText: string, allPasses: string[]): string {
  if (!bestText) return bestText;
  const headerKeyOf = (line: string): string | null => {
    const low = line.toLowerCase();
    if (/\bbumbu\s+porsi\s+besar\b|\bbesar\s+\d+\s*$/.test(low) && !/\b(?:level|topping|toping)\b/.test(low)) {
      return 'bumbu_besar';
    }
    if (/\bbumbu\s+porsi\s+kecil\b/.test(low)) return 'bumbu_kecil';
    if (/\blevel\s+pedas\s+porsi\s+besar\b/.test(low)) return 'level_besar';
    if (/\blevel\s+pedas\s+porsi\s+kecil\b/.test(low)) return 'level_kecil';
    if (/\btopp?ing\s+untuk\s+porsi\s+besar\b/.test(low)) return 'topping_besar';
    if (/\btopp?ing\s+untuk\s+porsi\s+kecil\b/.test(low)) return 'topping_kecil';
    return null;
  };
  const headerLabelOf = (key: string): string => {
    switch (key) {
      case 'bumbu_besar': return 'Bumbu Porsi Besar';
      case 'bumbu_kecil': return 'Bumbu Porsi Kecil';
      case 'level_besar': return 'Level Pedas Porsi Besar';
      case 'level_kecil': return 'Level Pedas Porsi Kecil';
      case 'topping_besar': return 'Topping Untuk Porsi Besar';
      case 'topping_kecil': return 'Topping Untuk Porsi Kecil';
      default: return '';
    }
  };
  const childKeyOf = (line: string): string | null => {
    const low = line.toLowerCase();
    if (/jagung\s+bakar/.test(low)) return 'jagung_bakar';
    if (/balado/.test(low)) return 'balado';
    if (/barbe[qg]ue|bbq/.test(low)) return 'barbeque';
    if (/asin\s+pedas/.test(low)) return 'asin_pedas';
    if (/ayam\s+bawang/.test(low)) return 'ayam_bawang';
    if (/daun\s+jeruk/.test(low)) return 'daun_jeruk';
    if (/extra\s+pedas/.test(low)) return 'extra_pedas';
    if (/\blv\s*1\b/.test(low)) return 'lv1';
    if (/\blv\s*2\b/.test(low)) return 'lv2';
    if (/\blv\s*3\b/.test(low)) return 'lv3';
    if (/bawang\s+putih\s+goreng/.test(low)) return 'bawang_putih_goreng';
    if (/tidak\s+pakai/.test(low)) return 'tidak_pakai';
    return null;
  };
  const trailingCountOf = (line: string): number | null => {
    const m = /\s(\d{1,3})\s*$/.exec(line.trim());
    if (!m) return null;
    const v = parseInt(m[1], 10);
    return Number.isFinite(v) && v >= 0 && v <= 200 ? v : null;
  };
  const isSingleDigitConfusableCount = (a: number, b: number): boolean => {
    if (a === b || a < 0 || b < 0) return false;
    const sa = String(a);
    const sb = String(b);
    if (sa.length !== sb.length) return false;
    const pairs = ['17', '71', '14', '41', '38', '83', '39', '93', '56', '65', '58', '85', '68', '86', '08', '80', '06', '60', '27', '72', '49', '94'];
    let diffs = 0;
    for (let k = 0; k < sa.length; k++) {
      if (sa[k] === sb[k]) continue;
      if (!pairs.includes(sa[k] + sb[k])) return false;
      diffs++;
    }
    return diffs === 1;
  };

  // Collect observed header counts & child counts per block across all OCR passes
  const altHeaderCounts = new Map<string, Set<number>>();
  const altChildCounts = new Map<string, Map<string, Set<number>>>();
  for (const pass of [bestText, ...allPasses]) {
    let curKey: string | null = null;
    for (const raw of pass.split(/\r?\n/)) {
      const ln = raw.trim();
      if (!ln) continue;
      const hk = headerKeyOf(ln);
      if (hk) {
        curKey = hk;
        const hc = trailingCountOf(ln);
        if (hc !== null && hc > 0) {
          if (!altHeaderCounts.has(hk)) altHeaderCounts.set(hk, new Set());
          altHeaderCounts.get(hk)!.add(hc);
        }
        continue;
      }
      if (!curKey) continue;
      const ck = childKeyOf(ln);
      const cc = trailingCountOf(ln);
      if (ck && cc !== null && cc > 0) {
        if (!altChildCounts.has(curKey)) altChildCounts.set(curKey, new Map());
        const m = altChildCounts.get(curKey)!;
        if (!m.has(ck)) m.set(ck, new Set());
        m.get(ck)!.add(cc);
      }
    }
  }

  // Parse blocks from bestText and reconcile purely via arithmetic + cross-pass observations
  const lines = bestText.split(/\r?\n/);
  interface ModBlock {
    headerIdx: number;
    key: string;
    headerCount: number | null;
    children: Array<{idx: number; key: string | null; count: number | null; raw: string}>;
  }
  const blocks: ModBlock[] = [];
  let cur: ModBlock | null = null;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (!ln) continue;
    const hk = headerKeyOf(ln);
    if (hk) {
      cur = {headerIdx: i, key: hk, headerCount: trailingCountOf(ln), children: []};
      blocks.push(cur);
      continue;
    }
    if (cur) {
      cur.children.push({idx: i, key: childKeyOf(ln), count: trailingCountOf(ln), raw: ln});
    }
  }

  for (const blk of blocks) {
    const validChildren = blk.children.filter((c) => c.key !== null);
    if (validChildren.length === 0) continue;

    // Single-child topping block: header count must match child count when header is garbled (e.g. "1(" vs child "17")
    if (blk.key.startsWith('topping_') && validChildren.length === 1 && validChildren[0].count !== null && validChildren[0].count > 0) {
      const childVal = validChildren[0].count;
      const rawHdr = lines[blk.headerIdx].trim();
      const hasGarbledTail = /\s+\d*\([^\d]*$|\s+[^\d\s]+$/.test(rawHdr);
      if (
        blk.headerCount === null ||
        hasGarbledTail ||
        (blk.headerCount !== childVal &&
          (String(childVal).endsWith(String(blk.headerCount)) ||
            String(childVal).startsWith(String(blk.headerCount)) ||
            isSingleDigitConfusableCount(blk.headerCount, childVal)))
      ) {
        lines[blk.headerIdx] = `${headerLabelOf(blk.key)} ${childVal}`;
        blk.headerCount = childVal;
      }
      continue;
    }

    // Reconcile header count from alternate passes if current header count is missing/truncated (e.g. 7 vs 17)
    const knownSum = validChildren.reduce((a, c) => a + (c.count ?? 0), 0);
    const missingChildren = validChildren.filter((c) => c.count === null);
    const hdrOpts = Array.from(altHeaderCounts.get(blk.key) ?? []);
    if (hdrOpts.length > 0) {
      if (blk.headerCount === null) {
        const bestAlt = hdrOpts.find((h) => h >= knownSum);
        if (bestAlt !== undefined) {
          lines[blk.headerIdx] = `${headerLabelOf(blk.key)} ${bestAlt}`;
          blk.headerCount = bestAlt;
        }
      } else {
        const truncatedAlt = hdrOpts.find(
          (h) =>
            h > blk.headerCount! &&
            String(h).endsWith(String(blk.headerCount!)) &&
            h >= knownSum - 4 &&
            h <= knownSum + 4,
        );
        if (truncatedAlt !== undefined) {
          lines[blk.headerIdx] = `${headerLabelOf(blk.key)} ${truncatedAlt}`;
          blk.headerCount = truncatedAlt;
        }
      }
    }

    const H = blk.headerCount;
    if (H === null || H <= 0) continue;

    // Insert any missing child flavor observed in alternate passes (e.g. "-Ayam Bawang 1" read in PSM 6)
    const childLabelOf = (ck: string): string => {
      switch (ck) {
        case 'jagung_bakar': return 'Jagung Bakar';
        case 'balado': return 'Balado';
        case 'barbeque': return 'Barbeque';
        case 'asin_pedas': return 'Asin Pedas';
        case 'ayam_bawang': return 'Ayam Bawang';
        case 'daun_jeruk': return 'Daun Jeruk';
        case 'extra_pedas': return 'Extra Pedas';
        case 'lv1': return 'Lv 1';
        case 'lv2': return 'Lv 2';
        case 'lv3': return 'Lv 3';
        case 'bawang_putih_goreng': return 'Bawang Putih Goreng';
        case 'tidak_pakai': return 'Tidak Pakai';
        default: return '';
      }
    };
    const altMap = altChildCounts.get(blk.key);
    let curSumWithMissing = validChildren.reduce((a, c) => a + (c.count ?? 0), 0);
    if (altMap && curSumWithMissing >= H && missingChildren.length > 0) {
      const preFixes: Array<{child: typeof validChildren[number]; val: number}> = [];
      for (const c of validChildren) {
        if (!c.key || c.count === null) continue;
        const altVals = Array.from(altMap.get(c.key) ?? []);
        for (const av of altVals) {
          if (av < c.count && isSingleDigitConfusableCount(c.count, av)) {
            preFixes.push({child: c, val: av});
          }
        }
      }
      if (preFixes.length === 1) {
        const pf = preFixes[0];
        if (pf.child.idx >= 0) {
          lines[pf.child.idx] = lines[pf.child.idx].replace(/\s+\d{1,3}\s*$/, ` ${pf.val}`);
          pf.child.raw = lines[pf.child.idx].trim();
        }
        curSumWithMissing -= pf.child.count! - pf.val;
        pf.child.count = pf.val;
      }
    }
    if (altMap && (curSumWithMissing < H || missingChildren.length > 0)) {
      const presentKeys = new Set(validChildren.map((c) => c.key).filter(Boolean));
      const insertedLines: string[] = [];
      let addedSum = 0;
      for (const [ck, vals] of altMap.entries()) {
        if (presentKeys.has(ck) || vals.size !== 1) continue;
        const val = Array.from(vals)[0];
        if (val > 0 && curSumWithMissing + addedSum + val <= H) {
          const lbl = childLabelOf(ck);
          if (lbl) {
            insertedLines.push(`-${lbl} ${val}`);
            addedSum += val;
            validChildren.push({idx: -1, key: ck, count: val, raw: `-${lbl} ${val}`});
          }
        }
      }
      if (insertedLines.length > 0) {
        const lastIdx = blk.children[blk.children.length - 1]?.idx ?? blk.headerIdx;
        lines[lastIdx] = `${lines[lastIdx]}\n${insertedLines.join('\n')}`;
      }
    }

    const updatedSum = validChildren.reduce((a, c) => a + (c.count ?? 0), 0);

    // Normalize single-digit OCR confusion on 1 child if an alternate pass read the exact balancing value
    if (missingChildren.length === 0 && updatedSum !== H) {
      const fixes: Array<{child: typeof validChildren[number]; val: number}> = [];
      for (const c of validChildren) {
        if (!c.key || c.count === null) continue;
        const needed = c.count + (H - updatedSum);
        if (needed <= 0) continue;
        const altSet = altChildCounts.get(blk.key)?.get(c.key);
        const confirmedByAlt = Boolean(altSet?.has(needed));
        if (confirmedByAlt) {
          fixes.push({child: c, val: needed});
        }
      }
      if (fixes.length === 1) {
        const f = fixes[0];
        lines[f.child.idx] = f.child.raw.replace(/\s+\d{1,3}\s*$/, ` ${f.val}`);
        f.child.count = f.val;
      }
    }

    // If exactly 1 child has a garbled/missing trailing qty (e.g. "-Jagung Bakar ar"), solve H - updatedSum
    if (missingChildren.length === 1) {
      const rem = H - updatedSum;
      if (rem >= 1 && rem <= 40) {
        const mc = missingChildren[0];
        const cleanedLabel = mc.raw
          .replace(/\s+[A-Za-z]{1,3}\s*$/, '')
          .replace(/^(?!-)(?=[A-Za-z])/, '-');
        lines[mc.idx] = `${cleanedLabel} ${rem}`;
        mc.count = rem;
      } else {
        // Check if 1 sibling also differs from an alternate pass such that rem becomes positive
        const mc = missingChildren[0];
        const siblingFixes: Array<{sib: typeof validChildren[number]; val: number; mcVal: number}> = [];
        for (const sib of validChildren) {
          if (sib === mc || !sib.key || sib.count === null) continue;
          const altVals = Array.from(altChildCounts.get(blk.key)?.get(sib.key) ?? []);
          for (const av of altVals) {
            if (av === sib.count) continue;
            const newRem = H - (updatedSum - sib.count + av);
            if (newRem >= 1 && newRem <= 40 && isSingleDigitConfusableCount(sib.count, av)) {
              siblingFixes.push({sib, val: av, mcVal: newRem});
            }
          }
        }
        if (siblingFixes.length === 1) {
          const sf = siblingFixes[0];
          if (sf.sib.idx >= 0) {
            lines[sf.sib.idx] = sf.sib.raw.replace(/\s+\d{1,3}\s*$/, ` ${sf.val}`);
          }
          sf.sib.count = sf.val;
          const cleanedLabel = mc.raw
            .replace(/\s+[A-Za-z]{1,3}\s*$/, '')
            .replace(/^(?!-)(?=[A-Za-z])/, '-');
          lines[mc.idx] = `${cleanedLabel} ${sf.mcVal}`;
          mc.count = sf.mcVal;
        }
      }
    }
  }
  return lines.join('\n');
}

export function synthesizeBalancedSummaryFromPasses(
  bestText: string,
  candidateTexts: string[],
): string {
  if (!bestText || isSummaryOcrBalanced(bestText) || candidateTexts.length < 1) {
    return bestText;
  }
  const normScan = (t: string) =>
    t
      .replace(/(\d{1,3})\s*([.,])\s*(\d{3})\b/g, '$1$2$3')
      .replace(/(\d{1,3})\s*([.,])\s*(\d{3})\b/g, '$1$2$3');
  const cleanBest = normScan(bestText);
  const allTexts = [
    cleanBest,
    ...candidateTexts.map(normScan).filter((t) => t && t !== cleanBest),
  ];

  const itemSalesRe = /\b(?:[i1l]?t[e3]?[mnrh]|[i1l]tn)\s*sales\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i;
  const discRe =
    /\bd[i1][sc]+[o0]u?n[ti]?\s*(?:b[il1]{1,3}|b[i1]u[i1]?|bru|ari)\s*,?\s*[:=-]?\s*\(?\s*(\d{1,3}(?:[.,]\d{3})*)\s*\)?/i;
  const tikFullRe =
    /\bt[i1]k\s*[ti1]?[o0]k\s*(?:g[o0d@(\[]|60|c[o0]|gq)\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i;
  const tikClippedRe =
    /\bt[i1]k\s*[ti1]?[o0]k\s*(?:g[o0d@(\[]|60|c[o0]|gq)\s*[:=-]?\s*(\d{1,3})[.,](\d{1,2})(?=\D|$)/i;

  let itemSales = extractSummaryMoney(cleanBest, itemSalesRe);
  const discM = discRe.exec(cleanBest);
  let discount = discM ? parseInt(discM[1].replace(/[.,]/g, ''), 10) || 0 : 0;

  // Pick ITEM SALES and DISCOUNT BILL across ALL OCR passes when bestText dropped/garbled a line
  if (itemSales <= 0) {
    for (const t of allTexts) {
      const altItem = extractSummaryMoney(t, itemSalesRe);
      if (altItem > 0) {
        itemSales = altItem;
        break;
      }
    }
  }
  if (discount <= 0) {
    for (const t of allTexts) {
      const altDiscM = discRe.exec(t);
      const altDisc = altDiscM ? parseInt(altDiscM[1].replace(/[.,]/g, ''), 10) || 0 : 0;
      if (altDisc > 0) {
        discount = altDisc;
        break;
      }
    }
  }

  const omsetCounts = new Map<number, number>();
  for (const t of allTexts) {
    const hasOtherOrderType = /\b(?:dine\s*in|gofood|grabfood|shopeefood)\s*[:=-]?\s*[1-9]/i.test(t);
    const cands = [
      extractSummaryMoney(
        t,
        /(?<!total\s)(?<!tota[\])!]\s)\b(?:om[sz]et|onset|0nset|wset|0mset)\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
      ),
      extractSummaryMoney(
        t,
        /\b(?:total|tota[\])!])\s+(?:om[sz]et|onset|0nset|wset|0mset)\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
      ),
      extractSummaryMoney(
        t,
        /\bg(?:ross|oss)\s*(?:sat\s*cs|sa[lt]\s*c?s|shles|ses|s[a-z]{2,5})\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
      ),
      extractSummaryMoney(
        t,
        /(?:[mw]ethod\s+of\s+payment[\s\S]{0,160}?)?\b(?:total|tota[\])!])\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
      ),
      !hasOtherOrderType
        ? extractSummaryMoney(t, /\btake\s*away\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i)
        : 0,
    ];
    for (const v of cands) {
      if (
        v > 0 &&
        (itemSales <= 0 ||
          itemSales - discount === v ||
          (itemSales > v && (itemSales - v) % 100 === 0 && itemSales - v < itemSales * 0.5) ||
          Math.abs(itemSales - discount - v) <= 2000 ||
          allTexts.some((alt) => {
            const altItem = extractSummaryMoney(alt, itemSalesRe);
            return altItem > 0 && altItem - discount === v;
          }))
      ) {
        omsetCounts.set(v, (omsetCounts.get(v) ?? 0) + 1);
      }
    }
  }
  if (omsetCounts.size === 0) return bestText;
  const exactDerivedOmset =
    itemSales > 0 && discount >= 0 && itemSales > discount ? itemSales - discount : 0;
  const targetOmset = Array.from(omsetCounts.entries()).sort((a, b) => {
    if (exactDerivedOmset > 0) {
      if (a[0] === exactDerivedOmset && b[0] !== exactDerivedOmset) return -1;
      if (b[0] === exactDerivedOmset && a[0] !== exactDerivedOmset) return 1;
    }
    const aRound = a[0] % 100 === 0 ? 1 : 0;
    const bRound = b[0] % 100 === 0 ? 1 : 0;
    if (aRound !== bRound) return bRound - aRound;
    if (b[1] !== a[1]) return b[1] - a[1];
    return 0;
  })[0][0];

  if (targetOmset > 0 && (itemSales <= 0 || itemSales - discount !== targetOmset)) {
    const itemSalesCounts = new Map<number, number>();
    const discCounts = new Map<number, number>();
    for (const t of allTexts) {
      const iv = extractSummaryMoney(t, itemSalesRe);
      if (iv > 0) itemSalesCounts.set(iv, (itemSalesCounts.get(iv) ?? 0) + 1);
      const dm = discRe.exec(t);
      const dv = dm ? parseInt(dm[1].replace(/[.,]/g, ''), 10) || 0 : 0;
      if (dv > 0) discCounts.set(dv, (discCounts.get(dv) ?? 0) + 1);
    }
    const balancedPairs: Array<{iv: number; dv: number; score: number}> = [];
    for (const [iv, ic] of itemSalesCounts.entries()) {
      for (const [dv, dc] of discCounts.entries()) {
        if (iv - dv === targetOmset) {
          balancedPairs.push({iv, dv, score: ic * 3 + dc * 2});
        }
      }
      if (iv === targetOmset && discCounts.size === 0) {
        balancedPairs.push({iv, dv: 0, score: ic * 3});
      }
    }
    if (balancedPairs.length > 0) {
      balancedPairs.sort((a, b) => b.score - a.score);
      itemSales = balancedPairs[0].iv;
      discount = balancedPairs[0].dv;
    } else {
      for (const t of allTexts) {
        const altItem = extractSummaryMoney(t, itemSalesRe);
        if (altItem > 0 && altItem - discount === targetOmset) {
          itemSales = altItem;
          break;
        }
      }
    }
    if (itemSales - discount !== targetOmset) {
      // Recover ITEM SALES right below SUMMARY SALES when label text was garbled (e.g. "[Teu aa AL 288.000")
      const expectedItemSales = targetOmset + discount;
      const foundUnderSummary = allTexts.some((t) => {
        const mSub = /\bsummary\s*sales\b[^\n]*\r?\n[^\n]{0,36}?(\d{1,3}(?:[.,]\d{3})+)/i.exec(t);
        const v = mSub ? parseInt(mSub[1].replace(/[.,]/g, ''), 10) || 0 : 0;
        return v > 0 && v === expectedItemSales;
      });
      if (foundUnderSummary) {
        itemSales = expectedItemSales;
      }
    }
  }

  const collectSet = (re: RegExp, allowZero = false): number[] => {
    const set = new Set<number>();
    for (const t of allTexts) {
      const v = extractSummaryMoney(t, re);
      if (v > 0) set.add(v);
    }
    if (allowZero || set.size === 0) set.add(0);
    return Array.from(set);
  };
  const collectCounts = (re: RegExp): Map<number, number> => {
    const counts = new Map<number, number>();
    for (const t of allTexts) {
      const v = extractSummaryMoney(t, re);
      if (v > 0) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    return counts;
  };

  const cashRe = /(?<!settlement\s)(?<!total\s)(?<!tota[\])!]\s)\bcash\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i;
  const qrRe = /(?<![A-Za-z0-9])(?:qr|gr|or|0r|@r)[\s_./-]*b[\s_./-]*ca?\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i;
  const cashVals = collectSet(cashRe, false);
  const cashCounts = collectCounts(cashRe);
  const settlementVals = collectSet(/\b(?:total|tota[\])!])\s+settlement\s+cash\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i, false);
  for (const sv of settlementVals) {
    if (sv > 0 && !cashVals.includes(sv)) cashVals.push(sv);
  }
  // Recover printed CASH amount when yellow glare garbled only the word "CASH" (e.g. "Co Se 235.000" right above "QR BCA 258.000")
  if (!cashVals.some((v) => v > 0)) {
    for (const t of allTexts) {
      const mPay = /\bmethod\s*(?:of\s*)?payment\b[\s\S]{0,120}?(\d{1,3}(?:[.,]\d{3})+)[ \t—–\-=|,.:;~_]*\r?\n[ \t—–\-=|,.:;~_]*(?:qr|gr|or|0r|@r)[\s_./-]*b[\s_./-]*ca\b/i.exec(t);
      if (mPay) {
        const cv = parseInt(mPay[1].replace(/[.,]/g, ''), 10) || 0;
        if (cv > 0 && cv < targetOmset && !cashVals.includes(cv)) {
          cashVals.push(cv);
        }
      }
    }
  }
  const qrVals = collectSet(qrRe, false);
  const qrCounts = collectCounts(qrRe);
  const tikVals = collectSet(tikFullRe, true);
  // Recover right-edge clipped decimal amounts (e.g. "CASH 258.00", "QR BCA 258.00", "TIKTOK GO 76.5")
  const parseRightClippedChannel = (re: RegExp): number[] => {
    const outVals: number[] = [];
    for (const t of allTexts) {
      const m = re.exec(t);
      if (!m) continue;
      const whole = parseInt(m[1], 10) || 0;
      const frac = m[2] || '';
      if (whole <= 0 || !frac || frac.length > 2) continue;
      const v = whole * 1000 + parseInt(frac.padEnd(3, '0'), 10);
      if (v > 0 && !outVals.includes(v)) outVals.push(v);
    }
    return outVals;
  };
  if (!cashVals.some((v) => v > 0)) {
    for (const cv of parseRightClippedChannel(/(?<!settlement\s)(?<!total\s)(?<!tota[\])!]\s)\bcash\s*[:=-]?\s*(\d{1,3})[.,](\d{1,2})(?=\D|$)/i)) {
      if (!cashVals.includes(cv)) cashVals.push(cv);
    }
  }
  if (!qrVals.some((v) => v > 0)) {
    for (const qv of parseRightClippedChannel(/(?<![A-Za-z0-9])(?:qr|gr|or|0r|@r)[\s_./-]*b[\s_./-]*ca?\s*[:=-]?\s*(\d{1,3})[.,](\d{1,2})(?=\D|$)/i)) {
      if (!qrVals.includes(qv)) qrVals.push(qv);
    }
  }
  const clippedTikPrefixes: string[] = [];
  for (const t of allTexts) {
    const cm = tikClippedRe.exec(t);
    if (cm) {
      const prefix = `${cm[1]}.${cm[2]}`;
      if (!clippedTikPrefixes.includes(prefix)) {
        clippedTikPrefixes.push(prefix);
      }
      const tv = (parseInt(cm[1], 10) || 0) * 1000 + parseInt(cm[2].padEnd(3, '0'), 10);
      if (tv > 0 && !tikVals.includes(tv)) {
        tikVals.push(tv);
      }
    }
  }
  const hasAnyTiktokKeyword = allTexts.some((t) => /\bt[i1]k\s*[ti1]?[o0]k\b/i.test(t));

  if (cashVals.length === 0 || qrVals.length === 0) return bestText;

  const solutions: Array<{cash: number; qr: number; tik: number}> = [];
  for (const c of cashVals) {
    if (c <= 0) continue;
    for (const q of qrVals) {
      if (q <= 0) continue;
      for (const tk of tikVals) {
        if (c + q + tk === targetOmset) {
          if (!solutions.some((s) => s.cash === c && s.qr === q && s.tik === tk)) {
            solutions.push({cash: c, qr: q, tik: tk});
          }
        }
      }
    }
  }
  const isSingleDigitConfusableMoney = (aVal: number, bVal: number): boolean => {
    if (aVal <= 0 || bVal <= 0 || aVal === bVal) return false;
    const sa = String(Math.round(aVal));
    const sb = String(Math.round(bVal));
    if (sa.length !== sb.length) return false;
    const pairs = [
      '17', '71', '14', '41', '38', '83', '39', '93',
      '56', '65', '58', '85', '68', '86', '08', '80',
      '06', '60', '09', '90', '27', '72', '49', '94',
    ];
    let diffs = 0;
    for (let k = 0; k < sa.length; k++) {
      if (sa[k] === sb[k]) continue;
      if (!pairs.includes(sa[k] + sb[k])) return false;
      diffs++;
    }
    return diffs === 1;
  };
  const clippedTikMatches = (remTik: number): boolean => {
    if (clippedTikPrefixes.length === 0 || remTik <= 0) return false;
    const thousands = Math.floor(remTik / 1000);
    const hundredsDigit = Math.floor((remTik % 1000) / 100);
    const expectedPrefix = `${thousands}.${hundredsDigit}`;
    for (const cp of clippedTikPrefixes) {
      if (cp === expectedPrefix) return true;
      // Handle 1-digit OCR confusion on clipped token (e.g. "16.5" vs "76.5")
      if (cp.length === expectedPrefix.length && isSingleDigitConfusableMoney(Math.round(parseFloat(cp) * 10), Math.round(parseFloat(expectedPrefix) * 10))) {
        return true;
      }
    }
    return false;
  };

  if (solutions.length === 0 && targetOmset > 0) {
    const confusableSolutions: Array<{cash: number; qr: number; tik: number}> = [];
    for (const c of cashVals) {
      if (c <= 0) continue;
      for (const q of qrVals) {
        if (q <= 0) continue;
        const remTik = targetOmset - c - q;
        const isDroppedLeadDigit = (full: number, partial: number): boolean => {
          if (full <= 0 || partial <= 0) return false;
          const sf = String(Math.round(full));
          const sp = String(Math.round(partial));
          return sf.length === sp.length + 1 && sf.endsWith(sp);
        };
        const isLastDigitRoundedNoise = (exact: number, noisy: number): boolean => {
          return (
            exact > 0 &&
            noisy > 0 &&
            exact % 100 === 0 &&
            noisy % 100 !== 0 &&
            Math.floor(exact / 10) === Math.floor(noisy / 10)
          );
        };
        const tikSupportedByPass =
          tikVals.some(
            (tv) =>
              tv > 0 &&
              (isSingleDigitConfusableMoney(remTik, tv) ||
                isDroppedLeadDigit(remTik, tv) ||
                isLastDigitRoundedNoise(remTik, tv)),
          ) ||
          clippedTikMatches(remTik) ||
          (hasAnyTiktokKeyword &&
            remTik >= 1000 &&
            remTik < targetOmset * 0.6 &&
            ((cashCounts.get(c) ?? 0) >= 2 || settlementVals.includes(c)) &&
            (qrCounts.get(q) ?? 0) >= 2);
        if (
          remTik > 0 &&
          remTik % 100 === 0 &&
          tikSupportedByPass &&
          !confusableSolutions.some((s) => s.cash === c && s.qr === q && s.tik === remTik)
        ) {
          confusableSolutions.push({cash: c, qr: q, tik: remTik});
        }
      }
    }
    // Also recover 1-digit OCR confusable CASH (e.g. "235.006" -> "235.000" from moiré 0<->6)
    if (confusableSolutions.length === 0) {
      for (const q of qrVals) {
        if (q <= 0 || q % 100 !== 0) continue;
        for (const tk of tikVals) {
          if (tk < 0 || tk % 100 !== 0) continue;
          const remCash = targetOmset - q - tk;
          if (
            remCash > 0 &&
            remCash % 100 === 0 &&
            cashVals.some((cv) => cv > 0 && isSingleDigitConfusableMoney(remCash, cv)) &&
            !confusableSolutions.some((s) => s.cash === remCash && s.qr === q && s.tik === tk)
          ) {
            confusableSolutions.push({cash: remCash, qr: q, tik: tk});
          }
        }
      }
    }
    // Recover non-Rp-100 tail-zero OCR smears on one or more channels (e.g. QR 258.001 + TIK 76.572 -> 258.000 + 76.500)
    // strictly when rounding/truncating malformed (% 100 !== 0) tail digits matches targetOmset EXACTLY.
    if (confusableSolutions.length === 0 && targetOmset % 100 === 0) {
      const candHundred = (v: number): number[] => {
        if (v <= 0) return [0];
        if (v % 100 === 0) return [v];
        const fl = Math.floor(v / 100) * 100;
        const rd = Math.round(v / 100) * 100;
        return rd !== fl ? [fl, rd] : [fl];
      };
      for (const c of cashVals) {
        if (c <= 0) continue;
        for (const rc of candHundred(c)) {
          if (rc <= 0 || Math.abs(rc - c) > 100) continue;
          for (const q of qrVals) {
            if (q <= 0) continue;
            for (const rq of candHundred(q)) {
              if (rq <= 0 || Math.abs(rq - q) > 100) continue;
              for (const tk of tikVals) {
                for (const rtk of candHundred(tk)) {
                  if (rtk < 0 || Math.abs(rtk - tk) > 100) continue;
                  if (
                    rc + rq + rtk === targetOmset &&
                    (rc !== c || rq !== q || rtk !== tk) &&
                    !confusableSolutions.some((s) => s.cash === rc && s.qr === rq && s.tik === rtk)
                  ) {
                    confusableSolutions.push({cash: rc, qr: rq, tik: rtk});
                  }
                }
              }
            }
          }
        }
      }
    }
    if (confusableSolutions.length === 1) {
      solutions.push(confusableSolutions[0]);
    } else if (confusableSolutions.length > 1) {
      const bestJumlah = extractSummaryMoney(cleanBest, /\bjumlah\s+uang\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i);
      const anchored = confusableSolutions.filter(
        (s) => settlementVals.includes(s.cash) && (bestJumlah <= 0 || s.cash === bestJumlah),
      );
      if (anchored.length === 1) {
        solutions.push(anchored[0]);
      }
    }
  }

  const selisihZeroRe = /\b(?:sel[i1l]s[i1l]h|selish|salish)\s+(?:u?ang|lang)\b[^\n\d]{0,12}[~<\-]?\s*0(?:\b|$)/i;
  if (solutions.length !== 1) {
    // Even if payment breakdown isn't uniquely solved, repair Total Settlement Cash OCR misread
    // when Selisih Uang is 0, CASH == Jumlah Uang, and >=2 passes agree Settlement Cash === CASH.
    const bestCash = extractSummaryMoney(cleanBest, cashRe);
    const bestSettlement = extractSummaryMoney(cleanBest, /\b(?:total|tota[\])!])\s+settlement\s+cash\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i);
    const bestJumlah = extractSummaryMoney(cleanBest, /\bjumlah\s+uang\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i);
    const selisihZero = allTexts.some((t) => selisihZeroRe.test(t));
    if (selisihZero && bestCash > 0 && bestJumlah === bestCash && bestSettlement > 0 && bestSettlement !== bestCash) {
      let settlementMatchCount = 0;
      for (const t of allTexts) {
        const sv = extractSummaryMoney(t, /\b(?:total|tota[\])!])\s+settlement\s+cash\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i);
        if (sv === bestCash) settlementMatchCount++;
      }
      if (settlementMatchCount >= 2) {
        const fmtBest = String(Math.round(bestCash)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        return cleanBest.replace(
          /(\b(?:total|tota[\])!])\s+settlement\s+cash\s*[:=-]?\s*)\d{1,3}(?:[.,]\d{3})+/i,
          `$1${fmtBest}`,
        );
      }
    }
    return bestText;
  }

  const win = solutions[0];
  const fmt = (n: number): string => {
    const s = String(Math.round(n));
    return s.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  };

  let out = cleanBest;
  // Normalize smeared ITEM SALES when CASH + QR + TIK === targetOmset and discount is explicitly verified
  if (
    discount > 0 &&
    targetOmset > 0 &&
    itemSales > 0 &&
    itemSales !== targetOmset + discount &&
    (targetOmset + discount) % 100 === 0 &&
    (isSingleDigitConfusableMoney(itemSales, targetOmset + discount) ||
      Math.abs(itemSales - (targetOmset + discount)) <= 2000 ||
      itemSales % 100 !== 0)
  ) {
    itemSales = targetOmset + discount;
  }

  const cashLabelRe = /(?<!settlement\s)(?<!total\s)(?<!tota[\])!]\s)(\bcash\s*[:=-]?\s*)\d{1,3}(?:[.,]\d{3})+/i;
  if (cashLabelRe.test(out)) {
    out = out.replace(cashLabelRe, `$1${fmt(win.cash)}`);
  } else if (win.cash > 0 && /\b(?:method|wethod)\s*(?:of\s*)?payment\b/i.test(out)) {
    const garbledCashLineRe = /(\b(?:method|wethod)\s*(?:of\s*)?payment[^\n]*\r?\n)([^\n]*\d{1,3}(?:[.,]\d{3})+[^\n]*)(?=\r?\n[^\n]*(?:qr|gr|or|0r|@r)[\s_./-]*b[\s_./-]*ca\b)/i;
    if (garbledCashLineRe.test(out)) {
      out = out.replace(garbledCashLineRe, `$1CASH ${fmt(win.cash)}`);
    } else if (/(?:qr|gr|or|0r|@r)[\s_./-]*b[\s_./-]*ca\b/i.test(out)) {
      out = out.replace(
        /(\r?\n)([^\n]*(?:qr|gr|or|0r|@r)[\s_./-]*b[\s_./-]*ca\b)/i,
        `$1CASH ${fmt(win.cash)}$1$2`,
      );
    }
  }
  const qrLabelRe = /((?<![A-Za-z0-9])(?:qr|gr|or|0r|@r)[\s_./-]*b[\s_./-]*ca\s*[:=-]?\s*)\d{1,3}(?:[.,]\d{3})+/i;
  if (qrLabelRe.test(out)) {
    out = out.replace(qrLabelRe, `$1${fmt(win.qr)}`);
  } else if (win.qr > 0 && /\bt[i1]k\s*[ti1]?[o0]k\b/i.test(out) && /\bcash\s+\d{1,3}(?:[.,]\d{3})+/i.test(out)) {
    out = out.replace(
      /(\r?\n)([^\n]*\bt[i1]k\s*[ti1]?[o0]k\b)/i,
      `$1QR BCA ${fmt(win.qr)}$1$2`,
    );
  }
  if (discount > 0 && itemSales > 0 && itemSales - discount === targetOmset) {
    if (/[^\n]*\bd[i1][sc]+[o0]u?n[ti]?\s*(?:b[il1]{1,3}|b[i1]u[i1]?|bru|ari)[^\n]*/i.test(out)) {
      out = out.replace(
        /[^\n]*\bd[i1][sc]+[o0]u?n[ti]?\s*(?:b[il1]{1,3}|b[i1]u[i1]?|bru|ari)[^\n]*/i,
        `DISCOUNT BILL (${fmt(discount)})`,
      );
    } else if (itemSalesRe.test(out)) {
      out = out.replace(
        /([^\n]*\b(?:[i1l]?t[e3]?[mnrh]|[i1l]tn)\s*sales[^\n]*)/i,
        `$1\nDISCOUNT BILL (${fmt(discount)})`,
      );
    }
  }
  if (itemSales > 0 && itemSales - discount === targetOmset && itemSalesRe.test(out)) {
    out = out.replace(
      /(\b(?:[i1l]?t[e3]?[mnrh]|[i1l]tn)\s*sales\s*[:=-]?\s*)\d{1,3}(?:[.,]\d{3})+/i,
      `ITEM SALES ${fmt(itemSales)}`,
    );
  } else if (!/\bitem\s*sales\s*[:=-]?\s*\d{1,3}(?:[.,]\d{3})+/i.test(out) && itemSales > 0) {
    if (/\bsummary\s*sales\b/i.test(out)) {
      const underSummaryGarbageRe = /(\bsummary\s*sales[^\n]*\r?\n)([^\n]{0,36}\d{1,3}(?:[.,]\d{3})+[^\n]*)/i;
      const mU = underSummaryGarbageRe.exec(out);
      const uVal = mU ? parseInt(mU[2].replace(/[^\d]/g, ''), 10) || 0 : 0;
      if (mU && uVal === itemSales && !/\b(?:gross|discount|om[sz]et|cash|qr)\b/i.test(mU[2])) {
        out = out.replace(underSummaryGarbageRe, `$1ITEM SALES ${fmt(itemSales)}`);
      } else {
        out = out.replace(/(\bsummary\s*sales[^\n]*)/i, `$1\nITEM SALES ${fmt(itemSales)}`);
      }
    } else {
      out = `ITEM SALES ${fmt(itemSales)}\n${out}`;
    }
  }
  const totalOmsetRe = /(\b(?:total|tota[\])!])\s+(?:om[sz]et|onset|0nset|wset|0mset)\s*[:=-]?\s*)(\d{1,3}(?:[.,]\d{3})+)/i;
  const curTotOm = totalOmsetRe.exec(out);
  if (curTotOm) {
    const curVal = parseInt(curTotOm[2].replace(/[.,]/g, ''), 10) || 0;
    if (
      curVal > 0 &&
      curVal !== targetOmset &&
      ((targetOmset % 100 === 0 && curVal % 100 !== 0 && Math.abs(curVal - targetOmset) <= 100) ||
        (isSingleDigitConfusableMoney(curVal, targetOmset) &&
          allTexts.some((t) => extractSummaryMoney(t, /\b(?:total|tota[\])!])\s+(?:om[sz]et|onset|0nset|wset|0mset)\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i) === targetOmset)))
    ) {
      out = out.replace(totalOmsetRe, `Total Omset ${fmt(targetOmset)}`);
    }
  }
  const grossSalesRe = /(\bg(?:ross|oss)\s*(?:sat\s*cs|sa[lt]\s*c?s|shles|ses|s[a-z]{2,5})\s*[:=-]?\s*)(\d{1,3}(?:[.,]\d{3})+)/i;
  const curGross = grossSalesRe.exec(out);
  if (curGross) {
    const gVal = parseInt(curGross[2].replace(/[.,]/g, ''), 10) || 0;
    if (
      gVal > 0 &&
      gVal !== targetOmset &&
      (isSingleDigitConfusableMoney(gVal, targetOmset) ||
        (targetOmset % 100 === 0 && gVal % 100 !== 0 && Math.abs(gVal - targetOmset) <= 100) ||
        (discount > 0 && gVal !== itemSales && gVal - targetOmset >= targetOmset * 0.5))
    ) {
      out = out.replace(grossSalesRe, `GROSS SALES ${fmt(targetOmset)}`);
    }
  }
  const omsetLineRe = /((?<!total\s)(?<!tota[\])!]\s)\b(?:om[sz]et|onset|0nset|wset|0mset)\s*[:=-]?\s*)(\d{1,3}(?:[.,]\d{3})+)/i;
  const curOmLine = omsetLineRe.exec(out);
  if (curOmLine) {
    const oVal = parseInt(curOmLine[2].replace(/[.,]/g, ''), 10) || 0;
    if (
      oVal > 0 &&
      oVal !== targetOmset &&
      (isSingleDigitConfusableMoney(oVal, targetOmset) ||
        (targetOmset % 100 === 0 && oVal % 100 !== 0 && Math.abs(oVal - targetOmset) <= 100))
    ) {
      out = out.replace(omsetLineRe, `OMSET ${fmt(targetOmset)}`);
    }
  }
  const takeAwayTotRe = /(\btake\s*away\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)\s*(?:\r?\n\s*)+total\s+)(\d{1,3}(?:[.,]\d{3})+)/i;
  const curTakeTot = takeAwayTotRe.exec(out);
  if (curTakeTot) {
    const takeAwayVal = parseInt(curTakeTot[2].replace(/[.,]/g, ''), 10) || 0;
    const curVal = parseInt(curTakeTot[3].replace(/[.,]/g, ''), 10) || 0;
    const hasOtherOrderType = /\b(?:dine\s*in|gofood|grabfood|shopeefood)\s*[:=-]?\s*[1-9]/i.test(out);
    if (
      curVal > 0 &&
      curVal !== targetOmset &&
      isSingleDigitConfusableMoney(curVal, targetOmset) &&
      ((takeAwayVal === targetOmset && !hasOtherOrderType) ||
        allTexts.some((t) => /\btake\s*away\s+\d{1,3}(?:[.,]\d{3})+\s*\n\s*total\s+(\d{1,3}(?:[.,]\d{3})+)/i.exec(t)?.[1]?.replace(/[.,]/g, '') === String(targetOmset)))
    ) {
      out = out.replace(takeAwayTotRe, `$1${fmt(targetOmset)}`);
    }
  }
  if (win.tik > 0) {
    const tiktokAnyLineRe = /^[^\n]*\bt[i1]k\s*[ti1]?[o0]k[^\n]*$/im;
    if (tiktokAnyLineRe.test(out)) {
      out = out.replace(tiktokAnyLineRe, `TIKTOK GO ${fmt(win.tik)}`);
    } else if (qrLabelRe.test(out)) {
      out = out.replace(
        /([^\n]*(?<![A-Za-z0-9])(?:qr|gr|or|0r|@r)[\s_./-]*b[\s_./-]*ca[^\n]*)/i,
        `$1\nTIKTOK GO ${fmt(win.tik)}`,
      );
    } else if (/^[^\n]*\btotal\s+\d{1,3}(?:[.,]\d{3})+/im.test(out)) {
      out = out.replace(
        /([^\n]*\btotal\s+\d{1,3}(?:[.,]\d{3})+[^\n]*)/i,
        `TIKTOK GO ${fmt(win.tik)}\n$1`,
      );
    }
  }
  const paymentTotalRe = /(\bt[i1]k\s*[ti1]?[o0]k\s*(?:g[o0d@(\[]|60|c[o0]|gq)\s*[:=-]?\s*\d{1,3}(?:[.,]\d{3})+[^\n]*\r?\n\s*(?:total|tota[\])!])\s*[:=-]?\s*)(\d{1,3}(?:[.,]\d{3})+)/i;
  const curPayTot = paymentTotalRe.exec(out);
  if (curPayTot) {
    const curVal = parseInt(curPayTot[2].replace(/[.,]/g, ''), 10) || 0;
    const sCur = String(curVal);
    const sTar = String(Math.round(targetOmset));
    let singleDiff = false;
    if (sCur.length === sTar.length) {
      let diffs = 0;
      for (let k = 0; k < sCur.length; k++) {
        if (sCur[k] !== sTar[k]) diffs++;
      }
      singleDiff = diffs === 1;
    }
    if (
      curVal > 0 &&
      curVal !== targetOmset &&
      (isSingleDigitConfusableMoney(curVal, targetOmset) ||
        singleDiff ||
        (targetOmset % 100 === 0 && curVal % 100 !== 0 && Math.abs(curVal - targetOmset) <= 100))
    ) {
      out = out.replace(paymentTotalRe, `$1${fmt(targetOmset)}`);
    }
  }
  const takeAwayLineRe = /(\btake\s*away\b[^\n\d]{0,12})(\d{1,3}(?:[.,]\d{3})+)/i;
  const curTakeLine = takeAwayLineRe.exec(out);
  if (curTakeLine) {
    const curVal = parseInt(curTakeLine[2].replace(/[.,]/g, ''), 10) || 0;
    const altTakeMatch = allTexts.some(
      (t) => extractSummaryMoney(t, /\btake\s*away\b[^\n\d]{0,12}(\d{1,3}(?:[.,]\d{3})+)/i) === targetOmset,
    );
    if (curVal > 0 && curVal !== targetOmset && altTakeMatch) {
      out = out.replace(takeAwayLineRe, `$1${fmt(targetOmset)}`);
    }
  }
  const jumlahUangVals = collectSet(/\bjumlah\s+uang\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i, false);
  const hasCashMovement = /\bcash\s*(?:in|out)\s*[:=-]?\s*[1-9]/i.test(out);
  const selisihZero = allTexts.some((t) => selisihZeroRe.test(t));
  if (jumlahUangVals.includes(win.cash)) {
    out = out.replace(
      /(\bjumlah\s+uang\s*[:=-]?\s*)\d{1,3}(?:[.,]\d{3})+/i,
      `$1${fmt(win.cash)}`,
    );
  }
  const selisihZeroStrict =
    selisihZero ||
    /\bsel[i1l]s[i1l]h\s+(?:u?ang|lang)\b[^\n\d]{0,12}[+~<\-]?\s*0{1,3}(?:\b|$)/i.test(out);
  // Only repair Total Settlement Cash OCR misread when receipt itself printed Selisih Uang 0
  // and CASH + QR + TikTok === OMSET without Cash In/Out (never masks real shortages).
  if (
    !hasCashMovement &&
    selisihZeroStrict &&
    (jumlahUangVals.includes(win.cash) || jumlahUangVals.length === 0 || settlementVals.length > 0)
  ) {
    out = out.replace(
      /(\b(?:total|tota[\])!])\s+settlement\s+cash\s*[:=-]?\s*)\d{1,3}(?:[.,]\d{3})+/i,
      `Total Settlement Cash ${fmt(win.cash)}`,
    );
  }
  // Repair clearly garbled clipped tail on Total Settlement Cash (e.g. "x8 000" when verified CASH is 258.000)
  if (!hasCashMovement && win.cash > 0) {
    out = out.replace(
      /(\b(?:total|tota[\])!])\s+settlement\s+cash\s*[:=-]?\s*)([A-Za-z]{1,2}\d{1,2})\s+(000|500)\b/i,
      (full, prefix: string, leadFrag: string, tail: string) => {
        const digits = leadFrag.replace(/\D/g, '');
        if (!digits) return full;
        const winStr = String(Math.round(win.cash));
        const suffix = digits + tail;
        return winStr.length > suffix.length && winStr.endsWith(suffix)
          ? `${prefix}${fmt(win.cash)}`
          : full;
      },
    );
    // Also repair malformed non-Rp-100 tail-zero smear on Total Settlement Cash (e.g. "258,004" -> "258.000")
    if (win.cash % 100 === 0) {
      out = out.replace(
        /(\b(?:total|tota[\])!])\s+settlement\s+cash\s*[:=-]?\s*)(\d{1,3}(?:[.,]\d{3})+)/i,
        (full, prefix: string, rawNum: string) => {
          const sv = parseInt(rawNum.replace(/[.,]/g, ''), 10) || 0;
          return sv > 0 && sv % 100 !== 0 && Math.floor(sv / 100) * 100 === win.cash
            ? `${prefix}${fmt(win.cash)}`
            : full;
        },
      );
    }
  }
  if (itemSales > targetOmset) {
    const impliedDisc = itemSales - targetOmset;
    if (
      impliedDisc > 0 &&
      (discount === 0 ||
        Math.abs(discount - impliedDisc) <= 3000 ||
        (discount % 500 !== 0 && impliedDisc % 500 === 0))
    ) {
      out = out.replace(
        /(\bd[i1][sc]+[o0]u?n[ti]?\s*(?:b[il1]{1,3}|b[i1]u[i1]?|bru|ari)\s*[:=-]?\s*)\([^)]+\)/i,
        `DISCOUNT BILL (${fmt(impliedDisc)})`,
      );
    }
  }
  out = pickConsensusTotalQtyFromPasses(out, allTexts);
  return out;
}

export interface OrientedReceiptStripsResult {
  orientation: 'vertical' | 'horizontal';
  rotationDeg: 0 | 90 | 270;
  /** Kotak potong tiap struk pada sistem koordinat setelah rotasi upright (`rotW` x `rotH`). */
  boxes: StripBox[];
  rotW: number;
  rotH: number;
  orientedIsPaper: Uint8Array;
  orientedGray: Uint8Array;
  orientedNeutralFloor?: Uint8Array;
}

function measureStripLeftRightInkBalance(
  gray: Uint8Array,
  isPaper: Uint8Array,
  fullW: number,
  boxes: StripBox[],
): {leftInk: number; rightInk: number} {
  let leftInk = 0;
  let rightInk = 0;
  for (const box of boxes) {
    const {w, h, bin} = binarizePaperStrip(gray, isPaper, fullW, box);
    if (w < 20 || h < 20) continue;
    const y0 = Math.floor(h * 0.08);
    const y1 = Math.floor(h * 0.92);
    const lx0 = Math.floor(w * 0.08);
    const lx1 = Math.floor(w * 0.45);
    const rx0 = Math.floor(w * 0.55);
    const rx1 = Math.floor(w * 0.92);
    for (let y = y0; y < y1; y++) {
      const ro = y * w;
      for (let x = lx0; x < lx1; x++) {
        if (bin[ro + x] === 0) leftInk++;
      }
      for (let x = rx0; x < rx1; x++) {
        if (bin[ro + x] === 0) rightInk++;
      }
    }
  }
  return {leftInk, rightInk};
}

/**
 * Mendeteksi tata letak multi-struk baik berdiri (kolom kiri->kanan) maupun miring 90°
 * (baris horizontal bertumpuk atas->bawah), lalu menentukan rotasi 0° / +90° / +270°
 * agar teks label berada di sisi kiri (tegak) sebelum dipotong & dibaca OCR.
 */
export function detectOrientedReceiptStrips(
  isPaper: Uint8Array,
  gray: Uint8Array,
  w: number,
  h: number,
  paperRatio: number,
  neutralFloor?: Uint8Array,
): OrientedReceiptStripsResult {
  const vBoxes = detectReceiptStripBoxes(isPaper, w, h);
  if (shouldAutoSplitMultiReceiptStrips(vBoxes, w, paperRatio)) {
    return {
      orientation: 'vertical',
      rotationDeg: 0,
      boxes: vBoxes,
      rotW: w,
      rotH: h,
      orientedIsPaper: isPaper,
      orientedGray: gray,
      orientedNeutralFloor: neutralFloor,
    };
  }

  // Cek apakah struk disusun horizontal (foto miring 90°): rotasi 90° CW menguji pemisahan kolom
  const rotW = h;
  const rotH = w;
  const rotPaper90 = rotateMask90CW(isPaper, w, h);
  const hBoxes90 = detectReceiptStripBoxes(rotPaper90, rotW, rotH);

  const allRotatedStripsAreTall = hBoxes90.every(
    (b) => b.y1 - b.y0 + 1 >= (b.x1 - b.x0 + 1) * 1.35,
  );
  const avgRotWidthFrac =
    hBoxes90.length > 0
      ? hBoxes90.reduce((sum, b) => sum + (b.x1 - b.x0) / rotW, 0) / hBoxes90.length
      : 1;
  // Dua panel lebar bertumpuk di foto landscape (mis. modal tablet terbelah header/footer)
  // bukan dua struk termal sempit yang diletakkan miring menyamping.
  const looksLikeSplitLandscapeScreen =
    w > h * 1.05 && hBoxes90.length === 2 && avgRotWidthFrac >= 0.36;
  if (
    allRotatedStripsAreTall &&
    !looksLikeSplitLandscapeScreen &&
    shouldAutoSplitMultiReceiptStrips(hBoxes90, rotW, paperRatio)
  ) {
    const rotGray90 = rotateMask90CW(gray, w, h);
    const {leftInk, rightInk} = measureStripLeftRightInkBalance(rotGray90, rotPaper90, rotW, hBoxes90);
    if (leftInk >= rightInk) {
      return {
        orientation: 'horizontal',
        rotationDeg: 90,
        boxes: hBoxes90,
        rotW,
        rotH,
        orientedIsPaper: rotPaper90,
        orientedGray: rotGray90,
        orientedNeutralFloor: neutralFloor ? rotateMask90CW(neutralFloor, w, h) : undefined,
      };
    }

    const boxes270 = remapBoxesFor270CW(hBoxes90, rotW, rotH);

    return {
      orientation: 'horizontal',
      rotationDeg: 270,
      boxes: boxes270,
      rotW,
      rotH,
      orientedIsPaper: rotateMask270CW(isPaper, w, h),
      orientedGray: rotateMask270CW(gray, w, h),
      orientedNeutralFloor: neutralFloor ? rotateMask270CW(neutralFloor, w, h) : undefined,
    };
  }

  return {
    orientation: 'vertical',
    rotationDeg: 0,
    boxes: vBoxes,
    rotW: w,
    rotH: h,
    orientedIsPaper: isPaper,
    orientedGray: gray,
    orientedNeutralFloor: neutralFloor,
  };
}

/**
 * Pipeline OCR Offline resolusi tinggi untuk foto struk 1–3 lembar pada latar meja
 * gelap/berwarna (seperti merah gelap): isolasi kertas netral, threshold adaptif lembut
 * khusus piksel kertas, deskew otomatis per lembar, lalu pembacaan Tesseract lokal.
 */
export async function runHighResOfflineReceiptOcr(
  file: File,
): Promise<OfflineReceiptOcrOutput> {
  // Mulai inisialisasi/pengambilan worker paralel sejak awal agar tumpang-tindih dengan decode & segmentasi
  const workerPromise = acquireReusableTesseractWorker('eng+ind+msa+sun+jav', {
    disableEnglishDict: true,
  });
  // Cegah unhandled rejection jika loadDrawableSafe melempar error sebelum await workerPromise
  workerPromise.catch(() => undefined);

  let loaded: Awaited<ReturnType<typeof loadDrawableSafe>>;
  let targetW = 1;
  let targetH = 1;
  let maxDim = 2200;
  let rgba: Uint8ClampedArray;
  try {
    loaded = await loadDrawableSafe(file);
    const {width: rawW, height: rawH} = getDrawableSize(loaded.drawable);
    const srcW = Math.max(1, rawW);
    const srcH = Math.max(1, rawH);

    const budget = getOfflineReceiptCanvasBudget();
    maxDim = budget.maxDim;
    const fitted = fitDimensionsToBudget(srcW, srcH, budget);
    targetW = fitted.width;
    targetH = fitted.height;

    const baseCanvas = document.createElement('canvas');
    baseCanvas.width = targetW;
    baseCanvas.height = targetH;
    const baseCtx = baseCanvas.getContext('2d');
    if (!baseCtx) {
      loaded.cleanup();
      releaseCanvasMemory(baseCanvas);
      throw new Error('Browser tidak mendukung pemrosesan kanvas untuk OCR offline.');
    }
    baseCtx.fillStyle = '#FFFFFF';
    baseCtx.fillRect(0, 0, targetW, targetH);
    baseCtx.drawImage(loaded.drawable, 0, 0, targetW, targetH);

    try {
      rgba = baseCtx.getImageData(0, 0, targetW, targetH).data;
    } finally {
      loaded.cleanup();
      releaseCanvasMemory(baseCanvas);
    }
  } catch (prepErr) {
    void workerPromise.then(
      ({worker: w, isCached: ic}) => releaseReusableTesseractWorker(w, ic, false),
      () => undefined,
    );
    throw prepErr;
  }

  const {isPaper, gray, paperRatio, neutralFloor} = classifyReceiptPaperMask(rgba, targetW, targetH);
  const oriented =
    paperRatio > 0.85
      ? {
          boxes: [{x0: 0, y0: 0, x1: targetW - 1, y1: targetH - 1, paperFraction: 1}],
          rotW: targetW,
          rotH: targetH,
          orientedIsPaper: isPaper,
          orientedGray: gray,
          orientedNeutralFloor: neutralFloor,
        }
      : detectOrientedReceiptStrips(isPaper, gray, targetW, targetH, paperRatio, neutralFloor);
  const stripGridW = oriented.rotW;
  const stripGridH = oriented.rotH;
  const stripPaper = oriented.orientedIsPaper;
  const stripGray = oriented.orientedGray;
  const stripNeutralFloor = oriented.orientedNeutralFloor;
  // Gunakan segmentasi komponen 2D agar struk miring/diagonal terpisah bersih tanpa zebra hitam
  let deskMarginTrimmed = false;
  let components =
    paperRatio > 0.85
      ? oriented.boxes.map((box) => ({
          box,
          ownerMask: undefined as Uint8Array | undefined,
          paper: stripPaper,
        }))
      : detectReceiptStripComponents(stripPaper, stripGridW, stripGridH).map((c) => {
          const ref = refineDistortedStripComponent(c, stripPaper, stripNeutralFloor, stripGridW, 1);
          return {
            box: ref.comp.box,
            ownerMask: ref.comp.ownerMask as Uint8Array | undefined,
            paper: ref.paper,
          };
        });

  if (
    components.length >= 2 &&
    shouldMergeSingleScreenComponents(
      components.map((c) => c.box),
      stripGridW,
      stripGridH,
    )
  ) {
    let minX0 = stripGridW;
    let minY0 = stripGridH;
    let maxX1 = 0;
    let maxY1 = 0;
    for (const c of components) {
      if (c.box.x0 < minX0) minX0 = c.box.x0;
      if (c.box.y0 < minY0) minY0 = c.box.y0;
      if (c.box.x1 > maxX1) maxX1 = c.box.x1;
      if (c.box.y1 > maxY1) maxY1 = c.box.y1;
    }
    components = [
      {
        box: {x0: minX0, y0: minY0, x1: maxX1, y1: maxY1, paperFraction: 1},
        ownerMask: undefined,
        paper: stripPaper,
      },
    ];
  }

  // Isolasi 1 struk termal vertikal di atas meja abu-abu/krem terang (mis. foto vignette)
  // agar batas crop kanvas & klasifikasi struk vs tablet tepat dan tidak ikut membawa meja.
  if (
    components.length === 1 &&
    stripGridW === targetW &&
    stripGridH === targetH
  ) {
    const refinedDesk = refineLightDeskSingleReceiptBounds(
      rgba,
      stripGray,
      stripGridW,
      stripGridH,
      components[0].box,
    );
    if (refinedDesk.trimmed) {
      deskMarginTrimmed = true;
      components = [
        {
          box: refinedDesk.box,
          ownerMask: undefined,
          paper: stripPaper,
        },
      ];
    }
  }

  const {worker, isCached: isCachedWorker} = await workerPromise;
  let workerHadError = false;

  const stripPreviews: string[] = [];
  const skewAngles: number[] = [];
  const buildSourceMeta = (
    textForClassify: string,
    avgConf: number,
    skewDeg: number,
    overrideBoxes?: readonly StripBox[],
  ): Pick<
    OfflineReceiptOcrOutput,
    'sourceType' | 'isTabletModal' | 'detectedSectionLabels' | 'previewDetail'
  > => {
    const activeBoxes = overrideBoxes ?? components.map((c) => c.box);
    const resolved = resolveReceiptSourceMapping({
      boxes: activeBoxes,
      detWidth: stripGridW,
      detHeight: stripGridH,
      paperRatio,
      rawText: textForClassify,
    });
    const unionBox = activeBoxes.reduce<StripBox>(
      (acc, b) => ({
        x0: Math.min(acc.x0, b.x0),
        y0: Math.min(acc.y0, b.y0),
        x1: Math.max(acc.x1, b.x1),
        y1: Math.max(acc.y1, b.y1),
        paperFraction: Math.max(acc.paperFraction, b.paperFraction),
      }),
      activeBoxes[0] ?? {x0: 0, y0: 0, x1: stripGridW - 1, y1: stripGridH - 1, paperFraction: 1},
    );
    const boxW = Math.max(1, unionBox.x1 - unionBox.x0 + 1);
    const boxH = Math.max(1, unionBox.y1 - unionBox.y0 + 1);
    const boxAspectRatio = Math.round((boxH / boxW) * 100) / 100;
    const detectedCategories = extractReceiptPreviewCategories(textForClassify);
    const receiptNo = extractReceiptReportNo(textForClassify);
    const lineCount = textForClassify
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0).length;
    const isPrintedThermal = isPrintedThermalReceiptText(textForClassify);
    const classificationReason = describeReceiptSourceReason({
      sourceType: resolved.sourceType,
      stripCount: resolved.stripCount,
      boxAspectRatio,
      matchedSignals: resolved.tabletDetection?.matchedSignals,
      deskMarginTrimmed,
      isPrintedThermal,
    });
    return {
      sourceType: resolved.sourceType,
      isTabletModal: resolved.isTabletModal,
      detectedSectionLabels: resolved.roleLabels,
      previewDetail: {
        sourceType: resolved.sourceType,
        isTabletModal: resolved.isTabletModal,
        classificationReason,
        paperRatioPct: Math.round(
          Math.max(0, Math.min(1, paperRatio)) * 100,
        ),
        boxAspectRatio,
        skewAngleDeg: Math.round(skewDeg * 10) / 10,
        averageConfidence: Math.round(Math.max(0, Math.min(100, avgConf))),
        detectedCategories,
        detectedSections: resolved.roleLabels,
        cropBoundsNorm: {
          x: Math.max(0, Math.min(1, unionBox.x0 / Math.max(1, stripGridW))),
          y: Math.max(0, Math.min(1, unionBox.y0 / Math.max(1, stripGridH))),
          width: Math.max(0.05, Math.min(1, boxW / Math.max(1, stripGridW))),
          height: Math.max(0.05, Math.min(1, boxH / Math.max(1, stripGridH))),
        },
        lineCount,
        deskMarginTrimmed,
        receiptNo,
      },
    };
  };
  interface CachedStripPass1 {
    sw: number;
    sh: number;
    bin: Uint8Array;
    flatGray: Uint8Array;
    straightened: {w: number; h: number; data: Uint8Array; bin?: Uint8Array};
  }
  const pass1Cache = new Map<number, CachedStripPass1>();

  const stripResults: Array<{
    text: string;
    tsv: string;
    conf: number;
    section: 'items' | 'modifier' | 'summary';
    boxIndex: number;
    angle: number;
    upscaleFactor: number;
    altTexts?: string[];
  }> = [];

  let cleanSingleCandidate: {text: string; conf: number; preview: string; angle: number} | null = null;

  const setPsm = async (next: OcrPsmMode): Promise<void> => {
    await setWorkerParametersCached(worker, {tessedit_pageseg_mode: next});
  };

  try {
    await setWorkerParametersCached(worker, {
      tessedit_pageseg_mode: OCR_PSM.SINGLE_BLOCK,
      preserve_interword_spaces: '1',
      user_defined_dpi: '300',
    });

    if (components.length === 1) {
      const cleanPrepNoPad = prepareCleanSingleFrameGray(
        stripGray,
        stripGridW,
        stripGridH,
        components[0].box,
        {whiteBorderPad: 0},
      );
      if (!cleanPrepNoPad.invertedDarkMode) {
        whitenDarkOuterBezelEdges(
          cleanPrepNoPad.w,
          cleanPrepNoPad.h,
          cleanPrepNoPad.data,
          140,
        );
      }
      const cleanPadPx = 16;
      const cleanPrep = (() => {
        const nw = cleanPrepNoPad.w + cleanPadPx * 2;
        const nh = cleanPrepNoPad.h + cleanPadPx * 2;
        const padded = new Uint8Array(nw * nh);
        padded.fill(255);
        for (let y = 0; y < cleanPrepNoPad.h; y++) {
          const srcOff = y * cleanPrepNoPad.w;
          const dstOff = (y + cleanPadPx) * nw + cleanPadPx;
          padded.set(cleanPrepNoPad.data.subarray(srcOff, srcOff + cleanPrepNoPad.w), dstOff);
        }
        return {...cleanPrepNoPad, w: nw, h: nh, data: padded};
      })();
      if (cleanPrep.invertedDarkMode) {
        for (let p = 0; p < stripGray.length; p++) {
          stripGray[p] = 255 - stripGray[p];
        }
        stripPaper.fill(1);
        components[0].paper.fill(1);
      }
      const isLowRamSingle = maxDim <= LOW_RAM_HIGHRES_DIM;
      const cleanScale = computeCleanSingleFrameScale(cleanPrep.w, cleanPrep.h, isLowRamSingle);
      const cleanScaled =
        cleanScale > 1.01
          ? upscaleGrayBilinear(cleanPrep.w, cleanPrep.h, cleanPrep.data, cleanScale)
          : cleanScale < 0.99
            ? downscaleGrayBilinear(cleanPrep.w, cleanPrep.h, cleanPrep.data, cleanScale)
            : {w: cleanPrep.w, h: cleanPrep.h, data: cleanPrep.data};

      const cleanPreview = makePreviewDataUrlFromGray(cleanScaled.w, cleanScaled.h, cleanScaled.data);
      let cleanPgmCache: TesseractImageInput | null = null;
      const getCleanPgm = () => {
        if (!cleanPgmCache) {
          cleanPgmCache = encodeGrayAsPgmBytes(cleanScaled.w, cleanScaled.h, cleanScaled.data);
        }
        return cleanPgmCache;
      };

      let bestRawClean = '';
      let bestCleanText = '';
      let bestCleanConf = 0;
      let bestCleanAngle = 0;
      const cleanCandidates: string[] = [];

      const boxWQuick = Math.max(1, components[0].box.x1 - components[0].box.x0 + 1);
      const boxHQuick = Math.max(1, components[0].box.y1 - components[0].box.y0 + 1);
      const preferRedFlatFirst =
        !cleanPrepNoPad.invertedDarkMode &&
        stripGridW === targetW &&
        stripGridH === targetH &&
        paperRatio >= 0.28 &&
        boxHQuick / boxWQuick <= 1.25;

      const runCleanGrayPass = async (): Promise<void> => {
        const cleanRec = await worker.recognize(getCleanPgm(), {}, {text: true});
        const rawC = (cleanRec?.data?.text ?? '').trim();
        const cText = fixThermalFragmentText(fixTabletAndModifierTypos(rawC));
        const cConf =
          typeof cleanRec?.data?.confidence === 'number' ? cleanRec.data.confidence : 0;
        if (cText) cleanCandidates.push(cText);
        if (
          rawC &&
          (!bestRawClean ||
            shouldPreferSingleFrameCandidate(rawC, cConf, bestRawClean, bestCleanConf) ||
            (cConf > bestCleanConf + 4 &&
              !shouldPreferSingleFrameCandidate(bestRawClean, bestCleanConf, rawC, cConf)))
        ) {
          bestRawClean = rawC;
          bestCleanText = cText;
          bestCleanConf = cConf;
          bestCleanAngle = 0;
        }
      };

      let cachedRedFull: Uint8Array | null = null;
      let cachedFullMask: Uint8Array | null = null;
      const getRedFull = (): Uint8Array => {
        if (!cachedRedFull) {
          const rf = new Uint8Array(targetW * targetH);
          for (let p = 0; p < rf.length; p++) {
            rf[p] = rgba[p * 4];
          }
          cachedRedFull = rf;
        }
        return cachedRedFull;
      };
      const getFullMask = (): Uint8Array => {
        if (!cachedFullMask) {
          const fm = new Uint8Array(targetW * targetH);
          fm.fill(1);
          cachedFullMask = fm;
        }
        return cachedFullMask;
      };

      const runRedFlatPolishCandidate = async (allowPsm3Boost = false): Promise<boolean> => {
        if (cleanPrepNoPad.invertedDarkMode || stripGridW !== targetW || stripGridH !== targetH) {
          return false;
        }
        const redFull = getRedFull();
        const fullMask = getFullMask();
        const rFlat = binarizePaperStrip(redFull, fullMask, targetW, components[0].box, {
          loRatio: 0.42,
          hiRatio: 0.90,
          radius: 22,
        });
        whitenDarkOuterBezelEdges(rFlat.w, rFlat.h, rFlat.flatGray, 160);
        const rSkew = findStripSkewAngle(rFlat.w, rFlat.h, rFlat.bin, 8, 0.25);
        const rRot =
          Math.abs(rSkew) >= 0.4 && Math.abs(rSkew) <= 8.5
            ? rotateAndCropGrayBilinear(rFlat.w, rFlat.h, rFlat.flatGray, rSkew, 20, undefined, false)
            : {w: rFlat.w, h: rFlat.h, data: rFlat.flatGray};
        const rMargin = whitenThinOuterMargin(rRot.w, rRot.h, rRot.data, 0.012, 0.012);
        const rPolished = applyGentleStrokePolish(rRot.w, rRot.h, rMargin, {
          smoothBlend: 0.55,
          gamma: 1.6,
        });
        const rNoDash = suppressHorizontalDashDividers(rRot.w, rRot.h, rPolished, {
          inkThresh: 215,
          minClusterDashes: 4,
          minClusterSpanRatio: 0.1,
        }).data;
        const rScale = computeCleanSingleFrameScale(rRot.w, rRot.h, isLowRamSingle);
        const rScaled =
          rScale > 1.01
            ? upscaleGrayBilinear(rRot.w, rRot.h, rNoDash, rScale)
            : rScale < 0.99
              ? downscaleGrayBilinear(rRot.w, rRot.h, rNoDash, rScale)
              : {w: rRot.w, h: rRot.h, data: rNoDash};
        const rPgm = encodeGrayAsPgmBytes(rScaled.w, rScaled.h, rScaled.data);
        let improved = false;
        const rRec = await worker.recognize(rPgm, {}, {text: true});
        const rawR = (rRec?.data?.text ?? '').trim();
        const rText = fixThermalFragmentText(fixTabletAndModifierTypos(rawR));
        const rConf = typeof rRec?.data?.confidence === 'number' ? rRec.data.confidence : 0;
        if (rText) cleanCandidates.push(rText);
        if (
          rawR &&
          (!bestRawClean ||
            shouldPreferSingleFrameCandidate(rawR, rConf, bestRawClean, bestCleanConf) ||
            (rConf > bestCleanConf + 4 &&
              !shouldPreferSingleFrameCandidate(bestRawClean, bestCleanConf, rawR, rConf)))
        ) {
          bestRawClean = rawR;
          bestCleanText = rText;
          bestCleanConf = rConf;
          bestCleanAngle = Math.abs(rSkew) >= 0.4 && Math.abs(rSkew) <= 8.5 ? rSkew : bestCleanAngle;
          improved = true;
        }
        if (
          allowPsm3Boost &&
          bestCleanConf >= 80 &&
          bestCleanConf < 90 &&
          !/\b(?:modifier|bumbu|topping|level\s*pedas|summary\s*sales|method\s*of\s*payment|item\s*sales)\b/i.test(
            bestRawClean,
          )
        ) {
          await setPsm(OCR_PSM.AUTO);
          try {
            const rRecAuto = await worker.recognize(rPgm, {}, {text: true});
            const rawA = (rRecAuto?.data?.text ?? '').trim();
            const aText = fixThermalFragmentText(fixTabletAndModifierTypos(rawA));
            const aConf =
              typeof rRecAuto?.data?.confidence === 'number' ? rRecAuto.data.confidence : 0;
            if (aText) cleanCandidates.push(aText);
            if (
              rawA &&
              aConf > bestCleanConf &&
              !shouldPreferSingleFrameCandidate(bestRawClean, bestCleanConf, rawA, aConf)
            ) {
              bestRawClean = rawA;
              bestCleanText = aText;
              bestCleanConf = aConf;
              bestCleanAngle =
                Math.abs(rSkew) >= 0.4 && Math.abs(rSkew) <= 8.5 ? rSkew : bestCleanAngle;
              improved = true;
            }
          } finally {
            await setPsm(OCR_PSM.SINGLE_BLOCK);
          }
        }
        return improved;
      };

      let triedRedFlatPolish = false;
      if (preferRedFlatFirst) {
        triedRedFlatPolish = true;
        await runRedFlatPolishCandidate(true);
        if (
          (isSummaryOcrBalanced(bestCleanText) || bestCleanConf >= 75) &&
          shouldSkipBinarizationFallback(bestRawClean, bestCleanConf)
        ) {
          return {
            rawText: bestCleanText,
            engine: 'offline',
            detectedStripCount: 1,
            stripPreviews: [cleanPreview],
            ...buildSourceMeta(bestCleanText, bestCleanConf, bestCleanAngle),
            skewAngles: [bestCleanAngle],
            averageConfidence: Math.round(bestCleanConf),
          };
        }
      }

      await runCleanGrayPass();

      const quickRupiahCount = (bestRawClean.match(/\b\d{1,3}[.,]\d{3}\b/g) ?? []).length;
      const looksLikeTallThermal =
        boxHQuick / boxWQuick >= 1.9 &&
        paperRatio < 0.72 &&
        quickRupiahCount < 2 &&
        !/\b(?:cimol|bojot|mozza|pratinjau|settlement|summary|modifier|report\s*no)\b/i.test(
          bestRawClean,
        );

      if (shouldSkipBinarizationFallback(bestRawClean, bestCleanConf)) {
        if (!triedRedFlatPolish && bestCleanConf < 80 && !looksLikeTallThermal) {
          triedRedFlatPolish = true;
          await runRedFlatPolishCandidate(true);
        }
        return {
          rawText: bestCleanText,
          engine: 'offline',
          detectedStripCount: 1,
          stripPreviews: [cleanPreview],
          ...buildSourceMeta(bestCleanText, bestCleanConf, bestCleanAngle),
          skewAngles: [bestCleanAngle],
          averageConfidence: Math.round(bestCleanConf),
        };
      }

      if (!triedRedFlatPolish && !looksLikeTallThermal && bestCleanConf < 80) {
        triedRedFlatPolish = true;
        await runRedFlatPolishCandidate(true);
        if (
          (isSummaryOcrBalanced(bestCleanText) || bestCleanConf >= 78) &&
          shouldSkipBinarizationFallback(bestRawClean, bestCleanConf)
        ) {
          return {
            rawText: bestCleanText,
            engine: 'offline',
            detectedStripCount: 1,
            stripPreviews: [cleanPreview],
            ...buildSourceMeta(bestCleanText, bestCleanConf, bestCleanAngle),
            skewAngles: [bestCleanAngle],
            averageConfidence: Math.round(bestCleanConf),
          };
        }
      }

      if (!looksLikeTallThermal) {
        const cleanSkewAngle = estimateCleanFrameSkewAngle(
          cleanScaled.w,
          cleanScaled.h,
          cleanScaled.data,
        );
        if (Math.abs(cleanSkewAngle) >= 1.0 && Math.abs(cleanSkewAngle) <= 8.5) {
          const deskewed = rotateAndCropGrayBilinear(
            cleanScaled.w,
            cleanScaled.h,
            cleanScaled.data,
            cleanSkewAngle,
            20,
            undefined,
            false,
          );
          const deskewRec = await worker.recognize(
            encodeGrayAsPgmBytes(deskewed.w, deskewed.h, deskewed.data),
            {},
            {text: true},
          );
          const rawDeskew = (deskewRec?.data?.text ?? '').trim();
          const deskewText = fixThermalFragmentText(fixTabletAndModifierTypos(rawDeskew));
          const deskewConf =
            typeof deskewRec?.data?.confidence === 'number' ? deskewRec.data.confidence : 0;
          if (deskewText) cleanCandidates.push(deskewText);
          if (
            rawDeskew &&
            shouldPreferSingleFrameCandidate(rawDeskew, deskewConf, bestRawClean, bestCleanConf)
          ) {
            bestRawClean = rawDeskew;
            bestCleanText = deskewText;
            bestCleanConf = deskewConf;
            bestCleanAngle = cleanSkewAngle;
            if (shouldSkipBinarizationFallback(bestRawClean, bestCleanConf)) {
              return {
                rawText: bestCleanText,
                engine: 'offline',
                detectedStripCount: 1,
                stripPreviews: [cleanPreview],
                ...buildSourceMeta(bestCleanText, bestCleanConf, bestCleanAngle),
                skewAngles: [bestCleanAngle],
                averageConfidence: Math.round(bestCleanConf),
              };
            }
          }
        }

        await setPsm(OCR_PSM.AUTO);
        try {
          const autoRec = await worker.recognize(getCleanPgm(), {}, {text: true});
          const rawAuto = (autoRec?.data?.text ?? '').trim();
          const autoText = fixThermalFragmentText(fixTabletAndModifierTypos(rawAuto));
          const autoConf =
            typeof autoRec?.data?.confidence === 'number' ? autoRec.data.confidence : 0;
          if (autoText) cleanCandidates.push(autoText);
          if (
            rawAuto &&
            shouldPreferSingleFrameCandidate(rawAuto, autoConf, bestRawClean, bestCleanConf)
          ) {
            bestRawClean = rawAuto;
            bestCleanText = autoText;
            bestCleanConf = autoConf;
          }
        } finally {
          await setPsm(OCR_PSM.SINGLE_BLOCK);
        }

        if (
          !cleanPrepNoPad.invertedDarkMode &&
          stripGridW === targetW &&
          stripGridH === targetH &&
          !shouldSkipBinarizationFallback(bestRawClean, bestCleanConf)
        ) {
          const redFull = getRedFull();
          const redWidths = [1350, 1550];
          for (let rwIdx = 0; rwIdx < redWidths.length; rwIdx++) {
            const redTargetW = redWidths[rwIdx];
            const redScaleRaw = targetW > 0 ? redTargetW / targetW : 1.0;
            const redScale = Math.min(redScaleRaw, 1900 / Math.max(1, targetW, targetH));
            const redScaled =
              redScale > 1.01
                ? upscaleGrayBilinear(targetW, targetH, redFull, redScale)
                : redScale < 0.99
                  ? downscaleGrayBilinear(targetW, targetH, redFull, redScale)
                  : {w: targetW, h: targetH, data: redFull};
            const redRec = await worker.recognize(
              encodeGrayAsPgmBytes(redScaled.w, redScaled.h, redScaled.data),
              {},
              {text: true},
            );
            const rawRed = (redRec?.data?.text ?? '').trim();
            const redText = fixThermalFragmentText(fixTabletAndModifierTypos(rawRed));
            const redConf =
              typeof redRec?.data?.confidence === 'number' ? redRec.data.confidence : 0;
            if (redText) cleanCandidates.push(redText);
            if (
              rawRed &&
              shouldPreferSingleFrameCandidate(rawRed, redConf, bestRawClean, bestCleanConf)
            ) {
              bestRawClean = rawRed;
              bestCleanText = redText;
              bestCleanConf = redConf;
            }
            const needHighRed =
              !shouldSkipBinarizationFallback(bestRawClean, bestCleanConf) &&
              /\b(?:item\s*sales|gross\s*sales|omset|method\s*of\s*payment)\b/i.test(bestCleanText) &&
              !isSummaryOcrBalanced(bestCleanText);
            if (!needHighRed) break;
          }
        }

        if (
          /\b(?:item\s*sales|gross\s*sales|omset|method\s*of\s*payment)\b/i.test(bestCleanText) &&
          !isSummaryOcrBalanced(bestCleanText)
        ) {
          const synthBases = [
            bestCleanText,
            ...cleanCandidates.filter((t) => t && t !== bestCleanText),
          ];
          for (const baseCand of synthBases) {
            const synthClean = synthesizeBalancedSummaryFromPasses(baseCand, cleanCandidates);
            if (isSummaryOcrBalanced(synthClean)) {
              bestCleanText = synthClean;
              bestRawClean = synthClean;
              break;
            }
          }
        }
      }

      if (
        !triedRedFlatPolish &&
        !cleanPrepNoPad.invertedDarkMode &&
        stripGridW === targetW &&
        stripGridH === targetH &&
        !looksLikeTallThermal &&
        (bestCleanConf < 80 || !shouldSkipBinarizationFallback(bestRawClean, bestCleanConf))
      ) {
        await runRedFlatPolishCandidate();
      }

      if (bestCleanText) {
        cleanSingleCandidate = {
          text: bestCleanText,
          conf: bestCleanConf,
          preview: cleanPreview,
          angle: bestCleanAngle,
        };
        if (shouldSkipBinarizationFallback(bestRawClean, bestCleanConf)) {
          return {
            rawText: bestCleanText,
            engine: 'offline',
            detectedStripCount: 1,
            stripPreviews: [cleanPreview],
            ...buildSourceMeta(bestCleanText, bestCleanConf, bestCleanAngle),
            skewAngles: [bestCleanAngle],
            averageConfidence: Math.round(bestCleanConf),
          };
        }
      }
    }

    const isLowRamDevice = maxDim <= LOW_RAM_HIGHRES_DIM;
    for (let i = 0; i < components.length; i++) {
      const {box, ownerMask, paper} = components[i];
      const {w: sw, h: sh, bin, flatGray} = binarizePaperStrip(stripGray, paper, stripGridW, box, {
        ownerMask,
        loRatio: 0.42,
        hiRatio: 0.90,
        radius: 18,
      });
      const angle = findStripSkewAngle(sw, sh, bin, 10, 0.5);
      skewAngles.push(angle);
      const isExpectedSummaryStrip = components.length >= 2 && i === components.length - 1;
      const isExpectedItemsStrip = i === 0 && components.length >= 2;
      const isExpectedModifierStrip = components.length === 3 && i === 1;
      const applyPiecewiseShear =
        components.length >= 2 && !isExpectedItemsStrip && !isExpectedModifierStrip;
      const straightenedLinear = rotateAndCropGrayBilinear(sw, sh, flatGray, angle, 32, bin, applyPiecewiseShear);
      const straightened = isExpectedModifierStrip
        ? (() => {
            const ua = unarchCategoryBlock(
              straightenedLinear.w,
              straightenedLinear.h,
              straightenedLinear.data,
              straightenedLinear.bin ?? bin,
              24,
            );
            return {w: ua.w, h: ua.h, data: ua.data, bin: straightenedLinear.bin};
          })()
        : straightenedLinear;
      pass1Cache.set(i, {sw, sh, bin, flatGray, straightened: straightenedLinear});
      const baseUpscaleFactor = computeSafeUpscaleFactor(
        straightened.w,
        straightened.h,
        isLowRamDevice,
        isExpectedItemsStrip || isExpectedModifierStrip,
      );
      const effectiveUpscaleFactor =
        baseUpscaleFactor > 1.01
          ? baseUpscaleFactor
          : straightened.w < 960 &&
              straightened.w * straightened.h * 1.96 <= (isLowRamDevice ? 7_000_000 : 8_000_000)
            ? 1.4
            : 1.0;
      const polishThermalStrip = (w: number, h: number, data: Uint8Array, scale: number) => {
        const polished1 = applyGentleStrokePolish(w, h, data, {
          smoothBlend: 0.25,
          gamma: 1.48,
        });
        const noDash = suppressHorizontalDashDividers(w, h, polished1, {
          inkThresh: 215,
          minClusterDashes: 4,
          minClusterSpanRatio: 0.1,
        }).data;
        if (scale <= 1.01) {
          return {w, h, data: noDash};
        }
        const up = upscaleGrayBilinear(w, h, noDash, scale);
        return {
          w: up.w,
          h: up.h,
          data: applyGentleStrokePolish(up.w, up.h, up.data, {
            smoothBlend: 0.65,
            gamma: 1.0,
          }),
        };
      };
      const prepared = polishThermalStrip(
        straightened.w,
        straightened.h,
        straightened.data,
        effectiveUpscaleFactor,
      );
      stripPreviews.push(makePreviewDataUrlFromGray(prepared.w, prepared.h, prepared.data));

      const sourcePgm = encodeGrayAsPgmBytes(prepared.w, prepared.h, prepared.data);
      const needTsvPass1 = i === 0 || components.length === 1;
      if (isExpectedSummaryStrip) {
        await setPsm(OCR_PSM.AUTO);
      } else {
        await setPsm(OCR_PSM.SINGLE_BLOCK);
      }
      const rec = await worker.recognize(sourcePgm, {}, {text: true, tsv: needTsvPass1});
      let rawPart = fixThermalFragmentText((rec?.data?.text ?? '').trim());
      let rawTsv = typeof rec?.data?.tsv === 'string' ? rec.data.tsv : '';
      let conf = typeof rec?.data?.confidence === 'number' ? rec.data.confidence : 0;
      const section = classifyStripSection(rawPart, i, components.length);

      if (isExpectedSummaryStrip && section !== 'summary') {
        await setPsm(OCR_PSM.SINGLE_BLOCK);
        const recBlk = await worker.recognize(sourcePgm, {}, {text: true, tsv: section === 'items'});
        rawPart = fixThermalFragmentText((recBlk?.data?.text ?? '').trim());
        if (section === 'items' && typeof recBlk?.data?.tsv === 'string') {
          rawTsv = recBlk.data.tsv;
        }
        conf = typeof recBlk?.data?.confidence === 'number' ? recBlk.data.confidence : 0;
      } else if (section === 'items' && !rawTsv) {
        const recTsv = await worker.recognize(sourcePgm, {}, {text: false, tsv: true});
        rawTsv = typeof recTsv?.data?.tsv === 'string' ? recTsv.data.tsv : '';
      }

      if (section === 'modifier') {
        rawPart = normalizeModifierLineNoise(rawPart);
        const modCandidates: string[] = [rawPart];
        const modPass1Eval = scoreModifierStripPass(rawPart, conf);
        if (!modPass1Eval.isDetailed) {
          try {
            await setPsm(OCR_PSM.SINGLE_COLUMN);
            const modBoostBin = binarizePaperStrip(stripGray, paper, stripGridW, box, {
              ownerMask,
              loRatio: 0.45,
              hiRatio: 0.92,
              radius: 18,
            });
            const modBoostRot = rotateAndCropGrayBilinear(
              modBoostBin.w,
              modBoostBin.h,
              modBoostBin.flatGray,
              angle,
              32,
              modBoostBin.bin,
              false,
            );
            const modBoostUa = unarchCategoryBlock(
              modBoostRot.w,
              modBoostRot.h,
              modBoostRot.data,
              modBoostRot.bin ?? modBoostBin.bin,
              24,
            );
            const modBoostPrep = polishThermalStrip(
              modBoostUa.w,
              modBoostUa.h,
              modBoostUa.data,
              effectiveUpscaleFactor,
            );
            const recModBoost = await worker.recognize(
              encodeGrayAsPgmBytes(modBoostPrep.w, modBoostPrep.h, modBoostPrep.data),
              {},
              {text: true},
            );
            const boostModText = normalizeModifierLineNoise(
              fixThermalFragmentText((recModBoost?.data?.text ?? '').trim()),
            );
            const boostModConf =
              typeof recModBoost?.data?.confidence === 'number' ? recModBoost.data.confidence : 0;
            if (boostModText) {
              modCandidates.push(boostModText);
            }
            if (boostModText && scoreModifierStripPass(boostModText, boostModConf).score > modPass1Eval.score) {
              rawPart = boostModText;
              conf = boostModConf;
            }
          } finally {
            await setPsm(OCR_PSM.SINGLE_BLOCK);
          }
        } else if (isExpectedModifierStrip) {
          await setPsm(OCR_PSM.SINGLE_BLOCK);
        }
        rawPart = reconcileModifierStripFromPasses(rawPart, modCandidates);
      }

      let sectionAltTexts: string[] | undefined;
      const runFullSummaryRetries =
        section === 'summary' && shouldRunFullSummaryRetryLoop(rawPart, components.length);
      if (runFullSummaryRetries) {
        const summaryCandidates: string[] = [rawPart];
        if (cleanSingleCandidate?.text) {
          const fixedCleanSingle = fixThermalFragmentText(cleanSingleCandidate.text);
          if (fixedCleanSingle && fixedCleanSingle !== rawPart) {
            summaryCandidates.push(fixedCleanSingle);
          }
        }
        sectionAltTexts = summaryCandidates;
        const polishBalancedSummaryLabels = (txt: string): string => {
          const snap = inspectSummaryBalance(txt);
          if (!snap.isBalanced) return txt;
          const target = snap.omsetCandidates.find(
            (o) =>
              snap.cash > 0 &&
              snap.qrBca > 0 &&
              snap.cash + snap.qrBca + snap.tiktokGo === o &&
              snap.itemSales > 0 &&
              snap.itemSales - snap.discount === o,
          );
          if (!target) return txt;
          const fmtT = String(Math.round(target)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
          const isConfusable = (a: number, b: number): boolean => {
            const sa = String(Math.round(a));
            const sb = String(Math.round(b));
            if (sa.length !== sb.length || sa === sb) return false;
            const pairs = ['17', '71', '38', '83', '56', '65', '68', '86', '08', '80', '09', '90', '49', '94'];
            let diffs = 0;
            for (let k = 0; k < sa.length; k++) {
              if (sa[k] === sb[k]) continue;
              if (!pairs.includes(sa[k] + sb[k])) return false;
              diffs++;
            }
            return diffs === 1;
          };
          let res = txt.replace(
            /(\bg(?:ross|oss)\s*(?:sat\s*cs|sa[lt]\s*c?s|shles|ses|s[a-z]{2,5})\s*[:=-]?\s*)(\d{1,3}(?:[.,]\d{3})+)/i,
            (full, pfx: string, num: string) => {
              const v = parseInt(num.replace(/[.,]/g, ''), 10) || 0;
              return isConfusable(v, target) ? `${pfx}${fmtT}` : full;
            },
          );
          res = res.replace(
            /(\btiktok\s*g[o0]\s*[:=-]?\s*\d{1,3}(?:[.,]\d{3})+\s*(?:\r?\n\s*)+[_\-~|.,\s]*total\s+)(\d{1,3}(?:[.,]\d{3})+)/i,
            (full, pfx: string, num: string) => {
              const v = parseInt(num.replace(/[.,]/g, ''), 10) || 0;
              return isConfusable(v, target) ? `${pfx}${fmtT}` : full;
            },
          );
          return res;
        };
        const tryConsensusStop = (): boolean => {
          if (isSummaryOcrBalanced(rawPart)) {
            rawPart = polishBalancedSummaryLabels(rawPart);
            return true;
          }
          const synth = synthesizeBalancedSummaryFromPasses(rawPart, summaryCandidates);
          if (isSummaryOcrBalanced(synth)) {
            rawPart = polishBalancedSummaryLabels(synth);
            return true;
          }
          return false;
        };
        const sumRetryScale = effectiveUpscaleFactor;
        const runSumPass = async (
          loRatio: number,
          hiRatio: number,
          radius: number,
          useHardBin: boolean,
        ) => {
          const bRes = binarizePaperStrip(stripGray, paper, stripGridW, box, {
            ownerMask,
            loRatio,
            hiRatio,
            radius,
          });
          const bStraight = rotateAndCropGrayBilinear(
            bRes.w,
            bRes.h,
            useHardBin ? bRes.bin : bRes.flatGray,
            angle,
            32,
            useHardBin ? undefined : bRes.bin,
          );
          const bPrep = polishThermalStrip(
            bStraight.w,
            bStraight.h,
            bStraight.data,
            sumRetryScale,
          );
          const recAlt = await worker.recognize(
            encodeGrayAsPgmBytes(bPrep.w, bPrep.h, bPrep.data),
            {},
            {text: true},
          );
          const altPart = fixThermalFragmentText((recAlt?.data?.text ?? '').trim());
          const altConf =
            typeof recAlt?.data?.confidence === 'number' ? recAlt.data.confidence : 0;
          if (altPart) summaryCandidates.push(altPart);
          if (altPart && scoreSummaryOcrPass(altPart, altConf) > scoreSummaryOcrPass(rawPart, conf)) {
            rawPart = altPart;
            conf = altConf;
          }
        };
        try {
          if (!tryConsensusStop()) {
            if (!isExpectedSummaryStrip) {
              await setPsm(OCR_PSM.SINGLE_COLUMN);
              const recCol = await worker.recognize(sourcePgm, {}, {text: true});
              const colPart = fixThermalFragmentText((recCol?.data?.text ?? '').trim());
              const colConf = typeof recCol?.data?.confidence === 'number' ? recCol.data.confidence : 0;
              if (colPart) summaryCandidates.push(colPart);
              if (colPart && scoreSummaryOcrPass(colPart, colConf) >= scoreSummaryOcrPass(rawPart, conf)) {
                rawPart = colPart;
                conf = colConf;
              }
            } else {
              await setPsm(OCR_PSM.SINGLE_BLOCK);
              const recBlk2 = await worker.recognize(sourcePgm, {}, {text: true});
              const blkPart = fixThermalFragmentText((recBlk2?.data?.text ?? '').trim());
              const blkConf = typeof recBlk2?.data?.confidence === 'number' ? recBlk2.data.confidence : 0;
              if (blkPart) summaryCandidates.push(blkPart);
              if (blkPart && scoreSummaryOcrPass(blkPart, blkConf) > scoreSummaryOcrPass(rawPart, conf)) {
                rawPart = blkPart;
                conf = blkConf;
              }
            }
          }
          if (!tryConsensusStop()) {
            await setPsm(OCR_PSM.SINGLE_COLUMN);
            await runSumPass(0.30, 0.95, 10, true);
          }
          if (!tryConsensusStop()) {
            await setPsm(OCR_PSM.SINGLE_COLUMN);
            await runSumPass(0.48, 0.92, 14, true);
          }
          if (!tryConsensusStop()) {
            await setPsm(OCR_PSM.SINGLE_COLUMN);
            await runSumPass(0.40, 0.92, 12, false);
          }
          if (!isSummaryOcrBalanced(rawPart)) {
            rawPart = polishBalancedSummaryLabels(
              synthesizeBalancedSummaryFromPasses(rawPart, summaryCandidates),
            );
          }
        } finally {
          await setPsm(OCR_PSM.SINGLE_BLOCK);
        }
      } else if (isExpectedSummaryStrip || isExpectedModifierStrip) {
        await setPsm(OCR_PSM.SINGLE_BLOCK);
      }

      if (rawPart) {
        stripResults.push({
          text: rawPart,
          tsv: rawTsv,
          conf,
          section,
          boxIndex: i,
          angle,
          upscaleFactor: effectiveUpscaleFactor,
          altTexts: sectionAltTexts,
        });
      }
      if (isLowRamDevice && i < components.length - 1) {
        await yieldToMainThread();
      }
    }

    const summaryTextCombined = stripResults
      .filter((s) => s.section === 'summary')
      .map((s) => s.text)
      .join('\n');
    const extractedTargets = extractItemsSummaryTargets(summaryTextCombined);
    const {targetItemSales} = extractedTargets;
    let {targetTotalQty} = extractedTargets;
    const itemsEntry = stripResults.find((s) => s.section === 'items');
    if (itemsEntry && (targetItemSales > 0 || targetTotalQty > 0)) {
      let bestEval = scoreItemsStripAgainstTargets(
        itemsEntry.text,
        itemsEntry.conf,
        targetItemSales,
        targetTotalQty,
      );
      if (!bestEval.matched && targetItemSales > 0 && bestEval.sumAmt === targetItemSales && bestEval.sumQty > 0) {
        const sumEntryPre = stripResults.find((s) => s.section === 'summary');
        if (sumEntryPre) {
          const snapPre = inspectSummaryBalance(sumEntryPre.text);
          const verifiedOmsetPre = snapPre.omsetCandidates.find(
            (o) => bestEval.sumAmt - snapPre.discount === o,
          );
          if (snapPre.payOk && verifiedOmsetPre) {
            const preQtyFix = reconcileSummaryTotalQtyText(
              sumEntryPre.text,
              bestEval.sumQty,
              sumEntryPre.altTexts,
            );
            if (preQtyFix.replaced) {
              sumEntryPre.text = preQtyFix.text;
              targetTotalQty = bestEval.sumQty;
              bestEval = scoreItemsStripAgainstTargets(
                itemsEntry.text,
                itemsEntry.conf,
                targetItemSales,
                targetTotalQty,
              );
            }
          }
        }
      }
      if (!bestEval.matched) {
        const comp = components[itemsEntry.boxIndex];
        const cached = pass1Cache.get(itemsEntry.boxIndex);
        const sw = cached?.sw ?? comp.box.x1 - comp.box.x0 + 1;
        const sh = cached?.sh ?? comp.box.y1 - comp.box.y0 + 1;
        const bin = cached?.bin ?? binarizePaperStrip(stripGray, comp.paper, stripGridW, comp.box, {ownerMask: comp.ownerMask, loRatio: 0.30, hiRatio: 0.95}).bin;
        const flatGray = cached?.flatGray ?? binarizePaperStrip(stripGray, comp.paper, stripGridW, comp.box, {ownerMask: comp.ownerMask, loRatio: 0.30, hiRatio: 0.95}).flatGray;
        let activeStraightened = cached?.straightened ?? rotateAndCropGrayBilinear(sw, sh, flatGray, itemsEntry.angle, 32, bin);
        const pass1Anchors = itemsEntry.tsv
          ? parseCategoryAnchorsFromTsv(itemsEntry.tsv, itemsEntry.upscaleFactor)
          : [];
        await setPsm(OCR_PSM.SINGLE_BLOCK);
        if (pass1Anchors.length < 2) {
          for (const delta of [-0.5, 0.5]) {
            if (bestEval.matched) break;
            const nudgeAngle = Number((itemsEntry.angle + delta).toFixed(2));
            const nudged = rotateAndCropGrayBilinear(sw, sh, flatGray, nudgeAngle, 32, bin, false);
            const nudgedPrep =
              itemsEntry.upscaleFactor > 1.01
                ? upscaleGrayBilinear(nudged.w, nudged.h, nudged.data, itemsEntry.upscaleFactor)
                : nudged;
            const recNudge = await worker.recognize(
              encodeGrayAsPgmBytes(nudgedPrep.w, nudgedPrep.h, nudgedPrep.data),
              {},
              {text: true, tsv: true},
            );
            const nudgeText = fixThermalFragmentText((recNudge?.data?.text ?? '').trim());
            const nudgeTsv = typeof recNudge?.data?.tsv === 'string' ? recNudge.data.tsv : '';
            const nudgeConf =
              typeof recNudge?.data?.confidence === 'number' ? recNudge.data.confidence : 0;
            if (nudgeText) {
              const ev = scoreItemsStripAgainstTargets(
                nudgeText,
                nudgeConf,
                targetItemSales,
                targetTotalQty,
              );
              if (ev.score > bestEval.score) {
                bestEval = ev;
                itemsEntry.text = nudgeText;
                itemsEntry.tsv = nudgeTsv || itemsEntry.tsv;
                itemsEntry.conf = nudgeConf;
                itemsEntry.angle = nudgeAngle;
                activeStraightened = nudged;
              }
            }
          }
        }

        if (!bestEval.matched && itemsEntry.tsv) {
          const catAnchors =
            pass1Anchors.length >= 2
              ? pass1Anchors
              : parseCategoryAnchorsFromTsv(itemsEntry.tsv, itemsEntry.upscaleFactor);
          if (catAnchors.length >= 2) {
            const scaledLines = parseTsvLinesScaled(itemsEntry.tsv, itemsEntry.upscaleFactor);
            const lineHeights = scaledLines
              .map((ln) => ln.y1 - ln.y0)
              .filter((h) => h >= 6 && h <= 60)
              .sort((a, b) => a - b);
            const medLineH =
              lineHeights.length > 0
                ? lineHeights[Math.floor(lineHeights.length / 2)]
                : Math.max(12, Math.min(24, Math.round(activeStraightened.h * 0.012)));

            const headerLines = scaledLines
              .filter((ln) => ln.y1 <= catAnchors[0].y0 - 2)
              .map((ln) => fixThermalFragmentText(ln.text))
              .filter(Boolean);

            const stBase = {w: activeStraightened.w, h: activeStraightened.h, data: activeStraightened.data};
            const stBaseBin = activeStraightened.bin
              ? {w: activeStraightened.w, h: activeStraightened.h, data: activeStraightened.bin}
              : (() => {
                  const bFallback = new Uint8Array(stBase.w * stBase.h);
                  for (let p = 0; p < bFallback.length; p++) {
                    bFallback[p] = stBase.data[p] < 165 ? 0 : 255;
                  }
                  return {w: stBase.w, h: stBase.h, data: bFallback};
                })();

            let boostCache: {g: {w: number; h: number; data: Uint8Array}; b: {w: number; h: number; data: Uint8Array}} | null = null;
            const getBoost = () => {
              if (!boostCache) {
                const boostBinRes = binarizePaperStrip(stripGray, comp.paper, stripGridW, comp.box, {
                  ownerMask: comp.ownerMask,
                  loRatio: 0.48,
                  hiRatio: 0.92,
                  radius: 14,
                });
                const rotG = rotateAndCropGrayBilinear(
                  boostBinRes.w,
                  boostBinRes.h,
                  boostBinRes.flatGray,
                  itemsEntry.angle,
                  32,
                  boostBinRes.bin,
                  false,
                );
                boostCache = {
                  g: {w: rotG.w, h: rotG.h, data: rotG.data},
                  b: rotG.bin
                    ? {w: rotG.w, h: rotG.h, data: rotG.bin}
                    : rotateAndCropGrayBilinear(boostBinRes.w, boostBinRes.h, boostBinRes.bin, itemsEntry.angle, 32),
                };
              }
              return boostCache;
            };

            const recognizeGrayBlock = async (
              gw: number,
              gh: number,
              gData: Uint8Array,
            ): Promise<{text: string; conf: number}> => {
              // Sesuaikan perbesaran blok dengan tinggi huruf nyata (target ~34px LSTM optimal):
              // blok kecil (<=17px) tetap 2.0x penuh, blok yang sudah besar tidak dibengkakkan 2x.
              const desiredScale =
                medLineH > 0 ? Math.max(1.25, Math.min(2.0, 34 / medLineH)) : 2.0;
              const maxScaleW = gw > 0 ? 2400 / gw : 1.0;
              const maxScaleH = gh > 0 ? 1600 / gh : 1.0;
              const maxCapScale = Math.min(desiredScale, maxScaleW, maxScaleH);
              const blockScale =
                maxCapScale > 1.05
                  ? Number(maxCapScale.toFixed(2))
                  : isLowRamDevice
                    ? 1.0
                    : gw * 1.35 <= 2400
                      ? 1.35
                      : 1.0;
              const prep =
                blockScale > 1.01
                  ? upscaleGrayBilinear(gw, gh, gData, blockScale)
                  : {w: gw, h: gh, data: gData};
              const r = await worker.recognize(
                encodeGrayAsPgmBytes(prep.w, prep.h, prep.data),
                {},
                {text: true},
              );
              return {
                text: (r?.data?.text ?? '').trim(),
                conf: typeof r?.data?.confidence === 'number' ? r.data.confidence : 0,
              };
            };

            // Poles header: cek kelengkapan outlet, ReportNo, OP, Sales Receipt, Start & End time.
            // Gabungkan field yang hilang antar pass tanpa membuang field Pass-1 yang sudah valid.
            await setPsm(OCR_PSM.SINGLE_BLOCK);
            let bestHeaderText = headerLines.join('\n').trim();
            let bestHdrConf = itemsEntry.conf;
            let bestHeaderScore = scoreHeaderOcrPass(bestHeaderText, bestHdrConf);
            const hasCompleteHeaderCore = (txt: string) =>
              /\breport\s*n[o0]\s*[:;=-]?\s*\d{2}-\d{4}\b/i.test(txt) &&
              /\b(?:op|operator|kasir)\s*[:;=-]\s*[A-Za-z0-9_.-]{2,}/i.test(txt) &&
              /\bsales\s+receipt\s*[:;=-]?\s*\d{2,4}\b/i.test(txt) &&
              /\btotal\s+customer\s*[:;=-]?\s*\d{2,4}\b/i.test(txt) &&
              /\bstart\s*[:;=-]?\s*\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}/i.test(txt) &&
              /\bend\s*[:;=-]?\s*\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}/i.test(txt);
            const headerSlotSpecs: Array<{test: RegExp; strong?: RegExp; isReportNo?: boolean}> = [
              {test: /\b(?:cimol\s*bojot\s+aa|alun[\s-]*(?:alun\s+)?bekasi)\b/i, strong: /\bcimol\s*bojot\s+aa\b.*\balun[\s-]+alun\b/i},
              {test: /\b(?:jl\.?|jalan|pramuka|rt\.?\s*\d)/i, strong: /\b(?:jl\.?|pramuka)\b.*\br[t1i]\.?\s*00[1-9]/i},
              {test: /shift\s+report\s+(?:settlement|settler)/i, strong: /shift\s+report\s+settlement/i},
              {test: /\b(?:op|operator|kasir)\s*[:;=-]/i, strong: /\b(?:op|operator|kasir)\s*[:;=-]\s*[A-Za-z0-9_.-]{2,}/i},
              {test: /\bsales\s+receipt\b/i, strong: /\bsales\s+receipt\s*[:;=-]?\s*\d{2,4}\b/i},
              {test: /\btotal\s+customer\b/i, strong: /\btotal\s+customer\s*[:;=-]?\s*\d{2,4}\b/i},
              {test: /\breport\s*n[o0]\b/i, strong: /\breport\s*n[o0]\s*[:;=-]?\s*\d{2}-\d{4}\b/i, isReportNo: true},
              {test: /\bfirst\s+login\b/i},
              {test: /\bstart\s*[:;=-]/i, strong: /\bstart\s*[:;=-]?\s*\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}/i},
              {test: /\bend\s*[:;=-]/i, strong: /\bend\s*[:;=-]?\s*\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}/i},
            ];
            const countHeaderStrong = (txt: string) => {
              const arr = txt.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
              return headerSlotSpecs.reduce((acc, spec) => {
                const ln = arr.find((l) => spec.test.test(l));
                return acc + (ln && (!spec.strong || spec.strong.test(ln)) ? 1 : 0);
              }, 0);
            };
            // Bandingkan kekuatan ReportNo terhadap pass tunggal terbaik (bukan gabungan yang sudah terakumulasi)
            // dan catat seluruh ReportNo antar pass untuk konsensus mayoritas saat beda 1 digit mirip OCR (mis. 6 <-> 8).
            let bestReportNoRawStrong = countHeaderStrong(bestHeaderText);
            const seenReportNos: string[] = [];
            const extractReportNoValue = (txt: string): string | null => {
              const m = /\breport\s*n[o0]\s*[:;=-]?\s*(\d{2}-\d{4})\b/i.exec(txt);
              return m ? m[1] : null;
            };
            const firstRepNo = extractReportNoValue(bestHeaderText);
            if (firstRepNo) seenReportNos.push(firstRepNo);
            const isOneConfusableDigitDiff = (a: string, b: string): boolean => {
              if (a.length !== b.length || a === b) return false;
              const pairs = ['68', '86', '08', '80', '38', '83', '17', '71', '56', '65', '49', '94', '06', '60'];
              let diffs = 0;
              for (let k = 0; k < a.length; k++) {
                if (a[k] === b[k]) continue;
                if (!pairs.includes(a[k] + b[k])) return false;
                diffs++;
              }
              return diffs === 1;
            };
            const mergeHeaderTexts = (primary: string, secondary: string): string => {
              const pLines = primary.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
              const sLines = secondary.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
              const findLine = (arr: string[], re: RegExp) => arr.find((ln) => re.test(ln));
              const sStrongCount = countHeaderStrong(secondary);
              const merged: string[] = [];
              for (const spec of headerSlotSpecs) {
                const pLn = findLine(pLines, spec.test);
                const sLn = findLine(sLines, spec.test);
                const pOk = Boolean(pLn && (!spec.strong || spec.strong.test(pLn)));
                const sOk = Boolean(sLn && (!spec.strong || spec.strong.test(sLn)));
                if (spec.isReportNo && pOk && sOk) {
                  const pVal = extractReportNoValue(pLn!);
                  const sVal = extractReportNoValue(sLn!);
                  if (pVal && sVal && isOneConfusableDigitDiff(pVal, sVal)) {
                    const pVotes = seenReportNos.filter((v) => v === pVal).length;
                    const sVotes = seenReportNos.filter((v) => v === sVal).length;
                    if (pVotes > sVotes) {
                      merged.push(pLn!);
                    } else if (sVotes > pVotes) {
                      merged.push(sLn!);
                    } else {
                      merged.push(sStrongCount > bestReportNoRawStrong ? sLn! : pLn!);
                    }
                  } else {
                    merged.push(sStrongCount > bestReportNoRawStrong ? sLn! : pLn!);
                  }
                } else if (pOk) {
                  merged.push(pLn!);
                } else if (sOk) {
                  merged.push(sLn!);
                } else if (pLn) {
                  merged.push(pLn);
                } else if (sLn) {
                  merged.push(sLn);
                }
              }
              return merged.length >= 4 ? merged.join('\n') : primary;
            };
            if (!hasCompleteHeaderCore(bestHeaderText) && catAnchors[0].y0 >= 60) {
              const hdrY1 = Math.max(36, catAnchors[0].y0 - 2);
              const hdrGetters = [
                () => ({g: stBase, b: stBaseBin}),
                () => getBoost(),
              ];
              for (const getHc of hdrGetters) {
                const hc = getHc();
                const sg = cropGraySubRect(hc.g.w, hc.g.h, hc.g.data, 0, 0, hc.g.w - 1, Math.min(hc.g.h - 1, hdrY1));
                const sb = cropGraySubRect(hc.b.w, hc.b.h, hc.b.data, 0, 0, hc.b.w - 1, Math.min(hc.b.h - 1, hdrY1));
                const uaHdr = unarchCategoryBlock(sg.w, sg.h, sg.data, sb.data, 20);
                const recHdr = await recognizeGrayBlock(uaHdr.w, uaHdr.h, uaHdr.data);
                const fixedHdr = fixThermalFragmentText(recHdr.text).trim();
                const hdrRepVal = extractReportNoValue(fixedHdr);
                if (hdrRepVal) seenReportNos.push(hdrRepVal);
                const rawHdrStrong = countHeaderStrong(fixedHdr);
                const candidateMerged = mergeHeaderTexts(bestHeaderText, fixedHdr);
                const effConf = Math.max(bestHdrConf, recHdr.conf);
                const mergedScore = scoreHeaderOcrPass(candidateMerged, effConf);
                if (mergedScore >= bestHeaderScore) {
                  bestHeaderScore = mergedScore;
                  bestHdrConf = effConf;
                  bestHeaderText = candidateMerged;
                  if (rawHdrStrong > bestReportNoRawStrong) {
                    bestReportNoRawStrong = rawHdrStrong;
                  }
                }
                if (hasCompleteHeaderCore(bestHeaderText)) break;
              }
              if (!/\breport\s*n[o0]\s*[:;=-]?\s*\d{2}-\d{4}\b/i.test(bestHeaderText)) {
                try {
                  await setPsm(OCR_PSM.SINGLE_COLUMN);
                  const b = getBoost();
                  const sgCol = cropGraySubRect(b.g.w, b.g.h, b.g.data, 0, 0, b.g.w - 1, Math.min(b.g.h - 1, hdrY1));
                  const sbCol = cropGraySubRect(b.b.w, b.b.h, b.b.data, 0, 0, b.b.w - 1, Math.min(b.b.h - 1, hdrY1));
                  const uaCol = unarchCategoryBlock(sgCol.w, sgCol.h, sgCol.data, sbCol.data, 20);
                  const recColHdr = await recognizeGrayBlock(uaCol.w, uaCol.h, uaCol.data);
                  const fixedColHdr = fixThermalFragmentText(recColHdr.text).trim();
                  const colRepVal = extractReportNoValue(fixedColHdr);
                  if (colRepVal) seenReportNos.push(colRepVal);
                  const colRawStrong = countHeaderStrong(fixedColHdr);
                  const candidateColMerged = mergeHeaderTexts(bestHeaderText, fixedColHdr);
                  const effColConf = Math.max(bestHdrConf, recColHdr.conf);
                  if (scoreHeaderOcrPass(candidateColMerged, effColConf) >= bestHeaderScore || colRepVal) {
                    bestHeaderText = candidateColMerged;
                    bestHeaderScore = scoreHeaderOcrPass(bestHeaderText, effColConf);
                    bestHdrConf = effColConf;
                    if (colRawStrong > bestReportNoRawStrong) bestReportNoRawStrong = colRawStrong;
                  }
                } finally {
                  await setPsm(OCR_PSM.SINGLE_BLOCK);
                }
              }
            }
            const finalHeaderLines = bestHeaderText ? bestHeaderText.split(/\r?\n/).filter(Boolean) : headerLines;

            const lastCatAnchor = catAnchors[catAnchors.length - 1];
            const modAnchorLine = scaledLines.find(
              (ln) =>
                ln.y0 > lastCatAnchor.y1 + 10 &&
                /(?:^[-—=_~\s]*modifier[-—=_~\s]*$|\bbumbu\s*(?:1|2|porsi)\b)/i.test(
                  fixThermalFragmentText(ln.text),
                ),
            );
            const topPad = Math.max(4, Math.min(10, Math.round(medLineH * 0.42)));
            const botGap = Math.max(2, Math.min(6, Math.round(medLineH * 0.22)));
            const catParts: string[] = [];
            let catConfSum = 0;
            let catMatchedCount = 0;
            let catMatchedQtySum = 0;
            for (let ci = 0; ci < catAnchors.length; ci++) {
              const minTopY = ci > 0 ? catAnchors[ci - 1].y1 + 2 : 0;
              const y0 = Math.max(minTopY, Math.max(0, catAnchors[ci].y0 - topPad));
              const y1 =
                ci + 1 < catAnchors.length
                  ? Math.min(stBase.h - 1, catAnchors[ci + 1].y0 - botGap)
                  : modAnchorLine
                    ? Math.max(y0 + 16, Math.min(stBase.h - 1, modAnchorLine.y0 - botGap))
                    : stBase.h - 1;
              if (y1 - y0 < 16) continue;

              // Map y0..y1 proportionally when boost buffer dimensions differ slightly from stBase
              const cropFromBuf = (buf: {w: number; h: number; data: Uint8Array}) => {
                const sy0 = buf.h === stBase.h ? y0 : Math.max(0, Math.round((y0 * buf.h) / stBase.h));
                const sy1 = buf.h === stBase.h ? y1 : Math.min(buf.h - 1, Math.round((y1 * buf.h) / stBase.h));
                return cropGraySubRect(buf.w, buf.h, buf.data, 0, sy0, buf.w - 1, sy1);
              };

              // Ordered highest-yield-first:
              // 1) std_u -> 2) boost_u (tebal & tajam, cepat selesaikan Mix/Mozza pudar di percobaan ke-2) -> 3) std_bu -> 4) boost_flat
              const candidates: Array<{mode: 'unarch' | 'flat'; get: () => {g: {w: number; h: number; data: Uint8Array}; b: {w: number; h: number; data: Uint8Array}}}> = [
                {mode: 'unarch', get: () => ({g: cropFromBuf(stBase), b: cropFromBuf(stBaseBin)})},
                {mode: 'unarch', get: () => { const b = getBoost(); return {g: cropFromBuf(b.g), b: cropFromBuf(b.b)}; }},
                {mode: 'unarch', get: () => { const sb = cropFromBuf(stBaseBin); return {g: sb, b: sb}; }},
                {mode: 'flat', get: () => { const b = getBoost(); return {g: cropFromBuf(b.g), b: cropFromBuf(b.b)}; }},
              ];

              const fallbackCatHeader = normalizeAnchorCategoryLine(catAnchors[ci].text);
              const catLabel = (fallbackCatHeader || catAnchors[ci].text).toLowerCase();
              const isMixCat = /cimol\s*mix/.test(catLabel);
              const isMozzaCat = /moz+a/.test(catLabel);
              const hasCompleteMixPairs = (txt: string): boolean => {
                if (!isMixCat) return true;
                return hasCompleteMixFlavorPairs(txt, mergeWrappedOcrMenuLines, fixThermalFragmentText);
              };

              // Reuse Pass-1 lines directly if the category block already matches its printed Total cleanly
              const pass1SliceText = scaledLines
                .filter(
                  (ln) =>
                    ln.y0 >= catAnchors[ci].y0 - topPad &&
                    (ci + 1 < catAnchors.length
                      ? ln.y1 <= catAnchors[ci + 1].y0 - 1
                      : modAnchorLine
                        ? ln.y1 <= modAnchorLine.y0 - 1
                        : true),
                )
                .map((ln) => ln.text)
                .join('\n')
                .trim();
              const pass1Amounts = extractRupiahAmountsFromSlice(pass1SliceText);
              const candLimit = resolveCategoryCandidateLimit({
                isLowRamDevice,
                totalCategoryCount: catAnchors.length,
                isMixOrMozza: isMixCat || isMozzaCat,
              });
              let bestCatText = '';
              let bestCatConf = 0;
              let bestCatEv = evaluateCategoryBlock('', 0, fallbackCatHeader);
              if (pass1SliceText) {
                const p1Ev = evaluateCategoryBlock(pass1SliceText, itemsEntry.conf, fallbackCatHeader);
                if (p1Ev.matched && p1Ev.hasCleanNames && hasCompleteMixPairs(p1Ev.cleanedText)) {
                  bestCatEv = p1Ev;
                  bestCatText = p1Ev.cleanedText;
                  bestCatConf = itemsEntry.conf;
                }
              }

              let prevCandKey = '';
              const maxLoop = Math.min(candidates.length, candLimit);
              for (let cIdx = 0; cIdx < maxLoop; cIdx++) {
                const cand = candidates[cIdx];
                if (
                  bestCatEv.matched &&
                  bestCatEv.hasCleanNames &&
                  hasCompleteMixPairs(bestCatEv.cleanedText)
                ) {
                  break;
                }
                const {g, b} = cand.get();
                const img =
                  cand.mode === 'unarch'
                    ? unarchCategoryBlock(g.w, g.h, g.data, b.data, 20)
                    : trimWhiteBorderGray(g.w, g.h, g.data, 20);
                const rec = await recognizeGrayBlock(img.w, img.h, img.data);
                if (!rec.text) continue;
                const ev = evaluateCategoryBlock(rec.text, rec.conf, fallbackCatHeader);
                const curKey = `${ev.lineCount}|${ev.sumQty}|${ev.sumAmt}`;
                const stopDecision = decideCategoryEarlyStop({
                  evalSnap: {
                    matched: ev.matched,
                    hasTot: ev.hasTot,
                    lineCount: ev.lineCount,
                    sumQty: ev.sumQty,
                    sumAmt: ev.sumAmt,
                    hasCleanNames: ev.hasCleanNames,
                    hasCompleteMixPairs: hasCompleteMixPairs(ev.cleanedText),
                  },
                  candidateIndex: cIdx,
                  prevCandidateKey: prevCandKey,
                  pass1Amounts,
                  isMixCategory: isMixCat,
                });
                if (ev.score > bestCatEv.score) {
                  bestCatEv = ev;
                  bestCatText = ev.cleanedText;
                  bestCatConf = rec.conf;
                }
                if (stopDecision.shouldStop) break;
                if (ev.lineCount >= 1 && ev.sumAmt > 0) {
                  prevCandKey = curKey;
                }
              }
              if (bestCatText) {
                catParts.push(bestCatText);
                catConfSum += bestCatConf;
                if (bestCatEv.matched) {
                  catMatchedCount++;
                  catMatchedQtySum += bestCatEv.sumQty;
                }
              }
            }

            if (catParts.length > 0) {
              const modTailLines = modAnchorLine
                ? scaledLines
                    .filter((ln) => ln.y0 >= modAnchorLine.y0)
                    .map((ln) => fixThermalFragmentText(ln.text))
                    .filter(Boolean)
                : [];
              const combinedItemsOnly = [...finalHeaderLines, ...catParts].join('\n').trim();
              const combinedConf = Math.round(catConfSum / catParts.length);
              const combinedEval = scoreItemsStripAgainstTargets(
                combinedItemsOnly,
                combinedConf,
                targetItemSales,
                targetTotalQty,
              );
              if (
                (combinedEval.matched && !bestEval.matched) ||
                combinedEval.score > bestEval.score
              ) {
                bestEval = combinedEval;
                itemsEntry.text = modTailLines.length > 0
                  ? `${combinedItemsOnly}\n---MODIFIER---\n${modTailLines.join('\n')}`
                  : combinedItemsOnly;
                itemsEntry.conf = combinedConf;
              }
            }

            // Cross-pass Total Qty verification: if ALL category blocks matched their printed Total
            // AND items match ITEM SALES, adopt exact catMatchedQtySum when altTexts agree or single-digit OCR confusion (e.g. 61 vs 81).
            const sumEntry = stripResults.find((s) => s.section === 'summary');
            const verifiedQtyCandidate =
              catMatchedCount === catAnchors.length && catMatchedQtySum > 0
                ? catMatchedQtySum
                : targetItemSales > 0 &&
                    bestEval.sumAmt === targetItemSales &&
                    bestEval.sumQty > 0 &&
                    catMatchedCount >= Math.max(1, catAnchors.length - 1)
                  ? bestEval.sumQty
                  : 0;
            if (sumEntry && catAnchors.length > 0 && verifiedQtyCandidate > 0) {
              const strictQtyProof =
                targetItemSales > 0 &&
                bestEval.sumAmt === targetItemSales &&
                bestEval.sumQty === verifiedQtyCandidate;
              const recRes = reconcileSummaryTotalQtyText(
                sumEntry.text,
                verifiedQtyCandidate,
                sumEntry.altTexts,
              );
              if (recRes.replaced) {
                const seenInAltOnly =
                  !strictQtyProof &&
                  Boolean(
                    sumEntry.altTexts?.some((alt) =>
                      reconcileSummaryTotalQtyText(alt, verifiedQtyCandidate).replaced === false &&
                      extractSummaryTargets(alt).targetTotalQty === verifiedQtyCandidate,
                    ),
                  );
                if (strictQtyProof || seenInAltOnly) {
                  sumEntry.text = recRes.text;
                }
              }
            }
          }
        }
      }
      // Cross-strip ITEM SALES & TAKE AWAY Total single-digit OCR repair:
      // Strictly requires triple independent proof:
      // (1) CASH + QR + TIKTOK === OMSET, (2) sum(items) === OMSET + DISCOUNT,
      // (3) sum(item qty) === printed Total Qty, AND (4) 1-digit OCR confusion (e.g. 713.000 <-> 773.000).
      const sumEntryRec = stripResults.find((s) => s.section === 'summary');
      if (sumEntryRec && bestEval.sumAmt > 0 && bestEval.sumQty > 0) {
        const snap = inspectSummaryBalance(sumEntryRec.text);
        const verifiedOmset = snap.omsetCandidates.find(
          (o) => bestEval.sumAmt - snap.discount === o,
        );
        const isConfusable1 = (a: number, b: number): boolean => {
          const sa = String(Math.round(a));
          const sb = String(Math.round(b));
          if (sa.length !== sb.length || sa === sb) return false;
          const pairs = ['17', '71', '38', '83', '56', '65', '68', '86', '08', '80', '49', '94'];
          let diffs = 0;
          for (let k = 0; k < sa.length; k++) {
            if (sa[k] === sb[k]) continue;
            if (!pairs.includes(sa[k] + sb[k])) return false;
            diffs++;
          }
          return diffs === 1;
        };
        const fmtDot = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        if (snap.payOk && verifiedOmset) {
          if (
            !snap.salesOk &&
            targetTotalQty > 0 &&
            bestEval.sumQty === targetTotalQty &&
            snap.itemSales > 0 &&
            isConfusable1(snap.itemSales, bestEval.sumAmt)
          ) {
            sumEntryRec.text = sumEntryRec.text.replace(
              /(\b(?:[i1l]?t[e3]?[mnr]|[i1l]tn)\s*sales\s*[:=-]?\s*)\d{1,3}(?:[.,]\d{3})+/i,
              `$1${fmtDot(bestEval.sumAmt)}`,
            );
          }
          const taRe = /(\btake\s*away\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)\s*(?:\r?\n\s*)+total\s+)(\d{1,3}(?:[.,]\d{3})+)/i;
          const taM = taRe.exec(sumEntryRec.text);
          if (
            taM &&
            parseInt(taM[2].replace(/[.,]/g, ''), 10) === verifiedOmset &&
            !/\b(?:dine\s*in|gofood|grabfood|shopeefood)\s*[:=-]?\s*[1-9]/i.test(sumEntryRec.text) &&
            isConfusable1(parseInt(taM[3].replace(/[.,]/g, ''), 10) || 0, verifiedOmset)
          ) {
            sumEntryRec.text = sumEntryRec.text.replace(taRe, `$1${fmtDot(verifiedOmset)}`);
          }
          // Cross-strip Total Qty Item Penjualan single-digit OCR repair (e.g. 26 -> 28):
          // Runs unconditionally even when category anchors < 2 or retries were skipped,
          // strictly guarded by verified payment balance + exact ITEM SALES match + 1-digit confusion (or alt pass match).
          const qtyFixRes = reconcileSummaryTotalQtyText(
            sumEntryRec.text,
            bestEval.sumQty,
            sumEntryRec.altTexts,
          );
          if (qtyFixRes.replaced) {
            sumEntryRec.text = qtyFixRes.text;
          }
        }
      }
    }
  } catch (err) {
    workerHadError = true;
    throw err;
  } finally {
    await releaseReusableTesseractWorker(worker, isCachedWorker, workerHadError);
  }

  const {assembledText: assembledRawText, averageConfidence} =
    stripResults.length === 1
      ? {
          assembledText: stripResults[0].text.trim(),
          averageConfidence: Math.round(stripResults[0].conf || 0),
        }
      : assembleMappedStripSections(stripResults);
  if (
    cleanSingleCandidate &&
    shouldPreferSingleFrameCandidate(
      cleanSingleCandidate.text,
      cleanSingleCandidate.conf,
      assembledRawText,
      averageConfidence,
    )
  ) {
    return {
      rawText: cleanSingleCandidate.text,
      engine: 'offline',
      detectedStripCount: 1,
      stripPreviews: [cleanSingleCandidate.preview],
      ...buildSourceMeta(
        cleanSingleCandidate.text,
        cleanSingleCandidate.conf,
        cleanSingleCandidate.angle,
      ),
      skewAngles: [cleanSingleCandidate.angle],
      averageConfidence: Math.round(cleanSingleCandidate.conf),
    };
  }

  const avgAbsSkew =
    skewAngles.length > 0
      ? skewAngles.reduce((sum, a) => sum + a, 0) / skewAngles.length
      : 0;

  return {
    rawText: assembledRawText,
    engine: 'offline',
    detectedStripCount: components.length,
    stripPreviews: stripPreviews.filter(Boolean),
    ...buildSourceMeta(assembledRawText, averageConfidence, avgAbsSkew),
    skewAngles,
    averageConfidence,
  };
}

export interface OnlineAutoStripResult {
  dataUrl: string;
  mimeType: 'image/jpeg';
  fileName: string;
  width: number;
  height: number;
  estimatedBytes: number;
  previewDataUrl: string;
}

export interface OnlineAutoStripBundle {
  primaryStrips: OnlineAutoStripResult[];
  compactStrips: OnlineAutoStripResult[];
  detectedStripCount: number;
  paperRatio: number;
}

function exportStripJpegWithinBudget(
  canvas: HTMLCanvasElement,
  initialQuality: number,
  maxBytes: number,
): {dataUrl: string; estimatedBytes: number} {
  let quality = initialQuality;
  let dataUrl = canvas.toDataURL('image/jpeg', quality);
  let bytes = estimateSalesOcrDataUrlBytes(dataUrl);
  while (bytes > maxBytes && quality > 0.58) {
    quality = Math.max(0.58, Math.round((quality - 0.08) * 100) / 100);
    dataUrl = canvas.toDataURL('image/jpeg', quality);
    bytes = estimateSalesOcrDataUrlBytes(dataUrl);
  }
  return {dataUrl, estimatedBytes: bytes};
}

/**
 * Memisahkan otomatis 2–4 lembar struk termal yang difoto berdampingan di atas meja
 * berwarna/gelap menggunakan kanvas deteksi ringan (maks. 720px, ~1,5 MB RGBA),
 * lalu me-render tiap lembar dari gambar asli dengan lebar tajam tanpa background meja
 * agar OCR online (images[]) membaca angka kecil & modifier jauh lebih akurat.
 * Mengembalikan null bila foto hanya berisi 1 struk / bukan multi-strip.
 */
export async function splitMultiReceiptStripsForOnline(
  source: File | Blob | string,
  options: {
    fileName?: string;
    detectMaxLongEdge?: number;
    maxStripWidth?: number;
    maxStripHeight?: number;
    maxBytesPerStrip?: number;
    compactMaxStripWidth?: number;
    compactMaxStripHeight?: number;
    compactMaxBytesPerStrip?: number;
  } = {},
): Promise<OnlineAutoStripBundle | null> {
  if (typeof document === 'undefined') return null;

  const {
    fileName = 'receipt.jpg',
    detectMaxLongEdge = 720,
    maxStripWidth = 720,
    maxStripHeight = 2200,
    maxBytesPerStrip = 135_000,
    compactMaxStripWidth = 580,
    compactMaxStripHeight = 1760,
    compactMaxBytesPerStrip = 90_000,
  } = options;

  let loaded: {drawable: DrawableSource; cleanup: () => void} | null = null;
  const detectCanvas = document.createElement('canvas');

  try {
    loaded = await loadDrawableSafe(source);
    const {width: rawW, height: rawH} = getDrawableSize(loaded.drawable);
    const origW = Math.max(1, rawW);
    const origH = Math.max(1, rawH);
    if (origW < 600 || origH < 400) return null;

    const detScale = Math.min(1, detectMaxLongEdge / Math.max(origW, origH));
    const detW = Math.max(32, Math.round(origW * detScale));
    const detH = Math.max(32, Math.round(origH * detScale));
    detectCanvas.width = detW;
    detectCanvas.height = detH;
    const detCtx = detectCanvas.getContext('2d');
    if (!detCtx) return null;
    detCtx.fillStyle = '#FFFFFF';
    detCtx.fillRect(0, 0, detW, detH);
    detCtx.drawImage(loaded.drawable, 0, 0, detW, detH);

    const {data: rgba} = detCtx.getImageData(0, 0, detW, detH);
    const {isPaper, gray, paperRatio} = classifyReceiptPaperMask(rgba, detW, detH);
    const oriented = detectOrientedReceiptStrips(isPaper, gray, detW, detH, paperRatio);
    const boxes = oriented.boxes;
    const sourceMapping = resolveReceiptSourceMapping({
      boxes,
      detWidth: oriented.rotW,
      detHeight: oriented.rotH,
      paperRatio,
      orientation: oriented.orientation,
      rotationDeg: oriented.rotationDeg,
    });
    if (!sourceMapping.isMultiStrip || sourceMapping.isTabletModal) {
      return null;
    }

    const rotOrigW = oriented.rotationDeg === 0 ? origW : origH;
    const rotOrigH = oriented.rotationDeg === 0 ? origH : origW;

    // Bebaskan buffer kanvas deteksi sebelum mulai memotong strip resolusi penuh
    releaseCanvasMemory(detectCanvas);

    const baseName = fileName.replace(/\.[a-z0-9]+$/i, '') || 'receipt';

    const primaryStrips: OnlineAutoStripResult[] = [];
    const compactStrips: OnlineAutoStripResult[] = [];

    const renderStrip = (
      sx: number,
      sy: number,
      sw: number,
      sh: number,
      uprightSrcW: number,
      uprightSrcH: number,
      rotationDeg: 0 | 90 | 270,
      targetMaxW: number,
      targetMaxH: number,
      targetMaxBytes: number,
      quality: number,
      stripIdx: number,
      includePreview: boolean,
    ): OnlineAutoStripResult | null => {
      const ratio = Math.min(1, targetMaxW / uprightSrcW, targetMaxH / uprightSrcH);
      const outW = Math.max(1, Math.round(uprightSrcW * ratio));
      const outH = Math.max(1, Math.round(uprightSrcH * ratio));
      const sCanvas = document.createElement('canvas');
      sCanvas.width = outW;
      sCanvas.height = outH;
      try {
        const sCtx = sCanvas.getContext('2d');
        if (!sCtx) return null;
        sCtx.imageSmoothingEnabled = true;
        sCtx.imageSmoothingQuality = 'high';
        sCtx.fillStyle = '#FFFFFF';
        sCtx.fillRect(0, 0, outW, outH);
        const supportsCssFilter = typeof sCtx.filter === 'string';
        sCtx.save();
        if (supportsCssFilter) {
          sCtx.filter = 'contrast(1.12) brightness(1.02)';
        }
        if (rotationDeg === 90) {
          sCtx.translate(outW, 0);
          sCtx.rotate(Math.PI / 2);
          sCtx.drawImage(loaded!.drawable, sx, sy, sw, sh, 0, 0, outH, outW);
        } else if (rotationDeg === 270) {
          sCtx.translate(0, outH);
          sCtx.rotate(-Math.PI / 2);
          sCtx.drawImage(loaded!.drawable, sx, sy, sw, sh, 0, 0, outH, outW);
        } else {
          sCtx.drawImage(loaded!.drawable, sx, sy, sw, sh, 0, 0, outW, outH);
        }
        sCtx.restore();
        if (supportsCssFilter) {
          sCtx.filter = 'none';
        }
        normalizeDarkCanvasIfNeeded(sCanvas, 108);
        const exported = exportStripJpegWithinBudget(sCanvas, quality, targetMaxBytes);
        const previewDataUrl = includePreview ? makePreviewDataUrl(sCanvas) : '';
        return {
          dataUrl: exported.dataUrl,
          mimeType: 'image/jpeg',
          fileName: `${baseName}-strip-${stripIdx}.jpg`,
          width: outW,
          height: outH,
          estimatedBytes: exported.estimatedBytes,
          previewDataUrl,
        };
      } finally {
        releaseCanvasMemory(sCanvas);
      }
    };

    for (let i = 0; i < boxes.length; i++) {
      const rotatedBounds = computeSafeOnlineStripCropBounds(
        boxes,
        i,
        rotOrigW,
        rotOrigH,
        oriented.rotW,
        oriented.rotH,
      );
      const {sx, sy, sw, sh} = mapRotatedStripCropToSource(
        rotatedBounds,
        origW,
        origH,
        oriented.rotationDeg,
      );

      const primary = renderStrip(
        sx,
        sy,
        sw,
        sh,
        rotatedBounds.sw,
        rotatedBounds.sh,
        oriented.rotationDeg,
        maxStripWidth,
        maxStripHeight,
        maxBytesPerStrip,
        0.82,
        i + 1,
        true,
      );
      const compact = renderStrip(
        sx,
        sy,
        sw,
        sh,
        rotatedBounds.sw,
        rotatedBounds.sh,
        oriented.rotationDeg,
        compactMaxStripWidth,
        compactMaxStripHeight,
        compactMaxBytesPerStrip,
        0.74,
        i + 1,
        false,
      );
      if (!primary || !compact) return null;
      primaryStrips.push(primary);
      compactStrips.push(compact);
    }

    return {
      primaryStrips,
      compactStrips,
      detectedStripCount: primaryStrips.length,
      paperRatio,
    };
  } catch {
    return null;
  } finally {
    releaseCanvasMemory(detectCanvas);
    if (loaded) {
      loaded.cleanup();
      loaded = null;
    }
  }
}

