/**
 * Publishing or unpublishing the parts of a document a person chooses: some of its languages,
 * and separately its shared fields. The shapes the publish and unpublish routes of an entry and a
 * Single take and answer with, shared by both clients.
 *
 * @experimental Until publishing per language is complete.
 *
 * @module services/publishParts
 */

import {
  everyLanguageBody,
  type EveryLanguageVersion,
} from "@admin/lib/document-version";

/** Which way the parts move. */
export type PublishPartsDirection = "publish" | "unpublish";

/** What a publish does, or would do, to one chosen language. */
export type PublishLanguageOutcome =
  | { locale: string; outcome: "goes-live-with-pending-change" }
  | { locale: string; outcome: "stays-published" }
  | { locale: string; outcome: "goes-live" }
  | { locale: string; outcome: "shows-fallback"; fallback: string | null }
  | {
      locale: string;
      outcome: "out-of-date";
      /** The shared fields it is behind on that the caller may read. */
      fields: string[];
      /** How many more it is behind on that the caller may not read. */
      hiddenCount?: number;
    };

/** What an unpublish does, or would do, to one chosen language. */
export type UnpublishLanguageOutcome = {
  locale: string;
  outcome: "taken-down" | "stays-unpublished";
};

/** What a publish or an unpublish does, or would do, to one chosen language. */
export type PartsLanguageOutcome =
  | PublishLanguageOutcome
  | UnpublishLanguageOutcome;

/**
 * A mark of each language a description describes, and of the shared fields: equal in two
 * descriptions where nothing of that part was saved between them. A language it does not describe
 * has none.
 */
export interface PartMarks {
  languages: Readonly<Record<string, string>>;
  shared: string;
}

/** What a request did, or would do, to each part it chose. */
export interface PublishPartsResult {
  id: string;
  languages: PartsLanguageOutcome[];
  shared: {
    /** Whether the shared fields' published state changes. */
    changes: boolean;
    /** Whether the shared fields were added to the request: the document's first publish. */
    added: boolean;
  };
  /** In a description, the version it was made from, which a move of the same parts sends. */
  _rev?: string;
  /** In a description, what says which part changed since. */
  marks?: PartMarks;
  /**
   * In a description of publishing a document that is not translated: whether saved changes go
   * live, and the other languages whose saved text stays waiting.
   */
  waiting?: { goesLive: boolean; stays: string[] };
}

/** What a description was made from: what a move past the review is made from too. */
export type PartsDescribedFrom = Pick<
  PublishPartsResult,
  "_rev" | "marks" | "waiting"
>;

/** The parts chosen, and how the request is made. */
export interface PublishPartsChoice {
  /** The languages chosen, or `"all"` for every language and the shared fields. */
  locales: readonly string[] | "all";
  /** Whether the shared fields are chosen. */
  shared?: boolean;
  /** The language on screen, for a document that is not translated: the one it is published in. */
  locale?: string;
  /** Say what the request would do, and change nothing. */
  describe?: boolean;
  /** The version the request is made from, or the overwrite choice. */
  version?: EveryLanguageVersion;
  /** Publish without review, with the person's reason, where a workflow governs the document. */
  withoutReview?: { reason: string };
}

/** The body the routes take for `choice`. */
export function publishPartsBody(
  choice: PublishPartsChoice
): Record<string, unknown> {
  return {
    locales: choice.locales === "all" ? "all" : [...choice.locales],
    ...(choice.shared === undefined ? {} : { shared: choice.shared }),
    ...(choice.locale === undefined ? {} : { locale: choice.locale }),
    ...(choice.describe === true ? { describe: true } : {}),
    ...(choice.withoutReview === undefined
      ? {}
      : { withoutReview: choice.withoutReview }),
    ...everyLanguageBody(choice.version),
  };
}
