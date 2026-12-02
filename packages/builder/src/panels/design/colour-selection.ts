/**
 * Several colours chosen at once on the Colours tab, so they can be moved to
 * a group or removed together: which are chosen, and the one a range starts
 * from. Shift-click chooses a range from that one, Cmd-click (Ctrl-click
 * elsewhere) adds or drops one, and Shift+Up and Shift+Down grow or shrink a
 * range from the keyboard.
 *
 * Editor state only: nothing here is stored or reaches a page. The rules are
 * pure, so they are tested apart from the rows that use them; the rows reach
 * the selection through {@link ColourChoiceContext}, which the Colours tab
 * provides where the author may change Design, and nowhere else.
 *
 * @module colour-selection
 */
import * as React from "react";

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

/** The selection the Colours tab holds, and its one way to change it. */
export interface ColourChoice {
  readonly selection: ColourSelection;
  readonly choose: (next: ColourSelection) => void;
}

/** Absent where colours cannot be chosen: read-only, or no Colours tab. */
export const ColourChoiceContext: React.Context<ColourChoice | undefined> =
  React.createContext<ColourChoice | undefined>(undefined);

/** What marks a colour row as one that can be chosen, with its identity. */
export const CHOOSABLE_ROW = "data-colour-identity";

/**
 * The colours listed, by identity, in the order they are drawn: the rows of
 * every open group around this one. A folded group's rows are not drawn, so
 * a range never reaches into it.
 */
function listedAround(row: Element): string[] {
  const list = row.closest(".nx-vars") ?? row.ownerDocument;
  return [...list.querySelectorAll(`[${CHOOSABLE_ROW}]`)].flatMap(each => {
    const identity = each.getAttribute(CHOOSABLE_ROW);
    return identity === null ? [] : [identity];
  });
}

/** Cmd-click on a Mac, Ctrl-click elsewhere: one more, or one fewer. */
function addsOne(event: React.MouseEvent): boolean {
  return event.metaKey || event.ctrlKey;
}

/**
 * A colour row's part in the selection: whether it is chosen, its click,
 * and its keys. A plain click opens the row's editor as always and starts a
 * range there; Shift-click and Cmd- or Ctrl-click choose instead of opening.
 * Shift+Up and Shift+Down grow or shrink the range and move the focus, and
 * Escape lets the selection go. Nothing for a row that is not a colour or
 * cannot change.
 */
export function useColourRowChoice(
  row: { readonly identity: string; readonly kind: string },
  changing: boolean
): {
  readonly chosen: boolean;
  /** The attribute a choosable row carries; none for any other. */
  readonly mark: Record<string, string>;
  readonly onClick:
    | ((event: React.MouseEvent<HTMLElement>) => void)
    | undefined;
  /** Handles the key, and says so, or leaves it to the row's other keys. */
  readonly onKey: (event: React.KeyboardEvent<HTMLElement>) => boolean;
} {
  const choice = React.useContext(ColourChoiceContext);
  const { identity } = row;
  if (choice === undefined || !changing || row.kind !== "color") {
    return { chosen: false, mark: {}, onClick: undefined, onKey: () => false };
  }
  const { selection, choose } = choice;
  return {
    chosen: selection.chosen.has(identity),
    mark: { [CHOOSABLE_ROW]: identity },
    onClick: event => {
      if (event.shiftKey || addsOne(event)) {
        // Choosing, not opening: the row's editor stays shut.
        event.preventDefault();
        choose(
          event.shiftKey
            ? ranged(selection, identity, listedAround(event.currentTarget))
            : toggled(selection, identity)
        );
        return;
      }
      choose(startedAt(identity));
    },
    onKey: event => {
      if (event.key === "Escape" && selection.chosen.size > 0) {
        event.preventDefault();
        choose(NO_COLOURS);
        return true;
      }
      const by =
        event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
      if (by === 0 || !event.shiftKey || event.altKey) return false;
      event.preventDefault();
      const target = event.currentTarget;
      const next = extended(selection, identity, by, listedAround(target));
      choose(next.selection);
      target
        .closest(".nx-vars")
        ?.querySelector<HTMLElement>(
          `[${CHOOSABLE_ROW}="${CSS.escape(next.focus)}"]`
        )
        ?.focus();
      return true;
    },
  };
}
