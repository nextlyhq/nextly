"use client";

/**
 * One row of Padding or Margin: its name, a picker showing what the row's
 * sides hold, and Reset beside it while they hold a value of their own.
 *
 * The picker lists the site's named spacing steps, each with its size, then
 * "Show all spacing values…" where some are for another kind of spacing,
 * which adds them to the open list, then "Custom…", kept in view at the
 * list's foot, which turns the picker into a number with its unit. Shown in
 * it: the step's name and a dot for a value set here ("Roomy"), "Custom ·
 * 24 px" for a number set here, and, greyed, the value in force with where it
 * comes from ("Normal · site default"). Units show only for a custom value;
 * the CSS names only while "Show CSS names" is on.
 *
 * @module spacing-side
 */
import type { SiteTokenSet, StyleValue } from "@nextlyhq/blocks-engine";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  TooltipProvider,
} from "@nextlyhq/ui";
import { RotateCcw } from "lucide-react";
import * as React from "react";

import { isElement, isInput } from "../../canvas/dom-kind";
import { PURPOSE_WORDS, SPACING_ROW_WORDS } from "../../glossary/editor-words";
import { ChromeTooltip } from "../../shared/chrome-tooltip";
import { escapeFieldEdit } from "../../store/field-edit";
import type { StyleControl } from "../../styles/style-controls";
import { CssHint, CssNamesLine, OWN_TOOLTIP } from "../css-hint";
import { useCssNames } from "../css-names-context";

import { InheritedValue } from "./inherited-value";
import type { CommitOutcome } from "./style-field-surroundings";
import { NumericField } from "./style-numeric-field";

/** One step a row's list offers. */
export interface SpacingStep {
  /** The list item's key: unique among the row's steps. */
  readonly key: string;
  readonly label: string;
  /** What choosing it writes to each of the row's sides. */
  readonly value: StyleValue;
  /** Its size beside its name, "48–80 px"; none for None. */
  readonly size: string | undefined;
}

/** A row's list: the steps first, then the site's other values after a line. */
export interface SpacingSteps {
  readonly lead: readonly SpacingStep[];
  /** None where the site's values are the steps themselves, with no line. */
  readonly rest: readonly SpacingStep[] | undefined;
  /** Those for another kind of spacing, added by "Show all spacing values…". */
  readonly more: readonly SpacingStep[];
}

/** The list item that turns the picker into a number, and a row holding one. */
export const CUSTOM = "custom";

/** The list item that adds the values left out to the open list. */
const SHOW_ALL = "show-all";

/** What a row is given. */
export interface SpacingRowProps {
  readonly id: string;
  /**
   * The id of the words saying why the group's last write was refused,
   * while one was: "Custom…"'s number is marked invalid and described by it.
   */
  readonly refusedBy?: string | undefined;
  /** The row's name: "Top & bottom". */
  readonly label: string;
  /** The logical sides the row writes, "blockStart blockEnd". */
  readonly sides: string;
  /** The row and its property, for its actions: "Top & bottom padding". */
  readonly actionName: string;
  /** What the picker shows: "Roomy", "Normal · site default", "Mixed". */
  readonly text: string;
  /** Whether the row holds a value of its own, marked and resettable. */
  readonly own: boolean;
  /** The list item the row holds, where it holds one. */
  readonly chosen: string | undefined;
  readonly steps: SpacingSteps;
  /** The first of the row's sides, which its custom number is typed as. */
  readonly control: StyleControl;
  /** A number of its own the row holds, which "Custom…" starts from. */
  readonly custom: StyleValue | undefined;
  /** The value in force, as the custom number's hint while it holds none. */
  readonly inForce: string | undefined;
  readonly tokens: SiteTokenSet | undefined;
  readonly readOnly: boolean;
  /** What Reset brings back, in its tooltip. */
  readonly resetWords: string;
  /** The CSS properties the row writes, printed while CSS names are shown. */
  readonly cssNames: readonly string[];
  /** What the property does, in words, leading the row's tooltip. */
  readonly summary: string | undefined;
  /** Where the value in force comes from, in full, for the tooltip. */
  readonly source: string | undefined;
  readonly onPick: (value: StyleValue) => CommitOutcome;
  readonly onReset: () => void;
}

