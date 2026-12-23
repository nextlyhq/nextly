"use client";

/**
 * The value controls a variable's editor draws, one for each kind of value.
 *
 * A size is the block panel's own numeric field, a number beside its unit
 * menu, so a length is edited the same way wherever it is set. A line height
 * is a plain number read as a multiple of the text size, with an offer of
 * pixels when the number is too large to be meant as a multiple. Anything
 * else is a text field. Every field commits on blur or Enter, never per
 * keystroke, because a variable is read by the whole site. Given `onPreview`,
 * what is typed, picked or pointed at meanwhile is offered to be drawn on the
 * canvas, and the end of the edit is said before its one commit.
 *
 * @module variable-value-controls
 */
import {
  emitTokenBlocks,
  getStyleProperty,
  resolveTokenPrefix,
  tokenCustomProperty,
  tokenIdentity,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nextlyhq/ui";
import * as React from "react";

import { isElement, isInput } from "../../canvas/dom-kind";
import {
  customFluidSizes,
  FIXED_KEEPS_WORDS,
  FLUID_WORDS,
} from "../../glossary/editor-words";
import { SegmentChoices } from "../../inspector/segment-choices";
import { InheritedValue } from "../../inspector/style-inspector/inherited-value";
import {
  TypesLiveContext,
  type CommitOutcome,
} from "../../inspector/style-inspector/style-field-surroundings";
import { NumericField } from "../../inspector/style-inspector/style-numeric-field";
import {
  DEFAULT_FLUID_RANGE,
  fluidRange,
  nearestFluidSizes,
  type FluidRangeWidths,
  type FluidSizes,
} from "../../styles/fluid-size";
import {
  styleControlsFor,
  type StyleControl,
} from "../../styles/style-controls";
import { CSS_NUMBER, lineHeightAsPixels } from "../../styles/style-numeric";

import {
  FluidSizeFields,
  startingSizes,
  type FluidHook,
} from "./fluid-popover";
import { FontWeightItems } from "./font-choice-menu";
import { FontChoicesContext, FontFamilyField } from "./font-family-field";
import { NAMED_WEIGHTS, weightName, weightsDrawn } from "./font-library";
import { typeScaleProperty } from "./tokens-studio";

/** What every value field is given. */
export interface ValueFieldProps {
  label: string;
  value: string;
  readOnly: boolean;
  /** The id of the reason, while this field holds a value that was refused. */
  refusedBy?: string | undefined;
  onCommit: (value: string) => void;
  /**
   * Draws a value on the canvas while it is typed or picked, before the one
   * write the edit ends with; `null` once the edit ends, said before that
   * write. Absent, a field only commits.
   */
  onPreview?: ((text: string | null) => void) | undefined;
  /**
   * The CSS this value writes, shown on hover over a control that writes it
   * in other words: a number and a unit menu.
   */
  css?: string | undefined;
  /** Which of the variable's values this field edits. */
  mode?: "light" | "dark";
  /** What an empty field shows: what CSS draws with nothing set. */
  placeholder?: string | undefined;
  /**
   * The label is said to assistive technology but not drawn: a value of a
   * kind with no dark value needs no "Light" beside it.
   */
  labelHidden?: boolean | undefined;
}

/** A field label's class: drawn, or said only to assistive technology. */
function labelClass(hidden: boolean | undefined): string {
  return hidden === true ? "nx-sr-only" : "nx-vars-editor__label";
}

/**
 * The declaration a variable's value writes into the site's stylesheet: its
 * custom property, under the site's prefix, and the value. Named by the
 * engine's own rules, the ones the stylesheet is written with.
 */
export function variableCss(
  tokens: SiteTokenSet,
  token: SiteToken,
  value: string
): string {
  const { prefix } = resolveTokenPrefix(tokens.prefix);
  return `${tokenCustomProperty(tokenIdentity(token), prefix)}: ${value}`;
}

/**
 * Closes the variable's editor for a control that sends the author elsewhere
 * in the panel, such as a font's "Manage fonts…", without handing focus back
 * to the row: the place the author is sent to takes it. Absent outside an
 * editor.
 */
export const CloseVariableEditor: React.Context<(() => void) | undefined> =
  React.createContext<(() => void) | undefined>(undefined);

/**
 * Where a variable's editor hands a value to draw on the canvas before it is
 * written: the whole set with the value in it, or `null` to draw what is
 * stored again. The host draws it without storing it, since a variable is
 * read by the whole site and a write per keystroke would publish half-typed
 * values. Absent, nothing is drawn until the value is written.
 */
export const VariablePreview: React.Context<
  ((tokens: SiteTokenSet | null) => void) | undefined
> = React.createContext<((tokens: SiteTokenSet | null) => void) | undefined>(
  undefined
);

/**
 * The id of the line a form says its reasons in, for the fields of a value
 * still being made. An emptied field there holds no value and stays empty,
 * and a field left showing a value that was refused stays marked until it is
 * corrected, whatever else the form is given: the form adds what is on
 * screen, or nothing. Absent around a stored value, whose emptied field
 * shows what is stored again.
 */
export const ValueBeingMade: React.Context<string | undefined> =
  React.createContext<string | undefined>(undefined);

/**
 * What a field shows: the author's typing, until the stored value changes
 * underneath it (a reset, a refused save, an undo), which replaces it.
 *
 * A field keyed by its value would do the second by remounting, and would
 * then also remount after its own commit and drop the focus it had.
 */
export function useDraft(value: string): [string, (next: string) => void] {
  const [draft, setDraft] = React.useState(value);
  const [shown, setShown] = React.useState(value);
  if (shown !== value) {
    setShown(value);
    setDraft(value);
  }
  return [draft, setDraft];
}

/** A text field that commits when it loses focus or on Enter. */
function TextValue({
  label,
  value,
  readOnly,
  refusedBy,
  onCommit,
  onPreview,
  labelHidden,
}: ValueFieldProps): React.JSX.Element {
  const id = React.useId();
  return (
    <div className="nx-vars-editor__field">
      <label className={labelClass(labelHidden)} htmlFor={id}>
        {label}
      </label>
      <CommitInput
        id={id}
        value={value}
        readOnly={readOnly}
        refusedBy={refusedBy}
        onCommit={onCommit}
        onPreview={onPreview}
      />
    </div>
  );
}

/**
 * A value field that commits on blur or Enter, and only a real change: an
 * empty field or the value it already holds writes nothing. While it holds a
 * refused value, the value it held before is committed too, since putting it
 * back is how the author answers the refusal. A text style's letter
 * spacing is typed in one too.
 *
 * Given `onPreview`, each keystroke is offered to be drawn, and the end of
 * the edit is said before its commit, so the host draws what is stored again
 * when the edit writes nothing.
 */
export function CommitInput({
  id,
  label,
  value,
  placeholder,
  readOnly,
  refusedBy,
  onCommit,
  onEmptied,
  onPreview,
}: {
  id?: string;
  /** The field's name where no visible label points at it. */
  label?: string;
  value: string;
  placeholder?: string;
  readOnly: boolean;
  refusedBy?: string | undefined;
  onCommit: (value: string) => void;
  /** The field was left empty, where that says something of its own. */
  onEmptied?: (() => void) | undefined;
  onPreview?: ((text: string | null) => void) | undefined;
}): React.JSX.Element {
  const [draft, setDraft] = useDraft(value);
  const commit = (next: string): void => {
    onPreview?.(null);
    if (readOnly) return;
    if (next.trim() === "") {
      onEmptied?.();
      return;
    }
    if (next.trim() !== value || refusedBy !== undefined) onCommit(next);
  };
  return (
    <Input
      id={id}
      aria-label={label}
      // A value, not words: no list of earlier entries over the field.
      autoComplete="off"
      aria-invalid={refusedBy === undefined ? undefined : true}
      aria-describedby={refusedBy}
      className="nx-vars-editor__mono"
      value={draft}
      placeholder={placeholder}
      onChange={event => {
        setDraft(event.currentTarget.value);
        if (!readOnly) onPreview?.(event.currentTarget.value);
      }}
      readOnly={readOnly}
      onBlur={event => commit(event.currentTarget.value)}
      onKeyDown={event => {
        if (event.key === "Enter") commit(event.currentTarget.value);
      }}
    />
  );
}

/**
 * The control every size is edited with: a padding side's, a length with no
 * keywords that takes every unit a size variable is written in, widened to a
 * negative, which a size variable may hold for a margin or an offset. One
 * leaf for every size, so each one's menu is the same and offers what the
 * block panel offers for a length, and a negative keeps its unit like any
 * other number.
 */
const SIZE_CONTROL: StyleControl | undefined = sizeControl();

function sizeControl(): StyleControl | undefined {
  const padding = getStyleProperty("padding");
  if (padding === undefined) return undefined;
  const side = styleControlsFor(padding).controls.find(
    control => control.leaf.kind === "dimension"
  );
  if (side === undefined || side.leaf.kind !== "dimension") return undefined;
  return { ...side, leaf: { ...side.leaf, allowNegative: true } };
}

/**
 * The control every number is edited with: a flex grow's, a plain number,
 * widened past its floor of zero, since a number variable may be read by any
 * property that takes one. The block panel draws numbers with the same field.
 */
const NUMBER_CONTROL: StyleControl | undefined = numberControl();

function numberControl(): StyleControl | undefined {
  const grow = getStyleProperty("flexGrow");
  if (grow === undefined) return undefined;
  const control = styleControlsFor(grow).controls.find(
    candidate => candidate.leaf.kind === "number"
  );
  if (control === undefined || control.leaf.kind !== "number") return undefined;
  const leaf = { ...control.leaf };
  delete leaf.min;
  return { ...control, leaf };
}

/**
 * Why a value cannot be written into the site's stylesheet, in the words the
 * stylesheet's own writer uses, or nothing when it can. Asked of the writer
 * itself, with the variable alone, so the field refuses exactly what the
 * site's save would refuse: a value that would load a file, among others.
 */
export function unwritableValue(
  tokens: SiteTokenSet,
  token: SiteToken,
  value: string
): string | undefined {
  const alone: SiteTokenSet = {
    tokens: [{ ...token, values: { light: value } }],
    ...(tokens.prefix === undefined ? {} : { prefix: tokens.prefix }),
  };
  const { emitted, issues } = emitTokenBlocks(alone, ":root");
  if (emitted.length > 0) return undefined;
  return (
    issues.find(issue => issue.severity === "error")?.message ??
    "This value cannot be used."
  );
}

/**
 * Whether a field's text is the stored value again, as a field shows a value
 * it cannot split into a number and a unit (`calc(…)`). The numeric field
 * writes nothing for that, since nothing changed, so a refusal standing over
 * the field is answered here instead.
 */
function restoresStored(text: string, value: string): boolean {
  return text.trim() === value.trim();
}

/**
 * What a size field's commit does: a real change is written, and anything
 * else, a cleared field or the value already held, writes nothing. A refused
 * value is written again when it is put back, as a text field does.
 */
function sizeCommit(
  value: string,
  refusedBy: string | undefined,
  onCommit: (value: string) => void
): (next: unknown) => CommitOutcome {
  return next => {
    // A number field commits a number, which a variable stores as text.
    const text = typeof next === "number" ? String(next) : next;
    if (typeof text !== "string" || text.trim() === "") return "unchanged";
    const typed = text.trim();
    if (typed === value && refusedBy === undefined) return "unchanged";
    onCommit(typed);
    return "applied";
  };
}

/**
 * What a size field of a value still being made was left showing that is not
 * the value it holds: nothing, or a value that was refused. Forgotten once
 * the value it holds changes, which replaces the text. Nothing is kept for a
 * stored value's field ({@link ValueBeingMade}).
 */
function useLeftShowing(value: string): {
  /** The form's line of reasons, while the field shows another value. */
  readonly reason: string | undefined;
  /** The field was left showing `text`. */
  readonly left: (text: string) => void;
  /** Whether the field belongs to a value still being made. */
  readonly making: boolean;
} {
  const form = React.useContext(ValueBeingMade);
  const [shown, setShown] = React.useState<{
    readonly text: string;
    readonly over: string;
  }>();
  if (shown !== undefined && shown.over !== value) setShown(undefined);
  const differs =
    shown !== undefined && shown.over === value && shown.text !== value;
  return {
    reason: differs ? form : undefined,
    left: text => {
      if (form !== undefined) setShown({ text: text.trim(), over: value });
    },
    making: form !== undefined,
  };
}

/**
 * A numeric field's typed or dragged value handed to a variable's preview,
 * as text, which judges it as the write would: one it would refuse is not
 * drawn, so the canvas keeps the last valid value. An emptied field draws
 * nothing new; it is a value only once the field is left.
 */
function previewOf(
  onPreview: (text: string | null) => void
): (next: unknown) => CommitOutcome {
  return next => {
    const text = typeof next === "number" ? String(next) : next;
    if (typeof text !== "string" || text.trim() === "") return "unchanged";
    onPreview(text.trim());
    return "applied";
  };
}

/**
 * A size with its unit menu and no visible label of its own, for a layout
 * that names its columns, such as a type size's pair. Read-only, it is the
 * plain field, which still lets a value be selected and copied.
 */
export function SizeInput({
  label,
  value,
  placeholder,
  readOnly,
  refusedBy,
  onCommit,
  onPreview,
  css,
}: Omit<ValueFieldProps, "label"> & {
  label: string;
  /** What shows in an empty field: the light value, for a dark one. */
  placeholder?: string;
}): React.JSX.Element {
  const id = React.useId();
  if (readOnly || SIZE_CONTROL === undefined) {
    return (
      <CommitInput
        label={label}
        value={value}
        readOnly={readOnly}
        refusedBy={refusedBy}
        onCommit={onCommit}
        {...(placeholder === undefined ? {} : { placeholder })}
      />
    );
  }
  return (
    <>
      <label className="nx-sr-only" htmlFor={id}>
        {label}
      </label>
      <SizeField
        id={id}
        label={label}
        value={value}
        placeholder={placeholder}
        refusedBy={refusedBy}
        onCommit={onCommit}
        onPreview={onPreview}
        control={SIZE_CONTROL}
        css={css}
      />
    </>
  );
}

/**
 * A size under its own label, as a variable's Light and Dark are laid out,
 * and as a shadow layer's offsets, blur and spread are.
 */
export function SizeValue(props: ValueFieldProps): React.JSX.Element {
  return <NumericValue {...props} control={SIZE_CONTROL} />;
}

/**
 * How a size is stored, as its editor opens on it: one length ("fixed"), two
 * sizes grown between the site's screen sizes by the editor ("fluid"), or a
 * fluid value no editor made, such as the built-in spacing's ("custom").
 */
type SizeMode = "fixed" | "fluid" | "custom";

/**
 * What the last Fixed size was made from, and the length it was given, so
 * Fluid can bring it back while that length is unchanged (`SizeModes`).
 */
interface MadeFixed {
  readonly fixed: string;
  readonly from: string;
  readonly mode: SizeMode;
  readonly sizes: FluidSizes;
}

/**
 * Where a size editor keeps its {@link MadeFixed}: its own by default, or a
 * holder its parent keeps for longer, as a text style keeps one per device
 * so looking at another device doesn't drop it.
 */
export interface MadeFixedHolder {
  current: MadeFixed | undefined;
}

/** Which of the three a stored size is. */
function sizeModeOf(value: string, sizes: FluidSizes | undefined): SizeMode {
  if (sizes !== undefined) return "fluid";
  return /^\s*clamp\(/i.test(value) ? "custom" : "fixed";
}

/**
 * A fluid value no editor made, by its smallest and largest sizes in px:
 * its clamp's two bounds, else what it comes to at the range's two ends.
 */
function customSizes(
  value: string,
  range: FluidRangeWidths
): FluidSizes | undefined {
  const bounds = fluidRange(value);
  if (bounds !== undefined) {
    return {
      small: Math.round(bounds.minPx),
      large: Math.round(bounds.maxPx),
    };
  }
  return nearestFluidSizes(value, range);
}

/** The switch's two choices. */
const SIZE_CHOICES = ["fixed", "fluid"] as const;

/**
 * A size's editor: a "Fixed / Fluid" switch over what it is. Fixed is the
 * number and its unit menu. Fluid is two sizes, "On small screens" and "On
 * large screens", the sentence they make, and "Change range". A fluid value
 * no editor made reads "Custom fluid size" with its smallest and largest
 * sizes, never its code, and neither choice is on until one is picked.
 *
 * Fluid is written at once. It starts from a length as it is, the same at
 * both ends, so nothing on the page moves until a size is changed; a custom
 * value becomes its nearest two sizes; a value no fluid size can grow from
 * (a zero, a negative, a percentage) starts at 16px, the sizes then on
 * screen to change. Fixed is not: it first says the one size it will keep,
 * the large-screen end in px (the unit the two sizes are in), and applies it
 * only on "Keep". Choosing Fluid again while that size is unchanged brings
 * back what it was made from. The editor alone remembers that, so it works
 * the same for a variable, a Default text row and a text style, and is gone
 * once the editor closes.
 */
export function SizeModes({
  heading,
  fluid,
  remembered,
  ...field
}: ValueFieldProps & {
  /** The words over the switch: "Size", or "Light" beside a dark value. */
  heading: string;
  fluid: FluidHook;
  /** Where what Fixed replaced is kept; absent, the editor keeps its own. */
  remembered?: MadeFixedHolder;
}): React.JSX.Element {
  const headingId = React.useId();
  // The sentence saying what Fixed keeps, which its two buttons answer.
  const keepsId = React.useId();
  const range = fluid.range ?? DEFAULT_FLUID_RANGE;
  const mode = sizeModeOf(field.value, fluid.sizes);
  const custom =
    mode === "custom" ? customSizes(field.value, range) : undefined;
  // A switch to Fixed waiting for "Keep": the stored value it was asked on,
  // so a value changed meanwhile drops the offer rather than overwriting it.
  const [asked, setAsked] = React.useState<string | undefined>(undefined);
  // What the last Fixed size here was made from, so Fluid can bring it
  // back: kept by the parent where it hands a holder, else here.
  const own = React.useRef<MadeFixed | undefined>(undefined);
  const madeFixed = remembered ?? own;
  const keeping =
    asked !== undefined && asked === field.value && mode !== "fixed"
      ? startingSizes(fluid, range)
      : undefined;
  // The large-screen end: what the size is where most of a page is read,
  // which a custom value's highest bound need not be.
  const kept = keeping === undefined ? undefined : `${String(keeping.large)}px`;
  const choose = (next: (typeof SIZE_CHOICES)[number]): void => {
    if (field.readOnly) return;
    if (next === mode) {
      setAsked(undefined);
      return;
    }
    if (next === "fixed") {
      setAsked(field.value);
      return;
    }
    const before = madeFixed.current;
    if (before !== undefined && before.fixed === field.value) {
      // A custom value comes back as written, not as its nearest sizes.
      if (before.mode === "custom") field.onCommit(before.from);
      else fluid.onFluid(before.sizes);
      return;
    }
    // A custom value becomes what it comes to at the range's two ends.
    fluid.onFluid(startingSizes(fluid, range));
  };
  // While Fixed's question is asked, Escape anywhere in the field cancels
  // it, as Cancel does: on its buttons, and on the Fixed choice, where a
  // keyboard press leaves focus. Heard on the window as it starts down, so
  // it goes no further: the popup the field is in hears Escape on its
  // document on the way down too, and would close.
  const fieldRef = React.useRef<HTMLDivElement>(null);
  const asking = kept !== undefined;
  React.useEffect(() => {
    const field = fieldRef.current;
    const view = field?.ownerDocument.defaultView;
    if (!asking || field === null || view === null || view === undefined) {
      return;
    }
    const cancel = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing) return;
      if (!isElement(event.target) || !field.contains(event.target)) return;
      event.stopPropagation();
      setAsked(undefined);
    };
    view.addEventListener("keydown", cancel, { capture: true });
    return () => view.removeEventListener("keydown", cancel, { capture: true });
  }, [asking]);
  const keep = (): void => {
    if (keeping === undefined || kept === undefined) return;
    madeFixed.current = {
      fixed: kept,
      from: field.value,
      mode,
      sizes: keeping,
    };
    setAsked(undefined);
    field.onCommit(kept);
  };
  return (
    <div className="nx-vars-editor__field nx-size-modes" ref={fieldRef}>
      <div className="nx-size-modes__head">
        <span className="nx-vars-editor__label" id={headingId}>
          {heading}
        </span>
        {/* Read-only, the switch still says what the size is, and can't
            be pressed. */}
        <fieldset
          className="nx-size-modes__switch"
          // Only for disabling the two buttons at once: the radio group
          // inside is the one named group.
          role="presentation"
          disabled={field.readOnly}
        >
          <SegmentChoices
            options={SIZE_CHOICES}
            on={mode === "custom" ? undefined : mode}
            labels={{ fixed: FLUID_WORDS.fixed, fluid: FLUID_WORDS.fluid }}
            labelId={headingId}
            onChoose={choose}
          />
        </fieldset>
      </div>
      {kept === undefined ? null : (
        // Escape is answered by the field around it (`fieldRef`).
        <div className="nx-vars-editor__hint">
          {/* Announced as it appears: pressing Fixed moves no focus, so a
              screen reader learns of the question here. */}
          <span id={keepsId} role="status">
            {FIXED_KEEPS_WORDS.note(kept)}
          </span>
          <span>
            {/* Keep acts; Cancel backs out, so it is the outline button at
                Keep's height, as every builder popup's Cancel is. */}
            <Button
              type="button"
              size="sm"
              className="nx-vars-editor__button"
              aria-describedby={keepsId}
              onClick={keep}
            >
              {FIXED_KEEPS_WORDS.keep(kept)}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="nx-vars-editor__button"
              aria-describedby={keepsId}
              onClick={() => setAsked(undefined)}
            >
              {FIXED_KEEPS_WORDS.cancel}
            </Button>
          </span>
        </div>
      )}
      {mode === "fixed" ? (
        <SizeInput
          label={field.label}
          value={field.value}
          placeholder={field.placeholder}
          readOnly={field.readOnly}
          refusedBy={field.refusedBy}
          onCommit={field.onCommit}
          onPreview={field.onPreview}
          css={field.css}
        />
      ) : null}
      {mode === "fluid" ? (
        <FluidSizeFields hook={fluid} readOnly={field.readOnly} />
      ) : null}
      {mode === "custom" ? (
        <p className="nx-size-modes__custom">
          <span>{FLUID_WORDS.custom}</span>
          {custom === undefined ? null : (
            <span className="nx-size-modes__range">
              {customFluidSizes(custom.small, custom.large)}
            </span>
          )}
        </p>
      ) : null}
    </div>
  );
}

