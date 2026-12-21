/**
 * A press just after Save or Publish moved is judged by where it lands.
 *
 * The pair's controls change their words, and slide along, while a person is
 * about to press one. A press on the point where that same control already
 * stood was meant for it, and counts at once; one on a point that belonged to
 * Save, to another step or to nothing a moment before is ignored until the
 * control has stood still, as it can publish a page nobody meant to publish.
 *
 * jsdom draws nothing, so the buttons are laid out here as the bar lays them
 * out: from its end backwards, each as wide as its words.
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { act, createTestQueryClient } from "@admin/__tests__/utils";

import type { ReviewStepState } from "../document-actions";
import type { ContributedAction } from "../DocumentActionBar";
import {
  DocumentActionsHost,
  useDocumentActionsContext,
} from "../DocumentActionsContext";
import { DocumentSaveAndPublish } from "../DocumentSavePublish";
import type { DocumentActionBindingsInput } from "../useDocumentActionBindings";

const { can } = vi.hoisted(() => ({
  can: vi.fn((_permission: string) => true),
}));
vi.mock("@admin/hooks/useCan", () => ({
  useCan: (permission: string) => can(permission),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", async importOriginal => ({
  ...(await importOriginal<object>()),
  // Every answer is in hand, whichever way it goes.
  useCurrentUserPermissions: () => ({ capabilities: {}, knows: () => true }),
}));

/** Where the bar ends, how it runs, and how far the page has been scrolled. */
const bar = { end: 1_000, rtl: false, scrolled: 0 };
/** The button a pointer is held down on: drawn a little smaller, as pressed. */
let pressed: Element | null = null;
const PRESSED_SCALE = 0.98;
const HEIGHT = 28;
const GAP = 6;
const widthOf = (button: Element) =>
  button.getAttribute("data-action") === null
    ? 24
    : 20 + 8 * (button.textContent ?? "").length;

/** Each of the pair's buttons, laid out from the bar's end backwards. */
function boxOf(wanted: Element): DOMRect {
  const pair = document.querySelector('[data-testid="document-save-publish"]');
  let end = 0;
  for (const button of [
    ...(pair?.querySelectorAll("button") ?? []),
  ].reverse()) {
    const width = widthOf(button);
    if (button === wanted) {
      const x = bar.rtl ? bar.end + end : bar.end - end - width;
      const y = 10 - bar.scrolled;
      const drawn = button === pressed ? PRESSED_SCALE : 1;
      return new DOMRect(
        x + (width * (1 - drawn)) / 2,
        y + (HEIGHT * (1 - drawn)) / 2,
        width * drawn,
        HEIGHT * drawn
      );
    }
    // An arrow is joined to its press; what stands before that is apart.
    end += width + (button.getAttribute("data-action") === null ? 0 : GAP);
  }
  return new DOMRect();
}

/**
 * Leaves the focus nowhere, as on a page just opened. As the button pressed by
 * the test before is removed, jsdom gives the focus to the body, and the next
 * press then reads as one that left a field: a browser's body never tells so.
 */
function focusNothing(): void {
  const field = document.body.appendChild(document.createElement("input"));
  field.focus();
  field.blur();
  field.remove();
}

beforeEach(() => {
  focusNothing();
  can.mockImplementation(() => true);
  Object.assign(bar, { end: 1_000, rtl: false, scrolled: 0 });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      return boxOf(this);
    }
  );
});
afterEach(() => {
  pressed = null;
  vi.restoreAllMocks();
});

const ok = { ok: true as const, item: { id: "p1" } };
const livePage = {
  id: "p1",
  title: "Pricing",
  status: "published",
  firstPublishedAt: "2026-11-01T09:00:00Z",
  updatedAt: "2026-11-10T09:00:00Z",
};
const draftPage = { id: "p1", title: "Pricing", status: "draft" };
const SCHEDULE: ContributedAction = {
  action: { id: "schedule", label: "Schedule…", placement: "publish-menu" },
  binding: { onSelect: vi.fn() },
};

function Providers({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      <ShortcutProvider isApple={false}>{children}</ShortcutProvider>
    </QueryClientProvider>
  );
}

