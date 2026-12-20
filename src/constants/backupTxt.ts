import {
  CIMOL_CATEGORIES,
  DEFAULT_PORTION_PRICES,
  EMPTY_KUAH_VARIANTS,
  EMPTY_MIX_SALES,
  EMPTY_PAYMENT_SUMMARY,
  EMPTY_SALES_BREAKDOWN,
  EMPTY_STOCK,
  KUAH_PACKAGING_ITEMS,
  RETUR_ITEM_LIST,
  breakdownWithKuahToTotals,
  calcMixPortions,
  calcMixUnits,
  calcPaperBagFromSales,
  calcTotalOmsetFromBreakdown,
  computePaymentMetrics,
  createEmptyKuahPackagingStocks,
  formatBreakdownShort,
  formatIsoDateShortID,
  formatKuahVariantsSummary,
  formatMixVariantsSummary,
  formatReturSummaryText,
  formatRupiah,
  getVarianceItems,
  hasAnyMixSales,
  hasAnyReturStock,
  normalizeKuahPackagingStocks,
  normalizeKuahVariants,
  normalizeMixSales,
  normalizePortionPrices,
  normalizeReturStock,
  portionPricesToLegacyStock,
  resolveSettlementPriorityDate,
  sanitizeParsedReceiptResult,
  sumKuahVariants,
} from './categories';
import {parseReceiptFromText} from './receiptParser';
import {
  buildDefaultSoRows,
  ensurePermanent12SoRows,
  toLocalIsoDate,
} from './stockOpname';
import {deflateRawSyncBytes, inflateRawSyncBytes} from '../utils/deflateSync';
import type {
  ActiveSessionBackupData,
  CalculationRecord,
  CategoryStock,
  CimolCategoryKey,
  CustomMenuPrice,
  KuahPackagingKey,
  KuahPackagingStocks,
  KuahVariantsCount,
  MixSalesCount,
  PaperBagStock,
  PortionPrices,
  ReturStockKey,
  ReturStockMap,
  SalesByCategory,
  SalesPaymentSummary,
  StockOpnameRow,
} from '../types/cimol';

export function formatWaReportText(params: {
  sessionNote?: string;
  receiptDate?: string | null;
  oldStock: CategoryStock;
  sales: CategoryStock;
  salesBreakdown: SalesByCategory;
  kuahVariants?: KuahVariantsCount;
  mixSales?: MixSalesCount;
  availableStock: CategoryStock;
  paperBag: PaperBagStock;
  kuahPackaging?: KuahPackagingStocks;
  portionPrices: PortionPrices;
  paymentSummary?: SalesPaymentSummary;
}): string {
  const {
    sessionNote,
    receiptDate,
    oldStock,
    sales,
    salesBreakdown,
    kuahVariants,
    mixSales,
    availableStock,
    paperBag,
    kuahPackaging,
    portionPrices,
    paymentSummary,
  } = params;

  const dateLabel = receiptDate
    ? formatIsoDateShortID(receiptDate)
    : formatIsoDateShortID(toLocalIsoDate());

  const calculatedOmset = calcTotalOmsetFromBreakdown(
    salesBreakdown,
    kuahVariants,
    mixSales,
    portionPrices,
  );
  const metrics = computePaymentMetrics(paymentSummary, calculatedOmset);
  const varianceItems = getVarianceItems(
    oldStock,
    sales,
    availableStock,
    paperBag,
    kuahPackaging,
  );

  const lines: string[] = [
    `*LAPORAN STOK & KEUANGAN CIMOL BOJOT AA*`,
    `Tanggal Struk: ${dateLabel}`,
  ];

  if (sessionNote?.trim()) {
    lines.push(`Catatan: ${sessionNote.trim()}`);
  }

  lines.push('');

  for (const cat of CIMOL_CATEGORIES) {
    if (cat.key === 'kuah') continue;
    const awal = oldStock[cat.key] ?? 0;
    const jual = sales[cat.key] ?? 0;
    const sisa = availableStock[cat.key] ?? 0;
    if (cat.key === 'frozen' || cat.key === 'airMineral') {
      lines.push(`${cat.name}: Awal ${awal} | Jual ${jual} | Sisa ${sisa}`);
    } else {
      const bd = salesBreakdown[cat.key];
      const bdText = bd.besar > 0 || bd.kecil > 0 ? ` (${formatBreakdownShort(bd)})` : '';
      lines.push(`${cat.name}: Awal ${awal} | Jual ${jual}${bdText} | Sisa ${sisa}`);
    }
  }

  lines.push(
    `Paper Bag: Awal ${paperBag.old} | Jual ${paperBag.used} | Sisa ${paperBag.available}`,
  );
  if (kuahPackaging) {
    const kuahSub = formatKuahVariantsSummary(kuahVariants);
    for (const kpMeta of KUAH_PACKAGING_ITEMS) {
      const kp = kuahPackaging[kpMeta.key];
      if (!kp) continue;
      if (kp.old > 0 || kp.used > 0 || kp.available > 0 || (sales.kuah ?? 0) > 0) {
        lines.push(
          `${kpMeta.name}: Awal ${kp.old} | Jual ${kp.used}${
            kpMeta.key === 'paperBowl' && kuahSub ? ` (${kuahSub})` : ''
          } | Sisa ${kp.available}`,
        );
      }
    }
  }

  if (hasAnyMixSales(mixSales) && mixSales) {
    const mixText = formatMixVariantsSummary(mixSales);
    lines.push(
      `Mix Terjual: ${calcMixPortions(mixSales)} porsi (${calcMixUnits(mixSales)} stok)${
        mixText ? ` — ${mixText}` : ''
      }`,
    );
  }

  lines.push('');

  if (varianceItems.length === 0) {
    lines.push(`Status Stok: ✓ Pas (0)`);
  } else {
    lines.push(`Status Stok: ⚠ Ada Selisih`);
    for (const v of varianceItems) {
      lines.push(`⚠ Selisih ${v.name}: ${v.diff > 0 ? `+${v.diff}` : v.diff}`);
    }
  }

  lines.push('');

  const totalOmsetBeforeDisc =
    metrics.grossSales > 0 ? metrics.grossSales : metrics.netOmset + metrics.discountBill;
  lines.push(`Total Omset: ${formatRupiah(totalOmsetBeforeDisc)}`);
  if (metrics.discountBill > 0) {
    lines.push(`Discount Bill: ${formatRupiah(metrics.discountBill)}`);
  }
  lines.push(`Omset Bersih: ${formatRupiah(metrics.netOmset)}`);
  lines.push(`QR BCA: ${formatRupiah(metrics.qrBca)}`);
  if (metrics.hasQrDiff) {
    const sign = metrics.qrBcaDiff > 0 ? '+' : '-';
    lines.push(
      `Selisih QR BCA vs POS: ${sign}${formatRupiah(Math.abs(metrics.qrBcaDiff))} (QR POS: ${formatRupiah(metrics.qrBcaDretail)})`,
    );
  }
  lines.push(`TikTok Go (Net): ${formatRupiah(metrics.tiktokGoNet)}`);
  if (metrics.gofood > 0) {
    lines.push(`GoFood: ${formatRupiah(metrics.gofood)}`);
  }
  if (metrics.cashOut > 0) {
    const cashOutNoteSuffix = paymentSummary?.cashOutNote?.trim()
      ? ` (${paymentSummary.cashOutNote.trim()})`
      : '';
    lines.push(`Cash Out${cashOutNoteSuffix}: -${formatRupiah(metrics.cashOut)}`);
  }
  if (metrics.cashIn > 0) {
    lines.push(`Cash In: +${formatRupiah(metrics.cashIn)}`);
  }
  lines.push(`*Cash: ${formatRupiah(metrics.expectedCash)}*`);

  return lines.join('\n');
}

function fmtNumPlain(n: number): string {
  return String(Math.max(0, Math.round(n)));
}

function fmtSignedPlain(n: number): string {
  return String(Math.round(n));
}

function parsePlainInt(raw?: string): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/rp/gi, '').replace(/[^0-9-]/g, '');
  const n = parseInt(cleaned, 10);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
}

function parseSignedInt(raw?: string): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/rp/gi, '').replace(/[^0-9-]/g, '');
  const n = parseInt(cleaned, 10);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function parseReturSummaryLine(raw: string): ReturStockMap {
  const out: ReturStockMap = {};
  const parts = raw.split(',');
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const m = /^(.+?)\s+(-?\d+)$/.exec(trimmed);
    if (!m) continue;
    const nameLower = m[1].trim().toLowerCase();
    const num = parseSignedInt(m[2]);
    if (num === 0) continue;
    const neg = num > 0 ? -num : num;
    const matched = RETUR_ITEM_LIST.find(
      (entry) =>
        entry.meta.name.toLowerCase() === nameLower ||
        entry.key.toLowerCase() === nameLower ||
        (nameLower.includes('mineral') && entry.key === 'airMineral') ||
        (nameLower.includes('frozen') && entry.key === 'frozen') ||
        (nameLower.includes('bowl') && entry.key === 'paperBowl') ||
        (nameLower.includes('bag') && entry.key === 'paperBag'),
    );
    if (matched) {
      out[matched.key as ReturStockKey] = neg;
    }
  }
  return out;
}

export function buildTxtBackup(
  records: CalculationRecord[],
  active: ActiveSessionBackupData,
): string {
  const lines: string[] = [
    '=== BACKUP DATA HITUNG CIMOL ===',
    `Diekspor: ${new Date().toISOString()}`,
    '',
    '[ATUR HARGA]',
    `Bojot Kecil: ${fmtNumPlain(active.prices.bojot.kecil)}`,
    `Bojot Besar: ${fmtNumPlain(active.prices.bojot.besar)}`,
    `Mozza Kecil: ${fmtNumPlain(active.prices.mozza.kecil)}`,
    `Mozza Besar: ${fmtNumPlain(active.prices.mozza.besar)}`,
    `Ayam Kecil: ${fmtNumPlain(active.prices.ayam.kecil)}`,
    `Ayam Besar: ${fmtNumPlain(active.prices.ayam.besar)}`,
    `Beef Kecil: ${fmtNumPlain(active.prices.beef.kecil)}`,
    `Beef Besar: ${fmtNumPlain(active.prices.beef.besar)}`,
    `Kuah: ${fmtNumPlain(active.prices.kuah)}`,
    `Mix Bojot Mozza: ${fmtNumPlain(active.prices.mixBojotMozza)}`,
    `Mix Ayam Beef: ${fmtNumPlain(active.prices.mixAyamBeef)}`,
    `Cimol Frozen: ${fmtNumPlain(active.prices.frozen)}`,
    `Air Mineral 600 ML: ${fmtNumPlain(active.prices.airMineral)}`,
    ...(active.prices.customMenus ?? []).map(
      (cm) => `CustomHarga ${cm.name}: ${fmtNumPlain(cm.price)}`,
    ),
    '',
    '[SESI AKTIF]',
    `Tanggal Struk: ${active.receiptDate || toLocalIsoDate()}`,
    `Catatan Sesi: ${active.sessionNote || ''}`,
    `Total Omset Gross: ${fmtNumPlain(active.paymentSummary.grossSales ?? 0)}`,
    `Omset Bersih Manual: ${fmtNumPlain(active.paymentSummary.customTotalOmset ?? 0)}`,
    `Manual Omset Flag: ${active.paymentSummary.manualTotalOmset ? '1' : '0'}`,
    `Discount Bill: ${fmtNumPlain(active.paymentSummary.tiktokGoDiscount ?? 0)}`,
    `QR BCA: ${fmtNumPlain(active.paymentSummary.qrBca ?? 0)}`,
    `QR BCA Dretail: ${fmtNumPlain(active.paymentSummary.qrBcaDretail ?? 0)}`,
    `TikTok Go (Net): ${fmtNumPlain(active.paymentSummary.tiktokGo ?? 0)}`,
    `GoFood: ${fmtNumPlain(active.paymentSummary.gofood ?? 0)}`,
    `GoFood POS: ${fmtNumPlain(active.paymentSummary.posGofood ?? 0)}`,
    `Cash Out: ${fmtNumPlain(active.paymentSummary.cashOut ?? 0)}`,
    `Cash In: ${fmtNumPlain(active.paymentSummary.cashIn ?? 0)}`,
    ...(active.paymentSummary.qrBcaDiffNote?.trim()
      ? [`Catatan Selisih QR BCA: ${active.paymentSummary.qrBcaDiffNote.trim()}`]
      : []),
    ...(active.paymentSummary.tiktokGoDiffNote?.trim()
      ? [`Catatan Selisih TikTok Go: ${active.paymentSummary.tiktokGoDiffNote.trim()}`]
      : []),
    ...(active.paymentSummary.cashOutNote?.trim()
      ? [`Catatan Cash Out: ${active.paymentSummary.cashOutNote.trim()}`]
      : []),
  ];

  if (active.baseOldStock && active.addedNewStock && active.availableStock && active.salesBreakdown) {
    lines.push('[STOK SESI AKTIF]');
    for (const cat of CIMOL_CATEGORIES) {
      const lama = active.baseOldStock[cat.key] ?? 0;
      const baru = active.addedNewStock[cat.key] ?? 0;
      const sisa = active.availableStock[cat.key] ?? 0;
      if (cat.key === 'kuah') {
        const kv = normalizeKuahVariants(active.kuahVariants);
        lines.push(
          `${cat.name}: Lama ${lama} | Baru ${baru} | Jual ${kv.bojot}/${kv.mozza}/${kv.ayam}/${kv.beef} | Sisa ${sisa}`,
        );
      } else if (cat.key === 'frozen' || cat.key === 'airMineral') {
        lines.push(
          `${cat.name}: Lama ${lama} | Baru ${baru} | Jual ${active.salesBreakdown[cat.key]} | Sisa ${sisa}`,
        );
      } else {
        const bd = active.salesBreakdown[cat.key];
        lines.push(
          `${cat.name}: Lama ${lama} | Baru ${baru} | Jual ${bd.besar}B/${bd.kecil}K | Sisa ${sisa}`,
        );
      }
    }
    if (active.paperBag) {
      lines.push(
        `Paper Bag: Lama ${active.paperBag.baseOld ?? active.paperBag.old} | Baru ${active.paperBag.addedNew ?? 0} | Jual ${active.paperBag.used} | Sisa ${active.paperBag.available}`,
      );
    }
    if (active.kuahPackaging) {
      for (const kpMeta of KUAH_PACKAGING_ITEMS) {
        const kp = active.kuahPackaging[kpMeta.key];
        if (!kp) continue;
        lines.push(
          `${kpMeta.name}: Lama ${kp.baseOld ?? kp.old} | Baru ${kp.addedNew ?? 0} | Jual ${kp.used} | Sisa ${kp.available}`,
        );
      }
    }
    if (hasAnyMixSales(active.mixSales) && active.mixSales) {
      const m = active.mixSales;
      lines.push(
        `Mix Counts: ${m.bojotMozza},${m.bojotAyam},${m.bojotBeef},${m.mozzaAyam},${m.mozzaBeef},${m.ayamBeef}`,
      );
    }
    if ((active.salesBreakdown.bundlingNgejuBeef ?? 0) > 0) {
      lines.push(`Bundling Ngeju Beef: ${fmtNumPlain(active.salesBreakdown.bundlingNgejuBeef ?? 0)}`);
    }
    if (hasAnyReturStock(active.returStock)) {
      lines.push(`Retur: ${formatReturSummaryText(active.returStock)}`);
    }
  }

  lines.push('', '[ARSIP RIWAYAT]');

  for (const rec of records) {
    const pPrices = normalizePortionPrices(rec.portionPrices ?? rec.prices, active.prices);
    const calcOmset = calcTotalOmsetFromBreakdown(
      rec.salesBreakdown ?? EMPTY_SALES_BREAKDOWN,
      rec.kuahVariants,
      rec.mixSales,
      pPrices,
    );
    const metrics = computePaymentMetrics(
      rec.paymentSummary
        ? {
            ...rec.paymentSummary,
            manualTotalOmset: rec.totalOmset !== undefined ? true : rec.paymentSummary.manualTotalOmset,
            customTotalOmset: rec.totalOmset ?? rec.paymentSummary.customTotalOmset,
          }
        : undefined,
      rec.totalOmset ?? calcOmset,
    );
    const totalOmsetGross =
      metrics.grossSales > 0 ? metrics.grossSales : metrics.netOmset + metrics.discountBill;

    lines.push('--- RECORD ---');
    lines.push(`ID: ${rec.id}`);
    lines.push(`Dibuat: ${rec.createdAt}`);
    lines.push(`Judul: ${rec.label}`);
    lines.push(`Tanggal SO: ${rec.soDate || toLocalIsoDate(rec.createdAt)}`);
    if (rec.outletName) lines.push(`Outlet: ${rec.outletName}`);
    if (rec.petugasSo) lines.push(`Petugas: ${rec.petugasSo}`);
    lines.push(`Total Omset: ${fmtNumPlain(totalOmsetGross)}`);
    lines.push(`Discount Bill: ${fmtNumPlain(metrics.discountBill)}`);
    lines.push(`Omset Bersih: ${fmtNumPlain(metrics.netOmset)}`);
    lines.push(`QR BCA: ${fmtNumPlain(metrics.qrBca)}`);
    lines.push(`QR BCA Dretail: ${fmtNumPlain(metrics.qrBcaDretail)}`);
    lines.push(`TikTok Go (Net): ${fmtNumPlain(metrics.tiktokGoNet)}`);
    lines.push(`GoFood: ${fmtNumPlain(metrics.gofood)}`);
    if (metrics.posGofood > 0) lines.push(`GoFood POS: ${fmtNumPlain(metrics.posGofood)}`);
    lines.push(`Cash Out: ${fmtNumPlain(metrics.cashOut)}`);
    lines.push(`Cash In: ${fmtNumPlain(metrics.cashIn)}`);
    lines.push(`Cash: ${fmtSignedPlain(metrics.expectedCash)}`);
    if (rec.paymentSummary?.qrBcaDiffNote?.trim()) {
      lines.push(`Catatan Selisih QR BCA: ${rec.paymentSummary.qrBcaDiffNote.trim()}`);
    }
    if (rec.paymentSummary?.tiktokGoDiffNote?.trim()) {
      lines.push(`Catatan Selisih TikTok Go: ${rec.paymentSummary.tiktokGoDiffNote.trim()}`);
    }
    if (rec.paymentSummary?.cashOutNote?.trim()) {
      lines.push(`Catatan Cash Out: ${rec.paymentSummary.cashOutNote.trim()}`);
    }

    for (const cat of CIMOL_CATEGORIES) {
      const totalOld = rec.oldStock[cat.key] ?? 0;
      const added = rec.addedNewStock?.[cat.key] ?? 0;
      const base = rec.baseOldStock?.[cat.key] ?? Math.max(0, totalOld - added);
      const avail = rec.availableStock[cat.key] ?? 0;
      if (cat.key === 'kuah') {
        const kv = normalizeKuahVariants(rec.kuahVariants);
        const sold = rec.sales[cat.key] ?? 0;
        lines.push(
          `Item ${cat.name}: Lama ${base} | Baru ${added} | Jual ${sold} (${kv.bojot}/${kv.mozza}/${kv.ayam}/${kv.beef}) | Sisa ${avail}`,
        );
      } else if (cat.key === 'frozen' || cat.key === 'airMineral') {
        const sold = rec.sales[cat.key] ?? 0;
        lines.push(`Item ${cat.name}: Lama ${base} | Baru ${added} | Jual ${sold} | Sisa ${avail}`);
      } else {
        const bd = rec.salesBreakdown?.[cat.key];
        const sold = rec.sales[cat.key] ?? 0;
        const bdPart = bd ? ` (${bd.besar}B/${bd.kecil}K)` : '';
        lines.push(
          `Item ${cat.name}: Lama ${base} | Baru ${added} | Jual ${sold}${bdPart} | Sisa ${avail}`,
        );
      }
    }

    if (rec.paperBag) {
      const added = rec.paperBag.addedNew ?? 0;
      const base = rec.paperBag.baseOld ?? Math.max(0, rec.paperBag.old - added);
      lines.push(
        `Item Paper Bag: Lama ${base} | Baru ${added} | Jual ${rec.paperBag.used} | Sisa ${rec.paperBag.available}`,
      );
    }
    if (rec.kuahPackaging) {
      for (const kpMeta of KUAH_PACKAGING_ITEMS) {
        const kp = rec.kuahPackaging[kpMeta.key];
        if (!kp) continue;
        const added = kp.addedNew ?? 0;
        const base = kp.baseOld ?? Math.max(0, kp.old - added);
        lines.push(
          `Item ${kpMeta.name}: Lama ${base} | Baru ${added} | Jual ${kp.used} | Sisa ${kp.available}`,
        );
      }
    }
    if (hasAnyMixSales(rec.mixSales) && rec.mixSales) {
      const m = rec.mixSales;
      lines.push(
        `Mix Counts: ${m.bojotMozza},${m.bojotAyam},${m.bojotBeef},${m.mozzaAyam},${m.mozzaBeef},${m.ayamBeef}`,
      );
    }
    if ((rec.salesBreakdown?.bundlingNgejuBeef ?? 0) > 0) {
      lines.push(`Bundling Ngeju Beef: ${fmtNumPlain(rec.salesBreakdown?.bundlingNgejuBeef ?? 0)}`);
    }
    if (hasAnyReturStock(rec.returStock)) {
      lines.push(`Retur: ${formatReturSummaryText(rec.returStock)}`);
    }
    if (rec.ocrText?.trim()) {
      const encoded = rec.ocrText.trim().replace(/\r?\n/g, '\\n');
      lines.push(`Teks Struk: ${encoded}`);
    }
  }

  return lines.join('\n');
}

