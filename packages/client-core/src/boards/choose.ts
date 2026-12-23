import type { BoardSummary } from '@vault/board-core';

/** What the "all boards" picker returns: a board there is, or a name for a new one. */
export type BoardChoice =
  | { kind: 'existing'; id: string; name: string }
  | { kind: 'new'; name: string };

/** Injectable seam: present the "all boards" picker and resolve the user's choice (or null if dismissed). */
export type ChooseBoard = (boards: BoardSummary[]) => Promise<BoardChoice | null>;