type Input = Partial<DocumentActionBindingsInput>;

/** What the document's menus offer, by id: "Discard draft" among them. */
let offered: readonly string[] = [];
function Offered(): null {
  offered = useDocumentActionsContext()?.actions.map(action => action.id) ?? [];
  return null;
}

function draw(first: Input) {
  let shown: Input = first;
  const tree = () => (
    <Providers>
      <DocumentActionsHost
        input={{
          mode: "edit",
          hasStatus: true,
          draftsEnabled: true,
          entry: livePage,
          collectionSlug: "pages",
          onSaveDraft: async () => ok,
          onSaveWorkingDraft: async () => ok,
          onSaveChanges: async () => ok,
          onDiscardWorkingDraft: async () => {},
          ...shown,
        }}
      >
        <DocumentSaveAndPublish />
        <Offered />
      </DocumentActionsHost>
    </Providers>
  );
  const view = render(tree());
  return (next: Input) => {
    shown = { ...shown, ...next };
    view.rerender(tree());
  };
}

const button = (action: string) =>
  document.querySelector<HTMLElement>(`[data-action="${action}"]`)!;
const publish = () => button("publish");
const arrow = () =>
  screen.getByRole("button", { name: "More ways to publish" });
const settled = () =>
  waitFor(() => expect(document.querySelector("[data-settling]")).toBeNull(), {
    timeout: 2_000,
  });

type Part = { start: number } | { end: number };

/** The point `at` px from the button's start or its end. */
function pointOn(target: Element, at: Part) {
  const box = boxOf(target);
  const [near, far] = bar.rtl ? [box.right, box.left] : [box.left, box.right];
  const inwards = bar.rtl ? -1 : 1;
  const clientX =
    "start" in at ? near + inwards * at.start : far - inwards * at.end;
  return { clientX, clientY: box.top + HEIGHT / 2 };
}

/** A press on `target`, let go at once. */
async function press(
  target: Element,
  at: Part,
  keys = "[MouseLeft]"
): Promise<void> {
  await userEvent.pointer({ keys, target, coords: pointOn(target, at) });
}

/**
 * A press held as a person holds one: the button has shrunk under the pointer
 * by the time it is let go, on the same button or on `over`. `meanwhile` is
 * what the page does in between.
 */
async function pressHeld(
  target: Element,
  at: Part,
  {
    pointer = "MouseLeft",
    meanwhile,
    over = target,
  }: { pointer?: string; meanwhile?: () => void; over?: Element } = {}
): Promise<void> {
  const user = userEvent.setup();
  const coords = pointOn(target, at);
  await user.pointer({ keys: `[${pointer}>]`, target, coords });
  pressed = target;
  meanwhile?.();
  await user.pointer({ keys: `[/${pointer}]`, target: over, coords });
  pressed = null;
}

/**
 * Stops the page's clock, which then moves only as told, while its timers run
 * as ever: what a timer draws comes late, as on a page kept busy. Stopped
 * `ahead` ms from now, what came before is that much longer past.
 */
function stoppedClock(ahead = 0) {
  const from = performance.now() + ahead;
  let passed = 0;
  vi.spyOn(performance, "now").mockImplementation(() => from + passed);
  return {
    /** The moment `ms` after the clock was stopped, as the page's own. */
    reads: (ms: number) => {
      passed = ms;
    },
    /** When the events from now on say they were made. */
    made: (ms: number) => {
      vi.spyOn(Date, "now").mockImplementation(() => from + ms);
    },
  };
}

