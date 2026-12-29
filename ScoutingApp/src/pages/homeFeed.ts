import type { EventScheduleItem, EventSearchItem } from '../api';
import { liveTimerLabel, matchStartTime } from './centerUtils';
import { isEventKeyShape } from '../utils/eventKey';

export type HomeFilter = 'all' | 'live' | 'upcoming' | 'completed';

function normalizeHomeEventKey(eventKey: string | null | undefined): string {
  return String(eventKey || '').trim().toLowerCase();
}

export function hasResolvedMatchScores(match: Pick<EventScheduleItem, 'red_score' | 'blue_score'>): boolean {
  const red = match.red_score;
  const blue = match.blue_score;
  return (
    typeof red === 'number' &&
    Number.isFinite(red) &&
    red >= 0 &&
    typeof blue === 'number' &&
    Number.isFinite(blue) &&
    blue >= 0
  );
}

export function resolveHomeMatchState(
  match: EventScheduleItem,
  nowMs: number,
): ReturnType<typeof liveTimerLabel>['state'] {
  const timer = liveTimerLabel(matchStartTime(match), nowMs);
  const winner = match.winner_alliance || null;
  const isCompleted =
    Boolean(match.is_completed) ||
    winner === 'red' ||
    winner === 'blue' ||
    winner === 'tie' ||
    hasResolvedMatchScores(match);
  if (isCompleted) return 'ended';
  return timer.state;
}

function isSameLocalDate(unixSeconds: number | null, nowMs: number): boolean {
  if (typeof unixSeconds !== 'number' || !Number.isFinite(unixSeconds)) return false;
  const matchDate = new Date(unixSeconds * 1000);
  const nowDate = new Date(nowMs);
  return (
    matchDate.getFullYear() === nowDate.getFullYear() &&
    matchDate.getMonth() === nowDate.getMonth() &&
    matchDate.getDate() === nowDate.getDate()
  );
}

export function selectHomeWindowMatches(matches: EventScheduleItem[], nowMs: number): EventScheduleItem[] {
  if (matches.length === 0) return [];
  const nowSec = Math.floor(nowMs / 1000);
  const timedMatches = matches.filter(
    (match): match is EventScheduleItem & { scheduled_time: number } =>
      typeof match.scheduled_time === 'number' && Number.isFinite(match.scheduled_time),
  );

  // First preference: rolling "today" window so events in neighboring timezones still show expected current-day rows.
  const rollingWindowMatches = timedMatches.filter(
    (match) => match.scheduled_time >= (nowSec - (12 * 3600)) && match.scheduled_time <= (nowSec + (18 * 3600)),
  );
  if (rollingWindowMatches.length > 0) return rollingWindowMatches;

  const todayMatches = timedMatches.filter((match) => isSameLocalDate(match.scheduled_time, nowMs));
  if (todayMatches.length > 0) return todayMatches;

  if (timedMatches.length === 0) return matches;

  const latestScheduledSec = Math.max(...timedMatches.map((match) => match.scheduled_time));
  return timedMatches.filter((match) => isSameLocalDate(match.scheduled_time, latestScheduledSec * 1000));
}

export function selectHomeDayMatches(matches: EventScheduleItem[], dayMs: number): EventScheduleItem[] {
  if (matches.length === 0) return [];
  return matches.filter((match) => isSameLocalDate(match.scheduled_time, dayMs));
}

export function filterHomeWindowMatches(
  windowMatches: EventScheduleItem[],
  activeFilter: HomeFilter,
  nowMs: number,
): EventScheduleItem[] {
  if (activeFilter === 'all') return windowMatches;
  return windowMatches.filter((match) => {
    const state = resolveHomeMatchState(match, nowMs);
    if (activeFilter === 'live') return state === 'live';
    if (activeFilter === 'upcoming') return state === 'upcoming' || state === 'unknown';
    return state === 'ended';
  });
}