/** A number under its own label: the numeric field, with no unit to choose. */
function NumberValue(props: ValueFieldProps): React.JSX.Element {
  return <NumericValue {...props} control={NUMBER_CONTROL} />;
}

/**
 * The block panel's numeric field under a label, over a variable's value.
 * Read-only, or without a control to draw, the plain field.
 */
function NumericValue({
  label,
  value,
  readOnly,
  refusedBy,
  onCommit,
  onPreview,
  css,
  control,
  placeholder,
  labelHidden,
}: ValueFieldProps & { control: StyleControl | undefined }): React.JSX.Element {
  const id = React.useId();
  if (readOnly || control === undefined) {
    return (
      <TextValue
        label={label}
        value={value}
        readOnly={readOnly}
        refusedBy={refusedBy}
        onCommit={onCommit}
        labelHidden={labelHidden}
      />
    );
  }
  return (
    <div className="nx-vars-editor__field">
      <label className={labelClass(labelHidden)} htmlFor={id}>
        {label}
      </label>
      <SizeField
        id={id}
        label={label}
        value={value}
        placeholder={placeholder}
        refusedBy={refusedBy}
        onCommit={onCommit}
        onPreview={onPreview}
        control={control}
        css={css}
      />
    </div>
  );
}

/** A duration as a number and its unit, `200ms` or `0.2s`. */
const DURATION = /^\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+))(ms|s)\s*$/i;

