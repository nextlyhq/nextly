/**
 * The number of the version an update recorded, told to the caller that asks.
 *
 * It can't be found afterwards: another save may have recorded the newest version by then. A caller
 * asks before its save, and is found by the context object of that one save, as what a save kept back
 * is (`askKeptBack`), so no save its hooks make answers for it. A save made again whole notes its
 * version again, so what is told is the version that stands.
 *
 * @module domains/versions/saved-version
 */
const asked = new WeakMap<object, { versionNo: number | null }>();

/**
 * Ask which version the update made with `context` records. Read the answer once the update is made:
 * null where it recorded none, since the collection keeps no versions or nothing changed.
 */
export function askSavedVersion(
  context: Record<string, unknown>
): () => number | null {
  const record = { versionNo: null };
  asked.set(context, record);
  return () => record.versionNo;
}

/** Note the version the update made with `context` recorded, for whoever asked. */
export function noteSavedVersion(
  context: Record<string, unknown> | undefined,
  versionNo: number | null
): void {
  const record = context && asked.get(context);
  if (record) record.versionNo = versionNo;
}
