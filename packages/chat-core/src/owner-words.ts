/**
 * The chat's check on `owner_words`: the words a model quotes from the user when it saves, corrects,
 * ends or retires a memory. The Engine treats such a memory as the user's own word, which no
 * automatic check changes (`memories/owner-word.ts` there), and it cannot see the conversation, so
 * the host checks the quote against what the user typed before the call goes out.
 */

/** Text as it is compared: letter case, punctuation and spacing aside, so a tidied quote still counts. */
function plain(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
}

/** Scripts written without spaces between words, where a quote may begin or end inside a run of letters. */
const UNSPACED = /[\p{Script=Hani}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** Where `wanted` is in `said` as whole words, or -1. Both are `plain`. */
function wordsAt(said: string, wanted: string): number {
  const before = UNSPACED.test([...wanted][0]!);
  const after = UNSPACED.test([...wanted].at(-1)!);
  for (let at = said.indexOf(wanted); at !== -1; at = said.indexOf(wanted, at + 1)) {
    const end = at + wanted.length;
    if ((before || at === 0 || said[at - 1] === ' ') && (after || end === said.length || said[end] === ' ')) return at;
  }
  return -1;
}

const sentencesOf = (text: string): string[] =>
  text.split(/(?<=[.!?…])\s+|(?<=[。！？])|\n+/).map((sentence) => sentence.trim()).filter((sentence) => sentence !== '');

/** Past this a whole sentence is kept as the quote alone. */
const SENTENCE_CHARS = 600;

/**
 * The user's sentence, or run of sentences, that `quote` copies, as they typed it, or null when they
 * did not type it. The whole sentence is what the memory keeps, so "I don't think Dana runs Acme"
 * can't be quoted as "Dana runs Acme" without showing. One or two words ("yes") count only as a
 * whole sentence of the latest message: every conversation has a "yes" somewhere.
 */
export function userSentence(quote: string, userTexts: readonly string[]): string | null {
  const latest = userTexts.at(-1);
  if (latest === undefined) return null;
  const wanted = plain(quote);
  // Not a letter or a figure in it: a thumbs up, say.
  if (wanted === '') return quote.trim() !== '' && quote.trim() === latest.trim() ? quote.trim() : null;
  const short = UNSPACED.test(wanted) ? wanted.length < 4 : wanted.split(' ').length < 3;
  if (short) return sentencesOf(latest).find((sentence) => plain(sentence) === wanted) ?? null;
  for (const text of [...userTexts].reverse()) {
    const sentences = sentencesOf(text);
    const starts: number[] = [];
    let said = '';
    for (const sentence of sentences) {
      if (said !== '') said += ' ';
      starts.push(said.length);
      said += plain(sentence);
    }
    const at = wordsAt(said, wanted);
    if (at === -1) continue;
    const first = starts.filter((start) => start <= at).length - 1;
    const last = starts.filter((start) => start < at + wanted.length).length - 1;
    const whole = sentences.slice(first, last + 1).join(' ');
    return whole.length <= SENTENCE_CHARS ? whole : quote.trim();
  }
  return null;
}

export const NOT_THE_USERS_WORDS =
  'owner_words must be one passage the user typed in this conversation, copied exactly; one or two words count only as their whole latest answer. '
  + 'Nothing was changed. Copy the passage from their message, or leave owner_words out if they did not say it.';

interface MessageLike { role: string; parts?: ReadonlyArray<{ type: string; text?: unknown }> }

/** What the user typed in a conversation, oldest first, one text for each message part. */
export function userTextsOf(messages: readonly MessageLike[]): string[] {
  return messages.filter((message) => message.role === 'user')
    .flatMap((message) => (message.parts ?? []).flatMap((part) => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : [])));
}
