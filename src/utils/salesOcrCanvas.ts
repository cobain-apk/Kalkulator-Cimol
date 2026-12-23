import {
  mergeWrappedOcrMenuLines,
  rebuildParsedReceiptAggregates,
  splitGluedDretailLines,
  type SanitizableParsedReceipt,
} from '../constants/categories';
import type {OcrBlurCheckSummary} from '../types/cimol';

export interface NormalizedCropRect {
  /** Posisi kiri relatif [0..1] */
  x: number;
  /** Posisi atas relatif [0..1] */
  y: number;
  /** Lebar relatif [0..1] */
  width: number;
  /** Tinggi relatif [0..1] */
  height: number;
}

export interface SalesOcrCanvasOptions {
  /** Target lebar maksimal (default 1000px; tidak pernah memperbesar gambar <= 1000px). */
  maxWidth?: number;
  /** Batas tinggi maksimal untuk keamanan RAM HP berspesifikasi rendah (default 2200px). */
  maxHeight?: number;
  /** Batas sisi terpanjang maksimal agar teks tetap tajam namun ukuran upload tetap ringan (default 1440px). */
  maxLongEdge?: number;
  /** Batas luas piksel kanvas maksimal (default 2.000.000 px). */
  maxPixels?: number;
  /** Target batas ukuran file JPEG hasil kompresi dalam byte (mis. 320.000 byte). */
  maxBytes?: number;
  /** Kualitas JPEG ekspor ringan (default 0.84). */
  quality?: number;
  /** Penguatan kontras tipis (default 1.18, rentang aman 1.15–1.25). */
  contrast?: number;
  /** Penyesuaian kecerahan tipis (default 1.02, rentang aman 1.0–1.05). */
  brightness?: number;
  /** Kualitas interpolasi kanvas (default 'medium'). */
  smoothingQuality?: ImageSmoothingQuality;
  /** Rotasi searah jarum jam (0, 90, 180, 270). */
  rotationDeg?: 0 | 90 | 180 | 270;
  /** Area potongan relatif [0..1] sebelum resize ke kanvas tujuan. */
  cropRect?: NormalizedCropRect;
  /** Nama file opsional untuk hasil File. */
  fileName?: string;
  /** MIME type petunjuk bila sumber berupa data URL / Blob tanpa ekstensi. */
  mimeType?: string;
  /** Paksa redraw kanvas walaupun sudah pernah diproses sekali. */
  force?: boolean;
}

export interface SalesOcrPreparedResult {
  file: File;
  blob: Blob;
  dataUrl: string;
  mimeType: string;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  estimatedBytes: number;
  isPdf: boolean;
  preprocessed: boolean;
  fallbackUsed: boolean;
  blurAssessment?: OcrBlurCheckSummary;
}

export const SALES_OCR_MAX_WIDTH = 1000;
export const SALES_OCR_MAX_HEIGHT = 2200;
export const SALES_OCR_MAX_LONG_EDGE = 1440;
export const SALES_OCR_MAX_PIXELS = 2_000_000;
export const SALES_OCR_UPLOAD_MAX_BYTES = 320_000;
export const SALES_OCR_MULTI_UPLOAD_MAX_BYTES = 210_000;
export const SALES_OCR_COMPACT_UPLOAD_MAX_BYTES = 145_000;
export const SALES_OCR_JPEG_QUALITY = 0.84;
export const SALES_OCR_CONTRAST = 1.18;
export const SALES_OCR_BRIGHTNESS = 1.02;

const MAX_PREPARED_URL_CACHE = 48;
const preparedBlobSet = new WeakSet<Blob>();
const preparedBlurByBlob = new WeakMap<Blob, OcrBlurCheckSummary>();
const preparedDataUrlCache: string[] = [];
const preparedDataUrlSet = new Set<string>();
const preparedBlurByUrl = new Map<string, OcrBlurCheckSummary>();

function rememberPreparedOutput(
  blob: Blob,
  file: File,
  dataUrl: string,
  blurAssessment?: OcrBlurCheckSummary,
): void {
  preparedBlobSet.add(blob);
  preparedBlobSet.add(file);
  if (blurAssessment) {
    preparedBlurByBlob.set(blob, blurAssessment);
    preparedBlurByBlob.set(file, blurAssessment);
  }
  if (dataUrl && !preparedDataUrlSet.has(dataUrl)) {
    preparedDataUrlSet.add(dataUrl);
    if (blurAssessment) {
      preparedBlurByUrl.set(dataUrl, blurAssessment);
    }
    preparedDataUrlCache.push(dataUrl);
    while (preparedDataUrlCache.length > MAX_PREPARED_URL_CACHE) {
      const oldest = preparedDataUrlCache.shift();
      if (oldest) {
        preparedDataUrlSet.delete(oldest);
        preparedBlurByUrl.delete(oldest);
      }
    }
  } else if (dataUrl && blurAssessment) {
    preparedBlurByUrl.set(dataUrl, blurAssessment);
  }
}

export function getCachedSalesOcrBlurAssessment(
  source: File | Blob | string,
): OcrBlurCheckSummary | undefined {
  if (typeof source === 'string') {
    return preparedBlurByUrl.get(source);
  }
  return preparedBlurByBlob.get(source);
}

/**
 * Mengukur ketajaman tepi (Laplacian + gradient energi), kontras (p95-p5), dan kecukupan resolusi
 * langsung dari buffer RGBA kanvas sebelum upload OCR. Pure function — aman dijalankan di browser maupun test Node/Bun.
 */
export function analyzeCanvasSharpnessMetrics(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  originalWidth = width,
  originalHeight = height,
): OcrBlurCheckSummary {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const safeOrigW = Math.max(1, Math.round(originalWidth || safeW));
  const safeOrigH = Math.max(1, Math.round(originalHeight || safeH));
  const isLowResolution = safeOrigW < 400 || safeOrigH < 400;

  if (safeW < 6 || safeH < 6 || rgba.length < safeW * safeH * 4) {
    const warnings = ['Dimensi foto terlalu kecil untuk dianalisis ketajamannya.'];
    return {
      isBlurry: true,
      isLowResolution: true,
      isLowContrast: true,
      sharpnessScore: 0,
      laplacianVariance: 0,
      contrastSpread: 0,
      width: safeW,
      height: safeH,
      originalWidth: safeOrigW,
      originalHeight: safeOrigH,
      warnings,
      summary: warnings[0],
    };
  }

  const lumAt = (x: number, y: number): number => {
    const idx = (y * safeW + x) * 4;
    return 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
  };

  // Radius tepi adaptif terhadap resolusi agar stroke huruf 3-6px pada foto HD tidak terbaca blur palsu
  const edgeRadius = Math.max(1, Math.min(3, Math.round(Math.max(safeW, safeH) / 700)));
  const padX = Math.max(edgeRadius + 1, safeW >= 40 ? Math.floor(safeW * 0.05) : 1);
  const padY = Math.max(edgeRadius + 1, safeH >= 40 ? Math.floor(safeH * 0.05) : 1);
  const xStart = Math.max(edgeRadius, padX);
  const xEnd = Math.min(safeW - 1 - edgeRadius, safeW - 1 - padX);
  const yStart = Math.max(edgeRadius, padY);
  const yEnd = Math.min(safeH - 1 - edgeRadius, safeH - 1 - padY);

  const spanW = Math.max(1, xEnd - xStart + 1);
  const spanH = Math.max(1, yEnd - yStart + 1);
  const approxTargetSamples = 32_000;
  const step = Math.max(
    1,
    Math.floor(Math.sqrt((spanW * spanH) / approxTargetSamples)),
  );

  const hist = new Uint32Array(256);
  const lapSamples: number[] = [];
  const gradSamples: number[] = [];
  let lapSum = 0;
  let lapSqSum = 0;
  let totalSamples = 0;

  for (let y = yStart; y <= yEnd; y += step) {
    for (let x = xStart; x <= xEnd; x += step) {
      const c = lumAt(x, y);
      hist[Math.max(0, Math.min(255, Math.round(c)))] += 1;

      const left = lumAt(x - edgeRadius, y);
      const right = lumAt(x + edgeRadius, y);
      const top = lumAt(x, y - edgeRadius);
      const bottom = lumAt(x, y + edgeRadius);

      const lap = Math.abs(4 * c - left - right - top - bottom);
      const grad = Math.max(Math.abs(right - left), Math.abs(bottom - top));

      lapSamples.push(lap);
      gradSamples.push(grad);
      lapSum += lap;
      lapSqSum += lap * lap;
      totalSamples += 1;
    }
  }

  if (totalSamples === 0) {
    const warnings = ['Sampel piksel kanvas kosong.'];
    return {
      isBlurry: true,
      isLowResolution,
      isLowContrast: true,
      sharpnessScore: 0,
      laplacianVariance: 0,
      contrastSpread: 0,
      width: safeW,
      height: safeH,
      originalWidth: safeOrigW,
      originalHeight: safeOrigH,
      warnings,
      summary: warnings[0],
    };
  }

  const meanLap = lapSum / totalSamples;
  const laplacianVariance = Math.max(0, lapSqSum / totalSamples - meanLap * meanLap);

  // Hitung persentil kontras p5..p95
  const p5Rank = Math.floor(totalSamples * 0.05);
  const p95Rank = Math.floor(totalSamples * 0.95);
  let cumulative = 0;
  let p5 = 0;
  let p95 = 255;
  let foundP5 = false;
  for (let v = 0; v < 256; v++) {
    cumulative += hist[v];
    if (!foundP5 && cumulative >= p5Rank) {
      p5 = v;
      foundP5 = true;
    }
    if (cumulative >= p95Rank) {
      p95 = v;
      break;
    }
  }
  const contrastSpread = Math.max(0, p95 - p5);

  // Fokus pada 5% tepi terkuat (stroke teks struk) agar area kertas putih kosong tidak mengecilkan skor
  lapSamples.sort((a, b) => b - a);
  gradSamples.sort((a, b) => b - a);
  const topCount = Math.min(totalSamples, Math.max(12, Math.ceil(totalSamples * 0.05)));
  let topLapSum = 0;
  let topGradSum = 0;
  for (let i = 0; i < topCount; i++) {
    topLapSum += lapSamples[i];
    topGradSum += gradSamples[i];
  }
  const top5MeanLap = topLapSum / topCount;
  const top5MeanGrad = topGradSum / topCount;

  const sharpnessScore = Math.round(
    Math.max(
      0,
      Math.min(100, (top5MeanLap / 150) * 65 + (top5MeanGrad / 110) * 35),
    ),
  );

  const isLowContrast = contrastSpread < 26;
  const isBlurry =
    sharpnessScore < 36 || (top5MeanLap < 48 && top5MeanGrad < 38) || isLowContrast;

  const warnings: string[] = [];
  if (isLowResolution) {
    warnings.push(
      `Resolusi foto kecil (${safeOrigW}×${safeOrigH}px). Sebaiknya foto lebih dekat agar angka kecil terbaca jelas.`,
    );
  }
  if (isLowContrast) {
    warnings.push(
      'Kontras foto terlalu rendah atau terlalu silau/gelap — tulisan struk berisiko sulit terbaca.',
    );
  } else if (isBlurry) {
    warnings.push(
      `Foto terdeteksi agak blur / kurang fokus (ketajaman ${sharpnessScore}/100). Sebaiknya foto ulang lebih stabil sebelum upload.`,
    );
  }

  return {
    isBlurry,
    isLowResolution,
    isLowContrast,
    sharpnessScore,
    laplacianVariance: Math.round(laplacianVariance * 100) / 100,
    contrastSpread,
    width: safeW,
    height: safeH,
    originalWidth: safeOrigW,
    originalHeight: safeOrigH,
    warnings,
    summary: warnings.length > 0 ? warnings[0] : null,
  };
}

