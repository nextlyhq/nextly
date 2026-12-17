/**
 * "Manage fonts…", from Design's Font controls and the inspector's alike:
 * the site's Settings on its Fonts tab where the editor draws Settings and the
 * person may change the site's design, whom that tab is shown to; the Fonts
 * screen over Design otherwise, read-only for someone who may only read the
 * design, and on a set's own screen, which draws no Settings.
 */
import { describe, expect, it, vi } from "vitest";

import { FONTS_SCREEN_VIEW } from "../design/design-panel";

import { manageFontsOf } from "./editor-panels";

describe("Manage fonts…", () => {
  it("opens the site's Settings on Fonts for someone who may change the design", () => {
    const requestPanel = vi.fn();
    const askSite = vi.fn();
    manageFontsOf(requestPanel, askSite, true)();
    expect(askSite).toHaveBeenCalledWith("fonts");
    expect(requestPanel).not.toHaveBeenCalled();
  });

  it("keeps the read-only Fonts screen over Design for someone who may only read the design", () => {
    const requestPanel = vi.fn();
    const askSite = vi.fn();
    manageFontsOf(requestPanel, askSite, false)();
    expect(requestPanel).toHaveBeenCalledWith("design", FONTS_SCREEN_VIEW);
    expect(askSite).not.toHaveBeenCalled();
  });

  it("opens the Fonts screen over Design on a set's own screen", () => {
    const requestPanel = vi.fn();
    manageFontsOf(requestPanel, undefined, true)();
    expect(requestPanel).toHaveBeenCalledWith("design", FONTS_SCREEN_VIEW);
  });
});
