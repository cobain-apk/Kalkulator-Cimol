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
  Eye,
  FileText,
  ImagePlus,
  Info,
  Loader2,
  MapPin,
  RefreshCw,
  RotateCw,
  ScanLine,
  Trash2,
  X,
} from 'lucide-react';
import {
  EMPTY_SALES_BREAKDOWN,
  EMPTY_STOCK,
  detectTruncatedOrMissingOcrItems,
  formatRupiah,
  hasAnyDetectedPayment,
  parseSalesReceiptWithRules,
  sanitizeParsedReceiptResult,
  sumKuahVariants,
  type OcrIssueItem,
} from '../constants/categories';
import {
  formatOutletDisplayLabel,
  formatShiftDateIndonesia,
  parseReceiptFromText,
} from '../utils/receiptParser';

function parseSanitizedReceipt(text: string) {
  return parseSalesReceiptWithRules(text, parseReceiptFromText);
}
import {
  assessSalesOcrTextQuality,
  extractOfflinePdfTextFromDataUrl,
  guardSuspiciousSalesNumbers,
  isPdfInput,
  isSalesOcrAlreadyPrepared,
  neatSalesOcrText,
  normalizeSalesOcrFileName,
  prepareSalesOcrImage,
  processSalesOcrSequentially,
  rotateSalesOcrImage90,
} from '../utils/salesOcrCanvas';
import {runHighResOfflineReceiptOcr} from '../utils/offlineReceiptOcr';
import {resetPhotoScanItemsForModeSwitch} from '../ocr/ocrContract';
import {routeOcr} from '../ocr/ocrRouter';
import type {HybridOcrSource} from '../ocr/ocrContract';
import {getApiKeysPayload} from '../utils/apiKeys';
import {
  executeProxyFetch,
  extractTextFromGeminiProxyResponse,
  formatOcrServerError,
  getMissingGeminiProxyErrorMessage,
  isOnlineGeminiEndpointAvailable,
  resolveApiUrl,
} from '../utils/apiConfig';
import type {
  DetectedPayments,
  KuahVariantKey,
  KuahVariantsCount,
  MixSalesCount,
  OcrResult,
  ParsedItemImpact,
  ParsedStockOpnameData,
  PhotoScanItem,
  ReceiptHeaderMeta,
  ReceiptSubItem,
  SalesByCategory,
} from '../types/cimol';

