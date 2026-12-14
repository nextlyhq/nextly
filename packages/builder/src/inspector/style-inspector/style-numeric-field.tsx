"use client";

/**
 * The numeric field: a number with its unit, the keywords offered beside
 * it, scrubbing its label, and how a unit is read, shown and described.
 *
 * @module style-numeric-field
 */
import {
  trimCssWhitespace,
  type SiteTokenSet,
  type StyleLeaf,
  type StyleValue,
} from "@nextlyhq/blocks-engine";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@nextlyhq/ui";
import * as React from "react";

import { useCanvasTokenMode } from "../../canvas/prefers-dark";
import { UNIT_MENU_WORDS } from "../../glossary/editor-words";
import { VariableChoice } from "../../panels/design/variable-choice";
import type { StyleControl } from "../../styles/style-controls";
import {
  CSS_NUMBER,
  measurementOf,
  measurementOfText,
  pxReadingOf,
  scrubbedValue,
  scrubOrigin,
  steppedValue,
  unitChoicesFor,
  withDefaultUnit,
  withUnit,
} from "../../styles/style-numeric";
import { useFieldDescription } from "../css-hint";

import {
  InheritedNoteId,
  InheritedTag,
  InheritedValue,
} from "./inherited-value";
import { useLabelScrub } from "./label-scrub";
import { SourceTag, type SourceTagWords } from "./source-tag";
import { CompactSides } from "./spacing-box";
import type { CommitOutcome } from "./style-field-surroundings";
import { keywordLabel } from "./style-keyword-labels";
import {
  useDraft,
  useHeldBlur,
  commitDraft,
  TextField,
  storedText,
  useTypesLive,
} from "./style-text-field";

/**
 * Keywords a menu leaves out, still accepted when typed and still shown when
 * stored: a font size's absolute sizes say no size an author can picture
 * ("x-large"), where the type scale above them does.
 */
const UNOFFERED_KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  "font-size": [
    "xx-small",
    "x-small",
    "small",
    "medium",
    "large",
    "x-large",
    "xx-large",
    "xxx-large",
  ],
};

/**
 * A number written as text, as CSS reads one (`0.5`, `1e-7`), with only the
 * whitespace CSS trims around it: not JavaScript's `\s`, which also takes a
 * no-break space the engine refuses. `undefined` for anything else.
 */
export function textNumber(text: string): number | undefined {
  const trimmed = trimCssWhitespace(text);
  return CSS_NUMBER.test(trimmed) ? Number(trimmed) : undefined;
}

/**
 * What describes a number field: its own description, and the words for its
 * unit while what it shows is a number, or nothing at all. What it shows is
 * the draft, or, while that is empty, the inherited value it hints. A keyword
 * such as `inherit` has no unit to be said in.
 */
export function describedWithUnit(
  describedBy: string | undefined,
  unitWords: string | undefined,
  draft: string,
  inherited: string | undefined
): string | undefined {
  const shown = trimCssWhitespace(draft) === "" ? (inherited ?? "") : draft;
  const keyword =
    trimCssWhitespace(shown) !== "" && textNumber(shown) === undefined;
  return unitWords === undefined || keyword
    ? describedBy
    : [describedBy, unitWords].filter(Boolean).join(" ");
}

/**
 * What describes a field, with the words said under it for the value in
 * force where there are some: a description, never what marks it invalid.
 */
function withNote(
  describedBy: string | undefined,
  noteId: string | undefined
): string | undefined {
  return [describedBy, noteId].filter(Boolean).join(" ") || undefined;
}

/**
 * The id of words naming a field's unit for a screen reader, where the unit
 * shows only as a sign beside it (opacity's %). Read by the number field and
 * added to what describes it, never to what marks it invalid.
 */
export const UnitWords: React.Context<string | undefined> = React.createContext<
  string | undefined
>(undefined);

