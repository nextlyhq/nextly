/**
 * Several colours chosen at once on the Colours tab, so they can be moved to
 * a group or removed together: which are chosen, and the one a range starts
 * from. Shift-click chooses a range from that one, Cmd-click (Ctrl-click
 * elsewhere) adds or drops one, and Shift+Up and Shift+Down grow or shrink a
 * range from the keyboard.
 *
 * Editor state only: nothing here is stored or reaches a page. Pure, so the
 * rules are tested apart from the rows that use them.
 *
 * @module colour-selection
 */

/** The colours chosen, by identity, and where a range starts. */
export interface ColourSelection {
  readonly chosen: ReadonlySet<string>;
  /** The colour last clicked or reached alone; a range runs from it. */
  readonly anchor: string | null;
}

/** Nothing chosen. */
export const NO_COLOURS: ColourSelection = { chosen: new Set(), anchor: null };

/** A plain click: nothing chosen, and a range would start from that colour. */
export function startedAt(identity: string): ColourSelection {
  return { chosen: new Set(), anchor: identity };
}

/** Cmd-click or Ctrl-click: that colour added, or dropped where chosen. */
export function toggled(
  selection: ColourSelection,
  identity: string
): ColourSelection {
  const chosen = new Set(selection.chosen);
  if (chosen.has(identity)) chosen.delete(identity);
  else chosen.add(identity);
  return { chosen, anchor: identity };
}

/**
 * Shift-click: every colour listed from the anchor to this one, both
 * included, whichever comes first. With no anchor listed, this one alone,
 * and the range starts from it.
 */
export function ranged(
  selection: ColourSelection,
  identity: string,
  listed: readonly string[]
): ColourSelection {
  const to = listed.indexOf(identity);
  if (to === -1) return selection;
  const from =
    selection.anchor === null ? -1 : listed.indexOf(selection.anchor);
  if (from === -1) {
    return { chosen: new Set([identity]), anchor: identity };
  }
  const [start, end] = from <= to ? [from, to] : [to, from];
  return {
    chosen: new Set(listed.slice(start, end + 1)),
    anchor: selection.anchor,
  };
}

/**
 * Shift+Up (-1) or Shift+Down (1) from the focused colour: the range from
 * the anchor, or from the focused colour where nothing is chosen yet, to
 * the colour above or below. Hands back that colour, which takes the focus;
 * at either end of the list nothing moves.
 */
export function extended(
  selection: ColourSelection,
  focused: string,
  by: -1 | 1,
  listed: readonly string[]
): { selection: ColourSelection; focus: string } {
  const at = listed.indexOf(focused);
  const next = listed[at + by];
  if (at === -1 || next === undefined) return { selection, focus: focused };
  const anchor =
    selection.chosen.size === 0 ||
    selection.anchor === null ||
    !listed.includes(selection.anchor)
      ? focused
      : selection.anchor;
  return {
    selection: ranged({ ...selection, anchor }, next, listed),
    focus: next,
  };
}

/**
 * The selection without the colours the site no longer has: one removed, or
 * renamed to a new identity, is no longer chosen.
 */
export function pruned(
  selection: ColourSelection,
  present: ReadonlySet<string>
): ColourSelection {
  const chosen = [...selection.chosen].filter(id => present.has(id));
  const anchor =
    selection.anchor !== null && present.has(selection.anchor)
      ? selection.anchor
      : null;
  if (chosen.length === selection.chosen.size && anchor === selection.anchor) {
    return selection;
  }
  return { chosen: new Set(chosen), anchor };
}

/** The chosen colours in the order the site lists them. */
export function inOrder(
  selection: ColourSelection,
  order: readonly string[]
): string[] {
  return order.filter(id => selection.chosen.has(id));
}

/** Whether the bar shows: two or more colours chosen. */
export function showsBar(selection: ColourSelection): boolean {
  return selection.chosen.size >= 2;
}
