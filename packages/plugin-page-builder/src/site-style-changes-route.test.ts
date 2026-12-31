/**
 * Publishing and discarding the waiting design changes: what each request is
 * judged by, value by value, and what it writes.
 */
import { describe, expect, it } from "vitest";

import {
  discardDesignChanges,
  publishDesignChanges,
  type DesignChangesRead,
  type DesignChangesSetup,
} from "./site-style-changes-route";
import {
  designChangeList,
  designChangeMark,
  draftedChanges,
  NO_DESIGN_CHANGES,
  readDesignChanges,
  type DesignSections,
} from "./site-style-drafts";

const brand = (light: string) => ({
  id: "brand",
  name: "color.brand",
  label: "Brand color",
  kind: "color",
  values: { light },
});

const at = "2026-12-15T05:00:00.000Z";

const published: DesignSections = {
  tokens: { tokens: [brand("#2563EB")] },
  fonts: null,
  classes: null,
};

/** A Single in memory: one record, its version bumped on every write. */
function memoryStore(record: DesignChangesRead) {
  let current = record;
  const writes: Record<string, unknown>[] = [];
  return {
    writes,
    current: () => current,
    store: {
      read: async () => current,
      write: async (data: Record<string, unknown>, from: DesignChangesRead) => {
        if (from.rev !== current.rev) throw new Error("stale");
        writes.push(data);
        current = {
          sections: {
            tokens: "tokens" in data ? data.tokens : current.sections.tokens,
            fonts: "fonts" in data ? data.fonts : current.sections.fonts,
            classes:
              "classes" in data ? data.classes : current.sections.classes,
          },
          changes: readDesignChanges(data.designChanges),
          rev: String(Number(current.rev ?? "0") + 1),
        };
      },
    },
  };
}

/** A site where `by` drafted the brand color as `light`. */
function drafted(light: string, by: string): DesignChangesRead {
  const sections = { ...published, tokens: { tokens: [brand(light)] } };
  return {
    sections,
    changes: draftedChanges(NO_DESIGN_CHANGES, {
      before: published,
      after: sections,
      by,
      at,
    }),
    rev: "1",
  };
}

function setupOf(
  store: DesignChangesSetup["store"],
  by: string,
  names: Record<string, string> = { ana: "Ana Ruiz", ben: "Ben Ito" }
): DesignChangesSetup {
  return {
    store,
    by,
    names: async ids =>
      new Map(ids.flatMap(id => (names[id] ? [[id, names[id]] as const] : []))),
    defaults: undefined,
    now: () => new Date("2026-12-15T06:00:00.000Z"),
  };
}

/** A list as the editor sends it: each change's mark. */
const sent = (list: ReturnType<typeof designChangeList>) =>
  list.map(designChangeMark);

const post = (body: unknown) =>
  new Request("http://site.test/x", {
    method: "POST",
    body: JSON.stringify(body),
  });

