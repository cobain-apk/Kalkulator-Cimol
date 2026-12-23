import {PSM} from 'tesseract.js';
import {
  createLocalTesseractWorker,
  terminateTesseractWorkerSafely,
} from './tesseractWorker';
import {
  estimateSalesOcrDataUrlBytes,
  getDrawableSize,
  loadDrawableSafe,
  type DrawableSource,
} from './salesOcrCanvas';

export interface StripBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  paperFraction: number;
}

export interface OfflineReceiptOcrOutput {
  rawText: string;
  engine: 'offline';
  detectedStripCount: number;
  stripPreviews: string[];
  skewAngles: number[];
  averageConfidence: number;
}

const MAX_HIGHRES_DIM = 2400;
const MAX_HIGHRES_PIXELS = 6_000_000;
const LOW_RAM_HIGHRES_DIM = 2000;
const LOW_RAM_HIGHRES_PIXELS = 4_000_000;

function getOfflineReceiptCanvasBudget(): {maxDim: number; maxPixels: number} {
  if (typeof navigator !== 'undefined') {
    const devMem = (navigator as Navigator & {deviceMemory?: number}).deviceMemory;
    if (typeof devMem === 'number' && devMem <= 3) {
      return {maxDim: LOW_RAM_HIGHRES_DIM, maxPixels: LOW_RAM_HIGHRES_PIXELS};
    }
  }
  return {maxDim: MAX_HIGHRES_DIM, maxPixels: MAX_HIGHRES_PIXELS};
}

/**
 * Mengidentifikasi piksel kertas struk termal (netral / saturasi rendah) dan membuang
 * latar belakang meja berwarna (mis. merah gelap, kayu, biru) serta pantulan silau merah.
 */
export function classifyReceiptPaperMask(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
): {isPaper: Uint8Array; gray: Uint8Array; paperRatio: number} {
  const total = w * h;
  const isPaper = new Uint8Array(total);
  const gray = new Uint8Array(total);
  let paperCount = 0;

  for (let p = 0, i = 0; p < total; p++, i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
    const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
    const sat = maxC - minC;
    const redExcess = r - Math.max(g, b);
    const lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    gray[p] = lum;

    // Kertas termal & layar tablet putih netral (atau silau lampu hangat di atas area terang), tolak meja/silau merah
    const isWarmWhiteScreenHighlight =
      redExcess < 28 && minC > 110 && lum > 155 && sat < 110;
    if ((redExcess < 28 && sat < 52 && minC > 48) || isWarmWhiteScreenHighlight) {
      isPaper[p] = 1;
      paperCount++;
    }
  }

  return {
    isPaper,
    gray,
    paperRatio: total > 0 ? paperCount / total : 0,
  };
}

/**
 * Mendeteksi kotak potong (bounding box) untuk 1, 2, atau 3+ lembar struk yang
 * diletakkan berdampingan, dengan batas atas-bawah ketat per lembar agar area
 * latar belakang tidak ikut terproses oleh Tesseract.
 */
