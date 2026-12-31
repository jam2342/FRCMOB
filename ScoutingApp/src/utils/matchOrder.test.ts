import { describe, expect, it } from 'vitest';
import { byPlayOrder, byScheduledTime, isPlayoffLevel, matchLevel, parseLevel } from './matchOrder';

const LEVELS = ['pr', 'qm', 'ef', 'qf', 'sf', 'f'];
const matches = LEVELS.flatMap((comp_level) => [1, 2, 11].flatMap((set_number) => [1, 2, 10].map((match_number) => ({
  comp_level, set_number, match_number,
  match_key: comp_level === 'qm' ? `2026arc_qm${(set_number - 1) * 100 + match_number}` : `2026arc_${comp_level}${set_number}m${match_number}`,
  scheduled_time: (set_number * 7 + match_number) % 3 ? 1000 * ((set_number + match_number) % 4) : null,
}))));

// A sort only means something if its comparator is a total order: antisymmetric and transitive.
function expectTotalOrder<T>(rows: T[], compare: (a: T, b: T) => number) {
  const sign = rows.map((a) => rows.map((b) => Math.sign(compare(a, b))));
  for (let a = 0; a < rows.length; a += 1) {
    for (let b = 0; b < rows.length; b += 1) {
      if (sign[a][b] + sign[b][a] !== 0) throw new Error(`not antisymmetric at ${a}, ${b}`);
      if (a !== b && sign[a][b] === 0) throw new Error(`${a} and ${b} tie`);
      for (let c = 0; c < rows.length; c += 1) {
        if (sign[a][b] < 0 && sign[b][c] < 0 && sign[a][c] >= 0) throw new Error(`not transitive at ${a}, ${b}, ${c}`);
      }
    }
  }
}

describe('match order', () => {
  it('is a total order both ways of sorting', () => {
    expectTotalOrder(matches, byPlayOrder);
    expectTotalOrder(matches, byScheduledTime);
  });

  it('plays quals before playoffs, and QM 2 before QM 10 with no times', () => {
    const levels = [...matches].reverse().sort(byPlayOrder).map((match) => match.comp_level);
    expect([...new Set(levels)]).toEqual(LEVELS);
    const untimed = ['2026arc_qm10', '2026arc_qm2'].map((match_key) => ({ match_key, scheduled_time: null }));
    expect(untimed.sort(byScheduledTime).map((match) => match.match_key)).toEqual(['2026arc_qm2', '2026arc_qm10']);
  });

  it('puts matches without a time last', () => {
    const times = [...matches].sort(byScheduledTime).map((match) => Boolean(match.scheduled_time));
    expect(times.lastIndexOf(true)).toBeLessThan(times.indexOf(false));
  });

  it('reads the same level from the server field and from the key', () => {
    for (const match of matches) {
      expect(matchLevel({ match_key: match.match_key })).toBe(match.comp_level);
      expect(matchLevel(match)).toBe(match.comp_level);
      expect(isPlayoffLevel(matchLevel(match))).toBe(!['pr', 'qm'].includes(match.comp_level));
    }
    expect(parseLevel(' Semifinals ')).toBe('sf');
    expect(matchLevel({ comp_level: '', match_key: '2026arc' })).toBeNull();
    expect(matchLevel({})).toBeNull();
  });
});
