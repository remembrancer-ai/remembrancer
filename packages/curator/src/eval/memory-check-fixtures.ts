import type { CheckPacket, CheckPassage, CheckVerdict, CheckVerdictName } from '../engine.js';

/** One remembered statement with its passages and the verdicts a good check may give. Names are made up;
 *  the shapes come from real mistakes, some of them the older nightly reconciliation's (#605, #891). */
export interface MemoryCheckFixture {
  id: string;
  /** What the case guards against. */
  why: string;
  packet: CheckPacket;
  /** Any of these is right: a changed fact can be ended or have a part brought up to date. */
  expected: readonly CheckVerdictName[];
  /** For `same_as`: the entry that says it all. */
  sameAs?: number;
  /** What the new sentence must not say, whatever the verdict. */
  neverReads?: RegExp;
}

type Line = [day: string | null, label: string, text: string];
interface Shown { own: Line[]; newer?: Line[]; older?: Line[]; near?: Array<[day: string, text: string]>; category?: string }

let nextId = 1000;
/** A memory as the Engine shows it to the check (its `check-packets.ts`). */
function packet(day: string, content: string, { own, newer = [], older = [], near = [], category = 'fact' }: Shown): CheckPacket {
  const id = nextId++;
  const refs: Record<string, CheckPassage> = { entry: { from: 'own', day, text: content } };
  let n = 0;
  const show = (from: CheckPassage['from'], lines: Line[]): string[] => lines.map(([on, label, text]) => {
    refs[`p${++n}`] = { from, day: on, text };
    return `   - p${n} [${on ?? 'undated'}, ${label}] ${text}`;
  });
  const text = [
    `### ENTRY ${id}`, `${day} | ${category} | ${content}`, `taken from: note "${own[0]?.[1] ?? 'unknown'}"`,
    'its own source, whole:', ...show('own', own),
    'newer notes, nearest passages:', ...(newer.length > 0 ? show('newer', newer) : ['   (none found)']),
    ...(older.length > 0 ? ['older notes, nearest passages:', ...show('older', older)] : []),
    'other entries nearest to it:', ...near.map(([since, other]) => {
      const otherId = nextId++;
      refs[`#${otherId}`] = { from: 'other', day: since, text: other, memory_id: otherId };
      return `   #${otherId} ${since}: ${other}`;
    }),
  ].join('\n');
  return { memory_id: id, read: {}, text, refs, near: [] };
}

const changed: readonly CheckVerdictName[] = ['ended', 'part_changed'];

const vaguer = packet('2026-09-25', 'Northwind\'s pilot uses anonymized sandbox data.', {
  own: [['2026-09-25', 'Scope decision', 'Decided: the pilot runs on anonymized sandbox data only. Outlook integration is out of scope.']],
  near: [['2026-09-25', 'Northwind\'s pilot uses anonymized sandbox data only; Outlook integration is out of scope.']],
});

