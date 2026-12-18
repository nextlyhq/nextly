/**
 * The cached reads of the entries whose references to a deleted (or restored) entry changed:
 * read in bounded statements, however many entries referred to it.
 *
 * What would separate a sound read from a broken one: every referrer's ids bound in one `IN`,
 * which passes a driver's limit on bound values once enough entries refer to one entry, and a
 * referrer left out of its language tags by a part that was never read.
 *
 * @module domains/trash/__tests__/referrers.test
 */
import { describe, expect, it } from "vitest";

import type { KeptIncoming } from "../../../schemas/trash";
import { ID_CHUNK } from "../id-chunks";
import { referrerIntents, type RowReader } from "../referrers";

const NOTES = "notes";
const LANGUAGE_ROWS = "dc_notes_locales";

describe("referrerIntents", () => {
  it("reads the referrers' languages in bounded statements, and tags every one", async () => {
    const ids = Array.from({ length: ID_CHUNK * 2 + 50 }, (_, at) => `n${at}`);
    const bound: number[] = [];
    const reader = {
      select: (
        _table: string,
        options?: { where?: { and?: { value?: unknown }[] } }
      ) => {
        const part = options?.where?.and?.[0]?.value as string[];
        bound.push(part.length);
        return Promise.resolve(
          part.map(id => ({ _parent: id, _locale: "de" }))
        );
      },
    } as unknown as RowReader;
    const incoming = [
      {
        kind: "column",
        table: `dc_${NOTES}`,
        column: "book",
        ids,
        source: { kind: "collection", slug: NOTES, field: "book" },
      },
    ] as unknown as KeptIncoming[];

    const intents = await referrerIntents(reader, incoming, {
      owners: () => Promise.resolve(new Map()),
      slugOf: source => Promise.resolve(source.slug),
      revalidateOf: () => Promise.resolve(undefined),
      languageTableOf: () => Promise.resolve(LANGUAGE_ROWS),
      tableExists: () => Promise.resolve(true),
    });

    expect(Math.max(...bound)).toBeLessThanOrEqual(ID_CHUNK);
    expect(bound.reduce((sum, size) => sum + size, 0)).toBe(ids.length);
    const tags = new Set(intents.flatMap(intent => intent.tags));
    for (const id of ids) {
      expect(tags.has(`nextly:${NOTES}:id:${id}:de`)).toBe(true);
    }
  });
});
