/** The Curator's own message for a failed build, folded under the plain words that say what happened (#951). */
export function FailureDetails({ raw }: { raw: string | null | undefined }) {
  if (!raw) return null;
  return <details className="vp-technical"><summary>Details</summary><p>{raw}</p></details>;
}
