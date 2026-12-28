/**
 * Modul Mapping: Koordinator Presisi OCR Terpadu (Canvas + Mapping + Normalizer + Optimize)
 * Menyatukan 4 modul utama aplikasi untuk memastikan OCR membaca struk multi-potongan,
 * foto tablet POS, kartu pembayaran, dan dokumen secara akurat tanpa ada baris atau angka yang miss.
 * 100% offline tanpa dependensi eksternal atau panggilan jaringan.
 */

import {
  applyLinearContrastBrightness,
  clearAndReleaseCanvas,
  computeAdaptiveToneParams,
  computeLuminanceStats,
  normalizeDarkCanvasIfNeeded,
} from '../Canvas';
import {
  normalizeOnlineAndAppsScriptText,
  normalizeOnlineReceiptLineTypos,
} from '../Normalizer';
import {
  BoundedLruCache,
  getDeviceResourceProfile,
  yieldToMainThread,
} from '../Optimize';
import type {StripCropBounds} from './stripGeometryMapper';
import {
  classifyCanonicalLineRole,
  type StripSectionRole,
} from './stripSectionMapper';
export {classifyCanonicalLineRole, type StripSectionRole};

export interface PrecisionStripCanvasResult {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  appliedToneEnhancement: boolean;
  invertedDarkMode: boolean;
  meanBrightness: number;
}

export interface HarmonizedStripAssemblyResult {
  assembledText: string;
  itemsCount: number;
  modifierCount: number;
  summaryCount: number;
  hasAllThreeSections: boolean;
  normalizedLineCount: number;
}

const DEFAULT_COORD_CACHE = new BoundedLruCache<string, string>({
  maxEntries: 32,
});

/**
 * Menyiapkan kanvas potongan struk dengan penyesuaian kontras adaptif & deteksi mode gelap,
 * sehingga teks struk pudar terbaca jelas dan tidak ada tepi digit yang hilang.
 */
