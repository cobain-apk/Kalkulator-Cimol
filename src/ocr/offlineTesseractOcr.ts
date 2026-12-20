// @LOCKED-MODULE: DO NOT MODIFY, MERGE, OR REFACTOR THIS FILE.
// FORBIDDEN IMPORTS: @google/genai
import {PSM, createWorker} from 'tesseract.js';
import type Tesseract from 'tesseract.js';
import type {OcrResult} from './ocrContract';
import {resolveTesseractAssetBase} from '../utils/apiConfig';

const MAX_CANVAS_DIM = 8192;
const MAX_CANVAS_PIXELS = 16_000_000;

let singletonWorker: Tesseract.Worker | null = null;
let singletonWorkerPromise: Promise<Tesseract.Worker> | null = null;
let workerQueue: Promise<unknown> = Promise.resolve();
let activeWorkerUsers = 0;

async function acquireSalesTesseractWorker(): Promise<Tesseract.Worker> {
  activeWorkerUsers++;
  if (singletonWorker) {
    return singletonWorker;
  }
  if (!singletonWorkerPromise) {
    const tesseractBase = resolveTesseractAssetBase();
    singletonWorkerPromise = createWorker('eng', 1, {
      workerPath: `${tesseractBase}/worker.min.js`,
      corePath: tesseractBase,
      langPath: tesseractBase,
      workerBlobURL: false,
    })
      .then((worker) => {
        singletonWorker = worker;
        singletonWorkerPromise = null;
        return worker;
      })
      .catch((err) => {
        activeWorkerUsers = Math.max(0, activeWorkerUsers - 1);
        singletonWorkerPromise = null;
        throw err;
      });
  }
  return singletonWorkerPromise;
}

export async function terminateOfflineTesseractWorker(): Promise<void> {
  activeWorkerUsers = 0;
  singletonWorkerPromise = null;
  if (singletonWorker) {
    const workerToClose = singletonWorker;
    singletonWorker = null;
    try {
      await workerToClose.terminate();
    } catch {
      // Ignore
    }
  }
}

function enqueueWorkerTask<T>(task: (worker: Tesseract.Worker) => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    const worker = await acquireSalesTesseractWorker();
    try {
      return await task(worker);
    } finally {
      activeWorkerUsers = Math.max(0, activeWorkerUsers - 1);
      if (activeWorkerUsers === 0) {
        singletonWorker = null;
        singletonWorkerPromise = null;
        try {
          await worker.terminate();
        } catch {
          // Ignore
        }
      }
    }
  };
  const next = workerQueue.then(run, run);
  workerQueue = next.catch(() => undefined);
  return next;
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

