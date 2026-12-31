import { mergeEventLists } from '../../utils/mergeEventLists';
import { getSuggestedEvents, searchSeasonEvents, type EventSearchItem } from '../../api';

type EventCatalogOptions = {
  preferredYear?: number;
  fallbackYear?: number;
  limit?: number;
  minTarget?: number;
  preferLiveNow?: boolean;
  remoteTeamCountFetchLimit?: number;
};

export async function loadSeasonSearchFallback(options?: EventCatalogOptions): Promise<EventSearchItem[]> {
  const preferredYear = options?.preferredYear ?? new Date().getUTCFullYear();
  return searchSeasonEvents(
    preferredYear,
    options?.fallbackYear ?? preferredYear - 1,
    Math.max(1, Math.min(options?.limit ?? 120, 900)),
  );
}

export async function loadSeasonEventCatalog(options?: EventCatalogOptions): Promise<EventSearchItem[]> {
  const preferredYear = options?.preferredYear ?? new Date().getUTCFullYear();
  const fallbackYear = options?.fallbackYear ?? preferredYear - 1;
  const limit = Math.max(1, Math.min(options?.limit ?? 120, 900));
  const minTarget = Math.max(0, Math.min(options?.minTarget ?? 0, limit));
  const preferLiveNow = options?.preferLiveNow ?? true;
  const remoteTeamCountFetchLimit = Math.max(0, Math.floor(options?.remoteTeamCountFetchLimit ?? 0));

  let suggested: EventSearchItem[];
  try {
    const payload = await getSuggestedEvents(preferredYear, fallbackYear, limit, {
      preferLiveNow,
      remoteTeamCountFetchLimit,
    });
    suggested = payload.events || [];
  } catch {
    suggested = [];
  }

  if (suggested.length === 0) {
    return loadSeasonSearchFallback({ preferredYear, fallbackYear, limit });
  }

  if (minTarget > 0 && suggested.length < minTarget) {
    const fallback = await loadSeasonSearchFallback({ preferredYear, fallbackYear, limit });
    return mergeEventLists(suggested, fallback).slice(0, limit);
  }

  return suggested.slice(0, limit);
}
