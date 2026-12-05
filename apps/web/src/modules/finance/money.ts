// Session 63 — money on screen. The API speaks whole kobo; people type and
// read naira. Kept apart from the pages so it can be tested.
const FORMAT = new Intl.NumberFormat('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 12345678 → "₦123,456.78"; negatives as "−₦…". */
export function naira(kobo: number): string {
  const sign = kobo < 0 ? '−' : '';
  return `${sign}₦${FORMAT.format(Math.abs(kobo) / 100)}`;
}

/** Blank for zero, for debit / credit columns. */
export function nairaOrBlank(kobo: number): string {
  return kobo === 0 ? '' : naira(kobo);
}

/** "1,234.5" or "₦1234.50" → 123450 kobo. Blank → 0. Anything else
 * (letters, more than two decimals, negatives) → null. */
export function parseNaira(text: string): number | null {
  const t = text.replace(/[₦,\s]/g, '');
  if (t === '') return 0;
  if (!/^\d+(\.\d{0,2})?$/.test(t)) return null;
  const [whole, frac = ''] = t.split('.');
  const kobo = Number(whole) * 100 + Number((frac + '00').slice(0, 2));
  return Number.isSafeInteger(kobo) ? kobo : null;
}

/** Today in Lagos as YYYY-MM-DD. */
export function todayIso(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export const TYPE_LABEL: Record<string, string> = {
  asset: 'Assets',
  liability: 'Liabilities',
  equity: 'Equity',
  income: 'Income',
  expense: 'Expenses',
};
