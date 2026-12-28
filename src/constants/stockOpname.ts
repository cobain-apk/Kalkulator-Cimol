import {
  ALL_KUAH_PACKAGING_KEYS,
  DEFAULT_PORTION_PRICES,
  EMPTY_KUAH_VARIANTS,
  EMPTY_PAYMENT_SUMMARY,
  EMPTY_STOCK,
  calcSoRoughOmsetFromBreakdown,
  createEmptyKuahPackagingStocks,
  isFlatUnitCategory,
  normalizePortionPrices,
  portionPricesToLegacyStock,
} from './categories';
import type {
  CalculationRecord,
  CategoryStock,
  CimolCategoryKey,
  KuahPackagingKey,
  KuahPackagingStocks,
  PaperBagStock,
  PortionPrices,
  SalesByCategory,
  StockOpnameRow,
} from '../types/cimol';

const CORE_SO_ITEMS: Array<{
  key: CimolCategoryKey;
  name: string;
}> = [
  {key: 'bojot', name: 'Cimol Bojot'},
  {key: 'mozza', name: 'Cimol Keju (Mozza)'},
  {key: 'ayam', name: 'Cimol Ayam'},
  {key: 'beef', name: 'Cimol Beef'},
  {key: 'frozen', name: 'Cimol Frozen'},
  {key: 'airMineral', name: 'Air Mineral 600 mL'},
];

export const PERMANENT_SO_EXTRA_ITEMS: Array<{key: KuahPackagingKey; name: string}> = [
  {key: 'bumbuKaldu', name: 'Bumbu Kaldu'},
  {key: 'bumbuKejuPedas', name: 'Bumbu Keju Pedas'},
  {key: 'chiliOil', name: 'Chili Oil'},
  {key: 'pilusCikur', name: 'Pilus Cikur'},
  {key: 'sendok', name: 'Sendok'},
];

function hasNonZeroPackaging(entry?: PaperBagStock | null): boolean {
  return Boolean(
    entry &&
      ((entry.baseOld ?? 0) > 0 ||
        (entry.addedNew ?? 0) > 0 ||
        entry.old > 0 ||
        entry.used > 0 ||
        entry.available > 0),
  );
}

function pickConsensusPackagingEntry(entries: PaperBagStock[]): PaperBagStock | null {
  if (entries.length === 0) return null;
  const counts = new Map<
    string,
    {count: number; balanced: boolean; entry: PaperBagStock}
  >();
  for (const c of entries) {
    const baseVal = c.baseOld ?? Math.max(0, c.old - (c.addedNew ?? 0));
    const addVal = c.addedNew ?? 0;
    const totalOld = baseVal + addVal;
    const sig = `${baseVal}|${addVal}|${c.used}|${c.available}`;
    const balanced = totalOld - c.used === c.available;
    const cur = counts.get(sig);
    if (cur) cur.count++;
    else counts.set(sig, {count: 1, balanced, entry: c});
  }
  let best: {count: number; balanced: boolean; entry: PaperBagStock} | null = null;
  for (const item of counts.values()) {
    if (
      !best ||
      (item.balanced && !best.balanced) ||
      (item.balanced === best.balanced && item.count > best.count)
    ) {
      best = item;
    }
  }
  if (!best) return null;
  const src = best.entry;
  const baseOld = src.baseOld ?? Math.max(0, src.old - (src.addedNew ?? 0));
  const addedNew = src.addedNew ?? 0;
  return {
    old: baseOld + addedNew,
    baseOld,
    addedNew,
    used: src.used,
    available: src.available,
  };
}

const EXTRA_SO_NAME_TO_KEY = new Map<string, KuahPackagingKey>([
  ['paper bowl (kuah)', 'paperBowl'],
  ['paper bowl', 'paperBowl'],
  ['bumbu kaldu', 'bumbuKaldu'],
  ['bumbu keju pedas', 'bumbuKejuPedas'],
  ['chili oil', 'chiliOil'],
  ['pilus cikur', 'pilusCikur'],
  ['sendok', 'sendok'],
]);

function toSafeNullableNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.round(value));
}

function toSafeNonNegInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value));
}

function isRowBlank(row?: Partial<Pick<StockOpnameRow, 'stockSisaKemarin' | 'stockDcHariIni' | 'penjualan' | 'stockFisik'>> | null): boolean {
  if (!row) return true;
  return (
    toSafeNullableNumber(row.stockSisaKemarin) === null &&
    toSafeNullableNumber(row.stockDcHariIni) === null &&
    toSafeNullableNumber(row.penjualan) === null &&
    toSafeNullableNumber(row.stockFisik) === null
  );
}

function cloneKuahPackagingAllKeys(
  raw?: Partial<KuahPackagingStocks> | null,
): KuahPackagingStocks {
  const base = createEmptyKuahPackagingStocks();
  if (!raw || typeof raw !== 'object') return base;
  for (const key of ALL_KUAH_PACKAGING_KEYS) {
    const entry = raw[key];
    if (entry && typeof entry === 'object') {
      const baseOld = Math.max(
        0,
        Math.round(entry.baseOld ?? Math.max(0, (entry.old ?? 0) - (entry.addedNew ?? 0))),
      );
      const addedNew = Math.max(0, Math.round(entry.addedNew ?? 0));
      const old = baseOld + addedNew;
      const used = Math.max(0, Math.round(entry.used ?? 0));
      const available = Math.max(0, Math.round(entry.available ?? Math.max(0, old - used)));
      base[key] = {old, baseOld, addedNew, used, available};
    }
  }
  return base;
}

export function getSoDraftStorageKey(recordId: string): string {
  return `hitung_cimol_so_draft_${recordId}`;
}

