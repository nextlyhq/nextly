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
import type { PageStyleChanges } from "../../page-style-question";
import { documentFrom } from "../mount/stored-document";

import type { DesignChangeItem, SettledDesignChanges } from "./design-changes";
import { sharedStylesOnPage, variablesStylesName } from "./used-on-page";

/** The changes a page's Publish names: its styles', and the variables they need. */
export type PageStyleSelection = Pick<PageStyleChanges, "items" | "needs">;

/** Nothing waits on the styles a page draws with. */
const NONE: PageStyleSelection = { items: [], needs: [] };

/**
 * The waiting changes to the shared styles `documents` draw with, with every
 * component they place inlined from `components`, in the list's order, and
 * the waiting changes those styles need to go live with them (`needs`).
 * Nothing is walked while no shared style waits.
 */
export function pageStyleChanges(
  settled: SettledDesignChanges,
  documents: readonly unknown[],
  components: ComponentLookup,
  limits: DocumentLimits
): PageStyleSelection {
  const waiting = new Set(settled.items.map(item => item.key));
  const changed = settled.classes.filter(style =>
    waiting.has(sharedStyleKey(style.id))
  );
  if (changed.length === 0) return NONE;
  const used = sharedStylesOnPage(
    // Read as the editor reads a stored value: one that is not a document
    // draws nothing.
    documents.map(value => ({ document: documentFrom(value), components })),
    limits,
    settled.classes
  );
  const drawn = changed.filter(style => used.has(style.id));
  const keys = new Set(drawn.map(style => sharedStyleKey(style.id)));
  return {
    items: settled.items.filter(item => keys.has(item.key)),
    needs: variablesNeeded(settled, drawn),
  };
}

/**
 * The waiting changes that make the variables `styles` name (each variable
 * those name included) which the live site does not define, in the list's
 * order: without them the server refuses the styles, and no live CSS would
 * define what their blocks draw with. A variable the live site defines,
 * changed or not, is not needed: the styles draw with it as it is live.
 */
function variablesNeeded(
  settled: SettledDesignChanges,
  styles: readonly NamedClass[]
): DesignChangeItem[] {
  const keys = new Set(
    [...variablesStylesName(styles, settled.tokens)]
      .filter(identity => !settled.liveVariables.has(identity))
      .map(variableDesignKey)
  );
  return settled.items.filter(item => keys.has(item.key));
}
