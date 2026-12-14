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

import {createHash} from 'crypto';
import {createReadStream} from 'fs';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import * as core from '@actions/core';
import * as tc from '@actions/tool-cache';
import * as semver from 'semver';
import * as util from 'util';

import {Cache} from '../cache.js';
import {Context} from '../context.js';
import {GitHub} from '../github/github.js';

import {GitHubRelease} from '../types/github/github.js';
import {DownloadVersion} from '../types/lima/lima.js';

export interface InstallOpts {
  githubToken?: string;
}

export class Install {
  private readonly githubToken: string | undefined;

  constructor(opts?: InstallOpts) {
    this.githubToken = opts?.githubToken || process.env.GITHUB_TOKEN;
  }

  public async download(v: string, ghaNoCache?: boolean): Promise<string> {
    const version = await Install.getDownloadVersion(v);
    const release = await Install.getRelease(version, this.githubToken);
    const vspec = this.vspec(release.tag_name);
    if (!semver.valid(vspec)) {
      throw new Error(`Invalid Lima version "${release.tag_name}".`);
    }

    const filename = this.filename(vspec);
    const downloadURL = util.format(version.downloadURL, vspec, filename);
    if (!release.assets.includes(downloadURL)) {
      throw new Error(`Lima ${vspec} has no release archive for ${os.platform()}/${os.arch()}`);
    }

    const cache = new Cache({
      htcName: 'lima-dl-archive',
      htcVersion: vspec,
      baseCacheDir: path.join(os.homedir(), '.bin', 'lima'),
      cacheFile: filename,
      ghaNoCache
    });

    const sums = await tc.downloadTool(util.format(version.downloadURL, vspec, 'SHA256SUMS'));
    const checksum = (await fs.readFile(sums, 'utf8'))
      .split(/\r?\n/)
      .map(line => /^([0-9a-f]{64})\s+\*?(?:\.\/)?(.+)$/.exec(line))
      .find(match => match?.[2] === filename);
    if (!checksum) {
      throw new Error(`Missing SHA-256 checksum for ${filename}`);
    }

    const cached = await cache.find();
    if (cached) {
      const digest = await Install.archiveDigest(cached).catch(() => undefined);
      if (digest === checksum[1]) {
        core.info(`Lima archive found in ${cached}`);
        return cached;
      }
      core.warning(`Cached Lima archive failed checksum verification; downloading ${filename} again`);
    }

    core.info(`Downloading ${downloadURL}`);
    const archive = await tc.downloadTool(downloadURL);
    const digest = await Install.archiveDigest(archive);
    if (digest !== checksum[1]) {
      throw new Error(`SHA-256 checksum mismatch for ${filename}`);
    }
    return await cache.save(archive);
  }

  public async install(archive: string, dest?: string): Promise<string> {
    dest = dest || Context.tmpDir();
    await fs.mkdir(dest, {recursive: true});
    const prefix = await fs.mkdtemp(path.join(dest, 'lima-'));
    if (os.platform() === 'win32') {
      await tc.extractZip(archive, prefix);
    } else {
      await tc.extractTar(archive, prefix);
    }
    const bin = path.join(prefix, 'bin');
    core.addPath(bin);
    return path.join(bin, os.platform() === 'win32' ? 'limactl.exe' : 'limactl');
  }

  private filename(version: string): string {
    const arch = os.arch();
    switch (os.platform()) {
      case 'darwin':
        return `lima-${version}-Darwin-${arch === 'x64' ? 'x86_64' : arch}.tar.gz`;
      case 'linux':
        return `lima-${version}-Linux-${arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : arch}.tar.gz`;
      case 'win32':
        return `lima-${version}-Windows-${arch === 'x64' ? 'AMD64' : arch.toUpperCase()}.zip`;
      default:
        throw new Error(`Unsupported Lima platform: ${os.platform()}`);
    }
  }

  private static async archiveDigest(archive: string): Promise<string> {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(archive)) {
      hash.update(chunk);
    }
    return hash.digest('hex');
  }

  private vspec(version: string): string {
    const v = version.replace(/^v+|v+$/g, '');
    core.info(`Use ${v} version spec cache key for ${version}`);
    return v;
  }

  public static async getDownloadVersion(v: string): Promise<DownloadVersion> {
    return {
      version: v,
      downloadURL: 'https://github.com/lima-vm/lima/releases/download/v%s/%s',
      contentOpts: {
        owner: 'docker',
        repo: 'actions-toolkit',
        ref: 'main',
        path: '.github/lima-releases.json'
      }
    };
  }

  public static async getRelease(version: DownloadVersion, githubToken?: string): Promise<GitHubRelease> {
    const github = new GitHub({token: githubToken});
    const releases = await github.releases('Lima', version.contentOpts);
    const release = releases[version.version] ?? releases[`v${version.version}`];
    if (!release) {
      throw new Error(`Cannot find Lima release ${version.version} in releases JSON`);
    }
    return release;
  }
}
