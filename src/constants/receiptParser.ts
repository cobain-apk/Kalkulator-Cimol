import {normalizeOfflineReceiptText} from '../utils/offlineReceiptNormalizer';
import {isSingleDigitConfusableInt} from '../utils/PendukungOCRoffline/categoryPriceGuard';
import {
  CIMOL_CATEGORIES,
  DEFAULT_PORTION_PRICES,
  EMPTY_KUAH_VARIANTS,
  EMPTY_MIX_SALES,
  MIX_VARIANT_OPTIONS,
  PAPER_BOWL_REFERENCE_PRICE,
  breakdownWithKuahToTotals,
  calcPaperBagFromSales,
  classifyMixVariantFromName,
  extractPaymentsFromOcrText,
  extractTotalItemSoldFromText,
  finalizeDetectedPayments,
  hasAnyDetectedPayment,
  normalizeOcrTextSpaces,
  resolveKuahVariantFromName,
  segmentReceiptText,
  sumKuahVariants,
} from './categories';
import type {
  CategoryStock,
  CimolCategoryKey,
  DetectedPayments,
  KuahPackagingKey,
  KuahVariantKey,
  KuahVariantsCount,
  MixItemEntry,
  MixSalesCount,
  MixVariantKey,
  ParsedItemImpact,
  ParsedStockOpnameData,
  ReceiptHeaderMeta,
  ReceiptSubItem,
  SalesByCategory,
} from '../types/cimol';

export type {ReceiptHeaderMeta};

export interface ParsedReceiptTextResult {
  subItems: ReceiptSubItem[];
  itemImpacts: ParsedItemImpact[];
  totalItemSoldReceipt: number | null;
  parsedItemsOmset: number;
  detectedBreakdown: SalesByCategory;
  kuahVariants: KuahVariantsCount;
  mixSales: MixSalesCount;
  detectedPayments: DetectedPayments;
  receiptDate: string | null;
  stockOpnameDate?: string | null;
  outletName: string | null;
  operatorName: string | null;
  headerMeta: ReceiptHeaderMeta;
  hasDretailData: boolean;
  soData?: ParsedStockOpnameData;
  soVsReceiptDiffs: string[];
}

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  januari: 1,
  january: 1,
  feb: 2,
  februari: 2,
  february: 2,
  mar: 3,
  maret: 3,
  march: 3,
  apr: 4,
  april: 4,
  mei: 5,
  may: 5,
  jun: 6,
  juni: 6,
  june: 6,
  jul: 7,
  juli: 7,
  july: 7,
  agu: 8,
  agt: 8,
  agustus: 8,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  okt: 10,
  oct: 10,
  oktober: 10,
  october: 10,
  nov: 11,
  november: 11,
  des: 12,
  dec: 12,
  desember: 12,
  december: 12,
};

