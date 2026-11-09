/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const destination = path.resolve(process.argv[2] ?? '.');
const run = (command, args, options = {}) => execFileSync(command, args, {
  cwd: root,
  stdio: 'inherit',
  ...options,
});
run('cargo', ['build', '--locked', '--release', '-p', 'ifc-lite-wasm', '--target', 'wasm32-unknown-unknown'], {
  env: { ...process.env, CARGO_UNSTABLE_BUILD_STD: 'std,panic_abort' },
});
const bindgen = process.env.WASM_BINDGEN_BIN ?? 'wasm-bindgen';
const bindingVersion = execFileSync(bindgen, ['--version'], { encoding: 'utf8' }).trim();
if (bindingVersion !== 'wasm-bindgen 0.2.126') {
  throw new Error('Use wasm-bindgen-cli 0.2.126 with this locked source.');
}
run(bindgen, ['--target', 'web', '--out-name', 'ifc-lite', '--out-dir', 'packages/wasm/pkg', 'target/wasm32-unknown-unknown/release/ifc_lite_wasm.wasm']);
const staging = mkdtempSync(path.join(tmpdir(), 'ifc-lite-wasm-release-'));
try {
  const packageDirectory = path.join(root, 'packages/wasm');
  for (const entry of ['pkg', 'README.md', 'package.json']) {
    cpSync(path.join(packageDirectory, entry), path.join(staging, entry), { recursive: true });
  }
  cpSync(path.join(root, 'LICENSE'), path.join(staging, 'LICENSE'));
  const manifestPath = path.join(staging, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.version = '10.4.0-mnemo.1';
  manifest.repository.url = 'https://github.com/boehm-e/ifc-lite';
  manifest.gitHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  run('npm', ['pack', '--ignore-scripts', '--pack-destination', destination], { cwd: staging });
} finally {
  rmSync(staging, { recursive: true, force: true });
}
