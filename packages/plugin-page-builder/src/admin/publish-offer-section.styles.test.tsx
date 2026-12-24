// @vitest-environment jsdom
/**
 * The publish question in "Choose what to publish…", where the chosen parts'
 * blocks wear a shared style with design changes waiting: it names the
 * style with "Publish design changes too" ticked, and Confirm publishes them
 * before the parts go live, so the style's CSS goes live with them;
 * unticked, it says what that leaves visitors seeing, and Confirm publishes
 * no design change.
 *
 * The section is drawn as the dialog draws it, beside the companion that
 * reads the site's design changes on the same form, and its step is run as
 * the dialog runs it on Confirm. The site style's read and the routes are
 * fakes over one stored site style (`page-style.fixture`).
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Control, FieldValues } from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DesignChangeMark, EditorSiteStyle } from "../site-style-drafts";

import {
  afterDesignPublish,
  CARD,
  CARD_SIZE,
  liveCss,
  pageWearing,
  siteWithNewCard,
} from "./page-style.fixture";

type Chosen = { locales: readonly string[]; shared: boolean };

/** The site as the fakes hold it, what was asked of them, and the step given. */
const site = vi.hoisted(() => ({
  stored: undefined as unknown,
  designPublishes: [] as string[][],
  step: null as
    | ((chosen: Chosen, signal: AbortSignal) => Promise<void> | void)
    | null,
}));

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/admin")>()),
  writePluginRoute: async (args: { path: string; body: unknown }) => {
    if (args.path === "/publish-readiness") {
      return { dependencies: [], missing: 0 };
    }
    if (args.path === "/site/style/changes/publish") {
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
    readFresh: async () => site.stored,
  }),
}));
vi.mock("./page-layout", () => ({
  useSavedPageLayoutAsk: () => ({ layout: null, siteDefault: false }),
}));

const { OfferSection } = await import("./publish-offer-section");
const { DesignChangesOffer } = await import(
  "./editor/top-bar/design-changes-offer"
);

/** The language chosen: its stored blocks field goes live. */
const ENGLISH: Chosen = { locales: ["en"], shared: false };

/** The section beside the companion, on one form, over a page wearing Feature card. */
function openSection(): void {
  const control = {} as Control<FieldValues>;
  const input = {
    current: {
      fields: () => [{ path: "content", perLanguage: true }],
      documents: () => [pageWearing(CARD.id)],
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
        {...ENGLISH}
        input={input}
      />
    </>
  );
}

/** Confirm, as the dialog runs the section's step. */
async function confirm(): Promise<void> {
  const step = site.step;
  if (step === null) throw new Error("the section gave no step");
  await act(() => step(ENGLISH, new AbortController().signal));
}

const visitorCss = (): string => liveCss(site.stored as EditorSiteStyle);

beforeEach(() => {
  site.stored = siteWithNewCard();
  site.designPublishes = [];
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

    await confirm();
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

    await confirm();
    expect(site.designPublishes).toEqual([]);
    expect(visitorCss()).not.toContain(CARD_SIZE);
  });
});