// Keep the action at the top without making viewers scroll past the morning's results
// or the rest of the afternoon's schedule. Only Home uses this order.
export function sortHomeFeedMatches(matches: EventScheduleItem[], nowMs: number): EventScheduleItem[] {
  const groups: Record<ReturnType<typeof resolveHomeMatchState>, EventScheduleItem[]> = {
    live: [], upcoming: [], ended: [], unknown: [],
  };
  for (const match of matches) groups[resolveHomeMatchState(match, nowMs)].push(match);

  const compare = (newestFirst: boolean) => (a: EventScheduleItem, b: EventScheduleItem): number => {
    const aTime = matchStartTime(a);
    const bTime = matchStartTime(b);
    const aTimed = aTime !== null && Number.isFinite(aTime);
    const bTimed = bTime !== null && Number.isFinite(bTime);
    if (aTimed !== bTimed) return aTimed ? -1 : 1;
    const stages = ['qm', 'ef', 'qf', 'sf', 'f'];
    const order = (aTimed && bTimed ? aTime - bTime : 0)
      || stages.indexOf(a.comp_level) - stages.indexOf(b.comp_level)
      || a.set_number - b.set_number
      || a.match_number - b.match_number
      || a.match_key.localeCompare(b.match_key, undefined, { numeric: true });
    return newestFirst ? -order : order;
  };
  groups.live.sort(compare(true));
  groups.upcoming.sort(compare(false));
  groups.ended.sort(compare(true));
  groups.unknown.sort(compare(false));
  return [
    ...groups.live,
    ...groups.upcoming.slice(0, 1),
    ...groups.ended,
    ...groups.upcoming.slice(1),
    ...groups.unknown,
  ];
}

// A match whose clock ran out with no result yet says nothing on Home, so it isn't listed.
export function hasSomethingToShow(match: EventScheduleItem, nowMs: number): boolean {
  return resolveHomeMatchState(match, nowMs) !== 'ended'
    || hasResolvedMatchScores(match) || Boolean(match.winner_alliance) || Boolean(match.is_completed);
}

// The few matches an event shows before "Show all": what's live, what's next, then the latest
// results. Upcoming and results share the room, and either takes what the other leaves.
// `sorted` is in sortHomeFeedMatches order, so each group already runs the right way.
export function previewHomeMatches(sorted: EventScheduleItem[], nowMs: number, limit: number): EventScheduleItem[] {
  if (sorted.length <= limit) return sorted;
  const live: EventScheduleItem[] = [];
  const next: EventScheduleItem[] = [];
  const ended: EventScheduleItem[] = [];
  for (const match of sorted) {
    const state = resolveHomeMatchState(match, nowMs);
    (state === 'live' ? live : state === 'ended' ? ended : next).push(match);
  }
  const shownLive = live.slice(0, limit);
  const room = limit - shownLive.length;
  const shownNext = next.slice(0, Math.max(Math.ceil(room / 2), room - ended.length));
  return [...shownLive, ...shownNext, ...ended.slice(0, room - shownNext.length)];
}

export function buildHomeFilterCounts(
  feedEventKeys: string[],
  scheduleByEvent: Record<string, { matches?: EventScheduleItem[] | null }>,
  nowMs: number,
  options?: { dayMs?: number | null },
): Record<HomeFilter, number> {
  const counts: Record<HomeFilter, number> = {
    all: 0,
    live: 0,
    upcoming: 0,
    completed: 0,
  };
  const dayMs = typeof options?.dayMs === 'number' && Number.isFinite(options.dayMs)
    ? options.dayMs
    : null;
  for (const eventKey of feedEventKeys) {
    const schedule = scheduleByEvent[eventKey];
    const windowMatches = dayMs !== null
      ? selectHomeDayMatches(schedule?.matches || [], dayMs)
      : selectHomeWindowMatches(schedule?.matches || [], nowMs);
    counts.all += windowMatches.length;
    for (const match of windowMatches) {
      const state = resolveHomeMatchState(match, nowMs);
      if (state === 'live') counts.live += 1;
      else if (state === 'upcoming' || state === 'unknown') counts.upcoming += 1;
      else counts.completed += 1;
    }
  }
  return counts;
}

