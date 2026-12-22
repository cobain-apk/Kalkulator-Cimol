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
} from 'lucide-react';
import {
  CIMOL_CATEGORIES,
  KUAH_PACKAGING_ITEMS,
  calcMixPortions,
  calcMixUnits,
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
import {scanStockOpnameImageOffline} from '../utils/stockOpnameOfflineOcr';
import {prepareSalesOcrImage} from '../utils/salesOcrCanvas';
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
}

async function copyTextReliable(text: string): Promise<boolean> {
  const clipboardPromise =
    typeof navigator !== 'undefined' && navigator.clipboard?.writeText
      ? navigator.clipboard
          .writeText(text)
          .then(() => true)
          .catch(() => false)
      : null;

  let execOk = false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    execOk = document.execCommand('copy');
    document.body.removeChild(textarea);
  } catch {
    execOk = false;
  }

  if (clipboardPromise) {
    const apiOk = await clipboardPromise;
    return apiOk || execOk;
  }
  return execOk;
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
  const isImportBusy = isImportingSoImage || isPreparingSoImage || isRestoringData;

  const clearSoImagePreview = () => {
    setSelectedSoImage(null);
    setSoImagePreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setSoImagePreviewName('');
  };

  useEffect(() => {
    return () => {
      if (soImagePreviewUrl) {
        URL.revokeObjectURL(soImagePreviewUrl);
      }
    };
  }, [soImagePreviewUrl]);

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
      const prepared = await prepareSalesOcrImage(file, {
        fileName: file.name || 'stock-opname.jpg',
        mimeType: file.type || 'image/jpeg',
      });
      setSelectedSoImage(prepared.file);
      const previewUrl = URL.createObjectURL(prepared.blob);
      setSoImagePreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return previewUrl;
      });
      setSoImagePreviewName(file.name || 'Gambar Stock Opname');
    } catch (err) {
      setImportError(
        err instanceof Error
          ? err.message
          : 'Gagal memproses ulang gambar Stock Opname pada kanvas.',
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
        const offlinePayload = await scanStockOpnameImageOffline(selectedSoImage);
        const validatedPayload = enforceImportedSoPayloadMath(offlinePayload);
        finalizeSoImportPayload(validatedPayload);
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
        const calcOmset = calcTotalOmsetFromBreakdown(
          rec.salesBreakdown ?? {
            bojot: {besar: 0, kecil: rec.sales.bojot ?? 0},
            mozza: {besar: 0, kecil: rec.sales.mozza ?? 0},
            ayam: {besar: 0, kecil: rec.sales.ayam ?? 0},
            beef: {besar: 0, kecil: rec.sales.beef ?? 0},
            kuah: rec.sales.kuah ?? 0,
            frozen: rec.sales.frozen ?? 0,
            airMineral: rec.sales.airMineral ?? 0,
          },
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
      {/* Clean Header with Import Teks Button Only */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 no-print">
        <div>
          <h2 className="text-lg sm:text-xl font-bold text-slate-900">
            Riwayat Perhitungan
          </h2>
          <p className="text-xs text-slate-500 font-mono-num">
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
          className="h-9 px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
        >
          <Upload className="w-3.5 h-3.5" />
          <span>Import Teks</span>
        </button>
      </div>

      {importToast && (
        <div className="rounded-xl bg-emerald-50 px-3.5 py-2.5 flex items-center gap-2 text-xs font-semibold text-emerald-800">
          <Check className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{importToast}</span>
        </div>
      )}

      {records.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-8 text-center">
          <div className="w-11 h-11 rounded-xl bg-slate-100 flex items-center justify-center mx-auto text-slate-500">
            <History className="w-5 h-5" />
          </div>
          <h3 className="text-base font-bold text-slate-900 mt-3">
            Belum Ada Riwayat Perhitungan
          </h3>
          <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
            Selesaikan perhitungan lalu simpan ke riwayat, atau pulihkan dari Import Teks.
          </p>
          <button
            type="button"
            onClick={onStartNew}
            className="mt-4 h-10 px-5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs sm:text-sm font-semibold cursor-pointer"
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
                className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-3.5 sm:p-4 space-y-3"
              >
                {/* Collapsed Header */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="text-sm sm:text-base font-bold text-slate-900 truncate">
                      {rec.outletName?.trim() ? `${rec.label} · ${rec.outletName}` : rec.label}
                    </h3>
                    <p className="text-xs font-mono-num text-slate-500 mt-0.5">
                      {soDateDisplay}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {varianceItems.length === 0 ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-xs font-bold shrink-0">
                        ✓ Pas (0)
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-red-50 text-red-700 text-xs font-bold shrink-0">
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
                      className="h-8 w-8 rounded-lg bg-red-50 hover:bg-red-100 text-red-500 hover:text-red-600 inline-flex items-center justify-center cursor-pointer transition-colors no-print"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* 2 Highlighted Metrics: Omset Bersih & Cash */}
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-xl bg-slate-50 px-3 py-2.5">
                    <span className="text-xs text-slate-500 block">Omset Bersih</span>
                    <span className="text-sm sm:text-base font-extrabold text-slate-900 font-mono-num">
                      {formatRupiah(metrics.netOmset)}
                    </span>
                  </div>
                  <div
                    className={`rounded-xl px-3 py-2.5 ${
                      metrics.expectedCash < 0 ? 'bg-red-50' : 'bg-emerald-50'
                    }`}
                  >
                    <span
                      className={`text-xs block ${
                        metrics.expectedCash < 0 ? 'text-red-800' : 'text-emerald-800'
                      }`}
                    >
                      Cash
                    </span>
                    <span
                      className={`text-sm sm:text-base font-extrabold font-mono-num ${
                        metrics.expectedCash < 0 ? 'text-red-700' : 'text-emerald-700'
                      }`}
                    >
                      {formatRupiah(metrics.expectedCash)}
                    </span>
                  </div>
                </div>

                {hasAnyReturStock(rec.returStock) && (
                  <div className="rounded-xl bg-red-50/80 border border-red-200/70 px-3 py-2 text-xs font-mono-num text-red-800">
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
                      className="h-8 sm:h-9 px-1.5 sm:px-2 rounded-lg border border-slate-200/80 bg-slate-50 hover:bg-slate-100 text-[10px] sm:text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1 cursor-pointer transition-colors active:scale-[0.99] min-w-0"
                    >
                      <RotateCcw className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-slate-500 shrink-0" />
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
                      className="h-8 sm:h-9 px-1.5 sm:px-2 rounded-lg border border-slate-200/80 bg-slate-50 hover:bg-slate-100 text-[10px] sm:text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1 cursor-pointer transition-colors active:scale-[0.99] min-w-0"
                    >
                      <ArrowUpRight className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-slate-500 shrink-0" />
                      <span className="truncate">Pakai Sisa Stok</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        void handleCopyRecord(rec);
                      }}
                      className={`h-8 sm:h-9 px-1.5 sm:px-2 rounded-lg border text-[10px] sm:text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer transition-colors active:scale-[0.99] min-w-0 ${
                        copiedId === rec.id
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                          : 'border-slate-200/80 bg-slate-50 hover:bg-slate-100 text-slate-700'
                      }`}
                    >
                      {copiedId === rec.id ? (
                        <Check className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-emerald-600 shrink-0" />
                      ) : (
                        <Copy className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-slate-500 shrink-0" />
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
                      className="h-8 sm:h-9 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] sm:text-xs font-bold text-slate-800 inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors active:scale-[0.99] min-w-0"
                    >
                      <Printer className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                      <span className="truncate">Stock Opname / JPG</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => toggleExpanded(rec.id)}
                      className="h-8 sm:h-9 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] sm:text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors active:scale-[0.99] min-w-0"
                    >
                      <Eye className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{isExpanded ? 'Tutup' : 'Detail'}</span>
                    </button>
                  </div>
                </div>

                {/* Expanded Detail */}
                {isExpanded && (
                  <div className="pt-3 border-t border-slate-100 space-y-3">
                    {/* Uniform Ringkasan Keuangan Layout */}
                    <div className="space-y-2">
                      <div className="p-2.5 rounded-xl bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 text-white flex items-center justify-between gap-2">
                        <div>
                          <span className="text-[10px] text-slate-300 block">
                            Omset Bersih
                          </span>
                          <span className="text-sm font-extrabold font-mono-num">
                            {formatRupiah(metrics.netOmset)}
                          </span>
                        </div>
                        {totalOmsetBeforeDisc > 0 && (
                          <span className="text-[11px] text-slate-300 font-mono-num text-right">
                            Total Omset: {formatRupiah(totalOmsetBeforeDisc)}
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-2 gap-3 text-xs items-stretch">
                        <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/60 flex flex-col justify-between gap-1.5 min-w-0">
                          <div>
                            <span className="text-[10px] text-slate-500 block">QR BCA</span>
                            <span className="font-bold font-mono-num text-slate-900 block mt-0.5">
                              {formatRupiah(metrics.qrBca)}
                            </span>
                          </div>
                          {metrics.hasQrDiff ? (
                            <span className="pt-1.5 border-t border-slate-200/70 block text-[10px] font-mono-num text-orange-700 leading-snug">
                              POS: {formatRupiah(metrics.qrBcaDretail)} • QR BCA vs POS:{' '}
                              {metrics.qrBcaDiff > 0 ? '+' : '-'}
                              {formatRupiah(Math.abs(metrics.qrBcaDiff))}
                            </span>
                          ) : metrics.qrBcaDretail > 0 ? (
                            <span className="pt-1.5 border-t border-slate-200/70 block text-[10px] font-mono-num text-emerald-700 leading-snug">
                              ✓ Cocok dengan QR POS
                            </span>
                          ) : null}
                          {rec.paymentSummary?.qrBcaDiffNote?.trim() && (
                            <span className="text-[10px] text-slate-600 italic leading-snug break-words">
                              Ket: {rec.paymentSummary.qrBcaDiffNote.trim()}
                            </span>
                          )}
                        </div>

                        <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/60 flex flex-col justify-between gap-1.5 min-w-0">
                          <div>
                            <span className="text-[10px] text-slate-500 block">
                              TikTok Go
                            </span>
                            <span className="font-bold font-mono-num text-slate-900 block mt-0.5">
                              {formatRupiah(metrics.tiktokGoNet)}
                            </span>
                          </div>
                          {metrics.hasTiktokDiff ? (
                            <span className="pt-1.5 border-t border-slate-200/70 block text-[10px] font-mono-num text-orange-700 leading-snug">
                              Scan TikTok: {formatRupiah(metrics.tiktokScanAmount)} (Selisih:{' '}
                              {metrics.tiktokDiff > 0 ? '+' : '-'}
                              {formatRupiah(Math.abs(metrics.tiktokDiff))})
                            </span>
                          ) : metrics.tiktokScanAmount > 0 ? (
                            <span className="pt-1.5 border-t border-slate-200/70 block text-[10px] font-mono-num text-emerald-700 leading-snug">
                              ✓ Cocok dengan TikTok POS
                            </span>
                          ) : null}
                          {rec.paymentSummary?.tiktokGoDiffNote?.trim() && (
                            <span className="text-[10px] text-slate-600 italic leading-snug break-words">
                              Ket: {rec.paymentSummary.tiktokGoDiffNote.trim()}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-3 text-xs items-stretch">
                        <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/60 flex flex-col justify-between gap-1.5 min-w-0">
                          <div>
                            <span className="text-[10px] text-slate-500 block">GoFood</span>
                            <span className="font-bold font-mono-num text-slate-900 block mt-0.5">
                              {formatRupiah(metrics.gofood)}
                            </span>
                          </div>
                          {metrics.hasGofoodDiff ? (
                            <span className="pt-1.5 border-t border-slate-200/70 block text-[10px] font-mono-num text-orange-700 leading-snug">
                              GoFood POS: {formatRupiah(metrics.posGofood)} (Selisih:{' '}
                              {metrics.gofoodDiff > 0 ? '+' : '-'}
                              {formatRupiah(Math.abs(metrics.gofoodDiff))})
                            </span>
                          ) : metrics.posGofood > 0 ? (
                            <span className="pt-1.5 border-t border-slate-200/70 block text-[10px] font-mono-num text-emerald-700 leading-snug">
                              ✓ Cocok dengan GoFood POS
                            </span>
                          ) : null}
                        </div>

                        <div className="p-2.5 rounded-xl bg-orange-50/75 border border-orange-200/70 flex flex-col justify-between gap-1.5 min-w-0">
                          <div>
                            <span className="text-[10px] text-orange-800 font-medium block">
                              Discount Bill
                            </span>
                            <span className="font-bold font-mono-num text-orange-700 block mt-0.5">
                              {formatRupiah(metrics.discountBill)}
                            </span>
                          </div>
                        </div>
                      </div>

                      {(metrics.cashOut > 0 ||
                        metrics.cashIn > 0 ||
                        Boolean(rec.paymentSummary?.cashOutNote?.trim())) && (
                        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 text-[11px] items-stretch">
                          <div className="p-2 rounded-xl bg-red-50/75 flex flex-col justify-center gap-0.5 min-w-0">
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-red-800 font-medium whitespace-nowrap">
                                Cash Out
                              </span>
                              <span className="font-bold font-mono-num text-red-700">
                                {formatRupiah(metrics.cashOut)}
                              </span>
                            </div>
                            {rec.paymentSummary?.cashOutNote?.trim() && (
                              <span className="text-[10px] text-red-700/90 leading-snug break-words">
                                Ket: {rec.paymentSummary.cashOutNote.trim()}
                              </span>
                            )}
                          </div>
                          <div className="p-2 rounded-xl bg-sky-50/80 flex items-center justify-between gap-1 min-w-0">
                            <span className="text-sky-800 font-medium whitespace-nowrap">
                              Cash In
                            </span>
                            <span className="font-bold font-mono-num text-sky-700">
                              {formatRupiah(metrics.cashIn)}
                            </span>
                          </div>
                        </div>
                      )}

                      <div
                        className={`px-2.5 py-2 rounded-xl flex items-center justify-between text-xs ${
                          metrics.expectedCash < 0 ? 'bg-red-50' : 'bg-emerald-50'
                        }`}
                      >
                        <span
                          className={`font-semibold ${
                            metrics.expectedCash < 0 ? 'text-red-800' : 'text-emerald-800'
                          }`}
                        >
                          Cash
                        </span>
                        <span
                          className={`font-extrabold font-mono-num ${
                            metrics.expectedCash < 0 ? 'text-red-700' : 'text-emerald-700'
                          }`}
                        >
                          {formatRupiah(metrics.expectedCash)}
                        </span>
                      </div>

                      {metrics.hasPrintedCash && (
                        <div className="px-2.5 py-2 rounded-xl bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-700">
                              Cash Fisik / Manual
                            </span>
                            <span className="font-bold font-mono-num text-slate-900">
                              {formatRupiah(metrics.printedCash)}
                            </span>
                          </div>
                          {metrics.isCashMatch ? (
                            <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[10px] font-bold font-mono-num">
                              ✓ Pas dengan Omset Bersih ({formatRupiah(metrics.netOmset)})
                            </span>
                          ) : (
                            <span
                              className={`px-2 py-0.5 rounded-md text-[10px] font-bold font-mono-num ${
                                metrics.cashDiff < 0
                                  ? 'bg-red-100 text-red-800'
                                  : 'bg-orange-100 text-orange-800'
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
                        <tr className="border-b border-slate-200 text-slate-500">
                          <th className="py-1.5 text-left font-semibold">Item</th>
                          <th className="py-1.5 w-10 text-right font-semibold">Lama</th>
                          <th className="py-1.5 w-10 text-right font-semibold">Baru</th>
                          <th className="py-1.5 w-10 text-right font-semibold">Jual</th>
                          <th className="py-1.5 w-10 text-right font-semibold">Sisa</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {CIMOL_CATEGORIES.filter((cat) => cat.key !== 'kuah').map((cat) => {
                          const totalOld = rec.oldStock[cat.key] ?? 0;
                          const added = rec.addedNewStock?.[cat.key] ?? 0;
                          const base =
                            rec.baseOldStock?.[cat.key] ?? Math.max(0, totalOld - added);
                          const sold = rec.sales[cat.key] ?? 0;
                          const avail = rec.availableStock[cat.key] ?? 0;
                          return (
                            <tr key={cat.key}>
                              <td className="py-1.5 pr-1 font-medium text-slate-800 leading-tight">
                                <span>{cat.name}</span>
                              </td>
                              <td className="py-1.5 w-10 text-right font-mono-num text-slate-600">
                                {base}
                              </td>
                              <td className="py-1.5 w-10 text-right font-mono-num text-emerald-700">
                                {added > 0 ? `+${added}` : 0}
                              </td>
                              <td className="py-1.5 w-10 text-right font-mono-num text-slate-900 font-semibold">
                                {sold}
                              </td>
                              <td className="py-1.5 w-10 text-right font-mono-num font-bold text-slate-900">
                                {avail}
                              </td>
                            </tr>
                          );
                        })}

                        {rec.paperBag && (
                          <tr className="bg-slate-50 font-semibold">
                            <td className="py-1.5 pl-1.5 pr-1 text-slate-800 rounded-l-md">
                              Paper Bag
                            </td>
                            <td className="py-1.5 w-10 text-right font-mono-num text-slate-600">
                              {rec.paperBag.baseOld ??
                                Math.max(0, rec.paperBag.old - (rec.paperBag.addedNew ?? 0))}
                            </td>
                            <td className="py-1.5 w-10 text-right font-mono-num text-emerald-700">
                              {(rec.paperBag.addedNew ?? 0) > 0
                                ? `+${rec.paperBag.addedNew}`
                                : 0}
                            </td>
                            <td className="py-1.5 w-10 text-right font-mono-num text-slate-900">
                              {rec.paperBag.used}
                            </td>
                            <td className="py-1.5 w-10 pr-1.5 text-right font-mono-num text-slate-900 font-bold rounded-r-md">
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
                              <tr key={kpMeta.key} className="bg-slate-50/70">
                                <td className="py-1.5 pl-1.5 pr-1 text-slate-700">
                                  <span>{kpMeta.name}</span>
                                  {kpMeta.key === 'paperBowl' && kuahSummary && (
                                    <span className="block text-[10px] font-normal text-slate-500 font-mono-num">
                                      {kuahSummary}
                                    </span>
                                  )}
                                </td>
                                <td className="py-1.5 w-10 text-right font-mono-num text-slate-600">
                                  {base}
                                </td>
                                <td className="py-1.5 w-10 text-right font-mono-num text-emerald-700">
                                  {added > 0 ? `+${added}` : 0}
                                </td>
                                <td className="py-1.5 w-10 text-right font-mono-num text-slate-900 font-semibold">
                                  {kp.used}
                                </td>
                                <td className="py-1.5 w-10 pr-1.5 text-right font-mono-num text-slate-900 font-bold">
                                  {kp.available}
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>

                    {/* 1-line Mix footnote below packaging */}
                    {hasAnyMixSales(rec.mixSales) && rec.mixSales && (
                      <p className="text-[11px] font-mono-num text-slate-600 leading-snug">
                        Mix Terjual: <strong>{calcMixPortions(rec.mixSales)} porsi</strong> (
                        {calcMixUnits(rec.mixSales)} stok) —{' '}
                        {formatMixVariantsSummary(rec.mixSales)}
                      </p>
                    )}

                    {/* Keterangan Retur */}
                    {hasAnyReturStock(rec.returStock) && (
                      <div className="rounded-xl border border-red-200/70 bg-red-50/60 p-2.5 space-y-1.5">
                        <span className="text-[11px] font-bold text-red-800 block">
                          Keterangan Retur (Potong Stock Lama)
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {getReturSummaryItems(rec.returStock).map((it) => (
                            <span
                              key={it.key}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-red-200/80 text-[11px] font-mono-num font-semibold text-red-700"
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
                          className="h-8 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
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
                      <pre className="rounded-xl bg-slate-50 p-3 text-[11px] font-mono-num text-slate-700 whitespace-pre-wrap max-h-48 overflow-y-auto">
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-import-txt-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white shadow-xl p-4 sm:p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h3
                id="modal-import-txt-title"
                className="text-base font-bold text-slate-900"
              >
                Import Riwayat (.txt / Gambar SO)
              </h3>
              <button
                type="button"
                disabled={isImportBusy}
                onClick={() => {
                  if (isImportBusy) return;
                  clearSoImagePreview();
                  setImportModalOpen(false);
                }}
                className="w-8 h-8 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-500 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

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
            <div className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/70 p-2.5">
              <button
                type="button"
                disabled={isImportBusy}
                onClick={() => {
                  if (isImportBusy || importActionLockRef.current) return;
                  importSoImageInputRef.current?.click();
                }}
                className="w-full h-10 rounded-xl border border-dashed border-red-300 bg-red-50/70 hover:bg-red-50 text-xs sm:text-sm font-semibold text-red-700 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <ImagePlus className="w-4 h-4 text-red-600" />
                <span>
                  {isPreparingSoImage
                    ? 'Menyiapkan Gambar...'
                    : 'Impor Gambar Laporan Stock Opname'}
                </span>
              </button>

              {soImagePreviewUrl && (
                <div className="flex items-center gap-2.5 rounded-lg border border-slate-200 bg-white p-2">
                  <img
                    src={soImagePreviewUrl}
                    alt="Preview Gambar Stock Opname"
                    className="w-12 h-12 rounded-lg object-cover border border-slate-200 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-semibold text-slate-800 truncate">
                      {soImagePreviewName}
                    </p>
                    <p className="text-[11px] text-slate-600 mt-0.5 flex items-center gap-1.5">
                      <span>Gambar SO siap diproses saat Pulihkan Data ditekan.</span>
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Flow 2: Import Teks Backup (.txt / [BACKUP_DATA]) */}
            <div className="space-y-2.5 pt-1 border-t border-slate-100">
              <button
                type="button"
                disabled={isImportBusy}
                onClick={() => {
                  if (isImportBusy || importActionLockRef.current) return;
                  importFileInputRef.current?.click();
                }}
                className="w-full h-10 rounded-xl border border-dashed border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs sm:text-sm font-semibold text-slate-700 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Upload className="w-4 h-4 text-red-600" />
                <span>Pilih File Backup (.txt)</span>
              </button>

              <div className="space-y-1">
                <label
                  htmlFor="import-paste-textarea"
                  className="text-xs font-semibold text-slate-600 block"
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
                  className="w-full rounded-xl border border-slate-200 p-2.5 text-xs font-mono-num text-slate-800 focus:outline-none focus:border-red-500 disabled:bg-slate-50"
                />
              </div>
            </div>

            {importError && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
                {importError}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                disabled={isImportBusy}
                onClick={() => {
                  if (isImportBusy) return;
                  clearSoImagePreview();
                  setImportModalOpen(false);
                }}
                className="h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isImportBusy}
                onClick={() => void handleConfirmImport()}
                className="h-10 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center justify-center gap-1.5"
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

      {/* Manual Copy Fallback Modal (when browser restricts clipboard access) */}
      {manualCopyData && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-manual-copy-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white shadow-xl p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3
                id="modal-manual-copy-title"
                className="text-base font-bold text-slate-900"
              >
                Salin Manual Backup ({manualCopyData.dateDisplay})
              </h3>
              <button
                type="button"
                onClick={() => setManualCopyData(null)}
                className="w-8 h-8 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Akses clipboard otomatis dibatasi oleh browser. Pilih &amp; salin seluruh teks di bawah ini secara manual:
            </p>
            <textarea
              ref={manualCopyTextareaRef}
              readOnly
              rows={7}
              value={manualCopyData.text}
              onFocus={(e) => e.currentTarget.select()}
              onClick={(e) => e.currentTarget.select()}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-[11px] font-mono-num text-slate-800 focus:outline-none focus:border-red-500"
            />
            <div className="grid grid-cols-2 gap-2.5">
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
                className="h-10 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold cursor-pointer inline-flex items-center justify-center gap-1.5"
              >
                <Copy className="w-4 h-4" />
                <span>Coba Salin</span>
              </button>
              <button
                type="button"
                onClick={() => setManualCopyData(null)}
                className="h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold cursor-pointer"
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-delete-history-title"
        >
          <div className="w-full max-w-xs rounded-2xl bg-white shadow-xl p-4 sm:p-5 space-y-4">
            <div className="space-y-1.5">
              <h3
                id="modal-delete-history-title"
                className="text-base font-bold text-slate-900"
              >
                Hapus Catatan Riwayat?
              </h3>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                Hapus catatan riwayat tanggal{' '}
                <span className="font-semibold text-slate-900">{deleteTarget.dateDisplay}</span>?
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => {
                  onDeleteRecord(deleteTarget.id);
                  setDeleteTarget(null);
                }}
                className="h-10 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold cursor-pointer"
              >
                Hapus
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
