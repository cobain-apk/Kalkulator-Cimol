/**
 * Modul Pendukung OCR Offline: Single-Frame OCR Guard
 * Mencegah foto tunggal (terutama foto layar tablet / modal POS / screenshot)
 * rusak akibat binarisasi adaptif termal yang mengubah moiré layar menjadi noise.
 *
 * Strategi:
 * 1. Untuk foto 1 komponen (`components.length === 1`), uji pembacaan langsung
 *    pada citra grayscale bersih (tanpa threshold biner / piecewise shear / upscale 2x).
 * 2. Jika hasil bersih sudah terbaca tajam atau ringkasan sudah seimbang secara aritmetika,
 *    langsung gunakan hasil tersebut (lebih cepat & bebas noise moiré).
 * 3. Jika belum cukup tajam (mis. struk termal gelap/miring), lanjutkan ke pipeline biner,
 *    lalu pilih kandidat dengan skor keterbacaan tertinggi.
 */

import {evaluateOfflineOcrTextQuality} from './ocrQualityEvaluator';
import {isSummaryOcrBalancedText} from './summaryBalanceGuard';
import {detectTabletSettlementModal} from './tabletScreenDetector';
import {fixTabletAndModifierTypos} from './thermalTypoDictionary';

export interface SingleFrameScore {
  totalScore: number;
  qualityScore: number;
  alnumRatio: number;
  isReadable: boolean;
  isBalancedSummary: boolean;
  isTabletModal: boolean;
  noiseLineCount: number;
  amountCount: number;
}

export interface CleanSingleFrameBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface CleanSingleFrameGrayResult {
  w: number;
  h: number;
  data: Uint8Array;
  cropped: boolean;
  invertedDarkMode: boolean;
  contrastStretched: boolean;
}

const SHORT_GARBAGE_TOKEN_RE = /^(?:[a-zA-Z]{1,2}|[=—~_|<>'"`.,:;!]+)$/;

/**
 * Mengukur jumlah baris yang didominasi fragmen acak pendek / artefak moiré
 * seperti `i B oo Co So oo N` atau `= ey (- ttl Ne cope`.
 */
export function countMoireNoiseLines(text: string): number {
  if (!text) return 0;
  let noisy = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/\d{1,3}(?:[.,]\d{3})+/.test(trimmed)) continue;
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    if (tokens.length < 4) continue;
    const shortCount = tokens.filter((t) => SHORT_GARBAGE_TOKEN_RE.test(t)).length;
    if (shortCount / tokens.length >= 0.65) {
      noisy++;
    }
  }
  return noisy;
}

/**
 * Menilai apakah 2+ komponen hasil segmentasi sebenarnya adalah SATU layar tablet/modal POS
 * yang terbelah oleh header gelap, garis pembatas horizontal, atau scrollbar (bukan 2-4 struk
 * kertas termal sempit yang diletakkan berdampingan kiri->kanan).
 */
export function shouldMergeSingleScreenComponents(
  boxes: readonly CleanSingleFrameBox[],
  fullW: number,
  fullH: number,
): boolean {
  if (boxes.length < 2 || fullW <= 0 || fullH <= 0) return false;

  let minX = fullW;
  let maxX = 0;
  let minY = fullH;
  let maxY = 0;
  let widthSum = 0;
  for (const b of boxes) {
    const bx0 = Math.max(0, Math.min(fullW - 1, b.x0));
    const bx1 = Math.max(bx0, Math.min(fullW - 1, b.x1));
    const by0 = Math.max(0, Math.min(fullH - 1, b.y0));
    const by1 = Math.max(by0, Math.min(fullH - 1, b.y1));
    if (bx0 < minX) minX = bx0;
    if (bx1 > maxX) maxX = bx1;
    if (by0 < minY) minY = by0;
    if (by1 > maxY) maxY = by1;
    widthSum += bx1 - bx0 + 1;
  }

  const unionW = Math.max(1, maxX - minX + 1);
  const unionH = Math.max(1, maxY - minY + 1);
  const unionAspect = unionH / unionW;
  const avgWidthFrac = widthSum / boxes.length / fullW;

  // Rata-rata lebar komponen >= 52% frame mustahil merupakan deretan struk termal sejajar
  if (avgWidthFrac >= 0.52 && unionAspect < 2.0) {
    return true;
  }

  // Dua kotak bertumpuk vertikal (tumpang-tindih X tinggi) = 1 modal/layar terpotong garis horizontal
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    const aw = Math.max(1, a.x1 - a.x0 + 1);
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      const bw = Math.max(1, b.x1 - b.x0 + 1);
      const overlapX = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + 1;
      const minW = Math.min(aw, bw);
      if (overlapX >= minW * 0.55) {
        return true;
      }
    }
  }

  // Foto landscape berisi pita-pita lebar (bukan strip struk berdiri)
  if (
    fullW > fullH * 1.05 &&
    unionW >= fullW * 0.55 &&
    boxes.every((b) => b.y1 - b.y0 + 1 < (b.x1 - b.x0 + 1) * 0.95)
  ) {
    return true;
  }

  return false;
}