export function detectReceiptStripBoxes(
  isPaper: Uint8Array,
  w: number,
  h: number,
): StripBox[] {
  if (w < 80 || h < 80) {
    return [{x0: 0, y0: 0, x1: w - 1, y1: h - 1, paperFraction: 1}];
  }

  // Hitung kepadatan kertas per kolom lalu haluskan dengan moving average
  const colRaw = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    let cnt = 0;
    for (let y = 0; y < h; y++) {
      cnt += isPaper[y * w + x];
    }
    colRaw[x] = cnt / h;
  }

  const win = Math.max(1, Math.round(w * 0.002));
  const colSmooth = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const a = Math.max(0, x - win);
    const b = Math.min(w - 1, x + win);
    let s = 0;
    for (let k = a; k <= b; k++) s += colRaw[k];
    colSmooth[x] = s / (b - a + 1);
  }

  // Ambang kolom berisi kertas cukup tinggi agar celah sempit miring antar lembar (Strip 1 & 2) tetap terpisah
  const colThreshold = 0.28;
  const rawIntervals: Array<{x0: number; x1: number}> = [];
  let inStrip = false;
  let curStart = 0;
  for (let x = 0; x < w; x++) {
    if (colSmooth[x] >= colThreshold) {
      if (!inStrip) {
        inStrip = true;
        curStart = x;
      }
    } else if (inStrip) {
      inStrip = false;
      rawIntervals.push({x0: curStart, x1: x - 1});
    }
  }
  if (inStrip) {
    rawIntervals.push({x0: curStart, x1: w - 1});
  }

  // Gabungkan hanya celah sangat tipis (< 0.8% lebar gambar) agar tidak menggabungkan dua struk terpisah
  const mergeGap = Math.max(2, Math.round(w * 0.008));
  const merged: Array<{x0: number; x1: number}> = [];
  for (const seg of rawIntervals) {
    const prev = merged[merged.length - 1];
    if (prev && seg.x0 - prev.x1 <= mergeGap) {
      prev.x1 = seg.x1;
    } else {
      merged.push({...seg});
    }
  }

  // Jika ada interval yang terlalu lebar (mis. 2 struk berdampingan hampir menempel), belah di lembah kertas terdalam
  const splitIntervals: Array<{x0: number; x1: number}> = [];
  const trySplitWide = (seg: {x0: number; x1: number}) => {
    const segW = seg.x1 - seg.x0 + 1;
    if (segW < w * 0.42) {
      splitIntervals.push(seg);
      return;
    }
    const s0 = seg.x0 + Math.round(segW * 0.25);
    const s1 = seg.x1 - Math.round(segW * 0.25);
    let minVal = 999;
    let minX = Math.round((seg.x0 + seg.x1) / 2);
    for (let x = s0; x <= s1; x++) {
      if (colSmooth[x] < minVal) {
        minVal = colSmooth[x];
        minX = x;
      }
    }
    if (minVal < 0.45) {
      trySplitWide({x0: seg.x0, x1: minX - 1});
      trySplitWide({x0: minX + 1, x1: seg.x1});
    } else {
      splitIntervals.push(seg);
    }
  };
  for (const seg of merged) {
    trySplitWide(seg);
  }

  const minStripW = Math.max(36, Math.round(w * 0.12));
  const minStripH = Math.max(48, Math.round(h * 0.14));
  const validSegs = splitIntervals.filter((seg) => seg.x1 - seg.x0 + 1 >= minStripW);
  const boxes: StripBox[] = [];

  for (let sIdx = 0; sIdx < validSegs.length; sIdx++) {
    const seg = validSegs[sIdx];
    const segW = seg.x1 - seg.x0 + 1;

    // Cari rentang vertikal kontigu terpanjang berisi kertas agar bintik silau terpisah (mis. di kanan atas meja)
    // tidak memperluas kotak potong Strip 3 ke atas.
    let bestY0 = -1;
    let bestY1 = -1;
    let bestLen = 0;
    let curY0 = -1;
    let gapAllowance = 0;
    const maxVerticalGap = Math.max(4, Math.round(h * 0.02));
    for (let y = 0; y < h; y++) {
      let rowCnt = 0;
      const ro = y * w;
      for (let x = seg.x0; x <= seg.x1; x++) rowCnt += isPaper[ro + x];
      const hasPaperRow = rowCnt >= segW * 0.25;
      if (hasPaperRow) {
        if (curY0 < 0) curY0 = y;
        gapAllowance = maxVerticalGap;
        const len = y - curY0 + 1;
        if (len > bestLen) {
          bestLen = len;
          bestY0 = curY0;
          bestY1 = y;
        }
      } else if (curY0 >= 0) {
        if (gapAllowance > 0) {
          gapAllowance--;
        } else {
          curY0 = -1;
        }
      }
    }

    if (bestY0 < 0 || bestY1 <= bestY0) continue;
    const segH = bestY1 - bestY0 + 1;
    if (segH < minStripH) continue;

    // Perlebar margin kiri/kanan agar sudut lembar miring (mis. digit 000 di kanan Strip 3
    // atau sisi kiri Strip 1) tidak terpotong; pada celah antar strip tetap aman tidak menabrak teks tetangga.
    const prevSeg = sIdx > 0 ? validSegs[sIdx - 1] : null;
    const nextSeg = sIdx + 1 < validSegs.length ? validSegs[sIdx + 1] : null;
    const maxExpandLeft = prevSeg
      ? Math.max(0, Math.floor((seg.x0 - prevSeg.x1) / 2))
      : Math.round(segW * 0.2);
    const maxExpandRight = nextSeg
      ? Math.max(0, Math.floor((nextSeg.x0 - seg.x1) / 2))
      : Math.round(segW * 0.2);
    const expandLeft = Math.max(0, Math.min(Math.round(segW * 0.16), maxExpandLeft));
    const expandRight = Math.max(0, Math.min(Math.round(segW * 0.18), maxExpandRight));
    const x0 = Math.max(0, seg.x0 - expandLeft);
    const x1 = Math.min(w - 1, seg.x1 + expandRight);

    // Hitung rasio piksel kertas di dalam kotak inti untuk menolak bintik silau meja
    let paperInBox = 0;
    for (let y = bestY0; y <= bestY1; y++) {
      const ro = y * w;
      for (let x = seg.x0; x <= seg.x1; x++) paperInBox += isPaper[ro + x];
    }
    const paperFraction = paperInBox / (segW * segH);
    if (paperFraction < 0.35) continue;

    const padY = Math.max(8, Math.round(segH * 0.025));
    boxes.push({
      x0,
      y0: Math.max(0, bestY0 - padY),
      x1,
      y1: Math.min(h - 1, bestY1 + padY),
      paperFraction,
    });
  }

  return boxes.length > 0
    ? boxes
    : [{x0: 0, y0: 0, x1: w - 1, y1: h - 1, paperFraction: 1}];
}

/**
 * Mengubah 1 potongan struk menjadi gambar biner hitam-di-atas-putih bersih menggunakan
 * integral image khusus di atas piksel kertas saja (latar meja tetap putih murni 255).
 */
