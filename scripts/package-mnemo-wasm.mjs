/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Packs `@ifc-lite/wasm` as the Mnemo distribution: the same files as the
 * official release, built from this source with scripts/build-wasm.sh.
 *
 *   node scripts/package-mnemo-wasm.mjs <destination directory>
 */

import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const mnemoRevision = 1;
const root = fileURLToPath(new URL('../', import.meta.url));
const destination = path.resolve(process.argv[2] ?? '.');
const run = (command, args, options = {}) =>
  execFileSync(command, args, { cwd: root, stdio: 'inherit', ...options });

// CI=1 refuses a stale runtime left on disk; BUILD_CORE=1 adds the bundle of `@ifc-lite/wasm/core`.
run('bash', ['scripts/build-wasm.sh'], { env: { ...process.env, CI: '1', BUILD_CORE: '1' } });

const staging = mkdtempSync(path.join(tmpdir(), 'ifc-lite-wasm-release-'));
try {
  const packageDirectory = path.join(root, 'packages/wasm');
  // `files` in package.json selects what is published; copy the folders it names.
  for (const entry of [
    'pkg', 'pkg-core', 'pkg-retained', 'pkg-diff', 'pkg-rhino', 'pkg-geoparquet',
    'core.js', 'core.d.ts', 'retained.js', 'retained.d.ts',
    'THIRD_PARTY_NOTICES.txt', 'README.md', 'package.json',
  ]) {
    cpSync(path.join(packageDirectory, entry), path.join(staging, entry), { recursive: true });
  }
  cpSync(path.join(root, 'LICENSE'), path.join(staging, 'LICENSE'));
  const manifestPath = path.join(staging, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.version = `${manifest.version}-mnemo.${mnemoRevision}`;
  manifest.repository.url = 'https://github.com/boehm-e/ifc-lite';
  manifest.gitHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  run('npm', ['pack', '--ignore-scripts', '--pack-destination', destination], { cwd: staging });
} finally {
  rmSync(staging, { recursive: true, force: true });
}
