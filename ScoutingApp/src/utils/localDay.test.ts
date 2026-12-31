import { describe, expect, it } from 'vitest';
import { formatClock } from './formatTime';
import { localDayFromToken, localDayStart, localDayToken, shiftLocalDay } from './localDay';

describe('local days', () => {
  it('goes from a day to its token and back, for every day of four years', () => {
    let day = localDayStart(new Date(2026, 0, 1, 13, 5).getTime());
    let previous = '';
    for (let i = 0; i < 1461; i += 1) {
      const token = localDayToken(day);
      expect(localDayFromToken(token)).toBe(day);
      expect(localDayStart(day)).toBe(day);
      expect(token > previous).toBe(true);
      expect(shiftLocalDay(shiftLocalDay(day, 1), -1)).toBe(day);
      expect(shiftLocalDay(day + 12 * 3_600_000, 0)).toBe(day);
      previous = token;
      day = shiftLocalDay(day, 1);
    }
    expect(localDayToken(day)).toBe('2030-01-01');
  });

  it('has no day for something that is not a date', () => {
    for (const bad of ['', null, undefined, '2026', '2026-3-4', '2026-03-14T00:00']) expect(localDayFromToken(bad)).toBeNull();
  });
});

describe('formatClock', () => {
  it('adds back up to the seconds it was given', () => {
    for (let sec = 0; sec < 8000; sec += 1) {
      const [minutes, seconds] = formatClock(sec, 2).split(':');
      expect(Number(minutes) * 60 + Number(seconds)).toBe(sec);
      expect(seconds).toHaveLength(2);
    }
    expect(formatClock(-3)).toBe('0:00');
  });
});