/**
 * The text field, plus the affordances a value that is one measurement earns.
 *
 * The input stays a TEXT field whatever the value is, which is the whole design:
 * `auto`, `clamp(...)`, a shorthand and a token all remain typeable and none is
 * rewritten. The numeric behaviour is LAYERED on — arrow keys step the quantity
 * and a menu swaps the unit — and both disengage silently when the current value
 * is not a single measurement, so nothing an author can express is taken away by
 * the field being clever about the common case.
 */
export function NumericField({
  id,
  control,
  stored,
  actionName,
  tokens,
  describedBy,
  onCommit,
  onType,
  seed,
  offerVariables = true,
}: {
  id: string;
  control: StyleControl;
  stored: StyleValue | undefined;
  tokens: SiteTokenSet | undefined;
  /**
   * What the field starts with in place of the stored value, as if typed:
   * the digit that opened a spacing side's popover.
   */
  seed?: string | undefined;
  /**
   * Whether the field offers the site's saved values beside it (the ◇); a
   * spacing side's popover lists them as its presets instead.
   */
  offerVariables?: boolean;
  /**
   * This control's own name, position included.
   *
   * Taken from the caller rather than derived from the property here: a
   * composite draws one of these per side, and a name built from the property
   * alone would give all four of `padding`'s menus the same accessible name,
   * leaving a screen reader no way to tell which side one edits.
   */
  actionName: string;
  describedBy: string | undefined;
  onCommit: (value: StyleValue | null) => CommitOutcome;
  /**
   * The write a keystroke or a label drag makes where the panel writes as it
   * is typed, where it differs from the commit: a Design value is drawn on
   * the canvas meanwhile and stored once, by the commit, when the edit ends.
   * `onCommit` when omitted. Given the value as the commit would be: a bare
   * number with the unit shown.
   */
  onType?: ((value: StyleValue | null) => CommitOutcome) | undefined;
}): React.JSX.Element {
  // The refusal, and the CSS names while they are shown.
  const described = useFieldDescription(describedBy);
  // Words for a unit shown only as a sign beside the field, for its description.
  const unitWords = React.useContext(UnitWords);
  // The value reaching the field from another tier, which it shows as a hint.
  const inheritedHint = React.useContext(InheritedValue);
  // The words for it said under the field instead, which describe it.
  const noteId = React.useContext(InheritedNoteId);
  const units = unitChoicesFor(control.leaf);
  // The draft lives HERE rather than inside the text field, because two
  // controls edit one value and the unit menu was reading the other copy. An
  // author who types `20` over `12px` and then picks `rem` had the blur refuse
  // the unitless draft, leaving `12px` stored — and the menu composed from
  // THAT, committing `12rem` and discarding the 20 they were looking at.
  // Owned here rather than by the field, so the suffix can step aside while
  // the field shows a unit being typed. Escape ends that typing too, so the
  // value it puts back shows its unit in the suffix again.
  const [typing, setTyping] = React.useState(false);
  const { draft, setDraft, live } = useDraft(stored, () => setTyping(false));
  useSeededDraft(seed, setDraft);
  // Read from the DRAFT, so the menu offers units for the quantity on screen
  // and swaps the unit on that quantity rather than on a superseded one.
  const measurement = measurementOfText(draft);
  // The menu is shown only where it can act. Rendered against a value it cannot
  // decompose, every choice in it would be a no-op, and a disabled-looking
  // control that silently does nothing is worse than one that is not there.
  //
  // A UNITLESS draft keeps the menu rather than losing it, because typing the
  // quantity and then choosing the unit is an ordinary way to write one — and a
  // control that vanishes mid-edit is worse than one showing no selection. A
  // leaf with no units to offer never reaches this: `unitChoicesFor` answers
  // empty for anything that is not a dimension, so `line-height` as a number
  // has no menu to gain a unit from.
  // Not in the spacing box, whose sides take the unit as typed.
  const compact = React.useContext(CompactSides);
  const unitMenu = useFieldUnit({
    leaf: control.leaf,
    stored,
    draft,
    setDraft,
    onCommit,
  });
  const { unit, keywords } = unitMenu;
  const showUnits = !compact && unitMenu.acts;
  const hold = useHeldBlur(storedText(stored));
  const shownTag = useInFieldTag(stored, inheritedHint, typing);
  const suffix = suffixState(unitMenu, typing, measurement);
  const menu = useValueMenu({
    showUnits,
    suffix,
    // A unit picked straight after typing finishes the same edit: one undo
    // step takes the number and its unit back together.
    chooseUnit: choice => {
      live.join(() => unitMenu.choose(choice));
      live.end();
    },
  });
  // A stored unit the candidate list does not carry — `ch`, or an uppercase
  // `PX` the validator folds — is live and compiles while matching no item, and
  // a controlled select over it renders an EMPTY trigger above a value that is
  // doing something. Offered verbatim as its own item, which is what the
  // keyword select above already does for a value outside its vocabulary.
  const extraUnit = unlistedUnit(measurement, units);
  const typed = typedWrite(onType, control, unit);
  const commitText = useNumericLabelScrub({
    control,
    stored,
    draft,
    unit,
    setDraft,
    setTyping,
    onCommit,
    onType: typed.onType,
  });

  return (
    <div className="nx-style-inspector__numeric">
      <TextField
        id={id}
        control={control}
        stored={stored}
        draft={draft}
        setDraft={setDraft}
        tokens={tokens}
        describedBy={withNote(
          describedWithUnit(describedBy, unitWords, draft, inheritedHint),
          noteId
        )}
        invalid={describedBy !== undefined}
        // With no menu drawn there is nothing to hold for: its refs are empty.
        editing={{ holdBlur: hold.holdBlur, typing, setTyping }}
        live={live}
        {...typed}
        onCommit={commitText}
        // The unit shown in the suffix is left out of the field.
        {...suffixedText(control, unit, unitMenu.isKeyword, showUnits)}
        onStep={(draft, delta) => {
          const value = withDefaultUnit(control.leaf, draft, unit) ?? draft;
          const next = steppedValue(
            control.leaf,
            value,
            delta * stepScale(control.leaf.cssProperty, value)
          );
          // `undefined` means this value cannot be stepped or the result would
          // be refused, so the key does nothing rather than writing a value the
          // document then rejects.
          if (next === undefined) return null;
          onCommit(next);
          return String(next);
        }}
      />
      <UnitMenu
        unitsShown={showUnits}
        {...menu}
        hold={hold}
        actionName={actionName}
        described={described}
        invalid={describedBy !== undefined}
        extraUnit={extraUnit}
        units={units}
        cssProperty={control.leaf.cssProperty}
        keywords={keywords}
        draft={draft}
      />
      {showUnits && !unitMenu.isKeyword ? (
        // An empty field reads out the value reaching it, which it shows.
        <PxReading
          draft={draft === "" ? (inheritedHint ?? "") : draft}
          unit={unit}
        />
      ) : null}
      <InFieldTag {...shownTag} />
      {/* After the value and its px readout, so "2.25 rem · 36 px" reads as
          one, the saved values that fit the field, where any do: "◇ 4".
          None in a side of the box, or where the caller lists them itself. */}
      {offerVariables && !compact ? (
        <VariableChoice
          leaf={control.leaf}
          tokens={tokens}
          current={undefined}
          label={actionName}
          onPick={identity => onCommit({ $token: identity })}
        />
      ) : null}
    </div>
  );
}

