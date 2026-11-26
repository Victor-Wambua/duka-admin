/** Money is integer Kenya shillings everywhere. This only formats; it never does arithmetic. */
export function formatKes(amount: number): string {
  const sign = amount < 0 ? '-' : '';
  const digits = String(Math.abs(Math.trunc(amount)));
  return `${sign}KES ${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

export function formatNumber(n: number): string {
  return String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 254700000001 -> 0700 000 001 (display only). */
export function displayPhone(normalised: string | null | undefined): string {
  if (!normalised) return '';
  const m = /^254(\d{3})(\d{3})(\d{3})$/.exec(normalised);
  return m ? `0${m[1]} ${m[2]} ${m[3]}` : normalised;
}

/** Accepts 0700 000 001, +254700000001, 254700000001 and returns 254700000001, or null. */
export function normalisePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  const digits = input.replace(/[^\d]/g, '');
  if (/^0[17]\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  if (/^[17]\d{8}$/.test(digits)) return `254${digits}`;
  return null;
}

export function orderNumber(id: number): string {
  return `D-${String(id).padStart(4, '0')}`;
}
