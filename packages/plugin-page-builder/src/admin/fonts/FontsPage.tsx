"use client";

/**
 * The admin's Fonts address, `/fonts` under the Page Builder: the site's
 * Settings, opened on its Fonts tab. It moves there, so a saved `/fonts` link
 * shows the one screen that holds the site's fonts, with its own name in the
 * browser tab and its own menu item lit.
 *
 * Registered for those who may change the site's design (`update-site-style`),
 * the permission the Fonts tab is shown by and every font route asks.
 *
 * @module admin/fonts/FontsPage
 */
import { useEffect } from "react";

import { SETTINGS_FONTS_HREF } from "../../overview/contract";

/**
 * Moves to Settings, open on Fonts.
 *
 * @returns Nothing: Settings draws the screen
 */
export function FontsPage(): null {
  useEffect(() => {
    // In this entry's place, so Back leaves the screen rather than returning
    // to an address that only moves forward again.
    window.history.replaceState(window.history.state, "", SETTINGS_FONTS_HREF);
  }, []);
  return null;
}
