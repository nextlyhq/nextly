/**
 * What each change Design › Text makes to the site's word styles does to the
 * list, as plain functions over it: add one, change one, move one, remove
 * one. Each answers the new list, or why it was refused in words, judged by
 * the engine's own rule for a stored list (`wordStylesIssues`), so the panel
 * refuses exactly what a save would.
 *
 * A style keeps the id it was made with whatever is changed later, its name
 * included: the words that wear it store the id, so renaming keeps them.
 *
 * @module word-style-plans
 */
import {
  WORD_STYLE_SIZE_RANGE,
  wordStyleIdFor,
  wordStylesIssues,
  type WordStyle,
} from "@nextlyhq/blocks-engine";

import { WORD_STYLE_DESIGN_WORDS as WORDS } from "../../glossary/word-style-words";

/** A style as the form holds it before it is made: everything but its id. */
export type WordStyleDraft = Omit<WordStyle, "id">;

/** A new style's starting look: a bit bigger than the text around it. */
export const NEW_WORD_STYLE: WordStyleDraft = { name: "", size: 112 };

/** A plan's answer: the list it leaves, or why not. */
export type WordStylePlan =
  | { readonly list: readonly WordStyle[]; readonly id: string }
  | { readonly refused: string };

/**
 * Why a style can't be as it is, in words, before the engine is asked: no
 * name, a name another style has, or a size out of range. `undefined` where
 * it can.
 */
function refusalOf(
  list: readonly WordStyle[],
  style: WordStyleDraft,
  own: string | undefined
): string | undefined {
  const name = style.name.trim();
  if (name === "") return WORDS.nameNeeded;
  const taken = list.some(
    other =>
      other.id !== own && other.name.trim().toLowerCase() === name.toLowerCase()
  );
  if (taken) return WORDS.nameTaken(name);
  const { min, max } = WORD_STYLE_SIZE_RANGE;
  if (!(style.size >= min && style.size <= max)) {
    return WORDS.sizeRange(min, max);
  }
  return undefined;
}

/** The list if the engine keeps it, else its first refusal. */
function judged(list: readonly WordStyle[], id: string): WordStylePlan {
  const [issue] = wordStylesIssues(list);
  return issue === undefined ? { list, id } : { refused: issue.message };
}

/** A style as stored: its parts trimmed, an unset colour or weight left out. */
function stored(id: string, draft: WordStyleDraft): WordStyle {
  return {
    id,
    name: draft.name.trim(),
    size: draft.size,
    ...(draft.color === undefined ? {} : { color: draft.color }),
    ...(draft.weight === undefined ? {} : { weight: draft.weight }),
  };
}

/** Adds a style at the end, its id made from its name. */
export function addWordStyle(
  list: readonly WordStyle[],
  draft: WordStyleDraft
): WordStylePlan {
  const refused = refusalOf(list, draft, undefined);
  if (refused !== undefined) return { refused };
  const id = wordStyleIdFor(
    draft.name,
    list.map(style => style.id)
  );
  return judged([...list, stored(id, draft)], id);
}

/** Changes one style's parts, keeping its id and its place. */
export function changeWordStyle(
  list: readonly WordStyle[],
  id: string,
  next: WordStyleDraft
): WordStylePlan {
  const refused = refusalOf(list, next, id);
  if (refused !== undefined) return { refused };
  return judged(
    list.map(style => (style.id === id ? stored(id, next) : style)),
    id
  );
}

/** Moves one style up (`-1`) or down (`1`) the list; at an end, as it was. */
export function moveWordStyle(
  list: readonly WordStyle[],
  id: string,
  by: -1 | 1
): readonly WordStyle[] {
  const at = list.findIndex(style => style.id === id);
  const to = at + by;
  if (at === -1 || to < 0 || to >= list.length) return list;
  const next = [...list];
  const [moved] = next.splice(at, 1);
  if (moved !== undefined) next.splice(to, 0, moved);
  return next;
}

/** Takes one style off the list; words wearing it draw as the text around them. */
export function removeWordStyle(
  list: readonly WordStyle[],
  id: string
): readonly WordStyle[] {
  return list.filter(style => style.id !== id);
}
