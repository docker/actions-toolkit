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

export interface RetryOpts {
  maxAttempts: number; // Total number of attempts, including the initial call
  delay: (attempt: number) => number; // Delay in milliseconds after a failed attempt, starting at attempt 1
  shouldRetry?: (error: Error) => boolean;
  onRetry?: (error: Error, attempt: number) => void;
  errorMode?: 'last' | 'mostFrequent'; // Defaults to the last error. Frequency is by message, with the latest winning ties
}

export async function retry<T>(fn: () => Promise<T>, opts: RetryOpts): Promise<T> {
  const {maxAttempts, delay, shouldRetry, onRetry, errorMode} = opts;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError('maxAttempts must be a positive integer');
  }

  const counts = errorMode === 'mostFrequent' ? new Map<string, number>() : undefined;
  let mainError: Error | undefined;
  let maxCount = 0;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      if (shouldRetry && !shouldRetry(error)) {
        throw error;
      }
      if (counts) {
        const count = (counts.get(error.message) ?? 0) + 1;
        counts.set(error.message, count);
        if (count >= maxCount) {
          mainError = error;
          maxCount = count;
        }
      }
      if (attempt === maxAttempts) {
        throw mainError ?? error;
      }
      onRetry?.(error, attempt);
      await new Promise(resolve => setTimeout(resolve, delay(attempt)));
    }
  }
}
