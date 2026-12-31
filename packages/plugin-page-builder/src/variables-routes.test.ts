/**
 * The Variables panel's routes, against fakes of the usage index, the site's
 * shared styles and the stored tokens section: what each answers, what each
 * writes, and what each refuses.
 */
import {
  DEFAULT_LIMITS,
  DOCUMENT_FORMAT_VERSION,
  resolveSiteTokens,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import {
  variableUncountedPath,
  variableUsagePath,
  variableWhereUsedPath,
} from "./library-contract";
import type { StoredDocuments, StoredUse } from "./shared-style-rescan";
import type { SharedStyleUsageSource } from "./shared-styles-routes";
import {
  VARIABLE_REMOVE_WRITE_CONTEXT,
  type VariablesInUseCheck,
} from "./site-style-storage";
import type { UncoveredPage, UncoveredPages } from "./uncovered-pages";
import type { DocumentsUsing } from "./usage-count";
import type { UsageIndexHealth } from "./usage-index-health";
import {
  cleanUpEach,
  mergedSharedStyles,
  readVariableUsage,
  readVariableUses,
  refuseVariablesInUse,
  removeVariables,
  siteStyleVariableStore,
  variableRoutes,
  variablesInUseCheck,
  variableUsesPagesMax,
  type SiteStyleNow,
  type StillUsedVariables,
  type VariableRead,
  type VariableRemovalChecks,
  type VariableStore,
} from "./variables-routes";
import { siteTokensOverCode } from "./site-style-storage";

/** A site's variables with nothing of its own: the engine's, under `--site-`. */
const SITE: SiteTokenSet = resolveSiteTokens();

/** The site style a read is handed: these shared styles, and {@link SITE}. */
function siteStyleOf(classes: () => Promise<readonly unknown[]>): SiteStyleNow {
  return async () => ({ classes: await classes(), variables: SITE });
}

const WHOLE: UsageIndexHealth = {
  coversExistingDocuments: true,
  anyUndetermined: false,
};
const NOT_WHOLE: UsageIndexHealth = {
  ...WHOLE,
  coversExistingDocuments: false,
  // Scopes still to walk: what a count changes.
  backfillPending: true,
};

const brand = {
  name: "color.brand",
  label: "Brand",
  kind: "color",
  values: { light: "#123456" },
};
const accent = {
  id: "t-accent",
  name: "color.accent",
  kind: "color",
  values: { light: "#654321" },
};

/** A shared style whose own styles name `token`. */
const styleNaming = (id: string, label: string, token: string) => ({
  id,
  slug: id.replace(/^c-/, ""),
  label,
  orderIndex: 0,
  styles: { base: { base: { color: { $token: token } } } },
});

const KINDS: Record<string, "components" | "patterns"> = {
  components: "components",
  patterns: "patterns",
};

/** The variable usage index as a fake, recording each read. */
function usageOf(
  health: UsageIndexHealth,
  uses: Record<string, DocumentsUsing["collections"]> = {}
) {
  const batches: (readonly string[])[] = [];
  const source: SharedStyleUsageSource = {
    health: vi.fn(async () => health),
    documentsUsingEach: async ids => {
      batches.push(ids);
      return new Map(
        ids.map(id => [
          id,
          {
            collections: Object.hasOwn(uses, id) ? (uses[id] ?? []) : [],
            complete: health.coversExistingDocuments,
          },
        ])
      );
    },
    kindOf: collection => KINDS[collection] ?? "pages",
  };
  return { source, batches };
}

/** No block type of the site's names a variable in its default styles. */
const NO_BLOCKS = () => [];

/** A registered block type whose own default styles name `token`. */
const blockNaming = (name: string, label: string, token: string) => ({
  name,
  editor: { label },
  baseStyles: { base: { base: { color: { $token: token } } } },
});

/** A caller holding exactly the permissions named, as `action-resource`. */
const holding = (...held: string[]) => ({
  self: {
    singles: { "site-style": "renamed_site-style" },
    collections: {},
  } as never,
  caller: {
    can: vi.fn(async (action: string, resource: string) =>
      held.includes(`${action}-${resource}`)
    ),
  } as never,
});

const usageRequest = (...ids: string[]) =>
  new Request(`http://local${variableUsagePath(ids)}`);

const post = (body: unknown) =>
  new Request("http://local/variables/remove", {
    method: "POST",
    body: JSON.stringify(body),
  });

async function refusal(run: Promise<unknown>): Promise<unknown> {
  try {
    await run;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("the variable routes' permissions", () => {
  const setup = {
    defaults: undefined,
    usage: () => usageOf(WHOLE).source,
    blocks: NO_BLOCKS,
    inUse: () => ({
      inUse: async () => undefined,
      stillUsed: { uses: async () => [] },
    }),
  };
  const scope = {
    plugin: "@nextlyhq/plugin-page-builder",
    collection: (slug: string, action: string) => `${action}-${slug}`,
    single: (slug: string, action: string) => `${action}-renamed_${slug}`,
  };

  it("gates removal and the clean-up on Design's update, and leaves the reads to their handler", () => {
    expect(
      variableRoutes(setup).map(route => [
        route.method,
        route.path,
        route.requiredPermission?.(scope),
      ])
    ).toEqual([
      ["GET", "/variables/usage", undefined],
      ["GET", "/variables/where-used", undefined],
      ["POST", "/variables/remove", "update-renamed_site-style"],
      ["POST", "/variables/clean-up", "update-renamed_site-style"],
      ["GET", "/variables/uncounted", undefined],
    ]);
  });

  it("refuses a read to a caller who may not read Design, before reading anything", async () => {
    const usage = vi.fn(() => usageOf(WHOLE).source);
    const uncovered = vi.fn(() => ({
      list: async function* () {},
      forms: async () => [],
    }));
    const routes = variableRoutes({ ...setup, usage, uncovered });
    const [usageRoute, whereUsedRoute] = routes;
    const uncountedRoute = routes.at(-1);
    for (const ctx of [holding("read-pages"), { ...holding(), caller: null }]) {
      expect(
        await refusal(
          uncountedRoute!.handler(
            new Request(`http://local${variableUncountedPath(["t-accent"])}`),
            ctx as never
          )
        )
      ).toMatchObject({ code: "FORBIDDEN" });
      expect(
        await refusal(
          usageRoute!.handler(usageRequest("t-accent"), ctx as never)
        )
      ).toMatchObject({ code: "FORBIDDEN" });
      expect(
        await refusal(
          whereUsedRoute!.handler(
            new Request(`http://local${variableWhereUsedPath("t-accent", 1)}`),
            ctx as never
          )
        )
      ).toMatchObject({ code: "FORBIDDEN" });
    }
    expect(usage).not.toHaveBeenCalled();
    expect(uncovered).not.toHaveBeenCalled();
  });
});

describe("how widely variables are used", () => {
  const design = holding("read-renamed_site-style");

  it("counts each variable's documents by kind, and the shared styles naming it", async () => {
    const { source } = usageOf(WHOLE, {
      "t-accent": [
        { collection: "pages", documents: ["p1", "p2"] },
        { collection: "components", documents: ["k1"] },
      ],
    });
    const styles = [
      styleNaming("c-hero", "Hero", "t-accent"),
      styleNaming("c-card", "Card", "t-accent"),
      styleNaming("c-quote", "Quote", "color.brand"),
    ];
    const answer = await readVariableUsage(
      usageRequest("t-accent", "color.brand", "color.unused"),
      design,
      source,
      siteStyleOf(async () => styles),
      () => [
        blockNaming("acme/card", "Card", "color.brand"),
        blockNaming("acme/button", "Button", "color.brand"),
      ]
    );
    expect(answer).toEqual({
      whole: true,
      counting: false,
      // Counting now is Design's update, which this caller lacks.
      mayCount: false,
      variables: {
        "t-accent": {
          documents: 3,
          byKind: { pages: 2, components: 1, patterns: 0, layouts: 0 },
          // In id order, whatever order the site style lists them in.
          sharedStyles: ["c-card", "c-hero"],
          blockDefaults: [],
          variables: [],
          siteText: [],
          complete: true,
        },
        "color.brand": {
          documents: 0,
          byKind: { pages: 0, components: 0, patterns: 0, layouts: 0 },
          sharedStyles: ["c-quote"],
          // In type order, whatever order the registry lists them in.
          blockDefaults: ["acme/button", "acme/card"],
          variables: [],
          siteText: [],
          complete: true,
        },
        "color.unused": {
          documents: 0,
          byKind: { pages: 0, components: 0, patterns: 0, layouts: 0 },
          sharedStyles: [],
          blockDefaults: [],
          variables: [],
          siteText: [],
          complete: true,
        },
      },
    });
  });

  it("says the counts are floors while the index is not whole, and who may count now", async () => {
    const { source } = usageOf({ ...NOT_WHOLE, backfillPending: true });
    const answer = await readVariableUsage(
      usageRequest("t-accent"),
      holding("read-renamed_site-style", "update-renamed_site-style"),
      source,
      siteStyleOf(async () => []),
      NO_BLOCKS
    );
    expect(answer).toMatchObject({
      whole: false,
      counting: true,
      mayCount: true,
      variables: { "t-accent": { complete: false } },
    });
  });

  it("asks the index about a whole page of variables in one read, each once", async () => {
    const { source, batches } = usageOf(WHOLE);
    const sharedStyles = vi.fn(async () => []);
    await readVariableUsage(
      usageRequest("t-a", "t-b", "t-a"),
      design,
      source,
      siteStyleOf(sharedStyles),
      NO_BLOCKS
    );
    // Each identity once, with the key of the property it is written under.
    expect(batches).toEqual([
      ["t-a", "var:--site-t-a", "t-b", "var:--site-t-b"],
    ]);
    expect(sharedStyles).toHaveBeenCalledTimes(1);
  });

  it("answers for an identity named like an object's own machinery", async () => {
    // From entries: a `__proto__` key in a literal would set the prototype.
    const { source } = usageOf(
      WHOLE,
      Object.fromEntries([
        ["__proto__", [{ collection: "pages", documents: ["p1"] }]],
      ])
    );
    const answer = await readVariableUsage(
      usageRequest("__proto__"),
      design,
      source,
      siteStyleOf(async () => []),
      NO_BLOCKS
    );
    expect(Object.hasOwn(answer.variables, "__proto__")).toBe(true);
    expect(answer.variables.__proto__?.documents).toBe(1);
  });

  it("refuses no variable, more than a page of them, and an identity too long to be one", async () => {
    const { source } = usageOf(WHOLE);
    const many = Array.from({ length: 51 }, (_, n) => `t-${n}`);
    for (const ids of [[], many, ["x".repeat(257)]]) {
      expect(
        await refusal(
          readVariableUsage(
            usageRequest(...ids),
            design,
            source,
            siteStyleOf(async () => []),
            NO_BLOCKS
          )
        )
      ).toMatchObject({ code: "VALIDATION_ERROR" });
    }
  });
});

describe("how widely variables are used together", () => {
  const design = holding("read-renamed_site-style");
  /** Two variables sharing a page: p2 names both. */
  const shared = {
    "t-a": [{ collection: "pages", documents: ["p1", "p2"] }],
    "t-b": [
      { collection: "pages", documents: ["p2", "p3"] },
      { collection: "components", documents: ["k1"] },
    ],
    "t-c": [{ collection: "pages", documents: ["p1"] }],
  };
  const read = (req: Request, health: UsageIndexHealth = WHOLE) =>
    readVariableUsage(
      req,
      design,
      usageOf(health, shared).source,
      siteStyleOf(async () => [styleNaming("c-hero", "Hero", "t-a")]),
      NO_BLOCKS
    );

  it("counts each document once across the variables of a group, in the order asked", async () => {
    const answer = await read(
      new Request(
        `http://local${variableUsagePath(
          ["t-a", "t-b", "t-c"],
          [
            ["t-a", "t-b"],
            ["t-a", "t-c"],
          ]
        )}`
      )
    );
    // Numbers only: no document, shared style, block type or variable named.
    expect(answer.together).toEqual([
      {
        documents: 4,
        byKind: { pages: 3, components: 1, patterns: 0, layouts: 0 },
        complete: true,
      },
      {
        documents: 2,
        byKind: { pages: 2, components: 0, patterns: 0, layouts: 0 },
        complete: true,
      },
    ]);
    // Each variable's own count is as before.
    expect(answer.variables["t-b"]?.documents).toBe(3);
  });

  it("says a group's count is a floor while the index is not whole", async () => {
    const answer = await read(
      new Request(
        `http://local${variableUsagePath(["t-a", "t-b"], [["t-a", "t-b"]])}`
      ),
      NOT_WHOLE
    );
    expect(answer.together?.[0]?.complete).toBe(false);
  });

  it("answers no groups where none are asked, as before", async () => {
    const answer = await read(usageRequest("t-a", "t-b"));
    expect(Object.hasOwn(answer, "together")).toBe(false);
  });

  it("names a group's variables among the ids asked, whatever ids the path is handed", () => {
    // A member not among the ids is asked too, once, and a repeated id is
    // named by where it is first.
    expect(
      new URL(
        `http://local${variableUsagePath(["t-a", "t-a"], [["t-b", "t-a", "t-b"]])}`
      ).search
    ).toBe("?id=t-a&id=t-a&id=t-b&together=2%2C0%2C2");
  });

  it("refuses a group naming no id asked, or none, too many groups, and an unread spelling", async () => {
    const ids = "id=t-a&id=t-b";
    const many = Array.from({ length: 51 }, () => "together=0%2C1").join("&");
    for (const query of [
      `${ids}&together=2`,
      `${ids}&together=`,
      `${ids}&together=0%2Cx`,
      `${ids}&together=-1`,
      `${ids}&together=0%2C%2C1`,
      `${ids}&${many}`,
      `${ids}&together=${Array.from({ length: 51 }, () => "0").join("%2C")}`,
    ]) {
      expect(
        await refusal(
          read(new Request(`http://local/variables/usage?${query}`))
        )
      ).toMatchObject({ code: "VALIDATION_ERROR" });
    }
  });

  it("is refused, before anything is read, to a caller who may not read Design", async () => {
    const usage = vi.fn(() => usageOf(WHOLE, shared).source);
    const [usageRoute] = variableRoutes({
      defaults: undefined,
      usage,
      blocks: NO_BLOCKS,
      inUse: () => ({
        inUse: async () => undefined,
        stillUsed: { uses: async () => [] },
      }),
    });
    const req = new Request(
      `http://local${variableUsagePath(["t-a", "t-b"], [["t-a", "t-b"]])}`
    );
    for (const ctx of [holding("read-pages"), { ...holding(), caller: null }]) {
      expect(
        await refusal(usageRoute!.handler(req, ctx as never))
      ).toMatchObject({ code: "FORBIDDEN" });
    }
    expect(usage).not.toHaveBeenCalled();
  });
});

describe("where a variable is used", () => {
  const named = async (collection: string, ids: readonly string[]) =>
    collection === "secret" ? null : ids.map(id => ({ id, title: `T ${id}` }));

  async function uses(
    query: string,
    documents: DocumentsUsing["collections"],
    styles: readonly unknown[],
    blocks: ReturnType<typeof blockNaming>[] = []
  ) {
    const { source } = usageOf(WHOLE, { "t-accent": documents });
    const response = await readVariableUses(
      new Request(`http://local/variables/where-used?${query}`),
      source,
      { named, single: async () => null },
      siteStyleOf(async () => styles),
      () => blocks,
      "renamed_site-style"
    );
    return (await response.json()) as {
      items: { id: string; title: string; collection: string; kind: string }[];
      meta: Record<string, unknown>;
    };
  }

  it("names the shared styles first, in id order, then the block types, then the documents the caller may read", async () => {
    const body = await uses(
      "id=t-accent",
      [
        { collection: "pages", documents: ["p1"] },
        { collection: "secret", documents: ["s1", "s2"] },
      ],
      [
        styleNaming("c-hero", "Hero", "t-accent"),
        styleNaming("c-card", "Card", "t-accent"),
        styleNaming("c-quote", "Quote", "color.brand"),
      ],
      [
        blockNaming("acme/quote", "Quote", "color.brand"),
        blockNaming("acme/button", "Button", "t-accent"),
      ]
    );
    expect(body.items).toEqual([
      {
        id: "c-card",
        title: "Card",
        collection: "renamed_site-style",
        kind: "shared-style",
      },
      {
        id: "c-hero",
        title: "Hero",
        collection: "renamed_site-style",
        kind: "shared-style",
      },
      {
        id: "acme/button",
        title: "Button",
        collection: "",
        kind: "block-default",
      },
      { id: "p1", title: "T p1", collection: "pages", kind: "pages" },
    ]);
    expect(body.meta).toMatchObject({ total: 4, hiddenCount: 2 });
  });

  it("names each block type's look apart when two types' own looks share an id", async () => {
    // Two block types' own looks may carry one id: each is its own place,
    // named with its type, so the right one can be opened.
    const look = (blockType: string) => ({
      ...styleNaming("look-default", "Default", "t-accent"),
      blockType,
    });
    const body = await uses(
      "id=t-accent",
      [],
      [
        look("core/heading"),
        look("core/button"),
        styleNaming("c-card", "Card", "t-accent"),
      ]
    );
    expect(body.items).toEqual([
      {
        id: "c-card",
        title: "Card",
        collection: "renamed_site-style",
        kind: "shared-style",
      },
      {
        id: "look-default",
        title: "Default",
        collection: "renamed_site-style",
        kind: "shared-style",
        blockType: "core/button",
      },
      {
        id: "look-default",
        title: "Default",
        collection: "renamed_site-style",
        kind: "shared-style",
        blockType: "core/heading",
      },
    ]);
  });

  it("pages the shared styles and the documents as one list", async () => {
    const styles = Array.from({ length: 15 }, (_, n) =>
      styleNaming(`c-${String(n).padStart(2, "0")}`, `S${n}`, "t-accent")
    );
    const documents = Array.from(
      { length: 10 },
      (_, n) => `p${String(n).padStart(2, "0")}`
    );
    const first = await uses(
      "id=t-accent",
      [{ collection: "pages", documents }],
      styles
    );
    const second = await uses(
      "id=t-accent&page=2",
      [{ collection: "pages", documents }],
      styles
    );
    expect(first.items.map(item => item.id)).toEqual([
      ...styles.map(style => style.id),
      ...documents.slice(0, 5),
    ]);
    expect(second.items.map(item => item.id)).toEqual(documents.slice(5));
    expect(second.meta).toMatchObject({
      total: 25,
      page: 2,
      totalPages: 2,
      hasNext: false,
      hasPrev: true,
    });
  });

  it("reaches the last page of the longest list a variable can have", async () => {
    // Every document one listing can name, then the shared styles beside
    // them: three places past the documents' own last page.
    const documents = Array.from(
      { length: variableUsesPagesMax(0) * 20 },
      (_, n) => `p${String(n).padStart(5, "0")}`
    );
    const styles = [0, 1, 2].map(n =>
      styleNaming(`c-${n}`, `S${n}`, "t-accent")
    );
    const last = variableUsesPagesMax(styles.length);
    expect(last).toBe(variableUsesPagesMax(0) + 1);
    const body = await uses(
      `id=t-accent&page=${last}`,
      [{ collection: "pages", documents }],
      styles
    );
    expect(body.items.map(item => item.id)).toEqual(documents.slice(-3));
    expect(body.meta).toMatchObject({
      page: last,
      totalPages: last,
      hasNext: false,
    });
    expect(
      await refusal(
        uses(
          `id=t-accent&page=${last + 1}`,
          [{ collection: "pages", documents }],
          styles
        )
      )
    ).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("refuses a missing identity and a page that is not a positive whole number", async () => {
    for (const query of ["", "id=t-accent&page=0", "id=t-accent&page=two"]) {
      expect(await refusal(uses(query, [], []))).toMatchObject({
        code: "VALIDATION_ERROR",
      });
    }
  });
});

/** A rescan of the stored documents, recording what it was asked. */
function stillUsedOf(found: readonly StoredUse[], first?: string) {
  const uses = vi.fn<StillUsedVariables["uses"]>(async () => found);
  return {
    uses,
    stillUsed: {
      uses,
      ...(first === undefined ? {} : { firstReadable: async () => first }),
    } satisfies StillUsedVariables,
  };
}

describe("the in-use check every removal makes", () => {
  const removable = [
    { id: "t-accent", name: "Accent" },
    { id: "color.brand", name: "Brand" },
  ];
  const pathOf = (id: string) => `at:${id}`;

  it("refuses every removal while the index is not whole, and reads no document", async () => {
    const { stillUsed, uses } = stillUsedOf([]);
    expect(
      await refusal(
        refuseVariablesInUse(
          removable,
          [],
          SITE,
          { usage: usageOf(NOT_WHOLE).source, blocks: NO_BLOCKS, stillUsed },
          pathOf
        )
      )
    ).toMatchObject({
      code: "CONFLICT",
      publicMessage:
        "Nothing was removed. Some pages haven't been counted yet, so no variable can be removed.",
    });
    expect(uses).not.toHaveBeenCalled();
  });

  it("refuses a variable used on documents and one used only by a shared style, each at its path", async () => {
    const { stillUsed, uses } = stillUsedOf([]);
    const usage = usageOf(WHOLE, {
      "t-accent": [{ collection: "pages", documents: ["p1", "p2"] }],
    }).source;
    expect(
      await refusal(
        refuseVariablesInUse(
          removable,
          [
            styleNaming("c-card", "Card", "color.brand"),
            styleNaming("c-hero", "Hero", "color.brand"),
          ],
          SITE,
          { usage, blocks: NO_BLOCKS, stillUsed },
          pathOf
        )
      )
    ).toMatchObject({
      code: "VALIDATION_ERROR",
      publicData: {
        errors: [
          {
            path: "at:t-accent",
            code: "IN_USE",
            message: "Accent is used on 2 documents.",
          },
          {
            path: "at:color.brand",
            code: "IN_USE",
            message: "Brand is used by the shared styles Card, Hero.",
          },
        ],
      },
    });
    expect(uses).not.toHaveBeenCalled();
  });

  it("refuses a variable a registered block type's own default styles name, before reading any document", async () => {
    const { stillUsed, uses } = stillUsedOf([]);
    expect(
      await refusal(
        refuseVariablesInUse(
          removable,
          [],
          SITE,
          {
            usage: usageOf(WHOLE).source,
            blocks: () => [
              blockNaming("acme/card", "Card", "color.brand"),
              blockNaming("acme/button", "Button", "t-accent"),
              blockNaming("acme/badge", "Badge", "t-accent"),
            ],
            stillUsed,
          },
          pathOf
        )
      )
    ).toMatchObject({
      code: "VALIDATION_ERROR",
      publicData: {
        errors: [
          {
            path: "at:t-accent",
            code: "IN_USE",
            message:
              "Accent is used by the Badge, Button blocks' default styles.",
          },
          {
            path: "at:color.brand",
            code: "IN_USE",
            message: "Brand is used by the Card block's default style.",
          },
        ],
      },
    });
    expect(uses).not.toHaveBeenCalled();
  });

  it("refuses as a conflict, carrying no in-use code, when one variable is used and another's uses could not all be counted", async () => {
    const { stillUsed } = stillUsedOf([]);
    const usage: SharedStyleUsageSource = {
      health: async () => WHOLE,
      documentsUsingEach: async ids =>
        new Map(
          ids.map(id => [
            id,
            id === "t-accent"
              ? {
                  collections: [{ collection: "pages", documents: ["p1"] }],
                  complete: true,
                }
              : { collections: [], complete: false },
          ])
        ),
      kindOf: () => "pages",
    };
    const refused = await refusal(
      refuseVariablesInUse(
        removable,
        [],
        SITE,
        { usage, blocks: NO_BLOCKS, stillUsed },
        pathOf
      )
    );
    expect(refused).toMatchObject({
      code: "CONFLICT",
      publicMessage:
        "Nothing was removed. Accent is used on 1 document. Brand's uses could not all be counted.",
    });
    expect(JSON.stringify(refused)).not.toContain("IN_USE");
  });

  it("refuses a variable the index counts on nothing while a stored document still uses it", async () => {
    const { stillUsed, uses } = stillUsedOf(
      [
        { kind: "collection", slug: "pages", id: "p1" },
        { kind: "collection", slug: "pages", id: "p2" },
      ],
      "Home"
    );
    expect(
      await refusal(
        refuseVariablesInUse(
          removable.slice(0, 1),
          [],
          SITE,
          { usage: usageOf(WHOLE).source, blocks: NO_BLOCKS, stillUsed },
          pathOf
        )
      )
    ).toMatchObject({
      code: "VALIDATION_ERROR",
      publicData: {
        errors: [
          {
            path: "",
            code: "IN_USE",
            message:
              "Still used on Home and 1 more. Remove it from those pages first.",
          },
        ],
      },
    });
    // Asked by usage key: the identity, and the property it is written under.
    // The walk is handed the removal's signal, to stop by once its time is up.
    expect(uses).toHaveBeenCalledWith(
      ["t-accent", "var:--site-t-accent"],
      expect.any(AbortSignal)
    );
  });

  it("names no document when made for a write whose author it cannot ask", async () => {
    const { stillUsed } = stillUsedOf([
      { kind: "collection", slug: "pages", id: "p1" },
    ]);
    expect(
      await refusal(
        refuseVariablesInUse(
          removable,
          [],
          SITE,
          { usage: usageOf(WHOLE).source, blocks: NO_BLOCKS, stillUsed },
          pathOf
        )
      )
    ).toMatchObject({
      publicData: {
        errors: [
          {
            path: "",
            code: "IN_USE",
            message: "Still used on 1 page. Remove them from that page first.",
          },
        ],
      },
    });
  });

  describe("where the index cannot become whole", () => {
    /** A gap no count closes: a page too large, or a field it cannot reach. */
    const GAP: UsageIndexHealth = {
      ...WHOLE,
      coversExistingDocuments: false,
      backfillPending: false,
    };
    /** The index as a fake, judging its counts by the health it is asked with. */
    const gapUsage = (
      uses: Record<string, DocumentsUsing["collections"]> = {}
    ): SharedStyleUsageSource => ({
      health: async () => GAP,
      documentsUsingEach: async (ids, health) =>
        new Map(
          ids.map(id => [
            id,
            {
              collections: Object.hasOwn(uses, id) ? (uses[id] ?? []) : [],
              complete:
                health.coversExistingDocuments && !health.anyUndetermined,
            },
          ])
        ),
      kindOf: () => "pages",
    });
    const p1: UncoveredPage = {
      scope: "collection",
      entity: "pages",
      entityKey: "p1",
    };
    /** The one uncovered page, its stored form naming `identity`, or failing. */
    const uncoveredOf = (identity?: string | "fails"): UncoveredPages => ({
      list: async function* () {
        yield p1;
      },
      forms: async () => {
        if (identity === "fails") throw new Error("unreadable");
        return [
          identity === undefined
            ? { content: {} }
            : { content: { color: { $token: identity } } },
        ];
      },
    });

    it("passes variables no uncovered page uses, judging the index's counts as whole", async () => {
      const { stillUsed } = stillUsedOf([]);
      await expect(
        refuseVariablesInUse(
          removable,
          [],
          SITE,
          {
            usage: gapUsage(),
            blocks: NO_BLOCKS,
            stillUsed,
            uncovered: uncoveredOf("t-other"),
          },
          pathOf
        )
      ).resolves.toBeUndefined();
    });

    it("refuses a variable used on an uncovered page as in use, naming the page", async () => {
      const { stillUsed, uses } = stillUsedOf([], "Pricing");
      expect(
        await refusal(
          refuseVariablesInUse(
            removable,
            [],
            SITE,
            {
              usage: gapUsage(),
              blocks: NO_BLOCKS,
              stillUsed,
              uncovered: uncoveredOf("t-accent"),
            },
            pathOf
          )
        )
      ).toMatchObject({
        code: "VALIDATION_ERROR",
        publicData: {
          errors: [
            {
              path: "at:t-accent",
              code: "IN_USE",
              message: "Accent is used on Pricing.",
            },
          ],
        },
      });
      expect(uses).not.toHaveBeenCalled();
    });

    it("refuses, naming the page, where an uncovered page cannot be read", async () => {
      const { stillUsed, uses } = stillUsedOf([], "Pricing");
      expect(
        await refusal(
          refuseVariablesInUse(
            removable,
            [],
            SITE,
            {
              usage: gapUsage(),
              blocks: NO_BLOCKS,
              stillUsed,
              uncovered: uncoveredOf("fails"),
            },
            pathOf
          )
        )
      ).toMatchObject({
        code: "CONFLICT",
        publicMessage:
          "Nothing was removed. Pricing could not be read to check whether it uses the variables, so nothing can be removed until it is. Try again shortly.",
      });
      expect(uses).not.toHaveBeenCalled();
    });

    it("still refuses a variable the index counts on a page it covers", async () => {
      const { stillUsed } = stillUsedOf([]);
      expect(
        await refusal(
          refuseVariablesInUse(
            removable,
            [],
            SITE,
            {
              usage: gapUsage({
                "color.brand": [{ collection: "pages", documents: ["p2"] }],
              }),
              blocks: NO_BLOCKS,
              stillUsed,
              uncovered: uncoveredOf(),
            },
            pathOf
          )
        )
      ).toMatchObject({
        code: "VALIDATION_ERROR",
        publicData: {
          errors: [
            {
              path: "at:color.brand",
              code: "IN_USE",
              message: "Brand is used on 1 document.",
            },
          ],
        },
      });
    });

    it("reads no uncovered page while the index still has pages to count", async () => {
      const { stillUsed } = stillUsedOf([]);
      const uncovered = uncoveredOf();
      const list = vi.spyOn(uncovered, "list");
      expect(
        await refusal(
          refuseVariablesInUse(
            removable,
            [],
            SITE,
            {
              usage: usageOf(NOT_WHOLE).source,
              blocks: NO_BLOCKS,
              stillUsed,
              uncovered,
            },
            pathOf
          )
        )
      ).toMatchObject({ code: "CONFLICT" });
      expect(list).not.toHaveBeenCalled();
    });
  });

  it("passes variables nothing uses, and asks nothing about none", async () => {
    const { stillUsed, uses } = stillUsedOf([]);
    const usage = usageOf(WHOLE);
    await expect(
      refuseVariablesInUse(
        removable,
        [styleNaming("c-card", "Card", "color.other")],
        SITE,
        { usage: usage.source, blocks: NO_BLOCKS, stillUsed },
        pathOf
      )
    ).resolves.toBeUndefined();
    expect(uses).toHaveBeenCalledTimes(1);

    const idle = usageOf(WHOLE);
    await refuseVariablesInUse(
      [],
      [],
      SITE,
      { usage: idle.source, blocks: NO_BLOCKS, stillUsed },
      pathOf
    );
    expect(idle.source.health).not.toHaveBeenCalled();
  });
});

/** A write refused because the Single was saved since its read. */
const staleRefusal = () =>
  NextlyError.staleVersion({ data: { currentVersion: "9" } });

/** A store over the stored tokens section, recording each write. */
function storeOf(
  section: Record<string, unknown>,
  rev?: string,
  /** Site text rows the site's code supplies, under the section's own. */
  codeText?: Record<string, unknown>
) {
  // The site's variables as a write leaves them: the engine's, with the
  // section's Site text rows over the code's, row by row, as the merge does.
  const variablesWith = (after: Record<string, unknown>): SiteTokenSet => {
    const rows = {
      ...codeText,
      ...(after.siteText as Record<string, unknown> | undefined),
    };
    return Object.keys(rows).length === 0
      ? SITE
      : { ...SITE, siteText: rows as SiteTokenSet["siteText"] };
  };
  const read: VariableRead = {
    section,
    classes: [styleNaming("c-card", "Card", "color.other")],
    variablesWith,
    rev,
  };
  // Each write answers the document it left, with the next version.
  let version = Number(rev ?? "0");
  const write = vi.fn<VariableStore["write"]>(async written => {
    version += 1;
    return {
      section: written,
      classes: read.classes,
      variablesWith: read.variablesWith,
      rev: String(version),
    };
  });
  return { store: { read: async () => read, write }, write, read };
}

/** The removal's checks: `inUse` as given, and a final rescan finding `found`. */
function checksOf(
  inUse: VariablesInUseCheck = async () => undefined,
  found: readonly StoredUse[] = []
): VariableRemovalChecks & { uses: ReturnType<typeof stillUsedOf>["uses"] } {
  const { stillUsed, uses } = stillUsedOf(found, "Home");
  return { inUse, stillUsed, uses };
}

describe("removing variables", () => {
  const supplied = new Set(["color.code"]);

  it("removes an unused variable the site added, keeping the rest of the section as stored", async () => {
    const unreadable = { name: 42 };
    const { store, write, read } = storeOf(
      { tokens: [brand, accent, unreadable], fonts: ["kept"] },
      "7"
    );
    const inUse = vi.fn<VariablesInUseCheck>(async () => undefined);
    const response = await removeVariables(
      post({ ids: ["t-accent"] }),
      store,
      supplied,
      checksOf(inUse)
    );

    // Judged on the read the write is made from, with its shared styles.
    expect(inUse).toHaveBeenCalledWith(
      [{ id: "t-accent", name: "Accent" }],
      read.classes,
      SITE
    );
    expect(write).toHaveBeenCalledWith(
      { tokens: [brand, unreadable], fonts: ["kept"] },
      read
    );
    expect(await response.json()).toEqual({
      message: "The variable was removed.",
      item: { ids: ["t-accent"] },
    });
  });

  it("writes once, and leaves the stored documents' last read to its write's own transaction", async () => {
    const { store, write } = storeOf({ tokens: [brand, accent] }, "7");
    const checks = checksOf();
    await removeVariables(post({ ids: ["t-accent"] }), store, supplied, checks);
    expect(write).toHaveBeenCalledTimes(1);
    // Read again inside the write's transaction, under the composition graph
    // lock (`site-style-removal-lock`), not by the route after it.
    expect(checks.uses).not.toHaveBeenCalled();
  });

  describe("a removal's write refused because the Single was saved meanwhile", () => {
    const added = {
      id: "t-new",
      name: "color.new",
      kind: "color",
      values: { light: "#abcdef" },
    };

    /** A store read at version 7, then at 8 holding `newer`; 7's write refused. */
    function savedMeanwhile(newer: VariableRead) {
      const { store, write } = storeOf({ tokens: [brand, accent] }, "7");
      store.read = vi
        .fn<VariableStore["read"]>()
        .mockResolvedValueOnce({
          section: { tokens: [brand, accent] },
          classes: [],
          variablesWith: () => SITE,
          rev: "7",
        })
        .mockResolvedValue(newer);
      write.mockRejectedValueOnce(staleRefusal());
      return { store, write };
    }

    it("removes again from the newest section, keeping a variable added meanwhile", async () => {
      const newer: VariableRead = {
        section: { tokens: [brand, accent, added] },
        classes: [],
        variablesWith: () => SITE,
        rev: "8",
      };
      const { store, write } = savedMeanwhile(newer);
      const inUse = vi.fn<VariablesInUseCheck>(async () => undefined);
      const response = await removeVariables(
        post({ ids: ["t-accent"] }),
        store,
        supplied,
        checksOf(inUse)
      );
      expect(response.status).toBe(200);
      expect(write).toHaveBeenCalledTimes(2);
      expect(write.mock.calls[1]).toEqual([{ tokens: [brand, added] }, newer]);
      // Judged again on the newest read's shared styles.
      expect(inUse).toHaveBeenLastCalledWith(
        [{ id: "t-accent", name: "Accent" }],
        newer.classes,
        SITE
      );
    });

    it("refuses as the in-use check does when a shared style saved meanwhile uses the variable", async () => {
      const naming = styleNaming("c-new", "New", "t-accent");
      const { store, write } = savedMeanwhile({
        section: { tokens: [brand, accent] },
        classes: [naming],
        variablesWith: () => SITE,
        rev: "8",
      });
      const inUseRefusal = new Error("in use by New");
      const inUse = vi.fn<VariablesInUseCheck>(async (_removable, classes) => {
        if (classes.includes(naming)) throw inUseRefusal;
      });
      expect(
        await refusal(
          removeVariables(
            post({ ids: ["t-accent"] }),
            store,
            supplied,
            checksOf(inUse)
          )
        )
      ).toBe(inUseRefusal);
      expect(write).toHaveBeenCalledTimes(1);
    });

    it("refuses a variable removed meanwhile as one the site does not store", async () => {
      const { store, write } = savedMeanwhile({
        section: { tokens: [brand] },
        classes: [],
        variablesWith: () => SITE,
        rev: "8",
      });
      expect(
        await refusal(
          removeVariables(
            post({ ids: ["t-accent"] }),
            store,
            supplied,
            checksOf()
          )
        )
      ).toMatchObject({ code: "NOT_FOUND" });
      expect(write).toHaveBeenCalledTimes(1);
    });
  });

  it("takes a removed colour out of the site's colour order", async () => {
    const { store, write } = storeOf({
      tokens: [brand, accent],
      order: ["t-accent", "color.brand", "color.gone"],
    });
    await removeVariables(
      post({ ids: ["t-accent"] }),
      store,
      supplied,
      checksOf()
    );
    // Left there, a later colour given its free name would be listed where
    // the removed one was.
    expect(write.mock.calls[0]?.[0]).toEqual({
      tokens: [brand],
      order: ["color.brand", "color.gone"],
    });
  });

  it("hands the clean-up what a removal took out, as stored, and the section it wrote", async () => {
    const { store, write } = storeOf(
      { tokens: [brand, accent], order: ["t-accent", "color.brand"] },
      "7"
    );
    const one = await cleanUpEach(store, supplied, checksOf()).remove(
      "t-accent"
    );
    expect(one).toEqual({
      taken: [{ id: "t-accent", entry: accent, at: 1, orderAt: 0 }],
      section: { tokens: [brand], order: ["color.brand"] },
    });
    // What it answers is what its one write stored.
    expect(write.mock.calls).toEqual([[one.section, expect.anything()]]);
  });

  it("names the stored variables for the clean-up", async () => {
    const { store } = storeOf({ tokens: [brand, accent] });
    expect(await cleanUpEach(store, supplied, checksOf()).names()).toEqual(
      new Map([
        ["color.brand", "Brand"],
        ["t-accent", "Accent"],
      ])
    );
  });

  it("removes several in one write, named by identity", async () => {
    const { store, write } = storeOf({ tokens: [brand, accent] });
    const response = await removeVariables(
      post({ ids: ["t-accent", "color.brand"] }),
      store,
      supplied,
      checksOf()
    );
    expect(write.mock.calls[0]?.[0]).toEqual({ tokens: [] });
    expect(await response.json()).toMatchObject({
      message: "2 variables were removed.",
    });
  });

  it("writes nothing when the in-use check refuses", async () => {
    const { store, write } = storeOf({ tokens: [accent] });
    const inUse = new Error("in use");
    expect(
      await refusal(
        removeVariables(
          post({ ids: ["t-accent"] }),
          store,
          supplied,
          checksOf(() => Promise.reject(inUse))
        )
      )
    ).toBe(inUse);
    expect(write).not.toHaveBeenCalled();
  });

  it("refuses a variable the site's code supplies, asking and writing nothing", async () => {
    const override = {
      name: "color.code",
      kind: "color",
      values: { light: "#fff" },
    };
    const { store, write } = storeOf({ tokens: [accent, override] });
    const inUse = vi.fn<VariablesInUseCheck>(async () => undefined);
    expect(
      await refusal(
        removeVariables(
          post({ ids: ["t-accent", "color.code"] }),
          store,
          supplied,
          checksOf(inUse)
        )
      )
    ).toMatchObject({
      code: "CONFLICT",
      publicMessage: expect.stringContaining(
        "is defined in the site's code, so it can be reset but not removed."
      ),
    });
    expect(inUse).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("refuses a variable the site does not store", async () => {
    const { store, write } = storeOf({ tokens: [accent] });
    expect(
      await refusal(
        removeVariables(post({ ids: ["t-none"] }), store, supplied, checksOf())
      )
    ).toMatchObject({ code: "NOT_FOUND" });
    expect(write).not.toHaveBeenCalled();
  });

  it("refuses a body that does not name variables", async () => {
    const { store } = storeOf({ tokens: [accent] });
    for (const body of [{}, { ids: [] }, { ids: ["t-accent"], extra: 1 }]) {
      expect(
        await refusal(removeVariables(post(body), store, supplied, checksOf()))
      ).toMatchObject({ code: "VALIDATION_ERROR" });
    }
  });
});

describe("the site style's stored variables, as the remove route reads and writes them", () => {
  const defaults = {
    classes: [styleNaming("c-code", "Code", "color.code")],
  };

  it("reads the stored section, stored as text too, with the shared styles merged and the version", async () => {
    const card = styleNaming("c-card", "Card", "t-accent");
    const store = siteStyleVariableStore(
      { self: { singles: {} }, user: null } as never,
      {
        findSingle: async () => ({
          tokens: JSON.stringify({ tokens: [accent] }),
          classes: [card],
          _rev: "4",
        }),
        updateSingle: async () => ({}),
      },
      defaults
    );
    const read = await store.read();
    expect(read.section).toEqual({ tokens: [accent] });
    expect(read.classes.map(entry => (entry as { id: string }).id)).toEqual([
      "c-code",
      "c-card",
    ]);
    expect(read.rev).toBe("4");
  });

  it("reads an empty section when nothing is stored", async () => {
    const store = siteStyleVariableStore(
      { self: { singles: {} }, user: null } as never,
      { findSingle: async () => null, updateSingle: async () => ({}) },
      undefined
    );
    expect(await store.read()).toEqual({
      section: {},
      classes: [],
      variablesWith: expect.any(Function),
      rev: undefined,
    });
  });

  it("writes the RESOLVED Single with the read's version, as the caller, marked as the route's write", async () => {
    const updates: unknown[] = [];
    const store = siteStyleVariableStore(
      {
        self: { singles: { "site-style": "renamed_site-style" } },
        user: { id: "user-1" },
      } as never,
      {
        findSingle: async () => ({}),
        updateSingle: async args => {
          updates.push(args);
          return {};
        },
      },
      undefined
    );
    await store.write(
      { tokens: [] },
      { section: {}, classes: [], variablesWith: () => SITE, rev: "9" }
    );
    expect(updates).toEqual([
      {
        slug: "renamed_site-style",
        data: { tokens: { tokens: [] }, _rev: "9" },
        overrideAccess: true,
        context: { ...VARIABLE_REMOVE_WRITE_CONTEXT },
        user: { id: "user-1" },
      },
    ]);
  });

  it("answers the document its write stored, with the version the write gave it", async () => {
    const store = siteStyleVariableStore(
      { self: { singles: {} }, user: null } as never,
      {
        findSingle: async () => ({}),
        updateSingle: async () => ({
          tokens: { tokens: [accent] },
          classes: [],
          _rev: "10",
        }),
      },
      undefined
    );
    expect(
      await store.write(
        { tokens: [accent] },
        { section: {}, classes: [], variablesWith: () => SITE, rev: "9" }
      )
    ).toEqual({
      section: { tokens: [accent] },
      classes: [],
      variablesWith: expect.any(Function),
      rev: "10",
    });
  });

  it("merges the code's shared styles under the stored ones by id", () => {
    const stored = { ...styleNaming("c-code", "Mine", "t-accent") };
    expect(mergedSharedStyles({ classes: [stored] }, defaults)).toEqual([
      expect.objectContaining({ id: "c-code", label: "Mine" }),
    ]);
  });
});

describe("the in-use check, bound to the stored documents", () => {
  /** A stored page whose one heading's colour names `token`. */
  const pageNaming = (id: string, token: string) => ({
    id,
    content: {
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "page",
      nodes: [
        {
          id: "n",
          type: "core/heading",
          version: 1,
          props: { text: "n", level: 2 },
          // A class named like a variable: a class walk would find it.
          classes: ["t-other"],
          styles: { base: { base: { color: { $token: token } } } },
        },
      ],
    },
  });
  const documentsOf = (rows: unknown[]): StoredDocuments => ({
    collections: async () => [
      { slug: "pages", label: "Pages", paths: ["content"] },
    ],
    singles: async () => [],
    rowsAfter: async () => ({ items: rows, hasNext: false }),
    rowsForms: async () => new Map(),
    singleForms: async () => [],
  });

  it("walks each stored document for the variables' own references", async () => {
    const firstReadable = vi.fn(async () => "Home");
    const check = variablesInUseCheck({
      usage: usageOf(WHOLE).source,
      blocks: NO_BLOCKS,
      documents: async () =>
        documentsOf([pageNaming("p1", "t-accent"), pageNaming("p2", "t-x")]),
      limits: DEFAULT_LIMITS,
      firstReadable,
      pathOf: id => id,
    });

    const refused = await refusal(
      check([{ id: "t-accent", name: "Accent" }], [], SITE)
    );
    expect(refused).toMatchObject({
      publicData: { errors: [{ path: "", code: "IN_USE" }] },
    });
    expect(firstReadable).toHaveBeenCalledWith([
      { kind: "collection", slug: "pages", id: "p1" },
    ]);
    // The control: a variable no document names, whatever its classes say.
    await expect(
      check([{ id: "t-other", name: "Other" }], [], SITE)
    ).resolves.toBeUndefined();
  });

  it("refuses within the box, counting the page, when naming it stalls", async () => {
    vi.useFakeTimers();
    try {
      const check = variablesInUseCheck({
        usage: usageOf(WHOLE).source,
        blocks: NO_BLOCKS,
        documents: async () => documentsOf([pageNaming("p1", "t-accent")]),
        limits: DEFAULT_LIMITS,
        // A lookup of the caller's titles that never answers.
        firstReadable: () => new Promise<string | undefined>(() => undefined),
        pathOf: id => id,
      });
      const seen: { error?: unknown } = {};
      void check([{ id: "t-accent", name: "Accent" }], [], SITE).catch(
        (error: unknown) => {
          seen.error = error;
        }
      );
      await vi.advanceTimersByTimeAsync(5_000);
      // Counted, never "you can't open": whether the caller may was not
      // found out.
      expect(seen.error).toMatchObject({
        publicData: {
          errors: [
            {
              path: "",
              code: "IN_USE",
              message: "Still used on 1 page. Remove it from that page first.",
            },
          ],
        },
      });
      // The naming box's timer is cleared once it answers.
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("removing a type size a Site text row uses", () => {
  const display = {
    name: "font-size.display",
    label: "Display",
    kind: "dimension",
    values: { light: "3rem" },
  };
  const displayLine = {
    name: "line-height.display",
    kind: "number",
    values: { light: "1.05" },
  };

  it("refuses, naming the row, and writes nothing", async () => {
    const { store, write } = storeOf({
      tokens: [display, displayLine],
      siteText: {
        h1: {
          fontSize: { $token: "font-size.display" },
          lineHeight: { $token: "line-height.display" },
        },
      },
    });
    const inUse = vi.fn<VariablesInUseCheck>(async () => undefined);
    expect(
      await refusal(
        removeVariables(
          post({ ids: ["font-size.display", "line-height.display"] }),
          store,
          new Set(),
          checksOf(inUse)
        )
      )
    ).toMatchObject({
      code: "CONFLICT",
      publicMessage: expect.stringContaining(
        "Display is used by Site text: Heading 1."
      ),
    });
    expect(write).not.toHaveBeenCalled();
  });

  it("refuses where the site's code supplies the row using it", async () => {
    const { store, write } = storeOf(
      { tokens: [display, displayLine] },
      undefined,
      { h1: { fontSize: { $token: "font-size.display" } } }
    );
    const inUse = vi.fn<VariablesInUseCheck>(async () => undefined);
    expect(
      await refusal(
        removeVariables(
          post({ ids: ["font-size.display"] }),
          store,
          new Set(),
          checksOf(inUse)
        )
      )
    ).toMatchObject({
      code: "CONFLICT",
      publicMessage: expect.stringContaining(
        "Display is used by Site text: Heading 1."
      ),
    });
    expect(write).not.toHaveBeenCalled();
  });

  it("refuses where a row names it through var() of its custom property", async () => {
    const { store, write } = storeOf({
      tokens: [display, displayLine],
      siteText: { h2: { fontSize: "var(--site-font-size-display)" } },
    });
    const inUse = vi.fn<VariablesInUseCheck>(async () => undefined);
    expect(
      await refusal(
        removeVariables(
          post({ ids: ["font-size.display"] }),
          store,
          new Set(),
          checksOf(inUse)
        )
      )
    ).toMatchObject({
      code: "CONFLICT",
      publicMessage: expect.stringContaining(
        "Display is used by Site text: Heading 2."
      ),
    });
    expect(write).not.toHaveBeenCalled();
  });

  it("removes it once no row uses it", async () => {
    const { store, write } = storeOf({
      tokens: [display, displayLine],
      siteText: { h1: { fontSize: "40px" } },
    });
    await removeVariables(
      post({ ids: ["font-size.display", "line-height.display"] }),
      store,
      new Set(),
      checksOf()
    );
    expect(write).toHaveBeenCalledTimes(1);
  });
});

describe("a variable named through var(), as a shadow names its colour", () => {
  const removable = [{ id: "t-accent", name: "Accent" }];
  const shadow = (property: string) => `0 1px 2px var(${property})`;
  /** A shadow variable whose value names `property`. */
  const lift = (property: string) => ({
    id: "t-lift",
    name: "shadow.lift",
    label: "Lift",
    kind: "shadow" as const,
    values: { light: shadow(property) },
  });
  /** The site's variables: the engine's, with `tokens` and `prefix` over them. */
  const siteWith = (tokens: unknown[], prefix?: string): SiteTokenSet =>
    siteTokensOverCode(undefined, {
      tokens,
      ...(prefix === undefined ? {} : { prefix }),
    });
  /** A stored page whose one box's shadow names `property`. */
  const pageWithShadow = (id: string, property: string) => ({
    id,
    content: {
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "page",
      nodes: [
        {
          id: "n",
          type: "core/box",
          version: 1,
          props: {},
          styles: { base: { base: { boxShadow: shadow(property) } } },
        },
      ],
    },
  });
  const documentsOf = (rows: unknown[]): StoredDocuments => ({
    collections: async () => [
      { slug: "pages", label: "Pages", paths: ["content"] },
    ],
    singles: async () => [],
    rowsAfter: async () => ({ items: rows, hasNext: false }),
    rowsForms: async () => new Map(),
    singleForms: async () => [],
  });

  it("refuses a colour the index records only under its property's key", async () => {
    const { stillUsed, uses } = stillUsedOf([]);
    const usage = usageOf(WHOLE, {
      "var:--site-t-accent": [{ collection: "pages", documents: ["p1"] }],
    }).source;
    expect(
      await refusal(
        refuseVariablesInUse(
          removable,
          [],
          SITE,
          { usage, blocks: NO_BLOCKS, stillUsed },
          id => id
        )
      )
    ).toMatchObject({
      publicData: {
        errors: [
          {
            path: "t-accent",
            code: "IN_USE",
            message: "Accent is used on 1 document.",
          },
        ],
      },
    });
    expect(uses).not.toHaveBeenCalled();
  });

  it("asks under the site's own prefix, and not under another", async () => {
    const usage = usageOf(WHOLE, {
      "var:--brand-t-accent": [{ collection: "pages", documents: ["p1"] }],
    }).source;
    const branded = siteWith([], "--brand-");
    await expect(
      refuseVariablesInUse(
        removable,
        [],
        branded,
        { usage, blocks: NO_BLOCKS, stillUsed: stillUsedOf([]).stillUsed },
        id => id
      )
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    // The control: under the default prefix, that row is no use of Accent.
    await expect(
      refuseVariablesInUse(
        removable,
        [],
        SITE,
        { usage, blocks: NO_BLOCKS, stillUsed: stillUsedOf([]).stillUsed },
        id => id
      )
    ).resolves.toBeUndefined();
  });

  it("refuses a colour only a stored page's shadow names, though the index counts none", async () => {
    const check = variablesInUseCheck({
      usage: usageOf(WHOLE).source,
      blocks: NO_BLOCKS,
      documents: async () =>
        documentsOf([pageWithShadow("p1", "--site-t-accent")]),
      limits: DEFAULT_LIMITS,
      firstReadable: async () => "Home",
      pathOf: id => id,
    });
    expect(await refusal(check(removable, [], SITE))).toMatchObject({
      publicData: {
        errors: [
          {
            code: "IN_USE",
            message: "Still used on Home. Remove it from that page first.",
          },
        ],
      },
    });
    // The control: a colour the shadow does not name.
    await expect(
      check([{ id: "t-other", name: "Other" }], [], SITE)
    ).resolves.toBeUndefined();
  });

  it("refuses a colour a shared style's shadow names", async () => {
    const lifted = {
      id: "c-lifted",
      slug: "lifted",
      label: "Lifted",
      orderIndex: 0,
      styles: { base: { base: { boxShadow: shadow("--site-t-accent") } } },
    };
    expect(
      await refusal(
        refuseVariablesInUse(
          removable,
          [lifted],
          SITE,
          {
            usage: usageOf(WHOLE).source,
            blocks: NO_BLOCKS,
            stillUsed: stillUsedOf([]).stillUsed,
          },
          id => id
        )
      )
    ).toMatchObject({
      publicData: {
        errors: [{ message: "Accent is used by the shared style Lifted." }],
      },
    });
  });

  it("refuses a colour another variable's value names, naming that variable", async () => {
    const { stillUsed, uses } = stillUsedOf([]);
    expect(
      await refusal(
        refuseVariablesInUse(
          removable,
          [],
          siteWith([lift("--site-t-accent")]),
          { usage: usageOf(WHOLE).source, blocks: NO_BLOCKS, stillUsed },
          id => id
        )
      )
    ).toMatchObject({
      code: "VALIDATION_ERROR",
      publicData: {
        errors: [
          {
            path: "t-accent",
            code: "IN_USE",
            message: "Accent is used by the variable Lift.",
          },
        ],
      },
    });
    expect(uses).not.toHaveBeenCalled();
  });

  it("removes a colour with the shadow variable naming it, in one removal", async () => {
    const section = { tokens: [accent, lift("--site-t-accent")] };
    const written: unknown[] = [];
    const store: VariableStore = {
      read: async () => ({
        section,
        classes: [],
        variablesWith: tokens => siteTokensOverCode(undefined, tokens),
        rev: "1",
      }),
      write: async (after, from) => {
        written.push(after);
        return from;
      },
    };
    const check = variablesInUseCheck({
      usage: usageOf(WHOLE).source,
      blocks: NO_BLOCKS,
      documents: async () => documentsOf([]),
      limits: DEFAULT_LIMITS,
      pathOf: id => id,
    });
    // Alone, the colour is refused: the shadow left behind still names it.
    expect(
      await refusal(
        removeVariables(post({ ids: ["t-accent"] }), store, new Set(), {
          inUse: check,
        })
      )
    ).toMatchObject({
      publicData: {
        errors: [{ message: "Accent is used by the variable Lift." }],
      },
    });
    expect(written).toEqual([]);
    const both = await removeVariables(
      post({ ids: ["t-accent", "t-lift"] }),
      store,
      new Set(),
      { inUse: check }
    );
    expect(both.status).toBe(200);
    expect(written).toEqual([{ tokens: [] }]);
  });

  it("counts a document once whether it names a colour by $token, by var(), or both", async () => {
    const { source, batches } = usageOf(WHOLE, {
      "t-accent": [{ collection: "pages", documents: ["p1", "p2"] }],
      "var:--site-t-accent": [
        { collection: "pages", documents: ["p2", "p3"] },
        { collection: "components", documents: ["k1"] },
      ],
    });
    const answer = await readVariableUsage(
      usageRequest("t-accent"),
      holding("read-site_style"),
      source,
      siteStyleOf(async () => []),
      NO_BLOCKS
    );
    expect(answer.variables["t-accent"]).toMatchObject({
      documents: 4,
      byKind: { pages: 3, components: 1, patterns: 0, layouts: 0 },
      complete: true,
    });
    expect(batches).toEqual([["t-accent", "var:--site-t-accent"]]);
  });

  it("names the variables that name a colour through var(), for the usage filter", async () => {
    const { source } = usageOf(WHOLE, {});
    const site = siteWith([accent, lift("--site-t-accent")]);
    const answer = await readVariableUsage(
      usageRequest("t-accent", "t-lift"),
      holding("read-site_style"),
      source,
      async () => ({ classes: [], variables: site }),
      NO_BLOCKS
    );
    expect(answer.variables["t-accent"]?.variables).toEqual(["t-lift"]);
    expect(answer.variables["t-lift"]?.variables).toEqual([]);
  });

  it("names the Site text rows using a colour, by reference or through var()", async () => {
    const { source } = usageOf(WHOLE, {});
    const site: SiteTokenSet = {
      ...siteWith([accent]),
      siteText: {
        link: { color: { $token: "t-accent" } },
        caption: { color: "var(--site-t-accent)" },
      },
    };
    const answer = await readVariableUsage(
      usageRequest("t-accent"),
      holding("read-site_style"),
      source,
      async () => ({ classes: [], variables: site }),
      NO_BLOCKS
    );
    expect(answer.variables["t-accent"]?.siteText).toEqual(["link", "caption"]);
  });
});
