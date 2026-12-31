import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MATCH_FIELDS, fieldsForStep, type MatchField } from './gameFields';

const FIELDS: readonly MatchField[] = MATCH_FIELDS;
const actions = JSON.parse(
  readFileSync(resolve(__dirname, '../../../backend/app/game_config/season_template.json'), 'utf8'),
).scoring_actions as { key: string; phase: string; points: number }[];

describe('match form', () => {
  it('puts every field in exactly one step, under one name', () => {
    const steps = (['auto', 'teleop', 'endgame', 'review'] as const).flatMap(fieldsForStep).map((field) => field.key);
    expect([...steps].sort()).toEqual(FIELDS.map((field) => field.key).sort());
    expect(new Set(steps).size).toBe(FIELDS.length);
    for (const step of ['auto', 'teleop', 'endgame', 'review'] as const) {
      const labels = fieldsForStep(step).map((field) => field.label);
      expect(new Set(labels).size).toBe(labels.length);
    }
  });

  it('maps each climb level to its own season action', () => {
    const endgame = FIELDS.find(field => field.step === 'endgame' && field.kind === 'choice');
    if (endgame?.kind !== 'choice') throw new Error('Missing endgame choices');
    for (const [index, key] of ['low_climb', 'mid_climb', 'high_climb'].entries()) {
      const action = actions.find(row => row.key === key);
      if (!action) throw new Error('Missing action ' + key);
      const value = 'climb_level_' + (index + 1);
      expect(endgame.options.find(option => option.value === value)?.points, value).toBe(action.points);
    }
  });

  it('gives only point values the manual gives in that phase', () => {
    const worth = (phase: string) => new Set(actions.filter((action) => action.phase === phase).map((action) => action.points));
    for (const field of FIELDS) {
      const values = field.kind === 'choice'
        ? field.options.map((option) => option.points ?? 0)
        : field.kind === 'scale' ? [] : [field.points ?? 0];
      for (const value of values.filter(Boolean)) expect(worth(field.step), field.key).toContain(value);
    }
  });

  // The one the form can't record: a level 1 climb in auto.
  it('has a way to score every endgame action and fuel in both phases', () => {
    const formWorth = (phase: string) => new Set(FIELDS.filter((field) => field.step === phase).flatMap((field) => (
      field.kind === 'choice' ? field.options.map((option) => option.points ?? 0) : field.kind === 'scale' ? [] : [field.points ?? 0])));
    for (const action of actions.filter((row) => row.key !== 'auto_level1_climb')) expect(formWorth(action.phase), action.key).toContain(action.points);
  });

  it('only points a floor at a counter in the same step', () => {
    for (const field of FIELDS) {
      if (field.kind !== 'counter' || !field.atLeast) continue;
      expect(FIELDS.find((row) => row.key === field.atLeast)).toMatchObject({ kind: 'counter', step: field.step });
    }
  });
});