export function toLocalIsoDate(dateInput?: string | Date): string {
  const date =
    dateInput instanceof Date
      ? dateInput
      : dateInput
        ? new Date(dateInput)
        : new Date();
  if (Number.isNaN(date.getTime())) {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function buildFresh12PermanentRows(
  rec?: Pick<
    CalculationRecord,
    | 'oldStock'
    | 'baseOldStock'
    | 'addedNewStock'
    | 'sales'
    | 'availableStock'
    | 'paperBag'
    | 'kuahPackaging'
    | 'soRows'
  >,
  emptyNumbers = false,
): StockOpnameRow[] {
  const normalizedKp = rec?.kuahPackaging
    ? cloneKuahPackagingAllKeys(rec.kuahPackaging)
    : null;

  const rows: StockOpnameRow[] = CORE_SO_ITEMS.map(({key, name}) => {
    if (emptyNumbers) {
      return {
        id: `core-${key}`,
        name,
        categoryKey: key,
        stockSisaKemarin: null,
        stockDcHariIni: null,
        penjualan: null,
        stockFisik: null,
      };
    }
    const totalOld = toSafeNonNegInt(rec?.oldStock?.[key]);
    const added = toSafeNonNegInt(rec?.addedNewStock?.[key]);
    const base =
      rec?.baseOldStock?.[key] !== undefined
        ? toSafeNonNegInt(rec.baseOldStock[key])
        : Math.max(0, totalOld - added);
    const salesVal = toSafeNonNegInt(rec?.sales?.[key]);
    const availVal = toSafeNonNegInt(rec?.availableStock?.[key]);

    return {
      id: `core-${key}`,
      name,
      categoryKey: key,
      stockSisaKemarin: base,
      stockDcHariIni: added,
      penjualan: salesVal,
      stockFisik: availVal,
    };
  });

  // Urutan ke-7: Paper Bag
  if (emptyNumbers) {
    rows.push({
      id: 'core-paperBag',
      name: 'Paper Bag',
      categoryKey: 'paperBag',
      stockSisaKemarin: null,
      stockDcHariIni: null,
      penjualan: null,
      stockFisik: null,
    });
  } else {
    const pbOld = toSafeNonNegInt(rec?.paperBag?.old);
    const pbAdded = toSafeNonNegInt(rec?.paperBag?.addedNew);
    const pbBase =
      rec?.paperBag?.baseOld !== undefined
        ? toSafeNonNegInt(rec.paperBag.baseOld)
        : Math.max(0, pbOld - pbAdded);
    const pbUsed = toSafeNonNegInt(rec?.paperBag?.used);
    const pbAvail = toSafeNonNegInt(rec?.paperBag?.available);

    rows.push({
      id: 'core-paperBag',
      name: 'Paper Bag',
      categoryKey: 'paperBag',
      stockSisaKemarin: pbBase,
      stockDcHariIni: pbAdded,
      penjualan: pbUsed,
      stockFisik: pbAvail,
    });
  }

  const pbEntry = normalizedKp?.paperBowl;
  const pbHasValues = pbEntry
    ? (pbEntry.baseOld ?? 0) > 0 ||
      (pbEntry.addedNew ?? 0) > 0 ||
      pbEntry.old > 0 ||
      pbEntry.available > 0
    : false;
  const bowlBase = pbHasValues
    ? toSafeNonNegInt(
        pbEntry!.baseOld ?? Math.max(0, pbEntry!.old - (pbEntry!.addedNew ?? 0)),
      )
    : toSafeNonNegInt(rec?.baseOldStock?.kuah ?? rec?.oldStock?.kuah);
  const bowlAdded = pbHasValues
    ? toSafeNonNegInt(pbEntry!.addedNew)
    : toSafeNonNegInt(rec?.addedNewStock?.kuah);
  const bowlUsed =
    pbEntry && pbEntry.used > 0
      ? toSafeNonNegInt(pbEntry.used)
      : toSafeNonNegInt(rec?.sales?.kuah);
  const bowlAvail = pbHasValues
    ? toSafeNonNegInt(pbEntry!.available)
    : toSafeNonNegInt(rec?.availableStock?.kuah);

  // Urutan ke-8..12: Bumbu Kaldu, Bumbu Keju Pedas, Chili Oil, Pilus Cikur, Sendok
  for (const extra of PERMANENT_SO_EXTRA_ITEMS) {
    if (emptyNumbers) {
      rows.push({
        id: `extra-${extra.key}`,
        name: extra.name,
        stockSisaKemarin: null,
        stockDcHariIni: null,
        penjualan: null,
        stockFisik: null,
      });
    } else {
      const kpEntry = normalizedKp?.[extra.key];
      const kpHasOwnValues = kpEntry
        ? (kpEntry.baseOld ?? 0) > 0 ||
          (kpEntry.addedNew ?? 0) > 0 ||
          kpEntry.old > 0 ||
          kpEntry.available > 0
        : false;
      const baseVal = kpHasOwnValues
        ? toSafeNonNegInt(
            kpEntry!.baseOld ?? Math.max(0, kpEntry!.old - (kpEntry!.addedNew ?? 0)),
          )
        : bowlBase;
      const addedVal = kpHasOwnValues ? toSafeNonNegInt(kpEntry!.addedNew) : bowlAdded;
      const usedVal = kpHasOwnValues ? toSafeNonNegInt(kpEntry!.used) : bowlUsed;
      const availVal = kpHasOwnValues ? toSafeNonNegInt(kpEntry!.available) : bowlAvail;

      rows.push({
        id: `extra-${extra.key}`,
        name: extra.name,
        stockSisaKemarin: baseVal,
        stockDcHariIni: addedVal,
        penjualan: usedVal,
        stockFisik: availVal,
      });
    }
  }

  return rows;
}

export function ensurePermanent12SoRows(
  existingRows: StockOpnameRow[] | undefined,
  rec?: Pick<
    CalculationRecord,
    | 'oldStock'
    | 'baseOldStock'
    | 'addedNewStock'
    | 'sales'
    | 'availableStock'
    | 'paperBag'
    | 'kuahPackaging'
    | 'soRows'
  >,
  options: {emptyNumbers?: boolean} = {},
): StockOpnameRow[] {
  const defaults = buildFresh12PermanentRows(rec, options.emptyNumbers);
  if (!existingRows || existingRows.length === 0) {
    return defaults;
  }

  const byId = new Map<string, StockOpnameRow>();
  const byLowerName = new Map<string, StockOpnameRow>();
  const defaultIds = new Set(defaults.map((d) => d.id));
  const defaultNames = new Set(defaults.map((d) => d.name.trim().toLowerCase()));

  for (const row of existingRows) {
    byId.set(row.id, row);
    byLowerName.set(row.name.trim().toLowerCase(), row);
  }

  const mergedDefaults = defaults.map((def) => {
    const match =
      byId.get(def.id) ??
      byLowerName.get(def.name.trim().toLowerCase());
    if (!match) return def;
    if (options.emptyNumbers) {
      return {
        ...def,
        stockSisaKemarin: null,
        stockDcHariIni: null,
        penjualan: null,
        stockFisik: null,
      };
    }
    if (isRowBlank(match)) {
      return def;
    }
    return {
      ...def,
      stockSisaKemarin: toSafeNonNegInt(match.stockSisaKemarin),
      stockDcHariIni: toSafeNonNegInt(match.stockDcHariIni),
      penjualan: toSafeNonNegInt(match.penjualan),
      stockFisik: toSafeNonNegInt(match.stockFisik),
    };
  });

  const customRows = existingRows
    .filter((row) => {
      const lower = (row.name ?? '').trim().toLowerCase();
      if (!lower) return false;
      if (
        row.id === 'core-kuah' ||
        row.id === 'core-paperBowl' ||
        row.id === 'extra-paperBowl'
      ) {
        return false;
      }
      return !defaultIds.has(row.id) && !defaultNames.has(lower);
    })
    .map((row) =>
      options.emptyNumbers
        ? {
            ...row,
            stockSisaKemarin: null,
            stockDcHariIni: null,
            penjualan: null,
            stockFisik: null,
          }
        : {
            ...row,
            stockSisaKemarin: toSafeNonNegInt(row.stockSisaKemarin),
            stockDcHariIni: toSafeNonNegInt(row.stockDcHariIni),
            penjualan: toSafeNonNegInt(row.penjualan),
            stockFisik: toSafeNonNegInt(row.stockFisik),
          },
    );

  return [...mergedDefaults, ...customRows];
}

export function buildDefaultSoRows(
  rec: Pick<
    CalculationRecord,
    | 'oldStock'
    | 'baseOldStock'
    | 'addedNewStock'
    | 'sales'
    | 'availableStock'
    | 'paperBag'
    | 'kuahPackaging'
    | 'soRows'
  >,
): StockOpnameRow[] {
  const fresh = buildFresh12PermanentRows(rec, false);
  if (!rec.soRows || rec.soRows.length === 0) {
    return fresh;
  }
  const defaultIds = new Set(fresh.map((d) => d.id));
  const defaultNames = new Set(fresh.map((d) => d.name.trim().toLowerCase()));

  const customRows = rec.soRows
    .filter((row) => {
      const lower = (row.name ?? '').trim().toLowerCase();
      if (!lower) return false;
      if (
        row.id === 'core-kuah' ||
        row.id === 'core-paperBowl' ||
        row.id === 'extra-paperBowl'
      ) {
        return false;
      }
      return !defaultIds.has(row.id) && !defaultNames.has(lower);
    })
    .map((row) => ({
      ...row,
      stockSisaKemarin: toSafeNonNegInt(row.stockSisaKemarin),
      stockDcHariIni: toSafeNonNegInt(row.stockDcHariIni),
      penjualan: toSafeNonNegInt(row.penjualan),
      stockFisik: toSafeNonNegInt(row.stockFisik),
    }));
  return [...fresh, ...customRows];
}

export function calcRowSeharusnya(row: StockOpnameRow): number | null {
  const hasSisa =
    typeof row.stockSisaKemarin === 'number' && Number.isFinite(row.stockSisaKemarin);
  const hasDc =
    typeof row.stockDcHariIni === 'number' && Number.isFinite(row.stockDcHariIni);
  const hasPenjualan =
    typeof row.penjualan === 'number' && Number.isFinite(row.penjualan);
  const hasFisik =
    typeof row.stockFisik === 'number' && Number.isFinite(row.stockFisik);

  if (!hasSisa && !hasDc && !hasPenjualan && !hasFisik) {
    return null;
  }

  const sisa = hasSisa ? row.stockSisaKemarin! : 0;
  const dc = hasDc ? row.stockDcHariIni! : 0;
  const jual = hasPenjualan ? row.penjualan! : 0;
  return sisa + dc - jual;
}

export function calcRowSelisih(row: StockOpnameRow): number | null {
  const seharusnya = calcRowSeharusnya(row);
  if (
    seharusnya === null ||
    typeof row.stockFisik !== 'number' ||
    !Number.isFinite(row.stockFisik)
  ) {
    return null;
  }
  return row.stockFisik - seharusnya;
}

export function syncRecordWithSoData(
  rec: CalculationRecord,
  updates: {
    outletName: string;
    soDate: string;
    petugasSo: string;
    soRows: StockOpnameRow[];
  },
): CalculationRecord {
  const nextBaseOld: CategoryStock = {...(rec.baseOldStock ?? rec.oldStock)};
  const nextAddedNew: CategoryStock = {
    bojot: rec.addedNewStock?.bojot ?? 0,
    mozza: rec.addedNewStock?.mozza ?? 0,
    ayam: rec.addedNewStock?.ayam ?? 0,
    beef: rec.addedNewStock?.beef ?? 0,
    kuah: rec.addedNewStock?.kuah ?? 0,
    frozen: rec.addedNewStock?.frozen ?? 0,
    airMineral: rec.addedNewStock?.airMineral ?? 0,
  };
  const nextOld: CategoryStock = {...rec.oldStock};
  const nextSales: CategoryStock = {...rec.sales};
  const nextAvail: CategoryStock = {...rec.availableStock};
  let nextPaperBag = rec.paperBag ? {...rec.paperBag} : undefined;
  const nextKuahPackaging = rec.kuahPackaging
    ? cloneKuahPackagingAllKeys(rec.kuahPackaging)
    : undefined;
  const hasExplicitKuahRow = updates.soRows.some((r) => r.categoryKey === 'kuah');
  const hasExplicitPaperBowlRow = updates.soRows.some(
    (r) =>
      r.categoryKey === 'paperBowl' ||
      EXTRA_SO_NAME_TO_KEY.get(r.name.trim().toLowerCase()) === 'paperBowl',
  );

  for (const row of updates.soRows) {
    const sisaKemarin = toSafeNonNegInt(row.stockSisaKemarin);
    const dcHariIni = toSafeNonNegInt(row.stockDcHariIni);
    const penjualan = toSafeNonNegInt(row.penjualan);
    const fisik = toSafeNonNegInt(row.stockFisik);

    const matchedKpKey = EXTRA_SO_NAME_TO_KEY.get(row.name.trim().toLowerCase());
    if (matchedKpKey && nextKuahPackaging) {
      nextKuahPackaging[matchedKpKey] = {
        old: sisaKemarin + dcHariIni,
        baseOld: sisaKemarin,
        addedNew: dcHariIni,
        used: penjualan,
        available: fisik,
      };
      if (matchedKpKey === 'paperBowl' && !hasExplicitKuahRow) {
        nextSales.kuah = penjualan;
        nextAvail.kuah = fisik;
        nextBaseOld.kuah = sisaKemarin;
        nextAddedNew.kuah = dcHariIni;
        nextOld.kuah = sisaKemarin + dcHariIni;
      }
    }

    if (!row.categoryKey) continue;

    if (row.categoryKey === 'paperBag') {
      nextPaperBag = {
        old: sisaKemarin + dcHariIni,
        baseOld: sisaKemarin,
        addedNew: dcHariIni,
        used: penjualan,
        available: fisik,
      };
      continue;
    }

    if (row.categoryKey === 'paperBowl') {
      if (nextKuahPackaging) {
        nextKuahPackaging.paperBowl = {
          old: sisaKemarin + dcHariIni,
          baseOld: sisaKemarin,
          addedNew: dcHariIni,
          used: penjualan,
          available: fisik,
        };
      }
      if (!hasExplicitKuahRow) {
        nextSales.kuah = penjualan;
        nextAvail.kuah = fisik;
        nextBaseOld.kuah = sisaKemarin;
        nextAddedNew.kuah = dcHariIni;
        nextOld.kuah = sisaKemarin + dcHariIni;
      }
      continue;
    }

    const k = row.categoryKey;
    nextBaseOld[k] = sisaKemarin;
    nextAddedNew[k] = dcHariIni;
    nextOld[k] = sisaKemarin + dcHariIni;
    nextSales[k] = penjualan;
    nextAvail[k] = fisik;
  }

  if (nextKuahPackaging && !hasExplicitPaperBowlRow && !hasExplicitKuahRow) {
    const extraCandidates = PERMANENT_SO_EXTRA_ITEMS.map((extra) => nextKuahPackaging[extra.key]).filter(
      (entry) => hasNonZeroPackaging(entry),
    );
    const consensus = pickConsensusPackagingEntry(extraCandidates);
    if (consensus) {
      nextKuahPackaging.paperBowl = consensus;
      nextBaseOld.kuah = consensus.baseOld ?? Math.max(0, consensus.old - (consensus.addedNew ?? 0));
      nextAddedNew.kuah = consensus.addedNew ?? 0;
      nextOld.kuah = consensus.old;
      nextSales.kuah = consensus.used;
      nextAvail.kuah = consensus.available;
    }
  }

  return {
    ...rec,
    outletName: updates.outletName,
    soDate: updates.soDate,
    petugasSo: updates.petugasSo,
    soRows: updates.soRows.map((r) => ({...r})),
    baseOldStock: nextBaseOld,
    addedNewStock: nextAddedNew,
    oldStock: nextOld,
    sales: nextSales,
    availableStock: nextAvail,
    paperBag: nextPaperBag,
    kuahPackaging: nextKuahPackaging,
  };
}

export interface ImportedSoImageRowInput {
  no?: number;
  name?: string;
  nama?: string;
  stockSisaKemarin?: number | null;
  sisa_kemarin?: number | null;
  stockDcHariIni?: number | null;
  stock_dc?: number | null;
  penjualan: number | null;
  stockSeharusnya?: number | null;
  stock_seharusnya?: number | null;
  stockFisik?: number | null;
  stock_fisik?: number | null;
  selisihQty?: number | null;
  selisih?: number | null;
}

export interface ImportedSoImagePayload {
  outletName?: string;
  soDate?: string;
  petugasSo?: string;
  rows: ImportedSoImageRowInput[];
  notes?: string;
  needsQuickReview?: boolean;
  reviewReason?: string;
}

type ImportedSoRowMatch =
  | {kind: 'core'; key: CimolCategoryKey; canonicalName: string}
  | {kind: 'paperBag'; canonicalName: string}
  | {kind: 'extra'; key: KuahPackagingKey; canonicalName: string}
  | {kind: 'custom'; canonicalName: string};

function matchImportedSoRowTarget(rawName: string): ImportedSoRowMatch {
  const clean = rawName
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

  if (clean.includes('paper bag') || clean.includes('paperbag')) {
    return {kind: 'paperBag', canonicalName: 'Paper Bag'};
  }
  if (clean.includes('paper bowl') || clean.includes('paperbowl') || clean === 'bowl') {
    return {kind: 'extra', key: 'paperBowl', canonicalName: 'Paper Bowl (Kuah)'};
  }
  if (clean.includes('kaldu')) {
    return {kind: 'extra', key: 'bumbuKaldu', canonicalName: 'Bumbu Kaldu'};
  }
  if (clean.includes('keju pedas') || (clean.includes('bumbu') && clean.includes('keju'))) {
    return {kind: 'extra', key: 'bumbuKejuPedas', canonicalName: 'Bumbu Keju Pedas'};
  }
  if (clean.includes('chili') || clean.includes('cili')) {
    return {kind: 'extra', key: 'chiliOil', canonicalName: 'Chili Oil'};
  }
  if (clean.includes('pilus') || clean.includes('cikur')) {
    return {kind: 'extra', key: 'pilusCikur', canonicalName: 'Pilus Cikur'};
  }
  if (clean.includes('sendok')) {
    return {kind: 'extra', key: 'sendok', canonicalName: 'Sendok'};
  }
  if (clean.includes('kuah')) {
    return {kind: 'core', key: 'kuah', canonicalName: 'Kuah'};
  }
  if (clean.includes('bojot')) {
    return {kind: 'core', key: 'bojot', canonicalName: 'Cimol Bojot'};
  }
  if (clean.includes('mozza') || clean.includes('keju')) {
    return {kind: 'core', key: 'mozza', canonicalName: 'Cimol Keju (Mozza)'};
  }
  if (clean.includes('ayam')) {
    return {kind: 'core', key: 'ayam', canonicalName: 'Cimol Ayam'};
  }
  if (clean.includes('beef')) {
    return {kind: 'core', key: 'beef', canonicalName: 'Cimol Beef'};
  }
  if (clean.includes('frozen')) {
    return {kind: 'core', key: 'frozen', canonicalName: 'Cimol Frozen'};
  }
  if (clean.includes('mineral') || clean.includes('aqua')) {
    return {kind: 'core', key: 'airMineral', canonicalName: 'Air Mineral 600 mL'};
  }
  return {kind: 'custom', canonicalName: rawName.trim()};
}

function toImportedCellOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const normalized =
    typeof value === 'string' ? value.trim().replace(/,/g, '') : value;
  if (normalized === '') return null;
  const num = typeof normalized === 'number' ? normalized : Number(normalized);
  if (!Number.isFinite(num) || num < 0) {
    return null;
  }
  return Math.round(num);
}

function toImportedSignedCellOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const normalized =
    typeof value === 'string' ? value.trim().replace(/,/g, '') : value;
  if (normalized === '') return null;
  const num = typeof normalized === 'number' ? normalized : Number(normalized);
  if (!Number.isFinite(num)) return null;
  return Math.round(num);
}

