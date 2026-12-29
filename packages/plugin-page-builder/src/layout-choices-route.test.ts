/**
 * The Layout choices read: as the caller, published regions only, the draft
 * facts the picker words, and the published definitions the canvas draws.
 */
import {
  COMPONENT_INSTANCE_TYPE,
  DEFAULT_LIMITS,
} from "@nextlyhq/blocks-engine";
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import {
  starterFingerprint,
  type StarterRecord,
} from "./default-layout/starter-record";
import { DEFAULT_COMPONENT_STORE, type ComponentStore } from "./library-route";

import {
  layoutChoicesRoute,
  parseChoicesQuery,
  readLayoutChoices,
  readPageCollection,
  type LayoutChoicesContext,
  type LayoutChoicesRequest,
  type LayoutChoicesDirectApi,
} from "./layout-choices-route";

/** The booted instance the route reads through, set per case. */
const sdk = vi.hoisted(() => ({ nextly: undefined as unknown }));
vi.mock("@nextlyhq/plugin-sdk", async importActual => ({
  ...(await importActual<typeof import("@nextlyhq/plugin-sdk")>()),
  getCachedNextly: vi.fn(async () => sdk.nextly),
}));

const component = (nodes: unknown[]) => ({
  formatVersion: 1,
  kind: "component",
  nodes,
});

interface Store {
  layouts: Record<string, unknown>[];
  /** Published component rows, by id. */
  components: Record<string, unknown>;
  /** Ids whose by-id draft read surfaces a pending working draft. */
  drafts: string[];
  defaultLayout: string | null;
  /** The collection Layouts are read from. */
  layoutsCollection: string;
  /** The field component documents are stored in, when not `content`. */
  componentField?: string;
  /** Component documents in another language, by language, then by id. */
  localized?: Record<string, Record<string, unknown>>;
  /**
   * Component documents an `afterRead` hook derives from a POPULATED
   * relation, by id: what a read at the renderer's depth returns. A read at
   * depth 0 hands the hook bare ids and gets the stored document instead.
   */
  populated?: Record<string, unknown>;
  /**
   * The ids whose working draft the caller may see, as the service decides
   * per row: a draft is overlaid only for a caller who may update or publish
   * that row.
   * Every id when unstated.
   */
  updatable?: string[];
  /**
   * Layout ids a row rule hides from the caller: a read made as the caller
   * does not return them, a read made as the system does.
   */
  filtered?: string[];
}

/** The row clamp the real query service applies to every list read. */
const MAX_ROWS = 500;

function fake(store: Store) {
  const calls: Record<string, unknown>[] = [];
  const nextly = {
    find: vi.fn(async (args: Record<string, unknown>) => {
      calls.push(args);
      const limit = Math.min(Number(args.limit ?? MAX_ROWS), MAX_ROWS);
      const asked = (args.where as { id?: { in?: string[] } } | undefined)?.id
        ?.in;
      if (args.collection === store.layoutsCollection) {
        const search = (
          args.where as { title?: { contains?: string } } | undefined
        )?.title?.contains;
        // Core's workflow filter, as the batched draft read asks it: the
        // rows with a working draft the caller may see.
        const pendingOnly =
          (args.where as { _pendingChange?: unknown } | undefined)
            ?._pendingChange === true;
        const rows = store.layouts
          .filter(
            row =>
              args.overrideAccess === true ||
              !(store.filtered ?? []).includes(String(row.id))
          )
          // As core's filter answers: it keeps a row with a working draft
          // whatever the caller may do to it.
          .filter(row => !pendingOnly || store.drafts.includes(String(row.id)))
          .filter(row => asked === undefined || asked.includes(String(row.id)))
          .filter(
            row =>
              search === undefined ||
              String(row.title).toLowerCase().includes(search.toLowerCase())
          );
        return {
          items: rows.slice(0, limit),
          meta: { hasNext: rows.length > limit },
        };
      }
      const field = store.componentField ?? "content";
      const inLanguage =
        typeof args.locale === "string"
          ? store.localized?.[args.locale]
          : undefined;
      const documentOf = (id: string): unknown =>
        inLanguage?.[id] ??
        (!("depth" in args) ? store.populated?.[id] : undefined) ??
        store.components[id];
      return {
        items: (asked ?? [])
          .filter(id => documentOf(id) !== undefined)
          .map(id => ({ id, [field]: documentOf(id) }))
          .slice(0, limit),
        meta: { hasNext: false },
      };
    }),
    findByID: vi.fn(async (args: Record<string, unknown>) => {
      calls.push(args);
      const id = String(args.id);
      const mayUpdate = store.updatable?.includes(id) ?? true;
      return store.drafts.includes(id) && mayUpdate
        ? { id: args.id, _isWorkingDraft: true }
        : { id: args.id };
    }),
    findSingle: vi.fn(async () => ({ defaultLayout: store.defaultLayout })),
  } as unknown as LayoutChoicesDirectApi;
  return { nextly, calls };
}

