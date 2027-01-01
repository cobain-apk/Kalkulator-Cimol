import type Tesseract from 'tesseract.js';
import type {OcrResult, PaymentOcrChannel} from '../ocr/ocrContract';
import {
  estimateCanvasBrightness,
  invertCanvasPixels,
  normalizeDarkCanvasIfNeeded,
} from './Canvas/canvasEnhancement';
import {clearAndReleaseCanvas} from './Canvas/canvasLifecycle';
import {
  extractPaymentAmountFromOfflineOcrText,
  extractTikTokRedemptionSalesOnly,
  parseRupiahTokenToInt,
} from './paymentOcrParser';
import {ensurePreparedSalesOcrFile} from './salesOcrCanvas';
import {
  OCR_PSM,
  acquireReusableTesseractWorker,
  encodeRgbaAsPpmBytes,
  releaseReusableTesseractWorker,
  setWorkerParametersCached,
  type OcrPsmMode,
  type TesseractImageInput,
} from './tesseractWorker';

export interface CropRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DetectedOcrWord {
  text: string;
  bbox: {x0: number; y0: number; x1: number; y1: number};
}

export interface DetectedOcrLine {
  text: string;
  bbox: {x0: number; y0: number; x1: number; y1: number};
  words: DetectedOcrWord[];
}

export interface MerchantBcaRoiPlan {
  hariIniRoi: CropRect | null;
  storeCardRoi: CropRect | null;
  mingguIniRoi: CropRect | null;
  leftFallbackRoi: CropRect | null;
}

export interface TikTokRoiPlan {
  redemptionSalesRoi: CropRect | null;
  redemptionValueOnlyRoi: CropRect | null;
  leftFallbackRoi: CropRect | null;
}

export interface PaymentOfflineOcrResult extends OcrResult {
  amount: number;
  usedRoiCrop: boolean;
  roiLabel?: string;
}

const MAX_FULL_LONG_SIDE = 1100;
const MAX_ROI_DIM = 2400;

let paymentWorkerQueue: Promise<unknown> = Promise.resolve();

function canvasToPpmOrCanvas(canvas: HTMLCanvasElement): TesseractImageInput | HTMLCanvasElement {
  try {
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      return encodeRgbaAsPpmBytes(canvas.width, canvas.height, imgData.data);
    }
  } catch {
    // Fallback ke HTMLCanvasElement bila getImageData tidak tersedia
  }
  return canvas;
}

function enqueuePaymentOcrTask<T>(
  task: (worker: Tesseract.Worker) => Promise<T>,
  preAcquiredWorker?: Promise<{worker: Tesseract.Worker; isCached: boolean}>,
): Promise<T> {
  const run = async (): Promise<T> => {
    const {worker, isCached} = preAcquiredWorker
      ? await preAcquiredWorker
      : await acquireReusableTesseractWorker('eng');
    let hadError = false;
    try {
      return await task(worker);
    } catch (err) {
      hadError = true;
      throw err;
    } finally {
      await releaseReusableTesseractWorker(worker, isCached, hadError);
    }
  };
  const next = paymentWorkerQueue.then(run, run);
  paymentWorkerQueue = next.catch(() => undefined);
  return next;
}

function clampRect(
  left: number,
  top: number,
  right: number,
  bottom: number,
  imgW: number,
  imgH: number,
): CropRect | null {
  const l = Math.max(0, Math.min(imgW - 1, Math.round(left)));
  const t = Math.max(0, Math.min(imgH - 1, Math.round(top)));
  const r = Math.max(l, Math.min(imgW, Math.round(right)));
  const b = Math.max(t, Math.min(imgH, Math.round(bottom)));
  const width = r - l;
  const height = b - t;
  if (width < 16 || height < 12) return null;
  return {left: l, top: t, width, height};
}

function findWordBox(
  line: DetectedOcrLine,
  pattern: RegExp,
): {x0: number; y0: number; x1: number; y1: number} | null {
  for (const w of line.words) {
    if (pattern.test(w.text)) {
      return w.bbox;
    }
  }
  return null;
}

