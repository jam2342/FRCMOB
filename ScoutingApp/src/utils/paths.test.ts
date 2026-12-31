import { expect, it } from 'vitest';
import { normalizeKey, normalizeMatchKey } from './keys';
import { buildEventPath, buildEventSearchPath, buildMatchCenterPath, buildTeamCenterPath } from './paths';

const read = (path: string) => Object.fromEntries(new URL(path, 'https://x.test').searchParams);
const events = ['2026arc', ' 2026CMPTX ', '2024week0', ''];
const teams = ['frc254', 'FRC100B', ' frc9999 ', ''];

// Reading a link back gives exactly the keys it was built from, cleaned; an empty one is left out.
it('links carry their keys and nothing else', () => {
  for (const event of events) {
    for (const team of teams) {
      for (const tab of [undefined, 'media']) {
        const expected = { ...(normalizeKey(team) && { team: normalizeKey(team) }), ...(normalizeKey(event) && { event: normalizeKey(event) }), ...(tab && { tab }) };
        expect(read(buildTeamCenterPath(team, event, tab))).toEqual(expected);
      }
    }
    expect(read(buildEventPath(event, 'rankings'))).toEqual({ ...(normalizeKey(event) && { event: normalizeKey(event) }), tab: 'rankings' });
    for (const code of ['qm 25', 'SF3M1', 'f1m2']) {
      const link = read(buildMatchCenterPath(event, code));
      expect(link.match).toBe(normalizeMatchKey(code, event));
      // Building from what the link says gives the same link.
      expect(read(buildMatchCenterPath(link.event, link.match))).toEqual(link);
    }
  }
  expect(buildEventPath('')).toBe('/events');
  expect(buildTeamCenterPath(null)).toBe('/team-center');
});

it('a search survives any text, and "all" regions is no filter', () => {
  for (const text of ['Orlando', 'a&b=c', 'São Paulo #1', '50%']) {
    expect(read(buildEventSearchPath(text, 'fl'))).toEqual({ q: text, region: 'fl' });
    expect(read(buildEventSearchPath(text, 'all'))).toEqual({ q: text });
  }
});
