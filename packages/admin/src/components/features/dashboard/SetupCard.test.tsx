/**
 * The setup card's states, its checklist, its Singles and its buttons, drawn from what the card's
 * `load` answered, and what each button writes.
 */
import { QueryClient } from "@tanstack/react-query";
import {
  talliedSetup,
  type SetupCardData,
  type SetupStep,
} from "nextly/config";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { inFrame } from "@admin/components/features/widgets/__tests__/in-frame";
import { WIDGET_QUERIES_KEY } from "@admin/hooks/queries/widget-queries-key";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@admin/__tests__/utils";

// What the card writes, as the route receives it.
const { put } = vi.hoisted(() => ({ put: vi.fn() }));
vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: { put },
}));
// The project's sample-content route: it lets this reader load. Its runs are drawn and tested in
// `setup/SampleContentStep.test.tsx`.
const probe = vi.hoisted(() => ({
  answer: { available: true } as { available: boolean },
}));
vi.mock("@admin/services/seedApi", () => ({
  seedApi: {
    probe: async () =>
      probe.answer.available
        ? { available: true, template: { slug: "blog", label: "Blog" } }
        : { available: false },
    start: vi.fn(),
  },
}));
vi.mock("@admin/hooks/queries/useSingles", () => ({
  useSingles: () => ({
    data: {
      items: [
        { slug: "home", label: "Home page" },
        { slug: "about", label: "About" },
      ],
    },
  }),
}));

// "Fill in" opens a Single where the admin's one "open this document" rule
// does: answered here as the rule would for a footer whose main field is a
// page layout, and as the form for any other Single.
vi.mock("@admin/lib/navigation/useDocumentAddress", async importOriginal => ({
  ...(await importOriginal<object>()),
  useDocumentAddress:
    () =>
    ({ kind, slug }: { kind: string; slug: string }) =>
      kind === "single" && slug === "footer"
        ? "/admin/singles/footer/builder?field=layout"
        : `/admin/singles/${slug}`,
}));

import { SetupCard } from "./SetupCard";

const SINGLES = ["home", "about", "footer", "contact", "legal"];

const STEPS: SetupStep[] = [
  { kind: "sample", status: "open" },
  { kind: "collection", status: "done" },
  { kind: "entry", status: "open", collection: "posts" },
  {
    kind: "singles",
    status: "open",
    singles: SINGLES.map((slug, index) => ({ slug, filledIn: index < 2 })),
  },
  { kind: "invite", status: "open" },
];

function dataOf(patch: Partial<SetupCardData> = {}): SetupCardData {
  return {
    setup: talliedSetup(STEPS),
    collapsed: false,
    allSet: false,
    ...patch,
  };
}

/** A known answer over `steps`, counted as the host counts it. */
function stepsOf(steps: SetupStep[]): Partial<SetupCardData> {
  return { setup: talliedSetup(steps) };
}

const retry = vi.fn();

// The dashboard's answers asked for again in place, by the batch's own query.
const invalidate = vi.spyOn(QueryClient.prototype, "invalidateQueries");
/** How many times the card asked the dashboard's answers again in place. */
const readInPlace = () =>
  invalidate.mock.calls.filter(
    ([filters]) =>
      JSON.stringify(filters?.queryKey) === JSON.stringify(WIDGET_QUERIES_KEY)
  ).length;

/** The card as the dashboard draws it, for `render` or a `rerender` with new data, at `w` columns. */
function tree(data: SetupCardData, w = 6) {
  return inFrame(
    <SetupCard
      widgetId="core/setup"
      placementId="core/setup"
      settings={{}}
      size={{ w, h: 4, tier: w >= 8 ? "large" : "medium" }}
      data={data}
      refreshing={false}
      retry={retry}
    />,
    "Set up your project"
  );
}

function draw(data: SetupCardData, w?: number) {
  return render(tree(data, w));
}

/** "N of M done", as the frame's header draws it beside the title. */
const headerCount = () => screen.getByTestId("widget-card-title-count");

/** The header's count as seen: "N of M done", and "· K skipped" after it where any is. */
const countSaid = () =>
  [
    headerCount().textContent,
    screen.queryByTestId("widget-card-title-count-action")?.textContent ?? "",
  ]
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

/** The lines, in order, by the step each draws. */
const lines = () =>
  screen
    .getAllByRole("listitem")
    .filter(item => item.hasAttribute("data-setup-step"));

/** The line of `kind`. */
const lineOf = (kind: SetupStep["kind"]) =>
  lines().find(line => line.dataset.setupStep === kind)!;

/** A line's hint, under its name. */
const hintOf = (kind: SetupStep["kind"]) =>
  lineOf(kind).querySelector("[data-checklist-hint]")!.textContent;

/** A line's mark. */
const markOf = (kind: SetupStep["kind"]) =>
  lineOf(kind).querySelector<HTMLElement>("[data-checklist-mark]")!;

beforeEach(() => {
  put.mockReset();
  put.mockResolvedValue({});
  retry.mockClear();
  probe.answer = { available: true };
  invalidate.mockClear();
});

