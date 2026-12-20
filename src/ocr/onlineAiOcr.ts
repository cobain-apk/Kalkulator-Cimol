// @LOCKED-MODULE: DO NOT MODIFY, MERGE, OR REFACTOR THIS FILE.
// FORBIDDEN IMPORTS: tesseract.js
import {getApiKeysPayload} from '../utils/apiKeys';
import {extractTextFromGeminiProxyResponse} from '../utils/apiConfig';
import type {OcrResult} from './ocrContract';

export interface PrepareImageOptions {
  documentMode?: boolean;
  maxDimension?: number;
  quality?: number;
  targetMaxBytes?: number;
}

export interface GpuCanvasResult {
  dataUrl: string;
  mimeType: string;
  width: number;
  height: number;
}

const MAX_ONLINE_WIDTH = 1400;
const DEFAULT_JPEG_QUALITY = 0.86;
const GPU_SHARPEN_FILTER = 'contrast(1.25) brightness(1.02)';

function estimateBase64Bytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  return Math.floor((base64.length * 3) / 4);
}

export function loadImageFromFile(file: File): Promise<HTMLImageElement> {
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

export function loadImageFromSrc(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('File gambar rusak atau tidak dapat diproses.'));
    img.src = src;
  });
}

export function computeSmartOcrDimensions(
  srcW: number,
  srcH: number,
): {drawW: number; drawH: number} {
  const safeW = Math.max(1, srcW);
  const safeH = Math.max(1, srcH);

  let targetW = safeW;
  if (safeW > MAX_ONLINE_WIDTH) {
    targetW = MAX_ONLINE_WIDTH;
  } else if (safeW < 900) {
    targetW = Math.min(MAX_ONLINE_WIDTH, Math.max(safeW, 1200));
  }

  const scale = targetW / safeW;
  const drawW = Math.max(1, Math.round(safeW * scale));
  const drawH = Math.max(1, Math.round(safeH * scale));

  return {drawW, drawH};
}

/**
  * Pangkas area kanvas ke bagian teks struk (crop margin kosong di luar area teks)
  * serta pastikan pembersihan memori kanvas segera dilakukan di blok finally.
  */
export async function processImageOnGpuCanvas(
  source: File | HTMLImageElement | string,
  options: {
    rotationDeg?: 0 | 90 | 180 | 270;
    applyFilter?: boolean;
    quality?: number;
    maxBytes?: number;
  } = {},
): Promise<GpuCanvasResult> {
  const {
    rotationDeg = 0,
    applyFilter = true,
    quality = DEFAULT_JPEG_QUALITY,
    maxBytes = 2_800_000,
  } = options;

  let img: HTMLImageElement;
  if (typeof source === 'string') {
    img = await loadImageFromSrc(source);
  } else if (source instanceof File) {
    img = await loadImageFromFile(source);
  } else {
    img = source;
  }

  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  const {drawW, drawH} = computeSmartOcrDimensions(srcW, srcH);

  const isQuarterTurn = rotationDeg === 90 || rotationDeg === 270;
  const targetW = isQuarterTurn ? drawH : drawW;
  const targetH = isQuarterTurn ? drawW : drawH;

  const exportWithQuality = (q: number): string => {
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = targetW;
    tempCanvas.height = targetH;
    try {
      const ctx = tempCanvas.getContext('2d', {willReadFrequently: true});
      if (!ctx) {
        throw new Error('Browser tidak mendukung pemrosesan kanvas gambar.');
      }

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, targetW, targetH);

      ctx.save();
      if (applyFilter) {
        ctx.filter = GPU_SHARPEN_FILTER;
      }
      if (rotationDeg === 90) {
        ctx.translate(targetW, 0);
        ctx.rotate(Math.PI / 2);
      } else if (rotationDeg === 180) {
        ctx.translate(targetW, targetH);
        ctx.rotate(Math.PI);
      } else if (rotationDeg === 270) {
        ctx.translate(0, targetH);
        ctx.rotate(-Math.PI / 2);
      }
      ctx.drawImage(img, 0, 0, drawW, drawH);
      ctx.restore();
      ctx.filter = 'none';

      // Auto-crop bounding box teks/struk untuk menghilangkan margin kosong luar
      try {
        const imgData = ctx.getImageData(0, 0, targetW, targetH);
        const data = imgData.data;
        let minX = targetW, minY = targetH, maxX = 0, maxY = 0;
        const threshold = 245; // Mengabaikan latar belakang putih bersih (> 245)

        for (let y = 0; y < targetH; y += 4) {
          for (let x = 0; x < targetW; x += 4) {
            const idx = (y * targetW + x) * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            if (r < threshold || g < threshold || b < threshold) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }

        if (maxX > minX + 50 && maxY > minY + 50) {
          const pad = 12;
          const cropX = Math.max(0, minX - pad);
          const cropY = Math.max(0, minY - pad);
          const cropW = Math.min(targetW - cropX, (maxX - minX) + pad * 2);
          const cropH = Math.min(targetH - cropY, (maxY - minY) + pad * 2);

          const cropCanvas = document.createElement('canvas');
          cropCanvas.width = cropW;
          cropCanvas.height = cropH;
          const cropCtx = cropCanvas.getContext('2d');
          if (cropCtx) {
            cropCtx.fillStyle = '#FFFFFF';
            cropCtx.fillRect(0, 0, cropW, cropH);
            cropCtx.drawImage(tempCanvas, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);
            const croppedDataUrl = cropCanvas.toDataURL('image/jpeg', q);
            cropCanvas.width = 0;
            cropCanvas.height = 0;
            return croppedDataUrl;
          }
        }
      } catch {
        // Fallback ke gambar penuh jika analisis bounding box gagal (misal CORS/security restriction)
      }

      return tempCanvas.toDataURL('image/jpeg', q);
    } finally {
      tempCanvas.width = 0;
      tempCanvas.height = 0;
    }
  };

  let dataUrl = exportWithQuality(quality);
  if (estimateBase64Bytes(dataUrl) > maxBytes) {
    for (const q of [0.8, 0.72]) {
      dataUrl = exportWithQuality(q);
      if (estimateBase64Bytes(dataUrl) <= maxBytes) {
        break;
      }
    }
  }

  return {
    dataUrl,
    mimeType: 'image/jpeg',
    width: targetW,
    height: targetH,
  };
}

