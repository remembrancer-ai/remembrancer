// src/watchdog/freeze-watch-thread.ts
//
// The thread of `freeze-watch.ts`. It runs while the main thread is blocked, and must not need it:
// `console` goes through the main thread, so it writes to the descriptor itself.

import { writeFileSync, writeSync } from 'node:fs';
import { Session, type Debugger } from 'node:inspector';
import { workerData } from 'node:worker_threads';
import type { FreezeRecord, FreezeWatchData } from './freeze-watch.js';

const { signs, recordPath, checkMs, checks } = workerData as FreezeWatchData;
const FRAMES = 8;

/** The functions the main thread is in. A call that isn't JavaScript doesn't stop for the question, so it has an end. */
function whereItIs(): Promise<string> {
  return new Promise((resolve) => {
    setTimeout(() => resolve('a call outside JavaScript, such as a database query'), 5_000);
    const session = new Session();
    session.connectToMainThread();
    const files = new Map<string, string>();
    session.on('Debugger.scriptParsed', ({ params }) => files.set(params.scriptId, params.url));
    session.on('Debugger.paused', ({ params }) => resolve(params.callFrames.slice(0, FRAMES).map(one => frame(one, files)).join(' < ')));
    session.post('Debugger.enable');
    session.post('Debugger.pause');
  });
}

/** `name folder/file.js:12`: enough to find it, and nothing of what it worked on. */
function frame({ functionName, location }: Debugger.CallFrame, files: Map<string, string>): string {
  return `${functionName || '(no name)'} ${(files.get(location.scriptId) ?? '').split('/').slice(-2).join('/')}:${location.lineNumber + 1}`;
}

async function endIt(): Promise<void> {
  try {
    const where = await whereItIs().catch((err: unknown) => `unknown (${String(err)})`);
    const record: FreezeRecord = { at: new Date().toISOString(), minutes: Math.round(checkMs * checks / 60_000), where };
    writeSync(2, `[freeze-watch] Engine shows no sign of life for ${record.minutes} minutes, so it is ended for the service manager to start it again. It is in: ${where}\n`);
    writeFileSync(recordPath, JSON.stringify(record));
  } finally {
    // Nothing gentler reaches a blocked main thread. The database is safe: what wasn't committed is undone.
    process.kill(process.pid, 'SIGKILL');
  }
}

let last = Atomics.load(signs, 0);
let without = 0;
const watch = setInterval(() => {
  const now = Atomics.load(signs, 0);
  without = now === last ? without + 1 : 0;
  last = now;
  if (without < checks) return;
  clearInterval(watch);
  void endIt();
}, checkMs);
