/**
 * Constants and helper functions for the ScoutingPage component.
 * Pure logic - no React dependency.
 */

import { normalizeNoteTags } from '../features/scoutNotes/noteTags';
import { persistRecoverableScoutDraft, readRecoverableScoutDraft } from '../features/offline/scoutRecovery';
import type {
  AutoScoutDraftPayload,
  AutoScoutFieldOverride,
  AutoScoutMeta,
  MatchTeamOption,
  SavedScoutingEntry,
  ScoutFormState,
} from './scoutingPage.types';

import type {
  EventScheduleItem,
  EventScheduleTeam,
  ScoutingRoomEntryRecord,
} from '../api';

import {
  asRecord,
  parseNumber,
  liveTimerLabel, matchStartTime,
  teamNumberFromTeamKey,
  titleizeKey,
} from './centerUtils';
import { SEASON } from '../config/season';
import { MATCH_FIELDS, blankAnswer, type EndgameMode, type MatchField } from '../config/gameFields';
import { pointsFromForm } from './scoutRecorded';
import { inferMatchCompleted } from './matchStatus';
import { storageGet } from '../platform/safeStorage';

export { inferMatchCompleted, pointsFromForm };

const SCOUTING_ENTRIES_STORAGE = 'scouting_manual_entries_v2';
const SCOUTING_ENTRIES_STORAGE_LEGACY = 'scouting_manual_entries_v1';
const MATCH_DURATION_SEC = SEASON.matchSec;
const AUTO_PHASE_SEC = SEASON.autoSec;
const ENDGAME_SEC = SEASON.endgameSec;

const FIELDS: readonly MatchField[] = MATCH_FIELDS;

export const EMPTY_FORM = Object.fromEntries(FIELDS.map((field) => [field.key, blankAnswer(field)])) as ScoutFormState;

export const ENDGAME_LABELS = Object.fromEntries(
  FIELDS.flatMap((field) => (field.kind === 'choice' && field.key === 'endgame_mode' ? field.options : []))
    .map((option) => [option.value, option.label]),
) as Record<EndgameMode, string>;

export function normalizeEventKeyInput(raw: string): string {
  return raw.trim().toLowerCase();
}

export function normalizeScoutProfile(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  return cleaned.slice(0, 40);
}

export function normalizeScoutingNotes(raw: string): string {
  return raw.replace(/\r\n/g, '\n').slice(0, 600);
}

function toLevel(value: unknown): number | null {
  const parsed = parseNumber(value);
  return parsed === null ? null : Math.min(5, Math.max(1, Math.round(parsed)));
}

function toInt(value: unknown, fallback = 0): number {
  const parsed = parseNumber(value);
  if (parsed === null) return fallback;
  return Math.max(0, Math.floor(parsed));
}

function toBool(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value > 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
    if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  }
  return fallback;
}

function normalizeAnswer(field: MatchField, value: unknown): unknown {
  if (field.kind === 'counter') return toInt(value);
  if (field.kind === 'toggle') return toBool(value);
  if (field.kind === 'scale') return toLevel(value);
  return field.options.some((option) => option.value === value) ? value : blankAnswer(field);
}

// Answers to questions this season doesn't ask stay as they came: a report from an earlier
// game keeps everything its scout recorded.
function normalizeForm(raw: Record<string, unknown> | null): ScoutFormState {
  const row = raw ?? {};
  return {
    ...Object.fromEntries(Object.entries(row).filter(([, value]) => value === null || ['string', 'number', 'boolean'].includes(typeof value))),
    ...Object.fromEntries(FIELDS.map((field) => [field.key, normalizeAnswer(field, row[field.key])])),
  } as ScoutFormState;
}

function normalizeAutoScoutMeta(raw: Record<string, unknown> | null): AutoScoutMeta | null {
  if (!raw) return null;
  const draftId = toInt(raw.draft_id, 0);
  const mapperVersion = typeof raw.mapper_version === 'string' ? raw.mapper_version.trim() : '';
  const analysisVersion = typeof raw.analysis_version === 'string' ? raw.analysis_version.trim() : '';
  if (!draftId || !mapperVersion || !analysisVersion) return null;
  const approvedAtValue = parseNumber(raw.approved_at_ms);
  return {
    draft_id: draftId,
    mapper_version: mapperVersion,
    analysis_version: analysisVersion,
    approved_at_ms: approvedAtValue === null ? null : Math.floor(approvedAtValue),
  };
}

