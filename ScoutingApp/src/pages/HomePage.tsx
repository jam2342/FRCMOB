import { EventCalendarGrid, EventCalendarModal } from './EventCalendarView';
import { useCalendarExpansion, useEventCalendar } from './useEventCalendar';
import { mergeEventLists } from '../utils/mergeEventLists';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  getEventLiveStream,
  getEventRankings,
  getEventSchedule,
  getEventSchedules,
} from '../api';
import type {
  EventLiveStreamResponse,
  EventRankingsResponse,
  EventScheduleItem,
  EventSearchItem,
} from '../api';
import {
  asRecord,
  buildMatchCenterPath,
  CURRENT_SEASON_YEAR,
  FALLBACK_SEASON_YEAR,
  isTransientAbortLikeError,
  liveTimerLabel, matchStartTime,
  parseNumber,
  relativeFromTimestamp,
} from './centerUtils';
import {
  buildHomeFilterCounts,
  filterHomeWindowMatches,
  hasSomethingToShow,
  homeStartEvent,
  closerDay,
  nearestEventDayToken,
  nearestLoadedMatchDayMs,
  nearestUnloadedEventKeys,
  previewHomeMatches,
  pickMobileHomeAutoEventKey,
  resolveHomeMatchState,
  selectHomeDayMatches,
  sortHomeFeedMatches,
  upcomingEvents,
  type HomeFilter,
} from './homeFeed';
import {
  writeCenterContext,
  readStoredCenterContext,
} from '../layout/centerContext';
import { CheckCircleIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ClockIcon, LiveDotIcon } from '../components/ui/Icons';
import { SkeletonBlock } from '../components/ui/SkeletonBlock';
import { EmptyState } from '../components/ui/EmptyState';
import { loadSeasonEventCatalog, loadSeasonSearchFallback } from '../features/events/eventCatalog';
import { useLiveRefreshSetting } from '../hooks/useLiveRefreshSetting';
import { useMobileLayout } from '../hooks/useMobileLayout';
import { Button, Stat } from '../components/ui/primitives';
import { usePageClock } from '../hooks/usePageClock';
import { usePageVisibility } from '../hooks/usePageVisibility';
import { useSingleFlightPolling, type SingleFlightPollReason } from '../hooks/useSingleFlightPolling';
import { HomeEventInfo, type HomeRankingRow } from './HomeEventInfo';
import { HomeMatchRow } from './HomeMatchRow';
import { navigateWithTransition } from '../utils/viewTransition';
import { AwayBanner } from '../features/awaySummary/AwayBanner';
import { markSeen, readLastSeen, summarizeAway, type AwaySummary } from '../features/awaySummary/awaySummary';
import awayStyles from '../features/awaySummary/Away.module.css';
import styles from './HomePage.module.css';
import { readMyTeamKey } from '../features/workspace/myTeam';
import { type EventDateRange, normalizeDateRange, matchesCalendarDisplayYear, shiftMonthToken } from './eventCalendar';
import { storageGet, storageSet } from '../platform/safeStorage';
import { MISSING } from '../utils/formatValue';
import { SegmentedTabs } from '../components/ui/SegmentedTabs';

const HOME_EVENT_VIEW_PREFS_STORAGE = 'scouting_home_event_view_prefs_v1';
const HOME_MOBILE_AUTO_EVENT_GUARD_STORAGE = 'scouting_home_mobile_auto_event_guard_v1';

type HomeEventSchedule = {
  event_name: string | null;
  matches: EventScheduleItem[];
};

type HomeFeedSection = {
  event_key: string;
  event_name: string;
  location: string;
  matches: EventScheduleItem[];
  total_filtered_matches: number;
  total_matches: number;
};

type HomeEventViewPrefs = {
  activeFilter?: HomeFilter;
};

type HomeMobileAutoEventGuard = {
  dayToken: string;
};

const HOME_EVENT_SUGGEST_LIMIT = 120;
const HOME_EVENT_PRELOAD_LIMIT = 48;
const HOME_EVENT_INITIAL_PRELOAD_LIMIT = 6;
// Most events running on one day; a busy Saturday has a few dozen worldwide.
const HOME_EVENT_DAY_FETCH_LIMIT = 24;
const HOME_EVENT_REFRESH_LIMIT = 4;
const HOME_EVENT_LIVE_REFRESH_LIMIT = 3;
const HOME_MIN_SUGGESTED_EVENT_TARGET = 24;
const HOME_TRENDING_TEAM_COUNT_FETCH_LIMIT = 12;
const HOME_CALENDAR_EVENT_LIMIT = 700;
const HOME_CALENDAR_DISPLAY_YEAR = new Date().getUTCFullYear();
const HOME_ONE_DAY_MS = 24 * 60 * 60 * 1000;
// Matches an event shows before "Show all", when it shares the page.
const HOME_EVENT_PREVIEW_MATCHES = 6;
// Schedules loaded per step while looking for the closest day with matches.
const HOME_NEAREST_DAY_BATCH = 6;
const HOME_COMING_UP_LIMIT = 4;

function stillPlaying(matches: EventScheduleItem[], nowMs: number): boolean {
  return matches.some((match) => ['live', 'upcoming'].includes(resolveHomeMatchState(match, nowMs)));
}

function normalizeEventKey(eventKey: string): string {
  return eventKey.trim().toLowerCase();
}


function readHomeEventViewPrefs(): Record<string, HomeEventViewPrefs> {
  try {
    const raw = storageGet(HOME_EVENT_VIEW_PREFS_STORAGE);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, HomeEventViewPrefs>;
  } catch {
    return {};
  }
}

function writeHomeEventViewPrefs(next: Record<string, HomeEventViewPrefs>) {
  storageSet(HOME_EVENT_VIEW_PREFS_STORAGE, JSON.stringify(next));
}

function readHomeMobileAutoEventGuard(): HomeMobileAutoEventGuard | null {
  try {
    const raw = window.sessionStorage.getItem(HOME_MOBILE_AUTO_EVENT_GUARD_STORAGE);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const dayToken = typeof parsed.dayToken === 'string' ? parsed.dayToken.trim() : '';
    if (!dayToken) return null;
    return { dayToken };
  } catch {
    return null;
  }
}

function writeHomeMobileAutoEventGuard(dayToken: string) {
  try {
    window.sessionStorage.setItem(
      HOME_MOBILE_AUTO_EVENT_GUARD_STORAGE,
      JSON.stringify({ dayToken } satisfies HomeMobileAutoEventGuard),
    );
  } catch {
    // Ignore storage failures on restricted browsers.
  }
}

function eventLocationLabel(event: EventSearchItem): string {
  const location = [event.city, event.state_prov, event.country]
    .map((value) => (value || '').trim())
    .filter((value) => Boolean(value));
  if (location.length > 0) return location.join(', ');
  return '';
}

function homeFilterLabel(filter: HomeFilter): string {
  if (filter === 'all') return 'All';
  if (filter === 'live') return 'Live';
  if (filter === 'upcoming') return 'Upcoming';
  return 'Final';
}

function parseEventDateToken(value: string | null | undefined): string | null {
  if (!value || typeof value !== 'string') return null;
  const token = value.trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(token) ? token : null;
}

