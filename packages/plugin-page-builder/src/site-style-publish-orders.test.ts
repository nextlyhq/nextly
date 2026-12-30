/**
 * Every order a set of design changes can be published in: each subset of
 * the waiting changes, published from a list that shows them all, either is
 * refused or leaves a live design that holds together, judged by an oracle
 * written apart from the route's own checks (a walk over the live JSON).
 *
 * The scenario ties the changes to one another every way the live design
 * can: a variable named by another variable through var(), by a shared style
 * through $token, and by a Default text row; a text style followed by a row;
 * two renames that swap one name; a variable and a shared style a stored
 * page still uses. The oracle is shown to have teeth: some subsets, put live
 * without the route, break it.
 *
 * Two smaller scenarios hold what the oracle cannot see: a font family with
 * duplicate faces, where the renderer draws the last, and a waiting fluid
 * text range, which settles only with every other waiting change.
 */
import { describe, expect, it } from "vitest";

import {
  publishDesignChanges,
  type DesignChangesRead,
  type DesignChangesSetup,
} from "./site-style-changes-route";
import {
  designChangeList,
  designChangeMark,
  draftedChanges,
  NO_DESIGN_CHANGES,
  publishedChanges,
  publishedSections,
  readDesignChanges,
  type DesignSections,
} from "./site-style-drafts";

const at = "2026-12-15T05:00:00.000Z";

const token = (id: string, kind: string, light: string) => ({
  id,
  name: `${kind}.${id}`,
  kind,
  values: { light },
});
const style = (id: string, slug: string, styles: Record<string, unknown>) => ({
  id,
  slug,
  label: slug,
  orderIndex: 0,
  styles: { base: { base: styles } },
});

const live: DesignSections = {
  tokens: {
    tokens: [
      token("ink", "color", "#111"),
      token("lift", "shadow", "0 1px 2px var(--site-ink)"),
    ],
    siteText: { h1: { textStyle: "t" } },
  },
  fonts: null,
  classes: [
    style("s", "uses-ink", { color: { $token: "ink" } }),
    style("t", "eyebrow", { fontWeight: 600 }),
    style("a", "alpha", { color: "#000" }),
    style("b", "beta", { color: "#000" }),
    style("p", "promo", { color: "#f00" }),
  ],
};

/** What the stored pages use: a variable and a shared style, by id. */
const pageUses = { variables: new Set(["ink"]), styles: new Set(["p"]) };

const edited: DesignSections = {
  tokens: {
    tokens: [
      token("lift", "shadow", "0 1px 2px #000"),
      token("z", "dimension", "56px"),
    ],
    siteText: { h1: { fontSize: { $token: "z" } } },
  },
  fonts: null,
  classes: [
    style("s", "uses-ink", { color: "#222" }),
    style("a", "gamma", { color: "#000" }),
    style("b", "alpha", { color: "#000" }),
    style("n", "new", { fontSize: { $token: "z" } }),
  ],
};

/** Every value the JSON names by `$token`, `var(--site-…)` or `textStyle`. */
function references(
  value: unknown,
  out = { tokens: new Set<string>(), styles: new Set<string>() }
) {
  if (typeof value === "string") {
    for (const match of value.matchAll(/var\(--site-([a-z0-9-]+)\)/g)) {
      out.tokens.add(match[1] as string);
    }
  } else if (Array.isArray(value)) {
    for (const item of value) references(item, out);
  } else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (key === "$token" && typeof child === "string") out.tokens.add(child);
      else if (key === "textStyle" && typeof child === "string")
        out.styles.add(child);
      else references(child, out);
    }
  }
  return out;
}

