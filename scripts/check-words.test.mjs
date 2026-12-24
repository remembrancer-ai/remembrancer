import assert from 'node:assert/strict';
import { test } from 'node:test';
import ts from 'typescript';
import { findInDoc, findInSource } from './check-words.mjs';

const lines = (source, name = 'x.tsx') => findInSource(ts, name, source).map((hit) => hit.line);

test('finds the word in strings, templates and screen text', () => {
  assert.deepEqual(lines("const a = 'Give the note a kind';\nconst b = `No ${n} kind is set`;\nconst c = <p>Notes of the kind</p>;\nconst d = <th>Kind</th>;"), [1, 2, 3, 4]);
});

test('leaves code, comments and queries alone', () => {
  assert.deepEqual(lines("// what kind a note is\nif (x.kind === 'kind') y({ kind: 'table' });\ntype K = 'kind of';\nconst q = 'SELECT kind FROM t WHERE kind = ?';\nconst w = 'any mankind here';"), []);
});

test('in docs, finds a node called a kind and leaves plain English', () => {
  assert.deepEqual(findInDoc('The task kind\nthree kinds of state\nWhat kind of note it is\nthe note types').map((hit) => hit.line), [1, 3]);
});
