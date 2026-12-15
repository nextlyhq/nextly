// @vitest-environment jsdom
/**
 * A page's History in the editor: the list in the right panel; a chosen
 * version's page drawn read-only over the canvas in Page, with the strip
 * naming it and its Compare with current, Restore as draft and Back to
 * current draft; the version's fields in Details, with the same strip and
 * the list beside them; and the canvas kept as it was throughout, so Back to
 * current draft finds the editor's work, selection and history untouched.
 */
import { emptyBlockDocument } from "../../../fields/blocks-document";
import { BuilderShell } from "@nextlyhq/builder/shell";
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  history: null as Record<string, unknown> | null,
}));

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  useDocumentViewHistory: () => sdk.history,
  DocumentHistoryPanel: () => <section aria-label="History list" />,
}));
vi.mock("../../use-resting-page-render", () => ({
  useRestingPageRender: () => ({
    siteStyles: {},
    styleState: "ready",
    components: { state: "ready", retry: () => {}, titleOf: () => undefined },
    render: {},
  }),
}));
// The regions as the layout choice of the form it is handed names them.
vi.mock("../../page-layout", async () => {
  const { useWatch } = await import("react-hook-form");
  return {
    usePageLayoutRegions: (control: never) => ({
      canvas: { layout: useWatch({ control, name: "layout" }) },
    }),
  };
});
// The page as the miniature would draw it: its sections' ids, enough to say
// which document it was handed.
vi.mock("../../PageMiniature", () => ({
  PageMiniature: ({
    document,
    regions,
  }: {
    document: { nodes: readonly { id: string }[] };
    regions?: { layout?: unknown };
  }) => (
    <p data-testid="version-page" data-layout={String(regions?.layout ?? "")}>
      {document.nodes.map(node => node.id).join(",")}
    </p>
  ),
}));

const { usePageHistoryView, viewingSentence } = await import("./page-history");

afterEach(() => {
  cleanup();
  sdk.history = null;
});

/** A stored page holding one block, `then`, as a version keeps it. */
const THEN = {
  ...emptyBlockDocument(["page"]),
  nodes: [{ id: "then", type: "core/text", props: { text: "Then" } }],
};

function history(overrides: Record<string, unknown> = {}) {
  return {
    offered: true,
    open: true,
    setOpen: vi.fn(),
    panel: () => {},
    version: null,
    compare: vi.fn(),
    restore: vi.fn(),
    restoring: false,
    backToCurrent: vi.fn(),
    ...overrides,
  };
}

const version = {
  versionNo: 3,
  values: { title: "Then", content: THEN },
  loading: false,
  failed: false,
  savedAt: "12 Dec 2026, 16:10",
  savedBy: "Sara Khan",
  name: "Spring offers",
};

const field = {
  name: "content",
  pathIn: undefined,
  kinds: undefined,
};

function views(shown: boolean) {
  return {
    details: { shown, show: () => {} },
    shell: {
      details: { shown, content: <p data-testid="details">the fields</p> },
    },
    canvasKeys: !shown,
    settingsTabs: {} as never,
  };
}

