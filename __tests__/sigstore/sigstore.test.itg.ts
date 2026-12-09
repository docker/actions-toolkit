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

import {beforeAll, describe, expect, it, test} from 'vitest';
import fs from 'fs';
import os from 'os';
import * as path from 'path';
import * as semver from 'semver';

import {Buildx} from '../../src/buildx/buildx.js';
import {Build} from '../../src/buildx/build.js';
import {Cosign} from '../../src/cosign/cosign.js';
import {Install as CosignInstall} from '../../src/cosign/install.js';
import {Docker} from '../../src/docker/docker.js';
import {Exec} from '../../src/exec.js';
import {OCI} from '../../src/oci/oci.js';
import {Sigstore} from '../../src/sigstore/sigstore.js';

const fixturesDir = path.join(__dirname, '..', '.fixtures');

const runTest = process.env.GITHUB_ACTIONS && process.env.GITHUB_ACTIONS === 'true' && process.env.ImageOS && process.env.ImageOS.startsWith('ubuntu');

const maybe = runTest ? describe : describe.skip;
const maybeIdToken = runTest && process.env.ACTIONS_ID_TOKEN_REQUEST_URL ? describe : describe.skip;

const imageName = 'ghcr.io/docker/actions-toolkit-test';
// renovate: datasource=github-releases depName=sigstore/cosign
const currentCosignVersion = 'v3.1.6';
const signingCosignVersions = ['v3.0.2', 'v3.0.6', currentCosignVersion] as const;
const signingCases = signingCosignVersions.flatMap(cosignVersion => {
  const cases = [{cosignVersion, rekorV2: false, noTransparencyLog: false}];
  if (semver.satisfies(cosignVersion, '>=3.1.1')) {
    cases.push({cosignVersion, rekorV2: true, noTransparencyLog: false});
  }
  if (cosignVersion === currentCosignVersion) {
    cases.push({cosignVersion, rekorV2: false, noTransparencyLog: true});
  }
  return cases;
});
const installedCosign = new Map<string, Promise<string>>();

async function installCosign(version: string): Promise<string> {
  let installedPath = installedCosign.get(version);
  if (!installedPath) {
    installedPath = (async () => {
      const cosignInstall = new CosignInstall();
      const cosignBinPath = await cosignInstall.download({
        version
      });
      const installDir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), `sigstore-cosign-${version.replace(/[^a-zA-Z0-9]+/g, '-')}-`));
      return await cosignInstall.install(cosignBinPath, installDir);
    })();
    installedCosign.set(version, installedPath);
  }
  return await installedPath;
}

for (const {cosignVersion, rekorV2, noTransparencyLog} of signingCases) {
  maybeIdToken(`signAttestationManifests with cosign ${cosignVersion}${rekorV2 ? ' and Rekor v2' : ''}${noTransparencyLog ? ' without Rekor' : ''}`, () => {
    let sigstore: Sigstore;

    beforeAll(async () => {
      sigstore = new Sigstore({
        cosign: new Cosign({
          binPath: await installCosign(cosignVersion)
        })
      });
    }, 100000);

    it('build, sign and verify', async () => {
      const buildx = new Buildx();
      const build = new Build({buildx: buildx});
      const versionTag = `${cosignVersion.replace(/^v/, '').replace(/\./g, '-')}${rekorV2 ? '-rekor-v2' : ''}${noTransparencyLog ? '-no-rekor' : ''}`;

      await expect(
        (async () => {
          await Docker.getExecOutput(['login', '--password-stdin', '--username', process.env.GITHUB_REPOSITORY_OWNER || 'docker', 'ghcr.io'], {
            input: Buffer.from(process.env.GITHUB_TOKEN || '')
          });
        })()
      ).resolves.not.toThrow();

      await expect(
        (async () => {
          // prettier-ignore
          const buildCmd = await buildx.getCommand([
            '--builder', process.env.CTN_BUILDER_NAME ?? 'default',
            'build',
            '-f', path.join(fixturesDir, 'hello.Dockerfile'),
            '--provenance=mode=max',
            '--tag', `${imageName}:sigstore-itg-cosign-${versionTag}`,
            '--platform', 'linux/amd64,linux/arm64',
            '--push',
            '--metadata-file', build.getMetadataFilePath(),
            fixturesDir
          ]);
          await Exec.exec(buildCmd.command, buildCmd.args);
        })()
      ).resolves.not.toThrow();

      const metadata = build.resolveMetadata();
      expect(metadata).toBeDefined();
      const buildDigest = build.resolveDigest(metadata);
      expect(buildDigest).toBeDefined();

      const signResults = await sigstore.signAttestationManifests({
        imageNames: [imageName],
        imageDigest: buildDigest!,
        rekorV2,
        noTransparencyLog,
        retryOnManifestUnknown: true
      });
      expect(Object.keys(signResults).length).toEqual(2);
      for (const res of Object.values(signResults)) {
        expect(res.tlogID !== undefined).toBe(!noTransparencyLog);
      }

      const verifyResults = await sigstore.verifySignedManifests(signResults, {
        certificateIdentityRegexp: `^https://github.com/docker/actions-toolkit/.github/workflows/test.yml.*$`,
        retryOnManifestUnknown: true
      });
      expect(Object.keys(verifyResults).length).toEqual(2);
      for (const res of Object.values(verifyResults)) {
        expect(res.cosignArgs.includes('--use-signed-timestamps')).toBe(noTransparencyLog);
        expect(res.cosignArgs.includes('--insecure-ignore-tlog')).toBe(noTransparencyLog);
      }
    }, 200000);
  });
}

