// Everything the app knows about event, team and match keys: how to clean one, what a real one
// looks like, what to read out of it and how to print it. Every page used to carry its own copy.
// The copies disagreed about B teams (frc100b): some took them, some dropped them without a
// word, and some printed "frc100b" or "#null". consistency.test.ts keeps new copies out.

// The season, then a code that starts with a letter (2026arc, 2026nmrc2). "99999999" or "5417"
// typed into a search box is not one; taking it for an event loaded a page of errors, and the
// stored copy carried them to every page.
const EVENT_KEY = /^(19|20)\d{2}[a-z][a-z0-9]{1,15}$/;
const TEAM_KEY = /^frc\d{1,5}[a-z]?$/;
const MATCH_KEY = /^\d{4}[a-z0-9]+_[a-z0-9]+$/;

export function normalizeKey(raw: unknown): string {
  return String(raw || '').trim().toLowerCase();
}

export function isEventKey(value: string): boolean {
  return EVENT_KEY.test(normalizeKey(value));
}

export function isTeamKey(value: string): boolean {
  return TEAM_KEY.test(normalizeKey(value));
}

export function isMatchKey(value: string): boolean {
  return MATCH_KEY.test(normalizeKey(value));
}

// What people type for a team: "254", "frc254", "Team 254", "#254", "254B".
export function parseTeamKey(raw: string | null | undefined): string | null {
  const value = normalizeKey(raw).replace(/^team\s+/, '').replace(/^#/, '').replace(/^frc/, '');
  const match = /^(\d{1,5})([a-z]?)$/.exec(value);
  return match ? `frc${Number(match[1])}${match[2]}` : null;
}

// The team's own number, for sorting and lookups. Null for a B team, which shares it.
export function teamNumberFromTeamKey(teamKey: string): number | null {
  const match = /^frc(\d+)$/.exec(normalizeKey(teamKey));
  return match ? Number(match[1]) : null;
}

// frc100, then frc100b, then frc101.
export function compareTeamKeys(a: string, b: string): number {
  const number = (key: string) => Number.parseInt(teamNumberText(key), 10) || 0;
  return number(a) - number(b) || normalizeKey(a).localeCompare(normalizeKey(b));
}

// The number to print: "254", and "100B" for frc100b.
export function teamNumberText(teamKey: string): string {
  return teamKey.trim().replace(/^frc/i, '').toUpperCase();
}

// The same for a robot in a lineup. B teams come back with team_number 0, which read as "#0".
export function teamDisplayNumber(team: { team_key: string; team_number?: number | null }): string {
  if (team.team_number && team.team_number > 0) return String(team.team_number);
  return teamNumberText(team.team_key);
}

// "#254 The Cheesy Poofs"; just "#254" until its name is known, never "frc254".
export function teamLabel(team: { team_key: string; team_number?: number | null; nickname?: string | null }): string {
  return `#${teamDisplayNumber(team)} ${team.nickname?.trim() || ''}`.trim();
}

export function lineupLabel(teams: { team_key: string; team_number?: number | null }[] | null | undefined): string {
  return teams?.map((team) => `#${teamDisplayNumber(team)}`).join(' · ') || 'TBD';
}

// "qm 25" at 2026txda is 2026txda_qm25; a key that already names its event keeps it.
export function normalizeMatchKey(rawMatchKey: string | null | undefined, rawEventKey?: string | null): string {
  const matchKey = normalizeKey(rawMatchKey).replace(/\s+/g, '');
  const eventKey = normalizeKey(rawEventKey);
  if (!matchKey || matchKey.includes('_') || !eventKey) return matchKey;
  return `${eventKey}_${matchKey}`;
}

// "qm25" of 2026txda_qm25; the whole thing when no event is named.
export function matchCode(matchKey: string | null | undefined): string {
  const key = normalizeMatchKey(matchKey);
  return key.slice(key.indexOf('_') + 1);
}

export function eventKeyFromMatchKey(matchKey: string | null | undefined): string | null {
  const [eventKey, code] = normalizeMatchKey(matchKey).split('_');
  return code !== undefined && /^\d{4}[a-z0-9]+$/.test(eventKey) ? eventKey : null;
}

// Keys kept in storage or a link: cleaned, checked, each once, in order.
export function uniqueKeys(values: unknown, isKey: (value: string) => boolean): string[] {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.map(normalizeKey))].filter(isKey);
}

export function normalizeRoomKey(raw: string | null | undefined): string {
  return normalizeKey(raw).replace(/[^a-z0-9_-]+/g, '').slice(0, 48);
}
