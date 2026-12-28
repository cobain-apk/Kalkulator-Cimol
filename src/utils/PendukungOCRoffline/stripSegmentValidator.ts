/**
 * Modul Pendukung OCR Offline: Strip Segment Validator
 * Memastikan deteksi lembar struk thermal, strip miring, dan modal layar tablet POS
 * tidak salah membelah area dialog lebar atau merusak kotak bounding.
 */

export interface CompBoxStats {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export const TOUCHING_STRIP_MIN_WIDTH_RATIO = 0.42;
export const TOUCHING_STRIP_MIN_HEIGHT_RATIO = 0.4;
export const TOUCHING_STRIP_MIN_ASPECT_RATIO = 1.45;

/**
 * Menghitung lebar, tinggi, dan rasio aspek (tinggi / lebar) suatu komponen kotak.
 */
export function measureComponentAspect(c: CompBoxStats): {
  cw: number;
  ch: number;
  aspectRatio: number;
} {
  const cw = Math.max(1, c.maxX - c.minX + 1);
  const ch = Math.max(1, c.maxY - c.minY + 1);
  return {cw, ch, aspectRatio: ch / cw};
}

/**
 * Menilai apakah suatu komponen gabungan kertas merupakan kandidat dua struk thermal
 * tipis yang bersentuhan (seperti kasus 26-0285).
 * - Lebar > 42% gambar
 * - Tinggi >= 40% tinggi gambar
 * - Rasio tinggi / lebar >= 1.45 (khas bentuk roll kertas struk vertikal)
 * Layar tablet atau modal dialog POS memiliki rasio lebar yang lebih rendah (< 1.45)
 * sehingga tidak boleh dikategorikan sebagai dua struk bersentuhan.
 */
export function isCandidateTouchingStrip(
  c: CompBoxStats,
  dw: number,
  dh: number,
): boolean {
  const {cw, ch, aspectRatio} = measureComponentAspect(c);
  return (
    cw > dw * TOUCHING_STRIP_MIN_WIDTH_RATIO &&
    ch >= dh * TOUCHING_STRIP_MIN_HEIGHT_RATIO &&
    aspectRatio >= TOUCHING_STRIP_MIN_ASPECT_RATIO
  );
}

/**
 * Menentukan apakah interval horizontal lebar layak dibelah pada lembah kertas terdalam.
 * Interval lebar dan pendek (layar tablet / modal POS) wajib tetap utuh.
 */
export function shouldSplitWideInterval(
  segWidth: number,
  segHeight: number,
  totalWidth: number,
  totalHeight: number,
): boolean {
  if (segWidth <= 0 || totalWidth <= 0 || totalHeight <= 0) return false;
  return (
    segWidth >= totalWidth * TOUCHING_STRIP_MIN_WIDTH_RATIO &&
    segHeight >= totalHeight * TOUCHING_STRIP_MIN_HEIGHT_RATIO &&
    segHeight / segWidth >= TOUCHING_STRIP_MIN_ASPECT_RATIO
  );
}

/**
 * Validasi lebar & tinggi strip minimal untuk memastikan noise latar belakang meja terabaikan.
 */
export function isValidStripDimension(
  segWidth: number,
  segHeight: number,
  totalWidth: number,
  totalHeight: number,
): boolean {
  const minStripW = Math.max(36, Math.round(totalWidth * 0.12));
  const minStripH = Math.max(48, Math.round(totalHeight * 0.14));
  return segWidth >= minStripW && segHeight >= minStripH;
}