export function binarizePaperStrip(
  gray: Uint8Array,
  isPaper: Uint8Array,
  fullW: number,
  box: StripBox,
  options?: {radius?: number; kOffset?: number; edgeErode?: number; loRatio?: number; hiRatio?: number},
): {w: number; h: number; bin: Uint8Array; flatGray: Uint8Array} {
  const cw = Math.max(1, box.x1 - box.x0 + 1);
  const ch = Math.max(1, box.y1 - box.y0 + 1);
  const total = cw * ch;

  const subGray = new Uint8Array(total);
  const subPaper = new Uint8Array(total);
  for (let y = 0; y < ch; y++) {
    const srcRow = (box.y0 + y) * fullW + box.x0;
    const dstRow = y * cw;
    for (let x = 0; x < cw; x++) {
      const p = isPaper[srcRow + x];
      subPaper[dstRow + x] = p;
      // Simpan nilai grayscale asli agar tinta gelap pekat di atas kertas tidak hilang
      subGray[dstRow + x] = gray[srcRow + x];
    }
  }

  // Bangun rentang kertas [left..right] per baris agar tinta hitam DI DALAM kertas tetap dipertahankan,
  // sementara latar meja berwarna di luar tepi kertas selalu diubah menjadi putih murni (255).
  const rE = options?.edgeErode ?? Math.max(2, Math.min(5, Math.round(cw / 180)));
  const insideRow = new Uint8Array(total);
  for (let y = 0; y < ch; y++) {
    const ro = y * cw;
    let firstX = -1;
    let lastX = -1;
    for (let x = 0; x < cw; x++) {
      if (subPaper[ro + x]) {
        if (firstX < 0) firstX = x;
        lastX = x;
      }
    }
    if (firstX >= 0 && lastX - firstX > cw * 0.25) {
      const xStart = Math.min(lastX, firstX + rE);
      const xEnd = Math.max(xStart, lastX - rE);
      for (let x = xStart; x <= xEnd; x++) {
        insideRow[ro + x] = 1;
      }
    }
  }
  // Potong sedikit margin atas-bawah tepi sobekan agar tidak menjadi garis hitam
  const eroded = new Uint8Array(total);
  const yStartAll = Math.min(ch - 1, rE);
  const yEndAll = Math.max(yStartAll, ch - 1 - rE);
  for (let y = yStartAll; y <= yEndAll; y++) {
    const ro = y * cw;
    for (let x = 0; x < cw; x++) {
      eroded[ro + x] = insideRow[ro + x];
    }
  }

  const integral = new Float64Array(total);
  const pInt = new Uint32Array(total);
  for (let y = 0; y < ch; y++) {
    let rs = 0;
    let rp = 0;
    const ro = y * cw;
    for (let x = 0; x < cw; x++) {
      const idx = ro + x;
      const p = subPaper[idx];
      rs += p ? subGray[idx] : 0;
      rp += p;
      integral[idx] = (y > 0 ? integral[idx - cw] : 0) + rs;
      pInt[idx] = (y > 0 ? pInt[idx - cw] : 0) + rp;
    }
  }

  const rad = options?.radius ?? Math.max(24, Math.min(64, Math.round(cw / 16)));
  const kOffset = options?.kOffset ?? 14;
  const loRatio = options?.loRatio ?? 0.60;
  const hiRatio = options?.hiRatio ?? 0.92;
  const ratioSpan = Math.max(0.1, hiRatio - loRatio);
  const bin = new Uint8Array(total);
  const flatGray = new Uint8Array(total);
  bin.fill(255);
  flatGray.fill(255);

  for (let y = 0; y < ch; y++) {
    const y1 = Math.max(0, y - rad);
    const y2 = Math.min(ch - 1, y + rad);
    const ro = y * cw;
    for (let x = 0; x < cw; x++) {
      const idx = ro + x;
      if (!eroded[idx]) continue;
      const x1 = Math.max(0, x - rad);
      const x2 = Math.min(cw - 1, x + rad);
      const sum =
        integral[y2 * cw + x2] -
        (y1 > 0 ? integral[(y1 - 1) * cw + x2] : 0) -
        (x1 > 0 ? integral[y2 * cw + (x1 - 1)] : 0) +
        (y1 > 0 && x1 > 0 ? integral[(y1 - 1) * cw + (x1 - 1)] : 0);
      const pCnt =
        pInt[y2 * cw + x2] -
        (y1 > 0 ? pInt[(y1 - 1) * cw + x2] : 0) -
        (x1 > 0 ? pInt[y2 * cw + (x1 - 1)] : 0) +
        (y1 > 0 && x1 > 0 ? pInt[(y1 - 1) * cw + (x1 - 1)] : 0);
      if (pCnt < 8) continue;
      const mean = sum / pCnt;
      const v = subGray[idx];
      // `bin` dipakai khusus untuk estimasi sudut miring (deskew)
      bin[idx] = v < mean - kOffset && mean > 52 ? 0 : 255;
      // `flatGray` dipakai Tesseract LSTM agar tepi kurva huruf/angka tetap halus (anti-aliased)
      if (mean > 35) {
        const ratio = v / mean;
        const gOut = Math.round(((ratio - loRatio) / ratioSpan) * 255);
        flatGray[idx] = gOut < 0 ? 0 : gOut > 255 ? 255 : gOut;
      }
    }
  }

  return {w: cw, h: ch, bin, flatGray};
}

/**
 * Mencari sudut kemiringan (deskew) tiap lembar struk menggunakan varians proyeksi
 * horizontal piksel tinta. Mengembalikan derajat rotasi koreksi (-maxDeg..+maxDeg).
 */
export function findStripSkewAngle(
  w: number,
  h: number,
  bin: Uint8Array,
  maxDeg = 10,
  stepDeg = 0.5,
): number {
  const scale = Math.max(1, Math.floor(w / 220));
  const sw = Math.floor(w / scale);
  const sh = Math.floor(h / scale);
  if (sw < 20 || sh < 20) return 0;

  const pts: number[] = [];
  for (let y = 0; y < sh; y++) {
    const sy = y * scale;
    for (let x = 0; x < sw; x++) {
      if (bin[sy * w + x * scale] < 128) {
        pts.push(x - sw / 2, y - sh / 2);
      }
    }
  }
  if (pts.length < 120) return 0;

  const maxDim = Math.ceil(Math.hypot(sw, sh));
  const hist = new Uint32Array(maxDim + 4);
  const offset = Math.floor(maxDim / 2);
  let bestAngle = 0;
  let bestVar = -1;

  for (let deg = -maxDeg; deg <= maxDeg; deg += stepDeg) {
    const rad = (deg * Math.PI) / 180;
    const sinA = Math.sin(rad);
    const cosA = Math.cos(rad);
    hist.fill(0);
    for (let i = 0; i < pts.length; i += 2) {
      const ny = Math.round(pts[i] * sinA + pts[i + 1] * cosA) + offset;
      if (ny >= 0 && ny < hist.length) hist[ny]++;
    }
    let sumSq = 0;
    for (let y = 0; y < hist.length; y++) {
      const v = hist[y];
      sumSq += v * v;
    }
    if (sumSq > bestVar) {
      bestVar = sumSq;
      bestAngle = deg;
    }
  }

  return Number(bestAngle.toFixed(1));
}