function normalizeFieldOverrides(raw: unknown): Record<string, AutoScoutFieldOverride> | null {
  const row = asRecord(raw);
  if (!row) return null;
  const entries = Object.entries(row)
    .map(([fieldName, value]) => {
      const parsed = asRecord(value);
      if (!parsed || !Object.prototype.hasOwnProperty.call(parsed, 'from') || !Object.prototype.hasOwnProperty.call(parsed, 'to')) {
        return null;
      }
      return [fieldName, { from: parsed.from, to: parsed.to } satisfies AutoScoutFieldOverride] as const;
    })
    .filter((entry): entry is readonly [string, AutoScoutFieldOverride] => Boolean(entry));
  return entries.length > 0 ? Object.fromEntries(entries) : null;
}

export function applyAutoScoutDraftPayload(
  baseForm: ScoutFormState,
  payload: AutoScoutDraftPayload | null | undefined,
): ScoutFormState {
  if (!payload || !payload.form_patch) return baseForm;
  const next = { ...baseForm };
  const patch = payload.form_patch;
  for (const key of Object.keys(patch) as Array<keyof ScoutFormState>) {
    if (!Object.prototype.hasOwnProperty.call(next, key)) continue;
    const value = patch[key];
    if (value == null) continue;
    (next as Record<string, unknown>)[key] = value;
  }
  return normalizeForm(next);
}

export function buildSavedScoutingEntry(payload: {
  id?: string;
  saved_at_ms: number;
  scout_profile: string;
  room_key: string | null;
  mode: SavedScoutingEntry['mode'];
  event_key: string;
  match_key: string;
  match_display: string;
  team_key: string;
  team_label: string;
  alliance: SavedScoutingEntry['alliance'];
  station: string | null;
  points: SavedScoutingEntry['points'];
  form: ScoutFormState;
  notes: string;
  tags?: readonly string[];
  entry_source?: SavedScoutingEntry['entry_source'];
  auto_scout_meta?: AutoScoutMeta | null;
  field_overrides?: Record<string, AutoScoutFieldOverride> | null;
}): SavedScoutingEntry {
  const savedAt = Math.max(0, Math.floor(payload.saved_at_ms));
  return {
    id: payload.id || `${savedAt}-${Math.random().toString(36).slice(2, 8)}`,
    saved_at_ms: savedAt,
    scout_profile: normalizeScoutProfile(payload.scout_profile),
    room_key: payload.room_key ? normalizeRoomKey(payload.room_key) || null : null,
    mode: payload.mode === 'rapid' ? 'rapid' : 'match',
    event_key: normalizeEventKeyInput(payload.event_key),
    match_key: normalizeEventKeyInput(payload.match_key),
    match_display: String(payload.match_display || payload.match_key || 'Match'),
    team_key: String(payload.team_key || '').trim().toLowerCase(),
    team_label: String(payload.team_label || payload.team_key || 'Team'),
    alliance: payload.alliance === 'blue' ? 'blue' : 'red',
    station: payload.station ?? null,
    points: payload.points,
    form: normalizeForm(payload.form),
    notes: normalizeScoutingNotes(payload.notes),
    tags: normalizeNoteTags(payload.tags),
    entry_source: payload.entry_source === 'reviewed_auto' ? 'reviewed_auto' : 'manual',
    auto_scout_meta: payload.entry_source === 'reviewed_auto' ? (payload.auto_scout_meta ?? null) : null,
    field_overrides: payload.entry_source === 'reviewed_auto' ? (payload.field_overrides ?? null) : null,
  };
}

