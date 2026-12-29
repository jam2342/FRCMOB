/**
 * Type definitions for the ScoutingPage component.
 */
import type { ScoutNoteTag } from '../features/scoutNotes/noteTags';
import type { MatchStep, ScoutFormState } from '../config/gameFields';
import type { RecordedSummary } from './scoutRecorded';

export type { CounterField, EndgameMode, Level1To5, ScoutFormState } from '../config/gameFields';

// Rapid was a desktop mode; saved reports and QR codes still carry the field.
export type ScoutingMode = 'match' | 'rapid';
export type CapturePanel = MatchStep;

type AutoScoutFieldProvenance = 'auto' | 'needs_review' | 'manual' | 'blank';

export type AutoScoutFieldOverride = {
  from: unknown;
  to: unknown;
};

export type AutoScoutMeta = {
  draft_id: number;
  mapper_version: string;
  analysis_version: string;
  approved_at_ms: number | null;
};

type AutoScoutEvidenceRef = {
  type: string;
  ref_id: string;
  t_sec: number;
  meta?: Record<string, unknown> | null;
};

type AutoScoutDisabledPeriodInsight = {
  seconds: number | null;
  windows?: Array<{
    start_sec: number;
    end_sec: number;
    seconds: number;
  }>;
};

type AutoScoutCyclePaceInsight = {
  est_cycles: number | null;
  cycle_time_sec: number | null;
  balls_shot_total?: number | null;
};

export type AutoScoutDraftPayload = {
  form_patch: Partial<ScoutFormState>;
  notes_seed: string;
  derived_insights: {
    disabled_period?: AutoScoutDisabledPeriodInsight;
    defensive_engagement_presence?: boolean | null;
    cycle_pace_summary?: AutoScoutCyclePaceInsight;
    zone_dwell_breakdown?: Record<string, number>;
    [key: string]: unknown;
  };
};

export type AutoScoutDraftRecord = {
  id: number;
  event_key: string;
  match_key: string;
  team_key: string;
  status: 'pending' | 'generating' | 'ready' | 'low_confidence' | 'failed' | 'approved' | 'rejected' | 'superseded';
  draft_payload: AutoScoutDraftPayload;
  approved_payload?: AutoScoutDraftPayload | null;
  field_confidence: Record<string, number>;
  field_provenance: Record<string, AutoScoutFieldProvenance>;
  field_evidence_refs: Record<string, AutoScoutEvidenceRef[]>;
  field_overrides?: Record<string, AutoScoutFieldOverride> | null;
  coverage_summary: Record<string, unknown>;
  missing_reasons: string[];
  analysis_version: string;
  analysis_run_id: number | null;
  mapper_version: string;
  draft_version: number;
  generated_at: string | null;
  updated_at?: string | null;
  approved_at: string | null;
  approved_by?: string | null;
  rejected_at?: string | null;
  rejected_reason?: string | null;
  superseded_at?: string | null;
  read_only?: boolean;
  read_only_reason?: string | null;
};

export type SavedScoutingEntry = {
  id: string;
  saved_at_ms: number;
  scout_profile: string;
  room_key: string | null;
  mode: ScoutingMode;
  event_key: string;
  match_key: string;
  match_display: string;
  team_key: string;
  team_label: string;
  alliance: 'red' | 'blue';
  station: string | null;
  points: {
    auto: number;
    teleop: number;
    endgame: number;
    total: number;
  };
  form: ScoutFormState;
  notes: string;
  // Quick tags beside the notes (features/scoutNotes). Absent on reports saved before tags.
  tags?: ScoutNoteTag[];
  entry_source?: 'manual' | 'reviewed_auto';
  auto_scout_meta?: AutoScoutMeta | null;
  field_overrides?: Record<string, AutoScoutFieldOverride> | null;
  // True once the room server has this entry (it came in a snapshot, or the save
  // was acknowledged). Until then it lives only on this phone and is never replaced.
  server_synced?: boolean;
};

export type MatchTeamOption = {
  team_key: string;
  team_label: string;
  alliance: 'red' | 'blue';
  station: string | null;
};

export type TeamRollup = RecordedSummary & {
  team_key: string;
  team_label: string;
  latest_event_key: string;
  latest_match_key: string;
  latest_saved_at_ms: number;
  latest_note: string | null;
};

export type TeamMatchRow = {
  match_key: string;
  match_display: string;
  comp_level: string;
  scheduled_time: number | null;
  status: 'upcoming' | 'live' | 'completed' | 'unknown';
  alliance_score: number | null;
  opponent_score: number | null;
  reports: number;
  points: number | null;
  latest_note: string | null;
};

export type RoomConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';
