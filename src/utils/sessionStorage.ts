import {
  EMPTY_MIX_SALES,
  EMPTY_PAYMENT_SUMMARY,
  EMPTY_SALES_BREAKDOWN,
  EMPTY_STOCK,
  breakdownWithKuahToTotals,
  calcPaperBagFromSales,
  hasAnyDetectedPayment,
  hasAnyMixSales,
  normalizeKuahCount,
  normalizeKuahVariants,
  normalizeMixSales,
  parseSalesReceiptWithRules,
  resolveSettlementPriorityDate,
  sumKuahVariants,
} from '../constants/categories';
import {
  extractReceiptDateFromText,
  extractReceiptHeaderMeta,
  parseReceiptFromText,
} from './receiptParser';
import {
  migrateLegacyStorageIfNeeded,
  readActiveSoId,
  readStorageJson,
  readTrimmedStorageString,
} from './Optimize';
import type {
  CalculationRecord,
  CategoryStock,
  CimolCategoryKey,
  KuahPackagingKey,
  KuahVariantsCount,
  MixSalesCount,
  ReturStockMap,
  SalesByCategory,
  SalesPaymentSummary,
} from '../types/cimol';

export const STORAGE_DRAFT_KEY = 'hitung_cimol_draft_v1';
export const STORAGE_HISTORY_KEY = 'hitung_cimol_history_v1';
export const STORAGE_PRICES_KEY = 'hitung_cimol_prices_v2';
export const STORAGE_ACTIVE_SO_ID_KEY = 'hitung_cimol_active_so_id_v1';
export const STORAGE_OCR_MODE_KEY = 'hitung_cimol_ocr_mode_v1';
export const STORAGE_OCR_MODE_EXPLICIT_KEY = 'hitung_cimol_ocr_mode_user_v1';
export const STORAGE_THEME_KEY = 'hitung_cimol_theme_v1';
export const STORAGE_SAVED_OUTLET_KEY = 'hitung_cimol_so_saved_outlet_v1';
export const STORAGE_SAVED_PETUGAS_KEY = 'hitung_cimol_so_saved_petugas_v1';

export const EMPTY_MANUAL_FLAGS: Record<CimolCategoryKey, boolean> = {
  bojot: false,
  mozza: false,
  ayam: false,
  beef: false,
  kuah: false,
  frozen: false,
  airMineral: false,
};

export interface DraftState {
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

export function loadJson<T>(key: string, fallback: T): T {
  return readStorageJson(key, fallback);
}

export function loadStoredString(key: string): string {
  return readTrimmedStorageString(key);
}

export function loadStoredPetugas(): string {
  return loadStoredString(STORAGE_SAVED_PETUGAS_KEY);
}

export function normalizeStock(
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

export function resolveInitialSalesBreakdown(draft: Partial<DraftState>): SalesByCategory {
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

export function computeInitialBootstrap() {
  migrateLegacyStorageIfNeeded();
  const savedActiveSoId = readActiveSoId();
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
        const shouldKeepReceiptOmset =
          fromText.totalOmset > 0 &&
          ((fromText.printedOmset ?? 0) > 0 ||
            (fromText.totalOmset === nextGross && nextGross > 0) ||
            (fromText.printedGrossSales ?? 0) === fromText.totalOmset);
        const nextOmset = shouldKeepReceiptOmset
          ? fromText.totalOmset
          : nextGross > 0
            ? Math.max(0, nextGross - nextDisc)
            : fromText.totalOmset > 0 && (preferText || !savedPay.manualTotalOmset)
              ? fromText.totalOmset
              : (savedPay.customTotalOmset ?? 0);

        const nextManualCash = Boolean(savedPay.manualTotalCash);
        const nextCash = nextManualCash ? (savedPay.totalCash ?? 0) : 0;
        const nextPosCashDretail =
          (fromText.posCash ?? 0) > 0
            ? Math.max(0, fromText.posCash ?? 0)
            : (savedPay.posCashDretail ?? 0);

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
          posCashDretail: nextPosCashDretail,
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
