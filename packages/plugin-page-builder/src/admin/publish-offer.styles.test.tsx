// @vitest-environment jsdom
/**
 * The page's Publish while a shared style the page draws with has design
 * changes waiting: its publish question names the style and leads with
 * publishing the design changes too, so the style's CSS goes live with the
 * page; unticked, it says what that leaves visitors seeing before the page
 * goes live alone; an author who may not publish design changes is told so,
 * with no choice; a page that draws with no changed style is asked nothing
 * new; and the style is asked about once, whichever question asks first.
 * A new variable such a style names is listed beside it and goes live with
 * it, since the server refuses the style without it; and where the page's
 * own read of its styles fails, the site-wide offer, reading them again,
 * offers them instead. Where the default ★ of a block type moved to a
 * style the page draws with, the change taking it from the live default is
 * listed beside it and goes too, since the server refuses a type two.
 *
 * Drawn as the document editor draws them: the page's publish question and
 * the companion that offers the site's waiting design changes, beside each
 * other on one form, with Publish run as the admin runs it (every
 * before-action handler, then every going-live step they gave, in order).
 * The site style's read and the routes are fakes that keep one stored site
 * style, published with the server's own functions, so what a publish puts
 * live is read as a visitor's CSS is compiled.
 */
import type { BlockDocument } from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { JSX } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  siteWithChangedLead,
  siteWithNew,
  siteWithNewCallout,
  siteWithNewCard,
  siteWithStarMoved,
} from "./__tests__/page-style.fixture";

/** The before-action handlers registered, in mount order, as the admin keeps them. */
const handlers = vi.hoisted(
  () => [] as ((action: string, store: unknown) => unknown)[]
);

