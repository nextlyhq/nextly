import { describe, expect, it } from "vitest";

import {
  designChangeConflicts,
  designChangeLines,
  designChangeList,
  designChangesIssues,
  designValueName,
  designValues,
  discardedChanges,
  draftedChanges,
  NO_DESIGN_CHANGES,
  publishedChanges,
  publishedSections,
  readDesignChanges,
  type DesignSections,
  withoutSettledChanges,
} from "./site-style-drafts";

const brand = (light: string) => ({
  id: "brand",
  name: "color.brand",
  label: "Brand color",
  kind: "color",
  values: { light },
});

const sections = (over: Partial<DesignSections> = {}): DesignSections => ({
  tokens: {
    tokens: [
      brand("#2563EB"),
      { name: "font.heading", kind: "font", values: { light: "Inter" } },
    ],
    prefix: "--nx-",
    siteText: { h1: { fontSize: "48px" } },
  },
  fonts: [],
  classes: [
    {
      id: "card",
      slug: "card",
      label: "Card",
      orderIndex: 0,
      styles: { base: { padding: "16px" } },
    },
  ],
  ...over,
});

const at = "2026-12-15T05:00:00.000Z";
const later = "2026-12-15T05:01:00.000Z";

/** The brand color the sections hold. */
function brandOf(held: DesignSections): unknown {
  return designValues(held).get("token:brand");
}

describe("a Design edit waits for Publish", () => {
  it("records the live value of each changed design value, and the published read puts it back", () => {
    const before = sections();
    const after = sections({
      tokens: {
        ...(before.tokens as object),
        tokens: [
          brand("#1D4ED8"),
          (before.tokens as { tokens: unknown[] }).tokens[1],
        ],
      },
    });
    const changes = draftedChanges(NO_DESIGN_CHANGES, {
      before,
      after,
      by: "u1",
      at,
    });
    expect(Object.keys(changes.pending)).toEqual(["token:brand"]);
    expect(changes.pending["token:brand"]).toEqual({
      had: true,
      before: brand("#2563EB"),
      by: "u1",
      at,
    });
    // Visitors still get the published color; the builder's sections hold the new one.
    expect(brandOf(publishedSections(after, changes))).toEqual(
      brand("#2563EB")
    );
    expect(brandOf(after)).toEqual(brand("#1D4ED8"));
  });

  it("keeps the first live value across later edits, and stops waiting when changed back", () => {
    const first = sections();
    const second = sections({
      tokens: { tokens: [brand("#111111")], prefix: "--nx-" },
    });
    const third = sections({
      tokens: { tokens: [brand("#222222")], prefix: "--nx-" },
    });
    let changes = draftedChanges(NO_DESIGN_CHANGES, {
      before: first,
      after: second,
      by: "u1",
      at,
    });
    changes = draftedChanges(changes, {
      before: second,
      after: third,
      by: "u2",
      at: later,
    });
    expect(changes.pending["token:brand"]).toMatchObject({
      before: brand("#2563EB"),
      by: "u2",
      at: later,
    });
    const back = sections({
      tokens: { tokens: [brand("#2563EB")], prefix: "--nx-" },
    });
    changes = draftedChanges(changes, { before: third, after: back, at });
    expect(changes.pending["token:brand"]).toBeUndefined();
  });

  it("puts an added value out and a removed one back for the live site", () => {
    const before = sections();
    const added = sections({
      tokens: {
        ...(before.tokens as object),
        tokens: [
          ...(before.tokens as { tokens: unknown[] }).tokens,
          {
            id: "accent",
            name: "color.accent",
            kind: "color",
            values: { light: "#f00" },
          },
        ],
      },
      classes: [],
    });
    const changes = draftedChanges(NO_DESIGN_CHANGES, {
      before,
      after: added,
      at,
    });
    expect(changes.pending["token:accent"]).toEqual({ had: false, at });
    expect(changes.pending["style:card"]).toMatchObject({ had: true });
    const live = designValues(publishedSections(added, changes));
    expect(live.has("token:accent")).toBe(false);
    expect(live.get("style:card")).toMatchObject({ label: "Card" });
  });

  it("never drafts the site's settings, a shared style's lock, or what only the panel lists", () => {
    const before = sections();
    const after = sections({
      tokens: {
        ...(before.tokens as object),
        prefix: "--brand-",
        darkMode: "media",
        // Display-only: the order the panel lists in, and its built-in colors.
        order: ["brand"],
        builtInColoursShown: false,
      },
      classes: [
        { ...(before.classes as Record<string, unknown>[])[0], locked: true },
      ],
    });
    expect(draftedChanges(NO_DESIGN_CHANGES, { before, after, at })).toEqual(
      NO_DESIGN_CHANGES
    );
  });

  it("reads a site that stored nothing waiting (an upgrade) as published as it is", () => {
    const stored = sections();
    const changes = readDesignChanges(null);
    expect(changes).toEqual(NO_DESIGN_CHANGES);
    expect(designValues(publishedSections(stored, changes))).toEqual(
      designValues(stored)
    );
    expect(designChangeList(stored, changes)).toEqual([]);
  });

  it("keeps a shared style's lock where its value is put back", () => {
    const before = sections();
    const changed = sections({
      classes: [
        {
          id: "card",
          slug: "card",
          label: "Card",
          orderIndex: 0,
          locked: true,
          styles: { base: { padding: "24px" } },
        },
      ],
    });
    const changes = draftedChanges(NO_DESIGN_CHANGES, {
      before,
      after: changed,
      at,
    });
    const live = publishedSections(changed, changes).classes as Record<
      string,
      unknown
    >[];
    expect(live[0]).toMatchObject({
      locked: true,
      styles: { base: { padding: "16px" } },
    });
  });
});