/** What is wrong with a live design, by the oracle's own reading. */
function brokenIn(design: DesignSections): string[] {
  const tokens = (design.tokens as { tokens: { id: string }[] }).tokens;
  const classes =
    (design.classes as { id: string; slug: string }[] | null) ?? [];
  const defined = new Set(tokens.map(entry => entry.id));
  const styles = new Set(classes.map(entry => entry.id));
  const refs = references({ tokens: design.tokens, classes: design.classes });
  const broken = [
    ...[...refs.tokens]
      .filter(id => !defined.has(id))
      .map(id => `variable ${id}`),
    ...[...refs.styles].filter(id => !styles.has(id)).map(id => `style ${id}`),
  ];
  const slugs = classes.map(entry => entry.slug);
  if (new Set(slugs).size !== slugs.length) broken.push("two styles, one name");
  for (const id of pageUses.variables) {
    if (!defined.has(id)) broken.push(`a page's variable ${id}`);
  }
  for (const id of pageUses.styles) {
    if (!styles.has(id)) broken.push(`a page's style ${id}`);
  }
  return broken;
}

/**
 * The stored pages' uses as the route asks them: a variable it would take
 * from the live site is refused while a page uses it, and a shared style
 * likewise.
 */
const inUse: DesignChangesSetup["inUse"] = {
  variables: () => async removable => {
    const used = removable.filter(entry => pageUses.variables.has(entry.id));
    if (used.length > 0) throw new Error("A page uses this variable.");
  },
  styles: () => ({
    uses: async ids =>
      ids
        .filter(id => pageUses.styles.has(id))
        .map(id => ({ kind: "collection" as const, slug: "pages", id })),
  }),
};

function storeOf(record: DesignChangesRead) {
  let current = record;
  return {
    current: () => current,
    store: {
      read: async () => current,
      write: async (data: Record<string, unknown>) => {
        current = {
          ...current,
          changes: readDesignChanges(data.designChanges),
        };
      },
    },
  };
}

const waiting = draftedChanges(NO_DESIGN_CHANGES, {
  before: live,
  after: edited,
  by: "ana",
  at,
});
const list = designChangeList(edited, waiting).map(designChangeMark);

/** Every subset of the waiting changes, by bit mask. */
const subsets = Array.from({ length: 2 ** list.length }, (_, mask) =>
  list.filter((_, at2) => (mask >> at2) & 1)
).filter(subset => subset.length > 0);

describe("publishing design changes in any order", () => {
  it("covers a scenario whose changes depend on one another", () => {
    expect(list.map(change => change.key).sort()).toEqual([
      "style:a",
      "style:b",
      "style:n",
      "style:p",
      "style:s",
      "style:t",
      "text:h1",
      "token:ink",
      "token:lift",
      "token:z",
    ]);
    // The oracle has teeth: some subsets, put live with no check, break it.
    const unchecked = subsets.filter(
      subset =>
        brokenIn(
          publishedSections(
            edited,
            publishedChanges(
              waiting,
              subset.map(change => change.key),
              edited,
              { at }
            )
          )
        ).length > 0
    );
    expect(unchecked.length).toBeGreaterThan(0);
  });

  it("never leaves the live design broken, and publishes the whole list", async () => {
    let refused = 0;
    for (const subset of subsets) {
      const site = storeOf({ sections: edited, changes: waiting, rev: "1" });
      const request = new Request("http://site.test/x", {
        method: "POST",
        body: JSON.stringify({ changes: subset }),
      });
      try {
        await publishDesignChanges(request, {
          store: site.store,
          by: "ana",
          names: async () => new Map(),
          defaults: undefined,
          inUse,
        });
      } catch {
        refused += 1;
        continue;
      }
      expect(
        brokenIn(publishedSections(edited, site.current().changes)),
        subset.map(change => change.key).join(", ")
      ).toEqual([]);
      if (subset.length === list.length) {
        expect(site.current().changes.pending).toEqual({});
      }
    }
    expect(refused).toBeGreaterThan(0);
    expect(refused).toBeLessThan(subsets.length);
    // Every subset is published once: seconds of work, more on a busy machine.
  }, 60_000);
});