function rotateAndCropGrayBilinear(
  w: number,
  h: number,
  src: Uint8Array,
  deg: number,
  pad = 28,
): {w: number; h: number; data: Uint8Array} {
  let rotW = w;
  let rotH = h;
  let rotData = src;

  if (Math.abs(deg) >= 0.35) {
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    rotW = Math.ceil(Math.abs(w * cos) + Math.abs(h * sin));
    rotH = Math.ceil(Math.abs(w * sin) + Math.abs(h * cos));
    rotData = new Uint8Array(rotW * rotH);
    rotData.fill(255);
    const cx = w / 2;
    const cy = h / 2;
    const ncx = rotW / 2;
    const ncy = rotH / 2;
    for (let y = 0; y < rotH; y++) {
      const dy = y - ncy;
      const dstRow = y * rotW;
      for (let x = 0; x < rotW; x++) {
        const dx = x - ncx;
        const fx = dx * cos + dy * sin + cx;
        const fy = -dx * sin + dy * cos + cy;
        if (fx >= 0 && fx < w - 1 && fy >= 0 && fy < h - 1) {
          const x0 = Math.floor(fx);
          const y0 = Math.floor(fy);
          const tx = fx - x0;
          const ty = fy - y0;
          const r0 = y0 * w + x0;
          const r1 = r0 + w;
          const top = src[r0] * (1 - tx) + src[r0 + 1] * tx;
          const bot = src[r1] * (1 - tx) + src[r1 + 1] * tx;
          rotData[dstRow + x] = Math.round(top * (1 - ty) + bot * ty);
        }
      }
    }
  }

  let minX = rotW;
  let maxX = 0;
  let minY = rotH;
  let maxY = 0;
  let found = false;
  for (let y = 0; y < rotH; y++) {
    const ro = y * rotW;
    for (let x = 0; x < rotW; x++) {
      if (rotData[ro + x] < 210) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        found = true;
      }
    }
  }
  if (!found || maxX <= minX || maxY <= minY) {
    return {w: rotW, h: rotH, data: rotData};
  }

  const x0 = Math.max(0, minX - pad);
  const y0 = Math.max(0, minY - pad);
  const x1 = Math.min(rotW - 1, maxX + pad);
  const y1 = Math.min(rotH - 1, maxY + pad);
  const cw = x1 - x0 + 1;
  const ch = y1 - y0 + 1;
  const out = new Uint8Array(cw * ch);
  out.fill(255);
  for (let y = 0; y < ch; y++) {
    const srcRow = (y0 + y) * rotW + x0;
    const dstRow = y * cw;
    for (let x = 0; x < cw; x++) {
      out[dstRow + x] = rotData[srcRow + x];
    }
  }
  return {w: cw, h: ch, data: out};
}

function binaryToCanvas(w: number, h: number, bin: Uint8Array): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    throw new Error('Browser tidak mendukung pemrosesan kanvas untuk OCR offline.');
  }
  const imgData = ctx.createImageData(w, h);
  const data = imgData.data;
  for (let p = 0, i = 0; p < w * h; p++, i += 4) {
    const v = bin[p];
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

function makePreviewDataUrl(canvas: HTMLCanvasElement, maxH = 260): string {
  try {
    const scale = canvas.height > maxH ? maxH / canvas.height : 1;
    const pw = Math.max(1, Math.round(canvas.width * scale));
    const ph = Math.max(1, Math.round(canvas.height * scale));
    const pCanvas = document.createElement('canvas');
    pCanvas.width = pw;
    pCanvas.height = ph;
    const pCtx = pCanvas.getContext('2d');
    if (!pCtx) return '';
    pCtx.fillStyle = '#FFFFFF';
    pCtx.fillRect(0, 0, pw, ph);
    pCtx.drawImage(canvas, 0, 0, pw, ph);
    const url = pCanvas.toDataURL('image/jpeg', 0.72);
    pCanvas.width = 0;
    pCanvas.height = 0;
    return url;
  } catch {
    return '';
  }
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  if (typeof canvas.toBlob !== 'function') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b), 'image/png');
    } catch {
      resolve(null);
    }
  });
}

function classifyStripSection(text: string, idx: number, total: number): 'items' | 'modifier' | 'summary' {
  if (/\b(?:bumbu\s*pors|level\s*pedas|top(?:p)?ing\s*untuk|daun\s*jeruk|bawang\s*putih|asin\s*pedas|jagung\s*bakar|barbeque)\b/i.test(text)) {
    return 'modifier';
  }
  if (/\b(?:summary\s*sales|item\s*sales|gross\s*sales|method\s*of\s*payment|qr\s*bca|tiktok\s*go|void\s*bill|total\s*omset|total\s*settlement|jumlah\s*uang|selisih\s*uang)\b/i.test(text)) {
    return 'summary';
  }
  if (/\b(?:shift\s*report|category\s*:|cimol|report\s*no|sales\s*receipt)\b/i.test(text)) {
    return 'items';
  }
  if (total === 3) {
    return idx === 0 ? 'items' : idx === 1 ? 'modifier' : 'summary';
  }
  return 'items';
}

