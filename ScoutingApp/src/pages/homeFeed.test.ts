import { describe, expect, it } from 'vitest';
import type { EventScheduleItem, EventSearchItem } from '../api';
import {
  pickDefaultMatchKey,
  nearestEventDayToken,
  nearestUnloadedEventKeys,
  previewHomeMatches,
  upcomingEvents,
  nearestLoadedMatchDayMs,
  closerDay,
  buildHomeFilterCounts,
  filterHomeWindowMatches,
  homeStartEvent,
  pickMobileHomeAutoEventKey,
  selectHomeDayMatches,
  selectHomeWindowMatches,
  sortHomeFeedMatches,
} from './homeFeed';
import { matchState } from '../utils/matchStatus';

function makeMatch(
  key: string,
  scheduledTime: number | null,
  overrides: Partial<EventScheduleItem> = {},
): EventScheduleItem {
  return {
    match_key: key,
    display_name: key.toUpperCase(),
    comp_level: 'qm',
    set_number: 1,
    match_number: 1,
    scheduled_time: scheduledTime,
    has_time: scheduledTime !== null,
    red: [],
    blue: [],
    ...overrides,
  };
}

function makeEvent(
  eventKey: string,
  overrides: Partial<EventSearchItem> = {},
): EventSearchItem {
  return {
    event_key: eventKey,
    name: eventKey.toUpperCase(),
    year: 2026,
    ...overrides,
  };
}

describe('homeFeed', () => {
  it('treats scored matches as ended even if timer state is not ended yet', () => {
    const nowMs = Date.UTC(2026, 1, 21, 18, 0, 0);
    const match = makeMatch('2026week0_qm1', Math.floor(nowMs / 1000) + 180, {
      red_score: 80,
      blue_score: 70,
    });
    expect(matchState(match, nowMs)).toBe('ended');
  });

  it('selects rolling today window before hard local-date fallback', () => {
    const nowMs = Date.UTC(2026, 1, 21, 3, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);
    const matches = [
      makeMatch('old_qm1', nowSec - (20 * 3600)),
      makeMatch('rolling_qm2', nowSec - (6 * 3600)),
      makeMatch('rolling_qm3', nowSec + (2 * 3600)),
      makeMatch('future_qm4', nowSec + (30 * 3600)),
    ];
    const selected = selectHomeWindowMatches(matches, nowMs);
    expect(selected.map((row) => row.match_key)).toEqual(['rolling_qm2', 'rolling_qm3']);
  });

  it('filters live/upcoming/final and computes counts consistently', () => {
    const nowMs = Date.UTC(2026, 1, 21, 18, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);

    const live = makeMatch('m_live', nowSec - 10);
    const upcoming = makeMatch('m_upcoming', nowSec + 120);
    const completed = makeMatch('m_final', nowSec + 240, { is_completed: true, red_score: 10, blue_score: 5 });

    const scheduleByEvent = {
      '2026week0': {
        matches: [live, upcoming, completed],
      },
    };
    const counts = buildHomeFilterCounts(['2026week0'], scheduleByEvent, nowMs);
    expect(counts).toEqual({
      all: 3,
      live: 1,
      upcoming: 1,
      completed: 1,
    });

    const window = selectHomeWindowMatches(scheduleByEvent['2026week0'].matches || [], nowMs);
    expect(filterHomeWindowMatches(window, 'live', nowMs).map((row) => row.match_key)).toEqual(['m_live']);
    expect(filterHomeWindowMatches(window, 'upcoming', nowMs).map((row) => row.match_key)).toEqual(['m_upcoming']);
    expect(filterHomeWindowMatches(window, 'completed', nowMs).map((row) => row.match_key)).toEqual(['m_final']);
  });

  it('supports exact selected-day filtering when a day override is provided', () => {
    const day = new Date(2026, 2, 8);
    day.setHours(0, 0, 0, 0);
    const dayMs = day.getTime();
    const nowMs = dayMs + (13 * 60 * 60 * 1000);
    const dayMidSec = Math.floor((dayMs + (12 * 60 * 60 * 1000)) / 1000);
    const prevDaySec = Math.floor((dayMs - (4 * 60 * 60 * 1000)) / 1000);

    const scheduleByEvent = {
      week0: {
        matches: [
          makeMatch('prev_day', prevDaySec),
          makeMatch('selected_day', dayMidSec),
        ],
      },
    };

    const selectedDayMatches = selectHomeDayMatches(scheduleByEvent.week0.matches || [], dayMs);
    expect(selectedDayMatches.map((row) => row.match_key)).toEqual(['selected_day']);

    const counts = buildHomeFilterCounts(['week0'], scheduleByEvent, nowMs, { dayMs });
    expect(counts.all).toBe(1);
  });

  it('prefers events with live matches for mobile auto-open', () => {
    const nowMs = Date.UTC(2026, 2, 20, 18, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);
    const events = [
      makeEvent('2026dateonly', {
        start_date: '2026-03-20',
        end_date: '2026-03-22',
      }),
      makeEvent('2026live', {
        start_date: '2026-03-20',
        end_date: '2026-03-22',
      }),
    ];

    const selected = pickMobileHomeAutoEventKey(
      events,
      {
        '2026live': {
          matches: [
            makeMatch('2026live_qm1', nowSec - 15),
            makeMatch('2026live_qm2', nowSec + 600),
          ],
        },
      },
      nowMs,
    );

    expect(selected).toBe('2026live');
  });

  it('never opens an event with nothing to show today', () => {
    const nowMs = Date.UTC(2026, 2, 20, 18, 0, 0);
    const events = [
      makeEvent('2026cur', {
        start_date: '2026-03-20',
        end_date: '2026-03-22',
      }),
    ];
    // Running today by its dates, but the schedule isn't loaded / published yet.
    expect(pickMobileHomeAutoEventKey(events, {}, nowMs)).toBe('');
    expect(pickMobileHomeAutoEventKey(events, { '2026cur': { matches: [] } }, nowMs)).toBe('');
  });
});

