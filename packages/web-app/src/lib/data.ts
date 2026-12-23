import { useCallback, useEffect, useRef, useState } from 'react';
import { engine, errorText, type Server, type ToolReply, type ToolWarning } from './server.js';
import type { NodeRow } from './types.js';

/**
 * What a page reads: a tool's answer, kept while the page is open and shown at once on the way
 * back to it, then read again. Every write the app makes calls `dataChanged`, and what is on
 * screen reads itself again.
 */
const lastAnswers = new Map<string, ToolReply<unknown>>();
const MAX_ANSWERS = 120;
/** Reads on their way, so two parts of a page asking the same thing at once send one request. */
const inFlight = new Map<string, Promise<ToolReply<unknown>>>();
const changeListeners = new Set<() => void>();

/** Something in the vault changed: everything on screen reads again. */
export function dataChanged(): void {
  inFlight.clear(); // A read sent before the change may answer with what was there before it.
  for (const listener of [...changeListeners]) listener();
}

export function onDataChanged(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => { changeListeners.delete(listener); };
}

/** For the sign-out: the next person at this browser sees nothing of the last. */
export function forgetAnswers(): void { lastAnswers.clear(); }

export interface Read<T> {
  data: T | undefined;
  warnings: ToolWarning[];
  error: string | null;
  /** The first read is running and there is nothing to show yet. */
  loading: boolean;
  /** Any read is running. */
  busy: boolean;
  reload: () => void;
}

export interface ReadOptions {
  pollMs?: number | false;
  /** Costly to read: not read again on every change, only on `reload`. */
  quiet?: boolean;
}

/** Reads whatever `load` answers with, kept under `key`; a null key reads nothing (yet). `pollMs` reads again on that interval while the page is visible. */
export function useRead<T>(key: string | null, load: () => Promise<ToolReply<T>>, options: ReadOptions = {}): Read<T> {
  const [answer, setAnswer] = useState<{ key: string; reply: ToolReply<T> } | null>(null);
  const [error, setError] = useState<{ key: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);
  const loader = useRef(load);
  loader.current = load;

  const read = useCallback(async () => {
    if (key === null) return;
    const mine = ++latest.current;
    setBusy(true);
    try {
      let asked = inFlight.get(key) as Promise<ToolReply<T>> | undefined;
      if (!asked) {
        const sent = loader.current();
        asked = sent;
        inFlight.set(key, sent);
        const landed = (): void => { if (inFlight.get(key) === sent) inFlight.delete(key); };
        sent.then(landed, landed);
      }
      const reply = await asked;
      if (mine !== latest.current) return;
      lastAnswers.delete(key);
      lastAnswers.set(key, reply);
      if (lastAnswers.size > MAX_ANSWERS) lastAnswers.delete(lastAnswers.keys().next().value as string);
      setAnswer({ key, reply });
      setError(null);
    } catch (failure) {
      if (mine === latest.current) setError({ key, text: errorText(failure) });
    } finally {
      if (mine === latest.current) setBusy(false);
    }
  }, [key]);

  useEffect(() => {
    void read();
    return () => { latest.current++; };
  }, [read]);
  const { pollMs, quiet } = options;
  useEffect(() => (quiet ? undefined : onDataChanged(() => void read())), [read, quiet]);
  useEffect(() => {
    if (!pollMs) return undefined;
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void read(); }, pollMs);
    return () => clearInterval(timer);
  }, [pollMs, read]);

  const reply = key === null ? undefined
    : answer?.key === key ? answer.reply : lastAnswers.get(key) as ToolReply<T> | undefined;
  const failed = error !== null && error.key === key ? error.text : null;
  return {
    data: reply?.data, warnings: reply?.warnings ?? [], error: failed,
    loading: key !== null && reply === undefined && failed === null, busy, reload: () => void read(),
  };
}

/** Reads a tool. `args` null reads nothing (yet). */
export function useTool<T>(server: Server, name: string, args: object | null = {}, options: ReadOptions = {}): Read<T> {
  return useRead<T>(args === null ? null : `${server.name}:${name}:${JSON.stringify(args)}`, () => server.run<T>(name, args ?? {}), options);
}

const NODES_PAGE = 200;

/** Every note a query matches, not a first page: for a list ordered by something the Engine can't sort by. */
export async function allNodes(args: object): Promise<ToolReply<{ nodes: NodeRow[]; total: number }>> {
  const nodes = new Map<string, NodeRow>();
  for (let offset = 0; ; offset += NODES_PAGE) {
    const { data, warnings } = await engine.run<{ nodes: NodeRow[]; total: number }>('query-nodes', { ...args, limit: NODES_PAGE, offset });
    for (const node of data.nodes) nodes.set(node.id, node);
    if (data.nodes.length < NODES_PAGE || offset + NODES_PAGE >= data.total) return { data: { nodes: [...nodes.values()], total: nodes.size }, warnings };
  }
}

/** A write in progress: what it is doing, and what went wrong. */
export function useAction(): { busy: boolean; error: string | null; clear: () => void; run: <T>(work: () => Promise<T>) => Promise<T | undefined> } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const run = useCallback(async <T,>(work: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await work();
    } catch (failure) {
      if (alive.current) setError(errorText(failure));
      return undefined;
    } finally {
      if (alive.current) setBusy(false);
    }
  }, []);
  return { busy, error, clear: () => setError(null), run };
}
