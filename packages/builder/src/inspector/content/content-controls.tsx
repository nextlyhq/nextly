"use client";

/**
 * The Content tab's controls, one per prop type, looked up by the type a
 * block's prop declares.
 *
 * A registry rather than a switch, so each value type has the control that
 * fits it and a new type is one entry here. The record is typed over
 * `CONTENT_CONTROL_TYPES`, the list the inspection reads to mark a prop
 * supported, so a type cannot be supported without a control or drawn
 * without being supported.
 *
 * **Every control draws its own label and the field the label names.** A
 * label pointing at an element that is not there is announced as a field
 * nobody can reach, so the label and its control are one unit here.
 *
 * **Text writes as it is typed**, so the canvas follows each keystroke. The
 * writes of one stretch of typing are one undo step (`live-draft.ts`), which
 * ends on blur or Enter, so one undo takes back one edit, not one letter.
 * Discrete controls (a checkbox, a select) commit at once: there is no typing
 * to group.
 *
 * This module holds the text, checkbox, select, list, icon and unsupported
 * controls and the lookup, and is the entry for the rest: the host's services
 * and what every control takes are in `content-services.ts`, the media
 * control in `media-controls.tsx`, and the rich text control in
 * `rich-text-control.tsx`.
 *
 * @module content-controls
 */

import {
  isOneParagraphProp,
  ITEM_SCHEMA_MAX_DEPTH,
  optionLabel,
  NO_ICON,
  type PropSchema,
  takesLineBreaks,
} from "@nextlyhq/blocks-engine";
import {
  Button,
  IconField,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Textarea,
} from "@nextlyhq/ui";
import { ArrowDown, ArrowUp, GripVertical, Trash2 } from "lucide-react";
import * as React from "react";

import { LIST_ITEM_WORDS, NO_ICON_WORDS } from "../../glossary/editor-words";
import { radioGroupStep } from "../../shared/roving-radios";
import type { AskedSetting } from "../../store/editor-asks";
import { typedNumber, useLiveDraft } from "../../store/live-draft";
import {
  fitsSideBySide,
  type SideBySideRoom,
} from "../../styles/style-numeric";
import { propWrites } from "../code-hints";
import { commitOnEnter } from "../commit-on-enter";
import { CssHint } from "../css-hint";
import { FieldRow, type FieldRowType } from "../field-row";
import { propLabel, type EditableProp } from "../inspector";
import { SHORTCUT_IDS } from "../style-inspector/block-shortcuts-field";

import { BlockStyleIconContext } from "./block-style-icon";
import { CollectionControl, SortControl } from "./collection-loop-controls";
import {
  CONTENT_CONTROL_TYPES,
  hasContentControl,
  type ContentControlType,
} from "./content-control-types";
import type { ContentControl, ContentControlProps } from "./content-services";
import { EntryFieldControl } from "./entry-field-control";
import { loadLucideIcons } from "./lucide-icon-source";
import { MediaControl } from "./media-controls";
import { MenuLinksControl } from "./menu-links-control";
import { MenuPhoneMenuOnControl } from "./menu-phone-control";
import { useRecentIcons } from "./recent-icons";
import { RelationControl } from "./relation-control";
import { RichTextControl } from "./rich-text-control";
import { useLimitedField } from "./text-limit";

// The host's services and what every control takes, the media controls and
// the rich text control live in modules of their own beside it; every name
// this module exported still is.
// Part of this module's exported names; no importer in the package reads it.
// fallow-ignore-next-line unused-type
export type { LoopRelation } from "./content-services";
export {
  type ContentControl,
  type ContentControlProps,
  type ContentServices,
  ContentServicesContext,
  type EntryQuery,
  type FoundEntry,
  type FoundMedia,
  type LinkTarget,
  type LinkTargetQuery,
  type ListEntriesCount,
  type LoopCollection,
  type LoopListField,
  type MediaPickerProps,
  type MediaSummary,
  type PickedMedia,
} from "./content-services";
export {
  ChosenMedia,
  MediaChoice,
  MediaField,
  useMediaSummary,
} from "./media-controls";
export { RichTextField } from "./rich-text-control";

export { CONTENT_CONTROL_TYPES };

/**
 * Takes the author to one of the shown block's settings on another tab, as a
 * page check's item does: the panel shows the tab, opens the setting's
 * section and puts the cursor in it. Provided by the Content tab where the
 * editor can; without it a control says where the setting is in words.
 */
export const AskSettingContext: React.Context<
  ((setting: AskedSetting) => void) | undefined
> = React.createContext<((setting: AskedSetting) => void) | undefined>(
  undefined
);

/**
 * The words a block gives a prop to explain it (`hint`), shown under its
 * control and read as its description, or `undefined` for none.
 */
function propHint(prop: EditableProp): string | undefined {
  return typeof prop.schema.hint === "string" && prop.schema.hint !== ""
    ? prop.schema.hint
    : undefined;
}

/** A prop's value as editable text, or empty when it is not representable. */
function storedText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

