import {memo} from 'react';
import {Check, Minus, Plus} from 'lucide-react';
import {CategoryThumbnail} from './CategoryThumbnail';
import {SafeNumericInput} from './SafeNumericInput';
import type {ItemDisplayMeta} from '../types/cimol';

interface StepperInputRowProps {
  category: ItemDisplayMeta;
  value: number;
  onChange: (nextValue: number) => void;
  contextLine?: string;
  extraLine?: string;
  errorLine?: string;
  isMismatch?: boolean;
  showMatchBadge?: boolean;
  cardMode?: boolean;
  showQuickAdd?: boolean;
  thumbnailSize?: 'xs' | 'sm' | 'md';
  thumbnailRounded?: 'full' | 'lg' | 'xl';
  actionButton?: {
    label: string;
    onClick: () => void;
  };
}

export const StepperInputRow = memo(function StepperInputRow({
  category,
  value,
  onChange,
  contextLine,
  extraLine,
  errorLine,
  isMismatch = false,
  showMatchBadge = false,
  cardMode = false,
  showQuickAdd = false,
  thumbnailSize = 'sm',
  thumbnailRounded = 'xl',
  actionButton,
}: StepperInputRowProps) {
  const isCard = cardMode;
  const hasBottomDetails = Boolean(contextLine || extraLine || errorLine);

  const containerClass = isCard
    ? isMismatch
      ? 'rounded-xl border border-red-200/90 dark:border-red-800/75 bg-red-50/60 dark:bg-red-950/35 p-3.5 space-y-2 transition-colors'
      : 'rounded-xl border border-slate-200/65 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-2 transition-colors'
    : isMismatch
      ? '-mx-4 px-4 sm:-mx-5 sm:px-5 py-3.5 bg-red-50/60 dark:bg-red-950/30 space-y-1.5 transition-colors'
      : 'py-3.5 first:pt-1 last:pb-1 space-y-1.5 transition-colors';

  return (
    <div
      data-mismatch={isMismatch ? 'true' : undefined}
      className={containerClass}
    >
      {/* Top Row: Thumbnail + Item Name + Badge on left, - | 0 | + Stepper on right */}
      <div className="flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <div className="shrink-0">
            <CategoryThumbnail
              category={category}
              size={thumbnailSize}
              rounded={thumbnailRounded}
            />
          </div>

          <div className="min-w-0 flex-1 flex flex-wrap items-center gap-1.5">
            <h3
              className={`text-sm font-bold leading-tight break-words ${
                isMismatch
                  ? 'text-red-900 dark:text-red-200'
                  : 'text-slate-900 dark:text-slate-100'
              }`}
            >
              {category.name}
            </h3>
            {showMatchBadge && !isMismatch && (
              <span className="inline-flex items-center gap-0.5 text-emerald-700 dark:text-emerald-400 text-[11px] font-semibold shrink-0">
                <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                <span>Pas</span>
              </span>
            )}
            {showMatchBadge && isMismatch && (
              <span className="inline-flex items-center gap-0.5 text-red-700 dark:text-red-400 text-[11px] font-bold shrink-0">
                <span>Selisih</span>
              </span>
            )}
            {actionButton && (
              <button
                type="button"
                onClick={actionButton.onClick}
                className="text-xs font-semibold text-red-600 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300 underline cursor-pointer"
              >
                {actionButton.label}
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-col items-end gap-1 shrink-0">
          <div
            className={`flex items-center h-11 sm:h-10 rounded-xl border bg-slate-100/75 dark:bg-slate-950/70 shadow-[0_1px_1px_rgba(15,23,42,0.03)] dark:shadow-none overflow-hidden transition-colors ${
              isMismatch ? 'border-red-300 dark:border-red-700' : 'border-slate-300/80 dark:border-slate-700/80'
            }`}
          >
            <button
              type="button"
              onClick={() => onChange(Math.max(0, value - 1))}
              disabled={value <= 0}
              aria-label={`Kurangi ${category.name}`}
              className={`w-10 sm:w-9 h-11 sm:h-10 flex items-center justify-center disabled:text-slate-300 dark:disabled:text-slate-600 disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed transition-colors ${
                isMismatch
                  ? 'text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/50 active:bg-red-100 dark:active:bg-red-900/60'
                  : 'text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700'
              }`}
            >
              <Minus className="w-4 h-4" />
            </button>

            <SafeNumericInput
              ariaLabel={`Jumlah ${category.name}`}
              value={value}
              onChange={onChange}
              className={`w-11 h-11 sm:h-10 text-center text-base sm:text-sm font-bold font-mono-num bg-white dark:bg-transparent border-x focus:outline-none ${
                isMismatch
                  ? 'text-red-700 dark:text-red-300 border-red-200 dark:border-red-800 focus:bg-red-50/60 dark:focus:bg-red-950/40'
                  : 'text-slate-900 dark:text-slate-100 border-slate-200/90 dark:border-slate-700/80 focus:bg-red-50/40 dark:focus:bg-red-950/30'
              }`}
            />

            <button
              type="button"
              onClick={() => onChange(value + 1)}
              aria-label={`Tambah ${category.name}`}
              className={`w-10 sm:w-9 h-11 sm:h-10 flex items-center justify-center cursor-pointer transition-colors ${
                isMismatch
                  ? 'text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/50 active:bg-red-100 dark:active:bg-red-900/60'
                  : 'text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700'
              }`}
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>

          {showQuickAdd && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onChange(value + 5)}
                className="h-9 sm:h-7 px-2.5 sm:px-2 rounded-lg sm:rounded-md bg-slate-100 hover:bg-slate-200/85 active:bg-slate-300/70 border border-slate-200/75 dark:border-transparent dark:bg-slate-800 dark:hover:bg-slate-700 dark:active:bg-slate-600 text-[11px] font-semibold font-mono-num text-slate-700 dark:text-slate-200 cursor-pointer transition-colors"
              >
                +5
              </button>
              <button
                type="button"
                onClick={() => onChange(value + 10)}
                className="h-9 sm:h-7 px-2.5 sm:px-2 rounded-lg sm:rounded-md bg-slate-100 hover:bg-slate-200/85 active:bg-slate-300/70 border border-slate-200/75 dark:border-transparent dark:bg-slate-800 dark:hover:bg-slate-700 dark:active:bg-slate-600 text-[11px] font-semibold font-mono-num text-slate-700 dark:text-slate-200 cursor-pointer transition-colors"
              >
                +10
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Row: Full-width breakdown & variance text */}
      {hasBottomDetails && (
        <div
          className={`w-full space-y-0.5 ${
            isCard ? 'pt-1.5 border-t border-slate-200/60 dark:border-slate-700/60' : 'pl-0.5'
          }`}
        >
          {contextLine && (
            <p
              className={`text-xs font-mono-num leading-snug ${
                isMismatch ? 'text-red-800 dark:text-red-300' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {contextLine}
            </p>
          )}
          {extraLine && (
            <p className="text-xs font-mono-num text-slate-500 dark:text-slate-400 leading-snug">
              {extraLine}
            </p>
          )}
          {errorLine && (
            <p className="text-xs text-red-700 dark:text-red-300 font-semibold font-mono-num">
              {errorLine}
            </p>
          )}
        </div>
      )}
    </div>
  );
});
