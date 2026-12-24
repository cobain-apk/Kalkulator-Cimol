import {memo, useState} from 'react';
import {ChevronDown, Minus, Plus} from 'lucide-react';
import {
  BESAR_WEIGHT,
  KECIL_WEIGHT,
  KUAH_VARIANT_OPTIONS,
  MIX_VARIANT_OPTIONS,
  calcMixPortions,
  calcMixUnits,
  calcSizeUnits,
  formatKuahVariantsSummary,
  formatMixVariantsSummary,
  getMixContributionsByCategory,
  sumKuahVariants,
} from '../constants/categories';
import type {
  ItemDisplayMeta,
  KuahVariantKey,
  KuahVariantsCount,
  MixSalesCount,
  MixVariantKey,
  SizeCount,
} from '../types/cimol';
import {CategoryThumbnail} from './CategoryThumbnail';
import {SafeNumericInput} from './SafeNumericInput';

interface SalesSizeInputRowProps {
  category: ItemDisplayMeta;
  value: SizeCount | number;
  oldStockValue?: number;
  onChange: (nextValue: SizeCount) => void;
  onFlatChange?: (nextValue: number) => void;
  kuahVariants?: KuahVariantsCount;
  onChangeKuahVariants?: (nextVariants: KuahVariantsCount) => void;
  mixSales?: MixSalesCount;
  onChangeMixSales?: (nextMix: MixSalesCount) => void;
  extraFromKuah?: number;
  extraFromMix?: number;
}

