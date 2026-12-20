/**
 * Pure TypeScript synchronous RFC-1951 raw DEFLATE (Fixed Huffman + LZ77) encoder.
 * Produces standard raw deflate streams compatible with Web DecompressionStream('deflate-raw')
 * and Node zlib.inflateRawSync, allowing synchronous clipboard copy on mobile browsers.
 */

const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83,
  99, 115, 131, 163, 195, 227, 258,
];
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5,
  0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025,
  1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12,
  12, 13, 13,
];

function reverseBits(code: number, len: number): number {
  let res = 0;
  for (let i = 0; i < len; i++) {
    res = (res << 1) | ((code >>> i) & 1);
  }
  return res;
}

// Precompute reversed Fixed Huffman codes (RFC 1951 section 3.2.6)
const FIXED_LIT_CODES = new Uint16Array(286);
const FIXED_LIT_LENS = new Uint8Array(286);
for (let i = 0; i <= 143; i++) {
  FIXED_LIT_CODES[i] = reverseBits(0x30 + i, 8);
  FIXED_LIT_LENS[i] = 8;
}
for (let i = 144; i <= 255; i++) {
  FIXED_LIT_CODES[i] = reverseBits(0x190 + (i - 144), 9);
  FIXED_LIT_LENS[i] = 9;
}
for (let i = 256; i <= 279; i++) {
  FIXED_LIT_CODES[i] = reverseBits(i - 256, 7);
  FIXED_LIT_LENS[i] = 7;
}
for (let i = 280; i <= 285; i++) {
  FIXED_LIT_CODES[i] = reverseBits(0xc0 + (i - 280), 8);
  FIXED_LIT_LENS[i] = 8;
}

const FIXED_DIST_CODES = new Uint8Array(30);
for (let i = 0; i < 30; i++) {
  FIXED_DIST_CODES[i] = reverseBits(i, 5);
}

function findLengthIndex(len: number): number {
  for (let i = 0; i < LEN_BASE.length; i++) {
    const nextBase = i + 1 < LEN_BASE.length ? LEN_BASE[i + 1] : 259;
    if (len < nextBase) return i;
  }
  return LEN_BASE.length - 1;
}

function findDistIndex(dist: number): number {
  for (let i = 0; i < DIST_BASE.length; i++) {
    const nextBase = i + 1 < DIST_BASE.length ? DIST_BASE[i + 1] : 32769;
    if (dist < nextBase) return i;
  }
  return DIST_BASE.length - 1;
}

export function deflateRawSyncBytes(input: Uint8Array): Uint8Array {
  const out: number[] = [];
  let bitBuf = 0;
  let bitCount = 0;

  const writeBits = (val: number, len: number) => {
    bitBuf |= val << bitCount;
    bitCount += len;
    while (bitCount >= 8) {
      out.push(bitBuf & 0xff);
      bitBuf >>>= 8;
      bitCount -= 8;
    }
  };

  // Block header: BFINAL=1 (1 bit), BTYPE=01 (Fixed Huffman, 2 bits -> 0b011)
  writeBits(1, 1);
  writeBits(1, 2);

  const n = input.length;
  const head = new Int32Array(1 << 15).fill(-1);
  const prev = new Int32Array(n).fill(-1);
  const hashMask = (1 << 15) - 1;

  const hash3 = (idx: number) =>
    (((input[idx] << 10) ^ (input[idx + 1] << 5) ^ input[idx + 2]) & hashMask);

  let pos = 0;
  while (pos < n) {
    let bestLen = 0;
    let bestDist = 0;

    if (pos + 2 < n) {
      const h = hash3(pos);
      let candidate = head[h];
      prev[pos] = candidate;
      head[h] = pos;
      let chainLeft = 256;
      const minPos = Math.max(0, pos - 32768);

      while (candidate >= minPos && chainLeft-- > 0) {
        if (
          input[candidate] === input[pos] &&
          input[candidate + 1] === input[pos + 1] &&
          input[candidate + 2] === input[pos + 2]
        ) {
          let matchLen = 3;
          const maxLen = Math.min(258, n - pos);
          while (
            matchLen < maxLen &&
            input[candidate + matchLen] === input[pos + matchLen]
          ) {
            matchLen++;
          }
          if (matchLen > bestLen) {
            bestLen = matchLen;
            bestDist = pos - candidate;
            if (bestLen === maxLen) break;
          }
        }
        candidate = prev[candidate];
      }
    }

    if (bestLen >= 3) {
      const lenIdx = findLengthIndex(bestLen);
      const litSym = 257 + lenIdx;
      writeBits(FIXED_LIT_CODES[litSym], FIXED_LIT_LENS[litSym]);
      const lExtra = LEN_EXTRA[lenIdx];
      if (lExtra > 0) {
        writeBits(bestLen - LEN_BASE[lenIdx], lExtra);
      }

      const distIdx = findDistIndex(bestDist);
      writeBits(FIXED_DIST_CODES[distIdx], 5);
      const dExtra = DIST_EXTRA[distIdx];
      if (dExtra > 0) {
        writeBits(bestDist - DIST_BASE[distIdx], dExtra);
      }

      // Insert skipped positions into hash table
      const endPos = Math.min(n - 2, pos + bestLen);
      for (let p = pos + 1; p < endPos; p++) {
        const h = hash3(p);
        prev[p] = head[h];
        head[h] = p;
      }
      pos += bestLen;
    } else {
      const b = input[pos];
      writeBits(FIXED_LIT_CODES[b], FIXED_LIT_LENS[b]);
      pos++;
    }
  }

  // End-of-block symbol 256
  writeBits(FIXED_LIT_CODES[256], FIXED_LIT_LENS[256]);
  if (bitCount > 0) {
    out.push(bitBuf & 0xff);
  }
  return new Uint8Array(out);
}

