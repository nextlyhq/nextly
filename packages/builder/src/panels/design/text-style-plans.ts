/**
 * What Design's Type → "Text styles" writes: a new text style, a copy of
 * one, a rename, and a size made fluid. Each is the site's whole class list after the action,
 * so the host stores it through the one writer every class write joins (and
 * so it undoes as one step), or why it can't be.
 *
 * A rename keeps the text style's id and class name, so every block and
 * Site text row following it keeps doing so; only the name changes.
 *
 * @module text-style-plans
 */
import {
  BASE_BREAKPOINT,
  fluidValue,
  isTextStyle,
  MAX_NAMED_CLASS_NAME_LENGTH,
  newId,
  tokenLabelIssue,
  type FluidRangeWidths,
  type FluidSizes,
  type NamedClass,
  type NodeStyles,
  TEXT_STYLE_PROPERTIES,
} from "@nextlyhq/blocks-engine";

import { TEXT_STYLE_FROM_BLOCK_WORDS } from "../../glossary/editor-words";
import {
  firstCopyName,
  nextOrderIndex,
  unusedSlug,
  type BlockStylePlan,
} from "../../styles/block-style-plans";
import {
  sharedStyleName,
  sharedStyleSlug,
} from "../../styles/shared-style-library";

/** A text style action's answer: the classes to store and the style it made, or why not. */
export type TextStylePlanResult = BlockStylePlan;

/** What a text style no longer on the site is told. */
const GONE = "This text style is no longer on the site.";

/** A text style by id, or `undefined` for none, or a class of another kind. */
function textStyleOf(
  library: readonly NamedClass[],
  id: string
): NamedClass | undefined {
  return library.find(entry => entry.id === id && isTextStyle(entry));
}

/** Whether another text style has this name, in any case. */
function nameHeld(
  library: readonly NamedClass[],
  label: string,
  except: string | undefined
): boolean {
  return library.some(
    entry =>
      entry.id !== except &&
      isTextStyle(entry) &&
      sharedStyleName(entry).toLowerCase() === label.toLowerCase()
  );
}

/** Why a name can't be a text style's, or `undefined`. */
function nameRefusal(
  library: readonly NamedClass[],
  label: string,
  except: string | undefined
): string | undefined {
  if (label === "") return "A text style needs a name.";
  const issue = tokenLabelIssue(label);
  if (issue !== undefined) return issue.replace("A label", "A name");
  if (sharedStyleSlug(label) === "") {
    return "Use at least one letter or digit in the name.";
  }
  if (nameHeld(library, label, except)) {
    return `There is already a text style named “${label}”. Choose another name.`;
  }
  return undefined;
}

/** A text style the site made, last in the library, with the styles given. */
function madeTextStyle(
  library: readonly NamedClass[],
  label: string,
  styles: NamedClass["styles"],
  mintId: () => string
): NamedClass {
  const slug = sharedStyleSlug(label)
    .slice(0, MAX_NAMED_CLASS_NAME_LENGTH)
    .replace(/-+$/, "");
  return {
    id: mintId(),
    slug: unusedSlug(library, slug),
    label,
    orderIndex: nextOrderIndex(library),
    role: "text",
    // A copy, so an edit to the new style never edits the one it came from.
    styles: structuredClone(styles),
  };
}

/** What a new text style starts with: its styles, and its fluid sizes. */
export type TextStyleDraft = Pick<NamedClass, "styles" | "fluidSizes">;

/**
 * The start a new text style has: the site's Body font, which every other
 * part is then set over.
 */
export const NEW_TEXT_STYLE: TextStyleDraft = {
  styles: {
    base: { [BASE_BREAKPOINT]: { fontFamily: { $token: "font.body" } } },
  },
};

/**
 * A new text style, named by the author, with the parts given it: the start
 * alone, or that with what the form that makes it set.
 */
export function newTextStylePlan(
  library: readonly NamedClass[],
  name: string,
  mintId: () => string = newId,
  draft: TextStyleDraft = NEW_TEXT_STYLE
): TextStylePlanResult {
  const label = name.trim();
  const refusal = nameRefusal(library, label, undefined);
  if (refusal !== undefined) return { ok: false, reason: refusal };
  const made = madeTextStyle(library, label, draft.styles, mintId);
  // The two sizes each fluid size was made from, so a change of the site's
  // fluid range makes it again.
  const entry =
    draft.fluidSizes === undefined
      ? made
      : { ...made, fluidSizes: draft.fluidSizes };
  return { ok: true, classes: [...library, entry], id: entry.id };
}

/** The first "<name> copy", "<name> copy 2"… no text style is named. */
function copyName(
  library: readonly NamedClass[],
  name: string
): string | undefined {
  return firstCopyName(
    name,
    candidate => nameRefusal(library, candidate, undefined) === undefined
  );
}

/** One device's values, as a record, or nothing for none. */
function valuesAt(
  styles: NodeStyles | undefined,
  device: string
): Readonly<Record<string, unknown>> {
  const values: unknown = styles?.base?.[device];
  return typeof values === "object" && values !== null
    ? (values as Record<string, unknown>)
    : {};
}

