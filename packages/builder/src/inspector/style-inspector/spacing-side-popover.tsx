"use client";

/**
 * A spacing row's picker: the row's value in a list button, which lists the
 * site's named spacing steps and "Custom…", and a number with its unit in
 * the button's place once "Custom…" is chosen.
 *
 * The list opens under the button as any list does, and nothing else is
 * drawn over the rows: no box, and no popup with its own controls. The
 * number commits as a field does, on Enter or on leaving it; Enter and
 * Escape put the list button back, focused.
 *
 * @module spacing-side-popover
 */
import type { SiteTokenSet, StyleValue } from "@nextlyhq/blocks-engine";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
} from "@nextlyhq/ui";
import * as React from "react";

import { isElement } from "../../canvas/dom-kind";
import { SPACING_ROW_WORDS } from "../../glossary/editor-words";
import type { StyleControl } from "../../styles/style-controls";

import { InheritedValue } from "./inherited-value";
import type { SpacingStep, SpacingSteps } from "./spacing-presets";
import type { CommitOutcome } from "./style-field-surroundings";
import { NumericField } from "./style-numeric-field";

/** The list's key for "Custom…", which no step's key can be. */
const CUSTOM = "custom";

/** What the button shows: the row's value, and whether it is the row's own. */
export interface ShownSpacing {
  /** "Roomy", "Custom · 24 px", "Normal · site default". */
  readonly text: string;
  /** Set on the block: the row's own, with a dot after it. */
  readonly own: boolean;
}

/** What the picker is given. */
export interface SpacingStepPickerProps {
  /** The id of the list button, which the row's label is for. */
  readonly id: string;
  /** The row's whole name, the list button's: "Padding top & bottom". */
  readonly name: string;
  readonly steps: SpacingSteps;
  readonly shown: ShownSpacing;
  /** The step the row holds, marked in the list; none for a custom value. */
  readonly chosen: string | undefined;
  /** The control of the row's first side, whose unit and bounds a number keeps. */
  readonly control: StyleControl;
  /** The number the row holds, for "Custom…" to start from. */
  readonly stored: StyleValue | undefined;
  readonly tokens: SiteTokenSet | undefined;
  /** The value in force, the number's hint while the row holds none. */
  readonly inForce: string | undefined;
  readonly describedBy: string | undefined;
  readonly disabled: boolean;
  readonly onStep: (step: SpacingStep) => CommitOutcome;
  readonly onNumber: (value: StyleValue | null) => CommitOutcome;
}

export function SpacingStepPicker(
  props: SpacingStepPickerProps
): React.JSX.Element {
  const { id, name, steps, shown } = props;
  const [custom, setCustom] = React.useState(false);
  const button = React.useRef<HTMLButtonElement>(null);
  // Focus goes back to the button once the number gives way to it by key.
  const refocus = React.useRef(false);
  React.useEffect(() => {
    if (custom || !refocus.current) return;
    refocus.current = false;
    button.current?.focus();
  }, [custom]);
  const leave = (focus: boolean): void => {
    refocus.current = focus;
    setCustom(false);
  };
  if (custom) {
    return <CustomNumber {...props} onLeave={leave} />;
  }
  const listed = [...steps.named, ...steps.more];
  const valueId = `${id}-value`;
  const dotId = `${id}-dot`;
  return (
    <Select
      // Nothing marked for a custom value or one in force, so "Custom…" and
      // every step can be chosen from it.
      value={props.chosen ?? ""}
      disabled={props.disabled}
      onValueChange={key => {
        if (key === CUSTOM) {
          setCustom(true);
          return;
        }
        const step = listed.find(each => each.key === key);
        if (step !== undefined) props.onStep(step);
      }}
    >
      <SelectTrigger
        ref={button}
        id={id}
        className="nx-spacing-row__picker"
        aria-label={name}
        // The value, and the dot's words where it has one, said after the
        // row's name.
        aria-describedby={[
          valueId,
          shown.own ? dotId : undefined,
          props.describedBy,
        ]
          .filter(each => each !== undefined)
          .join(" ")}
        data-inherited={shown.own ? undefined : ""}
      >
        <span id={valueId} className="nx-spacing-row__value">
          {shown.text}
        </span>
        {/* Set on the block: a dot after the value, before the arrow. */}
        {shown.own ? (
          <span
            id={dotId}
            className="nx-spacing-row__dot"
            role="img"
            aria-label={SPACING_ROW_WORDS.setOnBlock}
            title={SPACING_ROW_WORDS.setOnBlock}
          />
        ) : null}
      </SelectTrigger>
      <SelectContent className="nx-spacing-row__list">
        {steps.named.map(step => (
          <StepItem key={step.key} step={step} />
        ))}
        {steps.more.length === 0 ? null : <SelectSeparator />}
        {steps.more.map(step => (
          <StepItem key={step.key} step={step} />
        ))}
        <SelectSeparator />
        <SelectItem value={CUSTOM}>
          <span data-step-name="">{SPACING_ROW_WORDS.custom}</span>
        </SelectItem>
      </SelectContent>
    </Select>
  );
}

/** A step in the list: its name, then its size in a quieter tone. */
function StepItem({ step }: { step: SpacingStep }): React.JSX.Element {
  return (
    <SelectItem value={step.key}>
      <span className="nx-spacing-row__step">
        <span data-step-name="">{step.name}</span>
        {step.range === undefined ? null : (
          <small className="nx-spacing-row__range">{step.range}</small>
        )}
      </span>
    </SelectItem>
  );
}

/**
 * "Custom…": a number with its unit, written to the row's sides as it
 * commits. Enter, once its commit is kept, and Escape give the list button
 * back; leaving for anywhere outside it, its unit list included, does too.
 */
function CustomNumber({
  id,
  name,
  control,
  stored,
  tokens,
  inForce,
  describedBy,
  onNumber,
  onLeave,
}: SpacingStepPickerProps & {
  onLeave: (focus: boolean) => void;
}): React.JSX.Element {
  const numberId = `${id}-number`;
  const last = React.useRef<CommitOutcome | undefined>(undefined);
  React.useEffect(() => {
    document.getElementById(numberId)?.focus();
  }, [numberId]);
  return (
    <div
      className="nx-spacing-row__custom"
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault();
          onLeave(true);
        } else if (event.key === "Enter" && last.current !== "refused") {
          onLeave(true);
        }
      }}
      onBlur={event => {
        const to = event.relatedTarget;
        // Into the number's own unit list, drawn elsewhere on the page, is
        // still the number.
        const stays =
          isElement(to) &&
          (event.currentTarget.contains(to) ||
            to.closest('[role="listbox"], [role="menu"]') !== null);
        if (!stays && last.current !== "refused") onLeave(false);
      }}
    >
      <label htmlFor={numberId} className="nx-spacing-row__hidden">
        {name}
      </label>
      <InheritedValue.Provider value={inForce}>
        <NumericField
          id={numberId}
          control={control}
          stored={stored}
          tokens={tokens}
          actionName={name}
          describedBy={describedBy}
          offerVariables={false}
          onCommit={value => {
            last.current = onNumber(value);
            return last.current;
          }}
        />
      </InheritedValue.Provider>
    </div>
  );
}