/**
 * Menyiapkan citra grayscale bersih khusus foto layar tunggal (tablet POS, modal Pratinjau Settlement,
 * screenshot dark-mode, atau struk tunggal bersih):
 * 1. Crop ketat ke area modal/layar bila latar gelap/meja mengelilinginya.
 * 2. Balik warna otomatis bila terdeteksi screenshot Dark Mode (teks putih di latar gelap).
 * 3. Rentangkan kontras lembut berbasis persentil p2..p98 hanya bila gambar redup/pudar.
 */
/**
 * Menambahkan bingkai putih tipis di sekeliling citra grayscale agar karakter tepi
 * (mis. digit awal `1`, `2`, `6`, atau huruf `M` pada `MIX`) tidak terpotong oleh LSTM Tesseract.
 */
export function padGrayWithWhiteBorder(
  w: number,
  h: number,
  src: Uint8Array,
  padPx: number,
): {w: number; h: number; data: Uint8Array} {
  const pad = Math.max(0, Math.round(padPx));
  if (pad === 0 || w <= 0 || h <= 0) {
    return {w, h, data: src};
  }
  const nw = w + pad * 2;
  const nh = h + pad * 2;
  const out = new Uint8Array(nw * nh);
  out.fill(255);
  for (let y = 0; y < h; y++) {
    const srcOff = y * w;
    const dstOff = (y + pad) * nw + pad;
    out.set(src.subarray(srcOff, srcOff + w), dstOff);
  }
  return {w: nw, h: nh, data: out};
}

/**
 * Memutihkan bezel/bayangan gelap yang masih menempel di tepi luar modal tablet putih
 * (mis. frame hitam layar yang memicu artefak `E`, `FE`, `EE`, `3`, `4`, atau `1` -> `14`).
 * Hanya menghapus run piksel gelap yang terhubung langsung ke batas tepi gambar, sehingga
 * teks menu/angka di dalam modal tetap 100% utuh.
 */
export function whitenDarkOuterBezelEdges(
  w: number,
  h: number,
  data: Uint8Array,
  darkCutoff = 128,
): number {
  if (w < 24 || h < 24) return 0;
  const maxDepthX = Math.min(40, Math.round(w * 0.045));
  const maxDepthY = Math.min(28, Math.round(h * 0.035));
  let cleaned = 0;

  // Hitung rata-rata area dalam: hanya bersihkan bezel jika interior terang (layar/kertas putih)
  let innerSum = 0;
  let innerCnt = 0;
  const ix0 = Math.floor(w * 0.15);
  const ix1 = Math.ceil(w * 0.85);
  const iy0 = Math.floor(h * 0.15);
  const iy1 = Math.ceil(h * 0.85);
  for (let y = iy0; y < iy1; y += 2) {
    const rowOff = y * w;
    for (let x = ix0; x < ix1; x += 2) {
      innerSum += data[rowOff + x];
      innerCnt++;
    }
  }
  if (innerCnt === 0 || innerSum / innerCnt < 145) return 0;

  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    if (data[rowOff] < darkCutoff) {
      for (let x = 0; x < maxDepthX; x++) {
        if (data[rowOff + x] >= darkCutoff) break;
        data[rowOff + x] = 255;
        cleaned++;
      }
    }
    if (data[rowOff + w - 1] < darkCutoff) {
      for (let x = w - 1; x >= w - maxDepthX; x--) {
        if (data[rowOff + x] >= darkCutoff) break;
        data[rowOff + x] = 255;
        cleaned++;
      }
    }
  }

  for (let x = 0; x < w; x++) {
    if (data[x] < darkCutoff) {
      for (let y = 0; y < maxDepthY; y++) {
        const idx = y * w + x;
        if (data[idx] >= darkCutoff) break;
        data[idx] = 255;
        cleaned++;
      }
    }
    if (data[(h - 1) * w + x] < darkCutoff) {
      for (let y = h - 1; y >= h - maxDepthY; y--) {
        const idx = y * w + x;
        if (data[idx] >= darkCutoff) break;
        data[idx] = 255;
        cleaned++;
      }
    }
  }

  return cleaned;
}

