import 'dotenv/config';
import express from 'express';
import path from 'path';
import {fileURLToPath} from 'url';
import {GoogleGenAI, ThinkingLevel, Type} from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

interface SizeCount {
  besar: number;
  kecil: number;
}

interface KuahVariantsCount {
  bojot: number;
  mozza: number;
  ayam: number;
  beef: number;
}

interface ReceiptSubItem {
  name: string;
  qty: number;
  category?:
    | 'bojot'
    | 'mozza'
    | 'ayam'
    | 'beef'
    | 'kuah'
    | 'frozen'
    | 'airMineral'
    | 'mix'
    | 'bundling';
  size?: 'besar' | 'kecil' | 'normal';
  price?: number;
  lineTotal?: number;
}

type MixVariantKey =
  | 'bojotMozza'
  | 'bojotAyam'
  | 'bojotBeef'
  | 'mozzaAyam'
  | 'mozzaBeef'
  | 'ayamBeef';

interface MixItemEntry {
  name: string;
  qty: number;
  variant?: MixVariantKey;
}

interface MixSalesCount {
  bojotMozza: number;
  bojotAyam: number;
  bojotBeef: number;
  mozzaAyam: number;
  mozzaBeef: number;
  ayamBeef: number;
  items: MixItemEntry[];
}

interface SalesDetection {
  rawText: string;
  receiptDate?: string | null;
  subItems: ReceiptSubItem[];
  totalItemSoldReceipt: number | null;
  detectedBreakdown: {
    bojot: SizeCount;
    mozza: SizeCount;
    ayam: SizeCount;
    beef: SizeCount;
    kuah: number;
    frozen: number;
    airMineral: number;
    bundlingNgejuBeef: number;
  };
  kuahVariants: KuahVariantsCount;
  mixSales: MixSalesCount;
  detected: {
    bojot: number;
    mozza: number;
    ayam: number;
    beef: number;
    kuah: number;
    frozen: number;
    airMineral: number;
  };
  detectedPayments: {
    grossSales: number;
    qrBca: number;
    tiktokGo: number;
    gofood: number;
    tiktokGoDiscount: number;
    cashOut: number;
    cashIn: number;
    totalCash: number;
    totalOmset: number;
    totalNonTunai: number;
    expectedTotalCash: number;
    cashValidationDiff: number | null;
  };
  notes: string;
}

interface ApiKeysPayload {
  primaryApiKey?: string;
  backupApiKey?: string;
}

function createGenAIClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function resolveCandidateApiKeys(apiKeys?: ApiKeysPayload): string[] {
  const candidates: string[] = [];
  const addKey = (val?: string) => {
    const cleaned = typeof val === 'string' ? val.trim() : '';
    if (cleaned && !candidates.includes(cleaned)) {
      candidates.push(cleaned);
    }
  };
  const customPrimary = typeof apiKeys?.primaryApiKey === 'string' ? apiKeys.primaryApiKey.trim() : '';
  const customBackup = typeof apiKeys?.backupApiKey === 'string' ? apiKeys.backupApiKey.trim() : '';
  const envKey = process.env.GEMINI_API_KEY?.trim() ?? '';

  if (customPrimary) {
    addKey(customPrimary);
    if (customBackup) addKey(customBackup);
    else if (envKey) addKey(envKey);
  } else {
    if (envKey) addKey(envKey);
    if (customBackup) addKey(customBackup);
  }
  return candidates;
}

function sanitizeCount(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) {
    return 0;
  }
  return Math.round(num);
}

const SALES_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    rawText: {
      type: Type.STRING,
      description:
        'Transkripsi lengkap semua teks. Untuk STRUK PENJUALAN Dretail: WAJIB mulai dari baris paling atas nama outlet ("CIMOL BOJOT AA <NAMA DAERAH>"), alamat jalan, "---Shift Report Settlement---", "ReportNo : ...", "OP : ...", "First Login : ...", "Start : ...", "End : ...", seluruh baris Category & menu + harga satuan + qty + subtotal, "---MODIFIER---", "Total Qty Item Penjualan", SUMMARY SALES, METHOD OF PAYMENT, hingga "---Cash In Cash Out---" (multi-kolom baca kolom kiri atas-ke-bawah penuh dulu, baru kolom tengah, lalu kanan). Untuk SCREENSHOT KALKULATOR STOCK OPNAME / Input Barang SO (kolom Stock Sisa Kemarin, Stock DC Hari Ini, Penjualan, Stock Fisik): tulis header "[STOCK OPNAME]", "Tanggal SO: YYYY-MM-DD" jika ada, lalu SETIAP baris barang (termasuk Cimol Bojot, Cimol Keju (Mozza), Cimol Ayam, Cimol Beef, Cimol Frozen, Air Mineral 600 mL, Paper Bag, Paper Bowl (Kuah)) dalam format "SO_ROW: Nama Barang | Stock Sisa Kemarin | Stock DC Hari Ini | Penjualan | Stock Fisik" (isi 0 atau - jika kosong). Jika ada banyak foto, pisahkan tiap foto dengan "[Foto 1]", "[Foto 2]", dst dan pisahkan setiap baris dengan (\\n).',
    },
    receiptDate: {
      type: Type.STRING,
      description:
        'Tanggal struk format YYYY-MM-DD yang diambil PERTAMA dari baris "Start :" (contoh "Start : 30-11-26 17:20:18" -> "2026-11-30", abaikan jam). Jika baris "Start :" tidak ada/buram, ambil dari baris "End :". Kosongkan ("") jika tidak ada.',
    },
    subItems: {
      type: Type.ARRAY,
      description:
        'Daftar HANYA item produk fisik yang terjual (memiliki qty porsi & nominal rupiah). Jika menerima beberapa foto yang tumpang tindih (overlap), DEDUPLIKASI: item identik [Kategori + Nama + Harga Satuan + Qty + Subtotal] cukup dimasukkan SATU kali. ABAIKAN sepenuhnya: "JENIS PEMESANAN", "VOID", "---MODIFIER---" / "Toping" / bumbu / level pedas (KECUALI item menu Frozen seperti "FROZEN KEJU BALADO" harus tetap masuk sebagai frozen!), baris "Category:..." atau judul kategori induk tanpa porsi/varian, baris "Total", pajak, diskon, atau persentase "100%". JANGAN PERNAH default ke "mozza".',
      items: {
        type: Type.OBJECT,
        properties: {
          name: {
            type: Type.STRING,
            description: 'Nama menu utuh sesuai struk (gabungkan jika terpotong 2 baris, misal "CIMOL AYAM PORSI BESAR", "CIMOL MOZARELLA KUAH KEJU", "MIX MOZZA AYAM", "NGEJU BEEF SMALL", "FROZEN KEJU BALADO").',
          },
          qty: {
            type: Type.INTEGER,
            description: 'Qty porsi asli dari struk untuk menu ini (bukan persentase seperti 100% dan bukan harga rupiah; jangan dikalikan 2).',
          },
          category: {
            type: Type.STRING,
            description: 'Salah satu dari: bojot, mozza, ayam, beef, kuah, frozen, airMineral, bundling, mix. Gunakan "bundling" untuk Ngeju Beef / Category:Bundling.',
          },
          size: {
            type: Type.STRING,
            description: 'Salah satu dari: besar, kecil, normal.',
          },
          price: {
            type: Type.INTEGER,
            description: 'Harga satuan menu ini jika tertera (misal 12000). Isi 0 jika tidak ada.',
          },
          lineTotal: {
            type: Type.INTEGER,
            description: 'Subtotal harga baris menu ini jika tertera (misal 36000). Isi 0 jika tidak ada.',
          },
        },
        required: ['name', 'qty', 'category', 'size'],
      },
    },
    totalItemSoldReceipt: {
      type: Type.INTEGER,
      description:
        'Angka pada baris "Total Qty Item Penjualan" / "Total Item Sold" / "Total Qty" di bagian paling bawah struk (contoh: 81). Isi 0 jika tidak tertulis di foto ini.',
    },
    bojotBesar: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi BESAR (bernilai 2) untuk kategori Cimol Bojot (bukan Kuah dan bukan Mix). Isi 0 jika tidak ada.',
    },
    bojotKecil: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi KECIL (bernilai 1) untuk kategori Cimol Bojot (bukan Kuah dan bukan Mix). Isi 0 jika tidak ada.',
    },
    mozzaBesar: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi BESAR (bernilai 2) untuk kategori Cimol Mozza (bukan Kuah dan bukan Mix). Isi 0 jika tidak ada.',
    },
    mozzaKecil: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi KECIL (bernilai 1) untuk kategori Cimol Mozza (bukan Kuah dan bukan Mix). Isi 0 jika tidak ada.',
    },
    ayamBesar: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi BESAR (bernilai 2) untuk kategori Cimol Ayam (bukan Kuah dan bukan Mix). Isi 0 jika tidak ada.',
    },
    ayamKecil: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi KECIL (bernilai 1) untuk kategori Cimol Ayam (bukan Kuah dan bukan Mix). Isi 0 jika tidak ada.',
    },
    beefBesar: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi BESAR (bernilai 2) untuk kategori Cimol Beef (bukan Kuah dan bukan Mix). Isi 0 jika tidak ada.',
    },
    beefKecil: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi KECIL (bernilai 1) untuk kategori Cimol Beef (bukan Kuah dan bukan Mix). Isi 0 jika tidak ada.',
    },
    kuahBojot: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi Cimol Kuah Bojot. Untuk Kuah TIDAK ada Besar/Kecil (semua sama, 1 porsi = 1 satuan stok). JANGAN masukkan ke bojotBesar atau bojotKecil. Isi 0 jika tidak ada.',
    },
    kuahMozza: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi Cimol Kuah Mozza (kuah keju/mozzarella). Untuk Kuah TIDAK ada Besar/Kecil (semua sama, 1 porsi = 1 satuan stok). JANGAN masukkan ke mozzaBesar atau mozzaKecil. Isi 0 jika tidak ada.',
    },
    kuahAyam: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi Cimol Kuah Ayam. Untuk Kuah TIDAK ada Besar/Kecil (semua sama, 1 porsi = 1 satuan stok). JANGAN masukkan ke ayamBesar atau ayamKecil. Isi 0 jika tidak ada.',
    },
    kuahBeef: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi Cimol Kuah Beef (kuah sapi/daging). Untuk Kuah TIDAK ada Besar/Kecil (semua sama, 1 porsi = 1 satuan stok). JANGAN masukkan ke beefBesar atau beefKecil. Isi 0 jika tidak ada.',
    },
    mixBojotMozza: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi Cimol Mix Bojot + Mozza (Bojot Mix Mozza / Mozza Mix Bojot). Untuk Mix TIDAK ada Besar/Kecil (1 porsi = Bojot 1 + Mozza 1). JANGAN masukkan ke bojotBesar/bojotKecil/mozzaBesar/mozzaKecil. Isi 0 jika tidak ada.',
    },
    mixBojotAyam: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi Cimol Mix Bojot + Ayam (Bojot Mix Ayam / Ayam Mix Bojot). Untuk Mix TIDAK ada Besar/Kecil (1 porsi = Bojot 1 + Ayam 1). JANGAN masukkan ke bojotBesar/bojotKecil/ayamBesar/ayamKecil. Isi 0 jika tidak ada.',
    },
    mixBojotBeef: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi Cimol Mix Bojot + Beef (Bojot Mix Beef / Beef Mix Bojot). Untuk Mix TIDAK ada Besar/Kecil (1 porsi = Bojot 1 + Beef 1). JANGAN masukkan ke bojotBesar/bojotKecil/beefBesar/beefKecil. Isi 0 jika tidak ada.',
    },
    mixMozzaAyam: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi Cimol Mix Mozza + Ayam (Mozza Mix Ayam / Ayam Mix Mozza). Untuk Mix TIDAK ada Besar/Kecil (1 porsi = Mozza 1 + Ayam 1). JANGAN masukkan ke mozzaBesar/mozzaKecil/ayamBesar/ayamKecil. Isi 0 jika tidak ada.',
    },
    mixMozzaBeef: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi Cimol Mix Mozza + Beef (Mozza Mix Beef / Beef Mix Mozza). Untuk Mix TIDAK ada Besar/Kecil (1 porsi = Mozza 1 + Beef 1). JANGAN masukkan ke mozzaBesar/mozzaKecil/beefBesar/beefKecil. Isi 0 jika tidak ada.',
    },
    mixAyamBeef: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi Cimol Mix Ayam + Beef (Ayam Mix Beef / Beef Mix Ayam). Untuk Mix TIDAK ada Besar/Kecil (1 porsi = Ayam 1 + Beef 1). JANGAN masukkan ke ayamBesar/ayamKecil/beefBesar/beefKecil. Isi 0 jika tidak ada.',
    },
    cimolFrozen: {
      type: Type.INTEGER,
      description:
        'Jumlah kemasan/pack Cimol Frozen (beku/frozen pack). 1 pack = 1 satuan stok. Isi 0 jika tidak ada.',
    },
    airMineral: {
      type: Type.INTEGER,
      description:
        'Jumlah botol Air Mineral 600 ML (air mineral / aqua / air botol). 1 botol = 1 satuan stok. Isi 0 jika tidak ada.',
    },
    bundlingNgejuBeef: {
      type: Type.INTEGER,
      description:
        'Jumlah porsi Category:Bundling "Ngeju Beef SMALL" (paket Bundling Beef Kecil + Mozza Kecil). Isi 0 jika tidak ada.',
    },
    grossSales: {
      type: Type.INTEGER,
      description:
        '[ITEM_SALES] Angka "ITEM SALES" / "Subtotal" di SUMMARY SALES Dretail ATAU "Total Penjualan" di Rekap Penjualan klikit (angka bulat tanpa titik, misal 827.000 -> 827000 atau Rp746.000 -> 746000). DILARANG menjumlahkan harga dari rincian menu. Isi 0 jika tidak tertulis.',
    },
    qrBca: {
      type: Type.INTEGER,
      description:
        '[QR_BCA] Angka "QR BCA" pada Method of Payment Dretail ATAU "Add Order - QR PAYMENT" / "klikit Add Order - QRIS" pada Rekap Metode Pembayaran klikit (diambil HANYA SATU kali, misal 320.000 -> 320000). Isi 0 jika tidak ada.',
    },
    tiktokGo: {
      type: Type.INTEGER,
      description:
        '[TIKTOK_GO] Angka "TIKTOK GO" / "TIKTOK" pada Method of Payment (diambil HANYA SATU kali, misal 37.000 -> 37000). Angka ini SUDAH harga bersih setelah diskon, JANGAN dikurangi diskon lagi. Isi 0 jika tidak ada.',
    },
    gofood: {
      type: Type.INTEGER,
      description:
        '[GOFOOD] Angka pembayaran "gofood - N/A" / "GoFood" di Rekap Metode Pembayaran klikit atau "GOFOOD" di Method of Payment Dretail (misal Rp120.401 -> 120401). JANGAN digabung dengan TikTok Go. Isi 0 jika tidak ada.',
    },
    tiktokGoDiscount: {
      type: Type.INTEGER,
      description:
        '[DISCOUNT_BILL] Angka "DISCOUNT BILL" di Dretail (abaikan tanda kurung, misal "(7.000)" -> 7000) ATAU hasil penjumlahan "Merchant Discount" + "Platform Discount" di Rekap Penjualan klikit (misal 168550 + 66049 = 234599). Isi 0 jika tidak ada.',
    },
    cashOut: {
      type: Type.INTEGER,
      description:
        '[CASH_OUT] Nominal pengeluaran kas dari bagian "---Cash In Cash Out---" Dretail (Cash Out / minus, misal "-25.000" -> 25000) ATAU "Transaksi Kasir -> Cash Out" di Ringkasan Shift klikit (misal Rp100.000 -> 100000). Isi 0 jika tidak ada.',
    },
    cashIn: {
      type: Type.INTEGER,
      description:
        '[CASH_IN] Nominal pemasukan kas tambahan dari "---Cash In Cash Out---" atau "Transaksi Kasir -> Cash In" klikit (misal "+25.000" -> 25000). Isi 0 jika tidak ada.',
    },
    totalCash: {
      type: Type.INTEGER,
      description:
        '[CASH_STRUK] Angka "CASH" / "Total Settlement Cash" pada Method of Payment / Ringkasan Shift ASLI (misal 463.000 -> 463000). Jangan diubah.',
    },
    totalOmset: {
      type: Type.INTEGER,
      description:
        '[TOTAL_OMSET] Angka "OMSET" / "GROSS SALES" di Dretail ATAU omset bersih setelah diskon di klikit (Total Penjualan dikurangi Merchant & Platform Discount). DILARANG menjumlahkan rincian menu. Isi 0 jika tidak tertulis.',
    },
    notes: {
      type: Type.STRING,
      description:
        'Catatan singkat dalam Bahasa Indonesia mengenai hasil pembacaan item, validasi Total Qty Item Penjualan, serta Cek Omset dan Cek Cash (termasuk GoFood, QRIS/QR BCA, Cash Out / Cash In).',
    },
  },
  required: [
    'rawText',
    'subItems',
    'totalItemSoldReceipt',
    'bojotBesar',
    'bojotKecil',
    'mozzaBesar',
    'mozzaKecil',
    'ayamBesar',
    'ayamKecil',
    'beefBesar',
    'beefKecil',
    'kuahBojot',
    'kuahMozza',
    'kuahAyam',
    'kuahBeef',
    'mixBojotMozza',
    'mixBojotAyam',
    'mixBojotBeef',
    'mixMozzaAyam',
    'mixMozzaBeef',
    'mixAyamBeef',
    'cimolFrozen',
    'airMineral',
    'bundlingNgejuBeef',
    'grossSales',
    'qrBca',
    'tiktokGo',
    'gofood',
    'tiktokGoDiscount',
    'cashOut',
    'cashIn',
    'totalCash',
    'totalOmset',
    'notes',
  ],
};

