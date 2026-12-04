// @vitest-environment jsdom
/**
 * The command search's "Go to" places as this editor opens them: each
 * through the editor's own request, offered only where the author can reach
 * it, and landing focus in the place it opened.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SiteSettingsRead } from "../../../library-contract";

/** What each read answers, and what was asked of it. */
let siteRead: Partial<SiteSettingsRead> | undefined;
let templatesError: unknown = null;
const asked: Array<{ path: string; enabled?: boolean }> = [];

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  usePluginRoute: (options: { path: string; enabled?: boolean }) => {
    asked.push(options);
    if (options.path === "/site/settings") {
      return { data: siteRead, error: null, pending: false };
    }
    return { data: undefined, error: templatesError, pending: false };
  },
}));

const { useGoToPlaces } = await import("./editor-go-to");

type Panel = "add" | "layers" | "pages" | "components" | "design";

function editorView(availablePanels: readonly Panel[] = ALL, open = true) {
  return {
    availablePanels,
    requestPanel: vi.fn(),
    openVariables: vi.fn(),
    pages: { revealTemplates: vi.fn() },
    search: { open },
  };
}

const ALL: readonly Panel[] = [
  "add",
  "layers",
  "pages",
  "components",
  "design",
];

/** Lets every look for a drawn element run. */
async function looks(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2500);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  siteRead = { mayManageSite: true };
  templatesError = null;
  asked.length = 0;
  document.body.innerHTML = "";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("which places are offered", () => {
  it("offers every place to an author who may reach each", () => {
    const { result } = renderHook(() => useGoToPlaces(editorView(), vi.fn()));
    expect(Object.keys(result.current).sort()).toEqual([
      "collection-templates",
      "layers",
      "screen-sizes",
      "shared-styles",
      "variables",
    ]);
  });

  it("offers no Screen sizes to an author who may not change the site's settings", () => {
    siteRead = { mayManageSite: false };
    const { result } = renderHook(() => useGoToPlaces(editorView(), vi.fn()));
    expect(result.current["screen-sizes"]).toBeUndefined();
    // Nor while the read hasn't answered.
    siteRead = undefined;
    const pending = renderHook(() => useGoToPlaces(editorView(), vi.fn()));
    expect(pending.result.current["screen-sizes"]).toBeUndefined();
  });

  it("offers no Screen sizes where the editor draws no Settings, as a header & footer set's own screen", () => {
    const { result } = renderHook(() => useGoToPlaces(editorView(), undefined));
    expect(result.current["screen-sizes"]).toBeUndefined();
    expect(result.current.layers).toBeDefined();
  });

  it("offers no Collection templates to an author refused the templates", () => {
    templatesError = { status: 403 };
    const { result } = renderHook(() => useGoToPlaces(editorView(), vi.fn()));
    expect(result.current["collection-templates"]).toBeUndefined();
    expect(result.current.layers).toBeDefined();
  });

  it("offers only the places whose panel this editor has", () => {
    const { result } = renderHook(() =>
      useGoToPlaces(editorView(["layers"]), vi.fn())
    );
    expect(Object.keys(result.current).sort()).toEqual([
      "layers",
      "screen-sizes",
    ]);
  });

  it("reads who may reach what only while the search is open", () => {
    renderHook(() => useGoToPlaces(editorView(ALL, false), vi.fn()));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every(read => read.enabled === false)).toBe(true);
  });
});

describe("opening each place", () => {
  it("opens Layers and focuses its current row, or the panel where it has none", async () => {
    document.body.innerHTML = `
      <section tabindex="-1" aria-label="Layers">
        <div role="tree"><div role="treeitem" tabindex="-1">Hero</div><div role="treeitem" tabindex="0">Intro</div></div>
      </section>`;
    const view = editorView();
    const { result } = renderHook(() => useGoToPlaces(view, vi.fn()));
    result.current.layers?.();
    expect(view.requestPanel).toHaveBeenCalledWith("layers");
    await looks();
    expect(document.activeElement?.textContent).toBe("Intro");

    document.body.innerHTML = `<section tabindex="-1" aria-label="Layers"><p>No blocks yet.</p></section>`;
    result.current.layers?.();
    await looks();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Layers");
  });

  it("opens Variables on the author's variables tab, waiting while another part still shows", async () => {
    document.body.innerHTML = `
      <section class="nx-pb-design">
        <button role="tab" id="r-trigger-styles" aria-selected="true">Styles</button>
        <button role="tab" id="r-trigger-type" aria-selected="false">Type</button>
      </section>`;
    const view = editorView();
    const { result } = renderHook(() => useGoToPlaces(view, vi.fn()));
    result.current.variables?.();
    expect(view.openVariables).toHaveBeenCalledTimes(1);
    expect(view.requestPanel).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    // Styles is not where variables are: focus waits for the tab to change.
    expect(document.activeElement).toBe(document.body);
    const styles = document.getElementById("r-trigger-styles");
    const type = document.getElementById("r-trigger-type");
    styles?.setAttribute("aria-selected", "false");
    type?.setAttribute("aria-selected", "true");
    await looks();
    expect(document.activeElement).toBe(type);
  });

  it("opens Shared styles on Design's Styles tab, focused, with the shared styles in view", async () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    document.body.innerHTML = `
      <section class="nx-pb-design">
        <button role="tab" id="r-trigger-styles" aria-selected="true">Styles</button>
        <section aria-labelledby="nx-shared-styles-all"></section>
      </section>`;
    const view = editorView();
    const { result } = renderHook(() => useGoToPlaces(view, vi.fn()));
    result.current["shared-styles"]?.();
    expect(view.requestPanel).toHaveBeenCalledWith("design", "styles");
    await looks();
    expect(document.activeElement?.id).toBe("r-trigger-styles");
    expect(scrolled).toEqual([
      document.querySelector('[aria-labelledby="nx-shared-styles-all"]'),
    ]);
  });

  it("opens Site settings and focuses Edit screen sizes once it may be pressed", async () => {
    document.body.innerHTML = `
      <div role="dialog" aria-label="Site settings">
        <button type="button" disabled>Edit screen sizes</button>
      </div>`;
    const openSite = vi.fn();
    const { result } = renderHook(() => useGoToPlaces(editorView(), openSite));
    result.current["screen-sizes"]?.();
    expect(openSite).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    const edit = document.querySelector("button");
    expect(document.activeElement).not.toBe(edit);
    // The site's saved sizes read: the button may be pressed.
    edit?.removeAttribute("disabled");
    await looks();
    expect(document.activeElement).toBe(edit);
  });

  it("opens Collection templates in the Pages panel, which shows the group", () => {
    const view = editorView();
    const { result } = renderHook(() => useGoToPlaces(view, vi.fn()));
    result.current["collection-templates"]?.();
    expect(view.requestPanel).toHaveBeenCalledWith("pages");
    expect(view.pages.revealTemplates).toHaveBeenCalledTimes(1);
  });
});
