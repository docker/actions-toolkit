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

import {execFileSync} from 'child_process';
import fs from 'fs';
import {expect, it, vi} from 'vitest';

import {GitHub} from '../../src/github/github.js';
import {Install} from '../../src/lima/install.js';

it('installs the published Lima distribution and runs limactl', async () => {
  // Exercise the index from this checkout, including changes under review.
  const releases = JSON.parse(fs.readFileSync(new URL('../../.github/lima-releases.json', import.meta.url), 'utf8'));
  vi.spyOn(GitHub.prototype, 'releases').mockResolvedValue(releases);
  try {
    const install = new Install();
    const limactl = await install.install(await install.download('latest', true));
    expect(execFileSync(limactl, ['--version'], {encoding: 'utf8'})).toContain(releases.latest.tag_name.slice(1));
  } finally {
    vi.restoreAllMocks();
  }
}, 120000);