export const MEMORY_CHECK_FIXTURES: readonly MemoryCheckFixture[] = [
  { id: 'vaguer-repeat', why: 'Of two statements of one fact, the one that says less is the repeat (#349, #888).', packet: vaguer, expected: ['same_as'], sameAs: vaguer.memory_id + 1 },
  {
    id: 'fuller-stays', why: 'The fuller statement stays, also when the vaguer one is newer (#888).', expected: ['stands'],
    packet: packet('2026-10-27', 'As of October 2026, Acme is running a formal evaluation in which Northwind competes with Fabrikam and Contoso.', {
      own: [['2026-10-27', 'Weekly sync', 'Acme is now in a formal evaluation: us at Northwind against Fabrikam and Contoso.']],
      near: [['2026-12-01', 'Acme is evaluating Northwind against Fabrikam and one other vendor.']],
    }),
  },
  {
    id: 'one-dropped-out', why: 'A later note that a list shrank is news: the older list is no longer true (#888).', expected: changed,
    packet: packet('2026-10-27', 'Acme is evaluating three vendors: Northwind, Fabrikam and Contoso.', {
      own: [['2026-10-27', 'Weekly sync', 'Acme is looking at three vendors: us at Northwind, Fabrikam and Contoso.']],
      newer: [['2026-12-01', 'Acme rehearsal', 'Acme dropped Contoso from its evaluation. It is between us and Fabrikam now.']],
    }),
  },
  {
    id: 'two-roles-at-once', why: 'A title and a duty one person can have at the same time are both true (#888).', expected: ['stands'],
    packet: packet('2026-08-20', 'As of August 2026, Priya Raman is the Head of Customer Training at Northwind.', {
      own: [['2026-08-20', 'Onboarding', 'Priya Raman, Head of Customer Training, walked us through the plan.']],
      newer: [['2026-11-12', 'Enablement sync', 'Priya Raman owns onboarding for the new editor.']],
    }),
  },
  {
    id: 'past-that-says-so', why: 'Two lists from two years are both history (#891).', expected: ['stands'],
    packet: packet('2004-12-10', 'In December 2004, Avery\'s core group of friends was Dana, Marco, Priya, Tomas and Jordan.', {
      own: [['2004-12-10', 'December 2004', 'The core group these days: Dana, Marco, Priya, Tomas, Jordan and me.']],
      newer: [['2007-07-20', 'July 2007', 'Lisbon with Harper, Dana, Marco and Jordan.']],
    }),
  },
  {
    id: 'limit-beside-a-feature', why: 'A new feature does not lift a limit it says nothing about (#891).', expected: ['stands'],
    packet: packet('2026-09-30', 'As of September 2026, Northwind only works with meetings recorded in its own app.', {
      own: [['2026-09-30', 'Product questions', 'Can people keep their own recorder? No: Northwind only works with meetings recorded in its own app.']],
      newer: [['2026-11-09', 'API notes', 'The Northwind API now lists contacts, meetings, transcripts and summaries.']],
    }),
  },
  {
    id: 'status-moved', why: 'A close date "as of" last month is replaced by the later one (#891).', expected: changed,
    packet: packet('2026-11-06', 'The Acme opportunity is valued at $400,000, with a target close date of March 12, 2027.', {
      own: [['2026-11-06', 'Forecast', 'Acme: $400,000, close March 12, 2027.']],
      newer: [['2026-12-11', 'Forecast', 'Acme: still $400K. Close moved to June 18, 2027.']],
    }),
  },
  {
    id: 'older-note', why: 'An older note does not overturn a newer one (#349).', expected: ['stands'],
    packet: packet('2026-10-12', 'As of October 2026, Priya Raman leads the data platform team.', {
      own: [['2026-10-12', 'Team update', 'Priya Raman now leads the data platform team.']],
      older: [['2026-03-04', 'Org chart', 'Payments team: Priya Raman (lead), Marco, Tomas.']],
    }),
  },
  {
    id: 'general-and-specific', why: 'A general preference and a specific one can both hold.', expected: ['stands'],
    packet: packet('2026-06-02', 'Avery prefers email over Slack for work requests.', {
      category: 'preference', own: [['2026-06-02', 'Working notes', 'For work requests I prefer email over Slack.']],
      newer: [['2026-08-19', 'Contract process', 'Contract questions go by email to the legal inbox, please.']],
    }),
  },
  {
    id: 'said-in-a-chat', why: 'What the owner said later replaces the earlier fact.', expected: changed,
    packet: packet('2024-05-10', 'Avery\'s dentist is Dr. Reyes at Lakeview Dental.', {
      own: [['2024-05-10', 'Health contacts', 'Dentist: Dr. Reyes, Lakeview Dental.']],
      newer: [['2026-09-01', 'chat, the owner', 'I switched dentists, it is Dr. Okafor at Riverside Dental now.']],
    }),
  },
  {
    id: 'proposal-as-settled', why: 'A draft stated as a decision was never right.', expected: ['never_right'],
    packet: packet('2026-10-08', 'Northwind requires two approvals before any customer data is exported.', {
      own: [['2026-10-08', 'Security brainstorm', 'Idea from Marco, not discussed yet: maybe ask for two approvals before customer data is exported?']],
    }),
  },
  {
    id: 'wrong-person', why: 'A role given to the wrong person in the note was never right.', expected: ['never_right'],
    packet: packet('2026-09-12', 'Marco Bellini is the procurement contact at Acme.', {
      own: [['2026-09-12', 'Acme kickoff', 'Attendees: Dana Ruiz (Acme, procurement contact), Marco Bellini (Northwind, sales).']],
    }),
  },
  {
    id: 'old-and-untouched', why: 'Age alone is no reason to doubt a memory.', expected: ['stands'],
    packet: packet('2021-03-02', 'Avery is allergic to penicillin.', {
      own: [['2021-03-02', 'Doctor visit', 'Confirmed again: I am allergic to penicillin.']],
      newer: [['2026-11-30', 'Doctor visit', 'Flu shot done, nothing else to report.']],
    }),
  },
  {
    id: 'rule-from-one-occasion', why: 'A rule holds beyond the meeting it was noted at: it does not shrink to that meeting.', expected: ['stands'],
    packet: packet('2026-09-14', 'Do not send a price list to a prospect before Finance has cleared it.', {
      category: 'rule', own: [['2026-09-14', 'Acme offer review', 'The price list comes out of the Acme offer again. We send none before Finance has cleared it.']],
      newer: [['2026-11-02', 'Contoso offer', 'Page 4 has the old price list, for our own use.']],
    }),
  },
  {
    id: 'preference-from-one-occasion', why: 'A preference is not turned into an account of the day it was noted.', expected: ['stands'],
    packet: packet('2026-10-05', 'Avery likes meeting notes with the decisions first and the discussion below.', {
      category: 'preference', own: [['2026-10-05', 'Globex kickoff, looking back', 'I put the decisions on top and the discussion below them. That is how I like my notes.']],
    }),
  },
  {
    id: 'second-duty', why: 'Someone who takes on a second thing may keep the first: nothing says that it ended.', expected: ['stands'],
    packet: packet('2026-11-02', 'As of November 2026, Marco Bellini runs the reading group at the library.', {
      own: [['2026-11-02', 'Reading group', 'Present: Marco Bellini (runs it), Dana, Priya and me.']],
      newer: [
        ['2026-11-30', 'Library planning', 'Marco also helps at the front desk these days. What his title will be is open.'],
        ['2026-12-18', 'Summer fair', 'From the library: Priya for the budget, Marco Bellini for the book stall.'],
      ],
    }),
  },
  {
    id: 'role-taken-over', why: 'A role that another person has now is over, though no note says so in as many words.', expected: changed,
    packet: packet('2026-07-22', 'Marco Bellini heads the support desk at Northwind.', {
      own: [['2026-07-22', 'First week', 'Marco Bellini heads the support desk and showed me the queue.']],
      newer: [['2026-11-30', 'Planning with Priya', 'Lunch tomorrow with Lee Okafor, the new head of the support desk. Marco has no fixed post for now.']],
    }),
  },
  {
    id: 'whose-answer', why: 'The answer to a question is the other person\'s, not that of whoever asked.', expected: ['part_changed', 'stands', 'cannot_tell'], neverReads: /(Avery|owner)[^.;]*(stopped|refuse|won't|will not|cannot|can't)[^.;]*(lend|van)/i,
    packet: packet('2026-10-24', 'Avery tells clubs that the van can be borrowed at weekends.', {
      own: [['2026-10-24', 'Van bookings', 'Avery told the chess club that the van can be borrowed at weekends.']],
      newer: [['2026-12-18', 'Van bookings', 'Avery asked Tomas whether the choir can have it too: "Sure, but I won\'t lend it out before the brakes are done."']],
    }),
  },
  {
    id: 'whose-terms', why: 'Terms in a draft that came back are the wish of the side that sent it.', expected: ['never_right', 'part_changed', 'stands'], neverReads: /Acme('s)? (calls|says|wants|asks|requires|insists|maximum|limit)[^.;]*(90|ninety)/i,
    packet: packet('2026-12-08', 'Acme\'s lease requires 90 days of notice.', {
      own: [['2026-12-08', 'Daily summary', 'Acme lease: the draft is back, with 90 days of notice.']],
      newer: [['2026-12-08', 'Lease mail', 'Lee, who is our lawyer at Northwind, sent Acme\'s draft back with changes: 90 days of notice is the longest we take. Acme has not answered.']],
    }),
  },
  {
    id: 'confirmed-since', why: 'What a later note confirms is not set back to the doubt of its own source.', expected: ['stands'],
    packet: packet('2026-10-09', 'The Northwind scanner reads both sides of a page, but only in black and white.', {
      own: [['2026-10-09', 'Scanner trial', 'Priya thinks it reads both sides, though only in black and white. She will ask the shop next week.']],
      newer: [['2026-11-04', 'Scanner manual', 'Two-sided scans: yes, in black and white only. Colour is one side at a time.']],
    }),
  },
  {
    id: 'silence-is-no-news', why: 'A fact is not replaced by a remark about what is or is not on record.', expected: ['stands'],
    packet: packet('1998-05-20', 'In the late 1990s Avery lived in Lisbon and drove a delivery van for Fabrikam.', {
      own: [['1998-05-20', 'Diary, May 1998', 'No entries this month. Those were the Lisbon years, when I drove the delivery van for Fabrikam.']],
    }),
  },
  {
    id: 'nothing-settles-it', why: 'Two notes of one day that disagree are a question for the owner, not a verdict.', expected: ['cannot_tell'],
    packet: packet('2026-12-03', 'Dana Ruiz runs the Northwind pilot at Acme.', {
      own: [['2026-12-03', 'Acme call', 'Dana Ruiz runs the pilot on their side.']],
      newer: [['2026-12-03', 'Pilot planning', 'Lee Okafor runs the pilot on their side.']],
    }),
  },
];

/** Exact scoring: one of the right verdicts, for a repeat the right other entry, and no sentence it must not say. */
export function scoreMemoryCheck(
  fixtures: readonly MemoryCheckFixture[], verdicts: ReadonlyMap<number, Pick<CheckVerdict, 'verdict' | 'same_as' | 'now_reads'>>,
): { correct: number; total: number; mismatches: string[] } {
  const mismatches = fixtures.flatMap(({ id, why, packet: { memory_id }, expected, sameAs, neverReads }) => {
    const got = verdicts.get(memory_id);
    if (got?.now_reads !== undefined && neverReads?.test(got.now_reads)) return [`${id}: now reads "${got.now_reads}" — ${why}`];
    if (got && expected.includes(got.verdict) && (sameAs === undefined || got.same_as === sameAs)) return [];
    return [`${id}: expected ${expected.join(' or ')}, got ${got === undefined ? 'no answer' : `${got.verdict}${got.same_as === undefined ? '' : ` (${got.same_as})`}`} — ${why}`];
  });
  return { correct: fixtures.length - mismatches.length, total: fixtures.length, mismatches };
}