describe("publishing and discarding", () => {
  const before = sections();
  const after = sections({
    tokens: {
      tokens: [
        brand("#1D4ED8"),
        { name: "font.heading", kind: "font", values: { light: "Bebas Neue" } },
      ],
      prefix: "--nx-",
      siteText: { h1: { fontSize: "56px" } },
    },
  });
  const changes = draftedChanges(NO_DESIGN_CHANGES, {
    before,
    after,
    by: "u1",
    at,
  });

  it("lists each waiting change with its old and new value", () => {
    const list = designChangeList(after, changes);
    expect(list.map(change => change.key).sort()).toEqual([
      "text:h1",
      "token:brand",
      "token:font.heading",
    ]);
    const h1 = list.find(change => change.key === "text:h1");
    expect(h1).toMatchObject({
      before: { had: true, value: { fontSize: "48px" } },
      after: { had: true, value: { fontSize: "56px" } },
    });
  });

  it("publishes the named values only, recording who published them", () => {
    const next = publishedChanges(changes, ["token:brand"], after, {
      by: "u2",
      at: later,
    });
    expect(Object.keys(next.pending).sort()).toEqual([
      "text:h1",
      "token:font.heading",
    ]);
    expect(next.settled["token:brand"]).toMatchObject({
      by: "u2",
      at: later,
      outcome: "published",
    });
    expect(brandOf(publishedSections(after, next))).toEqual(brand("#1D4ED8"));
  });

  it("discards one value back to the live one and leaves the rest waiting", () => {
    const { sections: kept, changes: left } = discardedChanges(
      after,
      changes,
      ["token:font.heading"],
      { by: "u3", at: later }
    );
    expect(designValues(kept).get("token:font.heading")).toMatchObject({
      values: { light: "Inter" },
    });
    expect(brandOf(kept)).toEqual(brand("#1D4ED8"));
    expect(Object.keys(left.pending).sort()).toEqual([
      "text:h1",
      "token:brand",
    ]);
  });

  it("discards all of them back to what the live site uses", () => {
    const { sections: kept, changes: left } = discardedChanges(
      after,
      changes,
      Object.keys(changes.pending),
      { by: "u3", at: later }
    );
    expect(designValues(kept)).toEqual(designValues(before));
    expect(left.pending).toEqual({});
  });
});

