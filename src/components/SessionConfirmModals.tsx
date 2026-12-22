import {AlertTriangle} from 'lucide-react';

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
  if (!isOpen) return null;

  return (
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
            onClick={onSaveAndExit}
            className="w-full h-10 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold cursor-pointer"
          >
            Simpan &amp; Keluar
          </button>
          <button
            type="button"
            onClick={onDiscardAndExit}
            className="w-full h-10 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs sm:text-sm font-bold cursor-pointer"
          >
            Keluar Tanpa Simpan
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="w-full h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold cursor-pointer"
          >
            Batal
          </button>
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
  if (!isOpen) return null;

  return (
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
              {overwritesStock
                ? 'Timpa Penjualan & Stok Sesi Ini?'
                : 'Timpa Data Sesi Saat Ini?'}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Riwayat lama tetap aman. Hasil scan OCR baru akan memperbarui Draft sesi aktif:
            </p>
          </div>
        </div>
        <ul className="list-disc pl-5 space-y-1 text-xs text-amber-950 bg-amber-50 border border-amber-200 rounded-xl p-3">
          {reasons.map((reason, idx) => (
            <li key={idx}>{reason}</li>
          ))}
        </ul>
        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="h-10 px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold cursor-pointer"
          >
            Batal (Pertahankan Data Lama)
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="h-10 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs sm:text-sm font-bold cursor-pointer"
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
  if (!isOpen) return null;

  return (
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
              {hasDuplicate
                ? 'Potensi Duplikat / Selisih Sebelum Simpan'
                : 'Simpan ke Riwayat dengan Selisih?'}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Periksa catatan berikut sebelum data ini masuk ke Riwayat:
            </p>
          </div>
        </div>
        <ul className="list-disc pl-5 space-y-1 text-xs text-red-950 bg-red-50 border border-red-200 rounded-xl p-3 font-mono-num">
          {warnings.map((w, idx) => (
            <li key={idx}>{w}</li>
          ))}
        </ul>
        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="h-10 px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold cursor-pointer"
          >
            Kembali Cek
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="h-10 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs sm:text-sm font-bold cursor-pointer"
          >
            Tetap Simpan ke Riwayat
          </button>
        </div>
      </div>
    </div>
  );
}
