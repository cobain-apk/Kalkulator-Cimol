import {useMemo, useState} from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  ChevronDown,
  Plus,
  Settings2,
} from 'lucide-react';
import {
  CIMOL_CATEGORIES,
  KUAH_PACKAGING_ITEMS,
  breakdownWithKuahToTotals,
  calcMixPortions,
  calcMixUnits,
  calcSizeUnits,
  calcSoRoughOmsetFromBreakdown,
  calcTotalOmsetFromBreakdown,
  computePaymentMetrics,
  findQrStockMatchSuggestion,
  formatIsoDateShortID,
  formatKuahVariantsSummary,
  formatMixVariantsSummary,
  formatRupiah,
  getMixContributionsByCategory,
  getVarianceItems,
  hasAnyMixSales,
  normalizeKuahVariants,
  sumCimolVariantStock,
  type QrMissingSaleSuggestion,
} from '../constants/categories';
import {
  formatOutletDisplayLabel,
  formatShiftDateIndonesia,
} from '../constants/receiptParser';
import type {HybridOcrSource} from '../ocr/ocrContract';
import {formatThousandsID} from '../utils/numberFormat';
import {PaymentChannelCard} from './PaymentChannelCard';
import {PortionPriceModal} from './PortionPriceModal';
import {SafeNumericInput} from './SafeNumericInput';
import type {
  AppView,
  CategoryStock,
  KuahPackagingStocks,
  KuahVariantsCount,
  MixSalesCount,
  PaperBagStock,
  PortionPrices,
  SalesByCategory,
  SalesPaymentSummary,
} from '../types/cimol';

interface LiveSummarySidebarProps {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  oldStock: CategoryStock;
  sales: CategoryStock;
  salesBreakdown: SalesByCategory;
  kuahVariants?: KuahVariantsCount;
  mixSales?: MixSalesCount;
  availableStock: CategoryStock;
  paperBag: PaperBagStock;
  kuahPackaging: KuahPackagingStocks;
  portionPrices: PortionPrices;
  paymentSummary: SalesPaymentSummary;
  receiptDate?: string | null;
  shiftTimeRange?: string | null;
  outletName?: string;
  operatorName?: string;
  onUpdatePortionPrices: (nextPrices: PortionPrices) => void;
  onUpdatePaymentField: (
    field:
      | 'qrBca'
      | 'tiktokGo'
      | 'tiktokScanAmount'
      | 'gofood'
      | 'posGofood'
      | 'gofoodScanAmount'
      | 'tiktokGoDiscount'
      | 'cashOut'
      | 'cashIn',
    value: number,
  ) => void;
  onUpdateManualCash?: (value: number | null) => void;
  onUpdatePaymentNote?: (
    field: 'qrBcaDiffNote' | 'tiktokGoDiffNote' | 'cashOutNote',
    note: string,
  ) => void;
  onApplyQrMissingSale?: (suggestion: QrMissingSaleSuggestion) => void;
  onOfflineOcrBlocked?: () => void;
  ocrMode?: HybridOcrSource;
}