/**
 * A field the author types into: text, textarea, url, number.
 *
 * Holds its own text while focused, and writes each keystroke as it goes in,
 * so the canvas follows the typing; the stretch is one undo step, ended by
 * blur or Enter. A number that is not one yet (emptied, a lone sign) writes
 * nothing, so the canvas keeps the last one, and the field shows that last
 * number again when it is left.
 */
function TextishControl({
  id,
  prop,
  disabled,
  onCommit,
  label,
  placeholder,
}: ContentControlProps & {
  /** What the field shows, muted, while it holds no text; never its value. */
  placeholder?: string | undefined;
}): React.JSX.Element {
  // Only a primitive becomes text. `String({})` is "[object Object]", and a
  // field showing that would WRITE it, turning a prop the panel cannot
  // represent into a string that permanently replaces it. An unrepresentable
  // value shows empty and, because a write compares against this, an
  // untouched field writes nothing.
  const stored = storedText(prop.value);
  const live = useLiveDraft(stored);
  const number = prop.schema.type === "number";

  // A keystroke's write, answering whether it moved the document.
  const write = (text: string): boolean => {
    if (!number) {
      return text !== stored && onCommit(prop.name, text) !== null;
    }
    // A number field writes only a number: NaN survives JSON as `null` and
    // reaches the renderer as a missing prop.
    const parsed = typedNumber(text);
    if (parsed === undefined) return false;
    if (stored.trim() !== "" && parsed === Number(stored)) return false;
    return onCommit(prop.name, parsed) !== null;
  };

  // The edit ends: a number that is not one yet goes back to the last one
  // written, and the next keystroke starts a new undo step.
  const send = () => {
    if (number && typedNumber(live.draft) === undefined) {
      live.setDraft(stored);
    }
    live.end();
  };

  const hint = propHint(prop);
  const name = label ?? propLabel(prop.name, prop.schema);
  // The limit the block declares on this text: counted near it, refused
  // past it, never cut. Described by the hint too.
  const limited = useLimitedField({
    id,
    name,
    schema: prop.schema,
    text: live.draft,
    hint,
  });
  const shared = {
    id,
    disabled,
    value: live.draft,
    placeholder,
    ...limited.inputProps,
    onBlur: send,
    onChange: (
      event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
    ) => live.type(event.target.value, write),
  };

  return (
    <FieldRow
      type={typedRowType(prop)}
      label={name}
      htmlFor={id}
      data-content-control={prop.schema.type}
    >
      {prop.schema.type === "textarea" ? (
        <Textarea {...shared} rows={3} />
      ) : takesLineBreaks(prop.schema) ? (
        // A line that takes breaks (a heading's text): a box, so a break
        // typed with Shift+Enter is kept and shown, where Enter alone still
        // ends the edit, as it does in a one-line field.
        <Textarea
          {...shared}
          rows={2}
          onKeyDown={event => {
            if (!event.shiftKey) commitOnEnter(event, send);
          }}
        />
      ) : (
        <Input
          {...shared}
          type={prop.schema.type === "number" ? "number" : "text"}
          inputMode={prop.schema.type === "url" ? "url" : undefined}
          // Enter ends the edit as well as blur: a single-line field is
          // where an author expects Enter to mean "done", so what they type
          // next is a new undo step.
          onKeyDown={event => {
            commitOnEnter(event, send);
          }}
        />
      )}
      {/* The help line, then the limit's count under it. */}
      {hint === undefined ? null : (
        <p className="nx-inspector__note" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {limited.notes}
    </FieldRow>
  );
}

/**
 * Where a typed field's label sits: above a wide value (a box of text, a
 * line that takes breaks, a link), beside a short one (a word, a number).
 */
function typedRowType(prop: EditableProp): FieldRowType {
  return prop.schema.type === "textarea" ||
    prop.schema.type === "url" ||
    takesLineBreaks(prop.schema)
    ? "above"
    : "beside";
}

/**
 * A `text` prop: typed, unless its block asks for a control that offers the
 * values it can hold (`display: "collection"` or `display: "sort"`), which
 * fall back to typing where the host cannot list them.
 */
function TextControl(props: ContentControlProps): React.JSX.Element {
  const display = props.prop.schema.display;
  if (display === ICON_NAME_DISPLAY) return <IconNameControl {...props} />;
  const typed = <TextishControl {...props} />;
  if (display === "collection") {
    return <CollectionControl {...props} fallback={typed} />;
  }
  if (display === "sort") {
    return <SortControl {...props} fallback={typed} />;
  }
  return typed;
}

/**
 * A yes-or-no prop, as a switch whose label says what "on" does ("Open by
 * default"), committed the moment it changes.
 */
function CheckboxControl(props: ContentControlProps): React.JSX.Element {
  return props.prop.schema.display === ICON_DECORATIVE_DISPLAY ? (
    <IconDecorativeControl {...props} />
  ) : (
    <SwitchControl {...props} />
  );
}

/** A yes-or-no prop's switch row, as {@link CheckboxControl} draws it. */
function SwitchControl({
  id,
  prop,
  disabled,
  onCommit,
  label,
}: ContentControlProps): React.JSX.Element {
  // A block's words for what "on" means beyond the label (a Button's
  // Disabled: "Visitors can't press it."), under the row and read as the
  // switch's description, as a typed field's hint is.
  const hint = propHint(prop);
  return (
    // As every other row is: the label in the label column, the switch in the
    // control column, where a switch drawn before its label broke the column.
    <FieldRow
      label={label ?? propLabel(prop.name, prop.schema)}
      htmlFor={id}
      hint={hint}
      hintId={`${id}-hint`}
      data-content-control="checkbox"
    >
      <Switch
        id={id}
        disabled={disabled}
        checked={(prop.value ?? prop.defaultValue) === true}
        onCheckedChange={checked => onCommit(prop.name, checked)}
        {...(hint === undefined ? {} : { "aria-describedby": `${id}-hint` })}
      />
    </FieldRow>
  );
}

/**
 * How much room the Content tab's control column has for a row of options:
 * the Level of a heading (H1 to H6) and "This tab · A new tab" fit; a set of
 * long names does not, and stays a menu.
 */
const CONTENT_ROW: SideBySideRoom = { maxCount: 6, maxEach: 9, maxTotal: 18 };

/**
 * The option a switch turns on and the one it turns off, for a select whose
 * block asks for a switch (`display: "switch"`, `switchOn: "<option>"`), or
 * `undefined` where the declaration is not one a switch can draw (anything
 * but exactly two options, one of them `switchOn`) or `stored` is neither.
 */
function switchPairOf(
  prop: EditableProp,
  stored: string | undefined
): readonly [on: string, off: string] | undefined {
  const on = prop.schema.switchOn;
  if (prop.schema.display !== "switch" || typeof on !== "string") {
    return undefined;
  }
  if (prop.options.length !== 2 || !prop.options.includes(on)) return undefined;
  const off = prop.options.find(option => option !== on);
  if (off === undefined) return undefined;
  return stored === undefined || stored === on || stored === off
    ? [on, off]
    : undefined;
}

/**
 * A pair of options as one switch, named by the words of the option it turns
 * on, with the block's `hint`, when it gives one, as its description.
 */
function PairSwitch({
  id,
  prop,
  pair: [on, off],
  on: checked,
  disabled,
  onCommit,
}: Pick<ContentControlProps, "id" | "prop" | "disabled" | "onCommit"> & {
  pair: readonly [on: string, off: string];
  on: boolean;
}): React.JSX.Element {
  const hint = propHint(prop);
  return (
    <FieldRow
      label={optionLabel(prop.schema, on)}
      htmlFor={id}
      hint={hint}
      hintId={`${id}-hint`}
      data-content-control="select"
      data-display="switch"
    >
      <Switch
        id={id}
        disabled={disabled}
        checked={checked}
        {...(hint === undefined ? {} : { "aria-describedby": `${id}-hint` })}
        onCheckedChange={next => onCommit(prop.name, next ? on : off)}
      />
    </FieldRow>
  );
}

/**
 * One of a declared set of options, committed the moment it is chosen. A set
 * whose words fit side by side is drawn as a row of buttons, so every choice
 * is on screen; a longer one is a menu, and a pair the block asks to show as
 * a switch is one.
 */
function SelectControl({
  id,
  prop,
  disabled,
  onCommit,
  label,
}: ContentControlProps): React.JSX.Element {
  // A Menu's "Collapse at", which its block asks to offer the site's
  // own screen sizes.
  if (prop.schema.display === "menu-phone-on") {
    return (
      <MenuPhoneMenuOnControl
        id={id}
        prop={prop}
        disabled={disabled}
        onCommit={onCommit}
        Segmented={SegmentedChoice}
      />
    );
  }
  const name = label ?? propLabel(prop.name, prop.schema);
  const labels = prop.options.map(option => optionLabel(prop.schema, option));
  // The stored choice, or the block's default while none is stored.
  const shown = prop.value ?? prop.defaultValue;
  const stored = typeof shown === "string" ? shown : undefined;
  // Two options and a block asking for a switch: one yes-or-no row, named by
  // the words of the option it turns on. A stored value that is neither is
  // left to the menu below, which can show it, rather than read as "off" and
  // replaced at the first click.
  const pair = switchPairOf(prop, stored);
  if (pair !== undefined) {
    return (
      <PairSwitch
        id={id}
        prop={prop}
        pair={pair}
        on={stored === pair[0]}
        disabled={disabled}
        onCommit={onCommit}
      />
    );
  }
  // A stored value outside the options is shown by the menu, which can say
  // what it is; a row of buttons would show none chosen and replace it.
  // A block can ask for a menu with `display: "menu"`, so one prop reads the
  // same on every block whatever options each offers. Read through the
  // schema's open option keys rather than a declared field, so a block
  // already using `display` for something of its own keeps type-checking;
  // only the value "menu" means anything here.
  // A menu, too, where the block declares what each choice writes: the menu
  // is where that code is shown beside the words.
  const segmented =
    prop.schema.display !== "menu" &&
    !prop.options.some(
      option => optionCode(prop.schema, option) !== undefined
    ) &&
    fitsSideBySide(labels, CONTENT_ROW) &&
    (stored === undefined || prop.options.includes(stored));
  // The block's words for the choice ("Use Heading 1 once per page."),
  // under it and read as its description, as a typed field's are.
  const hint = propHint(prop);
  const hintId = `${id}-hint`;
  if (segmented) {
    return (
      <FieldRow
        label={name}
        labelId={`${id}-label`}
        hint={hint}
        hintId={hintId}
        data-content-control="select"
      >
        <SegmentedChoice
          id={id}
          labelledBy={`${id}-label`}
          describedBy={hint === undefined ? undefined : hintId}
          options={prop.options}
          labels={labels}
          value={stored}
          disabled={disabled}
          onChoose={next => onCommit(prop.name, next)}
        />
      </FieldRow>
    );
  }
  return (
    <FieldRow
      label={name}
      htmlFor={id}
      hint={hint}
      hintId={hintId}
      data-content-control="select"
    >
      <Select
        disabled={disabled}
        value={stored}
        onValueChange={next => onCommit(prop.name, next)}
      >
        {/* What the chosen option writes, on hover or keyboard focus. */}
        <CssHint writes={propWrites(prop.schema, stored)}>
          <SelectTrigger
            id={id}
            {...(hint === undefined ? {} : { "aria-describedby": hintId })}
          >
            <SelectValue placeholder="Choose" />
          </SelectTrigger>
        </CssHint>
        <SelectContent>
          {prop.options.map((option, index) => {
            const written = shownCode(prop.schema, option, labels[index]);
            return (
              <SelectItem key={option} value={option}>
                {labels[index]}
                {/* What the choice writes, muted, where the block says: an
                    HTML tag reads as words, with the tag still there. The
                    closed menu draws the chosen item's text, so it reads the
                    same. */}
                {written === undefined ? null : (
                  <code className="nx-inspector__option-value">{written}</code>
                )}
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
    </FieldRow>
  );
}

/**
 * A choice of one among a few options, as a row of radio buttons: the arrow
 * keys move the choice, as in any radio group, and only the chosen one (or the
 * first, with none chosen) is in the tab order.
 */
export function SegmentedChoice({
  id,
  labelledBy,
  describedBy,
  options,
  labels,
  value,
  disabled,
  onChoose,
}: {
  id: string;
  labelledBy: string;
  /** The choice's help line, read as the group's description. */
  describedBy?: string | undefined;
  options: readonly string[];
  labels: readonly string[];
  value: string | undefined;
  disabled: boolean;
  onChoose: (option: string) => void;
}): React.JSX.Element {
  const buttons = React.useRef<Array<HTMLButtonElement | null>>([]);
  const chosen = value === undefined ? -1 : options.indexOf(value);
  const stop = chosen === -1 ? 0 : chosen;
  return (
    <div
      id={id}
      className="nx-style-inspector__toggle"
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
    >
      {options.map((option, index) => (
        <button
          key={option}
          ref={element => {
            buttons.current[index] = element;
          }}
          type="button"
          role="radio"
          aria-checked={index === chosen}
          tabIndex={index === stop ? 0 : -1}
          disabled={disabled}
          onClick={() => onChoose(option)}
          onKeyDown={event => {
            const step = radioGroupStep(event.key);
            if (step === null) return;
            event.preventDefault();
            const next = (index + step + options.length) % options.length;
            buttons.current[next]?.focus();
            onChoose(options[next] ?? option);
          }}
        >
          {labels[index]}
        </button>
      ))}
    </div>
  );
}

/**
 * An item field as a control sees it: a prop of its own, read from one
 * record. A style editor's own settings (a button style's Icon and Place)
 * are read the same way, from the style.
 */
export function itemProp(
  name: string,
  schema: EditableProp["schema"],
  value: unknown
): EditableProp {
  const options = Array.isArray(schema.options)
    ? schema.options.filter(
        (option): option is string => typeof option === "string"
      )
    : [];
  return {
    name,
    schema,
    value,
    supported: hasContentControl(schema.type),
    options,
    // An item's fields are drawn whole: the rules that leave a block's prop
    // out read the block's other props, which an item does not have.
    offered: true,
    // The parent array control's `disabled` already holds the item fields.
    readOnly: false,
  };
}

/** A record's own fields, or none for a value that is not a plain record. */
function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** An item schema's fields, when the prop declares one. */
function itemSchemaOf(
  schema: EditableProp["schema"]
): readonly [string, EditableProp["schema"]][] | undefined {
  const item = schema.item;
  if (typeof item !== "object" || item === null || Array.isArray(item))
    return undefined;
  const fields = Object.entries(item).filter(
    (entry): entry is [string, EditableProp["schema"]] =>
      typeof entry[1] === "object" &&
      entry[1] !== null &&
      typeof entry[1].type === "string"
  );
  return fields.length > 0 ? fields : undefined;
}

/**
 * A list: of plain text (`of: "text"`), or of records an item schema
 * describes (`of: "object"` with `item`). Each item is edited with the
 * registry's own controls, and every change — an edit, an add, a removal, a
 * move — writes the whole list once, so each is one entry in the history.
 */
function ArrayControl({
  id,
  prop,
  disabled,
  onCommit,
  services,
  depth = 0,
}: ContentControlProps): React.JSX.Element {
  // Items past the engine's bound are not drawn, so nothing is offered that
  // the readers bounded the same way (a relation search) would refuse.
  if (depth >= ITEM_SCHEMA_MAX_DEPTH) return <UnsupportedField prop={prop} />;
  // A Menu's links, which its block asks to be drawn as its rows.
  if (prop.schema.display === "menu-links") {
    return (
      <MenuLinksControl
        id={id}
        prop={prop}
        disabled={disabled}
        onCommit={onCommit}
        services={services}
      />
    );
  }
  return (
    <ArrayItems
      id={id}
      prop={prop}
      disabled={disabled}
      onCommit={onCommit}
      services={services}
      depth={depth}
    />
  );
}

/**
 * How long a moved item stays highlighted at its new place: long enough to
 * find it after the list redraws, short enough to be gone before the next
 * edit. Its wash fades in and out with the editor's opt-in motion
 * (`base.css`); its edge comes and goes at once.
 */
const MOVED_HIGHLIGHT_MS = 1200;

/**
 * The type a dragged item's handle carries, so only a drag that began at one
 * of this list's own handles is taken, and a drop elsewhere inserts no text.
 */
const ITEM_DRAG_TYPE = "application/x-nextly-list-item";

/** The item last moved: where it is now, and which button moved it. */
interface MovedItem {
  readonly index: number;
  /**
   * The list the move wrote. The highlight shows only while the list drawn
   * is that one: an undo, or a change from the canvas, puts another item at
   * `index`, and the highlight would then mark the wrong one.
   */
  readonly list: readonly unknown[];
  /** Counts moves, so a second move to the same place starts its moment afresh. */
  readonly turn: number;
  /** The button that moved it, which keeps focus on the item; none for a drag. */
  readonly by?: "up" | "down" | undefined;
}

/** An item's Move up and Move down, as drawn. */
interface MoveButtons {
  up: HTMLButtonElement | null;
  down: HTMLButtonElement | null;
}

/** Whether two lists hold the same items in the same order. */
function sameItems(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a === b) return true;
  return (
    a.length === b.length &&
    a.every(
      (item, at) =>
        Object.is(item, b[at]) || JSON.stringify(item) === JSON.stringify(b[at])
    )
  );
}

/**
 * Where focus goes once an item has moved: the button that moved it, at its
 * new place, or the other where that one is off (Move down on the last).
 */
function focusAfterMove(
  at: MoveButtons | undefined,
  by: "up" | "down"
): HTMLButtonElement | null | undefined {
  if (at === undefined) return undefined;
  const [same, other] = by === "up" ? [at.up, at.down] : [at.down, at.up];
  return same?.disabled === false ? same : other;
}

/**
 * A list's items and its actions, inside the bound {@link ArrayControl} keeps.
 *
 * An item moves by its Move up and Move down, the keyboard's way, or by
 * dragging its handle, the pointer's. However it moves, it is highlighted for
 * a moment at its new place and "Moved to position N" is said, so a move of
 * two items that look alike (two empty ones) can be seen and heard.
 */
function ArrayItems({
  id,
  prop,
  disabled,
  onCommit,
  services,
  depth,
}: ContentControlProps & { depth: number }): React.JSX.Element {
  const label = propLabel(prop.name, prop.schema);
  const list = Array.isArray(prop.value) ? prop.value : [];
  const records = prop.schema.of === "object";
  const fields = records ? itemSchemaOf(prop.schema) : undefined;
  const [moved, setMoved] = React.useState<MovedItem | null>(null);
  const [dragged, setDragged] = React.useState<number | null>(null);
  // What the live region says of the last move; it outlasts the highlight.
  const [said, setSaid] = React.useState<{
    readonly words: string;
    readonly turn: number;
  } | null>(null);
  const turns = React.useRef(0);
  // Each item's Move up and Move down, so focus can follow a moved item.
  const buttons = React.useRef<MoveButtons[]>([]);
  // The list as last written, not as this render drew it. Clicking an
  // action blurs the item being typed in first, and that blur commits it; an
  // action built from the drawn list would then write over the words just
  // committed. Every write goes through here and every action reads from it.
  const latest = React.useRef(list);
  latest.current = list;
  const store = (next: unknown[]) => {
    // Advanced only when the write lands: a refused one (a cap, a lock that
    // arrived) changed nothing, and the next action must not start from it.
    const outcome = onCommit(prop.name, next);
    if (outcome !== null) latest.current = next;
    // Answered as is, so an item's field typing live reads a refusal as one
    // and does not take the next stored value for its own write's echo.
    return outcome;
  };
  // Any other change (an edit, an add, a removal) ends the highlight, whose
  // place would otherwise point at an item that is no longer the moved one.
  const write = (next: unknown[]) => {
    setMoved(null);
    return store(next);
  };
  // "Item 1", "Item 2": each item sits in the group the setting's own name
  // labels, so repeating that name ("Items, item 1") says it twice.
  const position = (index: number) => `Item ${index + 1}`;
  // Whether `at` is a place in the list as last written.
  const inList = (at: number) => at >= 0 && at < latest.current.length;
  const moveTo = (from: number, to: number, by?: "up" | "down") => {
    if (from === to || !inList(from) || !inList(to)) return;
    const next = [...latest.current];
    const [taken] = next.splice(from, 1);
    next.splice(to, 0, taken);
    // A refused move moved nothing, so nothing is highlighted or said.
    if (store(next) === null) return;
    turns.current += 1;
    setMoved({ index: to, list: next, turn: turns.current, by });
    setSaid({ words: LIST_ITEM_WORDS.movedTo(to + 1), turn: turns.current });
  };

  // The place of the item to highlight: the one moved, while the list drawn
  // is still the one its move wrote.
  const highlighted =
    moved !== null && sameItems(moved.list, list) ? moved.index : undefined;

  // Focus stays with the item a button moved, on the same button at its new
  // place, so pressing again moves it on; at an end, where that button is
  // off, on the other.
  React.useLayoutEffect(() => {
    if (moved?.by === undefined) return;
    focusAfterMove(buttons.current[moved.index], moved.by)?.focus();
  }, [moved]);

  // The highlight is a moment's, not a state the item keeps.
  React.useEffect(() => {
    if (moved === null) return;
    const timer = setTimeout(() => setMoved(null), MOVED_HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [moved]);

  return (
    <FieldRow
      type="above"
      label={label}
      labelId={`${id}-label`}
      data-content-control="array"
    >
      <div
        className="nx-inspector__array"
        role="group"
        aria-labelledby={`${id}-label`}
      >
        {records && fields === undefined ? (
          <p className="nx-inspector__note">
            These items can&apos;t be edited here.
          </p>
        ) : (
          <>
            {list.map((item, index) => (
              <div
                // Positions are what identify an item: a list holds no ids.
                key={index}
                className="nx-inspector__array-item"
                role="group"
                aria-label={position(index)}
                data-builder-animates=""
                data-moved={highlighted === index ? "" : undefined}
                data-dragged={dragged === index ? "" : undefined}
                onDragOver={event => {
                  // Only a drag from this list's own handles is taken.
                  if (dragged === null) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                }}
                onDrop={event => {
                  if (dragged === null) return;
                  event.preventDefault();
                  moveTo(dragged, index);
                  setDragged(null);
                }}
              >
                {/* The pointer's way to move an item. Hidden from assistive
                    technology and out of the tab order: Move up and Move
                    down are the keyboard's way, and say what they do. */}
                <span
                  className="nx-inspector__array-grip"
                  aria-hidden="true"
                  draggable={!disabled}
                  data-disabled={disabled ? "" : undefined}
                  onDragStart={event => {
                    setDragged(index);
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData(ITEM_DRAG_TYPE, String(index));
                  }}
                  onDragEnd={() => setDragged(null)}
                >
                  <GripVertical />
                </span>
                <div className="nx-inspector__array-fields">
                  {fields === undefined ? (
                    <TextishControl
                      id={`${id}-${index}`}
                      // Each item held to the limit the list declares
                      // for its texts, as the page's save holds it.
                      prop={itemProp(
                        `${prop.name}.${index}`,
                        prop.schema.maxLength === undefined
                          ? { type: "text" }
                          : { type: "text", maxLength: prop.schema.maxLength },
                        item
                      )}
                      label={position(index)}
                      // Shown, muted, only while the item has no text: two
                      // empty items are told apart from a missing field, and
                      // the word is never written to the list.
                      placeholder={LIST_ITEM_WORDS.empty}
                      disabled={disabled}
                      onCommit={(_, value) =>
                        write(
                          latest.current.map((each, at) =>
                            at === index ? value : each
                          )
                        )
                      }
                    />
                  ) : (
                    fields.map(([name, schema]) => {
                      const Control = contentControlFor(schema.type);
                      const record = recordOf(item);
                      return Control === undefined ? (
                        <UnsupportedField key={name} prop={{ name, schema }} />
                      ) : (
                        <Control
                          key={name}
                          id={`${id}-${index}-${name}`}
                          depth={depth + 1}
                          prop={itemProp(name, schema, record[name])}
                          disabled={disabled}
                          services={services}
                          onCommit={(field, value) =>
                            write(
                              latest.current.map((each, at) => {
                                if (at !== index) return each;
                                const next = { ...recordOf(each) };
                                if (value === undefined) delete next[field];
                                else next[field] = value;
                                return next;
                              })
                            )
                          }
                        />
                      );
                    })
                  )}
                </div>
                <div className="nx-inspector__array-actions">
                  <Button
                    ref={element => {
                      (buttons.current[index] ??= { up: null, down: null }).up =
                        element;
                    }}
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    disabled={disabled || index === 0}
                    aria-label={`Move ${position(index)} up`}
                    onClick={() => moveTo(index, index - 1, "up")}
                  >
                    <ArrowUp aria-hidden="true" />
                  </Button>
                  <Button
                    ref={element => {
                      (buttons.current[index] ??= {
                        up: null,
                        down: null,
                      }).down = element;
                    }}
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    disabled={disabled || index === list.length - 1}
                    aria-label={`Move ${position(index)} down`}
                    onClick={() => moveTo(index, index + 1, "down")}
                  >
                    <ArrowDown aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    disabled={disabled}
                    aria-label={`Remove ${position(index)}`}
                    onClick={() =>
                      write(latest.current.filter((_, at) => at !== index))
                    }
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>
              </div>
            ))}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              aria-label={`Add to ${label}`}
              onClick={() => write([...latest.current, records ? {} : ""])}
            >
              Add
            </Button>
          </>
        )}
        {/* Where a move is said. Each announcement is a new node, so a
            second move to the same place is read again rather than taken
            for text that did not change. */}
        <p className="nx-sr-only" role="status">
          {said === null ? null : <span key={said.turn}>{said.words}</span>}
        </p>
      </div>
    </FieldRow>
  );
}

/**
 * A prop this panel has no control for, listed rather than omitted, at the
 * top level and inside a list's items alike. A block declaring a prop the
 * panel cannot draw is still a block with that prop, and hiding it presents
 * an incomplete block as a complete one: an author would conclude the field
 * does not exist rather than that it is edited elsewhere.
 *
 * Named in plain text, not by a label: a label names a control, and one
 * pointing at nothing reads to a screen reader as a field nobody can reach.
 */
export function UnsupportedField({
  prop,
}: {
  prop: Pick<EditableProp, "name" | "schema">;
}): React.JSX.Element {
  return (
    <FieldRow
      label={propLabel(prop.name, prop.schema)}
      hint={`Not editable here (${prop.schema.type}).`}
      data-unsupported=""
    />
  );
}

/**
 * An `icon` prop: the chosen icon, drawn with its name and set, as one button
 * that opens a search-first picker, and a clear button. The picker offers the
 * author's recent icons first, from the host's store. The set loads when
 * the control first draws an icon or opens its picker. A chosen icon commits
 * at once, as one undo step; clearing removes the prop. An id the set no
 * longer draws is shown with a warning and kept until another is chosen.
 */
function IconControl({
  id,
  prop,
  disabled,
  onCommit,
  label,
  services,
}: ContentControlProps): React.JSX.Element {
  const name = label ?? propLabel(prop.name, prop.schema);
  const store = services?.recentIcons;
  // One list per store, which every Icon control on screen draws: a choice
  // made in another is here too, at once.
  const [recent, remember] = useRecentIcons(store);
  // A Button wearing a style with an icon draws it until it sets its own;
  // "No icon" removes it from this block alone.
  const styleIcon = React.useContext(BlockStyleIconContext);
  const none = prop.value === NO_ICON;
  // "No icon" is a row of its own under the Icon's, as every switch is.
  return (
    <>
      <FieldRow label={name} htmlFor={id} data-content-control="icon">
        <IconField
          id={id}
          label={name}
          value={iconFieldValue(prop.value)}
          disabled={disabled}
          loadIcons={loadLucideIcons}
          {...(store === undefined ? {} : { recentIcons: recent })}
          onChange={next => {
            if (next !== null) remember(next);
            onCommit(prop.name, next ?? undefined);
          }}
        />
        {prop.schema.display === ICON_SIZED_DISPLAY ? <IconSizeWay /> : null}
      </FieldRow>
      {!offersNoIcon(prop.name, styleIcon, none) ? null : (
        <NoIconSwitch
          id={`${id}-none`}
          on={none}
          disabled={disabled}
          onChange={on => onCommit(prop.name, on ? NO_ICON : undefined)}
        />
      )}
    </>
  );
}

/**
 * The `display` an Icon block's own props declare, for the three rows drawn
 * for it here: the icon with the way to its size, whether it is decorative,
 * and the name it is read out by.
 */
const ICON_SIZED_DISPLAY = "sized";
const ICON_DECORATIVE_DISPLAY = "icon-decorative";
const ICON_NAME_DISPLAY = "icon-name";

/** The Icon block's props these rows read beside their own. */
const ICON_DECORATIVE_PROP = "decorative";
const ICON_LABEL_PROP = "label";

/**
 * Under an Icon's field: its size is set in Style › Size, the one place the
 * Icon is sized, so an author looking for it in Content is taken there.
 */
function IconSizeWay(): React.JSX.Element {
  const ask = React.useContext(AskSettingContext);
  return (
    <p className="nx-inspector__note" data-content-control="icon-size-way">
      {"Set its size in "}
      {ask === undefined ? (
        "Style › Size"
      ) : (
        <button
          type="button"
          className="nx-settings-note__link"
          onClick={() => ask({ tab: "style", id: SHORTCUT_IDS.size })}
        >
          Style › Size
        </button>
      )}
      .
    </p>
  );
}

/**
 * Whether an Icon's stored props link it somewhere: an address, or an entry
 * named by its collection and id, as the block's link props hold them.
 */
function iconLinks(
  values: Readonly<Record<string, unknown>> | undefined
): boolean {
  const has = (name: string) => storedText(values?.[name]).trim() !== "";
  return has("href") || (has("entryCollection") && has("entryId"));
}

/**
 * Whether an Icon is decorative, as the page reads it: its choice, or, for
 * one stored before the choice existed, whether its label is empty. The
 * block's upgrade writes the choice into every icon it reads, so the second
 * reading is for an icon handed to the panel un-upgraded.
 */
function iconDecorative(
  values: Readonly<Record<string, unknown>> | undefined
): boolean {
  const chosen = values?.[ICON_DECORATIVE_PROP];
  return typeof chosen === "boolean"
    ? chosen
    : storedText(values?.[ICON_LABEL_PROP]).trim() === "";
}

/**
 * "Decorative": on, screen readers skip the icon; off, they read its name,
 * given in the row under it. Not offered for a linked icon, which is always
 * named: a link a screen reader cannot hear cannot be followed.
 */
function IconDecorativeControl(props: ContentControlProps): React.JSX.Element {
  const { id, prop, disabled, onCommit, values } = props;
  if (iconLinks(values)) return <></>;
  return (
    <FieldRow
      label={props.label ?? propLabel(prop.name, prop.schema)}
      htmlFor={id}
      hint="Hidden from screen readers. Turn off to name it for what it means."
      hintId={`${id}-hint`}
      data-content-control="icon-decorative"
    >
      <Switch
        id={id}
        disabled={disabled}
        checked={iconDecorative(values)}
        onCheckedChange={checked => onCommit(prop.name, checked)}
        aria-describedby={`${id}-hint`}
      />
    </FieldRow>
  );
}

/**
 * The name an Icon is read out by: for a named icon, what it means; for a
 * linked one, where the link goes. Not drawn while the icon is decorative.
 */
function IconNameControl(props: ContentControlProps): React.JSX.Element {
  const linked = iconLinks(props.values);
  if (!linked && iconDecorative(props.values)) return <></>;
  const hint = linked
    ? "Say where the link goes, for screen readers."
    : "Say what the icon means here, for screen readers.";
  return (
    <TextishControl
      {...props}
      prop={{ ...props.prop, schema: { ...props.prop.schema, hint } }}
    />
  );
}

/** The icon the field shows: a stored id, or none for nothing or "No icon". */
function iconFieldValue(value: unknown): string | null {
  return typeof value === "string" && value !== "" && value !== NO_ICON
    ? value
    : null;
}

/**
 * Whether a block's Icon offers "No icon": its own icon, while the styles it
 * wears give it one, or while it is set to none already.
 */
function offersNoIcon(
  name: string,
  styleIcon: unknown,
  none: boolean
): boolean {
  return name === "icon" && (styleIcon !== undefined || none);
}

/**
 * "No icon": on, the block draws no icon, not even its style's; off, its
 * style's icon shows again. Under the Icon field, as a switch row.
 */
function NoIconSwitch({
  id,
  on,
  disabled,
  onChange,
}: {
  readonly id: string;
  readonly on: boolean;
  readonly disabled: boolean;
  readonly onChange: (on: boolean) => void;
}): React.JSX.Element {
  return (
    <FieldRow
      label={NO_ICON_WORDS.label}
      htmlFor={id}
      hint={on ? NO_ICON_WORDS.on : NO_ICON_WORDS.off}
      hintId={`${id}-hint`}
      data-content-control="no-icon"
    >
      <Switch
        id={id}
        disabled={disabled}
        checked={on}
        onCheckedChange={onChange}
        aria-describedby={`${id}-hint`}
      />
    </FieldRow>
  );
}

/**
 * A `textarea` prop: typed words, or, for a value restricted to one paragraph
 * with bold, italic and links (`oneParagraph`, a Text's), the rich-text
 * field held to that.
 */
function TextareaControl(props: ContentControlProps): React.JSX.Element {
  return isOneParagraphProp(props.prop.schema) ? (
    <RichTextControl {...props} />
  ) : (
    <TextishControl {...props} />
  );
}

/** Each type's control. Total over the list, so neither can gain a member alone. */
const CONTROLS: Readonly<Record<ContentControlType, ContentControl>> = {
  text: TextControl,
  textarea: TextareaControl,
  url: TextishControl,
  number: TextishControl,
  checkbox: CheckboxControl,
  select: SelectControl,
  media: MediaControl,
  icon: IconControl,
  richText: RichTextControl,
  array: ArrayControl,
  relation: RelationControl,
  entryField: EntryFieldControl,
};

/**
 * The control for a prop type, or `undefined` when there is none. Asked of the
 * listed names only, so an inherited name such as `constructor` resolves to
 * nothing rather than to something that is not a control.
 */
export function contentControlFor(type: string): ContentControl | undefined {
  return hasContentControl(type) ? CONTROLS[type] : undefined;
}

/**
 * The code to show beside a choice's words, or `undefined` where there is none
 * or the words already are it. Compared without regard to case, so "Section"
 * and `section` show the tag once, not as "Section section".
 */
function shownCode(
  schema: PropSchema,
  option: string,
  words: string | undefined
): string | undefined {
  const written = optionCode(schema, option);
  if (written === undefined) return undefined;
  return words?.toLowerCase() === written.toLowerCase() ? undefined : written;
}

/**
 * What one of a select's choices writes to the page, as the block declares it
 * in its `code`, one string per option value. `undefined` where it declares
 * none for that choice.
 */
function optionCode(schema: PropSchema, option: string): string | undefined {
  const code = schema.code;
  if (code === null || typeof code !== "object") return undefined;
  const written = (code as Readonly<Record<string, unknown>>)[option];
  return typeof written === "string" && written !== "" ? written : undefined;
}