function dayFromParam(value: string | null): number | null {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const ms = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function localDateTokenFromMs(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function eventRunsOnDateToken(event: EventSearchItem | undefined, targetToken: string): boolean {
  const startToken = parseEventDateToken(event?.start_date ?? null);
  const endToken = parseEventDateToken(event?.end_date ?? null) ?? startToken;
  const first = startToken ?? endToken;
  const last = endToken ?? startToken;
  if (!first || !last) return false;
  const low = first <= last ? first : last;
  const high = first <= last ? last : first;
  return targetToken >= low && targetToken <= high;
}



// The longest Home looks for a nearby day's matches before showing today as empty.
const AUTO_DAY_WAIT_MS = 4000;

function startOfLocalDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function shiftLocalDay(ms: number, deltaDays: number): number {
  const d = new Date(startOfLocalDay(ms));
  d.setDate(d.getDate() + deltaDays);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function toLocalDateInputValue(ms: number): string {
  const d = new Date(ms);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function fromLocalDateInputValue(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((value || '').trim());
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (!Number.isFinite(date.getTime())) return null;
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function fromDateTokenToLocalDayMs(token: string): number | null {
  return fromLocalDateInputValue(token);
}

function homeDayHeading(dayMs: number, nowMs: number): string {
  const dayStart = startOfLocalDay(dayMs);
  const nowStart = startOfLocalDay(nowMs);
  const offset = Math.round((dayStart - nowStart) / HOME_ONE_DAY_MS);
  if (offset === 0) return 'Today';
  if (offset === 1) return 'Tomorrow';
  if (offset === -1) return 'Yesterday';
  return shortDate(dayMs, nowMs);
}

function shortDate(dayMs: number, nowMs: number): string {
  const day = new Date(dayMs);
  const sameYear = day.getFullYear() === new Date(nowMs).getFullYear();
  return day.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

function eventDates(event: EventSearchItem): string {
  const start = fromDateTokenToLocalDayMs(parseEventDateToken(event.start_date) ?? '');
  const end = fromDateTokenToLocalDayMs(parseEventDateToken(event.end_date) ?? '');
  if (start === null) return 'Date TBD';
  const format = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
  return end !== null && end > start ? format.formatRange(start, end) : format.format(start);
}

// What Home last showed, for this session: coming back to the tab paints it at once and
// refreshes quietly, instead of "Loading matches" for half a second over data it just had.
const HOME_SNAPSHOT_MAX_AGE_MS = 10 * 60_000;
let homeSnapshot: { at: number; events: EventSearchItem[]; calendar: EventSearchItem[]; schedules: Record<string, HomeEventSchedule> } | null = null;

function freshHomeSnapshot() {
  return homeSnapshot && Date.now() - homeSnapshot.at < HOME_SNAPSHOT_MAX_AGE_MS ? homeSnapshot : null;
}

export function HomePage() {
  const navigate = useNavigate();
  const pageVisible = usePageVisibility();
  const isMobileLayout = useMobileLayout();
  const nowMs = usePageClock(pageVisible);
  const liveRefreshSec = useLiveRefreshSetting();

  const [suggestedEvents, setSuggestedEvents] = useState<EventSearchItem[]>(() => freshHomeSnapshot()?.events ?? []);
  const [calendarSeasonEvents, setCalendarSeasonEvents] = useState<EventSearchItem[]>(() => freshHomeSnapshot()?.calendar ?? []);
  const [calendarLoaded, setCalendarLoaded] = useState(() => (freshHomeSnapshot()?.calendar.length ?? 0) > 0);
  const [selectedEventKey, setSelectedEventKey] = useState(() =>
    readStoredCenterContext().eventKey,
  );
  const [scheduleByEvent, setScheduleByEvent] = useState<Record<string, HomeEventSchedule>>(() => freshHomeSnapshot()?.schedules ?? {});
  const [selectedEventRankings, setSelectedEventRankings] = useState<EventRankingsResponse | null>(null);
  const [selectedEventStream, setSelectedEventStream] = useState<EventLiveStreamResponse | null>(null);

  const [activeFilter, setActiveFilter] = useState<HomeFilter>('all');
  // Starts true: the first paint happens before the load effect runs, and
  // false here showed "No matches scheduled" for a frame on every open.
  const [loadingHome, setLoadingHome] = useState(() => !freshHomeSnapshot());
  const [homeReloadToken, setHomeReloadToken] = useState(0);
  // Which event the rankings and stream in state belong to.
  const [loadedInfoEventKey, setLoadedInfoEventKey] = useState('');
  const [errorText, setErrorText] = useState('');
  // Rankings and the stream link are extras on top of the schedule. When TBA
  // hiccups on them, say so quietly; the matches themselves still loaded.
  const [contextErrorText, setContextErrorText] = useState('');
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  // The day picked is kept in the address (?day=2026-05-02), so Back from a match lands on it
  // again; the Home tab (plain /home) is today.
  const [searchParams, setSearchParams] = useSearchParams();
  const [selectedDayMs, setSelectedDayMs] = useState(() => dayFromParam(searchParams.get('day')) ?? startOfLocalDay(Date.now()));
  // On a day with no matches (most of the year) Home opens on the closest day that has some, so
  // the first screen is results rather than an empty state. Once, from today, and only when the
  // link didn't name a day. `to` is the day it moved to, kept out of the URL so a reload looks
  // at today again.
  const [autoDay, setAutoDay] = useState<{ settled: boolean; to: number | null }>(() => ({
    settled: dayFromParam(searchParams.get('day')) !== null,
    to: null,
  }));
  useEffect(() => {
    const token = selectedDayMs === startOfLocalDay(Date.now()) || selectedDayMs === autoDay.to
      ? null
      : localDateTokenFromMs(selectedDayMs);
    if ((searchParams.get('day') || null) === token) return;
    const next = new URLSearchParams(searchParams);
    if (token) next.set('day', token);
    else next.delete('day');
    setSearchParams(next, { replace: true });
  }, [autoDay.to, searchParams, selectedDayMs, setSearchParams]);
  // Events showing every match rather than their first few.
  const [expandedEvents, setExpandedEvents] = useState<ReadonlySet<string>>(() => new Set());
  // The event whose rankings and stream were asked for; otherwise the page picks one below.
  const [infoEventKey, setInfoEventKey] = useState('');
  useEffect(() => {
    setExpandedEvents(new Set());
    setInfoEventKey('');
  }, [selectedDayMs]);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [mobileDrawerClosing, setMobileDrawerClosing] = useState(false);
  const [mobileCalendarOpen, setMobileCalendarOpen] = useState(false);
  const [mobileCalendarClosing, setMobileCalendarClosing] = useState(false);
  const [calendarModalOpen, setCalendarModalOpen] = useState(false);
  const infoLoadedForRef = useRef('');
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    return `${year}-${month}`;
  });
  const { expandedCalendarDays, toggleCalendarDayExpanded } = useCalendarExpansion(calendarModalOpen, calendarMonth, setCalendarModalOpen);

  useEffect(() => {
    if (isMobileLayout) return;
    setMobileDrawerOpen(false);
    setMobileCalendarOpen(false);
  }, [isMobileLayout]);

  const closeDrawer = useCallback(() => {
    setMobileDrawerClosing(true);
    setTimeout(() => { setMobileDrawerOpen(false); setMobileDrawerClosing(false); }, 200);
  }, []);

  const closeCalendarDrawer = useCallback(() => {
    setMobileCalendarClosing(true);
    setTimeout(() => { setMobileCalendarOpen(false); setMobileCalendarClosing(false); }, 200);
  }, []);


  useEffect(() => {
    if (!selectedEventKey) return;
    const prefs = readHomeEventViewPrefs();
    const eventPrefs = prefs[selectedEventKey];
    setActiveFilter(eventPrefs?.activeFilter || 'all');
  }, [selectedEventKey]);

  useEffect(() => {
    if (!selectedEventKey) return;
    const prefs = readHomeEventViewPrefs();
    const previous = prefs[selectedEventKey] || {};
    const next: HomeEventViewPrefs = {
      ...previous,
      activeFilter,
    };
    prefs[selectedEventKey] = next;
    writeHomeEventViewPrefs(prefs);
  }, [activeFilter, selectedEventKey]);

  useEffect(() => {
    let cancelled = false;

    async function run() {
      if (!freshHomeSnapshot()) setLoadingHome(true);
      setErrorText('');
      try {
        const events = await loadSeasonEventCatalog({
          preferredYear: CURRENT_SEASON_YEAR,
          fallbackYear: FALLBACK_SEASON_YEAR,
          limit: HOME_EVENT_SUGGEST_LIMIT,
          minTarget: HOME_MIN_SUGGESTED_EVENT_TARGET,
          preferLiveNow: true,
          remoteTeamCountFetchLimit: HOME_TRENDING_TEAM_COUNT_FETCH_LIMIT,
        });
        if (cancelled) return;

        setSuggestedEvents(events);

        const normalizedEventKeys = events.map((event) => normalizeEventKey(event.event_key));
        const preferredEventKey = homeStartEvent(readStoredCenterContext().eventKey, normalizedEventKeys);

        setSelectedEventKey(preferredEventKey);

        const todayToken = localDateTokenFromMs(Date.now());
        const todayPriorityKeys = events
          .filter((event) => eventRunsOnDateToken(event, todayToken))
          .map((event) => normalizeEventKey(event.event_key));

        // Only what the page shows: the selected event and today's events. Home
        // used to pull full schedules for 48 events on every open; other days
        // are fetched when the user moves to them (see the day effect below).
        const preloadKeys = [
          preferredEventKey,
          ...todayPriorityKeys,
          ...(todayPriorityKeys.length === 0 ? normalizedEventKeys : []),
        ]
          .filter((key, idx, array) => Boolean(key) && array.indexOf(key) === idx)
          .slice(0, HOME_EVENT_DAY_FETCH_LIMIT);

        const initialPreloadKeys = preloadKeys.slice(0, HOME_EVENT_INITIAL_PRELOAD_LIMIT);
        const backgroundPreloadKeys = preloadKeys.slice(initialPreloadKeys.length);

        async function fetchSchedulesInBatches(
          eventKeys: string[],
          options?: { pushPartial?: boolean },
        ): Promise<Record<string, HomeEventSchedule>> {
          const nextScheduleMap: Record<string, HomeEventSchedule> = {};
          if (eventKeys.length === 0) return nextScheduleMap;
          // One request for the whole list (it was one per event, in waves of 8).
          const results = await getEventSchedules(eventKeys);
          if (cancelled) return nextScheduleMap;
          for (const key of eventKeys) {
            const result = results[key];
            if (result && !(result instanceof Error)) {
              nextScheduleMap[key] = { event_name: result.event_name || null, matches: result.matches || [] };
            }
          }
          if (Object.keys(nextScheduleMap).length > 0 && options?.pushPartial) {
            setScheduleByEvent((previous) => ({ ...previous, ...nextScheduleMap }));
            setLastUpdatedAt(Date.now());
          }
          return nextScheduleMap;
        }

        const initialScheduleMap = await fetchSchedulesInBatches(initialPreloadKeys);
        if (cancelled) return;
        // Merged, so events shown from the snapshot don't blink out while the rest load.
        setScheduleByEvent((previous) => ({ ...previous, ...initialScheduleMap }));
        setLastUpdatedAt(Date.now());

        if (backgroundPreloadKeys.length > 0) {
          void (async () => {
            try {
              await fetchSchedulesInBatches(backgroundPreloadKeys, { pushPartial: true });
            } catch {
              // Keep initial payload responsive; ignore background preload failures.
            }
          })();
        }
      } catch (error) {
        if (cancelled) return;
        if (isTransientAbortLikeError(error)) {
          setErrorText('');
          try {
            const fallbackEvents = await loadSeasonSearchFallback({
              preferredYear: CURRENT_SEASON_YEAR,
              fallbackYear: FALLBACK_SEASON_YEAR,
              limit: HOME_EVENT_SUGGEST_LIMIT,
            });
            if (cancelled) return;
            if (fallbackEvents.length > 0) setSuggestedEvents(fallbackEvents);
          } catch {
            // Keep what is on screen.
          }
          return;
        }
        setSuggestedEvents([]);
        setScheduleByEvent({});
        setErrorText((error as Error).message || 'Unable to load suggested events.');
      } finally {
        if (!cancelled) setLoadingHome(false);
      }
    }

    void run();
    return () => {
      cancelled = true;
    };
  }, [homeReloadToken]);

  // Nothing to show after a load (the server was down, or the connection dropped):
  // try again by itself, soon and when the phone reconnects, instead of sitting on
  // an empty day until someone thinks to press Retry.
  useEffect(() => {
    if (loadingHome || suggestedEvents.length > 0) return;
    const retry = () => setHomeReloadToken((n) => n + 1);
    const timer = window.setTimeout(retry, 20_000);
    window.addEventListener('online', retry);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', retry);
    };
  }, [loadingHome, suggestedEvents.length]);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      try {
        const events = await loadSeasonSearchFallback({
          preferredYear: CURRENT_SEASON_YEAR,
          fallbackYear: FALLBACK_SEASON_YEAR,
          limit: HOME_CALENDAR_EVENT_LIMIT,
        });
        if (cancelled) return;
        setCalendarSeasonEvents(events);
      } catch {
        if (cancelled) return;
        setCalendarSeasonEvents([]);
      } finally {
        if (!cancelled) setCalendarLoaded(true);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, []);

  // The event you have open across the app. Home only changes it when you pick one here.
  useEffect(() => {
    if (selectedEventKey) writeCenterContext({ eventKey: selectedEventKey, sourcePath: '/home' });
  }, [selectedEventKey]);

  useEffect(() => {
    if (!selectedEventKey || scheduleByEvent[selectedEventKey]) return;

    let cancelled = false;

    async function run() {
      try {
        const payload = await getEventSchedule(selectedEventKey, false);
        if (cancelled) return;
        setScheduleByEvent((prev) => ({
          ...prev,
          [selectedEventKey]: {
            event_name: payload.event_name || null,
            matches: payload.matches || [],
          },
        }));
        setLastUpdatedAt(Date.now());
      } catch {
        if (cancelled) return;
      }
    }

    void run();
    return () => {
      cancelled = true;
    };
  }, [scheduleByEvent, selectedEventKey]);

  // Suggested events are the biggest ones and whatever is running; the calendar has them all. Home
  // used the first list alone, so a day with only small events read "Nothing is scheduled".
  const knownEvents = useMemo(() => mergeEventLists(suggestedEvents, calendarSeasonEvents), [calendarSeasonEvents, suggestedEvents]);
  const eventByKey = useMemo(() => {
    const lookup: Record<string, EventSearchItem> = {};
    for (const event of knownEvents) {
      lookup[normalizeEventKey(event.event_key)] = event;
    }
    return lookup;
  }, [knownEvents]);

  // Moving to another day loads just that day's events, once.
  const dayFetchRequestedRef = useRef<Set<string>>(new Set());
  // Events whose schedule failed to download. Kept apart from a real empty schedule, so bad
  // Wi-Fi reads as "couldn't load", not "nothing is scheduled".
  const [failedScheduleKeys, setFailedScheduleKeys] = useState<string[]>([]);
  const homeMountedRef = useRef(true);
  useEffect(() => {
    homeMountedRef.current = true;
    return () => {
      homeMountedRef.current = false;
    };
  }, []);
  // Not cancelled when schedules arrive (that re-runs the effects below); only on unmount.
  const loadSchedules = useCallback(async (keys: string[]) => {
    keys.forEach((key) => dayFetchRequestedRef.current.add(key));
    const results = await getEventSchedules(keys);
    if (!homeMountedRef.current) return;
    const failed = keys.filter((key) => !results[key] || results[key] instanceof Error);
    const loaded = keys.filter((key) => results[key] && !(results[key] instanceof Error));
    setFailedScheduleKeys((previous) => {
      const next = previous.filter((key) => !loaded.includes(key));
      failed.forEach((key) => { if (!next.includes(key)) next.push(key); });
      return next.length === previous.length && next.every((key, i) => key === previous[i]) ? previous : next;
    });
    setScheduleByEvent((previous) => {
      const next = { ...previous };
      for (const key of keys) {
        const result = results[key];
        // A failed fetch still settles the event, so the day stops reading "loading".
        next[key] = result && !(result instanceof Error)
          ? { event_name: result.event_name || null, matches: result.matches || [] }
          : previous[key] || { event_name: null, matches: [] };
      }
      return next;
    });
    setLastUpdatedAt(Date.now());
  }, []);
  useEffect(() => {
    if (suggestedEvents.length === 0) return;
    const dayToken = localDateTokenFromMs(selectedDayMs);
    const missing = knownEvents
      .filter((event) => eventRunsOnDateToken(event, dayToken))
      .map((event) => normalizeEventKey(event.event_key))
      .filter((key) => key && !scheduleByEvent[key] && !dayFetchRequestedRef.current.has(key))
      .slice(0, HOME_EVENT_DAY_FETCH_LIMIT);
    if (missing.length > 0) void loadSchedules(missing);
  }, [knownEvents, loadSchedules, scheduleByEvent, selectedDayMs, suggestedEvents.length]);

  const feedEventKeys = useMemo(
    () => [selectedEventKey, ...knownEvents.map((event) => normalizeEventKey(event.event_key)), ...Object.keys(scheduleByEvent)]
      .filter((key, idx, array) => Boolean(key) && array.indexOf(key) === idx)
      .filter((key) => selectHomeDayMatches(scheduleByEvent[key]?.matches || [], selectedDayMs).length > 0)
      .slice(0, HOME_EVENT_PRELOAD_LIMIT),
    [knownEvents, scheduleByEvent, selectedDayMs, selectedEventKey],
  );

  const scheduleRefreshKeys = useMemo(() => {
    return [selectedEventKey, ...feedEventKeys]
      .filter((key, idx, arr) => Boolean(key) && arr.indexOf(key) === idx)
      .slice(0, HOME_EVENT_REFRESH_LIMIT);
  }, [feedEventKeys, selectedEventKey]);

  const hasLiveMatchesInRefreshWindow = useMemo(() => {
    return scheduleRefreshKeys.some((eventKey) => {
      const matches = scheduleByEvent[eventKey]?.matches || [];
      return matches.some((match) => resolveHomeMatchState(match, nowMs) === 'live');
    });
  }, [nowMs, scheduleByEvent, scheduleRefreshKeys]);

  const effectiveSchedulePollSec = hasLiveMatchesInRefreshWindow ? 5 : Math.max(10, liveRefreshSec);

  const refreshSchedules = useCallback(async (reason: SingleFlightPollReason): Promise<boolean> => {
    if (scheduleRefreshKeys.length === 0) return true;
    const shouldBypassLiveCache = reason === 'poll' && hasLiveMatchesInRefreshWindow;
    // The 5 s live poll only re-reads events that are actually live (plus the
    // selected one), not every event on the page.
    const refreshTargetKeys = shouldBypassLiveCache
      ? scheduleRefreshKeys
          .filter(
            (eventKey) =>
              eventKey === selectedEventKey ||
              (scheduleByEvent[eventKey]?.matches || []).some((match) => resolveHomeMatchState(match, Date.now()) === 'live'),
          )
          .slice(0, HOME_EVENT_LIVE_REFRESH_LIMIT)
      : scheduleRefreshKeys;
    if (refreshTargetKeys.length === 0) return true;
    const requestOptions = shouldBypassLiveCache
      ? { bypassCache: true, cacheTtlMs: 0, staleWhileRevalidateMs: 0 }
      : undefined;
    const results = await Promise.allSettled(
      refreshTargetKeys.map((eventKey) => getEventSchedule(eventKey, false, undefined, requestOptions)),
    );
    setScheduleByEvent((prev) => {
      const next = { ...prev };
      results.forEach((result, idx) => {
        const eventKey = refreshTargetKeys[idx];
        if (!eventKey || result.status !== 'fulfilled') return;
        next[eventKey] = {
          event_name: result.value.event_name || null,
          matches: result.value.matches || [],
        };
      });
      return next;
    });
    setLastUpdatedAt(Date.now());
    return true;
  }, [hasLiveMatchesInRefreshWindow, scheduleByEvent, scheduleRefreshKeys, selectedEventKey]);

  useSingleFlightPolling({
    enabled: scheduleRefreshKeys.length > 0,
    visible: pageVisible,
    intervalMs: effectiveSchedulePollSec * 1000,
    run: refreshSchedules,
    backoffMultiplier: 1.5,
    minBackoffMs: effectiveSchedulePollSec * 1000,
    maxBackoffMs: 60000,
  });

  // "While you were away": results on today's schedule that came in since you last looked.
  // Home records the time you leave (hide the app, leave the page); coming back compares to it.
  const awayLastSeenRef = useRef<number | null>(readLastSeen());
  const [awayChecked, setAwayChecked] = useState(false);
  const [awaySummary, setAwaySummary] = useState<AwaySummary | null>(null);
  const [awayNewKeys, setAwayNewKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [awayFlash, setAwayFlash] = useState(0);
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        markSeen();
        return;
      }
      awayLastSeenRef.current = readLastSeen();
      setAwayChecked(false);
    };
    const onLeave = () => markSeen();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onLeave);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onLeave);
      markSeen();
    };
  }, []);
  const viewingToday = selectedDayMs === startOfLocalDay(nowMs);
  const todaysMatches = useMemo(
    () => (viewingToday ? Object.values(scheduleByEvent).flatMap((schedule) => selectHomeDayMatches(schedule.matches, selectedDayMs)) : []),
    [scheduleByEvent, selectedDayMs, viewingToday],
  );
  useEffect(() => {
    if (awayChecked || todaysMatches.length === 0) return;
    setAwayChecked(true);
    const summary = summarizeAway(todaysMatches, awayLastSeenRef.current, Date.now(), readMyTeamKey());
    setAwaySummary(summary);
    setAwayNewKeys(new Set(summary?.newMatchKeys ?? []));
  }, [awayChecked, todaysMatches]);
  const showAwayResults = () => {
    const first = awaySummary?.newMatchKeys[0];
    setAwaySummary(null);
    setAwayFlash((count) => count + 1);
    markSeen();
    if (!first) return;
    // It can be behind "Show all"; open its event, then scroll once the row is on the page.
    const eventKey = first.split('_')[0];
    setExpandedEvents((previous) => new Set(previous).add(eventKey));
    window.requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`[data-home-match="${CSS.escape(first)}"]`);
      const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      row?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'center' });
    });
  };
  const dismissAway = () => {
    setAwaySummary(null);
    setAwayNewKeys(new Set());
    markSeen();
  };

  const feedSections = useMemo<HomeFeedSection[]>(() => {
    return feedEventKeys
      .map((eventKey) => {
        const schedule = scheduleByEvent[eventKey];
        const allMatches = schedule?.matches || [];
        const dayMatches = selectHomeDayMatches(allMatches, selectedDayMs);
        const filtered = filterHomeWindowMatches(dayMatches, activeFilter, nowMs).filter((match) => hasSomethingToShow(match, nowMs));

        return {
          event_key: eventKey,
          event_name: schedule?.event_name || eventByKey[eventKey]?.name || eventKey,
          location: eventByKey[eventKey] ? eventLocationLabel(eventByKey[eventKey]) : '',
          matches: sortHomeFeedMatches(filtered, nowMs),
          total_filtered_matches: filtered.length,
          total_matches: dayMatches.length,
        };
      })
      .filter((section) => {
        if (activeFilter === 'all') return section.total_matches > 0;
        return section.total_filtered_matches > 0;
      })
      // Your event first, then events still playing. Sorting on "live right now" made eight
      // divisions swap places every time a match started or ended.
      .sort((a, b) => Number(b.event_key === selectedEventKey) - Number(a.event_key === selectedEventKey)
        || Number(stillPlaying(b.matches, nowMs)) - Number(stillPlaying(a.matches, nowMs)));
  }, [activeFilter, eventByKey, feedEventKeys, nowMs, scheduleByEvent, selectedDayMs, selectedEventKey]);

  const filterCounts = useMemo(() => {
    return buildHomeFilterCounts(feedEventKeys, scheduleByEvent, nowMs, { dayMs: selectedDayMs });
  }, [feedEventKeys, nowMs, scheduleByEvent, selectedDayMs]);

  // Filters only help when the day mixes kinds of match. A finished day read "All 70 · Live 0 ·
  // Upcoming 0 · Final 70": two tabs that showed nothing and two that showed the same list.
  const showHomeFilters = activeFilter !== 'all'
    || (['live', 'upcoming', 'completed'] as const).filter((key) => filterCounts[key] > 0).length > 1;

  const todayDateToken = useMemo(() => localDateTokenFromMs(nowMs), [nowMs]);

  const selectHomeEventKey = useCallback((eventKey: string, options?: { manual?: boolean }) => {
    const normalized = normalizeEventKey(eventKey || '');
    if (!normalized) return;
    if (options?.manual && isMobileLayout) {
      writeHomeMobileAutoEventGuard(todayDateToken);
    }
    setSelectedEventKey(normalized);
  }, [isMobileLayout, todayDateToken]);

  const mobileAutoOpenEventKey = useMemo(
    () => pickMobileHomeAutoEventKey(suggestedEvents, scheduleByEvent, nowMs),
    [nowMs, scheduleByEvent, suggestedEvents],
  );

  const todaysEvents = useMemo(() => knownEvents.filter((event) => eventRunsOnDateToken(event, todayDateToken)), [knownEvents, todayDateToken]);
  // On today, but with no match list to show: they'd be missing from the page altogether.
  const todaysUnscheduledEvents = useMemo(
    () => todaysEvents.filter((event) => scheduleByEvent[normalizeEventKey(event.event_key)]?.matches.length === 0),
    [scheduleByEvent, todaysEvents],
  );
  const comingUp = useMemo(
    () => (todaysEvents.length === 0 ? upcomingEvents(knownEvents, todayDateToken, HOME_COMING_UP_LIMIT).map((row) => row.event) : []),
    [knownEvents, todayDateToken, todaysEvents.length],
  );

  useEffect(() => {
    if (!isMobileLayout) return;

    const guard = readHomeMobileAutoEventGuard();
    if (guard?.dayToken === todayDateToken) return;

    const selectedSchedule = selectedEventKey ? scheduleByEvent[selectedEventKey]?.matches || [] : [];
    const selectedHasTodayMatches = selectedEventKey
      ? selectHomeDayMatches(selectedSchedule, nowMs).length > 0
      : false;
    const selectedRunsTodayByDate = selectedEventKey
      ? eventRunsOnDateToken(eventByKey[selectedEventKey], todayDateToken)
      : false;

    if (selectedEventKey && (selectedRunsTodayByDate || selectedHasTodayMatches)) {
      writeHomeMobileAutoEventGuard(todayDateToken);
      return;
    }

    if (!mobileAutoOpenEventKey) return;

    setSelectedEventKey(mobileAutoOpenEventKey);
    writeHomeMobileAutoEventGuard(todayDateToken);
  }, [
    eventByKey,
    isMobileLayout,
    mobileAutoOpenEventKey,
    nowMs,
    scheduleByEvent,
    selectedEventKey,
    todayDateToken,
  ]);

  const scheduleDateRangeByEvent = useMemo(() => {
    const next: Record<string, EventDateRange> = {};
    for (const [eventKey, schedule] of Object.entries(scheduleByEvent)) {
      const matches = schedule?.matches || [];
      let minSec: number | null = null;
      let maxSec: number | null = null;
      for (const match of matches) {
        const sec = typeof match.scheduled_time === 'number' && match.scheduled_time > 0
          ? match.scheduled_time
          : null;
        if (sec === null) continue;
        if (minSec === null || sec < minSec) minSec = sec;
        if (maxSec === null || sec > maxSec) maxSec = sec;
      }
      if (minSec === null && maxSec === null) continue;
      const startDate = minSec !== null ? new Date(minSec * 1000) : null;
      const endDate = maxSec !== null ? new Date(maxSec * 1000) : startDate;
      const startMs = startDate
        ? Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate())
        : null;
      const endMs = endDate
        ? Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate())
        : startMs;
      next[normalizeEventKey(eventKey)] = normalizeDateRange({ startMs, endMs });
    }
    return next;
  }, [scheduleByEvent]);

  const calendarSourceEvents = useMemo(
    () =>
      knownEvents.filter((event) => {
        const key = normalizeEventKey(event.event_key);
        return matchesCalendarDisplayYear(event, HOME_CALENDAR_DISPLAY_YEAR, scheduleDateRangeByEvent[key]);
      }),
    [knownEvents, scheduleDateRangeByEvent],
  );

  const { modalDayEvents, modalGridDays, visibleCalendarEvents, dateTbaCalendarEvents, calendarMonthLabel } = useEventCalendar(calendarSourceEvents, calendarMonth, scheduleDateRangeByEvent);

  const hasAnySelectedDayMatches = useMemo(() => {
    return feedEventKeys.some((eventKey) => {
      const matches = scheduleByEvent[eventKey]?.matches || [];
      return selectHomeDayMatches(matches, selectedDayMs).length > 0;
    });
  }, [feedEventKeys, scheduleByEvent, selectedDayMs]);

  const selectedDayHeadingLabel = useMemo(
    () => homeDayHeading(selectedDayMs, nowMs),
    [nowMs, selectedDayMs],
  );
  // Schedules for the selected day arrive a few seconds after the page. Until they
  // do, "No matches scheduled" was a false statement, not an empty state.
  const selectedDayFailedKeys = useMemo(() => {
    const dayToken = localDateTokenFromMs(selectedDayMs);
    return knownEvents
      .filter((event) => eventRunsOnDateToken(event, dayToken))
      .map((event) => normalizeEventKey(event.event_key))
      .filter((key) => failedScheduleKeys.includes(key));
  }, [failedScheduleKeys, knownEvents, selectedDayMs]);

  function retryFailedSchedules() {
    const keys = selectedDayFailedKeys;
    keys.forEach((key) => dayFetchRequestedRef.current.delete(key));
    setFailedScheduleKeys((previous) => previous.filter((key) => !keys.includes(key)));
    setScheduleByEvent((previous) => {
      const next = { ...previous };
      keys.forEach((key) => { delete next[key]; });
      return next;
    });
  }

  // The day's schedules failed while the rest of Home loaded (browsing another day during
  // an outage): retry them by itself too, like the whole page above, instead of waiting
  // for a tap on Try again.
  const retryFailedSchedulesRef = useRef(retryFailedSchedules);
  retryFailedSchedulesRef.current = retryFailedSchedules;
  const failedDayKey = selectedDayFailedKeys.join(',');
  useEffect(() => {
    if (!failedDayKey) return;
    const retry = () => retryFailedSchedulesRef.current();
    const timer = window.setTimeout(retry, 20_000);
    window.addEventListener('online', retry);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', retry);
    };
  }, [failedDayKey]);

  useEffect(() => {
    if (suggestedEvents.length > 0) homeSnapshot = { at: Date.now(), events: suggestedEvents, calendar: calendarSeasonEvents, schedules: scheduleByEvent };
  }, [calendarSeasonEvents, scheduleByEvent, suggestedEvents]);

  const selectedDaySchedulesPending = useMemo(() => {
    if (loadingHome) return true;
    const dayToken = localDateTokenFromMs(selectedDayMs);
    return knownEvents
      .filter((event) => eventRunsOnDateToken(event, dayToken))
      .slice(0, HOME_EVENT_DAY_FETCH_LIMIT)
      .some((event) => !scheduleByEvent[normalizeEventKey(event.event_key)]);
  }, [knownEvents, loadingHome, scheduleByEvent, selectedDayMs]);

  const loadedEventKeys = useMemo(() => new Set(Object.keys(scheduleByEvent)), [scheduleByEvent]);
  const nearestLoadedDayMs = useMemo(
    () => nearestLoadedMatchDayMs(Object.values(scheduleByEvent).flatMap((schedule) => schedule?.matches || []), selectedDayMs),
    [scheduleByEvent, selectedDayMs],
  );
  const nearestEventDay = useMemo((): { ms: number; hasMatches: boolean } | null => {
    const token = nearestEventDayToken(knownEvents, localDateTokenFromMs(selectedDayMs), loadedEventKeys);
    return closerDay(nearestLoadedDayMs, token ? fromDateTokenToLocalDayMs(token) : null, selectedDayMs);
  }, [knownEvents, loadedEventKeys, nearestLoadedDayMs, selectedDayMs]);

  useEffect(() => {
    if (autoDay.settled) return;
    if (selectedDayMs !== startOfLocalDay(Date.now())) {
      setAutoDay({ settled: true, to: null });
      return;
    }
    if (errorText || selectedDaySchedulesPending || selectedDayFailedKeys.length > 0) return;
    if (hasAnySelectedDayMatches) {
      setAutoDay({ settled: true, to: null });
      return;
    }
    if (!calendarLoaded) return;
    // The calendar only says when events run, not whether they published any matches (small
    // off-season ones often don't), so load the nearest schedules until a loaded match is at
    // least as near as anything still unknown.
    const withinDays = nearestLoadedDayMs === null ? undefined : Math.round(Math.abs(nearestLoadedDayMs - selectedDayMs) / HOME_ONE_DAY_MS);
    const next = nearestUnloadedEventKeys(knownEvents, localDateTokenFromMs(selectedDayMs), loadedEventKeys, HOME_NEAREST_DAY_BATCH, withinDays);
    if (next.length > 0) {
      const unasked = next.filter((key) => !dayFetchRequestedRef.current.has(key));
      if (unasked.length > 0) void loadSchedules(unasked);
      return;
    }
    setAutoDay({ settled: true, to: nearestLoadedDayMs });
    if (nearestLoadedDayMs !== null) setSelectedDayMs(nearestLoadedDayMs);
  }, [autoDay.settled, calendarLoaded, errorText, hasAnySelectedDayMatches, knownEvents, loadSchedules, loadedEventKeys, nearestLoadedDayMs, selectedDayFailedKeys.length, selectedDayMs, selectedDaySchedulesPending]);
  // ...but not forever: on a slow connection today's empty state stands, with a button to that day.
  useEffect(() => {
    if (autoDay.settled || selectedDaySchedulesPending) return undefined;
    const timer = window.setTimeout(() => setAutoDay((current) => (current.settled ? current : { settled: true, to: null })), AUTO_DAY_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [autoDay.settled, selectedDaySchedulesPending]);

  // Rankings and the stream are for an event you can see on the page: the one asked for, else the
  // one you have open if it's on this day, else the first listed. They used to stay on your last
  // event while the page showed another's matches. Empty until the day is settled, so the panel
  // doesn't load one event and swap to another.
  const daySettled = hasAnySelectedDayMatches || (!selectedDaySchedulesPending && autoDay.settled);
  const shownInfoEventKey = infoEventKey
    || (!daySettled ? '' : feedSections.some((section) => section.event_key === selectedEventKey) ? selectedEventKey : feedSections[0]?.event_key || selectedEventKey);
  const infoEventName = scheduleByEvent[shownInfoEventKey]?.event_name || eventByKey[shownInfoEventKey]?.name || shownInfoEventKey;
  const infoEventEnd = parseEventDateToken(eventByKey[shownInfoEventKey]?.end_date);
  const infoEventFinished = infoEventEnd !== null && infoEventEnd < todayDateToken;

  const refreshEventInfo = useCallback(async (reason: SingleFlightPollReason): Promise<boolean> => {
    if (!shownInfoEventKey) return true;
    const contextChanged = infoLoadedForRef.current !== shownInfoEventKey;
    infoLoadedForRef.current = shownInfoEventKey;
    const shouldRefreshStatic = contextChanged || reason !== 'poll';

    const stale = () => infoLoadedForRef.current !== shownInfoEventKey;
    try {
      const [rankingsResult, streamResult] = await Promise.allSettled([
        shouldRefreshStatic ? getEventRankings(shownInfoEventKey) : Promise.resolve(null),
        shouldRefreshStatic ? getEventLiveStream(shownInfoEventKey) : Promise.resolve(null),
      ]);

      // Another event was asked for while this one loaded.
      if (stale()) return true;

      const errors: string[] = [];

      if (shouldRefreshStatic && rankingsResult.status === 'fulfilled' && rankingsResult.value) {
        setSelectedEventRankings(rankingsResult.value);
      } else if (shouldRefreshStatic && rankingsResult.status === 'rejected') {
        const rankingReason = rankingsResult.reason instanceof Error ? rankingsResult.reason.message : 'failed';
        if (contextChanged || !isTransientAbortLikeError(rankingsResult.reason)) {
          setSelectedEventRankings(null);
          errors.push(`Rankings: ${rankingReason}`);
        }
      }

      if (shouldRefreshStatic && streamResult.status === 'fulfilled' && streamResult.value) {
        setSelectedEventStream(streamResult.value);
      } else if (shouldRefreshStatic && streamResult.status === 'rejected') {
        const streamReason = streamResult.reason instanceof Error ? streamResult.reason.message : 'failed';
        if (contextChanged || !isTransientAbortLikeError(streamResult.reason)) {
          setSelectedEventStream(null);
          errors.push(`Live stream: ${streamReason}`);
        }
      }

      if (shouldRefreshStatic) {
        setContextErrorText(errors.join(' | '));
        setLastUpdatedAt(Date.now());
      }
      return errors.length === 0;
    } finally {
      if (shouldRefreshStatic && !stale()) setLoadedInfoEventKey(shownInfoEventKey);
    }
  }, [shownInfoEventKey]);

  const { triggerNow: reloadEventInfo } = useSingleFlightPolling({
    enabled: Boolean(shownInfoEventKey),
    visible: pageVisible,
    intervalMs: Math.max(10, liveRefreshSec) * 1000,
    run: refreshEventInfo,
    backoffMultiplier: 1.6,
    minBackoffMs: Math.max(10, liveRefreshSec) * 1000,
    maxBackoffMs: 60000,
  });
  // The poll doesn't restart when its event changes, so the panel kept the last event's rankings
  // under the new event's name until the next tick.
  useEffect(() => {
    if (shownInfoEventKey && infoLoadedForRef.current !== shownInfoEventKey) reloadEventInfo('initial');
  }, [reloadEventInfo, shownInfoEventKey]);

  const selectedDayDateLabel = useMemo(
    () => new Date(selectedDayMs).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' }),
    [selectedDayMs],
  );
  const selectedDayInputValue = useMemo(() => toLocalDateInputValue(selectedDayMs), [selectedDayMs]);

  const moveSelectedDay = useCallback((delta: number) => {
    setSelectedDayMs((prev) => shiftLocalDay(prev, delta));
  }, []);

  const openSelectedDayPicker = useCallback(() => {
    setCalendarMonth(localDateTokenFromMs(selectedDayMs).slice(0, 7));
    if (isMobileLayout) {
      setMobileDrawerOpen(false);
      setMobileCalendarOpen(true);
      return;
    }
    setCalendarModalOpen(true);
  }, [isMobileLayout, selectedDayMs]);

  const nextLiveHomeMatch = useMemo(() => {
    const candidateEventKeys = [selectedEventKey, ...feedEventKeys, ...Object.keys(scheduleByEvent)].filter(
      (key, idx, arr) => Boolean(key) && arr.indexOf(key) === idx,
    );
    const nowSec = Math.floor(nowMs / 1000);
    const scheduleSec = (match: EventScheduleItem): number | null => {
      if (typeof match.scheduled_time !== 'number' || !Number.isFinite(match.scheduled_time)) return null;
      return Math.floor(match.scheduled_time);
    };

    const sortedRowsByEvent = candidateEventKeys.map((eventKey) => {
      const rows = [...(scheduleByEvent[eventKey]?.matches || [])];
      rows.sort((a, b) => {
        const aTime = scheduleSec(a) ?? Number.MAX_SAFE_INTEGER;
        const bTime = scheduleSec(b) ?? Number.MAX_SAFE_INTEGER;
        if (aTime !== bTime) return aTime - bTime;
        return a.match_key.localeCompare(b.match_key);
      });
      return { eventKey, rows };
    });

    for (const { eventKey, rows } of sortedRowsByEvent) {
      const liveRow = rows.find((row) => resolveHomeMatchState(row, nowMs) === 'live');
      if (liveRow) return { eventKey, match: liveRow };
    }

    // Fallback: if scores are delayed, treat the most recently started unfinished match as live-like.
    for (const { eventKey, rows } of sortedRowsByEvent) {
      const delayedRow = rows
        .filter((row) => resolveHomeMatchState(row, nowMs) !== 'ended')
        .filter((row) => {
          const scheduled = scheduleSec(row);
          return scheduled !== null && scheduled <= nowSec;
        })
        .sort((a, b) => {
          const aTime = scheduleSec(a) ?? Number.MIN_SAFE_INTEGER;
          const bTime = scheduleSec(b) ?? Number.MIN_SAFE_INTEGER;
          if (aTime !== bTime) return bTime - aTime;
          return a.match_key.localeCompare(b.match_key);
        })[0];
      if (delayedRow) return { eventKey, match: delayedRow };
    }

    for (const { eventKey, rows } of sortedRowsByEvent) {
      const upcomingRow = rows.find((row) => {
        if (resolveHomeMatchState(row, nowMs) === 'ended') return false;
        const scheduled = scheduleSec(row);
        return scheduled !== null && scheduled > nowSec;
      });
      if (upcomingRow) return { eventKey, match: upcomingRow };
    }

    for (const { eventKey, rows } of sortedRowsByEvent) {
      const unresolvedRow = rows.find((row) => resolveHomeMatchState(row, nowMs) !== 'ended');
      if (unresolvedRow) return { eventKey, match: unresolvedRow };
    }

    return null;
  }, [feedEventKeys, nowMs, scheduleByEvent, selectedEventKey]);

  const nextHomeMatchHero = useMemo(() => {
    if (!nextLiveHomeMatch) return null;
    const timer = liveTimerLabel(matchStartTime(nextLiveHomeMatch.match), nowMs);
    // 'unknown' means no published start time and 'ended' means it is over.
    // Neither has a countdown, so neither gets the display step — a hero
    // reading "Pending publish" would be a label pretending to be a value.
    if (timer.state !== 'upcoming' && timer.state !== 'live') return null;
    const eventName =
      scheduleByEvent[nextLiveHomeMatch.eventKey]?.event_name
      || nextLiveHomeMatch.eventKey.toUpperCase();
    return {
      label: timer.label,
      value: timer.value,
      match: nextLiveHomeMatch.match.display_name,
      event: eventName,
      live: timer.state === 'live',
      href: buildMatchCenterPath(nextLiveHomeMatch.eventKey, nextLiveHomeMatch.match.match_key),
    };
  }, [nextLiveHomeMatch, nowMs, scheduleByEvent]);


  const eventRankingRows = useMemo(() => {
    const payload = asRecord(selectedEventRankings?.rankings);
    const rows = Array.isArray(payload?.rankings) ? payload.rankings : [];

    return rows
      .map((item) => {
        const row = asRecord(item);
        if (!row) return null;
        const teamKey = typeof row.team_key === 'string' ? row.team_key.toLowerCase() : '';
        if (!teamKey) return null;
        const record = asRecord(row.record);
        const teamNumberFromRecord = parseNumber(row.team_number);
        const match = /^frc(\d+)$/i.exec(teamKey);
        const parsedFromKey = match ? Number(match[1]) : 0;

        return {
          team_key: teamKey,
          team_number: teamNumberFromRecord ?? parsedFromKey,
          nickname: typeof row.nickname === 'string' ? row.nickname : teamKey,
          rank: parseNumber(row.rank),
          record:
            record && (record.wins !== undefined || record.losses !== undefined || record.ties !== undefined)
              ? `${parseNumber(record.wins) ?? 0}-${parseNumber(record.losses) ?? 0}-${parseNumber(record.ties) ?? 0}`
              : MISSING,
        } satisfies HomeRankingRow;
      })
      .filter((row): row is HomeRankingRow => Boolean(row))
      .sort((a, b) => {
        const rankA = a.rank ?? Number.POSITIVE_INFINITY;
        const rankB = b.rank ?? Number.POSITIVE_INFINITY;
        if (rankA !== rankB) return rankA - rankB;
        return a.team_number - b.team_number;
      });
  }, [selectedEventRankings]);

  const leaderboardRows = useMemo(() => eventRankingRows.slice(0, 8), [eventRankingRows]);

  const myTeamKey = readMyTeamKey();

  // The tapped row grows into the Match Center header where the browser can animate it.
  function openMatch(eventKey: string, matchKey: string, from?: Element | null) {
    navigateWithTransition(navigate, buildMatchCenterPath(eventKey, matchKey), {
      direction: 'forward',
      morphFrom: from ?? null,
      morphName: 'match-hero',
      morphTarget: '.fm-score-hero, .mc-hero-card',
    });
  }

  function openTeamCenter(teamKey: string, eventKey: string) {
    const params = new URLSearchParams();
    params.set('team', teamKey);
    if (eventKey) params.set('event', eventKey);
    navigate(`/team-center?${params.toString()}`);
  }

  function toggleEventExpanded(eventKey: string) {
    setExpandedEvents((previous) => {
      const next = new Set(previous);
      if (!next.delete(eventKey)) next.add(eventKey);
      return next;
    });
  }

  function openEventInfo(eventKey: string) {
    setInfoEventKey(eventKey);
    if (!isMobileLayout) return;
    setMobileCalendarOpen(false);
    setMobileDrawerOpen(true);
  }

  const eventInfo = (
    <HomeEventInfo
      eventKey={shownInfoEventKey}
      finished={infoEventFinished}
      loading={!daySettled || loadedInfoEventKey !== shownInfoEventKey}
      stream={selectedEventStream}
      rankings={leaderboardRows}
      onOpenTeam={(teamKey) => openTeamCenter(teamKey, shownInfoEventKey)}
      onLeave={isMobileLayout ? () => setMobileDrawerOpen(false) : undefined}
    />
  );

  function renderEventLinks(title: string, events: EventSearchItem[]) {
    return (
      <section className={styles.eventLinks}>
        <h3>{title}</h3>
        {events.map((event) => (
          <Link key={event.event_key} className={styles.eventLink} to={`/events?event=${encodeURIComponent(event.event_key)}&tab=schedule`}>
            <strong>{event.name}</strong>
            <span>{[eventDates(event), eventLocationLabel(event)].filter(Boolean).join(', ')}</span>
            <ChevronRightIcon className="icon-inline" />
          </Link>
        ))}
      </section>
    );
  }

  const showsClosestDay = autoDay.to !== null && selectedDayMs === autoDay.to && hasAnySelectedDayMatches;
  // With one event there is nothing below it to scroll to, so it shows every match.
  const previewLimit = feedSections.length > 1 || showsClosestDay ? HOME_EVENT_PREVIEW_MATCHES : Number.POSITIVE_INFINITY;

  return (
    <div className={styles.layout}>
      <section data-tour="home-matches" className={styles.main} aria-label="Matches">
        <div className={styles.top}>
          <div data-tour="home-day" className={styles.day} role="group" aria-label="Change schedule day">
            <button type="button" className={`home-day-nav-btn ${styles.dayStep}`} onClick={() => moveSelectedDay(-1)} aria-label="Previous day" title="Previous day">
              <ChevronLeftIcon className="icon-inline" />
            </button>
            <button
              type="button"
              className={`home-day-picker-btn ${styles.dayPick}`}
              onClick={openSelectedDayPicker}
              title="Pick a day from calendar"
              aria-label={`Pick a day from calendar. Current day: ${selectedDayDateLabel}`}
            >
              <strong>{selectedDayHeadingLabel}</strong>
              {/* "Today" needs its date beside it; "Thu, Apr 30" already is one. */}
              {selectedDayHeadingLabel !== shortDate(selectedDayMs, nowMs) ? <span>{shortDate(selectedDayMs, nowMs)}</span> : null}
              <ChevronDownIcon className="icon-inline" />
            </button>
            <button type="button" className={`home-day-nav-btn ${styles.dayStep}`} onClick={() => moveSelectedDay(1)} aria-label="Next day" title="Next day">
              <ChevronRightIcon className="icon-inline" />
            </button>
            <input
              type="date"
              value={selectedDayInputValue}
              onChange={(event) => {
                const parsedDay = fromLocalDateInputValue(event.target.value);
                if (parsedDay !== null) setSelectedDayMs(parsedDay);
              }}
              className="home-day-picker-input"
              data-control="bare"
              aria-label="Select schedule day"
              tabIndex={-1}
            />
          </div>
          {!isMobileLayout && lastUpdatedAt ? <span className={styles.updated}>Updated {relativeFromTimestamp(lastUpdatedAt)}</span> : null}
        </div>

        {/* Only a match with a published start gets a countdown; tapping it opens that match. */}
        {nextHomeMatchHero ? (
          <Link
            className={`page-hero ${styles.hero} ${nextHomeMatchHero.live ? styles.heroLive : ''}`.trim()}
            to={nextHomeMatchHero.href}
            aria-label={`Open ${nextHomeMatchHero.match}, ${nextHomeMatchHero.event}. ${nextHomeMatchHero.label} ${nextHomeMatchHero.value}`}
          >
            <Stat size="display" label={nextHomeMatchHero.label} value={nextHomeMatchHero.value} tone={nextHomeMatchHero.live ? 'accent' : 'default'} />
            <span className={styles.heroMatch}>
              <strong>{nextHomeMatchHero.match}</strong>
              <span>{nextHomeMatchHero.event}</span>
            </span>
            <ChevronRightIcon className="icon-inline" />
          </Link>
        ) : null}

        {showHomeFilters ? (
        <SegmentedTabs<HomeFilter>
          ariaLabel="Home feed filters"
          value={activeFilter}
          onChange={setActiveFilter}
          items={(
            [
              { key: 'all', label: 'All', icon: null },
              { key: 'live', label: 'Live', icon: <LiveDotIcon className="icon-inline icon-status-live" /> },
              { key: 'upcoming', label: 'Upcoming', icon: <ClockIcon className="icon-inline icon-status-upcoming" /> },
              { key: 'completed', label: 'Final', icon: <CheckCircleIcon className="icon-inline icon-status-final" /> },
            ] as Array<{ key: HomeFilter; label: string; icon: React.ReactNode }>
          ).filter((item) => item.key === 'all' || item.key === activeFilter || filterCounts[item.key] > 0).map((item) => ({
            value: item.key,
            // Four tabs with icons don't fit a phone; the last one was cut off.
            icon: isMobileLayout ? undefined : item.icon ?? undefined,
            label: <>{item.label} <small>{filterCounts[item.key]}</small></>,
            title: `Show ${item.label.toLowerCase()} matches`,
          }))}
        />
        ) : null}

        {!errorText && contextErrorText ? (
          <p className="center-callout muted" role="status">
            Rankings or the stream link didn't load just now; matches are still up to date.
          </p>
        ) : null}
        {errorText ? (
          <EmptyState
            className="es--top"
            type="offline"
            title="Couldn't load matches"
            description="Check your connection and try again."
            action={(
              <button type="button" className="center-btn" onClick={() => setHomeReloadToken((n) => n + 1)}>
                Try again
              </button>
            )}
          />
        ) : !daySettled ? (
          <div className={styles.event} role="status">
            <span className="sr-only">Loading matches for {selectedDayDateLabel}</span>
            <div className={styles.loading}><SkeletonBlock rows={HOME_EVENT_PREVIEW_MATCHES} /></div>
          </div>
        ) : !hasAnySelectedDayMatches && selectedDayFailedKeys.length > 0 ? (
          <EmptyState
            className="es--top"
            type="offline"
            title="Couldn't load this day's matches"
            description="Check your connection and try again."
            action={(
              <button type="button" className="center-btn" onClick={retryFailedSchedules}>
                Try again
              </button>
            )}
          />
        ) : !hasAnySelectedDayMatches ? (
          <EmptyState
            className="es--top"
            title="No matches on this day"
            description={
              nearestEventDay !== null
                ? `Nothing is scheduled for ${selectedDayDateLabel}. The closest ${nearestEventDay.hasMatches ? 'day with matches' : 'event day'} is ${new Date(nearestEventDay.ms).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}.`
                : `Nothing is scheduled for ${selectedDayDateLabel}.`
            }
            action={nearestEventDay !== null ? (
              <button type="button" className="center-btn" onClick={() => setSelectedDayMs(nearestEventDay.ms)}>
                Go to {homeDayHeading(nearestEventDay.ms, nowMs)}
              </button>
            ) : undefined}
          />
        ) : null}
        {showsClosestDay ? (
          <div className={styles.closest} role="status">
            <span>
              {todaysEvents.length > 0 ? "Today's events have no match schedule yet" : 'No matches today'}. Showing {homeDayHeading(selectedDayMs, nowMs)}, the closest day with matches.
            </span>
            <Button size="sm" variant="quiet" onClick={() => setSelectedDayMs(startOfLocalDay(Date.now()))}>
              Back to today
            </Button>
          </div>
        ) : null}
        {hasAnySelectedDayMatches && filterCounts[activeFilter] === 0 ? (
          <p className="center-callout muted">
            No {homeFilterLabel(activeFilter).toLowerCase()} matches found.
          </p>
        ) : null}

        {awaySummary ? <AwayBanner summary={awaySummary} onShow={showAwayResults} onDismiss={dismissAway} /> : null}
        <div className={styles.feed}>
          {feedSections.map((section, index) => {
            const nextMatchKey = section.matches.find((match) => resolveHomeMatchState(match, nowMs) === 'upcoming')?.match_key;
            const expanded = expandedEvents.has(section.event_key);
            const matches = expanded ? section.matches : previewHomeMatches(section.matches, nowMs, previewLimit);
            const infoButton = (
              <Button
                size="sm"
                variant="quiet"
                pressed={isMobileLayout ? undefined : section.event_key === shownInfoEventKey}
                onClick={() => openEventInfo(section.event_key)}
                aria-label={`Event info: rankings and stream for ${section.event_name}`}
              >
                Event info
              </Button>
            );
            return (
              <article key={section.event_key} className={styles.event}>
                <header className={styles.eventHead}>
                  <div>
                    <h3>
                      <Link className="entity-link" to={`/events?event=${encodeURIComponent(section.event_key)}&tab=schedule`}>{section.event_name}</Link>
                    </h3>
                    {section.location ? <p>{section.location}</p> : null}
                  </div>
                  {/* Beside the matches on a wide screen, so there it only matters with several events. */}
                  {isMobileLayout || feedSections.length > 1
                    ? index === 0 && isMobileLayout ? <span data-tour="home-event-info">{infoButton}</span> : infoButton
                    : null}
                </header>
                {matches.map((match) => (
                  <HomeMatchRow
                    key={`${match.match_key}-${awayNewKeys.has(match.match_key) ? awayFlash : 0}`}
                    match={match}
                    eventKey={section.event_key}
                    nowMs={nowMs}
                    isNext={match.match_key === nextMatchKey}
                    isNew={awayNewKeys.has(match.match_key)}
                    myTeamKey={myTeamKey}
                    className={awayNewKeys.has(match.match_key) ? `${awayStyles.newRow} ${awayFlash > 0 ? awayStyles.flash : ''}`.trim() : undefined}
                    onOpen={(from) => openMatch(section.event_key, match.match_key, from)}
                    onOpenTeam={isMobileLayout ? undefined : (teamKey) => openTeamCenter(teamKey, section.event_key)}
                  />
                ))}
                {expanded || matches.length < section.matches.length ? (
                  <button type="button" className={styles.showAll} aria-expanded={expanded} onClick={() => toggleEventExpanded(section.event_key)}>
                    {expanded ? 'Show fewer' : `Show all ${section.matches.length} matches`}
                  </button>
                ) : null}
              </article>
            );
          })}
        </div>

        {daySettled && (viewingToday || showsClosestDay) && todaysUnscheduledEvents.length > 0 ? renderEventLinks('On today, no match schedule yet', todaysUnscheduledEvents) : null}
        {daySettled && comingUp.length > 0 ? renderEventLinks('Coming up', comingUp) : null}
      </section>

      {!isMobileLayout && (shownInfoEventKey || !daySettled) ? (
        <aside data-tour="home-leaderboard" className={styles.side} aria-label="Event info">
          <h3>{shownInfoEventKey ? <Link className="entity-link" to={`/events?event=${encodeURIComponent(shownInfoEventKey)}`}>{infoEventName}</Link> : 'Event info'}</h3>
          {eventInfo}
        </aside>
      ) : null}

      {/* Mobile calendar drawer */}
      {isMobileLayout && (mobileCalendarOpen || mobileCalendarClosing) ? (
        <>
          <button
            type="button"
            className="home-drawer-backdrop"
            onClick={closeCalendarDrawer}
            aria-label="Close calendar drawer"
          />
          <aside className={`home-drawer home-calendar-drawer${mobileCalendarClosing ? ' home-drawer-closing' : ''}`} aria-label="Upcoming calendar drawer">
            <header className="home-drawer-header">
              <div className="home-drawer-title">
                <strong>Calendar</strong>
                <small>{calendarMonthLabel}</small>
              </div>
              <button type="button" className="home-drawer-close" onClick={closeCalendarDrawer} aria-label="Close">
                <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 4l8 8M12 4l-8 8" /></svg>
              </button>
            </header>
            <section className="home-drawer-section home-calendar-drawer-section home-calendar-drawer-grid">
              <div className="home-calendar-modal-nav home-calendar-drawer-nav">
                <button
                  type="button"
                  className="center-btn ghost home-calendar-nav-btn"
                  onClick={() => setCalendarMonth((current) => shiftMonthToken(current, -1))}
                  aria-label="Previous month"
                >
                  <ChevronLeftIcon className="icon-inline" />
                </button>
                <div className="home-calendar-drawer-month">
                  <strong>{calendarMonthLabel}</strong>
                  <small>{visibleCalendarEvents.length} event{visibleCalendarEvents.length === 1 ? '' : 's'}</small>
                </div>
                <button
                  type="button"
                  className="center-btn ghost home-calendar-nav-btn"
                  onClick={() => setCalendarMonth((current) => shiftMonthToken(current, 1))}
                  aria-label="Next month"
                >
                  <ChevronRightIcon className="icon-inline" />
                </button>
              </div>
              <div className="home-calendar-modal-weekdays">
                {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((label, idx) => (
                  <div key={`mobile-weekday-${idx}`} className="home-calendar-modal-weekday">{label}</div>
                ))}
              </div>
              <EventCalendarGrid
                compact
                modalGridDays={modalGridDays}
                modalDayEvents={modalDayEvents}
                expandedCalendarDays={expandedCalendarDays}
                toggleCalendarDayExpanded={toggleCalendarDayExpanded}
                selectedEventKey={selectedEventKey}
                eventKey={(event) => normalizeEventKey(event.event_key)}
                onSelect={(event, token) => {
                  const dayMs = fromDateTokenToLocalDayMs(token);
                  if (dayMs !== null) setSelectedDayMs(dayMs);
                  selectHomeEventKey(normalizeEventKey(event.event_key), { manual: true });
                  setMobileCalendarOpen(false);
                }}
              />
              {dateTbaCalendarEvents.length > 0 ? (
                <div className="home-calendar-drawer-tba">
                  <div className="home-calendar-tba-divider">
                    <span>Date TBA</span>
                    <span className="home-calendar-tba-count">{dateTbaCalendarEvents.length}</span>
                  </div>
                  <div className="home-board-event-list home-calendar-event-list">
                    {dateTbaCalendarEvents.map((event) => {
                      const key = normalizeEventKey(event.event_key);
                      return (
                        <button
                          key={`mobile-home-calendar-tba-${event.event_key}`}
                          type="button"
                          className={`home-event-item home-event-item-tba ${selectedEventKey === key ? 'active' : ''}`.trim()}
                          onClick={() => {
                            selectHomeEventKey(key, { manual: true });
                            setMobileCalendarOpen(false);
                          }}
                        >
                          <strong>{event.name}</strong>
                          <small className="home-event-item-location">{eventLocationLabel(event)}</small>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </section>
          </aside>
        </>
      ) : null}

      {isMobileLayout && (mobileDrawerOpen || mobileDrawerClosing) ? (
        <>
          <button type="button" className="home-drawer-backdrop" onClick={closeDrawer} aria-label="Close drawer" />
          <aside className={`home-drawer home-event-info-drawer${mobileDrawerClosing ? ' home-drawer-closing' : ''}`} aria-label="Event info drawer">
            <header className="home-drawer-header">
              <strong>{infoEventName}</strong>
              <button type="button" className="home-drawer-close" onClick={closeDrawer} aria-label="Close">
                <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 4l8 8M12 4l-8 8" /></svg>
              </button>
            </header>
            <div className={styles.drawerBody}>{eventInfo}</div>
          </aside>
        </>
      ) : null}

      {!isMobileLayout && calendarModalOpen ? (
        <EventCalendarModal
          monthLabel={calendarMonthLabel}
          eventCount={visibleCalendarEvents.length}
          onClose={() => setCalendarModalOpen(false)}
          onShiftMonth={(delta) => setCalendarMonth((current) => shiftMonthToken(current, delta))}
          modalGridDays={modalGridDays}
          modalDayEvents={modalDayEvents}
          expandedCalendarDays={expandedCalendarDays}
          toggleCalendarDayExpanded={toggleCalendarDayExpanded}
          selectedEventKey={selectedEventKey}
          eventKey={(event) => normalizeEventKey(event.event_key)}
          onSelect={(event, token) => {
            const dayMs = fromDateTokenToLocalDayMs(token);
            if (dayMs !== null) setSelectedDayMs(dayMs);
            selectHomeEventKey(normalizeEventKey(event.event_key), { manual: true });
            setCalendarModalOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}