/** The units a duration is offered in. */
const DURATION_UNITS = ["ms", "s"] as const;

/** A typed duration: a bare number takes the unit on screen. */
function durationOf(typed: string, unit: string): string {
  const text = typed.trim();
  return CSS_NUMBER.test(text) ? `${text}${unit}` : text;
}

/**
 * A draft in another unit: a duration typed with its own unit (`200s`) takes
 * the one chosen, as a bare number does. Anything else stays as typed, so a
 * refused draft is still refused.
 */
function durationInUnit(draft: string, unit: string): string {
  const typed = DURATION.exec(draft);
  return durationOf(typed?.[1] ?? draft, unit);
}

/**
 * A duration field's draft: the author's typing, until the stored value
 * changes, number or unit, which replaces it with the stored number. Keyed on
 * the whole value, so `200s` stored over `200ms` resets a draft that still
 * reads `200s`; a refused draft is never stored, so it stays as typed.
 */
function useDurationDraft(
  value: string,
  number: string
): [string, (next: string) => void] {
  const [draft, setDraft] = React.useState(number);
  const [shown, setShown] = React.useState(value);
  if (shown !== value) {
    setShown(value);
    setDraft(number);
  }
  return [draft, setDraft];
}

/**
 * A duration: a number with a menu of ms and s. The number box and the menu
 * share one draft, so the menu changes the unit of the number on screen,
 * typed or refused, never of the value stored before it; a refused draft
 * stays refused until it is corrected. A value it cannot split into the two,
 * such as `var(…)`, is edited whole as text, and so is a read-only one. An
 * empty one, as a new duration starts, keeps the unit chosen for the number
 * still to be typed.
 */
