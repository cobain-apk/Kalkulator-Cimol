export interface PreprocessImageOptions {
  /** Sisi terpanjang maksimal gambar output dalam rentang 1000px–1200px (default 1100px). */
  maxWidth?: number;
  /** Alias eksplisit untuk batas sisi terpanjang gambar (1000px–1200px). */
  maxLongSide?: number;
  /** Batas total piksel kanvas untuk mencegah kehabisan memori di perangkat mobile. */
  maxPixels?: number;
  /** Kualitas JPEG awal (0..1, default 0.76). */
  quality?: number;
  /** Batas ukuran byte estimasi hasil dataURL (default 280 KB) agar cepat & ringan. */
  targetMaxBytes?: number;
  /** Opsional: tingkatkan kontras ringan sambil tetap menjaga warna asli (default false agar cepat). */
  enhanceContrast?: boolean;
  /** Faktor penguatan kontras ringan (default 1.18). */
  contrast?: number;
  /** Rotasi searah jarum jam dalam derajat (0, 90, 180, 270). */
  rotationDeg?: 0 | 90 | 180 | 270;
}

export interface PreprocessedImageResult {
  dataUrl: string;
  blob: Blob;
  mimeType: string;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  estimatedBytes: number;
}

const MIN_ALLOWED_LONG_SIDE = 1000;
const DEFAULT_MAX_LONG_SIDE = 1100;
const MAX_ALLOWED_LONG_SIDE = 1200;
const DEFAULT_MAX_PIXELS = 1_440_000;
const DEFAULT_JPEG_QUALITY = 0.76;
const DEFAULT_TARGET_MAX_BYTES = 280_000;
const DEFAULT_CONTRAST = 1.18;
const CONTRAST_PIVOT = 136;

export function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  return Math.floor((base64.length * 3) / 4);
}

/**
 * Menyesuaikan ekstensi nama file gambar agar cocok dengan MIME hasil redraw kanvas.
 */
export function normalizeImageFileName(
  fileName: string,
  mimeType = 'image/jpeg',
): string {
  const cleanName = (fileName || 'receipt').trim() || 'receipt';
  const ext =
    mimeType === 'image/png'
      ? 'png'
      : mimeType === 'image/webp'
        ? 'webp'
        : 'jpg';
  const base = cleanName.replace(/\.[^./\\]+$/, '') || 'receipt';
  return `${base}.${ext}`;
}

/**
 * Mengonversi data URL menjadi Blob secara sinkron & deterministik tanpa `fetch(dataUrl)`
 * sehingga aman dari pembatasan CSP / WebView di berbagai HP.
 */
export function dataUrlToBlob(
  dataUrl: string,
  fallbackMimeType = 'image/jpeg',
): Blob {
  if (!dataUrl || typeof dataUrl !== 'string') {
    throw new Error('Data URL gambar kosong.');
  }
  const trimmed = dataUrl.trim();
  const commaIdx = trimmed.indexOf(',');
  if (!trimmed.startsWith('data:') || commaIdx < 0) {
    throw new Error('Format data URL gambar tidak valid.');
  }

  const header = trimmed.slice(5, commaIdx);
  const payload = trimmed.slice(commaIdx + 1);
  if (!payload) {
    throw new Error('Isi data gambar kosong.');
  }

  const isBase64 = /;base64/i.test(header);
  const headerMime = header.split(';')[0]?.trim();
  const resolvedMime =
    headerMime && headerMime.startsWith('image/')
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
    throw new Error('Ukuran byte gambar hasil konversi kosong.');
  }

  const arrayBuffer = new ArrayBuffer(bytes.length);
  new Uint8Array(arrayBuffer).set(bytes);
  return new Blob([arrayBuffer], {type: resolvedMime});
}

/**
 * Mengonversi data URL hasil redraw kanvas menjadi objek `File` yang valid untuk OCR
 * dengan `mimeType` dan ekstensi nama file yang konsisten.
 */
export function dataUrlToImageFile(
  dataUrl: string,
  fileName = 'receipt.jpg',
  mimeType = 'image/jpeg',
): File {
  const blob = dataUrlToBlob(dataUrl, mimeType);
  const resolvedMime = blob.type || mimeType || 'image/jpeg';
  const normalizedName = normalizeImageFileName(fileName, resolvedMime);
  const file = new File([blob], normalizedName, {
    type: resolvedMime,
    lastModified: Date.now(),
  });
  if (file.size === 0) {
    throw new Error('File gambar hasil konversi kosong.');
  }
  return file;
}

/**
 * Menghitung dimensi gambar target dengan mempertahankan rasio aspek asli.
 * Hanya mengecilkan gambar bila sisi terpanjang melebihi batas (1000px–1200px, default 1100px)
 * atau total piksel melebihi batas `maxPixels`.
 */