describe("the setup card's checklist", () => {
  it("draws N of M done in the header, a bar, then one line per step in order", () => {
    draw(dataOf());
    expect(headerCount()).toHaveTextContent("1 of 5 done");
    // Read with the title, as the card's name.
    expect(
      screen.getByRole("region", { name: /Set up your project/ })
    ).toHaveAccessibleName("Set up your project, 1 of 5 done");
    const bar = document.querySelector<HTMLElement>(
      "[data-checklist-progress]"
    )!;
    expect(bar.firstElementChild).toHaveStyle({ width: "20%" });
    // Drawn in the success status's solid colour, its own thin shape.
    expect(bar.firstElementChild).toHaveClass("bg-success-solid");
    expect(bar).toHaveClass("h-1");
    expect(screen.getByRole("list", { name: "Setup steps" })).toBeVisible();
    expect(lines().map(line => line.dataset.setupStep)).toEqual([
      "sample",
      "collection",
      "entry",
      "singles",
      "invite",
    ]);
  });

  it("draws a tick once a step is done, a dashed circle once skipped and an empty circle while open", () => {
    draw(
      dataOf(
        stepsOf([
          { kind: "collection", status: "done" },
          { kind: "entry", status: "open", collection: "posts" },
          { kind: "invite", status: "skipped" },
        ])
      )
    );
    expect(markOf("collection").querySelector("svg")).not.toBeNull();
    expect(markOf("collection")).toHaveClass(
      "bg-success-solid",
      "border-success-solid"
    );
    expect(markOf("invite")).toHaveClass("border-dashed");
    expect(markOf("invite").querySelector("svg")).toBeNull();
    expect(markOf("entry")).not.toHaveClass("border-dashed");
    expect(markOf("entry").querySelector("svg")).toBeNull();
    // Done and skipped say so under the name; an open step says what it asks.
    expect(hintOf("collection")).toBe("Done");
    expect(hintOf("invite")).toBe("Skipped");
    expect(hintOf("entry")).toBe("Write something to publish");
    // Each status in words too, which the mark only shows.
    expect(lineOf("collection")).toHaveTextContent(
      "Create a collection — done"
    );
    expect(lineOf("invite")).toHaveTextContent("Invite your team — skipped");
    expect(lineOf("entry")).toHaveTextContent(
      "Add your first entry — still to do"
    );
    // No step numbers.
    for (const line of lines()) {
      expect(line.querySelector("[data-checklist-mark]")).toHaveTextContent("");
    }
  });

  it("draws each open step's hint and buttons, Skip beside each", async () => {
    draw(dataOf());
    const sample = lineOf("sample");
    expect(
      await within(sample).findByRole("button", { name: "Add samples" })
    ).toBeVisible();
    expect(hintOf("sample")).toBe("A few example pages and posts");
    expect(
      within(sample).getByRole("button", { name: "Skip: Add sample content" })
    ).toBeVisible();
    expect(
      within(lineOf("entry")).getByRole("link", {
        name: "Add entry: Add your first entry",
      })
    ).toBeVisible();
    expect(hintOf("singles")).toBe("2 of 5 filled in");
    expect(
      within(lineOf("singles"))
        .getAllByRole("button")
        .map(button => button.getAttribute("aria-label"))
    ).toEqual(["Show: Fill in your Singles", "Skip: Fill in your Singles"]);
    expect(hintOf("invite")).toBe("Optional");
    expect(
      within(lineOf("invite")).getByRole("link", {
        name: "Invite: Invite your team",
      })
    ).toHaveAttribute("href", "/admin/users/create");
    expect(
      within(lineOf("invite")).getByRole("button", {
        name: "Skip: Invite your team",
      })
    ).toBeVisible();
    // A step done has nothing to press.
    expect(within(lineOf("collection")).queryAllByRole("button")).toEqual([]);
    expect(within(lineOf("collection")).queryAllByRole("link")).toEqual([]);
  });

  it("draws buttons, never underlined links, and no tinted backgrounds", async () => {
    draw(dataOf());
    await within(lineOf("sample")).findByRole("button", {
      name: "Add samples",
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Show: Fill in your Singles" })
    );
    const card = screen.getByTestId("setup-card");
    for (const element of card.querySelectorAll("*")) {
      const classes = element.getAttribute("class") ?? "";
      expect(classes).not.toMatch(/(^|\s)underline(\s|$)|decoration-/);
      // A tinted shade: a status colour at an alpha, or a pale step of one.
      expect(classes).not.toMatch(
        /bg-(success|warning|danger|info|destructive)(-\d{2,3}|\/\d+)/
      );
    }
    // Every action is a 28 px button, a link drawn as one where it leads somewhere.
    for (const control of [
      ...within(card).getAllByRole("button"),
      ...within(card).getAllByRole("link"),
    ]) {
      expect(control).toHaveClass("h-7");
    }
  });

  it("draws no heading of its own: the frame's title is the card's one", () => {
    draw(dataOf());
    expect(screen.getAllByRole("heading")).toHaveLength(1);
  });

  it("lists the Singles inside their line on Show, each with its state and a Fill in button, and Hide closes it", () => {
    draw(dataOf());
    const show = screen.getByRole("button", {
      name: "Show: Fill in your Singles",
    });
    expect(show).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(show);
    expect(show).toHaveAttribute("aria-expanded", "true");
    expect(show).toHaveTextContent("Hide");
    expect(show).toHaveAccessibleName("Hide: Fill in your Singles");
    const list = screen.getByRole("list", {
      name: "Your Singles, 2 of 5 filled in",
    });
    expect(lineOf("singles")).toContainElement(list);
    expect(list).toHaveClass("grid-cols-[minmax(0,1fr)]");
    const home = list.querySelector<HTMLElement>('[data-setup-single="home"]')!;
    expect(home).toHaveTextContent("Home pageFilled in");
    expect(within(home).queryByRole("link")).toBeNull();
    const footer = list.querySelector<HTMLElement>(
      '[data-setup-single="footer"]'
    )!;
    expect(footer).toHaveTextContent("Not filled in yet");
    const fill = within(footer).getByRole("link", { name: "Fill in: footer" });
    expect(fill).toHaveAttribute(
      "href",
      "/admin/singles/footer/builder?field=layout"
    );
    expect(fill).toHaveClass("h-7", "border-control-border");
    fireEvent.click(show);
    expect(screen.queryByRole("list", { name: /Your Singles/ })).toBeNull();
  });

  it("links Add your first entry to a new entry of the first creatable collection, not the collections index", () => {
    draw(dataOf());
    expect(
      screen.getByRole("link", { name: "Add entry: Add your first entry" })
    ).toHaveAttribute("href", "/admin/collections/posts/create");
  });

  it("offers Skip on every open step, and writes the skip", async () => {
    draw(dataOf());
    // Sample content's Skip comes with its offer, once the project's route answered.
    await screen.findByRole("button", { name: "Add samples" });
    const skips = screen.getAllByRole("button", { name: /^Skip/ });
    expect(skips.map(button => button.getAttribute("aria-label"))).toEqual([
      "Skip: Add sample content",
      "Skip: Add your first entry",
      "Skip: Fill in your Singles",
      "Skip: Invite your team",
    ]);
    fireEvent.click(skips[3]!);
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/dashboard/setup", {
        skip: { kind: "invite", skipped: true },
      })
    );
    // The card asks for its data again, which the skip changed.
    await waitFor(() => expect(retry).toHaveBeenCalled());
  });

  it("offers Restore on a skipped step, which leaves the total", async () => {
    const steps: SetupStep[] = [
      { kind: "collection", status: "done" },
      { kind: "invite", status: "skipped" },
      { kind: "entry", status: "open", collection: "posts" },
    ];
    draw(dataOf({ setup: talliedSetup(steps) }));
    expect(countSaid()).toBe("1 of 2 done · 1 skipped");
    fireEvent.click(
      screen.getByRole("button", { name: "Restore: Invite your team" })
    );
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/dashboard/setup", {
        skip: { kind: "invite", skipped: false },
      })
    );
  });

  it("keeps sample content's line once it is answered, saying Loaded once loaded", () => {
    draw(
      dataOf(
        stepsOf([
          { kind: "sample", status: "done", answer: "loaded" },
          { kind: "collection", status: "done" },
          { kind: "entry", status: "open", collection: "posts" },
        ])
      )
    );
    expect(lines().map(line => line.dataset.setupStep)).toEqual([
      "sample",
      "collection",
      "entry",
    ]);
    expect(hintOf("sample")).toBe("Loaded");
    expect(headerCount()).toHaveTextContent("2 of 3 done");
  });

  it("offers no collapse or dismiss of its own, and draws its steps whatever an earlier collapse stored", () => {
    draw(dataOf({ collapsed: true }));
    expect(screen.getByRole("list", { name: "Setup steps" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Collapse setup/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Expand setup/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Dismiss setup/ })).toBeNull();
    expect(
      within(screen.getByTestId("widget-card-header")).queryAllByRole("button")
        .length
    ).toBe(0);
  });

  it("draws the same checklist at 50%, 66%, 75% and 100%, its buttons wrapping under the name, never scrolling sideways", () => {
    for (const w of [6, 8, 9, 12]) {
      const { unmount } = draw(dataOf(), w);
      expect(lines()).toHaveLength(5);
      for (const line of lines()) {
        // The name takes what is left and the buttons wrap under it where both do not fit.
        expect(line).toHaveClass("flex", "flex-wrap");
        expect(line.querySelector("[data-checklist-actions]")).toHaveClass(
          "ml-auto",
          "flex-wrap"
        );
      }
      // The card, its list and the Singles' list are one column no wider than the card, so a long
      // name is cut short rather than widening the column past the card's edge.
      expect(screen.getByTestId("setup-card")).toHaveClass(
        "grid-cols-[minmax(0,1fr)]"
      );
      expect(screen.getByRole("list", { name: "Setup steps" })).toHaveClass(
        "grid-cols-[minmax(0,1fr)]"
      );
      // Nothing in the card scrolls.
      for (const element of screen
        .getByTestId("setup-card")
        .querySelectorAll("*")) {
        expect(element.getAttribute("class") ?? "").not.toMatch(
          /overflow-(x-)?(auto|scroll)/
        );
      }
      unmount();
    }
  });

  it("says when a change could not be saved", async () => {
    put.mockRejectedValue(new Error("network"));
    draw(dataOf());
    fireEvent.click(
      screen.getByRole("button", { name: "Skip: Invite your team" })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "could not be saved"
    );
  });

  it("says You're all set once every step is done, with Hide setup, which hides it", async () => {
    draw(
      dataOf({
        allSet: true,
        setup: talliedSetup([{ kind: "collection", status: "done" }]),
      })
    );
    const allSet = screen.getByTestId("setup-all-set");
    expect(allSet).toHaveTextContent("You're all set");
    expect(allSet).toHaveTextContent("1 done");
    expect(screen.queryByRole("list", { name: "Setup steps" })).toBeNull();
    fireEvent.click(within(allSet).getByRole("button", { name: "Hide setup" }));
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/dashboard/setup", { dismissed: true })
    );
  });

  it("says it could not check setup, with Retry, and shows no step open", () => {
    draw(dataOf({ setup: { known: false } }));
    expect(
      screen.getByText("We couldn't check your setup just now.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Setup steps" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(retry).toHaveBeenCalled();
  });

  it("says You're all set over the steps it draws, and asks the host to record it with what the route said", async () => {
    // No sample route for this reader, and Invite skipped: one line drawn, done.
    probe.answer = { available: false };
    const steps: SetupStep[] = [
      { kind: "sample", status: "open" },
      { kind: "invite", status: "skipped" },
    ];
    let land: (answer: unknown) => void = () => undefined;
    put.mockReturnValueOnce(
      new Promise(resolve => {
        land = resolve;
      })
    );
    draw(dataOf({ setup: talliedSetup(steps) }));
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/dashboard/setup", {
        retire: { sampleRefused: true },
      })
    );
    // Not before the host has recorded it: until then the one line is drawn, done.
    expect(screen.queryByTestId("setup-all-set")).toBeNull();
    expect(countSaid()).toBe("0 of 0 done · 1 skipped");
    act(() => land({}));
    expect(await screen.findByTestId("setup-all-set")).toHaveTextContent(
      "You're all set"
    );
    expect(put).toHaveBeenCalledTimes(1);
  });

  it("moves focus to You're all set once the host records it, after the skip that finished setup", async () => {
    // No sample route: skipping Invite finishes what the card draws, and You're all set is drawn
    // only once the host has recorded it. The skip's focus waits for it rather than being lost.
    probe.answer = { available: false };
    const steps: SetupStep[] = [
      { kind: "sample", status: "open" },
      { kind: "invite", status: "open" },
    ];
    let land: (answer: unknown) => void = () => undefined;
    put.mockImplementation((_path: string, change: Record<string, unknown>) =>
      "retire" in change
        ? new Promise(resolve => {
            land = resolve;
          })
        : Promise.resolve({})
    );
    const { rerender } = draw(dataOf({ setup: talliedSetup(steps) }));
    fireEvent.click(
      screen.getByRole("button", { name: "Skip: Invite your team" })
    );
    await waitFor(() => expect(retry).toHaveBeenCalled());
    rerender(
      tree(
        dataOf({ setup: talliedSetup(withStatus(steps, "invite", "skipped")) })
      )
    );
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/dashboard/setup", {
        retire: { sampleRefused: true },
      })
    );
    expect(screen.queryByTestId("setup-all-set")).toBeNull();
    act(() => land({}));
    await screen.findByTestId("setup-all-set");
    await waitFor(() =>
      expect(document.activeElement).toHaveAttribute("data-setup-all-set-title")
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Invite your team skipped."
    );
  });

  it("draws the steps again, and never says it will not show again, when the host refuses the retirement", async () => {
    // The host finds a step open as it sees the site now (409): nothing recorded.
    put.mockRejectedValueOnce(
      Object.assign(new Error("Setup is not all set: a step is still open."), {
        status: 409,
        code: "CONFLICT",
      })
    );
    probe.answer = { available: false };
    const steps: SetupStep[] = [
      { kind: "sample", status: "open" },
      { kind: "invite", status: "skipped" },
    ];
    const data = dataOf({ setup: talliedSetup(steps) });
    const { rerender } = draw(data);
    // The dashboard's answers are read again, once, in place (never the host's Retry, which
    // would unmount the card), to draw the steps as the host has them.
    await waitFor(() => expect(readInPlace()).toBe(1));
    expect(retry).not.toHaveBeenCalled();
    expect(screen.queryByTestId("setup-all-set")).toBeNull();
    expect(screen.queryByText(/won't show again/)).toBeNull();
    expect(
      screen.getByRole("list", { name: "Setup steps" })
    ).toBeInTheDocument();
    // A refusal is never asked again over the same answer, however often it is drawn.
    rerender(tree(data));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(put).toHaveBeenCalledTimes(1);
  });

  it("says nothing failed when the host refuses the card's own retirement: the header keeps its progress", async () => {
    put.mockRejectedValueOnce(
      Object.assign(new Error("Setup is not all set: a step is still open."), {
        status: 409,
        code: "CONFLICT",
      })
    );
    probe.answer = { available: false };
    const steps: SetupStep[] = [
      { kind: "sample", status: "open" },
      { kind: "invite", status: "skipped" },
    ];
    draw(dataOf({ setup: talliedSetup(steps) }));
    await waitFor(() => expect(readInPlace()).toBe(1));
    // Nothing the reader changed failed: the count stays, and nothing is announced.
    expect(countSaid()).toBe("0 of 0 done · 1 skipped");
    expect(headerCount()).not.toHaveTextContent("could not be saved");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks once over a refusal the host keeps giving, however often the same steps are read again", async () => {
    // The host refuses every time: no preferences table, or a write it cannot record.
    const refusal = () =>
      Object.assign(new Error("Setup is not all set: a step is still open."), {
        status: 409,
        code: "CONFLICT",
      });
    put.mockImplementation(() => Promise.reject(refusal()));
    probe.answer = { available: false };
    const steps = (): SetupStep[] => [
      { kind: "sample", status: "open" },
      { kind: "invite", status: "skipped" },
    ];
    const answer = () => dataOf({ setup: talliedSetup(steps()) });
    const { rerender } = draw(answer());
    await waitFor(() => expect(readInPlace()).toBe(1));
    expect(retry).not.toHaveBeenCalled();
    // Each read hands a new object with the same steps: never a second request.
    for (let read = 0; read < 4; read += 1) {
      rerender(tree(answer()));
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    expect(put).toHaveBeenCalledTimes(1);
    expect(readInPlace()).toBe(1);
  });

  it("asks once more after a refusal when a new answer is all done, finished elsewhere before the read", async () => {
    put.mockRejectedValueOnce(
      Object.assign(new Error("Setup is not all set: a step is still open."), {
        status: 409,
        code: "CONFLICT",
      })
    );
    probe.answer = { available: false };
    const asked: SetupStep[] = [
      { kind: "sample", status: "open" },
      { kind: "invite", status: "skipped" },
    ];
    const data = dataOf({
      setup: talliedSetup(asked),
    });
    const { rerender } = draw(data);
    await waitFor(() => expect(readInPlace()).toBe(1));
    expect(retry).not.toHaveBeenCalled();
    expect(put).toHaveBeenCalledTimes(1);
    // The read the refusal asked for answers all done again: Invite was finished on another
    // device meanwhile, so the card never draws a step open in between.
    rerender(
      tree(
        dataOf({
          setup: talliedSetup([
            { kind: "sample", status: "open" },
            { kind: "invite", status: "done" },
          ]),
        })
      )
    );
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    expect(put).toHaveBeenLastCalledWith("/dashboard/setup", {
      retire: { sampleRefused: true },
    });
  });

  it("asks again after a refusal once the steps read again had one open and it is then done", async () => {
    // The host finds a step open (409), and the card's next read agrees: Invite is open.
    put.mockRejectedValueOnce(
      Object.assign(new Error("Setup is not all set: a step is still open."), {
        status: 409,
        code: "CONFLICT",
      })
    );
    probe.answer = { available: false };
    const done: SetupStep[] = [
      { kind: "sample", status: "open" },
      { kind: "invite", status: "skipped" },
    ];
    const { rerender } = draw(dataOf({ setup: talliedSetup(done) }));
    await waitFor(() => expect(readInPlace()).toBe(1));
    expect(retry).not.toHaveBeenCalled();
    expect(put).toHaveBeenCalledTimes(1);
    rerender(
      tree(
        dataOf({
          setup: talliedSetup([
            { kind: "sample", status: "open" },
            { kind: "invite", status: "open" },
          ]),
        })
      )
    );
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(put).toHaveBeenCalledTimes(1);
    // The reader skips Invite on this card: every step drawn is done again, so it asks again.
    rerender(tree(dataOf({ setup: talliedSetup(done) })));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    expect(put).toHaveBeenLastCalledWith("/dashboard/setup", {
      retire: { sampleRefused: true },
    });
  });

  it("asks no retirement while a step it draws is open", () => {
    // The must-differ half: the same steps where the route offers the load.
    const steps: SetupStep[] = [
      { kind: "sample", status: "open" },
      { kind: "invite", status: "skipped" },
    ];
    draw(dataOf({ setup: talliedSetup(steps) }));
    expect(screen.queryByTestId("setup-all-set")).toBeNull();
    expect(countSaid()).toBe("0 of 1 done · 1 skipped");
    expect(put).not.toHaveBeenCalled();
  });

  it("asks the host again to record all set after a failed write, on the card's next read, never in a loop", async () => {
    put.mockRejectedValueOnce(new Error("network"));
    probe.answer = { available: false };
    const steps: SetupStep[] = [
      { kind: "sample", status: "open" },
      { kind: "invite", status: "skipped" },
    ];
    const data = dataOf({ setup: talliedSetup(steps) });
    const { rerender } = draw(data);
    const retire = { retire: { sampleRefused: true } };
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/dashboard/setup", retire)
    );
    // The failure lands, and the header says so.
    await waitFor(() =>
      expect(headerCount()).toHaveTextContent("could not be saved")
    );
    // Drawn again from the same answer: not asked again.
    rerender(tree(data));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(put).toHaveBeenCalledTimes(1);
    // The card's data read again, on a load or a refocus: asked again, and it lands.
    rerender(tree({ ...data }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    expect(put).toHaveBeenLastCalledWith("/dashboard/setup", retire);
    // Landed: a later read asks nothing more.
    rerender(tree({ ...data }));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(put).toHaveBeenCalledTimes(2);
  });
});

/** The six first steps of a new Website site, as the host answers them, before any content. */
const FIRST_SIX: SetupStep[] = [
  { kind: "account", status: "done" },
  { kind: "email", status: "open" },
  { kind: "storage", status: "open", storage: "Vercel Blob" },
  { kind: "sample", status: "open" },
  { kind: "style", status: "open", later: true },
  { kind: "invite", status: "open" },
];

/** A fresh Website site: the six, then the content steps, its collections already in its code. */
const FRESH_WEBSITE: SetupStep[] = [
  ...FIRST_SIX,
  { kind: "collection", status: "done" },
  { kind: "entry", status: "open", collection: "posts" },
  {
    kind: "singles",
    status: "open",
    singles: [
      { slug: "home", filledIn: false },
      { slug: "about", filledIn: false },
    ],
  },
];

/** The same site once sample content loaded: its content steps ticked from data. */
const WEBSITE_AFTER_SAMPLE: SetupStep[] = [
  { kind: "account", status: "done" },
  { kind: "email", status: "open" },
  { kind: "storage", status: "open", storage: "Vercel Blob" },
  { kind: "sample", status: "done", answer: "loaded" },
  { kind: "style", status: "open", later: true },
  { kind: "invite", status: "open" },
  { kind: "collection", status: "done" },
  { kind: "entry", status: "done" },
  {
    kind: "singles",
    status: "done",
    singles: [
      { slug: "home", filledIn: true },
      { slug: "about", filledIn: true },
    ],
  },
];

/** A Blank site: no sample content (no Page Builder), no collection yet, and no Single. */
const BLANK: SetupStep[] = [
  { kind: "account", status: "done" },
  { kind: "email", status: "open" },
  { kind: "style", status: "open", later: true },
  { kind: "invite", status: "open" },
  { kind: "collection", status: "open" },
];

const kindsDrawn = () => lines().map(line => line.dataset.setupStep);
const statusOf = (kind: SetupStep["kind"]) =>
  lineOf(kind).getAttribute("data-status");

describe("the checklist's six first steps, then the content steps", () => {
  it("draws a fresh Website site's nine steps in order, ticking the account and the collection from data", () => {
    draw(dataOf(stepsOf(FRESH_WEBSITE)));
    expect(kindsDrawn()).toEqual([
      "account",
      "email",
      "storage",
      "sample",
      "style",
      "invite",
      "collection",
      "entry",
      "singles",
    ]);
    expect(statusOf("account")).toBe("done");
    expect(statusOf("collection")).toBe("done");
    for (const kind of [
      "email",
      "storage",
      "sample",
      "invite",
      "entry",
      "singles",
    ] as const) {
      expect(statusOf(kind)).toBe("open");
    }
    // Eight counted, "Pick a style" left out; two done.
    expect(headerCount()).toHaveTextContent("2 of 8 done");
  });

  it("ticks the content steps on a Website site after sample content", () => {
    draw(dataOf(stepsOf(WEBSITE_AFTER_SAMPLE)));
    expect(kindsDrawn()).toEqual([
      "account",
      "email",
      "storage",
      "sample",
      "style",
      "invite",
      "collection",
      "entry",
      "singles",
    ]);
    for (const kind of [
      "account",
      "sample",
      "collection",
      "entry",
      "singles",
    ] as const) {
      expect(statusOf(kind)).toBe("done");
    }
    expect(hintOf("sample")).toBe("Loaded");
    expect(headerCount()).toHaveTextContent("5 of 8 done");
  });

  it("draws a Blank site with no sample content, and its content steps open", () => {
    draw(dataOf(stepsOf(BLANK)));
    expect(kindsDrawn()).toEqual([
      "account",
      "email",
      "style",
      "invite",
      "collection",
    ]);
    expect(statusOf("collection")).toBe("open");
    expect(headerCount()).toHaveTextContent("1 of 4 done");
  });

  it("draws the admin account as done, with no Skip", () => {
    draw(dataOf(stepsOf(FRESH_WEBSITE)));
    expect(
      within(lineOf("account")).getByText("Create your admin account")
    ).toBeVisible();
    expect(hintOf("account")).toBe("Done");
    expect(within(lineOf("account")).queryAllByRole("button")).toEqual([]);
  });

  it("calls the invite Invite your team", () => {
    draw(dataOf(stepsOf(FRESH_WEBSITE)));
    expect(
      within(lineOf("invite")).getByText("Invite your team")
    ).toBeVisible();
    expect(
      within(lineOf("invite")).getByRole("link", {
        name: "Invite: Invite your team",
      })
    ).toHaveAttribute("href", "/admin/users/create");
  });

  it("offers Set up email with its hint and a button to Settings › Email's provider setup", () => {
    draw(dataOf(stepsOf(FRESH_WEBSITE)));
    expect(hintOf("email")).toBe("Settings → Email, with a test send");
    expect(
      within(lineOf("email")).getByRole("link", {
        name: "Open email settings: Set up email",
      })
    ).toHaveAttribute("href", "/admin/settings/email/sending");
  });

  it("names why an installed plugin needs email, in the plugin's own words", () => {
    draw(
      dataOf(
        stepsOf([
          { kind: "account", status: "done" },
          { kind: "email", status: "open", neededBy: ["your forms need it"] },
        ])
      )
    );
    expect(hintOf("email")).toBe(
      "Settings → Email, with a test send (your forms need it)"
    );
  });

  it("shows Pick a style with Later in place of a button, and leaves it out of the count", () => {
    draw(
      dataOf(
        stepsOf([
          { kind: "account", status: "done" },
          { kind: "style", status: "open", later: true },
        ])
      )
    );
    expect(hintOf("style")).toBe("Comes with the style presets");
    expect(within(lineOf("style")).getByText("Later")).toBeVisible();
    expect(within(lineOf("style")).queryAllByRole("link")).toEqual([]);
    expect(
      within(lineOf("style"))
        .getAllByRole("button")
        .map(button => button.getAttribute("aria-label"))
    ).toEqual(["Skip: Pick a style"]);
    // The account alone is counted.
    expect(headerCount()).toHaveTextContent("1 of 1 done");
  });
});

describe("skipping and restoring every step but the account", () => {
  it.each([
    ["email", "Set up email"],
    ["storage", "Check image storage"],
    ["sample", "Add sample content"],
    ["style", "Pick a style"],
    ["invite", "Invite your team"],
    ["entry", "Add your first entry"],
    ["singles", "Fill in your Singles"],
  ] as const)("skips %s, and restores it once skipped", async (kind, label) => {
    const { unmount } = draw(dataOf(stepsOf(FRESH_WEBSITE)));
    fireEvent.click(
      await within(lineOf(kind)).findByRole("button", {
        name: `Skip: ${label}`,
      })
    );
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/dashboard/setup", {
        skip: { kind, skipped: true },
      })
    );
    unmount();
    draw(
      dataOf(
        stepsOf(
          FRESH_WEBSITE.map(step =>
            step.kind === kind ? { ...step, status: "skipped" as const } : step
          )
        )
      )
    );
    fireEvent.click(
      within(lineOf(kind)).getByRole("button", { name: `Restore: ${label}` })
    );
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/dashboard/setup", {
        skip: { kind, skipped: false },
      })
    );
  });

  it("skips the collection step where it is open, on a Blank site", async () => {
    draw(dataOf(stepsOf(BLANK)));
    fireEvent.click(
      within(lineOf("collection")).getByRole("button", {
        name: "Skip: Create a collection",
      })
    );
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/dashboard/setup", {
        skip: { kind: "collection", skipped: true },
      })
    );
  });

  it("moves focus after a Skip to the next open step's own button, never another Skip", async () => {
    const { rerender } = draw(dataOf(stepsOf(FRESH_WEBSITE)));
    fireEvent.click(
      within(lineOf("email")).getByRole("button", {
        name: "Skip: Set up email",
      })
    );
    await waitFor(() => expect(retry).toHaveBeenCalled());
    // The card is drawn again from its data, the step now skipped.
    rerender(
      tree(
        dataOf(
          stepsOf(
            FRESH_WEBSITE.map(step =>
              step.kind === "email"
                ? { ...step, status: "skipped" as const }
                : step
            )
          )
        )
      )
    );
    await waitFor(() =>
      expect(document.activeElement).toHaveAccessibleName(
        "Check: Check image storage"
      )
    );
  });

  it("moves focus after the last Skip to You're all set", async () => {
    const last = WEBSITE_AFTER_SAMPLE.map(step =>
      step.status === "open" && step.kind !== "invite" && step.kind !== "style"
        ? { ...step, status: "skipped" as const }
        : step
    );
    const { rerender } = draw(dataOf(stepsOf(last)));
    fireEvent.click(
      within(lineOf("invite")).getByRole("button", {
        name: "Skip: Invite your team",
      })
    );
    await waitFor(() => expect(retry).toHaveBeenCalled());
    rerender(
      tree(
        dataOf({
          ...stepsOf(
            last.map(step =>
              step.kind === "invite"
                ? { ...step, status: "skipped" as const }
                : step
            )
          ),
          allSet: true,
        })
      )
    );
    await waitFor(() =>
      expect(document.activeElement).toHaveTextContent("You're all set")
    );
  });
});

