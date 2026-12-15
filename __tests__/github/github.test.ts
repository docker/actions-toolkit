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

import {describe, expect, vi, it, beforeEach, afterEach, test} from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as core from '@actions/core';
import * as httpm from '@actions/http-client';
import {Readable} from 'stream';

import {GitHub} from '../../src/github/github.js';
import {GitHubRepo} from '../../src/types/github/github.js';

import repoFixture from '../.fixtures/github-repo.json' with {type: 'json'};

const fixturesDir = path.join(__dirname, '..', '.fixtures');
let httpGetSpy: {mockRestore: () => void} | undefined;

vi.mock('@actions/core', async () => {
  const actual = await vi.importActual<typeof import('@actions/core')>('@actions/core');
  return {
    ...actual,
    info: vi.fn()
  };
});

describe('repoData', () => {
  it('returns GitHub repo data', async () => {
    vi.spyOn(GitHub.prototype, 'repoData').mockImplementation((): Promise<GitHubRepo> => {
      return <Promise<GitHubRepo>>(repoFixture as unknown);
    });
    const github = new GitHub();
    expect((await github.repoData()).name).toEqual('Hello-World');
  });
});

describe('context', () => {
  it('returns repository name from payload', async () => {
    expect(GitHub.context.payload.repository?.name).toEqual('test-docker-action');
  });
  it('is repository private', async () => {
    expect(GitHub.context.payload.repository?.private).toEqual(true);
  });
});

describe('releases', () => {
  // prettier-ignore
  test.each([
    ['.github/buildx-lab-releases.json'],
    ['.github/buildx-releases.json'],
    ['.github/compose-lab-releases.json'],
    ['.github/compose-releases.json'],
    ['.github/docker-releases.json'],
    ['.github/regclient-releases.json'],
    ['.github/undock-releases.json'],
  ])('returns %o', async (path: string) => {
    const github = new GitHub();
    const releases = await github.releases('App', {
      owner: 'docker',
      repo: 'actions-toolkit',
      ref: 'main',
      path: path
    });
    expect(releases).toBeDefined();
    expect(Object.keys(releases).length).toBeGreaterThan(0);
  });
});