/**
 * Menghitung skala optimal untuk pass grayscale bersih foto tunggal:
 * - Gambar sangat besar (>1680px sisi panjang; >1500px di HP RAM kecil) diperkecil lembut
 *   agar WASM jauh lebih cepat dan tinggi huruf (x-height) ideal bagi LSTM.
 * - Gambar terlalu kecil (<820px lebar & <1200px tinggi) diperbesar ringan agar digit tetap tajam.
 */
export function computeCleanSingleFrameScale(
  w: number,
  h: number,
  isLowRam = false,
): number {
  const longSide = Math.max(1, w, h);
  const maxLongSide = isLowRam ? 1500 : 1680;
  if (longSide > maxLongSide) {
    return Math.max(0.55, Number((maxLongSide / longSide).toFixed(3)));
  }
  if (w < 820 && h < 1200) {
    const desired = w < 540 ? 1.75 : 1.5;
    const maxScale = maxLongSide / longSide;
    return Math.max(1.0, Number(Math.min(desired, maxScale).toFixed(3)));
  }
  return 1.0;
}

export function prepareCleanSingleFrameGray(
  gray: Uint8Array,
  fullW: number,
  fullH: number,
  box?: CleanSingleFrameBox,
  options?: {
    darkThreshold?: number;
    minCropAreaRatio?: number;
    whiteBorderPad?: number;
  },
): CleanSingleFrameGrayResult {
  const safeW = Math.max(1, Math.floor(fullW));
  const safeH = Math.max(1, Math.floor(fullH));
  const totalFull = safeW * safeH;
  const darkThreshold = options?.darkThreshold ?? 108;
  const minCropAreaRatio = options?.minCropAreaRatio ?? 0.2;

  let sx0 = 0;
  let sy0 = 0;
  let sx1 = safeW - 1;
  let sy1 = safeH - 1;
  let cropped = false;

  if (box && totalFull > 0) {
    const bx0 = Math.max(0, Math.min(safeW - 1, Math.floor(box.x0)));
    const by0 = Math.max(0, Math.min(safeH - 1, Math.floor(box.y0)));
    const bx1 = Math.max(bx0, Math.min(safeW - 1, Math.ceil(box.x1)));
    const by1 = Math.max(by0, Math.min(safeH - 1, Math.ceil(box.y1)));
    const bw = bx1 - bx0 + 1;
    const bh = by1 - by0 + 1;
    const areaRatio = (bw * bh) / totalFull;
    const isMeaningfullySmaller = bw < safeW * 0.96 || bh < safeH * 0.96;

    if (areaRatio >= minCropAreaRatio && isMeaningfullySmaller) {
      const pad = Math.max(8, Math.round(Math.min(bw, bh) * 0.02));
      sx0 = Math.max(0, bx0 - pad);
      sy0 = Math.max(0, by0 - pad);
      sx1 = Math.min(safeW - 1, bx1 + pad);
      sy1 = Math.min(safeH - 1, by1 + pad);
      cropped = true;
    }
  }

  const w = sx1 - sx0 + 1;
  const h = sy1 - sy0 + 1;
  const total = w * h;
  const data = new Uint8Array(total);

  const hist = new Uint32Array(256);
  let sum = 0;
  let brightCount = 0;
  for (let y = 0; y < h; y++) {
    const srcOff = (sy0 + y) * safeW + sx0;
    const dstOff = y * w;
    for (let x = 0; x < w; x++) {
      const v = gray[srcOff + x];
      data[dstOff + x] = v;
      hist[v]++;
      sum += v;
      if (v > 165) brightCount++;
    }
  }

  const mean = total > 0 ? sum / total : 255;
  const brightFraction = total > 0 ? brightCount / total : 1;
  let invertedDarkMode = false;
  if (mean < darkThreshold && brightFraction < 0.25) {
    invertedDarkMode = true;
    hist.fill(0);
    for (let p = 0; p < total; p++) {
      const inv = 255 - data[p];
      data[p] = inv;
      hist[inv]++;
    }
  }

  // Hitung persentil p2 dan p98 untuk peregangan kontras lembut tanpa memicu noise biner
  let p2 = 0;
  let p98 = 255;
  if (total > 0) {
    const p2Target = total * 0.02;
    const p98Target = total * 0.98;
    let acc = 0;
    let gotP2 = false;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (!gotP2 && acc >= p2Target) {
        p2 = v;
        gotP2 = true;
      }
      if (acc >= p98Target) {
        p98 = v;
        break;
      }
    }
  }

  const span = p98 - p2;
  let contrastStretched = false;
  if (span >= 24 && (span < 175 || p98 < 230 || p2 > 32)) {
    const lo = Math.max(0, p2 - 4);
    const hi = Math.min(255, p98 + 4);
    const effSpan = Math.max(1, hi - lo);
    const lut = new Uint8Array(256);
    for (let v = 0; v < 256; v++) {
      if (v <= lo) lut[v] = 0;
      else if (v >= hi) lut[v] = 255;
      else lut[v] = Math.round(((v - lo) * 255) / effSpan);
    }
    for (let p = 0; p < total; p++) {
      data[p] = lut[data[p]];
    }
    contrastStretched = true;
  }

  const whiteBorderPad = Math.max(0, Math.round(options?.whiteBorderPad ?? 0));
  if (whiteBorderPad > 0) {
    const padded = padGrayWithWhiteBorder(w, h, data, whiteBorderPad);
    return {
      w: padded.w,
      h: padded.h,
      data: padded.data,
      cropped,
      invertedDarkMode,
      contrastStretched,
    };
  }

  return {w, h, data, cropped, invertedDarkMode, contrastStretched};
}

