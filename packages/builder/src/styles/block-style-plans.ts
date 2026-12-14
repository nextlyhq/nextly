/**
 * What the Styles tab's block style actions write: a new block style started
 * from the style the author picked or Blank, a copy of one, the ★ moved, and
 * a built-in style hidden or shown again. Each is the site's whole class list after the
 * action, so the host stores it through the one writer every class write
 * joins, or why it can't be.
 *
 * A rename keeps the style's id and its class name, so every document
 * wearing it keeps resolving; only the name the author reads changes.
 *
 * @module block-style-plans
 * @experimental Settles with the Styles tab's Block styles.
 */

import {
  isDefaultLook,
  isLook,
  ownLooksRead,
  MAX_NAMED_CLASS_NAME_LENGTH,
  MAX_TOKEN_LABEL_LENGTH,
  newId,
  tokenLabelIssue,
  type NamedClass,
} from "@nextlyhq/blocks-engine";

import { STYLE_COPY_WORDS } from "../glossary/editor-words";

import { sharedStyleName, sharedStyleSlug } from "./shared-style-library";

/** A block style action's answer: the classes to store and the style it made, or why not. */
export type BlockStylePlan =
  | {
      readonly ok: true;
      readonly classes: NamedClass[];
      /** The style the action made. */
      readonly id: string;
    }
  | { readonly ok: false; readonly reason: string };

/** What a block style no longer on the site is told. */
const BLOCK_STYLE_GONE = "This block style is no longer on the site.";

/** The part of a block style's class name its type gives: `button`, `acme-hero`. */
function typeSlug(blockType: string): string {
  return blockType.startsWith("core/")
    ? blockType.slice("core/".length)
    : blockType.replace("/", "-");
}

/**
 * The class name a block style of this type takes from its name, as the
 * built-in ones are written (`button-outline`), cut to the longest a class
 * name may be.
 */
function blockStyleSlug(blockType: string, name: string): string {
  const words = sharedStyleSlug(name);
  if (words === "") return "";
  return `${typeSlug(blockType)}-${words}`
    .slice(0, MAX_NAMED_CLASS_NAME_LENGTH)
    .replace(/-+$/, "");
}

/** Whether another style of the block type has this name, in any case. */
function nameHeld(
  library: readonly NamedClass[],
  blockType: string,
  label: string,
  except: string | undefined
): boolean {
  return library.some(
    entry =>
      entry.id !== except &&
      isLook(entry) &&
      entry.blockType === blockType &&
      sharedStyleName(entry).toLowerCase() === label.toLowerCase()
  );
}

/** Why a name can't be a block style's, or `undefined`: none, or one unwritable. */
function labelRefusal(blockType: string, label: string): string | undefined {
  if (label === "") return "A block style needs a name.";
  const issue = tokenLabelIssue(label);
  if (issue !== undefined) return issue.replace("A label", "A name");
  if (blockStyleSlug(blockType, label) === "") {
    return "Use at least one letter or digit in the name.";
  }
  return undefined;
}

/** What a name another style of the type has is told. */
function heldWords(blockTitle: string, label: string): string {
  return `${blockTitle} already has a style named “${label}”. Choose another name.`;
}

/**
 * Why a name can't be a new block style of this type, or `undefined`: its
 * name, or the class name it gives, is another style's.
 */
function nameRefusal(
  library: readonly NamedClass[],
  blockType: string,
  label: string,
  blockTitle: string
): string | undefined {
  const refused = labelRefusal(blockType, label);
  if (refused !== undefined) return refused;
  const slug = blockStyleSlug(blockType, label);
  if (
    nameHeld(library, blockType, label, undefined) ||
    library.some(entry => entry.slug === slug)
  ) {
    return heldWords(blockTitle, label);
  }
  return undefined;
}

/**
 * The next position in the library: after every style, so the new one is
 * last. Text styles are placed the same way.
 */
export function nextOrderIndex(library: readonly NamedClass[]): number {
  return (
    library.reduce(
      (max, entry) =>
        Number.isFinite(entry.orderIndex)
          ? Math.max(max, entry.orderIndex)
          : max,
      -1
    ) + 1
  );
}

/**
 * The block style a block can wear with this id, or `undefined`: none is on
 * the site, or the id is a block's own style, which no block wears.
 */
function wornStyleOf(
  library: readonly NamedClass[],
  id: string
): NamedClass | undefined {
  const source = library.find(entry => entry.id === id && isLook(entry));
  return source === undefined || isDefaultLook(source) ? undefined : source;
}

/**
 * A block's own style, which stores the site's edits to its base: the one
 * the compiler reads for the type, where a library holds more than one.
 */
function ownStyleOf(
  library: readonly NamedClass[],
  blockType: string
): NamedClass | undefined {
  return ownLooksRead(library).find(entry => entry.blockType === blockType);
}

