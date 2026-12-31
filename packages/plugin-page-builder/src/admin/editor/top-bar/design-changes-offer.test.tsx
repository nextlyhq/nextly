// @vitest-environment jsdom
/**
 * The page's Publish while design changes wait: it offers to publish them
 * too, naming each, right before the page goes live; publishing them, leaving
 * them, or calling the publish off.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/** The before-action handlers the offer registered, as the admin keeps them. */
const handlers: ((action: string, store: unknown) => unknown)[] = [];

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/admin")>()),
  useBeforeDocumentAction: (
    handler: (action: string, store: unknown) => unknown
  ) => {
    handlers.length = 0;
    handlers.push(handler);
  },
}));

const { DesignChangesOfferFor, DESIGN_CHANGES_OFFER_WORDS } = await import(
  "./design-changes-offer"
);
const { designChangeItems } = await import("../design/design-changes");
const { draftedChanges, NO_DESIGN_CHANGES } = await import(
  "../../../site-style-drafts"
);

afterEach(() => {
  cleanup();
  handlers.length = 0;
});

const brand = (light: string) => ({
  id: "brand",
  name: "color.brand",
  label: "Brand color",
  kind: "color",
  values: { light },
});

/** The editor's read once the brand color and H1's size changed. */
function items() {
  const published = {
    tokens: {
      tokens: [brand("#2563EB")],
      siteText: { h1: { fontSize: "48px" } },
    },
    fonts: null,
    classes: null,
  };
  const sections = {
    tokens: {
      tokens: [brand("#1D4ED8")],
      siteText: { h1: { fontSize: "56px" } },
    },
    fonts: null,
    classes: null,
  };
  return designChangeItems(
    {
      ...sections,
      breakpoints: null,
      designChanges: draftedChanges(NO_DESIGN_CHANGES, {
        before: published,
        after: sections,
        at: "2026-12-15T05:00:00.000Z",
      }),
    },
    undefined
  );
}

function changesOf(over: Record<string, unknown> = {}) {
  const waiting = items();
  return {
    items: waiting,
    mayChange: true,
    settle: vi.fn(async () => waiting),
    publish: vi.fn(async () => undefined),
    discard: vi.fn(async () => undefined),
    ...over,
  };
}

/**
 * Presses the page's Publish as the admin runs it: every before-action
 * handler, then each going-live step it gave, which this answers.
 */
async function pressPublish(
  action = "publish"
): Promise<{ readonly done: Promise<unknown> }> {
  const steps: ((live: unknown) => Promise<void>)[] = [];
  const store = {
    writesSettled: async () => true,
    checkBeforeWrite: () => undefined,
    beforeGoingLive: (step: (live: unknown) => Promise<void>) => {
      steps.push(step);
    },
  };
  for (const handler of handlers) await handler(action, store);
  const live = {
    writesSettled: async () => true,
    checkBeforeWrite: () => undefined,
  };
  // Wrapped, so awaiting the press does not wait for the steps' answers.
  return { done: Promise.all(steps.map(step => step(live))) };
}

describe("the page's Publish with design changes waiting", () => {
  it("offers to publish them too, naming each with its old and new value", async () => {
    render(<DesignChangesOfferFor changes={changesOf()} />);
    let going!: Promise<unknown>;
    await act(async () => {
      going = (await pressPublish()).done;
    });
    expect(
      await screen.findByText(DESIGN_CHANGES_OFFER_WORDS.title(2))
    ).toBeTruthy();
    const row = (key: string) =>
      document.querySelector(`[data-design-change="${key}"]`)?.textContent;
    expect(row("token:brand")).toBe("Brand color#2563EB#1D4ED8");
    expect(row("text:h1")).toBe("Heading 1 textFont size48px56px");
    fireEvent.click(
      screen.getByRole("button", { name: DESIGN_CHANGES_OFFER_WORDS.without })
    );
    await expect(going).resolves.toBeDefined();
  });

  it("publishes them first where the author asks, then lets the page go live", async () => {
    const changes = changesOf();
    render(<DesignChangesOfferFor changes={changes} />);
    let going!: Promise<unknown>;
    await act(async () => {
      going = (await pressPublish()).done;
    });
    fireEvent.click(
      await screen.findByRole("button", {
        name: DESIGN_CHANGES_OFFER_WORDS.with,
      })
    );
    await expect(going).resolves.toBeDefined();
    expect(changes.publish).toHaveBeenCalledTimes(1);
    expect(
      vi
        .mocked(changes.publish)
        .mock.calls[0]?.[0].map(item => item.key)
        .sort()
    ).toEqual(["text:h1", "token:brand"]);
  });

  it("publishes neither where the design publish is refused, with its words", async () => {
    const refusal =
      "Brand color was changed by Ana Ruiz after you opened this list, so nothing was published.";
    const changes = changesOf({
      publish: vi.fn(async () => {
        throw new Error(refusal);
      }),
    });
    render(<DesignChangesOfferFor changes={changes} />);
    let going!: Promise<unknown>;
    await act(async () => {
      going = (await pressPublish()).done;
    });
    fireEvent.click(
      await screen.findByRole("button", {
        name: DESIGN_CHANGES_OFFER_WORDS.with,
      })
    );
    await expect(going).rejects.toThrow(refusal);
  });

  it("calls the publish off on Cancel", async () => {
    const changes = changesOf();
    render(<DesignChangesOfferFor changes={changes} />);
    let going!: Promise<unknown>;
    await act(async () => {
      going = (await pressPublish()).done;
    });
    fireEvent.click(
      await screen.findByRole("button", {
        name: DESIGN_CHANGES_OFFER_WORDS.cancel,
      })
    );
    await expect(going).rejects.toMatchObject({ name: "AbortError" });
    expect(changes.publish).not.toHaveBeenCalled();
  });

  it("asks nothing while nothing waits, for a save, or of someone who may not publish them", async () => {
    for (const [changes, action] of [
      [changesOf({ settle: vi.fn(async () => []) }), "publish"],
      [changesOf(), "save"],
      [changesOf({ mayChange: false }), "publish"],
    ] as const) {
      render(<DesignChangesOfferFor changes={changes} />);
      await act(async () => {
        await (
          await pressPublish(action)
        ).done;
      });
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      cleanup();
    }
  });
});

describe("a page write that fails while the question is open", () => {
  it("publishes no design change", async () => {
    const changes = changesOf();
    render(<DesignChangesOfferFor changes={changes} />);
    let settledCalls = 0;
    const steps: ((live: unknown) => Promise<void>)[] = [];
    const store = {
      writesSettled: async () => true,
      checkBeforeWrite: () => undefined,
      beforeGoingLive: (step: (live: unknown) => Promise<void>) =>
        steps.push(step),
    };
    for (const handler of handlers) await handler("publish", store);
    // Settled when asked first, failed by the time the author answers.
    const live = {
      writesSettled: async () => (settledCalls += 1) === 1,
      checkBeforeWrite: () => undefined,
    };
    let going!: Promise<unknown>;
    await act(async () => {
      going = Promise.all(steps.map(step => step(live)));
    });
    fireEvent.click(
      await screen.findByRole("button", {
        name: DESIGN_CHANGES_OFFER_WORDS.with,
      })
    );
    await going;
    expect(changes.publish).not.toHaveBeenCalled();
  });
});