function preprocessCanvasForTesseract(
  sourceCanvas: HTMLCanvasElement,
): HTMLCanvasElement {
  const srcW = Math.max(1, sourceCanvas.width);
  const srcH = Math.max(1, sourceCanvas.height);
  let targetW = srcW * 2;
  let targetH = srcH * 2;

  if (targetW > MAX_CANVAS_DIM) {
    const ratio = MAX_CANVAS_DIM / targetW;
    targetW = MAX_CANVAS_DIM;
    targetH = Math.max(1, Math.round(targetH * ratio));
  }
  if (targetH > MAX_CANVAS_DIM) {
    const ratio = MAX_CANVAS_DIM / targetH;
    targetH = MAX_CANVAS_DIM;
    targetW = Math.max(1, Math.round(targetW * ratio));
  }
  if (targetW * targetH > MAX_CANVAS_PIXELS) {
    const ratio = Math.sqrt(MAX_CANVAS_PIXELS / (targetW * targetH));
    targetW = Math.max(1, Math.round(targetW * ratio));
    targetH = Math.max(1, Math.round(targetH * ratio));
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    throw new Error('Browser tidak mendukung pemrosesan kanvas untuk OCR offline.');
  }

  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(sourceCanvas, 0, 0, targetW, targetH);

  try {
    const imgData = ctx.getImageData(0, 0, targetW, targetH);
    const data = imgData.data;
    const totalPixels = targetW * targetH;
    const grayBuf = new Uint8Array(totalPixels);
    let brightnessSum = 0;
    let brightPixels = 0;
    for (let p = 0, i = 0; p < totalPixels; p++, i += 4) {
      const gray = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      grayBuf[p] = gray;
      brightnessSum += gray;
      if (gray > 165) brightPixels++;
    }

    const meanBrightness = brightnessSum / Math.max(1, totalPixels);
    const brightPixelFraction = brightPixels / Math.max(1, totalPixels);
    if (meanBrightness < 110 && brightPixelFraction < 0.22) {
      for (let p = 0; p < totalPixels; p++) {
        grayBuf[p] = 255 - grayBuf[p];
      }
    }

    const integral = new Uint32Array(totalPixels);
    for (let y = 0; y < targetH; y++) {
      let rowSum = 0;
      const rowOffset = y * targetW;
      for (let x = 0; x < targetW; x++) {
        const idx = rowOffset + x;
        rowSum += grayBuf[idx];
        integral[idx] = y > 0 ? integral[idx - targetW] + rowSum : rowSum;
      }
    }

    const radius = Math.max(14, Math.min(36, Math.round(targetW / 48)));
    const sensitivityFactor = 0.88;

    for (let y = 0; y < targetH; y++) {
      const y1 = Math.max(0, y - radius);
      const y2 = Math.min(targetH - 1, y + radius);
      const rowOffset = y * targetW;

      for (let x = 0; x < targetW; x++) {
        const x1 = Math.max(0, x - radius);
        const x2 = Math.min(targetW - 1, x + radius);
        const area = (x2 - x1 + 1) * (y2 - y1 + 1);

        const br = integral[y2 * targetW + x2];
        const tr = y1 > 0 ? integral[(y1 - 1) * targetW + x2] : 0;
        const bl = x1 > 0 ? integral[y2 * targetW + (x1 - 1)] : 0;
        const tl = x1 > 0 && y1 > 0 ? integral[(y1 - 1) * targetW + (x1 - 1)] : 0;

        const localSum = br - tr - bl + tl;
        const localMean = localSum / area;
        const g = grayBuf[rowOffset + x];

        const isForeground =
          g < 65 || (g < 228 && g < localMean * sensitivityFactor);
        const bin = isForeground ? 0 : 255;

        const pxOffset = (rowOffset + x) * 4;
        data[pxOffset] = bin;
        data[pxOffset + 1] = bin;
        data[pxOffset + 2] = bin;
        data[pxOffset + 3] = 255;
      }
    }

    ctx.putImageData(imgData, 0, 0);
  } catch {
    // Ignore
  }

  return canvas;
}

function autoCropWhitePaperFromCanvas(sourceCanvas: HTMLCanvasElement): HTMLCanvasElement {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  const ctx = sourceCanvas.getContext('2d');
  if (!ctx || w < 30 || h < 30) return sourceCanvas;

  let rgba: Uint8ClampedArray;
  try {
    rgba = ctx.getImageData(0, 0, w, h).data;
  } catch {
    return sourceCanvas;
  }

  let minX = w;
  let maxX = 0;
  let minY = h;
  let maxY = 0;
  let found = false;

  for (let y = 0; y < h; y++) {
    const rowOffset = y * w;
    for (let x = 0; x < w; x++) {
      const i = (rowOffset + x) * 4;
      const r = rgba[i];
      const g = rgba[i + 1];
      const b = rgba[i + 2];
      if (r > 175 && g > 175 && b > 175) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        found = true;
      }
    }
  }

  if (!found || maxX <= minX || maxY <= minY) {
    return sourceCanvas;
  }

  const leftPad = 25; // Margin kiri minimal +25px
  const rightPad = 14;
  const yPad = 12;
  const cropX0 = Math.max(0, minX - leftPad);
  const cropY0 = Math.max(0, minY - yPad);
  const cropX1 = Math.min(w, maxX + rightPad);
  const cropY1 = Math.min(h, maxY + yPad);
  const cropW = Math.max(1, cropX1 - cropX0);
  const cropH = Math.max(1, cropY1 - cropY0);

  if (cropW < 20 || cropH < 20) return sourceCanvas;

  const cropped = document.createElement('canvas');
  cropped.width = cropW;
  cropped.height = cropH;
  const cCtx = cropped.getContext('2d');
  if (!cCtx) {
    cropped.width = 0;
    cropped.height = 0;
    return sourceCanvas;
  }
  cCtx.fillStyle = '#FFFFFF';
  cCtx.fillRect(0, 0, cropW, cropH);
  cCtx.drawImage(sourceCanvas, cropX0, cropY0, cropW, cropH, 0, 0, cropW, cropH);
  return cropped;
}

