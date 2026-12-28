/**
 * Modul Canvas: Pure Geometry Helpers
 * Fungsi matematika murni (tanpa ketergantungan DOM) untuk perhitungan dimensi kanvas,
 * batas piksel aman, rotasi kelipatan 90°, dan konversi area crop ternormalisasi ke piksel.
 */

export type CanvasRotationDeg = 0 | 90 | 180 | 270;

export interface CanvasSize {
  width: number;
  height: number;
}

export interface CanvasRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Mengecek apakah pasangan lebar/tinggi kanvas valid, positif, dan tidak melebihi batas piksel.
 */
export function isValidCanvasSize(
  width: number,
  height: number,
  maxDim = 4096,
  maxPixels = 16_000_000,
): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return false;
  if (width < 1 || height < 1) return false;
  if (width > maxDim || height > maxDim) return false;
  return width * height <= maxPixels;
}

/**
 * Menormalkan derajat rotasi ke kelipatan 90° (`0 | 90 | 180 | 270`).
 */
export function normalizeRotationDeg(deg: number): CanvasRotationDeg {
  if (!Number.isFinite(deg)) return 0;
  const mod = ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
  return mod as CanvasRotationDeg;
}

/**
 * Menghitung ukuran bounding box kanvas setelah rotasi 0/90/180/270 derajat.
 */
export function computeRotatedDimensions(
  srcW: number,
  srcH: number,
  rotationDeg: CanvasRotationDeg | number,
): CanvasSize {
  const width = Math.max(1, Math.round(Number.isFinite(srcW) ? srcW : 1));
  const height = Math.max(1, Math.round(Number.isFinite(srcH) ? srcH : 1));
  const rot = normalizeRotationDeg(rotationDeg);
  return rot === 90 || rot === 270 ? {width: height, height: width} : {width, height};
}

/**
 * Menskalakan dimensi secara proporsional agar muat di dalam kotak maksimum & batas piksel,
 * tanpa pernah memperbesar gambar kecuali `allowUpscale: true`.
 */
export function fitWithinBox(
  srcW: number,
  srcH: number,
  maxWidth: number,
  maxHeight: number,
  options: {maxPixels?: number; allowUpscale?: boolean} = {},
): CanvasSize {
  const safeSrcW = Math.max(1, Number.isFinite(srcW) ? srcW : 1);
  const safeSrcH = Math.max(1, Number.isFinite(srcH) ? srcH : 1);
  const safeMaxW = Math.max(1, Number.isFinite(maxWidth) ? maxWidth : safeSrcW);
  const safeMaxH = Math.max(1, Number.isFinite(maxHeight) ? maxHeight : safeSrcH);
  const {maxPixels, allowUpscale = false} = options;

  let scale = Math.min(safeMaxW / safeSrcW, safeMaxH / safeSrcH);
  if (!allowUpscale && scale > 1) {
    scale = 1;
  }

  let width = Math.max(1, Math.round(safeSrcW * scale));
  let height = Math.max(1, Math.round(safeSrcH * scale));

  if (typeof maxPixels === 'number' && maxPixels > 0 && width * height > maxPixels) {
    const pixelScale = Math.sqrt(maxPixels / (width * height));
    width = Math.max(1, Math.round(width * pixelScale));
    height = Math.max(1, Math.round(height * pixelScale));
  }

  return {width, height};
}

/**
 * Memastikan area crop ternormalisasi `[0..1]` selalu valid, tidak terbalik, dan punya ukuran minimal.
 */
export function clampNormalizedCrop(rect: CanvasRect, minSpan = 0.02): CanvasRect {
  const safeMin = Math.max(0.005, Math.min(0.5, minSpan));
  const x = Math.max(0, Math.min(1 - safeMin, Number.isFinite(rect.x) ? rect.x : 0));
  const y = Math.max(0, Math.min(1 - safeMin, Number.isFinite(rect.y) ? rect.y : 0));
  const maxW = 1 - x;
  const maxH = 1 - y;
  const width = Math.max(safeMin, Math.min(maxW, Number.isFinite(rect.width) ? rect.width : 1));
  const height = Math.max(safeMin, Math.min(maxH, Number.isFinite(rect.height) ? rect.height : 1));
  return {x, y, width, height};
}

/**
 * Mengonversi area crop ternormalisasi `[0..1]` ke koordinat piksel integer yang aman di dalam kanvas.
 */
export function normalizedToPixelCrop(
  rect: CanvasRect,
  canvasWidth: number,
  canvasHeight: number,
  minSpan = 0.02,
): CanvasRect {
  const w = Math.max(1, Math.round(canvasWidth));
  const h = Math.max(1, Math.round(canvasHeight));
  const c = clampNormalizedCrop(rect, minSpan);
  const x = Math.max(0, Math.min(w - 1, Math.floor(c.x * w)));
  const y = Math.max(0, Math.min(h - 1, Math.floor(c.y * h)));
  const width = Math.max(1, Math.min(w - x, Math.round(c.width * w)));
  const height = Math.max(1, Math.min(h - y, Math.round(c.height * h)));
  return {x, y, width, height};
}