export function SpacingRow(props: SpacingRowProps): React.JSX.Element {
  const { id, own } = props;
  const labelId = `${id}-label`;
  const [typing, setTyping] = React.useState(false);
  // The CSS the row writes is said only while CSS names are shown.
  const { shown: cssShown } = useCssNames();
  // Where focus goes once the number gives way to the picker again, or the
  // Reset pressed is gone: back to the picker, so the keyboard keeps its
  // place in the row.
  const row = React.useRef<HTMLDivElement>(null);
  const [refocus, setRefocus] = React.useState(0);
  React.useEffect(() => {
    if (refocus === 0) return;
    row.current?.querySelector<HTMLElement>('[role="combobox"]')?.focus();
  }, [refocus]);
  return (
    // What the setting does, then where the value in force comes from, on
    // hover or keyboard focus anywhere in the row.
    <CssHint
      summary={props.summary}
      details={props.source === undefined ? undefined : [props.source]}
      writes={cssShown ? props.cssNames.join(", ") : undefined}
    >
      <div
        ref={row}
        className="nx-spacing-row"
        data-own={own ? "" : undefined}
        data-control="spacing-row"
        // Which sides the row writes, whatever it is called on screen.
        data-sides={props.sides}
      >
        {/* A label for the picker, and for the number in its place. */}
        <label className="nx-spacing-row__label" id={labelId} htmlFor={id}>
          {props.label}
        </label>
        <div className="nx-spacing-row__line">
          {typing ? (
            <CustomNumber
              {...props}
              onDone={backToPicker => {
                setTyping(false);
                if (backToPicker) setRefocus(count => count + 1);
              }}
            />
          ) : (
            <StepPicker
              {...props}
              labelId={labelId}
              onCustom={() => setTyping(true)}
            />
          )}
          {own && !props.readOnly ? (
            <ResetRow
              name={props.actionName}
              words={props.resetWords}
              onReset={() => {
                props.onReset();
                setRefocus(count => count + 1);
              }}
            />
          ) : null}
        </div>
        <CssNamesLine id={`${id}-css`} names={props.cssNames} />
      </div>
    </CssHint>
  );
}

/**
 * The row's picker: what the row shows, with the dot for a value set here,
 * opening the list of steps and "Custom…". The list opens short each time;
 * "Show all spacing values…" is an item of it, so the arrow keys reach it as
 * they do "Custom…", and choosing it lengthens the list rather than closing it.
 */
function StepPicker(
  props: SpacingRowProps & { labelId: string; onCustom: () => void }
): React.JSX.Element {
  const { id, own, steps } = props;
  // Described by the CSS names only while they are shown under the row.
  const { shown: cssShown } = useCssNames();
  const [open, setOpen] = React.useState(false);
  const [all, setAll] = React.useState(false);
  // Set by the choice that must not close the list, for the close that the
  // select asks for straight after any choice.
  const staysOpen = React.useRef(false);
  const onOpenChange = (next: boolean) => {
    const kept = staysOpen.current;
    staysOpen.current = false;
    if (kept) return;
    setOpen(next);
    setAll(false);
  };
  const pick = (key: string) => {
    if (key === SHOW_ALL) {
      staysOpen.current = true;
      setAll(true);
      return;
    }
    if (key === CUSTOM) {
      props.onCustom();
      return;
    }
    const step = [...steps.lead, ...(steps.rest ?? []), ...steps.more].find(
      each => each.key === key
    );
    if (step !== undefined) props.onPick(step.value);
  };
  return (
    <Select
      // The step the row holds is marked in the list. A number of its own
      // marks nothing, so "Custom…" can be chosen again to change it; a row
      // whose sides differ holds no step.
      value={props.chosen === CUSTOM ? "" : (props.chosen ?? "")}
      onValueChange={pick}
      open={open}
      onOpenChange={onOpenChange}
      disabled={props.readOnly}
    >
      <SelectTrigger
        id={id}
        className="nx-spacing-row__picker"
        // The row's name, its value, and whether it is set here.
        aria-labelledby={[props.labelId, `${id}-value`, own ? `${id}-dot` : ""]
          .filter(Boolean)
          .join(" ")}
        aria-describedby={cssShown ? `${id}-css` : undefined}
      >
        <span
          id={`${id}-value`}
          className="nx-spacing-row__value"
          data-in-force={own ? undefined : ""}
        >
          {props.text}
        </span>
        {own ? (
          <span
            id={`${id}-dot`}
            className="nx-spacing-row__dot"
            role="img"
            aria-label={SPACING_ROW_WORDS.setHere}
          />
        ) : null}
      </SelectTrigger>
      <SelectContent
        className="nx-builder-tokens nx-spacing-row__list"
        // "Custom…" kept at the list's foot, in view however many steps the
        // site has: a person reaches it without scrolling the list, and the
        // keyboard still reaches it after the last step.
        footer={
          <SelectItem value={CUSTOM}>
            {SPACING_ROW_WORDS.custom}
            <span className="nx-spacing-row__size">
              {SPACING_ROW_WORDS.typeANumber}
            </span>
          </SelectItem>
        }
      >
        <StepItems steps={steps.lead} />
        {steps.rest === undefined ||
        steps.rest.length + steps.more.length === 0 ? null : (
          <SelectSeparator />
        )}
        <StepItems steps={steps.rest ?? []} />
        {all ? <StepItems steps={steps.more} takesFocus /> : null}
        {/* Only in an open list: a closed picker takes a typed letter as the
            item it starts, and this one is no value to take. */}
        {open && !all && steps.more.length > 0 ? (
          <SelectItem value={SHOW_ALL}>{PURPOSE_WORDS.showAll}</SelectItem>
        ) : null}
      </SelectContent>
    </Select>
  );
}