describe("two people publishing the same value", () => {
  const before = sections();
  const mine = sections({
    tokens: { tokens: [brand("#AAAAAA")], prefix: "--nx-" },
  });
  const theirs = sections({
    tokens: { tokens: [brand("#BBBBBB")], prefix: "--nx-" },
  });

  it("refuses a listed change someone published differently since, naming them", () => {
    const shown = draftedChanges(NO_DESIGN_CHANGES, {
      before,
      after: mine,
      by: "me",
      at,
    });
    const listed = designChangeList(mine, shown);
    // They changed it over mine and published it.
    const drafted = draftedChanges(shown, {
      before: mine,
      after: theirs,
      by: "them",
      at: later,
    });
    const published = publishedChanges(drafted, ["token:brand"], theirs, {
      by: "them",
      at: later,
    });
    expect(designChangeConflicts(published, listed)).toEqual([
      { key: "token:brand", by: "them" },
    ]);
  });

  it("refuses a listed change someone drafted over since, naming them", () => {
    const shown = draftedChanges(NO_DESIGN_CHANGES, {
      before,
      after: mine,
      by: "me",
      at,
    });
    const listed = designChangeList(mine, shown);
    const drafted = draftedChanges(shown, {
      before: mine,
      after: theirs,
      by: "them",
      at: later,
    });
    expect(designChangeConflicts(drafted, listed)).toEqual([
      { key: "token:brand", by: "them" },
    ]);
  });

  it("refuses a discard of a change someone published since, naming them", () => {
    const shown = draftedChanges(NO_DESIGN_CHANGES, {
      before,
      after: mine,
      by: "me",
      at,
    });
    const listed = designChangeList(mine, shown);
    const live = publishedChanges(shown, ["token:brand"], mine, {
      by: "them",
      at: later,
    });
    expect(designChangeConflicts(live, listed, "discarded")).toEqual([
      { key: "token:brand", by: "them" },
    ]);
    // A discard of what someone already discarded is no conflict.
    const gone = discardedChanges(mine, shown, ["token:brand"], {
      by: "them",
      at: later,
    });
    expect(designChangeConflicts(gone.changes, listed, "discarded")).toEqual(
      []
    );
  });

  it("lets a change through that is still what was listed, or already live as listed", () => {
    const shown = draftedChanges(NO_DESIGN_CHANGES, {
      before,
      after: mine,
      by: "me",
      at,
    });
    const listed = designChangeList(mine, shown);
    expect(designChangeConflicts(shown, listed)).toEqual([]);
    const live = publishedChanges(shown, ["token:brand"], mine, {
      by: "other",
      at: later,
    });
    expect(designChangeConflicts(live, listed)).toEqual([]);
  });
});

describe("the stored field and how a change reads", () => {
  it("refuses a field the module would not write", () => {
    expect(designChangesIssues(null)).toEqual([]);
    expect(
      designChangesIssues({ pending: { "token:x": { had: true, at } } })
    ).toEqual([]);
    expect(
      designChangesIssues({ pending: { prefix: { had: true, at } } })
    ).toEqual(['"prefix" is not a design value.']);
    expect(
      designChangesIssues({ pending: { "token:x": { at } } })
    ).toHaveLength(1);
    expect(designChangesIssues("[]")).toEqual([
      "Design changes must be an object.",
    ]);
  });

  it("reads SQLite's text as the stored field", () => {
    const raw = JSON.stringify({
      pending: { "token:brand": { had: false, at } },
      settled: {},
    });
    expect(readDesignChanges(raw).pending).toEqual({
      "token:brand": { had: false, at },
    });
  });

  it("shows a color as its old and new value, and names it", () => {
    expect(
      designChangeLines(
        "token:brand",
        { has: true, value: brand("#2563EB") },
        { has: true, value: brand("#1D4ED8") }
      )
    ).toEqual([{ part: "", from: "#2563EB", to: "#1D4ED8" }]);
    expect(designValueName("token:brand", [brand("#2563EB")])).toBe(
      "Brand color"
    );
    expect(designValueName("text:h1", [])).toBe("Heading 1 text");
  });

  it("shows a shared style by the properties that changed", () => {
    expect(
      designChangeLines(
        "style:card",
        {
          has: true,
          value: {
            id: "card",
            styles: { base: { padding: "16px", color: "#111" } },
          },
        },
        {
          has: true,
          value: {
            id: "card",
            styles: { base: { padding: "24px", color: "#111" } },
          },
        }
      )
    ).toEqual([{ part: "Padding", from: "16px", to: "24px" }]);
  });

  it("says an added value was not set and a removed one is removed", () => {
    expect(
      designChangeLines(
        "token:brand",
        { has: false },
        { has: true, value: brand("#000") }
      )
    ).toEqual([{ part: "", from: "Not set", to: "#000" }]);
    expect(
      designChangeLines(
        "token:brand",
        { has: true, value: brand("#000") },
        { has: false }
      )
    ).toEqual([{ part: "", from: "#000", to: "Removed" }]);
  });
});

