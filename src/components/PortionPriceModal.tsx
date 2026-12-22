import {useEffect, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {Plus, X} from 'lucide-react';
import {
  CIMOL_CATEGORIES,
  PAPER_BAG_CATEGORIES,
  PAPER_BOWL_REFERENCE_PRICE,
  formatRupiah,
  normalizePortionPrices,
} from '../constants/categories';
import type {PortionPrices} from '../types/cimol';
import {formatThousandsID, parseUnsignedInt} from '../utils/numberFormat';
import {SafeNumericInput} from './SafeNumericInput';

interface PortionPriceModalProps {
  isOpen: boolean;
  initialPrices: PortionPrices;
  onClose: () => void;
  onSave: (nextPrices: PortionPrices) => void;
}

function buildDraftCopy(prices: PortionPrices): PortionPrices {
  const normalized = normalizePortionPrices(prices);
  return {
    bojot: {...normalized.bojot},
    mozza: {...normalized.mozza},
    ayam: {...normalized.ayam},
    beef: {...normalized.beef},
    kuah: normalized.kuah,
    mixBojotMozza: normalized.mixBojotMozza,
    mixAyamBeef: normalized.mixAyamBeef,
    frozen: normalized.frozen,
    airMineral: normalized.airMineral,
    customMenus: [...(normalized.customMenus ?? [])],
    hiddenPriceKeys: [...(normalized.hiddenPriceKeys ?? [])],
  };
}

export function PortionPriceModal({
  isOpen,
  initialPrices,
  onClose,
  onSave,
}: PortionPriceModalProps) {
  const [draftPrices, setDraftPrices] = useState<PortionPrices>(() =>
    buildDraftCopy(initialPrices),
  );
  const [isPriceEditMode, setIsPriceEditMode] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [newMenuName, setNewMenuName] = useState('');
  const [newMenuPrice, setNewMenuPrice] = useState('');
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setDraftPrices(buildDraftCopy(initialPrices));
    setIsPriceEditMode(false);
    setAddMenuOpen(false);
    setNewMenuName('');
    setNewMenuPrice('');
    setConfirmDeleteKey(null);
  }, [isOpen, initialPrices]);

  if (!isOpen) return null;

  const closeModal = () => {
    setIsPriceEditMode(false);
    setAddMenuOpen(false);
    setConfirmDeleteKey(null);
    onClose();
  };

  const handleSavePrices = () => {
    onSave(normalizePortionPrices(draftPrices));
    closeModal();
  };

  const handleAddCustomMenu = () => {
    const trimmedName = newMenuName.trim();
    if (!trimmedName) return;
    const priceNum = parseUnsignedInt(newMenuPrice);
    const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setDraftPrices((prev) => ({
      ...prev,
      customMenus: [...(prev.customMenus ?? []), {id, name: trimmedName, price: priceNum}],
    }));
    setNewMenuName('');
    setNewMenuPrice('');
    setAddMenuOpen(false);
  };

  const handleConfirmDeletePriceRow = (rowKey: string) => {
    if (rowKey.startsWith('custom:')) {
      const targetId = rowKey.slice('custom:'.length);
      setDraftPrices((prev) => ({
        ...prev,
        customMenus: (prev.customMenus ?? []).filter((item) => item.id !== targetId),
      }));
    } else {
      setDraftPrices((prev) => ({
        ...prev,
        hiddenPriceKeys: Array.from(new Set([...(prev.hiddenPriceKeys ?? []), rowKey])),
      }));
    }
    setConfirmDeleteKey(null);
  };

  const hiddenKeys = new Set(draftPrices.hiddenPriceKeys ?? []);
  const besarRows = PAPER_BAG_CATEGORIES.map((key) => ({
    rowKey: `besar:${key}`,
    catKey: key,
    label: `${CIMOL_CATEGORIES.find((c) => c.key === key)!.name} Besar`,
  })).filter((r) => !hiddenKeys.has(r.rowKey));

  const kecilRows = PAPER_BAG_CATEGORIES.map((key) => ({
    rowKey: `kecil:${key}`,
    catKey: key,
    label: `${CIMOL_CATEGORIES.find((c) => c.key === key)!.name} Kecil`,
  })).filter((r) => !hiddenKeys.has(r.rowKey));

  const otherBuiltinRows = (
    [
      {
        rowKey: 'kuah',
        key: 'kuah' as const,
        label: 'Kuah',
        sublabel: `Referensi Paper Bowl (Kuah): ${formatRupiah(PAPER_BOWL_REFERENCE_PRICE)}`,
      },
      {
        rowKey: 'mixBojotMozza',
        key: 'mixBojotMozza' as const,
        label: 'Mix Bojot Mozza',
        sublabel: 'Berlaku untuk varian Mix mengandung Bojot',
      },
      {
        rowKey: 'mixAyamBeef',
        key: 'mixAyamBeef' as const,
        label: 'Mix Ayam Beef',
        sublabel: 'Berlaku untuk varian Mix non-Bojot',
      },
      {
        rowKey: 'frozen',
        key: 'frozen' as const,
        label: 'Cimol Frozen',
      },
      {
        rowKey: 'airMineral',
        key: 'airMineral' as const,
        label: 'Air Mineral 600 ML',
      },
    ] as Array<{
      rowKey: string;
      key: 'kuah' | 'mixBojotMozza' | 'mixAyamBeef' | 'frozen' | 'airMineral';
      label: string;
      sublabel?: string;
    }>
  ).filter((r) => !hiddenKeys.has(r.rowKey));

  const customRows = draftPrices.customMenus ?? [];

  const renderEditablePriceRow = (params: {
    rowKey: string;
    label: string;
    sublabel?: string;
    value: number;
    onChangeValue: (nextVal: number) => void;
  }) => {
    const isConfirming = confirmDeleteKey === params.rowKey;
    return (
      <div key={params.rowKey} className="py-2">
        <AnimatePresence mode="wait" initial={false}>
          {isConfirming ? (
            <motion.div
              key="confirm-delete"
              initial={{opacity: 0, y: -4}}
              animate={{opacity: 1, y: 0}}
              exit={{opacity: 0, y: -4}}
              transition={{duration: 0.16, ease: 'easeOut'}}
              className="flex items-center justify-between gap-2 bg-red-50/90 border border-red-200 rounded-lg px-2.5 py-1.5"
            >
              <span className="text-xs font-semibold text-red-900">
                Yakin mau hapus?
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => handleConfirmDeletePriceRow(params.rowKey)}
                  className="h-7 px-2.5 rounded-md bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer"
                >
                  Ya
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteKey(null)}
                  className="h-7 px-2.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                >
                  Batal
                </button>
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="normal-row"
              initial={{opacity: 0}}
              animate={{opacity: 1}}
              exit={{opacity: 0}}
              transition={{duration: 0.12}}
              className="flex items-center justify-between gap-2.5"
            >
              <div className="min-w-0 flex-1">
                <span className="text-xs sm:text-sm font-semibold text-slate-800 block truncate">
                  {params.label}
                </span>
                {params.sublabel && (
                  <span className="text-[10px] text-slate-500 block leading-tight mt-0.5">
                    {params.sublabel}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <div className="flex items-center gap-1 bg-white rounded-lg border border-slate-200 px-2 h-8 w-28">
                  <span className="text-[11px] text-slate-400">Rp</span>
                  <SafeNumericInput
                    ariaLabel={`Harga ${params.label}`}
                    value={params.value}
                    formatDisplay={formatThousandsID}
                    onChange={params.onChangeValue}
                    className="w-full text-xs font-bold font-mono-num text-right text-slate-900 focus:outline-none"
                  />
                </div>

                {isPriceEditMode && (
                  <button
                    type="button"
                    onClick={() => {
                      setAddMenuOpen(false);
                      setConfirmDeleteKey(params.rowKey);
                    }}
                    aria-label={`Hapus ${params.label}`}
                    title={`Hapus ${params.label}`}
                    className="w-7 h-7 rounded-lg bg-red-50 hover:bg-red-100 text-red-600 flex items-center justify-center cursor-pointer transition-colors shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-atur-harga-title"
    >
      <div className="w-full max-w-md max-h-[88vh] flex flex-col rounded-2xl bg-white shadow-xl overflow-hidden">
        <div className="px-4 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
          <h3
            id="modal-atur-harga-title"
            className="text-base font-bold text-slate-900"
          >
            Atur Harga Menu
          </h3>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setIsPriceEditMode((prev) => !prev);
                setAddMenuOpen(false);
                setConfirmDeleteKey(null);
              }}
              className={`h-8 px-2.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                isPriceEditMode
                  ? 'bg-red-50 text-red-700 border border-red-200'
                  : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
              }`}
            >
              {isPriceEditMode ? 'Selesai' : 'Edit'}
            </button>
            <button
              type="button"
              onClick={closeModal}
              aria-label="Tutup modal harga"
              className="w-8 h-8 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-500 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-4 overflow-y-auto space-y-4">
          {/* Inline Mode Edit Controls at the VERY TOP */}
          <AnimatePresence initial={false}>
            {isPriceEditMode && (
              <motion.div
                key="edit-top-bar"
                initial={{opacity: 0, height: 0, y: -6}}
                animate={{opacity: 1, height: 'auto', y: 0}}
                exit={{opacity: 0, height: 0, y: -6}}
                transition={{duration: 0.18, ease: 'easeOut'}}
                className="overflow-hidden space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDeleteKey(null);
                      setAddMenuOpen((prev) => !prev);
                    }}
                    className="flex-1 h-9 px-3 rounded-xl border border-dashed border-red-300 bg-red-50/70 hover:bg-red-50 text-red-700 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>+ Tambah Menu</span>
                  </button>

                  {(draftPrices.hiddenPriceKeys?.length ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setDraftPrices((prev) => ({
                          ...prev,
                          hiddenPriceKeys: [],
                        }))
                      }
                      className="h-9 px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-[11px] font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
                    >
                      Tampilkan Semua
                    </button>
                  )}
                </div>

                <AnimatePresence initial={false}>
                  {addMenuOpen && (
                    <motion.div
                      key="inline-add-menu-form"
                      initial={{opacity: 0, height: 0, y: -6}}
                      animate={{opacity: 1, height: 'auto', y: 0}}
                      exit={{opacity: 0, height: 0, y: -6}}
                      transition={{duration: 0.18, ease: 'easeOut'}}
                      className="overflow-hidden"
                    >
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2.5">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <div>
                            <label
                              htmlFor="new-custom-menu-name"
                              className="text-[11px] font-semibold text-slate-600 block mb-1"
                            >
                              Nama Menu
                            </label>
                            <input
                              id="new-custom-menu-name"
                              type="text"
                              placeholder="Misal: Cimol Spesial"
                              value={newMenuName}
                              onChange={(e) => setNewMenuName(e.target.value)}
                              className="w-full h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-900 focus:outline-none focus:border-red-500"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="new-custom-menu-price"
                              className="text-[11px] font-semibold text-slate-600 block mb-1"
                            >
                              Harga (Rp)
                            </label>
                            <div className="flex items-center gap-1 bg-white rounded-lg border border-slate-200 px-2.5 h-9 focus-within:border-red-500">
                              <span className="text-[11px] text-slate-400">Rp</span>
                              <input
                                id="new-custom-menu-price"
                                type="text"
                                inputMode="numeric"
                                pattern="[0-9]*"
                                placeholder="15000"
                                value={newMenuPrice}
                                onChange={(e) => {
                                  const digits = e.target.value.replace(/[^0-9]/g, '');
                                  setNewMenuPrice(
                                    digits ? String(parseInt(digits, 10) || 0) : '',
                                  );
                                }}
                                className="w-full text-xs font-bold font-mono-num text-right text-slate-900 focus:outline-none"
                              />
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setAddMenuOpen(false);
                              setNewMenuName('');
                              setNewMenuPrice('');
                            }}
                            className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
                          >
                            Batal
                          </button>
                          <button
                            type="button"
                            onClick={handleAddCustomMenu}
                            disabled={!newMenuName.trim()}
                            className="h-8 px-3.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                          >
                            Tambah
                          </button>
                        </div>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Porsi Besar (otomatis mengisi Kecil = setengahnya) */}
          {besarRows.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold uppercase tracking-wide text-slate-500">
                  Porsi Besar
                </p>
                <span className="text-[10px] text-slate-400">
                  Otomatis atur Porsi Kecil = 50%
                </span>
              </div>
              <div className="divide-y divide-slate-100 rounded-xl bg-slate-50 px-3">
                {besarRows.map((row) =>
                  renderEditablePriceRow({
                    rowKey: row.rowKey,
                    label: row.label,
                    value: draftPrices[row.catKey].besar,
                    onChangeValue: (nextBesar) =>
                      setDraftPrices((prev) => ({
                        ...prev,
                        [row.catKey]: {
                          besar: nextBesar,
                          kecil: Math.round(nextBesar / 2),
                        },
                      })),
                  }),
                )}
              </div>
            </div>
          )}

          {/* Porsi Kecil */}
          {kecilRows.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-bold uppercase tracking-wide text-slate-500">
                Porsi Kecil
              </p>
              <div className="divide-y divide-slate-100 rounded-xl bg-slate-50 px-3">
                {kecilRows.map((row) =>
                  renderEditablePriceRow({
                    rowKey: row.rowKey,
                    label: row.label,
                    value: draftPrices[row.catKey].kecil,
                    onChangeValue: (nextKecil) =>
                      setDraftPrices((prev) => ({
                        ...prev,
                        [row.catKey]: {...prev[row.catKey], kecil: nextKecil},
                      })),
                  }),
                )}
              </div>
            </div>
          )}

          {/* Menu Lainnya & Varian Mix */}
          {(otherBuiltinRows.length > 0 || customRows.length > 0) && (
            <div className="space-y-1.5">
              <p className="text-xs font-bold uppercase tracking-wide text-slate-500">
                Menu Lainnya &amp; Varian Mix
              </p>
              <div className="divide-y divide-slate-100 rounded-xl bg-slate-50 px-3">
                {otherBuiltinRows.map((row) =>
                  renderEditablePriceRow({
                    rowKey: row.rowKey,
                    label: row.label,
                    sublabel: row.sublabel,
                    value: draftPrices[row.key],
                    onChangeValue: (nextVal) =>
                      setDraftPrices((prev) => ({
                        ...prev,
                        [row.key]: nextVal,
                      })),
                  }),
                )}
                {customRows.map((cItem) =>
                  renderEditablePriceRow({
                    rowKey: `custom:${cItem.id}`,
                    label: cItem.name,
                    sublabel: 'Menu Tambahan',
                    value: cItem.price,
                    onChangeValue: (nextVal) =>
                      setDraftPrices((prev) => ({
                        ...prev,
                        customMenus: (prev.customMenus ?? []).map((entry) =>
                          entry.id === cItem.id ? {...entry, price: nextVal} : entry,
                        ),
                      })),
                  }),
                )}
              </div>
            </div>
          )}
        </div>

        <div className="px-4 py-3 border-t border-slate-100 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={closeModal}
            className="h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold cursor-pointer"
          >
            Batal
          </button>
          <button
            type="button"
            onClick={handleSavePrices}
            className="h-10 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold cursor-pointer"
          >
            Simpan Harga
          </button>
        </div>
      </div>
    </div>
  );
}
