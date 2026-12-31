// Whether a match has a result, is on now or is still to come. Every page reads it here: they
// each had their own copy, and Scouting's counted TBA's -1 "not played" scores as a result, so
// a late-running match could read as finished there and upcoming elsewhere.
import type { EventScheduleItem } from '../api';
import { liveTimerLabel, matchStartTime } from '../pages/centerUtils';
import { byScheduledTime } from './matchOrder';

type MatchResult = Partial<Pick<EventScheduleItem, 'is_completed' | 'winner_alliance' | 'red_score' | 'blue_score'>>;
export type MatchWinner = 'red' | 'blue' | 'tie';
export type MatchState = ReturnType<typeof liveTimerLabel>['state'];

function isScore(score: number | null | undefined): score is number {
  return typeof score === 'number' && Number.isFinite(score) && score >= 0;
}

export function matchHasScores(match: MatchResult | null | undefined): boolean {
  return isScore(match?.red_score) && isScore(match?.blue_score);
}

export function matchWinner(match: MatchResult | null | undefined): MatchWinner | null {
  const winner = match?.winner_alliance;
  if (winner === 'red' || winner === 'blue' || winner === 'tie') return winner;
  const red = match?.red_score;
  const blue = match?.blue_score;
  if (!isScore(red) || !isScore(blue)) return null;
  return red > blue ? 'red' : blue > red ? 'blue' : 'tie';
}

export function winnerClass(match: MatchResult): string {
  const winner = matchWinner(match);
  return winner ? `winner-${winner}` : '';
}

// The server's own rule: a winner or two posted scores means it was played.
export function isMatchDone(match: MatchResult | null | undefined): boolean {
  return Boolean(match?.is_completed) || matchWinner(match) !== null;
}

// "ended" with no result means the clock ran out and the score hasn't come in.
export function matchState(match: EventScheduleItem, nowMs: number): MatchState {
  return isMatchDone(match) ? 'ended' : liveTimerLabel(matchStartTime(match), nowMs).state;
}

export function isMatchLive(match: EventScheduleItem, nowMs: number): boolean {
  return matchState(match, nowMs) === 'live';
}

// Rows in playing order: the match on now, else the first one still to come.
export function liveOrNextUp(rows: readonly EventScheduleItem[], nowMs: number): EventScheduleItem | null {
  return rows.find((row) => isMatchLive(row, nowMs))
    ?? rows.find((row) => matchState(row, nowMs) === 'upcoming')
    ?? null;
}

// Finished, then on now, then to come; by time within each.
export function byStatus(nowMs: number) {
  const rank = (match: EventScheduleItem) => (isMatchDone(match) ? 0 : isMatchLive(match, nowMs) ? 1 : 2);
  return (a: EventScheduleItem, b: EventScheduleItem) => rank(a) - rank(b) || byScheduledTime(a, b);
}

// The match to jump to: the one on now, else the one that should have started last (scores post
// late), else the next one, else any without a result. An earlier schedule wins a draw.
export function findNextLiveMatch(
  schedules: ReadonlyArray<readonly EventScheduleItem[]>,
  nowMs: number,
): EventScheduleItem | null {
  const nowSec = Math.floor(nowMs / 1000);
  const open = schedules.map((matches) => matches.filter((match) => !isMatchDone(match)).sort(byScheduledTime));
  const started = (match: EventScheduleItem) => Boolean(match.scheduled_time) && Math.floor(match.scheduled_time!) <= nowSec;
  const latestStarted = (matches: EventScheduleItem[]) => {
    const latest = matches.filter(started).at(-1);
    return latest && matches.find((match) => match.scheduled_time === latest.scheduled_time);
  };
  const picks: Array<(matches: EventScheduleItem[]) => EventScheduleItem | undefined> = [
    (matches) => matches.find((match) => isMatchLive(match, nowMs)),
    latestStarted,
    (matches) => matches.find((match) => match.scheduled_time && !started(match)),
    (matches) => matches[0],
  ];
  for (const pick of picks) {
    for (const matches of open) {
      const match = pick(matches);
      if (match) return match;
    }
  }
  return null;
}

// Results land every few minutes while an event is running, so pages that show
// them refresh only then: an unplayed match due within the window (a running-late
// schedule keeps "due" matches a few hours in the past).
const IN_PLAY_PAST_SEC = 3 * 3600;
const IN_PLAY_AHEAD_SEC = 12 * 3600;
export function eventHasMatchesInPlay(matches: readonly EventScheduleItem[] | null | undefined, nowMs: number): boolean {
  if (!matches?.length) return false;
  const nowSec = nowMs / 1000;
  return matches.some((match) => {
    if (isMatchDone(match)) return false;
    const start = matchStartTime(match);
    return start !== null && start >= nowSec - IN_PLAY_PAST_SEC && start <= nowSec + IN_PLAY_AHEAD_SEC;
  });
}
