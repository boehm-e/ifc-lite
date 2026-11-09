/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `stop()` must finish while peers are still connected (PR #PRNUM).
 *
 * The WebSocketServer runs in `noServer` mode. In ws@8 its `close(cb)` neither
 * terminates clients nor calls back until every client has gone, and peers
 * here never go on their own (the app keepalive holds y-websocket open). The
 * old `stop()` awaited that callback BEFORE unloading rooms, which is the only
 * thing that closes peer sockets, so a SIGTERM with anyone connected never
 * resolved: no final compaction, and bin.ts never reached its access-control
 * `flush()`. These tests keep a real peer attached across `stop()`.
 */

import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { MemoryPersistence, startCollabServer } from '../src/server.js';

class RecordingPersistence extends MemoryPersistence {
  readonly compacted: string[] = [];
  override async compact(roomId: string, merged: Uint8Array): Promise<void> {
    this.compacted.push(roomId);
    await super.compact(roomId, merged);
  }
}

/** Open a raw peer and wait for the room's sync step 1, i.e. it is registered. */
async function attachPeer(url: string, roomId: string): Promise<{ ws: WebSocket; closed: Promise<number> }> {
  const ws = new WebSocket(`${url}/${roomId}`);
  const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)));
  await new Promise<void>((resolve, reject) => {
    ws.once('message', () => resolve());
    ws.once('error', reject);
  });
  return { ws, closed };
}

function within<T>(p: Promise<T>, ms: number): Promise<T | 'timed-out'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timed-out'>((resolve) => {
    timer = setTimeout(() => resolve('timed-out'), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

describe('collab server shutdown with live peers (PR #PRNUM)', () => {
  it('PR #PRNUM: stop() resolves with a peer attached, closes it, and runs the final compaction', async () => {
    const persistence = new RecordingPersistence();
    const handle = await startCollabServer({ port: 0, host: '127.0.0.1', persistence });
    const peer = await attachPeer(handle.url, 'live-room');
    try {
      const outcome = await within(handle.stop().then(() => 'stopped' as const), 3_000);
      expect(outcome).toBe('stopped');
      expect(persistence.compacted).toEqual(['live-room']);
      // The peer was told the server is going away, not left hanging.
      expect(await within(peer.closed, 1_000)).not.toBe('timed-out');
    } finally {
      peer.ws.terminate();
    }
  });

  it('PR #PRNUM: stop() is idempotent: concurrent and repeated calls resolve and compact once', async () => {
    const persistence = new RecordingPersistence();
    const handle = await startCollabServer({ port: 0, host: '127.0.0.1', persistence });
    const peer = await attachPeer(handle.url, 'twice');
    try {
      const both = Promise.all([handle.stop(), handle.stop()]).then(() => 'stopped' as const);
      expect(await within(both, 3_000)).toBe('stopped');
      expect(await within(handle.stop().then(() => 'stopped' as const), 1_000)).toBe('stopped');
      expect(persistence.compacted).toEqual(['twice']);
    } finally {
      peer.ws.terminate();
    }
  });

  it('PR #PRNUM: a peer upgrading after stop() began is refused, not registered into a dead room', async () => {
    const persistence = new RecordingPersistence();
    const handle = await startCollabServer({ port: 0, host: '127.0.0.1', persistence });
    const peer = await attachPeer(handle.url, 'r');
    const stopping = handle.stop();
    const late = new WebSocket(`${handle.url}/late-room`);
    const lateOutcome = new Promise<string>((resolve) => {
      late.once('message', () => resolve('registered'));
      late.once('error', () => resolve('refused'));
      late.once('close', () => resolve('refused'));
    });
    try {
      expect(await within(stopping.then(() => 'stopped' as const), 3_000)).toBe('stopped');
      expect(await within(lateOutcome, 2_000)).toBe('refused');
      expect(handle.roomManager.list()).toEqual([]);
    } finally {
      peer.ws.terminate();
      late.terminate();
    }
  });
});
