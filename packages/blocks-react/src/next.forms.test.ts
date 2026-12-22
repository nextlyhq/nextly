/**
 * A routed page's forms: the route fills `ctx.forms` from the page builder's
 * `site-forms` service on each render, naming the stored document the page
 * draws and the path a visitor comes back to, and leaves it out where the
 * instance offers no such service.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { throughBoundary } from "./__tests__/through-boundary";
import { coreBlocks } from "./blocks";
import type { PageForms } from "./context";
import { createBlocksPage } from "./next";
import type { PageRendererProps } from "./page-renderer";
import { createBlockResolver, SITE_FORMS_SERVICE } from "./resolver";

let offered: Record<string, Record<string, unknown>> = {};
/** The options each cached read was kept under. */
const cachedUnder = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock("nextly/runtime", async importOriginal => ({
  ...(await importOriginal<typeof import("nextly/runtime")>()),
  requireNextly: () => ({ plugins: offered }),
  cachedFind: async (read: () => Promise<unknown>, options: object) => {
    cachedUnder.push(options as Record<string, unknown>);
    return await read();
  },
}));

afterEach(() => {
  offered = {};
});

const document: BlockDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [{ id: "f", type: "core/form", version: 2, props: {} }],
};

const reader = {
  find: vi.fn(async () => ({
    items: [{ id: "p1", slug: "contact", content: document }],
    meta: {},
  })),
  findByID: vi.fn(async () => null),
  media: { findByID: vi.fn(async () => null) },
};

/** The forms the route handed the page it drew. */
async function formsOfPage(
  config: { cacheScope?: string; nextly?: object } = {}
): Promise<PageForms | undefined> {
  const { nextly = reader, ...rest } = config;
  const route = createBlocksPage({
    collections: ["pages"],
    field: "content",
    nextly: nextly as never,
    blocks: createBlockResolver(coreBlocks as never),
    ...rest,
  });
  const element = (await throughBoundary(
    route.ContentPage({ params: { slug: ["contact"] } })
  )) as ReactElement<PageRendererProps>;
  return element.props.context?.forms;
}

/**
 * The page builder's service, recording what it was asked; with `cacheTags`,
 * naming the tags a write to a picked form expires.
 */
function offerForms(extra: Record<string, unknown> = {}) {
  const rows: unknown[] = [];
  offered = {
    [SITE_FORMS_SERVICE.plugin]: {
      [SITE_FORMS_SERVICE.service]: {
        action: "/admin/api/plugins/@nextlyhq/plugin-page-builder/forms/send",
        documentOf: (row: unknown) => {
          rows.push(row);
          return "page:p1";
        },
        componentDocument: (id: string) => `component:${id}`,
        describe: async () => ({ unavailable: "missing" }),
        ...extra,
      },
    },
  };
  return { rows };
}

describe("a routed page's forms", () => {
  it("post to the page builder's receiver, naming the page and its path", async () => {
    const { rows } = offerForms();
    const forms = await formsOfPage();
    expect(forms?.action).toBe(
      "/admin/api/plugins/@nextlyhq/plugin-page-builder/forms/send"
    );
    expect(forms?.document).toBe("page:p1");
    expect(forms?.returnTo).toBe("/contact");
    // Asked about the row the page was read from and the field it draws.
    expect(rows).toEqual([{ collection: "pages", id: "p1", field: "content" }]);
  });

  it("keep a picked form's description no longer than a short while, under the route's own scope", async () => {
    offerForms();
    const forms = await formsOfPage({ cacheScope: "site-b" });
    cachedUnder.length = 0;
    await forms?.describe({ provider: "acme", ref: "contact" });
    // A form can change by the clock alone (its closing time, its response
    // limit), which no write tells the page, so a kept description still
    // expires on its own, whatever the route's window is.
    const revalidate = cachedUnder[0]?.revalidate;
    expect(typeof revalidate).toBe("number");
    expect(revalidate as number).toBeGreaterThan(0);
    expect(revalidate as number).toBeLessThanOrEqual(60);
    // Under the route's cache scope, so two sites sharing a cache never
    // draw each other's forms.
    expect(cachedUnder[0]?.keyParts).toEqual([
      "nextly-form-description",
      "site-b",
      "acme",
      "contact",
      "",
    ]);
  });

  it("keep a picked form's description under the tags its provider names, so a write to the form expires it", async () => {
    const asked: unknown[] = [];
    offerForms({
      cacheTags: (form: unknown) => {
        asked.push(form);
        return ["nextly:acme-forms:id:contact"];
      },
    });
    const forms = await formsOfPage();
    cachedUnder.length = 0;
    await forms?.describe({ provider: "acme", ref: "contact" });
    expect(asked).toEqual([{ provider: "acme", ref: "contact" }]);
    expect(cachedUnder[0]?.tags).toEqual(["nextly:acme-forms:id:contact"]);
  });

  it("keep a description under no tags where its provider names none it can use, and still draw it", async () => {
    const TAG = "nextly:acme-forms:id:contact";
    const cases: [unknown, string[]][] = [
      [
        () => {
          throw new Error("no tags here");
        },
        [],
      ],
      [() => TAG, []],
      [() => [" ", 7, TAG], [TAG]],
      ["not a function", []],
    ];
    for (const [cacheTags, kept] of cases) {
      offerForms({ cacheTags });
      const forms = await formsOfPage();
      cachedUnder.length = 0;
      await expect(
        forms?.describe({ provider: "acme", ref: "contact" })
      ).resolves.toEqual({ unavailable: "missing" });
      // Only the usable tags are kept: a provider that throws or answers
      // with something other than a list of names costs its pages their
      // refresh on a write, never the page itself.
      expect(cachedUnder[0]?.tags).toEqual(kept);
    }
  });

  it("come from the route's own instance where it is given one, never the process's", async () => {
    // The process's instance offers forms; the route's own offers others.
    offerForms();
    const own = {
      ...reader,
      plugins: {
        [SITE_FORMS_SERVICE.plugin]: {
          [SITE_FORMS_SERVICE.service]: {
            ...(offered[SITE_FORMS_SERVICE.plugin]?.[
              SITE_FORMS_SERVICE.service
            ] as object),
            action: "/site-b/send",
          },
        },
      },
    };
    const forms = await formsOfPage({ nextly: own });
    expect(forms?.action).toBe("/site-b/send");
  });

  it("are left out where the instance has no page builder to post to", async () => {
    expect(await formsOfPage()).toBeUndefined();
  });

  it("are left out where what is offered is not the service", async () => {
    offered = {
      [SITE_FORMS_SERVICE.plugin]: {
        [SITE_FORMS_SERVICE.service]: { action: 42 },
      },
    };
    expect(await formsOfPage()).toBeUndefined();
  });
});

