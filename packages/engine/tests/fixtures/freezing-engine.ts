// A process with the freeze watch on that then blocks, as argv says: how, the record's path, for how long.
import { startFreezeWatch, stillWorking } from '../../src/watchdog/freeze-watch.js';

const [, , how, recordPath, ms = '0'] = process.argv;
startFreezeWatch({ recordPath: recordPath!, checkMs: 50, checks: 10 });
const until = Date.now() + Number(ms) + 400;

function busyFor(work: () => void): void {
  while (Date.now() < until) work();
}
function countForever(): never {
  for (let n = 0; ; n++) if (n < 0) throw new Error('never');
}

setTimeout(() => {
  console.log('begins');
  if (how === 'forever') countForever();
  if (how === 'busy') busyFor(() => { for (let n = 0; n < 1e5; n++) Math.sqrt(n); });
  if (how === 'node-by-node') busyFor(() => { stillWorking(); });
  setTimeout(() => { console.log('answers again'); process.exit(0); }, how === 'idle' ? Number(ms) : 0);
}, 400);
