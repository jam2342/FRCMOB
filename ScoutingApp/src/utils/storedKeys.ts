import { storageGet, storageSet } from '../platform/safeStorage';
import { uniqueKeys } from './keys';

// Saved lists of teams or events (favorites, Compare). Anything unreadable is an empty list.
export function readStoredKeys(storageKey: string, isKey: (value: string) => boolean): string[] {
  const raw = storageGet(storageKey);
  if (!raw) return [];
  try {
    return uniqueKeys(JSON.parse(raw), isKey);
  } catch {
    return [];
  }
}

export function saveStoredKeys(storageKey: string, keys: string[], isKey: (value: string) => boolean): string[] {
  const kept = uniqueKeys(keys, isKey);
  storageSet(storageKey, JSON.stringify(kept));
  return kept;
}
