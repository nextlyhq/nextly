/**
 * The kind of change each held control makes, as the server's classifier
 * (`pageEditKinds`) reads a change to what the control writes. One table,
 * read by every control a role holds and by the test that asks the
 * classifier of each, so a control can never be held for a kind its change
 * is not, nor left enabled for one it is.
 *
 * @module rights/held-kinds
 */
import type { PageEditKind } from "@nextlyhq/blocks-engine";

/** The held controls, by what each writes, each a kind the classifier answers. */
export interface HeldKinds {
  readonly contentProps: Extract<PageEditKind, "content">;
  readonly advancedProps: Extract<PageEditKind, "content">;
  readonly neverQuote: Extract<PageEditKind, "content">;
  readonly html: Extract<PageEditKind, "code">;
  readonly hideOn: Extract<PageEditKind, "layout">;
  readonly searchSettings: Extract<PageEditKind, "content">;
}

/** What each held control writes, by the kind of change the server reads it as. */
export const HELD_KINDS: HeldKinds = {
  /** A block's props on its Content tab, and its own inspector's. */
  contentProps: "content",
  /** A block's own props on its Advanced tab. */
  advancedProps: "content",
  /** Whether search engines may quote the block (`nosnippet`). */
  neverQuote: "content",
  /** The block's HTML id, its own classes and its attributes. */
  html: "code",
  /** The devices the block is hidden on (`visibility.devices`). */
  hideOn: "layout",
  /** The page's search settings (`settings.seo`). */
  searchSettings: "content",
};
