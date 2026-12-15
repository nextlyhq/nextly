/**
 * "Manage fonts…", from Design's Font controls and the inspector's alike:
 * the site's Settings on its Fonts tab where the editor draws Settings, and
 * the Fonts screen over Design on a set's own screen, which draws none.
 */
import { describe, expect, it, vi } from "vitest";

import { FONTS_SCREEN_VIEW } from "../design/design-panel";

import { manageFontsOf } from "./editor-panels";

describe("Manage fonts…", () => {
  it("opens the site's Settings on Fonts where the editor draws Settings", () => {
    const requestPanel = vi.fn();
    const askSite = vi.fn();
    manageFontsOf(requestPanel, askSite)();
    expect(askSite).toHaveBeenCalledWith("fonts");
    expect(requestPanel).not.toHaveBeenCalled();
  });

  it("opens the Fonts screen over Design on a set's own screen", () => {
    const requestPanel = vi.fn();
    manageFontsOf(requestPanel, undefined)();
    expect(requestPanel).toHaveBeenCalledWith("design", FONTS_SCREEN_VIEW);
  });
});