export function normalizeEntry(value: unknown): SavedScoutingEntry | null {
  const row = asRecord(value);
  if (!row) return null;
  const form = normalizeForm(asRecord(row.form));
  const pointsRaw = asRecord(row.points);
  const pointsDerived = pointsFromForm(form);
  const points = {
    auto: parseNumber(pointsRaw?.auto) ?? pointsDerived.auto,
    teleop: parseNumber(pointsRaw?.teleop) ?? pointsDerived.teleop,
    endgame: parseNumber(pointsRaw?.endgame) ?? pointsDerived.endgame,
    total: parseNumber(pointsRaw?.total) ?? pointsDerived.total,
  };
  return {
    id: typeof row.id === 'string' ? row.id : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    saved_at_ms: toInt(row.saved_at_ms, Date.now()),
    scout_profile: normalizeScoutProfile(typeof row.scout_profile === 'string' ? row.scout_profile : ''),
    room_key: typeof row.room_key === 'string' ? normalizeRoomKey(row.room_key) || null : null,
    mode: row.mode === 'rapid' ? 'rapid' : 'match',
    event_key: normalizeEventKeyInput(String(row.event_key || '')),
    match_key: normalizeEventKeyInput(String(row.match_key || '')),
    match_display: String(row.match_display || row.match_key || 'Match'),
    team_key: String(row.team_key || '').trim().toLowerCase(),
    team_label: String(row.team_label || row.team_key || 'Team'),
    alliance: row.alliance === 'blue' ? 'blue' : 'red',
    station: typeof row.station === 'string' ? row.station : null,
    points,
    form,
    notes: typeof row.notes === 'string' ? normalizeScoutingNotes(row.notes) : '',
    tags: normalizeNoteTags(row.tags),
    entry_source: row.entry_source === 'reviewed_auto' ? 'reviewed_auto' : 'manual',
    auto_scout_meta: normalizeAutoScoutMeta(asRecord(row.auto_scout_meta)),
    field_overrides: normalizeFieldOverrides(row.field_overrides),
    ...(row.server_synced === true ? { server_synced: true } : {}),
  };
}

// Entries are kept per team workspace, so a device that switches teams never
// shows one team's room entries in another. Outside any workspace they use the
// original key.
export function scoutingEntriesStorageKey(workspaceId: number | null): string {
  return workspaceId ? `${SCOUTING_ENTRIES_STORAGE}:w${workspaceId}` : SCOUTING_ENTRIES_STORAGE;
}

function parseStoredEntries(raw: string | null): SavedScoutingEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeEntry).filter((value): value is SavedScoutingEntry => Boolean(value)).slice(0, 600);
  } catch {
    return [];
  }
}

export function readStoredEntries(workspaceId: number | null = null): SavedScoutingEntry[] {
  const unscoped = () =>
    storageGet(SCOUTING_ENTRIES_STORAGE) || storageGet(SCOUTING_ENTRIES_STORAGE_LEGACY);
  if (!workspaceId) return parseStoredEntries(unscoped());
  const scoped = storageGet(scoutingEntriesStorageKey(workspaceId));
  if (scoped !== null) return parseStoredEntries(scoped);
  // First time in this team on this device: bring along the scout's own notes,
  // never entries that came from some room.
  return parseStoredEntries(unscoped()).filter((entry) => !normalizeRoomKey(entry.room_key || ''));
}

export function entryFileName(eventKey: string, scoutProfile: string): string {
  const safeEvent = (eventKey || 'scouting').replace(/[^a-z0-9_-]+/gi, '-');
  const safeScout = (normalizeScoutProfile(scoutProfile) || 'scout').replace(/[^a-z0-9_-]+/gi, '-').toLowerCase();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `scouting-${safeEvent}-${safeScout}-${stamp}.json`;
}

function teamLabel(team: EventScheduleTeam): string {
  if (team.team_number) {
    return `#${team.team_number}${team.nickname ? ` · ${team.nickname}` : ''}`;
  }
  const fallbackNumber = teamNumberFromTeamKey(team.team_key);
  if (fallbackNumber !== null) {
    return `#${fallbackNumber}${team.nickname ? ` · ${team.nickname}` : ''}`;
  }
  return `${team.team_key.toUpperCase()}${team.nickname ? ` · ${team.nickname}` : ''}`;
}