function DurationValue(props: ValueFieldProps): React.JSX.Element {
  const { label, value, readOnly, refusedBy, onCommit, onPreview } = props;
  const { labelHidden } = props;
  const id = React.useId();
  const parts = DURATION.exec(value);
  const number = parts?.[1] ?? "";
  const [firstUnit, setFirstUnit] = React.useState("ms");
  const unit = (parts?.[2] ?? firstUnit).toLowerCase();
  const [draft, setDraft] = useDurationDraft(value, number);
  if (readOnly || (parts === null && value !== "")) {
    return <TextValue {...props} />;
  }
  const commit = (text: string): void => {
    // The edit is over, written or not.
    onPreview?.(null);
    const typed = text.trim();
    if (typed === "" || (typed === number && refusedBy === undefined)) return;
    onCommit(durationOf(typed, unit));
  };
  return (
    <div className="nx-vars-editor__field">
      <label className={labelClass(labelHidden)} htmlFor={id}>
        {label}
      </label>
      <div className="nx-vars-editor__duration">
        <Input
          id={id}
          autoComplete="off"
          aria-invalid={refusedBy === undefined ? undefined : true}
          aria-describedby={refusedBy}
          className="nx-vars-editor__mono"
          value={draft}
          onChange={event => {
            const typed = event.currentTarget.value;
            setDraft(typed);
            // Drawn as it would be written: a bare number in the unit shown.
            if (typed.trim() !== "") onPreview?.(durationOf(typed, unit));
          }}
          onBlur={event => commit(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === "Enter") commit(event.currentTarget.value);
          }}
        />
        <Select
          value={unit}
          onValueChange={next => {
            onPreview?.(null);
            if (parts === null) {
              setFirstUnit(next);
              if (draft.trim() === "") return;
            }
            if (next !== unit || draft.trim() !== number) {
              onCommit(durationInUnit(draft, next));
            }
          }}
        >
          <SelectTrigger
            className="nx-vars-editor__duration-unit"
            aria-label={`Unit for ${label}`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {DURATION_UNITS.map(choice => (
              <SelectItem key={choice} value={choice}>
                {choice}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

/**
 * The block panel's numeric field over a variable's value.
 *
 * Given `onPreview`, the field types live as a block's own fields do, but
 * what it types is handed to the preview rather than written: the field's
 * keystrokes and its label's drag (`NumericField`'s `onType`). Every commit
 * says the edit is over first, so the canvas draws what is stored again when
 * the commit writes nothing.
 */
function SizeField({
  id,
  label,
  value,
  placeholder,
  onCommit,
  onPreview,
  control,
  css,
  ...given
}: {
  id: string;
  label: string;
  value: string;
  placeholder: string | undefined;
  refusedBy: string | undefined;
  onCommit: (value: string) => void;
  onPreview?: ((text: string | null) => void) | undefined;
  control: StyleControl;
  css: string | undefined;
}): React.JSX.Element {
  const showing = useLeftShowing(value);
  const refusedBy = given.refusedBy ?? showing.reason;
  // Putting back what the field stored is how an author answers a refusal.
  const restore = (event: React.SyntheticEvent): void => {
    const field = event.target;
    // Asked by node kind, never `instanceof`: the canvas is a frame, and a
    // constructor from this window answers false for an element from another.
    if (refusedBy === undefined || !isInput(field)) return;
    if (!restoresStored(field.value, value)) return;
    showing.left(value);
    onCommit(value);
  };
  const write = sizeCommit(value, refusedBy, onCommit);
  const commit = (next: unknown): CommitOutcome => {
    if (!showing.making) return write(next);
    const text = typeof next === "number" ? String(next) : next;
    const typed = typeof text === "string" ? text : "";
    showing.left(typed);
    // Refused, the field keeps what it shows: nothing, where it was emptied.
    return typed.trim() === "" ? "refused" : write(next);
  };
  const field = (
    <NumericField
      id={id}
      control={control}
      stored={value === "" ? undefined : value}
      actionName={label}
      // No site variables offered: a variable holds a value of its own.
      tokens={undefined}
      describedBy={refusedBy}
      onCommit={
        onPreview === undefined
          ? commit
          : next => {
              onPreview(null);
              return commit(next);
            }
      }
      {...(onPreview === undefined ? {} : { onType: previewOf(onPreview) })}
    />
  );
  return (
    // The light value shows as the empty dark field's hint, as a value
    // reaching a block's field from elsewhere shows in the block panel.
    <InheritedValue.Provider value={placeholder}>
      <div
        className="nx-vars-editor__size"
        title={css}
        onKeyDownCapture={event => {
          if (event.key === "Enter") restore(event);
        }}
        onBlurCapture={restore}
      >
        {onPreview === undefined ? (
          field
        ) : (
          <TypesLiveContext.Provider value={true}>
            {field}
          </TypesLiveContext.Provider>
        )}
      </div>
    </InheritedValue.Provider>
  );
}

/**
 * A line height: a plain number, a multiple of the text size, marked "×"
 * while it is one. A typed unit is taken as it is.
 */
export function LineHeightInput({
  id,
  label,
  value,
  placeholder,
  readOnly,
  refusedBy,
  onCommit,
  onEmptied,
  onPreview,
}: Omit<ValueFieldProps, "label"> & {
  /** The field's name where no visible label points at it. */
  label: string | undefined;
  id?: string;
  placeholder?: string;
  /** The field was left empty, where that says something of its own. */
  onEmptied?: (() => void) | undefined;
}): React.JSX.Element {
  const times = CSS_NUMBER.test((value === "" ? placeholder : value) ?? "");
  return (
    <span className="nx-vars-editor__times">
      <CommitInput
        {...(id === undefined ? {} : { id })}
        {...(label === undefined ? {} : { label })}
        value={value}
        readOnly={readOnly}
        refusedBy={refusedBy}
        onCommit={onCommit}
        onEmptied={onEmptied}
        onPreview={onPreview}
        {...(placeholder === undefined ? {} : { placeholder })}
      />
      {times ? (
        <span
          className="nx-vars-editor__times-mark"
          title="Times the text size"
        >
          ×
        </span>
      ) : null}
    </span>
  );
}

/**
 * The offer under a line height whose number reads as pixels: what it means
 * as it is, and the pixels it was probably meant as, in one press.
 *
 * A dark value takes the kind of its light one, so a dark line height cannot
 * become pixels while the light one is a multiple: there the hint says what
 * to change first rather than offering a press that would be refused.
 */
export function LineHeightHint({
  value,
  mode,
  readOnly,
  onCommit,
}: {
  value: string;
  mode: "light" | "dark";
  readOnly: boolean;
  onCommit: (value: string) => void;
}): React.JSX.Element | null {
  const pixels = lineHeightAsPixels(value);
  if (pixels === undefined) return null;
  const number = value.trim();
  if (mode === "dark") {
    return (
      <div className="nx-vars-editor__hint" role="note">
        <span>
          {`${number}× the text size. To use pixels, give the light line height pixels first.`}
        </span>
      </div>
    );
  }
  return (
    <div className="nx-vars-editor__hint" role="note">
      <span>{`${number}× the text size. Did you mean ${pixels}?`}</span>
      {readOnly ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="nx-vars-editor__button"
          onClick={() => onCommit(pixels)}
        >
          {`Use ${pixels}`}
        </Button>
      )}
    </div>
  );
}

/**
 * The field a variable's Light and Dark values are edited with, for any
 * kind but a colour, which has its swatch and picker.
 */
export function valueFieldFor(
  token: SiteToken
): (props: ValueFieldProps) => React.JSX.Element {
  // A line height before a size: one stored as a length is still a line
  // height, and a number typed over it means a multiple, never a length.
  if (typeScaleProperty(token) === "line-height") return LineHeightValue;
  return KIND_FIELDS[token.kind] ?? TextValue;
}

/** The field each kind with one of its own is edited with. */
const KIND_FIELDS: Partial<
  Record<SiteToken["kind"], (props: ValueFieldProps) => React.JSX.Element>
> = {
  dimension: SizeValue,
  number: NumberValue,
  duration: DurationValue,
  fontFamily: FontValue,
  fontWeight: WeightValue,
};

/**
 * A font variable: chosen from the families the site has files for and the
 * system's, never typed, ending with the way to the site's fonts. The block
 * panel's own Font control, without its font variables, since a variable
 * holds a family of its own. Read-only, the stored family as text.
 */
function FontValue({
  label,
  value,
  readOnly,
  refusedBy,
  onCommit,
  onPreview,
  labelHidden,
}: ValueFieldProps): React.JSX.Element {
  const fonts = React.useContext(FontChoicesContext);
  const id = React.useId();
  const manage = useManageFonts(fonts?.onManageFonts);
  if (readOnly) {
    return (
      <TextValue
        label={label}
        value={value}
        readOnly
        refusedBy={refusedBy}
        onCommit={onCommit}
        labelHidden={labelHidden}
      />
    );
  }
  return (
    <div className="nx-vars-editor__field">
      <span className={labelClass(labelHidden)} id={`${id}-label`}>
        {label}
      </span>
      <FontFamilyField
        id={id}
        labelledBy={`${id}-label`}
        stored={value === "" ? undefined : value}
        tokens={undefined}
        faces={fonts?.faces}
        fromCode={fonts?.fromCode ?? []}
        onCommit={next => {
          if (typeof next === "string" && next !== value) onCommit(next);
        }}
        // The family under the keyboard or the pointer is drawn on the
        // canvas while the list is open; closing it ends that.
        {...(onPreview === undefined
          ? {}
          : {
              onPreview: (next: unknown) => {
                if (next === null) onPreview(null);
                else if (typeof next === "string") onPreview(next);
              },
            })}
        {...(manage === undefined ? {} : { onManageFonts: manage })}
      />
    </div>
  );
}

/**
 * The way to the site's fonts from a font variable: the variable's editor
 * closes first, since it is a dialog over the panel the author is sent to.
 */
function useManageFonts(
  manage: (() => void) | undefined
): (() => void) | undefined {
  const close = React.useContext(CloseVariableEditor);
  if (manage === undefined) return undefined;
  return () => {
    close?.();
    manage();
  };
}

/** A stored weight in words: `Bold 700`, or the value itself when unnamed. */
function shownWeight(value: string): string {
  const weight = Number(value);
  return NAMED_WEIGHTS.includes(weight) ? weightName(weight) : value;
}

/**
 * A weight variable, by name: "Thin 100" to "Black 900", the weights the
 * site's fonts have first and the others under "Not in this font", each
 * marked as faked, since text set at one of them is drawn by the browser
 * from the nearest weight it has. A weight variable names no font, so its
 * fonts are the site's: a weight none of them has is in none of them. A
 * stored weight with no name (`450`) still shows, and stays chosen.
 */
function WeightValue({
  label,
  value,
  readOnly,
  refusedBy,
  onCommit,
  onPreview,
  labelHidden,
}: ValueFieldProps): React.JSX.Element {
  const fonts = React.useContext(FontChoicesContext);
  const id = React.useId();
  if (readOnly) {
    return (
      <TextValue
        label={label}
        value={value}
        readOnly
        refusedBy={refusedBy}
        onCommit={onCommit}
        labelHidden={labelHidden}
      />
    );
  }
  const drawn =
    fonts?.faces === undefined
      ? undefined
      : weightsDrawn([...fonts.faces, ...fonts.fromCode]);
  const unnamed = value !== "" && !NAMED_WEIGHTS.includes(Number(value));
  return (
    <div className="nx-vars-editor__field">
      <label className={labelClass(labelHidden)} htmlFor={id}>
        {label}
      </label>
      <Select
        value={value}
        onValueChange={next => {
          onPreview?.(null);
          if (next !== value) onCommit(next);
        }}
        // Closed without a choice, the canvas draws what is stored again.
        onOpenChange={open => {
          if (!open) onPreview?.(null);
        }}
      >
        <SelectTrigger
          id={id}
          className="nx-vars-editor__weight"
          aria-describedby={refusedBy}
          aria-invalid={refusedBy === undefined ? undefined : true}
        >
          <SelectValue>{shownWeight(value)}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {unnamed ? <SelectItem value={value}>{value}</SelectItem> : null}
          {/* The weight the keyboard or the pointer is on is drawn on the
              canvas, as the list moves. */}
          <FontWeightItems
            own={drawn}
            {...(onPreview === undefined ? {} : { onActive: onPreview })}
          />
        </SelectContent>
      </Select>
    </div>
  );
}

/** A line height under its own label, with its hint, outside a type pair. */
function LineHeightValue({
  label,
  value,
  readOnly,
  refusedBy,
  onCommit,
  onPreview,
  mode = "light",
  labelHidden,
}: ValueFieldProps): React.JSX.Element {
  const id = React.useId();
  return (
    <div className="nx-vars-editor__field">
      <label className={labelClass(labelHidden)} htmlFor={id}>
        {label}
      </label>
      <LineHeightInput
        id={id}
        label={undefined}
        value={value}
        readOnly={readOnly}
        refusedBy={refusedBy}
        onCommit={onCommit}
        onPreview={onPreview}
      />
      <LineHeightHint
        value={value}
        mode={mode}
        readOnly={readOnly}
        onCommit={onCommit}
      />
    </div>
  );
}
