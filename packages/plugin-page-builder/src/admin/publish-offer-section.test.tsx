// @vitest-environment jsdom
/**
 * The publish question, asked in "Choose what to publish…" about what the
 * chosen languages and shared fields store.
 *
 * The section is drawn as the dialog draws it, over the fields its companion
 * reads as stored, and the step it gives is run as the dialog runs it on
 * Confirm.
 *
 * The plausible broken sections: one that asks about what the editor holds
 * rather than what is stored, or about a field the server cannot read; one
 * whose words name the wrong parts; one that publishes what the author
 * unchecked, or publishes anything once "Publish them too" is unchecked; one
 * that publishes on an answer that changed at Confirm without showing it;
 * and one that blocks the publish when it could not ask.
 */
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Control, FieldValues } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PUBLISH_DEPENDENCIES_ROUTE_PATH,
  PUBLISH_READINESS_ROUTE_PATH,
  type PublishReadinessResponse,
  type UnpublishedDependency,
} from "../publish-readiness-contract";

type Chosen = { locales: readonly string[]; shared: boolean };

const routes = vi.fn();
const warnings = vi.fn();
let step:
  | ((chosen: Chosen, signal: AbortSignal) => Promise<void> | void)
  | null = null;
let blocksFields: { path: string; value: unknown; perLanguage: boolean }[] = [];

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  writePluginRoute: (args: { path: string; body: unknown }) =>
    routes(args.path, args.body),
  useBeforePublishParts: (
    given: (chosen: Chosen, signal: AbortSignal) => Promise<void> | void
  ) => {
    step = given;
  },
}));

vi.mock("@nextlyhq/ui", async importOriginal => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    toast: { ...(real.toast as object), warning: warnings },
  };
});

// The page's Layout as stored, which the section asks about where the shared
// fields go live.
const layoutAskedOf: unknown[] = [];
vi.mock("./page-layout", () => ({
  useSavedPageLayoutAsk: (_control: unknown, document: unknown) => {
    layoutAskedOf.push(document);
    return { layout: "layout-1", siteDefault: false };
  },
}));

const { OfferSection } = await import("./publish-offer-section");

afterEach(() => {
  cleanup();
  routes.mockReset();
  warnings.mockReset();
  step = null;
  blocksFields = [];
});

const component = (
  id: string,
  over: Partial<UnpublishedDependency> = {}
): UnpublishedDependency => ({
  kind: "component",
  id,
  title: `Card ${id}`,
  mayPublish: true,
  ...over,
});

const answer = (
  dependencies: UnpublishedDependency[],
  missing = 0
): PublishReadinessResponse => ({ dependencies, missing });

