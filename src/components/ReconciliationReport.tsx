import {BookmarkCheck} from 'lucide-react';
import type {
  CategoryStock,
  KuahPackagingStocks,
  KuahVariantsCount,
  MixSalesCount,
  PaperBagStock,
  PortionPrices,
  SalesByCategory,
  SalesPaymentSummary,
} from '../types/cimol';

interface ReconciliationReportProps {
  sessionNote: string;
  onSessionNoteChange: (note: string) => void;
  receiptDate?: string | null;
  oldStock: CategoryStock;
  sales: CategoryStock;
  salesBreakdown: SalesByCategory;
  kuahVariants?: KuahVariantsCount;
  mixSales?: MixSalesCount;
  availableStock: CategoryStock;
  paperBag: PaperBagStock;
  kuahPackaging?: KuahPackagingStocks;
  portionPrices: PortionPrices;
  paymentSummary?: SalesPaymentSummary;
  onSaveAndViewHistory: (label: string) => void;
}

export function ReconciliationReport({
  sessionNote,
  onSessionNoteChange,
  onSaveAndViewHistory,
}: ReconciliationReportProps) {
  return (
    <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-sm p-3.5 sm:p-4 space-y-3">
      <input
        type="text"
        value={sessionNote}
        onChange={(e) => onSessionNoteChange(e.target.value)}
        placeholder="Catatan sesi (misal: Shift Sore)"
        className="w-full h-11 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950/75 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-red-500"
      />

      {/* Desktop-only save button (mobile uses sticky bottom CTA "Simpan & Lihat Riwayat") */}
      <button
        type="button"
        onClick={() => onSaveAndViewHistory(sessionNote.trim() || 'Hitungan Harian')}
        className="hidden lg:flex w-full h-11 px-5 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-red-600 dark:hover:bg-red-700 text-white text-sm font-semibold items-center justify-center gap-2 cursor-pointer transition-colors"
      >
        <BookmarkCheck className="w-4 h-4" />
        <span>Simpan &amp; Lihat Riwayat</span>
      </button>
    </section>
  );
}
