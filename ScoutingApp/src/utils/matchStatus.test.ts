import { describe, expect, it } from 'vitest';
import type { EventScheduleItem } from '../api';
import { liveTimerLabel, matchStartTime } from '../pages/centerUtils';
import { eventHasMatchesInPlay, findNextLiveMatch, isMatchDone, matchHasScores, matchState, matchWinner } from './matchStatus';

function match(overrides: Partial<EventScheduleItem>): EventScheduleItem {
  return { match_key: '2026x_qm1', scheduled_time: 1000, red: [], blue: [], ...overrides } as EventScheduleItem;
}

describe('match status', () => {
  it("treats TBA's -1 scores as no result", () => {
    const late = match({ red_score: -1, blue_score: -1 });
    expect(matchHasScores(late)).toBe(false);
    expect(isMatchDone(late)).toBe(false);
  });

  it('marks a scored match as completed', () => {
    const played = match({ red_score: 120, blue_score: 98 });
    expect(matchHasScores(played)).toBe(true);
    expect(isMatchDone(played)).toBe(true);
  });

  it('trusts an explicit winner and handles no match', () => {
    expect(isMatchDone(match({ winner_alliance: 'blue' }))).toBe(true);
    expect(isMatchDone(null)).toBe(false);
  });
});

describe('matchStartTime', () => {
  it('prefers the actual start, then the predicted one, then the schedule', () => {
    expect(matchStartTime({ scheduled_time: 100, predicted_time: 400, actual_time: 450 })).toBe(450);
    expect(matchStartTime({ scheduled_time: 100, predicted_time: 400, actual_time: null })).toBe(400);
    expect(matchStartTime({ scheduled_time: 100 })).toBe(100);
    expect(matchStartTime(null)).toBeNull();
  });

  it('keeps a late-running match upcoming instead of live', () => {
    const now = 1_000_000;
    const lateMatch = { scheduled_time: now / 1000 - 60, predicted_time: now / 1000 + 900 };
    expect(liveTimerLabel(matchStartTime(lateMatch), now).state).toBe('upcoming');
  });
});

describe('eventHasMatchesInPlay', () => {
  const now = 2_000_000 * 1000;
  const at = (offsetSec: number, extra: Partial<EventScheduleItem> = {}) =>
    match({ scheduled_time: 2_000_000 + offsetSec, ...extra });

  it('is true when an unplayed match is due soon or running late', () => {
    expect(eventHasMatchesInPlay([at(-600, { is_completed: true }), at(420)], now)).toBe(true);
    expect(eventHasMatchesInPlay([at(-2 * 3600)], now)).toBe(true);
  });

  it('is false for a finished event, one days away, or no schedule', () => {
    expect(eventHasMatchesInPlay([at(-600, { winner_alliance: 'red' })], now)).toBe(false);
    expect(eventHasMatchesInPlay([at(3 * 86400)], now)).toBe(false);
    expect(eventHasMatchesInPlay([at(-2 * 86400)], now)).toBe(false);
    expect(eventHasMatchesInPlay([], now)).toBe(false);
    expect(eventHasMatchesInPlay(null, now)).toBe(false);
  });
});

describe('matchWinner and matchState', () => {
  const scores = [null, -1, 0, 1, 90, Number.NaN];
  const swap = { red: 'blue', blue: 'red', tie: 'tie' } as const;

  it('mirrors when the two sides swap, and a winner always means the match is done', () => {
    for (const red_score of scores) {
      for (const blue_score of scores) {
        const here = match({ red_score, blue_score });
        const winner = matchWinner(here);
        const mirrored = matchWinner(match({ red_score: blue_score, blue_score: red_score }));
        expect(mirrored).toBe(winner && swap[winner]);
        expect(winner !== null).toBe(matchHasScores(here));
        expect(isMatchDone(here)).toBe(winner !== null);
        if (winner) for (const now of [0, 1_050_000, 1e12]) expect(matchState(here, now)).toBe('ended');
      }
    }
  });
});

describe('findNextLiveMatch', () => {
  const nowSec = 1_000_000;
  const now = nowSec * 1000;
  const row = (id: number, offset: number | null, extra: Partial<EventScheduleItem> = {}) =>
    match({ match_key: `2026x_qm${id}`, scheduled_time: offset === null ? null : nowSec + offset, ...extra });
  const late = row(3, -900);
  const live = row(4, -30);
  const next = row(5, 600);
  const untimed = row(6, null);
  const done = row(1, -30, { is_completed: true });

  it('prefers on now, then running late, then next, then any without a result', () => {
    const order = [live, late, next, untimed];
    for (let from = 0; from < order.length; from += 1) {
      const left = [done, ...order.slice(from)];
      expect(findNextLiveMatch([left], now)).toBe(order[from]);
      expect(findNextLiveMatch([[...left].reverse()], now)).toBe(order[from]);
    }
    expect(findNextLiveMatch([[done]], now)).toBeNull();
    expect(findNextLiveMatch([], now)).toBeNull();
  });

  it('looks for a live match in every schedule before settling for a later one', () => {
    expect(findNextLiveMatch([[next], [live]], now)).toBe(live);
    expect(findNextLiveMatch([[next], [row(9, 300)]], now)).toBe(next);
  });
});