/**
 * The source tag the box shows: where the value in force comes from, while
 * the field holds no value of its own. While one is being typed, the tag the
 * empty field showed keeps its place out of sight: the panel writes the
 * first keystroke, which ends what reached the field, and the box must not
 * shift beside the value being typed. Gone once the typing ends.
 */
function useInFieldTag(
  stored: StyleValue | undefined,
  inherited: string | undefined,
  typing: boolean
): { words: SourceTagWords | undefined; held: boolean } {
  const words = React.useContext(InheritedTag);
  const compact = React.useContext(CompactSides);
  const shown = !compact && stored === undefined && inherited !== undefined;
  const last = React.useRef<SourceTagWords | undefined>(undefined);
  // None on a side of the box, which has no room for one.
  if (shown) last.current = words;
  else if (compact || !typing) last.current = undefined;
  return shown ? { words, held: false } : { words: last.current, held: true };
}

/**
 * The source tag of the value in force, in the box beside the value it
 * marks, while the field holds no value of its own. Hidden from assistive
 * technology, which hears the source in the field's name from the label's
 * own tag; the label's is drawn out of sight while this one shows.
 */
function InFieldTag({
  words,
  held,
}: {
  words: SourceTagWords | undefined;
  /** Whether it only holds its place, the field having a value now. */
  held: boolean;
}): React.JSX.Element | null {
  if (words === undefined) return null;
  return (
    <span
      className="nx-style-inspector__in-field-tag"
      aria-hidden="true"
      data-held={held ? "" : undefined}
    >
      <SourceTag {...words} />
    </span>
  );
}

