/** "1 node", "3,000 nodes": a count in the sentences a preview shows. */
export function counted(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
}

/** Why a preview's sample ended early. */
export function sampleStopped(why: string): string {
  return `The sample stopped early: ${why}. A sample counts toward the daily limit; a run has its own limit.`;
}

/** Why some of a preview's model calls gave nothing. */
export function sampleFailed(failed: number, asked: number, of: string, setting: string): string {
  return `The model call failed for ${failed} of the ${asked} sampled ${of}. Check the ${setting} setting and its provider; the Curator's log has the reason.`;
}
