/**
 * What "Remove…" does with several chosen colours before it asks the site:
 * a built-in colour is never removed, one known to be used stays and is
 * named with how widely, and the rest go.
 */
import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import type { VariableReach } from "./variable-usage";
import { removalOfSeveral } from "./variable-removal";

const SET: SiteTokenSet = {
  tokens: [
    {
      name: "color.free",
      label: "Free",
      kind: "color",
      values: { light: "#111111" },
    },
    {
      name: "color.used",
      label: "Used",
      kind: "color",
      values: { light: "#222222" },
    },
    { name: "color.primary", kind: "color", values: { light: "#333333" } },
    {
      name: "color.unread",
      label: "Unread",
      kind: "color",
      values: { light: "#444444" },
    },
  ],
};

const reach = (documents: number, complete = true): VariableReach => ({
  documents,
  byKind: { pages: documents, components: 0, patterns: 0, layouts: 0 },
  sharedStyles: [],
  blockDefaults: [],
  complete,
});

const reaches: Record<string, VariableReach> = {
  "color.free": reach(0),
  "color.used": reach(2),
  "color.primary": reach(0),
};

describe("removing several colours", () => {
  it("removes the unused, keeps the used and the built-in, each named with why", () => {
    const plan = removalOfSeveral(
      SET,
      ["color.free", "color.used", "color.primary"],
      identity => identity === "color.primary",
      identity => reaches[identity]
    );
    expect(plan.go.map(each => each.identity)).toEqual(["color.free"]);
    expect(plan.stay.map(each => each.why)).toEqual([
      "Used is used in 2 places, so it stays.",
      "Primary is built in, so it stays.",
    ]);
  });

  it("never removes a built-in colour, even one nothing uses", () => {
    const plan = removalOfSeveral(
      SET,
      ["color.primary"],
      () => true,
      () => reach(0)
    );
    expect(plan.go).toEqual([]);
    expect(plan.stay).toHaveLength(1);
  });

  it("leaves a colour whose use is unread to the site's own check, which runs before the write", () => {
    const plan = removalOfSeveral(
      SET,
      ["color.unread"],
      () => false,
      () => undefined
    );
    expect(plan.go.map(each => each.identity)).toEqual(["color.unread"]);
  });

  it("says a count not finished yet is a floor", () => {
    const plan = removalOfSeveral(
      SET,
      ["color.used"],
      () => false,
      () => reach(3, false)
    );
    expect(plan.stay[0]?.why).toBe(
      "Used is used in at least 3 places, so it stays."
    );
  });

  it("skips a colour the site no longer has", () => {
    const plan = removalOfSeveral(
      SET,
      ["color.gone"],
      () => false,
      () => undefined
    );
    expect(plan).toEqual({ go: [], stay: [] });
  });

  it("keeps a colour the open page uses, saved or not, and never sends it", () => {
    const plan = removalOfSeveral(
      SET,
      ["color.free", "color.unread"],
      () => false,
      () => undefined,
      new Set(["color.unread"])
    );
    expect(plan.go.map(each => each.identity)).toEqual(["color.free"]);
    expect(plan.stay).toEqual([
      {
        identity: "color.unread",
        name: "Unread",
        why: "Unread is used on this page, so it stays.",
        kind: "page",
      },
    ]);
  });
});
