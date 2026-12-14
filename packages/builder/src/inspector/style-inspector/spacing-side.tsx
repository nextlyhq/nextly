"use client";

/**
 * One row of Padding or Margin in Style › Spacing: a name ("Top & bottom",
 * "Sides", or one side), the picker of the site's named spacing steps
 * (`spacing-side-popover.tsx`), and beside a value set on the block, a dot
 * and Reset.
 *
 * A row with no value of its own shows the value in force, greyed, with
 * where it comes from ("Normal · site default"), never a blank or a dash.
 * Units show only for a custom value ("Custom · 24 px"); a step reads as
 * its name. The CSS the row writes is printed under it only while "Show CSS
 * names" is on, and said in its tooltip only then.
 *
 * @module spacing-side
 */
import type { SiteTokenSet, StyleValue } from "@nextlyhq/blocks-engine";
import { TooltipProvider } from "@nextlyhq/ui";
import { RotateCcw } from "lucide-react";
import * as React from "react";

import {
  setStepWords,
  SPACING_ROW_WORDS,
  spacingInForce,
} from "../../glossary/editor-words";
import { ChromeTooltip } from "../../shared/chrome-tooltip";
import type { StyleControl } from "../../styles/style-controls";
import { CssNamesLine, HintContent } from "../css-hint";
import { useCssNames } from "../css-names-context";

import {
  stepText,
  type SpacingStep,
  type SpacingSteps,
} from "./spacing-presets";
import { SpacingStepPicker, type ShownSpacing } from "./spacing-side-popover";
import {
  TokenPrefixContext,
  type CommitOutcome,
  type EditedAddress,
  type ProvenanceAnswer,
} from "./style-field-surroundings";
import { describeProvenance } from "./style-provenance-indicators";

/**
 * The panel's "Apply to" memory, from when a side's popover could write to
 * several sides. The rows write to the sides they name, so there is nothing
 * to remember; kept as the provider the panel mounts, holding nothing.
 */
export function SpacingApplyToProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return <>{children}</>;
}

/** One side as a row reads it. */
export interface SideReading {
  readonly control: StyleControl;
  /** What the block stores at this side, at the edited address. */
  readonly own: StyleValue | undefined;
  /** Where the side's value in force comes from. */
  readonly answer: ProvenanceAnswer | undefined;
  /** Whether a Section's stored preset pads this side. */
  readonly preset: boolean;
}

/** Whether a side holds a value set on the block: its own, or the preset's. */
export function heldOnBlock(side: SideReading): boolean {
  return side.own !== undefined || side.preset;
}

/** The value a side shows, as CSS or as stored: its own, else the one in force. */
export function shownValue(side: SideReading): StyleValue | string | undefined {
  if (side.own !== undefined) return side.own;
  const provenance = side.answer?.provenance;
  return provenance?.kind === "inherited" || provenance?.kind === "authored"
    ? provenance.entry.value
    : undefined;
}

/**
 * What a row shows of its first side: the step or custom value it holds,
 * or the value in force and where it comes from. Nothing anywhere setting a
 * side, it is no space, from the default.
 */
export function rowReading(
  side: SideReading,
  steps: SpacingSteps,
  editing: EditedAddress,
  tokenPrefix: string
): ShownSpacing & { readonly step: SpacingStep | undefined } {
  const value = shownValue(side);
  const read =
    value === undefined ? undefined : stepText(value, steps, tokenPrefix);
  if (heldOnBlock(side) && read !== undefined) {
    return {
      text: read.step === undefined ? read.text : setStepWords(read.step),
      own: true,
      step: read.step,
    };
  }
  if (read === undefined) {
    return {
      text: spacingInForce(SPACING_ROW_WORDS.none, SPACING_ROW_WORDS.noSource),
      own: false,
      step: undefined,
    };
  }
  const described = describeProvenance(
    side.answer?.provenance,
    editing,
    side.control.leaf.descendant,
    tokenPrefix
  );
  const source = described?.kind === "inherited" ? described.source : undefined;
  return {
    text: source === undefined ? read.text : spacingInForce(read.text, source),
    own: false,
    step: read.step,
  };
}

