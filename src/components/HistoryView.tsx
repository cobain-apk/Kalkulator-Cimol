import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  FileText,
  History,
  ImagePlus,
  Loader2,
  Printer,
  RotateCcw,
  Trash2,
  Upload,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  CIMOL_CATEGORIES,
  KUAH_PACKAGING_ITEMS,
  calcMixPortions,
  calcMixUnits,
  calcSoRoughOmsetFromBreakdown,
  calcTotalOmsetFromBreakdown,
  computePaymentMetrics,
  formatDateTimeID,
  formatIsoDateShortID,
  formatKuahVariantsSummary,
  formatMixVariantsSummary,
  formatReturSummaryText,
  formatRupiah,
  getReturSummaryItems,
  getVarianceItems,
  hasAnyMixSales,
  hasAnyReturStock,
  normalizePortionPrices,
} from '../constants/categories';
import {
  buildSessionBackupText,
  parseTxtBackupAsync,
} from '../constants/backupTxt';
import {
  buildRecordFromImportedSoImage,
  enforceImportedSoPayloadMath,
  type ImportedSoImagePayload,
} from '../constants/stockOpname';
import {copyTextReliable} from '../utils/clipboard';
import {ObjectUrlPool} from '../utils/Optimize';
import {useModalBehavior} from '../hooks/useModalBehavior';
import type {
  ActiveSessionBackupData,
  CalculationRecord,
  CategoryStock,
  KuahPackagingStocks,
  PortionPrices,
} from '../types/cimol';

interface HistoryViewProps {
  records: CalculationRecord[];
  activeSessionData: ActiveSessionBackupData;
  onDeleteRecord: (id: string) => void;
  onLoadFullSession: (record: CalculationRecord) => void;
  onUseAsOldStock: (
    stock: CategoryStock,
    paperBagAvailable?: number,
    kuahPackaging?: KuahPackagingStocks,
  ) => void;
  onOpenStockOpname: (id: string) => void;
  onImportRestore: (result: {
    prices?: PortionPrices;
    activeSession?: Partial<ActiveSessionBackupData>;
    records: CalculationRecord[];
    prependDirect?: boolean;
  }) => void;
  onStartNew: () => void;
  importTrigger?: number;
}

