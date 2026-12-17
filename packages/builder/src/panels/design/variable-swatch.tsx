/**
 * How a colour variable's two values are drawn beside its name: a small
 * swatch for light and one for dark, in that order.
 *
 * One drawing for every list of colour variables, Design's Variables tab and
 * the inspector's colour picker among them, so a variable looks the same
 * wherever an author meets it.
 *
 * The other row previews are here too, each drawn as what it previews: a
 * spacing's bar as long as its value, a radius as a corner wearing it, a
 * shadow on a small card, and the content width against the screen's.
 *
 * @module variable-swatch
 */
import type * as React from "react";

import { fluidRange, pxAtWidth } from "../../styles/fluid-size";

/** A swatch painted through a custom property, or the empty swatch. */
export function swatchStyle(
  colour: string | undefined
): React.CSSProperties | undefined {
  return colour === undefined
    ? undefined
    : ({ "--nx-swatch": colour } as React.CSSProperties);
}

/**
 * The light and dark swatches, each painted with a colour resolved by the
 * caller, or left as the empty swatch when nothing could be resolved. For
 * sight only: a list that draws these says the values in words itself.
 */
export function ColourPair({
  light,
  dark,
}: {
  light: string | undefined;
  dark: string | undefined;
}): React.JSX.Element {
  return (
    <span className="nx-vars__pair" aria-hidden="true">
      <span
        className="nx-vars__swatch nx-vars__swatch--mode"
        data-mode="light"
        style={swatchStyle(light)}
      />
      <span
        className="nx-vars__swatch nx-vars__swatch--mode"
        data-mode="dark"
        style={swatchStyle(dark)}
      />
    </span>
  );
}

/** How long a spacing bar may be, in px: the room a row has for it. */
export const BAR_TRACK = 72;

/** A spacing bar's parts, in px, and whether the value runs past the row. */
export interface BarLengths {
  /** Drawn solid: the value, or a fluid value's smallest. */
  readonly solid: number;
  /** Drawn faded after it: the rest of a fluid value, to its largest. */
  readonly faded: number;
  /** The value is longer than the row, so the bar ends with a mark. */
  readonly longer: boolean;
}

/**
 * A spacing bar, one px for each px of the value, so a 64px bar is four
 * times a 16px one. A value longer than the row draws to its end and says
 * so with the longer mark.
 */
export function barLengths(min: number, max: number = min): BarLengths {
  const low = Math.max(0, Math.min(min, max));
  const high = Math.max(low, min, max);
  const solid = Math.min(low, BAR_TRACK);
  return {
    solid: Math.round(solid),
    faded: Math.round(Math.min(high, BAR_TRACK) - solid),
    longer: high > BAR_TRACK,
  };
}

/** A spacing value's bar, measured at the canvas's width. */
export function SpacingBar({
  value,
  width,
}: {
  value: string;
  /** The canvas's width, which a value in `vw` is measured at. */
  width: number;
}): React.JSX.Element | null {
  const range = fluidRange(value);
  const px = range === undefined ? pxAtWidth(value, width) : undefined;
  if (range === undefined && px === undefined) return null;
  const bar =
    range === undefined
      ? barLengths(px ?? 0)
      : barLengths(range.minPx, range.maxPx);
  return (
    <span className="nx-vars__bar" aria-hidden="true">
      <span
        className="nx-vars__bar-solid"
        style={{ width: `${String(bar.solid)}px` }}
      />
      {bar.faded > 0 ? (
        <span
          className="nx-vars__bar-faded"
          style={{ width: `${String(bar.faded)}px` }}
        />
      ) : null}
      {bar.longer ? <span className="nx-vars__bar-longer">›</span> : null}
    </span>
  );
}

/** The largest corner the preview draws as a curve; past it, a pill. */
const CORNER_PX = 18;

/** A radius big enough to round a whole side reads as a pill. */
const PILL_PX = 999;

/** A radius as one corner wearing it, or a pill for a pill radius. */
export function RadiusCorner({
  value,
  width,
}: {
  value: string;
  width: number;
}): React.JSX.Element {
  const px = pxAtWidth(value, width);
  const pill = px !== undefined && px >= PILL_PX;
  return (
    <span className="nx-vars__kind" aria-hidden="true">
      <span
        className="nx-vars__corner"
        data-pill={pill ? "" : undefined}
        style={
          pill
            ? undefined
            : {
                borderTopLeftRadius:
                  px === undefined
                    ? value
                    : `${String(Math.min(px, CORNER_PX))}px`,
              }
        }
      />
    </span>
  );
}

/** A shadow as a small card wearing it. */
export function ShadowCard({ value }: { value: string }): React.JSX.Element {
  return (
    <span className="nx-vars__kind" aria-hidden="true">
      <span className="nx-vars__shadow-card" style={{ boxShadow: value }} />
    </span>
  );
}

/**
 * The content width as a bar inside the screen's: the share of the canvas's
 * width the content takes, all of it where the content is wider.
 */
export function ContentWidthBar({
  px,
  screen,
}: {
  px: number;
  /** The canvas's width. */
  screen: number;
}): React.JSX.Element {
  const share = screen > 0 ? Math.min(1, Math.max(0, px / screen)) : 1;
  return (
    <span className="nx-vars__width" aria-hidden="true">
      <span
        className="nx-vars__width-content"
        style={{ width: `${String(Math.round(share * 1000) / 10)}%` }}
      />
    </span>
  );
}