describe("a form in a header or footer", () => {
  it("posts naming the region's component, not the page around it", async () => {
    const { drawWithRegions } = await import("./page-read-stages");
    const pageForms: PageForms = {
      action: "/send",
      document: "page:p1",
      returnTo: "/contact",
      describe: async () => ({ unavailable: "missing" }),
    };
    const drawn = drawWithRegions({
      regions: [
        {
          region: { area: "footer", componentId: "c9" },
          document,
          prepared: null,
        },
      ],
      content: { page: { document, context: { forms: pageForms } } as never },
      shared: { context: { forms: pageForms } } as never,
      siteStyles: undefined,
      definitions: new Map(),
      formsFor: id => ({ ...pageForms, document: `component:${id}` }),
    }) as ReactElement<{ children?: ReactElement<PageRendererProps> }>[];
    const footer = drawn.find(element => element.type === "footer");
    expect(footer?.props.children?.props.context?.forms?.document).toBe(
      "component:c9"
    );
    // The page itself keeps its own.
    const page = drawn.find(element => element.key === "page") as
      | ReactElement<PageRendererProps>
      | undefined;
    expect(page?.props.context?.forms?.document).toBe("page:p1");
  });
});

describe("an entry's page under a route mounted below the root", () => {
  it("comes back to the entry's own address, its mount included", async () => {
    offerForms();
    const { routedFormsFor, FORM_DOCUMENT_KEY } = await import("./next-forms");
    const forms = await routedFormsFor({
      entry: {
        id: "e1",
        [FORM_DOCUMENT_KEY]: {
          collection: "posts",
          id: "e1",
          field: "",
          design: true,
          returnTo: "/news/story",
        },
      },
      field: "__nextlyTemplateDocument",
      route: { collection: "posts", slug: "story" },
      cacheScope: undefined,
      language: { fromSegment: false },
      revalidate: undefined,
    });
    expect(forms?.page.returnTo).toBe("/news/story");
  });
});

describe("an entry's page drawn by its design", () => {
  it("names the entry, so the receiver draws it as its page does", async () => {
    const { rows } = offerForms();
    const { routedFormsFor, FORM_DOCUMENT_KEY } = await import("./next-forms");
    await routedFormsFor({
      entry: {
        id: "e1",
        [FORM_DOCUMENT_KEY]: {
          collection: "posts",
          id: "e1",
          field: "",
          design: true,
        },
      },
      field: "__nextlyTemplateDocument",
      route: { collection: "posts", slug: "blog/hello" },
      cacheScope: undefined,
      language: { fromSegment: false },
      revalidate: undefined,
    });
    expect(rows).toEqual([
      { collection: "posts", id: "e1", field: "", design: true },
    ]);
  });
});

describe("a region drawn with no shared context", () => {
  it("still gets its forms", async () => {
    const { drawWithRegions } = await import("./page-read-stages");
    const drawn = drawWithRegions({
      regions: [
        {
          region: { area: "header", componentId: "c2" },
          document,
          prepared: null,
        },
      ],
      content: { page: { document } as never },
      shared: {} as never,
      siteStyles: undefined,
      definitions: new Map(),
      formsFor: id => ({
        action: "/send",
        returnTo: "/",
        document: `component:${id}`,
        describe: async () => ({ unavailable: "missing" }),
      }),
    }) as ReactElement<{ children?: ReactElement<PageRendererProps> }>[];
    const header = drawn.find(element => element.type === "header");
    expect(header?.props.children?.props.context?.forms?.document).toBe(
      "component:c2"
    );
  });
});

describe("a page that takes its own forms' posts", () => {
  it("is offered where the page builder takes posts on the page", async () => {
    offerForms({ take: async () => ({ kind: "go", location: "/" }) });
    const forms = await formsOfPage();
    expect(forms?.send?.page).toBe("/contact");
    expect(typeof forms?.send?.action).toBe("function");
  });

  it("is not offered by a page builder that takes none, whose forms post to its receiver", async () => {
    offerForms();
    const forms = await formsOfPage();
    expect(forms?.action).toBeDefined();
    expect(forms?.send).toBeUndefined();
  });

  it("is not offered to a route given its own instance, whose receiver its forms post to", async () => {
    offerForms({ take: async () => ({ kind: "go", location: "/" }) });
    const own = { ...reader, plugins: offered };
    const forms = await formsOfPage({ nextly: own });
    expect(forms?.action).toBeDefined();
    expect(forms?.send).toBeUndefined();
  });
});