export function splitReceiptPaperColumns(sourceCanvas: HTMLCanvasElement): HTMLCanvasElement[] {
  const srcW = Math.max(1, sourceCanvas.width);
  const srcH = Math.max(1, sourceCanvas.height);
  if (srcW < 80 || srcH < 60) {
    return [sourceCanvas];
  }

  const srcCtx = sourceCanvas.getContext('2d');
  if (!srcCtx) {
    return [sourceCanvas];
  }

  let rgba: Uint8ClampedArray;
  try {
    rgba = srcCtx.getImageData(0, 0, srcW, srcH).data;
  } catch {
    return [sourceCanvas];
  }

  const totalPixels = srcW * srcH;
  const whiteMask = new Uint8Array(totalPixels);
  const darkMask = new Uint8Array(totalPixels);
  for (let p = 0, i = 0; p < totalPixels; p++, i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
    const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
    if (r > 205 && g > 205 && b > 205 && maxC - minC < 22) {
      whiteMask[p] = 1;
    } else if (0.299 * r + 0.587 * g + 0.114 * b < 145) {
      darkMask[p] = 1;
    }
  }

  const rawRatio = new Float32Array(srcW);
  const inkRatio = new Float32Array(srcW);
  for (let x = 0; x < srcW; x++) {
    let whiteCount = 0;
    let darkCount = 0;
    for (let y = 0; y < srcH; y++) {
      const idx = y * srcW + x;
      whiteCount += whiteMask[idx];
      darkCount += darkMask[idx];
    }
    rawRatio[x] = whiteCount / srcH;
    inkRatio[x] = darkCount / srcH;
  }

  const whiteRatio = new Float32Array(srcW);
  for (let x = 0; x < srcW; x++) {
    const k0 = Math.max(0, x - 2);
    const k1 = Math.min(srcW - 1, x + 2);
    let sum = 0;
    for (let k = k0; k <= k1; k++) {
      sum += rawRatio[k];
    }
    whiteRatio[x] = sum / (k1 - k0 + 1);
  }

  const intervals: Array<{x0: number; x1: number}> = [];
  const minIntervalW = Math.max(3, Math.round(srcW * 0.02));
  let inPaper = false;
  let curX0 = 0;

  for (let x = 0; x < srcW; x++) {
    if (whiteRatio[x] > 0.18) {
      if (!inPaper) {
        inPaper = true;
        curX0 = x;
      }
    } else if (inPaper) {
      inPaper = false;
      if (x - curX0 >= minIntervalW) {
        intervals.push({x0: curX0, x1: x - 1});
      }
    }
  }
  if (inPaper && srcW - curX0 >= minIntervalW) {
    intervals.push({x0: curX0, x1: srcW - 1});
  }

  if (intervals.length === 0) {
    return [sourceCanvas];
  }

  const outerLeft = intervals[0].x0;
  const outerRight = intervals[intervals.length - 1].x1;
  const paperSpan = outerRight - outerLeft + 1;
  if (paperSpan < srcW * 0.1) {
    return [sourceCanvas];
  }

  const targetSplit1 = Math.round(outerLeft + paperSpan * 0.33);
  const targetSplit2 = Math.round(outerLeft + paperSpan * 0.70);
  const searchWindow = Math.max(10, Math.round(paperSpan * 0.15));

  const findBestValleyOrGutter = (targetX: number): {center: number; hasDarkGap: boolean} => {
    const s0 = Math.max(outerLeft + 15, targetX - searchWindow);
    const s1 = Math.min(outerRight - 15, targetX + searchWindow);
    let minWhiteVal = 999;
    let minInkVal = 999;
    const avgInks = new Float32Array(srcW);

    for (let x = s0; x <= s1; x++) {
      if (whiteRatio[x] < minWhiteVal) {
        minWhiteVal = whiteRatio[x];
      }
      const w0 = Math.max(s0, x - 2);
      const w1 = Math.min(s1, x + 2);
      let inkSum = 0;
      for (let k = w0; k <= w1; k++) {
        inkSum += inkRatio[k];
      }
      const avgInk = inkSum / (w1 - w0 + 1);
      avgInks[x] = avgInk;
      if (avgInk < minInkVal) {
        minInkVal = avgInk;
      }
    }

    const pickWidestPlateauMid = (scoreAt: (x: number) => number, threshold: number): number => {
      let bestStart = targetX;
      let bestEnd = targetX;
      let bestLen = -1;
      let curStart = -1;
      for (let x = s0; x <= s1; x++) {
        if (scoreAt(x) <= threshold) {
          if (curStart === -1) curStart = x;
        } else if (curStart !== -1) {
          const len = x - 1 - curStart;
          if (len > bestLen) {
            bestLen = len;
            bestStart = curStart;
            bestEnd = x - 1;
          }
          curStart = -1;
        }
      }
      if (curStart !== -1) {
        const len = s1 - curStart;
        if (len > bestLen) {
          bestStart = curStart;
          bestEnd = s1;
        }
      }
      return Math.round((bestStart + bestEnd) / 2);
    };

    if (minWhiteVal < 0.42) {
      return {center: pickWidestPlateauMid((x) => whiteRatio[x], minWhiteVal + 0.04), hasDarkGap: true};
    }
    return {center: pickWidestPlateauMid((x) => avgInks[x], minInkVal + 0.006), hasDarkGap: false};
  };

  const splitInfo1 = findBestValleyOrGutter(targetSplit1);
  const splitInfo2 = findBestValleyOrGutter(targetSplit2);

  let v1 = Math.min(splitInfo1.center, splitInfo2.center);
  let v2 = Math.max(splitInfo1.center, splitInfo2.center);
  if (v2 - v1 < paperSpan * 0.2) {
    v1 = Math.round(outerLeft + paperSpan * 0.33);
    v2 = Math.round(outerLeft + paperSpan * 0.70);
  }

  const isTextInkColumn = (x: number): boolean =>
    whiteRatio[x] > 0.25 && inkRatio[x] > 0.015;

  const refineBoundaryPair = (
    valleyX: number,
    minBound: number,
    maxBound: number,
  ): {prevColEnd: number; nextColStart: number} => {
    const scanLeft = Math.max(minBound, valleyX - Math.round(paperSpan * 0.08));
    const scanRight = Math.min(maxBound, valleyX + Math.round(paperSpan * 0.08));

    let leftInkEnd = valleyX;
    for (let x = valleyX; x >= scanLeft; x--) {
      if (isTextInkColumn(x)) {
        leftInkEnd = x;
        break;
      }
    }

    let rightInkStart = valleyX;
    for (let x = valleyX; x <= scanRight; x++) {
      if (isTextInkColumn(x)) {
        rightInkStart = x;
        break;
      }
    }

    const leftPadTarget = 28; // Margin kiri +28px (>= +25px)
    const rightMargin = 8;
    let prevColEnd = valleyX;
    let nextColStart = Math.max(0, valleyX - leftPadTarget);

    if (rightInkStart > leftInkEnd + 4) {
      nextColStart = Math.max(leftInkEnd + 3, rightInkStart - leftPadTarget);
      prevColEnd = Math.min(rightInkStart - 4, leftInkEnd + rightMargin);
      if (prevColEnd < leftInkEnd + 2) {
        prevColEnd = Math.min(rightInkStart - 2, Math.round((leftInkEnd + rightInkStart) / 2));
      }
    }

    return {
      prevColEnd: Math.max(minBound + 20, Math.min(maxBound - 20, prevColEnd)),
      nextColStart: Math.max(minBound + 10, Math.min(maxBound - 20, nextColStart)),
    };
  };

  const b1 = refineBoundaryPair(v1, outerLeft, v2);
  const b2 = refineBoundaryPair(v2, v1, outerRight);
  const outerLeftPad = Math.max(25, Math.round(paperSpan * 0.03));
  const outerRightPad = Math.max(14, Math.round(paperSpan * 0.015));

  const stripRanges: Array<{x0: number; x1: number}> = [
    {x0: Math.max(0, outerLeft - outerLeftPad), x1: b1.prevColEnd},
    {x0: b1.nextColStart, x1: b2.prevColEnd},
    {x0: b2.nextColStart, x1: Math.min(srcW, outerRight + outerRightPad)},
  ];

  const croppedCanvases: HTMLCanvasElement[] = [];
  for (const range of stripRanges) {
    const segX0 = Math.max(0, range.x0);
    const segX1 = Math.min(srcW, range.x1);
    const segW = segX1 - segX0;
    if (segW < 24) continue;

    const stripCanvas = document.createElement('canvas');
    stripCanvas.width = segW;
    stripCanvas.height = srcH;
    const stripCtx = stripCanvas.getContext('2d');
    if (!stripCtx) {
      stripCanvas.width = 0;
      stripCanvas.height = 0;
      continue;
    }
    stripCtx.fillStyle = '#FFFFFF';
    stripCtx.fillRect(0, 0, segW, srcH);
    stripCtx.drawImage(sourceCanvas, segX0, 0, segW, srcH, 0, 0, segW, srcH);
    croppedCanvases.push(stripCanvas);
  }

  return croppedCanvases.length === 3 ? croppedCanvases : [sourceCanvas];
}

