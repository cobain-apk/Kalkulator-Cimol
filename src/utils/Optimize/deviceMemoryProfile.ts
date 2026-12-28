/**
 * Modul Optimize: Profil Memori Perangkat & Penjadwalan Thread
 * Mendeteksi kapasitas RAM/CPU perangkat secara aman (100% offline) serta
 * menyediakan helper idle/yield agar proses berat tidak membekukan antarmuka.
 */

export type DeviceMemoryTier = 'low' | 'balanced' | 'high';

export interface DeviceProfileOverrides {
  deviceMemoryGb?: number;
  hardwareConcurrency?: number;
  saveData?: boolean;
}

export interface DeviceResourceProfile {
  tier: DeviceMemoryTier;
  deviceMemoryGb: number | null;
  hardwareConcurrency: number | null;
  saveData: boolean;
  isLowRam: boolean;
  maxCacheEntries: number;
  recommendedOcrConcurrency: number;
  idleTimeoutMs: number;
}

type NavigatorWithHardwareInfo = Navigator & {
  deviceMemory?: number;
  connection?: {
    saveData?: boolean;
  };
};

/**
 * Mengembalikan profil kapasitas perangkat untuk menyesuaikan batas cache,
 * koncurrency OCR, dan perilaku penghematan RAM tanpa mematikan fitur apa pun.
 */
export function getDeviceResourceProfile(
  overrides?: DeviceProfileOverrides,
): DeviceResourceProfile {
  const nav: NavigatorWithHardwareInfo | undefined =
    typeof navigator !== 'undefined' ? (navigator as NavigatorWithHardwareInfo) : undefined;

  const rawMem =
    typeof overrides?.deviceMemoryGb === 'number'
      ? overrides.deviceMemoryGb
      : nav?.deviceMemory;
  const deviceMemoryGb =
    typeof rawMem === 'number' && Number.isFinite(rawMem) && rawMem > 0 ? rawMem : null;

  const rawCores =
    typeof overrides?.hardwareConcurrency === 'number'
      ? overrides.hardwareConcurrency
      : nav?.hardwareConcurrency;
  const hardwareConcurrency =
    typeof rawCores === 'number' && Number.isFinite(rawCores) && rawCores > 0
      ? Math.round(rawCores)
      : null;

  const saveData =
    typeof overrides?.saveData === 'boolean'
      ? overrides.saveData
      : Boolean(nav?.connection?.saveData);

  const isLowRam =
    saveData ||
    (deviceMemoryGb !== null && deviceMemoryGb <= 3) ||
    (hardwareConcurrency !== null && hardwareConcurrency <= 2 && deviceMemoryGb === null);

  if (isLowRam) {
    return {
      tier: 'low',
      deviceMemoryGb,
      hardwareConcurrency,
      saveData,
      isLowRam: true,
      maxCacheEntries: 16,
      recommendedOcrConcurrency: 1,
      idleTimeoutMs: 900,
    };
  }

  const isHighTier =
    (deviceMemoryGb !== null && deviceMemoryGb >= 6) &&
    (hardwareConcurrency === null || hardwareConcurrency >= 6);

  if (isHighTier) {
    return {
      tier: 'high',
      deviceMemoryGb,
      hardwareConcurrency,
      saveData,
      isLowRam: false,
      maxCacheEntries: 48,
      recommendedOcrConcurrency: 2,
      idleTimeoutMs: 350,
    };
  }

  return {
    tier: 'balanced',
    deviceMemoryGb,
    hardwareConcurrency,
    saveData,
    isLowRam: false,
    maxCacheEntries: 32,
    recommendedOcrConcurrency: 1,
    idleTimeoutMs: 600,
  };
}

/**
 * Menentukan jumlah antrean OCR paralel yang aman agar memori HP tidak melonjak.
 */
export function getRecommendedOcrConcurrency(overrides?: DeviceProfileOverrides): number {
  return getDeviceResourceProfile(overrides).recommendedOcrConcurrency;
}

/**
 * Menjadwalkan tugas non-kritis saat main thread sedang senggang.
 * Mengembalikan fungsi pembatalan yang aman dipanggil saat cleanup efek React.
 */
export function scheduleIdleTask(
  callback: () => void,
  timeoutMs = 500,
): () => void {
  if (typeof globalThis === 'undefined') {
    return () => {};
  }

  const win = globalThis as typeof globalThis & {
    requestIdleCallback?: (cb: () => void, opts?: {timeout?: number}) => number;
    cancelIdleCallback?: (id: number) => void;
  };

  if (typeof win.requestIdleCallback === 'function') {
    const handle = win.requestIdleCallback(() => callback(), {
      timeout: Math.max(50, Math.round(timeoutMs)),
    });
    return () => {
      try {
        win.cancelIdleCallback?.(handle);
      } catch {
        // Abaikan kegagalan pembatalan idle callback
      }
    };
  }

  const timer = setTimeout(callback, Math.min(250, Math.max(16, Math.round(timeoutMs / 4))));
  return () => clearTimeout(timer);
}

/**
 * Memberikan jeda micro-frame ke browser agar animasi & sentuhan tetap responsif
 * di antara loop pemrosesan data atau gambar yang panjang.
 */
export function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => {
    if (
      typeof globalThis !== 'undefined' &&
      typeof (globalThis as {requestAnimationFrame?: (cb: () => void) => number})
        .requestAnimationFrame === 'function'
    ) {
      (globalThis as {requestAnimationFrame: (cb: () => void) => number}).requestAnimationFrame(
        () => resolve(),
      );
      return;
    }
    setTimeout(resolve, 0);
  });
}
