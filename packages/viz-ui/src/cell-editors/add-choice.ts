import type { Client, Envelope } from "@vault/query-core";
import { schemasChanged } from "../schemas-changed.js";
import { itemsOf, itemText } from "./list-items.js";

/** Where a new choice of a field goes, as on the web app's Schema page (#1077). */
interface ChoicePlace {
  /** The type, when it has choices of its own; null for the field's, which the types without their own use. */
  type: string | null;
  choices: readonly string[];
  /** Says the choices, and their groups if they have any, are still the ones that were read. */
  guards: { expected_enum_groups_hash?: string; expected_global_enum_groups_hash?: string };
}

function dataOf<T>(reply: Envelope<T>): T {
  if (!reply.ok) throw new Error(reply.error.message);
  return reply.data;
}

/**
 * Of the node's types that have the field, the one that has the most of what is ticked among its choices:
 * Engine takes a list only when one type has every value in it, never a mix of two types' (`choicesStandTogether`).
 */
export async function choicePlace(client: Client, field: string, types: readonly string[], ticked: readonly string[]): Promise<ChoicePlace> {
  // A node can have a type nobody defined: it has no fields, and is no reason to stop.
  const read = (await Promise.all(types.map((type) => client.describeSchema(type, ["overrides", "classification"]))))
    .flatMap((reply) => (!reply.ok && reply.error.code === "NOT_FOUND" ? [] : [dataOf(reply)]));
  const having = read.flatMap((type) => type.fields.filter((f) => f.name === field && f.enum_values !== undefined).map((claim) => ({ type, claim })));
  const has = ({ claim }: (typeof having)[number]): number => ticked.filter((value) => claim.enum_values!.includes(value)).length;
  const at = having.sort((a, b) => has(b) - has(a))[0];
  if (!at) throw new Error(`${field} has no choices on this node's types any more.`);
  const own = at.claim.enum_values_override;
  if (own) {
    const seen = at.type.classification?.fields[field];
    const guards = seen && "global_definition_hash" in seen
      ? { expected_enum_groups_hash: seen.definition_hash, expected_global_enum_groups_hash: seen.global_definition_hash } : {};
    return { type: at.type.name, choices: own, guards };
  }
  const shared = dataOf(await client.describeGlobalField(field)) as { enum_values?: string[] | null; enum_groups_hash?: string };
  return { type: null, choices: shared.enum_values ?? [], guards: shared.enum_groups_hash ? { expected_enum_groups_hash: shared.enum_groups_hash } : {} };
}

interface Group { reason?: string; field?: string; count?: number; message?: string; invalid_values?: Array<{ value: string; stored_as?: string }> }

/** A type's own choices can't change while a node of it has a value that is none of them, so the message names it. */
function refusal(field: string, error: { message: string; details?: unknown }): string {
  const groups = (error.details as { groups?: Group[] } | undefined)?.groups ?? [];
  const stray = groups.find((group) => group.reason === "ENUM_INVALID" && group.field === field && group.invalid_values?.length);
  if (!stray) return groups[0]?.message ?? error.message;
  // Engine names a list as it is stored, in JSON.
  const values = stray.invalid_values!.map(({ value, stored_as }) => (stored_as === "list" ? itemsOf(JSON.parse(value)).map(itemText).join(" + ") : value)).join(", ");
  return `${stray.count === 1 ? "1 node has" : `${stray.count} nodes have`} a value in ${field} that isn't one of the choices: ${values}. Change ${stray.count === 1 ? "it" : "those"} first.`;
}

/** Adds a choice after the others, or throws why it can't, unless it is one by now, and has every view read the types again. */
export async function addChoice(client: Client, field: string, types: readonly string[], ticked: readonly string[], choice: string): Promise<void> {
  const { type, choices, guards } = await choicePlace(client, field, types, ticked);
  if (!choices.includes(choice)) {
    const next = [...choices, choice];
    const reply = type === null
      ? await client.updateGlobalField!({ name: field, enum_values: next, ...guards })
      : await client.updateSchema!({ name: type, update_field_claims: [{ field, enum_values_override: next, ...guards }] });
    if (!reply.ok) throw new Error(refusal(field, reply.error));
  }
  schemasChanged();
}
