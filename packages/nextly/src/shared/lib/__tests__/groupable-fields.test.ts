/**
 * A field a caller may not READ is a field it may not GROUP BY.
 *
 * 🔴 The third disclosure route, and the one the `where` and `sort` guards do
 * not cover. Those leak a hidden value through which rows come back and through
 * where they land. Grouping leaks it more directly than either: the distinct
 * values BECOME the buckets, so a caller reads the whole value set off the
 * labels while field redaction strips the column from every row it never sees.
 *
 * Selecting the field is not required for that, which is why guarding `select`
 * would not help — the answer is the grouping, not the row.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

// A field rule is handed the caller's roles and grants; with no database
// behind this suite the real lookups refuse, so they answer here.
vi.mock("../../../services/lib/permissions", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../services/lib/permissions")
  >()),
  listRoleSlugsForUser: vi.fn(async () => []),
  listEffectiveGrants: vi.fn(async () => []),
  isSuperAdminOrRefuse: vi.fn(async () => false),
}));

import {
  clearFieldFunctions,
  registerFieldFunctions,
} from "../field-level-registry";
import { assertGroupableField } from "../filterable-fields";

const SLUG = "vaults";

/** A collection with one restricted field and one ordinary one. */
function registerVaults(): void {
  registerFieldFunctions("collection", SLUG, [
    { name: "codename", type: "text", access: { read: () => false } },
    { name: "region", type: "text" },
  ]);
}

afterEach(() => {
  clearFieldFunctions();
});

/** The serialized refusal, failing when the guard accepted the key. */
async function refusalOf(run: Promise<void>): Promise<string> {
  try {
    await run;
  } catch (error) {
    return JSON.stringify(error);
  }
  return expect.unreachable("should have refused");
}

describe("grouping by a field that carries a read rule", () => {
  it("is REFUSED, naming the field and why", async () => {
    // Asserted on the SERIALIZED error, not on `.message`:
    // `NextlyError.validation` carries a generic public message and puts the
    // per-field reason in its `errors` array, so a regex against the thrown
    // message would pass or fail for reasons unrelated to this guard.
    registerVaults();
    const refusal = await refusalOf(
      assertGroupableField("collection", SLUG, "codename")
    );
    expect(refusal).toMatch(/cannot be used to group/i);
    expect(refusal).toContain("codename");
  });

  it("reports it as NOT_GROUPABLE, not as an unsortable or unfilterable field", async () => {
    // The three routes are different disclosures and a caller acting on the
    // refusal needs to know which one they hit.
    registerVaults();
    const refusal = await refusalOf(
      assertGroupableField("collection", SLUG, "codename")
    );
    expect(refusal).toContain("FIELD_NOT_GROUPABLE");
    expect(refusal).toContain("groupBy.codename");
  });

  it("CONTROL: an ordinary field groups freely", async () => {
    registerVaults();
    await expect(
      assertGroupableField("collection", SLUG, "region")
    ).resolves.toBeUndefined();
  });

  it("CONTROL: no group key is nothing to judge", async () => {
    registerVaults();
    await expect(
      assertGroupableField("collection", SLUG, undefined)
    ).resolves.toBeUndefined();
  });

  it("refuses a NULL key rather than reading it as no key at all", async () => {
    // The seam this closes: every read that consumes this decision tests
    // `groupBy === undefined` for absence, so a `null` excused here was still a
    // key by the time it reached `toSnakeCase`, whose `.replace` threw a raw
    // `TypeError` the service reports as an unclassified 500 — the exact
    // outcome this validator exists to replace, arriving through the one value
    // it waved through.
    // Asserted on the SERIALIZED error for the reason the cases above are:
    // `NextlyError.validation` carries a generic public message and puts the
    // reason in `errors`.
    registerVaults();
    expect(
      await refusalOf(
        assertGroupableField("collection", SLUG, null as unknown as string)
      )
    ).toMatch(/must be given as a string/i);
  });

  it("refuses the other FALSY non-strings for the same reason", async () => {
    // `0`, `false` and `NaN` are falsy AND wrong. A falsy test alone reads them
    // as absent, which is how they reached the crash.
    registerVaults();
    for (const bad of [0, false, Number.NaN]) {
      expect(
        await refusalOf(
          assertGroupableField("collection", SLUG, bad as unknown as string)
        ),
        String(bad)
      ).toMatch(/must be given as a string/i);
    }
  });

  it("judges the field that OWNS the rule for a nested path", async () => {
    registerVaults();
    expect(
      await refusalOf(
        assertGroupableField("collection", SLUG, "codename.inner")
      )
    ).toContain("groupBy.codename.inner");
  });

  it("a trusted caller has already decided who is asking", async () => {
    registerVaults();
    await expect(
      assertGroupableField("collection", SLUG, "codename", {
        overrideAccess: true,
      })
    ).resolves.toBeUndefined();
  });

  it("lets a caller the read rule allows group by the field", async () => {
    // The rule is asked for this caller with no entry; one that allows the
    // caller outright allows the grouping too.
    registerFieldFunctions("collection", SLUG, [
      {
        name: "codename",
        type: "text",
        access: {
          read: ({ req }: { req: { user?: { id?: unknown } } }) =>
            req.user?.id === "boss",
        },
      },
    ]);
    await expect(
      assertGroupableField("collection", SLUG, "codename", {
        caller: { user: { id: "boss" } },
      })
    ).resolves.toBeUndefined();
    expect(
      await refusalOf(
        assertGroupableField("collection", SLUG, "codename", {
          caller: { user: { id: "agent" } },
        })
      )
    ).toContain("FIELD_NOT_GROUPABLE");
  });
});
