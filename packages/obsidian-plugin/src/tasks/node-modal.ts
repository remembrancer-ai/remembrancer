import { TFile, type App, type Editor } from 'obsidian';
import type { VaultSettings } from '@vault/settings-registry';
import {
  changedFields, formValuesFrom, givenFields, newTaskValues, noteFormModel, partsIn, taskFormModel, type FormValues, type NoteCandidate, type TaskFormState,
} from '@vault/client-core/form';
import { readNode, type TypedLine } from '@vault/client-core/lines';
import { editableFields, type EditableField, type FieldRule } from '../engine/note-types.js';
import { noteTypes } from '../engine/type-key.js';
import { linkCandidates } from './candidates.js';
import { FormModal } from './form-modal.js';
import { frontmatterIn } from './frontmatter.js';
import { dropTyped, movedText, replaceLines } from './line-link.js';
import { guessedValues, guessesFrom } from './open-node.js';
import { NEEDS_TYPES, type TaskWriter } from './task-writer.js';

/** A line in the editor it was read in. */
export interface LinePlace {
  editor: Editor;
  /** The note the line is in. */
  file: TFile;
  line: TypedLine;
}

export interface NodeModalDeps {
  writer: TaskWriter;
  rule(): FieldRule | null;
  vault(): { vault: VaultSettings; timeZone: string | null };
  /** Whether the editor still shows the note the line was read in, and it is still one to write in. */
  shows(place: LinePlace): boolean;
  notify(message: string): void;
  now?(): Date;
}

const SAVE_REFUSED = 'Not saved. The notice says why.';

/**
 * The form for a line that was given a type (#1030): the node's title, taken from the line, the type's
 * fields and the text, which starts with what was under the line. Saving makes the node, and its link
 * goes where the line was. A line that is only a link to a note gives that note the type instead. Until
 * it is saved, nothing is made and the text is as it was.
 */
export class NodeModal extends FormModal {
  protected override readonly mode = 'create';
  protected override readonly heading: string;
  protected override fieldsOnly = false;
  private readonly label: string;
  private fields: readonly EditableField[] = [];
  /** What the line says before and after the link to its node. */
  private around = { before: '', after: '' };
  /** The note the line links to, which gets the type; null when a new one is made. */
  private existing: TFile | null = null;
  /** That note's frontmatter as the dialog read it, which a save is checked against, and the form's values for it. */
  private seen: Record<string, unknown> = {};
  private before: FormValues = {};

  constructor(app: App, private readonly deps: NodeModalDeps, private readonly place: LinePlace, private readonly type: string) {
    super(app);
    this.label = deps.rule()?.types.get(type)?.label ?? type;
    this.existing = this.linked();
    this.heading = this.existing === null ? `New ${this.label}` : `Give “${this.existing.basename}” the type ${this.label}`;
  }

  protected override couldNotOpen(why: string): void { this.deps.notify(`Couldn't open the form: ${why}`); }
  protected override note(): TFile | null { return null; }

  /** The note the line is a link to and nothing else, when there is one. */
  private linked(): TFile | null {
    const { line, file } = this.place;
    const link = line.onFirst ? readNode(line, { fields: [] }, null).link : null;
    const found = link === null ? null : this.app.metadataCache.getFirstLinkpathDest(link, file.path);
    return found !== null && found.extension.toLowerCase() === 'md' ? found : null;
  }

  protected override async read(): Promise<TaskFormState | null> {
    const rule = this.deps.rule();
    if (rule === null) { this.deps.notify(NEEDS_TYPES); return null; }
    const fields = editableFields([this.type], rule);
    if (fields === null) { this.deps.notify(`You can't make a node of the type “${this.label}” here.`); return null; }
    this.fields = fields;
    const { vault, timeZone } = this.deps.vault();
    const isTask = this.type === vault.taskType;
    this.model = isTask ? taskFormModel({ fields }, vault) : noteFormModel(fields, vault);
    const { line } = this.place;
    const said = readNode(line, { fields }, isTask ? vault : null);
    this.around = { before: said.prefix, after: said.blockId === null ? '' : ` ^${said.blockId}` };
    const parts = partsIn(this.deps.now?.() ?? new Date(), timeZone);
    if (this.existing !== null) {
      this.seen = frontmatterIn(await this.app.vault.read(this.existing));
      const types = noteTypes(this.seen[rule.typeKey]);
      if (types.includes(this.type)) {
        if (this.deps.shows(this.place)) dropTyped(this.place.editor, line, null);
        this.deps.notify(`“${this.existing.basename}” has the type ${this.label} already.`);
        return null;
      }
      if (editableFields([...types, this.type], rule) === null) {
        this.deps.notify(`Remembrancer writes the page “${this.existing.basename}” itself, so its type can't be changed.`);
        return null;
      }
      this.fieldsOnly = true;
      this.before = formValuesFrom(this.model, this.seen);
    }
    this.words = { title: 'Title', text: 'Text', save: this.existing !== null ? 'Give the type' : isTask ? 'Create task' : 'Create node' };
    const guesses = guessedValues(guessesFrom(this.app, this.place.file, rule.typeKey, fields, [...noteTypes(this.seen[rule.typeKey]), this.type], this.existing));
    const held = Object.fromEntries(Object.entries(this.seen).filter(([, value]) => value !== null && value !== ''));
    // A link to nothing yet: the node it is for gets made, under that name.
    const named = this.existing === null && line.onFirst && said.link !== null
      && this.app.metadataCache.getFirstLinkpathDest(said.link, this.place.file.path) === null ? said.link : null;
    return {
      title: named === null ? said.title : named.slice(named.lastIndexOf('/') + 1),
      values: newTaskValues({ fields }, this.model, parts, { ...guesses, ...held, ...said.fields }),
      body: named === null ? said.text : readNode({ ...line, first: '' }, { fields }, null).text,
    };
  }

  protected override search(target: string | null, text: string): NoteCandidate[] {
    const { vault } = this.deps.vault();
    const typeKey = this.deps.rule()?.typeKey ?? 'types';
    return linkCandidates(this.app, { typeKey: () => typeKey, vocabulary: () => vault }, target, text);
  }

  protected override async save(state: TaskFormState): Promise<string | null> {
    return this.existing === null ? this.make(state) : this.give(state, this.existing);
  }

  private async make(state: TaskFormState): Promise<string | null> {
    const { editor, file, line } = this.place;
    const created = await this.deps.writer.createNode(this.type, {
      title: state.title, fields: givenFields(this.model, state.values), body: path => movedText(this.app, state.body, file.path, path),
    });
    if (created === null) return SAVE_REFUSED;
    const link = `${this.around.before}${this.app.fileManager.generateMarkdownLink(created.file, file.path)}${this.around.after}`;
    const placed = this.deps.shows(this.place) && replaceLines(editor, line, link);
    this.closeSaved();
    if (placed) editor.focus();
    else this.deps.notify(`Made “${created.file.basename}”. The line changed meanwhile, so it was left as it is.`);
    return null;
  }

  private async give(state: TaskFormState, existing: TFile): Promise<string | null> {
    const fields = changedFields({ fields: this.fields }, this.model, this.before, state.values);
    if (!await this.deps.writer.giveType(existing, this.type, fields, this.seen)) return SAVE_REFUSED;
    if (this.deps.shows(this.place)) {
      const { vault } = this.deps.vault();
      dropTyped(this.place.editor, this.place.line, this.type === vault.taskType ? vault : null);
    }
    this.closeSaved();
    this.place.editor.focus();
    this.deps.notify(`“${existing.basename}” has the type ${this.label} now.`);
    return null;
  }
}
