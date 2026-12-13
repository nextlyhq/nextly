/**
 * What the builder's Pages panel reads of the collection templates: each
 * template with the collection it draws, how many entries it is used by, and
 * what its picture is drawn from.
 *
 * FREE OF RUNTIME IMPORTS, so the admin's bundle reads it without the
 * server's runtime.
 *
 * @experimental Settles when collection templates ship.
 * @module templates/templates-panel-contract
 */
import type { BlockDocument } from "@nextlyhq/blocks-engine";

/** Where the panel reads the templates: `GET /templates/panel`. */
export const TEMPLATES_PANEL_ROUTE_PATH = "/templates/panel";

/** How many entries a template draws, and the two counts it is made of. */
export interface TemplateUse {
  /** The entries counted: the collection's entries, less own designs. */
  readonly entries: number;
  /** Every entry of the collection. */
  readonly total: number;
  /** The entries a published design of their own serves instead. */
  readonly own: number;
}

/** One collection template, as the panel lists it. */
export interface PanelTemplate {
  readonly id: string;
  readonly title: string;
  /** The collection whose entries it draws, by slug. */
  readonly collection: string;
  /** That collection's name, as the admin calls it. */
  readonly collectionLabel: string;
  readonly published: boolean;
  /** Its PUBLISHED document, which its picture draws, or null for none. */
  readonly document: BlockDocument | null;
  readonly use: TemplateUse;
  /**
   * Where its collection's entries are served: the address declared in code,
   * else the one the template stores, else null, while no entry is a page.
   * Read with the template itself, so only a caller who may read templates
   * is answered at all.
   *
   * @experimental Settles when collection templates ship.
   */
  readonly address: string | null;
}

/**
 * A collection that has pages (`collectionHasPages`), as the panel offers
 * it: a template address in code, the site's own route, or a template.
 *
 * @experimental Settles when collection templates ship.
 */
export interface CollectionWithPages {
  /** The collection, by slug. */
  readonly collection: string;
  /** Its name, as the admin calls one of its entries: "Blog post". */
  readonly label: string;
  /**
   * Where the page builder serves its entries (`servedAddressOf`), or null
   * while it has no address, as {@link PanelTemplate.address} says it.
   */
  readonly address: string | null;
}

/** What the panel's read answers. */
export interface TemplatesPanelResponse {
  readonly items: readonly PanelTemplate[];
  readonly meta: {
    /** The templates collection, as the site named it. */
    readonly templatesCollection: string;
    /**
     * Whether the caller may create a template, which offers "+ New
     * collection template": the collection choices route also answers one
     * who may only change templates.
     */
    readonly canCreateTemplates: boolean;
    /** The published definitions the templates' documents reach, by id. */
    readonly definitions: Readonly<Record<string, BlockDocument>>;
    /**
     * The collections the caller may read that have pages, by name: those
     * the Collection templates group offers first, and explains with. Any
     * other collection a template could draw is offered under "Other
     * collections".
     *
     * @experimental Settles when collection templates ship.
     */
    readonly withPages: readonly CollectionWithPages[];
  };
}
