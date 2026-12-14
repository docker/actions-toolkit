/**
 * Copyright 2025 actions-toolkit authors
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

import {vi} from 'vitest';
import os from 'os';

export const mockPlatform = (platform: NodeJS.Platform) => {
  return vi.spyOn(os, 'platform').mockImplementation(() => platform);
};

export const mockArch = (arch: string) => {
  return vi.spyOn(os, 'arch').mockReturnValue(arch as NodeJS.Architecture);
};

export const mockHomedir = (dir: string) => {
  return vi.spyOn(os, 'homedir').mockImplementation(() => dir);
};
