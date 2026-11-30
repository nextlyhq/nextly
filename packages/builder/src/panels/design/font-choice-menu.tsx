/**
 * Design's font menus, one of each so every picker reads the same:
 *
 * - `ChoiceMenu`, a select drawn as the admin's menu, where Fonts offers one
 *   of a short list (a weight, a category), so no native select is drawn;
 * - `FontChoiceList`, the list every font picker in Design opens: a search,
 *   its sections, each name drawn in its own font, and "Manage fonts…" last;
 * - `FontWeightItems`, a weight menu's items: the font's own weights first,
 *   then the rest under "Not in this font", each marked as faked.
 *
 * A font name is drawn in its font only once its row scrolls into view, so
 * opening a long list never asks for every font at once; the name stays
 * text, which a screen reader reads as it reads any option.
 *
 * @module font-choice-menu
 */
import type { FontFaceDef } from "@nextlyhq/blocks-engine";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
} from "@nextlyhq/ui";
import { ChevronDown } from "lucide-react";
import * as React from "react";

import {
  ChoiceList,
  type ChoiceGroup,
  type ListedChoice,
} from "../../choice-list";
import { FONT_PICK_WORDS } from "../../editor-words";

import { NAMED_WEIGHTS, weightName } from "./font-library";
import { usePanelFont } from "./panel-fonts";

export interface ChoiceMenuProps<V extends string> {
  /** What the control is, said before its value: "Weight", "Category". */
  readonly label: string;
  readonly value: V;
  readonly options: ReadonlyArray<readonly [V, string]>;
  readonly onChange: (value: V) => void;
  readonly disabled?: boolean;
  readonly id?: string;
}

