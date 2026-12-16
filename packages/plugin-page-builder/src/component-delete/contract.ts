/**
 * What the delete dialog and the component delete routes say to each other.
 *
 * Isomorphic: the dialog imports it, so it carries types and constants only.
 *
 * A component is deleted only while nothing uses it. A use is a document
 * holding a copy of it (a page, a Single, another component, a section), a
 * page that chose it as its own header or footer, the site using it as its
 * default header or footer, or a Layout naming it. While any is found, the
 * delete is refused and the answer says where. No document is ever changed.
 *
 * ## The calls
 *
 * - `POST /components/:id/delete` with `{ "dryRun": true }`: whether it is
 *   used, and where, changing nothing. One call judges one slice of the
 *   site's documents; while `plan.complete` is false, call again with
 *   `{ "dryRun": true, "after": plan.next }` for the next slice. Each call
 *   answers its own slice's documents, so the dialog adds them up.
 * - `POST /components/:id/delete` with `{}`: start the delete, or carry the
 *   caller's own on by one step. The dialog calls it again while the status
 *   is `preflight`. The steps judge every document again, under the fence,
 *   before the component is deleted.
 * - `GET /components/:id/delete`: the open delete's state, changing nothing.
 *
 * ## The statuses, and the dialog state each one is
 *
 * - `none`: nothing uses it, so it can be deleted. Only ever answered once
 *   the plan is complete.
 * - `used`: it is used, so it is not deleted; `plan.using` names where.
 *   Answered as soon as a slice finds a use, complete or not, since reading
 *   more cannot undo it.
 * - `counting`: the slices so far found no use, and the plan is not complete
 *   yet ("Counting…"); ask for the next slice.
 * - `refused`: a Layout uses it (`layouts`), the site uses it as its default
 *   header or footer, or whether a document uses it can't be told (`left`).
 *   Nothing changed.
 * - `preflight`: the delete is under way, checking every document again
 *   under the fence (`run.yours` false: it is somebody else's). It may take
 *   several calls on a large site.
 * - `done`: the component was deleted.
 * - `idle`: no delete is open (GET only).
 *
 * A caller who may not delete THIS component (judged by core's own delete
 * gate for it, a rule over the row included) is answered with
 * `mayDelete: false` on a dry run, and refused (403) when starting or
 * carrying a delete on; a delete they had open is stopped.
 *
 * @module component-delete/contract
 * @experimental Settles when the delete dialog ships.
 */

/** Where the routes answer, under the plugin's namespace. */
export const COMPONENT_DELETE_ROUTE_PATH = "/components/:id/delete";

/**
 * Why starting or stepping a delete is refused with 409 while somebody else's
 * delete of the component is open: the code of the refusal's one issue, at
 * `error.data.errors[0].code`, so a client matches on it rather than on the
 * message's words.
 */
export const DELETE_BUSY_REASON = "someone-else-deleting";

/** The status a call answers with. */
export type ComponentDeleteStatus =
  | "none"
  | "used"
  | "refused"
  | "preflight"
  | "done"
  | "idle"
  | "counting";

/** One document named to the caller: one they may read. */
export interface NamedDocument {
  /** A collection entry, or a Single. */
  readonly kind: "collection" | "single";
  /** The collection's or the Single's slug. */
  readonly slug: string;
  /** The entry's id; absent for a Single. */
  readonly id?: string;
  /** What the document is called, as the caller reads it. */
  readonly title: string;
}

/**
 * Documents, as the caller may see them: the ones they may read are named,
 * the rest only counted.
 */
export interface DocumentList {
  readonly named: readonly NamedDocument[];
  /** How many the caller may not read, so are not named. */
  readonly unreadable: number;
  /** How many more there are than the list names. */
  readonly more: number;
}

/**
 * Why a document stops the delete, other than by using the component:
 *
 * - `unreadable`: it couldn't be read to the end, so whether it uses the
 *   component can't be told, and doubt counts as use;
 * - `site-default`: the site's settings name the component as the default
 *   header or footer.
 */
export type LeftDocumentReason = "unreadable" | "site-default";

/** One document that stops the delete, with why, in words an author can act on. */
export interface LeftDocument {
  /** The document, when the caller may read it; `null` otherwise. */
  readonly document: NamedDocument | null;
  readonly reason: LeftDocumentReason;
  readonly words: string;
}

/**
 * Where it is used, as the dry run judges it: over one slice of the site's
 * documents, the whole of them when `complete`.
 */
export interface DeletePlan {
  /** Whether this slice reached the last document. */
  readonly complete: boolean;
  /**
   * Where the next slice starts, to send back as `after`; `null` once
   * complete. Opaque.
   */
  readonly next: string | null;
  /**
   * The documents that use it: each holding a copy (in its live row or in
   * unpublished changes), and each page that chose it as its own header or
   * footer.
   */
  readonly using: DocumentList;
}

/**
 * How many pages the component reaches: the pages placing it, directly or
 * inside another component, and the pages drawing it as their header or
 * footer, those following the site's default included. The same count the
 * component lists show as "Used on".
 */
export interface PageReach {
  readonly count: number;
  /** False when the count is a floor ("at least"). */
  readonly complete: boolean;
}

/** What every call answers, inside the mutation envelope's `item`. */
export interface ComponentDeleteResult {
  readonly componentId: string;
  readonly status: ComponentDeleteStatus;
  /** Whether the caller holds the right to delete components. */
  readonly mayDelete: boolean;
  /**
   * The delete open on the component, or `null`: which step it is at, and
   * whether the caller started it (only they can carry it on).
   */
  readonly run: { readonly yours: boolean; readonly step: string } | null;
  /** On a dry run, and on a step the check stopped. */
  readonly plan?: DeletePlan;
  /**
   * How many pages it reaches, where the host can count them: on the first
   * slice of a dry run, and on a step the check stopped.
   */
  readonly pages?: PageReach;
  /** The Layouts that use it, by the titles the caller may read. */
  readonly layouts?: DocumentList;
  /**
   * The documents that stop it other than by using it: at most 50 of them,
   * the rest counted in `leftMore`.
   */
  readonly left?: readonly LeftDocument[];
  /** How many more documents stop it than `left` lists. */
  readonly leftMore?: number;
}
