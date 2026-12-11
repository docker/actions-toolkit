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

import {beforeAll, describe, test, expect, vi} from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {Install, InstallSource, InstallSourceArchive, InstallSourceImage} from '../../src/docker/install.js';
import {Docker} from '../../src/docker/docker.js';
import {Install as RegclientInstall} from '../../src/regclient/install.js';
import {Install as UndockInstall} from '../../src/undock/install.js';
import {Exec} from '../../src/exec.js';

const tmpDir = () => fs.mkdtempSync(path.join(process.env.TEMP || os.tmpdir(), 'docker-install-itg-'));
const installTimeout = (os.platform() === 'darwin' ? 90 : 30) * 60 * 1000;

// renovate: datasource=github-releases depName=crazy-max/undock
const undockVersion = 'v0.15.0';
// renovate: datasource=github-releases depName=regclient/regclient
const regclientVersion = 'v0.12.0';

beforeAll(async () => {
  const undockInstall = new UndockInstall();
  const undockBinPath = await undockInstall.download(undockVersion, true);
  await undockInstall.install(undockBinPath);

  const regclientInstall = new RegclientInstall();
  const regclientBinPath = await regclientInstall.download(regclientVersion, true);
  await regclientInstall.install(regclientBinPath);
}, 100000);

describe('root', () => {
  // prettier-ignore
  test.each(getSources(true))(
    'install docker %s', async (source) => {
      await ensureNoSystemContainerd();
      const install = new Install({
        source: source,
        runDir: tmpDir(),
        contextName: 'foo',
        daemonConfig: JSON.stringify({
          debug: true,
          labels: ['actions-toolkit=config-loaded'],
          // Windows archives do not configure the containerd runtime.
          features: {'containerd-snapshotter': os.platform() !== 'win32'}
        })
      });
      await expect(
        tryInstall(install, async () => {
          const out = await Docker.getExecOutput(['info', '-f', '{{json .Labels}}']);
          expect(out.exitCode).toBe(0);
          expect(JSON.parse(out.stdout)).toContain('actions-toolkit=config-loaded');
        })
      ).resolves.not.toThrow();
    }, installTimeout);
});

describe.skipIf(os.platform() !== 'darwin')('vz', () => {
  test('starts Docker with a writable host mount', async () => {
    fs.mkdirSync('/tmp/lima', {recursive: true});
    const mountDir = fs.mkdtempSync('/tmp/lima/docker-install-mount-');
    const marker = path.join(mountDir, 'marker');
    fs.writeFileSync(marker, 'host mount works');
    const install = new Install({source: getSources(false)[0], runDir: tmpDir(), contextName: 'foo'});
    vi.stubEnv('LIMA_START_ARGS', '--vm-type=vz --mount-type=virtiofs');
    try {
      await tryInstall(install, async () => {
        const vm = await Exec.getExecOutput('limactl', ['list', 'docker-actions-toolkit', '--format', '{{.VMType}}']);
        expect(vm.stdout.trim()).toBe('vz');
        const mounted = await Exec.getExecOutput('limactl', ['shell', '--workdir=/', 'docker-actions-toolkit', 'cat', marker]);
        expect(mounted.stdout.trim()).toBe('host mount works');
        await Exec.exec('limactl', ['shell', '--workdir=/', 'docker-actions-toolkit', 'touch', path.join(mountDir, 'guest')]);
        expect(fs.existsSync(path.join(mountDir, 'guest'))).toBe(true);
      });
    } finally {
      vi.unstubAllEnvs();
      fs.rmSync(mountDir, {recursive: true, force: true});
    }
  });
});