const SAVED_OUTLET_STORAGE_KEY = 'hitung_cimol_so_saved_outlet_v1';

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
const FILE_PREP_TIMEOUT_MS = 35_000;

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
  ): {foundItemsCount: number; hasPayments: boolean; syncSuccess: boolean} => {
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
      return {foundItemsCount: 0, hasPayments: false, syncSuccess: false};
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

    return {foundItemsCount, hasPayments, syncSuccess};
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

    const offlinePromise = routeOcr(file, 'offline');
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

  const runPdfOcrOnline = async (
    pdfDataUrl: string,
    timeoutMs: number,
  ): Promise<{rawText: string; engine: 'online' | 'offline'}> => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      throw new Error('Koneksi internet diperlukan untuk OCR online (baca PDF Z-Report).');
    }
    if (!isOnlineGeminiEndpointAvailable()) {
      throw new Error(getMissingGeminiProxyErrorMessage());
    }
    const requestPromise = (async () => {
      const targetUrl = resolveApiUrl('/api/ocr-sales');
      let response: Response;
      try {
        response = await executeProxyFetch(targetUrl, '/api/ocr-sales', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            imageBase64: pdfDataUrl,
            mimeType: 'application/pdf',
            apiKeys: getApiKeysPayload(),
          }),
        });
      } catch (fetchErr) {
        throw new Error(
          formatOcrServerError(fetchErr, 'Gagal menghubungi server OCR PDF.', targetUrl),
        );
      }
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
      if (!response.ok || parsed.ok === false) {
        const rawSnippet = responseText
          ? responseText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180)
          : '';
        const errObj = jsonPayload as Record<string, unknown> | null;
        const serverError =
          parsed.error ||
          (typeof errObj?.error === 'string' && errObj.error.trim()) ||
          (typeof errObj?.message === 'string' && errObj.message.trim()) ||
          rawSnippet ||
          response.status ||
          `HTTP Error ${response.status}`;
        throw new Error(
          formatOcrServerError(
            serverError,
            `HTTP Error ${response.status} saat membaca PDF di server.`,
            targetUrl,
          ),
        );
      }
      const rawText = (parsed.rawText ?? '').trim();
      if (!rawText) {
        const modelLabel = parsed.model ? ` (Model: ${parsed.model})` : '';
        throw new Error(
          formatOcrServerError(
            `Hasil pembacaan PDF kosong dari server proxy Gemini${modelLabel} [HTTP ${response.status}].`,
            'Hasil pembacaan PDF kosong dari server.',
            targetUrl,
          ),
        );
      }
      return {rawText, engine: 'online' as const};
    })();

    return runWithTimeout(
      requestPromise,
      timeoutMs,
      'Waktu baca PDF habis (melebihi 65 detik). Coba tekan "Ulangi".',
    );
  };

  /**
   * Memproses setiap foto terpilih sesuai mode aktif:
   * - Mode Online: wajib lewat jalur Online (tidak diam-diam pindah ke Offline); bila gagal/lambat, tampilkan status jelas agar pengguna bisa coba ulang atau foto ulang bagian struk.
   * - Mode Offline: Tesseract offline langsung tanpa antrean ganda.
   * - Hasil teks langsung diisikan dan disinkronkan segera setelah tiap foto selesai.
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

    const analyzingPhotos = photosRef.current.map((item) =>
      targetIds.has(item.id)
        ? {...item, status: 'analyzing' as const, result: undefined, error: undefined}
        : item,
    );
    photosRef.current = analyzingPhotos;
    setPhotos(analyzingPhotos);

    const completedMap = new Map<
      string,
      {
        result: OcrResult;
        source: 'online' | 'offline';
        detectedStripCount?: number;
        stripPreviews?: string[];
      }
    >();
    const errorMap = new Map<string, string>();

    const formatOnlineFailureMessage = (err: unknown): string => {
      const targetUrl = resolveApiUrl('/api/ocr-sales');
      const formatted = formatOcrServerError(
        err,
        'Gagal membaca foto lewat jalur Online.',
        targetUrl,
      );
      if (/(?:ulangi|foto ulang|tetap aman|coba ocr lokal)/i.test(formatted)) {
        return formatted;
      }
      return `${formatted} Tekan "Ulangi" atau gunakan tombol "Coba OCR Lokal (Tesseract)". Data di layar tetap aman.`;
    };

    const processSingleItem = async (item: PhotoScanItem) => {
      if (scanEpochRef.current !== batchEpoch || !isMountedRef.current) {
        return;
      }
      try {
        const isPdf = Boolean(
          item.isPdf || isPdfInput(item.dataUrl, item.mimeType, item.fileName),
        );
        let ocrRes: {
          rawText: string;
          engine: 'online' | 'offline';
          detectedStripCount?: number;
          stripPreviews?: string[];
        };

        if (isPdf) {
          if (!useOfflineEngine) {
            if (typeof navigator !== 'undefined' && !navigator.onLine) {
              throw new Error(
                'Koneksi internet diperlukan untuk OCR PDF online. Hubungkan internet lalu tekan "Ulangi", atau klik tombol "Coba OCR Lokal (Tesseract)". Data di layar tetap aman.',
              );
            }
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
          // Jalur wajib tunggal: pastikan foto melewati pra-proses kanvas ringan
          // (jika sudah diproses di handleFiles/rotate, pakai cache tanpa menggambar ulang).
          const prepared = await prepareSalesOcrImage(ocrDataUrl, {
            fileName: item.fileName || 'receipt.jpg',
            mimeType: ocrMime,
            force: !isSalesOcrAlreadyPrepared(ocrDataUrl),
          });
          const file = prepared.file;
          if (!file || file.size === 0) {
            throw new Error(
              'Hasil pemrosesan foto kosong. Silakan foto ulang bagian struk.',
            );
          }

          const isBrowserOnline =
            typeof navigator === 'undefined' || navigator.onLine;

          if (!useOfflineEngine) {
            if (!isBrowserOnline) {
              throw new Error(
                'Koneksi internet diperlukan untuk OCR online. Hubungkan internet lalu tekan "Ulangi", atau klik tombol "Coba OCR Lokal (Tesseract)". Data di layar tetap aman.',
              );
            }
            if (!isOnlineGeminiEndpointAvailable()) {
              throw new Error(getMissingGeminiProxyErrorMessage());
            }
            try {
              ocrRes = await runWithTimeout(
                routeOcr(file, 'online'),
                OCR_PHOTO_TIMEOUT_MS,
                'Proses baca online terlalu lambat (melebihi 65 detik).',
              );
            } catch (onlineErr) {
              throw new Error(formatOnlineFailureMessage(onlineErr));
            }
          } else {
            // Prioritaskan file resolusi asli (sebelum di-resize ke 1000px) agar 3 lembar struk tetap tajam
            const highResFile = originalFilesRef.current.get(item.id) ?? file;
            try {
              ocrRes = await runWithTimeout(
                runHighResOfflineReceiptOcr(highResFile),
                OCR_PHOTO_TIMEOUT_MS,
                'Waktu pemindaian offline habis (melebihi 65 detik).',
              );
            } catch {
              ocrRes = await runGuardedOfflineOcr(file, OCR_PHOTO_TIMEOUT_MS);
            }
          }
        }

        // Bersihkan simbol sampah/noise, gabungkan nama menu terpotong, dan standarkan ejaan kategori/item
        const finalRawText = neatSalesOcrText(ocrRes.rawText);

        if (!finalRawText || !finalRawText.trim()) {
          throw new Error(
            !useOfflineEngine
              ? 'Teks struk tidak terbaca oleh mode Online. Tekan "Ulangi" atau foto ulang bagian struk dengan pencahayaan lebih jelas.'
              : 'Scan offline gagal — teks struk tidak terbaca. Data sebelumnya dipertahankan. Foto ulang lebih lurus & terang, atau tekan Reset.',
          );
        }

        // Validasi kualitas & keterbacaan hasil scan agar noise/sampah tidak menimpa data valid
        // dan tidak memunculkan badge "Terdeteksi dari Struk" pada data gagal.
        const quality = assessSalesOcrTextQuality(finalRawText);
        if (!quality.isReadable) {
          const hasPrevValid = Boolean(
            syncedHeaderMeta || syncedImpacts.length > 0 || syncedDetectedPayments,
          );
          const reasonDetail =
            quality.reason || 'Hasil teks terlalu sedikit atau tidak memuat struktur struk.';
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

        const doneEntry = {
          source: ocrRes.engine,
          detectedStripCount: ocrRes.detectedStripCount,
          stripPreviews: ocrRes.stripPreviews,
          result: {
            rawText: finalRawText,
            receiptDate: null,
            detectedBreakdown: {...EMPTY_SALES_BREAKDOWN},
            detected: {...EMPTY_STOCK},
            notes: '',
          },
        };
        completedMap.set(item.id, doneEntry);

        const applyDone = (list: PhotoScanItem[]) =>
          list.map((p) =>
            p.id === item.id
              ? {
                  ...p,
                  status: 'done' as const,
                  batchId: undefined,
                  ocrSource: doneEntry.source,
                  detectedStripCount: doneEntry.detectedStripCount,
                  stripPreviews: doneEntry.stripPreviews,
                  result: doneEntry.result,
                  error: undefined,
                }
              : p,
          );
        const stepPhotos = applyDone(photosRef.current);
        photosRef.current = stepPhotos;
        setPhotos(applyDone);
        setLastOcrSource(doneEntry.source);

        // Segera sinkronkan hasil teks begitu 1 foto selesai (accordion teks tetap tertutup/collapsed)
        const stepCombinedText = buildCombinedOcrText(stepPhotos);
        if (stepCombinedText) {
          onOcrTextChange(stepCombinedText);
          syncReceiptText(stepCombinedText);
        }
      } catch (err) {
        if (scanEpochRef.current !== batchEpoch || !isMountedRef.current) {
          return;
        }
        const msg =
          err instanceof Error && err.message.trim()
            ? err.message
            : typeof err === 'string' && err.trim()
              ? err.trim()
              : 'Gagal membaca foto. Coba tekan "Ulangi".';
        errorMap.set(item.id, msg);

        const applyError = (list: PhotoScanItem[]) =>
          list.map((p) =>
            p.id === item.id
              ? {
                  ...p,
                  status: 'error' as const,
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
      const canRunParallelOnline =
        !useOfflineEngine &&
        (typeof navigator === 'undefined' || navigator.onLine) &&
        targetItems.length > 1;
      const concurrency = canRunParallelOnline ? Math.min(2, targetItems.length) : 1;

      if (concurrency <= 1) {
        for (const item of targetItems) {
          if (scanEpochRef.current !== batchEpoch || !isMountedRef.current) {
            return;
          }
          await processSingleItem(item);
        }
      } else {
        let cursor = 0;
        const workers = Array.from({length: concurrency}, async () => {
          while (cursor < targetItems.length) {
            if (scanEpochRef.current !== batchEpoch || !isMountedRef.current) {
              return;
            }
            const nextIndex = cursor++;
            const item = targetItems[nextIndex];
            if (item) {
              await processSingleItem(item);
            }
          }
        });
        await Promise.all(workers);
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
            batchId: undefined,
            ocrSource: doneEntry.source,
            detectedStripCount: doneEntry.detectedStripCount,
            stripPreviews: doneEntry.stripPreviews,
            result: doneEntry.result,
            error: undefined,
          };
        }
        const errMsg = errorMap.get(item.id);
        if (errMsg) {
          return {
            ...item,
            status: 'error' as const,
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
        if (completedMap.size === 0) {
          setLastScanFailed(true);
        }
      }

      if (completedMap.size > 0) {
        // Gabungkan teks seluruh foto lalu kirim ke pintu tunggal syncReceiptText(combinedText)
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
          const {foundItemsCount, syncSuccess} = syncReceiptText(combinedText);
          const parsedCheck = parseSanitizedReceipt(combinedText);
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
                ? `✓ ${targetItems.length} foto selesai dipindai (${usedOffline ? 'OCR Offline' : 'AI Online'}${stripLabel}) & disinkronkan`
                : `✓ Foto selesai dipindai (${usedOffline ? 'OCR Offline' : 'AI Online'}${stripLabel}) & disinkronkan`,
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
            : 'Gagal memproses hasil baca foto. Coba tekan "Ulangi".';
        setErrorMsg(msg);
      }
    } finally {
      for (const id of targetIds) {
        activeScanItemIdsRef.current.delete(id);
      }
      isScanningRef.current = false;
      if (isMountedRef.current) {
        setIsScanningOcr(false);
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
              status: 'ready' as const,
              detectedStripCount: undefined,
              stripPreviews: undefined,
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
    try {
      await navigator.clipboard.writeText(ocrText);
      setCopiedText(true);
      if (copiedTextTimerRef.current) {
        clearTimeout(copiedTextTimerRef.current);
      }
      copiedTextTimerRef.current = setTimeout(() => {
        setCopiedText(false);
        copiedTextTimerRef.current = null;
      }, 2000);
    } catch {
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
    try {
      const stored = localStorage.getItem(SAVED_OUTLET_STORAGE_KEY);
      if (stored?.trim()) {
        return formatOutletDisplayLabel(stored.trim());
      }
      return '';
    } catch {
      return '';
    }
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
    <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-3.5 sm:p-4 space-y-3">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <h3 className="text-sm sm:text-base font-bold text-slate-900">
          Foto / PDF Penjualan ke Teks
        </h3>
        <div className="flex items-center justify-between sm:justify-end gap-2">
          {(photos.length > 0 || ocrText.trim()) && (
            <button
              type="button"
              onClick={handleClearPhotos}
              disabled={isBusy}
              className="h-8 px-2.5 rounded-lg bg-slate-100 hover:bg-red-50 text-xs font-semibold text-slate-600 hover:text-red-700 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 active:scale-95 transition-transform duration-100"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Hapus File</span>
            </button>
          )}
        </div>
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
          className="h-11 px-3 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap disabled:opacity-60 disabled:cursor-not-allowed"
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
          className="h-11 px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap disabled:opacity-60 disabled:cursor-not-allowed"
        >
          <ImagePlus className="w-4 h-4 shrink-0" />
          <span>Pilih Galeri</span>
        </button>
      </div>


      {/* Uploaded thumbnails (if any) */}
      {photos.length > 0 && (
        <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
          {photos.map((photo, index) => {
            const isPdf = Boolean(photo.isPdf || photo.mimeType === 'application/pdf');
            return (
              <div
                key={photo.id}
                className={`rounded-xl overflow-hidden flex flex-col border ${
                  photo.status === 'error'
                    ? 'bg-red-50/50 border-red-300'
                    : 'bg-slate-50 border-slate-200/80'
                }`}
              >
                <div className="relative aspect-[4/3] bg-slate-100">
                  {isPdf ? (
                    <div className="w-full h-full flex flex-col items-center justify-center p-2 bg-red-50/70 text-red-700 text-center gap-1">
                      <FileText className="w-6 h-6 shrink-0" />
                      <span className="text-[10px] font-semibold text-slate-800 line-clamp-2 break-all px-1 leading-tight">
                        {photo.fileName || photo.label || `Z-Report_${index + 1}.pdf`}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-red-600 text-white text-[9px] font-bold tracking-wide">
                        PDF
                      </span>
                    </div>
                  ) : (
                    <img
                      src={photo.dataUrl}
                      alt={`Foto ${index + 1}`}
                      className="w-full h-full object-cover"
                    />
                  )}
                  {!isPdf && (
                    <button
                      type="button"
                      onClick={() => void handleRotatePhoto(photo.id)}
                      disabled={isBusy}
                      title={`Putar Foto ${index + 1} 90°`}
                      aria-label={`Putar Foto ${index + 1} 90°`}
                      className="absolute top-1 left-1 w-6 h-6 rounded-md bg-slate-900/75 hover:bg-red-600 text-white flex items-center justify-center cursor-pointer disabled:opacity-50"
                    >
                      <RotateCw className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleRemovePhoto(photo.id)}
                    disabled={isBusy}
                    aria-label={`Hapus ${isPdf ? 'PDF' : 'Foto'} ${index + 1}`}
                    className="absolute top-1 right-1 w-6 h-6 rounded-md bg-slate-900/75 hover:bg-red-600 text-white flex items-center justify-center cursor-pointer disabled:opacity-50"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                  {photo.status === 'analyzing' && (
                    <div className="absolute inset-0 bg-slate-950/50 flex items-center justify-center">
                      <Loader2 className="w-4 h-4 text-white animate-spin" />
                    </div>
                  )}
                </div>
                <div className="px-2 py-1 flex items-center justify-between text-[10px]">
                  <span className="font-semibold text-slate-700 font-mono-num">
                    {isPdf ? `PDF ${index + 1}` : `Foto ${index + 1}`}
                  </span>
                  {photo.status === 'ready' && (
                    <span className="text-amber-700 font-semibold">Siap Scan</span>
                  )}
                  {photo.status === 'analyzing' && <span className="text-slate-500">Membaca...</span>}
                  {photo.status === 'done' && (
                    <span
                      className={`px-1 py-0.5 rounded font-semibold ${
                        photo.ocrSource === 'offline'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      {photo.ocrSource === 'offline' ? '📴 Offline' : '⚡ Online'}
                    </span>
                  )}
                  {photo.status === 'error' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void runOcrBatch([photo])}
                      className="text-red-700 font-bold underline cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Gagal · Ulangi
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Scan Semua Foto button + alignment reminder text */}
      {photos.length > 0 && (
        <div>
          <button
            type="button"
            onClick={handleScanAllPhotos}
            disabled={isBusy || (pendingCount === 0 && errorCount === 0)}
            className="w-full py-2.5 px-4 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed transition-colors whitespace-nowrap"
          >
            {isBusy ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>Membaca foto...</span>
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
          <p className="mt-1.5 text-[11px] text-slate-500 flex items-center justify-center gap-1 text-center leading-tight">
            <Info className="w-3 h-3 shrink-0 text-slate-400" />
            <span>Pastikan foto struk lurus dan terang sebelum dipindai.</span>
          </p>
        </div>
      )}

      {/* Error / Status Alert tepat di area foto + tombol manual terpisah untuk OCR lokal */}
      {(errorMsg || errorCount > 0) && !isBusy && (
        <div
          role="alert"
          className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-800 space-y-2 text-xs leading-snug"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-600" />
            <span className="flex-1 break-words">
              {errorMsg ||
                photos.find((p) => p.status === 'error')?.error ||
                'Sebagian foto gagal dibaca. Tekan "Ulangi" atau foto ulang bagian struk agar lebih jelas.'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 pl-6">
            {photos.some((p) => !isPhotoScannedValid(p)) && (
              <button
                type="button"
                onClick={() =>
                  void runOcrBatch(
                    photosRef.current.filter((p) => !isPhotoScannedValid(p)),
                    ocrMode === 'offline' ? {forceLocalOnce: true} : undefined,
                  )
                }
                className="h-7 px-2.5 rounded-lg bg-white hover:bg-red-100 border border-red-300 text-[11px] font-semibold text-red-900 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5 text-red-700" />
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
                className="h-7 px-2.5 rounded-lg bg-white hover:bg-amber-50 border border-amber-300 text-[11px] font-semibold text-amber-900 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <ScanLine className="w-3.5 h-3.5 text-amber-700" />
                <span>Coba OCR Lokal (Tesseract)</span>
              </button>
            )}
            {(photos.length > 0 || ocrText.trim()) && (
              <button
                type="button"
                onClick={handleClearPhotos}
                className="h-7 px-2.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-300 text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5 text-slate-500" />
                <span>Reset</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Preview Potongan Kertas Struk (jika mode offline mendeteksi potongan kertas) */}
      {(() => {
        const photosWithStrips = photos.filter(
          (p) => p.status === 'done' && p.stripPreviews && p.stripPreviews.length > 0,
        );
        if (photosWithStrips.length === 0) return null;
        const totalDetectedStrips = photosWithStrips.reduce(
          (sum, p) => sum + (p.detectedStripCount ?? p.stripPreviews?.length ?? 0),
          0,
        );
        return (
          <div className="rounded-xl bg-amber-50/60 border border-amber-200/80 overflow-hidden">
            <div className="px-3 py-2 flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-amber-900">
                Terdeteksi {totalDetectedStrips} potongan kertas struk
              </span>
              <button
                type="button"
                onClick={() => setShowStripPreview((prev) => !prev)}
                aria-expanded={showStripPreview}
                className="h-7 px-2.5 rounded-lg bg-white hover:bg-amber-100 border border-amber-200 text-[11px] font-semibold text-amber-900 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Eye className="w-3 h-3" />
                <span>{showStripPreview ? 'Tutup Preview' : 'Preview Potongan'}</span>
              </button>
            </div>
            {showStripPreview && (
              <div className="px-3 pb-3 space-y-2">
                {photosWithStrips.map((p, photoIdx) => (
                  <div key={p.id} className="space-y-1">
                    {photosWithStrips.length > 1 && (
                      <p className="text-[10px] font-semibold text-slate-600">
                        Foto {photoIdx + 1} ({p.stripPreviews?.length ?? 0} potongan):
                      </p>
                    )}
                    <div className="grid grid-cols-3 gap-2">
                      {(p.stripPreviews ?? []).map((previewUrl, stripIdx) => (
                        <div
                          key={`${p.id}-strip-${stripIdx}`}
                          className="rounded-lg bg-white border border-slate-200 overflow-hidden flex flex-col"
                        >
                          <img
                            src={previewUrl}
                            alt={`Potongan struk ${stripIdx + 1}`}
                            className="w-full h-24 object-contain bg-slate-100"
                          />
                          <span className="px-1.5 py-0.5 text-[10px] font-semibold text-center text-slate-700 border-t border-slate-100">
                            Potongan {stripIdx + 1}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {/* Clear divider separating upload from OCR text & Sinkronisasi */}
      <div className="pt-3 border-t border-slate-100 space-y-2.5">
        {/* Info Header Struk: Outlet/Daerah & Tanggal/Waktu Shift */}
        {showHeaderSummaryCard && (
          <div className="rounded-xl bg-slate-50/90 border border-slate-200/80 px-3 py-2.5 space-y-1.5">
            <div className="flex items-start gap-2 text-xs">
              <MapPin className="w-3.5 h-3.5 text-red-600 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 leading-snug flex flex-wrap items-center gap-x-1.5 gap-y-1">
                <span className="text-slate-500 font-medium">Outlet / Daerah:</span>
                <span className={displayOutletLabel ? 'font-bold text-slate-900' : 'text-slate-400 italic'}>
                  {displayOutletLabel || 'Outlet belum diisi'}
                </span>
                {isShowingRetainedData ? (
                  <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-semibold whitespace-nowrap">
                    Data Sesi Sebelumnya
                  </span>
                ) : outletSourceKind === 'receipt' && hasValidSyncedReceipt ? (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-semibold whitespace-nowrap">
                    Terdeteksi dari Struk
                  </span>
                ) : outletSourceKind === 'manual' ? (
                  <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold whitespace-nowrap">
                    Outlet Tersimpan (Manual)
                  </span>
                ) : null}
              </div>
            </div>
            {displayShiftDateTime && (
              <div className="flex items-start gap-2 text-xs">
                <Calendar className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1 leading-snug">
                  <span className="text-slate-500 font-medium">Tanggal &amp; Waktu Shift: </span>
                  <span className="font-bold text-slate-900 font-mono-num">
                    {displayShiftDateTime}
                  </span>
                  {(activeHeaderMeta?.operator || activeHeaderMeta?.reportNo) && (
                    <span className="text-[11px] font-medium text-slate-500 ml-1.5">
                      (
                      {[
                        activeHeaderMeta.operator ? `OP: ${activeHeaderMeta.operator}` : null,
                        activeHeaderMeta.reportNo ? `No: ${activeHeaderMeta.reportNo}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                      )
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Accordion: Hasil Teks dari Foto */}
        <div className="rounded-xl bg-slate-50 overflow-hidden">
          <div className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setIsOcrTextOpen((prev) => !prev)}
              aria-expanded={isOcrTextOpen}
              className="flex items-center gap-1.5 text-left min-w-0 flex-1 cursor-pointer py-0.5"
            >
              <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span className="text-xs font-semibold text-slate-800 truncate">
                Hasil Teks dari Foto (Bisa Diedit)
              </span>
              {ocrText.trim() && (
                <span className="text-[10px] font-mono-num text-slate-500 shrink-0">
                  ({ocrText.split('\n').length} baris)
                </span>
              )}
              {isOcrTextOpen ? (
                <ChevronUp className="w-4 h-4 text-slate-500 shrink-0 ml-auto" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-500 shrink-0 ml-auto" />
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
                          ? 'bg-amber-50 border-amber-200 text-amber-800'
                          : 'bg-emerald-50 border-emerald-200 text-emerald-700'
                      }`}
                    >
                      {activeSource === 'offline' ? '📴 Offline OCR' : '⚡ AI Online'}
                    </span>
                  );
                })()}
                <button
                  type="button"
                  onClick={() => void handleCopyText()}
                  className="h-7 px-2 rounded-lg bg-white hover:bg-slate-100 text-[11px] font-medium text-slate-700 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                >
                  {copiedText ? (
                    <Check className="w-3 h-3 text-emerald-600" />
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
                className="w-full rounded-lg border border-slate-200 bg-white p-2.5 text-xs font-mono-num text-slate-800 focus:outline-none focus:border-red-500"
              />
            </div>
          )}
        </div>

        {/* Full-width Sinkronisasi button (always clickable whenever text/photos exist) */}
        <button
          type="button"
          onClick={handleManualSync}
          disabled={isBusy || (!ocrText.trim() && photos.length === 0)}
          className={`w-full h-10 px-4 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
            isDirty
              ? 'bg-amber-50 hover:bg-amber-100 active:bg-amber-200 text-amber-900 border border-amber-300'
              : 'bg-slate-100 hover:bg-slate-200 active:bg-slate-300 text-slate-800'
          }`}
        >
          <RefreshCw className={`w-4 h-4 shrink-0 ${isBusy ? 'animate-spin text-red-600' : ''}`} />
          <span>{isBusy ? 'Membaca foto...' : 'Sinkronisasi'}</span>
          {isDirty && !isBusy && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-200/80 text-amber-950 text-[10px] font-bold">
              Belum disinkronkan
            </span>
          )}
        </button>

        {/* Manual / Auto Sync Toast Feedback */}
        {syncToast && (
          <div
            role="status"
            aria-live="polite"
            className="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center justify-center text-center shadow-xs"
          >
            {syncToast}
          </div>
        )}

        {/* Stock Opname Status & SO vs Dretail Diff Comparison */}
        {syncedSoSummary && !isBusy && (
          <div className="px-3 py-2 rounded-xl bg-sky-50 border border-sky-200 text-sky-900 text-xs font-medium leading-snug">
            {syncedSoSummary}
          </div>
        )}

        {syncedSoDiffs.length > 0 && !isBusy && (
          <div
            role="status"
            aria-live="polite"
            className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-xs space-y-1"
          >
            <div className="flex items-center gap-1.5 font-bold">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              <span>Perbandingan SO vs Struk:</span>
            </div>
            <ul className="list-disc pl-4 space-y-0.5 text-[11px] font-mono-num text-amber-900">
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
            className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-xs space-y-1"
          >
            <div className="flex items-center gap-1.5 font-bold">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              <span>Sebagian angka tampak tidak wajar (teks asli tetap utuh):</span>
            </div>
            <ul className="list-disc pl-4 space-y-0.5 text-[11px] font-mono-num text-amber-900">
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
            className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold flex items-center gap-2"
          >
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>Tidak ada item menu yang terbaca. Periksa teks struk di atas atau tekan Reset.</span>
          </div>
        )}

        {/* Accordion: Item yang Ditambahkan ke Penjualan + Separated Cek Item & Cek Pembayaran */}
        {(activeImpacts.length > 0 || hasReceiptTotal || syncedDetectedPayments) && (
          <div className="space-y-2 pt-0.5">
            {(activeImpacts.length > 0 || hasReceiptTotal) && (
              <div className="rounded-xl bg-slate-50 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setIsItemImpactsOpen((prev) => !prev)}
                  aria-expanded={isItemImpactsOpen}
                  className="w-full px-3 py-2 flex items-center justify-between gap-2 text-xs cursor-pointer hover:bg-slate-100/70"
                >
                  <span className="font-semibold text-slate-800 truncate">
                    Item yang Ditambahkan ke Penjualan ({activeImpacts.length} item)
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {hasReceiptTotal ? (
                      qtyDiff === 0 ? (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[10px] font-bold font-mono-num">
                          <Check className="w-3 h-3" />
                          <span>Qty Cocok ({syncedSubItemsQty})</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-900 text-[10px] font-bold font-mono-num">
                          <span>
                            Selisih {qtyDiff > 0 ? `+${qtyDiff}` : qtyDiff} ({syncedSubItemsQty} vs{' '}
                            {syncedReceiptTotal})
                          </span>
                        </span>
                      )
                    ) : (
                      <span className="text-[11px] font-mono-num text-slate-600 font-semibold">
                        {syncedSubItemsQty} porsi
                      </span>
                    )}
                    {syncedItemSalesReceipt > 0 &&
                      (effectiveItemsOmset === syncedItemSalesReceipt ? (
                        <span className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[10px] font-bold font-mono-num">
                          <Check className="w-3 h-3" />
                          <span>{formatRupiah(syncedItemSalesReceipt)}</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-900 text-[10px] font-bold font-mono-num">
                          <AlertTriangle className="w-3 h-3" />
                          <span>
                            Δ{' '}
                            {formatRupiah(
                              Math.abs(effectiveItemsOmset - syncedItemSalesReceipt),
                            )}
                          </span>
                        </span>
                      ))}
                    {isItemImpactsOpen ? (
                      <ChevronUp className="w-4 h-4 text-slate-500" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-500" />
                    )}
                  </div>
                </button>

                {isItemImpactsOpen && (
                  <div className="px-3 pb-2.5 divide-y divide-slate-200/70">
                    {activeImpacts.map((item, idx) => (
                      <div
                        key={`${item.name}-${idx}`}
                        className="py-1.5 flex items-center justify-between gap-2 text-[11px]"
                      >
                        <span className="font-medium text-slate-800 truncate min-w-0">
                          {item.name} ×{item.qty}
                        </span>
                        <span className="font-mono-num font-semibold text-emerald-700 shrink-0">
                          → {item.impactsText}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Cek 1: Cek Item (Total Qty & Subtotal Kategori vs ITEM SALES Struk) */}
            {(hasReceiptTotal || syncedItemSalesReceipt > 0) && (() => {
              const itemSubtotalDiff =
                syncedItemSalesReceipt > 0
                  ? Math.abs(syncedItemSalesReceipt - effectiveItemsOmset)
                  : 0;
              const isItemMatched =
                (!hasReceiptTotal || qtyDiff === 0) &&
                (syncedItemSalesReceipt === 0 || itemSubtotalDiff === 0);
              return (
                <div
                  role="status"
                  className={`rounded-xl px-3 py-2 text-[11px] font-mono-num space-y-1 border ${
                    isItemMatched
                      ? 'bg-emerald-50/70 border-emerald-200/80 text-emerald-900'
                      : 'bg-amber-50 border-amber-200 text-amber-950'
                  }`}
                >
                  <p className="font-semibold flex items-center gap-1.5">
                    {isItemMatched ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    )}
                    <span>
                      Cek Item:{' '}
                      {syncedItemSalesReceipt > 0 && itemSubtotalDiff > 0
                        ? `Selisih menu vs ITEM SALES: ${formatRupiah(itemSubtotalDiff)} (cek item yang terpotong/belum terbaca)`
                        : isItemMatched
                          ? `Cocok (${syncedSubItemsQty} porsi${
                              syncedItemSalesReceipt > 0
                                ? ` • ${formatRupiah(syncedItemSalesReceipt)}`
                                : ''
                            })`
                          : `Qty terbaca ${syncedSubItemsQty} vs struk ${syncedReceiptTotal}`}
                    </span>
                  </p>
                  {syncedItemSalesReceipt > 0 && (
                    <p className="text-[10.5px] opacity-90">
                      Subtotal kategori: {formatRupiah(effectiveItemsOmset)} • ITEM SALES struk:{' '}
                      {formatRupiah(syncedItemSalesReceipt)}
                    </p>
                  )}
                </div>
              );
            })()}

            {/* Cek 2: Cek Pembayaran ((CASH + QR BCA + TIKTOK GO) vs OMSET / GROSS SALES Struk) */}
            {syncedDetectedPayments &&
              (syncedDetectedPayments.totalOmset > 0 ||
                (syncedDetectedPayments.printedGrossSales ?? 0) > 0 ||
                syncedDetectedPayments.totalCash > 0 ||
                (syncedDetectedPayments.posCash ?? 0) > 0 ||
                syncedDetectedPayments.qrBca > 0 ||
                syncedDetectedPayments.tiktokGo > 0) &&
              (() => {
                const dp = syncedDetectedPayments;
                const disc = dp.tiktokGoDiscount ?? 0;
                const cashOut = dp.cashOut ?? 0;
                const cashIn = dp.cashIn ?? 0;
                const posCash =
                  (dp.posCash ?? 0) > 0
                    ? dp.posCash!
                    : dp.totalCash > 0
                      ? cashOut > 0 || cashIn > 0
                        ? Math.max(0, dp.totalCash + cashOut - cashIn)
                        : dp.totalCash
                      : 0;
                const settlementCash =
                  (dp.settlementCash ?? 0) > 0
                    ? dp.settlementCash!
                    : Math.max(0, posCash - cashOut + cashIn);
                const qr = dp.qrBca ?? 0;
                const tt = dp.tiktokGo ?? 0;
                const gf = dp.gofood ?? 0;
                const targetOmset =
                  (dp.printedOmset ?? 0) > 0
                    ? dp.printedOmset!
                    : (dp.printedGrossSales ?? 0) > 0
                      ? dp.printedGrossSales!
                      : dp.totalOmset ?? 0;
                const totalPaymentMethods = posCash + qr + tt + gf;
                const paymentParts = [
                  posCash > 0 ? `CASH ${formatRupiah(posCash)}` : null,
                  qr > 0 ? `QR BCA ${formatRupiah(qr)}` : null,
                  tt > 0 ? `TIKTOK GO ${formatRupiah(tt)}` : null,
                  gf > 0 ? `GOFOOD ${formatRupiah(gf)}` : null,
                ].filter(Boolean);
                const isPaymentMatch =
                  targetOmset > 0 && totalPaymentMethods > 0
                    ? totalPaymentMethods === targetOmset
                    : null;

                return (
                  <div
                    role="status"
                    className={`rounded-xl px-3 py-2 text-[11px] font-mono-num space-y-1 border ${
                      isPaymentMatch === false
                        ? 'bg-amber-50 border-amber-200 text-amber-950'
                        : 'bg-emerald-50/70 border-emerald-200/80 text-emerald-900'
                    }`}
                  >
                    {paymentParts.length > 0 && (
                      <p className="font-semibold flex items-center gap-1.5">
                        {isPaymentMatch === false ? (
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                        ) : (
                          <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        )}
                        <span>
                          Cek Pembayaran: {paymentParts.join(' + ')} ={' '}
                          {formatRupiah(totalPaymentMethods)}
                          {isPaymentMatch === true
                            ? ` (Cocok dengan OMSET ${formatRupiah(targetOmset)})`
                            : ''}
                          {isPaymentMatch === false
                            ? ` (vs OMSET ${formatRupiah(targetOmset)})`
                            : ''}
                        </span>
                      </p>
                    )}
                    {(cashOut > 0 || cashIn > 0) && (
                      <p className="text-[10.5px] opacity-90">
                        Settlement Cash: CASH {formatRupiah(posCash)}
                        {cashOut > 0
                          ? ` - Cash Out ${formatRupiah(cashOut)}${
                              dp.cashOutNote?.trim() ? ` (${dp.cashOutNote.trim()})` : ''
                            }`
                          : ''}
                        {cashIn > 0 ? ` + Cash In ${formatRupiah(cashIn)}` : ''} ={' '}
                        <strong>{formatRupiah(settlementCash)}</strong>
                      </p>
                    )}
                    {disc > 0 && (
                      <p className="text-[10px] opacity-80">
                        Discount Bill: {formatRupiah(disc)} · Omset Struk:{' '}
                        {formatRupiah(dp.totalOmset ?? targetOmset)}
                      </p>
                    )}
                  </div>
                );
              })()}

            {ocrIssues.length > 0 &&
              ((hasReceiptTotal && qtyDiff !== 0) ||
                (syncedItemSalesReceipt > 0 && effectiveItemsOmset !== syncedItemSalesReceipt) ||
                ocrIssues.some((i) => i.kind === 'missing_modifier')) &&
              (() => {
                const hasExplicitKuahOrBowlKeyword = /\b(?:kuah|ku4h|bowl)\b/i.test(
                  ocrText || '',
                );
                const onlyModifierMissing = ocrIssues.every((i) => i.kind === 'missing_modifier');
                return (
                  <div
                    role="alert"
                    className="rounded-xl border border-amber-200 bg-amber-50/90 px-3 py-2.5 text-[11px] space-y-1.5"
                  >
                    <p className="font-bold text-amber-950 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span>
                        {onlyModifierMissing
                          ? 'Catatan komposisi bundling (nama item sudah terbaca di Category:Bundling):'
                          : 'Item terpotong atau belum terbaca terdeteksi ([CEK STRUK]):'}
                      </span>
                    </p>
                    <ul className="space-y-1 text-amber-900">
                      {ocrIssues.map((issue) => (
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
                );
              })()}
          </div>
        )}
      </div>
    </div>
  );
}
