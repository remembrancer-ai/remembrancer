import { beforeEach, describe, expect, it, vi } from 'vitest';
import { anyUnsaved, draftOf, NoteDraft, showDraft, unsavedText, type BodyRead } from '../src/note/draft.js';
import { engine, ToolError } from '../src/lib/server.js';

/** A note on an Engine that refuses a stale save, a clock moved by hand, and timers run on demand. */
let stored: BodyRead;
let clock: number;
let timers: Array<{ at: number; work: () => void }>;
let writes: Array<{ text: string; session: string }>;
let refuse: Error | null;
let lost: boolean;

const settle = async (): Promise<void> => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
async function pass(ms: number): Promise<void> {
  const until = clock + ms;
  for (;;) {
    const next = timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
    if (!next) break;
    timers = timers.filter((timer) => timer !== next);
    clock = next.at;
    next.work();
    await settle();
  }
  clock = until;
  await settle();
}
const elsewhere = (body: string): void => { stored = { body, version: stored.version + 1, hash: `h${stored.version + 1}` }; };

function draft(): NoteDraft {
  return new NoteDraft({ ...stored }, {
    read: async () => ({ ...stored }),
    write: async (text, base, session) => {
      if (refuse) { const error = refuse; refuse = null; throw error; }
      if (base.version !== stored.version || (base.hash && base.hash !== stored.hash)) throw new ToolError('STALE_NODE', 'The note changed');
      writes.push({ text, session });
      elsewhere(text);
      if (lost) { lost = false; throw new TypeError('Failed to fetch'); }
      return { version: stored.version };
    },
    now: () => clock,
    later: (work, ms) => { const timer = { at: clock + ms, work }; timers.push(timer); return () => { timers = timers.filter((other) => other !== timer); }; },
  });
}

beforeEach(() => { stored = { body: 'one', version: 1, hash: 'h1' }; clock = 1_000_000; timers = []; writes = []; refuse = null; lost = false; });

describe('saving', () => {
  it('saves once typing stops, and groups the saves of one sitting', async () => {
    const note = draft();
    note.type('one t'); await pass(500);
    note.type('one two'); await pass(500);
    expect(writes).toEqual([]);
    expect(note.snapshot().status).toBe('unsaved');
    await pass(1_000);
    expect(writes.map((write) => write.text)).toEqual(['one two']);
    expect(note.snapshot()).toMatchObject({ status: 'saved', text: 'one two' });
    note.type('one two three'); await pass(2_000);
    expect(new Set(writes.map((write) => write.session)).size).toBe(1);
    await pass(200_000);
    note.type('later'); await pass(2_000);
    expect(new Set(writes.map((write) => write.session)).size).toBe(2);
  });

  it('saves on the way for someone who never pauses', async () => {
    const note = draft();
    for (let i = 0; i < 12; i++) { note.type(`one ${i}`); await pass(1_000); }
    expect(writes.length).toBeGreaterThan(0);
  });

  it('keeps text typed while a save is running, and saves it next', async () => {
    const note = draft();
    note.type('a');
    const saved = note.flush();
    note.type('ab');
    await saved; await pass(2_000);
    expect(writes.map((write) => write.text)).toEqual(['a', 'ab']);
    expect(note.snapshot().status).toBe('saved');
  });
});

it('counts text put back while its change is being saved as unsaved', async () => {
  const note = draft();
  note.type('changed');
  const saved = note.flush();
  note.type('one');
  expect(note.unsaved).toBe(true);
  await saved; await pass(2_000);
  expect(writes.map((write) => write.text)).toEqual(['changed', 'one']);
  expect(note.unsaved).toBe(false);
});

