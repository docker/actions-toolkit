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
import * as core from '@actions/core';

import {Cosign} from '../../src/cosign/cosign.js';
import {Exec} from '../../src/exec.js';
import {Sigstore} from '../../src/sigstore/sigstore.js';
import {MEDIATYPE_EMPTY_JSON_V1} from '../../src/types/oci/mediatype.js';
import {ManifestUnknownError} from '../../src/types/sigstore/sigstore.js';

vi.mock('@actions/core', async () => ({
  ...(await vi.importActual<typeof import('@actions/core')>('@actions/core')),
  info: vi.fn()
}));

describe('verifyImageAttestation', () => {
  const cosign = new Cosign();
  const sigstore = new Sigstore({cosign});
  const opts = {certificateIdentityRegexp: 'example', retryOnManifestUnknown: true, retryLimit: 3};
  const missing = JSON.stringify({errors: [{code: 'MANIFEST_UNKNOWN', message: 'not found', detail: 'tag'}]});

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(cosign, 'isAvailable').mockResolvedValue(true);
    vi.spyOn(cosign, 'versionSatisfies').mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('returns the signature digest when the manifest becomes available', async () => {
    const stderr = JSON.stringify({manifests: [{artifactType: MEDIATYPE_EMPTY_JSON_V1, digest: 'sha256:abc'}]});
    const exec = vi.spyOn(Exec, 'getExecOutput').mockResolvedValueOnce({exitCode: 1, stdout: '', stderr: missing}).mockResolvedValueOnce({exitCode: 0, stdout: '', stderr});
    const result = sigstore.verifyImageAttestation('example:tag', opts);
    await vi.runAllTimersAsync();
    await expect(result).resolves.toMatchObject({signatureManifestDigest: 'sha256:abc'});
    expect(exec).toHaveBeenCalledTimes(2);
  });

  it('logs and waits only between attempts when the manifest stays unavailable', async () => {
    const exec = vi.spyOn(Exec, 'getExecOutput').mockResolvedValue({exitCode: 1, stdout: '', stderr: missing});
    const start = Date.now();
    const result = sigstore.verifyImageAttestation('example:tag', opts);
    await Promise.all([expect(result).rejects.toBeInstanceOf(ManifestUnknownError), vi.runAllTimersAsync()]);
    await expect(result).rejects.toMatchObject({
      message: 'Cosign verify command failed with errors:\n- [MANIFEST_UNKNOWN] not found : tag',
      details: '- [MANIFEST_UNKNOWN] not found : tag'
    });
    expect(exec).toHaveBeenCalledTimes(3);
    expect(Date.now() - start).toBe(300);
    expect(vi.mocked(core.info).mock.calls.slice(1)).toEqual([
      ['Cosign verify command failed with MANIFEST_UNKNOWN, retrying attempt 1/3...\n- [MANIFEST_UNKNOWN] not found : tag'],
      ['Cosign verify command failed with MANIFEST_UNKNOWN, retrying attempt 2/3...\n- [MANIFEST_UNKNOWN] not found : tag']
    ]);
  });

  it.each([
    {retryOnManifestUnknown: false, stderr: missing, expected: `Cosign verify command failed with: ${missing}`},
    {retryOnManifestUnknown: true, stderr: 'MANIFEST_UNKNOWN', expected: 'Cosign verify command failed with: MANIFEST_UNKNOWN'},
    {retryOnManifestUnknown: true, stderr: JSON.stringify({errors: [{code: 'DENIED', message: 'MANIFEST_UNKNOWN', detail: 'tag'}]}), expected: '[DENIED] MANIFEST_UNKNOWN : tag'}
  ])('does not retry $stderr with retryOnManifestUnknown=$retryOnManifestUnknown', async ({retryOnManifestUnknown, stderr, expected}) => {
    const exec = vi.spyOn(Exec, 'getExecOutput').mockResolvedValue({exitCode: 1, stdout: '', stderr});
    const result = sigstore.verifyImageAttestation('example:tag', {...opts, retryOnManifestUnknown});
    await Promise.all([expect(result).rejects.toThrow(expected), vi.runAllTimersAsync()]);
    expect(exec).toHaveBeenCalledTimes(1);
  });
});
