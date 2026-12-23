/**
 * What the template actions route takes and answers, with no runtime imports,
 * so a client, the service and the route share one description of it.
 *
 * A request is one action and, optionally, `dryRun`. A dry run makes the
 * action's write as the caller, inside a transaction it rolls back, and
 * answers what the site would say: `refusals` holds the site's own words when
 * it would refuse, and is empty when it would accept. An apply that the site
 * refuses writes nothing and answers the refusal as an error.
 *
 * @experimental Settles when collection templates ship.
 * @module templates/template-actions-contract
 */
import type { TemplateAction, TemplateStart } from "@nextlyhq/builder/ops";
import type { PaginationMeta } from "@nextlyhq/plugin-sdk";

import type { ActionBy } from "../component-actions-contract";

export type { TemplateAction, TemplateStart };

/**
 * One part of the Article start a collection's field fills: its title, its
 * first image, its first date, and its body.
 */
export type ArticlePart = "title" | "image" | "date" | "body";

/** Where the template actions are served, under the plugin's route prefix. */
export const TEMPLATE_ACTIONS_ROUTE_PATH = "/templates/actions";

/** Where the admin asks whether this caller may change template addresses. */
export const TEMPLATE_ROUTING_ROUTE_PATH = "/templates/routing";

/** What the routing route answers. */
export interface TemplateRoutingAccess {
  /** Whether the caller holds `manage-template-routing`. */
  readonly mayManageRouting: boolean;
}

/**
 * Where the template form asks whether a saved template may be pointed at
 * another collection: `GET /templates/collection-retarget?template=<id>`.
 */
export const TEMPLATE_COLLECTION_RETARGET_ROUTE_PATH =
  "/templates/collection-retarget";

/**
 * What the template guard's rule says of pointing a saved template at
 * another collection: allowed; refused while the collection it draws still
 * exists; or refused until the address it stores is removed.
 */
export type TemplateRetargetVerdict =
  | "allowed"
  | "collection-exists"
  | "address-blocks";

/** What the retarget question answers, from the template as stored. */
export type TemplateCollectionRetarget =
  | { readonly retarget: "allowed" | "collection-exists" }
  | {
      readonly retarget: "address-blocks";
      /**
       * Whether the caller may clear that address, which needs
       * `manage-template-routing`, as the address field's own rule says.
       */
      readonly mayClearAddress: boolean;
    };

/** The retarget question's path for one template, by its id. */
export function templateCollectionRetargetPath(template: string): string {
  return `${TEMPLATE_COLLECTION_RETARGET_ROUTE_PATH}?template=${encodeURIComponent(template)}`;
}

/**
 * Where the template form lists the collections a template may draw:
 * `GET /templates/collection-choices`.
 */
export const TEMPLATE_COLLECTION_CHOICES_ROUTE_PATH =
  "/templates/collection-choices";

/** One collection a template may draw, by slug and by name. */
export interface TemplateCollectionChoice {
  readonly slug: string;
  /** Its plural name where it has one, else its name, else its slug. */
  readonly label: string;
  /**
   * What one of its entries is called, else its slug: the words that name
   * one entry, "Design how each event looks".
   */
  readonly singular: string;
}

/**
 * What the choices route answers: the canonical list envelope, every
 * collection on one page, ordered by name and then slug.
 */
export interface TemplateCollectionChoicesResponse {
  readonly items: readonly TemplateCollectionChoice[];
  readonly meta: PaginationMeta;
}

/** One template action request. */
export interface TemplateActionRequest {
  readonly action: TemplateAction;
  readonly dryRun?: boolean;
}

/** A template as an answer shows it. */
export interface TemplateSummary {
  /** Absent from a dry run's create, which stores nothing. */
  readonly id?: string;
  readonly title: string;
  /** The collection whose entries it draws, or whose entry it serves. */
  readonly collection: string;
  /** For an entry's own design, the id of the entry it serves. */
  readonly entry?: string;
  readonly status: "draft" | "published";
  /**
   * The address its collection's entries are served at, as the template
   * stores it, or null for none. Absent where the action does not set one.
   */
  readonly address?: string | null;
  /**
   * True for an alternate: one of its collection's further named templates,
   * which an entry may pick instead of the default.
   */
  readonly alternate?: true;
}

/**
 * What publishing a collection's template reaches, as its dry run found it,
 * counting only the entries the caller may read.
 */
export interface TemplatePublishReach {
  /** Whether the template has never been published before. */
  readonly first: boolean;
  /**
   * On a first publish, the published entries the publish gives a page at
   * the collection's address; on a later one, the entries the template draws
   * (every entry without a published own design of its own), drafts included.
   */
  readonly entries: number;
  /** Where the collection's entries are served, or null for nowhere yet. */
  readonly address: string | null;
  /**
   * The address the template itself stores, as the publish leaves it, or
   * null for none: what a form holding an unsaved address is compared with.
   */
  readonly storedAddress: string | null;
  /** Whether the caller may set that address. */
  readonly mayManageRouting: boolean;
  /** What one entry is called, and many: "Post", "Posts". */
  readonly singular: string;
  readonly plural: string;
  /** On a first publish, one entry given a page and where: the example line. */
  readonly example?: { readonly title: string; readonly path: string };
}

/** What a template action answers. */
export interface TemplateActionResult {
  readonly dryRun: boolean;
  readonly kind: TemplateAction["kind"];
  /** The template as the write stored it, or would have. */
  readonly template?: TemplateSummary;
  /** Why the site would refuse the action, in its own words; empty when it would not. */
  readonly refusals: readonly string[];
  /**
   * For a `create-template`: what the template starts, or would start, from:
   * as asked, else Article where the collection has a title field, else
   * Blank. A dry run answers it, so a client offers the same default.
   */
  readonly start?: TemplateStart;
  /**
   * For a `create-template`: the parts the collection's Article start
   * connects to its fields, in the order the dialog names them, whichever
   * start is asked. A part whose field the collection lacks is left out.
   */
  readonly connects?: readonly ArticlePart[];
  /**
   * For a dry run of `publish-template` on a collection's template: what the
   * publish reaches, from the same write, so the number the author is asked
   * about is the number that happens.
   */
  readonly publishing?: TemplatePublishReach;
  /**
   * For an applied `set-template-address`: how many of the collection's
   * entries wait for an address another document holds, unserved until it
   * is given up. The address store's waiting report names each.
   */
  readonly waiting?: number;
  /**
   * For a `delete-template` of an alternate: how many entries picked it,
   * which the delete returns to the collection's default.
   */
  readonly uses?: number;
  readonly by: ActionBy;
}