/** Publishes `subset` of `waiting` over `sections`; whether it was taken. */
async function tried(
  sections: DesignSections,
  changes: ReturnType<typeof draftedChanges>,
  subset: readonly ReturnType<typeof designChangeMark>[]
): Promise<{ taken: boolean; live: DesignSections }> {
  const site = storeOf({ sections, changes, rev: "1" });
  try {
    await publishDesignChanges(
      new Request("http://site.test/x", {
        method: "POST",
        body: JSON.stringify({ changes: subset }),
      }),
      {
        store: site.store,
        by: "ana",
        names: async () => new Map(),
        defaults: undefined,
      }
    );
  } catch {
    return { taken: false, live: publishedSections(sections, changes) };
  }
  return {
    taken: true,
    live: publishedSections(sections, site.current().changes),
  };
}

/** Every non-empty subset of `marks`. */
function everySubset<T>(marks: readonly T[]): T[][] {
  return Array.from({ length: 2 ** marks.length }, (_, mask) =>
    marks.filter((_, at2) => (mask >> at2) & 1)
  ).filter(subset => subset.length > 0);
}

describe("publishing a font family with duplicate faces, in any order", () => {
  const face = (family: string, url: string) => ({
    family,
    weight: "400",
    src: [{ url, format: "woff2" }],
  });
  const before: DesignSections = {
    tokens: { tokens: [token("ink", "color", "#111")] },
    fonts: [face("Inter", "/a.woff2"), face("Inter", "/b.woff2")],
    classes: null,
  };
  const after: DesignSections = {
    tokens: { tokens: [token("ink", "color", "#222")] },
    fonts: [
      face("Inter", "/a.woff2"),
      face("Inter", "/c.woff2"),
      face("Lora", "/l.woff2"),
    ],
    classes: null,
  };
  const changes = draftedChanges(NO_DESIGN_CHANGES, { before, after, at });
  const marks = designChangeList(after, changes).map(designChangeMark);

  /** The face the renderer draws for a family: the last one listed. */
  function drawn(design: DesignSections, family: string): string | undefined {
    const faces = (design.fonts ?? []) as {
      family: string;
      src: { url: string }[];
    }[];
    return faces.filter(entry => entry.family === family).at(-1)?.src[0]?.url;
  }

  it("draws, for each family, the face as published or as it was, never a stale duplicate", async () => {
    expect(marks.map(mark => mark.key).sort()).toEqual([
      "font:Inter 400 normal ",
      "font:Lora 400 normal ",
      "token:ink",
    ]);
    for (const subset of everySubset(marks)) {
      const keys = subset.map(mark => mark.key);
      const { taken, live } = await tried(after, changes, subset);
      expect(taken, keys.join(", ")).toBe(true);
      expect(drawn(live, "Inter"), keys.join(", ")).toBe(
        keys.includes("font:Inter 400 normal ") ? "/c.woff2" : "/b.woff2"
      );
      expect(drawn(live, "Lora"), keys.join(", ")).toBe(
        keys.includes("font:Lora 400 normal ") ? "/l.woff2" : undefined
      );
    }
  });
});

describe("publishing while a fluid text range waits, in any order", () => {
  const before: DesignSections = {
    tokens: {
      tokens: [token("ink", "color", "#111")],
      siteText: { h1: { fontSize: "48px" } },
    },
    fonts: null,
    classes: null,
  };
  const after: DesignSections = {
    tokens: {
      tokens: [token("ink", "color", "#222")],
      siteText: { h1: { fontSize: "56px" } },
      fluidRange: { min: 320, max: 1440 },
    },
    fonts: null,
    classes: null,
  };
  const changes = draftedChanges(NO_DESIGN_CHANGES, { before, after, at });
  const marks = designChangeList(after, changes).map(designChangeMark);

  it("publishes only the whole list, never the range apart from the rest", async () => {
    expect(marks.map(mark => mark.key).sort()).toEqual([
      "text:h1",
      "token:ink",
      "tokens:fluidRange",
    ]);
    for (const subset of everySubset(marks)) {
      const { taken, live } = await tried(after, changes, subset);
      const whole = subset.length === marks.length;
      expect(taken, subset.map(mark => mark.key).join(", ")).toBe(whole);
      expect((live.tokens as { fluidRange?: unknown }).fluidRange).toEqual(
        whole ? { min: 320, max: 1440 } : undefined
      );
    }
  });
});
