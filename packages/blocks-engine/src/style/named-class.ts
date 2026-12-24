// A named class is a set of styles an author can apply to many nodes and change in one place.
// It is the authoring model every comparable builder converged on, and the one thing this engine
// could not express: before it, every value was a per-node local, so changing a look meant
// visiting every node that had it.
//
// Two decisions shape everything here.
//
// A document references a class by ID, never by name. The user-facing name is therefore free to
// change: renaming regenerates the sheet and rewrites no document, and "where is this used" and
// "is this safe to delete" are reference queries rather than text searches. It is the same reason
// node styles key on node id rather than on anything an author types.
//
// Precedence between classes is the library's explicit order, carried on the class itself, not
// the order a node happens to list them in. A node listing [a, b] and another listing [b, a] must
// resolve the same way, or the same two classes mean different things on different nodes — the
// complaint most often made about combo classes elsewhere. The order is data the author controls,
// and it is the documented way one class overrides another.

import { isBlockType, MAX_NAMED_CLASSES, type NodeStyles } from "../document";
import { isPlainRecord } from "../plain-record";

import type { FluidSizes } from "./fluid-value";

/** The prefix every named class carries in the emitted CSS. */
export const NAMED_CLASS_PREFIX = "nx-c-";

/**
 * The slugs this engine can emit.
 *
 * A slug reaches a selector, and this compiler reads persisted data whether or not a caller
 * validated it, so the grammar is enforced rather than escaped into something safe. Held to the
 * same shape as a block type for the same reason: a name that is not a slug is not a class this
 * engine can style, and quietly rewriting it would emit a class no renderer puts on an element.
 */
export const NAMED_CLASS_SLUG_RE: RegExp = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/**
 * The longest slug or id this engine will accept from the stored library.
 *
 * `MAX_NAMED_CLASSES` bounds how MANY entries are read and says nothing about their size, so one
 * corrupted entry with a syntactically valid but enormous slug is copied into a selector on every
 * page render. Well above any name a person would type, so the cap is only ever reached by data
 * that is already wrong.
 */
export const MAX_NAMED_CLASS_NAME_LENGTH = 128;

/**
 * A reusable set of styles, applied to nodes by ID.
 *
 * `styles` is the same `NodeStyles` envelope a node carries, so a class is stored, validated,
 * compiled and resolved by everything that already understands node styles. A second shape would
 * have meant a second validator and a second emitter that could disagree with the first.
 */