/**
 * Compute targeted RGB ROI crop rectangles for Merchant BCA screenshots:
 * - `hariIniRoi`: left card under "Hari ini", strictly stopping left of "Bulan ini"
 * - `storeCardRoi`: upper store card ("CIMOL BOJOT AA ALUN BEKS"), above "Ringkasan Transaksi"
 * - `mingguIniRoi`: tooltip/graph area under "Penjualan Minggu Ini" / "Minggu ini"
 * - `leftFallbackRoi`: geometric left half on portrait phone screenshots if labels failed
 */
export function computeMerchantBcaRois(
  imgW: number,
  imgH: number,
  lines: DetectedOcrLine[],
): MerchantBcaRoiPlan {
  const HARI_INI_LINE_RE =
    /\bhar[il1ı!t]\s*[il1ı!][nm][il1ı!]?\b|\bhar[il1ı!]\s*[il1ı!]n[il1ı!]\b/i;
  const BULAN_INI_LINE_RE =
    /\b[b8]u[il1|][a@]n\s*[il1ı!][nm][il1ı!]?\b|\bbulan\s*ini\b/i;
  const MINGGU_INI_LINE_RE =
    /\b(?:penjualan\s*)?m[il1ı!]nggu\s*[il1ı!][nm][il1ı!]?\b/i;
  const STORE_LINE_RE =
    /\bcimol\s*bojot\b|\balun\s*[-\s]*alun\b|\balun\s*beks?\b/i;
  const RINGKASAN_LINE_RE = /\bringkasan\s*transaksi\b/i;

  const hariLine = lines.find((l) => HARI_INI_LINE_RE.test(l.text)) ?? null;
  const bulanLine = lines.find((l) => BULAN_INI_LINE_RE.test(l.text)) ?? null;
  const mingguLine = lines.find((l) => MINGGU_INI_LINE_RE.test(l.text)) ?? null;
  const storeLine = lines.find((l) => STORE_LINE_RE.test(l.text)) ?? null;
  const ringkasanLine = lines.find((l) => RINGKASAN_LINE_RE.test(l.text)) ?? null;

  let hariIniRoi: CropRect | null = null;
  if (hariLine) {
    const hariWord = findWordBox(hariLine, /^har[il1ı!t]/i) ?? hariLine.bbox;
    let bulanBox: {x0: number; y0: number; x1: number; y1: number} | null = null;
    if (bulanLine) {
      bulanBox = findWordBox(bulanLine, /^[b8]u[il1|][a@]n/i) ?? bulanLine.bbox;
    }

    const left = hariWord.x0 - imgW * 0.06;
    const isSameBandAsBulan =
      bulanBox !== null && Math.abs(bulanBox.y0 - hariWord.y0) < imgH * 0.06;
    const right =
      isSameBandAsBulan && bulanBox && bulanBox.x0 > hariWord.x1 + 10
        ? Math.max(hariWord.x1 + imgW * 0.14, bulanBox.x0 - 8)
        : Math.min(imgW * 0.52, hariWord.x0 + imgW * 0.45);
    const top = hariWord.y0 - imgH * 0.015;
    const defaultBottom = hariWord.y1 + imgH * 0.14;
    const bottom =
      mingguLine && mingguLine.bbox.y0 > hariWord.y1
        ? Math.min(defaultBottom, mingguLine.bbox.y0 - 4)
        : defaultBottom;

    hariIniRoi = clampRect(left, top, right, bottom, imgW, imgH);
  }

  let storeCardRoi: CropRect | null = null;
  if (storeLine) {
    const left = storeLine.bbox.x0 - imgW * 0.06;
    const right = Math.max(storeLine.bbox.x1 + imgW * 0.25, imgW * 0.72);
    const top = storeLine.bbox.y0 - imgH * 0.025;
    const nextSummaryYCandidates = [
      ringkasanLine?.bbox.y0,
      hariLine?.bbox.y0,
      bulanLine?.bbox.y0,
    ].filter((y): y is number => typeof y === 'number' && y > storeLine.bbox.y1);
    const nextHeaderY =
      nextSummaryYCandidates.length > 0 ? Math.min(...nextSummaryYCandidates) : imgH;
    const bottom = Math.min(nextHeaderY - 4, storeLine.bbox.y1 + imgH * 0.17);
    storeCardRoi = clampRect(left, top, right, bottom, imgW, imgH);
  }

  let mingguIniRoi: CropRect | null = null;
  if (mingguLine) {
    const left = Math.max(0, mingguLine.bbox.x0 - imgW * 0.08);
    const top = mingguLine.bbox.y0 - imgH * 0.015;
    const bottom = mingguLine.bbox.y1 + imgH * 0.34;
    mingguIniRoi = clampRect(left, top, imgW, bottom, imgW, imgH);
  }

  const leftFallbackRoi =
    imgH >= imgW * 1.25
      ? clampRect(0, imgH * 0.1, imgW * 0.52, imgH * 0.62, imgW, imgH)
      : null;

  return {hariIniRoi, storeCardRoi, mingguIniRoi, leftFallbackRoi};
}

