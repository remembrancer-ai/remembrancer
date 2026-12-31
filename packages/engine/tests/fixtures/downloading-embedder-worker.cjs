// A search model that isn't in its folder (argv[2]) yet: loading it makes the folder, and any above it
// that is missing, as a real download does. The scorer of pairs is a second model, with its own download.
const { mkdirSync } = require('node:fs');
const { join } = require('node:path');

const download = (model) => mkdirSync(join(process.argv[2], model), { recursive: true });
download('embedder');
process.send?.({ type: 'ready' });

process.on('message', (message) => {
  if (message.type === 'embed') process.send?.({ type: 'embed-result', requestId: message.requestId, vectors: [Array(256).fill(0.5)] });
  if (message.type !== 'score-pairs') return;
  download('scorer');
  process.send?.({ type: 'score-pairs-result', requestId: message.requestId, scores: message.pairs.map(() => 1) });
});