describe("who a refusal names, and values put back by a write that does not wait", () => {
  const before = sections();
  const drafted = sections({
    tokens: { tokens: [brand("#BBBBBB")], prefix: "--nx-" },
  });

  it("names who discarded a listed change since the list was opened", () => {
    const shown = draftedChanges(NO_DESIGN_CHANGES, {
      before,
      after: drafted,
      by: "ben",
      at,
    });
    const listed = designChangeList(drafted, shown);
    const { sections: kept, changes: left } = discardedChanges(
      drafted,
      shown,
      ["token:brand"],
      {
        by: "ben",
        at: later,
      }
    );
    expect(left.settled["token:brand"]).toMatchObject({
      by: "ben",
      at: later,
      outcome: "discarded",
    });
    expect(designChangeConflicts(left, listed)).toEqual([
      { key: "token:brand", by: "ben" },
    ]);
  });

  it("stops waiting for a value a write puts back to its live value, and keeps the rest", () => {
    const held = (before.tokens as { tokens: unknown[] }).tokens;
    const withTokens = (tokens: unknown[]) =>
      sections({ tokens: { ...(before.tokens as object), tokens } });
    const accent = {
      id: "accent",
      name: "color.accent",
      kind: "color",
      values: { light: "#f00" },
    };
    const both = withTokens([brand("#BBBBBB"), held[1], accent]);
    const waiting = draftedChanges(NO_DESIGN_CHANGES, {
      before,
      after: both,
      at,
    });
    expect(Object.keys(waiting.pending).sort()).toEqual([
      "token:accent",
      "token:brand",
    ]);
    // The added accent taken out again, as an import's take-back does.
    const takenBack = withTokens([brand("#BBBBBB"), held[1]]);
    expect(
      Object.keys(withoutSettledChanges(waiting, takenBack).pending)
    ).toEqual(["token:brand"]);
    expect(withoutSettledChanges(waiting, both)).toBe(waiting);
  });
});

describe("the fluid text range, changed in Design", () => {
  it("waits with the sizes it remakes, so the live site keeps one range", () => {
    const before = sections();
    const after = sections({
      tokens: {
        ...(before.tokens as object),
        fluidRange: { min: 320, max: 1440 },
      },
    });
    const changes = draftedChanges(NO_DESIGN_CHANGES, { before, after, at });
    expect(Object.keys(changes.pending)).toEqual(["tokens:fluidRange"]);
    const live = publishedSections(after, changes).tokens as Record<
      string,
      unknown
    >;
    expect(live.fluidRange).toBeUndefined();
    expect(designValueName("tokens:fluidRange", [])).toBe("Fluid text range");
  });
});

describe("what a removal kept of a waiting style's live copy", () => {
  it("stays with the change across a later edit of the style", () => {
    const before = sections();
    const changed = sections({
      classes: [
        {
          id: "card",
          slug: "card",
          label: "Card",
          orderIndex: 0,
          styles: { base: { base: { padding: "20px" } } },
        },
      ],
    });
    const waiting = draftedChanges(NO_DESIGN_CHANGES, {
      before,
      after: changed,
      at,
    });
    const kept = { base: { tablet: { padding: "8px" } } };
    const withKept = {
      ...waiting,
      pending: {
        "style:card": { ...waiting.pending["style:card"]!, removed: kept },
      },
    };
    const again = sections({
      classes: [
        {
          id: "card",
          slug: "card",
          label: "Card",
          orderIndex: 0,
          styles: { base: { base: { padding: "24px" } } },
        },
      ],
    });
    const next = draftedChanges(withKept, {
      before: changed,
      after: again,
      at: later,
    });
    expect(next.pending["style:card"]?.removed).toEqual(kept);
  });
});
