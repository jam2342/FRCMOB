import { TEAM_NUMBER_PLACEHOLDER } from './centerUtils';
import { exportPrintableReport } from '../platform/exportFile';
import { isNativeApp } from '../platform/runtime';
import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  getEventSchedule,
  getEventPredictionSchedule,
  getEventRatings,
  getEventTeamLiveForm,
} from '../api';
import { SAVED_COPY_MAX_AGE_MS } from '../config/savedCopy';
import type {
  EventScheduleItem,
  EventTeamRatingItem,
  EventTeamLiveFormEntry,
  PredictedScheduleMatch,
} from '../api';
import { EventPicker } from '../components/EventPicker';
import { LiveRatingsPanel } from '../components/LiveRatingsPanel';
import { PageViewBar } from '../components/PageViewBar';
import { MATCH_HUB_VIEWS, viewTitle } from '../components/pageViewBarConfig';
import { SurfaceCard } from '../components/ui/SurfaceCard';
import { useMobileLayout } from '../hooks/useMobileLayout';
import { useEventKeyParam } from '../hooks/useEventKeyParam';
import { useSingleFlightPolling } from '../hooks/useSingleFlightPolling';
import { usePageVisibility } from '../hooks/usePageVisibility';
import { useLiveRefreshSetting } from '../hooks/useLiveRefreshSetting';
import { metric, pct, normalizeTeamKeyInput, teamNumberFromTeamKey } from './centerUtils';
import { readMyTeamKey, saveMyTeamKey, workspaceTeamKey } from '../features/workspace/myTeam';
import { matchWinProbability } from '../features/predictions/winProbability';
import { MISSING, signedChange } from '../utils/formatValue';
import { StrategyBoard } from '../features/strategyBoard/StrategyBoard';
import { useWorkspace } from '../features/workspace/useWorkspace';

/* ------------------------------------------------------------------ */
/*  Constants & types                                                  */
/* ------------------------------------------------------------------ */

const STORAGE_KEY = 'scouting_center_event_key';

const COMP_LEVEL_ORDER: Record<string, number> = { qm: 0, ef: 1, qf: 2, sf: 3, f: 4 };

function matchSortKey(m: { comp_level: string; set_number: number; match_number: number }): number {
  const level = COMP_LEVEL_ORDER[m.comp_level] ?? 9;
  return level * 1_000_000 + m.set_number * 1_000 + m.match_number;
}

function teamNum(teamKey: string): string {
  const n = teamNumberFromTeamKey(teamKey);
  return n ? String(n) : teamKey;
}

function averageMetric(values: Array<number | null | undefined>): number | null {
  const valid = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (valid.length === 0) return null;
  return valid.reduce((total, value) => total + value, 0) / valid.length;
}

function signed(value: number, digits: number = 0): string {
  return signedChange(Number.isFinite(value) ? value : 0, digits);
}

type TeamProfile = {
  team_key: string;
  rating: EventTeamRatingItem | null;
  form: EventTeamLiveFormEntry | null;
};

type MatchBriefing = {
  match_key: string;
  display_name: string;
  comp_level: string;
  set_number: number;
  match_number: number;
  scheduled_time: number | null;
  my_alliance: 'red' | 'blue';
  allies: TeamProfile[];        // other 2 teams on my alliance (excluding my team)
  my_profile: TeamProfile;      // my team's profile
  opponents: TeamProfile[];     // 3 opposing teams
  win_prob: number | null;      // probability MY alliance wins
  // Tactical recommendations
  strongest_opponent: TeamProfile | null;
  weakest_opponent: TeamProfile | null;
  defense_target: TeamProfile | null;
  climb_plan: ClimbPlan[];
  offensive_focus: string;
  defensive_recommendation: string;
  strategy_why: string[];
  key_warnings: string[];
};

type ClimbPlan = {
  team_key: string;
  action: 'climb' | 'park' | 'keep_scoring';
  confidence: string;
  reason: string;
};

/* ------------------------------------------------------------------ */
/*  Briefing generation logic                                          */
/* ------------------------------------------------------------------ */