interface RawParsedPayload {
  rawText?: string;
  subItems?: Array<{
    name?: string;
    qty?: number;
    category?: string;
    size?: string;
    price?: number;
    lineTotal?: number;
  }>;
  totalItemSoldReceipt?: number;
  bojotBesar?: number;
  bojotKecil?: number;
  mozzaBesar?: number;
  mozzaKecil?: number;
  ayamBesar?: number;
  ayamKecil?: number;
  beefBesar?: number;
  beefKecil?: number;
  kuahBojot?: number;
  kuahMozza?: number;
  kuahAyam?: number;
  kuahBeef?: number;
  mixBojotMozza?: number;
  mixBojotAyam?: number;
  mixBojotBeef?: number;
  mixMozzaAyam?: number;
  mixMozzaBeef?: number;
  mixAyamBeef?: number;
  cimolFrozen?: number;
  airMineral?: number;
  bundlingNgejuBeef?: number;
  grossSales?: number;
  qrBca?: number;
  tiktokGo?: number;
  gofood?: number;
  tiktokGoDiscount?: number;
  cashOut?: number;
  cashIn?: number;
  totalCash?: number;
  totalOmset?: number;
  notes?: string;
}

function sanitizeCategory(
  raw?: string,
): ReceiptSubItem['category'] {
  const val = (raw ?? '').toLowerCase().trim();
  if (
    val === 'bojot' ||
    val === 'mozza' ||
    val === 'ayam' ||
    val === 'beef' ||
    val === 'kuah' ||
    val === 'frozen' ||
    val === 'airmineral' ||
    val === 'bundling' ||
    val === 'mix'
  ) {
    return val === 'airmineral' ? 'airMineral' : val;
  }
  return undefined;
}

function sanitizeSize(raw?: string): ReceiptSubItem['size'] {
  const val = (raw ?? '').toLowerCase().trim();
  if (val === 'besar' || val === 'kecil' || val === 'normal') {
    return val;
  }
  return 'normal';
}

function classifyMixVariant(name: string): MixVariantKey | undefined {
  const lower = name.toLowerCase();
  const compact = name
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .replace(/CIMOL/g, '')
    .replace(/(?:MIX|CAMPUR)/g, '');

  const found = new Set<'bojot' | 'mozza' | 'ayam' | 'beef'>();
  let remainder = compact;

  const consume = (pattern: RegExp, key: 'bojot' | 'mozza' | 'ayam' | 'beef') => {
    if (pattern.test(remainder)) {
      found.add(key);
      remainder = remainder.replace(pattern, '');
    }
  };

  consume(
    /MOZZARELLA|MOZARELLA|MOZZARELA|MOZARELA|ZARELLA|ARELLA|RELLA|MOZZA|MOZA|MOZZ|MUZZARELLA|MUZARELLA|MUZZA|MUZA|MUZZ|KEJU/,
    'mozza',
  );
  consume(/BOJOT|BOJO|OJOT|BJT/, 'bojot');
  consume(/AYAM|AYM|CHICKEN/, 'ayam');
  consume(/BEEF|SAPI|DAGING/, 'beef');

  if (/\b(?:ori|pedas)\b/.test(lower)) {
    found.add('bojot');
  }

  // Handle clipped left-edge first flavor (e.g. "A AYAM" -> remainder "A" = Mozza + Ayam)
  if (found.size === 1 && remainder.length > 0) {
    if (/^(?:A|ZA|ZZA|LLA|RELLA)$/.test(remainder) || /(?:ZA|ZZA|LLA)$/.test(remainder)) {
      found.add('mozza');
    } else if (/^(?:T|OT|JOT)$/.test(remainder) || /(?:OT|JOT)$/.test(remainder)) {
      found.add('bojot');
    } else if (/^(?:M|AM|YAM)$/.test(remainder) || /(?:AM|YAM)$/.test(remainder)) {
      found.add('ayam');
    } else if (/^(?:F|EF|EEF)$/.test(remainder) || /(?:EF|EEF)$/.test(remainder)) {
      found.add('beef');
    }
  }

  if (found.has('bojot') && found.has('mozza')) return 'bojotMozza';
  if (found.has('bojot') && found.has('ayam')) return 'bojotAyam';
  if (found.has('bojot') && found.has('beef')) return 'bojotBeef';
  if (found.has('mozza') && found.has('ayam')) return 'mozzaAyam';
  if (found.has('mozza') && found.has('beef')) return 'mozzaBeef';
  if (found.has('ayam') && found.has('beef')) return 'ayamBeef';
  return undefined;
}