/**
 * Compute targeted RGB ROI crop rectangles for TikTok Go screenshots:
 * Focuses "Today's redemptions" -> "Redemption sales", strictly excluding right-side
 * "Vouchers redeemed" and bottom itemized unit prices / voucher codes.
 */
export function computeTikTokRois(
  imgW: number,
  imgH: number,
  lines: DetectedOcrLine[],
): TikTokRoiPlan {
  const REDEMPTION_SALES_RE = /\bredempt[il1]on\s*sa[li1]es\b/i;
  const TODAYS_RE = /\btoday['’`]?s\s*redempt[il1]ons?\b/i;
  const VOUCHERS_RE = /\bvouchers?\s*redeemed\b/i;
  const ITEM_BOUNDARY_RE =
    /\b(?:\d+x|voucher\s*(?:code|id|details?)|kode\s*voucher|cimol|redeemed\s+at|recent\s*redemptions|all\s*redemptions)\b/i;

  const salesLine = lines.find((l) => REDEMPTION_SALES_RE.test(l.text)) ?? null;
  const todaysLine = lines.find((l) => TODAYS_RE.test(l.text)) ?? null;
  const vouchersLine = lines.find((l) => VOUCHERS_RE.test(l.text)) ?? null;
  const anchor = salesLine ?? todaysLine;

  let redemptionSalesRoi: CropRect | null = null;
  let redemptionValueOnlyRoi: CropRect | null = null;
  if (anchor) {
    const salesWord =
      findWordBox(anchor, /^redempt[il1]on/i) ??
      findWordBox(anchor, /^today/i) ??
      anchor.bbox;
    const vouchersWord = vouchersLine
      ? (findWordBox(vouchersLine, /^vouchers?/i) ?? vouchersLine.bbox)
      : null;

    const itemLine = lines.find(
      (l) => l.bbox.y0 > salesWord.y1 && ITEM_BOUNDARY_RE.test(l.text),
    );

    // Selalu mulai dari left = 0 agar digit awal nominal (mis. "Rp14" pada Rp146.100) tidak terpotong
    const left = 0;
    const sameBandVouchers =
      vouchersWord !== null && Math.abs(vouchersWord.y0 - salesWord.y0) < imgH * 0.08;
    const right =
      sameBandVouchers && vouchersWord && vouchersWord.x0 > imgW * 0.38
        ? Math.max(salesWord.x1 + imgW * 0.16, vouchersWord.x0 - 4)
        : Math.max(salesWord.x1 + imgW * 0.16, imgW * 0.62);

    const headerTop =
      todaysLine && Math.abs(salesWord.y0 - todaysLine.bbox.y1) < imgH * 0.08
        ? Math.min(todaysLine.bbox.y0, salesWord.y0)
        : salesWord.y0;
    const top = headerTop - imgH * 0.02;
    const defaultBottom = salesWord.y1 + imgH * 0.18;
    const bottom = itemLine
      ? Math.min(defaultBottom, itemLine.bbox.y0 - 4)
      : defaultBottom;

    redemptionSalesRoi = clampRect(left, top, right, bottom, imgW, imgH);

    // Strip terpisah tepat di bawah label "Redemption sales" agar font nominal besar dibaca mandiri
    const valueTop = Math.max(0, salesWord.y1 - 2);
    redemptionValueOnlyRoi = clampRect(left, valueTop, right, bottom, imgW, imgH);
  }

  const leftFallbackRoi =
    imgH >= imgW * 1.25
      ? clampRect(0, imgH * 0.12, imgW * 0.62, imgH * 0.45, imgW, imgH)
      : null;

  return {redemptionSalesRoi, redemptionValueOnlyRoi, leftFallbackRoi};
}

function computeGoFoodRoi(
  imgW: number,
  imgH: number,
  lines: DetectedOcrLine[],
): CropRect | null {
  const HEADER_RE =
    /\b(?:total\s*(?:penjualan|pendapatan|omset|sales)|penjualan\s*hari\s*ini|hari\s*ini|today['’`]?s?\s*sales|net\s*sales|gross\s*sales|pendapatan\s*bersih)\b/i;
  const headerLine = lines.find((l) => HEADER_RE.test(l.text));
  if (!headerLine) return null;

  const left = headerLine.bbox.x0 - imgW * 0.08;
  const right = imgW;
  const top = headerLine.bbox.y0 - imgH * 0.02;
  const bottom = headerLine.bbox.y1 + imgH * 0.18;
  return clampRect(left, top, right, bottom, imgW, imgH);
}

function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('File gambar rusak atau tidak dapat diproses.'));
    };
    img.src = objectUrl;
  });
}