/**
 * A block's text look at rest, on each device it sets one: the text style it
 * wears (`worn`) with the block's own values laid over it, kept to
 * what a text style may hold ({@link TEXT_STYLE_PROPERTIES}: its font, size,
 * line height, weight, letter case and letter spacing). A device setting
 * none of them is left out.
 *
 * The worn style's other states come along ({@link wornStates}), so a
 * hover look it gave the block stays.
 *
 * A block's own value beats a class's at its device and every narrower one
 * (`order`: the devices widest first), so where the block sets a property,
 * the worn style's value for it there and below is dropped: the made style
 * then draws what the block drew at every width. A device the order doesn't
 * name (a container size) is reached by the block's base value and its own.
 */
export function blockTextLook(
  own: NodeStyles | undefined,
  worn: NodeStyles | undefined,
  order: readonly string[] = [BASE_BREAKPOINT]
): NodeStyles {
  const devices = [
    ...new Set([
      ...Object.keys(worn?.base ?? {}),
      ...Object.keys(own?.base ?? {}),
    ]),
  ];
  const base: Record<string, Record<string, unknown>> = {};
  for (const device of devices) {
    const fromWorn = withoutBeaten(valuesAt(worn, device), device, own, order);
    const merged = { ...fromWorn, ...valuesAt(own, device) };
    const kept = Object.fromEntries(
      [...TEXT_STYLE_PROPERTIES]
        .filter(property => property in merged)
        .map(property => [property, merged[property]])
    );
    if (Object.keys(kept).length > 0) base[device] = kept;
  }
  return { base, ...wornStates(own, worn, order) } as NodeStyles;
}

/**
 * The worn style's text look in its other states (hover, focus…), less
 * what the block's own values at rest reach: a block's own value at rest
 * outranks a class's in every state wherever it applies
 * ({@link withoutBeaten}), so those never showed; elsewhere they did.
 */
function wornStates(
  own: NodeStyles | undefined,
  worn: NodeStyles | undefined,
  order: readonly string[]
): Record<string, Record<string, Record<string, unknown>>> {
  const states: Record<string, Record<string, Record<string, unknown>>> = {};
  for (const [state, devices] of Object.entries(worn ?? {})) {
    if (state === "base") continue;
    const kept = wornStateDevices(devices, own, order);
    if (Object.keys(kept).length > 0) states[state] = kept;
  }
  return states;
}

/** One worn state's text look per device, less what the block's own reach. */
function wornStateDevices(
  devices: Readonly<Record<string, unknown>> | undefined,
  own: NodeStyles | undefined,
  order: readonly string[]
): Record<string, Record<string, unknown>> {
  const kept: Record<string, Record<string, unknown>> = {};
  for (const [device, values] of Object.entries(devices ?? {})) {
    const text = Object.fromEntries(
      Object.entries((values ?? {}) as Record<string, unknown>).filter(
        ([property]) => TEXT_STYLE_PROPERTIES.has(property)
      )
    );
    const left = withoutBeaten(text, device, own, order);
    if (Object.keys(left).length > 0) kept[device] = left;
  }
  return kept;
}

/**
 * A worn style's values at one device less those a block's own value beats
 * there: one the block sets at this device or at a wider one in `order`.
 */
function withoutBeaten(
  values: Readonly<Record<string, unknown>>,
  device: string,
  own: NodeStyles | undefined,
  order: readonly string[]
): Record<string, unknown> {
  const at = order.indexOf(device);
  // The base reaches every width and every container size; another device
  // the order names reaches itself and the narrower ones.
  const reaching =
    at === -1 ? [BASE_BREAKPOINT, device] : order.slice(0, at + 1);
  const beaten = new Set(
    reaching.flatMap(each => Object.keys(valuesAt(own, each)))
  );
  return Object.fromEntries(
    Object.entries(values).filter(([property]) => !beaten.has(property))
  );
}