describe.each([
  ["left to right", false],
  ["right to left", true],
])("a press just after Publish's words changed, %s", (_, rtl) => {
  beforeEach(() => {
    bar.rtl = rtl;
  });

  /** A live page that matches, then edited: "Published" grows into "Publish changes". */
  async function edited(over: Input = {}) {
    const onPublish = vi.fn(async () => ok);
    const redraw = draw({ onPublish, ...over });
    await settled();
    expect(publish().textContent).toBe("Published");
    redraw({ isDirty: true });
    expect(publish().textContent).toBe("Publish changes");
    expect(publish().hasAttribute("data-settling")).toBe(true);
    return { onPublish, redraw };
  }

  it.each(["[MouseLeft]", "[TouchA]"])(
    "publishes exactly once where Publish already stood (%s)",
    async keys => {
      const { onPublish } = await edited();
      await press(publish(), { end: 10 }, keys);
      await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(1));
    }
  );

  it("ignores one on the part that has just grown over Save's place", async () => {
    const { onPublish } = await edited();
    await press(publish(), { start: 4 });
    expect(onPublish).not.toHaveBeenCalled();

    await settled();
    await press(publish(), { start: 4 });
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(1));
  });

  it.each(["MouseLeft", "TouchA"])(
    "publishes exactly once where Publish already stood, held for a moment (%s)",
    async pointer => {
      const { onPublish } = await edited();
      await pressHeld(publish(), { end: 10 }, { pointer });
      await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(1));
    }
  );

  it("ignores one held on the part that has just grown over Save's place, however long", async () => {
    const { onPublish } = await edited();
    const clock = stoppedClock();
    await pressHeld(
      publish(),
      { start: 4 },
      { meanwhile: () => clock.reads(5_000) }
    );
    expect(onPublish).not.toHaveBeenCalled();
  });

  it("opens no arrow that has just come where Publish was pressed, held", async () => {
    const { redraw } = await edited();
    await settled();
    redraw({ contributedActions: [SCHEDULE] });
    await pressHeld(arrow(), { end: 5 });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("ignores it where the bar moved since, by a scroll or a panel", async () => {
    const { onPublish } = await edited();
    bar.scrolled = 5;
    await press(publish(), { end: 10 });
    expect(onPublish).not.toHaveBeenCalled();
  });

  it("opens its arrow at once where the arrow already stood", async () => {
    await edited({ contributedActions: [SCHEDULE] });
    await press(arrow(), { end: 5 });
    expect(await screen.findByRole("menu")).toBeTruthy();
  });

  it("opens no arrow that has just come where Publish was pressed, and runs no Publish from where the arrow was", async () => {
    const { onPublish, redraw } = await edited();
    await settled();
    redraw({ contributedActions: [SCHEDULE] });
    await press(arrow(), { end: 5 });
    expect(screen.queryByRole("menu")).toBeNull();

    await settled();
    redraw({ contributedActions: [] });
    await press(publish(), { end: 5 });
    expect(onPublish).not.toHaveBeenCalled();
  });

  it("ignores one on a Publish that was not there before", async () => {
    const onPublish = vi.fn(async () => ok);
    can.mockImplementation(slug => slug !== "publish-pages");
    const redraw = draw({ isDirty: true, onPublish });
    await settled();
    can.mockImplementation(() => true);
    redraw({});
    await press(publish(), { end: 10 });
    expect(onPublish).not.toHaveBeenCalled();
  });
});

describe("a press on Save just after it moved", () => {
  it("saves where Save already stood, and not where Publish did", async () => {
    const onSaveWorkingDraft = vi.fn(async () => ok);
    const redraw = draw({ isDirty: true, onSaveWorkingDraft });
    await settled();
    // Publish goes for good: Save slides to the bar's end, and stands where
    // Publish stood.
    can.mockImplementation(slug => slug !== "publish-pages");
    redraw({});
    expect(document.querySelector('[data-action="publish"]')).toBeNull();
    await press(button("save"), { end: 4 });
    expect(onSaveWorkingDraft).not.toHaveBeenCalled();
    await pressHeld(button("save"), { end: 4 });
    expect(onSaveWorkingDraft).not.toHaveBeenCalled();
  });

  it("saves a held press where Save already stood, as Publish's words change beside it", async () => {
    const onSaveWorkingDraft = vi.fn(async () => ok);
    const redraw = draw({ onSaveWorkingDraft });
    await settled();
    redraw({ isDirty: true });
    expect(button("save").hasAttribute("data-settling")).toBe(true);
    // Save has slid towards its start: what it has left is still its own.
    await pressHeld(button("save"), { end: 4 });
    await waitFor(() => expect(onSaveWorkingDraft).toHaveBeenCalledTimes(1));
  });
});