export function isSalesOcrAlreadyPrepared(source: File | Blob | string): boolean {
  if (typeof source === 'string') {
    return preparedDataUrlSet.has(source);
  }
  return preparedBlobSet.has(source);
}

export function isPdfInput(
  source: File | Blob | string,
  mimeTypeHint?: string,
  fileNameHint?: string,
): boolean {
  if (typeof mimeTypeHint === 'string' && mimeTypeHint.toLowerCase() === 'application/pdf') {
    return true;
  }
  if (typeof fileNameHint === 'string' && /\.pdf$/i.test(fileNameHint.trim())) {
    return true;
  }
  if (typeof source === 'string') {
    return /^data:application\/pdf(?:;|,)/i.test(source.trim());
  }
  if (source.type?.toLowerCase() === 'application/pdf') {
    return true;
  }
  if ('name' in source && typeof source.name === 'string' && /\.pdf$/i.test(source.name.trim())) {
    return true;
  }
  return false;
}

export function normalizeSalesOcrFileName(
  fileName: string,
  mimeType = 'image/jpeg',
): string {
  const cleanName = (fileName || 'receipt').trim() || 'receipt';
  const ext =
    mimeType === 'application/pdf'
      ? 'pdf'
      : mimeType === 'image/png'
        ? 'png'
        : mimeType === 'image/webp'
          ? 'webp'
          : 'jpg';
  const base = cleanName.replace(/\.[^./\\]+$/, '') || 'receipt';
  return `${base}.${ext}`;
}

export function estimateSalesOcrDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  return Math.floor((base64.length * 3) / 4);
}

export function dataUrlToBlobSafe(
  dataUrl: string,
  fallbackMimeType = 'image/jpeg',
): Blob {
  const trimmed = (dataUrl || '').trim();
  const commaIdx = trimmed.indexOf(',');
  if (!trimmed.startsWith('data:') || commaIdx < 0) {
    throw new Error('Format data URL tidak valid.');
  }
  const header = trimmed.slice(5, commaIdx);
  const payload = trimmed.slice(commaIdx + 1);
  if (!payload) {
    throw new Error('Isi data gambar kosong.');
  }

  const isBase64 = /;base64/i.test(header);
  const headerMime = header.split(';')[0]?.trim();
  const resolvedMime =
    headerMime && (headerMime.startsWith('image/') || headerMime === 'application/pdf')
      ? headerMime
      : fallbackMimeType || 'image/jpeg';

  let bytes: Uint8Array;
  if (isBase64) {
    const binary = atob(payload.replace(/\s+/g, ''));
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(payload));
  }

  if (bytes.length === 0) {
    throw new Error('Ukuran byte data gambar kosong.');
  }

  const arrayBuffer = new ArrayBuffer(bytes.length);
  new Uint8Array(arrayBuffer).set(bytes);
  return new Blob([arrayBuffer], {type: resolvedMime});
}

export function blobToDataUrlSafe(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca data gambar dari blob.'));
    reader.onload = () => {
      if (typeof reader.result !== 'string' || !reader.result.startsWith('data:')) {
        reject(new Error('Hasil konversi data URL tidak valid.'));
        return;
      }
      resolve(reader.result);
    };
    reader.readAsDataURL(blob);
  });
}

export function blobToFileSafe(
  blob: Blob,
  fileName = 'receipt.jpg',
  mimeType?: string,
): File {
  const resolvedMime = mimeType || blob.type || 'image/jpeg';
  const normalizedName = normalizeSalesOcrFileName(fileName, resolvedMime);
  if (
    blob instanceof File &&
    blob.name === normalizedName &&
    blob.type === resolvedMime
  ) {
    return blob;
  }
  return new File([blob], normalizedName, {
    type: resolvedMime,
    lastModified: Date.now(),
  });
}

/**
 * Menormalkan area crop relatif [0..1] agar tetap valid (minimal 8% lebar & tinggi)
 * dan tidak pernah keluar dari batas gambar.
 */
export function normalizeCropRect(rect: NormalizedCropRect): NormalizedCropRect {
  const rawX = Number.isFinite(rect.x) ? rect.x : 0;
  const rawY = Number.isFinite(rect.y) ? rect.y : 0;
  const rawW = Number.isFinite(rect.width) ? rect.width : 1;
  const rawH = Number.isFinite(rect.height) ? rect.height : 1;

  const minSpan = 0.08;
  const x = Math.max(0, Math.min(1 - minSpan, rawX));
  const y = Math.max(0, Math.min(1 - minSpan, rawY));
  const width = Math.max(minSpan, Math.min(1 - x, rawW));
  const height = Math.max(minSpan, Math.min(1 - y, rawH));

  return {
    x: Math.round(x * 10000) / 10000,
    y: Math.round(y * 10000) / 10000,
    width: Math.round(width * 10000) / 10000,
    height: Math.round(height * 10000) / 10000,
  };
}

/**
 * Menghitung dimensi kanvas ringan yang tetap tajam untuk OCR:
 * - Lebar maksimal <= maxWidth (default 1000px; tidak pernah memperbesar gambar).
 * - Batas sisi terpanjang (maxLongEdge, opsional mis. 1440px) agar tinggi/lebar tidak terlalu besar di jaringan seluler.
 * - Selalu menjaga rasio aspek & membatasi luas piksel agar aman di HP RAM kecil.
 */
export function computeSalesOcrCanvasDimensions(
  srcWidth: number,
  srcHeight: number,
  maxWidth = SALES_OCR_MAX_WIDTH,
  maxHeight = SALES_OCR_MAX_HEIGHT,
  maxPixels = SALES_OCR_MAX_PIXELS,
  maxLongEdge?: number,
): {width: number; height: number} {
  const safeW = Math.max(1, Math.round(srcWidth));
  const safeH = Math.max(1, Math.round(srcHeight));
  const upperWidthCap = Math.max(SALES_OCR_MAX_WIDTH, SALES_OCR_MAX_LONG_EDGE);
  const cappedMaxW = Math.min(upperWidthCap, Math.max(1, Math.round(maxWidth || SALES_OCR_MAX_WIDTH)));
  const cappedMaxH = Math.max(1, Math.round(maxHeight || SALES_OCR_MAX_HEIGHT));
  const cappedMaxPixels = Math.max(10_000, Math.round(maxPixels || SALES_OCR_MAX_PIXELS));

  let width = safeW;
  let height = safeH;

  if (typeof maxLongEdge === 'number' && Number.isFinite(maxLongEdge) && maxLongEdge > 0) {
    const cappedLongEdge = Math.max(240, Math.round(maxLongEdge));
    const currentLongEdge = Math.max(width, height);
    if (currentLongEdge > cappedLongEdge) {
      const edgeScale = cappedLongEdge / currentLongEdge;
      width = Math.max(1, Math.round(width * edgeScale));
      height = Math.max(1, Math.round(height * edgeScale));
    }
  }

  if (width > cappedMaxW) {
    const scale = cappedMaxW / width;
    width = cappedMaxW;
    height = Math.max(1, Math.round(height * scale));
  }

  if (height > cappedMaxH) {
    const scale = cappedMaxH / height;
    height = cappedMaxH;
    width = Math.max(1, Math.round(width * scale));
  }

  if (width * height > cappedMaxPixels) {
    const pixelScale = Math.sqrt(cappedMaxPixels / (width * height));
    width = Math.max(1, Math.round(width * pixelScale));
    height = Math.max(1, Math.round(height * pixelScale));
  }

  return {width, height};
}

export type DrawableSource = HTMLImageElement | ImageBitmap;