/**
 * A value in rem or em read in px beside its unit, "· 36 px" after "2.25"
 * and "rem", so a size written relative to the text reads as the size the
 * page draws at the site's root. Nothing for any other unit.
 */
function PxReading({
  draft,
  unit,
}: {
  draft: string;
  unit: string;
}): React.JSX.Element | null {
  const px = pxReadingOf(draft, unit);
  if (px === undefined) return null;
  return <span className="nx-style-inspector__px-reading">{`· ${px} px`}</span>;
}

/**
 * Each keystroke's and each drag move's write where it is not the commit
 * (`NumericField`'s `onType`), given the unit the field shows, as the commit
 * is: as props for the text field, empty where there is none.
 */
function typedWrite(
  onType: ((value: StyleValue | null) => CommitOutcome) | undefined,
  control: StyleControl,
  unit: string
): { onType?: (value: StyleValue | null) => CommitOutcome } {
  if (onType === undefined) return {};
  return {
    onType: value => onType(withDefaultUnit(control.leaf, value, unit)),
  };
}

/**
 * What a numeric field's unit menu shows: the unit in its trigger while units
 * are listed, and what a choice does, which is the unit's own choice. The
 * site's saved values are never in it: they have the ◇ beside the field.
 */
function useValueMenu({
  showUnits,
  suffix,
  chooseUnit,
}: {
  showUnits: boolean;
  suffix: { value: string; placeholder: string };
  chooseUnit: (choice: string) => void;
}): {
  value: string;
  placeholder: string;
  choose: (choice: string) => void;
} {
  const shown = showUnits ? suffix : { value: "", placeholder: "" };
  return { ...shown, choose: chooseUnit };
}

/**
 * A length field's unit menu: its units, a stored unit it doesn't list, and
 * its keywords after a line. Units only, never saved values.
 *
 * The units are listed only where a choice of one could act. Over a value
 * they cannot act on (`calc()`, an inherited `auto`) nothing is drawn.
 */
function UnitMenu({
  unitsShown,
  value,
  placeholder,
  hold,
  choose,
  actionName,
  described,
  invalid,
  extraUnit,
  units,
  cssProperty,
  keywords,
  draft,
}: {
  unitsShown: boolean;
  value: string;
  placeholder: string;
  hold: ReturnType<typeof useHeldBlur>;
  choose: (choice: string) => void;
  actionName: string;
  described: string | undefined;
  invalid: boolean;
  extraUnit: string | null;
  units: readonly string[];
  cssProperty: string;
  keywords: readonly string[];
  draft: string;
}): React.JSX.Element | null {
  if (!unitsShown) return null;
  return (
    <Select
      // The empty string, never `undefined`. Radix reads `""` as "no
      // selection" and shows the placeholder, while `undefined` switches it
      // from controlled to UNCONTROLLED — where it keeps whatever was last
      // picked, so a unit added and then undone leaves the trigger still
      // displaying it while the draft has none. The draft is the only unit
      // state, and passing `undefined` would give it a second one.
      value={value}
      onValueChange={hold.choosing(choose)}
      onOpenChange={hold.onOpenChange}
    >
      <SelectTrigger
        ref={hold.trigger}
        onBlur={hold.onTriggerBlur}
        className="nx-style-inspector__unit"
        aria-label={`Unit for ${actionName}`}
        // A unit change can be refused — a document at its byte limit, a
        // value the validator rejects — and the message that explains it is
        // rendered once for the field. Pointed at from HERE as well as from
        // the text input, because a screen-reader user who returns to the
        // menu is otherwise on the control that failed with nothing saying
        // so and no way to reach the reason.
        aria-describedby={described}
        aria-invalid={invalid ? true : undefined}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent ref={hold.content}>
        <UnitItems
          shown={unitsShown}
          extraUnit={extraUnit}
          units={units}
          cssProperty={cssProperty}
          keywords={keywords}
          draft={draft}
        />
      </SelectContent>
    </Select>
  );
}

