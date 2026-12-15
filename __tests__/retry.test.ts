/**
 * Copyright 2026 actions-toolkit authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {retry} from '../src/retry.js';

describe('retry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the first successful result without scheduling a retry', async () => {
    const delay = vi.fn(() => 100);
    await expect(retry(async () => 42, {maxAttempts: 1, delay})).resolves.toBe(42);
    expect(delay).not.toHaveBeenCalled();
  });

  it('returns the result after waiting for each scheduled retry', async () => {
    const first = new Error('first');
    const second = new Error('second');
    const fn = vi.fn().mockRejectedValueOnce(first).mockRejectedValueOnce(second).mockResolvedValue('done');
    const onRetry = vi.fn();
    const result = retry(fn, {maxAttempts: 3, delay: attempt => [1000, 3000][attempt - 1], onRetry});

    await vi.advanceTimersByTimeAsync(999);
    expect(fn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(fn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe('done');
    expect(onRetry.mock.calls).toEqual([
      [first, 1],
      [second, 2]
    ]);
  });

  it('stops immediately on a permanent failure even after a retry', async () => {
    const permanent = new Error('denied');
    const fn = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockRejectedValue(permanent);
    const onRetry = vi.fn();
    const result = retry(fn, {maxAttempts: 3, delay: () => 100, shouldRetry: error => error !== permanent, onRetry});
    await Promise.all([expect(result).rejects.toBe(permanent), vi.runAllTimersAsync()]);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('reports the last failure by default without a final delay', async () => {
    const last = new Error('last');
    const fn = vi.fn().mockRejectedValueOnce(new Error('first')).mockRejectedValue(last);
    const delay = vi.fn(() => 100);
    const result = retry(fn, {maxAttempts: 2, delay});
    await Promise.all([expect(result).rejects.toBe(last), vi.runAllTimersAsync()]);
    expect(delay).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('can report the latest instance of the most frequent error message', async () => {
    const repeated = new Error('timeout');
    const fn = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(repeated).mockRejectedValue(new Error('other'));
    const result = retry(fn, {maxAttempts: 3, delay: () => 100, errorMode: 'mostFrequent'});
    await Promise.all([expect(result).rejects.toBe(repeated), vi.runAllTimersAsync()]);
  });

  it.each([0, -1, 1.5, Infinity, NaN])('rejects invalid maxAttempts %s before calling the operation', async maxAttempts => {
    const fn = vi.fn();
    await expect(retry(fn, {maxAttempts, delay: () => 100})).rejects.toThrow(RangeError);
    expect(fn).not.toHaveBeenCalled();
  });
});