function fixThermalFragmentText(text: string): string {
  if (!text) return '';
  return text
    .replace(/\b(?:cihol|cimol|cimal|cinol)\s+bo\s*\n+\s*jot\s+porst?\s*besar\b/gi, 'CIMOL BOJOT PORSI BESAR')
    .replace(/\b(?:cihol|cimol|cimal|cinol)\s+bo\s*\n+\s*jot\s+porst?\s*kecil\b/gi, 'CIMOL BOJOT PORSI KECIL')
    .replace(/\b(?:cihol|cimol|cimal|cinol)\s+ay\s*\n+\s*am\s+porst?\s*besar\b/gi, 'CIMOL AYAM PORSI BESAR')
    .replace(/\b(?:cihol|cimol|cimal|cinol)\s+ay\s*\n+\s*am\s+porst?\s*kecil\b/gi, 'CIMOL AYAM PORSI KECIL')
    .replace(/\b(?:cihol|cimol|cimal|cinol)\s+be\s*\n+\s*ef\s+porst?\s*besar\b/gi, 'CIMOL BEEF PORSI BESAR')
    .replace(/\b(?:cihol|cimol|cimal|cinol)\s+be\s*\n+\s*ef\s+porst?\s*kecil\b/gi, 'CIMOL BEEF PORSI KECIL')
    .replace(/\b(?:mol\s+md|cimol\s+mo)\s*\n+\s*(?:ia|za|zza)\s+porst?\s*besar\b/gi, 'CIMOL MOZZA PORSI BESAR')
    .replace(/\b(?:mol\s+md|cimol\s+mo)\s*\n+\s*(?:ia|za|zza)\s+porst?\s*kecil\b/gi, 'CIMOL MOZZA PORSI KECIL')
    .replace(/\b(?:jarella|zarella)\s+kua[hn]\s+kej[u]?\b/gi, 'ZARELLA KUAH KEJU')
    .replace(/\bcategory\s*:\s*cim[o0]l\s+(?:kuah|kuch|xuah|kush|kuch)\b/gi, 'Category:Cimol Kuah')
    .replace(/\bcategory\s*:\s*cim[o0]l\s+(?:beef|b[e3]mf|tee!|be[e3]t)\b/gi, 'Category:Cimol Beef')
    .replace(/\bcategory\s*:\s*cim[o0]l\s+(?:mix|m[i1l]x)\b/gi, 'Category:Cimol Mix')
    .replace(/\bcategory\s*:\s*cim[o0]l\s+(?:moz+a|m[o0]z+a)\b/gi, 'Category:Cimol Mozza')
    .replace(/\bcategory\s*:\s*cim[o0]l\s+(?:ayam|ay[a4]m)\b/gi, 'Category:Cimol Ayam')
    .replace(/\b(?:sel1sih|selish|salish|sel1eth)\s+(?:u?ang|lang)\b/gi, 'Selisih Uang')
    .replace(/\b(?:jumlah|juslah)\s+(?:uang|lang)\b/gi, 'Jumlah Uang')
    .replace(/\btota[l1\)]\s+oms[e3][t!]\b/gi, 'Total Omset')
    .replace(/\btota[l1\)]\s+settlement\s+c(?:ash|oon|ozi)\b/gi, 'Total Settlement Cash');
}

export interface OrientedReceiptStripsResult {
  orientation: 'vertical' | 'horizontal';
  rotationDeg: 0 | 90 | 270;
  /** Kotak potong tiap struk pada sistem koordinat setelah rotasi upright (`rotW` x `rotH`). */
  boxes: StripBox[];
  rotW: number;
  rotH: number;
  orientedIsPaper: Uint8Array;
  orientedGray: Uint8Array;
}

