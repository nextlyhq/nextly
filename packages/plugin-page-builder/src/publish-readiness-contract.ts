/**
 * What the editor and the server say to each other before a publish: which
 * documents the page needs that are not live, and the request to publish them
 * as the author.
 *
 * Shared by the admin bundle and the routes, so it imports nothing.
 *
 * @module publish-readiness-contract
 */

/** Asks what a publish would leave unpublished. Writes nothing. */
export const PUBLISH_READINESS_ROUTE_PATH = "/publish-readiness";

/** Publishes the documents the author chose, each as the author. */
export const PUBLISH_DEPENDENCIES_ROUTE_PATH = "/publish-dependencies";

/**
 * How many documents one publish request may name. A page that needs more than
 * this many components published is not one an author confirms in a dialog.
 */
export const MAX_PUBLISHED_DEPENDENCIES = 50;

/** What a publish is about to put live, as the editor holds it. */
export interface PublishReadinessRequest {
  /** The document's block documents, as they will be stored. */
  readonly documents: readonly unknown[];
  /** The Layout the page names, when it names one. */
  readonly layout?: string | null;
  /**
   * True for a page that names no Layout and still draws its header and
   * footer: it is drawn inside the site's default Layout, which the server
   * reads, so its header and footer components are asked about.
   */
  readonly siteDefault?: boolean;
}

/**
 * How many blocks fields, and how many languages, one stored request may name:
 * more than any form holds, a field in each row of a long repeater counted
 * once per row, and than any site is translated into, so a request past
 * either is not one an editor makes.
 */
export const MAX_STORED_FIELDS = 500;
export const MAX_STORED_LOCALES = 64;

/**
 * What a publish of chosen stored parts of a document is about to put live:
 * its languages, and its shared fields, as stored, which the server reads
 * rather than the editor sending them. Asked by "Choose what to publish…",
 * which publishes what is stored in each chosen language.
 */
export interface PublishReadinessStoredRequest {
  /** The document whose stored parts go live. */
  readonly stored:
    | { readonly collection: string; readonly id: string }
    | { readonly single: string };
  /**
   * Its blocks fields that keep a value per language, each by its name at
   * top level, its path through named groups (`hero.body`), or its path
   * through a repeater's rows, each row by its index (`sections.2.body`):
   * read in each language going live.
   */
  readonly fields: readonly string[];
  /**
   * Its blocks fields kept once for every language, named as `fields` are:
   * read once, where the shared fields go live.
   */
  readonly sharedFields?: readonly string[];
  /** The languages going live; none where only the shared fields do. */
  readonly locales: readonly string[];
  /** The Layout the page names, when it names one. */
  readonly layout?: string | null;
  /** As {@link PublishReadinessRequest.siteDefault}. */
  readonly siteDefault?: boolean;
}

/** The kinds of document a page depends on. */
export type DependencyKind = "component" | "layout";

/** One document the page needs that is not published. */
export interface UnpublishedDependency {
  readonly kind: DependencyKind;
  /** Its id, or an opaque key when the author may not read it. */
  readonly id: string;
  /** Its title, or `null` when the author may not read it. */
  readonly title: string | null;
  /** Whether this author may publish it: the offer names only these. */
  readonly mayPublish: boolean;
  /**
   * A live component named because only its unpublished changes have a
   * setting the page uses: visitors see it without that setting, and
   * publishing it publishes its other unpublished changes too.
   */
  readonly newSettings?: true;
}

/** The readiness answer. */
export interface PublishReadinessResponse {
  /**
   * In the order they should be published: a component before the components
   * and Layout that place it, so nothing goes live naming one that is not.
   */
  readonly dependencies: readonly UnpublishedDependency[];
  /**
   * How many components the page places that no longer exist. Publishing
   * cannot help those, so they are counted rather than offered.
   */
  readonly missing: number;
  /**
   * For a stored request, the block documents it read for the fields and
   * languages named, as the caller reads them: what "Choose what to
   * publish…" judges the shared styles they draw with by, so it asks about
   * the blocks going live rather than the ones the open form holds. Absent
   * for a request that sent its documents.
   */
  readonly documents?: readonly unknown[];
}

/** The documents the author chose to publish beside the page. */
export interface PublishDependenciesRequest {
  readonly dependencies: readonly {
    readonly kind: DependencyKind;
    readonly id: string;
  }[];
}

/** One document the route did not publish, and why, in the author's words. */
export interface RefusedDependency {
  readonly kind: DependencyKind;
  readonly id: string;
  readonly reason: string;
}

/** What publishing the chosen documents came to. */
export interface PublishDependenciesResult {
  readonly published: readonly { kind: DependencyKind; id: string }[];
  readonly refused: readonly RefusedDependency[];
}