maybe('verifyImageAttestations', () => {
  let sigstore: Sigstore;

  beforeAll(async () => {
    sigstore = new Sigstore({
      cosign: new Cosign({
        binPath: await installCosign(currentCosignVersion)
      })
    });
  }, 100000);

  test.each([
    ['moby/buildkit:master@sha256:84014da3581b2ff2c14cb4f60029cf9caa272b79e58f2e89c651ea6966d7a505', `^https://github.com/docker/github-builder-experimental/.github/workflows/bake.yml.*$`],
    ['docker/dockerfile-upstream:master@sha256:3e8cd5ebf48acd1a1939649ad1c62ca44c029852b22493c16a9307b654334958', `^https://github.com/docker/github-builder-experimental/.github/workflows/bake.yml.*$`]
  ])(
    'given %p',
    async (image, certificateIdentityRegexp) => {
      const verifyResults = await sigstore.verifyImageAttestations(image, {
        certificateIdentityRegexp: certificateIdentityRegexp
      });
      expect(Object.keys(verifyResults).length).toBeGreaterThan(0);
      for (const [attestationRef, res] of Object.entries(verifyResults)) {
        expect(attestationRef).toBeDefined();
        expect(res.cosignArgs).toBeDefined();
        expect(res.signatureManifestDigest).toBeDefined();
      }
    },
    60000
  );

  it('default platform', async () => {
    const verifyResults = await sigstore.verifyImageAttestations('moby/buildkit:master@sha256:84014da3581b2ff2c14cb4f60029cf9caa272b79e58f2e89c651ea6966d7a505', {
      certificateIdentityRegexp: `^https://github.com/docker/github-builder-experimental/.github/workflows/bake.yml.*$`,
      platform: OCI.defaultPlatform()
    });
    expect(Object.keys(verifyResults).length).toEqual(1);
    for (const [attestationRef, res] of Object.entries(verifyResults)) {
      expect(attestationRef).toBeDefined();
      expect(res.cosignArgs).toBeDefined();
      expect(res.signatureManifestDigest).toBeDefined();
    }
  });
});

for (const {cosignVersion, rekorV2, noTransparencyLog} of signingCases) {
  maybeIdToken(`signProvenanceBlobs with cosign ${cosignVersion}${rekorV2 ? ' and Rekor v2' : ''}${noTransparencyLog ? ' without Rekor' : ''}`, () => {
    let sigstore: Sigstore;

    beforeAll(async () => {
      sigstore = new Sigstore({
        cosign: new Cosign({
          binPath: await installCosign(cosignVersion)
        })
      });
    }, 100000);

    it('single platform', async () => {
      const results = await sigstore.signProvenanceBlobs({
        localExportDir: path.join(fixturesDir, 'sigstore', 'single'),
        rekorV2,
        noTransparencyLog
      });
      expect(Object.keys(results).length).toEqual(1);
      const provenancePath = Object.keys(results)[0];
      expect(provenancePath).toEqual(path.join(fixturesDir, 'sigstore', 'single', 'provenance.json'));
      expect(fs.existsSync(results[provenancePath].bundlePath)).toBe(true);
      expect(results[provenancePath].payload).toBeDefined();
      expect(results[provenancePath].certificate).toBeDefined();
      expect(results[provenancePath].tlogID !== undefined).toBe(!noTransparencyLog);
      console.log(provenancePath, JSON.stringify(results[provenancePath].payload, null, 2));
    });

    it('multi-platform', async () => {
      const results = await sigstore.signProvenanceBlobs({
        localExportDir: path.join(fixturesDir, 'sigstore', 'multi'),
        rekorV2,
        noTransparencyLog
      });
      expect(Object.keys(results).length).toEqual(2);
      for (const [provenancePath, res] of Object.entries(results)) {
        expect(provenancePath).toMatch(/linux_(amd64|arm64)\/provenance.json/);
        expect(fs.existsSync(res.bundlePath)).toBe(true);
        expect(res.payload).toBeDefined();
        expect(res.certificate).toBeDefined();
        expect(res.tlogID !== undefined).toBe(!noTransparencyLog);
        console.log(provenancePath, JSON.stringify(res.payload, null, 2));
      }
    });
  });
}

maybeIdToken('verifySignedArtifacts', () => {
  let sigstore: Sigstore;

  beforeAll(async () => {
    sigstore = new Sigstore({
      cosign: new Cosign({
        binPath: await installCosign(currentCosignVersion)
      })
    });
  }, 100000);

  it.each([false, true])('sign and verify with noTransparencyLog=%s', async noTransparencyLog => {
    const signResults = await sigstore.signProvenanceBlobs({
      localExportDir: path.join(fixturesDir, 'sigstore', 'multi'),
      noTransparencyLog
    });
    expect(Object.keys(signResults).length).toEqual(2);
    for (const res of Object.values(signResults)) {
      expect(res.tlogID !== undefined).toBe(!noTransparencyLog);
    }

    const verifyResults = await sigstore.verifySignedArtifacts(signResults, {
      certificateIdentityRegexp: `^https://github.com/docker/actions-toolkit/.github/workflows/test.yml.*$`
    });
    expect(Object.keys(verifyResults).length).toEqual(2);
    for (const [artifactPath, res] of Object.entries(verifyResults)) {
      expect(fs.existsSync(artifactPath)).toBe(true);
      expect(res.bundlePath).toBeDefined();
      expect(res.cosignArgs).toBeDefined();
      expect(res.cosignArgs.includes('--use-signed-timestamps')).toBe(noTransparencyLog);
      expect(res.cosignArgs.includes('--insecure-ignore-tlog')).toBe(noTransparencyLog);
    }
  });
});
