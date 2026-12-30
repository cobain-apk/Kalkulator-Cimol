/**
 * Modul Pendukung OCR Offline: Canvas Memory Budget
 * Menjaga konsumsi memori kanvas aman untuk HP RAM kecil maupun tablet/desktop
 * sekaligus memastikan pembebasan buffer kanvas & perhitungan faktor upscale yang optimal.
 */

export const MAX_HIGHRES_DIM = 2400;
export const MAX_HIGHRES_PIXELS = 6_000_000;
export const LOW_RAM_HIGHRES_DIM = 2000;
export const LOW_RAM_HIGHRES_PIXELS = 4_000_000;

export interface OfflineCanvasBudget {
  maxDim: number;
  maxPixels: number;
  isLowRam: boolean;
}

/**
 * Mengembalikan batas resolusi kanvas OCR offline sesuai kapasitas memori perangkat.
 */
export function getOfflineReceiptCanvasBudget(deviceMemoryOverride?: number): OfflineCanvasBudget {
  const devMem =
    typeof deviceMemoryOverride === 'number'
      ? deviceMemoryOverride
      : typeof navigator !== 'undefined'
        ? (navigator as Navigator & {deviceMemory?: number}).deviceMemory
        : undefined;

  if (typeof devMem === 'number' && devMem <= 3) {
    return {
      maxDim: LOW_RAM_HIGHRES_DIM,
      maxPixels: LOW_RAM_HIGHRES_PIXELS,
      isLowRam: true,
    };
  }
  return {
    maxDim: MAX_HIGHRES_DIM,
    maxPixels: MAX_HIGHRES_PIXELS,
    isLowRam: false,
  };
}

/**
 * Menghitung dimensi target gambar dengan mempertahankan rasio aspek tanpa melebihi batas kanvas.
 */
export function fitDimensionsToBudget(
  srcW: number,
  srcH: number,
  budget: Pick<OfflineCanvasBudget, 'maxDim' | 'maxPixels'>,
): {width: number; height: number} {
  let width = Math.max(1, Math.round(srcW));
  let height = Math.max(1, Math.round(srcH));

  if (width > budget.maxDim) {
    const r = budget.maxDim / width;
    width = budget.maxDim;
    height = Math.max(1, Math.round(height * r));
  }
  if (height > budget.maxDim) {
    const r = budget.maxDim / height;
    height = budget.maxDim;
    width = Math.max(1, Math.round(width * r));
  }
  if (width * height > budget.maxPixels) {
    const r = Math.sqrt(budget.maxPixels / (width * height));
    width = Math.max(1, Math.round(width * r));
    height = Math.max(1, Math.round(height * r));
  }
  return {width, height};
}

/**
 * Menghitung faktor pembesaran aman untuk potongan struk sebelum masuk ke Tesseract.
 */
export function computeSafeUpscaleFactor(
  stripW: number,
  stripH: number,
  isLowRamDevice: boolean,
  isExpectedItemsStrip: boolean,
): 1.0 | 1.5 | 2.0 {
  if (isExpectedItemsStrip && stripW >= 480 && stripH >= 1500) {
    return 1.0;
  }
  const itemsCapW = isExpectedItemsStrip ? 960 : stripH > 1550 && stripW >= 460 ? 960 : 2400;
  if (isLowRamDevice) {
    if (
      stripW * 2 * stripH * 2 <= 3_400_000 &&
      stripW * 2 <= itemsCapW &&
      stripW * 2 <= 1800
    ) {
      return 2.0;
    }
    if (
      stripW * 1.5 * stripH * 1.5 <= 3_600_000 &&
      stripW * 1.5 <= (isExpectedItemsStrip ? 1050 : 1800)
    ) {
      return 1.5;
    }
    return 1.0;
  }

  if (stripW * 2 <= itemsCapW && stripH * 2 <= 4400) {
    return 2.0;
  }
  if (stripW * 1.5 <= Math.max(itemsCapW + 180, 1200) && stripH * 1.5 <= 3600) {
    return 1.5;
  }
  return 1.0;
}

/**
 * Melepaskan memori backing store HTMLCanvasElement secara aman di browser mobile.
 */
export function releaseCanvasMemory(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}
