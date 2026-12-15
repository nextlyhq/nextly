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
import { useContext, useEffect, useMemo, useRef, type JSX } from "react";

import { readSiteStyleRecord } from "../../site-style-record";
import { SiteFontsScreen } from "../editor/design/site-style-fonts";
import { RemountOnStyleReplay } from "../editor/design/site-style-history";
import {
  offerableFaces,
  offerableTokens,
  renderedTokens,
  TokensStudio,
} from "../editor/design/site-style-studios";
import { PLUGIN_SOURCE } from "../editor/mount/stored-document";
import {
  sameSection,
  SiteStyleHistoryContext,
  useSiteStyle,
} from "../site-style-client";

/**
 * Has the builder's other surfaces read the variables afresh once this tab
 * goes, where they changed while it was drawn.
 *
 * The Design panel stays mounted behind Settings, and its studio shows its
 * own copy of the variables once one was edited there: a font given another
 * job here would leave Design showing the earlier one. What was saved here is
 * drawn over the read at once, so nothing has to land first. Outside an
 * editor there is no such surface.
 */
function useOthersFollow(tokens: unknown): void {
  const history = useContext(SiteStyleHistoryContext);
  const now = useRef({ history, tokens });
  useEffect(() => {
    now.current = { history, tokens };
  });
  // What the site held as the tab was first drawn with it read.
  const first = useRef<{ tokens: unknown } | null>(null);
  const read = tokens !== undefined;
  useEffect(() => {
    if (read) first.current ??= { tokens: now.current.tokens };
  }, [read]);
  useEffect(
    () => () => {
      const { history: editor, tokens: last } = now.current;
      if (first.current === null) return;
      if (!sameSection(first.current.tokens, last)) editor?.rewritten?.();
    },
    []
  );
}

/**
 * The site's fonts, read from the site's stored style over its code's.
 *
 * The screen draws its own "Fonts" title, the tab's.
 *
 * @returns The tab's content
 */
export function SiteFontsTab(): JSX.Element {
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
  useOthersFollow(read.siteStyle?.tokens);
  return (
    // The builder's own tokens, so the screen draws as it does there.
    <div className="nx-builder-tokens nx-fonts-page">
      {/* The studio holds its own copy of the variables, so a discard of
          design changes, which keeps Settings and its other tabs' drafts,
          draws this tab afresh: kept, its next edit would write back the
          value put away. */}
      <RemountOnStyleReplay>
        <TokensStudio
          merged={offerableTokens(read.siteStyle, read.pending, read.error)}
          code={configSiteStyle}
          pending={read.pending}
          {...(classes === undefined ? {} : { classes })}
        >
          <SiteFontsScreen
            faces={offerableFaces(read.siteStyle, read.pending, read.error)}
            codeFaces={configSiteStyle.fonts}
            tokens={renderedTokens(read.siteStyle, read.pending, read.error)}
            absence={read.error !== null ? "failed" : "pending"}
            storedFaces={read.stored?.fonts}
            storedPending={read.pending}
            unreadableFonts={read.unreadableFonts}
          />
        </TokensStudio>
      </RemountOnStyleReplay>
    </div>
  );
}
