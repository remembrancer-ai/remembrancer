import type { RefCandidate, SchemaField } from "@vault/query-core";

/**
 * CellEditorProps — shared interface implemented by all per-widget cell editors.
 * Single canonical definition; imported by all editor files.
 */
export interface CellEditorProps {
  initial: unknown;
  field: SchemaField;
  schema?: unknown;
  /**
   * The value is final for this cell. `meta.via === "enter"` marks a deliberate
   * Enter keypress, as opposed to a mouse pick, a blur or a Tab — the draft row
   * treats Enter as "make this row" wherever it is pressed, while a pick only
   * stages. Real rows commit either way, so they can ignore `meta`.
   */
  onSubmit: (raw: unknown, meta?: { via?: "enter" }) => void;
  onCancel: () => void;
  /** The types whose field this is. A list of choices offers to add one to them; without, it doesn't. */
  types?: readonly string[];
  /** For a link: the node to list first, before anything is typed. */
  offer?: RefCandidate;
  /** Why the last value sent was refused, while the editor stays open for another try. */
  error?: unknown;
  /**
   * Stage the value WITHOUT committing it, when the host cell supports staging.
   * Only the draft row does: its cells live in local draft state until the single
   * create goes out. Editors use it for Tab, so Tab-ing through the draft row can
   * never create the node (design Part B: "Tab never creates"). Absent for real
   * rows — there Tab keeps committing, which is long-standing behavior.
   */
  onStage?: (raw: unknown) => void;
}
