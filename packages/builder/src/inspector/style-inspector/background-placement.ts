/**
 * What the Background section's size choices write, and how a stored size
 * reads back to one of them.
 *
 * Each choice writes `background-size` and `background-repeat` together: CSS
 * repeats a background image by default, so "Fit" (`contain`) would tile the
 * image unless the same choice also stops it repeating. A choice is read back
 * from the two together, so any other mix is Custom. Where the image sits
 * is the nine-point position picker's, which the object position already uses.
 *
 * @module background-placement
 */
import { trimCssWhitespace, type StyleValue } from "@nextlyhq/blocks-engine";

/** One size choice: its button's words and what it writes. */
export interface BackgroundSizeChoice {
  readonly label: "Cover" | "Fit" | "Tile";
  /** Written to `background-size`. */
  readonly size: string;
  /** Written to `background-repeat` with it. */
  readonly repeat: string;
  /** What it does to the picture, in words, under the buttons. */
  readonly summary: string;
}

/** The three choices, in the order the buttons show them. */
export const BACKGROUND_SIZE_CHOICES: readonly BackgroundSizeChoice[] = [
  // Fills the block, cropping the image; one copy, so no repeat.
  {
    label: "Cover",
    size: "cover",
    repeat: "no-repeat",
    summary: "Fills the block; edges may be cropped",
  },
  // The whole image inside the block, once.
  {
    label: "Fit",
    size: "contain",
    repeat: "no-repeat",
    summary: "The whole image shows, once",
  },
  // The image at its own size, repeated across the block.
  {
    label: "Tile",
    size: "auto",
    repeat: "repeat",
    summary: "At its own size, repeated",
  },
];

/**
 * The repeat in force beside a size, where it is known: the value, or
 * `undefined` where nothing sets one, which CSS reads as `repeat`.
 */
export interface RepeatInForce {
  readonly value: StyleValue | undefined;
}

/** What CSS repeats a background by where nothing says otherwise. */
const INITIAL_REPEAT = "repeat";

/**
 * A repeat as one keyword where it is one: trimmed, in lower case, and two
 * axes named alike ("no-repeat no-repeat") read as the one they name;
 * `undefined` for a value that is not text.
 */
function repeatKeyword(repeat: RepeatInForce): string | undefined {
  const { value } = repeat;
  if (value === undefined) return INITIAL_REPEAT;
  if (typeof value !== "string") return undefined;
  const parts = trimCssWhitespace(value).toLowerCase().split(/\s+/);
  return parts.length === 2 && parts[0] === parts[1]
    ? parts[0]
    : parts.join(" ");
}

/**
 * The choice a stored `background-size` is, `"custom"` for any other value
 * (`50%`, a variable, two sizes), or `undefined` when none is stored.
 *
 * Each choice is a size AND a repeat, so where the repeat in force beside
 * the size is known, a size whose repeat isn't its choice's reads as
 * Custom too: Cover with its Repeat changed on its own is no longer Cover.
 * Where it isn't known (a size field drawn outside a background), the size
 * alone is read.
 */
export function backgroundSizeChoiceOf(
  stored: StyleValue | undefined,
  repeat?: RepeatInForce
): BackgroundSizeChoice | "custom" | undefined {
  if (stored === undefined) return undefined;
  if (typeof stored !== "string") return "custom";
  const size = trimCssWhitespace(stored).toLowerCase();
  const choice = BACKGROUND_SIZE_CHOICES.find(each => each.size === size);
  if (choice === undefined) return "custom";
  if (repeat === undefined) return choice;
  return repeatKeyword(repeat) === choice.repeat ? choice : "custom";
}
