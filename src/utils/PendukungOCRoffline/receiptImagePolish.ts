/**
 * Modul Pendukung OCR Offline: Poles Citra Ringan & Pembersihan Garis Putus-Putus
 *
 * Meningkatkan kejelasan teks untuk LSTM Tesseract secara jujur (tanpa mengubah skor confidence):
 * 1. `applyGentleStrokePolish`: perhalus bintik JPEG / moiré dengan blur Gaussian 3x3 ringan
 *    lalu pertegas tepi goresan tinta pudar dengan kurva gamma lembut (lubang 6/8/9/0 tetap terbuka).
 * 2. `suppressHorizontalDashDividers`: hapus garis pemisah horizontal putus-putus tercetak
 *    (mis. `------SUMMARY SALES------`, `------METHOD OF PAYMENT------`, `------JENIS PEMESANAN------`)
 *    berbasis komponen terhubung (CC), tanpa menyentuh huruf (`E/F/T/L`), angka, titik desimal (`.`),
 *    maupun tanda hubung tunggal (`26-0293`, `30-12-26`).
 *
 * Dirancang hemat memori (array typed datar tanpa alokasi objek per piksel) agar tetap lancar
 * di HP RAM kecil dan 100% offline.
 */

export interface StrokePolishOptions {
  /** Bobot blur Gaussian 3x3 ringan (0..1). Bawaan 0.50. */
  smoothBlend?: number;
  /** Nilai gamma (>1 menebalkan mid-tone tinta hitam di latar putih). Bawaan 1.60. */
  gamma?: number;
}

export interface DashDividerSuppressOptions {
  /** Ambang piksel tinta gelap (0..255). Bawaan 215. */
  inkThresh?: number;
  /** Jumlah minimal komponen dash segaris dalam 1 baris agar dihapus. Bawaan 4. */
  minClusterDashes?: number;
  /** Lebar bentang minimal klaster dash relatif terhadap lebar gambar (0..1). Bawaan 0.10. */
  minClusterSpanRatio?: number;
  /** Ikut bersihkan halo abu-abu terang 1px di sekeliling dash yang dihapus. Bawaan true. */
  eraseHalo?: boolean;
  /** Batas aman jumlah piksel agar HP RAM kecil tidak terbebani. Bawaan 4_200_000. */
  maxPixels?: number;
}

export interface DashDividerSuppressResult {
  data: Uint8Array;
  removedCount: number;
}

/**
 * Menghaluskan noise kompresi JPEG / bintik moiré tipis lalu mempertegas goresan tinta pudar
 * menggunakan kurva gamma berbasis LUT 256-entri yang sangat cepat.
 */
export function applyGentleStrokePolish(
  w: number,
  h: number,
  src: Uint8Array,
  options?: StrokePolishOptions,
): Uint8Array {
  const total = w * h;
  if (w < 3 || h < 3 || src.length !== total) {
    return src;
  }
  const blend = Math.max(0, Math.min(1, options?.smoothBlend ?? 0.5));
  const gamma = Math.max(0.5, Math.min(3.5, options?.gamma ?? 1.6));
  const keep = 1 - blend;
  const isIdentityGamma = Math.abs(gamma - 1.0) < 0.001;

  let lut: Uint8Array | null = null;
  if (!isIdentityGamma) {
    lut = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
      const v = (255 * Math.pow(i / 255, gamma) + 0.5) | 0;
      lut[i] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }

  const out = new Uint8Array(total);
  const blend16 = blend * 0.0625;
  const wMinus1 = w - 1;
  const hMinus1 = h - 1;

  // Interior fast loop: nol branch batas tepi & integer rounding cepat
  if (lut === null) {
    for (let y = 1; y < hMinus1; y++) {
      const rM = (y - 1) * w;
      const rC = y * w;
      const rP = (y + 1) * w;
      for (let x = 1; x < wMinus1; x++) {
        const xm = x - 1;
        const xp = x + 1;
        const idx = rC + x;
        const blurWeighted =
          src[rM + xm] +
          2 * src[rM + x] +
          src[rM + xp] +
          2 * src[rC + xm] +
          4 * src[idx] +
          2 * src[rC + xp] +
          src[rP + xm] +
          2 * src[rP + x] +
          src[rP + xp];
        const smoothed = (src[idx] * keep + blurWeighted * blend16 + 0.5) | 0;
        out[idx] = smoothed < 0 ? 0 : smoothed > 255 ? 255 : smoothed;
      }
    }
  } else {
    for (let y = 1; y < hMinus1; y++) {
      const rM = (y - 1) * w;
      const rC = y * w;
      const rP = (y + 1) * w;
      for (let x = 1; x < wMinus1; x++) {
        const xm = x - 1;
        const xp = x + 1;
        const idx = rC + x;
        const blurWeighted =
          src[rM + xm] +
          2 * src[rM + x] +
          src[rM + xp] +
          2 * src[rC + xm] +
          4 * src[idx] +
          2 * src[rC + xp] +
          src[rP + xm] +
          2 * src[rP + x] +
          src[rP + xp];
        const smoothed = (src[idx] * keep + blurWeighted * blend16 + 0.5) | 0;
        out[idx] = lut[smoothed < 0 ? 0 : smoothed > 255 ? 255 : smoothed];
      }
    }
  }

  // Border rows (y = 0, y = h - 1) & left/right border columns (x = 0, x = w - 1)
  const applyBorderPixel = (x: number, y: number) => {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y < hMinus1 ? y + 1 : hMinus1;
    const xm = x > 0 ? x - 1 : 0;
    const xp = x < wMinus1 ? x + 1 : wMinus1;
    const rM = ym * w;
    const rC = y * w;
    const rP = yp * w;
    const idx = rC + x;
    const blur =
      (src[rM + xm] +
        2 * src[rM + x] +
        src[rM + xp] +
        2 * src[rC + xm] +
        4 * src[idx] +
        2 * src[rC + xp] +
        src[rP + xm] +
        2 * src[rP + x] +
        src[rP + xp]) *
      0.0625;
    const smoothed = (src[idx] * keep + blur * blend + 0.5) | 0;
    const clamped = smoothed < 0 ? 0 : smoothed > 255 ? 255 : smoothed;
    out[idx] = lut ? lut[clamped] : clamped;
  };
  for (let x = 0; x < w; x++) {
    applyBorderPixel(x, 0);
    applyBorderPixel(x, hMinus1);
  }
  for (let y = 1; y < hMinus1; y++) {
    applyBorderPixel(0, y);
    applyBorderPixel(wMinus1, y);
  }
  return out;
}