describe('releasesRaw', () => {
  afterEach(() => {
    vi.useRealTimers();
    httpGetSpy?.mockRestore();
    httpGetSpy = undefined;
  });

  it('retries transient request errors', async () => {
    vi.useFakeTimers();
    const getSpy = (httpGetSpy = vi
      .spyOn(httpm.HttpClient.prototype, 'get')
      .mockRejectedValueOnce(Object.assign(new Error('read ECONNRESET'), {code: 'ECONNRESET'}))
      .mockResolvedValueOnce(httpResponse(200, releaseJSON())));

    const releasesPromise = new GitHub().releasesRaw('Buildx', releaseOpts());
    await vi.runAllTimersAsync();

    await expect(releasesPromise).resolves.toEqual(releaseFixture());
    expect(getSpy).toHaveBeenCalledTimes(2);
  });

  it('retries transient body read errors', async () => {
    vi.useFakeTimers();
    const getSpy = (httpGetSpy = vi
      .spyOn(httpm.HttpClient.prototype, 'get')
      .mockResolvedValueOnce(httpResponseWithError(200, Object.assign(new Error('read ECONNRESET'), {code: 'ECONNRESET'})))
      .mockResolvedValueOnce(httpResponse(200, releaseJSON())));

    const releasesPromise = new GitHub().releasesRaw('Buildx', releaseOpts());
    await vi.runAllTimersAsync();

    await expect(releasesPromise).resolves.toEqual(releaseFixture());
    expect(getSpy).toHaveBeenCalledTimes(2);
  });

  it('retries retryable HTTP status codes', async () => {
    vi.useFakeTimers();
    const getSpy = (httpGetSpy = vi.spyOn(httpm.HttpClient.prototype, 'get').mockResolvedValueOnce(httpResponse(500, 'server error')).mockResolvedValueOnce(httpResponse(200, releaseJSON())));

    const releasesPromise = new GitHub().releasesRaw('Buildx', releaseOpts());
    await vi.runAllTimersAsync();

    await expect(releasesPromise).resolves.toEqual(releaseFixture());
    expect(getSpy).toHaveBeenCalledTimes(2);
  });

  it('waits one then three seconds before reporting the last release error', async () => {
    vi.useFakeTimers();
    const getSpy = (httpGetSpy = vi.spyOn(httpm.HttpClient.prototype, 'get').mockRejectedValue(new Error('socket hang up')));
    const start = Date.now();
    const releases = new GitHub().releasesRaw('Buildx', releaseOpts());
    await vi.advanceTimersByTimeAsync(999);
    expect(getSpy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(getSpy).toHaveBeenCalledTimes(2);
    await Promise.all([expect(releases).rejects.toThrow('socket hang up'), vi.runAllTimersAsync()]);
    expect(getSpy).toHaveBeenCalledTimes(3);
    expect(Date.now() - start).toBe(4000);
  });

  it('does not retry non-retryable HTTP status codes', async () => {
    const getSpy = (httpGetSpy = vi.spyOn(httpm.HttpClient.prototype, 'get').mockResolvedValueOnce(httpResponse(404, 'not found')));

    await expect(new GitHub().releasesRaw('Buildx', releaseOpts())).rejects.toThrow(
      'Failed to get Buildx releases from https://raw.githubusercontent.com/docker/actions-toolkit/main/.github/buildx-releases.json with status code 404: not found'
    );
    expect(getSpy).toHaveBeenCalledTimes(1);
  });
});

describe('serverURL', () => {
  const originalEnv = process.env;
  beforeEach(() => {
    vi.resetModules();
    process.env = {
      ...originalEnv,
      GITHUB_SERVER_URL: 'https://foo.github.com'
    };
  });
  afterEach(() => {
    process.env = originalEnv;
  });
  it('returns default', async () => {
    process.env.GITHUB_SERVER_URL = '';
    expect(GitHub.serverURL).toEqual('https://github.com');
  });
  it('returns from env', async () => {
    expect(GitHub.serverURL).toEqual('https://foo.github.com');
  });
});

function releaseOpts() {
  return {
    owner: 'docker',
    repo: 'actions-toolkit',
    ref: 'main',
    path: '.github/buildx-releases.json'
  };
}

function releaseFixture() {
  return {
    latest: {
      id: 1,
      tag_name: 'v0.30.0',
      html_url: 'https://github.com/docker/buildx/releases/tag/v0.30.0',
      assets: []
    }
  };
}

function releaseJSON(): string {
  return JSON.stringify(releaseFixture());
}

function httpResponse(statusCode: number, body: string): httpm.HttpClientResponse {
  const message = Readable.from([body]);
  return {
    message: Object.assign(message, {
      statusCode: statusCode,
      statusMessage: '',
      headers: {}
    })
  } as httpm.HttpClientResponse;
}

function httpResponseWithError(statusCode: number, error: Error): httpm.HttpClientResponse {
  const message = new Readable({
    read() {
      this.destroy(error);
    }
  });
  return {
    message: Object.assign(message, {
      statusCode: statusCode,
      statusMessage: '',
      headers: {}
    })
  } as httpm.HttpClientResponse;
}

describe('apiURL', () => {
  const originalEnv = process.env;
  beforeEach(() => {
    vi.resetModules();
    process.env = {
      ...originalEnv,
      GITHUB_API_URL: 'https://bar.github.com'
    };
  });
  afterEach(() => {
    process.env = originalEnv;
  });
  it('returns default', async () => {
    process.env.GITHUB_API_URL = '';
    expect(GitHub.apiURL).toEqual('https://api.github.com');
  });
  it('returns from env', async () => {
    expect(GitHub.apiURL).toEqual('https://bar.github.com');
  });
});

describe('repository', () => {
  it('returns GitHub repository', async () => {
    expect(GitHub.repository).toEqual('docker/actions-toolkit');
  });
});

describe('workflowRunURL', () => {
  it('returns 2188748038', async () => {
    expect(GitHub.workflowRunURL()).toEqual('https://github.com/docker/actions-toolkit/actions/runs/2188748038');
  });
  it('returns 2188748038 with attempts 2', async () => {
    expect(GitHub.workflowRunURL(true)).toEqual('https://github.com/docker/actions-toolkit/actions/runs/2188748038/attempts/2');
  });
});

describe('actionsRuntimeToken', () => {
  const originalEnv = process.env;
  beforeEach(() => {
    vi.resetModules();
    process.env = {
      ...originalEnv
    };
  });
  afterEach(() => {
    process.env = originalEnv;
  });
  it('empty', async () => {
    process.env.ACTIONS_RUNTIME_TOKEN = '';
    expect(GitHub.actionsRuntimeToken).toBeUndefined();
  });
  it('malformed', async () => {
    process.env.ACTIONS_RUNTIME_TOKEN = 'foo';
    expect(() => {
      // eslint-disable-next-line @typescript-eslint/no-unused-expressions
      GitHub.actionsRuntimeToken;
    }).toThrow();
  });
  it('fixture', async () => {
    process.env.ACTIONS_RUNTIME_TOKEN = fs.readFileSync(path.join(fixturesDir, 'runtimeToken.txt')).toString().trim();
    const runtimeToken = GitHub.actionsRuntimeToken;
    expect(runtimeToken?.ac).toEqual('[{"Scope":"refs/heads/master","Permission":3}]');
    expect(runtimeToken?.iss).toEqual('vstoken.actions.githubusercontent.com');
  });
});

describe('printUntrusted', () => {
  afterEach(() => {
    vi.mocked(core.info).mockReset();
  });

  test.each([
    {name: 'plain text', message: 'build metadata'},
    {name: 'empty text', message: ''},
    {name: 'workflow commands', message: 'commit message\n##[error]not a real error\n##[stop-commands]attacker-token\n::warning::not a real warning'},
    {name: 'JSON metadata', message: JSON.stringify({message: 'commit message\n##[error]not a real error'}, null, 2)}
  ])('prints $name unchanged with commands suspended', ({message}) => {
    GitHub.printUntrusted(message);
    const calls = vi.mocked(core.info).mock.calls;
    const token = calls[0][0].slice('::stop-commands::'.length);
    expect(token).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(calls).toEqual([[`::stop-commands::${token}`], [message], [`::${token}::`]]);
  });

  it('uses a new token for each call', () => {
    GitHub.printUntrusted('first');
    GitHub.printUntrusted('second');
    const calls = vi.mocked(core.info).mock.calls;
    expect(calls).toHaveLength(6);
    expect(calls[0][0]).not.toBe(calls[3][0]);
  });

  it('resumes commands and propagates the error if printing throws', () => {
    const error = new Error('log write failed');
    vi.mocked(core.info)
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw error;
      });

    expect(() => GitHub.printUntrusted('metadata')).toThrow(error);
    const calls = vi.mocked(core.info).mock.calls;
    const token = calls[0][0].slice('::stop-commands::'.length);
    expect(calls).toEqual([[`::stop-commands::${token}`], ['metadata'], [`::${token}::`]]);
  });
});

