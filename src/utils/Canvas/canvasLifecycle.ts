/**
 * Modul Canvas: Lifecycle & Memory Safety
 * Menyediakan helper aman untuk membuat kanvas, mengambil context 2D yang optimal
 * di HP Android/RAM kecil, menyalin region tertentu, dan selalu membebaskan memori
 * backing store kanvas (`width = 0; height = 0`) setelah selesai dipakai.
 */

import {releaseCanvasMemory} from '../PendukungOCRoffline/canvasMemoryBudget';

export interface SafeCanvasContextOptions {
  /** Aktifkan hint CPU readback untuk pemrosesan piksel/OCR berulang. */
  willReadFrequently?: boolean;
  /** Matikan alpha channel bila gambar pasti opak (lebih hemat memori & cepat). */
  opaque?: boolean;
  /** Kualitas interpolasi saat drawImage di-scale. */
  smoothingQuality?: ImageSmoothingQuality;
}

/**
 * Membuat HTMLCanvasElement dengan dimensi integer positif yang aman (minimal 1×1).
 */
export function createSafeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(Number.isFinite(width) ? width : 1));
  canvas.height = Math.max(1, Math.round(Number.isFinite(height) ? height : 1));
  return canvas;
}

/**
 * Mengambil context 2D dengan opsi performa & keamanan fallback bila browser lama
 * menolak flag opsi tertentu.
 */
export function getCanvas2dContext(
  canvas: HTMLCanvasElement,
  options: SafeCanvasContextOptions = {},
): CanvasRenderingContext2D | null {
  const {willReadFrequently = false, opaque = false, smoothingQuality} = options;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d', {
      willReadFrequently,
      alpha: !opaque,
    });
  } catch {
    ctx = canvas.getContext('2d');
  }
  if (!ctx) return null;
  if (smoothingQuality) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = smoothingQuality;
  }
  return ctx;
}

/**
 * Menjalankan operasi pada kanvas sementara lalu selalu melepas memorinya di blok `finally`
 * agar buffer besar tidak menumpuk di HP RAM kecil.
 */
export async function withTempCanvas<T>(
  width: number,
  height: number,
  fn: (canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D) => T | Promise<T>,
  options?: SafeCanvasContextOptions,
): Promise<T> {
  const canvas = createSafeCanvas(width, height);
  try {
    const ctx = getCanvas2dContext(canvas, options);
    if (!ctx) {
      throw new Error('Canvas 2D context tidak tersedia di perangkat ini.');
    }
    return await fn(canvas, ctx);
  } finally {
    releaseCanvasMemory(canvas);
  }
}

/**
 * Menyalin sebagian area persegi dari kanvas sumber ke kanvas baru yang ukurannya tepat.
 * Memastikan koordinat ter-clamp ke dalam batas kanvas sumber.
 */
export function cloneCanvasRegion(
  source: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  options: SafeCanvasContextOptions = {willReadFrequently: true, opaque: true},
): HTMLCanvasElement {
  const safeSx = Math.max(0, Math.min(source.width - 1, Math.floor(sx)));
  const safeSy = Math.max(0, Math.min(source.height - 1, Math.floor(sy)));
  const safeSw = Math.max(1, Math.min(source.width - safeSx, Math.round(sw)));
  const safeSh = Math.max(1, Math.min(source.height - safeSy, Math.round(sh)));

  const out = createSafeCanvas(safeSw, safeSh);
  const ctx = getCanvas2dContext(out, options);
  if (ctx) {
    ctx.drawImage(source, safeSx, safeSy, safeSw, safeSh, 0, 0, safeSw, safeSh);
  }
  return out;
}

/**
 * Membersihkan isi kanvas dan langsung melepaskan memorinya.
 */
export function clearAndReleaseCanvas(
  canvas: HTMLCanvasElement | null | undefined,
  existingCtx?: CanvasRenderingContext2D | null,
): void {
  if (!canvas) return;
  if (canvas.width > 0 && canvas.height > 0) {
    try {
      const ctx = existingCtx ?? canvas.getContext('2d');
      if (ctx) {
        if ('filter' in ctx && typeof ctx.filter === 'string') {
          ctx.filter = 'none';
        }
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    } catch {
      // Abaikan jika context sudah hilang (GPU context lost di WebView/mobile).
    }
  }
  releaseCanvasMemory(canvas);
}
