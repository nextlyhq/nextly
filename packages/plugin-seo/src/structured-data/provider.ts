/**
 * A page's structured data, from the same answer as its head.
 *
 * {@link withStructuredData} adds it to the answer the page-metadata provider
 * gives core, so the route helpers hand it to the page as they build its head
 * from the rest. {@link pageStructuredData} answers the same for the SEO tab,
 * and {@link structuredDataProblems} the details a page's chosen type is
 * missing, for the problem list; both are derived from the one build.
 *
 * @module structured-data/provider
 */
import type {
  PageMetadataInput,
  PageMetadataResolver,
  PluginContext,
} from "@nextlyhq/plugin-sdk";

import {
  overAnswer,
  seoPageMetadata,
  type ReadRules,
} from "../resolver/provider";
import { readSeoRules } from "../settings/rules";
import {
  structuredDataFromSettings,
  type ReadStructuredDataSettings,
} from "../settings/structured-data-rules";

import {
  buildStructuredData,
  type PageStructuredData,
  type StructuredDataProblem,
} from "./graph";
import { asVisitorsRead, withRelatedRead } from "./related";
import type { ReadStructuredDataRules, StructuredDataRules } from "./rules";
import { withSiteNodes, type SiteStructuredDataNodes } from "./site-nodes";

/** No rules: no address, brand or choices, so pages carry none. */
const noStructuredDataRules: ReadStructuredDataRules = () =>
  Promise.resolve({ brand: {}, types: {} } satisfies StructuredDataRules);

/**
 * `resolver` with each page's structured data added to its answer, worked
 * out from that answer: its title, description, address and image are the
 * head's own. `siteNodes`, the site's `structuredData.nodes`, adds the
 * site's own nodes to each page's graph. `told`, given where the answer is
 * the page a visitor is served, hears what was built for it.
 */
export function withStructuredData(
  ctx: PluginContext,
  resolver: PageMetadataResolver,
  readRules: ReadStructuredDataRules = noStructuredDataRules,
  siteNodes?: SiteStructuredDataNodes,
  told?: (built: PageStructuredData, input: PageMetadataInput) => void
): PageMetadataResolver {
  // The head's own cache tags: structured data reads nothing they miss but
  // the entries a relationship names, tagged where they are read, and the
  // name a page built in code goes by in a breadcrumb trail, which changes
  // only with the route's code, so with a deploy. The address record a
  // trail is named from is among the head's tags.
  return overAnswer(resolver, async (answer, input) => {
    const rules = await readRules(ctx, input.locale);
    const built = await buildStructuredData(
      ctx,
      await withRelatedRead(ctx, input, rules),
      answer,
      rules
    );
    told?.(built, input);
    const { article } = built;
    // The site's own nodes join only the graph that is served: the SEO tab
    // and the problem list judge the plugin's own description of the page.
    const nodes = await withSiteNodes(
      ctx,
      built.nodes,
      {
        ...(input.path === undefined ? {} : { path: input.path }),
        ...(input.locale === undefined ? {} : { locale: input.locale }),
        source: input.source,
      },
      siteNodes
    );
    // An article's card carries its dates, authors and tags as its markup
    // states them; a route's own card values win over these in core.
    const card =
      article === undefined
        ? answer
        : {
            ...answer,
            social: { ...answer.social, type: "article" as const, article },
          };
    return nodes.length === 0 ? card : { ...card, structuredData: nodes };
  });
}

/** Where a page's head and structured data read their rules from. */
export interface StructuredDataReaders {
  /** The resolver's rules, as the head reads them: the SEO settings when not given. */
  readRules?: ReadRules;
  /** The structured data rules beneath the SEO settings, as the page reads them. */
  readStructuredDataRules?: ReadStructuredDataRules;
  /** The SEO settings' structured data facts: read afresh when not given. */
  readStructuredDataSettings?: ReadStructuredDataSettings;
}

/** Structured data's rules, as the page's own markup reads them. */
const rulesFrom = (readers: StructuredDataReaders): ReadStructuredDataRules =>
  structuredDataFromSettings(
    readers.readStructuredDataRules ?? noStructuredDataRules,
    readers.readStructuredDataSettings
  );

/**
 * `input` as its page is served, whoever read the page: a preview built from
 * it names nobody the page does not (`asVisitorsRead`).
 */
export async function asServed(
  ctx: PluginContext,
  input: PageMetadataInput,
  readers: StructuredDataReaders = {}
): Promise<PageMetadataInput> {
  return asVisitorsRead(
    ctx,
    input,
    await rulesFrom(readers)(ctx, input.locale)
  );
}

/**
 * The structured data of the page `input` names: the type it is described
 * as and how that was decided, the types it may choose from, its nodes, and
 * the problems that keep a chosen type out. The entries it names are read as
 * a visitor, unless `input` came with them (`asServed`).
 */
export async function pageStructuredData(
  ctx: PluginContext,
  input: PageMetadataInput,
  readers: StructuredDataReaders = {}
): Promise<PageStructuredData> {
  // The same readers the page's own markup is built with: the SEO settings,
  // over the rules a caller gives, so a diagnosis describes what is served.
  const answer = await seoPageMetadata(
    ctx,
    readers.readRules ?? readSeoRules
  ).resolve(input);
  const rules = await rulesFrom(readers)(ctx, input.locale);
  const served =
    input.related === undefined
      ? await asVisitorsRead(ctx, input, rules)
      : input;
  return buildStructuredData(
    ctx,
    await withRelatedRead(ctx, served, rules),
    answer,
    rules
  );
}

/**
 * What the page `input` names is missing for the type it is described as,
 * one problem per detail, each naming it: the type's markup is left out
 * until every one is there.
 */
export async function structuredDataProblems(
  ctx: PluginContext,
  input: PageMetadataInput,
  readers: StructuredDataReaders = {}
): Promise<StructuredDataProblem[]> {
  return (await pageStructuredData(ctx, input, readers)).problems;
}