describe("a press during which the pair changes", () => {
  /** A live page with changes waiting, settled, and how often it is published. */
  async function waiting() {
    const onPublish = vi.fn(async () => ok);
    const redraw = draw({ isDirty: true, onPublish });
    await settled();
    return { onPublish, redraw };
  }

  it("publishes where the words changed and came back, as Publish does what it did", async () => {
    const { onPublish, redraw } = await waiting();
    await pressHeld(
      publish(),
      { end: 10 },
      {
        meanwhile: () => {
          redraw({ isDirty: false });
          expect(publish().textContent).toBe("Published");
          redraw({ isDirty: true });
        },
      }
    );
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(1));
  });

  it.each([
    ["became", {}, { isDirty: true }],
    ["was", { isDirty: true }, { entry: { ...draftPage }, isDirty: true }],
  ])(
    "does nothing where Publish %s something else meanwhile",
    async (_how, before, after) => {
      const onPublish = vi.fn(async () => ok);
      const redraw = draw({ ...before, onPublish });
      await settled();
      const words = publish().textContent;
      const clock = stoppedClock();
      await pressHeld(
        publish(),
        { end: 10 },
        {
          meanwhile: () => {
            redraw(after);
            expect(publish().textContent).not.toBe(words);
            clock.reads(5_000);
          },
        }
      );
      expect(onPublish).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["save", { start: 4 }, "Saved", "Save"],
    ["publish", { end: 10 }, "Published", "Publish changes"],
  ] as const)(
    "takes a press on %s that leaves a field which only then tells of its edit, and no other",
    async (action, part, unedited, edited) => {
      const run = vi.fn(async () => ok);
      const redraw = draw(
        action === "save" ? { onSaveWorkingDraft: run } : { onPublish: run }
      );
      const field = document.body.appendChild(document.createElement("input"));
      const tells = () => redraw({ isDirty: true });
      await settled();
      expect(button(action).textContent).toBe(unedited);
      // The edit comes while the press is held, and no field was left for it.
      await pressHeld(button(action), part, { meanwhile: tells });
      expect(button(action).textContent).toBe(edited);
      expect(run).not.toHaveBeenCalled();

      redraw({ isDirty: false });
      await settled();
      field.addEventListener("focusout", tells, { once: true });
      act(() => field.focus());
      await pressHeld(button(action), part);
      await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
      field.remove();
    }
  );

  it("takes no press that leaves such a field where the bar has moved meanwhile", async () => {
    const onPublish = vi.fn(async () => ok);
    const redraw = draw({ onPublish });
    const field = document.body.appendChild(document.createElement("input"));
    await settled();
    field.addEventListener(
      "focusout",
      () => {
        redraw({ isDirty: true });
        bar.end += 60;
      },
      { once: true }
    );
    act(() => field.focus());
    await pressHeld(publish(), { start: 4 });
    expect(onPublish).not.toHaveBeenCalled();
    field.remove();
  });

  it("takes a click that names no pointer after a press that began on nothing of the pair", async () => {
    const { onPublish } = await waiting();
    const user = userEvent.setup();
    await user.pointer({ keys: "[MouseLeft>]", target: document.body });
    fireEvent.click(publish(), { detail: 1 });
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(1));
  });

  it("keeps nothing of a press let go elsewhere or cancelled for a later click", async () => {
    const { onPublish, redraw } = await waiting();
    /** A click with no press before it, where Publish has just grown. */
    const laterClick = () => {
      redraw({ isDirty: false });
      redraw({ isDirty: true });
      fireEvent.click(publish(), {
        detail: 1,
        ...pointOn(publish(), { start: 4 }),
      });
    };
    await pressHeld(publish(), { end: 10 }, { over: document.body });
    laterClick();
    expect(onPublish).not.toHaveBeenCalled();

    await settled();
    const user = userEvent.setup();
    await user.pointer({
      keys: "[MouseLeft>]",
      target: publish(),
      coords: pointOn(publish(), { end: 10 }),
    });
    // Whatever the cancelled pointer was numbered: the first few.
    for (const pointerId of [0, 1, 2, 3]) {
      fireEvent.pointerCancel(publish(), { pointerId });
    }
    laterClick();
    expect(onPublish).not.toHaveBeenCalled();
  });

  it("keeps nothing of a press whose release the page never hears", async () => {
    const { onPublish, redraw } = await waiting();
    const user = userEvent.setup();
    await user.pointer({
      keys: "[MouseLeft>]",
      target: publish(),
      coords: pointOn(publish(), { end: 10 }),
    });
    redraw({ isDirty: false });
    redraw({ isDirty: true });
    await press(button("save"), { end: 4 });
    await press(publish(), { start: 4 });
    expect(onPublish).not.toHaveBeenCalled();
  });

  it("ignores a click whose press began on something else", async () => {
    const { onPublish } = await waiting();
    const user = userEvent.setup();
    await user.pointer({ keys: "[MouseLeft>]", target: button("save") });
    fireEvent.click(publish(), {
      detail: 1,
      ...pointOn(publish(), { end: 10 }),
    });
    expect(onPublish).not.toHaveBeenCalled();
  });
});

