import { setItemMakingRoom } from '../utils/apiCacheSpace';
import { storageGet, storageRemove, storageSet } from '../platform/safeStorage';
import { TEAM_NUMBER_PLACEHOLDER } from './centerUtils';
import { exportTextFile } from '../platform/exportFile';
import { useCallback, useEffect, useMemo, useRef, useState, useEffectEvent } from 'react';
import { useEventNames } from '../hooks/useEventNames';
import { ScheduleStatus } from '../features/workspace/ScheduleStatus';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  QueuedForSyncError,
  addScoutingRoomSecondaryLeader,
  clearStoredRoomAccessToken,
  createOrJoinScoutingRoom,
  getEventSchedule,
  getScoutingRoomState,
  getEventTeamsIntel,
  getStoredRoomAccessToken,
  getSuggestedEvents,
  getTeamIntel,
  kickScoutingRoomMember,
  removeScoutingRoomSecondaryLeader,
  saveScoutingRoomEntry,
  setStoredRoomAccessToken,
  scoutingRoomWebSocketUrl,
  clientAdminKeyAvailable,
} from '../api';
import type {
  EventScheduleItem,
  ScoutingRoomAccess,
  ScoutingRoomAssignmentRecord,
  ScoutingRoomEntryRecord,
  ScoutingRoomMeta,
  ScoutingRoomPresenceMember,
} from '../api';
import { EventPicker } from '../components/EventPicker';
import { ScoutingViewBar } from '../components/ScoutingViewBar';
import { MatchSelect } from '../components/MatchSelect';
import { AutoScoutEvidencePanel } from '../components/scouting/AutoScoutEvidencePanel';
import { AutoScoutFieldBadge } from '../components/scouting/AutoScoutFieldBadge';
import { AutoScoutReviewPanel } from '../components/scouting/AutoScoutReviewPanel';
import { SurfaceCard } from '../components/ui/SurfaceCard';
import {
  Button,
  Chip,
  FieldCheckbox,
  FieldRadioGroup,
  FieldSelect,
  FieldStepper,
  FieldText,
  FieldToggle,
  Table,
  type RadioOption,
} from '../components/ui/primitives';
import styles from './ScoutingPage.module.css';
import { SegmentedTabs } from '../components/ui/SegmentedTabs';
import { useAutoScoutDraft } from '../hooks/useAutoScoutDraft';
import { useExternalSearchSync } from '../hooks/useExternalSearchSync';
import { useMobileLayout } from '../hooks/useMobileLayout';
import { usePageVisibility } from '../hooks/usePageVisibility';
import { readStoredCenterContext, writeCenterContext } from '../layout/centerContext';
import { countersFor, scalesFor } from '../config/gameFields';
import { downloadCsv } from '../utils/csvExport';
import { hapticPhase, hapticTap, hapticUndo, hapticSuccess } from '../utils/haptics';
import { closeToast, showToast } from '../components/ui/toast';
import {
  PlayIcon, PauseIcon, ResetIcon, SettingsIcon, ClipboardIcon,
  ClipboardCheckIcon, ZapIcon, ClockIcon,
  RobotIcon, PenIcon,
  SaveIcon,
  WifiIcon, WifiOffIcon, CopyIcon, RefreshIcon, LogOutIcon,
  TrashIcon, DownloadIcon, QrCodeIcon,
  CalendarIcon, ScoreboardIcon,
  UsersIcon, SearchIcon,
  BarChartIcon, ChevronDownIcon, ChevronUpIcon,
} from '../components/ui/Icons';
import {
  asRecord,
  clampNumber,
  CURRENT_SEASON_YEAR,
  FALLBACK_SEASON_YEAR,
  fmtDateShort,
  isTransientAbortLikeError,
  liveTimerLabel, matchStartTime,
  parseNumber,
  relativeFromTimestamp,
  teamNumberFromTeamKey,
  normalizeTeamKeyInput,
  titleizeKey,
} from './centerUtils';
import { SEASON } from '../config/season';
import type {
  ApiTeamSnapshot,
  CounterField,
  EndgameMode,
  EventTeamApiBaseline,
  FloatingTimerPosition,
  Level1To5,
  MatchTeamOption,
  MobileCapturePanel,
  MobileScorePanel,
  MobileScoutSection,
  RoomConnectionState,
  SavedScoutingEntry,
  ScoutFormState,
  ScoutingMode,
  TeamMatchPerformanceRow,
  TeamRollup,
  TeamSummaryRow,
} from './scoutingPage.types';
import {
  scoutingTeamLabel,
  apiSnapshotFromIntel,
  buildSavedScoutingEntry,
  compLevelLabel,
  copyToClipboard,
  driverCompetency,
  EMPTY_FORM,
  ENDGAME_LABELS,
  ENDGAME_POINTS,
  entriesFromRoomRecords,
  entryFileName,
  entryHeadUp,
  floatingTimerBounds,
  SCOUTING_TIMER_FLOAT_STORAGE,
  inferMatchCompleted,
  inferWinnerAlliance,
  manualScoutingRating,
  mergeEntry,
  normalizeEntry,
  normalizeEventKeyInput,
  normalizeRoomKey,
  normalizeScoutingNotes,
  normalizeScoutProfile,
  overallScoutRating,
  parseTeamOptions,
  phaseLabelForTimer,
  pointsFromForm,
  preferredMatchKey,
  readScoutDraft,
  readStoredEntries,
  scoutDraftKey,
  scoutingEntriesStorageKey,
  writeScoutDraft,
  readStoredFloatingTimerPosition,
  readStoredMobileCompactMode,
  scoutingApiRating,
  scoreTierLevel,
  replaceRoomEntries,
  stripEntriesForRoom,
  withReportsFromOtherTabs,
  teamAllianceForMatch,
} from './scoutingPage.helpers';
import { EmptyState } from '../components/ui/EmptyState';
import { useScoutCountdown } from './scoutDraftTimer';
import { usePhaseCue, usePhaseFollow } from './scoutPhaseFollow';
import { NoteTagPicker } from '../features/scoutNotes/NoteTagPicker';
import { normalizeNoteTags, type ScoutNoteTag } from '../features/scoutNotes/noteTags';
import { LIVE_FLAG_TAGS, liveFlagRequest, liveFlagToast, parseLiveFlag } from '../features/scoutNotes/liveFlags';
import { useScreenWakeLock } from '../hooks/useScreenWakeLock';
import { useAssignmentBadge } from '../hooks/useAssignmentBadge';
import { MatchClock } from '../features/matchResult/MatchClock';
import { listFailedMutations, listQueuedMutations } from '../utils/offlineQueue';
import { QrShareModal, QrImportModal, RoomQrModal } from './QrShareModals';
import { getOrCreateScoutingRoomClientId } from './scoutingRoomClientId';
import { useWorkspace } from '../features/workspace/useWorkspace';
import { isTeamRoomKey, useTeamRoom } from '../features/workspace/useTeamRoom';
import { myAssignments as teamAssignmentsFor } from '../features/workspace/teamAssignments';
import { NextAssignment } from '../features/workspace/NextAssignment';
import { clearWorkspaceSession, getWorkspaceSession, getWorkspaceToken } from '../features/workspace/workspaceSession';
import { MY_TEAM_STORAGE_KEY, workspaceTeamKey } from '../features/workspace/myTeam';
import { MISSING } from '../utils/formatValue';

const SCOUT_PROFILE_STORAGE = 'scouting_manual_profile_v1';
const SCOUTING_ROOM_KEY_STORAGE = 'scouting_room_active_key_v1';
const ROOM_JOIN_SUPERSEDED = 'superseded';
const SAVED_ON_PHONE_NOTICE = "Saved on this phone; it will sync to your team when you're back online.";
const TEAM_ROOM_JOIN_MAX_RETRIES = 6;
const SCOUT_MY_TEAM_STORAGE = MY_TEAM_STORAGE_KEY;
const SCOUTING_MOBILE_COMPACT_STORAGE = 'scouting_mobile_compact_mode_v1';
const SCOUTING_MOBILE_PANEL_PREFS_STORAGE = 'scouting_mobile_panel_prefs_v1';
const MATCH_DURATION_SEC = SEASON.matchSec;
const ROOM_WS_HEARTBEAT_MS = 12000;
const ROOM_WS_MAX_RECONNECT_ATTEMPTS = 7;
const ROOM_HTTP_FALLBACK_POLL_MS = 4500;
const ROOM_ACCESS_REFRESH_LEEWAY_SEC = 90;
type SidebarSection = 'setup' | 'room' | 'data';
type EntryCaptureMode = 'manual' | 'auto';
const ROOM_WS_DISABLED = new Set(['1', 'true', 'yes', 'on']).has(
  String(
    import.meta.env.VITE_SCOUTING_WS_DISABLED || import.meta.env.NEXT_PUBLIC_SCOUTING_WS_DISABLED || '',
  )
    .trim()
    .toLowerCase(),
);

function roomAccessExpired(access: ScoutingRoomAccess | null | undefined): boolean {
  if (!access || !access.room_access_token) return true;
  const expiresAtUnix = Number(access.expires_at_unix || 0);
  if (!Number.isFinite(expiresAtUnix) || expiresAtUnix <= 0) return false;
  return Date.now() >= Math.floor(expiresAtUnix * 1000);
}

function isRoomAccessAuthError(detail: string): boolean {
  const lookup = String(detail || '').trim().toLowerCase();
  if (!lookup) return false;
  return (
    lookup.includes('x-room-access-token')
    || lookup.includes('room access token')
    || lookup.includes('authorization failed')
    || lookup.includes('requires a valid')
  );
}

function roomRequestErrorMessage(detail: string, action: string): string {
  if (isTransientAbortLikeError(detail)) {
    return `${action} timed out on a slow connection. Try again in a moment.`;
  }
  return detail;
}

type StoredMobilePanelPrefs = {
  finderOpen: boolean;
  section: MobileScoutSection;
  capture: MobileCapturePanel;
  score: MobileScorePanel;
  view?: 'robot' | 'scout' | 'saved';
};

const DEFAULT_MOBILE_PANEL_PREFS: StoredMobilePanelPrefs = {
  finderOpen: true,
  section: 'capture',
  capture: 'teleop',
  score: 'live',
};

function readStoredMobilePanelPrefs(): StoredMobilePanelPrefs {
  try {
    const raw = storageGet(SCOUTING_MOBILE_PANEL_PREFS_STORAGE);
    if (!raw) return DEFAULT_MOBILE_PANEL_PREFS;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const legacyReview = parsed.section === 'score' || ['mobility', 'strategy', 'notes'].includes(String(parsed.capture));
    const view = parsed.view === 'saved' || parsed.section === 'history' ? 'saved'
      : parsed.view === 'robot' ? 'robot'
      : parsed.view === 'scout' || legacyReview || parsed.capture === 'auto-paths' ? 'scout'
      : parsed.finderOpen === false ? 'scout' : 'robot';
    const capture = legacyReview || parsed.capture === 'review' ? 'review'
      : parsed.capture === 'auto-paths' ? 'auto'
      : ['auto', 'teleop', 'endgame'].includes(String(parsed.capture)) ? parsed.capture as MobileCapturePanel
      : DEFAULT_MOBILE_PANEL_PREFS.capture;
    return {
      finderOpen: view !== 'scout',
      section: 'capture',
      capture,
      score: 'live',
      view,
    };
  } catch {
    return DEFAULT_MOBILE_PANEL_PREFS;
  }
}



function CounterInput(props: {
  label: string;
  value: number;
  onChange: (next: number) => void;
  min?: number;
  max?: number;
  step?: number;
  badge?: ReactNode;
}) {
  const { label, value, onChange, min = 0, max = 999, step = 1, badge = null } = props;

  // Haptics live here rather than in the primitive: the direction of travel is
  // a fact about this control, and a scout counting one-handed relies on the
  // tap feedback to know a press registered without looking.
  function handleChange(next: number) {
    if (next > value) hapticTap();
    else if (next < value) hapticUndo();
    onChange(next);
  }

  return (
    <FieldStepper
      feedback
      inline
      label={label}
      badge={badge}
      value={value}
      onValueChange={handleChange}
      min={min}
      max={max}
      step={step}
      name={label}
    />
  );
}

const SCALE_OPTIONS: RadioOption[] = [
  { value: '1', label: '1' },
  { value: '2', label: '2' },
  { value: '3', label: '3' },
  { value: '4', label: '4' },
  { value: '5', label: '5' },
  // Not a sixth rating. Marked muted so an unanswered scale does not render its
  // null answer as the selected, accent-filled option.
  { value: '', label: 'N/A', muted: true },
];

function ScaleInput(props: {
  label: string;
  value: Level1To5;
  onChange: (next: Level1To5) => void;
  badge?: ReactNode;
}) {
  const { label, value, onChange, badge = null } = props;

  // Real radios rather than a row of buttons. The old markup gave a screen
  // reader six unrelated buttons with no signal that one was selected; this is
  // announced as a group, and arrow keys move between the levels.
  return (
    <FieldRadioGroup
      legend={label}
      badge={badge}
      name={`scale-${label}`}
      segmented
      value={value === null ? '' : String(value)}
      options={SCALE_OPTIONS}
      onValueChange={(next) => {
        if (next !== '') hapticTap();
        onChange(next === '' ? null : (Number(next) as Level1To5));
      }}
    />
  );
}

