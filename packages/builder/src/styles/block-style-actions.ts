/**
 * The host's writes for the Styles tab's block styles, and the words the
 * Block styles section says them in.
 *
 * Each write answers with the refusal in words, or nothing once stored; the
 * two that make a style answer with its id, so the section can open it in the
 * style editor.
 *
 * Every write but a removal is one whole class list, composed against the
 * list the host's queue holds when it runs, so it builds on every class
 * write queued before it. A removal goes through the host's removal, which
 * refuses a style a page still uses and says where.
 *
 * @module block-style-actions
 * @experimental Settles with the Styles tab's Block styles.
 */

import type { NamedClass } from "@nextlyhq/blocks-engine";

import { EDITOR_WORDS } from "../glossary/editor-words";
import { blockLabel } from "../panels/add/inserter";

import {
  duplicateStylePlan,
  newBlockStylePlan,
  renameBlockStylePlan,
  withDefaultBlockStyle,
  withHiddenBlockStyle,
  type BlockStylePlan,
  type BlockStyleStart,
} from "./block-style-plans";

/** A write that makes a block style: the new style's id, or why it wasn't made. */
export type BlockStyleMade =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly reason: string };

/** What the Block styles section asks of its host. */
export interface BlockStyleActions {
  /**
   * Make a block style for a type, named by the author, started from the
   * style the author picked or Blank.
   */
  readonly create: (
    blockType: string,
    name: string,
    start: BlockStyleStart
  ) => Promise<BlockStyleMade>;
  /** Copy a block style, built-in or the site's own, as the site's own. */
  readonly duplicate: (id: string) => Promise<BlockStyleMade>;
  /** Rename a block style the site made: its name only, never its id or class name. */
  readonly rename: (id: string, name: string) => Promise<string | undefined>;
  /** Remove a block style the site made, refused while a page uses it. */
  readonly remove: (id: string) => Promise<string | undefined>;
  /** Hide a built-in block style from the block panel, or show it again. */
  readonly setHidden: (
    id: string,
    hidden: boolean
  ) => Promise<string | undefined>;
  /**
   * Make a style the ★ of its type, the look its blocks have until another is
   * picked; `null` gives ★ back to the block's own style.
   */
  readonly setDefault: (
    blockType: string,
    id: string | null
  ) => Promise<string | undefined>;
}

/** The Block styles section's words, as decided. */
export const BLOCK_STYLE_WORDS = {
  heading: EDITOR_WORDS.blockStyles as "Block styles",
  line: "Saved styles for one kind of block. ★ marks the default, the style a block has until you pick another.",
  sharedLine: "Your own styles for any block.",
  setDefault: "Set as default",
  hidden: "Hidden",
  // How widely a style is used, on its card's tooltip and atop its ⋯ menu,
  // where the site's count has no sentence of its own.
  notUsed: "Not used",
  notCounted: "Not counted yet",
  // "Start from:", the choice a new style is made from.
  startFrom: "Start from:",
  blank: "Blank",
  builtIn: "Built in",
  yourOwn: "Your own",
  name: "Name",
  namePlaceholder: "e.g. Ghost",
  create: "Create style",
  cancel: "Cancel",
  close: "Close",
  notSaved: "This block style could not be saved.",
  edit: "Edit",
  rename: "Rename",
  duplicate: "Duplicate",
  hide: "Hide",
  show: "Show",
  remove: "Remove",
} as const;

/**
 * "Default for Button": the style a block type's blocks have until another is
 * picked, named with its block, so it is never read as the default of every
 * block or of the shared styles.
 */
export function defaultForWords(blockTitle: string): string {
  return `Default for ${blockTitle}`;
}

/** "New button style": the card that ends a type's styles, and its editor's title. */
export function newStyleWords(blockTitle: string): string {
  return `New ${blockTitle.toLowerCase()} style`;
}