export function getDrawableSize(drawable: DrawableSource): {width: number; height: number} {
  if ('naturalWidth' in drawable) {
    return {
      width: drawable.naturalWidth || drawable.width || 0,
      height: drawable.naturalHeight || drawable.height || 0,
    };
  }
  return {
    width: drawable.width || 0,
    height: drawable.height || 0,
  };
}

function loadHtmlImageSafe(source: File | Blob | string): Promise<{
  drawable: HTMLImageElement;
  cleanup: () => void;
}> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let objectUrl: string | null = null;
    let cleaned = false;

    const revoke = () => {
      if (objectUrl) {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // Ignore revoke failures
        }
        objectUrl = null;
      }
    };

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      img.onload = null;
      img.onerror = null;
      revoke();
      img.src = '';
    };

    img.onload = () => {
      revoke();
      resolve({drawable: img, cleanup});
    };

    img.onerror = () => {
      cleanup();
      reject(new Error('Gagal mendekode gambar ke elemen Image.'));
    };

    try {
      if (typeof source === 'string') {
        img.src = source;
      } else {
        objectUrl = URL.createObjectURL(source);
        img.src = objectUrl;
      }
    } catch (err) {
      cleanup();
      reject(err instanceof Error ? err : new Error('Gagal membuat object URL gambar.'));
    }
  });
}

export async function loadDrawableSafe(source: File | Blob | string): Promise<{
  drawable: DrawableSource;
  cleanup: () => void;
}> {
  if (typeof source !== 'string' && typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(source, {imageOrientation: 'from-image'});
      if (bitmap && bitmap.width > 0 && bitmap.height > 0) {
        let closed = false;
        return {
          drawable: bitmap,
          cleanup: () => {
            if (!closed) {
              closed = true;
              try {
                bitmap.close();
              } catch {
                // Ignore bitmap close error
              }
            }
          },
        };
      }
      bitmap?.close();
    } catch {
      // Fallback ke HTMLImageElement bila createImageBitmap gagal
    }
  }
  return loadHtmlImageSafe(source);
}

function applyLightLutFallback(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  contrast: number,
  brightness: number,
): void {
  try {
    const imgData = ctx.getImageData(0, 0, width, height);
    const data = imgData.data;
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) {
      const adjusted = Math.round(((v * brightness - 128) * contrast) + 128);
      lut[v] = adjusted < 0 ? 0 : adjusted > 255 ? 255 : adjusted;
    }
    for (let i = 0; i < data.length; i += 4) {
      data[i] = lut[data[i]];
      data[i + 1] = lut[data[i + 1]];
      data[i + 2] = lut[data[i + 2]];
      data[i + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
  } catch {
    // Ignore pixel access error if restricted by browser
  }
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  if (typeof canvas.toBlob !== 'function') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality);
    } catch {
      resolve(null);
    }
  });
}

function releaseCanvasMemory(
  canvas: HTMLCanvasElement | null,
  ctx?: CanvasRenderingContext2D | null,
): void {
  if (ctx && canvas && canvas.width > 0 && canvas.height > 0) {
    try {
      ctx.filter = 'none';
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    } catch {
      // Ignore cleanup error
    }
  }
  if (canvas) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function resolveFallbackResult(
  source: File | Blob | string,
  isPdf: boolean,
  fileNameHint?: string,
  mimeHint?: string,
  fallbackUsed = false,
): Promise<SalesOcrPreparedResult> {
  if (typeof source === 'string') {
    const resolvedMime =
      isPdf
        ? 'application/pdf'
        : mimeHint || (source.startsWith('data:image/png') ? 'image/png' : 'image/jpeg');
    const blob = dataUrlToBlobSafe(source, resolvedMime);
    if (blob.size === 0) {
      throw new Error('Data file atau gambar kosong.');
    }
    const file = blobToFileSafe(
      blob,
      fileNameHint || (isPdf ? 'document.pdf' : 'receipt.jpg'),
      resolvedMime,
    );
    return {
      file,
      blob,
      dataUrl: source,
      mimeType: file.type || resolvedMime,
      width: 0,
      height: 0,
      originalWidth: 0,
      originalHeight: 0,
      estimatedBytes: blob.size,
      isPdf,
      preprocessed: false,
      fallbackUsed,
    };
  }

  if (source.size === 0) {
    throw new Error('File yang dipilih kosong (0 byte).');
  }

  const resolvedMime =
    isPdf
      ? 'application/pdf'
      : source.type || mimeHint || 'image/jpeg';
  const resolvedName =
    ('name' in source && source.name) ||
    fileNameHint ||
    (isPdf ? 'document.pdf' : 'receipt.jpg');
  const file = blobToFileSafe(source, resolvedName, resolvedMime);
  const dataUrl = await blobToDataUrlSafe(file);
  return {
    file,
    blob: file,
    dataUrl,
    mimeType: file.type || resolvedMime,
    width: 0,
    height: 0,
    originalWidth: 0,
    originalHeight: 0,
    estimatedBytes: file.size,
    isPdf,
    preprocessed: false,
    fallbackUsed,
  };
}

async function exportCanvasWithinByteBudget(
  canvas: HTMLCanvasElement,
  initialQuality: number,
  maxBytes?: number,
): Promise<{
  blob: Blob;
  dataUrl: string;
  width: number;
  height: number;
}> {
  const encodeOnce = async (
    targetCanvas: HTMLCanvasElement,
    q: number,
  ): Promise<{blob: Blob; dataUrl: string}> => {
    const clampedQ = Math.min(0.95, Math.max(0.58, q));
    let blob = await canvasToJpegBlob(targetCanvas, clampedQ);
    let dataUrl = '';
    if (blob && blob.size > 0) {
      dataUrl = await blobToDataUrlSafe(blob);
    } else {
      dataUrl = targetCanvas.toDataURL('image/jpeg', clampedQ);
      if (!dataUrl || !dataUrl.startsWith('data:image/') || dataUrl === 'data:,') {
        throw new Error('Hasil ekspor kanvas kosong.');
      }
      blob = dataUrlToBlobSafe(dataUrl, 'image/jpeg');
    }
    if (!blob || blob.size === 0 || !dataUrl.startsWith('data:image/')) {
      throw new Error('Blob hasil pra-proses kanvas kosong.');
    }
    return {blob, dataUrl};
  };

  let best = await encodeOnce(canvas, initialQuality);
  let outW = canvas.width;
  let outH = canvas.height;

  if (!maxBytes || best.blob.size <= maxBytes) {
    return {...best, width: outW, height: outH};
  }

  // Turunkan kualitas JPEG bertahap tetap menjaga ketajaman stroke huruf termal (>= 0.62)
  const qualitySteps = [0.76, 0.70, 0.64].filter((q) => q < initialQuality - 0.02);
  for (const q of qualitySteps) {
    const attempt = await encodeOnce(canvas, q);
    if (attempt.blob.size < best.blob.size) {
      best = attempt;
    }
    if (best.blob.size <= maxBytes) {
      return {...best, width: outW, height: outH};
    }
  }

  // Bila masih di atas batas seluler, perkecil kanvas 1 langkah (tetap >= 720px sisi panjang)
  const curLongEdge = Math.max(canvas.width, canvas.height);
  if (typeof document !== 'undefined' && curLongEdge > 720) {
    const targetLongEdge = Math.max(720, Math.round(curLongEdge * 0.8));
    const scale = targetLongEdge / curLongEdge;
    const scaledW = Math.max(1, Math.round(canvas.width * scale));
    const scaledH = Math.max(1, Math.round(canvas.height * scale));
    const downCanvas = document.createElement('canvas');
    let downCtx: CanvasRenderingContext2D | null = null;
    try {
      downCanvas.width = scaledW;
      downCanvas.height = scaledH;
      downCtx = downCanvas.getContext('2d');
      if (downCtx) {
        downCtx.imageSmoothingEnabled = true;
        downCtx.imageSmoothingQuality = 'high';
        downCtx.fillStyle = '#FFFFFF';
        downCtx.fillRect(0, 0, scaledW, scaledH);
        downCtx.drawImage(canvas, 0, 0, scaledW, scaledH);

        for (const q of [0.74, 0.66]) {
          const attempt = await encodeOnce(downCanvas, q);
          if (attempt.blob.size < best.blob.size) {
            best = attempt;
            outW = scaledW;
            outH = scaledH;
          }
          if (best.blob.size <= maxBytes) {
            break;
          }
        }
      }
    } finally {
      releaseCanvasMemory(downCanvas, downCtx);
    }
  }

  return {...best, width: outW, height: outH};
}

/**
 * Utilitas pra-proses gambar ringan berbasis HTML5 <canvas> untuk seluruh alur OCR:
 * - Batas sisi terpanjang maksimal 1440px & lebar <= 1000px agar teks struk tetap tajam namun ringan di jaringan seluler.
 * - Kompresi adaptif menjaga target ukuran byte upload (default <= 320 KB) tanpa mengaburkan angka kecil.
 * - Penyesuaian halus berwarna penuh (smoothing medium, contrast ~1.18, brightness ~1.02).
 * - Melewati PDF dengan aman tanpa error dan memiliki cadangan darurat ke file asli bila canvas gagal.
 */
export async function prepareSalesOcrImage(
  source: File | Blob | string,
  options: SalesOcrCanvasOptions = {},
): Promise<SalesOcrPreparedResult> {
  const {
    maxWidth = SALES_OCR_MAX_WIDTH,
    maxHeight = SALES_OCR_MAX_HEIGHT,
    maxLongEdge = SALES_OCR_MAX_LONG_EDGE,
    maxPixels = SALES_OCR_MAX_PIXELS,
    maxBytes = SALES_OCR_UPLOAD_MAX_BYTES,
    quality = SALES_OCR_JPEG_QUALITY,
    contrast = SALES_OCR_CONTRAST,
    brightness = SALES_OCR_BRIGHTNESS,
    smoothingQuality = 'medium',
    rotationDeg = 0,
    cropRect,
    fileName,
    mimeType,
    force = false,
  } = options;

  const isPdf = isPdfInput(source, mimeType, fileName);
  if (isPdf) {
    return resolveFallbackResult(source, true, fileName, 'application/pdf', false);
  }

  const incomingName =
    fileName || (typeof source !== 'string' && 'name' in source ? source.name : 'receipt.jpg');

  // Hindari eksekusi canvas berulang pada file/dataUrl yang sudah diproses sekali (kecuali crop/rotate/force)
  if (!force && rotationDeg === 0 && !cropRect && isSalesOcrAlreadyPrepared(source)) {
    const cachedBlur = getCachedSalesOcrBlurAssessment(source);
    const passthrough = await resolveFallbackResult(source, false, incomingName, mimeType, false);
    if (!maxBytes || passthrough.estimatedBytes <= maxBytes) {
      rememberPreparedOutput(passthrough.blob, passthrough.file, passthrough.dataUrl, cachedBlur);
      return {
        ...passthrough,
        preprocessed: true,
        fallbackUsed: false,
        blurAssessment: cachedBlur,
      };
    }
  }

  let cleanup: (() => void) | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let ctx: CanvasRenderingContext2D | null = null;

  try {
    if (typeof document === 'undefined') {
      throw new Error('Lingkungan non-browser tidak memiliki DOM canvas.');
    }

    const loaded = await loadDrawableSafe(source);
    cleanup = loaded.cleanup;
    const {width: origW, height: origH} = getDrawableSize(loaded.drawable);
    if (origW <= 0 || origH <= 0) {
      throw new Error(`Dimensi gambar tidak valid (${origW}x${origH}).`);
    }

    let sx = 0;
    let sy = 0;
    let sw = origW;
    let sh = origH;
    if (cropRect) {
      const safeRect = normalizeCropRect(cropRect);
      sx = Math.max(0, Math.min(origW - 2, Math.round(safeRect.x * origW)));
      sy = Math.max(0, Math.min(origH - 2, Math.round(safeRect.y * origH)));
      sw = Math.max(2, Math.min(origW - sx, Math.round(safeRect.width * origW)));
      sh = Math.max(2, Math.min(origH - sy, Math.round(safeRect.height * origH)));
    }

    const isQuarterTurn = rotationDeg === 90 || rotationDeg === 270;
    const isLandscapeInput = sw > sh;
    const effectiveMaxWidth =
      options.maxWidth === undefined && isLandscapeInput
        ? Math.max(maxWidth, maxLongEdge ?? SALES_OCR_MAX_LONG_EDGE)
        : maxWidth;
    const {width: drawW, height: drawH} = computeSalesOcrCanvasDimensions(
      sw,
      sh,
      effectiveMaxWidth,
      maxHeight,
      maxPixels,
      maxLongEdge,
    );
    const outW = isQuarterTurn ? drawH : drawW;
    const outH = isQuarterTurn ? drawW : drawH;
    if (outW <= 0 || outH <= 0) {
      throw new Error('Dimensi kanvas output tidak valid.');
    }

    canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;

    const safeContrast = Math.min(1.25, Math.max(1.0, contrast));
    const safeBrightness = Math.min(1.05, Math.max(1.0, brightness));
    const needsAdjustment = safeContrast > 1.001 || safeBrightness > 1.001;
    const probeCtx = canvas.getContext('2d');
    if (!probeCtx) {
      throw new Error('Browser tidak mendukung konteks kanvas 2D.');
    }
    ctx = probeCtx;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = smoothingQuality;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, outW, outH);

    const supportsCssFilter = typeof ctx.filter === 'string';
    ctx.save();
    if (needsAdjustment && supportsCssFilter) {
      ctx.filter = `contrast(${safeContrast}) brightness(${safeBrightness})`;
    }
    if (rotationDeg === 90) {
      ctx.translate(outW, 0);
      ctx.rotate(Math.PI / 2);
    } else if (rotationDeg === 180) {
      ctx.translate(outW, outH);
      ctx.rotate(Math.PI);
    } else if (rotationDeg === 270) {
      ctx.translate(0, outH);
      ctx.rotate(-Math.PI / 2);
    }
    ctx.drawImage(loaded.drawable, sx, sy, sw, sh, 0, 0, drawW, drawH);
    ctx.restore();
    if (supportsCssFilter) {
      ctx.filter = 'none';
    } else if (needsAdjustment) {
      applyLightLutFallback(ctx, outW, outH, safeContrast, safeBrightness);
    }

    let blurAssessment: OcrBlurCheckSummary | undefined;
    try {
      const sampled = ctx.getImageData(0, 0, outW, outH);
      blurAssessment = analyzeCanvasSharpnessMetrics(
        sampled.data,
        outW,
        outH,
        sw,
        sh,
      );
    } catch {
      blurAssessment = undefined;
    }

    const exported = await exportCanvasWithinByteBudget(canvas, quality, maxBytes);
    const outBlob = exported.blob;
    const outDataUrl = exported.dataUrl;

    const outFile = blobToFileSafe(outBlob, incomingName, 'image/jpeg');
    rememberPreparedOutput(outBlob, outFile, outDataUrl, blurAssessment);

    return {
      file: outFile,
      blob: outBlob,
      dataUrl: outDataUrl,
      mimeType: 'image/jpeg',
      width: exported.width,
      height: exported.height,
      originalWidth: sw,
      originalHeight: sh,
      estimatedBytes: outBlob.size || estimateSalesOcrDataUrlBytes(outDataUrl),
      isPdf: false,
      preprocessed: true,
      fallbackUsed: false,
      blurAssessment,
    };
  } catch (err) {
    console.warn('Pra-proses kanvas OCR gagal, memakai file asli sebagai cadangan:', err);
    return resolveFallbackResult(source, false, incomingName, mimeType, true);
  } finally {
    releaseCanvasMemory(canvas, ctx);
    ctx = null;
    canvas = null;
    if (cleanup) {
      cleanup();
      cleanup = null;
    }
  }
}

