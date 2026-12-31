"use client";

/**
 * What the editor lends the inspector for a block's own custom CSS: the page
 * builder's one checker, for a person who may change the site's settings,
 * the permission site code is held to.
 *
 * The answer is the site settings read's own, `mayManageSite`. Until it has
 * answered yes, the read still pending or failed among them, nothing is
 * lent: the inspector then draws no Custom CSS section and never shows the
 * CSS, so it is never shown on a guess. A role without "Edit code" is lent
 * nothing either, as the server refuses its write. The server judges every
 * write again.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/inspector/block-custom-css
 */
import type { BlockCustomCssAccess } from "@nextlyhq/builder";
import { editAllowed, type EditorAllowedEdits } from "@nextlyhq/builder/shell";
import { usePluginRoute } from "@nextlyhq/plugin-sdk/admin";

import {
  PAGE_BUILDER_PLUGIN_NAME,
  SITE_SETTINGS_ROUTE_PATH,
  type SiteSettingsRead,
} from "../../../library-contract";
import {
  checkCustomCss,
  customCssProblemText,
} from "../../../site-code/css-check";

/**
 * The checker as the inspector calls it: each refused line in the words the
 * site's other CSS boxes use ("Line 3: …"). One value, so a person's answer
 * arriving again lends the same access.
 */
const BLOCK_CUSTOM_CSS: BlockCustomCssAccess = {
  check: css => checkCustomCss(css, "block").map(customCssProblemText),
};

/**
 * The access to lend, or `undefined` unless the read says yes and the
 * person's role may edit code (`allowed`, the kinds of change it lets them
 * make): the server asks both of a write to a block's CSS.
 */
export function useBlockCustomCss(
  allowed: EditorAllowedEdits
): BlockCustomCssAccess | undefined {
  const read = usePluginRoute<SiteSettingsRead>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: SITE_SETTINGS_ROUTE_PATH,
  });
  return read.data?.mayManageSite === true && editAllowed(allowed, "code")
    ? BLOCK_CUSTOM_CSS
    : undefined;
}
