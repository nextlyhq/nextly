/**
 * The SEO plugin's answer to a page's head: what the route helpers ask a
 * page-metadata provider for, worked out by the one order of who wins.
 *
 * `resolveSeo` answers a page with the source of every value, for anything
 * that shows where a value came from; `seoPageMetadata` is the provider core
 * calls, the same answer without its sources.
 *
 * @module resolver/provider
 */
import {
  nextlyTags,
  type PageMetadataAnswer,
  type PageMetadataInput,
  type PageMetadataResolver,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";

import { ADDRESS_RECORD_CACHE_PART } from "../address-record/store";
import { seoSettingsCacheTags } from "../settings/single";

import { displayDirectives } from "./display";
import { resolveOrder, type SeoAnswer } from "./order";
import { levelsOf, NO_RULES, type SiteRules } from "./page-levels";

/** Where the resolver reads the site's own rules from. */
export type ReadRules = (
  ctx: PluginContext,
  locale: string | undefined
) => Promise<SiteRules>;

/** No settings yet: the site's rules are empty. */
const noRules: ReadRules = () => Promise.resolve(NO_RULES);

/**
 * The one resolution of a page: its answer, every value with its source,
 * and the site's rules it was worked out with, read once. Every view of a
 * page's SEO is derived from this.
 */
async function resolvedPage(
  ctx: PluginContext,
  input: PageMetadataInput,
  readRules: ReadRules
): Promise<{ answer: SeoAnswer; rules: SiteRules }> {
  const rules = await readRules(ctx, input.locale);
  return { answer: resolveOrder(await levelsOf(ctx, input, rules)), rules };
}

/** The page `input` names, every value with its source. */
export async function resolveSeo(
  ctx: PluginContext,
  input: PageMetadataInput,
  readRules: ReadRules = noRules
): Promise<SeoAnswer> {
  return (await resolvedPage(ctx, input, readRules)).answer;
}

/** The answer core turns into the page's head, without the sources. */
export function answerOf(
  answer: SeoAnswer,
  rules: Pick<SiteRules, "siteName">
): PageMetadataAnswer {
  const social = {
    ...(answer.socialTitle ? { title: answer.socialTitle.value } : {}),
    ...(answer.socialDescription
      ? { description: answer.socialDescription.value }
      : {}),
    ...(answer.image ? { image: answer.image.value } : {}),
    ...(rules.siteName === undefined ? {} : { siteName: rules.siteName }),
  };
  return {
    ...(answer.title ? { title: answer.title.value } : {}),
    ...(answer.description ? { description: answer.description.value } : {}),
    ...(answer.canonical ? { canonical: answer.canonical.value } : {}),
    // How results may show the page is said only of a page they list.
    robots:
      answer.robots.value.index && answer.display !== undefined
        ? { ...answer.robots.value, ...displayDirectives(answer.display) }
        : answer.robots.value,
    ...(Object.keys(social).length > 0 ? { social } : {}),
  };
}

/**
 * `resolver` with `add` worked out over each page's answer, for a part of the
 * head derived from it, such as its language links or structured data. The
 * answer's own cache tags are kept: what is added reads nothing they miss. So
 * are the entries `resolver` asks core to read for it (`related`).
 */
export function overAnswer(
  resolver: PageMetadataResolver,
  add: (
    answer: PageMetadataAnswer,
    input: PageMetadataInput
  ) => Promise<PageMetadataAnswer>
): PageMetadataResolver {
  return {
    ...(resolver.tags === undefined
      ? {}
      : { tags: input => resolver.tags?.(input) ?? [] }),
    ...(resolver.related === undefined
      ? {}
      : { related: input => resolver.related?.(input) ?? [] }),
    async resolve(input) {
      return add(await resolver.resolve(input), input);
    },
  };
}

/** The page-metadata provider the SEO plugin contributes. */
export function seoPageMetadata(
  ctx: PluginContext,
  readRules: ReadRules = noRules
): PageMetadataResolver {
  return {
    // A share image is read from the media library, and the site's rules
    // from the SEO settings, so a write to either expires the head built from
    // it, as a write to the page itself does. The address record too: a page
    // that gains or loses its address to another changes its canonical
    // without a write to itself.
    tags: () => [
      ...nextlyTags("media"),
      ...ctx.cache.tags(ADDRESS_RECORD_CACHE_PART),
      ...seoSettingsCacheTags(),
    ],
    // The page's head is derived from the one resolution, never worked out
    // beside it.
    async resolve(input) {
      const { answer, rules } = await resolvedPage(ctx, input, readRules);
      return answerOf(answer, rules);
    },
  };
}