export function deflateRawBase64UrlSync(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const compressed = deflateRawSyncBytes(bytes);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < compressed.length; i += chunkSize) {
    const chunk = compressed.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

interface HuffmanTable {
  counts: Int32Array;
  symbols: Uint16Array;
  maxBits: number;
}

function buildHuffmanTable(lengths: Uint8Array, numSymbols: number): HuffmanTable {
  let maxBits = 0;
  const counts = new Int32Array(16);
  for (let i = 0; i < numSymbols; i++) {
    const len = lengths[i];
    if (len > 15) {
      throw new Error('Panjang kode Huffman tidak valid');
    }
    if (len > 0) {
      counts[len]++;
      if (len > maxBits) maxBits = len;
    }
  }

  if (maxBits === 0) {
    return {counts, symbols: new Uint16Array(0), maxBits: 0};
  }

  const offsets = new Int32Array(16);
  let total = 0;
  for (let bits = 1; bits <= 15; bits++) {
    offsets[bits] = total;
    total += counts[bits];
  }

  const symbols = new Uint16Array(total);
  for (let sym = 0; sym < numSymbols; sym++) {
    const len = lengths[sym];
    if (len > 0) {
      symbols[offsets[len]++] = sym;
    }
  }

  return {counts, symbols, maxBits};
}

const FIXED_INF_LIT_LENGTHS = (() => {
  const arr = new Uint8Array(288);
  for (let i = 0; i <= 143; i++) arr[i] = 8;
  for (let i = 144; i <= 255; i++) arr[i] = 9;
  for (let i = 256; i <= 279; i++) arr[i] = 7;
  for (let i = 280; i <= 287; i++) arr[i] = 8;
  return arr;
})();
const FIXED_INF_DIST_LENGTHS = new Uint8Array(32).fill(5);
const FIXED_INF_LIT_TABLE = buildHuffmanTable(FIXED_INF_LIT_LENGTHS, 288);
const FIXED_INF_DIST_TABLE = buildHuffmanTable(FIXED_INF_DIST_LENGTHS, 32);

const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

export function inflateRawSyncBytes(rawInput: Uint8Array): Uint8Array {
  let input = rawInput;
  let offset = 0;

  // Tolerate 2-byte zlib header (CMF=0x78 etc.) if present
  if (
    input.length >= 6 &&
    (input[0] & 0x0f) === 8 &&
    (input[0] >> 4) <= 7 &&
    ((input[0] << 8) | input[1]) % 31 === 0 &&
    (input[1] & 0x20) === 0
  ) {
    offset = 2;
  }

  let bytePos = offset;
  let bitBuf = 0;
  let bitCount = 0;

  const ensureBits = (n: number) => {
    while (bitCount < n) {
      if (bytePos >= input.length) {
        throw new Error('Data terkompresi terpotong (unexpected EOF)');
      }
      bitBuf |= input[bytePos++] << bitCount;
      bitCount += 8;
    }
  };

  const readBits = (n: number): number => {
    if (n === 0) return 0;
    ensureBits(n);
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return val;
  };

  const decodeSymbol = (table: HuffmanTable): number => {
    if (table.maxBits === 0) {
      throw new Error('Tabel Huffman kosong');
    }
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= table.maxBits; len++) {
      code |= readBits(1);
      const count = table.counts[len];
      if (code - count < first) {
        return table.symbols[index + (code - first)];
      }
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new Error('Kode Huffman tidak valid dalam stream terkompresi');
  };

  const out: number[] = [];
  let isFinal = 0;

  while (isFinal === 0) {
    isFinal = readBits(1);
    const btype = readBits(2);

    if (btype === 0) {
      // Stored block: discard remaining bits in current byte
      bitBuf = 0;
      bitCount = 0;
      if (bytePos + 4 > input.length) {
        throw new Error('Header blok stored terpotong');
      }
      const len = input[bytePos] | (input[bytePos + 1] << 8);
      const nlen = input[bytePos + 2] | (input[bytePos + 3] << 8);
      bytePos += 4;
      if ((len ^ 0xffff) !== nlen) {
        throw new Error('Checksum panjang blok stored tidak cocok');
      }
      if (bytePos + len > input.length) {
        throw new Error('Isi blok stored terpotong');
      }
      for (let i = 0; i < len; i++) {
        out.push(input[bytePos++]);
      }
    } else if (btype === 1 || btype === 2) {
      let litTable: HuffmanTable;
      let distTable: HuffmanTable;

      if (btype === 1) {
        litTable = FIXED_INF_LIT_TABLE;
        distTable = FIXED_INF_DIST_TABLE;
      } else {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;
        const clLengths = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) {
          clLengths[CL_ORDER[i]] = readBits(3);
        }
        const clTable = buildHuffmanTable(clLengths, 19);

        const totalCodes = hlit + hdist;
        const allLengths = new Uint8Array(totalCodes);
        let idx = 0;
        while (idx < totalCodes) {
          const sym = decodeSymbol(clTable);
          if (sym < 16) {
            allLengths[idx++] = sym;
          } else {
            let repeat = 0;
            let fill = 0;
            if (sym === 16) {
              if (idx === 0) throw new Error('Kode ulang Huffman tidak valid');
              fill = allLengths[idx - 1];
              repeat = 3 + readBits(2);
            } else if (sym === 17) {
              fill = 0;
              repeat = 3 + readBits(3);
            } else {
              fill = 0;
              repeat = 11 + readBits(7);
            }
            if (idx + repeat > totalCodes) {
              throw new Error('Panjang kode Huffman melebihi batas');
            }
            while (repeat-- > 0) {
              allLengths[idx++] = fill;
            }
          }
        }
        litTable = buildHuffmanTable(allLengths.subarray(0, hlit), hlit);
        distTable = buildHuffmanTable(allLengths.subarray(hlit), hdist);
      }

      while (true) {
        const sym = decodeSymbol(litTable);
        if (sym < 256) {
          out.push(sym);
        } else if (sym === 256) {
          break;
        } else {
          const lenIdx = sym - 257;
          if (lenIdx >= LEN_BASE.length) {
            throw new Error('Simbol panjang LZ77 tidak valid');
          }
          const length = LEN_BASE[lenIdx] + readBits(LEN_EXTRA[lenIdx]);
          const distIdx = decodeSymbol(distTable);
          if (distIdx >= DIST_BASE.length) {
            throw new Error('Simbol jarak LZ77 tidak valid');
          }
          const dist = DIST_BASE[distIdx] + readBits(DIST_EXTRA[distIdx]);
          if (dist <= 0 || dist > out.length) {
            throw new Error('Jarak back-reference LZ77 melebihi buffer');
          }
          for (let i = 0; i < length; i++) {
            out.push(out[out.length - dist]);
          }
        }
      }
    } else {
      throw new Error('Tipe blok DEFLATE tidak valid (BTYPE=3)');
    }
  }

  return new Uint8Array(out);
}

