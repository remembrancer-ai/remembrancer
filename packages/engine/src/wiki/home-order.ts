/**
 * Which page is a note's wiki home when more than one could be (#883), as an `ORDER BY`. The
 * query names the page `n` and its `wiki_for` link `r`.
 *
 * A note has one home, until two notes that each had a wiki are merged in Obsidian: it rewrites
 * `wiki_for` on the other note's pages, so both homes now name the kept note. The newest file
 * is then the other note's home, which was just rewritten, and it would take over the kept
 * note's wiki. So the home named after the note comes first (`<title> Wiki`, or
 * `<title> Dossier`), then the newest file. A home may have any title (a renamed project's
 * home keeps its old one), so a title that does not match only loses to one that does.
 *
 * Every query that picks a home uses this, so they all pick the same page.
 */
export const WIKI_HOME_ORDER_SQL = `
  NOT EXISTS (
    SELECT 1 FROM nodes root WHERE root.id = r.resolved_target_id
      AND n.title IN (root.title || ' Wiki', root.title || ' Dossier')
  ),
  n.file_mtime IS NULL, n.file_mtime DESC, n.title ASC`;

/**
 * Pages of homes that were not picked, with their sub-pages: what is left of the other wiki
 * when a note has two. Nothing updates them.
 */
export const LEFTOVER_WIKI_PAGES_SQL = `
  WITH homes AS (
    SELECT n.id, ROW_NUMBER() OVER (PARTITION BY r.resolved_target_id ORDER BY ${WIKI_HOME_ORDER_SQL}) AS pick
    FROM nodes n
    JOIN node_types nt ON nt.node_id = n.id AND nt.schema_type = @wikiType
    JOIN relationships r ON r.source_id = n.id AND r.rel_type = 'wiki_for' AND r.resolved_target_id IS NOT NULL
    WHERE NOT EXISTS (SELECT 1 FROM relationships rp WHERE rp.source_id = n.id AND rp.rel_type = 'wiki_parent')
  ), leftover AS (SELECT id FROM homes WHERE pick > 1)
  SELECT n.id FROM nodes n
  WHERE n.id IN (SELECT id FROM leftover)
    OR (EXISTS (SELECT 1 FROM node_types nt WHERE nt.node_id = n.id AND nt.schema_type = @wikiType)
      AND EXISTS (SELECT 1 FROM relationships rp WHERE rp.source_id = n.id AND rp.rel_type = 'wiki_parent'
        AND rp.resolved_target_id IN (SELECT id FROM leftover)))
  ORDER BY n.file_mtime DESC, n.id`;