/** The site as the fakes hold it, and what was asked of them. */
const site = vi.hoisted(() => ({
  stored: undefined as unknown,
  mayDesign: true,
  /** Each design changes publish, by the keys it named. */
  designPublishes: [] as string[][],
  /** Each readiness question, in order. */
  readinessAsked: 0,
  /** The parts the readiness check names as not live. */
  dependencies: [] as unknown[],
  /** Each components publish, by the ids it named. */
  partPublishes: [] as string[][],
  /** Why the design changes publish refuses, where it does. */
  designRefusal: null as string | null,
  /** How many of the site style's next reads fail. */
  failedReads: 0,
}));

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => {
  const React = await import("react");
  return {
    ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/admin")>()),
    useBeforeDocumentAction: (
      handler: (action: string, store: unknown) => unknown
    ) => {
      const latest = React.useRef(handler);
      React.useEffect(() => {
        latest.current = handler;
      });
      React.useEffect(() => {
        const run = (action: string, store: unknown) =>
          latest.current(action, store);
        handlers.push(run);
        return () => {
          handlers.splice(handlers.indexOf(run), 1);
        };
      }, []);
    },
    writePluginRoute: async (args: { path: string; body: unknown }) => {
      if (args.path === "/publish-readiness") {
        site.readinessAsked += 1;
        return { dependencies: site.dependencies, missing: 0 };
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
    usePluginClientConfig: () => undefined,
    useDocumentIdentity: () => null,
    useDocumentDetails: () => null,
    useDocumentFieldsOfType: () => null,
  };
});
vi.mock("@nextlyhq/plugin-sdk/client", () => ({
  useCan: (permission: string) =>
    permission === "update-site-style" ? site.mayDesign : true,
}));
vi.mock("./site-style-read", () => ({
  useStoredSiteStyle: () => ({
    data: site.stored,
    isPending: false,
    error: null,
    current: true,
    refetch: async () => ({ isError: false }),
    readFresh: async () => {
      if (site.failedReads > 0) {
        site.failedReads -= 1;
        throw new Error("The site style couldn't be read.");
      }
      return site.stored;
    },
  }),
}));

const { usePublishOffer } = await import("./publish-offer");
const { DesignChangesOffer, DESIGN_CHANGES_OFFER_WORDS } = await import(
  "./editor/top-bar/design-changes-offer"
);

/** The site's CSS a visitor is sent now. */
const visitorCss = (): string => liveCss(site.stored as EditorSiteStyle);

/** The page's publish question, as its blocks field asks it on `form`. */
function PageQuestion({
  form,
  document,
}: {
  form: object;
  document: BlockDocument;
}): JSX.Element {
  return usePublishOffer({
    documents: () => [document],
    layout: null,
    subject: "page",
    form,
  });
}

/**
 * The page's question and the design changes companion on one form, in
 * `order`: the order their handlers are registered in, and so asked in.
 */
function drawEditor(
  document: BlockDocument,
  order: "page first" | "companion first" = "page first"
): void {
  const form = {};
  const page = <PageQuestion key="page" form={form} document={document} />;
  const companion = (
    <DesignChangesOffer key="companion" control={form as never} />
  );
  render(<>{order === "page first" ? [page, companion] : [companion, page]}</>);
}

/**
 * Presses Publish as the admin runs it: every handler, then every
 * going-live step they gave, in order, then each check before the write.
 */
async function pressPublish(): Promise<void> {
  const steps: ((store: unknown) => Promise<void> | void)[] = [];
  const checks: (() => boolean)[] = [];
  const store = {
    writesSettled: async () => true,
    checkBeforeWrite: (check: () => boolean) => {
      checks.push(check);
    },
    beforeGoingLive: (step: (store: unknown) => Promise<void> | void) => {
      steps.push(step);
    },
  };
  for (const handler of [...handlers]) await handler("publish", store);
  for (const step of steps) await step(store);
  if (!checks.every(check => check())) {
    throw new Error("The page changed before the write.");
  }
}

/**
 * Starts a publish without waiting for its answers, as the publish question's
 * own tests start one: what it draws is waited for by the queries below.
 */
function startPublish(): Promise<void> {
  return pressPublish();
}

beforeEach(() => {
  site.stored = siteWithNewCard();
  site.mayDesign = true;
  site.designPublishes = [];
  site.readinessAsked = 0;
  site.dependencies = [];
  site.partPublishes = [];
  site.designRefusal = null;
  site.failedReads = 0;
});

afterEach(() => {
  cleanup();
  handlers.length = 0;
});

describe("the page's Publish, with a style it wears waiting to be published", () => {
  it("names the style, leads with publishing its design changes too, and puts its CSS live with the page", async () => {
    // Not live: the style was made after the site last published.
    expect(visitorCss()).not.toContain(CARD_SIZE);
    drawEditor(pageWearing(CARD.id));
    const going = startPublish();

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain(
      "This page uses a shared style with design changes that aren't published"
    );
    expect(dialog.textContent).toContain("Feature card");
    const tick = screen.getByRole("checkbox", {
      name: "Publish design changes too",
    });
    expect(tick.getAttribute("aria-checked")).toBe("true");
    // The leading choice publishes them; nothing says the page goes alone.
    expect(screen.queryByRole("button", { name: "Publish page only" })).toBe(
      null
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Publish page with design changes" })
    );
    await act(() => going);

    expect(site.designPublishes).toEqual([["style:s-card"]]);
    expect(visitorCss()).toContain(CARD_SIZE);
    // Nothing else waits, so the site-wide offer asks nothing after it.
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("says, once unticked, what the page going alone leaves visitors seeing, and publishes the page alone", async () => {
    drawEditor(pageWearing(CARD.id));
    const going = startPublish();

    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Publish design changes too",
      })
    );
    expect(screen.getByRole("status").textContent).toBe(
      "Only the page goes live. Feature card stays as last published, so visitors see its blocks without these design changes."
    );
    fireEvent.click(screen.getByRole("button", { name: "Publish page only" }));
    await act(() => going);

    expect(site.designPublishes).toEqual([]);
    expect(visitorCss()).not.toContain(CARD_SIZE);
    // Declined in the page's question, it is not offered again after it.
    expect(screen.queryByText(DESIGN_CHANGES_OFFER_WORDS.title(1))).toBeNull();
  });

  it("tells an author who may not publish design changes, naming the style and why, with no choice to make", async () => {
    site.mayDesign = false;
    drawEditor(pageWearing(CARD.id));
    const going = startPublish();

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Feature card");
    expect(screen.getByRole("status").textContent).toBe(
      "You can't publish design changes, so only the page goes live. Feature card stays as last published until someone who can change the site's design publishes it."
    );
    expect(
      screen.queryByRole("checkbox", { name: "Publish design changes too" })
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Publish page only" }));
    await act(() => going);

    expect(site.designPublishes).toEqual([]);
  });

  it("asks about the style once when the site-wide offer asks first", async () => {
    drawEditor(pageWearing(CARD.id), "companion first");
    const going = startPublish();

    // The page's question, not the site-wide offer, names it.
    expect(
      await screen.findByRole("checkbox", {
        name: "Publish design changes too",
      })
    ).toBeTruthy();
    expect(screen.queryByText(DESIGN_CHANGES_OFFER_WORDS.title(1))).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Publish page with design changes" })
    );
    await act(() => going);
    expect(site.designPublishes).toEqual([["style:s-card"]]);
  });
});