export function ScoutingPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const isMobileLayout = useMobileLayout();
  const pageVisible = usePageVisibility();
  const storedCenterContext = readStoredCenterContext();

  const defaultEventKey = normalizeEventKeyInput(
    searchParams.get('event') || storedCenterContext.eventKey || '',
  );
  const defaultMatchKey = normalizeEventKeyInput(searchParams.get('match') || storedCenterContext.matchKey || '');
  const defaultTeamKey = (searchParams.get('team') || storedCenterContext.teamKey || '').trim().toLowerCase();
  // Only an explicit choice: "my team" switches this page to scouting that team's
  // opponents, so it doesn't fall back to the workspace's number like Strategy does.
  const defaultMyTeamKey = (searchParams.get('my_team') || storageGet(SCOUT_MY_TEAM_STORAGE) || '')
    .trim()
    .toLowerCase();
  const mobilePanelPrefs = useMemo(() => readStoredMobilePanelPrefs(), []);

  const [scoutingMode, setScoutingMode] = useState<ScoutingMode>('match');
  const [chooseAnotherRobot, setChooseAnotherRobot] = useState(false);
  const [entryCaptureMode, setEntryCaptureMode] = useState<EntryCaptureMode>('manual');
  // Auto drafts need admin to generate/approve, and current video evidence supports
  // no form fields, so for everyone else the mode could only produce a failing Save.
  const autoDraftAvailable = clientAdminKeyAvailable();
  const effectiveCaptureMode: EntryCaptureMode = autoDraftAvailable ? entryCaptureMode : 'manual';
  const [eventInput, setEventInput] = useState(defaultEventKey);
  const [selectedEventKey, setSelectedEventKey] = useState(defaultEventKey);
  const [eventFetchCtr, setEventFetchCtr] = useState(0);
  const [scheduleRows, setScheduleRows] = useState<EventScheduleItem[]>([]);
  const [scheduleName, setScheduleName] = useState<string | null>(null);
  const [selectedMatchKey, setSelectedMatchKey] = useState(defaultMatchKey);
  const [selectedTeamKey, setSelectedTeamKey] = useState(defaultTeamKey);
  const [myTeamKey, setMyTeamKey] = useState(defaultMyTeamKey);
  const [form, setForm] = useState<ScoutFormState>(EMPTY_FORM);
  const [scoutNotes, setScoutNotes] = useState('');
  const [scoutTags, setScoutTags] = useState<ScoutNoteTag[]>([]);
  const [entries, setEntries] = useState<SavedScoutingEntry[]>(() =>
    readStoredEntries(getWorkspaceSession()?.workspace.id ?? null),
  );
  const eventDisplayName = useEventNames(selectedEventKey, scheduleName || '');
  // Room titles read the name through a ref so a late-arriving name never re-runs a room join.
  const eventDisplayNameRef = useRef(eventDisplayName);
  eventDisplayNameRef.current = eventDisplayName;
  const [sharingNotice, setSharingNotice] = useState<{workspaceId: number | null; eventKey: string; text: string} | null>(null);
  const sharingEntriesRef = useRef(new Set<string>());
  const latestEntriesRef = useRef(entries);
  latestEntriesRef.current = entries;
  // Another tab (or the installed app, which shares storage with the browser) saved:
  // take its list, or this tab's next save would write over the report it added.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea !== window.localStorage) return;
      if (event.key !== scoutingEntriesStorageKey(entriesWorkspaceRef.current)) return;
      const next = readStoredEntries(entriesWorkspaceRef.current);
      latestEntriesRef.current = next;
      setEntries(next);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  // Which workspace `entries` belong to. It moves only when entries are reloaded
  // for a new team, so a render that still holds the old team's entries is
  // written under the old team's key even after the session has switched.
  const entriesWorkspaceRef = useRef<number | null>(getWorkspaceSession()?.workspace.id ?? null);
  const { seconds: timerSec, running: timerRunning, setCountdown, toggle: toggleTimer } = useScoutCountdown(MATCH_DURATION_SEC, pageVisible);
  // Null: docked in the scouting header, where it covers nothing. Dragging it out floats it.
  const [floatingTimerPosition, setFloatingTimerPosition] = useState<FloatingTimerPosition | null>(readStoredFloatingTimerPosition);
  const [floatingTimerDragging, setFloatingTimerDragging] = useState(false);
  const [loadingSuggested, setLoadingSuggested] = useState(false);
  const [loadingSchedule, setLoadingSchedule] = useState(false);
  const [loadingEventIntel, setLoadingEventIntel] = useState(false);
  const [savingEntry, setSavingEntry] = useState(false);
  const [statusText, setStatusText] = useState('Select event, match, and team.');
  const [errorText, setErrorText] = useState('');
  const [draftStorageFailed, setDraftStorageFailed] = useState(false);
  const [entryStorageFailed, setEntryStorageFailed] = useState(false);
  const [eventIntelError, setEventIntelError] = useState('');
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [lastSavedEntryId, setLastSavedEntryId] = useState<string>('');
  const [qrShareEntry, setQrShareEntry] = useState<SavedScoutingEntry | null>(null);
  const [qrImportOpen, setQrImportOpen] = useState(false);
  const [roomQrOpen, setRoomQrOpen] = useState(false);
  const [historyOnlyCurrentEvent, setHistoryOnlyCurrentEvent] = useState(true);
  const [historyMineOnly, setHistoryMineOnly] = useState(true);
  const [quickTeamQuery, setQuickTeamQuery] = useState('');
  const workspace = useWorkspace();
  const workspaceId = workspace?.workspace.id ?? null;
  // A scout who joined their team already told us their name there.
  const [scoutProfile, setScoutProfile] = useState(() =>
    normalizeScoutProfile(
      // The server knows a team member only by their workspace name, so that wins
      // over a name typed on this device before joining.
      workspace?.me.display_name || storageGet(SCOUT_PROFILE_STORAGE) || '',
    ),
  );
  const [setupNameRequested] = useState(!scoutProfile);
  const phoneNavRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const nav = phoneNavRef.current;
    if (!isMobileLayout || !nav) return;
    const hero = nav.parentElement?.querySelector<HTMLElement>('.fm-scout-hero');
    const update = () => {
      nav.parentElement?.style.setProperty('--scout-phone-nav-height', `${nav.offsetHeight}px`);
      nav.parentElement?.style.setProperty('--scout-phone-chrome-height', `${nav.offsetHeight + (hero?.offsetHeight ?? 0) + 24}px`);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(nav);
    if (hero) observer.observe(hero);
    return () => observer.disconnect();
  }, [isMobileLayout]);
  const [roomKeyInput, setRoomKeyInput] = useState(() =>
    normalizeRoomKey(window.sessionStorage.getItem(SCOUTING_ROOM_KEY_STORAGE) || ''),
  );
  const [activeRoom, setActiveRoom] = useState<ScoutingRoomMeta | null>(null);
  const [activeRoomAccess, setActiveRoomAccess] = useState<ScoutingRoomAccess | null>(null);
  const [roomPresence, setRoomPresence] = useState<ScoutingRoomPresenceMember[]>([]);
  const [roomAssignments, setRoomAssignments] = useState<ScoutingRoomAssignmentRecord[]>([]);
  const [roomKickPendingProfile, setRoomKickPendingProfile] = useState('');
  const [roomPromotePendingProfile, setRoomPromotePendingProfile] = useState('');
  const [roomDemotePendingProfile, setRoomDemotePendingProfile] = useState('');
  const [roomConnectionState, setRoomConnectionState] = useState<RoomConnectionState>('disconnected');
  const [roomErrorText, setRoomErrorText] = useState('');
  // Leader actions report here, not in roomErrorText: a socket reconnect clears
  // that one, which could wipe "Promotion rejected" before the leader saw it.
  // Each message remembers its room and shows only while that room is open. A
  // "clear on room change" effect used to run late on busy phones and wipe an
  // error the leader had just caused.
  const [roomLeaderActionErrorState, setRoomLeaderActionErrorState] = useState({ roomKey: '', text: '' });
  const activeRoomKeyNormalized = normalizeRoomKey(activeRoom?.room_key || '');
  const setRoomLeaderActionError = (text: string) => setRoomLeaderActionErrorState({ roomKey: activeRoomKeyNormalized, text });
  const roomLeaderActionError = roomLeaderActionErrorState.roomKey === activeRoomKeyNormalized ? roomLeaderActionErrorState.text : '';
  const [roomHttpFallbackActive, setRoomHttpFallbackActive] = useState(false);
  const [roomClientId] = useState(() => getOrCreateScoutingRoomClientId());
  const [roomSocketNonce, setRoomSocketNonce] = useState(0);
  const [eventApiBaselineByTeam, setEventApiBaselineByTeam] = useState<Record<string, EventTeamApiBaseline>>({});
  const [apiSnapshotCache, setApiSnapshotCache] = useState<Record<string, ApiTeamSnapshot | null>>({});
  const [showTeamSummaries, setShowTeamSummaries] = useState(false);
  const [sidebarSection, setSidebarSection] = useState<SidebarSection>(() => mobilePanelPrefs.view === 'saved' ? 'data' : 'setup');
  // A link to one match and team ("Scout team 254") means scout it now, so a
  // phone opens on the board instead of the setup finder.
  const [mobileFinderOpen, setMobileFinderOpen] = useState<boolean>(() =>
    searchParams.get('match') && searchParams.get('team') ? false : mobilePanelPrefs.finderOpen,
  );
  const [mobileScoutSection, setMobileScoutSection] = useState<MobileScoutSection>(() => mobilePanelPrefs.section);
  const [mobileCapturePanel, setMobileCapturePanel] = useState<MobileCapturePanel>(() => mobilePanelPrefs.capture);
  const [mobileScorePanel] = useState<MobileScorePanel>(() => mobilePanelPrefs.score);
  const [mobileCompactMode, setMobileCompactMode] = useState<boolean>(() => readStoredMobileCompactMode());
  const [setupHeaderManuallyCollapsed, setSetupHeaderManuallyCollapsed] = useState(false);
  const setupSectionRef = useRef<HTMLDivElement | null>(null);
  const roomSectionRef = useRef<HTMLDivElement | null>(null);
  const dataSectionRef = useRef<HTMLDivElement | null>(null);
  const restoredRoomRef = useRef(false);
  const roomJoinGenRef = useRef(0);
  const roomReconnectAttemptsRef = useRef(0);
  const roomReconnectTimerRef = useRef<number | null>(null);
  // The open room socket, for live flags; null whenever it isn't connected.
  const roomSocketRef = useRef<WebSocket | null>(null);
  // Leaders hear live flags; scouts with eyes on a robot don't need other people's.
  const hearsLiveFlagsRef = useRef(false);
  const roomAccessRefreshPromiseRef = useRef<Promise<string> | null>(null);
  const floatingTimerRef = useRef<HTMLDivElement | null>(null);
  const floatingTimerDragRef = useRef<{
    mode: 'pointer' | 'touch';
    pointerId: number | null;
    touchId: number | null;
    startClientX: number;
    startClientY: number;
    startX: number;
    startY: number;
  } | null>(null);

  const applyRoomAccess = useCallback((roomKey: string, access: ScoutingRoomAccess | null): void => {
    const normalizedRoomKey = normalizeRoomKey(roomKey);
    if (!normalizedRoomKey) {
      setActiveRoomAccess(null);
      return;
    }
    if (!access || !access.room_access_token) {
      clearStoredRoomAccessToken(normalizedRoomKey);
      setActiveRoomAccess(null);
      return;
    }
    setStoredRoomAccessToken(normalizedRoomKey, access.room_access_token, access.expires_at_unix);
    setActiveRoomAccess(access);
  }, []);

  const resolveRoomAccessToken = useCallback((roomKey: string): string => {
    const normalizedRoomKey = normalizeRoomKey(roomKey);
    if (!normalizedRoomKey) return '';
    if (
      activeRoomAccess &&
      activeRoomAccess.room_access_token &&
      normalizeRoomKey(activeRoom?.room_key || '') === normalizedRoomKey &&
      !roomAccessExpired(activeRoomAccess)
    ) {
      return activeRoomAccess.room_access_token;
    }
    return getStoredRoomAccessToken(normalizedRoomKey);
  }, [activeRoom?.room_key, activeRoomAccess]);

  const refreshRoomAccessSession = useCallback(async (roomKey: string, options?: { silent?: boolean }): Promise<string> => {
    const normalizedRoomKey = normalizeRoomKey(roomKey);
    const normalizedScoutProfile = normalizeScoutProfile(scoutProfile);
    if (!normalizedRoomKey || !normalizedScoutProfile) return '';
    const inFlight = roomAccessRefreshPromiseRef.current;
    if (inFlight) return inFlight;
    const generation = roomJoinGenRef.current;
    const run = (async () => {
      try {
        const response = await createOrJoinScoutingRoom({
          room_key: normalizedRoomKey,
          // A team room belongs to one event; sending the page's newly picked event is a 422.
          event_key: (isTeamRoomKey(normalizedRoomKey) ? activeRoom?.event_key : selectedEventKey || activeRoom?.event_key) || undefined,
          scout_profile: normalizedScoutProfile,
          client_id: roomClientId,
          title: selectedEventKey ? `Scouting ${eventDisplayNameRef.current(selectedEventKey)}` : undefined,
          create_if_missing: false,
          room_access_token: resolveRoomAccessToken(normalizedRoomKey) || undefined,
          timeoutMs: 25000,
        });
        const room = response.room;
        const joinedRoomKey = normalizeRoomKey(room.room_key) || normalizedRoomKey;
        if (generation !== roomJoinGenRef.current) {
          // The scout moved rooms meanwhile; keep the token, leave the page alone.
          return String(response.access?.room_access_token || '').trim();
        }
        setActiveRoom(room);
        applyRoomAccess(joinedRoomKey, response.access || null);
        setRoomPresence(Array.isArray(room.presence) ? room.presence : []);
        setRoomAssignments(Array.isArray(response.assignments) ? response.assignments : []);
        const roomEntries = entriesFromRoomRecords(response.entries || [], joinedRoomKey);
        setEntries((current) => replaceRoomEntries(current, joinedRoomKey, roomEntries));
        setRoomErrorText('');
        if (!options?.silent) {
          setStatusText(`Room session refreshed for ${joinedRoomKey}.`);
        }
        return (
          String(response.access?.room_access_token || '').trim()
          || resolveRoomAccessToken(joinedRoomKey)
        );
      } catch (error) {
        if (!options?.silent) {
          const detail = (error as Error).message || 'Unable to refresh room access.';
          setRoomErrorText(roomRequestErrorMessage(detail, 'Refreshing the room session'));
        }
        return '';
      } finally {
        roomAccessRefreshPromiseRef.current = null;
      }
    })();
    roomAccessRefreshPromiseRef.current = run;
    return run;
  }, [
    activeRoom?.event_key,
    applyRoomAccess,
    resolveRoomAccessToken,
    roomClientId,
    scoutProfile,
    selectedEventKey,
  ]);

  const ensureRoomAccessToken = useCallback(async (roomKey: string): Promise<string> => {
    const resolved = resolveRoomAccessToken(roomKey);
    if (resolved) return resolved;
    return refreshRoomAccessSession(roomKey, { silent: true });
  }, [refreshRoomAccessSession, resolveRoomAccessToken]);

  const ensureSharingAccessRef = useRef(ensureRoomAccessToken);
  ensureSharingAccessRef.current = ensureRoomAccessToken;

  const selectedMatch = useMemo(
    () => scheduleRows.find((row) => row.match_key.toLowerCase() === selectedMatchKey.toLowerCase()) || null,
    [scheduleRows, selectedMatchKey],
  );

  const teamOptions = useMemo(() => parseTeamOptions(selectedMatch), [selectedMatch]);
  const selectedTeam = useMemo(
    () => teamOptions.find((option) => option.team_key === selectedTeamKey) || null,
    [selectedTeamKey, teamOptions],
  );
  const autoScout = useAutoScoutDraft({
    enabled: effectiveCaptureMode === 'auto',
    eventKey: selectedEventKey,
    matchKey: selectedMatchKey,
    teamKey: selectedTeamKey,
    scoutProfile,
    form,
    notes: scoutNotes,
    setForm,
    setNotes: setScoutNotes,
  });

  const eventTeamOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const match of scheduleRows) {
      for (const team of parseTeamOptions(match)) {
        if (!map.has(team.team_key)) {
          map.set(team.team_key, team.team_label || scoutingTeamLabel(team.team_key));
        }
      }
    }
    for (const key of Object.keys(eventApiBaselineByTeam)) {
      const normalized = key.trim().toLowerCase();
      if (!normalized || map.has(normalized)) continue;
      const teamNumber = teamNumberFromTeamKey(normalized);
      map.set(normalized, teamNumber !== null ? `#${teamNumber}` : normalized.toUpperCase());
    }
    return Array.from(map.entries())
      .map(([team_key, team_label]) => ({ team_key, team_label }))
      .sort((a, b) => {
        const aNum = teamNumberFromTeamKey(a.team_key) ?? Number.MAX_SAFE_INTEGER;
        const bNum = teamNumberFromTeamKey(b.team_key) ?? Number.MAX_SAFE_INTEGER;
        if (aNum !== bNum) return aNum - bNum;
        return a.team_key.localeCompare(b.team_key);
      });
  }, [eventApiBaselineByTeam, scheduleRows]);

  const upcomingScheduleTargets = useMemo(() => {
    const nowMs = Date.now();
    return scheduleRows
      .filter((match) => !inferMatchCompleted(match, nowMs))
      .map((match) => ({
        match_key: match.match_key.toLowerCase(),
        match_display: match.display_name,
        scheduled_time: match.scheduled_time,
        teams: parseTeamOptions(match),
      }))
      .sort((a, b) => {
        const aTime = a.scheduled_time || Number.MAX_SAFE_INTEGER;
        const bTime = b.scheduled_time || Number.MAX_SAFE_INTEGER;
        if (aTime !== bTime) return aTime - bTime;
        return a.match_key.localeCompare(b.match_key);
      });
  }, [scheduleRows]);

  const nextMatchTarget = useMemo(() => {
    if (upcomingScheduleTargets.length === 0) return null;
    const currentMatchKey = selectedMatchKey.trim().toLowerCase();
    const currentIndex = upcomingScheduleTargets.findIndex((row) => row.match_key === currentMatchKey);
    if (currentIndex >= 0 && currentIndex < upcomingScheduleTargets.length - 1) {
      return upcomingScheduleTargets[currentIndex + 1];
    }
    return upcomingScheduleTargets[0];
  }, [selectedMatchKey, upcomingScheduleTargets]);

  const nextTeamTarget = useMemo(() => {
    const normalizedSelectedTeam = selectedTeamKey.trim().toLowerCase();
    if (teamOptions.length > 0) {
      const currentIndex = teamOptions.findIndex((team) => team.team_key === normalizedSelectedTeam);
      if (currentIndex >= 0 && currentIndex < teamOptions.length - 1) {
        return {
          match_key: selectedMatchKey.trim().toLowerCase(),
          match_display: selectedMatch?.display_name || selectedMatchKey.toUpperCase(),
          team_key: teamOptions[currentIndex + 1]?.team_key || '',
          team_label: teamOptions[currentIndex + 1]?.team_label || scoutingTeamLabel(teamOptions[currentIndex + 1]?.team_key || ''),
        };
      }
    }
    if (nextMatchTarget && nextMatchTarget.teams.length > 0) {
      const candidateTeam = nextMatchTarget.teams[0];
      return {
        match_key: nextMatchTarget.match_key,
        match_display: nextMatchTarget.match_display,
        team_key: candidateTeam.team_key,
        team_label: candidateTeam.team_label || scoutingTeamLabel(candidateTeam.team_key),
      };
    }
    if (eventTeamOptions.length > 0) {
      const currentIndex = eventTeamOptions.findIndex((team) => team.team_key === normalizedSelectedTeam);
      const fallback = currentIndex >= 0 && currentIndex < eventTeamOptions.length - 1
        ? eventTeamOptions[currentIndex + 1]
        : eventTeamOptions[0];
      if (!fallback) return null;
      return {
        match_key: selectedMatchKey.trim().toLowerCase(),
        match_display: selectedMatch?.display_name || selectedMatchKey.toUpperCase(),
        team_key: fallback.team_key,
        team_label: fallback.team_label || scoutingTeamLabel(fallback.team_key),
      };
    }
    return null;
  }, [eventTeamOptions, nextMatchTarget, selectedMatch?.display_name, selectedMatchKey, selectedTeamKey, teamOptions]);

  const upcomingMatchTargets = useMemo(() => {
    if (!myTeamKey) return [] as Array<{
      match_key: string;
      match_display: string;
      scheduled_time: number | null;
      status: 'upcoming' | 'live' | 'unknown';
      opponents: MatchTeamOption[];
    }>;
    const normalizedMyTeam = myTeamKey.trim().toLowerCase();
    if (!normalizedMyTeam) return [];
    const nowMs = Date.now();
    return scheduleRows
      .map((match) => {
        const alliance = teamAllianceForMatch(match, normalizedMyTeam);
        if (!alliance) return null;
        if (inferMatchCompleted(match, nowMs)) return null;
        const timer = liveTimerLabel(matchStartTime(match), nowMs);
        const opponents = parseTeamOptions(match).filter((team) => team.team_key !== normalizedMyTeam);
        return {
          match_key: match.match_key.toLowerCase(),
          match_display: match.display_name,
          scheduled_time: match.scheduled_time,
          status: timer.state === 'live' ? 'live' : timer.state === 'upcoming' ? 'upcoming' : 'unknown',
          opponents,
        };
      })
      .filter((row): row is {
        match_key: string;
        match_display: string;
        scheduled_time: number | null;
        status: 'upcoming' | 'live' | 'unknown';
        opponents: MatchTeamOption[];
      } => Boolean(row))
      .sort((a, b) => {
        const aTime = a.scheduled_time || Number.MAX_SAFE_INTEGER;
        const bTime = b.scheduled_time || Number.MAX_SAFE_INTEGER;
        if (aTime !== bTime) return aTime - bTime;
        return a.match_key.localeCompare(b.match_key);
      })
      .slice(0, 20);
  }, [myTeamKey, scheduleRows]);

  const upcomingOpponentOptions = useMemo(() => {
    const nextMap = new Map<string, {
      team_key: string;
      team_label: string;
      next_match_key: string;
      next_match_display: string;
      next_scheduled_time: number | null;
      status: 'upcoming' | 'live' | 'unknown';
      appearances: number;
    }>();
    for (const upcoming of upcomingMatchTargets) {
      for (const opponent of upcoming.opponents) {
        const current = nextMap.get(opponent.team_key);
        if (!current) {
          nextMap.set(opponent.team_key, {
            team_key: opponent.team_key,
            team_label: opponent.team_label,
            next_match_key: upcoming.match_key,
            next_match_display: upcoming.match_display,
            next_scheduled_time: upcoming.scheduled_time,
            status: upcoming.status,
            appearances: 1,
          });
          continue;
        }
        current.appearances += 1;
        const currentTime = current.next_scheduled_time || Number.MAX_SAFE_INTEGER;
        const nextTime = upcoming.scheduled_time || Number.MAX_SAFE_INTEGER;
        if (nextTime < currentTime) {
          current.next_match_key = upcoming.match_key;
          current.next_match_display = upcoming.match_display;
          current.next_scheduled_time = upcoming.scheduled_time;
          current.status = upcoming.status;
        }
      }
    }
    return Array.from(nextMap.values()).sort((a, b) => {
      const aTime = a.next_scheduled_time || Number.MAX_SAFE_INTEGER;
      const bTime = b.next_scheduled_time || Number.MAX_SAFE_INTEGER;
      if (aTime !== bTime) return aTime - bTime;
      return a.team_key.localeCompare(b.team_key);
    });
  }, [upcomingMatchTargets]);

  const pointsSummary = useMemo(() => pointsFromForm(form), [form]);
  const hasScoutProfile = scoutProfile.trim().length > 0;

  const driverScore = useMemo(() => driverCompetency(form), [form]);
  const liveManualRating = useMemo(() => manualScoutingRating(form, driverScore), [form, driverScore]);
  const liveOverallScoutRating = useMemo(
    () => overallScoutRating(pointsSummary, liveManualRating, driverScore),
    [driverScore, liveManualRating, pointsSummary],
  );
  const liveRobotRankLevel = useMemo(
    () => scoreTierLevel(liveOverallScoutRating.score_0_100),
    [liveOverallScoutRating.score_0_100],
  );
  const timerPhase = phaseLabelForTimer(timerSec);
  const lastCounterTapAt = useRef(0);
  usePhaseFollow({
    enabled: isMobileLayout && mobileScoutSection === 'capture',
    running: timerRunning,
    phase: timerPhase,
    panel: mobileCapturePanel,
    lastTapAt: lastCounterTapAt,
    onAdvance: setMobileCapturePanel,
  });
  // After the board's own effect, so the long phase buzz is the one the phone plays.
  usePhaseCue({ running: timerRunning, phase: timerPhase, onCue: hapticPhase });
  // A match under way, clock running or paused: the screen stays on until it ends.
  useScreenWakeLock(timerRunning || (timerSec > 0 && timerSec < MATCH_DURATION_SEC));

  /* Which capture card the match is actually in right now.
   *
   * Emphasis is added, never subtracted: the other cards are not dimmed. A
   * scout who is behind on teleop counts while the endgame runs still needs to
   * read them, and reducing contrast on three of four cards to highlight one
   * would fail AA for the sake of a hint. Only applies while the timer runs —
   * a stopped clock has no current phase to point at. */
  const phaseEmphasis = useCallback(
    (cardPhase: 'Auto' | 'Teleop' | 'Endgame') => {
      if (!timerRunning) return '';
      // Anti-defense and mobility are counted through teleop, so they ride with it.
      return timerPhase === cardPhase ? 'scout-phase-now' : '';
    },
    [timerRunning, timerPhase],
  );
  const timerClockLabel = `${String(Math.floor(timerSec / 60)).padStart(2, '0')}:${String(timerSec % 60).padStart(2, '0')}`;
  const timerPhaseState: 'live' | 'upcoming' | 'ended' | 'unknown' = timerPhase === 'Auto'
    ? 'upcoming'
    : timerPhase === 'Teleop'
      ? 'live'
      : timerPhase === 'Endgame'
        ? 'ended'
        : 'unknown';
  const selectedMatchStart = matchStartTime(selectedMatch);
  const liveTimer = useMemo(
    () => liveTimerLabel(selectedMatchStart, Date.now()),
    [selectedMatchStart],
  );
  const showCaptureSection = !isMobileLayout || mobileScoutSection === 'capture';
  const showScoreSection = !isMobileLayout;
  const showHistorySection = !isMobileLayout;
  const showCaptureAutoCard = !isMobileLayout || mobileCapturePanel === 'auto';
  const showCaptureTeleopCard = !isMobileLayout || mobileCapturePanel === 'teleop';
  const showCaptureEndgameCard = !isMobileLayout || mobileCapturePanel === 'endgame';
  const showCaptureMobilityCard = !isMobileLayout;
  const showDesktopStackedAutoEndgame = !isMobileLayout && showCaptureAutoCard && showCaptureEndgameCard;
  const showCaptureStrategyCards = !isMobileLayout;
  const showCaptureNotesCard = !isMobileLayout;
  const showScoreDriverCard = !isMobileLayout;
  const showScorePointsCard = !isMobileLayout;
  const showScoreLiveCard = !isMobileLayout;
  const showScoreSavedCard = !isMobileLayout;
  const showHistorySummariesCard = showTeamSummaries;
  const supportsPointerEvents = typeof window !== 'undefined' && typeof window.PointerEvent !== 'undefined';
  const floatingTimerStyle = floatingTimerPosition
    ? { left: `${Math.round(floatingTimerPosition.x)}px`, top: `${Math.round(floatingTimerPosition.y)}px` }
    : undefined;

  function clampFloatingTimerToViewport(next: FloatingTimerPosition): FloatingTimerPosition {
    if (typeof window === 'undefined') return next;
    const bounds = floatingTimerBounds();
    return {
      x: clampNumber(next.x, bounds.minX, bounds.maxX),
      y: clampNumber(next.y, bounds.minY, bounds.maxY),
    };
  }

  function beginFloatingTimerDrag(
    startClientX: number,
    startClientY: number,
    options: { mode: 'pointer'; pointerId: number } | { mode: 'touch'; touchId: number },
  ) {
    const docked = floatingTimerRef.current?.getBoundingClientRect();
    const start = clampFloatingTimerToViewport(floatingTimerPosition ?? { x: docked?.left ?? 0, y: docked?.top ?? 0 });
    floatingTimerDragRef.current = {
      mode: options.mode,
      pointerId: options.mode === 'pointer' ? options.pointerId : null,
      touchId: options.mode === 'touch' ? options.touchId : null,
      startClientX,
      startClientY,
      startX: start.x,
      startY: start.y,
    };
    setFloatingTimerDragging(true);
  }

  function handleFloatingTimerDragStart(event: React.PointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    beginFloatingTimerDrag(event.clientX, event.clientY, { mode: 'pointer', pointerId: event.pointerId });
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  }

  function handleFloatingTimerTouchStart(event: React.TouchEvent<HTMLDivElement>) {
    // Modern mobile browsers emit pointer events; avoid dual-start conflicts.
    if (supportsPointerEvents) return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    beginFloatingTimerDrag(touch.clientX, touch.clientY, { mode: 'touch', touchId: touch.identifier });
    event.preventDefault();
  }

  const roomLeaderProfile = normalizeScoutProfile(
    String(activeRoom?.leader_scout_profile || activeRoom?.created_by || ''),
  );
  const roomCreatorProfile = normalizeScoutProfile(String(activeRoom?.created_by || ''));
  const secondaryLeaderProfiles = useMemo(() => {
    const rawProfiles = Array.isArray(activeRoom?.secondary_leader_scout_profiles)
      ? activeRoom.secondary_leader_scout_profiles
      : [];
    const creatorLookup = roomCreatorProfile.toLowerCase();
    const next: string[] = [];
    const seen = new Set<string>();
    for (const raw of rawProfiles) {
      const normalized = normalizeScoutProfile(String(raw || ''));
      const lookup = normalized.toLowerCase();
      if (!lookup || lookup === creatorLookup || seen.has(lookup)) continue;
      seen.add(lookup);
      next.push(normalized);
    }
    return next.sort((a, b) => a.localeCompare(b));
  }, [activeRoom?.secondary_leader_scout_profiles, roomCreatorProfile]);
  const roomOwnerLookups = useMemo(() => {
    const lookups = new Set<string>();
    const creatorLookup = roomCreatorProfile.toLowerCase();
    if (creatorLookup) lookups.add(creatorLookup);
    for (const profile of secondaryLeaderProfiles) {
      const lookup = normalizeScoutProfile(profile).toLowerCase();
      if (lookup) lookups.add(lookup);
    }
    return lookups;
  }, [roomCreatorProfile, secondaryLeaderProfiles]);
  const hasRoomOwnerAuthority = useMemo(() => {
    const scoutLookup = normalizeScoutProfile(scoutProfile).toLowerCase();
    if (!scoutLookup) return false;
    const explicitRole = String(activeRoomAccess?.room_role || activeRoom?.room_role || '').trim().toLowerCase();
    if (explicitRole === 'owner') return true;
    if (roomOwnerLookups.has(scoutLookup)) return true;
    const activeLeaderLookup = normalizeScoutProfile(roomLeaderProfile).toLowerCase();
    return Boolean(activeLeaderLookup) && activeLeaderLookup === scoutLookup;
  }, [activeRoom?.room_role, activeRoomAccess?.room_role, roomLeaderProfile, roomOwnerLookups, scoutProfile]);
  const promotableRoomMembers = useMemo(() => {
    if (!hasRoomOwnerAuthority) return [] as Array<{ scout_profile: string; connections: number }>;
    const myLookup = normalizeScoutProfile(scoutProfile).toLowerCase();
    const byLookup = new Map<string, { scout_profile: string; connections: number }>();
    for (const member of roomPresence) {
      const profile = normalizeScoutProfile(member.scout_profile);
      const lookup = profile.toLowerCase();
      if (!lookup || lookup === myLookup || roomOwnerLookups.has(lookup)) continue;
      const connections = Math.max(0, Number(member.connections || 0));
      const existing = byLookup.get(lookup);
      if (!existing || connections > existing.connections) {
        byLookup.set(lookup, { scout_profile: profile, connections });
      }
    }
    return Array.from(byLookup.values()).sort((a, b) => a.scout_profile.localeCompare(b.scout_profile));
  }, [hasRoomOwnerAuthority, roomOwnerLookups, roomPresence, scoutProfile]);

  const kickableRoomMembers = useMemo(() => {
    if (!hasRoomOwnerAuthority) return [] as Array<{ scout_profile: string; connections: number }>;
    const myLookup = normalizeScoutProfile(scoutProfile).toLowerCase();
    return roomPresence
      .map((member) => ({
        scout_profile: normalizeScoutProfile(member.scout_profile),
        connections: Math.max(0, Number(member.connections || 0)),
      }))
      .filter((member) => {
        const lookup = member.scout_profile.toLowerCase();
        return Boolean(lookup) && lookup !== myLookup;
      })
      .sort((a, b) => a.scout_profile.localeCompare(b.scout_profile));
  }, [hasRoomOwnerAuthority, roomPresence, scoutProfile]);
  const demotableSecondaryLeaders = useMemo(() => {
    if (!hasRoomOwnerAuthority) return [] as string[];
    const myLookup = normalizeScoutProfile(scoutProfile).toLowerCase();
    return secondaryLeaderProfiles
      .filter((profile) => normalizeScoutProfile(profile).toLowerCase() !== myLookup)
      .sort((a, b) => a.localeCompare(b));
  }, [hasRoomOwnerAuthority, scoutProfile, secondaryLeaderProfiles]);

  const myRoomAssignments = useMemo(() => {
    const myLookup = normalizeScoutProfile(scoutProfile).toLowerCase();
    if (!myLookup) return [] as Array<{
      assignment_id: number;
      match_key: string;
      team_key: string;
      match_display: string;
      team_display: string;
      match_order: number;
    }>;
    const scheduleIndexByMatch = new Map<string, { row: EventScheduleItem; index: number }>();
    scheduleRows.forEach((row, index) => {
      const key = String(row.match_key || '').trim().toLowerCase();
      if (!key || scheduleIndexByMatch.has(key)) return;
      scheduleIndexByMatch.set(key, { row, index });
    });
    const scoped = roomAssignments.filter((row) => {
      const assignedLookup = normalizeScoutProfile(String(row.assigned_scout_profile || '')).toLowerCase();
      if (!assignedLookup || assignedLookup !== myLookup) return false;
      if (selectedEventKey && row.event_key && String(row.event_key).toLowerCase() !== selectedEventKey.toLowerCase()) {
        return false;
      }
      return true;
    });
    return scoped
      .map((row) => {
        const matchKey = String(row.match_key || '').trim().toLowerCase();
        const teamKey = String(row.team_key || '').trim().toLowerCase();
        const scheduleRow = scheduleIndexByMatch.get(matchKey)?.row || null;
        const matchDisplay = scheduleRow?.display_name || matchKey.toUpperCase();
        const teamNumber = teamNumberFromTeamKey(teamKey);
        return {
          assignment_id: Number(row.id || 0),
          match_key: matchKey,
          team_key: teamKey,
          match_display: matchDisplay,
          team_display: teamNumber !== null ? `#${teamNumber}` : scoutingTeamLabel(teamKey),
          match_order: scheduleIndexByMatch.get(matchKey)?.index ?? Number.MAX_SAFE_INTEGER,
        };
      })
      .sort((a, b) => {
        if (a.match_order !== b.match_order) return a.match_order - b.match_order;
        if (a.match_key !== b.match_key) return a.match_key.localeCompare(b.match_key);
        return a.team_key.localeCompare(b.team_key);
      });
  }, [roomAssignments, scheduleRows, scoutProfile, selectedEventKey]);

  const scopedEntries = useMemo(() => {
    const activeRoomKey = normalizeRoomKey(activeRoom?.room_key || '');
    let filtered: SavedScoutingEntry[];
    if (historyMineOnly) {
      // Only my entries regardless of room
      filtered = entries.filter((entry) => normalizeScoutProfile(entry.scout_profile) === scoutProfile);
    } else if (activeRoomKey) {
      // Show my entries + entries that belong to the active room (from any scout)
      filtered = entries.filter((entry) => {
        const isMyEntry = normalizeScoutProfile(entry.scout_profile) === scoutProfile;
        const isRoomEntry = normalizeRoomKey(entry.room_key || '') === activeRoomKey;
        return isMyEntry || isRoomEntry;
      });
    } else {
      // No room active — only show my entries (no team context to share)
      filtered = entries.filter((entry) => normalizeScoutProfile(entry.scout_profile) === scoutProfile);
    }
    const byEvent = historyOnlyCurrentEvent && selectedEventKey
      ? filtered.filter((entry) => entry.event_key === selectedEventKey)
      : filtered;
    return byEvent;
  }, [entries, historyMineOnly, historyOnlyCurrentEvent, scoutProfile, selectedEventKey, activeRoom?.room_key]);

  const visibleEntries = useMemo(() => scopedEntries.slice(0, 100), [scopedEntries]);

  const selectedTeamMatchPerformance = useMemo(() => {
    if (!selectedTeamKey || !selectedEventKey) return [] as TeamMatchPerformanceRow[];
    const normalizedTeamKey = selectedTeamKey.trim().toLowerCase();
    if (!normalizedTeamKey) return [];
    const byMatch = new Map<string, SavedScoutingEntry[]>();
    for (const entry of entries) {
      if (entry.event_key !== selectedEventKey || entry.team_key !== normalizedTeamKey) continue;
      const key = entry.match_key.trim().toLowerCase();
      const list = byMatch.get(key) || [];
      list.push(entry);
      byMatch.set(key, list);
    }
    const nowMs = Date.now();
    return scheduleRows
      .map((match) => {
        const alliance = teamAllianceForMatch(match, normalizedTeamKey);
        if (!alliance) return null;
        const timer = liveTimerLabel(matchStartTime(match), nowMs);
        const completed = inferMatchCompleted(match, nowMs);
        const status: TeamMatchPerformanceRow['status'] = completed
          ? 'completed'
          : timer.state === 'live'
            ? 'live'
            : timer.state === 'upcoming'
              ? 'upcoming'
              : 'unknown';
        const winnerAlliance = inferWinnerAlliance(match, nowMs);
        const matchEntries = byMatch.get(match.match_key.toLowerCase()) || [];
        const overallValues = matchEntries.map((entry) => entry.overall_scout_rating.score_0_100);
        const manualValues = matchEntries.map((entry) => entry.manual_rating.score_0_100);
        const apiValues = matchEntries
          .map((entry) => entry.scouting_api_rating?.score_0_100 ?? null)
          .filter((value): value is number => typeof value === 'number');
        const pointValues = matchEntries.map((entry) => entry.points.total);
        const latestNote = matchEntries
          .slice()
          .sort((a, b) => b.saved_at_ms - a.saved_at_ms)
          .map((entry) => entry.notes)
          .find((value) => value.trim().length > 0) || null;
        const redScore = parseNumber(match.red_score);
        const blueScore = parseNumber(match.blue_score);
        const allianceScore = alliance === 'red' ? redScore : blueScore;
        const opponentScore = alliance === 'red' ? blueScore : redScore;
        return {
          match_key: match.match_key.toLowerCase(),
          match_display: match.display_name,
          comp_level: compLevelLabel(match.comp_level),
          scheduled_time: match.scheduled_time,
          status,
          alliance,
          alliance_score: allianceScore,
          opponent_score: opponentScore,
          winner_alliance: winnerAlliance,
          scout_reports: matchEntries.length,
          overall_scout_avg_0_100:
            overallValues.length > 0
              ? Number((overallValues.reduce((sum, value) => sum + value, 0) / overallValues.length).toFixed(1))
              : null,
          manual_avg_0_100:
            manualValues.length > 0
              ? Number((manualValues.reduce((sum, value) => sum + value, 0) / manualValues.length).toFixed(1))
              : null,
          scouting_api_avg_0_100:
            apiValues.length > 0
              ? Number((apiValues.reduce((sum, value) => sum + value, 0) / apiValues.length).toFixed(1))
              : null,
          avg_points_total:
            pointValues.length > 0
              ? Number((pointValues.reduce((sum, value) => sum + value, 0) / pointValues.length).toFixed(1))
              : null,
          latest_note: latestNote,
        } satisfies TeamMatchPerformanceRow;
      })
      .filter((value): value is TeamMatchPerformanceRow => Boolean(value))
      .sort((a, b) => {
        const aTime = a.scheduled_time || Number.MAX_SAFE_INTEGER;
        const bTime = b.scheduled_time || Number.MAX_SAFE_INTEGER;
        if (aTime !== bTime) return aTime - bTime;
        return a.match_key.localeCompare(b.match_key);
      });
  }, [entries, scheduleRows, selectedEventKey, selectedTeamKey]);

  const latestSavedEntry = useMemo(
    () => entries.find((entry) => entry.id === lastSavedEntryId) || null,
    [entries, lastSavedEntryId],
  );

  const teamRollups = useMemo(() => {
    const rollupMap = new Map<string, {
      team_key: string;
      team_label: string;
      latest_event_key: string;
      latest_match_key: string;
      latest_match_display: string;
      latest_saved_at_ms: number;
      entries_count: number;
      sum_total: number;
      sum_driver: number;
      sum_manual: number;
      sum_overall: number;
      sum_api: number;
      api_count: number;
      strong_count: number;
      risk_count: number;
      notes_count: number;
    }>();

    for (const entry of scopedEntries) {
      const key = entry.team_key;
      if (!key) continue;
      const row = rollupMap.get(key) || {
        team_key: entry.team_key,
        team_label: entry.team_label,
        latest_event_key: entry.event_key,
        latest_match_key: entry.match_key,
        latest_match_display: entry.match_display,
        latest_saved_at_ms: entry.saved_at_ms,
        entries_count: 0,
        sum_total: 0,
        sum_driver: 0,
        sum_manual: 0,
        sum_overall: 0,
        sum_api: 0,
        api_count: 0,
        strong_count: 0,
        risk_count: 0,
        notes_count: 0,
      };
      row.entries_count += 1;
      row.sum_total += entry.points.total;
      row.sum_driver += entry.driver_competency.score_0_100;
      row.sum_manual += entry.manual_rating.score_0_100;
      row.sum_overall += entry.overall_scout_rating.score_0_100;
      if (entry.scouting_api_rating) {
        row.sum_api += entry.scouting_api_rating.score_0_100;
        row.api_count += 1;
      }
      if (entry.manual_rating.score_0_100 >= 75) row.strong_count += 1;
      if (entry.manual_rating.score_0_100 <= 48) row.risk_count += 1;
      if (entry.notes.trim()) row.notes_count += 1;
      if (entry.saved_at_ms >= row.latest_saved_at_ms) {
        row.latest_saved_at_ms = entry.saved_at_ms;
        row.latest_event_key = entry.event_key;
        row.latest_match_key = entry.match_key;
        row.latest_match_display = entry.match_display;
        row.team_label = entry.team_label;
      }
      rollupMap.set(key, row);
    }

    const normalized = Array.from(rollupMap.values()).map((row) => {
      const avgApi = row.api_count > 0 ? row.sum_api / row.api_count : null;
      const avgOverall = row.sum_overall / row.entries_count;
      let headUp = 'Balanced so far; one more scout report would firm it up.';
      if (avgApi !== null && avgApi >= 80) {
        headUp = "High priority: your scouting and official data agree they're strong.";
      } else if (avgOverall >= 82) {
        headUp = 'High priority from your scouts; check how they fit your alliance.';
      } else if (row.strong_count >= Math.ceil(row.entries_count * 0.6)) {
        headUp = 'Consistently strong manual reports from scouts.';
      } else if (row.risk_count >= Math.ceil(row.entries_count * 0.45)) {
        headUp = 'Frequent risk flags in scouting reports; confirm them with another scout before picking.';
      }
      return {
        team_key: row.team_key,
        team_label: row.team_label,
        entries_count: row.entries_count,
        latest_event_key: row.latest_event_key,
        latest_match_key: row.latest_match_key,
        latest_match_display: row.latest_match_display,
        latest_saved_at_ms: row.latest_saved_at_ms,
        avg_points_total: Number((row.sum_total / row.entries_count).toFixed(1)),
        avg_driver_0_100: Number((row.sum_driver / row.entries_count).toFixed(1)),
        avg_manual_0_100: Number((row.sum_manual / row.entries_count).toFixed(1)),
        avg_overall_scout_0_100: Number(avgOverall.toFixed(1)),
        avg_scouting_api_0_100: avgApi === null ? null : Number(avgApi.toFixed(1)),
        head_up: headUp,
        notes_count: row.notes_count,
      } satisfies TeamRollup;
    });

    const query = quickTeamQuery.trim().toLowerCase();
    const filtered = !query
      ? normalized
      : normalized.filter((row) => row.team_key.includes(query) || row.team_label.toLowerCase().includes(query));

    return filtered.sort((a, b) => {
      const aScore = a.avg_overall_scout_0_100;
      const bScore = b.avg_overall_scout_0_100;
      if (aScore !== bScore) return bScore - aScore;
      return b.latest_saved_at_ms - a.latest_saved_at_ms;
    });
  }, [quickTeamQuery, scopedEntries]);

  const teamSummaries = useMemo(() => {
    const grouped = new Map<string, SavedScoutingEntry[]>();
    for (const entry of scopedEntries) {
      const key = entry.team_key;
      if (!key) continue;
      const list = grouped.get(key) || [];
      list.push(entry);
      grouped.set(key, list);
    }

    const rows: TeamSummaryRow[] = [];
    for (const [teamKey, teamEntries] of grouped.entries()) {
      const sorted = teamEntries.slice().sort((a, b) => b.saved_at_ms - a.saved_at_ms);
      const latest = sorted[0];
      if (!latest) continue;
      const overallAvg =
        teamEntries.reduce((sum, entry) => sum + entry.overall_scout_rating.score_0_100, 0) / teamEntries.length;
      const manualAvg = teamEntries.reduce((sum, entry) => sum + entry.manual_rating.score_0_100, 0) / teamEntries.length;
      const driverAvg = teamEntries.reduce((sum, entry) => sum + entry.driver_competency.score_0_100, 0) / teamEntries.length;
      const pointsAvg = teamEntries.reduce((sum, entry) => sum + entry.points.total, 0) / teamEntries.length;
      const apiValues = teamEntries
        .map((entry) => entry.scouting_api_rating?.score_0_100 ?? null)
        .filter((value): value is number => typeof value === 'number');
      const apiAvg = apiValues.length > 0 ? apiValues.reduce((sum, value) => sum + value, 0) / apiValues.length : null;
      const endgameModeCounts = new Map<EndgameMode, number>();
      for (const entry of teamEntries) {
        const mode = entry.form.endgame_mode;
        endgameModeCounts.set(mode, (endgameModeCounts.get(mode) || 0) + 1);
      }
      const preferredEndgame = Array.from(endgameModeCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || 'none';
      const noteSet = new Set<string>();
      for (const entry of sorted) {
        if (!entry.notes.trim()) continue;
        noteSet.add(entry.notes.trim());
        if (noteSet.size >= 3) break;
      }
      const notes = Array.from(noteSet);
      const summary =
        `${scoutingTeamLabel(latest.team_key)} averages ${overallAvg.toFixed(1)} overall (scout data)` +
        `, ${manualAvg.toFixed(1)} manual` +
        `${apiAvg !== null ? ` / ${apiAvg.toFixed(1)} Scout+API` : ''}` +
        ` across ${teamEntries.length} report${teamEntries.length === 1 ? '' : 's'}, with ${pointsAvg.toFixed(1)} avg points, ` +
        `${driverAvg.toFixed(1)} driver score, and typical endgame: ${ENDGAME_LABELS[preferredEndgame]}.`;

      rows.push({
        team_key: teamKey,
        team_label: latest.team_label,
        reports: teamEntries.length,
        avg_overall_scout_0_100: Number(overallAvg.toFixed(1)),
        avg_manual_0_100: Number(manualAvg.toFixed(1)),
        avg_scouting_api_0_100: apiAvg === null ? null : Number(apiAvg.toFixed(1)),
        avg_driver_0_100: Number(driverAvg.toFixed(1)),
        avg_points_total: Number(pointsAvg.toFixed(1)),
        endgame_mode: preferredEndgame,
        summary,
        notes,
      });
    }

    return rows.sort((a, b) => {
      const aScore = a.avg_overall_scout_0_100;
      const bScore = b.avg_overall_scout_0_100;
      if (aScore !== bScore) return bScore - aScore;
      return b.reports - a.reports;
    });
  }, [scopedEntries]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try { window.localStorage.setItem(
      SCOUTING_MOBILE_COMPACT_STORAGE,
      mobileCompactMode ? 'true' : 'false',
    ); } catch { /* Layout preferences can remain in memory. */ }
  }, [mobileCompactMode]);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;

    // The product shell scrolls on its own root element (not `.ps-content`,
    // which is in-flow and never scrolls). Resolve the real scrolling ancestor
    // from the content node so the auto-collapse actually fires; fall back to
    // the document scroller so focused fields clear the top bar.
    const contentNode = document.querySelector('.ps-content') as HTMLElement | null;
    const resolveScroller = (): HTMLElement => {
      let node: HTMLElement | null = contentNode?.parentElement ?? null;
      while (node && node !== document.body) {
        const style = getComputedStyle(node);
        const oy = style.overflowY;
        if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight > node.clientHeight + 4) {
          return node;
        }
        node = node.parentElement;
      }
      return (document.scrollingElement as HTMLElement) || document.documentElement;
    };
    const scrollContainer = resolveScroller();
    const previousScrollPaddingTop = scrollContainer.style.scrollPaddingTop;
    const topbarHeight = document.querySelector('.ps-topbar')?.getBoundingClientRect().height ?? 0;
    const setupHeaderHeight = !isMobileLayout
      ? document.querySelector('.finder-sidebar-header.scout-sidebar-hub')?.getBoundingClientRect().height ?? 0
      : 0;
    scrollContainer.style.scrollPaddingTop = `${Math.ceil(topbarHeight + setupHeaderHeight + 16)}px`;
    // Slide the sticky controls out of view without changing their layout size.
    // Direction hysteresis absorbs tiny reversals and inertial-scroll noise.
    const nav = phoneNavRef.current;
    const layout = nav?.parentElement;
    const hero = layout?.querySelector<HTMLElement>('.fm-scout-hero');
    let hidden = false;
    let anchorY = Math.max(0, scrollContainer.scrollTop);
    let frame = 0;
    const setHidden = (next: boolean) => {
      if (next === hidden) return;
      hidden = next;
      layout?.classList.toggle(styles.chromeHidden, next);
      if (nav) nav.inert = next;
      if (hero) hero.inert = next;
    };
    const update = () => {
      frame = 0;
      const maxY = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight);
      const y = Math.min(maxY, Math.max(0, scrollContainer.scrollTop));
      if (y <= 24) {
        setHidden(false);
        anchorY = y;
        return;
      }
      if (hidden) {
        anchorY = Math.max(anchorY, y);
        if (anchorY - y >= 64) {
          setHidden(false);
          anchorY = y;
        }
      } else {
        anchorY = Math.min(anchorY, y);
        if (y > 160 && y - anchorY >= 48) {
          setHidden(true);
          anchorY = y;
        }
      }
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const target = scrollContainer === document.scrollingElement ? window : scrollContainer;
    if (isMobileLayout) target.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      target.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
      layout?.classList.remove(styles.chromeHidden);
      if (nav) nav.inert = false;
      if (hero) hero.inert = false;
      scrollContainer.style.scrollPaddingTop = previousScrollPaddingTop;
    };
  }, [isMobileLayout, mobileFinderOpen]);

  useEffect(() => {
    if (!isMobileLayout) return;
    setSetupHeaderManuallyCollapsed(false);
  }, [isMobileLayout, mobileFinderOpen]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(
        SCOUTING_MOBILE_PANEL_PREFS_STORAGE,
        JSON.stringify({
          view: !mobileFinderOpen ? 'scout' : sidebarSection === 'data' ? 'saved' : 'robot',
          finderOpen: mobileFinderOpen,
          section: mobileScoutSection,
          capture: mobileCapturePanel,
          score: mobileScorePanel,
        } satisfies StoredMobilePanelPrefs),
      );
    } catch {
      // ignore storage failures
    }
  }, [mobileCapturePanel, mobileFinderOpen, mobileScoutSection, mobileScorePanel, sidebarSection]);


  useEffect(() => {
    if (!floatingTimerDragging) return;
    // A press on the docked clock isn't a drag until it moves.
    const movedEnough = (dx: number, dy: number) => floatingTimerPosition !== null || Math.hypot(dx, dy) > 4;
    const onPointerMove = (event: PointerEvent) => {
      const drag = floatingTimerDragRef.current;
      if (!drag || drag.mode !== 'pointer' || drag.pointerId !== event.pointerId) return;
      if (!movedEnough(event.clientX - drag.startClientX, event.clientY - drag.startClientY)) return;
      const next = clampFloatingTimerToViewport({
        x: drag.startX + (event.clientX - drag.startClientX),
        y: drag.startY + (event.clientY - drag.startClientY),
      });
      setFloatingTimerPosition(next);
      if (event.pointerType === 'touch') {
        event.preventDefault();
      }
    };
    const onPointerEnd = (event: PointerEvent) => {
      const drag = floatingTimerDragRef.current;
      if (!drag || drag.mode !== 'pointer' || drag.pointerId !== event.pointerId) return;
      floatingTimerDragRef.current = null;
      setFloatingTimerDragging(false);
    };
    const onTouchMove = (event: TouchEvent) => {
      const drag = floatingTimerDragRef.current;
      if (!drag || drag.mode !== 'touch') return;
      const touch = Array.from(event.changedTouches).find((item) => item.identifier === drag.touchId);
      if (!touch) return;
      if (!movedEnough(touch.clientX - drag.startClientX, touch.clientY - drag.startClientY)) return;
      const next = clampFloatingTimerToViewport({
        x: drag.startX + (touch.clientX - drag.startClientX),
        y: drag.startY + (touch.clientY - drag.startClientY),
      });
      setFloatingTimerPosition(next);
      event.preventDefault();
    };
    const onTouchEnd = (event: TouchEvent) => {
      const drag = floatingTimerDragRef.current;
      if (!drag || drag.mode !== 'touch') return;
      const ended = Array.from(event.changedTouches).some((item) => item.identifier === drag.touchId);
      if (!ended) return;
      floatingTimerDragRef.current = null;
      setFloatingTimerDragging(false);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
    if (!supportsPointerEvents) {
      window.addEventListener('touchmove', onTouchMove, { passive: false });
      window.addEventListener('touchend', onTouchEnd);
      window.addEventListener('touchcancel', onTouchEnd);
    }
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      if (!supportsPointerEvents) {
        window.removeEventListener('touchmove', onTouchMove);
        window.removeEventListener('touchend', onTouchEnd);
        window.removeEventListener('touchcancel', onTouchEnd);
      }
    };
  }, [floatingTimerDragging, floatingTimerPosition, supportsPointerEvents]);

  useEffect(() => {
    storageSet(SCOUTING_TIMER_FLOAT_STORAGE, JSON.stringify(floatingTimerPosition));
  }, [floatingTimerPosition]);

  useEffect(() => {
    const onResize = () => {
      setFloatingTimerPosition((current) => (current ? clampFloatingTimerToViewport(current) : current));
    };
    onResize();
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    try {
      setItemMakingRoom(scoutingEntriesStorageKey(entriesWorkspaceRef.current), JSON.stringify(entries));
      setEntryStorageFailed(false);
    } catch {
      setEntryStorageFailed(true);
    }
  }, [entries]);

  useEffect(() => {
    try {
      if (scoutProfile) window.localStorage.setItem(SCOUT_PROFILE_STORAGE, scoutProfile);
      else storageRemove(SCOUT_PROFILE_STORAGE);
    } catch { /* The current profile remains usable. */ }
  }, [scoutProfile]);

  useEffect(() => {
    try {
      if (myTeamKey) window.localStorage.setItem(SCOUT_MY_TEAM_STORAGE, myTeamKey);
      else storageRemove(SCOUT_MY_TEAM_STORAGE);
    } catch { /* The current team remains usable. */ }
  }, [myTeamKey]);

  // Global search or a link to a specific match/team while Scouting is open
  // changes only the query string; the writer below used to put the old
  // selection straight back. Drafts are per match, so following the link is
  // as safe as picking it in the dropdown.
  const urlSync = useExternalSearchSync(searchParams, (params) => {
    const urlEvent = normalizeEventKeyInput(params.get('event') || '');
    const urlMatch = normalizeEventKeyInput(params.get('match') || '');
    const urlTeam = (params.get('team') || '').trim().toLowerCase();
    const urlMyTeam = (params.get('my_team') || '').trim().toLowerCase();
    if (urlEvent && urlEvent !== selectedEventKey) {
      setEventInput(urlEvent);
      setSelectedEventKey(urlEvent);
      setEventFetchCtr((c) => c + 1);
    }
    if (urlMatch) setSelectedMatchKey(urlMatch);
    if (urlTeam) setSelectedTeamKey(urlTeam);
    if (urlMatch && urlTeam) setMobileFinderOpen(false);
    if (urlMyTeam) setMyTeamKey(urlMyTeam);
  });

  useEffect(() => {
    if (!urlSync.shouldWrite()) return;
    const next = new URLSearchParams();
    if (selectedEventKey) next.set('event', selectedEventKey);
    if (selectedMatchKey) next.set('match', selectedMatchKey);
    if (selectedTeamKey) next.set('team', selectedTeamKey);
    if (myTeamKey) next.set('my_team', myTeamKey);
    const nextValue = next.toString();
    if (nextValue !== searchParams.toString()) {
      urlSync.markWritten(nextValue);
      setSearchParams(next, { replace: true });
    }
    writeCenterContext({
      eventKey: selectedEventKey,
      matchKey: selectedMatchKey,
      teamKey: selectedTeamKey,
      sourcePath: '/scouting',
    });
  }, [myTeamKey, searchParams, selectedEventKey, selectedMatchKey, selectedTeamKey, setSearchParams, urlSync]);

  useEffect(() => {
    const activeRoomKey = normalizeRoomKey(activeRoom?.room_key || '');
    try {
      // Legacy cleanup: room restore is session-scoped now, not cross-session.
      storageRemove(SCOUTING_ROOM_KEY_STORAGE);
    } catch {
      // ignore storage failures
    }
    // Do not clear session-scoped room key during route/tab switches.
    // It should persist for the browser tab lifetime and only be cleared on explicit leave.
    if (!activeRoomKey) return;
    window.sessionStorage.setItem(SCOUTING_ROOM_KEY_STORAGE, activeRoomKey);
  }, [activeRoom?.room_key]);

  useEffect(() => {
    if (restoredRoomRef.current) return;
    const storedRoomKey = normalizeRoomKey(window.sessionStorage.getItem(SCOUTING_ROOM_KEY_STORAGE) || '');
    // Rooms belong to a team workspace; without one there is nothing to restore.
    // Team rooms rejoin through the team-room join below, for whichever event is picked now.
    // Restoring one here sent the new event with the old event's room (422 on every visit).
    if (!storedRoomKey || !getWorkspaceToken() || isTeamRoomKey(storedRoomKey)) {
      restoredRoomRef.current = true;
      return;
    }
    if (!hasScoutProfile) {
      setRoomErrorText('Enter your scout name before restoring a room.');
      return;
    }
    restoredRoomRef.current = true;
    let cancelled = false;
    roomJoinGenRef.current += 1;
    const generation = roomJoinGenRef.current;
    setRoomKeyInput(storedRoomKey);
    setRoomErrorText('');
    void (async () => {
      try {
        const storedAccessToken = getStoredRoomAccessToken(storedRoomKey);
        const response = await createOrJoinScoutingRoom({
          room_key: storedRoomKey,
          event_key: selectedEventKey || undefined,
          scout_profile: scoutProfile,
          client_id: roomClientId,
          title: selectedEventKey ? `Scouting ${eventDisplayNameRef.current(selectedEventKey)}` : undefined,
          create_if_missing: false,
          room_access_token: storedAccessToken || undefined,
          timeoutMs: 25000,
        });
        if (cancelled || generation !== roomJoinGenRef.current) return;
        const room = response.room;
        const joinedRoomKey = normalizeRoomKey(room.room_key);
        setActiveRoom(room);
        applyRoomAccess(joinedRoomKey, response.access || null);
        setRoomKeyInput(joinedRoomKey || room.room_key);
        setRoomPresence(Array.isArray(room.presence) ? room.presence : []);
        setRoomAssignments(Array.isArray(response.assignments) ? response.assignments : []);
        const roomEntries = entriesFromRoomRecords(response.entries || [], joinedRoomKey);
        setEntries((current) => replaceRoomEntries(current, joinedRoomKey, roomEntries));
        setHistoryMineOnly(false);
        setRoomSocketNonce((current) => current + 1);
        setStatusText(`Restored room ${room.room_key}.`);
      } catch (error) {
        if (cancelled || generation !== roomJoinGenRef.current) return;
        const detail = roomRequestErrorMessage(
          (error as Error).message || 'Unable to restore scouting room.',
          'Restoring the scouting room',
        );
        if (detail.toLowerCase().includes('not found')) {
          try {
            window.sessionStorage.removeItem(SCOUTING_ROOM_KEY_STORAGE);
          } catch {
            // ignore storage failures
          }
          setRoomKeyInput('');
        }
        setRoomErrorText(detail);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyRoomAccess, hasScoutProfile, roomClientId, scoutProfile, selectedEventKey]);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setLoadingSuggested(true);
      try {
        const payload = await getSuggestedEvents(CURRENT_SEASON_YEAR, FALLBACK_SEASON_YEAR, 80);
        if (cancelled) return;
        if (!selectedEventKey && payload.events.length > 0) {
          const nextEventKey = normalizeEventKeyInput(payload.events[0].event_key);
          setEventInput(nextEventKey);
          setSelectedEventKey(nextEventKey);
        }
      } catch (error) {
        if (cancelled) return;
        setErrorText((error as Error).message || 'Unable to load suggested events.');
      } finally {
        if (!cancelled) setLoadingSuggested(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [selectedEventKey]);

  useEffect(() => {
    if (!selectedEventKey) {
      setScheduleRows([]);
      setScheduleName(null);
      return;
    }
    let cancelled = false;
    async function run() {
      setLoadingSchedule(true);
      setErrorText('');
      try {
        const payload = await getEventSchedule(selectedEventKey, false);
        if (cancelled) return;
        const rows = payload.matches || [];
        setScheduleRows(rows);
        setScheduleName(payload.event_name || null);
        // A loaded schedule isn't news to a scout, and this line took the Save header's one
        // message slot. Only an empty schedule is worth saying.
        setStatusText(rows.length > 0 ? '' : 'This event has no match schedule yet.');
        setSelectedMatchKey((current) => {
          const normalizedCurrent = current.trim().toLowerCase();
          if (normalizedCurrent && rows.some((row) => row.match_key.toLowerCase() === normalizedCurrent)) {
            return normalizedCurrent;
          }
          return preferredMatchKey(rows).toLowerCase();
        });
      } catch (error) {
        if (cancelled) return;
        setScheduleRows([]);
        setScheduleName(null);
        setErrorText((error as Error).message || 'Unable to load the match schedule. Try again.');
      } finally {
        if (!cancelled) setLoadingSchedule(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [selectedEventKey, eventFetchCtr]);

  useEffect(() => {
    if (!selectedEventKey) {
      setEventApiBaselineByTeam({});
      setEventIntelError('');
      return;
    }
    let cancelled = false;
    async function run() {
      setLoadingEventIntel(true);
      setEventIntelError('');
      try {
        const payload = await getEventTeamsIntel(selectedEventKey, {
          include_tba: true,
          include_season_fallback: true,
          include_rating_details: false,
          include_rating_signals: false,
          auto_heal_ratings: true,
        });
        if (cancelled) return;
        const map: Record<string, EventTeamApiBaseline> = {};
        const teams = Array.isArray(payload.teams) ? payload.teams : [];
        for (const value of teams) {
          const row = asRecord(value);
          if (!row) continue;
          const teamKey = typeof row.team_key === 'string' ? row.team_key.toLowerCase() : '';
          if (!teamKey) continue;
          const rating = asRecord(row.rating);
          const analysis = asRecord(row.analysis);
          const averages = asRecord(analysis?.averages);
          const ratingScore = parseNumber(rating?.rating_0_100);
          map[teamKey] = {
            rating_0_100: ratingScore,
            reliability_0_1: parseNumber(averages?.reliability_score) ?? parseNumber(analysis?.reliability_score),
          };
        }
        setEventApiBaselineByTeam(map);
      } catch (error) {
        if (cancelled) return;
        setEventApiBaselineByTeam({});
        setEventIntelError((error as Error).message || 'Unable to load event teams. Try again.');
      } finally {
        if (!cancelled) setLoadingEventIntel(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [selectedEventKey]);

  useEffect(() => {
    const roomKey = activeRoom?.room_key || '';
    if (roomReconnectTimerRef.current !== null) {
      window.clearTimeout(roomReconnectTimerRef.current);
      roomReconnectTimerRef.current = null;
    }
    if (!roomKey) {
      setRoomConnectionState('disconnected');
      setRoomPresence([]);
      setRoomAssignments([]);
      setActiveRoomAccess(null);
      setRoomHttpFallbackActive(false);
      roomReconnectAttemptsRef.current = 0;
      return;
    }
    if (!hasScoutProfile) {
      setRoomConnectionState('error');
      setRoomErrorText('Enter your scout name before connecting to a room.');
      roomReconnectAttemptsRef.current = 0;
      return;
    }
    const roomAccessToken = resolveRoomAccessToken(roomKey);
    if (!roomAccessToken) {
      let cancelled = false;
      setRoomConnectionState('connecting');
      setRoomErrorText('Refreshing room access…');
      void (async () => {
        const refreshedToken = await refreshRoomAccessSession(roomKey, { silent: true });
        if (cancelled) return;
        if (refreshedToken) {
          setRoomErrorText('');
          setStatusText('Room session refreshed. Connecting…');
          setRoomSocketNonce((current) => current + 1);
          return;
        }
        setRoomConnectionState('error');
        setRoomErrorText('Room access token missing or expired. Re-join room to continue.');
        roomReconnectAttemptsRef.current = 0;
      })();
      return () => {
        cancelled = true;
      };
    }
    if (ROOM_WS_DISABLED) {
      if (!roomHttpFallbackActive) setRoomHttpFallbackActive(true);
      setRoomConnectionState('connected');
      setRoomErrorText('');
      return;
    }
    if (roomHttpFallbackActive) {
      setRoomConnectionState('connected');
      return;
    }

    let closedByEffect = false;
    let heartbeatTimer: number | null = null;

    const clearHeartbeat = () => {
      if (heartbeatTimer !== null) {
        window.clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };
    const scheduleReconnect = (reason: string) => {
      if (closedByEffect) return;
      const attempt = roomReconnectAttemptsRef.current + 1;
      roomReconnectAttemptsRef.current = attempt;
      if (attempt > ROOM_WS_MAX_RECONNECT_ATTEMPTS) {
        setRoomConnectionState('error');
        setRoomErrorText(
          `Room websocket disconnected after ${ROOM_WS_MAX_RECONNECT_ATTEMPTS} retries. ${reason}`,
        );
        return;
      }
      const baseDelayMs = Math.min(12000, Math.round(700 * (1.75 ** (attempt - 1))));
      const jitterFactor = 0.85 + (Math.random() * 0.4);
      const delayMs = Math.min(15000, Math.max(350, Math.round(baseDelayMs * jitterFactor)));
      setRoomConnectionState('connecting');
      setStatusText(
        `Room socket lost (${reason}). Reconnecting in ${(delayMs / 1000).toFixed(1)}s (${attempt}/${ROOM_WS_MAX_RECONNECT_ATTEMPTS}).`,
      );
      roomReconnectTimerRef.current = window.setTimeout(() => {
        roomReconnectTimerRef.current = null;
        setRoomSocketNonce((current) => current + 1);
      }, delayMs);
    };

    setRoomConnectionState('connecting');
    setRoomErrorText('');
    const roomWsUrl = scoutingRoomWebSocketUrl(roomKey, {
      scout_profile: scoutProfile,
      event_key: selectedEventKey || activeRoom?.event_key || undefined,
      client_id: roomClientId,
      history_limit: 220,
      room_access_token: roomAccessToken,
    });
    const socket = new WebSocket(roomWsUrl);
    roomSocketRef.current = socket;
    let proxyUpgradeLikelyBlocked = false;
    try {
      const parsedWsUrl = new URL(roomWsUrl);
      proxyUpgradeLikelyBlocked =
        typeof window !== 'undefined' &&
        window.location.protocol === 'https:' &&
        parsedWsUrl.host === window.location.host &&
        parsedWsUrl.pathname.startsWith('/api/');
    } catch {
      proxyUpgradeLikelyBlocked = false;
    }

    socket.onopen = () => {
      if (closedByEffect) return;
      roomReconnectAttemptsRef.current = 0;
      setRoomConnectionState('connected');
      setRoomErrorText('');
      setRoomHttpFallbackActive(false);
      clearHeartbeat();
      heartbeatTimer = window.setInterval(() => {
        if (closedByEffect) return;
        if (socket.readyState !== WebSocket.OPEN) return;
        try {
          socket.send(JSON.stringify({ type: 'ping' }));
        } catch {
          // no-op; close handler will trigger reconnect path if needed
        }
      }, ROOM_WS_HEARTBEAT_MS);
    };

    socket.onmessage = (event) => {
      if (closedByEffect) return;
      try {
        const payload = JSON.parse(String(event.data || '{}')) as Record<string, unknown>;
        const messageType = String(payload.type || '').toLowerCase();
        if (messageType === 'pong' || messageType === 'entry_ack') {
          return;
        }
        if (messageType === 'error') {
          const detail = String(payload.detail || 'Room websocket returned an error.');
          setRoomErrorText(detail);
          return;
        }
        if (messageType === 'snapshot') {
          const roomPayload = payload.room as ScoutingRoomMeta | undefined;
          if (roomPayload && typeof roomPayload.room_key === 'string') {
            setActiveRoom(roomPayload);
            setRoomPresence(Array.isArray(roomPayload.presence) ? roomPayload.presence : []);
          }
          const assignmentRows = Array.isArray(payload.assignments)
            ? (payload.assignments as ScoutingRoomAssignmentRecord[])
            : [];
          setRoomAssignments(assignmentRows);
          const snapshotRoomKey = normalizeRoomKey(roomPayload?.room_key || roomKey);
          const records = Array.isArray(payload.entries)
            ? (payload.entries as ScoutingRoomEntryRecord[])
            : [];
          const normalized = entriesFromRoomRecords(records, snapshotRoomKey);
          setEntries((current) => replaceRoomEntries(current, snapshotRoomKey, normalized));
          return;
        }
        if (messageType === 'presence') {
          const members = Array.isArray(payload.members)
            ? (payload.members as ScoutingRoomPresenceMember[])
            : [];
          setRoomPresence(members);
          const leaderScoutProfile = String(payload.leader_scout_profile || '').trim();
          const leaderSource = String(payload.leader_source || '').trim();
          if (leaderScoutProfile || leaderSource) {
            setActiveRoom((current) => (
              current
                ? {
                  ...current,
                  leader_scout_profile: leaderScoutProfile || current.leader_scout_profile || null,
                  leader_source: leaderSource || current.leader_source || null,
                }
                : current
            ));
          }
          return;
        }
        if (messageType === 'secondary_leaders_updated') {
          const nextSecondaryLeaders = Array.isArray(payload.secondary_leader_scout_profiles)
            ? payload.secondary_leader_scout_profiles.map((profile) => normalizeScoutProfile(String(profile || ''))).filter(Boolean)
            : [];
          setActiveRoom((current) => (
            current
              ? {
                ...current,
                secondary_leader_scout_profiles: nextSecondaryLeaders,
              }
              : current
          ));
          const action = String(payload.action || '').trim().toLowerCase();
          const targetScoutProfile = normalizeScoutProfile(String(payload.target_scout_profile || ''));
          if (targetScoutProfile) {
            if (action === 'promoted') setStatusText(`${targetScoutProfile} is now a secondary leader.`);
            if (action === 'demoted') setStatusText(`${targetScoutProfile} is no longer a secondary leader.`);
          }
          return;
        }
        if (messageType === 'assignment_updated') {
          const assignment = payload.assignment as ScoutingRoomAssignmentRecord | undefined;
          if (!assignment || !assignment.match_key || !assignment.team_key) return;
          const assignmentMatchKey = String(assignment.match_key || '').trim().toLowerCase();
          const assignmentTeamKey = String(assignment.team_key || '').trim().toLowerCase();
          if (!assignmentMatchKey || !assignmentTeamKey) return;
          setRoomAssignments((current) => {
            const next = current.filter((row) => (
              String(row.match_key || '').trim().toLowerCase() !== assignmentMatchKey
              || String(row.team_key || '').trim().toLowerCase() !== assignmentTeamKey
            ));
            next.push(assignment);
            return next;
          });
          return;
        }
        if (messageType === 'assignment_deleted') {
          const assignment = asRecord(payload.assignment);
          const assignmentMatchKey = String(assignment?.match_key || '').trim().toLowerCase();
          const assignmentTeamKey = String(assignment?.team_key || '').trim().toLowerCase();
          if (!assignmentMatchKey || !assignmentTeamKey) return;
          setRoomAssignments((current) => current.filter((row) => (
            String(row.match_key || '').trim().toLowerCase() !== assignmentMatchKey
            || String(row.team_key || '').trim().toLowerCase() !== assignmentTeamKey
          )));
          return;
        }
        if (messageType === 'assignments_replaced') {
          const assignmentRows = Array.isArray(payload.assignments)
            ? (payload.assignments as ScoutingRoomAssignmentRecord[])
            : [];
          setRoomAssignments(assignmentRows);
          return;
        }
        if (messageType === 'member_kicked') {
          const targetScoutProfile = normalizeScoutProfile(String(payload.target_scout_profile || ''));
          const kickedBy = normalizeScoutProfile(String(payload.kicked_by || ''));
          if (targetScoutProfile) {
            setStatusText(
              kickedBy
                ? `${targetScoutProfile} was removed from room by ${kickedBy}.`
                : `${targetScoutProfile} was removed from room.`,
            );
          }
          return;
        }
        if (messageType === 'live_flag') {
          const flag = parseLiveFlag(payload);
          const toast = flag && hearsLiveFlagsRef.current ? liveFlagToast(flag, scoutProfile) : null;
          if (toast) showToast({ ...toast, durationMs: 8000 });
          return;
        }
        if (messageType === 'entry_saved') {
          const serverEntry = asRecord(payload.server_entry);
          const roomEntry = asRecord(serverEntry?.entry) || asRecord(payload.entry);
          if (!roomEntry) return;
          const normalized = normalizeEntry(roomEntry);
          if (!normalized) return;
          const syncRoomKey = normalizeRoomKey(String(serverEntry?.room_key || activeRoom?.room_key || roomKey || ''));
          const normalizedWithRoom = {
            ...normalized,
            room_key: syncRoomKey || normalized.room_key || null,
          } satisfies SavedScoutingEntry;
          setEntries((current) => mergeEntry(current, normalizedWithRoom));
          setLastSavedAt(Date.now());
          return;
        }
      } catch {
        setRoomErrorText("Couldn't read a live room update; it will catch up on the next one.");
      }
    };

    socket.onerror = () => {
      if (closedByEffect) return;
      setRoomConnectionState('error');
      setRoomErrorText('Room websocket encountered an error. Attempting reconnect…');
    };

    socket.onclose = (event) => {
      if (closedByEffect) return;
      clearHeartbeat();
      setRoomConnectionState('disconnected');
      if (event.code === 1006 && proxyUpgradeLikelyBlocked) {
        roomReconnectAttemptsRef.current = 0;
        setRoomHttpFallbackActive(true);
        setRoomConnectionState('error');
        setRoomErrorText(
          'Room websocket failed through the frontend API proxy. Falling back to HTTP sync. Configure VITE_WS_URL (or NEXT_PUBLIC_WS_URL) to your backend wss:// endpoint for live socket mode.',
        );
        return;
      }
      if (event.code === 4401) {
        // Removed from the team, or its access ended: final, never retried.
        roomReconnectAttemptsRef.current = 0;
        setRoomConnectionState('error');
        setRoomErrorText(event.reason || 'Your access to this team ended.');
        clearWorkspaceSession('revoked');
        return;
      }
      if (event.code === 4400 || event.code === 4403) {
        if (event.code === 4403) {
          roomReconnectAttemptsRef.current = 0;
          setRoomConnectionState('connecting');
          void (async () => {
            const refreshedToken = await refreshRoomAccessSession(roomKey, { silent: true });
            if (closedByEffect) return;
            if (refreshedToken) {
              setRoomErrorText('');
              setStatusText('Room authorization refreshed. Reconnecting…');
              setRoomSocketNonce((current) => current + 1);
              return;
            }
            setRoomConnectionState('error');
            setRoomErrorText(event.reason || 'Room websocket authorization failed.');
          })();
          return;
        }
        roomReconnectAttemptsRef.current = 0;
        setRoomConnectionState('error');
        setRoomErrorText(event.reason || 'Room websocket request is invalid.');
        return;
      }
      const reason = event.reason
        ? `${event.code}: ${event.reason}`
        : `close code ${event.code || 1006}`;
      scheduleReconnect(reason);
    };

    return () => {
      closedByEffect = true;
      if (roomSocketRef.current === socket) roomSocketRef.current = null;
      clearHeartbeat();
      try {
        socket.close();
      } catch {
        // no-op
      }
    };
  }, [
    activeRoom?.event_key,
    activeRoom?.room_key,
    activeRoomAccess,
    hasScoutProfile,
    roomClientId,
    roomHttpFallbackActive,
    roomSocketNonce,
    refreshRoomAccessSession,
    resolveRoomAccessToken,
    scoutProfile,
    selectedEventKey,
  ]);

  useEffect(() => {
    setRoomHttpFallbackActive(false);
    roomReconnectAttemptsRef.current = 0;
  }, [activeRoom?.room_key]);

  useEffect(() => {
    const roomKey = normalizeRoomKey(activeRoom?.room_key || '');
    if (!roomKey || !hasScoutProfile) return;
    const expiresAtUnix = Number(activeRoomAccess?.expires_at_unix || 0);
    if (!Number.isFinite(expiresAtUnix) || expiresAtUnix <= 0) return;
    const refreshAtMs = Math.floor(expiresAtUnix * 1000) - (ROOM_ACCESS_REFRESH_LEEWAY_SEC * 1000);
    const delayMs = Math.max(1000, refreshAtMs - Date.now());
    const timer = window.setTimeout(() => {
      void refreshRoomAccessSession(roomKey, { silent: true });
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [
    activeRoom?.room_key,
    activeRoomAccess?.expires_at_unix,
    hasScoutProfile,
    refreshRoomAccessSession,
  ]);

  useEffect(() => {
    const roomKey = normalizeRoomKey(activeRoom?.room_key || '');
    if (!roomHttpFallbackActive || !roomKey || !hasScoutProfile) return;

    let cancelled = false;
    let pollTimer: number | null = null;

    const pollRoomState = async () => {
      try {
        const response = await getScoutingRoomState(roomKey, 220, {
          scout_profile: scoutProfile,
          client_id: roomClientId,
          presence_heartbeat: true,
          room_access_token: resolveRoomAccessToken(roomKey) || undefined,
          timeoutMs: 22000,
        });
        if (cancelled) return;

        if (response.access) applyRoomAccess(roomKey, response.access);
        if (response.room && typeof response.room.room_key === 'string') {
          setActiveRoom(response.room);
          setRoomPresence(Array.isArray(response.room.presence) ? response.room.presence : []);
        }

        const assignments = Array.isArray(response.assignments)
          ? response.assignments
          : [];
        setRoomAssignments(assignments);

        const normalized = entriesFromRoomRecords(
          Array.isArray(response.entries) ? response.entries : [],
          roomKey,
        );
        setEntries((current) => replaceRoomEntries(current, roomKey, normalized));

        setRoomConnectionState('connected');
        setRoomErrorText('');
        setStatusText('Room live sync is running in compatibility mode (HTTP polling).');
      } catch (error) {
        if (cancelled) return;
        const detail = error instanceof Error ? error.message : 'Failed to refresh room state.';
        if (isRoomAccessAuthError(detail)) {
          setRoomConnectionState('connecting');
          const refreshedToken = await refreshRoomAccessSession(roomKey, { silent: true });
          if (cancelled) return;
          if (refreshedToken) {
            setRoomErrorText('');
            setStatusText('Room session refreshed. Retrying HTTP sync…');
            return;
          }
        }
        const detailLookup = String(detail || '').toLowerCase();
        const abortLike = detailLookup.includes('abort') || detailLookup.includes('signal is aborted');
        if (abortLike) {
          setRoomConnectionState('connecting');
          setRoomErrorText('');
          setStatusText('Room HTTP sync request timed out. Retrying…');
          return;
        }
        setRoomConnectionState('error');
        setRoomErrorText(`HTTP room sync failed: ${detail}`);
      } finally {
        if (!cancelled) {
          pollTimer = window.setTimeout(() => {
            void pollRoomState();
          }, ROOM_HTTP_FALLBACK_POLL_MS);
        }
      }
    };

    void pollRoomState();

    return () => {
      cancelled = true;
      if (pollTimer !== null) {
        window.clearTimeout(pollTimer);
      }
    };
  }, [
    activeRoom?.room_key,
    applyRoomAccess,
    hasScoutProfile,
    roomClientId,
    roomHttpFallbackActive,
    refreshRoomAccessSession,
    resolveRoomAccessToken,
    scoutProfile,
  ]);

  useEffect(() => {
    // No options yet means the schedule hasn't arrived, not that the team is
    // wrong. Clearing here threw away a linked team (?team=frc5801) on every
    // fresh load and then fell back to the first robot in the match.
    // Phones start only from an assignment or an explicit robot tap, so a robot that isn't in
    // the newly chosen match is cleared rather than replaced; otherwise the Board kept showing it
    // and Save was enabled for a robot that isn't in this match.
    if (teamOptions.length === 0) return;
    if (!teamOptions.some((team) => team.team_key === selectedTeamKey)) {
      const fallback = isMobileLayout ? '' : teamOptions[0]?.team_key || '';
      // On a busy phone this effect can still be pending from the previous render
      // when a scout taps Start; replace only the robot it checked, never one the
      // scout has picked since (that tap used to come out as "no robot").
      setSelectedTeamKey((current) => (current === selectedTeamKey ? fallback : current));
    }
  }, [isMobileLayout, selectedTeamKey, teamOptions]);

  // myTeamKey persists across events — your FRC team number doesn't change.

  useEffect(() => {
    if (isMobileLayout || selectedTeamKey || !myTeamKey) return;
    const nextOpponent = upcomingOpponentOptions[0];
    if (!nextOpponent) return;
    setSelectedMatchKey(nextOpponent.next_match_key);
    setSelectedTeamKey(nextOpponent.team_key);
  }, [isMobileLayout, myTeamKey, selectedTeamKey, upcomingOpponentOptions]);

  // The draft being edited. It moves only when a draft is loaded below, so the
  // autosave never writes one match's counters under another match's key.
  const selectedDraftKey = selectedMatchKey && selectedTeamKey
    ? scoutDraftKey(workspaceId, selectedMatchKey, selectedTeamKey)
    : null;
  const [loadedDraftKey, setLoadedDraftKey] = useState<string | null>(null);
  useEffect(() => {
    const draft = selectedDraftKey ? readScoutDraft<ScoutFormState>(selectedDraftKey) : null;
    setLoadedDraftKey(selectedDraftKey);
    setForm(draft ? { ...EMPTY_FORM, ...draft.form } : EMPTY_FORM);
    setScoutNotes(draft?.notes ?? '');
    setScoutTags(normalizeNoteTags(draft?.tags));
    setCountdown(MATCH_DURATION_SEC);
    if (draft) setStatusText('Picked up your unsaved report for this match.');
  }, [selectedDraftKey, setCountdown]);

  useEffect(() => {
    // Wait for the new scope's form to load before writing. Persist each edit:
    // a debounce discarded the final tap when the scout immediately navigated.
    if (!selectedDraftKey || loadedDraftKey !== selectedDraftKey) return;
    const empty = form === EMPTY_FORM && !scoutNotes.trim() && scoutTags.length === 0;
    setDraftStorageFailed(!writeScoutDraft(selectedDraftKey, empty ? null : {
      form, notes: scoutNotes, tags: scoutTags, saved_at_ms: Date.now(),
    }));
  }, [form, scoutNotes, scoutTags, selectedDraftKey, loadedDraftKey]);

  // A tag turned on mid-match also goes to the room at once, so a leader hears "broke down"
  // now rather than when the report saves. It still saves with the report either way.
  function changeScoutTags(next: ScoutNoteTag[], toggled: { tag: ScoutNoteTag; on: boolean }) {
    setScoutTags(next);
    const socket = roomSocketRef.current;
    if (!toggled.on || !socket || socket.readyState !== WebSocket.OPEN || !selectedTeam || !selectedMatch) return;
    const request = liveFlagRequest(toggled.tag, selectedTeam.team_key, selectedMatch.match_key.toLowerCase());
    if (!request) return;
    try {
      socket.send(request);
    } catch {
      // The socket is closing; the tag still saves with the report.
    }
  }

  function updateCounter(field: CounterField, nextValue: number) {
    lastCounterTapAt.current = Date.now();
    const safe = Math.max(0, Math.floor(nextValue));
    setForm((current) => {
      const next = {
        ...current,
        [field]: safe,
      };
      if (field === 'teleop_under_defense_scored' && safe > next.teleop_under_defense_attempts) {
        next.teleop_under_defense_attempts = safe;
      }
      if (field === 'teleop_under_defense_attempts' && safe < next.teleop_under_defense_scored) {
        next.teleop_under_defense_scored = safe;
      }
      return next;
    });
  }

  function confirmDraftScopeChange(changing: boolean) {
    return !isMobileLayout || !changing || !draftStorageFailed || window.confirm('This draft could not be saved on your device. Discard it and choose another robot?');
  }

  function jumpToNextMatchTarget() {
    if (!nextMatchTarget || !confirmDraftScopeChange(nextMatchTarget.match_key !== selectedMatchKey)) return;
    setSelectedMatchKey(nextMatchTarget.match_key);
    // A scout watches one driver station (Red 2) all event, so the next match keeps it.
    // That is what the phone's old "Next team" button was mostly used to fix by hand.
    const stationIndex = teamOptions.findIndex((team) => team.team_key === selectedTeamKey);
    const sameStation = stationIndex >= 0 ? nextMatchTarget.teams[stationIndex]?.team_key || '' : '';
    const hasCurrentTeam = nextMatchTarget.teams.some((team) => team.team_key === selectedTeamKey);
    const nextTeam = sameStation || (hasCurrentTeam ? selectedTeamKey : nextMatchTarget.teams[0]?.team_key || '');
    if (nextTeam && nextTeam !== selectedTeamKey) setSelectedTeamKey(nextTeam);
    setStatusText(`Loaded next match: ${nextMatchTarget.match_display}.`);
    if (isMobileLayout) setMobileFinderOpen(false);
  }

  function jumpToNextTeamTarget() {
    if (!nextTeamTarget?.team_key || !confirmDraftScopeChange(nextTeamTarget.team_key !== selectedTeamKey || Boolean(nextTeamTarget.match_key && nextTeamTarget.match_key !== selectedMatchKey))) return;
    if (nextTeamTarget.match_key) setSelectedMatchKey(nextTeamTarget.match_key);
    setSelectedTeamKey(nextTeamTarget.team_key);
    setStatusText(`Loaded next team: ${scoutingTeamLabel(nextTeamTarget.team_key)} (${nextTeamTarget.match_display}).`);
    if (isMobileLayout) setMobileFinderOpen(false);
  }

  function syncTimerToMatch() {
    const start = matchStartTime(selectedMatch);
    if (!start) {
      setCountdown(MATCH_DURATION_SEC);
      return;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const elapsed = nowSec - start;
    const remaining = clampNumber(MATCH_DURATION_SEC - elapsed, 0, MATCH_DURATION_SEC);
    setCountdown(remaining, elapsed >= 0 && remaining > 0);
  }

  // The phone's one clock control (the time in the board header). Starting a fresh clock while
  // the match is on the field joins the field's clock, so there's no separate "Sync" button;
  // otherwise it counts from 2:40. A finished clock starts over.
  function startOrPauseClock() {
    if (timerRunning) { toggleTimer(); return; }
    if (timerSec <= 0) { setCountdown(MATCH_DURATION_SEC); return; }
    if (timerSec === MATCH_DURATION_SEC) {
      const start = matchStartTime(selectedMatch);
      const elapsed = start ? Math.floor(Date.now() / 1000) - start : -1;
      if (elapsed >= 0 && elapsed < MATCH_DURATION_SEC) { syncTimerToMatch(); return; }
    }
    toggleTimer();
  }

  // Scouts start tapping when the robots move, so the first Auto count starts an untouched clock.
  function startClockOnFirstAutoTap(increase: boolean) {
    if (increase && !timerRunning && timerSec === MATCH_DURATION_SEC) startOrPauseClock();
  }

  async function createOrJoinRoom(options?: { overrideRoomKey?: string; restoring?: boolean }): Promise<{ ok: boolean; error?: string }> {
    if (!hasScoutProfile) {
      const detail = 'Enter your scout name before joining a room.';
      setRoomErrorText(detail);
      return { ok: false, error: detail };
    }
    // Only the latest join may change the page: an older one (another event's
    // team room, or a room the scout has since picked by key) is dropped.
    roomJoinGenRef.current += 1;
    const generation = roomJoinGenRef.current;
    const requestedRoomKey = normalizeRoomKey(options?.overrideRoomKey ?? roomKeyInput);
    const activeRoomKey = normalizeRoomKey(activeRoom?.room_key || '');
    const resolvedRoomKey = requestedRoomKey || activeRoomKey;
    const createIfMissing = !resolvedRoomKey;
    const roomAccessToken = resolvedRoomKey ? resolveRoomAccessToken(resolvedRoomKey) : '';
    try {
      setRoomErrorText('');
      const response = await createOrJoinScoutingRoom({
        room_key: resolvedRoomKey || undefined,
        event_key: selectedEventKey || undefined,
        scout_profile: scoutProfile,
        client_id: roomClientId,
        title: selectedEventKey ? `Scouting ${eventDisplayNameRef.current(selectedEventKey)}` : undefined,
        create_if_missing: createIfMissing,
        room_access_token: roomAccessToken || undefined,
        timeoutMs: 25000,
      });
      if (generation !== roomJoinGenRef.current) return { ok: false, error: ROOM_JOIN_SUPERSEDED };
      const room = response.room;
      const joinedRoomKey = normalizeRoomKey(room.room_key);
      const switchedRooms = Boolean(activeRoomKey) && Boolean(joinedRoomKey) && activeRoomKey !== joinedRoomKey;
      setActiveRoom(room);
      applyRoomAccess(joinedRoomKey, response.access || null);
      setRoomKeyInput(joinedRoomKey || room.room_key);
      setRoomPresence(Array.isArray(room.presence) ? room.presence : []);
      setRoomAssignments(Array.isArray(response.assignments) ? response.assignments : []);
      const roomEntries = entriesFromRoomRecords(response.entries || [], joinedRoomKey);
      setEntries((current) => {
        const withoutPrevious = switchedRooms ? stripEntriesForRoom(current, activeRoomKey) : current;
        return replaceRoomEntries(withoutPrevious, joinedRoomKey, roomEntries);
      });
      if (switchedRooms) {
        setLastSavedEntryId('');
      }
      setHistoryMineOnly(false);
      roomReconnectAttemptsRef.current = 0;
      if (roomReconnectTimerRef.current !== null) {
        window.clearTimeout(roomReconnectTimerRef.current);
        roomReconnectTimerRef.current = null;
      }
      setRoomSocketNonce((current) => current + 1);
      if (options?.restoring) {
        setStatusText(`Restored room ${room.room_key}.`);
      } else if (switchedRooms) {
        setStatusText(
          `Switched to room ${room.room_key}. Reports sync live.`,
        );
      } else if (createIfMissing) {
        setStatusText(
          `Created room ${room.room_key}. Reports sync live.`,
        );
      } else {
        setStatusText(
          `Joined room ${room.room_key}. Reports sync live.`,
        );
      }
      return { ok: true };
    } catch (error) {
      if (generation !== roomJoinGenRef.current) return { ok: false, error: ROOM_JOIN_SUPERSEDED };
      const rawDetail = (error as Error).message || 'Unable to join scouting room.';
      const detail = (
        !createIfMissing
        && resolvedRoomKey
        && rawDetail.toLowerCase().includes('not found')
      )
        ? `Room ${resolvedRoomKey} was not found. Check the key/QR from your leader. Leave key blank only when creating a new room.`
        : roomRequestErrorMessage(rawDetail, createIfMissing ? 'Creating the scouting room' : 'Joining the scouting room');
      setRoomErrorText(detail);
      return { ok: false, error: detail };
    }
  }

  // Team mode: a workspace member scouting an event is in their team's room for
  // it, with no key to type. A room picked by key stays put.
  const teamRoom = useTeamRoom(workspace ? selectedEventKey : null);
  useEffect(() => {
    hearsLiveFlagsRef.current = hasRoomOwnerAuthority || teamRoom.isLeader;
  });
  const teamRoomKey = normalizeRoomKey(teamRoom.snapshot?.room_key || '');
  const teamRoomJoinRef = useRef('');
  const [teamJoinNonce, setTeamJoinNonce] = useState(0);
  const teamJoinAttemptsRef = useRef(0);
  const teamJoinRetryTimerRef = useRef<number | null>(null);
  const teamAutoJoinSuspendedRef = useRef(false);
  const teamRoomKeyRef = useRef(teamRoomKey);
  teamRoomKeyRef.current = teamRoomKey;
  const clearTeamJoinRetry = () => {
    if (teamJoinRetryTimerRef.current !== null) window.clearTimeout(teamJoinRetryTimerRef.current);
    teamJoinRetryTimerRef.current = null;
  };
  // A room the scout picked or left by hand stays their choice for this event.
  function suspendTeamAutoJoin() {
    teamAutoJoinSuspendedRef.current = true;
    // Whatever automatic attempt was pending no longer owns the marker.
    teamRoomJoinRef.current = '';
    clearTeamJoinRetry();
  }
  // A new event or workspace: joins still in flight for the old one are dropped,
  // and the scout's team room for the new event is fair game again.
  const joinScope = `${workspace?.workspace.id ?? ''}:${selectedEventKey}`;
  const joinScopeRef = useRef(joinScope);
  useEffect(() => {
    if (joinScopeRef.current === joinScope) return;
    joinScopeRef.current = joinScope;
    roomJoinGenRef.current += 1;
    teamAutoJoinSuspendedRef.current = false;
    teamRoomJoinRef.current = '';
  }, [joinScope]);
  const workspaceDisplayName = workspace?.me.display_name ?? '';
  useEffect(() => {
    if (workspaceDisplayName) setScoutProfile(normalizeScoutProfile(workspaceDisplayName));
  }, [workspaceDisplayName]);
  useEffect(() => {
    teamJoinAttemptsRef.current = 0;
    if (!teamRoomKey) return;
    // Coming back online or to the tab is a good moment to try again.
    const retry = () => setTeamJoinNonce((current) => current + 1);
    window.addEventListener('online', retry);
    window.addEventListener('focus', retry);
    return () => {
      window.removeEventListener('online', retry);
      window.removeEventListener('focus', retry);
      clearTeamJoinRetry();
    };
  }, [teamRoomKey]);
  useEffect(() => {
    if (!teamRoomKey || !hasScoutProfile || teamAutoJoinSuspendedRef.current) return;
    const current = normalizeRoomKey(activeRoom?.room_key || '');
    if (current === teamRoomKey) {
      teamRoomJoinRef.current = teamRoomKey;
      teamJoinAttemptsRef.current = 0;
      return;
    }
    if (current && !isTeamRoomKey(current)) return;
    let restoring: string;
    try {
      restoring = normalizeRoomKey(window.sessionStorage.getItem(SCOUTING_ROOM_KEY_STORAGE) || '');
    } catch {
      restoring = '';
    }
    // A keyed room is still being restored from this tab; let that win.
    if (!current && restoring && restoring !== teamRoomKey && !isTeamRoomKey(restoring)) return;
    if (teamRoomJoinRef.current === teamRoomKey) return;
    teamRoomJoinRef.current = teamRoomKey;
    const eventLabel = scheduleName || teamRoom.eventName || 'this event';
    void createOrJoinRoom({ overrideRoomKey: teamRoomKey, restoring: true }).then((result) => {
      if (result.ok) {
        teamJoinAttemptsRef.current = 0;
        setStatusText(`You're in your team's room for ${eventLabel}.`);
        return;
      }
      // Free the key so the next attempt (timer, focus, reconnect) can run.
      if (teamRoomJoinRef.current === teamRoomKey) teamRoomJoinRef.current = '';
      if (result.error === ROOM_JOIN_SUPERSEDED) return;
      // Nothing to retry for once the scout chose a room or the event moved on.
      if (teamAutoJoinSuspendedRef.current || teamRoomKeyRef.current !== teamRoomKey) return;
      teamJoinAttemptsRef.current += 1;
      if (teamJoinAttemptsRef.current > TEAM_ROOM_JOIN_MAX_RETRIES) return;
      clearTeamJoinRetry();
      const delay = Math.min(30_000, 2_000 * 2 ** (teamJoinAttemptsRef.current - 1));
      teamJoinRetryTimerRef.current = window.setTimeout(() => {
        teamJoinRetryTimerRef.current = null;
        setTeamJoinNonce((value) => value + 1);
      }, delay);
    });
    // createOrJoinRoom reads the latest state when it runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teamRoomKey, activeRoom?.room_key, hasScoutProfile, teamJoinNonce]);
  const myTeamAssignments = useMemo(
    () => (teamRoom.snapshot
      ? teamAssignmentsFor(teamRoom.snapshot.me.member_id, teamRoom.snapshot.assignments, teamRoom.schedule ?? scheduleRows)
      : []),
    [scheduleRows, teamRoom.schedule, teamRoom.snapshot],
  );
  // Without a schedule nothing can be matched up, which isn't the same as nothing left.
  useAssignmentBadge(teamRoom.snapshot && (teamRoom.schedule || scheduleRows.length) ? myTeamAssignments : null);
  const inTeamRoom = Boolean(teamRoomKey) && normalizeRoomKey(activeRoom?.room_key || '') === teamRoomKey;

  const nextPhoneAssignment = inTeamRoom && teamRoom.schedule !== null && !teamRoom.scheduleError
    ? myTeamAssignments.find((item) => !item.done && !(teamRoom.schedule ?? scheduleRows).find((match) => match.match_key === item.match_key)?.is_completed)
    : undefined;
  const nextPhoneStation = nextPhoneAssignment
    ? (teamRoom.schedule ?? scheduleRows).find((match) => match.match_key === nextPhoneAssignment.match_key)?.[nextPhoneAssignment.alliance].find((team) => team.team_key === nextPhoneAssignment.team_key)?.station
    : undefined;

  function openPhoneRobot(matchKey: string, teamKey: string) {
    const changingRobot = matchKey !== selectedMatchKey || teamKey !== selectedTeamKey;
    if (!confirmDraftScopeChange(changingRobot)) return;
    // Selecting the scope resumes its draft; starting never resets its counters.
    setSelectedMatchKey(matchKey);
    setSelectedTeamKey(teamKey);
    setMobileScoutSection('capture');
    setMobileCapturePanel('auto');
    setMobileFinderOpen(false);
  }

  // An offline save says it will sync later. Once the queue has delivered
  // everything, say so, or a scout keeps wondering whether it's safe.
  useEffect(() => {
    let dropped = false;
    const onDropped = () => { dropped = true; };
    const onChange = (event: Event) => {
      const count = (event as CustomEvent<{ count?: number }>).detail?.count ?? 0;
      if (count > 0) return;
      const outcome = dropped
        ? "Couldn't sync it; the banner at the top shows how to recover it."
        : 'Synced with your team.';
      dropped = false;
      setStatusText((current) => (current.includes(SAVED_ON_PHONE_NOTICE) ? current.replace(SAVED_ON_PHONE_NOTICE, outcome) : current));
    };
    window.addEventListener('offlinequeue:change', onChange);
    window.addEventListener('offlinequeue:dropped', onDropped);
    return () => {
      window.removeEventListener('offlinequeue:change', onChange);
      window.removeEventListener('offlinequeue:dropped', onDropped);
    };
  }, []);

  // Team rooms have no key the scout ever saw, so don't show them one.
  // What the share loop checks before every send: right after switching events the old
  // event's room is still active for a moment, and its reports must not go there.
  const shareTargetRef = useRef({ room: '', event: '' });
  // The report just saved, while its Undo toast is up. Nothing leaves the phone until the toast
  // closes: Undo then takes it back cleanly, with no delete needed on the server.
  const heldSaveRef = useRef<{ entryId: string; toastId: number } | null>(null);
  // Bumped to run the share loop again: after a failed send, and when the phone is back online.
  const [shareRetryNonce, setShareRetryNonce] = useState(0);
  useEffect(() => {
    const retry = () => setShareRetryNonce((value) => value + 1);
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, []);
  useEffect(() => () => {
    // Leaving the board ends the Undo window; closing the toast releases the sync.
    if (heldSaveRef.current) closeToast(heldSaveRef.current.toastId);
  }, []);
  shareTargetRef.current = { room: normalizeRoomKey(activeRoom?.room_key || ''), event: selectedEventKey };
  useEffect(() => {
    const roomKey = activeRoom?.room_key;
    if (!roomKey || !isTeamRoomKey(roomKey) || !hasScoutProfile || entriesWorkspaceRef.current !== workspaceId) return;
    if (normalizeRoomKey(roomKey) !== teamRoomKey) return;
    if ((activeRoom?.event_key || '').toLowerCase() !== selectedEventKey) return;
    const stillTarget = () =>
      shareTargetRef.current.room === normalizeRoomKey(roomKey) && shareTargetRef.current.event === selectedEventKey;
    // Reports not yet on the server: ones saved before the room connected, and ones
    // saved in this room whose send never landed (the app closed during Undo, or the
    // server failed). Reports waiting in the offline queue are already on their way.
    const candidates = latestEntriesRef.current.filter(entry =>
      entry.event_key === selectedEventKey
      && !entry.server_synced
      && (!entry.room_key || normalizeRoomKey(entry.room_key) === normalizeRoomKey(roomKey))
      && heldSaveRef.current?.entryId !== entry.id);
    if (!candidates.length) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    void (async () => {
      const waiting = [...await listQueuedMutations().catch(() => []), ...await listFailedMutations().catch(() => [])]
        .filter((item) => item.url.includes('/entries'))
        .map((item) => item.body || '');
      const pending = candidates.filter((entry) => !waiting.some((body) => body.includes(`"${entry.id}"`)));
      if (cancelled || !pending.length) return;
      const token = await ensureSharingAccessRef.current(roomKey).catch(() => '');
      if (cancelled) return;
      if (!token) {
        setRoomErrorText('Could not share your saved reports. They are still on this phone; reconnect to your team to try again.');
        return;
      }
      let shared = 0;
      let queued = 0;
      for (const entry of pending) {
        const key = `${workspaceId}|${roomKey}|${entry.id}`;
        if (sharingEntriesRef.current.has(key)) continue;
        if (!stillTarget()) break;
        sharingEntriesRef.current.add(key);
        try {
          const response = await saveScoutingRoomEntry(roomKey, {
            entry,
            scout_profile: entry.scout_profile || scoutProfile,
            client_entry_id: entry.id,
            room_access_token: token,
            timeoutMs: 30000,
          });
          if (cancelled) return;
          const synced = normalizeEntry(response.entry.entry) || entry;
          // Keep anything the phone added while this was in flight (the API snapshot).
          setEntries(current => {
            const latest = current.find(row => row.id === entry.id);
            if (!latest) return current;
            return mergeEntry(current, {
              ...synced,
              api_snapshot: latest?.api_snapshot ?? synced.api_snapshot,
              scouting_api_rating: latest?.scouting_api_rating ?? synced.scouting_api_rating,
              room_key: roomKey,
              server_synced: true,
            });
          });
          shared += 1;
        } catch (error) {
          if (cancelled) return;
          if (error instanceof QueuedForSyncError) {
            setEntries(current => {
              const latest = current.find(row => row.id === entry.id);
              if (!latest) return current;
              return mergeEntry(current, { ...latest, room_key: roomKey, server_synced: false });
            });
            queued += 1;
          } else {
            setRoomErrorText('Could not share your saved reports. They are still on this phone; trying again shortly.');
            if (!retryTimer) retryTimer = setTimeout(() => setShareRetryNonce((value) => value + 1), 30_000);
          }
        } finally {
          sharingEntriesRef.current.delete(key);
        }
      }
      if (!cancelled && (shared || queued)) setSharingNotice({workspaceId, eventKey: selectedEventKey, text: [
        shared ? `Shared ${shared} saved report${shared === 1 ? '' : 's'} with your team.` : '',
        queued ? `${queued} saved report${queued === 1 ? ' is' : 's are'} queued to share when you reconnect.` : '',
      ].filter(Boolean).join(' ')});
    })();
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [activeRoom?.room_key, activeRoom?.event_key, teamRoomKey, selectedEventKey, workspaceId, hasScoutProfile, scoutProfile, shareRetryNonce]);

  function roomSyncedLabel(roomKey: string): string {
    return isTeamRoomKey(roomKey) ? 'Synced with your team.' : `Synced to room ${roomKey}.`;
  }

  function leaveRoom() {
    roomJoinGenRef.current += 1;
    const leavingRoomKey = normalizeRoomKey(activeRoom?.room_key || roomKeyInput || '');
    setEntries((current) => stripEntriesForRoom(current, leavingRoomKey));
    if (leavingRoomKey) clearStoredRoomAccessToken(leavingRoomKey);
    try {
      window.sessionStorage.removeItem(SCOUTING_ROOM_KEY_STORAGE);
    } catch {
      // ignore storage failures
    }
    roomReconnectAttemptsRef.current = 0;
    if (roomReconnectTimerRef.current !== null) {
      window.clearTimeout(roomReconnectTimerRef.current);
      roomReconnectTimerRef.current = null;
    }
    setRoomKeyInput('');
    setActiveRoom(null);
    setActiveRoomAccess(null);
    setRoomPresence([]);
    setRoomAssignments([]);
    setRoomConnectionState('disconnected');
    setLastSavedEntryId('');
    setHistoryMineOnly(true);
    setRoomErrorText('');
    setRoomQrOpen(false);
    setStatusText('Left room.');
  }

  const workspaceName = workspace?.me.display_name ?? '';
  useEffect(() => {
    // Rooms use the workspace name on the server; entries saved here must match it.
    if (workspaceName) setScoutProfile(normalizeScoutProfile(workspaceName));
  }, [workspaceName]);
  const roomWorkspaceIdRef = useRef(workspaceId);
  const dropRoomForWorkspaceChange = useEffectEvent(() => {
    if (activeRoom || roomKeyInput) leaveRoom();
    entriesWorkspaceRef.current = workspaceId;
    setEntries(readStoredEntries(workspaceId));
  });
  useEffect(() => {
    if (roomWorkspaceIdRef.current === workspaceId) return;
    roomWorkspaceIdRef.current = workspaceId;
    // Rooms belong to one workspace: leaving it, or being removed, ends the room here.
    dropRoomForWorkspaceChange();
  }, [workspaceId]);

  async function copyRoomKey() {
    if (!activeRoom?.room_key) {
      setRoomErrorText('No active room key to copy.');
      return;
    }
    const copied = await copyToClipboard(activeRoom.room_key);
    if (copied) {
      setStatusText(`Copied room key.`);
      setRoomErrorText('');
    } else {
      setRoomErrorText('Unable to copy room key.');
    }
  }

  async function kickRoomMember(targetScoutProfile: string) {
    const activeRoomKey = normalizeRoomKey(activeRoom?.room_key || '');
    if (!activeRoomKey) {
      setRoomLeaderActionError('Join a room before kicking members.');
      return;
    }
    if (!hasRoomOwnerAuthority) {
      setRoomLeaderActionError('Only room leaders can kick members.');
      return;
    }
    const targetProfile = normalizeScoutProfile(targetScoutProfile);
    if (!targetProfile) return;
    if (targetProfile.toLowerCase() === normalizeScoutProfile(scoutProfile).toLowerCase()) {
      setRoomLeaderActionError('Use Leave Room to remove yourself.');
      return;
    }
    const roomAccessToken = await ensureRoomAccessToken(activeRoomKey);
    if (!roomAccessToken) {
      setRoomLeaderActionError('Room access token missing or expired. Re-join room to continue.');
      return;
    }
    setRoomKickPendingProfile(targetProfile);
    try {
      const response = await kickScoutingRoomMember(activeRoomKey, {
        scout_profile: targetProfile,
        room_access_token: roomAccessToken,
      });
      if (response.kicked) {
        setStatusText(`Removed ${response.target_scout_profile} from room.`);
      } else {
        setStatusText(`${targetProfile} is not currently connected.`);
      }
      setRoomLeaderActionError('');
    } catch (error) {
      setRoomLeaderActionError((error as Error).message || 'Unable to remove member from room.');
    } finally {
      setRoomKickPendingProfile('');
    }
  }

  async function updateSecondaryLeader(targetScoutProfile: string, action: 'promote' | 'demote') {
    const promote = action === 'promote';
    const activeRoomKey = normalizeRoomKey(activeRoom?.room_key || '');
    if (!activeRoomKey) {
      setRoomLeaderActionError(`Join a room before ${promote ? 'promoting' : 'removing'} leaders.`);
      return;
    }
    if (!hasRoomOwnerAuthority) {
      setRoomLeaderActionError(`Only room leaders can ${promote ? 'promote' : 'remove'} secondary leaders.`);
      return;
    }
    const targetProfile = normalizeScoutProfile(targetScoutProfile);
    if (!targetProfile) return;
    const roomAccessToken = await ensureRoomAccessToken(activeRoomKey);
    if (!roomAccessToken) {
      setRoomLeaderActionError('Room access token missing or expired. Re-join room to continue.');
      return;
    }
    const setPending = promote ? setRoomPromotePendingProfile : setRoomDemotePendingProfile;
    setPending(targetProfile);
    try {
      const mutate = promote ? addScoutingRoomSecondaryLeader : removeScoutingRoomSecondaryLeader;
      const response = await mutate(activeRoomKey, {
        scout_profile: targetProfile,
        room_access_token: roomAccessToken,
      });
      setActiveRoom((current) => (
        current
          ? {
            ...current,
            secondary_leader_scout_profiles: Array.isArray(response.secondary_leader_scout_profiles)
              ? response.secondary_leader_scout_profiles
              : current.secondary_leader_scout_profiles,
          }
          : current
      ));
      setRoomLeaderActionError('');
      setStatusText(promote
        ? `Promoted ${response.target_scout_profile} to secondary leader.`
        : ('removed' in response && response.removed
          ? `Removed ${response.target_scout_profile} from secondary leaders.`
          : `${response.target_scout_profile} is not a secondary leader.`));
    } catch (error) {
      setRoomLeaderActionError((error as Error).message || `Unable to ${promote ? 'promote' : 'remove'} secondary leader.`);
    } finally {
      setPending('');
    }
  }

  async function resolveApiSnapshot(teamKey: string, eventKey: string): Promise<ApiTeamSnapshot | null> {
    const cacheKey = `${eventKey}|${teamKey}`;
    if (Object.prototype.hasOwnProperty.call(apiSnapshotCache, cacheKey)) {
      return apiSnapshotCache[cacheKey] ?? null;
    }
    try {
      const intel = await getTeamIntel(teamKey, {
        event_key: eventKey,
        preferred_year: CURRENT_SEASON_YEAR,
        fallback_year: FALLBACK_SEASON_YEAR,
        include_tba: true,
        allow_season_fallback: true,
        auto_heal_ratings: true,
      });
      const snapshot = apiSnapshotFromIntel(intel, eventKey);
      setApiSnapshotCache((current) => ({
        ...current,
        [cacheKey]: snapshot,
      }));
      return snapshot;
    } catch {
      setApiSnapshotCache((current) => ({
        ...current,
        [cacheKey]: null,
      }));
      return null;
    }
  }

  // Why Save is greyed out, in words, next to the button: a disabled primary
  // action with no reason just gets tapped again and again.
  const saveBlockedReason = !selectedEventKey
    ? 'Pick an event to save.'
    : !selectedMatchKey
      ? 'Pick a match to save.'
      : !selectedTeamKey
        ? 'Pick the team you are scouting.'
        : !hasScoutProfile
          ? isMobileLayout ? 'Add your scout name on the Robot tab to save.' : 'Add your scout name (Room section) to save.'
          : '';

  async function saveScoutingEntry() {
    if (!selectedEventKey || !selectedMatch || !selectedTeam) {
      setErrorText('Pick event, match, and team before saving.');
      return;
    }
    if (!hasScoutProfile) {
      setErrorText('Enter your scout name before saving scouting entries.');
      return;
    }
    setSavingEntry(true);
    const savedAt = Date.now();
    let followUp: Parameters<typeof finishEntryInBackground>[1] | null;
    let savedEntry: SavedScoutingEntry | null;
    let replacedReport: SavedScoutingEntry | null;
    try {
      let entrySource: SavedScoutingEntry['entry_source'] = 'manual';
      let autoScoutMeta: SavedScoutingEntry['auto_scout_meta'] = null;
      let fieldOverrides: SavedScoutingEntry['field_overrides'] = null;
      if (effectiveCaptureMode === 'auto') {
        const approved = await autoScout.prepareReviewedAutoSave();
        if (!approved) {
          setErrorText('Generate and review an auto draft before saving.');
          return;
        }
        entrySource = 'reviewed_auto';
        autoScoutMeta = approved.autoScoutMeta;
        fieldOverrides = approved.fieldOverrides;
      }
      const manualRating = liveManualRating;
      const overallRating = overallScoutRating(pointsSummary, manualRating, driverScore);
      // Save never waits on the network. It used to wait for team intel (up to
      // 12 s on venue wifi) before storing anything; now the entry uses intel only
      // if it is already cached and gets it filled in afterwards.
      const snapshotKey = `${selectedEventKey}|${selectedTeam.team_key}`;
      const snapshotCached = Object.prototype.hasOwnProperty.call(apiSnapshotCache, snapshotKey);
      const apiSnapshot = snapshotCached ? apiSnapshotCache[snapshotKey] ?? null : null;
      const baseline = eventApiBaselineByTeam[selectedTeam.team_key] || null;
      const apiRating = scoutingApiRating(manualRating, apiSnapshot, baseline);
      // One report per robot per match from this scout. Saving again used to add a
      // second report (both counted in the team's averages); now it asks, then
      // replaces the earlier one under the same id, so the room updates it too.
      const entryRoomKey = activeRoom?.room_key ? normalizeRoomKey(activeRoom.room_key) : null;
      const entryMatchKey = selectedMatch.match_key.toLowerCase();
      const previousReport = latestEntriesRef.current.find((row) =>
        row.match_key === entryMatchKey
        && row.team_key === selectedTeam.team_key
        && row.scout_profile === scoutProfile
        && (row.room_key || null) === entryRoomKey);
      // A second tap on Save while the first save's Undo is still up: same report,
      // nothing new to replace it with. Asking "Replace?" here confused everyone.
      if (
        previousReport
        && heldSaveRef.current?.entryId === previousReport.id
        && savedAt - (previousReport.saved_at_ms ?? 0) < 3000
      ) {
        setStatusText(`Already saved ${scoutingTeamLabel(selectedTeam.team_key)}.`);
        return;
      }
      if (previousReport && !window.confirm(
        `You already saved ${scoutingTeamLabel(selectedTeam.team_key)} in ${selectedMatch.display_name}. Replace that report with this one?`,
      )) {
        setStatusText('Not saved. Your earlier report is unchanged.');
        return;
      }
      replacedReport = previousReport ?? null;
      const entry = buildSavedScoutingEntry({
        id: previousReport?.id ?? `${savedAt}-${Math.random().toString(36).slice(2, 8)}`,
        saved_at_ms: savedAt,
        scout_profile: scoutProfile,
        room_key: entryRoomKey,
        mode: isMobileLayout ? 'match' : scoutingMode,
        event_key: selectedEventKey,
        match_key: entryMatchKey,
        match_display: selectedMatch.display_name,
        team_key: selectedTeam.team_key,
        team_label: selectedTeam.team_label,
        alliance: selectedTeam.alliance,
        station: selectedTeam.station,
        points: pointsSummary,
        form,
        driver_competency: driverScore,
        manual_rating: manualRating,
        overall_scout_rating: overallRating,
        scouting_api_rating: apiRating,
        api_snapshot: apiSnapshot,
        notes: normalizeScoutingNotes(scoutNotes),
        tags: scoutTags,
        entry_source: entrySource,
        auto_scout_meta: autoScoutMeta,
        field_overrides: fieldOverrides,
      });
      if ((getWorkspaceSession()?.workspace.id ?? null) !== workspaceId) {
        setErrorText('Your team workspace changed while saving. Switch back to the original workspace to save this report.');
        return;
      }
      const current = withReportsFromOtherTabs(latestEntriesRef.current, readStoredEntries(workspaceId));
      const nextEntries = [entry, ...current.filter((row) => row.id !== previousReport?.id)].slice(0, 600);
      try {
        // Confirm storage before reporting success or clearing a rapid form.
        setItemMakingRoom(scoutingEntriesStorageKey(workspaceId), JSON.stringify(nextEntries));
      } catch {
        setEntryStorageFailed(true);
        setErrorText('Could not save this report because device storage is full or unavailable. Your form is still here. Free some space, then try Save again.');
        return;
      }
      setEntryStorageFailed(false);
      latestEntriesRef.current = nextEntries;
      setEntries(nextEntries);
      // Saved for real: this match's draft is done.
      setDraftStorageFailed(!writeScoutDraft(
        scoutDraftKey(workspaceId, selectedMatch.match_key, selectedTeam.team_key),
        null,
      ));
      setLastSavedAt(savedAt);
      setLastSavedEntryId(entry.id);
      setErrorText('');
      hapticSuccess();
      const label = `${previousReport ? 'Updated' : 'Saved'} ${scoutingTeamLabel(selectedTeam.team_key)} · ${overallRating.score_0_100}/100${entrySource === 'reviewed_auto' ? ' · reviewed auto draft' : ''}.`;
      const roomKey = activeRoom?.room_key || null;
      setStatusText(`${label} ${roomKey ? 'Saved on this phone; syncing to your team…' : 'Saved on this phone.'}`);
      if (!isMobileLayout && scoutingMode === 'rapid') {
        setForm(EMPTY_FORM);
        setScoutNotes('');
        setScoutTags([]);
        setCountdown(MATCH_DURATION_SEC);
      }
      savedEntry = entry;
      followUp = {
        label,
        roomKey,
        needsApiSnapshot: !snapshotCached,
        teamKey: selectedTeam.team_key,
        eventKey: selectedEventKey,
        manualRating,
        baseline,
      };
    } finally {
      setSavingEntry(false);
    }
    if (savedEntry && followUp) holdSaveForUndo(savedEntry, followUp, replacedReport);
  }

  function holdSaveForUndo(
    entry: SavedScoutingEntry,
    context: Parameters<typeof finishEntryInBackground>[1],
    replaced: SavedScoutingEntry | null,
  ) {
    let settled = false;
    const toastId = showToast({
      message: `${replaced ? 'Updated' : 'Saved'} ${scoutingTeamLabel(entry.team_key)} in ${entry.match_display}`,
      actionLabel: 'Undo',
      onAction: () => {
        settled = true;
        if (heldSaveRef.current?.toastId === toastId) heldSaveRef.current = null;
        undoSavedEntry(entry, replaced);
      },
      onClose: (reason) => {
        if (reason === 'action' || settled) return;
        settled = true;
        if (heldSaveRef.current?.toastId === toastId) heldSaveRef.current = null;
        void finishEntryInBackground(entry, context);
      },
    });
    heldSaveRef.current = { entryId: entry.id, toastId };
  }

  function undoSavedEntry(entry: SavedScoutingEntry, replaced: SavedScoutingEntry | null) {
    if (entriesWorkspaceRef.current !== workspaceId) return;
    const without = withReportsFromOtherTabs(latestEntriesRef.current, readStoredEntries(workspaceId)).filter((row) => row.id !== entry.id);
    const nextEntries = replaced ? [replaced, ...without].slice(0, 600) : without;
    try {
      setItemMakingRoom(scoutingEntriesStorageKey(workspaceId), JSON.stringify(nextEntries));
    } catch {
      setErrorText('Could not undo: device storage is unavailable. The report is still saved on this phone.');
      return;
    }
    latestEntriesRef.current = nextEntries;
    setEntries(nextEntries);
    setLastSavedEntryId(replaced?.id ?? '');
    // Back to an unsaved draft, so the counters survive a reload like any other draft.
    const draftKey = scoutDraftKey(workspaceId, entry.match_key, entry.team_key);
    setDraftStorageFailed(!writeScoutDraft(draftKey, {
      form: entry.form, notes: entry.notes ?? '', tags: entry.tags ?? [], saved_at_ms: Date.now(),
    }));
    if (selectedDraftKey === draftKey) {
      setForm({ ...EMPTY_FORM, ...entry.form });
      setScoutNotes(entry.notes ?? '');
      setScoutTags(entry.tags ?? []);
    }
    hapticUndo();
    setStatusText(replaced
      ? 'Undone. Your earlier report is back, and this one is a draft again.'
      : 'Undone. This report is a draft again on this phone.');
  }

  // After the entry is safely on the phone: fill in team intel if it wasn't
  // cached, then sync to the room. The scout is already on the next match.
  async function finishEntryInBackground(
    savedEntry: SavedScoutingEntry,
    context: {
      label: string;
      roomKey: string | null;
      needsApiSnapshot: boolean;
      teamKey: string;
      eventKey: string;
      manualRating: typeof liveManualRating;
      baseline: (typeof eventApiBaselineByTeam)[string] | null;
    },
  ) {
    const savedWorkspaceId = entriesWorkspaceRef.current;
    let entry = savedEntry;
    if (context.needsApiSnapshot) {
      const snapshot = await resolveApiSnapshot(context.teamKey, context.eventKey);
      if (entriesWorkspaceRef.current !== savedWorkspaceId) return;
      if (snapshot) {
        entry = {
          ...entry,
          api_snapshot: snapshot,
          scouting_api_rating: scoutingApiRating(context.manualRating, snapshot, context.baseline),
        };
        setEntries((current) => {
          const latest = current.find(row => row.id === entry.id);
          // Undone or cleared while team stats loaded: don't bring it back.
          if (!latest) return current;
          return mergeEntry(current, { ...entry, room_key: latest.room_key ?? entry.room_key, server_synced: latest.server_synced ?? entry.server_synced });
        });
      }
    }
    const roomKey = context.roomKey;
    if (!roomKey) return;
    // The share loop skips a report this is already sending.
    const sharingKey = `${savedWorkspaceId}|${roomKey}|${entry.id}`;
    sharingEntriesRef.current.add(sharingKey);
    try {
      await syncEntryToRoom(entry, roomKey, context.label);
    } finally {
      sharingEntriesRef.current.delete(sharingKey);
    }
  }

  async function syncEntryToRoom(entry: SavedScoutingEntry, roomKey: string, label: string) {
    let syncSuffix: string;
    let roomAccessToken = await ensureRoomAccessToken(roomKey);
    if (!roomAccessToken) {
      setRoomErrorText('Room access token missing or expired. Re-join room before syncing entries.');
      syncSuffix = 'Saved on this phone; room sync skipped (rejoin the room).';
    } else {
      const syncOnce = async (token: string) => {
        const sync = await saveScoutingRoomEntry(roomKey, {
          entry,
          scout_profile: scoutProfile,
          client_entry_id: entry.id,
          room_access_token: token,
          timeoutMs: 30000,
        });
        const syncedEntry = normalizeEntry(sync.entry.entry);
        if (syncedEntry) {
          const syncedWithRoom = {
            ...syncedEntry,
            room_key: normalizeRoomKey(sync.entry.room_key || roomKey) || syncedEntry.room_key || null,
            server_synced: true,
          } satisfies SavedScoutingEntry;
          setEntries((current) => (current.some((row) => row.id === syncedWithRoom.id) ? mergeEntry(current, syncedWithRoom) : current));
        }
      };
      try {
        await syncOnce(roomAccessToken);
        syncSuffix = roomSyncedLabel(roomKey);
        setRoomErrorText('');
      } catch (error) {
        if (error instanceof QueuedForSyncError) {
          // Queued, not failed: the offline queue replays it on reconnect.
          setRoomErrorText('');
          setStatusText(`${label} ${SAVED_ON_PHONE_NOTICE}`);
          return;
        }
        const detail = (error as Error).message || 'Room sync failed.';
        let nextDetail = roomRequestErrorMessage(detail, 'Saving to the scouting room');
        if (isRoomAccessAuthError(detail)) {
          roomAccessToken = await refreshRoomAccessSession(roomKey, { silent: true });
          if (roomAccessToken) {
            try {
              await syncOnce(roomAccessToken);
              setRoomErrorText('');
              setStatusText(`${label} ${roomSyncedLabel(roomKey)}`);
              return;
            } catch (retryError) {
              if (retryError instanceof QueuedForSyncError) {
                setRoomErrorText('');
                setStatusText(`${label} ${SAVED_ON_PHONE_NOTICE}`);
                return;
              }
              nextDetail = roomRequestErrorMessage((retryError as Error).message || detail, 'Saving to the scouting room');
            }
          }
        }
        setRoomErrorText(nextDetail);
        syncSuffix = `Saved on this phone; room sync failed (${nextDetail}). Trying again shortly.`;
        // The share loop resends unsynced room reports; run it again once the server
        // has had a moment, instead of waiting for a reload or a reconnect.
        window.setTimeout(() => setShareRetryNonce((value) => value + 1), 30_000);
      }
    }
    setStatusText(`${label} ${syncSuffix}`);
  }

  function clearAllEntries() {
    const confirmed = window.confirm('Clear all local scouting entries on this device?');
    if (!confirmed) return;
    setEntries([]);
    setLastSavedEntryId('');
    setStatusText('Cleared entries.');
  }


  function exportEntriesHtml() {
    const filtered = historyMineOnly
      ? entries.filter((e) => normalizeScoutProfile(e.scout_profile) === scoutProfile)
      : entries;
    if (filtered.length === 0) return;

    const esc = (v: unknown) =>
      String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    const stars = (n: number | null) =>
      n === null
        ? '<span style="color:#64748b;font-size:0.8em">—</span>'
        : '★'.repeat(Math.max(0, Math.min(5, Math.round(n)))) + '☆'.repeat(Math.max(0, 5 - Math.min(5, Math.round(n))));

    const badge = (val: number, max: number) => {
      const pct = max > 0 ? val / max : 0;
      const color = pct >= 0.7 ? '#2bd171' : pct >= 0.4 ? '#f59e0b' : '#ef4444';
      return `<span style="display:inline-block;min-width:36px;padding:2px 7px;border-radius:99px;background:${color}22;color:${color};font-weight:700;font-size:0.85em">${val}</span>`;
    };

    const rows = filtered
      .slice()
      .sort((a, b) => a.match_key.localeCompare(b.match_key))
      .map((e) => {
        const allianceColor = e.alliance === 'red' ? '#ef4444' : '#3b82f6';
        const allianceBg = e.alliance === 'red' ? '#ef444418' : '#3b82f618';
        return `<tr>
          <td style="white-space:nowrap"><strong style="color:#e2e8f0">${esc(e.match_display)}</strong></td>
          <td>
            <div style="font-weight:700;color:${allianceColor}">${esc(e.team_label)}</div>
            <div style="font-size:0.78em;background:${allianceBg};color:${allianceColor};display:inline-block;padding:1px 6px;border-radius:4px;margin-top:2px">${esc(e.alliance.toUpperCase())} ${esc(e.station ?? '')}</div>
          </td>
          <td style="text-align:center">${badge(e.points.auto, 60)}</td>
          <td style="text-align:center">${badge(e.points.teleop, 150)}</td>
          <td style="text-align:center">${badge(e.points.endgame, 30)}</td>
          <td style="text-align:center"><strong style="color:#e2e8f0;font-size:1.05em">${badge(e.points.total, 200)}</strong></td>
          <td style="text-align:center;font-size:0.9em">${e.form.auto_mobility ? '<span style="color:#2bd171">✓ Mob</span>' : '<span style="color:#64748b">–</span>'} ${e.form.auto_scored > 0 ? `<span style="color:#2bd171">+${e.form.auto_scored}</span>` : ''}</td>
          <td style="text-align:center">${esc(e.form.teleop_scored)} <span style="color:#64748b;font-size:0.8em">/ ${esc(e.form.teleop_scored + e.form.teleop_missed)} att</span></td>
          <td style="text-align:center"><span style="color:#e2e8f0">${esc(e.form.endgame_mode.replace(/_/g, ' '))}</span></td>
          <td style="text-align:center" title="Offense / Defense / Field Awareness">${stars(e.form.offense_level_1_5)}<br><small style="color:#94a3b8">OFF</small></td>
          <td style="text-align:center">${badge(Math.round(e.overall_scout_rating.score_0_100), 100)}</td>
          <td style="max-width:200px;font-size:0.85em;color:#cbd5e1">${esc(e.notes) || '<span style="color:#475569">—</span>'}</td>
          <td style="font-size:0.78em;color:#64748b;white-space:nowrap">${esc(e.scout_profile)}</td>
        </tr>`;
      })
      .join('\n');

    const eventLabel = selectedEventKey ? eventDisplayName(selectedEventKey) : 'All Events';
    // A file outlives the day it was made, so it keeps the year.
    const exportedAt = new Date().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Scouting Report — ${esc(eventLabel)}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    background: #0d1520;
    color: #94a3b8;
    font-size: 14px;
    padding: 16px;
  }
  h1 { color: #e2e8f0; font-size: 1.3em; margin-bottom: 4px; }
  .meta { color: #475569; font-size: 0.82em; margin-bottom: 20px; }
  .meta strong { color: #64748b; }
  .table-wrap { overflow-x: auto; border-radius: 12px; border: 1px solid #1e2d3d; }
  table { border-collapse: collapse; width: 100%; min-width: 900px; }
  thead th {
    background: #111d2b;
    color: #64748b;
    font-size: 0.75em;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    padding: 10px 12px;
    text-align: left;
    white-space: nowrap;
    position: sticky;
    top: 0;
    border-bottom: 1px solid #1e2d3d;
  }
  tbody tr { border-bottom: 1px solid #131f2b; }
  tbody tr:last-child { border-bottom: none; }
  tbody tr:nth-child(even) { background: #0f1a26; }
  tbody tr:nth-child(odd)  { background: #0d1520; }
  tbody tr:hover { background: #162233; }
  td { padding: 10px 12px; vertical-align: middle; }
  .summary-bar {
    display: flex;
    gap: 20px;
    flex-wrap: wrap;
    margin-bottom: 20px;
    padding: 14px 18px;
    background: #111d2b;
    border-radius: 10px;
    border: 1px solid #1e2d3d;
  }
  .kpi { display: flex; flex-direction: column; gap: 2px; }
  .kpi-val { font-size: 1.5em; font-weight: 700; color: #e2e8f0; }
  .kpi-label { font-size: 0.75em; color: #475569; text-transform: uppercase; letter-spacing: 0.05em; }
</style>
</head>
<body>
  <h1>Scouting Report — ${esc(eventLabel)}</h1>
  <p class="meta">Exported <strong>${esc(exportedAt)}</strong> &nbsp;·&nbsp; <strong>${filtered.length}</strong> entries${historyMineOnly && scoutProfile ? ` &nbsp;·&nbsp; Scout: <strong>${esc(scoutProfile)}</strong>` : ''}</p>

  <div class="summary-bar">
    <div class="kpi"><span class="kpi-val">${filtered.length}</span><span class="kpi-label">Entries</span></div>
    <div class="kpi"><span class="kpi-val">${Math.round(filtered.reduce((s, e) => s + e.points.total, 0) / (filtered.length || 1))}</span><span class="kpi-label">Avg Total Pts</span></div>
    <div class="kpi"><span class="kpi-val">${Math.round(filtered.reduce((s, e) => s + e.points.auto, 0) / (filtered.length || 1))}</span><span class="kpi-label">Avg Auto</span></div>
    <div class="kpi"><span class="kpi-val">${Math.round(filtered.reduce((s, e) => s + e.points.teleop, 0) / (filtered.length || 1))}</span><span class="kpi-label">Avg Teleop</span></div>
    <div class="kpi"><span class="kpi-val">${new Set(filtered.map((e) => e.team_key)).size}</span><span class="kpi-label">Teams</span></div>
  </div>

  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>Match</th><th>Team</th><th>Auto Pts</th><th>Teleop Pts</th><th>End Pts</th><th>Total</th>
          <th>Auto</th><th>Teleop Shots</th><th>Endgame</th><th>Offense</th><th>Rating</th><th>Notes</th><th>Scout</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
</body>
</html>`;

    const filename = entryFileName(selectedEventKey || 'all-events', historyMineOnly ? scoutProfile : 'all').replace('.json', '.html');
    void exportTextFile(filename, html, 'text/html;charset=utf-8')
      .catch(() => setStatusText('The report could not be exported. Your saved entries are still here.'));
  }

  function exportEntriesCsv() {
    const filtered = historyMineOnly
      ? entries.filter((e) => normalizeScoutProfile(e.scout_profile) === scoutProfile)
      : entries;
    if (filtered.length === 0) return;

    const byTeam = new Map<string, typeof filtered>();
    for (const entry of filtered) {
      const list = byTeam.get(entry.team_key) ?? [];
      list.push(entry);
      byTeam.set(entry.team_key, list);
    }

    const avg = (arr: number[]) => arr.length ? Math.round(arr.reduce((s, v) => s + v, 0) / arr.length) : '';
    const avgLevel = (arr: (number | null)[]) => {
      const valid = arr.filter((v): v is number => v !== null);
      return valid.length ? (valid.reduce((s, v) => s + v, 0) / valid.length).toFixed(1) : MISSING;
    };

    const headers = [
      'Team', 'Team Key', 'Matches Scouted',
      'Avg Total Pts', 'Avg Auto Pts', 'Avg Teleop Pts', 'Avg Endgame Pts',
      'Avg Overall Score', 'Avg Driver Score', 'Avg Manual Score',
      'Avg Offense (1-5)', 'Avg Defense (1-5)', 'Avg Field Awareness (1-5)',
      'Avg Decision Quality (1-5)', 'Avg Communication (1-5)',
      'Avg Anti-Defense (1-5)', 'Avg Escape (1-5)',
      'Matches', 'All Notes',
    ];

    const rows = Array.from(byTeam.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([teamKey, teamEntries]) => {
        const sorted = teamEntries.slice().sort((a, b) => a.match_key.localeCompare(b.match_key));
        const n = sorted.length;
        const matchList = sorted.map((e) => e.match_display).join(', ');
        const notes = sorted.map((e) => e.notes).filter(Boolean).join(' | ');
        return [
          sorted[0].team_label,
          teamKey,
          n,
          avg(sorted.map((e) => e.points.total)),
          avg(sorted.map((e) => e.points.auto)),
          avg(sorted.map((e) => e.points.teleop)),
          avg(sorted.map((e) => e.points.endgame)),
          avg(sorted.map((e) => e.overall_scout_rating.score_0_100)),
          avg(sorted.map((e) => e.driver_competency.score_0_100)),
          avg(sorted.map((e) => e.manual_rating.score_0_100)),
          avgLevel(sorted.map((e) => e.form.offense_level_1_5)),
          avgLevel(sorted.map((e) => e.form.defense_level_1_5)),
          avgLevel(sorted.map((e) => e.form.field_awareness_1_5)),
          avgLevel(sorted.map((e) => e.form.decision_quality_1_5)),
          avgLevel(sorted.map((e) => e.form.communication_1_5)),
          avgLevel(sorted.map((e) => e.form.anti_defense_level_1_5)),
          avgLevel(sorted.map((e) => e.form.escape_level_1_5)),
          matchList,
          notes,
        ];
      });

    const filename = entryFileName(selectedEventKey || 'all-events', historyMineOnly ? scoutProfile : 'all').replace('.json', '.csv');
    void downloadCsv(filename, headers, rows).catch(() => setStatusText('The CSV could not be exported. Your saved entries are still here.'));
  }

  function reconnectRoomSocket() {
    if (!activeRoom?.room_key) {
      setRoomErrorText('Join a room before reconnecting.');
      return;
    }
    roomReconnectAttemptsRef.current = 0;
    if (roomReconnectTimerRef.current !== null) {
      window.clearTimeout(roomReconnectTimerRef.current);
      roomReconnectTimerRef.current = null;
    }
    setRoomConnectionState('connecting');
    setRoomSocketNonce((current) => current + 1);
    setStatusText(`Reconnecting room…`);
  }

  function focusSidebarSection(section: SidebarSection) {
    setSidebarSection(section);
    window.requestAnimationFrame(() => {
      const target =
        section === 'setup'
          ? setupSectionRef.current
          : section === 'room'
            ? roomSectionRef.current
            : dataSectionRef.current;
      target?.scrollIntoView({ behavior: 'smooth', block: isMobileLayout ? 'start' : 'nearest' });
    });
  }

  const saveReady =
    Boolean(selectedEventKey)
    && Boolean(selectedMatchKey)
    && Boolean(selectedTeamKey)
    && hasScoutProfile;
  const roomMemberCount = roomPresence.reduce((sum, member) => sum + member.connections, 0);
  const roomConnectionLabel =
    roomConnectionState === 'connected'
      ? 'Connected'
      : roomConnectionState === 'connecting'
        ? 'Connecting'
        : 'Offline';
  const setupSectionSummary = selectedTeamKey
    ? `${selectedMatch?.display_name || 'Match selected'} · ${scoutingTeamLabel(selectedTeamKey)}`
    : selectedMatch?.display_name
      ? `${selectedMatch.display_name} selected. Pick the robot to scout.`
      : selectedEventKey
        ? `${eventDisplayName(selectedEventKey)} loaded. Choose a match to continue.`
        : 'Pick an event, match, and robot before the match starts.';
  const roomSectionSummary = activeRoom?.room_key
    ? `${roomConnectionLabel} · ${roomMemberCount} active member${roomMemberCount === 1 ? '' : 's'}`
    : 'Not in a room. Entries stay local until you join one.';
  const dataSectionSummary = entries.length > 0
    ? `${entries.length} saved entr${entries.length === 1 ? 'y' : 'ies'} · Last save ${relativeFromTimestamp(lastSavedAt)}`
    : saveReady
      ? 'Ready to save the first scouting entry.'
      : 'Set scout name, event, match, and team to enable save.';
  const activeSectionTitle =
    sidebarSection === 'setup'
      ? 'Robot'
      : sidebarSection === 'room'
        ? 'Room'
        : 'Saved';
  const activeSectionSummary =
    sidebarSection === 'setup'
      ? setupSectionSummary
      : sidebarSection === 'room'
        ? roomSectionSummary
        : dataSectionSummary;
  const showSetupSidebarSection = !isMobileLayout || sidebarSection === 'setup';
  const showRoomSidebarSection = !isMobileLayout || sidebarSection === 'setup';
  const showDataSidebarSection = !isMobileLayout || sidebarSection === 'data';
  const autoScoutEnabled = effectiveCaptureMode === 'auto';
  const autoScoutInsightRows = Object.entries(autoScout.derivedInsights || {});
  const setupHeaderCollapseEligible = !isMobileLayout || mobileFinderOpen;
  // Desktop setup controls stay in place while scrolling or focusing a field.
  // An automatic collapse moved WebKit's newly focused control off-screen.
  const setupHeaderCollapsed = setupHeaderCollapseEligible && setupHeaderManuallyCollapsed;
  const scoutingSidebarSideCollapsed = !isMobileLayout && setupHeaderManuallyCollapsed;

  function renderAutoScoutBadge(fieldName: string) {
    if (!autoScoutEnabled) return null;
    const badge = autoScout.getFieldBadge(fieldName);
    if (!badge) return null;
    const canOpenEvidence = badge.evidenceCount > 0;
    return (
      <AutoScoutFieldBadge
        label={badge.label}
        tone={badge.tone}
        confidence={badge.confidence}
        evidenceCount={badge.evidenceCount}
        onClick={canOpenEvidence ? () => { void autoScout.openEvidence(fieldName); } : undefined}
      />
    );
  }

  const captureAutoCard = showCaptureAutoCard ? (
    <SurfaceCard title="Auto" hideTitleOnPhone className={phaseEmphasis('Auto')}>
      <div className="scout-control-card">
        {countersFor('auto').map((field) => (
          <CounterInput
            key={field.key}
            label={field.label}
            value={form[field.key]}
            onChange={(next) => {
              startClockOnFirstAutoTap(next > form[field.key]);
              updateCounter(field.key, next);
            }}
            step={field.step}
            badge={renderAutoScoutBadge(field.key)}
          />
        ))}
        <FieldToggle
          label="Mobility"
          hint={form.auto_mobility ? 'Done' : 'Not done'}
          badge={renderAutoScoutBadge('auto_mobility')}
          checked={form.auto_mobility}
          onCheckedChange={(next) => {
            hapticTap();
            setForm((current) => ({ ...current, auto_mobility: next }));
          }}
        />
        {scalesFor('auto').map((field) => (
          <ScaleInput
            key={field.key}
            label={field.label}
            value={form[field.key]}
            onChange={(next) => setForm((current) => ({ ...current, [field.key]: next }))}
            badge={renderAutoScoutBadge(field.key)}
          />
        ))}
      </div>
    </SurfaceCard>
  ) : null;

  const captureEndgameCard = showCaptureEndgameCard ? (
    <SurfaceCard title="Endgame" hideTitleOnPhone className={phaseEmphasis('Endgame')}>
      <div className="scout-control-card">
        {isMobileLayout ? (
          <FieldRadioGroup
            legend="Endgame result"
            name="phone-endgame-result"
            value={form.endgame_mode}
            onValueChange={(next) => setForm((current) => ({ ...current, endgame_mode: next as EndgameMode }))}
            options={Object.entries(ENDGAME_LABELS).map(([value, label]) => ({ value, label }))}
          />
        ) : (
        <FieldSelect
          label="Endgame result"
          badge={renderAutoScoutBadge('endgame_mode')}
          value={form.endgame_mode}
          onChange={(event) =>
            setForm((current) => ({
              ...current,
              endgame_mode: event.target.value as EndgameMode,
            }))
          }
        >
          <option value="none">{ENDGAME_LABELS.none}</option>
          <option value="kept_scoring">{ENDGAME_LABELS.kept_scoring}</option>
          <option value="parked">{ENDGAME_LABELS.parked}</option>
          <option value="climb_level_1">{ENDGAME_LABELS.climb_level_1}</option>
          <option value="climb_level_2">{ENDGAME_LABELS.climb_level_2}</option>
          <option value="climb_level_3">{ENDGAME_LABELS.climb_level_3}</option>
        </FieldSelect>
        )}
        {/* These were buttons whose only state signal was the word at the end
            of their own label, so nothing announced them as on or off. A switch
            carries aria-checked. */}
        <FieldToggle
          label="Climbed while defended"
          badge={renderAutoScoutBadge('climbed_under_pressure')}
          checked={form.climbed_under_pressure}
          onCheckedChange={(next) => {
            hapticTap();
            setForm((current) => ({ ...current, climbed_under_pressure: next }));
          }}
        />
        <FieldToggle
          label="Protected-zone risk"
          hint={form.protected_zone_risk ? 'High' : 'Low'}
          badge={renderAutoScoutBadge('protected_zone_risk')}
          checked={form.protected_zone_risk}
          onCheckedChange={(next) => {
            hapticTap();
            setForm((current) => ({ ...current, protected_zone_risk: next }));
          }}
        />
        <p className="scout-card-note">Current endgame points: {ENDGAME_POINTS[form.endgame_mode]}</p>
      </div>
    </SurfaceCard>
  ) : null;

  function reconnectPhoneRoom() {
    if (activeRoom?.room_key) { reconnectRoomSocket(); return; }
    teamAutoJoinSuspendedRef.current = false;
    teamRoomJoinRef.current = '';
    teamJoinAttemptsRef.current = 0;
    setTeamJoinNonce((current) => current + 1);
    teamRoom.retry?.();
  }

  const phoneRoomStatus = activeRoom || roomConnectionState === 'connecting' || (workspace && selectedEventKey) ? (
    <div className={styles.roomStatus} role="status" aria-label="Room connection">
      <span>{roomConnectionState === 'connected' ? inTeamRoom ? 'Team room connected' : 'Room connected' : roomConnectionState === 'connecting' ? 'Joining room…' : 'Room disconnected'}</span>
      {workspace && selectedEventKey && roomConnectionState !== 'connected' ? (
        <button type="button" className="center-btn ghost" onClick={reconnectPhoneRoom}>Reconnect</button>
      ) : null}
      {activeRoom?.room_key && !inTeamRoom ? <div className={styles.roomKey}><strong>{activeRoom.room_key}</strong><button type="button" className="center-btn ghost" onClick={copyRoomKey}>Copy Key</button></div> : null}
    </div>
  ) : null;

  const roomToolsContent = (<>
        <SurfaceCard title="Scout Profile">
          <div className="scout-profile-grid">
            <label className="center-label" htmlFor="scout-profile-name">
              Scout Name
            </label>
            <input
              id="scout-profile-name"
              className="center-input"
              value={scoutProfile}
              onChange={(event) => setScoutProfile(normalizeScoutProfile(event.target.value))}
              placeholder="Required before saving (e.g., Jamal)"
              readOnly={Boolean(workspace)}
              aria-describedby={workspace ? 'scout-profile-workspace-note' : undefined}
            />
            {workspace ? (
              <p id="scout-profile-workspace-note" className="center-callout muted">
                Your team knows you by this name. Change it on <a href="#/my-team">My Team</a>.
              </p>
            ) : null}
            {!hasScoutProfile ? (
              <p className="center-callout warning">Scout name required before saving or joining a room.</p>
            ) : null}
            <label className="center-label" htmlFor="scout-my-team-input">
              Your team
            </label>
            <div className="center-input-row">
              <input
                id="scout-my-team-input"
                className="center-input"
                value={myTeamKey ? teamNumberFromTeamKey(myTeamKey)?.toString() ?? myTeamKey : ''}
                onChange={(event) => {
                  const raw = event.target.value.trim();
                  if (!raw) { setMyTeamKey(''); return; }
                  const normalized = normalizeTeamKeyInput(raw);
                  if (normalized) setMyTeamKey(normalized);
                  else setMyTeamKey(raw.toLowerCase());
                }}
                placeholder={TEAM_NUMBER_PLACEHOLDER}
                inputMode="numeric"
              />
              {myTeamKey ? (
                <button type="button" className="center-btn ghost" onClick={() => setMyTeamKey('')}>
                  Clear
                </button>
              ) : null}
            </div>
            {!myTeamKey && workspaceTeamKey() ? (
              // The workspace already knows the team: offer it first instead of making
              // the scout find it among the event's teams (it stays a choice, because
              // picking a team switches this page to that team's opponents).
              <div className="scout-profile-chip-row">
                <button type="button" className="scout-profile-chip" onClick={() => setMyTeamKey(workspaceTeamKey())}>
                  Use {scoutingTeamLabel(workspaceTeamKey())} (your team on My Team)
                </button>
              </div>
            ) : null}
            {eventTeamOptions.length > 0 ? (
              <div className="scout-profile-chip-row">
                {eventTeamOptions
                  .filter((team) => {
                    if (!myTeamKey) return true;
                    return team.team_key === myTeamKey;
                  })
                  .slice(0, myTeamKey ? 1 : 8)
                  .map((team) => (
                    <button
                      key={`my-team-${team.team_key}`}
                      type="button"
                      className={`scout-profile-chip ${team.team_key === myTeamKey ? 'active' : ''}`.trim()}
                      onClick={() => setMyTeamKey(team.team_key)}
                    >
                      {scoutingTeamLabel(team.team_key)}
                    </button>
                  ))}
              </div>
            ) : null}
            <p className="center-callout muted">
              {myTeamKey
                ? `Scouting as ${scoutingTeamLabel(myTeamKey)}. Opponents auto-populate with schedule.`
                : 'Set your team to surface upcoming opponents.'}
            </p>
          </div>
        </SurfaceCard>

        <SurfaceCard title="Scouting Room" subtitle="Share entries live with your team.">
          {!workspace ? (
            <div className="scout-profile-grid">
              <p className="center-callout muted">
                Rooms are private to your team. Join or create your team&apos;s workspace to scout together.
                Until then, entries are saved on this device.
              </p>
              <a className="center-btn" href="#/my-team">Set up your team</a>
            </div>
          ) : (
          <div className="scout-profile-grid">
            {inTeamRoom ? (
              <p className="center-callout muted">
                You're in your team's room for <strong>{scheduleName || teamRoom.eventName || 'this event'}</strong>. Your entries reach your team on
                their own; no key needed.
              </p>
            ) : workspace && teamRoomKey && !activeRoom?.room_key && roomErrorText ? (
              <div className="center-callout warning" role="alert">
                <p>Couldn't reach your team's room yet. Your entries stay on this phone until it connects.</p>
                <button
                  type="button"
                  className="center-btn ghost"
                  onClick={() => {
                    teamAutoJoinSuspendedRef.current = false;
                    teamRoomJoinRef.current = '';
                    teamJoinAttemptsRef.current = 0;
                    setTeamJoinNonce((current) => current + 1);
                  }}
                >
                  Try again
                </button>
              </div>
            ) : workspace && selectedEventKey && teamRoom.status === 'loading' ? (
              <p className="center-callout muted">Opening your team's room…</p>
            ) : workspace && !selectedEventKey ? (
              <p className="center-callout muted">Pick an event under Robot and you'll join your team's room for it.</p>
            ) : null}
            <details className={styles.otherRooms} open={isMobileLayout || !workspace || (!inTeamRoom && Boolean(activeRoom?.room_key))}>
            <summary>{inTeamRoom || !activeRoom?.room_key ? 'Use a room key instead' : 'Room key'}</summary>
            <label className="center-label" htmlFor="scout-room-key">
              Room Key
            </label>
            <div className="center-input-row">
              <input
                id="scout-room-key"
                value={roomKeyInput}
                onChange={(event) => setRoomKeyInput(normalizeRoomKey(event.target.value))}
                placeholder={activeRoom?.room_key ? activeRoom.room_key : 'Enter key to join, or leave blank to create'}
                aria-label="Scouting room key"
                disabled={!hasScoutProfile}
              />
              <button
                type="button"
                className="center-btn"
                onClick={() => {
                  suspendTeamAutoJoin();
                  void createOrJoinRoom();
                }}
                disabled={!hasScoutProfile}
              >
                {activeRoom?.room_key
                  ? roomKeyInput && normalizeRoomKey(roomKeyInput) !== normalizeRoomKey(activeRoom.room_key)
                    ? 'Switch Room'
                    : 'Rejoin'
                  : roomKeyInput
                    ? 'Join Room'
                    : 'Create Room'}
              </button>
            </div>
            <div className="center-actions-row compact">
              <button
                type="button"
                className="center-btn ghost"
                onClick={() => {
                  if (activeRoom?.room_key) {
                    setRoomQrOpen(true);
                    return;
                  }
                  setQrImportOpen(true);
                }}
                disabled={!hasScoutProfile}
              >
                <QrCodeIcon className="icon-inline" /> {activeRoom?.room_key ? 'QR Code' : 'Scan QR Code'}
              </button>
            </div>
            </details>
            {activeRoom?.room_key ? (
              <>
                <div className="center-status-row compact scout-status-row">
                  {!isMobileLayout ? <span className="center-chip">Room: {activeRoom.room_key}</span> : null}
                  <span className={`center-chip timer ${roomConnectionState === 'connected' ? 'live' : roomConnectionState === 'connecting' ? 'upcoming' : 'ended'}`.trim()}>
                    {roomConnectionState === 'connected' ? <><WifiIcon className="icon-inline" /> Connected</> : roomConnectionState === 'connecting' ? 'Connecting…' : <><WifiOffIcon className="icon-inline" /> Disconnected</>}
                  </span>
                  <span className="center-chip">Members: {roomPresence.reduce((sum, member) => sum + member.connections, 0)}</span>
                  <span className="center-chip">
                    Leader: {roomLeaderProfile || MISSING}
                  </span>
                </div>
                {roomPresence.length > 0 ? (
                  <div className="scout-profile-chip-row">
                    {roomPresence.map((member) => (
                      <span key={`presence-${member.scout_profile}`} className="scout-profile-chip active">
                        {member.scout_profile} ({member.connections})
                      </span>
                    ))}
                  </div>
                ) : null}
                {secondaryLeaderProfiles.length > 0 ? (
                  <p className="center-callout muted" style={{ marginTop: '0.55rem' }}>
                    Secondary leaders: <strong>{secondaryLeaderProfiles.join(', ')}</strong>
                  </p>
                ) : null}
                {hasRoomOwnerAuthority ? (
                  <div className="scout-profile-grid" style={{ marginTop: '0.55rem' }}>
                    <p className="center-callout muted" style={{ marginBottom: '0.25rem' }}>
                      Leader controls
                    </p>
                    {promotableRoomMembers.length > 0 ? (
                      <div className="center-actions-row compact">
                        {promotableRoomMembers.map((member) => (
                          <button
                            key={`promote-member-${member.scout_profile}`}
                            type="button"
                            className="center-btn ghost"
                            onClick={() => { void updateSecondaryLeader(member.scout_profile, 'promote'); }}
                            disabled={roomPromotePendingProfile.toLowerCase() === member.scout_profile.toLowerCase()}
                          >
                            {roomPromotePendingProfile.toLowerCase() === member.scout_profile.toLowerCase()
                              ? `Promoting ${member.scout_profile}…`
                              : `Promote ${member.scout_profile}`}
                          </button>
                        ))}
                      </div>
                    ) : null}
                    {demotableSecondaryLeaders.length > 0 ? (
                      <div className="center-actions-row compact">
                        {demotableSecondaryLeaders.map((profile) => (
                          <button
                            key={`demote-leader-${profile}`}
                            type="button"
                            className="center-btn ghost"
                            onClick={() => { void updateSecondaryLeader(profile, 'demote'); }}
                            disabled={roomDemotePendingProfile.toLowerCase() === profile.toLowerCase()}
                          >
                            {roomDemotePendingProfile.toLowerCase() === profile.toLowerCase()
                              ? `Removing ${profile}…`
                              : `Remove Leader ${profile}`}
                          </button>
                        ))}
                      </div>
                    ) : null}
                    {kickableRoomMembers.length > 0 ? (
                      <div className="center-actions-row compact">
                        {kickableRoomMembers.map((member) => (
                          <button
                            key={`kick-member-${member.scout_profile}`}
                            type="button"
                            className="center-btn ghost"
                            onClick={() => { void kickRoomMember(member.scout_profile); }}
                            disabled={roomKickPendingProfile.toLowerCase() === member.scout_profile.toLowerCase()}
                          >
                            {roomKickPendingProfile.toLowerCase() === member.scout_profile.toLowerCase()
                              ? `Removing ${member.scout_profile}…`
                              : `Remove ${member.scout_profile}`}
                          </button>
                        ))}
                      </div>
                    ) : null}
                    {roomLeaderActionError ? (
                      <p className="center-callout warning" role="alert">{roomLeaderActionError}</p>
                    ) : null}
                  </div>
                ) : null}
                {inTeamRoom ? null : myRoomAssignments.length > 0 ? (
                  <div className="scout-profile-grid" style={{ marginTop: '0.55rem' }}>
                    <p className="center-callout muted" style={{ marginBottom: '0.25rem' }}>
                      Assigned to you: {myRoomAssignments.length} slot{myRoomAssignments.length === 1 ? '' : 's'}.
                    </p>
                    <div className="center-actions-row compact">
                      {myRoomAssignments.slice(0, 12).map((assignment) => (
                        <button
                          key={`my-room-assignment-${assignment.assignment_id}-${assignment.match_key}-${assignment.team_key}`}
                          type="button"
                          className="center-btn ghost"
                          onClick={() => {
                            setSelectedMatchKey(assignment.match_key);
                            setSelectedTeamKey(assignment.team_key);
                            setStatusText(`Loaded assignment ${assignment.match_display} · ${assignment.team_display}.`);
                          }}
                          title={`Load ${assignment.match_display} ${assignment.team_display}`}
                        >
                          {assignment.match_display} · {assignment.team_display}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="center-callout muted" style={{ marginTop: '0.55rem' }}>
                    No room assignments currently mapped to scout profile <strong>{scoutProfile || MISSING}</strong>.
                  </p>
                )}
                <div className="center-actions-row">
                  {!isMobileLayout ? <button type="button" className="center-btn ghost" onClick={copyRoomKey}>
                    <CopyIcon className="icon-inline" /> Copy Key
                  </button> : null}
                  <button type="button" className="center-btn ghost" onClick={reconnectRoomSocket}>
                    <RefreshIcon className="icon-inline" /> Reconnect
                  </button>
                  <button
                    type="button"
                    className="center-btn ghost"
                    onClick={() => {
                      suspendTeamAutoJoin();
                      leaveRoom();
                    }}
                  >
                    <LogOutIcon className="icon-inline" /> Leave Room
                  </button>
                </div>
              </>
            ) : (
              <p className="center-callout muted">
                Not in a room. Entries saved locally.
              </p>
            )}
            {roomErrorText ? <p className="center-callout warning">{roomErrorText}</p> : null}
          </div>
          )}
        </SurfaceCard>
  </>);

  const pointSummaryCard = (
<SurfaceCard title="Point Summary">
            <div className="center-kpi-grid">
              <div className="center-kpi-card">
                <span>Auto points</span>
                <strong>{pointsSummary.auto}</strong>
              </div>
              <div className="center-kpi-card">
                <span>Teleop points</span>
                <strong>{pointsSummary.teleop}</strong>
              </div>
              <div className="center-kpi-card">
                <span>Endgame points</span>
                <strong>{pointsSummary.endgame}</strong>
              </div>
              <div className="center-kpi-card">
                <span>Total points</span>
                <strong>{pointsSummary.total}</strong>
              </div>
            </div>
          </SurfaceCard>
  );

  const liveRatingCard = (
<SurfaceCard title="Live Robot Rating">
            <div className="center-kpi-grid">
              <div className="center-kpi-card">
                <span>Overall scout score (0-100)</span>
                <strong>{liveOverallScoutRating.score_0_100.toFixed(1)}</strong>
              </div>
              <div className="center-kpi-card">
                <span>Robot ranking</span>
                <strong>
                  {liveOverallScoutRating.tier} · L{liveRobotRankLevel}/5
                </strong>
              </div>
            </div>
            <p className="center-callout muted">
              Updates instantly from scout data. Saved ratings appear after save.
            </p>
          </SurfaceCard>
  );

  const notesCard = (
<SurfaceCard
            title="Per-Game Scouting Notes"
            subtitle="Context that counters and scales can't capture."
          >
          <div className="scout-notes-shell">
            <textarea
              className="scout-notes-input"
              value={scoutNotes}
              onChange={(event) => setScoutNotes(normalizeScoutingNotes(event.target.value))}
              placeholder="Example: struggled against hard pin for first 45s, recovered after driver station call, missed final climb timing."
              aria-label="Scouting notes"
            />
            <div className="center-status-row compact">
              <span className="center-chip">{scoutNotes.length}/600</span>
              <span className="center-chip">Saved on report save</span>
            </div>
            <NoteTagPicker value={scoutTags} onChange={changeScoutTags} />
          </div>
          </SurfaceCard>
  );

  const strategyCard = (
<SurfaceCard title="Driver + Strategy Scales" subtitle="1-5 qualitative signals.">
            <div className="scout-strategy-grid">
              {scalesFor('strategy').map((field) => (
                <ScaleInput
                  key={field.key}
                  label={field.label}
                  value={form[field.key]}
                  onChange={(next) => setForm((current) => ({ ...current, [field.key]: next }))}
                  badge={renderAutoScoutBadge(field.key)}
                />
              ))}
            </div>
          </SurfaceCard>
  );

  const mobilityCard = (
<SurfaceCard title={isMobileLayout ? "Anti-Defense" : "Anti-Defense + Mobility"} className={phaseEmphasis('Teleop')}>
            <div className="scout-control-card">
              {(!isMobileLayout ? countersFor('mobility') : []).map((field) => (
                <CounterInput
                  key={field.key}
                  label={field.label}
                  value={form[field.key]}
                  onChange={(next) => updateCounter(field.key, next)}
                  step={field.step}
                  badge={renderAutoScoutBadge(field.key)}
                />
              ))}
              {scalesFor('mobility').map((field) => (
                <ScaleInput
                  key={field.key}
                  label={field.label}
                  value={form[field.key]}
                  onChange={(next) => setForm((current) => ({ ...current, [field.key]: next }))}
                  badge={renderAutoScoutBadge(field.key)}
                />
              ))}
            </div>
          </SurfaceCard>
  );

  const matchTimerCard = (
<SurfaceCard title="Match Timer">
          <div className="scout-timer-shell">
            <div className="scout-timer-value">{timerClockLabel}</div>
            <span className={`center-chip timer ${timerPhaseState}`.trim()}>
              Phase: {timerPhase}
            </span>
            <span className={`center-chip timer ${liveTimer.state}`.trim()}>
              {liveTimer.label}: {liveTimer.value}
            </span>
          </div>
          <div className="center-actions-row">
            <button type="button" className="center-btn" onClick={() => toggleTimer()}>
              {timerRunning ? <><PauseIcon className="icon-inline" /> Pause</> : <><PlayIcon className="icon-inline" /> Start</>}
            </button>
            <button
              type="button"
              className="center-btn ghost"
              onClick={() => {
                setCountdown(MATCH_DURATION_SEC);
              }}
            >
              <ResetIcon className="icon-inline" /> Reset
            </button>
            <button type="button" className="center-btn ghost" onClick={syncTimerToMatch}>
              <RefreshIcon className="icon-inline" /> Sync to Match Clock
            </button>
          </div>
          <p className="center-callout muted">
            Start/Pause while scouting live. Sync pulls from match schedule.
          </p>
        </SurfaceCard>
  );

  const savedMatchesCard = (
    <SurfaceCard
            expandable
            title="Scouted Matches"
            right={<Chip tone={activeRoom?.room_key ? 'accent' : 'neutral'} dot>
              {activeRoom?.room_key ? `Room ${activeRoom.room_key}` : 'Not connected'}
            </Chip>}
          >
          {/* Phone reports wrap notes and actions; desktop keeps its existing table. */}
          <Table
            cardBreakpoint={isMobileLayout ? 1120 : undefined}
            renderCards={isMobileLayout ? (rows) => (
              <div className={styles.savedReports}>
                {rows.map((entry) => <article key={entry.id} className={styles.savedReport}>
                  <strong>{entry.match_display} · {scoutingTeamLabel(entry.team_key)}</strong>
                  <small>{eventDisplayName(entry.event_key)} · {relativeFromTimestamp(entry.saved_at_ms)} · {entry.scout_profile || 'Unknown scout'}</small>
                  <dl>
                    {[
                      ['Total points', entry.points.total],
                      ['Driver', entry.driver_competency.score_0_100],
                      ['Overall', entry.overall_scout_rating.score_0_100.toFixed(1)],
                      ['Manual', entry.manual_rating.score_0_100.toFixed(1)],
                      ['Scout+API', entry.scouting_api_rating?.score_0_100.toFixed(1) ?? MISSING],
                    ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
                  </dl>
                  <p>{entryHeadUp(entry)}</p>
                  <p><strong>Notes: </strong>{entry.notes || 'No notes'}</p>
                  <div className={styles.rowActions}>
                    <Button as="a" size="sm" variant="quiet" href={`#/match-center?event=${entry.event_key}&match=${entry.match_key}`}>Match</Button>
                    <Button as="a" size="sm" variant="quiet" href={`#/team-center?event=${entry.event_key}&team=${entry.team_key}`}>Team</Button>
                    <Button size="sm" variant="quiet" onClick={() => setQrShareEntry(entry)} icon={<QrCodeIcon className="icon-inline" />}>QR</Button>
                  </div>
                </article>)}
              </div>
            ) : undefined}
            columns={[
              {
                key: 'match_display',
                label: 'Match',
                render: (entry) => (
                  <span className={styles.matchCell}>
                    <strong>{entry.match_display}</strong>
                    <small>{scoutingTeamLabel(entry.team_key)} · {eventDisplayName(entry.event_key)}</small>
                  </span>
                ),
              },
              { key: 'saved_at_ms', label: 'Saved', sortable: true, render: (e) => relativeFromTimestamp(e.saved_at_ms) },
              { key: 'scout_profile', label: 'Scout', render: (e) => e.scout_profile || 'Unknown' },
              { key: 'points', label: 'Total', numeric: true, sortable: true, render: (e) => e.points.total },
              { key: 'driver', label: 'Driver', numeric: true, render: (e) => e.driver_competency.score_0_100 },
              { key: 'overall', label: 'Overall', numeric: true, render: (e) => e.overall_scout_rating.score_0_100.toFixed(1) },
              { key: 'manual', label: 'Manual', numeric: true, render: (e) => e.manual_rating.score_0_100.toFixed(1) },
              {
                key: 'api',
                label: 'Scout+API',
                numeric: true,
                render: (e) => (e.scouting_api_rating ? e.scouting_api_rating.score_0_100.toFixed(1) : MISSING),
              },
              { key: 'headup', label: 'Head-up', align: 'center', render: (e) => entryHeadUp(e) },
              {
                key: 'notes',
                label: 'Notes',
                render: (e) => (
                  <span className={styles.noteCell} title={e.notes || undefined}>
                    {e.notes || '—'}
                  </span>
                ),
              },
              {
                key: 'actions',
                label: 'Open',
                align: 'right',
                render: (e) => (
                  <span className={styles.rowActions}>
                    <Button
                      as="a"
                      size="sm"
                      variant="quiet"
                      href={`#/match-center?event=${e.event_key}&match=${e.match_key}`}
                      icon={<ScoreboardIcon className="icon-inline" />}
                    >
                      Match
                    </Button>
                    <Button
                      as="a"
                      size="sm"
                      variant="quiet"
                      href={`#/team-center?event=${e.event_key}&team=${e.team_key}`}
                      icon={<UsersIcon className="icon-inline" />}
                    >
                      Team
                    </Button>
                    <Button
                      size="sm"
                      variant="quiet"
                      onClick={() => setQrShareEntry(e)}
                      icon={<QrCodeIcon className="icon-inline" />}
                    >
                      QR
                    </Button>
                  </span>
                ),
              },
            ]}
            rows={visibleEntries}
            rowKey={(entry) => entry.id}
            stickyHeader
            empty="No entries yet. Save a scouting entry first."
          />
          </SurfaceCard>
  );

  const miniTimer = (
    <div
      ref={floatingTimerRef}
      className={`${floatingTimerPosition ? 'scout-mini-timer-float' : `scout-mini-timer-docked ${scoutingSidebarSideCollapsed ? 'rail' : ''}`} ${floatingTimerDragging ? 'dragging' : ''}`.trim()}
      style={floatingTimerStyle}
      aria-live="polite"
      aria-atomic="true"
      title={selectedMatch?.display_name || 'No selected match'}
    >
      <div
        className="scout-mini-timer-top scout-mini-timer-drag-handle"
        onPointerDown={handleFloatingTimerDragStart}
        onTouchStart={handleFloatingTimerTouchStart}
      >
        <strong className="scout-mini-timer-clock">{timerClockLabel}</strong>
        <span className={`center-chip timer ${timerPhaseState}`.trim()}>{timerPhase}</span>
      </div>
      <div className="scout-mini-timer-bottom">
        <span className={`scout-mini-timer-dot ${timerRunning ? 'live' : 'idle'}`.trim()} aria-hidden="true" />
        <small>{liveTimer.label}: {liveTimer.value}</small>
      </div>
      <div className="scout-mini-timer-controls" role="group" aria-label="Mini timer controls">
        <button
          type="button"
          className="scout-mini-timer-btn"
          aria-label={timerRunning ? 'Pause timer' : 'Start timer'}
          onClick={() => toggleTimer()}
        >
          {timerRunning ? <PauseIcon size={12} /> : <PlayIcon size={12} />}
        </button>
        <button
          type="button"
          className="scout-mini-timer-btn"
          aria-label="Reset timer"
          onClick={() => {
            setCountdown(MATCH_DURATION_SEC);
          }}
        >
          <ResetIcon size={12} />
        </button>
        {floatingTimerPosition ? (
          <button type="button" className="scout-mini-timer-btn" aria-label="Put the timer back in the scouting header" title="Put back in the header" onClick={() => setFloatingTimerPosition(null)}>
            <ChevronUpIcon size={12} />
          </button>
        ) : null}
      </div>
    </div>
  );

  return (
    <>
    {/* Related scouting pages stay on Robot and Saved so Scout opens directly on capture. */}
    {isMobileLayout && !mobileFinderOpen ? null : (
      <ScoutingViewBar />
    )}
    {draftStorageFailed || entryStorageFailed ? (
      <p className="center-callout danger" role="alert">
        Device storage is full or unavailable. Keep this tab open: unfinished scouting stays in memory.
        Free some space and try Save again before closing or refreshing.
      </p>
    ) : null}
    <div
      className={`center-layout center-layout-team scouting-layout-grid mobile-finder-layout ${isMobileLayout ? styles.phoneLayout : ''} ${isMobileLayout && mobileFinderOpen ? 'mobile-finder-open' : ''} ${isMobileLayout && mobileCompactMode ? 'scouting-mobile-compact' : ''} ${scoutingSidebarSideCollapsed ? 'scouting-sidebar-side-collapsed' : ''}`.trim()}
    >
      {!isMobileLayout && floatingTimerPosition ? miniTimer : null}
      {isMobileLayout ? (
        <div ref={phoneNavRef} data-tour="scouting-sections" className={`mobile-view-toggle ${styles.phoneNav}`}>
          <SegmentedTabs
            variant="board"
            className={styles.robotTabs}
            ariaLabel="Scouting mobile view switch"
            value={!mobileFinderOpen ? 'board' : sidebarSection === 'data' ? 'data' : 'setup'}
            onChange={(next) => {
              setMobileFinderOpen(next !== 'board');
              if (next !== 'board') focusSidebarSection(next === 'data' ? 'data' : 'setup');
            }}
            items={[
              { value: 'setup', label: 'Robot' },
              { value: 'board', label: 'Scout', disabled: !selectedEventKey },
              { value: 'data', label: 'Saved' },
            ]}
          />

        </div>
      ) : null}
      <aside className={`center-sidebar ${scoutingSidebarSideCollapsed ? 'scout-sidebar-side-collapsed' : ''}`.trim()}>
        {!isMobileLayout ? (
        <div
          data-tour="scouting-sections" className={`finder-sidebar-header scout-sidebar-hub ${setupHeaderCollapsed ? 'collapsed' : ''}`.trim()}
          aria-label="Scouting session controls"
        >
          {!isMobileLayout ? (
            <div className="scout-sidebar-overview">
              <div className="scout-sidebar-overview-copy">
                <span className="scout-sidebar-overview-kicker">Scouting workspace</span>
                <strong>{activeSectionTitle}</strong>
                <p>{activeSectionSummary}</p>
              </div>
              <div className="scout-sidebar-overview-actions">
                <span className={`scout-sidebar-overview-state ${saveReady ? 'ready' : 'pending'}`.trim()}>
                  {saveReady ? 'Ready to save' : 'Setup required'}
                </span>
                <button
                  type="button"
                  className="center-btn"
                  onClick={() => {
                    focusSidebarSection('data');
                    void saveScoutingEntry();
                  }}
                  disabled={!saveReady || savingEntry}
                >
                  {savingEntry ? 'Saving…' : <><SaveIcon className="icon-inline" /> Save Entry</>}
                </button>
              </div>
            </div>
          ) : null}
          {floatingTimerPosition ? null : miniTimer}

          <button
            type="button"
            className={`scout-sidebar-collapse-btn ${scoutingSidebarSideCollapsed ? 'icon-only' : ''}`.trim()}
            onClick={() => {
              if (setupHeaderCollapsed) {
                setSetupHeaderManuallyCollapsed(false);
                return;
              }
              setSetupHeaderManuallyCollapsed(true);
            }}
            aria-expanded={!setupHeaderCollapsed}
            aria-label={setupHeaderCollapsed ? 'Expand scouting controls' : 'Collapse scouting controls'}
          >
            {setupHeaderCollapsed ? <ChevronDownIcon className="icon-inline" /> : <ChevronUpIcon className="icon-inline" />}
            {/* Names its region, like the three shell toggles. On the 52px rail
                there is no room, and the section icons underneath say what the
                rail is — the same reason the collapsed nav shows icons rather
                than eight identical dashes. */}
            {!scoutingSidebarSideCollapsed ? <span>Controls</span> : null}
          </button>

          <SegmentedTabs
            variant="board"
            className={`scout-sidebar-nav ${
              scoutingSidebarSideCollapsed
                ? 'rail'
                : setupHeaderCollapsed
                  ? 'collapsed'
                  : ''
            }`.trim()}
            itemClassName="scout-sidebar-nav-pill"
            ariaLabel="Scouting sidebar section"
            value={sidebarSection}
            onChange={focusSidebarSection}
            items={[
              { value: 'setup', label: 'Robot', icon: <SettingsIcon className="icon-inline" />, panelId: 'scouting-sidebar-setup' },
              { value: 'room', label: 'Room', icon: <UsersIcon className="icon-inline" />, panelId: 'scouting-sidebar-room' },
              { value: 'data', label: 'Saved', icon: <SaveIcon className="icon-inline" />, panelId: 'scouting-sidebar-data' },
            ]}
          />
        </div>

        ) : null}

        <div className={`finder-sidebar-sections ${scoutingSidebarSideCollapsed ? 'collapsed' : ''}`.trim()}>
        {showSetupSidebarSection ? (
        <div
          id="scouting-sidebar-setup"
          ref={setupSectionRef}
          className={`scout-sidebar-section ${sidebarSection === 'setup' ? 'active' : ''}`.trim()}
          onFocusCapture={() => setSidebarSection('setup')}
        >
          {!isMobileLayout ? (
            <div className="scout-sidebar-section-head">
              <span className="scout-sidebar-section-label">Robot</span>
              <span className="scout-sidebar-section-note">{setupSectionSummary}</span>
            </div>
          ) : null}
        {isMobileLayout && mobileFinderOpen && sidebarSection === 'setup' ? phoneRoomStatus : null}
        {isMobileLayout && nextPhoneAssignment ? (
          <SurfaceCard title="Your next assignment" mobileCollapsible={false}>
            <p className={styles.assignmentIdentity}>
              <strong>{nextPhoneAssignment.match_label} · Team {nextPhoneAssignment.team_number}</strong>
              <span>{nextPhoneAssignment.alliance === 'red' ? 'Red' : 'Blue'} {nextPhoneStation?.replace(/^[rb]/i, '')}</span>
            </p>
            <button type="button" className={`center-btn ${styles.assignmentStart}`} onClick={() => openPhoneRobot(nextPhoneAssignment.match_key, nextPhoneAssignment.team_key)}>Start</button>
            <button type="button" className={`center-btn ghost ${styles.assignmentStart}`} onClick={() => setChooseAnotherRobot(true)}>Choose another robot</button>
          </SurfaceCard>
        ) : null}
        {isMobileLayout && !workspace && (setupNameRequested || !hasScoutProfile) ? (
          <SurfaceCard title="Scout name" mobileCollapsible={false}>
            {/* The card title is the label; a second "Scout name" right under it read as a stutter. */}
            <input id="setup-scout-name" aria-label="Scout name" className="center-input" value={scoutProfile} onChange={(event) => setScoutProfile(normalizeScoutProfile(event.target.value))} placeholder="Your name" />
          </SurfaceCard>
        ) : null}
        {!isMobileLayout || !nextPhoneAssignment || chooseAnotherRobot ? (
        <SurfaceCard title={isMobileLayout ? "Robot" : "Scouting Mode"} subtitle={isMobileLayout ? undefined : "Tap-first scouting with direct number entry."} collapsible={!isMobileLayout}>
          {!isMobileLayout ? (
          <SegmentedTabs
            className={styles.modeTabs}
            ariaLabel="Scouting mode"
            value={scoutingMode}
            onChange={setScoutingMode}
            items={[
              // The difference between the two used to be explained in a
              // sentence sitting between them: "Rapid Tap resets inputs after
              // each save; Match Scout keeps values." A control that needs a
              // paragraph to distinguish it from its neighbour should say it
              // itself, so the behaviour is the tooltip on each option.
              {
                value: 'match',
                label: 'Match Scout',
                icon: <ClipboardCheckIcon className="icon-inline" />,
                title: 'Keeps your values after saving',
              },
              {
                value: 'rapid',
                label: 'Rapid Tap',
                icon: <ZapIcon className="icon-inline" />,
                title: 'Clears the form after each save',
              },
            ]}
          />

          ) : null}

          {autoDraftAvailable ? (
            <>
          <SegmentedTabs
            ariaLabel="Entry capture mode"
            value={entryCaptureMode}
            onChange={setEntryCaptureMode}
            items={[
              { value: 'manual', label: 'Manual', icon: <PenIcon className="icon-inline" /> },
              { value: 'auto', label: 'Auto Draft', icon: <RobotIcon className="icon-inline" />, disabled: !selectedEventKey || !selectedMatchKey || !selectedTeamKey },
            ]}
          />
          {!isMobileLayout ? (
            <p className="center-callout muted">
              Auto Draft prefills supported objective fields with evidence, then saves the reviewed result like any other entry.
            </p>
          ) : null}
            </>
          ) : null}

          <label className="center-label" htmlFor="scout-event-select">
            Event
          </label>
          <EventPicker
            value={selectedEventKey}
            inputId="scout-event-select"
            onSelect={(key) => {
              const next = normalizeEventKeyInput(key);
              if (!confirmDraftScopeChange(next !== selectedEventKey)) return false;
              setEventInput(next);
              setSelectedEventKey(next);
              setEventFetchCtr((c) => c + 1);
            }}
            inputValue={eventInput}
            onInputChange={(v) => setEventInput(normalizeEventKeyInput(v))}
            onSubmit={() => {
              const next = normalizeEventKeyInput(eventInput);
              if (!confirmDraftScopeChange(next !== selectedEventKey)) return;
              setSelectedEventKey(next);
              setEventFetchCtr((c) => c + 1);
            }}
            placeholder={'Search events — try "houston district" or "2026txhou"'}
          />

          <MatchSelect
            id="scout-match-select"
            matches={scheduleRows}
            value={selectedMatchKey}
            loading={loadingSchedule}
            emptyText={errorText ? 'Schedule unreachable' : 'No schedule yet'}
            onChange={(next) => {
              const key = next.trim().toLowerCase();
              if (confirmDraftScopeChange(key !== selectedMatchKey)) setSelectedMatchKey(key);
            }}
          />
          {isMobileLayout ? (
            <div className="scout-match-quick-actions">
              <button
                type="button"
                className="scout-match-quick-btn"
                onClick={jumpToNextMatchTarget}
                disabled={!nextMatchTarget}
                title={nextMatchTarget ? `Next match: ${nextMatchTarget.match_display}` : 'No upcoming match'}
                aria-label="Jump to next match"
              >
                <ClockIcon size={16} /> Next match
              </button>
            </div>
          ) : (
            <div className="center-actions-row compact">
              <button
                type="button"
                className="center-btn ghost"
                onClick={jumpToNextMatchTarget}
                disabled={!nextMatchTarget}
                title={nextMatchTarget ? `Jump to ${nextMatchTarget.match_display}` : 'No upcoming match available'}
              >
                <ClockIcon className="icon-inline" /> Next Match
              </button>
              <button
                type="button"
                className="center-btn ghost"
                onClick={jumpToNextTeamTarget}
                disabled={!nextTeamTarget?.team_key}
                title={nextTeamTarget ? `Jump to ${scoutingTeamLabel(nextTeamTarget.team_key)}` : 'No next team available'}
              >
                <UsersIcon className="icon-inline" /> Next Team
              </button>
              <button
                type="button"
                className={`center-btn ghost ${mobileCompactMode ? 'active' : ''}`.trim()}
                onClick={() => setMobileCompactMode((current) => !current)}
              >
                {mobileCompactMode ? 'Dense Layout' : 'Relaxed Layout'}
              </button>
            </div>
          )}

          {!isMobileLayout && myTeamKey ? (
            <div className="scout-opponent-section">
              <div className="scout-opponent-head">
                <strong>Upcoming Opponents for {scoutingTeamLabel(myTeamKey)}</strong>
                <small>
                  {upcomingOpponentOptions.length > 0
                    ? `${upcomingOpponentOptions.length} opponent${upcomingOpponentOptions.length !== 1 ? 's' : ''} from upcoming matches`
                    : 'No schedule loaded yet — opponents will appear when the schedule drops.'}
                </small>
              </div>
              {upcomingOpponentOptions.length > 0 ? (
                <div className="scout-opponent-grid">
                  {upcomingOpponentOptions.slice(0, 18).map((opponent) => (
                    <button
                      key={`scout-upcoming-opponent-${opponent.team_key}-${opponent.next_match_key}`}
                      type="button"
                      className={`scout-opponent-chip ${opponent.status}`.trim()}
                      onClick={() => {
                        setSelectedMatchKey(opponent.next_match_key);
                        setSelectedTeamKey(opponent.team_key);
                        setStatusText(`Loaded ${scoutingTeamLabel(opponent.team_key)} from ${opponent.next_match_display}.`);
                      }}
                    >
                      <strong>{scoutingTeamLabel(opponent.team_key)}</strong>
                      <small>{opponent.next_match_display}</small>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          <label className="center-label">Team</label>
          <div className="scout-team-grid">
            {teamOptions.map((team) => (
              <button
                key={`scout-team-${team.team_key}-${team.station || 'station'}`}
                type="button"
                className={`scout-team-chip ${selectedTeamKey === team.team_key ? 'active' : ''} ${team.alliance}`.trim()}
                onClick={() => {
                  if (isMobileLayout) openPhoneRobot(selectedMatchKey, team.team_key);
                  else setSelectedTeamKey(team.team_key);
                }}
              >
                <strong>{scoutingTeamLabel(team.team_key)}</strong>
                <small>{team.alliance === 'red' ? 'Red' : 'Blue'} {team.station?.replace(/^[rb]/i, '')}</small>
              </button>
            ))}
            {teamOptions.length === 0 ? <p className="center-callout muted">Select a match to pick a robot.</p> : null}
          </div>

          {!isMobileLayout ? (
            <>
              <div className="center-status-row compact scout-status-row">
                <span className="center-chip">{selectedEventKey ? eventDisplayName(selectedEventKey) : 'No event'}</span>
                <span className="center-chip">{selectedMatch?.display_name || 'No match'}</span>
                <span className="center-chip">{selectedTeamKey ? scoutingTeamLabel(selectedTeamKey) : 'No team'}</span>
                {myTeamKey ? <span className="center-chip">My Team: {scoutingTeamLabel(myTeamKey)}</span> : null}
              </div>

              <p className="center-callout muted">
                {loadingSuggested
                  ? 'Loading events…'
                  : scheduleName
                    ? `Schedule: ${scheduleName}.`
                    : 'No schedule loaded.'}
              </p>

              <p className="center-callout muted">
                {loadingEventIntel
                  ? 'Loading API baseline…'
                  : eventIntelError
                    ? `API baseline unavailable: ${eventIntelError}`
                    : `API baseline: ${Object.keys(eventApiBaselineByTeam).length} team${Object.keys(eventApiBaselineByTeam).length === 1 ? '' : 's'}`}
              </p>

              <div className="center-actions-row">
                {selectedEventKey ? (
                  <Link className="center-btn ghost" to={`/events?event=${selectedEventKey}`}>
                    <CalendarIcon className="icon-inline" /> This event
                  </Link>
                ) : null}
                {selectedMatch?.match_key ? (
                  <Link
                    className="center-btn ghost"
                    to={`/match-center?event=${selectedEventKey}&match=${selectedMatch.match_key.toLowerCase()}`}
                  >
                    <ScoreboardIcon className="icon-inline" /> Match Center
                  </Link>
                ) : null}
              </div>
            </>
          ) : null}
        </SurfaceCard>
        ) : null}
        </div>
        ) : null}

        {showRoomSidebarSection ? (
        <div
          id="scouting-sidebar-room"
          ref={roomSectionRef}
          className={`scout-sidebar-section ${sidebarSection === 'room' ? 'active' : ''}`.trim()}
          onFocusCapture={() => { if (!isMobileLayout) setSidebarSection('room'); }}
        >
          <div className="scout-sidebar-section-head">
            <span className="scout-sidebar-section-label">Room</span>
            <span className="scout-sidebar-section-note">{roomSectionSummary}</span>
          </div>
        {isMobileLayout ? (
          <details className={styles.otherRooms}>
            <summary>Room tools ▸</summary>
            {roomToolsContent}
          </details>
        ) : roomToolsContent}
        </div>
        ) : null}

        {showDataSidebarSection ? (
        <div
          id="scouting-sidebar-data"
          ref={dataSectionRef}
          className={`scout-sidebar-section ${sidebarSection === 'data' ? 'active' : ''}`.trim()}
          onFocusCapture={() => setSidebarSection('data')}
        >
          <div className="scout-sidebar-section-head">
            <span className="scout-sidebar-section-label">Data</span>
            <span className="scout-sidebar-section-note">{dataSectionSummary}</span>
          </div>
        {autoDraftAvailable ? (
        <SurfaceCard title="Auto Draft">
          <AutoScoutReviewPanel
            enabled={autoScoutEnabled}
            canGenerate={Boolean(selectedEventKey && selectedMatchKey && selectedTeamKey)}
            loading={autoScout.loading}
            approving={autoScout.approving}
            error={autoScout.error}
            draft={autoScout.draft}
            onEnableAuto={() => setEntryCaptureMode('auto')}
            onDisableAuto={() => setEntryCaptureMode('manual')}
            onGenerate={() => { void autoScout.generateDraft(false); }}
            onRegenerate={() => { void autoScout.generateDraft(true); }}
            onReject={() => { void autoScout.rejectDraft('Scout rejected this draft during review.'); }}
            onSave={() => { void saveScoutingEntry(); }}
          />
        </SurfaceCard>
        ) : null}

        {autoScoutEnabled && autoScoutInsightRows.length > 0 ? (
        <SurfaceCard title="Auto Insights" subtitle="Machine-derived signals kept outside the scouting form.">
          <div className="scout-profile-grid">
            {autoScoutInsightRows.map(([insightKey, insightValue]) => (
              <button
                key={`auto-insight-${insightKey}`}
                type="button"
                className="center-btn ghost"
                onClick={() => { void autoScout.openEvidence(insightKey); }}
              >
                <span>{titleizeKey(insightKey)}</span>
                <strong>
                  {typeof insightValue === 'object' ? JSON.stringify(insightValue) : String(insightValue)}
                </strong>
              </button>
            ))}
          </div>
        </SurfaceCard>
        ) : null}

        {!isMobileLayout ? matchTimerCard : null}

        {isMobileLayout ? <>
          <FieldCheckbox label="My reports only" checked={historyMineOnly} onChange={(event) => setHistoryMineOnly(event.target.checked)} />
          <FieldCheckbox label="Current event only" checked={historyOnlyCurrentEvent} onChange={(event) => setHistoryOnlyCurrentEvent(event.target.checked)} />
          {savedMatchesCard}
        </> : null}
        <SurfaceCard title={isMobileLayout ? "Backup & sharing" : "Save + Data"} subtitle={isMobileLayout ? undefined : "Ratings generated on save."}>
          {!isMobileLayout ? (
          <div className="center-actions-row">
            <button
              type="button"
              className="center-btn"
              onClick={() => {
                void saveScoutingEntry();
              }}
              disabled={Boolean(saveBlockedReason) || savingEntry}
            >
              {savingEntry ? 'Saving…' : <><SaveIcon className="icon-inline" /> Save Scouting Entry</>}
            </button>
            {saveBlockedReason ? <span className={styles.saveHint}>{saveBlockedReason}</span> : null}
          </div>
          ) : null}
          <div className="center-actions-row compact">
            <button type="button" className="center-btn ghost" onClick={clearAllEntries} disabled={entries.length === 0}>
              <TrashIcon className="icon-inline" /> Clear All
            </button>
            <button type="button" className="center-btn ghost" onClick={exportEntriesCsv} disabled={entries.length === 0}>
              <DownloadIcon className="icon-inline" /> Export CSV
            </button>
            {!isMobileLayout ? <button type="button" className="center-btn ghost" onClick={exportEntriesHtml} disabled={entries.length === 0}>
              <DownloadIcon className="icon-inline" /> Export HTML
            </button> : null}

            <button type="button" className="center-btn ghost" onClick={() => setQrImportOpen(true)}>
              <QrCodeIcon className="icon-inline" /> Import QR
            </button>
          </div>
          {!isMobileLayout ? <div className="center-status-row compact scout-status-row">
            <span className="center-chip">Saved entries: {entries.length}</span>
            <span className="center-chip">Last save: {relativeFromTimestamp(lastSavedAt)}</span>
            <span className="center-chip">Scout: {scoutProfile || 'Not set'}</span>
          </div> : null}
          {errorText ? <p className="center-callout danger">{errorText}</p> : null}
          <p className="center-callout muted">{statusText}</p>
        </SurfaceCard>
        </div>
        ) : null}
        </div>
      </aside>

      <section data-tour="scouting-board" className="center-main">
        {workspace && selectedEventKey && (teamRoom.schedule === null || teamRoom.scheduleError) ? <ScheduleStatus error={teamRoom.scheduleError} loading={teamRoom.scheduleLoading} retry={teamRoom.retry} /> : null}
        {sharingNotice?.workspaceId === workspaceId && sharingNotice?.eventKey === selectedEventKey ? <p className="center-callout muted" role="status">{sharingNotice.text}</p> : null}
        {!isMobileLayout && workspace && selectedEventKey && teamRoom.snapshot && teamRoom.schedule !== null && !teamRoom.scheduleError && (!teamRoom.isLeader || myTeamAssignments.length > 0) ? (
          <SurfaceCard title="Your assignments">
            <NextAssignment
              eventKey={selectedEventKey}
              list={myTeamAssignments}
              current={selectedMatchKey && selectedTeamKey ? { match_key: selectedMatchKey, team_key: selectedTeamKey } : null}
              onScout={(item) => {
                setSelectedMatchKey(item.match_key);
                setSelectedTeamKey(item.team_key);
                setStatusText(`Loaded ${item.match_label}, team ${item.team_number}.`);
                if (isMobileLayout) setMobileFinderOpen(false);
              }}
            />
          </SurfaceCard>
        ) : null}
        {isMobileLayout ? (
          <>
            <div className={`fm-scout-hero ${styles.compactHero}`} role="region" aria-label="Mobile scouting quick context">
              <div className="fm-scout-hero-actions">
                <button
                  type="button"
                  className={`center-btn ${styles.heroSave}`}
                  onClick={() => {
                    void saveScoutingEntry();
                  }}
                  disabled={Boolean(saveBlockedReason) || savingEntry}
                >
                  {savingEntry ? 'Saving…' : <><SaveIcon className="icon-inline" /> Save</>}
                </button>
              </div>
              <div className="fm-scout-hero-context" role="list" aria-label="Core scouting context">
                <span className="fm-scout-hero-chip match" role="listitem">{/* A lone "—" first in the bar read as a stray minus. */}{selectedMatch?.display_name ? <strong>{selectedMatch.display_name}</strong> : 'No match'}</span>
                <span className="fm-scout-hero-chip team" role="listitem"><strong>{selectedTeamKey ? scoutingTeamLabel(selectedTeamKey) : MISSING}</strong></span>
                {autoScoutEnabled ? <span className="fm-scout-hero-chip mode" role="listitem">Auto Draft</span> : null}
                <span className="fm-scout-hero-chip points" role="listitem">Pts <strong>{pointsSummary.total}</strong></span>
                {/* The match clock: tap to start or pause. It replaced a Match Timer card
                    (Start, Reset, Sync) at the bottom of the board. */}
                <span className={styles.clockItem} role="listitem">
                  <button
                    type="button"
                    className={`fm-scout-hero-chip timer ${timerPhaseState} ${styles.clockChip}`.trim()}
                    onClick={startOrPauseClock}
                    aria-label={timerRunning
                      ? `Pause match clock, ${timerClockLabel} left`
                      : timerSec <= 0 ? 'Restart match clock' : `Start match clock, ${timerClockLabel} left`}
                  >
                    {timerRunning ? <PauseIcon size={12} /> : timerSec <= 0 ? <ResetIcon size={12} /> : <PlayIcon size={12} />}
                    {timerClockLabel} · {timerRunning || timerSec <= 0 || timerSec === MATCH_DURATION_SEC ? timerPhase : 'Paused'}
                  </button>
                  {!timerRunning && timerSec > 0 && timerSec < MATCH_DURATION_SEC ? (
                    <button type="button" className={styles.clockReset} onClick={() => setCountdown(MATCH_DURATION_SEC)} aria-label="Reset match clock">
                      <ResetIcon size={12} />
                    </button>
                  ) : null}
                </span>
              </div>
              {/* The save result, here and not only on the Data tab: scouts on the Board
                  had no sign their report was kept and saved it again. It sits under the
                  chips, clamped, so it can never push them out of the header. */}
              {/* One message slot. Why Save is disabled used to sit beside the button and
                  wrap into a 100px column on small phones, pushing the chips out. */}
              {errorText ? <p className={`center-callout danger ${styles.heroError}`} role="alert">{errorText}</p> : null}
              {!errorText && saveBlockedReason ? <p className={styles.heroStatus}>{saveBlockedReason}</p> : null}
              {!errorText && !saveBlockedReason && statusText ? <p className={styles.heroStatus} role="status" title={statusText}>{statusText}</p> : null}
            </div>
            {!mobileFinderOpen ? (
              <div className={styles.phoneCaptureNav}>
                <SegmentedTabs
                  variant="board"
                  className={styles.phaseTabs}
                  ariaLabel="Capture phases"
                  value={mobileScoutSection === 'capture' ? mobileCapturePanel : ''}
                  onChange={(panel) => {
                    setMobileScoutSection('capture');
                    if (panel) setMobileCapturePanel(panel);
                  }}
                  items={[
                    { value: 'auto', label: 'Auto' },
                    { value: 'teleop', label: 'Teleop' },
                    { value: 'endgame', label: <><span className={styles.endFull}>Endgame</span><span className={styles.endShort}>End</span></>, ariaLabel: 'Endgame' },
                    { value: 'review', label: 'Review' },
                  ]}
                />
                {/* Where the match is (REBUILT's shifts say whose hub is active), once the clock
                    has started. */}
                {timerRunning || (timerSec > 0 && timerSec < MATCH_DURATION_SEC) ? (
                  <MatchClock progress={((MATCH_DURATION_SEC - timerSec) / MATCH_DURATION_SEC) * 100} className={styles.boardClock} />
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}

        {!isMobileLayout && autoScout.evidenceField ? (
          <AutoScoutEvidencePanel
            open={Boolean(autoScout.evidenceField)}
            mobile={false}
            fieldName={autoScout.evidenceField}
            draft={autoScout.draft}
            heatmapData={autoScout.heatmapData}
            heatmapLoading={autoScout.heatmapLoading}
            heatmapError={autoScout.heatmapError}
            onClose={autoScout.closeEvidence}
          />
        ) : null}

        {isMobileLayout && !mobileFinderOpen && roomConnectionState !== 'connected' ? phoneRoomStatus : null}
        {isMobileLayout && !mobileFinderOpen && mobileCapturePanel === 'review' ? (
          <div className={`fm-scout-cards ${styles.phoneReview}`}>
            {pointSummaryCard}
            {liveRatingCard}
            {notesCard}
            {strategyCard}
            {mobilityCard}
          </div>
        ) : null}

        {showCaptureSection ? (
          <div className={`scout-main-grid scout-main-grid-extended ${!isMobileLayout ? 'scout-main-grid-capture-desktop' : ''} ${isMobileLayout ? 'fm-scout-cards' : ''}`.trim()}>
          {showDesktopStackedAutoEndgame ? (
            <div className="scout-capture-stack-col">
              {captureAutoCard}
              <div className="scout-capture-stack-divider" aria-hidden="true" />
              {captureEndgameCard}
            </div>
          ) : (
            <>
              {captureAutoCard}
              {captureEndgameCard}
            </>
          )}

          {showCaptureTeleopCard ? (
          <SurfaceCard title="Teleop" hideTitleOnPhone className={phaseEmphasis('Teleop')}>
            <div className="scout-control-card">
              {[...countersFor('teleop'), ...(isMobileLayout ? countersFor('mobility') : [])].map((field) => (
                <CounterInput
                  key={field.key}
                  label={field.label}
                  value={form[field.key]}
                  onChange={(next) => updateCounter(field.key, next)}
                  step={field.step}
                  badge={renderAutoScoutBadge(field.key)}
                />
              ))}
            </div>
          </SurfaceCard>
          ) : null}

          {showCaptureMobilityCard ? mobilityCard : null}
          {isMobileLayout && (showCaptureAutoCard || showCaptureTeleopCard || showCaptureEndgameCard) ? (
            <NoteTagPicker value={scoutTags} onChange={changeScoutTags} only={LIVE_FLAG_TAGS} label="Flag this robot" showLabel />
          ) : null}
          </div>
        ) : null}

        {showCaptureSection && showCaptureStrategyCards ? strategyCard : null}

        {showScoreSection ? (
          <div className={`scout-main-grid scout-secondary-grid scout-tertiary-grid ${isMobileLayout ? 'fm-scout-cards' : ''}`.trim()}>
          {showScoreDriverCard ? (
          <SurfaceCard title="Driver Competency" subtitle="Teleop + endgame + offense/defense (auto excluded).">
            <div className="scout-driver-grid">
              <div className="scout-driver-score">
                <span>Driver score</span>
                <strong>{driverScore.score_0_100}</strong>
                <small>
                  Level {driverScore.level_1_5}/5 · {driverScore.tier}
                </small>
              </div>
              <div className="scout-driver-breakdown">
                <div>
                  <span>Teleop volume</span>
                  <strong>{Math.round(driverScore.breakdown.teleop_volume_0_1 * 100)}%</strong>
                </div>
                <div>
                  <span>Teleop accuracy</span>
                  <strong>{Math.round(driverScore.breakdown.teleop_accuracy_0_1 * 100)}%</strong>
                </div>
                <div>
                  <span>Offense signal</span>
                  <strong>{Math.round(driverScore.breakdown.offense_0_1 * 100)}%</strong>
                </div>
                <div>
                  <span>Defense signal</span>
                  <strong>{Math.round(driverScore.breakdown.defense_0_1 * 100)}%</strong>
                </div>
                <div>
                  <span>Endgame signal</span>
                  <strong>{Math.round(driverScore.breakdown.endgame_0_1 * 100)}%</strong>
                </div>
                <div>
                  <span>Discipline signal</span>
                  <strong>{Math.round(driverScore.breakdown.discipline_0_1 * 100)}%</strong>
                </div>
              </div>
            </div>
            <p className="center-callout muted">
              Auto excluded — reflects driver-controlled phases only.
            </p>
          </SurfaceCard>
          ) : null}

          {showScorePointsCard ? pointSummaryCard : null}

          {showScoreLiveCard ? liveRatingCard : null}

          {showScoreSavedCard ? (
          <SurfaceCard title="Saved Report Ratings" subtitle="Ratings appear after save.">
            {!latestSavedEntry ? (
              <p className="center-callout muted">Save a report to generate ratings.</p>
            ) : (
              <div className="scout-score-shell">
                <div className="scout-score-grid">
                  <div className="scout-score-card">
                    <span>Overall scout score</span>
                    <strong>{latestSavedEntry.overall_scout_rating.score_0_100.toFixed(1)}</strong>
                    <small>{latestSavedEntry.overall_scout_rating.tier}</small>
                  </div>
                  <div className="scout-score-card">
                    <span>Manual scouting score</span>
                    <strong>{latestSavedEntry.manual_rating.score_0_100.toFixed(1)}</strong>
                    <small>{latestSavedEntry.manual_rating.tier}</small>
                  </div>
                  <div className="scout-score-card">
                    <span>Scout+API score</span>
                    <strong>{latestSavedEntry.scouting_api_rating?.score_0_100.toFixed(1) || MISSING}</strong>
                    <small>
                      {latestSavedEntry.scouting_api_rating
                        ? `${latestSavedEntry.scouting_api_rating.tier} · conf ${(latestSavedEntry.scouting_api_rating.confidence_0_1 * 100).toFixed(0)}%`
                        : 'API context unavailable'}
                    </small>
                  </div>
                </div>
                <p className="center-callout muted">Head-up: {entryHeadUp(latestSavedEntry)}</p>
                <div className="scout-pros-cons-grid">
                  <article className="scout-list-block">
                    <h5>Pros</h5>
                    {latestSavedEntry.scouting_api_rating?.pros?.slice(0, 3).map((value, idx) => (
                      <p key={`saved-pro-${idx}`}>{value}</p>
                    ))}
                  </article>
                  <article className="scout-list-block">
                    <h5>Cons</h5>
                    {latestSavedEntry.scouting_api_rating?.cons?.slice(0, 3).map((value, idx) => (
                      <p key={`saved-con-${idx}`}>{value}</p>
                    ))}
                  </article>
                </div>
                {latestSavedEntry.notes ? <p className="center-callout muted">Notes: {latestSavedEntry.notes}</p> : null}
              </div>
            )}
          </SurfaceCard>
          ) : null}
          </div>
        ) : null}

        {showHistorySection ? (
          <SurfaceCard
            expandable
            title="Selected Team Match Performance"
          >
          {!selectedTeamKey ? (
            <EmptyState compact title="No team selected" description="Pick a team to load match rows." />
          ) : (
            <Table
              columns={[
                {
                  key: 'match_display',
                  label: 'Match',
                  render: (row) => (
                    <span className={styles.matchCell}>
                      <strong>{row.match_display}</strong>
                      <small>{fmtDateShort(matchStartTime(row))} · {row.comp_level}</small>
                    </span>
                  ),
                },
                {
                  key: 'status',
                  label: 'Status',
                  align: 'center',
                  render: (row) => (
                    <Chip
                      tone={
                        row.status === 'live' ? 'danger'
                          : row.status === 'upcoming' ? 'accent'
                            : row.status === 'completed' ? 'neutral'
                              : 'warn'
                      }
                      dot={row.status === 'live'}
                      size="sm"
                    >
                      {titleizeKey(row.status)}
                    </Chip>
                  ),
                },
                {
                  key: 'score',
                  label: 'Score',
                  numeric: true,
                  render: (row) =>
                    row.alliance_score !== null && row.opponent_score !== null
                      ? `${row.alliance_score} - ${row.opponent_score}`
                      : MISSING,
                },
                { key: 'scout_reports', label: 'Reports', numeric: true, sortable: true },
                {
                  key: 'overall_scout_avg_0_100',
                  label: 'Overall',
                  numeric: true,
                  sortable: true,
                  render: (row) => (row.overall_scout_avg_0_100 !== null ? row.overall_scout_avg_0_100.toFixed(1) : MISSING),
                },
                {
                  key: 'manual_avg_0_100',
                  label: 'Manual',
                  numeric: true,
                  render: (row) => (row.manual_avg_0_100 !== null ? row.manual_avg_0_100.toFixed(1) : MISSING),
                },
                {
                  key: 'scouting_api_avg_0_100',
                  label: 'Scout+API',
                  numeric: true,
                  render: (row) => (row.scouting_api_avg_0_100 !== null ? row.scouting_api_avg_0_100.toFixed(1) : MISSING),
                },
                {
                  key: 'avg_points_total',
                  label: 'Avg Pts',
                  numeric: true,
                  sortable: true,
                  render: (row) => (row.avg_points_total !== null ? row.avg_points_total.toFixed(1) : MISSING),
                },
                {
                  key: 'latest_note',
                  label: 'Latest Note',
                  render: (row) => (
                    <span className={styles.noteCell} title={row.latest_note || undefined}>
                      {row.latest_note || 'No notes yet'}
                    </span>
                  ),
                },
                {
                  key: 'actions',
                  label: 'Open',
                  align: 'right',
                  render: (row) => (
                    <span className={styles.rowActions}>
                      <Button
                        size="sm"
                        variant="quiet"
                        icon={<ClipboardIcon className="icon-inline" />}
                        onClick={() => {
                          setSelectedMatchKey(row.match_key);
                          setSelectedTeamKey(selectedTeamKey);
                          setStatusText(`Loaded ${row.match_display} for scouting.`);
                        }}
                      >
                        Scout Match
                      </Button>
                      <Button
                        as="a"
                        size="sm"
                        variant="quiet"
                        href={`#/match-center?event=${selectedEventKey}&match=${row.match_key}`}
                        icon={<ScoreboardIcon className="icon-inline" />}
                      >
                        Match Center
                      </Button>
                    </span>
                  ),
                },
              ]}
              rows={selectedTeamMatchPerformance}
              rowKey={(row) => row.match_key}
              stickyHeader
              empty={`No schedule rows for ${scoutingTeamLabel(selectedTeamKey)} in ${selectedEventKey ? eventDisplayName(selectedEventKey) : 'this event'}.`}
            />
          )}
          </SurfaceCard>
        ) : null}

        {showCaptureSection && showCaptureNotesCard ? notesCard : null}

        {showHistorySection ? (
          <SurfaceCard
            expandable
            title="Scouted Teams Quick Access"
            right={
              <Button
                size="sm"
                variant="quiet"
                pressed={showTeamSummaries}
                icon={<BarChartIcon className="icon-inline" />}
                onClick={() => setShowTeamSummaries((current) => !current)}
              >
                {showTeamSummaries ? 'Hide Summary' : 'Summary'}
              </Button>
            }
          >
            {/* The two filters used to be desktop-only, which left a scout on a
                phone — the device this page is actually used on — unable to
                narrow the list at all. */}
            <div className={styles.filterRow}>
              <FieldText
                label="Filter scouted teams"
                value={quickTeamQuery}
                onChange={(event) => setQuickTeamQuery(event.target.value)}
                placeholder="Team key or label"
              />
              <FieldCheckbox
                label={activeRoom?.room_key ? 'My reports only' : 'My reports'}
                checked={historyMineOnly}
                onChange={(event) => setHistoryMineOnly(event.target.checked)}
                disabled={!activeRoom?.room_key}
              />
              <FieldCheckbox
                label="Current event only"
                checked={historyOnlyCurrentEvent}
                onChange={(event) => setHistoryOnlyCurrentEvent(event.target.checked)}
              />
            </div>

            <Table
              columns={[
                {
                  key: 'team_key',
                  label: 'Team',
                  render: (row) => (
                    <span className={styles.matchCell}>
                      <strong>{scoutingTeamLabel(row.team_key)}</strong>
                      <small>{row.team_label}</small>
                    </span>
                  ),
                },
                { key: 'entries_count', label: 'Reports', numeric: true, sortable: true },
                { key: 'notes_count', label: 'Notes', numeric: true, sortable: true },
                {
                  key: 'avg_overall_scout_0_100',
                  label: 'Overall',
                  numeric: true,
                  sortable: true,
                  render: (row) => row.avg_overall_scout_0_100.toFixed(1),
                },
                {
                  key: 'avg_manual_0_100',
                  label: 'Manual',
                  numeric: true,
                  render: (row) => row.avg_manual_0_100.toFixed(1),
                },
                {
                  key: 'avg_scouting_api_0_100',
                  label: 'Scout+API',
                  numeric: true,
                  render: (row) => (row.avg_scouting_api_0_100 !== null ? row.avg_scouting_api_0_100.toFixed(1) : MISSING),
                },
                {
                  key: 'avg_points_total',
                  label: 'Avg Pts',
                  numeric: true,
                  sortable: true,
                  render: (row) => row.avg_points_total.toFixed(1),
                },
                {
                  key: 'avg_driver_0_100',
                  label: 'Driver',
                  numeric: true,
                  render: (row) => row.avg_driver_0_100.toFixed(1),
                },
                {
                  key: 'head_up',
                  label: 'Head-up',
                  render: (row) => (
                    <span className={styles.noteCell} title={row.head_up}>{row.head_up}</span>
                  ),
                },
                {
                  key: 'actions',
                  label: 'Quick Actions',
                  align: 'right',
                  render: (row) => (
                    <span className={styles.rowActions}>
                      <Button
                        as="a"
                        size="sm"
                        variant="quiet"
                        href={`#/team-center?event=${row.latest_event_key}&team=${row.team_key}`}
                      >
                        Team
                      </Button>
                      <Button
                        as="a"
                        size="sm"
                        variant="quiet"
                        href={`#/match-center?event=${row.latest_event_key}&match=${row.latest_match_key}`}
                      >
                        Match
                      </Button>
                      <Button
                        size="sm"
                        variant="quiet"
                        icon={<SearchIcon className="icon-inline" />}
                        onClick={() => {
                          setSelectedTeamKey(row.team_key);
                          setSelectedEventKey(row.latest_event_key);
                          setEventInput(row.latest_event_key);
                          setStatusText(`Focused on ${scoutingTeamLabel(row.team_key)}.`);
                        }}
                      >
                        Focus
                      </Button>
                    </span>
                  ),
                },
              ]}
              rows={teamRollups.slice(0, 60)}
              rowKey={(row) => row.team_key}
              stickyHeader
              empty="No scouted teams in this scope."
            />
          </SurfaceCard>
        ) : null}

        {showHistorySection && showHistorySummariesCard ? (
          <SurfaceCard
            title="Scouting Team Summaries"
          >
            {teamSummaries.length === 0 ? (
              <p className="center-callout muted">No summaries yet. Save reports first.</p>
            ) : (
              <div className="scout-team-summary-grid">
                {teamSummaries.map((row) => (
                  <article key={`team-summary-${row.team_key}`} className="scout-team-summary-card">
                    <header>
                      <h4>{scoutingTeamLabel(row.team_key)}</h4>
                      <small>{row.team_label}</small>
                    </header>
                    <p>{row.summary}</p>
                    <div className="center-status-row compact">
                      <span className="center-chip">Reports: {row.reports}</span>
                      <span className="center-chip">Overall: {row.avg_overall_scout_0_100.toFixed(1)}</span>
                      <span className="center-chip">Manual: {row.avg_manual_0_100.toFixed(1)}</span>
                      <span className="center-chip">
                        Scout+API: {row.avg_scouting_api_0_100 !== null ? row.avg_scouting_api_0_100.toFixed(1) : MISSING}
                      </span>
                      <span className="center-chip">Driver: {row.avg_driver_0_100.toFixed(1)}</span>
                    </div>
                    <div className="scout-team-summary-notes">
                      <strong>Scout Notes</strong>
                      {row.notes.length === 0 ? (
                        <p>No notes added yet for this team.</p>
                      ) : (
                        row.notes.map((note, idx) => <p key={`summary-note-${row.team_key}-${idx}`}>{note}</p>)
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </SurfaceCard>
        ) : null}

        {showHistorySection ? savedMatchesCard : null}
      </section>
    </div>
    <AutoScoutEvidencePanel
      open={isMobileLayout && Boolean(autoScout.evidenceField)}
      mobile={isMobileLayout}
      fieldName={autoScout.evidenceField}
      draft={autoScout.draft}
      heatmapData={autoScout.heatmapData}
      heatmapLoading={autoScout.heatmapLoading}
      heatmapError={autoScout.heatmapError}
      onClose={autoScout.closeEvidence}
    />
    {qrShareEntry ? (
      <QrShareModal entry={qrShareEntry} onClose={() => setQrShareEntry(null)} />
    ) : null}
    {roomQrOpen && activeRoom?.room_key ? (
      <RoomQrModal roomKey={activeRoom.room_key} onClose={() => setRoomQrOpen(false)} />
    ) : null}
    {qrImportOpen ? (
      <QrImportModal
        onImport={(imported) => {
          setEntries((current) => mergeEntry(current, imported));
          setStatusText(`Imported entry: ${imported.team_label} · ${imported.match_display}`);
        }}
        onRoomJoin={async (roomKey) => {
          setRoomKeyInput(roomKey);
          suspendTeamAutoJoin();
          const joined = await createOrJoinRoom({ overrideRoomKey: roomKey });
          if (!joined.ok) {
            throw new Error(joined.error || `Unable to join room ${roomKey}.`);
          }
          setQrImportOpen(false);
        }}
        onClose={() => setQrImportOpen(false)}
        existingIds={new Set(entries.map((e) => `${e.match_key}__${e.team_key}__${e.scout_profile}`))}
      />
    ) : null}
    </>
  );
}
