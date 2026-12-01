/**
 * The large swatch a colour's editor leads with, beside its name, and the
 * light value it paints: the one being typed or dragged while there is one,
 * as the Light field's own small swatch paints it, else the saved one.
 *
 * Apart from the editor only for that file's length.
 *
 * @module colour-large-swatch
 */
import type {
  SiteToken,
  SiteTokenSet,
  TokenMode,
} from "@nextlyhq/blocks-engine";
import * as React from "react";

import { colourHexOf } from "../../styles/style-colour";

import { swatchStyle } from "./variable-swatch";

/** How the editor's value fields hand a value under way to be drawn. */
type ValuePreview = (at: number, mode: TokenMode, text: string | null) => void;

/**
 * The editor's preview, wrapped to keep the light value under way of the
 * variable at `at`: each step the Light field draws is kept, and `null`,
 * said once it is written or let go, clears it.
 *
 * A step is kept with the saved value it was made over, and counts only
 * while that is still the saved one: a change from elsewhere, such as an
 * undo, ends it, as it resets the Light field itself.
 */
export function useLightDraft(
  at: number,
  token: SiteToken | undefined,
  previewValue: ValuePreview
): { readonly lightDraft: string | null; readonly preview: ValuePreview } {
  const saved = token?.values.light ?? "";
  const [draft, setDraft] = React.useState<{
    readonly text: string;
    readonly over: string;
  } | null>(null);
  return {
    lightDraft: draft !== null && draft.over === saved ? draft.text : null,
    preview: (where, mode, text) => {
      // An emptied field draws the saved value again, so it keeps no draft.
      if (where === at && mode === "light") {
        const next = text?.trim() ?? "";
        setDraft(next === "" ? null : { text: next, over: saved });
      }
      previewValue(where, mode, text);
    },
  };
}

/** The swatch itself: for sight only, as the name field beside it says. */
export function ColourLargeSwatch({
  value,
  tokens,
}: {
  /** The light value to paint: the draft, else the saved one. */
  value: string;
  tokens: SiteTokenSet;
}): React.JSX.Element {
  return (
    <span
      className="nx-vars__swatch nx-vars-editor__swatch-large"
      data-colour-swatch=""
      aria-hidden="true"
      style={swatchStyle(colourHexOf(value, tokens))}
    />
  );
}
