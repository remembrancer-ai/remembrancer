import { describe, expect, it } from 'vitest';
import { DOMAINS, descriptorsFor } from '../src/index.js';
import { FEATURES } from '../src/features.js';
import { SETTING_DETAILS, SETTING_LABELS } from '../src/words.js';

const ALL = DOMAINS.flatMap(domain => descriptorsFor(domain));
const id = (d: { domain: string; key: string }): string => `${d.domain}.${d.key}`;

describe('the words of the settings (docs/words.md)', () => {
  it('gives every setting a name for the settings screen, and names none that is gone', () => {
    expect(ALL.filter(d => !d.label).map(id)).toEqual([]);
    const known = new Set(ALL.map(id));
    for (const table of [SETTING_LABELS, SETTING_DETAILS]) {
      expect(Object.entries(table).flatMap(([domain, keys]) => Object.keys(keys).map(key => `${domain}.${key}`)).filter(key => !known.has(key))).toEqual([]);
    }
  });

  it('describes each one in a short plain sentence or two, with the rest under details', () => {
    const long = ALL.filter(d => d.description.split(/\s+/).length > 30);
    expect(long.map(id)).toEqual([]);
    // Names from the code, an old way of saying "empty", and issue numbers belong in neither.
    const code = ALL.filter(d => /#\d|\bnull\b|LLM|max_tokens|OPT-IN/.test(`${d.label} ${d.description}`));
    expect(code.map(id)).toEqual([]);
  });

  it('tells apart the settings that stand together: those of one feature, and the types and the fields of the vault map', () => {
    const groups: Record<string, readonly string[]> = Object.fromEntries(FEATURES.map(f => [f.feature, f.keys]));
    const vault = descriptorsFor('vault').map(d => d.key);
    groups.types = vault.filter(key => key.endsWith('Type'));
    groups.fields = vault.filter(key => !key.endsWith('Type'));
    const alike = Object.entries(groups).flatMap(([group, keys]) => {
      const labels = keys.map(key => ALL.find(d => d.key === key)!.label!);
      return labels.filter((label, i) => labels.indexOf(label) !== i).map(label => `${group}: ${label}`);
    });
    expect(alike).toEqual([]);
  });
});