describe("the count, with skipped steps", () => {
  it("leaves a skipped step out of the total, and says how many are skipped only when any is", () => {
    const { unmount } = draw(dataOf(stepsOf(FRESH_WEBSITE)));
    expect(headerCount()).toHaveTextContent(/^2 of 8 done$/);
    unmount();

    const { unmount: again } = draw(
      dataOf(
        stepsOf(
          FRESH_WEBSITE.map(step =>
            step.kind === "invite"
              ? { ...step, status: "skipped" as const }
              : step
          )
        )
      )
    );
    expect(countSaid()).toBe("2 of 7 done · 1 skipped");
    again();

    // Every counted step but the account skipped: all set, as the host says.
    draw(
      dataOf(
        stepsOf(
          FRESH_WEBSITE.map(step =>
            step.status === "open" && step.kind !== "style"
              ? { ...step, status: "skipped" as const }
              : step
          )
        )
      )
    );
    expect(countSaid()).toBe("2 of 2 done · 6 skipped");
  });

  it("says You're all set with how many were done and skipped, keeps each skipped step below it, and restores one", async () => {
    const steps = WEBSITE_AFTER_SAMPLE.map(step =>
      step.kind === "email" || step.kind === "invite" || step.kind === "storage"
        ? { ...step, status: "skipped" as const }
        : step
    );
    draw(dataOf({ ...stepsOf(steps), allSet: true }));
    const allSet = screen.getByTestId("setup-all-set");
    expect(allSet).toHaveTextContent("You're all set");
    expect(allSet).toHaveTextContent("5 done, 3 skipped");
    const skipped = screen.getByRole("list", { name: "Skipped steps" });
    expect(
      within(skipped)
        .getAllByRole("listitem")
        .map(item => item.getAttribute("data-setup-step"))
    ).toEqual(["email", "storage", "invite"]);
    fireEvent.click(
      within(skipped).getByRole("button", { name: "Restore: Set up email" })
    );
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/dashboard/setup", {
        skip: { kind: "email", skipped: false },
      })
    );
    // The restored step comes back on the card's next read.
    await waitFor(() => expect(retry).toHaveBeenCalled());
  });

  it("says only how many were done when nothing was skipped", () => {
    draw(
      dataOf({
        ...stepsOf(WEBSITE_AFTER_SAMPLE.filter(step => step.status === "done")),
        allSet: true,
      })
    );
    const allSet = screen.getByTestId("setup-all-set");
    expect(allSet).toHaveTextContent("5 done");
    expect(allSet).not.toHaveTextContent("skipped");
    expect(screen.queryByRole("list", { name: "Skipped steps" })).toBeNull();
  });
});

