export { formatKes, formatNumber, displayPhone } from '@shared/money.js';

const OFFSET_MIN = 180; // Nairobi, UTC+3, no daylight saving

function local(ms: number) {
  return new Date(ms + OFFSET_MIN * 60_000);
}
const pad = (n: number) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function formatTime(ms: number): string {
  const d = local(ms);
  const h = d.getUTCHours();
  return `${h % 12 || 12}:${pad(d.getUTCMinutes())} ${h >= 12 ? 'PM' : 'AM'}`;
}
export function dayOf(ms: number): string {
  return local(ms).toISOString().slice(0, 10);
}
export function formatDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
export function formatDateTime(ms: number, now = Date.now()): string {
  const today = dayOf(now);
  const day = dayOf(ms);
  if (day === today) return `Today ${formatTime(ms)}`;
  if (day === dayOf(now - 86_400_000)) return `Yesterday ${formatTime(ms)}`;
  const d = local(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}, ${formatTime(ms)}`;
}
export function timeAgo(ms: number, now = Date.now()): string {
  const m = Math.max(0, Math.round((now - ms) / 60_000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}
