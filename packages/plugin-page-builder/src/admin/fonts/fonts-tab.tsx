"use client";

/**
 * Settings › Fonts: the site's fonts, drawn by the admin's Settings page and
 * by the builder's Settings dialog alike.
 *
 * It reads and writes through the same site-style client the editor does
 * (`useSiteStyle`, and the writers `SiteFontsScreen` owns), so a font added
 * here is in every font picker of the builder, and one added there is listed
 * here. The screen sits in the same Variables studio the Design panel wraps
 * it in, so it says where each font is used and sets the Headings and Body
 * text fonts as the builder does: both read one store.
 *
 * @module admin/fonts/fonts-tab
 */
import { usePluginClientConfig } from "@nextlyhq/plugin-sdk/admin";
import { useMemo, type JSX } from "react";

import { readSiteStyleRecord } from "../../site-style-record";
import { SiteFontsScreen } from "../editor/design/site-style-fonts";
import {
  offerableFaces,
  offerableTokens,
  renderedTokens,
  TokensStudio,
} from "../editor/design/site-style-studios";
import { PLUGIN_SOURCE } from "../editor/mount/stored-document";
import { useSiteStyle } from "../site-style-client";

/**
 * The site's fonts, read from the site's stored style over its code's.
 *
 * @param props.labelledBy - The heading that names the screen, where the page
 *   around it draws one; absent, the screen draws its own "Fonts" title
 * @returns The tab's content
 */
export function SiteFontsTab({
  labelledBy,
}: {
  labelledBy?: string;
}): JSX.Element {
  const config = usePluginClientConfig(PLUGIN_SOURCE);
  // The host's code-stated tier, under the stored one, as the editor reads
  // it: the faces the site's code supplies are listed and cannot be removed.
  const configSiteStyle = useMemo(
    () => readSiteStyleRecord(config?.siteStyle),
    [config]
  );
  const read = useSiteStyle(configSiteStyle);
  // The text styles Site text rows follow, so a font one draws is guarded
  // here as in the builder.
  const classes = read.siteStyle?.classes;
  return (
    // The builder's own tokens, so the screen draws as it does there.
    <div className="nx-builder-tokens nx-fonts-page">
      <TokensStudio
        merged={offerableTokens(read.siteStyle, read.pending, read.error)}
        supplied={configSiteStyle.tokens}
        pending={read.pending}
        {...(classes === undefined ? {} : { classes })}
      >
        <SiteFontsScreen
          {...(labelledBy === undefined ? {} : { labelledBy })}
          faces={offerableFaces(read.siteStyle, read.pending, read.error)}
          codeFaces={configSiteStyle.fonts}
          tokens={renderedTokens(read.siteStyle, read.pending, read.error)}
          absence={read.error !== null ? "failed" : "pending"}
          storedFaces={read.stored?.fonts}
          storedPending={read.pending}
          unreadableFonts={read.unreadableFonts}
        />
      </TokensStudio>
    </div>
  );
}