describe("the page's Publish, with the ★ look its block draws with changed", () => {
  it("offers the look's design change, though the block names no style", async () => {
    site.stored = siteWithChangedLead();
    drawEditor(pageWearing());
    const going = startPublish();

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain(
      "This page uses a shared style with design changes that aren't published"
    );
    expect(dialog.textContent).toContain("Lead text");
    fireEvent.click(
      screen.getByRole("button", { name: "Publish page with design changes" })
    );
    await act(() => going);
    expect(site.designPublishes).toEqual([["style:s-lead"]]);
  });
});

describe("the page's Publish, with the text block's ★ moved to a new look", () => {
  it("lists the old default beside the new one and publishes both, so the server takes the new ★", async () => {
    // Lead text held ★ live, and Large lead holds it now; the page's block
    // names no style, so it draws with Large lead. Hero banner waits too, on
    // no block of the page: the site-wide question asks after the page's.
    site.stored = siteWithStarMoved([BANNER]);
    drawEditor(pageWearing());
    const going = startPublish();

    const pageQuestion = await screen.findByRole("list", {
      name: "Shared styles with design changes not published",
    });
    const listed = pageQuestion.textContent;
    fireEvent.click(
      screen.getByRole("button", { name: "Publish page with design changes" })
    );
    // The site-wide question, answered with its leading choice.
    const without = await screen.findByRole("button", {
      name: DESIGN_CHANGES_OFFER_WORDS.without,
    });
    const others = screen.getByRole("alertdialog").textContent;
    fireEvent.click(without);
    await act(() => going);

    expect(site.designPublishes).toEqual([
      ["style:s-lead-large", "style:s-lead"],
    ]);
    expect(visitorCss()).toContain(LARGE_LEAD_SIZE);
    // Named where it goes, beside the new default, and not asked about again.
    expect(listed).toContain("Large lead");
    expect(listed).toContain("Lead text");
    expect(listed).toContain("Old ★ default, unstarred for this style");
    expect(others).toContain(DESIGN_CHANGES_OFFER_WORDS.title(1));
    expect(others).toContain("Hero banner");
    expect(others).not.toContain("Lead text");
  });
});

describe("the page's Publish, with the site's other design changes waiting too", () => {
  /**
   * Answers the first question asked by publishing what it offers, the
   * page's or the site's, and calls the publish off at the second.
   */
  async function publishFirstThenCancel(): Promise<void> {
    const first = await screen.findByRole("alertdialog");
    const pageAsks =
      within(first).queryByRole("checkbox", {
        name: "Publish design changes too",
      }) !== null;
    fireEvent.click(
      within(first).getByRole("button", {
        name: pageAsks
          ? "Publish page with design changes"
          : DESIGN_CHANGES_OFFER_WORDS.with,
      })
    );
    // The other question, then called off.
    if (pageAsks) {
      await screen.findByText(DESIGN_CHANGES_OFFER_WORDS.title(1));
    } else {
      await screen.findByRole("checkbox", {
        name: "Publish design changes too",
      });
    }
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  }

  it.each(["page first", "companion first"] as const)(
    "publishes no design change when the second question is called off (%s)",
    async order => {
      // Feature card is the page's; Hero banner waits for the site.
      site.stored = siteWithNew([CARD, BANNER]);
      drawEditor(pageWearing(CARD.id), order);
      const going = startPublish();

      await publishFirstThenCancel();
      await act(async () => {
        await expect(going).rejects.toMatchObject({ name: "AbortError" });
      });
      expect(site.designPublishes).toEqual([]);
      expect(visitorCss()).not.toContain(CARD_SIZE);
    }
  );

  it("publishes both answers' design changes once, after both are answered", async () => {
    site.stored = siteWithNew([CARD, BANNER]);
    drawEditor(pageWearing(CARD.id));
    const going = startPublish();

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Publish page with design changes",
      })
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: DESIGN_CHANGES_OFFER_WORDS.with,
      })
    );
    await act(() => going);
    expect(site.designPublishes).toEqual([["style:s-card", "style:s-banner"]]);
  });
});

