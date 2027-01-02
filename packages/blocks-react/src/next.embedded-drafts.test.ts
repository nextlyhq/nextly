/**
 * The drafts of what a page EMBEDS (its header and footer, and the components
 * it places), drawn in a preview whose link was minted to show them, and only
 * there.
 *
 * The property under test is confinement. A route that drew every embedded
 * draft whenever a preview was open would pass a happy-path assertion and is
 * the defect: a per-entry draft gate answers for one entry, not for what it
 * embeds. So each case below names a request that must read published, beside
 * the one positive control that proves a granted draft is drawn at all.
 *
 * In its own file because it replaces `cachedFind` and the draft-mode read,
 * and those substitutions are hoisted over the whole module.
 */
import {
  COMPONENT_INSTANCE_TYPE,
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { container } from "nextly";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { afterOverrunLines } from "./__tests__/overrun-quiet";
import { onSiteWith, SAME_LANGUAGE } from "./__tests__/site-languages";
import { throughBoundary } from "./__tests__/through-boundary";
import { coreBlocks } from "./blocks";
import { createBlockResolver } from "./resolver";

/** Whether the request in hand is in Next's draft mode. */
const request = vi.hoisted(() => ({ draftMode: true }));

vi.mock("nextly/runtime", async importActual => {
  const actual = await importActual<typeof import("nextly/runtime")>();
  return {
    ...actual,
    // The real one runs the reader on a miss, so the double must too.
    cachedFind: vi.fn(async (reader: () => Promise<unknown>) => await reader()),
    releaseBoundedRevalidate: vi.fn(async () => 42),
    isDraftModeRequest: async () => request.draftMode,
    bindingFieldShapes: vi.fn(async () => [{ name: "title", type: "text" }]),
    createPublicReader: (
      ...[source, binding]: Parameters<typeof actual.createPublicReader>
    ) =>
      actual.createPublicReader(source, {
        ...binding,
        declarations: { hiddenFields: () => [] },
      }),
  };
});

const { createBlocksPage, createPublicBlocksPage } = await import("./next");

const LAYOUTS = "layouts";
const COMPONENTS = "components";
const SETTINGS = "page-builder-settings";

const definition = (text: string): unknown => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "component",
  nodes: [
    { id: "t", type: "core/heading", version: 1, props: { text, level: "h2" } },
  ],
});

/** The page: one placed card, drawn inside the "main" Layout. */
const PAGE: BlockDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [
    {
      id: "i1",
      type: COMPONENT_INSTANCE_TYPE,
      version: 1,
      props: { componentId: "card" },
    },
  ] as BlockDocument["nodes"],
};

const areas = (header: string) => [
  { area: "header", component: header },
  { area: "footer", component: "footer" },
];

/** Published rows, as every visitor reads them. */
const PUBLISHED: Record<string, unknown> = {
  header: definition("Published header"),
  footer: definition("Published footer"),
  card: definition("Published card"),
  "other-header": definition("Other header"),
};

/** Saved drafts, reachable only through a per-id draft read. */
const DRAFTS: Record<string, unknown> = {
  header: definition("Draft header"),
  card: definition("Draft card"),
};

/**
 * A reader over the page, its Layout and the component store, with the real
 * service's asymmetry: the batched list read is published, and only a per-id
 * read asking for the draft reaches a saved draft. Every per-id read is kept,
 * so a case can say no draft was read at all.
 */
function siteReader() {
  const draftReads: {
    collection: string;
    id: string;
    locale?: unknown;
    user?: unknown;
    fieldAccessUser?: unknown;
    enforceFieldAccess?: unknown;
  }[] = [];
  return {
    draftReads,
    nextly: {
      find: vi.fn(
        async (args: {
          collection: string;
          where?: { id?: { in?: unknown } };
        }) => {
          const wanted = args.where?.id?.in;
          const ids = Array.isArray(wanted) ? (wanted as string[]) : [];
          if (args.collection === COMPONENTS) {
            return {
              items: ids
                .filter(id => Object.hasOwn(PUBLISHED, id))
                .map(id => ({ id, content: PUBLISHED[id] })),
              meta: {},
            };
          }
          if (args.collection === LAYOUTS) {
            return {
              items: ids
                .filter(id => id === "main")
                .map(id => ({ id, areas: areas("header") })),
              meta: {},
            };
          }
          return {
            items: [{ id: "p1", slug: "about", title: "About", content: PAGE }],
            meta: {},
          };
        }
      ),
      findByID: vi.fn(
        async (args: { collection: string; id: string; draft?: boolean }) => {
          if (args.draft === true) draftReads.push(args);
          if (args.collection === LAYOUTS) {
            if (args.id !== "main") return null;
            // The Layout's saved draft puts another header in.
            return {
              id: "main",
              areas: areas(args.draft === true ? "other-header" : "header"),
            };
          }
          if (args.collection === COMPONENTS) {
            const row =
              args.draft === true && Object.hasOwn(DRAFTS, args.id)
                ? DRAFTS[args.id]
                : PUBLISHED[args.id];
            return row === undefined ? null : { id: args.id, content: row };
          }
          return null;
        }
      ),
      media: { findByID: vi.fn(async () => null) },
    } as never,
  };
}

