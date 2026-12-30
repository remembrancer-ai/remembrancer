import { LanguageDescription, LanguageSupport, StreamLanguage } from '@codemirror/language';
import { highlightCode, tagHighlighter, tags } from '@lezer/highlight';
import { languageNamed, type CodeLanguage } from './languages.js';

/** The colors of code, in the editor and the reading view. The classes count only inside a block of code (app.css). */
export const codeColors = tagHighlighter([
  { tag: [tags.keyword, tags.modifier, tags.self], class: 'code-key' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp, tags.attributeValue], class: 'code-text' },
  { tag: [tags.number, tags.bool, tags.atom, tags.null], class: 'code-value' },
  { tag: tags.comment, class: 'code-note' },
  { tag: [tags.definition(tags.variableName), tags.standard(tags.variableName), tags.function(tags.variableName), tags.typeName, tags.className, tags.tagName], class: 'code-name' },
  { tag: [tags.propertyName, tags.attributeName], class: 'code-field' },
  // The fences are marks of the text, not of the code: they have a look already.
  { tag: tags.meta, class: 'code-note' }, { tag: tags.processingInstruction, class: 'code-fence' },
  { tag: tags.inserted, class: 'code-text' }, { tag: tags.deleted, class: 'code-gone' },
]);

/** Each language once: the editor reads a text again when the one it is given is another. */
const known = new Map<string, LanguageDescription>();
export function describe({ name, load }: CodeLanguage): LanguageDescription {
  const was = known.get(name);
  if (was) return was;
  const made = LanguageDescription.of({ name, load: async () => {
    const parser = await load();
    // Only its colors: a new line starts where the one above it does, as in Obsidian, not where the language would put it.
    return new LanguageSupport(StreamLanguage.define({ ...parser, indent: undefined, tokenTable: { ...parser.tokenTable, property: tags.propertyName } }));
  } });
  known.set(name, made);
  return made;
}

/** What the editor reads the code after a fence with. */
export const codeLanguage = (info: string): LanguageDescription | null => { const found = languageNamed(info); return found && describe(found); };

export type Colored = ReadonlyArray<{ text: string; look: string }>;

/** Code in parts, each with its color. */
export async function colored(text: string, language: CodeLanguage): Promise<Colored> {
  const { language: { parser } } = await describe(language).load(), parts: Array<{ text: string; look: string }> = [];
  highlightCode(text, parser.parse(text), codeColors, (part, look) => { parts.push({ text: part, look }); }, () => { parts.push({ text: '\n', look: '' }); });
  return parts;
}