describe('sortHomeFeedMatches', () => {
  const now = Date.UTC(2026, 9, 18, 18);
  const sec = now / 1000;
  const keys = (rows: EventScheduleItem[]) => rows.map((match) => match.match_key);

  it('puts live and next up ahead of newest results without burying them under future matches', () => {
    const rows = [
      makeMatch('qm1', sec - 3600, { is_completed: true }),
      makeMatch('qm10', sec + 600),
      makeMatch('qm9', sec + 300),
      makeMatch('qm7', sec - 300, { is_completed: true }),
      makeMatch('qm8', sec - 30),
      makeMatch('qm11', sec + 900),
    ];
    const original = keys(rows);
    expect(keys(sortHomeFeedMatches(rows, now))).toEqual(['qm8', 'qm9', 'qm7', 'qm1', 'qm10', 'qm11']);
    expect(keys(rows)).toEqual(original);
    expect(keys(sortHomeFeedMatches(filterHomeWindowMatches(rows, 'completed', now), now))).toEqual(['qm7', 'qm1']);
    expect(keys(sortHomeFeedMatches(filterHomeWindowMatches(rows, 'upcoming', now), now))).toEqual(['qm9', 'qm10', 'qm11']);
  });

  it('uses actual and predicted start times when matches are postponed or played out of order', () => {
    const rows = [
      makeMatch('qm1', sec - 3600, { actual_time: sec - 300, is_completed: true }),
      makeMatch('qm2', sec - 1800, { actual_time: sec - 600, is_completed: true }),
      makeMatch('qm3', sec - 900, { predicted_time: sec + 1200 }),
      makeMatch('qm4', sec + 600),
    ];
    expect(keys(sortHomeFeedMatches(rows, now))).toEqual(['qm4', 'qm1', 'qm2', 'qm3']);
  });

  it('shows latest results on finished days and keeps untimed matches behind timed ones', () => {
    const rows = [
      makeMatch('qm9', sec - 3600, { is_completed: true }),
      makeMatch('qm10', sec - 3000, { is_completed: true }),
      makeMatch('qm11', null, { match_number: 11, is_completed: true }),
      makeMatch('unknown', null),
    ];
    expect(keys(sortHomeFeedMatches(rows, now))).toEqual(['qm10', 'qm9', 'qm11', 'unknown']);
    expect(sortHomeFeedMatches([], now)).toEqual([]);
  });

  it('falls back to match order when timestamps are missing or tied', () => {
    const rows = [
      makeMatch('qm2', null, { match_number: 2, is_completed: true }),
      makeMatch('qm10', null, { match_number: 10, is_completed: true }),
      makeMatch('f1m1', null, { comp_level: 'f', is_completed: true }),
    ];
    expect(keys(sortHomeFeedMatches(rows, now))).toEqual(['f1m1', 'qm10', 'qm2']);
  });
});

