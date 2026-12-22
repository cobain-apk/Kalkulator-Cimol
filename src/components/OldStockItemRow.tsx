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
        className={`space-y-2.5 py-3.5 first:pt-1.5 last:pb-1 transition-colors ${
          hasNewStock ? 'bg-emerald-50/45 -mx-3.5 px-3.5 sm:-mx-5 sm:px-5' : ''
        }`}
      >
        {/* Top Row: Thumbnail + Item Name + Right-Aligned Stepper */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className="shrink-0">
              <CategoryThumbnail category={category} size="sm" rounded="xl" />
            </div>

            <div className="min-w-0 flex-1 space-y-0.5">
              <h3 className="text-[15px] sm:text-base font-bold text-slate-900 leading-snug break-words">
                {category.name}
              </h3>
              <p className="hidden sm:block text-xs text-slate-500 whitespace-nowrap tabular-nums">
                {hasNewStock ? (
                  <>
                    Lama {oldValue} <span className="text-slate-300 mx-1">·</span>{' '}
                    <span className="font-semibold text-emerald-700">+{newValue} Baru</span>{' '}
                    <span className="text-slate-300 mx-1">·</span>{' '}
                    <strong className="font-semibold text-slate-800">Total {combinedTotal}</strong>
                  </>
                ) : (
                  <span>Total stok {combinedTotal}</span>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center h-10 w-[114px] sm:w-[128px] rounded-xl border border-slate-200 bg-white overflow-hidden shrink-0">
            <button
              type="button"
              onClick={() => onOldChange(Math.max(0, oldValue - 1))}
              disabled={oldValue <= 0}
              aria-label={`Kurangi Stock Lama ${category.name}`}
              className="w-9 h-10 flex items-center justify-center text-slate-700 hover:bg-slate-100 disabled:text-slate-300 disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed shrink-0"
            >
              <Minus className="w-4 h-4" />
            </button>

            <SafeNumericInput
              ariaLabel={`Stock Lama ${category.name}`}
              value={oldValue}
              onChange={onOldChange}
              className="flex-1 min-w-0 h-10 text-center text-sm font-bold font-mono-num text-slate-900 bg-transparent border-x border-slate-200 focus:outline-none focus:bg-red-50/40"
            />

            <button
              type="button"
              onClick={() => onOldChange(oldValue + 1)}
              aria-label={`Tambah Stock Lama ${category.name}`}
              className="w-9 h-10 flex items-center justify-center text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mobile Single-Line Stock Info */}
        <p className="sm:hidden pl-0.5 text-xs text-slate-500 truncate tabular-nums">
          {hasNewStock ? (
            <>
              Lama {oldValue} <span className="text-slate-300 mx-1">·</span>{' '}
              <span className="font-semibold text-emerald-700">+{newValue} Baru</span>{' '}
              <span className="text-slate-300 mx-1">·</span>{' '}
              <strong className="font-semibold text-slate-800">Total {combinedTotal}</strong>
            </>
          ) : (
            <span>Total stok {combinedTotal}</span>
          )}
        </p>

        {/* Bottom Row: Compact Action on Left + Quick Stepper Buttons (-10, +5, +10) Aligned Right */}
        <div className="flex items-center justify-between gap-2 sm:pl-[50px]">
          <button
            type="button"
            onClick={openModal}
            className={`inline-flex items-center gap-1 whitespace-nowrap text-xs px-3 h-8 rounded-lg border transition-colors cursor-pointer shrink-0 ${
              hasNewStock
                ? 'border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-semibold'
                : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-medium'
            }`}
          >
            <Plus className="w-3.5 h-3.5 shrink-0" />
            <span>{hasNewStock ? `Stok Baru (${newValue})` : 'Stok Baru'}</span>
          </button>

          <div className="grid grid-cols-3 gap-1 w-[114px] sm:w-[128px] shrink-0">
            <button
              type="button"
              onClick={() => onOldChange(Math.max(0, oldValue - 10))}
              disabled={oldValue <= 0}
              className="h-8 rounded-lg bg-slate-100/90 hover:bg-slate-200 disabled:opacity-40 text-xs font-medium font-mono-num text-slate-700 cursor-pointer disabled:cursor-not-allowed text-center"
            >
              -10
            </button>
            <button
              type="button"
              onClick={() => onOldChange(oldValue + 5)}
              className="h-8 rounded-lg bg-slate-100/90 hover:bg-slate-200 text-xs font-medium font-mono-num text-slate-700 cursor-pointer text-center"
            >
              +5
            </button>
            <button
              type="button"
              onClick={() => onOldChange(oldValue + 10)}
              className="h-8 rounded-lg bg-slate-100/90 hover:bg-slate-200 text-xs font-medium font-mono-num text-slate-700 cursor-pointer text-center"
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
