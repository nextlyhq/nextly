// @vitest-environment jsdom

/**
 * Opening Page settings at a tab: the tab asked for is opened with it and
 * taken once, as the dialog's first tab; each close is counted.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useSettingsTabRequestState } from "./settings-tab-request";

describe("the settings tab request", () => {
  it("opens Page settings and hands the tab asked for to the dialog, once", () => {
    const openSettings = vi.fn();
    const { result } = renderHook(() =>
      useSettingsTabRequestState(openSettings)
    );
    act(() => result.current.ask("seo-tab"));
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(result.current.take()).toBe("seo-tab");
    // Opened again some other way, the dialog starts on its first tab.
    expect(result.current.take()).toBeUndefined();
  });

  it("opens Page settings and hands Site settings' ask to the dialog, once", () => {
    const openSettings = vi.fn();
    const { result } = renderHook(() =>
      useSettingsTabRequestState(openSettings)
    );
    expect(result.current.takeSite()).toBe(false);
    act(() => result.current.askSite());
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(result.current.takeSite()).toBe(true);
    // Opened again some other way, Page settings comes up alone.
    expect(result.current.takeSite()).toBe(false);
  });

  it("forgets Site settings' ask when Page settings closes before taking it", () => {
    const { result } = renderHook(() => useSettingsTabRequestState(vi.fn()));
    act(() => result.current.askSite());
    // Closed before the site's settings were read: the ask ends with it, so
    // a later opening of Page settings brings no Site settings by itself.
    act(() => result.current.noteClosed());
    expect(result.current.takeSite()).toBe(false);
  });

  it("counts each close of Page settings", () => {
    const { result } = renderHook(() => useSettingsTabRequestState(vi.fn()));
    expect(result.current.closed).toBe(0);
    act(() => result.current.noteClosed());
    act(() => result.current.noteClosed());
    expect(result.current.closed).toBe(2);
  });
});
