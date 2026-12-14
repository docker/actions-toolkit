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
import {createHash} from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import * as tc from '@actions/tool-cache';

import {Cache} from '../../src/cache.js';
import {GitHub} from '../../src/github/github.js';
import {Install} from '../../src/lima/install.js';

const releases = JSON.parse(fs.readFileSync(new URL('../../.github/lima-releases.json', import.meta.url), 'utf8'));

vi.mock('@actions/tool-cache', async importOriginal => ({
  ...(await importOriginal<typeof tc>()),
  downloadTool: vi.fn()
}));

describe('Lima release archives', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lima-test-'));
    vi.spyOn(os, 'platform').mockReturnValue('darwin');
    vi.spyOn(GitHub.prototype, 'releases').mockResolvedValue(releases);
    vi.spyOn(os, 'homedir').mockReturnValue(tmp);
    vi.spyOn(Cache.prototype, 'find').mockResolvedValue('');
    vi.spyOn(Cache.prototype, 'save').mockImplementation(async file => file);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(tc.downloadTool).mockReset();
    fs.rmSync(tmp, {recursive: true, force: true});
  });

  it.each([
    ['darwin', 'x64', 'Darwin-x86_64.tar.gz'],
    ['darwin', 'arm64', 'Darwin-arm64.tar.gz'],
    ['linux', 'x64', 'Linux-x86_64.tar.gz'],
    ['linux', 'arm64', 'Linux-aarch64.tar.gz'],
    ['win32', 'x64', 'Windows-AMD64.zip'],
    ['win32', 'arm64', 'Windows-ARM64.zip']
  ] as const)('verifies the %s/%s release before caching it', async (platform, arch, suffix) => {
    vi.spyOn(os, 'platform').mockReturnValue(platform);
    vi.spyOn(os, 'arch').mockReturnValue(arch);
    const filename = `lima-2.3.1-${suffix}`;
    const archive = path.join(tmp, filename);
    const sums = path.join(tmp, 'SHA256SUMS');
    fs.writeFileSync(archive, 'release archive');
    const digest = createHash('sha256').update('release archive').digest('hex');
    fs.writeFileSync(sums, `${digest}  ${filename}\n`);
    vi.mocked(tc.downloadTool).mockResolvedValueOnce(sums).mockResolvedValueOnce(archive);

    await expect(new Install().download('v2.3.1', true)).resolves.toBe(archive);
    expect(tc.downloadTool).toHaveBeenLastCalledWith(`https://github.com/lima-vm/lima/releases/download/v2.3.1/${filename}`);
    expect(Cache.prototype.save).toHaveBeenCalledWith(archive);
  });

  it('installs the full archive and adds its bin directory to PATH', async () => {
    const prefix = path.join(tmp, 'fixture');
    const archive = path.join(tmp, 'lima.tar.gz');
    fs.mkdirSync(path.join(prefix, 'bin'), {recursive: true});
    fs.mkdirSync(path.join(prefix, 'share', 'lima'), {recursive: true});
    fs.writeFileSync(path.join(prefix, 'bin', 'limactl'), 'limactl');
    fs.writeFileSync(path.join(prefix, 'share', 'lima', 'guestagent'), 'guest agent');
    execFileSync('tar', ['czf', archive, '-C', prefix, 'bin', 'share']);
    const previousPath = process.env.PATH;
    try {
      const limactl = await new Install().install(archive, path.join(tmp, 'destination'));
      const bin = path.dirname(limactl);
      expect(fs.readFileSync(limactl, 'utf8')).toBe('limactl');
      expect(fs.readFileSync(path.join(bin, '..', 'share', 'lima', 'guestagent'), 'utf8')).toBe('guest agent');
      expect(process.env.PATH?.split(path.delimiter)[0]).toBe(bin);
    } finally {
      process.env.PATH = previousPath;
    }
  });

  it('rejects unknown releases', async () => {
    await expect(Install.getRelease(await Install.getDownloadVersion('unknown'))).rejects.toThrow('Cannot find Lima release unknown');
  });

  it.each(['2.3.1', 'v2.3.1', '2.3.0-rc.0'])('resolves release %s', async version => {
    const tag = version.startsWith('v') ? version : `v${version}`;
    await expect(Install.getRelease(await Install.getDownloadVersion(version))).resolves.toEqual(releases[tag]);
  });

  it('rejects a platform without a published asset', async () => {
    vi.spyOn(os, 'arch').mockReturnValue('ppc64');
    await expect(new Install().download('v2.3.1')).rejects.toThrow('no release archive for darwin/ppc64');
    expect(tc.downloadTool).not.toHaveBeenCalled();
  });

  it.each(['corrupt', 'missing'])('replaces a %s cached archive with a verified download', async state => {
    vi.spyOn(os, 'arch').mockReturnValue('arm64');
    const archive = path.join(tmp, 'fresh');
    const sums = path.join(tmp, 'SHA256SUMS');
    fs.writeFileSync(archive, 'fresh');
    fs.writeFileSync(sums, `${createHash('sha256').update('fresh').digest('hex')}  lima-2.3.1-Darwin-arm64.tar.gz`);
    vi.mocked(Cache.prototype.find).mockResolvedValue(state === 'corrupt' ? sums : path.join(tmp, 'missing'));
    vi.mocked(tc.downloadTool).mockResolvedValueOnce(sums).mockResolvedValueOnce(archive);
    await expect(new Install().download('v2.3.1')).resolves.toBe(archive);
    expect(Cache.prototype.save).toHaveBeenCalledWith(archive);
  });

  it('rejects a corrupt archive before caching it', async () => {
    vi.spyOn(os, 'arch').mockReturnValue('arm64');
    const sums = path.join(tmp, 'SHA256SUMS');
    fs.writeFileSync(sums, `${'0'.repeat(64)}  lima-2.3.1-Darwin-arm64.tar.gz\n`);
    vi.mocked(tc.downloadTool).mockResolvedValue(sums);
    await expect(new Install().download('v2.3.1')).rejects.toThrow('checksum mismatch');
    expect(Cache.prototype.save).not.toHaveBeenCalled();
  });

  it('propagates read errors on a fresh download before caching it', async () => {
    vi.spyOn(os, 'arch').mockReturnValue('arm64');
    const sums = path.join(tmp, 'SHA256SUMS');
    fs.writeFileSync(sums, `${'0'.repeat(64)}  lima-2.3.1-Darwin-arm64.tar.gz\n`);
    vi.mocked(tc.downloadTool).mockResolvedValueOnce(sums).mockResolvedValueOnce(path.join(tmp, 'missing'));
    await expect(new Install().download('v2.3.1')).rejects.toMatchObject({code: 'ENOENT'});
    expect(Cache.prototype.save).not.toHaveBeenCalled();
  });

  it('restores the resolved latest release without downloading it again', async () => {
    vi.spyOn(os, 'arch').mockReturnValue('x64');
    vi.mocked(GitHub.prototype.releases).mockResolvedValue({latest: releases['v2.3.1']});
    const archive = path.join(tmp, 'restored');
    const sums = path.join(tmp, 'SHA256SUMS');
    const contents = Buffer.alloc(256 * 1024, 'verified');
    fs.writeFileSync(archive, contents);
    fs.writeFileSync(sums, `${createHash('sha256').update(contents).digest('hex')}  lima-2.3.1-Darwin-x86_64.tar.gz`);
    vi.mocked(tc.downloadTool).mockResolvedValueOnce(sums);
    vi.mocked(Cache.prototype.find).mockResolvedValue(archive);
    await expect(new Install().download('latest')).resolves.toBe(archive);
    expect(tc.downloadTool).toHaveBeenCalledTimes(1);
    expect(tc.downloadTool).toHaveBeenCalledWith('https://github.com/lima-vm/lima/releases/download/v2.3.1/SHA256SUMS');
  });
});
