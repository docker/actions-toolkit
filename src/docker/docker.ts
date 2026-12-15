/**
 * Copyright 2023 actions-toolkit authors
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

import fs from 'fs';
import os from 'os';
import path from 'path';
import {stripVTControlCharacters} from 'util';
import * as core from '@actions/core';
import {ExecOptions, ExecOutput} from '@actions/exec';
import * as io from '@actions/io';

import {Context} from '../context.js';
import {Cache} from '../cache.js';
import {Exec} from '../exec.js';
import {retry} from '../retry.js';
import {Util} from '../util.js';

import {ConfigFile, ContextInfo} from '../types/docker/docker.js';

class PullError extends Error {}

export class Docker {
  static get configDir(): string {
    return process.env.DOCKER_CONFIG || path.join(os.homedir(), '.docker');
  }

  public static configFile(): ConfigFile | undefined {
    const f = path.join(Docker.configDir, 'config.json');
    if (!fs.existsSync(f)) {
      return undefined;
    }
    return <ConfigFile>JSON.parse(fs.readFileSync(f, {encoding: 'utf-8'}));
  }

  public static async isAvailable(): Promise<boolean> {
    return await io
      .which('docker', true)
      .then(res => {
        core.debug(`Docker.isAvailable ok: ${res}`);
        return true;
      })
      .catch(error => {
        core.debug(`Docker.isAvailable error: ${error}`);
        return false;
      });
  }

  public static async isDaemonRunning(): Promise<boolean> {
    try {
      await Docker.getExecOutput([`version`], {
        silent: true
      });
      return true;
    } catch {
      return false;
    }
  }

  public static async exec(args?: string[], options?: ExecOptions): Promise<number> {
    return Exec.exec('docker', args, Docker.execOptions(options));
  }

  public static async getExecOutput(args?: string[], options?: ExecOptions): Promise<ExecOutput> {
    return Exec.getExecOutput('docker', args, Docker.execOptions(options));
  }

  public static getErrorMessage(stderr: string): string {
    const lines = stripVTControlCharacters(stderr).split(/[\r\n]/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (line) {
        return line;
      }
    }
    return 'unknown error';
  }

  private static execOptions(options?: ExecOptions): ExecOptions {
    if (!options) {
      options = {};
    }
    if (!options.env) {
      options.env = Object.assign({}, process.env, {
        DOCKER_CONTENT_TRUST: 'false'
      }) as {
        [key: string]: string;
      };
    } else {
      options.env.DOCKER_CONTENT_TRUST = 'false';
    }
    return options;
  }

  public static async context(name?: string): Promise<string> {
    const args = ['context', 'inspect', '--format', '{{.Name}}'];
    if (name) {
      args.push(name);
    }
    return await Docker.getExecOutput(args, {
      ignoreReturnCode: true,
      silent: true
    }).then(res => {
      if (res.stderr.length > 0 && res.exitCode != 0) {
        throw new Error(res.stderr);
      }
      return res.stdout.trim();
    });
  }

  public static async contextInspect(name?: string): Promise<ContextInfo> {
    const args = ['context', 'inspect', '--format=json'];
    if (name) {
      args.push(name);
    }
    return await Docker.getExecOutput(args, {
      ignoreReturnCode: true,
      silent: true
    }).then(res => {
      if (res.stderr.length > 0 && res.exitCode != 0) {
        throw new Error(res.stderr.trim());
      }
      return (<Array<ContextInfo>>JSON.parse(res.stdout.trim()))[0];
    });
  }

  public static async printVersion(): Promise<void> {
    await Docker.exec(['version']);
  }

  public static async printInfo(): Promise<void> {
    await Docker.exec(['info']);
  }

  public static parseRepoTag(image: string): {repository: string; tag: string} {
    let sepPos: number;
    const digestPos = image.indexOf('@');
    const colonPos = image.lastIndexOf(':');
    if (digestPos >= 0) {
      // priority on digest
      sepPos = digestPos;
    } else if (colonPos >= 0) {
      sepPos = colonPos;
    } else {
      return {
        repository: image,
        tag: 'latest'
      };
    }
    const tag = image.slice(sepPos + 1);
    if (tag.indexOf('/') === -1) {
      return {
        repository: image.slice(0, sepPos),
        tag: tag
      };
    }
    return {
      repository: image,
      tag: 'latest'
    };
  }

  public static async pull(image: string, cache?: boolean, endpoint?: string): Promise<void> {
    const args: string[] = [];
    if (endpoint) {
      try {
        await Docker.contextInspect(endpoint);
        args.push('--context', endpoint);
      } catch {
        args.push('--host', endpoint);
      }
    }
    const parsedImage = Docker.parseRepoTag(image);
    const repoSanitized = parsedImage.repository.replace(/[^a-zA-Z0-9.]+/g, '--');
    const tagSanitized = parsedImage.tag.replace(/[^a-zA-Z0-9.]+/g, '--');

    const imageCache = new Cache({
      htcName: repoSanitized,
      htcVersion: tagSanitized,
      baseCacheDir: path.join(Docker.configDir, '.cache', 'images', repoSanitized),
      cacheFile: 'image.tar'
    });

    let cacheFoundPath: string | undefined;
    if (cache) {
      cacheFoundPath = await imageCache.find();
      if (cacheFoundPath) {
        core.info(`Image found from cache in ${cacheFoundPath}`);
        await Docker.getExecOutput([...args, 'load', '-i', cacheFoundPath], {
          ignoreReturnCode: true
        }).then(res => {
          if (res.stderr.length > 0 && res.exitCode != 0) {
            core.warning(`Failed to load image from cache: ${Docker.getErrorMessage(res.stderr)}`);
          }
        });
      }
    }

    let pulled = true;
    try {
      await Docker.pullWithRetry(image, args);
    } catch (e) {
      pulled = false;
      if (cacheFoundPath) {
        core.warning(`Failed to pull image, using one from cache: ${(e as Error).message}`);
      } else {
        throw e;
      }
    }

    if (cache && pulled) {
      const imageTarPath = path.join(Context.tmpDir(), `${Util.hash(image)}.tar`);
      await Docker.getExecOutput([...args, 'save', '-o', imageTarPath, image], {
        ignoreReturnCode: true
      }).then(async res => {
        if (res.stderr.length > 0 && res.exitCode != 0) {
          core.warning(`Failed to save image: ${Docker.getErrorMessage(res.stderr)}`);
        } else {
          const cachePath = await imageCache.save(imageTarPath);
          core.info(`Image cached to ${cachePath}`);
        }
      });
    }
  }

  private static async pullWithRetry(image: string, args: string[]): Promise<void> {
    const maxAttempts = 5;
    await retry(
      async () => {
        const result = await Docker.getExecOutput([...args, 'pull', image], {ignoreReturnCode: true});
        if (result.exitCode !== 0 && result.stderr) {
          throw new PullError(Docker.getErrorMessage(result.stderr));
        }
      },
      {
        maxAttempts,
        delay: attempt => Math.round(1000 * 2 ** (attempt - 1) * (1 + Math.random())),
        shouldRetry: error => !(error instanceof PullError) || Docker.isPullTransientError(error.message),
        errorMode: 'mostFrequent',
        onRetry: (error, attempt) => core.debug(`Docker pull failed, retrying (${attempt}/${maxAttempts})...\n${error}`)
      }
    );
  }

  private static isPullTransientError(err: string): boolean {
    return (
      /Client\.Timeout exceeded|TLS handshake timeout|i\/o timeout|context deadline exceeded|request canceled|connection reset by peer|connection refused|connection timed out|temporary failure|unexpected EOF|\bEOF\b|server misbehaving/i.test(
        err
      ) ||
      /\b(500|502|503|504)\b/.test(err) ||
      /\b(service unavailable|bad gateway|gateway timeout|internal server error)\b/i.test(err)
    );
  }
}
