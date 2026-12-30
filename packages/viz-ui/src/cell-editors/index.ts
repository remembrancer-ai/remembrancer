/**
 * Per-widget inline cell editors for the viz table.
 *
 * Each editor: ({ initial, field, schema?, onSubmit, onCancel })
 * where onSubmit(raw: unknown) / onCancel().
 *
 * editorForField(field, value) dispatches to the correct editor component, by the field's widget and,
 * for a list, by its choices or its items.
 */
export { TextCellEditor } from "./TextCellEditor.js";
export { EnumCellEditor } from "./EnumCellEditor.js";
export { ChoicesCellEditor } from "./ChoicesCellEditor.js";
export { ItemsCellEditor } from "./ItemsCellEditor.js";
export { DateCellEditor } from "./DateCellEditor.js";
export { BoolCellEditor } from "./BoolCellEditor.js";
export { ReferenceCellEditor } from "./ReferenceCellEditor.js";
export { ReferenceListCellEditor } from "./ReferenceListCellEditor.js";
export type { ReferenceListCellEditorProps } from "./ReferenceListCellEditor.js";
// CellEditorProps: canonical definition in types.ts; re-exported here for convenience.
export type { CellEditorProps } from "./types.js";

import { TextCellEditor } from "./TextCellEditor.js";
import { EnumCellEditor } from "./EnumCellEditor.js";
import { ChoicesCellEditor } from "./ChoicesCellEditor.js";
import { ItemsCellEditor } from "./ItemsCellEditor.js";
import { DateCellEditor } from "./DateCellEditor.js";
import { BoolCellEditor } from "./BoolCellEditor.js";
import { ReferenceCellEditor } from "./ReferenceCellEditor.js";
import { widgetForField, type SchemaField, type WidgetValue } from "@vault/query-core";
import type { CellEditorProps } from "./types.js";
import type { ComponentType } from "react";

/**
 * Returns the editor component for a given widget value.
 */
export function cellEditorFor(widget: WidgetValue | string): ComponentType<CellEditorProps> {
  switch (widget) {
    case "enum":
      return EnumCellEditor;
    case "date":
      return DateCellEditor;
    case "bool":
      return BoolCellEditor;
    case "link":
      return ReferenceCellEditor;
    case "text":
    case "number":
    case "textarea":
    case "tags":
    default:
      return TextCellEditor;
  }
}

/**
 * The editor for a field's value. A list of choices with none to offer is typed, as other lists are.
 * A value can be a list where no type says so: a field none of the node's types has is drawn as text.
 */
export function editorForField(field: SchemaField, value?: unknown): ComponentType<CellEditorProps> {
  if (field.type === "list" && field.list_item_type === "enum" && field.enum_values?.length) return ChoicesCellEditor;
  const Editor = cellEditorFor(widgetForField(field));
  return Editor === TextCellEditor && (field.type === "list" || Array.isArray(value)) ? ItemsCellEditor : Editor;
}
