// @vitest-environment jsdom
/**
 * A page's Details in the editor: offered for a page (never a header and
 * footer set's screen, a component or a design), drawn by the shell in place
 * of the canvas with the Settings place's tabs and the page's Code tab after
 * the form's own, with the canvas's keys off while it shows; and the
 * canvas's unsaved work handed to the form as it is shown, once per showing.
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
  DocumentDetailsBody: ({ tabs }: { tabs: { id: string }[] }) => (
    <p data-testid="body">{tabs.map(tab => tab.id).join(",")}</p>
  ),
}));
vi.mock("../page-settings/settings-dialog", () => ({
  placeTabsOf: () => ({}),
  usePageCodeTab: () => sdk.code,
}));

const { PageDetails, usePageDetailsView } = await import("./page-details");

afterEach(() => {
  cleanup();
  sdk.details = null;
  sdk.tabs = [];
  sdk.code = null;
});

function useView(
  kind: "page" | "component" | "template",
  handOver: () => void,
  setScreen = false
) {
  return usePageDetailsView(
    { initialDocument: { kind } },
    setScreen ? {} : undefined,
    null,
    handOver,
    { pages: { openSettings: () => {} } }
  );
}

describe("a page's Details in the editor", () => {
  it("is offered for a page, drawn by the shell, with the canvas's keys on while it does not show", () => {
    sdk.details = { shown: false, show: () => {} };
    const { result } = renderHook(() => useView("page", () => {}));

    expect(result.current.details).toBe(sdk.details);
    expect(result.current.shell.details?.shown).toBe(false);
    expect(result.current.canvasKeys).toBe(true);
  });

  it("turns the canvas's keys off while it shows", () => {
    sdk.details = { shown: true, show: () => {} };
    const { result } = renderHook(() => useView("page", () => {}));

    expect(result.current.shell.details?.shown).toBe(true);
    expect(result.current.canvasKeys).toBe(false);
  });

  it.each([
    ["a component", "component", false],
    ["a design", "template", false],
    ["a header and footer set's screen", "page", true],
  ] as const)("is not offered on %s", (_case, kind, setScreen) => {
    sdk.details = { shown: true, show: () => {} };
    const { result } = renderHook(() => useView(kind, () => {}, setScreen));

    expect(result.current.details).toBeNull();
    expect(result.current.shell).toEqual({});
    expect(result.current.canvasKeys).toBe(true);
  });

  it("hands the canvas's work to the form as it is shown, once per showing", () => {
    const handOver = vi.fn();
    sdk.details = { shown: false, show: () => {} };
    const { rerender } = renderHook(() => useView("page", handOver));
    expect(handOver).not.toHaveBeenCalled();

    sdk.details = { shown: true, show: () => {} };
    rerender();
    expect(handOver).toHaveBeenCalledTimes(1);
    rerender();
    expect(handOver).toHaveBeenCalledTimes(1);

    sdk.details = { shown: false, show: () => {} };
    rerender();
    sdk.details = { shown: true, show: () => {} };
    rerender();
    expect(handOver).toHaveBeenCalledTimes(2);
  });

  it("draws the form's body with the Settings place's tabs, and Code last", () => {
    sdk.tabs = [{ id: "acme.campaign" }];
    sdk.code = { id: "code" };
    render(<PageDetails place={null} fieldName="layout" />);

    expect(screen.getByTestId("body").textContent).toBe("acme.campaign,code");
  });
});