export interface NamedClass {
  /** Stable identity. What documents reference, and what rename never changes. */
  id: string;
  /** The CSS-facing name, from the author's label. Free to change; see the module note. */
  slug: string;
  /**
   * Position in the library, and therefore precedence: a later class overrides an earlier one.
   *
   * Carried here rather than derived from a node's class list so two nodes with the same classes
   * in a different order resolve identically.
   */
  orderIndex: number;
  /** The styles this class applies, in the same envelope a node uses. */
  styles: NodeStyles;
  /**
   * The name an author gave the class, shown where the slug would read as code. Display text
   * only: nothing compiled reads it, and an entry without one is named by its slug.
   */
  label?: string;
  /**
   * Set while the class is locked: its styles, name and slug may not change and it may not be
   * removed until someone allowed to lock classes unlocks it. Absent, never `false`, when
   * unlocked. Nothing compiled reads it.
   */
  locked?: true;
  /**
   * The block type this class is a look of (`core/button` for Outline), or absent for a shared
   * style any block may wear.
   *
   * A look is a block type's named variant, worn under the shared styles a site makes: every
   * look is written before every other class, whatever their positions, so a shared style and
   * the block's own values still win over it. Among looks, `orderIndex` decides as usual.
   *
   * @experimental
   */
  blockType?: string;
  /**
   * Set on the look that IS its block type's own look (a button's Primary): its `styles` are the
   * site's edits to that type's base styles, laid over the base for every block of the type.
   * Absent, never `false`, on any other class, and usable only with a `blockType`.
   *
   * Never written as a class: no node wears it, it claims no name or id, and a page reads it only
   * through {@link blockDefaultsOf}. So a block's own look comes before its other looks, its
   * shared style and its own values, as its base does.
   *
   * @experimental
   */
  isDefault?: true;
  /**
   * Set on the look a block of its type has while it wears none of the type's looks: the
   * type's ★ block style. Absent, never `false`, and read only on a worn look. A type with no
   * look marked keeps its own look as its default, as before the mark existed.
   *
   * The site stores the mark; {@link starredLooksOf} says which one a compile reads.
   *
   * @experimental
   */
  starred?: true;
  /**
   * Set while a look is hidden: it is not offered to blocks, and a block already wearing it
   * keeps it. Display only: nothing compiled reads it, so a hidden look is still written.
   * Absent, never `false`.
   *
   * @experimental
   */
  hidden?: true;
  /**
   * `"text"` on a text style: a named look of typography only (font, size per
   * breakpoint, line height, weight, letter spacing and case), worn by any
   * block whatever its tag. Absent on a block style and a shared style.
   *
   * A text style is written after every block style and before every shared
   * style, under a class name of its own, so it beats a block style's
   * typography and never its colours or spacing, which it cannot hold. Never
   * bound to a block type.
   *
   * @experimental
   */
  role?: "text";
  /**
   * On a text style, the two sizes each device's size was made from with
   * "Fluid…", keyed by the breakpoint whose `base` size they made. Kept so a
   * change of the site's fluid range makes that size again across the new
   * range. Nothing compiled reads it: the stored `fontSize` is the value.
   * A size typed by hand, pointed at a variable or reset drops its device's
   * sizes in the same write; a size no longer equal to the one its sizes
   * make is left alone by a range change.
   *
   * @experimental
   */
  fluidSizes?: Readonly<Record<string, FluidSizes>>;
  /**
   * On a block style, an icon its blocks draw beside their text, by id
   * (`lucide:arrow-right`), as a block's own icon is stored. Not a style
   * value: nothing compiled reads it. The renderer reads it of the style a
   * block wears (`styleIconsOf`), and a block's own icon, or its "No icon",
   * goes over it (`drawnIcon`).
   *
   * @experimental
   */
  icon?: string;
  /**
   * Where the style's icon sits, before or after the text: after when
   * absent. Stored only with an icon.
   *
   * @experimental
   */
  iconPlace?: "before" | "after";
}

/**
 * The style properties a text style may hold: its six parts, and nothing that
 * colours a block or moves its layout. One list, read by the check that makes
 * a text style usable and by the site record's reader, so the two cannot
 * disagree about what a text style is.
 *
 * @experimental
 */
export const TEXT_STYLE_PROPERTIES: ReadonlySet<string> = new Set([
  "fontFamily",
  "fontSize",
  "lineHeight",
  "fontWeight",
  "letterSpacing",
  "textTransform",
]);

/**
 * The properties in a style envelope that a text style may not hold, each
 * named once, in the order first met, and at most `limit` of them. Read
 * across every state and every breakpoint, since a colour on hover or a
 * margin on mobile is as far outside typography as one at rest on the widest
 * screen. Empty for typography only.
 *
 * Bounded, because stored data reaches here on every compile: the walk is
 * lazy (`for...in` with an own-key guard, as the validator walks its own
 * maps), so asking whether there is ANY such property stops at the first,
 * however many keys a stored envelope carries.
 *
 * @experimental
 */
export function nonTypographyProperties(
  styles: unknown,
  limit: number = Number.POSITIVE_INFINITY
): string[] {
  const found = new Set<string>();
  for (const values of styleMapsOf(styles)) {
    for (const property in values) {
      if (!Object.hasOwn(values, property)) continue;
      if (TEXT_STYLE_PROPERTIES.has(property)) continue;
      found.add(property);
      if (found.size >= limit) return [...found];
    }
  }
  return [...found];
}

/**
 * Each map of values in a style envelope, state by state and breakpoint by
 * breakpoint, skipping any level that is not a record: stored data is read
 * here whether or not anything validated it. A generator, so a caller that
 * has seen enough stops the walk.
 */
function* styleMapsOf(styles: unknown): Generator<Record<string, unknown>> {
  if (!isPlainRecord(styles)) return;
  for (const state in styles) {
    if (!Object.hasOwn(styles, state)) continue;
    const byBreakpoint = styles[state];
    if (!isPlainRecord(byBreakpoint)) continue;
    for (const breakpoint in byBreakpoint) {
      if (!Object.hasOwn(byBreakpoint, breakpoint)) continue;
      const values = byBreakpoint[breakpoint];
      if (isPlainRecord(values)) yield values;
    }
  }
}

