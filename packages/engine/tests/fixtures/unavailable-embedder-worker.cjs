// A search model that can't be loaded until the file at argv[2] exists (its "models folder"), and that
// ends in the middle of the text "crash" once it is loaded.
const { existsSync } = require('node:fs');

if (!existsSync(process.argv[2])) process.exit(1);
process.send?.({ type: 'ready' });

process.on('message', (message) => {
  if (message.type !== 'embed') return;
  if (message.text === 'crash') process.exit(3);
  process.send?.({ type: 'embed-result', requestId: message.requestId, vectors: [Array(256).fill(0.5)] });
});
