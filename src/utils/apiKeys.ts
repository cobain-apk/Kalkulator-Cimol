const STORAGE_API_KEYS = 'hitung_cimol_api_keys_v1';

export interface StoredApiKeys {
  primaryApiKey: string;
  backupApiKey: string;
}

export function loadStoredApiKeys(): StoredApiKeys {
  try {
    const raw = localStorage.getItem(STORAGE_API_KEYS);
    if (!raw) return {primaryApiKey: '', backupApiKey: ''};
    const parsed = JSON.parse(raw) as Partial<StoredApiKeys>;
    return {
      primaryApiKey: typeof parsed.primaryApiKey === 'string' ? parsed.primaryApiKey.trim() : '',
      backupApiKey: typeof parsed.backupApiKey === 'string' ? parsed.backupApiKey.trim() : '',
    };
  } catch {
    return {primaryApiKey: '', backupApiKey: ''};
  }
}

export function saveStoredApiKeys(keys: StoredApiKeys): void {
  try {
    localStorage.setItem(
      STORAGE_API_KEYS,
      JSON.stringify({
        primaryApiKey: keys.primaryApiKey.trim(),
        backupApiKey: keys.backupApiKey.trim(),
      }),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function getApiKeysPayload(): {primaryApiKey?: string; backupApiKey?: string} {
  const keys = loadStoredApiKeys();
  const payload: {primaryApiKey?: string; backupApiKey?: string} = {};
  if (keys.primaryApiKey) payload.primaryApiKey = keys.primaryApiKey;
  if (keys.backupApiKey) payload.backupApiKey = keys.backupApiKey;
  return payload;
}