function canvasToBlobAsync(canvas: HTMLCanvasElement): Promise<Blob | null> {
  if (typeof canvas.toBlob !== 'function') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), 'image/png');
    } catch {
      resolve(null);
    }
  });
}

function fixOfflineBrokenText(text: string): string {
  if (!text) return '';
  let fixed = text;
  // (b) normalisasi teks patah:
  // "CIHOL BO" + "JOT PORST BESAR" -> "CIMOL BOJOT PORSI BESAR"
  // "MOL MD" + "IA PORST BESAR" -> "CIMOL MOZZA PORSI BESAR"
  fixed = fixed.replace(
    /\b(?:cihol|cimol)\s+bo\s*\n+\s*jot\s+porst?\s*besar\b/gi,
    'CIMOL BOJOT PORSI BESAR',
  );
  fixed = fixed.replace(
    /\b(?:cihol|cimol)\s+bojot\s+porst?\s*besar\b/gi,
    'CIMOL BOJOT PORSI BESAR',
  );
  fixed = fixed.replace(
    /\b(?:mol\s+md|cimol\s+mo)\s*\n+\s*(?:ia|za)\s+porst?\s*besar\b/gi,
    'CIMOL MOZZA PORSI BESAR',
  );
  fixed = fixed.replace(
    /\bcimol\s+mozza\s+porst?\s*besar\b/gi,
    'CIMOL MOZZA PORSI BESAR',
  );
  return fixed;
}