function context(canUpdate = true): LayoutChoicesContext {
  const user = { id: "author" };
  return {
    self: { collections: {}, singles: {} },
    caller: {
      identity: async () => ({ user }),
      can: async (action: string) => action !== "update" || canUpdate,
    },
  } as unknown as LayoutChoicesContext;
}

/** The request the editor makes, with the plugin's own component store. */
const asked = (
  selected: string | null = null,
  store: ComponentStore = DEFAULT_COMPONENT_STORE,
  extra: Partial<LayoutChoicesRequest> = {}
): LayoutChoicesRequest => ({
  selected,
  store,
  limits: DEFAULT_LIMITS,
  ...extra,
});

/** A published Layout with a header drawn from `component`. */
const layoutRow = (id: string, title: string, component = "header") => ({
  id,
  title,
  status: "published",
  areas: [{ area: "header", component }],
});

const store: Store = {
  layouts: [
    {
      id: "main",
      title: "Main",
      status: "published",
      areas: [{ area: "header", component: "header" }],
    },
    {
      id: "draft",
      title: "Draft",
      status: "draft",
      areas: [{ area: "header", component: "other" }],
    },
  ],
  components: {
    header: component([
      {
        id: "i",
        type: COMPONENT_INSTANCE_TYPE,
        version: 1,
        props: { componentId: "logo" },
      },
    ]),
    logo: component([]),
  },
  drafts: ["main", "header"],
  defaultLayout: "main",
  layoutsCollection: "layouts",
};

describe("readLayoutChoices", () => {
  it("answers no header & footer set and no default set, reading none", async () => {
    const { nextly, calls } = fake(store);
    const answer = await readLayoutChoices(context(), nextly, asked("main"));
    expect(answer.items).toEqual([]);
    expect(answer.meta).toMatchObject({
      defaultLayout: null,
      defaultUnreadable: false,
      canUpdateLayouts: false,
      more: false,
      matched: [],
    });
    // The sets were dropped: nothing reads their collection.
    expect(calls.filter(call => call.collection === "layouts")).toEqual([]);
  });

  it("tells a part's region it shows the site's starter while its published content is as seeded", async () => {
    const seeded = component([]);
    const { nextly } = fake({ ...store, components: { starter: seeded } });
    (nextly as unknown as Record<string, unknown>).findSingle = vi.fn(
      async () => ({ defaultHeader: "starter" })
    );
    // Its rows say they are published, as a read of every state answers.
    const plain = (
      nextly.find as unknown as (
        args: Record<string, unknown>
      ) => Promise<{ items: Record<string, unknown>[] }>
    ).bind(nextly);
    (nextly as unknown as Record<string, unknown>).find = vi.fn(
      async (args: Record<string, unknown>) => {
        const found = await plain(args);
        return {
          ...found,
          items: found.items.map(row => ({ ...row, status: "published" })),
        };
      }
    );
    const record: StarterRecord = {
      header: { id: "starter", fingerprint: starterFingerprint(seeded) },
      footer: { id: "starter-f", fingerprint: "x" },
    };
    const { meta } = await readLayoutChoices(
      context(),
      nextly,
      asked(null, DEFAULT_COMPONENT_STORE, { starter: async () => record })
    );
    expect(meta.regionComponents.starter).toMatchObject({
      untouchedStarter: "header",
    });
  });
});