/**
 * Whether a class is a text style. Read from data that may not be a record,
 * as {@link isLook} is: a role that is not `"text"` is no text style.
 *
 * @experimental
 */
export function isTextStyle(cls: NamedClass): boolean {
  return (cls as { role?: unknown } | null)?.role === "text" && !isLook(cls);
}

/**
 * Whether a class is a look: bound to one block type, so written before every shared style.
 * A `blockType` that is not a string is read as absent, as persisted data may carry one.
 */
export function isLook(cls: NamedClass): boolean {
  return isBlockType((cls as { blockType?: unknown } | null)?.blockType);
}

/**
 * Whether a class is its block type's own look, which edits the type's base rather than being
 * worn. Read from data that may not be a record, as {@link isLook} is.
 *
 * @experimental
 */
export function isDefaultLook(cls: NamedClass): boolean {
  return (
    isLook(cls) && (cls as { isDefault?: unknown } | null)?.isDefault === true
  );
}

/**
 * The site's edits to its block types' own looks, keyed by type: each default look's styles, read
 * from the part of the library the compiler reads, in its order. Where two default looks name one
 * type, the first in that order is read, as the first of two classes sharing an id is.
 *
 * The one reading of a default look, so a renderer laying them over the bases and anything asking
 * what a block's own look holds see the same styles.
 *
 * @experimental
 */
export function blockDefaultsOf(library: unknown): Record<string, NodeStyles> {
  const defaults: Record<string, NodeStyles> = {};
  for (const cls of ownLooksRead(library)) {
    defaults[cls.blockType as string] = cls.styles;
  }
  return defaults;
}

/**
 * The own looks {@link blockDefaultsOf} reads, one per block type at most: what a check asking
 * whether a stored own look takes effect asks, since an own look is never written as a class.
 *
 * @experimental
 */
export function ownLooksRead(library: unknown): NamedClass[] {
  // The library is one site-settings record, read whether or not anything validated it, so a
  // non-array is no edits rather than a throw on every page.
  if (!Array.isArray(library)) return [];
  const read = namedClassesRead(library as readonly NamedClass[]);
  const types = new Set<string>();
  const own: NamedClass[] = [];
  for (const cls of orderedNamedClasses(read)) {
    if (!isUsableNamedClass(cls) || !isDefaultLook(cls)) continue;
    const type = cls.blockType as string;
    if (types.has(type)) continue;
    types.add(type);
    own.push(cls);
  }
  return own;
}

/**
 * Each block type's ★ look among the classes a compile writes (`usableNamedClasses` of the part
 * it reads), keyed by type: the first worn look of the type marked `starred`, in the order the
 * classes override one another. A block's own look is never one, since it is the default
 * already, and a mark that is not `true` marks nothing.
 *
 * The one reading of the mark, so the compiler writing the ★ rule and a panel showing which
 * style carries ★ see the same look.
 *
 * @experimental
 */
export function starredLooksOf(
  written: readonly NamedClass[]
): Map<string, NamedClass> {
  const starred = new Map<string, NamedClass>();
  for (const cls of orderedNamedClasses(written)) {
    if (!isUsableNamedClass(cls) || !isLook(cls) || isDefaultLook(cls)) {
      continue;
    }
    if ((cls as { starred?: unknown }).starred !== true) continue;
    const type = cls.blockType as string;
    if (!starred.has(type)) starred.set(type, cls);
  }
  return starred;
}

/** Which blocks one block type's ★ look reaches, as {@link starredLookReach} reads them. */
export interface StarredLookReach<Block> {
  /** The block type the look is starred for. */
  readonly type: string;
  /** The ★ look. */
  readonly look: NamedClass;
  /** The type's looks, by id: a block wearing any of them is left out. */
  readonly lookIds: ReadonlySet<string>;
  /** The blocks of the type that wear none of them, in the order given. */
  readonly reached: readonly Block[];
}

/**
 * Which of `blocks` each block type's ★ look reaches, by type in type order: the blocks of its
 * type that wear none of the type's looks (a block's own look aside), among the classes a
 * compile writes. A ★ look reaches a block without the block naming it, so a reader asking which
 * styles a page draws with reads it here.
 *
 * The one selection of those blocks, so the compiler writing the ★ rule and a reader of the
 * styles a page draws with reach the same ones.
 *
 * @experimental
 */
