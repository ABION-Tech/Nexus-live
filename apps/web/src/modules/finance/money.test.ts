import { describe, expect, it } from 'vitest';
import { naira, nairaOrBlank, parseNaira, todayIso } from './money';

describe('finance money helpers', () => {
  it('formats kobo as naira', () => {
    expect(naira(12_345_678)).toBe('₦123,456.78');
    expect(naira(-2_000_000)).toBe('−₦20,000.00');
    expect(naira(0)).toBe('₦0.00');
    expect(nairaOrBlank(0)).toBe('');
  });

  it('parses what people type into whole kobo', () => {
    expect(parseNaira('1,234.5')).toBe(123_450);
    expect(parseNaira('₦ 100000')).toBe(10_000_000);
    expect(parseNaira('0.07')).toBe(7);
    expect(parseNaira('')).toBe(0);
    expect(parseNaira('12.345')).toBeNull();
    expect(parseNaira('-5')).toBeNull();
    expect(parseNaira('ten')).toBeNull();
  });

  it("today is Lagos's date, not UTC's", () => {
    expect(todayIso(new Date('2026-11-23T23:30:00Z'))).toBe('2026-11-24');
  });
});