export function LiveSummarySidebar({
  activeView,
  onNavigate,
  oldStock,
  salesBreakdown,
  kuahVariants,
  mixSales,
  availableStock,
  paperBag,
  kuahPackaging,
  portionPrices,
  paymentSummary,
  receiptDate,
  shiftTimeRange,
  outletName,
  operatorName,
  onUpdatePortionPrices,
  onUpdatePaymentField,
  onUpdateManualCash,
  onUpdatePaymentNote,
  onApplyQrMissingSale,
}: LiveSummarySidebarProps) {
  const [priceModalOpen, setPriceModalOpen] = useState(false);
  const [mobileTableOpen, setMobileTableOpen] = useState(false);

  const kuahSummary = useMemo(
    () => formatKuahVariantsSummary(kuahVariants),
    [kuahVariants],
  );
  const normalizedKuah = useMemo(
    () => normalizeKuahVariants(kuahVariants),
    [kuahVariants],
  );
  const mixContrib = useMemo(
    () => getMixContributionsByCategory(mixSales),
    [mixSales],
  );
  const effectiveSales = useMemo(
    () => breakdownWithKuahToTotals(salesBreakdown, kuahVariants, mixSales),
    [salesBreakdown, kuahVariants, mixSales],
  );

  // ONLY 4 cooked Cimol variants (Bojot, Mozza, Ayam, Beef) — EXCLUDES Cimol Frozen, Air Mineral, Paper Bag, Paper Bowl (Kuah)
  const readyOld = sumCimolVariantStock(oldStock);
  const readySales = sumCimolVariantStock(effectiveSales);
  const readyAvailable = sumCimolVariantStock(availableStock);

  const varianceItems = useMemo(
    () =>
      getVarianceItems(
        oldStock,
        effectiveSales,
        availableStock,
        paperBag,
        kuahPackaging,
      ),
    [oldStock, effectiveSales, availableStock, paperBag, kuahPackaging],
  );
  const totalReadyDiff = useMemo(() => {
    return varianceItems.reduce((sum, item) => sum + item.diff, 0);
  }, [varianceItems]);

  const calculatedOmset = useMemo(
    () =>
      paymentSummary.fromSoRoughEstimate
        ? calcSoRoughOmsetFromBreakdown(salesBreakdown, kuahVariants, mixSales, portionPrices)
        : calcTotalOmsetFromBreakdown(salesBreakdown, kuahVariants, mixSales, portionPrices),
    [salesBreakdown, kuahVariants, mixSales, portionPrices, paymentSummary.fromSoRoughEstimate],
  );
  const metrics = useMemo(
    () => computePaymentMetrics(paymentSummary, calculatedOmset),
    [paymentSummary, calculatedOmset],
  );
  const {
    grossSales,
    discountBill,
    netOmset,
    qrBca,
    qrBcaDretail,
    qrBcaDiff,
    hasQrDiff,
    tiktokGoNet,
    tiktokScanAmount,
    tiktokDiff,
    hasTiktokDiff,
    gofood,
    posGofood,
    gofoodDiff,
    hasGofoodDiff,
    cashOut,
    cashIn,
    expectedCash,
    printedCash,
    hasPrintedCash,
    cashDiff,
    isCashMatch,
  } = metrics;

  const totalOmsetBeforeDiscount =
    grossSales > 0 ? grossSales : netOmset + discountBill;

  // Prioritas 1 (QR BCA) & Prioritas 2 (Cash) penjelasan selisih minus stok fisik di Tab 3
  const negativeStockVariances = useMemo(
    () =>
      varianceItems.filter(
        (item) => item.diff < 0 && CIMOL_CATEGORIES.some((cat) => cat.key === item.key),
      ),
    [varianceItems],
  );
  const qrStockSuggestion = useMemo(() => {
    if (!hasQrDiff || qrBcaDiff <= 0 || negativeStockVariances.length === 0) return null;
    return findQrStockMatchSuggestion(
      qrBcaDiff,
      oldStock,
      effectiveSales,
      availableStock,
      portionPrices,
      kuahPackaging,
      'qr_higher',
    );
  }, [
    hasQrDiff,
    qrBcaDiff,
    negativeStockVariances,
    oldStock,
    effectiveSales,
    availableStock,
    portionPrices,
    kuahPackaging,
  ]);



  const shortIdDate = receiptDate
    ? formatShiftDateIndonesia(receiptDate).shortShiftDate || formatIsoDateShortID(receiptDate)
    : `Hari Ini (${formatIsoDateShortID(new Date().toISOString())})`;
  const formattedTimeBadge = shiftTimeRange?.trim()
    ? `${shiftTimeRange.trim().replace(/\s*-\s*/, ' – ')} WIB`
    : '';
  const formattedDate = formattedTimeBadge ? `${shortIdDate} • ${formattedTimeBadge}` : shortIdDate;
  const displayOutletHeader = outletName?.trim()
    ? formatOutletDisplayLabel(outletName.trim())
    : '';

  return (
    <>
      <aside className="space-y-4">
        {/* 1. KARTU RINGKASAN LANGSUNG */}
        <section className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-3.5 sm:p-4 space-y-3">
          <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-slate-100">
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-slate-900">
                Ringkasan Langsung
              </h2>
              <p className="text-[11px] text-slate-500 truncate">
                {displayOutletHeader
                  ? operatorName?.trim()
                    ? `${displayOutletHeader} · ${operatorName.trim()}`
                    : displayOutletHeader
                  : operatorName?.trim()
                    ? `Petugas: ${operatorName.trim()}`
                    : 'Rekap stok cimol'}
              </p>
            </div>
            <div className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 text-[11px] font-semibold text-slate-700 font-mono-num shrink-0">
              <Calendar className="w-3 h-3 text-slate-500 shrink-0" />
              <span>{formattedDate}</span>
            </div>
          </div>

          <div className="space-y-2">
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => onNavigate('old-stock')}
                className={`text-left p-2.5 rounded-xl border transition-colors cursor-pointer ${
                  activeView === 'old-stock'
                    ? 'bg-red-50/70 border-red-200/70'
                    : 'bg-slate-50 border-slate-200/50 hover:bg-slate-100/80'
                }`}
              >
                <span className="text-[11px] text-slate-500 block leading-tight">Stock Lama</span>
                <span className="text-lg font-extrabold text-slate-900 font-mono-num mt-0.5 block">
                  {readyOld}
                </span>
              </button>

              <button
                type="button"
                onClick={() => onNavigate('sales')}
                className={`text-left p-2.5 rounded-xl border transition-colors cursor-pointer ${
                  activeView === 'sales'
                    ? 'bg-red-50/70 border-red-200/70'
                    : 'bg-slate-50 border-slate-200/50 hover:bg-slate-100/80'
                }`}
              >
                <span className="text-[11px] text-slate-500 block leading-tight">Pakai (Penjualan)</span>
                <span className="text-lg font-extrabold text-slate-900 font-mono-num mt-0.5 block">
                  {readySales}
                </span>
              </button>

              <button
                type="button"
                onClick={() => onNavigate('available-stock')}
                className={`text-left p-2.5 rounded-xl border transition-colors cursor-pointer ${
                  activeView === 'available-stock'
                    ? 'bg-red-50/70 border-red-200/70'
                    : 'bg-slate-50 border-slate-200/50 hover:bg-slate-100/80'
                }`}
              >
                <span className="text-[11px] text-slate-500 block leading-tight">Sisa Cimol</span>
                <span className="text-lg font-extrabold text-slate-900 font-mono-num mt-0.5 block">
                  {readyAvailable}
                </span>
              </button>
            </div>

            <div className="text-left p-2.5 rounded-xl bg-slate-50 border border-slate-200/50 space-y-1.5">
              <span className="text-[11px] font-semibold text-slate-500 block">
                Sisa Kemasan &amp; Lainnya
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1 text-xs font-medium text-slate-700">
                <span className="font-mono-num leading-tight break-words">
                  Paper Bag:{' '}
                  <strong className="font-bold text-slate-900">{paperBag.available}</strong>
                </span>
                <span className="font-mono-num leading-tight break-words">
                  Paper Bowl (Kuah):{' '}
                  <strong className="font-bold text-slate-900">
                    {kuahPackaging.paperBowl.available}
                  </strong>
                </span>
                <span className="font-mono-num leading-tight break-words">
                  Cimol Frozen:{' '}
                  <strong className="font-bold text-slate-900">
                    {availableStock.frozen} pack
                  </strong>
                </span>
                <span className="font-mono-num leading-tight break-words">
                  Air Mineral:{' '}
                  <strong className="font-bold text-slate-900">
                    {availableStock.airMineral} btl
                  </strong>
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* 2. KARTU RINGKASAN KEUANGAN */}
        <section className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-3.5 sm:p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
            <h3 className="text-sm sm:text-base font-bold text-slate-900">
              Ringkasan Keuangan
            </h3>
            <button
              type="button"
              onClick={() => setPriceModalOpen(true)}
              className="h-8 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700 flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>Atur Harga</span>
            </button>
          </div>

          {/* Hero: Full-width Omset Bersih */}
          <div className="p-3.5 rounded-2xl bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 text-white shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-[11px] font-medium text-slate-300">
                Omset Bersih
              </span>
              {paymentSummary.fromSoRoughEstimate && (
                <span className="px-2 py-0.5 rounded-full bg-sky-500/20 text-sky-200 text-[10px] font-semibold">
                  (Estimasi Kasar dari Stock Opname)
                </span>
              )}
              {paymentSummary.fromTruncatedItems && (
                <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-200 text-[10px] font-semibold">
                  Omset Dihitung dari Item (Struk Terpotong)
                </span>
              )}
            </div>
            <span className="text-xl font-extrabold font-mono-num mt-0.5 block">
              {formatRupiah(netOmset)}
            </span>
            {totalOmsetBeforeDiscount > 0 && (
              <span className="text-[11px] text-slate-300 font-mono-num block mt-0.5">
                Total Omset: {formatRupiah(totalOmsetBeforeDiscount)}
              </span>
            )}
          </div>

          {/* Row 1: Grid 2 Columns — QR BCA (left) & TikTok Go (right) */}
          <div className="grid grid-cols-2 gap-3 items-stretch">
            <PaymentChannelCard
              channel="bca"
              title="QR BCA"
              scanButtonLabel="Scan BCA"
              defaultPhotoLabel="Foto BCA"
              loadErrorMsg="Gagal memuat foto Merchant BCA."
              scanErrorMsg="Gagal membaca screenshot Merchant BCA."
              inputAriaLabel="Nominal QR BCA"
              value={qrBca}
              onChangeValue={(n) => onUpdatePaymentField('qrBca', n)}
              onScanSuccess={(totalDetected, lastSource) => {
                if (totalDetected > 0) {
                  onUpdatePaymentField('qrBca', totalDetected);
                  return;
                }
                if (qrBca > 0) {
                  return {
                    notice: `Hasil Scan BCA terbaca Rp 0 — nilai QR BCA (${formatRupiah(qrBca)}) dipertahankan.`,
                  };
                }
                return {
                  notice:
                    lastSource === 'offline'
                      ? 'Offline OCR tidak menemukan nominal QR BCA yang valid (Rp 0).'
                      : 'Nominal QR BCA tidak terdeteksi (Rp 0) dari gambar.',
                };
              }}
            >
              {hasQrDiff ? (
                <>
                  <p className="text-[10px] font-mono-num font-semibold text-orange-700 leading-snug">
                    POS: {formatRupiah(qrBcaDretail)} • QR BCA vs POS:{' '}
                    {qrBcaDiff > 0 ? '+' : '-'}
                    {formatRupiah(Math.abs(qrBcaDiff))}
                  </p>
                  {qrBcaDiff < 0 ? (
                    <p className="text-[10px] text-orange-800 font-medium leading-snug">
                      QR BCA kurang {formatRupiah(Math.abs(qrBcaDiff))} dibanding POS.
                    </p>
                  ) : qrStockSuggestion ? (
                    <div className="rounded-lg bg-amber-50/90 border border-amber-200 p-1.5 space-y-1.5">
                      <p className="text-[10px] text-amber-950 font-medium leading-snug">
                        💡 {qrStockSuggestion.message}
                      </p>
                      {onApplyQrMissingSale && (
                        <button
                          type="button"
                          onClick={() => onApplyQrMissingSale(qrStockSuggestion)}
                          className="w-full h-7 px-2 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-bold flex items-center justify-center gap-1 cursor-pointer transition-colors"
                        >
                          <Plus className="w-3 h-3 shrink-0" />
                          <span>Tambahkan ke Penjualan</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-lg bg-amber-50/90 border border-amber-200 p-1.5">
                      <p className="text-[10px] text-amber-950 font-medium leading-snug">
                        💡 QR BCA lebih +{formatRupiah(qrBcaDiff)} dibanding POS. Cek ulang
                        nominal mutasi QR BCA, struk POS, atau isi Sisa Fisik di Tab Stock
                        Tersisa untuk rekomendasi item &amp; Kuah.
                      </p>
                    </div>
                  )}
                </>
              ) : qrBcaDretail > 0 ? (
                <p className="text-[10px] font-mono-num font-semibold text-emerald-700 leading-snug">
                  ✓ Cocok dengan QR POS ({formatRupiah(qrBcaDretail)})
                </p>
              ) : (
                <p className="text-[10px] text-slate-500 leading-snug">
                  {qrBca > 0
                    ? 'Input QR BCA siap dicocokkan dengan struk POS.'
                    : 'Scan mutasi BCA atau isi nominal QR BCA.'}
                </p>
              )}
              {(hasQrDiff || Boolean(paymentSummary.qrBcaDiffNote?.trim())) &&
                onUpdatePaymentNote && (
                  <input
                    type="text"
                    aria-label="Catatan selisih QR BCA"
                    placeholder="Catatan selisih QR BCA..."
                    value={paymentSummary.qrBcaDiffNote ?? ''}
                    onChange={(e) => onUpdatePaymentNote('qrBcaDiffNote', e.target.value)}
                    className="w-full h-7 rounded-md border border-orange-200 bg-white px-2 text-[10px] text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-orange-400"
                  />
                )}
            </PaymentChannelCard>

            <PaymentChannelCard
              channel="tiktok"
              title="TikTok Go"
              scanButtonLabel="Scan TikTok"
              defaultPhotoLabel="Foto TikTok"
              loadErrorMsg="Gagal memuat foto TikTok Go."
              scanErrorMsg="Gagal membaca screenshot TikTok Go."
              inputAriaLabel="Nominal TikTok Go"
              value={tiktokGoNet}
              onChangeValue={(n) => onUpdatePaymentField('tiktokGo', n)}
              onScanSuccess={(totalDetected, lastSource) => {
                if (totalDetected > 0) {
                  onUpdatePaymentField('tiktokScanAmount', totalDetected);
                  if (tiktokGoNet === 0) {
                    onUpdatePaymentField('tiktokGo', totalDetected);
                  }
                  return;
                }
                if (tiktokGoNet > 0 || tiktokScanAmount > 0) {
                  return {
                    notice: 'Hasil Scan TikTok terbaca Rp 0 — nilai TikTok Go sebelumnya dipertahankan.',
                  };
                }
                return {
                  notice:
                    lastSource === 'offline'
                      ? 'Offline OCR tidak menemukan nominal TikTok Go yang valid (Rp 0).'
                      : 'Nominal TikTok Go tidak terdeteksi (Rp 0) dari gambar.',
                };
              }}
            >
              {tiktokScanAmount > 0 ? (
                hasTiktokDiff ? (
                  <p className="text-[10px] font-mono-num font-semibold text-orange-700 leading-snug">
                    Scan TikTok: {formatRupiah(tiktokScanAmount)} (Selisih:{' '}
                    {tiktokDiff > 0 ? '+' : '-'}
                    {formatRupiah(Math.abs(tiktokDiff))})
                  </p>
                ) : (
                  <p className="text-[10px] font-mono-num font-semibold text-emerald-700 leading-snug">
                    ✓ Cocok dengan TikTok POS ({formatRupiah(tiktokGoNet)})
                  </p>
                )
              ) : (
                <p className="text-[10px] text-slate-500 leading-snug">
                  {tiktokGoNet > 0
                    ? 'Nilai TikTok Go dari POS tercatat.'
                    : 'Scan laporan TikTok Go atau isi nominalnya.'}
                </p>
              )}
              {(hasTiktokDiff || Boolean(paymentSummary.tiktokGoDiffNote?.trim())) &&
                onUpdatePaymentNote && (
                  <input
                    type="text"
                    aria-label="Catatan selisih TikTok Go"
                    placeholder="Catatan selisih TikTok Go..."
                    value={paymentSummary.tiktokGoDiffNote ?? ''}
                    onChange={(e) => onUpdatePaymentNote('tiktokGoDiffNote', e.target.value)}
                    className="w-full h-7 rounded-md border border-orange-200 bg-white px-2 text-[10px] text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-orange-400"
                  />
                )}
            </PaymentChannelCard>
          </div>

          {/* Row 2: Grid 2 Columns — GoFood (left, below QR BCA) & Discount Bill (right, standalone) */}
          <div className="grid grid-cols-2 gap-3 items-stretch">
            <PaymentChannelCard
              channel="gofood"
              title="GoFood"
              scanButtonLabel="Scan GoFood"
              defaultPhotoLabel="Foto GoFood"
              loadErrorMsg="Gagal memuat foto GoFood / GoBiz."
              scanErrorMsg="Gagal membaca screenshot GoFood / GoBiz."
              inputAriaLabel="Nominal GoFood"
              value={gofood}
              onChangeValue={(n) => onUpdatePaymentField('gofood', n)}
              onScanSuccess={(totalDetected, lastSource) => {
                if (totalDetected > 0) {
                  onUpdatePaymentField('gofood', totalDetected);
                  return;
                }
                if (gofood > 0) {
                  return {
                    notice: `Hasil Scan GoFood terbaca Rp 0 — nilai GoFood (${formatRupiah(gofood)}) dipertahankan.`,
                  };
                }
                return {
                  notice:
                    lastSource === 'offline'
                      ? 'Offline OCR tidak menemukan nominal GoFood yang valid (Rp 0).'
                      : 'Nominal GoFood tidak terdeteksi (Rp 0) dari gambar.',
                };
              }}
            >
              {hasGofoodDiff ? (
                <p className="text-[10px] font-mono-num font-semibold text-orange-700 leading-snug">
                  GoFood POS: {formatRupiah(posGofood)} (Selisih:{' '}
                  {gofoodDiff > 0 ? '+' : '-'}
                  {formatRupiah(Math.abs(gofoodDiff))})
                </p>
              ) : posGofood > 0 ? (
                <p className="text-[10px] font-mono-num font-semibold text-emerald-700 leading-snug">
                  ✓ Cocok dengan GoFood POS ({formatRupiah(posGofood)})
                </p>
              ) : (
                <p className="text-[10px] text-slate-500 leading-snug">
                  {gofood > 0
                    ? 'Input GoFood siap dicocokkan dengan POS.'
                    : 'Scan GoBiz / isi nominal GoFood.'}
                </p>
              )}
            </PaymentChannelCard>

            {/* Right Column: Standalone Discount Bill */}
            <div className="p-2.5 rounded-xl bg-orange-50/75 border border-orange-200/70 flex flex-col justify-between gap-2 min-w-0">
              <div className="space-y-1.5">
                <label
                  htmlFor="input-discount-bill"
                  className="text-[11px] font-semibold text-orange-900 whitespace-nowrap block"
                >
                  Discount Bill
                </label>
                <div className="flex items-center gap-1 bg-white rounded-lg border border-orange-200 focus-within:border-orange-400 px-2 h-9">
                  <span className="text-[11px] font-semibold text-orange-400 shrink-0">Rp</span>
                  <SafeNumericInput
                    id="input-discount-bill"
                    ariaLabel="Nominal Discount Bill"
                    value={discountBill}
                    formatDisplay={formatThousandsID}
                    onChange={(n) => onUpdatePaymentField('tiktokGoDiscount', n)}
                    className="w-full min-w-0 text-xs sm:text-sm font-bold font-mono-num text-orange-700 bg-transparent focus:outline-none text-right"
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-orange-200/60">
                <p className="text-[10px] text-orange-900/75 leading-snug">
                  {discountBill > 0
                    ? grossSales > 0 && netOmset === grossSales
                      ? `Tercatat ${formatRupiah(discountBill)} di struk (tidak mengurangi Omset Bersih).`
                      : `Mengurangi Total Omset sebesar ${formatRupiah(discountBill)}.`
                    : 'Potongan diskon merchant & platform.'}
                </p>
              </div>
            </div>
          </div>

          {/* Row 3: Grid 2 Columns — Cash Out (left) & Cash In (right) */}
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3 items-stretch">
            {/* Cash Out */}
            <div className="p-2.5 rounded-xl bg-red-50/75 border border-red-200/60 flex flex-col justify-between gap-1.5 min-w-0">
              <span className="text-[11px] font-semibold text-red-800 whitespace-nowrap block">
                Cash Out
              </span>
              <div className="flex items-center gap-1 bg-white rounded-lg border border-red-200 px-2 h-9">
                <span className="text-[11px] font-semibold text-red-400 shrink-0">Rp</span>
                <SafeNumericInput
                  ariaLabel="Nominal Cash Out"
                  value={cashOut}
                  formatDisplay={formatThousandsID}
                  onChange={(n) => onUpdatePaymentField('cashOut', n)}
                  className="w-full min-w-0 text-xs sm:text-sm font-bold font-mono-num text-red-700 bg-transparent focus:outline-none text-right"
                />
              </div>
              {(cashOut > 0 || Boolean(paymentSummary.cashOutNote?.trim())) &&
                (onUpdatePaymentNote ? (
                  <input
                    type="text"
                    value={paymentSummary.cashOutNote ?? ''}
                    onChange={(e) => onUpdatePaymentNote('cashOutNote', e.target.value)}
                    placeholder="Keterangan (misal: gaji)..."
                    aria-label="Keterangan Cash Out"
                    className="w-full h-7 rounded-md border border-red-200/80 bg-white px-2 text-[10px] text-red-900 placeholder:text-red-400 focus:outline-none focus:border-red-400"
                  />
                ) : paymentSummary.cashOutNote?.trim() ? (
                  <p className="text-[10px] text-red-800/90 leading-snug break-words">
                    Ket: {paymentSummary.cashOutNote.trim()}
                  </p>
                ) : null)}
            </div>

            {/* Cash In */}
            <div className="p-2.5 rounded-xl bg-sky-50/80 border border-sky-200/70 flex flex-col justify-between gap-1.5 min-w-0">
              <span className="text-[11px] font-semibold text-sky-800 whitespace-nowrap block">
                Cash In
              </span>
              <div className="flex items-center gap-1 bg-white rounded-lg border border-sky-200 px-2 h-9">
                <span className="text-[11px] font-semibold text-sky-400 shrink-0">Rp</span>
                <SafeNumericInput
                  ariaLabel="Nominal Cash In"
                  value={cashIn}
                  formatDisplay={formatThousandsID}
                  onChange={(n) => onUpdatePaymentField('cashIn', n)}
                  className="w-full min-w-0 text-xs sm:text-sm font-bold font-mono-num text-sky-700 bg-transparent focus:outline-none text-right"
                />
              </div>
            </div>
          </div>

          {/* Row 4: Full-width Cash (Emerald Green or Red when negative) */}
          <div
            className={`p-3 rounded-xl border space-y-1 ${
              expectedCash < 0
                ? 'bg-red-50 border-red-200/70 text-red-950'
                : 'bg-emerald-50 border-emerald-200/70 text-emerald-950'
            }`}
          >
            <span
              className={`text-[11px] font-semibold block ${
                expectedCash < 0 ? 'text-red-800' : 'text-emerald-800'
              }`}
            >
              Cash
            </span>
            <span
              className={`text-xl font-extrabold font-mono-num mt-0.5 block ${
                expectedCash < 0 ? 'text-red-700' : 'text-emerald-700'
              }`}
            >
              {formatRupiah(expectedCash)}
            </span>
            {(cashOut > 0 || cashIn > 0) && (
              <p
                className={`text-[10px] font-mono-num leading-snug ${
                  expectedCash < 0 ? 'text-red-800/85' : 'text-emerald-800/85'
                }`}
              >
                CASH POS {formatRupiah(metrics.netOmset - metrics.totalNonTunai)}
                {cashOut > 0 ? ` - Cash Out ${formatRupiah(cashOut)}` : ''}
                {cashIn > 0 ? ` + Cash In ${formatRupiah(cashIn)}` : ''}
              </p>
            )}
            {!hasQrDiff && negativeStockVariances.length > 0 && (
              <p
                className={`text-[10px] leading-snug pt-0.5 ${
                  expectedCash < 0 ? 'text-red-900/90' : 'text-emerald-900/90'
                }`}
              >
                💡 {qrBcaDretail > 0 ? 'QR BCA pas — ' : ''}kemungkinan kurang input tunai:{' '}
                <strong className="font-mono-num">
                  {negativeStockVariances.map((v) => v.label).join(', ')}
                </strong>
              </p>
            )}
          </div>

          {/* Row 5: Cash Fisik / Hitungan Manual & Live Comparison */}
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/60 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="input-manual-cash"
                className="text-[11px] font-semibold text-slate-700 whitespace-nowrap"
              >
                Cash Fisik / Hitungan Manual
              </label>
              {hasPrintedCash && onUpdateManualCash && (
                <button
                  type="button"
                  onClick={() => onUpdateManualCash(null)}
                  className="text-[10px] font-semibold text-slate-400 hover:text-red-600 cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>

            <div className="flex items-center gap-1 bg-white rounded-lg border border-slate-200 focus-within:border-slate-400 px-2.5 h-9">
              <span className="text-[11px] font-semibold text-slate-400 shrink-0">Rp</span>
              <SafeNumericInput
                id="input-manual-cash"
                ariaLabel="Cash Fisik / Hitungan Manual"
                placeholder="Isi jumlah cash fisik..."
                nullable={true}
                isEmpty={!hasPrintedCash}
                value={hasPrintedCash ? printedCash : 0}
                formatDisplay={formatThousandsID}
                onChange={(n) => onUpdateManualCash?.(n)}
                onClearNullable={() => onUpdateManualCash?.(null)}
                className="w-full min-w-0 text-xs sm:text-sm font-bold font-mono-num text-slate-900 placeholder:font-normal placeholder:text-slate-400 bg-transparent focus:outline-none text-right"
              />
            </div>

            {!hasPrintedCash ? (
              <p className="text-[10px] text-slate-500 leading-snug">
                Isi Cash manual untuk cek kecocokan dengan Omset Bersih
              </p>
            ) : isCashMatch ? (
              <div className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-100 text-emerald-800 text-[11px] font-bold font-mono-num leading-none">
                <span>✓ Pas dengan Omset Bersih ({formatRupiah(netOmset)})</span>
              </div>
            ) : (
              <div
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold font-mono-num leading-none ${
                  cashDiff < 0
                    ? 'bg-red-100 text-red-800'
                    : 'bg-orange-100 text-orange-800'
                }`}
              >
                <span>
                  Selisih Omset Bersih: {cashDiff > 0 ? '+' : '-'}
                  {formatRupiah(Math.abs(cashDiff))}
                </span>
              </div>
            )}
          </div>
        </section>

        {/* 3. TABEL ITEM RINGKAS + FOOTNOTE MIX + STATUS SELISIH */}
        <section className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-3.5 sm:p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2 lg:hidden">
            <span className="text-xs font-bold text-slate-800">Rincian Tabel Stok</span>
            <button
              type="button"
              onClick={() => setMobileTableOpen((prev) => !prev)}
              aria-expanded={mobileTableOpen}
              className="h-8 px-2.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer"
            >
              <span>{mobileTableOpen ? 'Tutup Tabel' : 'Lihat Tabel'}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform duration-200 ${
                  mobileTableOpen ? 'rotate-180' : ''
                }`}
              />
            </button>
          </div>
          <div className={mobileTableOpen ? 'block' : 'hidden lg:block'}>
          <table className="w-full table-fixed text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-1.5 text-left font-semibold">Item</th>
                <th className="py-1.5 w-11 text-right font-semibold">Lama</th>
                <th className="py-1.5 w-11 text-right font-semibold">Pakai</th>
                <th className="py-1.5 w-11 text-right font-semibold">Sisa</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {CIMOL_CATEGORIES.filter((cat) => cat.key !== 'kuah').map((cat) => {
                const avail = availableStock[cat.key];
                const usedVal = effectiveSales[cat.key];
                let dryHint = '';
                if (
                  cat.key === 'bojot' ||
                  cat.key === 'mozza' ||
                  cat.key === 'ayam' ||
                  cat.key === 'beef'
                ) {
                  const reg = calcSizeUnits(salesBreakdown[cat.key]);
                  const kv = normalizedKuah[cat.key];
                  const mv = mixContrib[cat.key];
                  if (kv > 0 || mv > 0) {
                    const parts = [`Reg ${reg}`];
                    if (mv > 0) parts.push(`Mix +${mv}`);
                    if (kv > 0) parts.push(`Kuah +${kv}`);
                    dryHint = parts.join(' • ');
                  }
                }
                return (
                  <tr key={cat.key}>
                    <td className="py-1.5 pr-1 font-medium text-slate-800 leading-tight">
                      <span>{cat.name}</span>
                      {dryHint && (
                        <span className="block text-[10px] font-normal text-slate-500 font-mono-num">
                          {dryHint}
                        </span>
                      )}
                    </td>
                    <td className="py-1.5 w-11 text-right font-mono-num text-slate-600">
                      {oldStock[cat.key]}
                    </td>
                    <td className="py-1.5 w-11 text-right font-mono-num text-slate-900 font-semibold">
                      {usedVal}
                    </td>
                    <td
                      className={`py-1.5 w-11 text-right font-mono-num ${
                        avail === 0 ? 'text-slate-400' : 'text-slate-900 font-bold'
                      }`}
                    >
                      {avail}
                    </td>
                  </tr>
                );
              })}

              {/* Highlighted Packaging Rows */}
              <tr className="bg-slate-50 font-semibold">
                <td className="py-1.5 pl-1.5 pr-1 text-slate-800 rounded-l-md">Paper Bag</td>
                <td className="py-1.5 w-11 text-right font-mono-num text-slate-600">
                  {paperBag.old}
                </td>
                <td className="py-1.5 w-11 text-right font-mono-num text-slate-900">
                  {paperBag.used}
                </td>
                <td
                  className={`py-1.5 w-11 pr-1.5 text-right font-mono-num rounded-r-md ${
                    paperBag.available === 0 ? 'text-slate-400' : 'text-slate-900 font-bold'
                  }`}
                >
                  {paperBag.available}
                </td>
              </tr>

              {KUAH_PACKAGING_ITEMS.map((kpMeta) => {
                const kp = kuahPackaging[kpMeta.key];
                return (
                  <tr key={kpMeta.key} className="bg-slate-50/70">
                    <td className="py-1.5 pl-1.5 pr-1 font-medium text-slate-700 leading-tight">
                      <span>{kpMeta.name}</span>
                      {kpMeta.key === 'paperBowl' &&
                        (kuahSummary ||
                          (effectiveSales.kuah > 0
                            ? `Cimol Kuah ${effectiveSales.kuah}`
                            : '')) && (
                          <span className="block text-[10px] font-normal text-slate-500 font-mono-num">
                            {kuahSummary || `Cimol Kuah ${effectiveSales.kuah}`}
                          </span>
                        )}
                    </td>
                    <td className="py-1.5 w-11 text-right font-mono-num text-slate-600">
                      {kp.old}
                    </td>
                    <td className="py-1.5 w-11 text-right font-mono-num text-slate-900 font-semibold">
                      {kp.used}
                    </td>
                    <td
                      className={`py-1.5 w-11 pr-1.5 text-right font-mono-num ${
                        kp.available === 0 ? 'text-slate-400' : 'text-slate-900 font-bold'
                      }`}
                    >
                      {kp.available}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {/* 1-line Mix footnote right below packaging rows */}
          {hasAnyMixSales(mixSales) && mixSales && (
            <p className="text-xs font-mono-num text-slate-600 px-1 pt-2 leading-snug">
              Mix Terjual: <strong>{calcMixPortions(mixSales)} porsi</strong> (
              {calcMixUnits(mixSales)} stok)
              {formatMixVariantsSummary(mixSales)
                ? ` — ${formatMixVariantsSummary(mixSales)}`
                : ''}
            </p>
          )}
          </div>

          {/* Status Selisih */}
          {varianceItems.length === 0 ? (
            <div className="rounded-xl bg-emerald-50 px-3 py-2 flex items-center gap-2 text-xs text-emerald-800">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span className="font-semibold">✓ Selisih: 0 (Stok Pas)</span>
            </div>
          ) : (
            <div
              role="alert"
              className="rounded-xl bg-red-50 px-3 py-2 space-y-0.5 text-xs text-red-900"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold text-red-900">
                  <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                  <span>Selisih Stok</span>
                </span>
                <span className="font-mono-num font-bold text-red-700 shrink-0">
                  {totalReadyDiff === 0
                    ? 'Ada selisih'
                    : totalReadyDiff > 0
                      ? `+${totalReadyDiff}`
                      : `${totalReadyDiff}`}
                </span>
              </div>
              <p className="text-[11px] font-mono-num text-red-800 leading-snug">
                {varianceItems.map((item) => item.label).join(', ')}
              </p>
            </div>
          )}
        </section>
      </aside>

      <PortionPriceModal
        isOpen={priceModalOpen}
        initialPrices={portionPrices}
        onClose={() => setPriceModalOpen(false)}
        onSave={onUpdatePortionPrices}
      />
    </>
  );
}