export function preferredMatchKey(rows: EventScheduleItem[]): string {
  const nowMs = Date.now();
  const withTimer = rows
    .map((row) => ({
      row,
      timer: liveTimerLabel(matchStartTime(row), nowMs),
    }))
    .sort((a, b) => {
      const aTime = a.row.scheduled_time || 0;
      const bTime = b.row.scheduled_time || 0;
      return aTime - bTime;
    });
  const live = withTimer.find((item) => item.timer.state === 'live');
  if (live) return live.row.match_key;
  const upcoming = withTimer.find((item) => item.timer.state === 'upcoming');
  if (upcoming) return upcoming.row.match_key;
  return rows[0]?.match_key || '';
}

function normalizeCompLevel(compLevel: string): string {
  return compLevel.trim().toLowerCase();
}

export function compLevelLabel(compLevel: string): string {
  const normalized = normalizeCompLevel(compLevel);
  if (normalized === 'qm') return 'Qualification';
  if (normalized === 'ef') return 'Eighth Finals';
  if (normalized === 'qf') return 'Quarterfinal';
  if (normalized === 'sf') return 'Semifinal';
  if (normalized === 'f') return 'Final';
  if (normalized === 'playoff' || normalized === 'elim' || normalized === 'elimination') return 'Playoff';
  return titleizeKey(normalized || 'Match');
}

export function teamAllianceForMatch(match: EventScheduleItem, teamKey: string): 'red' | 'blue' | null {
  const normalized = teamKey.trim().toLowerCase();
  if (!normalized) return null;
  if ((match.red || []).some((team) => team.team_key.toLowerCase() === normalized)) return 'red';
  if ((match.blue || []).some((team) => team.team_key.toLowerCase() === normalized)) return 'blue';
  return null;
}

export function phaseLabelForTimer(timerSec: number): 'Auto' | 'Teleop' | 'Endgame' | 'Complete' {
  if (timerSec <= 0) return 'Complete';
  if (timerSec > MATCH_DURATION_SEC - AUTO_PHASE_SEC) return 'Auto';
  if (timerSec <= ENDGAME_SEC) return 'Endgame';
  return 'Teleop';
}

export function parseTeamOptions(matchRow: EventScheduleItem | null): MatchTeamOption[] {
  if (!matchRow) return [];
  const red = (matchRow.red || []).map((team) => ({
    team_key: team.team_key.toLowerCase(),
    team_label: teamLabel(team),
    alliance: 'red' as const,
    station: team.station || null,
  }));
  const blue = (matchRow.blue || []).map((team) => ({
    team_key: team.team_key.toLowerCase(),
    team_label: teamLabel(team),
    alliance: 'blue' as const,
    station: team.station || null,
  }));
  return [...red, ...blue];
}

export function mergeEntries(existing: SavedScoutingEntry[], incoming: SavedScoutingEntry[]): SavedScoutingEntry[] {
  const map = new Map<string, SavedScoutingEntry>();
  for (const entry of existing) {
    map.set(entry.id, entry);
  }
  for (const entry of incoming) {
    const key = map.has(entry.id)
      ? `${entry.id}-${entry.saved_at_ms}-${entry.team_key}`
      : entry.id;
    map.set(key, {
      ...entry,
      id: key,
    });
  }
  return Array.from(map.values())
    .sort((a, b) => b.saved_at_ms - a.saved_at_ms)
    .slice(0, 600);
}

export function mergeEntry(existing: SavedScoutingEntry[], incoming: SavedScoutingEntry): SavedScoutingEntry[] {
  const normalizedIncoming = normalizeEntry(incoming);
  if (!normalizedIncoming) return existing;
  const nextMap = new Map(existing.map((entry) => [entry.id, entry]));
  nextMap.set(normalizedIncoming.id, normalizedIncoming);
  return Array.from(nextMap.values())
    .sort((a, b) => b.saved_at_ms - a.saved_at_ms)
    .slice(0, 600);
}

export function entriesFromRoomRecords(records: ScoutingRoomEntryRecord[], fallbackRoomKey?: string): SavedScoutingEntry[] {
  const normalizedFallbackRoomKey = normalizeRoomKey(fallbackRoomKey || '');
  const normalized = records
    .map((record): SavedScoutingEntry | null => {
      const parsed = normalizeEntry(record.entry);
      if (!parsed) return null;
      const recordRoomKey = normalizeRoomKey(record.room_key || '');
      return {
        ...parsed,
        room_key: recordRoomKey || normalizedFallbackRoomKey || parsed.room_key || null,
        server_synced: true,
      };
    })
    .filter((entry): entry is SavedScoutingEntry => Boolean(entry));
  return mergeEntries([], normalized);
}

