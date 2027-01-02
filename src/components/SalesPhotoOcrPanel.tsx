import {useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Calendar,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Crop,
  Eye,
  FileText,
  ImagePlus,
  Info,
  Loader2,
  MapPin,
  Receipt,
  RefreshCw,
  RotateCw,
  ScanLine,
  ShieldCheck,
  Tablet,
  Trash2,
  WifiOff,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  EMPTY_SALES_BREAKDOWN,
  EMPTY_STOCK,
  detectTruncatedOrMissingOcrItems,
  formatRupiah,
  hasAnyDetectedPayment,
  parseSalesReceiptWithRules,
  sumKuahVariants,
  type OcrIssueItem,
} from '../constants/categories';
import {
  formatOutletDisplayLabel,
  formatShiftDateIndonesia,
  parseReceiptFromText,
} from '../utils/receiptParser';

function parseSanitizedReceipt(text: string) {
  const cleanedForParse = text
    .split(/\r?\n/)
    .filter((line) => !/^\s*BLUR_WARNING\s*:/i.test(line))
    .join('\n');
  return parseSalesReceiptWithRules(cleanedForParse, parseReceiptFromText);
}
import {
  SALES_OCR_COMPACT_UPLOAD_MAX_BYTES,
  SALES_OCR_MAX_LONG_EDGE,
  SALES_OCR_MULTI_UPLOAD_MAX_BYTES,
  SALES_OCR_UPLOAD_MAX_BYTES,
  assessSalesOcrTextQuality,
  compressSalesOcrImageForUpload,
  cropSalesOcrImage,
  estimateSalesOcrDataUrlBytes,
  extractOfflinePdfTextFromDataUrl,
  guardSuspiciousSalesNumbers,
  isPdfInput,
  isSalesOcrAlreadyPrepared,
  neatSalesOcrText,
  normalizeCropRect,
  normalizeSalesOcrFileName,
  prepareSalesOcrImage,
  processSalesOcrSequentially,
  rotateSalesOcrImage90,
  type NormalizedCropRect,
} from '../utils/salesOcrCanvas';
import {normalizeMenuItemDisplayName} from '../utils/PendukungOCRoffline';
import {
  classifyCropPreviewKind,
  countTotalDetectedStrips,
  formatSingleReceiptSlotLabel,
  formatStripSlotLabel,
  formatTabletBannerSummary,
  formatTabletSlotLabel,
} from '../utils/Mapping';
import {resetPhotoScanItemsForModeSwitch} from '../ocr/ocrContract';
import type {HybridOcrSource} from '../ocr/ocrContract';
import {getApiKeysPayload} from '../utils/apiKeys';
import {copyTextReliable} from '../utils/clipboard';
import {readTrimmedStorageString} from '../utils/Optimize';
import {useModalBehavior} from '../hooks/useModalBehavior';
import {
  executeProxyFetchWithTimeout,
  extractOcrDiagnosticMarkersFromText,
  extractTextFromGeminiProxyResponse,
  formatOcrServerError,
  getMissingGeminiProxyErrorMessage,
  isAppsScriptExecUrl,
  isCloudEndpointUnavailableError,
  isOnlineGeminiEndpointAvailable,
  resolveApiUrl,
  type GeminiProxyParsedResponse,
} from '../utils/apiConfig';
import type {
  DetectedPayments,
  KuahVariantKey,
  KuahVariantsCount,
  MixSalesCount,
  OcrBlurCheckSummary,
  OcrProxyDiagnostics,
  OcrResult,
  ParsedItemImpact,
  ParsedStockOpnameData,
  PhotoScanItem,
  ReceiptHeaderMeta,
  ReceiptPreviewDetail,
  ReceiptSubItem,
  SalesByCategory,
} from '../types/cimol';

const SAVED_OUTLET_STORAGE_KEY = 'hitung_cimol_so_saved_outlet_v1';

export interface LiveSalesValidationSummary {
  regStock: number;
  mixStock: number;
  mixPortions: number;
  kuahStock: number;
  totalCimolStock: number;
  totalCimolPortions: number;
  totalAllPortions: number;
  regPortions: number;
  paperBagAuto: number;
  paperBowlAuto: number;
  effectivePaperBagUsed: number;
  manualPaperBagUsed: boolean;
  internalStockDiff: number;
  calculatedOmset: number;
  parsedItemsOmset: number;
  itemSalesReceipt: number;
  receiptQty: number | null;
  qtyMismatch: boolean;
  itemSalesMismatch: boolean;
  bagManualMismatch: boolean;
  isFromSoRoughEstimate?: boolean;
  hasExplicitKuahOrBowlKeyword: boolean;
  actionIssues: OcrIssueItem[];
  hasPaymentMethods: boolean;
  posCashMethod: number;
  qrBca: number;
  tiktokGoNet: number;
  gofood: number;
  discountBill: number;
  cashOut: number;
  cashOutNote?: string;
  cashIn: number;
  expectedCash: number;
  totalMethodPaymentSum: number;
  paymentTargetOmset: number;
  paymentMatch: boolean;
}

interface SalesPhotoOcrPanelProps {
  ocrText: string;
  onOcrTextChange: (text: string) => void;
  onSyncParsedReceipt: (parsed: {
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
  }) => void;
  photos?: PhotoScanItem[];
  onPhotosChange?: React.Dispatch<React.SetStateAction<PhotoScanItem[]>>;
  onOfflineOcrBlocked?: () => void;
  ocrMode?: HybridOcrSource;
  savedOutletName?: string;
  receiptDate?: string | null;
  onQuickAddKuah?: (variant: KuahVariantKey, qty?: number, unitPrice?: number) => void;
  liveSummary?: LiveSalesValidationSummary;
}

function buildCombinedOcrText(items: PhotoScanItem[]): string {
  const doneWithText = items
    .map((item, idx) => ({item, index: idx + 1}))
    .filter((entry) => entry.item.status === 'done' && entry.item.result?.rawText.trim());

  if (doneWithText.length === 0) return '';
  if (doneWithText.length === 1) return doneWithText[0].item.result?.rawText.trim() ?? '';

  return doneWithText
    .map((entry) => `[Foto ${entry.index}]\n${entry.item.result?.rawText.trim() ?? ''}`)
    .join('\n\n');
}

function isPdfFile(file: File): boolean {
  return (
    file.type === 'application/pdf' ||
    file.name.toLowerCase().endsWith('.pdf')
  );
}

const OCR_PHOTO_TIMEOUT_MS = 65_000;
const ONLINE_PER_ATTEMPT_TIMEOUT_MS = 28_000;
const ONLINE_COMPACT_ATTEMPT_TIMEOUT_MS = 24_000;
const FILE_PREP_TIMEOUT_MS = 35_000;

class OnlineOcrAttemptError extends Error {
  diagnostics: OcrProxyDiagnostics;

  constructor(message: string, diagnostics: OcrProxyDiagnostics) {
    super(message);
    this.name = 'OnlineOcrAttemptError';
    this.diagnostics = diagnostics;
  }
}

function runWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, timeoutMs);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function readPdfAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca file PDF Z-Report dari perangkat.'));
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error('Format file PDF tidak valid.'));
        return;
      }
      resolve(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function buildOcrProxyDiagnostics(
  parsed: GeminiProxyParsedResponse,
  httpStatus: number,
  rawText: string,
  serverErrorMsg?: string,
  extra?: Partial<OcrProxyDiagnostics>,
): OcrProxyDiagnostics {
  const textMarkers = extractOcrDiagnosticMarkersFromText(rawText);
  const blurWarnings = Array.from(
    new Set([...(parsed.blurWarnings ?? []), ...textMarkers.blurWarnings]),
  );
  const reviewItems = Array.from(
    new Set([...(parsed.reviewItems ?? []), ...textMarkers.reviewItems]),
  );
  const finishReason = parsed.finishReason?.trim() || undefined;
  const isTruncated = Boolean(
    parsed.truncated === true ||
      (finishReason && /^(?:MAX_TOKENS|LENGTH|RECITATION)$/i.test(finishReason)),
  );
  const effectiveStatus =
    typeof parsed.status === 'number' && parsed.status >= 400
      ? parsed.status
      : httpStatus;
  const isFailedStatus = effectiveStatus >= 400 || parsed.ok === false;
  const isDraft = Boolean(isFailedStatus || isTruncated);
  const needsReview = Boolean(
    parsed.needsReview ||
      isDraft ||
      blurWarnings.length > 0 ||
      reviewItems.length > 0,
  );

  let draftReason: string | undefined;
  if (isTruncated && isFailedStatus) {
    draftReason = `Status ${effectiveStatus} & pembacaan terpotong (${finishReason || 'truncated'}).`;
  } else if (isTruncated) {
    draftReason = `Pembacaan AI terpotong (${finishReason || 'truncated: true'}) — disimpan sebagai Draft agar rekap lama tidak tertimpa.`;
  } else if (effectiveStatus === 422) {
    draftReason =
      serverErrorMsg ||
      parsed.error ||
      'Server mengembalikan status 422 (hasil OCR perlu dicek ulang) — disimpan sebagai Draft.';
  } else if (isFailedStatus) {
    draftReason =
      serverErrorMsg ||
      parsed.error ||
      `Status HTTP ${effectiveStatus} — disimpan sebagai Draft.`;
  }

  return {
    ok: !isFailedStatus,
    httpStatus: effectiveStatus,
    model: parsed.model ?? extra?.model,
    finishReason,
    truncated: isTruncated,
    needsReview,
    blurWarnings,
    reviewItems,
    attempts: parsed.attempts ?? extra?.attempts,
    isDraft,
    draftReason,
    failedAttemptSummary: extra?.failedAttemptSummary,
    lastAttemptDurationMs: extra?.lastAttemptDurationMs,
    payloadKb: extra?.payloadKb,
  };
}

function formatAttemptsSummary(
  attempts?: Array<Record<string, unknown> | string> | number,
): string | null {
  if (typeof attempts === 'number' && Number.isFinite(attempts)) {
    return `${attempts} percobaan`;
  }
  if (!Array.isArray(attempts) || attempts.length === 0) return null;
  const labels = attempts
    .map((entry) => {
      if (typeof entry === 'string') return entry;
      if (entry && typeof entry === 'object') {
        const m = typeof entry.model === 'string' ? entry.model : '';
        const lbl = typeof entry.label === 'string' ? entry.label : '';
        const st =
          typeof entry.status === 'number' || typeof entry.status === 'string'
            ? String(entry.status)
            : '';
        const dur =
          typeof entry.durationMs === 'number' && entry.durationMs > 0
            ? `${(entry.durationMs / 1000).toFixed(1)} dtk`
            : '';
        const kb =
          typeof entry.payloadKb === 'number' && entry.payloadKb > 0
            ? `${entry.payloadKb} KB`
            : '';
        const metaParts = [st ? `HTTP ${st}` : '', dur, kb].filter(Boolean);
        const prefix = lbl && m ? `[${lbl}] ${m}` : m || lbl;
        if (prefix && metaParts.length > 0) return `${prefix} (${metaParts.join(', ')})`;
        if (prefix) return prefix;
        if (metaParts.length > 0) return metaParts.join(', ');
      }
      return '';
    })
    .filter(Boolean);
  return labels.length > 0
    ? `${attempts.length} percobaan: ${labels.join(' → ')}`
    : `${attempts.length} percobaan`;
}

interface DraftOcrScanState {
  rawText: string;
  reason: string;
  diagnostics: OcrProxyDiagnostics;
  sourceLabel: string;
}

export function SalesPhotoOcrPanel({
  ocrText,
  onOcrTextChange,
  onSyncParsedReceipt,
  photos: controlledPhotos,
  onPhotosChange,
  ocrMode = 'online',
  savedOutletName,
  receiptDate,
  onQuickAddKuah,
  liveSummary,
}: SalesPhotoOcrPanelProps) {
  const nativeCameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);

  const [localPhotos, setLocalPhotos] = useState<PhotoScanItem[]>([]);
  const photos = controlledPhotos ?? localPhotos;
  const setPhotos = onPhotosChange ?? setLocalPhotos;

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedText, setCopiedText] = useState(false);
  const [syncToast, setSyncToast] = useState<string | null>(null);
  const [noItemsWarning, setNoItemsWarning] = useState(false);
  const [syncGuardWarnings, setSyncGuardWarnings] = useState<string[]>([]);
  const [isOcrTextOpen, setIsOcrTextOpen] = useState(false);
  const [showStripPreview, setShowStripPreview] = useState(false);
  const [isItemImpactsOpen, setIsItemImpactsOpen] = useState(false);
  const [lastOcrSource, setLastOcrSource] = useState<'online' | 'offline' | null>(null);
  const [lastScanFailed, setLastScanFailed] = useState(false);
  const [lastSyncedText, setLastSyncedText] = useState<string>(ocrText);
  const [isPreparingFiles, setIsPreparingFiles] = useState(false);
  const [isScanningOcr, setIsScanningOcr] = useState(false);
  const [scanningAttemptLabel, setScanningAttemptLabel] = useState<string | null>(null);
  const [draftScan, setDraftScan] = useState<DraftOcrScanState | null>(null);
  const [isDraftTextOpen, setIsDraftTextOpen] = useState(false);
  const [lastScanDiagnostics, setLastScanDiagnostics] = useState<OcrProxyDiagnostics | null>(null);
  const [failedDiagnostics, setFailedDiagnostics] = useState<OcrProxyDiagnostics | null>(null);
  const [cropModalPhotoId, setCropModalPhotoId] = useState<string | null>(null);
  const [cropRect, setCropRect] = useState<NormalizedCropRect>({
    x: 0.04,
    y: 0.04,
    width: 0.92,
    height: 0.92,
  });
  const [cropImgNaturalSize, setCropImgNaturalSize] = useState<{w: number; h: number} | null>(null);
  const [zoomedPreview, setZoomedPreview] = useState<{
    url: string;
    title: string;
    subtitle: string;
    isTablet: boolean;
    detail?: ReceiptPreviewDetail;
  } | null>(null);
  const [zoomFitMode, setZoomFitMode] = useState<'fit' | 'actual'>('fit');
  const [isApplyingCrop, setIsApplyingCrop] = useState(false);
  const cropPreviewContainerRef = useRef<HTMLDivElement | null>(null);
  const cropDragStartRef = useRef<{startX: number; startY: number} | null>(null);

  const {maxSheetHeight: cropMaxSheetHeight} = useModalBehavior(
    Boolean(cropModalPhotoId),
    () => {
      if (!isApplyingCrop) {
        setCropModalPhotoId(null);
      }
    },
    !isApplyingCrop,
  );

  // Lazy mount-only parse cache shared across all initial state hooks (1 parse instead of 7)
  let mountParsedCache: ReturnType<typeof parseSanitizedReceipt> | null | undefined;
  const getMountParsed = () => {
    if (mountParsedCache === undefined) {
      mountParsedCache = ocrText.trim() ? parseSanitizedReceipt(ocrText) : null;
    }
    return mountParsedCache;
  };

  const [syncedHeaderMeta, setSyncedHeaderMeta] = useState<ReceiptHeaderMeta | null>(
    () => getMountParsed()?.headerMeta ?? null,
  );
  const [syncedImpacts, setSyncedImpacts] = useState<ParsedItemImpact[]>(
    () => getMountParsed()?.itemImpacts ?? [],
  );
  const [syncedReceiptTotal, setSyncedReceiptTotal] = useState<number | null>(
    () => getMountParsed()?.totalItemSoldReceipt ?? null,
  );
  const [syncedSubItemsQty, setSyncedSubItemsQty] = useState<number>(() => {
    const parsed = getMountParsed();
    return parsed ? parsed.subItems.reduce((s, it) => s + it.qty, 0) : 0;
  });
  const [syncedItemSalesReceipt, setSyncedItemSalesReceipt] = useState<number>(
    () => getMountParsed()?.detectedPayments.grossSales ?? 0,
  );
  const [syncedItemsOmset, setSyncedItemsOmset] = useState<number>(
    () => getMountParsed()?.parsedItemsOmset ?? 0,
  );
  const [syncedSubItems, setSyncedSubItems] = useState<ReceiptSubItem[]>(
    () => getMountParsed()?.subItems ?? [],
  );
  const [syncedKuahVariants, setSyncedKuahVariants] = useState<KuahVariantsCount>(
    () => getMountParsed()?.kuahVariants ?? {bojot: 0, mozza: 0, ayam: 0, beef: 0},
  );
  const [syncedDetectedPayments, setSyncedDetectedPayments] = useState<DetectedPayments | null>(
    () => getMountParsed()?.detectedPayments ?? null,
  );
  const [syncedSoDiffs, setSyncedSoDiffs] = useState<string[]>(
    () => getMountParsed()?.soVsReceiptDiffs ?? [],
  );
  const [syncedSoSummary, setSyncedSoSummary] = useState<string | null>(() => {
    const p = getMountParsed();
    if (!p?.soData?.detected) return null;
    return p.hasDretailData
      ? `✓ Stock Lama & Stock Fisik (${p.soData.matchedItemsCount} barang) diisi dari Stock Opname; penjualan & keuangan tetap mengikuti Struk Dretail.`
      : `✓ Stock Opname (${p.soData.matchedItemsCount} barang) diterapkan ke Stock Lama, Penjualan & Stock Tersedia (Estimasi Kasar).`;
  });

  const syncToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedTextTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scanEpochRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const isPreparingRef = useRef<boolean>(false);
  const isScanningRef = useRef<boolean>(false);
  const activeOfflineWorkerPromiseRef = useRef<Promise<unknown> | null>(null);
  const activeScanItemIdsRef = useRef<Set<string>>(new Set());
  const originalFilesRef = useRef<Map<string, File>>(new Map());
  const photosRef = useRef<PhotoScanItem[]>(photos);
  photosRef.current = photos;
  const onSyncRef = useRef(onSyncParsedReceipt);
  onSyncRef.current = onSyncParsedReceipt;

  const isPhotoScannedValid = (p: PhotoScanItem) =>
    p.status === 'done' && Boolean(p.result?.rawText?.trim());
  const analyzingCount = photos.filter((p) => p.status === 'analyzing').length;
  const errorCount = photos.filter((p) => p.status === 'error').length;
  const pendingCount = photos.filter((p) => !isPhotoScannedValid(p)).length;
  const isBusy = isPreparingFiles || isScanningOcr || analyzingCount > 0;
  const isDirty = ocrText.trim() !== lastSyncedText.trim();

  useEffect(() => {
    const hasText = Boolean(ocrText.trim());

    if (!hasText && photos.length === 0) {
      setSyncedHeaderMeta(null);
      setSyncedImpacts([]);
      setSyncedSubItemsQty(0);
      setSyncedReceiptTotal(null);
      setSyncedItemSalesReceipt(0);
      setSyncedItemsOmset(0);
      setSyncedSubItems([]);
      setSyncedKuahVariants({bojot: 0, mozza: 0, ayam: 0, beef: 0});
      setSyncedDetectedPayments(null);
      setSyncedSoDiffs([]);
      setSyncedSoSummary(null);
      setLastSyncedText('');
      setLastOcrSource(null);
      setNoItemsWarning(false);
      setSyncGuardWarnings([]);
      setShowStripPreview(false);
      setSyncToast(null);
      setErrorMsg(null);
      setLastScanDiagnostics(null);
      setFailedDiagnostics(null);
    }
  }, [ocrText, photos.length]);

  const prevOcrModeRef = useRef<HybridOcrSource>(ocrMode);
  useEffect(() => {
    if (prevOcrModeRef.current === ocrMode) return;
    prevOcrModeRef.current = ocrMode;
    scanEpochRef.current += 1;
    setErrorMsg(null);
    setLastOcrSource(null);
    setShowStripPreview(false);
    setDraftScan(null);
    setLastScanDiagnostics(null);
    setFailedDiagnostics(null);
    setScanningAttemptLabel(null);
    setPhotos((prev) => {
      const next = resetPhotoScanItemsForModeSwitch(prev);
      photosRef.current = next;
      return next;
    });
  }, [ocrMode, setPhotos]);

  useEffect(() => {
    isMountedRef.current = true;
    if (
      !isScanningRef.current &&
      photosRef.current.some((p) => p.status === 'analyzing')
    ) {
      const recovered = photosRef.current.map((p) =>
        p.status === 'analyzing' ? {...p, status: 'ready' as const} : p,
      );
      photosRef.current = recovered;
      setPhotos(recovered);
    }
    return () => {
      isMountedRef.current = false;
      isScanningRef.current = false;
      isPreparingRef.current = false;
      activeScanItemIdsRef.current.clear();
      if (syncToastTimerRef.current) {
        clearTimeout(syncToastTimerRef.current);
      }
      if (copiedTextTimerRef.current) {
        clearTimeout(copiedTextTimerRef.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const showSyncToast = (prefix = '✓ Data berhasil disinkronkan ulang') => {
    const timeStr = new Intl.DateTimeFormat('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date());
    setSyncToast(`${prefix} (${timeStr})`);
    if (syncToastTimerRef.current) {
      clearTimeout(syncToastTimerRef.current);
    }
    syncToastTimerRef.current = setTimeout(() => {
      setSyncToast(null);
      syncToastTimerRef.current = null;
    }, 3500);
  };

  /**
   * SATU PINTU TUNGGAL: `syncReceiptText(rawText)`
   * Selalu me-reset hasil parsing sebelumnya lalu mem-parsing `rawText` dari nol,
   * baik dipanggil otomatis setelah OCR selesai maupun saat tombol "Sinkronisasi" diklik.
   */
  const syncReceiptText = (
    rawText: string,
    options?: {allowResetOnEmpty?: boolean},
  ): {
    foundItemsCount: number;
    hasPayments: boolean;
    syncSuccess: boolean;
    parsed: ReturnType<typeof parseSanitizedReceipt>;
  } => {
    const allowResetOnEmpty = Boolean(options?.allowResetOnEmpty);

    // 1. Parse rawText dari nol (pra-pemrosesan, potong modifier, split titik, deduplikasi, keuangan, SO)
    // tanpa pernah mengubah/memotong isi rawText di kotak teks.
    const rawParsed = parseSanitizedReceipt(rawText);
    const {sanitized: parsed, warnings: guardWarnings} = guardSuspiciousSalesNumbers(rawParsed);
    setSyncGuardWarnings(guardWarnings);
    const finalSubItems = parsed.subItems;
    const finalBreakdown = parsed.detectedBreakdown;
    const finalKuahVariants = parsed.kuahVariants;
    const finalMixSales = parsed.mixSales;
    const finalPayments = parsed.detectedPayments;
    const finalItemsOmset = parsed.parsedItemsOmset;
    const finalImpacts = parsed.itemImpacts;
    const finalQtySum = finalSubItems.reduce((s, it) => s + it.qty, 0);
    const finalReceiptTotal = parsed.totalItemSoldReceipt;
    const effectiveKuahCount =
      sumKuahVariants(finalKuahVariants) || Math.max(0, Math.round(finalBreakdown.kuah ?? 0));

    const breakdownTotalUnits =
      finalBreakdown.bojot.besar +
      finalBreakdown.bojot.kecil +
      finalBreakdown.mozza.besar +
      finalBreakdown.mozza.kecil +
      finalBreakdown.ayam.besar +
      finalBreakdown.ayam.kecil +
      finalBreakdown.beef.besar +
      finalBreakdown.beef.kecil +
      effectiveKuahCount +
      finalBreakdown.frozen +
      finalBreakdown.airMineral +
      finalMixSales.bojotMozza +
      finalMixSales.bojotAyam +
      finalMixSales.bojotBeef +
      finalMixSales.mozzaAyam +
      finalMixSales.mozzaBeef +
      finalMixSales.ayamBeef;

    const soCount = parsed.soData?.detected ? parsed.soData.matchedItemsCount : 0;
    const foundItemsCount =
      (finalSubItems.length > 0 ? finalQtySum : breakdownTotalUnits) + soCount;
    const hasPayments = hasAnyDetectedPayment(finalPayments);
    const syncSuccess = foundItemsCount > 0 || hasPayments;

    // Bila input gagal terbaca / tidak memuat item maupun angka pembayaran (dan bukan hapus eksplisit),
    // tampilkan peringatan jelas tanpa mengarang angka atau menimpa state Hitung Cimol yang sudah ada.
    if (!syncSuccess && !allowResetOnEmpty) {
      setNoItemsWarning(rawText.trim().length > 0);
      setLastScanFailed(rawText.trim().length > 0);
      return {foundItemsCount: 0, hasPayments: false, syncSuccess: false, parsed};
    }

    // 2. Reset tampilan sinkronisasi sebelumnya lalu terapkan hasil baru (atau reset eksplisit)
    const nextSoDiffs = parsed.soVsReceiptDiffs ?? [];
    const nextSoSummary = parsed.soData?.detected
      ? parsed.hasDretailData
        ? `✓ Stock Lama & Stock Fisik (${parsed.soData.matchedItemsCount} barang) diisi dari Stock Opname; penjualan & keuangan tetap mengikuti Struk Dretail.`
        : `✓ Stock Opname (${parsed.soData.matchedItemsCount} barang) diterapkan ke Stock Lama, Penjualan & Stock Tersedia (Estimasi Kasar).`
      : null;

    setSyncedHeaderMeta(rawText.trim() && syncSuccess ? parsed.headerMeta : null);
    setSyncedImpacts(finalImpacts);
    setSyncedSubItemsQty(finalQtySum);
    setSyncedReceiptTotal(finalReceiptTotal);
    setSyncedItemSalesReceipt(finalPayments.itemSalesAmount ?? finalPayments.grossSales ?? 0);
    setSyncedItemsOmset(finalItemsOmset);
    setSyncedSubItems(finalSubItems);
    setSyncedKuahVariants(finalKuahVariants);
    setSyncedDetectedPayments(hasPayments ? finalPayments : null);
    setSyncedSoDiffs(nextSoDiffs);
    setSyncedSoSummary(nextSoSummary);
    setLastSyncedText(rawText);
    setIsItemImpactsOpen(false);
    setNoItemsWarning(false);
    if (syncSuccess || allowResetOnEmpty) {
      setLastScanFailed(false);
    }

    onSyncRef.current({
      subItems: finalSubItems,
      parsedItemsOmset: finalItemsOmset,
      totalItemSoldReceipt: finalReceiptTotal,
      detectedBreakdown: {
        ...finalBreakdown,
        kuah: effectiveKuahCount,
      },
      kuahVariants: finalKuahVariants,
      mixSales: finalMixSales,
      detectedPayments: finalPayments,
      receiptDate: parsed.receiptDate,
      stockOpnameDate: parsed.stockOpnameDate,
      outletName: parsed.outletName,
      operatorName: parsed.operatorName,
      headerMeta: parsed.headerMeta,
      hasDretailData: parsed.hasDretailData,
      soData: parsed.soData,
      soVsReceiptDiffs: nextSoDiffs,
      allowResetOnEmpty,
    });

    return {foundItemsCount, hasPayments, syncSuccess, parsed};
  };

  /**
   * Mencegah antrean worker Tesseract menumpuk bila panggilan offline sebelumnya
   * belum selesai saat timeout UI tercapai.
   */
  const runGuardedOfflineOcr = async (
    file: File,
    timeoutMs: number,
  ): Promise<{rawText: string; engine: 'online' | 'offline'}> => {
    const existingWorkerTask = activeOfflineWorkerPromiseRef.current;
    if (existingWorkerTask) {
      let cleared = false;
      await Promise.race([
        existingWorkerTask.then(
          () => {
            cleared = true;
          },
          () => {
            cleared = true;
          },
        ),
        new Promise<void>((resolve) => setTimeout(resolve, 6_000)),
      ]);
      if (!cleared && activeOfflineWorkerPromiseRef.current === existingWorkerTask) {
        throw new Error(
          'Mesin OCR offline masih menyelesaikan antrean sebelumnya. Tunggu beberapa detik atau gunakan mode Online.',
        );
      }
    }

    const offlinePromise = import('../ocr/ocrRouter').then(({routeOcr}) =>
      routeOcr(file, 'offline'),
    );
    activeOfflineWorkerPromiseRef.current = offlinePromise;
    void offlinePromise.finally(() => {
      if (activeOfflineWorkerPromiseRef.current === offlinePromise) {
        activeOfflineWorkerPromiseRef.current = null;
      }
    });

    return runWithTimeout(
      offlinePromise,
      timeoutMs,
      'Waktu baca foto habis (melebihi 65 detik). Coba tekan "Ulangi" atau gunakan foto yang lebih jelas.',
    );
  };

  const executeSalesOcrOnlineRequest = async (
    sourceEntries: Array<{dataUrl: string; mimeType: string; fileName?: string}>,
    perAttemptTimeoutMs = ONLINE_PER_ATTEMPT_TIMEOUT_MS,
    isPdfRequest = false,
    requestOptions?: {
      preserveTallStrips?: boolean;
      compactEntries?: Array<{dataUrl: string; mimeType: string; fileName?: string}>;
      isPartialBatch?: boolean;
    },
  ): Promise<{
    rawText: string;
    engine: 'online';
    diagnostics: OcrProxyDiagnostics;
  }> => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      throw new Error(
        isPdfRequest
          ? 'Koneksi internet diperlukan untuk OCR online (baca PDF Z-Report).'
          : 'Koneksi internet diperlukan untuk OCR online. Hubungkan internet lalu tekan "Ulangi", atau klik tombol "Coba OCR Lokal (Tesseract)". Data di layar tetap aman.',
      );
    }
    if (!isOnlineGeminiEndpointAvailable()) {
      throw new Error(getMissingGeminiProxyErrorMessage());
    }
    if (sourceEntries.length === 0) {
      throw new Error('Data gambar/PDF untuk OCR kosong.');
    }

    const targetUrl = resolveApiUrl('/api/ocr-sales');
    const fallbackModelLabel = isAppsScriptExecUrl(targetUrl)
      ? 'Code.gs (auto-fallback)'
      : 'Server Gemini (auto-fallback)';
    const clientAttempts: Array<Record<string, unknown>> = [];

    const buildCompactEntries = async (
      srcEntries: Array<{dataUrl: string; mimeType: string; fileName?: string}>,
      maxLongEdge: number,
      maxBytesPerImage: number,
    ): Promise<{
      compressed: Array<{dataUrl: string; mimeType: string; fileName?: string}>;
      totalKb: number;
    }> => {
      if (isPdfRequest) {
        const pdfBytes = srcEntries.reduce(
          (sum, e) => sum + estimateSalesOcrDataUrlBytes(e.dataUrl),
          0,
        );
        return {
          compressed: srcEntries,
          totalKb: Math.max(1, Math.round(pdfBytes / 1024)),
        };
      }
      const compressed: Array<{dataUrl: string; mimeType: string; fileName?: string}> = [];
      let totalBytes = 0;
      for (const entry of srcEntries) {
        const packed = await compressSalesOcrImageForUpload(entry.dataUrl, {
          maxLongEdge,
          maxBytes: maxBytesPerImage,
          fileName: entry.fileName || 'receipt.jpg',
          mimeType: entry.mimeType || 'image/jpeg',
        });
        totalBytes += packed.estimatedBytes || estimateSalesOcrDataUrlBytes(packed.dataUrl);
        compressed.push({
          dataUrl: packed.dataUrl,
          mimeType: packed.mimeType || 'image/jpeg',
          fileName: entry.fileName,
        });
      }
      return {
        compressed,
        totalKb: Math.max(1, Math.round(totalBytes / 1024)),
      };
    };

    const runSingleOnlineAttempt = async (
      attemptNumber: number,
      attemptLabel: string,
      entries: Array<{dataUrl: string; mimeType: string; fileName?: string}>,
      payloadKb: number,
      attemptTimeoutMs: number,
    ): Promise<
      | {
          kind: 'success';
          rawText: string;
          diagnostics: OcrProxyDiagnostics;
        }
      | {
          kind: 'draft';
          rawText: string;
          diagnostics: OcrProxyDiagnostics;
        }
      | {
          kind: 'error';
          retryable: boolean;
          message: string;
          diagnostics: OcrProxyDiagnostics;
        }
    > => {
      const attemptStart = Date.now();
      const timeoutSecs = Math.max(1, Math.round(attemptTimeoutMs / 1000));
      if (isMountedRef.current) {
        setScanningAttemptLabel(
          `Percobaan ${attemptNumber} (${attemptLabel} · ${payloadKb} KB · maks ${timeoutSecs} dtk)...`,
        );
      }

      const payloadBody =
        entries.length > 1
          ? {
              endpoint: '/api/ocr-sales',
              images: entries.map((e) => ({
                imageBase64: e.dataUrl,
                mimeType: e.mimeType || 'image/jpeg',
              })),
              mimeType: entries[0].mimeType || 'image/jpeg',
              ...(requestOptions?.isPartialBatch ? {isPartialBatch: true} : {}),
              apiKeys: getApiKeysPayload(),
            }
          : {
              endpoint: '/api/ocr-sales',
              imageBase64: entries[0].dataUrl,
              mimeType:
                entries[0].mimeType ||
                (isPdfRequest ? 'application/pdf' : 'image/jpeg'),
              ...(requestOptions?.isPartialBatch ? {isPartialBatch: true} : {}),
              apiKeys: getApiKeysPayload(),
            };

      let response: Response;
      try {
        response = await executeProxyFetchWithTimeout(
          targetUrl,
          '/api/ocr-sales',
          {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(payloadBody),
          },
          attemptTimeoutMs,
        );
      } catch (fetchErr) {
        const durationMs = Date.now() - attemptStart;
        const rawErrMsg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
        const isTimeout = /HTTP\s*408|timeout|habis|abort|terlalu lambat/i.test(rawErrMsg);
        const statusCode = isTimeout ? 408 : 0;
        const attemptEntry = {
          attempt: attemptNumber,
          label: attemptLabel,
          model: fallbackModelLabel,
          status: statusCode,
          durationMs,
          payloadKb,
          error: isTimeout ? `Timeout > ${timeoutSecs} dtk` : rawErrMsg.slice(0, 120),
        };
        clientAttempts.push(attemptEntry);

        const formattedErr = formatOcrServerError(
          fetchErr,
          isPdfRequest
            ? 'Gagal menghubungi server OCR PDF.'
            : 'Gagal menghubungi server OCR Online.',
          targetUrl,
        );
        const retryable =
          !isPdfRequest &&
          attemptNumber === 1 &&
          (isTimeout || isCloudEndpointUnavailableError(fetchErr));

        return {
          kind: 'error',
          retryable,
          message: formattedErr,
          diagnostics: {
            ok: false,
            httpStatus: statusCode,
            model: fallbackModelLabel,
            attempts: [...clientAttempts],
            lastAttemptDurationMs: durationMs,
            payloadKb,
            failedAttemptSummary: formatAttemptsSummary(clientAttempts) ?? undefined,
          },
        };
      }

      const durationMs = Date.now() - attemptStart;
      const responseText = await response.text().catch(() => '');
      let jsonPayload: unknown = null;
      if (responseText) {
        try {
          jsonPayload = JSON.parse(responseText);
        } catch {
          jsonPayload = null;
        }
      }

      const parsed = extractTextFromGeminiProxyResponse(jsonPayload ?? responseText);
      const rawText = (parsed.rawText ?? '').trim();
      const rawSnippet = responseText
        ? responseText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180)
        : '';
      const errObj = jsonPayload as Record<string, unknown> | null;
      const serverError =
        parsed.error ||
        (typeof errObj?.error === 'string' && errObj.error.trim()) ||
        (typeof errObj?.message === 'string' && errObj.message.trim()) ||
        rawSnippet ||
        `HTTP Error ${response.status}`;

      const serverAttemptList =
        Array.isArray(parsed.attempts) && parsed.attempts.length > 0
          ? parsed.attempts
          : undefined;
      const fallbackAttemptEntry = {
        attempt: attemptNumber,
        label: attemptLabel,
        model: parsed.model || fallbackModelLabel,
        status:
          typeof parsed.status === 'number' && parsed.status >= 400
            ? parsed.status
            : response.status,
        durationMs,
        payloadKb,
      };
      clientAttempts.push(fallbackAttemptEntry);
      const combinedAttempts = serverAttemptList ?? [...clientAttempts];

      const diagnostics = buildOcrProxyDiagnostics(
        parsed,
        response.status,
        rawText,
        !response.ok || parsed.ok === false ? String(serverError) : undefined,
        {
          model: parsed.model || fallbackModelLabel,
          attempts: combinedAttempts,
          lastAttemptDurationMs: durationMs,
          payloadKb,
          failedAttemptSummary: formatAttemptsSummary(combinedAttempts) ?? undefined,
        },
      );

      // Bila status gagal 422 atau truncated: pertahankan sebagai Draft dengan diagnostik lengkap
      const isSoftDraftCase =
        diagnostics.isDraft &&
        (diagnostics.httpStatus === 422 ||
          diagnostics.truncated === true ||
          Boolean(rawText) ||
          (diagnostics.blurWarnings?.length ?? 0) > 0 ||
          (diagnostics.reviewItems?.length ?? 0) > 0);

      if (isSoftDraftCase) {
        return {
          kind: 'draft',
          rawText,
          diagnostics,
        };
      }

      if (!response.ok || parsed.ok === false) {
        const effStatus = diagnostics.httpStatus ?? response.status;
        const retryable =
          !isPdfRequest &&
          attemptNumber === 1 &&
          [408, 429, 500, 502, 503, 504].includes(effStatus);
        return {
          kind: 'error',
          retryable,
          message: formatOcrServerError(
            serverError,
            isPdfRequest
              ? `HTTP Error ${response.status} saat membaca PDF di server.`
              : `HTTP Error ${response.status} saat membaca foto di server.`,
            targetUrl,
          ),
          diagnostics,
        };
      }

      if (!rawText) {
        const modelLabel = parsed.model ? ` (Model: ${parsed.model})` : '';
        return {
          kind: 'error',
          retryable: !isPdfRequest && attemptNumber === 1,
          message: formatOcrServerError(
            `Hasil pembacaan ${isPdfRequest ? 'PDF' : 'foto'} kosong dari server proxy Gemini${modelLabel} [HTTP ${response.status}].`,
            `Hasil pembacaan ${isPdfRequest ? 'PDF' : 'foto'} kosong dari server.`,
            targetUrl,
          ),
          diagnostics,
        };
      }

      return {
        kind: 'success',
        rawText,
        diagnostics,
      };
    };

    const primaryMaxBytes =
      sourceEntries.length > 1 ? SALES_OCR_MULTI_UPLOAD_MAX_BYTES : SALES_OCR_UPLOAD_MAX_BYTES;
    const primaryMaxEdge = sourceEntries.length > 1 ? 1360 : SALES_OCR_MAX_LONG_EDGE;
    const pack1 = requestOptions?.preserveTallStrips
      ? {
          compressed: sourceEntries,
          totalKb: Math.max(
            1,
            Math.round(
              sourceEntries.reduce((sum, e) => sum + estimateSalesOcrDataUrlBytes(e.dataUrl), 0) /
                1024,
            ),
          ),
        }
      : await buildCompactEntries(sourceEntries, primaryMaxEdge, primaryMaxBytes);

    const attempt1 = await runSingleOnlineAttempt(
      1,
      'Standar',
      pack1.compressed,
      pack1.totalKb,
      perAttemptTimeoutMs,
    );
    if (attempt1.kind === 'success' || attempt1.kind === 'draft') {
      return {
        rawText: attempt1.rawText,
        engine: 'online',
        diagnostics: attempt1.diagnostics,
      };
    }

    if (attempt1.retryable) {
      const compactBytes =
        sourceEntries.length > 1 ? 120_000 : SALES_OCR_COMPACT_UPLOAD_MAX_BYTES;
      const pack2 =
        requestOptions?.preserveTallStrips &&
        requestOptions.compactEntries &&
        requestOptions.compactEntries.length > 0
          ? {
              compressed: requestOptions.compactEntries,
              totalKb: Math.max(
                1,
                Math.round(
                  requestOptions.compactEntries.reduce(
                    (sum, e) => sum + estimateSalesOcrDataUrlBytes(e.dataUrl),
                    0,
                  ) / 1024,
                ),
              ),
            }
          : await buildCompactEntries(sourceEntries, 1080, compactBytes);
      const attempt2 = await runSingleOnlineAttempt(
        2,
        'Ringkas',
        pack2.compressed,
        pack2.totalKb,
        ONLINE_COMPACT_ATTEMPT_TIMEOUT_MS,
      );
      if (attempt2.kind === 'success' || attempt2.kind === 'draft') {
        return {
          rawText: attempt2.rawText,
          engine: 'online',
          diagnostics: attempt2.diagnostics,
        };
      }
      throw new OnlineOcrAttemptError(attempt2.message, attempt2.diagnostics);
    }

    throw new OnlineOcrAttemptError(attempt1.message, attempt1.diagnostics);
  };

  const runPdfOcrOnline = async (
    pdfDataUrl: string,
    timeoutMs: number,
  ): Promise<{
    rawText: string;
    engine: 'online' | 'offline';
    diagnostics?: OcrProxyDiagnostics;
  }> => executeSalesOcrOnlineRequest(
    [{dataUrl: pdfDataUrl, mimeType: 'application/pdf'}],
    Math.min(timeoutMs, ONLINE_PER_ATTEMPT_TIMEOUT_MS),
    true,
  );

  /**
   * Memproses setiap foto terpilih sesuai mode aktif:
   * - Mode Online: mengirim images[] (multi-foto) atau imageBase64 (tunggal) + endpoint + mimeType + apiKeys sesuai kontrak Code.gs.
   *   Jika status gagal/422 atau truncated: tampilkan warning Draft dan JANGAN menimpa header/rekap lama.
   * - Mode Offline: Tesseract offline langsung tanpa antrean ganda.
   */
  const runOcrBatch = async (
    rawTargetItems: PhotoScanItem[],
    options?: {forceLocalOnce?: boolean},
  ) => {
    if (isScanningRef.current || isPreparingRef.current) {
      return;
    }

    const forceLocalOnce = Boolean(options?.forceLocalOnce);
    const useOfflineEngine = forceLocalOnce || ocrMode === 'offline';

    const seenTargetIds = new Set<string>();
    const currentById = new Map(photosRef.current.map((p) => [p.id, p]));
    const targetItems = rawTargetItems.filter((rawItem) => {
      if (seenTargetIds.has(rawItem.id)) return false;
      seenTargetIds.add(rawItem.id);
      if (activeScanItemIdsRef.current.has(rawItem.id)) return false;
      const latest = currentById.get(rawItem.id);
      if (!latest) return false;
      if (latest.status === 'analyzing') return false;
      if (latest.status === 'done' && latest.result?.rawText?.trim()) return false;
      return true;
    });

    if (targetItems.length === 0) {
      return;
    }

    isScanningRef.current = true;
    setIsScanningOcr(true);
    const batchEpoch = scanEpochRef.current;
    const targetIds = new Set(targetItems.map((it) => it.id));
    for (const id of targetIds) {
      activeScanItemIdsRef.current.add(id);
    }
    setErrorMsg(null);
    setDraftScan(null);
    setFailedDiagnostics(null);
    setScanningAttemptLabel(
      useOfflineEngine ? 'Memindai OCR lokal...' : 'Menyiapkan kompresi & kirim foto...',
    );

    const analyzingPhotos = photosRef.current.map((item) =>
      targetIds.has(item.id)
        ? {
            ...item,
            status: 'analyzing' as const,
            result: undefined,
            error: undefined,
            isDraft: false,
            draftRawText: undefined,
          }
        : item,
    );
    photosRef.current = analyzingPhotos;
    setPhotos(analyzingPhotos);

    const completedMap = new Map<
      string,
      {
        result?: OcrResult;
        batchId?: string;
        source: 'online' | 'offline';
        detectedStripCount?: number;
        stripPreviews?: string[];
        sourceType?: 'multi-strip' | 'tablet-modal' | 'single-receipt';
        isTabletModal?: boolean;
        detectedSectionLabels?: string[];
        previewDetail?: ReceiptPreviewDetail;
        proxyDiagnostics?: OcrProxyDiagnostics;
        blurCheck?: OcrBlurCheckSummary;
      }
    >();
    const errorMap = new Map<string, string>();
    const failedDiagMap = new Map<string, OcrProxyDiagnostics>();
    const draftItemMap = new Map<
      string,
      {rawText: string; reason: string; diagnostics: OcrProxyDiagnostics}
    >();

    const formatOnlineFailureMessage = (err: unknown): string => {
      const targetUrl = resolveApiUrl('/api/ocr-sales');
      const formatted = formatOcrServerError(
        err,
        'Gagal membaca foto lewat jalur Online.',
        targetUrl,
      );
      if (/(?:ulangi|foto ulang|tetap aman|coba ocr lokal|potong)/i.test(formatted)) {
        return formatted;
      }
      return `${formatted} Tekan "Scan Ulang", "Potong Bagian Struk", atau "Coba OCR Lokal (Tesseract)". Data di layar tetap aman.`;
    };

    const handleOnlineResponseForItems = async (
      groupItems: PhotoScanItem[],
      ocrRes: {
        rawText: string;
        engine: 'online' | 'offline';
        detectedStripCount?: number;
        stripPreviews?: string[];
        sourceType?: 'multi-strip' | 'tablet-modal' | 'single-receipt';
        isTabletModal?: boolean;
        detectedSectionLabels?: string[];
        previewDetail?: ReceiptPreviewDetail;
        diagnostics?: OcrProxyDiagnostics;
      },
      blurByItemId: Map<string, OcrBlurCheckSummary | undefined>,
    ) => {
      const cleanedRaw = ocrRes.rawText
        ? ocrRes.engine === 'offline'
          ? (await import('../utils/offlineReceiptOcr')).neatOfflineSalesOcrText(ocrRes.rawText)
          : neatSalesOcrText(ocrRes.rawText)
        : '';
      const diag = ocrRes.diagnostics;

      // Guard: Status gagal / 422 / truncated -> masuk Draft, JANGAN timpa header/rekap lama
      if (diag?.isDraft) {
        const draftReason =
          diag.draftReason ||
          'Hasil scan belum lengkap (status gagal/422 atau terpotong) — disimpan sebagai Draft.';
        setDraftScan({
          rawText: cleanedRaw,
          reason: draftReason,
          diagnostics: diag,
          sourceLabel:
            groupItems.length > 1
              ? `${groupItems.length} Foto (Multi-foto)`
              : groupItems[0]?.fileName || groupItems[0]?.label || 'Foto Struk',
        });
        setLastScanFailed(true);
        for (const it of groupItems) {
          draftItemMap.set(it.id, {rawText: cleanedRaw, reason: draftReason, diagnostics: diag});
          errorMap.set(it.id, draftReason);
        }
        const applyDraft = (list: PhotoScanItem[]) =>
          list.map((p) =>
            groupItems.some((g) => g.id === p.id)
              ? {
                  ...p,
                  status: 'error' as const,
                  isDraft: true,
                  draftRawText: cleanedRaw,
                  proxyDiagnostics: diag,
                  blurCheck: blurByItemId.get(p.id) ?? p.blurCheck,
                  error: draftReason,
                }
              : p,
          );
        const stepPhotos = applyDraft(photosRef.current);
        photosRef.current = stepPhotos;
        setPhotos(applyDraft);
        return;
      }

      if (!cleanedRaw || !cleanedRaw.trim()) {
        throw new Error(
          !useOfflineEngine
            ? 'Teks struk tidak terbaca oleh mode Online. Tekan "Ulangi" atau foto ulang bagian struk dengan pencahayaan lebih jelas.'
            : 'Scan offline gagal — teks struk tidak terbaca. Data sebelumnya dipertahankan. Foto ulang lebih lurus & terang, atau tekan Reset.',
        );
      }

      // Validasi kualitas & keterbacaan hasil scan agar noise/sampah tidak menimpa data valid
      const quality = assessSalesOcrTextQuality(cleanedRaw);
      if (!quality.isReadable) {
        const hasPrevValid = Boolean(
          syncedHeaderMeta || syncedImpacts.length > 0 || syncedDetectedPayments,
        );
        const reasonDetail =
          quality.reason || 'Hasil teks terlalu sedikit atau tidak memuat struktur struk.';
        if (ocrRes.engine === 'online' && diag) {
          const draftReason = `Hasil baca online belum lengkap — ${reasonDetail}${
            hasPrevValid ? ' Data sebelumnya dipertahankan.' : ''
          }`;
          setDraftScan({
            rawText: cleanedRaw,
            reason: draftReason,
            diagnostics: {...diag, isDraft: true, draftReason},
            sourceLabel:
              groupItems.length > 1
                ? `${groupItems.length} Foto (Multi-foto)`
                : groupItems[0]?.fileName || groupItems[0]?.label || 'Foto Struk',
          });
          setLastScanFailed(true);
          for (const it of groupItems) {
            draftItemMap.set(it.id, {
              rawText: cleanedRaw,
              reason: draftReason,
              diagnostics: {...diag, isDraft: true, draftReason},
            });
            errorMap.set(it.id, draftReason);
          }
          const applyDraft = (list: PhotoScanItem[]) =>
            list.map((p) =>
              groupItems.some((g) => g.id === p.id)
                ? {
                    ...p,
                    status: 'error' as const,
                    isDraft: true,
                    draftRawText: cleanedRaw,
                    proxyDiagnostics: {...diag, isDraft: true, draftReason},
                    blurCheck: blurByItemId.get(p.id) ?? p.blurCheck,
                    error: draftReason,
                  }
                : p,
            );
          const stepPhotos = applyDraft(photosRef.current);
          photosRef.current = stepPhotos;
          setPhotos(applyDraft);
          return;
        }
        throw new Error(
          ocrRes.engine === 'offline'
            ? `Scan offline gagal — ${reasonDetail}${
                hasPrevValid ? ' Data sebelumnya dipertahankan.' : ''
              } Foto ulang lebih lurus & terang, atau tekan Reset.`
            : `Hasil baca online belum valid — ${reasonDetail}${
                hasPrevValid ? ' Data sebelumnya dipertahankan.' : ''
              } Tekan "Ulangi" atau foto ulang struk.`,
        );
      }

      if (scanEpochRef.current !== batchEpoch || !isMountedRef.current) {
        return;
      }

      const sharedBatchId =
        groupItems.length > 1 ? `batch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` : undefined;
      const primaryId = groupItems[0]?.id;

      for (const it of groupItems) {
        const isPrimary = it.id === primaryId;
        completedMap.set(it.id, {
          source: ocrRes.engine,
          batchId: sharedBatchId,
          detectedStripCount: ocrRes.detectedStripCount,
          stripPreviews: ocrRes.stripPreviews,
          sourceType: ocrRes.sourceType,
          isTabletModal: ocrRes.isTabletModal,
          detectedSectionLabels: ocrRes.detectedSectionLabels,
          previewDetail: ocrRes.previewDetail,
          proxyDiagnostics: diag,
          blurCheck: blurByItemId.get(it.id),
          result: isPrimary
            ? {
                rawText: cleanedRaw,
                receiptDate: null,
                detectedBreakdown: {...EMPTY_SALES_BREAKDOWN},
                detected: {...EMPTY_STOCK},
                notes: '',
                proxyDiagnostics: diag,
              }
            : undefined,
        });
      }

      const applyDone = (list: PhotoScanItem[]) =>
        list.map((p) => {
          const entry = completedMap.get(p.id);
          if (!entry) return p;
          return {
            ...p,
            status: 'done' as const,
            batchId: entry.batchId,
            ocrSource: entry.source,
            detectedStripCount: entry.detectedStripCount,
            stripPreviews: entry.stripPreviews,
            sourceType: entry.sourceType,
            isTabletModal: entry.isTabletModal,
            detectedSectionLabels: entry.detectedSectionLabels,
            previewDetail: entry.previewDetail,
            proxyDiagnostics: entry.proxyDiagnostics,
            blurCheck: entry.blurCheck ?? p.blurCheck,
            isDraft: false,
            draftRawText: undefined,
            result: entry.result,
            error: undefined,
          };
        });
      const stepPhotos = applyDone(photosRef.current);
      photosRef.current = stepPhotos;
      setPhotos(applyDone);
      setLastOcrSource(ocrRes.engine);
      if (diag) {
        setLastScanDiagnostics(diag);
      }

      const stepCombinedText = buildCombinedOcrText(stepPhotos);
      if (stepCombinedText) {
        onOcrTextChange(stepCombinedText);
        syncReceiptText(stepCombinedText);
      }
    };

    const processSingleItem = async (item: PhotoScanItem) => {
      if (scanEpochRef.current !== batchEpoch || !isMountedRef.current) {
        return;
      }
      const blurMap = new Map<string, OcrBlurCheckSummary | undefined>();
      try {
        const isPdf = Boolean(
          item.isPdf || isPdfInput(item.dataUrl, item.mimeType, item.fileName),
        );
        let ocrRes: {
          rawText: string;
          engine: 'online' | 'offline';
          detectedStripCount?: number;
          stripPreviews?: string[];
          sourceType?: 'multi-strip' | 'tablet-modal' | 'single-receipt';
          isTabletModal?: boolean;
          detectedSectionLabels?: string[];
          previewDetail?: ReceiptPreviewDetail;
          diagnostics?: OcrProxyDiagnostics;
        };

        if (isPdf) {
          if (!useOfflineEngine) {
            ocrRes = await runPdfOcrOnline(item.dataUrl, OCR_PHOTO_TIMEOUT_MS);
          } else {
            const pdfText = await runWithTimeout(
              extractOfflinePdfTextFromDataUrl(item.dataUrl),
              OCR_PHOTO_TIMEOUT_MS,
              'Waktu membaca PDF secara lokal habis.',
            );
            ocrRes = {rawText: pdfText, engine: 'offline'};
          }
        } else {
          const ocrDataUrl = item.dataUrl;
          const ocrMime = item.mimeType || 'image/jpeg';
          if (!ocrDataUrl) {
            throw new Error(
              'Data foto tidak ditemukan. Hapus foto ini lalu pilih ulang dari kamera/galeri.',
            );
          }
          const cachedOriginalFile = originalFilesRef.current.get(item.id);
          if (useOfflineEngine && cachedOriginalFile && item.blurCheck) {
            blurMap.set(item.id, item.blurCheck);
            try {
              const {runHighResOfflineReceiptOcr} = await import('../utils/offlineReceiptOcr');
              ocrRes = await runWithTimeout(
                runHighResOfflineReceiptOcr(cachedOriginalFile),
                OCR_PHOTO_TIMEOUT_MS,
                'Waktu pemindaian offline habis (melebihi 65 detik).',
              );
            } catch (highResErr) {
              if (
                highResErr instanceof Error &&
                /waktu pemindaian offline habis/i.test(highResErr.message)
              ) {
                throw highResErr;
              }
              const fallbackPrepared = await prepareSalesOcrImage(ocrDataUrl, {
                fileName: item.fileName || 'receipt.jpg',
                mimeType: ocrMime,
                force: !isSalesOcrAlreadyPrepared(ocrDataUrl),
              });
              if (!fallbackPrepared.file || fallbackPrepared.file.size === 0) {
                throw new Error(
                  'Hasil pemrosesan foto kosong. Silakan foto ulang bagian struk.',
                );
              }
              ocrRes = await runGuardedOfflineOcr(fallbackPrepared.file, OCR_PHOTO_TIMEOUT_MS);
            }
          } else {
            const prepared = await prepareSalesOcrImage(ocrDataUrl, {
              fileName: item.fileName || 'receipt.jpg',
              mimeType: ocrMime,
              force: !isSalesOcrAlreadyPrepared(ocrDataUrl),
            });
            blurMap.set(item.id, prepared.blurAssessment ?? item.blurCheck);
            const file = prepared.file;
            if (!file || file.size === 0) {
              throw new Error(
                'Hasil pemrosesan foto kosong. Silakan foto ulang bagian struk.',
              );
            }

            if (!useOfflineEngine) {
              try {
                const autoStripSource = cachedOriginalFile ?? prepared.dataUrl;
                const {splitMultiReceiptStripsForOnline} = await import('../utils/offlineReceiptOcr');
                const autoStrips = await splitMultiReceiptStripsForOnline(autoStripSource, {
                  fileName: item.fileName || 'receipt.jpg',
                });
                if (autoStrips && autoStrips.detectedStripCount >= 2) {
                  const onlineStripRes = await executeSalesOcrOnlineRequest(
                    autoStrips.primaryStrips.map((s) => ({
                      dataUrl: s.dataUrl,
                      mimeType: s.mimeType,
                      fileName: s.fileName,
                    })),
                    ONLINE_PER_ATTEMPT_TIMEOUT_MS,
                    false,
                    {
                      preserveTallStrips: true,
                      ...(photosRef.current.length > 1 ? {isPartialBatch: true} : {}),
                      compactEntries: autoStrips.compactStrips.map((s) => ({
                        dataUrl: s.dataUrl,
                        mimeType: s.mimeType,
                        fileName: s.fileName,
                      })),
                    },
                  );
                  ocrRes = {
                    ...onlineStripRes,
                    detectedStripCount: autoStrips.detectedStripCount,
                    stripPreviews: undefined,
                  };
                } else {
                  ocrRes = await executeSalesOcrOnlineRequest(
                    [{dataUrl: prepared.dataUrl, mimeType: prepared.mimeType, fileName: item.fileName}],
                    ONLINE_PER_ATTEMPT_TIMEOUT_MS,
                    false,
                    photosRef.current.length > 1 ? {isPartialBatch: true} : undefined,
                  );
                }
              } catch (onlineErr) {
                if (onlineErr instanceof OnlineOcrAttemptError) {
                  failedDiagMap.set(item.id, onlineErr.diagnostics);
                  throw new OnlineOcrAttemptError(
                    formatOnlineFailureMessage(onlineErr),
                    onlineErr.diagnostics,
                  );
                }
                throw new Error(formatOnlineFailureMessage(onlineErr));
              }
            } else {
              const highResFile = cachedOriginalFile ?? file;
              try {
                const {runHighResOfflineReceiptOcr} = await import('../utils/offlineReceiptOcr');
                ocrRes = await runWithTimeout(
                  runHighResOfflineReceiptOcr(highResFile),
                  OCR_PHOTO_TIMEOUT_MS,
                  'Waktu pemindaian offline habis (melebihi 65 detik).',
                );
              } catch (highResErr) {
                if (
                  highResErr instanceof Error &&
                  /waktu pemindaian offline habis/i.test(highResErr.message)
                ) {
                  throw highResErr;
                }
                ocrRes = await runGuardedOfflineOcr(file, OCR_PHOTO_TIMEOUT_MS);
              }
            }
          }
        }

        await handleOnlineResponseForItems([item], ocrRes, blurMap);
      } catch (err) {
        if (scanEpochRef.current !== batchEpoch || !isMountedRef.current) {
          return;
        }
        const msg =
          err instanceof Error && err.message.trim()
            ? err.message
            : typeof err === 'string' && err.trim()
              ? err.trim()
              : 'Gagal membaca foto. Coba tekan "Scan Ulang".';
        errorMap.set(item.id, msg);
        const failDiag =
          err instanceof OnlineOcrAttemptError
            ? err.diagnostics
            : failedDiagMap.get(item.id);
        if (failDiag) {
          failedDiagMap.set(item.id, failDiag);
        }

        const applyError = (list: PhotoScanItem[]) =>
          list.map((p) =>
            p.id === item.id
              ? {
                  ...p,
                  status: 'error' as const,
                  blurCheck: blurMap.get(p.id) ?? p.blurCheck,
                  proxyDiagnostics: failDiag ?? p.proxyDiagnostics,
                  error: msg,
                }
              : p,
          );
        const stepPhotos = applyError(photosRef.current);
        photosRef.current = stepPhotos;
        setPhotos(applyError);
      }
    };

    const processMultiPhotoOnlineGroup = async (
      groupItems: PhotoScanItem[],
      isPartialBatch = false,
    ) => {
      if (scanEpochRef.current !== batchEpoch || !isMountedRef.current) {
        return;
      }
      const blurMap = new Map<string, OcrBlurCheckSummary | undefined>();
      try {
        const preparedEntries: Array<{dataUrl: string; mimeType: string; fileName?: string}> = [];
        for (const item of groupItems) {
          const ocrDataUrl = item.dataUrl;
          const ocrMime = item.mimeType || 'image/jpeg';
          if (!ocrDataUrl) {
            throw new Error(
              `Data foto "${item.fileName || item.label}" tidak ditemukan. Hapus foto ini lalu pilih ulang.`,
            );
          }
          const prepared = await prepareSalesOcrImage(ocrDataUrl, {
            fileName: item.fileName || 'receipt.jpg',
            mimeType: ocrMime,
            maxLongEdge: 1360,
            maxBytes: SALES_OCR_MULTI_UPLOAD_MAX_BYTES,
            force: !isSalesOcrAlreadyPrepared(ocrDataUrl),
          });
          blurMap.set(item.id, prepared.blurAssessment ?? item.blurCheck);
          preparedEntries.push({
            dataUrl: prepared.dataUrl,
            mimeType: prepared.mimeType,
            fileName: item.fileName,
          });
        }

        let ocrRes: {
          rawText: string;
          engine: 'online';
          diagnostics: OcrProxyDiagnostics;
        };
        try {
          ocrRes = await executeSalesOcrOnlineRequest(
            preparedEntries,
            ONLINE_PER_ATTEMPT_TIMEOUT_MS,
            false,
            isPartialBatch ? {isPartialBatch: true} : undefined,
          );
        } catch (onlineErr) {
          if (onlineErr instanceof OnlineOcrAttemptError) {
            for (const item of groupItems) {
              failedDiagMap.set(item.id, onlineErr.diagnostics);
            }
            throw new OnlineOcrAttemptError(
              formatOnlineFailureMessage(onlineErr),
              onlineErr.diagnostics,
            );
          }
          throw new Error(formatOnlineFailureMessage(onlineErr));
        }

        await handleOnlineResponseForItems(groupItems, ocrRes, blurMap);
      } catch (err) {
        if (scanEpochRef.current !== batchEpoch || !isMountedRef.current) {
          return;
        }
        const msg =
          err instanceof Error && err.message.trim()
            ? err.message
            : typeof err === 'string' && err.trim()
              ? err.trim()
              : 'Gagal membaca multi-foto. Coba tekan "Scan Ulang".';
        const failDiag =
          err instanceof OnlineOcrAttemptError ? err.diagnostics : undefined;
        for (const item of groupItems) {
          errorMap.set(item.id, msg);
          if (failDiag) {
            failedDiagMap.set(item.id, failDiag);
          }
        }
        const applyError = (list: PhotoScanItem[]) =>
          list.map((p) =>
            groupItems.some((g) => g.id === p.id)
              ? {
                  ...p,
                  status: 'error' as const,
                  blurCheck: blurMap.get(p.id) ?? p.blurCheck,
                  proxyDiagnostics: failDiag ?? p.proxyDiagnostics,
                  error: msg,
                }
              : p,
          );
        const stepPhotos = applyError(photosRef.current);
        photosRef.current = stepPhotos;
        setPhotos(applyError);
      }
    };

    try {
      const pdfTargetItems = targetItems.filter((it) =>
        Boolean(it.isPdf || isPdfInput(it.dataUrl, it.mimeType, it.fileName)),
      );
      const imageTargetItems = targetItems.filter(
        (it) => !Boolean(it.isPdf || isPdfInput(it.dataUrl, it.mimeType, it.fileName)),
      );

      if (!useOfflineEngine && imageTargetItems.length > 1) {
        // Kirim foto multi-lembar maksimal 3 foto/batch agar ringan & lolos timeout 28 dtk Code.gs
        const MAX_IMAGES_PER_BATCH = 3;
        const hasMultipleBatches = imageTargetItems.length > MAX_IMAGES_PER_BATCH || photosRef.current.length > imageTargetItems.length;
        for (let i = 0; i < imageTargetItems.length; i += MAX_IMAGES_PER_BATCH) {
          if (scanEpochRef.current !== batchEpoch || !isMountedRef.current) return;
          const chunk = imageTargetItems.slice(i, i + MAX_IMAGES_PER_BATCH);
          if (chunk.length === 1) {
            await processSingleItem(chunk[0]);
          } else {
            await processMultiPhotoOnlineGroup(chunk, hasMultipleBatches);
          }
        }
        for (const pdfItem of pdfTargetItems) {
          if (scanEpochRef.current !== batchEpoch || !isMountedRef.current) return;
          await processSingleItem(pdfItem);
        }
      } else {
        for (const item of targetItems) {
          if (scanEpochRef.current !== batchEpoch || !isMountedRef.current) {
            return;
          }
          await processSingleItem(item);
        }
      }

      if (scanEpochRef.current !== batchEpoch || !isMountedRef.current) {
        return;
      }

      const updatedPhotos = photosRef.current.map((item) => {
        const doneEntry = completedMap.get(item.id);
        if (doneEntry) {
          return {
            ...item,
            status: 'done' as const,
            batchId: doneEntry.batchId,
            ocrSource: doneEntry.source,
            detectedStripCount: doneEntry.detectedStripCount,
            stripPreviews: doneEntry.stripPreviews,
            sourceType: doneEntry.sourceType,
            isTabletModal: doneEntry.isTabletModal,
            detectedSectionLabels: doneEntry.detectedSectionLabels,
            previewDetail: doneEntry.previewDetail,
            proxyDiagnostics: doneEntry.proxyDiagnostics,
            blurCheck: doneEntry.blurCheck ?? item.blurCheck,
            isDraft: false,
            draftRawText: undefined,
            result: doneEntry.result,
            error: undefined,
          };
        }
        const draftEntry = draftItemMap.get(item.id);
        if (draftEntry) {
          return {
            ...item,
            status: 'error' as const,
            isDraft: true,
            draftRawText: draftEntry.rawText,
            proxyDiagnostics: draftEntry.diagnostics,
            error: draftEntry.reason,
          };
        }
        const errMsg = errorMap.get(item.id);
        if (errMsg) {
          return {
            ...item,
            status: 'error' as const,
            proxyDiagnostics: failedDiagMap.get(item.id) ?? item.proxyDiagnostics,
            error: errMsg,
          };
        }
        return item;
      });

      photosRef.current = updatedPhotos;
      setPhotos(updatedPhotos);

      const sourcesUsed = Array.from(completedMap.values()).map((v) => v.source);
      if (sourcesUsed.length > 0) {
        setLastOcrSource(
          sourcesUsed.includes('offline') && !sourcesUsed.includes('online')
            ? 'offline'
            : sourcesUsed[sourcesUsed.length - 1],
        );
      }

      if (errorMap.size > 0) {
        setErrorMsg(Array.from(errorMap.values())[0]);
        const firstFailDiag = Array.from(failedDiagMap.values())[0] ?? null;
        if (firstFailDiag) {
          setFailedDiagnostics(firstFailDiag);
        }
        if (completedMap.size === 0) {
          setLastScanFailed(true);
        }
      } else {
        setFailedDiagnostics(null);
      }

      if (completedMap.size > 0) {
        // Gabungkan teks seluruh foto sukses lalu kirim ke pintu tunggal syncReceiptText(combinedText)
        setIsOcrTextOpen(false);
        const combinedText = buildCombinedOcrText(updatedPhotos);
        if (combinedText) {
          onOcrTextChange(combinedText);
          const stillAnalyzing = updatedPhotos.some((p) => p.status === 'analyzing');
          const usedOffline = sourcesUsed.includes('offline');
          const totalStrips = Array.from(completedMap.values()).reduce(
            (max, entry) => Math.max(max, entry.detectedStripCount ?? 0),
            0,
          );
          const stripLabel = usedOffline && totalStrips > 1 ? ` · ${totalStrips} potongan` : '';
          const {foundItemsCount, syncSuccess, parsed: parsedCheck} = syncReceiptText(combinedText);
          const hasReliableOmset =
            (parsedCheck.detectedPayments.totalOmset ?? 0) > 0 ||
            (parsedCheck.detectedPayments.itemSalesAmount ?? 0) > 0 ||
            (parsedCheck.detectedPayments.printedGrossSales ?? 0) > 0 ||
            parsedCheck.parsedItemsOmset > 0;
          const isPartialOfflineFailure =
            usedOffline && foundItemsCount === 0 && !hasReliableOmset;
          if (errorMap.size === 0 && !stillAnalyzing && syncSuccess && !isPartialOfflineFailure) {
            setLastScanFailed(false);
            showSyncToast(
              targetItems.length > 1
                ? `✓ ${targetItems.length} foto selesai dipindai (${usedOffline ? 'Full Offline' : 'AI Online'}${stripLabel}) & disinkronkan`
                : `✓ Foto selesai dipindai (${usedOffline ? 'Full Offline' : 'AI Online'}${stripLabel}) & disinkronkan`,
            );
          } else {
            setSyncToast(null);
            if ((!syncSuccess || isPartialOfflineFailure) && errorMap.size === 0 && !stillAnalyzing) {
              setLastScanFailed(true);
              setErrorMsg(
                usedOffline
                  ? 'Scan offline belum lengkap — foto 3 lembar redup/miring membuat teks angka kurang jelas bagi Tesseract lokal (0 item & omset belum terbaca). Gunakan mode AI Online untuk foto ini, atau foto 1 lembar per jepretan dalam kondisi lurus & terang.'
                  : 'Teks terbaca tidak memuat item penjualan atau angka pembayaran yang valid. Data sebelumnya dipertahankan.',
              );
            }
          }
        }
      }
    } catch (unexpectedErr) {
      if (isMountedRef.current) {
        const msg =
          unexpectedErr instanceof Error && unexpectedErr.message.trim()
            ? unexpectedErr.message
            : 'Gagal memproses hasil baca foto. Coba tekan "Scan Ulang".';
        setErrorMsg(msg);
      }
    } finally {
      for (const id of targetIds) {
        activeScanItemIdsRef.current.delete(id);
      }
      isScanningRef.current = false;
      if (isMountedRef.current) {
        setIsScanningOcr(false);
        setScanningAttemptLabel(null);
        const hasStuckAnalyzing = photosRef.current.some(
          (p) => targetIds.has(p.id) && p.status === 'analyzing',
        );
        if (hasStuckAnalyzing) {
          const fallbackMsg =
            Array.from(errorMap.values())[0] ||
            'Proses membaca foto melewati batas waktu atau terhenti. Tekan "Ulangi" untuk mencoba lagi.';
          const clearedPhotos = photosRef.current.map((p) =>
            targetIds.has(p.id) && p.status === 'analyzing'
              ? {
                  ...p,
                  status:
                    scanEpochRef.current === batchEpoch
                      ? ('error' as const)
                      : ('ready' as const),
                  error:
                    scanEpochRef.current === batchEpoch ? fallbackMsg : undefined,
                }
              : p,
          );
          photosRef.current = clearedPhotos;
          setPhotos(clearedPhotos);
          if (scanEpochRef.current === batchEpoch) {
            setErrorMsg((prev) => prev || fallbackMsg);
          }
        }
      }
    }
  };

  const handleFiles = async (fileList: FileList | File[]) => {
    if (isPreparingRef.current || isScanningRef.current) return;
    const allFiles = Array.from(fileList);
    const seenSignatures = new Set<string>();
    const isLikelyImageFile = (file: File): boolean =>
      file.type.startsWith('image/') ||
      (file.type === '' && /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i.test(file.name));
    const supportedFiles = allFiles.filter((file) => {
      if (!(isLikelyImageFile(file) || isPdfFile(file))) return false;
      const sig = `${file.name}::${file.size}::${file.lastModified}`;
      if (seenSignatures.has(sig)) return false;
      seenSignatures.add(sig);
      return true;
    });
    if (supportedFiles.length === 0) {
      setErrorMsg('File harus berupa gambar (JPG, PNG, WEBP) atau PDF Z-Report.');
      return;
    }
    isPreparingRef.current = true;
    setIsPreparingFiles(true);
    setErrorMsg(null);
    setNoItemsWarning(false);
    try {
      const preparedList: Array<{
        label: string;
        fileName: string;
        dataUrl: string;
        mimeType: string;
        isPdf: boolean;
        originalFile?: File;
        blurCheck?: OcrBlurCheckSummary;
      }> = [];
      await processSalesOcrSequentially(supportedFiles, async (file) => {
        if (isPdfFile(file) || isPdfInput(file)) {
          if (file.size > 18 * 1024 * 1024) {
            throw new Error(`Ukuran PDF "${file.name}" melebihi batas 18 MB.`);
          }
          const pdfDataUrl = await runWithTimeout(
            readPdfAsDataUrl(file),
            FILE_PREP_TIMEOUT_MS,
            `Waktu membaca PDF "${file.name}" habis. Coba pilih file lagi.`,
          );
          preparedList.push({
            label: file.name || 'Z-Report.pdf',
            fileName: file.name || 'Z-Report.pdf',
            dataUrl: pdfDataUrl,
            mimeType: 'application/pdf',
            isPdf: true,
          });
          return;
        }
        const prepared = await runWithTimeout(
          prepareSalesOcrImage(file, {
            fileName: file.name || 'Foto Struk',
            mimeType: file.type || 'image/jpeg',
          }),
          FILE_PREP_TIMEOUT_MS,
          `Waktu menyiapkan foto "${file.name || 'Struk'}" habis. Coba pilih foto yang lebih ringan.`,
        );
        if (!prepared.dataUrl || !prepared.blob || prepared.blob.size === 0) {
          throw new Error(`Hasil pemrosesan foto "${file.name || 'Struk'}" tidak valid.`);
        }
        preparedList.push({
          label: file.name || 'Foto Struk',
          fileName: normalizeSalesOcrFileName(
            file.name || 'Foto Struk',
            prepared.mimeType,
          ),
          dataUrl: prepared.dataUrl,
          mimeType: prepared.mimeType,
          isPdf: false,
          originalFile: file,
          blurCheck: prepared.blurAssessment,
        });
      });
      if (!isMountedRef.current) return;
      const newItems: PhotoScanItem[] = preparedList.map((entry, idx) => {
        const id = `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`;
        if (entry.originalFile) {
          originalFilesRef.current.set(id, entry.originalFile);
        }
        return {
          id,
          label: entry.label,
          fileName: entry.fileName,
          dataUrl: entry.dataUrl,
          mimeType: entry.mimeType,
          isPdf: entry.isPdf,
          blurCheck: entry.blurCheck,
          status: 'ready',
        };
      });
      const nextPhotos = [...photosRef.current, ...newItems];
      photosRef.current = nextPhotos;
      setPhotos(nextPhotos);
    } catch (err) {
      if (isMountedRef.current) {
        setErrorMsg(
          err instanceof Error ? err.message : 'Gagal memuat file foto atau PDF dari perangkat.',
        );
      }
    } finally {
      isPreparingRef.current = false;
      if (isMountedRef.current) {
        setIsPreparingFiles(false);
      }
    }
  };

  const handleRemovePhoto = (photoId: string) => {
    if (isBusy || isPreparingRef.current || isScanningRef.current) return;
    originalFilesRef.current.delete(photoId);
    const removed = photosRef.current.find((p) => p.id === photoId);
    const filtered = photosRef.current.filter((item) => item.id !== photoId);

    if (filtered.length === 0) {
      photosRef.current = [];
      setPhotos([]);
      setSyncToast(null);
      onOcrTextChange('');
      syncReceiptText('', {allowResetOnEmpty: true});
      return;
    }

    const nextPhotos =
      removed?.result
        ? filtered.map((p) =>
            p.status === 'done' && !p.result && (!removed.batchId || p.batchId === removed.batchId)
              ? {...p, status: 'ready' as const, batchId: undefined}
              : p,
          )
        : filtered;

    photosRef.current = nextPhotos;
    setPhotos(nextPhotos);

    const hasDoneWithResult = nextPhotos.some((p) => p.status === 'done' && p.result);
    if (hasDoneWithResult) {
      const extractedText = buildCombinedOcrText(nextPhotos);
      onOcrTextChange(extractedText);
      syncReceiptText(extractedText);
    } else if (removed?.result) {
      setSyncToast(null);
      onOcrTextChange('');
      syncReceiptText('', {allowResetOnEmpty: true});
    }
  };

  const handleRotatePhoto = async (photoId: string) => {
    if (isBusy || isPreparingRef.current || isScanningRef.current) return;
    const target = photosRef.current.find((p) => p.id === photoId);
    if (!target || target.isPdf || target.mimeType === 'application/pdf') return;

    isPreparingRef.current = true;
    setIsPreparingFiles(true);
    setErrorMsg(null);
    setNoItemsWarning(false);

    try {
      const rotated = await runWithTimeout(
        rotateSalesOcrImage90(target.dataUrl, true, target.fileName || 'receipt.jpg'),
        FILE_PREP_TIMEOUT_MS,
        'Waktu memutar foto habis. Coba ulangi lagi.',
      );
      if (!isMountedRef.current) return;
      originalFilesRef.current.delete(photoId);
      const nextPhotos = photosRef.current.map((item) =>
        item.id === photoId
          ? {
              ...item,
              fileName: rotated.file.name,
              dataUrl: rotated.dataUrl,
              mimeType: rotated.mimeType,
              blurCheck: rotated.blurAssessment,
              status: 'ready' as const,
              detectedStripCount: undefined,
              stripPreviews: undefined,
              sourceType: undefined,
              isTabletModal: undefined,
              detectedSectionLabels: undefined,
              previewDetail: undefined,
              isDraft: false,
              draftRawText: undefined,
              proxyDiagnostics: undefined,
              result: undefined,
              error: undefined,
            }
          : item,
      );
      photosRef.current = nextPhotos;
      setPhotos(nextPhotos);
    } catch (err) {
      if (isMountedRef.current) {
        setErrorMsg(
          err instanceof Error ? err.message : 'Gagal memutar foto.',
        );
      }
    } finally {
      isPreparingRef.current = false;
      if (isMountedRef.current) {
        setIsPreparingFiles(false);
      }
    }
  };

  const openQuickCropModal = (photoId?: string) => {
    if (isBusy || isPreparingRef.current || isScanningRef.current) return;
    const target =
      (photoId ? photosRef.current.find((p) => p.id === photoId) : undefined) ??
      photosRef.current.find(
        (p) =>
          !p.isPdf &&
          p.mimeType !== 'application/pdf' &&
          (p.status === 'error' || !isPhotoScannedValid(p)),
      ) ??
      photosRef.current.find((p) => !p.isPdf && p.mimeType !== 'application/pdf');
    if (!target) return;
    setCropImgNaturalSize(null);
    setCropRect({x: 0.03, y: 0.03, width: 0.94, height: 0.94});
    setCropModalPhotoId(target.id);
  };

  const applyQuickCrop = async (scanAfterCrop: boolean) => {
    if (!cropModalPhotoId || isApplyingCrop) return;
    const target = photosRef.current.find((p) => p.id === cropModalPhotoId);
    if (!target || target.isPdf || target.mimeType === 'application/pdf') {
      setCropModalPhotoId(null);
      return;
    }

    setIsApplyingCrop(true);
    setErrorMsg(null);
    setNoItemsWarning(false);

    try {
      const safeRect = normalizeCropRect(cropRect);
      const highResCropSource = originalFilesRef.current.get(target.id) ?? target.dataUrl;
      const cropped = await runWithTimeout(
        cropSalesOcrImage(highResCropSource, safeRect, {
          fileName: target.fileName || 'receipt-crop.jpg',
          maxLongEdge: SALES_OCR_MAX_LONG_EDGE,
          maxBytes: SALES_OCR_UPLOAD_MAX_BYTES,
        }),
        FILE_PREP_TIMEOUT_MS,
        'Waktu memotong gambar habis. Coba ulangi lagi.',
      );
      if (!isMountedRef.current) return;

      originalFilesRef.current.set(target.id, cropped.file);
      const updatedItem: PhotoScanItem = {
        ...target,
        fileName: cropped.file.name,
        dataUrl: cropped.dataUrl,
        mimeType: cropped.mimeType,
        blurCheck: cropped.blurAssessment,
        status: 'ready',
        detectedStripCount: undefined,
        stripPreviews: undefined,
        sourceType: undefined,
        isTabletModal: undefined,
        detectedSectionLabels: undefined,
        previewDetail: undefined,
        isDraft: false,
        draftRawText: undefined,
        proxyDiagnostics: undefined,
        result: undefined,
        error: undefined,
      };
      const nextPhotos = photosRef.current.map((p) =>
        p.id === target.id ? updatedItem : p,
      );
      photosRef.current = nextPhotos;
      setPhotos(nextPhotos);
      setDraftScan(null);
      setFailedDiagnostics(null);
      setCropModalPhotoId(null);

      if (scanAfterCrop) {
        void runOcrBatch(
          [updatedItem],
          ocrMode === 'offline' ? {forceLocalOnce: true} : undefined,
        );
      }
    } catch (err) {
      if (isMountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : 'Gagal memotong foto struk.');
      }
    } finally {
      if (isMountedRef.current) {
        setIsApplyingCrop(false);
      }
    }
  };

  const handleScanAllPhotos = () => {
    if (isBusy || isScanningRef.current || isPreparingRef.current) return;
    setErrorMsg(null);
    setNoItemsWarning(false);

    const pending = photosRef.current.filter((p) => !isPhotoScannedValid(p));
    if (pending.length === 0) return;

    const affectedBatchIds = new Set(
      pending.map((p) => p.batchId).filter((id): id is string => Boolean(id)),
    );
    const hasOrphanDone = photosRef.current.some((p) => p.status === 'done' && !p.result);
    const targetItems = photosRef.current.filter(
      (p) =>
        p.status !== 'done' ||
        (p.batchId && affectedBatchIds.has(p.batchId)) ||
        (hasOrphanDone && p.status === 'done' && !p.result),
    );

    void runOcrBatch(targetItems);
  };

  const handleClearPhotos = () => {
    if (isBusy || isPreparingRef.current || isScanningRef.current) return;
    setErrorMsg(null);
    setSyncToast(null);
    setNoItemsWarning(false);
    setLastScanFailed(false);
    setSyncGuardWarnings([]);
    setLastOcrSource(null);
    setShowStripPreview(false);
    setSyncedHeaderMeta(null);
    setDraftScan(null);
    setIsDraftTextOpen(false);
    setLastScanDiagnostics(null);
    setFailedDiagnostics(null);
    setScanningAttemptLabel(null);
    setCropModalPhotoId(null);
    if (syncToastTimerRef.current) {
      clearTimeout(syncToastTimerRef.current);
      syncToastTimerRef.current = null;
    }
    photosRef.current = [];
    originalFilesRef.current.clear();
    setPhotos([]);
    onOcrTextChange('');
    syncReceiptText('', {allowResetOnEmpty: true});
  };

  const handleManualSync = () => {
    if (isBusy || isScanningRef.current || isPreparingRef.current) return;
    setErrorMsg(null);
    if (ocrText.trim()) {
      setIsOcrTextOpen(false);
      const {foundItemsCount, hasPayments, syncSuccess} = syncReceiptText(ocrText);
      if (syncSuccess) {
        if (foundItemsCount > 0 && hasPayments) {
          showSyncToast('✓ Data penjualan & pembayaran berhasil disinkronkan');
        } else if (hasPayments) {
          showSyncToast('✓ Data pembayaran & keuangan berhasil disinkronkan');
        } else {
          showSyncToast('✓ Data berhasil disinkronkan ulang');
        }
      } else {
        setSyncToast(null);
      }
      return;
    }
    setNoItemsWarning(false);
    setErrorMsg(
      photos.length > 0
        ? 'Tekan "Scan Semua Foto" terlebih dahulu untuk membaca isi foto.'
        : 'Tambahkan foto atau isi teks catatan terlebih dahulu untuk sinkronisasi.',
    );
  };

  const handleCopyText = async () => {
    if (!ocrText) return;
    const ok = await copyTextReliable(ocrText);
    if (ok) {
      setCopiedText(true);
      if (copiedTextTimerRef.current) {
        clearTimeout(copiedTextTimerRef.current);
      }
      copiedTextTimerRef.current = setTimeout(() => {
        setCopiedText(false);
        copiedTextTimerRef.current = null;
      }, 2000);
    } else {
      setErrorMsg('Tidak bisa menyalin teks otomatis di browser ini.');
    }
  };

  const hasReceiptTotal = syncedReceiptTotal !== null && syncedReceiptTotal > 0;
  const qtyDiff = hasReceiptTotal ? syncedSubItemsQty - syncedReceiptTotal! : 0;

  // Derived preview impacts when text was synced
  const activeImpacts = useMemo(() => {
    if (syncedImpacts.length > 0) return syncedImpacts;
    return ocrText.trim() && !isDirty ? parseSanitizedReceipt(ocrText).itemImpacts : [];
  }, [syncedImpacts, ocrText, isDirty]);

  const effectiveItemsOmset = useMemo(
    () =>
      syncedItemsOmset > 0
        ? syncedItemsOmset
        : activeImpacts.reduce(
            (s, it) => s + (it.lineTotal ?? (it.price ?? 0) * it.qty),
            0,
          ),
    [syncedItemsOmset, activeImpacts],
  );

  const ocrIssues: OcrIssueItem[] = useMemo(() => {
    const hasMismatch =
      (hasReceiptTotal && qtyDiff !== 0) ||
      (syncedItemSalesReceipt > 0 && effectiveItemsOmset !== syncedItemSalesReceipt);
    if (!ocrText.trim() && !hasMismatch) return [];
    return detectTruncatedOrMissingOcrItems(
      ocrText,
      syncedSubItems,
      syncedKuahVariants,
      syncedItemSalesReceipt,
      effectiveItemsOmset,
      syncedReceiptTotal,
    );
  }, [
    ocrText,
    syncedSubItems,
    syncedKuahVariants,
    syncedItemSalesReceipt,
    effectiveItemsOmset,
    syncedReceiptTotal,
    hasReceiptTotal,
    qtyDiff,
  ]);

  const hasValidSyncedReceipt = Boolean(
    syncedImpacts.length > 0 ||
      (syncedReceiptTotal !== null && syncedReceiptTotal > 0) ||
      (syncedDetectedPayments && hasAnyDetectedPayment(syncedDetectedPayments)),
  );
  const isShowingRetainedData = Boolean(lastScanFailed && hasValidSyncedReceipt);
  const hasScannedReceipt = Boolean(
    hasValidSyncedReceipt ||
      (!lastScanFailed &&
        ocrText.trim() &&
        assessSalesOcrTextQuality(ocrText).isReadable),
  );

  const activeHeaderMeta = useMemo(() => {
    if (!hasScannedReceipt) return null;
    if (isShowingRetainedData) return syncedHeaderMeta;
    if (ocrText.trim()) {
      return !isDirty && syncedHeaderMeta ? syncedHeaderMeta : parseSanitizedReceipt(ocrText).headerMeta;
    }
    return syncedHeaderMeta;
  }, [hasScannedReceipt, isShowingRetainedData, ocrText, isDirty, syncedHeaderMeta]);

  const receiptOutletLabel = hasScannedReceipt
    ? activeHeaderMeta?.fullOutletName?.trim() || ''
    : '';

  const manualOutletLabel = useMemo(() => {
    if (receiptOutletLabel) return '';
    if (savedOutletName?.trim()) {
      return formatOutletDisplayLabel(savedOutletName.trim());
    }
    const stored = readTrimmedStorageString(SAVED_OUTLET_STORAGE_KEY);
    return stored ? formatOutletDisplayLabel(stored) : '';
  }, [receiptOutletLabel, savedOutletName]);

  const outletSourceKind: 'receipt' | 'manual' | 'empty' = receiptOutletLabel
    ? 'receipt'
    : manualOutletLabel
      ? 'manual'
      : 'empty';
  const displayOutletLabel = receiptOutletLabel || manualOutletLabel || '';

  const fallbackFullDate =
    hasScannedReceipt && receiptDate
      ? formatShiftDateIndonesia(receiptDate).shiftDate
      : null;
  const displayDatePart = hasScannedReceipt
    ? activeHeaderMeta?.shiftDate || fallbackFullDate || ''
    : '';
  const displayTimePart =
    hasScannedReceipt && activeHeaderMeta?.shiftTimeRange
      ? `${activeHeaderMeta.shiftTimeRange.replace(/\s*-\s*/, ' – ')} WIB`
      : '';
  const displayShiftDateTime = [displayDatePart, displayTimePart]
    .filter(Boolean)
    .join(' • ');
  const showHeaderSummaryCard = Boolean(hasScannedReceipt);

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/85 dark:border-slate-800 shadow-[0_1px_3px_rgba(15,23,42,0.05),0_1px_2px_-1px_rgba(15,23,42,0.03)] dark:shadow-none p-4 sm:p-5 space-y-3.5">
      {/* Header */}
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0 space-y-0.5">
          <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 leading-snug">
            Scan Struk Penjualan
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 leading-snug">
            Foto struk atau PDF Z-Report untuk isi penjualan otomatis
          </p>
          {ocrMode === 'offline' && (
            <p className="pt-0.5 flex items-center gap-1.5 text-[11px] font-medium text-amber-800 dark:text-amber-300 leading-snug">
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
              <span>Full Offline · diproses langsung di perangkat tanpa internet &amp; tanpa mengirim foto ke server</span>
            </p>
          )}
        </div>
        {(photos.length > 0 || ocrText.trim()) && (
          <button
            type="button"
            onClick={handleClearPhotos}
            disabled={isBusy}
            className="h-9 sm:h-8 px-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-red-50 dark:hover:bg-red-950/50 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-red-700 dark:hover:text-red-300 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 active:scale-95 transition-all"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Hapus File</span>
          </button>
        )}
      </div>

      {/* Hidden native inputs */}
      <input
        ref={nativeCameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void handleFiles(e.target.files);
          }
          e.target.value = '';
        }}
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*,application/pdf"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void handleFiles(e.target.files);
          }
          e.target.value = '';
        }}
      />

      {/* Row 1: Kamera Bawaan & Pilih Galeri */}
      <div className="grid grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={() => {
            if (isBusy || isPreparingRef.current || isScanningRef.current) return;
            nativeCameraInputRef.current?.click();
          }}
          disabled={isBusy}
          className="h-11 px-3 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap disabled:opacity-60 disabled:cursor-not-allowed shadow-[0_4px_12px_-3px_rgba(220,38,38,0.28)] active:scale-[0.99] transition-all"
        >
          {isBusy ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>{isPreparingFiles ? 'Menyiapkan foto...' : 'Membaca foto...'}</span>
            </>
          ) : (
            <>
              <Camera className="w-4 h-4 shrink-0" />
              <span>Kamera Bawaan</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            if (isBusy || isPreparingRef.current || isScanningRef.current) return;
            galleryInputRef.current?.click();
          }}
          disabled={isBusy}
          className="h-11 px-3 rounded-xl border border-slate-300/75 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/80 shadow-[0_1px_1px_rgba(15,23,42,0.03)] dark:shadow-none text-slate-800 dark:text-slate-100 text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap disabled:opacity-60 disabled:cursor-not-allowed active:scale-[0.99] transition-all"
        >
          <ImagePlus className="w-4 h-4 shrink-0 text-slate-600 dark:text-slate-300" />
          <span>Pilih Galeri</span>
        </button>
      </div>


      {/* Uploaded thumbnails (if any) */}
      {photos.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {photos.map((photo, index) => {
            const isPdf = Boolean(photo.isPdf || photo.mimeType === 'application/pdf');
            return (
              <div
                key={photo.id}
                className={`rounded-xl overflow-hidden flex flex-col border ${
                  photo.status === 'error'
                    ? 'bg-red-50/50 dark:bg-red-950/35 border-red-300 dark:border-red-800/70'
                    : 'bg-slate-50 dark:bg-slate-800/75 border-slate-200/80 dark:border-slate-700/80'
                }`}
              >
                <div className="relative aspect-[4/3] bg-slate-100 dark:bg-slate-800">
                  {isPdf ? (
                    <div className="w-full h-full flex flex-col items-center justify-center p-2.5 bg-red-50/70 dark:bg-red-950/45 text-red-700 dark:text-red-300 text-center gap-1.5">
                      <FileText className="w-6 h-6 shrink-0" />
                      <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-100 line-clamp-2 break-all px-1 leading-tight">
                        {photo.fileName || photo.label || `Z-Report_${index + 1}.pdf`}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-red-600 text-white text-[10px] font-bold tracking-wide">
                        PDF
                      </span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setZoomFitMode('fit');
                        setZoomedPreview({
                          url: photo.dataUrl,
                          title: photo.fileName || photo.label || `Foto ${index + 1}`,
                          subtitle:
                            ocrMode === 'online'
                              ? 'Foto yang dikirim ke OCR Online'
                              : 'Pratinjau foto struk',
                          isTablet: Boolean(photo.isTabletModal),
                        });
                      }}
                      title={`Perbesar Foto ${index + 1}`}
                      className="group relative block w-full h-full cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-500"
                    >
                      <img
                        src={photo.dataUrl}
                        alt={`Foto ${index + 1}`}
                        className="w-full h-full object-cover"
                      />
                      <span className="absolute bottom-1 right-1 px-1 py-0.5 rounded bg-slate-900/65 text-white text-[9px] font-semibold inline-flex items-center gap-0.5 opacity-85 group-hover:opacity-100">
                        <ZoomIn className="w-2.5 h-2.5" />
                      </span>
                    </button>
                  )}
                  {photo.status === 'analyzing' && (
                    <div className="absolute inset-0 bg-slate-950/50 flex items-center justify-center">
                      <Loader2 className="w-5 h-5 text-white animate-spin" />
                    </div>
                  )}
                </div>

                {/* Action controls separated cleanly from the photo preview */}
                <div className="px-2 py-1.5 bg-white dark:bg-slate-900 border-t border-slate-200/70 dark:border-slate-700/70 flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1">
                    {!isPdf && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleRotatePhoto(photo.id)}
                          disabled={isBusy}
                          title={`Putar Foto ${index + 1} 90°`}
                          aria-label={`Putar Foto ${index + 1} 90°`}
                          className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1 text-[11px] font-semibold cursor-pointer disabled:opacity-50 transition-colors"
                        >
                          <RotateCw className="w-3.5 h-3.5" />
                          <span className="hidden xs:inline">Putar</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openQuickCropModal(photo.id)}
                          disabled={isBusy}
                          title={`Potong Foto ${index + 1}`}
                          aria-label={`Potong Foto ${index + 1}`}
                          className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1 text-[11px] font-semibold cursor-pointer disabled:opacity-50 transition-colors"
                        >
                          <Crop className="w-3.5 h-3.5" />
                          <span className="hidden xs:inline">Potong</span>
                        </button>
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemovePhoto(photo.id)}
                    disabled={isBusy}
                    aria-label={`Hapus ${isPdf ? 'PDF' : 'Foto'} ${index + 1}`}
                    title={`Hapus ${isPdf ? 'PDF' : 'Foto'} ${index + 1}`}
                    className="h-8 w-8 rounded-lg border border-red-200/80 dark:border-red-800/60 bg-red-50 dark:bg-red-950/45 hover:bg-red-100 dark:hover:bg-red-900/50 text-red-600 dark:text-red-400 flex items-center justify-center cursor-pointer disabled:opacity-50 shrink-0 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="px-2.5 py-1.5 flex items-center justify-between text-[11px] border-t border-slate-100 dark:border-slate-700/70">
                  <span className="font-semibold text-slate-700 dark:text-slate-200 font-mono-num">
                    {isPdf ? `PDF ${index + 1}` : `Foto ${index + 1}`}
                  </span>
                  {photo.status === 'ready' && (
                    <span
                      className={`font-semibold ${
                        !isPdf &&
                        photo.blurCheck &&
                        (photo.blurCheck.isBlurry ||
                          photo.blurCheck.isLowResolution ||
                          photo.blurCheck.isLowContrast)
                          ? 'px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {!isPdf && photo.blurCheck?.isBlurry
                        ? `Blur (${photo.blurCheck.sharpnessScore})`
                        : !isPdf && photo.blurCheck?.isLowResolution
                          ? 'Resolusi Kecil'
                          : 'Siap Scan'}
                    </span>
                  )}
                  {photo.status === 'analyzing' && <span className="text-slate-500 dark:text-slate-400">Membaca...</span>}
                  {photo.status === 'done' && (
                    <span
                      className={`px-1.5 py-0.5 rounded font-semibold ${
                        photo.ocrSource === 'offline'
                          ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200'
                          : 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
                      }`}
                    >
                      {photo.ocrSource === 'offline' ? 'Full Offline' : '⚡ Online'}
                    </span>
                  )}
                  {photo.status === 'error' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void runOcrBatch([photo])}
                      className="text-red-700 dark:text-red-400 font-bold underline cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {photo.isDraft ? 'Draft · Ulangi' : 'Gagal · Ulangi'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pre-check ketajaman/blur kanvas sebelum upload OCR */}
      {(() => {
        const blurryPhotos = photos
          .map((p, idx) => ({photo: p, idx: idx + 1}))
          .filter(
            ({photo}) =>
              !photo.isPdf &&
              photo.status !== 'done' &&
              photo.blurCheck &&
              (photo.blurCheck.isBlurry ||
                photo.blurCheck.isLowResolution ||
                photo.blurCheck.isLowContrast),
          );
        if (blurryPhotos.length === 0) return null;
        return (
          <div
            role="status"
            aria-live="polite"
            className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800/70 text-amber-950 dark:text-amber-100 text-xs space-y-1 leading-snug"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="flex-1 space-y-0.5">
                <p className="font-bold">
                  Pre-check Ketajaman Foto ({blurryPhotos.length} foto perlu diperhatikan):
                </p>
                <ul className="list-disc pl-4 space-y-0.5 text-xs text-amber-900 dark:text-amber-200">
                  {blurryPhotos.map(({photo, idx}) => (
                    <li key={photo.id}>
                      <strong>Foto {idx}</strong>:{' '}
                      {photo.blurCheck?.summary ||
                        `Ketajaman rendah (${photo.blurCheck?.sharpnessScore ?? 0}/100).`}
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-amber-800 dark:text-amber-300">
                  Disarankan foto ulang lebih stabil, lurus, dan terang sebelum upload OCR agar item &amp; modifier bundling terbaca akurat.
                </p>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Scan Semua Foto button + alignment reminder text */}
      {photos.length > 0 && (
        <div>
          <button
            type="button"
            onClick={handleScanAllPhotos}
            disabled={isBusy || (pendingCount === 0 && errorCount === 0)}
            className="w-full py-2.5 px-4 rounded-xl bg-red-50 dark:bg-red-950/45 hover:bg-red-100 dark:hover:bg-red-950/65 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800/70 disabled:bg-slate-100 dark:disabled:bg-slate-800 disabled:text-slate-400 dark:disabled:text-slate-500 disabled:border-slate-200 dark:disabled:border-slate-700 text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed transition-colors whitespace-nowrap"
          >
              {isBusy ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span className="truncate">
                    {scanningAttemptLabel || 'Membaca foto...'}
                  </span>
                </>
              ) : (
                <>
                  <ScanLine className="w-4 h-4 shrink-0" />
                  <span>
                    {errorCount > 0 && pendingCount === errorCount
                      ? `Ulangi Scan Foto (${errorCount})`
                      : pendingCount > 0
                        ? `Scan Semua Foto (${pendingCount})`
                        : 'Semua Foto Sudah Dipindai'}
                  </span>
                </>
              )}
          </button>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-center gap-1.5 text-center leading-tight">
            <Info className="w-3.5 h-3.5 shrink-0 text-slate-400 dark:text-slate-500" />
            <span>Pastikan foto struk lurus dan terang sebelum dipindai.</span>
          </p>
        </div>
      )}

      {/* Warning Draft khusus untuk status gagal/422 atau truncated (tidak menimpa header/rekap lama) */}
      {draftScan && !isBusy && (
        <div
          role="alert"
          className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/45 border border-amber-300 dark:border-amber-800/70 text-amber-950 dark:text-amber-100 space-y-2 text-xs leading-snug"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="flex-1 space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="px-1.5 py-0.5 rounded bg-amber-200 dark:bg-amber-900/70 text-amber-950 dark:text-amber-200 text-[10px] font-bold uppercase tracking-wide">
                  Draft · Tidak Disinkronkan
                </span>
                {draftScan.diagnostics.httpStatus && (
                  <span className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-[10px] font-mono-num font-semibold">
                    HTTP {draftScan.diagnostics.httpStatus}
                  </span>
                )}
                {draftScan.diagnostics.truncated && (
                  <span className="px-1.5 py-0.5 rounded bg-red-100 dark:bg-red-950/60 text-red-900 dark:text-red-300 text-[10px] font-semibold">
                    Terpotong ({draftScan.diagnostics.finishReason || 'truncated'})
                  </span>
                )}
                {draftScan.diagnostics.model && (
                  <span className="text-[10.5px] font-mono-num text-amber-900 dark:text-amber-200">
                    Model: {draftScan.diagnostics.model}
                  </span>
                )}
              </div>
              <p className="font-semibold text-amber-950 dark:text-amber-100 break-words">
                {draftScan.reason}
              </p>
              <p className="text-[11px] text-amber-900 dark:text-amber-200">
                Header struk dan rekap penjualan sebelumnya tetap dipertahankan agar data tidak tertimpa oleh hasil Draft.
              </p>
              {formatAttemptsSummary(draftScan.diagnostics.attempts) && (
                <p className="text-[10.5px] font-mono-num text-amber-800 dark:text-amber-300">
                  Riwayat model: {formatAttemptsSummary(draftScan.diagnostics.attempts)}
                </p>
              )}
              {(draftScan.diagnostics.blurWarnings?.length ?? 0) > 0 && (
                <div className="pt-1">
                  <p className="font-bold text-[11px] text-amber-950 dark:text-amber-100">Peringatan Blur Server:</p>
                  <ul className="list-disc pl-4 text-[11px] space-y-0.5">
                    {draftScan.diagnostics.blurWarnings!.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}
              {(draftScan.diagnostics.reviewItems?.length ?? 0) > 0 && (
                <div className="pt-1">
                  <p className="font-bold text-[11px] text-amber-950 dark:text-amber-100">Item Perlu Dicek ([CEK STRUK]):</p>
                  <ul className="list-disc pl-4 text-[11px] font-mono-num space-y-0.5">
                    {draftScan.diagnostics.reviewItems!.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
              {draftScan.rawText && (
                <div className="pt-1 space-y-1">
                  <button
                    type="button"
                    onClick={() => setIsDraftTextOpen((prev) => !prev)}
                    className="text-[11px] font-semibold text-amber-900 dark:text-amber-300 underline cursor-pointer"
                  >
                    {isDraftTextOpen
                      ? 'Sembunyikan Teks Draft'
                      : `Lihat Teks Draft (${draftScan.rawText.split('\n').length} baris)`}
                  </button>
                  {isDraftTextOpen && (
                    <textarea
                      readOnly
                      rows={4}
                      value={draftScan.rawText}
                      className="w-full rounded-lg border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-950/75 p-2 text-[11px] font-mono-num text-slate-800 dark:text-slate-100"
                    />
                  )}
                </div>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {photos.some((p) => !isPhotoScannedValid(p)) && (
              <button
                type="button"
                onClick={() =>
                  void runOcrBatch(
                    photosRef.current.filter((p) => !isPhotoScannedValid(p)),
                    ocrMode === 'offline' ? {forceLocalOnce: true} : undefined,
                  )
                }
                className="h-9 px-3 rounded-lg bg-white dark:bg-slate-900 hover:bg-amber-100 dark:hover:bg-amber-950/70 border border-amber-300 dark:border-amber-800 text-xs font-semibold text-amber-950 dark:text-amber-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                <span>Scan Ulang</span>
              </button>
            )}
            {photos.some((p) => !p.isPdf && p.mimeType !== 'application/pdf' && !isPhotoScannedValid(p)) && (
              <button
                type="button"
                onClick={() => openQuickCropModal()}
                className="h-9 px-3 rounded-lg bg-white dark:bg-slate-900 hover:bg-amber-100 dark:hover:bg-amber-950/70 border border-amber-300 dark:border-amber-800 text-xs font-semibold text-amber-950 dark:text-amber-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Crop className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                <span>Potong Bagian Struk</span>
              </button>
            )}
            {ocrMode === 'online' && photos.some((p) => !isPhotoScannedValid(p)) && (
              <button
                type="button"
                onClick={() =>
                  void runOcrBatch(
                    photosRef.current.filter((p) => !isPhotoScannedValid(p)),
                    {forceLocalOnce: true},
                  )
                }
                className="h-9 px-3 rounded-lg bg-white dark:bg-slate-900 hover:bg-amber-100 dark:hover:bg-amber-950/70 border border-amber-300 dark:border-amber-800 text-xs font-semibold text-amber-950 dark:text-amber-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <ScanLine className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                <span>Coba OCR Lokal (Tesseract)</span>
              </button>
            )}
            {draftScan.rawText && (
              <button
                type="button"
                onClick={() => {
                  const nextText = draftScan.rawText;
                  onOcrTextChange(nextText);
                  setIsOcrTextOpen(false);
                  setDraftScan(null);
                  syncReceiptText(nextText);
                  showSyncToast('✓ Teks Draft diterapkan secara manual');
                }}
                className="h-9 px-3 rounded-lg bg-white dark:bg-slate-900 hover:bg-amber-100 dark:hover:bg-amber-950/70 border border-amber-300 dark:border-amber-800 text-xs font-semibold text-amber-950 dark:text-amber-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Check className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                <span>Terapkan Draft Manual</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setDraftScan(null)}
              className="h-9 px-3 rounded-lg bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <X className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              <span>Tutup Draft</span>
            </button>
          </div>
        </div>
      )}

      {/* Error / Status Alert tepat di area foto + info model/attempt gagal + tombol potong cepat & OCR lokal */}
      {(errorMsg || errorCount > 0) && !isBusy && !draftScan && (() => {
        const activeFailDiag =
          failedDiagnostics ??
          photos.find((p) => p.status === 'error' && p.proxyDiagnostics)?.proxyDiagnostics ??
          null;
        const attemptSummary =
          activeFailDiag?.failedAttemptSummary ||
          formatAttemptsSummary(activeFailDiag?.attempts);
        return (
          <div
            role="alert"
            className="p-3 rounded-xl bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-800/70 text-red-800 dark:text-red-200 space-y-2.5 text-xs leading-snug"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-600 dark:text-red-400" />
              <div className="flex-1 min-w-0 space-y-1">
                <p className="break-words font-medium">
                  {errorMsg ||
                    photos.find((p) => p.status === 'error')?.error ||
                    'Sebagian foto gagal dibaca. Potong bagian struk atau tekan "Scan Ulang".'}
                </p>
                {activeFailDiag && (
                  <div className="rounded-lg bg-white/80 dark:bg-slate-900/80 border border-red-200/80 dark:border-red-800/60 px-2.5 py-1.5 text-xs font-mono-num text-red-900 dark:text-red-200 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      {activeFailDiag.model && (
                        <span>
                          <strong>Model terakhir:</strong> {activeFailDiag.model}
                        </span>
                      )}
                      {typeof activeFailDiag.httpStatus === 'number' && (
                        <span>· HTTP {activeFailDiag.httpStatus}</span>
                      )}
                      {typeof activeFailDiag.payloadKb === 'number' && (
                        <span>· {activeFailDiag.payloadKb} KB</span>
                      )}
                    </div>
                    {attemptSummary && (
                      <p className="text-[11px] text-red-800 dark:text-red-300 break-words">
                        Attempt gagal: {attemptSummary}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {photos.some((p) => !p.isPdf && p.mimeType !== 'application/pdf' && !isPhotoScannedValid(p)) && (
                <button
                  type="button"
                  onClick={() => openQuickCropModal()}
                  className="h-9 px-3 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Crop className="w-3.5 h-3.5" />
                  <span>Potong Bagian Struk &amp; Scan Ulang</span>
                </button>
              )}
              {photos.some((p) => !isPhotoScannedValid(p)) && (
                <button
                  type="button"
                  onClick={() =>
                    void runOcrBatch(
                      photosRef.current.filter((p) => !isPhotoScannedValid(p)),
                      ocrMode === 'offline' ? {forceLocalOnce: true} : undefined,
                    )
                  }
                  className="h-9 px-3 rounded-lg bg-white dark:bg-slate-900 hover:bg-red-100 dark:hover:bg-red-950/70 border border-red-300 dark:border-red-800 text-xs font-semibold text-red-900 dark:text-red-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-red-700 dark:text-red-400" />
                  <span>Scan Ulang</span>
                </button>
              )}
              {ocrMode === 'online' && photos.some((p) => !isPhotoScannedValid(p)) && (
                <button
                  type="button"
                  onClick={() =>
                    void runOcrBatch(
                      photosRef.current.filter((p) => !isPhotoScannedValid(p)),
                      {forceLocalOnce: true},
                    )
                  }
                  className="h-9 px-3 rounded-lg bg-white dark:bg-slate-900 hover:bg-amber-50 dark:hover:bg-amber-950/60 border border-amber-300 dark:border-amber-800 text-xs font-semibold text-amber-900 dark:text-amber-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <ScanLine className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                  <span>Coba OCR Lokal (Tesseract)</span>
                </button>
              )}
              {(photos.length > 0 || ocrText.trim()) && (
                <button
                  type="button"
                  onClick={handleClearPhotos}
                  className="h-9 px-3 rounded-lg bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                  <span>Reset</span>
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {/* Preview Potongan Kertas Struk / Layar Tablet (khusus mode offline — disembunyikan total di tampilan OCR online) */}
      {(() => {
        if (ocrMode !== 'offline' || lastOcrSource === 'online') return null;
        const photosWithStrips = photos.filter(
          (p) =>
            p.status === 'done' &&
            p.stripPreviews &&
            p.stripPreviews.length > 0,
        );
        if (photosWithStrips.length === 0) return null;
        const totalDetectedStrips = countTotalDetectedStrips(photosWithStrips);
        const bannerSummary = formatTabletBannerSummary(
          ocrText,
          totalDetectedStrips,
          photosWithStrips,
        );
        const isTabletMode = bannerSummary.mode === 'tablet';
        const isMixedMode = bannerSummary.mode === 'mixed';
        const containerTone = isTabletMode
          ? 'bg-sky-50/70 dark:bg-sky-950/35 border-sky-200/80 dark:border-sky-800/60'
          : isMixedMode
            ? 'bg-slate-50/90 dark:bg-slate-900/60 border-slate-200 dark:border-slate-700'
            : 'bg-amber-50/60 dark:bg-amber-950/35 border-amber-200/80 dark:border-amber-800/60';
        const titleTone = isTabletMode
          ? 'text-sky-900 dark:text-sky-200'
          : isMixedMode
            ? 'text-slate-900 dark:text-slate-100'
            : 'text-amber-900 dark:text-amber-200';
        const subTone = isTabletMode
          ? 'text-sky-800/85 dark:text-sky-300/85'
          : isMixedMode
            ? 'text-slate-600 dark:text-slate-400'
            : 'text-amber-800/85 dark:text-amber-300/85';
        const toggleTone = isTabletMode
          ? 'hover:bg-sky-100 dark:hover:bg-sky-950/70 border-sky-200 dark:border-sky-800 text-sky-900 dark:text-sky-200'
          : isMixedMode
            ? 'hover:bg-slate-100 dark:hover:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100'
            : 'hover:bg-amber-100 dark:hover:bg-amber-950/70 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200';

        const resolvePhotoKind = (p: PhotoScanItem): 'tablet-modal' | 'multi-strip' | 'single-receipt' => {
          const previewLen = p.stripPreviews?.length ?? p.detectedStripCount ?? 0;
          if (previewLen >= 2) return 'multi-strip';
          if (p.sourceType) return p.sourceType;
          if (p.isTabletModal) return 'tablet-modal';
          if (bannerSummary.mode === 'tablet') return 'tablet-modal';
          return 'single-receipt';
        };

        const tabletPhotoCount = photosWithStrips.filter(
          (p) => resolvePhotoKind(p) === 'tablet-modal',
        ).length;
        const singleReceiptCount = photosWithStrips.filter(
          (p) => resolvePhotoKind(p) === 'single-receipt',
        ).length;

        return (
          <div className={`rounded-xl border overflow-hidden ${containerTone}`}>
            <div className="px-3 py-2 flex items-center justify-between gap-2">
              <div className="min-w-0 flex flex-col gap-0.5">
                <span className={`text-xs font-semibold inline-flex items-center gap-1.5 min-w-0 ${titleTone}`}>
                  {isTabletMode ? (
                    <Tablet className="w-3.5 h-3.5 shrink-0" />
                  ) : isMixedMode ? (
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <Receipt className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="truncate">{bannerSummary.title}</span>
                </span>
                {bannerSummary.sectionBadges.length > 0 && (
                  <span className={`text-[11px] pl-5 truncate ${subTone}`}>
                    Bagian terpetakan: {bannerSummary.sectionBadges.join(' · ')}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowStripPreview((prev) => !prev)}
                aria-expanded={showStripPreview}
                className={`h-8 px-3 rounded-lg bg-white dark:bg-slate-900 border text-xs font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${toggleTone}`}
              >
                <Eye className="w-3.5 h-3.5" />
                <span>
                  {showStripPreview
                    ? 'Tutup Preview'
                    : isTabletMode
                      ? 'Preview Layar'
                      : 'Preview Potongan'}
                </span>
              </button>
            </div>
            {showStripPreview && (
              <div className="px-3 pb-3 space-y-2.5">
                {photosWithStrips.map((p, photoIdx) => {
                  const kind = resolvePhotoKind(p);
                  const isTabletPhoto = kind === 'tablet-modal';
                  const isSingleReceipt = kind === 'single-receipt';
                  const previews = p.stripPreviews ?? [];
                  const gridClass = isTabletPhoto
                    ? previews.length > 1
                      ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5'
                      : 'grid grid-cols-1 gap-2.5'
                    : isSingleReceipt
                      ? previews.length > 1
                        ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5'
                        : 'grid grid-cols-1 gap-2.5'
                      : previews.length === 2
                        ? 'grid grid-cols-2 gap-2.5'
                        : 'grid grid-cols-2 sm:grid-cols-3 gap-2.5';
                  const cardBorderClass = isTabletPhoto
                    ? 'border-sky-300/90 dark:border-sky-700/80'
                    : 'border-amber-300/80 dark:border-amber-700/70';
                  const cardHeaderClass = isTabletPhoto
                    ? 'bg-sky-100/80 dark:bg-sky-900/50 text-sky-900 dark:text-sky-200'
                    : 'bg-amber-100/70 dark:bg-amber-900/40 text-amber-900 dark:text-amber-200';
                  const imgHeightClass = isTabletPhoto
                    ? 'h-60 sm:h-80'
                    : isSingleReceipt
                      ? 'h-72 sm:h-96'
                      : 'h-56 sm:h-64';
                  const sectionHint =
                    isTabletPhoto && p.detectedSectionLabels && p.detectedSectionLabels.length > 0
                      ? p.detectedSectionLabels.join(' · ')
                      : null;

                  return (
                    <div key={p.id} className="space-y-1">
                      {(photosWithStrips.length > 1 || isMixedMode) && (
                        <p className="text-[10px] font-semibold inline-flex items-center gap-1 text-slate-700 dark:text-slate-300">
                          {isTabletPhoto ? (
                            <Tablet className="w-3 h-3 text-sky-600 dark:text-sky-400 shrink-0" />
                          ) : (
                            <Receipt className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />
                          )}
                          <span>
                            {isTabletPhoto
                              ? `Foto ${photoIdx + 1} · Layar Tablet (utuh)`
                              : isSingleReceipt
                                ? `Foto ${photoIdx + 1} · Struk Kertas (utuh)`
                                : `Foto ${photoIdx + 1} · ${previews.length} potongan struk`}
                          </span>
                        </p>
                      )}
                      <div className={gridClass}>
                        {previews.map((previewUrl, stripIdx) => {
                          const slotLabel = isTabletPhoto
                            ? formatTabletSlotLabel(
                                tabletPhotoCount > 1
                                  ? photosWithStrips
                                      .slice(0, photoIdx + 1)
                                      .filter((it) => resolvePhotoKind(it) === 'tablet-modal').length - 1
                                  : 0,
                                tabletPhotoCount,
                                sectionHint ? [sectionHint] : undefined,
                              )
                            : isSingleReceipt
                              ? formatSingleReceiptSlotLabel(
                                  singleReceiptCount > 1
                                    ? photosWithStrips
                                        .slice(0, photoIdx + 1)
                                        .filter((it) => resolvePhotoKind(it) === 'single-receipt').length - 1
                                    : 0,
                                  singleReceiptCount,
                                )
                              : formatStripSlotLabel(
                                  stripIdx,
                                  p.stripPreviews?.length ?? p.detectedStripCount ?? 0,
                                );

                          return (
                            <div
                              key={`${p.id}-strip-${stripIdx}`}
                              className={`rounded-lg bg-white dark:bg-slate-900 border overflow-hidden flex flex-col ${cardBorderClass}`}
                            >
                              <div className={`px-2 py-1 text-[10px] font-semibold inline-flex items-center justify-between gap-1.5 ${cardHeaderClass}`}>
                                <span className="inline-flex items-center gap-1 min-w-0 truncate">
                                  {isTabletPhoto ? (
                                    <Tablet className="w-3 h-3 shrink-0" />
                                  ) : (
                                    <Receipt className="w-3 h-3 shrink-0" />
                                  )}
                                  <span className="truncate">
                                    {isTabletPhoto
                                      ? 'Layar Tablet'
                                      : isSingleReceipt
                                        ? 'Struk Kertas'
                                        : `Potongan Struk ${stripIdx + 1}`}
                                  </span>
                                </span>
                                <span className="font-mono-num opacity-80 shrink-0">
                                  {isTabletPhoto
                                    ? 'Utuh'
                                    : isSingleReceipt
                                      ? '1 Lbr'
                                      : `${stripIdx + 1}/${previews.length}`}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setZoomFitMode('fit');
                                  setZoomedPreview({
                                    url: previewUrl,
                                    title: slotLabel,
                                    subtitle:
                                      p.previewDetail?.classificationReason ??
                                      (isTabletPhoto
                                        ? 'Layar tablet POS utuh tanpa dibelah'
                                        : 'Hasil isolasi kertas struk untuk OCR offline'),
                                    isTablet: isTabletPhoto,
                                    detail: p.previewDetail,
                                  });
                                }}
                                title="Ketuk untuk memperbesar hasil kanvas"
                                className="relative group block w-full bg-slate-100 dark:bg-slate-800 cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500"
                              >
                                <img
                                  src={previewUrl}
                                  alt={
                                    isTabletPhoto
                                      ? `Layar tablet POS ${photoIdx + 1}`
                                      : isSingleReceipt
                                        ? `Struk kertas utuh ${photoIdx + 1}`
                                        : `Potongan struk ${stripIdx + 1}`
                                  }
                                  loading="lazy"
                                  decoding="async"
                                  className={`w-full ${imgHeightClass} object-contain`}
                                />
                                <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-slate-900/70 text-white text-[9px] font-semibold inline-flex items-center gap-0.5 opacity-90 group-hover:opacity-100">
                                  <ZoomIn className="w-2.5 h-2.5" />
                                  <span>Perbesar</span>
                                </span>
                              </button>
                              <span className="px-2 py-1 text-[10px] font-semibold text-center text-slate-700 dark:text-slate-200 border-t border-slate-100 dark:border-slate-800 truncate">
                                {slotLabel}
                              </span>
                            </div>
                          );
                        })}
                      </div>

                      {p.previewDetail && (
                        <div className={`rounded-lg border px-2.5 py-2 space-y-1.5 text-[10px] ${
                          isTabletPhoto
                            ? 'bg-sky-50/75 dark:bg-sky-950/40 border-sky-200/80 dark:border-sky-800/60 text-sky-950 dark:text-sky-100'
                            : 'bg-amber-50/70 dark:bg-amber-950/35 border-amber-200/80 dark:border-amber-800/60 text-amber-950 dark:text-amber-100'
                        }`}>
                          <div className="flex items-start justify-between gap-2">
                            <span className="font-semibold leading-snug">
                              {p.previewDetail.classificationReason}
                            </span>
                            {p.previewDetail.receiptNo && (
                              <span className="font-mono-num shrink-0 px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-900/70 border border-current/15 text-[9px] font-bold">
                                #{p.previewDetail.receiptNo}
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] font-mono-num opacity-90">
                            <span>Akurasi ~{p.previewDetail.averageConfidence}%</span>
                            <span>·</span>
                            <span>Rasio 1:{p.previewDetail.boxAspectRatio.toFixed(1)}</span>
                            <span>·</span>
                            <span>
                              {isTabletPhoto ? 'Layar' : 'Kertas'} {p.previewDetail.paperRatioPct}%
                            </span>
                            {Math.abs(p.previewDetail.skewAngleDeg) >= 0.3 && (
                              <>
                                <span>·</span>
                                <span>Miring {Math.abs(p.previewDetail.skewAngleDeg).toFixed(1)}°</span>
                              </>
                            )}
                            <span>·</span>
                            <span>{p.previewDetail.lineCount} baris</span>
                            {p.previewDetail.deskMarginTrimmed && (
                              <>
                                <span>·</span>
                                <span className="font-sans font-semibold text-emerald-700 dark:text-emerald-300">
                                  Margin meja dirapikan
                                </span>
                              </>
                            )}
                          </div>

                          {(p.previewDetail.detectedCategories.length > 0 ||
                            p.previewDetail.detectedSections.length > 0) && (
                            <div className="flex flex-wrap items-center gap-1 pt-0.5">
                              <span className="font-sans font-semibold opacity-75 mr-0.5">
                                {isTabletPhoto ? 'Bagian:' : 'Terbaca:'}
                              </span>
                              {(isTabletPhoto
                                ? p.previewDetail.detectedSections
                                : p.previewDetail.detectedCategories.length > 0
                                  ? p.previewDetail.detectedCategories
                                  : p.previewDetail.detectedSections
                              ).map((tag) => (
                                <span
                                  key={`${p.id}-tag-${tag}`}
                                  className={`px-1.5 py-0.5 rounded font-sans text-[9px] font-semibold ${
                                    isTabletPhoto
                                      ? 'bg-sky-100/90 dark:bg-sky-900/60 text-sky-800 dark:text-sky-200'
                                      : 'bg-amber-100/90 dark:bg-amber-900/55 text-amber-900 dark:text-amber-200'
                                  }`}
                                >
                                  {tag}
                                </span>
                              ))}
                            </div>
                          )}

                          <div className="flex items-center gap-2 pt-0.5">
                            <div
                              className="relative w-12 h-8 rounded border border-slate-300 dark:border-slate-700 bg-slate-200/80 dark:bg-slate-800 overflow-hidden shrink-0"
                              aria-hidden="true"
                            >
                              <div
                                className={`absolute border ${
                                  isTabletPhoto
                                    ? 'bg-sky-500/35 border-sky-600 dark:border-sky-400'
                                    : 'bg-amber-500/40 border-amber-600 dark:border-amber-400'
                                }`}
                                style={{
                                  left: `${Math.round(p.previewDetail.cropBoundsNorm.x * 100)}%`,
                                  top: `${Math.round(p.previewDetail.cropBoundsNorm.y * 100)}%`,
                                  width: `${Math.max(8, Math.round(p.previewDetail.cropBoundsNorm.width * 100))}%`,
                                  height: `${Math.max(10, Math.round(p.previewDetail.cropBoundsNorm.height * 100))}%`,
                                }}
                              />
                            </div>
                            <span className="text-[9px] leading-tight opacity-80">
                              Area terdeteksi: kiri{' '}
                              {Math.round(p.previewDetail.cropBoundsNorm.x * 100)}%, lebar{' '}
                              {Math.round(p.previewDetail.cropBoundsNorm.width * 100)}%, tinggi{' '}
                              {Math.round(p.previewDetail.cropBoundsNorm.height * 100)}% dari foto asli.
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      {/* Clear divider separating upload from OCR text & Sinkronisasi */}
      <div className="pt-3 border-t border-slate-200/75 dark:border-slate-800 space-y-3">
        {/* Info Header Struk: Outlet/Daerah & Tanggal/Waktu Shift (Clean unboxed metadata) */}
        {showHeaderSummaryCard && (
          <div className="px-0.5 space-y-1.5">
            <div className="flex items-start gap-2 text-xs">
              <MapPin className="w-3.5 h-3.5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 leading-snug flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span className={displayOutletLabel ? 'font-bold text-slate-900 dark:text-slate-100' : 'text-slate-400 dark:text-slate-500 italic'}>
                  {displayOutletLabel || 'Outlet belum diisi'}
                </span>
                {isShowingRetainedData ? (
                  <>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                    <span className="text-amber-700 dark:text-amber-400 font-semibold">Data Sesi Sebelumnya</span>
                  </>
                ) : outletSourceKind === 'receipt' && hasValidSyncedReceipt ? (
                  <>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                    <span className="text-emerald-700 dark:text-emerald-400 font-medium">Terdeteksi dari Struk</span>
                  </>
                ) : outletSourceKind === 'manual' ? (
                  <>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                    <span className="text-amber-700 dark:text-amber-400 font-medium">Outlet Tersimpan (Manual)</span>
                  </>
                ) : null}
              </div>
            </div>
            {displayShiftDateTime && (
              <div className="flex items-start gap-2 text-xs">
                <Calendar className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1 leading-snug text-slate-600 dark:text-slate-400">
                  <span className="font-semibold text-slate-800 dark:text-slate-200 font-mono-num">
                    {displayShiftDateTime}
                  </span>
                  {(activeHeaderMeta?.operator || activeHeaderMeta?.reportNo) && (
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 ml-1.5">
                      ·{' '}
                      {[
                        activeHeaderMeta.operator ? `OP ${activeHeaderMeta.operator}` : null,
                        activeHeaderMeta.reportNo ? `#${activeHeaderMeta.reportNo}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Accordion: Hasil Teks dari Foto */}
        <div className="rounded-xl bg-[#F4F6F9] dark:bg-slate-800/75 border border-slate-200/80 dark:border-slate-700/70 overflow-hidden">
          <div className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setIsOcrTextOpen((prev) => !prev)}
              aria-expanded={isOcrTextOpen}
              className="flex items-center gap-1.5 text-left min-w-0 flex-1 cursor-pointer py-0.5"
            >
              <FileText className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
                Hasil Teks dari Foto (Bisa Diedit)
              </span>
              {ocrText.trim() && (
                <span className="text-[10px] font-mono-num text-slate-500 dark:text-slate-400 shrink-0">
                  ({ocrText.split('\n').length} baris)
                </span>
              )}
              {isOcrTextOpen ? (
                <ChevronUp className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0 ml-auto" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0 ml-auto" />
              )}
            </button>

            {ocrText.trim() && (
              <div className="flex items-center gap-1.5 shrink-0">
                {(lastOcrSource || photos.some((p) => p.status === 'done' && p.ocrSource)) && (() => {
                  const activeSource =
                    lastOcrSource ??
                    photos.find((p) => p.status === 'done' && p.ocrSource)?.ocrSource ??
                    'online';
                  return (
                    <span
                      className={`px-1.5 py-0.5 rounded-md border text-[10px] font-semibold whitespace-nowrap ${
                        activeSource === 'offline'
                          ? 'bg-amber-50 dark:bg-amber-950/60 border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-300'
                          : 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300'
                      }`}
                    >
                      {activeSource === 'offline' ? 'Full Offline' : '⚡ AI Online'}
                    </span>
                  );
                })()}
                <button
                  type="button"
                  onClick={() => void handleCopyText()}
                  className="h-8 sm:h-7 px-2.5 sm:px-2 rounded-lg bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                >
                  {copiedText ? (
                    <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copiedText ? 'Tersalin' : 'Salin Teks'}</span>
                </button>
              </div>
            )}
          </div>

          {isOcrTextOpen && (
            <div className="px-3 pb-3">
              <textarea
                id="ocr-raw-text"
                rows={5}
                value={ocrText}
                onChange={(e) => {
                  const val = e.target.value;
                  onOcrTextChange(val);
                  if (!val.trim()) {
                    setNoItemsWarning(false);
                  }
                }}
                placeholder="Tempel atau edit teks struk penjualan di sini, lalu tekan Sinkronisasi..."
                className="w-full rounded-lg border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-950/75 p-2.5 text-xs font-mono-num text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-red-500"
              />
            </div>
          )}
        </div>

        {/* Full-width Sinkronisasi button (always clickable whenever text/photos exist) */}
        <button
          type="button"
          onClick={handleManualSync}
          disabled={isBusy || (!ocrText.trim() && photos.length === 0)}
          className={`w-full h-11 sm:h-10 px-4 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
            isDirty
              ? 'bg-amber-50 dark:bg-amber-950/50 hover:bg-amber-100 dark:hover:bg-amber-950/70 active:bg-amber-200 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-800/70'
              : 'bg-slate-100 dark:bg-slate-800 border border-slate-200/85 dark:border-slate-700/70 hover:bg-slate-200/80 dark:hover:bg-slate-700 active:bg-slate-300 text-slate-800 dark:text-slate-100'
          }`}
        >
          <RefreshCw className={`w-4 h-4 shrink-0 ${isBusy ? 'animate-spin text-red-600 dark:text-red-400' : ''}`} />
          <span>{isBusy ? 'Membaca foto...' : 'Sinkronisasi'}</span>
          {isDirty && !isBusy && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-200/80 dark:bg-amber-900/70 text-amber-950 dark:text-amber-200 text-[10px] font-bold">
              Belum disinkronkan
            </span>
          )}
        </button>

        {/* Manual / Auto Sync Toast Feedback */}
        {syncToast && (
          <div
            role="status"
            aria-live="polite"
            className="px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/45 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-200 text-xs font-semibold flex items-center justify-center text-center shadow-xs"
          >
            {syncToast}
          </div>
        )}

        {/* Stock Opname Status & SO vs Dretail Diff Comparison */}
        {syncedSoSummary && !isBusy && (
          <div className="px-3 py-2 rounded-xl bg-sky-50 dark:bg-sky-950/45 border border-sky-200 dark:border-sky-800/60 text-sky-900 dark:text-sky-200 text-xs font-medium leading-snug">
            {syncedSoSummary}
          </div>
        )}

        {syncedSoDiffs.length > 0 && !isBusy && (
          <div
            role="status"
            aria-live="polite"
            className="px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800/60 text-amber-950 dark:text-amber-100 text-xs space-y-1"
          >
            <div className="flex items-center gap-1.5 font-bold">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>Perbandingan SO vs Struk:</span>
            </div>
            <ul className="list-disc pl-4 space-y-0.5 text-[11px] font-mono-num text-amber-900 dark:text-amber-200">
              {syncedSoDiffs.map((diffMsg, idx) => (
                <li key={idx}>{diffMsg}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Guard warning when suspicious OCR numbers were held from calculations without altering raw text */}
        {syncGuardWarnings.length > 0 && !isBusy && (
          <div
            role="status"
            aria-live="polite"
            className="px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800/60 text-amber-950 dark:text-amber-100 text-xs space-y-1"
          >
            <div className="flex items-center gap-1.5 font-bold">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>Sebagian angka tampak tidak wajar (teks asli tetap utuh):</span>
            </div>
            <ul className="list-disc pl-4 space-y-0.5 text-[11px] font-mono-num text-amber-900 dark:text-amber-200">
              {syncGuardWarnings.map((wMsg, idx) => (
                <li key={idx}>{wMsg}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Warning when no menu items matched */}
        {noItemsWarning && !isBusy && (
          <div
            role="status"
            aria-live="polite"
            className="px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-xs font-semibold flex items-center gap-2"
          >
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>Tidak ada item menu yang terbaca. Periksa teks struk di atas atau tekan Reset.</span>
          </div>
        )}

        {/* Accordion: Item yang Ditambahkan ke Penjualan + 1 Card Ringkasan Validasi Terpadu */}
        {(() => {
          const nonDraftDiag =
            lastScanDiagnostics && !lastScanDiagnostics.isDraft ? lastScanDiagnostics : null;
          const blurWarnings = nonDraftDiag?.blurWarnings ?? [];
          const reviewItems = nonDraftDiag?.reviewItems ?? [];
          const hasDiagnosticWarning =
            Boolean(nonDraftDiag?.needsReview) ||
            blurWarnings.length > 0 ||
            reviewItems.length > 0;
          const hasDraftState = Boolean(draftScan);

          const hasLiveStock = Boolean(
            liveSummary &&
              (liveSummary.totalAllPortions > 0 ||
                liveSummary.internalStockDiff !== 0 ||
                liveSummary.qtyMismatch ||
                liveSummary.itemSalesMismatch ||
                liveSummary.bagManualMismatch ||
                liveSummary.isFromSoRoughEstimate ||
                liveSummary.actionIssues.length > 0 ||
                liveSummary.hasPaymentMethods),
          );

          const shouldShowSection =
            activeImpacts.length > 0 ||
            hasReceiptTotal ||
            Boolean(syncedDetectedPayments) ||
            hasLiveStock ||
            hasDiagnosticWarning;

          if (!shouldShowSection) return null;

          // Gabungkan info item sales (utamakan data live dari App.tsx agar ikut berubah saat diedit manual)
          const itemSalesReceipt =
            liveSummary && liveSummary.itemSalesReceipt > 0
              ? liveSummary.itemSalesReceipt
              : syncedItemSalesReceipt;
          const liveParsedOmset = liveSummary?.parsedItemsOmset ?? 0;
          const liveCalcOmset = liveSummary?.calculatedOmset ?? 0;
          const effectiveCheckOmset = liveSummary
            ? liveParsedOmset > 0 &&
              !(
                itemSalesReceipt > 0 &&
                liveParsedOmset === itemSalesReceipt &&
                liveCalcOmset > 0 &&
                liveCalcOmset !== itemSalesReceipt
              )
              ? liveParsedOmset
              : liveCalcOmset > 0
                ? liveCalcOmset
                : effectiveItemsOmset
            : effectiveItemsOmset;
          const omsetSignedDiff =
            itemSalesReceipt > 0 ? effectiveCheckOmset - itemSalesReceipt : 0;
          const itemSubtotalDiff = Math.abs(omsetSignedDiff);
          const effectiveReceiptQty =
            liveSummary?.receiptQty !== undefined ? liveSummary.receiptQty : syncedReceiptTotal;
          const effectivePortions = liveSummary
            ? liveSummary.totalAllPortions
            : syncedSubItemsQty;
          const effectiveQtyDiff =
            effectiveReceiptQty !== null ? effectivePortions - effectiveReceiptQty : 0;
          const hasQtyMismatch = liveSummary
            ? liveSummary.qtyMismatch
            : hasReceiptTotal && qtyDiff !== 0;
          const hasItemSalesMismatch = liveSummary
            ? liveSummary.itemSalesMismatch
            : itemSalesReceipt > 0 && itemSubtotalDiff > 0;
          const hasBagManualMismatch = Boolean(liveSummary?.bagManualMismatch);
          const hasInternalStockDiff = Boolean(
            liveSummary && liveSummary.internalStockDiff !== 0,
          );
          const showDivergedCalcOmset =
            Boolean(liveSummary) &&
            liveParsedOmset > 0 &&
            liveCalcOmset > 0 &&
            liveParsedOmset !== liveCalcOmset &&
            effectiveCheckOmset === liveParsedOmset;

          // Gabungkan info pembayaran (utamakan liveSummary agar selalu sinkron)
          const dp = syncedDetectedPayments;
          const legacyCashOut = dp?.cashOut ?? 0;
          const legacyCashIn = dp?.cashIn ?? 0;
          const legacyPosCash =
            (dp?.posCash ?? 0) > 0
              ? dp!.posCash!
              : (dp?.totalCash ?? 0) > 0
                ? legacyCashOut > 0 || legacyCashIn > 0
                  ? Math.max(0, dp!.totalCash + legacyCashOut - legacyCashIn)
                  : dp!.totalCash
                : 0;
          const legacySettlementCash =
            (dp?.settlementCash ?? 0) > 0
              ? dp!.settlementCash!
              : Math.max(0, legacyPosCash - legacyCashOut + legacyCashIn);
          const legacyQr = dp?.qrBca ?? 0;
          const legacyTt = dp?.tiktokGo ?? 0;
          const legacyGf = dp?.gofood ?? 0;
          const legacyTargetOmset =
            (dp?.printedOmset ?? 0) > 0
              ? dp!.printedOmset!
              : (dp?.printedGrossSales ?? 0) > 0
                ? dp!.printedGrossSales!
                : dp?.totalOmset ?? 0;

          const useLivePayments = Boolean(liveSummary?.hasPaymentMethods);
          const payCash = useLivePayments ? liveSummary!.posCashMethod : legacyPosCash;
          const payQr = useLivePayments ? liveSummary!.qrBca : legacyQr;
          const payTt = useLivePayments ? liveSummary!.tiktokGoNet : legacyTt;
          const payGf = useLivePayments ? liveSummary!.gofood : legacyGf;
          const payCashOut = useLivePayments ? liveSummary!.cashOut : legacyCashOut;
          const payCashOutNote = useLivePayments
            ? liveSummary!.cashOutNote
            : dp?.cashOutNote;
          const payCashIn = useLivePayments ? liveSummary!.cashIn : legacyCashIn;
          const paySettlementCash = useLivePayments
            ? liveSummary!.expectedCash
            : legacySettlementCash;
          const payDiscountBill =
            (liveSummary?.discountBill ?? 0) > 0
              ? liveSummary!.discountBill
              : dp?.tiktokGoDiscount ?? 0;
          const payTargetOmset = useLivePayments
            ? liveSummary!.paymentTargetOmset
            : legacyTargetOmset;
          const payTotalSum = useLivePayments
            ? liveSummary!.totalMethodPaymentSum
            : payCash + payQr + payTt + payGf;
          const paymentParts = [
            payCash > 0 ? `CASH ${formatRupiah(payCash)}` : null,
            payQr > 0 ? `QR BCA ${formatRupiah(payQr)}` : null,
            payTt > 0 ? `TIKTOK GO ${formatRupiah(payTt)}` : null,
            payGf > 0 ? `GOFOOD ${formatRupiah(payGf)}` : null,
          ].filter(Boolean) as string[];
          const hasAnyPaymentBlock =
            paymentParts.length > 0 ||
            payCashOut > 0 ||
            payCashIn > 0 ||
            payDiscountBill > 0;
          const paymentMatchStatus =
            payTargetOmset > 0 && payTotalSum > 0
              ? useLivePayments
                ? liveSummary!.paymentMatch
                : payTotalSum === payTargetOmset
              : null;

          // Gabungkan isu item terpotong / modifier bundling
          const mergedIssues = liveSummary ? liveSummary.actionIssues : ocrIssues;
          const showMergedIssues =
            mergedIssues.length > 0 &&
            (liveSummary
              ? true
              : hasQtyMismatch ||
                hasItemSalesMismatch ||
                mergedIssues.some((i) => i.kind === 'missing_modifier'));
          const hasMissingModifierNote =
            showMergedIssues && mergedIssues.some((i) => i.kind === 'missing_modifier');
          const hasOnlyModifierNote =
            showMergedIssues && mergedIssues.every((i) => i.kind === 'missing_modifier');
          const hasExplicitKuahOrBowlKeyword = liveSummary
            ? liveSummary.hasExplicitKuahOrBowlKeyword
            : /\b(?:kuah|ku4h|bowl)\b/i.test(ocrText || '');

          const hasAnyWarning =
            hasQtyMismatch ||
            hasItemSalesMismatch ||
            hasBagManualMismatch ||
            hasInternalStockDiff ||
            hasMissingModifierNote ||
            paymentMatchStatus === false ||
            hasDiagnosticWarning ||
            hasDraftState;

          const showUnifiedCard =
            hasLiveStock ||
            hasReceiptTotal ||
            itemSalesReceipt > 0 ||
            hasAnyPaymentBlock ||
            showMergedIssues ||
            hasDiagnosticWarning;

          return (
            <div className="space-y-2 pt-0.5">
              {(activeImpacts.length > 0 || hasReceiptTotal) && (
                <div className="rounded-xl bg-[#F4F6F9] dark:bg-slate-800/75 border border-slate-200/80 dark:border-slate-700/70 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setIsItemImpactsOpen((prev) => !prev)}
                    aria-expanded={isItemImpactsOpen}
                    className="w-full px-3 py-2.5 sm:py-2 flex flex-wrap sm:flex-nowrap items-center justify-between gap-x-2 gap-y-1.5 text-left text-xs cursor-pointer hover:bg-slate-100/70 dark:hover:bg-slate-800 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2 w-full sm:w-auto sm:min-w-0">
                      <span className="font-semibold text-slate-800 dark:text-slate-100 leading-snug">
                        Item yang Ditambahkan ke Penjualan ({activeImpacts.length} item)
                      </span>
                      {isItemImpactsOpen ? (
                        <ChevronUp className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0 sm:hidden" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0 sm:hidden" />
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
                      {effectiveReceiptQty !== null ? (
                        !hasQtyMismatch ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-bold font-mono-num whitespace-nowrap">
                            <Check className="w-3 h-3 shrink-0" />
                            <span>QTY Cocok ({effectivePortions})</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-red-100 dark:bg-red-950/60 text-red-800 dark:text-red-300 text-[10px] font-bold font-mono-num whitespace-nowrap">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            <span>
                              QTY Selisih {effectiveQtyDiff > 0 ? `+${effectiveQtyDiff}` : effectiveQtyDiff} ({effectivePortions} vs{' '}
                              {effectiveReceiptQty})
                            </span>
                          </span>
                        )
                      ) : (
                        <span className="text-[11px] font-mono-num text-slate-600 dark:text-slate-300 font-semibold whitespace-nowrap">
                          {effectivePortions} porsi
                        </span>
                      )}
                      {itemSalesReceipt > 0 &&
                        (!hasItemSalesMismatch ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-bold font-mono-num whitespace-nowrap">
                            <Check className="w-3 h-3 shrink-0" />
                            <span>Omset Cocok ({formatRupiah(itemSalesReceipt)})</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-red-100 dark:bg-red-950/60 text-red-800 dark:text-red-300 text-[10px] font-bold font-mono-num whitespace-nowrap">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            <span>
                              Omset Selisih {omsetSignedDiff > 0 ? '+' : omsetSignedDiff < 0 ? '-' : ''}
                              {formatRupiah(itemSubtotalDiff)}
                            </span>
                          </span>
                        ))}
                      {isItemImpactsOpen ? (
                        <ChevronUp className="hidden sm:inline-block w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />
                      ) : (
                        <ChevronDown className="hidden sm:inline-block w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />
                      )}
                    </div>
                  </button>

                  {isItemImpactsOpen && (
                    <div className="px-3 pb-2.5 divide-y divide-slate-200/70 dark:divide-slate-700/70">
                      {activeImpacts.map((item, idx) => (
                        <div
                          key={`${item.name}-${idx}`}
                          className="py-1.5 flex flex-wrap sm:flex-nowrap items-start sm:items-baseline justify-between gap-x-2 gap-y-0.5 text-[11px]"
                        >
                          <span className="font-medium text-slate-800 dark:text-slate-200 min-w-0 break-words leading-snug">
                            {normalizeMenuItemDisplayName(
                              item.name,
                              item.price ?? (item.lineTotal && item.qty > 0 ? item.lineTotal / item.qty : undefined),
                            )}{' '}
                            ×{item.qty}
                          </span>
                          <span className="font-mono-num font-semibold text-emerald-700 dark:text-emerald-400 shrink-0 text-right ml-auto">
                            → {item.impactsText}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {showUnifiedCard && (() => {
                const hasStockPackagingBlock = Boolean(
                  liveSummary &&
                    (liveSummary.totalCimolStock > 0 ||
                      liveSummary.paperBagAuto > 0 ||
                      liveSummary.effectivePaperBagUsed > 0 ||
                      liveSummary.paperBowlAuto > 0),
                );
                const hasStockPackagingMismatch = hasInternalStockDiff || hasBagManualMismatch;
                const hasMoneyOrStockError =
                  hasItemSalesMismatch ||
                  paymentMatchStatus === false ||
                  hasInternalStockDiff ||
                  hasQtyMismatch ||
                  hasBagManualMismatch;
                const hasQtyRow = effectiveReceiptQty !== null || effectivePortions > 0;
                const hasOmsetRow = itemSalesReceipt > 0 || effectiveCheckOmset > 0;
                const hasPaymentRow =
                  paymentParts.length > 0 ||
                  payDiscountBill > 0 ||
                  payCashOut > 0 ||
                  payCashIn > 0;
                const discountDiffFromItemSales =
                  itemSalesReceipt > 0 && payTargetOmset > 0
                    ? itemSalesReceipt - payTargetOmset
                    : 0;
                const joinLabels = (parts: string[]) =>
                  parts.length <= 1
                    ? (parts[0] ?? '')
                    : `${parts.slice(0, -1).join(', ')} & ${parts[parts.length - 1]}`;
                const headerParts = [
                  effectiveReceiptQty !== null ? 'Total QTY' : null,
                  itemSalesReceipt > 0 ? 'Total Omset' : null,
                  paymentParts.length > 0 ? 'Pembayaran' : null,
                  hasStockPackagingBlock ? 'Stok & Kemasan' : null,
                ].filter(Boolean) as string[];
                const mismatchParts = [
                  hasQtyMismatch ? 'Total QTY' : null,
                  hasItemSalesMismatch ? 'Total Omset' : null,
                  paymentMatchStatus === false ? 'Pembayaran' : null,
                  hasInternalStockDiff ? 'Stok' : null,
                  hasBagManualMismatch ? 'Paper Bag' : null,
                ].filter(Boolean) as string[];
                const isSoBackupOnly = Boolean(liveSummary?.isFromSoRoughEstimate);
                const showWarningStyle = hasAnyWarning || isSoBackupOnly;
                const headerLabel = isSoBackupOnly
                  ? 'Perlu Cek — Hanya Backup Stock Opname'
                  : hasAnyWarning
                    ? mismatchParts.length > 0
                      ? `Perlu Cek — ${joinLabels(mismatchParts)} Selisih`
                      : 'Perlu Cek'
                    : headerParts.length > 0
                      ? `SEMUA COCOK — ${joinLabels(headerParts)}`
                      : `Cocok — ${effectivePortions} porsi`;

                return (
                  <div
                    role={showWarningStyle ? 'alert' : 'status'}
                    aria-live="polite"
                    className={`rounded-2xl p-3.5 sm:p-4 text-xs space-y-2.5 border ${
                      showWarningStyle
                        ? hasMoneyOrStockError
                          ? 'bg-red-50/75 dark:bg-red-950/35 border-red-200 dark:border-red-800/60 text-slate-900 dark:text-slate-100'
                          : 'bg-amber-50/85 dark:bg-amber-950/35 border-amber-200 dark:border-amber-800/60 text-slate-900 dark:text-slate-100'
                        : 'bg-emerald-50/65 dark:bg-emerald-950/30 border-emerald-200/90 dark:border-emerald-800/60 text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    {/* 1. Header status bersih tanpa bertumpuk badge */}
                    <div className="flex items-center justify-between gap-2 pb-2 border-b border-black/8 dark:border-white/10">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-6 h-6 rounded-lg inline-flex items-center justify-center text-white shrink-0 ${
                            showWarningStyle
                              ? hasMoneyOrStockError
                                ? 'bg-red-600'
                                : 'bg-amber-500'
                              : 'bg-emerald-600'
                          }`}
                        >
                          {showWarningStyle ? (
                            <AlertTriangle className="w-3.5 h-3.5" />
                          ) : (
                            <Check className="w-3.5 h-3.5 stroke-[2.75]" />
                          )}
                        </span>
                        <span className="text-xs sm:text-[13px] font-extrabold tracking-tight text-slate-900 dark:text-slate-100 leading-snug">
                          {headerLabel}
                        </span>
                      </div>
                      {hasDraftState && (
                        <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono-num">
                          <span className="font-sans font-bold text-amber-800 dark:text-amber-300 uppercase">
                            Draft
                          </span>
                        </div>
                      )}
                    </div>

                    {/* 2. Checklist terstruktur (Total QTY, Total Omset, Pembayaran, Stok & Kemasan) */}
                    <div className="divide-y divide-black/6 dark:divide-white/10">
                      {hasQtyRow && (
                        <div className="py-2 first:pt-0 last:pb-0 space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`inline-flex items-center gap-1.5 font-bold ${
                                effectiveReceiptQty === null
                                  ? 'text-slate-700 dark:text-slate-200'
                                  : hasQtyMismatch
                                    ? 'text-red-700 dark:text-red-400'
                                    : 'text-emerald-800 dark:text-emerald-300'
                              }`}
                            >
                              {effectiveReceiptQty === null ? null : hasQtyMismatch ? (
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                              ) : (
                                <Check className="w-3.5 h-3.5 shrink-0 stroke-[2.5]" />
                              )}
                              <span>
                                {effectiveReceiptQty === null
                                  ? 'Total QTY'
                                  : hasQtyMismatch
                                    ? 'Total QTY Selisih'
                                    : 'Total QTY Cocok'}
                              </span>
                            </span>
                            <span
                              className={`font-mono-num font-extrabold ${
                                hasQtyMismatch
                                  ? 'text-red-700 dark:text-red-400'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {effectiveReceiptQty === null
                                ? `${effectivePortions} porsi`
                                : hasQtyMismatch
                                  ? `${effectivePortions} / ${effectiveReceiptQty} porsi`
                                  : `${effectiveReceiptQty} porsi`}
                            </span>
                          </div>
                          <p
                            className={`text-[11px] font-mono-num leading-snug ${
                              effectiveReceiptQty === null ? '' : 'pl-5'
                            } ${
                              hasQtyMismatch
                                ? 'text-red-700 dark:text-red-400 font-semibold'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            {effectiveReceiptQty === null
                              ? `Hitung manual ${effectivePortions} porsi · Qty struk belum terbaca`
                              : `Hitung manual ${effectivePortions} porsi ${
                                  hasQtyMismatch ? '≠' : '=='
                                } Struk ${effectiveReceiptQty} porsi${
                                  hasQtyMismatch
                                    ? ` (selisih ${effectiveQtyDiff > 0 ? `+${effectiveQtyDiff}` : effectiveQtyDiff} porsi)`
                                    : ''
                                }`}
                          </p>
                        </div>
                      )}

                      {hasOmsetRow && (
                        <div className="py-2 first:pt-0 last:pb-0 space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`inline-flex items-center gap-1.5 font-bold ${
                                itemSalesReceipt <= 0
                                  ? 'text-slate-700 dark:text-slate-200'
                                  : hasItemSalesMismatch
                                    ? 'text-red-700 dark:text-red-400'
                                    : 'text-emerald-800 dark:text-emerald-300'
                              }`}
                            >
                              {itemSalesReceipt <= 0 ? null : hasItemSalesMismatch ? (
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                              ) : (
                                <Check className="w-3.5 h-3.5 shrink-0 stroke-[2.5]" />
                              )}
                              <span>
                                {itemSalesReceipt <= 0
                                  ? 'Total Omset'
                                  : hasItemSalesMismatch
                                    ? 'Total Omset Selisih'
                                    : 'Total Omset Cocok'}
                              </span>
                            </span>
                            <span
                              className={`font-mono-num font-extrabold ${
                                hasItemSalesMismatch
                                  ? 'text-red-700 dark:text-red-400'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {formatRupiah(
                                itemSalesReceipt > 0 ? itemSalesReceipt : effectiveCheckOmset,
                              )}
                            </span>
                          </div>
                          <p
                            className={`text-[11px] font-mono-num leading-snug ${
                              itemSalesReceipt <= 0 ? '' : 'pl-5'
                            } ${
                              hasItemSalesMismatch
                                ? 'text-red-700 dark:text-red-400 font-semibold'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            {itemSalesReceipt <= 0
                              ? `Hitung manual ${formatRupiah(effectiveCheckOmset)} · ITEM SALES struk belum terbaca`
                              : `Hitung manual ${formatRupiah(effectiveCheckOmset)} ${
                                  hasItemSalesMismatch ? '≠' : '=='
                                } Struk (ITEM SALES) ${formatRupiah(itemSalesReceipt)}${
                                  hasItemSalesMismatch && itemSubtotalDiff > 0
                                    ? ` (selisih ${omsetSignedDiff > 0 ? '+' : '-'}${formatRupiah(itemSubtotalDiff)})`
                                    : ''
                                }${
                                  showDivergedCalcOmset
                                    ? ` · Input Penjualan ${formatRupiah(liveCalcOmset)}`
                                    : ''
                                }`}
                          </p>
                        </div>
                      )}

                      {hasPaymentRow && (
                        <div className="py-2 first:pt-0 last:pb-0 space-y-0.5">
                          {paymentParts.length > 0 && (
                            <>
                              <div className="flex items-center justify-between gap-2">
                                <span
                                  className={`inline-flex items-center gap-1.5 font-bold ${
                                    paymentMatchStatus === false
                                      ? 'text-red-700 dark:text-red-400'
                                      : paymentMatchStatus === true
                                        ? 'text-emerald-800 dark:text-emerald-300'
                                        : 'text-slate-700 dark:text-slate-200'
                                  }`}
                                >
                                  {paymentMatchStatus === false ? (
                                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                  ) : paymentMatchStatus === true ? (
                                    <Check className="w-3.5 h-3.5 shrink-0 stroke-[2.5]" />
                                  ) : null}
                                  <span>
                                    {paymentMatchStatus === false
                                      ? 'Pembayaran Selisih'
                                      : paymentMatchStatus === true
                                        ? 'Pembayaran Cocok'
                                        : 'Pembayaran'}
                                  </span>
                                </span>
                                <span className="font-mono-num font-extrabold text-slate-900 dark:text-slate-100">
                                  {formatRupiah(
                                    payTargetOmset > 0 ? payTargetOmset : payTotalSum,
                                  )}
                                </span>
                              </div>
                              <p
                                className={`text-[11px] font-mono-num pl-5 leading-snug ${
                                  paymentMatchStatus === false
                                    ? 'text-red-700 dark:text-red-400 font-semibold'
                                    : 'text-slate-600 dark:text-slate-400'
                                }`}
                              >
                                {paymentParts.join(' + ')}
                                {payTargetOmset > 0 && paymentMatchStatus === false
                                  ? ` ≠ ${formatRupiah(payTargetOmset)}`
                                  : ''}
                              </p>
                            </>
                          )}
                          {payDiscountBill > 0 && (
                            <p className="text-[11px] font-mono-num pl-5 text-slate-600 dark:text-slate-400 leading-snug">
                              Discount Bill:{' '}
                              {itemSalesReceipt > 0 &&
                              payTargetOmset > 0 &&
                              discountDiffFromItemSales === payDiscountBill
                                ? `${formatRupiah(itemSalesReceipt)} - ${formatRupiah(payTargetOmset)} = `
                                : ''}
                              <span className="font-semibold text-slate-800 dark:text-slate-200">
                                {formatRupiah(payDiscountBill)}
                              </span>
                            </p>
                          )}
                          {(payCashOut > 0 || payCashIn > 0) && (
                            <p className="text-[11px] font-mono-num pl-5 text-slate-600 dark:text-slate-400 leading-snug">
                              Settlement Cash: CASH {formatRupiah(payCash)}
                              {payCashOut > 0
                                ? ` - Cash Out ${formatRupiah(payCashOut)}${
                                    payCashOutNote?.trim() ? ` (${payCashOutNote.trim()})` : ''
                                  }`
                                : ''}
                              {payCashIn > 0 ? ` + Cash In ${formatRupiah(payCashIn)}` : ''} ={' '}
                              <span className="font-semibold text-slate-800 dark:text-slate-200">
                                {formatRupiah(paySettlementCash)}
                              </span>
                            </p>
                          )}
                        </div>
                      )}

                      {hasStockPackagingBlock && liveSummary && (() => {
                        const hasPaperBagLine =
                          liveSummary.paperBagAuto > 0 || liveSummary.effectivePaperBagUsed > 0;
                        const hasPaperBowlLine = liveSummary.paperBowlAuto > 0;
                        return (
                          <div className="py-2 first:pt-0 last:pb-0 space-y-0.5">
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`inline-flex items-center gap-1.5 font-bold ${
                                  hasStockPackagingMismatch
                                    ? 'text-red-700 dark:text-red-400'
                                    : isSoBackupOnly
                                      ? 'text-amber-800 dark:text-amber-300'
                                      : 'text-emerald-800 dark:text-emerald-300'
                                }`}
                              >
                                {hasStockPackagingMismatch || isSoBackupOnly ? (
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                ) : (
                                  <Check className="w-3.5 h-3.5 shrink-0 stroke-[2.5]" />
                                )}
                                <span>
                                  {hasStockPackagingMismatch
                                    ? 'Stok & Kemasan Selisih'
                                    : isSoBackupOnly
                                      ? 'Menunggu Struk (Backup SO)'
                                      : 'Stok & Kemasan Cocok'}
                                </span>
                              </span>
                              {liveSummary.totalCimolStock > 0 && (
                                <span className="font-mono-num font-extrabold text-slate-900 dark:text-slate-100">
                                  {liveSummary.totalCimolStock} stok / {liveSummary.totalCimolPortions}{' '}
                                  porsi
                                </span>
                              )}
                            </div>
                            {liveSummary.totalCimolStock > 0 && (
                              <p
                                className={`text-[11px] font-mono-num pl-5 leading-snug ${
                                  hasInternalStockDiff
                                    ? 'text-red-700 dark:text-red-400 font-semibold'
                                    : 'text-slate-600 dark:text-slate-400'
                                }`}
                              >
                                {liveSummary.regStock} reg + {liveSummary.mixStock} mix
                                {liveSummary.kuahStock > 0 ? ` + ${liveSummary.kuahStock} kuah` : ''}
                                {hasInternalStockDiff
                                  ? ` (selisih internal ${liveSummary.internalStockDiff > 0 ? '+' : ''}${liveSummary.internalStockDiff} stok)`
                                  : ''}
                              </p>
                            )}
                            {(hasPaperBagLine || hasPaperBowlLine) && (
                              <p
                                className={`text-[11px] font-mono-num pl-5 leading-snug ${
                                  hasBagManualMismatch
                                    ? 'text-red-700 dark:text-red-400 font-semibold'
                                    : 'text-slate-600 dark:text-slate-400'
                                }`}
                              >
                                {hasPaperBagLine && (
                                  <span>
                                    Paper Bag{' '}
                                    <span
                                      className={
                                        hasBagManualMismatch
                                          ? 'font-bold text-red-800 dark:text-red-300'
                                          : 'font-semibold text-slate-800 dark:text-slate-200'
                                      }
                                    >
                                      {liveSummary.effectivePaperBagUsed}
                                    </span>
                                    {liveSummary.isFromSoRoughEstimate &&
                                    liveSummary.paperBagAuto !== liveSummary.effectivePaperBagUsed
                                      ? ' (dari SO · menunggu rincian struk)'
                                      : liveSummary.paperBagAuto > 0
                                        ? ` (${liveSummary.regPortions} reg + ${liveSummary.mixPortions} mix${
                                            hasBagManualMismatch
                                              ? ` ≠ otomatis ${liveSummary.paperBagAuto}`
                                              : ''
                                          })`
                                        : ''}
                                  </span>
                                )}
                                {hasPaperBowlLine && (
                                  <span>
                                    {hasPaperBagLine ? ' · ' : ''}Paper Bowl{' '}
                                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                                      {liveSummary.paperBowlAuto}
                                    </span>
                                  </span>
                                )}
                              </p>
                            )}
                          </div>
                        );
                      })()}
                    </div>

                    {/* Selisih & Peringatan (backup SO, internal, Paper Bag manual, BLUR_WARNING, [CEK STRUK]) */}
                    {(isSoBackupOnly ||
                      hasInternalStockDiff ||
                      hasBagManualMismatch ||
                      hasDiagnosticWarning ||
                      showMergedIssues) && (
                      <div className="pt-2 border-t border-amber-200/80 dark:border-amber-800/60 space-y-1.5 text-xs font-sans text-amber-950 dark:text-amber-100">
                        {isSoBackupOnly && (
                          <p className="font-semibold text-amber-900 dark:text-amber-200 leading-snug">
                            Hanya Backup Stock Opname — menunggu struk penjualan untuk memastikan rincian Besar/Kecil, Mix, Kuah, dan pembayaran.
                          </p>
                        )}
                        {hasInternalStockDiff && liveSummary && (
                          <p className="font-semibold font-mono-num text-amber-900 dark:text-amber-200">
                            Selisih internal kategori vs total Pakai:{' '}
                            {liveSummary.internalStockDiff > 0 ? '+' : ''}
                            {liveSummary.internalStockDiff} stok
                          </p>
                        )}
                        {hasBagManualMismatch && liveSummary && (
                          <p className="font-semibold font-mono-num text-amber-900 dark:text-amber-200">
                            Paper Bag manual ({liveSummary.effectivePaperBagUsed}) ≠ otomatis (
                            {liveSummary.paperBagAuto} = {liveSummary.regPortions} reg +{' '}
                            {liveSummary.mixPortions} mix)
                          </p>
                        )}
                        {hasDiagnosticWarning && !isBusy && (
                          <div className="space-y-0.5">
                            <div className="flex flex-wrap items-center justify-between gap-1">
                              <span className="font-bold">BLUR_WARNING / Kualitas OCR:</span>
                              <span className="text-[11px] font-mono-num text-amber-800 dark:text-amber-300">
                                {[
                                  nonDraftDiag?.model,
                                  nonDraftDiag?.finishReason,
                                  formatAttemptsSummary(nonDraftDiag?.attempts),
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </span>
                            </div>
                            {blurWarnings.length > 0 && (
                              <ul className="list-disc pl-4 space-y-0.5 text-amber-900 dark:text-amber-200">
                                {blurWarnings.map((w, idx) => (
                                  <li key={`bw-${idx}`}>{w}</li>
                                ))}
                              </ul>
                            )}
                            {reviewItems.length > 0 && (
                              <ul className="list-disc pl-4 space-y-0.5 font-mono-num text-amber-900 dark:text-amber-200">
                                {reviewItems.map((item, idx) => (
                                  <li key={`ri-${idx}`}>{item}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                        {showMergedIssues && (
                          <div className="space-y-1">
                            <p className="font-bold">
                              {hasOnlyModifierNote
                                ? 'Catatan komposisi bundling (Menu 1/2 di MODIFIER belum terbaca):'
                                : 'Item terpotong / belum terbaca ([CEK STRUK]):'}
                            </p>
                            <ul className="space-y-1 text-amber-900 dark:text-amber-200">
                              {mergedIssues.map((issue) => (
                                <li
                                  key={issue.id}
                                  className="flex flex-wrap items-center justify-between gap-1.5"
                                >
                                  <span className="font-mono-num">
                                    <strong>{issue.rawName}</strong> — {issue.reason}
                                  </span>
                                  {hasExplicitKuahOrBowlKeyword &&
                                    onQuickAddKuah &&
                                    issue.suggestedKuahVariant &&
                                    issue.suggestedQty && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const variant = issue.suggestedKuahVariant!;
                                          const qty = issue.suggestedQty!;
                                          const unitPrice = issue.suggestedPrice ?? 15000;
                                          onQuickAddKuah(variant, qty, unitPrice);
                                          const kuahFullLabelMap: Record<KuahVariantKey, string> = {
                                            ayam: 'Cimol Ayam Kuah Keju',
                                            beef: 'Cimol Beef Kuah Keju',
                                            mozza: 'Cimol Mozzarella Kuah Keju',
                                            bojot: 'Cimol Bojot Kuah Keju',
                                          };
                                          const kuahShortMap: Record<KuahVariantKey, string> = {
                                            ayam: 'Ayam',
                                            beef: 'Beef',
                                            mozza: 'Mozza',
                                            bojot: 'Bojot',
                                          };
                                          setSyncedImpacts((prev) =>
                                            prev.length > 0
                                              ? [
                                                  ...prev,
                                                  {
                                                    name: kuahFullLabelMap[variant],
                                                    qty,
                                                    price: unitPrice,
                                                    lineTotal: qty * unitPrice,
                                                    impactsText: `+${qty} ${kuahShortMap[variant]}, +${qty} Kuah (Bowl)`,
                                                  },
                                                ]
                                              : prev,
                                          );
                                          setSyncedKuahVariants((prev) => ({
                                            ...prev,
                                            [variant]: (prev[variant] ?? 0) + qty,
                                          }));
                                          setSyncedSubItemsQty((prev) => prev + qty);
                                          setSyncedItemsOmset((prev) => prev + qty * unitPrice);
                                        }}
                                        className="px-2 py-0.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-bold cursor-pointer whitespace-nowrap"
                                      >
                                        +{issue.suggestedQty} Kuah{' '}
                                        {issue.suggestedKuahVariant.charAt(0).toUpperCase() +
                                          issue.suggestedKuahVariant.slice(1)}
                                      </button>
                                    )}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          );
        })()}
      </div>

      {/* Modal Cepat Potong Bagian Struk sebelum Scan Ulang */}
      {cropModalPhotoId && (() => {
        const cropPhoto = photos.find((p) => p.id === cropModalPhotoId);
        if (!cropPhoto || cropPhoto.isPdf || cropPhoto.mimeType === 'application/pdf') {
          return null;
        }
        const safeRect = normalizeCropRect(cropRect);
        const topPct = Math.round(safeRect.y * 100);
        const bottomPct = Math.round((safeRect.y + safeRect.height) * 100);
        const leftPct = Math.round(safeRect.x * 100);
        const rightPct = Math.round((safeRect.x + safeRect.width) * 100);

        const updateEdge = (edge: 'top' | 'bottom' | 'left' | 'right', valPct: number) => {
          const v = Math.max(0, Math.min(100, valPct)) / 100;
          setCropRect((prev) => {
            const cur = normalizeCropRect(prev);
            const curBottom = cur.y + cur.height;
            const curRight = cur.x + cur.width;
            if (edge === 'top') {
              const nextY = Math.min(curBottom - 0.1, v);
              return normalizeCropRect({
                ...cur,
                y: nextY,
                height: curBottom - nextY,
              });
            }
            if (edge === 'bottom') {
              const nextBottom = Math.max(cur.y + 0.1, v);
              return normalizeCropRect({
                ...cur,
                height: nextBottom - cur.y,
              });
            }
            if (edge === 'left') {
              const nextX = Math.min(curRight - 0.1, v);
              return normalizeCropRect({
                ...cur,
                x: nextX,
                width: curRight - nextX,
              });
            }
            const nextRight = Math.max(cur.x + 0.1, v);
            return normalizeCropRect({
              ...cur,
              width: nextRight - cur.x,
            });
          });
        };

        const handleCropPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
          const box = cropPreviewContainerRef.current?.getBoundingClientRect();
          if (!box || box.width <= 0 || box.height <= 0) return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          const relX = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
          const relY = Math.max(0, Math.min(1, (e.clientY - box.top) / box.height));
          cropDragStartRef.current = {startX: relX, startY: relY};
        };

        const handleCropPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
          const drag = cropDragStartRef.current;
          const box = cropPreviewContainerRef.current?.getBoundingClientRect();
          if (!drag || !box || box.width <= 0 || box.height <= 0) return;
          const curX = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
          const curY = Math.max(0, Math.min(1, (e.clientY - box.top) / box.height));
          const x = Math.min(drag.startX, curX);
          const y = Math.min(drag.startY, curY);
          const width = Math.abs(curX - drag.startX);
          const height = Math.abs(curY - drag.startY);
          if (width >= 0.06 && height >= 0.06) {
            setCropRect(normalizeCropRect({x, y, width, height}));
          }
        };

        const handleCropPointerUp = () => {
          cropDragStartRef.current = null;
        };

        const cropPixelW = cropImgNaturalSize ? cropImgNaturalSize.w * safeRect.width : 0;
        const cropPixelH = cropImgNaturalSize ? cropImgNaturalSize.h * safeRect.height : 0;
        const isCropSourceTablet =
          cropPhoto.sourceType === 'tablet-modal' || Boolean(cropPhoto.isTabletModal);
        const liveCropKind =
          cropPixelW > 0 && cropPixelH > 0
            ? classifyCropPreviewKind(cropPixelW, cropPixelH)
            : isCropSourceTablet
              ? 'tablet'
              : 'strip';
        const isLiveTabletCrop = liveCropKind === 'tablet';
        const cropPresets = [
          ...(cropPhoto.previewDetail?.deskMarginTrimmed
            ? [
                {
                  label: 'Pas ke Struk',
                  rect: cropPhoto.previewDetail.cropBoundsNorm,
                },
              ]
            : []),
          ...(cropImgNaturalSize && cropImgNaturalSize.w > cropImgNaturalSize.h * 1.05
            ? [
                {label: 'Penuh', rect: {x: 0, y: 0, width: 1, height: 1}},
                {label: 'Kiri', rect: {x: 0, y: 0.02, width: 0.54, height: 0.96}},
                {label: 'Kanan', rect: {x: 0.46, y: 0.02, width: 0.54, height: 0.96}},
                {label: '1/2 Atas', rect: {x: 0.02, y: 0, width: 0.96, height: 0.54}},
                {label: '1/2 Bawah', rect: {x: 0.02, y: 0.46, width: 0.96, height: 0.54}},
              ]
            : [
                {label: 'Penuh', rect: {x: 0, y: 0, width: 1, height: 1}},
                {label: '1/2 Atas', rect: {x: 0.02, y: 0, width: 0.96, height: 0.54}},
                {label: 'Tengah', rect: {x: 0.02, y: 0.22, width: 0.96, height: 0.56}},
                {label: '1/2 Bawah', rect: {x: 0.02, y: 0.46, width: 0.96, height: 0.54}},
              ]),
        ];
        const liveAspectLabel =
          cropPixelW > 0 && cropPixelH > 0
            ? `1:${(cropPixelH / cropPixelW).toFixed(2)}`
            : '-';

        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={isCropSourceTablet ? 'Potong Layar Tablet' : 'Potong Bagian Struk'}
            className="fixed inset-0 z-50 bg-slate-950/75 flex items-end sm:items-center justify-center p-0 sm:p-3"
            onClick={(e) => {
              if (e.target === e.currentTarget && !isApplyingCrop) {
                setCropModalPhotoId(null);
              }
            }}
          >
            <div
              style={cropMaxSheetHeight ? {maxHeight: cropMaxSheetHeight} : undefined}
              className="bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl w-full sm:max-w-md max-h-[92dvh] flex flex-col overflow-hidden animate-sheet-up sm:animate-pop-in"
            >
              <div className="sm:hidden w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-2.5 shrink-0" />

              {/* Sticky Header */}
              <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <Crop className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
                  <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                    {isCropSourceTablet ? 'Potong Layar Tablet' : 'Potong Bagian Struk'}
                  </h4>
                </div>
                <button
                  type="button"
                  onClick={() => setCropModalPhotoId(null)}
                  disabled={isApplyingCrop}
                  aria-label="Tutup editor potong foto"
                  className="w-10 h-10 sm:w-8 sm:h-8 rounded-xl sm:rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center cursor-pointer disabled:opacity-50 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Scrollable Middle Area */}
              <div className="p-4 overflow-y-auto overscroll-contain flex-1 space-y-3">
                <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug">
                  Seret kotak pada foto atau pilih cepat area yang ingin dibaca. Bingkai otomatis membedakan{' '}
                  <strong className="text-sky-700 dark:text-sky-300">Layar Tablet</strong> dan{' '}
                  <strong className="text-amber-700 dark:text-amber-300">Potongan Struk</strong>.
                </p>

                {/* Preset cepat */}
                <div className="flex flex-wrap gap-1.5">
                  {cropPresets.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => setCropRect(normalizeCropRect(preset.rect))}
                      className={`h-9 sm:h-7 px-3 sm:px-2.5 rounded-xl sm:rounded-lg text-[11px] font-semibold cursor-pointer transition-colors ${
                        preset.label === 'Pas ke Struk'
                          ? 'bg-amber-100 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 hover:bg-amber-200 dark:hover:bg-amber-900'
                          : 'bg-slate-100 dark:bg-slate-800 hover:bg-red-50 dark:hover:bg-red-950/50 hover:text-red-700 dark:hover:text-red-300 text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                {/* Area preview interaktif */}
                <div className="flex justify-center bg-slate-900 dark:bg-slate-950 rounded-xl p-2 overflow-hidden border border-slate-800">
                  <div
                    ref={cropPreviewContainerRef}
                    onPointerDown={handleCropPointerDown}
                    onPointerMove={handleCropPointerMove}
                    onPointerUp={handleCropPointerUp}
                    onPointerCancel={handleCropPointerUp}
                    className="relative inline-block select-none touch-none cursor-crosshair"
                  >
                    <img
                      src={cropPhoto.dataUrl}
                      alt={isLiveTabletCrop ? 'Preview potong layar tablet' : 'Preview potong struk'}
                      draggable={false}
                      onLoad={(e) => {
                        const img = e.currentTarget;
                        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                          setCropImgNaturalSize({
                            w: img.naturalWidth,
                            h: img.naturalHeight,
                          });
                        }
                      }}
                      className="max-h-[38dvh] w-auto block pointer-events-none"
                    />
                    {/* Overlay area di luar crop */}
                    <div
                      className="absolute inset-x-0 top-0 bg-slate-950/60 pointer-events-none"
                      style={{height: `${topPct}%`}}
                    />
                    <div
                      className="absolute inset-x-0 bottom-0 bg-slate-950/60 pointer-events-none"
                      style={{top: `${bottomPct}%`}}
                    />
                    <div
                      className="absolute left-0 bg-slate-950/60 pointer-events-none"
                      style={{
                        top: `${topPct}%`,
                        bottom: `${100 - bottomPct}%`,
                        width: `${leftPct}%`,
                      }}
                    />
                    <div
                      className="absolute right-0 bg-slate-950/60 pointer-events-none"
                      style={{
                        top: `${topPct}%`,
                        bottom: `${100 - bottomPct}%`,
                        left: `${rightPct}%`,
                      }}
                    />
                    {/* Bingkai area aktif */}
                    <div
                      className={`absolute border-2 shadow-sm pointer-events-none ${
                        isLiveTabletCrop ? 'border-sky-400' : 'border-amber-400'
                      }`}
                      style={{
                        left: `${leftPct}%`,
                        top: `${topPct}%`,
                        width: `${Math.max(4, rightPct - leftPct)}%`,
                        height: `${Math.max(4, bottomPct - topPct)}%`,
                      }}
                    >
                      <span
                        className={`absolute top-1 left-1 px-1.5 py-0.5 rounded text-[10px] font-bold inline-flex items-center gap-1 shadow-sm ${
                          isLiveTabletCrop
                            ? 'bg-sky-600/95 text-white'
                            : 'bg-amber-600/95 text-white'
                        }`}
                      >
                        {isLiveTabletCrop ? (
                          <Tablet className="w-2.5 h-2.5 shrink-0" />
                        ) : (
                          <Receipt className="w-2.5 h-2.5 shrink-0" />
                        )}
                        <span>{isLiveTabletCrop ? 'Layar Tablet' : 'Potongan Struk'}</span>
                      </span>
                    </div>
                  </div>
                </div>

                {/* Info metrik area crop aktif */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700 px-2.5 py-1.5 text-[10px] font-mono-num text-slate-700 dark:text-slate-300">
                  <span>
                    {cropPixelW > 0 && cropPixelH > 0
                      ? `${Math.round(cropPixelW)}×${Math.round(cropPixelH)} px`
                      : 'Menghitung ukuran...'}
                  </span>
                  <span>Rasio {liveAspectLabel}</span>
                  <span className={`font-sans font-bold ${isLiveTabletCrop ? 'text-sky-700 dark:text-sky-300' : 'text-amber-700 dark:text-amber-300'}`}>
                    {isLiveTabletCrop ? 'Mode Layar Tablet' : 'Mode Potongan Struk'}
                  </span>
                </div>

                {/* Penggeser batas halus untuk layar HP */}
                <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] text-slate-700 dark:text-slate-300">
                  <label className="space-y-0.5">
                    <span className="flex justify-between font-medium">
                      <span>Batas Atas</span>
                      <span className="font-mono-num">{topPct}%</span>
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={85}
                      value={topPct}
                      onChange={(e) => updateEdge('top', Number(e.target.value))}
                      className="w-full accent-red-600 h-7"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="flex justify-between font-medium">
                      <span>Batas Bawah</span>
                      <span className="font-mono-num">{bottomPct}%</span>
                    </span>
                    <input
                      type="range"
                      min={15}
                      max={100}
                      value={bottomPct}
                      onChange={(e) => updateEdge('bottom', Number(e.target.value))}
                      className="w-full accent-red-600 h-7"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="flex justify-between font-medium">
                      <span>Batas Kiri</span>
                      <span className="font-mono-num">{leftPct}%</span>
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={85}
                      value={leftPct}
                      onChange={(e) => updateEdge('left', Number(e.target.value))}
                      className="w-full accent-red-600 h-7"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="flex justify-between font-medium">
                      <span>Batas Kanan</span>
                      <span className="font-mono-num">{rightPct}%</span>
                    </span>
                    <input
                      type="range"
                      min={15}
                      max={100}
                      value={rightPct}
                      onChange={(e) => updateEdge('right', Number(e.target.value))}
                      className="w-full accent-red-600 h-7"
                    />
                  </label>
                </div>
              </div>

              {/* Sticky Footer */}
              <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/85 dark:bg-slate-900/95 flex flex-wrap items-center justify-end gap-2 shrink-0 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] sm:pb-3">
                <button
                  type="button"
                  onClick={() => setCropModalPhotoId(null)}
                  disabled={isApplyingCrop}
                  className="min-h-[44px] sm:min-h-[38px] px-3.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer transition-colors"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={() => void applyQuickCrop(false)}
                  disabled={isApplyingCrop}
                  className="min-h-[44px] sm:min-h-[38px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer disabled:opacity-50 transition-colors"
                >
                  Simpan Saja
                </button>
                <button
                  type="button"
                  onClick={() => void applyQuickCrop(true)}
                  disabled={isApplyingCrop}
                  className="flex-1 sm:flex-initial min-h-[44px] sm:min-h-[38px] px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
                >
                  {isApplyingCrop ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Memotong...</span>
                    </>
                  ) : (
                    <>
                      <Crop className="w-3.5 h-3.5" />
                      <span>Potong &amp; Scan Ulang</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Lightbox perbesar preview kanvas potongan / layar tablet */}
      {zoomedPreview && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={zoomedPreview.title}
          className="fixed inset-0 z-[60] bg-slate-950/85 flex items-center justify-center p-3"
          onClick={(e) => {
            if (e.target === e.currentTarget) setZoomedPreview(null);
          }}
        >
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl w-full max-w-4xl max-h-[92dvh] flex flex-col overflow-hidden">
            <div className={`px-4 py-3 border-b flex items-center justify-between gap-2 shrink-0 ${
              zoomedPreview.isTablet
                ? 'bg-sky-50 dark:bg-sky-950/50 border-sky-200 dark:border-sky-800'
                : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800'
            }`}>
              <div className="min-w-0">
                <p className={`text-sm font-bold inline-flex items-center gap-1.5 truncate ${
                  zoomedPreview.isTablet
                    ? 'text-sky-900 dark:text-sky-100'
                    : 'text-amber-900 dark:text-amber-100'
                }`}>
                  {zoomedPreview.isTablet ? (
                    <Tablet className="w-4 h-4 shrink-0" />
                  ) : (
                    <Receipt className="w-4 h-4 shrink-0" />
                  )}
                  <span className="truncate">{zoomedPreview.title}</span>
                </p>
                <p className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                  {zoomedPreview.subtitle}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    setZoomFitMode((prev) => (prev === 'fit' ? 'actual' : 'fit'))
                  }
                  className="h-8 px-2.5 rounded-lg bg-white/90 dark:bg-slate-800 hover:bg-white dark:hover:bg-slate-700 border border-slate-200/80 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer whitespace-nowrap"
                >
                  {zoomFitMode === 'fit' ? 'Ukuran Asli' : 'Pas Lebar'}
                </button>
                <button
                  type="button"
                  onClick={() => setZoomedPreview(null)}
                  aria-label="Tutup perbesaran preview"
                  className="w-8 h-8 rounded-lg bg-white/80 dark:bg-slate-800 hover:bg-white dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-2.5 sm:p-4 overflow-auto bg-slate-100 dark:bg-slate-950 flex-1 flex items-start justify-center">
              <img
                src={zoomedPreview.url}
                alt={zoomedPreview.title}
                className={
                  zoomFitMode === 'actual'
                    ? 'max-w-none w-auto h-auto rounded border border-slate-300 dark:border-slate-700 bg-white'
                    : zoomedPreview.isTablet
                      ? 'w-full h-auto max-w-full rounded border border-slate-300 dark:border-slate-700 bg-white'
                      : 'w-full max-w-xl h-auto rounded border border-slate-300 dark:border-slate-700 bg-white'
                }
              />
            </div>
            {zoomedPreview.detail && (
              <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-700 dark:text-slate-300 font-mono-num">
                <span>Akurasi ~{zoomedPreview.detail.averageConfidence}%</span>
                <span>Rasio 1:{zoomedPreview.detail.boxAspectRatio.toFixed(2)}</span>
                <span>
                  {zoomedPreview.isTablet ? 'Layar' : 'Kertas'} {zoomedPreview.detail.paperRatioPct}%
                </span>
                <span>{zoomedPreview.detail.lineCount} baris</span>
                {zoomedPreview.detail.detectedCategories.length > 0 && (
                  <span className="font-sans font-semibold text-slate-900 dark:text-slate-100">
                    {zoomedPreview.detail.detectedCategories.join(' · ')}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