describe("a page's History in the editor", () => {
  it("lists the versions in the right panel in Page, keeping the panel's own content mounted", () => {
    sdk.history = history();
    const { result } = renderHook(() =>
      usePageHistoryView(views(false), field)
    );

    render(<>{result.current.inspector(<p>block settings</p>)}</>);
    expect(screen.getByRole("region", { name: "History list" })).toBeTruthy();
    expect(screen.getByText("block settings").closest("[hidden]")).not.toBe(
      null
    );
    // Nothing chosen: the canvas shows and its keys are on.
    expect(result.current.shell.details?.shown).toBe(false);
    expect(result.current.canvasKeys).toBe(true);
  });

  it("draws a chosen version's page over the canvas in Page, with the strip and the list, and the canvas's keys off", () => {
    const actions = history({ version });
    sdk.history = actions;
    const { result } = renderHook(() =>
      usePageHistoryView(views(false), field)
    );

    expect(result.current.shell.details?.shown).toBe(true);
    expect(result.current.canvasKeys).toBe(false);
    render(<>{result.current.shell.details?.content}</>);

    const strip = screen.getByRole("region", { name: "Version on screen" });
    expect(strip.textContent).toContain(
      'Viewing the version "Spring offers", saved 12 Dec 2026, 16:10 by Sara Khan. You can\'t edit it.'
    );
    fireEvent.click(
      within(strip).getByRole("button", { name: "Compare with current" })
    );
    fireEvent.click(
      within(strip).getByRole("button", { name: "Restore as draft" })
    );
    fireEvent.click(
      within(strip).getByRole("button", { name: "Back to current draft" })
    );
    expect(actions.compare).toHaveBeenCalled();
    expect(actions.restore).toHaveBeenCalled();
    expect(actions.backToCurrent).toHaveBeenCalled();
    // The version's own blocks, read-only, and the list beside them.
    expect(screen.getByTestId("version-page").textContent).toBe("then");
    expect(screen.getByRole("region", { name: "History list" })).toBeTruthy();
    expect(screen.getByTestId("details").closest("[hidden]")).not.toBe(null);
  });

  it("reads a repeater row's version by the row's place in that version", () => {
    sdk.history = history({
      version: { ...version, values: { rows: [{ id: "r1", body: THEN }] } },
    });
    const pathIn = vi.fn(() => "rows.0.body");
    const { result } = renderHook(() =>
      usePageHistoryView(views(false), {
        ...field,
        name: "rows.2.body",
        pathIn,
      })
    );
    render(<>{result.current.shell.details?.content}</>);
    expect(pathIn).toHaveBeenCalled();
    expect(screen.getByTestId("version-page").textContent).toBe("then");
  });

  it("offers no restore in the strip where the admin offers none", () => {
    sdk.history = history({ version, restore: undefined });
    const { result } = renderHook(() =>
      usePageHistoryView(views(false), field)
    );
    render(<>{result.current.shell.details?.content}</>);
    expect(
      screen.queryByRole("button", { name: "Restore as draft" })
    ).toBeNull();
  });

  it("shows a chosen version's fields in Details, with the strip and the list beside them", () => {
    sdk.history = history({ version });
    const { result } = renderHook(() => usePageHistoryView(views(true), field));
    render(<>{result.current.shell.details?.content}</>);

    expect(
      screen.getByRole("region", { name: "Version on screen" })
    ).toBeTruthy();
    expect(screen.getByTestId("details").closest("[hidden]")).toBe(null);
    expect(screen.queryByTestId("version-page")).toBeNull();
    expect(screen.getByRole("region", { name: "History list" })).toBeTruthy();
  });

  it("leaves the editor as it was where the page has no history to offer", () => {
    sdk.history = history({ offered: false, version });
    const { result } = renderHook(() =>
      usePageHistoryView(views(false), field)
    );
    expect(result.current.shell.details?.shown).toBe(false);
    expect(result.current.canvasKeys).toBe(true);
    render(<>{result.current.inspector(<p>block settings</p>)}</>);
    expect(screen.getByText("block settings").closest("[hidden]")).toBe(null);
    expect(screen.queryByRole("region", { name: "History list" })).toBeNull();
  });

  it("says when and by whom a version was saved only where it is known", () => {
    expect(
      viewingSentence({ ...version, name: null, savedAt: "", savedBy: "" })
    ).toBe("Viewing the version. You can't edit it.");
  });
});

/** An observer reporting a container wide enough for the whole shell. */
class WideObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) {
    this.callback(
      [
        {
          target,
          borderBoxSize: [{ inlineSize: 2000, blockSize: 900 }],
          contentRect: { width: 2000, height: 900 },
        } as unknown as ResizeObserverEntry,
      ],
      this as never
    );
  }
  unobserve() {}
  disconnect() {}
}