describe("publishing design changes", () => {
  it("publishes what the list showed, and the waiting change is gone", async () => {
    const site = memoryStore(drafted("#1D4ED8", "ana"));
    const listed = designChangeList(
      site.current().sections,
      site.current().changes
    );
    const response = await publishDesignChanges(
      post({ changes: sent(listed) }),
      setupOf(site.store, "ana")
    );
    expect(response.status).toBe(200);
    expect(site.current().changes.pending).toEqual({});
    expect(site.current().changes.settled["token:brand"]).toMatchObject({
      by: "ana",
      at: "2026-12-15T06:00:00.000Z",
    });
    // Only what waits is written: the sections are as the author left them.
    expect(Object.keys(site.writes[0] ?? {})).toEqual(["designChanges"]);
  });

  it("refuses the later publish of a value someone else published since, saying who", async () => {
    // Ben drafted his color and opened the list.
    const site = memoryStore(drafted("#BBBBBB", "ben"));
    const bensList = designChangeList(
      site.current().sections,
      site.current().changes
    );
    // Ana changed the same color to hers and published it.
    const anas = { ...published, tokens: { tokens: [brand("#AAAAAA")] } };
    const read = site.current();
    const changes = draftedChanges(read.changes, {
      before: read.sections,
      after: anas,
      by: "ana",
      at,
    });
    await site.store.write(
      { tokens: anas.tokens, designChanges: changes },
      read
    );
    await publishDesignChanges(
      post({
        changes: sent(
          designChangeList(site.current().sections, site.current().changes)
        ),
      }),
      setupOf(site.store, "ana")
    );
    const before = site.writes.length;
    // Ben publishes from his list: refused, naming Ana, and nothing is written.
    await expect(
      publishDesignChanges(
        post({ changes: sent(bensList) }),
        setupOf(site.store, "ben")
      )
    ).rejects.toMatchObject({
      code: "CONFLICT",
      publicMessage:
        "Brand color was changed by Ana Ruiz after you opened this list, so nothing was published. Open the list again to see the change.",
    });
    expect(site.writes.length).toBe(before);
    expect(site.current().sections.tokens).toEqual({
      tokens: [brand("#AAAAAA")],
    });
  });

  it("names someone else where the account has no name to show", async () => {
    const site = memoryStore(drafted("#BBBBBB", "ben"));
    const listed = designChangeList(
      site.current().sections,
      site.current().changes
    );
    const read = site.current();
    const theirs = { ...published, tokens: { tokens: [brand("#CCCCCC")] } };
    await site.store.write(
      {
        tokens: theirs.tokens,
        designChanges: draftedChanges(read.changes, {
          before: read.sections,
          after: theirs,
          by: "zed",
          at,
        }),
      },
      read
    );
    await expect(
      publishDesignChanges(
        post({ changes: sent(listed) }),
        setupOf(site.store, "ben")
      )
    ).rejects.toMatchObject({
      publicMessage: expect.stringContaining(
        "was changed by someone else after you opened this list"
      ),
    });
  });

  it("refuses a request naming no change", async () => {
    const site = memoryStore(drafted("#1D4ED8", "ana"));
    await expect(
      publishDesignChanges(post({ changes: [] }), setupOf(site.store, "ana"))
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
  });
});

describe("discarding design changes", () => {
  it("puts one value back to the live one and leaves the others waiting", async () => {
    const sections = {
      ...published,
      tokens: {
        tokens: [
          brand("#1D4ED8"),
          {
            id: "accent",
            name: "color.accent",
            kind: "color",
            values: { light: "#f00" },
          },
        ],
      },
    };
    const site = memoryStore({
      sections,
      changes: draftedChanges(NO_DESIGN_CHANGES, {
        before: published,
        after: sections,
        by: "ana",
        at,
      }),
      rev: "1",
    });
    const brandChange = designChangeList(sections, site.current().changes).find(
      change => change.key === "token:brand"
    );
    await discardDesignChanges(
      post({ changes: sent(brandChange === undefined ? [] : [brandChange]) }),
      setupOf(site.store, "ana")
    );
    expect(site.current().sections.tokens).toEqual({
      tokens: [
        brand("#2563EB"),
        {
          id: "accent",
          name: "color.accent",
          kind: "color",
          values: { light: "#f00" },
        },
      ],
    });
    expect(Object.keys(site.current().changes.pending)).toEqual([
      "token:accent",
    ]);
  });

  it("refuses to discard a value someone changed since the list was opened", async () => {
    const site = memoryStore(drafted("#1D4ED8", "ana"));
    const listed = designChangeList(
      site.current().sections,
      site.current().changes
    );
    const read = site.current();
    const bens = { ...published, tokens: { tokens: [brand("#BBBBBB")] } };
    await site.store.write(
      {
        tokens: bens.tokens,
        designChanges: draftedChanges(read.changes, {
          before: read.sections,
          after: bens,
          by: "ben",
          at,
        }),
      },
      read
    );
    await expect(
      discardDesignChanges(
        post({ changes: sent(listed) }),
        setupOf(site.store, "ana")
      )
    ).rejects.toMatchObject({
      code: "CONFLICT",
      publicMessage: expect.stringContaining(
        "Brand color was changed by Ben Ito"
      ),
    });
    expect(site.current().sections.tokens).toEqual({
      tokens: [brand("#BBBBBB")],
    });
  });
});

describe("what a publish leaves live must still resolve", () => {
  const accent = {
    id: "accent",
    name: "color.accent",
    kind: "color",
    values: { light: "#f00" },
  };
  const card = (styles: Record<string, unknown>) => ({
    id: "card",
    slug: "card",
    label: "Card",
    orderIndex: 0,
    styles,
  });
  const usesAccent = card({ base: { color: { $token: "accent" } } });
  const plain = card({ base: { color: "#000" } });

  it("refuses publishing a variable's removal while a live shared style still uses it", async () => {
    const live: DesignSections = {
      tokens: { tokens: [accent] },
      fonts: null,
      classes: [usesAccent],
    };
    // The style stops using the accent, then the accent is removed: both wait.
    const edited: DesignSections = {
      tokens: { tokens: [] },
      fonts: null,
      classes: [plain],
    };
    const site = memoryStore({
      sections: edited,
      changes: draftedChanges(NO_DESIGN_CHANGES, {
        before: live,
        after: edited,
        by: "ana",
        at,
      }),
      rev: "1",
    });
    const onlyRemoval = sent(
      designChangeList(edited, site.current().changes)
    ).filter(change => change.key === "token:accent");
    await expect(
      publishDesignChanges(
        post({ changes: onlyRemoval }),
        setupOf(site.store, "ana")
      )
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(site.writes).toHaveLength(0);
    // Published together, nothing is left unresolved.
    const both = sent(designChangeList(edited, site.current().changes));
    await publishDesignChanges(
      post({ changes: both }),
      setupOf(site.store, "ana")
    );
    expect(site.current().changes.pending).toEqual({});
  });
});

describe("what a publish leaves live must still resolve: text styles and long keys", () => {
  const eyebrow = {
    id: "eyebrow",
    slug: "eyebrow",
    label: "Eyebrow",
    orderIndex: 0,
    styles: { base: { fontWeight: 600 } },
  };

  it("refuses publishing a text style's removal while a live Default text row still follows it", async () => {
    const live: DesignSections = {
      tokens: { tokens: [], siteText: { h1: { textStyle: "eyebrow" } } },
      fonts: null,
      classes: [eyebrow],
    };
    // The row stops following it, then the style is removed: both wait.
    const edited: DesignSections = {
      tokens: { tokens: [], siteText: { h1: { fontSize: "48px" } } },
      fonts: null,
      classes: [],
    };
    const site = memoryStore({
      sections: edited,
      changes: draftedChanges(NO_DESIGN_CHANGES, {
        before: live,
        after: edited,
        by: "ana",
        at,
      }),
      rev: "1",
    });
    const onlyRemoval = sent(
      designChangeList(edited, site.current().changes)
    ).filter(change => change.key === "style:eyebrow");
    await expect(
      publishDesignChanges(
        post({ changes: onlyRemoval }),
        setupOf(site.store, "ana")
      )
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(site.writes).toHaveLength(0);
    const both = sent(designChangeList(edited, site.current().changes));
    await publishDesignChanges(
      post({ changes: both }),
      setupOf(site.store, "ana")
    );
    expect(site.current().changes.pending).toEqual({});
  });

  it("publishes a font face whose key holds a long character range", async () => {
    const face = {
      family: "Example",
      weight: "400",
      style: "normal",
      unicodeRange: Array.from(
        { length: 300 },
        (_, at) => `U+${(0x4e00 + at).toString(16)}`
      ).join(","),
      src: [{ url: "/fonts/example.woff2", format: "woff2" }],
    };
    const before: DesignSections = {
      tokens: { tokens: [] },
      fonts: [],
      classes: null,
    };
    const after: DesignSections = {
      tokens: { tokens: [] },
      fonts: [face],
      classes: null,
    };
    const site = memoryStore({
      sections: after,
      changes: draftedChanges(NO_DESIGN_CHANGES, {
        before,
        after,
        by: "ana",
        at,
      }),
      rev: "1",
    });
    const listed = sent(designChangeList(after, site.current().changes));
    expect(listed[0]?.key.length).toBeGreaterThan(300);
    const response = await publishDesignChanges(
      post({ changes: listed }),
      setupOf(site.store, "ana")
    );
    expect(response.status).toBe(200);
  });
});

describe("what a publish leaves live must still resolve: variables naming variables", () => {
  it("refuses publishing a variable's removal while a live variable still names it", async () => {
    const colour = {
      id: "ink",
      name: "color.ink",
      kind: "color",
      values: { light: "#111" },
    };
    const shadow = (light: string) => ({
      id: "lift",
      name: "shadow.lift",
      kind: "shadow",
      values: { light },
    });
    const live: DesignSections = {
      tokens: { tokens: [colour, shadow("0 1px 2px var(--site-ink)")] },
      fonts: null,
      classes: null,
    };
    // The shadow stops naming the colour, then the colour goes: both wait.
    const edited: DesignSections = {
      tokens: { tokens: [shadow("0 1px 2px #000")] },
      fonts: null,
      classes: null,
    };
    const site = memoryStore({
      sections: edited,
      changes: draftedChanges(NO_DESIGN_CHANGES, {
        before: live,
        after: edited,
        by: "ana",
        at,
      }),
      rev: "1",
    });
    const onlyRemoval = sent(
      designChangeList(edited, site.current().changes)
    ).filter(change => change.key === "token:ink");
    await expect(
      publishDesignChanges(
        post({ changes: onlyRemoval }),
        setupOf(site.store, "ana")
      )
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const both = sent(designChangeList(edited, site.current().changes));
    await publishDesignChanges(
      post({ changes: both }),
      setupOf(site.store, "ana")
    );
    expect(site.current().changes.pending).toEqual({});
  });
});

describe("what a publish leaves live must still resolve: what it adds", () => {
  const display = {
    id: "display",
    name: "font-size.display",
    kind: "dimension",
    values: { light: "56px" },
  };
  const published: DesignSections = {
    tokens: { tokens: [] },
    fonts: null,
    classes: null,
  };

  async function refusedAlone(edited: DesignSections, key: string) {
    const site = memoryStore({
      sections: edited,
      changes: draftedChanges(NO_DESIGN_CHANGES, {
        before: published,
        after: edited,
        by: "ana",
        at,
      }),
      rev: "1",
    });
    const alone = sent(designChangeList(edited, site.current().changes)).filter(
      change => change.key === key
    );
    await expect(
      publishDesignChanges(post({ changes: alone }), setupOf(site.store, "ana"))
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const all = sent(designChangeList(edited, site.current().changes));
    await publishDesignChanges(
      post({ changes: all }),
      setupOf(site.store, "ana")
    );
    expect(site.current().changes.pending).toEqual({});
  }

  it("refuses publishing a Default text row without the new variable it uses", async () => {
    await refusedAlone(
      {
        tokens: {
          tokens: [display],
          siteText: { h1: { fontSize: { $token: "display" } } },
        },
        fonts: null,
        classes: null,
      },
      "text:h1"
    );
  });

  it("refuses publishing a new variable without the new variable it names", async () => {
    const ink = {
      id: "ink",
      name: "color.ink",
      kind: "color",
      values: { light: "#111" },
    };
    const lift = {
      id: "lift",
      name: "shadow.lift",
      kind: "shadow",
      values: { light: "0 1px 2px var(--site-ink)" },
    };
    await refusedAlone(
      { tokens: { tokens: [ink, lift] }, fonts: null, classes: null },
      "token:lift"
    );
  });
});

describe("what a publish leaves live must be a library the Single would store", () => {
  it("refuses publishing one rename that would give two live styles one name", async () => {
    const style = (id: string, slug: string, orderIndex: number) => ({
      id,
      slug,
      label: slug,
      orderIndex,
      styles: { base: { color: "#000" } },
    });
    const live: DesignSections = {
      tokens: { tokens: [] },
      fonts: null,
      classes: [style("a", "alpha", 0), style("b", "beta", 1)],
    };
    // A is renamed gamma, then B takes alpha: both wait.
    const edited: DesignSections = {
      tokens: { tokens: [] },
      fonts: null,
      classes: [style("a", "gamma", 0), style("b", "alpha", 1)],
    };
    const site = memoryStore({
      sections: edited,
      changes: draftedChanges(NO_DESIGN_CHANGES, {
        before: live,
        after: edited,
        by: "ana",
        at,
      }),
      rev: "1",
    });
    const onlyB = sent(designChangeList(edited, site.current().changes)).filter(
      change => change.key === "style:b"
    );
    await expect(
      publishDesignChanges(post({ changes: onlyB }), setupOf(site.store, "ana"))
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const both = sent(designChangeList(edited, site.current().changes));
    await publishDesignChanges(
      post({ changes: both }),
      setupOf(site.store, "ana")
    );
    expect(site.current().changes.pending).toEqual({});
  });
});

describe("what a publish takes away while a stored page still uses it", () => {
  const accent = {
    id: "accent",
    name: "color.accent",
    kind: "color",
    values: { light: "#f00" },
  };
  const card = {
    id: "card",
    slug: "card",
    label: "Card",
    orderIndex: 0,
    styles: { base: { base: { color: "#000" } } },
  };
  const live: DesignSections = {
    tokens: { tokens: [accent] },
    fonts: null,
    classes: [card],
  };
  const edited: DesignSections = {
    tokens: { tokens: [] },
    fonts: null,
    classes: [],
  };

  function siteWith() {
    return memoryStore({
      sections: edited,
      changes: draftedChanges(NO_DESIGN_CHANGES, {
        before: live,
        after: edited,
        by: "ana",
        at,
      }),
      rev: "1",
    });
  }

  it("refuses publishing a variable's removal that a stored page still uses", async () => {
    const site = siteWith();
    const asked: string[][] = [];
    const setup = {
      ...setupOf(site.store, "ana"),
      inUse: {
        variables: () => async (removable: readonly { id: string }[]) => {
          asked.push(removable.map(variable => variable.id));
          throw new Error("Accent is used on 2 pages.");
        },
        styles: () => ({ uses: async () => [] }),
      },
    };
    const only = sent(designChangeList(edited, site.current().changes)).filter(
      change => change.key === "token:accent"
    );
    await expect(
      publishDesignChanges(post({ changes: only }), setup)
    ).rejects.toThrow("Accent is used on 2 pages.");
    expect(asked).toEqual([["accent"]]);
    expect(site.writes).toHaveLength(0);
  });

  it("refuses publishing a shared style's removal that a stored page still applies", async () => {
    const site = siteWith();
    const setup = {
      ...setupOf(site.store, "ana"),
      inUse: {
        variables: () => undefined,
        styles: () => ({
          uses: async (ids: readonly string[]) =>
            ids.map(id => ({
              kind: "collection" as const,
              slug: "pages",
              id: `p-${id}`,
            })),
        }),
      },
    };
    const only = sent(designChangeList(edited, site.current().changes)).filter(
      change => change.key === "style:card"
    );
    await expect(
      publishDesignChanges(post({ changes: only }), setup)
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    expect(site.writes).toHaveLength(0);
  });
});

/**
 * A list's marks name each change by its content: what happened to the value
 * since the list was opened decides each request, whoever did it.
 */
describe("a list's marks, against what happened since it was opened", () => {
  type Site = ReturnType<typeof memoryStore>;

  /** Ben writes the brand color as `light`, as the Design panel saves it. */
  async function edit(site: Site, light: string): Promise<void> {
    const read = site.current();
    const after = { ...published, tokens: { tokens: [brand(light)] } };
    await site.store.write(
      {
        tokens: after.tokens,
        designChanges: draftedChanges(read.changes, {
          before: read.sections,
          after,
          by: "ben",
          at,
        }),
      },
      read
    );
  }

  /** Ben publishes or discards everything from a list he opens now. */
  async function settleAll(site: Site, how: "publish" | "discard") {
    const now = site.current();
    const request = post({
      changes: sent(designChangeList(now.sections, now.changes)),
    });
    if (how === "publish") {
      await publishDesignChanges(request, setupOf(site.store, "ben"));
    } else {
      await discardDesignChanges(request, setupOf(site.store, "ben"));
    }
  }

  const since: Record<string, (site: Site) => Promise<void>> = {
    nothing: async () => {},
    "changed again": site => edit(site, "#000000"),
    "changed, then back to the listed value": async site => {
      await edit(site, "#000000");
      await edit(site, "#1D4ED8");
    },
    "published by someone else": site => settleAll(site, "publish"),
    "discarded by someone else": site => settleAll(site, "discard"),
    "discarded, then made again": async site => {
      await settleAll(site, "discard");
      await edit(site, "#1D4ED8");
    },
  };

  /** What each request answers: taken, refused naming Ben, or nothing to do. */
  const table: Record<string, { publish: string; discard: string }> = {
    nothing: { publish: "taken", discard: "taken" },
    "changed again": { publish: "refused", discard: "refused" },
    "changed, then back to the listed value": {
      publish: "taken",
      discard: "taken",
    },
    "published by someone else": { publish: "none", discard: "refused" },
    "discarded by someone else": { publish: "refused", discard: "none" },
    "discarded, then made again": { publish: "taken", discard: "taken" },
  };

  for (const [what, then] of Object.entries(since)) {
    for (const how of ["publish", "discard"] as const) {
      it(`${how}: ${what}`, async () => {
        const site = memoryStore(drafted("#1D4ED8", "ana"));
        const listed = sent(
          designChangeList(site.current().sections, site.current().changes)
        );
        await then(site);
        const before = site.writes.length;
        const act =
          how === "publish" ? publishDesignChanges : discardDesignChanges;
        let answer: string;
        try {
          const response = await act(
            post({ changes: listed }),
            setupOf(site.store, "ana")
          );
          answer = site.writes.length > before ? "taken" : "none";
          expect(response.status).toBe(200);
        } catch (error) {
          answer = "refused";
          expect(error).toMatchObject({
            code: "CONFLICT",
            publicMessage: expect.stringContaining(
              "Brand color was changed by Ben Ito"
            ),
          });
          expect(site.writes.length).toBe(before);
        }
        expect(answer).toBe(table[what]?.[how]);
      });
    }
  }
});
