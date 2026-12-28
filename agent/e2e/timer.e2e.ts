import { expect, test } from '@playwright/test';
import { closesIn } from '../apps/web/components/terminal/view';

const M = 60_000, H = 60 * M;
test('the candle timer counts down to the close and disappears when the market rests', () => {
  expect(closesIn(0, '15m', 10 * M + 28_000)).toBe('04:32');
  expect(closesIn(0, '1h', 0)).toBe('1:00:00');
  expect(closesIn(0, '4h', 55 * M + 28_000)).toBe('3:04:32');
  expect(closesIn(0, '1d', H / 2)).toBe('23:30:00');
  expect(closesIn(0, '15m', 15 * M + 2000)).toBe('00:00');
  expect(closesIn(0, '15m', 15 * M + 9000)).toBeNull();
});
