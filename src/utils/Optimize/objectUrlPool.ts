/**
 * Modul Optimize: Pool Manajemen ObjectURL
 * Mengelola siklus hidup URL.createObjectURL & URL.revokeObjectURL per kunci
 * agar pratinjau gambar atau unduhan file tidak menyisakan kebocoran RAM.
 */

export interface UrlApiAdapter {
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
}

function resolveDefaultUrlApi(): UrlApiAdapter | null {
  if (
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    return {
      createObjectURL: (blob: Blob) => URL.createObjectURL(blob),
      revokeObjectURL: (url: string) => URL.revokeObjectURL(url),
    };
  }
  return null;
}

/**
 * Pool ObjectURL terkelola yang otomatis melepaskan URL lama setiap kali
 * kunci yang sama diganti atau saat `revokeAll()` dipanggil pada cleanup.
 */
export class ObjectUrlPool {
  private readonly urls = new Map<string, string>();
  private readonly adapter: UrlApiAdapter | null;
  private counter = 0;

  constructor(adapter?: UrlApiAdapter | null) {
    this.adapter = adapter === undefined ? resolveDefaultUrlApi() : adapter;
  }

  get size(): number {
    return this.urls.size;
  }

  has(key: string): boolean {
    return this.urls.has(key);
  }

  get(key: string): string | undefined {
    return this.urls.get(key);
  }

  /**
   * Membuat ObjectURL baru (atau mengganti URL lama untuk kunci yang sama).
   */
  replace(key: string, blob: Blob): string {
    this.revoke(key);
    if (!this.adapter) return '';
    try {
      const nextUrl = this.adapter.createObjectURL(blob);
      if (nextUrl) {
        this.urls.set(key, nextUrl);
      }
      return nextUrl;
    } catch {
      return '';
    }
  }

  /**
   * Membuat ObjectURL dengan kunci otomatis unik dan mengembalikan `{key, url}`.
   */
  create(blob: Blob, prefix = 'blob'): {key: string; url: string} {
    this.counter += 1;
    const key = `${prefix}-${this.counter}`;
    const url = this.replace(key, blob);
    return {key, url};
  }

  /**
   * Melepaskan satu ObjectURL berdasarkan kunci tanpa melempar error.
   */
  revoke(key: string): boolean {
    const existing = this.urls.get(key);
    if (!existing) return false;
    this.urls.delete(key);
    if (this.adapter) {
      try {
        this.adapter.revokeObjectURL(existing);
      } catch {
        // Abaikan error revoke pada URL yang sudah dilepas browser
      }
    }
    return true;
  }

  /**
   * Melepaskan seluruh ObjectURL aktif sekaligus (ideal saat komponen unmount).
   */
  revokeAll(): void {
    if (this.urls.size === 0) return;
    const entries = Array.from(this.urls.values());
    this.urls.clear();
    if (!this.adapter) return;
    for (const url of entries) {
      try {
        this.adapter.revokeObjectURL(url);
      } catch {
        // Abaikan error revoke
      }
    }
  }
}