export function computeResizedDimensions(
  srcWidth: number,
  srcHeight: number,
  maxLongSide = DEFAULT_MAX_LONG_SIDE,
  maxPixels = DEFAULT_MAX_PIXELS,
): {width: number; height: number} {
  const safeW = Math.max(1, Math.round(srcWidth));
  const safeH = Math.max(1, Math.round(srcHeight));
  const clampedMaxLongSide = Math.min(
    MAX_ALLOWED_LONG_SIDE,
    Math.max(MIN_ALLOWED_LONG_SIDE, Math.round(maxLongSide || DEFAULT_MAX_LONG_SIDE)),
  );

  let width = safeW;
  let height = safeH;

  const longestSide = Math.max(width, height);
  if (longestSide > clampedMaxLongSide) {
    const scale = clampedMaxLongSide / longestSide;
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
  }

  if (width * height > maxPixels) {
    const pixelScale = Math.sqrt(maxPixels / (width * height));
    width = Math.max(1, Math.round(width * pixelScale));
    height = Math.max(1, Math.round(height * pixelScale));
  }

  return {width, height};
}

/**
 * Membuat Lookup Table (LUT) 256 entri untuk penguatan kontras ringan berbasis luminansi
 * rata-rata, sehingga teks/angka lebih terbaca tanpa mengubah foto menjadi hitam-putih.
 */
export function buildColorContrastLut(
  meanLuminance: number,
  contrast = DEFAULT_CONTRAST,
  pivot = CONTRAST_PIVOT,
): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256);
  const safeContrast = Math.min(1.35, Math.max(1.0, contrast));
  const brightnessLift =
    meanLuminance < 130
      ? Math.min(18, Math.max(0, Math.round((130 - meanLuminance) * 0.25)))
      : 0;

  for (let v = 0; v < 256; v++) {
    const adjusted = Math.round((v - pivot) * safeContrast + pivot + brightnessLift);
    lut[v] = adjusted < 0 ? 0 : adjusted > 255 ? 255 : adjusted;
  }
  return lut;
}

function estimateCanvasMeanLuminance(data: Uint8ClampedArray, totalPixels: number): number {
  if (totalPixels <= 0) return 160;
  const sampleTarget = 8000;
  const pixelStride = Math.max(1, Math.floor(totalPixels / sampleTarget));
  let sum = 0;
  let count = 0;
  for (let p = 0; p < totalPixels; p += pixelStride) {
    const i = p * 4;
    sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    count++;
  }
  return count > 0 ? sum / count : 160;
}

/**
 * Meningkatkan kontras teks & layar secara ringan sambil mempertahankan warna RGB penuh
 * dan tanpa memotong bagian gambar mana pun.
 */
export function applyLightColorContrastToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  contrast = DEFAULT_CONTRAST,
): void {
  try {
    const imgData = ctx.getImageData(0, 0, width, height);
    const data = imgData.data;
    const totalPixels = width * height;
    const meanLum = estimateCanvasMeanLuminance(data, totalPixels);
    const lut = buildColorContrastLut(meanLum, contrast);

    for (let i = 0; i < data.length; i += 4) {
      data[i] = lut[data[i]];
      data[i + 1] = lut[data[i + 1]];
      data[i + 2] = lut[data[i + 2]];
      data[i + 3] = 255;
    }

    ctx.putImageData(imgData, 0, 0);
  } catch {
    // Abaikan gracefully jika akses piksel kanvas dibatasi browser
  }
}

type DrawableImageSource = HTMLImageElement | ImageBitmap;

function getDrawableDimensions(drawable: DrawableImageSource): {
  width: number;
  height: number;
} {
  if ('naturalWidth' in drawable) {
    return {
      width: Math.max(1, drawable.naturalWidth || drawable.width),
      height: Math.max(1, drawable.naturalHeight || drawable.height),
    };
  }
  return {
    width: Math.max(1, drawable.width),
    height: Math.max(1, drawable.height),
  };
}

function loadHtmlImageElement(source: File | Blob | string): Promise<{
  drawable: HTMLImageElement;
  cleanup: () => void;
}> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let objectUrl: string | null = null;
    let cleaned = false;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      img.onload = null;
      img.onerror = null;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
      img.src = '';
    };

    img.onload = () => {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
      resolve({drawable: img, cleanup});
    };

    img.onerror = () => {
      cleanup();
      reject(new Error('File gambar rusak atau tidak dapat diproses.'));
    };

    if (typeof source === 'string') {
      img.src = source;
    } else {
      objectUrl = URL.createObjectURL(source);
      img.src = objectUrl;
    }
  });
}

async function loadDrawableImage(source: File | Blob | string): Promise<{
  drawable: DrawableImageSource;
  cleanup: () => void;
}> {
  // Hormati EXIF orientation secara seragam di iOS/Android menggunakan createImageBitmap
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
                // Ignore cleanup error
              }
            }
          },
        };
      }
      bitmap?.close();
    } catch {
      // Fallback ke HTMLImageElement jika format gambar tidak didukung createImageBitmap
    }
  }
  return loadHtmlImageElement(source);
}

