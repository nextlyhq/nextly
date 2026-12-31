"use client";

/**
 * The shell around every Style tab control: its label, the control field
 * itself, the issue line under it, and the breakpoint actions beside it
 * (reset at the tier being edited, and jump to the tier a value came from).
 *
 * @module style-field-shell
 */
import {
  isTokenRef,
  tokenCustomProperty,
  type BreakpointId,
  type SiteTokenSet,
  type StyleState,
  type StyleValue,
} from "@nextlyhq/blocks-engine";
import { TooltipProvider } from "@nextlyhq/ui";
import { RotateCcw } from "lucide-react";
import * as React from "react";

import { InheritedFontVariable } from "../../panels/design/font-family-field";
import { ChromeTooltip } from "../../shared/chrome-tooltip";
import type { EditorState } from "../../store/editor-state";
import { fluidReading } from "../../styles/fluid-size";
import {
  activeTokenMode,
  contrastObscuredAbove,
  contrastObscuredIn,
} from "../../styles/style-colour";
import type { StyleControl } from "../../styles/style-controls";
import { measurementOfText } from "../../styles/style-numeric";
import type {
  BreakpointBadge,
  BreakpointSource,
} from "../../styles/style-provenance";
import type { StyleAddress, StylePolicy } from "../../styles/style-values";
import { controlWrites } from "../code-hints";
import { CssHint, CssNamesLine, OptionWrites, FieldNamesId } from "../css-hint";
import {
  FieldRow,
  type FieldRowLabelProps,
  type FieldRowType,
} from "../field-row";

import { FieldPathWrites } from "./field-path-writes";
import {
  InheritedName,
  InheritedNoteId,
  InheritedSource,
  InheritedTag,
  InheritedValue,
  plainInherited,
  type PlainInherited,
} from "./inherited-value";
import { inheritedVariable } from "./inherited-variable";
import {
  LabelScrubRow,
  useLabelScrubProps,
  type LabelScrubProps,
} from "./label-scrub";
import { useFrameFor } from "./position-controls";
import {
  RENDERED_TEXT_SIZES,
  RenderedLengths,
  type RenderedLengthsValue,
} from "./rendered-lengths";
import type { SourceTagWords } from "./source-tag";
import { commitsFor, partnerColour } from "./style-colour-field";
import {
  ControlOrFont,
  showsNoField,
  UnsupportedField,
} from "./style-control-value";
import {
  type ProvenanceAnswer,
  type ProvenanceOf,
  NamedAbove,
  TokenPrefixContext,
  type EditedAddress,
} from "./style-field-surroundings";
import { targetKey, useFieldTarget } from "./style-field-target";
import {
  describeProvenance,
  SharedValueLine,
  ProvenanceDot,
  sourceWords,
} from "./style-provenance-indicators";
import { labelFocusOnly, styleRowType } from "./style-value-fields";
import { lineHeightPairFor, TypeSizeLineHint } from "./type-size-pair";

/**
 * A style field's row, drawn by the panel's shared row parts: its label (the
 * words, then the dot saying where the value came from, in the set mark's
 * place), its control, its reset in the end slot and what reads under it.
 *
 * The words are wrapped in an element of their own because the two parts of
 * the label are hidden INDEPENDENTLY. Inside a box of logical sides the words
 * are noise — position is saying which edge this is — while the provenance
 * dot says whether the side is authored or inherited, which position cannot
 * tell anyone. So the stylesheet can clip the words alone; clipping the label
 * would take the dot and its focus-revealed explanation with it.
 *
 * A component of its own, inside the row's {@link LabelScrubRow}, because the
 * label's drag handlers come from that row.
 *
 * @param props - the label's identity, its words, the provenance to show,
 *   and the row's control, end slot and lines under it
 * @returns the row
 */
