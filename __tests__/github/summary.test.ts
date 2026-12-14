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

import {afterEach, describe, expect, test, vi} from 'vitest';
import * as core from '@actions/core';

import {GitHubSummary} from '../../src/github/summary.js';

afterEach(() => {
  core.summary.emptyBuffer();
  vi.restoreAllMocks();
});

describe('writeBuildSummary', () => {
  const message = 'unknown instruction: </code> & "`café`" \'🚀\'\t';
  const encoded = 'unknown instruction: &#x3C;/code&#x3E; &#x26; &#x22;&#x60;caf&#xE9;&#x60;&#x22; &#x27;&#x1F680;&#x27;&#x9;';
  test.each([
    {name: 'single line', error: message, encodedError: encoded, collapsed: false},
    {name: 'long message', error: Array(11).fill(message).join('\n'), encodedError: Array(11).fill(encoded).join('\n'), collapsed: true},
    {name: 'control characters and lone surrogate', error: '\0\r\x7F\x80\x81\uD800', encodedError: '\0\r&#x7F;\x80&#x81;&#xD800;', collapsed: false}
  ])('escapes a build error with $name', async ({error, encodedError, collapsed}) => {
    const write = vi.spyOn(core.summary, 'write').mockResolvedValue(core.summary);

    await GitHubSummary.writeBuildSummary({
      exportRes: {
        dockerbuildFilename: 'build.dockerbuild',
        dockerbuildSize: 0,
        builderName: 'builder',
        nodeName: 'node',
        refs: ['buildref'],
        summaries: {
          buildref: {
            name: 'build',
            status: 'failed',
            duration: '1s',
            numCachedSteps: 0,
            numTotalSteps: 1,
            numCompletedSteps: 0,
            error
          }
        }
      }
    });

    expect(write).toHaveBeenCalledOnce();
    expect(core.summary.stringify()).toContain(`<pre lang="text"><code>${encodedError}</code></pre>`);
    expect(core.summary.stringify().includes('<details><summary><strong>Error</strong></summary>')).toBe(collapsed);
  });
});