const SHARER = { id: "author-1", roles: ["editor"], role: "editor" };

/** A draft gate as a signed preview answers it, for entry `entryId`. */
function gate(
  entryId: string,
  embedded?: (collection: string, id: string) => boolean,
  /** Whom the grant names as its sharer; `null` for nobody. */
  readAs: unknown = SHARER,
  /** The language the grant says it was decided in. */
  locale?: string
) {
  return vi.fn(async () => ({
    entryId,
    ...(locale === undefined ? {} : { locale }),
    ...(readAs === null ? {} : { readAs }),
    ...(embedded === undefined
      ? {}
      : {
          embeddedDrafts: {
            allows: async (collection: string, id: string) =>
              embedded(collection, id),
          },
        }),
  }));
}

const layouts = {
  readDefault: async () => "main",
  singles: [SETTINGS],
};

async function render(
  draft: unknown,
  factory: typeof createBlocksPage = createBlocksPage,
  extra: Record<string, unknown> = {}
) {
  const r = siteReader();
  const route = factory({
    collections: ["pages"],
    field: "content",
    nextly: r.nextly,
    blocks: createBlockResolver(coreBlocks),
    styleContext: { breakpoints: { viewport: [], container: [] } },
    layouts,
    ...(draft === undefined ? {} : { draft }),
    ...extra,
  } as Parameters<typeof createBlocksPage>[0]);
  const element = await throughBoundary(
    route.ContentPage({ params: { slug: ["about"] } })
  );
  return {
    html: renderToStaticMarkup(element as ReactElement),
    draftReads: r.draftReads,
  };
}

/** The draft reads of embedded documents, leaving out the page's own. */
const embeddedDraftReads = (reads: { collection: string; id: string }[]) =>
  reads
    .filter(read => read.collection !== "pages")
    .map(read => `${read.collection}:${read.id}`)
    .sort();

beforeEach(() => {
  request.draftMode = true;
});

describe("a preview minted to show embedded drafts", () => {
  it("draws the drafts the sharer may preview: the header's and the card's", async () => {
    // The positive control: without it, every refusal below is also satisfied
    // by a route that never draws an embedded draft at all.
    const { html } = await render(gate("p1", () => true));

    expect(html).toContain("Other header");
    expect(html).toContain("Draft card");
    expect(html).not.toContain("Published card");
  });

  it("draws the header's own saved draft inside the published Layout", async () => {
    // The commonest case: "Save header" leaves a draft of the header
    // component, and the Layout is unchanged.
    const { html } = await render(
      gate("p1", collection => collection === COMPONENTS)
    );

    expect(html).toContain("Draft header");
    expect(html).toContain("Draft card");
    expect(html).not.toContain("Other header");
  });

  it("draws published what the sharer may not preview", async () => {
    // The card's draft is one the sharer may not preview (a role that reads
    // components but may not edit them, or one withdrawn since the link was
    // minted): it is drawn published, and its draft is never even read.
    const { html, draftReads } = await render(
      gate("p1", (collection, id) => collection === COMPONENTS && id !== "card")
    );

    expect(html).toContain("Draft header");
    expect(html).toContain("Published card");
    expect(html).not.toContain("Draft card");
    expect(embeddedDraftReads(draftReads)).not.toContain("components:card");
  });
});

