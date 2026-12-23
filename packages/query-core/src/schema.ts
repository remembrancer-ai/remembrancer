/**
 * Widget inference + helpers over describe-schema responses.
 *
 * The inference table is canonical — bundles MUST agree. See spec
 * docs/superpowers/specs/2026-05-03-mcp-app-foundations-2-3-design.md.
 */
import type { FieldType, Schema, SchemaField, WidgetValue } from "./types.js";

export function inferWidget(fieldType: FieldType, listItemType?: FieldType): WidgetValue {
  switch (fieldType) {
    case "string": return "text";
    case "enum": return "enum";
    case "number": return "number";
    case "date": return "date";
    case "boolean": return "bool";
    case "reference": return "link";
    case "list":
      if (listItemType === "reference") return "link";
      // string / enum / number / date / boolean → tags
      return "tags";
  }
}

export function widgetForField(field: SchemaField): WidgetValue {
  return field.ui?.widget ?? inferWidget(field.type, field.list_item_type);
}

/**
 * True for a link that stands for a day: its schema fills it in with a date, today's or the day the
 * note was made or changed (`$now`, `$ctime`, `$mtime`, alone or as `:YYYY-MM-DD`, which is the same),
 * so it links to that day's note. The composer's vocabulary has the same rule (`viz-vocab.ts` in chat-core).
 */
export function isLinkedDay(field: SchemaField): boolean {
  return field.type === "reference" && typeof field.default_value === "string" && /^\$(now|ctime|mtime)(:YYYY-MM-DD)?$/.test(field.default_value);
}

/** What a field filters as: its widget, except that a link standing for a day filters as a date
 *  (#890). Engine compares such a link by the day it names. */
export function filterWidgetForField(field: SchemaField): WidgetValue {
  return isLinkedDay(field) ? "date" : widgetForField(field);
}

/** True for fields whose values name other nodes — single references AND
 *  lists of references (task.project). A single reference gets the one-value
 *  typeahead editor; a list gets the table's list editor, which adds or removes
 *  one member at a time (update-node `reference_edit`). */
export function isReferenceField(field: SchemaField): boolean {
  return field.type === "reference" || isReferenceListField(field);
}

/** True for a list of references. A one-value write replaces the whole list, so a
 *  path that writes one value must not run on rows that may hold several (#285). */
export function isReferenceListField(field: SchemaField): boolean {
  return field.type === "list" && field.list_item_type === "reference";
}

export function claimedFields(schema: Schema): SchemaField[] {
  return schema.fields;
}

export function filterableFields(schema: Schema): SchemaField[] {
  return schema.fields.filter(f => widgetForField(f) !== "textarea");
}

/**
 * The fields several types share, as one schema, for a view of more than one type (#890): those every
 * type has with the same kind of value. An enum's values are all of theirs; a link keeps its target
 * type only when they agree on it.
 */
export function sharedSchema(schemas: readonly Schema[]): Schema {
  const [first, ...rest] = schemas;
  const fields = (first?.fields ?? []).flatMap((field): SchemaField[] => {
    const others = rest.map(s => s.fields.find(f => f.name === field.name));
    if (!others.every((f): f is SchemaField => f !== undefined && filterWidgetForField(f) === filterWidgetForField(field))) return [];
    const all = [field, ...others];
    const { enum_values: _values, reference_target: _target, ...shared } = field;
    const values = [...new Set(all.flatMap(f => f.enum_values ?? []))];
    return [{
      ...shared,
      ...(values.length > 0 ? { enum_values: values } : {}),
      ...(field.reference_target !== undefined && all.every(f => f.reference_target === field.reference_target)
        ? { reference_target: field.reference_target } : {}),
    }];
  });
  return { name: schemas.map(s => s.name).join(" + "), display_name: null, fields };
}
