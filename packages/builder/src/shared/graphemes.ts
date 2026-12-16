/**
 * Text counted in the characters a reader sees, for anything that cuts a
 * name or a value short: an emoji or a letter joined with its accent is one
 * grapheme, so a cut never splits it across an ellipsis.
 *
 * @module graphemes
 */
import { charactersOf } from "@nextlyhq/blocks-engine";

/**
 * A text's graphemes: the engine's one count of characters as people see
 * them, so a name the builder shortens and a limit the server holds read
 * the same characters.
 */
export function graphemesOf(text: string): string[] {
  return charactersOf(text);
}
