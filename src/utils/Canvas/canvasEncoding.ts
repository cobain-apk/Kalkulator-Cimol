/**
 * Modul Canvas: Encoding & Size Budget
 * Helper ringan untuk mengestimasi ukuran data URL, mengekspor kanvas ke JPEG Blob
 * dengan penyesuaian kualitas otomatis agar selalu masuk batas byte target.
 */

export interface CanvasCompressionResult {
  blob: Blob;
  qualityUsed: number;
  byteLength: number;
  reachedTarget: boolean;
}

/**
 * Mengestimasi jumlah byte biner sebenarnya dari sebuah base64 data URL.
 */
export function estimateBase64DataUrlBytes(dataUrl: string): number {
  if (!dataUrl) return 0;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return 0;
  const payload = dataUrl.slice(commaIdx + 1).replace(/\s+/g, '');
  if (!payload) return 0;
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
}

/**
 * Mengekspor kanvas ke Blob dengan fallback yang aman di semua WebView/browser.
 */
export function canvasToBlobAsync(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number,
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    try {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Gagal mengekspor gambar dari kanvas.'));
        },
        mimeType,
        quality,
      );
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Gagal mengekspor gambar dari kanvas.'));
    }
  });
}

/**
 * Mengompresi kanvas ke JPEG secara bertahap agar ukurannya tidak melebihi `maxBytes`
 * dengan tetap mempertahankan kualitas setinggi mungkin.
 */
export async function compressCanvasToMaxBytes(
  canvas: HTMLCanvasElement,
  maxBytes: number,
  options: {
    initialQuality?: number;
    minQuality?: number;
    step?: number;
    mimeType?: 'image/jpeg' | 'image/webp';
  } = {},
): Promise<CanvasCompressionResult> {
  const {
    initialQuality = 0.86,
    minQuality = 0.45,
    step = 0.08,
    mimeType = 'image/jpeg',
  } = options;
  const safeTarget = Math.max(10_000, maxBytes);
  const safeStep = Math.max(0.02, step);

  let q = Math.min(0.96, Math.max(minQuality, initialQuality));
  let blob = await canvasToBlobAsync(canvas, mimeType, q);

  while (blob.size > safeTarget && q - safeStep >= minQuality - 0.001) {
    q = Math.max(minQuality, Number((q - safeStep).toFixed(2)));
    blob = await canvasToBlobAsync(canvas, mimeType, q);
  }

  return {
    blob,
    qualityUsed: q,
    byteLength: blob.size,
    reachedTarget: blob.size <= safeTarget,
  };
}

/**
 * Mengonversi data URL base64 menjadi File dengan aman tanpa ketergantungan modul berat.
 */
export function dataUrlToFileSafe(
  dataUrl: string,
  filename: string,
  fallbackMime = 'image/jpeg',
): File {
  const mimeMatch = /^data:([^;,]+)[;,]/i.exec(dataUrl);
  const mimeType = mimeMatch?.[1] || fallbackMime;
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], {type: mimeType});
  return new File([blob], filename, {type: mimeType});
}

/**
 * Memicu unduhan Blob atau data URL lewat tautan sementara dan membersihkan ObjectURL otomatis.
 */
export function triggerSafeBlobOrDataUrlDownload(
  source: string | Blob,
  filename: string,
  revokeDelayMs = 1500,
): void {
  if (typeof document === 'undefined') return;
  const isBlob = typeof source !== 'string';
  const href = isBlob ? URL.createObjectURL(source) : source;
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  if (isBlob && typeof URL.revokeObjectURL === 'function') {
    window.setTimeout(() => URL.revokeObjectURL(href), Math.max(250, revokeDelayMs));
  }
}

