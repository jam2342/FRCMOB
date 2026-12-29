import { describe, expect, it } from 'vitest';
import { MATCH_FIELDS, blankAnswer, type MatchField, type ScoutFormState } from '../config/gameFields';
import { SEASON } from '../config/season';
import { decodeEntryFromQr, encodeEntryForQr } from './qrUtils';
import { climbed, formIsBlank, pointsFromForm, recordedSummary, shotAccuracy } from './scoutRecorded';
import { EMPTY_FORM, normalizeEntry } from './scoutingPage.helpers';

// Random forms from a fixed seed, checked against identities that hold for every form.
const FIELDS: readonly MatchField[] = MATCH_FIELDS;
const TRIALS = 200;

function generator(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

function randomForm(next: (below: number) => number): ScoutFormState {
  return Object.fromEntries(FIELDS.map((field) => [field.key, next(3) === 0 ? blankAnswer(field)
    : field.kind === 'counter' ? next(60)
      : field.kind === 'toggle' ? next(2) === 1
        : field.kind === 'scale' ? next(5) + 1
          : field.options[next(field.options.length)].value])) as ScoutFormState;
}

const report = (form: ScoutFormState) => ({ form, points: pointsFromForm(form) });
const reports = (seed: number, count: number) => {
  const next = generator(seed);
  return Array.from({ length: count }, () => report(randomForm(next)));
};

describe('points', () => {
  it('are zero for a blank form, and the phases always add up', () => {
    expect(pointsFromForm(EMPTY_FORM)).toEqual({ auto: 0, teleop: 0, endgame: 0, total: 0 });
    for (const { points } of reports(1, TRIALS)) expect(points.auto + points.teleop + points.endgame).toBe(points.total);
  });

  it('are linear: k more on a counter adds k times its worth, whatever else is filled in', () => {
    const next = generator(2);
    for (let trial = 0; trial < TRIALS; trial += 1) {
      const form = randomForm(next);
      const counters = FIELDS.filter((field) => field.kind === 'counter');
      const field = counters[next(counters.length)];
      const k = next(50);
      const more = { ...form, [field.key]: Number(form[field.key]) + k };
      expect(pointsFromForm(more).total - pointsFromForm(form).total).toBe(k * (field.points ?? 0));
    }
  });
});

describe('a report with nothing in it', () => {
  it('is blank exactly when every answer is the blank one', () => {
    expect(formIsBlank(EMPTY_FORM)).toBe(true);
    for (const field of FIELDS) {
      const answers = field.kind === 'counter' ? [1] : field.kind === 'toggle' ? [true]
        : field.kind === 'scale' ? [1, 3, 5] : field.options.slice(1).map((option) => option.value);
      for (const answer of answers) expect(formIsBlank({ ...EMPTY_FORM, [field.key]: answer }), field.key).toBe(false);
    }
  });

  it('changes no average, however many there are', () => {
    for (let trial = 0; trial < 50; trial += 1) {
      const some = reports(100 + trial, 1 + (trial % 6));
      const blanks = Array.from({ length: trial % 5 }, () => report(EMPTY_FORM));
      expect(recordedSummary([...some, ...blanks])).toEqual({ ...recordedSummary(some), reports: some.length + blanks.length });
    }
    expect(recordedSummary([report(EMPTY_FORM)])).toEqual({ reports: 1, counted: 0, points: null, accuracy: null, climbs: 0, ratings: [] });
  });
});

describe('averages', () => {
  it('weigh two groups by their size, in any order', () => {
    for (let trial = 0; trial < 50; trial += 1) {
      const all = reports(500 + trial, 2 + (trial % 9));
      const cut = 1 + (trial % (all.length - 1));
      const [left, right, whole] = [all.slice(0, cut), all.slice(cut), all].map(recordedSummary);
      const sum = (part: typeof whole) => (part.points ?? 0) * part.counted;
      expect(sum(left) + sum(right)).toBeCloseTo(sum(whole), 6);
      expect(left.climbs + right.climbs).toBe(whole.climbs);
      const reversed = recordedSummary([...all].reverse());
      expect(reversed.points).toBeCloseTo(whole.points ?? 0, 6);
      expect(reversed.accuracy ?? 0).toBeCloseTo(whole.accuracy ?? 0, 12);
    }
  });

  it('rate only what was answered, and stay between the lowest and highest answer', () => {
    const scales = FIELDS.filter((field) => field.kind === 'scale');
    for (let trial = 0; trial < 50; trial += 1) {
      const all = reports(900 + trial, 5);
      const { ratings } = recordedSummary(all);
      for (const field of scales) {
        const answers = all.map((row) => row.form[field.key]).filter((level) => level !== null).map(Number);
        const rating = ratings.find((row) => row.label === field.label);
        if (!answers.length) { expect(rating).toBeUndefined(); continue; }
        expect(rating!.average).toBeGreaterThanOrEqual(Math.min(...answers));
        expect(rating!.average).toBeLessThanOrEqual(Math.max(...answers));
        expect(rating!.average * answers.length).toBeCloseTo(answers.reduce((sum, level) => sum + level, 0), 6);
      }
    }
  });

  it('count a climb once per report that has one', () => {
    const all = reports(1300, TRIALS);
    expect(recordedSummary(all).climbs).toBe(all.filter((row) => row.form.endgame_mode.startsWith('climb')).length);
    expect(all.filter((row) => climbed(row.form)).every((row) => row.points.endgame > 0)).toBe(true);
  });
});

describe('accuracy', () => {
  it('is made over shots, unknown until a miss is written down', () => {
    for (let made = 0; made <= 40; made += 4) {
      const form = { ...EMPTY_FORM, auto_scored: made, teleop_scored: made };
      expect(shotAccuracy([form])).toBeNull();
      for (let missed = 1; missed <= 30; missed += 7) {
        const accuracy = shotAccuracy([{ ...form, teleop_missed: missed }])!;
        expect(accuracy * (2 * made + missed)).toBeCloseTo(2 * made, 9);
        expect(accuracy).toBeGreaterThanOrEqual(0);
        expect(accuracy).toBeLessThan(1);
        // Splitting the same shots over two reports changes nothing.
        expect(shotAccuracy([form, { ...EMPTY_FORM, teleop_missed: missed }])).toBeCloseTo(accuracy, 12);
      }
    }
  });
});

describe('saving and sharing', () => {
  const entryWith = (form: unknown) => normalizeEntry({ id: 'e', event_key: '2026arc', match_key: '2026arc_qm1', team_key: 'frc254', form })!;

  it('reads a report back as it was written, twice over', () => {
    const next = generator(7);
    for (let trial = 0; trial < TRIALS; trial += 1) {
      const form = randomForm(next);
      const once = entryWith(form);
      expect(once.form).toEqual(form);
      expect(normalizeEntry(JSON.parse(JSON.stringify(once)))).toEqual(once);
    }
  });

  it('keeps answers this season does not ask for', () => {
    expect(entryWith({ coral_l4: 7, algae_net: true }).form).toMatchObject({ coral_l4: 7, algae_net: true });
    expect(formIsBlank(entryWith({ coral_l4: 7 }).form)).toBe(false);
    expect(formIsBlank(entryWith({ coral_l4: 0, algae_net: false }).form)).toBe(true);
  });

  it('carries every answer and tag through a QR code', async () => {
    const next = generator(11);
    for (let trial = 0; trial < 20; trial += 1) {
      const entry = { ...entryWith(randomForm(next)), notes: 'fast é', tags: ['defense', 'tipped'] as never };
      const read = normalizeEntry(await decodeEntryFromQr(await encodeEntryForQr(entry)))!;
      expect(read.form).toEqual(entry.form);
      expect(read.points).toEqual(pointsFromForm(entry.form));
      expect([read.notes, read.tags]).toEqual([entry.notes, entry.tags]);
    }
  });

  it('refuses a code from another season instead of misreading it', async () => {
    const code = (year?: number) => `FRCMOB1:${btoa(JSON.stringify({ v: 1, f: [], g: year })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
    const stream = globalThis.DecompressionStream;
    Reflect.deleteProperty(globalThis, 'DecompressionStream');
    try {
      expect(await decodeEntryFromQr(code(SEASON.year))).not.toBeNull();
      expect(await decodeEntryFromQr(code(SEASON.year + 1))).toBeNull();
      expect((await decodeEntryFromQr(code())) !== null).toBe(SEASON.year === 2026);
    } finally {
      if (stream) globalThis.DecompressionStream = stream;
    }
  });
});