const ITEM_NAME_TO_KEY: Array<{
  match: RegExp;
  key: CimolCategoryKey | 'paperBag' | KuahPackagingKey;
}> = [
  {match: /^bojot$/i, key: 'bojot'},
  {match: /^mozza$/i, key: 'mozza'},
  {match: /^ayam$/i, key: 'ayam'},
  {match: /^beef$/i, key: 'beef'},
  {match: /^kuah$/i, key: 'kuah'},
  {match: /^cimol\s*frozen$/i, key: 'frozen'},
  {match: /^air\s*mineral/i, key: 'airMineral'},
  {match: /^paper\s*bag$/i, key: 'paperBag'},
  {match: /^paper\s*bowl(?:\s*\(kuah\))?$/i, key: 'paperBowl'},
  {match: /^bumbu\s*kaldu$/i, key: 'bumbuKaldu'},
  {match: /^bumbu\s*keju\s*pedas$/i, key: 'bumbuKejuPedas'},
  {match: /^chili\s*oil$/i, key: 'chiliOil'},
  {match: /^pilus\s*cikur$/i, key: 'pilusCikur'},
  {match: /^sendok$/i, key: 'sendok'},
];

export interface ParsedTxtBackupResult {
  prices?: PortionPrices;
  activeSession?: Partial<ActiveSessionBackupData>;
  records: CalculationRecord[];
  parsedPricesCount: number;
  parsedRecordsCount: number;
  error?: string;
}