/** The readiness route answering `answers` in turn, the last again after. */
function serve(...answers: (PublishReadinessResponse | Error)[]): void {
  let asked = 0;
  routes.mockImplementation((path: string, body: unknown) => {
    if (path === PUBLISH_DEPENDENCIES_ROUTE_PATH) {
      const { dependencies } = body as {
        dependencies: { kind: string; id: string }[];
      };
      return Promise.resolve({
        item: { published: dependencies, refused: [] },
      });
    }
    const next = answers[Math.min(asked, answers.length - 1)];
    asked++;
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
}

const readinessBodies = () =>
  routes.mock.calls
    .filter(([path]) => path === PUBLISH_READINESS_ROUTE_PATH)
    .map(([, body]) => body as unknown);

const published = () =>
  routes.mock.calls
    .filter(([path]) => path === PUBLISH_DEPENDENCIES_ROUTE_PATH)
    .flatMap(
      ([, body]) => (body as { dependencies: { id: string }[] }).dependencies
    )
    .map(({ id }) => id);

/** The form a section is handed: never read here, the Layout is mocked. */
const control = {} as Control<FieldValues>;

/** The section, drawn for `chosen`, as the dialog does, over the fields stored. */
/** The page the companion names: the dialog has no document in context. */
const PAGE = { kind: "collection" as const, slug: "pages", documentId: "p1" };

const input = {
  current: {
    fields: () => blocksFields,
    control,
    identity: PAGE,
    subject: "page" as const,
  },
};

/** The section as drawn for `chosen`. */
const drawnFor = (chosen: Chosen) => (
  <OfferSection
    document={{ kind: "collection", slug: "pages", id: "p1" }}
    {...chosen}
    input={input}
  />
);

/**
 * The section, drawn for `chosen`, as the dialog does, over the fields stored;
 * drawn again for other parts as the dialog does when the choice changes.
 */
function openSection(chosen: Chosen): (next: Chosen) => void {
  const { rerender } = render(drawnFor(chosen));
  return next => rerender(drawnFor(next));
}

async function confirm(
  chosen: Chosen,
  signal: AbortSignal = new AbortController().signal
): Promise<void> {
  if (step === null) throw new Error("the section gave no step");
  await step(chosen, signal);
}

/** The readiness route held on its next answer until released. */
function holdNextAnswer(then: PublishReadinessResponse): () => void {
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  const before = routes.getMockImplementation();
  routes.mockImplementation((path: string, body: unknown) => {
    if (path !== PUBLISH_READINESS_ROUTE_PATH) return before?.(path, body);
    routes.mockImplementation(before ?? (() => Promise.resolve(then)));
    return held.then(() => then);
  });
  return release;
}

const BOTH: Chosen = { locales: ["en", "es"], shared: false };

describe("the publish question in the choice of what to publish", () => {
  it("asks about the stored blocks fields of the chosen languages, those in a repeater's rows among them", async () => {
    blocksFields = [
      { path: "content", value: {}, perLanguage: true },
      { path: "hero.body", value: {}, perLanguage: true },
      { path: "sections.0.body", value: {}, perLanguage: true },
      { path: "sections.1.body", value: {}, perLanguage: true },
    ];
    serve(answer([]));

    openSection(BOTH);

    await waitFor(() =>
      expect(readinessBodies()).toEqual([
        {
          stored: { collection: "pages", id: "p1" },
          fields: [
            "content",
            "hero.body",
            "sections.0.body",
            "sections.1.body",
          ],
          locales: ["en", "es"],
          // The Layout goes live with the shared fields, not chosen here.
          layout: null,
        },
      ])
    );
  });

  it("says it is checking, then names what the languages use that isn't published, all chosen", async () => {
    blocksFields = [{ path: "content", value: {}, perLanguage: true }];
    serve(answer([component("a"), component("b"), component("c")]));

    openSection(BOTH);

    expect(
      screen.getByText(
        "Checking whether the components these languages use are published…"
      )
    ).toBeTruthy();
    expect(
      await screen.findByText(
        "3 components these languages use aren't published"
      )
    ).toBeTruthy();
    const list = screen.getByRole("list", { name: "Not published" });
    for (const box of within(list).getAllByRole("checkbox")) {
      expect(box.getAttribute("aria-checked")).toBe("true");
    }
    expect(
      screen
        .getByRole("checkbox", { name: "Publish them too" })
        .getAttribute("aria-checked")
    ).toBe("true");
  });

  it.each([
    [
      { locales: ["en"], shared: false },
      "1 component this language uses isn't published",
    ],
    [
      { locales: [], shared: true },
      "1 component the shared fields use isn't published",
    ],
  ])("names the parts chosen: %o", async (chosen, heading) => {
    blocksFields = [
      { path: "content", value: {}, perLanguage: true },
      { path: "aside", value: {}, perLanguage: false },
    ];
    serve(answer([component("a")]));

    openSection(chosen);

    expect(await screen.findByText(heading)).toBeTruthy();
  });

  it("asks about a field kept for every language only where the shared fields go live, with the Layout", async () => {
    blocksFields = [
      { path: "content", value: {}, perLanguage: false },
      { path: "title-blocks", value: {}, perLanguage: true },
    ];
    serve(answer([]));

    openSection({ locales: ["en"], shared: true });

    await waitFor(() =>
      expect(readinessBodies()).toEqual([
        {
          stored: { collection: "pages", id: "p1" },
          fields: ["title-blocks"],
          sharedFields: ["content"],
          locales: ["en"],
          layout: "layout-1",
        },
      ])
    );
  });

  it("asks about the Layout of the page the editor names, drawn outside the editor", () => {
    blocksFields = [{ path: "content", value: {}, perLanguage: false }];
    serve(answer([]));

    openSection({ locales: [], shared: true });

    expect(layoutAskedOf.at(-1)).toEqual(PAGE);
  });

  it("asks about the Layout alone where only the shared fields go live and no blocks field goes with them", async () => {
    blocksFields = [{ path: "content", value: {}, perLanguage: true }];
    serve(answer([]));

    openSection({ locales: [], shared: true });

    await waitFor(() =>
      expect(readinessBodies()).toEqual([
        {
          stored: { collection: "pages", id: "p1" },
          fields: [],
          locales: [],
          layout: "layout-1",
        },
      ])
    );
  });

  it("asks nothing about a field kept for every language when only languages are chosen", () => {
    blocksFields = [{ path: "content", value: {}, perLanguage: false }];

    openSection(BOTH);

    expect(routes).not.toHaveBeenCalled();
  });

  it("asks nothing where no blocks field is stored, a repeater with no rows among them", () => {
    blocksFields = [];

    openSection(BOTH);

    expect(routes).not.toHaveBeenCalled();
  });

  it("publishes the parts left chosen, after asking again, when the author confirms", async () => {
    blocksFields = [{ path: "content", value: {}, perLanguage: true }];
    serve(answer([component("a"), component("b")]));
    openSection(BOTH);
    await userEvent.click(
      await screen.findByRole("checkbox", { name: /Card b/ })
    );

    await confirm(BOTH);

    expect(readinessBodies()).toHaveLength(2);
    expect(published()).toEqual(["a"]);
  });

  it("publishes none of them once Publish them too is unchecked", async () => {
    blocksFields = [{ path: "content", value: {}, perLanguage: true }];
    serve(answer([component("a")]));
    openSection(BOTH);
    await userEvent.click(
      await screen.findByRole("checkbox", { name: "Publish them too" })
    );

    await confirm(BOTH);

    expect(published()).toEqual([]);
  });

  it("publishes none of them when the check at Confirm fails, says so, and lets a second confirm publish the parts alone", async () => {
    blocksFields = [{ path: "content", value: {}, perLanguage: true }];
    serve(answer([component("a")]), new Error("offline"));
    openSection(BOTH);
    await screen.findByText("1 component these languages use isn't published");

    await expect(confirm(BOTH)).rejects.toMatchObject({ name: "AbortError" });

    expect(published()).toEqual([]);
    expect(
      await screen.findByText(/^Couldn't check whether the components/)
    ).toBeTruthy();
    // Confirmed again: the parts go live as chosen, and no component with
    // them.
    await confirm(BOTH);
    expect(published()).toEqual([]);
  });

  it("publishes no component when the dialog closes while it checks again", async () => {
    blocksFields = [{ path: "content", value: {}, perLanguage: true }];
    serve(answer([component("a")]));
    openSection(BOTH);
    await screen.findByText("1 component these languages use isn't published");
    const release = holdNextAnswer(answer([component("a")]));

    const closing = new AbortController();
    const confirming = confirm(BOTH, closing.signal);
    closing.abort();
    release();

    await expect(confirming).rejects.toMatchObject({ name: "AbortError" });
    expect(published()).toEqual([]);
  });

  /** Confirms both languages, then chooses English alone while it checks again. */
  async function confirmThenChooseEnglish(
    again: PublishReadinessResponse
  ): Promise<{ confirming: Promise<void> }> {
    blocksFields = [{ path: "content", value: {}, perLanguage: true }];
    serve(answer([component("a")]));
    const choose = openSection(BOTH);
    await screen.findByText("1 component these languages use isn't published");
    const release = holdNextAnswer(again);
    const confirming = confirm(BOTH);
    await waitFor(() => expect(readinessBodies()).toHaveLength(2));
    choose({ locales: ["en"], shared: false });
    expect(
      await screen.findByText("1 component this language uses isn't published")
    ).toBeTruthy();
    release();
    return { confirming };
  }

  it("publishes nothing for parts no longer chosen", async () => {
    const { confirming } = await confirmThenChooseEnglish(
      answer([component("a")])
    );

    await expect(confirming).rejects.toMatchObject({ name: "AbortError" });
    expect(published()).toEqual([]);
  });

  it("keeps the answer about the parts chosen now over one about parts chosen before", async () => {
    const { confirming } = await confirmThenChooseEnglish(
      answer([component("a"), component("b")])
    );

    await expect(confirming).rejects.toMatchObject({ name: "AbortError" });
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      screen.getByText("1 component this language uses isn't published")
    ).toBeTruthy();
  });

  it("shows what a confirm pressed while checking finds, and publishes none of it until confirmed again", async () => {
    blocksFields = [{ path: "content", value: {}, perLanguage: true }];
    serve(answer([component("a")]));
    const release = holdNextAnswer(answer([component("a")]));
    openSection(BOTH);
    expect(screen.getByText(/^Checking whether the components/)).toBeTruthy();

    const confirming = confirm(BOTH);
    release();

    await expect(confirming).rejects.toMatchObject({ name: "AbortError" });
    expect(published()).toEqual([]);
    expect(
      await screen.findByText("1 component these languages use isn't published")
    ).toBeTruthy();
  });

  it("asks for another confirm when a check still on its way finds only missing components", async () => {
    blocksFields = [{ path: "content", value: {}, perLanguage: true }];
    serve(answer([], 1));
    const release = holdNextAnswer(answer([], 1));
    openSection(BOTH);

    const confirming = confirm(BOTH);
    release();

    await expect(confirming).rejects.toMatchObject({ name: "AbortError" });
    expect(
      await screen.findByText(
        "A component these languages use no longer exists"
      )
    ).toBeTruthy();
  });

  it("holds the choice of what to publish too while a confirm checks again", async () => {
    blocksFields = [{ path: "content", value: {}, perLanguage: true }];
    serve(answer([component("a")]));
    openSection(BOTH);
    await screen.findByText("1 component these languages use isn't published");
    const release = holdNextAnswer(answer([component("a")]));

    const confirming = confirm(BOTH);
    await waitFor(() =>
      expect(
        screen
          .getByRole("checkbox", { name: "Publish them too" })
          .getAttribute("data-disabled")
      ).not.toBeNull()
    );
    // Each part's own row holds too.
    expect(
      screen
        .getByRole("checkbox", { name: /Card a/ })
        .getAttribute("data-disabled")
    ).not.toBeNull();
    release();
    await act(async () => {
      await confirming;
    });

    expect(published()).toEqual(["a"]);
    expect(
      screen
        .getByRole("checkbox", { name: "Publish them too" })
        .getAttribute("data-disabled")
    ).toBeNull();
  });

  it("publishes nothing when only a component's new setting changed at Confirm", async () => {
    blocksFields = [{ path: "content", value: {}, perLanguage: true }];
    // The same component, now live, whose working draft holds a setting the
    // page uses: publishing it also releases its other changes.
    serve(
      answer([component("a")]),
      answer([component("a", { newSettings: true })])
    );
    openSection(BOTH);
    await screen.findByText("1 component these languages use isn't published");

    await expect(confirm(BOTH)).rejects.toMatchObject({ name: "AbortError" });

    expect(published()).toEqual([]);
    expect(
      await screen.findByText(
        "This changed since it was shown. Check it, then confirm again."
      )
    ).toBeTruthy();
  });

  it("publishes nothing, and shows what changed, when the answer changed at Confirm", async () => {
    blocksFields = [{ path: "content", value: {}, perLanguage: true }];
    serve(answer([component("a")]), answer([component("a"), component("b")]));
    openSection(BOTH);
    await screen.findByText("1 component these languages use isn't published");

    await expect(confirm(BOTH)).rejects.toMatchObject({ name: "AbortError" });

    expect(published()).toEqual([]);
    expect(
      await screen.findByText(
        "2 components these languages use aren't published"
      )
    ).toBeTruthy();
    expect(
      screen.getByText(
        "This changed since it was shown. Check it, then confirm again."
      )
    ).toBeTruthy();
  });

  it("says it could not check, and lets the publish go ahead", async () => {
    blocksFields = [{ path: "content", value: {}, perLanguage: true }];
    serve(new Error("The server is down."));
    openSection(BOTH);

    expect(
      await screen.findByText(
        "Couldn't check whether the components these languages use are published. You can still publish; any that aren't stay as they are."
      )
    ).toBeTruthy();
    await expect(confirm(BOTH)).resolves.toBeUndefined();
    expect(published()).toEqual([]);
  });

  it("draws nothing where everything the languages use is published", async () => {
    blocksFields = [{ path: "content", value: {}, perLanguage: true }];
    serve(answer([]));
    openSection(BOTH);

    await waitFor(() =>
      expect(screen.queryByText(/^Checking whether/)).toBeNull()
    );
    expect(screen.queryByRole("region")).toBeNull();
    await confirm(BOTH);
    expect(published()).toEqual([]);
  });
});

describe("publishing the parts chosen too", () => {
  it("sends no batch after the publish is called off", async () => {
    const { publishChosen } = await import("./publish-offer-parts");
    const many = Array.from({ length: 51 }, (_, at) =>
      component(`c${String(at)}`)
    );
    const calling = new AbortController();
    routes.mockImplementation((path: string, body: unknown) => {
      // Called off while the first batch is on its way.
      calling.abort();
      const { dependencies } = body as {
        dependencies: { kind: string; id: string }[];
      };
      return Promise.resolve({
        item: { published: dependencies, refused: [] },
      });
    });

    await expect(publishChosen(many, calling.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(published()).toHaveLength(50);
  });
});
