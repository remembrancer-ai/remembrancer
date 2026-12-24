import type { VizSpec } from '@vault/viz-ui';

interface VizPart { toolCallId: string; spec: VizSpec; collapsed?: boolean; replace?: boolean }

/** What a query selects, whatever its order or how many of the notes it loads. */
function selection(spec: VizSpec): string {
  const { sort_by: _by, sort_order: _order, limit: _limit, offset: _offset, ...query } = spec.query;
  return JSON.stringify(Object.entries(query).sort(([a], [b]) => a.localeCompare(b)));
}

function sameTypes(a: VizSpec, b: VizSpec): boolean {
  return JSON.stringify([a.query.types, a.query.where]) === JSON.stringify([b.query.types, b.query.where]);
}

/**
 * The view cards of one answer that another card in it replaces (their tool call ids), so a model that
 * searches, tries again and then presents the result leaves one table, not four.
 *
 * - A search's own card (`collapsed`) gives way to any view the model presented, and to a later search
 *   for the same types.
 * - A presented view gives way to the next one when the model says so (`replace`), and to any later one of
 *   its kind with its title or of the same notes. A board and a calendar of the same notes both stay, and
 *   so do tables of different notes.
 */
export function replacedViews(parts: ReadonlyArray<{ type: string; data?: unknown }>): Set<string> {
  const cards = parts.flatMap((p) => (p.type === 'data-viz' && p.data ? [p.data as VizPart] : []));
  const presented = cards.some((c) => !c.collapsed);
  const replaced = new Set<string>();
  cards.forEach((card, i) => {
    const later = cards.slice(i + 1).filter((c) => !c.collapsed === !card.collapsed);
    const gone = card.collapsed
      ? presented || later.some((c) => sameTypes(c.spec, card.spec))
      : later[0]?.replace === true || later.some((c) => c.spec.kind === card.spec.kind && (c.spec.title === card.spec.title || selection(c.spec) === selection(card.spec)));
    if (gone) replaced.add(card.toolCallId);
  });
  return replaced;
}
