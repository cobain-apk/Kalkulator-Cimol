import {FileText, Info, Loader2, RotateCw, ScanLine, X} from 'lucide-react';
import type {PhotoScanItem} from '../types/cimol';

interface MiniPhotoScanPreviewProps {
  photos: PhotoScanItem[];
  onRotate: (photoId: string) => void;
  onRemove: (photoId: string) => void;
  onScanAll: () => void;
  onRetryOne: (photo: PhotoScanItem) => void;
  compact?: boolean;
  disabled?: boolean;
}

export function MiniPhotoScanPreview({
  photos,
  onRotate,
  onRemove,
  onScanAll,
  onRetryOne,
  compact = false,
  disabled = false,
}: MiniPhotoScanPreviewProps) {
  if (photos.length === 0) return null;

  const isBusy = disabled || photos.some((p) => p.status === 'analyzing');
  const pendingCount = photos.filter((p) => p.status !== 'done').length;

  return (
    <div className="space-y-2.5">
      <div
        className={
          compact
            ? photos.length === 1
              ? 'grid grid-cols-1 gap-1.5'
              : 'grid grid-cols-2 gap-1.5'
            : 'grid grid-cols-3 sm:grid-cols-4 gap-2'
        }
      >
        {photos.map((photo, index) => {
          const isPdf = Boolean(photo.isPdf || photo.mimeType === 'application/pdf');
          return (
          <div
            key={photo.id}
            className="rounded-lg bg-slate-50 dark:bg-slate-800/75 border border-slate-200/80 dark:border-slate-700/70 overflow-hidden flex flex-col"
          >
            <div className={`relative ${compact ? 'aspect-[16/10]' : 'aspect-[4/3]'} bg-slate-100 dark:bg-slate-900`}>
              {isPdf ? (
                <div className="w-full h-full flex flex-col items-center justify-center p-2 bg-red-50/70 dark:bg-red-950/45 text-red-700 dark:text-red-300 text-center gap-1">
                  <FileText className="w-6 h-6 shrink-0" />
                  <span className="text-[10px] font-semibold text-slate-800 dark:text-slate-200 line-clamp-2 break-all px-1">
                    {photo.fileName || photo.label || `Z-Report_${index + 1}.pdf`}
                  </span>
                </div>
              ) : (
                <img
                  src={photo.dataUrl}
                  alt={`Foto ${index + 1}`}
                  className="w-full h-full object-cover"
                />
              )}
              {!isPdf && (
                <button
                  type="button"
                  onClick={() => onRotate(photo.id)}
                  disabled={isBusy}
                  title={`Putar Foto ${index + 1} 90°`}
                  aria-label={`Putar Foto ${index + 1} 90°`}
                  className="absolute top-1 left-1 w-7 h-7 sm:w-6 sm:h-6 rounded-md bg-slate-900/80 hover:bg-red-600 text-white flex items-center justify-center cursor-pointer disabled:opacity-50"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => onRemove(photo.id)}
                disabled={isBusy}
                aria-label={`Hapus ${isPdf ? 'PDF' : 'Foto'} ${index + 1}`}
                className="absolute top-1 right-1 w-7 h-7 sm:w-6 sm:h-6 rounded-md bg-slate-900/80 hover:bg-red-600 text-white flex items-center justify-center cursor-pointer disabled:opacity-50"
              >
                <X className="w-3.5 h-3.5" />
              </button>
              {photo.status === 'analyzing' && (
                <div className="absolute inset-0 bg-slate-950/60 flex items-center justify-center">
                  <Loader2 className="w-4 h-4 text-white animate-spin" />
                </div>
              )}
            </div>
            <div className="px-2 py-1 flex items-center justify-between text-[10px]">
              <span className="font-semibold text-slate-700 dark:text-slate-200 font-mono-num">
                {isPdf ? `PDF ${index + 1}` : `Foto ${index + 1}`}
              </span>
              {photo.status === 'ready' && (
                <span className="text-amber-700 dark:text-amber-300 font-semibold">Siap Scan</span>
              )}
              {photo.status === 'analyzing' && (
                <span className="text-slate-500 dark:text-slate-400">Membaca...</span>
              )}
              {photo.status === 'done' && (
                <span
                  className={`px-1 py-0.5 rounded font-semibold ${
                    photo.ocrSource === 'offline'
                      ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                      : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                  }`}
                >
                  {photo.ocrSource === 'offline' ? '📴 Offline' : '⚡ Online'}
                </span>
              )}
              {photo.status === 'error' && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onRetryOne(photo)}
                  className="text-red-600 dark:text-red-400 font-semibold underline cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Ulangi
                </button>
              )}
            </div>
          </div>
          );
        })}
      </div>

      <div>
        <button
          type="button"
          onClick={onScanAll}
          disabled={isBusy || pendingCount === 0}
          className={`w-full ${
            compact ? 'min-h-[38px] py-2 px-2.5 text-[11px]' : 'min-h-[44px] sm:min-h-[40px] py-2.5 px-4 text-xs sm:text-sm'
          } rounded-xl bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 dark:bg-red-950/45 dark:hover:bg-red-950/70 dark:text-red-300 dark:border-red-800/70 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 dark:disabled:bg-slate-800 dark:disabled:text-slate-500 dark:disabled:border-slate-700 font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed transition-colors whitespace-nowrap`}
        >
          {isBusy ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>Membaca foto...</span>
            </>
          ) : (
            <>
              <ScanLine className="w-3.5 h-3.5 shrink-0" />
              <span>
                {pendingCount > 0
                  ? `Scan Semua Foto (${pendingCount})`
                  : 'Semua Foto Sudah Dipindai'}
                </span>
              </>
            )}
          </button>
          <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-center gap-1 text-center leading-tight">
            <Info className="w-3 h-3 shrink-0 text-slate-400 dark:text-slate-500" />
            <span>Pastikan foto struk lurus dan terang sebelum dipindai.</span>
          </p>
      </div>
    </div>
  );
}
