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
import { render, screen, waitFor } from "@testing-library/react";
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
      return new DOMRect(x, 10 - bar.scrolled, width, HEIGHT);
    }
    // An arrow is joined to its press; what stands before that is apart.
    end += width + (button.getAttribute("data-action") === null ? 0 : GAP);
  }
  return new DOMRect();
}

beforeEach(() => {
  can.mockImplementation(() => true);
  Object.assign(bar, { rtl: false, scrolled: 0 });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      return boxOf(this);
    }
  );
});
afterEach(() => {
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

/** A press on `target`, `from` px from its box's start or its end. */
async function press(
  target: Element,
  at: { start: number } | { end: number },
  keys = "[MouseLeft]"
): Promise<void> {
  const box = boxOf(target);
  const [near, far] = bar.rtl ? [box.right, box.left] : [box.left, box.right];
  const inwards = bar.rtl ? -1 : 1;
  const clientX =
    "start" in at ? near + inwards * at.start : far - inwards * at.end;
  await userEvent.pointer({
    keys,
    target,
    coords: { clientX, clientY: box.top + HEIGHT / 2 },
  });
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