export function starredLookReach<
  Block extends { readonly type: string; readonly classes: readonly unknown[] },
>(
  written: readonly NamedClass[],
  blocks: readonly Block[]
): StarredLookReach<Block>[] {
  const starred = starredLooksOf(written);
  const reach: StarredLookReach<Block>[] = [];
  for (const type of [...starred.keys()].sort()) {
    const look = starred.get(type) as NamedClass;
    const lookIds = new Set(
      written
        .filter(
          cls => isLook(cls) && !isDefaultLook(cls) && cls.blockType === type
        )
        .map(cls => cls.id)
    );
    const reached = blocks.filter(
      block =>
        block.type === type &&
        !block.classes.some(id => typeof id === "string" && lookIds.has(id))
    );
    reach.push({ type, look, lookIds, reached });
  }
  return reach;
}

/**
 * Whether this record is a class the engine can use at all.
 *
 * Persisted data reaches here whether or not a caller validated it, so a library entry may be
 * `null`, may be missing its slug, or may carry a name that cannot be written to CSS. Asked in
 * one place so that a class the stylesheet omits is omitted everywhere: the rule the compiler
 * writes and the class list a renderer is handed both read this one answer, and if they could
 * disagree a node would carry a class token for a selector that was never emitted.
 */
export function isUsableNamedClass(value: unknown): value is NamedClass {
  if (!isPlainRecord(value)) return false;
  const candidate = value as Partial<NamedClass>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.slug === "string" &&
    // Length BEFORE the pattern. A slug of megabytes of otherwise-valid characters is scanned in
    // full by the regex, on every compile, only to be rejected afterwards — so the cheap test
    // that rejects it has to come first for the cap to bound anything.
    candidate.slug.length <= MAX_NAMED_CLASS_NAME_LENGTH &&
    candidate.id.length <= MAX_NAMED_CLASS_NAME_LENGTH &&
    NAMED_CLASS_SLUG_RE.test(candidate.slug) &&
    // Held to the same plain-record test the compiler applies to the envelope itself, not merely
    // to "is an object". An array passes the looser test and then produces no declarations, so
    // the class reserved its slug and wrote nothing — and a later, valid class wanting that name
    // was dropped as a duplicate, taking the styling of every node referencing it.
    isPlainRecord(candidate.styles) &&
    // A binding is a block type, or absent: a look bound to nothing a block
    // can be would sit in the look tier and apply to no node.
    (candidate.blockType === undefined || isBlockType(candidate.blockType)) &&
    // The own-look mark is `true` or absent, and only on a look: an own look of no block type
    // would edit no base.
    (candidate.isDefault === undefined ||
      (candidate.isDefault === true && isBlockType(candidate.blockType))) &&
    // A role is the text role or absent. A text style is never a block's look
    // and holds typography only: anything more would let it override a block
    // style's colours or spacing from the tier above.
    (candidate.role === undefined ||
      (candidate.role === "text" &&
        candidate.blockType === undefined &&
        nonTypographyProperties(candidate.styles, 1).length === 0))
  );
}

/**
 * The part of a class library the compiler reads: its first `MAX_NAMED_CLASSES` shared styles,
 * its first `MAX_LOOKS` worn looks and its first `MAX_OWN_LOOKS` own looks, in library order,
 * before any ordering or claim rule. An entry past its cap is never read, so it neither renders nor takes a slug or an id from an entry
 * that does.
 *
 * The one statement of the cap's reading, so a caller asking which classes a page can use asks
 * exactly what the compiler reads rather than a library the compiler would cut short.
 */
export function namedClassesRead(
  library: readonly NamedClass[]
): readonly NamedClass[] {
  // Looks are counted apart, under a cap of their own, so the looks a site's
  // blocks supply never take a shared style's place under the cap: a site at
  // the cap keeps every style it had. Read in library order, and no further
  // than both quotas allow, so an oversized stored library is never scanned
  // past them.
  // Own looks have an allowance of their own too: they are never written as
  // classes, so seeding one per block type never takes a worn look's place.
  const read: NamedClass[] = [];
  let shared = 0;
  let looks = 0;
  let own = 0;
  const scan = Math.min(
    library.length,
    MAX_NAMED_CLASSES + MAX_LOOKS + MAX_OWN_LOOKS
  );
  for (let at = 0; at < scan; at += 1) {
    const entry = library[at];
    if (isDefaultLook(entry)) {
      if (own < MAX_OWN_LOOKS) read.push(entry);
      own += 1;
    } else if (isLook(entry)) {
      if (looks < MAX_LOOKS) read.push(entry);
      looks += 1;
    } else {
      if (shared < MAX_NAMED_CLASSES) read.push(entry);
      shared += 1;
    }
  }
  // The library itself when nothing was left out, so a caller comparing
  // identities sees the same library.
  return read.length === library.length ? library : read;
}