export async function runOfflineTesseractOcr(file: File): Promise<OcrResult> {
  const img = await loadImageFromFile(file);
  const srcW = Math.max(1, img.naturalWidth || img.width);
  const srcH = Math.max(1, img.naturalHeight || img.height);
  const baseCanvas = document.createElement('canvas');
  baseCanvas.width = srcW;
  baseCanvas.height = srcH;
  const baseCtx = baseCanvas.getContext('2d');
  if (!baseCtx) {
    baseCanvas.width = 0;
    baseCanvas.height = 0;
    throw new Error('Browser tidak mendukung pemrosesan kanvas untuk OCR offline.');
  }
  baseCtx.fillStyle = '#FFFFFF';
  baseCtx.fillRect(0, 0, srcW, srcH);
  baseCtx.drawImage(img, 0, 0, srcW, srcH);

  let stripCanvases: HTMLCanvasElement[] = [baseCanvas];
  const createdObjectUrls: string[] = [];

  try {
    stripCanvases = splitReceiptPaperColumns(baseCanvas);

    const texts = await enqueueWorkerTask(async (worker) => {
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
        preserve_interword_spaces: '1',
      });

      const out: string[] = [];
      for (const stripCanvas of stripCanvases) {
        let croppedCanvas: HTMLCanvasElement | null = null;
        let processedCanvas: HTMLCanvasElement | null = null;
        let recognitionObjectUrl: string | null = null;
        try {
          croppedCanvas = autoCropWhitePaperFromCanvas(stripCanvas);
          processedCanvas = preprocessCanvasForTesseract(croppedCanvas);
          if (croppedCanvas !== stripCanvas && croppedCanvas !== baseCanvas) {
            croppedCanvas.width = 0;
            croppedCanvas.height = 0;
            croppedCanvas = null;
          }
          const stripBlob = await canvasToBlobAsync(processedCanvas);
          if (stripBlob) {
            recognitionObjectUrl = URL.createObjectURL(stripBlob);
            createdObjectUrls.push(recognitionObjectUrl);
          }
          const result = await worker.recognize(
            recognitionObjectUrl ?? processedCanvas,
            {},
            {text: true},
          );
          const textPart = (result?.data?.text ?? '').trim();
          if (textPart) {
            out.push(textPart);
          }
        } finally {
          if (recognitionObjectUrl) {
            URL.revokeObjectURL(recognitionObjectUrl);
          }
          if (croppedCanvas && croppedCanvas !== stripCanvas && croppedCanvas !== baseCanvas) {
            croppedCanvas.width = 0;
            croppedCanvas.height = 0;
            croppedCanvas = null;
          }
          if (processedCanvas) {
            processedCanvas.width = 0;
            processedCanvas.height = 0;
            processedCanvas = null;
          }
          if (stripCanvas !== baseCanvas) {
            stripCanvas.width = 0;
            stripCanvas.height = 0;
          }
        }
      }
      return out;
    });

    let rawCombined = '';
    if (texts.length >= 3) {
      rawCombined = [
        texts[0],
        `\n---MODIFIER---\n${texts[1]}`,
        `\n---SUMMARY SALES---\n${texts[2]}`,
      ].join('\n');
    } else if (texts.length === 2) {
      rawCombined = [
        texts[0],
        `\n---MODIFIER---\n${texts[1]}`,
      ].join('\n');
    } else {
      rawCombined = texts.join('\n');
    }

    const fixedText = fixOfflineBrokenText(rawCombined);

    return {
      rawText: fixedText,
      engine: 'offline',
    };
  } finally {
    for (const url of createdObjectUrls) {
      URL.revokeObjectURL(url);
    }
    for (const c of stripCanvases) {
      if (c && c !== baseCanvas) {
        c.width = 0;
        c.height = 0;
      }
    }
    if (baseCanvas) {
      baseCanvas.width = 0;
      baseCanvas.height = 0;
    }
    await terminateOfflineTesseractWorker();
  }
}
