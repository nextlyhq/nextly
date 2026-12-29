// @vitest-environment jsdom
/**
 * The publish question in "Choose what to publish…", where the chosen parts'
 * blocks wear a shared style with design changes waiting: it names the
 * style with "Publish design changes too" ticked, and Confirm publishes them
 * before the parts go live, so the style's CSS goes live with them;
 * unticked, it says what that leaves visitors seeing, and Confirm publishes
 * no design change. A new variable such a style names is listed beside it
 * and goes live with it, since the server refuses the style without it; and
 * so is the change taking the default ★ from a block type's live default,
 * where such a style holds it now, since the server refuses a type two.
 *
 * Which blocks it judges are the ones going live: those the readiness check
 * reads for the fields and languages chosen, not those the open form holds.
 * And on Confirm nothing goes live until every check has been made: a style
 * answer the author has not seen, or a refused design publish, leaves the
 * page's components unpublished.
 *
 * The section is drawn as the dialog draws it, beside the companion that
 * reads the site's design changes on the same form, and its step is run as
 * the dialog runs it on Confirm. The site style's read and the routes are
 * fakes over one stored site style (`page-style.fixture`) and one stored
 * page, whose blocks the readiness fake reads by field and language.
 */
import {
  COMPONENT_INSTANCE_TYPE,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Control, FieldValues } from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  PublishReadinessStoredRequest,
  UnpublishedDependency,
} from "../publish-readiness-contract";
import type { DesignChangeMark, EditorSiteStyle } from "../site-style-drafts";

import {
  ACCENT_COLOUR,
  afterDesignPublish,
  BANNER,
  CALLOUT,
  CARD,
  CARD_SIZE,
  LARGE_LEAD_SIZE,
  liveCss,
  NOTE,
  pageWearing,
  siteWithNew,
  siteWithNewCallout,
  siteWithNewCard,
  siteWithStarMoved,
} from "./__tests__/page-style.fixture";

type Chosen = { locales: readonly string[]; shared: boolean };

/** The site as the fakes hold it, what was asked of them, and the step given. */
const site = vi.hoisted(() => ({
  stored: undefined as unknown,
  /** The page's stored blocks, by field, then by language ("" for none). */
  page: {} as Record<string, Record<string, unknown>>,
  /** The parts the readiness check names as not live. */
  dependencies: [] as unknown[],
  /** Each design changes publish, by the keys it named. */
  designPublishes: [] as string[][],
  /** Each components publish, by the ids it named. */
  partPublishes: [] as string[][],
  /** Why the design changes publish refuses, where it does. */
  designRefusal: null as string | null,
  /** The site style's reads, and one to wait on before answering. */
  styleReads: 0,
  styleHold: null as Promise<void> | null,
  /** Each readiness request, as sent. */
  readinessAsked: [] as unknown[],
  /** The site's components, as their list answers, and each path it was read by. */
  components: [] as { id: string; document: unknown }[],
  componentReads: [] as string[],
  step: null as
    | ((chosen: Chosen, signal: AbortSignal) => Promise<void> | void)
    | null,
}));

/** The stored blocks a stored readiness request reads, as the route reads them. */
function blocksRead(request: PublishReadinessStoredRequest): unknown[] {
  const read: unknown[] = [];
  for (const locale of request.locales) {
    for (const field of request.fields) read.push(site.page[field]?.[locale]);
  }
  for (const field of request.sharedFields ?? []) {
    read.push(site.page[field]?.[""]);
  }
  return read.filter(document => document !== undefined);
}

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/admin")>()),
  writePluginRoute: async (args: { path: string; body: unknown }) => {
    if (args.path === "/publish-readiness") {
      site.readinessAsked.push(args.body);
      return {
        dependencies: site.dependencies,
        missing: 0,
        documents: blocksRead(args.body as PublishReadinessStoredRequest),
      };
    }
    if (args.path === "/publish-dependencies") {
      const { dependencies } = args.body as {
        dependencies: { kind: string; id: string }[];
      };
      site.partPublishes.push(dependencies.map(part => part.id));
      return { item: { published: dependencies, refused: [] } };
    }
    if (args.path === "/site/style/changes/publish") {
      if (site.designRefusal !== null) throw new Error(site.designRefusal);
      const marks = (args.body as { changes: DesignChangeMark[] }).changes;
      const after = afterDesignPublish(site.stored as EditorSiteStyle, marks);
      site.designPublishes.push(after.keys);
      site.stored = after.stored;
      return {};
    }
    throw new Error(`No route ${args.path}`);
  },
  useBeforePublishParts: (
    given: (chosen: Chosen, signal: AbortSignal) => Promise<void> | void
  ) => {
    site.step = given;
  },
  readPluginRoute: async ({ path }: { path: string }) => {
    site.componentReads.push(path);
    return { items: site.components, meta: { truncated: false } };
  },
  // The companion's own offer runs before the editor's Publish, not here.
  useBeforeDocumentAction: () => undefined,
  usePluginClientConfig: () => undefined,
}));
vi.mock("@nextlyhq/plugin-sdk/client", () => ({ useCan: () => true }));
vi.mock("./site-style-read", () => ({
  useStoredSiteStyle: () => ({
    data: site.stored,
    isPending: false,
    error: null,
    current: true,
    refetch: async () => ({ isError: false }),
    readFresh: async () => {
      site.styleReads += 1;
      if (site.styleHold !== null) await site.styleHold;
      return site.stored;
    },
  }),
}));
vi.mock("./page-layout", () => ({
  useSavedPageLayoutAsk: () => ({ layout: null, siteDefault: false }),
}));