/** The units an author reaches for first, listed above "More". */
const FIRST_UNITS: readonly string[] = ["px", "%"];

/** The widths, whose menus list Fit content first too. */
const WIDTH_PROPERTIES: ReadonlySet<string> = new Set([
  "width",
  "min-width",
  "max-width",
]);

/**
 * A unit menu's choices by how often an author reaches for them: px, %,
 * Auto and, on a width, Fit content first; the other units under "More";
 * the other keywords after a line. Each only where the field takes it, in
 * the order the field lists them.
 */
function unitMenuGroups(
  units: readonly string[],
  keywords: readonly string[],
  cssProperty: string
): {
  readonly first: readonly string[];
  readonly firstKeywords: readonly string[];
  readonly more: readonly string[];
  readonly otherKeywords: readonly string[];
} {
  const common = WIDTH_PROPERTIES.has(cssProperty)
    ? ["auto", "fit-content"]
    : ["auto"];
  const firstKeywords = common.filter(keyword => keywords.includes(keyword));
  return {
    first: units.filter(unit => FIRST_UNITS.includes(unit)),
    firstKeywords,
    more: units.filter(unit => !FIRST_UNITS.includes(unit)),
    otherKeywords: keywords.filter(keyword => !firstKeywords.includes(keyword)),
  };
}

/**
 * A unit menu's own choices: a stored unit it doesn't list, then its units
 * and keywords as {@link unitMenuGroups} orders them. Nothing where no unit
 * choice could act.
 */
function UnitItems({
  shown,
  extraUnit,
  units,
  cssProperty,
  keywords,
  draft,
}: {
  shown: boolean;
  extraUnit: string | null;
  units: readonly string[];
  cssProperty: string;
  keywords: readonly string[];
  draft: string;
}): React.JSX.Element | null {
  if (!shown) return null;
  const groups = unitMenuGroups(units, keywords, cssProperty);
  return (
    <>
      {extraUnit === null ? null : (
        <SelectItem value={extraUnit}>{extraUnit}</SelectItem>
      )}
      {groups.first.map(choice => (
        <SelectItem key={choice} value={choice}>
          {choice}
        </SelectItem>
      ))}
      {groups.firstKeywords.map(keyword => (
        <KeywordItem
          key={keyword}
          cssProperty={cssProperty}
          keyword={keyword}
        />
      ))}
      {groups.more.length === 0 ? null : (
        <SelectGroup>
          <SelectLabel className="nx-style-inspector__unit-more">
            {UNIT_MENU_WORDS.more}
          </SelectLabel>
          {groups.more.map(choice => (
            <SelectItem key={choice} value={choice}>
              {choice}
            </SelectItem>
          ))}
        </SelectGroup>
      )}
      <KeywordItems
        cssProperty={cssProperty}
        keywords={groups.otherKeywords}
        draft={draft}
      />
    </>
  );
}

/** One keyword in a unit menu, in words, with its CSS spelling in the tooltip. */
function KeywordItem({
  cssProperty,
  keyword,
}: {
  cssProperty: string;
  keyword: string;
}): React.JSX.Element {
  return (
    <SelectItem value={keyword} title={keyword}>
      {keywordLabel(cssProperty, keyword)}
    </SelectItem>
  );
}

/**
 * The seed put in the draft once, after the draft has read the stored value:
 * the first character of a value typed on a spacing side, which opened it.
 */
