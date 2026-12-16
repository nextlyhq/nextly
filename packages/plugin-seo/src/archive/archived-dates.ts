/**
 * The content dates an archive brought, made this site's own.
 *
 * A content date's fingerprint hashes its page's published content, and
 * names every other document read with the page (an author, a picture) by
 * its id (`content-dates/fingerprint`). An import gives those documents ids
 * of this site's, so the fingerprint a row brings can never match its page
 * here, and the full check would take the mismatch for changed content and
 * move the archived date to the page's last save. So a row lands holding
 * {@link ARCHIVED_FINGERPRINT}, which no content hashes to, and the rebuild
 * gives it the fingerprint its page's published content has here, keeping
 * the date it brought, before the full check reads it.
 *
 * A row whose page has no document here (a page built in code, or one the
 * import did not bring) keeps the mark: the next save or check of its page
 * dates it as any change is dated.
 *
 * @module archive/archived-dates
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { and, asc, eq, gt } from "@nextlyhq/plugin-sdk/db";

import { contentFingerprint } from "../content-dates/fingerprint";
import { documentsIn } from "../languages/versions";
import { typeOf } from "../outputs/listing";
import { contentDates } from "../schema/tables";

/**
 * The fingerprint an archived content date lands with: as long as a real
 * one, so a fixed-width column keeps it as written, and not hexadecimal, so
 * no content's hash is ever this.
 */
export const ARCHIVED_FINGERPRINT: string = "archived-".padEnd(64, "-");

/** How many marked rows one read takes. */
const BATCH = 100;

/** A marked row, as the adoption reads it. */
interface Marked {
  readonly id: string;
  readonly holderCollection: string;
  readonly holderId: string;
  readonly locale: string;
}

/** Give one type's marked rows in one language their pages' fingerprints. */
async function adoptGroup(
  ctx: PluginContext,
  rows: readonly Marked[]
): Promise<void> {
  const [first] = rows;
  if (first === undefined) return;
  const type = await typeOf(ctx, {
    collection: first.holderCollection,
    id: first.holderId,
  });
  // A page built in code has no document to fingerprint.
  if (type === undefined) return;
  const documents = await documentsIn(
    ctx,
    type,
    rows.map(row => row.holderId),
    first.locale
  );
  const columns = ctx.db.table(contentDates);
  for (const row of rows) {
    const document = documents.get(row.holderId);
    if (document === undefined) continue;
    const marked = eq(columns.fingerprint, ARCHIVED_FINGERPRINT);
    // Only while it still holds the mark: a save recorded since dated it.
    await ctx.db
      .update(contentDates, { fingerprint: contentFingerprint(document) })
      .where(and(eq(columns.id, row.id), marked) ?? eq(columns.id, row.id));
  }
}

/**
 * Give every content date an archive wrote the fingerprint its page's
 * published content has here, keeping its date. Read a batch at a time, by
 * id after the last batch, so a row left marked is passed rather than read
 * again.
 */
export async function adoptArchivedFingerprints(
  ctx: PluginContext
): Promise<void> {
  const columns = ctx.db.table(contentDates);
  const marked = eq(columns.fingerprint, ARCHIVED_FINGERPRINT);
  let after: string | undefined;
  for (;;) {
    const where =
      after === undefined
        ? marked
        : (and(marked, gt(columns.id, after)) ?? marked);
    const rows: Marked[] = await ctx.db
      .select(contentDates)
      .where(where)
      .orderBy(asc(columns.id))
      .limit(BATCH)
      .all();
    const groups = new Map<string, Marked[]>();
    for (const row of rows) {
      const key = `${row.holderCollection}\u0000${row.locale}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    for (const group of groups.values()) await adoptGroup(ctx, group);
    const last = rows.at(-1);
    if (rows.length < BATCH || last === undefined) return;
    after = last.id;
  }
}
