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
  const isCard = cardMode || showMatchBadge;
  const hasBottomDetails = Boolean(contextLine || extraLine || errorLine);

  const containerClass = isMismatch
    ? 'rounded-xl border border-red-300 bg-red-50/75 p-3 space-y-2 transition-colors'
    : isCard
      ? showMatchBadge
        ? 'rounded-xl border border-emerald-200/80 bg-white p-3 space-y-2 transition-colors'
        : 'rounded-xl border border-slate-200/80 bg-white p-3 space-y-2 transition-colors'
      : 'py-2.5 first:pt-1 last:pb-1 space-y-1.5 transition-colors';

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
                isMismatch ? 'text-red-900' : 'text-slate-900'
              }`}
            >
              {category.name}
            </h3>
            {showMatchBadge && !isMismatch && (
              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[10px] font-bold shrink-0">
                <Check className="w-2.5 h-2.5" />
                <span>Pas</span>
              </span>
            )}
            {showMatchBadge && isMismatch && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-red-100 text-red-800 text-[10px] font-bold shrink-0">
                Selisih
              </span>
            )}
            {actionButton && (
              <button
                type="button"
                onClick={actionButton.onClick}
                className="text-[11px] font-semibold text-red-600 hover:text-red-700 underline cursor-pointer"
              >
                {actionButton.label}
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-col items-end gap-1 shrink-0">
          <div
            className={`flex items-center h-9 rounded-lg border bg-white overflow-hidden ${
              isMismatch ? 'border-red-400' : 'border-slate-200'
            }`}
          >
            <button
              type="button"
              onClick={() => onChange(Math.max(0, value - 1))}
              disabled={value <= 0}
              aria-label={`Kurangi ${category.name}`}
              className={`w-9 h-9 flex items-center justify-center disabled:text-slate-300 disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed ${
                isMismatch
                  ? 'text-red-700 hover:bg-red-50'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Minus className="w-3.5 h-3.5" />
            </button>

            <SafeNumericInput
              ariaLabel={`Jumlah ${category.name}`}
              value={value}
              onChange={onChange}
              className={`w-12 h-9 text-center text-sm font-bold font-mono-num bg-transparent border-x focus:outline-none ${
                isMismatch
                  ? 'text-red-700 border-red-300 focus:bg-red-50'
                  : 'text-slate-900 border-slate-200 focus:bg-red-50/40'
              }`}
            />

            <button
              type="button"
              onClick={() => onChange(value + 1)}
              aria-label={`Tambah ${category.name}`}
              className={`w-9 h-9 flex items-center justify-center cursor-pointer ${
                isMismatch
                  ? 'text-red-700 hover:bg-red-50'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          {showQuickAdd && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onChange(value + 5)}
                className="h-7 px-2 rounded-md bg-slate-100 hover:bg-slate-200 text-[11px] font-semibold font-mono-num text-slate-700 cursor-pointer"
              >
                +5
              </button>
              <button
                type="button"
                onClick={() => onChange(value + 10)}
                className="h-7 px-2 rounded-md bg-slate-100 hover:bg-slate-200 text-[11px] font-semibold font-mono-num text-slate-700 cursor-pointer"
              >
                +10
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Row: Full-width breakdown & variance text */}
      {hasBottomDetails && (
        <div className="w-full pt-1.5 border-t border-slate-200/60 space-y-0.5">
          {contextLine && (
            <p
              className={`text-[11px] font-mono-num leading-snug ${
                isMismatch ? 'text-red-800' : 'text-slate-500'
              }`}
            >
              {contextLine}
            </p>
          )}
          {extraLine && (
            <p className="text-[11px] font-mono-num text-slate-500 leading-snug">
              {extraLine}
            </p>
          )}
          {errorLine && (
            <p className="text-[11px] text-red-700 font-semibold font-mono-num">
              {errorLine}
            </p>
          )}
        </div>
      )}
    </div>
  );
});
