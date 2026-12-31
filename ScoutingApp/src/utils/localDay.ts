// Calendar days in the viewer's own time zone. A day is its midnight in ms, or a "2026-03-14"
// token, the shape event dates and the date box use.
const pad = (value: number) => String(value).padStart(2, '0');

export function localDayStart(ms: number): number {
  return new Date(ms).setHours(0, 0, 0, 0);
}

export function shiftLocalDay(ms: number, days: number): number {
  const day = new Date(localDayStart(ms));
  day.setDate(day.getDate() + days);
  return localDayStart(day.getTime());
}

export function localDayToken(ms: number): string {
  const day = new Date(ms);
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

export function localDayFromToken(token: string | null | undefined): number | null {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec((token || '').trim());
  if (!parts) return null;
  const ms = new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])).getTime();
  return Number.isFinite(ms) ? ms : null;
}

// Event dates are calendar dates with no zone, so the calendar counts them in UTC.
export function utcDayToken(date: Date): string {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function utcMonthToken(date: Date): string {
  return utcDayToken(date).slice(0, 7);
}
