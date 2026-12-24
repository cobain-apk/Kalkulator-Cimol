import {AlertTriangle} from 'lucide-react';
import {useModalBehavior} from '../hooks/useModalBehavior';

interface SoUnsavedExitModalProps {
  isOpen: boolean;
  onSaveAndExit: () => void;
  onDiscardAndExit: () => void;
  onCancel: () => void;
}

export function SoUnsavedExitModal({
  isOpen,
  onSaveAndExit,
  onDiscardAndExit,
  onCancel,
}: SoUnsavedExitModalProps) {
  const {maxSheetHeight} = useModalBehavior(isOpen, onCancel);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-xs p-0 sm:p-4 no-print"
      role="dialog"
      aria-modal="true"
      aria-labelledby="so-unsaved-exit-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onCancel();
        }
      }}
    >
      <div
        style={maxSheetHeight ? {maxHeight: maxSheetHeight} : undefined}
        className="w-full sm:max-w-sm max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-slate-900 shadow-[0_20px_50px_-12px_rgba(15,23,42,0.22)] dark:shadow-2xl border border-slate-200/65 dark:border-slate-800 overflow-hidden animate-sheet-up sm:animate-pop-in"
      >
        <div className="sm:hidden w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-2.5 shrink-0" />
        <div className="p-5 overflow-y-auto overscroll-contain space-y-4 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-5">
          <div className="space-y-1.5">
            <h3
              id="so-unsaved-exit-title"
              className="text-base font-extrabold text-slate-900 dark:text-slate-100"
            >
              Save DATA sebelum keluar OPNAME ?
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Perubahan pada lembar Stock Opname belum disimpan ke Riwayat.
            </p>
          </div>
          <div className="flex flex-col gap-2 pt-1">
            <button
              type="button"
              onClick={onSaveAndExit}
              className="w-full min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white text-xs sm:text-sm font-bold cursor-pointer transition-all"
            >
              Simpan &amp; Keluar
            </button>
            <button
              type="button"
              onClick={onDiscardAndExit}
              className="w-full min-h-[44px] rounded-xl bg-red-50 hover:bg-red-100 dark:bg-red-950/50 dark:hover:bg-red-950/80 active:scale-[0.99] border border-red-200 dark:border-red-800/70 text-red-700 dark:text-red-300 text-xs sm:text-sm font-bold cursor-pointer transition-all"
            >
              Keluar Tanpa Simpan
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 active:scale-[0.99] text-slate-700 dark:text-slate-200 text-xs sm:text-sm font-semibold cursor-pointer transition-all"
            >
              Batal
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface OcrOverwriteConfirmModalProps {
  isOpen: boolean;
  overwritesStock: boolean;
  reasons: string[];
  onCancel: () => void;
  onConfirm: () => void;
}

export function OcrOverwriteConfirmModal({
  isOpen,
  overwritesStock,
  reasons,
  onCancel,
  onConfirm,
}: OcrOverwriteConfirmModalProps) {
  const {maxSheetHeight} = useModalBehavior(isOpen, onCancel);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-xs p-0 sm:p-4 no-print"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ocr-overwrite-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onCancel();
        }
      }}
    >
      <div
        style={maxSheetHeight ? {maxHeight: maxSheetHeight} : undefined}
        className="w-full sm:max-w-md max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-slate-900 shadow-[0_20px_50px_-12px_rgba(15,23,42,0.22)] dark:shadow-2xl border border-slate-200/65 dark:border-slate-800 overflow-hidden animate-sheet-up sm:animate-pop-in"
      >
        <div className="sm:hidden w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-2.5 shrink-0" />
        <div className="p-5 overflow-y-auto overscroll-contain flex-1 space-y-4">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <h3
                id="ocr-overwrite-title"
                className="text-base font-extrabold text-slate-900 dark:text-slate-100"
              >
                {overwritesStock
                  ? 'Timpa Penjualan & Stok Sesi Ini?'
                  : 'Timpa Data Sesi Saat Ini?'}
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                Riwayat lama tetap aman. Hasil scan OCR baru akan memperbarui Draft sesi aktif:
              </p>
            </div>
          </div>
          <ul className="list-disc pl-5 space-y-1 text-xs text-amber-950 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800/60 rounded-xl p-3">
            {reasons.map((reason, idx) => (
              <li key={idx}>{reason}</li>
            ))}
          </ul>
        </div>
        <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/85 dark:bg-slate-800/60 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 shrink-0 pb-[calc(0.875rem+env(safe-area-inset-bottom,0px))] sm:pb-3.5">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[44px] sm:min-h-[40px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs sm:text-sm font-semibold cursor-pointer"
          >
            Batal (Pertahankan Data Lama)
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="min-h-[44px] sm:min-h-[40px] px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs sm:text-sm font-bold cursor-pointer"
          >
            Ya, Terapkan Hasil OCR
          </button>
        </div>
      </div>
    </div>
  );
}

interface SaveRiskConfirmModalProps {
  isOpen: boolean;
  hasDuplicate: boolean;
  warnings: string[];
  onCancel: () => void;
  onConfirm: () => void;
}

export function SaveRiskConfirmModal({
  isOpen,
  hasDuplicate,
  warnings,
  onCancel,
  onConfirm,
}: SaveRiskConfirmModalProps) {
  const {maxSheetHeight} = useModalBehavior(isOpen, onCancel);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-xs p-0 sm:p-4 no-print"
      role="dialog"
      aria-modal="true"
      aria-labelledby="save-risk-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onCancel();
        }
      }}
    >
      <div
        style={maxSheetHeight ? {maxHeight: maxSheetHeight} : undefined}
        className="w-full sm:max-w-md max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-slate-900 shadow-[0_20px_50px_-12px_rgba(15,23,42,0.22)] dark:shadow-2xl border border-slate-200/65 dark:border-slate-800 overflow-hidden animate-sheet-up sm:animate-pop-in"
      >
        <div className="sm:hidden w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-2.5 shrink-0" />
        <div className="p-5 overflow-y-auto overscroll-contain flex-1 space-y-4">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <h3
                id="save-risk-title"
                className="text-base font-extrabold text-slate-900 dark:text-slate-100"
              >
                {hasDuplicate
                  ? 'Potensi Duplikat / Selisih Sebelum Simpan'
                  : 'Simpan ke Riwayat dengan Selisih?'}
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                Periksa catatan berikut sebelum data ini masuk ke Riwayat:
              </p>
            </div>
          </div>
          <ul className="list-disc pl-5 space-y-1 text-xs text-red-950 dark:text-red-200 bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-800/60 rounded-xl p-3 font-mono-num">
            {warnings.map((w, idx) => (
              <li key={idx}>{w}</li>
            ))}
          </ul>
        </div>
        <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/85 dark:bg-slate-800/60 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 shrink-0 pb-[calc(0.875rem+env(safe-area-inset-bottom,0px))] sm:pb-3.5">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[44px] sm:min-h-[40px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs sm:text-sm font-semibold cursor-pointer"
          >
            Kembali Cek
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="min-h-[44px] sm:min-h-[40px] px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs sm:text-sm font-bold cursor-pointer"
          >
            Tetap Simpan ke Riwayat
          </button>
        </div>
      </div>
    </div>
  );
}

