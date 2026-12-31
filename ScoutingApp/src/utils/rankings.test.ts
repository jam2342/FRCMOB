import { expect, it } from 'vitest';
import { byRank, parseRankingRows, rankingRowsOf } from './rankings';

let seed = 7;
const random = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
const pick = <T,>(items: T[]): T => items[random(items.length)];

const rows = Array.from({ length: 60 }, () => ({
  team_key: `frc${1 + random(40)}${pick(['', '', 'b', 'c'])}`,
  rank: pick([null, undefined, 1 + random(12), String(1 + random(12))]),
  record: pick([null, { wins: 3, losses: 1, ties: 0 }, { wins: 2 }]),
  sort_orders: pick([undefined, [1.5, null, 3]]),
}));

it('ranks are a strict total order: every shuffle gives one answer', () => {
  const parsed = parseRankingRows({ rankings: rows });
  for (const a of parsed) {
    for (const b of parsed) {
      expect(Math.sign(byRank(a, b)) + Math.sign(byRank(b, a))).toBe(0);
      if (byRank(a, b) === 0) expect(a.team_key).toBe(b.team_key);
      for (const c of parsed) if (byRank(a, b) < 0 && byRank(b, c) < 0) expect(byRank(a, c)).toBeLessThan(0);
    }
  }
  const order = parsed.map((row) => row.team_key);
  for (let i = 0; i < 20; i += 1) {
    const shuffled = rows.map((row) => ({ row, at: random(1e6) })).sort((a, b) => a.at - b.at).map(({ row }) => row);
    expect(parseRankingRows({ rankings: shuffled }).map((row) => row.team_key)).toEqual(order);
  }
});

it('keeps every team, B teams included, and never shows a key as a name', () => {
  const parsed = parseRankingRows({ rankings: [...rows, { team_key: 'FRC9', nickname: 'frc9' }, { rank: 1 }, null] });
  expect(parsed).toHaveLength(rows.length + 1);
  expect(parsed.every((row) => !row.nickname.startsWith('frc'))).toBe(true);
  expect(parseRankingRows({ rankings: [{ team_key: 'frc5' }] }, { frc5: { number: 5, nickname: 'Robocards' } })[0]).toMatchObject({ nickname: 'Robocards', team_number: 5 });
});

it('a record is wins-losses-ties, missing counts being zero', () => {
  const record = (value: unknown) => parseRankingRows({ rankings: [{ team_key: 'frc1', record: value }] })[0].record;
  for (let w = 0; w < 4; w += 1) for (let l = 0; l < 4; l += 1) expect(record({ wins: w, losses: l })).toBe(`${w}-${l}-0`);
  expect(record({})).toBe('—');
  expect(record(null)).toBe('—');
});

it('no rankings, in any shape, is no rows', () => {
  for (const nothing of [null, undefined, {}, [], 'x', { rankings: null }, { rankings: {} }]) expect(rankingRowsOf(nothing)).toEqual([]);
});