export function ChoiceMenu<V extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  id,
}: ChoiceMenuProps<V>): React.JSX.Element {
  const shown = options.find(([option]) => option === value)?.[1] ?? value;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          type="button"
          id={id}
          className="nx-fonts__choice"
          aria-label={`${label}, ${shown}`}
        >
          <span className="nx-fonts__choice-value">{shown}</span>
          <ChevronDown aria-hidden="true" size={14} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="nx-vars__menu">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={next => {
            const picked = options.find(([option]) => option === next);
            if (picked !== undefined) onChange(picked[0]);
          }}
        >
          {options.map(([option, words]) => (
            <DropdownMenuRadioItem key={option} value={option}>
              {words}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** One entry of a font list: what it is called, and the stack it draws in. */
export interface FontListEntry extends ListedChoice {
  /** The stack its name is drawn in, or `undefined` for none of its own. */
  readonly drawn: string | undefined;
}

export interface FontChoiceListProps<C extends FontListEntry> {
  readonly choices: readonly C[];
  /** The entry in force, marked in the list. */
  readonly currentKey: string | undefined;
  readonly onPick: (choice: C) => void;
  /** The author moved onto an entry, by key or pointer. */
  readonly onActive?: (choice: C) => void;
  /** What the list is called: the control's name. */
  readonly label: string;
  /** The sections, in order; an empty heading leads the list unnamed. */
  readonly groups: ReadonlyArray<ChoiceGroup>;
  /** The site's faces the picker was handed, for the names it draws. */
  readonly faces: readonly FontFaceDef[];
  /** Open the site's fonts. Absent, no link shows. */
  readonly onManageFonts?: (() => void) | undefined;
}

/**
 * The list a font picker opens: a search however short the list, its
 * sections, each name drawn in its own font, and "Manage fonts…" last.
 */
export function FontChoiceList<C extends FontListEntry>({
  choices,
  currentKey,
  onPick,
  onActive,
  label,
  groups,
  faces,
  onManageFonts,
}: FontChoiceListProps<C>): React.JSX.Element {
  return (
    <div className="nx-font-pick__body">
      <ChoiceList
        choices={choices}
        currentKey={currentKey}
        onPick={onPick}
        {...(onActive === undefined ? {} : { onActive })}
        label={label}
        searchLabel={FONT_PICK_WORDS.search}
        noMatch={FONT_PICK_WORDS.noMatch}
        groups={groups}
        // Every font picker opens on its search, the way to a font by name.
        searchFrom={0}
        renderChoice={choice => (
          <FontName stack={choice.drawn} faces={faces}>
            {choice.label}
          </FontName>
        )}
      />
      {onManageFonts === undefined ? null : (
        <div className="nx-font-pick__footer">
          <button
            type="button"
            className="nx-vars__link"
            onClick={onManageFonts}
          >
            {FONT_PICK_WORDS.manage}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * A font's name drawn in that font, once it has scrolled into view: a site
 * font's faces are written, and so fetched, only for the rows an author
 * sees. Until then, and for a stack that can't be drawn, it draws as the
 * list does.
 */
export function FontName({
  stack,
  faces,
  children,
}: {
  stack: string | undefined;
  faces: readonly FontFaceDef[];
  children: React.ReactNode;
}): React.JSX.Element {
  const ref = React.useRef<HTMLSpanElement>(null);
  const seen = useSeen(ref, stack !== undefined);
  const family = usePanelFont(seen ? stack : undefined, faces);
  return (
    <span
      ref={ref}
      className="nx-font-pick__name"
      style={family === undefined ? undefined : { fontFamily: family }}
    >
      {children}
    </span>
  );
}

/** How far past the list's edge a row counts as about to be seen. */
const SEEN_MARGIN = "64px 0px";

/**
 * Whether an element has been scrolled into view of the list it sits in,
 * once and for good. Where the browser can't tell (no IntersectionObserver),
 * it counts as seen.
 */
function useSeen(
  ref: React.RefObject<HTMLElement | null>,
  wanted: boolean
): boolean {
  const [seen, setSeen] = React.useState(
    () => typeof IntersectionObserver === "undefined"
  );
  React.useEffect(() => {
    const element = ref.current;
    if (seen || !wanted || element === null) return;
    const observer = new IntersectionObserver(
      entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        setSeen(true);
        observer.disconnect();
      },
      {
        root: element.closest(".nx-font-pick__list"),
        rootMargin: SEEN_MARGIN,
      }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, seen, wanted]);
  return seen;
}

/**
 * A weight menu's two lists: the weights the chosen font has files for,
 * then the others, each lightest first. Every weight is the font's own
 * while its weights aren't known, and where it has no files at all: the
 * reader's device then draws it, with weights of its own.
 */
export function weightSections(own: ReadonlySet<number> | undefined): {
  own: readonly number[];
  faked: readonly number[];
} {
  if (own === undefined || own.size === 0) {
    return { own: NAMED_WEIGHTS, faked: [] };
  }
  return {
    own: NAMED_WEIGHTS.filter(weight => own.has(weight)),
    faked: NAMED_WEIGHTS.filter(weight => !own.has(weight)),
  };
}

/**
 * A weight menu's items, inside the menu's content: the chosen font's own
 * weights by name, then the rest under "Not in this font", each marked
 * "Browsers fake this weight", since the browser draws text at one of
 * them from the nearest weight the font has.
 */
export function FontWeightItems({
  own,
  onActive,
}: {
  /** The weights the chosen font has, or `undefined` while not known. */
  own: ReadonlySet<number> | undefined;
  /** The weight the keyboard or the pointer is on, as the list moves. */
  onActive?: (weight: string) => void;
}): React.JSX.Element {
  const sections = weightSections(own);
  const item = (weight: number, faked: boolean): React.JSX.Element => (
    <SelectItem
      key={weight}
      value={String(weight)}
      onFocus={() => onActive?.(String(weight))}
    >
      {weightName(weight)}
      {faked ? (
        <span className="nx-vars-editor__weight-note">
          {FONT_PICK_WORDS.fakedWeight}
        </span>
      ) : null}
    </SelectItem>
  );
  return (
    <>
      {sections.own.map(weight => item(weight, false))}
      {sections.faked.length === 0 ? null : (
        <>
          {sections.own.length === 0 ? null : <SelectSeparator />}
          <SelectGroup>
            <SelectLabel className="nx-vars-editor__weight-heading">
              {FONT_PICK_WORDS.notInFont}
            </SelectLabel>
            {sections.faked.map(weight => item(weight, true))}
          </SelectGroup>
        </>
      )}
    </>
  );
}