/** Under "Blank": what a style with no values of its own shows. */
export function blankStartWords(blockTitle: string): string {
  return `No values of its own. The ${blockTitle.toLowerCase()}’s base style shows.`;
}

/**
 * How widely a block's own style is used: by every block of the type, since
 * every other style of it is laid over this one. The site counts no blocks
 * for it, so this says what it reaches instead of a number.
 */
export function ownStyleUseWords(blockTitle: string): string {
  return `Every ${blockTitle.toLowerCase()} starts from this style`;
}

/**
 * Why a block style's menu grays an action it lists, for an action round 1
 * leaves out of that kind of style: Duplicate on the block's own style, which
 * a new style starts from instead, and Hide on any style but a built-in one.
 */
export function grayedReasonWords(blockTitle: string): {
  readonly duplicateOwn: string;
  readonly hideOwn: string;
  readonly hideSiteMade: string;
} {
  return {
    duplicateOwn: `Start a new style from it with + ${newStyleWords(blockTitle)}`,
    hideOwn: "The block's own style can't be hidden",
    hideSiteMade: "Your own styles can be removed instead",
  };
}

/**
 * One action's class list: the whole list after it, composed from the list
 * the host's queue holds, or why it can't be stored.
 */
export type ClassListEdit = (
  existing: readonly NamedClass[]
) => { readonly classes: readonly NamedClass[] } | { readonly reason: string };

/**
 * The host's whole-list class write: the list `compose` makes stored as one
 * history step, answering the refusal in words, or nothing once stored.
 */
export type EditClasses = (
  compose: ClassListEdit
) => Promise<string | undefined>;

/** The host's removal of unused styles, answering the refusal in words. */
type RemoveClasses = (ids: readonly string[]) => Promise<string | undefined>;

/** A plan as the host's writer takes it, keeping the id the plan made. */
function composing(
  plan: (existing: readonly NamedClass[]) => BlockStylePlan,
  made: { id?: string }
): ClassListEdit {
  return existing => {
    const planned = plan(existing);
    if (!planned.ok) return { reason: planned.reason };
    made.id = planned.id;
    return { classes: planned.classes };
  };
}

/** A write that makes a style, answering the style it made. */
async function making(
  edit: EditClasses,
  plan: (existing: readonly NamedClass[]) => BlockStylePlan
): Promise<BlockStyleMade> {
  const made: { id?: string } = {};
  const refused = await edit(composing(plan, made));
  if (refused !== undefined) return { ok: false, reason: refused };
  return made.id === undefined
    ? { ok: false, reason: BLOCK_STYLE_WORDS.notSaved }
    : { ok: true, id: made.id };
}

/** The title of the block type a stored style belongs to. */
function titleOf(existing: readonly NamedClass[], id: string): string {
  return blockLabel(existing.find(entry => entry.id === id)?.blockType ?? "");
}

/**
 * The Block styles section's writes over the host's one whole-list class
 * writer and its removal. Without a removal, removing is refused in words.
 */
export function blockStyleActionsOf(
  edit: EditClasses,
  remove: RemoveClasses | undefined
): BlockStyleActions {
  return {
    create: (blockType, name, start) =>
      making(edit, existing =>
        newBlockStylePlan(
          existing,
          blockType,
          name,
          blockLabel(blockType),
          start
        )
      ),
    duplicate: id =>
      making(edit, existing =>
        duplicateStylePlan(existing, id, titleOf(existing, id))
      ),
    rename: (id, name) =>
      edit(
        composing(
          existing =>
            renameBlockStylePlan(existing, id, name, titleOf(existing, id)),
          {}
        )
      ),
    remove: async id =>
      remove === undefined
        ? "Block styles can't be removed here."
        : remove([id]),
    setHidden: (id, hidden) =>
      edit(existing => ({
        classes: withHiddenBlockStyle(existing, id, hidden),
      })),
    setDefault: (blockType, id) =>
      edit(existing => ({
        classes: withDefaultBlockStyle(existing, blockType, id),
      })),
  };
}
