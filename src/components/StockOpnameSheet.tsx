import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {AlertTriangle, ArrowLeft, Download, Info, Save, X} from 'lucide-react';
import {
  formatSoBranchName,
  isLegacySeededOutletOrPetugas,
} from '../constants/receiptParser';
import {
  buildDefaultSoRows,
  calcRowSeharusnya,
  calcRowSelisih,
  ensurePermanent12SoRows,
  syncRecordWithSoData,
  toLocalIsoDate,
} from '../constants/stockOpname';
import {useModalBehavior} from '../hooks/useModalBehavior';
import type {CalculationRecord, StockOpnameRow} from '../types/cimol';

interface StockOpnameSheetProps {
  record: CalculationRecord;
  onUpdateRecord: (updated: CalculationRecord) => void;
  onRequestPrint?: (recordId: string) => void;
  isPrintTarget?: boolean;
  onBack?: () => void;
}

interface SoDraftStorage {
  outletName?: string;
  soDate?: string;
  petugasSo?: string;
  rows?: StockOpnameRow[];
  cleared?: boolean;
}

interface HtmlToImageApi {
  toJpeg: (
    node: HTMLElement,
    options?: Record<string, unknown>,
  ) => Promise<string>;
}

declare global {
  interface Window {
    htmlToImage?: HtmlToImageApi;
  }
}

const DESKTOP_LAYOUT_WIDTH = 980;
const HTML_TO_IMAGE_LOCAL_PATH = './vendor/html-to-image.min.js';

function resolveLocalHtmlToImageUrl(): string {
  try {
    const base =
      (typeof document !== 'undefined' && document.baseURI) ||
      (typeof window !== 'undefined' && window.location?.href) ||
      '';
    if (base) {
      return new URL(HTML_TO_IMAGE_LOCAL_PATH, base).href;
    }
  } catch {
    // Fallback ke path relatif
  }
  return HTML_TO_IMAGE_LOCAL_PATH;
}

function pickNonEmptyField(...candidates: Array<string | undefined>): string {
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val;
    }
  }
  return '';
}

function dataUrlToJpegFile(dataUrl: string, filename: string): File {
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], {type: 'image/jpeg'});
  return new File([blob], filename, {type: 'image/jpeg'});
}

export function getSoDraftStorageKey(recordId: string): string {
  return `hitung_cimol_so_draft_${recordId}`;
}

function loadSoDraft(record: CalculationRecord): {
  outletName: string;
  soDate: string;
  petugasSo: string;
  rows: StockOpnameRow[];
  cleared: boolean;
} {
  try {
    const raw = localStorage.getItem(getSoDraftStorageKey(record.id));
    if (raw) {
      const parsed = JSON.parse(raw) as SoDraftStorage;
      const isCleared = Boolean(parsed.cleared);
      const draftOutletRaw =
        typeof parsed.outletName === 'string' ? parsed.outletName : '';
      const draftOutlet =
        !record.outletName && isLegacySeededOutletOrPetugas(draftOutletRaw)
          ? ''
          : draftOutletRaw;
      const draftPetugasRaw =
        typeof parsed.petugasSo === 'string' ? parsed.petugasSo : '';
      const draftPetugas = isLegacySeededOutletOrPetugas(draftPetugasRaw)
        ? ''
        : draftPetugasRaw;

      return {
        outletName: isCleared
          ? ''
          : formatSoBranchName(pickNonEmptyField(draftOutlet, record.outletName)),
        soDate:
          record.soDate ||
          (typeof parsed.soDate === 'string' && parsed.soDate ? parsed.soDate : '') ||
          toLocalIsoDate(record.createdAt),
        petugasSo: isCleared
          ? ''
          : pickNonEmptyField(draftPetugas, record.petugasSo),
        rows: ensurePermanent12SoRows(
          Array.isArray(parsed.rows) ? parsed.rows : record.soRows,
          record,
          {emptyNumbers: isCleared},
        ),
        cleared: isCleared,
      };
    }
  } catch {
    // Ignore malformed draft
  }

  return {
    outletName: formatSoBranchName(record.outletName),
    soDate: record.soDate || toLocalIsoDate(record.createdAt),
    petugasSo: typeof record.petugasSo === 'string' ? record.petugasSo : '',
    rows: buildDefaultSoRows(record),
    cleared: false,
  };
}

async function ensureHtmlToImage(): Promise<HtmlToImageApi> {
  if (typeof window !== 'undefined' && typeof window.htmlToImage?.toJpeg === 'function') {
    return window.htmlToImage;
  }

  const localScriptUrl = resolveLocalHtmlToImageUrl();
  await new Promise<void>((resolve, reject) => {
    const existing =
      document.querySelector<HTMLScriptElement>(`script[src="${HTML_TO_IMAGE_LOCAL_PATH}"]`) ||
      document.querySelector<HTMLScriptElement>(`script[src="${localScriptUrl}"]`);
    if (existing) {
      if (typeof window.htmlToImage?.toJpeg === 'function') {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), {once: true});
      existing.addEventListener(
        'error',
        () => reject(new Error('Gagal memuat library screenshot lokal html-to-image.')),
        {once: true},
      );
      return;
    }

    const script = document.createElement('script');
    script.src = localScriptUrl;
    script.onload = () => resolve();
    script.onerror = () =>
      reject(new Error('Gagal memuat library screenshot lokal html-to-image.'));
    document.head.appendChild(script);
  });

  if (typeof window.htmlToImage?.toJpeg !== 'function') {
    throw new Error('Library lokal html-to-image tidak tersedia.');
  }
  return window.htmlToImage;
}

