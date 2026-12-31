// @vitest-environment jsdom
/**
 * The editor's side of undoing a shared style change: steps join the history
 * the editor connects, replaying one remounts the Design panel's open tab, and
 * a replay the server refuses is said out loud.
 *
 * @module admin/editor/design/site-style-history.test
 */
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { createElement, useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const toastError = vi.fn();
const toastWarning = vi.fn();
vi.mock("@nextlyhq/ui", () => ({
  toast: { error: toastError, warning: toastWarning },
}));

/**
 * The site style's read, as the editor's query on the plugin's route holds
 * it: the one read the canvas draws from, so the one a replay waits for.
 */
const refetch = vi.fn(() => Promise.resolve({ isError: false }));
let read: { data: unknown; refetch: () => Promise<{ isError: boolean }> } = {
  data: { tokens: null },
  refetch,
};
vi.mock("../../site-style-read", () => ({
  useStoredSiteStyle: () => read,
}));

/**
 * What the Single was asked to store, in order. Each write is saved over
 * whatever the style holds and says so with `_overwrite: true`, which the
 * expectations state.
 */
const singleWrites: Record<string, unknown>[] = [];
// No `useSingleDocument`: the editor reads the style only through the route,
// so a read of the Single fails here.
vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  useUpdateSingleDocument: () => ({
    mutateAsync: async (data: Record<string, unknown>) => {
      singleWrites.push(data);
      return { id: "1" };
    },
    isPending: false,
  }),
  validationIssues: () => [],
  readPluginRoute: async () => undefined,
  writePluginRoute: async () => undefined,
  // Outside a document editor, where there is no Save to run before.
  useBeforeDocumentAction: () => {},
  // The form's storing gate, absent here: nothing is tracked.
  useTrackedWrite: () => () => {},
}));

const { RemountOnStyleReplay, StyleRevisionContext, useSiteStyleHistory } =
  await import("./site-style-history");
const { SiteStyleHistoryContext, useSaveSiteStyle } = await import(
  "../../site-style-client"
);
const { useOneStyleStep } = await import("./site-style-one-step");

/** What a step's half came to, as the site style client reports it. */
type Outcome = { stored: boolean; section: "tokens"; value: unknown };
type Step = { undo: () => Promise<Outcome>; redo: () => Promise<Outcome> };
/** What the editor's history is handed: each half answers whether it took. */
type EditorStep = {
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
};

/** A history that keeps what it is handed, and withdraws nothing. */
const record = (into: EditorStep[]) => (s: EditorStep) => {
  into.push(s);
  return () => {};
};

/** The value a replay writes to the tokens section. */
const REPLAYED = { tokens: [] };

const step = (stored: boolean): Step => ({
  undo: () => Promise.resolve({ stored, section: "tokens", value: REPLAYED }),
  redo: () => Promise.resolve({ stored, section: "tokens", value: REPLAYED }),
});

beforeEach(() => {
  toastError.mockReset();
  toastWarning.mockReset();
  refetch.mockClear();
  singleWrites.length = 0;
  read = { data: { tokens: null }, refetch };
});

