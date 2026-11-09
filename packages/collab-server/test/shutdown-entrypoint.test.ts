/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * SIGTERM to the shipped entrypoint with a peer still connected (PR #PRNUM).
 *
 * bin.ts runs `handle.stop()` and only then `accessControl.flush()` and
 * `process.exit(0)`. When `stop()` hung on a live peer, the process never
 * exited: an orchestrator's follow-up SIGKILL then lost the room's final
 * compaction and any debounced claim/revocation write. This spawns the real
 * process, keeps a real y-websocket peer attached, and requires a clean,
 * prompt exit with the room compacted and a just-made claim on disk.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Y from 'yjs';
import { WebSocket } from 'ws';
import { WebsocketProvider } from 'y-websocket';
import { FilePersistence } from '../src/persistence.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.join(here, '..');
const repoRoot = path.join(pkgRoot, '..', '..');
const tsx = path.join(repoRoot, 'node_modules', '.bin', 'tsx');

const ROOM = 'sigterm-room';
const LATE_CLAIM = 'claimed-just-before-sigterm';

let child: ChildProcess | null = null;
let provider: WebsocketProvider | null = null;
let dataDir = '';

afterEach(() => {
  provider?.destroy();
  provider = null;
  child?.kill('SIGKILL');
  child = null;
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

/** Number of `[len:u32][bytes]` frames in a FilePersistence room log. */
function frameCount(file: string): number {
  if (!fs.existsSync(file)) return 0;
  const buf = fs.readFileSync(file);
  let n = 0;
  for (let off = 0; off + 4 <= buf.byteLength; n++) off += 4 + buf.readUInt32LE(off);
  return n;
}

async function until(cond: () => boolean, ms: number, what: string): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function mint(base: string, roomId: string): Promise<string> {
  const res = await fetch(`${base}/collab/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ roomId, role: 'admin' }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { token: string }).token;
}

describe('entrypoint SIGTERM with a live peer (PR #PRNUM)', () => {
  it('PR #PRNUM: exits 0 promptly, compacts the room and flushes the latest claim', async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-sigterm-'));
    // Hermetic: no ambient COLLAB_* setting may change what this asserts.
    const env: NodeJS.ProcessEnv = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('COLLAB_')),
    );
    child = spawn(tsx, [path.join(pkgRoot, 'src', 'bin.ts')], {
      env: {
        ...env,
        COLLAB_HOST: '127.0.0.1',
        COLLAB_PORT: '0',
        COLLAB_DATA_DIR: dataDir,
        COLLAB_TOKEN_SECRET: 'test-only-secret-'.padEnd(48, 'x'),
        COLLAB_BLOB_GC: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const proc = child;
    let output = '';
    proc.stdout?.on('data', (d) => (output += String(d)));
    proc.stderr?.on('data', (d) => (output += String(d)));
    const exited = new Promise<number | null>((resolve) => proc.once('exit', (code) => resolve(code)));

    await until(() => /listening at ws:\/\/[^:]+:\d+/.test(output), 20_000, `startup:\n${output}`);
    const port = Number(/listening at ws:\/\/[^:]+:(\d+)/.exec(output)?.[1]);
    const base = `http://127.0.0.1:${port}`;

    const doc = new Y.Doc();
    provider = new WebsocketProvider(`ws://127.0.0.1:${port}`, ROOM, doc, {
      WebSocketPolyfill: WebSocket as never,
      disableBc: true,
      params: { token: await mint(base, ROOM) },
    });
    const prov = provider;
    await new Promise<void>((resolve) => (prov.synced ? resolve() : prov.once('sync', () => resolve())));

    // Two separate edits -> two appended frames, so a single frame after exit
    // can only mean the shutdown compaction ran.
    const logFile = path.join(dataDir, `${encodeURIComponent(ROOM)}.log`);
    doc.getMap('m').set('a', 1);
    await until(() => frameCount(logFile) >= 1, 5_000, 'first frame');
    doc.getMap('m').set('b', 2);
    await until(() => frameCount(logFile) >= 2, 5_000, 'second frame');

    // A fresh claim schedules a debounced access-control write and SIGTERM
    // lands inside that window. The exit below must wait for it (flush), not
    // race it.
    await mint(base, LATE_CLAIM);
    expect(prov.wsconnected).toBe(true);
    proc.kill('SIGTERM');

    let timer: ReturnType<typeof setTimeout> | undefined;
    const code = await Promise.race([
      exited,
      new Promise<'hung'>((resolve) => {
        timer = setTimeout(() => resolve('hung'), 10_000);
      }),
    ]).finally(() => clearTimeout(timer));
    expect(code, `entrypoint did not exit cleanly after SIGTERM.\nOutput:\n${output.slice(-1500)}`).toBe(0);

    expect(frameCount(logFile)).toBe(1);
    const reloaded = new Y.Doc();
    const saved = await new FilePersistence({ dataDir }).load(ROOM);
    expect(saved).not.toBeNull();
    if (saved) Y.applyUpdate(reloaded, saved);
    expect(reloaded.getMap('m').toJSON()).toEqual({ a: 1, b: 2 });

    const state = fs.readFileSync(path.join(dataDir, 'access-control.json'), 'utf8');
    expect(state).toContain(LATE_CLAIM);
  }, 45_000);
});