export function pickMobileHomeAutoEventKey(
  events: EventSearchItem[],
  scheduleByEvent: Record<string, { matches?: EventScheduleItem[] | null }>,
  nowMs: number,
): string {
  const ranked = events
    .map((event) => {
      const eventKey = normalizeHomeEventKey(event.event_key);
      if (!eventKey) return null;

      // Only an event with matches today to show: one that merely runs today by its
      // dates (schedule not out yet, no webcast) replaced the event you were on with an
      // empty page. Until its schedule loads it isn't a candidate either.
      const dayMatches = selectHomeDayMatches(scheduleByEvent[eventKey]?.matches || [], nowMs);
      if (dayMatches.length === 0) return null;

      let liveCount = 0;
      let pendingCount = 0;
      let nextPendingSec = Number.POSITIVE_INFINITY;

      for (const match of dayMatches) {
        const state = resolveHomeMatchState(match, nowMs);
        if (state === 'live') liveCount += 1;
        if (state !== 'ended') {
          pendingCount += 1;
          if (typeof match.scheduled_time === 'number' && Number.isFinite(match.scheduled_time)) {
            nextPendingSec = Math.min(nextPendingSec, Math.floor(match.scheduled_time));
          }
        }
      }

      const priority =
        liveCount > 0
          ? 4
          : pendingCount > 0
            ? 3
            : dayMatches.length > 0
              ? 2
              : 1;

      return {
        eventKey,
        priority,
        liveCount,
        pendingCount,
        dayMatchCount: dayMatches.length,
        nextPendingSec,
      };
    })
    .filter((row): row is {
      eventKey: string;
      priority: number;
      liveCount: number;
      pendingCount: number;
      dayMatchCount: number;
      nextPendingSec: number;
    } => Boolean(row))
    .sort((a, b) => {
      if (a.priority !== b.priority) return b.priority - a.priority;
      if (a.liveCount !== b.liveCount) return b.liveCount - a.liveCount;
      if (a.pendingCount !== b.pendingCount) return b.pendingCount - a.pendingCount;
      if (a.dayMatchCount !== b.dayMatchCount) return b.dayMatchCount - a.dayMatchCount;
      if (a.nextPendingSec !== b.nextPendingSec) return a.nextPendingSec - b.nextPendingSec;
      return a.eventKey.localeCompare(b.eventKey);
    });

  return ranked[0]?.eventKey || '';
}

// The match a viewer means when they open an event without picking one: what is
// live, else the next one up, else the most recent result. Opening QM1 from the
// morning in the afternoon was the old default.
export function pickDefaultMatchKey(rows: EventScheduleItem[], nowMs: number): string | null {
  if (rows.length === 0) return null;
  const live = rows.find((row) => resolveHomeMatchState(row, nowMs) === 'live');
  if (live) return live.match_key;
  const upcoming = rows.find((row) => resolveHomeMatchState(row, nowMs) === 'upcoming');
  if (upcoming) return upcoming.match_key;
  const finished = rows.filter((row) => resolveHomeMatchState(row, nowMs) === 'ended');
  if (finished.length > 0) return finished[finished.length - 1].match_key;
  return rows[0].match_key;
}


function dateTokenDayNumber(token: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(token || '');
  if (!match) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86_400_000;
}

type DatedEvent = Pick<EventSearchItem, 'start_date' | 'end_date' | 'event_key'>;

// Every event not running on the day, nearest first. A tie goes to the future because that's
// the day a fan can still watch. `skipEventKeys` holds events whose schedule is already
// loaded: their real match days are known, so their calendar dates have nothing to add (and an
// off-season event with no match list would only lead to another empty day).
function eventsByDistance(
  events: DatedEvent[],
  dayToken: string,
  skipEventKeys: ReadonlySet<string>,
): Array<{ key: string; token: string; distance: number; future: boolean }> {
  const target = dateTokenDayNumber(dayToken);
  if (target === null) return [];
  const rows = [];
  for (const event of events) {
    const key = normalizeHomeEventKey(event.event_key);
    if (skipEventKeys.has(key)) continue;
    const start = String(event.start_date || '').slice(0, 10);
    const end = String(event.end_date || '').slice(0, 10) || start;
    const startDay = dateTokenDayNumber(start);
    const endDay = dateTokenDayNumber(end) ?? startDay;
    if (startDay === null || endDay === null) continue;
    if (startDay <= target && target <= endDay) continue;
    const future = startDay > target;
    rows.push({ key, token: future ? start : end, distance: future ? startDay - target : target - endDay, future });
  }
  return rows.sort((a, b) => a.distance - b.distance || Number(b.future) - Number(a.future));
}