describe("a press on a page kept busy", () => {
  /** "Published" has just grown into "Publish changes", as the clock stops. */
  async function justGrown() {
    const onPublish = vi.fn(async () => ok);
    const redraw = draw({ onPublish });
    await settled();
    // The page itself was drawn long before: a press made just before the
    // change is made on buttons that stand still.
    const clock = stoppedClock(1_000);
    redraw({ isDirty: true });
    return { onPublish, clock };
  }

  it.each([
    ["590 ms after the change, where Save stood", 590, { start: 4 }, 0],
    ["590 ms after it, where Publish stood", 590, { end: 10 }, 1],
    ["610 ms after it, where Save stood", 610, { start: 4 }, 1],
    ["610 ms after it, where Publish stood", 610, { end: 10 }, 1],
    ["700 ms after it, where Save stood", 700, { start: 4 }, 1],
    ["700 ms after it, where Publish stood", 700, { end: 10 }, 1],
  ] as const)(
    "%s: judged by the clock, though it is still drawn as settling",
    async (_when, after, part, published) => {
      const { onPublish, clock } = await justGrown();
      clock.reads(after);
      expect(publish().hasAttribute("data-settling")).toBe(true);
      await press(publish(), part);
      await act(async () => {});
      expect(onPublish).toHaveBeenCalledTimes(published);
    }
  );

  it("ignores one made as Publish had just grown, however late the page hears it", async () => {
    const { onPublish, clock } = await justGrown();
    clock.made(100);
    clock.reads(700);
    await press(publish(), { start: 4 });
    expect(onPublish).not.toHaveBeenCalled();
    await press(publish(), { end: 10 });
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(1));
  });

  it.each([
    ["where Save stood", { start: 4 }, 0],
    ["where Publish stood", { end: 10 }, 1],
  ] as const)(
    "judges one made just before Publish grew, heard after it, by what stood there: %s",
    async (_where, part, published) => {
      const { onPublish, clock } = await justGrown();
      clock.made(-100);
      clock.reads(700);
      await press(publish(), part);
      await act(async () => {});
      expect(onPublish).toHaveBeenCalledTimes(published);
    }
  );

  it("never draws a control as settled before its time is over", async () => {
    const { clock } = await justGrown();
    clock.reads(590);
    await act(() => new Promise(done => setTimeout(done, 700)));
    expect(publish().hasAttribute("data-settling")).toBe(true);
    clock.reads(601);
    await settled();
  });
});

