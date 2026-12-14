/**
 * The references a `blocks` value holds that only the Page Builder can tell,
 * as an archive lists and moves them.
 *
 * A `blocks` value is a block document, core's own format, which core's
 * walker reads before this shape: the addresses its nodes name, its links to
 * entries, a binding's address fallback, the page's social image and styles,
 * and the media its `assets.mediaIds` index lists, wherever the nodes hold
 * them (with no index, every id-shaped value). What is left is the plugin's:
 *
 * - the component each placement places;
 * - media the document shows but a stored index leaves out: a media prop,
 *   the media id a binding falls back to, and an image chosen through one of
 *   a component's settings (an `image` exposure), which only the component's
 *   own definition can tell from text. So `prepare` reads every component's
 *   definition once per run, and each visit reads a placement's exposures by
 *   the id its component has on this site;
 * - in a component's own definition, the images its variants set on its
 *   image exposures: core's walker never reads a document's `variants`, so
 *   these are the shape's whether the document has an index or not.
 *
 * The walk is the one a per-item transfer reads and rewrites a document with
 * (`transfer/transfer-references`, `transfer/import-rewrite`), so an archive
 * and a transfer find the same references in the same places. Media the
 * index lists are never handed to `at` here, so no reference is visited
 * twice.
 *
 * Shared styles, variables and breakpoints are the site style's own, which
 * a site's archive carries whole and keeps under the same ids: each is
 * handed to the rewrite as itself, since the rewrite drops whatever its maps
 * do not name.
 *
 * @module archive/blocks-references
 */
import {
  isComponentDocument,
  type BlockDocument,
  type BlockRegistryReader,
  type ComponentDocument,
} from "@nextlyhq/blocks-engine";
import type { PluginContext, PluginReferenceShape } from "@nextlyhq/plugin-sdk";

import { isDocument } from "../breakpoint-removal/strip";
import { COMPONENTS_SLUG } from "../collections/components";
import { rewriteDocument } from "../transfer/import-rewrite";
import {
  collectDocumentReferences,
  emptyReferences,
  exposureLookups,
  registryMediaProps,
} from "../transfer/transfer-references";

/** Each component's image and style exposures, by its id on this site. */
type Exposures = ReturnType<typeof exposureLookups>;

/**
 * What `prepare` answers, and every visit of the run is handed back: the
 * site's component definitions, read once. A class, so a visit can tell it
 * from anything else it is handed.
 */
export class ComponentExposures {
  constructor(readonly lookups: Exposures) {}
}

/** The field a component's definition is kept in. */
const DEFINITION_FIELD = "content";

/** How many components one read takes. */
const PAGE = 100;

const NONE: ReadonlySet<string> = new Set();

/** Every component's definition on this site, read a page at a time. */
async function readExposures(ctx: PluginContext): Promise<ComponentExposures> {
  const slug = ctx.self.collections[COMPONENTS_SLUG] ?? COMPONENTS_SLUG;
  const definitions: Array<{ id: string; content: ComponentDocument }> = [];
  for (let page = 1; ; page += 1) {
    const { data } = await ctx.services.ownCollections.listEntries(slug, {
      pagination: { limit: PAGE, page },
      sort: { field: "id", direction: "asc" },
      depth: 0,
    });
    const rows = data as Array<Record<string, unknown>>;
    for (const row of rows) {
      const content = row[DEFINITION_FIELD];
      if (isDocument(content) && isComponentDocument(content)) {
        definitions.push({ id: String(row.id), content });
      }
    }
    if (rows.length < PAGE) {
      return new ComponentExposures(exposureLookups(definitions));
    }
  }
}

/** The ids among `ids` an import gave another id in `collection`. */
function movedIds(
  ids: ReadonlySet<string>,
  collection: string,
  at: Parameters<PluginReferenceShape["visit"]>[1]
): Map<string, string> {
  const moved = new Map<string, string>();
  for (const id of ids) {
    const to = at({ collection, id });
    if (to !== undefined && to !== id) moved.set(id, to);
  }
  return moved;
}

/**
 * The media among `media` that core's walker did not reach: those a stored
 * index leaves out. With no index, core read every id-shaped value, so none.
 */
function unindexed(
  document: { assets?: { mediaIds?: unknown } },
  media: ReadonlySet<string>
): Set<string> {
  const listed = document.assets?.mediaIds;
  if (!Array.isArray(listed)) return new Set();
  const indexed = new Set(listed);
  return new Set([...media].filter(id => !indexed.has(id)));
}

/** What the transfer's walk reads a document with. */
type Lookups = Parameters<typeof collectDocumentReferences>[2];

/**
 * The media a component's variants set on its image exposures, read by the
 * transfer's own walk over the variants alone: the definition without its
 * nodes, index or settings, which core's walker reads.
 */
function variantMedia(
  document: BlockDocument,
  lookups: Lookups
): ReadonlySet<string> {
  if (document.kind !== "component") return NONE;
  const { assets: _assets, settings: _settings, ...definition } = document;
  const variants = emptyReferences();
  collectDocumentReferences({ ...definition, nodes: [] }, variants, lookups);
  return variants.media;
}

/** Each of `ids` mapped to itself. */
function unchanged(ids: ReadonlySet<string>): Map<string, string> {
  return new Map([...ids].map(id => [id, id]));
}

/** The `blocks` field type's references, read with the site's block registry. */
export function blocksReferences(
  blocks: BlockRegistryReader
): PluginReferenceShape {
  const mediaProps = (type: string) => registryMediaProps(blocks, type);
  return {
    prepare: readExposures,
    visit(value, at, prepared) {
      if (!isDocument(value)) return value;
      // Without the definitions (a walk that never prepared), a placement's
      // image settings are not known for images, and are left as they are.
      const exposures =
        prepared instanceof ComponentExposures ? prepared.lookups : undefined;
      // The components it places, and the id each has here.
      const placed = emptyReferences();
      collectDocumentReferences(value, placed, { mediaProps });
      const components = movedIds(placed.components, COMPONENTS_SLUG, at);
      // A placement's exposures are its component's, read by the id the
      // component has here, where `prepare` read its definition.
      const here = (id: string) => components.get(id) ?? id;
      const lookups = {
        mediaProps,
        imageExposures: (id: string) =>
          exposures?.imageExposures(here(id)) ?? NONE,
        styleExposures: (id: string) =>
          exposures?.styleExposures(here(id)) ?? NONE,
      };
      // Every reference, the images chosen through a placement included; of
      // the media, only those core's walker did not reach.
      const all = emptyReferences();
      collectDocumentReferences(value, all, lookups);
      const media = movedIds(
        new Set([
          ...unindexed(value, all.media),
          ...variantMedia(value, lookups),
        ]),
        "media",
        at
      );
      // Nothing moved: the value as it was, untouched.
      if (components.size === 0 && media.size === 0) return value;
      return rewriteDocument(
        value,
        {
          components,
          media,
          classes: unchanged(all.classes),
          breakpoints: unchanged(all.breakpoints),
          tokens: { ids: new Map(), identities: [], from: "", to: "" },
        },
        lookups
      );
    },
  };
}
