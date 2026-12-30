import { controlFor, formValue, isEmptyValue, type EditableField } from '../fields/index.js';
import type { FormValues } from './form-model.js';
import type { NoteCandidate } from './LinkPicker.js';

/**
 * What a node's link fields probably say, from the node that is open while it is made or edited
 * (#1060): a task made while a project is open most likely belongs to that project. No model and no
 * search: it reads the open node alone. A guess is only ever shown in a form, to be changed or
 * cleared before it is saved.
 */

/** The node that is open: the link to it as it is written (`[[Note]]`), its types and its fields. */
export interface OpenNode {
  link: string;
  types: readonly string[];
  fields: Readonly<Record<string, unknown>>;
}

/**
 * The guesses for a node of `types`, by field. For each of its link fields that has no default of its
 * own: the open node, when it has the type the field links to; else the one link the open node holds in
 * the same field. None for a field that links to the node's own type: a task made while another is
 * open is not blocked by it. None for one that may link to anything, which says nothing about what fits.
 */
export function guessedLinks(fields: readonly EditableField[], types: readonly string[], open: OpenNode | null): FormValues {
  if (open === null) return {};
  return Object.fromEntries(fields.flatMap((field): Array<[string, string]> => {
    const control = controlFor(field);
    if (control.kind !== 'link' || control.target === null || types.includes(control.target) || !isEmptyValue(field.defaultValue)) return [];
    if (open.types.includes(control.target)) return [[field.name, open.link]];
    const held = formValue({ ...control, many: true }, open.fields[field.name]) as string[];
    return held.length === 1 ? [[field.name, held[0]!]] : [];
  }));
}

/** The nodes offered for a field with its guess at the top, for a node that is there already: a guess
 *  is not put in its fields, where it could be saved unnoticed with another change. */
export function guessFirst(guess: NoteCandidate | null, found: readonly NoteCandidate[]): NoteCandidate[] {
  return guess === null ? [...found] : [guess, ...found.filter(({ link }) => link !== guess.link)];
}
