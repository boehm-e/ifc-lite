/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single-flight, dispose-aware init state for `IfcLiteBridge`.
 *
 * A `boolean` plus a nullable handle cannot tell "never started" from "in
 * flight" from "torn down", so overlapping `init()` calls each built an engine
 * handle (the first leaked) and a `dispose()` landing mid-init was undone when
 * init resumed. The states here make those cases explicit:
 *
 *   idle ──run()──▶ initializing ──ok──▶ ready ──release()──▶ idle
 *                      │   └─fail─▶ idle (retryable)
 *   any ──dispose()──▶ disposed (terminal: run() rejects)
 *
 * Deliberately tiny and bridge-local; a shared lifetime primitive can replace
 * it without touching the bridge's call sites (`run`, `dispose`, `release`,
 * `isReady`, `isDisposed`).
 */

export type BridgeInitState = 'idle' | 'initializing' | 'ready' | 'disposed';

/** Rejection for `init()` on, or in flight across, a disposed bridge. */
export function bridgeDisposedError(): Error {
  return new Error('IfcLiteBridge was disposed; create a new bridge instead of re-initializing it');
}

export class BridgeInitGate {
  private state: BridgeInitState = 'idle';
  private inFlight: Promise<void> | null = null;

  isReady(): boolean {
    return this.state === 'ready';
  }

  isDisposed(): boolean {
    return this.state === 'disposed';
  }

  /**
   * Run `start` unless the bridge is ready (resolve) or disposed (reject).
   * Concurrent callers join the one in-flight attempt. A failed attempt
   * returns to `idle` so a later call retries; an attempt that finishes after
   * `dispose()` rejects and leaves the state `disposed`.
   */
  run(start: () => Promise<void>): Promise<void> {
    if (this.state === 'disposed') return Promise.reject(bridgeDisposedError());
    if (this.state === 'ready') return Promise.resolve();
    if (this.inFlight) return this.inFlight;
    this.state = 'initializing';
    const attempt = start().then(
      () => {
        if (this.state !== 'initializing') throw bridgeDisposedError();
        this.state = 'ready';
      },
      (error: unknown) => {
        if (this.state === 'initializing') this.state = 'idle';
        throw error;
      },
    ).finally(() => {
      if (this.inFlight === attempt) this.inFlight = null;
    });
    this.inFlight = attempt;
    return attempt;
  }

  /** The handle was dropped (e.g. after a wasm trap): a later `run()` rebuilds. */
  release(): void {
    if (this.state === 'ready') this.state = 'idle';
  }

  /** Terminal. An in-flight attempt observes this and rejects. */
  dispose(): void {
    this.state = 'disposed';
    this.inFlight = null;
  }
}
