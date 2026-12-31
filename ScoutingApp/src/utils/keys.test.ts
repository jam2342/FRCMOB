import { describe, expect, it } from 'vitest';
import { readStoredCenterContext } from '../layout/centerContext';
import { homeStartEvent } from '../pages/homeFeed';
import { compareTeamKeys, eventKeyFromMatchKey, isEventKey, isTeamKey, normalizeKey, normalizeMatchKey, parseTeamKey, teamNumberFromTeamKey, teamNumberText, uniqueKeys } from './keys';

describe('isEventKey', () => {
  it('takes real event keys and nothing a mistyped search box produces', () => {
    for (const key of ['2026arc', '2026nmrc2', '2026CACC', '2025txhou']) expect(isEventKey(key)).toBe(true);
    for (const typed of ['99999999', '5417', '1678asdf', '2026', '2026_qm1', 'arc', '']) expect(isEventKey(typed)).toBe(false);
  });

  it('a junk event left in storage is not carried to the next page', () => {
    localStorage.setItem('scouting_center_event_key', '99999999');
    expect(readStoredCenterContext().eventKey).toBe('');
    expect(homeStartEvent('99999999', ['2026arc'])).toBe('2026arc');
    localStorage.removeItem('scouting_center_event_key');
  });
});

// Laws rather than examples, over every team number FRC can issue and every B-team letter.
describe('team keys', () => {
  const numbers = Array.from({ length: 99_999 }, (_, i) => i + 1);
  const letters = [...'abcdefghijklmnopqrstuvwxyz'];

  it('reads back every number it prints, however it was typed', () => {
    const broken = numbers.filter((number) => {
      const key = `frc${number}`;
      return ![`${number}`, key, `#${number}`, `Team ${number}`, ` FRC${number} `].every((typed) => parseTeamKey(typed) === key)
        || teamNumberText(key) !== `${number}` || teamNumberFromTeamKey(key) !== number || !isTeamKey(key);
    });
    expect(broken).toEqual([]);
  });

  it('keeps a B team apart from the team it shares a number with', () => {
    for (const number of [1, 100, 254, 9999, 99_999]) {
      for (const letter of letters) {
        const key = `frc${number}${letter}`;
        expect(parseTeamKey(teamNumberText(key))).toBe(key);
        expect(teamNumberFromTeamKey(key)).toBeNull();
        expect(compareTeamKeys(`frc${number}`, key)).toBeLessThan(0);
        expect(compareTeamKeys(key, `frc${number + 1}`)).toBeLessThan(0);
      }
    }
  });

  it('refuses what is not a team', () => {
    for (const typed of ['', 'frc', '123456', '25 4', '254bb', '2026arc', 'red']) expect(parseTeamKey(typed)).toBeNull();
  });
});

describe('cleaning keys', () => {
  it('changes nothing the second time', () => {
    for (const raw of [' FRC254 ', '2026ARC_QM 12', null, undefined, 0, 'x']) {
      const once = normalizeKey(raw);
      expect(normalizeKey(once)).toBe(once);
    }
    const match = normalizeMatchKey('QM 12', ' 2026ARC');
    expect(normalizeMatchKey(match, '2026other')).toBe(match);
    expect(eventKeyFromMatchKey(match)).toBe('2026arc');
  });

  it('keeps the first of each saved key and drops the rest', () => {
    expect(uniqueKeys(['FRC254', 'frc254', 'junk', null, 'frc100B'], isTeamKey)).toEqual(['frc254', 'frc100b']);
    expect(uniqueKeys('frc254', isTeamKey)).toEqual([]);
  });
});
