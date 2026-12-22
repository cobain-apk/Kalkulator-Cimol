import {useMemo, useEffect, useRef, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {
  AlertTriangle,
  Calendar,
  Camera,
  CheckCircle2,
  ChevronDown,
  ImagePlus,
  Loader2,
  Plus,
  Settings2,
  X,
} from 'lucide-react';
import {
  CIMOL_CATEGORIES,
  KUAH_PACKAGING_ITEMS,
  PAPER_BAG_CATEGORIES,
  PAPER_BOWL_REFERENCE_PRICE,
  breakdownWithKuahToTotals,
  calcMixPortions,
  calcMixUnits,
  calcSizeUnits,
  calcTotalOmsetFromBreakdown,
  computePaymentMetrics,
  findQrStockMatchSuggestion,
  formatIsoDateShortID,
  formatKuahVariantsSummary,
  formatMixVariantsSummary,
  formatRupiah,
  getMixContributionsByCategory,
  getVarianceItems,
  hasAnyMixSales,
  normalizeKuahVariants,
  normalizePortionPrices,
  sumCimolVariantStock,
  type QrMissingSaleSuggestion,
} from '../constants/categories';
import {
  formatOutletDisplayLabel,
  formatShiftDateIndonesia,
} from '../constants/receiptParser';
import {
  isSalesOcrAlreadyPrepared,
  prepareSalesOcrImage,
  processSalesOcrSequentially,
  rotateSalesOcrImage90,
} from '../utils/salesOcrCanvas';
import type {HybridOcrSource} from '../ocr/ocrContract';
import {runOfflinePaymentOcrWithRoi} from '../utils/paymentOfflineOcr';
import {MiniPhotoScanPreview} from './MiniPhotoScanPreview';
import {SafeNumericInput} from './SafeNumericInput';
import type {
  AppView,
  CategoryStock,
  KuahPackagingStocks,
  KuahVariantsCount,
  MixSalesCount,
  PaperBagStock,
  PhotoScanItem,
  PortionPrices,
  SalesByCategory,
  SalesPaymentSummary,
} from '../types/cimol';

interface LiveSummarySidebarProps {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  oldStock: CategoryStock;
  sales: CategoryStock;
  salesBreakdown: SalesByCategory;
  kuahVariants?: KuahVariantsCount;
  mixSales?: MixSalesCount;
  availableStock: CategoryStock;
  paperBag: PaperBagStock;
  kuahPackaging: KuahPackagingStocks;
  portionPrices: PortionPrices;
  paymentSummary: SalesPaymentSummary;
  receiptDate?: string | null;
  shiftTimeRange?: string | null;
  outletName?: string;
  operatorName?: string;
  onUpdatePortionPrices: (nextPrices: PortionPrices) => void;
  onUpdatePaymentField: (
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
  ) => void;
  onUpdateManualCash?: (value: number | null) => void;
  onUpdatePaymentNote?: (
    field: 'qrBcaDiffNote' | 'tiktokGoDiffNote' | 'cashOutNote',
    note: string,
  ) => void;
  onApplyQrMissingSale?: (suggestion: QrMissingSaleSuggestion) => void;
  onOfflineOcrBlocked?: () => void;
  ocrMode?: HybridOcrSource;
}

function parseNum(raw: string): number {
  const digits = raw.replace(/[^0-9]/g, '');
  if (!digits) return 0;
  const parsed = parseInt(digits, 10);
  return Number.isNaN(parsed) ? 0 : Math.max(0, parsed);
}

function formatThousandsID(value: number): string {
  return Math.max(0, Math.round(value)).toLocaleString('id-ID');
}

export function LiveSummarySidebar({
  activeView,
  onNavigate,
  oldStock,
  salesBreakdown,
  kuahVariants,
  mixSales,
  availableStock,
  paperBag,
  kuahPackaging,
  portionPrices,
  paymentSummary,
  receiptDate,
  shiftTimeRange,
  outletName,
  operatorName,
  onUpdatePortionPrices,
  onUpdatePaymentField,
  onUpdateManualCash,
  onUpdatePaymentNote,
  onApplyQrMissingSale,
  ocrMode = 'online',
}: LiveSummarySidebarProps) {
  const bcaCamInputRef = useRef<HTMLInputElement | null>(null);
  const bcaGalleryInputRef = useRef<HTMLInputElement | null>(null);
  const tiktokCamInputRef = useRef<HTMLInputElement | null>(null);
  const tiktokGalleryInputRef = useRef<HTMLInputElement | null>(null);
  const gofoodCamInputRef = useRef<HTMLInputElement | null>(null);
  const gofoodGalleryInputRef = useRef<HTMLInputElement | null>(null);

  const bcaDropdownRef = useRef<HTMLDivElement | null>(null);
  const tiktokDropdownRef = useRef<HTMLDivElement | null>(null);
  const gofoodDropdownRef = useRef<HTMLDivElement | null>(null);

  const [priceModalOpen, setPriceModalOpen] = useState(false);
  const [draftPrices, setDraftPrices] = useState<PortionPrices>(() =>
    normalizePortionPrices(portionPrices),
  );
  const [isPriceEditMode, setIsPriceEditMode] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [newMenuName, setNewMenuName] = useState('');
  const [newMenuPrice, setNewMenuPrice] = useState('');
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [mobileTableOpen, setMobileTableOpen] = useState(false);

  const [bcaMenuOpen, setBcaMenuOpen] = useState(false);
  const [bcaPhotos, setBcaPhotos] = useState<PhotoScanItem[]>([]);
  const bcaPhotosRef = useRef<PhotoScanItem[]>(bcaPhotos);
  bcaPhotosRef.current = bcaPhotos;
  const [isScanningBca, setIsScanningBca] = useState(false);
  const [bcaScanError, setBcaScanError] = useState<string | null>(null);
  const [bcaScanNotice, setBcaScanNotice] = useState<string | null>(null);
  const [bcaOcrSource, setBcaOcrSource] = useState<HybridOcrSource | null>(null);

  const [tiktokMenuOpen, setTiktokMenuOpen] = useState(false);
  const [tiktokPhotos, setTiktokPhotos] = useState<PhotoScanItem[]>([]);
  const tiktokPhotosRef = useRef<PhotoScanItem[]>(tiktokPhotos);
  tiktokPhotosRef.current = tiktokPhotos;
  const [isScanningTiktok, setIsScanningTiktok] = useState(false);
  const [tiktokScanError, setTiktokScanError] = useState<string | null>(null);
  const [tiktokScanNotice, setTiktokScanNotice] = useState<string | null>(null);
  const [tiktokOcrSource, setTiktokOcrSource] = useState<HybridOcrSource | null>(null);

  const [gofoodMenuOpen, setGofoodMenuOpen] = useState(false);
  const [gofoodPhotos, setGofoodPhotos] = useState<PhotoScanItem[]>([]);
  const gofoodPhotosRef = useRef<PhotoScanItem[]>(gofoodPhotos);
  gofoodPhotosRef.current = gofoodPhotos;
  const [isScanningGofood, setIsScanningGofood] = useState(false);
  const [gofoodScanError, setGofoodScanError] = useState<string | null>(null);
  const [gofoodScanNotice, setGofoodScanNotice] = useState<string | null>(null);
  const [gofoodOcrSource, setGofoodOcrSource] = useState<HybridOcrSource | null>(null);

  const [isPreparingChannel, setIsPreparingChannel] = useState<
    Record<'bca' | 'tiktok' | 'gofood', boolean>
  >({
    bca: false,
    tiktok: false,
    gofood: false,
  });
  const filePrepLockRef = useRef<Record<'bca' | 'tiktok' | 'gofood', boolean>>({
    bca: false,
    tiktok: false,
    gofood: false,
  });
  const scanningLockRef = useRef<Record<'bca' | 'tiktok' | 'gofood', boolean>>({
    bca: false,
    tiktok: false,
    gofood: false,
  });

  useEffect(() => {
    if (!bcaMenuOpen && !tiktokMenuOpen && !gofoodMenuOpen) return;
    const handleOutsideClick = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (bcaMenuOpen && bcaDropdownRef.current && !bcaDropdownRef.current.contains(target)) {
        setBcaMenuOpen(false);
      }
      if (
        tiktokMenuOpen &&
        tiktokDropdownRef.current &&
        !tiktokDropdownRef.current.contains(target)
      ) {
        setTiktokMenuOpen(false);
      }
      if (
        gofoodMenuOpen &&
        gofoodDropdownRef.current &&
        !gofoodDropdownRef.current.contains(target)
      ) {
        setGofoodMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('touchstart', handleOutsideClick);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('touchstart', handleOutsideClick);
    };
  }, [bcaMenuOpen, tiktokMenuOpen, gofoodMenuOpen]);

  const kuahSummary = useMemo(
    () => formatKuahVariantsSummary(kuahVariants),
    [kuahVariants],
  );
  const normalizedKuah = useMemo(
    () => normalizeKuahVariants(kuahVariants),
    [kuahVariants],
  );
  const mixContrib = useMemo(
    () => getMixContributionsByCategory(mixSales),
    [mixSales],
  );
  const effectiveSales = useMemo(
    () => breakdownWithKuahToTotals(salesBreakdown, kuahVariants, mixSales),
    [salesBreakdown, kuahVariants, mixSales],
  );

  // ONLY 4 cooked Cimol variants (Bojot, Mozza, Ayam, Beef) — EXCLUDES Cimol Frozen, Air Mineral, Paper Bag, Paper Bowl (Kuah)
  const readyOld = sumCimolVariantStock(oldStock);
  const readySales = sumCimolVariantStock(effectiveSales);
  const readyAvailable = sumCimolVariantStock(availableStock);

  const varianceItems = useMemo(
    () =>
      getVarianceItems(
        oldStock,
        effectiveSales,
        availableStock,
        paperBag,
        kuahPackaging,
      ),
    [oldStock, effectiveSales, availableStock, paperBag, kuahPackaging],
  );
  const totalReadyDiff = useMemo(() => {
    return varianceItems.reduce((sum, item) => sum + item.diff, 0);
  }, [varianceItems]);

  const calculatedOmset = useMemo(
    () => calcTotalOmsetFromBreakdown(salesBreakdown, kuahVariants, mixSales, portionPrices),
    [salesBreakdown, kuahVariants, mixSales, portionPrices],
  );
  const metrics = useMemo(
    () => computePaymentMetrics(paymentSummary, calculatedOmset),
    [paymentSummary, calculatedOmset],
  );
  const {
    grossSales,
    discountBill,
    netOmset,
    qrBca,
    qrBcaDretail,
    qrBcaDiff,
    hasQrDiff,
    tiktokGoNet,
    tiktokScanAmount,
    tiktokDiff,
    hasTiktokDiff,
    gofood,
    posGofood,
    gofoodDiff,
    hasGofoodDiff,
    cashOut,
    cashIn,
    expectedCash,
    printedCash,
    hasPrintedCash,
    cashDiff,
    isCashMatch,
  } = metrics;

  const totalOmsetBeforeDiscount =
    grossSales > 0 ? grossSales : netOmset + discountBill;

  // Prioritas 1 (QR BCA) & Prioritas 2 (Cash) penjelasan selisih minus stok fisik di Tab 3
  const negativeStockVariances = useMemo(
    () =>
      varianceItems.filter(
        (item) => item.diff < 0 && CIMOL_CATEGORIES.some((cat) => cat.key === item.key),
      ),
    [varianceItems],
  );
  const qrStockSuggestion = useMemo(() => {
    if (!hasQrDiff || qrBcaDiff <= 0 || negativeStockVariances.length === 0) return null;
    return findQrStockMatchSuggestion(
      qrBcaDiff,
      oldStock,
      effectiveSales,
      availableStock,
      portionPrices,
      kuahPackaging,
      'qr_higher',
    );
  }, [
    hasQrDiff,
    qrBcaDiff,
    negativeStockVariances,
    oldStock,
    effectiveSales,
    availableStock,
    portionPrices,
    kuahPackaging,
  ]);

  const openPriceModal = () => {
    const normalized = normalizePortionPrices(portionPrices);
    setDraftPrices({
      bojot: {...normalized.bojot},
      mozza: {...normalized.mozza},
      ayam: {...normalized.ayam},
      beef: {...normalized.beef},
      kuah: normalized.kuah,
      mixBojotMozza: normalized.mixBojotMozza,
      mixAyamBeef: normalized.mixAyamBeef,
      frozen: normalized.frozen,
      airMineral: normalized.airMineral,
      customMenus: [...(normalized.customMenus ?? [])],
      hiddenPriceKeys: [...(normalized.hiddenPriceKeys ?? [])],
    });
    setIsPriceEditMode(false);
    setAddMenuOpen(false);
    setNewMenuName('');
    setNewMenuPrice('');
    setConfirmDeleteKey(null);
    setPriceModalOpen(true);
  };

  const closePriceModal = () => {
    setIsPriceEditMode(false);
    setAddMenuOpen(false);
    setConfirmDeleteKey(null);
    setPriceModalOpen(false);
  };

  const handleSavePrices = () => {
    onUpdatePortionPrices(normalizePortionPrices(draftPrices));
    closePriceModal();
  };

  const handleAddCustomMenu = () => {
    const trimmedName = newMenuName.trim();
    if (!trimmedName) return;
    const priceNum = parseNum(newMenuPrice);
    const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setDraftPrices((prev) => ({
      ...prev,
      customMenus: [...(prev.customMenus ?? []), {id, name: trimmedName, price: priceNum}],
    }));
    setNewMenuName('');
    setNewMenuPrice('');
    setAddMenuOpen(false);
  };

  const handleConfirmDeletePriceRow = (rowKey: string) => {
    if (rowKey.startsWith('custom:')) {
      const targetId = rowKey.slice('custom:'.length);
      setDraftPrices((prev) => ({
        ...prev,
        customMenus: (prev.customMenus ?? []).filter((item) => item.id !== targetId),
      }));
    } else {
      setDraftPrices((prev) => ({
        ...prev,
        hiddenPriceKeys: Array.from(new Set([...(prev.hiddenPriceKeys ?? []), rowKey])),
      }));
    }
    setConfirmDeleteKey(null);
  };

  interface PaymentChannelBinding {
    prefix: 'bca' | 'tiktok' | 'gofood';
    defaultLabel: string;
    loadErrorMsg: string;
    scanErrorMsg: string;
    photosRef: React.MutableRefObject<PhotoScanItem[]>;
    isScanning: boolean;
    setMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
    setPhotos: React.Dispatch<React.SetStateAction<PhotoScanItem[]>>;
    setIsScanning: React.Dispatch<React.SetStateAction<boolean>>;
    setScanError: React.Dispatch<React.SetStateAction<string | null>>;
    setScanNotice: React.Dispatch<React.SetStateAction<string | null>>;
    setOcrSource: React.Dispatch<React.SetStateAction<HybridOcrSource | null>>;
    onSuccessTotal: (totalDetected: number, lastSource: HybridOcrSource | null) => void;
  }

  const getChannelBinding = (channel: 'bca' | 'tiktok' | 'gofood'): PaymentChannelBinding => {
    if (channel === 'bca') {
      return {
        prefix: 'bca',
        defaultLabel: 'Foto BCA',
        loadErrorMsg: 'Gagal memuat foto Merchant BCA.',
        scanErrorMsg: 'Gagal membaca screenshot Merchant BCA.',
        photosRef: bcaPhotosRef,
        isScanning: isScanningBca,
        setMenuOpen: setBcaMenuOpen,
        setPhotos: setBcaPhotos,
        setIsScanning: setIsScanningBca,
        setScanError: setBcaScanError,
        setScanNotice: setBcaScanNotice,
        setOcrSource: setBcaOcrSource,
        onSuccessTotal: (totalDetected, lastSource) => {
          if (totalDetected > 0) {
            onUpdatePaymentField('qrBca', totalDetected);
          } else if (qrBca > 0) {
            setBcaScanNotice(
              `Hasil Scan BCA terbaca Rp 0 — nilai QR BCA (${formatRupiah(qrBca)}) dipertahankan.`,
            );
          } else {
            setBcaScanNotice(
              lastSource === 'offline'
                ? 'Offline OCR tidak menemukan nominal QR BCA yang valid (Rp 0).'
                : 'Nominal QR BCA tidak terdeteksi (Rp 0) dari gambar.',
            );
          }
        },
      };
    }
    if (channel === 'tiktok') {
      return {
        prefix: 'tiktok',
        defaultLabel: 'Foto TikTok',
        loadErrorMsg: 'Gagal memuat foto TikTok Go.',
        scanErrorMsg: 'Gagal membaca screenshot TikTok Go.',
        photosRef: tiktokPhotosRef,
        isScanning: isScanningTiktok,
        setMenuOpen: setTiktokMenuOpen,
        setPhotos: setTiktokPhotos,
        setIsScanning: setIsScanningTiktok,
        setScanError: setTiktokScanError,
        setScanNotice: setTiktokScanNotice,
        setOcrSource: setTiktokOcrSource,
        onSuccessTotal: (totalDetected, lastSource) => {
          if (totalDetected > 0) {
            onUpdatePaymentField('tiktokScanAmount', totalDetected);
            if (tiktokGoNet === 0) {
              onUpdatePaymentField('tiktokGo', totalDetected);
            }
          } else if (tiktokGoNet > 0 || tiktokScanAmount > 0) {
            setTiktokScanNotice(
              'Hasil Scan TikTok terbaca Rp 0 — nilai TikTok Go sebelumnya dipertahankan.',
            );
          } else {
            setTiktokScanNotice(
              lastSource === 'offline'
                ? 'Offline OCR tidak menemukan nominal TikTok Go yang valid (Rp 0).'
                : 'Nominal TikTok Go tidak terdeteksi (Rp 0) dari gambar.',
            );
          }
        },
      };
    }
    return {
      prefix: 'gofood',
      defaultLabel: 'Foto GoFood',
      loadErrorMsg: 'Gagal memuat foto GoFood / GoBiz.',
      scanErrorMsg: 'Gagal membaca screenshot GoFood / GoBiz.',
      photosRef: gofoodPhotosRef,
      isScanning: isScanningGofood,
      setMenuOpen: setGofoodMenuOpen,
      setPhotos: setGofoodPhotos,
      setIsScanning: setIsScanningGofood,
      setScanError: setGofoodScanError,
      setScanNotice: setGofoodScanNotice,
      setOcrSource: setGofoodOcrSource,
      onSuccessTotal: (totalDetected, lastSource) => {
        if (totalDetected > 0) {
          onUpdatePaymentField('gofood', totalDetected);
        } else if (gofood > 0) {
          setGofoodScanNotice(
            `Hasil Scan GoFood terbaca Rp 0 — nilai GoFood (${formatRupiah(gofood)}) dipertahankan.`,
          );
        } else {
          setGofoodScanNotice(
            lastSource === 'offline'
              ? 'Offline OCR tidak menemukan nominal GoFood yang valid (Rp 0).'
              : 'Nominal GoFood tidak terdeteksi (Rp 0) dari gambar.',
          );
        }
      },
    };
  };

  const addChannelFiles = async (
    channel: 'bca' | 'tiktok' | 'gofood',
    fileList: FileList | File[],
  ) => {
    if (filePrepLockRef.current[channel] || scanningLockRef.current[channel]) return;
    const ch = getChannelBinding(channel);
    const imageFiles = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
    if (imageFiles.length === 0) return;
    filePrepLockRef.current[channel] = true;
    setIsPreparingChannel((prev) => ({...prev, [channel]: true}));
    ch.setMenuOpen(false);
    ch.setScanError(null);
    ch.setScanNotice(null);
    try {
      const preparedList: Array<{label: string; fileName: string; dataUrl: string; mimeType: string}> = [];
      await processSalesOcrSequentially(imageFiles, async (file) => {
        const prepared = await prepareSalesOcrImage(file, {
          fileName: file.name || `${ch.prefix}.jpg`,
          mimeType: file.type || 'image/jpeg',
        });
        preparedList.push({
          label: file.name || ch.defaultLabel,
          fileName: prepared.file.name,
          dataUrl: prepared.dataUrl,
          mimeType: prepared.mimeType,
        });
      });
      const newItems: PhotoScanItem[] = preparedList.map((entry, idx) => ({
        id: `${ch.prefix}-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
        label: entry.label,
        fileName: entry.fileName,
        dataUrl: entry.dataUrl,
        mimeType: entry.mimeType,
        status: 'ready',
      }));
      const next = [...ch.photosRef.current, ...newItems];
      ch.photosRef.current = next;
      ch.setPhotos(next);
    } catch (err) {
      ch.setScanError(err instanceof Error ? err.message : ch.loadErrorMsg);
    } finally {
      filePrepLockRef.current[channel] = false;
      setIsPreparingChannel((prev) => ({...prev, [channel]: false}));
    }
  };

  const rotateChannelPhoto = async (
    channel: 'bca' | 'tiktok' | 'gofood',
    photoId: string,
  ) => {
    const ch = getChannelBinding(channel);
    if (ch.isScanning || scanningLockRef.current[channel] || filePrepLockRef.current[channel]) {
      return;
    }
    const target = ch.photosRef.current.find((p) => p.id === photoId);
    if (!target) return;
    filePrepLockRef.current[channel] = true;
    setIsPreparingChannel((prev) => ({...prev, [channel]: true}));
    ch.setScanError(null);
    ch.setScanNotice(null);
    try {
      const rotated = await rotateSalesOcrImage90(
        target.dataUrl,
        true,
        target.fileName || 'pay.jpg',
      );
      const next = ch.photosRef.current.map((item) =>
        item.id === photoId
          ? {
              ...item,
              fileName: rotated.file.name,
              dataUrl: rotated.dataUrl,
              mimeType: rotated.mimeType,
              status: 'ready' as const,
              error: undefined,
            }
          : item,
      );
      ch.photosRef.current = next;
      ch.setPhotos(next);
    } catch (err) {
      ch.setScanError(err instanceof Error ? err.message : 'Gagal memutar foto.');
    } finally {
      filePrepLockRef.current[channel] = false;
      setIsPreparingChannel((prev) => ({...prev, [channel]: false}));
    }
  };

  const removeChannelPhoto = (
    channel: 'bca' | 'tiktok' | 'gofood',
    photoId: string,
  ) => {
    const ch = getChannelBinding(channel);
    if (ch.isScanning || scanningLockRef.current[channel] || filePrepLockRef.current[channel]) {
      return;
    }
    const next = ch.photosRef.current.filter((item) => item.id !== photoId);
    ch.photosRef.current = next;
    ch.setPhotos(next);
    if (next.length === 0) {
      ch.setOcrSource(null);
    }
  };

  const runChannelScanTargets = async (
    channel: 'bca' | 'tiktok' | 'gofood',
    targets: PhotoScanItem[],
  ) => {
    const ch = getChannelBinding(channel);
    if (
      targets.length === 0 ||
      ch.isScanning ||
      scanningLockRef.current[channel] ||
      filePrepLockRef.current[channel]
    ) {
      return;
    }
    scanningLockRef.current[channel] = true;
    const targetIds = new Set(targets.map((t) => t.id));
    ch.setIsScanning(true);
    ch.setScanError(null);
    ch.setScanNotice(null);

    const analyzingList = ch.photosRef.current.map((item) =>
      targetIds.has(item.id)
        ? {...item, status: 'analyzing' as const, error: undefined}
        : item,
    );
    ch.photosRef.current = analyzingList;
    ch.setPhotos(analyzingList);

    let totalDetected = 0;
    let hadSuccess = false;
    let lastSource: HybridOcrSource | null = null;

    try {
      for (const target of targets) {
        try {
          const prepared = await prepareSalesOcrImage(target.dataUrl, {
            fileName: target.fileName || 'pay.jpg',
            mimeType: target.mimeType || 'image/jpeg',
            force: !isSalesOcrAlreadyPrepared(target.dataUrl),
          });
          const ocrRes = await runOfflinePaymentOcrWithRoi(prepared.file, ch.prefix);
          totalDetected += ocrRes.amount;
          hadSuccess = true;
          lastSource = ocrRes.engine;
          const doneList = ch.photosRef.current.map((item) =>
            item.id === target.id
              ? {...item, status: 'done' as const, ocrSource: ocrRes.engine, error: undefined}
              : item,
          );
          ch.photosRef.current = doneList;
          ch.setPhotos(doneList);
        } catch (err) {
          const msg = err instanceof Error ? err.message : ch.scanErrorMsg;
          ch.setScanError(msg);
          const errList = ch.photosRef.current.map((item) =>
            item.id === target.id ? {...item, status: 'error' as const, error: msg} : item,
          );
          ch.photosRef.current = errList;
          ch.setPhotos(errList);
        }
      }

      if (lastSource) {
        ch.setOcrSource(lastSource);
      }

      if (hadSuccess) {
        ch.onSuccessTotal(totalDetected, lastSource);
      }
    } finally {
      scanningLockRef.current[channel] = false;
      ch.setIsScanning(false);
    }
  };

  const handleBcaFiles = (fileList: FileList | File[]) => addChannelFiles('bca', fileList);
  const handleRotateBcaPhoto = (photoId: string) => rotateChannelPhoto('bca', photoId);
  const handleRemoveBcaPhoto = (photoId: string) => removeChannelPhoto('bca', photoId);
  const runBcaScanTargets = (targets: PhotoScanItem[]) => runChannelScanTargets('bca', targets);

  const handleTiktokFiles = (fileList: FileList | File[]) => addChannelFiles('tiktok', fileList);
  const handleRotateTiktokPhoto = (photoId: string) => rotateChannelPhoto('tiktok', photoId);
  const handleRemoveTiktokPhoto = (photoId: string) => removeChannelPhoto('tiktok', photoId);
  const runTiktokScanTargets = (targets: PhotoScanItem[]) =>
    runChannelScanTargets('tiktok', targets);

  const handleGofoodFiles = (fileList: FileList | File[]) => addChannelFiles('gofood', fileList);
  const handleRotateGofoodPhoto = (photoId: string) => rotateChannelPhoto('gofood', photoId);
  const handleRemoveGofoodPhoto = (photoId: string) => removeChannelPhoto('gofood', photoId);
  const runGofoodScanTargets = (targets: PhotoScanItem[]) =>
    runChannelScanTargets('gofood', targets);

  const shortIdDate = receiptDate
    ? formatShiftDateIndonesia(receiptDate).shortShiftDate || formatIsoDateShortID(receiptDate)
    : `Hari Ini (${formatIsoDateShortID(new Date().toISOString())})`;
  const formattedTimeBadge = shiftTimeRange?.trim()
    ? `${shiftTimeRange.trim().replace(/\s*-\s*/, ' – ')} WIB`
    : '';
  const formattedDate = formattedTimeBadge ? `${shortIdDate} • ${formattedTimeBadge}` : shortIdDate;
  const displayOutletHeader = outletName?.trim()
    ? formatOutletDisplayLabel(outletName.trim())
    : '';

  return (
    <>
      <aside className="space-y-4">
        {/* 1. KARTU RINGKASAN LANGSUNG */}
        <section className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-3.5 sm:p-4 space-y-3">
          <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-slate-100">
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-slate-900">
                Ringkasan Langsung
              </h2>
              <p className="text-[11px] text-slate-500 truncate">
                {displayOutletHeader
                  ? operatorName?.trim()
                    ? `${displayOutletHeader} · ${operatorName.trim()}`
                    : displayOutletHeader
                  : operatorName?.trim()
                    ? `Petugas: ${operatorName.trim()}`
                    : 'Rekap stok cimol'}
              </p>
            </div>
            <div className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 text-[11px] font-semibold text-slate-700 font-mono-num shrink-0">
              <Calendar className="w-3 h-3 text-slate-500 shrink-0" />
              <span>{formattedDate}</span>
            </div>
          </div>

          <div className="space-y-2">
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => onNavigate('old-stock')}
                className={`text-left p-2.5 rounded-xl border transition-colors cursor-pointer ${
                  activeView === 'old-stock'
                    ? 'bg-red-50/70 border-red-200/70'
                    : 'bg-slate-50 border-slate-200/50 hover:bg-slate-100/80'
                }`}
              >
                <span className="text-[11px] text-slate-500 block leading-tight">Stock Lama</span>
                <span className="text-lg font-extrabold text-slate-900 font-mono-num mt-0.5 block">
                  {readyOld}
                </span>
              </button>

              <button
                type="button"
                onClick={() => onNavigate('sales')}
                className={`text-left p-2.5 rounded-xl border transition-colors cursor-pointer ${
                  activeView === 'sales'
                    ? 'bg-red-50/70 border-red-200/70'
                    : 'bg-slate-50 border-slate-200/50 hover:bg-slate-100/80'
                }`}
              >
                <span className="text-[11px] text-slate-500 block leading-tight">Pakai (Penjualan)</span>
                <span className="text-lg font-extrabold text-slate-900 font-mono-num mt-0.5 block">
                  {readySales}
                </span>
              </button>

              <button
                type="button"
                onClick={() => onNavigate('available-stock')}
                className={`text-left p-2.5 rounded-xl border transition-colors cursor-pointer ${
                  activeView === 'available-stock'
                    ? 'bg-red-50/70 border-red-200/70'
                    : 'bg-slate-50 border-slate-200/50 hover:bg-slate-100/80'
                }`}
              >
                <span className="text-[11px] text-slate-500 block leading-tight">Sisa Cimol</span>
                <span className="text-lg font-extrabold text-slate-900 font-mono-num mt-0.5 block">
                  {readyAvailable}
                </span>
              </button>
            </div>

            <div className="text-left p-2.5 rounded-xl bg-slate-50 border border-slate-200/50 space-y-1.5">
              <span className="text-[11px] font-semibold text-slate-500 block">
                Sisa Kemasan &amp; Lainnya
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1 text-xs font-medium text-slate-700">
                <span className="font-mono-num leading-tight break-words">
                  Paper Bag:{' '}
                  <strong className="font-bold text-slate-900">{paperBag.available}</strong>
                </span>
                <span className="font-mono-num leading-tight break-words">
                  Paper Bowl (Kuah):{' '}
                  <strong className="font-bold text-slate-900">
                    {kuahPackaging.paperBowl.available}
                  </strong>
                </span>
                <span className="font-mono-num leading-tight break-words">
                  Cimol Frozen:{' '}
                  <strong className="font-bold text-slate-900">
                    {availableStock.frozen} pack
                  </strong>
                </span>
                <span className="font-mono-num leading-tight break-words">
                  Air Mineral:{' '}
                  <strong className="font-bold text-slate-900">
                    {availableStock.airMineral} btl
                  </strong>
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* 2. KARTU RINGKASAN KEUANGAN */}
        <section className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-3.5 sm:p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
            <h3 className="text-sm sm:text-base font-bold text-slate-900">
              Ringkasan Keuangan
            </h3>
            <button
              type="button"
              onClick={openPriceModal}
              className="h-8 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700 flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>Atur Harga</span>
            </button>
          </div>

          {/* Hero: Full-width Omset Bersih */}
          <div className="p-3.5 rounded-2xl bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 text-white shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-[11px] font-medium text-slate-300">
                Omset Bersih
              </span>
              {paymentSummary.fromSoRoughEstimate && (
                <span className="px-2 py-0.5 rounded-full bg-sky-500/20 text-sky-200 text-[10px] font-semibold">
                  (Estimasi Kasar dari Stock Opname)
                </span>
              )}
              {paymentSummary.fromTruncatedItems && (
                <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-200 text-[10px] font-semibold">
                  Omset Dihitung dari Item (Struk Terpotong)
                </span>
              )}
            </div>
            <span className="text-xl font-extrabold font-mono-num mt-0.5 block">
              {formatRupiah(netOmset)}
            </span>
            {totalOmsetBeforeDiscount > 0 && (
              <span className="text-[11px] text-slate-300 font-mono-num block mt-0.5">
                Total Omset: {formatRupiah(totalOmsetBeforeDiscount)}
              </span>
            )}
          </div>

          {/* Row 1: Grid 2 Columns — QR BCA (left) & TikTok Go (right) */}
          <div className="grid grid-cols-2 gap-3 items-stretch">
            {/* Left Column: QR BCA */}
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/60 flex flex-col justify-between gap-2 min-w-0">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-semibold text-slate-700 whitespace-nowrap">
                    QR BCA
                  </span>

                  <div className="relative shrink-0" ref={bcaDropdownRef}>
                    <input
                      ref={bcaCamInputRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files && e.target.files.length > 0) {
                          void handleBcaFiles(e.target.files);
                        }
                        e.target.value = '';
                      }}
                    />
                    <input
                      ref={bcaGalleryInputRef}
                      type="file"
                      accept="image/*"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files && e.target.files.length > 0) {
                          void handleBcaFiles(e.target.files);
                        }
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setTiktokMenuOpen(false);
                        setGofoodMenuOpen(false);
                        setBcaMenuOpen((prev) => !prev);
                      }}
                      disabled={isScanningBca || isPreparingChannel.bca}
                      className="h-6 px-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-[10px] font-semibold text-slate-700 inline-flex items-center gap-0.5 cursor-pointer shrink-0 whitespace-nowrap disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      {isScanningBca || isPreparingChannel.bca ? (
                        <>
                          <Loader2 className="w-2.5 h-2.5 animate-spin text-red-600 shrink-0" />
                          <span>{isPreparingChannel.bca ? 'Siapkan...' : 'Scan...'}</span>
                        </>
                      ) : (
                        <>
                          <Camera className="w-2.5 h-2.5 text-red-600 shrink-0" />
                          <span>Scan BCA</span>
                          <ChevronDown className="w-2.5 h-2.5 text-slate-400 shrink-0" />
                        </>
                      )}
                    </button>

                    {bcaMenuOpen && !isScanningBca && !isPreparingChannel.bca && (
                      <div className="absolute right-0 mt-1 w-36 rounded-xl bg-white border border-slate-200 shadow-lg p-1 z-50 space-y-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setBcaMenuOpen(false);
                            bcaCamInputRef.current?.click();
                          }}
                          className="w-full h-8 px-2 rounded-lg hover:bg-slate-50 text-left text-[11px] font-semibold text-slate-800 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <Camera className="w-3.5 h-3.5 text-red-600 shrink-0" />
                          <span>Kamera Bawaan</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setBcaMenuOpen(false);
                            bcaGalleryInputRef.current?.click();
                          }}
                          className="w-full h-8 px-2 rounded-lg hover:bg-slate-50 text-left text-[11px] font-semibold text-slate-800 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <ImagePlus className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                          <span>Pilih Galeri</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1 bg-white rounded-lg border border-slate-200 focus-within:border-slate-400 px-2 h-9">
                  <span className="text-[11px] font-semibold text-slate-400 shrink-0">Rp</span>
                  <SafeNumericInput
                    ariaLabel="Nominal QR BCA"
                    value={qrBca}
                    formatDisplay={formatThousandsID}
                    onChange={(n) => onUpdatePaymentField('qrBca', n)}
                    className="w-full min-w-0 text-xs sm:text-sm font-bold font-mono-num text-slate-900 bg-transparent focus:outline-none text-right"
                  />
                </div>

                <MiniPhotoScanPreview
                  compact={true}
                  disabled={isScanningBca || isPreparingChannel.bca}
                  photos={bcaPhotos}
                  onRotate={(id) => void handleRotateBcaPhoto(id)}
                  onRemove={handleRemoveBcaPhoto}
                  onScanAll={() =>
                    void runBcaScanTargets(bcaPhotosRef.current.filter((p) => p.status !== 'done'))
                  }
                  onRetryOne={(photo) => void runBcaScanTargets([photo])}
                />
              </div>

              <div className="pt-2 border-t border-slate-200/70 space-y-1.5">
                {bcaOcrSource && (
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className={`px-1.5 py-0.5 rounded-md text-[9px] font-bold tracking-tight inline-flex items-center gap-1 ${
                        bcaOcrSource === 'offline'
                          ? 'bg-amber-100 text-amber-800 border border-amber-200'
                          : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                      }`}
                    >
                      {bcaOcrSource === 'offline' ? '📴 Offline OCR' : '⚡ AI Online'}
                    </span>
                  </div>
                )}
                {bcaScanError && (
                  <p className="text-[10px] text-red-600 leading-tight">{bcaScanError}</p>
                )}
                {bcaScanNotice && (
                  <p className="text-[10px] text-amber-700 leading-tight font-medium">
                    {bcaScanNotice}
                  </p>
                )}
                {hasQrDiff ? (
                  <>
                    <p className="text-[10px] font-mono-num font-semibold text-orange-700 leading-snug">
                      POS: {formatRupiah(qrBcaDretail)} • QR BCA vs POS:{' '}
                      {qrBcaDiff > 0 ? '+' : '-'}
                      {formatRupiah(Math.abs(qrBcaDiff))}
                    </p>
                    {qrBcaDiff < 0 ? (
                      <p className="text-[10px] text-orange-800 font-medium leading-snug">
                        QR BCA kurang {formatRupiah(Math.abs(qrBcaDiff))} dibanding POS.
                      </p>
                    ) : qrStockSuggestion ? (
                      <div className="rounded-lg bg-amber-50/90 border border-amber-200 p-1.5 space-y-1.5">
                        <p className="text-[10px] text-amber-950 font-medium leading-snug">
                          💡 {qrStockSuggestion.message}
                        </p>
                        {onApplyQrMissingSale && (
                          <button
                            type="button"
                            onClick={() => onApplyQrMissingSale(qrStockSuggestion)}
                            className="w-full h-7 px-2 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-bold flex items-center justify-center gap-1 cursor-pointer transition-colors"
                          >
                            <Plus className="w-3 h-3 shrink-0" />
                            <span>Tambahkan ke Penjualan</span>
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="rounded-lg bg-amber-50/90 border border-amber-200 p-1.5">
                        <p className="text-[10px] text-amber-950 font-medium leading-snug">
                          💡 QR BCA lebih +{formatRupiah(qrBcaDiff)} dibanding POS. Cek ulang
                          nominal mutasi QR BCA, struk POS, atau isi Sisa Fisik di Tab Stock
                          Tersisa untuk rekomendasi item &amp; Kuah.
                        </p>
                      </div>
                    )}
                  </>
                ) : qrBcaDretail > 0 ? (
                  <p className="text-[10px] font-mono-num font-semibold text-emerald-700 leading-snug">
                    ✓ Cocok dengan QR POS ({formatRupiah(qrBcaDretail)})
                  </p>
                ) : (
                  <p className="text-[10px] text-slate-500 leading-snug">
                    {qrBca > 0
                      ? 'Input QR BCA siap dicocokkan dengan struk POS.'
                      : 'Scan mutasi BCA atau isi nominal QR BCA.'}
                  </p>
                )}
                {(hasQrDiff || Boolean(paymentSummary.qrBcaDiffNote?.trim())) &&
                  onUpdatePaymentNote && (
                    <input
                      type="text"
                      aria-label="Catatan selisih QR BCA"
                      placeholder="Catatan selisih QR BCA..."
                      value={paymentSummary.qrBcaDiffNote ?? ''}
                      onChange={(e) => onUpdatePaymentNote('qrBcaDiffNote', e.target.value)}
                      className="w-full h-7 rounded-md border border-orange-200 bg-white px-2 text-[10px] text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-orange-400"
                    />
                  )}
              </div>
            </div>

            {/* Right Column: TikTok Go */}
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/60 flex flex-col justify-between gap-2 min-w-0">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-semibold text-slate-700 whitespace-nowrap">
                    TikTok Go
                  </span>

                  <div className="relative shrink-0" ref={tiktokDropdownRef}>
                    <input
                      ref={tiktokCamInputRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files && e.target.files.length > 0) {
                          void handleTiktokFiles(e.target.files);
                        }
                        e.target.value = '';
                      }}
                    />
                    <input
                      ref={tiktokGalleryInputRef}
                      type="file"
                      accept="image/*"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files && e.target.files.length > 0) {
                          void handleTiktokFiles(e.target.files);
                        }
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setBcaMenuOpen(false);
                        setGofoodMenuOpen(false);
                        setTiktokMenuOpen((prev) => !prev);
                      }}
                      disabled={isScanningTiktok || isPreparingChannel.tiktok}
                      className="h-6 px-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-[10px] font-semibold text-slate-700 inline-flex items-center gap-0.5 cursor-pointer shrink-0 whitespace-nowrap disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      {isScanningTiktok || isPreparingChannel.tiktok ? (
                        <>
                          <Loader2 className="w-2.5 h-2.5 animate-spin text-red-600 shrink-0" />
                          <span>{isPreparingChannel.tiktok ? 'Siapkan...' : 'Scan...'}</span>
                        </>
                      ) : (
                        <>
                          <Camera className="w-2.5 h-2.5 text-red-600 shrink-0" />
                          <span>Scan TikTok</span>
                          <ChevronDown className="w-2.5 h-2.5 text-slate-400 shrink-0" />
                        </>
                      )}
                    </button>

                    {tiktokMenuOpen && !isScanningTiktok && !isPreparingChannel.tiktok && (
                      <div className="absolute right-0 mt-1 w-36 rounded-xl bg-white border border-slate-200 shadow-lg p-1 z-50 space-y-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setTiktokMenuOpen(false);
                            tiktokCamInputRef.current?.click();
                          }}
                          className="w-full h-8 px-2 rounded-lg hover:bg-slate-50 text-left text-[11px] font-semibold text-slate-800 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <Camera className="w-3.5 h-3.5 text-red-600 shrink-0" />
                          <span>Kamera Bawaan</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setTiktokMenuOpen(false);
                            tiktokGalleryInputRef.current?.click();
                          }}
                          className="w-full h-8 px-2 rounded-lg hover:bg-slate-50 text-left text-[11px] font-semibold text-slate-800 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <ImagePlus className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                          <span>Pilih Galeri</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1 bg-white rounded-lg border border-slate-200 focus-within:border-slate-400 px-2 h-9">
                  <span className="text-[11px] font-semibold text-slate-400 shrink-0">Rp</span>
                  <SafeNumericInput
                    ariaLabel="Nominal TikTok Go"
                    value={tiktokGoNet}
                    formatDisplay={formatThousandsID}
                    onChange={(n) => onUpdatePaymentField('tiktokGo', n)}
                    className="w-full min-w-0 text-xs sm:text-sm font-bold font-mono-num text-slate-900 bg-transparent focus:outline-none text-right"
                  />
                </div>

                <MiniPhotoScanPreview
                  compact={true}
                  disabled={isScanningTiktok || isPreparingChannel.tiktok}
                  photos={tiktokPhotos}
                  onRotate={(id) => void handleRotateTiktokPhoto(id)}
                  onRemove={handleRemoveTiktokPhoto}
                  onScanAll={() =>
                    void runTiktokScanTargets(
                      tiktokPhotosRef.current.filter((p) => p.status !== 'done'),
                    )
                  }
                  onRetryOne={(photo) => void runTiktokScanTargets([photo])}
                />
              </div>

              <div className="pt-2 border-t border-slate-200/70 space-y-1">
                {tiktokOcrSource && (
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className={`px-1.5 py-0.5 rounded-md text-[9px] font-bold tracking-tight inline-flex items-center gap-1 ${
                        tiktokOcrSource === 'offline'
                          ? 'bg-amber-100 text-amber-800 border border-amber-200'
                          : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                      }`}
                    >
                      {tiktokOcrSource === 'offline' ? '📴 Offline OCR' : '⚡ AI Online'}
                    </span>
                  </div>
                )}
                {tiktokScanError && (
                  <p className="text-[10px] text-red-600 leading-tight">{tiktokScanError}</p>
                )}
                {tiktokScanNotice && (
                  <p className="text-[10px] text-amber-700 leading-tight font-medium">
                    {tiktokScanNotice}
                  </p>
                )}
                {tiktokScanAmount > 0 ? (
                  hasTiktokDiff ? (
                    <p className="text-[10px] font-mono-num font-semibold text-orange-700 leading-snug">
                      Scan TikTok: {formatRupiah(tiktokScanAmount)} (Selisih:{' '}
                      {tiktokDiff > 0 ? '+' : '-'}
                      {formatRupiah(Math.abs(tiktokDiff))})
                    </p>
                  ) : (
                    <p className="text-[10px] font-mono-num font-semibold text-emerald-700 leading-snug">
                      ✓ Cocok dengan TikTok POS ({formatRupiah(tiktokGoNet)})
                    </p>
                  )
                ) : (
                  <p className="text-[10px] text-slate-500 leading-snug">
                    {tiktokGoNet > 0
                      ? 'Nilai TikTok Go dari POS tercatat.'
                      : 'Scan laporan TikTok Go atau isi nominalnya.'}
                  </p>
                )}
                {(hasTiktokDiff || Boolean(paymentSummary.tiktokGoDiffNote?.trim())) &&
                  onUpdatePaymentNote && (
                    <input
                      type="text"
                      aria-label="Catatan selisih TikTok Go"
                      placeholder="Catatan selisih TikTok Go..."
                      value={paymentSummary.tiktokGoDiffNote ?? ''}
                      onChange={(e) => onUpdatePaymentNote('tiktokGoDiffNote', e.target.value)}
                      className="w-full h-7 rounded-md border border-orange-200 bg-white px-2 text-[10px] text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-orange-400"
                    />
                  )}
              </div>
            </div>
          </div>

          {/* Row 2: Grid 2 Columns — GoFood (left, below QR BCA) & Discount Bill (right, standalone) */}
          <div className="grid grid-cols-2 gap-3 items-stretch">
            {/* Left Column: GoFood */}
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/60 flex flex-col justify-between gap-2 min-w-0">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-semibold text-slate-700 whitespace-nowrap">
                    GoFood
                  </span>

                  <div className="relative shrink-0" ref={gofoodDropdownRef}>
                    <input
                      ref={gofoodCamInputRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files && e.target.files.length > 0) {
                          void handleGofoodFiles(e.target.files);
                        }
                        e.target.value = '';
                      }}
                    />
                    <input
                      ref={gofoodGalleryInputRef}
                      type="file"
                      accept="image/*"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files && e.target.files.length > 0) {
                          void handleGofoodFiles(e.target.files);
                        }
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setBcaMenuOpen(false);
                        setTiktokMenuOpen(false);
                        setGofoodMenuOpen((prev) => !prev);
                      }}
                      disabled={isScanningGofood || isPreparingChannel.gofood}
                      className="h-6 px-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-[10px] font-semibold text-slate-700 inline-flex items-center gap-0.5 cursor-pointer shrink-0 whitespace-nowrap disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      {isScanningGofood || isPreparingChannel.gofood ? (
                        <>
                          <Loader2 className="w-2.5 h-2.5 animate-spin text-red-600 shrink-0" />
                          <span>{isPreparingChannel.gofood ? 'Siapkan...' : 'Scan...'}</span>
                        </>
                      ) : (
                        <>
                          <Camera className="w-2.5 h-2.5 text-red-600 shrink-0" />
                          <span>Scan GoFood</span>
                          <ChevronDown className="w-2.5 h-2.5 text-slate-400 shrink-0" />
                        </>
                      )}
                    </button>

                    {gofoodMenuOpen && !isScanningGofood && !isPreparingChannel.gofood && (
                      <div className="absolute right-0 mt-1 w-36 rounded-xl bg-white border border-slate-200 shadow-lg p-1 z-50 space-y-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setGofoodMenuOpen(false);
                            gofoodCamInputRef.current?.click();
                          }}
                          className="w-full h-8 px-2 rounded-lg hover:bg-slate-50 text-left text-[11px] font-semibold text-slate-800 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <Camera className="w-3.5 h-3.5 text-red-600 shrink-0" />
                          <span>Kamera Bawaan</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setGofoodMenuOpen(false);
                            gofoodGalleryInputRef.current?.click();
                          }}
                          className="w-full h-8 px-2 rounded-lg hover:bg-slate-50 text-left text-[11px] font-semibold text-slate-800 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <ImagePlus className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                          <span>Pilih Galeri</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1 bg-white rounded-lg border border-slate-200 focus-within:border-slate-400 px-2 h-9">
                  <span className="text-[11px] font-semibold text-slate-400 shrink-0">Rp</span>
                  <SafeNumericInput
                    ariaLabel="Nominal GoFood"
                    value={gofood}
                    formatDisplay={formatThousandsID}
                    onChange={(n) => onUpdatePaymentField('gofood', n)}
                    className="w-full min-w-0 text-xs sm:text-sm font-bold font-mono-num text-slate-900 bg-transparent focus:outline-none text-right"
                  />
                </div>

                <MiniPhotoScanPreview
                  compact={true}
                  disabled={isScanningGofood || isPreparingChannel.gofood}
                  photos={gofoodPhotos}
                  onRotate={(id) => void handleRotateGofoodPhoto(id)}
                  onRemove={handleRemoveGofoodPhoto}
                  onScanAll={() =>
                    void runGofoodScanTargets(
                      gofoodPhotosRef.current.filter((p) => p.status !== 'done'),
                    )
                  }
                  onRetryOne={(photo) => void runGofoodScanTargets([photo])}
                />
              </div>

              <div className="pt-2 border-t border-slate-200/70 space-y-1">
                {gofoodOcrSource && (
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className={`px-1.5 py-0.5 rounded-md text-[9px] font-bold tracking-tight inline-flex items-center gap-1 ${
                        gofoodOcrSource === 'offline'
                          ? 'bg-amber-100 text-amber-800 border border-amber-200'
                          : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                      }`}
                    >
                      {gofoodOcrSource === 'offline' ? '📴 Offline OCR' : '⚡ AI Online'}
                    </span>
                  </div>
                )}
                {gofoodScanError && (
                  <p className="text-[10px] text-red-600 leading-tight">{gofoodScanError}</p>
                )}
                {gofoodScanNotice && (
                  <p className="text-[10px] text-amber-700 leading-tight font-medium">
                    {gofoodScanNotice}
                  </p>
                )}
                {hasGofoodDiff ? (
                  <p className="text-[10px] font-mono-num font-semibold text-orange-700 leading-snug">
                    GoFood POS: {formatRupiah(posGofood)} (Selisih:{' '}
                    {gofoodDiff > 0 ? '+' : '-'}
                    {formatRupiah(Math.abs(gofoodDiff))})
                  </p>
                ) : posGofood > 0 ? (
                  <p className="text-[10px] font-mono-num font-semibold text-emerald-700 leading-snug">
                    ✓ Cocok dengan GoFood POS ({formatRupiah(posGofood)})
                  </p>
                ) : (
                  <p className="text-[10px] text-slate-500 leading-snug">
                    {gofood > 0
                      ? 'Input GoFood siap dicocokkan dengan POS.'
                      : 'Scan GoBiz / isi nominal GoFood.'}
                  </p>
                )}
              </div>
            </div>

            {/* Right Column: Standalone Discount Bill */}
            <div className="p-2.5 rounded-xl bg-orange-50/75 border border-orange-200/70 flex flex-col justify-between gap-2 min-w-0">
              <div className="space-y-1.5">
                <label
                  htmlFor="input-discount-bill"
                  className="text-[11px] font-semibold text-orange-900 whitespace-nowrap block"
                >
                  Discount Bill
                </label>
                <div className="flex items-center gap-1 bg-white rounded-lg border border-orange-200 focus-within:border-orange-400 px-2 h-9">
                  <span className="text-[11px] font-semibold text-orange-400 shrink-0">Rp</span>
                  <SafeNumericInput
                    id="input-discount-bill"
                    ariaLabel="Nominal Discount Bill"
                    value={discountBill}
                    formatDisplay={formatThousandsID}
                    onChange={(n) => onUpdatePaymentField('tiktokGoDiscount', n)}
                    className="w-full min-w-0 text-xs sm:text-sm font-bold font-mono-num text-orange-700 bg-transparent focus:outline-none text-right"
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-orange-200/60">
                <p className="text-[10px] text-orange-900/75 leading-snug">
                  {discountBill > 0
                    ? grossSales > 0 && netOmset === grossSales
                      ? `Tercatat ${formatRupiah(discountBill)} di struk (tidak mengurangi Omset Bersih).`
                      : `Mengurangi Total Omset sebesar ${formatRupiah(discountBill)}.`
                    : 'Potongan diskon merchant & platform.'}
                </p>
              </div>
            </div>
          </div>

          {/* Row 3: Grid 2 Columns — Cash Out (left) & Cash In (right) */}
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3 items-stretch">
            {/* Cash Out */}
            <div className="p-2.5 rounded-xl bg-red-50/75 border border-red-200/60 flex flex-col justify-between gap-1.5 min-w-0">
              <span className="text-[11px] font-semibold text-red-800 whitespace-nowrap block">
                Cash Out
              </span>
              <div className="flex items-center gap-1 bg-white rounded-lg border border-red-200 px-2 h-9">
                <span className="text-[11px] font-semibold text-red-400 shrink-0">Rp</span>
                <SafeNumericInput
                  ariaLabel="Nominal Cash Out"
                  value={cashOut}
                  formatDisplay={formatThousandsID}
                  onChange={(n) => onUpdatePaymentField('cashOut', n)}
                  className="w-full min-w-0 text-xs sm:text-sm font-bold font-mono-num text-red-700 bg-transparent focus:outline-none text-right"
                />
              </div>
              {(cashOut > 0 || Boolean(paymentSummary.cashOutNote?.trim())) &&
                (onUpdatePaymentNote ? (
                  <input
                    type="text"
                    value={paymentSummary.cashOutNote ?? ''}
                    onChange={(e) => onUpdatePaymentNote('cashOutNote', e.target.value)}
                    placeholder="Keterangan (misal: gaji)..."
                    aria-label="Keterangan Cash Out"
                    className="w-full h-7 rounded-md border border-red-200/80 bg-white px-2 text-[10px] text-red-900 placeholder:text-red-400 focus:outline-none focus:border-red-400"
                  />
                ) : paymentSummary.cashOutNote?.trim() ? (
                  <p className="text-[10px] text-red-800/90 leading-snug break-words">
                    Ket: {paymentSummary.cashOutNote.trim()}
                  </p>
                ) : null)}
            </div>

            {/* Cash In */}
            <div className="p-2.5 rounded-xl bg-sky-50/80 border border-sky-200/70 flex flex-col justify-between gap-1.5 min-w-0">
              <span className="text-[11px] font-semibold text-sky-800 whitespace-nowrap block">
                Cash In
              </span>
              <div className="flex items-center gap-1 bg-white rounded-lg border border-sky-200 px-2 h-9">
                <span className="text-[11px] font-semibold text-sky-400 shrink-0">Rp</span>
                <SafeNumericInput
                  ariaLabel="Nominal Cash In"
                  value={cashIn}
                  formatDisplay={formatThousandsID}
                  onChange={(n) => onUpdatePaymentField('cashIn', n)}
                  className="w-full min-w-0 text-xs sm:text-sm font-bold font-mono-num text-sky-700 bg-transparent focus:outline-none text-right"
                />
              </div>
            </div>
          </div>

          {/* Row 4: Full-width Cash (Emerald Green or Red when negative) */}
          <div
            className={`p-3 rounded-xl border space-y-1 ${
              expectedCash < 0
                ? 'bg-red-50 border-red-200/70 text-red-950'
                : 'bg-emerald-50 border-emerald-200/70 text-emerald-950'
            }`}
          >
            <span
              className={`text-[11px] font-semibold block ${
                expectedCash < 0 ? 'text-red-800' : 'text-emerald-800'
              }`}
            >
              Cash
            </span>
            <span
              className={`text-xl font-extrabold font-mono-num mt-0.5 block ${
                expectedCash < 0 ? 'text-red-700' : 'text-emerald-700'
              }`}
            >
              {formatRupiah(expectedCash)}
            </span>
            {(cashOut > 0 || cashIn > 0) && (
              <p
                className={`text-[10px] font-mono-num leading-snug ${
                  expectedCash < 0 ? 'text-red-800/85' : 'text-emerald-800/85'
                }`}
              >
                CASH POS {formatRupiah(metrics.netOmset - metrics.totalNonTunai)}
                {cashOut > 0 ? ` - Cash Out ${formatRupiah(cashOut)}` : ''}
                {cashIn > 0 ? ` + Cash In ${formatRupiah(cashIn)}` : ''}
              </p>
            )}
            {!hasQrDiff && negativeStockVariances.length > 0 && (
              <p
                className={`text-[10px] leading-snug pt-0.5 ${
                  expectedCash < 0 ? 'text-red-900/90' : 'text-emerald-900/90'
                }`}
              >
                💡 {qrBcaDretail > 0 ? 'QR BCA pas — ' : ''}kemungkinan kurang input tunai:{' '}
                <strong className="font-mono-num">
                  {negativeStockVariances.map((v) => v.label).join(', ')}
                </strong>
              </p>
            )}
          </div>

          {/* Row 5: Cash Fisik / Hitungan Manual & Live Comparison */}
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/60 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="input-manual-cash"
                className="text-[11px] font-semibold text-slate-700 whitespace-nowrap"
              >
                Cash Fisik / Hitungan Manual
              </label>
              {hasPrintedCash && onUpdateManualCash && (
                <button
                  type="button"
                  onClick={() => onUpdateManualCash(null)}
                  className="text-[10px] font-semibold text-slate-400 hover:text-red-600 cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>

            <div className="flex items-center gap-1 bg-white rounded-lg border border-slate-200 focus-within:border-slate-400 px-2.5 h-9">
              <span className="text-[11px] font-semibold text-slate-400 shrink-0">Rp</span>
              <SafeNumericInput
                id="input-manual-cash"
                ariaLabel="Cash Fisik / Hitungan Manual"
                placeholder="Isi jumlah cash fisik..."
                nullable={true}
                isEmpty={!hasPrintedCash}
                value={hasPrintedCash ? printedCash : 0}
                formatDisplay={formatThousandsID}
                onChange={(n) => onUpdateManualCash?.(n)}
                onClearNullable={() => onUpdateManualCash?.(null)}
                className="w-full min-w-0 text-xs sm:text-sm font-bold font-mono-num text-slate-900 placeholder:font-normal placeholder:text-slate-400 bg-transparent focus:outline-none text-right"
              />
            </div>

            {!hasPrintedCash ? (
              <p className="text-[10px] text-slate-500 leading-snug">
                Isi Cash manual untuk cek kecocokan dengan Omset Bersih
              </p>
            ) : isCashMatch ? (
              <div className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-100 text-emerald-800 text-[11px] font-bold font-mono-num leading-none">
                <span>✓ Pas dengan Omset Bersih ({formatRupiah(netOmset)})</span>
              </div>
            ) : (
              <div
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold font-mono-num leading-none ${
                  cashDiff < 0
                    ? 'bg-red-100 text-red-800'
                    : 'bg-orange-100 text-orange-800'
                }`}
              >
                <span>
                  Selisih Omset Bersih: {cashDiff > 0 ? '+' : '-'}
                  {formatRupiah(Math.abs(cashDiff))}
                </span>
              </div>
            )}
          </div>
        </section>

        {/* 3. TABEL ITEM RINGKAS + FOOTNOTE MIX + STATUS SELISIH */}
        <section className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-3.5 sm:p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2 lg:hidden">
            <span className="text-xs font-bold text-slate-800">Rincian Tabel Stok</span>
            <button
              type="button"
              onClick={() => setMobileTableOpen((prev) => !prev)}
              aria-expanded={mobileTableOpen}
              className="h-8 px-2.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer"
            >
              <span>{mobileTableOpen ? 'Tutup Tabel' : 'Lihat Tabel'}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform duration-200 ${
                  mobileTableOpen ? 'rotate-180' : ''
                }`}
              />
            </button>
          </div>
          <div className={mobileTableOpen ? 'block' : 'hidden lg:block'}>
          <table className="w-full table-fixed text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-1.5 text-left font-semibold">Item</th>
                <th className="py-1.5 w-11 text-right font-semibold">Lama</th>
                <th className="py-1.5 w-11 text-right font-semibold">Pakai</th>
                <th className="py-1.5 w-11 text-right font-semibold">Sisa</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {CIMOL_CATEGORIES.filter((cat) => cat.key !== 'kuah').map((cat) => {
                const avail = availableStock[cat.key];
                const usedVal = effectiveSales[cat.key];
                let dryHint = '';
                if (
                  cat.key === 'bojot' ||
                  cat.key === 'mozza' ||
                  cat.key === 'ayam' ||
                  cat.key === 'beef'
                ) {
                  const reg = calcSizeUnits(salesBreakdown[cat.key]);
                  const kv = normalizedKuah[cat.key];
                  const mv = mixContrib[cat.key];
                  if (kv > 0 || mv > 0) {
                    const parts = [`Reg ${reg}`];
                    if (mv > 0) parts.push(`Mix +${mv}`);
                    if (kv > 0) parts.push(`Kuah +${kv}`);
                    dryHint = parts.join(' • ');
                  }
                }
                return (
                  <tr key={cat.key}>
                    <td className="py-1.5 pr-1 font-medium text-slate-800 leading-tight">
                      <span>{cat.name}</span>
                      {dryHint && (
                        <span className="block text-[10px] font-normal text-slate-500 font-mono-num">
                          {dryHint}
                        </span>
                      )}
                    </td>
                    <td className="py-1.5 w-11 text-right font-mono-num text-slate-600">
                      {oldStock[cat.key]}
                    </td>
                    <td className="py-1.5 w-11 text-right font-mono-num text-slate-900 font-semibold">
                      {usedVal}
                    </td>
                    <td
                      className={`py-1.5 w-11 text-right font-mono-num ${
                        avail === 0 ? 'text-slate-400' : 'text-slate-900 font-bold'
                      }`}
                    >
                      {avail}
                    </td>
                  </tr>
                );
              })}

              {/* Highlighted Packaging Rows */}
              <tr className="bg-slate-50 font-semibold">
                <td className="py-1.5 pl-1.5 pr-1 text-slate-800 rounded-l-md">Paper Bag</td>
                <td className="py-1.5 w-11 text-right font-mono-num text-slate-600">
                  {paperBag.old}
                </td>
                <td className="py-1.5 w-11 text-right font-mono-num text-slate-900">
                  {paperBag.used}
                </td>
                <td
                  className={`py-1.5 w-11 pr-1.5 text-right font-mono-num rounded-r-md ${
                    paperBag.available === 0 ? 'text-slate-400' : 'text-slate-900 font-bold'
                  }`}
                >
                  {paperBag.available}
                </td>
              </tr>

              {KUAH_PACKAGING_ITEMS.map((kpMeta) => {
                const kp = kuahPackaging[kpMeta.key];
                return (
                  <tr key={kpMeta.key} className="bg-slate-50/70">
                    <td className="py-1.5 pl-1.5 pr-1 font-medium text-slate-700 leading-tight">
                      <span>{kpMeta.name}</span>
                      {kpMeta.key === 'paperBowl' &&
                        (kuahSummary ||
                          (effectiveSales.kuah > 0
                            ? `Cimol Kuah ${effectiveSales.kuah}`
                            : '')) && (
                          <span className="block text-[10px] font-normal text-slate-500 font-mono-num">
                            {kuahSummary || `Cimol Kuah ${effectiveSales.kuah}`}
                          </span>
                        )}
                    </td>
                    <td className="py-1.5 w-11 text-right font-mono-num text-slate-600">
                      {kp.old}
                    </td>
                    <td className="py-1.5 w-11 text-right font-mono-num text-slate-900 font-semibold">
                      {kp.used}
                    </td>
                    <td
                      className={`py-1.5 w-11 pr-1.5 text-right font-mono-num ${
                        kp.available === 0 ? 'text-slate-400' : 'text-slate-900 font-bold'
                      }`}
                    >
                      {kp.available}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {/* 1-line Mix footnote right below packaging rows */}
          {hasAnyMixSales(mixSales) && mixSales && (
            <p className="text-xs font-mono-num text-slate-600 px-1 pt-2 leading-snug">
              Mix Terjual: <strong>{calcMixPortions(mixSales)} porsi</strong> (
              {calcMixUnits(mixSales)} stok)
              {formatMixVariantsSummary(mixSales)
                ? ` — ${formatMixVariantsSummary(mixSales)}`
                : ''}
            </p>
          )}
          </div>

          {/* Status Selisih */}
          {varianceItems.length === 0 ? (
            <div className="rounded-xl bg-emerald-50 px-3 py-2 flex items-center gap-2 text-xs text-emerald-800">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span className="font-semibold">✓ Selisih: 0 (Stok Pas)</span>
            </div>
          ) : (
            <div
              role="alert"
              className="rounded-xl bg-red-50 px-3 py-2 space-y-0.5 text-xs text-red-900"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold text-red-900">
                  <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                  <span>Selisih Stok</span>
                </span>
                <span className="font-mono-num font-bold text-red-700 shrink-0">
                  {totalReadyDiff === 0
                    ? 'Ada selisih'
                    : totalReadyDiff > 0
                      ? `+${totalReadyDiff}`
                      : `${totalReadyDiff}`}
                </span>
              </div>
              <p className="text-[11px] font-mono-num text-red-800 leading-snug">
                {varianceItems.map((item) => item.label).join(', ')}
              </p>
            </div>
          )}
        </section>
      </aside>

      {/* Modal Pop-up Atur Harga Menu */}
      {priceModalOpen && (() => {
        const hiddenKeys = new Set(draftPrices.hiddenPriceKeys ?? []);
        const besarRows = PAPER_BAG_CATEGORIES.map((key) => ({
          rowKey: `besar:${key}`,
          catKey: key,
          label: `${CIMOL_CATEGORIES.find((c) => c.key === key)!.name} Besar`,
        })).filter((r) => !hiddenKeys.has(r.rowKey));

        const kecilRows = PAPER_BAG_CATEGORIES.map((key) => ({
          rowKey: `kecil:${key}`,
          catKey: key,
          label: `${CIMOL_CATEGORIES.find((c) => c.key === key)!.name} Kecil`,
        })).filter((r) => !hiddenKeys.has(r.rowKey));

        const otherBuiltinRows = (
          [
            {
              rowKey: 'kuah',
              key: 'kuah' as const,
              label: 'Kuah',
              sublabel: `Referensi Paper Bowl (Kuah): ${formatRupiah(PAPER_BOWL_REFERENCE_PRICE)}`,
            },
            {
              rowKey: 'mixBojotMozza',
              key: 'mixBojotMozza' as const,
              label: 'Mix Bojot Mozza',
              sublabel: 'Berlaku untuk varian Mix mengandung Bojot',
            },
            {
              rowKey: 'mixAyamBeef',
              key: 'mixAyamBeef' as const,
              label: 'Mix Ayam Beef',
              sublabel: 'Berlaku untuk varian Mix non-Bojot',
            },
            {
              rowKey: 'frozen',
              key: 'frozen' as const,
              label: 'Cimol Frozen',
            },
            {
              rowKey: 'airMineral',
              key: 'airMineral' as const,
              label: 'Air Mineral 600 ML',
            },
          ] as Array<{
            rowKey: string;
            key: 'kuah' | 'mixBojotMozza' | 'mixAyamBeef' | 'frozen' | 'airMineral';
            label: string;
            sublabel?: string;
          }>
        ).filter((r) => !hiddenKeys.has(r.rowKey));

        const customRows = draftPrices.customMenus ?? [];

        const renderEditablePriceRow = (params: {
          rowKey: string;
          label: string;
          sublabel?: string;
          value: number;
          onChangeValue: (nextVal: number) => void;
        }) => {
          const isConfirming = confirmDeleteKey === params.rowKey;
          return (
            <div key={params.rowKey} className="py-2">
              <AnimatePresence mode="wait" initial={false}>
                {isConfirming ? (
                  <motion.div
                    key="confirm-delete"
                    initial={{opacity: 0, y: -4}}
                    animate={{opacity: 1, y: 0}}
                    exit={{opacity: 0, y: -4}}
                    transition={{duration: 0.16, ease: 'easeOut'}}
                    className="flex items-center justify-between gap-2 bg-red-50/90 border border-red-200 rounded-lg px-2.5 py-1.5"
                  >
                    <span className="text-xs font-semibold text-red-900">
                      Yakin mau hapus?
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleConfirmDeletePriceRow(params.rowKey)}
                        className="h-7 px-2.5 rounded-md bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer"
                      >
                        Ya
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteKey(null)}
                        className="h-7 px-2.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                      >
                        Batal
                      </button>
                    </div>
                  </motion.div>
                ) : (
                  <motion.div
                    key="normal-row"
                    initial={{opacity: 0}}
                    animate={{opacity: 1}}
                    exit={{opacity: 0}}
                    transition={{duration: 0.12}}
                    className="flex items-center justify-between gap-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="text-xs sm:text-sm font-semibold text-slate-800 block truncate">
                        {params.label}
                      </span>
                      {params.sublabel && (
                        <span className="text-[10px] text-slate-500 block leading-tight mt-0.5">
                          {params.sublabel}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <div className="flex items-center gap-1 bg-white rounded-lg border border-slate-200 px-2 h-8 w-28">
                        <span className="text-[11px] text-slate-400">Rp</span>
                        <SafeNumericInput
                          ariaLabel={`Harga ${params.label}`}
                          value={params.value}
                          formatDisplay={formatThousandsID}
                          onChange={params.onChangeValue}
                          className="w-full text-xs font-bold font-mono-num text-right text-slate-900 focus:outline-none"
                        />
                      </div>

                      {isPriceEditMode && (
                        <button
                          type="button"
                          onClick={() => {
                            setAddMenuOpen(false);
                            setConfirmDeleteKey(params.rowKey);
                          }}
                          aria-label={`Hapus ${params.label}`}
                          title={`Hapus ${params.label}`}
                          className="w-7 h-7 rounded-lg bg-red-50 hover:bg-red-100 text-red-600 flex items-center justify-center cursor-pointer transition-colors shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          );
        };

        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="modal-atur-harga-title"
          >
            <div className="w-full max-w-md max-h-[88vh] flex flex-col rounded-2xl bg-white shadow-xl overflow-hidden">
              <div className="px-4 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
                <h3
                  id="modal-atur-harga-title"
                  className="text-base font-bold text-slate-900"
                >
                  Atur Harga Menu
                </h3>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setIsPriceEditMode((prev) => !prev);
                      setAddMenuOpen(false);
                      setConfirmDeleteKey(null);
                    }}
                    className={`h-8 px-2.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                      isPriceEditMode
                        ? 'bg-red-50 text-red-700 border border-red-200'
                        : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                    }`}
                  >
                    {isPriceEditMode ? 'Selesai' : 'Edit'}
                  </button>
                  <button
                    type="button"
                    onClick={closePriceModal}
                    aria-label="Tutup modal harga"
                    className="w-8 h-8 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-500 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="p-4 overflow-y-auto space-y-4">
                {/* Inline Mode Edit Controls at the VERY TOP */}
                <AnimatePresence initial={false}>
                  {isPriceEditMode && (
                    <motion.div
                      key="edit-top-bar"
                      initial={{opacity: 0, height: 0, y: -6}}
                      animate={{opacity: 1, height: 'auto', y: 0}}
                      exit={{opacity: 0, height: 0, y: -6}}
                      transition={{duration: 0.18, ease: 'easeOut'}}
                      className="overflow-hidden space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteKey(null);
                            setAddMenuOpen((prev) => !prev);
                          }}
                          className="flex-1 h-9 px-3 rounded-xl border border-dashed border-red-300 bg-red-50/70 hover:bg-red-50 text-red-700 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>+ Tambah Menu</span>
                        </button>

                        {(draftPrices.hiddenPriceKeys?.length ?? 0) > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setDraftPrices((prev) => ({
                                ...prev,
                                hiddenPriceKeys: [],
                              }))
                            }
                            className="h-9 px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-[11px] font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
                          >
                            Tampilkan Semua
                          </button>
                        )}
                      </div>

                      <AnimatePresence initial={false}>
                        {addMenuOpen && (
                          <motion.div
                            key="inline-add-menu-form"
                            initial={{opacity: 0, height: 0, y: -6}}
                            animate={{opacity: 1, height: 'auto', y: 0}}
                            exit={{opacity: 0, height: 0, y: -6}}
                            transition={{duration: 0.18, ease: 'easeOut'}}
                            className="overflow-hidden"
                          >
                            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2.5">
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <div>
                                  <label
                                    htmlFor="new-custom-menu-name"
                                    className="text-[11px] font-semibold text-slate-600 block mb-1"
                                  >
                                    Nama Menu
                                  </label>
                                  <input
                                    id="new-custom-menu-name"
                                    type="text"
                                    placeholder="Misal: Cimol Spesial"
                                    value={newMenuName}
                                    onChange={(e) => setNewMenuName(e.target.value)}
                                    className="w-full h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-900 focus:outline-none focus:border-red-500"
                                  />
                                </div>
                                <div>
                                  <label
                                    htmlFor="new-custom-menu-price"
                                    className="text-[11px] font-semibold text-slate-600 block mb-1"
                                  >
                                    Harga (Rp)
                                  </label>
                                  <div className="flex items-center gap-1 bg-white rounded-lg border border-slate-200 px-2.5 h-9 focus-within:border-red-500">
                                    <span className="text-[11px] text-slate-400">Rp</span>
                                    <input
                                      id="new-custom-menu-price"
                                      type="text"
                                      inputMode="numeric"
                                      pattern="[0-9]*"
                                      placeholder="15000"
                                      value={newMenuPrice}
                                      onChange={(e) => {
                                        const digits = e.target.value.replace(/[^0-9]/g, '');
                                        setNewMenuPrice(
                                          digits ? String(parseInt(digits, 10) || 0) : '',
                                        );
                                      }}
                                      className="w-full text-xs font-bold font-mono-num text-right text-slate-900 focus:outline-none"
                                    />
                                  </div>
                                </div>
                              </div>
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAddMenuOpen(false);
                                    setNewMenuName('');
                                    setNewMenuPrice('');
                                  }}
                                  className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
                                >
                                  Batal
                                </button>
                                <button
                                  type="button"
                                  onClick={handleAddCustomMenu}
                                  disabled={!newMenuName.trim()}
                                  className="h-8 px-3.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                                >
                                  Tambah
                                </button>
                              </div>
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Porsi Besar (otomatis mengisi Kecil = setengahnya) */}
                {besarRows.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-bold uppercase tracking-wide text-slate-500">
                        Porsi Besar
                      </p>
                      <span className="text-[10px] text-slate-400">
                        Otomatis atur Porsi Kecil = 50%
                      </span>
                    </div>
                    <div className="divide-y divide-slate-100 rounded-xl bg-slate-50 px-3">
                      {besarRows.map((row) =>
                        renderEditablePriceRow({
                          rowKey: row.rowKey,
                          label: row.label,
                          value: draftPrices[row.catKey].besar,
                          onChangeValue: (nextBesar) =>
                            setDraftPrices((prev) => ({
                              ...prev,
                              [row.catKey]: {
                                besar: nextBesar,
                                kecil: Math.round(nextBesar / 2),
                              },
                            })),
                        }),
                      )}
                    </div>
                  </div>
                )}

                {/* Porsi Kecil */}
                {kecilRows.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-bold uppercase tracking-wide text-slate-500">
                      Porsi Kecil
                    </p>
                    <div className="divide-y divide-slate-100 rounded-xl bg-slate-50 px-3">
                      {kecilRows.map((row) =>
                        renderEditablePriceRow({
                          rowKey: row.rowKey,
                          label: row.label,
                          value: draftPrices[row.catKey].kecil,
                          onChangeValue: (nextKecil) =>
                            setDraftPrices((prev) => ({
                              ...prev,
                              [row.catKey]: {...prev[row.catKey], kecil: nextKecil},
                            })),
                        }),
                      )}
                    </div>
                  </div>
                )}

                {/* Menu Lainnya & Varian Mix (Tanpa Bundling Ngeju Beef) */}
                {(otherBuiltinRows.length > 0 || customRows.length > 0) && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-bold uppercase tracking-wide text-slate-500">
                      Menu Lainnya &amp; Varian Mix
                    </p>
                    <div className="divide-y divide-slate-100 rounded-xl bg-slate-50 px-3">
                      {otherBuiltinRows.map((row) =>
                        renderEditablePriceRow({
                          rowKey: row.rowKey,
                          label: row.label,
                          sublabel: row.sublabel,
                          value: draftPrices[row.key],
                          onChangeValue: (nextVal) =>
                            setDraftPrices((prev) => ({
                              ...prev,
                              [row.key]: nextVal,
                            })),
                        }),
                      )}
                      {customRows.map((cItem) =>
                        renderEditablePriceRow({
                          rowKey: `custom:${cItem.id}`,
                          label: cItem.name,
                          sublabel: 'Menu Tambahan',
                          value: cItem.price,
                          onChangeValue: (nextVal) =>
                            setDraftPrices((prev) => ({
                              ...prev,
                              customMenus: (prev.customMenus ?? []).map((entry) =>
                                entry.id === cItem.id ? {...entry, price: nextVal} : entry,
                              ),
                            })),
                        }),
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="px-4 py-3 border-t border-slate-100 grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={closePriceModal}
                  className="h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleSavePrices}
                  className="h-10 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold cursor-pointer"
                >
                  Simpan Harga
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </>
  );
}
