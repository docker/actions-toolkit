/**
 * Copyright 2024 actions-toolkit authors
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
import * as path from 'path';
import {pipeline, Readable} from 'stream';
import {buffer} from 'stream/consumers';
import * as tar from 'tar-stream';
import {createUnzip} from 'zlib';

import {Archive, LoadArchiveOpts} from '../types/oci/oci.js';
import {Index} from '../types/oci/index.js';
import {Platform} from '../types/oci/descriptor.js';
import {Manifest} from '../types/oci/manifest.js';
import {Image} from '../types/oci/config.js';
import {IMAGE_BLOBS_DIR_V1, IMAGE_INDEX_FILE_V1, IMAGE_LAYOUT_FILE_V1, ImageLayout} from '../types/oci/layout.js';
import {MEDIATYPE_IMAGE_INDEX_V1, MEDIATYPE_IMAGE_MANIFEST_V1} from '../types/oci/mediatype.js';

export class OCI {
  public static defaultPlatform(): Platform {
    const nodePlatform = os.platform();
    const nodeArch = os.arch();

    const goosMap: Record<string, string> = {
      win32: 'windows',
      sunos: 'solaris'
      // others (linux, darwin, freebsd, openbsd, netbsd, aix, android) match Go already
    };

    const goArchMap: Record<string, string> = {
      x64: 'amd64',
      ia32: '386',
      arm: 'arm',
      arm64: 'arm64',
      ppc64: 'ppc64le',
      s390x: 's390x',
      riscv64: 'riscv64',
      loong64: 'loong64',
      mips: 'mips',
      mipsel: 'mipsle',
      mips64: 'mips64',
      mips64el: 'mips64le'
    };

    const goos = goosMap[nodePlatform] ?? nodePlatform;
    const goarch = goArchMap[nodeArch] ?? nodeArch;

    let variant: string | undefined;
    if (goarch === 'arm') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const armVersionRaw = (process.config.variables as any)?.arm_version;
      const armVersion = Number(armVersionRaw);
      // Go only recognizes v5/v6/v7 for GOARM. Do not emit v8+ (that would be arm64).
      if ([5, 6, 7].includes(armVersion)) {
        variant = `v${armVersion}`;
      }
    }

    return {
      architecture: goarch,
      os: goos,
      variant: variant
    };
  }

  public static async loadArchive(opts: LoadArchiveOpts): Promise<Archive> {
    const tarex = tar.extract();

    let rootIndex: Index | undefined;
    let rootLayout: ImageLayout | undefined;
    const indexes: Record<string, Index> = {};
    const manifests: Record<string, Manifest> = {};
    const images: Record<string, Image> = {};
    const blobs: Record<string, unknown> = {};

    pipeline(OCI.decompress(fs.createReadStream(opts.file)), tarex as unknown as NodeJS.WritableStream, error => {
      if (error) tarex.destroy(error);
    });

    for await (const entry of tarex) {
      const header = entry.header;
      const stream = Readable.from(entry as unknown as AsyncIterable<Buffer>);
      if (header.type === 'file') {
        const filename = path.normalize(header.name);
        if (filename === IMAGE_INDEX_FILE_V1) {
          rootIndex = await OCI.streamToJson<Index>(stream);
        } else if (filename === IMAGE_LAYOUT_FILE_V1) {
          rootLayout = await OCI.streamToJson<ImageLayout>(stream);
        } else if (filename.startsWith(path.join(IMAGE_BLOBS_DIR_V1, path.sep))) {
          const blob = (await buffer(OCI.decompress(stream))).toString('utf8');
          const digest = `${filename.split(path.sep)[1]}:${filename.split(path.sep)[filename.split(path.sep).length - 1]}`;
          if (OCI.isIndex(blob)) {
            indexes[digest] = <Index>JSON.parse(blob);
          } else if (OCI.isManifest(blob)) {
            manifests[digest] = <Manifest>JSON.parse(blob);
          } else if (OCI.isImage(blob)) {
            images[digest] = <Image>JSON.parse(blob);
          } else {
            blobs[digest] = blob;
          }
        } else {
          throw new Error(`Invalid OCI archive: unexpected file ${filename}`);
        }
      }
      stream.resume();
    }
    if (!rootIndex || !rootLayout) {
      throw new Error('Invalid OCI archive: missing index or layout');
    }

    return {
      root: {
        index: rootIndex,
        layout: rootLayout
      },
      indexes: indexes,
      manifests: manifests,
      images: images,
      blobs: blobs
    } as Archive;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private static isIndex(blob: any): boolean {
    try {
      const index = <Index>JSON.parse(blob);
      return index.mediaType === MEDIATYPE_IMAGE_INDEX_V1;
    } catch {
      return false;
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private static isManifest(blob: any): boolean {
    try {
      const manifest = <Manifest>JSON.parse(blob);
      return manifest.mediaType === MEDIATYPE_IMAGE_MANIFEST_V1 && manifest.layers.length > 0;
    } catch {
      return false;
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private static isImage(blob: any): boolean {
    try {
      const image = <Image>JSON.parse(blob);
      return image.rootfs.type !== '';
    } catch {
      return false;
    }
  }

  private static async *decompress(stream: Readable, depth = 0): AsyncGenerator<Buffer> {
    // The gzip or zlib header can span multiple chunks.
    let header = Buffer.alloc(0);
    for await (const chunk of stream.iterator({destroyOnReturn: false})) {
      header = header.length ? Buffer.concat([header, chunk]) : chunk;
      if (header.length >= 3) {
        break;
      }
    }
    const gzip = header[0] === 0x1f && header[1] === 0x8b && header[2] === 0x08;
    const deflate = header[0] === 0x78 && [0x01, 0x9c, 0xda].includes(header[1]);
    if (!gzip && !deflate) {
      yield header;
      yield* stream;
      return;
    }
    if (depth >= 3) {
      stream.destroy();
      throw new Error('Maximum recursion reached');
    }
    if (header.length < 3) {
      throw new Error('Unexpected end of compressed data');
    }
    stream.unshift(header);
    const unzip = createUnzip();
    pipeline(stream, unzip, error => {
      if (error) unzip.destroy(error);
    });
    yield* OCI.decompress(unzip, depth + 1);
  }

  private static async streamToJson<T>(stream: Readable): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const chunks: string[] = [];
      let bytes = 0;
      stream.on('data', chunk => {
        bytes += chunk.length;
        if (bytes <= 2 * 1024 * 1024) {
          chunks.push(chunk.toString('utf8'));
        } else {
          reject(new Error('The data stream exceeds the size limit for JSON parsing.'));
        }
      });
      stream.on('end', () => {
        try {
          resolve(JSON.parse(chunks.join('')));
        } catch (error) {
          reject(error);
        }
      });
      stream.on('error', async error => {
        reject(error);
      });
    });
  }
}
