/**
 * What `nextly cache purge` takes as a path: no longer than Next.js's `revalidatePath`
 * revalidates. Past that length Next.js warns and revalidates nothing, throwing nothing, so a
 * longer path accepted here would be reported purged when it was not.
 *
 * What separates a correct bound from a plausible broken one: a bound past Next.js's (the earlier
 * 2,048) accepts a path one character too long, which only the boundary itself shows.
 */
import { describe, expect, it } from "vitest";

import { CACHE_OPERATIONS } from "..";

/** The purge's input, judged as the run path judges it. */
async function accepts(input: unknown): Promise<boolean> {
  const purge = CACHE_OPERATIONS.find(
    operation => operation.id === "cache.purge"
  );
  if (purge === undefined) throw new Error("no cache.purge operation");
  const result = await purge.input["~standard"].validate(input);
  return result.issues === undefined;
}

/** A path of exactly `length` characters, from the site's root. */
const pathOf = (length: number) => `/${"a".repeat(length - 1)}`;

describe("cache purge's path", () => {
  it("takes a path as long as revalidatePath revalidates, and refuses one a character longer", async () => {
    expect(await accepts({ path: pathOf(1024) })).toBe(true);
    expect(await accepts({ path: pathOf(1025) })).toBe(false);
  });
});