export function preparePrecisionStripCanvas(
  drawable: HTMLImageElement | ImageBitmap | HTMLCanvasElement,
  bounds: StripCropBounds,
  options: {
    rotationDeg?: 0 | 90 | 270;
    maxLongEdge?: number;
    enhanceContrast?: boolean;
  } = {},
): PrecisionStripCanvasResult {
  const {
    rotationDeg = 0,
    maxLongEdge = 2200,
    enhanceContrast = true,
  } = options;

  const rawW = Math.max(1, bounds.sw);
  const rawH = Math.max(1, bounds.sh);
  const uprightW = rotationDeg === 90 || rotationDeg === 270 ? rawH : rawW;
  const uprightH = rotationDeg === 90 || rotationDeg === 270 ? rawW : rawH;

  const scale = Math.min(1, maxLongEdge / Math.max(uprightW, uprightH));
  const outW = Math.max(1, Math.round(uprightW * scale));
  const outH = Math.max(1, Math.round(uprightH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    clearAndReleaseCanvas(canvas);
    throw new Error('Gagal menginisialisasi kanvas potongan struk.');
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, outW, outH);

  ctx.save();
  if (rotationDeg === 90) {
    ctx.translate(outW, 0);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(drawable, bounds.sx, bounds.sy, bounds.sw, bounds.sh, 0, 0, outH, outW);
  } else if (rotationDeg === 270) {
    ctx.translate(0, outH);
    ctx.rotate(-Math.PI / 2);
    ctx.drawImage(drawable, bounds.sx, bounds.sy, bounds.sw, bounds.sh, 0, 0, outH, outW);
  } else {
    ctx.drawImage(drawable, bounds.sx, bounds.sy, bounds.sw, bounds.sh, 0, 0, outW, outH);
  }
  ctx.restore();

  // 1. Normalisasi latar belakang gelap (Dark Mode screenshot / foto struk terbalik)
  const inverted = normalizeDarkCanvasIfNeeded(canvas, 108);

  // 2. Peningkatan kontras adaptif untuk cetakan tinta termal yang tipis/pudar
  let appliedTone = false;
  let meanBrightness = 255;
  if (enhanceContrast) {
    try {
      const imgData = ctx.getImageData(0, 0, outW, outH);
      const stats = computeLuminanceStats(imgData.data, outW, outH, 12_000);
      meanBrightness = stats.mean;
      const toneParams = computeAdaptiveToneParams(stats);
      if (toneParams.shouldApply) {
        applyLinearContrastBrightness(imgData.data, toneParams.contrast, toneParams.brightness);
        ctx.putImageData(imgData, 0, 0);
        appliedTone = true;
      }
    } catch {
      // Abaikan jika manipulasi ImageData dilarang oleh lingkungan canvas tertutup
    }
  }

  return {
    canvas,
    width: outW,
    height: outH,
    appliedToneEnhancement: appliedTone,
    invertedDarkMode: inverted,
    meanBrightness,
  };
}

/**
 * Mengharmonisasikan dan merakit baris teks dari beberapa potongan struk secara seksi-sadar.
 * Memastikan item menu yang berada di potongan tengah tidak terjebak di bawah `---MODIFIER---`,
 * dan ringkasan pembayaran berada ketat di bawah `---SUMMARY SALES---`.
 */
export function harmonizeSectionLinesAcrossStrips(
  strips: ReadonlyArray<{text: string; section?: StripSectionRole}>,
): HarmonizedStripAssemblyResult {
  const itemsLines: string[] = [];
  const modifierLines: string[] = [];
  const summaryLines: string[] = [];

  for (let sIdx = 0; sIdx < strips.length; sIdx++) {
    const entry = strips[sIdx];
    const rawText = entry?.text ?? '';
    const fallbackRole = entry?.section ?? (sIdx === 0 ? 'items' : sIdx === 1 ? 'modifier' : 'summary');
    let currentRole = fallbackRole;
    let prevRole: StripSectionRole | null = null;

    const rawLines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of rawLines) {
      if (/^---?\s*modifier\s*---?$/i.test(line)) {
        currentRole = 'modifier';
        prevRole = 'modifier';
        continue;
      }
      if (/^---?\s*summary\s*sales\s*---?$/i.test(line)) {
        currentRole = 'summary';
        prevRole = 'summary';
        continue;
      }

      let detectedRole = classifyCanonicalLineRole(line, currentRole);
      if (
        prevRole === 'items' &&
        detectedRole === 'modifier' &&
        !/^[-—*•]/.test(line) &&
        !/\d{1,3}(?:[.,]\d{3})+/.test(line) &&
        /^(?:t\s+(?:ayam|beef|m[o0]zz?a?|mot+a)|a\s+(?:ayam|beef)|am|ef|eef|jot|ot|t|zz?a|za|a|ayam|beef|m[o0]zz?a?(?:rel+a)?|bojot|porsi\b|besar\b|kecil\b|kuah\b|keju\b|frozen\b|small\b|large\b)/i.test(
          line,
        )
      ) {
        detectedRole = 'items';
      }
      const normalizedLine = normalizeOnlineReceiptLineTypos(line);

      if (detectedRole === 'items') {
        itemsLines.push(normalizedLine);
      } else if (detectedRole === 'modifier') {
        modifierLines.push(normalizedLine);
      } else {
        summaryLines.push(normalizedLine);
      }
      prevRole = detectedRole;
    }
  }

  const sections: string[] = [];
  if (itemsLines.length > 0) {
    sections.push(itemsLines.join('\n'));
  }
  if (modifierLines.length > 0) {
    sections.push(`\n---MODIFIER---\n${modifierLines.join('\n')}`);
  }
  if (summaryLines.length > 0) {
    sections.push(`\n---SUMMARY SALES---\n${summaryLines.join('\n')}`);
  }

  const rawAssembled = sections.join('\n').trim();
  const fullyNormalized = normalizeOnlineAndAppsScriptText(rawAssembled);

  return {
    assembledText: fullyNormalized,
    itemsCount: itemsLines.length,
    modifierCount: modifierLines.length,
    summaryCount: summaryLines.length,
    hasAllThreeSections: itemsLines.length > 0 && modifierLines.length > 0 && summaryLines.length > 0,
    normalizedLineCount: fullyNormalized ? fullyNormalized.split('\n').filter(Boolean).length : 0,
  };
}

/**
 * Menjalankan pemrosesan multi-potongan secara terkoordinasi dengan jeda kooperatif ke main thread
 * agar ponsel dengan RAM rendah tidak mengalami freeze atau terbunuh oleh sistem (OOM guard).
 */
export async function executeCoordinatedMultiStripTask<T>(
  items: readonly T[],
  processFn: (item: T, index: number) => Promise<void>,
): Promise<void> {
  const profile = getDeviceResourceProfile();
  for (let i = 0; i < items.length; i++) {
    await processFn(items[i], i);
    if (i < items.length - 1) {
      // Selalu berikan giliran ke main-thread di antara pemrosesan strip
      await yieldToMainThread();
    }
  }
}

/**
 * Membersihkan cache koordinator presisi jika diperlukan saat reset state.
 */
export function resetPrecisionCoordinatorCache(): void {
  DEFAULT_COORD_CACHE.clear();
}