/**
 * How many looks the compiler reads, apart from the shared-style cap: well
 * above what any site's blocks declare, so only data already wrong reaches it.
 */
const MAX_LOOKS = 512;

/** How many own looks the compiler reads, one per block type a site could hold, apart from looks. */
const MAX_OWN_LOOKS = 512;

/**
 * The classes the engine will actually use, in the order they override one another.
 *
 * Usability cannot be decided one class at a time, because two of them can collide: a name is
 * only usable if no earlier class in library order already took it. Emitting both would put two
 * different rule sets on one `.nx-c-<slug>` selector, so a block applying either would receive
 * the other's declarations — and the later entry could override a class the block never
 * referenced.
 *
 * The compiler writes exactly this list and hands the renderer exactly this list, so a class
 * dropped here is dropped from both rather than from one of them.
 */
export function usableNamedClasses(
  classes: readonly NamedClass[]
): NamedClass[] {
  return usableNamedClassPositions(classes).map(position => classes[position]);
}

/**
 * The same list, as positions in the stored array rather than as entries.
 *
 * Which SLOT was written, not which value. A caller can supply one object in two slots, and only
 * the first is written — asking "was this entry written" answers yes for the slot that was
 * dropped, so the duplicate goes unreported and an editor is never told which slot to repair.
 *
 * Shares the ordering and the claim rules with `usableNamedClasses` rather than restating them,
 * because the list of what is written and the list of where it was written have to be the same
 * list.
 */
export function usableNamedClassPositions(
  classes: readonly NamedClass[]
): number[] {
  const takenSlugs = new Set<string>();
  const takenIds = new Set<string>();
  const usable = new Set<number>();
  const ordered = orderedNamedClassPositions(classes);
  // Shared styles claim their names first, then looks: a look is written first, but a
  // site's own style holding a name a look would take keeps it, so seeding a look never
  // drops a style documents already use. The emitted order is unchanged.
  const claim = (looks: boolean): void => {
    for (const position of ordered) {
      const cls = classes[position];
      if (!isUsableNamedClass(cls) || isLook(cls) !== looks) continue;
      // A block's own look edits its base and is never worn, so it claims no name or id.
      if (isDefaultLook(cls)) continue;
      if (takenSlugs.has(cls.slug)) continue;
      // An id claimed twice is as unusable as a name claimed twice, and quieter about it. A
      // document references a class by id, so two entries sharing one make that reference
      // ambiguous: whichever is looked up last is the only one reachable, while both were
      // written. Dropping the later keeps one id to one class in both the rules emitted and
      // the class list put on the element, which read this same list.
      if (takenIds.has(cls.id)) continue;
      takenSlugs.add(cls.slug);
      takenIds.add(cls.id);
      usable.add(position);
    }
  };
  claim(false);
  claim(true);
  return ordered.filter(position => usable.has(position));
}

/** The emitted class name for a slug. */
export function namedClassName(slug: string): string {
  return `${NAMED_CLASS_PREFIX}${slug}`;
}

/** The prefix a look's class is written under, apart from shared styles'. */
export const LOOK_CLASS_PREFIX = "nx-l-";

/**
 * The prefix a text style's class is written under, apart from looks' and
 * shared styles'.
 *
 * @experimental
 */
export const TEXT_STYLE_CLASS_PREFIX = "nx-t-";

/**
 * The emitted class name for one class: a look's under its own prefix, so a
 * look and a shared style can never be told apart by name alone, nor one
 * mistaken for the other where a renderer reads the class string.
 */