/**
 * A class name no style in the library has: the one given, or, where a long
 * name was cut to the same one, that one cut further with `-2`, `-3`… on it.
 * Text styles take theirs the same way.
 */
export function unusedSlug(
  library: readonly NamedClass[],
  slug: string
): string {
  const taken = new Set(library.map(entry => entry.slug));
  if (!taken.has(slug)) return slug;
  for (let count = 2; ; count += 1) {
    const end = `-${count}`;
    const next = `${slug.slice(0, MAX_NAMED_CLASS_NAME_LENGTH - end.length).replace(/-+$/, "")}${end}`;
    if (!taken.has(next)) return next;
  }
}

/** A style the site made, for a block type, with the styles given. */
function siteStyle(
  library: readonly NamedClass[],
  blockType: string,
  label: string,
  styles: NamedClass["styles"],
  mintId: () => string
): NamedClass {
  return {
    id: mintId(),
    slug: unusedSlug(library, blockStyleSlug(blockType, label)),
    label,
    orderIndex: nextOrderIndex(library),
    blockType,
    // A copy, so an edit to the new style never edits the one it came from.
    styles: structuredClone(styles),
  };
}

/**
 * Where a new block style starts: the block's own style (the site's edits to
 * the type's base), another style of the type by its id, or Blank, with no
 * values of its own so the block's base look shows through.
 */
export type BlockStyleStart =
  | { readonly from: "own" }
  | { readonly from: "style"; readonly id: string }
  | { readonly from: "blank" };

/**
 * The values a new style of a type starts with, or `undefined` once its start
 * is gone from the site. A style is found among that type's worn styles only:
 * an own style is started from as "own", since two types' own styles may
 * share an id.
 */
function startValues(
  library: readonly NamedClass[],
  blockType: string,
  start: BlockStyleStart
): NamedClass["styles"] | undefined {
  if (start.from === "blank") return {};
  const source =
    start.from === "own"
      ? ownStyleOf(library, blockType)
      : wornStyleOf(library, start.id);
  return source?.blockType === blockType ? source.styles : undefined;
}

/**
 * A new block style for a block type, named by the author, started from the
 * style the author picked, or Blank. It copies that style's values only:
 * none of its marks (★, hidden, locked), so the ★ stays where it was.
 */
export function newBlockStylePlan(
  library: readonly NamedClass[],
  blockType: string,
  name: string,
  blockTitle: string,
  start: BlockStyleStart,
  mintId: () => string = newId
): BlockStylePlan {
  const label = name.trim();
  const refusal = nameRefusal(library, blockType, label, blockTitle);
  if (refusal !== undefined) return { ok: false, reason: refusal };
  const styles = startValues(library, blockType, start);
  if (styles === undefined) return { ok: false, reason: BLOCK_STYLE_GONE };
  const entry = siteStyle(library, blockType, label, styles, mintId);
  return { ok: true, classes: [...library, entry], id: entry.id };
}

/** The most copies of one style a copy's name counts to. */
const MAX_COPIES = 999;

/**
 * The first "<name> copy", "<name> copy 2"… no style of the type is named,
 * the name cut so the longest of them is still a name a style may have; or
 * `undefined` once every count is taken. Its class name is made free apart,
 * so two copies of a long name cut to one class name both have one.
 */
function copyName(
  library: readonly NamedClass[],
  blockType: string,
  name: string
): string | undefined {
  return firstCopyName(
    name,
    candidate =>
      labelRefusal(blockType, candidate) === undefined &&
      !nameHeld(library, blockType, candidate, undefined)
  );
}

/**
 * The first "<name> copy", "<name> copy 2"… that `free` accepts, the name
 * cut so the longest of them is still a name a style may have; or
 * `undefined` once every count is taken. A text style's copy is named so too.
 */
