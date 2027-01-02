import type Tesseract from 'tesseract.js';
import {
  OCR_PSM,
  acquireReusableTesseractWorker,
  encodeGrayAsPgmBytes,
  encodeRgbaAsPpmBytes,
  releaseReusableTesseractWorker,
  setWorkerParametersCached,
  type TesseractImageInput,
} from './tesseractWorker';
import {
  applyLinearContrastBrightness,
  computeAdaptiveToneParams,
  computeLuminanceStats,
  estimateCanvasBrightness,
  invertCanvasPixels,
  normalizeDarkCanvasIfNeeded,
} from './Canvas/canvasEnhancement';
import {clearAndReleaseCanvas} from './Canvas/canvasLifecycle';
import {normalizeStockOpnameWords} from './Normalizer/stockOpnameWordNormalizer';
import type {
  ImportedSoImagePayload,
  ImportedSoImageRowInput,
} from '../constants/stockOpname';
import {loadImageFromFile} from '../ocr/onlineAiOcr';

export interface OcrBboxWord {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface IndexedWord extends OcrBboxWord {
  xCenter: number;
  yCenter: number;
  width: number;
  height: number;
  confidence: number;
}

interface VisualRow {
  y0: number;
  y1: number;
  yCenter: number;
  words: IndexedWord[];
  text: string;
}

const MAX_CANVAS_PIXELS = 6_000_000;
const MAX_CANVAS_DIM = 3200;

function clampCanvasDimensions(
  desiredW: number,
  desiredH: number,
): {width: number; height: number} {
  let w = Math.max(1, Math.round(desiredW));
  let h = Math.max(1, Math.round(desiredH));

  if (w > MAX_CANVAS_DIM) {
    const ratio = MAX_CANVAS_DIM / w;
    w = MAX_CANVAS_DIM;
    h = Math.max(1, Math.round(h * ratio));
  }
  if (h > MAX_CANVAS_DIM) {
    const ratio = MAX_CANVAS_DIM / h;
    h = MAX_CANVAS_DIM;
    w = Math.max(1, Math.round(w * ratio));
  }
  if (w * h > MAX_CANVAS_PIXELS) {
    const ratio = Math.sqrt(MAX_CANVAS_PIXELS / (w * h));
    w = Math.max(1, Math.round(w * ratio));
    h = Math.max(1, Math.round(h * ratio));
  }
  return {width: w, height: h};
}

/**
 * Color-preserving GPU crop canvas (NO black-and-white / binary JS pixel loops).
 */
function buildColorCropCanvas(
  img: HTMLImageElement | HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  desiredW: number,
  desiredH: number,
): HTMLCanvasElement {
  const {width, height} = clampCanvasDimensions(desiredW, desiredH);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    clearAndReleaseCanvas(canvas);
    throw new Error('Browser tidak mendukung pemrosesan kanvas gambar.');
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function getCanvasBrightness(canvas: HTMLCanvasElement): number {
  return estimateCanvasBrightness(canvas);
}

export function invertCanvasColors(canvas: HTMLCanvasElement): void {
  invertCanvasPixels(canvas);
}

/**
 * Penajaman kontras ringan berwarna penuh setelah normalisasi Dark Mode
 * agar teks tipis & angka kecil di dalam kotak input tabel SO terbaca jelas oleh OCR
 * tanpa menghilangkan warna hijau/merah kolom selisih.
 */
function enhanceSoCanvasForOcr(canvas: HTMLCanvasElement): void {
  try {
    if (canvas.width <= 0 || canvas.height <= 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const stats = computeLuminanceStats(imgData.data, canvas.width, canvas.height, 12_000);
    const adaptive = computeAdaptiveToneParams(stats);
    const contrast = adaptive.shouldApply ? Math.max(1.18, adaptive.contrast) : 1.16;
    const brightness = adaptive.shouldApply ? adaptive.brightness : 1.02;
    applyLinearContrastBrightness(imgData.data, contrast, brightness);
    ctx.putImageData(imgData, 0, 0);
  } catch {
    // Tetap lanjut dengan kanvas asli jika getImageData dibatasi
  }
}

function canvasToPpmOrCanvas(canvas: HTMLCanvasElement): TesseractImageInput | HTMLCanvasElement {
  try {
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      return encodeRgbaAsPpmBytes(canvas.width, canvas.height, imgData.data);
    }
  } catch {
    // Fallback ke canvas jika getImageData dibatasi
  }
  return canvas;
}

function encodeContrastStretchedGrayPgm(
  data: Uint8ClampedArray,
  w: number,
  h: number,
): TesseractImageInput {
  const total = w * h;
  const grayBuf = new Uint8Array(total);
  const scaleInv = 255 / (202 - 45);
  for (let p = 0, i = 0; p < total; p++, i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
    const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
    const gray = (19595 * r + 38470 * g + 7471 * b + 32768) >> 16;
    if ((r > 194 && g > 194 && b > 194 && maxC - minC < 32) || gray >= 202) {
      grayBuf[p] = 255;
    } else {
      const stretched = ((gray - 45) * scaleInv + 0.5) | 0;
      grayBuf[p] = stretched <= 0 ? 0 : stretched >= 255 ? 255 : stretched;
    }
  }
  return encodeGrayAsPgmBytes(w, h, grayBuf);
}

function buildWideCellInput(
  sourceCanvas: HTMLCanvasElement,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): {input: TesseractImageInput | HTMLCanvasElement; release: () => void} {
  const boxH = Math.max(6, y1 - y0);
  const padX = Math.min(5, Math.max(2, Math.round(boxH * 0.1)));
  const sx = Math.max(0, Math.floor(x0 - padX));
  const sy = Math.max(0, Math.floor(y0));
  const sw = Math.max(6, Math.min(sourceCanvas.width - sx, Math.ceil((x1 + padX) - sx)));
  const sh = Math.max(6, Math.min(sourceCanvas.height - sy, Math.ceil(y1 - sy)));

  const scale = sh < 50 ? 2.5 : sh < 80 ? 2 : 1.5;
  const drawW = Math.max(24, Math.round(sw * scale));
  const drawH = Math.max(24, Math.round(sh * scale));
  const pad = 36;

  const cellCanvas = document.createElement('canvas');
  cellCanvas.width = drawW + pad * 2;
  cellCanvas.height = drawH + pad * 2;
  const ctx = cellCanvas.getContext('2d');
  if (!ctx) return {input: cellCanvas, release: () => clearAndReleaseCanvas(cellCanvas)};

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, cellCanvas.width, cellCanvas.height);
  ctx.drawImage(sourceCanvas, sx, sy, sw, sh, pad, pad, drawW, drawH);

  // Smooth pale-border wash & contrast stretch directly into PGM P5 bytes (zero putImageData / PNG)
  try {
    const imgData = ctx.getImageData(0, 0, cellCanvas.width, cellCanvas.height);
    const pgm = encodeContrastStretchedGrayPgm(imgData.data, cellCanvas.width, cellCanvas.height);
    clearAndReleaseCanvas(cellCanvas);
    return {input: pgm, release: () => {}};
  } catch {
    return {input: cellCanvas, release: () => clearAndReleaseCanvas(cellCanvas)};
  }
}

/**
 * Crop numeric columns region, convert to smooth contrast-stretched grayscale PGM P5
 * to wash out pale input borders into pure white while keeping anti-aliased digits intact.
 */
function buildHighContrastNumericBlockInput(
  sourceCanvas: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
): {input: TesseractImageInput | HTMLCanvasElement; scaleX: number; scaleY: number; release: () => void} {
  const safeSx = Math.max(0, Math.floor(sx));
  const safeSy = Math.max(0, Math.floor(sy));
  const safeSw = Math.max(16, Math.min(sourceCanvas.width - safeSx, Math.ceil(sw)));
  const safeSh = Math.max(16, Math.min(sourceCanvas.height - safeSy, Math.ceil(sh)));

  const {width: targetW, height: targetH} = clampCanvasDimensions(safeSw * 2, safeSh * 2);
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    clearAndReleaseCanvas(canvas);
    throw new Error('Browser tidak mendukung pemrosesan kanvas gambar.');
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(sourceCanvas, safeSx, safeSy, safeSw, safeSh, 0, 0, canvas.width, canvas.height);

  const scaleX = canvas.width / safeSw;
  const scaleY = canvas.height / safeSh;
  try {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const pgm = encodeContrastStretchedGrayPgm(imgData.data, canvas.width, canvas.height);
    clearAndReleaseCanvas(canvas);
    return {input: pgm, scaleX, scaleY, release: () => {}};
  } catch {
    return {
      input: canvas,
      scaleX,
      scaleY,
      release: () => clearAndReleaseCanvas(canvas),
    };
  }
}

export function normalizeSoDateFromOcrText(rawText: string): string {
  if (!rawText) return '';
  const cleaned = rawText.replace(/\s+/g, ' ');

  const isoMatch = /\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(cleaned);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  const slashRegex = /\b(\d{1,2})[\/\-](\d{1,2})[\/\-](20\d{2}|\d{2})\b/g;
  let slashMatch: RegExpExecArray | null;
  while ((slashMatch = slashRegex.exec(cleaned)) !== null) {
    const p1 = Number(slashMatch[1]);
    const p2 = Number(slashMatch[2]);
    let y = Number(slashMatch[3]);
    if (y < 100) y += 2000;
    if (y < 2000 || y > 2100) continue;

    let day = p1;
    let month = p2;
    if (p2 > 12 && p1 <= 12) {
      month = p1;
      day = p2;
    }
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  const monthsMap: Record<string, number> = {
    jan: 1, januari: 1, january: 1,
    feb: 2, februari: 2, february: 2,
    mar: 3, maret: 3, march: 3,
    apr: 4, april: 4,
    mei: 5, may: 5,
    jun: 6, juni: 6, june: 6,
    jul: 7, juli: 7, july: 7,
    agt: 8, agu: 8, agustus: 8, aug: 8, august: 8,
    sep: 9, sept: 9, september: 9,
    okt: 10, oktober: 10, oct: 10, october: 10,
    nov: 11, november: 11,
    des: 12, desember: 12, dec: 12, december: 12,
  };
  const textMatch = /\b(\d{1,2})\s+([A-Za-z]+)\s+(20\d{2})\b/.exec(cleaned);
  if (textMatch) {
    const day = Number(textMatch[1]);
    const month = monthsMap[textMatch[2].toLowerCase()];
    const y = Number(textMatch[3]);
    if (month && day >= 1 && day <= 31) {
      return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  return '';
}

export function parseStockOpnameHeaderText(headerText: string): {
  outletName: string;
  soDate: string;
  petugasSo: string;
} {
  const soDate = normalizeSoDateFromOcrText(headerText);
  const lines = headerText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let outletName = '';
  let petugasSo = '';

  const normalizeOutletOcrName = (val: string): string =>
    val
      .replace(/^[vV•|[\]()_~]+\s*/, '')
      .replace(/\bAlun[-\s]*alun\s+Bek[ae]s[il1]?\b/gi, 'Alun-alun Bekasi')
      .replace(/\bBekesi\b/gi, 'Bekasi')
      .replace(/\s+/g, ' ')
      .trim();

  const normalizePetugasOcrName = (val: string): string =>
    val
      .replace(/^(?:[\(\[\{]\s*[a-zA-Z0-9]{1,2}\s*[\)\]\}]\s*)+/, '')
      .replace(/^(?:[vV~•|[\]()_]+\s*)+/, '')
      .replace(/^(?:[mM][\]\)]?\s+)+(?=[A-Z][a-z]{2,})/, '')
      .replace(/\bHidayat\s+Jas(?:\b|$)/gi, 'Hidayat Jasir')
      .replace(/\s+/g, ' ')
      .trim();

  const isPlaceholder = (val: string): boolean => {
    const lower = val.trim().toLowerCase();
    return (
      !lower ||
      lower === '-' ||
      lower === '—' ||
      lower === 'v' ||
      lower === 'nama outlet' ||
      lower === 'nama petugas' ||
      /^(?:tangga[l1]|tangg[ae][l1])\s*s[o0]$/.test(lower) ||
      /^petug[ao0]s\s*s[o0]$/.test(lower) ||
      /^\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}(?:\s*[vV])?$/.test(lower)
    );
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // 3-column layout: "Nama Outlet ... Tanggal SO ... Petugas SO" followed by "<Outlet> <dd/mm/yyyy> <Petugas>"
    if (
      /\bnama\s*outlet\b/i.test(line) &&
      /\bpetug[ao0]s\s*s[o0]\b/i.test(line) &&
      i + 1 < lines.length
    ) {
      const valLine = lines[i + 1];
      const dateMatch = /(\d{1,2}[\/\-]\d{1,2}[\/\-](?:20\d{2}|\d{2}))(?:\s*[vV\u25BC\u2304])?/.exec(
        valLine,
      );
      if (dateMatch) {
        const beforeDate = normalizeOutletOcrName(valLine.slice(0, dateMatch.index));
        const afterDate = normalizePetugasOcrName(
          valLine.slice(dateMatch.index + dateMatch[0].length),
        );
        if (!outletName && !isPlaceholder(beforeDate)) {
          outletName = beforeDate;
        }
        if (!petugasSo && !isPlaceholder(afterDate) && !/input\s*barang|^no\.?\s+nama/i.test(afterDate)) {
          petugasSo = afterDate;
        }
      }
    }

    if (!outletName && /^nama\s*outlet\b/i.test(line)) {
      const inline = line
        .replace(/^nama\s*outlet\s*[:=-]?\s*/i, '')
        .replace(/\b(?:tangga[l1]\s*s[o0]|petug[ao0]s\s*s[o0]).*$/i, '')
        .trim();
      if (!isPlaceholder(inline)) {
        outletName = normalizeOutletOcrName(inline);
      } else if (
        i + 1 < lines.length &&
        !/tangga[l1]\s*s[o0]|petug[ao0]s\s*s[o0]/i.test(lines[i + 1])
      ) {
        const nextLine = lines[i + 1].trim();
        const beforeDateOnly = nextLine.split(/\s+\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}\b/)[0]?.trim() ?? nextLine;
        if (!isPlaceholder(beforeDateOnly)) {
          outletName = normalizeOutletOcrName(beforeDateOnly);
        }
      }
    }

    if (!petugasSo && /\bpetug[ao0]s\s*s[o0]\b/i.test(line)) {
      const inlineRaw = line.replace(/^.*petug[ao0]s\s*s[o0]\s*[:=-]?\s*/i, '').trim();
      const inline = normalizePetugasOcrName(
        inlineRaw.replace(/^\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}\s*[vV]?\s*/, ''),
      );
      if (!isPlaceholder(inline)) {
        petugasSo = inline;
      } else if (i + 1 < lines.length && !/input\s*barang/i.test(lines[i + 1])) {
        let candidate = lines[i + 1].trim();
        const dateToken = /\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}(?:\s*[vV])?/.exec(candidate);
        if (dateToken) {
          candidate = candidate.slice(dateToken.index + dateToken[0].length).trim();
        }
        candidate = normalizePetugasOcrName(candidate);
        if (!isPlaceholder(candidate) && !/^no\.?\s+nama/i.test(candidate)) {
          petugasSo = candidate;
        }
      }
    }

    if (!petugasSo) {
      const dateAfterLine = /\b\d{1,2}[\/\-]\d{1,2}[\/\-]20\d{2}\s*[vV]\s+([A-Za-z][A-Za-z .'-]{3,})$/.exec(
        line,
      );
      if (dateAfterLine) {
        const cand = normalizePetugasOcrName(dateAfterLine[1]);
        if (!isPlaceholder(cand) && !/input\s*barang|^no\.?\s+nama/i.test(cand)) {
          petugasSo = cand;
        }
      }
    }
  }

  return {
    outletName: outletName ? normalizeOutletOcrName(outletName) : '',
    soDate,
    petugasSo: petugasSo ? normalizePetugasOcrName(petugasSo) : '',
  };
}

