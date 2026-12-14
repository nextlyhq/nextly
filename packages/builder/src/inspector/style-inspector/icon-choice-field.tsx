/**
 * A style value chosen from icons: alignment and direction, drawn as the way
 * content flows rather than as CSS words.
 *
 * A radio group, one tab stop on the chosen value (or the first), with the
 * arrow keys moving and choosing, wrapping at the ends, as a radio group
 * does. Each icon is named in words for assistive technology and shows that
 * name in a tooltip on hover and on keyboard focus. Pressing the chosen icon
 * again clears the value, as the panel's other toggles do.
 *
 * The values the icons do not draw sit in a small list beside the group, so
 * every value the catalogue accepts stays reachable, and a stored one shows.
 *
 * @module icon-choice-field
 */
import type { StyleValue } from "@nextlyhq/blocks-engine";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  TooltipProvider,
} from "@nextlyhq/ui";
import {
  AlignCenter,
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignHorizontalJustifyStart,
  AlignHorizontalSpaceAround,
  AlignHorizontalSpaceBetween,
  AlignJustify,
  AlignLeft,
  AlignRight,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  AlignVerticalSpaceAround,
  AlignVerticalSpaceBetween,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowRightToLine,
  ArrowUp,
  Ban,
  Baseline,
  CaseLower,
  CaseSensitive,
  CaseUpper,
  ChevronDown,
  Circle,
  Crop,
  Columns3,
  Eye,
  EyeOff,
  Grid2x2,
  Minus,
  MoreHorizontal,
  PanelRight,
  PanelRightDashed,
  Play,
  Plus,
  RectangleHorizontal,
  Shrink,
  StretchHorizontal,
  StretchVertical,
  Strikethrough,
  Underline,
  WrapText,
  X,
  createLucideIcon,
  type LucideIcon,
} from "lucide-react";
import * as React from "react";

import { TEXT_STYLE_CASES } from "../../panels/design/text-style-parts";
import { CssHint, OptionWrites, useFieldDescription } from "../css-hint";
import { arrowTo } from "../segment-choices";

import { InheritedValue } from "./inherited-value";
import type { AlignmentGroup, AlignmentOption } from "./style-alignment-icons";
import {
  foldKeyword,
  keywordLabel,
  menuKeywords,
} from "./style-keyword-labels";

/**
 * A line over an O, as Underline is a U over one: lucide has no overline, and
 * a mark drawn in its own grid sits in the set as one of its own.
 */
const Overline = createLucideIcon("overline", [
  ["path", { d: "M5 3h14", key: "line" }],
  ["circle", { cx: "12", cy: "14", r: "6", key: "letter" }],
]);

/**
 * A border's line styles, each drawn as the line it makes across the icon:
 * lucide draws no dashed, dotted or double line.
 */
const LineSolid = createLucideIcon("line-solid", [
  ["path", { d: "M3 12h18", key: "line" }],
]);
const LineDashed = createLucideIcon("line-dashed", [
  ["path", { d: "M3 12h4", key: "dash-1" }],
  ["path", { d: "M10 12h4", key: "dash-2" }],
  ["path", { d: "M17 12h4", key: "dash-3" }],
]);
const LineDotted = createLucideIcon("line-dotted", [
  ["path", { d: "M4 12h.01", key: "dot-1" }],
  ["path", { d: "M8 12h.01", key: "dot-2" }],
  ["path", { d: "M12 12h.01", key: "dot-3" }],
  ["path", { d: "M16 12h.01", key: "dot-4" }],
  ["path", { d: "M20 12h.01", key: "dot-5" }],
]);
const LineDouble = createLucideIcon("line-double", [
  ["path", { d: "M3 9h18", key: "line-1" }],
  ["path", { d: "M3 15h18", key: "line-2" }],
]);

/**
 * A size you set: a span between two stops, as a design tool draws a fixed
 * width or height, across for a width and down for a height.
 */
export const FixedAcross: LucideIcon = createLucideIcon("fixed-across", [
  ["path", { d: "M4 6v12", key: "start" }],
  ["path", { d: "M20 6v12", key: "end" }],
  ["path", { d: "M4 12h16", key: "span" }],
]);
export const FixedDown: LucideIcon = createLucideIcon("fixed-down", [
  ["path", { d: "M6 4h12", key: "start" }],
  ["path", { d: "M6 20h12", key: "end" }],
  ["path", { d: "M12 4v16", key: "span" }],
]);