/** Focus an item as it is drawn. One function, so a redraw is not a new one. */
function focusDrawn(item: HTMLElement | null): void {
  item?.focus();
}

/** A part of the row's list: each step's name, then its size, quieter. */
function StepItems({
  steps,
  takesFocus = false,
}: {
  steps: readonly SpacingStep[];
  /**
   * Whether the first takes the focus as it is drawn: added in place of the
   * item that was focused, so the keyboard goes on from there.
   */
  takesFocus?: boolean;
}): React.JSX.Element {
  return (
    <>
      {steps.map((step, index) => (
        <SelectItem
          key={step.key}
          value={step.key}
          ref={takesFocus && index === 0 ? focusDrawn : undefined}
        >
          {step.label}
          {step.size === undefined ? null : (
            <span className="nx-spacing-row__size">{step.size}</span>
          )}
        </SelectItem>
      ))}
    </>
  );
}

/**
 * "Custom…": the row's number with its unit, in the picker's place. It
 * writes as it is typed, so the canvas follows; Enter or leaving it ends the
 * edit and brings the picker back, and Escape puts back what was there.
 */
function CustomNumber(
  props: SpacingRowProps & { onDone: (backToPicker: boolean) => void }
): React.JSX.Element {
  const box = React.useRef<HTMLDivElement>(null);
  // What the number's last write came to: a refused one keeps the number
  // open on what was typed, its refusal said under the rows, to correct.
  const outcome = React.useRef<CommitOutcome | undefined>(undefined);
  // Into the number at once: the author asked to type one.
  React.useEffect(() => {
    box.current?.querySelector("input")?.focus();
  }, []);
  return (
    <div
      ref={box}
      className="nx-spacing-row__custom"
      // Before the number's own Enter commits: the outcome read after it is
      // that commit's, or none where nothing changed.
      onKeyDownCapture={event => {
        if (event.key === "Enter") outcome.current = undefined;
      }}
      // After the number's own keys have committed its draft. Keys from a
      // list the number opened (its unit menu) are that list's own.
      onKeyDown={event =>
        customKeys(event, outcome.current === "refused", props.onDone)
      }
      onBlur={event => {
        const to = event.relatedTarget;
        if (!isElement(to)) {
          props.onDone(false);
          return;
        }
        // Leaving for a menu the number opened is not leaving it.
        if (
          event.currentTarget.contains(to) ||
          to.closest("[role=listbox]") !== null
        ) {
          return;
        }
        props.onDone(false);
      }}
    >
      <InheritedValue.Provider value={props.inForce}>
        <NumericField
          id={props.id}
          control={props.control}
          stored={props.custom}
          tokens={props.tokens}
          actionName={props.actionName}
          // Invalid while what it wrote was refused, and described by why.
          describedBy={props.refusedBy}
          offerVariables={false}
          onCommit={value => {
            outcome.current =
              value === null ? reset(props) : props.onPick(value);
            return outcome.current;
          }}
        />
      </InheritedValue.Provider>
    </div>
  );
}

/**
 * "Custom…"'s own keys, after the number's have committed its draft or put
 * it back. Enter in the number ends it, unless what it wrote was refused;
 * on the unit menu's trigger it opens the menu. The first Escape puts back
 * what was typed, the number still open; the next, or one with nothing
 * typed, closes it. Keys from a list the number opened are that list's own.
 */
function customKeys(
  event: React.KeyboardEvent<HTMLDivElement>,
  refused: boolean,
  onDone: (backToPicker: boolean) => void
): void {
  const at = isElement(event.target) ? event.target : null;
  if (at === null || !event.currentTarget.contains(at)) return;
  if (event.key === "Enter" && isInput(at)) {
    event.preventDefault();
    if (!refused) onDone(true);
    return;
  }
  if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
  event.preventDefault();
  if (escapeFieldEdit(at) !== "put-back") onDone(true);
}

/** A number emptied: the row's value cleared, as its Reset does. */
function reset(props: SpacingRowProps): CommitOutcome {
  if (!props.own) return "unchanged";
  props.onReset();
  return "applied";
}

/**
 * Reset, beside the picker: the row's own value taken off, so what the site
 * gives it shows again. Its words are its tooltip, and its name in full.
 */
function ResetRow({
  name,
  words,
  onReset,
}: {
  name: string;
  words: string;
  onReset: () => void;
}): React.JSX.Element {
  return (
    <TooltipProvider delayDuration={300}>
      <ChromeTooltip content={words}>
        <button
          type="button"
          className="nx-spacing-row__reset"
          aria-label={`Reset ${name}`}
          // Its own tooltip, so the row's does not open over it.
          {...{ [OWN_TOOLTIP]: "" }}
          onClick={onReset}
        >
          <RotateCcw size={14} aria-hidden="true" />
        </button>
      </ChromeTooltip>
    </TooltipProvider>
  );
}