function useSeededDraft(
  seed: string | undefined,
  setDraft: (value: string) => void
): void {
  const first = React.useRef(seed);
  React.useEffect(() => {
    if (first.current !== undefined) setDraft(first.current);
  }, [setDraft]);
}

/**
 * A unit menu's keywords after a line, in words with the CSS spelling in the
 * tooltip; see style-keyword-labels. Those a menu leaves out are left out
 * unless the field holds one.
 */
function KeywordItems({
  cssProperty,
  keywords,
  draft,
}: {
  cssProperty: string;
  keywords: readonly string[];
  draft: string;
}): React.JSX.Element | null {
  const unoffered = UNOFFERED_KEYWORDS[cssProperty] ?? [];
  const offered = keywords.filter(
    keyword => keyword === draft || !unoffered.includes(keyword)
  );
  if (offered.length === 0) return null;
  return (
    <>
      <SelectSeparator />
      {offered.map(keyword => (
        <KeywordItem
          key={keyword}
          cssProperty={cssProperty}
          keyword={keyword}
        />
      ))}
    </>
  );
}

/**
 * The unit a measurement carries that the menu does not list, or `null`.
 * Its own function so the field reads as what it draws, not as the test.
 */
function unlistedUnit(
  measurement: ReturnType<typeof measurementOfText>,
  units: readonly string[]
): string | null {
  const unit = unitOf(measurement);
  return unit !== undefined && !units.includes(unit) ? unit : null;
}

/**
 * The number field's value, offered to its row's label to drag: shown in the
 * field while the pointer is down, written as it moves where the panel writes
 * as it is typed, and written on release through the same commit as a typed
 * value, the whole drag one undo step.
 *
 * @returns the field's own commit for its text: a bare number given the unit
 *   the field shows ("24" is 24px), and nothing written while a drag owns the
 *   value — a blur mid-drag would write the preview, and the release again.
 */
function useNumericLabelScrub({
  control,
  stored,
  draft,
  unit,
  setDraft,
  setTyping,
  onCommit,
  onType,
}: {
  control: StyleControl;
  stored: StyleValue | undefined;
  draft: string;
  unit: string;
  setDraft: (value: string) => void;
  setTyping: (typing: boolean) => void;
  onCommit: (value: StyleValue | null) => CommitOutcome;
  /** A move's write where it is not the commit; see `NumericField`. */
  onType: ((value: StyleValue | null) => CommitOutcome) | undefined;
}): (value: StyleValue | null) => CommitOutcome {
  const inherited = React.useContext(InheritedValue);
  const mode = useCanvasTokenMode();
  const commitText = (value: StyleValue | null): CommitOutcome =>
    onCommit(withDefaultUnit(control.leaf, value, unit));
  const typesLive = useTypesLive();
  const writeWith =
    (commit: (value: StyleValue | null) => CommitOutcome) =>
    (value: string | number): void => {
      commitDraft({
        draft: String(value),
        stored,
        kind: control.kind,
        leaf: control.leaf,
        // A drag writes a quantity, never a variable's name, so no variable
        // is matched against it.
        tokens: undefined,
        mode,
        onCommit: commit,
        setDraft,
      });
    };
  const write = writeWith(commitText);
  const owning = useLabelScrub({
    origin: scrubOrigin(control.leaf, draft, unit, inherited),
    at: (from, delta) =>
      scrubbedValue(
        control.leaf,
        from,
        delta * stepScale(control.leaf.cssProperty, from)
      ),
    draft,
    show: text => {
      // Shown as a value, not as typing, so the unit stays beside it.
      setTyping(false);
      setDraft(text);
    },
    reset: () => {
      setTyping(false);
      setDraft(storedText(stored));
    },
    commit: write,
    // Through the same commit as the release, past the field's own writes,
    // which wait while the drag owns the value.
    // A move is the field's own write unless it has one of its own.
    ...(typesLive
      ? { preview: onType === undefined ? write : writeWith(onType) }
      : {}),
  });
  // "refused" keeps the text on screen, which is the drag's live value.
  return value => (owning() ? "refused" : commitText(value));
}