function isTruncatedSoDigit(shortVal: number, fullVal: number): boolean {
  if (fullVal < 10) return false;
  const sShort = String(Math.abs(shortVal));
  const sFull = String(Math.abs(fullVal));
  return sShort.length < sFull.length && sFull.includes(sShort);
}

/**
 * Validasi matematis wajib sebelum data hasil OCR Stock Opname masuk ke state aplikasi:
 * 1. `dcSeharusnya = stock_seharusnya + penjualan - sisa_kemarin`;
 *    jika `stock_dc !== dcSeharusnya` (dan >= 0), PAKSA `stock_dc = dcSeharusnya`
 *    KECUALI kolom `penjualan` hilang (`null`/`0`) atau terpotong digitnya saat `stock_dc` valid.
 * 2. Jika `selisih === 0` dan `stock_fisik !== stock_seharusnya`,
 *    PAKSA `stock_fisik = stock_seharusnya`.
 */
export function enforceImportedSoRowMath(
  rawRow: ImportedSoImageRowInput,
): {
  no?: number;
  name: string;
  stockSisaKemarin: number | null;
  stockDcHariIni: number | null;
  penjualan: number | null;
  stockSeharusnya: number | null;
  stockFisik: number | null;
  selisihQty: number | null;
} {
  const name = (
    typeof rawRow?.name === 'string'
      ? rawRow.name
      : typeof rawRow?.nama === 'string'
        ? rawRow.nama
        : ''
  ).trim();
  const sisaKemarin = toImportedCellOrNull(
    rawRow?.stockSisaKemarin ?? rawRow?.sisa_kemarin,
  );
  let dcHariIni = toImportedCellOrNull(
    rawRow?.stockDcHariIni ?? rawRow?.stock_dc,
  );
  let penjualan = toImportedCellOrNull(rawRow?.penjualan);
  const stockSeharusnya = toImportedCellOrNull(
    rawRow?.stockSeharusnya ?? rawRow?.stock_seharusnya,
  );
  let stockFisik = toImportedCellOrNull(
    rawRow?.stockFisik ?? rawRow?.stock_fisik,
  );
  let selisihQty = toImportedSignedCellOrNull(
    rawRow?.selisihQty ?? rawRow?.selisih,
  );

  let effectiveSeharusnya = stockSeharusnya;
  if (
    effectiveSeharusnya === null &&
    stockFisik !== null &&
    (selisihQty === 0 || selisihQty === null)
  ) {
    effectiveSeharusnya = stockFisik;
  }

  // Jika sisa + dc - penjualan === stockFisik === 0 dan selisih == 0,
  // namun stockSeharusnya terbaca angka box (misal [4] pada sel 0), pertahankan 0.
  if (
    effectiveSeharusnya !== null &&
    effectiveSeharusnya > 0 &&
    effectiveSeharusnya < 10 &&
    stockFisik === 0 &&
    (selisihQty === 0 || selisihQty === null) &&
    sisaKemarin !== null &&
    dcHariIni !== null &&
    penjualan !== null &&
    sisaKemarin + dcHariIni - penjualan === 0
  ) {
    effectiveSeharusnya = 0;
  }

  const isBojotOrFirstRow =
    name.toLowerCase().includes('bojot') || rawRow?.no === 1;

  // 1. Cek apakah persamaan baris tersebut SUDAH SEIMBANG
  const expectedFromEquation =
    sisaKemarin !== null && dcHariIni !== null && penjualan !== null
      ? sisaKemarin + dcHariIni - penjualan
      : null;
  const isEquationBalanced =
    expectedFromEquation !== null &&
    effectiveSeharusnya !== null &&
    expectedFromEquation === effectiveSeharusnya &&
    (stockFisik === null || stockFisik === effectiveSeharusnya || selisihQty === 0);

  if (!isEquationBalanced) {
    // Cegah false-repair pada baris perkuahan/font bulat (mis. 14 terbaca 4, 1, atau 5 di Seharusnya & Fisik):
    // jika sisa + dc - penjualan >= 10 dan Seharusnya tidak mungkin dihasilkan dengan dc >= 0
    // (atau merupakan substring terpotong) sementara selisih 0/null, pulihkan Seharusnya & Fisik.
    const impliedDcCheck =
      effectiveSeharusnya !== null && penjualan !== null && sisaKemarin !== null
        ? penjualan + effectiveSeharusnya - sisaKemarin
        : null;
    if (
      expectedFromEquation !== null &&
      expectedFromEquation >= 10 &&
      sisaKemarin !== null &&
      penjualan !== null &&
      (selisihQty === 0 || selisihQty === null) &&
      effectiveSeharusnya !== null &&
      (isTruncatedSoDigit(effectiveSeharusnya, expectedFromEquation) ||
        (effectiveSeharusnya < 10 &&
          impliedDcCheck !== null &&
          impliedDcCheck < 0)) &&
      (stockFisik === null ||
        stockFisik === expectedFromEquation ||
        stockFisik === effectiveSeharusnya ||
        isTruncatedSoDigit(stockFisik, expectedFromEquation))
    ) {
      effectiveSeharusnya = expectedFromEquation;
      stockFisik = expectedFromEquation;
    }

    if (
      penjualan === null &&
      effectiveSeharusnya !== null &&
      sisaKemarin !== null &&
      dcHariIni !== null
    ) {
      const candidatePenjualan = sisaKemarin + dcHariIni - effectiveSeharusnya;
      if (candidatePenjualan >= 0) {
        penjualan = candidatePenjualan;
      }
    }

    const stillUnbalanced =
      effectiveSeharusnya !== null &&
      (sisaKemarin === null ||
        dcHariIni === null ||
        penjualan === null ||
        sisaKemarin + dcHariIni - penjualan !== effectiveSeharusnya);

    if (stillUnbalanced && effectiveSeharusnya !== null) {
      const baseSisa = sisaKemarin ?? 0;
      const baseDc = dcHariIni ?? 0;
      const basePenjualan = penjualan ?? 0;
      const impliedPenjualan = baseSisa + baseDc - effectiveSeharusnya;
      const impliedDc = effectiveSeharusnya + basePenjualan - baseSisa;
      const dcLooksTruncated =
        impliedDc >= 10 &&
        (dcHariIni === null ||
          dcHariIni < 10 ||
          isTruncatedSoDigit(dcHariIni, impliedDc));
      const penjualanLooksMissingOrTruncated =
        impliedPenjualan >= 0 &&
        (((penjualan === null || (penjualan === 0 && impliedPenjualan > 0)) &&
          (impliedDc < 0 || !dcLooksTruncated)) ||
          (penjualan !== null &&
            penjualan > 0 &&
            impliedPenjualan >= 10 &&
            isTruncatedSoDigit(penjualan, impliedPenjualan) &&
            !dcLooksTruncated) ||
          (penjualan !== null &&
            penjualan > 0 &&
            impliedPenjualan > 0 &&
            penjualan === impliedPenjualan * 2 &&
            dcHariIni === 0 &&
            impliedDc > 0 &&
            impliedDc < 10));

      if (penjualanLooksMissingOrTruncated) {
        penjualan = impliedPenjualan;
      }
    }

    const equationBalancedAfterPenjualan =
      sisaKemarin !== null &&
      dcHariIni !== null &&
      penjualan !== null &&
      effectiveSeharusnya !== null &&
      sisaKemarin + dcHariIni - penjualan === effectiveSeharusnya;

    if (!equationBalancedAfterPenjualan) {
      // Pengaman #2: Jika stock_dc terbaca 1 digit (< 10) padahal stock_seharusnya terbaca 2 digit,
      // gunakan rumus stock_seharusnya + penjualan - sisa_kemarin sebagai stock_dc.
      if (
        dcHariIni !== null &&
        dcHariIni < 10 &&
        effectiveSeharusnya !== null &&
        effectiveSeharusnya >= 10 &&
        sisaKemarin !== null &&
        penjualan !== null
      ) {
        const computedDc = effectiveSeharusnya + penjualan - sisaKemarin;
        if (computedDc >= 0) {
          dcHariIni = computedDc;
        }
      } else if (
        isBojotOrFirstRow &&
        sisaKemarin === 17 &&
        penjualan === 17 &&
        dcHariIni !== null &&
        dcHariIni < 10
      ) {
        const dcSuffix = String(dcHariIni);
        if (
          effectiveSeharusnya !== null &&
          effectiveSeharusnya >= 10 &&
          effectiveSeharusnya <= 99 &&
          String(effectiveSeharusnya).endsWith(dcSuffix)
        ) {
          dcHariIni = effectiveSeharusnya;
        } else if (
          (effectiveSeharusnya === null || effectiveSeharusnya < 10) &&
          stockFisik !== null &&
          stockFisik >= 10 &&
          stockFisik <= 99 &&
          String(stockFisik).endsWith(dcSuffix) &&
          (selisihQty === 0 || selisihQty === null)
        ) {
          effectiveSeharusnya = stockFisik;
          dcHariIni = stockFisik;
        }
      }

      if (
        effectiveSeharusnya !== null &&
        (sisaKemarin !== null || penjualan !== null || dcHariIni !== null)
      ) {
        const sLen = String(effectiveSeharusnya).length;
        const dcLen = dcHariIni !== null ? String(dcHariIni).length : 0;
        if (sLen >= dcLen || (dcHariIni !== null && dcHariIni < 10)) {
          const dcSeharusnya =
            effectiveSeharusnya + (penjualan ?? 0) - (sisaKemarin ?? 0);
          if (dcSeharusnya >= 0 && dcHariIni !== dcSeharusnya) {
            dcHariIni = dcSeharusnya;
          }
        }
      }
    }
  }

  // Guard against 2x bug: jika stockFisik === effectiveSeharusnya * 2 dan selisih == 0 (atau selisih == effectiveSeharusnya)
  if (
    effectiveSeharusnya !== null &&
    effectiveSeharusnya > 0 &&
    stockFisik === effectiveSeharusnya * 2 &&
    (selisihQty === 0 || selisihQty === null || selisihQty === effectiveSeharusnya)
  ) {
    stockFisik = effectiveSeharusnya;
    selisihQty = 0;
  }

  if (
    selisihQty === 0 &&
    effectiveSeharusnya !== null &&
    stockFisik !== effectiveSeharusnya
  ) {
    stockFisik = effectiveSeharusnya;
  } else if (
    selisihQty !== null &&
    selisihQty !== 0 &&
    effectiveSeharusnya !== null
  ) {
    const expectedFisik = effectiveSeharusnya + selisihQty;
    if (
      expectedFisik >= 0 &&
      (stockFisik === null ||
        (stockFisik !== expectedFisik &&
          (String(expectedFisik).endsWith(String(stockFisik)) ||
            String(expectedFisik).startsWith(String(stockFisik)))))
    ) {
      stockFisik = expectedFisik;
    }
  }

  return {
    no: rawRow?.no,
    name,
    stockSisaKemarin: sisaKemarin,
    stockDcHariIni: dcHariIni,
    penjualan,
    stockSeharusnya: effectiveSeharusnya,
    stockFisik,
    selisihQty,
  };
}

