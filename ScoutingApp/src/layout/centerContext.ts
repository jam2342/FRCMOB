import { isEventKey, isMatchKey, isTeamKey, normalizeKey, normalizeMatchKey, parseTeamKey } from '../utils/keys';
export const CENTER_EVENT_KEY_STORAGE = 'scouting_center_event_key';
const CENTER_MATCH_KEY_STORAGE = 'scouting_center_match_key';
const CENTER_TEAM_KEY_STORAGE = 'scouting_center_team_key';
export const CENTER_CONTEXT_UPDATED_EVENT = 'scouting:center-context-updated';

export type CenterContextState = {
  eventKey: string;
  matchKey: string;
  teamKey: string;
  sourcePath: string;
  updatedAt: number;
};

export type CenterContextUpdate = Partial<Pick<CenterContextState, 'eventKey' | 'matchKey' | 'teamKey'>> & {
  sourcePath?: string;
};

function safeGet(key: string): string {
  if (typeof window === 'undefined') return '';
  try {
    return String(window.localStorage.getItem(key) || '').trim();
  } catch {
    return '';
  }
}

function safeSet(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (value) {
      window.localStorage.setItem(key, value);
      return;
    }
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage write failures.
  }
}

function normalizeCenterTeamKey(value: string | null | undefined): string {
  return parseTeamKey(value) ?? normalizeKey(value);
}

// What a stored key must look like to be used: a corrupted or old value ("[]") was
// shown as-is in the match box.
const valid = (value: string, isKey: (value: string) => boolean) => (isKey(value) ? value : '');

export function readStoredCenterContext(): CenterContextState {
  return {
    eventKey: valid(normalizeKey(safeGet(CENTER_EVENT_KEY_STORAGE)), isEventKey),
    matchKey: valid(normalizeMatchKey(safeGet(CENTER_MATCH_KEY_STORAGE)), isMatchKey),
    teamKey: valid(normalizeCenterTeamKey(safeGet(CENTER_TEAM_KEY_STORAGE)), isTeamKey),
    sourcePath: '',
    updatedAt: 0,
  };
}

export function readCenterContextFromSearch(search: string): CenterContextState {
  const params = new URLSearchParams(search);
  const stored = readStoredCenterContext();
  return {
    eventKey: normalizeKey(params.get('event')) || stored.eventKey,
    matchKey: normalizeMatchKey(params.get('match')) || stored.matchKey,
    teamKey: normalizeCenterTeamKey(params.get('team')) || stored.teamKey,
    sourcePath: '',
    updatedAt: 0,
  };
}

export function writeCenterContext(update: CenterContextUpdate): CenterContextState {
  const current = readStoredCenterContext();
  const next: CenterContextState = {
    eventKey:
      update.eventKey !== undefined ? normalizeKey(update.eventKey) : current.eventKey,
    matchKey:
      update.matchKey !== undefined ? normalizeMatchKey(update.matchKey) : current.matchKey,
    teamKey:
      update.teamKey !== undefined ? normalizeCenterTeamKey(update.teamKey) : current.teamKey,
    sourcePath: String(update.sourcePath || '').trim(),
    updatedAt: Date.now(),
  };

  safeSet(CENTER_EVENT_KEY_STORAGE, next.eventKey);
  safeSet(CENTER_MATCH_KEY_STORAGE, next.matchKey);
  safeSet(CENTER_TEAM_KEY_STORAGE, next.teamKey);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<CenterContextState>(CENTER_CONTEXT_UPDATED_EVENT, { detail: next }));
  }

  return next;
}
