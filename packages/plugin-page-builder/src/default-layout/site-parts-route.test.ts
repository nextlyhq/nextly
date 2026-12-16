/**
 * The site's default header and footer, as Settings' General tab reads and
 * saves them: each part's choice and its options, and a save that accepts
 * only a published component or None, writes both parts in one marked write
 * from the read it checked, and puts the parts back when the component it
 * named stops being published while it saves.
 *
 * Against a small in-memory Direct API that keeps the settings Single and the
 * components, so what is asserted is what is stored, not the calls made.
 */
import { describe, expect, it } from "vitest";

import { DEFAULT_LAYOUT_WRITE_CONTEXT } from "./settings-single";
import {
  readSiteParts,
  saveSiteParts,
  type SitePartsDirectApi,
  type SitePartsRouteContext,
} from "./site-parts-route";

interface Component {
  id: string;
  title: string;
  area: "header" | "footer" | null;
  published: boolean;
}

/** A caller who may update and publish components, as a save needs. */
const CTX: SitePartsRouteContext = {
  self: { collections: {}, singles: {} },
  caller: { can: async () => true },
  logger: { warn: () => {} },
};

/** A Direct API over `components` and one settings document. */
function site(
  components: Component[],
  settings: Record<string, unknown> = {},
  hooks: { afterWrite?: () => void } = {}
) {
  let stored: Record<string, unknown> = { ...settings, _rev: "1" };
  const writes: { data: Record<string, unknown>; context: unknown }[] = [];
  const matches = (row: Component, where: Record<string, unknown>) => {
    const id = where.id as { in?: string[] } | undefined;
    const area = where.area as { equals?: string } | undefined;
    if (id?.in !== undefined && !id.in.includes(row.id)) return false;
    if (area?.equals !== undefined && row.area !== area.equals) return false;
    return true;
  };
  const nextly = {
    find: async (args: { where: Record<string, unknown>; status: string }) => ({
      items: components
        .filter(row => matches(row, args.where))
        .filter(row => args.status !== "published" || row.published)
        .map(row => ({ id: row.id, title: row.title })),
      meta: { hasNext: false },
    }),
    findSingle: async () => stored,
    updateSingle: async (args: {
      data: Record<string, unknown>;
      context: unknown;
    }) => {
      const { _rev, _overwrite, ...data } = args.data;
      if (_overwrite !== true && _rev !== stored._rev) {
        throw new Error("stale");
      }
      writes.push({ data, context: args.context });
      stored = {
        ...stored,
        ...data,
        _rev: String(Number(stored._rev) + 1),
      };
      hooks.afterWrite?.();
      return { item: stored };
    },
  } as unknown as SitePartsDirectApi;
  return { nextly, writes, stored: () => stored };
}

const put = (body: unknown) =>
  new Request("http://site/api/plugins/page-builder/site/parts", {
    method: "PUT",
    body: JSON.stringify(body),
  });

const HEADERS: Component[] = [
  { id: "h1", title: "Main header", area: "header", published: true },
  { id: "h2", title: "Promo header", area: "header", published: true },
  { id: "h3", title: "Draft header", area: "header", published: false },
  { id: "f1", title: "Main footer", area: "footer", published: true },
  { id: "x", title: "Card", area: null, published: true },
];

describe("reading the site's header and footer", () => {
  it("answers each part's choice and the published components marked for it", async () => {
    const { nextly } = site(HEADERS, {
      defaultHeader: "h1",
      noDefaultFooter: true,
    });
    const read = await readSiteParts(CTX, nextly);
    expect(read.header).toEqual({ kind: "component", id: "h1" });
    expect(read.footer).toEqual({ kind: "none" });
    expect(read.options.header.map(option => option.title)).toEqual([
      "Main header",
      "Promo header",
    ]);
    expect(read.options.footer.map(option => option.title)).toEqual([
      "Main footer",
    ]);
  });

  it("reads a part as the live site does: None over a component, a blank id as never chosen", async () => {
    const { nextly } = site(HEADERS, {
      defaultHeader: "h1",
      noDefaultHeader: true,
      defaultFooter: "  ",
    });
    const read = await readSiteParts(CTX, nextly);
    expect(read.header).toEqual({ kind: "none" });
    expect(read.footer).toBeNull();
  });

  it("answers null for a part never chosen, and lists the chosen one even when it is marked for another use", async () => {
    const { nextly } = site(HEADERS, { defaultFooter: "x" });
    const read = await readSiteParts(CTX, nextly);
    expect(read.header).toBeNull();
    expect(read.options.footer[0]).toEqual({ id: "x", title: "Card" });
  });
});

