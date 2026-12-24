/**
 * The fill behind the fixture's stale-while-revalidate reads: the note read
 * from the database with no cache of its own, after a pause, as a slow page
 * render is. Each fill logs one line, so a check can count the renders an
 * instance ran and tell a visitor who waited for one from one who did not.
 */
import { readNoteUncached } from "./note";
import { SWR_FILL_MS, SWR_RENDER_KIND } from "./swr-names";

/** Reads the note afresh, slowly, and says so on one line of the log. */
export async function fillSwrNote(read: string): Promise<string | null> {
  console.log(JSON.stringify({ kind: SWR_RENDER_KIND, read, at: Date.now() }));
  await new Promise(resolve => setTimeout(resolve, SWR_FILL_MS));
  return readNoteUncached();
}