function isServerIgnoredNonMenuItem(name: string): boolean {
  const cleaned = name
    .replace(/\b\d+(?:[.,]\d+)?\s*%/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return true;

  if (
    /\b(?:jl\.?|jalan|report\s*no|first\s*login|shift\s*report|pratinjau\s*settlement|cimol\s+bojot\s+aa)\b/i.test(
      cleaned,
    ) ||
    /\bno\.?\s*\d+\b/i.test(cleaned) ||
    /\b(?:start|end)\s*[:=-]/i.test(cleaned)
  ) {
    return true;
  }

  if (
    /\b(?:jenis\s*pemesanan|order\s*type|take\s*-?\s*away|takeaway|dine\s*-?\s*in|dinein|go\s*-?\s*food|grab\s*-?\s*food|shopee\s*-?\s*food|tiktok(?:\s*(?:shop|food|go))?|delivery|self\s*pick\s*up|pick\s*-?\s*up)\b/i.test(
      cleaned,
    )
  ) {
    return true;
  }

  if (
    /\b(?:void(?:\s*(?:bill|item|order))?|cancel(?:led|ed)?|batal|dibatalkan|refund(?:ed)?|retur)\b/i.test(
      cleaned,
    )
  ) {
    return true;
  }

  if (
    /\b(?:modifier|topp?ing|untuk\s+porsi|bumbu|level\s*pedas|lvl\s*pedas|chili\s*oil|pilus|sendok|sumpit|plastik|kemasan|paper\s*bag|paper\s*bowl)\b/i.test(
      cleaned,
    )
  ) {
    return true;
  }

  if (
    /\b(?:ppn|pb1|tax|pajak|service\s*(?:charge)?|biaya\s*layanan|diskon|discount|disc\.?|voucher|promo|rounding|pembulatan|grand\s*total|sub\s*total|subtotal|item\s*sales|gross\s*sales|net\s*sales|om[sz]et|cash|tunai|qris|qr\s*bca|transfer|debit|kredit|edc|kembalian|summary|method\s*of\s*payment|payment)\b/i.test(
      cleaned,
    )
  ) {
    return true;
  }

  const c = cleaned.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const hasCompactAnchor =
    c.includes('CIMOL') ||
    c.includes('KUAH') ||
    c.includes('MIX') ||
    c.includes('CAMPUR') ||
    c.includes('FROZEN') ||
    c.includes('BEKU') ||
    c.includes('NGEJU') ||
    c.includes('BUNDL') ||
    c.includes('MINERAL') ||
    c.includes('AQUA') ||
    c.includes('BOJOT') ||
    c.includes('MOZZ') ||
    c.includes('ZARELLA') ||
    c.includes('AYAM') ||
    c.includes('BEEF');

  const hasProductAnchor =
    hasCompactAnchor ||
    /\b(?:cimol|kuah|mix|campur|frozen|beku|ngeju|bundl?ing|mineral|aqua|bojot|moz+a(?:rel+a)?|zarel+a|ayam|beef|sapi)\b/i.test(
      cleaned,
    );
  if (
    !hasProductAnchor &&
    /\b(?:asin|pedas|gurih|manis|sedang|balado|keju|cheese|jagung|barbeque|bbq|ori|original|extra|ekstra|tambahan|level|lvl)\b/i.test(
      cleaned,
    )
  ) {
    return true;
  }

  if (
    /\bkeju\b/i.test(cleaned) &&
    !c.includes('FROZEN') &&
    !c.includes('BEKU') &&
    !c.includes('NGEJU') &&
    !c.includes('KUAH') &&
    !c.includes('CIMOL') &&
    !c.includes('MOZZ') &&
    !c.includes('ZARELLA') &&
    !/\b(?:kuah|frozen|beku|ngeju|cimol|moz+a(?:rel+a)?|zarel+a|mix|campur)\b/i.test(cleaned)
  ) {
    return true;
  }

  return false;
}

function isServerStandaloneParentHeader(name: string): boolean {
  const core = name
    .replace(/\b\d+(?:[.,]\d+)?\s*%/g, ' ')
    .replace(/\b(?:rp|idr)\.?\s*[\d.,]+/gi, ' ')
    .replace(/\b\d+(?:[.,]\d+)*\b/g, ' ')
    .replace(/[^a-zA-Z]/g, '')
    .toUpperCase()
    .replace(/^(?:CATEGORY|KATEGORI|SUBTOTAL|TOTAL|MENU|GRUP|GROUP)+/, '')
    .replace(/(?:SUBTOTAL|TOTAL|ALL|SEMUA)+$/, '');
  if (!core) return true;
  return /^(?:CIMOL)?(?:BOJOT|BOJO|OJOT|BJT|MOZZ?A?(?:REL+A)?|ZARELLA|ARELLA|RELLA|AYAM|AYM|CHICKEN|BEEF|SAPI|DAGING|KUAH|MIX|CAMPUR|BUNDL?ING|ADDON|MINUMAN|CEMILAN|SNACK|LAINNYA|TAMBAHAN)?(?:AA)?$/.test(
    core,
  );
}

function resolveServerKuahVariant(name: string): keyof KuahVariantsCount | null {
  const c = name.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (c.includes('AYAM') || c.includes('AYM') || c.includes('CHICKEN')) return 'ayam';
  if (c.includes('BEEF') || c.includes('SAPI') || c.includes('DAGING')) return 'beef';
  if (c.includes('BOJOT') || c.includes('BOJO') || c.includes('OJOT') || c.includes('BJT')) {
    return 'bojot';
  }
  if (
    c.includes('MOZZA') ||
    c.includes('MOZA') ||
    c.includes('MOZZ') ||
    c.includes('MUZZA') ||
    c.includes('MUZA') ||
    c.includes('MUZZ') ||
    c.includes('ZARELLA') ||
    c.includes('ARELLA') ||
    c.includes('RELLA') ||
    c.includes('KEJU')
  ) {
    return 'mozza';
  }
  return null;
}

function verifyServerItemCategory(
  name: string,
  rawCategory?: string,
): ReceiptSubItem['category'] | undefined {
  if (isServerIgnoredNonMenuItem(name) || isServerStandaloneParentHeader(name)) {
    return undefined;
  }
  const c = name.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const geminiCat = sanitizeCategory(rawCategory);

  if (c.includes('MINERAL') || c.includes('AQUA') || c.includes('AIRBOTOL')) return 'airMineral';
  if (
    c.includes('NGEJU') ||
    (geminiCat === 'bundling' && (c.includes('BEEF') || c.includes('MOZZ') || c.includes('KEJU')))
  ) {
    return 'bundling';
  }
  if (c.includes('FROZEN') || c.includes('BEKU')) return 'frozen';
  if (c.includes('KUAH') && (geminiCat === 'kuah' || c.includes('KUAH'))) {
    return resolveServerKuahVariant(name) ? 'kuah' : undefined;
  }
  if (c.includes('MIX') || c.includes('CAMPUR') || classifyMixVariant(name)) {
    return classifyMixVariant(name) ? 'mix' : undefined;
  }
  if (c.includes('BOJOT') || c.includes('BOJO') || c.includes('OJOT') || c.includes('BJT')) {
    return 'bojot';
  }
  if (
    c.includes('MOZZA') ||
    c.includes('ZARELLA') ||
    c.includes('MOZA') ||
    c.includes('MOZZ') ||
    c.includes('MUZZA') ||
    c.includes('MUZA') ||
    c.includes('MUZZ') ||
    c.includes('ARELLA') ||
    c.includes('RELLA')
  ) {
    return 'mozza';
  }
  if (c.includes('AYAM') || c.includes('AYM') || c.includes('CHICKEN')) return 'ayam';
  if (c.includes('BEEF') || c.includes('SAPI') || c.includes('DAGING')) return 'beef';

  if (
    (geminiCat === 'bojot' ||
      geminiCat === 'mozza' ||
      geminiCat === 'ayam' ||
      geminiCat === 'beef') &&
    (c.includes('BESAR') ||
      c.includes('KECIL') ||
      c.includes('BIG') ||
      c.includes('SMALL') ||
      c.includes('LARGE') ||
      c.includes('JUMBO'))
  ) {
    return geminiCat;
  }

  return undefined;
}

function deriveServerItemSize(
  name: string,
  rawSize: string | undefined,
  category: ReceiptSubItem['category'],
): ReceiptSubItem['size'] {
  if (category === 'kuah' || category === 'mix' || category === 'frozen' || category === 'airMineral') {
    return 'normal';
  }
  if (category === 'bundling') {
    return 'kecil';
  }
  const c = name.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (c.includes('BESAR') || c.includes('BIG') || c.includes('LARGE') || c.includes('JUMBO')) {
    return 'besar';
  }
  if (c.includes('KECIL') || c.includes('SMALL') || c.includes('REG')) {
    return 'kecil';
  }
  const s = sanitizeSize(rawSize);
  return s === 'besar' ? 'besar' : 'kecil';
}

function sanitizeReasonableQty(value: unknown): number {
  const n = sanitizeCount(value);
  return n > 0 && n <= 500 ? n : 0;
}

function buildSalesDetection(parsed: RawParsedPayload, fallbackText?: string): SalesDetection {
  const hasSubItemsArray = Array.isArray(parsed.subItems) && parsed.subItems.length > 0;
  const seenSubKeys = new Set<string>();
  const subItems: ReceiptSubItem[] = [];

  if (Array.isArray(parsed.subItems)) {
    for (const item of parsed.subItems) {
      const name = typeof item?.name === 'string' ? item.name.trim() : '';
      const qty = sanitizeReasonableQty(item?.qty);
      const category = name ? verifyServerItemCategory(name, item?.category) : undefined;
      if (!name || qty <= 0 || !category) continue;

      const size = deriveServerItemSize(name, item?.size, category);
      const rawLineTotal = sanitizeCount(item?.lineTotal);
      let price = sanitizeCount(item?.price);
      let lineTotal = rawLineTotal;
      if (price > 0 && lineTotal === 0) {
        lineTotal = price * qty;
      } else if (lineTotal > 0 && price === 0) {
        price = Math.round(lineTotal / qty);
      }

      const compactName = name.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const dedupeKey = `${category}|${size}|${compactName}|${price}|${qty}|${lineTotal}`;
      if (seenSubKeys.has(dedupeKey)) {
        continue;
      }
      seenSubKeys.add(dedupeKey);
      subItems.push({name, qty, category, size, price, lineTotal});
    }
  }

  const receiptTotalItemSold = sanitizeCount(parsed.totalItemSoldReceipt);

  const kuahVariants: KuahVariantsCount = hasSubItemsArray
    ? {bojot: 0, mozza: 0, ayam: 0, beef: 0}
    : {
        bojot: sanitizeReasonableQty(parsed.kuahBojot),
        mozza: sanitizeReasonableQty(parsed.kuahMozza),
        ayam: sanitizeReasonableQty(parsed.kuahAyam),
        beef: sanitizeReasonableQty(parsed.kuahBeef),
      };

  const rawBundlingFallback = !hasSubItemsArray
    ? sanitizeReasonableQty(parsed.bundlingNgejuBeef)
    : 0;

  const breakdown = hasSubItemsArray
    ? {
        bojot: {besar: 0, kecil: 0},
        mozza: {besar: 0, kecil: 0},
        ayam: {besar: 0, kecil: 0},
        beef: {besar: 0, kecil: 0},
        kuah: 0,
        frozen: 0,
        airMineral: 0,
        bundlingNgejuBeef: 0,
      }
    : {
        bojot: {
          besar: sanitizeReasonableQty(parsed.bojotBesar),
          kecil: sanitizeReasonableQty(parsed.bojotKecil),
        },
        mozza: {
          besar: sanitizeReasonableQty(parsed.mozzaBesar),
          kecil: sanitizeReasonableQty(parsed.mozzaKecil) + rawBundlingFallback,
        },
        ayam: {
          besar: sanitizeReasonableQty(parsed.ayamBesar),
          kecil: sanitizeReasonableQty(parsed.ayamKecil),
        },
        beef: {
          besar: sanitizeReasonableQty(parsed.beefBesar),
          kecil: sanitizeReasonableQty(parsed.beefKecil) + rawBundlingFallback,
        },
        kuah: 0,
        frozen: sanitizeReasonableQty(parsed.cimolFrozen),
        airMineral: sanitizeReasonableQty(parsed.airMineral),
        bundlingNgejuBeef: rawBundlingFallback,
      };

  const mixItemsMap = new Map<string, MixItemEntry>();
  const mixFromSubItems: Record<MixVariantKey, number> = {
    bojotMozza: 0,
    bojotAyam: 0,
    bojotBeef: 0,
    mozzaAyam: 0,
    mozzaBeef: 0,
    ayamBeef: 0,
  };

  for (const item of subItems) {
    if (hasSubItemsArray) {
      if (
        item.category === 'bojot' ||
        item.category === 'mozza' ||
        item.category === 'ayam' ||
        item.category === 'beef'
      ) {
        if (item.size === 'besar') {
          breakdown[item.category].besar += item.qty;
        } else {
          breakdown[item.category].kecil += item.qty;
        }
      } else if (item.category === 'bundling') {
        breakdown.beef.kecil += item.qty;
        breakdown.mozza.kecil += item.qty;
        breakdown.bundlingNgejuBeef += item.qty;
      } else if (item.category === 'kuah') {
        const kv = resolveServerKuahVariant(item.name);
        if (kv) {
          kuahVariants[kv] += item.qty;
        }
      } else if (item.category === 'frozen') {
        breakdown.frozen += item.qty;
      } else if (item.category === 'airMineral') {
        breakdown.airMineral += item.qty;
      }
    }

    const isMix = item.category === 'mix';
    if (!isMix || item.qty <= 0) continue;
    const variant = classifyMixVariant(item.name);
    if (variant) {
      mixFromSubItems[variant] += item.qty;
    }
    const key = `${item.name.toLowerCase()}__${variant ?? 'other'}`;
    const existing = mixItemsMap.get(key);
    if (existing) {
      existing.qty += item.qty;
    } else {
      mixItemsMap.set(key, {name: item.name, qty: item.qty, variant});
    }
  }

  const kuahTotal =
    kuahVariants.bojot + kuahVariants.mozza + kuahVariants.ayam + kuahVariants.beef;
  breakdown.kuah = kuahTotal;
  const frozenTotal = breakdown.frozen;
  const airMineralTotal = breakdown.airMineral;

  const parsedMixSum = hasSubItemsArray
    ? 0
    : sanitizeReasonableQty(parsed.mixBojotMozza) +
      sanitizeReasonableQty(parsed.mixBojotAyam) +
      sanitizeReasonableQty(parsed.mixBojotBeef) +
      sanitizeReasonableQty(parsed.mixMozzaAyam) +
      sanitizeReasonableQty(parsed.mixMozzaBeef) +
      sanitizeReasonableQty(parsed.mixAyamBeef);

  const mixSales: MixSalesCount =
    parsedMixSum > 0
      ? {
          bojotMozza: sanitizeReasonableQty(parsed.mixBojotMozza),
          bojotAyam: sanitizeReasonableQty(parsed.mixBojotAyam),
          bojotBeef: sanitizeReasonableQty(parsed.mixBojotBeef),
          mozzaAyam: sanitizeReasonableQty(parsed.mixMozzaAyam),
          mozzaBeef: sanitizeReasonableQty(parsed.mixMozzaBeef),
          ayamBeef: sanitizeReasonableQty(parsed.mixAyamBeef),
          items: Array.from(mixItemsMap.values()),
        }
      : {
          ...mixFromSubItems,
          items: Array.from(mixItemsMap.values()),
        };

  const mixContribBojot = mixSales.bojotMozza + mixSales.bojotAyam + mixSales.bojotBeef;
  const mixContribMozza = mixSales.bojotMozza + mixSales.mozzaAyam + mixSales.mozzaBeef;
  const mixContribAyam = mixSales.bojotAyam + mixSales.mozzaAyam + mixSales.ayamBeef;
  const mixContribBeef = mixSales.bojotBeef + mixSales.mozzaBeef + mixSales.ayamBeef;

  const grossSales = sanitizeCount(parsed.grossSales);
  let discountBill = sanitizeCount(parsed.tiktokGoDiscount);
  const qrBca = sanitizeCount(parsed.qrBca);
  const tiktokGoNet = sanitizeCount(parsed.tiktokGo);
  const gofood = sanitizeCount(parsed.gofood);
  const cashOut = sanitizeCount(parsed.cashOut);
  const cashIn = sanitizeCount(parsed.cashIn);
  const printedCash = sanitizeCount(parsed.totalCash);
  const printedOmset = sanitizeCount(parsed.totalOmset);

  if (grossSales > 0 && printedOmset > 0 && discountBill === 0 && grossSales > printedOmset) {
    discountBill = grossSales - printedOmset;
  }

  let netOmset = printedOmset;
  if (grossSales > 0) {
    const formulaOmset = Math.max(0, grossSales - discountBill);
    netOmset =
      printedOmset > 0 &&
      formulaOmset !== printedOmset &&
      printedCash > 0 &&
      printedOmset - qrBca - tiktokGoNet - gofood - cashOut + cashIn === printedCash
        ? printedOmset
        : formulaOmset;
  }

  const totalNonTunai = qrBca + tiktokGoNet + gofood;
  const expectedTotalCash = netOmset - totalNonTunai - cashOut + cashIn;
  const cashValidationDiff =
    printedCash !== 0 ? printedCash - expectedTotalCash : null;

  let finalNotes =
    typeof parsed.notes === 'string' && parsed.notes.trim()
      ? parsed.notes.trim()
      : 'Pembacaan selesai (Besar = 2, Kecil = 1, Kuah/Frozen/Air Mineral = 1, Mix = 1+1, Bundling Ngeju Beef = 1 Beef + 1 Mozza + 2 Bag).';

  if (
    cashValidationDiff !== null &&
    cashValidationDiff !== 0 &&
    !/selisih\s*cash/i.test(finalNotes)
  ) {
    const diffSign = cashValidationDiff > 0 ? `+${cashValidationDiff}` : `${cashValidationDiff}`;
    finalNotes = `${finalNotes} | Self-Check Cash: Cash struk (${printedCash}) selisih ${diffSign} dari Total Cash (${expectedTotalCash}).`;
  }

  return {
    rawText:
      typeof fallbackText === 'string'
        ? fallbackText.trim()
        : typeof parsed.rawText === 'string'
          ? parsed.rawText.trim()
          : '',
    receiptDate:
      typeof (parsed as {receiptDate?: unknown}).receiptDate === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test((parsed as {receiptDate: string}).receiptDate.trim())
        ? (parsed as {receiptDate: string}).receiptDate.trim()
        : null,
    subItems,
    totalItemSoldReceipt: receiptTotalItemSold > 0 ? receiptTotalItemSold : null,
    detectedBreakdown: breakdown,
    kuahVariants,
    mixSales,
    detected: {
      bojot:
        breakdown.bojot.besar * 2 +
        breakdown.bojot.kecil +
        mixContribBojot +
        kuahVariants.bojot,
      mozza:
        breakdown.mozza.besar * 2 +
        breakdown.mozza.kecil +
        mixContribMozza +
        kuahVariants.mozza,
      ayam:
        breakdown.ayam.besar * 2 +
        breakdown.ayam.kecil +
        mixContribAyam +
        kuahVariants.ayam,
      beef:
        breakdown.beef.besar * 2 +
        breakdown.beef.kecil +
        mixContribBeef +
        kuahVariants.beef,
      kuah: kuahTotal,
      frozen: frozenTotal,
      airMineral: airMineralTotal,
    },
    detectedPayments: {
      grossSales,
      qrBca,
      tiktokGo: tiktokGoNet,
      gofood,
      tiktokGoDiscount: discountBill,
      cashOut,
      cashIn,
      totalCash: printedCash,
      totalOmset: netOmset,
      totalNonTunai,
      expectedTotalCash,
      cashValidationDiff,
    },
    notes: finalNotes,
  };
}

const PRIMARY_MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_MODELS = ['gemini-helium', 'gemini-4-hydrogen'] as const;

function extractErrorDetails(error: unknown): {statusCode: number; rawMessage: string} {
  const rawMessage = error instanceof Error ? error.message : String(error ?? '');
  const obj = error as {status?: unknown; code?: unknown} | null;
  let statusCode =
    typeof obj?.status === 'number'
      ? obj.status
      : typeof obj?.code === 'number'
        ? obj.code
        : 500;

  if (
    statusCode === 500 &&
    (rawMessage.includes('"code":429') ||
      rawMessage.includes('RESOURCE_EXHAUSTED') ||
      rawMessage.includes('Quota exceeded'))
  ) {
    statusCode = 429;
  } else if (
    statusCode === 500 &&
    (rawMessage.includes('"code":403') || rawMessage.includes('PERMISSION_DENIED'))
  ) {
    statusCode = 403;
  } else if (
    statusCode === 500 &&
    (rawMessage.includes('"code":400') || rawMessage.includes('API_KEY_INVALID'))
  ) {
    statusCode = 400;
  } else if (
    statusCode === 500 &&
    (rawMessage.includes('"code":404') || rawMessage.includes('NOT_FOUND'))
  ) {
    statusCode = 404;
  }

  return {statusCode, rawMessage};
}

function formatGeminiUserError(error: unknown, fallbackMessage: string): {
  statusCode: number;
  message: string;
} {
  const {statusCode, rawMessage} = extractErrorDetails(error);

  if (statusCode === 429 || rawMessage.includes('RESOURCE_EXHAUSTED')) {
    return {
      statusCode: 429,
      message:
        'Kuota Gemini API habis atau mencapai batas limit. Tunggu beberapa saat untuk reset kuota atau periksa kuota GEMINI_API_KEY di server/proxy Gemini.',
    };
  }
  if (
    statusCode === 403 ||
    rawMessage.includes('PERMISSION_DENIED') ||
    rawMessage.includes('API_KEY_INVALID')
  ) {
    return {
      statusCode: statusCode === 400 ? 400 : 403,
      message:
        'API key Gemini tidak valid atau belum memiliki izin. Periksa GEMINI_API_KEY di environment server/proxy Gemini.',
    };
  }
  if (statusCode === 404 || rawMessage.includes('NOT_FOUND')) {
    return {
      statusCode: 404,
      message: 'Model Gemini tidak ditemukan atau sedang tidak tersedia.',
    };
  }
  if (statusCode === 503 || statusCode === 504 || rawMessage.includes('UNAVAILABLE')) {
    return {
      statusCode: statusCode === 504 ? 504 : 503,
      message:
        'Server Gemini sedang sibuk sementara (503). Silakan tunggu beberapa detik lalu coba lagi.',
    };
  }
  if (rawMessage.includes('GEMINI_API_KEY')) {
    return {
      statusCode: 503,
      message: rawMessage,
    };
  }
  return {
    statusCode: statusCode >= 400 && statusCode < 600 ? statusCode : 500,
    message: fallbackMessage,
  };
}

function shouldRetryWithNextKey(statusCode: number, rawMessage: string): boolean {
  return (
    statusCode === 429 ||
    statusCode === 400 ||
    statusCode === 401 ||
    statusCode === 403 ||
    statusCode >= 500 ||
    rawMessage.includes('RESOURCE_EXHAUSTED') ||
    rawMessage.includes('Quota exceeded') ||
    rawMessage.includes('API_KEY_INVALID') ||
    rawMessage.includes('PERMISSION_DENIED')
  );
}

async function runWithGeminiKeyFallback<T>(
  apiKeys: ApiKeysPayload | undefined,
  executor: (ai: GoogleGenAI) => Promise<T>,
): Promise<T> {
  const keys = resolveCandidateApiKeys(apiKeys);
  if (keys.length === 0) {
    throw new Error('GEMINI_API_KEY belum dikonfigurasi di server atau proxy Gemini.');
  }

  let lastError: unknown;
  for (let idx = 0; idx < keys.length; idx++) {
    const ai = createGenAIClient(keys[idx]);
    try {
      return await executor(ai);
    } catch (err) {
      lastError = err;
      const {statusCode, rawMessage} = extractErrorDetails(err);
      if (idx + 1 < keys.length && shouldRetryWithNextKey(statusCode, rawMessage)) {
        console.warn(
          `Switching to backup Gemini API key (reason status=${statusCode}): ${rawMessage.slice(0, 200)}`,
        );
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

async function generateStructuredWithModelFallback(
  ai: GoogleGenAI,
  params: {
    contents: unknown;
    systemInstruction: string;
    responseSchema: Record<string, unknown>;
    preferredModels?: readonly string[];
  },
) {
  const modelsToTry = params.preferredModels?.length
    ? [...params.preferredModels]
    : [PRIMARY_MODEL, ...FALLBACK_MODELS];
  let lastError: unknown;

  for (let i = 0; i < modelsToTry.length; i++) {
    const model = modelsToTry[i];
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await ai.models.generateContent({
          model,
          contents: params.contents as Parameters<typeof ai.models.generateContent>[0]['contents'],
          config: {
            systemInstruction: params.systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: params.responseSchema,
            ...(model === 'gemini-4-hydrogen'
              ? {thinkingConfig: {thinkingLevel: ThinkingLevel.LOW}}
              : {}),
          },
        });
      } catch (err) {
        lastError = err;
        const {statusCode, rawMessage} = extractErrorDetails(err);
        console.warn(
          `Gemini attempt failed (model=${model}, attempt=${attempt + 1}, status=${statusCode}): ${rawMessage.slice(0, 300)}`,
        );
        if (statusCode === 429 || statusCode === 404) {
          break;
        }
        if (statusCode >= 500 || statusCode === 503) {
          if (attempt === 0) {
            await new Promise((resolve) => setTimeout(resolve, 900));
            continue;
          }
          break;
        }
        throw err;
      }
    }
  }

  throw lastError;
}

function buildSalesPromptText(photoCount: number): string {
  return [
    'Kamu adalah sistem OCR dan rekapitulasi penjualan otomatis untuk struk "Shift Report Settlement" Dretail, laporan "Z-Report" POS klikit (foto maupun file PDF), DAN screenshot tabel "Kalkulator Stock Opname" / "Input Barang SO".',
    'ORIENTASI FOTO OTOMATIS: Foto ini mungkin berorientasi tegak (0°), miring ke kiri (-90°), miring ke kanan (+90°), atau terbalik (180°). Deteksi orientasi teksnya terlebih dahulu secara otomatis, lalu baca seluruh isinya secara berurutan dari atas hingga bawah dengan akurat.',
    'ATURAN MULTI-KOLOM PENTING: Jika dalam 1 foto terdapat beberapa struk atau beberapa kolom sejajar ke samping (kiri, tengah, kanan), WAJIB baca seluruh isi KOLOM KIRI dari atas ke bawah sampai selesai terlebih dahulu, baru lanjut KOLOM TENGAH, lalu KOLOM KANAN.',
    photoCount > 1
      ? `Anda menerima ${photoCount} file/foto yang mungkin kombinasi Struk Dretail, Z-Report klikit, dan/atau Screenshot Stock Opname, atau foto struk yang saling tumpang tindih (overlap). WAJIB pisahkan tiap foto di rawText dengan [Foto 1], [Foto 2], dst! Untuk foto struk overlap, DEDUPLIKASI item di subItems.`
      : '',
    '',
    'DETEKSI JENIS DOKUMEN / FOTO:',
    'A. JIKA FOTO BERUPA TABEL "KALKULATOR STOCK OPNAME" / "Input Barang SO" (memiliki kolom STOCK SISA KEMARIN, STOCK DC HARI INI, PENJUALAN, STOCK SEHARUSNYA, STOCK FISIK, atau daftar barang SO seperti Cimol Bojot, Cimol Keju (Mozza), Cimol Ayam, Cimol Beef, Cimol Frozen, Air Mineral 600 mL, Paper Bag, Paper Bowl (Kuah)):',
    '   - JANGAN ABAIKAN Paper Bag dan Paper Bowl (Kuah) pada tabel Stock Opname!',
    '   - Pada rawText untuk foto Stock Opname tersebut, tulis "[STOCK OPNAME]" di baris awal, tulis "Tanggal SO: <tanggal>" jika terlihat, lalu tulis SETIAP baris barang secara berurutan satu baris per item dalam format exact:',
    '     SO_ROW: <Nama Barang> | <Stock Sisa Kemarin> | <Stock DC Hari Ini> | <Penjualan> | <Stock Fisik>',
    '     (Jika suatu kolom kosong/strip "-", tulis 0 atau - pada posisi kolomnya agar kolom tidak bergeser. Baca angka kolom PENJUALAN & STOCK FISIK dengan cermat, jangan tertukar dengan kolom Selisih Qty atau Stock Seharusnya!).',
    '   - Untuk foto Stock Opname, biarkan subItems hanya diisi jika ada Struk Dretail/klikit lain di foto berbeda.',
    '',
    'B. JIKA FILE/FOTO BERUPA LAPORAN "Z-Report" POS KLIKIT (terdapat kata "Z-Report", "Powered by klikit", "Rekap Penjualan", "Rekap Item", "Rekap Modifier", "Rekap Metode Pembayaran", atau "Ringkasan Shift"):',
    '   1. Transkripsikan seluruh isi Z-Report secara utuh dan rapi ke rawText (gabungkan nama item tabel Rekap Item yang terpotong beberapa baris menjadi satu baris per item, misal "Cimol Bojot Mix Mozzarella | 2 | Rp32.000", dan tulis utuh bagian Rekap Penjualan, Rekap Metode Pembayaran, Rekap Modifier, serta Ringkasan Shift).',
    '   2. EKSTRAKSI ITEM PENJUALAN (subItems):',
    '      - Baca baris di dalam "Rekap Item" hingga sebelum "Total Penjualan".',
    '      - Map item reguler ("Cimol Bojot/Mozzarella/Ayam/Beef Porsi Besar/Kecil"), Mix ("Cimol Bojot Mix Mozzarella", "Cimol Bojot Mix Ayam", "Cimol Bojot Mix Beef", "Cimol Mozzarella Mix Ayam", "Cimol Mozzarella Mix Beef", "Cimol Ayam Mix Beef"), Kuah ("Cimol [Varian] Kuah Keju"), Frozen, Air Mineral.',
    '      - KHUSUS PAKET BUNDLING di klikit (misal "Paket Kenyang Hemat" pada Rekap Item): paket bundling tidak menyebut varian cimolnya di Rekap Item, jadi JANGAN masukkan baris nama paket bundling tanpa varian itu ke subItems, melainkan BACA bagian "Rekap Modifier" HANYA untuk sub-item pilihan cimolnya (seperti "Cimol Bojot Porsi Besar 1", "Cimol Mozzarella Porsi Besar 1", "(Pilihan) Cimol ...") lalu masukkan sub-item pilihan cimol dari bundling tersebut ke subItems!',
    '      - TETAP ABAIKAN di Rekap Modifier: semua bumbu ("Asin Pedas", "Ayam Bawang", "Balado", "Barbeque", "Jagung Bakar"), topping/kondimen ("Bawang Goreng", "Daun Jeruk", "Diseduh"), dan level pedas ("Level 1", "Level 2", "Level 3", "Sangat Pedas", "Tidak Pedas").',
    '   3. EKSTRAKSI KEUANGAN KLIKIT:',
    '      - grossSales: "Total Penjualan" pada Rekap Penjualan (contoh Rp746.000 -> 746000).',
    '      - tiktokGoDiscount: jumlah dari "Merchant Discount" + "Platform Discount" pada Rekap Penjualan (contoh Rp168.550 + Rp66.049 = 234599).',
    '      - totalOmset: Total Penjualan dikurangi (Merchant Discount + Platform Discount) (contoh 746000 - 234599 = 511401).',
    '      - qrBca: nominal "Add Order - QR PAYMENT" / "klikit Add Order - QRIS" pada Rekap Metode Pembayaran (contoh Rp234.000 -> 234000).',
    '      - gofood: nominal "gofood - N/A" / "GoFood" pada Rekap Metode Pembayaran (contoh Rp120.401 -> 120401). WAJIB dipisah ke field gofood, JANGAN masukkan ke tiktokGo!',
    '      - tiktokGo: nominal pembayaran TikTok jika ada pada Rekap Metode Pembayaran (isi 0 jika tidak ada).',
    '      - cashOut: nominal "Cash Out" pada bagian "Transaksi Kasir" di Ringkasan Shift (contoh Rp100.000 -> 100000).',
    '      - totalCash: nominal pembayaran "Cash" / "Tunai" pada Rekap Metode Pembayaran atau Ringkasan Shift.',
    '',
    'C. JIKA FOTO BERUPA STRUK PENJUALAN DRETAIL ("Shift Report Settlement"):',
    'ATURAN 1: ANTI DOUBLE-INPUT, BATAS HEADER/FOOTER & FILTER KETAT NON-MENU',
    '1. ATURAN WAJIB HEADER & POSISI ITEM: Pada rawText Struk Dretail, WAJIB transkripsikan header paling atas terlebih dahulu: nama toko ("CIMOL BOJOT AA <NAMA DAERAH>"), alamat jalan, "ReportNo : ...", "OP : ...", "First Login : ...", "Start : DD-MM-YY HH:mm:ss", "End : DD-MM-YY HH:mm:ss". Namun saat mengekstrak item ke subItems, MULAI ekstrak HANYA SETELAH baris "Category:" pertama (misal Category:Cimol Ayam, Category:Cimol Bojot, Category:Cimol Kuah, Category:Cimol Mix, Category:Cimol Mozza, Category:Cimol Beef, Category:Add On, Category:Bundling, Category:Frozen), dan LANGSUNG BERHENTI saat bertemu "---MODIFIER---", "---SUMMARY SALES---", atau "---METHOD OF PAYMENT---".',
    '2. Format item Dretail sering berbentuk: Nama Item | Harga Satuan | Qty | Subtotal (atau terpotong 2 baris di kertas sempit, misal baris 1 "MIX BOJO 17.000 1 17.000" lalu baris 2 "T BEEF" -> gabungkan TANPA spasi menjadi "MIX BOJOT BEEF"; "CIMOL MO 22.000 5 110.000" + "ZZA PORSI BESAR" -> "CIMOL MOZZA PORSI BESAR"; "CIMOL BE 22.000 1 22.000" + "EF PORSI BESAR" -> "CIMOL BEEF PORSI BESAR"; "CIMOL BO 12.000 4 48.000" + "JOT PORSI KECIL" -> "CIMOL BOJOT PORSI KECIL"). Ekstrak SEMUA sub-item yang terjual ke subItems:',
    '   - Category:Add On -> Air Mineral 600 ML (category="airMineral").',
    '   - Category:Bundling -> misal "Ngeju Beef SMALL" (category="bundling", size="kecil"; 1 porsi = 1 Beef Kecil + 1 Mozza Kecil + 2 Paper Bag).',
    '   - Category:Cimol Ayam / Beef / Bojot / Mozza -> PORSI BESAR & PORSI KECIL.',
    '   - Category:Cimol Kuah -> HANYA item di dalam blok Category:Cimol Kuah (misal "Cimol Ayam Kuah Keju" -> kuahAyam, "Cimol Beef Kuah Keju" -> kuahBeef, "CIMOL MOZARELLA KUAH KEJU" -> kuahMozza, "Cimol Bojot Kuah Keju" -> kuahBojot; TIDAK ada Besar/Kecil). JANGAN PERNAH fallback item Kuah ke bojot!',
    '   - Category:Cimol Mix -> MIX BOJOT MOZZA, MIX BOJOT AYAM, MIX BOJOT BEEF, MIX MOZZA AYAM (termasuk huruf terpotong kiri seperti "A AYAM"), MIX MOZZA BEEF, MIX AYAM BEEF (category="mix", size="normal").',
    '   - Category:Frozen / Frozen Mozza -> misal "CIMOL FROZEN", "FROZEN KEJU BALADO" (TETAP masukkan sebagai category="frozen" meskipun ada kata keju/balado!).',
    '3. Kata OCR yang terpecah spasi tetap harus disatukan maknanya: "CIMOL AY AM", "CIMOL BE EF", "CIMOL BO JOT", "CIMOL MO ZZA", "PORSI BE SAR", "PORSI KE CIL", "Air Mine ral", "MIX BOJO T MOZZ", "Ngeju Be ef SMALL", "FROZEN K EJU BALADO".',
    '4. ABAIKAN TOTAL pada subItems Struk Dretail (tetap tulis di rawText, JANGAN masukkan ke subItems):',
    '   - Header informasi outlet sebelum "Category:" pertama: nama toko ("Cimol Bojot AA"), alamat jalan (misal "Jl. Pramuka No.59"), "ReportNo", "First Login", "Start", "End". JANGAN PERNAH membaca angka pada alamat jalan (seperti 59) sebagai item atau Kuah!',
    '   - Baris "Category:...", baris judul kategori induk berdiri sendiri tanpa keterangan porsi/varian, blok duplikat "RINGKASAN" / "Pratinjau Settlement", dan baris "Total" di bawah setiap kategori (jangan menggandakan item Mix/Kuah/Reg dari blok RINGKASAN).',
    '   - Bagian "JENIS PEMESANAN" (Take Away, Dine In, GoFood, GrabFood, ShopeeFood, TikTok).',
    '   - Bagian "VOID" (Void Bill, Void Item, cancel, refund).',
    '   - Bagian "---MODIFIER---" ke bawah / "Toping Untuk Porsi Besar/Kecil" / rincian bumbu / level pedas ("Asin", "Pedas", "Balado", "Keju" berdiri sendiri).',
    '   - Pajak (PPN/Tax/Service), persentase "100%". JANGAN PERNAH default item tak dikenal ke "mozza" atau "bojot".',
    '5. VALIDASI QTY: Qty wajib berupa jumlah porsi asli (bukan % dan bukan harga). Baca "Total Qty Item Penjualan" / "Total Item Sold" ke totalItemSoldReceipt.',
    '',
    'ATURAN 2: EKSTRAKSI KEUANGAN & CASH IN / CASH OUT (Dari Struk Dretail)',
    'Baca dari bagian SUMMARY SALES, METHOD OF PAYMENT, dan "---Cash In Cash Out---":',
    '- grossSales (ITEM_SALES): angka "ITEM SALES" / "Subtotal" (contoh 827000).',
    '- tiktokGoDiscount (DISCOUNT_BILL): angka "DISCOUNT BILL" tanpa tanda kurung (contoh 7000).',
    '- totalOmset (TOTAL_OMSET): angka "OMSET" / "GROSS SALES" (contoh 820000).',
    '- qrBca (QR_BCA): angka "QR BCA" pada Method of Payment.',
    '- tiktokGo (TIKTOK_GO): angka "TIKTOK GO" pada Method of Payment (sudah Net, JANGAN kurangi diskon lagi).',
    '- gofood (GOFOOD): angka "GOFOOD" pada Method of Payment jika ada.',
    '- totalCash (CASH_STRUK): angka "CASH" / "Total Settlement Cash" ASLI.',
    '- cashOut & cashIn: dari bagian "---Cash In Cash Out---" (Cash Out / nominal minus pada Total Cash In Out -> cashOut positif; Cash In / nominal positif -> cashIn positif).',
  ]
    .filter(Boolean)
    .join('\n');
}

const SALES_SYSTEM_INSTRUCTION =
  'Anda adalah sistem OCR presisi tinggi untuk struk "Shift Report Settlement" Dretail, laporan "Z-Report" POS klikit (foto maupun file PDF), dan screenshot tabel "Kalkulator Stock Opname" (foto mungkin berorientasi 0°, -90°, +90°, atau 180° — deteksi orientasi teksnya otomatis). Untuk Z-Report klikit: gabungkan baris nama item Rekap Item yang terpecah sebelum Total Penjualan; untuk item bundling seperti Paket Kenyang Hemat ambil pilihan varian cimolnya dari Rekap Modifier sambil tetap mengabaikan bumbu/topping/level pedas; pisahkan GoFood (gofood - N/A) ke field gofood (jangan gabung ke tiktokGo); jumlahkan Merchant Discount + Platform Discount ke tiktokGoDiscount; ambil QR PAYMENT/QRIS ke qrBca dan Cash Out ke cashOut. Untuk Struk Dretail: baca lengkap rawText per baris, gabungkan nama item 2 baris yang terpotong di kertas sempit tanpa spasi, mulai ekstrak subItems HANYA setelah baris Category: pertama dan berhenti saat ---MODIFIER--- / ---SUMMARY SALES--- / ---METHOD OF PAYMENT---.';

const SALES_FAST_OCR_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    rawText: SALES_SCHEMA.properties.rawText,
  },
  required: ['rawText'],
};

const FAST_SALES_OCR_SYSTEM_INSTRUCTION =
  'Anda adalah sistem OCR cepat dan presisi tinggi untuk struk "Shift Report Settlement" Dretail, laporan "Z-Report" POS klikit (foto/PDF), dan tabel "Kalkulator Stock Opname". Deteksi orientasi teks otomatis (0°, -90°, +90°, 180°). Transkripsikan seluruh teks dan angka secara utuh, berurutan baris demi baris, tanpa menggabungkan dua kolom/item berbeda ke satu baris dan tanpa mengarang angka jika foto kosong atau tidak terbaca.';

function buildFastSalesOcrPrompt(photoCount: number): string {
  return [
    'Transkripsikan seluruh teks dari dokumen/foto ini secara lengkap ke field rawText (orientasi otomatis 0°, -90°, +90°, atau 180°). Gunakan baris baru (newline) asli, bukan literal "\\n".',
    'ATURAN WAJIB AKURASI:',
    '- JANGAN menghapus, memotong, meringkas, atau mengarang teks/angka apa pun.',
    '- JANGAN menggabungkan dua baris menu ke satu baris (mis. baris Reg pada Bojot, Mozza, Ayam, Beef maupun baris Mix tidak boleh tergeser atau bergabung dengan item lain). Tulis setiap item satu baris penuh: Nama Item | Harga | Qty | Subtotal, dan pastikan kata kunci varian Mix (seperti MIX AYAM BEEF, MIX MOZZA BEEF) serta seluruh item Category:Cimol Kuah (Cimol Ayam Kuah Keju, Cimol Beef Kuah Keju, CIMOL MOZARELLA KUAH KEJU) terbaca utuh tanpa memotong nama menjadi "CIMOL Be" atau menghilangkan kata "KUAH".',
    '- Pertahankan baris "ReportNo : ..." dan setiap baris "Category:..." pada baris tersendiri (jangan mengubah atau memotong nama kategori/item), serta pisahkan tegas bagian "---MODIFIER---", "VOID" / "VOID BILL" / "VOID ITEM", "JENIS PEMESANAN", "Total Qty Item Penjualan", "---SUMMARY SALES---", "---METHOD OF PAYMENT---", dan "---Cash In Cash Out---" pada baris tersendiri.',
    '- Jika multi-kolom dalam 1 foto, baca penuh kolom kiri dari atas ke bawah dulu, lalu kolom tengah, lalu kolom kanan. Untuk angka SUMMARY SALES / METHOD OF PAYMENT (ITEM SALES, DISCOUNT BILL, OMSET, CASH, QR BCA, TIKTOK GO, GOFOOD), tulis satu label + nominal per baris agar angka antar kolom tidak tertukar.',
    '- Struk Dretail: mulai dari nama outlet paling atas ("CIMOL BOJOT AA ..."), alamat, "---Shift Report Settlement---", ReportNo, OP, First Login, Start, End, seluruh Category & item + harga + qty + subtotal (gabungkan nama terpotong 2 baris menjadi 1 baris bersama harga qty subtotal), "---MODIFIER---", "Total Qty Item Penjualan", SUMMARY SALES, METHOD OF PAYMENT, hingga "---Cash In Cash Out---".',
    '- Z-Report klikit (foto/PDF): transkripsikan utuh seluruh bagian; gabungkan setiap baris tabel menjadi 1 baris penuh (contoh: "Cimol Ayam Mix Beef 1 Rp22.000", "Add Order - CASH Rp411.000", "Add Order - QR PAYMENT Rp177.000", "Bagi Hasil -Rp100.000").',
    '- Tabel Stock Opname: tulis "[STOCK OPNAME]", "Tanggal SO: YYYY-MM-DD" jika ada, lalu tiap baris "SO_ROW: Nama Barang | Stock Sisa Kemarin | Stock DC Hari Ini | Penjualan | Stock Fisik" masing-masing pada baris baru.',
    '- JIKA FOTO KOSONG, GELAP, BURAM PARAH, ATAU TIDAK MEMUAT TEKS STRUK/LAPORAN: isi rawText dengan string kosong "" saja (JANGAN menulis kalimat penjelasan seperti "Tidak ada teks" atau "Gambar kosong").',
    photoCount > 1 ? `Pisahkan tiap foto dengan [Foto 1], [Foto 2], dst.` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function isEmptyOrPlaceholderOcrText(text: string): boolean {
  const clean = text.trim();
  if (!clean) return true;
  if (
    /^(?:\[foto\s+\d+\]\s*)*(?:tidak\s+(?:ada|ditemukan|terbaca)\s+teks.*|gambar\s+(?:kosong|buram|gelap|tidak\s+terbaca).*|no\s+(?:readable\s+)?text.*|blank|empty|none|null|n\/a|-+)$/i.test(
      clean,
    )
  ) {
    return true;
  }
  const alphaNumCount = clean.replace(/[^A-Za-z0-9]/g, '').length;
  return alphaNumCount < 3;
}

async function startServer() {
  const app = express();

  app.use('/api', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization');
    res.setHeader('Access-Control-Max-Age', '86400');
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  app.use(express.json({limit: '25mb'}));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'hitung-cimol-gemini-ocr',
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/api/ocr-sales', async (req, res) => {
    try {
      if (!req.body || typeof req.body !== 'object') {
        res.status(400).json({error: 'Payload permintaan tidak valid.'});
        return;
      }

      const {imageBase64, mimeType, images, apiKeys} = req.body as {
        imageBase64?: string;
        mimeType?: string;
        images?: Array<{imageBase64?: string; mimeType?: string}>;
        apiKeys?: ApiKeysPayload;
      };

      const resolveAllowedMime = (rawMime?: string, rawDataUrl?: string): string => {
        if (typeof rawMime === 'string') {
          if (rawMime.startsWith('image/') || rawMime === 'application/pdf') {
            return rawMime;
          }
        }
        if (typeof rawDataUrl === 'string' && rawDataUrl.startsWith('data:application/pdf')) {
          return 'application/pdf';
        }
        return 'image/jpeg';
      };

      const stripDataPrefix = (rawDataUrl: string): string =>
        rawDataUrl.replace(/^data:(?:image\/[a-zA-Z0-9+.-]+|application\/pdf);base64,/, '');

      const normalizedImages: Array<{data: string; mimeType: string}> = [];
      if (Array.isArray(images) && images.length > 0) {
        for (const img of images) {
          if (typeof img?.imageBase64 === 'string' && img.imageBase64.trim()) {
            const stripped = stripDataPrefix(img.imageBase64).trim();
            if (stripped.length >= 16) {
              normalizedImages.push({
                data: stripped,
                mimeType: resolveAllowedMime(img.mimeType, img.imageBase64),
              });
            }
          }
        }
      } else if (imageBase64 && typeof imageBase64 === 'string') {
        const stripped = stripDataPrefix(imageBase64).trim();
        if (stripped.length >= 16) {
          normalizedImages.push({
            data: stripped,
            mimeType: resolveAllowedMime(mimeType, imageBase64),
          });
        }
      }

      if (normalizedImages.length === 0) {
        res.status(400).json({error: 'Gambar tidak ditemukan atau datanya kosong. Silakan unggah atau ambil foto terlebih dahulu.'});
        return;
      }

      const parts: Array<Record<string, unknown>> = [];
      normalizedImages.forEach((img, index) => {
        if (normalizedImages.length > 1) {
          parts.push({text: `Foto ${index + 1}:`});
        }
        parts.push({
          inlineData: {
            mimeType: img.mimeType,
            data: img.data,
          },
        });
      });
      parts.push({text: buildFastSalesOcrPrompt(normalizedImages.length)});

      const response = await runWithGeminiKeyFallback(apiKeys, (ai) =>
        generateStructuredWithModelFallback(ai, {
          contents: {parts},
          systemInstruction: FAST_SALES_OCR_SYSTEM_INSTRUCTION,
          responseSchema: SALES_FAST_OCR_SCHEMA,
        }),
      );

      const jsonText = (response.text ?? '').trim();
      if (!jsonText) {
        res.status(502).json({error: 'Model tidak mengembalikan hasil pembacaan. Coba foto yang lebih terang dan jelas.'});
        return;
      }

      let parsed: {rawText?: unknown};
      try {
        parsed = JSON.parse(jsonText) as {rawText?: unknown};
      } catch {
        res.status(502).json({error: 'Respons pembacaan OCR tidak valid. Silakan coba ulangi.'});
        return;
      }
      const rawText = typeof parsed.rawText === 'string' ? parsed.rawText.trim() : '';
      if (isEmptyOrPlaceholderOcrText(rawText)) {
        res.status(422).json({error: 'Teks penjualan tidak terbaca dari foto. Pastikan foto struk terang, tajam, dan tidak terpotong.'});
        return;
      }
      res.json({
        ok: true,
        model: PRIMARY_MODEL,
        data: rawText,
        rawText,
        text: rawText,
      });
    } catch (error) {
      const {statusCode, message} = formatGeminiUserError(
        error,
        'Gagal membaca foto penjualan. Periksa koneksi atau API key Gemini.',
      );
      console.warn(`OCR sales warning (${statusCode}): ${message}`);
      res.status(statusCode).json({
        ok: false,
        error: message,
        message,
        status: statusCode,
      });
    }
  });

  app.post('/api/parse-sales-text', async (req, res) => {
    try {
      const {text, apiKeys} = req.body as {text?: string; apiKeys?: ApiKeysPayload};
      if (!text || typeof text !== 'string' || !text.trim()) {
        res.status(400).json({error: 'Teks penjualan kosong.'});
        return;
      }

      const response = await runWithGeminiKeyFallback(apiKeys, (ai) =>
        generateStructuredWithModelFallback(ai, {
          contents: [
            buildSalesPromptText(1),
            '',
            text,
          ].join('\n'),
          systemInstruction: SALES_SYSTEM_INSTRUCTION,
          responseSchema: SALES_SCHEMA,
        }),
      );

      const jsonText = (response.text ?? '').trim();
      if (!jsonText) {
        res.status(502).json({error: 'Model tidak mengembalikan hasil pembacaan teks. Silakan coba lagi.'});
        return;
      }
      const parsed = JSON.parse(jsonText) as RawParsedPayload;
      res.json(buildSalesDetection(parsed, text));
    } catch (error) {
      const {statusCode, message} = formatGeminiUserError(
        error,
        'Gagal membaca angka dari teks.',
      );
      console.warn(`Parse sales text warning (${statusCode}): ${message}`);
      res.status(statusCode).json({error: message});
    }
  });

  app.post('/api/ocr-bca', async (req, res) => {
    try {
      const {imageBase64, mimeType, apiKeys} = req.body as {
        imageBase64?: string;
        mimeType?: string;
        apiKeys?: ApiKeysPayload;
      };

      if (!imageBase64 || typeof imageBase64 !== 'string') {
        res.status(400).json({error: 'Gambar screenshot BCA tidak ditemukan.'});
        return;
      }

      const cleanedBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
      const validMimeType =
        typeof mimeType === 'string' && mimeType.startsWith('image/') ? mimeType : 'image/jpeg';

      const parseBcaRupiah = (rawStr: string): number => {
        const cleaned = rawStr
          .replace(/(?:rp|idr)\.?\s*/gi, '')
          .replace(/,\d{1,2}\b/g, '')
          .replace(/[^0-9]/g, '');
        if (!cleaned) return 0;
        const n = parseInt(cleaned, 10);
        return Number.isFinite(n) && n >= 0 ? n : 0;
      };

      const resolveBcaQrAmount = (payload: {
        rawText?: string;
        tooltipAmount?: number;
        hariIniAmount?: number;
        totalQrAmount?: number;
      }): number => {
        const raw = typeof payload.rawText === 'string' ? payload.rawText : '';

        // Prioritas 1: Nominal Rp [Nominal],00 yang berpasangan dengan "[Jumlah] Transaksi" pada tooltip grafik batang
        if (raw) {
          const tooltipMatch1 =
            /(?:rp|idr)\.?\s*([\d.]+(?:,\d{2})?)[\s\r\n,;:|•-]{0,40}\b\d+\s*transaksi\b/i.exec(
              raw,
            );
          if (tooltipMatch1) {
            const val = parseBcaRupiah(tooltipMatch1[1]);
            if (val > 0) return val;
          }
          const tooltipMatch2 =
            /\b\d+\s*transaksi\b[\s\r\n,;:|•-]{0,40}(?:rp|idr)\.?\s*([\d.]+(?:,\d{2})?)/i.exec(
              raw,
            );
          if (tooltipMatch2) {
            const val = parseBcaRupiah(tooltipMatch2[1]);
            if (val > 0) return val;
          }
        }

        const modelTooltip = sanitizeCount(payload.tooltipAmount);
        if (modelTooltip > 0) {
          // Guard if model accidentally included ",00" as *100
          if (raw && modelTooltip % 100 === 0 && modelTooltip >= 100000) {
            const divided = Math.round(modelTooltip / 100);
            const formattedDivided = divided.toLocaleString('id-ID');
            if (raw.includes(`${formattedDivided},00`)) {
              return divided;
            }
          }
          return modelTooltip;
        }

        // Prioritas 2: Jika tidak ada tooltip transaksi, ambil nominal di bawah/sebelah label "Hari ini" (abaikan ",00")
        if (raw) {
          const hariIniBlock = /\bhari\s*ini\b(?![\s\S]{0,15}\b(?:minggu|bulan)\s*ini\b)([\s\S]{0,80})/i.exec(
            raw,
          );
          if (hariIniBlock) {
            const snippet = hariIniBlock[1].split(/\b(?:minggu\s*ini|bulan\s*ini)\b/i)[0] ?? '';
            const rpMatch = /(?:rp|idr)\.?\s*([\d.]+(?:,\d{2})?)/i.exec(snippet);
            if (rpMatch) {
              const val = parseBcaRupiah(rpMatch[1]);
              if (val > 0) return val;
            }
          }
        }

        const modelHariIni = sanitizeCount(payload.hariIniAmount);
        if (modelHariIni > 0) {
          if (raw && modelHariIni % 100 === 0 && modelHariIni >= 100000) {
            const divided = Math.round(modelHariIni / 100);
            const formattedDivided = divided.toLocaleString('id-ID');
            if (raw.includes(`${formattedDivided},00`)) {
              return divided;
            }
          }
          return modelHariIni;
        }

        const fallback = sanitizeCount(payload.totalQrAmount);
        if (raw && fallback > 0 && fallback % 100 === 0 && fallback >= 100000) {
          const divided = Math.round(fallback / 100);
          const formattedDivided = divided.toLocaleString('id-ID');
          if (raw.includes(`${formattedDivided},00`)) {
            return divided;
          }
        }
        return fallback;
      };

      const BCA_SCHEMA = {
        type: Type.OBJECT,
        properties: {
          rawText: {
            type: Type.STRING,
            description:
              'Transkripsi seluruh teks penting di screenshot BCA Merchant (tooltip grafik batang, angka Transaksi, label Hari ini, Minggu ini, Bulan ini).',
          },
          tooltipAmount: {
            type: Type.INTEGER,
            description:
              'PRIORITAS 1: Nominal Rupiah bulat dari tooltip grafik batang yang berpasangan dengan "[Jumlah] Transaksi" (misal "Rp 332.000,00" di atas "16 Transaksi" -> 332000, ABAIKAN ",00"). Isi 0 jika tidak ada tooltip grafik.',
          },
          hariIniAmount: {
            type: Type.INTEGER,
            description:
              'PRIORITAS 2: Nominal Rupiah bulat pada bagian "Hari ini" (misal "Rp 150.000,00" -> 150000, ABAIKAN ",00"). Isi 0 jika Hari ini tertulis Rp 0,00.',
          },
          totalQrAmount: {
            type: Type.INTEGER,
            description:
              'Nominal akhir QR BCA bulat (ambil tooltipAmount jika > 0, jika tidak ambil hariIniAmount, abaikan ",00", abaikan Minggu ini & Bulan ini).',
          },
          notes: {
            type: Type.STRING,
            description: 'Ringkasan singkat angka yang terbaca dari screenshot BCA Merchant.',
          },
        },
        required: ['rawText', 'tooltipAmount', 'hariIniAmount', 'totalQrAmount', 'notes'],
      };

      const resp = await runWithGeminiKeyFallback(apiKeys, (ai) =>
        generateStructuredWithModelFallback(ai, {
          contents: {
            parts: [
              {inlineData: {mimeType: validMimeType, data: cleanedBase64}},
              {
                text: [
                  'ORIENTASI FOTO OTOMATIS: Foto/screenshot ini mungkin berorientasi tegak (0°), miring ke kiri (-90°), miring ke kanan (+90°), atau terbalik (180°). Deteksi orientasi teksnya terlebih dahulu secara otomatis, lalu baca seluruh isinya dari atas ke bawah dengan akurat.',
                  'Baca screenshot dashboard / laporan Merchant BCA ("Penjualan Minggu Ini" / QRIS) ini dengan aturan prioritas KETAT:',
                  '1. PRIORITAS 1 (Tooltip Grafik Batang + Transaksi): Pada beranda Merchant BCA saat batang grafik "Penjualan Minggu Ini" diketuk, muncul kotak tooltip berisi "Rp [Nominal],00" tepat di atas "[Jumlah] Transaksi" (contoh: "Rp 332.000,00" dan "16 Transaksi"), sementara bagian "Hari ini" masih bertuliskan "Rp 0,00". Jika ada tooltip berpasangan dengan "\\d+ Transaksi", WAJIB ambil nominal dari tooltip tersebut ke tooltipAmount & totalQrAmount (abaikan ",00" sehingga "Rp 332.000,00" menjadi integer 332000)!',
                  '2. PRIORITAS 2 (Fallback Hari ini): Jika TIDAK ada tooltip grafik "[Jumlah] Transaksi", ambil nominal di bawah/sebelah label "Hari ini" ke hariIniAmount & totalQrAmount (abaikan ",00").',
                  '3. ABAIKAN SEPENUHNYA: "Minggu ini", "Bulan ini", angka jumlah transaksi itu sendiri (misal "16"), dan 2 digit desimal sen ",00" di belakang koma.',
                ].join('\n'),
              },
            ],
          },
          systemInstruction:
            'Anda membaca nominal QR BCA Merchant dari screenshot/foto aplikasi Merchant BCA (deteksi orientasi teks otomatis baik 0°, -90°, +90°, maupun 180°). PRIORITAS 1: Jika ada tooltip grafik batang berisi "Rp [Nominal],00" tepat di atas "[Jumlah] Transaksi", WAJIB ambil nominal tooltip itu (abaikan ",00" agar 332.000,00 -> 332000) meskipun Hari ini = Rp 0,00. PRIORITAS 2: Jika tidak ada tooltip transaksi, ambil nominal di bawah label "Hari ini". Abaikan Minggu ini, Bulan ini, dan sen ",00".',
          responseSchema: BCA_SCHEMA,
        }),
      );

      const jsonText = (resp.text ?? '').trim();
      if (!jsonText) {
        res.status(502).json({error: 'Gagal membaca screenshot Merchant BCA.'});
        return;
      }

      const data = JSON.parse(jsonText) as {
        rawText?: string;
        tooltipAmount?: number;
        hariIniAmount?: number;
        totalQrAmount?: number;
        notes?: string;
      };
      const resolvedAmount = resolveBcaQrAmount(data);
      res.json({
        totalQrAmount: resolvedAmount,
        notes: typeof data.notes === 'string' ? data.notes : '',
      });
    } catch (error) {
      const {statusCode, message} = formatGeminiUserError(
        error,
        'Gagal membaca screenshot Merchant BCA.',
      );
      res.status(statusCode).json({error: message});
    }
  });

  app.post('/api/ocr-tiktok', async (req, res) => {
    try {
      const {imageBase64, mimeType, apiKeys} = req.body as {
        imageBase64?: string;
        mimeType?: string;
        apiKeys?: ApiKeysPayload;
      };

      if (!imageBase64 || typeof imageBase64 !== 'string') {
        res.status(400).json({error: 'Gambar screenshot TikTok Go tidak ditemukan.'});
        return;
      }

      const cleanedBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
      const validMimeType =
        typeof mimeType === 'string' && mimeType.startsWith('image/') ? mimeType : 'image/jpeg';

      const TIKTOK_SCHEMA = {
        type: Type.OBJECT,
        properties: {
          redemptionSales: {
            type: Type.INTEGER,
            description:
              'Nominal Rupiah bulat di bawah label "Redemption sales" di dalam bagian "Today\'s redemptions" (contoh "Rp54.500" -> 54500). Abaikan jumlah "Vouchers redeemed" dan daftar harga pesanan di bawahnya.',
          },
          notes: {
            type: Type.STRING,
            description: 'Ringkasan singkat angka Redemption sales yang terbaca.',
          },
        },
        required: ['redemptionSales', 'notes'],
      };

      const resp = await runWithGeminiKeyFallback(apiKeys, (ai) =>
        generateStructuredWithModelFallback(ai, {
          contents: {
            parts: [
              {inlineData: {mimeType: validMimeType, data: cleanedBase64}},
              {
                text: [
                  'ORIENTASI FOTO OTOMATIS: Foto/screenshot ini mungkin berorientasi tegak (0°), miring ke kiri (-90°), miring ke kanan (+90°), atau terbalik (180°). Deteksi orientasi teksnya terlebih dahulu secara otomatis, lalu baca seluruh isinya dari atas ke bawah dengan akurat.',
                  'Baca screenshot aplikasi merchant TikTok Go ini dengan aturan ketat:',
                  '1. Fokus HANYA pada kotak bagian "Today\'s redemptions".',
                  '2. Ambil nilai Rupiah di bawah label "Redemption sales" (contoh "Rp54.500" -> 54500).',
                  '3. ABAIKAN angka "Vouchers redeemed" (jumlah voucher) dan ABAIKAN daftar rincian harga item/pesanan di bagian bawah layar.',
                ].join('\n'),
              },
            ],
          },
          systemInstruction:
            'Anda mengekstrak nominal "Redemption sales" di dalam bagian "Today\'s redemptions" dari screenshot/foto TikTok Go sebagai bilangan bulat Rupiah (deteksi orientasi teks otomatis baik 0°, -90°, +90°, maupun 180°).',
          responseSchema: TIKTOK_SCHEMA,
        }),
      );

      const jsonText = (resp.text ?? '').trim();
      if (!jsonText) {
        res.status(502).json({error: 'Gagal membaca screenshot TikTok Go.'});
        return;
      }

      const data = JSON.parse(jsonText) as {redemptionSales?: number; notes?: string};
      res.json({
        redemptionSales: sanitizeCount(data.redemptionSales),
        notes: typeof data.notes === 'string' ? data.notes : '',
      });
    } catch (error) {
      const {statusCode, message} = formatGeminiUserError(
        error,
        'Gagal membaca screenshot TikTok Go.',
      );
      res.status(statusCode).json({error: message});
    }
  });

  app.post('/api/ocr-gofood', async (req, res) => {
    try {
      const {imageBase64, mimeType, apiKeys} = req.body as {
        imageBase64?: string;
        mimeType?: string;
        apiKeys?: ApiKeysPayload;
      };

      if (!imageBase64 || typeof imageBase64 !== 'string') {
        res.status(400).json({error: 'Gambar screenshot GoFood / GoBiz tidak ditemukan.'});
        return;
      }

      const cleanedBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
      const validMimeType =
        typeof mimeType === 'string' && mimeType.startsWith('image/') ? mimeType : 'image/jpeg';

      const GOFOOD_SCHEMA = {
        type: Type.OBJECT,
        properties: {
          gofoodSales: {
            type: Type.INTEGER,
            description:
              'Nominal Rupiah bulat total penjualan GoFood hari ini / transaksi GoFood yang dipilih pada aplikasi GoBiz / GoFood Merchant (contoh "Rp120.401" atau "Rp 120.401,00" -> 120401, ABAIKAN ",00"). Abaikan jumlah pesanan/transaksi.',
          },
          notes: {
            type: Type.STRING,
            description: 'Ringkasan singkat angka penjualan GoFood yang terbaca.',
          },
        },
        required: ['gofoodSales', 'notes'],
      };

      const resp = await runWithGeminiKeyFallback(apiKeys, (ai) =>
        generateStructuredWithModelFallback(ai, {
          contents: {
            parts: [
              {inlineData: {mimeType: validMimeType, data: cleanedBase64}},
              {
                text: [
                  'ORIENTASI FOTO OTOMATIS: Foto/screenshot ini mungkin berorientasi tegak (0°), miring ke kiri (-90°), miring ke kanan (+90°), atau terbalik (180°). Deteksi orientasi teksnya terlebih dahulu secara otomatis, lalu baca seluruh isinya dari atas ke bawah dengan akurat.',
                  'Baca screenshot aplikasi GoBiz / GoFood Merchant / laporan penjualan GoFood ini dengan aturan ketat:',
                  '1. Ambil nilai Rupiah total penjualan / omset GoFood hari ini (misal di bagian "Total penjualan", "Penjualan kotor", "Hari ini", atau ringkasan GoFood harian) sebagai bilangan bulat Rupiah (contoh "Rp120.401" -> 120401).',
                  '2. ABAIKAN jumlah transaksi/pesanan (misal "5 pesanan") dan abaikan 2 digit sen ",00" di belakang koma.',
                ].join('\n'),
              },
            ],
          },
          systemInstruction:
            'Anda mengekstrak nominal total penjualan GoFood hari ini dari screenshot/foto aplikasi GoBiz / GoFood Merchant sebagai bilangan bulat Rupiah (deteksi orientasi teks otomatis baik 0°, -90°, +90°, maupun 180°, abaikan ",00" dan jumlah transaksi).',
          responseSchema: GOFOOD_SCHEMA,
        }),
      );

      const jsonText = (resp.text ?? '').trim();
      if (!jsonText) {
        res.status(502).json({error: 'Gagal membaca screenshot GoFood / GoBiz.'});
        return;
      }

      const data = JSON.parse(jsonText) as {gofoodSales?: number; notes?: string};
      res.json({
        gofoodSales: sanitizeCount(data.gofoodSales),
        notes: typeof data.notes === 'string' ? data.notes : '',
      });
    } catch (error) {
      const {statusCode, message} = formatGeminiUserError(
        error,
        'Gagal membaca screenshot GoFood / GoBiz.',
      );
      res.status(statusCode).json({error: message});
    }
  });

  app.post('/api/count-physical-stock', async (req, res) => {
    try {
      const {imageBase64, mimeType, apiKeys} = req.body as {
        imageBase64?: string;
        mimeType?: string;
        apiKeys?: ApiKeysPayload;
      };

      if (!imageBase64 || typeof imageBase64 !== 'string') {
        res.status(400).json({error: 'Foto stok fisik tidak ditemukan.'});
        return;
      }

      const cleanedBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
      const validMimeType =
        typeof mimeType === 'string' && mimeType.startsWith('image/') ? mimeType : 'image/jpeg';

      const STOCK_COUNT_SCHEMA = {
        type: Type.OBJECT,
        properties: {
          bojot: {type: Type.INTEGER, description: 'Isi jumlah jika terlihat jelas, atau -1 jika tidak ada/tidak yakin.'},
          mozza: {type: Type.INTEGER, description: 'Isi jumlah jika terlihat jelas, atau -1 jika tidak ada/tidak yakin.'},
          ayam: {type: Type.INTEGER, description: 'Isi jumlah jika terlihat jelas, atau -1 jika tidak ada/tidak yakin.'},
          beef: {type: Type.INTEGER, description: 'Isi jumlah jika terlihat jelas, atau -1 jika tidak ada/tidak yakin.'},
          kuah: {type: Type.INTEGER, description: 'Isi jumlah jika terlihat jelas, atau -1 jika tidak ada/tidak yakin.'},
          frozen: {type: Type.INTEGER, description: 'Jumlah pack Cimol Frozen jika terlihat jelas, atau -1 jika tidak ada di foto.'},
          airMineral: {type: Type.INTEGER, description: 'Jumlah botol Air Mineral 600 ML jika terlihat jelas, atau -1 jika tidak ada di foto.'},
          paperBag: {type: Type.INTEGER, description: 'Jumlah Paper Bag jika terlihat jelas/terhitung atau tertulis, atau -1 jika tidak ada di foto.'},
          notes: {type: Type.STRING, description: 'Catatan singkat item apa saja yang berhasil dihitung dari foto.'},
        },
        required: ['bojot', 'mozza', 'ayam', 'beef', 'kuah', 'frozen', 'airMineral', 'paperBag', 'notes'],
      };

      const resp = await runWithGeminiKeyFallback(apiKeys, (ai) =>
        generateStructuredWithModelFallback(ai, {
          contents: {
            parts: [
              {inlineData: {mimeType: validMimeType, data: cleanedBase64}},
              {
                text: [
                  'Hitung jumlah fisik barang yang terlihat jelas terpisah di foto stok ini (misal pack Cimol Frozen, botol Air Mineral 600 ML, tumpukan Paper Bag, atau catatan angka sisa stok).',
                  'PENTING: Hanya isi angka >= 0 untuk item yang benar-benar terlihat dan dapat dihitung di foto. Untuk item yang TIDAK ada di foto atau tidak dapat dipastikan, WAJIB isi -1 agar tidak menimpa data lain.',
                ].join('\n'),
              },
            ],
          },
          systemInstruction:
            'Anda menghitung jumlah stok fisik atau membaca catatan sisa stok dari foto untuk item Cimol Bojot AA. Kembalikan -1 untuk item yang tidak terlihat di foto.',
          responseSchema: STOCK_COUNT_SCHEMA,
        }),
      );

      const jsonText = (resp.text ?? '').trim();
      if (!jsonText) {
        res.status(502).json({error: 'Gagal menghitung stok fisik dari foto.'});
        return;
      }

      const raw = JSON.parse(jsonText) as Record<string, unknown>;
      const detectedCounts: Record<string, number> = {};
      for (const key of ['bojot', 'mozza', 'ayam', 'beef', 'kuah', 'frozen', 'airMineral', 'paperBag']) {
        const val = typeof raw[key] === 'number' ? raw[key] : Number(raw[key]);
        if (Number.isFinite(val) && val >= 0) {
          detectedCounts[key] = Math.round(val);
        }
      }

      res.json({
        detectedCounts,
        notes: typeof raw.notes === 'string' ? raw.notes : '',
      });
    } catch (error) {
      const {statusCode, message} = formatGeminiUserError(
        error,
        'Gagal menghitung stok dari foto.',
      );
      res.status(statusCode).json({error: message});
    }
  });

  app.post('/api/ocr-stock-opname', async (req, res) => {
    try {
      const {imageBase64, mimeType, apiKeys} = req.body as {
        imageBase64?: string;
        mimeType?: string;
        apiKeys?: ApiKeysPayload;
      };

      if (!imageBase64 || typeof imageBase64 !== 'string') {
        res.status(400).json({error: 'Gambar laporan Stock Opname tidak ditemukan.'});
        return;
      }

      const cleanedBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
      const validMimeType =
        typeof mimeType === 'string' && mimeType.startsWith('image/') ? mimeType : 'image/jpeg';

      const STOCK_OPNAME_IMPORT_SCHEMA = {
        type: Type.OBJECT,
        properties: {
          outletName: {
            type: Type.STRING,
            description:
              'Teks pada kolom/kotak "Nama Outlet". Kembalikan string kosong "" jika kosong, "-", atau hanya tulisan placeholder "Nama Outlet".',
          },
          soDate: {
            type: Type.STRING,
            description:
              'Tanggal pada kolom "Tanggal SO" dalam format YYYY-MM-DD (misal "05/12/2026" atau "2026-12-05" atau "05 Des 2026" -> "2026-12-05"). Kembalikan "" jika tidak terbaca.',
          },
          petugasSo: {
            type: Type.STRING,
            description:
              'Teks pada kolom/kotak "Petugas SO". Kembalikan string kosong "" jika kosong, "-", atau hanya tulisan placeholder "Nama Petugas".',
          },
          rows: {
            type: Type.ARRAY,
            description:
              'Daftar lengkap seluruh baris tabel "Input Barang SO" dari No. 1 sampai baris terakhir secara berurutan.',
            items: {
              type: Type.OBJECT,
              properties: {
                no: {type: Type.INTEGER, description: 'Nomor urut baris (NO.).'},
                name: {
                  type: Type.STRING,
                  description:
                    'Nama barang persis sesuai kolom NAMA BARANG (misal "Cimol Bojot", "Cimol Keju (Mozza)", "Cimol Ayam", "Cimol Beef", "Cimol Frozen", "Air Mineral 600 mL", "Paper Bag", "Bumbu Kaldu", "Bumbu Keju Pedas", "Chili Oil", "Pilus Cikur", "Sendok", "Paper Bowl (Kuah)", atau barang tambahan).',
                },
                stockSisaKemarin: {
                  type: Type.INTEGER,
                  description:
                    'Angka bulat pada kolom "STOCK SISA KEMARIN". Angka 0 yang tercetak HARUS ditulis 0. Isi -1 HANYA jika sel benar-benar kosong atau "-".',
                },
                stockDcHariIni: {
                  type: Type.INTEGER,
                  description:
                    'Angka bulat pada kolom "STOCK DC HARI INI". Bisa berupa 1, 2, atau 3 digit (misal 47, 106, 100) di dalam kotak input. Angka 0 yang tercetak HARUS ditulis 0. Isi -1 HANYA jika sel benar-benar kosong atau "-".',
                },
                penjualan: {
                  type: Type.INTEGER,
                  description:
                    'Angka bulat pada kolom "PENJUALAN". Angka 0 yang tercetak HARUS ditulis 0. Isi -1 HANYA jika sel benar-benar kosong atau "-".',
                },
                stockSeharusnya: {
                  type: Type.INTEGER,
                  description:
                    'Angka bulat pada kolom "STOCK SEHARUSNYA" (Stock Sisa Kemarin + Stock DC Hari Ini - Penjualan). Isi -1 jika tertulis "—" atau "-".',
                },
                stockFisik: {
                  type: Type.INTEGER,
                  description:
                    'Angka bulat pada kolom "STOCK FISIK". Bisa berupa 1, 2, atau 3 digit (misal 47, 74, 144) di dalam kotak input. Angka 0 yang tercetak HARUS ditulis 0. Isi -1 HANYA jika sel benar-benar kosong atau "-".',
                },
                selisihQty: {
                  type: Type.INTEGER,
                  description:
                    'Angka bulat pada kolom "SELISIH QTY" (bisa 0, positif, atau negatif). Isi 0 jika tertulis 0 atau "-".',
                },
              },
              required: [
                'no',
                'name',
                'stockSisaKemarin',
                'stockDcHariIni',
                'penjualan',
                'stockSeharusnya',
                'stockFisik',
                'selisihQty',
              ],
            },
          },
          notes: {
            type: Type.STRING,
            description: 'Ringkasan singkat jumlah baris yang terbaca.',
          },
        },
        required: ['outletName', 'soDate', 'petugasSo', 'rows', 'notes'],
      };

      const resp = await runWithGeminiKeyFallback(apiKeys, (ai) =>
        generateStructuredWithModelFallback(ai, {
          preferredModels: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
          contents: {
            parts: [
              {inlineData: {mimeType: validMimeType, data: cleanedBase64}},
              {
                text: [
                  'ORIENTASI FOTO OTOMATIS: Gambar laporan Kalkulator Stock Opname ini mungkin berorientasi tegak (0°), miring (-90° / +90°), atau terbalik (180°). Deteksi orientasinya terlebih dahulu, lalu baca seluruh baris tabel secara utuh.',
                  'Ekstrak seluruh data dari gambar laporan "Kalkulator Stock Opname" berikut:',
                  '1. BAGIAN ATAS (Header):',
                  '   - Baca "Nama Outlet" -> isi outletName (jika hanya tulisan abu-abu placeholder "Nama Outlet", "-" atau kosong, kembalikan "").',
                  '   - Baca "Tanggal SO" -> konversi ke format YYYY-MM-DD (misal "05/12/2026" -> "2026-12-05", "12/05/2026" perhatikan konteks hari/bulan Indonesia).',
                  '   - Baca "Petugas SO" -> isi petugasSo (jika hanya tulisan abu-abu placeholder "Nama Petugas", "-" atau kosong, kembalikan "").',
                  '2. TABEL "Input Barang SO" (8 KOLOM BERURUTAN):',
                  '   - Kolom urut dari kiri ke kanan: NO. | NAMA BARANG | STOCK SISA KEMARIN | STOCK DC HARI INI | PENJUALAN | STOCK SEHARUSNYA | STOCK FISIK | SELISIH QTY.',
                  '   - Baca seluruh baris tabel Input Barang SO secara utuh dan kembalikan persis 6 nilai angka kolom (stockSisaKemarin, stockDcHariIni, penjualan, stockSeharusnya, stockFisik, selisihQty) serta no dan name untuk setiap baris.',
                  '   - PERHATIAN KETAT KOTAK INPUT 2-3 DIGIT: Perhatikan angka di dalam kotak input STOCK DC HARI INI bisa berupa 2 atau 3 digit (seperti 47, 106, 100). Pastikan digit pertama tidak terlewat oleh garis border kotak input dan cocok dengan rumus sisa_kemarin + stock_dc - penjualan = stock_seharusnya.',
                  '   - Perhatikan juga angka 2 atau 3 digit di dalam kotak input STOCK FISIK (seperti 47, 74, 144) agar digit pertama maupun terakhir tidak terlewat oleh border kotak, dan cocok dengan rumus stock_fisik = stock_seharusnya + selisih.',
                  '   - Angka "0" yang tercetak di dalam kotak input HARUS dikembalikan sebagai 0 (bukan -1). Gunakan -1 HANYA jika kotak/sel benar-benar kosong atau berisi tanda "—" / "-".',
                  '   - Jangan tertukar antara STOCK SEHARUSNYA (kolom ke-6) dengan STOCK FISIK (kolom ke-7) atau PENJUALAN (kolom ke-5).',
                  '   - Abaikan kolom tombol "AKSI" / "Hapus" jika ikut terfoto di sebelah kanan.',
                ].join('\n'),
              },
            ],
          },
          systemInstruction:
            'Anda adalah OCR tabel laporan Stock Opname Cimol Bojot AA yang sangat teliti. Ekstrak header (Nama Outlet, Tanggal SO, Petugas SO) dan setiap baris tabel Input Barang SO secara utuh (NO., NAMA BARANG, STOCK SISA KEMARIN, STOCK DC HARI INI, PENJUALAN, STOCK SEHARUSNYA, STOCK FISIK, SELISIH QTY). Pastikan angka 2-3 digit di dalam kotak input STOCK DC HARI INI (misal 47, 106, 100) dan STOCK FISIK (misal 47, 74, 144) terbaca lengkap tanpa terpotong garis border dan konsisten secara matematis dengan stockSisaKemarin + stockDcHariIni - penjualan = stockSeharusnya.',
          responseSchema: STOCK_OPNAME_IMPORT_SCHEMA,
        }),
      );

      const jsonText = (resp.text ?? '').trim();
      if (!jsonText) {
        res.status(502).json({error: 'Gagal membaca gambar laporan Stock Opname.'});
        return;
      }

      const raw = JSON.parse(jsonText) as {
        outletName?: unknown;
        soDate?: unknown;
        petugasSo?: unknown;
        rows?: Array<Record<string, unknown>>;
        notes?: unknown;
      };

      const cleanHeaderText = (val: unknown, placeholderLower: string): string => {
        if (typeof val !== 'string') return '';
        const trimmed = val.trim();
        const lower = trimmed.toLowerCase();
        if (
          !trimmed ||
          lower === placeholderLower ||
          lower === '-' ||
          lower === '—' ||
          lower === 'n/a'
        ) {
          return '';
        }
        return trimmed;
      };

      const normalizeSoDateText = (val: unknown): string => {
        if (typeof val !== 'string') return '';
        const trimmed = val.trim();
        if (!trimmed) return '';

        const isoMatch = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(trimmed);
        if (isoMatch) {
          const y = Number(isoMatch[1]);
          const m = Number(isoMatch[2]);
          const d = Number(isoMatch[3]);
          if (y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
            return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
          }
        }

        const slashMatch = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(trimmed);
        if (slashMatch) {
          let p1 = Number(slashMatch[1]);
          let p2 = Number(slashMatch[2]);
          let y = Number(slashMatch[3]);
          if (y < 100) y += 2000;
          // Prefer DD/MM/YYYY unless second number > 12 (MM/DD/YYYY from US locale date input)
          let day = p1;
          let month = p2;
          if (p2 > 12 && p1 <= 12) {
            month = p1;
            day = p2;
          }
          if (y >= 2000 && y <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
            return `${String(y).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          }
        }

        const monthsMap: Record<string, number> = {
          jan: 1, januari: 1, january: 1,
          feb: 2, februari: 2, february: 2,
          mar: 3, maret: 3, march: 3,
          apr: 4, april: 4,
          mei: 5, may: 5,
          jun: 6, juni: 6, june: 6,
          jul: 7, juli: 7, july: 7,
          agt: 8, agu: 8, agustus: 8, aug: 8, august: 8,
          sep: 9, sept: 9, september: 9,
          okt: 10, oktober: 10, oct: 10, october: 10,
          nov: 11, november: 11,
          des: 12, desember: 12, dec: 12, december: 12,
        };
        const textDateMatch = /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/.exec(trimmed);
        if (textDateMatch) {
          const day = Number(textDateMatch[1]);
          const month = monthsMap[textDateMatch[2].toLowerCase()];
          const y = Number(textDateMatch[3]);
          if (y >= 2000 && y <= 2100 && month && day >= 1 && day <= 31) {
            return `${String(y).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          }
        }

        return '';
      };

      const toNullableCellInt = (val: unknown): number | null => {
        if (val === null || val === undefined || val === '') return null;
        const num = typeof val === 'number' ? val : Number(val);
        if (!Number.isFinite(num) || num < 0) return null;
        return Math.round(num);
      };

      const toSignedNullableInt = (val: unknown): number | null => {
        if (val === null || val === undefined || val === '') return null;
        const num = typeof val === 'number' ? val : Number(val);
        if (!Number.isFinite(num)) return null;
        return Math.round(num);
      };

      const sanitizedRows = Array.isArray(raw.rows)
        ? raw.rows
            .map((row, idx) => {
              const nameRaw =
                typeof row?.name === 'string'
                  ? row.name
                  : typeof row?.nama === 'string'
                    ? row.nama
                    : '';
              const name = nameRaw.trim();
              if (!name) return null;
              const noRaw = typeof row?.no === 'number' ? row.no : Number(row?.no);
              const stockSisaKemarin = toNullableCellInt(
                row?.stockSisaKemarin ?? row?.sisa_kemarin,
              );
              let stockDcHariIni = toNullableCellInt(
                row?.stockDcHariIni ?? row?.stock_dc,
              );
              const penjualan = toNullableCellInt(row?.penjualan);
              const stockSeharusnya = toNullableCellInt(
                row?.stockSeharusnya ?? row?.stock_seharusnya,
              );
              let stockFisik = toNullableCellInt(row?.stockFisik ?? row?.stock_fisik);
              const selisihQty = toSignedNullableInt(row?.selisihQty ?? row?.selisih);

              // Wajib paksa rumus SO:
              // 1. stock_dc = stock_seharusnya + penjualan - sisa_kemarin
              if (
                stockSeharusnya !== null &&
                (stockSisaKemarin !== null ||
                  penjualan !== null ||
                  stockDcHariIni !== null)
              ) {
                const base = stockSisaKemarin ?? 0;
                const sold = penjualan ?? 0;
                const dcSeharusnya = stockSeharusnya + sold - base;
                if (dcSeharusnya >= 0 && stockDcHariIni !== dcSeharusnya) {
                  stockDcHariIni = dcSeharusnya;
                }
              }

              // 2. Jika selisih === 0, stock_fisik wajib sama dengan stock_seharusnya
              if (
                selisihQty === 0 &&
                stockSeharusnya !== null &&
                stockFisik !== stockSeharusnya
              ) {
                stockFisik = stockSeharusnya;
              } else if (
                selisihQty !== null &&
                selisihQty !== 0 &&
                stockSeharusnya !== null
              ) {
                const expectedFisik = stockSeharusnya + selisihQty;
                if (
                  expectedFisik >= 0 &&
                  (stockFisik === null ||
                    (stockFisik !== expectedFisik &&
                      (String(expectedFisik).endsWith(String(stockFisik)) ||
                        String(expectedFisik).startsWith(String(stockFisik)))))
                ) {
                  stockFisik = expectedFisik;
                }
              }

              return {
                no: Number.isFinite(noRaw) && noRaw > 0 ? Math.round(noRaw) : idx + 1,
                name,
                stockSisaKemarin,
                stockDcHariIni,
                penjualan,
                stockSeharusnya,
                stockFisik,
                selisihQty,
              };
            })
            .filter((item): item is NonNullable<typeof item> => item !== null)
        : [];

      res.json({
        outletName: cleanHeaderText(raw.outletName, 'nama outlet'),
        soDate: normalizeSoDateText(raw.soDate),
        petugasSo: cleanHeaderText(raw.petugasSo, 'nama petugas'),
        rows: sanitizedRows,
        notes: typeof raw.notes === 'string' ? raw.notes : '',
      });
    } catch (error) {
      const {statusCode, message} = formatGeminiUserError(
        error,
        'Gagal membaca gambar laporan Stock Opname.',
      );
      res.status(statusCode).json({error: message});
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