/**
 * Menghapus garis pemisah putus-putus horizontal (`------SUMMARY SALES------`) secara selektif
 * berbasis komponen terhubung (CC) datar tanpa merusak huruf, angka, titik ribuan, maupun tanda
 * hubung tanggal/nomor laporan (`26-0293`, `30-12-26`).
 */
export function suppressHorizontalDashDividers(
  w: number,
  h: number,
  src: Uint8Array,
  options?: DashDividerSuppressOptions,
): DashDividerSuppressResult {
  const total = w * h;
  const maxPixels = options?.maxPixels ?? 4_200_000;
  if (w < 24 || h < 24 || src.length !== total || total > maxPixels) {
    return {data: src, removedCount: 0};
  }

  const inkThresh = options?.inkThresh ?? 215;
  const minClusterDashes = options?.minClusterDashes ?? 4;
  const minClusterSpanRatio = options?.minClusterSpanRatio ?? 0.1;
  const eraseHalo = options?.eraseHalo ?? true;

  // Label komponen 0 = latar putih, 1..N = komponen tinta (0-indexed di array stats via id-1)
  const labels = new Int32Array(total);
  const stack = new Int32Array(Math.min(total, 262_144));
  const initialCap = 2048;
  let cap = initialCap;
  let compCount = 0;

  let cX0 = new Int32Array(cap);
  let cY0 = new Int32Array(cap);
  let cX1 = new Int32Array(cap);
  let cY1 = new Int32Array(cap);
  let cArea = new Int32Array(cap);

  const growStats = () => {
    const nextCap = cap * 2;
    const grow = (arr: Int32Array) => {
      const next = new Int32Array(nextCap);
      next.set(arr);
      return next;
    };
    cX0 = grow(cX0);
    cY0 = grow(cY0);
    cX1 = grow(cX1);
    cY1 = grow(cY1);
    cArea = grow(cArea);
    cap = nextCap;
  };

  const wMinus1 = w - 1;
  const hMinus1 = h - 1;
  const maxStack = stack.length;

  for (let startY = 0; startY < h; startY++) {
    const startRow = startY * w;
    for (let startX = 0; startX < w; startX++) {
      const start = startRow + startX;
      if (labels[start] !== 0 || src[start] >= inkThresh) continue;
      const id = ++compCount;
      if (id > cap) {
        if (cap >= 65_536) {
          // Terlalu banyak komponen (mis. citra moiré mentah ekstrem): lewati agar aman
          return {data: src, removedCount: 0};
        }
        growStats();
      }

      let sp = 0;
      labels[start] = id;
      stack[sp++] = start;

      let minX = startX;
      let minY = startY;
      let maxX = startX;
      let maxY = startY;
      let area = 0;

      while (sp > 0) {
        const idx = stack[--sp];
        area++;
        const cy = (idx / w) | 0;
        const cx = idx - cy * w;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        if (cx > 0 && cx < wMinus1 && cy > 0 && cy < hMinus1) {
          const rM = idx - w;
          const rP = idx + w;
          if (labels[rM - 1] === 0 && src[rM - 1] < inkThresh) { labels[rM - 1] = id; if (sp < maxStack) stack[sp++] = rM - 1; }
          if (labels[rM] === 0 && src[rM] < inkThresh) { labels[rM] = id; if (sp < maxStack) stack[sp++] = rM; }
          if (labels[rM + 1] === 0 && src[rM + 1] < inkThresh) { labels[rM + 1] = id; if (sp < maxStack) stack[sp++] = rM + 1; }
          if (labels[idx - 1] === 0 && src[idx - 1] < inkThresh) { labels[idx - 1] = id; if (sp < maxStack) stack[sp++] = idx - 1; }
          if (labels[idx + 1] === 0 && src[idx + 1] < inkThresh) { labels[idx + 1] = id; if (sp < maxStack) stack[sp++] = idx + 1; }
          if (labels[rP - 1] === 0 && src[rP - 1] < inkThresh) { labels[rP - 1] = id; if (sp < maxStack) stack[sp++] = rP - 1; }
          if (labels[rP] === 0 && src[rP] < inkThresh) { labels[rP] = id; if (sp < maxStack) stack[sp++] = rP; }
          if (labels[rP + 1] === 0 && src[rP + 1] < inkThresh) { labels[rP + 1] = id; if (sp < maxStack) stack[sp++] = rP + 1; }
        } else {
          const yA = cy > 0 ? cy - 1 : 0;
          const yB = cy < hMinus1 ? cy + 1 : hMinus1;
          const xA = cx > 0 ? cx - 1 : 0;
          const xB = cx < wMinus1 ? cx + 1 : wMinus1;
          for (let ny = yA; ny <= yB; ny++) {
            const nro = ny * w;
            for (let nx = xA; nx <= xB; nx++) {
              const ni = nro + nx;
              if (labels[ni] === 0 && src[ni] < inkThresh) {
                labels[ni] = id;
                if (sp < maxStack) stack[sp++] = ni;
              }
            }
          }
        }
      }

      const slot = id - 1;
      cX0[slot] = minX;
      cY0[slot] = minY;
      cX1[slot] = maxX;
      cY1[slot] = maxY;
      cArea[slot] = area;
    }
  }

  if (compCount < 5) {
    return {data: src, removedCount: 0};
  }

  // Estimasi tinggi huruf median (abaikan noise kecil < 7px dan objek raksasa)
  const maxGlyphH = Math.min(80, Math.round(h * 0.15));
  const glyphHs: number[] = [];
  for (let i = 0; i < compCount; i++) {
    const ch = cY1[i] - cY0[i] + 1;
    if (ch >= 7 && ch <= maxGlyphH) {
      glyphHs.push(ch);
    }
  }
  const medCharH =
    glyphHs.length >= 5
      ? glyphHs.sort((a, b) => a - b)[Math.floor(glyphHs.length * 0.55)]
      : 16;

  const maxDashH = Math.max(4, Math.round(medCharH * 0.44));
  const minDashW = Math.max(5, Math.round(medCharH * 0.28));
  const minWideBarW = Math.max(18, Math.round(medCharH * 1.25));
  const minTallGlyphH = Math.max(7, Math.round(medCharH * 0.6));
  const rowTol = Math.max(3, Math.round(medCharH * 0.34));
  const minSpanPx = Math.max(24, Math.round(w * minClusterSpanRatio));

  // Kumpulkan indeks kandidat dash datar & bucket Y karakter tinggi agar pencarian O(1)
  const dashIds: number[] = [];
  const bandShift = 4; // 16px per pita Y
  const numBands = (h >> bandShift) + 1;
  const tallBands: number[][] = Array.from({length: numBands}, () => []);

  for (let i = 0; i < compCount; i++) {
    const area = cArea[i];
    if (area < 2) continue;
    const cw = cX1[i] - cX0[i] + 1;
    const ch = cY1[i] - cY0[i] + 1;
    if (ch >= minTallGlyphH && ch <= maxGlyphH * 1.4) {
      const b0 = Math.max(0, (cY0[i] - 2) >> bandShift);
      const b1 = Math.min(numBands - 1, (cY1[i] + 2) >> bandShift);
      for (let b = b0; b <= b1; b++) {
        tallBands[b].push(i);
      }
    }
    if (ch <= maxDashH && cw >= minDashW && cw / ch >= 1.65 && area / (cw * ch) >= 0.3) {
      dashIds.push(i);
    }
  }

  if (dashIds.length === 0) {
    return {data: src, removedCount: 0};
  }

  const gapMax = Math.max(4, Math.round(medCharH * 0.32));
  const isProtectedInlineHyphen = (slot: number): boolean => {
    const cw = cX1[slot] - cX0[slot] + 1;
    if (cw >= minWideBarW) return false;
    const yc = (cY0[slot] + cY1[slot]) * 0.5;
    const bucket = tallBands[Math.max(0, Math.min(numBands - 1, (yc | 0) >> bandShift))];
    let hasLeft = false;
    let hasRight = false;
    const sx0 = cX0[slot];
    const sx1 = cX1[slot];
    for (let k = 0; k < bucket.length; k++) {
      const ti = bucket[k];
      if (yc < cY0[ti] - 2 || yc > cY1[ti] + 2) continue;
      if (cX1[ti] < sx0 && sx0 - cX1[ti] <= gapMax) hasLeft = true;
      else if (cX0[ti] > sx1 && cX0[ti] - sx1 <= gapMax) hasRight = true;
      if (hasLeft && hasRight) return true;
    }
    return false;
  };

  // Urutkan dashIds berdasarkan pusat Y agar pengecekan pita klaster menjadi O(D log D + D*k)
  dashIds.sort((a, b) => cY0[a] + cY1[a] - (cY0[b] + cY1[b]));
  const dashYcs = new Float32Array(dashIds.length);
  for (let i = 0; i < dashIds.length; i++) {
    const slot = dashIds[i];
    dashYcs[i] = (cY0[slot] + cY1[slot]) * 0.5;
  }

  const eraseMask = new Uint8Array(compCount + 1);
  let removedCount = 0;

  for (let a = 0; a < dashIds.length; a++) {
    const slot = dashIds[a];
    if (isProtectedInlineHyphen(slot)) continue;
    const cw = cX1[slot] - cX0[slot] + 1;
    if (cw >= minWideBarW) {
      eraseMask[slot + 1] = 1;
      removedCount++;
      continue;
    }
    const yc = dashYcs[a];
    let countInBand = 1;
    let bandMinX = cX0[slot];
    let bandMaxX = cX1[slot];
    for (let b = a - 1; b >= 0 && yc - dashYcs[b] <= rowTol; b--) {
      const o = dashIds[b];
      countInBand++;
      if (cX0[o] < bandMinX) bandMinX = cX0[o];
      if (cX1[o] > bandMaxX) bandMaxX = cX1[o];
    }
    for (let b = a + 1; b < dashIds.length && dashYcs[b] - yc <= rowTol; b++) {
      const o = dashIds[b];
      countInBand++;
      if (cX0[o] < bandMinX) bandMinX = cX0[o];
      if (cX1[o] > bandMaxX) bandMaxX = cX1[o];
    }
    if (countInBand >= minClusterDashes && bandMaxX - bandMinX >= minSpanPx) {
      eraseMask[slot + 1] = 1;
      removedCount++;
    }
  }

  if (removedCount === 0) {
    return {data: src, removedCount: 0};
  }

  const out = new Uint8Array(src);
  for (let y = 0; y < h; y++) {
    const ro = y * w;
    for (let x = 0; x < w; x++) {
      const i = ro + x;
      const lbl = labels[i];
      if (lbl > 0 && eraseMask[lbl]) {
        out[i] = 255;
        if (eraseHalo) {
          if (y > 0 && src[i - w] > 140) out[i - w] = 255;
          if (y < hMinus1 && src[i + w] > 140) out[i + w] = 255;
          if (x > 0 && src[i - 1] > 140) out[i - 1] = 255;
          if (x < wMinus1 && src[i + 1] > 140) out[i + 1] = 255;
        }
      }
    }
  }

  return {data: out, removedCount};
}

/**
 * Memutihkan margin tepi luar sangat tipis (bawaan 1.5% lebar/tinggi) pada foto layar tablet
 * agar bayangan bezel / sudut bingkai tidak memicu token sampah `|` / `ce` / `Be` ber-confidence 0.
 */
export function whitenThinOuterMargin(
  w: number,
  h: number,
  src: Uint8Array,
  fracX = 0.015,
  fracY = 0.015,
): Uint8Array {
  if (w < 40 || h < 40) return src;
  const out = new Uint8Array(src);
  const bx = Math.max(0, Math.round(w * fracX));
  const by = Math.max(0, Math.round(h * fracY));
  for (let y = 0; y < h; y++) {
    const isEdgeY = y < by || y >= h - by;
    const ro = y * w;
    if (isEdgeY) {
      out.fill(255, ro, ro + w);
    } else {
      if (bx > 0) {
        out.fill(255, ro, ro + bx);
        out.fill(255, ro + w - bx, ro + w);
      }
    }
  }
  return out;
}