function StyleFieldRow({
  id,
  htmlFor,
  readOnly,
  focusOnly,
  label,
  answer,
  editing,
  descendant,
  variable,
  namedInField,
  type,
  end,
  after,
  children,
  ...row
}: Omit<React.ComponentPropsWithRef<"div">, "children" | "id"> & {
  id: string;
  htmlFor: string;
  /**
   * Whether the control cannot be edited, in which case the label names NOTHING.
   *
   * A label pointing at a read-only field would move focus into a control an
   * author cannot use. Decided here rather than by the caller so the field is
   * left saying what it wants drawn rather than how to draw it.
   */
  readOnly: boolean;
  /**
   * Whether the control is a group of buttons. A label's `for` would CLICK
   * a button, choosing or clearing a value; this label only moves focus to
   * the element the id names, the group's tab stop.
   */
  focusOnly: boolean;
  label: string;
  answer: ProvenanceAnswer | undefined;
  editing: EditedAddress;
  descendant: string | undefined;
  /** The site variable an inherited value reads, named on its tag. */
  variable: string | undefined;
  /** Whether the control names that variable itself, so its tag need not. */
  namedInField: boolean;
  /** The row's type, where it names one. */
  type: FieldRowType | undefined;
  /** The reset, in the row's end slot, or nothing. */
  end: React.ReactNode;
  /** What reads under the row after its end slot. */
  after: React.ReactNode;
  /** The control and what describes it. */
  children: React.ReactNode;
}): React.JSX.Element {
  const labelProps = styleLabelProps({
    namedAbove: React.useContext(NamedAbove),
    // Dragging the label to change a number field's value, while it can.
    scrub: useLabelScrubProps(),
    readOnly,
    focusOnly,
    htmlFor,
  });
  return (
    <FieldRow
      // The row element's own attributes (what it draws, which side it is)
      // and the tooltip's handlers and ref, which the CSS hint gives it.
      {...row}
      type={type}
      label={
        <span className="nx-style-inspector__field-label-text">{label}</span>
      }
      labelId={id}
      htmlFor={labelFor(readOnly, focusOnly, htmlFor)}
      labelProps={labelProps}
      mark={
        <ProvenanceDot
          answer={answer}
          editing={editing}
          descendant={descendant}
          variable={variable}
          namedInField={namedInField}
        />
      }
      end={end}
      after={after}
    >
      {children}
    </FieldRow>
  );
}

/**
 * What a style row's label names: its control, or nothing where the control
 * is read-only or a group of buttons (see {@link StyleFieldRow}).
 */
function labelFor(
  readOnly: boolean,
  focusOnly: boolean,
  htmlFor: string
): string | undefined {
  return readOnly || focusOnly ? undefined : htmlFor;
}

/**
 * A style row's label's own attributes: whether a form toggle above names it,
 * and, while its field can be edited, the drag that changes a number and the
 * click that moves focus to a group's tab stop. A read-only field's label
 * names nothing, so it drags nothing either.
 */
function styleLabelProps({
  namedAbove,
  scrub,
  readOnly,
  focusOnly,
  htmlFor,
}: {
  namedAbove: boolean;
  scrub: LabelScrubProps | undefined;
  readOnly: boolean;
  focusOnly: boolean;
  htmlFor: string;
}): FieldRowLabelProps {
  const named: FieldRowLabelProps = {
    "data-named-above": namedAbove ? "" : undefined,
  };
  if (readOnly) return named;
  return { ...named, ...scrub, ...(focusOnly ? focusesTabStop(htmlFor) : {}) };
}

/** A label's click, moving focus to the tab stop of the group `htmlFor` names. */
function focusesTabStop(htmlFor: string): FieldRowLabelProps {
  return {
    onClick: (event: React.MouseEvent<HTMLLabelElement>) =>
      tabStopOf(
        event.currentTarget.ownerDocument.getElementById(htmlFor)
      )?.focus(),
  };
}

/**
 * Where a label that only moves focus sends it: the control itself when it
 * takes focus, else the tab stop inside it. A group of buttons is named by
 * its container, which takes no focus, so focusing the container would do
 * nothing; its tab stop is the button in force, or the first.
 */
