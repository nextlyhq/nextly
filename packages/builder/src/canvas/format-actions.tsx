/**
 * What the format bar's actions say and do, shared by the floating bar over
 * the canvas and the full editor a Rich text opens from the panel, so the
 * two offer the same buttons in the same words and cannot drift apart.
 *
 * Kept apart from the bar itself, which is drawn in the canvas overlay and
 * reads the canvas's own modules: the panel's full editor reads these
 * without them.
 *
 * @module format-actions
 */

import { isLinkableUrl } from "@nextlyhq/blocks-engine";
import {
  Baseline,
  Highlighter,
  List,
  ListOrdered,
  Quote,
  RemoveFormatting,
} from "lucide-react";
import type * as React from "react";

import { WORD_COLOUR_WORDS } from "../glossary/words";

import type {
  FormatBlockAction,
  FormatSelection,
  FormatSession,
  FormatStyleProperty,
  WordColourAction,
} from "./format-bar-state";

/** The words the bar and its notice say, in one place. */
export const FORMAT_BAR_WORDS = {
  bar: "Text formatting",
  bold: "B",
  boldName: "Bold",
  italic: "I",
  italicName: "Italic",
  link: "Link",
  clear: "Clear formatting",
  h2: "H2",
  h2Name: "Heading 2",
  h3: "H3",
  h3Name: "Heading 3",
  bullet: "Bullets",
  number: "Numbers",
  quote: "Quote",
  turnInto: "Turn into",
  address: "Link address",
  addressHint: "Paste or type an address",
  newTab: "Open in a new tab",
  apply: "Apply",
  removeLink: "Remove link",
  badAddress: "This address can't be used for a link.",
  toRichText: "Turn into Rich text",
  dismiss: "Dismiss",
} as const;

/**
 * What a change that lost formatting says a one-paragraph passage keeps. A
 * paste keeps a colour that is not the site's only while the site allows them
 * (`custom`), and then only one picked here: a document's own never stays.
 */
export function droppedNote(custom: boolean): string {
  return custom
    ? "Text keeps words, bold, italic, links and colors picked in the editor; use Rich text for headings and lists"
    : "Text keeps words, bold, italic, links and site colors; use Rich text for headings and lists";
}

/**
 * Link the selected words to `address`, answering whether it was taken: an
 * empty address takes a link off (or does nothing), and one this format
 * cannot express — `javascript:`, `data:` — is refused.
 */
export function linkTo(
  session: Pick<FormatSession, "link">,
  address: string,
  newTab: boolean,
  linked: boolean
): boolean {
  const url = address.trim();
  if (url === "") {
    if (linked) session.link(null);
    return true;
  }
  if (!isLinkableUrl(url)) return false;
  session.link(url, { newTab });
  return true;
}

/**
 * What a block button shows and is named: H2 and H3 by their words, the
 * lists and the quote by their marks, each named in words. Shared with the
 * full editor, so its buttons say what the bar's say.
 */
export const BLOCK_BUTTON_FACES: Record<
  FormatBlockAction,
  { readonly face: React.ReactNode; readonly name: string }
> = {
  h2: { face: FORMAT_BAR_WORDS.h2, name: FORMAT_BAR_WORDS.h2Name },
  h3: { face: FORMAT_BAR_WORDS.h3, name: FORMAT_BAR_WORDS.h3Name },
  bullet: {
    face: <List aria-hidden="true" size={14} />,
    name: FORMAT_BAR_WORDS.bullet,
  },
  number: {
    face: <ListOrdered aria-hidden="true" size={14} />,
    name: FORMAT_BAR_WORDS.number,
  },
  quote: {
    face: <Quote aria-hidden="true" size={14} />,
    name: FORMAT_BAR_WORDS.quote,
  },
};

/**
 * What Clear formatting shows: the mark editors draw it with (a T struck
 * through), named in words, as the list and quote buttons are.
 */
export const CLEAR_BUTTON_FACE: React.ReactNode = (
  <RemoveFormatting aria-hidden="true" size={14} />
);

/**
 * What each colour button shows, is named, and sets on the words, with the
 * words for the way back to none. Shared with the full editor, as
 * {@link BLOCK_BUTTON_FACES} is.
 */
export const WORD_COLOUR_BUTTONS: Record<
  WordColourAction,
  {
    readonly face: React.ReactNode;
    readonly name: string;
    readonly none: string;
    readonly property: FormatStyleProperty;
  }
> = {
  colour: {
    face: <Baseline aria-hidden="true" size={14} />,
    name: WORD_COLOUR_WORDS.textColour,
    none: WORD_COLOUR_WORDS.ownColour,
    property: "color",
  },
  highlight: {
    face: <Highlighter aria-hidden="true" size={14} />,
    name: WORD_COLOUR_WORDS.highlight,
    none: WORD_COLOUR_WORDS.noHighlight,
    property: "background-color",
  },
};

/**
 * Whether any of the selected words has the colour `action` sets, so its
 * button is on: words holding two different ones do, as much as words all
 * holding one.
 */
export function wordColourIsOn(
  selection: FormatSelection | null | undefined,
  action: WordColourAction
): boolean {
  const held = selection?.styles?.[WORD_COLOUR_BUTTONS[action].property];
  return held !== undefined && held !== null;
}

/** Whether the caret's block is the one `action` makes, so its button is on. */
export function blockIsOn(
  selection: FormatSelection | null | undefined,
  action: FormatBlockAction
): boolean {
  return selection?.block === action;
}