/** What a row is given. */
export interface SpacingRowProps {
  /** The row's name: "Top & bottom", "Sides", "Top". */
  readonly label: string;
  /** The property's name, which the row's whole name starts with: "Padding". */
  readonly propertyLabel: string;
  /** What the property does, in words, for the row's tooltip. */
  readonly summary: string | undefined;
  /** The sides the row sets, as one value: one or two. */
  readonly sides: readonly SideReading[];
  /** Its two sides hold different values: it reads "Mixed", no step marked. */
  readonly mixed: boolean;
  readonly steps: SpacingSteps;
  readonly editing: EditedAddress;
  readonly tokens: SiteTokenSet | undefined;
  readonly readOnly: boolean;
  /** Writes values (or clears, as `null`) to sides of the property, as one edit. */
  readonly onWrite: (
    sets: readonly { path: readonly string[]; value: StyleValue | null }[]
  ) => CommitOutcome;
  /** Takes the stored preset off the row's sides, keeping the rest as drawn. */
  readonly onResetPreset: (paths: readonly (readonly string[])[]) => void;
}

export function SpacingRow(props: SpacingRowProps): React.JSX.Element | null {
  const { label, sides, steps, editing } = props;
  const id = React.useId();
  const tokenPrefix = React.useContext(TokenPrefixContext);
  const { shown: namesShown } = useCssNames();
  const [first] = sides;
  if (first === undefined) return null;
  const name = `${props.propertyLabel} ${label.toLowerCase()}`;
  const reading = props.mixed
    ? {
        text: SPACING_ROW_WORDS.mixed,
        own: sides.some(heldOnBlock),
        step: undefined,
      }
    : rowReading(first, steps, editing, tokenPrefix);
  const paths = sides.map(side => side.control.path);
  const names = sides.map(side => side.control.leaf.cssProperty);
  const namesId = `${id}-css`;
  const described = describeProvenance(
    first.answer?.provenance,
    editing,
    first.control.leaf.descendant,
    tokenPrefix
  );
  const reset = (): void => {
    const own = sides.filter(side => side.own !== undefined);
    if (own.length > 0) {
      props.onWrite(
        own.map(side => ({ path: side.control.path, value: null }))
      );
    }
    if (sides.some(side => side.preset)) props.onResetPreset(paths);
  };
  return (
    <div
      className="nx-spacing-row"
      data-spacing-row=""
      // The sides it writes, by their stored names: "blockStart blockEnd".
      data-sides={paths.map(path => path.join(".")).join(" ")}
    >
      <TooltipProvider delayDuration={300}>
        <ChromeTooltip
          content={
            <HintContent
              summary={props.summary}
              details={
                !reading.own && !props.mixed && described?.kind === "inherited"
                  ? [described.full]
                  : []
              }
              // The CSS only while CSS names are shown.
              writes={namesShown ? names.join(", ") : undefined}
            />
          }
        >
          <label htmlFor={id} className="nx-spacing-row__label">
            {label}
          </label>
        </ChromeTooltip>
      </TooltipProvider>
      <div className="nx-spacing-row__line">
        <div className="nx-spacing-row__pick">
          <SpacingStepPicker
            id={id}
            name={name}
            steps={steps}
            shown={reading}
            chosen={
              props.mixed || (first.own === undefined && !first.preset)
                ? undefined
                : reading.step?.key
            }
            control={first.control}
            stored={typeof first.own === "string" ? first.own : undefined}
            tokens={props.tokens}
            inForce={
              reading.own ? undefined : (reading.step?.range ?? reading.text)
            }
            describedBy={namesShown ? namesId : undefined}
            disabled={props.readOnly}
            onStep={step =>
              props.onWrite(paths.map(path => ({ path, value: step.value })))
            }
            onNumber={value =>
              props.onWrite(paths.map(path => ({ path, value })))
            }
          />
        </div>
        {reading.own && !props.readOnly ? (
          <TooltipProvider delayDuration={300}>
            <ChromeTooltip content={SPACING_ROW_WORDS.resetToDefault}>
              <button
                type="button"
                className="nx-style-inspector__breakpoint-action nx-spacing-row__reset"
                data-action="reset"
                aria-label={`Reset ${name}`}
                onClick={reset}
              >
                <RotateCcw size={14} aria-hidden="true" />
              </button>
            </ChromeTooltip>
          </TooltipProvider>
        ) : null}
      </div>
      <CssNamesLine id={namesId} names={names} />
    </div>
  );
}
