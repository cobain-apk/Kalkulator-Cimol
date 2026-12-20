import {useState} from 'react';
import {Download, X} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [dismissed, setDismissed] = useState(false);
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled || dismissed) {
    return null;
  }

  if (!isInstallable && !isIOS) {
    return null;
  }

  return (
    <>
      <div className="bg-red-50/95 border-b border-red-200/80 px-3 sm:px-6 py-1.5 no-print">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <img
              src="./pwa-192x192.png"
              alt="Hitung Cimol Bojot AA"
              className="w-5 h-5 rounded-md shrink-0 border border-red-200/80 bg-white"
            />
            <span className="text-[11px] sm:text-xs font-medium text-slate-700 truncate">
              Pasang Hitung Cimol Bojot AA untuk akses cepat &amp; offline
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (isInstallable) {
                  void install();
                } else if (isIOS) {
                  setShowIOSGuide(true);
                }
              }}
              className="h-7 px-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shadow-xs active:scale-95 transition-transform"
            >
              <Download className="w-3 h-3 shrink-0" />
              <span>Install App</span>
            </button>
            <button
              type="button"
              onClick={() => setDismissed(true)}
              aria-label="Tutup banner install"
              className="w-7 h-7 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-red-100/70 inline-flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {showIOSGuide && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="ios-pwa-install-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 no-print"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white border border-slate-200 shadow-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3
                id="ios-pwa-install-title"
                className="text-sm font-bold text-slate-900"
              >
                Install di iPhone / iPad
              </h3>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              1. Ketuk tombol <strong>Bagikan (Share)</strong> pada Safari.
              <br />
              2. Gulir ke bawah lalu pilih <strong>Tambahkan ke Layar Utama</strong>{' '}
              (Add to Home Screen).
            </p>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="w-full h-9 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
            >
              Mengerti
            </button>
          </div>
        </div>
      )}
    </>
  );
}