export const SalesSizeInputRow = memo(function SalesSizeInputRow({
  category,
  value,
  oldStockValue,
  onChange,
  onFlatChange,
  kuahVariants,
  onChangeKuahVariants,
  mixSales,
  onChangeMixSales,
  extraFromKuah = 0,
  extraFromMix = 0,
}: SalesSizeInputRowProps) {
  const kuahSubSummary = formatKuahVariantsSummary(kuahVariants);
  const mixSubSummary = formatMixVariantsSummary(mixSales);
  // Wajib tertutup (collapsed) secara default
  const [showVariants, setShowVariants] = useState(false);

  const isKuahCategory = Boolean(kuahVariants && onChangeKuahVariants);
  const isMixCategory = Boolean(mixSales && onChangeMixSales);
  const isFlatCountCategory = typeof value === 'number' && !isKuahCategory && !isMixCategory;
  const flatCount = typeof value === 'number' ? value : 0;
  const mixPortions = isMixCategory ? calcMixPortions(mixSales) : 0;
  const mixUnits = isMixCategory ? calcMixUnits(mixSales) : 0;
  const mixContrib = isMixCategory ? getMixContributionsByCategory(mixSales) : null;
  const mixContribSummary = mixContrib
    ? (
        [
          ['Bojot', mixContrib.bojot],
          ['Mozza', mixContrib.mozza],
          ['Ayam', mixContrib.ayam],
          ['Beef', mixContrib.beef],
        ] as const
      )
        .filter(([, qty]) => qty > 0)
        .map(([label, qty]) => `${label} +${qty}`)
        .join(', ')
    : '';
  const kuahTotal = kuahVariants ? (sumKuahVariants(kuahVariants) || flatCount) : flatCount;

  const baseSoldUnits = isKuahCategory
    ? kuahTotal
    : isMixCategory
      ? mixUnits
      : typeof value === 'number'
        ? flatCount
        : calcSizeUnits(value);
  const extraKuahUnits = Math.max(0, extraFromKuah);
  const extraMixUnits = Math.max(0, extraFromMix);
  const totalSoldUnits = Math.max(0, baseSoldUnits + extraMixUnits + extraKuahUnits);
  const hasStockTracking = typeof oldStockValue === 'number';
  const remaining = hasStockTracking ? Math.max(0, oldStockValue - totalSoldUnits) : 0;
  const shortage =
    hasStockTracking && totalSoldUnits > oldStockValue ? totalSoldUnits - oldStockValue : 0;

  const updateVariantCount = (variantKey: KuahVariantKey, nextVal: number) => {
    if (!kuahVariants || !onChangeKuahVariants) return;
    onChangeKuahVariants({
      ...kuahVariants,
      [variantKey]: Math.max(0, nextVal),
    });
  };

  const updateMixVariantCount = (variantKey: MixVariantKey, nextVal: number) => {
    if (!mixSales || !onChangeMixSales) return;
    const updated: MixSalesCount = {
      ...mixSales,
      [variantKey]: Math.max(0, nextVal),
      items: [],
    };
    updated.items = MIX_VARIANT_OPTIONS.filter((opt) => updated[opt.key] > 0).map((opt) => ({
      name: opt.shortName,
      qty: updated[opt.key],
      variant: opt.key,
    }));
    onChangeMixSales(updated);
  };

  // KUAH (Collapsed by default, tap row or button to edit)
  if (isKuahCategory && kuahVariants && onChangeKuahVariants) {
    return (
      <div className="py-3 first:pt-1 last:pb-1 space-y-2.5">
        <button
          type="button"
          onClick={() => setShowVariants((prev) => !prev)}
          aria-expanded={showVariants}
          className="w-full text-left flex items-center justify-between gap-3 rounded-xl px-1.5 py-1 -mx-1.5 hover:bg-slate-50/90 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <CategoryThumbnail category={category} size="xs" rounded="xl" />
            <div className="min-w-0 space-y-0.5">
              <p className="text-[15px] font-bold text-slate-900 dark:text-slate-100 leading-snug break-words">
                {category.key === 'kuah' ? 'Cimol Kuah' : category.name}
              </p>
              <div className="space-y-0.5 text-xs text-slate-500 dark:text-slate-400 leading-relaxed tabular-nums">
                {hasStockTracking && (
                  <p>
                    <span>Stok {oldStockValue}</span>
                    <span aria-hidden="true" className="mx-1.5 text-slate-300 dark:text-slate-600">·</span>
                    {shortage > 0 ? (
                      <span className="text-red-600 dark:text-red-400 font-semibold">Kurang {shortage}</span>
                    ) : (
                      <span className="font-medium text-slate-700 dark:text-slate-200">Sisa {remaining}</span>
                    )}
                  </p>
                )}
                {kuahSubSummary && (
                  <p className="text-slate-600 dark:text-slate-300 font-medium">
                    {kuahSubSummary}
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="text-right tabular-nums leading-none">
              <span
                className={`text-lg font-extrabold font-mono-num ${
                  kuahTotal > 0 ? 'text-slate-900 dark:text-slate-100' : 'text-slate-400 dark:text-slate-600'
                }`}
              >
                {kuahTotal}
              </span>
              <span className="block text-[10px] font-medium text-slate-500 dark:text-slate-500 mt-0.5">
                bowl
              </span>
            </div>
            <span
              className={`h-9 px-2.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1 transition-colors ${
                showVariants
                  ? 'border-red-200/90 bg-red-50 text-red-700 dark:border-red-800/75 dark:bg-red-950/50 dark:text-red-300'
                  : 'border-slate-300/75 bg-white text-slate-700 shadow-[0_1px_1px_rgba(15,23,42,0.03)] dark:shadow-none dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200'
              }`}
            >
              <span>{showVariants ? 'Tutup' : 'Isi'}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform duration-200 ${
                  showVariants ? 'rotate-180' : ''
                }`}
              />
            </span>
          </div>
        </button>

        {showVariants && (
          <div className="rounded-xl bg-[#F4F6F9] dark:bg-slate-800/55 border border-slate-200/85 dark:border-slate-700/60 px-3 py-1 divide-y divide-slate-200/70 dark:divide-slate-700/50 animate-fade-up">
            {KUAH_VARIANT_OPTIONS.map((opt) => {
              const count = kuahVariants[opt.key] ?? 0;
              return (
                <div
                  key={opt.key}
                  className="py-2 flex items-center justify-between gap-2"
                >
                  <span className="text-sm font-medium text-slate-800 dark:text-slate-200 truncate">
                    {opt.name}
                  </span>
                  <div className="flex items-center h-11 sm:h-9 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950/75 overflow-hidden shrink-0 shadow-2xs">
                    <button
                      type="button"
                      onClick={() => updateVariantCount(opt.key, count - 1)}
                      disabled={count <= 0}
                      aria-label={`Kurangi ${opt.name}`}
                      className="w-10 sm:w-9 h-11 sm:h-9 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700 disabled:text-slate-300 dark:disabled:text-slate-600 cursor-pointer disabled:cursor-not-allowed transition-colors"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <SafeNumericInput
                      ariaLabel={`Jumlah ${opt.name}`}
                      value={count}
                      onChange={(nextVal) => updateVariantCount(opt.key, nextVal)}
                      className="w-11 h-11 sm:h-9 text-center text-base sm:text-sm font-bold font-mono-num text-slate-900 dark:text-slate-100 bg-transparent border-x border-slate-200 dark:border-slate-700 focus:outline-none focus:bg-red-50/40 dark:focus:bg-red-950/30"
                    />
                    <button
                      type="button"
                      onClick={() => updateVariantCount(opt.key, count + 1)}
                      aria-label={`Tambah ${opt.name}`}
                      className="w-10 sm:w-9 h-11 sm:h-9 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700 cursor-pointer transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // CIMOL MIX (Collapsed by default, tap row or button to edit)
  if (isMixCategory && mixSales && onChangeMixSales) {
    return (
      <div className="py-3 first:pt-1 last:pb-1 space-y-2.5">
        <button
          type="button"
          onClick={() => setShowVariants((prev) => !prev)}
          aria-expanded={showVariants}
          className="w-full text-left flex items-center justify-between gap-3 rounded-xl px-1.5 py-1 -mx-1.5 hover:bg-slate-50/90 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <CategoryThumbnail category={category} size="xs" rounded="xl" />
            <div className="min-w-0 space-y-0.5">
              <p className="text-[15px] font-bold text-slate-900 dark:text-slate-100 leading-snug break-words">
                {category.name}
              </p>
              <div className="space-y-0.5 text-xs font-mono-num text-slate-500 dark:text-slate-400 leading-relaxed">
                {mixSubSummary ? (
                  <p>{mixPortions} porsi · {mixSubSummary}</p>
                ) : (
                  <p className="text-slate-400 dark:text-slate-500 font-sans">Ketuk untuk isi varian mix</p>
                )}
                {mixContribSummary && (
                  <p className="text-emerald-700 dark:text-emerald-400 font-medium">
                    Pakai stok: {mixContribSummary}
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="text-right tabular-nums leading-none">
              <span
                className={`text-lg font-extrabold font-mono-num ${
                  mixUnits > 0 ? 'text-slate-900 dark:text-slate-100' : 'text-slate-400 dark:text-slate-600'
                }`}
              >
                {mixUnits}
              </span>
              <span className="block text-[10px] font-medium text-slate-500 dark:text-slate-500 mt-0.5">
                stok
              </span>
            </div>
            <span
              className={`h-9 px-2.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1 transition-colors ${
                showVariants
                  ? 'border-red-200/90 bg-red-50 text-red-700 dark:border-red-800/75 dark:bg-red-950/50 dark:text-red-300'
                  : 'border-slate-300/75 bg-white text-slate-700 shadow-[0_1px_1px_rgba(15,23,42,0.03)] dark:shadow-none dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200'
              }`}
            >
              <span>{showVariants ? 'Tutup' : 'Isi'}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform duration-200 ${
                  showVariants ? 'rotate-180' : ''
                }`}
              />
            </span>
          </div>
        </button>

        {showVariants && (
          <div className="rounded-xl bg-[#F4F6F9] dark:bg-slate-800/55 border border-slate-200/85 dark:border-slate-700/60 px-3 py-1 divide-y divide-slate-200/70 dark:divide-slate-700/50 animate-fade-up">
            {MIX_VARIANT_OPTIONS.map((opt) => {
              const count = mixSales[opt.key] ?? 0;
              return (
                <div
                  key={opt.key}
                  className="py-2 flex items-center justify-between gap-2"
                >
                  <span className="text-sm font-medium text-slate-800 dark:text-slate-200 truncate">
                    {opt.name}
                  </span>
                  <div className="flex items-center h-11 sm:h-9 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950/75 overflow-hidden shrink-0 shadow-2xs">
                    <button
                      type="button"
                      onClick={() => updateMixVariantCount(opt.key, count - 1)}
                      disabled={count <= 0}
                      aria-label={`Kurangi ${opt.name}`}
                      className="w-10 sm:w-9 h-11 sm:h-9 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700 disabled:text-slate-300 dark:disabled:text-slate-600 cursor-pointer disabled:cursor-not-allowed transition-colors"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <SafeNumericInput
                      ariaLabel={`Jumlah ${opt.name}`}
                      value={count}
                      onChange={(nextVal) => updateMixVariantCount(opt.key, nextVal)}
                      className="w-11 h-11 sm:h-9 text-center text-base sm:text-sm font-bold font-mono-num text-slate-900 dark:text-slate-100 bg-transparent border-x border-slate-200 dark:border-slate-700 focus:outline-none focus:bg-red-50/40 dark:focus:bg-red-950/30"
                    />
                    <button
                      type="button"
                      onClick={() => updateMixVariantCount(opt.key, count + 1)}
                      aria-label={`Tambah ${opt.name}`}
                      className="w-10 sm:w-9 h-11 sm:h-9 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700 cursor-pointer transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // FLAT COUNT CATEGORIES (Cimol Frozen, Air Mineral 600 ML)
  if (isFlatCountCategory && onFlatChange) {
    return (
      <div className="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <div className="shrink-0 pt-0.5">
            <CategoryThumbnail category={category} size="xs" rounded="xl" />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <h3 className="text-[15px] font-bold text-slate-900 dark:text-slate-100 leading-snug break-words">
              {category.name}
            </h3>
            {hasStockTracking && (
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-snug tabular-nums">
                <span>Stok {oldStockValue}</span>
                <span aria-hidden="true" className="mx-1.5 text-slate-300 dark:text-slate-600">·</span>
                {shortage > 0 ? (
                  <span className="text-red-600 dark:text-red-400 font-semibold">Kurang {shortage}</span>
                ) : (
                  <span className="font-medium text-slate-700 dark:text-slate-200">Sisa {remaining}</span>
                )}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center h-11 sm:h-10 rounded-xl border border-slate-300/80 dark:border-slate-700/80 bg-slate-100/75 dark:bg-slate-950/70 shadow-[0_1px_1px_rgba(15,23,42,0.03)] dark:shadow-none overflow-hidden shrink-0">
          <button
            type="button"
            onClick={() => onFlatChange(Math.max(0, flatCount - 1))}
            disabled={flatCount <= 0}
            aria-label={`Kurangi ${category.name}`}
            className="w-10 h-11 sm:h-10 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700 disabled:text-slate-300 dark:disabled:text-slate-600 cursor-pointer disabled:cursor-not-allowed transition-colors"
          >
            <Minus className="w-4 h-4" />
          </button>
          <SafeNumericInput
            ariaLabel={`Jumlah ${category.name}`}
            value={flatCount}
            onChange={onFlatChange}
            className="w-11 h-11 sm:h-10 text-center text-base sm:text-sm font-bold font-mono-num text-slate-900 dark:text-slate-100 bg-white dark:bg-transparent border-x border-slate-200/90 dark:border-slate-700/80 focus:outline-none focus:bg-red-50/40 dark:focus:bg-red-950/30"
          />
          <button
            type="button"
            onClick={() => onFlatChange(flatCount + 1)}
            aria-label={`Tambah ${category.name}`}
            className="w-10 h-11 sm:h-10 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700 cursor-pointer transition-colors"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  // DRY MENUS (Bojot, Mozza, Ayam, Beef): Tap row/button to expand Besar & Kecil steppers
  const sizeVal = typeof value === 'number' ? {besar: 0, kecil: 0} : value;
  const regPortions = Math.max(0, sizeVal.besar) + Math.max(0, sizeVal.kecil);
  const sizeParts: string[] = [];
  if (sizeVal.besar > 0) sizeParts.push(`${sizeVal.besar} Besar`);
  if (sizeVal.kecil > 0) sizeParts.push(`${sizeVal.kecil} Kecil`);
  const regPortionLabel =
    regPortions > 0
      ? extraMixUnits > 0 || extraKuahUnits > 0
        ? `${regPortions} porsi (${sizeParts.join(' + ')}) = ${baseSoldUnits} reg`
        : `${regPortions} porsi (${sizeParts.join(' + ')})`
      : '';
  const extraParts: string[] = [];
  if (extraMixUnits > 0) extraParts.push(`Mix +${extraMixUnits}`);
  if (extraKuahUnits > 0) extraParts.push(`Kuah +${extraKuahUnits}`);
  const extraLine = extraParts.length > 0 ? extraParts.join(' · ') : '';

  return (
    <div className="py-3 first:pt-1 last:pb-1 space-y-2.5">
      <button
        type="button"
        onClick={() => setShowVariants((prev) => !prev)}
        aria-expanded={showVariants}
        className="w-full text-left flex items-start justify-between gap-3 rounded-xl px-1.5 py-1 -mx-1.5 hover:bg-slate-50/90 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
      >
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <div className="shrink-0 pt-0.5">
            <CategoryThumbnail category={category} size="xs" rounded="xl" />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <h3 className="text-[15px] font-bold text-slate-900 dark:text-slate-100 leading-snug break-words">
              {category.name}
            </h3>
            {hasStockTracking && (
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed tabular-nums">
                <span>Stok {oldStockValue}</span>
                <span aria-hidden="true" className="mx-1.5 text-slate-300 dark:text-slate-600">·</span>
                {shortage > 0 ? (
                  <span className="text-red-600 dark:text-red-400 font-semibold">Kurang {shortage}</span>
                ) : (
                  <span className="font-medium text-slate-700 dark:text-slate-200">Sisa {remaining}</span>
                )}
              </p>
            )}
            {regPortionLabel && (
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed tabular-nums">
                {regPortionLabel}
              </p>
            )}
            {extraLine && (
              <p className="text-xs text-emerald-700 dark:text-emerald-400 font-medium leading-relaxed tabular-nums">
                {extraLine}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="text-right tabular-nums leading-none">
            <span
              className={`text-lg font-extrabold font-mono-num ${
                totalSoldUnits > 0 ? 'text-slate-900 dark:text-slate-100' : 'text-slate-400 dark:text-slate-600'
              }`}
            >
              {totalSoldUnits}
            </span>
            <span className="block text-[10px] font-medium text-slate-500 dark:text-slate-500 mt-0.5">
              stok
            </span>
          </div>
          <span
            className={`h-9 px-2.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1 transition-colors ${
              showVariants
                ? 'border-red-200/90 bg-red-50 text-red-700 dark:border-red-800/75 dark:bg-red-950/50 dark:text-red-300'
                : 'border-slate-300/75 bg-white text-slate-700 shadow-[0_1px_1px_rgba(15,23,42,0.03)] dark:shadow-none dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200'
            }`}
          >
            <span>{showVariants ? 'Tutup' : 'Isi'}</span>
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform duration-200 ${
                showVariants ? 'rotate-180' : ''
              }`}
            />
          </span>
        </div>
      </button>

      {/* Besar (x2) & Kecil (x1) — tersembunyi default sampai diklik */}
      {showVariants && (
        <div className="grid grid-cols-2 gap-2.5 rounded-xl bg-[#F4F6F9] dark:bg-slate-800/55 border border-slate-200/85 dark:border-slate-700/60 p-3 animate-fade-up">
          {/* Besar */}
          <div className="flex flex-col gap-1.5 min-w-0">
            <div className="flex items-baseline justify-between gap-1 px-0.5">
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                Besar <span className="text-slate-400 dark:text-slate-500 font-normal">×{BESAR_WEIGHT}</span>
              </span>
              <span className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                ={sizeVal.besar * BESAR_WEIGHT}
              </span>
            </div>

            <div className="flex items-center h-11 sm:h-10 rounded-xl border border-slate-300/80 dark:border-slate-700/80 bg-slate-100/75 dark:bg-slate-950/70 shadow-[0_1px_1px_rgba(15,23,42,0.03)] dark:shadow-none overflow-hidden">
              <button
                type="button"
                onClick={() => onChange({...sizeVal, besar: Math.max(0, sizeVal.besar - 1)})}
                disabled={sizeVal.besar <= 0}
                aria-label={`Kurangi ${category.name} Besar`}
                className="w-10 sm:w-9 h-11 sm:h-10 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700 disabled:text-slate-300 dark:disabled:text-slate-600 cursor-pointer disabled:cursor-not-allowed shrink-0 transition-colors"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <SafeNumericInput
                ariaLabel={`Jumlah ${category.name} Besar`}
                value={sizeVal.besar}
                onChange={(nextBesar) => onChange({...sizeVal, besar: nextBesar})}
                className="flex-1 min-w-0 h-11 sm:h-10 text-center text-base sm:text-sm font-bold font-mono-num text-slate-900 dark:text-slate-100 bg-white dark:bg-transparent border-x border-slate-200/75 dark:border-slate-700/80 focus:outline-none focus:bg-red-50/40 dark:focus:bg-red-950/30"
              />
              <button
                type="button"
                onClick={() => onChange({...sizeVal, besar: sizeVal.besar + 1})}
                aria-label={`Tambah ${category.name} Besar`}
                className="w-10 sm:w-9 h-11 sm:h-10 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700 cursor-pointer shrink-0 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Kecil */}
          <div className="flex flex-col gap-1.5 min-w-0">
            <div className="flex items-baseline justify-between gap-1 px-0.5">
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                Kecil <span className="text-slate-400 dark:text-slate-500 font-normal">×{KECIL_WEIGHT}</span>
              </span>
              <span className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                ={sizeVal.kecil * KECIL_WEIGHT}
              </span>
            </div>

            <div className="flex items-center h-11 sm:h-10 rounded-xl border border-slate-300/80 dark:border-slate-700/80 bg-slate-100/75 dark:bg-slate-950/70 shadow-[0_1px_1px_rgba(15,23,42,0.03)] dark:shadow-none overflow-hidden">
              <button
                type="button"
                onClick={() => onChange({...sizeVal, kecil: Math.max(0, sizeVal.kecil - 1)})}
                disabled={sizeVal.kecil <= 0}
                aria-label={`Kurangi ${category.name} Kecil`}
                className="w-10 sm:w-9 h-11 sm:h-10 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700 disabled:text-slate-300 dark:disabled:text-slate-600 cursor-pointer disabled:cursor-not-allowed shrink-0 transition-colors"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <SafeNumericInput
                ariaLabel={`Jumlah ${category.name} Kecil`}
                value={sizeVal.kecil}
                onChange={(nextKecil) => onChange({...sizeVal, kecil: nextKecil})}
                className="flex-1 min-w-0 h-11 sm:h-10 text-center text-base sm:text-sm font-bold font-mono-num text-slate-900 dark:text-slate-100 bg-white dark:bg-transparent border-x border-slate-200/75 dark:border-slate-700/80 focus:outline-none focus:bg-red-50/40 dark:focus:bg-red-950/30"
              />
              <button
                type="button"
                onClick={() => onChange({...sizeVal, kecil: sizeVal.kecil + 1})}
                aria-label={`Tambah ${category.name} Kecil`}
                className="w-10 sm:w-9 h-11 sm:h-10 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700 cursor-pointer shrink-0 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