/**
 * Memastikan foto siap dikirim ke endpoint OCR online dengan batas sisi tajam
 * dan batas byte upload yang ringan untuk jaringan seluler.
 */
export async function compressSalesOcrImageForUpload(
  source: string | File | Blob,
  options: {
    maxLongEdge?: number;
    maxBytes?: number;
    quality?: number;
    fileName?: string;
    mimeType?: string;
  } = {},
): Promise<SalesOcrPreparedResult> {
  const maxLongEdge = options.maxLongEdge ?? SALES_OCR_MAX_LONG_EDGE;
  const maxBytes = options.maxBytes ?? SALES_OCR_UPLOAD_MAX_BYTES;
  const quality = options.quality ?? 0.80;

  if (
    typeof source === 'string' &&
    isSalesOcrAlreadyPrepared(source) &&
    estimateSalesOcrDataUrlBytes(source) <= maxBytes &&
    maxLongEdge >= SALES_OCR_MAX_LONG_EDGE
  ) {
    const cachedBlur = getCachedSalesOcrBlurAssessment(source);
    const passthrough = await resolveFallbackResult(
      source,
      false,
      options.fileName || 'receipt.jpg',
      options.mimeType || 'image/jpeg',
      false,
    );
    return {
      ...passthrough,
      preprocessed: true,
      fallbackUsed: false,
      blurAssessment: cachedBlur,
    };
  }

  return prepareSalesOcrImage(source, {
    maxLongEdge,
    maxBytes,
    quality,
    contrast: 1.0,
    brightness: 1.0,
    smoothingQuality: 'high',
    fileName: options.fileName,
    mimeType: options.mimeType,
    force: true,
  });
}

/**
 * Memotong area tertentu dari foto struk pada kanvas sebelum di-scan ulang,
 * menjaga ketajaman maksimal hingga batas sisi aman & menghitung ulang pre-check ketajaman.
 */
export async function cropSalesOcrImage(
  source: string | File | Blob,
  cropRect: NormalizedCropRect,
  options: {
    fileName?: string;
    maxLongEdge?: number;
    maxBytes?: number;
  } = {},
): Promise<SalesOcrPreparedResult> {
  const normalizedRect = normalizeCropRect(cropRect);
  return prepareSalesOcrImage(source, {
    cropRect: normalizedRect,
    maxLongEdge: options.maxLongEdge ?? SALES_OCR_MAX_LONG_EDGE,
    maxBytes: options.maxBytes ?? SALES_OCR_UPLOAD_MAX_BYTES,
    quality: SALES_OCR_JPEG_QUALITY,
    contrast: 1.08,
    brightness: 1.01,
    smoothingQuality: 'high',
    fileName: options.fileName || 'receipt-crop.jpg',
    force: true,
  });
}

/**
 * Jalur wajib yang aman: memastikan File sudah melewati pra-proses kanvas sekali
 * (jika sudah diproses sebelumnya atau berupa PDF atau terjadi error kanvas,
 * mengembalikan file secara aman tanpa crash).
 */
export async function ensurePreparedSalesOcrFile(
  file: File,
  options: SalesOcrCanvasOptions = {},
): Promise<File> {
  if (isPdfInput(file, file.type, file.name)) {
    return file;
  }
  if (!options.force && isSalesOcrAlreadyPrepared(file)) {
    return file;
  }
  const prepared = await prepareSalesOcrImage(file, options);
  return prepared.file;
}

/**
 * Putar gambar 90° lewat kanvas ringan tanpa menumpuk ulang penyesuaian kontras/kecerahan.
 */
export async function rotateSalesOcrImage90(
  dataUrl: string,
  clockwise = true,
  fileName = 'receipt.jpg',
): Promise<SalesOcrPreparedResult> {
  return prepareSalesOcrImage(dataUrl, {
    rotationDeg: clockwise ? 90 : 270,
    contrast: 1.0,
    brightness: 1.0,
    quality: SALES_OCR_JPEG_QUALITY,
    fileName,
    force: true,
  });
}

