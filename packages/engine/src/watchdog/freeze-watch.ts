// src/watchdog/freeze-watch.ts
//
// The service manager starts the Engine again when it ends, and can't see one that runs and answers
// nothing (#1100). A thread of its own watches for that. The main thread counts up whenever its event
// loop turns, and with every node it writes: a bulk change blocks the loop for as long as it takes,
// and is no freeze while it gets on. With no sign of life for ten minutes the thread ends the process,
// and the service manager does the rest, on Linux and on a Mac alike.
//
// Not seen: a call that waits for ever while the loop turns, and a freeze before the watch is on.

import { readFileSync, unlinkSync } from 'node:fs';
import inspector from 'node:inspector';
import { Worker } from 'node:worker_threads';
import type Database from 'better-sqlite3';

export interface FreezeWatchData {
  /** One number both threads see: it changes with every sign of life. */
  signs: Int32Array;
  /** Where the thread leaves word for the next start. */
  recordPath: string;
  checkMs: number;
  /** So many checks in a row without a change are a freeze. Checks and not a time, since a computer that slept has missed none. */
  checks: number;
}

/** What the thread writes to `recordPath`. */
export interface FreezeRecord {
  at: string;
  minutes: number;
  /** The functions the main thread was in, innermost first. */
  where: string;
}

let signs: Int32Array | null = null;

/** For work that lets nothing else run until it is done: called with each step, it says that it gets on. */
export function stillWorking(): void {
  if (signs !== null) Atomics.add(signs, 0, 1);
}

export function startFreezeWatch({ recordPath, checkMs = 10_000, checks = 60 }: Pick<FreezeWatchData, 'recordPath'> & Partial<Pick<FreezeWatchData, 'checkMs' | 'checks'>>): void {
  if (process.env.FREEZE_WATCH?.trim().toLowerCase() === 'off') return;
  // A debugger stops the main thread on purpose.
  if (inspector.url() !== undefined) return;
  signs = new Int32Array(new SharedArrayBuffer(4));
  setInterval(stillWorking, checkMs / 2).unref();
  const workerData: FreezeWatchData = { signs, recordPath, checkMs, checks };
  const thread = new Worker(new URL('./freeze-watch-thread.js', import.meta.url), { workerData });
  thread.unref();
  thread.on('error', (err) => console.warn(`[freeze-watch] Not watching any more: ${err instanceof Error ? err.message : String(err)}`));
}

/** At a start: what the thread left of a freeze goes to the log and the edits log, where the health check finds it. */
export function reportLastFreeze(db: Database.Database, recordPath: string): void {
  let text: string;
  try {
    text = readFileSync(recordPath, 'utf8');
    unlinkSync(recordPath);
  } catch {
    return; // There is none.
  }
  try {
    const { at, minutes, where } = JSON.parse(text) as FreezeRecord;
    console.warn(`[freeze-watch] Engine was ended at ${at} and started again, because it was frozen for ${minutes} minutes. It was in: ${where}`);
    db.prepare('INSERT INTO edits_log (node_id, timestamp, event_type, details) VALUES (?, ?, ?, ?)')
      .run(null, Date.parse(at), 'engine-frozen', JSON.stringify({ minutes, where }));
  } catch (err) {
    console.warn(`[freeze-watch] Engine was frozen and started again. What it was doing can't be read: ${err instanceof Error ? err.message : String(err)}`);
  }
}