export function parseTxtBackup(rawText: string): ParsedTxtBackupResult {
  const lines = rawText.split(/\r?\n/);
  let section: 'none' | 'prices' | 'active' | 'activeStock' | 'history' = 'none';

  const prices: PortionPrices = normalizePortionPrices(DEFAULT_PORTION_PRICES);
  let parsedPricesCount = 0;

  const activePayment: SalesPaymentSummary = {...EMPTY_PAYMENT_SUMMARY};
  let activeReceiptDate: string | undefined;
  let activeNote: string | undefined;
  let hasActiveFinancials = false;

  const activeBaseOld: CategoryStock = {...EMPTY_STOCK};
  const activeAddedNew: CategoryStock = {...EMPTY_STOCK};
  const activeAvail: CategoryStock = {...EMPTY_STOCK};
  const activeBd: SalesByCategory = {
    bojot: {besar: 0, kecil: 0},
    mozza: {besar: 0, kecil: 0},
    ayam: {besar: 0, kecil: 0},
    beef: {besar: 0, kecil: 0},
    kuah: 0,
    frozen: 0,
    airMineral: 0,
  };
  const activeKuah: KuahVariantsCount = {...EMPTY_KUAH_VARIANTS};
  let activeMix: MixSalesCount = {...EMPTY_MIX_SALES, items: []};
  let activePb: PaperBagStock | undefined;
  let activeKp: KuahPackagingStocks | undefined;
  let activeRetur: ReturStockMap = {};
  let hasActiveStock = false;

  const records: CalculationRecord[] = [];
  let currentRec: Partial<CalculationRecord> | null = null;
  let curBaseOld: CategoryStock = {...EMPTY_STOCK};
  let curAddedNew: CategoryStock = {...EMPTY_STOCK};
  let curSales: CategoryStock = {...EMPTY_STOCK};
  let curAvail: CategoryStock = {...EMPTY_STOCK};
  let curRetur: ReturStockMap = {};
  let curBd: SalesByCategory = {
    bojot: {besar: 0, kecil: 0},
    mozza: {besar: 0, kecil: 0},
    ayam: {besar: 0, kecil: 0},
    beef: {besar: 0, kecil: 0},
    kuah: 0,
    frozen: 0,
    airMineral: 0,
  };
  let curKuah: KuahVariantsCount = {...EMPTY_KUAH_VARIANTS};
  let curMix: MixSalesCount = {...EMPTY_MIX_SALES, items: []};
  let curPb: PaperBagStock | undefined;
  let curKp: KuahPackagingStocks | undefined;
  let curPay: SalesPaymentSummary = {...EMPTY_PAYMENT_SUMMARY};

  const flushRecord = () => {
    if (!currentRec) return;
    const oldStock: CategoryStock = {
      bojot: curBaseOld.bojot + curAddedNew.bojot,
      mozza: curBaseOld.mozza + curAddedNew.mozza,
      ayam: curBaseOld.ayam + curAddedNew.ayam,
      beef: curBaseOld.beef + curAddedNew.beef,
      kuah: curBaseOld.kuah + curAddedNew.kuah,
      frozen: curBaseOld.frozen + curAddedNew.frozen,
      airMineral: curBaseOld.airMineral + curAddedNew.airMineral,
    };
    const finalMix = hasAnyMixSales(curMix) ? normalizeMixSales(curMix) : undefined;
    const finalSales =
      curSales.bojot +
        curSales.mozza +
        curSales.ayam +
        curSales.beef +
        curSales.kuah +
        curSales.frozen +
        curSales.airMineral >
      0
        ? curSales
        : breakdownWithKuahToTotals(curBd, curKuah, finalMix);
    const createdAt = currentRec.createdAt || new Date().toISOString();
    const rec: CalculationRecord = {
      id:
        currentRec.id ||
        `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt,
      label: currentRec.label || 'Hitungan Harian',
      outletName: currentRec.outletName ?? '',
      soDate:
        currentRec.soDate ||
        resolveSettlementPriorityDate(currentRec.ocrText) ||
        toLocalIsoDate(createdAt),
      petugasSo: currentRec.petugasSo ?? '',
      oldStock,
      baseOldStock: {...curBaseOld},
      addedNewStock: {...curAddedNew},
      sales: finalSales,
      salesBreakdown: curBd,
      kuahVariants: curKuah,
      mixSales: finalMix,
      availableStock: {...curAvail},
      returStock: hasAnyReturStock(curRetur) ? normalizeReturStock(curRetur) : undefined,
      paperBag: curPb,
      kuahPackaging: curKp,
      prices: portionPricesToLegacyStock(prices),
      portionPrices: normalizePortionPrices(prices),
      paymentSummary: curPay,
      totalOmset: currentRec.totalOmset,
      ocrText: currentRec.ocrText ?? '',
    };
    rec.soRows = buildDefaultSoRows(rec);
    records.push(rec);
    currentRec = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^\[ATUR\s+HARGA\]/i.test(line)) {
      flushRecord();
      section = 'prices';
      continue;
    }
    if (/^\[SESI\s+AKTIF\]/i.test(line)) {
      flushRecord();
      section = 'active';
      continue;
    }
    if (/^\[STOK\s+SESI\s+AKTIF\]/i.test(line)) {
      flushRecord();
      section = 'activeStock';
      continue;
    }
    if (/^\[ARSIP\s+RIWAYAT\]/i.test(line)) {
      flushRecord();
      section = 'history';
      continue;
    }

    if (section === 'prices') {
      const m = /^([^:]+):\s*(.+)$/.exec(line);
      if (!m) continue;
      const keyLabel = m[1].trim().toLowerCase();
      const val = parsePlainInt(m[2]);
      if (keyLabel === 'bojot kecil') { prices.bojot.kecil = val; parsedPricesCount++; }
      else if (keyLabel === 'bojot besar') { prices.bojot.besar = val; parsedPricesCount++; }
      else if (keyLabel === 'mozza kecil') { prices.mozza.kecil = val; parsedPricesCount++; }
      else if (keyLabel === 'mozza besar') { prices.mozza.besar = val; parsedPricesCount++; }
      else if (keyLabel === 'ayam kecil') { prices.ayam.kecil = val; parsedPricesCount++; }
      else if (keyLabel === 'ayam besar') { prices.ayam.besar = val; parsedPricesCount++; }
      else if (keyLabel === 'beef kecil') { prices.beef.kecil = val; parsedPricesCount++; }
      else if (keyLabel === 'beef besar') { prices.beef.besar = val; parsedPricesCount++; }
      else if (keyLabel === 'kuah') { prices.kuah = val; parsedPricesCount++; }
      else if (keyLabel === 'mix bojot mozza') { prices.mixBojotMozza = val; parsedPricesCount++; }
      else if (keyLabel === 'mix ayam beef') { prices.mixAyamBeef = val; parsedPricesCount++; }
      else if (keyLabel === 'cimol mix' || keyLabel === 'mix') { prices.mix = val; parsedPricesCount++; }
      else if (keyLabel === 'cimol frozen' || keyLabel === 'frozen') { prices.frozen = val; parsedPricesCount++; }
      else if (keyLabel.startsWith('air mineral')) { prices.airMineral = val; parsedPricesCount++; }
      else if (keyLabel.startsWith('customharga ')) {
        const customName = m[1].trim().slice('CustomHarga '.length).trim();
        if (customName) {
          prices.customMenus = [
            ...(prices.customMenus ?? []),
            {
              id: `custom-${(prices.customMenus?.length ?? 0) + 1}`,
              name: customName,
              price: val,
            },
          ];
          parsedPricesCount++;
        }
      }
      continue;
    }

    if (section === 'active') {
      const m = /^([^:]+):\s*(.*)$/.exec(line);
      if (!m) continue;
      const label = m[1].trim().toLowerCase();
      const valStr = m[2].trim();
      if (label === 'tanggal struk') activeReceiptDate = valStr || undefined;
      else if (label === 'catatan sesi') activeNote = valStr;
      else if (label === 'total omset gross') { activePayment.grossSales = parsePlainInt(valStr); hasActiveFinancials = true; }
      else if (label === 'omset bersih manual') { activePayment.customTotalOmset = parsePlainInt(valStr); hasActiveFinancials = true; }
      else if (label === 'manual omset flag') { activePayment.manualTotalOmset = valStr === '1'; }
      else if (label === 'discount bill') { activePayment.tiktokGoDiscount = parsePlainInt(valStr); hasActiveFinancials = true; }
      else if (label === 'qr bca') { activePayment.qrBca = parsePlainInt(valStr); hasActiveFinancials = true; }
      else if (label === 'qr bca dretail') { activePayment.qrBcaDretail = parsePlainInt(valStr); }
      else if (label === 'tiktok go (net)') { activePayment.tiktokGo = parsePlainInt(valStr); hasActiveFinancials = true; }
      else if (label === 'gofood') { activePayment.gofood = parsePlainInt(valStr); hasActiveFinancials = true; }
      else if (label === 'gofood pos') { activePayment.posGofood = parsePlainInt(valStr); hasActiveFinancials = true; }
      else if (label === 'cash out') { activePayment.cashOut = parsePlainInt(valStr); hasActiveFinancials = true; }
      else if (label === 'cash in') { activePayment.cashIn = parsePlainInt(valStr); hasActiveFinancials = true; }
      else if (label === 'catatan selisih qr bca') { activePayment.qrBcaDiffNote = valStr; hasActiveFinancials = true; }
      else if (label === 'catatan selisih tiktok go') { activePayment.tiktokGoDiffNote = valStr; hasActiveFinancials = true; }
      else if (label === 'catatan cash out') { activePayment.cashOutNote = valStr; hasActiveFinancials = true; }
      continue;
    }

    if (section === 'activeStock') {
      if (line.startsWith('Retur:')) {
        activeRetur = parseReturSummaryLine(line.replace('Retur:', ''));
        continue;
      }
      if (line.startsWith('Bundling Ngeju Beef:')) {
        activeBd.bundlingNgejuBeef = parsePlainInt(line.replace('Bundling Ngeju Beef:', ''));
        continue;
      }
      if (line.startsWith('Mix Counts:')) {
        const nums = line.replace('Mix Counts:', '').split(',').map((s) => parsePlainInt(s));
        activeMix = {
          bojotMozza: nums[0] ?? 0,
          bojotAyam: nums[1] ?? 0,
          bojotBeef: nums[2] ?? 0,
          mozzaAyam: nums[3] ?? 0,
          mozzaBeef: nums[4] ?? 0,
          ayamBeef: nums[5] ?? 0,
          items: [],
        };
        continue;
      }
      const m = /^([^:]+):\s*Lama\s+(\d+)\s*\|\s*Baru\s+(\d+)\s*\|\s*Jual\s+([^|]+)\|\s*Sisa\s+(\d+)/i.exec(line);
      if (!m) continue;
      hasActiveStock = true;
      const itemLabel = m[1].trim();
      const lama = parsePlainInt(m[2]);
      const baru = parsePlainInt(m[3]);
      const jualRaw = m[4].trim();
      const sisa = parsePlainInt(m[5]);
      const matched = ITEM_NAME_TO_KEY.find((entry) => entry.match.test(itemLabel));
      if (!matched) continue;
      if (matched.key === 'paperBag') {
        activePb = {baseOld: lama, addedNew: baru, old: lama + baru, used: parsePlainInt(jualRaw), available: sisa};
      } else if (
        matched.key === 'paperBowl' ||
        matched.key === 'bumbuKaldu' ||
        matched.key === 'bumbuKejuPedas' ||
        matched.key === 'chiliOil' ||
        matched.key === 'pilusCikur' ||
        matched.key === 'sendok'
      ) {
        if (!activeKp) activeKp = createEmptyKuahPackagingStocks();
        activeKp[matched.key] = {
          baseOld: lama,
          addedNew: baru,
          old: lama + baru,
          used: parsePlainInt(jualRaw),
          available: sisa,
        };
      } else {
        activeBaseOld[matched.key] = lama;
        activeAddedNew[matched.key] = baru;
        activeAvail[matched.key] = sisa;
        if (matched.key === 'kuah') {
          const kvParts = jualRaw.split('/').map((x) => parsePlainInt(x));
          if (kvParts.length >= 4) {
            activeKuah.bojot = kvParts[0] ?? 0;
            activeKuah.mozza = kvParts[1] ?? 0;
            activeKuah.ayam = kvParts[2] ?? 0;
            activeKuah.beef = kvParts[3] ?? 0;
          } else {
            activeKuah.bojot = 0;
            activeKuah.mozza = kvParts[0] ?? 0;
            activeKuah.ayam = kvParts[1] ?? 0;
            activeKuah.beef = kvParts[2] ?? 0;
          }
          activeBd.kuah = sumKuahVariants(activeKuah);
        } else if (matched.key === 'frozen' || matched.key === 'airMineral') {
          activeBd[matched.key] = parsePlainInt(jualRaw);
        } else {
          const bk = /(\d+)B\/(\d+)K/i.exec(jualRaw);
          if (bk) {
            activeBd[matched.key] = {besar: parsePlainInt(bk[1]), kecil: parsePlainInt(bk[2])};
          }
        }
      }
      continue;
    }

    if (section === 'history') {
      if (/^---\s*RECORD\s*---$/i.test(line)) {
        flushRecord();
        currentRec = {};
        curBaseOld = {...EMPTY_STOCK};
        curAddedNew = {...EMPTY_STOCK};
        curSales = {...EMPTY_STOCK};
        curAvail = {...EMPTY_STOCK};
        curRetur = {};
        curBd = {
          bojot: {besar: 0, kecil: 0},
          mozza: {besar: 0, kecil: 0},
          ayam: {besar: 0, kecil: 0},
          beef: {besar: 0, kecil: 0},
          kuah: 0,
          frozen: 0,
          airMineral: 0,
        };
        curKuah = {...EMPTY_KUAH_VARIANTS};
        curMix = {...EMPTY_MIX_SALES, items: []};
        curPb = undefined;
        curKp = undefined;
        curPay = {...EMPTY_PAYMENT_SUMMARY};
        continue;
      }
      if (!currentRec) continue;

      if (line.startsWith('Retur:')) {
        curRetur = parseReturSummaryLine(line.replace('Retur:', ''));
        continue;
      }
      if (line.startsWith('Bundling Ngeju Beef:')) {
        curBd.bundlingNgejuBeef = parsePlainInt(line.replace('Bundling Ngeju Beef:', ''));
        continue;
      }
      if (line.startsWith('Mix Counts:')) {
        const nums = line.replace('Mix Counts:', '').split(',').map((s) => parsePlainInt(s));
        curMix = {
          bojotMozza: nums[0] ?? 0,
          bojotAyam: nums[1] ?? 0,
          bojotBeef: nums[2] ?? 0,
          mozzaAyam: nums[3] ?? 0,
          mozzaBeef: nums[4] ?? 0,
          ayamBeef: nums[5] ?? 0,
          items: [],
        };
        continue;
      }

      if (line.startsWith('Item ')) {
        const m = /^Item\s+([^:]+):\s*Lama\s+(\d+)\s*\|\s*Baru\s+(\d+)\s*\|\s*Jual\s+([^|]+)\|\s*Sisa\s+(\d+)/i.exec(line);
        if (!m) continue;
        const itemLabel = m[1].trim();
        const lama = parsePlainInt(m[2]);
        const baru = parsePlainInt(m[3]);
        const jualRaw = m[4].trim();
        const sisa = parsePlainInt(m[5]);
        const matched = ITEM_NAME_TO_KEY.find((entry) => entry.match.test(itemLabel));
        if (!matched) continue;
        if (matched.key === 'paperBag') {
          curPb = {baseOld: lama, addedNew: baru, old: lama + baru, used: parsePlainInt(jualRaw), available: sisa};
        } else if (
          matched.key === 'paperBowl' ||
          matched.key === 'bumbuKaldu' ||
          matched.key === 'bumbuKejuPedas' ||
          matched.key === 'chiliOil' ||
          matched.key === 'pilusCikur' ||
          matched.key === 'sendok'
        ) {
          if (!curKp) curKp = createEmptyKuahPackagingStocks();
          curKp[matched.key] = {
            baseOld: lama,
            addedNew: baru,
            old: lama + baru,
            used: parsePlainInt(jualRaw),
            available: sisa,
          };
        } else {
          curBaseOld[matched.key] = lama;
          curAddedNew[matched.key] = baru;
          curAvail[matched.key] = sisa;
          const leadingSold = /^(\d+)/.exec(jualRaw);
          curSales[matched.key] = leadingSold ? parsePlainInt(leadingSold[1]) : 0;
          if (matched.key === 'kuah') {
            const kv4 = /\((\d+)\/(\d+)\/(\d+)\/(\d+)\)/.exec(jualRaw);
            const kv3 = /\((\d+)\/(\d+)\/(\d+)\)/.exec(jualRaw);
            if (kv4) {
              curKuah = {
                bojot: parsePlainInt(kv4[1]),
                mozza: parsePlainInt(kv4[2]),
                ayam: parsePlainInt(kv4[3]),
                beef: parsePlainInt(kv4[4]),
              };
            } else if (kv3) {
              curKuah = {
                bojot: 0,
                mozza: parsePlainInt(kv3[1]),
                ayam: parsePlainInt(kv3[2]),
                beef: parsePlainInt(kv3[3]),
              };
            } else {
              curKuah = {bojot: 0, mozza: curSales.kuah, ayam: 0, beef: 0};
            }
            curBd.kuah = sumKuahVariants(curKuah);
          } else if (matched.key === 'frozen' || matched.key === 'airMineral') {
            curBd[matched.key] = curSales[matched.key];
          } else {
            const bk = /\((\d+)B\/(\d+)K\)/i.exec(jualRaw);
            if (bk) {
              curBd[matched.key] = {besar: parsePlainInt(bk[1]), kecil: parsePlainInt(bk[2])};
            } else {
              curBd[matched.key] = {besar: 0, kecil: curSales[matched.key]};
            }
          }
        }
        continue;
      }

      const kvMatch = /^([^:]+):\s*(.*)$/.exec(line);
      if (!kvMatch) continue;
      const k = kvMatch[1].trim().toLowerCase();
      const v = kvMatch[2].trim();
      if (k === 'id') currentRec.id = v;
      else if (k === 'dibuat') currentRec.createdAt = v;
      else if (k === 'judul') currentRec.label = v;
      else if (k === 'tanggal so') currentRec.soDate = v;
      else if (k === 'outlet') currentRec.outletName = v;
      else if (k === 'petugas') currentRec.petugasSo = v;
      else if (k === 'total omset') curPay.grossSales = parsePlainInt(v);
      else if (k === 'discount bill') curPay.tiktokGoDiscount = parsePlainInt(v);
      else if (k === 'omset bersih') {
        const net = parsePlainInt(v);
        curPay.customTotalOmset = net;
        curPay.manualTotalOmset = true;
        currentRec.totalOmset = net;
      } else if (k === 'qr bca') curPay.qrBca = parsePlainInt(v);
      else if (k === 'qr bca dretail') curPay.qrBcaDretail = parsePlainInt(v);
      else if (k === 'tiktok go (net)') curPay.tiktokGo = parsePlainInt(v);
      else if (k === 'gofood') curPay.gofood = parsePlainInt(v);
      else if (k === 'gofood pos') curPay.posGofood = parsePlainInt(v);
      else if (k === 'cash out') curPay.cashOut = parsePlainInt(v);
      else if (k === 'cash in') curPay.cashIn = parsePlainInt(v);
      else if (k === 'cash') curPay.totalCash = parseSignedInt(v);
      else if (k === 'catatan selisih qr bca') curPay.qrBcaDiffNote = v;
      else if (k === 'catatan selisih tiktok go') curPay.tiktokGoDiffNote = v;
      else if (k === 'catatan cash out') curPay.cashOutNote = v;
      else if (k === 'teks struk') currentRec.ocrText = v.replace(/\\n/g, '\n');
    }
  }

  flushRecord();

  const activeSession: Partial<ActiveSessionBackupData> = {};
  if (parsedPricesCount > 0) activeSession.prices = prices;
  if (hasActiveFinancials) activeSession.paymentSummary = activePayment;
  if (activeReceiptDate) activeSession.receiptDate = activeReceiptDate;
  if (activeNote !== undefined) activeSession.sessionNote = activeNote;
  if (hasActiveStock) {
    activeSession.baseOldStock = activeBaseOld;
    activeSession.addedNewStock = activeAddedNew;
    activeSession.availableStock = activeAvail;
    if (hasAnyReturStock(activeRetur)) {
      activeSession.returStock = normalizeReturStock(activeRetur);
    }
    activeSession.salesBreakdown = activeBd;
    activeSession.kuahVariants = activeKuah;
    activeSession.mixSales = activeMix;
    activeSession.paperBag =
      activePb ?? {
        old: 0,
        used: calcPaperBagFromSales(activeBd, activeMix),
        available: 0,
      };
    if (activeKp) {
      activeSession.kuahPackaging = normalizeKuahPackagingStocks(activeKp);
    }
  }

  return {
    prices: parsedPricesCount > 0 ? prices : undefined,
    activeSession: Object.keys(activeSession).length > 0 ? activeSession : undefined,
    records,
    parsedPricesCount,
    parsedRecordsCount: records.length,
  };
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function readStreamToUint8(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalLen = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      totalLen += value.length;
    }
  }
  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

export async function gzipCompressBase64(text: string): Promise<string> {
  const inputBytes = new TextEncoder().encode(text);
  if (typeof CompressionStream !== 'undefined') {
    const cs = new CompressionStream('gzip');
    const writer = cs.writable.getWriter();
    await writer.write(inputBytes);
    await writer.close();
    const compressed = await readStreamToUint8(cs.readable);
    return uint8ToBase64(compressed);
  }
  return `RAW:${uint8ToBase64(inputBytes)}`;
}

export async function gzipDecompressBase64(encoded: string): Promise<string> {
  const trimmed = encoded.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('RAW:')) {
    const rawBytes = base64ToUint8(trimmed.slice(4));
    return new TextDecoder().decode(rawBytes);
  }
  const compressedBytes = base64ToUint8(trimmed);
  if (
    typeof DecompressionStream !== 'undefined' &&
    compressedBytes.length >= 2 &&
    compressedBytes[0] === 0x1f &&
    compressedBytes[1] === 0x8b
  ) {
    const ds = new DecompressionStream('gzip');
    const writer = ds.writable.getWriter();
    await writer.write(compressedBytes as unknown as BufferSource);
    await writer.close();
    const decompressed = await readStreamToUint8(ds.readable);
    return new TextDecoder().decode(decompressed);
  }
  return new TextDecoder().decode(compressedBytes);
}

function uint8ToBase64Url(bytes: Uint8Array): string {
  return uint8ToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function sanitizeBackupToken(raw: string): string {
  let s = raw
    .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '')
    .trim();

  // Strip optional [BACKUP_DATA]: / BACKUP_DATA= prefix if present at start
  s = s.replace(/^\[?\s*BACKUP_DATA\s*\]?\s*[:=]?\s*/i, '');

  // Strip surrounding markdown backticks, quotes, angle brackets, or trailing punctuation
  s = s.replace(/^[`"'*<>[\]()\s]+|[`"'*<>[\]().,;\s]+$/g, '');

  // Decode URL-encoded Base64 characters if copied from a URL
  if (/%[0-9A-Fa-f]{2}/.test(s)) {
    try {
      s = decodeURIComponent(s);
    } catch {
      // Keep original if percent sequence isn't valid URI encoding
    }
  }

  // Collapse any spaces, tabs, or newlines inside the payload
  return s.replace(/\s+/g, '');
}

function base64UrlToUint8(encoded: string): Uint8Array {
  const cleaned = sanitizeBackupToken(encoded);
  if (!cleaned) {
    throw new Error('Kode backup kosong.');
  }
  const invalidChars = cleaned.match(/[^A-Za-z0-9+/=_-]/g);
  if (invalidChars) {
    const sample = Array.from(new Set(invalidChars)).slice(0, 4).join(' ');
    throw new Error(`Kode backup mengandung karakter tidak valid (${sample}).`);
  }
  const unpadded = cleaned.replace(/=+$/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (unpadded.length < 4 || unpadded.length % 4 === 1) {
    throw new Error('Panjang kode backup tidak valid atau terpotong.');
  }
  const padLen = (4 - (unpadded.length % 4)) % 4;
  return base64ToUint8(unpadded + '='.repeat(padLen));
}


function lzwDecompressBytes(packedBytes: Uint8Array): Uint8Array {
  if (packedBytes.length < 2 || packedBytes[0] !== 0x01) {
    throw new Error('Invalid LZW header');
  }
  let bytePos = 1;
  let bitBuf = 0;
  let bitCount = 0;
  const readBits = (width: number): number => {
    while (bitCount < width) {
      if (bytePos >= packedBytes.length) return -1;
      bitBuf |= packedBytes[bytePos++] << bitCount;
      bitCount += 8;
    }
    const val = bitBuf & ((1 << width) - 1);
    bitBuf >>>= width;
    bitCount -= width;
    return val;
  };

  const dict: number[][] = new Array(4096);
  for (let i = 0; i < 256; i++) {
    dict[i] = [i];
  }
  let nextCode = 256;
  let bitWidth = 9;

  const firstCode = readBits(bitWidth);
  if (firstCode < 0 || firstCode >= 256) {
    throw new Error('Corrupt LZW stream');
  }
  let prevEntry = dict[firstCode];
  const out: number[] = [...prevEntry];

  while (true) {
    const code = readBits(bitWidth);
    if (code < 0) break;
    let entry: number[];
    if (code < nextCode) {
      entry = dict[code];
    } else if (code === nextCode) {
      entry = [...prevEntry, prevEntry[0]];
    } else {
      throw new Error('Invalid LZW code');
    }
    for (let i = 0; i < entry.length; i++) {
      out.push(entry[i]);
    }
    if (nextCode < 4096) {
      dict[nextCode++] = [...prevEntry, entry[0]];
      if (nextCode > (1 << bitWidth) && bitWidth < 12) {
        bitWidth++;
      }
    }
    prevEntry = entry;
  }

  return new Uint8Array(out);
}


type DecodedBackupPayload =
  | {kind: 'binary-v4'; bytes: Uint8Array}
  | {kind: 'json'; text: string};

async function decodeBackupPayloadAsync(encoded: string): Promise<DecodedBackupPayload> {
  const cleaned = sanitizeBackupToken(encoded);
  if (!cleaned) {
    throw new Error('Kode backup kosong.');
  }
  if (/^RAW:/i.test(cleaned)) {
    const rawBytes = base64UrlToUint8(cleaned.slice(4));
    if (rawBytes.length > 0 && rawBytes[0] === 0x04) {
      return {kind: 'binary-v4', bytes: rawBytes};
    }
    return {kind: 'json', text: new TextDecoder().decode(rawBytes)};
  }

  const bytes = base64UrlToUint8(cleaned);
  if (bytes.length === 0) {
    throw new Error('Kode backup tidak berisi data.');
  }

  // 1. Synchronous LZW v1 payload (0x01 magic byte)
  if (bytes[0] === 0x01) {
    try {
      const decompressed = lzwDecompressBytes(bytes);
      const text = new TextDecoder().decode(decompressed);
      JSON.parse(text);
      return {kind: 'json', text};
    } catch {
      // Fall through if another format happened to start with 0x01
    }
  }

  // 2. Uncompressed Base64 / Base64url JSON payloads (legacy format)
  if (bytes[0] === 0x7b || bytes[0] === 0x5b) {
    try {
      const plainText = new TextDecoder().decode(bytes);
      JSON.parse(plainText);
      return {kind: 'json', text: plainText};
    } catch {
      // Compressed streams can occasionally begin with '{' or '[' byte — fall through to decompress
    }
  }

  // 3. Pure-TypeScript RFC-1951 deflate-raw / zlib inflate (works 100% offline in all browsers)
  let inflateErrorMsg = '';
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (!isGzip) {
    try {
      const decompressed = inflateRawSyncBytes(bytes);
      if (decompressed.length > 0 && decompressed[0] === 0x04) {
        return {kind: 'binary-v4', bytes: decompressed};
      }
      const text = new TextDecoder().decode(decompressed);
      JSON.parse(text);
      return {kind: 'json', text};
    } catch (err) {
      inflateErrorMsg = err instanceof Error ? err.message : 'gagal dekompresi deflate';
    }
  }

  // 4. Browser DecompressionStream fallback (especially for gzip)
  if (typeof DecompressionStream !== 'undefined') {
    const algo = isGzip ? 'gzip' : 'deflate-raw';
    try {
      const ds = new DecompressionStream(algo);
      const writer = ds.writable.getWriter();
      await writer.write(bytes as unknown as BufferSource);
      await writer.close();
      const decompressed = await readStreamToUint8(ds.readable);
      if (decompressed.length > 0 && decompressed[0] === 0x04) {
        return {kind: 'binary-v4', bytes: decompressed};
      }
      const text = new TextDecoder().decode(decompressed);
      JSON.parse(text);
      return {kind: 'json', text};
    } catch (err) {
      if (!inflateErrorMsg) {
        inflateErrorMsg = err instanceof Error ? err.message : 'gagal dekompresi stream';
      }
    }
  }

  // 5. Uncompressed binary v4 fallback (only valid if hydrateCompactV4Binary parses cleanly)
  if (bytes[0] === 0x04) {
    return {kind: 'binary-v4', bytes};
  }

  throw new Error(
    inflateErrorMsg
      ? `Data terkompresi rusak atau terpotong (${inflateErrorMsg}).`
      : 'Format payload backup tidak dikenali atau terpotong.',
  );
}

const COMPACT_CORE_KEYS: ReadonlyArray<CimolCategoryKey> = [
  'bojot',
  'mozza',
  'ayam',
  'beef',
  'frozen',
  'airMineral',
];

const COMPACT_KP_KEYS: ReadonlyArray<KuahPackagingKey> = [
  'paperBowl',
  'bumbuKaldu',
  'bumbuKejuPedas',
  'chiliOil',
  'pilusCikur',
  'sendok',
];

const COMPACT_EXTRA_KP_KEYS: ReadonlyArray<KuahPackagingKey> = [
  'bumbuKaldu',
  'bumbuKejuPedas',
  'chiliOil',
  'pilusCikur',
  'sendok',
];

function trimTrailingZeros(arr: number[]): number[] {
  let end = arr.length;
  while (end > 0 && arr[end - 1] === 0) end--;
  return arr.slice(0, end);
}

function trimTrailingNulls<T>(arr: T[]): T[] {
  let end = arr.length;
  while (end > 0 && (arr[end - 1] === null || arr[end - 1] === undefined)) end--;
  return arr.slice(0, end);
}

function encodeCategoryArr(stock: CategoryStock): number[] | null {
  const arr6 = COMPACT_CORE_KEYS.map((k) => Math.max(0, Math.round(stock[k] ?? 0)));
  const kuahVal = Math.max(0, Math.round(stock.kuah ?? 0));
  if (kuahVal > 0) return [...arr6, kuahVal];
  return arr6.some((v) => v > 0) ? arr6 : null;
}

function decodeCategoryArr(raw: unknown): CategoryStock {
  const out: CategoryStock = {...EMPTY_STOCK};
  if (!Array.isArray(raw)) return out;
  COMPACT_CORE_KEYS.forEach((k, idx) => {
    const v = raw[idx];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.max(0, Math.round(v));
  });
  if (typeof raw[6] === 'number' && Number.isFinite(raw[6])) {
    out.kuah = Math.max(0, Math.round(raw[6]));
  }
  return out;
}

function encodeSparsePrices(
  prices: PortionPrices,
): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  for (const key of ['bojot', 'mozza', 'ayam', 'beef'] as const) {
    const cur = prices[key];
    const def = DEFAULT_PORTION_PRICES[key];
    if (cur.besar !== def.besar || cur.kecil !== def.kecil) {
      out[key] = [cur.besar, cur.kecil];
    }
  }
  for (const key of ['kuah', 'mixBojotMozza', 'mixAyamBeef', 'frozen', 'airMineral'] as const) {
    if (prices[key] !== DEFAULT_PORTION_PRICES[key]) {
      out[key] = prices[key];
    }
  }
  if (prices.bundlingNgejuBeef && prices.bundlingNgejuBeef > 0) {
    out.bnb = prices.bundlingNgejuBeef;
  }
  if (prices.mix && prices.mix > 0) {
    out.mix = prices.mix;
  }
  if (prices.customMenus && prices.customMenus.length > 0) {
    out.cm = prices.customMenus.map((m) => [m.name, m.price, m.id]);
  }
  if (prices.hiddenPriceKeys && prices.hiddenPriceKeys.length > 0) {
    out.hk = prices.hiddenPriceKeys;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function decodeSparsePrices(raw: unknown): PortionPrices {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return normalizePortionPrices(DEFAULT_PORTION_PRICES, DEFAULT_PORTION_PRICES);
  }
  const obj = raw as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const key of ['bojot', 'mozza', 'ayam', 'beef'] as const) {
    const val = obj[key];
    if (Array.isArray(val) && val.length >= 2) {
      patch[key] = {besar: Number(val[0]), kecil: Number(val[1])};
    } else if (val && typeof val === 'object') {
      patch[key] = val;
    }
  }
  for (const key of ['kuah', 'mixBojotMozza', 'mixAyamBeef', 'frozen', 'airMineral'] as const) {
    if (typeof obj[key] === 'number') patch[key] = obj[key];
  }
  if (Array.isArray(obj.cm)) {
    patch.customMenus = obj.cm
      .filter((entry): entry is unknown[] => Array.isArray(entry) && typeof entry[0] === 'string')
      .map(
        (entry, i): CustomMenuPrice => ({
          id:
            typeof entry[2] === 'string' && entry[2]
              ? entry[2]
              : `custom-${i}-${String(entry[0]).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
          name: String(entry[0]),
          price: Math.max(0, Math.round(Number(entry[1]) || 0)),
        }),
      );
  }
  if (Array.isArray(obj.hk)) {
    patch.hiddenPriceKeys = obj.hk;
  }
  const normalized = normalizePortionPrices(patch, DEFAULT_PORTION_PRICES);
  if (typeof obj.bnb === 'number' && obj.bnb > 0) {
    normalized.bundlingNgejuBeef = Math.round(obj.bnb);
  }
  if (typeof obj.mix === 'number' && obj.mix > 0) {
    normalized.mix = Math.round(obj.mix);
  }
  return normalized;
}

function serializeCompactBackupPayload(
  rec: CalculationRecord,
  fallbackPrices: PortionPrices = DEFAULT_PORTION_PRICES,
): unknown[] {
  const createdMs = Date.parse(rec.createdAt);
  const createdAtCompact =
    Number.isFinite(createdMs) && new Date(createdMs).toISOString() === rec.createdAt
      ? createdMs
      : rec.createdAt;
  const idCompact =
    typeof createdAtCompact === 'number' && rec.id.startsWith(`${createdAtCompact}-`)
      ? `~${rec.id.slice(String(createdAtCompact).length + 1)}`
      : rec.id;
  const defaultSoDate = toLocalIsoDate(rec.createdAt);
  const soDateCompact = rec.soDate && rec.soDate !== defaultSoDate ? rec.soDate : null;
  const labelCompact = rec.label && rec.label !== 'Hitungan Harian' ? rec.label : null;
  const outletCompact = rec.outletName?.trim() || null;
  const petugasCompact = rec.petugasSo?.trim() || null;

  const addedNew: CategoryStock = {
    bojot: Math.max(0, Math.round(rec.addedNewStock?.bojot ?? 0)),
    mozza: Math.max(0, Math.round(rec.addedNewStock?.mozza ?? 0)),
    ayam: Math.max(0, Math.round(rec.addedNewStock?.ayam ?? 0)),
    beef: Math.max(0, Math.round(rec.addedNewStock?.beef ?? 0)),
    kuah: Math.max(0, Math.round(rec.addedNewStock?.kuah ?? 0)),
    frozen: Math.max(0, Math.round(rec.addedNewStock?.frozen ?? 0)),
    airMineral: Math.max(0, Math.round(rec.addedNewStock?.airMineral ?? 0)),
  };
  const baseOld: CategoryStock = {
    bojot: Math.max(
      0,
      Math.round(rec.baseOldStock?.bojot ?? (rec.oldStock.bojot ?? 0) - addedNew.bojot),
    ),
    mozza: Math.max(
      0,
      Math.round(rec.baseOldStock?.mozza ?? (rec.oldStock.mozza ?? 0) - addedNew.mozza),
    ),
    ayam: Math.max(
      0,
      Math.round(rec.baseOldStock?.ayam ?? (rec.oldStock.ayam ?? 0) - addedNew.ayam),
    ),
    beef: Math.max(
      0,
      Math.round(rec.baseOldStock?.beef ?? (rec.oldStock.beef ?? 0) - addedNew.beef),
    ),
    kuah: Math.max(
      0,
      Math.round(rec.baseOldStock?.kuah ?? (rec.oldStock.kuah ?? 0) - addedNew.kuah),
    ),
    frozen: Math.max(
      0,
      Math.round(rec.baseOldStock?.frozen ?? (rec.oldStock.frozen ?? 0) - addedNew.frozen),
    ),
    airMineral: Math.max(
      0,
      Math.round(
        rec.baseOldStock?.airMineral ??
          (rec.oldStock.airMineral ?? 0) - addedNew.airMineral,
      ),
    ),
  };

  const bd: SalesByCategory = rec.salesBreakdown ?? {
    ...EMPTY_SALES_BREAKDOWN,
    bojot: {besar: 0, kecil: rec.sales.bojot ?? 0},
    mozza: {besar: 0, kecil: rec.sales.mozza ?? 0},
    ayam: {besar: 0, kecil: rec.sales.ayam ?? 0},
    beef: {besar: 0, kecil: rec.sales.beef ?? 0},
    kuah: rec.sales.kuah ?? 0,
    frozen: rec.sales.frozen ?? 0,
    airMineral: rec.sales.airMineral ?? 0,
  };
  const bdArr = trimTrailingZeros([
    bd.bojot?.besar ?? 0,
    bd.bojot?.kecil ?? 0,
    bd.mozza?.besar ?? 0,
    bd.mozza?.kecil ?? 0,
    bd.ayam?.besar ?? 0,
    bd.ayam?.kecil ?? 0,
    bd.beef?.besar ?? 0,
    bd.beef?.kecil ?? 0,
    bd.kuah ?? 0,
    bd.frozen ?? 0,
    bd.airMineral ?? 0,
    bd.bundlingNgejuBeef ?? 0,
    bd.bundlingOmset ?? 0,
  ]);
  const bdCompact = bdArr.length > 0 ? bdArr : null;

  const kv = normalizeKuahVariants(rec.kuahVariants);
  const kvArr = trimTrailingZeros([kv.bojot, kv.mozza, kv.ayam, kv.beef]);
  const kvCompact = kvArr.length > 0 ? kvArr : null;

  const mx = hasAnyMixSales(rec.mixSales) ? normalizeMixSales(rec.mixSales) : null;
  const mxArr = mx
    ? trimTrailingZeros([
        mx.bojotMozza,
        mx.bojotAyam,
        mx.bojotBeef,
        mx.mozzaAyam,
        mx.mozzaBeef,
        mx.ayamBeef,
      ])
    : [];
  const mxCompact = mxArr.length > 0 ? mxArr : null;

  const pb = rec.paperBag;
  const pbAdded = Math.max(0, Math.round(pb?.addedNew ?? 0));
  const pbBase = pb ? Math.max(0, Math.round(pb.baseOld ?? pb.old - pbAdded)) : 0;
  const pbArr = pb
    ? trimTrailingZeros([
        pbBase,
        pbAdded,
        Math.max(0, Math.round(pb.used ?? 0)),
        Math.max(0, Math.round(pb.available ?? 0)),
      ])
    : [];
  const pbCompact = pbArr.length > 0 ? pbArr : null;

  let kpCompact: unknown[] | null = null;
  if (rec.kuahPackaging) {
    const readKpTuple = (entry?: PaperBagStock): [number, number, number, number] => {
      if (!entry) return [0, 0, 0, 0];
      const added = Math.max(0, Math.round(entry.addedNew ?? 0));
      const base = Math.max(0, Math.round(entry.baseOld ?? entry.old - added));
      return [
        base,
        added,
        Math.max(0, Math.round(entry.used ?? 0)),
        Math.max(0, Math.round(entry.available ?? 0)),
      ];
    };
    const pbTuple = readKpTuple(rec.kuahPackaging.paperBowl);
    const pbTrimmed = trimTrailingZeros(pbTuple);
    let maskMatchingPb = 0;
    const extraSparse: number[][] = [];
    COMPACT_EXTRA_KP_KEYS.forEach((key, i) => {
      const tuple = readKpTuple(rec.kuahPackaging?.[key]);
      const isZero = tuple.every((v) => v === 0);
      if (isZero) return;
      if (
        pbTrimmed.length > 0 &&
        tuple[0] === pbTuple[0] &&
        tuple[1] === pbTuple[1] &&
        tuple[2] === pbTuple[2] &&
        tuple[3] === pbTuple[3]
      ) {
        maskMatchingPb |= 1 << i;
      } else {
        extraSparse.push([i + 1, ...trimTrailingZeros(tuple)]);
      }
    });
    if (pbTrimmed.length > 0 || maskMatchingPb > 0 || extraSparse.length > 0) {
      kpCompact = [pbTrimmed];
      if (maskMatchingPb > 0 || extraSparse.length > 0) {
        kpCompact.push(maskMatchingPb);
      }
      if (extraSparse.length > 0) {
        kpCompact.push(extraSparse);
      }
    }
  }

  const pPrices = normalizePortionPrices(rec.portionPrices ?? rec.prices, fallbackPrices);
  const priceCompact = encodeSparsePrices(pPrices);

  const calcOmset = calcTotalOmsetFromBreakdown(bd, kv, mx ?? undefined, pPrices);
  let payCompact: unknown[] | null = null;
  if (rec.paymentSummary) {
    const ps = rec.paymentSummary;
    const grossSales = Math.max(0, Math.round(ps.grossSales ?? 0));
    const qrBca = Math.max(0, Math.round(ps.qrBca ?? 0));
    const qrBcaDretail = Math.max(0, Math.round(ps.qrBcaDretail ?? 0));
    const tiktokGo = Math.max(0, Math.round(ps.tiktokGo ?? 0));
    const tiktokScanAmount = Math.max(0, Math.round(ps.tiktokScanAmount ?? 0));
    const tiktokGoDiscount = Math.max(0, Math.round(ps.tiktokGoDiscount ?? 0));
    const gofood = Math.max(0, Math.round(ps.gofood ?? 0));
    const posGofood = Math.max(0, Math.round(ps.posGofood ?? 0));
    const gofoodScanAmount = Math.max(0, Math.round(ps.gofoodScanAmount ?? 0));
    const cashOut = Math.max(0, Math.round(ps.cashOut ?? 0));
    const cashIn = Math.max(0, Math.round(ps.cashIn ?? 0));

    let manualTotalCash = Boolean(ps.manualTotalCash);
    let manualTotalOmset = Boolean(ps.manualTotalOmset);
    let customTotalOmset = Math.max(0, Math.round(ps.customTotalOmset ?? 0));

    const testMetrics = computePaymentMetrics(
      {
        ...ps,
        grossSales,
        qrBca,
        qrBcaDretail,
        tiktokGo,
        tiktokScanAmount,
        gofood,
        posGofood,
        gofoodScanAmount,
        tiktokGoDiscount,
        cashOut,
        cashIn,
        manualTotalCash,
        manualTotalOmset,
        customTotalOmset,
      },
      calcOmset,
    );
    if (rec.totalOmset !== undefined && Math.round(rec.totalOmset) !== testMetrics.netOmset) {
      manualTotalOmset = true;
      customTotalOmset = Math.max(0, Math.round(rec.totalOmset));
    }

    const finalMetrics = computePaymentMetrics(
      {
        ...ps,
        grossSales,
        qrBca,
        qrBcaDretail,
        tiktokGo,
        tiktokScanAmount,
        gofood,
        posGofood,
        gofoodScanAmount,
        tiktokGoDiscount,
        cashOut,
        cashIn,
        manualTotalCash,
        manualTotalOmset,
        customTotalOmset,
      },
      calcOmset,
    );

    const savedTotalCash = Math.round(ps.totalCash ?? finalMetrics.expectedCash);
    const totalCashCompact =
      manualTotalCash || savedTotalCash !== finalMetrics.expectedCash ? savedTotalCash : null;

    const flagsMask =
      (manualTotalCash ? 1 : 0) |
      (manualTotalOmset ? 2 : 0) |
      (ps.fromOcr ? 4 : 0) |
      (ps.fromTruncatedItems ? 8 : 0) |
      (ps.fromSoRoughEstimate ? 16 : 0);

    const rawPay: unknown[] = [
      grossSales,
      qrBca,
      qrBcaDretail,
      tiktokGo,
      tiktokScanAmount,
      tiktokGoDiscount,
      cashOut,
      cashIn,
      totalCashCompact,
      flagsMask,
      manualTotalOmset ? customTotalOmset : 0,
      gofood,
      posGofood,
      gofoodScanAmount,
    ];
    while (
      rawPay.length > 0 &&
      (rawPay[rawPay.length - 1] === 0 || rawPay[rawPay.length - 1] === null)
    ) {
      rawPay.pop();
    }
    if (rawPay.length > 0) payCompact = rawPay;
  } else if (rec.totalOmset !== undefined && Math.round(rec.totalOmset) !== calcOmset) {
    payCompact = [0, 0, 0, 0, 0, 0, 0, 0, null, 2, Math.max(0, Math.round(rec.totalOmset))];
  }

  const derivedSales = breakdownWithKuahToTotals(bd, kv, mx ?? undefined);
  const salesOverrides: Array<[number, number]> = [];
  (['bojot', 'mozza', 'ayam', 'beef', 'kuah', 'frozen', 'airMineral'] as const).forEach(
    (k, idx) => {
      const actual = Math.max(0, Math.round(rec.sales[k] ?? 0));
      if (actual !== derivedSales[k]) {
        salesOverrides.push([idx, actual]);
      }
    },
  );

  const availArr: number[] = COMPACT_CORE_KEYS.map((k) =>
    Math.max(0, Math.round(rec.availableStock[k] ?? 0)),
  );
  if ((rec.availableStock.kuah ?? 0) > 0) {
    availArr.push(Math.max(0, Math.round(rec.availableStock.kuah ?? 0)));
  }

  const oldStockSum: CategoryStock = {
    bojot: baseOld.bojot + addedNew.bojot,
    mozza: baseOld.mozza + addedNew.mozza,
    ayam: baseOld.ayam + addedNew.ayam,
    beef: baseOld.beef + addedNew.beef,
    kuah: baseOld.kuah + addedNew.kuah,
    frozen: baseOld.frozen + addedNew.frozen,
    airMineral: baseOld.airMineral + addedNew.airMineral,
  };

  let normalizedKpObj: KuahPackagingStocks | undefined;
  if (kpCompact) {
    normalizedKpObj = createEmptyKuahPackagingStocks();
    const pbTuple = (kpCompact[0] as number[]) ?? [];
    const pbEntry: PaperBagStock = {
      baseOld: pbTuple[0] ?? 0,
      addedNew: pbTuple[1] ?? 0,
      old: (pbTuple[0] ?? 0) + (pbTuple[1] ?? 0),
      used: pbTuple[2] ?? 0,
      available: pbTuple[3] ?? 0,
    };
    normalizedKpObj.paperBowl = pbEntry;
    const mask = typeof kpCompact[1] === 'number' ? kpCompact[1] : 0;
    COMPACT_EXTRA_KP_KEYS.forEach((k, i) => {
      if ((mask & (1 << i)) !== 0) {
        normalizedKpObj![k] = {...pbEntry};
      }
    });
    const extras = Array.isArray(kpCompact[2]) ? (kpCompact[2] as number[][]) : [];
    for (const ex of extras) {
      const key = COMPACT_KP_KEYS[ex[0]];
      if (key) {
        const b = ex[1] ?? 0;
        const a = ex[2] ?? 0;
        normalizedKpObj[key] = {
          baseOld: b,
          addedNew: a,
          old: b + a,
          used: ex[3] ?? 0,
          available: ex[4] ?? 0,
        };
      }
    }
  }

  const baselineRows = ensurePermanent12SoRows(
    undefined,
    {
      oldStock: oldStockSum,
      baseOldStock: baseOld,
      addedNewStock: addedNew,
      sales: rec.sales,
      availableStock: rec.availableStock,
      paperBag: pbCompact
        ? {
            baseOld: pbBase,
            addedNew: pbAdded,
            old: pbBase + pbAdded,
            used: Math.max(0, Math.round(pb?.used ?? 0)),
            available: Math.max(0, Math.round(pb?.available ?? 0)),
          }
        : undefined,
      kuahPackaging: normalizedKpObj,
    },
    {emptyNumbers: false},
  );

  const soOverrides: Array<
    [number, number | null, number | null, number | null, number | null]
  > = [];
  const customRows: Array<
    [string, number | null, number | null, number | null, number | null]
  > = [];

  if (Array.isArray(rec.soRows) && rec.soRows.length > 0) {
    const byId = new Map<string, StockOpnameRow>();
    const byLowerName = new Map<string, StockOpnameRow>();
    const defaultIds = new Set(baselineRows.map((d) => d.id));
    const defaultNames = new Set(baselineRows.map((d) => d.name.trim().toLowerCase()));

    for (const r of rec.soRows) {
      byId.set(r.id, r);
      byLowerName.set(r.name.trim().toLowerCase(), r);
    }

    baselineRows.forEach((def, idx) => {
      const actual = byId.get(def.id) ?? byLowerName.get(def.name.trim().toLowerCase());
      if (!actual) return;
      if (
        actual.stockSisaKemarin !== def.stockSisaKemarin ||
        actual.stockDcHariIni !== def.stockDcHariIni ||
        actual.penjualan !== def.penjualan ||
        actual.stockFisik !== def.stockFisik
      ) {
        soOverrides.push([
          idx,
          actual.stockSisaKemarin,
          actual.stockDcHariIni,
          actual.penjualan,
          actual.stockFisik,
        ]);
      }
    });

    for (const r of rec.soRows) {
      const lower = r.name.trim().toLowerCase();
      if (r.id === 'extra-paperBowl') continue;
      if (!defaultIds.has(r.id) && !defaultNames.has(lower)) {
        customRows.push([
          r.name,
          r.stockSisaKemarin,
          r.stockDcHariIni,
          r.penjualan,
          r.stockFisik,
        ]);
      }
    }
  }

  const soSpec: unknown[] = [availArr];
  if (soOverrides.length > 0 || customRows.length > 0) {
    soSpec.push(soOverrides.length > 0 ? soOverrides : null);
  }
  if (customRows.length > 0) {
    soSpec.push(customRows);
  }

  return trimTrailingNulls<unknown>([
    2,
    idCompact,
    createdAtCompact,
    labelCompact,
    soDateCompact,
    outletCompact,
    petugasCompact,
    encodeCategoryArr(baseOld),
    encodeCategoryArr(addedNew),
    bdCompact,
    kvCompact,
    mxCompact,
    pbCompact,
    kpCompact,
    payCompact,
    soSpec,
    priceCompact,
    salesOverrides.length > 0 ? salesOverrides : null,
  ]);
}

function hydrateCompactBackupPayload(tuple: unknown[]): CalculationRecord {
  const createdAt =
    typeof tuple[2] === 'number' && Number.isFinite(tuple[2])
      ? new Date(tuple[2]).toISOString()
      : typeof tuple[2] === 'string' && tuple[2]
        ? tuple[2]
        : new Date().toISOString();
  const rawId = typeof tuple[1] === 'string' ? tuple[1] : '';
  const id =
    rawId.startsWith('~') && typeof tuple[2] === 'number' && Number.isFinite(tuple[2])
      ? `${tuple[2]}-${rawId.slice(1)}`
      : rawId || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const label = typeof tuple[3] === 'string' && tuple[3] ? tuple[3] : 'Hitungan Harian';
  const soDate =
    typeof tuple[4] === 'string' && tuple[4] ? tuple[4] : toLocalIsoDate(createdAt);
  const outletName = typeof tuple[5] === 'string' ? tuple[5] : '';
  const petugasSo = typeof tuple[6] === 'string' ? tuple[6] : '';

  const baseOldStock = decodeCategoryArr(tuple[7]);
  const addedNewStock = decodeCategoryArr(tuple[8]);
  const oldStock: CategoryStock = {
    bojot: baseOldStock.bojot + addedNewStock.bojot,
    mozza: baseOldStock.mozza + addedNewStock.mozza,
    ayam: baseOldStock.ayam + addedNewStock.ayam,
    beef: baseOldStock.beef + addedNewStock.beef,
    kuah: baseOldStock.kuah + addedNewStock.kuah,
    frozen: baseOldStock.frozen + addedNewStock.frozen,
    airMineral: baseOldStock.airMineral + addedNewStock.airMineral,
  };

  const bdArr = Array.isArray(tuple[9]) ? (tuple[9] as number[]) : [];
  const salesBreakdown: SalesByCategory = {
    bojot: {besar: bdArr[0] ?? 0, kecil: bdArr[1] ?? 0},
    mozza: {besar: bdArr[2] ?? 0, kecil: bdArr[3] ?? 0},
    ayam: {besar: bdArr[4] ?? 0, kecil: bdArr[5] ?? 0},
    beef: {besar: bdArr[6] ?? 0, kecil: bdArr[7] ?? 0},
    kuah: bdArr[8] ?? 0,
    frozen: bdArr[9] ?? 0,
    airMineral: bdArr[10] ?? 0,
    bundlingNgejuBeef: bdArr[11] ?? 0,
    bundlingOmset: bdArr[12] ?? 0,
  };

  const kvArr = Array.isArray(tuple[10]) ? (tuple[10] as number[]) : [];
  const kuahVariants: KuahVariantsCount = {
    bojot: kvArr[0] ?? 0,
    mozza: kvArr[1] ?? 0,
    ayam: kvArr[2] ?? 0,
    beef: kvArr[3] ?? 0,
  };

  const mxArr = Array.isArray(tuple[11]) ? (tuple[11] as number[]) : [];
  const mixRaw: MixSalesCount = {
    bojotMozza: mxArr[0] ?? 0,
    bojotAyam: mxArr[1] ?? 0,
    bojotBeef: mxArr[2] ?? 0,
    mozzaAyam: mxArr[3] ?? 0,
    mozzaBeef: mxArr[4] ?? 0,
    ayamBeef: mxArr[5] ?? 0,
    items: [],
  };
  const mixSales = hasAnyMixSales(mixRaw) ? mixRaw : undefined;

  const sales = breakdownWithKuahToTotals(salesBreakdown, kuahVariants, mixSales);
  const allCats: CimolCategoryKey[] = [
    'bojot',
    'mozza',
    'ayam',
    'beef',
    'kuah',
    'frozen',
    'airMineral',
  ];
  if (Array.isArray(tuple[17])) {
    for (const pair of tuple[17] as unknown[]) {
      if (Array.isArray(pair) && typeof pair[0] === 'number' && typeof pair[1] === 'number') {
        const key = allCats[pair[0]];
        if (key) sales[key] = Math.max(0, Math.round(pair[1]));
      }
    }
  }

  let paperBag: PaperBagStock | undefined;
  if (Array.isArray(tuple[12])) {
    const pbArr = tuple[12] as number[];
    const pbBase = Math.max(0, Math.round(pbArr[0] ?? 0));
    const pbAdded = Math.max(0, Math.round(pbArr[1] ?? 0));
    paperBag = {
      baseOld: pbBase,
      addedNew: pbAdded,
      old: pbBase + pbAdded,
      used: Math.max(0, Math.round(pbArr[2] ?? 0)),
      available: Math.max(0, Math.round(pbArr[3] ?? 0)),
    };
  }

  let kuahPackaging: KuahPackagingStocks | undefined;
  if (Array.isArray(tuple[13])) {
    const kpSpec = tuple[13] as unknown[];
    kuahPackaging = createEmptyKuahPackagingStocks();
    const pbTuple = Array.isArray(kpSpec[0]) ? (kpSpec[0] as number[]) : [];
    const pbBase = Math.max(0, Math.round(pbTuple[0] ?? 0));
    const pbAdded = Math.max(0, Math.round(pbTuple[1] ?? 0));
    const pbEntry: PaperBagStock = {
      baseOld: pbBase,
      addedNew: pbAdded,
      old: pbBase + pbAdded,
      used: Math.max(0, Math.round(pbTuple[2] ?? 0)),
      available: Math.max(0, Math.round(pbTuple[3] ?? 0)),
    };
    kuahPackaging.paperBowl = pbEntry;
    const mask = typeof kpSpec[1] === 'number' ? kpSpec[1] : 0;
    COMPACT_EXTRA_KP_KEYS.forEach((k, i) => {
      if ((mask & (1 << i)) !== 0) {
        kuahPackaging![k] = {...pbEntry};
      }
    });
    if (Array.isArray(kpSpec[2])) {
      for (const ex of kpSpec[2] as unknown[]) {
        if (!Array.isArray(ex) || typeof ex[0] !== 'number') continue;
        const key = COMPACT_KP_KEYS[ex[0]];
        if (!key) continue;
        const b = Math.max(0, Math.round(Number(ex[1]) || 0));
        const a = Math.max(0, Math.round(Number(ex[2]) || 0));
        kuahPackaging[key] = {
          baseOld: b,
          addedNew: a,
          old: b + a,
          used: Math.max(0, Math.round(Number(ex[3]) || 0)),
          available: Math.max(0, Math.round(Number(ex[4]) || 0)),
        };
      }
    }
  }

  const portionPrices = decodeSparsePrices(tuple[16]);
  const prices = portionPricesToLegacyStock(portionPrices);
  const calcOmset = calcTotalOmsetFromBreakdown(
    salesBreakdown,
    kuahVariants,
    mixSales,
    portionPrices,
  );

  let paymentSummary: SalesPaymentSummary | undefined;
  let totalOmset: number | undefined;
  if (Array.isArray(tuple[14])) {
    const payArr = tuple[14] as unknown[];
    const flags = typeof payArr[9] === 'number' ? payArr[9] : 0;
    const manualTotalCash = (flags & 1) !== 0;
    const manualTotalOmset = (flags & 2) !== 0;
    const fromOcr = (flags & 4) !== 0;
    const fromTruncatedItems = (flags & 8) !== 0;
    const fromSoRoughEstimate = (flags & 16) !== 0;
    const totalCashVal = typeof payArr[8] === 'number' ? Math.round(payArr[8]) : undefined;
    const customTotalOmset =
      typeof payArr[10] === 'number' ? Math.max(0, Math.round(payArr[10])) : 0;

    paymentSummary = {
      ...EMPTY_PAYMENT_SUMMARY,
      grossSales: typeof payArr[0] === 'number' ? payArr[0] : 0,
      qrBca: typeof payArr[1] === 'number' ? payArr[1] : 0,
      qrBcaDretail: typeof payArr[2] === 'number' ? payArr[2] : 0,
      tiktokGo: typeof payArr[3] === 'number' ? payArr[3] : 0,
      tiktokScanAmount: typeof payArr[4] === 'number' ? payArr[4] : 0,
      tiktokGoDiscount: typeof payArr[5] === 'number' ? payArr[5] : 0,
      gofood: typeof payArr[11] === 'number' ? payArr[11] : 0,
      posGofood: typeof payArr[12] === 'number' ? payArr[12] : 0,
      gofoodScanAmount: typeof payArr[13] === 'number' ? payArr[13] : 0,
      cashOut: typeof payArr[6] === 'number' ? payArr[6] : 0,
      cashIn: typeof payArr[7] === 'number' ? payArr[7] : 0,
      manualTotalCash,
      manualTotalOmset,
      customTotalOmset,
      fromOcr,
      fromTruncatedItems,
      fromSoRoughEstimate,
      totalCash: totalCashVal ?? 0,
    };
    const metrics = computePaymentMetrics(paymentSummary, calcOmset);
    if (totalCashVal === undefined) {
      paymentSummary.totalCash = metrics.expectedCash;
    }
    totalOmset = metrics.netOmset;
  } else if (calcOmset > 0) {
    totalOmset = calcOmset;
  }

  const soSpec = Array.isArray(tuple[15]) ? (tuple[15] as unknown[]) : [];
  const availArr = Array.isArray(soSpec[0]) ? (soSpec[0] as unknown[]) : [];
  const availableStock: CategoryStock = {...EMPTY_STOCK};
  COMPACT_CORE_KEYS.forEach((k, idx) => {
    const v = availArr[idx];
    availableStock[k] =
      typeof v === 'number' && Number.isFinite(v)
        ? Math.max(0, Math.round(v))
        : Math.max(0, oldStock[k] - sales[k]);
  });
  if (typeof availArr[6] === 'number' && Number.isFinite(availArr[6])) {
    availableStock.kuah = Math.max(0, Math.round(availArr[6]));
  }

  const soRows = ensurePermanent12SoRows(
    undefined,
    {
      oldStock,
      baseOldStock,
      addedNewStock,
      sales,
      availableStock,
      paperBag,
      kuahPackaging,
    },
    {emptyNumbers: false},
  );

  if (Array.isArray(soSpec[1])) {
    for (const ov of soSpec[1] as unknown[]) {
      if (!Array.isArray(ov) || typeof ov[0] !== 'number') continue;
      const row = soRows[ov[0]];
      if (!row) continue;
      row.stockSisaKemarin = typeof ov[1] === 'number' ? ov[1] : null;
      row.stockDcHariIni = typeof ov[2] === 'number' ? ov[2] : null;
      row.penjualan = typeof ov[3] === 'number' ? ov[3] : null;
      row.stockFisik = typeof ov[4] === 'number' ? ov[4] : null;
    }
  }

  if (Array.isArray(soSpec[2])) {
    (soSpec[2] as unknown[]).forEach((cr, idx) => {
      if (!Array.isArray(cr) || typeof cr[0] !== 'string') return;
      soRows.push({
        id: `custom-${Date.now()}-${idx}`,
        name: cr[0],
        stockSisaKemarin: typeof cr[1] === 'number' ? cr[1] : null,
        stockDcHariIni: typeof cr[2] === 'number' ? cr[2] : null,
        penjualan: typeof cr[3] === 'number' ? cr[3] : null,
        stockFisik: typeof cr[4] === 'number' ? cr[4] : null,
      });
    });
  }

  return {
    id,
    createdAt,
    label,
    outletName,
    soDate,
    petugasSo,
    soRows,
    oldStock,
    baseOldStock,
    addedNewStock,
    sales,
    salesBreakdown,
    kuahVariants,
    mixSales,
    availableStock,
    paperBag,
    kuahPackaging,
    prices,
    portionPrices,
    paymentSummary,
    totalOmset,
    ocrText: '',
  };
}

class BinaryWriter {
  private buf: number[] = [];
  private enc = new TextEncoder();

  uByte(v: number) {
    this.buf.push(v & 0xff);
  }

  uVarint(n: number) {
    let val = Math.max(0, Math.floor(n));
    while (val >= 128) {
      this.buf.push((val % 128) | 0x80);
      val = Math.floor(val / 128);
    }
    this.buf.push(val & 0x7f);
  }

  sVarint(n: number) {
    const r = Math.round(n);
    const zz = r >= 0 ? r * 2 : (-r) * 2 - 1;
    this.uVarint(zz);
  }

  str(s: string) {
    const b = this.enc.encode(s);
    this.uVarint(b.length);
    for (let i = 0; i < b.length; i++) {
      this.buf.push(b[i]);
    }
  }

  rawBytes(bytes: Uint8Array) {
    this.uVarint(bytes.length);
    for (let i = 0; i < bytes.length; i++) {
      this.buf.push(bytes[i]);
    }
  }

  toUint8Array(): Uint8Array {
    return new Uint8Array(this.buf);
  }
}

class BinaryReader {
  private pos = 0;
  private dec = new TextDecoder();
  constructor(private bytes: Uint8Array) {}

  remaining(): number {
    return Math.max(0, this.bytes.length - this.pos);
  }

  uByte(): number {
    if (this.pos >= this.bytes.length) {
      throw new Error('Unexpected end of backup stream');
    }
    return this.bytes[this.pos++];
  }

  uVarint(): number {
    let result = 0;
    let mul = 1;
    for (let i = 0; i < 9; i++) {
      const b = this.uByte();
      result += (b & 0x7f) * mul;
      if ((b & 0x80) === 0) return result;
      mul *= 128;
    }
    throw new Error('Varint overflow in backup stream');
  }

  sVarint(): number {
    const zz = this.uVarint();
    return zz % 2 === 0 ? zz / 2 : -((zz + 1) / 2);
  }

  str(): string {
    const len = this.uVarint();
    if (len > this.remaining()) {
      throw new Error('String length exceeds backup stream');
    }
    const slice = this.bytes.subarray(this.pos, this.pos + len);
    this.pos += len;
    return this.dec.decode(slice);
  }

  rawBytes(): Uint8Array {
    const len = this.uVarint();
    if (len > this.remaining()) {
      throw new Error('Byte slice length exceeds backup stream');
    }
    const slice = this.bytes.subarray(this.pos, this.pos + len);
    this.pos += len;
    return slice;
  }
}

const OCR_DICTIONARY_PHRASES: readonly string[] = [
  'CIMOL BOJOT AA ALUN ALUN BEKASI',
  'CIMOL BOJOT AA PONDOK TIMUR INDAH',
  'CIMOL BOJOT AA LASKAR RAYA',
  'CIMOL BOJOT AA DANAU GALAXI',
  'CIMOL BOJOT AA',
  'Jl. Pramuka No. 1 Bekasi',
  'Jl. Pramuka No. 1',
  'Alun-alun Bekasi',
  'Alun Alun Bekasi',
  'ALUN ALUN BEKASI',
  'ALUN ALUN',
  'Pondok Timur Indah',
  'PONDOK TIMUR INDAH',
  'Laskar Raya',
  'LASKAR RAYA',
  'Danau Galaxi',
  'DANAU GALAXI',
  '----Shift Report Settlement----',
  '---Shift Report Settlement---',
  'Shift Report Settlement',
  'SHIFT REPORT SETTLEMENT',
  '---------MODIFIER---------',
  '--- MODIFIER SUMMARY ---',
  '--- MODIFIER ---',
  'MODIFIER SUMMARY',
  '--------SUMMARY SALES--------',
  '--- RINGKASAN PENJUALAN ---',
  'SUMMARY SALES',
  'RINGKASAN PENJUALAN',
  '----METHOD OF PAYMENT----',
  'METODE PEMBAYARAN',
  'METHOD OF PAYMENT',
  '----Cash In Cash Out----',
  'CASH IN CASH OUT',
  '----JENIS PEMESANAN----',
  'JENIS PEMESANAN',
  '---------VOID---------',
  '=== LAPORAN HARIAN HITUNG CIMOL ===',
  '[STOCK OPNAME 8 ITEM]',
  'Total Settlement Cash',
  'Total Cash In Out',
  'Total Qty Item Penjualan',
  'Total Item Penjualan',
  'Sales Receipt',
  'Total Customer',
  'First Login',
  'Last Logout',
  'Customer Count',
  'ReportNo',
  'Cashier',
  'Bumbu Porsi Besar',
  'Bumbu Porsi Kecil',
  'Level Pedas Porsi Besar',
  'Level Pedas Porsi Kecil',
  'Toping Untuk Porsi Besar',
  'Topping Untuk Porsi Kecil',
  'Bawang Putih Goreng Kering',
  'Bawang Putih Goreng',
  'Tidak Pakai Bumbu',
  'Tidak Pakai',
  'Extra Pedas Lv 3',
  'Extra Pedas Lv 2',
  'Extra Pedas Lv 1',
  'Extra Pedas',
  'Asin Gurih Pedas',
  'Asin Gurih',
  'Asin Pedas',
  'Ayam Bawang Spesial',
  'Ayam Bawang',
  'Jagung Bakar Manis',
  'Jagung Bakar',
  'Barbeque Gurih',
  'Barbeque',
  'Balado Pedas Manis',
  'Balado Pedas',
  'Balado',
  'Daun Jeruk',
  'Keju Mozzarella Leleh',
  'Keju Mozzarella',
  'Mozzarella',
  'Pedas Lv 3',
  'Pedas Lv 2',
  'Pedas Lv 1',
  'Pedas Lv 0',
  '-Lv 3',
  '-Lv 2',
  '-Lv 1',
  '-Lv 0',
  'Level Pedas',
  'Level 3',
  'Level 2',
  'Level 1',
  'Level 0',
  'Lv 3',
  'Lv 2',
  'Lv 1',
  'Lv 0',
  'Category: Cimol Bojot',
  'Category: Cimol Mozza',
  'Category: Cimol Ayam',
  'Category: Cimol Beef',
  'Category: Cimol Frozen',
  'Category: Air Mineral',
  'Category: Cimol Kuah',
  'Category: Cimol Mix',
  'Category:Cimol Bojot',
  'Category:Cimol Mozza',
  'Category:Cimol Ayam',
  'Category:Cimol Beef',
  'Category:Cimol Frozen',
  'Category:Air Mineral',
  'Category:Cimol Kuah',
  'Category:Cimol Mix',
  'Category: Cimol',
  'Category:Cimol',
  'Category: ',
  'Category:',
  'AIR MINERAL PRIM-A 600ML',
  'AIR MINERAL 600 ML',
  'AIR MINERAL 600ML',
  'PAPER BOWL KUAH SPESIAL',
  'PAPER BOWL (KUAH)',
  'PAPER BOWL',
  'PAPER BAG KANTONG',
  'PAPER BAG',
  'CIMOL FROZEN PACK',
  'CIMOL FROZEN',
  'CIMOL MOZZA PORSI BESAR',
  'CIMOL MOZZA PORSI KECIL',
  'CIMOL BOJOT PORSI BESAR',
  'CIMOL BOJOT PORSI KECIL',
  'CIMOL AYAM PORSI BESAR',
  'CIMOL AYAM PORSI KECIL',
  'CIMOL BEEF PORSI BESAR',
  'CIMOL BEEF PORSI KECIL',
  'CIMOL MOZZA',
  'CIMOL BOJOT',
  'CIMOL AYAM',
  'CIMOL BEEF',
  'CIMOL KUAH',
  'AIR MINERAL',
  'MIX BOJOT MOZZA',
  'MIX MOZZA AYAM',
  'MIX AYAM BEEF',
  'MIX BOJOT AYAM',
  'MIX BOJOT BEEF',
  'MIX MOZZA BEEF',
  'PORSI BESAR',
  'PORSI KECIL',
  'Porsi Besar',
  'Porsi Kecil',
  'porsi besar',
  'porsi kecil',
  'QRIS BCA D-RETAIL',
  'QR BCA D-RETAIL',
  'TIKTOK SHOP GOFOOD',
  'GOFOOD ONLINE DELIVERY',
  'Total Omset Bersih',
  'Total Kas Akhir',
  'Gaji Karyawan Shift Pagi',
  'Gaji Karyawan',
  'Shift Pagi',
  'Shift Siang',
  'Shift Malam',
  'Karyawan',
  'CASH TUNAI',
  'GROSS SALES',
  'Discount Bill',
  'Total Omset',
  'Omset Bersih',
  'QR BCA',
  'QRIS BCA',
  'TIKTOK GO',
  'TIKTOK',
  'GOFOOD',
  'GRABFOOD',
  'SHOPEEFOOD',
  'CASH',
  'OMSET',
  'Cash Out',
  'Cash In',
  'Selisih Uang',
  'Jumlah Uang',
  'Selisih Kas',
  'Void Bill',
  'Void Item',
  'TAKE AWAY',
  'DINE IN',
  'Take Away',
  'Dine In',
  'Subtotal',
  'Kembalian',
  'Kembali',
  'Non Tunai',
  'Tanggal',
  'Waktu',
  'Kasir',
  'Bayar',
  'Tunai',
  'Pajak',
  'Harga',
  'Jumlah',
  'Struk',
  'Bumbu',
  'Pedas',
  'Asin',
  'Gurih',
  'Manis',
  'Kering',
  'Spesial',
  'Kantong',
  'Pack',
  'Putih',
  'Goreng',
  'Tidak',
  'Pakai',
  '000 = ',
  ',000 = ',
  '.000 = ',
  ',000',
  '.000',
  '000\n',
  ' x 15.',
  ' x 10.',
  ' x 20.',
  ' x 12.',
  ' x 18.',
  ' x 25.',
  ' x 5.',
  ' x 2.',
  ' x 0',
  ' x 15,',
  ' x 10,',
  ' x 20,',
  ' x 12,',
  ' x 18,',
  ' x 25,',
  ' x 5,',
  ' x 2,',
  ' x ',
  ' = ',
  ' : ',
  '0 = 0',
  '\n-Bumbu ',
  '\n-Level ',
  '\n-Toping ',
  '\n-Topping ',
  '\n-Extra ',
  '\n-Ayam ',
  '\n-Balado',
  '\n-Barbeque',
  '\n-Jagung ',
  '\n-Daun ',
  '\n-Asin ',
  '\nCIMOL ',
  '\nCategory: ',
  '\nCategory:',
  '\nAIR ',
  '\nPAPER ',
  '\n1 x ',
  '\n2 x ',
  '\n3 x ',
  '\n4 x ',
  '\n5 x ',
  '\n6 x ',
  '\n7 x ',
  '\n8 x ',
  '\n9 x ',
  '\n10 x ',
  '\n12 x ',
  '\n15 x ',
  '\n20 x ',
  '\n25 x ',
  '---------',
  '--------',
  "-------",
  '------',
  '-----',
  '----',
  '---',
  '--',
];

const SORTED_OCR_PHRASES: string[] = Array.from(new Set(OCR_DICTIONARY_PHRASES)).sort(
  (a, b) => b.length - a.length,
);

function getOcrPhraseMarker(idx: number): string {
  if (idx < 90) {
    return '\x1F' + String.fromCharCode(35 + idx);
  }
  return '\x1E' + String.fromCharCode(35 + (idx - 90));
}

export function compressOcrBinary(text: string): Uint8Array {
  if (!text) return new Uint8Array(0);
  let res = text;
  for (let i = 0; i < SORTED_OCR_PHRASES.length; i++) {
    res = res.replaceAll(SORTED_OCR_PHRASES[i], String.fromCharCode(0xE000 + i));
  }
  const bytes: number[] = [];
  const enc = new TextEncoder();
  for (let i = 0; i < res.length; i++) {
    const code = res.charCodeAt(i);
    if (code >= 0xE000 && code < 0xE000 + SORTED_OCR_PHRASES.length) {
      const token = code - 0xE000;
      if (token < 127) {
        bytes.push(128 + token);
      } else {
        bytes.push(0x80, token - 127);
      }
    } else if (code < 128) {
      if (code === 0x80) {
        bytes.push(0x80, 0xFF);
      } else {
        bytes.push(code);
      }
    } else {
      const b = enc.encode(res[i]);
      for (let j = 0; j < b.length; j++) {
        bytes.push(b[j]);
      }
    }
  }
  return new Uint8Array(bytes);
}

export function decompressOcrBinary(bytes: Uint8Array): string {
  if (!bytes || bytes.length === 0) return '';
  let pua = '';
  let pos = 0;
  const n = bytes.length;
  while (pos < n) {
    const b = bytes[pos++];
    if (b > 128) {
      pua += String.fromCharCode(0xE000 + (b - 128));
    } else if (b === 0x80) {
      if (pos < n) {
        const b2 = bytes[pos++];
        if (b2 === 0xFF) {
          pua += String.fromCharCode(0x80);
        } else {
          pua += String.fromCharCode(0xE000 + (127 + b2));
        }
      } else {
        pua += String.fromCharCode(0x80);
      }
    } else if (b < 128) {
      pua += String.fromCharCode(b);
    } else {
      let charBytes = [b];
      let needed = 0;
      if ((b & 0xE0) === 0xC0) needed = 1;
      else if ((b & 0xF0) === 0xE0) needed = 2;
      else if ((b & 0xF8) === 0xF0) needed = 3;
      while (needed > 0 && pos < n) {
        charBytes.push(bytes[pos++]);
        needed--;
      }
      pua += new TextDecoder().decode(new Uint8Array(charBytes));
    }
  }
  let out = pua;
  for (let i = 0; i < SORTED_OCR_PHRASES.length; i++) {
    out = out.replaceAll(String.fromCharCode(0xE000 + i), SORTED_OCR_PHRASES[i]);
  }
  return out;
}

export function compressOcrString(text: string): string {
  if (!text) return '';
  let res = text;
  for (let i = 0; i < SORTED_OCR_PHRASES.length; i++) {
    res = res.replaceAll(SORTED_OCR_PHRASES[i], String.fromCharCode(0xE000 + i));
  }
  return res;
}

export function decompressOcrString(text: string): string {
  if (!text) return '';
  let res = text;
  if (/[\uE000-\uF8FF]/.test(res)) {
    for (let i = 0; i < SORTED_OCR_PHRASES.length; i++) {
      res = res.replaceAll(String.fromCharCode(0xE000 + i), SORTED_OCR_PHRASES[i]);
    }
    return res;
  }
  for (let i = 0; i < SORTED_OCR_PHRASES.length; i++) {
    res = res.replaceAll(getOcrPhraseMarker(i), SORTED_OCR_PHRASES[i]);
  }
  res = res.replace(/\x1E\x1E/g, '\x1E').replace(/\x1F\x1F/g, '\x1F');
  return res;
}

function serializeCompactV4BinaryBase64Url(
  rec: CalculationRecord,
  fallbackPrices: PortionPrices = DEFAULT_PORTION_PRICES,
): string {
  const tuple = serializeCompactBackupPayload(rec, fallbackPrices);
  // tuple indices from serializeCompactBackupPayload:
  // [0]=2, [1]=idCompact, [2]=createdAtCompact, [3]=labelCompact, [4]=soDateCompact,
  // [5]=outletCompact, [6]=petugasCompact, [7]=baseOldArr, [8]=addedNewArr,
  // [9]=bdCompact, [10]=kvCompact, [11]=mxCompact, [12]=pbCompact, [13]=kpCompact,
  // [14]=payCompact, [15]=soSpec ([availArr, soOverrides?, customRows?]), [16]=priceCompact, [17]=salesOverrides
  const idCompact = String(tuple[1] ?? '');
  const createdRaw = tuple[2];
  const isCustomCreated = typeof createdRaw !== 'number' || !Number.isFinite(createdRaw);
  const isCustomId = !idCompact.startsWith('~');

  const labelCompact = typeof tuple[3] === 'string' ? tuple[3] : null;
  const soDateCompact = typeof tuple[4] === 'string' ? tuple[4] : null;
  const outletCompact = typeof tuple[5] === 'string' ? tuple[5] : null;
  const petugasCompact = typeof tuple[6] === 'string' ? tuple[6] : null;

  const baseOldArr = Array.isArray(tuple[7]) ? trimTrailingZeros(tuple[7] as number[]) : [];
  const addedNewArr = Array.isArray(tuple[8]) ? trimTrailingZeros(tuple[8] as number[]) : [];
  const bdArr = Array.isArray(tuple[9]) ? trimTrailingZeros(tuple[9] as number[]) : [];
  const kvArr = Array.isArray(tuple[10]) ? trimTrailingZeros(tuple[10] as number[]) : [];
  const mxArr = Array.isArray(tuple[11]) ? trimTrailingZeros(tuple[11] as number[]) : [];
  const pbArr = Array.isArray(tuple[12]) ? (tuple[12] as number[]) : null;
  const kpCompact = Array.isArray(tuple[13]) ? (tuple[13] as unknown[]) : null;
  const payCompact = Array.isArray(tuple[14]) ? (tuple[14] as unknown[]) : null;
  const soSpec = Array.isArray(tuple[15]) ? (tuple[15] as unknown[]) : [];
  const availArr = Array.isArray(soSpec[0]) ? (soSpec[0] as number[]) : [];
  const soOverrides = Array.isArray(soSpec[1]) ? soSpec[1] : null;
  const customRows = Array.isArray(soSpec[2]) ? soSpec[2] : null;
  const priceCompact = tuple[16] ?? null;
  const salesOverrides = Array.isArray(tuple[17]) ? tuple[17] : null;

  // Compute expected availableStock to only store diffs
  const baseOld = decodeCategoryArr(baseOldArr);
  const addedNew = decodeCategoryArr(addedNewArr);
  const kvObj: KuahVariantsCount = {
    bojot: kvArr[0] ?? 0,
    mozza: kvArr[1] ?? 0,
    ayam: kvArr[2] ?? 0,
    beef: kvArr[3] ?? 0,
  };
  const mxObj: MixSalesCount | undefined =
    mxArr.length > 0
      ? {
          bojotMozza: mxArr[0] ?? 0,
          bojotAyam: mxArr[1] ?? 0,
          bojotBeef: mxArr[2] ?? 0,
          mozzaAyam: mxArr[3] ?? 0,
          mozzaBeef: mxArr[4] ?? 0,
          ayamBeef: mxArr[5] ?? 0,
          items: [],
        }
      : undefined;
  const bdObj: SalesByCategory = {
    bojot: {besar: bdArr[0] ?? 0, kecil: bdArr[1] ?? 0},
    mozza: {besar: bdArr[2] ?? 0, kecil: bdArr[3] ?? 0},
    ayam: {besar: bdArr[4] ?? 0, kecil: bdArr[5] ?? 0},
    beef: {besar: bdArr[6] ?? 0, kecil: bdArr[7] ?? 0},
    kuah: bdArr[8] ?? 0,
    frozen: bdArr[9] ?? 0,
    airMineral: bdArr[10] ?? 0,
    bundlingNgejuBeef: bdArr[11] ?? 0,
    bundlingOmset: bdArr[12] ?? 0,
  };
  const calcSales = breakdownWithKuahToTotals(bdObj, kvObj, mxObj);
  if (Array.isArray(salesOverrides)) {
    const allCats: CimolCategoryKey[] = [
      'bojot', 'mozza', 'ayam', 'beef', 'kuah', 'frozen', 'airMineral',
    ];
    for (const pair of salesOverrides as Array<[number, number]>) {
      const k = allCats[pair[0]];
      if (k) calcSales[k] = pair[1];
    }
  }
  const availDiffs: Array<[number, number]> = [];
  COMPACT_CORE_KEYS.forEach((k, idx) => {
    const expected = Math.max(0, (baseOld[k] ?? 0) + (addedNew[k] ?? 0) - (calcSales[k] ?? 0));
    const actual = Math.max(0, availArr[idx] ?? 0);
    if (actual !== expected) {
      availDiffs.push([idx, actual]);
    }
  });
  if ((availArr[6] ?? 0) > 0) {
    availDiffs.push([6, availArr[6]]);
  }

  const normalizedRetur = hasAnyReturStock(rec.returStock)
    ? normalizeReturStock(rec.returStock)
    : null;
  const qrDiffNote = rec.paymentSummary?.qrBcaDiffNote?.trim() || '';
  const ttDiffNote = rec.paymentSummary?.tiktokGoDiffNote?.trim() || '';
  const cashOutNote = rec.paymentSummary?.cashOutNote?.trim() || '';
  const rawOcr = rec.ocrText?.trim() || '';
  const ocrText = rawOcr
    ? rawOcr
        .split(/\r?\n/)
        .map((l) => l.trim().replace(/\s+/g, ' '))
        .filter((l, i, arr) => l || (i > 0 && arr[i - 1]))
        .join('\n')
        .trim()
    : '';
  const extraMeta =
    normalizedRetur || qrDiffNote || ttDiffNote || cashOutNote || ocrText
      ? {
          ...(normalizedRetur ? {r: normalizedRetur} : {}),
          ...(qrDiffNote ? {qn: qrDiffNote} : {}),
          ...(ttDiffNote ? {tn: ttDiffNote} : {}),
          ...(cashOutNote ? {con: cashOutNote} : {}),
          ...(ocrText ? {otc: compressOcrString(ocrText)} : {}),
        }
      : null;

  const hasExtras = Boolean(
    soOverrides || customRows || priceCompact || salesOverrides || extraMeta,
  );

  let flags = 0;
  if (isCustomCreated) flags |= 1;
  if (isCustomId) flags |= 2;
  if (labelCompact) flags |= 4;
  if (soDateCompact) flags |= 8;
  if (outletCompact) flags |= 16;
  if (petugasCompact) flags |= 32;
  if (baseOldArr.length > 0) flags |= 64;
  if (addedNewArr.length > 0) flags |= 128;
  if (bdArr.length > 0) flags |= 256;
  if (kvArr.length > 0) flags |= 512;
  if (mxArr.length > 0) flags |= 1024;
  if (pbArr !== null) flags |= 2048;
  if (kpCompact !== null) flags |= 4096;
  if (payCompact !== null) flags |= 8192;
  if (availDiffs.length > 0) flags |= 16384;
  if (hasExtras) flags |= 32768;

  const bw = new BinaryWriter();
  bw.uByte(0x04);
  bw.uVarint(flags);

  if (isCustomCreated) {
    bw.str(String(createdRaw ?? ''));
  } else {
    bw.uVarint(createdRaw as number);
  }
  bw.str(isCustomId ? idCompact : idCompact.slice(1));

  if (labelCompact) bw.str(labelCompact);
  if (soDateCompact) bw.str(soDateCompact);
  if (outletCompact) bw.str(outletCompact);
  if (petugasCompact) bw.str(petugasCompact);

  const writeNumArr = (arr: number[]) => {
    bw.uVarint(arr.length);
    for (const v of arr) bw.uVarint(v);
  };
  if (baseOldArr.length > 0) writeNumArr(baseOldArr);
  if (addedNewArr.length > 0) writeNumArr(addedNewArr);
  if (bdArr.length > 0) writeNumArr(bdArr);
  if (kvArr.length > 0) writeNumArr(kvArr);
  if (mxArr.length > 0) writeNumArr(mxArr);

  if (pbArr !== null) {
    const pbB = pbArr[0] ?? 0;
    const pbA = pbArr[1] ?? 0;
    const pbU = pbArr[2] ?? 0;
    const pbAv = pbArr[3] ?? 0;
    bw.uVarint(pbB);
    bw.uVarint(pbA);
    bw.uVarint(pbU);
    bw.sVarint(pbAv - Math.max(0, pbB + pbA - pbU));
  }

  if (kpCompact !== null) {
    const pbTuple = Array.isArray(kpCompact[0]) ? (kpCompact[0] as number[]) : [];
    const mask = typeof kpCompact[1] === 'number' ? kpCompact[1] : 0;
    const extras = Array.isArray(kpCompact[2]) ? (kpCompact[2] as number[][]) : [];
    writeNumArr(pbTuple);
    bw.uVarint(mask);
    bw.uVarint(extras.length);
    for (const ex of extras) {
      writeNumArr(ex);
    }
  }

  if (payCompact !== null) {
    const flagsMask = typeof payCompact[9] === 'number' ? payCompact[9] : 0;
    bw.uVarint(flagsMask);
    // 13 numeric slots: indices [0..8, 10..13] mapped to bits 0..12
    const payIndices = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13];
    let payFieldMask = 0;
    payIndices.forEach((pIdx, bit) => {
      const val = payCompact[pIdx];
      if (typeof val === 'number' && val !== 0) {
        payFieldMask |= 1 << bit;
      } else if (pIdx === 8 && val === 0 && (flagsMask & 1) !== 0) {
        // Explicit manual cash = 0
        payFieldMask |= 1 << bit;
      }
    });
    bw.uVarint(payFieldMask);
    payIndices.forEach((pIdx, bit) => {
      if ((payFieldMask & (1 << bit)) !== 0) {
        const val = Number(payCompact[pIdx] ?? 0);
        if (pIdx === 8) bw.sVarint(val);
        else bw.uVarint(val);
      }
    });
  }

  if (availDiffs.length > 0) {
    bw.uVarint(availDiffs.length);
    for (const [idx, val] of availDiffs) {
      bw.uVarint(idx);
      bw.uVarint(val);
    }
  }

  if (hasExtras) {
    let extMask = 0;
    if (soOverrides) extMask |= 1;
    if (customRows) extMask |= 2;
    if (priceCompact) extMask |= 4;
    if (salesOverrides) extMask |= 8;
    if (extraMeta) extMask |= 16;
    bw.uVarint(extMask);
    if (soOverrides) bw.str(JSON.stringify(soOverrides));
    if (customRows) bw.str(JSON.stringify(customRows));
    if (priceCompact) bw.str(JSON.stringify(priceCompact));
    if (salesOverrides) bw.str(JSON.stringify(salesOverrides));
    if (extraMeta) bw.str(JSON.stringify(extraMeta));
  }

  const rawBytes = bw.toUint8Array();
  const deflated = deflateRawSyncBytes(rawBytes);
  return uint8ToBase64Url(deflated);
}

function hydrateCompactV4Binary(bytes: Uint8Array): CalculationRecord {
  const br = new BinaryReader(bytes);
  const ver = br.uByte();
  if (ver !== 0x04) {
    throw new Error('Invalid v4 backup header');
  }
  const flags = br.uVarint();
  if ((flags & ~0xffff) !== 0) {
    throw new Error('Invalid v4 backup flags');
  }
  const isCustomCreated = (flags & 1) !== 0;
  const isCustomId = (flags & 2) !== 0;
  const createdAtCompact = isCustomCreated ? br.str() : br.uVarint();
  const idRaw = br.str();
  const idCompact = isCustomId ? idRaw : `~${idRaw}`;

  const labelCompact = (flags & 4) !== 0 ? br.str() : null;
  const soDateCompact = (flags & 8) !== 0 ? br.str() : null;
  const outletCompact = (flags & 16) !== 0 ? br.str() : null;
  const petugasCompact = (flags & 32) !== 0 ? br.str() : null;

  const readNumArr = (): number[] => {
    const len = br.uVarint();
    if (len > br.remaining()) {
      throw new Error('Invalid array length in v4 backup');
    }
    const out: number[] = [];
    for (let i = 0; i < len; i++) out.push(br.uVarint());
    return out;
  };

  const baseOldArr = (flags & 64) !== 0 ? readNumArr() : [];
  const addedNewArr = (flags & 128) !== 0 ? readNumArr() : [];
  const bdArr = (flags & 256) !== 0 ? readNumArr() : [];
  const kvArr = (flags & 512) !== 0 ? readNumArr() : [];
  const mxArr = (flags & 1024) !== 0 ? readNumArr() : [];

  let pbCompact: number[] | null = null;
  if ((flags & 2048) !== 0) {
    const pbB = br.uVarint();
    const pbA = br.uVarint();
    const pbU = br.uVarint();
    const diff = br.sVarint();
    pbCompact = [pbB, pbA, pbU, Math.max(0, pbB + pbA - pbU + diff)];
  }

  let kpCompact: unknown[] | null = null;
  if ((flags & 4096) !== 0) {
    const pbTuple = readNumArr();
    const mask = br.uVarint();
    const exLen = br.uVarint();
    if (exLen > br.remaining()) {
      throw new Error('Invalid kp extras length in v4 backup');
    }
    const extras: number[][] = [];
    for (let i = 0; i < exLen; i++) extras.push(readNumArr());
    kpCompact = [pbTuple, mask, extras];
  }

  let payCompact: unknown[] | null = null;
  if ((flags & 8192) !== 0) {
    const flagsMask = br.uVarint();
    const payFieldMask = br.uVarint();
    const payIndices = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13];
    const arr: unknown[] = new Array(14).fill(0);
    arr[8] = null;
    arr[9] = flagsMask;
    payIndices.forEach((pIdx, bit) => {
      if ((payFieldMask & (1 << bit)) !== 0) {
        arr[pIdx] = pIdx === 8 ? br.sVarint() : br.uVarint();
      }
    });
    payCompact = arr;
  }

  const availDiffs = new Map<number, number>();
  if ((flags & 16384) !== 0) {
    const len = br.uVarint();
    if (len > br.remaining()) {
      throw new Error('Invalid availDiffs length in v4 backup');
    }
    for (let i = 0; i < len; i++) {
      const idx = br.uVarint();
      const val = br.uVarint();
      availDiffs.set(idx, val);
    }
  }

  let soOverrides: unknown = null;
  let customRows: unknown = null;
  let priceCompact: unknown = null;
  let salesOverrides: unknown = null;
  let extraMeta: {r?: ReturStockMap; qn?: string; tn?: string; con?: string; ot?: string; otc?: string} | null = null;
  if ((flags & 32768) !== 0) {
    const extMask = br.uVarint();
    if ((extMask & 1) !== 0) soOverrides = JSON.parse(br.str());
    if ((extMask & 2) !== 0) customRows = JSON.parse(br.str());
    if ((extMask & 4) !== 0) priceCompact = JSON.parse(br.str());
    if ((extMask & 8) !== 0) salesOverrides = JSON.parse(br.str());
    if ((extMask & 16) !== 0) {
      extraMeta = JSON.parse(br.str()) as {
        r?: ReturStockMap;
        qn?: string;
        tn?: string;
        con?: string;
        ot?: string;
        otc?: string;
      };
    }
  }

  if (br.remaining() !== 0) {
    throw new Error('Trailing bytes in v4 backup stream');
  }

  // Reconstruct expected availableStock + diffs
  const baseOld = decodeCategoryArr(baseOldArr);
  const addedNew = decodeCategoryArr(addedNewArr);
  const kvObj: KuahVariantsCount = {
    bojot: kvArr[0] ?? 0,
    mozza: kvArr[1] ?? 0,
    ayam: kvArr[2] ?? 0,
    beef: kvArr[3] ?? 0,
  };
  const mxObj: MixSalesCount | undefined =
    mxArr.length > 0
      ? {
          bojotMozza: mxArr[0] ?? 0,
          bojotAyam: mxArr[1] ?? 0,
          bojotBeef: mxArr[2] ?? 0,
          mozzaAyam: mxArr[3] ?? 0,
          mozzaBeef: mxArr[4] ?? 0,
          ayamBeef: mxArr[5] ?? 0,
          items: [],
        }
      : undefined;
  const bdObj: SalesByCategory = {
    bojot: {besar: bdArr[0] ?? 0, kecil: bdArr[1] ?? 0},
    mozza: {besar: bdArr[2] ?? 0, kecil: bdArr[3] ?? 0},
    ayam: {besar: bdArr[4] ?? 0, kecil: bdArr[5] ?? 0},
    beef: {besar: bdArr[6] ?? 0, kecil: bdArr[7] ?? 0},
    kuah: bdArr[8] ?? 0,
    frozen: bdArr[9] ?? 0,
    airMineral: bdArr[10] ?? 0,
    bundlingNgejuBeef: bdArr[11] ?? 0,
    bundlingOmset: bdArr[12] ?? 0,
  };
  const calcSales = breakdownWithKuahToTotals(bdObj, kvObj, mxObj);
  if (Array.isArray(salesOverrides)) {
    const allCats: CimolCategoryKey[] = [
      'bojot', 'mozza', 'ayam', 'beef', 'kuah', 'frozen', 'airMineral',
    ];
    for (const pair of salesOverrides as Array<[number, number]>) {
      const k = allCats[pair[0]];
      if (k) calcSales[k] = pair[1];
    }
  }
  const availArr: number[] = COMPACT_CORE_KEYS.map((k, idx) =>
    availDiffs.has(idx)
      ? availDiffs.get(idx)!
      : Math.max(0, (baseOld[k] ?? 0) + (addedNew[k] ?? 0) - (calcSales[k] ?? 0)),
  );
  if (availDiffs.has(6)) {
    availArr.push(availDiffs.get(6)!);
  }

  const hydrated = hydrateCompactBackupPayload([
    2,
    idCompact,
    createdAtCompact,
    labelCompact,
    soDateCompact,
    outletCompact,
    petugasCompact,
    baseOldArr.length > 0 ? baseOldArr : null,
    addedNewArr.length > 0 ? addedNewArr : null,
    bdArr.length > 0 ? bdArr : null,
    kvArr.length > 0 ? kvArr : null,
    mxArr.length > 0 ? mxArr : null,
    pbCompact,
    kpCompact,
    payCompact,
    [availArr, soOverrides, customRows],
    priceCompact,
    salesOverrides,
  ]);

  if (extraMeta) {
    if (extraMeta.r && hasAnyReturStock(extraMeta.r)) {
      hydrated.returStock = normalizeReturStock(extraMeta.r);
    }
    if (extraMeta.qn || extraMeta.tn || extraMeta.con) {
      hydrated.paymentSummary = {
        ...EMPTY_PAYMENT_SUMMARY,
        ...hydrated.paymentSummary,
        ...(extraMeta.qn ? {qrBcaDiffNote: extraMeta.qn} : {}),
        ...(extraMeta.tn ? {tiktokGoDiffNote: extraMeta.tn} : {}),
        ...(extraMeta.con ? {cashOutNote: extraMeta.con} : {}),
      };
    }
    if (extraMeta.otc) {
      hydrated.ocrText = decompressOcrString(extraMeta.otc);
    } else if (extraMeta.ot) {
      hydrated.ocrText = extraMeta.ot;
    }
  }

  return hydrated;
}

export interface SoDisplayRow {
  no: number;
  key: CimolCategoryKey | 'paperBag' | 'paperBowl';
  name: string;
  baseOld: number;
  addedNew: number;
  stockLama: number;
  penjualan: number;
  stockSeharusnya: number;
  stockFisik: number;
  selisihQty: number;
}

const ORDERED_8_SO_SPEC: Array<{
  key: CimolCategoryKey | 'paperBag' | 'paperBowl';
  name: string;
  compactName: string;
}> = [
  {key: 'bojot', name: 'Cimol Bojot', compactName: 'Cimol Bojot'},
  {key: 'mozza', name: 'Cimol Keju (Mozza)', compactName: 'Cimol Mozza'},
  {key: 'ayam', name: 'Cimol Ayam', compactName: 'Cimol Ayam'},
  {key: 'beef', name: 'Cimol Beef', compactName: 'Cimol Beef'},
  {key: 'frozen', name: 'Cimol Frozen', compactName: 'Cimol Frozen'},
  {key: 'airMineral', name: 'Air Mineral 600 mL', compactName: 'Air Mineral'},
  {key: 'paperBag', name: 'Paper Bag', compactName: 'Paper Bag'},
  {key: 'paperBowl', name: 'Paper Bowl (Kuah)', compactName: 'Paper Bowl (Kuah)'},
];

export function build8SoDisplayRows(rec: CalculationRecord): SoDisplayRow[] {
  const normalizedKp = rec.kuahPackaging
    ? normalizeKuahPackagingStocks(rec.kuahPackaging)
    : null;
  const kuahSalesFallback = Math.max(0, rec.sales.kuah ?? 0);

  return ORDERED_8_SO_SPEC.map((spec, idx) => {
    let baseOld = 0;
    let addedNew = 0;
    let stockLama = 0;
    let penjualan = 0;
    let stockFisik = 0;

    if (spec.key === 'paperBag') {
      const pb = rec.paperBag;
      if (pb) {
        addedNew = Math.max(0, pb.addedNew ?? 0);
        baseOld = Math.max(0, pb.baseOld ?? Math.max(0, pb.old - addedNew));
        stockLama = baseOld + addedNew;
        penjualan = Math.max(0, pb.used ?? 0);
        stockFisik = Math.max(0, pb.available ?? 0);
      }
    } else if (spec.key === 'paperBowl') {
      const kp = normalizedKp?.paperBowl;
      if (kp) {
        addedNew = Math.max(0, kp.addedNew ?? 0);
        baseOld = Math.max(0, kp.baseOld ?? Math.max(0, kp.old - addedNew));
        stockLama = baseOld + addedNew;
        penjualan = Math.max(0, kp.used ?? kuahSalesFallback);
        stockFisik = Math.max(0, kp.available ?? 0);
      } else {
        penjualan = kuahSalesFallback;
      }
    } else {
      const totalOld = Math.max(0, rec.oldStock[spec.key] ?? 0);
      addedNew = Math.max(0, rec.addedNewStock?.[spec.key] ?? 0);
      baseOld = Math.max(0, rec.baseOldStock?.[spec.key] ?? Math.max(0, totalOld - addedNew));
      stockLama = baseOld + addedNew;
      penjualan = Math.max(0, rec.sales[spec.key] ?? 0);
      stockFisik = Math.max(0, rec.availableStock[spec.key] ?? 0);
    }

    const stockSeharusnya = stockLama - penjualan;
    const selisihQty = stockFisik - stockSeharusnya;

    return {
      no: idx + 1,
      key: spec.key,
      name: spec.name,
      baseOld,
      addedNew,
      stockLama,
      penjualan,
      stockSeharusnya,
      stockFisik,
      selisihQty,
    };
  });
}

export function formatStockOpname8RowsText(rec: CalculationRecord): string {
  const rows = build8SoDisplayRows(rec);
  const soDateStr = rec.soDate || toLocalIsoDate(rec.createdAt);
  const lines: string[] = [
    `*STOCK OPNAME — ${rec.label}*`,
    `Tanggal: ${formatIsoDateShortID(soDateStr)} (${soDateStr})`,
    '',
  ];
  for (const r of rows) {
    const selisihStr = r.selisihQty > 0 ? `+${r.selisihQty}` : String(r.selisihQty);
    lines.push(
      `${r.no}. ${r.name} | Stock Lama: ${r.stockLama} | Penjualan: ${r.penjualan} | Stock Seharusnya: ${r.stockSeharusnya} | Stock Fisik: ${r.stockFisik} | Selisih Qty: ${selisihStr}`,
    );
  }
  return lines.join('\n');
}

export function buildSessionBackupText(
  rec: CalculationRecord,
  fallbackPrices: PortionPrices = DEFAULT_PORTION_PRICES,
): string {
  const pPrices = normalizePortionPrices(rec.portionPrices ?? rec.prices, fallbackPrices);
  const calcOmset = calcTotalOmsetFromBreakdown(
    rec.salesBreakdown ?? EMPTY_SALES_BREAKDOWN,
    rec.kuahVariants,
    rec.mixSales,
    pPrices,
  );
  const metrics = computePaymentMetrics(
    rec.paymentSummary
      ? {
          ...rec.paymentSummary,
          manualTotalOmset:
            rec.totalOmset !== undefined ? true : rec.paymentSummary.manualTotalOmset,
          customTotalOmset: rec.totalOmset ?? rec.paymentSummary.customTotalOmset,
        }
      : undefined,
    rec.totalOmset ?? calcOmset,
  );
  const soDateStr = rec.soDate || toLocalIsoDate(rec.createdAt);
  const rows8 = build8SoDisplayRows(rec);
  const varianceItems = getVarianceItems(
    rec.oldStock,
    rec.sales,
    rec.availableStock,
    rec.paperBag,
    rec.kuahPackaging,
  );
  const hasStockDiff = rows8.some((r) => r.selisihQty !== 0) || varianceItems.length > 0;
  const cashFisikDiff = metrics.hasPrintedCash
    ? metrics.printedCash - metrics.expectedCash
    : 0;
  const hasCashDiff = metrics.hasPrintedCash && cashFisikDiff !== 0;
  const isAllPas = !hasStockDiff && !hasCashDiff;

  const lines: string[] = [
    `*LAPORAN HARIAN HITUNG CIMOL* ${isAllPas ? '✅ Pas' : '⚠️ Selisih'}`,
    `Tanggal: ${formatIsoDateShortID(soDateStr)} (${soDateStr})`,
  ];
  if (rec.label?.trim() && rec.label.trim() !== 'Hitungan Harian') {
    lines.push(`Judul: ${rec.label.trim()}`);
  }
  if (rec.outletName?.trim()) {
    lines.push(`Outlet: ${rec.outletName.trim()}`);
  }
  if (rec.petugasSo?.trim()) {
    lines.push(`Petugas: ${rec.petugasSo.trim()}`);
  }

  const cashPenjualan = metrics.netOmset - metrics.totalNonTunai;

  lines.push(
    '',
    '[KEUANGAN]',
    `Omset Bersih: ${formatRupiah(metrics.netOmset)}${
      metrics.discountBill > 0 ? ` (Disc ${formatRupiah(metrics.discountBill)})` : ''
    }`,
    `QR BCA: ${formatRupiah(metrics.qrBca)}`,
    `TikTok Go: ${formatRupiah(metrics.tiktokGoNet)}`,
    `GoFood: ${formatRupiah(metrics.gofood)}`,
    `Cash Penjualan: ${formatRupiah(cashPenjualan)}`,
    `Cash In: ${formatRupiah(metrics.cashIn)}`,
    `Cash Out${
      rec.paymentSummary?.cashOutNote?.trim()
        ? ` (${rec.paymentSummary.cashOutNote.trim()})`
        : ''
    }: ${formatRupiah(metrics.cashOut)}`,
    `*Total Cash Akhir: ${formatRupiah(metrics.expectedCash)}*`,
  );
  if (hasCashDiff) {
    lines.push(
      `⚠️ Selisih Cash: ${cashFisikDiff > 0 ? '+' : '-'}${formatRupiah(
        Math.abs(cashFisikDiff),
      )} (Fisik ${formatRupiah(metrics.printedCash)})`,
    );
  }

  if (rec.paymentSummary?.qrBcaDiffNote?.trim()) {
    lines.push(`Catatan Selisih QR BCA: ${rec.paymentSummary.qrBcaDiffNote.trim()}`);
  }
  if (rec.paymentSummary?.tiktokGoDiffNote?.trim()) {
    lines.push(`Catatan Selisih TikTok Go: ${rec.paymentSummary.tiktokGoDiffNote.trim()}`);
  }

  lines.push('', '[STOCK OPNAME 8 ITEM]');
  rows8.forEach((r, idx) => {
    const itemName = ORDERED_8_SO_SPEC[idx]?.compactName ?? r.name;
    const stockPart =
      r.addedNew > 0
        ? `Lama ${r.baseOld} + Baru ${r.addedNew} = ${r.stockLama}`
        : `Lama ${r.stockLama}`;
    const diffPart =
      r.selisihQty !== 0
        ? ` (⚠️ Selisih ${r.selisihQty > 0 ? `+${r.selisihQty}` : r.selisihQty})`
        : '';
    lines.push(
      `${r.no}. ${itemName}: ${stockPart} | Pakai ${r.penjualan} | Fisik ${r.stockFisik}${diffPart}`,
    );
  });

  if (hasAnyReturStock(rec.returStock)) {
    lines.push('', '[RETUR STOK]', `Retur: ${formatReturSummaryText(rec.returStock)}`);
  }

  const encodedBackup = serializeCompactV4BinaryBase64Url(rec, fallbackPrices).replace(/\s+/g, '');
  lines.push('', `[BACKUP_DATA]: ${encodedBackup}`);

  return lines.join('\n');
}

const ORDERED_8_KEY_BY_NAME: Array<{
  match: RegExp;
  key: CimolCategoryKey | 'paperBag' | 'paperBowl';
}> = [
  {match: /^cimol\s*bojot$/i, key: 'bojot'},
  {match: /^cimol\s*(?:keju\s*\(mozza\)|mozza)$/i, key: 'mozza'},
  {match: /^cimol\s*ayam$/i, key: 'ayam'},
  {match: /^cimol\s*beef$/i, key: 'beef'},
  {match: /^cimol\s*frozen$/i, key: 'frozen'},
  {match: /^air\s*mineral/i, key: 'airMineral'},
  {match: /^paper\s*bag$/i, key: 'paperBag'},
  {match: /^paper\s*bowl(?:\s*\(kuah\))?$/i, key: 'paperBowl'},
];

function hydrateParsedBackupObject(parsedRaw: unknown): CalculationRecord | null {
  if (Array.isArray(parsedRaw) && (parsedRaw[0] === 2 || parsedRaw[0] === 3)) {
    return hydrateCompactBackupPayload(parsedRaw);
  }
  const parsedObj = parsedRaw as Partial<CalculationRecord>;
  if (!parsedObj || typeof parsedObj !== 'object' || Array.isArray(parsedObj)) {
    return null;
  }
  const hasRecordSignal = Boolean(
    parsedObj.oldStock ||
      parsedObj.sales ||
      parsedObj.salesBreakdown ||
      parsedObj.availableStock ||
      parsedObj.paymentSummary ||
      parsedObj.soRows,
  );
  if (!hasRecordSignal) {
    return null;
  }

  const finalCreatedAt = parsedObj.createdAt || new Date().toISOString();
  const resolvedPortionPrices = normalizePortionPrices(
    parsedObj.portionPrices ?? parsedObj.prices,
    DEFAULT_PORTION_PRICES,
  );
  const resolvedKuahVariants = normalizeKuahVariants(parsedObj.kuahVariants);
  const resolvedMixSales = hasAnyMixSales(parsedObj.mixSales)
    ? normalizeMixSales(parsedObj.mixSales)
    : undefined;
  const resolvedBd: SalesByCategory = parsedObj.salesBreakdown
    ? {
        bojot: {
          besar: parsedObj.salesBreakdown.bojot?.besar ?? 0,
          kecil: parsedObj.salesBreakdown.bojot?.kecil ?? 0,
        },
        mozza: {
          besar: parsedObj.salesBreakdown.mozza?.besar ?? 0,
          kecil: parsedObj.salesBreakdown.mozza?.kecil ?? 0,
        },
        ayam: {
          besar: parsedObj.salesBreakdown.ayam?.besar ?? 0,
          kecil: parsedObj.salesBreakdown.ayam?.kecil ?? 0,
        },
        beef: {
          besar: parsedObj.salesBreakdown.beef?.besar ?? 0,
          kecil: parsedObj.salesBreakdown.beef?.kecil ?? 0,
        },
        kuah: parsedObj.salesBreakdown.kuah ?? sumKuahVariants(resolvedKuahVariants),
        frozen: parsedObj.salesBreakdown.frozen ?? 0,
        airMineral: parsedObj.salesBreakdown.airMineral ?? 0,
        bundlingNgejuBeef: parsedObj.salesBreakdown.bundlingNgejuBeef ?? 0,
        bundlingOmset: parsedObj.salesBreakdown.bundlingOmset ?? 0,
      }
    : {
        ...EMPTY_SALES_BREAKDOWN,
        bojot: {besar: 0, kecil: parsedObj.sales?.bojot ?? 0},
        mozza: {besar: 0, kecil: parsedObj.sales?.mozza ?? 0},
        ayam: {besar: 0, kecil: parsedObj.sales?.ayam ?? 0},
        beef: {besar: 0, kecil: parsedObj.sales?.beef ?? 0},
        kuah: parsedObj.sales?.kuah ?? sumKuahVariants(resolvedKuahVariants),
        frozen: parsedObj.sales?.frozen ?? 0,
        airMineral: parsedObj.sales?.airMineral ?? 0,
      };
  const resolvedSales = parsedObj.sales
    ? {
        bojot: parsedObj.sales.bojot ?? 0,
        mozza: parsedObj.sales.mozza ?? 0,
        ayam: parsedObj.sales.ayam ?? 0,
        beef: parsedObj.sales.beef ?? 0,
        kuah: parsedObj.sales.kuah ?? sumKuahVariants(resolvedKuahVariants),
        frozen: parsedObj.sales.frozen ?? 0,
        airMineral: parsedObj.sales.airMineral ?? 0,
      }
    : breakdownWithKuahToTotals(resolvedBd, resolvedKuahVariants, resolvedMixSales);

  const restoredRec: CalculationRecord = {
    id:
      parsedObj.id ||
      `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: finalCreatedAt,
    label: parsedObj.label || 'Hitungan Harian',
    outletName: parsedObj.outletName ?? '',
    soDate:
      parsedObj.soDate ||
      resolveSettlementPriorityDate(parsedObj.ocrText) ||
      toLocalIsoDate(finalCreatedAt),
    petugasSo: parsedObj.petugasSo ?? '',
    oldStock: {...EMPTY_STOCK, ...parsedObj.oldStock},
    baseOldStock: parsedObj.baseOldStock
      ? {...EMPTY_STOCK, ...parsedObj.baseOldStock}
      : undefined,
    addedNewStock: parsedObj.addedNewStock
      ? {...EMPTY_STOCK, ...parsedObj.addedNewStock}
      : undefined,
    sales: resolvedSales,
    salesBreakdown: resolvedBd,
    kuahVariants: resolvedKuahVariants,
    mixSales: resolvedMixSales,
    availableStock: {...EMPTY_STOCK, ...parsedObj.availableStock},
    returStock: hasAnyReturStock(parsedObj.returStock)
      ? normalizeReturStock(parsedObj.returStock)
      : undefined,
    paperBag: parsedObj.paperBag,
    kuahPackaging: parsedObj.kuahPackaging
      ? normalizeKuahPackagingStocks(parsedObj.kuahPackaging)
      : undefined,
    prices: portionPricesToLegacyStock(resolvedPortionPrices),
    portionPrices: resolvedPortionPrices,
    paymentSummary: parsedObj.paymentSummary
      ? {...EMPTY_PAYMENT_SUMMARY, ...parsedObj.paymentSummary}
      : undefined,
    totalOmset: parsedObj.totalOmset,
    soRows: parsedObj.soRows,
    ocrText: parsedObj.ocrText ?? '',
  };
  if (!Array.isArray(restoredRec.soRows) || restoredRec.soRows.length === 0) {
    restoredRec.soRows = buildDefaultSoRows(restoredRec);
  }
  return restoredRec;
}

async function decodeBackupTokenToResult(
  rawToken: string,
): Promise<ParsedTxtBackupResult> {
  const cleanToken = sanitizeBackupToken(rawToken);
  if (!cleanToken) {
    throw new Error('Kode backup kosong.');
  }
  if (!/^(?:RAW:)?[A-Za-z0-9+/=_-]{12,}$/i.test(cleanToken)) {
    const body = cleanToken.replace(/^RAW:/i, '');
    if (body.length < 12) {
      throw new Error('Kode backup terlalu pendek atau terpotong.');
    }
    throw new Error('Kode backup mengandung karakter yang tidak valid (bukan Base64/Base64URL).');
  }

  const payload = await decodeBackupPayloadAsync(cleanToken);
  if (payload.kind === 'binary-v4') {
    const restoredRec = hydrateCompactV4Binary(payload.bytes);
    return {
      records: [restoredRec],
      parsedPricesCount: 0,
      parsedRecordsCount: 1,
    };
  }
  if (!payload.text.trim()) {
    throw new Error('Isi payload backup kosong setelah didekode.');
  }
  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(payload.text) as unknown;
  } catch {
    throw new Error('Payload tidak dapat dibaca sebagai JSON riwayat yang valid.');
  }
  const restoredRec = hydrateParsedBackupObject(parsedRaw);
  if (!restoredRec) {
    throw new Error('Struktur data di dalam kode backup tidak sesuai format Riwayat Hitung Cimol.');
  }
  return {
    records: [restoredRec],
    parsedPricesCount: 0,
    parsedRecordsCount: 1,
  };
}

function collectBackupTokenCandidates(afterMarker: string): string[] {
  const candidates: string[] = [];
  const rawLines = afterMarker.split(/\r?\n/);

  // Candidate 1: first non-empty line right after [BACKUP_DATA] marker
  const firstNonEmpty = rawLines.find((l) => l.trim().length > 0) || '';
  if (firstNonEmpty) {
    const directMatch = firstNonEmpty.match(/(?:RAW:)?[A-Za-z0-9+/=_-]{12,}/i);
    if (directMatch) {
      candidates.push(directMatch[0]);
    }
    candidates.push(sanitizeBackupToken(firstNonEmpty));
  }

  // Candidate 2: contiguous token lines (e.g. wrapped by WhatsApp or mail client)
  const tokenLines: string[] = [];
  for (const rawLine of rawLines) {
    const cleanedLine = rawLine.replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '').trim();
    if (!cleanedLine) {
      if (tokenLines.length > 0) break;
      continue;
    }
    if (/^\[.+\]/.test(cleanedLine) || /^---/.test(cleanedLine)) break;
    // Stop if line looks like normal sentence words separated by spaces (not a single token)
    if (/\s/.test(cleanedLine) && !/^[`"'*<]*(?:RAW:)?[A-Za-z0-9+/=_-]+[`"'*>.,;]*$/i.test(cleanedLine.replace(/\s+/g, ''))) {
      const firstWord = cleanedLine.split(/\s+/)[0];
      if (firstWord && /^(?:RAW:)?[A-Za-z0-9+/=_-]{12,}$/i.test(firstWord)) {
        tokenLines.push(firstWord);
      }
      break;
    }
    tokenLines.push(cleanedLine);
  }
  if (tokenLines.length > 1) {
    candidates.push(sanitizeBackupToken(tokenLines.join('')));
  }

  // Candidate 3: any matching Base64 / Base64URL tokens anywhere in remainder
  const allTokens = afterMarker.match(/(?:RAW:)?[A-Za-z0-9+/=_-]{12,}/g) || [];
  for (const tok of allTokens) {
    candidates.push(tok);
  }

  // Candidate 4: entire remainder stripped of whitespace
  candidates.push(sanitizeBackupToken(afterMarker));

  return Array.from(
    new Set(candidates.map(sanitizeBackupToken).filter((c) => c && c.length >= 12)),
  );
}

export async function parseTxtBackupAsync(
  rawText: string,
): Promise<ParsedTxtBackupResult> {
  const trimmed = rawText.replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '').trim();
  if (!trimmed) {
    return {
      records: [],
      parsedPricesCount: 0,
      parsedRecordsCount: 0,
      error: 'Teks backup masih kosong. Pilih file .txt atau tempel teks laporan / kode [BACKUP_DATA] terlebih dahulu.',
    };
  }

  // 1. Explicit [BACKUP_DATA]: ... marker found anywhere in text
  // Rule: Pure restore from [BACKUP_DATA], completely ignore any report text/details/notes above or below it.
  const markerIndex = trimmed.search(/\[?\s*BACKUP_DATA\s*\]?/i);
  if (markerIndex !== -1) {
    const afterMarker = trimmed
      .slice(markerIndex)
      .replace(/^\[?\s*BACKUP_DATA\s*\]?\s*[:=]?\s*/i, '');
    const candidates = collectBackupTokenCandidates(afterMarker);
    if (candidates.length === 0) {
      return {
        records: [],
        parsedPricesCount: 0,
        parsedRecordsCount: 0,
        error: 'Bagian [BACKUP_DATA] ditemukan tetapi kode payload-nya kosong atau terpotong.',
      };
    }
    let lastError = '';
    for (const candidate of candidates) {
      try {
        return await decodeBackupTokenToResult(candidate);
      } catch (err) {
        if (!lastError) {
          lastError = err instanceof Error ? err.message : 'Kode [BACKUP_DATA] tidak dapat didekode.';
        }
      }
    }
    return {
      records: [],
      parsedPricesCount: 0,
      parsedRecordsCount: 0,
      error: `Gagal memulihkan [BACKUP_DATA]: ${lastError || 'kode payload tidak valid atau rusak.'}`,
    };
  }

  // 2. Direct bare 1-line or line-wrapped compact encoded/compressed payload string (without [BACKUP_DATA]: header)
  const looksLikeReportProse =
    /\b(?:LAPORAN\s+HARIAN|LAPORAN\s+STOK|STOCK\s+OPNAME|KEUANGAN|OMSET\s+BERSIH|TOTAL\s+CASH)\b/i.test(
      trimmed,
    );
  const compactBare = sanitizeBackupToken(trimmed);
  if (
    !looksLikeReportProse &&
    !trimmed.startsWith('{') &&
    !trimmed.startsWith('[') &&
    compactBare.length >= 12
  ) {
    const words = trimmed.split(/\s+/).filter(Boolean);
    const linesNoSpace = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const isLineWrappedChunks =
      linesNoSpace.length > 1 && linesNoSpace.every((l) => !/\s/.test(l));
    const isLikelyToken = words.length <= 2 || isLineWrappedChunks;
    if (isLikelyToken) {
      try {
        return await decodeBackupTokenToResult(compactBare);
      } catch (err) {
        return {
          records: [],
          parsedPricesCount: 0,
          parsedRecordsCount: 0,
          error: `Gagal memulihkan kode backup: ${
            err instanceof Error ? err.message : 'kode rusak atau tidak valid.'
          }`,
        };
      }
    }
  }

  // 3. Direct raw JSON backup string
  if (
    trimmed.startsWith('{') ||
    (trimmed.startsWith('[') && !/^\[?\s*(?:BACKUP_DATA|ARSIP\s+RIWAYAT)\b/i.test(trimmed))
  ) {
    try {
      const parsedRaw = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsedRaw)) {
        if (parsedRaw[0] === 2 || parsedRaw[0] === 3) {
          const restoredRec = hydrateCompactBackupPayload(parsedRaw);
          return {
            records: [restoredRec],
            parsedPricesCount: 0,
            parsedRecordsCount: 1,
          };
        }
        const validRecords: CalculationRecord[] = [];
        for (const item of parsedRaw) {
          const hyd = hydrateParsedBackupObject(item);
          if (hyd) validRecords.push(hyd);
        }
        if (validRecords.length > 0) {
          return {
            records: validRecords,
            parsedPricesCount: 0,
            parsedRecordsCount: validRecords.length,
          };
        }
      } else {
        const restoredRec = hydrateParsedBackupObject(parsedRaw);
        if (restoredRec) {
          return {
            records: [restoredRec],
            parsedPricesCount: 0,
            parsedRecordsCount: 1,
          };
        }
      }
      return {
        records: [],
        parsedPricesCount: 0,
        parsedRecordsCount: 0,
        error: 'JSON berhasil dibaca tetapi strukturnya bukan data Riwayat Hitung Cimol.',
      };
    } catch (err) {
      return {
        records: [],
        parsedPricesCount: 0,
        parsedRecordsCount: 0,
        error: `Format JSON backup rusak (${err instanceof Error ? err.message : 'syntax error'}).`,
      };
    }
  }

  // 3. Legacy bulk backup format support
  if (
    /^===\s*BACKUP\s+DATA\s+HITUNG\s+CIMOL\s*===/im.test(trimmed) ||
    /^\[ARSIP\s+RIWAYAT\]/im.test(trimmed) ||
    /^---\s*RECORD\s*---$/im.test(trimmed)
  ) {
    const legacy = parseTxtBackup(trimmed);
    if (
      !legacy.prices &&
      !legacy.activeSession &&
      legacy.records.length === 0
    ) {
      return {
        ...legacy,
        error: 'Header file backup .txt terbaca, tetapi tidak ditemukan data harga atau catatan riwayat yang valid di dalamnya.',
      };
    }
    return legacy;
  }

  // 5. If none of the above: report text was provided without [BACKUP_DATA] or valid backup code
  return {
    records: [],
    parsedPricesCount: 0,
    parsedRecordsCount: 0,
    error: "Kode [BACKUP_DATA] tidak ditemukan dalam teks. Pastikan teks menyertakan baris [BACKUP_DATA]: ... atau tempel langsung kode 1 baris backup.",
  };
}