/** The icons the mapping names, by their lucide export name. */
const ICONS: Readonly<Record<string, LucideIcon>> = {
  AlignCenter,
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignHorizontalJustifyStart,
  AlignHorizontalSpaceAround,
  AlignHorizontalSpaceBetween,
  AlignJustify,
  AlignLeft,
  AlignRight,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  AlignVerticalSpaceAround,
  AlignVerticalSpaceBetween,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowRightToLine,
  ArrowUp,
  Ban,
  Baseline,
  CaseLower,
  CaseSensitive,
  CaseUpper,
  ChevronDown,
  Columns3,
  Crop,
  Eye,
  EyeOff,
  Grid2x2,
  LineDashed,
  LineDotted,
  LineDouble,
  LineSolid,
  Minus,
  PanelRight,
  PanelRightDashed,
  Play,
  Plus,
  RectangleHorizontal,
  Shrink,
  StretchHorizontal,
  StretchVertical,
  Strikethrough,
  Underline,
  Overline,
  WrapText,
  X,
};

/**
 * Letter case drawn as the letters each choice makes ("Aa", "AA", "aa",
 * "Aa Bb") and named as a text style's editor names them, so the block's
 * Text group and a text style read the same.
 */
const LETTERED: Readonly<
  Record<string, ReadonlyMap<string, readonly [drawn: string, name: string]>>
> = {
  "text-transform": new Map(
    TEXT_STYLE_CASES.map(([stored, drawn, name]) => [stored, [drawn, name]])
  ),
};

/** A group's options, renamed where they are drawn as letters. */
function namedOptions(group: AlignmentGroup): readonly AlignmentOption[] {
  const letters = LETTERED[group.cssProperty];
  if (letters === undefined) return group.options;
  return group.options.map(option => {
    const name = letters.get(option.value)?.[1];
    return name === undefined ? option : { ...option, label: name };
  });
}

/** The letters an option is drawn as, where its group draws letters. */
function lettersOf(
  group: AlignmentGroup,
  option: AlignmentOption
): string | undefined {
  return LETTERED[group.cssProperty]?.get(option.value)?.[0];
}

/** How far each key moves the choice. */
const STEPS: Readonly<Record<string, number>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

type CommitOutcome = "applied" | "refused" | "unchanged";

/**
 * An option's name, and its mark when it is the value inherited from another
 * tier: drawn as a dashed ring and said in its name, since a screen reader
 * otherwise hears every option unchecked and cannot tell which applies.
 */
function inheritedMark(
  option: AlignmentOption,
  inherited: string | undefined
): { "aria-label": string; "data-inherited"?: "" } {
  return inherited !== undefined && option.value === foldKeyword(inherited)
    ? { "aria-label": `${option.label}, inherited`, "data-inherited": "" }
    : { "aria-label": option.label };
}

