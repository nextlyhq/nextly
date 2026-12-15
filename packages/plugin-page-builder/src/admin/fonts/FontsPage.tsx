"use client";

/**
 * The admin's Fonts page, at Page Builder → Fonts: the site's Settings,
 * opened on its Fonts tab, so the Fonts menu item and a `/fonts` link land on
 * the one screen that holds the site's fonts.
 *
 * Registered for those who may change the site's design (`update-site-style`),
 * the permission the Fonts tab is shown by and every font route asks. It is
 * the way into Settings for someone who may change the design but not
 * manage the site, whom the Settings menu item, gated on managing the site,
 * is not listed for.
 *
 * @module admin/fonts/FontsPage
 */
import type { JSX } from "react";

import { PageBuilderSettingsPage } from "../settings/SettingsPage";

/**
 * Page Builder → Fonts.
 *
 * @returns Settings, open on Fonts
 */
export function FontsPage(): JSX.Element {
  return <PageBuilderSettingsPage initialTab="fonts" />;
}
