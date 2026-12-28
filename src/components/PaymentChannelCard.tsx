import {useEffect, useRef, useState, type ReactNode} from 'react';
import {Camera, ChevronDown, ImagePlus, Loader2} from 'lucide-react';
import type {HybridOcrSource} from '../ocr/ocrContract';
import type {PhotoScanItem} from '../types/cimol';
import {formatThousandsID} from '../utils/numberFormat';
import {
  isSalesOcrAlreadyPrepared,
  prepareSalesOcrImage,
  processSalesOcrSequentially,
  rotateSalesOcrImage90,
} from '../utils/salesOcrCanvas';
import {MiniPhotoScanPreview} from './MiniPhotoScanPreview';
import {SafeNumericInput} from './SafeNumericInput';

interface PaymentChannelCardProps {
  channel: 'bca' | 'tiktok' | 'gofood';
  title: string;
  scanButtonLabel: string;
  defaultPhotoLabel: string;
  loadErrorMsg: string;
  scanErrorMsg: string;
  inputAriaLabel: string;
  value: number;
  onChangeValue: (next: number) => void;
  onScanSuccess: (
    totalDetected: number,
    lastSource: HybridOcrSource | null,
  ) => {notice?: string} | void;
  children?: ReactNode;
}

export function PaymentChannelCard({
  channel,
  title,
  scanButtonLabel,
  defaultPhotoLabel,
  loadErrorMsg,
  scanErrorMsg,
  inputAriaLabel,
  value,
  onChangeValue,
  onScanSuccess,
  children,
}: PaymentChannelCardProps) {
  const camInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  const [menuOpen, setMenuOpen] = useState(false);
  const [photos, setPhotos] = useState<PhotoScanItem[]>([]);
  const photosRef = useRef<PhotoScanItem[]>(photos);
  photosRef.current = photos;

  const [isPreparing, setIsPreparing] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [ocrSource, setOcrSource] = useState<HybridOcrSource | null>(null);

  const filePrepLockRef = useRef(false);
  const scanningLockRef = useRef(false);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutsideClick = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (target && dropdownRef.current && !dropdownRef.current.contains(target)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('touchstart', handleOutsideClick);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('touchstart', handleOutsideClick);
    };
  }, [menuOpen]);

  useEffect(() => {
    return () => {
      photosRef.current = [];
    };
  }, []);

  const handleAddFiles = async (fileList: FileList | File[]) => {
    if (filePrepLockRef.current || scanningLockRef.current) return;
    const imageFiles = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
    if (imageFiles.length === 0) return;

    filePrepLockRef.current = true;
    setIsPreparing(true);
    setMenuOpen(false);
    setScanError(null);
    setScanNotice(null);

    try {
      const preparedList: Array<{label: string; fileName: string; dataUrl: string; mimeType: string}> = [];
      let hasBlurryPhoto = false;
      await processSalesOcrSequentially(imageFiles, async (file) => {
        const prepared = await prepareSalesOcrImage(file, {
          fileName: file.name || `${channel}.jpg`,
          mimeType: file.type || 'image/jpeg',
        });
        if (prepared.blurAssessment?.isBlurry) {
          hasBlurryPhoto = true;
        }
        preparedList.push({
          label: file.name || defaultPhotoLabel,
          fileName: prepared.file.name,
          dataUrl: prepared.dataUrl,
          mimeType: prepared.mimeType,
        });
      });

      const newItems: PhotoScanItem[] = preparedList.map((entry, idx) => ({
        id: `${channel}-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
        label: entry.label,
        fileName: entry.fileName,
        dataUrl: entry.dataUrl,
        mimeType: entry.mimeType,
        status: 'ready',
      }));
      const next = [...photosRef.current, ...newItems];
      photosRef.current = next;
      setPhotos(next);
      if (hasBlurryPhoto) {
        setScanNotice('Foto terdeteksi agak buram — jika nominal tidak terbaca, unggah ulang foto yang lebih jelas.');
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : loadErrorMsg);
    } finally {
      filePrepLockRef.current = false;
      setIsPreparing(false);
    }
  };

  const handleRotatePhoto = async (photoId: string) => {
    if (isScanning || scanningLockRef.current || filePrepLockRef.current) return;
    const target = photosRef.current.find((p) => p.id === photoId);
    if (!target) return;

    filePrepLockRef.current = true;
    setIsPreparing(true);
    setScanError(null);
    setScanNotice(null);

    try {
      const rotated = await rotateSalesOcrImage90(
        target.dataUrl,
        true,
        target.fileName || 'pay.jpg',
      );
      const next = photosRef.current.map((item) =>
        item.id === photoId
          ? {
              ...item,
              fileName: rotated.file.name,
              dataUrl: rotated.dataUrl,
              mimeType: rotated.mimeType,
              status: 'ready' as const,
              error: undefined,
            }
          : item,
      );
      photosRef.current = next;
      setPhotos(next);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Gagal memutar foto.');
    } finally {
      filePrepLockRef.current = false;
      setIsPreparing(false);
    }
  };

  const handleRemovePhoto = (photoId: string) => {
    if (isScanning || scanningLockRef.current || filePrepLockRef.current) return;
    const next = photosRef.current.filter((item) => item.id !== photoId);
    photosRef.current = next;
    setPhotos(next);
    if (next.length === 0) {
      setOcrSource(null);
    }
  };

  const runScanTargets = async (targets: PhotoScanItem[]) => {
    if (
      targets.length === 0 ||
      isScanning ||
      scanningLockRef.current ||
      filePrepLockRef.current
    ) {
      return;
    }

    scanningLockRef.current = true;
    const targetIds = new Set(targets.map((t) => t.id));
    setIsScanning(true);
    setScanError(null);
    setScanNotice(null);

    const analyzingList = photosRef.current.map((item) =>
      targetIds.has(item.id)
        ? {...item, status: 'analyzing' as const, error: undefined}
        : item,
    );
    photosRef.current = analyzingList;
    setPhotos(analyzingList);

    let totalDetected = 0;
    let hadSuccess = false;
    let lastSource: HybridOcrSource | null = null;

    try {
      for (const target of targets) {
        try {
          const prepared = await prepareSalesOcrImage(target.dataUrl, {
            fileName: target.fileName || 'pay.jpg',
            mimeType: target.mimeType || 'image/jpeg',
            force: !isSalesOcrAlreadyPrepared(target.dataUrl),
          });
          const {runOfflinePaymentOcrWithRoi} = await import('../utils/paymentOfflineOcr');
          const ocrRes = await runOfflinePaymentOcrWithRoi(prepared.file, channel);
          totalDetected += ocrRes.amount;
          hadSuccess = true;
          lastSource = ocrRes.engine;
          const doneList = photosRef.current.map((item) =>
            item.id === target.id
              ? {...item, status: 'done' as const, ocrSource: ocrRes.engine, error: undefined}
              : item,
          );
          photosRef.current = doneList;
          setPhotos(doneList);
        } catch (err) {
          const msg = err instanceof Error ? err.message : scanErrorMsg;
          setScanError(msg);
          const errList = photosRef.current.map((item) =>
            item.id === target.id ? {...item, status: 'error' as const, error: msg} : item,
          );
          photosRef.current = errList;
          setPhotos(errList);
        }
      }

      if (lastSource) {
        setOcrSource(lastSource);
      }

      if (hadSuccess) {
        const outcome = onScanSuccess(totalDetected, lastSource);
        if (outcome?.notice) {
          setScanNotice(outcome.notice);
        }
      }
    } finally {
      scanningLockRef.current = false;
      setIsScanning(false);
    }
  };

  return (
    <div className="p-3 rounded-xl bg-[#F4F6F9] dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/55 flex flex-col justify-between gap-2.5 min-w-0">
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-1">
          <span className="text-[11px] sm:text-xs font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap">
            {title}
          </span>

          <div className="relative shrink-0" ref={dropdownRef}>
            <input
              ref={camInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  void handleAddFiles(e.target.files);
                }
                e.target.value = '';
              }}
            />
            <input
              ref={galleryInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  void handleAddFiles(e.target.files);
                }
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              disabled={isScanning || isPreparing}
              className="h-8 sm:h-7 px-2 rounded-lg bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-300/75 dark:border-slate-700/70 shadow-[0_1px_1px_rgba(15,23,42,0.03)] dark:shadow-none text-[11px] sm:text-[10.5px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer shrink-0 whitespace-nowrap disabled:opacity-60 disabled:cursor-not-allowed transition-colors"
            >
              {isScanning || isPreparing ? (
                <>
                  <Loader2 className="w-2.5 h-2.5 animate-spin text-red-600 dark:text-red-400 shrink-0" />
                  <span>{isPreparing ? 'Siapkan...' : 'Scan...'}</span>
                </>
              ) : (
                <>
                  <Camera className="w-2.5 h-2.5 text-red-600 dark:text-red-400 shrink-0" />
                  <span>{scanButtonLabel}</span>
                  <ChevronDown className="w-2.5 h-2.5 text-slate-400 dark:text-slate-500 shrink-0" />
                </>
              )}
            </button>

            {menuOpen && !isScanning && !isPreparing && (
              <div className="absolute right-0 mt-1 w-40 sm:w-36 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-lg p-1 z-50 space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    camInputRef.current?.click();
                  }}
                  className="w-full h-10 sm:h-8 px-2.5 sm:px-2 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 text-left text-xs sm:text-[11px] font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Camera className="w-3.5 h-3.5 text-red-600 dark:text-red-400 shrink-0" />
                  <span>Kamera Bawaan</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    galleryInputRef.current?.click();
                  }}
                  className="w-full h-10 sm:h-8 px-2.5 sm:px-2 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 text-left text-xs sm:text-[11px] font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <ImagePlus className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400 shrink-0" />
                  <span>Pilih Galeri</span>
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 bg-white dark:bg-slate-950/70 rounded-lg border border-slate-300/80 dark:border-slate-700/75 focus-within:border-red-400/80 dark:focus-within:border-red-500/70 px-2.5 h-10 sm:h-9 transition-colors">
          <span className="text-[11px] font-semibold text-slate-400 dark:text-slate-500 shrink-0">Rp</span>
          <SafeNumericInput
            ariaLabel={inputAriaLabel}
            value={value}
            formatDisplay={formatThousandsID}
            onChange={onChangeValue}
            className="w-full min-w-0 text-sm font-bold font-mono-num text-slate-900 dark:text-slate-100 bg-transparent focus:outline-none text-right"
          />
        </div>

        <MiniPhotoScanPreview
          compact={true}
          disabled={isScanning || isPreparing}
          photos={photos}
          onRotate={(id) => void handleRotatePhoto(id)}
          onRemove={handleRemovePhoto}
          onScanAll={() =>
            void runScanTargets(photosRef.current.filter((p) => p.status !== 'done'))
          }
          onRetryOne={(photo) => void runScanTargets([photo])}
        />
      </div>

      <div className="pt-2 border-t border-slate-200/75 dark:border-slate-700/55 space-y-1.5">
        {ocrSource && (
          <div className="flex items-center justify-between gap-1">
            <span
              className={`text-[10.5px] font-semibold inline-flex items-center gap-1 ${
                ocrSource === 'offline'
                  ? 'text-amber-700 dark:text-amber-300'
                  : 'text-emerald-700 dark:text-emerald-400'
              }`}
            >
              {ocrSource === 'offline' ? 'Offline OCR' : 'AI Online'}
            </span>
          </div>
        )}
        {scanError && <p className="text-[11px] text-red-600 dark:text-red-400 leading-snug">{scanError}</p>}
        {scanNotice && (
          <p className="text-[11px] text-amber-700 dark:text-amber-300 leading-snug font-medium">{scanNotice}</p>
        )}
        {children}
      </div>
    </div>
  );
}
