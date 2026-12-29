// This game's scouting forms. A new season edits the lists here (and SEASON in season.ts):
// the match form's types, blank report, points, QR codes, exports and labels all follow
// MATCH_FIELDS. Steps: docs/SEASON_TRANSITION.md.

/* ------------------------------------------------------------------ */
/*  Match scouting form                                                */
/* ------------------------------------------------------------------ */

export type MatchStep = 'auto' | 'teleop' | 'endgame' | 'review';

export type Level1To5 = 1 | 2 | 3 | 4 | 5 | null;

type MatchFieldDef =
  // tap: what one press adds. shot: makes and misses, for accuracy. atLeast: never below that field.
  | { kind: 'counter'; key: string; label: string; step: MatchStep; tap?: number; points?: number; shot?: 'made' | 'missed'; atLeast?: string }
  | { kind: 'toggle'; key: string; label: string; step: MatchStep; points?: number }
  | { kind: 'scale'; key: string; label: string; step: MatchStep }
  // The first option is the blank answer.
  | { kind: 'choice'; key: string; label: string; step: MatchStep; options: readonly { value: string; label: string; points?: number; climb?: boolean }[] };

// QR codes send answers in this order, so within a season only add to the end.
// Points are the manual's (season_template.json scoring_actions; gameFields.test.ts checks).
export const MATCH_FIELDS = [
  { kind: 'toggle', key: 'auto_mobility', label: 'Mobility', step: 'auto' },
  { kind: 'counter', key: 'auto_scored', label: 'Fuel scored', step: 'auto', tap: 3, points: 1, shot: 'made' },
  { kind: 'counter', key: 'auto_missed', label: 'Misses', step: 'auto', tap: 3, shot: 'missed' },
  { kind: 'counter', key: 'auto_pickups', label: 'Pickups', step: 'auto' },
  { kind: 'counter', key: 'auto_cycles', label: 'Cycles', step: 'auto' },
  { kind: 'scale', key: 'auto_path_quality_1_5', label: 'Path quality', step: 'auto' },
  { kind: 'counter', key: 'teleop_scored', label: 'Fuel scored', step: 'teleop', tap: 3, points: 1, shot: 'made' },
  { kind: 'counter', key: 'teleop_missed', label: 'Misses', step: 'teleop', tap: 3, shot: 'missed' },
  { kind: 'counter', key: 'teleop_under_defense_scored', label: 'Scored defended', step: 'teleop', tap: 3 },
  { kind: 'counter', key: 'teleop_under_defense_attempts', label: 'Shots defended', step: 'teleop', atLeast: 'teleop_under_defense_scored' },
  { kind: 'counter', key: 'teleop_cycles', label: 'Cycles', step: 'teleop' },
  { kind: 'counter', key: 'teleop_drops', label: 'Drops', step: 'teleop' },
  { kind: 'counter', key: 'intake_failures', label: 'Intake fails', step: 'teleop' },
  { kind: 'counter', key: 'foul_count', label: 'Fouls', step: 'teleop' },
  { kind: 'scale', key: 'offense_level_1_5', label: 'Offense', step: 'review' },
  { kind: 'scale', key: 'defense_level_1_5', label: 'Defense', step: 'review' },
  { kind: 'scale', key: 'field_awareness_1_5', label: 'Awareness', step: 'review' },
  { kind: 'scale', key: 'decision_quality_1_5', label: 'Decisions', step: 'review' },
  { kind: 'scale', key: 'communication_1_5', label: 'Communication', step: 'review' },
  { kind: 'scale', key: 'anti_defense_level_1_5', label: 'Under defense', step: 'review' },
  { kind: 'scale', key: 'escape_level_1_5', label: 'Escapes pins', step: 'review' },
  { kind: 'scale', key: 'reroute_level_1_5', label: 'Reroutes', step: 'review' },
  { kind: 'scale', key: 'hit_recovery_level_1_5', label: 'Recovers from hits', step: 'review' },
  { kind: 'counter', key: 'bump_crosses', label: 'Bump crossings', step: 'teleop' },
  { kind: 'counter', key: 'trench_crosses', label: 'Trench crossings', step: 'teleop' },
  { kind: 'toggle', key: 'climbed_under_pressure', label: 'Climbed defended', step: 'endgame' },
  { kind: 'toggle', key: 'protected_zone_risk', label: 'Protected-zone risk', step: 'endgame' },
  {
    kind: 'choice',
    key: 'endgame_mode',
    label: 'Endgame',
    step: 'endgame',
    options: [
      { value: 'none', label: 'Nothing' },
      { value: 'kept_scoring', label: 'Kept scoring' },
      { value: 'parked', label: 'Parked' },
      { value: 'climb_level_1', label: 'Climb L1', points: 10, climb: true },
      { value: 'climb_level_2', label: 'Climb L2', points: 20, climb: true },
      { value: 'climb_level_3', label: 'Climb L3', points: 30, climb: true },
    ],
  },
] as const satisfies readonly MatchFieldDef[];

