/**
 * The image the "vision" role's check sends: a 16 by 16 PNG of one red, 79
 * bytes, bundled so the check reads no file and no content of the site.
 * The smallest image a model can see, so the check costs next to nothing.
 */
const TINY_RED_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGO4IyJHEmIY1TCqYfhqAABJUg4Q4albWwAAAABJRU5ErkJggg==";

/** The image's bytes, made afresh for each check, so no check can change another's. */
export function tinyImage(): Uint8Array {
  return Uint8Array.from(Buffer.from(TINY_RED_PNG, "base64"));
}

/** The image's media type. */
export const TINY_IMAGE_TYPE = "image/png";

/** The colour the tiny image is, as a model that sees it names it. */
const TINY_IMAGE_COLOUR = "red";

/**
 * Whether `answer` names the tiny image's colour: "red" as a whole word,
 * whatever its case, punctuation or accents ("Red.", "The colour is red",
 * "RÉD"). An answer that doesn't, a refusal or another colour, is one from
 * a model that didn't see the image, and a word that only holds the colour
 * ("bored", "reddish") is not it.
 */
export function namesTinyImageColour(answer: string): boolean {
  const words = answer
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u);
  return words.includes(TINY_IMAGE_COLOUR);
}
