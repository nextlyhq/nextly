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
 * Pure: no React, no request.
 *
 * @module admin/editor/design/page-style-changes
 */
import type { ComponentLookup, DocumentLimits } from "@nextlyhq/blocks-engine";

import { sharedStyleKey } from "../../../site-style-drafts";
import { documentFrom } from "../mount/stored-document";

import type { DesignChangeItem, SettledDesignChanges } from "./design-changes";
import { sharedStylesOnPage } from "./used-on-page";

/**
 * The waiting changes to the shared styles `documents` draw with, with every
 * component they place inlined from `components`, in the list's order.
 * Nothing is walked while no shared style waits.
 */
export function pageStyleChanges(
  settled: SettledDesignChanges,
  documents: readonly unknown[],
  components: ComponentLookup,
  limits: DocumentLimits
): DesignChangeItem[] {
  const waiting = new Set(settled.items.map(item => item.key));
  const anyStyleWaits = settled.classes.some(style =>
    waiting.has(sharedStyleKey(style.id))
  );
  if (!anyStyleWaits) return [];
  const used = sharedStylesOnPage(
    // Read as the editor reads a stored value: one that is not a document
    // draws nothing.
    documents.map(value => ({ document: documentFrom(value), components })),
    limits,
    settled.classes
  );
  const keys = new Set([...used].map(sharedStyleKey));
  return settled.items.filter(item => keys.has(item.key));
}
