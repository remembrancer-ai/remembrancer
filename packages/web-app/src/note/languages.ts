import type { StreamParser } from '@codemirror/language';

/** A language whose code gets colors. Each comes with the page only once a text has some of it. */
export interface CodeLanguage { name: string; load: () => Promise<StreamParser<unknown>> }

/** By what is written after the fence. */
const LANGUAGES: ReadonlyArray<readonly [names: string, load: CodeLanguage['load']]> = [
  ['typescript ts tsx mts cts', async () => (await import('@codemirror/legacy-modes/mode/javascript')).typescript],
  ['javascript js jsx mjs cjs', async () => (await import('@codemirror/legacy-modes/mode/javascript')).javascript],
  ['json jsonc json5 jsonl', async () => (await import('@codemirror/legacy-modes/mode/javascript')).json],
  ['bash sh shell zsh console', async () => (await import('@codemirror/legacy-modes/mode/shell')).shell],
  ['yaml yml', async () => (await import('@codemirror/legacy-modes/mode/yaml')).yaml],
  ['sql sqlite', async () => (await import('@codemirror/legacy-modes/mode/sql')).sqlite],
  ['postgres postgresql pgsql', async () => (await import('@codemirror/legacy-modes/mode/sql')).pgSQL],
  ['mysql', async () => (await import('@codemirror/legacy-modes/mode/sql')).mySQL],
  ['python py', async () => (await import('@codemirror/legacy-modes/mode/python')).python],
  ['html vue svelte', async () => (await import('@codemirror/legacy-modes/mode/xml')).html],
  ['xml svg plist', async () => (await import('@codemirror/legacy-modes/mode/xml')).xml],
  ['css', async () => (await import('@codemirror/legacy-modes/mode/css')).css],
  ['scss sass', async () => (await import('@codemirror/legacy-modes/mode/css')).sCSS],
  ['less', async () => (await import('@codemirror/legacy-modes/mode/css')).less],
  ['c h', async () => (await import('@codemirror/legacy-modes/mode/clike')).c],
  ['cpp c++ hpp', async () => (await import('@codemirror/legacy-modes/mode/clike')).cpp],
  ['java', async () => (await import('@codemirror/legacy-modes/mode/clike')).java],
  ['csharp cs c#', async () => (await import('@codemirror/legacy-modes/mode/clike')).csharp],
  ['kotlin kt', async () => (await import('@codemirror/legacy-modes/mode/clike')).kotlin],
  ['scala', async () => (await import('@codemirror/legacy-modes/mode/clike')).scala],
  ['dart', async () => (await import('@codemirror/legacy-modes/mode/clike')).dart],
  ['go golang', async () => (await import('@codemirror/legacy-modes/mode/go')).go],
  ['rust rs', async () => (await import('@codemirror/legacy-modes/mode/rust')).rust],
  ['ruby rb', async () => (await import('@codemirror/legacy-modes/mode/ruby')).ruby],
  ['perl pl', async () => (await import('@codemirror/legacy-modes/mode/perl')).perl],
  ['lua', async () => (await import('@codemirror/legacy-modes/mode/lua')).lua],
  ['r', async () => (await import('@codemirror/legacy-modes/mode/r')).r],
  ['matlab octave', async () => (await import('@codemirror/legacy-modes/mode/octave')).octave],
  ['lisp', async () => (await import('@codemirror/legacy-modes/mode/commonlisp')).commonLisp],
  ['powershell ps1', async () => (await import('@codemirror/legacy-modes/mode/powershell')).powerShell],
  ['dockerfile docker', async () => (await import('@codemirror/legacy-modes/mode/dockerfile')).dockerFile],
  ['toml', async () => (await import('@codemirror/legacy-modes/mode/toml')).toml],
  ['ini properties env conf', async () => (await import('@codemirror/legacy-modes/mode/properties')).properties],
  ['nginx', async () => (await import('@codemirror/legacy-modes/mode/nginx')).nginx],
  ['diff patch', async () => (await import('@codemirror/legacy-modes/mode/diff')).diff],
];
const BY_NAME = new Map(LANGUAGES.flatMap(([names, load]) => { const all = names.split(' '); return all.map((one): [string, CodeLanguage] => [one, { name: all[0]!, load }]); }));

/** The language named after a fence, as in `ts title="x"`; null for one without colors. */
export const languageNamed = (info: string): CodeLanguage | null => BY_NAME.get(/^[^\s{,]*/.exec(info.trim())![0].toLowerCase()) ?? null;
