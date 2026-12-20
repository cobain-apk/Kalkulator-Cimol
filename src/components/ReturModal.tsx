import {useEffect, useState} from 'react';
import {RotateCcw, X} from 'lucide-react';
import {RETUR_ITEM_LIST} from '../constants/categories';
import type {ReturStockKey} from '../types/cimol';
import {CategoryThumbnail} from './CategoryThumbnail';

interface ReturModalProps {
  isOpen: boolean;
  lamaStock: Record<ReturStockKey, number>;
  existingRetur?: Partial<Record<ReturStockKey, number>>;
  onClose: () => void;
  onApply: (returDelta: Record<ReturStockKey, number>) => void;
}

function createZeroReturDraft(): Record<ReturStockKey, number> {
  const out = {} as Record<ReturStockKey, number>;
  for (const item of RETUR_ITEM_LIST) {
    out[item.key] = 0;
  }
  return out;
}

export function ReturModal({
  isOpen,
  lamaStock,
  existingRetur,
  onClose,
  onApply,
}: ReturModalProps) {
  const [draft, setDraft] = useState<Record<ReturStockKey, number>>(createZeroReturDraft);
  const [focusedKey, setFocusedKey] = useState<ReturStockKey | null>(null);
  const [focusedText, setFocusedText] = useState('');

  useEffect(() => {
    if (isOpen) {
      setDraft(createZeroReturDraft());
      setFocusedKey(null);
      setFocusedText('');
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const setClampedNegative = (key: ReturStockKey, rawNegValue: number) => {
    const maxAbs = Math.max(0, Math.round(lamaStock[key] ?? 0));
    const clamped = Math.max(-maxAbs, Math.min(0, Math.round(rawNegValue)));
    setDraft((prev) => ({
      ...prev,
      [key]: clamped === 0 ? 0 : clamped,
    }));
    return clamped;
  };

  const handleReset = () => {
    setDraft(createZeroReturDraft());
    setFocusedKey(null);
    setFocusedText('');
  };

  const handleApply = () => {
    const result = createZeroReturDraft();
    for (const item of RETUR_ITEM_LIST) {
      const maxAbs = Math.max(0, Math.round(lamaStock[item.key] ?? 0));
      const val = Math.max(-maxAbs, Math.min(0, Math.round(draft[item.key] ?? 0)));
      result[item.key] = val === 0 ? 0 : val;
    }
    onApply(result);
    onClose();
  };

  const totalDraftReturAbs = RETUR_ITEM_LIST.reduce(
    (sum, item) => sum + Math.abs(draft[item.key] ?? 0),
    0,
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/60 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-retur-title"
    >
      <div className="w-full sm:max-w-lg max-h-[90vh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-white shadow-xl overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <h3 id="modal-retur-title" className="text-base font-bold text-slate-900">
              Retur Stok Kemarin
            </h3>
            <p className="text-[11px] text-slate-500 leading-snug mt-0.5">
              Khusus nilai minus untuk memotong Stok Lama (sisa kemarin).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup modal retur"
            className="w-8 h-8 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-500 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-3.5 sm:p-4 overflow-y-auto divide-y divide-slate-100 space-y-1">
          {RETUR_ITEM_LIST.filter(
            ({key}) => key !== 'kuah' || (lamaStock.kuah ?? 0) > 0 || (existingRetur?.kuah ?? 0) < 0,
          ).map(({key, meta}) => {
            const currentLama = Math.max(0, Math.round(lamaStock[key] ?? 0));
            const val = draft[key] ?? 0;
            const prevRetur = existingRetur?.[key] ?? 0;
            const afterLama = Math.max(0, currentLama - Math.abs(val));
            const isRowFocused = focusedKey === key;
            const displayVal = isRowFocused ? focusedText : val === 0 ? '0' : String(val);

            return (
              <div key={key} className="py-2.5 first:pt-0.5 last:pb-0.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <CategoryThumbnail category={meta} size="xs" rounded="xl" />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                        {meta.name}
                      </p>
                      <p className="text-[11px] font-mono-num text-slate-500 leading-tight">
                        Lama: <strong className="text-slate-700">{currentLama}</strong>
                        {val < 0 && (
                          <span className="text-red-700 font-semibold">
                            {' '}
                            → {afterLama}
                          </span>
                        )}
                        {prevRetur < 0 && (
                          <span className="text-slate-400">
                            {' '}
                            (Tercatat: {prevRetur})
                          </span>
                        )}
                      </p>
                    </div>
                  </div>

                  {/* Negative-only input + -5 / -10 buttons */}
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        const next = setClampedNegative(key, val - 10);
                        if (isRowFocused) {
                          setFocusedText(next === 0 ? '' : String(next));
                        }
                      }}
                      disabled={currentLama <= 0 || val <= -currentLama}
                      className="h-8 px-2 rounded-lg bg-red-50 hover:bg-red-100 disabled:bg-slate-100 disabled:text-slate-300 text-xs font-bold font-mono-num text-red-700 cursor-pointer disabled:cursor-not-allowed"
                    >
                      -10
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const next = setClampedNegative(key, val - 5);
                        if (isRowFocused) {
                          setFocusedText(next === 0 ? '' : String(next));
                        }
                      }}
                      disabled={currentLama <= 0 || val <= -currentLama}
                      className="h-8 px-2 rounded-lg bg-red-50 hover:bg-red-100 disabled:bg-slate-100 disabled:text-slate-300 text-xs font-bold font-mono-num text-red-700 cursor-pointer disabled:cursor-not-allowed"
                    >
                      -5
                    </button>

                    <input
                      type="text"
                      inputMode="numeric"
                      aria-label={`Retur ${meta.name}`}
                      disabled={currentLama <= 0}
                      placeholder="0"
                      value={displayVal}
                      onFocus={() => {
                        setFocusedKey(key);
                        setFocusedText(val === 0 ? '' : String(val));
                      }}
                      onChange={(e) => {
                        const digits = e.target.value.replace(/[^0-9]/g, '');
                        if (!digits) {
                          setClampedNegative(key, 0);
                          setFocusedText('');
                          return;
                        }
                        const parsedAbs = parseInt(digits, 10);
                        if (Number.isNaN(parsedAbs) || parsedAbs <= 0) {
                          setClampedNegative(key, 0);
                          setFocusedText('');
                          return;
                        }
                        const clamped = setClampedNegative(key, -parsedAbs);
                        setFocusedText(clamped === 0 ? '' : String(clamped));
                      }}
                      onBlur={() => {
                        setFocusedKey(null);
                        setFocusedText('');
                      }}
                      className={`w-16 h-8 rounded-lg border px-1.5 text-center text-xs sm:text-sm font-bold font-mono-num focus:outline-none disabled:bg-slate-100 disabled:text-slate-400 ${
                        val < 0
                          ? 'border-red-300 bg-red-50/70 text-red-700'
                          : 'border-slate-200 bg-white text-slate-900 focus:border-red-400'
                      }`}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={handleReset}
            className="h-10 px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-10 px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold cursor-pointer"
            >
              Batal
            </button>
            <button
              type="button"
              onClick={handleApply}
              disabled={totalDraftReturAbs === 0}
              className="h-10 px-4 rounded-xl bg-red-600 hover:bg-red-700 disabled:bg-slate-300 text-white text-xs sm:text-sm font-semibold cursor-pointer disabled:cursor-not-allowed"
            >
              Terapkan{totalDraftReturAbs > 0 ? ` (-${totalDraftReturAbs})` : ''}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