/**
 * Menilai kualitas kandidat teks OCR untuk foto tunggal agar hasil layar bersih
 * selalu mengalahkan hasil biner penuh noise moiré.
 */
export function scoreSingleFrameOcrCandidate(rawText: string, conf: number): SingleFrameScore {
  const cleaned = fixTabletAndModifierTypos(rawText ?? '');
  const quality = evaluateOfflineOcrTextQuality(cleaned);
  const isBalancedSummary = isSummaryOcrBalancedText(cleaned);
  const isTabletModal = detectTabletSettlementModal(rawText ?? '').isTabletModal;
  const amountCount = (cleaned.match(/\b\d{1,3}(?:[.,]\d{3})+\b/g) ?? []).length;
  const noiseLineCount = countMoireNoiseLines(rawText ?? '');

  let verifiedTripleCount = 0;
  const tripleRe = /\b(\d{1,3}(?:[.,]\d{3})+)\s+(\d{1,3})\s+(\d{1,3}(?:[.,]\d{3})+)\b/g;
  let tm: RegExpExecArray | null;
  while ((tm = tripleRe.exec(cleaned)) !== null) {
    const up = parseInt(tm[1].replace(/[.,]/g, ''), 10) || 0;
    const qty = parseInt(tm[2], 10) || 0;
    const tot = parseInt(tm[3].replace(/[.,]/g, ''), 10) || 0;
    if (up >= 1000 && qty >= 1 && qty <= 100 && up * qty === tot) {
      verifiedTripleCount++;
    }
  }

  let totalScore =
    quality.score +
    conf * 0.45 +
    Math.min(20, amountCount * 3) +
    Math.min(64, verifiedTripleCount * 8);
  if (isBalancedSummary) totalScore += 45;
  if (isTabletModal) totalScore += 15;
  totalScore -= noiseLineCount * 12;

  return {
    totalScore: Number(totalScore.toFixed(2)),
    qualityScore: quality.score,
    alnumRatio: quality.alnumRatio,
    isReadable: quality.isReadable,
    isBalancedSummary,
    isTabletModal,
    noiseLineCount,
    amountCount,
  };
}

