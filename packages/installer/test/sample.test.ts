import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAnalyzerRunner } from '../src/analyzer.js';
import { createScriptedPrompter } from '../src/prompter.js';
import { SAMPLE_DAY, SAMPLE_PROJECT, SAMPLE_THEME, sampleDatesFor, sampleProjectNote, TIDY_SAMPLE } from '../src/sample.js';
import { runStructureStage } from '../src/structure.js';
import { runVaultStage } from '../src/vault.js';
import { makeTree, realFilesystemHost, removeTrees, REPO_ROOT, SOURCE_ANALYZER } from './helpers.js';

afterEach(removeTrees);

const SAMPLE = join(REPO_ROOT, ...TIDY_SAMPLE);
const analyzer = createAnalyzerRunner(SOURCE_ANALYZER);

interface Note { folder: string; title: string; text: string }

async function notesIn(folder: string): Promise<Note[]> {
  const files = (await readdir(folder, { recursive: true })).map(String).filter(file => file.endsWith('.md')).sort();
  return Promise.all(files.map(async file => ({
    folder: dirname(file), title: basename(file, '.md'), text: await readFile(join(folder, file), 'utf8'),
  })));
}

const linkTargets = (note: Note): string[] => [...note.text.matchAll(/\[\[([^\]|#]+)/g)].map(match => match[1]!);
const daysBetween = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / 86_400_000;

/** A new folder started with the sample on `now`, and what the notes step reads in it. */
async function installedOn(now: Date) {
  const path = join(await makeTree({ 'Keep.md': '# Keep\n' }), 'Try');
  const prompter = createScriptedPrompter({ version: 1, vault: { path, sample: 'tidy' } }, () => {});
  const vault = await runVaultStage({ host: realFilesystemHost(), prompter, analyzer, cwd: '/', dataDir: '/srv/tester/vault-suite-data', repoRoot: REPO_ROOT, now });
  return { path, prompter, vault, notes: await notesIn(path) };
}

describe('the tidy sample (#610)', () => {
  it('needs no review: every note has its kind, and every kind, status and field is found', async () => {
    const { prompter, vault } = await installedOn(new Date(2026, 9, 14));
    const plan = await runStructureStage({ prompter, analyzer, vault });

    const coverage = plan.analysis!.coverage;
    expect(coverage.untyped_files).toBe(0);
    expect(plan.analysis!.needs_review.ambiguous_fields).toEqual([]);
    expect(plan.warnings).toEqual([]);
    expect(plan.analysis!.proposal.schemas.map(schema => schema.name).sort())
      .toEqual(['company', 'daily note', 'meeting', 'note', 'person', 'project', 'task']);
    expect(vault.warnings).toEqual([]);
  });

  it('is about 120 notes, and every link names one of them', async () => {
    const notes = await notesIn(SAMPLE);
    expect(notes.length).toBeGreaterThanOrEqual(110);
    const titles = new Set(notes.map(note => note.title));
    expect(titles.size).toBe(notes.length);
    expect(notes.flatMap(note => linkTargets(note).filter(target => !titles.has(target)).map(target => `${note.title} → ${target}`))).toEqual([]);
  });

  it('writes every date as YYYY-MM-DD, so the copy can move it', async () => {
    const months = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\b|\b\d{1,2}\/\d{1,2}\b/;
    for (const note of await notesIn(SAMPLE)) expect(note.text, note.title).not.toMatch(months);
  });

  it('holds the project and the theme the finish step names', async () => {
    const notes = await notesIn(SAMPLE);
    const project = notes.find(note => note.title === SAMPLE_PROJECT);
    expect(project?.text).toContain('status: in-progress');
    expect(sampleProjectNote('/notes')).toBe(join('/notes', project!.folder, `${project!.title}.md`));
    const about = new Set(notes.filter(note => new RegExp(`${SAMPLE_THEME}|screen reader|wheelchair|large.print|contrast`, 'i').test(note.text))
      .flatMap(note => [note.title, ...linkTargets(note)]));
    for (const title of ['Northwind Online Ordering', 'Harbor and Pine Loyalty Cards', 'Garden Raised Beds', 'Studio Website Refresh']) expect(about).toContain(title);
  });

  it('is brought up to the day it is installed, keeping weekdays and links', async () => {
    for (const now of [new Date(2026, 9, 14, 23, 30), new Date(2027, 2, 30, 0, 15), new Date(2030, 0, 1)]) {
      const { notes, path } = await installedOn(now);
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const titles = new Set(notes.map(note => note.title));
      expect(notes.flatMap(linkTargets).filter(target => !titles.has(target))).toEqual([]);

      // The last daily note is the day before the sample's day, which is today or up to six days ago.
      const daily = notes.filter(note => note.folder === 'Daily').map(note => note.title).sort();
      const since = daysBetween(daily.at(-1)!, today);
      expect(since).toBeGreaterThanOrEqual(1);
      expect(since).toBeLessThanOrEqual(7);
      expect(new Date(daily.at(-1)!).getUTCDay()).toBe(2);
      const meeting = notes.find(note => note.title.endsWith('Northwind kickoff'))!;
      expect(meeting.text).toContain(`date: ${meeting.title.slice(0, 10)}`);
      expect(new Date(meeting.title.slice(0, 10)).getUTCDay()).toBe(1);
      expect((await readdir(path)).sort()).toEqual((await readdir(SAMPLE)).sort());
    }
  });
});

describe('sampleDatesFor', () => {
  it('moves dates by whole weeks and leaves everything else', () => {
    const move = sampleDatesFor(new Date(2026, 9, 27));
    expect(move(`Due ${SAMPLE_DAY}, was [[2026-08-17 Kickoff]]; 9:00 to 13:00, $1,850, 4.5 to 1`))
      .toBe('Due 2026-10-21, was [[2026-08-24 Kickoff]]; 9:00 to 13:00, $1,850, 4.5 to 1');
    expect(sampleDatesFor(new Date(2026, 9, 20))(SAMPLE_DAY)).toBe(SAMPLE_DAY);
  });
});
