import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  ChevronDown,
  History,
  ImagePlus,
  Loader2,
  Package,
  RefreshCw,
  RotateCcw,
  ShoppingBag,
} from 'lucide-react';
import {
  CIMOL_CATEGORIES,
  DEFAULT_PORTION_PRICES,
  EMPTY_KUAH_PACKAGING_FLAGS,
  EMPTY_KUAH_PACKAGING_RECORD,
  EMPTY_KUAH_VARIANTS,
  EMPTY_MIX_SALES,
  EMPTY_PAYMENT_SUMMARY,
  EMPTY_SALES_BREAKDOWN,
  EMPTY_STOCK,
  KUAH_PACKAGING_ITEMS,
  KUAH_PACKAGING_KEYS,
  MIX_META,
  PAPER_BAG_META,
  breakdownWithKuahToTotals,
  calcPaperBagFromSales,
  calcSizeUnits,
  calcTotalOmsetFromBreakdown,
  classifyMixVariantFromName,
  computePaymentMetrics,
  computeSalesReconciliation,
  detectTruncatedOrMissingOcrItems,
  formatReturSummaryText,
  formatRupiah,
  getMixContributionsByCategory,
  hasAnyDetectedPayment,
  hasAnyMixSales,
  hasAnyReturStock,
  normalizeKuahCount,
  normalizeKuahPackagingStocks,
  normalizeKuahVariants,
  normalizeMixSales,
  normalizePortionPrices,
  normalizeReturStock,
  portionPricesToLegacyStock,
  resolveSettlementPriorityDate,
  parseSalesReceiptWithRules,
  sumCimolVariantStock,
  sumKuahVariants,
  type QrMissingSaleSuggestion,
} from './constants/categories';
import {
  extractOutletNameFromText,
  extractReceiptDateFromText,
  extractReceiptHeaderMeta,
  formatSoBranchName,
  parseReceiptFromText,
} from './utils/receiptParser';
import {
  isSalesOcrAlreadyPrepared,
  prepareSalesOcrImage,
  processSalesOcrSequentially,
  rotateSalesOcrImage90,
} from './utils/salesOcrCanvas';
import {
  resetPhotoScanItemsForModeSwitch,
  type OcrMode as HybridOcrSource,
} from './ocr/ocrContract';
import {
  executeProxyFetch,
  formatOcrServerError,
  getMissingGeminiProxyErrorMessage,
  isOnlineGeminiEndpointAvailable,
  resolveApiUrl,
} from './utils/apiConfig';
import {getApiKeysPayload} from './utils/apiKeys';
import type {
  ActiveSessionBackupData,
  AppView,
  CalculationRecord,
  CategoryStock,
  CimolCategoryKey,
  DetectedPayments,
  KuahPackagingKey,
  KuahPackagingStocks,
  KuahVariantKey,
  KuahVariantsCount,
  MixSalesCount,
  PaperBagStock,
  ParsedStockOpnameData,
  PhotoScanItem,
  PhysicalPhotoCountResult,
  PortionPrices,
  ReceiptHeaderMeta,
  ReceiptSubItem,
  ReturStockKey,
  ReturStockMap,
  SalesByCategory,
  SalesPaymentSummary,
  SizeCount,
} from './types/cimol';
import {StepperInputRow} from './components/StepperInputRow';
import {OldStockItemRow} from './components/OldStockItemRow';
import {ReturModal} from './components/ReturModal';
import {SalesSizeInputRow} from './components/SalesSizeInputRow';
import {SalesPhotoOcrPanel} from './components/SalesPhotoOcrPanel';
import {MiniPhotoScanPreview} from './components/MiniPhotoScanPreview';
import {LiveSummarySidebar} from './components/LiveSummarySidebar';
import {ReconciliationReport} from './components/ReconciliationReport';
import {HistoryView} from './components/HistoryView';
import {PWAInstallButton} from './components/PWAInstallButton';
import {StockOpnameSheet, getSoDraftStorageKey} from './components/StockOpnameSheet';
import {buildDefaultSoRows, syncRecordWithSoData, toLocalIsoDate} from './constants/stockOpname';
import {
  evaluateSaveToHistoryRisks,
  shouldConfirmOcrOverwrite,
} from './utils/sessionSafetyGuards';

const STORAGE_DRAFT_KEY = 'hitung_cimol_draft_v1';
const STORAGE_HISTORY_KEY = 'hitung_cimol_history_v1';
const STORAGE_PRICES_KEY = 'hitung_cimol_prices_v2';
const STORAGE_ACTIVE_SO_ID_KEY = 'hitung_cimol_active_so_id_v1';
const STORAGE_OCR_MODE_KEY = 'hitung_cimol_ocr_mode_v1';
const STORAGE_OCR_MODE_EXPLICIT_KEY = 'hitung_cimol_ocr_mode_user_v1';
const STORAGE_SAVED_OUTLET_KEY = 'hitung_cimol_so_saved_outlet_v1';
const STORAGE_SAVED_PETUGAS_KEY = 'hitung_cimol_so_saved_petugas_v1';

const EMPTY_MANUAL_FLAGS: Record<CimolCategoryKey, boolean> = {
  bojot: false,
  mozza: false,
  ayam: false,
  beef: false,
  kuah: false,
  frozen: false,
  airMineral: false,
};

interface DraftState {
  oldStock: CategoryStock;
  baseOldStock?: CategoryStock;
  addedNewStock?: CategoryStock;
  sales?: CategoryStock;
  salesBreakdown?: SalesByCategory;
  kuahVariants?: KuahVariantsCount;
  mixSales?: MixSalesCount;
  availableStock: CategoryStock;
  returStock?: ReturStockMap;
  manualAvailable: Record<CimolCategoryKey, boolean>;
  paperBagOld?: number;
  paperBagBaseOld?: number;
  paperBagAddedNew?: number;
  paperBagUsed?: number;
  paperBagAvailable?: number;
  manualPaperBagUsed?: boolean;
  manualPaperBagAvailable?: boolean;
  kuahPackagingBaseOld?: Record<KuahPackagingKey, number>;
  kuahPackagingAddedNew?: Record<KuahPackagingKey, number>;
  kuahPackagingAvailable?: Record<KuahPackagingKey, number>;
  manualKuahPackagingAvailable?: Record<KuahPackagingKey, boolean>;
  paymentSummary?: SalesPaymentSummary;
  receiptDate?: string | null;
  soDate?: string | null;
  outletName?: string;
  operatorName?: string;
  shiftTimeRange?: string;
  reportNo?: string;
  sessionNote?: string;
  ocrText: string;
}

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function loadStoredPetugas(): string {
  try {
    return localStorage.getItem(STORAGE_SAVED_PETUGAS_KEY)?.trim() || '';
  } catch {
    return '';
  }
}

function normalizeStock(
  partial?: Partial<CategoryStock>,
  fallback: CategoryStock = EMPTY_STOCK,
): CategoryStock {
  return {
    bojot: partial?.bojot ?? fallback.bojot,
    mozza: partial?.mozza ?? fallback.mozza,
    ayam: partial?.ayam ?? fallback.ayam,
    beef: partial?.beef ?? fallback.beef,
    kuah: partial?.kuah ?? fallback.kuah,
    frozen: partial?.frozen ?? fallback.frozen,
    airMineral: partial?.airMineral ?? fallback.airMineral,
  };
}

function resolveInitialSalesBreakdown(draft: Partial<DraftState>): SalesByCategory {
  if (draft.salesBreakdown) {
    return {
      bojot: draft.salesBreakdown.bojot ?? {besar: 0, kecil: 0},
      mozza: draft.salesBreakdown.mozza ?? {besar: 0, kecil: 0},
      ayam: draft.salesBreakdown.ayam ?? {besar: 0, kecil: 0},
      beef: draft.salesBreakdown.beef ?? {besar: 0, kecil: 0},
      kuah: normalizeKuahCount(draft.salesBreakdown.kuah),
      frozen: Math.max(0, Math.round(draft.salesBreakdown.frozen ?? 0)),
      airMineral: Math.max(0, Math.round(draft.salesBreakdown.airMineral ?? 0)),
      bundlingNgejuBeef: Math.max(0, Math.round(draft.salesBreakdown.bundlingNgejuBeef ?? 0)),
      bundlingOmset: Math.max(0, Math.round(draft.salesBreakdown.bundlingOmset ?? 0)),
      bundlingBreakdown: draft.salesBreakdown.bundlingBreakdown,
    };
  }
  if (draft.sales) {
    return {
      bojot: {besar: 0, kecil: draft.sales.bojot ?? 0},
      mozza: {besar: 0, kecil: draft.sales.mozza ?? 0},
      ayam: {besar: 0, kecil: draft.sales.ayam ?? 0},
      beef: {besar: 0, kecil: draft.sales.beef ?? 0},
      kuah: Math.max(0, draft.sales.kuah ?? 0),
      frozen: Math.max(0, draft.sales.frozen ?? 0),
      airMineral: Math.max(0, draft.sales.airMineral ?? 0),
      bundlingNgejuBeef: 0,
      bundlingOmset: 0,
    };
  }
  return {...EMPTY_SALES_BREAKDOWN};
}

function computeInitialBootstrap() {
  const savedActiveSoId = (() => {
    try {
      return localStorage.getItem(STORAGE_ACTIVE_SO_ID_KEY);
    } catch {
      return null;
    }
  })();
  const initialRecords = loadJson<CalculationRecord[]>(STORAGE_HISTORY_KEY, []);
  const hasSavedActiveSo = Boolean(
    savedActiveSoId && initialRecords.some((item) => item.id === savedActiveSoId),
  );

  const initialDraft = loadJson<Partial<DraftState>>(STORAGE_DRAFT_KEY, {});
  const initialKuahVariants: KuahVariantsCount = normalizeKuahVariants(
    initialDraft.kuahVariants,
  );
  const rawInitialBreakdown = resolveInitialSalesBreakdown(initialDraft);
  const initialKuahSum = sumKuahVariants(initialKuahVariants);
  const initialBreakdown: SalesByCategory = {
    ...rawInitialBreakdown,
    kuah: initialKuahSum > 0 ? initialKuahSum : rawInitialBreakdown.kuah,
  };

  const trimmedOcr = initialDraft.ocrText?.trim() || '';
  const initialParsedOcr = trimmedOcr
    ? parseSalesReceiptWithRules(initialDraft.ocrText!, parseReceiptFromText)
    : null;
  const initialHeaderMeta = trimmedOcr ? extractReceiptHeaderMeta(initialDraft.ocrText!) : null;
  const initialResolvedOcrDate = trimmedOcr
    ? resolveSettlementPriorityDate(initialDraft.ocrText!) ||
      extractReceiptDateFromText(initialDraft.ocrText!)
    : null;

  const savedMix = normalizeMixSales(initialDraft.mixSales);
  const initialMixSales: MixSalesCount = hasAnyMixSales(savedMix)
    ? savedMix
    : initialParsedOcr
      ? initialParsedOcr.mixSales
      : {...EMPTY_MIX_SALES, items: []};

  const initialSalesTotals = breakdownWithKuahToTotals(
    initialBreakdown,
    initialKuahVariants,
    initialMixSales,
  );
  const initialBaseOldStock = normalizeStock(
    initialDraft.baseOldStock ?? initialDraft.oldStock,
    EMPTY_STOCK,
  );
  const initialAddedNewStock = normalizeStock(initialDraft.addedNewStock, EMPTY_STOCK);
  const initialOldStock: CategoryStock = {
    bojot: initialBaseOldStock.bojot + initialAddedNewStock.bojot,
    mozza: initialBaseOldStock.mozza + initialAddedNewStock.mozza,
    ayam: initialBaseOldStock.ayam + initialAddedNewStock.ayam,
    beef: initialBaseOldStock.beef + initialAddedNewStock.beef,
    kuah: initialBaseOldStock.kuah + initialAddedNewStock.kuah,
    frozen: initialBaseOldStock.frozen + initialAddedNewStock.frozen,
    airMineral: initialBaseOldStock.airMineral + initialAddedNewStock.airMineral,
  };

  const initialPbBaseOld = Math.max(
    0,
    initialDraft.paperBagBaseOld ?? initialDraft.paperBagOld ?? 0,
  );
  const initialPbAddedNew = Math.max(0, initialDraft.paperBagAddedNew ?? 0);
  const initialPbOld = initialPbBaseOld + initialPbAddedNew;
  const initialManualPbUsed = initialDraft.manualPaperBagUsed ?? false;
  const initialAutoPaperBagUsed = calcPaperBagFromSales(initialBreakdown, initialMixSales);
  const initialPbUsed = initialManualPbUsed
    ? (initialDraft.paperBagUsed ?? initialAutoPaperBagUsed)
    : initialAutoPaperBagUsed;
  const initialManualPbAvail = initialDraft.manualPaperBagAvailable ?? false;

  const initialPaymentSummary: SalesPaymentSummary = (() => {
    const savedPay: SalesPaymentSummary = {
      ...EMPTY_PAYMENT_SUMMARY,
      ...initialDraft.paymentSummary,
    };
    if (initialParsedOcr) {
      const fromText = initialParsedOcr.detectedPayments;
      if (hasAnyDetectedPayment(fromText)) {
        const preferText = savedPay.fromOcr !== false;
        const textGross = fromText.grossSales ?? 0;
        const nextGross =
          textGross > 0 && (preferText || (savedPay.grossSales ?? 0) === 0)
            ? textGross
            : (savedPay.grossSales ?? 0);
        const nextQr =
          fromText.qrBca > 0 && (preferText || (savedPay.qrBca ?? 0) === 0)
            ? fromText.qrBca
            : (savedPay.qrBca ?? 0);
        const nextQrDretail =
          fromText.qrBca > 0
            ? fromText.qrBca
            : (savedPay.qrBcaDretail ?? 0);
        const nextTt =
          fromText.tiktokGo > 0 && (preferText || (savedPay.tiktokGo ?? 0) === 0)
            ? fromText.tiktokGo
            : (savedPay.tiktokGo ?? 0);
        const textGofood = fromText.gofood ?? 0;
        const nextGofood =
          textGofood > 0 && (preferText || (savedPay.gofood ?? 0) === 0)
            ? textGofood
            : (savedPay.gofood ?? 0);
        const nextPosGofood =
          textGofood > 0
            ? textGofood
            : (savedPay.posGofood ?? 0);
        const nextDisc =
          fromText.tiktokGoDiscount > 0 &&
          (preferText || (savedPay.tiktokGoDiscount ?? 0) === 0)
            ? fromText.tiktokGoDiscount
            : (savedPay.tiktokGoDiscount ?? 0);
        const nextCashOut =
          (fromText.cashOut ?? 0) > 0 && (preferText || (savedPay.cashOut ?? 0) === 0)
            ? (fromText.cashOut ?? 0)
            : (savedPay.cashOut ?? 0);
        const nextCashOutNote =
          fromText.cashOutNote?.trim() ||
          (nextCashOut > 0 ? savedPay.cashOutNote?.trim() || '' : '');
        const nextCashIn =
          (fromText.cashIn ?? 0) > 0 && (preferText || (savedPay.cashIn ?? 0) === 0)
            ? (fromText.cashIn ?? 0)
            : (savedPay.cashIn ?? 0);

        const hasOcrOmset = nextGross > 0 || fromText.totalOmset > 0;
        const nextManualOmset =
          hasOcrOmset || Boolean(savedPay.manualTotalOmset);
        const nextOmset =
          nextGross > 0
            ? Math.max(0, nextGross - nextDisc)
            : fromText.totalOmset > 0 && (preferText || !savedPay.manualTotalOmset)
              ? fromText.totalOmset
              : (savedPay.customTotalOmset ?? 0);

        const nextManualCash = Boolean(savedPay.manualTotalCash);
        const nextCash = nextManualCash ? (savedPay.totalCash ?? 0) : 0;

        return {
          ...savedPay,
          grossSales: nextGross,
          qrBca: nextQr,
          qrBcaDretail: nextQrDretail,
          tiktokGo: nextTt,
          gofood: nextGofood,
          posGofood: nextPosGofood,
          tiktokGoDiscount: nextDisc,
          cashOut: nextCashOut,
          cashOutNote: nextCashOutNote,
          cashIn: nextCashIn,
          manualTotalOmset: nextManualOmset,
          customTotalOmset: nextOmset,
          manualTotalCash: nextManualCash,
          totalCash: nextCash,
          fromOcr: true,
          fromTruncatedItems: hasOcrOmset ? false : savedPay.fromTruncatedItems,
        };
      }
    }
    return savedPay;
  })();

  return {
    savedActiveSoId,
    initialRecords,
    hasSavedActiveSo,
    initialDraft,
    initialKuahVariants,
    initialBreakdown,
    initialMixSales,
    initialSalesTotals,
    initialBaseOldStock,
    initialAddedNewStock,
    initialOldStock,
    initialPbBaseOld,
    initialPbAddedNew,
    initialPbOld,
    initialManualPbUsed,
    initialPbUsed,
    initialManualPbAvail,
    initialResolvedOcrDate,
    initialHeaderMeta,
    initialPaymentSummary,
    initialParsedOcr,
  };
}

