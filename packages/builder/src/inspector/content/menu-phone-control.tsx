"use client";

/**
 * A Menu's "Show ☰ menu on", in its Phone menu section: the site's own
 * screen sizes, smallest first, between "Never" and "All screen sizes". The
 * smallest is called by its own name ("Mobile"), each wider one with every
 * size below it ("Tablet and smaller"). Left unset, the first screen size
 * below Desktop is the one chosen, as the Menu reads it where it is drawn.
 *
 * Under it, while the canvas is laid out at a width the Menu shows "☰" at,
 * "Preview: Closed · Open" opens the phone menu on the canvas only. Whether
 * "☰" shows there is asked of the rule the Menu's own rules are written
 * from (`phoneMenuWidthOf`), at the width the canvas's window has, which is
 * what their `max-width` query reads, so the panel and the canvas can't
 * disagree about it (a preview width dragged between two sizes included). Nothing about the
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

import { useCanvasFrame } from "../../canvas/canvas-frame-context";
import { useHeld, useMenuShownHolders } from "../../canvas/hovered-block";
import { MENU_WORDS } from "../../glossary/words";
import { propLabel } from "../inspector";

import type { ContentControlProps } from "./content-services";

/**
 * What a Menu's controls read of the Content tab around them: the block it
 * shows, which what they show open on the canvas is named with, and the
 * site's screen sizes.
 */
export interface MenuPanelContextValue {
  readonly nodeId: string | undefined;
  readonly sizes: BreakpointSet | undefined;
}

export const MenuPanelContext: React.Context<MenuPanelContextValue> =
  React.createContext<MenuPanelContextValue>({
    nodeId: undefined,
    sizes: undefined,
  });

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
function phoneMenuChoices(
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
function phoneMenuChoiceOf(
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
 * Whether the Menu draws "☰" on a canvas laid out `canvasWidth` wide: the
 * width its rules show "☰" at, from the one rule they are written from, and
 * their `max-width` query, read against the canvas's width. Nothing where
 * the canvas's width is not known.
 */
export function phoneMenuDrawnAt(
  stored: unknown,
  sizes: BreakpointSet | undefined,
  canvasWidth: number | undefined
): boolean {
  const width = phoneMenuWidthOf(stored, sizes?.viewport);
  if (width === "all") return true;
  if (width === "never" || canvasWidth === undefined) return false;
  return canvasWidth <= width;
}

/**
 * The width the canvas's page is laid out at, as its media queries read it:
 * its window's, scrollbar and all, as the canvas reads it to stripe the
 * blocks hidden there. Read again whenever the frame reports a new viewport.
 */
function useCanvasMediaWidth(): number | undefined {
  const canvas = useCanvasFrame();
  return canvas.window?.innerWidth ?? canvas.viewport?.width;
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
  nodeId,
  Segmented,
}: {
  id: string;
  nodeId: string;
  Segmented: SegmentedComponent;
}): React.JSX.Element {
  const { phone } = useMenuShownHolders();
  const open = useHeld(phone) === nodeId;
  // Nothing stays open once the choice goes: another block, a screen size
  // with no "☰", or the panel closed.
  React.useEffect(
    () => () => {
      if (phone.get() === nodeId) phone.set(null);
    },
    [phone, nodeId]
  );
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
        onChoose={choice => phone.set(choice === "open" ? nodeId : null)}
      />
    </div>
  );
}

/**
 * "Show ☰ menu on", and "Preview: Closed · Open" under it while the canvas
 * is laid out at a width the Menu shows "☰" at. `Segmented` is the Content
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
  const { sizes, nodeId } = React.useContext(MenuPanelContext);
  const { options, labels } = phoneMenuChoices(prop.schema, sizes);
  const chosen = phoneMenuChoiceOf(prop.value, sizes);
  const drawn = phoneMenuDrawnAt(prop.value, sizes, useCanvasMediaWidth());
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
      {drawn && nodeId !== undefined ? (
        <PhonePreview id={id} nodeId={nodeId} Segmented={Segmented} />
      ) : null}
    </>
  );
}