describe("a press on a review step just after it changed", () => {
  const APPROVE: ReviewStepState = {
    name: "approve",
    label: "Approve",
    kind: "approve",
    held: true,
    primary: true,
  };
  const REQUEST: ReviewStepState = {
    name: "request",
    label: "Request changes…",
    kind: "request-changes",
    held: true,
    primary: false,
  };
  const takeStep = vi.fn(async (_step: string) => ({ ok: true as const }));
  const inStage = (stage: string, ...steps: ReviewStepState[]): Input => ({
    entry: draftPage,
    workflowAttached: true,
    review: {
      state: {
        stageLabel: stage,
        publishable: false,
        steps,
        waitingFor: null,
      },
      takeStep,
      part: {
        part: null,
        stage,
        stageLabel: stage,
        stageColour: null,
        publishable: false,
        reviewStage: true,
        enteredAt: null,
        enteredBy: null,
        assignee: null,
        dueAt: null,
        approval: null,
        revision: 1,
        version: null,
        reviewedVersionNo: null,
        steps: [],
        waitingFor: null,
        lastMove: null,
        removedStage: null,
      },
    },
  });
  beforeEach(() => {
    takeStep.mockClear();
    can.mockImplementation(slug => !slug.startsWith("publish-"));
  });

  it("takes the same step where it already stood", async () => {
    const redraw = draw(inStage("review", { ...APPROVE, label: "Approve it" }));
    await settled();
    redraw(inStage("review", APPROVE));
    await press(button("review-step:approve"), { end: 10 });
    await waitFor(() => expect(takeStep).toHaveBeenCalledTimes(1));
  });

  it("never takes another step, wherever it is pressed", async () => {
    const redraw = draw(inStage("review", APPROVE));
    await settled();
    redraw(inStage("legal", APPROVE));
    await press(button("review-step:approve"), { end: 10 });
    expect(takeStep).not.toHaveBeenCalled();
    await pressHeld(button("review-step:approve"), { end: 10 });
    expect(takeStep).not.toHaveBeenCalled();
  });

  it("takes a held press on the same step where it already stood", async () => {
    const redraw = draw(inStage("review", { ...APPROVE, label: "Approve it" }));
    await settled();
    redraw(inStage("review", APPROVE));
    await pressHeld(button("review-step:approve"), { end: 10 });
    await waitFor(() => expect(takeStep).toHaveBeenCalledTimes(1));
  });

  it("takes no step that came while the press was held", async () => {
    const redraw = draw(inStage("review", APPROVE));
    await settled();
    const clock = stoppedClock();
    await pressHeld(
      button("review-step:approve"),
      { end: 10 },
      {
        meanwhile: () => {
          redraw(inStage("legal", APPROVE));
          clock.reads(5_000);
        },
      }
    );
    expect(takeStep).not.toHaveBeenCalled();
  });

  it("takes a step once its time is over, though it is still drawn as settling", async () => {
    const clock = stoppedClock();
    draw(inStage("review", APPROVE));
    clock.reads(610);
    const step = button("review-step:approve");
    expect(step.closest("[data-settling]")).not.toBeNull();
    // Nothing lets the pointer pass through it meanwhile.
    expect(step.closest(".pointer-events-none")).toBeNull();
    await press(step, { end: 10 });
    await waitFor(() => expect(takeStep).toHaveBeenCalledTimes(1));
  });

  it("opens no arrow that has just come where the step was pressed", async () => {
    const redraw = draw(inStage("review", APPROVE));
    await settled();
    redraw(inStage("review", APPROVE, REQUEST));
    await press(arrow(), { end: 5 });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(takeStep).not.toHaveBeenCalled();
  });
});

