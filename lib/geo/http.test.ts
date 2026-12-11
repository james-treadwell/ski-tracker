import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { throttle } from './http';

describe('throttle', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('releases callers at most `perSecond` per second, in order', async () => {
    const slot = throttle(5);
    const released: number[] = [];
    const start = Date.now();
    const all = Promise.all(Array.from({ length: 6 }, () => slot().then(() => released.push(Date.now() - start))));
    await vi.runAllTimersAsync();
    await all;
    expect(released).toEqual([0, 200, 400, 600, 800, 1000]);
  });

  it('does not delay a caller after a quiet spell', async () => {
    const slot = throttle(5);
    await slot();
    await vi.advanceTimersByTimeAsync(5000);
    const before = Date.now();
    await slot();
    expect(Date.now()).toBe(before);
  });
});
