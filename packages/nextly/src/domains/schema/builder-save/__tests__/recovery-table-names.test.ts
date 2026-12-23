/**
 * For every address a field group may have, the name its definition derives and the storage
 * migration's move rule agree.
 *
 * Recovery (`settle-left-save.ts`, `definedTables`) names a field group's main table from its
 * definition, `uiToMinimal(entity).tableName`, and takes the group's current name from the move
 * rule (`retargetName`), which moves a table only where it is the name the slug derives. Moved, the
 * derived name is also the plain prefix swap (`underNaming("current", ...)`), which is how a save,
 * a migration and the resolved schema name a group's current table. That holds only because the
 * address rule admits no slug whose two spellings differ: one with an upper-case letter, a repeated
 * separator or a trailing one. Were they to part, a save would write a table recovery does not
 * judge, and recovery could judge a stopped save by the wrong one; this pins the agreement to the
 * rule that holds it. That recovery names the moved table at all is observed end to end in
 * `settle-left-save.integration.test.ts` ("keeps a field group's record whose translations table
 * stands at neither end").
 */

import { describe, expect, it } from "vitest";

import { retargetName } from "../../../field-groups/migration/manifest";
import { underNaming } from "../../../field-groups/services/field-group-storage-names";
import { STORAGE_FORMAT } from "../../../../schemas/storage-format";
import { judgeAddress } from "../../../../shared/address-rule";
import { uiToMinimal } from "../../ui-schema/merge";

/** Every string up to `max` characters over `alphabet` that starts with a letter. */
function spellings(alphabet: readonly string[], max: number): string[] {
  const out: string[] = [];
  let level = alphabet.filter(c => /[a-z]/.test(c));
  for (let length = 1; length <= max; length++) {
    out.push(...level);
    level = level.flatMap(prefix => alphabet.map(c => prefix + c));
  }
  return out;
}

/**
 * The two answers for `slug`: the plain prefix swap, and what the migration moves it to, which is
 * what recovery names (`definedTables` calls `retargetName` itself).
 */
function namesFor(slug: string): {
  prefixSwap: string;
  migration: string | null;
} {
  const derived = uiToMinimal(
    { slug, fields: [] } as unknown as Parameters<typeof uiToMinimal>[0],
    STORAGE_FORMAT.tablePrefix
  ).tableName;
  return {
    prefixSwap: underNaming("current", derived),
    migration: retargetName({ slug, tableName: derived }),
  };
}

// Letters of both cases, a digit and both separators: every way two spellings of a slug can differ.
const CANDIDATES = spellings(["a", "b", "B", "0", "-", "_"], 5);

describe("a stopped field-group save's recovered table names", () => {
  it("are the storage migration's for every address the rule allows", () => {
    const allowed = CANDIDATES.filter(
      slug => judgeAddress("fieldGroup", slug) === null
    );
    // Enough allowed slugs, with both separators among them, that the agreement is tested where
    // the two spellings could part.
    expect(allowed.length).toBeGreaterThan(500);
    expect(allowed.some(slug => slug.includes("-"))).toBe(true);
    expect(allowed.some(slug => slug.includes("_"))).toBe(true);

    const disagreeing = allowed.filter(slug => {
      const { prefixSwap, migration } = namesFor(slug);
      return prefixSwap !== migration;
    });

    expect(disagreeing).toEqual([]);
  });

  // The control: the agreement is the address rule's doing. Slugs it refuses do part, so a rule
  // loosened to admit one would fail the test above rather than pass it unnoticed.
  it("part for addresses the rule refuses", () => {
    for (const slug of ["hero-", "hero--card", "Hero"]) {
      expect(judgeAddress("fieldGroup", slug), slug).not.toBeNull();
      const { prefixSwap, migration } = namesFor(slug);
      expect(prefixSwap, slug).not.toBe(migration);
    }
  });
});
