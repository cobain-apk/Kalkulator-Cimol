export type CimolCategoryKey =
  | 'bojot'
  | 'mozza'
  | 'ayam'
  | 'beef'
  | 'kuah'
  | 'frozen'
  | 'airMineral';

export type KuahVariantKey = 'bojot' | 'mozza' | 'ayam' | 'beef';

export type CategoryStock = Record<CimolCategoryKey, number>;

export type ReturStockKey = CimolCategoryKey | 'paperBag' | 'paperBowl';

export type ReturStockMap = Partial<Record<ReturStockKey, number>>;

export type KuahPackagingKey =
  | 'paperBowl'
  | 'bumbuKaldu'
  | 'bumbuKejuPedas'
  | 'chiliOil'
  | 'pilusCikur'
  | 'sendok';

export interface SizeCount {
  besar: number;
  kecil: number;
}

export type KuahVariantsCount = Record<KuahVariantKey, number>;

export interface SalesByCategory {
  bojot: SizeCount;
  mozza: SizeCount;
  ayam: SizeCount;
  beef: SizeCount;
  kuah: number;
  frozen: number;
  airMineral: number;
  bundlingNgejuBeef?: number;
  bundlingOmset?: number;
  bundlingBreakdown?: Partial<Record<'bojot' | 'mozza' | 'ayam' | 'beef', SizeCount>>;
}

export interface PortionSizePrice {
  besar: number;
  kecil: number;
}

export interface CustomMenuPrice {
  id: string;
  name: string;
  price: number;
}

export interface PortionPrices {
  bojot: PortionSizePrice;
  mozza: PortionSizePrice;
  ayam: PortionSizePrice;
  beef: PortionSizePrice;
  kuah: number;
  mixBojotMozza: number;
  mixAyamBeef: number;
  bundlingNgejuBeef?: number;
  mix?: number;
  frozen: number;
  airMineral: number;
  customMenus?: CustomMenuPrice[];
  hiddenPriceKeys?: string[];
}

export interface PaperBagStock {
  old: number;
  baseOld?: number;
  addedNew?: number;
  used: number;
  available: number;
}

export type KuahPackagingStocks = Record<KuahPackagingKey, PaperBagStock>;

export type AppView = 'old-stock' | 'sales' | 'available-stock' | 'history' | 'stock-opname';

export interface ItemDisplayMeta {
  key: string;
  name: string;
  subtitle: string;
  imagePath: string;
  unitLabel?: string;
}

export interface CimolCategoryMeta extends ItemDisplayMeta {
  key: CimolCategoryKey;
  defaultPrice: number;
}

export interface SalesPaymentSummary {
  grossSales?: number;
  qrBca: number;
  qrBcaDretail?: number;
  qrBcaDiffNote?: string;
  tiktokGo: number;
  tiktokScanAmount?: number;
  tiktokGoDiffNote?: string;
  gofood?: number;
  posGofood?: number;
  gofoodScanAmount?: number;
  tiktokGoDiscount: number;
  cashOut?: number;
  cashOutNote?: string;
  cashIn?: number;
  posCashDretail?: number;
  totalCash?: number;
  manualTotalCash?: boolean;
  customTotalOmset?: number;
  manualTotalOmset?: boolean;
  fromOcr?: boolean;
  fromTruncatedItems?: boolean;
  fromSoRoughEstimate?: boolean;
}

export interface DetectedPayments {
  grossSales?: number;
  itemSalesAmount?: number;
  printedGrossSales?: number;
  qrBca: number;
  tiktokGo: number;
  gofood?: number;
  tiktokGoDiscount: number;
  cashOut?: number;
  cashOutNote?: string;
  cashIn?: number;
  posCash?: number;
  settlementCash?: number;
  totalCash: number;
  totalOmset: number;
  printedOmset?: number;
  printedDiscount?: number;
  totalNonTunai?: number;
  expectedTotalCash?: number;
  cashValidationDiff?: number | null;
}

export type MixVariantKey =
  | 'bojotMozza'
  | 'bojotAyam'
  | 'bojotBeef'
  | 'mozzaAyam'
  | 'mozzaBeef'
  | 'ayamBeef';

export type MixVariantsCount = Record<MixVariantKey, number>;

export interface MixItemEntry {
  name: string;
  qty: number;
  variant?: MixVariantKey;
}

export interface MixSalesCount {
  bojotMozza: number;
  bojotAyam: number;
  bojotBeef: number;
  mozzaAyam: number;
  mozzaBeef: number;
  ayamBeef: number;
  items?: MixItemEntry[];
}

export interface ReceiptSubItem {
  name: string;
  qty: number;
  category?: CimolCategoryKey | 'mix' | 'bundling';
  size?: 'besar' | 'kecil' | 'normal';
  price?: number;
  lineTotal?: number;
}

export interface ParsedItemImpact {
  name: string;
  qty: number;
  impactsText: string;
  price?: number;
  lineTotal?: number;
}

export interface ParsedStockOpnameRow {
  key: CimolCategoryKey | 'paperBag' | KuahPackagingKey;
  name: string;
  sisaKemarin: number;
  dcHariIni: number;
  penjualan: number;
  fisik: number;
}