function rotateBuffer90CW(src: Uint8Array, w: number, h: number): Uint8Array {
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

function rotateBuffer270CW(src: Uint8Array, w: number, h: number): Uint8Array {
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

function measureStripLeftRightInkBalance(
  gray: Uint8Array,
  isPaper: Uint8Array,
  fullW: number,
  boxes: StripBox[],
): {leftInk: number; rightInk: number} {
  let leftInk = 0;
  let rightInk = 0;
  for (const box of boxes) {
    const {w, h, bin} = binarizePaperStrip(gray, isPaper, fullW, box);
    if (w < 20 || h < 20) continue;
    const y0 = Math.floor(h * 0.08);
    const y1 = Math.floor(h * 0.92);
    const lx0 = Math.floor(w * 0.08);
    const lx1 = Math.floor(w * 0.45);
    const rx0 = Math.floor(w * 0.55);
    const rx1 = Math.floor(w * 0.92);
    for (let y = y0; y < y1; y++) {
      const ro = y * w;
      for (let x = lx0; x < lx1; x++) {
        if (bin[ro + x] === 0) leftInk++;
      }
      for (let x = rx0; x < rx1; x++) {
        if (bin[ro + x] === 0) rightInk++;
      }
    }
  }
  return {leftInk, rightInk};
}

/**
 * Mendeteksi tata letak multi-struk baik berdiri (kolom kiri->kanan) maupun miring 90°
 * (baris horizontal bertumpuk atas->bawah), lalu menentukan rotasi 0° / +90° / +270°
 * agar teks label berada di sisi kiri (tegak) sebelum dipotong & dibaca OCR.
 */
export function detectOrientedReceiptStrips(
  isPaper: Uint8Array,
  gray: Uint8Array,
  w: number,
  h: number,
  paperRatio: number,
): OrientedReceiptStripsResult {
  const vBoxes = detectReceiptStripBoxes(isPaper, w, h);
  if (shouldAutoSplitMultiReceiptStrips(vBoxes, w, paperRatio)) {
    return {
      orientation: 'vertical',
      rotationDeg: 0,
      boxes: vBoxes,
      rotW: w,
      rotH: h,
      orientedIsPaper: isPaper,
      orientedGray: gray,
    };
  }

  // Cek apakah struk disusun horizontal (foto miring 90°): rotasi 90° CW menguji pemisahan kolom
  const rotW = h;
  const rotH = w;
  const rotPaper90 = rotateBuffer90CW(isPaper, w, h);
  const rotGray90 = rotateBuffer90CW(gray, w, h);
  const hBoxes90 = detectReceiptStripBoxes(rotPaper90, rotW, rotH);

  if (shouldAutoSplitMultiReceiptStrips(hBoxes90, rotW, paperRatio)) {
    const {leftInk, rightInk} = measureStripLeftRightInkBalance(rotGray90, rotPaper90, rotW, hBoxes90);
    if (leftInk >= rightInk) {
      return {
        orientation: 'horizontal',
        rotationDeg: 90,
        boxes: hBoxes90,
        rotW,
        rotH,
        orientedIsPaper: rotPaper90,
        orientedGray: rotGray90,
      };
    }

    const boxes270 = hBoxes90
      .map((b) => ({
        x0: rotW - 1 - b.x1,
        y0: rotH - 1 - b.y1,
        x1: rotW - 1 - b.x0,
        y1: rotH - 1 - b.y0,
        paperFraction: b.paperFraction,
      }))
      .sort((a, b) => a.x0 - b.x0);

    return {
      orientation: 'horizontal',
      rotationDeg: 270,
      boxes: boxes270,
      rotW,
      rotH,
      orientedIsPaper: rotateBuffer270CW(isPaper, w, h),
      orientedGray: rotateBuffer270CW(gray, w, h),
    };
  }

  return {
    orientation: 'vertical',
    rotationDeg: 0,
    boxes: vBoxes,
    rotW: w,
    rotH: h,
    orientedIsPaper: isPaper,
    orientedGray: gray,
  };
}

export function mapRotatedStripCropToSource(
  rotatedBounds: {sx: number; sy: number; sw: number; sh: number},
  origW: number,
  origH: number,
  rotationDeg: 0 | 90 | 270,
): {sx: number; sy: number; sw: number; sh: number} {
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

/**
 * Pipeline OCR Offline resolusi tinggi untuk foto struk 1–3 lembar pada latar meja
 * gelap/berwarna (seperti merah gelap): isolasi kertas netral, threshold adaptif lembut
 * khusus piksel kertas, deskew otomatis per lembar, lalu pembacaan Tesseract lokal.
 */
export async function runHighResOfflineReceiptOcr(
  file: File,
): Promise<OfflineReceiptOcrOutput> {
  const loaded = await loadDrawableSafe(file);
  const {width: rawW, height: rawH} = getDrawableSize(loaded.drawable);
  const srcW = Math.max(1, rawW);
  const srcH = Math.max(1, rawH);

  const {maxDim, maxPixels} = getOfflineReceiptCanvasBudget();
  let targetW = srcW;
  let targetH = srcH;
  if (targetW > maxDim) {
    const r = maxDim / targetW;
    targetW = maxDim;
    targetH = Math.max(1, Math.round(targetH * r));
  }
  if (targetH > maxDim) {
    const r = maxDim / targetH;
    targetH = maxDim;
    targetW = Math.max(1, Math.round(targetW * r));
  }
  if (targetW * targetH > maxPixels) {
    const r = Math.sqrt(maxPixels / (targetW * targetH));
    targetW = Math.max(1, Math.round(targetW * r));
    targetH = Math.max(1, Math.round(targetH * r));
  }

  const baseCanvas = document.createElement('canvas');
  baseCanvas.width = targetW;
  baseCanvas.height = targetH;
  const baseCtx = baseCanvas.getContext('2d');
  if (!baseCtx) {
    loaded.cleanup();
    baseCanvas.width = 0;
    baseCanvas.height = 0;
    throw new Error('Browser tidak mendukung pemrosesan kanvas untuk OCR offline.');
  }
  baseCtx.fillStyle = '#FFFFFF';
  baseCtx.fillRect(0, 0, targetW, targetH);
  baseCtx.drawImage(loaded.drawable, 0, 0, targetW, targetH);

  let rgba: Uint8ClampedArray;
  try {
    rgba = baseCtx.getImageData(0, 0, targetW, targetH).data;
  } finally {
    loaded.cleanup();
    baseCanvas.width = 0;
    baseCanvas.height = 0;
  }

  const {isPaper, gray, paperRatio} = classifyReceiptPaperMask(rgba, targetW, targetH);
  const oriented =
    paperRatio > 0.85
      ? {
          boxes: [{x0: 0, y0: 0, x1: targetW - 1, y1: targetH - 1, paperFraction: 1}],
          rotW: targetW,
          rotH: targetH,
          orientedIsPaper: isPaper,
          orientedGray: gray,
        }
      : detectOrientedReceiptStrips(isPaper, gray, targetW, targetH, paperRatio);
  const stripBoxes = oriented.boxes;
  const stripGridW = oriented.rotW;
  const stripPaper = oriented.orientedIsPaper;
  const stripGray = oriented.orientedGray;

  const worker = await createLocalTesseractWorker('eng');

  const stripPreviews: string[] = [];
  const skewAngles: number[] = [];
  const stripResults: Array<{text: string; conf: number; section: 'items' | 'modifier' | 'summary'}> = [];

  try {
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
      preserve_interword_spaces: '1',
      user_defined_dpi: '300',
    });

    for (let i = 0; i < stripBoxes.length; i++) {
      const box = stripBoxes[i];
      const {w: sw, h: sh, bin, flatGray} = binarizePaperStrip(stripGray, stripPaper, stripGridW, box);
      const angle = findStripSkewAngle(sw, sh, bin, 10, 0.5);
      skewAngles.push(angle);
      const straightened = rotateAndCropGrayBilinear(sw, sh, flatGray, angle, 28);
      const stripCanvas = binaryToCanvas(straightened.w, straightened.h, straightened.data);
      stripPreviews.push(makePreviewDataUrl(stripCanvas));

      let objectUrl: string | null = null;
      try {
        const blob = await canvasToBlob(stripCanvas);
        if (blob) {
          objectUrl = URL.createObjectURL(blob);
        }
        const rec = await worker.recognize(objectUrl ?? stripCanvas, {}, {text: true});
        const rawPart = fixThermalFragmentText((rec?.data?.text ?? '').trim());
        const conf = typeof rec?.data?.confidence === 'number' ? rec.data.confidence : 0;
        if (rawPart) {
          stripResults.push({
            text: rawPart,
            conf,
            section: classifyStripSection(rawPart, i, stripBoxes.length),
          });
        }
      } finally {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        stripCanvas.width = 0;
        stripCanvas.height = 0;
      }
    }
  } finally {
    await terminateTesseractWorkerSafely(worker);
  }

  const orderedParts: string[] = [];
  const itemsPart = stripResults.filter((s) => s.section === 'items').map((s) => s.text);
  const modifierPart = stripResults.filter((s) => s.section === 'modifier').map((s) => s.text);
  const summaryPart = stripResults.filter((s) => s.section === 'summary').map((s) => s.text);

  if (itemsPart.length > 0) orderedParts.push(itemsPart.join('\n'));
  if (modifierPart.length > 0) orderedParts.push(`\n---MODIFIER---\n${modifierPart.join('\n')}`);
  if (summaryPart.length > 0) orderedParts.push(`\n---SUMMARY SALES---\n${summaryPart.join('\n')}`);

  const averageConfidence =
    stripResults.length > 0
      ? Math.round(stripResults.reduce((s, r) => s + r.conf, 0) / stripResults.length)
      : 0;

  return {
    rawText: orderedParts.join('\n').trim(),
    engine: 'offline',
    detectedStripCount: stripBoxes.length,
    stripPreviews: stripPreviews.filter(Boolean),
    skewAngles,
    averageConfidence,
  };
}

export interface OnlineAutoStripResult {
  dataUrl: string;
  mimeType: 'image/jpeg';
  fileName: string;
  width: number;
  height: number;
  estimatedBytes: number;
  previewDataUrl: string;
}

export interface OnlineAutoStripBundle {
  primaryStrips: OnlineAutoStripResult[];
  compactStrips: OnlineAutoStripResult[];
  detectedStripCount: number;
  paperRatio: number;
}

export function shouldAutoSplitMultiReceiptStrips(
  boxes: StripBox[],
  detWidth: number,
  paperRatio: number,
): boolean {
  if (detWidth <= 0 || boxes.length < 2 || boxes.length > 4) return false;
  if (paperRatio < 0.15 || paperRatio > 0.78) return false;
  const allWellFilled = boxes.every((b) => b.paperFraction >= 0.65 && b.x1 > b.x0 && b.y1 > b.y0);
  if (!allWellFilled) return false;
  const avgWidthFrac =
    boxes.reduce((sum, b) => sum + (b.x1 - b.x0) / detWidth, 0) / boxes.length;
  return avgWidthFrac < 0.52;
}

/**
 * Menghitung batas potong aman (tilt-safe) pada resolusi asli untuk OCR online:
 * - Sisi luar (tanpa tetangga): ruang napas lega (~16% lebar strip, 60–160 px) agar sudut
 *   struk miring maupun tepi bergerigi tidak pernah terpotong.
 * - Sisi dalam (bersebelahan strip lain): beri kelonggaran aman (~6% lebar strip) melewati
 *   titik tengah celah agar huruf/angka tepi strip miring tetap utuh (Gemini Vision kebal
 *   terhadap sedikit pinggiran strip sebelah, namun gagal jika digit tepi terpotong).
 * - Atas/bawah: ruang napas ~6% tinggi strip (48–140 px) agar header & baris "-0" tetap aman.
 */
export function computeSafeOnlineStripCropBounds(
  boxes: StripBox[],
  index: number,
  origW: number,
  origH: number,
  detW: number,
  detH: number,
): {sx: number; sy: number; sw: number; sh: number} {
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
  const innerPadX = Math.max(28, Math.min(72, Math.round(stripOrigW * 0.06)));
  const padY = Math.max(48, Math.min(140, Math.round(stripOrigH * 0.055)));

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

function exportStripJpegWithinBudget(
  canvas: HTMLCanvasElement,
  initialQuality: number,
  maxBytes: number,
): {dataUrl: string; estimatedBytes: number} {
  let quality = initialQuality;
  let dataUrl = canvas.toDataURL('image/jpeg', quality);
  let bytes = estimateSalesOcrDataUrlBytes(dataUrl);
  while (bytes > maxBytes && quality > 0.58) {
    quality = Math.max(0.58, Math.round((quality - 0.08) * 100) / 100);
    dataUrl = canvas.toDataURL('image/jpeg', quality);
    bytes = estimateSalesOcrDataUrlBytes(dataUrl);
  }
  return {dataUrl, estimatedBytes: bytes};
}

/**
 * Memisahkan otomatis 2–4 lembar struk termal yang difoto berdampingan di atas meja
 * berwarna/gelap menggunakan kanvas deteksi ringan (maks. 720px, ~1,5 MB RGBA),
 * lalu me-render tiap lembar dari gambar asli dengan lebar tajam tanpa background meja
 * agar OCR online (images[]) membaca angka kecil & modifier jauh lebih akurat.
 * Mengembalikan null bila foto hanya berisi 1 struk / bukan multi-strip.
 */
export async function splitMultiReceiptStripsForOnline(
  source: File | Blob | string,
  options: {
    fileName?: string;
    detectMaxLongEdge?: number;
    maxStripWidth?: number;
    maxStripHeight?: number;
    maxBytesPerStrip?: number;
    compactMaxStripWidth?: number;
    compactMaxStripHeight?: number;
    compactMaxBytesPerStrip?: number;
  } = {},
): Promise<OnlineAutoStripBundle | null> {
  if (typeof document === 'undefined') return null;

  const {
    fileName = 'receipt.jpg',
    detectMaxLongEdge = 720,
    maxStripWidth = 720,
    maxStripHeight = 2200,
    maxBytesPerStrip = 135_000,
    compactMaxStripWidth = 580,
    compactMaxStripHeight = 1760,
    compactMaxBytesPerStrip = 90_000,
  } = options;

  let loaded: {drawable: DrawableSource; cleanup: () => void} | null = null;
  const detectCanvas = document.createElement('canvas');

  try {
    loaded = await loadDrawableSafe(source);
    const {width: rawW, height: rawH} = getDrawableSize(loaded.drawable);
    const origW = Math.max(1, rawW);
    const origH = Math.max(1, rawH);
    if (origW < 600 || origH < 400) return null;

    const detScale = Math.min(1, detectMaxLongEdge / Math.max(origW, origH));
    const detW = Math.max(32, Math.round(origW * detScale));
    const detH = Math.max(32, Math.round(origH * detScale));
    detectCanvas.width = detW;
    detectCanvas.height = detH;
    const detCtx = detectCanvas.getContext('2d');
    if (!detCtx) return null;
    detCtx.fillStyle = '#FFFFFF';
    detCtx.fillRect(0, 0, detW, detH);
    detCtx.drawImage(loaded.drawable, 0, 0, detW, detH);

    const {data: rgba} = detCtx.getImageData(0, 0, detW, detH);
    const {isPaper, gray, paperRatio} = classifyReceiptPaperMask(rgba, detW, detH);
    const oriented = detectOrientedReceiptStrips(isPaper, gray, detW, detH, paperRatio);
    const boxes = oriented.boxes;
    if (!shouldAutoSplitMultiReceiptStrips(boxes, oriented.rotW, paperRatio)) {
      return null;
    }

    const rotOrigW = oriented.rotationDeg === 0 ? origW : origH;
    const rotOrigH = oriented.rotationDeg === 0 ? origH : origW;

    // Bebaskan buffer kanvas deteksi sebelum mulai memotong strip resolusi penuh
    detectCanvas.width = 0;
    detectCanvas.height = 0;

    const baseName = fileName.replace(/\.[a-z0-9]+$/i, '') || 'receipt';

    const primaryStrips: OnlineAutoStripResult[] = [];
    const compactStrips: OnlineAutoStripResult[] = [];

    const renderStrip = (
      sx: number,
      sy: number,
      sw: number,
      sh: number,
      uprightSrcW: number,
      uprightSrcH: number,
      rotationDeg: 0 | 90 | 270,
      targetMaxW: number,
      targetMaxH: number,
      targetMaxBytes: number,
      quality: number,
      stripIdx: number,
      includePreview: boolean,
    ): OnlineAutoStripResult | null => {
      const ratio = Math.min(1, targetMaxW / uprightSrcW, targetMaxH / uprightSrcH);
      const outW = Math.max(1, Math.round(uprightSrcW * ratio));
      const outH = Math.max(1, Math.round(uprightSrcH * ratio));
      const sCanvas = document.createElement('canvas');
      sCanvas.width = outW;
      sCanvas.height = outH;
      try {
        const sCtx = sCanvas.getContext('2d');
        if (!sCtx) return null;
        sCtx.imageSmoothingEnabled = true;
        sCtx.imageSmoothingQuality = 'high';
        sCtx.fillStyle = '#FFFFFF';
        sCtx.fillRect(0, 0, outW, outH);
        const supportsCssFilter = typeof sCtx.filter === 'string';
        sCtx.save();
        if (supportsCssFilter) {
          sCtx.filter = 'contrast(1.12) brightness(1.02)';
        }
        if (rotationDeg === 90) {
          sCtx.translate(outW, 0);
          sCtx.rotate(Math.PI / 2);
          sCtx.drawImage(loaded!.drawable, sx, sy, sw, sh, 0, 0, outH, outW);
        } else if (rotationDeg === 270) {
          sCtx.translate(0, outH);
          sCtx.rotate(-Math.PI / 2);
          sCtx.drawImage(loaded!.drawable, sx, sy, sw, sh, 0, 0, outH, outW);
        } else {
          sCtx.drawImage(loaded!.drawable, sx, sy, sw, sh, 0, 0, outW, outH);
        }
        sCtx.restore();
        if (supportsCssFilter) {
          sCtx.filter = 'none';
        }
        const exported = exportStripJpegWithinBudget(sCanvas, quality, targetMaxBytes);
        const previewDataUrl = includePreview ? makePreviewDataUrl(sCanvas, 260) : '';
        return {
          dataUrl: exported.dataUrl,
          mimeType: 'image/jpeg',
          fileName: `${baseName}-strip-${stripIdx}.jpg`,
          width: outW,
          height: outH,
          estimatedBytes: exported.estimatedBytes,
          previewDataUrl,
        };
      } finally {
        sCanvas.width = 0;
        sCanvas.height = 0;
      }
    };

    for (let i = 0; i < boxes.length; i++) {
      const rotatedBounds = computeSafeOnlineStripCropBounds(
        boxes,
        i,
        rotOrigW,
        rotOrigH,
        oriented.rotW,
        oriented.rotH,
      );
      const {sx, sy, sw, sh} = mapRotatedStripCropToSource(
        rotatedBounds,
        origW,
        origH,
        oriented.rotationDeg,
      );

      const primary = renderStrip(
        sx,
        sy,
        sw,
        sh,
        rotatedBounds.sw,
        rotatedBounds.sh,
        oriented.rotationDeg,
        maxStripWidth,
        maxStripHeight,
        maxBytesPerStrip,
        0.82,
        i + 1,
        true,
      );
      const compact = renderStrip(
        sx,
        sy,
        sw,
        sh,
        rotatedBounds.sw,
        rotatedBounds.sh,
        oriented.rotationDeg,
        compactMaxStripWidth,
        compactMaxStripHeight,
        compactMaxBytesPerStrip,
        0.74,
        i + 1,
        false,
      );
      if (!primary || !compact) return null;
      primaryStrips.push(primary);
      compactStrips.push(compact);
    }

    return {
      primaryStrips,
      compactStrips,
      detectedStripCount: primaryStrips.length,
      paperRatio,
    };
  } catch {
    return null;
  } finally {
    detectCanvas.width = 0;
    detectCanvas.height = 0;
    if (loaded) {
      loaded.cleanup();
      loaded = null;
    }
  }
}

