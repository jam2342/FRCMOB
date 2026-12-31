// What order matches go in. Levels, "by time" and "in playing order" each had several copies,
// and the ones that compared raw keys put QM 10 before QM 2 whenever a time was missing.
import { normalizeKey } from './keys';

const LEVEL_ORDER = ['pr', 'qm', 'ef', 'qf', 'playoff', 'sf', 'f'] as const;
export type MatchLevel = (typeof LEVEL_ORDER)[number];

const LEVEL_ALIASES: Record<string, MatchLevel> = {
  practice: 'pr', qual: 'qm', qualification: 'qm', quarterfinal: 'qf', quarterfinals: 'qf',
  semifinal: 'sf', semifinals: 'sf', final: 'f', finals: 'f',
  playoffs: 'playoff', pf: 'playoff', elim: 'playoff', elimination: 'playoff',
};

type Leveled = { comp_level?: string | null; match_key?: string | null };
type Played = Leveled & { set_number: number; match_number: number };
type Timed = { scheduled_time?: number | null; match_key: string };

export function parseLevel(compLevel: string | null | undefined): MatchLevel | null {
  const level = normalizeKey(compLevel);
  return LEVEL_ORDER.find((known) => known === level) ?? LEVEL_ALIASES[level] ?? null;
}

// The level the server sent, else the one in the match key.
export function matchLevel(match: Leveled): MatchLevel | null {
  return parseLevel(match.comp_level)
    ?? parseLevel(/(?:^|_)(pr|qm|ef|qf|sf|f)(?=\d)/.exec(normalizeKey(match.match_key))?.[1]);
}

export function isPlayoffLevel(level: MatchLevel | null): boolean {
  return level !== null && level !== 'pr' && level !== 'qm';
}

function levelRank(match: Leveled): number {
  const level = matchLevel(match);
  return level === null ? LEVEL_ORDER.length : LEVEL_ORDER.indexOf(level);
}

function byKey(a: { match_key?: string | null }, b: { match_key?: string | null }): number {
  return normalizeKey(a.match_key).localeCompare(normalizeKey(b.match_key), undefined, { numeric: true });
}

// Quals first, then each playoff round, set and game.
export function byPlayOrder(a: Played, b: Played): number {
  return levelRank(a) - levelRank(b)
    || a.set_number - b.set_number
    || a.match_number - b.match_number
    || byKey(a, b);
}

// By published time; matches without one go last.
export function byScheduledTime(a: Timed, b: Timed): number {
  return (a.scheduled_time || Number.MAX_SAFE_INTEGER) - (b.scheduled_time || Number.MAX_SAFE_INTEGER)
    || byKey(a, b);
}