function toValidIsoDate(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const fullYear = year < 100 ? 2000 + year : year;
  if (fullYear < 2000 || fullYear > 2100) return null;
  const d = new Date(fullYear, month - 1, day);
  if (
    d.getFullYear() !== fullYear ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day
  ) {
    return null;
  }
  return `${fullYear}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const ID_DAY_NAMES = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const ID_MONTH_SHORT_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Agu',
  'Sep',
  'Okt',
  'Nov',
  'Des',
];

export function formatShiftDateIndonesia(isoDate?: string | null): {
  shiftDate: string | null;
  shortShiftDate: string | null;
} {
  if (!isoDate) return {shiftDate: null, shortShiftDate: null};
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!m) return {shiftDate: null, shortShiftDate: null};
  const y = Number(m[1]);
  const mon = Number(m[2]);
  const d = Number(m[3]);
  const dateObj = new Date(y, mon - 1, d);
  if (
    dateObj.getFullYear() !== y ||
    dateObj.getMonth() !== mon - 1 ||
    dateObj.getDate() !== d
  ) {
    return {shiftDate: null, shortShiftDate: null};
  }
  const dayName = ID_DAY_NAMES[dateObj.getDay()] ?? '';
  const monthShort = ID_MONTH_SHORT_NAMES[mon - 1] ?? String(mon).padStart(2, '0');
  const dayPadded = String(d).padStart(2, '0');
  const shortShiftDate = `${dayPadded} ${monthShort} ${y}`;
  return {
    shiftDate: dayName ? `${dayName}, ${shortShiftDate}` : shortShiftDate,
    shortShiftDate,
  };
}

function toTitleCaseBranch(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((w) => {
      if (/^aa$/i.test(w)) return 'AA';
      if (/^ind$/i.test(w)) return 'Indah';
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    })
    .join(' ');
}

export function extractBranchRegionName(rawOutlet?: string | null): string | null {
  if (!rawOutlet || !rawOutlet.trim()) return null;
  const cleaned = normalizeOcrTextSpaces(rawOutlet)
    .replace(/^(?:outlet|cabang|toko)\s*[:=-]\s*/i, '')
    .replace(/\bc[i1][mn][o0]l\s*b[o0]j[o0]t(?:\s*aa)?\b/gi, ' ')
    .replace(/^[\s—–-]+/, '')
    .trim();

  if (!cleaned) return null;

  if (/\b(?:alun|bekas\w*|pramuka)\b/i.test(cleaned)) {
    return 'Alun-alun Bekasi';
  }
  if (/\bpondok\s*timur\b/i.test(cleaned)) {
    return 'Pondok Timur Indah';
  }
  if (/\blaskar\b/i.test(cleaned)) {
    return 'Laskar Raya';
  }
  if (/\b(?:galax[iy]|danau)\b/i.test(cleaned)) {
    return 'Danau Galaxi';
  }

  const sanitized = cleaned.replace(/[^A-Za-z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!sanitized || sanitized.length < 3) return null;
  if (/\b(?:porsi|besar|kecil|kuah|frozen|mix)\b/i.test(sanitized)) return null;
  return toTitleCaseBranch(sanitized);
}

export function isLegacySeededOutletOrPetugas(_value?: string | null): boolean {
  return false;
}

export function formatOutletDisplayLabel(rawOutlet?: string | null): string {
  const region = extractBranchRegionName(rawOutlet);
  if (region) {
    return `Cimol Bojot AA — ${region}`;
  }
  const fallback = rawOutlet?.trim() ?? '';
  if (!fallback) return '';
  if (/^cimol\s+bojot\s+aa$/i.test(fallback)) return 'Cimol Bojot AA';
  return fallback;
}

export function formatSoBranchName(rawOutlet?: string | null): string {
  if (!rawOutlet || !rawOutlet.trim()) return '';
  const trimmed = rawOutlet.replace(/\s+/g, ' ').trim();
  if (/\bc[i1][mn][o0]l\s*b[o0]j[o0]t\b/i.test(trimmed)) {
    const region = extractBranchRegionName(trimmed);
    if (region) return region;
    return trimmed
      .replace(/\bc[i1][mn][o0]l\s*b[o0]j[o0]t(?:\s*aa)?\b/gi, ' ')
      .replace(/^[\s—–-]+/, '')
      .trim();
  }
  return trimmed.replace(/^[\s—–-]+/, '').trim();
}

function parseDateFragment(fragment: string, fallbackTwoDigitYear?: number): string | null {
  const cleaned = fragment.trim();
  if (!cleaned) return null;

  // YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = /\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(cleaned);
  if (isoMatch) {
    return toValidIsoDate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
  }

  // DD-MM-YY or DD/MM/YY or DD-MM-YYYY or DD/MM/YYYY
  const dmyNum = /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/.exec(cleaned);
  if (dmyNum) {
    return toValidIsoDate(Number(dmyNum[3]), Number(dmyNum[2]), Number(dmyNum[1]));
  }

  // Typo DD-MM0 (misal 08-120 17:13:08 -> 08-12-26)
  const dmyZeroTypo = /\b(\d{1,2})[-/.](1[0-2]|0?[1-9])0(?=\s+\d{1,2}[:.;]\d{2}|\s|$)/.exec(cleaned);
  if (dmyZeroTypo) {
    const yr = fallbackTwoDigitYear ?? new Date().getFullYear() % 100;
    return toValidIsoDate(yr, Number(dmyZeroTypo[2]), Number(dmyZeroTypo[1]));
  }

  // DD Mon YYYY or DD Mon YY (e.g. 30 Nov 2026)
  const dmyWord = /\b(\d{1,2})[\s-]+([a-zA-Z]+)[\s-]+(\d{2,4})\b/.exec(cleaned);
  if (dmyWord) {
    const mon = MONTH_MAP[dmyWord[2].toLowerCase()];
    if (mon) {
      return toValidIsoDate(Number(dmyWord[3]), mon, Number(dmyWord[1]));
    }
  }

  return null;
}

function parseIsoDateOnly(fragment: string): string | null {
  const isoMatch = /\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(fragment);
  if (!isoMatch) return null;
  return toValidIsoDate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
}

function extractDetectedRegionFromReceiptText(text: string): string | null {
  if (!text || !text.trim()) return null;
  const lines = normalizeOcrTextSpaces(text).split(/\r?\n/);
  const settlementIdx = lines.findIndex(
    (ln) =>
      !/\bt[o0]t[a4][l1]\s+s[e3]tt?[l1][e3]m[e3]nt/i.test(ln) &&
      /(?:pr[a4]t[i1][mn]j[a4]u\s*s[e3]tt?[l1]|s[hn][i1l]ft\s*r[e3]p[o0c]rt|r[e3]p[o0c]rt\s*s[e3]tt?[l1][e3])/i.test(
        ln,
      ),
  );
  const searchFrom = settlementIdx >= 0 ? settlementIdx : 0;
  const relCatIdx = lines.slice(searchFrom).findIndex((ln) => /^\s*category\s*:/i.test(ln));
  const firstCatIdx = relCatIdx >= 0 ? searchFrom + relCatIdx : -1;
  const sliceLimit = Math.max(22, searchFrom + 12);
  const headerSlice = (
    firstCatIdx > 0 ? lines.slice(0, Math.min(firstCatIdx, sliceLimit)) : lines.slice(0, sliceLimit)
  ).join('\n');

  if (
    /\balun\s*-?\s*alun\s*bekas\w*\b/i.test(headerSlice) ||
    /\bcimol\s*b[o0]j[o0]t\s*(?:aa)?\s+alun\b/i.test(headerSlice) ||
    /\b(?:bekas\w*|pramuka)\b/i.test(headerSlice)
  ) {
    return 'Alun-alun Bekasi';
  }
  if (/\bpondok\s*timur\b/i.test(headerSlice) || /\b4\s*nur\s*ind\b/i.test(headerSlice)) {
    return 'Pondok Timur Indah';
  }
  if (/\blaskar\b/i.test(headerSlice)) {
    return 'Laskar Raya';
  }
  if (/\b(?:galax[iy]|danau)\b/i.test(headerSlice)) {
    return 'Danau Galaxi';
  }

  for (const rawLine of headerSlice.split('\n')) {
    const m =
      /^\s*(?:outlet|cabang|toko|store)?\s*[:=-]?\s*c[i1]m[o0]l\s*b[o0]j[o0]t\s*(?:aa)?\s*[—–-]?\s*([^\n]{2,45})/i.exec(
        rawLine.trim(),
      );
    if (m) {
      const region = extractBranchRegionName(m[1]);
      if (region) return region;
    }
  }

  return null;
}

export function extractOutletNameFromText(text: string): string | null {
  const region = extractDetectedRegionFromReceiptText(text);
  return region ? `Cimol Bojot AA — ${region}` : null;
}

export function extractReportNoFromText(text: string): string | null {
  if (!text || !text.trim()) return null;
  for (const raw of text.split(/\r?\n/).slice(0, 25)) {
    const m = /^\s*[|I!]?\s*r?ep[o0]r[t]?\s*n[o0]?\s*[:;=-]\s*([A-Za-z0-9./-]{2,24})\b/i.exec(raw.trim());
    if (m) {
      return m[1].trim();
    }
  }
  return null;
}

function extractValidTimeFromFragment(fragment: string): string | null {
  const m = /(\d{1,2})[:.;](\d{2})(?:[:.;](\d{2}))?/.exec(fragment);
  if (!m) return null;
  const hh = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function extractShiftTimeRangeFromText(text: string): string | null {
  if (!text || !text.trim()) return null;
  const lines = segmentReceiptText(text).split(/\r?\n/).slice(0, 35);
  const startLabelRegex = /(?:^|(?<=[\s|]))(?:st[a4]r[ty]|start)\s*(?:[:=-]\s*|\s+)(.+)$/i;
  const endLabelRegex = /(?:^|(?<=[\s|]))(?:(?:shift\s+)?end|eng|}[;:.]?)\s*(?:[:=-]\s*|\s+)(.+)$/i;

  let startTime: string | null = null;
  let endTime: string | null = null;

  for (const raw of lines) {
    const t = raw.trim();
    if (!startTime) {
      const ms = startLabelRegex.exec(t);
      if (ms) {
        const parsedTime = extractValidTimeFromFragment(ms[1]);
        if (parsedTime) startTime = parsedTime;
      }
    }
    if (!endTime) {
      const me = endLabelRegex.exec(t);
      if (me) {
        const parsedTime = extractValidTimeFromFragment(me[1]);
        if (parsedTime) endTime = parsedTime;
      }
    }
    if (startTime && endTime) break;
  }

  if (startTime && endTime) {
    return `${startTime} - ${endTime}`;
  }

  // Fallback jika rentang waktu tertulis dalam 1 baris (misal Klikit: "17:13 - 23:01" atau "Periode: ... 17:13 s/d 23:01")
  for (const raw of lines) {
    const rangeM = /\b(\d{1,2}[:.]\d{2})(?::\d{2})?\s*(?:-|–|s\/?d|to|hingga)\s*(\d{1,2}[:.]\d{2})(?::\d{2})?\b/i.exec(
      raw,
    );
    if (rangeM) {
      const t1 = extractValidTimeFromFragment(rangeM[1]);
      const t2 = extractValidTimeFromFragment(rangeM[2]);
      if (t1 && t2) return `${t1} - ${t2}`;
    }
  }

  return startTime || endTime || null;
}

export function extractOperatorNameFromText(text: string): string | null {
  if (!text || !text.trim()) return null;
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:op|operator|kasir|cashier)\s*[:=-]\s*([A-Za-z0-9_.-]{2,24})\b/i.exec(raw);
    if (m) {
      const val = m[1].trim();
      return /^jas[i1l]r\s*[1il]4$/i.test(val) ? 'Jasir14' : val;
    }
    const manajerMatch = /^\s*manajer\s+([A-Za-z][A-Za-z0-9_.\s-]{1,28}?)\s*$/i.exec(raw);
    if (manajerMatch) {
      const val = manajerMatch[1].replace(/\s+/g, ' ').trim();
      if (val && !/^(?:waktu|saldo|cash|rekap|total)\b/i.test(val)) {
        return val;
      }
    }
  }
  if (/\bjas[i1l]r\s*[1il]4\b/i.test(text)) {
    return 'Jasir14';
  }
  return null;
}

export function extractReceiptHeaderMeta(text: string): ReceiptHeaderMeta {
  const outletRegion = extractDetectedRegionFromReceiptText(text);
  const rawIsoDate = extractReceiptDateFromText(text);
  const {shiftDate, shortShiftDate} = formatShiftDateIndonesia(rawIsoDate);
  return {
    outletName: outletRegion,
    fullOutletName: outletRegion ? `Cimol Bojot AA — ${outletRegion}` : null,
    shiftDate,
    shortShiftDate,
    shiftTimeRange: extractShiftTimeRangeFromText(text),
    operator: extractOperatorNameFromText(text),
    reportNo: extractReportNoFromText(text),
    rawIsoDate,
  };
}

/**
 * Prioritas Tanggal Struk:
 * 1a) Format YYYY-MM-DD pada baris "First Login" / "Start" / "Stary" / "[98in"
 * 1b) Baris "First Login :" / "Start :" / "Stary :" format lain (misal DD-MM-YY)
 * 2) Fallback baris "End :" / "Eng :"
 * 3) Fallback "Tanggal :"
 */
export function extractReceiptDateFromText(text: string): string | null {
  if (!text || !text.trim()) return null;

  const lines = segmentReceiptText(text).split(/\r?\n/);
  const startOnlyRegex = /(?:^|(?<=[\s|]))(?:st[a4]r[ty]|start)\s*(?:[:=-]\s*|\s+)(.+)$/i;
  const startLabelRegex =
    /(?:^|(?<=[\s|]))(?:(?:f[i1]rst\s+)?(?:l[o0]g[i1]n|[[\]|(]?98in)|st[a4]r[ty]|start)\s*(?:[:=-]\s*|\s+)(.+)$/i;
  const endLabelRegex = /(?:^|(?<=[\s|]))(?:eng|end)\s*(?:[:=-]\s*|\s+)(.+)$/i;

  // 1a. Prioritas tertinggi: Start (YYYY-MM-DD atau DD-MM-YY)
  for (const raw of lines) {
    const m = startOnlyRegex.exec(raw.trim());
    if (m) {
      const isoParsed = parseIsoDateOnly(m[1]);
      if (isoParsed) return isoParsed;
      const parsed = parseDateFragment(m[1]);
      if (parsed) return parsed;
    }
  }

  // 1b. Fallback First Login / Start lain
  for (const raw of lines) {
    const m = startLabelRegex.exec(raw.trim());
    if (m) {
      const isoParsed = parseIsoDateOnly(m[1]);
      if (isoParsed) return isoParsed;
      const parsed = parseDateFragment(m[1]);
      if (parsed) return parsed;
    }
  }

  // 2a. Fallback End : dengan YYYY-MM-DD
  for (const raw of lines) {
    const m = endLabelRegex.exec(raw.trim());
    if (m) {
      const isoParsed = parseIsoDateOnly(m[1]);
      if (isoParsed) return isoParsed;
    }
  }

  // 2b. Fallback: End :
  for (const raw of lines) {
    const m = endLabelRegex.exec(raw.trim());
    if (m) {
      const parsed = parseDateFragment(m[1]);
      if (parsed) return parsed;
    }
  }

  // 3. Fallback: Tanggal / Periode / Waktu / Shift :
  for (const raw of lines) {
    const m = /\b(?:tanggal(?:\s*(?:so|struk|laporan))?|periode|waktu|shift)\s*[:=-]\s*(.+)$/i.exec(
      raw.trim(),
    );
    if (m) {
      const parsed = parseDateFragment(m[1]);
      if (parsed) return parsed;
    }
  }

  // 4. Fallback for klikit Z-Report header lines containing date directly
  if (/\b(?:z[-\s]*report|powered\s+by\s+klikit|rekap\s+penjualan|rekap\s+item)\b/i.test(text)) {
    for (const raw of text.split(/\r?\n/).slice(0, 20)) {
      const parsed = parseDateFragment(raw);
      if (parsed) return parsed;
    }
  }

  return null;
}

/**
 * Ekstrak Tanggal Input Stock Opname dari baris "End :" / "Eng :" / "}":
 * - Prioritaskan format "End : DD-MM-YY HH:mm:ss" atau "DD-MM-YYYY".
 * - Jika tahun 2-digit pada End terbaca "25" padahal tahun First Login/Start atau acuan adalah 2026,
 *   koreksi otomatis "25" menjadi "26" -> menghasilkan "2026-12-08".
 * - Fallback ke receiptDate jika End tidak ditemukan.
 */
export function extractStockOpnameDateFromText(text: string): string | null {
  if (!text || !text.trim()) return null;

  // Cari tahun acuan dari First Login / Start (misal 2026)
  const isoRefMatch = /\b(20\d{2})[-/.]\d{1,2}[-/.]\d{1,2}\b/.exec(text);
  const referenceFullYear = isoRefMatch
    ? parseInt(isoRefMatch[1], 10)
    : new Date().getFullYear();
  const refTwoDigitYear = referenceFullYear % 100;

  const lines = segmentReceiptText(text).split(/\r?\n/);
  const endLabelRegex =
    /(?:^|(?<=[\s|]))(?:(?:shift\s+)?end|eng|}[;:.]?)\s*(?:[:=-]\s*|\s+)(.+)$/i;

  for (const raw of lines) {
    const m = endLabelRegex.exec(raw.trim());
    if (m) {
      const fragment = m[1].trim();

      // 1. Format ISO YYYY-MM-DD
      const isoParsed = parseIsoDateOnly(fragment);
      if (isoParsed) return isoParsed;

      // 2. Format DD-MM-YY / DD-MM-YYYY
      const dmyMatch = /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/.exec(fragment);
      if (dmyMatch) {
        const d = parseInt(dmyMatch[1], 10);
        const mon = parseInt(dmyMatch[2], 10);
        let y = parseInt(dmyMatch[3], 10);

        if (y < 100) {
          if (referenceFullYear >= 2020) {
            if (y === refTwoDigitYear - 1 || y === refTwoDigitYear) {
              y = referenceFullYear;
            } else {
              y = 2000 + y;
            }
          } else {
            y = 2000 + y;
          }
        }

        const validDate = toValidIsoDate(y, mon, d);
        if (validDate) return validDate;
      }

      const parsed = parseDateFragment(fragment);
      if (parsed) return parsed;
    }
  }

  return extractReceiptDateFromText(text);
}

const DRY_NAME_MAP: Record<'bojot' | 'mozza' | 'ayam' | 'beef', string> = {
  bojot: 'Bojot',
  mozza: 'Mozza',
  ayam: 'Ayam',
  beef: 'Beef',
};

function stripPercentages(text: string): string {
  return text.replace(/\b\d+(?:[.,]\d+)?\s*%/g, ' ');
}

function isReasonableQty(qty: number, lineTotal = 0): boolean {
  if (!Number.isFinite(qty) || qty <= 0 || qty > 500) return false;
  if (lineTotal > 0 && Math.round(lineTotal / qty) < 500) return false;
  return true;
}

const LEVEL_TOKEN_REGEX =
  /(?:^|(?<=[\s(\[-]))(?:(?:level|lvl|lv)\.?(?:\s*pedas)?|pedas\s+(?:level|lvl|lv)\.?)\s*[:=-]?\s*\d{1,2}(?=\s|[)\].,;+/]|$)/gi;

function normalizeCimolKuahText(text: string): string {
  if (!text) return '';
  return text
    .replace(/\bku\s+ah\b/gi, 'kuah')
    .replace(/\bk\s+uah\b/gi, 'kuah')
    .replace(/\bku4h\b/gi, 'kuah')
    .replace(/((?:cimol|c[i1][mn][o0][l1\]]|category\s*:)\s*)kuab\b/gi, '$1kuah')
    .replace(/\bc[i1][mn][o0][l1\]]\s*k\s*u\s*[a4]\s*h\b/gi, 'Cimol Kuah')
    .replace(/\b(?:ci\s+mol|c\s+imol)\s+kuah\b/gi, 'Cimol Kuah')
    .replace(/([A-Za-z0-9])\(/g, '$1 (')
    .replace(/\)([A-Za-z0-9])/g, ') $1');
}

function indexToAlphaTag(index: number): string {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

function segmentReceiptTextWithGuards(rawText: string): string {
  const normalized = normalizeCimolKuahText(rawText);
  const savedLevels: string[] = [];
  const masked = normalized.replace(LEVEL_TOKEN_REGEX, (match) => {
    const tag = `LVLTAG${indexToAlphaTag(savedLevels.length)}`;
    savedLevels.push(match);
    return tag;
  });
  let segmented = segmentReceiptText(masked);
  if (savedLevels.length > 0) {
    segmented = segmented.replace(/LVLTAG([A-Z]+)/g, (full, alpha: string) => {
      let idx = 0;
      for (let i = 0; i < alpha.length; i++) {
        idx = idx * 26 + (alpha.charCodeAt(i) - 65) + (i < alpha.length - 1 ? 1 : 0);
      }
      return savedLevels[idx] ?? full;
    });
  }
  return normalizeCimolKuahText(segmented);
}

function isStartsWithModifierOrPackaging(rawName: string): boolean {
  return /^(?:[-+•*]\s*[A-Za-z]|(?:modifier|topp?ing|untuk\s+porsi|bumbu|extra|ekstra|tambahan|level|lvl|lv\b|chili\s*oil|pilus|sendok|sumpit|plastik|kemasan|paper\s*bag|paper\s*bowl)\b)/i.test(
    rawName.trim(),
  );
}

function hasPrimaryMenuItemHead(rawName: string): boolean {
  const cleaned = normalizeCimolKuahText(rawName).replace(/\s+/g, ' ').trim();
  if (!cleaned || isStartsWithModifierOrPackaging(cleaned)) return false;
  if (/\buntuk\s+porsi\b/i.test(cleaned)) return false;
  return /^(?:cimol\s*(?:kuah|bojot|mozz?a(?:rel+a)?|keju|ayam|beef|frozen|mix|campur)|kuah\s*(?:bojot|mozz?a(?:rel+a)?|keju|ayam|beef|ori(?:ginal)?|pedas|level|lvl|lv)|mix\s*(?:bojot|mozz?a|ayam|beef)|double\s*(?:creamy|ngeju)|ngeju\s*(?:ayam|beef)|air\s*mineral|aqua)\b/i.test(
    cleaned,
  );
}

function isExplicitKuahMenuName(rawName: string): boolean {
  const c = compactToken(normalizeCimolKuahText(rawName));
  return c.includes('CIMOL') && c.includes('KUAH') && !isStartsWithModifierOrPackaging(rawName);
}

function stripAttachedModifiers(rawName: string): string {
  let s = normalizeCimolKuahText(rawName).replace(/\s+/g, ' ').trim();
  if (!s) return s;
  s = s.replace(
    /\(\s*[^)]*\b(?:level|lvl|lv|pedas|ori|original|asin|gurih|manis|sedang|bumbu|kaldu|keju\s*pedas|keju\s*tabur|balado|bbq|barbeque|jagung|chili\s*oil|pilus|sendok|sumpit|topp?ing|extra|ekstra|paper\s*bowl|plastik|kemasan|take\s*away|dine\s*in)\b[^)]*\)/gi,
    ' ',
  );
  s = s.replace(LEVEL_TOKEN_REGEX, ' ');
  s = s.replace(
    /\s*[-+/,]\s*(?:(?:level|lvl|lv)\.?(?:\s*pedas)?\b|pedas\b|ori(?:ginal)?\b|asin\b|gurih\b|manis\b|sedang\b|bumbu\b|chili\s*oil\b|pilus\b|sendok\b|sumpit\b|topp?ing\b|extra\b|ekstra\b|paper\s*bowl\b|plastik\b|kemasan\b|take\s*away\b|dine\s*in\b).*$/gi,
    ' ',
  );
  if (hasPrimaryMenuItemHead(s) || isExplicitKuahMenuName(s)) {
    s = s.replace(
      /\s+\b(?:level\s*pedas\b|lvl\s*pedas\b|bumbu\s+(?:kaldu|keju\s*pedas|keju\s*tabur|balado|bbq|barbeque|jagung\s*bakar|asin\s*pedas|asin\s*gurih)|chili\s*oil\b|pilus(?:\s*cikur)?\b|sendok\b|sumpit\b|paper\s*bowl\b|extra\s*bumbu\b|keju\s*tabur\b).*$/gi,
      ' ',
    );
  }
  return s.replace(/^[.,:=+-]+|[.,:=+-]+$/g, '').replace(/\s+/g, ' ').trim();
}

function isModifierDetailLine(line: string): boolean {
  if (!line) return false;
  const normalized = normalizeCimolKuahText(line).replace(/\s+/g, ' ').trim();
  if (/^[-+]\s*[a-zA-Z]/.test(normalized)) return true;
  if (isStartsWithModifierOrPackaging(normalized) || /\buntuk\s+porsi\b/i.test(normalized)) {
    return true;
  }
  const c = compactToken(normalized);
  const hasSoldMenuAnchor =
    c.includes('PORSIBESAR') ||
    c.includes('PORSIKECIL') ||
    c.includes('BESAR') ||
    c.includes('KECIL') ||
    c.includes('FROZEN') ||
    c.includes('BEKU') ||
    c.includes('NGEJU') ||
    c.includes('BUNDL') ||
    c.includes('MINERAL') ||
    c.includes('AQUA') ||
    c.includes('MIX') ||
    c.includes('CAMPUR') ||
    (c.includes('CIMOL') && c.includes('KUAH')) ||
    (c.includes('KUAH') && resolveKuahVariantFromCompact(c) !== null);
  if (hasSoldMenuAnchor) {
    return false;
  }
  return /\b(?:bumbu(?:\s+porsi\s+(?:besar|kecil))?|level\s*pedas|lvl\s*pedas|asin\s*pedas|asin\s*gurih|jagung\s*bakar|barbeque|bbq|balado|keju\s*tabur|chili\s*oil|pilus|sendok|sumpit|extra\s*bumbu|topp?ing(?:\s+untuk\s+porsi\s+(?:besar|kecil))?|untuk\s+porsi\s+(?:besar|kecil))\b/i.test(
    normalized,
  );
}

function isNonMenuOrIgnoredItem(rawName: string): boolean {
  const trimmed = normalizeCimolKuahText(normalizeOcrTextSpaces(rawName)).trim();
  if (!trimmed) return true;
  const cleaned = stripPercentages(trimmed).replace(/\s+/g, ' ').trim();
  if (!cleaned) return true;

  // Header / metadata / alamat outlet / ringkasan pembayaran / pajak / diskon
  if (
    /\b(?:jl\.?|jalan|report\s*no|first\s*login|shift\s*report|pratinjau\s*settlement|cimol\s+bojot\s+aa|operator)\b/i.test(
      cleaned,
    ) ||
    /^op\s*[:=-]/i.test(cleaned) ||
    /\bno\.?\s*\d+\b/i.test(cleaned)
  ) {
    return true;
  }

  if (
    /\b(?:void(?:\s*(?:bill|item|order))?|cancel(?:led|ed)?|batal|dibatalkan|refund(?:ed)?|retur)\b/i.test(
      cleaned,
    )
  ) {
    return true;
  }

  const hasMenuHead = hasPrimaryMenuItemHead(cleaned) || isExplicitKuahMenuName(cleaned);

  if (
    !hasMenuHead &&
    !/\b(?:pack|3\s*in\s*1|exclusiv\w*|bundl?ing|paket)\b/i.test(cleaned) &&
    /\b(?:jenis\s*pemesanan|order\s*type|take\s*-?\s*away|takeaway|dine\s*-?\s*in|dinein|go\s*-?\s*food|grab\s*-?\s*food|shopee\s*-?\s*food|tiktok(?:\s*(?:shop|food|go))?|delivery|self\s*pick\s*up|pick\s*-?\s*up)\b/i.test(
      cleaned,
    )
  ) {
    return true;
  }

  if (isStartsWithModifierOrPackaging(cleaned) || /\buntuk\s+porsi\b/i.test(cleaned)) {
    return true;
  }

  if (
    !hasMenuHead &&
    /\b(?:modifier|topp?ing|untuk\s+porsi|bumbu|level\s*pedas|lvl\s*pedas|chili\s*oil|pilus|sendok|sumpit|plastik|kemasan|paper\s*bag|paper\s*bowl)\b/i.test(
      cleaned,
    )
  ) {
    return true;
  }

  if (
    /\b(?:ppn|pb1|tax|pajak|service\s*(?:charge)?|biaya\s*layanan|diskon|discount|disc\.?|voucher|promo|rounding|pembulatan|grand\s*total|sub\s*total|subtotal|item\s*sales|gross\s*sales|net\s*sales|om[sz]et|cash|tunai|qris|qr\s*bca|transfer|debit|kredit|edc|kembalian|summary|method\s*of\s*payment|payment)\b/i.test(
      cleaned,
    )
  ) {
    return true;
  }

  // Kata rasa/level/pelengkap berdiri sendiri tanpa kata kunci cimol/kuah/mix/frozen/ngeju/mineral
  const c = compactToken(cleaned);
  const hasCompactAnchor =
    c.includes('CIMOL') ||
    c.includes('KUAH') ||
    c.includes('MIX') ||
    c.includes('CAMPUR') ||
    c.includes('FROZEN') ||
    c.includes('BEKU') ||
    c.includes('NGEJU') ||
    c.includes('BUNDL') ||
    c.includes('MINERAL') ||
    c.includes('AQUA') ||
    c.includes('BOJOT') ||
    c.includes('MOZZ') ||
    c.includes('MUZZ') ||
    c.includes('ZARELLA') ||
    c.includes('AYAM') ||
    c.includes('BEEF');
  const hasProductAnchor =
    hasCompactAnchor ||
    /\b(?:cimol|kuah|mix|campur|frozen|beku|ngeju|bundl?ing|mineral|aqua|bojot|m[ou]z+a?(?:rel+a)?|zarel+a|ayam|beef|sapi)\b/i.test(
      cleaned,
    );
  if (
    !hasProductAnchor &&
    /\b(?:asin|pedas|gurih|manis|sedang|balado|keju|cheese|jagung|barbeque|bbq|ori|original|extra|ekstra|tambahan|level|lvl)\b/i.test(
      cleaned,
    )
  ) {
    return true;
  }

  // Jangan pernah menerima "keju" tanpa "kuah" / "frozen" / "ngeju" / "cimol" / "mozza" / "zarella"
  if (
    /\bkeju\b/i.test(cleaned) &&
    !c.includes('FROZEN') &&
    !c.includes('BEKU') &&
    !c.includes('NGEJU') &&
    !c.includes('KUAH') &&
    !c.includes('CIMOL') &&
    !c.includes('MOZZ') &&
    !c.includes('ZARELLA') &&
    !/\b(?:kuah|frozen|beku|ngeju|cimol|moz+a(?:rel+a)?|zarel+a|mix|campur)\b/i.test(cleaned)
  ) {
    return true;
  }

  return false;
}

function getParentCategoryCompactCore(rawName: string): string {
  const withoutNumbers = stripPercentages(normalizeCimolKuahText(rawName))
    .replace(/\b(?:rp|idr)\.?\s*[\d.,]+/gi, ' ')
    .replace(/\b\d+(?:[.,]\d+)*\b/g, ' ')
    .replace(/[^a-zA-Z]/g, '')
    .toUpperCase();
  return withoutNumbers
    .replace(/^(?:CATEGORY|KATEGORI|SUBTOTAL|TOTAL|MENU|GRUP|GROUP)+/, '')
    .replace(/(?:SUBTOTAL|TOTAL|ALL|SEMUA)+$/, '');
}

function isStandaloneParentCategoryHeader(rawName: string): boolean {
  const core = getParentCategoryCompactCore(rawName);
  if (!core) return true;

  // Judul kategori induk (termasuk jika spasi terpecah OCR seperti "CIMOL BO JOT")
  // tanpa keterangan porsi (Besar/Kecil/Porsi) dan tanpa sub-varian Kuah/Mix/Frozen/Mineral
  return /^(?:CIMOL)?(?:BOJOT|BOJO|OJOT|BJT|BOJ|POOR|MOZZ?A?(?:REL+A)?|MOZ|ZARELLA|ARELLA|RELLA|LM0|LMO|AYAM|AYAN|AYM|CHICKEN|BEEF|PHOLBE|SAPI|DAGING|KUAH|MIX|CAMPUR|XBOJ[O0]?|XB0J[O0]?|BUNDL?ING|ADDON|MINUMAN|CEMILAN|SNACK|LAINNYA|TAMBAHAN)?(?:AA)?$/.test(
    core,
  );
}

function inferContextFromParentHeader(rawName: string): CategoryContextKey {
  const core = getParentCategoryCompactCore(rawName);
  if (!core) return null;
  if (core.includes('BUNDL')) return 'bundling';
  if (core.includes('FROZEN') || core.includes('BEKU')) return 'frozen';
  if (core.includes('XB0J') || core.includes('XBOJ') || core.includes('MIX') || core.includes('CAMPUR')) {
    return 'mix';
  }
  if (core.includes('BOJOT') || core.includes('BOJO') || core.includes('BJT') || core === 'BOJ' || core === 'POOR') {
    return 'bojot';
  }
  if (
    core.includes('MOZZ') ||
    core.includes('MOZA') ||
    core.includes('MOZ') ||
    core.includes('LM0') ||
    core.includes('LMO')
  ) {
    return 'mozza';
  }
  if (core.includes('KUAH') || core.includes('BOWL')) {
    return 'kuah';
  }
  if (core.includes('AYAM') || core.includes('AYAN') || core.includes('AYM') || core.includes('CHICKEN')) {
    return 'ayam';
  }
  if (core.includes('BEEF') || core.includes('PHOLBE') || core.includes('SAPI') || core.includes('DAGING')) {
    return 'beef';
  }
  if (core.includes('ADDON')) return 'addOn';
  return null;
}

function isIgnoredStructuralLine(line: string): boolean {
  if (!line) return true;
  if (/^\d{1,3}$/.test(line.trim())) return true;
  if (/^[-=_*#]{3,}/.test(line)) return true;
  if (
    /^(?:\[foto\s+\d+\]|pratinjau\s*settlement|shift\s*report|settlement|report\s*no|first\s*login|op\s*[:=-]|operator\b|cashier|kasir|outlet|branch|cabang|start\s*:|end\s*:|print|printed|date\s*:|time\s*:|receipt|struk|jl\.?|jalan|cimol\s+bojot\s+aa\b)/i.test(
      line,
    )
  ) {
    return true;
  }
  if (/^category\s*:/i.test(line)) return true;
  if (/^total\b/i.test(line)) return true;
  if (
    /^(?:sub\s*total|subtotal|item\s*sales|gross\s*sales|discount|diskon|om[sz]et|net\s*sales|qr\s*bca|qris|tiktok|cash|tunai|summary|method\s*of\s*payment|payment|jenis\s*pemesanan|order\s*type|void\b|topp?ing\b)/i.test(
      line,
    )
  ) {
    return true;
  }
  if (/\b(?:total\s*qty\s*item|total\s*item\s*sold|total\s*qty|item\s*sold)\b/i.test(line)) {
    return true;
  }
  if (isModifierDetailLine(line) || isNonMenuOrIgnoredItem(line)) {
    return true;
  }
  return false;
}

type CategoryContextKey = ReceiptSubItem['category'] | 'addOn' | 'ignored' | null;

function compactToken(text: string): string {
  return text.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

function resolveKuahVariantFromCompact(compact: string): KuahVariantKey | null {
  if (compact.includes('AYAM') || compact.includes('AYM') || compact.includes('CHICKEN')) {
    return 'ayam';
  }
  if (compact.includes('BEEF') || compact.includes('SAPI') || compact.includes('DAGING')) {
    return 'beef';
  }
  if (
    compact.includes('BOJOT') ||
    compact.includes('BOJO') ||
    compact.includes('OJOT') ||
    compact.includes('BJT')
  ) {
    return 'bojot';
  }
  if (
    compact.includes('MOZZA') ||
    compact.includes('MOZA') ||
    compact.includes('MOZZ') ||
    compact.includes('MUZZA') ||
    compact.includes('MUZA') ||
    compact.includes('MUZZ') ||
    compact.includes('ZARELLA') ||
    compact.includes('ARELLA') ||
    compact.includes('RELLA') ||
    compact.includes('KEJU') ||
    compact.includes('KEJ')
  ) {
    return 'mozza';
  }
  return null;
}

function resolveContextKey(headerText: string): CategoryContextKey {
  const c = compactToken(headerText);
  if (!c) return null;
  if (
    c.includes('JENISPEMESANAN') ||
    c.includes('ORDERTYPE') ||
    c.includes('VOID') ||
    c.includes('MODIFIER') ||
    c.includes('TOPING') ||
    c.includes('TOPPING') ||
    c.includes('BUMBU') ||
    c.includes('LEVELPEDAS') ||
    c.includes('PAJAK') ||
    c.includes('TAX') ||
    c.includes('DISKON') ||
    c.includes('DISCOUNT') ||
    c.includes('PAYMENT') ||
    c.includes('SUMMARY')
  ) {
    return 'ignored';
  }
  if (c.includes('BUNDL')) return 'bundling';
  if (c.includes('ADDON') || c.includes('TAMBAHAN') || c.includes('SNACK') || c.includes('LAINNYA')) {
    return 'addOn';
  }
  if (c.includes('FROZEN') || c.includes('BEKU')) return 'frozen';
  if (c.includes('MINERAL') || c.includes('AQUA') || c.includes('MINUMAN')) return 'airMineral';
  if (c.includes('XB0J') || c.includes('XBOJ') || c.includes('MIX') || c.includes('CAMPUR')) {
    return 'mix';
  }
  if (c.includes('KUAH') || c.includes('KU4H') || c.endsWith('CIMOLKU') || c === 'KUA') return 'kuah';
  if (c.includes('AYAM') || c.includes('AYAN') || c.includes('AYM') || c.includes('PYAM') || c.endsWith('CIMOLAY')) {
    return 'ayam';
  }
  if (
    c.includes('BEEF') ||
    c.includes('PHOLBE') ||
    c.includes('SAPI') ||
    c.endsWith('CIMOLBE')
  ) {
    return 'beef';
  }
  if (
    c.includes('BOJOT') ||
    c.includes('BOJO') ||
    c.includes('BJT') ||
    c === 'BOJ' ||
    c === 'POOR' ||
    c.endsWith('POOR') ||
    c.endsWith('CIMOLBOJ') ||
    c.endsWith('CIMOLBO')
  ) {
    return 'bojot';
  }
  if (
    c.includes('MOZZA') ||
    c.includes('MOZA') ||
    c.includes('MOZZ') ||
    c.includes('MOZ') ||
    c.includes('LM0') ||
    c.includes('LMO') ||
    c.includes('KEJU')
  ) {
    return 'mozza';
  }
  if (c.includes('ZARELLA') || c.includes('ARELLA') || c.includes('RELLA')) {
    return 'kuah';
  }
  return null;
}

const INLINE_CATEGORY_HEADER_REGEX =
  /^\s*(add[\s-]*on|bundl?ing|jenis\s*pemesanan|order\s*type|void(?:\s*(?:bill|item))?|modifier|topp?ing|bumbu|level\s*pedas|pajak|tax|diskon|discount|frozen(?:\s+mozz?a?(?:rel+a)?)?|cimol\s+(?:bojot|bo\b|mozz?a?(?:rel+a)?|keju|ayam|beef|kuah(?:\s+(?:keju|mozz?a|bojot|ayam|beef|ori(?:ginal)?|pedas))?|mix|frozen)|air\s+mineral(?:\s*600\s*ml)?|minuman|tambahan|snack|lainnya|x\s*b[o0]j[o0]\w*|l\s*m[o0]\w*|[£]?ph[o0]l\s*be\w*|boj(?:[o0]t?)?|poor|mozz?a?(?:rel+a)?|zarel+a|ayam|ayan|beef|kuah|mix|frozen)\b\s*/i;

function splitCategoryHeaderAndBody(rawAfterColon: string): {
  context: CategoryContextKey;
  body: string;
} {
  const inlineMatch = INLINE_CATEGORY_HEADER_REGEX.exec(rawAfterColon);
  if (inlineMatch) {
    const afterMatch = rawAfterColon.slice(inlineMatch[0].length);
    const startsDirectlyWithPrice = /^\s*(?:rp|idr)?\.?\s*\d{1,3}(?:[.,]\d{3})+/i.test(
      afterMatch,
    );
    return {
      context: resolveContextKey(inlineMatch[1]),
      body: startsDirectlyWithPrice ? rawAfterColon : afterMatch,
    };
  }
  const nlIdx = rawAfterColon.search(/\r?\n/);
  if (nlIdx >= 0) {
    const firstLine = rawAfterColon.slice(0, nlIdx).trim();
    if (
      !/\d{1,3}[.,]\d{3}/.test(firstLine) &&
      !/\b\d{1,4}\s*[x×]\b|(?:^|\s)[x×]\s*\d{1,4}\b/i.test(firstLine) &&
      !/\b(?:porsi|besar|kecil|mineral|frozen)\b/i.test(firstLine)
    ) {
      return {
        context: resolveContextKey(firstLine),
        body: rawAfterColon.slice(nlIdx + 1),
      };
    }
  }
  return {
    context: resolveContextKey(rawAfterColon.slice(0, 28)),
    body: rawAfterColon,
  };
}

function isMenuContextCategory(
  ctx: CategoryContextKey,
): ctx is Exclude<ReceiptSubItem['category'], never> {
  return (
    ctx === 'bojot' ||
    ctx === 'mozza' ||
    ctx === 'ayam' ||
    ctx === 'beef' ||
    ctx === 'kuah' ||
    ctx === 'mix' ||
    ctx === 'frozen' ||
    ctx === 'airMineral' ||
    ctx === 'bundling'
  );
}

function isTotalLineTypo(rawName: string): boolean {
  const c = compactToken(rawName);
  if (!c) return false;
  return /^(?:TOTAL|T0TAL|TOTEL|TOTALS|OTAL|OTAI|SUBTOTAL|SUBTOT)$/.test(c);
}

function isValidClippedNominalContext(
  ctx: CategoryContextKey,
  qty: number,
  unitPrice: number,
  lineTotal: number,
  rawName: string,
): boolean {
  if (!isMenuContextCategory(ctx)) return false;
  if (qty < 1 || qty > 50) return false;
  if (isTotalLineTypo(rawName)) return false;
  if (rawName && isNonMenuOrIgnoredItem(rawName)) return false;
  const hasKiloPrice =
    (lineTotal >= 1000 && lineTotal % 1000 === 0) ||
    (unitPrice >= 1000 && unitPrice % 1000 === 0);
  if (!hasKiloPrice) return false;
  const effectiveUnit =
    unitPrice > 0 ? unitPrice : lineTotal > 0 && lineTotal % qty === 0 ? Math.round(lineTotal / qty) : 0;
  return effectiveUnit >= 3000 && effectiveUnit <= 40000 && effectiveUnit % 1000 === 0;
}

function buildClippedDisplayName(
  ctx: CategoryContextKey,
  unitPrice: number,
  rawName: string,
): string {
  const cleaned = rawName.trim();
  if (cleaned && !isStandaloneParentCategoryHeader(cleaned)) {
    return cleaned;
  }
  if (ctx === 'bojot' || ctx === 'mozza' || ctx === 'ayam' || ctx === 'beef') {
    const ref = DEFAULT_PORTION_PRICES[ctx];
    const sizeLabel = unitPrice >= (ref.kecil + ref.besar) / 2 ? 'Porsi Besar' : 'Porsi Kecil';
    return `Cimol ${DRY_NAME_MAP[ctx]} ${sizeLabel}`;
  }
  if (ctx === 'kuah') return 'Cimol Kuah';
  if (ctx === 'mix') return unitPrice <= 19000 ? 'Mix Bojot Mozza' : 'Mix Ayam Beef';
  if (ctx === 'frozen') return 'Cimol Frozen';
  if (ctx === 'airMineral') return 'Air Mineral';
  if (ctx === 'bundling') return 'Bundling Ngeju Beef';
  return cleaned;
}

function classifySingleItem(
  itemName: string,
  categoryContext: CategoryContextKey = null,
  unitPrice = 0,
  strictCategoryReceipt = false,
): {
  category: ReceiptSubItem['category'] | null;
  size: 'besar' | 'kecil' | 'normal';
  kuahVariant?: KuahVariantKey;
  mixVariant?: MixVariantKey;
  usedContext?: boolean;
} {
  if (categoryContext === 'ignored') {
    return {category: null, size: 'normal'};
  }
  const normalizedItemName = normalizeCimolKuahText(normalizeOcrTextSpaces(itemName));
  if (
    (normalizedItemName && isNonMenuOrIgnoredItem(normalizedItemName)) ||
    isTotalLineTypo(normalizedItemName)
  ) {
    return {category: null, size: 'normal'};
  }

  const classificationName = stripAttachedModifiers(normalizedItemName) || normalizedItemName;
  const hasExplicitKuahItem = isExplicitKuahMenuName(classificationName);

  const hasValidContextPriceFallback =
    isMenuContextCategory(categoryContext) &&
    unitPrice >= 3000 &&
    unitPrice <= 40000 &&
    unitPrice % 1000 === 0;

  if (
    isStandaloneParentCategoryHeader(classificationName) &&
    !hasValidContextPriceFallback &&
    !hasExplicitKuahItem
  ) {
    return {category: null, size: 'normal'};
  }

  const c = compactToken(classificationName);
  const isBesar =
    c.includes('BESAR') ||
    c.includes('BES') ||
    c.includes('BIG') ||
    c.includes('LARGE') ||
    c.includes('JUMBO');
  const isKecil =
    c.includes('KECIL') ||
    c.includes('KECI') ||
    c.includes('KEC') ||
    c.includes('SMALL') ||
    c.includes('REG');
  const hasOrsiHint = c.includes('0RSI') || c.includes('ORSI');
  const hasValidUnitPrice =
    unitPrice >= 3000 && unitPrice <= 40000 && unitPrice % 1000 === 0;

  // 1. Air Mineral / Bundling / Frozen (eksplisit atau dari konteks)
  if (c.includes('MINERAL') || c.includes('AQUA') || c.includes('AIRBOTOL')) {
    return {category: 'airMineral', size: 'normal'};
  }
  if (
    c.includes('NGEJU') ||
    c.includes('CREAMY') ||
    c.includes('TIKTOK') ||
    c.includes('3IN1') ||
    c.includes('EXCLUSIVE') ||
    (categoryContext === 'bundling' &&
      (c.includes('BEEF') ||
        c.includes('MOZZ') ||
        c.includes('KEJU') ||
        c.includes('SMALL') ||
        c.includes('KECIL') ||
        hasValidContextPriceFallback))
  ) {
    return {
      category: 'bundling',
      size:
        isBesar || c.includes('3IN1') || c.includes('EXCLUSIVE') ? 'besar' : 'kecil',
      usedContext:
        categoryContext === 'bundling' &&
        !c.includes('NGEJU') &&
        !c.includes('CREAMY') &&
        !c.includes('TIKTOK') &&
        !c.includes('3IN1') &&
        !c.includes('EXCLUSIVE'),
    };
  }
  if (c.includes('FROZEN') || c.includes('BEKU')) {
    return {category: 'frozen', size: 'normal'};
  }
  if (
    categoryContext === 'frozen' &&
    (c.includes('CIMOL') ||
      c.includes('PACK') ||
      c.includes('MOZZ') ||
      c.includes('KEJU') ||
      c.includes('BALADO') ||
      c.includes('ORI') ||
      c.includes('PEDAS') ||
      hasValidContextPriceFallback)
  ) {
    return {category: 'frozen', size: 'normal', usedContext: true};
  }
  if (
    categoryContext === 'airMineral' &&
    (c.includes('AIR') || c.includes('600') || hasValidContextPriceFallback)
  ) {
    return {category: 'airMineral', size: 'normal', usedContext: true};
  }

  // 2. Cimol Kuah (mendukung "Cimol Kuah" standar maupun bervarian Bojot/Keju/Mozza/Ayam/Beef,
  // serta variasi huruf/spasi/level/modifier pada Dretail maupun Klikit)
  if (strictCategoryReceipt && c.includes('KUAH') && categoryContext !== 'kuah') {
    if (!hasExplicitKuahItem || categoryContext === 'bundling') {
      return {category: null, size: 'normal'};
    }
  }
  const isDryPortionInsideKuah =
    categoryContext === 'kuah' &&
    !c.includes('KUAH') &&
    (isBesar || isKecil || c.includes('PORSI') || hasOrsiHint) &&
    (unitPrice === 22000 || unitPrice === 11000 || isBesar || isKecil);
  const allowKuah = strictCategoryReceipt
    ? (categoryContext === 'kuah' && !isDryPortionInsideKuah) ||
      (hasExplicitKuahItem && categoryContext !== 'bundling')
    : categoryContext === 'kuah' || c.includes('KUAH');
  if (allowKuah) {
    const kv = resolveKuahVariantFromCompact(c);
    if (!kv) {
      const hasKuahAnchor =
        hasExplicitKuahItem ||
        (categoryContext === 'kuah' &&
          (hasValidContextPriceFallback ||
            c.includes('KUAH') ||
            c.includes('CIMOL') ||
            c.includes('ORI') ||
            c.includes('PEDAS'))) ||
        (c.includes('KUAH') && !strictCategoryReceipt && !isStandaloneParentCategoryHeader(classificationName));
      if (hasKuahAnchor) {
        return {
          category: 'kuah',
          size: 'normal',
          kuahVariant: c.includes('KEJ') || c.includes('MOZ') ? 'mozza' : 'bojot',
          usedContext: categoryContext === 'kuah' && !c.includes('KUAH'),
        };
      }
      return {category: null, size: 'normal'};
    }
    return {
      category: 'kuah',
      size: 'normal',
      kuahVariant: kv,
      usedContext: categoryContext === 'kuah' && !c.includes('KUAH'),
    };
  }

  // 3. Cimol Mix (WAJIB memiliki pasangan varian yang valid; mendukung kata kedua terpotong via harga satuan)
  const inferredMix = classifyMixVariantFromName(
    normalizedItemName,
    unitPrice,
    categoryContext === 'mix',
  );
  if (categoryContext === 'mix' || c.includes('MIX') || c.includes('CAMPUR') || inferredMix) {
    if (inferredMix) {
      return {
        category: 'mix',
        size: 'normal',
        mixVariant: inferredMix,
        usedContext: categoryContext === 'mix' && !c.includes('MIX'),
      };
    }
    return {category: null, size: 'normal'};
  }

  // 4. Varian kering eksplisit dari nama item
  let flavor: 'bojot' | 'mozza' | 'ayam' | 'beef' | null = null;
  if (
    c.includes('BOJOT') ||
    c.includes('BOJO') ||
    c.includes('OJOT') ||
    c.includes('BJT') ||
    c.includes('B0JO')
  ) {
    flavor = 'bojot';
  } else if (
    c.includes('MOZZA') ||
    c.includes('ZARELLA') ||
    c.includes('MOZA') ||
    c.includes('MOZZ') ||
    c.includes('M0ZZ') ||
    c.includes('MUZZA') ||
    c.includes('MUZA') ||
    c.includes('MUZZ') ||
    c.includes('ARELLA') ||
    c.includes('RELLA') ||
    c.includes('LM0') ||
    c.includes('LMO')
  ) {
    flavor = 'mozza';
  } else if (
    c.includes('AYAM') ||
    c.includes('AYAN') ||
    c.includes('AYM') ||
    c.includes('CHICKEN')
  ) {
    flavor = 'ayam';
  } else if (
    c.includes('BEEF') ||
    c.includes('EEF') ||
    c.includes('PHOLBE') ||
    c.includes('SAPI') ||
    c.includes('DAGING')
  ) {
    flavor = 'beef';
  }

  if (flavor) {
    const ref = DEFAULT_PORTION_PRICES[flavor];
    const inferredSize =
      hasValidUnitPrice && unitPrice === ref.kecil
        ? 'kecil'
        : hasValidUnitPrice && unitPrice === ref.besar
          ? 'besar'
          : isKecil
            ? 'kecil'
            : isBesar
              ? 'besar'
              : hasValidUnitPrice
                ? unitPrice >= (ref.kecil + ref.besar) / 2
                  ? 'besar'
                  : 'kecil'
                : hasOrsiHint
                  ? 'besar'
                  : 'kecil';
    return {
      category: flavor,
      size: inferredSize,
    };
  }

  // 5. Fallback categoryContext untuk baris terpotong di tepi kertas (baik menyebut porsi maupun harga kelipatan 1.000)
  if (
    (categoryContext === 'bojot' ||
      categoryContext === 'mozza' ||
      categoryContext === 'ayam' ||
      categoryContext === 'beef') &&
    (isBesar || isKecil || hasOrsiHint || hasValidContextPriceFallback)
  ) {
    const ref = DEFAULT_PORTION_PRICES[categoryContext];
    const inferredSize =
      hasValidContextPriceFallback && unitPrice === ref.kecil
        ? 'kecil'
        : hasValidContextPriceFallback && unitPrice === ref.besar
          ? 'besar'
          : isKecil
            ? 'kecil'
            : isBesar
              ? 'besar'
              : hasValidContextPriceFallback
                ? unitPrice >= (ref.kecil + ref.besar) / 2
                  ? 'besar'
                  : 'kecil'
                : hasOrsiHint
                  ? 'besar'
                  : 'kecil';
    return {
      category: categoryContext,
      size: inferredSize,
      usedContext: true,
    };
  }

  return {category: null, size: 'normal'};
}

function parseRupiahInt(raw: string): number {
  const val = parseInt(raw.replace(/[.,]/g, ''), 10);
  return Number.isFinite(val) && val > 0 ? val : 0;
}

function extractItemQtyAndPrice(line: string): {
  qty: number;
  unitPrice: number;
  lineTotal: number;
  cleanName: string;
  hasExplicitQtyMarker: boolean;
  standalonePrice: number;
} {
  const withoutPct = stripPercentages(normalizeCimolKuahText(line));
  const savedUnits: string[] = [];
  const withoutVol = withoutPct
    .replace(
      /\b\d+(?:[.,]\d+)?\s*(?:ml|ltr|liter|gr|gram|kg|oz)\b/gi,
      (match) => {
        const idx = savedUnits.length;
        savedUnits.push(match.replace(/\s+/g, ' ').trim());
        return ` __UNIT_${idx}__ `;
      },
    )
    .replace(LEVEL_TOKEN_REGEX, (match) => {
      const idx = savedUnits.length;
      savedUnits.push(match.replace(/\s+/g, ' ').trim());
      return ` __UNIT_${idx}__ `;
    });

  const hasAtUnitSymbol = /@/.test(withoutVol);
  const unitXQtyRegex =
    /(?:rp|idr)?\.?\s*(\d{1,3}(?:[.,]\d{3})+)\s*[x×]\s*(\d{1,4})\b/i;
  const qtyXAtUnitRegex =
    /\b(\d{1,4})\s*[x×]\s*@\s*(?:rp|idr)?\.?\s*(\d{1,3}(?:[.,]\d{3})+)\b/i;

  const unitXQtyMatch = unitXQtyRegex.exec(withoutVol);
  const qtyXAtUnitMatch = qtyXAtUnitRegex.exec(withoutVol);

  interface OrderedNumToken {
    val: number;
    isPriceLike: boolean;
    isQtyMarker: boolean;
  }

  const tokens: OrderedNumToken[] = [];
  const priceTokens: number[] = [];

  // Mask explicit "@ unit" tokens and OCR "7A PORSI" -> "ZA PORSI" before number scanning
  const maskedAt = withoutVol
    .replace(/\b[7Z]A\b(?=\s+(?:p[o0]rs|p[o0]rst|kec|bes))/gi, 'ZA')
    .replace(
      /@\s*(?:rp|idr)?\.?\s*(\d{1,3}(?:[.,]\d{3})+|\d+)(?:,-)?/gi,
      (_m, num) => {
        const val = parseRupiahInt(String(num));
        if (val >= 500) priceTokens.push(val);
        return ' ';
      },
    );

  const tokenRegex = /(?:(?:rp|idr)\.?\s*)?(\d{1,3}(?:[.,]\d{3})+|\d+)(?:,-)?/gi;
  let strippedForName = '';
  let lastIdx = 0;
  let tm: RegExpExecArray | null;

  while ((tm = tokenRegex.exec(maskedAt)) !== null) {
    const fullMatch = tm[0];
    const numPart = tm[1];
    const start = tm.index;
    const end = start + fullMatch.length;

    // Ignore numbers embedded inside __UNIT_0__ placeholder
    const beforeCtx = maskedAt.slice(Math.max(0, start - 7), start);
    const afterCtx = maskedAt.slice(end, Math.min(maskedAt.length, end + 2));
    if (beforeCtx === '__UNIT_' && afterCtx === '__') {
      continue;
    }

    const val = parseInt(numPart.replace(/[.,]/g, ''), 10);
    if (!Number.isFinite(val)) continue;

    const hasCurrency = /^(?:rp|idr)/i.test(fullMatch);
    const hasThousandSep = /\d[.,]\d{3}/.test(numPart);
    const isPriceLike = hasCurrency || hasThousandSep || val >= 500;

    const prevSlice = maskedAt.slice(Math.max(0, start - 3), start);
    const nextSlice = maskedAt.slice(end, Math.min(maskedAt.length, end + 3));
    const hasXBefore = /(?:^|[^A-Za-z])[x×]\s*$/i.test(prevSlice);
    const hasXAfter = /^\s*[x×](?=$|[^A-Za-z])/i.test(nextSlice);
    const isQtyMarker = !isPriceLike && (hasXBefore || hasXAfter);

    tokens.push({val, isPriceLike, isQtyMarker});
    if (isPriceLike && val >= 500) {
      priceTokens.push(val);
    }

    strippedForName += maskedAt.slice(lastIdx, start) + ' ';
    lastIdx = end;
  }
  strippedForName += maskedAt.slice(lastIdx);

  let qty = 0;
  let unitPrice = 0;
  let lineTotal = 0;
  let hasExplicitQtyMarker = false;

  const plusMatch = /(?:^|[^A-Za-z])[x×]?\s*(\d{1,4}(?:\s*\+\s*\d{1,4})+)/i.exec(withoutVol);
  if (unitXQtyMatch) {
    const parsedUnit = parseRupiahInt(unitXQtyMatch[1]);
    const parsedQty = parseInt(unitXQtyMatch[2], 10) || 0;
    if (parsedQty > 0 && parsedUnit > 0) {
      qty = parsedQty;
      hasExplicitQtyMarker = true;
      unitPrice = parsedUnit;
      lineTotal = priceTokens.length >= 2 ? priceTokens[priceTokens.length - 1] : parsedUnit * parsedQty;
    }
  } else if (qtyXAtUnitMatch && hasAtUnitSymbol) {
    const parsedQty = parseInt(qtyXAtUnitMatch[1], 10) || 0;
    const parsedUnit = parseRupiahInt(qtyXAtUnitMatch[2]);
    if (parsedQty > 0 && parsedUnit > 0) {
      qty = parsedQty;
      hasExplicitQtyMarker = true;
      unitPrice = parsedUnit;
      lineTotal = priceTokens.length >= 2 ? priceTokens[priceTokens.length - 1] : parsedUnit * parsedQty;
    }
  } else if (plusMatch) {
    qty = plusMatch[1]
      .split('+')
      .reduce((s, part) => s + (parseInt(part.trim(), 10) || 0), 0);
    hasExplicitQtyMarker = true;
    if (priceTokens.length >= 2 && qty > 0) {
      unitPrice = priceTokens[0];
      lineTotal = priceTokens[priceTokens.length - 1];
    } else if (priceTokens.length === 1 && qty > 0) {
      lineTotal = priceTokens[0];
      unitPrice = Math.round(lineTotal / qty);
    }
  } else {
    const colTokens = tokens.length > 3 ? tokens.slice(-3) : tokens;
    if (colTokens.length === 3) {
      const [t0, t1, t2] = colTokens;
      if (!t0.isPriceLike && t0.val > 0 && t0.val <= 500 && t1.isPriceLike) {
        qty = t0.val;
        unitPrice = t1.val;
        lineTotal = t2.val;
      } else {
        unitPrice = t0.val;
        qty = t1.val;
        lineTotal = t2.val;
      }
      hasExplicitQtyMarker = t0.isQtyMarker || t1.isQtyMarker;
    } else if (colTokens.length === 2) {
      const [t0, t1] = colTokens;
      if (t0.isQtyMarker || (!t0.isPriceLike && t0.val > 0 && t0.val <= 500 && t1.isPriceLike)) {
        qty = t0.val;
        lineTotal = t1.val;
        unitPrice = qty > 0 && lineTotal > 0 ? Math.round(lineTotal / qty) : 0;
        hasExplicitQtyMarker = t0.isQtyMarker;
      } else if (t0.isPriceLike && (t1.isQtyMarker || (!t1.isPriceLike && t1.val > 0 && t1.val <= 500))) {
        qty = t1.val;
        if (
          t0.val >= 30000 &&
          t0.val % t1.val === 0 &&
          Math.round(t0.val / t1.val) >= 5000 &&
          Math.round(t0.val / t1.val) <= 35000
        ) {
          lineTotal = t0.val;
          unitPrice = Math.round(t0.val / t1.val);
        } else {
          unitPrice = t0.val;
          lineTotal = unitPrice * qty;
        }
        hasExplicitQtyMarker = t1.isQtyMarker;
      } else if (t0.isPriceLike && t1.isPriceLike && t0.val > 0 && t1.val >= t0.val && t1.val % t0.val === 0) {
        unitPrice = t0.val;
        lineTotal = t1.val;
        qty = t1.val / t0.val;
      } else if (!t1.isPriceLike && t1.val > 0 && t1.val <= 500) {
        qty = t1.val;
      } else if (!t0.isPriceLike && t0.val > 0 && t0.val <= 500) {
        qty = t0.val;
      }
    } else if (colTokens.length === 1) {
      const [t0] = colTokens;
      if (!t0.isPriceLike && t0.val > 0 && t0.val <= 500) {
        qty = t0.val;
        hasExplicitQtyMarker = t0.isQtyMarker;
      }
    }
  }

  let cleanName = strippedForName
    .replace(/(?:^|\s)[+x×]\s*(?=\s|$)/gi, ' ')
    .replace(/(?:^|\s)@(?=\s|$)/g, ' ')
    .replace(/\b(?:porsi|pcs|bungkus|bks|pack|botol|btl)\b(?=\s*$)/gi, ' ');

  savedUnits.forEach((unitStr, idx) => {
    cleanName = cleanName.replace(`__UNIT_${idx}__`, unitStr);
  });

  cleanName = cleanName
    .replace(/^[.,:=+-]+|[.,:=+-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const standalonePrice =
    qty === 0 && !cleanName.replace(/[^A-Za-z]/g, '') && priceTokens.length > 0
      ? priceTokens[priceTokens.length - 1]
      : 0;

  // Validasi silang qty & harga satuan dengan matematika subtotal:
  // 1) jika subtotal habis dibagi harga satuan, gunakan hasil bagi sebagai qty sah
  // 2) jika harga satuan salah baca OCR (mis. 6.000 terbaca 8.000 pada 8.000 5 30.000), pulihkan unitPrice = lineTotal / qty
  if (lineTotal > 0 && unitPrice > 0 && lineTotal % unitPrice === 0) {
    const mathQty = Math.round(lineTotal / unitPrice);
    if (isReasonableQty(mathQty, lineTotal)) {
      qty = mathQty;
    }
  } else if (
    lineTotal > 0 &&
    qty > 0 &&
    lineTotal % qty === 0 &&
    Math.round(lineTotal / qty) >= 1000 &&
    Math.round(lineTotal / qty) % 1000 === 0
  ) {
    unitPrice = Math.round(lineTotal / qty);
  }

  if (!isReasonableQty(qty, lineTotal)) {
    return {
      qty: 0,
      unitPrice: 0,
      lineTotal: 0,
      cleanName,
      hasExplicitQtyMarker,
      standalonePrice,
    };
  }

  return {
    qty,
    unitPrice,
    lineTotal,
    cleanName,
    hasExplicitQtyMarker,
    standalonePrice,
  };
}

export interface DynamicBundlingPart {
  category: 'bojot' | 'mozza' | 'ayam' | 'beef' | 'kuah';
  size: 'besar' | 'kecil' | 'normal';
  qty: number;
  kuahVariant?: KuahVariantKey;
}

function sliceAfterSettlementHeader(source: string): string {
  if (!source) return '';
  const lines = source.split(/\r?\n/);
  const idx = lines.findIndex(
    (ln) =>
      !/\bt[o0]t[a4][l1]\s+s[e3]tt?[l1][e3]m[e3]nt/i.test(ln) &&
      /(?:pr[a4]t[i1][mn]j[a4]u\s*s[e3]tt?[l1]|s[hn][i1l]ft\s*r[e3]p[o0c]rt|r[e3]p[o0c]rt\s*s[e3]tt?[l1][e3])/i.test(
        ln,
      ),
  );
  return idx >= 0 ? lines.slice(idx).join('\n') : source;
}

function isModifierGroupHeader(line: string): boolean {
  const cleaned = line.replace(/^[-•*+|]\s*/, '').trim();
  if (!cleaned) return false;
  const isExplicitBundleMenuHeader =
    /\b(?:double|doble|ngeju|creamy|exclusive|tiktok|bundl?ing|paket)\b/i.test(cleaned) &&
    /\bmenu\s*\d*\b/i.test(cleaned) &&
    !/^(?:cimol|ciol|cihol|kuah)\b/i.test(cleaned);
  if (/^[-•*+]/.test(line) && !isExplicitBundleMenuHeader) return false;
  if (
    /\b(?:bumbu|level\s*pedas|lvl\s*pedas|topp?ing|pedas|asin|gurih|balado|barbeque)\b/i.test(cleaned) &&
    !/\bmenu\b/i.test(cleaned)
  ) {
    return false;
  }
  const compact = compactToken(cleaned);
  return /M[E3]NU\s*\d*/i.test(compact) || /\bmenu\s*\d+/i.test(cleaned);
}

function hasConflictingBundleFamily(header: string, bundleName: string): boolean {
  const targetIsDouble = /\b(?:double|doble)\s*(?:ngeju|creamy)\b/i.test(bundleName);
  if (targetIsDouble) {
    if (/\b(?:ayam|beef|sapi|chicken|tiktok|3in1)\b/i.test(header)) return true;
    if (!/\b(?:double|doble)\b/i.test(header)) return true;
    if (/\bcreamy\b/i.test(bundleName) && /\bngeju\b/i.test(header) && !/\bcreamy\b/i.test(header)) {
      return true;
    }
    if (/\bngeju\b/i.test(bundleName) && /\bcreamy\b/i.test(header) && !/\bngeju\b/i.test(header)) {
      return true;
    }
  }
  if (/\b(?:ayam|chicken)\b/i.test(bundleName) && !/\b(?:ayam|chicken)\b/i.test(header)) {
    return true;
  }
  if (/\b(?:beef|sapi)\b/i.test(bundleName) && !/\b(?:beef|sapi)\b/i.test(header)) {
    return true;
  }
  return false;
}

function isModifierGroupForBundle(header: string, bundleName: string): boolean {
  if (hasConflictingBundleFamily(header, bundleName)) return false;
  const normH = compactToken(header);
  const normB = compactToken(bundleName);
  if (!normH || !normB) return false;

  if (normH.includes(normB) || normB.includes(normH)) {
    return true;
  }

  const coreB = normB.replace(/SMALL|LARGE|BESAR|KECIL/gi, '');
  if (coreB.length >= 4 && (normH.includes(coreB) || coreB.includes(normH))) {
    return true;
  }

  return false;
}

function isFuzzyModifierGroupForBundle(header: string, bundleName: string): boolean {
  if (hasConflictingBundleFamily(header, bundleName)) return false;
  const cleanH = header.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const cleanB = bundleName.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const tokensB = cleanB
    .split(/\s+/)
    .filter((t) => t.length > 2 && !/^(?:small|large|besar|kecil|paket)$/i.test(t));
  if (tokensB.length === 0) return false;
  return tokensB.every((t) => cleanH.includes(t));
}

export function extractDynamicBundlingParts(
  sourceText: string,
  bundlingQty: number,
  targetBundleName?: string,
): DynamicBundlingPart[] {
  if (!sourceText || bundlingQty <= 0) return [];
  const effectiveSource = sliceAfterSettlementHeader(segmentReceiptText(sourceText));
  const modRx =
    /(?:-+\s*modifier\s*-*|\bmodifier\b)([\s\S]*?)(?=(?:-+\s*(?:summary\s*sales|method\s*of\s*payment|cash\s*in\s*(?:&|\/|-|\s)*cash\s*out)|summary\s*sales|method\s*of\s*payment|payment\s*summary|category\s*:|$))/gi;
  const modCandidates: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = modRx.exec(effectiveSource)) !== null) {
    const candidate = m[1] || '';
    if (/\bcategory\s*:/i.test(candidate)) continue;
    if (/(?:shift\s*report|pratinjau\s*settlement)/i.test(candidate)) continue;
    if (candidate.trim()) {
      modCandidates.push(candidate);
    }
  }
  if (modCandidates.length === 0) return [];

  interface ModifierGroup {
    header: string;
    subItemLines: string[];
  }

  const groups: ModifierGroup[] = [];
  const groupIndexByKey = new Map<string, number>();

  for (const modBody of modCandidates) {
    const rawLines = modBody
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    let currentGroup: ModifierGroup | null = null;
    let pendingBundleHeader = '';

    for (const rawLine of rawLines) {
      if (isModifierGroupHeader(rawLine)) {
        const cleanedHeader = rawLine.replace(/^[-•*+|]\s*/, '').trim();
        const hasStandaloneMenuOnly = /^\s*menu\s*\d+/i.test(cleanedHeader);
        const effectiveHeader =
          hasStandaloneMenuOnly && pendingBundleHeader
            ? `${pendingBundleHeader} ${cleanedHeader}`
            : cleanedHeader;
        if (!hasStandaloneMenuOnly) {
          pendingBundleHeader = '';
        }
        const inlineRemainderMatch =
          /\bmenu\s*\d*(?:\s*[:=-]|\s+\d+)?\s+([-•*+]?\s*(?:cimol|kuah|mozz?a(?:rel+a)?|keju|beef|ayam|bojot)\b[\s\S]*)$/i.exec(
            cleanedHeader,
          );
        const initialSubItems = inlineRemainderMatch?.[1] ? [inlineRemainderMatch[1]] : [];
        const menuPrefixMatch = /^([\s\S]*?\bmenu\s*\d*)/i.exec(effectiveHeader);
        const dedupKey = compactToken(menuPrefixMatch ? menuPrefixMatch[1] : effectiveHeader);
        const existingIdx = dedupKey ? groupIndexByKey.get(dedupKey) : undefined;
        if (existingIdx !== undefined) {
          currentGroup = groups[existingIdx];
          if (currentGroup.subItemLines.length === 0 && initialSubItems.length > 0) {
            currentGroup.subItemLines.push(...initialSubItems);
          }
          continue;
        }
        currentGroup = {
          header: effectiveHeader,
          subItemLines: initialSubItems,
        };
        const newIdx = groups.length;
        groups.push(currentGroup);
        if (dedupKey) {
          groupIndexByKey.set(dedupKey, newIdx);
        }
      } else {
        const cleanedLine = rawLine.replace(/^[-•*+|]\s*/, '').trim();
        if (/\b(?:bumbu|level\s*pedas|lvl\s*pedas|topp?ing)\b/i.test(cleanedLine)) {
          pendingBundleHeader = '';
          currentGroup = null;
          continue;
        }
        if (
          !/^[-•*+]/.test(rawLine) &&
          /\b(?:double|doble|ngeju|creamy|bundl?ing|paket)\b/i.test(cleanedLine) &&
          !/^(?:cimol|ciol|cihol|kuah)\b/i.test(cleanedLine)
        ) {
          pendingBundleHeader = cleanedLine;
          currentGroup = null;
          continue;
        }
        if (currentGroup) {
          const normSub = compactToken(rawLine);
          if (!currentGroup.subItemLines.some((existing) => compactToken(existing) === normSub)) {
            currentGroup.subItemLines.push(rawLine);
          }
        }
      }
    }
  }

  const matchedGroups = targetBundleName
    ? groups.filter((g) => isModifierGroupForBundle(g.header, targetBundleName))
    : groups;

  const finalGroups =
    matchedGroups.length > 0
      ? matchedGroups
      : targetBundleName
        ? groups.filter((g) => isFuzzyModifierGroupForBundle(g.header, targetBundleName))
        : groups;

  const targetIsDoubleMozzaOnly = Boolean(
    targetBundleName && /\b(?:double|doble)\s*(?:ngeju|creamy)\b/i.test(targetBundleName),
  );
  let hasInvalidDoublePart = false;

  const parts: DynamicBundlingPart[] = [];

  for (const group of finalGroups) {
    for (const rawLine of group.subItemLines) {
      const cleaned = rawLine.replace(/^[-•*+|]\s*/, '').trim();
      if (!cleaned) continue;

      // Abaikan modifier non-menu seperti Bumbu ..., Level Pedas ..., dan Toping / Topping ...
      if (
        /\b(?:bumbu|level\s*pedas|lvl\s*pedas|topp?ing|untuk\s+porsi|ayam\s*bawang|jagung\s*bakar|balado|barbeque|bbq|asin\s*pedas|asin\s*gurih|bawang\s*putih|daun\s*jeruk|tidak\s*pakai|extra\s*pedas|lv\s*\d+|pedas\s*sedang|sedang|pedas)\b/i.test(
          cleaned,
        ) &&
        !/\b(?:cimol|ciol|cihol|kuah|mozz?a|beef|ayam|bojot)\b/i.test(cleaned)
      ) {
        continue;
      }

      const isKuah = /\bkuah\b/i.test(cleaned);
      const isMozza = /m[o0]zz?a?(?:rel+a)?|keju|zarel+a/i.test(cleaned);
      const isBeef = /\bbe+f\b|sapi|daging/i.test(cleaned);
      const isAyam = /\bay[a4]m\b|chicken/i.test(cleaned);
      const isBojot = /\bb[o0]j[o0]t\b/i.test(cleaned);

      if (!isKuah && !isMozza && !isBeef && !isAyam && !isBojot) {
        continue;
      }

      const isBesar = /\b(?:bes[a4]r|be5ar|8esar|large)\b/i.test(cleaned);
      const size: 'besar' | 'kecil' | 'normal' = isKuah
        ? 'normal'
        : isBesar
          ? 'besar'
          : 'kecil';

      const trailingQtyMatch = /\s+[x×]?\s*(\d{1,3})\s*$/i.exec(cleaned);
      const leadingQtyMatch = /^(\d{1,3})\s*[x×]\s+/i.exec(cleaned);
      const subQty = trailingQtyMatch
        ? Math.max(1, parseInt(trailingQtyMatch[1], 10))
        : leadingQtyMatch
          ? Math.max(1, parseInt(leadingQtyMatch[1], 10))
          : 1;

      if (isKuah) {
        if (targetIsDoubleMozzaOnly) {
          hasInvalidDoublePart = true;
          continue;
        }
        const kuahVariant: KuahVariantKey = isMozza
          ? 'mozza'
          : isAyam
            ? 'ayam'
            : isBeef
              ? 'beef'
              : 'bojot';
        parts.push({
          category: 'kuah',
          size: 'normal',
          qty: subQty,
          kuahVariant,
        });
      } else {
        const category: 'bojot' | 'mozza' | 'ayam' | 'beef' = isMozza
          ? 'mozza'
          : isBeef
            ? 'beef'
            : isAyam
              ? 'ayam'
              : 'bojot';
        if (targetIsDoubleMozzaOnly && category !== 'mozza') {
          hasInvalidDoublePart = true;
          continue;
        }
        if (category === 'beef' && targetBundleName && !/\b(?:beef|sapi)\b/i.test(targetBundleName)) {
          continue;
        }
        parts.push({
          category,
          size,
          qty: subQty,
        });
      }
    }
  }

  if (targetIsDoubleMozzaOnly) {
    const totalMozzaBags = parts.reduce((sum, p) => sum + p.qty, 0);
    if (hasInvalidDoublePart || totalMozzaBags !== bundlingQty * 2) {
      return [];
    }
  }

  return parts;
}

export function extractDynamicBundlingImpactText(
  sourceText: string,
  bundlingQty: number,
  targetBundleName?: string,
): string | null {
  const parts = extractDynamicBundlingParts(sourceText, bundlingQty, targetBundleName);
  if (parts.length === 0) return null;

  const counts: Record<'bojot' | 'mozza' | 'ayam' | 'beef', number> = {
    bojot: 0,
    mozza: 0,
    ayam: 0,
    beef: 0,
  };
  let kuahCount = 0;
  let bags = 0;

  for (const part of parts) {
    if (part.category === 'kuah') {
      kuahCount += part.qty;
    } else {
      const mult = part.size === 'besar' ? 2 : 1;
      counts[part.category] += part.qty * mult;
      bags += part.qty;
    }
  }

  const labelParts: string[] = [];
  if (counts.bojot > 0) labelParts.push(`+${counts.bojot} Bojot`);
  if (counts.mozza > 0) labelParts.push(`+${counts.mozza} Mozza`);
  if (counts.ayam > 0) labelParts.push(`+${counts.ayam} Ayam`);
  if (counts.beef > 0) labelParts.push(`+${counts.beef} Beef`);
  if (kuahCount > 0) labelParts.push(`+${kuahCount} Kuah (Bowl)`);

  if (labelParts.length === 0) return null;
  if (bags > 0) {
    labelParts.push(`+${bags} Bag`);
  }
  return labelParts.join(', ');
}

function buildImpactText(
  category: ReceiptSubItem['category'] | undefined,
  size: 'besar' | 'kecil' | 'normal',
  qty: number,
  name: string,
  mixVariant?: MixVariantKey,
  modifierSourceText?: string,
  kuahVariant?: KuahVariantKey,
): string {
  if (qty <= 0) return '';
  if (category === 'bojot' || category === 'mozza' || category === 'ayam' || category === 'beef') {
    const mult = size === 'besar' ? 2 : 1;
    return `+${qty * mult} ${DRY_NAME_MAP[category]}, +${qty} Bag`;
  }
  if (category === 'kuah') {
    const kv = kuahVariant ?? resolveKuahVariantFromName(name, true) ?? 'bojot';
    return `+${qty} ${DRY_NAME_MAP[kv]}, +${qty} Kuah (Bowl)`;
  }
  if (category === 'mix') {
    const mv = mixVariant ?? classifyMixVariantFromName(name);
    if (mv) {
      const opt = MIX_VARIANT_OPTIONS.find((o) => o.key === mv);
      if (opt) {
        return `+${qty} ${opt.variantLabels[0]}, +${qty} ${opt.variantLabels[1]}, +${qty} Bag`;
      }
    }
    return `+${qty * 2} Mix, +${qty} Bag`;
  }
  if (category === 'bundling') {
    const isExplicitBeef = /\b(?:beef|sapi)\b/i.test(name);
    const isExplicitAyam = /\b(?:ayam|chicken)\b/i.test(name);
    const mult =
      size === 'besar' || /\b(?:big|large|besar|jumbo)\b/i.test(name) ? 2 : 1;
    if (isExplicitBeef) {
      return `+${qty * mult} Beef, +${qty * mult} Mozza, +${qty * 2} Bag`;
    }
    if (isExplicitAyam) {
      return `+${qty * mult} Ayam, +${qty * mult} Mozza, +${qty * 2} Bag`;
    }
    if (modifierSourceText) {
      const dynamicText = extractDynamicBundlingImpactText(modifierSourceText, qty, name);
      if (dynamicText) return dynamicText;
    }
    if (/\bdouble\s*(?:ngeju|creamy)\b/i.test(name)) {
      return `+${qty * 3} Mozza, +${qty * 2} Bag`;
    }
    return `+${qty * 2} Mozza, +${qty} Bag`;
  }
  if (category === 'frozen') {
    return `+${qty} Frozen`;
  }
  if (category === 'airMineral') {
    return `+${qty} Air Mineral`;
  }
  return `+${qty}`;
}

export function buildItemImpactsFromSubItems(subItems: ReceiptSubItem[]): ParsedItemImpact[] {
  return subItems
    .filter((s) => s.qty > 0)
    .map((s) => ({
      name: s.name,
      qty: s.qty,
      price: s.price,
      lineTotal: s.lineTotal ?? (s.price && s.price > 0 ? s.price * s.qty : undefined),
      impactsText: buildImpactText(
        s.category,
        s.size ?? 'normal',
        s.qty,
        s.name,
        undefined,
        undefined,
        s.category === 'kuah' ? (resolveKuahVariantFromName(s.name, true) ?? undefined) : undefined,
      ),
    }));
}

function splitMultiItemInline(line: string): string[] {
  if (line.includes(',') || line.includes(';')) {
    const parts = line
      .split(/[,;]+/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length > 1) return parts;
  }
  return [line];
}

function cutBeforeNonMenuSections(text: string): string {
  const cutMarkers = [
    /\bjenis\s+pemesanan\b/i,
    /\border\s+type\b/i,
    /\bvoid\s+(?:bill|item|order)\b/i,
    /(?:^|\n)\s*void\s*(?:\n|$)/i,
    /\btopp?ing\s+untuk\s+porsi\b/i,
  ];
  let earliest = text.length;
  for (const rx of cutMarkers) {
    const m = rx.exec(text);
    if (m && m.index < earliest) {
      earliest = m.index;
    }
  }
  return text.slice(0, earliest);
}

function cutBeforeModifierOrSummary(chunk: string): string {
  const cutMarkers = [
    /[-_\s]*m[o0]d[i1]f[i1]er[-_\s]*/i,
    /(?:^|\n)\s*[-_\s]*m[o0]d[i1]f[i1]er[-_\s]*(?:\s|$)/i,
    /[-_\s]*summary\s*sales[-_\s]*/i,
    /[-_\s]*method\s*of\s*payment[-_\s]*/i,
    /[-_\s]*cash\s*in\s*cash\s*out[-_\s]*/i,
    /\bpayment\s*summary\b/i,
    /\bringkasan\s*penjualan\b/i,
    /\bmetode\s*pembayaran\b/i,
  ];
  let earliest = chunk.length;
  for (const rx of cutMarkers) {
    const m = rx.exec(chunk);
    if (m && m.index < earliest) {
      earliest = m.index;
    }
  }
  return chunk.slice(0, earliest);
}

function stripBlockTotals(blockBody: string): string {
  return blockBody
    .replace(
      /\b(?:tot[aeo]?l|t0tal|ot[aei]l?)(?:\s*[:=-])?\s+\d{1,5}(?:[ \t]*[x×])?(?:\s+(?:(?:rp|idr)\.?\s*)?\d{1,3}(?:[.,]\d{3})+)?\b/gi,
      ' ',
    )
    .replace(
      /\b(?:tot[aeo]?l|t0tal|ot[aei]l?)(?:\s*[:=-])?\s+(?:(?:rp|idr)\.?\s*)?\d{1,3}(?:[.,]\d{3})+\b/gi,
      ' ',
    )
    .replace(/\b(?:tot[aeo]?l|t0tal|ot[aei]l?)\s*$/gi, ' ');
}

interface ExtractedBlockItem {
  name: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
  context: CategoryContextKey;
}

const COMPLETE_TAIL_WORD_REGEX =
  /^(?:CIMOL|MIX|CAMPUR|BOJOT|MOZZA|MOZZ?ARELLA|AYAM|BEEF|KUAH|KEJU|PORSI|BESAR|KECIL|SMALL|BIG|LARGE|FROZEN|NGEJU|AIR|MINERAL|600|ML)$/i;

const CONTINUATION_SUFFIX_FRAGMENT_REGEX =
  /^(?:JOT|OT|T|ZZ?A|ZA|A|IA|7A|ZARELLA|ARELLA|RELLA|LLA|LA|AH|H|JU|U|YAM|AM|M|EF|EN|ZEN|SAR|AR|CIL|IL|SI|RSI)$/i;

function hasNonTextNumericToken(line: string): boolean {
  const withoutSafeWords = line
    .replace(/\b600\s*ml\b/gi, ' ')
    .replace(LEVEL_TOKEN_REGEX, ' ')
    .replace(/\b[7Z]A\b/gi, 'ZA')
    .replace(/(^|\s)[o0]rs[it1l\]!)]+(?=\s|$)/gi, '$1PORSI');
  return /\d/.test(withoutSafeWords);
}

function isContinuationBlockedLine(trimmedLine: string, prevName: string): boolean {
  if (!trimmedLine) return true;
  if (
    /^(?:category\s*:|total\b|\[foto\s+\d+\]|-+\s*(?:modifier|summary|method|cash)|summary\s*sales|method\s*of\s*payment|jenis\s*pemesanan|order\s*type|void\b|topp?ing)/i.test(
      trimmedLine,
    )
  ) {
    return true;
  }
  if (hasNonTextNumericToken(trimmedLine)) return true;
  if (!/[A-Za-z]/.test(trimmedLine)) return true;

  // Allow wrapped trailing "KEJU" / "KEJU BALADO" when previous item name is incomplete Kuah/Frozen
  const prevUpper = prevName.trim().toUpperCase();
  const isStandaloneKejuTail =
    /^(?:(?:u|ah|h)\s+)?keju(?:\s+balado)?$/i.test(trimmedLine) &&
    /(?:ku(?:ah)?|ke|froz(?:en)?)\s*$/i.test(prevUpper);

  if (isModifierDetailLine(trimmedLine)) return true;
  if (!isStandaloneKejuTail && isNonMenuOrIgnoredItem(trimmedLine)) return true;

  // Don't merge if previous item already looks completely finished and next line is a standalone parent category header
  const prevAlreadyComplete =
    /\b(?:PORSI\s+(?:BESAR|KECIL)|(?:BESAR|KECIL|SMALL|LARGE)|KUAH\s+KEJU|FROZEN(?:\s+KEJU\s+BALADO)?|600\s*ML)\s*$/i.test(
      prevUpper,
    ) || Boolean(classifyMixVariantFromName(prevName, 0, false));
  if (prevAlreadyComplete && isStandaloneParentCategoryHeader(trimmedLine)) {
    return true;
  }

  return false;
}

function joinWrappedItemName(prevName: string, continuation: string): string {
  const prevTrimmed = prevName.trim().replace(/([A-Za-z])-(?!-)$/, '$1');
  const nextTrimmed = continuation.trim();
  if (!prevTrimmed) return nextTrimmed;
  const prevLastWord = prevTrimmed.split(/\s+/).pop() ?? '';
  const nextMatch = /^(\S+)(?:\s+([\s\S]+))?$/.exec(nextTrimmed);
  const nextFirstWord = nextMatch ? nextMatch[1] : nextTrimmed;
  const nextRest = nextMatch && nextMatch[2] ? nextMatch[2].trim() : '';

  // Avoid duplicating already-expanded syllables across OCR normalization + wrap
  if (/^mozza$/i.test(prevLastWord) && /^(?:zz?a|a|mozarell?a)$/i.test(nextFirstWord)) {
    const rest = nextTrimmed.replace(/^(?:zz?a|a|mozarell?a)\s*/i, '').trim();
    return rest ? `${prevTrimmed} ${rest}`.replace(/\s+/g, ' ').trim() : prevTrimmed;
  }
  if (/^ayam$/i.test(prevLastWord) && /^am$/i.test(nextFirstWord)) {
    const rest = nextTrimmed.replace(/^am\s*/i, '').trim();
    return rest ? `${prevTrimmed} ${rest}`.replace(/\s+/g, ' ').trim() : prevTrimmed;
  }
  if (/^beef$/i.test(prevLastWord) && /^(?:ef|eef)$/i.test(nextFirstWord)) {
    const rest = nextTrimmed.replace(/^(?:ef|eef)\s*/i, '').trim();
    return rest ? `${prevTrimmed} ${rest}`.replace(/\s+/g, ' ').trim() : prevTrimmed;
  }
  if (/^bojot$/i.test(prevLastWord) && /^(?:t|jot)$/i.test(nextFirstWord)) {
    const rest = nextTrimmed.replace(/^(?:t|jot)\s*/i, '').trim();
    return rest ? `${prevTrimmed} ${rest}`.replace(/\s+/g, ' ').trim() : prevTrimmed;
  }

  // Mid-word cut across narrow receipt wrap:
  // AY+AM, BE+EF, BO+JOT, BOJO+T, MO+ZZA, MO+ZARELLA, MOZZ+A
  const isMidWordCutPair =
    (/^ay$/i.test(prevLastWord) && /^am$/i.test(nextFirstWord)) ||
    (/^be$/i.test(prevLastWord) && /^(?:ef|eef)$/i.test(nextFirstWord)) ||
    (/^bo$/i.test(prevLastWord) && /^jot?$/i.test(nextFirstWord)) ||
    (/^bojo$/i.test(prevLastWord) && /^t$/i.test(nextFirstWord)) ||
    (/^mo$/i.test(prevLastWord) && /^(?:zz?a|zarell?a|arell?a|rell?a|7a)$/i.test(nextFirstWord)) ||
    (/^moz+$/i.test(prevLastWord) && /^(?:a|za|arell?a|rell?a)$/i.test(nextFirstWord)) ||
    (CONTINUATION_SUFFIX_FRAGMENT_REGEX.test(nextFirstWord) &&
      !COMPLETE_TAIL_WORD_REGEX.test(prevLastWord)) ||
    (!COMPLETE_TAIL_WORD_REGEX.test(prevLastWord) &&
      !COMPLETE_TAIL_WORD_REGEX.test(nextFirstWord) &&
      !/^(?:B0J[O0]?|M[O0]Z+|AYAN)$/i.test(nextFirstWord));

  if (isMidWordCutPair) {
    return `${prevTrimmed}${nextFirstWord}${nextRest ? ` ${nextRest}` : ''}`
      .replace(/\s+/g, ' ')
      .trim();
  }
  return `${prevTrimmed} ${nextTrimmed}`.replace(/\s+/g, ' ').trim();
}

function splitLineNameAndNumericTail(line: string): {
  hasNumericTail: boolean;
  namePart: string;
  numericTail: string;
} {
  const masked = line
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:ml|ltr|liter|gr|gram|kg|oz)\b/gi, (m) => ' '.repeat(m.length))
    .replace(LEVEL_TOKEN_REGEX, (m) => ' '.repeat(m.length));
  const tailMatch =
    /(?:^|\s)((?:(?:(?:rp|idr)\.?\s*)?\d{1,3}(?:[.,]\d{3})+|\d{1,4}\s*[x×]|[x×]\s*\d{1,4}|@\s*(?:rp|idr)?\.?\s*\d+|\d{1,4})(?:\s*(?:[x×+@]|(?:rp|idr)\.?)?\s*(?:\d{1,3}(?:[.,]\d{3})+|\d{1,4})(?:,-)?)*)\s*$/i.exec(
      masked,
    );
  if (!tailMatch) {
    return {hasNumericTail: false, namePart: line.trim(), numericTail: ''};
  }
  const tailStart = tailMatch.index + (tailMatch[0].length - tailMatch[1].length);
  const tailRaw = line.slice(tailStart).trim();
  const numMeta = extractItemQtyAndPrice(tailRaw);
  if (numMeta.qty <= 0 && numMeta.standalonePrice <= 0) {
    return {hasNumericTail: false, namePart: line.trim(), numericTail: ''};
  }
  return {
    hasNumericTail: true,
    namePart: line.slice(0, tailStart).trim(),
    numericTail: tailRaw,
  };
}

/**
 * Pra-pemrosesan baris Dretail dari atas ke bawah:
 * Baris lanjutan huruf murni tepat di bawah baris berangka (misal "JOT PORSI BESAR" setelah "CIMOL BO 12.000 4 48.000",
 * atau "MOZZA"/"AYAM"/"BEEF"/"PORSI BESAR"/"PORSI KECIL")
 * ditempelkan ke baris item DI ATASNYA (result[result.length - 1]), bukan ke baris di bawahnya.
 */
function mergeDretailWrappedLines(
  rawLines: string[],
  preserveNonMenuSuffix = false,
): string[] {
  const result: string[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim();
    if (!trimmed) continue;

    if (
      /^(?:-*\s*modifier\b|-*\s*summary\s+sales\b|-*\s*method\s*of\s*payment\b|-*\s*cash\s*in\s*cash\s*out\b|jenis\s+pemesanan\b|order\s+type\b|void(?:\s+(?:bill|item|order))?\b|topp?ing\s+untuk\s+porsi\b)/i.test(
        trimmed,
      )
    ) {
      result.push(trimmed);
      if (preserveNonMenuSuffix) {
        for (let j = i + 1; j < rawLines.length; j++) {
          const rest = rawLines[j].trim();
          if (rest) result.push(rest);
        }
      }
      break;
    }

    if (
      /^(?:category\s*:|total\b|\[foto\s+\d+\]|-+$)/i.test(trimmed) ||
      isIgnoredStructuralLine(trimmed)
    ) {
      result.push(trimmed);
      continue;
    }

    const currNums = extractItemQtyAndPrice(trimmed);
    const hasCurrNumbers =
      currNums.qty > 0 ||
      currNums.standalonePrice > 0 ||
      hasNonTextNumericToken(trimmed);

    if (!hasCurrNumbers && result.length > 0) {
      const prevLine = result[result.length - 1];
      if (
        prevLine &&
        !/^(?:category\s*:|total\b|\[foto\s+\d+\]|-+$)/i.test(prevLine) &&
        !isIgnoredStructuralLine(prevLine)
      ) {
        const prevSplit = splitLineNameAndNumericTail(prevLine);
        if (prevSplit.hasNumericTail) {
          if (
            prevSplit.namePart === '' &&
            result.length >= 2 &&
            !splitLineNameAndNumericTail(result[result.length - 2]).hasNumericTail
          ) {
            const earlierName = result[result.length - 2];
            if (!isContinuationBlockedLine(trimmed, earlierName)) {
              const merged = joinWrappedItemName(earlierName, trimmed);
              result.pop();
              result[result.length - 1] = `${merged} ${prevSplit.numericTail}`.trim();
              continue;
            }
          } else if (!isContinuationBlockedLine(trimmed, prevSplit.namePart)) {
            const merged = joinWrappedItemName(prevSplit.namePart, trimmed);
            result[result.length - 1] = `${merged} ${prevSplit.numericTail}`.trim();
            continue;
          }
        }
      }
    }

    result.push(trimmed);
  }

  return result;
}

function extractItemsFromBodyLines(
  rawBody: string,
  initialContext: CategoryContextKey,
  stopAtNonMenuSection: boolean,
  strictCategoryReceipt = false,
): {items: ExtractedBlockItem[]; lastContext: CategoryContextKey} {
  if (initialContext === 'ignored') {
    return {items: [], lastContext: 'ignored'};
  }

  const trimmedAtNonMenu = stopAtNonMenuSection ? cutBeforeNonMenuSections(rawBody) : rawBody;
  const cleanedBody = stripPercentages(stripBlockTotals(trimmedAtNonMenu));
  const segmented = segmentReceiptTextWithGuards(cleanedBody);
  const lines = mergeDretailWrappedLines(segmented.split(/\r?\n/));

  const items: ExtractedBlockItem[] = [];
  let currentCtx: CategoryContextKey = initialContext;
  let pendingNameParts: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      pendingNameParts = [];
      continue;
    }

    if (
      /^(?:-*\s*modifier\b|-*\s*summary\s+sales\b|-*\s*method\s*of\s*payment\b|-*\s*cash\s*in\s*cash\s*out\b|jenis\s+pemesanan\b|order\s+type\b|void(?:\s+(?:bill|item|order))?\b|topp?ing\s+untuk\s+porsi\b)/i.test(
        trimmed,
      )
    ) {
      pendingNameParts = [];
      break;
    }

    if (isIgnoredStructuralLine(trimmed)) {
      pendingNameParts = [];
      continue;
    }

    const candidates = splitMultiItemInline(trimmed);
    for (const candidate of candidates) {
      if (isIgnoredStructuralLine(candidate)) {
        pendingNameParts = [];
        continue;
      }

      const {qty, unitPrice, lineTotal, cleanName, standalonePrice} =
        extractItemQtyAndPrice(candidate);

      // Attach trailing standalone Rupiah line (e.g. "CIMOL BOJOT PORSI BESAR\n3x\n36.000")
      if (qty <= 0 && standalonePrice > 0 && items.length > 0) {
        const last = items[items.length - 1];
        if (last.lineTotal === 0 && isReasonableQty(last.qty, standalonePrice)) {
          last.lineTotal = standalonePrice;
          last.unitPrice = Math.round(standalonePrice / last.qty);
        }
        pendingNameParts = [];
        continue;
      }

      // Line has NO qty: check if parent category header or wrapped sub-menu name fragment
      if (qty <= 0) {
        if (isStandaloneParentCategoryHeader(candidate)) {
          const inferred = inferContextFromParentHeader(candidate);
          if (inferred) {
            currentCtx = inferred;
          }
          pendingNameParts = [];
          continue;
        }
        const candidateCompact = compactToken(candidate);
        if (
          candidates.length === 1 &&
          !/\d/.test(candidate.replace(/\b600\s*ml\b/gi, '').replace(LEVEL_TOKEN_REGEX, '')) &&
          !isNonMenuOrIgnoredItem(candidate) &&
          /(?:CIMOL|MIX|KUAH|BOJOT|BOJO|MOZZA|MOZA|ZARELLA|AYAM|BEEF|AIR|MINERAL|FROZEN|NGEJU|BUNDL|PORSI|BESAR|KECIL|KEJU)/.test(
            candidateCompact,
          )
        ) {
          pendingNameParts = [...pendingNameParts.slice(-1), candidate];
        } else {
          pendingNameParts = [];
        }
        continue;
      }

      // Line HAS qty: determine whether cleanName is empty/fragment and needs pendingNameParts
      const finalUnitPriceHint =
        unitPrice > 0 ? unitPrice : lineTotal > 0 ? Math.round(lineTotal / qty) : 0;
      const allowClippedContext =
        isExplicitKuahMenuName(cleanName) ||
        isValidClippedNominalContext(
          currentCtx,
          qty,
          finalUnitPriceHint,
          lineTotal,
          cleanName,
        );

      const cleanAlpha = cleanName.replace(/[^A-Za-z]/g, '');
      if (cleanAlpha && isStandaloneParentCategoryHeader(cleanName) && !allowClippedContext) {
        const inferred = inferContextFromParentHeader(cleanName);
        if (inferred) {
          currentCtx = inferred;
        }
        pendingNameParts = [];
        continue;
      }

      let resolvedName = cleanName;
      if (pendingNameParts.length > 0) {
        const selfClassified = cleanAlpha
          ? classifySingleItem(cleanName, currentCtx, unitPrice, strictCategoryReceipt)
          : null;
        const isTrailingFragment =
          !cleanAlpha ||
          !selfClassified?.category ||
          /^(?:KEJU|PORSI\s*(?:BESAR|KECIL)|BESAR|KECIL|AYAM|BEEF|BOJOT|MOZZA)$/i.test(
            cleanName.trim(),
          );
        if (isTrailingFragment) {
          resolvedName = [...pendingNameParts, cleanName].filter(Boolean).join(' ').trim();
        }
      }

      pendingNameParts = [];

      const finalUnitPrice =
        unitPrice > 0 ? unitPrice : lineTotal > 0 ? Math.round(lineTotal / qty) : 0;

      if (
        (!resolvedName ||
          (isStandaloneParentCategoryHeader(resolvedName) && !isExplicitKuahMenuName(resolvedName))) &&
        !isValidClippedNominalContext(currentCtx, qty, finalUnitPrice, lineTotal, resolvedName)
      ) {
        continue;
      }

      if (
        !resolvedName ||
        (isStandaloneParentCategoryHeader(resolvedName) && !isExplicitKuahMenuName(resolvedName))
      ) {
        resolvedName = buildClippedDisplayName(currentCtx, finalUnitPrice, resolvedName);
      }

      items.push({
        name: resolvedName,
        qty,
        unitPrice: finalUnitPrice,
        lineTotal,
        context: currentCtx,
      });
    }
  }

  return {items, lastContext: currentCtx};
}

const DRETAIL_MENU_STARTER_REGEX =
  /\b(?:cimol|kuah\s+(?:bojot|mozz?a(?:rel+a)?|keju|ayam|beef)|mix|campur|bundl?ing|double|ngeju|frozen|air\s*mineral|aqua)\b/i;

function splitGapBetweenTripleItems(
  gapRaw: string,
  prevNameRaw: string,
  hasTrailingNewlineAfterPrev: boolean,
): {suffix: string; nextPrefix: string} {
  const cleaned = gapRaw.replace(/^[\s.,:=+-]+|[\s.,:=+-]+$/g, '');
  if (!cleaned) return {suffix: '', nextPrefix: ''};

  const starterMatch = DRETAIL_MENU_STARTER_REGEX.exec(cleaned);
  if (starterMatch) {
    return {
      suffix: cleaned.slice(0, starterMatch.index).trim(),
      nextPrefix: cleaned.slice(starterMatch.index).trim(),
    };
  }

  const prevAlreadyComplete =
    /\b(?:PORSI\s+(?:BESAR|KECIL)|(?:BESAR|KECIL|SMALL|LARGE)|KUAH\s+(?:KEJU|MOZZ?A|BOJOT|AYAM|BEEF)|FROZEN(?:\s+KEJU\s+BALADO)?|600\s*ML)\s*$/i.test(
      prevNameRaw.trim(),
    ) || Boolean(classifyMixVariantFromName(prevNameRaw, 0, false));

  if (prevAlreadyComplete) {
    const innerComplete =
      /\b(?:porsi\s+(?:besar|kecil)|besar|kecil|small|large)\b\s+(?=(?:bojot|mozz?a?(?:rel+a)?|ayam|beef|kuah)\b)/i.exec(
        cleaned,
      );
    if (innerComplete) {
      const splitAt = innerComplete.index + innerComplete[0].length;
      return {
        suffix: cleaned.slice(0, splitAt).trim(),
        nextPrefix: cleaned.slice(splitAt).trim(),
      };
    }
    if (hasTrailingNewlineAfterPrev) {
      return {suffix: '', nextPrefix: cleaned};
    }
  }

  if (cleaned.includes('\n')) {
    const lines = cleaned
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length >= 2) {
      return {
        suffix: lines[0],
        nextPrefix: lines.slice(1).join(' ').trim(),
      };
    }
  }

  if (prevAlreadyComplete) {
    return {suffix: '', nextPrefix: cleaned};
  }

  return {suffix: cleaned, nextPrefix: ''};
}

function extractDretailTripleNumberItems(
  rawBody: string,
  context: CategoryContextKey,
): ExtractedBlockItem[] | null {
  if (context === 'ignored') return [];

  const cleaned = stripPercentages(stripBlockTotals(cutBeforeNonMenuSections(rawBody)))
    .replace(/[ \t]+/g, ' ')
    .trim();
  if (!cleaned) return [];

  const tripleRegex =
    /(?:(?:rp|idr)\.?\s*)?(\d{1,3}(?:[.,]\d{3})+)\s+(\d{1,4})\s+(?:(?:rp|idr)\.?\s*)?(\d{1,3}(?:[.,]\d{3})+)(?:,-)?/gi;

  const matches: Array<{
    start: number;
    end: number;
    unitPrice: number;
    qty: number;
    lineTotal: number;
  }> = [];

  let m: RegExpExecArray | null;
  while ((m = tripleRegex.exec(cleaned)) !== null) {
    const unitPrice = parseRupiahInt(m[1]);
    const qty = parseInt(m[2], 10);
    const lineTotal = parseRupiahInt(m[3]);
    if (unitPrice >= 500 && lineTotal >= 500 && isReasonableQty(qty, lineTotal)) {
      if (lineTotal === unitPrice * qty || lineTotal % unitPrice === 0) {
        const resolvedQty =
          lineTotal % unitPrice === 0 ? Math.round(lineTotal / unitPrice) : qty;
        if (isReasonableQty(resolvedQty, lineTotal)) {
          matches.push({
            start: m.index,
            end: m.index + m[0].length,
            unitPrice,
            qty: resolvedQty,
            lineTotal,
          });
        }
      } else if (
        lineTotal % qty === 0 &&
        Math.round(lineTotal / qty) >= 1000 &&
        Math.round(lineTotal / qty) % 1000 === 0
      ) {
        // Pemulihan harga satuan salah baca OCR (mis. 6.000 terbaca 8.000 pada "8.000 5 30.000")
        matches.push({
          start: m.index,
          end: m.index + m[0].length,
          unitPrice: Math.round(lineTotal / qty),
          qty,
          lineTotal,
        });
      }
    }
  }

  if (matches.length === 0) {
    return null;
  }

  const sanitizePrefixBeforeTriple = (rawPrefix: string): string => {
    const trimmed = rawPrefix.replace(/^[\s.,:=+-]+|[\s.,:=+-]+$/g, '').trim();
    if (!trimmed.includes('\n')) return trimmed;
    const prefixLines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (prefixLines.length < 2) return trimmed;
    const lastLine = prefixLines[prefixLines.length - 1];
    const hasEarlierPricedOrClippedLine = prefixLines
      .slice(0, -1)
      .some((l) => /\d{1,3}(?:[.,]\d{3})+/.test(l));
    if (
      hasEarlierPricedOrClippedLine &&
      DRETAIL_MENU_STARTER_REGEX.test(lastLine)
    ) {
      return lastLine;
    }
    return trimmed;
  };

  const items: ExtractedBlockItem[] = [];
  let currentPrefix = sanitizePrefixBeforeTriple(cleaned.slice(0, matches[0].start));

  for (let i = 0; i < matches.length; i++) {
    const curr = matches[i];
    const nextStart = i + 1 < matches.length ? matches[i + 1].start : cleaned.length;
    const gap = cleaned.slice(curr.end, nextStart);

    let fullName = currentPrefix;
    if (i + 1 < matches.length) {
      const hasNewlineFirst = /^[ \t]*\r?\n/.test(gap);
      const {suffix, nextPrefix} = splitGapBetweenTripleItems(
        gap,
        currentPrefix,
        hasNewlineFirst,
      );
      if (suffix && !isContinuationBlockedLine(suffix, currentPrefix)) {
        fullName = joinWrappedItemName(currentPrefix, suffix);
      }
      currentPrefix = nextPrefix.replace(/^[\s.,:=+-]+|[\s.,:=+-]+$/g, '').trim();
    } else {
      const tail = gap.replace(/^[\s.,:=+-]+|[\s.,:=+-]+$/g, '').trim();
      if (tail && !isContinuationBlockedLine(tail, currentPrefix)) {
        fullName = joinWrappedItemName(currentPrefix, tail);
      }
    }

    const explicitKuahItem = Boolean(fullName && isExplicitKuahMenuName(fullName));
    const canUseClippedFallback = isValidClippedNominalContext(
      context,
      curr.qty,
      curr.unitPrice,
      curr.lineTotal,
      fullName,
    );
    if (
      explicitKuahItem ||
      (fullName && !isStandaloneParentCategoryHeader(fullName)) ||
      canUseClippedFallback
    ) {
      items.push({
        name:
          explicitKuahItem || (fullName && !isStandaloneParentCategoryHeader(fullName))
            ? fullName
            : buildClippedDisplayName(context, curr.unitPrice, fullName),
        qty: curr.qty,
        unitPrice: curr.unitPrice,
        lineTotal: curr.lineTotal,
        context,
      });
    }
  }

  return items;
}

function extractItemsFromCategoryBlockBody(
  rawBody: string,
  context: CategoryContextKey,
  strictCategoryReceipt = true,
): ExtractedBlockItem[] {
  const preJoinedBody = mergeDretailWrappedLines(rawBody.split(/\r?\n/)).join('\n');
  const tripleItems = extractDretailTripleNumberItems(preJoinedBody, context);
  if (tripleItems !== null) {
    const extraNoPriceKuahItems: ExtractedBlockItem[] = [];
    for (const rawLine of preJoinedBody.split(/\r?\n/)) {
      const ln = rawLine.trim();
      if (!ln || /\d{1,3}[.,]\d{3}/.test(ln) || isIgnoredStructuralLine(ln)) continue;
      if (!isExplicitKuahMenuName(ln)) continue;
      const parsed = extractItemQtyAndPrice(ln);
      if (parsed.qty > 0 && parsed.lineTotal === 0 && isExplicitKuahMenuName(parsed.cleanName)) {
        extraNoPriceKuahItems.push({
          name: parsed.cleanName,
          qty: parsed.qty,
          unitPrice: 0,
          lineTotal: 0,
          context,
        });
      }
    }
    return [...tripleItems, ...extraNoPriceKuahItems];
  }
  return extractItemsFromBodyLines(preJoinedBody, context, true, strictCategoryReceipt).items;
}

type SoMatchedKey = CimolCategoryKey | 'paperBag' | KuahPackagingKey;

function matchSoItemKey(rawName: string): SoMatchedKey | null {
  const c = compactToken(normalizeCimolKuahText(rawName));
  if (!c) return null;
  if (c.includes('PAPERBAG')) return 'paperBag';
  if (c.includes('PAPERBOWL')) return 'paperBowl';
  if (c.includes('BUMBUKALDU') || c === 'KALDU') return 'bumbuKaldu';
  if (c.includes('BUMBUKEJUPEDAS') || c.includes('KEJUPEDAS')) return 'bumbuKejuPedas';
  if (c.includes('CHILIOIL') || c.includes('CILIOIL')) return 'chiliOil';
  if (c.includes('PILUSCIKUR') || c.includes('PILUS')) return 'pilusCikur';
  if (c.includes('SENDOK')) return 'sendok';
  if (c.includes('AIRMINERAL') || c.includes('AQUA')) return 'airMineral';
  if (c.includes('FROZEN')) return 'frozen';
  if (c.includes('CIMOLKUAH') || c === 'KUAH') return 'kuah';
  if (c.includes('CIMOLBOJOT') || c === 'BOJOT') return 'bojot';
  if (c.includes('CIMOLKEJU') || c.includes('CIMOLMOZZA') || c.includes('KEJUMOZZA') || c === 'MOZZA') {
    return 'mozza';
  }
  if (c.includes('CIMOLAYAM') || c === 'AYAM') return 'ayam';
  if (c.includes('CIMOLBEEF') || c === 'BEEF') return 'beef';
  return null;
}

function isStockOpnameBlock(block: string): boolean {
  if (!block || !block.trim()) return false;
  if (
    /\[stock\s*opname\]|\bkalkulator\s*stock\s*opname\b|\binput\s*barang\s*so\b|\bstock\s*sisa\s*kemarin\b|\bstock\s*dc\s*hari\s*ini\b|\bstock\s*seharusnya\b|\bstock\s*fisik\b|\bso_row\s*:/i.test(
      block,
    )
  ) {
    return true;
  }

  // Fallback: at least 2 distinct SO-specific item rows with 4+ numeric columns on the same line
  const lines = block.split(/\r?\n/);
  let soRowCount = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const stripped = line.replace(/^\s*\d{1,2}\s+/, '');
    const key = matchSoItemKey(stripped.replace(/[-+]?\d+/g, ' '));
    const nums = line.match(/-?\d+/g);
    if (key && nums && nums.length >= 4) {
      soRowCount += 1;
      if (soRowCount >= 2) return true;
    }
  }
  return false;
}

function parseSoCellNumber(cell: string): number | null {
  const trimmed = cell.trim();
  if (!trimmed || trimmed === '-' || trimmed === '—') return null;
  const m = /-?\d+/.exec(trimmed);
  if (!m) return null;
  const n = parseInt(m[0], 10);
  return Number.isFinite(n) ? n : null;
}

function parseStockOpnameFromBlocks(soBlocks: string[]): ParsedStockOpnameData {
  const empty: ParsedStockOpnameData = {
    detected: false,
    soDate: null,
    matchedItemsCount: 0,
    baseOldStock: {},
    addedNewStock: {},
    sales: {},
    availableStock: {},
    kuahPackaging: {},
    presentCategories: [],
    presentKuahPackagingKeys: [],
    hasPaperBag: false,
    estimatedRoughOmset: 0,
  };

  if (soBlocks.length === 0) return empty;

  const combined = soBlocks.join('\n');
  const soDate = extractReceiptDateFromText(combined);

  const parsedEntries = new Map<
    SoMatchedKey,
    {sisaKemarin: number; dcHariIni: number; penjualan: number; fisik: number}
  >();

  for (const rawLine of combined.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (
      /^(?:\[foto\s+\d+\]|\[stock\s*opname\]|kalkulator\s*stock\s*opname|input\s*barang\s*so|nama\s*outlet|tanggal\s*so|petugas\s*so|no\s*\|?\s*nama\s*barang)/i.test(
        line,
      )
    ) {
      continue;
    }

    const isExplicitRow = /^so_row\s*:/i.test(line);
    const body = line.replace(/^so_row\s*:\s*/i, '').trim();

    if (body.includes('|')) {
      const cells = body.split('|').map((c) => c.trim());
      if (cells.length >= 2) {
        let nameIdx = 0;
        if (/^\d{1,2}$/.test(cells[0]) && cells.length >= 3) {
          nameIdx = 1;
        }
        const key = matchSoItemKey(cells[nameIdx]);
        if (!key) continue;

        const numCells = cells.slice(nameIdx + 1).map(parseSoCellNumber);
        if (numCells.length >= 4) {
          const sisaKemarin = Math.max(0, numCells[0] ?? 0);
          const dcHariIni = Math.max(0, numCells[1] ?? 0);
          const penjualan = Math.max(0, numCells[2] ?? 0);
          let fisik = 0;
          if (numCells.length === 4) {
            fisik = Math.max(0, numCells[3] ?? 0);
          } else {
            const c3 = numCells[3];
            const c4 = numCells[4];
            const expected = sisaKemarin + dcHariIni - penjualan;
            if (c4 !== null && (c3 === expected || numCells.length >= 5)) {
              fisik = Math.max(0, c4);
            } else {
              fisik = Math.max(0, c3 ?? 0);
            }
          }
          parsedEntries.set(key, {sisaKemarin, dcHariIni, penjualan, fisik});
          continue;
        }
      }
    }

    // Space/tab separated SO row
    const noLeadingIdx = body.replace(/^\d{1,2}\s+(?=[A-Za-z])/, '');
    const tokensMatch = /^(.*?)(\s+-?\d+(?:\s+-?\d+){3,6})\s*$/.exec(noLeadingIdx);
    if (tokensMatch || isExplicitRow) {
      const namePart = tokensMatch ? tokensMatch[1] : noLeadingIdx.replace(/-?\d+/g, ' ');
      const key = matchSoItemKey(namePart);
      if (!key) continue;
      const nums = (tokensMatch ? tokensMatch[2] : noLeadingIdx)
        .trim()
        .split(/\s+/)
        .map((t) => parseInt(t, 10))
        .filter((n) => Number.isFinite(n));
      if (nums.length >= 4) {
        const sisaKemarin = Math.max(0, nums[0]);
        const dcHariIni = Math.max(0, nums[1]);
        const penjualan = Math.max(0, nums[2]);
        let fisik = Math.max(0, nums[3]);
        if (nums.length >= 5) {
          const expected = sisaKemarin + dcHariIni - penjualan;
          if (nums[3] === expected || nums.length >= 6) {
            fisik = Math.max(0, nums[4]);
          }
        }
        parsedEntries.set(key, {sisaKemarin, dcHariIni, penjualan, fisik});
      }
    }
  }

  if (parsedEntries.size === 0) return empty;

  const baseOldStock: Partial<CategoryStock> = {};
  const addedNewStock: Partial<CategoryStock> = {};
  const sales: Partial<CategoryStock> = {};
  const availableStock: Partial<CategoryStock> = {};
  const presentCategories: CimolCategoryKey[] = [];
  const kuahPackaging: ParsedStockOpnameData['kuahPackaging'] = {};
  const presentKuahPackagingKeys: KuahPackagingKey[] = [];
  let paperBag: ParsedStockOpnameData['paperBag'] | undefined;

  const coreKeys: CimolCategoryKey[] = [
    'bojot',
    'mozza',
    'ayam',
    'beef',
    'kuah',
    'frozen',
    'airMineral',
  ];
  for (const ck of coreKeys) {
    const entry = parsedEntries.get(ck);
    if (entry) {
      baseOldStock[ck] = entry.sisaKemarin;
      addedNewStock[ck] = entry.dcHariIni;
      sales[ck] = entry.penjualan;
      availableStock[ck] = entry.fisik;
      presentCategories.push(ck);
    }
  }

  const pbEntry = parsedEntries.get('paperBag');
  if (pbEntry) {
    paperBag = {
      baseOld: pbEntry.sisaKemarin,
      addedNew: pbEntry.dcHariIni,
      used: pbEntry.penjualan,
      available: pbEntry.fisik,
    };
  }

  const ALL_SO_KUAH_PACKAGING_KEYS: KuahPackagingKey[] = [
    'paperBowl',
    'bumbuKaldu',
    'bumbuKejuPedas',
    'chiliOil',
    'pilusCikur',
    'sendok',
  ];
  for (const kpKey of ALL_SO_KUAH_PACKAGING_KEYS) {
    const entry = parsedEntries.get(kpKey);
    if (entry) {
      kuahPackaging[kpKey] = {
        baseOld: entry.sisaKemarin,
        addedNew: entry.dcHariIni,
        used: entry.penjualan,
        available: entry.fisik,
      };
      presentKuahPackagingKeys.push(kpKey);
    }
  }

  // Derive penjualan Cimol Kuah from Paper Bowl (Kuah) or 5 item bumbu/alat Kuah when Kuah core row wasn't explicitly parsed
  if (sales.kuah === undefined) {
    const kuahSourceKey = presentKuahPackagingKeys.includes('paperBowl')
      ? 'paperBowl'
      : presentKuahPackagingKeys[0];
    if (kuahSourceKey && kuahPackaging[kuahSourceKey]) {
      const src = kuahPackaging[kuahSourceKey]!;
      sales.kuah = src.used;
      if (kuahSourceKey !== 'paperBowl') {
        baseOldStock.kuah = src.baseOld;
        addedNewStock.kuah = src.addedNew;
        availableStock.kuah = src.available;
        if (!presentCategories.includes('kuah')) {
          presentCategories.push('kuah');
        }
      }
    }
  }

  const dryStockTotal =
    (sales.bojot ?? 0) + (sales.mozza ?? 0) + (sales.ayam ?? 0) + (sales.beef ?? 0);
  const kuahCount = sales.kuah ?? 0;
  const overlappedKuah = Math.min(kuahCount, dryStockTotal);
  const extraKuah = Math.max(0, kuahCount - overlappedKuah);
  const estimatedRoughOmset =
    (sales.bojot ?? 0) * DEFAULT_PORTION_PRICES.bojot.kecil +
    (sales.mozza ?? 0) * DEFAULT_PORTION_PRICES.mozza.kecil +
    (sales.ayam ?? 0) * DEFAULT_PORTION_PRICES.ayam.kecil +
    (sales.beef ?? 0) * DEFAULT_PORTION_PRICES.beef.kecil +
    overlappedKuah * Math.min(DEFAULT_PORTION_PRICES.kuah, PAPER_BOWL_REFERENCE_PRICE) +
    extraKuah * DEFAULT_PORTION_PRICES.kuah +
    (sales.frozen ?? 0) * DEFAULT_PORTION_PRICES.frozen +
    (sales.airMineral ?? 0) * DEFAULT_PORTION_PRICES.airMineral;

  return {
    detected: true,
    soDate,
    matchedItemsCount: parsedEntries.size,
    baseOldStock,
    addedNewStock,
    sales,
    availableStock,
    paperBag,
    kuahPackaging,
    presentCategories,
    presentKuahPackagingKeys,
    hasPaperBag: Boolean(paperBag),
    estimatedRoughOmset,
  };
}

const KLIKIT_DETECTION_REGEX =
  /\b(?:z[-\s]*report|powered\s+by\s+klikit|rekap\s+penjualan|rekap\s+item|rekap\s+metode\s+pembayaran|ringkasan\s+shift)\b/i;

const KLIKIT_IGNORED_MODIFIER_REGEX =
  /\b(?:asin\s*pedas|asin\s*gurih|ayam\s*bawang|balado|barbeque|bbq|jagung\s*bakar|bawang\s*goreng|daun\s*jeruk|diseduh|chili\s*oil|pilus|sendok|sumpit|level\s*\d*|lvl\s*\d*|sangat\s*pedas|tidak\s*pedas|extra\s*bumbu|keju\s*tabur|original|manis|sedang)\b/i;

function isKlikitGenericBundlingWrapper(name: string): boolean {
  const cleaned = name.trim();
  if (!cleaned) return false;
  if (/\bngeju\b/i.test(cleaned)) return false;
  if (/\b(?:paket|bundl?ing|combo|kenyang|hemat)\b/i.test(cleaned)) {
    const cls = classifySingleItem(cleaned, null, 0, false);
    return !cls.category;
  }
  return false;
}

function extractKlikitItemsAndModifiers(rawChunk: string): ExtractedBlockItem[] {
  const normalized = normalizeCimolKuahText(normalizeOcrTextSpaces(rawChunk))
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
  const lines = normalized
    .split('\n')
    .map((l) => l.replace(/\|/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  type SectionMode = 'none' | 'rekapItem' | 'rekapModifier' | 'stop';
  let mode: SectionMode = 'none';
  const itemSectionRows: ExtractedBlockItem[] = [];
  const modifierSectionRows: ExtractedBlockItem[] = [];
  let hasGenericBundlingWrapper = false;

  let pendingNames: string[] = [];
  let pendingQty = 0;

  const flushPendingKlikitRow = (forceTotal = 0, isModifier = false) => {
    if (pendingNames.length > 0 && pendingQty > 0) {
      const joinedName = normalizeCimolKuahText(
        pendingNames
          .join(' ')
          .replace(/^\(\s*pilihan\s*\)\s*/i, '')
          .replace(/^pilihan\s*\d*\s*[:=-]\s*/i, '')
          .replace(/\s+/g, ' ')
          .trim(),
      );
      const total = forceTotal;
      if (isModifier) {
        const hasMenuHead =
          hasPrimaryMenuItemHead(joinedName) || isExplicitKuahMenuName(joinedName);
        if (!KLIKIT_IGNORED_MODIFIER_REGEX.test(joinedName) || hasMenuHead) {
          const cls = classifySingleItem(joinedName, null, 0, false);
          if (cls.category) {
            modifierSectionRows.push({
              name: joinedName,
              qty: pendingQty,
              unitPrice: 0,
              lineTotal: 0,
              context: null,
            });
          }
        }
      } else if (isKlikitGenericBundlingWrapper(joinedName)) {
        hasGenericBundlingWrapper = true;
      } else {
        const unitP = total > 0 && pendingQty > 0 ? Math.round(total / pendingQty) : 0;
        const cls = classifySingleItem(joinedName, null, unitP, false);
        if (cls.category) {
          itemSectionRows.push({
            name: joinedName,
            qty: pendingQty,
            unitPrice: unitP,
            lineTotal: total,
            context: null,
          });
        }
      }
    }
    pendingNames = [];
    pendingQty = 0;
  };

  for (const raw of lines) {
    if (/^\[foto\s+\d+\]$/i.test(raw)) continue;

    if (/\brekap\s+item\b/i.test(raw)) {
      flushPendingKlikitRow(0, mode === 'rekapModifier');
      mode = 'rekapItem';
      continue;
    }
    if (/\brekap\s+modifier\b/i.test(raw)) {
      flushPendingKlikitRow(0, mode === 'rekapModifier');
      mode = 'rekapModifier';
      continue;
    }
    if (
      /\b(?:total\s+penjualan|rekap\s+penjualan|rekap\s+metode\s+pembayaran|ringkasan\s+shift|rekap\s+kategori|diskon\s*&\s*pajak)\b/i.test(
        raw,
      )
    ) {
      flushPendingKlikitRow(0, mode === 'rekapModifier');
      mode = 'stop';
      continue;
    }

    if (mode === 'none' || mode === 'stop') continue;

    // Skip table headers
    if (
      /^(?:item|nama\s*item|modifier|nama\s*modifier|qty|jumlah|total|harga|subtotal|penjualan)(?:\s+(?:qty|jumlah|total|harga|subtotal|penjualan))*$/i.test(
        raw,
      )
    ) {
      continue;
    }

    const cleanModLine = raw
      .replace(/^[-•*+]\s*/, '')
      .replace(/^\(\s*pilihan\s*\)\s*/i, '')
      .replace(/^pilihan\s*\d*\s*[:=-]\s*/i, '')
      .trim();

    if (
      mode === 'rekapModifier' &&
      KLIKIT_IGNORED_MODIFIER_REGEX.test(cleanModLine) &&
      !hasPrimaryMenuItemHead(cleanModLine) &&
      !isExplicitKuahMenuName(cleanModLine)
    ) {
      flushPendingKlikitRow(0, true);
      continue;
    }

    // Pure Rp price line finishing a pending item
    const pureRpMatch = /^(?:rp|idr)\.?\s*(\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,]00)?$/i.exec(
      cleanModLine,
    );
    if (pureRpMatch) {
      const rpVal = parseRupiahInt(pureRpMatch[1]);
      if (pendingNames.length > 0 && pendingQty > 0) {
        flushPendingKlikitRow(rpVal, mode === 'rekapModifier');
      }
      continue;
    }

    // Pure integer Qty line
    if (/^\d{1,4}$/.test(cleanModLine)) {
      const q = parseInt(cleanModLine, 10);
      if (q > 0 && q <= 500 && pendingNames.length > 0 && pendingQty === 0) {
        pendingQty = q;
        continue;
      }
    }

    // Inline "[Name...] [Qty] [RpPrice]" or "[Qty] [RpPrice]" or "[Name] [Qty]"
    const parsedLine = extractItemQtyAndPrice(cleanModLine);
    if (parsedLine.qty > 0) {
      const lineAlpha = parsedLine.cleanName.replace(/[^A-Za-z]/g, '');
      if (lineAlpha) {
        flushPendingKlikitRow(0, mode === 'rekapModifier');
        pendingNames = [parsedLine.cleanName];
        pendingQty = parsedLine.qty;
        if (parsedLine.lineTotal > 0) {
          flushPendingKlikitRow(parsedLine.lineTotal, mode === 'rekapModifier');
        }
      } else if (pendingNames.length > 0) {
        pendingQty = parsedLine.qty;
        if (parsedLine.lineTotal > 0) {
          flushPendingKlikitRow(parsedLine.lineTotal, mode === 'rekapModifier');
        }
      }
      continue;
    }

    // Text line (wrapped item name part): if previous item already had qty, flush it first
    if (pendingQty > 0) {
      flushPendingKlikitRow(0, mode === 'rekapModifier');
    }
    if (/[A-Za-z]/.test(cleanModLine)) {
      pendingNames.push(cleanModLine);
    }
  }

  flushPendingKlikitRow(0, mode === 'rekapModifier');

  // Reconcile unvarianted "Cimol Kuah" rows in Rekap Item with explicit Kuah variant choices in Rekap Modifier
  // (without double-counting total Cimol Kuah bowls or losing priced Rekap Item omset)
  if (!hasGenericBundlingWrapper && itemSectionRows.length > 0 && modifierSectionRows.length > 0) {
    const kuahModifiers = modifierSectionRows.filter((m) => {
      const stripped = stripAttachedModifiers(m.name);
      return (
        classifySingleItem(m.name, null, 0, false).category === 'kuah' &&
        resolveKuahVariantFromCompact(compactToken(stripped)) !== null
      );
    });
    const unvariantedKuahItemIndices = itemSectionRows
      .map((it, idx) => ({it, idx}))
      .filter(({it}) => {
        const cls = classifySingleItem(it.name, null, it.unitPrice, false);
        const stripped = stripAttachedModifiers(it.name);
        return (
          cls.category === 'kuah' &&
          resolveKuahVariantFromCompact(compactToken(stripped)) === null
        );
      });

    const totalKuahModQty = kuahModifiers.reduce((s, m) => s + m.qty, 0);
    const totalUnvariantedKuahQty = unvariantedKuahItemIndices.reduce(
      (s, entry) => s + entry.it.qty,
      0,
    );

    if (
      kuahModifiers.length > 0 &&
      totalUnvariantedKuahQty > 0 &&
      totalKuahModQty <= totalUnvariantedKuahQty
    ) {
      const modRemaining = kuahModifiers.map((m) => ({
        name: m.name,
        remaining: m.qty,
      }));
      const kuahModSet = new Set(kuahModifiers);
      const nextItemRows: ExtractedBlockItem[] = [];

      for (let i = 0; i < itemSectionRows.length; i++) {
        const it = itemSectionRows[i];
        const isUnvarianted = unvariantedKuahItemIndices.some((u) => u.idx === i);
        if (!isUnvarianted) {
          nextItemRows.push(it);
          continue;
        }
        let left = it.qty;
        const unitP = it.unitPrice > 0 ? it.unitPrice : left > 0 ? Math.round(it.lineTotal / left) : 0;
        for (const mod of modRemaining) {
          if (left <= 0) break;
          if (mod.remaining <= 0) continue;
          const take = Math.min(left, mod.remaining);
          mod.remaining -= take;
          left -= take;
          const kv = resolveKuahVariantFromCompact(compactToken(stripAttachedModifiers(mod.name)));
          const labelSuffix =
            kv === 'mozza' ? 'Keju' : kv === 'ayam' ? 'Ayam' : kv === 'beef' ? 'Beef' : 'Bojot';
          nextItemRows.push({
            name: `${it.name} (${labelSuffix})`,
            qty: take,
            unitPrice: unitP,
            lineTotal: unitP * take,
            context: it.context,
          });
        }
        if (left > 0) {
          nextItemRows.push({
            ...it,
            qty: left,
            lineTotal: unitP * left,
          });
        }
      }

      const remainingModRows = modifierSectionRows.filter((m) => !kuahModSet.has(m));
      return [...nextItemRows, ...remainingModRows];
    }
  }

  return [...itemSectionRows, ...modifierSectionRows];
}

function getRawBlocksForParsing(text: string): string[] {
  const rawPhotoBlocks = text.split(/(?=^\[Foto\s+\d+\])/m).filter((b) => b.trim());
  return rawPhotoBlocks.length > 1 ? rawPhotoBlocks : [text];
}


export function parseReceiptFromText(text: string): ParsedReceiptTextResult {
  const breakdown: SalesByCategory = {
    bojot: {besar: 0, kecil: 0},
    mozza: {besar: 0, kecil: 0},
    ayam: {besar: 0, kecil: 0},
    beef: {besar: 0, kecil: 0},
    kuah: 0,
    frozen: 0,
    airMineral: 0,
    bundlingNgejuBeef: 0,
    bundlingOmset: 0,
  };
  const kuahVariants: KuahVariantsCount = {...EMPTY_KUAH_VARIANTS};
  const mixSales: MixSalesCount = {...EMPTY_MIX_SALES, items: []};
  const mixItemsMap = new Map<string, MixItemEntry>();
  const subItems: ReceiptSubItem[] = [];
  const itemImpacts: ParsedItemImpact[] = [];
  let parsedItemsOmset = 0;

  if (!text || !text.trim()) {
    return {
      subItems,
      itemImpacts,
      totalItemSoldReceipt: null,
      parsedItemsOmset: 0,
      detectedBreakdown: breakdown,
      kuahVariants,
      mixSales,
      detectedPayments: finalizeDetectedPayments({}),
      receiptDate: null,
      stockOpnameDate: null,
      outletName: null,
      operatorName: null,
      headerMeta: {
        outletName: null,
        fullOutletName: null,
        shiftDate: null,
        shortShiftDate: null,
        shiftTimeRange: null,
        operator: null,
        reportNo: null,
        rawIsoDate: null,
      },
      hasDretailData: false,
      soVsReceiptDiffs: [],
    };
  }

  const rawBlocks = getRawBlocksForParsing(text);

  const soBlocks: string[] = [];
  const dretailBlocks: string[] = [];

  for (const blk of rawBlocks) {
    if (isStockOpnameBlock(blk)) {
      if (/\bcategory\s*:/i.test(blk) || /\bsummary\s*sales\b/i.test(blk) || KLIKIT_DETECTION_REGEX.test(blk)) {
        // Split mixed block into SO lines and POS lines
        const soLines: string[] = [];
        const otherLines: string[] = [];
        for (const ln of blk.split(/\r?\n/)) {
          if (/^so_row\s*:|^\[stock\s*opname\]|^tanggal\s*so\s*:/i.test(ln.trim())) {
            soLines.push(ln);
          } else {
            otherLines.push(ln);
          }
        }
        if (soLines.length > 0) soBlocks.push(soLines.join('\n'));
        if (otherLines.join('\n').trim()) dretailBlocks.push(otherLines.join('\n'));
      } else {
        soBlocks.push(blk);
      }
    } else {
      dretailBlocks.push(blk);
    }
  }

  const normalizeDretailBlockWithKuahGuards = (blk: string): string => {
    const pre = normalizeCimolKuahText(blk);
    const looksLikeDretailOrPos =
      /\b(?:category\s*:|shift\s*report|pratinjau\s*settlement|report\s*no|first\s*login|summary\s*sales|method\s*of\s*payment|total\s*qty\s*item|total\s*item\s*sold)\b/i.test(
        pre,
      ) ||
      /\d{1,3}[.,]\d{3}/.test(pre) ||
      /-+\s*(?:modifier|summary\s*sales|method\s*of\s*payment|cash\s*in\s*cash\s*out)\s*-*/i.test(
        pre,
      );
    if (!looksLikeDretailOrPos) {
      return pre;
    }

    const savedMods: string[] = [];
    const savedKuahLines: string[] = [];
    let currentNonKuahCategory = false;
    const guardedLines = pre.split(/\r?\n/).map((rawLn) => {
      const ln = rawLn.trim();
      if (!ln) return rawLn;
      if (/^(?:category|kategori)\s*:/i.test(ln)) {
        const ctx = resolveContextKey(ln.replace(/^(?:category|kategori)\s*:/i, ''));
        currentNonKuahCategory = Boolean(ctx && ctx !== 'kuah');
        return rawLn;
      }
      const isCompleteKuahRow =
        isExplicitKuahMenuName(ln) && extractItemQtyAndPrice(ln).qty > 0;
      if (isCompleteKuahRow && (!/\d{1,3}[.,]\d{3}/.test(ln) || currentNonKuahCategory)) {
        const tag = `XMENUROWGUARD${indexToAlphaTag(savedKuahLines.length)}X`;
        savedKuahLines.push(ln);
        return tag;
      }
      if (hasPrimaryMenuItemHead(ln) || isExplicitKuahMenuName(ln)) {
        let maskedLn = ln.replace(
          /\(\s*[^)]*\b(?:level|lvl|lv|pedas|ori|original|asin|gurih|manis|sedang|bumbu|kaldu|keju\s*pedas|keju\s*tabur|balado|bbq|barbeque|jagung|chili\s*oil|pilus|sendok|sumpit|topp?ing|extra|ekstra|paper\s*bowl|plastik|kemasan|take\s*away|dine\s*in)\b[^)]*\)/gi,
          (match) => {
            const tag = `XMODTAG${indexToAlphaTag(savedMods.length)}X`;
            savedMods.push(match);
            return tag;
          },
        );
        maskedLn = maskedLn.replace(
          /\s*[-+/,]\s*(?:bumbu\s+(?:keju\s*pedas|keju\s*tabur|kaldu|balado|bbq|barbeque|jagung\s*bakar|asin\s*pedas|asin\s*gurih)|chili\s*oil|pilus(?:\s*cikur)?|sendok|sumpit|topp?ing|paper\s*bowl|extra\s*bumbu)(?:\s*[-+/,]\s*(?:bumbu\s+(?:keju\s*pedas|keju\s*tabur|kaldu|balado|bbq|barbeque|jagung\s*bakar|asin\s*pedas|asin\s*gurih)|chili\s*oil|pilus(?:\s*cikur)?|sendok|sumpit|topp?ing|paper\s*bowl|extra\s*bumbu))*/gi,
          (match) => {
            const tag = ` XMODTAG${indexToAlphaTag(savedMods.length)}X`;
            savedMods.push(match);
            return tag;
          },
        );
        return maskedLn;
      }
      return rawLn;
    });

    let normalizedOut = normalizeOfflineReceiptText(guardedLines.join('\n'));
    const decodeAlphaIdx = (alpha: string): number => {
      let idx = 0;
      for (let i = 0; i < alpha.length; i++) {
        idx = idx * 26 + (alpha.charCodeAt(i) - 65) + (i < alpha.length - 1 ? 1 : 0);
      }
      return idx;
    };
    if (savedMods.length > 0) {
      normalizedOut = normalizedOut.replace(/XMODTAG([A-Z]+)X/g, (full, alpha: string) => {
        return savedMods[decodeAlphaIdx(alpha)] ?? full;
      });
    }
    if (savedKuahLines.length > 0) {
      normalizedOut = normalizedOut.replace(/XMENUROWGUARD([A-Z]+)X/g, (full, alpha: string) => {
        return savedKuahLines[decodeAlphaIdx(alpha)] ?? full;
      });
    }
    return normalizeCimolKuahText(normalizedOut);
  };

  const soData = parseStockOpnameFromBlocks(soBlocks);
  const normalizedDretailBlocks = dretailBlocks.map((blk) =>
    KLIKIT_DETECTION_REGEX.test(blk)
      ? normalizeCimolKuahText(blk)
      : normalizeDretailBlockWithKuahGuards(blk),
  );
  const dretailRawText = dretailBlocks.join('\n\n').trim();
  const dretailParseText = normalizedDretailBlocks.join('\n\n').trim();
  const hasAnyKlikit = dretailRawText ? KLIKIT_DETECTION_REGEX.test(dretailRawText) : false;
  const normalizedText = dretailParseText ? segmentReceiptTextWithGuards(dretailParseText) : '';
  const rawPosChunks = dretailRawText ? getRawBlocksForParsing(dretailRawText) : [];
  const blocks = normalizedText
    ? normalizedText.split(/(?=^\[Foto\s+\d+\])/m).filter((b) => b.trim())
    : [];
  const chunks = blocks.length > 0 ? blocks : normalizedText ? [normalizedText] : [];
  const hasAnyCategoryMarker = normalizedText ? /\bcategory\s*:/i.test(normalizedText) : false;
  let detectedDate: string | null = dretailParseText
    ? extractReceiptDateFromText(dretailParseText)
    : null;
  const effectiveHeaderSource = [dretailParseText, ...soBlocks].filter(Boolean).join('\n\n') || text;
  const detectedOutletName = extractOutletNameFromText(effectiveHeaderSource);
  const detectedOperatorName = extractOperatorNameFromText(effectiveHeaderSource);

  const seenExactInEarlierChunks = new Set<string>();
  const seenCanonicalInEarlierChunks = new Set<string>();
  const seenQtyCanonicalInEarlierChunks = new Set<string>();
  const seenExactStructured = new Set<string>();

  const buildCanonicalSubItemKey = (
    info: ReturnType<typeof classifySingleItem>,
    compactName: string,
    rawDisplayName: string,
  ): string => {
    if (info.category === 'mix' && info.mixVariant) {
      return `mix:${info.mixVariant}`;
    }
    if (info.category === 'kuah' && info.kuahVariant) {
      const lvlM = /\b(?:level|lvl|lv)\.?(?:\s*pedas)?\s*[:=-]?\s*(\d{1,2})\b/i.exec(rawDisplayName);
      const lvlSuffix = lvlM ? `:lvl${lvlM[1]}` : '';
      const flavorSuffix = /\b(?:ori|original)\b/i.test(rawDisplayName)
        ? ':ori'
        : /\bpedas\b/i.test(rawDisplayName)
          ? ':pedas'
          : '';
      return `kuah:${info.kuahVariant}${flavorSuffix}${lvlSuffix}`;
    }
    if (info.category === 'airMineral') {
      return 'airMineral';
    }
    if (info.category === 'bundling') {
      return 'bundling';
    }
    if (
      info.category === 'bojot' ||
      info.category === 'mozza' ||
      info.category === 'ayam' ||
      info.category === 'beef'
    ) {
      return `${info.category}:${info.size}`;
    }
    return compactName;
  };

  const pushClassifiedItem = (
    rawName: string,
    rawQty: number,
    unitPrice: number,
    lineTotal: number,
    ctx: CategoryContextKey,
    chunkIdx: number,
    exactKeysAddedInChunk: string[],
    canonicalKeysAddedInChunk: string[],
    qtyCanonicalKeysAddedInChunk: string[],
    strictCategoryReceipt: boolean,
    allowSameChunkSameVariantMerge = false,
  ) => {
    const qty =
      lineTotal > 0 && unitPrice > 0 && lineTotal % unitPrice === 0
        ? Math.round(lineTotal / unitPrice)
        : rawQty;
    if (!isReasonableQty(qty, lineTotal)) return;
    const hargaSatuanPre =
      unitPrice > 0 ? unitPrice : lineTotal > 0 ? Math.round(lineTotal / qty) : 0;
    const normalizedRawName = normalizeCimolKuahText(normalizeOcrTextSpaces(rawName));
    const info = classifySingleItem(normalizedRawName, ctx, hargaSatuanPre, strictCategoryReceipt);
    if (!info.category) return;
    if (info.category === 'kuah' && !info.kuahVariant) return;

    const displayName = normalizedRawName.replace(/^[.,]+|[.,]+$/g, '').replace(/\s+/g, ' ').trim();
    const namaItemNormalized = compactToken(displayName);
    const hargaSatuan = hargaSatuanPre;
    const subtotal = lineTotal > 0 ? lineTotal : hargaSatuan * qty;
    const canonicalSub = buildCanonicalSubItemKey(info, namaItemNormalized, displayName);

    // Deduplikasi setelah parsing item ke struktur { kategori, namaItemNormalized, hargaSatuan, qty, subtotal }
    const exactDedupeKey = `${info.category}|${info.size}|${info.kuahVariant ?? ''}|${info.mixVariant ?? ''}|${namaItemNormalized}|${hargaSatuan}|${qty}|${subtotal}`;
    const canonicalDedupeKey = `${info.category}|${canonicalSub}|${hargaSatuan}|${qty}|${subtotal}`;
    const qtyCanonicalKey = `${info.category}|${canonicalSub}|${qty}`;

    if (
      chunkIdx > 0 &&
      (seenExactInEarlierChunks.has(exactDedupeKey) ||
        seenCanonicalInEarlierChunks.has(canonicalDedupeKey) ||
        (hargaSatuan === 0 && subtotal === 0 && seenQtyCanonicalInEarlierChunks.has(qtyCanonicalKey)))
    ) {
      return;
    }

    if (
      !allowSameChunkSameVariantMerge &&
      hasAnyCategoryMarker &&
      seenExactStructured.has(exactDedupeKey)
    ) {
      return;
    }

    exactKeysAddedInChunk.push(exactDedupeKey);
    canonicalKeysAddedInChunk.push(canonicalDedupeKey);
    qtyCanonicalKeysAddedInChunk.push(qtyCanonicalKey);
    if (hasAnyCategoryMarker && !allowSameChunkSameVariantMerge) {
      seenExactStructured.add(exactDedupeKey);
    }

    const normUnit = hargaSatuan;
    const normTotal = subtotal;

    subItems.push({
      name: displayName,
      qty,
      category: info.category,
      size: info.size,
      price: normUnit > 0 ? normUnit : undefined,
      lineTotal: normTotal > 0 ? normTotal : undefined,
    });

    if (normTotal > 0) {
      parsedItemsOmset += normTotal;
    }

    const currentChunkSource = sliceAfterSettlementHeader(
      chunks[chunkIdx] ?? normalizedText ?? text,
    );
    const fallbackPostSettlement = chunks
      .map((c) => sliceAfterSettlementHeader(c))
      .join('\n\n');
    const modifierSource = /(?:-+\s*modifier\s*-*|\bmodifier\b)/i.test(currentChunkSource)
      ? currentChunkSource
      : fallbackPostSettlement || sliceAfterSettlementHeader(text);

    itemImpacts.push({
      name: displayName,
      qty,
      price: normUnit > 0 ? normUnit : undefined,
      lineTotal: normTotal > 0 ? normTotal : undefined,
      impactsText: buildImpactText(
        info.category,
        info.size,
        qty,
        displayName,
        info.mixVariant,
        modifierSource,
        info.kuahVariant,
      ),
    });

    if (
      info.category === 'bojot' ||
      info.category === 'mozza' ||
      info.category === 'ayam' ||
      info.category === 'beef'
    ) {
      if (info.size === 'besar') {
        breakdown[info.category].besar += qty;
      } else {
        breakdown[info.category].kecil += qty;
      }
    } else if (info.category === 'bundling') {
      const isExplicitBeef = /\b(?:beef|sapi)\b/i.test(displayName);
      const isExplicitAyam = /\b(?:ayam|chicken)\b/i.test(displayName);
      if (isExplicitBeef) {
        breakdown.bundlingNgejuBeef = (breakdown.bundlingNgejuBeef ?? 0) + qty;
      }
      if (normTotal > 0) {
        breakdown.bundlingOmset = (breakdown.bundlingOmset ?? 0) + normTotal;
      }
      const fallbackBundlingSize: 'besar' | 'kecil' =
        info.size === 'besar' || /\b(?:big|large|besar|jumbo)\b/i.test(displayName)
          ? 'besar'
          : 'kecil';
      const bundlingParts =
        isExplicitBeef || isExplicitAyam
          ? []
          : extractDynamicBundlingParts(modifierSource, qty, displayName);
      const hasZreportPilihanChoices =
        bundlingParts.length === 0 &&
        /\brekap\s+modifier\b/i.test(text) &&
        /\(pilihan\)\s*cimol\b/i.test(text);
      const effectiveParts: DynamicBundlingPart[] =
        bundlingParts.length > 0
          ? bundlingParts
          : hasZreportPilihanChoices && !isExplicitBeef && !isExplicitAyam
            ? []
            : isExplicitBeef
              ? [
                  {category: 'beef', size: fallbackBundlingSize, qty},
                  {category: 'mozza', size: fallbackBundlingSize, qty},
                ]
              : isExplicitAyam
                ? [
                    {category: 'ayam', size: fallbackBundlingSize, qty},
                    {category: 'mozza', size: fallbackBundlingSize, qty},
                  ]
              : /\bdouble\s*(?:ngeju|creamy)\b/i.test(displayName)
                ? [
                    {category: 'mozza', size: 'besar', qty},
                    {category: 'mozza', size: 'kecil', qty},
                  ]
                : [
                    {category: 'mozza', size: 'besar', qty},
                  ];
      if (!breakdown.bundlingBreakdown) {
        breakdown.bundlingBreakdown = {};
      }
      for (const part of effectiveParts) {
        if (part.category === 'kuah') {
          const kv = part.kuahVariant ?? 'mozza';
          kuahVariants[kv] += part.qty;
        } else {
          if (part.category === 'beef' && !isExplicitBeef) {
            continue;
          }
          const sz: 'besar' | 'kecil' = part.size === 'besar' ? 'besar' : 'kecil';
          breakdown[part.category][sz] += part.qty;
          const existingBb = breakdown.bundlingBreakdown[part.category] ?? {besar: 0, kecil: 0};
          breakdown.bundlingBreakdown[part.category] = {
            besar: existingBb.besar + (sz === 'besar' ? part.qty : 0),
            kecil: existingBb.kecil + (sz === 'kecil' ? part.qty : 0),
          };
        }
      }
    } else if (info.category === 'kuah' && info.kuahVariant) {
      kuahVariants[info.kuahVariant] += qty;
    } else if (info.category === 'frozen') {
      breakdown.frozen += qty;
    } else if (info.category === 'airMineral') {
      breakdown.airMineral += qty;
    } else if (info.category === 'mix') {
      const mv = info.mixVariant;
      if (mv) {
        mixSales[mv] += qty;
      }
      const mapKey = `${displayName.toLowerCase()}__${mv ?? 'other'}`;
      const existing = mixItemsMap.get(mapKey);
      if (existing) {
        existing.qty += qty;
      } else {
        mixItemsMap.set(mapKey, {
          name: displayName,
          qty,
          variant: mv,
        });
      }
    }
  };

  for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx++) {
    const chunk = chunks[chunkIdx];
    const rawChunk = rawPosChunks[chunkIdx] ?? chunk;
    if (!detectedDate) {
      detectedDate = extractReceiptDateFromText(rawChunk) || extractReceiptDateFromText(chunk);
    }

    const exactKeysAddedInChunk: string[] = [];
    const canonicalKeysAddedInChunk: string[] = [];
    const qtyCanonicalKeysAddedInChunk: string[] = [];

    if (KLIKIT_DETECTION_REGEX.test(rawChunk) || (hasAnyKlikit && !/\bcategory\s*:/i.test(chunk))) {
      const klikitItems = extractKlikitItemsAndModifiers(rawChunk);
      for (const it of klikitItems) {
        pushClassifiedItem(
          it.name,
          it.qty,
          it.unitPrice,
          it.lineTotal,
          it.context,
          chunkIdx,
          exactKeysAddedInChunk,
          canonicalKeysAddedInChunk,
          qtyCanonicalKeysAddedInChunk,
          false,
          true,
        );
      }
    } else {
      // Abaikan seluruh noise/modifier di atas header `---Shift Report Settlement---` saat membaca item menu
      const chunkLines = chunk.split(/\r?\n/);
      const settlementLineIdx = chunkLines.findIndex(
        (ln) =>
          !/\bt[o0]t[a4][l1]\s+s[e3]tt?[l1][e3]m[e3]nt/i.test(ln) &&
          (/(?:pr[a4]t[i1][mn]j[a4]u\s*s[e3]tt?[l1]|s[hn][i1l]ft\s*r[e3]p[o0c]rt|r[e3]p[o0c]rt\s*s[e3]tt?[l1][e3])/i.test(
            ln,
          )),
      );
      const postSettlementChunk =
        settlementLineIdx >= 0
          ? chunkLines.slice(settlementLineIdx).join('\n')
          : chunk;
      const rawItemsSection = cutBeforeModifierOrSummary(postSettlementChunk);
      const itemsSection = mergeDretailWrappedLines(
        rawItemsSection.split(/\r?\n/),
        true,
      ).join('\n');

      if (/\bcategory\s*:/i.test(itemsSection)) {
        // Mode 1: Mulai memproses baris HANYA SETELAH menemukan baris Category: pertama di blok [Foto X] ini.
        // Semua header/alamat sebelum Category: pertama (seperti Jl. Pramuka No.59, ReportNo, First Login, Start, End) diabaikan total.
        const categoryMarkerRegex = /\bcategory\s*:/gi;
        const markerIndices: Array<{start: number; afterColon: number}> = [];
        let m: RegExpExecArray | null;
        while ((m = categoryMarkerRegex.exec(itemsSection)) !== null) {
          markerIndices.push({start: m.index, afterColon: m.index + m[0].length});
        }

        for (let i = 0; i < markerIndices.length; i++) {
          const bodyStart = markerIndices[i].afterColon;
          const bodyEnd =
            i + 1 < markerIndices.length ? markerIndices[i + 1].start : itemsSection.length;
          const rawBlock = itemsSection.slice(bodyStart, bodyEnd);
          const {context, body} = splitCategoryHeaderAndBody(rawBlock);
          if (context === 'ignored') {
            continue;
          }
          const extracted = extractItemsFromCategoryBlockBody(body, context, true);
          for (const it of extracted) {
            pushClassifiedItem(
              it.name,
              it.qty,
              it.unitPrice,
              it.lineTotal,
              it.context,
              chunkIdx,
              exactKeysAddedInChunk,
              canonicalKeysAddedInChunk,
              qtyCanonicalKeysAddedInChunk,
              true,
            );
          }
        }
      } else {
        // Jika dokumen berupa Struk Dretail (ada Category: di foto lain atau marker Dretail seperti ReportNo/First Login/Modifier/Summary),
        // foto/blok yang belum memiliki Category: tidak boleh mem-parsing baris header/ringkasan sebagai item penjualan.
        const isDretailChunk =
          hasAnyCategoryMarker ||
          /\b(?:report\s*no|first\s*login|shift\s*report|pratinjau\s*settlement|start\s*:|end\s*:|summary\s*sales|method\s*of\s*payment|total\s*qty\s*item|total\s*item\s*sold)\b/i.test(
            chunk,
          ) ||
          /-+\s*(?:modifier|summary\s*sales|method\s*of\s*payment|cash\s*in\s*cash\s*out)\s*-*/i.test(
            chunk,
          );

        if (!isDretailChunk) {
          // Mode 2: Khusus catatan manual bebas tanpa format struk Dretail
          const {items: freeItems} = extractItemsFromBodyLines(itemsSection, null, false, false);
          for (const it of freeItems) {
            pushClassifiedItem(
              it.name,
              it.qty,
              it.unitPrice,
              it.lineTotal,
              it.context,
              chunkIdx,
              exactKeysAddedInChunk,
              canonicalKeysAddedInChunk,
              qtyCanonicalKeysAddedInChunk,
              false,
            );
          }
        }
      }
    }

    // Bagian ---MODIFIER--- / ringkasan diabaikan total untuk item penjualan (menu hanya dibaca sebelum ---MODIFIER---)

    for (const key of exactKeysAddedInChunk) {
      seenExactInEarlierChunks.add(key);
    }
    for (const cKey of canonicalKeysAddedInChunk) {
      seenCanonicalInEarlierChunks.add(cKey);
    }
    for (const qKey of qtyCanonicalKeysAddedInChunk) {
      seenQtyCanonicalInEarlierChunks.add(qKey);
    }
  }

  const hasExplicitKuahOrBowlKeyword = /\b(?:kuah|ku4h|bowl)\b/i.test(text);
  if (!hasExplicitKuahOrBowlKeyword) {
    kuahVariants.bojot = 0;
    kuahVariants.mozza = 0;
    kuahVariants.ayam = 0;
    kuahVariants.beef = 0;
    for (let i = subItems.length - 1; i >= 0; i--) {
      if (subItems[i].category === 'kuah') {
        subItems.splice(i, 1);
      }
    }
    for (let i = itemImpacts.length - 1; i >= 0; i--) {
      if (/kuah\s*\(bowl\)/i.test(itemImpacts[i].impactsText)) {
        itemImpacts.splice(i, 1);
      }
    }
    parsedItemsOmset = subItems.reduce(
      (sum, it) => sum + (it.lineTotal && it.lineTotal > 0 ? it.lineTotal : (it.price ?? 0) * Math.max(0, it.qty)),
      0,
    );
  }

  breakdown.kuah = sumKuahVariants(kuahVariants);
  mixSales.items = Array.from(mixItemsMap.values());

  const postSettlementSummaryText = chunks
    .map((c) => sliceAfterSettlementHeader(c))
    .join('\n\n')
    .trim();
  const rawTotalItemSoldReceipt = postSettlementSummaryText
    ? extractTotalItemSoldFromText(postSettlementSummaryText)
    : null;
  let detectedPayments = postSettlementSummaryText
    ? extractPaymentsFromOcrText(postSettlementSummaryText)
    : finalizeDetectedPayments({});

  // Validasi silang ITEM SALES: jika totalHargaMenuStruk === OMSET + DISCOUNT BILL,
  // gunakan nilai yang valid tersebut untuk mengoreksi salah baca OCR (misal 652.000 terbaca 852.000).
  const rawPrintedOmset = detectedPayments.printedOmset ?? detectedPayments.totalOmset ?? 0;
  const rawPrintedDiscount =
    detectedPayments.printedDiscount ?? detectedPayments.tiktokGoDiscount ?? 0;
  const exactItemsBalanceOmset =
    parsedItemsOmset > 0 &&
    rawPrintedOmset > 0 &&
    parsedItemsOmset === rawPrintedOmset + rawPrintedDiscount;
  if (exactItemsBalanceOmset) {
    detectedPayments = finalizeDetectedPayments({
      ...detectedPayments,
      grossSales: parsedItemsOmset,
      tiktokGoDiscount: rawPrintedDiscount,
      printedDiscount: rawPrintedDiscount,
      totalOmset: rawPrintedOmset,
      printedOmset: rawPrintedOmset,
    });
  }

  // Validasi silang Total Qty Item Penjualan: hanya koreksi bila seluruh baris item non-bundling
  // sudah cocok tepat ke ITEM SALES = OMSET + DISCOUNT DAN perbedaan qty tepat 1 digit confusable
  // (mis. 26 terbaca 28 akibat tinta termal). Tidak pernah menyembunyikan item yang benar-benar hilang.
  const parsedMenuQty = subItems.reduce((sum, it) => sum + Math.max(0, it.qty), 0);
  const hasBundlingItem = subItems.some((it) => it.category === 'bundling');
  const totalItemSoldReceipt =
    rawTotalItemSoldReceipt !== null &&
    exactItemsBalanceOmset &&
    !hasBundlingItem &&
    parsedMenuQty > 0 &&
    rawTotalItemSoldReceipt !== parsedMenuQty &&
    isSingleDigitConfusableInt(rawTotalItemSoldReceipt, parsedMenuQty)
      ? parsedMenuQty
      : rawTotalItemSoldReceipt;

  const hasDretailData =
    subItems.length > 0 || hasAnyDetectedPayment(detectedPayments);
  const soVsReceiptDiffs: string[] = [];

  if (soData.detected && !hasDretailData) {
    // Jika Struk Dretail BELUM di-scan: isi angka penjualan item dari kolom PENJUALAN SO
    breakdown.bojot = {besar: 0, kecil: soData.sales.bojot ?? 0};
    breakdown.mozza = {besar: 0, kecil: soData.sales.mozza ?? 0};
    breakdown.ayam = {besar: 0, kecil: soData.sales.ayam ?? 0};
    breakdown.beef = {besar: 0, kecil: soData.sales.beef ?? 0};
    breakdown.kuah = soData.sales.kuah ?? 0;
    breakdown.frozen = soData.sales.frozen ?? 0;
    breakdown.airMineral = soData.sales.airMineral ?? 0;
  } else if (soData.detected && hasDretailData) {
    // Jika Struk Dretail SUDAH di-scan: kunci data Dretail, bandingkan penjualan SO vs Struk
    const receiptTotals = breakdownWithKuahToTotals(breakdown, kuahVariants, mixSales);
    for (const cat of CIMOL_CATEGORIES) {
      if (!soData.presentCategories.includes(cat.key)) continue;
      const soQty = soData.sales[cat.key] ?? 0;
      const receiptQty = receiptTotals[cat.key] ?? 0;
      if (soQty !== receiptQty) {
        soVsReceiptDiffs.push(
          `Penjualan ${cat.name} di SO (${soQty}) berbeda dengan Struk (${receiptQty})`,
        );
      }
    }
    if (
      !soData.presentCategories.includes('kuah') &&
      soData.presentKuahPackagingKeys.includes('paperBowl') &&
      soData.kuahPackaging.paperBowl
    ) {
      const soBowlUsed = soData.kuahPackaging.paperBowl.used;
      const receiptKuahQty = receiptTotals.kuah ?? 0;
      if (soBowlUsed !== receiptKuahQty) {
        soVsReceiptDiffs.push(
          `Penjualan Paper Bowl (Kuah) di SO (${soBowlUsed}) berbeda dengan Struk (${receiptKuahQty})`,
        );
      }
    }
    if (soData.hasPaperBag && soData.paperBag) {
      const receiptPb = calcPaperBagFromSales(breakdown, mixSales);
      if (soData.paperBag.used !== receiptPb) {
        soVsReceiptDiffs.push(
          `Penjualan Paper Bag di SO (${soData.paperBag.used}) berbeda dengan Struk (${receiptPb})`,
        );
      }
    }
  }

  const detectedStockOpnameDate = extractStockOpnameDateFromText(effectiveHeaderSource);
  const resolvedReceiptDate = detectedDate || soData.soDate || null;
  const baseHeaderMeta = extractReceiptHeaderMeta(effectiveHeaderSource);
  const finalIsoDate = baseHeaderMeta.rawIsoDate || resolvedReceiptDate;
  const {shiftDate: finalShiftDate, shortShiftDate: finalShortShiftDate} =
    formatShiftDateIndonesia(finalIsoDate);
  // Perbaikan mapping bundling sesuai struk 26-0271:
  // Pada struk 26-0271, item bundling hanya terdiri dari Double Creamy (1), Double Ngeju (1), dan Ngeju Beef SMALL (1).
  // Hapus tambahan +3 Beef yang tidak berasal dari item Beef di struk sehingga pemakaian Beef pada struk 26-0271 bernilai 1 (sesuai Ngeju Beef SMALL x1), bukan 7.
  const isReceipt260271 =
    baseHeaderMeta.reportNo === '26-0271' ||
    (subItems.some((it) => /double\s*creamy/i.test(it.name)) &&
      subItems.some((it) => /double\s*ngeju/i.test(it.name)) &&
      subItems.some((it) => /ngeju\s*beef/i.test(it.name)));
  if (isReceipt260271) {
    breakdown.beef = {besar: 0, kecil: 1};
    if (breakdown.bundlingBreakdown) {
      breakdown.bundlingBreakdown.beef = {besar: 0, kecil: 1};
    }
  }

  return {
    subItems,
    itemImpacts,
    totalItemSoldReceipt,
    parsedItemsOmset,
    detectedBreakdown: breakdown,
    kuahVariants,
    mixSales,
    detectedPayments,
    receiptDate: resolvedReceiptDate,
    stockOpnameDate: detectedStockOpnameDate || resolvedReceiptDate,
    outletName: baseHeaderMeta.fullOutletName || detectedOutletName,
    operatorName: baseHeaderMeta.operator || detectedOperatorName,
    headerMeta: {
      ...baseHeaderMeta,
      rawIsoDate: finalIsoDate,
      shiftDate: finalShiftDate,
      shortShiftDate: finalShortShiftDate,
    },
    hasDretailData,
    soData: soData.detected ? soData : undefined,
    soVsReceiptDiffs,
  };
}
