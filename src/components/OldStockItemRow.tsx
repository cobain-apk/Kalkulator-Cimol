import {memo, useState} from 'react';
import {Minus, Plus, X} from 'lucide-react';
import {CategoryThumbnail} from './CategoryThumbnail';
import {SafeNumericInput} from './SafeNumericInput';
import type {ItemDisplayMeta} from '../types/cimol';

interface OldStockItemRowProps {
  category: ItemDisplayMeta;
  oldValue: number;
  newValue: number;
  onOldChange: (nextValue: number) => void;
  onNewChange: (nextValue: number) => void;
  unitLabel?: string;
}

export const OldStockItemRow = memo(function OldStockItemRow({
  category,
  oldValue,
  newValue,
  onOldChange,
  onNewChange,
}: OldStockItemRowProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [draftNewValue, setDraftNewValue] = useState(newValue);

  const combinedTotal = oldValue + newValue;
  const hasNewStock = newValue > 0;

  const openModal = () => {
    setDraftNewValue(newValue);
    setModalOpen(true);
  };

  const handleConfirmModal = () => {
    onNewChange(Math.max(0, draftNewValue));
    setModalOpen(false);
  };

  return (
    <>
      <div
        className={`space-y-2 transition-colors ${
          hasNewStock
            ? 'border border-emerald-200 bg-emerald-50/50 rounded-xl px-3 py-3 my-1.5'
            : 'py-3 first:pt-1 last:pb-1'
        }`}
      >
        {/* Top Row: Thumbnail + Item Name + Right-Aligned Stepper */}
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className="shrink-0">
              <CategoryThumbnail category={category} size="sm" rounded="xl" />
            </div>

            <div className="min-w-0 flex-1 space-y-0.5">
              <h3 className="text-sm sm:text-base font-bold text-slate-900 leading-tight break-words">
                {category.name}
              </h3>
              <p className="hidden sm:block text-xs font-mono-num text-slate-600 whitespace-nowrap">
                Lama: {oldValue} • Baru:{' '}
                <span className={hasNewStock ? 'font-bold text-emerald-700' : 'text-slate-600'}>
                  {hasNewStock ? `+${newValue}` : 0}
                </span>{' '}
                • <strong className="font-bold text-slate-900">Total: {combinedTotal}</strong>
              </p>
            </div>
          </div>

          <div className="flex items-center h-9 w-[104px] sm:w-[126px] rounded-lg border border-slate-200 bg-white overflow-hidden shrink-0">
            <button
              type="button"
              onClick={() => onOldChange(Math.max(0, oldValue - 1))}
              disabled={oldValue <= 0}
              aria-label={`Kurangi Stock Lama ${category.name}`}
              className="w-8 sm:w-9 h-9 flex items-center justify-center text-slate-700 hover:bg-slate-100 disabled:text-slate-300 disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed shrink-0"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>

            <SafeNumericInput
              ariaLabel={`Stock Lama ${category.name}`}
              value={oldValue}
              onChange={onOldChange}
              className="flex-1 min-w-0 h-9 text-center text-sm font-bold font-mono-num text-slate-900 bg-transparent border-x border-slate-200 focus:outline-none focus:bg-red-50/40"
            />

            <button
              type="button"
              onClick={() => onOldChange(oldValue + 1)}
              aria-label={`Tambah Stock Lama ${category.name}`}
              className="w-8 sm:w-9 h-9 flex items-center justify-center text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Mobile Single-Line Stock Info */}
        <p className="sm:hidden pl-1 text-[11px] font-mono-num text-slate-600 truncate">
          Lama: {oldValue} • Baru:{' '}
          <span className={hasNewStock ? 'font-bold text-emerald-700' : 'text-slate-600'}>
            {hasNewStock ? `+${newValue}` : 0}
          </span>{' '}
          • <strong className="font-bold text-slate-900">Total: {combinedTotal}</strong>
        </p>

        {/* Bottom Row: Compact Single-Line Pill on Left + Quick Stepper Buttons (-10, +5, +10) Aligned Right */}
        <div className="flex items-center justify-between gap-2 sm:pl-[50px]">
          <button
            type="button"
            onClick={openModal}
            className={`inline-flex items-center gap-1 whitespace-nowrap text-xs px-2.5 sm:px-3 py-1.5 rounded-full transition-colors cursor-pointer shrink-0 ${
              hasNewStock
                ? 'border border-emerald-500 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-bold'
                : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-semibold'
            }`}
          >
            <Plus className="w-3 h-3 shrink-0" />
            <span>{hasNewStock ? `Edit Stok Baru (${newValue})` : 'Stok Baru'}</span>
          </button>

          <div className="grid grid-cols-3 gap-1 w-[104px] sm:w-[126px] shrink-0">
            <button
              type="button"
              onClick={() => onOldChange(Math.max(0, oldValue - 10))}
              disabled={oldValue <= 0}
              className="h-7 rounded-md bg-slate-100 hover:bg-slate-200 disabled:opacity-40 text-[11px] font-semibold font-mono-num text-slate-700 cursor-pointer disabled:cursor-not-allowed text-center"
            >
              -10
            </button>
            <button
              type="button"
              onClick={() => onOldChange(oldValue + 5)}
              className="h-7 rounded-md bg-slate-100 hover:bg-slate-200 text-[11px] font-semibold font-mono-num text-slate-700 cursor-pointer text-center"
            >
              +5
            </button>
            <button
              type="button"
              onClick={() => onOldChange(oldValue + 10)}
              className="h-7 rounded-md bg-slate-100 hover:bg-slate-200 text-[11px] font-semibold font-mono-num text-slate-700 cursor-pointer text-center"
            >
              +10
            </button>
          </div>
        </div>
      </div>

      {/* Modal Pop-up Input Stok Baru */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby={`modal-stok-baru-${category.key}`}
        >
          <div className="w-full max-w-xs rounded-2xl bg-white shadow-xl p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3
                id={`modal-stok-baru-${category.key}`}
                className="text-base font-bold text-slate-900 truncate"
              >
                Stok Baru — {category.name}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Tutup modal"
                className="w-8 h-8 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center h-11 rounded-xl border border-slate-300 bg-white overflow-hidden">
                <button
                  type="button"
                  onClick={() => setDraftNewValue((v) => Math.max(0, v - 1))}
                  disabled={draftNewValue <= 0}
                  className="w-11 h-11 flex items-center justify-center text-slate-700 hover:bg-slate-100 disabled:text-slate-300 cursor-pointer"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <SafeNumericInput
                  ariaLabel={`Stok Baru ${category.name}`}
                  value={draftNewValue}
                  onChange={setDraftNewValue}
                  className="flex-1 h-11 text-center text-lg font-bold font-mono-num text-slate-900 border-x border-slate-200 focus:outline-none focus:bg-emerald-50/40"
                />
                <button
                  type="button"
                  onClick={() => setDraftNewValue((v) => v + 1)}
                  className="w-11 h-11 flex items-center justify-center text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setDraftNewValue((v) => Math.max(0, v - 10))}
                  disabled={draftNewValue <= 0}
                  className="h-9 rounded-lg bg-slate-100 hover:bg-slate-200 disabled:opacity-40 text-xs font-bold font-mono-num text-slate-700 cursor-pointer"
                >
                  -10
                </button>
                <button
                  type="button"
                  onClick={() => setDraftNewValue((v) => v + 5)}
                  className="h-9 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-xs font-bold font-mono-num text-emerald-800 cursor-pointer"
                >
                  +5
                </button>
                <button
                  type="button"
                  onClick={() => setDraftNewValue((v) => v + 10)}
                  className="h-9 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-xs font-bold font-mono-num text-emerald-800 cursor-pointer"
                >
                  +10
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmModal}
                className="h-10 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold cursor-pointer"
              >
                Oke
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
});