describe("a store named as the plugin's own Components", () => {
  it("still offers only the components marked for each part", async () => {
    const { nextly } = site(HEADERS);
    const read = await readSiteParts(CTX, nextly, {
      collection: "components",
      field: "content",
    });
    expect(read.options.header.map(option => option.id)).toEqual(["h1", "h2"]);
    expect(read.options.footer.map(option => option.id)).toEqual(["f1"]);
  });
});

describe("a host that keeps its components in a store of its own", () => {
  /** A Direct API over two collections, recording which each read asks. */
  function twoStores() {
    const asked: string[] = [];
    const rows: Record<string, { id: string; title: string }[]> = {
      components: [{ id: "own", title: "Plugin header" }],
      "site-blocks": [
        { id: "b1", title: "Brand header" },
        { id: "b2", title: "Brand footer" },
      ],
    };
    let stored: Record<string, unknown> = { _rev: "1" };
    const nextly = {
      find: async (args: {
        collection: string;
        where: Record<string, { in?: string[] } | undefined>;
      }) => {
        asked.push(args.collection);
        const ids = args.where.id?.in;
        return {
          items: (rows[args.collection] ?? []).filter(
            row => ids === undefined || ids.includes(row.id)
          ),
          meta: { hasNext: false },
        };
      },
      findSingle: async () => stored,
      updateSingle: async (args: { data: Record<string, unknown> }) => {
        const { _rev, _overwrite, ...data } = args.data;
        void _rev;
        void _overwrite;
        stored = { ...stored, ...data, _rev: "2" };
        return { item: stored };
      },
    } as unknown as SitePartsDirectApi;
    return { nextly, asked, stored: () => stored };
  }

  it("offers and saves the host's components, not the plugin's own", async () => {
    const { nextly, asked, stored } = twoStores();
    const store = { collection: "site-blocks", field: "content" };
    const read = await readSiteParts(CTX, nextly, store);
    expect(read.options.header.map(option => option.id)).toEqual(["b1", "b2"]);
    await saveSiteParts(
      put({ header: { kind: "component", id: "b1" } }),
      CTX,
      nextly,
      store
    );
    expect(stored()).toMatchObject({ defaultHeader: "b1" });
    expect(asked.every(collection => collection === "site-blocks")).toBe(true);
    // The plugin's own component is not the host's, so it is refused.
    await expect(
      saveSiteParts(
        put({ header: { kind: "component", id: "own" } }),
        CTX,
        nextly,
        store
      )
    ).rejects.toThrow(/published/);
  });
});