export function firstCopyName(
  name: string,
  free: (candidate: string) => boolean
): string | undefined {
  const copy = STYLE_COPY_WORDS.copy;
  const room = MAX_TOKEN_LABEL_LENGTH - ` ${copy} ${MAX_COPIES}`.length;
  const base = name.slice(0, room).trimEnd();
  for (let count = 1; count <= MAX_COPIES; count += 1) {
    const candidate =
      count === 1 ? `${base} ${copy}` : `${base} ${copy} ${count}`;
    if (free(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Whether another shared style has this name, in any case: the shared
 * styles' names are one list, as block styles' are one per type.
 */
function sharedNameHeld(
  library: readonly NamedClass[],
  label: string
): boolean {
  return library.some(
    entry =>
      !isLook(entry) &&
      entry.role !== "text" &&
      sharedStyleName(entry).toLowerCase() === label.toLowerCase()
  );
}

/** A copy of a shared style: its values, under the next free "copy" name. */
function sharedStyleCopy(
  library: readonly NamedClass[],
  source: NamedClass,
  mintId: () => string
): BlockStylePlan {
  const name = sharedStyleName(source);
  const label = firstCopyName(
    name,
    candidate =>
      tokenLabelIssue(candidate) === undefined &&
      sharedStyleSlug(candidate) !== "" &&
      !sharedNameHeld(library, candidate)
  );
  if (label === undefined) {
    return {
      ok: false,
      reason: `There are as many copies of “${name}” as a name can count. Rename one first.`,
    };
  }
  const entry: NamedClass = {
    id: mintId(),
    slug: unusedSlug(library, sharedStyleSlug(label)),
    label,
    orderIndex: nextOrderIndex(library),
    // A copy, so an edit to the new style never edits the one it came from.
    styles: structuredClone(source.styles),
  };
  return { ok: true, classes: [...library, entry], id: entry.id };
}

/**
 * A copy of a style, as a style the site made, under the next free "copy"
 * name and a class name of its own, with none of its marks (★, hidden,
 * locked): a block style, built-in or the site's own, stays a style of its
 * block type; a shared style stays a shared style. The one copy both the
 * Block styles and the Shared styles menus make. `title` names the list a
 * refusal speaks of: the block type ("Button"), or the shared styles.
 */
export function duplicateStylePlan(
  library: readonly NamedClass[],
  id: string,
  title: string,
  mintId: () => string = newId
): BlockStylePlan {
  const shared = library.find(
    entry => entry.id === id && !isLook(entry) && entry.role !== "text"
  );
  if (shared !== undefined) return sharedStyleCopy(library, shared, mintId);
  const source = wornStyleOf(library, id);
  if (source === undefined) return { ok: false, reason: BLOCK_STYLE_GONE };
  const blockType = source.blockType as string;
  const label = copyName(library, blockType, sharedStyleName(source));
  if (label === undefined) {
    return {
      ok: false,
      reason: `${title} has as many copies of “${sharedStyleName(source)}” as a name can count. Rename one first.`,
    };
  }
  // With its icon and place, which a copy keeps as it keeps the values.
  const entry = {
    ...siteStyle(library, blockType, label, source.styles, mintId),
    ...(source.icon === undefined ? {} : { icon: source.icon }),
    ...(source.iconPlace === undefined ? {} : { iconPlace: source.iconPlace }),
  };
  return { ok: true, classes: [...library, entry], id: entry.id };
}

/**
 * A block style the site made, renamed: its name only. Its id and class name
 * stay, so every document wearing it keeps resolving.
 */
export function renameBlockStylePlan(
  library: readonly NamedClass[],
  id: string,
  name: string,
  blockTitle: string
): BlockStylePlan {
  const source = wornStyleOf(library, id);
  if (source === undefined) return { ok: false, reason: BLOCK_STYLE_GONE };
  // A lock holds a style's name as well as its values.
  if (source.locked === true) {
    return {
      ok: false,
      reason: `${sharedStyleName(source)} is locked, so it can't be renamed.`,
    };
  }
  const blockType = source.blockType as string;
  const label = name.trim();
  const refused =
    labelRefusal(blockType, label) ??
    (nameHeld(library, blockType, label, id)
      ? heldWords(blockTitle, label)
      : undefined);
  if (refused !== undefined) return { ok: false, reason: refused };
  return {
    ok: true,
    classes: library.map(entry =>
      entry === source ? { ...entry, label } : entry
    ),
    id,
  };
}

/** A class with one mark set or taken off: present as `true`, never `false`. */
function withMark(
  entry: NamedClass,
  mark: "starred" | "hidden",
  on: boolean
): NamedClass {
  const { [mark]: _was, ...rest } = entry;
  return on ? { ...rest, [mark]: true } : rest;
}

/**
 * The library with ★ on one block style of a type, or given back to the
 * block's own style (`id` `null`): every other style of the type loses it,
 * so one style per type carries ★.
 */
export function withDefaultBlockStyle(
  library: readonly NamedClass[],
  blockType: string,
  id: string | null
): NamedClass[] {
  return library.map(entry => {
    if (!isLook(entry) || entry.blockType !== blockType) return entry;
    const starred = entry.id === id && !isDefaultLook(entry);
    if ((entry.starred === true) === starred) return entry;
    return withMark(entry, "starred", starred);
  });
}

/** The library with one block style hidden, or shown again. */
export function withHiddenBlockStyle(
  library: readonly NamedClass[],
  id: string,
  hidden: boolean
): NamedClass[] {
  return library.map(entry =>
    entry.id === id && isLook(entry) && (entry.hidden === true) !== hidden
      ? withMark(entry, "hidden", hidden)
      : entry
  );
}