describe('rootless', () => {
  // prettier-ignore
  test.each(getSources(false))(
    'install %s', async (source) => {
      // Skip on non linux
      if (os.platform() !== 'linux') {
        return;
      }
      await ensureNoSystemContainerd();
      const runDir = tmpDir();
      const install = new Install({
        source: source,
        runDir: runDir,
        contextName: 'foo',
        daemonConfig: `{"debug":true}`,
        rootless: true
      });
      await expect(
        tryInstall(install, async () => {
          const out = await Docker.getExecOutput(['info', '-f', '{{json .SecurityOptions}}']);
          expect(out.exitCode).toBe(0);
          expect(out.stderr.trim()).toBe('');
          expect(out.stdout.trim()).toContain('rootless');
          expect(fs.statSync(path.join(runDir, 'docker.pid')).uid).toBe(os.userInfo().uid);
        })
      ).resolves.not.toThrow();
      expect(fs.existsSync(runDir)).toBe(false);
    },
    30 * 60 * 1000
  );
});

describe('tcp', () => {
  // prettier-ignore
  test.each(getSources(false))(
    'install %s', async (source) => {
      await ensureNoSystemContainerd();
      const install = new Install({
        source: source,
        runDir: tmpDir(),
        contextName: 'foo',
        daemonConfig: `{"debug":true}`,
        localTCPPort: 2378
      });
      await expect(
        tryInstall(install, async () => {
          const out = await Docker.getExecOutput(['info'], {
            env: Object.assign({}, process.env, {
              DOCKER_HOST: 'tcp://localhost:2378',
              DOCKER_CONTENT_TRUST: 'false'
            }) as {
              [key: string]: string;
            }
          });
          expect(out.exitCode).toBe(0);
        })
      ).resolves.not.toThrow();
    },
    installTimeout
  );
});

async function tryInstall(install: Install, extraCheck?: () => Promise<void>): Promise<void> {
  try {
    await install.download();
    await install.install();
    await Docker.printVersion();
    await Docker.printInfo();
    if (extraCheck) {
      await extraCheck();
    }
  } catch (error) {
    console.error(error);
    throw error;
  } finally {
    await install.tearDown();
  }
}

async function ensureNoSystemContainerd() {
  if (process.env.ImageOS && process.env.ImageOS.startsWith('ubuntu')) {
    // Remove containerd first on ubuntu runners to make sure it takes
    // ones packaged with docker
    await Exec.exec('sudo', ['apt-get', 'remove', '-y', 'containerd.io'], {
      env: Object.assign({}, process.env, {
        DEBIAN_FRONTEND: 'noninteractive'
      }) as {
        [key: string]: string;
      }
    });
  }
}

function getSources(root: boolean): Array<InstallSource> {
  const dockerInstallType = process.env.DOCKER_INSTALL_TYPE;
  const dockerInstallVersion = process.env.DOCKER_INSTALL_VERSION;
  const dockerInstallChannel = process.env.DOCKER_INSTALL_CHANNEL || 'stable';
  if (dockerInstallType && dockerInstallVersion) {
    if (dockerInstallType === 'archive') {
      // prettier-ignore
      return [
        { type: dockerInstallType, version: dockerInstallVersion, channel: dockerInstallChannel} as InstallSourceArchive
      ];
    } else {
      // prettier-ignore
      return [
        { type: dockerInstallType, tag: dockerInstallVersion} as InstallSourceImage
      ];
    }
  }
  if (root) {
    // prettier-ignore
    return [
      {type: 'image', tag: '27.3.1'} as InstallSourceImage,
      {type: 'image', tag: 'master'} as InstallSourceImage,
      {type: 'image', tag: 'latest'} as InstallSourceImage,
      {type: 'archive', version: 'v26.1.4', channel: 'stable'} as InstallSourceArchive,
      {type: 'archive', version: 'latest', channel: 'stable'} as InstallSourceArchive,
      {type: 'archive', version: 'v29.0.0-rc.1', channel: 'test'} as InstallSourceArchive
    ];
  } else {
    // prettier-ignore
    return [
      {type: 'image', tag: 'latest'} as InstallSourceImage,
      {type: 'archive', version: 'latest', channel: 'stable'} as InstallSourceArchive
    ];
  }
}