describe("saving the site's header and footer", () => {
  it("writes both parts in one marked write, from the version it read", async () => {
    const { nextly, writes, stored } = site(HEADERS, { defaultHeader: "h1" });
    const answer = await saveSiteParts(
      put({
        header: { kind: "component", id: "h2" },
        footer: { kind: "none" },
      }),
      CTX,
      nextly
    );
    expect(answer.status).toBe(200);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.context).toEqual(DEFAULT_LAYOUT_WRITE_CONTEXT);
    expect(stored()).toMatchObject({
      defaultHeader: "h2",
      noDefaultHeader: false,
      defaultFooter: null,
      noDefaultFooter: true,
    });
    const body = (await answer.json()) as {
      item: { header: unknown; footer: unknown };
    };
    expect(body.item.header).toEqual({ kind: "component", id: "h2" });
    expect(body.item.footer).toEqual({ kind: "none" });
  });

  it("leaves a part the save does not name as it was", async () => {
    const { nextly, stored } = site(HEADERS, {
      defaultHeader: "h1",
      defaultFooter: "f1",
    });
    await saveSiteParts(put({ header: { kind: "none" } }), CTX, nextly);
    expect(stored()).toMatchObject({
      noDefaultHeader: true,
      defaultHeader: null,
      defaultFooter: "f1",
    });
  });

  it("refuses a component that is not published, and writes nothing", async () => {
    const { nextly, writes } = site(HEADERS);
    await expect(
      saveSiteParts(
        put({ header: { kind: "component", id: "h3" } }),
        CTX,
        nextly
      )
    ).rejects.toThrow(/published/);
    expect(writes).toHaveLength(0);
  });

  it("refuses a caller who may not publish components, before it reads or writes anything", async () => {
    const { nextly, writes } = site(HEADERS);
    const asked: string[] = [];
    const editor: SitePartsRouteContext = {
      ...CTX,
      caller: {
        can: async (action, resource) => {
          asked.push(`${action}-${resource}`);
          return action !== "publish";
        },
      },
    };
    await expect(
      saveSiteParts(put({ header: { kind: "none" } }), editor, nextly)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(asked).toEqual(["update-components", "publish-components"]);
    expect(writes).toHaveLength(0);
  });

  it("refuses a save made from an older read, keeping the newer change", async () => {
    const { nextly, writes, stored } = site(HEADERS, { defaultHeader: "h1" });
    const read = await readSiteParts(CTX, nextly);
    expect(read.version).toBe("1");
    // Someone else saves the header first.
    await saveSiteParts(
      put({ header: { kind: "component", id: "h2" }, version: read.version }),
      CTX,
      nextly
    );
    await expect(
      saveSiteParts(
        put({ header: { kind: "none" }, version: read.version }),
        CTX,
        nextly
      )
    ).rejects.toThrow("stale");
    expect(writes).toHaveLength(1);
    expect(stored()).toMatchObject({ defaultHeader: "h2" });
  });

  it("refuses a body that names neither part, or anything else", async () => {
    const { nextly, writes } = site(HEADERS);
    await expect(saveSiteParts(put({}), CTX, nextly)).rejects.toThrow();
    await expect(
      saveSiteParts(put({ header: { kind: "none" }, extra: 1 }), CTX, nextly)
    ).rejects.toThrow();
    expect(writes).toHaveLength(0);
  });

  it("puts back the part it still holds when another save changed the other one meanwhile", async () => {
    const components = HEADERS.map(row => ({ ...row }));
    let raced = false;
    const state = site(
      components,
      { defaultHeader: "h1", defaultFooter: "f1" },
      {
        afterWrite: () => {
          if (raced) return;
          raced = true;
          // The header is unpublished, and someone else sets the footer.
          const promo = components.find(row => row.id === "h2");
          if (promo !== undefined) promo.published = false;
          void state.nextly.updateSingle({
            slug: "page-builder-settings",
            data: {
              noDefaultFooter: true,
              defaultFooter: null,
              _overwrite: true,
            },
            context: {},
          } as never);
        },
      }
    );
    await expect(
      saveSiteParts(
        put({
          header: { kind: "component", id: "h2" },
          footer: { kind: "component", id: "f1" },
        }),
        CTX,
        state.nextly
      )
    ).rejects.toThrow(/stopped being published/);
    // The header goes back; the other save's footer stays.
    expect(state.stored()).toMatchObject({
      defaultHeader: "h1",
      noDefaultHeader: false,
      noDefaultFooter: true,
    });
  });

  it("says the parts may have changed when it could not put them back", async () => {
    const components = HEADERS.map(row => ({ ...row }));
    let writes = 0;
    const state = site(
      components,
      { defaultHeader: "h1" },
      {
        afterWrite: () => {
          writes += 1;
          const promo = components.find(row => row.id === "h2");
          if (promo !== undefined) promo.published = false;
        },
      }
    );
    const failing = {
      ...state.nextly,
      updateSingle: async (args: unknown) => {
        // The put-back meets a newer save and is refused.
        if (writes > 0) throw new Error("stale");
        return (state.nextly.updateSingle as (a: unknown) => unknown)(args);
      },
    } as SitePartsDirectApi;
    await expect(
      saveSiteParts(
        put({ header: { kind: "component", id: "h2" } }),
        CTX,
        failing
      )
    ).rejects.toThrow(/may have changed/);
  });

  it("puts the parts back when the component is unpublished while it saves", async () => {
    const components = HEADERS.map(row => ({ ...row }));
    const { nextly, stored } = site(
      components,
      { defaultHeader: "h1" },
      {
        afterWrite: () => {
          const promo = components.find(row => row.id === "h2");
          if (promo !== undefined) promo.published = false;
        },
      }
    );
    await expect(
      saveSiteParts(
        put({ header: { kind: "component", id: "h2" } }),
        CTX,
        nextly
      )
    ).rejects.toThrow(/stopped being published/);
    expect(stored()).toMatchObject({
      defaultHeader: "h1",
      noDefaultHeader: false,
    });
  });
});