function hasIncompleteMenuOrMalformedTotal(rawText: string): boolean {
  const lines = (rawText ?? '').split(/\r?\n/);
  for (const rawLine of lines) {
    const ln = rawLine.trim();
    if (!ln) continue;
    // Garbled category Total amount (e.g. "Total 8 1677", "Total 8 161.0%", "Total 8 161.00")
    if (/^(?:[^A-Za-z0-9]{0,3}[A-Za-z]{1,2}\s+)?tot[aeo]?l\s+\d{1,3}\s+(?:\d{3,4}(?:[.,]\d{0,2})?%?|[^\s]{1,10}%)/i.test(ln)) {
      if (!/^tot[aeo]?l\s+\d{1,3}\s+\d{1,3}(?:[.,]\d{3})+$/i.test(ln.replace(/[^A-Za-z0-9.,\s]/g, ' ').replace(/\s+/g, ' ').trim())) {
        return true;
      }
    }
    // Menu item line with unit price missing valid qty or missing valid rupiah subtotal
    if (
      /\b(?:CIMOL|MIX|NGEJU|DOUBLE|KUAH|FROZEN)\b/i.test(ln) &&
      /\b\d{1,3}(?:[.,]\d{3})\b/.test(ln) &&
      !/\bcategory\s*:/i.test(ln)
    ) {
      const mTriple = /\b(\d{1,3}(?:[.,]\d{3})+)\s+(\d{1,3})\s+(\d{1,3}(?:[.,]\d{3})+)\b/.exec(ln);
      if (!mTriple) {
        const mDivisible = /\b(\d{1,3}(?:[.,]\d{3})+)\s+[^\d\s.,]{1,2}\s+(\d{1,3}(?:[.,]\d{3})+)\b/.exec(ln);
        if (mDivisible) {
          const up = parseInt(mDivisible[1].replace(/[.,]/g, ''), 10) || 0;
          const tot = parseInt(mDivisible[2].replace(/[.,]/g, ''), 10) || 0;
          if (up >= 1000 && tot >= up && tot % up === 0 && Math.round(tot / up) <= 50) {
            continue;
          }
        }
        return true;
      }
      const up = parseInt(mTriple[1].replace(/[.,]/g, ''), 10) || 0;
      const qty = parseInt(mTriple[2], 10) || 0;
      const tot = parseInt(mTriple[3].replace(/[.,]/g, ''), 10) || 0;
      if (up >= 1000 && qty >= 1 && up * qty !== tot) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Menentukan apakah pass grayscale bersih untuk foto tunggal sudah cukup akurat
 * untuk melewati fallback binarisasi termal yang lambat & rentan merusak layar LCD.
 */
export function shouldSkipBinarizationFallback(rawText: string, conf: number): boolean {
  const s = scoreSingleFrameOcrCandidate(rawText, conf);
  if (s.isBalancedSummary && s.noiseLineCount <= 2) {
    return true;
  }
  const hasSummarySection =
    /\b(?:summary\s*sales|item\s*sales|gross\s*sales|discount\s*(?:bill|bi|br)|method\s*of\s*payment|total\s*omset|omset|total\s*settlement)\b/i.test(
      rawText ?? '',
    ) && s.amountCount >= 2;
  const hasSuspectSummaryTrailingDigit =
    hasSummarySection &&
    /\b(?:cash|qr\s*bca|tiktok\s*go|take\s*away|item\s*sales|gross\s*sales|discount\s*bill|omset|total(?:\s*(?:omset|settlement\s*cash))?|jumlah\s*uang)\b[^\n]{0,40}\d{1,3}\s*[.,]\s*\d{2}[1-9]\b/i.test(
      rawText ?? '',
    );
  if ((hasSummarySection && !s.isBalancedSummary) || hasSuspectSummaryTrailingDigit) {
    return false;
  }
  if (hasIncompleteMenuOrMalformedTotal(rawText ?? '')) {
    return false;
  }
  if (
    s.isTabletModal &&
    s.isReadable &&
    s.qualityScore >= 62 &&
    s.alnumRatio >= 0.62 &&
    conf >= 40 &&
    s.noiseLineCount <= 2
  ) {
    return true;
  }
  // Teks POS Indonesia yang terbaca rapi (banyak nominal rupiah & hampir nol noise) sering
  // diberi skor confidence sedikit lebih rendah oleh eng.traineddata (~42-50).
  if (
    s.isReadable &&
    s.amountCount >= 4 &&
    s.alnumRatio >= 0.68 &&
    conf >= 42 &&
    s.noiseLineCount <= 1
  ) {
    return true;
  }
  if (
    s.isReadable &&
    s.amountCount >= 4 &&
    s.alnumRatio >= 0.62 &&
    conf >= 52 &&
    s.noiseLineCount <= 2
  ) {
    return true;
  }
  return (
    s.isReadable &&
    s.qualityScore >= 75 &&
    s.alnumRatio >= 0.72 &&
    conf >= 52 &&
    s.noiseLineCount <= 1
  );
}

/**
 * Memilih true jika kandidat A lebih baik daripada kandidat B.
 */
export function shouldPreferSingleFrameCandidate(
  candidateText: string,
  candidateConf: number,
  currentText: string,
  currentConf: number,
): boolean {
  if (!candidateText.trim()) return false;
  if (!currentText.trim()) return true;
  const a = scoreSingleFrameOcrCandidate(candidateText, candidateConf);
  const b = scoreSingleFrameOcrCandidate(currentText, currentConf);
  if (a.isBalancedSummary !== b.isBalancedSummary) {
    return a.isBalancedSummary;
  }
  if (a.isReadable !== b.isReadable) {
    return a.isReadable;
  }
  // Jangan biarkan pass PSM.AUTO/PSM.SINGLE_COLUMN yang kehilangan seluruh kolom angka
  // menggantikan hasil yang sudah membaca banyak nominal rupiah.
  if (b.amountCount >= 4 && a.amountCount === 0) {
    return false;
  }
  if (a.amountCount >= 4 && b.amountCount === 0) {
    return true;
  }
  return a.totalScore > b.totalScore;
}