const { OfferSection } = await import("./publish-offer-section");
const { DesignChangesOffer } = await import(
  "./editor/top-bar/design-changes-offer"
);

/** The language on screen: its blocks are the ones the open form holds. */
const ENGLISH: Chosen = { locales: ["en"], shared: false };

/** A component the page places that isn't published, which the author may publish. */
const PRICING: UnpublishedDependency = {
  kind: "component",
  id: "c1",
  title: "Pricing card",
  mayPublish: true,
};

/**
 * The section for `chosen` beside the companion, on one form. The page keeps
 * `content` per language and `footer` once for all; the open form holds
 * English's saved blocks.
 */
function openSection(chosen: Chosen = ENGLISH): void {
  const control = {} as Control<FieldValues>;
  const input = {
    current: {
      fields: () => [
        { path: "content", perLanguage: true },
        { path: "footer", perLanguage: false },
      ],
      // What the open form holds as saved: English's blocks and the footer's.
      documents: () => [site.page.content?.en, site.page.footer?.[""]],
      control,
      identity: {
        kind: "collection" as const,
        slug: "pages",
        documentId: "p1",
      },
      subject: "page" as const,
    },
  };
  render(
    <>
      <DesignChangesOffer control={control} />
      <OfferSection
        document={{ kind: "collection", slug: "pages", id: "p1" }}
        {...chosen}
        input={input}
      />
    </>
  );
}

/** Confirm, as the dialog runs the section's step. */
function confirm(chosen: Chosen = ENGLISH): Promise<void> {
  const step = site.step;
  if (step === null) throw new Error("the section gave no step");
  return Promise.resolve(step(chosen, new AbortController().signal));
}

/** A hold on the site style's next reads, and its release. */
function holdStyleReads(): () => void {
  let release: () => void = () => {};
  site.styleHold = new Promise<void>(resolve => {
    release = resolve;
  });
  return () => {
    site.styleHold = null;
    release();
  };
}

const visitorCss = (): string => liveCss(site.stored as EditorSiteStyle);

const page = (blocks: {
  en: BlockDocument;
  fr?: BlockDocument;
  footer: BlockDocument;
}) => ({
  content: {
    en: blocks.en,
    ...(blocks.fr === undefined ? {} : { fr: blocks.fr }),
  },
  footer: { "": blocks.footer },
});

beforeEach(() => {
  site.stored = siteWithNewCard();
  site.page = page({
    en: pageWearing(CARD.id),
    footer: pageWearing(NOTE.id),
  });
  site.dependencies = [];
  site.designPublishes = [];
  site.partPublishes = [];
  site.designRefusal = null;
  site.styleReads = 0;
  site.styleHold = null;
  site.readinessAsked = [];
  site.components = [];
  site.componentReads = [];
  site.step = null;
});

afterEach(cleanup);

describe("the choice of what to publish, with a style the blocks wear waiting", () => {
  it("names the style, ticked to go too, and publishes its design changes on Confirm", async () => {
    openSection();
    const tick = await screen.findByRole("checkbox", {
      name: "Publish design changes too",
    });
    expect(tick.getAttribute("aria-checked")).toBe("true");
    expect(
      screen.getByText(
        "This page uses a shared style with design changes that aren't published"
      )
    ).toBeTruthy();
    expect(screen.getByText("Feature card")).toBeTruthy();

    await act(() => confirm());
    expect(site.designPublishes).toEqual([["style:s-card"]]);
    expect(visitorCss()).toContain(CARD_SIZE);
  });

  it("says, once unticked, what going without them leaves visitors seeing, and publishes none", async () => {
    openSection();
    await userEvent.click(
      await screen.findByRole("checkbox", {
        name: "Publish design changes too",
      })
    );
    expect(
      await screen.findByText(
        "Only the page goes live. Feature card stays as last published, so visitors see its blocks without these design changes."
      )
    ).toBeTruthy();

    await act(() => confirm());
    expect(site.designPublishes).toEqual([]);
    expect(visitorCss()).not.toContain(CARD_SIZE);
  });
});