type Field = (typeof MATCH_FIELDS)[number];
type Answer<F> = F extends { kind: 'counter' } ? number
  : F extends { kind: 'toggle' } ? boolean
    : F extends { kind: 'scale' } ? Level1To5
      : F extends { options: readonly { value: infer V }[] } ? V : never;

export type ScoutFormState = { [F in Field as F['key']]: Answer<F> };
export type CounterField = Extract<Field, { kind: 'counter' }>['key'];
export type EndgameMode = ScoutFormState['endgame_mode'];
export type MatchField = MatchFieldDef & { key: keyof ScoutFormState };

const FIELDS: readonly MatchField[] = MATCH_FIELDS;
const KIND_ORDER: readonly MatchField['kind'][] = ['choice', 'counter', 'toggle', 'scale'];

export function fieldsForStep(step: MatchStep): MatchField[] {
  return KIND_ORDER.flatMap((kind) => FIELDS.filter((field) => field.step === step && field.kind === kind));
}

export function blankAnswer(field: MatchField): ScoutFormState[keyof ScoutFormState] {
  if (field.kind === 'counter') return 0;
  if (field.kind === 'toggle') return false;
  return (field.kind === 'scale' ? null : field.options[0].value) as ScoutFormState[keyof ScoutFormState];
}

// "Auto fuel scored": Auto and Teleop ask some of the same things, so a label away from its step names it.
export function fieldName(key: string): string | null {
  const field = FIELDS.find((row) => row.key === key);
  if (!field) return null;
  const step = field.step === 'auto' ? 'Auto' : field.step === 'teleop' ? 'Teleop' : '';
  return step ? `${step} ${field.label.toLowerCase()}` : field.label;
}

/* ------------------------------------------------------------------ */
/*  Pit scouting form schema                                           */
/* ------------------------------------------------------------------ */

type PitFieldType = 'select' | 'number' | 'text' | 'textarea' | 'multiselect' | 'toggle';

export interface PitFieldDef {
  key: string;
  label: string;
  type: PitFieldType;
  options?: string[];
  placeholder?: string;
  unit?: string;
}

export interface PitFormSection {
  title: string;
  fields: PitFieldDef[];
}

export const PIT_FORM_SECTIONS: PitFormSection[] = [
  {
    title: 'Robot',
    fields: [
      {
        key: 'drivetrain',
        label: 'Drivetrain',
        type: 'select',
        options: ['Swerve', 'Tank / KOP', 'Mecanum', 'Other'],
      },
      { key: 'weight_lbs', label: 'Weight', type: 'number', unit: 'lbs' },
      {
        key: 'dimensions',
        label: 'Dimensions (L×W×H)',
        type: 'text',
        placeholder: 'e.g. 28×28×40 in',
      },
      {
        key: 'programming_language',
        label: 'Language',
        type: 'select',
        options: ['Java', 'C++', 'Python', 'LabVIEW', 'Other'],
      },
      { key: 'vision_system', label: 'Has vision / auto-align', type: 'toggle' },
    ],
  },
  {
    // Self-reported capabilities — what the team SAYS they can do when you ask
    // them at their pit. Labelled "Claimed" so it reads as their word, to be
    // compared later against what live scouting actually observes.
    title: 'Claimed Capabilities',
    fields: [
      {
        key: 'auto_capabilities',
        label: 'Claimed autonomous capabilities',
        type: 'multiselect',
        options: ['Mobility', 'Scores preload', 'Multi-piece auto', 'Picks from depot', 'Custom paths per station'],
      },
      {
        key: 'claimed_cycle_time_sec',
        label: 'Claimed cycle time',
        type: 'number',
        unit: 'sec',
      },
      {
        key: 'claimed_climb',
        label: 'Claimed climb',
        type: 'select',
        options: ['None', 'Park only', 'Level 1', 'Level 2', 'Level 3'],
      },
      {
        key: 'can_cross_bump',
        label: 'Claims they can cross bump',
        type: 'toggle',
      },
      {
        key: 'can_cross_trench',
        label: 'Claims they can cross trench',
        type: 'toggle',
      },
    ],
  },
  {
    title: 'Strategy',
    fields: [
      {
        key: 'preferred_role',
        label: 'Preferred role',
        type: 'select',
        options: ['Offense', 'Defense', 'Flex / either'],
      },
      {
        key: 'drive_team_experience',
        label: 'Drive team experience',
        type: 'select',
        options: ['Rookie', '1 season', '2+ seasons'],
      },
      {
        key: 'notes',
        label: 'Notes',
        type: 'textarea',
        placeholder: 'Build quality, spare parts, pit crew vibe, anything that matters Saturday…',
      },
    ],
  },
];
