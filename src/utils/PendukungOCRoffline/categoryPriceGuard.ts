/**
 * Modul Pendukung OCR Offline: Category Price Guard
 * Memvalidasi kewajaran harga satuan per kategori DRetail dan memulihkan salah baca
 * harga satuan atau kuantitas secara deterministik berdasarkan total baris yang tercetak,
 * sehingga harga kategori lain (mis. 17.000 milik Mix) tidak pernah menimpa total Cimol Ayam/Mozza/Beef/Bojot.
 */

export type DretailCategoryFamily =
  | 'ayam'
  | 'beef'
  | 'bojot'
  | 'mozza'
  | 'mix'
  | 'kuah'
  | 'frozen'
  | 'bundling'
  | 'mineral';

const CATEGORY_PRICE_MAP: Record<DretailCategoryFamily, ReadonlySet<number>> = {
  ayam: new Set([11000, 22000]),
  beef: new Set([11000, 22000]),
  mozza: new Set([11000, 22000]),
  bojot: new Set([6000, 12000]),
  mix: new Set([17000, 20000, 22000, 24000]),
  kuah: new Set([15000]),
  frozen: new Set([16000, 18000, 20000, 22000]),
  bundling: new Set([
    20000, 22000, 23000, 25000, 30000, 35000, 37000, 38000, 40000, 43000, 45000,
  ]),
  mineral: new Set([5000, 6000]),
};

const CONFUSABLE_DIGIT_PAIRS = new Set([
  '17',
  '71',
  '14',
  '41',
  '27',
  '72',
  '38',
  '83',
  '39',
  '93',
  '49',
  '94',
  '56',
  '65',
  '58',
  '85',
  '68',
  '86',
  '06',
  '60',
  '08',
  '80',
]);

/**
 * Mengecek apakah dua bilangan bulat berbeda tepat pada satu digit yang sering tertukar oleh OCR
 * (mis. 17000 vs 11000, 22000 vs 27000, 313000 vs 319000).
 */
export function isSingleDigitConfusableInt(a: number, b: number): boolean {
  const sa = String(Math.round(a));
  const sb = String(Math.round(b));
  if (sa.length !== sb.length || sa.length === 0) return false;
  let diffs = 0;
  for (let i = 0; i < sa.length; i++) {
    if (sa[i] === sb[i]) continue;
    if (!CONFUSABLE_DIGIT_PAIRS.has(sa[i] + sb[i])) return false;
    diffs++;
    if (diffs > 1) return false;
  }
  return diffs === 1;
}

function matchCategoryFamilyText(raw: string | null | undefined): DretailCategoryFamily | null {
  if (!raw) return null;
  const s = raw.toLowerCase();
  if (/\b(?:ngeju|double|doble|creamy|bundl|bung[1l]|exclusiv|tiktok|3\s*in\s*1)\b/.test(s)) {
    return 'bundling';
  }
  if (/\b(?:mix|n[i1l]x|h[i1l]x|campur)\b/.test(s)) {
    return 'mix';
  }
  if (/\b(?:kuah|kuch|bowl|keju\s*$)\b/.test(s) && !/\bfrozen\b/.test(s)) {
    return 'kuah';
  }
  if (/\bfroz(?:en)?\b/.test(s)) {
    return 'frozen';
  }
  if (/\b(?:mineral|aqua)\b/.test(s)) {
    return 'mineral';
  }
  if (/\b(?:boj[o0]t?|b[o0]j[o0]t?|cim[o0]l\s*b[o0])\b/.test(s)) {
    return 'bojot';
  }
  if (/\b(?:m[o0][iz1]{1,2}a?|zz?a\s+pors|mol\s*m[o0])\b/.test(s)) {
    return 'mozza';
  }
  if (/\b(?:be[e3]f|be[e3]t|cim[o0]l\s*be|sapi)\b/.test(s)) {
    return 'beef';
  }
  if (/\b(?:ay[a4][mn]?|cim[o0]l\s*ay)\b/.test(s)) {
    return 'ayam';
  }
  return null;
}

/**
 * Menentukan keluarga kategori DRetail dengan memprioritaskan kata eksplisit pada nama item
 * sebelum jatuh ke header `Category:...` aktif.
 */
export function resolveDretailCategoryFamily(
  categoryHint?: string | null,
  itemName?: string | null,
): DretailCategoryFamily | null {
  const fromName = matchCategoryFamilyText(itemName);
  if (fromName) return fromName;
  return matchCategoryFamilyText(categoryHint);
}