/**
 * Proses antrean gambar secara berurutan (1 per 1) agar konsumsi RAM tetap aman di HP.
 */
export async function processSalesOcrSequentially<T>(
  items: T[],
  processor: (item: T, index: number) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < items.length; i++) {
    await processor(items[i], i);
    if (i + 1 < items.length) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
}

export interface SalesOcrQualityReport {
  isReadable: boolean;
  score: number;
  nonEmptyLines: number;
  alnumRatio: number;
  matchedKeywords: string[];
  hasStructuredItemOrAmount: boolean;
  reason: string | null;
}

/**
 * Membersihkan simbol sampah acak dari hasil OCR, merapikan spasi berlebih,
 * dan menstandarkan ejaan kategori/item/metode pembayaran tanpa mengarang angka
 * maupun nama cabang.
 */
export function cleanOcrNoiseAndStandardizeTerms(rawText: string): string {
  if (!rawText) return '';
  let text = rawText
    .replace(/\\r\\n|\\n/g, '\n')
    .replace(/\r\n?/g, '\n')
    // Hapus karakter tak terlihat / kontrol non-newline
    .replace(/[\u200B-\u200D\uFEFF\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    // Hapus simbol sampah OCR yang tidak pernah muncul di struk kasir
    .replace(/[~`^§¤¬£¢¥¦°±µ¶¿¡]+/g, ' ')
    // Ganti deretan pipe/underscore acak sebagai pemisah sampah dengan spasi
    .replace(/[|_]{2,}/g, ' ')
    .replace(/^\s*\|+\s*|\s*\|+\s*$/gm, '');

  const isStockOpnameDoc = /\[STOCK\s*OPNAME\]/i.test(text) || /\bSO_ROW\s*:/i.test(text);
  const cleanedLines: string[] = [];
  for (const rawLine of text.split('\n')) {
    let ln = rawLine
      .replace(/\s*\|\s*/g, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
    if (!ln) continue;

    // Buang baris murni sampah (tanpa huruf & tanpa angka, mis. "---", "***" tetap dibiarkan hanya jika pemisah seksi pendek tidak dipakai parser)
    const hasAlnum = /[A-Za-z0-9]/.test(ln);
    if (!hasAlnum) {
      // Pertahankan garis pemisah seksi standar agar parser Dretail tetap mengenali batas blok
      if (/^[-=]{3,}$/.test(ln)) {
        cleanedLines.push(ln);
      }
      continue;
    }

    if (!isStockOpnameDoc) {
      // Buang noise UI modal Pratinjau Settlement (tidak mengubah data struk)
      if (
        /^(?:pratinjau\s+settlement|ringkasan|x|rp\.?|konfirmasi(?:\s+settlement)?|jumlah\s+uang\s+tunai(?:\s+rp\.?)?|selisih\s+uang\s+tunai(?:\s+rp\.?)?)$/i.test(
          ln,
        )
      ) {
        continue;
      }
      // Standarkan ejaan typo OCR umum, angka spasi, header kategori, & metode pembayaran (tanpa mengubah nominal atau nama cabang)
      ln = ln
        .replace(/\bm[o0][z27]{2}a?\b/gi, 'MOZZA')
        .replace(/\bp[o0u]r[s5][it1l\]!)j]+(?=\s|$)/gi, 'PORSI')
        .replace(/\bke\s*c(?:[i1]l\]?|[i1]{1,2}|l)?(?=\s|$)/gi, 'KECIL')
        .replace(/(?<![\d.,:-])(\d{1,3})\s+(000)(?!\d)/g, '$1.$2')
        .replace(
          /\bcategory\s*:\s*(?:cim[o0]l|cih[o0]l)\s+ay[a4]m\b/gi,
          'Category: Cimol Ayam',
        )
        .replace(
          /\bcategory\s*:\s*(?:cim[o0]l|cih[o0]l)\s+be[e3]f\b/gi,
          'Category: Cimol Beef',
        )
        .replace(
          /\bcategory\s*:\s*(?:cim[o0]l|cih[o0]l)\s+b[o0]j[o0]t\b/gi,
          'Category: Cimol Bojot',
        )
        .replace(
          /\bcategory\s*:\s*(?:cim[o0]l|cih[o0]l)\s+m[i1l]x\b/gi,
          'Category: Cimol Mix',
        )
        .replace(
          /\bcategory\s*:\s*(?:cim[o0]l|cih[o0]l)\s+m[o0]z+(?:a(?:rel+a)?)?\b/gi,
          'Category: Cimol Mozza',
        )
        .replace(
          /\bcategory\s*:\s*(?:cim[o0]l|cih[o0]l)\s+ku[a4]h\b/gi,
          'Category: Cimol Kuah',
        )
        .replace(
          /\bcategory\s*:\s*(?:cim[o0]l|cih[o0]l)\s+fr[o0]z[e3]n\b/gi,
          'Category: Cimol Frozen',
        )
        .replace(/\bcim[o0]l\s+fr[o0]z[e3]n\b/gi, 'Cimol Frozen')
        .replace(/\bair\s+mineral(?:\s*600\s*ml)?\b/gi, 'Air Mineral 600 ML')
        .replace(/\bpaper\s*bag\b/gi, 'Paper Bag')
        .replace(/\bpaper\s*bowl(?:\s*\(\s*kuah\s*\))?\b/gi, 'Paper Bowl (Kuah)')
        .replace(/\bqr\s*bca\b/gi, 'QR BCA')
        .replace(/\btik\s*tok\s*go\b/gi, 'TIKTOK GO')
        .replace(/\bcash\b(?=\s+\d)/gi, 'CASH');
    }

    cleanedLines.push(ln);
  }

  return cleanedLines.join('\n');
}

/**
 * Menilai kualitas & keterbacaan hasil teks OCR penjualan sebelum diterima sebagai
 * hasil scan valid. Dipakai terutama untuk menolak hasil Offline OCR berupa noise/sampah
 * agar UI tidak menandai "Terdeteksi dari Struk" pada data gagal atau data sesi lama.
 */
export function assessSalesOcrTextQuality(rawText: string): SalesOcrQualityReport {
  const cleaned = cleanOcrNoiseAndStandardizeTerms(rawText || '');
  const lines = cleaned
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && /[A-Za-z0-9]/.test(l));

  if (lines.length === 0) {
    return {
      isReadable: false,
      score: 0,
      nonEmptyLines: 0,
      alnumRatio: 0,
      matchedKeywords: [],
      hasStructuredItemOrAmount: false,
      reason: 'Teks hasil pemindaian kosong atau hanya berisi simbol tidak terbaca.',
    };
  }

  const compact = cleaned.replace(/\s+/g, '');
  const alnumCount = (compact.match(/[A-Za-z0-9]/g) ?? []).length;
  const alnumRatio = compact.length > 0 ? alnumCount / compact.length : 0;

  const keywordChecks: Array<{label: string; re: RegExp}> = [
    {label: 'Shift Report', re: /\bshift\s*report\b/i},
    {label: 'Report No', re: /\breport\s*no\b/i},
    {label: 'Category', re: /\bcategory\s*:/i},
    {label: 'ITEM SALES', re: /\bitem\s*sales\b/i},
    {label: 'GROSS SALES', re: /\bgross\s*sales\b/i},
    {label: 'OMSET', re: /\bomset\b/i},
    {label: 'METHOD OF PAYMENT', re: /\bmethod\s*of\s*payment\b/i},
    {label: 'CASH', re: /\bcash\b/i},
    {label: 'QR BCA', re: /\bqr\s*bca\b/i},
    {label: 'TIKTOK GO', re: /\btiktok\s*go\b/i},
    {label: 'Total', re: /\btotal\b/i},
    {label: 'Cimol', re: /\bcim[o0]l\b|\bmix\b/i},
    {label: 'Z-Report', re: /\bz[-\s]*report\b|\bpowered\s+by\s+klikit\b/i},
    {label: 'Stock Opname', re: /\[STOCK\s*OPNAME\]|\bSO_ROW\s*:/i},
  ];
  const matchedKeywords = keywordChecks
    .filter((item) => item.re.test(cleaned))
    .map((item) => item.label);

  // Cek baris item/nominal yang punya struktur uang (mis. 6.000, 11.000, 22.000, Rp15.000)
  const amountMatches =
    cleaned.match(/\b\d{1,3}(?:[.,]\d{3})+\b|\brp\.?\s*\d[\d.,]*/gi) ?? [];
  const hasStructuredItemOrAmount =
    amountMatches.length >= 1 &&
    (matchedKeywords.some((k) =>
      ['Cimol', 'Category', 'ITEM SALES', 'OMSET', 'CASH', 'QR BCA', 'TIKTOK GO', 'Z-Report'].includes(k),
    ) ||
      amountMatches.length >= 3);

  let score = 0;
  if (alnumRatio >= 0.72) score += 25;
  else if (alnumRatio >= 0.55) score += 15;
  else if (alnumRatio >= 0.4) score += 5;

  if (lines.length >= 8) score += 20;
  else if (lines.length >= 4) score += 12;
  else if (lines.length >= 2) score += 5;

  score += Math.min(35, matchedKeywords.length * 7);
  if (hasStructuredItemOrAmount) score += 20;
  score = Math.min(100, score);

  const isStockOpname = matchedKeywords.includes('Stock Opname');
  const isReadable = isStockOpname
    ? lines.length >= 2
    : alnumRatio >= 0.42 &&
      (score >= 38 || (matchedKeywords.length >= 2 && hasStructuredItemOrAmount)) &&
      (hasStructuredItemOrAmount || matchedKeywords.length >= 3);

  let reason: string | null = null;
  if (!isReadable) {
    if (lines.length <= 2) {
      reason = 'Hasil teks terlalu sedikit (kurang dari 3 baris terbaca).';
    } else if (alnumRatio < 0.42) {
      reason = 'Terlalu banyak karakter acak atau noise pada hasil scan.';
    } else if (matchedKeywords.length === 0) {
      reason = 'Tidak ditemukan kata kunci struk (Shift Report, Category, ITEM SALES, atau OMSET).';
    } else {
      reason = 'Struktur item atau nominal struk belum terbaca dengan jelas.';
    }
  }

  return {
    isReadable,
    score,
    nonEmptyLines: lines.length,
    alnumRatio: Number(alnumRatio.toFixed(2)),
    matchedKeywords,
    hasStructuredItemOrAmount,
    reason,
  };
}

/**
 * Merapikan tampilan visual & normalisasi teks hasil OCR penjualan (ONLINE maupun OFFLINE)
 * tanpa mengarang angka maupun nama cabang. Membersihkan simbol sampah, menggabungkan nama
 * menu terpotong antarbaris, dan menstandarkan ejaan kategori/item/metode pembayaran.
 */
export function neatSalesOcrText(rawText: string): string {
  if (!rawText) return '';
  let normalized = cleanOcrNoiseAndStandardizeTerms(rawText);

  if (/\[STOCK\s*OPNAME\]/i.test(normalized) || /\bSO_ROW\s*:/i.test(normalized)) {
    normalized = normalized
      .replace(
        /\s+(?=Tanggal\s*SO\s*:|Nama\s*Outlet\s*:|Petugas\s*SO\s*:|SO_ROW\s*:|Ringkasan\s*SO\b)/gi,
        '\n',
      )
      .replace(/(\[STOCK\s*OPNAME\])\s+/gi, '$1\n');
  }

  // Jika hasil Online OCR (mis. dari proxy Apps Script) berupa 1 baris panjang dipisah koma (", "),
  // ubah pemisah ", " menjadi baris baru agar mudah dicek & diedit tanpa mengubah kata/angka apa pun.
  const nonEmptyLinesBefore = normalized.split('\n').filter((l) => l.trim()).length;
  const hasReceiptMarkers =
    /\b(?:shift\s*report|report\s*no|category\s*:|summary\s*sales|method\s*of\s*payment|item\s*sales|cash\s*in\s*cash\s*out|total\s*qty\s*item)\b/i.test(
      normalized,
    );
  const commaSepCount = (normalized.match(/,\s+/g) ?? []).length;
  if (
    hasReceiptMarkers &&
    commaSepCount >= 4 &&
    nonEmptyLinesBefore <= Math.max(4, Math.floor(commaSepCount / 2))
  ) {
    normalized = normalized.replace(/,\s+(?=[A-Za-z0-9(\[-])/g, '\n');
  }

  const isStockOpnameDoc =
    /\[STOCK\s*OPNAME\]/i.test(normalized) || /\bSO_ROW\s*:/i.test(normalized);
  const isKlikitDocEarly =
    /\b(?:z[-\s]*report|powered\s+by\s+klikit|rekap\s+(?:penjualan|item|metode\s+pembayaran|channel\s+pembayaran))\b/i.test(
      normalized,
    );
  if (!isStockOpnameDoc && !isKlikitDocEarly && hasReceiptMarkers) {
    // Pecah teks Dretail 1 baris yang menempel tanpa spasi/baris baru sebelum menggabung baris wrap
    normalized = splitGluedDretailLines(normalized);
    // Pisahkan header seksi bertitik dua yang menempel satu baris (tanpa mengubah angka/nama item)
    normalized = normalized.replace(
      /\b(MODIFIER|SUMMARY\s*SALES|METHOD\s*OF\s*PAYMENT|JENIS\s*PEMESANAN|VOID|Cash\s*In\s*Cash\s*Out)\s*:\s+(?=\S)/gi,
      '$1:\n',
    );
    // Gabungkan otomatis baris nama menu Dretail yang terpotong/wrap (mis. CIMOL AY + AM PORSI BESAR, CIMOL MO + ZZA PORSI BESAR)
    normalized = mergeWrappedOcrMenuLines(normalized);
  }

  let lines = normalized.split('\n').map((line) =>
    line
      .replace(/[ \t]+$/g, '')
      .replace(/[ \t]{3,}/g, '  '),
  );

  // Rapikan visual baris tabel Z-Report Klikit yang terbungkus (mis. "Add Order -" + "CASH Rp411.000",
  // atau "Cimol\nAyam Mix\nBeef\n1 Rp22.000") tanpa menghapus kata/angka apa pun.
  const isKlikitDoc =
    /\b(?:z[-\s]*report|powered\s+by\s+klikit|rekap\s+(?:penjualan|item|metode\s+pembayaran|channel\s+pembayaran))\b/i.test(
      normalized,
    );
  if (isKlikitDoc) {
    const merged: string[] = [];
    const isKlikitSectionHeading = (ln: string): boolean =>
      /^(?:z[-\s]*report|tanggal\s+dicetak|ringkasan\b|rekap\b|manajer\b|waktu\b|saldo\b|cash\s+(?:in|out)\b|provider\b|item\s+kuantitas|modifier\s+kuantitas|metode\s*$|channel\s*$|total\b|net\b|merchant\b|platform\b|biaya\b|penjualan\b|powered\s+by\b)/i.test(
        ln,
      );
    const hasRpOrQtyEnding = (ln: string): boolean =>
      /(?:[-+]?(?:rp|idr)\.?\s*\d[\d.,]*)$/i.test(ln) ||
      (/\s\d{1,4}$/.test(ln) && !/\b(?:level|lvl|lv|mineral)\s*\d+$/i.test(ln));
    const isContinuationFragment = (cur: string, next: string): boolean => {
      if (!cur || !next) return false;
      if (/^(?:Add Order\s*-|klikit Add Order)\s*$/i.test(cur)) return true;
      if (/^Add Order\s*-\s*QR$/i.test(cur) && /^PAYMENT\b/i.test(next)) return true;
      if (/^(?:Add Order\s*-\s*QR\s+PAYMENT|klikit Add Order\s*-\s*(?:CASH|QRIS|TIKTOK GO))$/i.test(cur) && /^[-+]?(?:rp|idr)/i.test(next)) {
        return true;
      }
      if (/^Saldo Kas$/i.test(cur) && /^Tutup\b/i.test(next)) return true;
      if (/^Waktu$/i.test(cur) && /^penutupan\b/i.test(next)) return true;
      if (/^(?:\(\s*pilihan\s*\)|cimol\b|paket\b|add\s+order\b|klikit\s+add\s+order\b)/i.test(next)) {
        return false;
      }
      if (
        !hasRpOrQtyEnding(cur) &&
        !isKlikitSectionHeading(cur) &&
        !isKlikitSectionHeading(next) &&
        cur.length <= 40 &&
        next.length <= 48 &&
        !/\d{1,2}[-/]\d{1,2}[-/]\d{2,4}/.test(cur) &&
        (/\b(?:Cimol|Double|Porsi|Mix|Kuah|\(Pilihan\)|Diseduh|Ayam|Mozzarella|Beef|Asin|Bawang|Balado|Barbeque|Daun|Jagung|Level|Sangat|Tidak|PAYMENT|Add Order|klikit)\b/i.test(
          cur,
        ) ||
          /^\d{1,4}\s+[-+]?(?:rp|idr)/i.test(next) ||
          /^[-+]?(?:rp|idr)\.?\s*\d/i.test(next))
      ) {
        return true;
      }
      return false;
    };

    for (let i = 0; i < lines.length; i++) {
      let current = lines[i].trim();
      if (!current) {
        merged.push('');
        continue;
      }
      let joinCount = 0;
      while (
        joinCount < 4 &&
        i + 1 < lines.length &&
        lines[i + 1].trim() &&
        isContinuationFragment(current, lines[i + 1].trim())
      ) {
        i++;
        joinCount++;
        current = `${current} ${lines[i].trim()}`.replace(/\s{2,}/g, ' ');
        if (hasRpOrQtyEnding(current)) break;
      }
      merged.push(current);
    }
    lines = merged;
  }

  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export const neatOnlineSalesOcrText = neatSalesOcrText;

export interface SuspiciousSyncGuardResult<
  T extends {
    subItems: Array<{name: string; qty: number; price?: number; lineTotal?: number}>;
    totalItemSoldReceipt?: number | null;
    parsedItemsOmset?: number;
    detectedPayments: {
      grossSales?: number;
      qrBca: number;
      tiktokGo: number;
      gofood?: number;
      tiktokGoDiscount: number;
      cashOut?: number;
      cashIn?: number;
      totalCash: number;
      totalOmset: number;
      printedOmset?: number;
      printedDiscount?: number;
    };
  },
> {
  sanitized: T;
  warnings: string[];
}

const MAX_REASONABLE_ITEM_QTY = 1500;
const MAX_REASONABLE_UNIT_PRICE = 500_000;
const MAX_REASONABLE_ITEM_LINE_TOTAL = 15_000_000;
const MAX_REASONABLE_MONEY = 50_000_000;

/**
 * Menjaga angka/baris meragukan agar tidak diam-diam merusak hitungan/form
 * saat sinkronisasi OCR penjualan (online & offline), tanpa mengubah atau
 * menghapus isi kotak teks hasil OCR.
 */
export function guardSuspiciousSalesNumbers<
  T extends {
    subItems: Array<{name: string; qty: number; price?: number; lineTotal?: number}>;
    totalItemSoldReceipt?: number | null;
    parsedItemsOmset?: number;
    detectedPayments: {
      grossSales?: number;
      qrBca: number;
      tiktokGo: number;
      gofood?: number;
      tiktokGoDiscount: number;
      cashOut?: number;
      cashIn?: number;
      totalCash: number;
      totalOmset: number;
      printedOmset?: number;
      printedDiscount?: number;
    };
  },
>(parsed: T): SuspiciousSyncGuardResult<T> {
  const warnings: string[] = [];
  const receiptTotalQty =
    typeof parsed.totalItemSoldReceipt === 'number' && parsed.totalItemSoldReceipt > 0
      ? parsed.totalItemSoldReceipt
      : 0;

  const nextSubItems = parsed.subItems.filter((item) => {
    if (!Number.isFinite(item.qty) || item.qty < 0 || item.qty > MAX_REASONABLE_ITEM_QTY) {
      warnings.push(
        `Qty "${item.name}" (${item.qty}) tampak tidak wajar dan ditahan dari hitungan.`,
      );
      return false;
    }
    if (receiptTotalQty > 0 && item.qty > Math.max(25, receiptTotalQty * 2)) {
      warnings.push(
        `Qty "${item.name}" (${item.qty}) jauh melebihi total struk (${receiptTotalQty}) dan ditahan dari hitungan.`,
      );
      return false;
    }
    if (
      typeof item.price === 'number' &&
      (!Number.isFinite(item.price) || item.price < 0 || item.price > MAX_REASONABLE_UNIT_PRICE)
    ) {
      warnings.push(
        `Harga satuan "${item.name}" (${item.price.toLocaleString('id-ID')}) tampak tidak wajar dan diabaikan dari hitungan.`,
      );
      return false;
    }
    if (
      typeof item.lineTotal === 'number' &&
      (!Number.isFinite(item.lineTotal) ||
        item.lineTotal < 0 ||
        item.lineTotal > MAX_REASONABLE_ITEM_LINE_TOTAL)
    ) {
      warnings.push(
        `Subtotal "${item.name}" (${item.lineTotal.toLocaleString('id-ID')}) tampak tidak wajar dan ditahan dari hitungan.`,
      );
      return false;
    }
    return true;
  });

  const clampMoney = (label: string, val: number | undefined): number => {
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) return 0;
    if (val > MAX_REASONABLE_MONEY) {
      warnings.push(
        `Nominal ${label} (${val.toLocaleString('id-ID')}) melebihi batas wajar dan ditahan (0).`,
      );
      return 0;
    }
    return val;
  };

  const dp = parsed.detectedPayments;
  const nextPayments = {
    ...dp,
    grossSales: clampMoney('Gross Sales', dp.grossSales),
    qrBca: clampMoney('QR BCA', dp.qrBca),
    tiktokGo: clampMoney('TikTok Go', dp.tiktokGo),
    gofood: clampMoney('GoFood', dp.gofood),
    tiktokGoDiscount: clampMoney('Diskon', dp.tiktokGoDiscount),
    cashOut: clampMoney('Cash Out', dp.cashOut),
    cashIn: clampMoney('Cash In', dp.cashIn),
    totalCash: clampMoney('Total Cash', dp.totalCash),
    totalOmset: clampMoney('Total Omset', dp.totalOmset),
    printedOmset: clampMoney('Omset Struk', dp.printedOmset),
    printedDiscount: clampMoney('Diskon Struk', dp.printedDiscount),
  };

  const droppedAnyItem = nextSubItems.length !== parsed.subItems.length;
  let baseSanitized: T = {
    ...parsed,
    subItems: nextSubItems,
    detectedPayments: nextPayments,
  };

  if (
    droppedAnyItem &&
    'detectedBreakdown' in parsed &&
    'kuahVariants' in parsed &&
    'mixSales' in parsed &&
    'itemImpacts' in parsed
  ) {
    baseSanitized = rebuildParsedReceiptAggregates(
      baseSanitized as unknown as SanitizableParsedReceipt,
      true,
    ) as unknown as T;
  }

  const recomputedItemsOmset = nextSubItems.reduce(
    (sum, it) => sum + (it.lineTotal ?? (it.price ?? 0) * it.qty),
    0,
  );
  if (
    nextPayments.printedOmset &&
    nextPayments.printedOmset > 0 &&
    recomputedItemsOmset > Math.max(500_000, nextPayments.printedOmset * 3)
  ) {
    warnings.push(
      `Total omset item (${recomputedItemsOmset.toLocaleString('id-ID')}) jauh lebih besar daripada omset struk (${nextPayments.printedOmset.toLocaleString('id-ID')}). Periksa ulang teks di atas sebelum memakai hasil.`,
    );
  }

  return {
    sanitized: {
      ...baseSanitized,
      subItems: nextSubItems,
      ...(typeof parsed.parsedItemsOmset === 'number'
        ? {parsedItemsOmset: recomputedItemsOmset}
        : {}),
      detectedPayments: baseSanitized.detectedPayments ?? nextPayments,
    },
    warnings,
  };
}

// ============================================================================
// Pure-JS Offline PDF Text Extractor (tanpa library tambahan)
// Mendukung PDF Z-Report berbasis FlateDecode + ToUnicode CMap di mode Offline.
// ============================================================================

async function inflatePdfStreamBytes(rawBytes: Uint8Array, isFlate: boolean): Promise<Uint8Array> {
  if (!isFlate) return rawBytes;
  if (typeof DecompressionStream !== 'function') {
    throw new Error('Browser tidak mendukung DecompressionStream untuk membaca PDF offline.');
  }

  const tryDecompress = async (format: 'deflate' | 'deflate-raw'): Promise<Uint8Array> => {
    const copy = new Uint8Array(rawBytes.byteLength);
    copy.set(rawBytes);
    const ds = new DecompressionStream(format);
    const stream = new Blob([copy]).stream().pipeThrough(ds);
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  };

  try {
    return await tryDecompress('deflate');
  } catch {
    return tryDecompress('deflate-raw');
  }
}

function bytesToLatin1(bytes: Uint8Array): string {
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return out;
}

function latin1ToBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    out[i] = str.charCodeAt(i) & 0xff;
  }
  return out;
}

function decodeHexUtf16(hexStr: string): string {
  const clean = hexStr.replace(/\s+/g, '');
  if (!clean) return '';
  let result = '';
  if (clean.length <= 2) {
    const cp = parseInt(clean, 16);
    return Number.isFinite(cp) ? String.fromCharCode(cp) : '';
  }
  for (let i = 0; i + 3 < clean.length; i += 4) {
    const cp = parseInt(clean.slice(i, i + 4), 16);
    if (Number.isFinite(cp) && cp > 0) {
      result += String.fromCharCode(cp);
    }
  }
  return result;
}

function parseToUnicodeCMap(cmapText: string): Map<number, string> {
  const map = new Map<number, string>();

  const bfCharRe = /beginbfchar\s*([\s\S]*?)endbfchar/g;
  let m: RegExpExecArray | null;
  while ((m = bfCharRe.exec(cmapText)) !== null) {
    const pairRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    let pm: RegExpExecArray | null;
    while ((pm = pairRe.exec(m[1])) !== null) {
      const src = parseInt(pm[1], 16);
      const dst = decodeHexUtf16(pm[2]);
      if (Number.isFinite(src) && dst) {
        map.set(src, dst);
      }
    }
  }

  const bfRangeRe = /beginbfrange\s*([\s\S]*?)endbfrange/g;
  while ((m = bfRangeRe.exec(cmapText)) !== null) {
    const lines = m[1].split(/\r?\n/);
    for (const line of lines) {
      const rangeM = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/.exec(line);
      if (rangeM) {
        const start = parseInt(rangeM[1], 16);
        const end = parseInt(rangeM[2], 16);
        const dstStart = parseInt(rangeM[3], 16);
        if (Number.isFinite(start) && Number.isFinite(end) && Number.isFinite(dstStart) && end - start <= 1024) {
          for (let code = start; code <= end; code++) {
            const cp = dstStart + (code - start);
            if (cp > 0) map.set(code, String.fromCharCode(cp));
          }
        }
      }
    }
  }

  return map;
}

function decodePdfLiteralString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[++i];
      if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else if (next === 't') out += '\t';
      else if (/[0-7]/.test(next)) {
        let oct = next;
        for (let k = 0; k < 2 && i + 1 < raw.length && /[0-7]/.test(raw[i + 1]); k++) {
          oct += raw[++i];
        }
        out += String.fromCharCode(parseInt(oct, 8));
      } else {
        out += next;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

function decodeHexWithFontMap(hex: string, cmap?: Map<number, string>): string {
  const clean = hex.replace(/\s+/g, '');
  if (!clean) return '';
  if (!cmap || cmap.size === 0) {
    let txt = '';
    for (let i = 0; i + 1 < clean.length; i += 2) {
      const code = parseInt(clean.slice(i, i + 2), 16);
      if (code >= 32 && code <= 126) txt += String.fromCharCode(code);
    }
    return txt;
  }

  // Coba 2-byte CID terlebih dahulu (standar Type0 / dart_pdf), lalu 1-byte jika perlu
  let out = '';
  let matched = 0;
  if (clean.length % 4 === 0) {
    for (let i = 0; i + 3 < clean.length; i += 4) {
      const code = parseInt(clean.slice(i, i + 4), 16);
      const mapped = cmap.get(code);
      if (mapped) {
        out += mapped;
        matched++;
      } else if (code === 0x0020) {
        out += ' ';
      }
    }
    if (matched > 0) return out;
  }

  out = '';
  for (let i = 0; i + 1 < clean.length; i += 2) {
    const code = parseInt(clean.slice(i, i + 2), 16);
    const mapped = cmap.get(code);
    if (mapped) out += mapped;
    else if (code >= 32 && code <= 126) out += String.fromCharCode(code);
  }
  return out;
}

/**
 * Ekstrak teks terstruktur dari file PDF (mis. Z-Report klikit) secara 100% offline.
 */
export async function extractOfflinePdfTextFromDataUrl(pdfDataUrl: string): Promise<string> {
  const blob = dataUrlToBlobSafe(pdfDataUrl, 'application/pdf');
  const buf = new Uint8Array(await blob.arrayBuffer());
  const rawLatin = bytesToLatin1(buf);

  const objects = new Map<string, string>();
  const objRegex = /(\d+)\s+\d+\s+obj\b([\s\S]*?)endobj/g;
  let objMatch: RegExpExecArray | null;
  while ((objMatch = objRegex.exec(rawLatin)) !== null) {
    objects.set(objMatch[1], objMatch[2]);
  }

  const getDecompressedStream = async (objBody: string): Promise<string | null> => {
    const sm = /<<([\s\S]*?)>>\s*stream\r?\n([\s\S]*?)\r?\n?endstream/.exec(objBody);
    if (!sm) return null;
    const dict = sm[1];
    const streamRaw = sm[2].replace(/\r?\n$/, '');
    const isFlate = /\/FlateDecode\b/.test(dict);
    if (/\/Subtype\s*\/Image\b/.test(dict)) return null;
    const bytes = await inflatePdfStreamBytes(latin1ToBytes(streamRaw), isFlate);
    return bytesToLatin1(bytes);
  };

  // Kumpulkan pemetaan Font (/F5 -> object id -> ToUnicode CMap)
  const fontCmapsByName = new Map<string, Map<number, string>>();
  const fontRefRe = /\/(F\w+)\s+(\d+)\s+\d+\s+R/g;
  let fm: RegExpExecArray | null;
  while ((fm = fontRefRe.exec(rawLatin)) !== null) {
    const fontName = fm[1];
    const fontObj = objects.get(fm[2]);
    if (!fontObj) continue;
    const toUniM = /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(fontObj);
    if (toUniM) {
      const cmapObj = objects.get(toUniM[1]);
      if (cmapObj) {
        const cmapText = await getDecompressedStream(cmapObj);
        if (cmapText) {
          fontCmapsByName.set(fontName, parseToUnicodeCMap(cmapText));
        }
      }
    }
  }

  // Kumpulkan stream konten halaman
  const contentStreamIds = new Set<string>();
  const contentsArrayRe = /\/Contents\s*\[([^\]]+)\]/g;
  let cm: RegExpExecArray | null;
  while ((cm = contentsArrayRe.exec(rawLatin)) !== null) {
    const refRe = /(\d+)\s+\d+\s+R/g;
    let rm: RegExpExecArray | null;
    while ((rm = refRe.exec(cm[1])) !== null) {
      contentStreamIds.add(rm[1]);
    }
  }
  const contentsSingleRe = /\/Contents\s+(\d+)\s+\d+\s+R/g;
  while ((cm = contentsSingleRe.exec(rawLatin)) !== null) {
    contentStreamIds.add(cm[1]);
  }

  const pageStreams: string[] = [];
  for (const id of contentStreamIds) {
    const body = objects.get(id);
    if (!body) continue;
    const textStream = await getDecompressedStream(body);
    if (textStream && /\bBT\b/.test(textStream)) {
      pageStreams.push(textStream);
    }
  }

  if (pageStreams.length === 0) {
    for (const [, body] of objects.entries()) {
      if (!/\/Type\s*\/Font|ToUnicode|\/Subtype\s*\/Image/.test(body)) {
        try {
          const textStream = await getDecompressedStream(body);
          if (textStream && /\bBT\b/.test(textStream) && /\b(?:Tj|TJ)\b/.test(textStream)) {
            pageStreams.push(textStream);
          }
        } catch {
          // Skip non-content streams
        }
      }
    }
  }

  interface PdfSpan {
    x: number;
    y: number;
    text: string;
  }

  const allLines: string[] = [];

  for (const content of pageStreams) {
    const spans: PdfSpan[] = [];
    const btBlocks = content.match(/\bBT\b[\s\S]*?\bET\b/g) ?? [];
    let ctmStack: Array<[number, number]> = [[0, 0]];

    // Lacak posisi q / cm sederhana agar koordinat Y absolut antar blok BT akurat
    const tokenRe = /\bq\b|\bQ\b|(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+cm\b|\bBT\b[\s\S]*?\bET\b/g;
    let tm: RegExpExecArray | null;
    const fallbackWalk = btBlocks.length > 0;
    if (fallbackWalk) {
      while ((tm = tokenRe.exec(content)) !== null) {
        const tok = tm[0];
        if (tok === 'q') {
          ctmStack.push([...ctmStack[ctmStack.length - 1]] as [number, number]);
        } else if (tok === 'Q') {
          if (ctmStack.length > 1) ctmStack.pop();
        } else if (tm[5] !== undefined && tm[6] !== undefined) {
          const cur = ctmStack[ctmStack.length - 1];
          ctmStack[ctmStack.length - 1] = [
            cur[0] + parseFloat(tm[5]),
            cur[1] + parseFloat(tm[6]),
          ];
        } else if (tok.startsWith('BT')) {
          const curOffset = ctmStack[ctmStack.length - 1];
          let currentFont = '';
          let curX = curOffset[0];
          let curY = curOffset[1];

          const opRe =
            /\/(F\w+)\s+[\d.]+\s+Tf|(-?[\d.]+)\s+(-?[\d.]+)\s+T[dD]|(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+Tm|\[([^\]]*)\]\s*TJ|\(([^)]*(?:\\.[^)]*)*)\)\s*Tj|<([0-9A-Fa-f]+)>\s*Tj/g;
          let om: RegExpExecArray | null;
          while ((om = opRe.exec(tok)) !== null) {
            if (om[1]) {
              currentFont = om[1];
            } else if (om[2] !== undefined && om[3] !== undefined) {
              curX += parseFloat(om[2]);
              curY += parseFloat(om[3]);
            } else if (om[8] !== undefined && om[9] !== undefined) {
              curX = curOffset[0] + parseFloat(om[8]);
              curY = curOffset[1] + parseFloat(om[9]);
            } else if (om[10] !== undefined) {
              const cmap = fontCmapsByName.get(currentFont);
              let text = '';
              const arrRe = /<([0-9A-Fa-f]+)>|\(([^)]*(?:\\.[^)]*)*)\)|(-?[\d.]+)/g;
              let am: RegExpExecArray | null;
              while ((am = arrRe.exec(om[10])) !== null) {
                if (am[1]) text += decodeHexWithFontMap(am[1], cmap);
                else if (am[2]) text += decodePdfLiteralString(am[2]);
                else if (am[3] && parseFloat(am[3]) < -120) text += ' ';
              }
              if (text.trim()) {
                spans.push({x: curX, y: curY, text: text.trim()});
              }
            } else if (om[11] !== undefined) {
              const t = decodePdfLiteralString(om[11]).trim();
              if (t) spans.push({x: curX, y: curY, text: t});
            } else if (om[12] !== undefined) {
              const t = decodeHexWithFontMap(om[12], fontCmapsByName.get(currentFont)).trim();
              if (t) spans.push({x: curX, y: curY, text: t});
            }
          }
        }
      }
    }

    // Kelompokkan span mengikuti urutan stream agar kolom kiri yang terbungkus beberapa baris
    // tetap menyatu dengan kolom Qty & Rp yang berada di tengah rentang Y baris tersebut.
    const groupedRows: PdfSpan[][] = [];
    let currentRow: PdfSpan[] = [];
    let rowMinY = 0;
    let rowMaxY = 0;
    let rowLastX = 0;
    let rowHasRightCol = false;

    const flushRow = () => {
      if (currentRow.length > 0) {
        groupedRows.push(currentRow);
        currentRow = [];
      }
      rowHasRightCol = false;
    };

    const isRightValueCol = (sp: PdfSpan): boolean =>
      sp.x >= 55 && (/^[-+]?\s*(?:rp|idr)/i.test(sp.text) || /^\d{1,5}$/.test(sp.text) || /\d[.,]\d{3}/.test(sp.text));

    for (const sp of spans) {
      if (currentRow.length === 0) {
        currentRow = [sp];
        rowMinY = sp.y;
        rowMaxY = sp.y;
        rowLastX = sp.x;
        rowHasRightCol = isRightValueCol(sp);
        continue;
      }

      const withinYBand = sp.y >= rowMinY - 4.5 && sp.y <= rowMaxY + 4.5;
      const isLeftColWrap =
        !rowHasRightCol &&
        !isRightValueCol(sp) &&
        sp.x < 105 &&
        rowLastX < 85 &&
        !(rowLastX >= 65 && sp.x < 35) &&
        rowMinY - sp.y > 0 &&
        rowMinY - sp.y <= 18.5;

      if (withinYBand || isLeftColWrap) {
        currentRow.push(sp);
        if (sp.y < rowMinY) rowMinY = sp.y;
        if (sp.y > rowMaxY) rowMaxY = sp.y;
        rowLastX = sp.x;
        if (isRightValueCol(sp)) rowHasRightCol = true;
      } else {
        flushRow();
        currentRow = [sp];
        rowMinY = sp.y;
        rowMaxY = sp.y;
        rowLastX = sp.x;
        rowHasRightCol = isRightValueCol(sp);
      }
    }
    flushRow();

    for (const row of groupedRows) {
      const lineText = row.map((r) => r.text).join(' ').replace(/\s{2,}/g, ' ').trim();
      if (lineText) {
        allLines.push(lineText);
      }
    }
  }

  const combined = allLines.join('\n').trim();
  if (!combined) {
    throw new Error(
      'PDF ini tidak memuat lapisan teks (kemungkinan hasil scan gambar). Gunakan mode Online AI untuk membaca PDF ini.',
    );
  }
  return combined;
}