describe("useSiteStyleHistory", () => {
  it("counts a rewrite behind the surfaces apart from a replayed step", () => {
    const { result } = renderHook(() => useSiteStyleHistory());
    const { revision, rewrites } = result.current.replay;
    act(() => result.current.history.rewritten?.());
    expect(result.current.replay.rewrites).toBe(rewrites + 1);
    expect(result.current.replay.revision).toBe(revision);
  });

  it("remounts a design surface on a rewrite, and keeps Settings and its drafts", () => {
    let mounts = { design: 0, settings: 0 };
    function Counted({ name }: { name: "design" | "settings" }) {
      // Counted once per mount: a remount draws a fresh instance.
      useState(() => {
        mounts = { ...mounts, [name]: mounts[name] + 1 };
        return name;
      });
      return null;
    }
    const tree = (replay: { revision: number; rewrites: number }) =>
      createElement(
        StyleRevisionContext.Provider,
        { value: { ...replay, settling: false } },
        createElement(
          RemountOnStyleReplay,
          null,
          createElement(Counted, { name: "design" })
        ),
        createElement(
          RemountOnStyleReplay,
          { keepOnRewrite: true },
          createElement(Counted, { name: "settings" })
        )
      );
    const { rerender } = render(tree({ revision: 0, rewrites: 0 }));
    expect(mounts).toEqual({ design: 1, settings: 1 });
    // A discard of design changes: the design surface remounts, Settings stays.
    rerender(tree({ revision: 0, rewrites: 1 }));
    expect(mounts).toEqual({ design: 2, settings: 1 });
    // An undo or redo: both remount.
    rerender(tree({ revision: 1, rewrites: 1 }));
    expect(mounts).toEqual({ design: 3, settings: 2 });
  });

  it("hands a step to the history the editor connected", () => {
    const { result } = renderHook(() => useSiteStyleHistory());
    const recorded: EditorStep[] = [];
    act(() => result.current.connect(record(recorded)));
    act(() => result.current.history.record(step(true)));
    expect(recorded).toHaveLength(1);
  });

  it("records nothing before an editor connects, or after it leaves", () => {
    const { result } = renderHook(() => useSiteStyleHistory());
    act(() => result.current.history.record(step(true)));
    const recorded: EditorStep[] = [];
    act(() => result.current.connect(record(recorded)));
    act(() => result.current.connect(null));
    act(() => result.current.history.record(step(true)));
    expect(recorded).toEqual([]);
  });

  it("moves the revision on once the replayed value has been read back", async () => {
    // The write invalidates the read rather than updating it: remounting
    // before the read catches up would show the value the replay replaced.
    const { result, rerender } = renderHook(() => useSiteStyleHistory());
    const recorded: EditorStep[] = [];
    act(() => result.current.connect(record(recorded)));
    act(() => result.current.history.record(step(true)));
    const before = result.current.replay.revision;
    await act(async () => {
      await recorded[0]?.undo();
    });
    expect(result.current.replay.revision).toBe(before);
    expect(result.current.replay.settling).toBe(true);

    // A read that does not hold the replayed value yet changes nothing.
    read = { data: { tokens: { tokens: [{ name: "other" }] } }, refetch };
    rerender();
    expect(result.current.replay.revision).toBe(before);
    read = { data: { tokens: REPLAYED }, refetch };
    rerender();
    expect(result.current.replay.revision).toBe(before + 1);
    expect(result.current.replay.settling).toBe(false);
    expect(toastError).not.toHaveBeenCalled();
    // A replay that met nothing newer says nothing.
    expect(toastWarning).not.toHaveBeenCalled();
  });

  it("is settling while a replay is in flight", async () => {
    let answer: (stored: boolean) => void = () => {};
    const { result } = renderHook(() => useSiteStyleHistory());
    const recorded: EditorStep[] = [];
    act(() => result.current.connect(record(recorded)));
    act(() =>
      result.current.history.record({
        undo: () =>
          new Promise<Outcome>(resolve => {
            answer = stored =>
              resolve({ stored, section: "tokens", value: REPLAYED });
          }),
        redo: () =>
          Promise.resolve({ stored: true, section: "tokens", value: REPLAYED }),
      })
    );
    let undoing: Promise<boolean> | undefined;
    act(() => {
      undoing = recorded[0]?.undo();
    });
    expect(result.current.replay.settling).toBe(true);
    await act(async () => {
      answer(false);
      await undoing;
    });
    // Refused: nothing changed, so nothing waits for a read.
    expect(result.current.replay.settling).toBe(false);
  });

  it("says where an undo or redo met a change made since, and kept it", async () => {
    // Stored, but the merge kept theirs for Brand: that part could not be
    // taken back, or put forward again, and the author is told which.
    const brand = {
      name: "color.brand",
      kind: "color",
      values: { light: "#1" },
    };
    const conflicts = {
      entries: [
        {
          key: "color.brand",
          setting: false,
          kind: "changed" as const,
          kept: "theirs" as const,
          base: brand,
          mine: { ...brand, values: { light: "#2" } },
          theirs: { ...brand, values: { light: "#3" } },
        },
      ],
      refusal: { changedBy: { name: "Sam" }, oneSaveBetween: true },
    };
    const half = () =>
      Promise.resolve({
        stored: true,
        section: "tokens" as const,
        value: REPLAYED,
        conflicts,
      });
    const { result } = renderHook(() => useSiteStyleHistory());
    const recorded: EditorStep[] = [];
    act(() => result.current.connect(record(recorded)));
    act(() => result.current.history.record({ undo: half, redo: half }));
    await act(async () => {
      await recorded[0]?.undo();
    });
    expect(toastWarning).toHaveBeenLastCalledWith(
      "Sam changed Brand since, so your change to it could not be undone."
    );
    await act(async () => {
      await recorded[0]?.redo();
    });
    expect(toastWarning).toHaveBeenLastCalledWith(
      "Sam changed Brand since, so your change to it could not be redone."
    );
    expect(toastError).not.toHaveBeenCalled();
  });

  it("says so when the write taking a change back is refused", async () => {
    const { result } = renderHook(() => useSiteStyleHistory());
    const recorded: EditorStep[] = [];
    act(() => result.current.connect(record(recorded)));
    act(() => result.current.history.record(step(false)));
    let undone: boolean | undefined;
    await act(async () => {
      undone = await recorded[0]?.undo();
    });
    expect(undone).toBe(false);
    expect(toastError).toHaveBeenCalledWith(
      "That style change could not be undone, so it stays as it is."
    );
  });

  it("asks for the read again when it is slow, and remounts on that answer", async () => {
    // Never on the read the replay replaced: past the wait, the read is
    // fetched again and the surfaces remount on the server's own answer.
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useSiteStyleHistory());
      const recorded: EditorStep[] = [];
      act(() => result.current.connect(record(recorded)));
      act(() => result.current.history.record(step(true)));
      const before = result.current.replay.revision;
      await act(async () => {
        await recorded[0]?.undo();
      });
      await act(async () => {
        vi.advanceTimersByTime(4900);
      });
      expect(refetch).not.toHaveBeenCalled();
      expect(result.current.replay.settling).toBe(true);
      await act(async () => {
        vi.advanceTimersByTime(200);
        await Promise.resolve();
      });
      expect(refetch).toHaveBeenCalledTimes(1);
      expect(result.current.replay.revision).toBe(before + 1);
      expect(result.current.replay.settling).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays settling when asking for the read again fails, and asks again", async () => {
    // A failed fetch leaves the read the replay replaced: unlocking on it
    // would let the next edit write that value back.
    vi.useFakeTimers();
    try {
      refetch.mockImplementationOnce(() =>
        Promise.reject(new Error("offline"))
      );
      // And a fetch that answers with an error, as a query reports a failure.
      refetch.mockImplementationOnce(() => Promise.resolve({ isError: true }));
      const { result } = renderHook(() => useSiteStyleHistory());
      const recorded: EditorStep[] = [];
      act(() => result.current.connect(record(recorded)));
      act(() => result.current.history.record(step(true)));
      const before = result.current.replay.revision;
      await act(async () => {
        await recorded[0]?.undo();
      });
      await act(async () => {
        vi.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(refetch).toHaveBeenCalledTimes(1);
      expect(result.current.replay.settling).toBe(true);
      expect(result.current.replay.revision).toBe(before);
      await act(async () => {
        vi.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(refetch).toHaveBeenCalledTimes(2);
      expect(result.current.replay.settling).toBe(true);
      await act(async () => {
        vi.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(refetch).toHaveBeenCalledTimes(3);
      expect(result.current.replay.settling).toBe(false);
      expect(result.current.replay.revision).toBe(before + 1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a Design writer's save and its undo, through the editor's read", () => {
  it("stores the change, takes it back, and settles once the route's read holds the value", async () => {
    const BEFORE = { tokens: [{ name: "brand" }] };
    const AFTER = { tokens: [{ name: "accent" }] };
    read = { data: { tokens: BEFORE }, refetch };
    const history = renderHook(() => useSiteStyleHistory());
    const recorded: EditorStep[] = [];
    act(() => history.result.current.connect(record(recorded)));
    const value = history.result.current.history;
    const writer = renderHook(() => useSaveSiteStyle(), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(SiteStyleHistoryContext.Provider, { value }, children),
    });

    await act(async () => {
      await writer.result.current.save("tokens", AFTER);
    });
    // The Single stored it, and the editor's read was asked again.
    expect(singleWrites).toEqual([{ _overwrite: true, tokens: AFTER }]);
    expect(refetch).toHaveBeenCalledTimes(1);
    read = { data: { tokens: AFTER }, refetch };
    history.rerender();
    writer.rerender();

    const before = history.result.current.replay.revision;
    let undone: boolean | undefined;
    await act(async () => {
      undone = await recorded[0]?.undo();
    });
    expect(undone).toBe(true);
    expect(singleWrites).toEqual([
      { _overwrite: true, tokens: AFTER },
      { _overwrite: true, tokens: BEFORE },
    ]);
    // Waiting on the route's read, which still holds the undone value.
    expect(history.result.current.replay.settling).toBe(true);
    expect(history.result.current.replay.revision).toBe(before);

    read = { data: { tokens: BEFORE }, refetch };
    history.rerender();
    expect(history.result.current.replay.revision).toBe(before + 1);
    expect(history.result.current.replay.settling).toBe(false);
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("an import's writes and its undo, through the editor's read", () => {
  it("stores variables, text styles and Site text one by one, and one Undo takes them all back", async () => {
    const BEFORE = { tokens: [{ name: "brand" }] };
    const VARIABLES = { tokens: [{ name: "brand" }, { name: "accent" }] };
    const ROWS = { ...VARIABLES, siteText: { h2: { textStyle: "lead" } } };
    const STYLES = [{ id: "lead", slug: "lead" }];
    read = { data: { tokens: BEFORE, classes: [] }, refetch };
    const history = renderHook(() => useSiteStyleHistory());
    const recorded: EditorStep[] = [];
    act(() => history.result.current.connect(record(recorded)));
    const value = history.result.current.history;
    const { result } = renderHook(
      () => ({ ...useSaveSiteStyle(), oneStep: useOneStyleStep() }),
      {
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(SiteStyleHistoryContext.Provider, { value }, children),
      }
    );

    await act(async () => {
      const { oneStep, save } = result.current;
      const within = oneStep();
      await within(() => save("tokens", VARIABLES));
      await within(() => save("classes", STYLES));
      // Held for the author's pause as an edit is, and yet written at once:
      // waiting, it would join the next edit's step.
      await within(() => save("tokens", ROWS, { hold: true }));
    });
    expect(singleWrites).toEqual([
      { _overwrite: true, tokens: VARIABLES },
      { _overwrite: true, classes: STYLES },
      { _overwrite: true, tokens: ROWS },
    ]);
    expect(recorded).toHaveLength(1);

    singleWrites.length = 0;
    let undone: boolean | undefined;
    await act(async () => {
      undone = await recorded[0]?.undo();
    });
    expect(undone).toBe(true);
    // The rows first: the site keeps a text style while a row follows it.
    expect(singleWrites).toEqual([
      { _overwrite: true, tokens: VARIABLES },
      { _overwrite: true, classes: [] },
      { _overwrite: true, tokens: BEFORE },
    ]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("leaves an edit still waiting for the author's pause its own step", async () => {
    const BEFORE = { tokens: [{ name: "brand" }] };
    const TYPED = { tokens: [{ name: "brand", label: "Brand" }] };
    const IMPORTED = { tokens: [...TYPED.tokens, { name: "accent" }] };
    read = { data: { tokens: BEFORE }, refetch };
    const history = renderHook(() => useSiteStyleHistory());
    const recorded: EditorStep[] = [];
    act(() => history.result.current.connect(record(recorded)));
    const value = history.result.current.history;
    const { result } = renderHook(
      () => ({ ...useSaveSiteStyle(), oneStep: useOneStyleStep() }),
      {
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(SiteStyleHistoryContext.Provider, { value }, children),
      }
    );
    await act(async () => {
      const { oneStep, save } = result.current;
      const typed = save("tokens", TYPED, { hold: true });
      await oneStep()(() => save("tokens", IMPORTED));
      await typed;
    });
    // Joined to the waiting edit, one Undo would take back both.
    expect(recorded).toHaveLength(2);
    singleWrites.length = 0;
    await act(async () => {
      await recorded[1]?.undo();
    });
    expect(singleWrites).toEqual([{ _overwrite: true, tokens: TYPED }]);
  });
});

/**
 * A Design tab inside the remount, as the panel draws one: two colour rows
 * known by their variable, a button known only by its name, and a control
 * outside the tab, as the top bar's Undo is.
 */
function tabWith(
  revision: number,
  settling: boolean,
  rows: readonly string[] = ["color.sun", "color.sea"]
) {
  return createElement(
    "div",
    null,
    createElement("button", { type: "button" }, "Undo"),
    createElement(
      StyleRevisionContext.Provider,
      { value: { revision, settling } },
      createElement(
        RemountOnStyleReplay,
        null,
        ...rows.map(key =>
          createElement(
            "button",
            { key, type: "button", "data-variable-key": key },
            key
          )
        ),
        createElement(
          "button",
          { key: "paste", type: "button" },
          "Paste colors…"
        )
      )
    )
  );
}

const focusedText = (): string | null =>
  document.activeElement === document.body
    ? null
    : (document.activeElement?.textContent ?? null);

describe("the focus across a style step's undo or redo", () => {
  it("is put back on the same row, by its variable, once the tab remounts", async () => {
    const view = render(tabWith(0, false));
    const sea = view.getByText("color.sea");
    sea.focus();
    view.rerender(tabWith(0, true));
    view.rerender(tabWith(1, false));
    // A new element: the tab remounted, so the focus had to be put back.
    expect(view.getByText("color.sea")).not.toBe(sea);
    await waitFor(() => expect(focusedText()).toBe("color.sea"));
  });

  it("is put back on a control known only by its role and name", async () => {
    const view = render(tabWith(0, false));
    view.getByText("Paste colors…").focus();
    view.rerender(tabWith(0, true));
    view.rerender(tabWith(1, false));
    await waitFor(() => expect(focusedText()).toBe("Paste colors…"));
  });

  it("goes to the nearest control when the one it was on has gone", async () => {
    const view = render(tabWith(0, false, ["color.sun", "color.sea"]));
    view.getByText("color.sea").focus();
    view.rerender(tabWith(0, true, ["color.sun", "color.sea"]));
    // The undo took color.sea away: the control in its place has the focus.
    view.rerender(tabWith(1, false, ["color.sun"]));
    await waitFor(() => expect(focusedText()).toBe("Paste colors…"));
  });

  it("is not moved when it was outside the tab as the step replayed", async () => {
    const view = render(tabWith(0, false));
    const undo = view.getByText("Undo");
    undo.focus();
    view.rerender(tabWith(0, true));
    view.rerender(tabWith(1, false));
    await new Promise(resolve => requestAnimationFrame(resolve));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(document.activeElement).toBe(undo);
  });

  it("is not taken back from where the author moved it while the step replayed", async () => {
    const view = render(tabWith(0, false));
    view.getByText("color.sea").focus();
    view.rerender(tabWith(0, true));
    const undo = view.getByText("Undo");
    undo.focus();
    view.rerender(tabWith(1, false));
    await new Promise(resolve => requestAnimationFrame(resolve));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(document.activeElement).toBe(undo);
  });
});
