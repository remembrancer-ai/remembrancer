// src/pipeline/shared-catalogs.ts
//
// Node catalogs shared by a run of writes (#575, #589, #1062, #1065). A write resolves and
// canonicalizes its links against catalogs of every note's identity, and builds
// them for itself alone unless its caller passes them. A run of writes shares
// one set instead, so it costs its writes plus one pass over the vault rather
// than its writes times the vault: `shareCatalogs` for a run that leaves those
// identities as they are, `RunCatalogs` for one that may change them.

import type Database from 'better-sqlite3';
import { basename } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { LinkCanonicalizer } from '../resolver/file-link.js';
import { loadAliases } from '../resolver/near-miss.js';
import { buildReferenceCatalog, followCandidate, type ReferenceCatalog } from '../resolver/relationship-policy.js';
import { ResolutionLookup } from '../resolver/resolve.js';
import { readNodeResolutionIdentity } from '../resolver/typed-refresh.js';

/** The catalogs a write takes from its caller (ProposedMutation), each loaded when first needed. */
export interface SharedCatalogs {
  /** Link canonicalization, which tool writes run. */
  linkCanonicalizer: LinkCanonicalizer;
  /** Reference resolution under policy 2. */
  referenceCatalog: () => ReferenceCatalog;
  /** Reference resolution under policy 1. */
  targetLookup: () => ResolutionLookup;
}

export function shareCatalogs(db: Database.Database): SharedCatalogs {
  let catalog: ReferenceCatalog | null = null;
  let lookup: ResolutionLookup | null = null;
  return {
    linkCanonicalizer: new LinkCanonicalizer(db),
    referenceCatalog: () => catalog ??= buildReferenceCatalog(db),
    targetLookup: () => lookup ??= new ResolutionLookup(db),
  };
}

/** What a note puts in those catalogs: its path, title, types and aliases. */
export interface CatalogIdentity {
  file_path: string;
  title: string | null;
  /** Sorted. */
  types: readonly string[];
  aliases: readonly string[];
}

export function catalogIdentity(db: Database.Database, nodeId: string): CatalogIdentity | null {
  const identity = readNodeResolutionIdentity(db, nodeId);
  if (identity === null) return null;
  return {
    file_path: identity.file_path,
    title: identity.title,
    types: identity.types,
    aliases: loadAliases(db, nodeId).get(nodeId) ?? [],
  };
}

/** Whether a note is in the catalogs as it was: shared catalogs built before stay current. */
export function sameCatalogIdentity(before: CatalogIdentity | null, after: CatalogIdentity | null): boolean {
  return before !== null && after !== null && isDeepStrictEqual(before, after);
}

/**
 * Catalogs for a run of writes that each may change what their own node puts in them: a bulk
 * update (#1062), a rename and the nodes linking to it, an undo (#1065). Every write finds what it
 * would in catalogs of its own. A node's new types and folder are followed in place; a new title,
 * filename or alias, and a write that failed, start a new set.
 */
export class RunCatalogs {
  private linkCanonicalizer!: LinkCanonicalizer;
  private catalog!: ReturnType<typeof buildReferenceCatalog> | null;
  private lookup!: ResolutionLookup;
  /** What the catalogs hold of each node written so far. */
  private readonly held = new Map<string, CatalogIdentity | null>();

  constructor(private readonly db: Database.Database) {
    this.startOver();
  }

  private startOver(): void {
    this.linkCanonicalizer = new LinkCanonicalizer(this.db);
    this.catalog = null;
    this.lookup = new ResolutionLookup(this.db);
  }

  /** The vault as the last write left it. */
  readonly referenceCatalog = (): ReferenceCatalog => this.catalog ??= buildReferenceCatalog(this.db);

  /** Runs one node's write, or several steps that end in one, and follows what became of the node. */
  write<T>(nodeId: string, run: (catalogs: SharedCatalogs) => T): T {
    if (!this.held.has(nodeId)) this.held.set(nodeId, catalogIdentity(this.db, nodeId));
    let followed = false;
    // Both are asked for after the node's own row is written, so they must hold it as it is now.
    const current = <C>(catalog: () => C) => () => {
      if (!followed) this.follow(nodeId);
      followed = true;
      return catalog();
    };
    try {
      const result = run({
        linkCanonicalizer: this.linkCanonicalizer,
        referenceCatalog: current(this.referenceCatalog),
        targetLookup: current(() => this.lookup),
      });
      this.follow(nodeId);
      return result;
    } catch (error) {
      // What it wrote is rolled back, in this node and any its links led to, and the catalogs may
      // have been built from it.
      this.held.clear();
      this.startOver();
      throw error;
    }
  }

  /** Brings the catalogs up to date with a node of the run whose row was changed outside `write`. */
  follow(nodeId: string): void {
    const before = this.held.get(nodeId) ?? null, after = catalogIdentity(this.db, nodeId);
    if (sameCatalogIdentity(before, after)) return;
    this.held.set(nodeId, after);
    if (before === null || after === null || before.title !== after.title
      || basename(before.file_path) !== basename(after.file_path) || !isDeepStrictEqual(before.aliases, after.aliases)) {
      this.startOver();
      return;
    }
    const node = { id: nodeId, file_path: after.file_path, title: after.title, types: after.types };
    this.linkCanonicalizer.follow(node);
    this.lookup.follow(node);
    if (this.catalog) followCandidate(this.catalog, node);
  }
}
