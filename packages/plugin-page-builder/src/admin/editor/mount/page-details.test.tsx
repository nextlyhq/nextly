// @vitest-environment jsdom
/**
 * A page's Details in the editor: offered for a page (never a header and
 * footer set's screen, a component or a design), drawn by the shell in place
 * of the canvas with the Settings place's tabs and the page's Code tab after
 * the form's own, with the canvas's keys off while it shows; the canvas
 * shown again for what acts on it from the bar, and kept while a header or
 * footer is edited in place.
 */
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  details: null as { shown: boolean; show: () => void } | null,
  tabs: [] as unknown[],
  code: null as unknown,
}));

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  useDocumentDetails: () => sdk.details,
  usePlaceTabs: () => sdk.tabs,
  DocumentDetailsBody: ({
    tabs,
    unsaved,
    drawsField = false,
  }: {
    tabs: { id: string }[];
    unsaved?: { path: string; value: unknown };
    drawsField?: boolean;
  }) => (
    <p
      data-testid="body"
      data-unsaved={JSON.stringify(unsaved ?? null)}
      data-draws-field={String(drawsField)}
    >
      {tabs.map(tab => tab.id).join(",")}
    </p>
  ),
}));
vi.mock("../page-settings/settings-dialog", () => ({
  placeTabsOf: () => ({}),
  usePageCodeTab: () => sdk.code,
}));

const { PageDetails, usePageDetailsView } = await import("./page-details");

afterEach(() => {
  cleanup();
  canvas.regionBar = undefined;
  canvas.selected = [];
  canvas.panelRequest = undefined;
  sdk.details = null;
  sdk.tabs = [];
  sdk.code = null;
});

/** The editor's page and panels, as Details reads them, changed by a test. */
const canvas = {
  selected: [] as string[],
  panelRequest: undefined as unknown,
  /** The bar a header edited in place puts up, while one is. */
  regionBar: undefined as unknown,
};

function useView(kind: "page" | "component" | "template", setScreen = false) {
  return usePageDetailsView(
    { initialDocument: { kind } },
    setScreen ? {} : undefined,
    null,
    {
      pages: { openSettings: () => {} },
      page: { selection: { ids: canvas.selected } },
      openPanelRequest: canvas.panelRequest,
      regionEditing: { topBar: canvas.regionBar },
    }
  );
}

describe("a page's Details in the editor", () => {
  it("is offered for a page, drawn by the shell, with the canvas's keys on while it does not show", () => {
    sdk.details = { shown: false, show: () => {} };
    const { result } = renderHook(() => useView("page"));

    expect(result.current.details).toBe(sdk.details);
    expect(result.current.shell.details?.shown).toBe(false);
    expect(result.current.canvasKeys).toBe(true);
  });

  it("turns the canvas's keys off while it shows", () => {
    sdk.details = { shown: true, show: () => {} };
    const { result } = renderHook(() => useView("page"));

    expect(result.current.shell.details?.shown).toBe(true);
    expect(result.current.canvasKeys).toBe(false);
  });

  it.each([
    ["a component", "component", false],
    ["a design", "template", false],
    ["a header and footer set's screen", "page", true],
  ] as const)("is not offered on %s", (_case, kind, setScreen) => {
    sdk.details = { shown: true, show: () => {} };
    const { result } = renderHook(() => useView(kind, setScreen));

    expect(result.current.details).toBeNull();
    expect(result.current.shell).toEqual({});
    expect(result.current.canvasKeys).toBe(true);
  });

  it.each([
    ["a check's fix selects a block", () => (canvas.selected = ["h1"])],
    [
      "a search result opens a panel",
      () => (canvas.panelRequest = { count: 1 }),
    ],
  ])("shows the canvas when %s while it shows", (_case, act) => {
    const show = vi.fn();
    sdk.details = { shown: true, show };
    const { rerender } = renderHook(() => useView("page"));
    expect(show).not.toHaveBeenCalled();

    act();
    rerender();
    expect(show).toHaveBeenCalledWith(false);
  });

  it("leaves the view alone for a selection made on the canvas", () => {
    const show = vi.fn();
    sdk.details = { shown: false, show };
    const { rerender } = renderHook(() => useView("page"));
    canvas.selected = ["h1"];
    rerender();
    expect(show).not.toHaveBeenCalled();
  });

  it("returns to the canvas while a header or footer is edited in place there", () => {
    const show = vi.fn();
    canvas.regionBar = { save: "header" };
    sdk.details = { shown: true, show };
    renderHook(() => useView("page"));
    expect(show).toHaveBeenCalledWith(false);
  });

  it("stays on Details with no header or footer edited in place", () => {
    const show = vi.fn();
    sdk.details = { shown: true, show };
    renderHook(() => useView("page"));
    expect(show).not.toHaveBeenCalled();
  });

  it("draws the form's body with the Settings place's tabs, and Code last", () => {
    sdk.tabs = [{ id: "acme.campaign" }];
    sdk.code = { id: "code" };
    render(<PageDetails place={null} fieldName="layout" />);

    expect(screen.getByTestId("body").textContent).toBe("acme.campaign,code");
  });

  it("hands Details the blocks as the canvas holds them, for its tabs to read", () => {
    const design = { formatVersion: 1, kind: "page", nodes: [{ id: "a" }] };
    render(
      <PageDetails
        place={{ tabProps: { design } } as never}
        fieldName="layout"
      />
    );
    expect(
      JSON.parse(screen.getByTestId("body").dataset.unsaved ?? "null")
    ).toEqual({ path: "layout", value: design });
  });

  it("has the page's own field drawn only with the canvas's blocks to say it by", () => {
    const design = { formatVersion: 1, kind: "page", nodes: [] };
    const { rerender } = render(
      <PageDetails
        place={{ tabProps: { design } } as never}
        fieldName="layout"
      />
    );
    expect(screen.getByTestId("body").dataset.drawsField).toBe("true");

    rerender(<PageDetails place={null} fieldName="layout" />);
    expect(screen.getByTestId("body").dataset.drawsField).toBe("false");
  });
});
