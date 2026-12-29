// What scouts wrote down, and nothing else: averages of recorded answers. There used to be
// 0-100 driver, manual, overall and API scores here; a blank report scored 25 and an
// unanswered 1-5 counted as a 3, so they said "risky" about robots nobody had rated.
import { MATCH_FIELDS, blankAnswer, type MatchField, type ScoutFormState } from '../config/gameFields';
import type { SavedScoutingEntry } from './scoutingPage.types';

const FIELDS: readonly MatchField[] = MATCH_FIELDS;

type Points = SavedScoutingEntry['points'];
type Reported = Pick<SavedScoutingEntry, 'form' | 'points'>;

export type RecordedSummary = {
  reports: number;
  // Reports with something in the form. The rest carry at most a note, and count in no average.
  counted: number;
  points: number | null;
  accuracy: number | null;
  climbs: number;
  ratings: { label: string; average: number }[];
};

function chosenOption(field: MatchField, form: ScoutFormState) {
  return field.kind === 'choice' ? field.options.find((option) => option.value === form[field.key]) : undefined;
}

export function pointsFromForm(form: ScoutFormState): Points {
  const points = { auto: 0, teleop: 0, endgame: 0 };
  for (const field of FIELDS) {
    if (field.step === 'review') continue;
    if (field.kind === 'counter') points[field.step] += Number(form[field.key]) * (field.points ?? 0);
    if (field.kind === 'toggle' && form[field.key]) points[field.step] += field.points ?? 0;
    points[field.step] += chosenOption(field, form)?.points ?? 0;
  }
  return { ...points, total: points.auto + points.teleop + points.endgame };
}

export function formIsBlank(form: ScoutFormState): boolean {
  const known = new Map<string, unknown>(FIELDS.map((field) => [field.key, blankAnswer(field)]));
  // A field this season doesn't have (an older report) is blank when it's empty.
  return Object.entries(form).every(([key, value]) => (known.has(key) ? value === known.get(key) : !value || value === 'none'));
}

export function climbed(form: ScoutFormState): boolean {
  return FIELDS.some((field) => chosenOption(field, form)?.climb);
}

// Makes over shots, 0-1. Null until a miss is recorded: with none, a scout who skipped
// misses looks the same as a robot that never missed.
export function shotAccuracy(forms: readonly ScoutFormState[]): number | null {
  const sum = (shot: 'made' | 'missed') => forms.reduce((total, form) => total + FIELDS.reduce(
    (count, field) => count + (field.kind === 'counter' && field.shot === shot ? Number(form[field.key]) : 0), 0), 0);
  const missed = sum('missed');
  return missed > 0 ? sum('made') / (sum('made') + missed) : null;
}

function mean(values: readonly number[]): number | null {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

export function recordedSummary(entries: readonly Reported[]): RecordedSummary {
  const counted = entries.filter((entry) => !formIsBlank(entry.form));
  return {
    reports: entries.length,
    counted: counted.length,
    points: mean(counted.map((entry) => entry.points.total)),
    accuracy: shotAccuracy(counted.map((entry) => entry.form)),
    climbs: counted.filter((entry) => climbed(entry.form)).length,
    ratings: FIELDS.filter((field) => field.kind === 'scale').flatMap((field) => {
      const average = mean(counted.map((entry) => entry.form[field.key]).filter((level): level is 1 | 2 | 3 | 4 | 5 => typeof level === 'number'));
      return average === null ? [] : [{ label: field.label, average }];
    }),
  };
}

export function choiceLabel(form: ScoutFormState, key: keyof ScoutFormState): string | null {
  const field = FIELDS.find((row) => row.key === key);
  return field ? chosenOption(field, form)?.label ?? null : null;
}