describe("right after a Save on a live page", () => {
  it("reads Publish changes throughout, before the page is read again, so a fast press on it counts", async () => {
    const onPublish = vi.fn(async () => ok);
    const redraw = draw({
      isDirty: true,
      onPublish,
      // The form holds what was stored a moment before the save has answered.
      onSaveWorkingDraft: async () => {
        await act(async () => redraw({ isDirty: false }));
        return ok;
      },
    });
    await settled();
    const said = new Set<string | null>();
    const watch = new MutationObserver(() => said.add(publish().textContent));
    watch.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    await press(button("save"), { start: 4 });
    await waitFor(() => expect(button("save").textContent).toBe("Saved"));
    watch.disconnect();
    expect([...said]).toEqual(["Publish changes"]);
    expect(publish().hasAttribute("data-settling")).toBe(false);

    await press(publish(), { end: 10 });
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(1));
  });

  it.each([
    ["fails", "failed"],
    ["is refused, as the page changed since", "refused"],
  ] as const)("says as before when the Save %s", async (_how, reason) => {
    const redraw = draw({
      isDirty: true,
      onSaveWorkingDraft: async () => ({ ok: false, reason, message: "No." }),
    });
    await settled();
    await press(button("save"), { start: 4 });
    await waitFor(() => expect(button("save").textContent).toBe("Retry save"));
    expect(publish().textContent).toBe("Publish changes");
    // The edits are taken back: nothing was stored, so nothing waits.
    redraw({ isDirty: false });
    expect(publish().textContent).toBe("Published");
  });

  it("says Published once a colleague has published it meanwhile", async () => {
    const redraw = draw({ isDirty: true });
    await settled();
    await press(button("save"), { start: 4 });
    redraw({ isDirty: false });
    await waitFor(() => expect(publish().textContent).toBe("Publish changes"));
    redraw({
      entry: {
        ...livePage,
        title: "Theirs",
        updatedAt: "2026-11-11T09:00:00Z",
      },
    });
    expect(publish().textContent).toBe("Published");
  });

  /** A store under way, and the function that lets it answer. */
  function running() {
    let answer: () => void = () => {};
    return {
      store: async () => {
        await new Promise<void>(done => {
          answer = done;
        });
        return ok;
      },
      answer: () => act(async () => answer()),
    };
  }
  const WAITING = { _isWorkingDraft: true };

  it.each([
    ["the page a colleague has just published", { title: "Theirs" }, {}],
    ["the page in another language", { title: "Seite" }, { locale: "de" }],
    ["another page", { id: "p2" }, {}],
  ])(
    "leaves %s, with nothing waiting, as it is when the Save answers after it",
    async (_what, entry, over) => {
      const save = running();
      const redraw = draw({ isDirty: true, onSaveWorkingDraft: save.store });
      await settled();
      await press(button("save"), { start: 4 });
      redraw({ entry: { ...livePage, ...entry }, isDirty: false, ...over });
      await save.answer();

      await waitFor(() => expect(button("save").textContent).toBe("Saved"));
      expect(publish().textContent).toBe("Published");
      expect(offered).not.toContain("discard-draft");
    }
  );

  it.each([
    ["the page in another language", { title: "Seite" }, { locale: "de" }],
    ["another page", { id: "p2" }, {}],
  ])(
    "still says changes wait on %s when a Publish answers after the move",
    async (_what, entry, over) => {
      const publishing = running();
      const redraw = draw({
        entry: { ...livePage, ...WAITING },
        onPublish: publishing.store,
      });
      await settled();
      await press(publish(), { end: 10 });
      redraw({ entry: { ...livePage, ...WAITING, ...entry }, ...over });
      await publishing.answer();

      await waitFor(() =>
        expect(publish().textContent).toBe("Publish changes")
      );
      expect(offered).toContain("discard-draft");
    }
  );

  it("says Published at once after its own Publish, and Publish changes where it was only saved on the way", async () => {
    const pending = { ...livePage, _isWorkingDraft: true };
    const redraw = draw({ entry: pending, onPublish: async () => ok });
    await settled();
    await press(publish(), { end: 10 });
    await waitFor(() => expect(publish().textContent).toBe("Published"));

    redraw({
      entry: { ...livePage },
      isDirty: true,
      onPublish: async () => ({
        ok: false,
        reason: "cancelled",
        message: "Choose what to publish.",
        stored: true,
      }),
    });
    await settled();
    await press(publish(), { end: 10 });
    redraw({ isDirty: false });
    await waitFor(() => expect(publish().textContent).toBe("Publish changes"));
  });

  it("reads what the page says once it is read again", async () => {
    const redraw = draw({ isDirty: true });
    await press(button("save"), { start: 4 });
    redraw({ isDirty: false });
    await waitFor(() => expect(publish().textContent).toBe("Publish changes"));
    // Saved back to what is live: nothing waits, and the read says so.
    redraw({ entry: { ...livePage } });
    expect(publish().textContent).toBe("Published");
  });
});
