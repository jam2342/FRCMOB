import { useCallback, useSyncExternalStore } from 'react';
import { matchesMedia } from '../platform/media';

type SharedQuery = { listeners: Set<() => void>; stop: () => void };
const shared = new Map<string, SharedQuery>();

// Every component asking the same question shares one browser listener.
function subscribe(query: string, listener: () => void): () => void {
  if (typeof window.matchMedia !== 'function') return () => {};
  let entry = shared.get(query);
  if (!entry) {
    const listeners = new Set<() => void>();
    const notify = () => { for (const each of listeners) each(); };
    const media = window.matchMedia(query);
    media.addEventListener?.('change', notify);
    entry = { listeners, stop: () => media.removeEventListener?.('change', notify) };
    shared.set(query, entry);
  }
  const { listeners, stop } = entry;
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    stop();
    shared.delete(query);
  };
}

export function useMediaQuery(query: string): boolean {
  const subscribeToQuery = useCallback((listener: () => void) => subscribe(query, listener), [query]);
  return useSyncExternalStore(subscribeToQuery, () => matchesMedia(query), () => false);
}