describe("who the choices answer, now the sets' permission is gone", () => {
  // Admission reads the components the parts name: a header or a footer is
  // a component. Someone without it is drawn the published page alone, as
  // before for someone who could not read the sets.

  /** The route answering a caller holding `held`, with the reads it made. */
  async function answerFor(held: readonly string[]) {
    const { nextly, calls } = fake(store);
    (nextly as unknown as Record<string, unknown>).findSingle = vi.fn(
      async () => ({ defaultHeader: "header" })
    );
    sdk.nextly = nextly;
    const user = { id: "author" };
    const route = layoutChoicesRoute();
    const response = await route
      .handler(new Request("http://localhost/layouts/choices"), {
        self: { collections: {}, singles: {} },
        caller: {
          identity: async () => ({ user }),
          can: async (action: string, resource: string) =>
            held.includes(`${action}-${resource}`),
        },
        services: {
          collections: {
            listCollections: async () => ({ data: [], pagination: {} }),
          },
          singles: { list: async () => ({ data: [], total: 0 }) },
        },
        config: {},
        db: {},
        dialect: "sqlite",
      } as never)
      .then(
        res => ({ status: res.status }),
        (error: unknown) => ({ error })
      );
    return { response, calls };
  }

  /** Whether the component reads were made as the caller, not past them. */
  const asCaller = (calls: Record<string, unknown>[]) =>
    calls
      .filter(call => call.collection === "components")
      .every(call => call.overrideAccess !== true);

  it("answers a reader of components as themselves", async () => {
    const { response, calls } = await answerFor(["read-components"]);
    expect(response).toEqual({ status: 200 });
    expect(calls.some(call => call.collection === "components")).toBe(true);
    expect(asCaller(calls)).toBe(true);
  });

  it("draws the published page, past their access, for someone who may only read pages", async () => {
    const { response, calls } = await answerFor(["read-pages"]);
    expect(response).toEqual({ status: 200 });
    expect(asCaller(calls)).toBe(false);
  });

  it("admits nobody by the dropped sets' permission alone", async () => {
    const { response } = await answerFor(["read-layouts"]);
    expect("error" in response).toBe(true);
  });
});