export function IconChoiceField({
  id,
  labelledBy,
  group,
  stored,
  actionName,
  describedBy,
  onCommit,
}: {
  id: string;
  labelledBy: string;
  group: AlignmentGroup;
  stored: StyleValue | undefined;
  /** The property's name, for naming the list of other values. */
  actionName: string;
  describedBy: string | undefined;
  onCommit: (value: StyleValue | null) => CommitOutcome;
}): React.JSX.Element {
  const current = typeof stored === "string" ? stored : undefined;
  // The value reaching this block from another tier. Its icon is marked, not
  // checked, while nothing is set here: the group shows what the canvas draws
  // without claiming this block chose it.
  const inherited = React.useContext(InheritedValue);
  const shownInherited = stored === undefined ? inherited : undefined;
  const options = namedOptions(group);
  // Matched as CSS reads a keyword, so an imported `FLEX` chooses Flex.
  const iconFor = (value: string | undefined) =>
    value === undefined
      ? -1
      : options.findIndex(option => option.value === foldKeyword(value));
  const chosen = iconFor(current);
  const buttons = React.useRef<(HTMLButtonElement | null)[]>([]);

  // Moves and chooses together, as a radio group's arrow keys do.
  const choose = (index: number) => {
    const option = options[index];
    if (option === undefined) return;
    onCommit(option.value);
    buttons.current[index]?.focus();
  };
  const onKeyDown = (event: React.KeyboardEvent, index: number) => {
    const last = options.length - 1;
    const step = STEPS[event.key];
    const target =
      step !== undefined
        ? (index + step + options.length) % options.length
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? last
            : undefined;
    if (target === undefined) return;
    event.preventDefault();
    choose(target);
  };

  // A refused value marks every control, so whichever is focused says so.
  const invalid = describedBy === undefined ? undefined : true;
  // A stored spelling the icons do not draw (the engine accepts "inherit"
  // and other spellings): in More, as stored, in the place of a value it
  // reads the same as or else first, so an active declaration never reads as
  // unset and is never listed twice.
  const more = moreValues(group, {
    current,
    chosen,
    inherited: shownInherited,
    iconFor,
  });
  // What each icon writes, from the field it is drawn in, under its name.
  const optionWrites = React.useContext(OptionWrites);
  const { help, helpId, describedByAll } = useAppliedHelp(
    group,
    current ?? shownInherited,
    describedBy
  );

  return (
    <TooltipProvider delayDuration={300}>
      <div className="nx-icon-choice">
        {/* One strip: the icons, then More as its last segment. */}
        <div className="nx-icon-choice__strip">
          <div
            role="radiogroup"
            aria-labelledby={labelledBy}
            aria-describedby={describedByAll}
            className="nx-icon-choice__group"
          >
            {options.map((option, index) => {
              const checked = index === chosen;
              // The group's one tab stop: the chosen icon, else the first.
              const stop = index === Math.max(chosen, 0);
              const Icon = ICONS[option.icon] ?? Circle;
              const letters = lettersOf(group, option);
              return (
                // Its name, then what it writes. The icon's own: the field's,
                // which says what the stored value writes, stays closed while
                // the author is on an icon, so one tooltip shows at a time.
                <CssHint
                  key={option.value}
                  summary={option.label}
                  writes={optionWrites?.(option.value)}
                >
                  <button
                    ref={button => {
                      buttons.current[index] = button;
                    }}
                    type="button"
                    // The field label's `for` lands here: a label reaches
                    // only a labelable element, and this is the group's
                    // way in.
                    {...(stop ? { id } : {})}
                    role="radio"
                    aria-checked={checked}
                    {...inheritedMark(option, shownInherited)}
                    aria-invalid={invalid}
                    tabIndex={stop ? 0 : -1}
                    data-icon={option.icon}
                    className={
                      letters === undefined
                        ? "nx-icon-choice__option"
                        : "nx-icon-choice__option nx-icon-choice__option--letters"
                    }
                    onClick={() => onCommit(checked ? null : option.value)}
                    onKeyDown={event => onKeyDown(event, index)}
                    onPointerMove={keepFromField}
                  >
                    {letters === undefined ? (
                      <Icon
                        size={16}
                        aria-hidden="true"
                        style={iconStyle(option)}
                        {...(iconClass(option) === undefined
                          ? {}
                          : { className: iconClass(option) })}
                      />
                    ) : (
                      // Named by its words; the letters show what it does.
                      <span aria-hidden="true" data-case={option.value}>
                        {letters}
                      </span>
                    )}
                  </button>
                </CssHint>
              );
            })}
          </div>
          {more.length === 0 ? null : (
            <OtherValues
              cssProperty={group.cssProperty}
              values={more}
              current={current}
              actionName={actionName}
              describedBy={describedBy}
              onCommit={onCommit}
            />
          )}
        </div>
        {help === undefined ? null : (
          <p className="nx-inspector__note nx-icon-choice__help" id={helpId}>
            {help}
          </p>
        )}
      </div>
    </TooltipProvider>
  );
}

/**
 * Keeps a pointer move on an icon from the field around it, whose own tooltip
 * would otherwise open beside the icon's. Keyboard focus needs no stop: the
 * icon's tooltip takes the keyboard's arrival first, so the field's stays
 * closed, and the field still hears the focus it shows its source line on.
 */
function keepFromField(event: React.PointerEvent): void {
  event.stopPropagation();
}

/** One icon choice: its value, its name in words, and its lucide icon. */
export interface IconChoice<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly icon: string;
}

/**
 * A plain choice drawn as icons, one always chosen (Spread's Packed, Spread
 * out, Space around, Even): a radio group in the icon strip's look, each icon
 * named for assistive technology, and on hover and keyboard focus by its name
 * over the CSS it writes. The arrow keys move and choose, as a radio group's
 * do. A choice is never cleared by pressing it again: the row has no unset.
 */