export async function rotateDataUrl90(
  dataUrl: string,
  clockwise = true,
): Promise<{dataUrl: string; mimeType: string}> {
  const deg: 90 | 270 = clockwise ? 90 : 270;
  const result = await processImageOnGpuCanvas(dataUrl, {
    rotationDeg: deg,
    applyFilter: false,
    quality: DEFAULT_JPEG_QUALITY,
  });
  return {dataUrl: result.dataUrl, mimeType: result.mimeType};
}

export async function prepareImageForOCR(
  file: File,
  options: PrepareImageOptions = {},
): Promise<{dataUrl: string; mimeType: string}> {
  const {quality = DEFAULT_JPEG_QUALITY, targetMaxBytes = 2_800_000} = options;
  const result = await processImageOnGpuCanvas(file, {
    rotationDeg: 0,
    applyFilter: true,
    quality,
    maxBytes: targetMaxBytes,
  });
  return {dataUrl: result.dataUrl, mimeType: result.mimeType};
}

export async function runOnlineAiOcr(file: File): Promise<OcrResult> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Perangkat sedang offline. Sambungkan ke internet untuk menggunakan Mode Online AI.');
  }

  const prepared = await prepareImageForOCR(file, {targetMaxBytes: 2_800_000});
  const imageDataUrl = prepared.dataUrl;

  let mimeType = 'image/jpeg';
  if (imageDataUrl.startsWith('data:application/pdf')) {
    mimeType = 'application/pdf';
  } else if (imageDataUrl.startsWith('data:image/png')) {
    mimeType = 'image/png';
  } else if (imageDataUrl.startsWith('data:image/webp')) {
    mimeType = 'image/webp';
  }

  const response = await fetch('/api/ocr-sales', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      imageBase64: imageDataUrl,
      mimeType,
      apiKeys: getApiKeysPayload(),
    }),
  });

  const responseText = await response.text().catch(() => '');
  let jsonPayload: unknown = null;
  if (responseText) {
    try {
      jsonPayload = JSON.parse(responseText);
    } catch {
      jsonPayload = null;
    }
  }

  const parsed = extractTextFromGeminiProxyResponse(jsonPayload ?? responseText);

  if (!response.ok || parsed.ok === false) {
    const rawSnippet = responseText
      ? responseText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180)
      : '';
    const errObj = jsonPayload as Record<string, unknown> | null;
    const serverError =
      parsed.error ||
      (typeof errObj?.error === 'string' && errObj.error.trim()) ||
      (typeof errObj?.message === 'string' && errObj.message.trim()) ||
      rawSnippet ||
      response.statusText ||
      `HTTP Error ${response.status}`;

    const modelLabel = parsed.model ? ` (Model: ${parsed.model})` : '';
    throw new Error(`[HTTP ${response.status}] ${serverError}${modelLabel}`);
  }

  const rawText = (parsed.rawText ?? '').trim();
  if (!rawText) {
    const modelLabel = parsed.model ? ` (Model: ${parsed.model})` : '';
    const errObj = jsonPayload as Record<string, unknown> | null;
    const detail =
      parsed.error ||
      (typeof errObj?.error === 'string' && errObj.error.trim()) ||
      (typeof errObj?.message === 'string' && errObj.message.trim()) ||
      (responseText ? `respons: ${responseText.slice(0, 100)}` : 'respons server kosong');
    throw new Error(
      `Hasil pembacaan Online AI kosong dari server proxy Gemini${modelLabel} [HTTP ${response.status}] — ${detail}.`,
    );
  }

  return {rawText, engine: 'online'};
}
