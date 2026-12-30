import { markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { StateField, type EditorState } from '@codemirror/state';
import { commentsIn } from '@vault/chat-ui/markdown';

/** Comments (`%% … %%` and `<!-- … -->`, #1055). The reading view hides them, and its rules say where they are; the editor draws nothing in them. */

type Tree = ReturnType<typeof syntaxTree>;
type Spans = ReturnType<typeof commentsIn>;

function codeIn(tree: Tree): Spans {
  const code: Array<Spans[number]> = [];
  tree.iterate({ enter: ({ name, from, to }) => { if (!/^(?:FencedCode|CodeBlock|InlineCode)$/.test(name)) return true; code.push({ start: from, end: to }); return false; } });
  return code;
}

/** Where a text's comments are. Its code is where the editor's parser finds it: the reading view's takes too long to run at every letter. */
export const commentsOf = (text: string, tree: Tree): Spans => commentsIn(text, (one) => codeIn(one === text ? tree : markdownLanguage.parser.parse(one)));

export const isWithin = (spans: Spans, at: number): boolean => spans.some(({ start, end }) => at >= start && at < end);

const find = (state: EditorState): { tree: Tree; spans: Spans } => { const tree = syntaxTree(state); return { tree, spans: commentsOf(state.doc.toString(), tree) }; };

export const comments = StateField.define<{ tree: Tree; spans: Spans }>({
  create: find,
  update: (was, { docChanged, state }) => (docChanged || syntaxTree(state) !== was.tree ? find(state) : was),
});

export const inComment = (state: EditorState, at: number): boolean => isWithin(state.field(comments, false)?.spans ?? [], at);
