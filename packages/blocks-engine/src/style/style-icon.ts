/**
 * A block style's icon: an icon id and its place, which a block style may
 * carry beside its values, so "Primary with arrow" is one style rather than
 * an icon set on every button.
 *
 * Unlike a style's values it is not CSS: it changes what a block draws, so
 * the renderer asks it of the styles a block wears, here, and a block's own
 * icon goes over it by {@link drawnIcon}, the one rule the page, the canvas
 * and the builder's panels all read.
 *
 * Stored on the class beside its `styles` (`icon`, `iconPlace`), and read
 * whether or not anything validated it, as every class field is. A Nextly
 * that predates it keeps the fields it doesn't know and draws no icon.
 *
 * @module style/style-icon
 * @experimental Settles with button styles that carry an icon.
 */
import { isPlainRecord } from "../plain-record";

import { blockStyleIndex } from "./component-style";
import {
  isDefaultLook,
  isLook,
  namedClassesRead,
  ownLooksRead,
  starredLooksOf,
  usableNamedClasses,
  type NamedClass,
} from "./named-class";

/** Where an icon sits beside a block's text. */
export const ICON_PLACES = ["before", "after"] as const;

/** Before or after the text. */
export type IconPlace = (typeof ICON_PLACES)[number];

/**
 * A block's own icon that removes its style's: "No icon". Never an icon id,
 * which always holds a colon.
 */
export const NO_ICON = "none";

/** The longest icon id a style may store, well past any real one. */
export const MAX_ICON_ID_LENGTH = 128;

/** An icon id: a set, a colon and a name (`lucide:arrow-right`). */
const ICON_ID_RE = /^[a-z0-9-]+:[a-z0-9-]+$/;

/** An icon and where it sits. */
export interface StyleIcon {
  readonly icon: string;
  readonly iconPlace: IconPlace;
}

/** Whether a value is an icon id a style may store. */
function isIconId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_ICON_ID_LENGTH &&
    ICON_ID_RE.test(value)
  );
}

function isIconPlace(value: unknown): value is IconPlace {
  return value === "before" || value === "after";
}

/**
 * Why a class's icon can't be stored, in words, or `undefined` when it can:
 * none at all, or an icon id on a block style, with no place or one of
 * Before and After.
 */
export function styleIconIssue(entry: unknown): string | undefined {
  if (!isPlainRecord(entry)) return undefined;
  const { icon, iconPlace } = entry;
  if (icon === undefined) {
    return iconPlace === undefined
      ? undefined
      : "has an icon place but no icon: the place is stored only with an icon.";
  }
  if (!isIconId(icon)) {
    return `has an icon that isn't an icon id: it is a set and a name, such as "lucide:arrow-right", at most ${MAX_ICON_ID_LENGTH} characters.`;
  }
  if (!isLook(entry as unknown as NamedClass)) {
    return "has an icon, which only a block style can carry.";
  }
  if (iconPlace !== undefined && !isIconPlace(iconPlace)) {
    return 'has an icon place that is neither "before" nor "after".';
  }
  return undefined;
}

/**
 * A class's icon, or `undefined` for none, or for one that can't be used
 * (stored data is read whether or not anything validated it): after the text
 * unless the style says before.
 */
export function classIconOf(entry: unknown): StyleIcon | undefined {
  if (!isPlainRecord(entry)) return undefined;
  if (!isLook(entry as unknown as NamedClass)) return undefined;
  const { icon, iconPlace } = entry;
  if (!isIconId(icon)) return undefined;
  return { icon, iconPlace: isIconPlace(iconPlace) ? iconPlace : "after" };
}

/** A block, as far as which styles it wears. */
export interface IconWearer {
  readonly type: string;
  readonly classes?: readonly string[] | undefined;
}

/**
 * The icon each block's styles give it, for one library: the style it wears
 * of its type, else its type's ★ style when it wears none, and the block's
 * own style (its type's base) under either. `undefined` when no style the
 * library writes carries an icon, so a site without any reads nothing more.
 *
 * Read by the rules a compile writes the styles by (`namedClassesRead`,
 * `usableNamedClasses`, the ★ and own-style readings, and the worn style
 * `blockStyleIndex` answers), so a block draws the icon of the style whose
 * values it shows.
 */
export function styleIconsOf(
  library: unknown
): ((block: IconWearer) => StyleIcon | undefined) | undefined {
  const parts = iconReading(library);
  if (parts === undefined) return undefined;
  const { own, worn, read, written } = parts;
  const index = blockStyleIndex(read);
  const starred = starredLooksOf(written);
  return block => {
    const wornId = index.worn(block.classes, block.type);
    const applied = wornId ?? starred.get(block.type)?.id;
    return (
      (applied === undefined ? undefined : worn.get(applied)) ??
      own.get(block.type)
    );
  };
}

/** What a library's style icons are read from, or nothing for none. */
function iconReading(library: unknown):
  | {
      readonly own: Map<string, StyleIcon>;
      readonly worn: Map<string, StyleIcon>;
      readonly read: readonly NamedClass[];
      readonly written: NamedClass[];
    }
  | undefined {
  if (!Array.isArray(library)) return undefined;
  const read = namedClassesRead(library as readonly NamedClass[]);
  const written = usableNamedClasses(read);
  const own = new Map<string, StyleIcon>();
  for (const cls of ownLooksRead(read)) {
    const icon = classIconOf(cls);
    if (icon !== undefined) own.set(cls.blockType as string, icon);
  }
  const worn = new Map<string, StyleIcon>();
  for (const cls of written) {
    if (!isLook(cls) || isDefaultLook(cls)) continue;
    const icon = classIconOf(cls);
    if (icon !== undefined) worn.set(cls.id, icon);
  }
  if (own.size === 0 && worn.size === 0) return undefined;
  return { own, worn, read, written };
}

/**
 * Every decision {@link styleIconsOf} makes for a library, as one string:
 * the icons by style, which styles each type offers and which carries ★.
 * Two libraries with the same key give every block the same icon, so a
 * reader may keep what it drew under one while the key holds.
 */
export function styleIconsKey(library: unknown): string {
  const parts = iconReading(library);
  if (parts === undefined) return "";
  return JSON.stringify([
    [...parts.own],
    [...parts.worn],
    blockStyleIndex(parts.read).signature,
    [...starredLooksOf(parts.written)].map(([type, cls]) => [type, cls.id]),
  ]);
}

/**
 * The icon a block draws: its own, at its own place, over its style's; none
 * when it is set to "No icon"; else its style's, at the style's place; else
 * none. The one rule, read by the renderer and by the builder's panels.
 */
export function drawnIcon(
  own: { readonly icon?: unknown; readonly iconPlace?: unknown },
  style: StyleIcon | undefined
): StyleIcon | null {
  const id = typeof own.icon === "string" ? own.icon.trim() : "";
  if (id === NO_ICON) return null;
  if (id !== "") {
    return {
      icon: id,
      iconPlace: isIconPlace(own.iconPlace) ? own.iconPlace : "after",
    };
  }
  return style ?? null;
}