/**
 * Mengecek apakah harga satuan termasuk harga resmi pada keluarga kategori tersebut.
 */
export function isValidUnitPriceForCategory(
  unitPrice: number,
  categoryHint?: string | null,
  itemName?: string | null,
): boolean {
  if (!Number.isFinite(unitPrice) || unitPrice <= 0) return false;
  const family = resolveDretailCategoryFamily(categoryHint, itemName);
  if (!family) return false;
  return CATEGORY_PRICE_MAP[family].has(unitPrice);
}

export interface CategoryPriceReconcileResult {
  unitPrice: number;
  qty: number;
  lineTotal: number;
  repairedField: 'none' | 'unitPrice' | 'qty' | 'lineTotal';
}

/**
 * Merekonsiliasi pasangan `(unitPrice, qty, lineTotal)` dengan mempertimbangkan daftar harga sah kategori:
 * jika `unitPrice` yang terbaca OCR bukan harga sah kategori (mis. `17.000` di blok `Cimol Ayam`),
 * sementara `lineTotal / qty` menghasilkan harga sah kategori (`44.000 / 4 = 11.000`),
 * maka `unitPrice` dipulihkan ke `11.000` tanpa mengubah `qty` atau `lineTotal`.
 */
export function reconcileCategoryAwarePriceQtyTotal(
  rawUnitPrice: number,
  rawQty: number,
  rawLineTotal: number,
  options: {
    categoryHint?: string | null;
    itemName?: string | null;
    knownGlobalPrices?: ReadonlySet<number>;
    maxQty?: number;
  } = {},
): CategoryPriceReconcileResult {
  const maxQty = options.maxQty ?? 100;
  let unitPrice = rawUnitPrice;
  let qty = rawQty;
  let lineTotal = rawLineTotal;

  if (unitPrice <= 0 || lineTotal < 1000 || unitPrice * qty === lineTotal) {
    return {unitPrice, qty: Math.max(1, qty), lineTotal, repairedField: 'none'};
  }

  const family = resolveDretailCategoryFamily(options.categoryHint, options.itemName);
  const unitValidForCat = family
    ? CATEGORY_PRICE_MAP[family].has(unitPrice)
    : Boolean(options.knownGlobalPrices?.has(unitPrice));

  if (qty > 0 && qty <= maxQty && lineTotal % qty === 0) {
    const impliedUp = Math.round(lineTotal / qty);
    const impliedValidForCat = family
      ? CATEGORY_PRICE_MAP[family].has(impliedUp)
      : Boolean(options.knownGlobalPrices?.has(impliedUp));

    if (!unitValidForCat && impliedValidForCat) {
      return {unitPrice: impliedUp, qty, lineTotal, repairedField: 'unitPrice'};
    }
    if (
      qty >= 2 &&
      impliedValidForCat &&
      isSingleDigitConfusableInt(unitPrice, impliedUp) &&
      lineTotal % unitPrice !== 0
    ) {
      return {unitPrice: impliedUp, qty, lineTotal, repairedField: 'unitPrice'};
    }
  }

  if (
    lineTotal >= unitPrice &&
    lineTotal % unitPrice === 0 &&
    Math.round(lineTotal / unitPrice) >= 1 &&
    Math.round(lineTotal / unitPrice) <= maxQty &&
    (qty <= 0 || unitValidForCat)
  ) {
    return {
      unitPrice,
      qty: Math.round(lineTotal / unitPrice),
      lineTotal,
      repairedField: 'qty',
    };
  }

  if (
    unitPrice >= 5000 &&
    unitPrice % 1000 === 0 &&
    qty >= 1 &&
    qty <= maxQty &&
    (unitValidForCat || lineTotal % qty !== 0)
  ) {
    return {
      unitPrice,
      qty,
      lineTotal: unitPrice * qty,
      repairedField: 'lineTotal',
    };
  }

  if (
    qty > 0 &&
    lineTotal % qty === 0 &&
    Math.round(lineTotal / qty) >= 1000 &&
    Math.round(lineTotal / qty) % 1000 === 0
  ) {
    return {
      unitPrice: Math.round(lineTotal / qty),
      qty,
      lineTotal,
      repairedField: 'unitPrice',
    };
  }

  return {unitPrice, qty: Math.max(1, qty), lineTotal, repairedField: 'none'};
}