/** The first of "<block> text", "<block> text 2"… no text style is named. */
function nameForBlock(
  library: readonly NamedClass[],
  blockTitle: string
): string | undefined {
  const first = TEXT_STYLE_FROM_BLOCK_WORDS.nameFor(blockTitle);
  for (let count = 1; count <= 99; count += 1) {
    const candidate = count === 1 ? first : `${first} ${String(count)}`;
    if (nameRefusal(library, candidate, undefined) === undefined) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * A new text style holding a block's text look ({@link blockTextLook}),
 * named for the block ("Heading text"), last in the library.
 */
export function textStyleFromBlockPlan(
  library: readonly NamedClass[],
  blockTitle: string,
  look: NodeStyles,
  mintId: () => string = newId,
  /** The sizes the look's fluid sizes were made from, kept with them. */
  fluidSizes?: NamedClass["fluidSizes"]
): TextStylePlanResult {
  const label = nameForBlock(library, blockTitle);
  if (label === undefined) {
    return { ok: false, reason: TEXT_STYLE_FROM_BLOCK_WORDS.noName };
  }
  const made = madeTextStyle(library, label, look, mintId);
  const entry = fluidSizes === undefined ? made : { ...made, fluidSizes };
  return { ok: true, classes: [...library, entry], id: entry.id };
}

/**
 * The worn style's fluid sizes for each device whose size the look keeps
 * as the style made it, so the made style's follow a change of the site's
 * fluid range as the worn one's do; `undefined` for none.
 */
export function fluidSizesKept(
  worn: NamedClass | undefined,
  look: NodeStyles
): NamedClass["fluidSizes"] {
  const sizes = worn?.fluidSizes;
  if (sizes === undefined) return undefined;
  const kept = Object.entries(sizes).filter(
    ([device]) =>
      valuesAt(look, device).fontSize !== undefined &&
      valuesAt(look, device).fontSize ===
        valuesAt(worn?.styles, device).fontSize
  );
  return kept.length === 0 ? undefined : Object.fromEntries(kept);
}

/**
 * A copy of a text style: its parts and the sizes a fluid size was made
 * from (each only while it still makes its size across `range`), under the
 * next free "copy" name, and unlocked, since a lock is the original's.
 */
export function duplicateTextStylePlan(
  library: readonly NamedClass[],
  id: string,
  mintId: () => string = newId,
  /** The site's fluid range now, or `undefined` where it is not known. */
  range?: FluidRangeWidths
): TextStylePlanResult {
  const source = textStyleOf(library, id);
  if (source === undefined) return { ok: false, reason: GONE };
  const label = copyName(library, sharedStyleName(source));
  if (label === undefined) {
    return {
      ok: false,
      reason: `There are as many copies of “${sharedStyleName(source)}” as a name can count. Rename one first.`,
    };
  }
  const made = madeTextStyle(library, label, source.styles, mintId);
  // The sizes its fluid sizes were made from go with them, so the copy's
  // follow a change of the site's fluid range as the original's do.
  const fluidSizes = fluidSizesStillMaking(source, range);
  const entry = fluidSizes === undefined ? made : { ...made, fluidSizes };
  return { ok: true, classes: [...library, entry], id: entry.id };
}

/**
 * A text style's fluid sizes for each device whose size they still make
 * across `range`, or `undefined` for none. A size typed since, or made across
 * another range, is the author's: sizes copied beside it would be taken for
 * the ones it was made from, and the copy's size made again from them.
 * Nothing is copied where the range is not known.
 */
function fluidSizesStillMaking(
  source: NamedClass,
  range: FluidRangeWidths | undefined
): NamedClass["fluidSizes"] {
  const sizes = source.fluidSizes;
  if (sizes === undefined || range === undefined) return undefined;
  const atRest = source.styles.base ?? {};
  const kept = Object.entries(sizes).filter(
    ([device, made]) => atRest[device]?.fontSize === fluidValue(made, range)
  );
  return kept.length === 0 ? undefined : Object.fromEntries(kept);
}

/**
 * A text style an action may change, or why not: it is gone, or locked, said
 * with the action's own words after "<name> is locked".
 */
function unlockedTextStyle(
  library: readonly NamedClass[],
  id: string,
  whenLocked: string
): { readonly source: NamedClass } | { readonly reason: string } {
  const source = textStyleOf(library, id);
  if (source === undefined) return { reason: GONE };
  return source.locked === true
    ? { reason: `${sharedStyleName(source)} is locked${whenLocked}` }
    : { source };
}

/**
 * A text style renamed: its name only. Its id and class name stay, so every
 * block and row following it keeps resolving.
 */
export function renameTextStylePlan(
  library: readonly NamedClass[],
  id: string,
  name: string
): TextStylePlanResult {
  // A lock holds a style's name as well as its parts.
  const found = unlockedTextStyle(library, id, ", so it can't be renamed.");
  if ("reason" in found) return { ok: false, reason: found.reason };
  const { source } = found;
  const label = name.trim();
  const refused = nameRefusal(library, label, id);
  if (refused !== undefined) return { ok: false, reason: refused };
  return {
    ok: true,
    classes: library.map(entry =>
      entry === source ? { ...entry, label } : entry
    ),
    id,
  };
}

/**
 * A text style's size on one device made fluid: the value "Fluid…" made, and
 * the two sizes it was made from kept beside the styles, so a change of the
 * site's fluid range makes the size again. One edit, so the two are stored
 * and undone together, and never apart.
 */
export function fluidTextStyleSizePlan(
  library: readonly NamedClass[],
  id: string,
  device: string,
  sizes: FluidSizes,
  value: string
): TextStylePlanResult {
  const found = unlockedTextStyle(library, id, ". Unlock it to change it.");
  if ("reason" in found) return { ok: false, reason: found.reason };
  const { source } = found;
  const atRest = source.styles.base ?? {};
  const styles: NodeStyles = {
    ...source.styles,
    base: { ...atRest, [device]: { ...atRest[device], fontSize: value } },
  };
  const fluidSizes = {
    ...source.fluidSizes,
    [device]: { small: sizes.small, large: sizes.large },
  };
  return {
    ok: true,
    classes: library.map(entry =>
      entry === source ? { ...entry, styles, fluidSizes } : entry
    ),
    id,
  };
}