describe('changes made elsewhere', () => {
  it('shows them when nothing is unsaved', () => {
    const note = draft();
    elsewhere('from Obsidian');
    note.took({ ...stored });
    expect(note.snapshot()).toMatchObject({ text: 'from Obsidian', status: 'saved' });
  });

  it('never saves over them: it stops, and the owner chooses', async () => {
    const note = draft();
    note.type('mine');
    elsewhere('theirs');
    await pass(2_000);
    expect(writes).toEqual([]);
    expect(note.snapshot()).toMatchObject({ status: 'conflict', text: 'mine', theirs: 'theirs' });
    note.type('mine still'); await pass(20_000);
    expect(writes).toEqual([]);
    await note.keepMine();
    expect(writes.map((write) => write.text)).toEqual(['mine still']);
  });

  it('stays a conflict when the text is typed back to what it was before', async () => {
    const note = draft();
    note.type('mine');
    elsewhere('theirs');
    note.took({ ...stored });
    note.type('one');
    expect(note.unsaved).toBe(true);
    note.took({ ...stored });
    expect(note.snapshot()).toMatchObject({ status: 'conflict', text: 'one', theirs: 'theirs' });
    await note.keepMine();
    expect(writes.map((write) => write.text)).toEqual(['one']);
    expect(note.unsaved).toBe(false);
  });

  it('is settled when both sides come to say the same', () => {
    const note = draft();
    note.type('mine');
    elsewhere('theirs');
    note.took({ ...stored });
    elsewhere('mine');
    note.took({ ...stored });
    expect(note.snapshot()).toMatchObject({ status: 'saved', theirs: null });
    expect(note.unsaved).toBe(false);
  });

  it('gives what it saves over an undo entry of its own', async () => {
    const note = draft();
    note.type('one two'); await pass(2_000);
    note.type('mine');
    elsewhere('theirs');
    note.took({ ...stored });
    await note.keepMine();
    expect(writes.map((write) => write.text)).toEqual(['one two', 'mine']);
    expect(writes[0]!.session).not.toBe(writes[1]!.session);
    // The same for a change that was only taken over and typed on.
    elsewhere('from Obsidian');
    note.took({ ...stored });
    note.type('from Obsidian, and on'); await pass(2_000);
    expect(new Set(writes.map((write) => write.session)).size).toBe(3);
  });

  it('sets the unsaved text aside when the other version is taken', async () => {
    const note = draft();
    note.type('mine');
    elsewhere('theirs');
    note.took({ ...stored });
    note.takeTheirs();
    expect(note.snapshot()).toMatchObject({ status: 'saved', text: 'theirs', setAside: 'mine', theirs: null });
    await pass(20_000);
    expect(writes).toEqual([]);
  });

  it('goes on when only the fields changed', async () => {
    const note = draft();
    note.type('mine');
    elsewhere('one');
    await pass(4_000);
    expect(writes.map((write) => write.text)).toEqual(['mine']);
    expect(note.snapshot().status).toBe('saved');
  });

  it('ignores an answer older than its own save', async () => {
    const note = draft();
    const old = { ...stored };
    note.type('mine'); await note.flush();
    note.took(old);
    expect(note.snapshot().text).toBe('mine');
  });
});

describe('a save that fails', () => {
  it('waits for the Engine to read a file another editor just saved', async () => {
    const note = draft();
    refuse = new ToolError('CONTENT_HASH_MISMATCH', 'unread', { unread_file_change: true });
    note.type('mine'); await pass(1_300);
    expect(note.snapshot().status).toBe('waiting');
    await pass(3_000);
    expect(note.snapshot().status).toBe('saved');
  });

  it('looks before trying again when the answer was lost', async () => {
    const note = draft();
    lost = true;
    note.type('mine'); await pass(2_000);
    expect(note.snapshot().status).toBe('saved');
    expect(writes).toHaveLength(1);
  });

  it('says so and keeps the text', async () => {
    const note = draft();
    refuse = new Error('The Engine is not answering');
    note.type('mine'); await pass(2_000);
    expect(note.snapshot()).toMatchObject({ status: 'failed', text: 'mine', error: 'The Engine is not answering' });
    expect(note.unsaved).toBe(true);
    await note.flush();
    expect(note.snapshot().status).toBe('saved');
  });
});

it('keeps the draft of a note that is on screen again before the save made on leaving is done', async () => {
  let finish: (() => void) | null = null;
  const run = vi.spyOn(engine, 'run').mockImplementation(async (tool: string) => {
    if (tool === 'update-node') await new Promise<void>((resolve) => { finish = resolve; });
    return { data: { body: 'typed', version: 2, metadata: { content_hash: 'h2' } } as never, warnings: [] };
  });
  const first = draftOf('back-soon', { body: 'one', version: 1, hash: 'h1' });
  const leave = showDraft('back-soon');
  first.type('typed');
  const left = leave();
  await settle();
  const again = showDraft('back-soon');
  expect(draftOf('back-soon', { body: 'one', version: 1, hash: 'h1' })).toBe(first);
  finish!();
  await left;
  first.type('typed more');
  expect(anyUnsaved()).toBe(true);
  expect(unsavedText('back-soon')).toBe('typed more');
  const end = again();
  await settle();
  finish!();
  await end;
  expect(anyUnsaved()).toBe(false);
  run.mockRestore();
});