function buildBriefing(
  match: EventScheduleItem,
  predictedMatch: PredictedScheduleMatch | undefined,
  myTeamKey: string,
  ratings: Map<string, EventTeamRatingItem>,
  liveForm: Map<string, EventTeamLiveFormEntry>,
): MatchBriefing | null {
  const isRed = match.red.some((t) => t.team_key === myTeamKey);
  const isBlue = match.blue.some((t) => t.team_key === myTeamKey);
  if (!isRed && !isBlue) return null;

  const myAlliance = isRed ? 'red' : 'blue';
  const myAllianceTeams = isRed ? match.red : match.blue;
  const oppAllianceTeams = isRed ? match.blue : match.red;

  function makeProfile(teamKey: string): TeamProfile {
    return {
      team_key: teamKey,
      rating: ratings.get(teamKey) ?? null,
      form: liveForm.get(teamKey) ?? null,
    };
  }

  const myProfile = makeProfile(myTeamKey);
  const allies = myAllianceTeams
    .filter((t) => t.team_key !== myTeamKey)
    .map((t) => makeProfile(t.team_key));
  const opponents = oppAllianceTeams.map((t) => makeProfile(t.team_key));

  // Win probability from MY alliance perspective
  const win = matchWinProbability(predictedMatch);
  const winProb = win ? (isRed ? win.red : win.blue) : null;

  // Strongest / weakest opponent by rating
  const ratedOpponents = opponents.filter((o) => o.rating != null);
  ratedOpponents.sort((a, b) => (b.rating!.rating_0_100 ?? 0) - (a.rating!.rating_0_100 ?? 0));
  const strongest = ratedOpponents[0] ?? null;
  const weakest = ratedOpponents[ratedOpponents.length - 1] ?? null;

  // Defense target — lowest-rated opponent who scores the most (highest throughput subscore)
  let defenseTarget: TeamProfile | null = null;
  if (ratedOpponents.length > 0) {
    // Target the opponent whose throughput is highest (they benefit most from being disrupted)
    const byThroughput = [...ratedOpponents].sort(
      (a, b) => (b.rating!.subscores.throughput ?? 0) - (a.rating!.subscores.throughput ?? 0),
    );
    defenseTarget = byThroughput[0] ?? null;
    // But if the strongest opponent is also the highest throughput, that's the clear target
    if (strongest && (strongest.rating!.subscores.throughput ?? 0) >= (defenseTarget?.rating?.subscores.throughput ?? 0)) {
      defenseTarget = strongest;
    }
  }

  // Climb plan
  const climbPlan: ClimbPlan[] = [];
  const allAlliance = [myProfile, ...allies];
  const allProfiles = [...allAlliance, ...opponents];
  const myThroughputAvg = averageMetric(allAlliance.map((profile) => profile.rating?.subscores.throughput ?? null));
  const oppThroughputAvg = averageMetric(opponents.map((profile) => profile.rating?.subscores.throughput ?? null));
  const myEndgameAvg = averageMetric(allAlliance.map((profile) => profile.rating?.subscores.endgame ?? null));
  const oppEndgameAvg = averageMetric(opponents.map((profile) => profile.rating?.subscores.endgame ?? null));
  const myAutoAvg = averageMetric(allAlliance.map((profile) => profile.rating?.subscores.auto_contribution ?? null));
  const oppAutoAvg = averageMetric(opponents.map((profile) => profile.rating?.subscores.auto_contribution ?? null));
  const throughputDiff = myThroughputAvg != null && oppThroughputAvg != null ? myThroughputAvg - oppThroughputAvg : null;
  const endgameDiff = myEndgameAvg != null && oppEndgameAvg != null ? myEndgameAvg - oppEndgameAvg : null;
  const autoDiff = myAutoAvg != null && oppAutoAvg != null ? myAutoAvg - oppAutoAvg : null;
  for (const profile of allAlliance) {
    const endgameScore = profile.rating?.subscores.endgame ?? 50;
    if (endgameScore >= 70) {
      climbPlan.push({
        team_key: profile.team_key,
        action: 'climb',
        confidence: 'High',
        reason: `Endgame subscore ${metric(endgameScore, 0)}/100`,
      });
    } else if (endgameScore >= 40) {
      climbPlan.push({
        team_key: profile.team_key,
        action: 'climb',
        confidence: 'Medium',
        reason: `Endgame subscore ${metric(endgameScore, 0)}/100 — climb if there's time`,
      });
    } else {
      climbPlan.push({
        team_key: profile.team_key,
        action: 'keep_scoring',
        confidence: 'Low',
        reason: `Endgame subscore ${metric(endgameScore, 0)}/100 — better to keep scoring`,
      });
    }
  }

  // Offensive focus
  let offensiveFocus = 'Keep scoring at a steady pace and hold on to fuel in traffic.';
  if (throughputDiff != null && throughputDiff >= 8) {
    offensiveFocus = `You out-score them: throughput ${signed(throughputDiff, 0)} (${metric(myThroughputAvg, 0)} vs ${metric(oppThroughputAvg, 0)}). Keep the pace up and stay off routes that risk fouls.`;
  } else if (throughputDiff != null && throughputDiff <= -8) {
    offensiveFocus = `They out-score you: throughput ${signed(throughputDiff, 0)} (${metric(myThroughputAvg, 0)} vs ${metric(oppThroughputAvg, 0)}). Take shorter routes and cut empty trips to stay close.`;
  } else if (endgameDiff != null && endgameDiff >= 8) {
    offensiveFocus = `Keep teleop close and win it in the endgame: endgame ${signed(endgameDiff, 0)} (${metric(myEndgameAvg, 0)} vs ${metric(oppEndgameAvg, 0)}).`;
  } else if (autoDiff != null && autoDiff >= 8) {
    offensiveFocus = `Score hard in auto: auto ${signed(autoDiff, 0)} (${metric(myAutoAvg, 0)} vs ${metric(oppAutoAvg, 0)}). An early lead takes pressure off later.`;
  }
  if (winProb != null) {
    if (winProb >= 0.7) {
      offensiveFocus += ` You're ${pct(winProb, 0)} to win, so play it safe rather than gamble.`;
    } else if (winProb <= 0.35) {
      offensiveFocus += ` You're ${pct(winProb, 0)} to win, so you'll need a faster pace and one big scoring swing to turn it around.`;
    } else {
      offensiveFocus += ` You're ${pct(winProb, 0)} to win: a clean start and endgame timing will likely decide it.`;
    }
  }

  // Defensive recommendation
  let defensiveRec = 'Start on offense. Defend in short bursts only if an opponent keeps scoring unopposed.';
  if (defenseTarget && defenseTarget.rating) {
    const targetThroughput = defenseTarget.rating.subscores.throughput ?? 0;
    const targetVsAlliance = oppThroughputAvg != null ? targetThroughput - oppThroughputAvg : null;
    if (targetThroughput >= 72) {
      defensiveRec = `Defend ${teamNum(defenseTarget.team_key)} now and then as they cross the field. Their throughput is ${metric(targetThroughput, 0)}/100`;
      if (targetVsAlliance != null) {
        defensiveRec += ` (${signed(targetVsAlliance, 0)} vs their alliance average)`;
      }
      defensiveRec += ', so stopping a few of their trips can swing teleop.';
    } else if (targetThroughput >= 60) {
      defensiveRec = `Pressure ${teamNum(defenseTarget.team_key)} once your first trips are in. Their throughput is ${metric(targetThroughput, 0)}/100, so full-time defense is probably worth less than your own scoring.`;
    } else {
      defensiveRec = 'Their robots score about evenly, so focus on scoring and don\'t commit a robot to defense.';
    }
  } else if (oppThroughputAvg != null && oppThroughputAvg < 58) {
    defensiveRec = `Their average throughput is ${metric(oppThroughputAvg, 0)}/100. Defense can wait unless the match changes.`;
  }

  const strategyWhy: string[] = [];
  if (throughputDiff != null) {
    strategyWhy.push(`Throughput gap: ${signed(throughputDiff, 0)} (${metric(myThroughputAvg, 0)} vs ${metric(oppThroughputAvg, 0)}).`);
  }
  if (endgameDiff != null) {
    strategyWhy.push(`Endgame gap: ${signed(endgameDiff, 0)} (${metric(myEndgameAvg, 0)} vs ${metric(oppEndgameAvg, 0)}).`);
  }
  if (autoDiff != null) {
    strategyWhy.push(`Auto gap: ${signed(autoDiff, 0)} (${metric(myAutoAvg, 0)} vs ${metric(oppAutoAvg, 0)}).`);
  }
  if (winProb != null) {
    strategyWhy.push(`Your chance to win: ${pct(winProb, 0)}.`);
  }
  const ratedCount = allProfiles.filter((profile) => profile.rating != null).length;
  if (ratedCount < allProfiles.length) {
    const missing = allProfiles.length - ratedCount;
    strategyWhy.push(
      `${missing} of ${allProfiles.length} robot${allProfiles.length === 1 ? '' : 's'} ${allProfiles.length === 1 ? 'has' : 'have'} few rated matches, so expect them to vary more than usual.`,
    );
  }

  // Warnings
  const warnings: string[] = [];
  // Check for cold form opponents (could be underrated)
  for (const opp of opponents) {
    if (opp.form?.in_form_label === 'in_form') {
      warnings.push(`${teamNum(opp.team_key)} is in form (${opp.form.recent_form.join('')}) and may beat these numbers.`);
    }
  }
  // Check if any ally has low confidence rating
  for (const ally of allies) {
    if (ally.rating && ally.rating.confidence_0_1 < 0.3) {
      warnings.push(
        `Little data on ally ${teamNum(ally.team_key)} (rating confidence ${(ally.rating.confidence_0_1 * 100).toFixed(0)}%), so don't lock in their role yet.`,
      );
    }
  }
  if (strongest?.rating && myProfile.rating) {
    const ratingGap = strongest.rating.rating_0_100 - myProfile.rating.rating_0_100;
    if (ratingGap >= 12) {
      warnings.push(
        `Top opponent ${teamNum(strongest.team_key)} is rated ${metric(ratingGap, 0)} above your robot (${metric(strongest.rating.rating_0_100, 0)} vs ${metric(myProfile.rating.rating_0_100, 0)}). Don't try to out-score them one on one.`,
      );
    }
  }
  if (endgameDiff != null && endgameDiff <= -10) {
    warnings.push(`Your endgame trails by ${metric(-endgameDiff, 0)}. Score early and start climbing sooner than usual.`);
  }

  return {
    match_key: match.match_key,
    display_name: match.display_name || match.match_key,
    comp_level: match.comp_level,
    set_number: match.set_number,
    match_number: match.match_number,
    scheduled_time: match.scheduled_time ?? null,
    my_alliance: myAlliance,
    allies,
    my_profile: myProfile,
    opponents,
    win_prob: winProb,
    strongest_opponent: strongest,
    weakest_opponent: weakest,
    defense_target: defenseTarget,
    climb_plan: climbPlan,
    offensive_focus: offensiveFocus,
    defensive_recommendation: defensiveRec,
    strategy_why: strategyWhy,
    key_warnings: warnings,
  };
}

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export function StrategyBriefingPage() {
  // Plans are drawn into the team's workspace; without one the page still briefs.
  const inWorkspace = Boolean(useWorkspace());
  const navigate = useNavigate();
  const isMobile = useMobileLayout();

  const { eventKey, eventInput, setEventInput, commitInput, selectEvent, fetchTrigger } = useEventKeyParam(STORAGE_KEY);
  const [eventName, setEventName] = useState('');
  const [myTeamKey, setMyTeamKey] = useState(() => readMyTeamKey());
  const [myTeamInput, setMyTeamInput] = useState(() => {
    const num = teamNumberFromTeamKey(readMyTeamKey());
    return num ? String(num) : '';
  });
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState('');

  const [schedule, setSchedule] = useState<EventScheduleItem[] | null>(null);
  const [scheduleEventKey, setScheduleEventKey] = useState('');
  // Until the schedule loads, assume live so a running event isn't shown as finished.
  const eventHasMatchesLeft = schedule == null || schedule.some((match) => !match.is_completed);
  const upcomingCount = schedule ? schedule.filter((match) => !match.is_completed).length : 0;
  // Only finished finals end an event. An empty schedule (not published yet) or
  // a gap before playoffs are published is not the end, so keep refreshing.
  const finals = schedule ? schedule.filter((match) => match.comp_level === 'f') : [];
  const eventOver = finals.length > 0 && finals.every((match) => match.is_completed);
  const [predictedMatches, setPredictedMatches] = useState<PredictedScheduleMatch[]>([]);
  const [ratings, setRatings] = useState<EventTeamRatingItem[]>([]);
  const [liveFormStatuses, setLiveFormStatuses] = useState<Record<string, EventTeamLiveFormEntry>>({});

  const [expandedMatch, setExpandedMatch] = useState<string | null>(null);

  // Persist my team (people without a workspace only; see myTeam.ts)
  useEffect(() => {
    if (myTeamKey) saveMyTeamKey(myTeamKey);
  }, [myTeamKey]);
  const teamFromWorkspace = workspaceTeamKey();

  // Fetch all data
  // A new event starts empty (a failed load used to leave the old event's name and
  // schedule on screen), and only the latest request may write.
  const requestGeneration = useRef(0);
  const loadedEventKey = useRef('');
  // `fresh` skips this tab's cached copies; it never asks the server to rebuild
  // anything (ratings refresh is admin-only and would 403 for everyone else).
  const fetchData = useCallback(async (key: string, fresh: boolean = false) => {
    if (!key) return;
    const generation = ++requestGeneration.current;
    if (loadedEventKey.current !== key) {
      loadedEventKey.current = key;
      setSchedule(null);
      setEventName('');
      setPredictedMatches([]);
      setRatings([]);
      setLiveFormStatuses({});
    }
    setLoading(true);
    setErrorText('');

    const results = await Promise.allSettled([
      getEventSchedule(key, false, undefined, fresh ? { bypassCache: true } : { showSavedMaxAgeMs: SAVED_COPY_MAX_AGE_MS.schedule }),
      getEventPredictionSchedule(key, fresh
        ? { bypassCache: true }
        : { showSavedMaxAgeMs: SAVED_COPY_MAX_AGE_MS.matchData }),
      getEventRatings(key, false, fresh ? { bypassCache: true } : { bypassCache: false, showSavedMaxAgeMs: SAVED_COPY_MAX_AGE_MS.eventData }),
      getEventTeamLiveForm(key, undefined, { bypassCache: fresh }),
    ]);
    if (generation !== requestGeneration.current) return;

    if (results[0].status === 'fulfilled') {
      setSchedule(results[0].value.matches);
      setScheduleEventKey(key);
      setEventName(results[0].value.event_name || 'Selected event');
    } else {
      setErrorText('Could not refresh the schedule. Try loading the event again.');
    }

    if (results[1].status === 'fulfilled') {
      setPredictedMatches(results[1].value.matches);
    }

    if (results[2].status === 'fulfilled') {
      setRatings(results[2].value.ratings);
    }

    if (results[3].status === 'fulfilled') {
      setLiveFormStatuses(results[3].value.team_statuses ?? {});
    }

    setLoading(false);
    return results.every((result) => result.status === 'fulfilled');
  }, []);

  const pageVisible = usePageVisibility();
  const liveRefreshSec = useLiveRefreshSetting();
  const pollRunner = useCallback(() => fetchData(eventKey, true), [eventKey, fetchData]);
  const pollingEnabled = Boolean(eventKey) && (scheduleEventKey !== eventKey || !eventOver);
  const { triggerNow } = useSingleFlightPolling({
    enabled: pollingEnabled,
    visible: pageVisible,
    intervalMs: Math.max(10, liveRefreshSec) * 1000,
    run: pollRunner,
  });
  const previousScope = useRef({ eventKey, fetchTrigger, pollingEnabled });
  useEffect(() => {
    const previous = previousScope.current;
    // Router navigation can settle after the picker increments its retry counter.
    if (previous.eventKey === eventKey && previous.fetchTrigger !== fetchTrigger && eventInput.trim().toLowerCase() !== eventKey) return;
    if (previous.eventKey !== eventKey || previous.fetchTrigger !== fetchTrigger) {
      if (!pollingEnabled) void fetchData(eventKey, true);
      else if (previous.pollingEnabled) triggerNow();
    }
    previousScope.current = { eventKey, fetchTrigger, pollingEnabled };
  }, [eventInput, eventKey, fetchData, fetchTrigger, pollingEnabled, triggerNow]);

  useEffect(() => () => { requestGeneration.current += 1; }, [eventKey, fetchTrigger]);

  // Maps for quick lookup
  const ratingsMap = useMemo(() => {
    const map = new Map<string, EventTeamRatingItem>();
    for (const r of ratings) map.set(r.team_key, r);
    return map;
  }, [ratings]);

  const liveFormMap = useMemo(() => {
    const map = new Map<string, EventTeamLiveFormEntry>();
    for (const [key, f] of Object.entries(liveFormStatuses)) map.set(key, f);
    return map;
  }, [liveFormStatuses]);

  const predictionMap = useMemo(() => {
    const map = new Map<string, PredictedScheduleMatch>();
    for (const m of predictedMatches) map.set(m.match_key, m);
    return map;
  }, [predictedMatches]);

  // Build briefings
  const briefings = useMemo<MatchBriefing[]>(() => {
    if (!schedule || !myTeamKey) return [];
    return schedule
      .filter((m) => !m.is_completed)
      .map((m) => buildBriefing(m, predictionMap.get(m.match_key), myTeamKey, ratingsMap, liveFormMap))
      .filter((b): b is MatchBriefing => b !== null)
      .sort((a, b) => matchSortKey(a) - matchSortKey(b));
  }, [schedule, myTeamKey, predictionMap, ratingsMap, liveFormMap]);

  const myTeamPlaysHere = useMemo(
    () => Boolean(schedule && myTeamKey && schedule.some((m) => [...m.red, ...m.blue].some((t) => t.team_key === myTeamKey))),
    [schedule, myTeamKey],
  );
  const pickerShowsEmptySchedule = eventName && (schedule?.length === 0 || (upcomingCount === 0 && myTeamPlaysHere));
  const myTeamInputUnchanged =
    !myTeamInput.trim() || normalizeTeamKeyInput(myTeamInput.trim()) === myTeamKey;

  function commitMyTeam() {
    const normalized = normalizeTeamKeyInput(myTeamInput.trim());
    if (!normalized) return;
    setMyTeamKey(normalized);
    const teamNumber = teamNumberFromTeamKey(normalized);
    if (teamNumber !== null) {
      setMyTeamInput(String(teamNumber));
    }
  }

  function openTeamCenter(teamKey: string) {
    const params = new URLSearchParams();
    params.set('team', teamKey);
    if (eventKey) params.set('event', eventKey);
    navigate(`/team-center?${params.toString()}`);
  }


  return (
    <>
    <PageViewBar items={MATCH_HUB_VIEWS} />
    <div className="center-page-container">

        {/* ---- Event + Team Selection ---- */}
        <SurfaceCard tourId="strategy-head"
          title={viewTitle(MATCH_HUB_VIEWS, '/match-center/strategy')}
          subtitle="Your next matches: who you're with, who you're against, and what to watch."
          className="no-print"
          mobileCollapsible={false}
        >
          <EventPicker
            label="Event"
            value={eventKey}
            onSelect={selectEvent}
            inputValue={eventInput}
            onInputChange={setEventInput}
            onSubmit={commitInput}
            loading={loading}
          />

          {eventName && schedule ? (
            <p className="center-event-status">
              {/* The picker above already shows the event's name. */}
              {schedule.length === 0
                ? 'No schedule published yet.'
                : upcomingCount === 0
                ? eventOver ? 'No upcoming matches. This event is over.' : 'No upcoming matches published yet.'
                : `${upcomingCount} upcoming match${upcomingCount === 1 ? '' : 'es'}`}
            </p>
          ) : eventKey && loading ? (
            // Holds the line's place while the schedule loads, so the rest of the page
            // doesn't move down when the count arrives.
            <p className="center-event-status">Loading this event&apos;s schedule…</p>
          ) : null}

          {errorText ? <p className="center-callout warning">{errorText}</p> : null}

          {/* My Team Input */}
          <label className="center-label" htmlFor="strategy-my-team">Your team</label>
          <div className="center-input-row">
            <input
              id="strategy-my-team"
              className="center-input"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              placeholder={TEAM_NUMBER_PLACEHOLDER}
              value={myTeamInput}
              onChange={(e) => setMyTeamInput(e.target.value.replace(/\D/g, ''))}
              onKeyDown={(e) => e.key === 'Enter' && commitMyTeam()}
            />
            {/* The input already shows the briefed team; the button only matters once it's edited. */}
            <button type="button" className="center-btn" onClick={commitMyTeam} disabled={myTeamInputUnchanged}>
              Brief this team
            </button>
          </div>
          {teamFromWorkspace ? (
            <p className="center-callout muted">
              {myTeamKey === teamFromWorkspace
                ? "Your team's workspace sets this."
                : `Briefing Team ${teamNum(myTeamKey)} for this visit; your workspace's team is ${teamNum(teamFromWorkspace)}.`}
            </p>
          ) : null}

          {/* From the start, not once the schedule lands: appearing late pushed the page down. */}
          {!myTeamKey ? (
            <p className="center-callout muted" style={{ marginTop: '0.5rem' }}>
              Enter your team number to generate briefings.
            </p>
          ) : null}
        </SurfaceCard>

        {/* ---- Briefing Overview ---- */}
        {briefings.length > 0 ? (
          <SurfaceCard tourId="strategy-briefings"
            title="Upcoming Match Briefings"
            subtitle={`${briefings.length} match${briefings.length === 1 ? '' : 'es'} with tactical analysis for Team ${teamNum(myTeamKey)}.`}
            right={
              <span style={{ display: 'inline-flex', gap: '0.5rem', alignItems: 'center' }}>
                {!isMobile ? (
                <button
                  type="button"
                  className="center-btn ghost no-print"
                  onClick={() => void exportPrintableReport('strategy-briefings.html').catch(() => window.alert('The report could not be exported. Please try again.'))}
                  title={isNativeApp() ? 'Save or share an offline HTML report' : 'Print or save the briefings as a PDF for the drive team clipboard'}
                >
                  {isNativeApp() ? 'Save report' : 'Print / PDF'}
                </button>
                ) : null}
                <span className="center-chip">
                  {ratings.length > 0 ? `${ratings.length} rated teams` : 'No ratings'}
                </span>
              </span>
            }
          >
            <div className="briefing-kpi-overview">
              <div className="center-kpi-grid">
                <div className="center-kpi-card">
                  <span>Matches Left</span>
                  <strong>{briefings.length}</strong>
                </div>
                <div className={`center-kpi-card ${(ratingsMap.get(myTeamKey)?.rating_0_100 ?? 50) >= 70 ? 'tone-green' : ''}`}>
                  <span>My Rating</span>
                  <strong>{metric(ratingsMap.get(myTeamKey)?.rating_0_100 ?? null, 1)}</strong>
                </div>
                <div className="center-kpi-card">
                  <span>Avg Win Prob</span>
                  <strong>
                    {(() => {
                      const probs = briefings.filter((b) => b.win_prob != null).map((b) => b.win_prob!);
                      return probs.length > 0
                        ? pct(probs.reduce((a, b) => a + b, 0) / probs.length, 0)
                        : MISSING;
                    })()}
                  </strong>
                </div>
                <div className="center-kpi-card">
                  <span>My Form</span>
                  <strong>
                    {liveFormMap.get(myTeamKey)?.recent_form.join('') || '—'}
                  </strong>
                </div>
              </div>
            </div>
          </SurfaceCard>
        ) : null}

        {/* ---- Individual Match Briefings ---- */}
        {briefings.map((briefing) => {
          const isExpanded = expandedMatch === briefing.match_key;
          const winProbPct = briefing.win_prob != null ? (briefing.win_prob * 100).toFixed(0) : null;
          const favoredClass =
            briefing.win_prob != null
              ? briefing.win_prob >= 0.6
                ? 'tone-green'
                : briefing.win_prob >= 0.4
                  ? 'tone-yellow'
                  : 'tone-red'
              : '';

          return (
            <SurfaceCard
              key={briefing.match_key}
              title={briefing.display_name}
              subtitle={`${briefing.my_alliance === 'red' ? 'Red' : 'Blue'} Alliance · ${winProbPct ? `${winProbPct}% win probability` : 'No prediction data'}`}
              className={`briefing-match-card ${favoredClass}`}
              right={
                <button
                  type="button"
                  className="center-chip clickable"
                  onClick={() => setExpandedMatch(isExpanded ? null : briefing.match_key)}
                >
                  {isExpanded ? 'Collapse' : 'Details'}
                </button>
              }
            >
              {/* Win probability bar */}
              {briefing.win_prob != null ? (
                <div className="briefing-win-bar-wrap">
                  <div className="briefing-win-bar">
                    <div
                      className={`briefing-win-fill ${briefing.my_alliance}`}
                      style={{ width: `${briefing.win_prob * 100}%` }}
                    />
                  </div>
                  <div className="briefing-win-labels">
                    <span className={briefing.my_alliance === 'red' ? 'text-red' : 'text-blue'}>
                      You {winProbPct}%
                    </span>
                    <span className={briefing.my_alliance === 'red' ? 'text-blue' : 'text-red'}>
                      Opp {(100 - Number(winProbPct))}%
                    </span>
                  </div>
                </div>
              ) : null}

              {/* Alliance overview - compact */}
              <div className="briefing-alliances">
                <div className="briefing-alliance-col">
                  <div className={`briefing-alliance-label ${briefing.my_alliance}`}>
                    Your Alliance ({briefing.my_alliance === 'red' ? 'Red' : 'Blue'})
                  </div>
                  <div className="briefing-team-chips">
                    <button
                      type="button"
                      className="center-chip clickable"
                      onClick={() => openTeamCenter(briefing.my_profile.team_key)}
                      style={{ fontWeight: 700 }}
                    >
                      {teamNum(briefing.my_profile.team_key)}
                      {briefing.my_profile.rating ? ` (${metric(briefing.my_profile.rating.rating_0_100, 0)})` : ''}
                    </button>
                    {briefing.allies.map((ally) => (
                      <button
                        type="button"
                        key={ally.team_key}
                        className="center-chip clickable"
                        onClick={() => openTeamCenter(ally.team_key)}
                      >
                        {teamNum(ally.team_key)}
                        {ally.rating ? ` (${metric(ally.rating.rating_0_100, 0)})` : ''}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="briefing-alliance-col">
                  <div className={`briefing-alliance-label ${briefing.my_alliance === 'red' ? 'blue' : 'red'}`}>
                    Opponent ({briefing.my_alliance === 'red' ? 'Blue' : 'Red'})
                  </div>
                  <div className="briefing-team-chips">
                    {briefing.opponents.map((opp) => (
                      <button
                        type="button"
                        key={opp.team_key}
                        className="center-chip clickable"
                        onClick={() => openTeamCenter(opp.team_key)}
                      >
                        {teamNum(opp.team_key)}
                        {opp.rating ? ` (${metric(opp.rating.rating_0_100, 0)})` : ''}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Tactical recommendations - always visible  */}
              <div className="briefing-tactics">
                <div className="briefing-tactic-item">
                  <span className="briefing-tactic-icon">&#x1F3AF;</span>
                  <div>
                    <strong>Offense</strong>
                    <p>{briefing.offensive_focus}</p>
                  </div>
                </div>
                <div className="briefing-tactic-item">
                  <span className="briefing-tactic-icon">&#x1F6E1;</span>
                  <div>
                    <strong>Defense</strong>
                    <p>{briefing.defensive_recommendation}</p>
                  </div>
                </div>
              </div>

              {briefing.strategy_why.length > 0 ? (
                <div className="briefing-rationale">
                  <strong>Why This Call</strong>
                  <div className="briefing-rationale-list">
                    {briefing.strategy_why.map((reason, index) => (
                      <p key={`briefing-why-${briefing.match_key}-${index}`}>{reason}</p>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* Warnings */}
              {briefing.key_warnings.length > 0 ? (
                <div className="briefing-warnings">
                  {briefing.key_warnings.map((w, i) => (
                    <p key={i} className="center-callout warning" style={{ margin: '2px 0', fontSize: '0.8rem' }}>
                      {w}
                    </p>
                  ))}
                </div>
              ) : null}

              {/* Expanded details */}
              {isExpanded ? (
                <div className="briefing-expanded">
                  {/* The plan the drive team walks to queue with, drawn by the team and shared. */}
                  <div className="briefing-section no-print">
                    <h4>Plan on the field</h4>
                    {inWorkspace ? (
                      <StrategyBoard matchKey={briefing.match_key} ourAlliance={briefing.my_alliance} />
                    ) : (
                      <p className="center-callout muted">Join your team on My Team to draw a plan your drive team can see.</p>
                    )}
                  </div>

                  {/* Opponent deep dive */}
                  <div className="briefing-section">
                    <h4>Opponent Breakdown</h4>
                    <div className="briefing-opponent-cards">
                      {briefing.opponents.map((opp) => (
                        <div key={opp.team_key} className="briefing-opponent-card">
                          <div className="briefing-opponent-head">
                            <button
                              type="button"
                              className="center-link-btn"
                              onClick={() => openTeamCenter(opp.team_key)}
                              style={{ fontWeight: 600 }}
                            >
                              {opp.rating?.nickname || teamNum(opp.team_key)}
                            </button>
                            {opp.form ? (
                              <span className={`center-chip freshness ${opp.form.in_form_label === 'in_form' ? 'fresh' : opp.form.in_form_label === 'cold' ? 'stale' : ''}`}>
                                {opp.form.recent_form.join('')}
                              </span>
                            ) : null}
                          </div>
                          {opp.rating ? (
                            <div className="briefing-opponent-metrics">
                              <span>Rating <strong>{metric(opp.rating.rating_0_100, 0)}</strong></span>
                              <span>Throughput <strong>{metric(opp.rating.subscores.throughput, 0)}</strong></span>
                              <span>Endgame <strong>{metric(opp.rating.subscores.endgame, 0)}</strong></span>
                              <span>Auto <strong>{metric(opp.rating.subscores.auto_contribution ?? null, 0)}</strong></span>
                              <span>Consistency <strong>{metric(opp.rating.subscores.consistency, 0)}</strong></span>
                            </div>
                          ) : (
                            <p className="text-muted text-sm">No rating data available.</p>
                          )}
                          {opp.rating?.cons && opp.rating.cons.length > 0 ? (
                            <div className="briefing-signal-list">
                              <span className="text-sm" style={{ color: 'var(--color-danger-text)' }}>Weaknesses:</span>
                              {opp.rating.cons.slice(0, 3).map((c, i) => (
                                <span key={i} className="text-sm"> {c.label}</span>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Endgame plan */}
                  <div className="briefing-section">
                    <h4>Endgame Plan</h4>
                    <div className="briefing-climb-plan">
                      {briefing.climb_plan.map((plan) => (
                        <div key={plan.team_key} className="briefing-climb-row">
                          <span className="briefing-climb-team">{teamNum(plan.team_key)}</span>
                          <span className={`center-chip ${plan.action === 'climb' ? (plan.confidence === 'High' ? 'tone-green' : 'tone-yellow') : 'tone-red'}`}>
                            {plan.action === 'climb' ? 'Climb' : plan.action === 'park' ? 'Park' : 'Keep Scoring'}
                          </span>
                          <span className="text-sm text-muted">{plan.reason}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Alliance strengths */}
                  <div className="briefing-section">
                    <h4>Your Alliance Strengths</h4>
                    <div className="briefing-signal-list">
                      {[briefing.my_profile, ...briefing.allies].map((ally) =>
                        ally.rating?.pros?.slice(0, 2).map((p, i) => (
                          <span key={`${ally.team_key}-pro-${i}`} className="center-chip" style={{ fontSize: '0.78rem' }}>
                            {teamNum(ally.team_key)}: {p.label}
                          </span>
                        )),
                      )}
                    </div>
                  </div>
                </div>
              ) : null}
            </SurfaceCard>
          );
        })}

        {/* ---- Live ratings board ---- */}
        {eventKey ? (
          <SurfaceCard tourId="strategy-ratings"
            title={schedule != null && eventHasMatchesLeft ? 'Live Ratings' : 'Event Ratings'}
            className="no-print"
          >
            <LiveRatingsPanel
              eventKey={eventKey}
              live={eventHasMatchesLeft}
              showLive={schedule != null && eventHasMatchesLeft}
              flat
            />
          </SurfaceCard>
        ) : null}

        {/* Empty state */}
        {myTeamKey && schedule && briefings.length === 0 && !pickerShowsEmptySchedule ? (
          <SurfaceCard title={schedule.length === 0 ? 'Schedule Not Published' : myTeamPlaysHere ? 'No Upcoming Matches' : 'Not At This Event'}>
            <p className="center-callout muted">
              {schedule.length === 0
                ? `${eventName || 'This event'} hasn't published its match schedule yet. Briefings appear once it does.`
                : myTeamPlaysHere
                ? `Team ${teamNum(myTeamKey)} has no matches left on the published schedule.`
                : `Team ${teamNum(myTeamKey)} isn't on the schedule at ${eventName || 'this event'}. Pick one of its events above.`}
            </p>
          </SurfaceCard>
        ) : null}

    </div>
    </>
  );
}