describe('printActionsRuntimeTokenACs', () => {
  const originalEnv = process.env;
  beforeEach(() => {
    vi.resetModules();
    process.env = {
      ...originalEnv
    };
  });
  afterEach(() => {
    process.env = originalEnv;
  });
  it('empty', async () => {
    process.env.ACTIONS_RUNTIME_TOKEN = '';
    await expect(GitHub.printActionsRuntimeTokenACs()).rejects.toThrow(new Error('ACTIONS_RUNTIME_TOKEN not set'));
  });
  it('malformed', async () => {
    process.env.ACTIONS_RUNTIME_TOKEN = 'foo';
    await expect(GitHub.printActionsRuntimeTokenACs()).rejects.toThrow(new Error('Cannot parse GitHub Actions Runtime Token: Invalid token specified: missing part #2'));
  });
  it('reports when the token has no ac claim', async () => {
    const payload = Buffer.from(JSON.stringify({})).toString('base64url');
    process.env.ACTIONS_RUNTIME_TOKEN = `eyJhbGciOiJub25lIn0.${payload}.`;
    await GitHub.printActionsRuntimeTokenACs();
    expect(core.info).toHaveBeenCalledExactlyOnceWith('No access controls listed in the runtime token');
  });
  it('rejects an empty ac claim', async () => {
    const payload = Buffer.from(JSON.stringify({ac: ''})).toString('base64url');
    process.env.ACTIONS_RUNTIME_TOKEN = `eyJhbGciOiJub25lIn0.${payload}.`;
    await expect(GitHub.printActionsRuntimeTokenACs()).rejects.toThrow('Cannot parse GitHub Actions Runtime Token ACs');
  });
  it('refs/heads/master', async () => {
    const infoSpy = vi.mocked(core.info);
    process.env.ACTIONS_RUNTIME_TOKEN = fs.readFileSync(path.join(fixturesDir, 'runtimeToken.txt')).toString().trim();
    await GitHub.printActionsRuntimeTokenACs();
    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(infoSpy).toHaveBeenCalledWith(`refs/heads/master: read/write`);
  });
});
