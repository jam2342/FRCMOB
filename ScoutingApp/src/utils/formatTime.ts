// One way to write a time: "7:59 AM", and "Apr 30, 7:59 AM" when the day matters. The app had
// four ("07:59 AM", "~7:59 AM", and two full date-times with seconds).
export function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function formatDayTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// A running clock: "2:05", or "02:05" where the width has to hold still.
export function formatClock(seconds: number, minuteDigits = 1): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(whole / 60)).padStart(minuteDigits, '0')}:${String(whole % 60).padStart(2, '0')}`;
}