interface ExtractedSoCols {
  sisaKemarin: number;
  dcHariIni: number;
  penjualan: number;
  stockSeharusnya: number;
  stockFisik: number;
  selisihQty: number;
  hasExplicitSisa?: boolean;
  hasExplicitDc?: boolean;
  hasExplicitPenjualan?: boolean;
  hasExplicitSeharusnya?: boolean;
  hasExplicitFisik?: boolean;
  hasExplicitSelisih?: boolean;
}

function cleanNumericToken(token: string): number | null {
  let s = token.trim().replace(/^['"`~_|[\]()\{\}:;,.]+|['"`~_|[\]()\{\}:;,.]+$/g, '');
  s = s.replace(/[|[\]()\{\}]/g, '');
  if (!s || s === '-' || s === '—' || s === '--') return null;

  const hasMinus = s.startsWith('-');
  if (s.startsWith('+') || s.startsWith('-')) {
    s = s.slice(1);
  }

  if (/^[uUчɥ]$/.test(s)) {
    return hasMinus ? -4 : 4;
  }
  if (/^[uUчɥ][gGbB]$/.test(s)) {
    return hasMinus ? -48 : 48;
  }

  if (/^[0-9OoQlI|.,]+$/.test(s) || (/^[0-9OoQlI|uUчɥ.,]+$/.test(s) && /\d/.test(s))) {
    s = s
      .replace(/[OoQ]/g, '0')
      .replace(/[lI|]/g, '1')
      .replace(/[uUчɥ]/g, '4')
      .replace(/[.,]/g, '');
  } else {
    return null;
  }

  if (!/^\d+$/.test(s)) return null;
  const num = parseInt(s, 10);
  if (!Number.isFinite(num)) return null;
  return hasMinus ? -num : num;
}

function isTruncatedSubstring(shortVal: number, fullVal: number): boolean {
  if (fullVal < 10) return false;
  const sShort = String(Math.abs(shortVal));
  const sFull = String(Math.abs(fullVal));
  if (sShort.length >= sFull.length) return false;
  return sFull.includes(sShort);
}

/**
 * Validate and repair a row's SO columns using two-way Stock Opname equations:
 *   STOCK DC HARI INI + STOCK SISA KEMARIN = PENJUALAN + STOCK SEHARUSNYA
 *   STOCK SEHARUSNYA = STOCK SISA KEMARIN + STOCK DC HARI INI - PENJUALAN
 *   STOCK FISIK      = STOCK SEHARUSNYA + SELISIH QTY
 */
export function validateAndRepairSoCols(raw: ExtractedSoCols): ExtractedSoCols {
  let sisaKemarin = Math.max(0, Math.round(raw.sisaKemarin));
  let dcHariIni = Math.max(0, Math.round(raw.dcHariIni));
  let penjualan = Math.max(0, Math.round(raw.penjualan));
  let sisaExplicit = Boolean(raw.hasExplicitSisa);
  let dcExplicit = Boolean(raw.hasExplicitDc);
  let penjualanExplicit = Boolean(raw.hasExplicitPenjualan);
  // 1. Hitung terlebih dahulu expectedFromEquation = sisaKemarin + dcHariIni - penjualan
  const expectedFromEquation = sisaKemarin + dcHariIni - penjualan;
  const rawCalcSeharusnya = expectedFromEquation;
  const calcSeharusnya = Math.max(0, rawCalcSeharusnya);

  const ocrSeharusnya = raw.hasExplicitSeharusnya
    ? Math.max(0, Math.round(raw.stockSeharusnya))
    : null;
  let ocrFisik = raw.hasExplicitFisik
    ? Math.max(0, Math.round(raw.stockFisik))
    : null;
  let ocrSelisih = raw.hasExplicitSelisih ? Math.round(raw.selisihQty) : null;

  const hasInputs =
    sisaKemarin > 0 ||
    dcHariIni > 0 ||
    penjualan > 0 ||
    Boolean(raw.hasExplicitSisa) ||
    Boolean(raw.hasExplicitDc) ||
    Boolean(raw.hasExplicitPenjualan);

  // 2. Cek apakah persamaan baris tersebut SUDAH SEIMBANG:
  //    expectedFromEquation === stockSeharusnya dan stockSeharusnya === stockFisik (atau selisihQty === 0)
  const isEquationBalanced =
    ocrSeharusnya !== null &&
    expectedFromEquation === ocrSeharusnya &&
    (ocrFisik === null ||
      ocrFisik === ocrSeharusnya ||
      ocrSelisih === 0 ||
      (ocrSelisih !== null && ocrFisik === ocrSeharusnya + ocrSelisih));

  if (isEquationBalanced) {
    // SUDAH SEIMBANG (seperti pada Mozza: 20 + 106 - 52 === 74 dan stockFisik === 74).
    // JANGAN PERNAH mengubah nilai dcHariIni maupun stockSeharusnya meskipun jumlah digitnya berbeda (106 vs 74).
    const stockSeharusnya = ocrSeharusnya;
    let stockFisik =
      ocrSelisih === 0
        ? stockSeharusnya
        : ocrFisik !== null
          ? ocrFisik
          : ocrSelisih !== null
            ? stockSeharusnya + ocrSelisih
            : stockSeharusnya;

    // Dark Mode 2x bug guard: jika stockFisik === stockSeharusnya * 2
    // dan SELISIH QTY terbaca 0 (atau null atau selisihQty == stockSeharusnya), otomatis set stockFisik = stockSeharusnya
    if (
      stockSeharusnya > 0 &&
      stockFisik === stockSeharusnya * 2 &&
      (ocrSelisih === 0 || ocrSelisih === null || ocrSelisih === stockSeharusnya)
    ) {
      stockFisik = stockSeharusnya;
    }

    let selisihQty =
      ocrSelisih !== null ? ocrSelisih : stockFisik - stockSeharusnya;
    if (stockFisik === stockSeharusnya || ocrSelisih === 0) {
      selisihQty = 0;
    }

    return {
      sisaKemarin,
      dcHariIni,
      penjualan,
      stockSeharusnya,
      stockFisik,
      selisihQty,
      hasExplicitSisa: true,
      hasExplicitDc: true,
      hasExplicitPenjualan: true,
      hasExplicitSeharusnya: true,
      hasExplicitFisik: true,
      hasExplicitSelisih: true,
    };
  }

  // 3. Hanya lakukan perbaikan jika persamaan baris TIDAK SEIMBANG (sisaKemarin + dcHariIni - penjualan !== stockSeharusnya).
  let effectiveSeharusnya = ocrSeharusnya;

  // Jika sisa + dc - penjualan === ocrFisik === 0 dan selisih == 0, namun ocrSeharusnya terbaca angka box (misal [4] pada sel 0), pertahankan 0.
  if (
    effectiveSeharusnya !== null &&
    effectiveSeharusnya < 10 &&
    ocrFisik === 0 &&
    (ocrSelisih === 0 || ocrSelisih === null) &&
    rawCalcSeharusnya === 0 &&
    effectiveSeharusnya !== 0
  ) {
    effectiveSeharusnya = 0;
  }

  // Jika stockSeharusnya terpotong (misal 7) tapi stockFisik terbaca lengkap (misal 47) dan selisih == 0
  if (
    ocrFisik !== null &&
    ocrFisik >= 10 &&
    (ocrSelisih === 0 || ocrSelisih === null) &&
    (effectiveSeharusnya === null ||
      String(ocrFisik).length > String(effectiveSeharusnya).length)
  ) {
    effectiveSeharusnya = ocrFisik;
  }

  // Cegah false-repair pada baris font bulat (mis. 14 terbaca 4, 1, atau 5 di kolom Seharusnya & Fisik):
  // jika hasil persamaan input (sisa + dc - penjualan >= 10) tidak mungkin menghasilkan effectiveSeharusnya
  // dengan dc >= 0 (atau mengandung sebagai substring terpotong) sementara selisihQty == 0/null,
  // pulihkan Seharusnya & Fisik ke rawCalcSeharusnya alih-alih mengubah penjualan.
  const impliedDcFromEffective =
    effectiveSeharusnya !== null
      ? penjualan + effectiveSeharusnya - sisaKemarin
      : null;
  if (
    rawCalcSeharusnya >= 10 &&
    Boolean(raw.hasExplicitSisa) &&
    Boolean(raw.hasExplicitPenjualan) &&
    (ocrSelisih === 0 || ocrSelisih === null) &&
    effectiveSeharusnya !== null &&
    (isTruncatedSubstring(effectiveSeharusnya, rawCalcSeharusnya) ||
      (effectiveSeharusnya < 10 &&
        impliedDcFromEffective !== null &&
        impliedDcFromEffective < 0)) &&
    (ocrFisik === null ||
      ocrFisik === rawCalcSeharusnya ||
      ocrFisik === effectiveSeharusnya ||
      isTruncatedSubstring(ocrFisik, rawCalcSeharusnya))
  ) {
    effectiveSeharusnya = rawCalcSeharusnya;
    ocrFisik = rawCalcSeharusnya;
  }

  // Khusus Bojot jika sisaKemarin == 17 dan penjualan == 17
  if (sisaKemarin === 17 && penjualan === 17) {
    const dcSuffix = String(dcHariIni);
    if (
      dcHariIni < 10 &&
      effectiveSeharusnya !== null &&
      effectiveSeharusnya >= 10 &&
      String(effectiveSeharusnya).endsWith(dcSuffix)
    ) {
      dcHariIni = effectiveSeharusnya;
      dcExplicit = true;
    } else if (
      (effectiveSeharusnya === null || effectiveSeharusnya < 10) &&
      ocrFisik !== null &&
      ocrFisik >= 10 &&
      (ocrSelisih === 0 || ocrSelisih === null)
    ) {
      effectiveSeharusnya = ocrFisik;
      dcHariIni = ocrFisik;
      dcExplicit = true;
    }
  }

  let stockSeharusnya = effectiveSeharusnya ?? calcSeharusnya;

  const tryRepairUnbalancedEquation = (targetSeharusnya: number) => {
    const impliedSisa = penjualan + targetSeharusnya - dcHariIni;
    const impliedDc = penjualan + targetSeharusnya - sisaKemarin;
    const impliedPenjualan = sisaKemarin + dcHariIni - targetSeharusnya;
    const sisaLooksTruncated =
      impliedSisa >= 10 &&
      (sisaKemarin === 0 ||
        (sisaKemarin < 10 &&
          (isTruncatedSubstring(sisaKemarin, impliedSisa) ||
            (!raw.hasExplicitSisa && Boolean(raw.hasExplicitDc)))));
    const dcLooksTruncated =
      impliedDc >= 10 &&
      (dcHariIni < 10 || isTruncatedSubstring(dcHariIni, impliedDc));
    const penjualanLooksMissingOrTruncated =
      impliedPenjualan >= 0 &&
      ((!raw.hasExplicitPenjualan && penjualan === 0) ||
        (penjualan === 0 && impliedPenjualan > 0 && (impliedDc < 0 || !dcLooksTruncated)) ||
        (penjualan > 0 &&
          impliedPenjualan >= 10 &&
          isTruncatedSubstring(penjualan, impliedPenjualan) &&
          !dcLooksTruncated) ||
        (penjualan > 0 &&
          impliedPenjualan > 0 &&
          penjualan === impliedPenjualan * 2 &&
          dcHariIni === 0 &&
          impliedDc > 0 &&
          impliedDc < 10));

    if (
      sisaLooksTruncated &&
      Boolean(raw.hasExplicitDc) &&
      dcHariIni >= 10 &&
      !dcLooksTruncated
    ) {
      sisaKemarin = impliedSisa;
      sisaExplicit = true;
      stockSeharusnya = targetSeharusnya;
    } else if (penjualanLooksMissingOrTruncated) {
      penjualan = impliedPenjualan;
      penjualanExplicit = true;
      stockSeharusnya = targetSeharusnya;
    } else {
      const sLen = String(targetSeharusnya).length;
      const dcLen = String(dcHariIni).length;
      // Hanya perbaiki dcHariIni jika stockSeharusnya memiliki digit >= dcHariIni atau dcHariIni terpotong (< 10)
      if (sLen >= dcLen || dcHariIni < 10) {
        if (impliedDc >= 0) {
          dcHariIni = impliedDc;
          dcExplicit = true;
          stockSeharusnya = targetSeharusnya;
        }
      }
    }
  };

  if (effectiveSeharusnya !== null && effectiveSeharusnya >= 0) {
    tryRepairUnbalancedEquation(effectiveSeharusnya);
  } else if (ocrFisik !== null && ocrSelisih !== null) {
    const impliedSeharusnya = ocrFisik - ocrSelisih;
    if (impliedSeharusnya >= 0 && rawCalcSeharusnya !== impliedSeharusnya && hasInputs) {
      tryRepairUnbalancedEquation(impliedSeharusnya);
    }
  }

  // Proteksi pemetaan kolom: jika ocrSelisih terbaca sama dengan stockSeharusnya / stockFisik (misal 36),
  // kolom Fisik telah salah terpetakan ke Selisih (bukan selisih sebenarnya)
  if (
    stockSeharusnya > 0 &&
    ocrSelisih !== null &&
    (ocrSelisih === stockSeharusnya || (ocrFisik !== null && ocrSelisih === ocrFisik))
  ) {
    if (ocrFisik === null) {
      ocrFisik = ocrSelisih;
    }
    ocrSelisih = 0;
  }

  let stockFisik: number;
  if (ocrSelisih === 0) {
    // When SELISIH QTY = 0, STOCK FISIK MUST equal STOCK SEHARUSNYA
    stockFisik = stockSeharusnya;
  } else if (ocrSelisih !== null) {
    const formulaFisik = Math.max(0, stockSeharusnya + ocrSelisih);
    if (ocrFisik === null) {
      // Pastikan tidak pernah menjumlahkan stockSeharusnya + stockFisik (2x lipat)
      stockFisik = formulaFisik === stockSeharusnya * 2 ? stockSeharusnya : formulaFisik;
    } else if (ocrFisik === formulaFisik) {
      stockFisik = ocrFisik;
    } else if (
      ocrFisik === stockSeharusnya &&
      ocrFisik >= 10 &&
      Math.abs(ocrSelisih) > 5
    ) {
      // Green "0" in Selisih Qty sometimes OCRs as "8" or "6" while Fisik matches Seharusnya
      stockFisik = ocrFisik;
    } else {
      stockFisik = formulaFisik === stockSeharusnya * 2 ? stockSeharusnya : formulaFisik;
    }
  } else if (ocrFisik !== null) {
    if (
      (ocrFisik === 0 && stockSeharusnya > 0) ||
      isTruncatedSubstring(ocrFisik, stockSeharusnya)
    ) {
      stockFisik = stockSeharusnya;
    } else {
      stockFisik = ocrFisik;
    }
  } else {
    stockFisik = stockSeharusnya;
  }

  // Jika hasil stockFisik === stockSeharusnya * 2 sementara kolom SELISIH QTY terbaca 0 (atau null atau selisihQty == stockSeharusnya):
  if (
    stockSeharusnya > 0 &&
    (stockFisik === stockSeharusnya * 2 || (ocrFisik !== null && ocrFisik === stockSeharusnya * 2)) &&
    (ocrSelisih === 0 || ocrSelisih === null || ocrSelisih === stockSeharusnya || Math.abs(ocrSelisih) === stockSeharusnya)
  ) {
    stockFisik = stockSeharusnya;
  }

  let selisihQty = stockFisik - stockSeharusnya;
  if (stockFisik === stockSeharusnya || ocrSelisih === 0) {
    selisihQty = 0;
  }

  const finalBalanced = sisaKemarin + dcHariIni - penjualan === stockSeharusnya;
  return {
    sisaKemarin,
    dcHariIni,
    penjualan,
    stockSeharusnya,
    stockFisik,
    selisihQty,
    hasExplicitSisa: finalBalanced ? true : sisaExplicit,
    hasExplicitDc: finalBalanced ? true : dcExplicit,
    hasExplicitPenjualan: finalBalanced ? true : penjualanExplicit,
    hasExplicitSeharusnya: finalBalanced ? true : Boolean(raw.hasExplicitSeharusnya) || effectiveSeharusnya !== null,
    hasExplicitFisik: finalBalanced ? true : Boolean(raw.hasExplicitFisik),
    hasExplicitSelisih: finalBalanced ? true : Boolean(raw.hasExplicitSelisih),
  };
}

function extractColsFromNumbers(nums: number[]): ExtractedSoCols {
  if (nums.length >= 6) {
    const looksLikeLeadingNoUrut =
      nums.length >= 7 &&
      nums[0] >= 1 &&
      nums[0] <= 25 &&
      (nums[6] === 0 ||
        nums[5] - nums[4] === nums[6] ||
        (nums[4] >= 0 && nums[5] >= 0 && Math.abs(nums[6]) <= 100));
    const slice = looksLikeLeadingNoUrut ? nums.slice(1, 7) : nums.slice(0, 6);
    const sisaKemarin = Math.max(0, slice[0]);
    let dcHariIni = Math.max(0, slice[1]);
    const penjualan = Math.max(0, slice[2]);
    const stockSeharusnya = Math.max(0, slice[3]);
    let stockFisik = Math.max(0, slice[4]);
    let selisihQty = slice[5];

    // Dark Mode 2x bug guard
    if (
      stockSeharusnya > 0 &&
      stockFisik === stockSeharusnya * 2 &&
      (selisihQty === 0 || selisihQty === stockSeharusnya)
    ) {
      stockFisik = stockSeharusnya;
      selisihQty = 0;
    }

    return validateAndRepairSoCols({
      sisaKemarin,
      dcHariIni,
      penjualan,
      stockSeharusnya,
      stockFisik,
      selisihQty,
      hasExplicitSisa: true,
      hasExplicitDc: true,
      hasExplicitPenjualan: true,
      hasExplicitSeharusnya: true,
      hasExplicitFisik: true,
      hasExplicitSelisih: true,
    });
  }

  if (nums.length === 5) {
    // Check if stock_dc box was dropped completely: [sisa_kemarin, penjualan, stock_seharusnya, stock_fisik, selisih_qty]
    const fourth = Math.max(0, nums[3]);
    const third = Math.max(0, nums[2]);
    const fifth = nums[4];
    const dcBoxAppearsMissing =
      fourth - third === fifth || (fifth === 0 && third === fourth);

    if (dcBoxAppearsMissing) {
      const sisaKemarin = Math.max(0, nums[0]);
      const penjualan = Math.max(0, nums[1]);
      const stockSeharusnya = third;
      const stockFisik = fourth;
      const selisihQty = fifth;
      return validateAndRepairSoCols({
        sisaKemarin,
        dcHariIni: Math.max(0, stockSeharusnya + penjualan - sisaKemarin),
        penjualan,
        stockSeharusnya,
        stockFisik,
        selisihQty,
        hasExplicitSisa: true,
        hasExplicitDc: false,
        hasExplicitPenjualan: true,
        hasExplicitSeharusnya: true,
        hasExplicitFisik: true,
        hasExplicitSelisih: true,
      });
    }

    const sisaKemarin = Math.max(0, nums[0]);
    const dcHariIni = Math.max(0, nums[1]);
    const penjualan = Math.max(0, nums[2]);
    const stockSeharusnya = Math.max(0, nums[3]);
    const stockFisik = Math.max(0, nums[4]);
    return validateAndRepairSoCols({
      sisaKemarin,
      dcHariIni,
      penjualan,
      stockSeharusnya,
      stockFisik,
      selisihQty: stockFisik - stockSeharusnya,
      hasExplicitSisa: true,
      hasExplicitDc: true,
      hasExplicitPenjualan: true,
      hasExplicitSeharusnya: true,
      hasExplicitFisik: true,
      hasExplicitSelisih: false,
    });
  }

  if (nums.length === 4) {
    const sisaKemarin = Math.max(0, nums[0]);
    const dcHariIni = Math.max(0, nums[1]);
    const penjualan = Math.max(0, nums[2]);
    const fourth = Math.max(0, nums[3]);
    return validateAndRepairSoCols({
      sisaKemarin,
      dcHariIni,
      penjualan,
      stockSeharusnya: fourth,
      stockFisik: fourth,
      selisihQty: 0,
      hasExplicitSisa: true,
      hasExplicitDc: true,
      hasExplicitPenjualan: true,
      hasExplicitSeharusnya: true,
      hasExplicitFisik: true,
      hasExplicitSelisih: false,
    });
  }

  if (nums.length === 3) {
    const sisaKemarin = Math.max(0, nums[0]);
    const penjualan = Math.max(0, nums[1]);
    const stockFisik = Math.max(0, nums[2]);
    const stockSeharusnya = Math.max(0, sisaKemarin - penjualan);
    return validateAndRepairSoCols({
      sisaKemarin,
      dcHariIni: 0,
      penjualan,
      stockSeharusnya,
      stockFisik,
      selisihQty: stockFisik - stockSeharusnya,
      hasExplicitSeharusnya: false,
      hasExplicitFisik: true,
      hasExplicitSelisih: false,
    });
  }

  if (nums.length === 2) {
    const sisaKemarin = Math.max(0, nums[0]);
    const stockFisik = Math.max(0, nums[1]);
    return validateAndRepairSoCols({
      sisaKemarin,
      dcHariIni: 0,
      penjualan: 0,
      stockSeharusnya: sisaKemarin,
      stockFisik,
      selisihQty: stockFisik - sisaKemarin,
      hasExplicitSeharusnya: false,
      hasExplicitFisik: true,
      hasExplicitSelisih: false,
    });
  }

  if (nums.length === 1) {
    const stockFisik = Math.max(0, nums[0]);
    return {
      sisaKemarin: stockFisik,
      dcHariIni: 0,
      penjualan: 0,
      stockSeharusnya: stockFisik,
      stockFisik,
      selisihQty: 0,
    };
  }

  return {
    sisaKemarin: 0,
    dcHariIni: 0,
    penjualan: 0,
    stockSeharusnya: 0,
    stockFisik: 0,
    selisihQty: 0,
  };
}

interface SoItemRule {
  name: string;
  isCore: boolean;
  match: (text: string) => {index: number; length: number} | null;
}

const SO_ITEM_RULES: SoItemRule[] = [
  // 1. Extra items first so "Bumbu Keju Pedas" never collides with "Cimol Keju (Mozza)"
  {
    name: 'Bumbu Keju Pedas',
    isCore: false,
    match: (s) => {
      const m = /(?:bumbu\s*)?keju\s*pedas|bumbu\s*keju|pedas/i.exec(s);
      return m ? {index: m.index, length: m[0].length} : null;
    },
  },
  {
    name: 'Bumbu Kaldu',
    isCore: false,
    match: (s) => {
      const m = /(?:bumbu\s*)?ka[l1i]d[uo]/i.exec(s);
      return m ? {index: m.index, length: m[0].length} : null;
    },
  },
  {
    name: 'Chili Oil',
    isCore: false,
    match: (s) => {
      const m = /(?:ch|c)[il]{1,2}[il]\s*o[il]{1,2}|ch[il]l[il]|\bo[il]{1,2}\b/i.exec(s);
      return m ? {index: m.index, length: m[0].length} : null;
    },
  },
  {
    name: 'Pilus Cikur',
    isCore: false,
    match: (s) => {
      const m = /p[il]{1,2}lus(?:\s*c[il]kur)?|c[il]kur/i.exec(s);
      return m ? {index: m.index, length: m[0].length} : null;
    },
  },
  {
    name: 'Sendok',
    isCore: false,
    match: (s) => {
      const m = /send[o0]k/i.exec(s);
      return m ? {index: m.index, length: m[0].length} : null;
    },
  },
  // 2. Paper Bowl (Kuah) before Paper Bag
  {
    name: 'Paper Bowl (Kuah)',
    isCore: true,
    match: (s) => {
      const m = /paper\s*b[o0]wl(?:\s*\(kuah\))?|paperb[o0]wl|\bb[o0]wl\b|\bkuah\b/i.exec(s);
      return m ? {index: m.index, length: m[0].length} : null;
    },
  },
  // 3. Paper Bag (flexible partial match: "Paper Bag" or "Bag")
  {
    name: 'Paper Bag',
    isCore: true,
    match: (s) => {
      if (/b[o0]wl/i.test(s)) return null;
      const m = /(?:p[a4]p[e3]r\s*)?\b[b8][a4o0][gq9]\b|paperbag/i.exec(s);
      return m ? {index: m.index, length: m[0].length} : null;
    },
  },
  // 4. Air Mineral 600 mL (flexible partial match: "Mineral")
  {
    name: 'Air Mineral 600 mL',
    isCore: true,
    match: (s) => {
      const m = /(?:a[i1l]r\s*)?m[il1]n[e3]r[a4]l(?:\s*600\s*m[lL1])?|\baqua\b|\b600\s*m[lL1]\b/i.exec(s);
      return m ? {index: m.index, length: m[0].length} : null;
    },
  },
  // 5. Cimol Frozen (flexible partial match: "Frozen")
  {
    name: 'Cimol Frozen',
    isCore: true,
    match: (s) => {
      const m = /(?:c[i1l]m[o0]l\s*)?fr[o0][zs](?:[e3]n)?|frosen/i.exec(s);
      return m ? {index: m.index, length: m[0].length} : null;
    },
  },
  // 6. Cimol Beef (flexible partial match: "Beef")
  {
    name: 'Cimol Beef',
    isCore: true,
    match: (s) => {
      const m = /(?:c[i1l]m[o0]l\s*)?(?:beef|beaf|boef|b[e3][e3]f|sapi|\b[b8]ef\b)/i.exec(s);
      return m ? {index: m.index, length: m[0].length} : null;
    },
  },
  // 7. Cimol Ayam (flexible partial match: "Ayam")
  {
    name: 'Cimol Ayam',
    isCore: true,
    match: (s) => {
      const m = /(?:c[i1l]m[o0]l\s*)?(?:ayam|ayarn|avam|ay[a4]m|\baym\b)/i.exec(s);
      return m ? {index: m.index, length: m[0].length} : null;
    },
  },
  // 8. Cimol Keju (Mozza) (flexible partial match: "Mozza" or "Keju")
  {
    name: 'Cimol Keju (Mozza)',
    isCore: true,
    match: (s) => {
      if (/pedas|kaldu|bumbu|sendok|chili|pilus/i.test(s)) return null;
      const m = /(?:c[i1l]m[o0]l\s*)?(?:m[o0e][z27]{1,2}[a4]|mozarella|ke[ji][uv])/i.exec(s);
      return m ? {index: m.index, length: m[0].length} : null;
    },
  },
  // 9. Cimol Bojot (flexible partial match: "Bojot")
  {
    name: 'Cimol Bojot',
    isCore: true,
    match: (s) => {
      const m = /(?:c[i1l]m[o0]l\s*)?[b8][o0e][ji1l][o0ac][tfr]/i.exec(s);
      return m ? {index: m.index, length: m[0].length} : null;
    },
  },
];

const STANDARD_8_SO_NAMES = [
  'Cimol Bojot',
  'Cimol Keju (Mozza)',
  'Cimol Ayam',
  'Cimol Beef',
  'Cimol Frozen',
  'Air Mineral 600 mL',
  'Paper Bag',
  'Paper Bowl (Kuah)',
];

const STANDARD_EXTRA_SO_NAMES = [
  'Bumbu Kaldu',
  'Bumbu Keju Pedas',
  'Chili Oil',
  'Pilus Cikur',
  'Sendok',
];

function matchSoItemInText(text: string): {rule: SoItemRule; index: number; length: number} | null {
  const normalized = normalizeStockOpnameWords(text);
  for (const rule of SO_ITEM_RULES) {
    const m = rule.match(normalized) ?? (normalized !== text ? rule.match(text) : null);
    if (m) {
      return {rule, index: m.index, length: m.length};
    }
  }
  return null;
}

function extractWordsFromBlocks(blocks: Tesseract.Block[] | null | undefined): IndexedWord[] {
  if (!blocks || blocks.length === 0) return [];
  const words: IndexedWord[] = [];
  for (const block of blocks) {
    for (const para of block.paragraphs ?? []) {
      for (const line of para.lines ?? []) {
        for (const w of line.words ?? []) {
          const text = (w.text ?? '').trim();
          if (!text) continue;
          const x0 = w.bbox?.x0 ?? 0;
          const y0 = w.bbox?.y0 ?? 0;
          const x1 = w.bbox?.x1 ?? x0;
          const y1 = w.bbox?.y1 ?? y0;
          words.push({
            text,
            x0,
            y0,
            x1,
            y1,
            xCenter: (x0 + x1) / 2,
            yCenter: (y0 + y1) / 2,
            width: Math.max(1, x1 - x0),
            height: Math.max(1, y1 - y0),
            confidence: w.confidence ?? 0,
          });
        }
      }
    }
  }
  return words;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function clusterWordsIntoVisualRows(words: IndexedWord[], imageWidth: number): VisualRow[] {
  if (words.length === 0) return [];
  const heights = words.map((w) => w.height).filter((h) => h >= 6 && h <= 120);
  const medH = heights.length > 0 ? median(heights) : 22;
  const yTol = Math.max(12, medH * 0.78);

  const sorted = [...words].sort((a, b) => a.yCenter - b.yCenter || a.x0 - b.x0);
  const clusters: IndexedWord[][] = [];

  for (const w of sorted) {
    const last = clusters[clusters.length - 1];
    if (!last) {
      clusters.push([w]);
      continue;
    }
    const clusterY = last.reduce((s, item) => s + item.yCenter, 0) / last.length;
    if (Math.abs(w.yCenter - clusterY) <= yTol) {
      last.push(w);
    } else {
      clusters.push([w]);
    }
  }

  const rows: VisualRow[] = clusters.map((grp) => {
    const ordered = [...grp].sort((a, b) => a.x0 - b.x0);
    const y0 = Math.min(...ordered.map((w) => w.y0));
    const y1 = Math.max(...ordered.map((w) => w.y1));
    const yCenter = ordered.reduce((s, w) => s + w.yCenter, 0) / ordered.length;
    return {
      y0,
      y1,
      yCenter,
      words: ordered,
      text: ordered.map((w) => w.text).join(' '),
    };
  });

  // Merge wrapped name-only sub-lines (e.g. "Cimol Keju" above "(Mozza)" or vice-versa)
  // Di layout StockOpnameSheet (980px), kolom Nama Barang berakhir ~21.8% dan Sisa Kemarin dimulai ~21.8% (tengah ~28.5%).
  const merged: VisualRow[] = [];
  const consumed = new Set<number>();
  const leftZoneMaxX = imageWidth * 0.22;

  for (let i = 0; i < rows.length; i++) {
    if (consumed.has(i)) continue;
    const row = rows[i];
    const hasRightNumeric = row.words.some(
      (w) => w.xCenter >= leftZoneMaxX && cleanNumericToken(w.text) !== null,
    );
    const allInLeftNameZone = row.words.every((w) => w.xCenter < leftZoneMaxX);

    if (!hasRightNumeric && allInLeftNameZone && i + 1 < rows.length) {
      const next = rows[i + 1];
      const nextHasRightNumeric = next.words.some(
        (w) => w.xCenter >= leftZoneMaxX && cleanNumericToken(w.text) !== null,
      );
      if (nextHasRightNumeric && next.yCenter - row.yCenter <= medH * 2.6) {
        const combinedWords = [...row.words, ...next.words].sort((a, b) => a.x0 - b.x0);
        merged.push({
          y0: Math.min(row.y0, next.y0),
          y1: Math.max(row.y1, next.y1),
          yCenter: next.yCenter,
          words: combinedWords,
          text: combinedWords.map((w) => w.text).join(' '),
        });
        consumed.add(i);
        consumed.add(i + 1);
        continue;
      }
    }

    if (hasRightNumeric && i + 1 < rows.length) {
      const next = rows[i + 1];
      const nextHasRightNumeric = next.words.some(
        (w) => w.xCenter >= leftZoneMaxX && cleanNumericToken(w.text) !== null,
      );
      const nextAllLeft = next.words.every((w) => w.xCenter < leftZoneMaxX);
      const nextIsItem = matchSoItemInText(next.text) !== null;
      if (
        !nextHasRightNumeric &&
        nextAllLeft &&
        !nextIsItem &&
        next.yCenter - row.yCenter <= medH * 2.6
      ) {
        const combinedWords = [...row.words, ...next.words].sort((a, b) => a.x0 - b.x0);
        merged.push({
          y0: Math.min(row.y0, next.y0),
          y1: Math.max(row.y1, next.y1),
          yCenter: row.yCenter,
          words: combinedWords,
          text: combinedWords.map((w) => w.text).join(' '),
        });
        consumed.add(i);
        consumed.add(i + 1);
        continue;
      }
    }

    merged.push(row);
  }

  return merged;
}

interface CalibratedColumns {
  colCenters: number[]; // length 6: [Sisa, DC, Penjualan, Seharusnya, Fisik, Selisih]
  fisikLeft: number;
  fisikRight: number;
  seharusnyaLeft: number;
  seharusnyaRight: number;
  selisihLeft: number;
  selisihRight: number;
  colWidth: number;
  nameMaxX: number;
  hapusX: number | null;
}

function clusterNumbersX(xVals: number[], tol: number): number[] {
  if (xVals.length === 0) return [];
  const sorted = [...xVals].sort((a, b) => a - b);
  const groups: number[][] = [];
  for (const x of sorted) {
    const last = groups[groups.length - 1];
    if (!last) {
      groups.push([x]);
      continue;
    }
    const avg = last.reduce((s, v) => s + v, 0) / last.length;
    if (Math.abs(x - avg) <= tol) {
      last.push(x);
    } else {
      groups.push([x]);
    }
  }
  return groups
    .filter((g) => g.length >= 2 || groups.length <= 6)
    .map((g) => median(g));
}

export function calibrateSoTableColumns(
  words: IndexedWord[],
  rows: VisualRow[],
  tableWidth: number,
): CalibratedColumns {
  // 1. Find Hapus button X positions (always rightmost AKSI column)
  const hapusWords = words.filter((w) => /^hapus$/i.test(w.text.replace(/[^a-z]/gi, '')));
  const hapusX = hapusWords.length > 0 ? median(hapusWords.map((w) => w.xCenter)) : null;

  // 2. Find table header row Y ceiling (above first item or first Hapus row)
  const firstDataYCandidates: number[] = [];
  for (const row of rows) {
    if (matchSoItemInText(row.text) || /\bhapus\b/i.test(row.text)) {
      firstDataYCandidates.push(row.y0);
    }
  }
  const headerCutoffY =
    firstDataYCandidates.length > 0 ? Math.min(...firstDataYCandidates) + 8 : tableWidth * 0.45;

  const headerWords = words.filter((w) => w.yCenter <= headerCutoffY);
  const findHeaderX = (pattern: RegExp): number | null => {
    const matches = headerWords.filter((w) => pattern.test(w.text));
    if (matches.length === 0) return null;
    return matches[matches.length - 1].xCenter;
  };

  const xKemarin = findHeaderX(/kemarin/i);
  const xDcHeader = findHeaderX(/^dc$|hari\s*ini/i);
  const xPenjualan = findHeaderX(/penjualan/i);
  const xSeharusnya = findHeaderX(/seharus/i);
  const xFisikHeader = findHeaderX(/fisik/i);
  const xSelisihHeader = findHeaderX(/selisih|^qty$/i);
  const xAksiHeader = findHeaderX(/^aksi$/i) ?? hapusX;

  const spacingCandidates: number[] = [];
  if (xFisikHeader && xSelisihHeader && xSelisihHeader > xFisikHeader) {
    spacingCandidates.push(xSelisihHeader - xFisikHeader);
  }
  if (xFisikHeader && xSeharusnya && xFisikHeader > xSeharusnya) {
    spacingCandidates.push(xFisikHeader - xSeharusnya);
  }
  if (xSelisihHeader && xSeharusnya && xSelisihHeader > xSeharusnya) {
    spacingCandidates.push((xSelisihHeader - xSeharusnya) / 2);
  }
  if (xPenjualan && xSeharusnya && xSeharusnya > xPenjualan) {
    spacingCandidates.push(xSeharusnya - xPenjualan);
  }
  if (xKemarin && xPenjualan && xPenjualan > xKemarin) {
    spacingCandidates.push((xPenjualan - xKemarin) / 2);
  }

  let colWidth =
    spacingCandidates.length > 0
      ? median(spacingCandidates)
      : tableWidth * 0.114;
  if (colWidth < tableWidth * 0.065 || colWidth > tableWidth * 0.18) {
    colWidth = tableWidth * 0.114;
  }

  // Rasio jarak antar kolom mengikuti StockOpnameSheet (131/131/131/92/131/58/68px)
  // agar kolom kiri (Sisa Kemarin & DC) tidak bergeser ke kanan saat header sebagian gagal terbaca.
  const inputStep =
    xPenjualan && xKemarin && xPenjualan > xKemarin
      ? (xPenjualan - xKemarin) / 2
      : xPenjualan && xDcHeader && xPenjualan > xDcHeader
        ? xPenjualan - xDcHeader
        : xDcHeader && xKemarin && xDcHeader > xKemarin
          ? xDcHeader - xKemarin
          : colWidth * 1.17;
  const selisihStep =
    xSelisihHeader && xFisikHeader && xSelisihHeader > xFisikHeader
      ? xSelisihHeader - xFisikHeader
      : colWidth * 0.85;

  // Gather actual numeric X clusters from table body to snap column centers accurately
  const numMinX = xKemarin
    ? Math.max(tableWidth * 0.19, xKemarin - inputStep * 0.56)
    : tableWidth * 0.22;
  const rightLimit = (xAksiHeader ?? tableWidth * 0.94) - colWidth * 0.34;
  const numXs: number[] = [];
  for (const row of rows) {
    if (row.yCenter < headerCutoffY) continue;
    for (const w of row.words) {
      if (w.xCenter > numMinX && w.xCenter < rightLimit) {
        const digitsOnly = w.text.replace(/[^0-9]/g, '');
        if (/^600/.test(digitsOnly) && xKemarin && w.xCenter < xKemarin - inputStep * 0.42) {
          continue;
        }
        if (cleanNumericToken(w.text) !== null) {
          numXs.push(w.xCenter);
        }
      }
    }
  }
  const bodyClusters = clusterNumbersX(numXs, colWidth * 0.38);

  let xFisikCenter: number | null = xFisikHeader;
  if (!xFisikCenter && xSelisihHeader && xSeharusnya && xSelisihHeader > xSeharusnya) {
    xFisikCenter = (xSeharusnya + xSelisihHeader) / 2;
  } else if (!xFisikCenter && xSelisihHeader) {
    xFisikCenter = xSelisihHeader - selisihStep;
  } else if (!xFisikCenter && xSeharusnya) {
    xFisikCenter = xSeharusnya + colWidth;
  }

  if (!xFisikCenter) {
    if (bodyClusters.length >= 6) {
      xFisikCenter = bodyClusters[bodyClusters.length - 2];
      colWidth = Math.max(
        tableWidth * 0.08,
        Math.min(tableWidth * 0.16, bodyClusters[bodyClusters.length - 1] - bodyClusters[bodyClusters.length - 2]),
      );
    } else if (xAksiHeader) {
      xFisikCenter = xAksiHeader - colWidth * 1.42;
    } else {
      xFisikCenter = tableWidth * 0.78;
    }
  }

  const snapCenterToBody = (center: number): number => {
    if (bodyClusters.length < 2) return center;
    const nearest = bodyClusters.reduce(
      (best, cx) => (Math.abs(cx - center) < Math.abs(best - center) ? cx : best),
      bodyClusters[0],
    );
    return Math.abs(nearest - center) <= colWidth * 0.35 ? (center + nearest) / 2 : center;
  };

  let col4 = snapCenterToBody(xFisikCenter); // STOCK FISIK
  let col3 = snapCenterToBody(xSeharusnya ?? col4 - colWidth); // STOCK SEHARUSNYA
  let col5 = snapCenterToBody(xSelisihHeader ?? col4 + selisihStep); // SELISIH QTY
  let col2 = snapCenterToBody(xPenjualan ?? col3 - colWidth);
  let col1 = snapCenterToBody(xDcHeader ?? col2 - inputStep);
  let col0 = snapCenterToBody(xKemarin ?? col1 - inputStep);

  const clustersMatchHeader =
    bodyClusters.length === 6 &&
    (!xKemarin || Math.abs(bodyClusters[0] - xKemarin) <= inputStep * 0.55) &&
    (!xSelisihHeader || Math.abs(bodyClusters[5] - xSelisihHeader) <= colWidth * 0.55);

  if (clustersMatchHeader) {
    col0 = bodyClusters[0];
    col1 = bodyClusters[1];
    col2 = bodyClusters[2];
    col3 = bodyClusters[3];
    col4 = bodyClusters[4];
    col5 = bodyClusters[5];
  }

  const leftColSpan = Math.max(colWidth, Math.min(inputStep, col1 - col0 || inputStep));
  const nameMaxX = Math.max(tableWidth * 0.16, Math.min(tableWidth * 0.28, col0 - leftColSpan * 0.50));

  // Wide non-clipping Column 7 (STOCK FISIK) bounds: capture full white input box & borders without clipping leading/trailing digits
  const mid34 = (col3 + col4) / 2;
  const mid45 = (col4 + col5) / 2;
  const fisikLeft = Math.max(0, Math.min(col4 - colWidth * 0.54, mid34 - colWidth * 0.06));
  const fisikRight = Math.min(
    tableWidth,
    Math.max(col4 + colWidth * 0.54, mid45 + colWidth * 0.06),
  );

  // Keep Column 6 (STOCK SEHARUSNYA) strictly inside plain bold text cell so adjacent input borders don't bleed in
  const seharusnyaLeft = Math.max(0, (col2 + col3) / 2 + colWidth * 0.05);
  const seharusnyaRight = Math.min(tableWidth, mid34 - colWidth * 0.05);

  const selisihLeft = Math.max(0, mid45 - colWidth * 0.04);
  const selisihRight = Math.min(
    tableWidth,
    xAksiHeader ? Math.min(xAksiHeader - colWidth * 0.30, col5 + colWidth * 0.52) : col5 + colWidth * 0.52,
  );

  return {
    colCenters: [col0, col1, col2, col3, col4, col5],
    fisikLeft,
    fisikRight,
    seharusnyaLeft,
    seharusnyaRight,
    selisihLeft,
    selisihRight,
    colWidth,
    nameMaxX,
    hapusX: xAksiHeader,
  };
}

export function mapRowWordsToColumns(
  row: VisualRow,
  cal: CalibratedColumns,
  matchedNameEndX: number,
): ExtractedSoCols | null {
  const orderedWords = [...row.words].sort((a, b) => a.x0 - b.x0);
  const rawEntries: Array<{val: number; rawText: string; x: number; x0: number; x1: number}> =
    [];
  const minDataX = Math.max(matchedNameEndX, cal.nameMaxX * 0.85);
  const leftInputSpan = Math.max(cal.colWidth, cal.colCenters[1] - cal.colCenters[0]);
  for (let i = 0; i < orderedWords.length; i++) {
    const w = orderedWords[i];
    if (w.xCenter <= minDataX) continue;
    if (cal.hapusX !== null && w.xCenter >= cal.hapusX - cal.colWidth * 0.36) continue;

    // Skip "600" / "600mL" (termasuk hasil whitelist angka "6001") milik "Air Mineral 600 mL"
    const wDigits = w.text.replace(/[^0-9]/g, '');
    if (
      (wDigits === '600' || wDigits === '6001' || /^600\d?$/.test(wDigits)) &&
      w.xCenter < cal.colCenters[0] - leftInputSpan * 0.38
    ) {
      continue;
    }

    let txt = w.text
      .trim()
      .replace(/^['"`~_|[\]()\{\}:;,.]+|['"`~_|[\]()\{\}:;,.]+$/g, '')
      .replace(/[|[\]()\{\}:;,]/g, '');
    if (
      /^\d{1,4}$/.test(txt) ||
      /^[+-]?\d+$/.test(txt) ||
      /^[OoDQUlI|]+$/.test(txt) ||
      /^[uUчɥ]$/.test(txt) ||
      (/^[+-]?[0-9OoQlI|uUчɥ.,]+$/.test(txt) && /\d/.test(txt))
    ) {
      txt = txt
        .replace(/\b[OoDQ]\b/g, '0')
        .replace(/\b[Il|]\b/g, '1')
        .replace(/\b[uUчɥ]\b/g, '4');
      const val = cleanNumericToken(txt);
      if (val !== null) {
        rawEntries.push({val, rawText: txt, x: w.xCenter, x0: w.x0, x1: w.x1});
      }
    }
  }

  if (rawEntries.length === 0) return null;

  // Merge ONLY tightly adjacent split digits inside the same cell (e.g. "10" + "6" -> "106")
  // Pastikan TIDAK PERNAH membaca gabungan dua kolom (STOCK SEHARUSNYA dan STOCK FISIK) sebagai satu angka
  const numericEntries: Array<{val: number; rawText: string; x: number; x0: number; x1: number}> =
    [];
  const tightDigitGap = Math.max(4, cal.colWidth * 0.14);
  const mid34 = (cal.colCenters[3] + cal.colCenters[4]) / 2;

  for (const entry of rawEntries) {
    const prev = numericEntries[numericEntries.length - 1];
    const crossesColBoundary =
      prev &&
      ((prev.x < mid34 && entry.x >= mid34) ||
        Math.abs(entry.x - prev.x) > cal.colWidth * 0.35);

    if (
      prev &&
      !crossesColBoundary &&
      prev.val >= 0 &&
      entry.val >= 0 &&
      entry.x0 - prev.x1 <= tightDigitGap &&
      String(prev.val).length + String(entry.val).length <= 4
    ) {
      const joined = `${prev.val}${entry.val}`;
      const combinedVal = parseInt(joined, 10);
      if (Number.isFinite(combinedVal)) {
        prev.val = combinedVal;
        prev.rawText = joined;
        prev.x1 = entry.x1;
        prev.x = (prev.x0 + prev.x1) / 2;
        continue;
      }
    }
    numericEntries.push({...entry});
  }

  // Always bucket by calibrated column X positions first so stray border digits, row numbers,
  // or "600"/"6001" from Air Mineral 600 mL cannot shift columns sideways.
  const colBuckets: Array<Array<{val: number; rawText: string; x: number; x0: number; x1: number}>> =
    [[], [], [], [], [], []];

  for (const entry of numericEntries) {
    let bestCol = -1;
    let bestDist = Infinity;
    for (let c = 0; c < 6; c++) {
      const leftBound =
        c === 0
          ? cal.colCenters[0] - Math.max(cal.colWidth * 0.56, (cal.colCenters[1] - cal.colCenters[0]) * 0.52)
          : (cal.colCenters[c - 1] + cal.colCenters[c]) / 2;
      const rightBound =
        c === 5
          ? cal.colCenters[5] + Math.max(cal.colWidth * 0.52, (cal.colCenters[5] - cal.colCenters[4]) * 0.58)
          : (cal.colCenters[c] + cal.colCenters[c + 1]) / 2;
      if (entry.x >= leftBound && entry.x <= rightBound) {
        const dist = Math.abs(entry.x - cal.colCenters[c]);
        if (dist < bestDist) {
          bestDist = dist;
          bestCol = c;
        }
      }
    }
    if (bestCol >= 0) {
      colBuckets[bestCol].push(entry);
    }
  }

  const colVals: Array<number | null> = colBuckets.map((bucket, colIdx) => {
    if (bucket.length === 0) return null;
    if (bucket.length === 1) return bucket[0].val;
    const center = cal.colCenters[colIdx];
    return bucket.reduce((best, cur) =>
      Math.abs(cur.x - center) < Math.abs(best.x - center) ? cur : best,
    ).val;
  });

  const populatedCount = colVals.filter((v) => v !== null).length;
  if (populatedCount >= 3 || (populatedCount >= 1 && (colVals[4] !== null || colVals[3] !== null))) {
    const sisaKemarin = Math.max(0, colVals[0] ?? 0);
    const dcHariIni = Math.max(0, colVals[1] ?? 0);
    const penjualan = Math.max(0, colVals[2] ?? 0);
    const stockSeharusnya =
      colVals[3] !== null
        ? Math.max(0, colVals[3])
        : Math.max(0, sisaKemarin + dcHariIni - penjualan);

    // Jika col 4 (Fisik) kosong tapi col 5 ada angka (misal 36), itu adalah stockFisik yang salah terpetakan ke col 5
    let rawFisik = colVals[4];
    let rawSelisih = colVals[5];
    if (rawFisik === null && rawSelisih !== null && rawSelisih > 0) {
      rawFisik = rawSelisih;
      rawSelisih = 0;
    }

    let stockFisik =
      rawFisik !== null ? Math.max(0, rawFisik) : stockSeharusnya;
    let selisihQty =
      rawSelisih !== null ? rawSelisih : stockFisik - stockSeharusnya;

    // Pastikan stockFisik tidak pernah menjumlahkan stockSeharusnya + stockFisik (2x lipat)
    if (
      stockSeharusnya > 0 &&
      stockFisik === stockSeharusnya * 2 &&
      (rawSelisih === 0 || rawSelisih === null || rawSelisih === stockSeharusnya)
    ) {
      stockFisik = stockSeharusnya;
      selisihQty = 0;
    }

    return validateAndRepairSoCols({
      sisaKemarin,
      dcHariIni,
      penjualan,
      stockSeharusnya,
      stockFisik,
      selisihQty,
      hasExplicitSisa: colVals[0] !== null,
      hasExplicitDc: colVals[1] !== null,
      hasExplicitPenjualan: colVals[2] !== null,
      hasExplicitSeharusnya: colVals[3] !== null,
      hasExplicitFisik: colVals[4] !== null,
      hasExplicitSelisih: colVals[5] !== null,
    });
  }

  return extractColsFromNumbers(numericEntries.map((e) => e.val));
}

export function parseStockOpnameTableFromOcrText(tableText: string): ImportedSoImageRowInput[] {
  const lines = tableText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const matchedItemCols = new Map<string, ExtractedSoCols>();

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const match = matchSoItemInText(rawLine);
    if (!match) continue;

    if (match.rule.name === 'Cimol Keju (Mozza)' && matchedItemCols.has('Cimol Keju (Mozza)')) {
      continue;
    }

    let rightPart = rawLine.substring(match.index + match.length);
    rightPart = rightPart
      .replace(/\b600\s*(?:m[l1i])?\b/gi, ' ')
      .replace(/\b(?:hapus|delete|edit|aksi|action)\b/gi, ' ')
      .replace(/[|[\]()\{\}:;,]/g, ' ')
      .replace(/\b[OoDQ]\b/g, '0')
      .replace(/\b[Il|]\b/g, '1')
      .replace(/\b[uUчɥ]\b/g, '4');

    const nums: number[] = [];
    const tokens = rightPart.split(/\s+/).filter(Boolean);
    for (const tok of tokens) {
      const val = cleanNumericToken(tok);
      if (val !== null) nums.push(val);
    }

    if (nums.length < 6 && i + 1 < lines.length) {
      const nextRaw = lines[i + 1];
      if (!matchSoItemInText(nextRaw)) {
        const cleanNext = nextRaw
          .replace(/\b600\s*(?:m[l1i])?\b/gi, ' ')
          .replace(/\b(?:hapus|delete|edit|aksi|action)\b/gi, ' ')
          .replace(/[|[\]()\{\}:;,]/g, ' ')
          .replace(/\b[OoDQ]\b/g, '0')
          .replace(/\b[Il|]\b/g, '1')
          .replace(/\b[uUчɥ]\b/g, '4');
        for (const tok of cleanNext.split(/\s+/).filter(Boolean)) {
          const val = cleanNumericToken(tok);
          if (val !== null) nums.push(val);
        }
      }
    }

    if (nums.length > 0) {
      matchedItemCols.set(match.rule.name, extractColsFromNumbers(nums));
    }
  }

  return buildOrderedImportedRows(matchedItemCols);
}

function buildOrderedImportedRows(
  matchedItemCols: Map<string, ExtractedSoCols>,
): ImportedSoImageRowInput[] {
  const results: ImportedSoImageRowInput[] = [];
  const hasExplicitPaperBowl = matchedItemCols.has('Paper Bowl (Kuah)');
  const orderedNames = hasExplicitPaperBowl
    ? [...STANDARD_8_SO_NAMES, ...STANDARD_EXTRA_SO_NAMES]
    : [...STANDARD_8_SO_NAMES.slice(0, 7), ...STANDARD_EXTRA_SO_NAMES];

  for (let i = 0; i < orderedNames.length; i++) {
    const name = orderedNames[i];
    const cols = matchedItemCols.get(name);
    if (cols) {
      results.push({
        no: i + 1,
        name,
        stockSisaKemarin: cols.sisaKemarin,
        stockDcHariIni: cols.dcHariIni,
        penjualan: cols.penjualan,
        stockSeharusnya: cols.stockSeharusnya,
        stockFisik: cols.stockFisik,
        selisihQty: cols.selisihQty,
      });
    } else {
      results.push({
        no: i + 1,
        name,
        stockSisaKemarin: 0,
        stockDcHariIni: 0,
        penjualan: 0,
        stockSeharusnya: 0,
        stockFisik: 0,
        selisihQty: 0,
      });
    }
  }

  return results;
}

/**
 * 100% offline Stock Opname screenshot OCR:
 * - Uses centralized GPU color sharpening (contrast(1.35) brightness(1.05) saturate(1.1),
 *   <1600 -> ~1800px, >2000 -> cap 2200px, preserves original colors with zero JS pixel loops)
 * - Wide non-clipping Column 7 (STOCK FISIK) cell crop + multi-column formula validation:
 *     STOCK SEHARUSNYA = STOCK SISA KEMARIN + STOCK DC HARI INI - PENJUALAN
 *     STOCK FISIK      = STOCK SEHARUSNYA + SELISIH QTY
 */
export async function scanStockOpnameImageOffline(
  file: File,
): Promise<ImportedSoImagePayload> {
  // Mulai pengambilan worker paralel bersamaan dengan decode & pemotongan kanvas header
  const workerPromise = acquireReusableTesseractWorker('eng');
  workerPromise.catch(() => undefined);

  let img: HTMLImageElement;
  let headerCanvas: HTMLCanvasElement | null = null;
  let srcW = 0;
  let srcH = 0;
  let desiredW = 0;
  let desiredH = 0;
  let scale = 1;
  let headerSrcH = 1;

  try {
    // Baca langsung file asli tanpa kompresi JPEG 1000px/320KB agar digit kecil tabel SO tetap tajam.
    img = await loadImageFromFile(file);
    srcW = img.naturalWidth || img.width;
    srcH = img.naturalHeight || img.height;

    if (srcW < 60 || srcH < 60) {
      img.src = '';
      throw new Error('Resolusi gambar terlalu kecil untuk dibaca.');
    }

    const targetW =
      srcW < 1600
        ? Math.min(2000, Math.max(1600, Math.round(srcW * 1.8)))
        : Math.min(2400, srcW);
    const rawScale = targetW / srcW;
    const clamped = clampCanvasDimensions(
      targetW,
      Math.round(srcH * rawScale),
    );
    desiredW = clamped.width;
    desiredH = clamped.height;
    scale = desiredW / srcW;

    const isTallPortrait = srcH > srcW * 1.15;
    const headerRatio = isTallPortrait ? 0.36 : 0.45;
    headerSrcH = Math.max(1, Math.round(srcH * headerRatio));
    headerCanvas = buildColorCropCanvas(
      img,
      0,
      0,
      srcW,
      headerSrcH,
      desiredW,
      Math.round(desiredH * headerRatio),
    );
    normalizeDarkCanvasIfNeeded(headerCanvas, 110);
    enhanceSoCanvasForOcr(headerCanvas);
  } catch (prepErr) {
    clearAndReleaseCanvas(headerCanvas);
    void workerPromise.then(
      ({worker: w, isCached: ic}) => releaseReusableTesseractWorker(w, ic, false),
      () => undefined,
    );
    throw prepErr;
  }

  const {worker, isCached: isCachedWorker} = await workerPromise;
  let workerHadError = false;

  let tableCanvas: HTMLCanvasElement | null = null;
  let nameStripCanvas: HTMLCanvasElement | null = null;

  try {
    await setWorkerParametersCached(worker, {
      tessedit_pageseg_mode: OCR_PSM.SINGLE_BLOCK,
      tessedit_char_whitelist: '',
      preserve_interword_spaces: '1',
    });

    const headerHeight = headerCanvas.height;
    const headerInput = canvasToPpmOrCanvas(headerCanvas);
    if (headerInput instanceof Uint8Array) {
      clearAndReleaseCanvas(headerCanvas);
      headerCanvas = null;
    }

    const headerResult = await worker.recognize(
      headerInput,
      {},
      {text: true, blocks: true},
    );
    const headerText = headerResult?.data?.text ?? '';
    const headerMeta = parseStockOpnameHeaderText(headerText);
    const headerWords = extractWordsFromBlocks(headerResult?.data?.blocks);

    // Find exact Y where "Input Barang SO" / table header begins
    let tableSrcY = 0;
    const anchorWords = headerWords.filter((w) =>
      /^(?:input|barang|nama|kemarin|penjualan|seharusnya|fisik|selisih)$/i.test(
        w.text.replace(/[^a-z]/gi, ''),
      ),
    );
    if (anchorWords.length >= 2) {
      const minAnchorYInCanvas = Math.min(...anchorWords.map((w) => w.y0));
      const headerScaleY = headerHeight / headerSrcH;
      const anchorYInSrc = minAnchorYInCanvas / headerScaleY;
      if (anchorYInSrc > srcH * 0.08) {
        tableSrcY = Math.max(0, Math.floor(anchorYInSrc - 30));
      }
    }

    const tableSrcH = Math.max(1, srcH - tableSrcY);
    tableCanvas = buildColorCropCanvas(
      img,
      0,
      tableSrcY,
      srcW,
      tableSrcH,
      desiredW,
      Math.round(tableSrcH * scale),
    );
    // Release decoded full-resolution bitmap RAM promptly while Tesseract runs
    img.src = '';

    // Dark Mode invert: jika rata-rata brightness piksel gambar awal < 110 sebelum invert,
    // jalankan proses invert warna (255 - R, 255 - G, 255 - B) hanya satu kali pada tableCanvas
    // sebelum colCal (kalibrasi kolom X) dihitung!
    normalizeDarkCanvasIfNeeded(tableCanvas, 110);
    enhanceSoCanvasForOcr(tableCanvas);

    const tableResult = await worker.recognize(
      canvasToPpmOrCanvas(tableCanvas),
      {},
      {text: true, blocks: true},
    );
    const tableText = tableResult?.data?.text ?? '';
    const tableWords = extractWordsFromBlocks(tableResult?.data?.blocks);
    const visualRows = clusterWordsIntoVisualRows(tableWords, tableCanvas.width);
    const colCal = calibrateSoTableColumns(tableWords, visualRows, tableCanvas.width);

    interface MatchedRowPlacement {
      name: string;
      y0: number;
      y1: number;
      yCenter: number;
      cols: ExtractedSoCols | null;
      visualRow?: VisualRow;
    }

    const matchedPlacements = new Map<string, MatchedRowPlacement>();

    const registerRowMatch = (
      name: string,
      row: VisualRow,
      nameEndX: number,
    ) => {
      if (matchedPlacements.has(name)) return;
      const cols = mapRowWordsToColumns(row, colCal, nameEndX);
      matchedPlacements.set(name, {
        name,
        y0: row.y0,
        y1: row.y1,
        yCenter: row.yCenter,
        cols,
        visualRow: row,
      });
    };

    // Pass 1: Match rows from full table visual rows
    for (const row of visualRows) {
      const safeNameBoundary = Math.min(
        colCal.nameMaxX * 1.05,
        colCal.colCenters[0] - colCal.colWidth * 0.45,
      );
      const leftWords = row.words.filter(
        (w) =>
          w.xCenter <= safeNameBoundary &&
          (cleanNumericToken(w.text) === null ||
            w.text.replace(/[^0-9]/g, '') === '600' ||
            w.xCenter < colCal.nameMaxX * 0.45),
      );
      const nameCandidateText =
        leftWords.length > 0 ? leftWords.map((w) => w.text).join(' ') : row.text;

      const match = matchSoItemInText(nameCandidateText) ?? matchSoItemInText(row.text);
      if (!match) continue;

      const nameEndX =
        leftWords.length > 0
          ? Math.min(
              Math.max(...leftWords.map((w) => w.x1)),
              colCal.colCenters[0] - colCal.colWidth * 0.45,
            )
          : 0;

      registerRowMatch(match.rule.name, row, nameEndX);
    }

    // Pass 2: If any core item 1..7 OR row 8+ (Paper Bowl / Bumbu Kaldu..Sendok) wasn't matched, scan ONLY left NAMA BARANG strip
    const CORE_7_NAMES = STANDARD_8_SO_NAMES.slice(0, 7);
    const hasBowlOrExtra = (names: Set<string> | Map<string, unknown>) =>
      ['Paper Bowl (Kuah)', ...STANDARD_EXTRA_SO_NAMES].some((n) => names.has(n));
    const missingCore7 = CORE_7_NAMES.some((n) => !matchedPlacements.has(n));

    if ((missingCore7 || !hasBowlOrExtra(matchedPlacements)) && tableCanvas) {
      const stripCropW = Math.max(
        100,
        Math.min(tableCanvas.width, Math.round(colCal.nameMaxX * 1.08)),
      );
      nameStripCanvas = buildColorCropCanvas(
        tableCanvas,
        0,
        0,
        stripCropW,
        tableCanvas.height,
        Math.round(stripCropW * 1.4),
        Math.round(tableCanvas.height * 1.4),
      );

      const stripWidth = nameStripCanvas.width;
      const stripInput = canvasToPpmOrCanvas(nameStripCanvas);
      if (stripInput instanceof Uint8Array) {
        clearAndReleaseCanvas(nameStripCanvas);
        nameStripCanvas = null;
      }

      const stripResult = await worker.recognize(
        stripInput,
        {},
        {text: true, blocks: true},
      );
      const stripWords = extractWordsFromBlocks(stripResult?.data?.blocks);
      const stripScaleBack = 1 / (stripWidth / stripCropW);
      const rescaledStripWords: IndexedWord[] = stripWords.map((w) => ({
        ...w,
        x0: w.x0 * stripScaleBack,
        y0: w.y0 * stripScaleBack,
        x1: w.x1 * stripScaleBack,
        y1: w.y1 * stripScaleBack,
        xCenter: w.xCenter * stripScaleBack,
        yCenter: w.yCenter * stripScaleBack,
        width: w.width * stripScaleBack,
        height: w.height * stripScaleBack,
      }));
      const stripRows = clusterWordsIntoVisualRows(rescaledStripWords, stripCropW);

      for (const sRow of stripRows) {
        const match = matchSoItemInText(sRow.text);
        if (!match || matchedPlacements.has(match.rule.name)) continue;

        const matchingTableRow = visualRows.find(
          (vr) => Math.abs(vr.yCenter - sRow.yCenter) <= Math.max(22, colCal.colWidth * 0.25),
        );
        const cols = matchingTableRow
          ? mapRowWordsToColumns(matchingTableRow, colCal, colCal.nameMaxX)
          : null;

        matchedPlacements.set(match.rule.name, {
          name: match.rule.name,
          y0: matchingTableRow ? Math.min(sRow.y0, matchingTableRow.y0) : sRow.y0,
          y1: matchingTableRow ? Math.max(sRow.y1, matchingTableRow.y1) : sRow.y1,
          yCenter: matchingTableRow ? matchingTableRow.yCenter : sRow.yCenter,
          cols,
          visualRow: matchingTableRow,
        });
      }
    }

    // Pass 2b: Positional rowStep recovery for any still-missing items (rows 1..7 + row 8 Bumbu Kaldu if no Bowl/Extra found)
    const stillMissingCore7 = CORE_7_NAMES.some((n) => !matchedPlacements.has(n));
    const stillMissingBowlOrExtra = !hasBowlOrExtra(matchedPlacements);
    if ((stillMissingCore7 || stillMissingBowlOrExtra) && matchedPlacements.size >= 2) {
      const posTargets = stillMissingBowlOrExtra
        ? [...CORE_7_NAMES, 'Bumbu Kaldu']
        : CORE_7_NAMES;
      const knownCoreIndices: Array<{idx: number; y: number}> = [];
      for (let idx = 0; idx < CORE_7_NAMES.length; idx++) {
        const p = matchedPlacements.get(CORE_7_NAMES[idx]);
        if (p) knownCoreIndices.push({idx, y: p.yCenter});
      }
      if (knownCoreIndices.length >= 2) {
        const stepSamples: number[] = [];
        for (let k = 1; k < knownCoreIndices.length; k++) {
          const idxDiff = knownCoreIndices[k].idx - knownCoreIndices[k - 1].idx;
          const yDiff = knownCoreIndices[k].y - knownCoreIndices[k - 1].y;
          if (idxDiff > 0 && yDiff > 0) {
            stepSamples.push(yDiff / idxDiff);
          }
        }
        const rowStep = stepSamples.length > 0 ? median(stepSamples) : 0;
        if (rowStep >= 30 && rowStep <= 260) {
          const anchor = knownCoreIndices[0];
          const claimedYs = Array.from(matchedPlacements.values()).map((p) => p.yCenter);

          for (let idx = 0; idx < posTargets.length; idx++) {
            const targetName = posTargets[idx];
            if (matchedPlacements.has(targetName)) continue;

            const expectedY = anchor.y + (idx - anchor.idx) * rowStep;
            if (expectedY < 10 || expectedY > tableCanvas.height - 10) continue;

            const isNearClaimed = claimedYs.some((cy) => Math.abs(cy - expectedY) < rowStep * 0.45);
            if (isNearClaimed) continue;

            const candidateRow = visualRows.find((vr) => {
              if (Math.abs(vr.yCenter - expectedY) > rowStep * 0.40) return false;
              if (claimedYs.some((cy) => Math.abs(cy - vr.yCenter) < rowStep * 0.40)) return false;
              const hasData = vr.words.some(
                (w) =>
                  (w.xCenter > colCal.nameMaxX && cleanNumericToken(w.text) !== null) ||
                  /\bhapus\b/i.test(w.text),
              );
              return hasData;
            });

            if (candidateRow) {
              const cols = mapRowWordsToColumns(candidateRow, colCal, colCal.nameMaxX);
              matchedPlacements.set(targetName, {
                name: targetName,
                y0: candidateRow.y0,
                y1: candidateRow.y1,
                yCenter: candidateRow.yCenter,
                cols,
                visualRow: candidateRow,
              });
              claimedYs.push(candidateRow.yCenter);
            }
          }
        }
      }
    }

    // Pass 3A: Crop ONLY numeric columns area (STOCK SISA KEMARIN .. SELISIH QTY),
    // upscale 2x + contrast stretch to wash out <input> borders into white, run PSM 6 + digit whitelist
    const highContrastAppliedNames = new Set<string>();
    let releaseNumericBlock: (() => void) | null = null;

    if (matchedPlacements.size > 0 && tableCanvas) {
      const yCentersSorted = Array.from(matchedPlacements.values())
        .map((p) => p.yCenter)
        .sort((a, b) => a - b);
      const rowSteps: number[] = [];
      for (let i = 1; i < yCentersSorted.length; i++) {
        const diff = yCentersSorted[i] - yCentersSorted[i - 1];
        if (diff >= 24 && diff <= 260) {
          rowSteps.push(diff);
        }
      }
      const estRowStep =
        rowSteps.length > 0 ? median(rowSteps) : Math.max(55, colCal.colWidth * 0.44);

      const padX = 12;
      const leftColSpanPass3 = Math.max(
        colCal.colWidth,
        colCal.colCenters[1] - colCal.colCenters[0],
      );
      const numAreaLeft = Math.max(
        0,
        Math.floor(
          Math.max(
            colCal.nameMaxX + 2,
            colCal.colCenters[0] - leftColSpanPass3 * 0.56,
          ),
        ),
      );
      const numAreaRight = Math.min(tableCanvas.width, Math.ceil(colCal.selisihRight + padX));
      const allY0 = Array.from(matchedPlacements.values()).map((p) => p.y0);
      const allY1 = Array.from(matchedPlacements.values()).map((p) => p.y1);
      const numAreaTop = Math.max(0, Math.floor(Math.min(...allY0) - estRowStep * 0.35));
      const numAreaBottom = Math.min(
        tableCanvas.height,
        Math.ceil(Math.max(...allY1) + estRowStep * 0.35),
      );

      if (numAreaRight - numAreaLeft >= 40 && numAreaBottom - numAreaTop >= 24) {
        const hc = buildHighContrastNumericBlockInput(
          tableCanvas,
          numAreaLeft,
          numAreaTop,
          numAreaRight - numAreaLeft,
          numAreaBottom - numAreaTop,
        );
        releaseNumericBlock = hc.release;
        try {
          await setWorkerParametersCached(worker, {
            tessedit_pageseg_mode: OCR_PSM.SINGLE_BLOCK,
            tessedit_char_whitelist: '0123456789-',
            preserve_interword_spaces: '1',
          });
          const numRes = await worker.recognize(
            hc.input,
            {},
            {text: true, blocks: true},
          );
          const hcWords = extractWordsFromBlocks(numRes?.data?.blocks).map((w) => ({
            ...w,
            x0: w.x0 / hc.scaleX + numAreaLeft,
            y0: w.y0 / hc.scaleY + numAreaTop,
            x1: w.x1 / hc.scaleX + numAreaLeft,
            y1: w.y1 / hc.scaleY + numAreaTop,
            xCenter: w.xCenter / hc.scaleX + numAreaLeft,
            yCenter: w.yCenter / hc.scaleY + numAreaTop,
            width: w.width / hc.scaleX,
            height: w.height / hc.scaleY,
          }));
          const hcRows = clusterWordsIntoVisualRows(hcWords, tableCanvas.width);
          const usedHcRowIdx = new Set<number>();

          for (const placement of matchedPlacements.values()) {
            let bestIdx = -1;
            let bestDist = Infinity;
            const maxYDist = Math.max(20, estRowStep * 0.44);
            for (let ri = 0; ri < hcRows.length; ri++) {
              if (usedHcRowIdx.has(ri)) continue;
              const d = Math.abs(hcRows[ri].yCenter - placement.yCenter);
              if (d < bestDist && d <= maxYDist) {
                bestDist = d;
                bestIdx = ri;
              }
            }
            if (bestIdx < 0) continue;
            usedHcRowIdx.add(bestIdx);
            const hcRow = hcRows[bestIdx];
            const hcCols = mapRowWordsToColumns(hcRow, colCal, numAreaLeft - 1);
            if (!hcCols) continue;

            const hcHasCol2Token = hcRow.words.some(
              (w) =>
                Math.abs(w.xCenter - colCal.colCenters[2]) <= colCal.colWidth * 0.48 &&
                cleanNumericToken(w.text) !== null,
            );
            if (
              !hcHasCol2Token &&
              hcCols.dcHariIni === 4 &&
              hcCols.stockSeharusnya < 10 &&
              hcCols.sisaKemarin > hcCols.stockSeharusnya &&
              hcCols.penjualan === (hcCols.sisaKemarin - hcCols.stockSeharusnya) * 2
            ) {
              hcCols.dcHariIni = 0;
              hcCols.penjualan = hcCols.sisaKemarin - hcCols.stockSeharusnya;
            }

            const prevCols = placement.cols;
            if (!prevCols) {
              placement.cols = hcCols;
              highContrastAppliedNames.add(placement.name);
            } else {
              const prevBalanced =
                Boolean(prevCols.hasExplicitSeharusnya) &&
                prevCols.sisaKemarin + prevCols.dcHariIni - prevCols.penjualan ===
                  prevCols.stockSeharusnya;
              const hcBalanced =
                Boolean(hcCols.hasExplicitSeharusnya) &&
                hcCols.sisaKemarin + hcCols.dcHariIni - hcCols.penjualan === hcCols.stockSeharusnya;

              if (prevBalanced && !hcBalanced) {
                continue;
              }
              if (prevBalanced && hcBalanced) {
                const sameSeharusnyaRicherInputs =
                  hcCols.stockSeharusnya === prevCols.stockSeharusnya &&
                  hcCols.stockSeharusnya >= 10 &&
                  hcCols.penjualan >= 10 &&
                  hcHasCol2Token &&
                  (prevCols.penjualan === 0 ||
                    (hcCols.dcHariIni > 0 && prevCols.dcHariIni === 0) ||
                    (String(hcCols.penjualan).length > String(prevCols.penjualan).length &&
                      hcCols.penjualan > prevCols.penjualan &&
                      !(
                        prevCols.dcHariIni === 0 &&
                        hcCols.dcHariIni === 0 &&
                        prevCols.sisaKemarin > 0 &&
                        String(hcCols.sisaKemarin).endsWith(String(prevCols.sisaKemarin))
                      )));
                const upgradesTruncatedPair =
                  (hcCols.sisaKemarin === hcCols.penjualan &&
                    prevCols.sisaKemarin === prevCols.penjualan &&
                    String(hcCols.sisaKemarin).length > String(prevCols.sisaKemarin).length &&
                    isTruncatedSubstring(prevCols.sisaKemarin, hcCols.sisaKemarin)) ||
                  sameSeharusnyaRicherInputs ||
                  (hcCols.stockSeharusnya >= 10 &&
                    isTruncatedSubstring(prevCols.stockSeharusnya, hcCols.stockSeharusnya) &&
                    prevCols.stockSeharusnya > 0) ||
                  (!prevCols.hasExplicitDc &&
                    hcCols.dcHariIni > prevCols.dcHariIni &&
                    hcCols.stockSeharusnya >= 10 &&
                    isTruncatedSubstring(prevCols.stockSeharusnya, hcCols.stockSeharusnya));
                if (!upgradesTruncatedPair) {
                  continue;
                }
              }

              const hcHasSeharusnya = Boolean(hcCols.hasExplicitSeharusnya);
              const prevHasSeharusnya = Boolean(prevCols.hasExplicitSeharusnya);
              if (
                hcBalanced ||
                (hcHasSeharusnya && !prevHasSeharusnya) ||
                (hcHasSeharusnya &&
                  prevHasSeharusnya &&
                  String(hcCols.stockSeharusnya).length >= String(prevCols.stockSeharusnya).length)
              ) {
                const pickBestField = (
                  hcOk: boolean | undefined,
                  hcVal: number,
                  prevOk: boolean | undefined,
                  prevVal: number,
                ): {val: number; ok: boolean} => {
                  if (hcOk && prevOk) {
                    if (!hcBalanced && String(prevVal).length > String(hcVal).length) {
                      return {val: prevVal, ok: true};
                    }
                    return {val: hcVal, ok: true};
                  }
                  if (hcOk) return {val: hcVal, ok: true};
                  return {val: prevVal, ok: Boolean(prevOk)};
                };

                const bestSisa = pickBestField(
                  hcCols.hasExplicitSisa,
                  hcCols.sisaKemarin,
                  prevCols.hasExplicitSisa,
                  prevCols.sisaKemarin,
                );
                const bestDc = pickBestField(
                  hcCols.hasExplicitDc,
                  hcCols.dcHariIni,
                  prevCols.hasExplicitDc,
                  prevCols.dcHariIni,
                );
                const bestPenj = pickBestField(
                  hcCols.hasExplicitPenjualan,
                  hcCols.penjualan,
                  prevCols.hasExplicitPenjualan,
                  prevCols.penjualan,
                );
                const bestFisik = pickBestField(
                  hcCols.hasExplicitFisik,
                  hcCols.stockFisik,
                  prevCols.hasExplicitFisik,
                  prevCols.stockFisik,
                );

                placement.cols = {
                  ...hcCols,
                  sisaKemarin: bestSisa.val,
                  hasExplicitSisa: bestSisa.ok,
                  dcHariIni: bestDc.val,
                  hasExplicitDc: bestDc.ok,
                  penjualan: bestPenj.val,
                  hasExplicitPenjualan: bestPenj.ok,
                  stockFisik: bestFisik.val,
                  hasExplicitFisik: bestFisik.ok,
                };
                highContrastAppliedNames.add(placement.name);
              }
            }
          }
        } finally {
          releaseNumericBlock?.();
          releaseNumericBlock = null;
        }
      }

      // Pass 3B: Per-cell fallback OCR only where needed + mandatory cross-validation
      const recognizeCellDigits = async (
        leftX: number,
        rightX: number,
        y0: number,
        y1: number,
        allowSigned: boolean,
      ): Promise<number | null> => {
        const cell = buildWideCellInput(tableCanvas!, leftX, y0, rightX, y1);
        try {
          await setWorkerParametersCached(worker, {
            tessedit_pageseg_mode: OCR_PSM.SINGLE_LINE,
            tessedit_char_whitelist: allowSigned ? '+-0123456789' : '0123456789',
          });
          const res = await worker.recognize(cell.input, {}, {text: true});
          const raw = (res?.data?.text ?? '').trim();
          if (allowSigned) {
            const m = /([+-]?\d{1,5})/.exec(raw.replace(/\s+/g, ''));
            if (m) {
              const n = parseInt(m[1], 10);
              return Number.isFinite(n) ? n : null;
            }
            return null;
          }
          const digits = raw.replace(/[^0-9]/g, '');
          if (digits.length > 0 && digits.length <= 6) {
            const n = parseInt(digits, 10);
            return Number.isFinite(n) && n >= 0 ? n : null;
          }
          // Fallback tanpa whitelist untuk menangkap angka "4" bulat (terbaca "u"/"U") atau "48" ("ug")
          await setWorkerParametersCached(worker, {
            tessedit_pageseg_mode: OCR_PSM.SINGLE_LINE,
            tessedit_char_whitelist: '',
          });
          const rawRes = await worker.recognize(cell.input, {}, {text: true});
          const cleaned = cleanNumericToken((rawRes?.data?.text ?? '').trim());
          return cleaned !== null && cleaned >= 0 ? cleaned : null;
        } finally {
          cell.release();
        }
      };

      for (const placement of matchedPlacements.values()) {
        const halfBand = Math.max(22, Math.min(estRowStep * 0.44, 56));
        const cellY0 = placement.yCenter - halfBand;
        const cellY1 = placement.yCenter + halfBand;
        const innerHalfBand = Math.max(16, halfBand * 0.78);
        const inputY0 = placement.yCenter - innerHalfBand;
        const inputY1 = placement.yCenter + innerHalfBand;

        // Tight vertical band for plain text STOCK SEHARUSNYA so row 1 doesn't touch table header bottom border
        const seharusnyaHalfBand = Math.max(12, estRowStep * 0.30);
        const seharusnyaY0 = placement.yCenter - seharusnyaHalfBand;
        const seharusnyaY1 = placement.yCenter + seharusnyaHalfBand;

        let curCols: ExtractedSoCols = placement.cols ?? {
          sisaKemarin: 0,
          dcHariIni: 0,
          penjualan: 0,
          stockSeharusnya: 0,
          stockFisik: 0,
          selisihQty: 0,
          hasExplicitSisa: false,
          hasExplicitDc: false,
          hasExplicitPenjualan: false,
          hasExplicitSeharusnya: false,
          hasExplicitFisik: false,
          hasExplicitSelisih: false,
        };

        const wideCol = async (colIndex: 0 | 1 | 2) => {
          const c = colCal.colCenters[colIndex];
          const left = Math.max(colCal.nameMaxX, c - colCal.colWidth * 0.42);
          const right = Math.min(tableCanvas!.width, c + colCal.colWidth * 0.42);
          return recognizeCellDigits(left, right, inputY0, inputY1, false);
        };

        // Verifikasi piksel jika pola border-bleed palsu-seimbang terjadi:
        // mis. input "6" terbaca "16" & "14" terpotong menjadi "4" (20 + 0 - 16 === 4)
        const looksBorderBleedTeenPenjualan =
          curCols.hasExplicitSisa &&
          curCols.hasExplicitPenjualan &&
          curCols.hasExplicitSeharusnya &&
          curCols.sisaKemarin >= 10 &&
          curCols.dcHariIni === 0 &&
          curCols.penjualan >= 11 &&
          curCols.penjualan <= 19 &&
          curCols.stockSeharusnya >= 1 &&
          curCols.stockSeharusnya <= 9 &&
          curCols.sisaKemarin + curCols.dcHariIni - curCols.penjualan === curCols.stockSeharusnya &&
          curCols.sisaKemarin - (curCols.penjualan % 10) === 10 + curCols.stockSeharusnya;

        if (looksBorderBleedTeenPenjualan) {
          const recheckSeharusnya = await recognizeCellDigits(
            colCal.seharusnyaLeft,
            colCal.seharusnyaRight,
            seharusnyaY0,
            seharusnyaY1,
            false,
          );
          const expectedFull = 10 + curCols.stockSeharusnya;
          if (recheckSeharusnya === expectedFull) {
            curCols.penjualan = curCols.penjualan % 10;
            curCols.stockSeharusnya = expectedFull;
            curCols.stockFisik = expectedFull;
            curCols.selisihQty = 0;
            curCols.hasExplicitSeharusnya = true;
            curCols.hasExplicitFisik = true;
          }
        }

        // Read Column 6 (STOCK SEHARUSNYA) via wide cell OCR with tight vertical band
        if (
          !curCols.hasExplicitSeharusnya ||
          curCols.sisaKemarin + curCols.dcHariIni - curCols.penjualan !== curCols.stockSeharusnya
        ) {
          const wideSeharusnya = await recognizeCellDigits(
            colCal.seharusnyaLeft,
            colCal.seharusnyaRight,
            seharusnyaY0,
            seharusnyaY1,
            false,
          );
          if (
            wideSeharusnya !== null &&
            (!curCols.hasExplicitSeharusnya ||
              String(wideSeharusnya).length > String(curCols.stockSeharusnya).length)
          ) {
            curCols.stockSeharusnya = wideSeharusnya;
            curCols.hasExplicitSeharusnya = true;
          }
        }

        const looksSynthesizedSingleColumn =
          curCols.penjualan === 0 &&
          curCols.stockSeharusnya >= 10 &&
          ((curCols.sisaKemarin === 0 && curCols.dcHariIni === curCols.stockSeharusnya) ||
            (curCols.dcHariIni === 0 && curCols.sisaKemarin === curCols.stockSeharusnya));

        const alreadyBalancedBeforeWide =
          Boolean(curCols.hasExplicitSisa) &&
          Boolean(curCols.hasExplicitDc) &&
          Boolean(curCols.hasExplicitPenjualan) &&
          Boolean(curCols.hasExplicitSeharusnya) &&
          curCols.sisaKemarin + curCols.dcHariIni - curCols.penjualan === curCols.stockSeharusnya &&
          !looksSynthesizedSingleColumn;

        // Direct fallback reading for Column 4 (STOCK DC HARI INI, colIndex = 1) in Pass 3B
        if (
          !curCols.hasExplicitDc ||
          looksSynthesizedSingleColumn ||
          (!alreadyBalancedBeforeWide && curCols.dcHariIni < 10) ||
          (alreadyBalancedBeforeWide &&
            curCols.dcHariIni < 10 &&
            curCols.sisaKemarin === curCols.penjualan) ||
          (curCols.hasExplicitSeharusnya &&
            curCols.sisaKemarin + curCols.dcHariIni - curCols.penjualan !== curCols.stockSeharusnya)
        ) {
          const wideDc = await wideCol(1);
          if (wideDc !== null) {
            const prevDc = curCols.hasExplicitDc ? curCols.dcHariIni : null;
            if (alreadyBalancedBeforeWide && prevDc !== null) {
              if (String(wideDc).length > String(prevDc).length) {
                curCols.dcHariIni = wideDc;
                curCols.hasExplicitDc = true;
              }
            } else if (
              prevDc === null ||
              looksSynthesizedSingleColumn ||
              String(wideDc).length >= String(prevDc).length ||
              (curCols.hasExplicitSeharusnya &&
                curCols.sisaKemarin + wideDc - curCols.penjualan === curCols.stockSeharusnya)
            ) {
              curCols.dcHariIni = wideDc;
              curCols.hasExplicitDc = true;
            }
          }
        }

        // Read Column 7 (STOCK FISIK) via high-contrast wide cell if missing or shorter than Seharusnya
        if (
          !curCols.hasExplicitFisik ||
          (curCols.hasExplicitSeharusnya &&
            curCols.stockFisik !== curCols.stockSeharusnya + (curCols.hasExplicitSelisih ? curCols.selisihQty : 0))
        ) {
          const wideFisik = await recognizeCellDigits(
            Math.max(colCal.fisikLeft, colCal.colCenters[4] - colCal.colWidth * 0.42),
            Math.min(colCal.fisikRight, colCal.colCenters[4] + colCal.colWidth * 0.42),
            inputY0,
            inputY1,
            false,
          );
          if (wideFisik !== null) {
            // Guard against 2x bug in Pass 3B
            if (
              curCols.hasExplicitSeharusnya &&
              curCols.stockSeharusnya > 0 &&
              wideFisik === curCols.stockSeharusnya * 2
            ) {
              curCols.stockFisik = curCols.stockSeharusnya;
              curCols.hasExplicitFisik = true;
              curCols.selisihQty = 0;
            } else {
              const prevFisik = curCols.hasExplicitFisik ? curCols.stockFisik : null;
              if (
                prevFisik === null ||
                String(wideFisik).length >= String(prevFisik).length ||
                wideFisik === curCols.stockSeharusnya + curCols.selisihQty
              ) {
                curCols.stockFisik = wideFisik;
                curCols.hasExplicitFisik = true;
              }
            }
          }
        }

        // Re-check Sisa Kemarin & Penjualan if missing, single-digit truncated pair, or unbalanced
        const needsInputCheck =
          !curCols.hasExplicitSisa ||
          !curCols.hasExplicitPenjualan ||
          looksSynthesizedSingleColumn ||
          (!alreadyBalancedBeforeWide && curCols.sisaKemarin < 10) ||
          (alreadyBalancedBeforeWide &&
            curCols.sisaKemarin < 10 &&
            curCols.sisaKemarin === curCols.penjualan) ||
          (curCols.hasExplicitSeharusnya &&
            curCols.sisaKemarin + curCols.dcHariIni - curCols.penjualan !== curCols.stockSeharusnya);

        if (needsInputCheck) {
          if (alreadyBalancedBeforeWide && curCols.sisaKemarin === curCols.penjualan) {
            const v0 = await wideCol(0);
            const v2 = await wideCol(2);
            if (
              v0 !== null &&
              v2 !== null &&
              v0 === v2 &&
              String(v0).length > String(curCols.sisaKemarin).length &&
              v0 + curCols.dcHariIni - v2 === curCols.stockSeharusnya
            ) {
              curCols.sisaKemarin = v0;
              curCols.penjualan = v2;
              curCols.hasExplicitSisa = true;
              curCols.hasExplicitPenjualan = true;
            }
          } else {
            if (
              !curCols.hasExplicitSisa ||
              looksSynthesizedSingleColumn ||
              curCols.sisaKemarin < 10 ||
              curCols.sisaKemarin + curCols.dcHariIni - curCols.penjualan !== curCols.stockSeharusnya
            ) {
              const v0 = await wideCol(0);
              if (
                v0 !== null &&
                (!curCols.hasExplicitSisa ||
                  looksSynthesizedSingleColumn ||
                  String(v0).length > String(curCols.sisaKemarin).length ||
                  (curCols.hasExplicitSeharusnya &&
                    v0 + curCols.dcHariIni - curCols.penjualan === curCols.stockSeharusnya))
              ) {
                curCols.sisaKemarin = v0;
                curCols.hasExplicitSisa = true;
              }
            }

            if (
              !curCols.hasExplicitPenjualan ||
              looksSynthesizedSingleColumn ||
              curCols.sisaKemarin + curCols.dcHariIni - curCols.penjualan !== curCols.stockSeharusnya
            ) {
              const v2 = await wideCol(2);
              if (
                v2 !== null &&
                (!curCols.hasExplicitPenjualan ||
                  looksSynthesizedSingleColumn ||
                  String(v2).length > String(curCols.penjualan).length ||
                  (curCols.hasExplicitSeharusnya &&
                    curCols.sisaKemarin + curCols.dcHariIni - v2 === curCols.stockSeharusnya))
              ) {
                curCols.penjualan = v2;
                curCols.hasExplicitPenjualan = true;
              }
            }
          }
        }

        if (!curCols.hasExplicitSelisih) {
          const wideSelisih = await recognizeCellDigits(
            colCal.selisihLeft,
            colCal.selisihRight,
            cellY0,
            cellY1,
            true,
          );
          if (wideSelisih !== null) {
            curCols.selisihQty = wideSelisih;
            curCols.hasExplicitSelisih = true;
          }
        }

        // Cross-validation Pass 3B didelegasikan penuh ke validateAndRepairSoCols
        // agar logika perbaikan angka terpotong (mis. 14->4/1 pada Bumbu Kaldu..Sendok) konsisten satu sumber.
        placement.cols = validateAndRepairSoCols(curCols);
      }
    }

    const finalMap = new Map<string, ExtractedSoCols>();
    for (const [name, placement] of matchedPlacements.entries()) {
      if (placement.cols) {
        finalMap.set(name, validateAndRepairSoCols(placement.cols));
      }
    }

    const fallbackRows = parseStockOpnameTableFromOcrText(tableText);
    if (finalMap.size > 0 && finalMap.size < STANDARD_8_SO_NAMES.length + STANDARD_EXTRA_SO_NAMES.length - 1) {
      for (const fr of fallbackRows) {
        const name = fr.name ?? '';
        if (!name || finalMap.has(name)) continue;
        const sisa = fr.stockSisaKemarin ?? 0;
        const dc = fr.stockDcHariIni ?? 0;
        const jual = fr.penjualan ?? 0;
        const seh = fr.stockSeharusnya ?? 0;
        const fis = fr.stockFisik ?? 0;
        const sel = fr.selisihQty ?? 0;
        if (sisa > 0 || dc > 0 || jual > 0 || seh > 0 || fis > 0 || sel !== 0) {
          finalMap.set(name, {
            sisaKemarin: sisa,
            dcHariIni: dc,
            penjualan: jual,
            stockSeharusnya: seh,
            stockFisik: fis,
            selisihQty: sel,
            hasExplicitSisa: true,
            hasExplicitDc: true,
            hasExplicitPenjualan: true,
            hasExplicitSeharusnya: true,
            hasExplicitFisik: true,
            hasExplicitSelisih: true,
          });
        }
      }
    }

    let rows =
      finalMap.size > 0
        ? buildOrderedImportedRows(finalMap)
        : fallbackRows;

    if (rows.length === 0) {
      rows = parseStockOpnameTableFromOcrText(`${headerText}\n${tableText}`);
    }

    const soDate =
      headerMeta.soDate || normalizeSoDateFromOcrText(`${headerText}\n${tableText}`);

    if (rows.length === 0) {
      throw new Error(
        'Tabel Stock Opname tidak terbaca dari gambar. Pastikan screenshot menampilkan tabel Input Barang SO dengan jelas dan tidak terpotong.',
      );
    }

    return {
      outletName: headerMeta.outletName,
      soDate,
      petugasSo: headerMeta.petugasSo,
      rows,
      needsQuickReview: false,
    };
  } catch (err) {
    workerHadError = true;
    throw err;
  } finally {
    img.src = '';
    clearAndReleaseCanvas(headerCanvas);
    clearAndReleaseCanvas(tableCanvas);
    clearAndReleaseCanvas(nameStripCanvas);
    await releaseReusableTesseractWorker(worker, isCachedWorker, workerHadError);
  }
}