// Drops a room's server copies (a snapshot will replace them). Entries saved on this
// phone that the server hasn't acknowledged stay: a snapshot that lacks them proves
// nothing, and dropping them lost scouting the phone had promised to keep.
export function stripEntriesForRoom(entries: SavedScoutingEntry[], roomKey: string): SavedScoutingEntry[] {
  const normalizedRoomKey = normalizeRoomKey(roomKey);
  if (!normalizedRoomKey) return entries;
  return entries.filter((entry) => normalizeRoomKey(entry.room_key || '') !== normalizedRoomKey || !entry.server_synced);
}

// A room snapshot replacing that room's entries. A kept phone-only entry the snapshot
// now contains is dropped first, or mergeEntries would keep both copies. Except a
// correction still on its way: a Replace keeps the report's id, so the snapshot holds
// the older version, and taking it would quietly undo what the scout just saved.
export function replaceRoomEntries(
  entries: SavedScoutingEntry[],
  roomKey: string,
  snapshot: SavedScoutingEntry[],
): SavedScoutingEntry[] {
  const localById = new Map(entries.map((entry) => [entry.id, entry]));
  const newerOnPhone = (server: SavedScoutingEntry) => {
    const local = localById.get(server.id);
    return Boolean(local && !local.server_synced && (local.saved_at_ms ?? 0) > (server.saved_at_ms ?? 0));
  };
  const fromServer = snapshot.filter((entry) => !newerOnPhone(entry));
  const serverIds = new Set(fromServer.map((entry) => entry.id));
  return mergeEntries(
    stripEntriesForRoom(entries, roomKey).filter((entry) => !serverIds.has(entry.id)),
    fromServer,
  );
}

// Another tab (or the installed app sharing this browser's storage) may have saved
// since this one loaded. Builds on this tab's list and keeps reports only the stored
// list has, so saving here never erases a report saved there.
export function withReportsFromOtherTabs(
  entries: SavedScoutingEntry[],
  stored: SavedScoutingEntry[],
): SavedScoutingEntry[] {
  const known = new Set(entries.map((entry) => entry.id));
  const extra = stored.filter((entry) => !known.has(entry.id));
  if (!extra.length) return entries;
  return [...entries, ...extra].sort((a, b) => (b.saved_at_ms ?? 0) - (a.saved_at_ms ?? 0)).slice(0, 600);
}

export function normalizeRoomKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '').slice(0, 48);
}

// Clipboard access is blocked outside a secure context and on some in-app
// browsers, so the temporary-textarea path is a real fallback, not legacy.
// Resolves false when both fail, so callers never claim "Copied!".
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.left = '-99999px';
    document.body.appendChild(area);
    try {
      area.select();
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      area.remove();
    }
  }
}

// Unsaved match reports, so an accidental tab tap, refresh or app eviction
// doesn't throw away a half-scouted match. One draft per workspace/match/team.
const SCOUT_DRAFT_PREFIX = 'frcmob_scout_draft_v1:';

// Drafts saved before the RP checks were removed still carry an "rp" field; it is ignored.
export type ScoutDraft<F> = { form: F; notes: string; tags?: string[]; saved_at_ms: number };

export function scoutDraftKey(workspaceId: number | null, matchKey: string, teamKey: string): string {
  return `${SCOUT_DRAFT_PREFIX}w${workspaceId ?? 0}:${matchKey.toLowerCase()}:${teamKey.toLowerCase()}`;
}

export function readScoutDraft<F>(key: string): ScoutDraft<F> | null {
  try {
    const raw = readRecoverableScoutDraft(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ScoutDraft<F>;
    return parsed && typeof parsed === 'object' && parsed.form ? parsed : null;
  } catch {
    return null;
  }
}

export function writeScoutDraft<F>(key: string, draft: ScoutDraft<F> | null): boolean {
  return persistRecoverableScoutDraft(key, draft ? JSON.stringify(draft) : null);
}

export function scoutingTeamLabel(key: string): string {
  const number = teamNumberFromTeamKey(key);
  return number !== null ? `#${number}` : 'Team';
}