export interface ParsedStockOpnameData {
  detected: boolean;
  soDate?: string | null;
  matchedItemsCount: number;
  baseOldStock: Partial<CategoryStock>;
  addedNewStock: Partial<CategoryStock>;
  sales: Partial<CategoryStock>;
  availableStock: Partial<CategoryStock>;
  paperBag?: {
    baseOld: number;
    addedNew: number;
    used: number;
    available: number;
  };
  kuahPackaging: Partial<
    Record<
      KuahPackagingKey,
      {
        baseOld: number;
        addedNew: number;
        used: number;
        available: number;
      }
    >
  >;
  presentCategories: CimolCategoryKey[];
  presentKuahPackagingKeys: KuahPackagingKey[];
  hasPaperBag: boolean;
  estimatedRoughOmset: number;
}

export interface OcrBlurCheckSummary {
  isBlurry: boolean;
  isLowResolution: boolean;
  isLowContrast: boolean;
  sharpnessScore: number;
  laplacianVariance: number;
  contrastSpread: number;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  warnings: string[];
  summary: string | null;
}

export interface OcrProxyDiagnostics {
  ok: boolean;
  httpStatus?: number;
  model?: string;
  finishReason?: string;
  truncated?: boolean;
  needsReview?: boolean;
  blurWarnings?: string[];
  reviewItems?: string[];
  attempts?: Array<Record<string, unknown> | string> | number;
  isDraft?: boolean;
  draftReason?: string;
  failedAttemptSummary?: string;
  lastAttemptDurationMs?: number;
  payloadKb?: number;
}

export interface OcrResult {
  rawText: string;
  subItems?: ReceiptSubItem[];
  totalItemSoldReceipt?: number | null;
  detectedBreakdown: SalesByCategory;
  kuahVariants?: KuahVariantsCount;
  mixSales?: MixSalesCount;
  detected: CategoryStock;
  detectedPayments?: DetectedPayments;
  receiptDate?: string | null;
  soData?: ParsedStockOpnameData;
  soVsReceiptDiffs?: string[];
  notes: string;
  proxyDiagnostics?: OcrProxyDiagnostics;
}

export interface ReceiptPreviewDetail {
  sourceType: 'multi-strip' | 'tablet-modal' | 'single-receipt';
  isTabletModal: boolean;
  classificationReason: string;
  paperRatioPct: number;
  boxAspectRatio: number;
  skewAngleDeg: number;
  averageConfidence: number;
  detectedCategories: string[];
  detectedSections: string[];
  cropBoundsNorm: {x: number; y: number; width: number; height: number};
  lineCount: number;
  deskMarginTrimmed?: boolean;
  receiptNo?: string | null;
}

export interface PhotoScanItem {
  id: string;
  label: string;
  dataUrl: string;
  mimeType: string;
  isPdf?: boolean;
  fileName?: string;
  status: 'ready' | 'analyzing' | 'done' | 'error';
  batchId?: string;
  ocrSource?: 'online' | 'offline';
  detectedStripCount?: number;
  stripPreviews?: string[];
  sourceType?: 'multi-strip' | 'tablet-modal' | 'single-receipt';
  isTabletModal?: boolean;
  detectedSectionLabels?: string[];
  previewDetail?: ReceiptPreviewDetail;
  blurCheck?: OcrBlurCheckSummary;
  proxyDiagnostics?: OcrProxyDiagnostics;
  draftRawText?: string;
  isDraft?: boolean;
  result?: OcrResult;
  error?: string;
}

export interface StockOpnameRow {
  id: string;
  name: string;
  categoryKey?: CimolCategoryKey | 'paperBag' | 'paperBowl';
  stockSisaKemarin: number | null;
  stockDcHariIni: number | null;
  penjualan: number | null;
  stockFisik: number | null;
}

export interface ReceiptHeaderMeta {
  outletName: string | null;
  fullOutletName: string | null;
  shiftDate: string | null;
  shortShiftDate: string | null;
  shiftTimeRange: string | null;
  operator: string | null;
  reportNo: string | null;
  rawIsoDate: string | null;
}

export interface CalculationRecord {
  id: string;
  createdAt: string;
  label: string;
  outletName?: string;
  soDate?: string;
  petugasSo?: string;
  shiftTimeRange?: string;
  reportNo?: string;
  soRows?: StockOpnameRow[];
  oldStock: CategoryStock;
  baseOldStock?: CategoryStock;
  addedNewStock?: CategoryStock;
  sales: CategoryStock;
  salesBreakdown?: SalesByCategory;
  kuahVariants?: KuahVariantsCount;
  mixSales?: MixSalesCount;
  availableStock: CategoryStock;
  returStock?: ReturStockMap;
  paperBag?: PaperBagStock;
  kuahPackaging?: KuahPackagingStocks;
  prices: CategoryStock;
  portionPrices?: PortionPrices;
  paymentSummary?: SalesPaymentSummary;
  totalOmset?: number;
  ocrText: string;
}

export interface PhysicalPhotoCountResult {
  detectedCounts: Partial<Record<CimolCategoryKey | 'paperBag', number>>;
  notes: string;
}

export interface ActiveSessionBackupData {
  prices: PortionPrices;
  paymentSummary: SalesPaymentSummary;
  receiptDate?: string;
  sessionNote?: string;
  oldStock?: CategoryStock;
  baseOldStock?: CategoryStock;
  addedNewStock?: CategoryStock;
  salesBreakdown?: SalesByCategory;
  kuahVariants?: KuahVariantsCount;
  mixSales?: MixSalesCount;
  availableStock?: CategoryStock;
  returStock?: ReturStockMap;
  paperBag?: PaperBagStock;
  kuahPackaging?: KuahPackagingStocks;
}
