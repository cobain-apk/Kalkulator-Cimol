/**
 * Modul Mapping: Pemetaan Geometri & Koordinat Multi-Potongan Struk
 * Menangani pemetaan kotak potong (StripBox), rotasi orientasi 0°/90°/270°,
 * serta perhitungan batas potong aman agar angka/teks tepi struk miring tetap utuh.
 */

export interface StripBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  paperFraction: number;
}

export interface StripCropBounds {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/**
 * Mengevaluasi apakah deretan kotak potong layak dipisah otomatis sebagai foto multi-struk (2–4 lembar).
 */
export function shouldAutoSplitMultiReceiptStrips(
  boxes: readonly StripBox[],
  detWidth: number,
  paperRatio: number,
): boolean {
  if (detWidth <= 0 || boxes.length < 2 || boxes.length > 4) return false;
  if (paperRatio < 0.15 || paperRatio > 0.78) return false;
  const allWellFilled = boxes.every(
    (b) => b.paperFraction >= 0.65 && b.x1 > b.x0 && b.y1 > b.y0,
  );
  if (!allWellFilled) return false;
  const avgWidthFrac =
    boxes.reduce((sum, b) => sum + (b.x1 - b.x0) / detWidth, 0) / boxes.length;
  return avgWidthFrac < 0.52;
}

/**
 * Menghitung batas potong aman (tilt-safe) pada resolusi asli untuk tiap potongan:
 * - Sisi luar (tanpa tetangga): ruang napas ~16% lebar strip (60–160 px).
 * - Sisi dalam (bersebelahan strip lain): kelonggaran ~6% lebar strip (28–72 px).
 * - Atas/bawah: ruang napas ~5.5% tinggi strip (48–140 px).
 */
export function computeSafeOnlineStripCropBounds(
  boxes: readonly StripBox[],
  index: number,
  origW: number,
  origH: number,
  detW: number,
  detH: number,
): StripCropBounds {
  const b = boxes[index];
  const invScaleX = origW / Math.max(1, detW);
  const invScaleY = origH / Math.max(1, detH);

  const rawLeft = b.x0 * invScaleX;
  const rawRight = b.x1 * invScaleX;
  const rawTop = b.y0 * invScaleY;
  const rawBottom = b.y1 * invScaleY;
  const stripOrigW = Math.max(2, rawRight - rawLeft);
  const stripOrigH = Math.max(2, rawBottom - rawTop);

  const hasLeftNeighbor = index > 0;
  const hasRightNeighbor = index < boxes.length - 1;

  const outerPadX = Math.max(60, Math.min(160, Math.round(stripOrigW * 0.16)));
  const innerPadX = Math.max(36, Math.min(84, Math.round(stripOrigW * 0.075)));
  const padY = Math.max(54, Math.min(140, Math.round(stripOrigH * 0.06)));

  const leftPad = hasLeftNeighbor ? innerPadX : outerPadX;
  const rightPad = hasRightNeighbor ? innerPadX : outerPadX;

  const sx = Math.max(0, Math.floor(rawLeft - leftPad));
  const sy = Math.max(0, Math.floor(rawTop - padY));
  const ex = Math.min(origW, Math.ceil(rawRight + rightPad));
  const ey = Math.min(origH, Math.ceil(rawBottom + padY));

  return {
    sx,
    sy,
    sw: Math.max(2, ex - sx),
    sh: Math.max(2, ey - sy),
  };
}

/**
 * Memutar buffer piksel 1-byte sebesar 90° searah jarum jam.
 */
export function rotateMask90CW(src: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let sy = 0; sy < h; sy++) {
    const srcRow = sy * w;
    const dx = h - 1 - sy;
    for (let sx = 0; sx < w; sx++) {
      out[sx * h + dx] = src[srcRow + sx];
    }
  }
  return out;
}

/**
 * Memutar buffer piksel 1-byte sebesar 270° searah jarum jam (90° CCW).
 */
export function rotateMask270CW(src: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let sy = 0; sy < h; sy++) {
    const srcRow = sy * w;
    const dx = sy;
    for (let sx = 0; sx < w; sx++) {
      out[(w - 1 - sx) * h + dx] = src[srcRow + sx];
    }
  }
  return out;
}

/**
 * Memetakan kotak potong hasil orientasi 90° CW menjadi orientasi 270° CW
 * lalu mengurutkannya dari kiri ke kanan.
 */
export function remapBoxesFor270CW(
  boxes90: readonly StripBox[],
  rotW: number,
  rotH: number,
): StripBox[] {
  return boxes90
    .map((b) => ({
      x0: rotW - 1 - b.x1,
      y0: rotH - 1 - b.y1,
      x1: rotW - 1 - b.x0,
      y1: rotH - 1 - b.y0,
      paperFraction: b.paperFraction,
    }))
    .sort((a, b) => a.x0 - b.x0);
}

/**
 * Mengonversi koordinat crop pada ruang kanvas berotasi (0° / 90° / 270°)
 * kembali ke koordinat gambar sumber asli.
 */
export function mapRotatedStripCropToSource(
  rotatedBounds: StripCropBounds,
  origW: number,
  origH: number,
  rotationDeg: 0 | 90 | 270,
): StripCropBounds {
  if (rotationDeg === 0) return rotatedBounds;
  const {sx: rx, sy: ry, sw: rw, sh: rh} = rotatedBounds;
  if (rotationDeg === 90) {
    const sx = Math.max(0, Math.min(origW - 2, ry));
    const sw = Math.max(2, Math.min(origW - sx, rh));
    const sy = Math.max(0, Math.min(origH - 2, origH - (rx + rw)));
    const sh = Math.max(2, Math.min(origH - sy, rw));
    return {sx, sy, sw, sh};
  }
  const sx = Math.max(0, Math.min(origW - 2, origW - (ry + rh)));
  const sw = Math.max(2, Math.min(origW - sx, rh));
  const sy = Math.max(0, Math.min(origH - 2, rx));
  const sh = Math.max(2, Math.min(origH - sy, rw));
  return {sx, sy, sw, sh};
}