/**
 * A field's hint while it shows its unit: what an unset value IS where the
 * property's initial value is a word ("Auto" for a width or a height, "None"
 * for a max size), so the hint never reads like a real default; letter
 * spacing's "0", which is what an unset one adds; otherwise nothing, never an
 * example number. Margin allows `auto` but starts at 0, so it shows nothing.
 * A position's offset shows nothing either: `auto` is a value an author sets
 * there on purpose (to undo a pin), and an "Auto" hint on an offset left
 * unset read as that value.
 */
function bareNumberHint(control: StyleControl): string {
  const { leaf } = control;
  const keywords = leaf.kind === "dimension" ? (leaf.keywords ?? []) : [];
  const css = leaf.cssProperty;
  // Unset, letter spacing is the font's own, none added: "0 em".
  if (css === "letter-spacing") return "0";
  if (keywords.includes("none") && /^max-/.test(css)) return "None";
  if (keywords.includes("auto") && !/^(margin|padding|inset)/.test(css)) {
    return "Auto";
  }
  return "";
}

/** A value that is one variable and nothing else: `var(--site-font-size-h2)`. */
const VARIABLE_ALONE = /^var\(\s*--[\w-]+\s*\)$/;

/**
 * Whether a choice in the unit menu can act: on a measurement, a keyword, or
 * any bare number the commit will give the unit (".5", "1e3" included, by the
 * same grammar). On an empty field only when what shows there is a
 * measurement or nothing: an inherited "auto" or "clamp(…)" beside "px"
 * would read as one value it is not. An inherited variable alone, a Site text
 * size, acts too: the field never shows it as text, and the next number takes
 * the unit chosen, as on any empty field.
 */
function unitActs(
  draft: string,
  measurement: ReturnType<typeof measurementOfText>,
  inherited: string | undefined,
  isKeyword: boolean
): boolean {
  const text = trimCssWhitespace(draft);
  if (text === "") {
    return (
      inherited === undefined ||
      measurementOfText(inherited) !== undefined ||
      VARIABLE_ALONE.test(trimCssWhitespace(inherited))
    );
  }
  return measurement !== undefined || isKeyword || CSS_NUMBER.test(text);
}

/**
 * How much of a unit one arrow step or one pixel of a label drag is, where a
 * whole one is too coarse: letter spacing in em moves by a hundredth (a
 * tenth with Shift), since a whole em sets the letters a whole letter apart.
 * One everywhere else.
 */
function stepScale(cssProperty: string, value: StyleValue): number {
  return cssProperty === "letter-spacing" && measurementOf(value)?.unit === "em"
    ? 0.01
    : 1;
}

/**
 * The units a property starts in, where it is not its first listed unit:
 * letter spacing in em, so it keeps its proportion to the text's size.
 */
const STARTING_UNITS: Readonly<Record<string, string>> = {
  "letter-spacing": "em",
};

/** The unit an empty field starts in: its own, where it takes it, else its first. */
function startingUnit(
  cssProperty: string,
  units: readonly string[]
): string | undefined {
  const own = STARTING_UNITS[cssProperty];
  return own !== undefined && units.includes(own) ? own : units[0];
}

/** The first unit that says one, in order of precedence, else px. */
function shownUnit(candidates: readonly (string | undefined)[]): string {
  return candidates.find(candidate => candidate !== undefined) ?? "px";
}

/**
 * How the field reads beside its unit suffix: the unit left out of the value
 * and the hint ("2" beside "rem"), a keyword shown once, in the suffix, and a
 * hint that says what an unset value is. Nothing when no suffix is shown.
 */
function suffixedText(
  control: StyleControl,
  unit: string,
  isKeyword: boolean,
  shown: boolean
): { display?: (text: string) => string; fallbackHint?: string } {
  if (!shown) return {};
  const fallbackHint = bareNumberHint(control);
  return {
    display: isKeyword
      ? () => ""
      : text => {
          // A length in another unit (an inherited "2px" beside a pending
          // "rem") is not shown beside this one, which would read as one
          // value it is not; the plain hint takes its place.
          const other = unitOf(measurementOfText(text));
          return other !== undefined && other !== unit
            ? fallbackHint
            : withoutUnit(text, unit);
        },
    fallbackHint,
  };
}