export function classNameOf(
  cls: Pick<NamedClass, "slug" | "blockType" | "role">
): string {
  if (isLook(cls as NamedClass)) return `${LOOK_CLASS_PREFIX}${cls.slug}`;
  if (isTextStyle(cls as NamedClass)) {
    return `${TEXT_STYLE_CLASS_PREFIX}${cls.slug}`;
  }
  return namedClassName(cls.slug);
}

/**
 * A site's text styles as the compiler writes them: the usable ones among the
 * classes it reads, in the order they override one another. Empty for a
 * library that holds none, or for stored data that is not a library at all.
 *
 * The one reading of "this site's text styles", so the Type tab listing them,
 * the block picker offering them and a site text row following one see the
 * same list the stylesheet is written from.
 *
 * @experimental
 */
export function textStylesOf(library: unknown): NamedClass[] {
  if (!Array.isArray(library)) return [];
  return usableNamedClasses(
    namedClassesRead(library as readonly NamedClass[])
  ).filter(isTextStyle);
}

/**
 * A class's tier in the order classes override one another: a look, then a
 * text style, then a shared style.
 */
function tierOf(cls: NamedClass): number {
  if (isLook(cls)) return 0;
  return isTextStyle(cls) ? 1 : 2;
}

/**
 * The classes to emit, in the order they override one another.
 *
 * Sorted by `orderIndex`, then by `id` so two classes sharing an index still serialize the same
 * way on every compile — a stylesheet that reorders itself between builds would invalidate caches
 * and make diffs unreadable, and at equal specificity it would silently change which class wins.
 */
export function orderedNamedClasses(
  classes: readonly NamedClass[]
): NamedClass[] {
  return orderedNamedClassPositions(classes).map(position => classes[position]);
}

/**
 * The same order, as positions in the stored array rather than as entries.
 *
 * A warning has to point at WHERE an entry is stored, and a malformed library can hold the same
 * primitive twice: `[null, null]` is two separate repairs at two separate pointers, so anything
 * that identifies an entry by its value collapses them into one report and leaves the second
 * entry unfixed. A position is unique whatever the entry is.
 *
 * The ordering itself lives here rather than in `orderedNamedClasses` so there is one comparator:
 * the order a warning is reported in and the order the classes override one another are the same
 * order, and two copies of it could drift apart.
 */
export function orderedNamedClassPositions(
  classes: readonly NamedClass[]
): number[] {
  // Sorting runs BEFORE anything checks whether an entry is usable, because the caller wants the
  // whole library in order to report on. So every read here tolerates an entry that is not a
  // record: a `null` in persisted data must cost a warning, not the entire stylesheet.
  //
  // A missing or non-numeric index sorts as 0 rather than making the comparison NaN, which would
  // leave the order dependent on the input sequence and therefore unstable between compiles.
  const index = (cls: NamedClass): number => {
    const value = (cls as { orderIndex?: unknown } | null)?.orderIndex;
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
  };
  const id = (cls: NamedClass): string => {
    const value = (cls as { id?: unknown } | null)?.id;
    // Bounded before it is compared. Sorting runs over the whole stored library, ahead of the
    // check that rejects an oversized id, so a few thousand entries sharing a long prefix made
    // the tie-break scan megabytes of settings text on every render — for entries thrown away
    // immediately afterwards.
    return typeof value === "string"
      ? value.slice(0, MAX_NAMED_CLASS_NAME_LENGTH + 1)
      : "";
  };
  // Built by counting rather than by mapping the input. `Array.prototype.map` preserves a sparse
  // array's holes, and a stored library is persisted data that can arrive with them, so the list
  // would carry holes where positions should be and every warning built from one would address
  // `/classes/undefined`.
  const positions: number[] = [];
  for (let position = 0; position < classes.length; position += 1) {
    positions.push(position);
  }
  return positions.sort((a, b) => {
    const left = classes[a];
    const right = classes[b];
    return (
      // Looks first, then text styles, then shared styles, whatever their
      // indexes: a text style beats a block style's typography, and a shared
      // style the author applied beats both.
      tierOf(left) - tierOf(right) ||
      index(left) - index(right) ||
      (id(left) < id(right) ? -1 : id(left) > id(right) ? 1 : 0) ||
      // Two entries that compare equal keep their stored order. `Array.prototype.sort` is
      // stable, so this only matters for entries whose comparison never reaches here — but
      // stating it keeps the positions a total order rather than one that depends on it.
      a - b
    );
  });
}