/** How many times the canvas mounted: a version looked at must not change it. */
let canvasMounts = 0;

/** The canvas's own work, held as the editor holds unsaved edits. */
function Canvas(): React.JSX.Element {
  React.useEffect(() => {
    canvasMounts += 1;
  }, []);
  return (
    <label>
      Unsaved heading <input defaultValue="" />
    </label>
  );
}

/** The editor's shell with History placed, as the editor draws it. */
function Editor(): React.JSX.Element {
  const placed = usePageHistoryView(views(false), field);
  const store = React.useMemo(() => {
    let value: string | null = null;
    return {
      read: () => value,
      write: (next: string) => {
        value = next;
      },
    };
  }, []);
  return (
    <BuilderShell
      store={store}
      onExit={() => {}}
      renderPanel={() => null}
      inspector={placed.inspector(<p>block settings</p>)}
      {...placed.shell}
    >
      <Canvas />
    </BuilderShell>
  );
}

describe("where the list is drawn", () => {
  /** How many lists a render draws, the inspector's and the frame's together. */
  function lists(shown: boolean, chosen: boolean): number {
    sdk.history = history(chosen ? { version } : {});
    const { result } = renderHook(() =>
      usePageHistoryView(views(shown), field)
    );
    render(
      <>
        {result.current.inspector(<p>block settings</p>)}
        {result.current.shell.details?.content}
      </>
    );
    const count = screen.queryAllByRole("region", {
      name: "History list",
    }).length;
    cleanup();
    return count;
  }

  it.each([
    ["Page, nothing chosen", false, false],
    ["Page, a version chosen", false, true],
    ["Details, nothing chosen", true, false],
    ["Details, a version chosen", true, true],
  ])("is drawn once, in %s", (_case, shown, chosen) => {
    expect(lists(shown, chosen)).toBe(1);
  });

  it("says a repeater row is not in the version rather than drawing another row", () => {
    sdk.history = history({
      version: { ...version, values: { rows: [] } },
    });
    const { result } = renderHook(() =>
      usePageHistoryView(views(false), {
        ...field,
        name: "rows.0.body",
        pathIn: () => undefined,
      })
    );
    render(<>{result.current.shell.details?.content}</>);
    expect(screen.queryByTestId("version-page")).toBeNull();
    expect(screen.getByText("This row isn't in this version.")).toBeTruthy();
  });
});

describe("the version's header and footer", () => {
  it("are the ones the version chose, not the current draft's", () => {
    sdk.history = history({
      version: { ...version, values: { content: THEN, layout: "no-header" } },
    });
    const { result } = renderHook(() =>
      usePageHistoryView(views(false), field)
    );
    render(<>{result.current.shell.details?.content}</>);
    expect(screen.getByTestId("version-page").getAttribute("data-layout")).toBe(
      "no-header"
    );
  });
});

describe("looking at a version and going back", () => {
  it("keeps the canvas mounted, with the author's unsaved work in it", () => {
    vi.stubGlobal("ResizeObserver", WideObserver);
    canvasMounts = 0;
    sdk.history = history();
    const { rerender } = render(<Editor />);
    const mountedFirst = canvasMounts;
    const input = screen.getByLabelText("Unsaved heading");
    fireEvent.change(input, { target: { value: "Typed, not saved" } });

    // A version chosen: drawn over the canvas.
    sdk.history = history({ version });
    rerender(<Editor />);
    expect(screen.getByTestId("version-page")).toBeTruthy();
    // Back to the current draft.
    sdk.history = history();
    rerender(<Editor />);

    expect(canvasMounts).toBe(mountedFirst);
    expect(
      (screen.getByLabelText("Unsaved heading") as HTMLInputElement).value
    ).toBe("Typed, not saved");
    vi.unstubAllGlobals();
  });
});