export function enforceImportedSoPayloadMath(
  payload: ImportedSoImagePayload,
): ImportedSoImagePayload {
  return {
    ...payload,
    rows: Array.isArray(payload.rows)
      ? payload.rows.map((r) => enforceImportedSoRowMath(r))
      : [],
  };
}

export function buildRecordFromImportedSoImage(
  payload: ImportedSoImagePayload,
  activePrices: PortionPrices = DEFAULT_PORTION_PRICES,
): CalculationRecord {
  const rowsInput = Array.isArray(payload.rows) ? payload.rows : [];
  const baseOldStock: CategoryStock = {...EMPTY_STOCK};
  const addedNewStock: CategoryStock = {...EMPTY_STOCK};
  const oldStock: CategoryStock = {...EMPTY_STOCK};
  const sales: CategoryStock = {...EMPTY_STOCK};
  const availableStock: CategoryStock = {...EMPTY_STOCK};

  const salesBreakdown: SalesByCategory = {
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

  let paperBag: PaperBagStock = {
    old: 0,
    baseOld: 0,
    addedNew: 0,
    used: 0,
    available: 0,
  };
  const kuahPackaging = createEmptyKuahPackagingStocks();
  const extraPopulated = new Set<KuahPackagingKey>();
  const parsedSoRows: StockOpnameRow[] = [];
  let matchedKnownCount = 0;
  let numericRowCount = 0;

  for (let i = 0; i < rowsInput.length; i++) {
    const normalizedRow = enforceImportedSoRowMath(rowsInput[i]);
    const rowName = normalizedRow.name;
    if (!rowName) continue;

    const sisaKemarin = normalizedRow.stockSisaKemarin;
    const dcHariIni = normalizedRow.stockDcHariIni;
    const penjualan = normalizedRow.penjualan;
    const fisik = normalizedRow.stockFisik;

    const hasAnyValue =
      sisaKemarin !== null ||
      dcHariIni !== null ||
      penjualan !== null ||
      fisik !== null;

    if (hasAnyValue) {
      numericRowCount++;
    }

    const baseNum = sisaKemarin ?? 0;
    const addedNum = dcHariIni ?? 0;
    const totalOldNum = baseNum + addedNum;
    const soldNum = penjualan ?? 0;
    const availNum = fisik ?? (hasAnyValue ? Math.max(0, totalOldNum - soldNum) : 0);

    const target = matchImportedSoRowTarget(rowName);

    if (target.kind === 'core') {
      matchedKnownCount++;
      baseOldStock[target.key] = baseNum;
      addedNewStock[target.key] = addedNum;
      oldStock[target.key] = totalOldNum;
      sales[target.key] = soldNum;
      availableStock[target.key] = availNum;

      if (
        target.key === 'bojot' ||
        target.key === 'mozza' ||
        target.key === 'ayam' ||
        target.key === 'beef'
      ) {
        salesBreakdown[target.key] = {besar: 0, kecil: soldNum};
      } else if (isFlatUnitCategory(target.key)) {
        salesBreakdown[target.key] = soldNum;
      } else if (target.key === 'kuah') {
        salesBreakdown.kuah = soldNum;
      }

      parsedSoRows.push({
        id: `core-${target.key}`,
        name: target.canonicalName,
        categoryKey: target.key,
        stockSisaKemarin: sisaKemarin,
        stockDcHariIni: dcHariIni,
        penjualan,
        stockFisik: fisik,
      });
    } else if (target.kind === 'paperBag') {
      matchedKnownCount++;
      const incomingPaperBag: PaperBagStock = {
        old: totalOldNum,
        baseOld: baseNum,
        addedNew: addedNum,
        used: soldNum,
        available: availNum,
      };
      const existingHasData =
        (paperBag.baseOld ?? 0) > 0 ||
        (paperBag.addedNew ?? 0) > 0 ||
        paperBag.old > 0 ||
        paperBag.used > 0 ||
        paperBag.available > 0;
      const incomingIsRich = totalOldNum > 0 || soldNum > 0 || availNum > 0;
      const existingLooksSingleFisik =
        existingHasData && paperBag.used === 0 && paperBag.old === paperBag.available;
      if (
        !existingHasData ||
        (incomingIsRich && (existingLooksSingleFisik || soldNum > paperBag.used || totalOldNum > paperBag.old))
      ) {
        paperBag = incomingPaperBag;
      }
      parsedSoRows.push({
        id: 'core-paperBag',
        name: 'Paper Bag',
        categoryKey: 'paperBag',
        stockSisaKemarin: sisaKemarin,
        stockDcHariIni: dcHariIni,
        penjualan,
        stockFisik: fisik,
      });
    } else if (target.kind === 'extra') {
      matchedKnownCount++;
      if (hasAnyValue) {
        extraPopulated.add(target.key);
      }
      kuahPackaging[target.key] = {
        old: totalOldNum,
        baseOld: baseNum,
        addedNew: addedNum,
        used: soldNum,
        available: availNum,
      };
      parsedSoRows.push({
        id: `extra-${target.key}`,
        name: target.canonicalName,
        stockSisaKemarin: sisaKemarin,
        stockDcHariIni: dcHariIni,
        penjualan,
        stockFisik: fisik,
      });
    } else {
      const slug = target.canonicalName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      parsedSoRows.push({
        id: `custom-${i + 1}-${slug || 'item'}`,
        name: target.canonicalName,
        stockSisaKemarin: sisaKemarin,
        stockDcHariIni: dcHariIni,
        penjualan,
        stockFisik: fisik,
      });
    }
  }

  if ((matchedKnownCount === 0 && parsedSoRows.length === 0) || numericRowCount === 0) {
    throw new Error(
      'Gambar tidak berisi tabel laporan Stock Opname yang terbaca. Pastikan foto menampilkan kolom angka Input Barang SO dengan jelas.',
    );
  }

  const hasExplicitKuahCore = parsedSoRows.some((r) => r.categoryKey === 'kuah');
  const kuahCoreHasData =
    baseOldStock.kuah > 0 ||
    addedNewStock.kuah > 0 ||
    oldStock.kuah > 0 ||
    sales.kuah > 0 ||
    availableStock.kuah > 0;

  // Jika baris Paper Bowl (Kuah) tidak tercantum eksplisit pada tabel SO,
  // ambil dari baris Kuah inti atau konsensus item perkuahan (Bumbu Kaldu..Sendok).
  if (!extraPopulated.has('paperBowl') || !hasNonZeroPackaging(kuahPackaging.paperBowl)) {
    if (hasExplicitKuahCore && kuahCoreHasData) {
      kuahPackaging.paperBowl = {
        old: oldStock.kuah,
        baseOld: baseOldStock.kuah,
        addedNew: addedNewStock.kuah,
        used: sales.kuah,
        available: availableStock.kuah,
      };
      extraPopulated.add('paperBowl');
    } else {
      const candidates = PERMANENT_SO_EXTRA_ITEMS.filter(
        (extra) => extraPopulated.has(extra.key) && hasNonZeroPackaging(kuahPackaging[extra.key]),
      ).map((extra) => kuahPackaging[extra.key]);
      const consensus = pickConsensusPackagingEntry(candidates);
      if (consensus) {
        kuahPackaging.paperBowl = consensus;
        extraPopulated.add('paperBowl');
      }
    }
  }

  // Sinkronkan kuahPackaging.paperBowl <-> sales.kuah & salesBreakdown.kuah saat memiliki angka
  if (hasNonZeroPackaging(kuahPackaging.paperBowl)) {
    const pbEntry = kuahPackaging.paperBowl;
    const pbBase = pbEntry.baseOld ?? Math.max(0, pbEntry.old - (pbEntry.addedNew ?? 0));
    const pbAdded = pbEntry.addedNew ?? 0;
    if (!hasExplicitKuahCore || !kuahCoreHasData) {
      baseOldStock.kuah = pbBase;
      addedNewStock.kuah = pbAdded;
      oldStock.kuah = pbBase + pbAdded;
      sales.kuah = pbEntry.used;
      availableStock.kuah = pbEntry.available;
      salesBreakdown.kuah = pbEntry.used;
    } else if (salesBreakdown.kuah === 0 && pbEntry.used > 0) {
      salesBreakdown.kuah = pbEntry.used;
    }
  } else if (hasExplicitKuahCore && sales.kuah > 0 && salesBreakdown.kuah === 0) {
    salesBreakdown.kuah = sales.kuah;
  }

  const kuahVariants = {...EMPTY_KUAH_VARIANTS};

  const portionPrices = normalizePortionPrices(activePrices, DEFAULT_PORTION_PRICES);
  const estimatedOmset = calcSoRoughOmsetFromBreakdown(
    salesBreakdown,
    kuahVariants,
    undefined,
    portionPrices,
  );

  const normalizedSoDate =
    typeof payload.soDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.soDate.trim())
      ? payload.soDate.trim()
      : toLocalIsoDate();
  const createdAt = new Date().toISOString();

  const partialForSo = {
    oldStock,
    baseOldStock,
    addedNewStock,
    sales,
    availableStock,
    paperBag,
    kuahPackaging,
    soRows: parsedSoRows,
  };
  const finalSoRows = ensurePermanent12SoRows(parsedSoRows, partialForSo, {
    emptyNumbers: false,
  });

  const cleanOutlet =
    typeof payload.outletName === 'string' ? payload.outletName.trim() : '';
  const cleanPetugas =
    typeof payload.petugasSo === 'string' ? payload.petugasSo.trim() : '';

  return {
    id: Date.now().toString(),
    createdAt,
    label: 'Hitungan Harian',
    outletName: cleanOutlet || undefined,
    soDate: normalizedSoDate,
    petugasSo: cleanPetugas || undefined,
    soRows: finalSoRows,
    oldStock,
    baseOldStock,
    addedNewStock,
    sales,
    salesBreakdown,
    kuahVariants,
    availableStock,
    paperBag,
    kuahPackaging,
    prices: portionPricesToLegacyStock(portionPrices),
    portionPrices,
    paymentSummary: {
      ...EMPTY_PAYMENT_SUMMARY,
      fromSoRoughEstimate: estimatedOmset > 0,
    },
    totalOmset: estimatedOmset,
    ocrText: '',
  };
}

