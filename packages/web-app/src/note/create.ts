import { engine, ToolError } from '../lib/server.js';

/** The Engine's refusal of a name that is taken. */
export const TAKEN = /already exists/;

/** Makes a note under a name the app chose. When it is taken, the next free one is used: "Name 2", "Name 3". */
export async function createNamed(title: string, body: string): Promise<{ title: string; node_id: string; operation_id?: string }> {
  for (let n = 1; ; n++) {
    const wanted = n === 1 ? title : `${title} ${n}`;
    try {
      const { data } = await engine.run<{ node_id: string; operation_id?: string }>('create-node', { title: wanted, types: [], body, dry_run: false });
      return { ...data, title: wanted };
    } catch (error) {
      if (n >= 50 || !(error instanceof ToolError) || !TAKEN.test(error.message)) throw error;
    }
  }
}
