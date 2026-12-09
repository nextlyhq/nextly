/**
 * What accepting a suggestion adds to the save that writes it: where the text came from. The
 * suggestion is taken out in the save's own transaction by the save's `onWritten`. Stated by
 * server code alone; no body names one.
 *
 * Types only, so the write paths and the operation that calls them do not import each other.
 *
 * @experimental
 *
 * @module domains/i18n/pipeline/acceptance
 */

import type { SuggestionClaim } from "../provenance/provenance-claims";

/** One accepted suggestion, as the save that writes it is told. */
export interface SuggestionAcceptance {
  /** Where the text the save writes came from, by its path: a top-level field's is its name. */
  claims: Readonly<Record<string, SuggestionClaim>>;
}
