import type { EmbeddingIndexer } from './indexer.js';

/** How long a stop waits for the item in hand: for its embedding, then for a text being read from a file. */
export const STOP_WAITS = { embedMs: 5_000, readMs: 55_000 } as const;

/**
 * Stops embedding, for a shutdown (#982). The item in hand may finish, and the rest waits for the next
 * start. A search model that takes longer, such as one still being downloaded, is ended. A text being read
 * from a recording or a picture may be paid for, so that is waited for longer. The sum stays under the 90
 * seconds after which systemd and launchd kill the Engine.
 */
export async function stopEmbedding(
  indexer: Pick<EmbeddingIndexer, 'stop'> | undefined,
  embedder: { shutdown(): Promise<void> } | undefined,
  waits: { embedMs: number; readMs: number } = STOP_WAITS,
): Promise<void> {
  const done = indexer?.stop() ?? Promise.resolve();
  await within(done, waits.embedMs);
  await embedder?.shutdown();
  await within(done, waits.readMs);
}

async function within(work: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
  clearTimeout(timer);
}