describe("the parts a page and the site choose on their own", () => {
  /**
   * The store above, with a site that chooses its footer and components
   * whose rows carry a title and a status, as a read of every state returns.
   */
  function withParts(rows: Record<string, { title: string; status: string }>) {
    const { nextly, calls } = fake({
      ...store,
      components: {
        ...store.components,
        promo: component([]),
        foot: component([]),
      },
    });
    const find = nextly.find as unknown as (
      args: Record<string, unknown>
    ) => Promise<{ items: Record<string, unknown>[] }>;
    const plain = find.bind(nextly);
    (nextly as unknown as Record<string, unknown>).find = vi.fn(
      async (args: Record<string, unknown>) => {
        if (args.collection !== "components" || args.status !== "all") {
          return plain(args);
        }
        calls.push(args);
        const ids =
          (args.where as { id?: { in?: string[] } } | undefined)?.id?.in ?? [];
        return {
          items: ids.flatMap(id =>
            rows[id] === undefined ? [] : [{ id, ...rows[id] }]
          ),
        };
      }
    );
    (nextly as unknown as Record<string, unknown>).findSingle = vi.fn(
      async () => ({ defaultLayout: "main", defaultFooter: "foot" })
    );
    return { nextly, calls };
  }

  it("answers each part's component: its title, whether it is published, and its published definition", async () => {
    const { nextly } = withParts({
      promo: { title: "Promo", status: "published" },
      foot: { title: "Site footer", status: "published" },
    });
    const { meta } = await readLayoutChoices(
      context(),
      nextly,
      asked(null, DEFAULT_COMPONENT_STORE, { parts: { header: "promo" } })
    );
    expect(meta.partComponents).toEqual({
      promo: { title: "Promo", published: true },
      foot: { title: "Site footer", published: true },
    });
    expect(meta.siteParts).toEqual({
      defaultHeader: null,
      noDefaultHeader: false,
      defaultFooter: "foot",
      noDefaultFooter: false,
    });
    expect(Object.keys(meta.regionDefinitions).sort()).toEqual([
      "foot",
      "promo",
    ]);
  });

  it("draws no definition for a chosen part that isn't published, and hides a site default the author can't read", async () => {
    const { nextly } = withParts({
      promo: { title: "Promo", status: "draft" },
    });
    const { meta } = await readLayoutChoices(
      context(),
      nextly,
      asked(null, DEFAULT_COMPONENT_STORE, { parts: { header: "promo" } })
    );
    expect(meta.partComponents).toEqual({
      promo: { title: "Promo", published: false },
    });
    expect(meta.regionDefinitions.promo).toBeUndefined();
    expect(meta.siteParts?.defaultFooter).toBeNull();
    expect(meta.sitePartsUnreadable).toEqual({ footer: true });
  });

  it("reads nothing more for a page and a site that choose no part on their own", async () => {
    const { nextly, calls } = fake(store);
    await readLayoutChoices(context(), nextly, asked());
    expect(
      calls.filter(
        call =>
          call.collection === "components" &&
          call.status === "all" &&
          "where" in call
      )
    ).toEqual([]);
  });
});

describe("parseChoicesQuery", () => {
  it("reads the selected Layout, the language and the search, or none", () => {
    expect(
      parseChoicesQuery(
        "http://x/layouts/choices?selected=abc&locale=de&q=Land&header=promo"
      )
    ).toEqual({
      selected: "abc",
      locale: "de",
      search: "Land",
      pictures: false,
      drafts: false,
      parts: { header: "promo" },
    });
    expect(parseChoicesQuery("http://x/layouts/choices")).toEqual({
      selected: null,
      locale: undefined,
      search: undefined,
      pictures: false,
      drafts: false,
      parts: {},
    });
    expect(
      parseChoicesQuery("http://x/layouts/choices?pictures=1").pictures
    ).toBe(true);
    expect(parseChoicesQuery("http://x/layouts/choices?drafts=1").drafts).toBe(
      true
    );
  });

  it("refuses a value it cannot take", () => {
    expect(() =>
      parseChoicesQuery(`http://x/layouts/choices?selected=${"x".repeat(201)}`)
    ).toThrow();
    expect(() =>
      parseChoicesQuery("http://x/layouts/choices?selected=")
    ).toThrow();
    expect(() =>
      parseChoicesQuery(`http://x/layouts/choices?q=${"x".repeat(201)}`)
    ).toThrow();
    expect(() =>
      parseChoicesQuery("http://x/layouts/choices?pictures=yes")
    ).toThrow();
  });
});

describe("readPageCollection", () => {
  it("answers the pages and templates collections' resolved slugs, renamed or not, and the name the sets were kept under", () => {
    expect(
      readPageCollection({
        self: {
          collections: {
            pages: "site-pages",
            layouts: "site-layouts",
            templates: "site-templates",
          },
          singles: {},
        },
      } as unknown as Parameters<typeof readPageCollection>[0])
    ).toEqual({
      pagesCollection: "site-pages",
      layoutsCollection: "layouts",
      templatesCollection: "site-templates",
    });
    expect(
      readPageCollection({
        self: { collections: {}, singles: {} },
      } as unknown as Parameters<typeof readPageCollection>[0])
    ).toEqual({
      pagesCollection: "pages",
      layoutsCollection: "layouts",
      templatesCollection: "templates",
    });
  });
});