export function IconChoices<T extends string>({
  options,
  on,
  labelledBy,
  writes,
  onChoose,
}: {
  options: readonly IconChoice<T>[];
  /** The chosen one, or none while what is stored is no choice's value. */
  on: T | undefined;
  labelledBy: string;
  /** What each choice writes, shown under its name. */
  writes: Readonly<Record<T, string>>;
  onChoose: (value: T) => void;
}): React.JSX.Element {
  const allowed = options.map(() => true);
  const stop = on ?? options[0]?.value;
  const buttons = React.useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div className="nx-icon-choice">
      <div className="nx-icon-choice__strip">
        <div
          role="radiogroup"
          aria-labelledby={labelledBy}
          className="nx-icon-choice__group"
        >
          {options.map((option, index) => {
            const Icon = ICONS[option.icon] ?? Circle;
            return (
              <CssHint
                key={option.value}
                summary={option.label}
                writes={writes[option.value]}
              >
                <button
                  ref={button => {
                    buttons.current[index] = button;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={on === option.value}
                  aria-label={option.label}
                  tabIndex={stop === option.value ? 0 : -1}
                  data-icon={option.icon}
                  className="nx-icon-choice__option"
                  onClick={() => onChoose(option.value)}
                  onKeyDown={event =>
                    arrowTo(event, index, allowed, next => {
                      const target = options[next];
                      if (target === undefined) return;
                      onChoose(target.value);
                      buttons.current[next]?.focus();
                    })
                  }
                >
                  <Icon size={16} aria-hidden="true" />
                </button>
              </CssHint>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * The values beside the icons: the group's list, with a stored value no icon
 * draws in the place of the one it reads the same as, or else first. So is
 * an inherited value no icon draws, so the field shows what the canvas uses
 * rather than nothing at all.
 */
function moreValues(
  group: AlignmentGroup,
  {
    current,
    chosen,
    inherited,
    iconFor,
  }: {
    current: string | undefined;
    chosen: number;
    inherited: string | undefined;
    iconFor: (value: string | undefined) => number;
  }
): readonly string[] {
  const unlisted =
    current !== undefined
      ? chosen === -1
        ? current
        : ""
      : inherited !== undefined && iconFor(inherited) === -1
        ? inherited
        : "";
  return menuKeywords(group.cssProperty, group.rest, unlisted);
}

/**
 * What the value that applies does, set here or inherited, where the group
 * says it in words (an image's fit), and the ids the group is described by
 * with that line among them.
 */
function useAppliedHelp(
  group: AlignmentGroup,
  applies: string | undefined,
  describedBy: string | undefined
): {
  help: string | undefined;
  helpId: string;
  describedByAll: string | undefined;
} {
  const helpId = React.useId();
  const help =
    applies === undefined ? undefined : group.help?.[foldKeyword(applies)];
  const ids = [describedBy, help === undefined ? undefined : helpId].filter(
    (id): id is string => id !== undefined
  );
  return {
    help,
    helpId,
    describedByAll: ids.length === 0 ? undefined : ids.join(" "),
  };
}

/** The class an icon is drawn with: turned a quarter, for text down the page. */
function iconClass(
  option: AlignmentGroup["options"][number]
): string | undefined {
  return option.rotated === true ? "nx-icon-choice__rotated" : undefined;
}

/** The transform that maps an icon's own directions onto the container's. */
function iconStyle(
  option: AlignmentGroup["options"][number]
): React.CSSProperties | undefined {
  return option.matrix === undefined
    ? undefined
    : { transform: `matrix(${option.matrix.join(", ")}, 0, 0)` };
}

/**
 * The values the icons do not draw, as the strip's last segment: "⋯" until one
 * of them is the value, then that value's own spelling.
 */
function OtherValues({
  cssProperty,
  values,
  current,
  actionName,
  describedBy,
  onCommit,
}: {
  /** The property the values are named for. */
  cssProperty: string;
  values: readonly string[];
  current: string | undefined;
  actionName: string;
  describedBy: string | undefined;
  onCommit: (value: StyleValue | null) => CommitOutcome;
}): React.JSX.Element {
  // The refusal, and the CSS names while they are shown.
  const described = useFieldDescription(describedBy);
  const value =
    current !== undefined && values.includes(current) ? current : "";
  // An inherited value with no icon of its own lives here: More is ringed
  // as an inherited icon is, and says which value applies.
  const inherited = React.useContext(InheritedValue);
  const shows =
    current === undefined &&
    inherited !== undefined &&
    values.includes(inherited)
      ? inherited
      : undefined;
  return (
    <Select value={value} onValueChange={next => onCommit(next)}>
      <SelectTrigger
        className="nx-icon-choice__more"
        data-inherited={shows === undefined ? undefined : ""}
        title={shows}
        aria-label={
          shows === undefined
            ? `More ${actionName} values`
            : `More ${actionName} values, showing ${keywordLabel(cssProperty, shows)}`
        }
        aria-describedby={described}
        aria-invalid={describedBy === undefined ? undefined : true}
      >
        <SelectValue
          placeholder={<MoreHorizontal size={16} aria-hidden="true" />}
        />
      </SelectTrigger>
      <SelectContent>
        {/* In words, the CSS spelling in the tooltip; see style-keyword-labels. */}
        {values.map(other => (
          <SelectItem key={other} value={other} title={other}>
            {keywordLabel(cssProperty, other)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
