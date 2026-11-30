"use client";

/**
 * A Menu's "Show ☰ menu on", in its Phone menu section: the site's own
 * screen sizes, smallest first, between "Never" and "All screen sizes". The
 * smallest is called by its own name ("Mobile"), each wider one with every
 * size below it ("Tablet and smaller"). Left unset, the first screen size
 * below Desktop is the one chosen, as the Menu reads it where it is drawn.
 *
 * Under it, while the canvas shows a screen size the Menu shows "☰" at,
 * "Preview: Closed · Open" opens the phone menu on the canvas only. Whether
 * "☰" shows there is asked of the rule the Menu's own rules are written
 * from (`phoneMenuWidthOf`), at the screen size the canvas is laid out at,
 * so the panel and the canvas can't disagree about it. Nothing about the
 * preview is stored: the page a visitor gets starts closed.
 *
 * @module menu-phone-control
 */
import {
  optionLabel,
  type BreakpointDef,
  type BreakpointSet,
} from "@nextlyhq/blocks-engine";
import {
  PHONE_MENU_ALWAYS,
  PHONE_MENU_NEVER,
  phoneMenuWidthOf,
} from "@nextlyhq/blocks-react";
import {
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nextlyhq/ui";
import * as React from "react";

import { useHeld, useMenuShownHolders } from "../../canvas/hovered-block";
import { MENU_WORDS } from "../../glossary/words";
import { propLabel } from "../inspector";

import type { ContentControlProps } from "./content-services";

/**
 * The site's screen sizes and the one the canvas is laid out at, as the
 * Content tab knows them. Nothing outside a Content tab.
 */
export interface MenuScreenSizes {
  readonly sizes: BreakpointSet | undefined;
  /** The screen size the canvas shows, by id; the base where unset. */
  readonly shown: string | undefined;
}

export const MenuScreenSizesContext: React.Context<MenuScreenSizes> =
  React.createContext<MenuScreenSizes>({ sizes: undefined, shown: undefined });

/** The site's screen sizes with a width, smallest first. */
function sizesWithWidth(sizes: BreakpointSet | undefined): BreakpointDef[] {
  return (sizes?.viewport ?? [])
    .filter(
      size =>
        typeof size.maxWidth === "number" &&
        Number.isFinite(size.maxWidth) &&
        size.maxWidth > 0
    )
    .sort((a, b) => (a.maxWidth ?? 0) - (b.maxWidth ?? 0));
}

/**
 * The choices "Show ☰ menu on" offers, in order, with their words: "Never",
 * the screen sizes smallest first, "All screen sizes". "Never" and "All
 * screen sizes" are the Menu's own words for them.
 */
export function phoneMenuChoices(
  schema: ContentControlProps["prop"]["schema"],
  sizes: BreakpointSet | undefined
): { readonly options: string[]; readonly labels: string[] } {
  const ordered = sizesWithWidth(sizes);
  return {
    options: [
      PHONE_MENU_NEVER,
      ...ordered.map(size => size.id),
      PHONE_MENU_ALWAYS,
    ],
    labels: [
      optionLabel(schema, PHONE_MENU_NEVER),
      ...ordered.map((size, at) =>
        at === 0 ? size.label : `${size.label} ${MENU_WORDS.andSmaller}`
      ),
      optionLabel(schema, PHONE_MENU_ALWAYS),
    ],
  };
}

/**
 * The choice a Menu's setting stands at: the one stored, where the site
 * still has it; else the default, the screen size the Menu shows "☰" at
 * when none is chosen (the widest with a width), or "Never" where the site
 * has none, as the Menu draws it then.
 */
export function phoneMenuChoiceOf(
  stored: unknown,
  sizes: BreakpointSet | undefined
): string {
  if (stored === PHONE_MENU_NEVER || stored === PHONE_MENU_ALWAYS) {
    return stored;
  }
  const ordered = sizesWithWidth(sizes);
  const kept = ordered.find(size => size.id === stored);
  if (kept !== undefined) return kept.id;
  return ordered[ordered.length - 1]?.id ?? PHONE_MENU_NEVER;
}

/**
 * Whether the Menu draws "☰" at the screen size the canvas shows: the width
 * its rules show "☰" at, from the one rule they are written from, against
 * that size's own largest width. The canvas is laid out at a width inside
 * the size it shows, and a size's range runs from above the next smaller one
 * up to its own width, so the rules' `max-width` query holds there exactly
 * when it holds at the size's own width. The base, with no width, is wider
 * than any size, so "☰" shows there only at "All screen sizes".
 */
export function phoneMenuDrawnAt(
  stored: unknown,
  sizes: BreakpointSet | undefined,
  shown: string | undefined
): boolean {
  const width = phoneMenuWidthOf(stored, sizes?.viewport);
  if (width === "all") return true;
  if (width === "never") return false;
  const size = sizes?.viewport.find(each => each.id === shown);
  return typeof size?.maxWidth === "number" && size.maxWidth <= width;
}

/** The row of choices the Content tab draws a few options with. */
export type SegmentedComponent = (props: {
  id: string;
  labelledBy: string;
  options: readonly string[];
  labels: readonly string[];
  value: string | undefined;
  disabled: boolean;
  onChoose: (option: string) => void;
}) => React.JSX.Element;

/** "Preview: Closed · Open", the phone menu on the canvas only. */
function PhonePreview({
  id,
  Segmented,
}: {
  id: string;
  Segmented: SegmentedComponent;
}): React.JSX.Element {
  const { phone } = useMenuShownHolders();
  const open = useHeld(phone) === true;
  // Nothing stays open once the choice goes: another block, a screen size
  // with no "☰", or the panel closed.
  React.useEffect(() => () => phone.set(null), [phone]);
  return (
    <div className="nx-inspector__field" data-content-control="menu-preview">
      <p className="nx-inspector__field-name" id={`${id}-preview`}>
        {MENU_WORDS.preview}
      </p>
      <Segmented
        id={`${id}-preview-choice`}
        labelledBy={`${id}-preview`}
        options={["closed", "open"]}
        labels={[MENU_WORDS.closed, MENU_WORDS.open]}
        value={open ? "open" : "closed"}
        disabled={false}
        onChoose={choice => phone.set(choice === "open" ? true : null)}
      />
    </div>
  );
}

/**
 * "Show ☰ menu on", and "Preview: Closed · Open" under it while the canvas
 * shows a screen size the Menu shows "☰" at. `Segmented` is the Content
 * tab's own row of choices, handed in so the two read alike.
 */
export function MenuPhoneMenuOnControl({
  id,
  prop,
  disabled,
  onCommit,
  Segmented,
}: ContentControlProps & {
  readonly Segmented: SegmentedComponent;
}): React.JSX.Element {
  const { sizes, shown } = React.useContext(MenuScreenSizesContext);
  const { options, labels } = phoneMenuChoices(prop.schema, sizes);
  const chosen = phoneMenuChoiceOf(prop.value, sizes);
  const drawn = phoneMenuDrawnAt(prop.value, sizes, shown);
  return (
    <>
      <div className="nx-inspector__field" data-content-control="select">
        <Label htmlFor={id}>{propLabel(prop.name, prop.schema)}</Label>
        <Select
          disabled={disabled}
          value={chosen}
          onValueChange={next => onCommit(prop.name, next)}
        >
          <SelectTrigger id={id}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((option, at) => (
              <SelectItem key={option} value={option}>
                {labels[at]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {drawn ? <PhonePreview id={id} Segmented={Segmented} /> : null}
    </>
  );
}
