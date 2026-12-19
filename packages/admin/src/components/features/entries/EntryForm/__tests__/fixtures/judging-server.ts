/**
 * A small server for whole-form tests: one document, whose saves it judges by
 * the version they name, as the real one does.
 */
type Doc = Record<string, unknown>;

/** The document as stored, and whether a write moves its time. */
export const server = { doc: {} as Doc, timeMoves: true };

/** Somebody's write: the next version, at a later time where time moves. */
export function stored(data: Doc): Doc {
  const rev = Number(server.doc._rev) + 1;
  server.doc = {
    ...server.doc,
    ...data,
    _rev: String(rev),
    ...(server.timeMoves
      ? { updatedAt: `2026-12-01T09:0${String(rev)}:00.000Z` }
      : {}),
  };
  return server.doc;
}

/** A save as the server judges it: refused unless it names the version stored. */
export async function judged({ _rev, _overwrite, ...data }: Doc) {
  if (_rev !== server.doc._rev && _overwrite !== true) {
    throw Object.assign(new Error("This document changed."), {
      status: 409,
      code: "STALE_VERSION",
      data: {
        currentVersion: server.doc._rev,
        changedBy: { kind: "person", name: "Ana Ruiz" },
      },
    });
  }
  return { message: "Saved", item: stored(data) };
}
