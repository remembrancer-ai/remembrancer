import { syntaxTree } from '@codemirror/language';
import { runScopeHandlers, type EditorView } from '@codemirror/view';
import { EditorSuggest, SuggestModal, type App, type Editor, type EditorPosition, type EditorSuggestContext, type EditorSuggestTriggerInfo, type TFile } from 'obsidian';
import { canStartType, typeMenu, type MenuChoice, type TypeChoice } from '@vault/client-core/lines';

/**
 * The menu of the vault's types (#1030): under the cursor after `#`, or the character the user chose for it,
 * and as a list to pick from for the command. What it offers is shared with the web app (`typeMenu`).
 */

/** A type as the menu shows it. */
export interface TypeOption extends TypeChoice { icon: string | null }

/** What was picked: a type, or null for a new one named `typed`; and where in the text that was typed. */
export interface PickedType { type: string | null; typed: string; from: number; to: number }

/** The character that opens the menu, as it was typed in the settings: the last one that can. Letters, digits and
 *  spaces are text, and brackets start a link. Empty: no menu. */
export const menuCharacter = (typed: string): string => [...typed].filter(char => /^[^\p{L}\p{N}\s[\]`]$/u.test(char)).at(-1) ?? '';

/** Where the character stands that this text of a line ends with a type name after; null when it doesn't. */
function typedAt(before: string, character: string): number | null {
  const at = before.lastIndexOf(character);
  return at >= 0 && /^[\p{L}\p{N}_/-]*$/u.test(before.slice(at + character.length)) && canStartType(before.slice(0, at)) ? at : null;
}

/** Obsidian's editor is CodeMirror's, which its API doesn't say. */
const viewOf = (editor: Editor): EditorView | null => (editor as unknown as { cm?: EditorView }).cm ?? null;

/** What Obsidian calls the parts of a text where a `#` is no tag. */
const NO_TAG = /code|math|comment|frontmatter|link|url|table/;

/** Whether this place is text, by what Obsidian reads there. */
function isText(editor: Editor, at: number): boolean {
  // A cell of a table is an editor of its own in Live Preview.
  if ((editor as { inTableCell?: boolean }).inTableCell === true) return false;
  const state = viewOf(editor)?.state;
  if (state === undefined) return true;
  for (let node: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(state).resolveInner(at, 1); node; node = node.parent) if (NO_TAG.test(node.name)) return false;
  return true;
}

export interface TypeMenuDeps {
  /** The character that opens it; empty for none. */
  character(): string;
  /** The types a node can be made of; none while they are not known. */
  types(): readonly TypeOption[];
  /** Whether a line of this note can become one: not on a page Engine writes. */
  mayUse(file: TFile): boolean;
  pick(editor: Editor, file: TFile, picked: PickedType): void;
}

function drawType(el: HTMLElement, type: TypeChoice, types: readonly TypeOption[]): void {
  const icon = types.find(one => one.name === type.name)?.icon ?? null;
  if (icon !== null) {
    const drawn = el.ownerDocument.createElement('span');
    drawn.className = 'vt-type-icon';
    drawn.textContent = icon;
    el.append(drawn);
  }
  el.append(type.label);
}

const newType = (typed: string): string => `Create type “${typed}”…`;

export class TypeMenu extends EditorSuggest<MenuChoice> {
  constructor(app: App, private readonly deps: TypeMenuDeps) { super(app); }

  /** Null leaves the place to Obsidian's own menus: while the types aren't known, `#` offers its tags. */
  override onTrigger(cursor: EditorPosition, editor: Editor, file: TFile | null): EditorSuggestTriggerInfo | null {
    const character = this.deps.character();
    if (character === '' || file === null) return null;
    const before = editor.getLine(cursor.line).slice(0, cursor.ch);
    const at = typedAt(before, character);
    if (at === null) return null;
    const types = this.deps.types();
    const query = before.slice(at + character.length);
    if (types.length === 0 || typeMenu(types, query).length === 0 || !this.deps.mayUse(file)) return null;
    const start = { line: cursor.line, ch: at };
    return isText(editor, editor.posToOffset(start)) ? { start, end: cursor, query } : null;
  }

  override getSuggestions({ query }: EditorSuggestContext): MenuChoice[] { return typeMenu(this.deps.types(), query); }

  override renderSuggestion(choice: MenuChoice, el: HTMLElement): void {
    const query = this.context?.query ?? '';
    if (choice.kind === 'type') drawType(el, choice.type, this.deps.types());
    else if (choice.kind === 'new') el.textContent = newType(query);
    else {
      const character = this.deps.character();
      el.textContent = `${character}${query}`;
      const note = el.ownerDocument.createElement('span');
      note.className = 'vt-type-note';
      note.textContent = character === '#' ? 'stays a tag' : 'stays as it is';
      el.append(note);
    }
  }

  override selectSuggestion(choice: MenuChoice, event: MouseEvent | KeyboardEvent): void {
    const { context } = this;
    this.close();
    if (context === null) return;
    const { editor, file, start, end, query } = context;
    if (choice.kind === 'word') {
      // Enter after a word that is no type is Enter, as it would be without the menu.
      const view = viewOf(editor);
      if ('key' in event && view !== null) runScopeHandlers(view, event, 'editor');
      return;
    }
    this.deps.pick(editor, file, { type: choice.kind === 'type' ? choice.type.name : null, typed: query, from: editor.posToOffset(start), to: editor.posToOffset(end) });
  }
}

/** Obsidian asks its menus in turn and shows the first that answers, and its own come before a plugin's. For `#` to
 *  offer types before tags, this one is asked first. Obsidian has no call for that: where it keeps them otherwise,
 *  they stay in its order. */
export function askFirst(app: App, menu: TypeMenu): void {
  const menus = (app.workspace as unknown as { editorSuggest?: { suggests?: unknown } }).editorSuggest?.suggests;
  if (!Array.isArray(menus) || !menus.includes(menu)) return;
  menus.splice(menus.indexOf(menu), 1);
  menus.unshift(menu);
}

/** The types to pick from for "Turn line into a node…". */
export class TypePicker extends SuggestModal<MenuChoice> {
  constructor(app: App, private readonly types: readonly TypeOption[], private readonly onPick: (type: string | null, typed: string) => void) {
    super(app);
    this.setPlaceholder('Type of the new node');
  }

  override getSuggestions(query: string): MenuChoice[] { return typeMenu(this.types, query.trim()).filter(choice => choice.kind !== 'word'); }

  override renderSuggestion(choice: MenuChoice, el: HTMLElement): void {
    if (choice.kind === 'type') drawType(el, choice.type, this.types);
    else el.textContent = newType(this.inputEl.value.trim());
  }

  override onChooseSuggestion(choice: MenuChoice): void {
    this.onPick(choice.kind === 'type' ? choice.type.name : null, this.inputEl.value.trim());
  }
}
