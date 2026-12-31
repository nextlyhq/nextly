/**
 * Whether a Single's preview link must name a language, asked once for the mint that refuses a
 * link naming none and for the schema read the admin decides its link from.
 *
 * A link with no language claim covers every language. Every installation keeps a translatable
 * field's values per language, so an untranslated Single with a text field holds a value in each
 * language as surely as a translated one does, and a link to it must name one. An admin that
 * decided from the Single's own `localized` flag minted with no language there, and the mint
 * refused every such link: so the admin is handed the mint's own answer rather than a second rule
 * of its own, and the language to name when the editor names none.
 *
 * @module domains/preview/single-link-language
 */
import { container, getService } from "../../di";
import type { NextlyServiceConfig } from "../../di/register";
import { appLocalization } from "../i18n/configured-locales";
import { contentDiffersByLanguage } from "../i18n/per-language-storage";

/** What a Single's preview link is minted with, as far as the mint decides it. */
export interface SinglePreviewFacts {
  /** Whether its content differs by language, so a link must name one. */
  readonly localized: boolean;
  /** Whether it carries a Draft / Published lifecycle, so there is a draft to preview. */
  readonly hasStatus: boolean;
}

/**
 * Whether a Single's link names a language, as the schema read carries it to the admin.
 *
 * @experimental
 */
export interface SinglePreviewLinkLanguage {
  /** Whether a link must name a language: one naming none is refused. */
  readonly required: boolean;
  /**
   * The language a link names where the editor names none: the site's default, the one its
   * values are kept under on a site that declares no languages. `null` where no language is
   * required, or the site has none to name.
   */
  readonly defaultLocale: string | null;
}

/**
 * Whether this Single carries translations, and a publish lifecycle.
 *
 * Read the way its preview declaration is read — the authored config first, then the registry —
 * because a code-first Single is synced into the registry and the two must not answer differently
 * about the same document.
 */
export async function singlePreviewFacts(
  slug: string
): Promise<SinglePreviewFacts> {
  const authored = container
    .get<NextlyServiceConfig>("config")
    ?.singles?.find(s => s.slug === slug);
  const stored = await getService("singleRegistryService").getSingleBySlug(
    slug
  );

  // EITHER source saying yes is taken as yes, rather than the authored config
  // answering alone. The two can disagree — a per-Single metadata sync that
  // fails deliberately retains the previous registry row — and the read path
  // consumes the registry, so a config-first answer reports a Single as
  // unlocalized while every read still treats it as localized. That direction
  // is the dangerous one: it accepts an omitted locale and signs a token whose
  // absent claim covers every translation.
  return {
    // Whether its values differ by language: translated, or kept per language with a
    // translatable value to keep so, where a token with no locale would cover each of them.
    localized: contentDiffersByLanguage({
      localized: authored?.localized === true || stored?.localized === true,
      fields: authored?.fields ?? stored?.fields ?? [],
    }),
    hasStatus: authored?.status === true || stored?.status === true,
  };
}

/**
 * Whether a link to this Single must name a language, and the one to name where the editor names
 * none: derived from {@link singlePreviewFacts}, the answer the mint refuses by, so the two cannot
 * disagree.
 */
export async function singlePreviewLinkLanguage(
  slug: string
): Promise<SinglePreviewLinkLanguage> {
  const { localized } = await singlePreviewFacts(slug);
  if (!localized) return { required: false, defaultLocale: null };
  return { required: true, defaultLocale: siteDefaultLocale() };
}

/**
 * The site's default language: the configuration's, Settings', or the one a site that declares
 * none keeps its values under. `null` where the container cannot answer, which leaves the admin
 * withholding the link rather than minting one the route would refuse.
 */
function siteDefaultLocale(): string | null {
  try {
    return appLocalization()?.defaultLocale ?? null;
  } catch {
    return null;
  }
}
