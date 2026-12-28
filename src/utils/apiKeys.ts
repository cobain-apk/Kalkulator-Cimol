import {
  readStorageJson,
  writeStorageWithQuotaRecovery,
} from './Optimize';

const STORAGE_API_KEYS = 'hitung_cimol_api_keys_v1';

export interface StoredApiKeys {
  primaryApiKey: string;
  backupApiKey: string;
}

export function loadStoredApiKeys(): StoredApiKeys {
  const parsed = readStorageJson<Partial<StoredApiKeys>>(STORAGE_API_KEYS, {});
  return {
    primaryApiKey: typeof parsed?.primaryApiKey === 'string' ? parsed.primaryApiKey.trim() : '',
    backupApiKey: typeof parsed?.backupApiKey === 'string' ? parsed.backupApiKey.trim() : '',
  };
}

export function saveStoredApiKeys(keys: StoredApiKeys): void {
  writeStorageWithQuotaRecovery(STORAGE_API_KEYS, {
    primaryApiKey: keys.primaryApiKey.trim(),
    backupApiKey: keys.backupApiKey.trim(),
  });
}

export function getApiKeysPayload(): {primaryApiKey?: string; backupApiKey?: string} {
  const keys = loadStoredApiKeys();
  const payload: {primaryApiKey?: string; backupApiKey?: string} = {};
  if (keys.primaryApiKey) payload.primaryApiKey = keys.primaryApiKey;
  if (keys.backupApiKey) payload.backupApiKey = keys.backupApiKey;
  return payload;
}