function parseSoNullableNumber(raw: string): number | null {
  const cleaned = raw.trim();
  if (cleaned === '') return null;
  const digits = cleaned.replace(/[^0-9]/g, '');
  if (digits === '') return null;
  const parsed = parseInt(digits, 10);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(999_999_999, Math.max(0, parsed));
}

function isValidSoNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

function isSoRowBlank(row: StockOpnameRow): boolean {
  return (
    !isValidSoNumber(row.stockSisaKemarin) &&
    !isValidSoNumber(row.stockDcHariIni) &&
    !isValidSoNumber(row.penjualan) &&
    !isValidSoNumber(row.stockFisik)
  );
}

function fmtSoNumber(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Number.isInteger(n) ? String(n) : n.toLocaleString('id-ID');
}

function fmtSignedSoNumber(n: number): string {
  if (!Number.isFinite(n) || n === 0) return '0';
  const absVal = Math.abs(n);
  const absFormatted = Number.isInteger(absVal)
    ? String(absVal)
    : absVal.toLocaleString('id-ID');
  return n > 0 ? `+${absFormatted}` : `-${absFormatted}`;
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function StockOpnameSheet({
  record,
  onUpdateRecord,
  isPrintTarget = false,
  onBack,
}: StockOpnameSheetProps) {
  const initialDraft = loadSoDraft(record);
  const [outletName, setOutletName] = useState<string>(() => initialDraft.outletName);
  const [soDate, setSoDate] = useState<string>(() => initialDraft.soDate);
  const [petugasSo, setPetugasSo] = useState<string>(() => initialDraft.petugasSo);
  const [rows, setRows] = useState<StockOpnameRow[]>(() => initialDraft.rows);
  const [isDraftCleared, setIsDraftCleared] = useState<boolean>(() => initialDraft.cleared);
  const [newItemName, setNewItemName] = useState('');
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [showUnsavedModal, setShowUnsavedModal] = useState(false);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [isCapturingJpg, setIsCapturingJpg] = useState(false);

  const {maxSheetHeight: unsavedMaxHeight} = useModalBehavior(
    showUnsavedModal,
    () => setShowUnsavedModal(false),
  );
  const {maxSheetHeight: printMaxHeight} = useModalBehavior(
    showPrintModal,
    () => setShowPrintModal(false),
  );

  const outerRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const captureRef = useRef<HTMLDivElement | null>(null);
  const savedMsgTimerRef = useRef<number | null>(null);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : DESKTOP_LAYOUT_WIDTH,
  );
  const [contentHeight, setContentHeight] = useState<number>(0);

  const showTimedMessage = (msg: string, durationMs = 3000) => {
    if (savedMsgTimerRef.current !== null) {
      window.clearTimeout(savedMsgTimerRef.current);
    }
    setSavedMessage(msg);
    savedMsgTimerRef.current = window.setTimeout(() => {
      setSavedMessage(null);
      savedMsgTimerRef.current = null;
    }, durationMs);
  };

  useEffect(() => {
    return () => {
      if (savedMsgTimerRef.current !== null) {
        window.clearTimeout(savedMsgTimerRef.current);
      }
    };
  }, []);

  useLayoutEffect(() => {
    const updateMetrics = () => {
      if (outerRef.current) {
        setViewportWidth(outerRef.current.clientWidth);
      }
      if (innerRef.current) {
        setContentHeight(innerRef.current.scrollHeight);
      }
    };

    updateMetrics();
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateMetrics) : null;
    if (observer) {
      if (outerRef.current) observer.observe(outerRef.current);
      if (innerRef.current) observer.observe(innerRef.current);
    }
    window.addEventListener('resize', updateMetrics);

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateMetrics);
    };
  }, []);

  useLayoutEffect(() => {
    if (innerRef.current) {
      setContentHeight(innerRef.current.scrollHeight);
    }
  }, [rows.length, savedMessage]);

  const isScaled = viewportWidth > 0 && viewportWidth < DESKTOP_LAYOUT_WIDTH;
  const scale = isScaled ? viewportWidth / DESKTOP_LAYOUT_WIDTH : 1;

  useEffect(() => {
    const hydrated = loadSoDraft(record);
    setOutletName(hydrated.outletName);
    setSoDate(hydrated.soDate);
    setPetugasSo(hydrated.petugasSo);
    setRows(hydrated.rows);
    setIsDraftCleared(hydrated.cleared);
    setShowUnsavedModal(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record.id, record.soDate, record.outletName, record.petugasSo]);

  // Persist active Stock Opname inputs & 12 permanent rows to localStorage on every change
  useEffect(() => {
    try {
      const payload: SoDraftStorage = {
        outletName,
        soDate,
        petugasSo,
        rows,
        cleared: isDraftCleared,
      };
      localStorage.setItem(getSoDraftStorageKey(record.id), JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }, [record.id, outletName, soDate, petugasSo, rows, isDraftCleared]);

  const commitUpdate = (
    nextOutlet: string,
    nextDate: string,
    nextPetugas: string,
    nextRows: StockOpnameRow[],
  ) => {
    const updated = syncRecordWithSoData(record, {
      outletName: nextOutlet,
      soDate: nextDate,
      petugasSo: nextPetugas,
      soRows: nextRows,
    });
    onUpdateRecord(updated);
  };

  const handleCloseBannerBack = () => {
    if (onBack) {
      onBack();
    } else {
      window.history.back();
    }
  };

  const handleConfirmSaveAndBack = () => {
    commitUpdate(outletName, soDate, petugasSo, rows);
    setShowUnsavedModal(false);
    handleCloseBannerBack();
  };

  const handleDiscardAndBack = () => {
    setShowUnsavedModal(false);
    handleCloseBannerBack();
  };

  const handleOutletChange = (val: string) => {
    setIsDraftCleared(false);
    setOutletName(val);
  };

  const handleDateChange = (val: string) => {
    setIsDraftCleared(false);
    setSoDate(val);
  };

  const handlePetugasChange = (val: string) => {
    setIsDraftCleared(false);
    setPetugasSo(val);
  };

  const handleRowNumberChange = (
    rowId: string,
    field: 'stockSisaKemarin' | 'stockDcHariIni' | 'penjualan' | 'stockFisik',
    rawVal: string,
  ) => {
    setIsDraftCleared(false);
    const num = parseSoNullableNumber(rawVal);
    setRows((prev) =>
      prev.map((row) => (row.id === rowId ? {...row, [field]: num} : row)),
    );
  };

  const handleRemoveRow = (rowId: string) => {
    setIsDraftCleared(false);
    setRows((prev) => prev.filter((row) => row.id !== rowId));
  };

  const handleAddRow = () => {
    const trimmed = newItemName.trim();
    if (!trimmed) return;
    if (rows.some((r) => r.name.toLowerCase() === trimmed.toLowerCase())) {
      showTimedMessage('Nama barang sudah tersedia.', 2500);
      return;
    }
    setIsDraftCleared(false);
    const nextRows: StockOpnameRow[] = [
      ...rows,
      {
        id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: trimmed,
        stockSisaKemarin: null,
        stockDcHariIni: null,
        penjualan: null,
        stockFisik: null,
      },
    ];
    setRows(nextRows);
    setNewItemName('');
  };

  const handleSaveExplicit = () => {
    setIsDraftCleared(false);
    commitUpdate(outletName, soDate, petugasSo, rows);
    showTimedMessage('Data Stock Opname tersimpan di riwayat aplikasi.', 3000);
  };

  const handleClearInputs = () => {
    setIsDraftCleared(true);
    setOutletName('');
    setPetugasSo('');
    setRows((prev) => ensurePermanent12SoRows(prev, record, {emptyNumbers: true}));
  };

  const captureJpgDataUrl = async (): Promise<string> => {
    if (!captureRef.current) throw new Error('Capture reference missing');
    const targetElement = captureRef.current;

    const syncedInputs: Array<{el: HTMLInputElement; prevAttr: string | null}> = [];
    const inputElements = targetElement.querySelectorAll('input');
    inputElements.forEach((inputEl) => {
      syncedInputs.push({
        el: inputEl,
        prevAttr: inputEl.getAttribute('value'),
      });
      inputEl.setAttribute('value', inputEl.value);
    });

    try {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => resolve());
        });
      });

      const targetWidth = DESKTOP_LAYOUT_WIDTH;
      const targetHeight = targetElement.scrollHeight || targetElement.clientHeight;

      const nav =
        typeof navigator !== 'undefined'
          ? (navigator as Navigator & {deviceMemory?: number; hardwareConcurrency?: number})
          : undefined;
      const isLowMemoryMobile =
        (typeof nav?.deviceMemory === 'number' && nav.deviceMemory <= 3) ||
        (typeof window !== 'undefined' &&
          window.innerWidth <= 480 &&
          typeof nav?.hardwareConcurrency === 'number' &&
          nav.hardwareConcurrency <= 4);
      const adaptivePixelRatio = isLowMemoryMobile ? 1.5 : 2;

      const htmlToImage = await ensureHtmlToImage();
      const jpegDataUrl = await htmlToImage.toJpeg(targetElement, {
        quality: 0.95,
        pixelRatio: adaptivePixelRatio,
        backgroundColor: '#f1f4f9',
        width: targetWidth,
        height: targetHeight,
        skipFonts: true,
        style: {
          margin: '0',
          width: `${targetWidth}px`,
          transform: 'none',
        },
      });
      return jpegDataUrl;
    } finally {
      syncedInputs.forEach(({el, prevAttr}) => {
        if (prevAttr === null) {
          el.removeAttribute('value');
        } else {
          el.setAttribute('value', prevAttr);
        }
      });
    }
  };

  const handleDownloadJpg = async () => {
    if (isCapturingJpg) return;
    setIsCapturingJpg(true);
    setShowPrintModal(false);
    try {
      const dataUrl = await captureJpgDataUrl();
      const safeOutlet = (outletName || 'Outlet')
        .trim()
        .replace(/\s+/g, '_')
        .replace(/[^0-9A-Za-z_-]/g, '');
      const safeDate = (soDate || toLocalIsoDate(record.createdAt))
        .trim()
        .replace(/[^0-9A-Za-z_-]/g, '-');
      const filename = `SO_${safeOutlet}_${safeDate}.jpg`;

      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      showTimedMessage('Gambar Stock Opname berhasil diunduh.', 3000);
    } catch (err) {
      showTimedMessage(
        err instanceof Error ? `Gagal unduh gambar: ${err.message}` : 'Gagal unduh gambar Stock Opname.',
        3500,
      );
    } finally {
      setIsCapturingJpg(false);
    }
  };

  const handleShareWhatsApp = async () => {
    if (isCapturingJpg) return;
    setIsCapturingJpg(true);
    setShowPrintModal(false);
    try {
      const dataUrl = await captureJpgDataUrl();
      const safeOutlet = (outletName || 'Outlet')
        .trim()
        .replace(/\s+/g, '_')
        .replace(/[^0-9A-Za-z_-]/g, '');
      const safeDate = (soDate || toLocalIsoDate(record.createdAt))
        .trim()
        .replace(/[^0-9A-Za-z_-]/g, '-');
      const filename = `SO_${safeOutlet}_${safeDate}.jpg`;
      const jpgFile = dataUrlToJpegFile(dataUrl, filename);

      let shared = false;
      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.canShare === 'function' &&
        typeof navigator.share === 'function' &&
        navigator.canShare({files: [jpgFile]})
      ) {
        try {
          await navigator.share({files: [jpgFile]});
          shared = true;
        } catch (e) {
          if ((e as Error)?.name === 'AbortError') {
            shared = true;
          }
        }
      }

      if (!shared) {
        const link = document.createElement('a');
        link.href = dataUrl;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        showTimedMessage('Browser/Perangkat tidak mendukung direct share file. Gambar berhasil diunduh.', 3500);
      }
    } catch (err) {
      showTimedMessage(
        err instanceof Error ? `Gagal share gambar: ${err.message}` : 'Gagal share gambar Stock Opname.',
        3500,
      );
    } finally {
      setIsCapturingJpg(false);
    }
  };

  const filledSelisihRows = rows.filter((row) => calcRowSelisih(row) !== null);
  const netDiff = filledSelisihRows.reduce((sum, row) => {
    const selisih = calcRowSelisih(row);
    return sum + (selisih !== null && Number.isFinite(selisih) ? selisih : 0);
  }, 0);

  const hasPartiallyFilledIncompleteRow = rows.some(
    (row) => !isSoRowBlank(row) && !isValidSoNumber(row.stockFisik),
  );

  const hasIncompleteRows =
    filledSelisihRows.length === 0 || hasPartiallyFilledIncompleteRow;

  const allZero =
    !hasIncompleteRows &&
    filledSelisihRows.length > 0 &&
    filledSelisihRows.every((row) => calcRowSelisih(row) === 0);

  const handleDownloadExcel = () => {
    const headerRows = [
      ['KALKULATOR STOCK OPNAME'],
      ['Nama Outlet', outletName || '-'],
      ['Tanggal SO', soDate || '-'],
      ['Petugas SO', petugasSo || '-'],
      [],
      [
        'No',
        'Nama Barang',
        'Stock Sisa Kemarin',
        'Stock DC Hari Ini',
        'Penjualan',
        'Stock Seharusnya',
        'Stock Fisik',
        'Selisih Qty',
      ],
    ];

    const dataRows = rows.map((row, idx) => {
      const seharusnya = calcRowSeharusnya(row);
      const selisih = calcRowSelisih(row);
      return [
        idx + 1,
        row.name,
        row.stockSisaKemarin ?? '',
        row.stockDcHariIni ?? '',
        row.penjualan ?? '',
        seharusnya ?? '',
        row.stockFisik ?? '',
        selisih ?? '',
      ];
    });

    const footerRows = [
      [],
      ['Total Jenis Barang', rows.length],
      ['Total Selisih SO (Netto)', netDiff],
    ];

    const csvLines = [...headerRows, ...dataRows, ...footerRows]
      .map((cols) => cols.map(escapeCsvCell).join(','))
      .join('\r\n');

    const blob = new Blob(['\uFEFF' + csvLines], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeOutlet = (outletName || soDate || 'outlet')
      .trim()
      .replace(/\s+/g, '_');
    link.href = url;
    link.download = `Stock_Opname_${safeOutlet}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  return (
    <div
      ref={outerRef}
      className={`min-h-screen w-full overflow-x-hidden bg-[#f1f4f9] text-[#172033] font-[Arial,Helvetica,sans-serif] ${
        isCapturingJpg ? '' : 'pb-20 md:pb-6'
      } ${
        isPrintTarget ? 'print-only-active' : ''
      }`}
    >
      <div
        className="w-full so-print-reset"
        style={
          isScaled && contentHeight > 0
            ? {height: `${Math.ceil(contentHeight * scale)}px`}
            : undefined
        }
      >
        <div
          ref={innerRef}
          className="so-print-reset"
          style={
            isCapturingJpg
              ? {
                  width: `${DESKTOP_LAYOUT_WIDTH}px`,
                  transform: 'none',
                }
              : isScaled
                ? {
                    width: `${DESKTOP_LAYOUT_WIDTH}px`,
                    transform: `scale(${scale})`,
                    transformOrigin: 'top left',
                  }
                : {width: '100%'}
          }
        >
          {/* Top Apps Script Notice Banner matching reference */}
          {!isCapturingJpg && (
            <div className="w-full h-[40px] bg-[#e8f0fd] border-b border-[#d2ddf0] px-3.5 flex items-center justify-between gap-4 text-[12px] font-[Arial,Helvetica,sans-serif]">
              <div className="flex items-center gap-2 min-w-0">
                <Info className="w-4 h-4 text-[#1967d2] shrink-0" strokeWidth={1.8} />
                <span className="font-medium text-[#202124] truncate">
                  This application was created by a Google Apps Script user
                </span>
              </div>

              <div className="flex items-center gap-5 shrink-0">
                <button
                  type="button"
                  onClick={handleCloseBannerBack}
                  className="font-medium text-[#1967d2] hover:underline bg-transparent border-0 p-0 cursor-pointer text-[12px] whitespace-nowrap"
                >
                  Report abuse
                </button>
                <button
                  type="button"
                  onClick={handleCloseBannerBack}
                  className="font-medium text-[#1967d2] hover:underline bg-transparent border-0 p-0 cursor-pointer text-[12px] whitespace-nowrap"
                >
                  Learn more
                </button>
                <button
                  type="button"
                  onClick={handleCloseBannerBack}
                  aria-label="Kembali"
                  title="Kembali"
                  className="text-[#1967d2] hover:text-[#0b3eab] p-0.5 bg-transparent border-0 cursor-pointer flex items-center justify-center shrink-0"
                >
                  <X className="w-4 h-4" strokeWidth={1.8} />
                </button>
              </div>
            </div>
          )}

          {/* Main Application Container (Optional capture-only GAS bar + Blue Header Bar -> Ringkasan SO) */}
          <div
            ref={captureRef}
            className="w-full bg-[#f1f4f9]"
          >
            {isCapturingJpg && (
              <div
                data-so-capture-gas-bar="true"
                className="w-full h-[40px] bg-[#e8f0fd] border-b border-[#d2ddf0] px-3.5 flex items-center justify-between gap-4 text-[12px] font-[Arial,Helvetica,sans-serif]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Info className="w-4 h-4 text-[#1967d2] shrink-0" strokeWidth={1.8} />
                  <span className="text-[12px] font-medium text-[#202124] truncate">
                    This application was created by a Google Apps Script user
                  </span>
                </div>

                <div className="flex items-center gap-5 shrink-0">
                  <span className="text-[12px] font-medium text-[#1967d2]">Report abuse</span>
                  <span className="text-[12px] font-medium text-[#1967d2]">Learn more</span>
                  <X className="w-4 h-4 text-[#1967d2] shrink-0" strokeWidth={1.8} />
                </div>
              </div>
            )}
            {/* Full-width Topbar matching Google Apps Script linear-gradient(90deg,#0b3eab,#1661d8) */}
            <div
              data-so-header-bar="true"
              className="w-full h-[50px] bg-linear-to-r from-[#0b3eab] via-[#114ec1] to-[#1661d8] text-white px-3.5 flex items-center justify-between gap-4"
            >
              <span className="text-[20px] leading-tight font-bold tracking-[-0.01em] shrink-0">
                Kalkulator Stock Opname
              </span>
            </div>

            {/* Full-width Content matching .wrap edge-to-edge */}
            <main className="w-full px-2.5 pt-2.5 pb-4 space-y-2.5">
              {/* Panel 1: Nama Outlet, Tanggal SO, Petugas SO */}
              <section className="bg-white border border-[#dce2ec] rounded-[8px] px-3 py-2.5">
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="col-span-2">
                    <label
                      htmlFor={`so-outlet-${record.id}`}
                      className="block text-[12.5px] font-bold text-[#172033] mb-1"
                    >
                      Nama Outlet
                    </label>
                    <input
                      id={`so-outlet-${record.id}`}
                      type="text"
                      value={isCapturingJpg && !outletName ? 'Nama Outlet' : outletName}
                      onChange={(e) => handleOutletChange(e.target.value)}
                      placeholder="Nama Outlet"
                      className={`w-full h-[36px] border border-[#cfd7e3] rounded-[5px] px-3 text-[13px] bg-white placeholder:font-normal placeholder:text-[#64748b] focus:outline-none focus:border-[#1249bd] ${
                        isCapturingJpg && !outletName
                          ? 'font-normal text-[#64748b]'
                          : 'font-bold text-[#172033]'
                      }`}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={`so-date-${record.id}`}
                      className="block text-[12.5px] font-bold text-[#172033] mb-1"
                    >
                      Tanggal SO
                    </label>
                    <input
                      id={`so-date-${record.id}`}
                      type="date"
                      value={soDate}
                      onChange={(e) => handleDateChange(e.target.value)}
                      className="w-full h-[36px] border border-[#cfd7e3] rounded-[5px] px-3 text-[13px] font-bold text-[#172033] bg-[#f8fafc] focus:outline-none focus:border-[#1249bd]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={`so-petugas-${record.id}`}
                      className="block text-[12.5px] font-bold text-[#172033] mb-1"
                    >
                      Petugas SO
                    </label>
                    <input
                      id={`so-petugas-${record.id}`}
                      type="text"
                      value={isCapturingJpg && !petugasSo ? 'Nama Petugas' : petugasSo}
                      onChange={(e) => handlePetugasChange(e.target.value)}
                      placeholder="Nama Petugas"
                      className={`w-full h-[36px] border border-[#cfd7e3] rounded-[5px] px-3 text-[13px] bg-white placeholder:font-normal placeholder:text-[#64748b] focus:outline-none focus:border-[#1249bd] ${
                        isCapturingJpg && !petugasSo
                          ? 'font-normal text-[#64748b]'
                          : 'font-bold text-[#172033]'
                      }`}
                    />
                  </div>
                </div>
              </section>

              {/* Panel 2: Input Barang SO */}
              <section className="bg-white border border-[#dce2ec] rounded-[8px] p-3">
                <h2 className="font-[Arial,Helvetica,sans-serif] text-[17px] font-bold text-[#172033] mb-2">
                  Input Barang SO
                </h2>

                <div className="w-full overflow-x-auto border border-[#d9dde6] rounded-[6px]">
                  <table className="w-full border-collapse bg-white">
                    <thead>
                      <tr>
                        <th className="bg-[#e9effb] py-2 px-1 border border-[#d9dde6] text-[10.5px] leading-[1.2] font-bold text-center text-[#172033] whitespace-nowrap w-[30px]">
                          NO.
                        </th>
                        <th className="bg-[#e9effb] py-2 px-2.5 border border-[#d9dde6] text-[10.5px] leading-[1.2] font-bold text-center text-[#172033] whitespace-nowrap min-w-[160px]">
                          NAMA BARANG
                        </th>
                        <th className="bg-[#e9effb] py-2 px-1 border border-[#d9dde6] text-[10.5px] leading-[1.2] font-bold text-center text-[#172033] whitespace-nowrap w-[131px]">
                          STOCK SISA KEMARIN
                        </th>
                        <th className="bg-[#e9effb] py-2 px-1 border border-[#d9dde6] text-[10.5px] leading-[1.2] font-bold text-center text-[#172033] whitespace-nowrap w-[131px]">
                          STOCK DC HARI INI
                        </th>
                        <th className="bg-[#e9effb] py-2 px-1 border border-[#d9dde6] text-[10.5px] leading-[1.2] font-bold text-center text-[#172033] whitespace-nowrap w-[131px]">
                          PENJUALAN
                        </th>
                        <th className="bg-[#e9effb] py-1.5 px-1 border border-[#d9dde6] text-[10.5px] leading-[1.2] font-bold text-center text-[#172033] whitespace-nowrap w-[92px]">
                          STOCK
                          <br />
                          SEHARUSNYA
                        </th>
                        <th className="bg-[#e9effb] py-2 px-1 border border-[#d9dde6] text-[10.5px] leading-[1.2] font-bold text-center text-[#172033] whitespace-nowrap w-[131px]">
                          STOCK FISIK
                        </th>
                        <th className="bg-[#e9effb] py-1.5 px-1 border border-[#d9dde6] text-[10.5px] leading-[1.2] font-bold text-center text-[#172033] whitespace-nowrap w-[58px]">
                          SELISIH
                          <br />
                          QTY
                        </th>
                        <th className="bg-[#e9effb] py-2 px-1 border border-[#d9dde6] text-[10.5px] leading-[1.2] font-bold text-center text-[#172033] whitespace-nowrap w-[68px]">
                          AKSI
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row, idx) => {
                        const seharusnya = calcRowSeharusnya(row);
                        const selisih = calcRowSelisih(row);

                        return (
                          <tr key={row.id} className="bg-white">
                            <td className="border border-[#e5e8ed] py-[6px] px-1 text-center font-normal text-[12.5px] text-[#172033] whitespace-nowrap">
                              {idx + 1}
                            </td>
                            <td className="border border-[#e5e8ed] py-[6px] px-2.5 text-left font-normal text-[12.5px] text-[#172033] whitespace-nowrap">
                              {row.name}
                            </td>
                            <td className="border border-[#e5e8ed] py-[6px] px-[5px] text-center">
                              <input
                                type="number"
                                inputMode="numeric"
                                min={0}
                                aria-label={`Stock Sisa Kemarin ${row.name}`}
                                value={
                                  row.stockSisaKemarin === null ? '' : String(row.stockSisaKemarin)
                                }
                                onFocus={(e) => e.target.select()}
                                onChange={(e) =>
                                  handleRowNumberChange(row.id, 'stockSisaKemarin', e.target.value)
                                }
                                className="w-full h-[36px] px-2 text-center border border-[#d6dde6] rounded-[5px] text-[13.5px] font-bold bg-white text-[#172033] focus:outline-none focus:border-[#1249bd]"
                              />
                            </td>
                            <td className="border border-[#e5e8ed] py-[6px] px-[5px] text-center">
                              <input
                                type="number"
                                inputMode="numeric"
                                min={0}
                                aria-label={`Stock DC Hari Ini ${row.name}`}
                                value={row.stockDcHariIni === null ? '' : String(row.stockDcHariIni)}
                                onFocus={(e) => e.target.select()}
                                onChange={(e) =>
                                  handleRowNumberChange(row.id, 'stockDcHariIni', e.target.value)
                                }
                                className="w-full h-[36px] px-2 text-center border border-[#d6dde6] rounded-[5px] text-[13.5px] font-bold bg-white text-[#172033] focus:outline-none focus:border-[#1249bd]"
                              />
                            </td>
                            <td className="border border-[#e5e8ed] py-[6px] px-[5px] text-center">
                              <input
                                type="number"
                                inputMode="numeric"
                                min={0}
                                aria-label={`Penjualan ${row.name}`}
                                value={row.penjualan === null ? '' : String(row.penjualan)}
                                onFocus={(e) => e.target.select()}
                                onChange={(e) =>
                                  handleRowNumberChange(row.id, 'penjualan', e.target.value)
                                }
                                className="w-full h-[36px] px-2 text-center border border-[#d6dde6] rounded-[5px] text-[13.5px] font-bold bg-white text-[#172033] focus:outline-none focus:border-[#1249bd]"
                              />
                            </td>
                            <td className="border border-[#e5e8ed] py-[6px] px-1.5 text-center font-normal text-[13px] text-[#172033] whitespace-nowrap">
                              {seharusnya === null ? '-' : fmtSoNumber(seharusnya)}
                            </td>
                            <td className="border border-[#e5e8ed] py-[6px] px-[5px] text-center">
                              <input
                                type="number"
                                inputMode="numeric"
                                min={0}
                                aria-label={`Stock Fisik ${row.name}`}
                                value={row.stockFisik === null ? '' : String(row.stockFisik)}
                                onFocus={(e) => e.target.select()}
                                onChange={(e) =>
                                  handleRowNumberChange(row.id, 'stockFisik', e.target.value)
                                }
                                className="w-full h-[36px] px-2 text-center border border-[#d6dde6] rounded-[5px] text-[13.5px] font-bold bg-white text-[#172033] focus:outline-none focus:border-[#1249bd]"
                              />
                            </td>
                            <td
                              className={`border border-[#e5e8ed] py-[6px] px-1.5 text-center font-normal text-[13px] whitespace-nowrap ${
                                selisih === null
                                  ? 'text-[#172033]'
                                  : selisih === 0
                                    ? 'text-[#147d43]'
                                    : 'text-[#c62828]'
                              }`}
                            >
                              {selisih === null ? '-' : fmtSignedSoNumber(selisih)}
                            </td>
                            <td className="border border-[#e5e8ed] py-[6px] px-1 text-center whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => handleRemoveRow(row.id)}
                                aria-label={`Hapus ${row.name}`}
                                className="bg-[#fcf0f0] hover:bg-[#fae2e2] text-[#a62624] font-bold rounded-[5px] px-2.5 py-[7px] border-0 cursor-pointer text-[12px] leading-none whitespace-nowrap active:scale-95 transition-transform duration-100"
                              >
                                Hapus
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="flex gap-2 mt-2.5">
                  <input
                    type="text"
                    value={isCapturingJpg && !newItemName ? 'Nama barang baru' : newItemName}
                    onChange={(e) => setNewItemName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddRow();
                      }
                    }}
                    placeholder="Nama barang baru"
                    className={`flex-1 min-w-0 h-[38px] px-3 border border-[#cfd7e3] rounded-[5px] bg-white text-[13px] placeholder:font-normal placeholder:text-[#64748b] focus:outline-none focus:border-[#1249bd] ${
                      isCapturingJpg && !newItemName ? 'text-[#64748b]' : 'text-[#172033]'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={handleAddRow}
                    className="h-[38px] bg-[#e7eef8] hover:bg-[#dce6f7] text-[#173c82] font-bold rounded-[5px] px-4 py-1 border-0 cursor-pointer text-[12.5px] whitespace-nowrap active:scale-95 transition-transform duration-100"
                  >
                    + Tambah
                  </button>
                </div>

                <div className="flex flex-wrap gap-2 mt-2.5">
                  <button
                    type="button"
                    onClick={handleSaveExplicit}
                    className="h-[35px] bg-[#1249bd] hover:bg-[#0f3fa8] text-white font-bold rounded-[5px] px-3.5 py-1 border-0 cursor-pointer text-[12.5px] whitespace-nowrap active:scale-95 transition-transform duration-100"
                  >
                    Simpan Stock Opname
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadExcel}
                    className="h-[35px] bg-[#e9f6ed] hover:bg-[#daf0e3] text-[#116b39] font-bold rounded-[5px] px-3.5 py-1 border-0 cursor-pointer text-[12.5px] whitespace-nowrap active:scale-95 transition-transform duration-100"
                  >
                    Unduh Excel
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowPrintModal(true)}
                    disabled={isCapturingJpg}
                    className="h-[35px] bg-[#e9edf8] hover:bg-[#dce4f5] text-[#173c82] font-bold rounded-[5px] px-3.5 py-1 border-0 cursor-pointer disabled:cursor-wait text-[12.5px] whitespace-nowrap active:scale-95 transition-transform duration-100 disabled:active:scale-100"
                  >
                    Cetak / PDF
                  </button>

                  <button
                    type="button"
                    onClick={handleClearInputs}
                    className="h-[35px] bg-[#fef0ef] hover:bg-[#fde2e0] text-[#a62624] font-bold rounded-[5px] px-3.5 py-1 border-0 cursor-pointer text-[12.5px] whitespace-nowrap active:scale-95 transition-transform duration-100"
                  >
                    Kosongkan Input
                  </button>
                </div>

                <div className="text-[11.5px] font-normal text-[#5a6577] mt-2 leading-[1.45]">
                  Stock Seharusnya = Stock Sisa Kemarin + Stock DC Hari Ini - Penjualan.
                  <br />
                  Selisih Qty = Stock Fisik - Stock Seharusnya.
                </div>
              </section>

              {/* Panel 3: Ringkasan SO */}
              <section className="bg-white border border-[#dce2ec] rounded-[8px] p-3">
                <h2 className="font-[Arial,Helvetica,sans-serif] text-[17px] font-bold text-[#172033] mb-2">
                  Ringkasan SO
                </h2>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="border border-[#dce2eb] rounded-[6px] px-3 py-2">
                    <small className="block text-[#5a6577] text-[12px] font-normal mb-0.5">
                      Total Jenis Barang
                    </small>
                    <strong className="text-[20px] font-bold text-[#172033] leading-tight">
                      {rows.length}
                    </strong>
                  </div>
                  <div className="border border-[#dce2eb] rounded-[6px] px-3 py-2">
                    <small className="block text-[#5a6577] text-[12px] font-normal mb-0.5">
                      Total Selisih SO (Netto)
                    </small>
                    <strong className="text-[20px] font-bold text-[#172033] leading-tight">
                      {fmtSignedSoNumber(netDiff)}
                    </strong>
                  </div>
                </div>

                <div
                  className={`mt-2.5 px-3 py-2 rounded-[5px] text-[12px] font-bold text-left ${
                    hasIncompleteRows
                      ? 'bg-[#f0f3fa] text-[#172033]'
                      : allZero
                        ? 'bg-[#e9f6ed] text-[#147d43]'
                        : 'bg-[#fef0ef] text-[#c62828]'
                  }`}
                >
                  {hasIncompleteRows
                    ? 'Lengkapi seluruh input stock opname.'
                    : allZero
                      ? 'SESUAI - Tidak ditemukan selisih stok.'
                      : 'PERLU PEMERIKSAAN - Terdapat selisih stok.'}
                </div>

                {savedMessage && (
                  <p className="mt-1.5 text-[12px] font-normal text-[#5a6577] text-center">
                    {savedMessage}
                  </p>
                )}
              </section>
            </main>
          </div>
        </div>
      </div>

      {/* Screen-only Mobile Bottom Action Bar (strictly outside captureRef so 9:20 JPG canvas stays 100% untouched) */}
      {!isCapturingJpg && (
        <div className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 shadow-[0_-4px_16px_rgba(15,23,42,0.08)] px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))] font-sans no-print">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCloseBannerBack}
              className="h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/80 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Kembali</span>
            </button>
            <button
              type="button"
              onClick={handleSaveExplicit}
              className="h-11 px-3.5 rounded-xl border border-[#bfd3f8] dark:border-blue-800/70 bg-[#eef4ff] dark:bg-blue-950/50 hover:bg-[#e1ecff] dark:hover:bg-blue-900/60 text-[#1249bd] dark:text-blue-300 text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0 transition-colors"
            >
              <Save className="w-4 h-4" />
              <span>Simpan</span>
            </button>
            <button
              type="button"
              onClick={() => setShowPrintModal(true)}
              className="flex-1 h-11 px-3.5 rounded-xl bg-[#1249bd] hover:bg-[#0f3fa8] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer shadow-xs active:scale-[0.99] transition-transform"
            >
              <Download className="w-4 h-4" />
              <span>Unduh / Share JPG</span>
            </button>
          </div>
        </div>
      )}

      {showUnsavedModal && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 dark:bg-slate-950/75 backdrop-blur-xs p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="so-unsaved-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setShowUnsavedModal(false);
            }
          }}
        >
          <div
            style={unsavedMaxHeight ? {maxHeight: unsavedMaxHeight} : undefined}
            className="w-full sm:max-w-sm max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden font-sans animate-sheet-up sm:animate-pop-in"
          >
            <div className="sm:hidden w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-2.5 shrink-0" />
            <div className="p-5 overflow-y-auto overscroll-contain space-y-4 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-5">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3
                    id="so-unsaved-title"
                    className="text-base font-bold text-slate-900 dark:text-slate-100"
                  >
                    Apakah DATA ingin di simpan ?
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                    Ada perubahan di Stock Opname yang belum disimpan.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowUnsavedModal(false)}
                  className="min-h-[44px] sm:min-h-[42px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs font-semibold cursor-pointer transition-colors"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleDiscardAndBack}
                  className="min-h-[44px] sm:min-h-[42px] px-3.5 rounded-xl border border-red-200 dark:border-red-800/60 bg-red-50 dark:bg-red-950/45 hover:bg-red-100 dark:hover:bg-red-900/60 text-red-700 dark:text-red-300 text-xs font-semibold cursor-pointer transition-colors"
                >
                  Tidak
                </button>
                <button
                  type="button"
                  onClick={handleConfirmSaveAndBack}
                  className="min-h-[44px] sm:min-h-[42px] px-4 rounded-xl bg-[#1249bd] hover:bg-[#0b3caa] text-white text-xs font-bold cursor-pointer transition-colors"
                >
                  Ya, Simpan
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showPrintModal && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 dark:bg-slate-950/75 backdrop-blur-xs p-0 sm:p-4 font-sans"
          role="dialog"
          aria-modal="true"
          aria-labelledby="so-print-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setShowPrintModal(false);
            }
          }}
        >
          <div
            style={printMaxHeight ? {maxHeight: printMaxHeight} : undefined}
            className="w-full sm:max-w-sm max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden animate-sheet-up sm:animate-pop-in"
          >
            <div className="sm:hidden w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-2.5 shrink-0" />
            <div className="p-5 overflow-y-auto overscroll-contain space-y-4 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-5">
              <div className="flex items-center justify-between">
                <h3 id="so-print-modal-title" className="text-base font-bold text-slate-900 dark:text-slate-100">
                  Cetak Laporan Stock Opname
                </h3>
                <button
                  type="button"
                  onClick={() => setShowPrintModal(false)}
                  aria-label="Tutup modal cetak"
                  className="text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 w-10 h-10 sm:w-8 sm:h-8 rounded-xl sm:rounded-lg flex items-center justify-center cursor-pointer bg-transparent border-0 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Pilih metode penyimpanan atau pengiriman laporan Stock Opname (JPG):
              </p>

              <div className="space-y-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => void handleDownloadJpg()}
                  className="w-full min-h-[46px] rounded-xl bg-[#1249bd] hover:bg-[#0b3caa] text-white text-sm font-bold flex items-center justify-center gap-2 cursor-pointer shadow-sm active:scale-98 transition-transform border-0"
                >
                  📥 Download Gambar
                </button>
                <button
                  type="button"
                  onClick={() => void handleShareWhatsApp()}
                  className="w-full min-h-[46px] rounded-xl bg-[#25D366] hover:bg-[#20ba5a] text-white text-sm font-bold flex items-center justify-center gap-2 cursor-pointer shadow-sm active:scale-98 transition-transform border-0"
                >
                  💬 Share ke WhatsApp
                </button>
              </div>

              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => setShowPrintModal(false)}
                  className="w-full min-h-[44px] sm:min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer transition-colors"
                >
                  Batal
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