describe("the choice of what to publish, with every blocks field in a closed tab", () => {
  // No field is drawn, so nothing lends the components the editor read.
  it("names a style worn inside a component the blocks place, read for the question", async () => {
    site.components = [
      { id: "c1", document: { ...pageWearing(CARD.id), kind: "component" } },
    ];
    site.page = page({
      en: {
        ...pageWearing(),
        nodes: [
          {
            id: "i1",
            type: COMPONENT_INSTANCE_TYPE,
            version: 1,
            props: { componentId: "c1" },
          },
        ],
      },
      footer: pageWearing(NOTE.id),
    });
    openSection();
    expect(await screen.findByText("Feature card")).toBeTruthy();

    await act(() => confirm());
    expect(site.designPublishes).toEqual([["style:s-card"]]);
  });

  it("reads no component for blocks that place none", async () => {
    openSection();
    expect(await screen.findByText("Feature card")).toBeTruthy();
    expect(site.componentReads).toEqual([]);
  });
});

describe("the choice of what to publish, with a style the blocks wear naming a new variable", () => {
  it("lists the variable beside the style and publishes both on Confirm, so the server takes the style", async () => {
    site.stored = siteWithNewCallout();
    site.page = page({
      en: pageWearing(CALLOUT.id),
      footer: pageWearing(NOTE.id),
    });
    openSection();
    const listed = await screen.findByRole("list", {
      name: "Shared styles with design changes not published",
    });

    await act(() => confirm());
    expect(site.designPublishes).toEqual([["style:s-callout", "token:accent"]]);
    expect(visitorCss()).toContain(ACCENT_COLOUR);
    expect(listed.textContent).toContain("Callout");
    expect(listed.textContent).toContain("Accent");
  });
});

describe("the choice of what to publish, with the text block's ★ moved to a new look", () => {
  it("lists the old default beside the new one and publishes both on Confirm, so the server takes the new ★", async () => {
    // Lead text held ★ live, and Large lead holds it now; English's block
    // names no style, so it draws with Large lead.
    site.stored = siteWithStarMoved();
    site.page = page({ en: pageWearing(), footer: pageWearing(NOTE.id) });
    openSection();
    const listed = await screen.findByRole("list", {
      name: "Shared styles with design changes not published",
    });

    await act(() => confirm());
    expect(site.designPublishes).toEqual([
      ["style:s-lead-large", "style:s-lead"],
    ]);
    expect(visitorCss()).toContain(LARGE_LEAD_SIZE);
    expect(listed.textContent).toContain("Large lead");
    expect(listed.textContent).toContain("Lead text");
    expect(listed.textContent).toContain(
      "Old ★ default, unstarred for this style"
    );
  });
});

describe("the blocks the styles are read from", () => {
  it("reads French's blocks when French is chosen while English is open", async () => {
    site.stored = siteWithNew([CARD, BANNER]);
    site.page = page({
      en: pageWearing(BANNER.id),
      fr: pageWearing(CARD.id),
      footer: pageWearing(NOTE.id),
    });
    const FRENCH: Chosen = { locales: ["fr"], shared: false };
    openSection(FRENCH);

    expect(await screen.findByText("Feature card")).toBeTruthy();
    expect(screen.queryByText("Hero banner")).toBeNull();
    await act(() => confirm(FRENCH));
    expect(site.designPublishes).toEqual([["style:s-card"]]);
  });

  it("reads only the shared fields' blocks when only they go live", async () => {
    const SHARED: Chosen = { locales: [], shared: true };
    openSection(SHARED);

    // The check is made, of the footer's blocks alone.
    await vi.waitFor(() => expect(site.styleReads).toBe(1));
    expect(site.readinessAsked).toEqual([
      expect.objectContaining({ fields: [], sharedFields: ["footer"] }),
    ]);
    // Confirm waits for the answer it never saw, so what follows is judged
    // on the answer made, not on one still coming.
    await act(() => confirm(SHARED));
    expect(site.designPublishes).toEqual([]);
    expect(
      screen.queryByRole("checkbox", { name: "Publish design changes too" })
    ).toBeNull();
  });
});

describe("Confirm, before anything goes live", () => {
  it("publishes no component while the style answer it never saw names one", async () => {
    site.dependencies = [PRICING];
    const release = holdStyleReads();
    openSection();
    // The components are answered and drawn; the styles are still coming.
    expect(await screen.findByText("Pricing card")).toBeTruthy();

    const going = confirm();
    release();
    await act(async () => {
      await expect(going).rejects.toMatchObject({ name: "AbortError" });
    });
    expect(site.partPublishes).toEqual([]);
    expect(site.designPublishes).toEqual([]);
    // Drawn now, for the author to confirm again.
    expect(await screen.findByText("Feature card")).toBeTruthy();
  });

  it("leaves the components unpublished where the design publish is refused", async () => {
    site.dependencies = [PRICING];
    site.designRefusal =
      "Feature card was changed by Ana Ruiz after you opened this list, so nothing was published.";
    openSection();
    await screen.findByRole("checkbox", { name: "Publish design changes too" });
    expect(screen.getByText("Pricing card")).toBeTruthy();

    await act(async () => {
      await expect(confirm()).rejects.toThrow(
        "Feature card was changed by Ana Ruiz"
      );
    });
    expect(site.partPublishes).toEqual([]);
  });
});