describe('pickDefaultMatchKey', () => {
  const row = (match_key: string, scheduled_time: number | null, done = false) =>
    ({
      match_key, display_name: match_key, comp_level: 'qm', set_number: 1, match_number: 1,
      scheduled_time, has_time: scheduled_time !== null, is_completed: done, red: [], blue: [],
    }) as EventScheduleItem;
  const now = Date.UTC(2026, 3, 30, 18, 0, 0);
  const minutes = (m: number) => Math.floor(now / 1000) + m * 60;

  it('prefers the live match, then the next one, then the latest result', () => {
    expect(pickDefaultMatchKey([row('qm1', minutes(-300), true), row('qm40', minutes(-1)), row('qm41', minutes(6))], now)).toBe('qm40');
    expect(pickDefaultMatchKey([row('qm1', minutes(-300), true), row('qm41', minutes(6)), row('qm42', minutes(12))], now)).toBe('qm41');
    expect(pickDefaultMatchKey([row('qm1', minutes(-300), true), row('qm2', minutes(-290), true)], now)).toBe('qm2');
    expect(pickDefaultMatchKey([], now)).toBeNull();
  });
});

describe('nearestEventDayToken', () => {
  const events = [
    { event_key: '2026arc', start_date: '2026-04-29', end_date: '2026-05-02' },
    { event_key: '2026off', start_date: '2026-10-10', end_date: '2026-10-11' },
  ];

  it('points at the closest event day in either direction', () => {
    expect(nearestEventDayToken(events, '2026-09-28')).toBe('2026-10-10');
    expect(nearestEventDayToken(events, '2026-05-10')).toBe('2026-05-02');
  });

  it('prefers the future on a tie and ignores events without dates', () => {
    const tied = [
      { event_key: 'a', start_date: '2026-05-01', end_date: '2026-05-01' },
      { event_key: 'b', start_date: '2026-05-05', end_date: '2026-05-05' },
      { event_key: 'c', start_date: null, end_date: null },
    ];
    expect(nearestEventDayToken(tied, '2026-05-03')).toBe('2026-05-05');
    expect(nearestEventDayToken([], '2026-05-03')).toBeNull();
  });

  it('skips events already known to have no matches', () => {
    expect(nearestEventDayToken(events, '2026-09-28', new Set(['2026off']))).toBe('2026-05-02');
  });
});

describe('nearestLoadedMatchDayMs', () => {
  const day = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();

  it('finds the closest other day with a loaded match', () => {
    const matches = [
      { scheduled_time: day(2026, 4, 30) / 1000 },
      { scheduled_time: day(2026, 5, 2, 9) / 1000, actual_time: day(2026, 5, 2, 15) / 1000 },
    ];
    expect(nearestLoadedMatchDayMs(matches, day(2026, 9, 28))).toBe(new Date(2026, 4, 2).getTime());
    expect(nearestLoadedMatchDayMs(matches, day(2026, 4, 30))).toBe(new Date(2026, 4, 2).getTime());
  });

  it('returns null when nothing has a time', () => {
    expect(nearestLoadedMatchDayMs([{ scheduled_time: null }], day(2026, 9, 28))).toBeNull();
  });
});

describe('homeStartEvent', () => {
  it('keeps the event you were on, even when it is not a suggested one', () => {
    expect(homeStartEvent('2026pahat', ['2026mexas', '2026txman1'])).toBe('2026pahat');
    expect(homeStartEvent(' 2026CASS ', ['2026mexas'])).toBe('2026cass');
    expect(homeStartEvent('', ['2026mexas', '2026txman1'])).toBe('2026mexas');
    expect(homeStartEvent('not a key', [])).toBe('');
  });
});

describe('closerDay', () => {
  const day = 86_400_000;
  const oct19 = Date.UTC(2026, 9, 19);
  it('points at yesterday\'s events, not a September schedule still in memory', () => {
    // 2026-10-19: Home on an empty Monday offered "Sun, Sep 20" with Oct 18's events on the calendar.
    expect(closerDay(Date.UTC(2026, 8, 20), oct19 - day, oct19)).toEqual({ ms: oct19 - day, hasMatches: false });
  });
  it('prefers loaded matches on a tie or when they are closer', () => {
    expect(closerDay(oct19 + day, oct19 - day, oct19)).toEqual({ ms: oct19 + day, hasMatches: true });
    expect(closerDay(oct19 - day, oct19 - 5 * day, oct19)).toEqual({ ms: oct19 - day, hasMatches: true });
  });
  it('uses whichever exists', () => {
    expect(closerDay(null, oct19 + 2 * day, oct19)).toEqual({ ms: oct19 + 2 * day, hasMatches: false });
    expect(closerDay(oct19 - day, null, oct19)).toEqual({ ms: oct19 - day, hasMatches: true });
    expect(closerDay(null, null, oct19)).toBeNull();
  });
});

