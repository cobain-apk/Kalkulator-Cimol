/**
 * Modul Canvas: Pure Image Enhancement & Quality Metrics
 * Helper pemrosesan piksel ringan berbasis LUT (lookup table) tanpa alokasi berat,
 * aman dijalankan di browser HP RAM kecil maupun unit test Node/Bun.
 */

export interface LuminanceStats {
  mean: number;
  stdDev: number;
  p5: number;
  p95: number;
  dynamicRange: number;
  isLowContrast: boolean;
  isDarkBackground: boolean;
  isOverexposed: boolean;
}

export interface AdaptiveToneParams {
  contrast: number;
  brightness: number;
  shouldApply: boolean;
}

function luma(r: number, g: number, b: number): number {
  return Math.round(0.299 * r + 0.587 * g + 0.114 * b);
}

/**
 * Menghitung statistik kecerahan & kontras sampel piksel RGBA (hemat CPU dengan stride adaptif).
 */
export function computeLuminanceStats(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  maxSamples = 16_000,
): LuminanceStats {
  const totalPixels = Math.max(1, width * height);
  const stride = Math.max(1, Math.floor(totalPixels / Math.max(256, maxSamples)));
  const hist = new Uint32Array(256);

  let count = 0;
  let sum = 0;
  let sumSq = 0;

  for (let p = 0; p < totalPixels; p += stride) {
    const i = p * 4;
    if (i + 2 >= data.length) break;
    const y = luma(data[i], data[i + 1], data[i + 2]);
    hist[y]++;
    sum += y;
    sumSq += y * y;
    count++;
  }

  if (count === 0) {
    return {
      mean: 128,
      stdDev: 0,
      p5: 128,
      p95: 128,
      dynamicRange: 0,
      isLowContrast: true,
      isDarkBackground: false,
      isOverexposed: false,
    };
  }

  const mean = sum / count;
  const variance = Math.max(0, sumSq / count - mean * mean);
  const stdDev = Math.sqrt(variance);

  const p5Target = count * 0.05;
  const p95Target = count * 0.95;
  let acc = 0;
  let p5 = 0;
  let p95 = 255;
  let foundP5 = false;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (!foundP5 && acc >= p5Target) {
      p5 = v;
      foundP5 = true;
    }
    if (acc >= p95Target) {
      p95 = v;
      break;
    }
  }

  const dynamicRange = Math.max(0, p95 - p5);
  return {
    mean,
    stdDev,
    p5,
    p95,
    dynamicRange,
    isLowContrast: stdDev < 38 || dynamicRange < 110,
    isDarkBackground: mean < 95,
    isOverexposed: mean > 235 && p5 > 180,
  };
}

/**
 * Mengestimasi ketajaman foto menggunakan rata-rata energi Laplacian 4-tetangga pada sampel grid.
 * Nilai makin tinggi berarti tepi teks makin tegas.
 */
export function estimateLaplacianSharpness(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  step = 2,
): number {
  if (width < 4 || height < 4 || data.length < width * height * 4) return 0;
  const s = Math.max(1, Math.round(step));
  let sum = 0;
  let sumSq = 0;
  let count = 0;

  const at = (x: number, y: number): number => {
    const i = (y * width + x) * 4;
    return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  };

  for (let y = 1; y < height - 1; y += s) {
    for (let x = 1; x < width - 1; x += s) {
      const lap = 4 * at(x, y) - at(x - 1, y) - at(x + 1, y) - at(x, y - 1) - at(x, y + 1);
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }

  if (count === 0) return 0;
  const mean = sum / count;
  return Math.max(0, sumSq / count - mean * mean);
}

/**
 * Menyarankan parameter kontras & kecerahan adaptif yang halus agar teks struk pudar lebih jelas
 * namun foto layar tablet yang sudah tajam tidak sampai pecah/clipping.
 */
export function computeAdaptiveToneParams(stats: LuminanceStats): AdaptiveToneParams {
  if (stats.isLowContrast) {
    return {
      contrast: 1.24,
      brightness: stats.mean < 120 ? 1.08 : 1.02,
      shouldApply: true,
    };
  }
  if (stats.isOverexposed) {
    return {contrast: 1.15, brightness: 0.94, shouldApply: true};
  }
  if (stats.isDarkBackground) {
    return {contrast: 1.12, brightness: 1.06, shouldApply: true};
  }
  return {contrast: 1.0, brightness: 1.0, shouldApply: false};
}

/**
 * Menerapkan kontras & kecerahan linear secara in-place memakai LUT 256 elemen
 * (jauh lebih cepat daripada perhitungan float per piksel di perangkat mobile).
 */
export function applyLinearContrastBrightness(
  data: Uint8ClampedArray,
  contrast: number,
  brightness = 1.0,
): void {
  const c = Number.isFinite(contrast) ? contrast : 1;
  const b = Number.isFinite(brightness) ? brightness : 1;
  if (Math.abs(c - 1) < 0.005 && Math.abs(b - 1) < 0.005) return;

  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    lut[v] = (v - 128) * c + 128 * b;
  }

  for (let i = 0; i + 2 < data.length; i += 4) {
    data[i] = lut[data[i]];
    data[i + 1] = lut[data[i + 1]];
    data[i + 2] = lut[data[i + 2]];
  }
}

