/**
 * The Text tab's "Screen sizes for fluid text": the two page widths every
 * fluid size grows between, "Starts growing at" (about a phone) and "Stops
 * growing at" (about a laptop), a bar from phone to laptop marking both, the
 * line that says fluid spacing grows between them too, and an example made
 * from the site's own sizes, so the two numbers mean something at a glance.
 *
 * Changing a width remakes every size made fluid in an editor, in the same
 * edit, so it saves and undoes as one.
 *
 * @module fluid-range-box
 */
import {
  tokenIdentity,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { Laptop, Smartphone } from "lucide-react";
import * as React from "react";

import { FLUID_WORDS, fluidExampleParts } from "../../glossary/editor-words";
import {
  fluidRange,
  nearestFluidSizes,
  type FluidRangeWidths,
  type FluidSizes,
} from "../../styles/fluid-size";

import { CodeValueMark, type CodeValueState } from "./code-value-mark";
import { SectionHeading, type SectionFold } from "./design-group-toggle";
import { FluidRangeFields } from "./fluid-popover";
import {
  fluidRangeOf,
  setFluidRange,
  typeScaleProperty,
  variableGroups,
} from "./tokens-studio";

/** The built-in largest heading's type size, the example's first choice. */
const HEADING_ONE = "font-size.h1";

/** What the example names Heading 1's type size, as Default text does. */
const HEADING_ONE_NAME = "Heading 1";

/** One fluid type size the example is made from. */
interface FluidExample {
  readonly name: string;
  readonly sizes: FluidSizes;
}

/**
 * The two sizes a type size grows between across `range`: the ones it was
 * made from, else what its value comes to at the range's two ends. Nothing
 * for a size that doesn't grow.
 */
function grownSizes(
  token: SiteToken,
  range: FluidRangeWidths
): FluidSizes | undefined {
  if (token.fluid !== undefined) return token.fluid;
  if (fluidRange(token.values.light) === undefined) return undefined;
  return nearestFluidSizes(token.values.light, range);
}

/**
 * The example's type size: Heading 1's while it is fluid, else the first
 * fluid one as the Text tab lists them; nothing while none is fluid.
 */
function fluidExampleOf(
  tokens: SiteTokenSet,
  range: FluidRangeWidths
): FluidExample | undefined {
  const sizes = (
    variableGroups(tokens).find(group => group.group === "type")?.entries ?? []
  ).flatMap(entry => {
    const token = tokens.tokens[entry.row.at];
    if (token === undefined || typeScaleProperty(token) !== "font-size") {
      return [];
    }
    const grown = grownSizes(token, range);
    return grown === undefined
      ? []
      : [{ identity: tokenIdentity(token), name: entry.label, sizes: grown }];
  });
  const headingOne = sizes.find(size => size.identity === HEADING_ONE);
  if (headingOne !== undefined) {
    return { name: HEADING_ONE_NAME, sizes: headingOne.sizes };
  }
  const first = sizes[0];
  return first === undefined
    ? undefined
    : { name: first.name, sizes: first.sizes };
}

/**
 * Where the range comes from when the site's code sets it: the code's
 * range, whether one changed here is in use in its place, and whether the
 * code locks it.
 */
export interface FluidRangeFromCode extends CodeValueState {
  /** The range the site's code sets. */
  readonly code: FluidRangeWidths;
}

/** What the box's fold is kept under in the author's folds. */
export const FLUID_RANGE_FOLD = "fluid-range";

/**
 * "Screen sizes for fluid text", in the Text tab. Given a fold, its heading
 * folds it, and while folded it shows the two widths ("360 → 1280px").
 */
export function FluidRangeBox({
  tokens,
  onChange,
  readOnly,
  fold,
  fromCode,
}: {
  tokens: SiteTokenSet;
  onChange: (tokens: SiteTokenSet) => void;
  readOnly: boolean;
  fold?: SectionFold | undefined;
  /** Where the range comes from, when the site's code sets it. */
  fromCode?: FluidRangeFromCode;
}): React.JSX.Element {
  const id = React.useId();
  // A range the code locks is shown, never changed here.
  const locked = fromCode?.locked === true;
  const range = fluidRangeOf(tokens);
  const example = fluidExampleOf(tokens, range);
  return (
    <section
      className="nx-vars__group nx-fluid-box"
      aria-labelledby={id}
      // Which group this is, for the panel finding the tab's first group.
      data-group={FLUID_RANGE_FOLD}
      data-folded={fold?.folded === true ? "" : undefined}
    >
      <div className="nx-vars__group-head">
        <SectionHeading
          id={id}
          heading={FLUID_WORDS.screenSizes}
          count={2}
          fold={fold}
          summary={`${String(range.min)} → ${String(range.max)}px`}
        />
      </div>
      {fold?.folded === true ? null : (
        <div className="nx-fluid-box__body">
          <FluidRangeFields
            range={range}
            onRange={next => onChange(setFluidRange(tokens, next))}
            readOnly={readOnly || locked}
          />
          {fromCode === undefined ? null : (
            <CodeValueMark
              state={fromCode}
              codeValue={`${String(fromCode.code.min)} → ${String(fromCode.code.max)}px`}
              {...(readOnly
                ? {}
                : {
                    onUseCode: () =>
                      onChange(setFluidRange(tokens, fromCode.code)),
                  })}
            />
          )}
          <RangeBar range={range} />
          <p className="nx-fluid-box__line">{FLUID_WORDS.spacingToo}</p>
          {example === undefined ? null : (
            <Example example={example} range={range} />
          )}
        </div>
      )}
    </section>
  );
}

/**
 * A bar from a phone to a laptop, each end marked with its width. For sight
 * only: the fields above say the same in words.
 */
function RangeBar({ range }: { range: FluidRangeWidths }): React.JSX.Element {
  return (
    <div className="nx-fluid-box__bar" aria-hidden="true">
      <span className="nx-fluid-box__end">
        <Smartphone className="nx-fluid-box__phone" size={14} />
        <span className="nx-fluid-box__mark">{`${String(range.min)}px`}</span>
      </span>
      <span className="nx-fluid-box__track" />
      <span className="nx-fluid-box__end">
        <span className="nx-fluid-box__mark">{`${String(range.max)}px`}</span>
        <Laptop className="nx-fluid-box__laptop" size={14} />
      </span>
    </div>
  );
}

/** "For example, Heading 1 is 32px on a 360px screen and grows to 48px…" */
function Example({
  example,
  range,
}: {
  example: FluidExample;
  range: FluidRangeWidths;
}): React.JSX.Element {
  const [before, small, middle, large, after] = fluidExampleParts(
    example.name,
    example.sizes.small,
    example.sizes.large,
    range
  );
  return (
    <p className="nx-fluid-box__example">
      {before}
      <b>{small}</b>
      {middle}
      <b>{large}</b>
      {after}
    </p>
  );
}