function releaseCanvas(
  canvas: HTMLCanvasElement | null,
  ctx?: CanvasRenderingContext2D | null,
): void {
  if (ctx && canvas && canvas.width > 0 && canvas.height > 0) {
    try {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    } catch {
      // Ignore cleanup errors
    }
  }
  if (canvas) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function encodeCanvasToJpeg(
  canvas: HTMLCanvasElement,
  quality: number,
): {dataUrl: string; blob: Blob; mimeType: string; estimatedBytes: number} {
  if (!canvas || canvas.width <= 0 || canvas.height <= 0) {
    throw new Error('Ukuran kanvas gambar tidak valid untuk diproses.');
  }
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  if (!dataUrl || !dataUrl.startsWith('data:image/') || dataUrl === 'data:,') {
    throw new Error('Gagal mengonversi hasil gambar dari kanvas.');
  }
  const blob = dataUrlToBlob(dataUrl, 'image/jpeg');
  return {
    dataUrl,
    blob,
    mimeType: blob.type || 'image/jpeg',
    estimatedBytes: blob.size || estimateDataUrlBytes(dataUrl),
  };
}

/**
 * Praproses gambar berbasis HTML5 Canvas sebelum masuk ke proses OCR:
 * 1. Menggambar ulang setiap gambar secara penuh warna (tanpa crop/grayscale) dan menghormati orientasi EXIF.
 * 2. Membatasi sisi terpanjang maksimal 1000px–1200px (default 1100px) dengan rasio proporsional tetap.
 * 3. Menggunakan encoding JPEG sinkron yang deterministik (dataUrl + Blob) di bawah targetMaxBytes & langsung membersihkan kanvas/bitmap.
 */
export async function preprocessImageForOcrCanvas(
  source: File | Blob | string,
  options: PreprocessImageOptions = {},
): Promise<PreprocessedImageResult> {
  const {
    maxWidth = DEFAULT_MAX_LONG_SIDE,
    maxLongSide,
    maxPixels = DEFAULT_MAX_PIXELS,
    quality = DEFAULT_JPEG_QUALITY,
    targetMaxBytes = DEFAULT_TARGET_MAX_BYTES,
    enhanceContrast = false,
    contrast = DEFAULT_CONTRAST,
    rotationDeg = 0,
  } = options;

  const {drawable, cleanup} = await loadDrawableImage(source);
  let canvas: HTMLCanvasElement | null = null;
  let ctx: CanvasRenderingContext2D | null = null;

  try {
    const {width: originalWidth, height: originalHeight} = getDrawableDimensions(drawable);
    const isQuarterTurn = rotationDeg === 90 || rotationDeg === 270;
    const requestedMaxLongSide = maxLongSide ?? maxWidth ?? DEFAULT_MAX_LONG_SIDE;

    const {width: drawW, height: drawH} = computeResizedDimensions(
      originalWidth,
      originalHeight,
      requestedMaxLongSide,
      maxPixels,
    );

    const outW = isQuarterTurn ? drawH : drawW;
    const outH = isQuarterTurn ? drawW : drawH;

    canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    ctx = canvas.getContext(
      '2d',
      enhanceContrast ? {willReadFrequently: true} : undefined,
    );
    if (!ctx) {
      throw new Error('Browser tidak mendukung pemrosesan kanvas gambar.');
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, outW, outH);

    ctx.save();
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
    ctx.drawImage(drawable, 0, 0, drawW, drawH);
    ctx.restore();

    if (enhanceContrast) {
      applyLightColorContrastToCanvas(ctx, outW, outH, contrast);
    }

    let encoded = encodeCanvasToJpeg(canvas, quality);

    if (encoded.estimatedBytes > targetMaxBytes) {
      const lighterQuality = Math.max(0.58, Math.min(0.68, quality - 0.1));
      if (lighterQuality < quality) {
        encoded = encodeCanvasToJpeg(canvas, lighterQuality);
      }
    }

    return {
      dataUrl: encoded.dataUrl,
      blob: encoded.blob,
      mimeType: encoded.mimeType,
      width: outW,
      height: outH,
      originalWidth,
      originalHeight,
      estimatedBytes: encoded.estimatedBytes,
    };
  } finally {
    releaseCanvas(canvas, ctx);
    ctx = null;
    canvas = null;
    cleanup();
  }
}

/**
 * Memutar dataUrl foto sebesar 90 derajat tanpa memotong bagian gambar dan langsung
 * membersihkan referensi kanvas sementara setelah selesai.
 */
export async function rotateImageDataUrl90(
  dataUrl: string,
  clockwise = true,
): Promise<{dataUrl: string; mimeType: string}> {
  const result = await preprocessImageForOcrCanvas(dataUrl, {
    rotationDeg: clockwise ? 90 : 270,
    enhanceContrast: false,
    quality: DEFAULT_JPEG_QUALITY,
    maxLongSide: DEFAULT_MAX_LONG_SIDE,
    targetMaxBytes: DEFAULT_TARGET_MAX_BYTES,
  });
  return {dataUrl: result.dataUrl, mimeType: result.mimeType};
}

/**
 * Memproses daftar file secara berurutan (1 per 1) agar penggunaan memori tetap rendah
 * saat mengunggah banyak foto sekaligus (Foto 1, Foto 2, Foto 3, dst.).
 */
export async function preprocessImagesSequentially<T>(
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