export function HistoryView({
  records,
  activeSessionData,
  onDeleteRecord,
  onLoadFullSession,
  onUseAsOldStock,
  onOpenStockOpname,
  onImportRestore,
  onStartNew,
  importTrigger,
}: HistoryViewProps) {
  const importFileInputRef = useRef<HTMLInputElement | null>(null);
  const importSoImageInputRef = useRef<HTMLInputElement | null>(null);
  const manualCopyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const importToastTimerRef = useRef<number | null>(null);
  const importActionLockRef = useRef<boolean>(false);
  const copyActionLockRef = useRef<boolean>(false);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [rawTextOpenIds, setRawTextOpenIds] = useState<Record<string, boolean>>({});
  const [deleteTarget, setDeleteTarget] = useState<{
    id: string;
    dateDisplay: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [manualCopyData, setManualCopyData] = useState<{
    dateDisplay: string;
    text: string;
  } | null>(null);

  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importPasteText, setImportPasteText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [importToast, setImportToast] = useState<string | null>(null);
  const [isImportingSoImage, setIsImportingSoImage] = useState(false);
  const [isPreparingSoImage, setIsPreparingSoImage] = useState(false);
  const [isRestoringData, setIsRestoringData] = useState(false);
  const [selectedSoImage, setSelectedSoImage] = useState<File | null>(null);
  const [soImagePreviewUrl, setSoImagePreviewUrl] = useState<string | null>(null);
  const [soImagePreviewName, setSoImagePreviewName] = useState('');
  const [soImageZoomOpen, setSoImageZoomOpen] = useState(false);
  const previewUrlPoolRef = useRef<ObjectUrlPool | null>(null);
  if (previewUrlPoolRef.current === null) {
    previewUrlPoolRef.current = new ObjectUrlPool();
  }
  const isImportBusy = isImportingSoImage || isPreparingSoImage || isRestoringData;

  const clearSoImagePreview = useCallback(() => {
    setSelectedSoImage(null);
    setSoImageZoomOpen(false);
    previewUrlPoolRef.current?.revoke('so-preview');
    setSoImagePreviewUrl(null);
    setSoImagePreviewName('');
  }, []);

  const prevImportTriggerRef = useRef(importTrigger);
  useEffect(() => {
    if (
      importTrigger !== undefined &&
      importTrigger > 0 &&
      importTrigger !== prevImportTriggerRef.current
    ) {
      prevImportTriggerRef.current = importTrigger;
      setImportError(null);
      clearSoImagePreview();
      setImportModalOpen(true);
    }
  }, [importTrigger, clearSoImagePreview]);

  const closeImportModal = useCallback(() => {
    if (isImportBusy) return;
    clearSoImagePreview();
    setImportModalOpen(false);
  }, [clearSoImagePreview, isImportBusy]);

  const {
    keyboardInset: importKeyboardInset,
    maxSheetHeight: importMaxSheetHeight,
  } = useModalBehavior(importModalOpen, closeImportModal, !isImportBusy);

  const {
    keyboardInset: manualCopyKeyboardInset,
    maxSheetHeight: manualCopyMaxSheetHeight,
  } = useModalBehavior(Boolean(manualCopyData), () => setManualCopyData(null));

  const {maxSheetHeight: deleteMaxSheetHeight} = useModalBehavior(
    Boolean(deleteTarget),
    () => setDeleteTarget(null),
  );

  useEffect(() => {
    return () => {
      previewUrlPoolRef.current?.revokeAll();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (importToastTimerRef.current !== null) {
        window.clearTimeout(importToastTimerRef.current);
      }
    };
  }, []);

  const showImportToast = useCallback((message: string, durationMs = 4000) => {
    setImportToast(message);
    if (importToastTimerRef.current !== null) {
      window.clearTimeout(importToastTimerRef.current);
    }
    importToastTimerRef.current = window.setTimeout(() => {
      setImportToast(null);
      importToastTimerRef.current = null;
    }, durationMs);
  }, []);

  const toggleExpanded = useCallback((id: string) => {
    setExpandedIds((prev) => ({...prev, [id]: !prev[id]}));
  }, []);

  const toggleRawText = useCallback((id: string) => {
    setRawTextOpenIds((prev) => ({...prev, [id]: !prev[id]}));
  }, []);

  const handleImportFileSelect = async (file?: File) => {
    if (!file || importActionLockRef.current || isImportBusy) return;
    importActionLockRef.current = true;
    setImportError(null);
    try {
      const text = await file.text();
      setImportPasteText(text);
    } catch {
      setImportError('Gagal membaca file .txt yang dipilih.');
    } finally {
      importActionLockRef.current = false;
    }
  };

  const handleImportSoImageSelect = async (file?: File) => {
    if (!file || importActionLockRef.current || isImportBusy) return;
    setImportError(null);

    const isLikelyImage =
      file.type.startsWith('image/') ||
      /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i.test(file.name) ||
      file.type === '';
    if (!isLikelyImage) {
      setImportError('Pilih file gambar laporan Stock Opname (JPG/PNG).');
      return;
    }

    importActionLockRef.current = true;
    setIsPreparingSoImage(true);
    try {
      const previewUrl = previewUrlPoolRef.current?.replace('so-preview', file) ?? '';
      setSelectedSoImage(file);
      setSoImagePreviewUrl(previewUrl || null);
      setSoImagePreviewName(file.name || 'Gambar Stock Opname');
    } catch (err) {
      setImportError(
        err instanceof Error
          ? err.message
          : 'Gagal menyiapkan preview gambar Stock Opname.',
      );
    } finally {
      setIsPreparingSoImage(false);
      importActionLockRef.current = false;
    }
  };

  const finalizeSoImportPayload = (payload: ImportedSoImagePayload) => {
    const validatedPayload = enforceImportedSoPayloadMath(payload);
    const newRecord = buildRecordFromImportedSoImage(
      validatedPayload,
      activeSessionData.prices,
    );
    onImportRestore({
      records: [newRecord],
      prependDirect: true,
      activeSession: {
        baseOldStock: newRecord.baseOldStock,
        addedNewStock: newRecord.addedNewStock,
        salesBreakdown: newRecord.salesBreakdown,
        kuahVariants: newRecord.kuahVariants,
        mixSales: newRecord.mixSales,
        availableStock: newRecord.availableStock,
        paperBag: newRecord.paperBag,
        kuahPackaging: newRecord.kuahPackaging,
        paymentSummary: newRecord.paymentSummary,
        receiptDate: newRecord.soDate,
        sessionNote: newRecord.outletName ? `SO ${newRecord.outletName}` : '',
      },
    });
    setImportModalOpen(false);
    setImportPasteText('');
    clearSoImagePreview();
    showImportToast('✓ Gambar Stock Opname berhasil diimpor ke Riwayat!', 4000);
  };

  const handleConfirmImport = async () => {
    if (importActionLockRef.current || isImportBusy) return;
    setImportError(null);

    if (selectedSoImage) {
      importActionLockRef.current = true;
      setIsImportingSoImage(true);
      try {
        const {scanStockOpnameImageOffline} = await import('../utils/stockOpnameOfflineOcr');
        const offlinePayload = await scanStockOpnameImageOffline(selectedSoImage);
        finalizeSoImportPayload(offlinePayload);
      } catch (err) {
        const reason =
          err instanceof Error
            ? err.message
            : typeof err === 'string' && err.trim()
              ? err.trim()
              : 'Kesalahan tidak diketahui';
        setImportError(`Gagal membaca gambar laporan Stock Opname: ${reason}`);
      } finally {
        setIsImportingSoImage(false);
        importActionLockRef.current = false;
      }
      return;
    }

    const trimmed = importPasteText.trim();
    if (!trimmed) {
      setImportError(
        'Teks backup masih kosong. Pilih file .txt atau tempel teks laporan / kode [BACKUP_DATA] terlebih dahulu.',
      );
      return;
    }
    importActionLockRef.current = true;
    setIsRestoringData(true);
    try {
      const parsed = await parseTxtBackupAsync(trimmed);
      if (
        !parsed.prices &&
        !parsed.activeSession &&
        parsed.records.length === 0
      ) {
        setImportError(
          parsed.error ||
            'Format teks backup tidak dikenali. Pastikan menggunakan teks hasil Salin Backup, baris [BACKUP_DATA], kode 1 baris, atau file .txt.',
        );
        return;
      }
      onImportRestore({
        prices: parsed.prices,
        activeSession: parsed.activeSession,
        records: parsed.records,
      });
      setImportModalOpen(false);
      setImportPasteText('');
      showImportToast(
        `✓ Berhasil memulihkan ${parsed.records.length} riwayat${parsed.prices ? ' & daftar harga' : ''} ke Riwayat Perhitungan.`,
        3500,
      );
    } catch (err) {
      const detail =
        err instanceof Error && err.message.trim()
          ? ` (${err.message.trim()})`
          : '';
      setImportError(
        `Gagal memproses teks backup${detail}. Pastikan teks backup tidak rusak atau terpotong.`,
      );
    } finally {
      setIsRestoringData(false);
      importActionLockRef.current = false;
    }
  };

  const handleCopyRecord = useCallback(async (rec: CalculationRecord) => {
    if (copyActionLockRef.current) return;
    copyActionLockRef.current = true;
    try {
      const pPrices = normalizePortionPrices(
        rec.portionPrices ?? rec.prices,
        activeSessionData.prices,
      );
      const dateDisplay = rec.soDate
        ? formatIsoDateShortID(rec.soDate)
        : formatDateTimeID(rec.createdAt);
      let text = '';
      try {
        text = buildSessionBackupText(rec, pPrices);
      } catch {
        setImportError(null);
        showImportToast('Gagal membuat teks backup untuk riwayat ini.', 3000);
        return;
      }

      const ok = await copyTextReliable(text);
      if (ok) {
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        setCopiedId(rec.id);
        showImportToast('✓ Teks backup berhasil disalin ke clipboard!', 3000);
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedId(null);
          copyTimerRef.current = null;
        }, 2200);
      } else {
        setManualCopyData({dateDisplay, text});
        window.setTimeout(() => {
          manualCopyTextareaRef.current?.focus();
          manualCopyTextareaRef.current?.select();
        }, 50);
      }
    } finally {
      copyActionLockRef.current = false;
    }
  }, [activeSessionData.prices, showImportToast]);

  const computedRecordSummaries = useMemo(
    () =>
      records.map((rec) => {
        const pPrices = normalizePortionPrices(
          rec.portionPrices ?? rec.prices,
          activeSessionData.prices,
        );
        const isSoEstimateRec = Boolean(
          rec.paymentSummary?.fromSoRoughEstimate && !rec.ocrText?.trim(),
        );
        const recBreakdown = rec.salesBreakdown ?? {
          bojot: {besar: 0, kecil: rec.sales.bojot ?? 0},
          mozza: {besar: 0, kecil: rec.sales.mozza ?? 0},
          ayam: {besar: 0, kecil: rec.sales.ayam ?? 0},
          beef: {besar: 0, kecil: rec.sales.beef ?? 0},
          kuah: rec.sales.kuah ?? 0,
          frozen: rec.sales.frozen ?? 0,
          airMineral: rec.sales.airMineral ?? 0,
        };
        const calcOmset = isSoEstimateRec
          ? calcSoRoughOmsetFromBreakdown(recBreakdown, rec.kuahVariants, rec.mixSales, pPrices)
          : calcTotalOmsetFromBreakdown(recBreakdown, rec.kuahVariants, rec.mixSales, pPrices);
        const effectiveTotalOmset = isSoEstimateRec ? calcOmset : rec.totalOmset;
        const metrics = computePaymentMetrics(
          rec.paymentSummary
            ? {
                ...rec.paymentSummary,
                manualTotalOmset:
                  effectiveTotalOmset !== undefined
                    ? true
                    : rec.paymentSummary.manualTotalOmset,
                customTotalOmset:
                  effectiveTotalOmset ?? rec.paymentSummary.customTotalOmset,
              }
            : undefined,
          effectiveTotalOmset ?? calcOmset,
        );
        const varianceItems = getVarianceItems(
          rec.oldStock,
          rec.sales,
          rec.availableStock,
          rec.paperBag,
          rec.kuahPackaging,
        );
        const soDateDisplay = rec.soDate
          ? formatIsoDateShortID(rec.soDate)
          : formatDateTimeID(rec.createdAt);
        const totalOmsetBeforeDisc =
          metrics.grossSales > 0
            ? metrics.grossSales
            : metrics.netOmset + metrics.discountBill;
        const kuahSummary = formatKuahVariantsSummary(rec.kuahVariants);

        return {
          rec,
          metrics,
          varianceItems,
          soDateDisplay,
          totalOmsetBeforeDisc,
          kuahSummary,
        };
      }),
    [records, activeSessionData.prices],
  );

  return (
    <div className="space-y-4">
      {/* Clean Header when rendered standalone without parent sticky sub-bar */}
      {importTrigger === undefined && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 no-print">
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100">
              Riwayat Perhitungan
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono-num">
              {records.length} catatan tersimpan
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              setImportError(null);
              clearSoImagePreview();
              setImportModalOpen(true);
            }}
            className="h-10 sm:h-9 px-3.5 sm:px-3 rounded-xl border border-slate-200/60 dark:border-slate-700/55 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/80 text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Import Teks</span>
          </button>
        </div>
      )}

      {importToast && (
        <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200/80 dark:border-emerald-800/60 px-3.5 py-2.5 flex items-center gap-2 text-xs font-semibold text-emerald-800 dark:text-emerald-200">
          <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <span>{importToast}</span>
        </div>
      )}

      {records.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/85 dark:border-slate-800 shadow-[0_1px_3px_rgba(15,23,42,0.05),0_1px_2px_-1px_rgba(15,23,42,0.03)] dark:shadow-none p-8 text-center">
          <div className="w-11 h-11 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center mx-auto text-slate-500 dark:text-slate-400">
            <History className="w-5 h-5" />
          </div>
          <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 mt-3">
            Belum Ada Riwayat Perhitungan
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-sm mx-auto">
            Selesaikan perhitungan lalu simpan ke riwayat, atau pulihkan dari Import Teks.
          </p>
          <button
            type="button"
            onClick={onStartNew}
            className="mt-4 h-11 sm:h-10 px-5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs sm:text-sm font-semibold cursor-pointer transition-colors"
          >
            Mulai Hitung Sekarang
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {computedRecordSummaries.map(({
            rec,
            metrics,
            varianceItems,
            soDateDisplay,
            totalOmsetBeforeDisc,
            kuahSummary,
          }) => {
            const isExpanded = Boolean(expandedIds[rec.id]);
            const isRawOpen = Boolean(rawTextOpenIds[rec.id]);

            return (
              <div
                key={rec.id}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/85 dark:border-slate-800 shadow-[0_1px_3px_rgba(15,23,42,0.05),0_1px_2px_-1px_rgba(15,23,42,0.03)] dark:shadow-none p-4 space-y-3"
              >
                {/* Collapsed Header */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 truncate">
                      {rec.outletName?.trim() ? `${rec.label} · ${rec.outletName}` : rec.label}
                    </h3>
                    <p className="text-xs font-mono-num text-slate-500 dark:text-slate-400 mt-0.5">
                      {soDateDisplay}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {varianceItems.length === 0 ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 text-xs font-semibold shrink-0">
                        <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                        <span>Pas</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-red-700 dark:text-red-400 text-xs font-semibold shrink-0">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>Selisih</span>
                      </span>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        setDeleteTarget({
                          id: rec.id,
                          dateDisplay: soDateDisplay,
                        })
                      }
                      aria-label={`Hapus catatan tanggal ${soDateDisplay}`}
                      className="h-9 w-9 sm:h-8 sm:w-8 rounded-lg bg-slate-100/90 dark:bg-slate-800/80 hover:bg-red-50 dark:hover:bg-red-950/60 text-slate-400 hover:text-red-600 dark:hover:text-red-400 inline-flex items-center justify-center cursor-pointer transition-colors no-print"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* 2 Highlighted Metrics: Omset Bersih & Cash */}
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-xl bg-[#F4F6F9] dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/50 px-3 py-2.5">
                    <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 block">Omset Bersih</span>
                    <span className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-slate-100 font-mono-num">
                      {formatRupiah(metrics.netOmset)}
                    </span>
                  </div>
                  <div
                    className={`rounded-xl border px-3 py-2.5 ${
                      metrics.expectedCash < 0
                        ? 'bg-red-50/75 border-red-200/80 dark:bg-red-950/35 dark:border-red-800/50'
                        : 'bg-emerald-50/75 border-emerald-200/80 dark:bg-emerald-950/35 dark:border-emerald-800/50'
                    }`}
                  >
                    <span
                      className={`text-xs block ${
                        metrics.expectedCash < 0
                          ? 'text-red-800 dark:text-red-300'
                          : 'text-emerald-800 dark:text-emerald-300'
                      }`}
                    >
                      Cash
                    </span>
                    <span
                      className={`text-sm sm:text-base font-extrabold font-mono-num ${
                        metrics.expectedCash < 0
                          ? 'text-red-700 dark:text-red-400'
                          : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {formatRupiah(metrics.expectedCash)}
                    </span>
                  </div>
                </div>

                {hasAnyReturStock(rec.returStock) && (
                  <div className="rounded-xl bg-red-50/80 dark:bg-red-950/40 border border-red-200/70 dark:border-red-800/60 px-3 py-2 text-xs font-mono-num text-red-800 dark:text-red-300">
                    <strong className="font-bold">Retur:</strong>{' '}
                    {formatReturSummaryText(rec.returStock)}
                  </div>
                )}

                {/* Compact Action Rows: 3 secondary boxes on top, 2 primary buttons below */}
                <div className="space-y-1.5 no-print">
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={() => onLoadFullSession(rec)}
                      className="h-9 px-1.5 sm:px-2 rounded-lg border border-slate-300/75 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 hover:bg-slate-50 dark:hover:bg-slate-800 shadow-[0_1px_1px_rgba(15,23,42,0.03)] dark:shadow-none text-[10px] sm:text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-1 cursor-pointer transition-colors active:scale-[0.99] min-w-0"
                    >
                      <RotateCcw className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                      <span className="truncate">Muat Sesi Ini</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        onUseAsOldStock(
                          rec.availableStock,
                          rec.paperBag?.available ?? 0,
                          rec.kuahPackaging,
                        )
                      }
                      className="h-9 px-1.5 sm:px-2 rounded-lg border border-slate-300/75 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 hover:bg-slate-50 dark:hover:bg-slate-800 shadow-[0_1px_1px_rgba(15,23,42,0.03)] dark:shadow-none text-[10px] sm:text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-1 cursor-pointer transition-colors active:scale-[0.99] min-w-0"
                    >
                      <ArrowUpRight className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                      <span className="truncate">Pakai Sisa Stok</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        void handleCopyRecord(rec);
                      }}
                      className={`h-9 px-1.5 sm:px-2 rounded-lg border text-[10px] sm:text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer transition-colors active:scale-[0.99] min-w-0 ${
                        copiedId === rec.id
                          ? 'border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300'
                          : 'border-slate-300/75 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 hover:bg-slate-50 dark:hover:bg-slate-800 shadow-[0_1px_1px_rgba(15,23,42,0.03)] dark:shadow-none text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      {copiedId === rec.id ? (
                        <Check className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      ) : (
                        <Copy className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                      )}
                      <span className="truncate">
                        {copiedId === rec.id ? 'Tersalin!' : 'Salin Backup'}
                      </span>
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => onOpenStockOpname(rec.id)}
                      className="h-10 sm:h-9 px-2.5 rounded-xl border border-slate-300/75 dark:border-slate-700/65 bg-white dark:bg-slate-800/70 hover:bg-slate-50 dark:hover:bg-slate-700/80 shadow-[0_1px_1px_rgba(15,23,42,0.03)] dark:shadow-none text-[11px] sm:text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors active:scale-[0.99] min-w-0"
                    >
                      <Printer className="w-3.5 h-3.5 text-slate-600 dark:text-slate-300 shrink-0" />
                      <span className="truncate">Stock Opname / JPG</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => toggleExpanded(rec.id)}
                      className="h-10 sm:h-9 px-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-[11px] sm:text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors active:scale-[0.99] min-w-0"
                    >
                      <Eye className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{isExpanded ? 'Tutup' : 'Detail'}</span>
                    </button>
                  </div>
                </div>

                {/* Expanded Detail */}
                {isExpanded && (
                  <div className="pt-3 border-t border-slate-200/75 dark:border-slate-800 space-y-3">
                    {/* Uniform Ringkasan Keuangan Layout */}
                    <div className="space-y-2">
                      <div className="p-2.5 rounded-xl bg-gradient-to-br from-slate-50 via-white to-slate-100/95 border border-slate-200/90 text-slate-900 shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:from-slate-800 dark:via-slate-800/95 dark:to-slate-900 dark:border-slate-700/80 dark:text-white dark:shadow-none flex items-center justify-between gap-2">
                        <div>
                          <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-300 block">
                            Omset Bersih
                          </span>
                          <span className="text-sm font-extrabold font-mono-num">
                            {formatRupiah(metrics.netOmset)}
                          </span>
                        </div>
                        {totalOmsetBeforeDisc > 0 && (
                          <span className="text-[11px] text-slate-500 dark:text-slate-300 font-mono-num text-right">
                            Total Omset: {formatRupiah(totalOmsetBeforeDisc)}
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-2 gap-3 text-xs items-stretch">
                        <div className="p-2.5 rounded-xl bg-[#F4F6F9] dark:bg-slate-800/75 border border-slate-200/80 dark:border-slate-700/70 flex flex-col justify-between gap-1.5 min-w-0">
                          <div>
                            <span className="text-[10px] text-slate-500 dark:text-slate-400 block">QR BCA</span>
                            <span className="font-bold font-mono-num text-slate-900 dark:text-slate-100 block mt-0.5">
                              {formatRupiah(metrics.qrBca)}
                            </span>
                          </div>
                          {metrics.hasQrDiff ? (
                            <span className="pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70 block text-[10px] font-mono-num text-orange-700 dark:text-orange-300 leading-snug">
                              POS: {formatRupiah(metrics.qrBcaDretail)} • QR BCA vs POS:{' '}
                              {metrics.qrBcaDiff > 0 ? '+' : '-'}
                              {formatRupiah(Math.abs(metrics.qrBcaDiff))}
                            </span>
                          ) : metrics.qrBcaDretail > 0 ? (
                            <span className="pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70 block text-[10px] font-mono-num text-emerald-700 dark:text-emerald-400 leading-snug">
                              ✓ Cocok dengan QR POS
                            </span>
                          ) : null}
                          {rec.paymentSummary?.qrBcaDiffNote?.trim() && (
                            <span className="text-[10px] text-slate-600 dark:text-slate-400 italic leading-snug break-words">
                              Ket: {rec.paymentSummary.qrBcaDiffNote.trim()}
                            </span>
                          )}
                        </div>

                        <div className="p-2.5 rounded-xl bg-[#F4F6F9] dark:bg-slate-800/75 border border-slate-200/80 dark:border-slate-700/70 flex flex-col justify-between gap-1.5 min-w-0">
                          <div>
                            <span className="text-[10px] text-slate-500 dark:text-slate-400 block">
                              TikTok Go
                            </span>
                            <span className="font-bold font-mono-num text-slate-900 dark:text-slate-100 block mt-0.5">
                              {formatRupiah(metrics.tiktokGoNet)}
                            </span>
                          </div>
                          {metrics.hasTiktokDiff ? (
                            <span className="pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70 block text-[10px] font-mono-num text-orange-700 dark:text-orange-300 leading-snug">
                              Scan TikTok: {formatRupiah(metrics.tiktokScanAmount)} (Selisih:{' '}
                              {metrics.tiktokDiff > 0 ? '+' : '-'}
                              {formatRupiah(Math.abs(metrics.tiktokDiff))})
                            </span>
                          ) : metrics.tiktokScanAmount > 0 ? (
                            <span className="pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70 block text-[10px] font-mono-num text-emerald-700 dark:text-emerald-400 leading-snug">
                              ✓ Cocok dengan TikTok POS
                            </span>
                          ) : null}
                          {rec.paymentSummary?.tiktokGoDiffNote?.trim() && (
                            <span className="text-[10px] text-slate-600 dark:text-slate-400 italic leading-snug break-words">
                              Ket: {rec.paymentSummary.tiktokGoDiffNote.trim()}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-3 text-xs items-stretch">
                        <div className="p-2.5 rounded-xl bg-[#F4F6F9] dark:bg-slate-800/75 border border-slate-200/80 dark:border-slate-700/70 flex flex-col justify-between gap-1.5 min-w-0">
                          <div>
                            <span className="text-[10px] text-slate-500 dark:text-slate-400 block">GoFood</span>
                            <span className="font-bold font-mono-num text-slate-900 dark:text-slate-100 block mt-0.5">
                              {formatRupiah(metrics.gofood)}
                            </span>
                          </div>
                          {metrics.hasGofoodDiff ? (
                            <span className="pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70 block text-[10px] font-mono-num text-orange-700 dark:text-orange-300 leading-snug">
                              GoFood POS: {formatRupiah(metrics.posGofood)} (Selisih:{' '}
                              {metrics.gofoodDiff > 0 ? '+' : '-'}
                              {formatRupiah(Math.abs(metrics.gofoodDiff))})
                            </span>
                          ) : metrics.posGofood > 0 ? (
                            <span className="pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70 block text-[10px] font-mono-num text-emerald-700 dark:text-emerald-400 leading-snug">
                              ✓ Cocok dengan GoFood POS
                            </span>
                          ) : null}
                        </div>

                        <div className="p-2.5 rounded-xl bg-[#F4F6F9] dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 flex flex-col justify-between gap-1.5 min-w-0">
                          <div>
                            <span className="text-[10px] text-slate-500 dark:text-slate-400 font-medium block">
                              Discount Bill
                            </span>
                            <span className="font-bold font-mono-num text-amber-700 dark:text-amber-300 block mt-0.5">
                              {formatRupiah(metrics.discountBill)}
                            </span>
                          </div>
                        </div>
                      </div>

                      {(metrics.cashOut > 0 ||
                        metrics.cashIn > 0 ||
                        Boolean(rec.paymentSummary?.cashOutNote?.trim())) && (
                        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 text-[11px] items-stretch">
                          <div className="p-2 rounded-xl bg-[#F4F6F9] dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 flex flex-col justify-center gap-0.5 min-w-0">
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-slate-600 dark:text-slate-300 font-medium whitespace-nowrap">
                                Cash Out
                              </span>
                              <span className="font-bold font-mono-num text-red-700 dark:text-red-400">
                                {formatRupiah(metrics.cashOut)}
                              </span>
                            </div>
                            {rec.paymentSummary?.cashOutNote?.trim() && (
                              <span className="text-[10px] text-slate-600 dark:text-slate-400 leading-snug break-words">
                                Ket: {rec.paymentSummary.cashOutNote.trim()}
                              </span>
                            )}
                          </div>
                          <div className="p-2 rounded-xl bg-[#F4F6F9] dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 flex items-center justify-between gap-1 min-w-0">
                            <span className="text-slate-600 dark:text-slate-300 font-medium whitespace-nowrap">
                              Cash In
                            </span>
                            <span className="font-bold font-mono-num text-sky-700 dark:text-sky-400">
                              {formatRupiah(metrics.cashIn)}
                            </span>
                          </div>
                        </div>
                      )}

                      <div
                        className={`px-2.5 py-2 rounded-xl border flex items-center justify-between text-xs ${
                          metrics.expectedCash < 0
                            ? 'bg-red-50/75 border-red-200/80 dark:bg-red-950/45 dark:border-red-800/50'
                            : 'bg-emerald-50/75 border-emerald-200/80 dark:bg-emerald-950/45 dark:border-emerald-800/50'
                        }`}
                      >
                        <span
                          className={`font-semibold ${
                            metrics.expectedCash < 0
                              ? 'text-red-800 dark:text-red-300'
                              : 'text-emerald-800 dark:text-emerald-300'
                          }`}
                        >
                          Cash
                        </span>
                        <span
                          className={`font-extrabold font-mono-num ${
                            metrics.expectedCash < 0
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {formatRupiah(metrics.expectedCash)}
                        </span>
                      </div>

                      {metrics.hasPrintedCash && (
                        <div className="px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/75 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-700 dark:text-slate-300">
                              Cash Fisik / Manual
                            </span>
                            <span className="font-bold font-mono-num text-slate-900 dark:text-slate-100">
                              {formatRupiah(metrics.printedCash)}
                            </span>
                          </div>
                          {metrics.isCashMatch ? (
                            <span className="px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-bold font-mono-num">
                              ✓ Pas dengan Omset Bersih ({formatRupiah(metrics.netOmset)})
                            </span>
                          ) : (
                            <span
                              className={`px-2 py-0.5 rounded-md text-[10px] font-bold font-mono-num ${
                                metrics.cashDiff < 0
                                  ? 'bg-red-100 dark:bg-red-950/60 text-red-800 dark:text-red-300'
                                  : 'bg-orange-100 dark:bg-orange-950/60 text-orange-800 dark:text-orange-300'
                              }`}
                            >
                              Selisih Omset Bersih: {metrics.cashDiff > 0 ? '+' : '-'}
                              {formatRupiah(Math.abs(metrics.cashDiff))}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Single Compact 5-column Table */}
                    <table className="w-full table-fixed text-[11px] sm:text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400">
                          <th className="py-1.5 text-left font-semibold">Item</th>
                          <th className="py-1.5 w-10 text-right font-semibold">Lama</th>
                          <th className="py-1.5 w-10 text-right font-semibold">Baru</th>
                          <th className="py-1.5 w-10 text-right font-semibold">Jual</th>
                          <th className="py-1.5 w-10 text-right font-semibold">Sisa</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {CIMOL_CATEGORIES.filter((cat) => cat.key !== 'kuah').map((cat) => {
                          const totalOld = rec.oldStock[cat.key] ?? 0;
                          const added = rec.addedNewStock?.[cat.key] ?? 0;
                          const base =
                            rec.baseOldStock?.[cat.key] ?? Math.max(0, totalOld - added);
                          const sold = rec.sales[cat.key] ?? 0;
                          const avail = rec.availableStock[cat.key] ?? 0;
                          return (
                            <tr key={cat.key}>
                              <td className="py-1.5 pr-1 font-medium text-slate-800 dark:text-slate-200 leading-tight">
                                <span>{cat.name}</span>
                              </td>
                              <td className="py-1.5 w-10 text-right font-mono-num text-slate-600 dark:text-slate-400">
                                {base}
                              </td>
                              <td className="py-1.5 w-10 text-right font-mono-num text-emerald-700 dark:text-emerald-400">
                                {added > 0 ? `+${added}` : 0}
                              </td>
                              <td className="py-1.5 w-10 text-right font-mono-num text-slate-900 dark:text-slate-100 font-semibold">
                                {sold}
                              </td>
                              <td className="py-1.5 w-10 text-right font-mono-num font-bold text-slate-900 dark:text-slate-100">
                                {avail}
                              </td>
                            </tr>
                          );
                        })}

                        {rec.paperBag && (
                          <tr className="bg-slate-50 dark:bg-slate-800/75 font-semibold">
                            <td className="py-1.5 pl-1.5 pr-1 text-slate-800 dark:text-slate-200 rounded-l-md">
                              Paper Bag
                            </td>
                            <td className="py-1.5 w-10 text-right font-mono-num text-slate-600 dark:text-slate-400">
                              {rec.paperBag.baseOld ??
                                Math.max(0, rec.paperBag.old - (rec.paperBag.addedNew ?? 0))}
                            </td>
                            <td className="py-1.5 w-10 text-right font-mono-num text-emerald-700 dark:text-emerald-400">
                              {(rec.paperBag.addedNew ?? 0) > 0
                                ? `+${rec.paperBag.addedNew}`
                                : 0}
                            </td>
                            <td className="py-1.5 w-10 text-right font-mono-num text-slate-900 dark:text-slate-100">
                              {rec.paperBag.used}
                            </td>
                            <td className="py-1.5 w-10 pr-1.5 text-right font-mono-num text-slate-900 dark:text-slate-100 font-bold rounded-r-md">
                              {rec.paperBag.available}
                            </td>
                          </tr>
                        )}
                        {rec.kuahPackaging &&
                          KUAH_PACKAGING_ITEMS.map((kpMeta) => {
                            const kp = rec.kuahPackaging?.[kpMeta.key];
                            if (!kp) return null;
                            const added = kp.addedNew ?? 0;
                            const base = kp.baseOld ?? Math.max(0, kp.old - added);
                            return (
                              <tr key={kpMeta.key} className="bg-slate-50/70 dark:bg-slate-800/45">
                                <td className="py-1.5 pl-1.5 pr-1 text-slate-700 dark:text-slate-200">
                                  <span>{kpMeta.name}</span>
                                  {kpMeta.key === 'paperBowl' && kuahSummary && (
                                    <span className="block text-[10px] font-normal text-slate-500 dark:text-slate-400 font-mono-num">
                                      {kuahSummary}
                                    </span>
                                  )}
                                </td>
                                <td className="py-1.5 w-10 text-right font-mono-num text-slate-600 dark:text-slate-400">
                                  {base}
                                </td>
                                <td className="py-1.5 w-10 text-right font-mono-num text-emerald-700 dark:text-emerald-400">
                                  {added > 0 ? `+${added}` : 0}
                                </td>
                                <td className="py-1.5 w-10 text-right font-mono-num text-slate-900 dark:text-slate-100 font-semibold">
                                  {kp.used}
                                </td>
                                <td className="py-1.5 w-10 pr-1.5 text-right font-mono-num text-slate-900 dark:text-slate-100 font-bold">
                                  {kp.available}
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>

                    {/* 1-line Mix footnote below packaging */}
                    {hasAnyMixSales(rec.mixSales) && rec.mixSales && (
                      <p className="text-[11px] font-mono-num text-slate-600 dark:text-slate-400 leading-snug">
                        Mix Terjual: <strong>{calcMixPortions(rec.mixSales)} porsi</strong> (
                        {calcMixUnits(rec.mixSales)} stok) —{' '}
                        {formatMixVariantsSummary(rec.mixSales)}
                      </p>
                    )}

                    {/* Keterangan Retur */}
                    {hasAnyReturStock(rec.returStock) && (
                      <div className="rounded-xl border border-red-200/70 dark:border-red-800/60 bg-red-50/60 dark:bg-red-950/35 p-2.5 space-y-1.5">
                        <span className="text-[11px] font-bold text-red-800 dark:text-red-300 block">
                          Keterangan Retur (Potong Stock Lama)
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {getReturSummaryItems(rec.returStock).map((it) => (
                            <span
                              key={it.key}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-red-200/80 dark:border-red-800/60 text-[11px] font-mono-num font-semibold text-red-700 dark:text-red-300"
                            >
                              <span>{it.name}:</span>
                              <span>{it.value}</span>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Collapsible Teks Struk */}
                    {rec.ocrText?.trim() && (
                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={() => toggleRawText(rec.id)}
                          className="h-9 sm:h-8 px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>Lihat Teks Struk</span>
                          {isRawOpen ? (
                            <ChevronUp className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    )}

                    {isRawOpen && rec.ocrText?.trim() && (
                      <pre className="rounded-xl bg-slate-50 dark:bg-slate-950/75 border border-slate-200/70 dark:border-slate-800 p-3 text-[11px] font-mono-num text-slate-700 dark:text-slate-300 whitespace-pre-wrap max-h-48 overflow-y-auto">
                        {rec.ocrText.trim()}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Import Teks / Gambar SO Modal */}
      {importModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/60 dark:bg-slate-950/75 backdrop-blur-xs p-0 sm:p-4"
          style={importKeyboardInset > 0 ? {paddingBottom: importKeyboardInset} : undefined}
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-import-txt-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              closeImportModal();
            }
          }}
        >
          <div
            style={importMaxSheetHeight ? {maxHeight: importMaxSheetHeight} : undefined}
            className="w-full sm:max-w-md max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-2xl overflow-hidden animate-sheet-up sm:animate-pop-in"
          >
            <div className="sm:hidden w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-2.5 shrink-0" />

            <div className="px-4 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
              <h3
                id="modal-import-txt-title"
                className="text-base font-bold text-slate-900 dark:text-slate-100"
              >
                Import Riwayat (.txt / Gambar SO)
              </h3>
              <button
                type="button"
                disabled={isImportBusy}
                onClick={closeImportModal}
                aria-label="Tutup modal import"
                className="w-10 h-10 sm:w-8 sm:h-8 rounded-xl sm:rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-500 dark:text-slate-400 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto overscroll-contain flex-1 space-y-3.5">
              <input
                ref={importFileInputRef}
                type="file"
                accept=".txt,text/plain"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleImportFileSelect(f);
                  e.target.value = '';
                }}
              />

              <input
                ref={importSoImageInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleImportSoImageSelect(f);
                  e.target.value = '';
                }}
              />

              {/* Flow 1: Import Gambar Laporan Stock Opname */}
              <div className="space-y-2 rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-800/60 p-2.5">
                <button
                  type="button"
                  disabled={isImportBusy}
                  onClick={() => {
                    if (isImportBusy || importActionLockRef.current) return;
                    importSoImageInputRef.current?.click();
                  }}
                  className="w-full min-h-[44px] sm:h-10 rounded-xl border border-dashed border-red-300 dark:border-red-800/70 bg-red-50/70 dark:bg-red-950/40 hover:bg-red-50 dark:hover:bg-red-950/60 text-xs sm:text-sm font-semibold text-red-700 dark:text-red-300 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed transition-colors"
                >
                  <ImagePlus className="w-4 h-4 text-red-600 dark:text-red-400" />
                  <span>
                    {isPreparingSoImage
                      ? 'Menyiapkan Gambar...'
                      : 'Impor Gambar Laporan Stock Opname'}
                  </span>
                </button>

                {soImagePreviewUrl && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setSoImageZoomOpen(true)}
                      title="Ketuk untuk memperbesar gambar Stock Opname"
                      className="relative group block w-full bg-slate-100 dark:bg-slate-800 cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-500"
                    >
                      <img
                        src={soImagePreviewUrl}
                        alt="Preview Gambar Stock Opname"
                        className="w-full max-h-60 object-contain"
                      />
                      <span className="absolute bottom-2 right-2 px-2 py-1 rounded-md bg-slate-900/75 text-white text-[10px] font-semibold inline-flex items-center gap-1 opacity-95 group-hover:opacity-100">
                        <ZoomIn className="w-3 h-3" />
                        <span>Perbesar</span>
                      </span>
                    </button>
                    <div className="px-2.5 py-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-[11px] font-semibold text-slate-800 dark:text-slate-100 truncate">
                          {soImagePreviewName}
                        </p>
                        <p className="text-[10.5px] text-slate-600 dark:text-slate-400">
                          Resolusi asli siap dibaca saat Pulihkan Data ditekan.
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Flow 2: Import Teks Backup (.txt / [BACKUP_DATA]) */}
              <div className="space-y-2.5 pt-1 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  disabled={isImportBusy}
                  onClick={() => {
                    if (isImportBusy || importActionLockRef.current) return;
                    importFileInputRef.current?.click();
                  }}
                  className="w-full min-h-[44px] sm:h-10 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  <Upload className="w-4 h-4 text-red-600 dark:text-red-400" />
                  <span>Pilih File Backup (.txt)</span>
                </button>

                <div className="space-y-1">
                  <label
                    htmlFor="import-paste-textarea"
                    className="text-xs font-semibold text-slate-600 dark:text-slate-400 block"
                  >
                    Atau tempel teks laporan penuh, baris [BACKUP_DATA]: ..., atau kode 1 baris:
                  </label>
                  <textarea
                    id="import-paste-textarea"
                    rows={4}
                    disabled={isImportBusy}
                    value={importPasteText}
                    onChange={(e) => {
                      setImportPasteText(e.target.value);
                      if (importError) setImportError(null);
                    }}
                    placeholder="Tempel laporan penuh atau [BACKUP_DATA]: ... atau kode 1 baris di sini"
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950/75 p-2.5 text-base sm:text-xs font-mono-num text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-red-500 disabled:bg-slate-50 dark:disabled:bg-slate-800"
                  />
                </div>
              </div>

              {importError && (
                <div className="rounded-xl border border-red-200 dark:border-red-800/60 bg-red-50 dark:bg-red-950/45 px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-300">
                  {importError}
                </div>
              )}
            </div>

            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/85 dark:bg-slate-900/95 grid grid-cols-2 gap-2.5 shrink-0 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] sm:pb-3">
              <button
                type="button"
                disabled={isImportBusy}
                onClick={closeImportModal}
                className="h-11 sm:h-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-sm font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isImportBusy}
                onClick={() => void handleConfirmImport()}
                className="h-11 sm:h-10 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                {isImportBusy ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin text-white" />
                    <span>
                      {isPreparingSoImage
                        ? 'Menyiapkan...'
                        : isImportingSoImage
                          ? 'Memproses Gambar...'
                          : 'Memulihkan...'}
                    </span>
                  </>
                ) : (
                  <span>Pulihkan Data</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {soImageZoomOpen && soImagePreviewUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Perbesar Gambar Stock Opname"
          onClick={() => setSoImageZoomOpen(false)}
          className="fixed inset-0 z-[130] bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-5xl w-full max-h-[92dvh] flex flex-col rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-700 shadow-2xl overflow-hidden"
          >
            <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
              <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                {soImagePreviewName || 'Preview Gambar Stock Opname'}
              </p>
              <button
                type="button"
                onClick={() => setSoImageZoomOpen(false)}
                aria-label="Tutup perbesar gambar"
                className="w-8 h-8 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-auto bg-slate-100 dark:bg-slate-950 p-2 sm:p-4 flex items-start justify-center">
              <img
                src={soImagePreviewUrl}
                alt="Preview Penuh Gambar Stock Opname"
                className="max-w-none sm:max-w-full w-auto h-auto rounded-lg shadow-sm"
              />
            </div>
          </div>
        </div>
      )}

      {/* Manual Copy Fallback Modal (when browser restricts clipboard access) */}
      {manualCopyData && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/60 dark:bg-slate-950/75 backdrop-blur-xs p-0 sm:p-4"
          style={manualCopyKeyboardInset > 0 ? {paddingBottom: manualCopyKeyboardInset} : undefined}
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-manual-copy-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setManualCopyData(null);
            }
          }}
        >
          <div
            style={manualCopyMaxSheetHeight ? {maxHeight: manualCopyMaxSheetHeight} : undefined}
            className="w-full sm:max-w-md max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-2xl overflow-hidden animate-sheet-up sm:animate-pop-in"
          >
            <div className="sm:hidden w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-2.5 shrink-0" />

            <div className="px-4 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
              <h3
                id="modal-manual-copy-title"
                className="text-base font-bold text-slate-900 dark:text-slate-100 truncate"
              >
                Salin Manual Backup ({manualCopyData.dateDisplay})
              </h3>
              <button
                type="button"
                onClick={() => setManualCopyData(null)}
                aria-label="Tutup modal salin"
                className="w-10 h-10 sm:w-8 sm:h-8 rounded-xl sm:rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-500 dark:text-slate-400 cursor-pointer shrink-0 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto overscroll-contain flex-1 space-y-3">
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Akses clipboard otomatis dibatasi oleh browser. Pilih &amp; salin seluruh teks di bawah ini secara manual:
              </p>
              <textarea
                ref={manualCopyTextareaRef}
                readOnly
                rows={7}
                value={manualCopyData.text}
                onFocus={(e) => e.currentTarget.select()}
                onClick={(e) => e.currentTarget.select()}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/75 p-2.5 text-xs font-mono-num text-slate-800 dark:text-slate-100 focus:outline-none focus:border-red-500"
              />
            </div>

            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/85 dark:bg-slate-900/95 grid grid-cols-2 gap-2.5 shrink-0 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] sm:pb-3">
              <button
                type="button"
                onClick={() => {
                  manualCopyTextareaRef.current?.focus();
                  manualCopyTextareaRef.current?.select();
                  void copyTextReliable(manualCopyData.text).then((ok) => {
                    if (ok) {
                      setManualCopyData(null);
                      showImportToast('✓ Teks backup berhasil disalin ke clipboard!', 3000);
                    }
                  });
                }}
                className="h-11 sm:h-10 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold cursor-pointer inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                <Copy className="w-4 h-4" />
                <span>Coba Salin</span>
              </button>
              <button
                type="button"
                onClick={() => setManualCopyData(null)}
                className="h-11 sm:h-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-sm font-semibold cursor-pointer transition-colors"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/60 dark:bg-slate-950/75 backdrop-blur-xs p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-delete-history-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setDeleteTarget(null);
            }
          }}
        >
          <div
            style={deleteMaxSheetHeight ? {maxHeight: deleteMaxSheetHeight} : undefined}
            className="w-full sm:max-w-xs max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-2xl overflow-hidden animate-sheet-up sm:animate-pop-in"
          >
            <div className="sm:hidden w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-2.5 shrink-0" />
            <div className="p-5 overflow-y-auto overscroll-contain space-y-4 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-5">
              <div className="space-y-1.5">
                <h3
                  id="modal-delete-history-title"
                  className="text-base font-bold text-slate-900 dark:text-slate-100"
                >
                  Hapus Catatan Riwayat?
                </h3>
                <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  Hapus catatan riwayat tanggal{' '}
                  <span className="font-semibold text-slate-900 dark:text-slate-100">{deleteTarget.dateDisplay}</span>?
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  className="h-11 sm:h-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-sm font-semibold cursor-pointer transition-colors"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onDeleteRecord(deleteTarget.id);
                    setDeleteTarget(null);
                  }}
                  className="h-11 sm:h-10 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold cursor-pointer transition-colors"
                >
                  Hapus
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
