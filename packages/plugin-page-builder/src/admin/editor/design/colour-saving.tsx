"use client";

/**
 * "Save as color" in a block's colour picker, the editor's host half: the
 * colour stored as a new one of the site's colours, through the same
 * site-style save every Design edit goes through, provided once around the
 * shell, since a block's picker sits away from the Design panel.
 *
 * Stored at once rather than at the author's pause: the field is connected
 * to the new colour only once it is stored, so the page never refers to a
 * colour the site does not have. Like any site-style save it is a step of
 * the editor's undo history of its own, before the field's.
 *
 * Offered only to an author who may change the site's design, and only
 * once the site style has been read, so the colour is added to the colours
 * the site has rather than to a set that is still on its way.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/design/colour-saving
 */
import { resolveSiteTokens } from "@nextlyhq/blocks-engine";
import {
  SaveColourVariableContext,
  withSavedColour,
  type SaveColourVariable,
} from "@nextlyhq/builder/shell";
import { useCan } from "@nextlyhq/plugin-sdk/client";
import { useCallback, useRef, type ReactNode } from "react";

import { tokenOverrideOf } from "../../../site-style";
import { useSaveSiteStyle } from "../../site-style-client";
import type { EditorView } from "../editor-view";

import { offerableTokens } from "./site-style-studios";

/** What the provider reads from the editor's view. */
type ColourSavingView = Pick<
  EditorView,
  "canvasSiteStyle" | "siteStylePending" | "siteStyleError" | "configSiteStyle"
>;

/** Provides "Save as color" to every colour picker in `children`. */
export function EditorColourSaving({
  view,
  children,
}: {
  view: ColourSavingView;
  children: ReactNode;
}): React.JSX.Element {
  const mayChange = useCan("update-site-style");
  const { save } = useSaveSiteStyle();
  const merged = offerableTokens(
    view.canvasSiteStyle,
    view.siteStylePending,
    view.siteStyleError
  );
  // Read when the author presses, which may be after renders this one
  // missed.
  const latest = useRef({ merged, supplied: view.configSiteStyle?.tokens });
  latest.current = { merged, supplied: view.configSiteStyle?.tokens };
  const saveColour = useCallback<SaveColourVariable>(
    async colour => {
      const { merged: now, supplied } = latest.current;
      if (now === undefined) return undefined;
      // As the Variables tab stores an edit: the set as the canvas resolves
      // it, stored as what differs from the site's own code, merged onto the
      // section as stored now from the set it was made from.
      const baseline = resolveSiteTokens(supplied);
      const editable = resolveSiteTokens(now);
      const { tokens, identity } = withSavedColour(editable, colour);
      const result = await save("tokens", tokenOverrideOf(baseline, tokens), {
        base: tokenOverrideOf(baseline, editable),
      });
      return result.saved && identity !== "" ? identity : undefined;
    },
    [save]
  );
  const offered = mayChange && merged !== undefined;
  return (
    <SaveColourVariableContext.Provider
      value={offered ? saveColour : undefined}
    >
      {children}
    </SaveColourVariableContext.Provider>
  );
}