function createRgbScaledCanvas(
  img: HTMLImageElement,
  maxLongSide = MAX_FULL_LONG_SIDE,
): HTMLCanvasElement {
  const naturalW = Math.max(1, img.naturalWidth || img.width);
  const naturalH = Math.max(1, img.naturalHeight || img.height);
  const longest = Math.max(naturalW, naturalH);
  const scale = longest > maxLongSide ? maxLongSide / longest : 1;
  const width = Math.max(1, Math.round(naturalW * scale));
  const height = Math.max(1, Math.round(naturalH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    clearAndReleaseCanvas(canvas);
    throw new Error('Browser tidak mendukung pemrosesan kanvas untuk OCR offline.');
  }
  // Pertahankan warna RGB penuh (tanpa konversi hitam-putih / grayscale)
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  return canvas;
}

export function getRgbCanvasBrightness(canvas: HTMLCanvasElement): number {
  return estimateCanvasBrightness(canvas);
}

export function invertRgbCanvasColors(canvas: HTMLCanvasElement): boolean {
  return invertCanvasPixels(canvas);
}

function cropRgbRoiCanvas(
  sourceCanvas: HTMLCanvasElement,
  rect: CropRect,
  upscale = 2.4,
): HTMLCanvasElement {
  const safeW = Math.max(1, Math.round(rect.width));
  const safeH = Math.max(1, Math.round(rect.height));
  let targetW = Math.round(safeW * upscale);
  let targetH = Math.round(safeH * upscale);
  if (targetW > MAX_ROI_DIM) {
    const r = MAX_ROI_DIM / targetW;
    targetW = MAX_ROI_DIM;
    targetH = Math.max(1, Math.round(targetH * r));
  }
  if (targetH > MAX_ROI_DIM) {
    const r = MAX_ROI_DIM / targetH;
    targetH = MAX_ROI_DIM;
    targetW = Math.max(1, Math.round(targetW * r));
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    clearAndReleaseCanvas(canvas);
    throw new Error('Gagal membuat kanvas area target OCR.');
  }
  // Crop RGB warna asli dengan pembesaran halus agar digit UI tajam tanpa mengubah ke hitam-putih
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(
    sourceCanvas,
    rect.left,
    rect.top,
    safeW,
    safeH,
    0,
    0,
    targetW,
    targetH,
  );
  return canvas;
}

function collectLinesFromPage(page?: Tesseract.Page | null): DetectedOcrLine[] {
  const lines: DetectedOcrLine[] = [];
  if (!page?.blocks) return lines;
  for (const block of page.blocks) {
    for (const para of block.paragraphs ?? []) {
      for (const line of para.lines ?? []) {
        const text = (line.text ?? '').trim();
        if (!text) continue;
        const words: DetectedOcrWord[] = (line.words ?? [])
          .filter((w) => (w.text ?? '').trim().length > 0)
          .map((w) => ({
            text: w.text.trim(),
            bbox: {...w.bbox},
          }));
        lines.push({
          text,
          bbox: {...line.bbox},
          words,
        });
      }
    }
  }
  return lines;
}

async function recognizeRoiText(
  worker: Tesseract.Worker,
  baseCanvas: HTMLCanvasElement,
  rect: CropRect,
  psm: OcrPsmMode = OCR_PSM.AUTO,
  upscale = 2.8,
): Promise<string> {
  const roiCanvas = cropRgbRoiCanvas(baseCanvas, rect, upscale);
  let recognizeInput: TesseractImageInput | HTMLCanvasElement = roiCanvas;
  try {
    recognizeInput = canvasToPpmOrCanvas(roiCanvas);
  } finally {
    if (recognizeInput instanceof Uint8Array) {
      clearAndReleaseCanvas(roiCanvas);
    }
  }
  try {
    await setWorkerParametersCached(worker, {
      tessedit_pageseg_mode: psm,
      preserve_interword_spaces: '1',
    });
    const res = await worker.recognize(recognizeInput, {}, {text: true});
    return (res?.data?.text ?? '').trim();
  } finally {
    if (!(recognizeInput instanceof Uint8Array)) {
      clearAndReleaseCanvas(roiCanvas);
    }
  }
}

function isExplicitZeroInRoiText(roiText: string): boolean {
  const matches = roiText.match(/(?:rp|idr)\.?\s*[0oO](?:[.,][0oO]{1,2})?\b/gi);
  if (!matches || matches.length === 0) return false;
  for (const tok of matches) {
    const parsed = parseRupiahTokenToInt(tok, true);
    if (parsed === 0) return true;
  }
  return false;
}

/**
 * Jalankan Offline OCR Tesseract berbasis pemotongan blok/area target (crop/ROI)
 * khusus untuk kartu pembayaran (QR BCA, TikTok Go, GoFood), 100% offline.
 */
export async function runOfflinePaymentOcrWithRoi(
  file: File,
  channel: PaymentOcrChannel,
): Promise<PaymentOfflineOcrResult> {
  const preparedFile = await ensurePreparedSalesOcrFile(file);
  const img = await loadImageFromFile(preparedFile);
  let fullCanvas: HTMLCanvasElement;
  try {
    fullCanvas = createRgbScaledCanvas(img, MAX_FULL_LONG_SIDE);
    normalizeDarkCanvasIfNeeded(fullCanvas, 105);
  } finally {
    img.src = '';
  }

  try {
    return await enqueuePaymentOcrTask(async (worker) => {
      // Pass 1: Baca layout penuh tanpa pemotongan 3 kolom agar bounding box akurat
      await setWorkerParametersCached(worker, {
        tessedit_pageseg_mode: OCR_PSM.AUTO,
        preserve_interword_spaces: '1',
      });
      const fullRes = await worker.recognize(
        canvasToPpmOrCanvas(fullCanvas),
        {},
        {text: true, blocks: true},
      );
      const fullText = (fullRes?.data?.text ?? '').trim();
      const lines = collectLinesFromPage(fullRes?.data);
      const imgW = fullCanvas.width;
      const imgH = fullCanvas.height;

      if (channel === 'bca') {
        const rois = computeMerchantBcaRois(imgW, imgH, lines);
        let hariIniExplicitZero = false;
        let roiTexts: string[] = [];

        // 1. Crop khusus blok "Hari ini" (secara fisik di kiri label "Bulan ini")
        if (rois.hariIniRoi) {
          const hariText = await recognizeRoiText(worker, fullCanvas, rois.hariIniRoi);
          if (hariText) roiTexts.push(hariText);
          const hariAmt = extractPaymentAmountFromOfflineOcrText(hariText, 'bca');
          if (hariAmt > 0) {
            return {
              rawText: hariText,
              engine: 'offline',
              amount: hariAmt,
              usedRoiCrop: true,
              roiLabel: 'bca-hari-ini',
            };
          }
          if (isExplicitZeroInRoiText(hariText)) {
            hariIniExplicitZero = true;
          }
        }

        // 2. Crop blok kartu toko "CIMOL BOJOT AA ALUN BEKS" (bila Hari ini tidak eksplisit Rp 0,00)
        let storeCardAmt = 0;
        if (rois.storeCardRoi) {
          const storeText = await recognizeRoiText(worker, fullCanvas, rois.storeCardRoi);
          if (storeText) roiTexts.push(storeText);
          storeCardAmt = extractPaymentAmountFromOfflineOcrText(storeText, 'bca');
          if (!hariIniExplicitZero && storeCardAmt > 0) {
            return {
              rawText: storeText,
              engine: 'offline',
              amount: storeCardAmt,
              usedRoiCrop: true,
              roiLabel: 'bca-store-card',
            };
          }
        }

        // 3. Jika "Hari ini" 0/0,00 atau tidak terbaca -> crop blok tooltip grafik "Penjualan Minggu Ini" / "Minggu ini"
        if (rois.mingguIniRoi) {
          const mingguText = await recognizeRoiText(worker, fullCanvas, rois.mingguIniRoi);
          if (mingguText) roiTexts.push(mingguText);
          const mingguAmt = extractPaymentAmountFromOfflineOcrText(mingguText, 'bca');
          if (mingguAmt > 0) {
            return {
              rawText: mingguText,
              engine: 'offline',
              amount: mingguAmt,
              usedRoiCrop: true,
              roiLabel: 'bca-minggu-ini',
            };
          }
        }

        // 4. Fallback ke kartu toko bila "Hari ini" Rp 0,00 & tidak ada tooltip Minggu Ini
        if (storeCardAmt > 0) {
          return {
            rawText: roiTexts.join('\n') || fullText,
            engine: 'offline',
            amount: storeCardAmt,
            usedRoiCrop: true,
            roiLabel: 'bca-store-fallback',
          };
        }

        // 5. Geometric left-half crop (membuang kolom kanan "Bulan ini" pada layar HP portrait)
        if (rois.leftFallbackRoi) {
          const leftText = await recognizeRoiText(worker, fullCanvas, rois.leftFallbackRoi);
          if (leftText) roiTexts.push(leftText);
          const leftAmt = extractPaymentAmountFromOfflineOcrText(leftText, 'bca');
          if (leftAmt > 0) {
            return {
              rawText: leftText,
              engine: 'offline',
              amount: leftAmt,
              usedRoiCrop: true,
              roiLabel: 'bca-left-zone',
            };
          }
        }

        // 6. Final full-text safe fallback (tetap memblokir "Bulan ini")
        const fullAmt = extractPaymentAmountFromOfflineOcrText(fullText, 'bca');
        return {
          rawText: fullText || roiTexts.join('\n'),
          engine: 'offline',
          amount: fullAmt,
          usedRoiCrop: false,
          roiLabel: 'bca-full-fallback',
        };
      }

      if (channel === 'tiktok') {
        const rois = computeTikTokRois(imgW, imgH, lines);
        const fullSectionAmt = extractTikTokRedemptionSalesOnly(fullText);
        const candidates: Array<{amount: number; rawText: string; roiLabel: string; usedRoiCrop: boolean}> = [];

        if (fullSectionAmt > 0) {
          candidates.push({
            amount: fullSectionAmt,
            rawText: fullText,
            roiLabel: 'tiktok-full-section',
            usedRoiCrop: false,
          });
        }

        if (rois.redemptionSalesRoi) {
          const salesText = await recognizeRoiText(
            worker,
            fullCanvas,
            rois.redemptionSalesRoi,
            OCR_PSM.AUTO,
            3.0,
          );
          const salesAmt = extractPaymentAmountFromOfflineOcrText(salesText, 'tiktok');
          if (salesAmt > 0) {
            candidates.push({
              amount: salesAmt,
              rawText: salesText,
              roiLabel: 'tiktok-redemption-sales',
              usedRoiCrop: true,
            });
          }
        }

        if (rois.redemptionValueOnlyRoi) {
          const valText = await recognizeRoiText(
            worker,
            fullCanvas,
            rois.redemptionValueOnlyRoi,
            OCR_PSM.SINGLE_BLOCK,
            3.0,
          );
          const valAmt = extractPaymentAmountFromOfflineOcrText(valText, 'tiktok');
          if (valAmt > 0) {
            candidates.push({
              amount: valAmt,
              rawText: valText,
              roiLabel: 'tiktok-redemption-value',
              usedRoiCrop: true,
            });
          }
        }

        if (candidates.length > 0) {
          // Semua kandidat berasal ketat dari area "Redemption sales";
          // pilih nilai terbesar yang paling utuh agar pemotongan digit awal (mis. 146.100 -> 16.100) tertolak.
          candidates.sort((a, b) => {
            if (b.amount !== a.amount) return b.amount - a.amount;
            return Number(b.usedRoiCrop) - Number(a.usedRoiCrop);
          });
          const winner = candidates[0];
          return {
            rawText: winner.rawText,
            engine: 'offline',
            amount: winner.amount,
            usedRoiCrop: winner.usedRoiCrop,
            roiLabel: winner.roiLabel,
          };
        }

        if (rois.leftFallbackRoi) {
          const leftText = await recognizeRoiText(
            worker,
            fullCanvas,
            rois.leftFallbackRoi,
            OCR_PSM.AUTO,
            2.8,
          );
          const leftAmt = extractPaymentAmountFromOfflineOcrText(leftText, 'tiktok');
          if (leftAmt > 0) {
            return {
              rawText: leftText,
              engine: 'offline',
              amount: leftAmt,
              usedRoiCrop: true,
              roiLabel: 'tiktok-left-zone',
            };
          }
        }

        const fullAmt = extractPaymentAmountFromOfflineOcrText(fullText, 'tiktok');
        return {
          rawText: fullText,
          engine: 'offline',
          amount: fullAmt,
          usedRoiCrop: false,
          roiLabel: 'tiktok-full-fallback',
        };
      }

      // GoFood / GoBiz
      const gofoodRoi = computeGoFoodRoi(imgW, imgH, lines);
      if (gofoodRoi) {
        const roiText = await recognizeRoiText(worker, fullCanvas, gofoodRoi);
        const roiAmt = extractPaymentAmountFromOfflineOcrText(roiText, 'gofood');
        if (roiAmt > 0) {
          return {
            rawText: roiText,
            engine: 'offline',
            amount: roiAmt,
            usedRoiCrop: true,
            roiLabel: 'gofood-summary',
          };
        }
      }

      const fullAmt = extractPaymentAmountFromOfflineOcrText(fullText, 'gofood');
      return {
        rawText: fullText,
        engine: 'offline',
        amount: fullAmt,
        usedRoiCrop: false,
        roiLabel: 'gofood-full-fallback',
      };
    });
  } finally {
    clearAndReleaseCanvas(fullCanvas);
  }
}
