const MIN = 60_000;

/** Local calendar day (YYYY-MM-DD) for an epoch-ms timestamp at a fixed UTC offset. */
export function dayKey(ms: number, offsetMinutes: number): string {
  return new Date(ms + offsetMinutes * MIN).toISOString().slice(0, 10);
}

/** [start, end) epoch-ms bounds of a local day. */
export function dayBounds(day: string, offsetMinutes: number): [number, number] {
  const start = Date.parse(`${day}T00:00:00Z`) - offsetMinutes * MIN;
  return [start, start + 24 * 60 * MIN];
}

export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function isDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** SQL expression for the local day of an epoch-ms column. Offset is a trusted integer constant. */
export function sqlDay(column: string, offsetMinutes: number): string {
  return `strftime('%Y-%m-%d', (${column} + ${Math.trunc(offsetMinutes) * MIN}) / 1000, 'unixepoch')`;
}

export function sqlHour(column: string, offsetMinutes: number): string {
  return `CAST(strftime('%H', (${column} + ${Math.trunc(offsetMinutes) * MIN}) / 1000, 'unixepoch') AS INTEGER)`;
}
