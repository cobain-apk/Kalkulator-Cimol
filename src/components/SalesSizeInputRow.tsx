import {memo, useState} from 'react';
import {Minus, Plus} from 'lucide-react';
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

  // KUAH (Collapsed by default, 1-line summary + Edit button)
  if (isKuahCategory && kuahVariants && onChangeKuahVariants) {
    return (
      <div className="py-3 first:pt-1 last:pb-1 space-y-2">
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <CategoryThumbnail category={category} size="xs" rounded="xl" />
            <div className="min-w-0 space-y-0.5">
              <p className="text-[14.5px] font-bold text-slate-900 leading-snug break-words">
                {category.key === 'kuah' ? 'Cimol Kuah' : category.name}{' '}
                <span className="font-mono-num font-semibold text-slate-600 text-xs">
                  • {kuahTotal}
                </span>
                {kuahSubSummary && (
                  <span className="text-xs font-normal text-slate-500 ml-1">
                    ({kuahSubSummary})
                  </span>
                )}
              </p>
              {hasStockTracking && (
                <p className="text-xs text-slate-500 leading-snug tabular-nums">
                  <span>Stok {oldStockValue}</span>
                  <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                  {shortage > 0 ? (
                    <span className="text-red-600 font-semibold">Kurang {shortage}</span>
                  ) : (
                    <span className="font-medium text-slate-700">Sisa {remaining}</span>
                  )}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowVariants((prev) => !prev)}
            aria-expanded={showVariants}
            className="h-9 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer shrink-0"
          >
            {showVariants ? 'Tutup' : 'Edit'}
          </button>
        </div>

        {showVariants && (
          <div className="rounded-xl bg-slate-50/90 px-3 py-1 divide-y divide-slate-200/60 animate-fade-up">
            {KUAH_VARIANT_OPTIONS.map((opt) => {
              const count = kuahVariants[opt.key] ?? 0;
              return (
                <div
                  key={opt.key}
                  className="py-2 flex items-center justify-between gap-2"
                >
                  <span className="text-sm font-medium text-slate-800 truncate">
                    {opt.name}
                  </span>
                  <div className="flex items-center h-9 rounded-lg border border-slate-200 bg-white overflow-hidden shrink-0">
                    <button
                      type="button"
                      onClick={() => updateVariantCount(opt.key, count - 1)}
                      disabled={count <= 0}
                      aria-label={`Kurangi ${opt.name}`}
                      className="w-9 h-9 flex items-center justify-center text-slate-700 hover:bg-slate-100 disabled:text-slate-300 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <SafeNumericInput
                      ariaLabel={`Jumlah ${opt.name}`}
                      value={count}
                      onChange={(nextVal) => updateVariantCount(opt.key, nextVal)}
                      className="w-11 h-9 text-center text-sm font-bold font-mono-num text-slate-900 border-x border-slate-200 focus:outline-none focus:bg-red-50/40"
                    />
                    <button
                      type="button"
                      onClick={() => updateVariantCount(opt.key, count + 1)}
                      aria-label={`Tambah ${opt.name}`}
                      className="w-9 h-9 flex items-center justify-center text-slate-700 hover:bg-slate-100 cursor-pointer"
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

  // CIMOL MIX (Collapsed by default, 1-line summary + Edit button)
  if (isMixCategory && mixSales && onChangeMixSales) {
    return (
      <div className="py-3 first:pt-1 last:pb-1 space-y-2">
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <CategoryThumbnail category={category} size="xs" rounded="xl" />
            <div className="min-w-0 space-y-0.5">
              <p className="text-[14.5px] font-bold text-slate-900 leading-snug break-words">
                {category.name}{' '}
                <span className="font-mono-num font-semibold text-slate-600 text-xs">
                  • {mixPortions} porsi / {mixUnits} stok
                </span>
              </p>
              {mixSubSummary && (
                <p className="text-xs font-mono-num text-slate-500 truncate">
                  {mixSubSummary}
                </p>
              )}
              {mixContribSummary && (
                <p className="text-xs font-mono-num text-emerald-700 font-medium truncate">
                  Tambahan stok: {mixContribSummary}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowVariants((prev) => !prev)}
            aria-expanded={showVariants}
            className="h-9 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer shrink-0"
          >
            {showVariants ? 'Tutup' : 'Edit'}
          </button>
        </div>

        {showVariants && (
          <div className="rounded-xl bg-slate-50/90 px-3 py-1 divide-y divide-slate-200/60 animate-fade-up">
            {MIX_VARIANT_OPTIONS.map((opt) => {
              const count = mixSales[opt.key] ?? 0;
              return (
                <div
                  key={opt.key}
                  className="py-2 flex items-center justify-between gap-2"
                >
                  <span className="text-sm font-medium text-slate-800 truncate">
                    {opt.name}
                  </span>
                  <div className="flex items-center h-9 rounded-lg border border-slate-200 bg-white overflow-hidden shrink-0">
                    <button
                      type="button"
                      onClick={() => updateMixVariantCount(opt.key, count - 1)}
                      disabled={count <= 0}
                      aria-label={`Kurangi ${opt.name}`}
                      className="w-9 h-9 flex items-center justify-center text-slate-700 hover:bg-slate-100 disabled:text-slate-300 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <SafeNumericInput
                      ariaLabel={`Jumlah ${opt.name}`}
                      value={count}
                      onChange={(nextVal) => updateMixVariantCount(opt.key, nextVal)}
                      className="w-11 h-9 text-center text-sm font-bold font-mono-num text-slate-900 border-x border-slate-200 focus:outline-none focus:bg-red-50/40"
                    />
                    <button
                      type="button"
                      onClick={() => updateMixVariantCount(opt.key, count + 1)}
                      aria-label={`Tambah ${opt.name}`}
                      className="w-9 h-9 flex items-center justify-center text-slate-700 hover:bg-slate-100 cursor-pointer"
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
      <div className="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <CategoryThumbnail category={category} size="xs" rounded="xl" />
          <div className="min-w-0 space-y-0.5">
            <h3 className="text-[14.5px] font-bold text-slate-900 leading-snug break-words">
              {category.name}
            </h3>
            {hasStockTracking && (
              <p className="text-xs text-slate-500 leading-snug tabular-nums">
                <span>Stok {oldStockValue}</span>
                <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                {shortage > 0 ? (
                  <span className="text-red-600 font-semibold">Kurang {shortage}</span>
                ) : (
                  <span className="font-medium text-slate-700">Sisa {remaining}</span>
                )}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center h-10 rounded-xl border border-slate-200 bg-white overflow-hidden shrink-0">
          <button
            type="button"
            onClick={() => onFlatChange(Math.max(0, flatCount - 1))}
            disabled={flatCount <= 0}
            aria-label={`Kurangi ${category.name}`}
            className="w-9 h-10 flex items-center justify-center text-slate-700 hover:bg-slate-100 disabled:text-slate-300 cursor-pointer disabled:cursor-not-allowed"
          >
            <Minus className="w-4 h-4" />
          </button>
          <SafeNumericInput
            ariaLabel={`Jumlah ${category.name}`}
            value={flatCount}
            onChange={onFlatChange}
            className="w-11 h-10 text-center text-sm font-bold font-mono-num text-slate-900 border-x border-slate-200 focus:outline-none focus:bg-red-50/40"
          />
          <button
            type="button"
            onClick={() => onFlatChange(flatCount + 1)}
            aria-label={`Tambah ${category.name}`}
            className="w-9 h-10 flex items-center justify-center text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  // DRY MENUS (Bojot, Mozza, Ayam, Beef): Compact 1-line header + 2-column side-by-side Besar & Kecil steppers
  const sizeVal = typeof value === 'number' ? {besar: 0, kecil: 0} : value;
  const regPortions = Math.max(0, sizeVal.besar) + Math.max(0, sizeVal.kecil);
  const sizeParts: string[] = [];
  if (sizeVal.besar > 0) sizeParts.push(`${sizeVal.besar}B`);
  if (sizeVal.kecil > 0) sizeParts.push(`${sizeVal.kecil}K`);
  const regPortionLabel =
    regPortions > 0
      ? extraMixUnits > 0 || extraKuahUnits > 0
        ? `${regPortions} porsi (${sizeParts.join('+')}) = ${baseSoldUnits} reg`
        : `${regPortions} porsi (${sizeParts.join('+')})`
      : '';
  const extraParts: string[] = [];
  if (extraMixUnits > 0) extraParts.push(`Mix +${extraMixUnits}`);
  if (extraKuahUnits > 0) extraParts.push(`Kuah +${extraKuahUnits}`);
  const detailLine = [regPortionLabel, ...extraParts].filter(Boolean).join(' · ');

  return (
    <div className="py-3 first:pt-1 last:pb-1 space-y-2.5">
      <div className="flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <CategoryThumbnail category={category} size="xs" rounded="xl" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <h3 className="text-[14.5px] font-bold text-slate-900 leading-snug break-words">
              {category.name}
            </h3>
            {hasStockTracking && (
              <p className="text-xs text-slate-500 leading-snug truncate tabular-nums">
                <span>Stok {oldStockValue}</span>
                <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                {shortage > 0 ? (
                  <span className="text-red-600 font-semibold">Kurang {shortage}</span>
                ) : (
                  <span className="font-medium text-slate-700">Sisa {remaining}</span>
                )}
              </p>
            )}
            {detailLine && (
              <p className="text-xs text-slate-500 leading-snug truncate tabular-nums">
                {detailLine}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <span
            className={`text-lg font-extrabold font-mono-num leading-none min-w-[2ch] text-right ${
              totalSoldUnits > 0 ? 'text-slate-900' : 'text-slate-300'
            }`}
          >
            {totalSoldUnits}
          </span>
          <button
            type="button"
            onClick={() => setShowVariants((prev) => !prev)}
            aria-expanded={showVariants}
            className="h-9 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer whitespace-nowrap shrink-0"
          >
            {showVariants ? 'Tutup' : 'Edit'}
          </button>
        </div>
      </div>

      {/* Besar (x2) & Kecil (x1) — tersembunyi default sampai Edit diklik */}
      {showVariants && (
        <div className="grid grid-cols-2 gap-2.5 rounded-xl bg-slate-50/90 p-2.5 animate-fade-up">
          {/* Besar */}
          <div className="flex flex-col gap-1.5 min-w-0">
            <div className="flex items-baseline justify-between gap-1 px-0.5">
              <span className="text-xs font-semibold text-slate-800 whitespace-nowrap">
                Besar <span className="text-slate-400 font-normal">×{BESAR_WEIGHT}</span>
              </span>
              <span className="text-[11px] font-mono-num text-slate-500">
                ={sizeVal.besar * BESAR_WEIGHT}
              </span>
            </div>

            <div className="flex items-center h-9 rounded-lg border border-slate-200 bg-white overflow-hidden">
              <button
                type="button"
                onClick={() => onChange({...sizeVal, besar: Math.max(0, sizeVal.besar - 1)})}
                disabled={sizeVal.besar <= 0}
                aria-label={`Kurangi ${category.name} Besar`}
                className="w-9 h-9 flex items-center justify-center text-slate-700 hover:bg-slate-100 disabled:text-slate-300 cursor-pointer disabled:cursor-not-allowed shrink-0"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <SafeNumericInput
                ariaLabel={`Jumlah ${category.name} Besar`}
                value={sizeVal.besar}
                onChange={(nextBesar) => onChange({...sizeVal, besar: nextBesar})}
                className="flex-1 min-w-0 h-9 text-center text-sm font-bold font-mono-num text-slate-900 border-x border-slate-200 focus:outline-none focus:bg-red-50/40"
              />
              <button
                type="button"
                onClick={() => onChange({...sizeVal, besar: sizeVal.besar + 1})}
                aria-label={`Tambah ${category.name} Besar`}
                className="w-9 h-9 flex items-center justify-center text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Kecil */}
          <div className="flex flex-col gap-1.5 min-w-0">
            <div className="flex items-baseline justify-between gap-1 px-0.5">
              <span className="text-xs font-semibold text-slate-800 whitespace-nowrap">
                Kecil <span className="text-slate-400 font-normal">×{KECIL_WEIGHT}</span>
              </span>
              <span className="text-[11px] font-mono-num text-slate-500">
                ={sizeVal.kecil * KECIL_WEIGHT}
              </span>
            </div>

            <div className="flex items-center h-9 rounded-lg border border-slate-200 bg-white overflow-hidden">
              <button
                type="button"
                onClick={() => onChange({...sizeVal, kecil: Math.max(0, sizeVal.kecil - 1)})}
                disabled={sizeVal.kecil <= 0}
                aria-label={`Kurangi ${category.name} Kecil`}
                className="w-9 h-9 flex items-center justify-center text-slate-700 hover:bg-slate-100 disabled:text-slate-300 cursor-pointer disabled:cursor-not-allowed shrink-0"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <SafeNumericInput
                ariaLabel={`Jumlah ${category.name} Kecil`}
                value={sizeVal.kecil}
                onChange={(nextKecil) => onChange({...sizeVal, kecil: nextKecil})}
                className="flex-1 min-w-0 h-9 text-center text-sm font-bold font-mono-num text-slate-900 border-x border-slate-200 focus:outline-none focus:bg-red-50/40"
              />
              <button
                type="button"
                onClick={() => onChange({...sizeVal, kecil: sizeVal.kecil + 1})}
                aria-label={`Tambah ${category.name} Kecil`}
                className="w-9 h-9 flex items-center justify-center text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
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