// The closest day (YYYY-MM-DD) with an event on the calendar, looking both ways.
export function nearestEventDayToken(
  events: DatedEvent[],
  dayToken: string,
  skipEventKeys: ReadonlySet<string> = new Set(),
): string | null {
  return eventsByDistance(events, dayToken, skipEventKeys)[0]?.token ?? null;
}

// Which schedules to load next when looking for the closest day with matches. An event can't
// have a match nearer than its own dates, so once a loaded match is at least as near as
// `withinDays`, nothing further out can beat it and the search is over.
export function nearestUnloadedEventKeys(
  events: DatedEvent[],
  dayToken: string,
  loadedEventKeys: ReadonlySet<string>,
  limit: number,
  withinDays = Number.POSITIVE_INFINITY,
): string[] {
  return eventsByDistance(events, dayToken, loadedEventKeys)
    .filter((row) => row.distance < withinDays)
    .slice(0, limit)
    .map((row) => row.key);
}

export type UpcomingEvent = { event: EventSearchItem; startToken: string };

// What's next on the calendar after a day, soonest first.
export function upcomingEvents(events: EventSearchItem[], dayToken: string, limit: number): UpcomingEvent[] {
  return events
    .map((event) => ({ event, startToken: String(event.start_date || '').slice(0, 10) }))
    .filter((row) => dateTokenDayNumber(row.startToken) !== null && row.startToken > dayToken)
    .sort((a, b) => a.startToken.localeCompare(b.startToken) || a.event.name.localeCompare(b.event.name))
    .slice(0, limit);
}

function localDayStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// The closest other day that has a match we have actually loaded. Preferred
// over event dates because an event on the calendar can still have no match
// list (off-season events usually don't), and a jump button that lands on
// another empty day is worse than none.
export function nearestLoadedMatchDayMs(
  matches: Pick<EventScheduleItem, 'scheduled_time' | 'predicted_time' | 'actual_time'>[],
  dayMs: number,
): number | null {
  const target = localDayStart(dayMs);
  let best: { day: number; distance: number } | null = null;
  for (const match of matches) {
    const startSec = matchStartTime(match);
    if (!startSec) continue;
    const day = localDayStart(startSec * 1000);
    if (day === target) continue;
    const distance = Math.abs(day - target);
    if (!best || distance < best.distance || (distance === best.distance && day > best.day)) {
      best = { day, distance };
    }
  }
  return best ? best.day : null;
}

// The jump button's day: the closer of a day with loaded matches and a day with an event
// on the calendar. Loaded matches win ties (an off-season event can have no match list),
// but not when they're further away: with yesterday's events on the calendar and a
// September schedule in memory, Home pointed a month back (2026-10-19).
export function closerDay(
  loadedMatchDayMs: number | null,
  calendarDayMs: number | null,
  selectedDayMs: number,
): { ms: number; hasMatches: boolean } | null {
  if (loadedMatchDayMs === null && calendarDayMs === null) return null;
  if (calendarDayMs === null) return { ms: loadedMatchDayMs as number, hasMatches: true };
  if (loadedMatchDayMs === null) return { ms: calendarDayMs, hasMatches: false };
  const loadedDistance = Math.abs(loadedMatchDayMs - selectedDayMs);
  const calendarDistance = Math.abs(calendarDayMs - selectedDayMs);
  return calendarDistance < loadedDistance
    ? { ms: calendarDayMs, hasMatches: false }
    : { ms: loadedMatchDayMs, hasMatches: true };
}

// The event Home opens on: the one you were on, else the first suggested. The suggested
// list is the biggest events (and whatever is running), so a small off-season event is
// rarely in it; swapping it for another event made Home show your event for a moment
// and then replace it.
export function homeStartEvent(storedEventKey: string | null | undefined, suggestedKeys: string[]): string {
  const stored = String(storedEventKey || '').trim().toLowerCase();
  return isEventKeyShape(stored) ? stored : suggestedKeys[0] || '';
}
