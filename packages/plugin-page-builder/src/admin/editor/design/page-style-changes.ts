/**
 * The design changes waiting on the shared styles a page draws with: what
 * the page's Publish names, and offers to publish with the page.
 *
 * A shared style's design changes reach visitors only once they are
 * published, so a page published alone draws its blocks with the styles as
 * they were published: a style made since is not there at all, and its
 * blocks go live unstyled. Which styles a page draws with is read by the
 * walk the Design panel's "Used on this page" makes (`sharedStylesOnPage`),
 * over the same fresh read that says which changes wait, so the page, the
 * list and the canvas agree on what a use is.
 *
 * A changed style naming a variable made since the site last published
 * needs that variable's change too: the server refuses to put a style live
 * naming a variable the live site does not define. So those changes are
 * named with the styles (`needs`) and go with them, read by the same
 * reading "Used on this page" makes of a style's variables
 * (`variablesStylesName`).
 *
 * A changed style that is now its block type's default ★ needs the change
 * taking ★ from the type's live default too: the server refuses a block type
 * two (`secondStarIssues`), and a block wearing none of the type's styles
 * draws with the new one, so the old one's change is not one the page draws
 * with. That change is named in `needs` too, read by the Single's own reading
 * of the mark (`starredBlockType`) over the live site's styles.
 *
 * Pure: no React, no request.
 *
 * @module admin/editor/design/page-style-changes
 */
import type {
  ComponentLookup,
  DocumentLimits,
  NamedClass,
} from "@nextlyhq/blocks-engine";

import { sharedStyleKey, variableDesignKey } from "../../../site-style-drafts";
import { starredBlockType } from "../../../site-style-record";
import type {
  NeededDesignChange,
  PageStyleChanges,
} from "../../page-style-question";
import { documentFrom } from "../mount/stored-document";

import type { SettledDesignChanges } from "./design-changes";
import { sharedStylesOnPage, variablesStylesName } from "./used-on-page";

/** The changes a page's Publish names: its styles', and the changes they need. */
export type PageStyleSelection = Pick<PageStyleChanges, "items" | "needs">;

/** Nothing waits on the styles a page draws with. */
const NONE: PageStyleSelection = { items: [], needs: [] };

/** The site's shared styles with a design change waiting. */
export function changedStyles(
  settled: SettledDesignChanges
): readonly NamedClass[] {
  const waiting = new Set(settled.items.map(item => item.key));
  return settled.classes.filter(style => waiting.has(sharedStyleKey(style.id)));
}

/**
 * The waiting changes to the shared styles `documents` draw with, with every
 * component they place inlined from `components`, in the list's order, and
 * the waiting changes those styles need to go live with them (`needs`): the
 * changes taking ★ from the live defaults they take it over from, and the
 * new variables both name. Nothing is walked while no shared style waits.
 */
export function pageStyleChanges(
  settled: SettledDesignChanges,
  documents: readonly unknown[],
  components: ComponentLookup,
  limits: DocumentLimits
): PageStyleSelection {
  const changed = changedStyles(settled);
  if (changed.length === 0) return NONE;
  const used = sharedStylesOnPage(
    // Read as the editor reads a stored value: one that is not a document
    // draws nothing.
    documents.map(value => ({ document: documentFrom(value), components })),
    limits,
    settled.classes,
    // The rows live now: a row's own waiting change is the site-wide question's.
    settled.liveSiteText
  );
  const drawn = changed.filter(style => used.has(style.id));
  const keys = new Set(drawn.map(style => sharedStyleKey(style.id)));
  const replaced = liveDefaultsReplaced(settled, drawn);
  // What goes live with the styles goes with every variable it names too:
  // an old default's change may name a new variable as well.
  const going = [...drawn, ...changed.filter(style => replaced.has(style.id))];
  const because = new Map<string, NeededDesignChange["because"]>();
  for (const id of replaced) because.set(sharedStyleKey(id), "starred");
  for (const key of variablesNeeded(settled, going)) {
    because.set(key, "variable");
  }
  return {
    items: settled.items.filter(item => keys.has(item.key)),
    // In the list's order, each with why it goes; a waiting change only.
    needs: settled.items.flatMap(item => {
      const reason = because.get(item.key);
      return reason === undefined ? [] : [{ ...item, because: reason }];
    }),
  };
}

/**
 * The ids of the live styles that `styles` take the default ★ over from:
 * each the live default of a block type one of `styles` is the default of
 * in the edited site, read as the Single counts the mark
 * (`starredBlockType`). Published without its own change, which takes its ★
 * away, it would stay the default beside the new one, which the server
 * refuses. A style is never its own: one keeping ★ takes it from no one.
 *
 * One step is enough: a block style keeps its block type, and the edited
 * site gives that type one default, one of `styles`; so a style whose change
 * goes with them is no default there, and takes ★ from no live style in turn.
 */
function liveDefaultsReplaced(
  settled: SettledDesignChanges,
  styles: readonly NamedClass[]
): Set<string> {
  const types = new Set(styles.flatMap(style => starredBlockType(style) ?? []));
  const ids = new Set(styles.map(style => style.id));
  const taken = new Set<string>();
  if (types.size === 0) return taken;
  for (const live of settled.liveClasses) {
    const type = starredBlockType(live);
    if (type !== undefined && types.has(type) && !ids.has(live.id)) {
      taken.add(live.id);
    }
  }
  return taken;
}

/**
 * The keys of the variables `styles` name (each variable those name
 * included) which the live site does not define: without their changes the
 * server refuses the styles, and no live CSS would define what their blocks
 * draw with. A variable the live site defines, changed or not, is not
 * needed: the styles draw with it as it is live. Only a key with a waiting
 * change is named by the caller, which reads them against the list.
 */
function variablesNeeded(
  settled: SettledDesignChanges,
  styles: readonly NamedClass[]
): string[] {
  return [...variablesStylesName(styles, settled.tokens)]
    .filter(identity => !settled.liveVariables.has(identity))
    .map(variableDesignKey);
}