function tabStopOf(control: HTMLElement | null): HTMLElement | null {
  if (control === null) return null;
  if (control.tabIndex >= 0 && control.matches(FOCUSABLE)) return control;
  return control.querySelector<HTMLElement>(
    '[tabindex="0"], button:not([tabindex="-1"]), input, select, textarea'
  );
}

/** What takes focus by itself, as a label's target. */
const FOCUSABLE = "button, input, select, textarea, [tabindex]";

/** Whether a written value reads a CSS variable: `var(--site-font-size-h2)`. */
function readsVariable(value: string): boolean {
  return /\bvar\(\s*--/.test(value);
}

/**
 * What reaches a control from another tier, shown in it while nothing is set
 * here. Read from the same answer as the dot, so the two never disagree.
 *
 * A text size that reads a variable (Site text's heading sizes) is shown as
 * the variable's own value where the site defines it as one length ("2.25rem",
 * which the field reads out in px too); otherwise as the size the canvas
 * draws it at, at the device being edited, and not at all where the canvas
 * hasn't measured it: an author never sees the CSS. The
 * dot beside the label says where it comes from ("From Site text: Heading
 * 2"). Other values pass as they are: a spacing side names the variable it
 * reads from the value itself.
 */
function inheritedShown(
  stored: StyleValue | undefined,
  answer: ProvenanceAnswer | undefined,
  leaf: StyleControl["leaf"],
  rendered: RenderedLengthsValue,
  ownValue: (value: string) => string | undefined
): string | undefined {
  if (stored !== undefined || answer?.provenance.kind !== "inherited") {
    return undefined;
  }
  const value = answer.provenance.entry.value;
  const read = Object.hasOwn(RENDERED_TEXT_SIZES, leaf.cssProperty);
  if (!read || !readsVariable(value)) return value;
  // The site's own value where it defines the variable, in the unit it is
  // written in ("2.25rem"); else the size the canvas measured.
  return ownValue(value) ?? rendered[leaf.cssProperty];
}

/**
 * Where an inherited value shown in a control comes from, in its source
 * tag's words and in full, as the tag's tooltip says it; `undefined` while
 * nothing is inherited.
 */
function inheritedSourceOf(
  inherited: string | undefined,
  answer: ProvenanceAnswer | undefined,
  editing: EditedAddress,
  descendant: string | undefined,
  tokenPrefix: string,
  variable: string | undefined,
  /** Whether the control names that variable itself, so the tag need not. */
  namedInField: boolean
): SourceTagWords | undefined {
  if (inherited === undefined) return undefined;
  const described = describeProvenance(
    answer?.provenance,
    editing,
    descendant,
    tokenPrefix
  );
  return described?.kind === "inherited"
    ? sourceWords(described, variable, namedInField)
    : undefined;
}

/**
 * The CSS names a field prints while they are shown: what it writes (or the
 * declaration a plain inherited value stands for), and the code name of a
 * site variable an inherited value reads, which the field and its tag name
 * in words.
 */
function cssNamesOf(
  control: StyleControl,
  plain: { readonly written?: string } | undefined,
  variable: { readonly identity: string } | undefined,
  tokenPrefix: string
): string[] {
  const own = plain?.written ?? control.leaf.cssProperty;
  return variable === undefined
    ? [own]
    : [own, tokenCustomProperty(variable.identity, tokenPrefix)];
}

export function StyleControlField({
  control,
  side,
  label,
  summary,
  propertyLabel,
  clearOnly,
  nodeId,
  state,
  breakpoint,
  editor,
  policy,
  tokens,
  prefersDark,
  provenanceOf,
  editing,
}: {
  control: StyleControl;
  /**
   * Which side of a box this field draws, when the property is drawn as one.
   *
   * Present only where the panel decided a box is justified, and read by the
   * stylesheet to PLACE the field. Placement by identity rather than by the
   * field's position among its siblings, because that list varies: the property
   * heading, a form selector and the notice for a withdrawn property are all
   * siblings, so a rule counting elements moves every side the moment one of
   * them appears.
   */
  side?: string;
  label: string;
  summary: string | undefined;
  /**
   * The whole property's name, for naming an ACTION rather than a field.
   *
   * A field is labelled by its position — "Block start" — which is enough
   * beside its own property's heading and not enough on a button: `padding` and
   * `margin` both have a block start, so two buttons called "Clear block start"
   * name the same thing twice and a screen-reader user cannot tell which style
   * each removes.
   */
  propertyLabel: string;
  /**
   * Whether this value may only be REMOVED, not changed.
   *
   * True for a property the block's `supports` no longer declares. The value is
   * still emitted — nothing in validation or compilation reads `supports` — so
   * withholding the control entirely would leave styling on the page that the
   * author can see and cannot remove. Letting them go on EDITING it is the
   * other error: it writes new values through a capability the block has
   * withdrawn, which is the definition the panel is supposed to be reading.
   */
  clearOnly: boolean;
  nodeId: string;
  state: StyleState;
  breakpoint: BreakpointId;
  editor: EditorState;
  policy: StylePolicy | undefined;
  tokens: SiteTokenSet | undefined;
  prefersDark: boolean;
  provenanceOf: ProvenanceOf;
  editing: EditedAddress;
}): React.JSX.Element {
  const id = React.useId();
  // The message's own id, so the control can point at it. A `role="alert"`
  // announces once and then it is gone: a screen-reader user who returns to the
  // field, or meets several rejected controls, has no way to tell which message
  // belongs to which without the relationship being stated.
  const errorId = `${id}-error`;
  const address: StyleAddress = {
    state,
    breakpoint,
    property: control.property,
    path: control.path,
  };
  const frameFor = useFrameFor(editor, nodeId, address);
  const writes = useFieldTarget({
    editor,
    nodeId,
    address,
    policy,
    // A type size picked here brings its line height where the block has none.
    pairFor: lineHeightPairFor(address, tokens),
    // A block made Absolute here takes its parent as its frame, in one step.
    frameFor,
  });
  const { target, nodeStyles, styles, stored, issue } = writes;
  const pairedColour = partnerColour(control.leaf, styles, address);
  // This node's own styles first, then every ancestor's. An ancestor's
  // `opacity`, `filter` or `mixBlendMode` composites this node along with the
  // rest of the subtree, so both colours reach the eye altered and the ratio
  // between the two stored values describes a rendering that does not happen.
  const obscuredBy =
    contrastObscuredIn(styles) ??
    contrastObscuredAbove(editor.document.nodes, nodeId);
  const actionName = actionNameFor(propertyLabel, label);

  const commit = writes.commit;
  /*
   * The provenance and its breakpoint reading, from ONE ranking of the trace.
   * The dot and the action are two readings of one answer, not two answers.
   */
  const answer = provenanceOf(control.leaf);
  // The sizes the canvas drew the block at, for an inherited variable.
  const rendered = React.useContext(RenderedLengths);
  const tokenPrefix = React.useContext(TokenPrefixContext);
  // In words where its number says nothing ("Gives way first"); the
  // declaration it stands for is kept for the tooltip and the CSS names. A
  // text size read through a site variable shows that variable's own length
  // ("2.25rem"), which the field also reads out in px.
  const plain = plainInherited(
    control.leaf.cssProperty,
    inheritedShown(stored, answer, control.leaf, rendered, read => {
      const own = inheritedVariable(
        read,
        control.leaf,
        tokens,
        tokenPrefix,
        activeTokenMode(prefersDark)
      );
      return own !== undefined && measurementOfText(own.value) !== undefined
        ? own.value
        : undefined;
    }),
    rendered
  );
  const inherited = shownInBox(plain);

  const readOnly = showsNoField(control, stored, clearOnly);
  // A site variable reaching the field, shown by its value, painted, and by
  // its name on the tag, never as the code that reads it.
  const variable = inheritedVariable(
    inherited,
    control.leaf,
    tokens,
    tokenPrefix,
    activeTokenMode(prefersDark)
  );
  // A variable that grows with the screen by its two ends ("16 → 20 px"),
  // never the CSS it is written as; any other by its value.
  const inheritedValue =
    variable === undefined
      ? inherited
      : (fluidReading(variable.value)?.short ?? variable.value);
  // A colour field names the variable itself ("Primary", grayed, its swatch
  // painted), so its tag says only where the value comes from.
  const namedInField = variable !== undefined && control.leaf.kind === "color";
  // Where it comes from, in the tag's whole words, for a control that names
  // the source inside itself as well.
  const inheritedFrom = inheritedSourceOf(
    inherited,
    answer,
    editing,
    control.leaf.descendant,
    tokenPrefix,
    variable?.label,
    namedInField
  );
  const labelId = `${id}-label`;
  // Computed once and used by both the control and its message: two spellings
  // of "is there an error" is the shape that drifts into a control described by
  // a message it is not marked invalid for.
  const namesId = `${id}-css`;
  // The refusal alone: whether the control is invalid is read from it. The
  // CSS names join the description through `FieldNamesId` below.
  const describedBy = issueId(issue, errorId);
  // The reset goes in the row's end slot, the jump under its label.
  const actions = breakpointActions({
    answer,
    label: actionName,
    editing,
    fieldId: id,
    onReset: () => commit(null),
    stored,
    readOnly: clearsItself(readOnly, stored),
  });

  if (!control.supported) {
    return (
      <UnsupportedField
        labelId={labelId}
        label={label}
        summary={summary}
        actionName={actionName}
        leafKind={control.leaf.kind}
        stored={stored}
        onClear={() => commit(null)}
      />
    );
  }

  return (
    // The label drags the value the number field in the row offers it.
    <LabelScrubRow subject={`${nodeId} ${targetKey(writes.target)}`}>
      {/* What it writes, on hover or keyboard focus anywhere in the field.
          What each of its options writes, for an option's own tooltip. */}
      <OptionWrites.Provider
        value={option => controlWrites(control, option, tokenPrefix)}
      >
        <FieldNamesId.Provider value={namesId}>
          <CssHint
            summary={summary}
            writes={
              plain?.written ?? controlWrites(control, stored, tokenPrefix)
            }
          >
            <StyleFieldRow
              id={labelId}
              htmlFor={id}
              readOnly={readOnly}
              focusOnly={labelFocusOnly(control.leaf, stored)}
              label={label}
              answer={answer}
              editing={editing}
              descendant={control.leaf.descendant}
              variable={variable?.label}
              namedInField={namedInField}
              // A wide field (a shadow, an image) under its label; any other
              // beside it, or above in a cell of values side by side.
              type={styleRowType(control.leaf, stored, readOnly)}
              data-control={control.kind}
              // Absent when this is not a side: React omits an `undefined`
              // attribute, so the value says whether the field is in a box
              // without a branch here.
              data-side={side}
              {...writes.caption}
              end={actions.reset}
              after={
                <>
                  {actions.jump}
                  <SharedValueLine
                    target={target}
                    answer={answer}
                    nodeStyles={nodeStyles}
                    address={address}
                    actionName={actionName}
                    onResetBlock={writes.resetBlock}
                    onMoveTo={writes.moveTo}
                  />
                  <FieldIssue id={errorId} issue={issue} />
                </>
              }
            >
              <InheritedValue.Provider value={inheritedValue}>
                <InheritedName.Provider
                  value={namedInField ? variable?.label : undefined}
                >
                  <InheritedSource.Provider value={fullSource(inheritedFrom)}>
                    {/* The tag again, for a field drawing it in its box. */}
                    <InheritedTag.Provider
                      value={tagInBox(answer, inheritedFrom)}
                    >
                      <InheritedNoteId.Provider value={noteIdOf(plain, id)}>
                        {/* Several paths in one edit, for a control that sets more than its own. */}
                        <InheritedFontVariable.Provider value={variable}>
                          <FieldPathWrites.Provider value={writes.commitPaths}>
                            <ControlOrFont
                              id={id}
                              labelledBy={labelId}
                              control={control}
                              stored={stored}
                              actionName={actionName}
                              clearOnly={clearOnly}
                              tokens={tokens}
                              prefersDark={prefersDark}
                              pairedColour={pairedColour}
                              obscuredBy={obscuredBy}
                              describedBy={describedBy}
                              onCommit={commit}
                            />
                          </FieldPathWrites.Provider>
                        </InheritedFontVariable.Provider>
                      </InheritedNoteId.Provider>
                    </InheritedTag.Provider>
                  </InheritedSource.Provider>
                </InheritedName.Provider>
              </InheritedValue.Provider>
              <InheritedNote plain={plain} id={noteIdOf(plain, id)} />
              {/* With an inherited variable's code name, which shows only
                  while CSS names do: the field and its tag name it in words. */}
              <CssNamesLine
                id={namesId}
                names={cssNamesOf(control, plain, variable, tokenPrefix)}
              />
              <TypeSizeLineHint
                address={address}
                styles={nodeStyles}
                tokens={tokens}
                // A shared style's line height is the style's own: the hint
                // speaks of a block's.
                onBlock={target.kind !== "shared"}
                // A held variable draws no typed field, so the field's own
                // read-only answer is not this one: only a withdrawn property
                // is, and a lock refuses the write itself.
                readOnly={clearOnly}
                onCommit={commit}
              />
            </StyleFieldRow>
          </CssHint>
        </FieldNamesId.Provider>
      </OptionWrites.Provider>
    </LabelScrubRow>
  );
}

/**
 * Whether a field's own surface removes its value, so its row offers no Reset
 * as well: a value shown only to be cleared, with a Clear of its own. A held
 * variable's chip has none, its Unlink keeping the value instead, so its row
 * offers Reset as any set row does.
 */
function clearsItself(
  readOnly: boolean,
  stored: StyleValue | undefined
): boolean {
  return readOnly && !isTokenRef(stored);
}

/**
 * The value in force said under a size field whose box has no room for the
 * words, the box left empty: "Same as the text around it · 16 px". The words
 * name where it comes from, so no source tag is drawn in the box.
 */
function InheritedNote({
  plain,
  id,
}: {
  plain: PlainInherited | undefined;
  /** The id the field is described by it under, from {@link noteIdOf}. */
  id: string | undefined;
}): React.JSX.Element | null {
  if (plain?.note === undefined) return null;
  return (
    <p id={id} className="nx-style-inspector__inherited-note">
      {plain.note}
    </p>
  );
}

/** The id of the words said under a field, where any are. */
function noteIdOf(
  plain: PlainInherited | undefined,
  fieldId: string
): string | undefined {
  return plain?.note === undefined ? undefined : `${fieldId}-in-force`;
}

/**
 * What an empty field's box shows of the value in force: nothing where the
 * words are said under it instead (see {@link InheritedNote}).
 */
function shownInBox(plain: PlainInherited | undefined): string | undefined {
  return plain?.note === undefined ? plain?.shown : undefined;
}

/** A source in full, as the tag's tooltip says it. */
function fullSource(words: SourceTagWords | undefined): string | undefined {
  return words?.full;
}

/**
 * The tag a field draws in its box: none where the row offers a jump to the
 * source instead, which names it.
 */
function tagInBox(
  answer: ProvenanceAnswer | undefined,
  words: SourceTagWords | undefined
): SourceTagWords | undefined {
  return answer?.jump === undefined ? words : undefined;
}

/** The id a field's refusal is said under, or none while nothing is refused. */
function issueId(issue: unknown, errorId: string): string | undefined {
  return issue === null ? undefined : errorId;
}

/** A field's refusal, which the control points at by its id; nothing without one. */
function FieldIssue({
  id,
  issue,
}: {
  id: string;
  issue: string | null;
}): React.JSX.Element | null {
  if (issue === null) return null;
  return (
    <p className="nx-inspector__error" id={id} role="alert">
      {issue}
    </p>
  );
}

/**
 * The actions a control's breakpoint provenance earns: a reset for the row's
 * end slot, a jump for under its label, or nothing.
 *
 * Rendered ONLY where it means something: a Reset for a value authored at the
 * tier being edited, a Jump for a value that arrived from another tier, and
 * nothing at all for the unset controls that are the large majority of a panel.
 *
 * That bound is the whole design. {@link ProvenanceDot} refuses to be focusable
 * because a stop per control would double the presses to cross a section of
 * eight or more — and the same objection would apply here if every control
 * carried a button. Tying the affordance to the state that makes it meaningful
 * puts the cost only on controls the author has actually touched.
 *
 * AFTER the input in DOM order, so a keyboard user reaches the value first and
 * the action second. Before it, every control would answer its own question in
 * the wrong order: what to do about a value, then the value.
 *
 * Jump is withheld when no handler is supplied rather than rendered inert. A
 * host that cannot move the canvas — one with no width to move — would
 * otherwise offer a button that does nothing, which is worse than a missing
 * affordance because it reads as a broken one.
 */
function breakpointActions({
  answer,
  label,
  editing,
  fieldId,
  onReset,
  stored,
  readOnly,
}: {
  answer: ProvenanceAnswer | undefined;
  /**
   * The control's ACTION NAME — the containing property and the leaf together.
   *
   * The leaf label alone is not unique: `margin` and `padding` both have a
   * block start, so two controls would offer buttons called "Reset Block start"
   * and a screen-reader user could not tell which style each removes. The panel
   * already computes this for exactly that reason, and `Clear` on a token value
   * uses it.
   */
  label: string;
  editing: EditedAddress;
  /** The field this control's actions write, passed on to {@link ResetAction}. */
  fieldId: string;
  onReset: () => void;
  /** What this address stores: with no cascade, reset while it holds anything. */
  stored: StyleValue | undefined;
  /** A field drawn as a retained value, whose own Clear already resets it. */
  readOnly: boolean;
}): {
  /** The reset, for the row's end slot, or `null`. */
  readonly reset: React.JSX.Element | null;
  /** The jump to the tier the value comes from, under the label, or `null`. */
  readonly jump: React.JSX.Element | null;
} {
  /*
   * The row's one way back, so a list or an icon group needs no Clear of its
   * own. With a cascade it follows the cascade's answer: a value authored at
   * this tier is reset, revealing whatever shows through, and one arriving
   * from another tier is a jump there.
   *
   * Where the cascade gives no answer for this row — none was supplied, or
   * the tier being edited is one the canvas is not showing, so its values
   * read as unset — a value stored at this address is still reset, unless the
   * field is a retained value with a Clear of its own. What it reveals is not
   * known there, so the reset does not claim it.
   */
  const badge = answer?.badge;
  if (badge === undefined || badge.kind === "none") {
    if (stored === undefined || readOnly) return { reset: null, jump: null };
    return {
      reset: (
        <ResetAction
          revealed="unknown"
          label={label}
          editing={editing}
          fieldId={fieldId}
          onReset={onReset}
        />
      ),
      jump: null,
    };
  }
  if (badge.kind === "authored") {
    return {
      reset: (
        <ResetAction
          revealed={revealedBy(badge)}
          label={label}
          editing={editing}
          fieldId={fieldId}
          onReset={onReset}
        />
      ),
      jump: null,
    };
  }
  /*
   * The value showing came from another tier. A value stored HERE as well is
   * shadowed by it, and is still this row's to remove: the reset stays in
   * its slot beside the jump, naming nothing it reveals, since what shows
   * here once it is gone is the winning tier's business.
   */
  const reset =
    stored === undefined || readOnly ? null : (
      <ResetAction
        revealed="unknown"
        label={label}
        editing={editing}
        fieldId={fieldId}
        onReset={onReset}
      />
    );
  if (answer?.jump === undefined) return { reset, jump: null };
  return {
    reset,
    jump: (
      <JumpAction source={badge.source} label={label} onJump={answer.jump} />
    ),
  };
}

/**
 * What to call a breakpoint source in front of an author.
 *
 * ONE naming for both actions. `BreakpointSource` carries the axis precisely
 * because a site defining both makes a bare tier name ambiguous — and a
 * container tier may share its label with a viewport one — so a reset saying
 * "showing the value from Tablet" while a jump says "Tablet (container)" leaves
 * the author to work out that the two Tablets are different tiers.
 */
function sourceLabel(source: BreakpointSource): string {
  return source.axis === "container"
    ? `${source.label} (container)`
    : source.label;
}

/**
 * What a reset reveals, from an authored badge: another tier, nothing, or a
 * value passed down from an enclosing block or the page, which no tier names.
 */
function revealedBy(
  badge: Extract<BreakpointBadge, { kind: "authored" }>
): BreakpointSource | "unset" | "unknown" {
  if (badge.revealed !== undefined) return badge.revealed;
  return badge.passedDown === true ? "unknown" : "unset";
}

/**
 * Clear this control at the tier being edited, saying what will show through.
 *
 * "Reset" alone asks an author to guess whether the control becomes unset or
 * falls back to a wider tier's value. In a desktop-first cascade it is usually
 * the second, and not always base — so the fallback is named, in the accessible
 * name AND in visible text, because computing it exists to remove that guess
 * for everybody rather than for screen-reader users alone.
 */
function ResetAction({
  revealed,
  label,
  editing,
  fieldId,
  onReset,
}: {
  /**
   * What shows once this value is gone: another tier's value, nothing, or
   * `"unknown"` where no ranking of the cascade covers this tier, which the
   * names then leave unsaid rather than guess.
   */
  revealed: BreakpointSource | "unset" | "unknown";
  label: string;
  editing: EditedAddress;
  /** The field whose value this press writes. See {@link commitsFor}. */
  fieldId: string;
  onReset: () => void;
}): React.JSX.Element {
  const at = `Reset ${label} at ${editing.labelOf(editing.breakpoint)}`;
  const named =
    revealed === "unknown"
      ? at
      : revealed === "unset"
        ? `${at}, leaving it unset`
        : `${at}, showing the value from ${sourceLabel(revealed)}`;
  const tip =
    revealed === "unknown"
      ? "Reset"
      : revealed === "unset"
        ? "Reset to unset"
        : `Reset to ${sourceLabel(revealed)}`;
  return (
    <TooltipProvider delayDuration={300}>
      <ChromeTooltip content={tip}>
        <button
          type="button"
          className="nx-style-inspector__breakpoint-action"
          data-action="reset"
          {...commitsFor(fieldId)}
          onClick={onReset}
          aria-label={named}
        >
          {/* An icon at the row's end, where a "Reset to unset" line under
                every set control made each one two rows. The words are its
                tooltip and, in full, its name. */}
          <RotateCcw size={14} aria-hidden="true" />
        </button>
      </ChromeTooltip>
    </TooltipProvider>
  );
}

/**
 * Take the canvas to the tier this control's value was authored at.
 *
 * The AXIS is named beside the tier, since a site defining both makes a bare
 * tier name ambiguous and the container axis is the one an author is least
 * likely to be holding in mind.
 */
function JumpAction({
  source,
  label,
  onJump,
}: {
  source: BreakpointSource;
  label: string;
  onJump: () => void;
}): React.JSX.Element {
  const where = sourceLabel(source);
  return (
    <button
      type="button"
      className="nx-style-inspector__breakpoint-action"
      data-action="jump"
      onClick={onJump}
      aria-label={`Edit ${label} at ${where}, where its value was set`}
    >
      {/* The source, as the caption beside an inherited value says it, and
          the way there: one line rather than a caption and a "Go to". */}
      From {where}
    </button>
  );
}

function actionNameFor(propertyLabel: string, label: string): string {
  return propertyLabel === label
    ? propertyLabel
    : `${propertyLabel} ${label.toLowerCase()}`;
}
