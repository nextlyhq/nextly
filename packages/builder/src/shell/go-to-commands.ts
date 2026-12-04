/**
 * The command search's "Go to" rows: the editor's places, each named as the
 * editor names it, so a search for the place, or for its industry word
 * ("token", "breakpoint", "navigator", "class", "template"), finds a row
 * that opens it.
 *
 * The host knows where each place is and whether this author may reach it,
 * so it hands over an opener per place; a place it has no opener for gets no
 * row, rather than a row that does nothing.
 *
 * @module go-to-commands
 */

import { EDITOR_WORDS } from "../glossary/editor-words";
import { ADD_PANEL_WORDS, SCREEN_SIZE_WORDS } from "../glossary/words";

import type { BuilderCommand } from "./command-palette";

/**
 * A place in the editor the command search can open.
 *
 * @experimental
 */
export type EditorPlace =
  | "layers"
  | "variables"
  | "shared-styles"
  | "screen-sizes"
  | "collection-templates";

/**
 * The host's way to each place it offers: open it and move focus into it.
 *
 * @experimental
 */
export type GoToPlaces = Readonly<Partial<Record<EditorPlace, () => void>>>;

/** The group the places are listed under. */
const GO_TO_GROUP = "Go to";

/**
 * Each place's row: its name, read from the glossary, and where it opens,
 * said quietly after it. In the order an author meets them.
 */
const PLACE_ROWS: ReadonlyArray<{
  readonly place: EditorPlace;
  readonly label: string;
  readonly where?: string;
}> = [
  { place: "layers", label: EDITOR_WORDS.layers },
  {
    place: "variables",
    label: EDITOR_WORDS.variables,
    where: EDITOR_WORDS.design,
  },
  {
    place: "shared-styles",
    label: EDITOR_WORDS.sharedStyles,
    where: `${EDITOR_WORDS.design} › ${EDITOR_WORDS.styles}`,
  },
  {
    place: "screen-sizes",
    label: SCREEN_SIZE_WORDS.screenSizes,
    where: "Site settings",
  },
  {
    place: "collection-templates",
    label: ADD_PANEL_WORDS.collectionTemplates,
    where: EDITOR_WORDS.pages,
  },
];

/** A row for each place the host can open, in the order above. */
export function goToCommands(places: GoToPlaces | undefined): BuilderCommand[] {
  if (places === undefined) return [];
  return PLACE_ROWS.flatMap(({ place, label, where }) => {
    const open = places[place];
    if (open === undefined) return [];
    return [
      {
        id: `go-to:${place}`,
        label,
        group: GO_TO_GROUP,
        // "go to" lists every place at once.
        keywords: ["go to"],
        ...(where === undefined ? {} : { detail: where }),
        verb: "Open",
        run: open,
      },
    ];
  });
}