describe("the page's Publish, with a style it wears naming a new variable", () => {
  it("lists the variable beside the style and publishes both, so the server takes the style", async () => {
    // Hero banner waits too, on no block of the page: the site-wide
    // question asks after the page's.
    site.stored = siteWithNewCallout([BANNER]);
    drawEditor(pageWearing(CALLOUT.id));
    const going = startPublish();

    const pageQuestion = await screen.findByRole("list", {
      name: "Shared styles with design changes not published",
    });
    const listed = pageQuestion.textContent;
    fireEvent.click(
      screen.getByRole("button", { name: "Publish page with design changes" })
    );
    // The site-wide question, answered with its leading choice.
    const without = await screen.findByRole("button", {
      name: DESIGN_CHANGES_OFFER_WORDS.without,
    });
    const others = screen.getByRole("alertdialog").textContent;
    fireEvent.click(without);
    await act(() => going);

    expect(site.designPublishes).toEqual([["style:s-callout", "token:accent"]]);
    expect(visitorCss()).toContain(ACCENT_COLOUR);
    // Named where it goes, beside the style, and not asked about again.
    expect(listed).toContain("Callout");
    expect(listed).toContain("Accent");
    expect(others).toContain(DESIGN_CHANGES_OFFER_WORDS.title(1));
    expect(others).toContain("Hero banner");
    expect(others).not.toContain("Accent");
  });
});

describe("the page's Publish, where its own read of the styles fails", () => {
  it("offers the style in the site-wide question, whose read is made again", async () => {
    // The page's read fails; the site-wide offer's, made after it, does not.
    site.failedReads = 1;
    drawEditor(pageWearing(CARD.id));
    const going = startPublish();

    const offer = await screen.findByRole("alertdialog");
    expect(offer.textContent).toContain(DESIGN_CHANGES_OFFER_WORDS.title(1));
    expect(offer.textContent).toContain("Feature card");
    expect(
      screen.queryByRole("checkbox", { name: "Publish design changes too" })
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: DESIGN_CHANGES_OFFER_WORDS.with })
    );
    await act(() => going);
    expect(site.designPublishes).toEqual([["style:s-card"]]);
    expect(visitorCss()).toContain(CARD_SIZE);
  });
});

describe("the page's Publish, with a component and a style waiting", () => {
  it("publishes the design changes before the component, so a refused one leaves the component unpublished", async () => {
    site.dependencies = [
      { kind: "component", id: "c1", title: "Pricing card", mayPublish: true },
    ];
    site.designRefusal =
      "Feature card was changed by Ana Ruiz after you opened this list, so nothing was published.";
    drawEditor(pageWearing(CARD.id));
    const going = startPublish();

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Publish both with design changes",
      })
    );
    await act(async () => {
      await expect(going).rejects.toThrow(
        "Feature card was changed by Ana Ruiz"
      );
    });
    expect(site.partPublishes).toEqual([]);
  });
});

describe("the page's Publish, wearing no style that waits", () => {
  it("asks nothing new: the site-wide offer still offers the change, as before", async () => {
    drawEditor(pageWearing(NOTE.id));
    const going = startPublish();

    // The offer the site already made for every waiting change, unchanged.
    expect(
      await screen.findByText(DESIGN_CHANGES_OFFER_WORDS.title(1))
    ).toBeTruthy();
    expect(
      screen.queryByRole("checkbox", { name: "Publish design changes too" })
    ).toBeNull();
    expect(screen.queryByText(/shared style with design changes/)).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: DESIGN_CHANGES_OFFER_WORDS.without })
    );
    await act(() => going);
    expect(site.designPublishes).toEqual([]);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("asks nothing at all of an author who may not publish design changes", async () => {
    site.mayDesign = false;
    drawEditor(pageWearing(NOTE.id));
    const going = startPublish();
    await act(() => going);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(site.readinessAsked).toBe(1);
  });
});
