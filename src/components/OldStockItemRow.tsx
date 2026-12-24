import {memo, useRef, useState} from 'react';
import {ArrowRight, Check, Minus, Plus, RotateCcw, X} from 'lucide-react';
import {useModalBehavior} from '../hooks/useModalBehavior';
import {CategoryThumbnail} from './CategoryThumbnail';
import {SafeNumericInput} from './SafeNumericInput';
import type {ItemDisplayMeta} from '../types/cimol';

export interface StokBaruModalStepInfo {
  index: number;
  total: number;
  nextLabel?: string;
}

export interface StokBaruModalProps {
  isOpen: boolean;
  category: ItemDisplayMeta;
  oldValue: number;
  initialNewValue: number;
  stepInfo?: StokBaruModalStepInfo;
  onClose: () => void;
  onConfirm: (nextNewValue: number) => void;
  onConfirmAndNext?: (nextNewValue: number) => void;
}

function getShortNextLabel(label: string): string {
  return label
    .replace(/^Cimol\s+/i, '')
    .replace(/\s*\(Kuah\)$/i, '')
    .trim();
}

export function StokBaruModal({
  isOpen,
  category,
  oldValue,
  initialNewValue,
  stepInfo,
  onClose,
  onConfirm,
  onConfirmAndNext,
}: StokBaruModalProps) {
  const [prevOpen, setPrevOpen] = useState(isOpen);
  const [prevItemKey, setPrevItemKey] = useState(category.key);
  const [draftNewValue, setDraftNewValue] = useState(initialNewValue);
  const inputWrapRef = useRef<HTMLDivElement | null>(null);

  if (isOpen !== prevOpen || (isOpen && category.key !== prevItemKey)) {
    setPrevOpen(isOpen);
    setPrevItemKey(category.key);
    setDraftNewValue(initialNewValue);
  }

  const {keyboardInset, maxSheetHeight} = useModalBehavior(isOpen, onClose);

  if (!isOpen) return null;

  const safeOld = Number.isFinite(oldValue) ? Math.max(0, Math.round(oldValue)) : 0;
  const cleanDraft = Number.isFinite(draftNewValue)
    ? Math.max(0, Math.round(draftNewValue))
    : 0;
  const previewTotal = safeOld + cleanDraft;
  const hasNextStep = Boolean(stepInfo?.nextLabel && onConfirmAndNext);

  const handleConfirm = () => {
    onConfirm(cleanDraft);
  };

  const handleConfirmAndNext = () => {
    if (!onConfirmAndNext) return;
    onConfirmAndNext(cleanDraft);
    const inputEl = inputWrapRef.current?.querySelector('input');
    if (inputEl && document.activeElement !== inputEl) {
      try {
        inputEl.focus();
      } catch {
        // Ignore focus errors on restricted browsers
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-xs p-0 sm:p-4"
      style={keyboardInset > 0 ? {paddingBottom: keyboardInset} : undefined}
      role="dialog"
      aria-modal="true"
      aria-labelledby={`modal-stok-baru-${category.key}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleConfirm();
        }}
        style={maxSheetHeight ? {maxHeight: maxSheetHeight} : undefined}
        className="w-full sm:max-w-sm max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden animate-sheet-up sm:animate-pop-in"
      >
        <div className="sm:hidden w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-2.5 shrink-0" />

        {/* Sticky Header with Quick Selesai + Close */}
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <h3
              id={`modal-stok-baru-${category.key}`}
              className="text-base font-bold text-slate-900 dark:text-slate-100 truncate"
            >
              Stok Baru — {category.name}
            </h3>
            <p className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 mt-0.5 truncate">
              {stepInfo && (
                <>
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    {stepInfo.index + 1}/{stepInfo.total}
                  </span>
                  <span className="text-slate-300 dark:text-slate-600 mx-1">·</span>
                </>
              )}
              Lama {safeOld} + Baru{' '}
              <strong className="text-emerald-700 dark:text-emerald-400">{cleanDraft}</strong> ={' '}
              <strong className="text-slate-900 dark:text-slate-100">Total {previewTotal}</strong>
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="submit"
              className="h-9 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.98] text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer transition-all"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Selesai</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup modal"
              className="w-9 h-9 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-500 dark:text-slate-400 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="p-4 overflow-y-auto overscroll-contain space-y-3">
          <div
            ref={inputWrapRef}
            className="flex items-center h-12 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950/75 overflow-hidden"
          >
            <button
              type="button"
              onClick={() => setDraftNewValue((v) => Math.max(0, v - 1))}
              disabled={draftNewValue <= 0}
              aria-label={`Kurangi draft Stok Baru ${category.name}`}
              className="w-12 h-12 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700 disabled:text-slate-300 dark:disabled:text-slate-600 cursor-pointer disabled:cursor-not-allowed transition-colors"
            >
              <Minus className="w-4 h-4" />
            </button>
            <SafeNumericInput
              ariaLabel={`Stok Baru ${category.name}`}
              value={draftNewValue}
              onChange={setDraftNewValue}
              resetKey={category.key}
              autoFocus={true}
              enterKeyHint="done"
              allowFormSubmit={true}
              onEnter={handleConfirm}
              className="flex-1 min-w-0 h-12 text-center text-xl font-extrabold font-mono-num text-slate-900 dark:text-slate-100 bg-transparent border-x border-slate-200 dark:border-slate-700 focus:outline-none focus:bg-emerald-50/40 dark:focus:bg-emerald-950/35"
            />
            <button
              type="button"
              onClick={() => setDraftNewValue((v) => v + 1)}
              aria-label={`Tambah draft Stok Baru ${category.name}`}
              className="w-12 h-12 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700 cursor-pointer transition-colors"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-4 gap-2">
            <button
              type="button"
              onClick={() => setDraftNewValue(0)}
              disabled={draftNewValue <= 0}
              className="h-11 rounded-xl bg-slate-100 hover:bg-slate-200 active:bg-slate-300 dark:bg-slate-800 dark:hover:bg-slate-700 dark:active:bg-slate-600 disabled:opacity-40 text-xs font-bold text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-1 cursor-pointer disabled:cursor-not-allowed transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>0</span>
            </button>
            <button
              type="button"
              onClick={() => setDraftNewValue((v) => Math.max(0, v - 10))}
              disabled={draftNewValue <= 0}
              className="h-11 rounded-xl bg-slate-100 hover:bg-slate-200 active:bg-slate-300 dark:bg-slate-800 dark:hover:bg-slate-700 dark:active:bg-slate-600 disabled:opacity-40 text-xs font-bold font-mono-num text-slate-700 dark:text-slate-200 cursor-pointer disabled:cursor-not-allowed transition-colors"
            >
              -10
            </button>
            <button
              type="button"
              onClick={() => setDraftNewValue((v) => v + 5)}
              className="h-11 rounded-xl bg-emerald-50 hover:bg-emerald-100 active:bg-emerald-200 dark:bg-emerald-950/50 dark:hover:bg-emerald-950/80 dark:active:bg-emerald-900/80 dark:border dark:border-emerald-800/60 text-xs font-bold font-mono-num text-emerald-800 dark:text-emerald-300 cursor-pointer transition-colors"
            >
              +5
            </button>
            <button
              type="button"
              onClick={() => setDraftNewValue((v) => v + 10)}
              className="h-11 rounded-xl bg-emerald-50 hover:bg-emerald-100 active:bg-emerald-200 dark:bg-emerald-950/50 dark:hover:bg-emerald-950/80 dark:active:bg-emerald-900/80 dark:border dark:border-emerald-800/60 text-xs font-bold font-mono-num text-emerald-800 dark:text-emerald-300 cursor-pointer transition-colors"
            >
              +10
            </button>
          </div>
        </div>

        {/* Sticky Bottom Bar */}
        <div
          className={`px-4 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/85 dark:bg-slate-800/60 shrink-0 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] sm:pb-3 ${
            hasNextStep ? 'flex items-center gap-2' : 'grid grid-cols-2 gap-2.5'
          }`}
        >
          <button
            type="button"
            onClick={onClose}
            className={`h-11 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 active:scale-[0.99] text-slate-700 dark:text-slate-200 text-sm font-semibold cursor-pointer transition-all ${
              hasNextStep ? 'px-3.5 shrink-0' : ''
            }`}
          >
            Batal
          </button>
          {hasNextStep && stepInfo?.nextLabel ? (
            <>
              <button
                type="submit"
                className="h-11 px-3.5 rounded-xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-950/80 active:scale-[0.99] text-emerald-800 dark:text-emerald-300 text-sm font-bold inline-flex items-center justify-center gap-1 cursor-pointer transition-all shrink-0"
              >
                <Check className="w-4 h-4 shrink-0" />
                <span>Oke</span>
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleConfirmAndNext}
                className="flex-1 min-w-0 h-11 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white text-sm font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-all shadow-xs"
              >
                <span className="truncate">
                  Lanjut: {getShortNextLabel(stepInfo.nextLabel)}
                </span>
                <ArrowRight className="w-4 h-4 shrink-0" />
              </button>
            </>
          ) : (
            <button
              type="submit"
              className="h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white text-sm font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-all shadow-xs"
            >
              <Check className="w-4 h-4" />
              <span>Oke</span>
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

interface OldStockItemRowProps {
  category: ItemDisplayMeta;
  oldValue: number;
  newValue: number;
  onOldChange: (nextValue: number) => void;
  onNewChange: (nextValue: number) => void;
  onOpenNewModal?: () => void;
  unitLabel?: string;
}

export const OldStockItemRow = memo(function OldStockItemRow({
  category,
  oldValue,
  newValue,
  onOldChange,
  onNewChange,
  onOpenNewModal,
}: OldStockItemRowProps) {
  const [localModalOpen, setLocalModalOpen] = useState(false);

  const safeOldValue = Number.isFinite(oldValue) ? Math.max(0, Math.round(oldValue)) : 0;
  const safeNewValue = Number.isFinite(newValue) ? Math.max(0, Math.round(newValue)) : 0;
  const combinedTotal = safeOldValue + safeNewValue;
  const hasNewStock = safeNewValue > 0;

  const handleOpenModal = () => {
    if (onOpenNewModal) {
      onOpenNewModal();
    } else {
      setLocalModalOpen(true);
    }
  };

  return (
    <>
      <div
        className={`py-4 first:pt-1.5 last:pb-1 transition-colors ${
          hasNewStock ? 'bg-emerald-50/35 dark:bg-emerald-950/20 -mx-4 px-4 sm:-mx-5 sm:px-5' : ''
        }`}
      >
        {/* Top Row: Thumbnail + Item Name + Right-Aligned Stepper */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className="shrink-0">
              <CategoryThumbnail category={category} size="sm" rounded="xl" />
            </div>

            <div className="min-w-0 flex-1 space-y-0.5">
              <h3 className="text-[15px] sm:text-base font-bold text-slate-900 dark:text-slate-100 leading-snug break-words">
                {category.name}
              </h3>
              <p className="hidden sm:block text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap tabular-nums">
                {hasNewStock ? (
                  <>
                    Lama {safeOldValue} <span className="text-slate-300 dark:text-slate-600 mx-1">·</span>{' '}
                    <span className="font-semibold text-emerald-700 dark:text-emerald-400">+{safeNewValue} Baru</span>{' '}
                    <span className="text-slate-300 dark:text-slate-600 mx-1">·</span>{' '}
                    <strong className="font-semibold text-slate-800 dark:text-slate-200">Total {combinedTotal}</strong>
                  </>
                ) : (
                  <span>Total stok {combinedTotal}</span>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center h-11 sm:h-10 w-[124px] sm:w-[128px] rounded-xl border border-slate-300/80 dark:border-slate-700/80 bg-slate-100/75 dark:bg-slate-950/70 shadow-[0_1px_1px_rgba(15,23,42,0.03)] dark:shadow-none overflow-hidden shrink-0">
            <button
              type="button"
              onClick={() => onOldChange(Math.max(0, safeOldValue - 1))}
              disabled={safeOldValue <= 0}
              aria-label={`Kurangi Stock Lama ${category.name}`}
              className="w-10 sm:w-9 h-11 sm:h-10 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700 disabled:text-slate-300 dark:disabled:text-slate-600 disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed shrink-0 transition-colors"
            >
              <Minus className="w-4 h-4" />
            </button>

            <SafeNumericInput
              ariaLabel={`Stock Lama ${category.name}`}
              value={safeOldValue}
              onChange={onOldChange}
              className="flex-1 min-w-0 h-11 sm:h-10 text-center text-base sm:text-sm font-bold font-mono-num text-slate-900 dark:text-slate-100 bg-white dark:bg-transparent border-x border-slate-200/90 dark:border-slate-700/80 focus:outline-none focus:bg-red-50/40 dark:focus:bg-red-950/30"
            />

            <button
              type="button"
              onClick={() => onOldChange(safeOldValue + 1)}
              aria-label={`Tambah Stock Lama ${category.name}`}
              className="w-10 sm:w-9 h-11 sm:h-10 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700 cursor-pointer shrink-0 transition-colors"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mobile Single-Line Stock Info */}
        <p className="sm:hidden mt-2 pl-0.5 text-xs text-slate-500 dark:text-slate-400 truncate tabular-nums">
          {hasNewStock ? (
            <>
              Lama {safeOldValue} <span className="text-slate-300 dark:text-slate-600 mx-1">·</span>{' '}
              <span className="font-semibold text-emerald-700 dark:text-emerald-400">+{safeNewValue} Baru</span>{' '}
              <span className="text-slate-300 dark:text-slate-600 mx-1">·</span>{' '}
              <strong className="font-semibold text-slate-800 dark:text-slate-200">Total {combinedTotal}</strong>
            </>
          ) : (
            <span>Total stok {combinedTotal}</span>
          )}
        </p>

        {/* Bottom Row: Compact Action on Left + Quick Stepper Buttons (-10, +5, +10) Aligned Right */}
        <div className="mt-3.5 sm:mt-3 flex items-center justify-between gap-2 sm:pl-[50px]">
          <button
            type="button"
            onClick={handleOpenModal}
            className={`inline-flex items-center gap-1 whitespace-nowrap text-xs px-3.5 h-10 sm:h-8 rounded-xl sm:rounded-lg border transition-all active:scale-[0.98] cursor-pointer shrink-0 ${
              hasNewStock
                ? 'border-emerald-300/80 dark:border-emerald-800/60 bg-emerald-50 dark:bg-emerald-950/45 hover:bg-emerald-100/80 dark:hover:bg-emerald-950/75 text-emerald-800 dark:text-emerald-300 font-semibold'
                : 'border-slate-300/75 dark:border-slate-700/55 bg-white dark:bg-slate-800/70 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-semibold shadow-[0_1px_1px_rgba(15,23,42,0.03)] dark:shadow-none'
            }`}
          >
            <Plus className="w-3.5 h-3.5 shrink-0" />
            <span>{hasNewStock ? `Stok Baru (${safeNewValue})` : 'Stok Baru'}</span>
          </button>

          <div className="grid grid-cols-3 gap-1 w-[124px] sm:w-[128px] shrink-0">
            <button
              type="button"
              onClick={() => onOldChange(Math.max(0, safeOldValue - 10))}
              disabled={safeOldValue <= 0}
              className="h-10 sm:h-8 rounded-xl sm:rounded-lg bg-slate-100 hover:bg-slate-200/85 active:bg-slate-300/70 border border-slate-200/75 dark:border-transparent dark:bg-slate-800 dark:hover:bg-slate-700 dark:active:bg-slate-600 disabled:opacity-40 text-xs font-semibold font-mono-num text-slate-700 dark:text-slate-200 cursor-pointer disabled:cursor-not-allowed text-center transition-colors"
            >
              -10
            </button>
            <button
              type="button"
              onClick={() => onOldChange(safeOldValue + 5)}
              className="h-10 sm:h-8 rounded-xl sm:rounded-lg bg-slate-100 hover:bg-slate-200/85 active:bg-slate-300/70 border border-slate-200/75 dark:border-transparent dark:bg-slate-800 dark:hover:bg-slate-700 dark:active:bg-slate-600 text-xs font-semibold font-mono-num text-slate-700 dark:text-slate-200 cursor-pointer text-center transition-colors"
            >
              +5
            </button>
            <button
              type="button"
              onClick={() => onOldChange(safeOldValue + 10)}
              className="h-10 sm:h-8 rounded-xl sm:rounded-lg bg-slate-100 hover:bg-slate-200/85 active:bg-slate-300/70 border border-slate-200/75 dark:border-transparent dark:bg-slate-800 dark:hover:bg-slate-700 dark:active:bg-slate-600 text-xs font-semibold font-mono-num text-slate-700 dark:text-slate-200 cursor-pointer text-center transition-colors"
            >
              +10
            </button>
          </div>
        </div>
      </div>

      {!onOpenNewModal && (
        <StokBaruModal
          isOpen={localModalOpen}
          category={category}
          oldValue={oldValue}
          initialNewValue={newValue}
          onClose={() => setLocalModalOpen(false)}
          onConfirm={(nextVal) => {
            onNewChange(nextVal);
            setLocalModalOpen(false);
          }}
        />
      )}
    </>
  );
});