describe("an allowed draft is read as the sharer would see it", () => {
  it("judges each embedded draft's fields by the sharer, keeping the request anonymous", async () => {
    // A field the sharer may not read stays out of what the link shows, as
    // on the page's own draft: the sharer is a redaction basis, never the
    // requester a hook sees.
    const { draftReads } = await render(gate("p1", () => true));

    const embedded = draftReads.filter(read => read.collection !== "pages");
    expect(
      embedded.map(read => `${read.collection}:${read.id}`).sort()
    ).toEqual(expect.arrayContaining(["components:card", "layouts:main"]));
    for (const read of embedded) {
      expect(read).toMatchObject({
        user: undefined,
        fieldAccessUser: SHARER,
        enforceFieldAccess: true,
      });
    }
  });

  it.each(SAME_LANGUAGE)(
    "draws each embedded draft on $site, in the language granted",
    async ({ codes, routed, granted, read }) => {
      const { html, draftReads } = await onSiteWith(container, codes, () =>
        render(
          gate("p1", () => true, SHARER, granted),
          createBlocksPage,
          routed === undefined ? {} : { locale: routed }
        )
      );

      expect(html).toContain("Draft card");
      const embedded = draftReads.filter(each => each.collection !== "pages");
      expect(embedded.map(each => each.collection)).toEqual(
        expect.arrayContaining([COMPONENTS, LAYOUTS])
      );
      for (const each of embedded) expect(each.locale).toBe(read);
    }
  );

  it("draws published what a grant decided in another language than the page's allows", async () => {
    const { html, draftReads } = await onSiteWith(container, ["en", "de"], () =>
      render(
        gate("p1", () => true, SHARER, "en"),
        createBlocksPage,
        {
          locale: "de",
        }
      )
    );

    expect(html).toContain("Published header");
    expect(html).toContain("Published card");
    expect(draftReads).toEqual([]);
  });

  it("draws published where the grant names no sharer to judge by", async () => {
    const { html, draftReads } = await render(gate("p1", () => true, null));

    expect(html).toContain("Published header");
    expect(html).toContain("Published card");
    expect(embeddedDraftReads(draftReads)).toEqual([]);
  });

  it("asks about no more drafts than the page's reads allow", async () => {
    // Each answer reads the sharer's access, so it is charged to the page's
    // allowance like any read, and none is asked once it is spent.
    const allows = vi.fn(() => true);
    await render(gate("p1", allows), createBlocksPage, { maxQueries: 0 });

    expect(allows).not.toHaveBeenCalled();
  });
});

describe("every other request reads what the page embeds published", () => {
  it("a preview minted without the grant, as a shared link is", async () => {
    const { html, draftReads } = await render(gate("p1"));

    expect(html).toContain("Published header");
    expect(html).toContain("Published card");
    expect(embeddedDraftReads(draftReads)).toEqual([]);
  });

  it("a grant for another entry than the one drawn", async () => {
    const { html, draftReads } = await render(gate("p9", () => true));

    expect(html).toContain("Published header");
    expect(html).toContain("Published card");
    expect(embeddedDraftReads(draftReads)).toEqual([]);
  });

  it("a request that is not in draft mode", async () => {
    request.draftMode = false;
    const { html, draftReads } = await render(gate("p1", () => true));

    expect(html).toContain("Published header");
    expect(html).toContain("Published card");
    expect(embeddedDraftReads(draftReads)).toEqual([]);
  });

  it("the published page while a header draft is saved", async () => {
    // A visit to the public route: never in draft mode, so its gate is never
    // asked, and the header it draws is the published one.
    request.draftMode = false;
    const asked = gate("p1", () => true);
    const { html, draftReads } = await render(asked, createPublicBlocksPage);

    expect(html).toContain("Published header");
    expect(html).not.toContain("Draft header");
    expect(embeddedDraftReads(draftReads)).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
  });
});

/** How many cached reads were tagged with the site style's Single. */
function styleReadsCached(calls: readonly unknown[][]): number {
  return calls.filter(([, options]) =>
    ((options as { tags?: readonly string[] }).tags ?? []).some(tag =>
      tag.includes("site-style")
    )
  ).length;
}

describe("the site's style in a preview", () => {
  /** A provider recording what each read was told, and whether it was cached. */
  function styles() {
    const told: boolean[] = [];
    return {
      told,
      siteStyles: {
        read: vi.fn(async ({ drafts }: { drafts: boolean }) => {
          told.push(drafts);
          return undefined;
        }),
        singles: ["site-style"],
      },
    };
  }

  it("is read as it is being edited, uncached, where the preview is granted what the page embeds", async () => {
    const { told, siteStyles } = styles();
    const { cachedFind } = await import("nextly/runtime");
    vi.mocked(cachedFind).mockClear();
    await render(
      gate("p1", () => true),
      createPublicBlocksPage,
      { siteStyles }
    );

    expect(told).toEqual([true]);
    // Its read reached no cache another visitor is served from.
    expect(styleReadsCached(vi.mocked(cachedFind).mock.calls)).toBe(0);
  });

  it("is read through the route's cache on a visit (the control the case above needs)", async () => {
    request.draftMode = false;
    const { told, siteStyles } = styles();
    const { cachedFind } = await import("nextly/runtime");
    vi.mocked(cachedFind).mockClear();
    await render(
      gate("p1", () => true),
      createPublicBlocksPage,
      { siteStyles }
    );

    expect(told).toEqual([false]);
    expect(styleReadsCached(vi.mocked(cachedFind).mock.calls)).toBe(1);
  });

  it("is read published on a visit, on a preview without the grant, and for another entry", async () => {
    for (const [draft, mode] of [
      [gate("p1", () => true), false],
      [gate("p1"), true],
      [gate("p9", () => true), true],
    ] as const) {
      request.draftMode = mode;
      const { told, siteStyles } = styles();
      await render(draft, createPublicBlocksPage, { siteStyles });
      expect(told).toEqual([false]);
    }
  });
});

// Pages here may outrun their caps, and a route logs that after a short quiet.
afterAll(afterOverrunLines);