/** A measurement's unit, or `undefined` for none or a bare number. */
function unitOf(
  measurement: ReturnType<typeof measurementOfText>
): string | undefined {
  return measurement === undefined || measurement.unit === ""
    ? undefined
    : measurement.unit;
}

/** A length's text without the unit shown beside it: "2rem" beside "rem" reads "2". */
function withoutUnit(text: string, unit: string): string {
  const trimmed = trimCssWhitespace(text);
  const number = trimmed.slice(0, trimmed.length - unit.length);
  return trimmed.toLowerCase().endsWith(unit.toLowerCase()) &&
    CSS_NUMBER.test(number)
    ? number
    : text;
}

/**
 * The unit a length field shows and a bare number takes: the one the draft
 * already carries, else the one the author last chose, else the leaf's first
 * (px). Its keywords, `auto` and the rest, are offered after the units.
 *
 * `acts` says whether a choice in the menu can do anything: an empty field,
 * whose bare number will take the unit shown, one measurement, or one of the
 * keywords. Over anything else — `calc()`, scientific notation — every choice
 * would be a no-op, and a control that silently does nothing is worse than
 * none.
 */
function useFieldUnit({
  leaf,
  stored,
  draft,
  setDraft,
  onCommit,
}: {
  leaf: StyleLeaf;
  stored: StyleValue | undefined;
  draft: string;
  setDraft: (value: string) => void;
  onCommit: (value: StyleValue | null) => CommitOutcome;
}): {
  unit: string;
  keywords: readonly string[];
  isKeyword: boolean;
  acts: boolean;
  value: string;
  choose: (choice: string) => void;
} {
  const [chosen, setChosen] = React.useState<string | undefined>(undefined);
  const measurement = measurementOfText(draft);
  const units = unitChoicesFor(leaf);
  const keywords = leaf.kind === "dimension" ? (leaf.keywords ?? []) : [];
  const inherited = React.useContext(InheritedValue);
  // The unit the draft says, else the one just chosen, else the stored
  // value's, else the inherited value's, so a new number keeps the unit the
  // author sees; px only when nothing says another.
  const unit = shownUnit([
    unitOf(measurement),
    chosen,
    unitOf(measurementOf(stored)),
    unitOf(inherited === undefined ? undefined : measurementOfText(inherited)),
    startingUnit(leaf.cssProperty, units),
  ]);
  const isKeyword = keywords.includes(draft);
  const write = (value: string) => {
    if (onCommit(value) !== "refused") setDraft(value);
  };
  return {
    unit,
    keywords,
    isKeyword,
    acts:
      units.length > 0 && unitActs(draft, measurement, inherited, isKeyword),
    // A unit chosen over a stored keyword shows at once, though nothing is
    // written until a number is typed.
    value: isKeyword && chosen === undefined ? draft : unit,
    choose: choice => {
      // A keyword is a whole value, written as chosen.
      if (keywords.includes(choice)) {
        setChosen(undefined);
        return write(choice);
      }
      setChosen(choice);
      // Composed from the draft, which is what the author is looking at;
      // with no number on screen yet, the unit waits for one.
      const next = withUnit(leaf, draft, choice);
      if (next !== undefined) write(next);
    },
  };
}

/**
 * What the unit suffix shows. While the field shows typed text that carries
 * its own unit or a keyword ("2ch", "auto"), nothing: the text says it once,
 * where the suffix beside it read as "2ch ch".
 */
function suffixState(
  unitMenu: { value: string; isKeyword: boolean },
  typing: boolean,
  measurement: ReturnType<typeof measurementOfText>
): { value: string; placeholder: string } {
  const typedOwn =
    typing && (unitMenu.isKeyword || unitOf(measurement) !== undefined);
  return typedOwn
    ? { value: "", placeholder: "" }
    : { value: unitMenu.value, placeholder: "unit" };
}