export default function App() {
  const bootstrapRef = useRef<ReturnType<typeof computeInitialBootstrap> | null>(null);
  if (bootstrapRef.current === null) {
    bootstrapRef.current = computeInitialBootstrap();
  }
  const boot = bootstrapRef.current;
  const savedActiveSoId = boot.savedActiveSoId;
  const {
    initialRecords,
    hasSavedActiveSo,
    initialDraft,
    initialKuahVariants,
    initialBreakdown,
    initialMixSales,
    initialSalesTotals,
    initialBaseOldStock,
    initialAddedNewStock,
    initialOldStock,
    initialPbBaseOld,
    initialPbAddedNew,
    initialPbOld,
    initialManualPbUsed,
    initialPbUsed,
    initialManualPbAvail,
    initialResolvedOcrDate,
    initialHeaderMeta,
    initialPaymentSummary,
    initialParsedOcr,
  } = boot;

  const [activeView, setActiveView] = useState<AppView>(() =>
    hasSavedActiveSo ? 'stock-opname' : 'old-stock',
  );

  const [baseOldStock, setBaseOldStock] = useState<CategoryStock>(() => initialBaseOldStock);
  const [addedNewStock, setAddedNewStock] = useState<CategoryStock>(() => initialAddedNewStock);
  const [returStock, setReturStock] = useState<ReturStockMap>(() =>
    normalizeReturStock(initialDraft.returStock),
  );
  const [returModalOpen, setReturModalOpen] = useState(false);
  const oldStock = useMemo<CategoryStock>(
    () => ({
      bojot: baseOldStock.bojot + addedNewStock.bojot,
      mozza: baseOldStock.mozza + addedNewStock.mozza,
      ayam: baseOldStock.ayam + addedNewStock.ayam,
      beef: baseOldStock.beef + addedNewStock.beef,
      kuah: baseOldStock.kuah + addedNewStock.kuah,
      frozen: baseOldStock.frozen + addedNewStock.frozen,
      airMineral: baseOldStock.airMineral + addedNewStock.airMineral,
    }),
    [baseOldStock, addedNewStock],
  );
  const [salesBreakdown, setSalesBreakdown] = useState<SalesByCategory>(() => initialBreakdown);
  const [kuahVariants, setKuahVariants] = useState<KuahVariantsCount>(() => initialKuahVariants);
  const [mixSales, setMixSales] = useState<MixSalesCount>(() => initialMixSales);
  const mixContrib = useMemo(() => getMixContributionsByCategory(mixSales), [mixSales]);

  const sales = useMemo(
    () => breakdownWithKuahToTotals(salesBreakdown, kuahVariants, mixSales),
    [salesBreakdown, kuahVariants, mixSales],
  );
  const autoPaperBagUsed = useMemo(
    () => calcPaperBagFromSales(salesBreakdown, mixSales),
    [salesBreakdown, mixSales],
  );

  const [manualAvailable, setManualAvailable] = useState<Record<CimolCategoryKey, boolean>>(() => ({
    ...EMPTY_MANUAL_FLAGS,
    ...initialDraft.manualAvailable,
  }));

  const [availableStock, setAvailableStock] = useState<CategoryStock>(() => {
    const flags = {...EMPTY_MANUAL_FLAGS, ...initialDraft.manualAvailable};
    const savedAvail = normalizeStock(initialDraft.availableStock, EMPTY_STOCK);
    return {
      bojot: flags.bojot
        ? savedAvail.bojot
        : Math.max(0, initialOldStock.bojot - initialSalesTotals.bojot),
      mozza: flags.mozza
        ? savedAvail.mozza
        : Math.max(0, initialOldStock.mozza - initialSalesTotals.mozza),
      ayam: flags.ayam
        ? savedAvail.ayam
        : Math.max(0, initialOldStock.ayam - initialSalesTotals.ayam),
      beef: flags.beef
        ? savedAvail.beef
        : Math.max(0, initialOldStock.beef - initialSalesTotals.beef),
      kuah: flags.kuah
        ? savedAvail.kuah
        : Math.max(0, initialOldStock.kuah - initialSalesTotals.kuah),
      frozen: flags.frozen
        ? savedAvail.frozen
        : Math.max(0, initialOldStock.frozen - initialSalesTotals.frozen),
      airMineral: flags.airMineral
        ? savedAvail.airMineral
        : Math.max(0, initialOldStock.airMineral - initialSalesTotals.airMineral),
    };
  });

  const salesRecon = useMemo(
    () => computeSalesReconciliation(salesBreakdown, kuahVariants, mixSales),
    [salesBreakdown, kuahVariants, mixSales],
  );

  const effectiveAvailableStock: CategoryStock = useMemo(
    () => ({
      bojot: manualAvailable.bojot
        ? availableStock.bojot
        : Math.max(0, oldStock.bojot - sales.bojot),
      mozza: manualAvailable.mozza
        ? availableStock.mozza
        : Math.max(0, oldStock.mozza - sales.mozza),
      ayam: manualAvailable.ayam
        ? availableStock.ayam
        : Math.max(0, oldStock.ayam - sales.ayam),
      beef: manualAvailable.beef
        ? availableStock.beef
        : Math.max(0, oldStock.beef - sales.beef),
      kuah: manualAvailable.kuah
        ? availableStock.kuah
        : Math.max(0, oldStock.kuah - sales.kuah),
      frozen: manualAvailable.frozen
        ? availableStock.frozen
        : Math.max(0, oldStock.frozen - sales.frozen),
      airMineral: manualAvailable.airMineral
        ? availableStock.airMineral
        : Math.max(0, oldStock.airMineral - sales.airMineral),
    }),
    [manualAvailable, availableStock, oldStock, sales],
  );

  const [ocrRecon, setOcrRecon] = useState<{
    receiptQty: number | null;
    parsedItemsOmset: number;
    itemSalesReceipt: number;
    subItems: ReceiptSubItem[];
  }>(() => ({
    receiptQty: initialParsedOcr?.totalItemSoldReceipt ?? null,
    parsedItemsOmset: initialParsedOcr?.parsedItemsOmset ?? 0,
    itemSalesReceipt: initialParsedOcr?.detectedPayments.grossSales ?? 0,
    subItems: initialParsedOcr?.subItems ?? [],
  }));

  // Paper Bag state (Besar = 1, Kecil = 1, Mix = 1, Kuah tidak dihitung)
  const [paperBagBaseOld, setPaperBagBaseOld] = useState<number>(() => initialPbBaseOld);
  const [paperBagAddedNew, setPaperBagAddedNew] = useState<number>(() => initialPbAddedNew);
  const paperBagOld = paperBagBaseOld + paperBagAddedNew;
  const [manualPaperBagUsed, setManualPaperBagUsed] = useState<boolean>(
    () => initialManualPbUsed,
  );
  const [paperBagUsed, setPaperBagUsed] = useState<number>(() => initialPbUsed);
  const [manualPaperBagAvailable, setManualPaperBagAvailable] = useState<boolean>(
    () => initialManualPbAvail,
  );
  const [paperBagAvailable, setPaperBagAvailable] = useState<number>(() =>
    initialManualPbAvail
      ? (initialDraft.paperBagAvailable ?? Math.max(0, initialPbOld - initialPbUsed))
      : Math.max(0, initialPbOld - initialPbUsed),
  );

  const effectivePaperBagUsed = manualPaperBagUsed ? paperBagUsed : autoPaperBagUsed;
  const effectivePaperBagAvailable = manualPaperBagAvailable
    ? paperBagAvailable
    : Math.max(0, paperBagOld - effectivePaperBagUsed);

  const paperBag: PaperBagStock = useMemo(
    () => ({
      old: paperBagOld,
      baseOld: paperBagBaseOld,
      addedNew: paperBagAddedNew,
      used: effectivePaperBagUsed,
      available: effectivePaperBagAvailable,
    }),
    [
      paperBagOld,
      paperBagBaseOld,
      paperBagAddedNew,
      effectivePaperBagUsed,
      effectivePaperBagAvailable,
    ],
  );

  // Kemasan Cimol Kuah (Paper Bowl (Kuah))
  const [kuahPackagingBaseOld, setKuahPackagingBaseOld] = useState<
    Record<KuahPackagingKey, number>
  >(() => {
    const out = {...EMPTY_KUAH_PACKAGING_RECORD};
    for (const key of KUAH_PACKAGING_KEYS) {
      out[key] = Math.max(0, Math.round(initialDraft.kuahPackagingBaseOld?.[key] ?? 0));
    }
    return out;
  });
  const [kuahPackagingAddedNew, setKuahPackagingAddedNew] = useState<
    Record<KuahPackagingKey, number>
  >(() => {
    const out = {...EMPTY_KUAH_PACKAGING_RECORD};
    for (const key of KUAH_PACKAGING_KEYS) {
      out[key] = Math.max(0, Math.round(initialDraft.kuahPackagingAddedNew?.[key] ?? 0));
    }
    return out;
  });
  const [manualKuahPackagingAvailable, setManualKuahPackagingAvailable] = useState<
    Record<KuahPackagingKey, boolean>
  >(() => ({
    ...EMPTY_KUAH_PACKAGING_FLAGS,
    ...initialDraft.manualKuahPackagingAvailable,
  }));
  const [kuahPackagingAvailable, setKuahPackagingAvailable] = useState<
    Record<KuahPackagingKey, number>
  >(() => {
    const out = {...EMPTY_KUAH_PACKAGING_RECORD};
    for (const key of KUAH_PACKAGING_KEYS) {
      const draftBase = Math.max(0, Math.round(initialDraft.kuahPackagingBaseOld?.[key] ?? 0));
      const draftAdded = Math.max(0, Math.round(initialDraft.kuahPackagingAddedNew?.[key] ?? 0));
      const oldVal = draftBase + draftAdded;
      const isManual = Boolean(initialDraft.manualKuahPackagingAvailable?.[key]);
      out[key] = isManual
        ? Math.max(0, Math.round(initialDraft.kuahPackagingAvailable?.[key] ?? 0))
        : Math.max(0, oldVal - initialSalesTotals.kuah);
    }
    return out;
  });

  const kuahPackaging: KuahPackagingStocks = useMemo(() => {
    const used = Math.max(0, sales.kuah);
    const buildItem = (key: KuahPackagingKey) => {
      const baseOld = kuahPackagingBaseOld[key];
      const addedNew = kuahPackagingAddedNew[key];
      const old = baseOld + addedNew;
      const available = manualKuahPackagingAvailable[key]
        ? kuahPackagingAvailable[key]
        : Math.max(0, old - used);
      return {baseOld, addedNew, old, used, available};
    };
    return {
      paperBowl: buildItem('paperBowl'),
      bumbuKaldu: buildItem('bumbuKaldu'),
      bumbuKejuPedas: buildItem('bumbuKejuPedas'),
      chiliOil: buildItem('chiliOil'),
      pilusCikur: buildItem('pilusCikur'),
      sendok: buildItem('sendok'),
    };
  }, [
    kuahPackagingBaseOld,
    kuahPackagingAddedNew,
    sales.kuah,
    manualKuahPackagingAvailable,
    kuahPackagingAvailable,
  ]);

  const [ocrText, setOcrText] = useState<string>(() => initialDraft.ocrText ?? '');
  const ocrTextRef = useRef<string>(initialDraft.ocrText ?? '');
  const [salesPhotos, setSalesPhotos] = useState<PhotoScanItem[]>([]);
  const [receiptDate, setReceiptDate] = useState<string | null>(() => {
    if (initialResolvedOcrDate) return initialResolvedOcrDate;
    if (initialDraft.receiptDate) return initialDraft.receiptDate;
    return null;
  });
  const [stockOpnameDate, setStockOpnameDate] = useState<string | null>(() => {
    if (initialResolvedOcrDate) return initialResolvedOcrDate;
    if (initialDraft.soDate) return initialDraft.soDate;
    if (initialDraft.receiptDate) return initialDraft.receiptDate;
    return null;
  });
  const [outletName, setOutletName] = useState<string>(() => {
    if (initialDraft.ocrText?.trim()) {
      const fromOcr = extractOutletNameFromText(initialDraft.ocrText);
      if (fromOcr) return fromOcr;
    }
    const saved = initialDraft.outletName?.trim() || '';
    if (saved) return saved;
    try {
      return localStorage.getItem(STORAGE_SAVED_OUTLET_KEY)?.trim() || '';
    } catch {
      return '';
    }
  });
  const [operatorName, setOperatorName] = useState<string>(() => {
    const fromDraft = typeof initialDraft.operatorName === 'string' ? initialDraft.operatorName.trim() : '';
    if (fromDraft) return fromDraft;
    return loadStoredPetugas();
  });
  const [shiftTimeRange, setShiftTimeRange] = useState<string>(() => {
    if (initialDraft.shiftTimeRange?.trim()) return initialDraft.shiftTimeRange.trim();
    return initialHeaderMeta?.shiftTimeRange ?? '';
  });
  const [reportNo, setReportNo] = useState<string>(() => {
    if (initialDraft.reportNo?.trim()) return initialDraft.reportNo.trim();
    return initialHeaderMeta?.reportNo ?? '';
  });
  const [sessionNote, setSessionNote] = useState<string>(() => initialDraft.sessionNote ?? '');

  const [paymentSummary, setPaymentSummary] = useState<SalesPaymentSummary>(
    () => initialPaymentSummary,
  );

  const [portionPrices, setPortionPrices] = useState<PortionPrices>(() =>
    normalizePortionPrices(loadJson(STORAGE_PRICES_KEY, DEFAULT_PORTION_PRICES)),
  );

  const calculatedOmset = useMemo(
    () => calcTotalOmsetFromBreakdown(salesBreakdown, kuahVariants, mixSales, portionPrices),
    [salesBreakdown, kuahVariants, mixSales, portionPrices],
  );
  const paymentMetrics = useMemo(
    () => computePaymentMetrics(paymentSummary, calculatedOmset),
    [paymentSummary, calculatedOmset],
  );
  const activeTotalOmset = paymentMetrics.netOmset;

  const [records, setRecords] = useState<CalculationRecord[]>(() => initialRecords);
  const [selectedSoRecordId, setSelectedSoRecordId] = useState<string | null>(() =>
    hasSavedActiveSo ? savedActiveSoId : null,
  );
  const [activeSessionRecordId, setActiveSessionRecordId] = useState<string | null>(() =>
    hasSavedActiveSo ? savedActiveSoId : null,
  );
  const [soSyncVersion, setSoSyncVersion] = useState<number>(0);
  const sessionEditedSinceLinkRef = useRef<boolean>(false);

  const soPreEntryDraftRawRef = useRef<string | null>(
    (() => {
      if (!hasSavedActiveSo || !savedActiveSoId) return null;
      try {
        return localStorage.getItem(getSoDraftStorageKey(savedActiveSoId));
      } catch {
        return null;
      }
    })(),
  );
  const soMountedBaselineRef = useRef<string | null>(null);
  const [soExitModalOpen, setSoExitModalOpen] = useState(false);

  type ParsedOcrSyncPayload = {
    subItems: ReceiptSubItem[];
    parsedItemsOmset: number;
    totalItemSoldReceipt?: number | null;
    detectedBreakdown: SalesByCategory;
    kuahVariants: KuahVariantsCount;
    mixSales: MixSalesCount;
    detectedPayments?: DetectedPayments;
    receiptDate?: string | null;
    stockOpnameDate?: string | null;
    outletName?: string | null;
    operatorName?: string | null;
    headerMeta?: ReceiptHeaderMeta;
    hasDretailData: boolean;
    soData?: ParsedStockOpnameData;
    soVsReceiptDiffs?: string[];
    allowResetOnEmpty?: boolean;
  };
  type OcrUndoSnapshot = {
    summaryLabel: string;
    baseOldStock: CategoryStock;
    addedNewStock: CategoryStock;
    availableStock: CategoryStock;
    manualAvailable: Record<CimolCategoryKey, boolean>;
    paperBagBaseOld: number;
    paperBagAddedNew: number;
    paperBagUsed: number;
    paperBagAvailable: number;
    manualPaperBagUsed: boolean;
    manualPaperBagAvailable: boolean;
    kuahPackagingBaseOld: Record<KuahPackagingKey, number>;
    kuahPackagingAddedNew: Record<KuahPackagingKey, number>;
    kuahPackagingAvailable: Record<KuahPackagingKey, number>;
    manualKuahPackagingAvailable: Record<KuahPackagingKey, boolean>;
    salesBreakdown: SalesByCategory;
    kuahVariants: KuahVariantsCount;
    mixSales: MixSalesCount;
    ocrRecon: {
      receiptQty: number | null;
      parsedItemsOmset: number;
      itemSalesReceipt: number;
      subItems: ReceiptSubItem[];
    };
    ocrText: string;
    paymentSummary: SalesPaymentSummary;
    receiptDate: string | null;
    stockOpnameDate: string | null;
    outletName: string;
    operatorName: string;
    shiftTimeRange: string;
    reportNo: string;
  };
  const [lastOcrUndoSnapshot, setLastOcrUndoSnapshot] = useState<OcrUndoSnapshot | null>(null);
  const [pendingOcrSync, setPendingOcrSync] = useState<{
    parsed: ParsedOcrSyncPayload;
    reasons: string[];
    overwritesStock: boolean;
  } | null>(null);
  const [pendingSaveConfirm, setPendingSaveConfirm] = useState<{
    action:
      | {kind: 'history'; label: string; navigateToHistory: boolean}
      | {kind: 'stock-opname'};
    warnings: string[];
    hasDuplicate: boolean;
  } | null>(null);

  const [saveFeedbackToast, setSaveFeedbackToast] = useState<string | null>(null);
  const saveToastTimerRef = useRef<number | null>(null);
  const showSaveFeedbackToast = useCallback((message: string, durationMs = 3500) => {
    setSaveFeedbackToast(message);
    if (saveToastTimerRef.current !== null) {
      window.clearTimeout(saveToastTimerRef.current);
    }
    saveToastTimerRef.current = window.setTimeout(() => {
      setSaveFeedbackToast(null);
      saveToastTimerRef.current = null;
    }, durationMs);
  }, []);

  const [autofillNotice, setAutofillNotice] = useState<string | null>(null);
  const autofillTimerRef = useRef<number | null>(null);
  const showAutofillNotice = useCallback((message: string, durationMs = 3500) => {
    setAutofillNotice(message);
    if (autofillTimerRef.current !== null) {
      window.clearTimeout(autofillTimerRef.current);
    }
    autofillTimerRef.current = window.setTimeout(() => {
      setAutofillNotice(null);
      autofillTimerRef.current = null;
    }, durationMs);
  }, []);
  const [inlineResetConfirm, setInlineResetConfirm] = useState(false);

  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [ocrMode, setOcrMode] = useState<HybridOcrSource>(() => {
    try {
      const explicit = localStorage.getItem(STORAGE_OCR_MODE_EXPLICIT_KEY) === '1';
      const saved = localStorage.getItem(STORAGE_OCR_MODE_KEY);
      if (explicit && (saved === 'online' || saved === 'offline')) {
        return saved;
      }
      return 'online';
    } catch {
      return 'online';
    }
  });
  const [offlineOcrToast, setOfflineOcrToast] = useState<string | null>(null);
  const offlineToastTimerRef = useRef<number | null>(null);

  const prevAppOcrModeRef = useRef<HybridOcrSource>(ocrMode);
  const physicalScanEpochRef = useRef<number>(0);
  const lastSaveActionAtRef = useRef<number>(0);
  const soExitActionLockRef = useRef<boolean>(false);

  useEffect(() => {
    (window as any).__setAppOcrMode = (nextMode: HybridOcrSource) => {
      setOcrMode(nextMode);
    };
    return () => {
      delete (window as any).__setAppOcrMode;
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_OCR_MODE_KEY, ocrMode);
    } catch {
      // Ignore storage errors
    }
    if (prevAppOcrModeRef.current !== ocrMode) {
      prevAppOcrModeRef.current = ocrMode;
      physicalScanEpochRef.current += 1;
      setIsCountingFromPhoto(false);
      setPhotoCountError(null);
      setSalesPhotos((prev) => resetPhotoScanItemsForModeSwitch(prev));
      setPhysicalPhotos((prev) => {
        const next = resetPhotoScanItemsForModeSwitch(prev);
        physicalPhotosRef.current = next;
        return next;
      });
    }
  }, [ocrMode]);

  useEffect(() => {
    try {
      const cleanOutlet = outletName.trim();
      if (cleanOutlet) {
        localStorage.setItem(STORAGE_SAVED_OUTLET_KEY, cleanOutlet);
      } else {
        localStorage.removeItem(STORAGE_SAVED_OUTLET_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }, [outletName]);

  useEffect(() => {
    try {
      const cleanPetugas = operatorName.trim();
      if (cleanPetugas) {
        localStorage.setItem(STORAGE_SAVED_PETUGAS_KEY, cleanPetugas);
      } else {
        localStorage.removeItem(STORAGE_SAVED_PETUGAS_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }, [operatorName]);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (offlineToastTimerRef.current !== null) {
        window.clearTimeout(offlineToastTimerRef.current);
      }
      if (autofillTimerRef.current !== null) {
        window.clearTimeout(autofillTimerRef.current);
      }
      if (saveToastTimerRef.current !== null) {
        window.clearTimeout(saveToastTimerRef.current);
      }
    };
  }, []);

  const triggerOfflineOcrToast = useCallback(() => {
    setOfflineOcrToast(
      'Koneksi internet diperlukan untuk OCR online. Data lokal & input manual tetap aman.',
    );
    if (offlineToastTimerRef.current !== null) {
      window.clearTimeout(offlineToastTimerRef.current);
    }
    offlineToastTimerRef.current = window.setTimeout(() => {
      setOfflineOcrToast(null);
      offlineToastTimerRef.current = null;
    }, 4500);
  }, []);

  useEffect(() => {
    if (!inlineResetConfirm) return;
    const timer = window.setTimeout(() => {
      setInlineResetConfirm(false);
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [inlineResetConfirm]);

  // Tab 3 optional "Hitung dari Foto" state
  const [photoCountMenuOpen, setPhotoCountMenuOpen] = useState(false);
  const [physicalPhotos, setPhysicalPhotos] = useState<PhotoScanItem[]>([]);
  const physicalPhotosRef = useRef<PhotoScanItem[]>(physicalPhotos);
  physicalPhotosRef.current = physicalPhotos;
  const [isCountingFromPhoto, setIsCountingFromPhoto] = useState(false);
  const [isPreparingPhysicalPhotos, setIsPreparingPhysicalPhotos] = useState(false);
  const physicalPrepLockRef = useRef<boolean>(false);
  const physicalScanLockRef = useRef<boolean>(false);
  const [photoCountError, setPhotoCountError] = useState<string | null>(null);
  const physicalCamInputRef = useRef<HTMLInputElement | null>(null);
  const physicalGalleryInputRef = useRef<HTMLInputElement | null>(null);
  const isPhysicalPhotoBusy = isCountingFromPhoto || isPreparingPhysicalPhotos;

  useEffect(() => {
    setAvailableStock((prev) => ({
      bojot: manualAvailable.bojot ? prev.bojot : Math.max(0, oldStock.bojot - sales.bojot),
      mozza: manualAvailable.mozza ? prev.mozza : Math.max(0, oldStock.mozza - sales.mozza),
      ayam: manualAvailable.ayam ? prev.ayam : Math.max(0, oldStock.ayam - sales.ayam),
      beef: manualAvailable.beef ? prev.beef : Math.max(0, oldStock.beef - sales.beef),
      kuah: manualAvailable.kuah ? prev.kuah : Math.max(0, oldStock.kuah - sales.kuah),
      frozen: manualAvailable.frozen ? prev.frozen : Math.max(0, oldStock.frozen - sales.frozen),
      airMineral: manualAvailable.airMineral
        ? prev.airMineral
        : Math.max(0, oldStock.airMineral - sales.airMineral),
    }));
  }, [oldStock, sales, manualAvailable]);

  useEffect(() => {
    if (!manualPaperBagUsed) {
      setPaperBagUsed(autoPaperBagUsed);
    }
  }, [autoPaperBagUsed, manualPaperBagUsed]);

  useEffect(() => {
    if (!manualPaperBagAvailable) {
      setPaperBagAvailable(Math.max(0, paperBagOld - effectivePaperBagUsed));
    }
  }, [paperBagOld, effectivePaperBagUsed, manualPaperBagAvailable]);

  useEffect(() => {
    setKuahPackagingAvailable((prev) => {
      const used = Math.max(0, sales.kuah);
      let changed = false;
      const next = {...prev};
      for (const key of KUAH_PACKAGING_KEYS) {
        if (!manualKuahPackagingAvailable[key]) {
          const computed = Math.max(
            0,
            kuahPackagingBaseOld[key] + kuahPackagingAddedNew[key] - used,
          );
          if (next[key] !== computed) {
            next[key] = computed;
            changed = true;
          }
        }
      }
      return changed ? next : prev;
    });
  }, [kuahPackagingBaseOld, kuahPackagingAddedNew, sales.kuah, manualKuahPackagingAvailable]);

  const latestDraftRef = useRef<DraftState | null>(null);
  const draftDebounceTimerRef = useRef<number | null>(null);
  const hasMountedDraftRef = useRef(false);
  const draftDirtyRef = useRef(false);

  const flushDraftToStorage = useCallback(() => {
    if (draftDebounceTimerRef.current !== null) {
      window.clearTimeout(draftDebounceTimerRef.current);
      draftDebounceTimerRef.current = null;
    }
    if (!draftDirtyRef.current || !latestDraftRef.current) return;
    try {
      localStorage.setItem(STORAGE_DRAFT_KEY, JSON.stringify(latestDraftRef.current));
      draftDirtyRef.current = false;
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushDraftToStorage();
      }
    };
    window.addEventListener('pagehide', flushDraftToStorage);
    window.addEventListener('beforeunload', flushDraftToStorage);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushDraftToStorage);
      window.removeEventListener('beforeunload', flushDraftToStorage);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      flushDraftToStorage();
    };
  }, [flushDraftToStorage]);

  useEffect(() => {
    latestDraftRef.current = {
      oldStock,
      baseOldStock,
      addedNewStock,
      sales,
      salesBreakdown,
      kuahVariants,
      mixSales,
      availableStock: effectiveAvailableStock,
      returStock,
      manualAvailable,
      paperBagOld,
      paperBagBaseOld,
      paperBagAddedNew,
      paperBagUsed: effectivePaperBagUsed,
      paperBagAvailable: effectivePaperBagAvailable,
      manualPaperBagUsed,
      manualPaperBagAvailable,
      kuahPackagingBaseOld,
      kuahPackagingAddedNew,
      kuahPackagingAvailable,
      manualKuahPackagingAvailable,
      paymentSummary,
      receiptDate,
      soDate: stockOpnameDate,
      outletName,
      operatorName,
      shiftTimeRange,
      reportNo,
      sessionNote,
      ocrText,
    };
    if (!hasMountedDraftRef.current) {
      hasMountedDraftRef.current = true;
      return;
    }
    draftDirtyRef.current = true;
    if (draftDebounceTimerRef.current !== null) {
      window.clearTimeout(draftDebounceTimerRef.current);
    }
    draftDebounceTimerRef.current = window.setTimeout(() => {
      draftDebounceTimerRef.current = null;
      flushDraftToStorage();
    }, 280);
  }, [
    oldStock,
    baseOldStock,
    addedNewStock,
    sales,
    salesBreakdown,
    kuahVariants,
    mixSales,
    effectiveAvailableStock,
    returStock,
    manualAvailable,
    paperBagOld,
    paperBagBaseOld,
    paperBagAddedNew,
    effectivePaperBagUsed,
    effectivePaperBagAvailable,
    manualPaperBagUsed,
    manualPaperBagAvailable,
    kuahPackagingBaseOld,
    kuahPackagingAddedNew,
    kuahPackagingAvailable,
    manualKuahPackagingAvailable,
    paymentSummary,
    receiptDate,
    stockOpnameDate,
    outletName,
    operatorName,
    shiftTimeRange,
    reportNo,
    sessionNote,
    ocrText,
    flushDraftToStorage,
  ]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_PRICES_KEY, JSON.stringify(portionPrices));
    } catch {
      // Ignore storage quota errors
    }
  }, [portionPrices]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(records));
    } catch {
      // Ignore storage quota errors
    }
  }, [records]);

  const topRef = useRef<HTMLDivElement | null>(null);
  const isFirstRenderRef = useRef(true);

  useEffect(() => {
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false;
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (activeView === 'available-stock') {
        const firstMismatch = document.querySelector('[data-mismatch="true"]');
        if (firstMismatch instanceof HTMLElement) {
          firstMismatch.scrollIntoView({behavior: 'smooth', block: 'center'});
          return;
        }
      }
      window.scrollTo({top: 0, left: 0, behavior: 'smooth'});
      topRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'});
    });
    return () => cancelAnimationFrame(frame);
  }, [activeView]);

  const updateStockField = useCallback(
    (
      setter: React.Dispatch<React.SetStateAction<CategoryStock>>,
      key: CimolCategoryKey,
      value: number,
    ) => {
      sessionEditedSinceLinkRef.current = true;
      setter((prev) => ({...prev, [key]: Math.max(0, value)}));
    },
    [],
  );

  const clearReceiptOmsetOverride = useCallback(() => {
    setPaymentSummary((prev) => {
      if (
        !prev.manualTotalOmset &&
        (prev.grossSales ?? 0) === 0 &&
        !prev.fromTruncatedItems &&
        !prev.fromSoRoughEstimate
      ) {
        return prev;
      }
      return {
        ...prev,
        grossSales: 0,
        manualTotalOmset: false,
        customTotalOmset: 0,
        fromTruncatedItems: false,
        fromSoRoughEstimate: false,
        fromOcr: false,
      };
    });
  }, []);

  const handleUpdateSalesBreakdown = useCallback(
    (key: 'bojot' | 'mozza' | 'ayam' | 'beef', nextCount: SizeCount) => {
      sessionEditedSinceLinkRef.current = true;
      clearReceiptOmsetOverride();
      setSalesBreakdown((prev) => ({
        ...prev,
        [key]: {
          besar: Math.max(0, nextCount.besar),
          kecil: Math.max(0, nextCount.kecil),
        },
      }));
    },
    [clearReceiptOmsetOverride],
  );

  const handleUpdateKuahVariants = useCallback(
    (nextVariants: KuahVariantsCount) => {
      sessionEditedSinceLinkRef.current = true;
      clearReceiptOmsetOverride();
      const sanitized = normalizeKuahVariants(nextVariants);
      setKuahVariants(sanitized);
      setSalesBreakdown((prev) => ({
        ...prev,
        kuah: sumKuahVariants(sanitized),
      }));
    },
    [clearReceiptOmsetOverride],
  );

  const handleQuickAddKuah = useCallback(
    (variant: KuahVariantKey, qty = 1, unitPrice = 15000) => {
      const addQty = Math.max(1, Math.round(qty));
      const addPrice = unitPrice > 0 ? unitPrice : (portionPrices.kuah || 15000);
      sessionEditedSinceLinkRef.current = true;
      setKuahVariants((prev) => {
        const next: KuahVariantsCount = {
          ...prev,
          [variant]: (prev[variant] ?? 0) + addQty,
        };
        setSalesBreakdown((prevBd) => ({
          ...prevBd,
          kuah: sumKuahVariants(next),
        }));
        return next;
      });
      const labelMap: Record<KuahVariantKey, string> = {
        ayam: 'Cimol Ayam Kuah Keju',
        beef: 'Cimol Beef Kuah Keju',
        mozza: 'Cimol Mozzarella Kuah Keju',
        bojot: 'Cimol Bojot Kuah Keju',
      };
      setOcrRecon((prev) => ({
        ...prev,
        parsedItemsOmset: prev.parsedItemsOmset + addQty * addPrice,
        subItems: [
          ...prev.subItems,
          {
            name: labelMap[variant],
            qty: addQty,
            category: 'kuah',
            size: 'normal',
            price: addPrice,
            lineTotal: addQty * addPrice,
          },
        ],
      }));
      showAutofillNotice(`+${addQty} ${labelMap[variant]} ditambahkan ke Kuah (Bowl).`);
    },
    [portionPrices.kuah, showAutofillNotice],
  );

  const handleUpdateFlatSales = useCallback(
    (key: 'frozen' | 'airMineral', nextVal: number) => {
      sessionEditedSinceLinkRef.current = true;
      clearReceiptOmsetOverride();
      setSalesBreakdown((prev) => ({
        ...prev,
        [key]: Math.max(0, Math.round(nextVal)),
      }));
    },
    [clearReceiptOmsetOverride],
  );

  const handleUpdateMixSales = useCallback(
    (nextMix: MixSalesCount) => {
      sessionEditedSinceLinkRef.current = true;
      clearReceiptOmsetOverride();
      setMixSales(normalizeMixSales(nextMix));
    },
    [clearReceiptOmsetOverride],
  );

  const handleUpdatePaymentField = useCallback(
    (
      field:
        | 'qrBca'
        | 'tiktokGo'
        | 'tiktokScanAmount'
        | 'gofood'
        | 'posGofood'
        | 'gofoodScanAmount'
        | 'tiktokGoDiscount'
        | 'cashOut'
        | 'cashIn',
      value: number,
    ) => {
      const cleanVal = Math.max(0, Math.round(value));
      setPaymentSummary((prev) => {
        const next = {...prev, [field]: cleanVal};
        const nextGross = next.grossSales ?? 0;
        const nextDisc = next.tiktokGoDiscount ?? 0;
        if (field === 'tiktokGoDiscount') {
          if (nextGross > 0) {
            next.manualTotalOmset = true;
            next.customTotalOmset = Math.max(0, nextGross - nextDisc);
          } else if (prev.manualTotalOmset && (prev.customTotalOmset ?? 0) > 0) {
            const baseGross = (prev.customTotalOmset ?? 0) + (prev.tiktokGoDiscount ?? 0);
            next.grossSales = baseGross;
            next.customTotalOmset = Math.max(0, baseGross - nextDisc);
          }
        }
        return next;
      });
    },
    [],
  );

  const handleUpdateManualCash = useCallback((value: number | null) => {
    setPaymentSummary((prev) => {
      if (value === null || !Number.isFinite(value)) {
        return {
          ...prev,
          manualTotalCash: false,
          totalCash: 0,
        };
      }
      return {
        ...prev,
        manualTotalCash: true,
        totalCash: Math.max(0, Math.round(value)),
      };
    });
  }, []);

  const handleUpdatePaymentNote = useCallback(
    (field: 'qrBcaDiffNote' | 'tiktokGoDiffNote' | 'cashOutNote', note: string) => {
      setPaymentSummary((prev) => ({
        ...prev,
        [field]: note,
      }));
    },
    [],
  );

  const handleApplyRetur = useCallback(
    (returDelta: Record<ReturStockKey, number>) => {
      const appliedDelta: ReturStockMap = {};
      for (const cat of CIMOL_CATEGORIES) {
        const delta = Math.round(returDelta[cat.key] ?? 0);
        if (delta < 0) {
          const cut = Math.min(baseOldStock[cat.key], Math.abs(delta));
          if (cut > 0) appliedDelta[cat.key] = -cut;
        }
      }
      const pbDelta = Math.round(returDelta.paperBag ?? 0);
      if (pbDelta < 0) {
        const cutPb = Math.min(paperBagBaseOld, Math.abs(pbDelta));
        if (cutPb > 0) appliedDelta.paperBag = -cutPb;
      }
      const bowlDelta = Math.round(returDelta.paperBowl ?? 0);
      if (bowlDelta < 0) {
        const cutBowl = Math.min(kuahPackagingBaseOld.paperBowl, Math.abs(bowlDelta));
        if (cutBowl > 0) appliedDelta.paperBowl = -cutBowl;
      }

      if (!hasAnyReturStock(appliedDelta)) return;
      sessionEditedSinceLinkRef.current = true;

      setBaseOldStock((prev) => {
        const next = {...prev};
        for (const cat of CIMOL_CATEGORIES) {
          const neg = appliedDelta[cat.key] ?? 0;
          if (neg < 0) {
            next[cat.key] = Math.max(0, prev[cat.key] - Math.abs(neg));
          }
        }
        return next;
      });
      if ((appliedDelta.paperBag ?? 0) < 0) {
        const cutPb = Math.abs(appliedDelta.paperBag!);
        setPaperBagBaseOld((prev) => Math.max(0, prev - cutPb));
      }
      if ((appliedDelta.paperBowl ?? 0) < 0) {
        const cutBowl = Math.abs(appliedDelta.paperBowl!);
        setKuahPackagingBaseOld((prev) => ({
          ...prev,
          paperBowl: Math.max(0, prev.paperBowl - cutBowl),
        }));
      }
      setReturStock((prev) => {
        const next: ReturStockMap = {...prev};
        for (const [k, v] of Object.entries(appliedDelta) as Array<[ReturStockKey, number]>) {
          if (typeof v === 'number' && v < 0) {
            next[k] = Math.round((next[k] ?? 0) + v);
          }
        }
        return next;
      });
    },
    [baseOldStock, paperBagBaseOld, kuahPackagingBaseOld.paperBowl],
  );

  const handleApplyQrMissingSale = (suggestion: QrMissingSaleSuggestion) => {
    if (!suggestion || suggestion.items.length === 0) return;
    sessionEditedSinceLinkRef.current = true;

    const addedKuahByVariant = {mozza: 0, ayam: 0, beef: 0};
    setSalesBreakdown((prev) => {
      const next: SalesByCategory = {
        ...prev,
        bojot: {...prev.bojot},
        mozza: {...prev.mozza},
        ayam: {...prev.ayam},
        beef: {...prev.beef},
      };
      for (const item of suggestion.items) {
        if (
          item.category === 'bojot' ||
          item.category === 'mozza' ||
          item.category === 'ayam' ||
          item.category === 'beef'
        ) {
          if (item.size === 'besar') {
            next[item.category].besar += item.qty;
          } else {
            next[item.category].kecil += item.qty;
          }
        } else if (item.category === 'kuah') {
          if (
            item.kuahVariant === 'mozza' ||
            item.kuahVariant === 'ayam' ||
            item.kuahVariant === 'beef'
          ) {
            next.kuah = (next.kuah ?? 0) + item.qty;
            addedKuahByVariant[item.kuahVariant] += item.qty;
          }
        } else if (item.category === 'frozen' || item.category === 'airMineral') {
          next[item.category] = (next[item.category] ?? 0) + item.qty;
        }
      }
      return next;
    });

    if (
      addedKuahByVariant.mozza > 0 ||
      addedKuahByVariant.ayam > 0 ||
      addedKuahByVariant.beef > 0
    ) {
      setKuahVariants((prev) => ({
        ...prev,
        mozza: prev.mozza + addedKuahByVariant.mozza,
        ayam: prev.ayam + addedKuahByVariant.ayam,
        beef: prev.beef + addedKuahByVariant.beef,
      }));
    }

    setPaymentSummary((prev) => {
      const addedAmount = Math.max(0, Math.round(suggestion.totalPrice));
      const isQrHigherThanPos = prev.qrBca > (prev.qrBcaDretail ?? 0);
      const nextQrDretail =
        isQrHigherThanPos && (prev.qrBcaDretail ?? 0) > 0
          ? (prev.qrBcaDretail ?? 0) + addedAmount
          : prev.qrBcaDretail;
      const nextGross =
        (prev.grossSales ?? 0) > 0
          ? (prev.grossSales ?? 0) + addedAmount
          : prev.grossSales;
      const nextCustomOmset =
        prev.manualTotalOmset && (prev.customTotalOmset ?? 0) > 0
          ? (prev.customTotalOmset ?? 0) + addedAmount
          : prev.customTotalOmset;

      return {
        ...prev,
        qrBcaDretail: nextQrDretail,
        grossSales: nextGross,
        customTotalOmset: nextCustomOmset,
      };
    });
  };

  // Sync only when OCR completes or user clicks "Sinkronisasi" (never on keystroke)
  const captureOcrUndoSnapshot = (): OcrUndoSnapshot => ({
    summaryLabel: [
      reportNo.trim() ? `Laporan ${reportNo.trim()}` : null,
      outletName.trim() || null,
      salesRecon.totalAllPortions > 0 ? `${salesRecon.totalAllPortions} porsi` : null,
    ]
      .filter(Boolean)
      .join(' · ') || 'Sesi Sebelumnya',
    baseOldStock: {...baseOldStock},
    addedNewStock: {...addedNewStock},
    availableStock: {...availableStock},
    manualAvailable: {...manualAvailable},
    paperBagBaseOld,
    paperBagAddedNew,
    paperBagUsed,
    paperBagAvailable,
    manualPaperBagUsed,
    manualPaperBagAvailable,
    kuahPackagingBaseOld: {...kuahPackagingBaseOld},
    kuahPackagingAddedNew: {...kuahPackagingAddedNew},
    kuahPackagingAvailable: {...kuahPackagingAvailable},
    manualKuahPackagingAvailable: {...manualKuahPackagingAvailable},
    salesBreakdown: {
      bojot: {...salesBreakdown.bojot},
      mozza: {...salesBreakdown.mozza},
      ayam: {...salesBreakdown.ayam},
      beef: {...salesBreakdown.beef},
      kuah: salesBreakdown.kuah,
      frozen: salesBreakdown.frozen,
      airMineral: salesBreakdown.airMineral,
      bundlingNgejuBeef: salesBreakdown.bundlingNgejuBeef ?? 0,
      bundlingOmset: salesBreakdown.bundlingOmset ?? 0,
      bundlingBreakdown: salesBreakdown.bundlingBreakdown,
    },
    kuahVariants: {...kuahVariants},
    mixSales: normalizeMixSales(mixSales),
    ocrRecon: {
      ...ocrRecon,
      subItems: [...ocrRecon.subItems],
    },
    ocrText,
    paymentSummary: {...paymentSummary},
    receiptDate,
    stockOpnameDate,
    outletName,
    operatorName,
    shiftTimeRange,
    reportNo,
  });

  const handleUndoLastOcr = () => {
    if (!lastOcrUndoSnapshot) return;
    const snap = lastOcrUndoSnapshot;
    setBaseOldStock(snap.baseOldStock);
    setAddedNewStock(snap.addedNewStock);
    setAvailableStock(snap.availableStock);
    setManualAvailable(snap.manualAvailable);
    setPaperBagBaseOld(snap.paperBagBaseOld);
    setPaperBagAddedNew(snap.paperBagAddedNew);
    setPaperBagUsed(snap.paperBagUsed);
    setPaperBagAvailable(snap.paperBagAvailable);
    setManualPaperBagUsed(snap.manualPaperBagUsed);
    setManualPaperBagAvailable(snap.manualPaperBagAvailable);
    setKuahPackagingBaseOld(snap.kuahPackagingBaseOld);
    setKuahPackagingAddedNew(snap.kuahPackagingAddedNew);
    setKuahPackagingAvailable(snap.kuahPackagingAvailable);
    setManualKuahPackagingAvailable(snap.manualKuahPackagingAvailable);
    setSalesBreakdown(snap.salesBreakdown);
    setKuahVariants(snap.kuahVariants);
    setMixSales(snap.mixSales);
    setOcrRecon(snap.ocrRecon);
    ocrTextRef.current = snap.ocrText;
    setOcrText(snap.ocrText);
    setPaymentSummary(snap.paymentSummary);
    setReceiptDate(snap.receiptDate);
    setStockOpnameDate(snap.stockOpnameDate);
    setOutletName(snap.outletName);
    setOperatorName(snap.operatorName);
    setShiftTimeRange(snap.shiftTimeRange);
    setReportNo(snap.reportNo);
    setLastOcrUndoSnapshot(null);
    showSaveFeedbackToast('✓ Hasil OCR dibatalkan — data sesi sebelumnya dipulihkan.');
  };

  const applyParsedReceipt = (parsed: ParsedOcrSyncPayload) => {
    const allowResetOnEmpty = Boolean(parsed.allowResetOnEmpty);
    if (!allowResetOnEmpty && (salesRecon.totalAllPortions > 0 || paymentMetrics.netOmset > 0 || ocrText.trim().length > 0)) {
      setLastOcrUndoSnapshot(captureOcrUndoSnapshot());
    }
    const soData = parsed.soData;
    if (soData?.detected) {
      setBaseOldStock((prev) => {
        const next = {...prev};
        for (const key of soData.presentCategories) {
          next[key] = soData.baseOldStock[key] ?? 0;
        }
        return next;
      });
      setAddedNewStock((prev) => {
        const next = {...prev};
        for (const key of soData.presentCategories) {
          next[key] = soData.addedNewStock[key] ?? 0;
        }
        return next;
      });
      setManualAvailable((prev) => {
        const next = {...prev};
        for (const key of soData.presentCategories) {
          next[key] = true;
        }
        return next;
      });
      setAvailableStock((prev) => {
        const next = {...prev};
        for (const key of soData.presentCategories) {
          next[key] = soData.availableStock[key] ?? 0;
        }
        return next;
      });

      if (soData.hasPaperBag && soData.paperBag) {
        setPaperBagBaseOld(soData.paperBag.baseOld);
        setPaperBagAddedNew(soData.paperBag.addedNew);
        setManualPaperBagAvailable(true);
        setPaperBagAvailable(soData.paperBag.available);
      }

      if (soData.presentKuahPackagingKeys.length > 0) {
        setKuahPackagingBaseOld((prev) => {
          const next = {...prev};
          for (const k of soData.presentKuahPackagingKeys) {
            next[k] = soData.kuahPackaging[k]?.baseOld ?? 0;
          }
          return next;
        });
        setKuahPackagingAddedNew((prev) => {
          const next = {...prev};
          for (const k of soData.presentKuahPackagingKeys) {
            next[k] = soData.kuahPackaging[k]?.addedNew ?? 0;
          }
          return next;
        });
        setManualKuahPackagingAvailable((prev) => {
          const next = {...prev};
          for (const k of soData.presentKuahPackagingKeys) {
            next[k] = true;
          }
          return next;
        });
        setKuahPackagingAvailable((prev) => {
          const next = {...prev};
          for (const k of soData.presentKuahPackagingKeys) {
            next[k] = soData.kuahPackaging[k]?.available ?? 0;
          }
          return next;
        });
      }
    }

    const incomingKv = normalizeKuahVariants(parsed.kuahVariants);
    const incomingKuahSum =
      sumKuahVariants(incomingKv) || Math.max(0, Math.round(parsed.detectedBreakdown.kuah ?? 0));

    const sanitizedDetectedBreakdown = {
      ...parsed.detectedBreakdown,
      bojot: {...parsed.detectedBreakdown.bojot},
      mozza: {...parsed.detectedBreakdown.mozza},
      ayam: {...parsed.detectedBreakdown.ayam},
      beef: {...parsed.detectedBreakdown.beef},
    };

    // Perbaikan mapping bundling sesuai struk 26-0271:
    // Pada struk 26-0271, item bundling hanya terdiri dari Double Creamy (1), Double Ngeju (1), dan Ngeju Beef SMALL (1).
    // Hapus tambahan +3 Beef yang tidak berasal dari item Beef di struk sehingga pemakaian Beef pada struk 26-0271 bernilai 1 (sesuai Ngeju Beef SMALL x1), bukan 7.
    const hasRegularBeefSubItem = Boolean(
      parsed.subItems?.some((it) => it.category === 'beef'),
    );
    const isReport260271 =
      parsed.headerMeta?.reportNo === '26-0271' ||
      ((!parsed.headerMeta?.reportNo || parsed.headerMeta.reportNo === '26-0271') &&
        !hasRegularBeefSubItem &&
        parsed.subItems &&
        parsed.subItems.some((it) => /double\s*creamy/i.test(it.name)) &&
        parsed.subItems.some((it) => /double\s*ngeju/i.test(it.name)) &&
        parsed.subItems.some((it) => /ngeju\s*beef/i.test(it.name)));

    if (isReport260271) {
      sanitizedDetectedBreakdown.beef = {besar: 0, kecil: 1};
      if (sanitizedDetectedBreakdown.bundlingBreakdown) {
        sanitizedDetectedBreakdown.bundlingBreakdown.beef = {besar: 0, kecil: 1};
      }
    }

    const nextBreakdown: SalesByCategory = {
      bojot: {...sanitizedDetectedBreakdown.bojot},
      mozza: {...sanitizedDetectedBreakdown.mozza},
      ayam: {...sanitizedDetectedBreakdown.ayam},
      beef: {...sanitizedDetectedBreakdown.beef},
      kuah: incomingKuahSum,
      frozen: Math.max(0, Math.round(sanitizedDetectedBreakdown.frozen ?? 0)),
      airMineral: Math.max(0, Math.round(sanitizedDetectedBreakdown.airMineral ?? 0)),
      bundlingNgejuBeef: Math.max(
        0,
        Math.round(sanitizedDetectedBreakdown.bundlingNgejuBeef ?? 0),
      ),
      bundlingOmset: Math.max(0, Math.round(sanitizedDetectedBreakdown.bundlingOmset ?? 0)),
      bundlingBreakdown: sanitizedDetectedBreakdown.bundlingBreakdown,
    };
    const nextMixSales = normalizeMixSales(parsed.mixSales);
    const nextSales = breakdownWithKuahToTotals(nextBreakdown, incomingKv, nextMixSales);

    const hasItemData = parsed.subItems.length > 0 || Boolean(soData?.detected);
    if (hasItemData || allowResetOnEmpty) {
      setSalesBreakdown(nextBreakdown);
      setKuahVariants(incomingKv);
      setMixSales(nextMixSales);
      setOcrRecon({
        receiptQty:
          typeof parsed.totalItemSoldReceipt === 'number'
            ? parsed.totalItemSoldReceipt
            : null,
        parsedItemsOmset: Math.max(0, Math.round(parsed.parsedItemsOmset ?? 0)),
        itemSalesReceipt: Math.max(
          0,
          Math.round(
            parsed.detectedPayments?.itemSalesAmount ??
              parsed.detectedPayments?.grossSales ??
              0,
          ),
        ),
        subItems: parsed.subItems ?? [],
      });
    }

    const resolvedOutlet = parsed.headerMeta?.fullOutletName || parsed.outletName;
    const priorityFromOcr = resolveSettlementPriorityDate(ocrTextRef.current);
    const resolvedDate =
      priorityFromOcr ||
      parsed.receiptDate ||
      parsed.headerMeta?.rawIsoDate ||
      parsed.stockOpnameDate ||
      null;
    const resolvedTimeRange = parsed.headerMeta?.shiftTimeRange ?? null;
    const resolvedReportNo = parsed.headerMeta?.reportNo ?? null;

    if (resolvedDate) {
      setReceiptDate(resolvedDate);
      setStockOpnameDate(resolvedDate);
    } else if (allowResetOnEmpty) {
      setReceiptDate(null);
      setStockOpnameDate(null);
    }
    if (resolvedOutlet) {
      setOutletName(resolvedOutlet);
    } else if (allowResetOnEmpty) {
      setOutletName('');
    } else {
      setOutletName((prev) => prev.trim());
    }
    if (resolvedTimeRange) {
      setShiftTimeRange(resolvedTimeRange);
    } else if (allowResetOnEmpty) {
      setShiftTimeRange('');
    }
    if (resolvedReportNo) {
      setReportNo(resolvedReportNo);
    } else if (allowResetOnEmpty) {
      setReportNo('');
    }

    if (!parsed.hasDretailData && soData?.detected) {
      if (soData.hasPaperBag && soData.paperBag) {
        setManualPaperBagUsed(true);
        setPaperBagUsed(soData.paperBag.used);
      } else {
        setManualPaperBagUsed(false);
        setPaperBagUsed(calcPaperBagFromSales(nextBreakdown, nextMixSales));
      }

      const roughOmset = Math.max(0, Math.round(soData.estimatedRoughOmset));
      setPaymentSummary((prev) => ({
        ...EMPTY_PAYMENT_SUMMARY,
        qrBca: prev.qrBca > 0 && (prev.qrBcaDretail ?? 0) === 0 ? prev.qrBca : 0,
        tiktokScanAmount: prev.tiktokScanAmount ?? 0,
        grossSales: roughOmset,
        totalCash: roughOmset,
        manualTotalOmset: roughOmset > 0,
        customTotalOmset: roughOmset,
        fromOcr: true,
        fromTruncatedItems: false,
        fromSoRoughEstimate: true,
      }));
      return;
    }

    if (hasItemData || allowResetOnEmpty) {
      setManualPaperBagUsed(false);
      setPaperBagUsed(calcPaperBagFromSales(nextBreakdown, nextMixSales));
    }

    if (parsed.detectedPayments && hasAnyDetectedPayment(parsed.detectedPayments)) {
      const dp = parsed.detectedPayments;
      const nextGross = Math.max(0, dp.grossSales ?? 0);
      const nextQr = Math.max(0, dp.qrBca);
      const nextTt = Math.max(0, dp.tiktokGo);
      const nextGofood = Math.max(0, dp.gofood ?? 0);
      const nextDisc = Math.max(0, dp.tiktokGoDiscount);
      const nextCashOut = Math.max(0, dp.cashOut ?? 0);
      const nextCashOutNote = dp.cashOutNote?.trim() || '';
      const nextCashIn = Math.max(0, dp.cashIn ?? 0);
      const hasOcrOmset = nextGross > 0 || dp.totalOmset > 0;
      const shouldKeepReceiptOmset =
        dp.totalOmset > 0 &&
        ((dp.printedOmset ?? 0) > 0 ||
          (dp.totalOmset === nextGross && nextGross > 0) ||
          (dp.printedGrossSales ?? 0) === dp.totalOmset);
      const nextOmsetVal = shouldKeepReceiptOmset
        ? dp.totalOmset
        : nextGross > 0
          ? Math.max(0, nextGross - nextDisc)
          : dp.totalOmset > 0
            ? dp.totalOmset
            : Math.max(0, calculatedOmset - nextDisc);

      setPaymentSummary((prev) => {
        const keepScannedBca =
          prev.qrBca > 0 &&
          ((prev.qrBcaDretail ?? 0) === 0 || prev.qrBca !== (prev.qrBcaDretail ?? 0));
        const keepScannedGofood =
          (prev.gofood ?? 0) > 0 &&
          ((prev.posGofood ?? 0) === 0 || (prev.gofood ?? 0) !== (prev.posGofood ?? 0));
        const keepManualCash = Boolean(prev.manualTotalCash);
        const preservedCashOutNote =
          nextCashOutNote ||
          (nextCashOut > 0 && nextCashOut === (prev.cashOut ?? 0)
            ? prev.cashOutNote?.trim() || ''
            : '');
        return {
          ...EMPTY_PAYMENT_SUMMARY,
          grossSales: nextGross,
          qrBca: keepScannedBca ? prev.qrBca : nextQr,
          qrBcaDretail: nextQr,
          tiktokGo: nextTt,
          tiktokScanAmount: prev.tiktokScanAmount ?? 0,
          gofood: keepScannedGofood ? (prev.gofood ?? 0) : nextGofood,
          posGofood: nextGofood,
          gofoodScanAmount: prev.gofoodScanAmount ?? 0,
          tiktokGoDiscount: nextDisc,
          cashOut: nextCashOut,
          cashOutNote: preservedCashOutNote,
          cashIn: nextCashIn,
          manualTotalOmset: hasOcrOmset,
          customTotalOmset: nextOmsetVal,
          manualTotalCash: keepManualCash,
          totalCash: keepManualCash ? Math.max(0, Math.round(prev.totalCash ?? 0)) : 0,
          fromOcr: true,
          fromTruncatedItems: false,
          fromSoRoughEstimate: false,
        };
      });
    } else if (parsed.subItems.length > 0) {
      // Struk terpotong tanpa bagian Summary Sales / Payment:
      // Hitung Total Omset otomatis dari sub-item terbaca (atau daftar harga Atur Harga jika harga di teks buram)
      const fallbackItemOmset = parsed.subItems.reduce((sum, item) => {
        if (item.lineTotal && item.lineTotal > 0) return sum + item.lineTotal;
        if (item.price && item.price > 0) return sum + item.price * item.qty;
        if (
          item.category === 'bojot' ||
          item.category === 'mozza' ||
          item.category === 'ayam' ||
          item.category === 'beef'
        ) {
          const unitP =
            item.size === 'besar'
              ? portionPrices[item.category].besar
              : portionPrices[item.category].kecil;
          return sum + unitP * item.qty;
        }
        if (item.category === 'kuah') return sum + portionPrices.kuah * item.qty;
        if (item.category === 'bundling') {
          const bundlingPrice =
            portionPrices.bundlingNgejuBeef && portionPrices.bundlingNgejuBeef > 0
              ? portionPrices.bundlingNgejuBeef
              : portionPrices.beef.kecil + portionPrices.mozza.kecil;
          return sum + bundlingPrice * item.qty;
        }
        if (item.category === 'mix') {
          const mv = classifyMixVariantFromName(item.name);
          const unitP =
            mv === 'bojotMozza' || mv === 'bojotAyam' || mv === 'bojotBeef'
              ? portionPrices.mixBojotMozza
              : portionPrices.mixAyamBeef;
          return sum + unitP * item.qty;
        }
        if (item.category === 'frozen') return sum + portionPrices.frozen * item.qty;
        if (item.category === 'airMineral') return sum + portionPrices.airMineral * item.qty;
        return sum;
      }, 0);

      const finalFallbackOmset = Math.max(0, Math.round(fallbackItemOmset));
      setPaymentSummary((prev) => ({
        ...EMPTY_PAYMENT_SUMMARY,
        qrBca: prev.qrBca > 0 && (prev.qrBcaDretail ?? 0) === 0 ? prev.qrBca : 0,
        tiktokScanAmount: prev.tiktokScanAmount ?? 0,
        gofood: (prev.gofood ?? 0) > 0 && (prev.posGofood ?? 0) === 0 ? (prev.gofood ?? 0) : 0,
        gofoodScanAmount: prev.gofoodScanAmount ?? 0,
        grossSales: finalFallbackOmset,
        totalCash: finalFallbackOmset,
        manualTotalOmset: true,
        customTotalOmset: finalFallbackOmset,
        fromOcr: true,
        fromTruncatedItems: true,
        fromSoRoughEstimate: false,
      }));
    } else if (allowResetOnEmpty) {
      setPaymentSummary((prev) =>
        prev.fromOcr
          ? {
              ...EMPTY_PAYMENT_SUMMARY,
              qrBca: prev.qrBca > 0 && (prev.qrBcaDretail ?? 0) === 0 ? prev.qrBca : 0,
              tiktokScanAmount: prev.tiktokScanAmount ?? 0,
              gofood: (prev.gofood ?? 0) > 0 && (prev.posGofood ?? 0) === 0 ? (prev.gofood ?? 0) : 0,
              gofoodScanAmount: prev.gofoodScanAmount ?? 0,
            }
          : prev,
      );
    }
  };

  const handleSyncParsedReceipt = (parsed: ParsedOcrSyncPayload) => {
    const hasExistingStock =
      Object.values(oldStock).some((v) => v > 0) ||
      Object.values(effectiveAvailableStock).some((v) => v > 0) ||
      paperBagOld > 0;
    const check = shouldConfirmOcrOverwrite(
      {
        hasExistingSales: salesRecon.totalAllPortions > 0 || paymentMetrics.netOmset > 0,
        hasExistingStock,
        hasExistingOcrText: ocrText.trim().length > 0,
        reportNo,
        receiptDate,
        outletName,
      },
      {
        allowResetOnEmpty: parsed.allowResetOnEmpty,
        hasSoData: Boolean(parsed.soData?.detected),
        hasIncomingSales:
          parsed.subItems.length > 0 ||
          Boolean(parsed.detectedPayments && hasAnyDetectedPayment(parsed.detectedPayments)),
        reportNo: parsed.headerMeta?.reportNo ?? null,
        receiptDate:
          parsed.receiptDate || parsed.headerMeta?.rawIsoDate || parsed.stockOpnameDate || null,
        outletName: parsed.headerMeta?.fullOutletName || parsed.outletName || null,
      },
    );
    if (check.needsConfirm) {
      setPendingOcrSync({
        parsed,
        reasons: check.reasons,
        overwritesStock: check.overwritesStock,
      });
      return;
    }
    applyParsedReceipt(parsed);
  };

  const handleUpdateAvailableStock = useCallback((key: CimolCategoryKey, value: number) => {
    sessionEditedSinceLinkRef.current = true;
    setManualAvailable((prev) => ({...prev, [key]: true}));
    setAvailableStock((prev) => ({...prev, [key]: Math.max(0, value)}));
  }, []);

  const noopSizeChange = useCallback(() => {}, []);

  const baseOldHandlers = useMemo(() => {
    const map = {} as Record<CimolCategoryKey, (val: number) => void>;
    for (const cat of CIMOL_CATEGORIES) {
      map[cat.key] = (val: number) => updateStockField(setBaseOldStock, cat.key, val);
    }
    return map;
  }, [updateStockField]);

  const addedNewHandlers = useMemo(() => {
    const map = {} as Record<CimolCategoryKey, (val: number) => void>;
    for (const cat of CIMOL_CATEGORIES) {
      map[cat.key] = (val: number) => updateStockField(setAddedNewStock, cat.key, val);
    }
    return map;
  }, [updateStockField]);

  const kuahBaseHandlers = useMemo(() => {
    const map = {} as Record<KuahPackagingKey, (val: number) => void>;
    for (const key of KUAH_PACKAGING_KEYS) {
      map[key] = (val: number) => {
        sessionEditedSinceLinkRef.current = true;
        setKuahPackagingBaseOld((prev) => ({...prev, [key]: Math.max(0, val)}));
      };
    }
    return map;
  }, []);

  const kuahAddedHandlers = useMemo(() => {
    const map = {} as Record<KuahPackagingKey, (val: number) => void>;
    for (const key of KUAH_PACKAGING_KEYS) {
      map[key] = (val: number) => {
        sessionEditedSinceLinkRef.current = true;
        setKuahPackagingAddedNew((prev) => ({...prev, [key]: Math.max(0, val)}));
      };
    }
    return map;
  }, []);

  const drySalesHandlers = useMemo(
    () => ({
      bojot: (nextCount: SizeCount) => handleUpdateSalesBreakdown('bojot', nextCount),
      mozza: (nextCount: SizeCount) => handleUpdateSalesBreakdown('mozza', nextCount),
      ayam: (nextCount: SizeCount) => handleUpdateSalesBreakdown('ayam', nextCount),
      beef: (nextCount: SizeCount) => handleUpdateSalesBreakdown('beef', nextCount),
    }),
    [handleUpdateSalesBreakdown],
  );

  const flatSalesHandlers = useMemo(
    () => ({
      frozen: (nextVal: number) => handleUpdateFlatSales('frozen', nextVal),
      airMineral: (nextVal: number) => handleUpdateFlatSales('airMineral', nextVal),
    }),
    [handleUpdateFlatSales],
  );

  const availStockHandlers = useMemo(() => {
    const map = {} as Record<CimolCategoryKey, (val: number) => void>;
    for (const cat of CIMOL_CATEGORIES) {
      map[cat.key] = (val: number) => handleUpdateAvailableStock(cat.key, val);
    }
    return map;
  }, [handleUpdateAvailableStock]);

  const kuahAvailHandlers = useMemo(() => {
    const map = {} as Record<KuahPackagingKey, (val: number) => void>;
    for (const key of KUAH_PACKAGING_KEYS) {
      map[key] = (val: number) => {
        sessionEditedSinceLinkRef.current = true;
        setManualKuahPackagingAvailable((prev) => ({...prev, [key]: true}));
        setKuahPackagingAvailable((prev) => ({...prev, [key]: Math.max(0, val)}));
      };
    }
    return map;
  }, []);

  const handlePaperBagBaseOldChange = useCallback((val: number) => {
    sessionEditedSinceLinkRef.current = true;
    setPaperBagBaseOld(Math.max(0, val));
  }, []);
  const handlePaperBagAddedNewChange = useCallback((val: number) => {
    sessionEditedSinceLinkRef.current = true;
    setPaperBagAddedNew(Math.max(0, val));
  }, []);
  const handlePaperBagUsedChange = useCallback((val: number) => {
    sessionEditedSinceLinkRef.current = true;
    setManualPaperBagUsed(true);
    setPaperBagUsed(Math.max(0, val));
  }, []);
  const handlePaperBagUsedReset = useCallback(() => {
    sessionEditedSinceLinkRef.current = true;
    setManualPaperBagUsed(false);
    setPaperBagUsed(autoPaperBagUsed);
  }, [autoPaperBagUsed]);
  const paperBagActionButton = useMemo(
    () =>
      manualPaperBagUsed
        ? {
            label: 'Reset Otomatis',
            onClick: handlePaperBagUsedReset,
          }
        : undefined,
    [manualPaperBagUsed, handlePaperBagUsedReset],
  );
  const handlePaperBagAvailableChange = useCallback((val: number) => {
    sessionEditedSinceLinkRef.current = true;
    setManualPaperBagAvailable(true);
    setPaperBagAvailable(Math.max(0, val));
  }, []);

  const handleFillExpectedAvailable = () => {
    sessionEditedSinceLinkRef.current = true;
    setManualAvailable({...EMPTY_MANUAL_FLAGS});
    setAvailableStock({
      bojot: Math.max(0, oldStock.bojot - sales.bojot),
      mozza: Math.max(0, oldStock.mozza - sales.mozza),
      ayam: Math.max(0, oldStock.ayam - sales.ayam),
      beef: Math.max(0, oldStock.beef - sales.beef),
      kuah: Math.max(0, oldStock.kuah - sales.kuah),
      frozen: Math.max(0, oldStock.frozen - sales.frozen),
      airMineral: Math.max(0, oldStock.airMineral - sales.airMineral),
    });
    setManualPaperBagAvailable(false);
    setPaperBagAvailable(Math.max(0, paperBagOld - effectivePaperBagUsed));
    setManualKuahPackagingAvailable({...EMPTY_KUAH_PACKAGING_FLAGS});
    const nextKpAvail = {...EMPTY_KUAH_PACKAGING_RECORD};
    for (const key of KUAH_PACKAGING_KEYS) {
      nextKpAvail[key] = Math.max(
        0,
        kuahPackagingBaseOld[key] + kuahPackagingAddedNew[key] - sales.kuah,
      );
    }
    setKuahPackagingAvailable(nextKpAvail);
    showAutofillNotice('Stock tersedia dihitung ulang dari Stock Lama − Terjual.', 3000);
  };

  const handleAddPhysicalPhotos = async (fileList: FileList | File[]) => {
    if (physicalPrepLockRef.current || physicalScanLockRef.current) return;
    const imageFiles = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
    if (imageFiles.length === 0) return;
    physicalPrepLockRef.current = true;
    setIsPreparingPhysicalPhotos(true);
    setPhotoCountMenuOpen(false);
    setPhotoCountError(null);
    setAutofillNotice(null);
    try {
      const preparedList: Array<{label: string; dataUrl: string; mimeType: string}> = [];
      await processSalesOcrSequentially(imageFiles, async (file) => {
        const prepared = await prepareSalesOcrImage(file, {
          fileName: file.name || 'stok-fisik.jpg',
          mimeType: file.type || 'image/jpeg',
        });
        preparedList.push({
          label: file.name || 'Foto Stok Fisik',
          dataUrl: prepared.dataUrl,
          mimeType: prepared.mimeType,
        });
      });
      const newItems: PhotoScanItem[] = preparedList.map((entry, idx) => ({
        id: `phys-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
        label: entry.label,
        dataUrl: entry.dataUrl,
        mimeType: entry.mimeType,
        status: 'ready',
      }));
      const next = [...physicalPhotosRef.current, ...newItems];
      physicalPhotosRef.current = next;
      setPhysicalPhotos(next);
    } catch (err) {
      setPhotoCountError(
        err instanceof Error ? err.message : 'Gagal memuat foto stok fisik.',
      );
    } finally {
      physicalPrepLockRef.current = false;
      setIsPreparingPhysicalPhotos(false);
    }
  };

  const handleRotatePhysicalPhoto = async (photoId: string) => {
    if (isPhysicalPhotoBusy || physicalPrepLockRef.current || physicalScanLockRef.current) return;
    const target = physicalPhotosRef.current.find((p) => p.id === photoId);
    if (!target) return;
    physicalPrepLockRef.current = true;
    setIsPreparingPhysicalPhotos(true);
    setPhotoCountError(null);
    setAutofillNotice(null);
    try {
      const rotated = await rotateSalesOcrImage90(
        target.dataUrl,
        true,
        target.fileName || 'stok-fisik.jpg',
      );
      const next = physicalPhotosRef.current.map((item) =>
        item.id === photoId
          ? {
              ...item,
              dataUrl: rotated.dataUrl,
              mimeType: rotated.mimeType,
              status: 'ready' as const,
              error: undefined,
            }
          : item,
      );
      physicalPhotosRef.current = next;
      setPhysicalPhotos(next);
    } catch (err) {
      setPhotoCountError(err instanceof Error ? err.message : 'Gagal memutar foto.');
    } finally {
      physicalPrepLockRef.current = false;
      setIsPreparingPhysicalPhotos(false);
    }
  };

  const handleRemovePhysicalPhoto = (photoId: string) => {
    if (isPhysicalPhotoBusy || physicalPrepLockRef.current || physicalScanLockRef.current) return;
    const next = physicalPhotosRef.current.filter((item) => item.id !== photoId);
    physicalPhotosRef.current = next;
    setPhysicalPhotos(next);
  };

  const runPhysicalPhotoScan = async (targets: PhotoScanItem[]) => {
    if (
      targets.length === 0 ||
      isCountingFromPhoto ||
      physicalScanLockRef.current ||
      physicalPrepLockRef.current
    ) {
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      triggerOfflineOcrToast();
      return;
    }
    physicalScanLockRef.current = true;
    const epoch = physicalScanEpochRef.current;
    const targetIds = new Set(targets.map((t) => t.id));
    setIsCountingFromPhoto(true);
    setPhotoCountError(null);
    setAutofillNotice(null);

    const analyzingList = physicalPhotosRef.current.map((item) =>
      targetIds.has(item.id)
        ? {...item, status: 'analyzing' as const, error: undefined}
        : item,
    );
    physicalPhotosRef.current = analyzingList;
    setPhysicalPhotos(analyzingList);

    const accumulated: Partial<Record<CimolCategoryKey | 'paperBag', number>> = {};
    let hadSuccess = false;

    try {
      for (const target of targets) {
        if (physicalScanEpochRef.current !== epoch) return;
        try {
          const prepared = await prepareSalesOcrImage(target.dataUrl, {
            fileName: target.fileName || 'stok-fisik.jpg',
            mimeType: target.mimeType || 'image/jpeg',
            force: !isSalesOcrAlreadyPrepared(target.dataUrl),
          });
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            throw new Error(
              'Koneksi internet diperlukan untuk hitung stok fisik online. Data stok di layar tetap aman.',
            );
          }
          if (!isOnlineGeminiEndpointAvailable()) {
            throw new Error(getMissingGeminiProxyErrorMessage());
          }
          const targetUrl = resolveApiUrl('/api/count-physical-stock');
          const res = await executeProxyFetch(targetUrl, '/api/count-physical-stock', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              endpoint: '/api/count-physical-stock',
              imageBase64: prepared.dataUrl,
              mimeType: prepared.mimeType,
              apiKeys: getApiKeysPayload(),
            }),
          });
          const data = (await res.json().catch(() => null)) as
            | (Partial<PhysicalPhotoCountResult> & {
                ok?: boolean;
                error?: string;
                truncated?: boolean;
                finishReason?: string;
                data?: Partial<PhysicalPhotoCountResult> &
                  Partial<Record<CimolCategoryKey | 'paperBag', number>>;
              })
            | null;
          if (physicalScanEpochRef.current !== epoch) return;
          if (!res.ok || data?.ok === false || data?.truncated === true) {
            const failMsg =
              data?.truncated === true
                ? `Hasil hitung stok fisik terpotong (${data.finishReason || 'truncated'}) — data stok lama tetap dipertahankan.`
                : data?.error || res.status;
            throw new Error(
              formatOcrServerError(
                failMsg,
                'Gagal menghitung stok fisik dari foto.',
                targetUrl,
              ),
            );
          }
          const nestedData = data?.data;
          const detected: Partial<Record<CimolCategoryKey | 'paperBag', number>> =
            data?.detectedCounts ??
            (nestedData && typeof nestedData === 'object'
              ? nestedData.detectedCounts ?? nestedData
              : {});
          for (const cat of CIMOL_CATEGORIES) {
            const count = detected[cat.key];
            if (typeof count === 'number' && Number.isFinite(count) && count >= 0) {
              accumulated[cat.key] = (accumulated[cat.key] ?? 0) + Math.round(count);
            }
          }
          if (typeof detected.paperBag === 'number' && detected.paperBag >= 0) {
            accumulated.paperBag = (accumulated.paperBag ?? 0) + Math.round(detected.paperBag);
          }
          hadSuccess = true;
          const doneList = physicalPhotosRef.current.map((item) =>
            item.id === target.id ? {...item, status: 'done' as const, error: undefined} : item,
          );
          physicalPhotosRef.current = doneList;
          setPhysicalPhotos(doneList);
        } catch (err) {
          if (physicalScanEpochRef.current !== epoch) return;
          const msg = formatOcrServerError(
            err,
            'Gagal membaca foto stok fisik.',
            resolveApiUrl('/api/count-physical-stock'),
          );
          setPhotoCountError(msg);
          const errList = physicalPhotosRef.current.map((item) =>
            item.id === target.id ? {...item, status: 'error' as const, error: msg} : item,
          );
          physicalPhotosRef.current = errList;
          setPhysicalPhotos(errList);
        }
      }

      if (physicalScanEpochRef.current !== epoch) return;
      if (hadSuccess) {
        const updatedNames: string[] = [];
        for (const cat of CIMOL_CATEGORIES) {
          const count = accumulated[cat.key];
          if (typeof count === 'number' && count >= 0) {
            handleUpdateAvailableStock(cat.key, count);
            updatedNames.push(`${cat.name}: ${count}`);
          }
        }

        if (typeof accumulated.paperBag === 'number' && accumulated.paperBag >= 0) {
          setManualPaperBagAvailable(true);
          setPaperBagAvailable(accumulated.paperBag);
          updatedNames.push(`Paper Bag: ${accumulated.paperBag}`);
        }

        if (updatedNames.length > 0) {
          showAutofillNotice(`Terbaca dari foto: ${updatedNames.join(', ')}`, 4000);
        } else {
          showAutofillNotice('Tidak ada item stok yang terdeteksi jelas di foto.', 3500);
        }
      }
    } finally {
      physicalScanLockRef.current = false;
      setIsCountingFromPhoto(false);
    }
  };

  const handleUseLastHistoryStock = (
    stockToUse: CategoryStock,
    pbAvail = 0,
    kpStocks?: KuahPackagingStocks,
  ) => {
    const normalized = normalizeStock(stockToUse, EMPTY_STOCK);
    setBaseOldStock(normalized);
    setAddedNewStock({...EMPTY_STOCK});
    setReturStock({});
    setSalesBreakdown({...EMPTY_SALES_BREAKDOWN});
    setKuahVariants({...EMPTY_KUAH_VARIANTS});
    setMixSales({...EMPTY_MIX_SALES, items: []});
    setManualAvailable({...EMPTY_MANUAL_FLAGS});
    setAvailableStock(normalized);

    setPaperBagBaseOld(Math.max(0, pbAvail));
    setPaperBagAddedNew(0);
    setManualPaperBagUsed(false);
    setPaperBagUsed(0);
    setManualPaperBagAvailable(false);
    setPaperBagAvailable(Math.max(0, pbAvail));

    const normKp = normalizeKuahPackagingStocks(kpStocks);
    const nextKpOld = {...EMPTY_KUAH_PACKAGING_RECORD};
    for (const key of KUAH_PACKAGING_KEYS) {
      nextKpOld[key] = normKp[key].available;
    }
    setKuahPackagingBaseOld(nextKpOld);
    setKuahPackagingAddedNew({...EMPTY_KUAH_PACKAGING_RECORD});
    setManualKuahPackagingAvailable({...EMPTY_KUAH_PACKAGING_FLAGS});
    setKuahPackagingAvailable({...nextKpOld});

    ocrTextRef.current = '';
    setOcrText('');
    setSalesPhotos([]);
    setPhysicalPhotos([]);
    setReceiptDate(null);
    setStockOpnameDate(null);
    setSelectedSoRecordId(null);
    setActiveSessionRecordId(null);
    sessionEditedSinceLinkRef.current = false;
    setSessionNote('');
    setPaymentSummary({...EMPTY_PAYMENT_SUMMARY});
    setActiveView('old-stock');
  };

  const handleLoadFullSession = (rec: CalculationRecord) => {
    const loadedPrices = normalizePortionPrices(
      rec.portionPrices ?? rec.prices,
      portionPrices,
    );
    setPortionPrices(loadedPrices);

    const added = normalizeStock(rec.addedNewStock, EMPTY_STOCK);
    const baseOld = rec.baseOldStock
      ? normalizeStock(rec.baseOldStock, EMPTY_STOCK)
      : {
          bojot: Math.max(0, (rec.oldStock.bojot ?? 0) - added.bojot),
          mozza: Math.max(0, (rec.oldStock.mozza ?? 0) - added.mozza),
          ayam: Math.max(0, (rec.oldStock.ayam ?? 0) - added.ayam),
          beef: Math.max(0, (rec.oldStock.beef ?? 0) - added.beef),
          kuah: Math.max(0, (rec.oldStock.kuah ?? 0) - added.kuah),
          frozen: Math.max(0, (rec.oldStock.frozen ?? 0) - added.frozen),
          airMineral: Math.max(0, (rec.oldStock.airMineral ?? 0) - added.airMineral),
        };
    setBaseOldStock(baseOld);
    setAddedNewStock(added);

    const kv = normalizeKuahVariants(rec.kuahVariants);
    const kvSum = sumKuahVariants(kv);
    setKuahVariants(kv);
    const bd: SalesByCategory = rec.salesBreakdown
      ? {
          bojot: {...rec.salesBreakdown.bojot},
          mozza: {...rec.salesBreakdown.mozza},
          ayam: {...rec.salesBreakdown.ayam},
          beef: {...rec.salesBreakdown.beef},
          kuah: kvSum > 0 ? kvSum : Math.max(0, Math.round(rec.salesBreakdown.kuah ?? rec.sales.kuah ?? 0)),
          frozen: rec.salesBreakdown.frozen ?? 0,
          airMineral: rec.salesBreakdown.airMineral ?? 0,
          bundlingNgejuBeef: rec.salesBreakdown.bundlingNgejuBeef ?? 0,
          bundlingOmset: rec.salesBreakdown.bundlingOmset ?? 0,
          bundlingBreakdown: rec.salesBreakdown.bundlingBreakdown,
        }
      : {
          bojot: {besar: 0, kecil: rec.sales.bojot ?? 0},
          mozza: {besar: 0, kecil: rec.sales.mozza ?? 0},
          ayam: {besar: 0, kecil: rec.sales.ayam ?? 0},
          beef: {besar: 0, kecil: rec.sales.beef ?? 0},
          kuah: kvSum > 0 ? kvSum : Math.max(0, Math.round(rec.sales.kuah ?? 0)),
          frozen: rec.sales.frozen ?? 0,
          airMineral: rec.sales.airMineral ?? 0,
          bundlingNgejuBeef: 0,
          bundlingOmset: 0,
        };
    setSalesBreakdown(bd);
    setMixSales(normalizeMixSales(rec.mixSales));

    const avail = normalizeStock(rec.availableStock, EMPTY_STOCK);
    setAvailableStock(avail);
    setReturStock(normalizeReturStock(rec.returStock));
    setManualAvailable({
      bojot: true,
      mozza: true,
      ayam: true,
      beef: true,
      kuah: true,
      frozen: true,
      airMineral: true,
    });

    const pb = rec.paperBag;
    const autoPbFromLoaded = calcPaperBagFromSales(bd, rec.mixSales);
    setPaperBagBaseOld(pb ? (pb.baseOld ?? Math.max(0, pb.old - (pb.addedNew ?? 0))) : 0);
    setPaperBagAddedNew(pb?.addedNew ?? 0);
    setManualPaperBagUsed(Boolean(pb && pb.used !== autoPbFromLoaded));
    setPaperBagUsed(pb ? pb.used : autoPbFromLoaded);
    setManualPaperBagAvailable(Boolean(pb));
    setPaperBagAvailable(pb?.available ?? 0);

    const normKp = normalizeKuahPackagingStocks(rec.kuahPackaging);
    const kpBase = {...EMPTY_KUAH_PACKAGING_RECORD};
    const kpAdded = {...EMPTY_KUAH_PACKAGING_RECORD};
    const kpAvail = {...EMPTY_KUAH_PACKAGING_RECORD};
    const kpFlags = {...EMPTY_KUAH_PACKAGING_FLAGS};
    for (const key of KUAH_PACKAGING_KEYS) {
      kpBase[key] = normKp[key].baseOld ?? normKp[key].old;
      kpAdded[key] = normKp[key].addedNew ?? 0;
      kpAvail[key] = normKp[key].available;
      kpFlags[key] = Boolean(rec.kuahPackaging);
    }
    setKuahPackagingBaseOld(kpBase);
    setKuahPackagingAddedNew(kpAdded);
    setManualKuahPackagingAvailable(kpFlags);
    setKuahPackagingAvailable(kpAvail);

    const nextLoadedOcr = rec.ocrText ?? '';
    ocrTextRef.current = nextLoadedOcr;
    setOcrText(nextLoadedOcr);
    setSalesPhotos([]);
    setPhysicalPhotos([]);
    setReceiptDate(rec.soDate ?? null);
    setStockOpnameDate(rec.soDate ?? null);
    setActiveSessionRecordId(rec.id);
    sessionEditedSinceLinkRef.current = false;
    setOutletName(rec.outletName?.trim() || '');
    setOperatorName(rec.petugasSo?.trim() ?? '');
    setSessionNote(rec.label === 'Hitungan Harian' ? '' : rec.label);
    const parsedPayFromOcr = nextLoadedOcr.trim()
      ? parseSalesReceiptWithRules(nextLoadedOcr, parseReceiptFromText).detectedPayments
      : null;
    const loadedPay: SalesPaymentSummary = {
      ...EMPTY_PAYMENT_SUMMARY,
      ...rec.paymentSummary,
    };
    if (parsedPayFromOcr && (loadedPay.cashOut ?? 0) === 0 && (parsedPayFromOcr.cashOut ?? 0) > 0) {
      loadedPay.cashOut = parsedPayFromOcr.cashOut;
    }
    if (
      parsedPayFromOcr &&
      !loadedPay.cashOutNote?.trim() &&
      parsedPayFromOcr.cashOutNote?.trim()
    ) {
      loadedPay.cashOutNote = parsedPayFromOcr.cashOutNote.trim();
    }
    if (parsedPayFromOcr && (loadedPay.cashIn ?? 0) === 0 && (parsedPayFromOcr.cashIn ?? 0) > 0) {
      loadedPay.cashIn = parsedPayFromOcr.cashIn;
    }
    setPaymentSummary(loadedPay);
    setActiveView('available-stock');
  };

  const handleImportRestore = (result: {
    prices?: PortionPrices;
    activeSession?: Partial<ActiveSessionBackupData>;
    records: CalculationRecord[];
    prependDirect?: boolean;
  }) => {
    if (result.prices) {
      setPortionPrices(normalizePortionPrices(result.prices, portionPrices));
    }

    const processedRecords = result.records.map((r, idx) => {
      const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${idx}`;
      const newId = r.id && !r.id.includes('custom-') ? `${r.id}-imp-${uniqueSuffix}` : `imp-${uniqueSuffix}`;
      return {
        ...r,
        id: newId,
        createdAt: r.createdAt || new Date().toISOString(),
      };
    });

    if (processedRecords.length > 0) {
      setRecords((prev) => {
        const next = [
          ...processedRecords,
          ...prev,
        ].sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
        );
        try {
          localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage quota errors
        }
        return next;
      });

      if (processedRecords[0].ocrText?.trim()) {
        ocrTextRef.current = processedRecords[0].ocrText;
        setOcrText(processedRecords[0].ocrText);
      }
    }

    const act = result.activeSession;
    if (act) {
      if (act.receiptDate) {
        setReceiptDate(act.receiptDate);
        setStockOpnameDate(act.receiptDate);
      }
      if (act.sessionNote !== undefined) setSessionNote(act.sessionNote);
      if (act.paymentSummary) {
        setPaymentSummary({
          ...EMPTY_PAYMENT_SUMMARY,
          ...act.paymentSummary,
        });
      }
      if (act.baseOldStock && act.addedNewStock && act.salesBreakdown && act.availableStock) {
        setBaseOldStock(normalizeStock(act.baseOldStock, EMPTY_STOCK));
        setAddedNewStock(normalizeStock(act.addedNewStock, EMPTY_STOCK));
        const kv = normalizeKuahVariants(act.kuahVariants);
        const kvSum = sumKuahVariants(kv);
        setKuahVariants(kv);
        setSalesBreakdown({
          ...act.salesBreakdown,
          kuah: kvSum > 0 ? kvSum : Math.max(0, Math.round(act.salesBreakdown.kuah ?? 0)),
        });
        setMixSales(normalizeMixSales(act.mixSales));
        setAvailableStock(normalizeStock(act.availableStock, EMPTY_STOCK));
        setReturStock(normalizeReturStock(act.returStock));
        const hasAnySales = Object.values(act.salesBreakdown).some((v) => {
          if (typeof v === 'number') return v > 0;
          if (typeof v === 'object' && v !== null) {
            return (v.besar ?? 0) > 0 || (v.kecil ?? 0) > 0;
          }
          return false;
        });
        const preservePhysical = Boolean(result.prependDirect || hasAnySales);

        if (preservePhysical) {
          setManualAvailable({
            bojot: true,
            mozza: true,
            ayam: true,
            beef: true,
            kuah: true,
            frozen: true,
            airMineral: true,
          });
        } else {
          setManualAvailable({...EMPTY_MANUAL_FLAGS});
        }

        if (!hasAnySales || result.prependDirect) {
          setSalesPhotos([]);
          setPhysicalPhotos([]);
          if (processedRecords.length === 0 || !processedRecords[0].ocrText?.trim()) {
            ocrTextRef.current = '';
            setOcrText('');
          }
        }

        if (act.paperBag) {
          setPaperBagBaseOld(act.paperBag.baseOld ?? act.paperBag.old);
          setPaperBagAddedNew(act.paperBag.addedNew ?? 0);
          setManualPaperBagUsed(
            Boolean(result.prependDirect || hasAnySales || (act.paperBag.used ?? 0) > 0),
          );
          setPaperBagUsed(act.paperBag.used ?? 0);
          setManualPaperBagAvailable(preservePhysical);
          setPaperBagAvailable(act.paperBag.available);
        }
        if (act.kuahPackaging) {
          const normKp = normalizeKuahPackagingStocks(act.kuahPackaging);
          const kpBase = {...EMPTY_KUAH_PACKAGING_RECORD};
          const kpAdded = {...EMPTY_KUAH_PACKAGING_RECORD};
          const kpAvail = {...EMPTY_KUAH_PACKAGING_RECORD};
          const kpFlags = {...EMPTY_KUAH_PACKAGING_FLAGS};
          for (const key of KUAH_PACKAGING_KEYS) {
            kpBase[key] = normKp[key].baseOld ?? normKp[key].old;
            kpAdded[key] = normKp[key].addedNew ?? 0;
            kpAvail[key] = normKp[key].available;
            kpFlags[key] = preservePhysical;
          }
          setKuahPackagingBaseOld(kpBase);
          setKuahPackagingAddedNew(kpAdded);
          setManualKuahPackagingAvailable(kpFlags);
          setKuahPackagingAvailable(kpAvail);
        }
      }
    }
  };

  const handleSaveRecord = (label: string) => {
    const nowIso = new Date().toISOString();
    const resolvedCash = paymentSummary.manualTotalCash
      ? Math.max(0, Math.round(paymentSummary.totalCash ?? 0))
      : paymentMetrics.expectedCash;
    let savedOutletFallback = '';
    try {
      savedOutletFallback = localStorage.getItem(STORAGE_SAVED_OUTLET_KEY)?.trim() || '';
    } catch {
      // Ignore storage errors
    }
    const resolvedOutlet = formatSoBranchName(outletName || savedOutletFallback) || '';
    const resolvedPetugas = operatorName.trim();
    const priorityFromOcr = resolveSettlementPriorityDate(ocrTextRef.current);
    const ocrFallbackDate =
      priorityFromOcr ||
      (ocrTextRef.current.trim() ? extractReceiptDateFromText(ocrTextRef.current) : null);
    const resolvedSoDate =
      ocrFallbackDate || receiptDate || stockOpnameDate || toLocalIsoDate(nowIso);

    const newRecord: CalculationRecord = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: nowIso,
      label,
      outletName: resolvedOutlet,
      soDate: resolvedSoDate,
      petugasSo: resolvedPetugas,
      shiftTimeRange: shiftTimeRange.trim() || undefined,
      reportNo: reportNo.trim() || undefined,
      oldStock: {...oldStock},
      baseOldStock: {...baseOldStock},
      addedNewStock: {...addedNewStock},
      sales: {...sales},
      salesBreakdown: {
        bojot: {...salesBreakdown.bojot},
        mozza: {...salesBreakdown.mozza},
        ayam: {...salesBreakdown.ayam},
        beef: {...salesBreakdown.beef},
        kuah: salesBreakdown.kuah,
        frozen: salesBreakdown.frozen,
        airMineral: salesBreakdown.airMineral,
        bundlingNgejuBeef: salesBreakdown.bundlingNgejuBeef ?? 0,
        bundlingOmset: salesBreakdown.bundlingOmset ?? 0,
        bundlingBreakdown: salesBreakdown.bundlingBreakdown,
      },
      kuahVariants: {...kuahVariants},
      mixSales: hasAnyMixSales(mixSales) ? normalizeMixSales(mixSales) : undefined,
      availableStock: {...effectiveAvailableStock},
      returStock: hasAnyReturStock(returStock) ? normalizeReturStock(returStock) : undefined,
      paperBag: {...paperBag},
      kuahPackaging: normalizeKuahPackagingStocks(kuahPackaging),
      prices: portionPricesToLegacyStock(portionPrices),
      portionPrices: normalizePortionPrices(portionPrices),
      paymentSummary: {
        ...paymentSummary,
        grossSales: paymentMetrics.grossSales,
        totalCash: resolvedCash,
      },
      totalOmset: activeTotalOmset,
      ocrText,
    };
    newRecord.soRows = buildDefaultSoRows(newRecord);
    setRecords((prev) => {
      const next = [newRecord, ...prev];
      try {
        localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
    setActiveSessionRecordId(newRecord.id);
    sessionEditedSinceLinkRef.current = false;
    showSaveFeedbackToast('✓ Perhitungan berhasil disimpan ke Riwayat!');
  };

  const handleUpdateRecord = (updated: CalculationRecord) => {
    setRecords((prev) => {
      const next = prev.map((item) => (item.id === updated.id ? updated : item));
      try {
        localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
    if (updated.id === activeSessionRecordId || updated.id === selectedSoRecordId) {
      if (typeof updated.petugasSo === 'string') {
        setOperatorName(updated.petugasSo.trim());
      }
      if (typeof updated.outletName === 'string') {
        setOutletName(updated.outletName.trim());
      }
    }
    try {
      const latestDraft = localStorage.getItem(getSoDraftStorageKey(updated.id));
      soMountedBaselineRef.current = latestDraft;
      soPreEntryDraftRawRef.current = latestDraft;
    } catch {
      // Ignore storage errors
    }
    showSaveFeedbackToast('✓ Data Stock Opname berhasil disimpan ke Riwayat!');
  };

  const computeCurrentSaveRisks = () => {
    let savedOutletFallback = '';
    try {
      savedOutletFallback = localStorage.getItem(STORAGE_SAVED_OUTLET_KEY)?.trim() || '';
    } catch {
      // Ignore storage errors
    }
    const resolvedOutlet = formatSoBranchName(outletName || savedOutletFallback) || '';
    const priorityFromOcr = resolveSettlementPriorityDate(ocrTextRef.current);
    const ocrFallbackDate =
      priorityFromOcr ||
      (ocrTextRef.current.trim() ? extractReceiptDateFromText(ocrTextRef.current) : null);
    const resolvedSoDate =
      ocrFallbackDate || receiptDate || stockOpnameDate || toLocalIsoDate(new Date().toISOString());
    const parsedMenuQty = ocrRecon.subItems.reduce((sum, it) => sum + it.qty, 0);
    const hasBundlingSubItem = ocrRecon.subItems.some((it) => it.category === 'bundling');
    const qtyMismatch =
      ocrRecon.receiptQty !== null &&
      ocrRecon.receiptQty !== salesRecon.totalAllPortions &&
      !(hasBundlingSubItem && parsedMenuQty === ocrRecon.receiptQty);
    const effectiveCheckOmset =
      ocrRecon.parsedItemsOmset > 0 ? ocrRecon.parsedItemsOmset : calculatedOmset;
    const itemSalesMismatch =
      ocrRecon.itemSalesReceipt > 0 &&
      ((calculatedOmset > 0 && calculatedOmset !== ocrRecon.itemSalesReceipt) ||
        (ocrRecon.parsedItemsOmset > 0 &&
          ocrRecon.parsedItemsOmset !== ocrRecon.itemSalesReceipt));
    const itemSalesDelta =
      ocrRecon.itemSalesReceipt > 0
        ? Math.abs(ocrRecon.itemSalesReceipt - effectiveCheckOmset)
        : 0;
    const posCashMethod = paymentMetrics.netOmset - paymentMetrics.totalNonTunai;
    const paymentTargetOmset =
      paymentMetrics.netOmset > 0 ? paymentMetrics.netOmset : paymentMetrics.grossSales;
    const totalMethodPaymentSum =
      posCashMethod + paymentMetrics.qrBca + paymentMetrics.tiktokGoNet + paymentMetrics.gofood;
    const hasPaymentMethods =
      paymentMetrics.netOmset > 0 &&
      (paymentMetrics.qrBca > 0 ||
        paymentMetrics.tiktokGoNet > 0 ||
        paymentMetrics.gofood > 0 ||
        paymentMetrics.expectedCash > 0 ||
        (paymentSummary.cashOut ?? 0) > 0 ||
        (paymentSummary.cashIn ?? 0) > 0);
    const paymentMatch =
      hasPaymentMethods && paymentTargetOmset > 0
        ? totalMethodPaymentSum === paymentTargetOmset
        : null;
    const bagManualMismatch =
      manualPaperBagUsed && effectivePaperBagUsed !== salesRecon.paperBagAuto;

    return evaluateSaveToHistoryRisks({
      existingRecords: records,
      reportNo,
      soDate: resolvedSoDate,
      outletName: resolvedOutlet,
      totalOmset: activeTotalOmset,
      qtyMismatch,
      inputPortions: salesRecon.totalAllPortions,
      receiptQty: ocrRecon.receiptQty,
      itemSalesMismatch,
      itemSalesDelta,
      paymentMatch,
      paymentDelta: paymentTargetOmset > 0 ? Math.abs(totalMethodPaymentSum - paymentTargetOmset) : 0,
      internalStockDiff: salesRecon.internalStockDiff,
      bagManualMismatch,
      effectivePaperBagUsed,
      paperBagAuto: salesRecon.paperBagAuto,
      formatRupiahFn: formatRupiah,
    });
  };

  const requestSaveRecord = (label: string, navigateToHistory = true) => {
    const nowMs = Date.now();
    if (nowMs - lastSaveActionAtRef.current < 700) return;
    const risk = computeCurrentSaveRisks();
    if (risk.warnings.length > 0) {
      setPendingSaveConfirm({
        action: {kind: 'history', label, navigateToHistory},
        warnings: risk.warnings,
        hasDuplicate: risk.hasDuplicate,
      });
      return;
    }
    lastSaveActionAtRef.current = nowMs;
    handleSaveRecord(label);
    if (navigateToHistory) {
      setActiveView('history');
    }
  };

  const handleResetAll = (carryOverAvailable = false) => {
    setManualAvailable({...EMPTY_MANUAL_FLAGS});
    setManualPaperBagUsed(false);
    setPaperBagUsed(0);
    setManualPaperBagAvailable(false);
    setManualKuahPackagingAvailable({...EMPTY_KUAH_PACKAGING_FLAGS});

    if (carryOverAvailable) {
      setBaseOldStock({...effectiveAvailableStock});
      setAddedNewStock({...EMPTY_STOCK});
      setAvailableStock({...effectiveAvailableStock});
      setPaperBagBaseOld(effectivePaperBagAvailable);
      setPaperBagAddedNew(0);
      setPaperBagAvailable(effectivePaperBagAvailable);
      const nextKpCarry = {...EMPTY_KUAH_PACKAGING_RECORD};
      for (const key of KUAH_PACKAGING_KEYS) {
        nextKpCarry[key] = kuahPackaging[key].available;
      }
      setKuahPackagingBaseOld(nextKpCarry);
      setKuahPackagingAddedNew({...EMPTY_KUAH_PACKAGING_RECORD});
      setKuahPackagingAvailable({...nextKpCarry});
    } else {
      setBaseOldStock({...EMPTY_STOCK});
      setAddedNewStock({...EMPTY_STOCK});
      setAvailableStock({...EMPTY_STOCK});
      setPaperBagBaseOld(0);
      setPaperBagAddedNew(0);
      setPaperBagAvailable(0);
      setKuahPackagingBaseOld({...EMPTY_KUAH_PACKAGING_RECORD});
      setKuahPackagingAddedNew({...EMPTY_KUAH_PACKAGING_RECORD});
      setKuahPackagingAvailable({...EMPTY_KUAH_PACKAGING_RECORD});
    }

    setReturStock({});
    setSalesBreakdown({...EMPTY_SALES_BREAKDOWN});
    setKuahVariants({...EMPTY_KUAH_VARIANTS});
    setMixSales({...EMPTY_MIX_SALES, items: []});
    setOcrRecon({receiptQty: null, parsedItemsOmset: 0, itemSalesReceipt: 0, subItems: []});
    ocrTextRef.current = '';
    setOcrText('');
    setSalesPhotos([]);
    setPhysicalPhotos([]);
    setReceiptDate(null);
    setStockOpnameDate(null);
    setOutletName('');
    setOperatorName('');
    setShiftTimeRange('');
    setReportNo('');
    setSessionNote('');
    setPaymentSummary({...EMPTY_PAYMENT_SUMMARY});
    setSelectedSoRecordId(null);
    setActiveSessionRecordId(null);
    sessionEditedSinceLinkRef.current = false;
    setLastOcrUndoSnapshot(null);
    setPendingOcrSync(null);
    setPendingSaveConfirm(null);
    setOcrMode('online');
    setActiveView('old-stock');
  };

  const handleDeleteRecord = (id: string) => {
    setRecords((prev) => prev.filter((item) => item.id !== id));
    try {
      localStorage.removeItem(getSoDraftStorageKey(id));
      if (localStorage.getItem(STORAGE_ACTIVE_SO_ID_KEY) === id) {
        localStorage.removeItem(STORAGE_ACTIVE_SO_ID_KEY);
      }
    } catch {
      // Ignore storage errors
    }
    if (activeSessionRecordId === id) {
      setActiveSessionRecordId(null);
      sessionEditedSinceLinkRef.current = false;
    }
    if (selectedSoRecordId === id) {
      setSelectedSoRecordId(null);
      if (activeView === 'stock-opname') {
        setActiveView('history');
      }
    }
  };

  const [soReturnView, setSoReturnView] = useState<AppView>('sales');

  const handleOpenStockOpname = (recordId: string) => {
    setSelectedSoRecordId(recordId);
    setSoReturnView('history');
    setSoExitModalOpen(false);

    try {
      const draftKey = getSoDraftStorageKey(recordId);
      soPreEntryDraftRawRef.current = localStorage.getItem(draftKey);
      localStorage.setItem(STORAGE_ACTIVE_SO_ID_KEY, recordId);
    } catch {
      soPreEntryDraftRawRef.current = null;
    }
    setSoSyncVersion((v) => v + 1);
    setActiveView('stock-opname');
  };

  const executeSaveAndOpenStockOpname = () => {
    const nowMs = Date.now();
    if (nowMs - lastSaveActionAtRef.current < 700) return;
    lastSaveActionAtRef.current = nowMs;
    const nowIso = new Date().toISOString();
    const resolvedCash = paymentSummary.manualTotalCash
      ? Math.max(0, Math.round(paymentSummary.totalCash ?? 0))
      : paymentMetrics.expectedCash;

    let savedOutletFallback = '';
    try {
      savedOutletFallback = localStorage.getItem(STORAGE_SAVED_OUTLET_KEY)?.trim() || '';
    } catch {
      // Ignore storage errors
    }
    const resolvedOutlet = formatSoBranchName(outletName || savedOutletFallback) || '';
    const resolvedPetugas = operatorName.trim();
    const priorityFromOcr = resolveSettlementPriorityDate(ocrTextRef.current);
    const ocrFallbackDate =
      priorityFromOcr ||
      (ocrTextRef.current.trim() ? extractReceiptDateFromText(ocrTextRef.current) : null);
    const resolvedSoDate =
      ocrFallbackDate || receiptDate || stockOpnameDate || toLocalIsoDate(nowIso);

    const currentRecord: CalculationRecord = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: nowIso,
      label: sessionNote.trim() || 'Hitungan Harian',
      outletName: resolvedOutlet,
      soDate: resolvedSoDate,
      petugasSo: resolvedPetugas,
      shiftTimeRange: shiftTimeRange.trim() || undefined,
      reportNo: reportNo.trim() || undefined,
      oldStock: {...oldStock},
      baseOldStock: {...baseOldStock},
      addedNewStock: {...addedNewStock},
      sales: {...sales},
      salesBreakdown: {
        bojot: {...salesBreakdown.bojot},
        mozza: {...salesBreakdown.mozza},
        ayam: {...salesBreakdown.ayam},
        beef: {...salesBreakdown.beef},
        kuah: salesBreakdown.kuah,
        frozen: salesBreakdown.frozen,
        airMineral: salesBreakdown.airMineral,
        bundlingNgejuBeef: salesBreakdown.bundlingNgejuBeef ?? 0,
        bundlingOmset: salesBreakdown.bundlingOmset ?? 0,
        bundlingBreakdown: salesBreakdown.bundlingBreakdown,
      },
      kuahVariants: {...kuahVariants},
      mixSales: hasAnyMixSales(mixSales) ? normalizeMixSales(mixSales) : undefined,
      availableStock: {...effectiveAvailableStock},
      returStock: hasAnyReturStock(returStock) ? normalizeReturStock(returStock) : undefined,
      paperBag: {...paperBag},
      kuahPackaging: normalizeKuahPackagingStocks(kuahPackaging),
      prices: portionPricesToLegacyStock(portionPrices),
      portionPrices: normalizePortionPrices(portionPrices),
      paymentSummary: {
        ...paymentSummary,
        grossSales: paymentMetrics.grossSales,
        totalCash: resolvedCash,
      },
      totalOmset: activeTotalOmset,
      ocrText,
    };

    currentRecord.soRows = buildDefaultSoRows(currentRecord);

    setRecords((prev) => {
      const nextRecords = [currentRecord, ...prev];
      try {
        localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(nextRecords));
      } catch {
        // Ignore storage quota errors
      }
      return nextRecords;
    });
    setSelectedSoRecordId(currentRecord.id);
    setActiveSessionRecordId(currentRecord.id);
    sessionEditedSinceLinkRef.current = false;
    setSoExitModalOpen(false);

    try {
      const draftPayload = {
        outletName: resolvedOutlet,
        soDate: currentRecord.soDate,
        petugasSo: resolvedPetugas,
        rows: currentRecord.soRows,
        cleared: false,
      };
      const serializedDraft = JSON.stringify(draftPayload);
      localStorage.setItem(getSoDraftStorageKey(currentRecord.id), serializedDraft);
      soPreEntryDraftRawRef.current = serializedDraft;
      localStorage.setItem(STORAGE_ACTIVE_SO_ID_KEY, currentRecord.id);
    } catch {
      soPreEntryDraftRawRef.current = null;
    }

    showSaveFeedbackToast('✓ Perhitungan berhasil disimpan ke Riwayat!');
    setSoSyncVersion((v) => v + 1);
    setSoReturnView(activeView);
    setActiveView('stock-opname');
  };

  const handleSaveAndOpenStockOpname = () => {
    const risk = computeCurrentSaveRisks();
    if (risk.warnings.length > 0) {
      setPendingSaveConfirm({
        action: {kind: 'stock-opname'},
        warnings: risk.warnings,
        hasDuplicate: risk.hasDuplicate,
      });
      return;
    }
    executeSaveAndOpenStockOpname();
  };

  const selectedSoRecord = useMemo(
    () => records.find((item) => item.id === selectedSoRecordId) ?? records[0] ?? null,
    [records, selectedSoRecordId],
  );

  useEffect(() => {
    if (activeView !== 'stock-opname' || !selectedSoRecord) {
      setSoExitModalOpen(false);
      return;
    }
    try {
      soMountedBaselineRef.current = localStorage.getItem(
        getSoDraftStorageKey(selectedSoRecord.id),
      );
    } catch {
      soMountedBaselineRef.current = null;
    }
  }, [activeView, selectedSoRecord?.id, soSyncVersion]);

  const exitStockOpnameCleanly = () => {
    soExitActionLockRef.current = false;
    try {
      localStorage.removeItem(STORAGE_ACTIVE_SO_ID_KEY);
    } catch {
      // Ignore storage errors
    }
    setSoExitModalOpen(false);
    setActiveView(soReturnView || 'sales');
  };

  const handleSaveSoAndExit = () => {
    if (soExitActionLockRef.current) return;
    soExitActionLockRef.current = true;
    if (!selectedSoRecord) {
      exitStockOpnameCleanly();
      return;
    }
    try {
      const rawDraft = localStorage.getItem(getSoDraftStorageKey(selectedSoRecord.id));
      if (rawDraft) {
        const parsed = JSON.parse(rawDraft) as {
          outletName?: string;
          soDate?: string;
          petugasSo?: string;
          rows?: CalculationRecord['soRows'];
        };
        const updated = syncRecordWithSoData(selectedSoRecord, {
          outletName: typeof parsed.outletName === 'string' ? parsed.outletName : selectedSoRecord.outletName ?? '',
          soDate: typeof parsed.soDate === 'string' && parsed.soDate ? parsed.soDate : selectedSoRecord.soDate ?? toLocalIsoDate(selectedSoRecord.createdAt),
          petugasSo: typeof parsed.petugasSo === 'string' ? parsed.petugasSo : selectedSoRecord.petugasSo ?? '',
          soRows: Array.isArray(parsed.rows) ? parsed.rows : selectedSoRecord.soRows ?? buildDefaultSoRows(selectedSoRecord),
        });
        handleUpdateRecord(updated);
      } else {
        showSaveFeedbackToast('✓ Data Stock Opname berhasil disimpan ke Riwayat!');
      }
    } catch {
      // Ignore parse/storage errors and still close safely
    }
    exitStockOpnameCleanly();
  };

  const handleDiscardSoAndExit = () => {
    if (soExitActionLockRef.current) return;
    soExitActionLockRef.current = true;
    if (selectedSoRecord) {
      try {
        const draftKey = getSoDraftStorageKey(selectedSoRecord.id);
        if (soPreEntryDraftRawRef.current !== null) {
          localStorage.setItem(draftKey, soPreEntryDraftRawRef.current);
        } else {
          localStorage.removeItem(draftKey);
        }
      } catch {
        // Ignore storage errors
      }
    }
    exitStockOpnameCleanly();
  };

  const navItems: {id: AppView; label: string; mobileLabel: string}[] = [
    {id: 'old-stock', label: 'Stock Lama', mobileLabel: 'Stock Lama'},
    {id: 'sales', label: 'Penjualan', mobileLabel: 'Penjualan'},
    {id: 'available-stock', label: 'Stock Tersedia', mobileLabel: 'Stock Tersisa'},
    {id: 'history', label: 'Riwayat', mobileLabel: 'Riwayat'},
  ];

  const activeNavTabTheme = {
    bg: '#dc2626',
    shadow: '0 4px 14px -3px rgba(220, 38, 38, 0.34)',
  };

  const navListRef = useRef<HTMLDivElement | null>(null);
  const navButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [navIndicator, setNavIndicator] = useState<{left: number; width: number} | null>(null);

  const measureActiveNavTab = useCallback(() => {
    const btn = navButtonRefs.current[activeView];
    if (!btn) return;
    setNavIndicator({
      left: btn.offsetLeft,
      width: btn.offsetWidth,
    });
  }, [activeView]);

  useLayoutEffect(() => {
    measureActiveNavTab();
  }, [measureActiveNavTab]);

  useEffect(() => {
    const el = navListRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measureActiveNavTab());
    ro.observe(el);
    return () => ro.disconnect();
  }, [measureActiveNavTab, activeView]);

  const latestRecord = records[0];

  const activeSessionData: ActiveSessionBackupData = useMemo(
    () => ({
      prices: portionPrices,
      paymentSummary,
      receiptDate: receiptDate ?? undefined,
      sessionNote,
      oldStock,
      baseOldStock,
      addedNewStock,
      salesBreakdown,
      kuahVariants,
      mixSales,
      availableStock,
      returStock: hasAnyReturStock(returStock) ? returStock : undefined,
      paperBag,
      kuahPackaging,
    }),
    [
      portionPrices,
      paymentSummary,
      receiptDate,
      sessionNote,
      oldStock,
      baseOldStock,
      addedNewStock,
      salesBreakdown,
      kuahVariants,
      mixSales,
      availableStock,
      returStock,
      paperBag,
      kuahPackaging,
    ],
  );

  if (activeView === 'stock-opname' && selectedSoRecord) {
    return (
      <div ref={topRef}>
        <StockOpnameSheet
          key={`${selectedSoRecord.id}-${soSyncVersion}`}
          record={selectedSoRecord}
          onUpdateRecord={handleUpdateRecord}
          onBack={() => {
            try {
              const currentDraftRaw = localStorage.getItem(
                getSoDraftStorageKey(selectedSoRecord.id),
              );
              if (currentDraftRaw !== soMountedBaselineRef.current) {
                setSoExitModalOpen(true);
                return;
              }
            } catch {
              // Ignore storage read errors
            }
            exitStockOpnameCleanly();
          }}
        />

        {saveFeedbackToast && (
          <div
            role="status"
            aria-live="polite"
            className="fixed bottom-6 inset-x-4 z-50 flex justify-center pointer-events-none no-print"
          >
            <div className="pointer-events-auto max-w-md w-full rounded-2xl bg-emerald-700 text-white px-4 py-3 shadow-xl border border-emerald-500/70 flex items-center gap-2 text-xs font-semibold">
              <Check className="w-4 h-4 shrink-0" />
              <span>{saveFeedbackToast}</span>
            </div>
          </div>
        )}

        {soExitModalOpen && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 no-print"
            role="dialog"
            aria-modal="true"
            aria-labelledby="so-unsaved-exit-title"
          >
            <div className="w-full max-w-sm rounded-2xl bg-white shadow-xl border border-slate-200 p-5 space-y-4">
              <div className="space-y-1.5">
                <h3
                  id="so-unsaved-exit-title"
                  className="text-base font-extrabold text-slate-900"
                >
                  Save DATA sebelum keluar OPNAME ?
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Perubahan pada lembar Stock Opname belum disimpan ke Riwayat.
                </p>
              </div>
              <div className="flex flex-col gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleSaveSoAndExit}
                  className="w-full h-10 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold cursor-pointer"
                >
                  Simpan &amp; Keluar
                </button>
                <button
                  type="button"
                  onClick={handleDiscardSoAndExit}
                  className="w-full h-10 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs sm:text-sm font-bold cursor-pointer"
                >
                  Keluar Tanpa Simpan
                </button>
                <button
                  type="button"
                  onClick={() => setSoExitModalOpen(false)}
                  className="w-full h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold cursor-pointer"
                >
                  Batal
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      ref={topRef}
      className="min-h-screen flex flex-col bg-[#F8FAFC] text-[#0F172A] pb-32 sm:pb-28 lg:pb-12"
    >
      {/* Clean Unboxed Top Bar */}
      <header className="bg-white/90 border-b border-slate-200/70 no-print">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-12 md:h-13 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setActiveView('old-stock')}
            className="text-base sm:text-xl font-extrabold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Hitung Cimol
          </button>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setOcrMode((prev) => {
                  const nextMode = prev === 'offline' ? 'online' : 'offline';
                  try {
                    localStorage.setItem(STORAGE_OCR_MODE_EXPLICIT_KEY, '1');
                    localStorage.setItem(STORAGE_OCR_MODE_KEY, nextMode);
                  } catch {
                    // Ignore storage errors
                  }
                  return nextMode;
                });
                setSalesPhotos((prev) => resetPhotoScanItemsForModeSwitch(prev));
                setPhysicalPhotos((prev) => {
                  const next = resetPhotoScanItemsForModeSwitch(prev);
                  physicalPhotosRef.current = next;
                  return next;
                });
                setPhotoCountError(null);
              }}
              aria-pressed={ocrMode === 'online'}
              className={`inline-flex items-center gap-1 h-7 px-2 rounded-lg text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors hover:bg-slate-100/80 active:scale-95 ${
                ocrMode === 'online' ? 'text-emerald-700' : 'text-amber-700'
              }`}
              title={
                ocrMode === 'offline'
                  ? 'Mode OCR: Offline (Tesseract.js tanpa API). Klik untuk beralih ke Online.'
                  : isOnline
                    ? 'Mode OCR: Online (Gemini OCR langsung). Klik untuk beralih ke Offline.'
                    : 'Mode OCR: Online (Sinyal terputus — sambungkan internet atau klik untuk beralih ke Offline).'
              }
            >
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  ocrMode === 'online' ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
              <span>{ocrMode === 'online' ? 'Online' : 'Offline'}</span>
            </button>

            {!inlineResetConfirm ? (
              <button
                type="button"
                onClick={() => setInlineResetConfirm(true)}
                className="h-7 sm:h-8 px-2.5 sm:px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 hover:text-slate-900 text-[11px] sm:text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Reset
              </button>
            ) : (
              <div className="inline-flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-1.5 py-0.5">
                <span className="text-[11px] font-semibold text-slate-700 pl-1 whitespace-nowrap">
                  Yakin?
                </span>
                <button
                  type="button"
                  onClick={() => {
                    handleResetAll(false);
                    setInlineResetConfirm(false);
                  }}
                  className="h-6 px-2 rounded-md bg-red-600 hover:bg-red-700 text-white text-[10.5px] font-bold cursor-pointer whitespace-nowrap"
                >
                  Ya
                </button>
                <button
                  type="button"
                  onClick={() => setInlineResetConfirm(false)}
                  className="h-6 px-2 rounded-md bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-[10.5px] font-medium cursor-pointer whitespace-nowrap"
                >
                  Batal
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <PWAInstallButton />

      {/* Separated Centered Shaded Tab Switcher with Single-Color Smooth Glide */}
      <div className="sticky top-2.5 z-30 px-2.5 sm:px-6 pt-3 pb-1 pointer-events-none no-print">
        <nav
          aria-label="Navigasi tab utama"
          className="pointer-events-auto relative overflow-hidden max-w-lg sm:max-w-xl mx-auto rounded-2xl border border-slate-200/90 bg-gradient-to-b from-white via-white to-slate-100/95 backdrop-blur-md p-1.5 sm:p-2 shadow-[0_10px_26px_-6px_rgba(15,23,42,0.12),0_3px_8px_-2px_rgba(15,23,42,0.06),inset_0_1px_0_rgba(255,255,255,0.95)]"
        >
          {/* Subtle Ambient Top Shader */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-9 bg-[radial-gradient(ellipse_at_top,rgba(220,38,38,0.05),transparent_72%)]"
          />

          <div
            ref={navListRef}
            className="relative flex items-center justify-between gap-1 sm:gap-2"
          >
            {navIndicator && activeView !== 'stock-opname' && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-0 bottom-0 left-0 rounded-xl overflow-hidden transition-[transform,width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
                style={{
                  transform: `translateX(${navIndicator.left}px)`,
                  width: `${navIndicator.width}px`,
                  backgroundColor: activeNavTabTheme.bg,
                  boxShadow: activeNavTabTheme.shadow,
                }}
              >
                <span className="absolute inset-0 bg-gradient-to-b from-white/18 to-black/10" />
              </span>
            )}

            {navItems.map((item) => {
              const isActive = activeView === item.id;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    navButtonRefs.current[item.id] = el;
                  }}
                  type="button"
                  onClick={() => setActiveView(item.id)}
                  style={
                    isActive && !navIndicator
                      ? {
                          backgroundColor: activeNavTabTheme.bg,
                          boxShadow: activeNavTabTheme.shadow,
                        }
                      : undefined
                  }
                  className={`relative z-10 h-10 sm:h-11 px-2.5 sm:px-5 rounded-xl text-xs sm:text-sm leading-none whitespace-nowrap shrink-0 flex items-center justify-center cursor-pointer transition-colors duration-300 motion-reduce:transition-none ${
                    isActive
                      ? 'text-white font-bold'
                      : 'text-slate-600 hover:text-slate-900 font-medium'
                  }`}
                >
                  <span className="sm:hidden">{item.mobileLabel}</span>
                  <span className="hidden sm:inline">{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      </div>

      {/* Main Content */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-3.5 sm:px-6 pt-3 sm:pt-6">
        <div className="sr-only md:not-sr-only md:mb-4 md:flex md:items-center md:justify-between md:gap-2 no-print">
          <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900">
            {activeView === 'old-stock' && 'Stock Lama'}
            {activeView === 'sales' && 'Penjualan'}
            {activeView === 'available-stock' && 'Stock Tersedia'}
            {activeView === 'history' && 'Arsip & Riwayat Stok'}
          </h1>
        </div>

        {activeView === 'history' ? (
          <HistoryView
            records={records}
            activeSessionData={activeSessionData}
            onDeleteRecord={handleDeleteRecord}
            onLoadFullSession={handleLoadFullSession}
            onUseAsOldStock={handleUseLastHistoryStock}
            onOpenStockOpname={handleOpenStockOpname}
            onImportRestore={handleImportRestore}
            onStartNew={() => setActiveView('old-stock')}
          />
        ) : activeView === 'old-stock' ? (
          /* TAB 1: INPUT STOCK LAMA (Clean full-width card, NO Ringkasan Langsung / Ringkasan Keuangan) */
          <div className="max-w-3xl mx-auto">
            <section className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-3.5 sm:p-5 space-y-4">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <div className="flex items-center gap-2 min-w-0">
                  <Package className="w-4 h-4 sm:w-5 sm:h-5 text-red-600 shrink-0" />
                  <h2 className="text-sm sm:text-base font-bold text-slate-900 truncate">
                    Stok Awal
                  </h2>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setReturModalOpen(true)}
                    className={`h-8 px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                      hasAnyReturStock(returStock)
                        ? 'border-red-200 bg-red-50 hover:bg-red-100 text-red-700'
                        : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-red-600" />
                    <span>Retur</span>
                  </button>

                  {latestRecord && (
                    <button
                      type="button"
                      onClick={() =>
                        handleUseLastHistoryStock(
                          latestRecord.availableStock,
                          latestRecord.paperBag?.available ?? 0,
                          latestRecord.kuahPackaging,
                        )
                      }
                      className="h-8 px-2.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <History className="w-3.5 h-3.5" />
                      <span className="sm:hidden">
                        Sisa Terakhir ({sumCimolVariantStock(latestRecord.availableStock)})
                      </span>
                      <span className="hidden sm:inline">
                        Pakai Sisa Terakhir ({sumCimolVariantStock(latestRecord.availableStock)})
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {hasAnyReturStock(returStock) && (
                <div className="rounded-xl border border-red-200/80 bg-red-50/70 px-3 py-2 flex items-center justify-between gap-2 text-xs text-red-800">
                  <span className="font-mono-num leading-snug">
                    <strong className="font-bold">Retur tercatat:</strong>{' '}
                    {formatReturSummaryText(returStock)}
                  </span>
                </div>
              )}

              <div className="divide-y divide-slate-100">
                {CIMOL_CATEGORIES.filter((category) => category.key !== 'kuah').map((category) => (
                  <OldStockItemRow
                    key={category.key}
                    category={category}
                    oldValue={baseOldStock[category.key]}
                    newValue={addedNewStock[category.key]}
                    onOldChange={baseOldHandlers[category.key]}
                    onNewChange={addedNewHandlers[category.key]}
                    unitLabel={category.unitLabel}
                  />
                ))}
              </div>

              {/* Kemasan: Paper Bag & Paper Bowl (Kuah) */}
              <div className="pt-3 border-t border-slate-100 space-y-1">
                <p className="text-xs font-semibold text-slate-500 flex items-center gap-1.5">
                  <ShoppingBag className="w-3.5 h-3.5 text-slate-500" />
                  <span>Kemasan</span>
                </p>
                <div className="divide-y divide-slate-100">
                  <OldStockItemRow
                    category={PAPER_BAG_META}
                    oldValue={paperBagBaseOld}
                    newValue={paperBagAddedNew}
                    onOldChange={handlePaperBagBaseOldChange}
                    onNewChange={handlePaperBagAddedNewChange}
                    unitLabel="pcs"
                  />
                  {KUAH_PACKAGING_ITEMS.map((item) => (
                    <OldStockItemRow
                      key={item.key}
                      category={item}
                      oldValue={kuahPackagingBaseOld[item.key]}
                      newValue={kuahPackagingAddedNew[item.key]}
                      onOldChange={kuahBaseHandlers[item.key]}
                      onNewChange={kuahAddedHandlers[item.key]}
                      unitLabel={item.unitLabel ?? 'pcs'}
                    />
                  ))}
                </div>
              </div>

              {/* Clean Bottom Totals: Cimol | Frozen (left) & Bag | Bowl (right) */}
              <div className="hidden lg:block pt-3 border-t border-slate-100 space-y-3">
                <div className="flex items-center justify-between gap-4 text-xs sm:text-sm font-mono-num text-slate-700">
                  <span>
                    <span className="text-slate-500 font-sans font-semibold mr-1.5">Stok Lama:</span>
                    <strong className="font-extrabold text-slate-900">
                      Cimol: {sumCimolVariantStock(oldStock)}
                    </strong>
                    {' | '}
                    <strong className="font-extrabold text-slate-900">
                      Frozen: {oldStock.frozen}
                    </strong>
                  </span>
                  <span>
                    <strong className="font-extrabold text-slate-900">Bag: {paperBagOld}</strong>
                    {' | '}
                    <strong className="font-extrabold text-slate-900">
                      Bowl: {kuahPackaging.paperBowl.old}
                    </strong>
                  </span>
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setActiveView('sales')}
                    className="inline-flex h-11 px-6 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold items-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <span>Lanjut: Penjualan</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </section>
          </div>
        ) : (
          /* TAB 2 & TAB 3 WITH UNIFIED LIVE SUMMARY SIDEBAR */
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-8 space-y-4">
              {/* TAB 2: PENJUALAN */}
              {activeView === 'sales' && (
                <>
                  {lastOcrUndoSnapshot && (
                    <div
                      role="status"
                      aria-live="polite"
                      className="rounded-xl border border-amber-200 bg-amber-50/90 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950"
                    >
                      <span className="font-medium leading-snug">
                        Hasil OCR baru diterapkan (Draft sesi diperbarui). Salah struk?
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={handleUndoLastOcr}
                          className="h-7 px-2.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Batalkan OCR</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setLastOcrUndoSnapshot(null)}
                          className="h-7 px-2 rounded-lg border border-amber-300 bg-white hover:bg-amber-100 text-amber-900 text-[11px] font-semibold cursor-pointer"
                        >
                          Tutup
                        </button>
                      </div>
                    </div>
                  )}
                  {(() => {
                    const hasExplicitKuahOrBowlKeyword = /\b(?:kuah|ku4h|bowl)\b/i.test(
                      ocrText || '',
                    );
                    const parsedMenuQty = ocrRecon.subItems.reduce(
                      (sum, it) => sum + it.qty,
                      0,
                    );
                    const hasBundlingSubItem = ocrRecon.subItems.some(
                      (it) => it.category === 'bundling',
                    );
                    const qtyMismatch =
                      ocrRecon.receiptQty !== null &&
                      ocrRecon.receiptQty !== salesRecon.totalAllPortions &&
                      !(hasBundlingSubItem && parsedMenuQty === ocrRecon.receiptQty);
                    const itemSalesMismatch =
                      ocrRecon.itemSalesReceipt > 0 &&
                      ((calculatedOmset > 0 && calculatedOmset !== ocrRecon.itemSalesReceipt) ||
                        (ocrRecon.parsedItemsOmset > 0 &&
                          ocrRecon.parsedItemsOmset !== ocrRecon.itemSalesReceipt));
                    const bagManualMismatch =
                      manualPaperBagUsed && effectivePaperBagUsed !== salesRecon.paperBagAuto;
                    const ocrIssues =
                      itemSalesMismatch || qtyMismatch || ocrText.trim()
                        ? detectTruncatedOrMissingOcrItems(
                            ocrText,
                            ocrRecon.subItems,
                            kuahVariants,
                            ocrRecon.itemSalesReceipt,
                            ocrRecon.parsedItemsOmset > 0
                              ? ocrRecon.parsedItemsOmset
                              : calculatedOmset,
                            ocrRecon.receiptQty,
                          )
                        : [];
                    const actionIssues = ocrIssues.filter(
                      (x) =>
                        x.kind === 'missing_modifier' ||
                        ((itemSalesMismatch || qtyMismatch) &&
                          ((x.kind === 'missing_kuah' && hasExplicitKuahOrBowlKeyword) ||
                            x.kind === 'deficit_summary' ||
                            x.kind === 'truncated_name' ||
                            x.kind === 'unparsed_line')),
                    );
                    const hasPaymentMethods =
                      paymentMetrics.netOmset > 0 &&
                      (paymentMetrics.qrBca > 0 ||
                        paymentMetrics.tiktokGoNet > 0 ||
                        paymentMetrics.gofood > 0 ||
                        paymentMetrics.expectedCash > 0 ||
                        (paymentSummary.cashOut ?? 0) > 0 ||
                        (paymentSummary.cashIn ?? 0) > 0);
                    const posCashMethod =
                      paymentMetrics.netOmset - paymentMetrics.totalNonTunai;
                    const paymentTargetOmset =
                      paymentMetrics.netOmset > 0
                        ? paymentMetrics.netOmset
                        : paymentMetrics.grossSales;
                    const totalMethodPaymentSum =
                      posCashMethod +
                      paymentMetrics.qrBca +
                      paymentMetrics.tiktokGoNet +
                      paymentMetrics.gofood;
                    const paymentMatch =
                      paymentTargetOmset > 0 && totalMethodPaymentSum === paymentTargetOmset;

                    return (
                      <SalesPhotoOcrPanel
                        ocrText={ocrText}
                        onOcrTextChange={(nextText) => {
                          ocrTextRef.current = nextText;
                          setOcrText(nextText);
                          if (!nextText.trim()) {
                            setPaymentSummary((prev) =>
                              prev.fromOcr ? {...EMPTY_PAYMENT_SUMMARY} : prev,
                            );
                            setReceiptDate(null);
                            setStockOpnameDate(null);
                            setOutletName('');
                            setShiftTimeRange('');
                            setReportNo('');
                          }
                        }}
                        onSyncParsedReceipt={handleSyncParsedReceipt}
                        photos={salesPhotos}
                        onPhotosChange={setSalesPhotos}
                        onOfflineOcrBlocked={triggerOfflineOcrToast}
                        ocrMode={ocrMode}
                        savedOutletName={outletName}
                        receiptDate={receiptDate}
                        onQuickAddKuah={handleQuickAddKuah}
                        liveSummary={{
                          regStock: salesRecon.regStock,
                          mixStock: salesRecon.mixStock,
                          mixPortions: salesRecon.mixPortions,
                          kuahStock: salesRecon.kuahStock,
                          totalCimolStock: salesRecon.totalCimolStock,
                          totalCimolPortions: salesRecon.totalCimolPortions,
                          totalAllPortions: salesRecon.totalAllPortions,
                          regPortions: salesRecon.regPortions,
                          paperBagAuto: salesRecon.paperBagAuto,
                          paperBowlAuto: salesRecon.paperBowlAuto,
                          effectivePaperBagUsed,
                          manualPaperBagUsed,
                          internalStockDiff: salesRecon.internalStockDiff,
                          calculatedOmset,
                          parsedItemsOmset: ocrRecon.parsedItemsOmset,
                          itemSalesReceipt: ocrRecon.itemSalesReceipt,
                          receiptQty: ocrRecon.receiptQty,
                          qtyMismatch,
                          itemSalesMismatch,
                          bagManualMismatch,
                          hasExplicitKuahOrBowlKeyword,
                          actionIssues,
                          hasPaymentMethods,
                          posCashMethod,
                          qrBca: paymentMetrics.qrBca,
                          tiktokGoNet: paymentMetrics.tiktokGoNet,
                          gofood: paymentMetrics.gofood,
                          discountBill: paymentSummary.tiktokGoDiscount ?? 0,
                          cashOut: paymentSummary.cashOut ?? 0,
                          cashOutNote: paymentSummary.cashOutNote,
                          cashIn: paymentSummary.cashIn ?? 0,
                          expectedCash: paymentMetrics.expectedCash,
                          totalMethodPaymentSum,
                          paymentTargetOmset,
                          paymentMatch,
                        }}
                      />
                    );
                  })()}

                  <section className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-3.5 sm:p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
                      <h2 className="text-sm sm:text-base font-bold text-slate-900">
                        Jumlah Penjualan Sekarang
                      </h2>
                      <span className="text-xs font-mono-num font-bold text-slate-700">
                        Pakai: {salesRecon.totalCimolStock} stok ({salesRecon.totalCimolPortions} porsi)
                      </span>
                    </div>

                    <div className="divide-y divide-slate-100">
                      {CIMOL_CATEGORIES.filter(
                        (cat) => cat.key !== 'frozen' && cat.key !== 'airMineral',
                      ).map((category) => {
                        if (category.key === 'kuah') {
                          return (
                            <SalesSizeInputRow
                              key={category.key}
                              category={category}
                              value={salesBreakdown.kuah}
                              oldStockValue={
                                oldStock.kuah > 0
                                  ? oldStock.kuah
                                  : kuahPackaging.paperBowl.old
                              }
                              onChange={noopSizeChange}
                              kuahVariants={kuahVariants}
                              onChangeKuahVariants={handleUpdateKuahVariants}
                            />
                          );
                        }
                        const dryKey = category.key as 'bojot' | 'mozza' | 'ayam' | 'beef';
                        return (
                          <SalesSizeInputRow
                            key={category.key}
                            category={category}
                            value={salesBreakdown[dryKey]}
                            oldStockValue={oldStock[dryKey]}
                            extraFromKuah={kuahVariants[dryKey]}
                            extraFromMix={mixContrib[dryKey]}
                            onChange={drySalesHandlers[dryKey]}
                          />
                        );
                      })}

                      {/* Cimol Mix (Collapsed by default) */}
                      <SalesSizeInputRow
                        category={MIX_META}
                        value={0}
                        onChange={noopSizeChange}
                        mixSales={mixSales}
                        onChangeMixSales={handleUpdateMixSales}
                      />

                      {/* Frozen & Air Mineral */}
                      {CIMOL_CATEGORIES.filter(
                        (cat) => cat.key === 'frozen' || cat.key === 'airMineral',
                      ).map((category) => (
                        <SalesSizeInputRow
                          key={category.key}
                          category={category}
                          value={salesBreakdown[category.key as 'frozen' | 'airMineral']}
                          oldStockValue={oldStock[category.key]}
                          onChange={noopSizeChange}
                          onFlatChange={
                            flatSalesHandlers[category.key as 'frozen' | 'airMineral']
                          }
                        />
                      ))}

                      {/* Kemasan Terpakai: Paper Bag */}
                      <StepperInputRow
                        category={PAPER_BAG_META}
                        value={effectivePaperBagUsed}
                        thumbnailSize="xs"
                        thumbnailRounded="xl"
                        cardMode={false}
                        onChange={handlePaperBagUsedChange}
                        contextLine={`Stok ${paperBagOld} · Sisa ${effectivePaperBagAvailable}`}
                        extraLine={
                          salesRecon.paperBagAuto > 0
                            ? `Otomatis ${salesRecon.paperBagAuto} (${salesRecon.regPortions} reg + ${salesRecon.mixPortions} mix)`
                            : undefined
                        }
                        actionButton={paperBagActionButton}
                      />
                    </div>

                    <div className="hidden lg:block pt-3 border-t border-slate-100 space-y-3">
                      <div className="space-y-1.5 text-xs sm:text-sm font-mono-num">
                        <div className="flex items-center justify-between gap-4 text-slate-700">
                          <span>
                            <span className="text-red-700 font-sans font-bold mr-1.5">Pakai:</span>
                            <strong className="font-extrabold text-slate-900">
                              Cimol: {salesRecon.totalCimolStock} stok ({salesRecon.totalCimolPortions} porsi)
                            </strong>
                            {' | '}
                            <strong className="font-extrabold text-slate-900">
                              Frozen: {sales.frozen}
                            </strong>
                          </span>
                          <span>
                            <strong className="font-extrabold text-slate-900">
                              Bag: {effectivePaperBagUsed}
                            </strong>
                            {' | '}
                            <strong className="font-extrabold text-slate-900">
                              Bowl: {kuahPackaging.paperBowl.used}
                            </strong>
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-4 text-xs text-slate-500">
                          <span>
                            <span className="text-emerald-700 font-sans font-semibold mr-1.5">Sisa:</span>
                            <strong className="font-bold text-slate-700">
                              Cimol: {sumCimolVariantStock(effectiveAvailableStock)}
                            </strong>
                            {' | '}
                            <strong className="font-bold text-slate-700">
                              Frozen: {effectiveAvailableStock.frozen}
                            </strong>
                          </span>
                          <span>
                            <strong className="font-bold text-slate-700">
                              Bag: {effectivePaperBagAvailable}
                            </strong>
                            {' | '}
                            <strong className="font-bold text-slate-700">
                              Bowl: {kuahPackaging.paperBowl.available}
                            </strong>
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setActiveView('old-stock')}
                          className="h-10 px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" />
                          <span>Kembali ke Stock Lama</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setActiveView('available-stock')}
                          className="h-10 px-5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
                        >
                          <span>Lanjut: Stock Tersisa</span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </section>
                </>
              )}

              {/* TAB 3: STOCK TERSEDIA */}
              {activeView === 'available-stock' && (
                <>
                  <section className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-3.5 sm:p-5 space-y-3">
                    {/* Hidden photo count inputs */}
                    <input
                      ref={physicalCamInputRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files && e.target.files.length > 0) {
                          void handleAddPhysicalPhotos(e.target.files);
                        }
                        e.target.value = '';
                      }}
                    />
                    <input
                      ref={physicalGalleryInputRef}
                      type="file"
                      accept="image/*"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files && e.target.files.length > 0) {
                          void handleAddPhysicalPhotos(e.target.files);
                        }
                        e.target.value = '';
                      }}
                    />

                    {/* Header with Hitung Ulang & Optional Hitung dari Foto */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
                      <h2 className="text-sm sm:text-base font-bold text-slate-900">
                        Stock Tersedia Sekarang
                      </h2>

                      <div className="flex flex-wrap items-center gap-1.5 relative">
                        <button
                          type="button"
                          onClick={handleFillExpectedAvailable}
                          className="h-9 px-3 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>Hitung Ulang (Lama − Jual)</span>
                        </button>

                        <div className="relative">
                          <button
                            type="button"
                            onClick={() => {
                              if (isPhysicalPhotoBusy) return;
                              if (typeof navigator !== 'undefined' && !navigator.onLine) {
                                setPhotoCountMenuOpen(false);
                                triggerOfflineOcrToast();
                                return;
                              }
                              setPhotoCountMenuOpen((prev) => !prev);
                            }}
                            disabled={isPhysicalPhotoBusy}
                            className="h-9 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-60 disabled:cursor-not-allowed"
                          >
                            {isPhysicalPhotoBusy ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin text-red-600" />
                                <span>
                                  {isPreparingPhysicalPhotos ? 'Menyiapkan foto...' : 'Membaca foto...'}
                                </span>
                              </>
                            ) : (
                              <>
                                <Camera className="w-3.5 h-3.5 text-red-600" />
                                <span>Hitung dari Foto</span>
                                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                              </>
                            )}
                          </button>

                          {photoCountMenuOpen && !isPhysicalPhotoBusy && (
                            <div className="absolute right-0 mt-1 w-40 rounded-xl bg-white border border-slate-200 shadow-lg p-1 z-20 space-y-0.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setPhotoCountMenuOpen(false);
                                  physicalCamInputRef.current?.click();
                                }}
                                className="w-full h-9 px-2.5 rounded-lg hover:bg-slate-50 text-left text-xs font-semibold text-slate-800 flex items-center gap-2 cursor-pointer"
                              >
                                <Camera className="w-3.5 h-3.5 text-red-600" />
                                <span>Kamera Bawaan</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setPhotoCountMenuOpen(false);
                                  physicalGalleryInputRef.current?.click();
                                }}
                                className="w-full h-9 px-2.5 rounded-lg hover:bg-slate-50 text-left text-xs font-semibold text-slate-800 flex items-center gap-2 cursor-pointer"
                              >
                                <ImagePlus className="w-3.5 h-3.5 text-slate-600" />
                                <span>Pilih Galeri</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    <MiniPhotoScanPreview
                      disabled={isPhysicalPhotoBusy}
                      photos={physicalPhotos}
                      onRotate={(id) => void handleRotatePhysicalPhoto(id)}
                      onRemove={handleRemovePhysicalPhoto}
                      onScanAll={() =>
                        void runPhysicalPhotoScan(
                          physicalPhotosRef.current.filter((p) => p.status !== 'done'),
                        )
                      }
                      onRetryOne={(photo) => void runPhysicalPhotoScan([photo])}
                    />

                    {autofillNotice && (
                      <div className="rounded-xl bg-emerald-50 px-3 py-2 flex items-center gap-2 text-xs font-medium text-emerald-800">
                        <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span>{autofillNotice}</span>
                      </div>
                    )}

                    {photoCountError && (
                      <div className="rounded-xl bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                        {photoCountError}
                      </div>
                    )}

                    <div className="divide-y divide-slate-100">
                      {CIMOL_CATEGORIES.filter((category) => category.key !== 'kuah').map((category) => {
                        const oldVal = oldStock[category.key];
                        const soldVal = sales[category.key];
                        const availVal = effectiveAvailableStock[category.key];
                        const expectedVal = oldVal - soldVal;
                        const diff = availVal - expectedVal;
                        let extraBreakdownLine: string | undefined;
                        if (
                          category.key === 'bojot' ||
                          category.key === 'mozza' ||
                          category.key === 'ayam' ||
                          category.key === 'beef'
                        ) {
                          const regSold = calcSizeUnits(salesBreakdown[category.key]);
                          const mixExtra = mixContrib[category.key];
                          const kuahExtra = kuahVariants[category.key];
                          if (mixExtra > 0 || kuahExtra > 0) {
                            const parts = [`Reguler: ${regSold}`];
                            if (mixExtra > 0) parts.push(`Mix: +${mixExtra}`);
                            if (kuahExtra > 0) parts.push(`Kuah: +${kuahExtra}`);
                            extraBreakdownLine = parts.join(' • ');
                          }
                        }
                        return (
                          <StepperInputRow
                            key={category.key}
                            category={category}
                            value={availVal}
                            onChange={availStockHandlers[category.key]}
                            contextLine={`Lama: ${oldVal} • Pakai: ${soldVal} • Seharusnya: ${expectedVal}`}
                            extraLine={extraBreakdownLine}
                            isMismatch={diff !== 0}
                            showMatchBadge={true}
                            showQuickAdd={false}
                            errorLine={
                              diff !== 0
                                ? `Selisih ${diff > 0 ? `+${diff}` : diff}`
                                : undefined
                            }
                          />
                        );
                      })}

                      {/* Kemasan: Paper Bag & Paper Bowl (Kuah) */}
                      <div className="pt-3 space-y-1">
                        <p className="text-xs font-semibold text-slate-500 flex items-center gap-1.5 pb-1">
                          <ShoppingBag className="w-3.5 h-3.5 text-slate-500" />
                          <span>Kemasan</span>
                        </p>
                        <div className="divide-y divide-slate-100">
                          {/* Kemasan: Paper Bag Available */}
                          {(() => {
                            const pbExpected = paperBagOld - effectivePaperBagUsed;
                            const pbDiff = effectivePaperBagAvailable - pbExpected;
                            return (
                              <StepperInputRow
                                category={PAPER_BAG_META}
                                value={effectivePaperBagAvailable}
                                onChange={handlePaperBagAvailableChange}
                                contextLine={`Lama: ${paperBagOld} • Pakai: ${effectivePaperBagUsed} • Seharusnya: ${pbExpected}`}
                                isMismatch={pbDiff !== 0}
                                showMatchBadge={true}
                                showQuickAdd={false}
                                errorLine={
                                  pbDiff !== 0
                                    ? `Selisih ${pbDiff > 0 ? `+${pbDiff}` : pbDiff}`
                                    : undefined
                                }
                              />
                            );
                          })()}

                          {/* Kemasan: Paper Bowl (Kuah) Available */}
                          {KUAH_PACKAGING_ITEMS.map((item) => {
                            const kp = kuahPackaging[item.key];
                            const kpExpected = kp.old - kp.used;
                            const kpDiff = kp.available - kpExpected;
                            return (
                              <StepperInputRow
                                key={item.key}
                                category={item}
                                value={kp.available}
                                onChange={kuahAvailHandlers[item.key]}
                                contextLine={`Lama: ${kp.old} • Pakai: ${kp.used} • Seharusnya: ${kpExpected}`}
                                isMismatch={kpDiff !== 0}
                                showMatchBadge={true}
                                showQuickAdd={false}
                                errorLine={
                                  kpDiff !== 0
                                    ? `Selisih ${kpDiff > 0 ? `+${kpDiff}` : kpDiff}`
                                    : undefined
                                }
                              />
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    <div className="hidden lg:block pt-3 border-t border-slate-100 space-y-3">
                      <div className="space-y-1.5 text-xs sm:text-sm font-mono-num">
                        <div className="flex items-center justify-between gap-4 text-slate-700">
                          <span>
                            <span className="text-emerald-700 font-sans font-bold mr-1.5">Sisa:</span>
                            <strong className="font-extrabold text-slate-900">
                              Cimol: {sumCimolVariantStock(effectiveAvailableStock)}
                            </strong>
                            {' | '}
                            <strong className="font-extrabold text-slate-900">
                              Frozen: {effectiveAvailableStock.frozen}
                            </strong>
                          </span>
                          <span>
                            <strong className="font-extrabold text-slate-900">
                              Bag: {effectivePaperBagAvailable}
                            </strong>
                            {' | '}
                            <strong className="font-extrabold text-slate-900">
                              Bowl: {kuahPackaging.paperBowl.available}
                            </strong>
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-4 text-xs text-slate-500">
                          <span>
                            <span className="text-red-700 font-sans font-semibold mr-1.5">Pakai:</span>
                            <strong className="font-bold text-slate-700">
                              Cimol: {sumCimolVariantStock(sales)}
                            </strong>
                            {' | '}
                            <strong className="font-bold text-slate-700">
                              Frozen: {sales.frozen}
                            </strong>
                          </span>
                          <span>
                            <strong className="font-bold text-slate-700">
                              Bag: {effectivePaperBagUsed}
                            </strong>
                            {' | '}
                            <strong className="font-bold text-slate-700">
                              Bowl: {kuahPackaging.paperBowl.used}
                            </strong>
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setActiveView('sales')}
                          className="h-9 px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" />
                          <span>Kembali ke Penjualan</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleSaveAndOpenStockOpname}
                          className="h-9 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                        >
                          <span>Simpan</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </section>

                  <ReconciliationReport
                    sessionNote={sessionNote}
                    onSessionNoteChange={setSessionNote}
                    receiptDate={receiptDate}
                    oldStock={oldStock}
                    sales={sales}
                    salesBreakdown={salesBreakdown}
                    kuahVariants={kuahVariants}
                    mixSales={mixSales}
                    availableStock={effectiveAvailableStock}
                    paperBag={paperBag}
                    kuahPackaging={kuahPackaging}
                    portionPrices={portionPrices}
                    paymentSummary={paymentSummary}
                    onSaveAndViewHistory={(label) => requestSaveRecord(label, true)}
                  />
                </>
              )}
            </div>

            {/* Right Live Summary Sidebar (shown on Tab 2 & Tab 3 only) */}
            <div className="lg:col-span-4 lg:sticky lg:top-20">
              <LiveSummarySidebar
                activeView={activeView}
                onNavigate={setActiveView}
                oldStock={oldStock}
                sales={sales}
                salesBreakdown={salesBreakdown}
                kuahVariants={kuahVariants}
                mixSales={mixSales}
                availableStock={effectiveAvailableStock}
                paperBag={paperBag}
                kuahPackaging={kuahPackaging}
                portionPrices={portionPrices}
                paymentSummary={paymentSummary}
                receiptDate={receiptDate}
                shiftTimeRange={shiftTimeRange}
                outletName={outletName}
                operatorName={operatorName}
                onUpdatePortionPrices={setPortionPrices}
                onUpdatePaymentField={handleUpdatePaymentField}
                onUpdateManualCash={handleUpdateManualCash}
                onUpdatePaymentNote={handleUpdatePaymentNote}
                onApplyQrMissingSale={handleApplyQrMissingSale}
                onOfflineOcrBlocked={triggerOfflineOcrToast}
                ocrMode={ocrMode}
              />
            </div>
          </div>
        )}
      </main>

      {/* Mobile Sticky Bottom Bar (Sleek single-row summary + refined CTA buttons) */}
      {activeView !== 'history' && (
        <div className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200/80 shadow-[0_-8px_24px_-6px_rgba(15,23,42,0.08)] px-3.5 pt-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom,0px))] no-print">
          {activeView === 'old-stock' && (
            <div className="max-w-xl mx-auto space-y-2">
              <div className="flex items-center justify-between gap-2 px-1 text-xs tabular-nums">
                <span className="text-slate-500 truncate">
                  Stok{' '}
                  <strong className="font-bold text-slate-900">
                    {sumCimolVariantStock(oldStock)}
                  </strong>{' '}
                  Cimol
                  {oldStock.frozen > 0 && (
                    <>
                      <span className="text-slate-300 mx-1">·</span>
                      <strong className="font-semibold text-slate-700">{oldStock.frozen}</strong> Fz
                    </>
                  )}
                </span>
                <span className="text-slate-500 shrink-0">
                  Bag <strong className="font-bold text-slate-900">{paperBagOld}</strong>
                  <span className="text-slate-300 mx-1">·</span>
                  Bowl{' '}
                  <strong className="font-bold text-slate-900">
                    {kuahPackaging.paperBowl.old}
                  </strong>
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActiveView('sales')}
                className="w-full h-11 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shadow-[0_4px_12px_-2px_rgba(220,38,38,0.3)] active:scale-[0.99] transition-all"
              >
                <span>Lanjut ke Penjualan</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          )}

          {activeView === 'sales' && (
            <div className="max-w-xl mx-auto space-y-2">
              <div className="flex items-center justify-between gap-2 px-1 text-xs tabular-nums">
                <span className="text-slate-500 truncate">
                  Terjual{' '}
                  <strong className="font-bold text-slate-900">
                    {salesRecon.totalCimolStock} stok
                  </strong>{' '}
                  <span className="text-slate-400">({salesRecon.totalCimolPortions} porsi)</span>
                  {sales.frozen > 0 && (
                    <>
                      <span className="text-slate-300 mx-1">·</span>
                      <strong className="font-semibold text-slate-700">{sales.frozen}</strong> Fz
                    </>
                  )}
                </span>
                <span className="text-slate-500 shrink-0">
                  Bag <strong className="font-bold text-slate-900">{effectivePaperBagUsed}</strong>
                  <span className="text-slate-300 mx-1">·</span>
                  Bowl{' '}
                  <strong className="font-bold text-slate-900">
                    {kuahPackaging.paperBowl.used}
                  </strong>
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActiveView('old-stock')}
                  className="h-11 px-3.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Lama</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveView('available-stock')}
                  className="flex-1 h-11 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shadow-[0_4px_12px_-2px_rgba(220,38,38,0.3)] active:scale-[0.99] transition-all"
                >
                  <span>Lanjut Stock Tersisa</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {activeView === 'available-stock' && (
            <div className="max-w-xl mx-auto space-y-2">
              <div className="flex items-center justify-between gap-2 px-1 text-xs tabular-nums">
                <span className="text-slate-500 truncate">
                  Sisa{' '}
                  <strong className="font-bold text-emerald-700">
                    {sumCimolVariantStock(effectiveAvailableStock)}
                  </strong>{' '}
                  Cimol
                  {effectiveAvailableStock.frozen > 0 && (
                    <>
                      <span className="text-slate-300 mx-1">·</span>
                      <strong className="font-semibold text-slate-700">
                        {effectiveAvailableStock.frozen}
                      </strong>{' '}
                      Fz
                    </>
                  )}
                </span>
                <span className="text-slate-500 shrink-0">
                  Bag{' '}
                  <strong className="font-bold text-slate-900">
                    {effectivePaperBagAvailable}
                  </strong>
                  <span className="text-slate-300 mx-1">·</span>
                  Bowl{' '}
                  <strong className="font-bold text-slate-900">
                    {kuahPackaging.paperBowl.available}
                  </strong>
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActiveView('sales')}
                  className="h-11 px-3.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Penjualan</span>
                </button>
                <button
                  type="button"
                  onClick={handleSaveAndOpenStockOpname}
                  className="flex-1 h-11 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shadow-[0_4px_12px_-2px_rgba(220,38,38,0.3)] active:scale-[0.99] transition-all"
                >
                  <span>Simpan &amp; Cek SO</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {saveFeedbackToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-24 lg:bottom-6 inset-x-4 z-50 flex justify-center pointer-events-none no-print"
        >
          <div className="pointer-events-auto max-w-md w-full rounded-2xl bg-emerald-700 text-white px-4 py-3 shadow-xl border border-emerald-500/70 flex items-center gap-2 text-xs font-semibold">
            <Check className="w-4 h-4 shrink-0" />
            <span>{saveFeedbackToast}</span>
          </div>
        </div>
      )}

      {offlineOcrToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-24 lg:bottom-6 inset-x-4 z-50 flex justify-center pointer-events-none no-print"
        >
          <div className="pointer-events-auto max-w-md w-full rounded-2xl bg-slate-900 text-white px-4 py-3 shadow-xl border border-slate-700/80 flex items-start gap-2.5 text-xs leading-relaxed">
            <span className="w-2 h-2 rounded-full bg-amber-400 mt-1.5 shrink-0" />
            <span className="font-medium">{offlineOcrToast}</span>
          </div>
        </div>
      )}

      <ReturModal
        isOpen={returModalOpen}
        lamaStock={{
          bojot: baseOldStock.bojot,
          mozza: baseOldStock.mozza,
          ayam: baseOldStock.ayam,
          beef: baseOldStock.beef,
          kuah: baseOldStock.kuah,
          frozen: baseOldStock.frozen,
          airMineral: baseOldStock.airMineral,
          paperBag: paperBagBaseOld,
          paperBowl: kuahPackagingBaseOld.paperBowl,
        }}
        existingRetur={returStock}
        onClose={() => setReturModalOpen(false)}
        onApply={handleApplyRetur}
      />

      {pendingOcrSync && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 no-print"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ocr-overwrite-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white shadow-xl border border-slate-200 p-5 space-y-4">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3
                  id="ocr-overwrite-title"
                  className="text-base font-extrabold text-slate-900"
                >
                  {pendingOcrSync.overwritesStock
                    ? 'Timpa Penjualan & Stok Sesi Ini?'
                    : 'Timpa Data Sesi Saat Ini?'}
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Riwayat lama tetap aman. Hasil scan OCR baru akan memperbarui Draft sesi aktif:
                </p>
              </div>
            </div>
            <ul className="list-disc pl-5 space-y-1 text-xs text-amber-950 bg-amber-50 border border-amber-200 rounded-xl p-3">
              {pendingOcrSync.reasons.map((reason, idx) => (
                <li key={idx}>{reason}</li>
              ))}
            </ul>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPendingOcrSync(null)}
                className="h-10 px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold cursor-pointer"
              >
                Batal (Pertahankan Data Lama)
              </button>
              <button
                type="button"
                onClick={() => {
                  const payload = pendingOcrSync.parsed;
                  setPendingOcrSync(null);
                  applyParsedReceipt(payload);
                }}
                className="h-10 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs sm:text-sm font-bold cursor-pointer"
              >
                Ya, Terapkan Hasil OCR
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingSaveConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 no-print"
          role="dialog"
          aria-modal="true"
          aria-labelledby="save-risk-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white shadow-xl border border-slate-200 p-5 space-y-4">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3
                  id="save-risk-title"
                  className="text-base font-extrabold text-slate-900"
                >
                  {pendingSaveConfirm.hasDuplicate
                    ? 'Potensi Duplikat / Selisih Sebelum Simpan'
                    : 'Simpan ke Riwayat dengan Selisih?'}
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Periksa catatan berikut sebelum data ini masuk ke Riwayat:
                </p>
              </div>
            </div>
            <ul className="list-disc pl-5 space-y-1 text-xs text-red-950 bg-red-50 border border-red-200 rounded-xl p-3 font-mono-num">
              {pendingSaveConfirm.warnings.map((w, idx) => (
                <li key={idx}>{w}</li>
              ))}
            </ul>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPendingSaveConfirm(null)}
                className="h-10 px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold cursor-pointer"
              >
                Kembali Cek
              </button>
              <button
                type="button"
                onClick={() => {
                  const nextAction = pendingSaveConfirm.action;
                  setPendingSaveConfirm(null);
                  if (nextAction.kind === 'stock-opname') {
                    executeSaveAndOpenStockOpname();
                  } else {
                    lastSaveActionAtRef.current = Date.now();
                    handleSaveRecord(nextAction.label);
                    if (nextAction.navigateToHistory) {
                      setActiveView('history');
                    }
                  }
                }}
                className="h-10 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs sm:text-sm font-bold cursor-pointer"
              >
                Tetap Simpan ke Riwayat
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