/** The steps with `kind` now `status`, as the card's next read answers them. */
const withStatus = (
  steps: SetupStep[],
  kind: SetupStep["kind"],
  status: "open" | "skipped"
): SetupStep[] =>
  steps.map(step => (step.kind === kind ? { ...step, status } : step));

describe("after a skip or a restore", () => {
  it("draws · K skipped in the header as a button to the first skipped step's Restore", () => {
    draw(dataOf(stepsOf(withStatus(FRESH_WEBSITE, "invite", "skipped"))));
    const jump = screen.getByRole("button", { name: "1 skipped" });
    fireEvent.click(jump);
    expect(document.activeElement).toHaveAccessibleName(
      "Restore: Invite your team"
    );
  });

  it("draws no button in the header while nothing is skipped", () => {
    draw(dataOf(stepsOf(FRESH_WEBSITE)));
    expect(screen.queryByTestId("widget-card-title-count-action")).toBeNull();
  });

  it("says the skip and the next step, and moves focus to the next step's own button", async () => {
    const { rerender } = draw(dataOf(stepsOf(FRESH_WEBSITE)));
    fireEvent.click(
      within(lineOf("email")).getByRole("button", {
        name: "Skip: Set up email",
      })
    );
    await waitFor(() => expect(retry).toHaveBeenCalled());
    rerender(
      tree(dataOf(stepsOf(withStatus(FRESH_WEBSITE, "email", "skipped"))))
    );
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Set up email skipped. Next: Check image storage."
      )
    );
  });

  it("says a skip whose step the next read no longer has, without inventing the step", async () => {
    // The Singles skip landed, then the site's last Single went: the step is gone from the read.
    // It is still named by its words, and the card neither throws nor loses its live region.
    const { rerender } = draw(dataOf(stepsOf(FRESH_WEBSITE)));
    fireEvent.click(
      within(lineOf("singles")).getByRole("button", {
        name: "Skip: Fill in your Singles",
      })
    );
    await waitFor(() => expect(retry).toHaveBeenCalled());
    rerender(
      tree(
        dataOf(stepsOf(FRESH_WEBSITE.filter(step => step.kind !== "singles")))
      )
    );
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        /^Fill in your Singles skipped\./
      )
    );
  });

  it("says a restore whose step the next read no longer has, moves focus on, and forgets it", async () => {
    // The Singles restore landed, then the site's last Single went: the step is gone from the
    // read. The restore is still said, focus leaves the vanished Restore for a step still drawn,
    // and the change is spent: the step coming back later moves nothing.
    const skipped = withStatus(FRESH_WEBSITE, "singles", "skipped");
    const { rerender } = draw(dataOf(stepsOf(skipped)));
    fireEvent.click(
      within(lineOf("singles")).getByRole("button", {
        name: "Restore: Fill in your Singles",
      })
    );
    await waitFor(() => expect(retry).toHaveBeenCalled());
    rerender(
      tree(
        dataOf(stepsOf(FRESH_WEBSITE.filter(step => step.kind !== "singles")))
      )
    );
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Fill in your Singles restored."
      )
    );
    const moved = document.activeElement;
    expect(moved).not.toBe(document.body);
    expect(moved?.closest("[data-setup-step]")).not.toBeNull();

    rerender(tree(dataOf(stepsOf(FRESH_WEBSITE))));
    await waitFor(() => expect(lineOf("singles")).toBeInTheDocument());
    expect(document.activeElement).toBe(moved);
  });

  it("moves focus after a Restore to the restored step's own button, and says so", async () => {
    const skipped = withStatus(FRESH_WEBSITE, "invite", "skipped");
    const { rerender } = draw(dataOf(stepsOf(skipped)));
    fireEvent.click(
      within(lineOf("invite")).getByRole("button", {
        name: "Restore: Invite your team",
      })
    );
    await waitFor(() => expect(retry).toHaveBeenCalled());
    rerender(tree(dataOf(stepsOf(FRESH_WEBSITE))));
    await waitFor(() =>
      expect(document.activeElement).toHaveAccessibleName(
        "Invite: Invite your team"
      )
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Invite your team restored."
    );
  });

  it("moves focus to the restored step once a Restore from You're all set draws the steps again", async () => {
    const steps = withStatus(WEBSITE_AFTER_SAMPLE, "email", "skipped").map(
      step =>
        step.status === "open" && step.kind !== "style"
          ? { ...step, status: "skipped" as const }
          : step
    );
    const { rerender } = draw(dataOf({ ...stepsOf(steps), allSet: true }));
    fireEvent.click(
      within(screen.getByRole("list", { name: "Skipped steps" })).getByRole(
        "button",
        { name: "Restore: Set up email" }
      )
    );
    await waitFor(() => expect(retry).toHaveBeenCalled());
    rerender(tree(dataOf(stepsOf(withStatus(steps, "email", "open")))));
    await waitFor(() =>
      expect(document.activeElement).toHaveAccessibleName(
        "Open email settings: Set up email"
      )
    );
    expect(lineOf("email").getAttribute("data-status")).toBe("open");
  });

  it("keeps Skip and Restore focusable while a write runs, and pressing again then sends nothing more", async () => {
    let land: (answer: unknown) => void = () => undefined;
    put.mockReturnValueOnce(
      new Promise(resolve => {
        land = resolve;
      })
    );
    draw(dataOf(stepsOf(FRESH_WEBSITE)));
    const skip = within(lineOf("invite")).getByRole("button", {
      name: "Skip: Invite your team",
    });
    skip.focus();
    fireEvent.click(skip);
    await waitFor(() => expect(skip).toHaveAttribute("aria-disabled", "true"));
    expect(skip).not.toBeDisabled();
    expect(document.activeElement).toBe(skip);
    fireEvent.click(skip);
    expect(put).toHaveBeenCalledTimes(1);
    await act(async () => land({}));
  });

  it("moves no focus over a skip that failed, though the steps read later show it skipped", async () => {
    put.mockRejectedValueOnce(
      Object.assign(new Error("Nope"), { status: 500, code: "INTERNAL_ERROR" })
    );
    const { rerender } = draw(dataOf(stepsOf(FRESH_WEBSITE)));
    const before = document.activeElement;
    fireEvent.click(
      within(lineOf("email")).getByRole("button", {
        name: "Skip: Set up email",
      })
    );
    await waitFor(() =>
      expect(headerCount()).toHaveTextContent(
        "That change could not be saved. Try again."
      )
    );
    // Skipped since on another device: this card shows it, and moves nothing.
    rerender(
      tree(dataOf(stepsOf(withStatus(FRESH_WEBSITE, "email", "skipped"))))
    );
    await act(async () => undefined);
    expect(document.activeElement).toBe(before);
  });

  it("keeps focus on Pick a style's Restore after it is skipped: it has no button of its own", async () => {
    const { rerender } = draw(dataOf(stepsOf(FRESH_WEBSITE)));
    fireEvent.click(
      within(lineOf("style")).getByRole("button", {
        name: "Skip: Pick a style",
      })
    );
    await waitFor(() => expect(retry).toHaveBeenCalled());
    rerender(
      tree(dataOf(stepsOf(withStatus(FRESH_WEBSITE, "style", "skipped"))))
    );
    await waitFor(() =>
      expect(document.activeElement).toHaveAccessibleName(
        "Restore: Pick a style"
      )
    );
  });

  it("lists only the counted steps skipped under You're all set: Pick a style, still Later, has no Restore there", () => {
    // Restoring a step that is not counted could not open the card again: "all set" is judged
    // over the counted steps, so the next load would record it at once.
    const steps = WEBSITE_AFTER_SAMPLE.map(step =>
      step.kind === "email" ||
      step.kind === "style" ||
      step.kind === "storage" ||
      step.kind === "invite"
        ? { ...step, status: "skipped" as const }
        : step
    );
    draw(dataOf({ ...stepsOf(steps), allSet: true }));
    expect(screen.getByTestId("setup-all-set")).toHaveTextContent(
      "5 done, 3 skipped"
    );
    const skipped = screen.getByRole("list", { name: "Skipped steps" });
    expect(
      within(skipped)
        .getAllByRole("listitem")
        .map(item => item.getAttribute("data-setup-step"))
    ).toEqual(["email", "storage", "invite"]);
    expect(
      screen.queryByRole("button", { name: "Restore: Pick a style" })
    ).toBeNull();
  });

  it("offers Skip on sample content whose answer could not be read, so setup can still finish", async () => {
    draw(
      dataOf(
        stepsOf([
          { kind: "account", status: "done" },
          { kind: "sample", status: "open", unreadable: true },
          { kind: "entry", status: "open", collection: "posts" },
        ])
      )
    );
    expect(
      await within(lineOf("sample")).findByRole("button", {
        name: "Skip: Add sample content",
      })
    ).toBeVisible();
  });
});