// Checked against brute force over random calendars, not hand-picked cases.
describe('finding the closest day with matches', () => {
  const DAY = 86_400_000;
  const token = (offset: number) => new Date(Date.UTC(2026, 11, 29) + offset * DAY).toISOString().slice(0, 10);
  const rng = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  it('never stops before the true closest match day, for any batch size', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const random = rng(seed);
      const events = Array.from({ length: 1 + Math.floor(random() * 25) }, (_, i) => {
        const start = Math.floor(random() * 80) - 40;
        const end = start + Math.floor(random() * 4);
        // Match days fall inside the event's dates; a third of events never publish any.
        const matchDays = random() < 1 / 3 ? [] : Array.from({ length: end - start + 1 }, (_, d) => start + d).filter(() => random() < 0.6);
        return { event_key: `e${i}`, start_date: token(start), end_date: token(end), start, end, matchDays };
      });
      const elsewhere = events.filter((event) => !(event.start <= 0 && 0 <= event.end));
      const distances = elsewhere.flatMap((event) => event.matchDays.map(Math.abs));
      const truth = distances.length ? Math.min(...distances) : Infinity;

      const loaded = new Set<string>();
      const batch = 1 + Math.floor(random() * 6);
      let best = Infinity;
      for (;;) {
        const next = nearestUnloadedEventKeys(events, token(0), loaded, batch, best);
        if (next.length === 0) break;
        expect(next.length).toBeLessThanOrEqual(batch);
        for (const key of next) {
          expect(loaded.has(key)).toBe(false);
          loaded.add(key);
          best = Math.min(best, ...events.find((event) => event.event_key === key)!.matchDays.map(Math.abs));
        }
      }
      expect(best).toBe(truth);
    }
  });

  it('lists what comes next soonest first and nothing already started', () => {
    for (let seed = 1; seed <= 100; seed += 1) {
      const random = rng(seed);
      const starts = Array.from({ length: 20 }, () => Math.floor(random() * 60) - 30);
      const events = starts.map((start, i) => ({ event_key: `e${i}`, name: `E${i}`, start_date: token(start), end_date: token(start + 1) }) as never);
      const expected = starts.filter((start) => start > 0).sort((a, b) => a - b).slice(0, 4).map(token);
      expect(upcomingEvents(events, token(0), 4).map((row) => row.startToken)).toEqual(expected);
    }
  });
});

describe('the matches an event shows before "Show all"', () => {
  const nowMs = Date.UTC(2026, 3, 30, 17) as number;
  const match = (kind: 'live' | 'next' | 'done', i: number) => ({
    match_key: `${kind}${i}`, comp_level: 'qm', set_number: 1, match_number: i,
    scheduled_time: nowMs / 1000 + (kind === 'live' ? -30 : kind === 'next' ? 600 * i : -600 * i),
    ...(kind === 'done' ? { red_score: 100, blue_score: 90, winner_alliance: 'red', is_completed: true } : { red_score: null, blue_score: null }),
  }) as unknown as EventScheduleItem;

  it('fills the room, keeps what is live, and splits the rest for every mix', () => {
    for (let live = 0; live <= 3; live += 1) {
      for (let next = 0; next <= 9; next += 1) {
        for (let done = 0; done <= 9; done += 1) {
          for (let limit = 1; limit <= 8; limit += 1) {
            const all = [
              ...Array.from({ length: live }, (_, i) => match('live', i + 1)),
              ...Array.from({ length: next }, (_, i) => match('next', i + 1)),
              ...Array.from({ length: done }, (_, i) => match('done', i + 1)),
            ];
            const shown = previewHomeMatches(sortHomeFeedMatches(all, nowMs), nowMs, limit);
            const count = (kind: string) => shown.filter((row) => row.match_key.startsWith(kind)).length;
            expect(shown.length).toBe(Math.min(limit, all.length));
            expect(new Set(shown.map((row) => row.match_key)).size).toBe(shown.length);
            expect(count('live')).toBe(Math.min(live, limit));
            const room = limit - count('live');
            // Neither side is squeezed below half the room while it has matches to fill it.
            expect(count('next')).toBeGreaterThanOrEqual(Math.min(next, Math.floor(room / 2)));
            expect(count('done')).toBeGreaterThanOrEqual(Math.min(done, Math.floor(room / 2)));
            // Nearest first: the soonest upcoming and the newest results, never a gap.
            for (const [kind, total] of [['next', next], ['done', done]] as const) {
              const kept = shown.filter((row) => row.match_key.startsWith(kind)).map((row) => row.match_number).sort((a, b) => a - b);
              expect(kept).toEqual(Array.from({ length: Math.min(total, kept.length) }, (_, i) => i + 1));
            }
          }
        }
      }
    }
  });
});