/**
 * Mengestimasi kecerahan rata-rata (luminance 0..255) langsung dari kanvas HTML2D
 * menggunakan sampling adaptif ringan (untuk mendeteksi screenshot Dark Mode).
 */
export function estimateCanvasBrightness(
  canvas: HTMLCanvasElement,
  maxSamples = 5000,
): number {
  try {
    if (canvas.width <= 0 || canvas.height <= 0) return 255;
    const ctx = canvas.getContext('2d');
    if (!ctx) return 255;
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imgData.data;
    let sum = 0;
    let count = 0;
    const step = Math.max(1, Math.floor(data.length / (Math.max(100, maxSamples) * 4))) * 4;
    for (let i = 0; i + 2 < data.length; i += step) {
      sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      count++;
    }
    return count > 0 ? sum / count : 255;
  } catch {
    return 255;
  }
}

/**
 * Membalik warna RGB piksel kanvas secara in-place (untuk membalik Dark Mode menjadi latar terang).
 */
export function invertCanvasPixels(canvas: HTMLCanvasElement): boolean {
  try {
    if (canvas.width <= 0 || canvas.height <= 0) return false;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imgData.data;
    for (let i = 0; i + 2 < data.length; i += 4) {
      data[i] = 255 - data[i];
      data[i + 1] = 255 - data[i + 1];
      data[i + 2] = 255 - data[i + 2];
    }
    ctx.putImageData(imgData, 0, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Membalik warna kanvas secara otomatis hanya jika latar belakang terdeteksi gelap (Dark Mode)
 * di bawah `brightnessThreshold` (default 108). Mengembalikan `true` jika kanvas dibalik.
 */
export function normalizeDarkCanvasIfNeeded(
  canvas: HTMLCanvasElement,
  brightnessThreshold = 108,
): boolean {
  const brightness = estimateCanvasBrightness(canvas);
  if (brightness < brightnessThreshold) {
    return invertCanvasPixels(canvas);
  }
  return false;
}

/**
 * Pemeriksaan ringan kesiapan kontras/kecerahan kanvas tanpa alokasi buffer tambahan.
 */
export function inspectCanvasReadiness(canvas: HTMLCanvasElement): {
  brightness: number;
  stdDev: number;
  isDarkBackground: boolean;
  isLowContrast: boolean;
} {
  try {
    if (canvas.width <= 0 || canvas.height <= 0) {
      return {brightness: 255, stdDev: 0, isDarkBackground: false, isLowContrast: false};
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return {brightness: 255, stdDev: 0, isDarkBackground: false, isLowContrast: false};
    }
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const stats = computeLuminanceStats(imgData.data, canvas.width, canvas.height, 8000);
    return {
      brightness: stats.mean,
      stdDev: stats.stdDev,
      isDarkBackground: stats.isDarkBackground,
      isLowContrast: stats.isLowContrast,
    };
  } catch {
    return {brightness: 255, stdDev: 0, isDarkBackground: false, isLowContrast: false};
  }
}

