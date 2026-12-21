/**
 * The site's SEO rules and brand facts, read from the SEO settings Single:
 * what the resolver fills a page's head from where the page and its type set
 * nothing, and what every output describing the site reads.
 *
 * Each reader makes one read of the Single, plus a lookup of each image it
 * names, and carries {@link seoSettingsCacheTags}, which every write to the
 * Single expires.
 *
 * @module settings/rules
 */
import {
  getCachedNextly,
  languageAddressOf,
  NextlyError,
  type PageMetadataImage,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";

import { siteProductionAddresses } from "../canonical";
import { isNextBuild } from "../code-pages/building";
import { isRecord, textOf } from "../plain-values";
import { imageOf } from "../resolver/page-levels";
import type {
  StructuredDataOwnerKind,
  StructuredDataPerson,
  StructuredDataTypeRule,
} from "../structured-data/rules";

import type { AiFiles } from "./ai-files";
import { storedAiFilesOf } from "./ai-files-stored";
import { brandDetailsOf, type BrandDetails } from "./brand-details";
import {
  AI_CRAWLER_CHOICES,
  largeImagePreviewsOn,
  SEO_PLUGIN_NAME,
  SEO_SETTINGS_SLUG,
  SETUP_STEPS,
  SITE_KINDS,
  type AiCrawlerChoice,
  type SiteKind,
} from "./contract";
import { defaultTitlePattern, SEPARATORS, type Separator } from "./patterns";
import { storedPeopleOf } from "./people-stored";
import { productionAddressesProblem } from "./production-addresses";
import {
  storedRobotsRulesOf,
  type StoredRobotsRules,
} from "./robots-rules-stored";
import { seoSettingsSingle } from "./single";
import {
  hiddenTypesProblem,
  typesWithSeoOffProblem,
  patternsProblem,
  socialProfilesProblem,
} from "./stored-values";
import { structuredDataSettingsProblem } from "./structured-data-choices";
import { verificationProblem, verificationTagsOf } from "./verification-stored";

/** A content type's patterns: the title's, and the description's. */
export interface TypePatterns {
  title?: string;
  description?: string;
}

/** The site-wide rules the resolver reads. */
export interface SeoRules {
  siteName?: string;
  /** The site's default description. */
  description?: string;
  /** The site's default share image, resolved to a URL. */
  image?: PageMetadataImage;
  /**
   * The origins the site is served from in production, one or several where
   * a language has its own domain: core's for the deploy
   * (`NEXTLY_PRODUCTION_ADDRESSES`) where it names any, else the settings'
   * own. Empty while none is known.
   */
  productionAddresses: string[];
  /**
   * The patterns a content type uses where it has none of its own: the title
   * and the site's name, with the separator the site chose.
   */
  defaultPatterns: TypePatterns;
  /** Per content type: the collection slug, or `single:<slug>` for a Single. */
  patterns: Record<string, TypePatterns>;
  /** What AI tools are asked to do with the site's pages, once chosen. */
  aiCrawlers?: AiCrawlerChoice;
  /**
   * The content types hidden from search as a whole, keyed as `patterns`
   * are, once the settings name any.
   */
  hiddenTypes?: string[];
  /**
   * The content types whose SEO is switched off, keyed as `patterns` are,
   * once the settings name any. Every type is on until listed.
   */
  typesWithSeoOff?: string[];
  /** Whether IndexNow is told of changed pages: only once switched on. */
  indexNow?: boolean;
  /** Whether `/llms.txt` is served: only once switched on. */
  llmsTxt?: boolean;
  /**
   * Whether `/llms-full.txt`, every listed page's words in one file, is
   * served: only once switched on, and only beside llms.txt.
   */
  llmsFullTxt?: boolean;
  /** What the site tells AI tools in its own words, at the top of llms.txt. */
  llmsIntro?: string;
  /**
   * How the files for AI tools are shaped, where the settings choose and
   * the stored value passes its rule.
   */
  aiFiles?: AiFiles;
  /** Whether each listed page has a plain-text copy: only once switched on. */
  plainTextCopies?: boolean;
  /**
   * The site's own robots.txt lines and their confirmation, where stored and
   * passing their rule.
   */
  robotsRules?: StoredRobotsRules;
  /**
   * Why the stored own lines are not served, where they fail their rule: a
   * value edited past the screen. Said once in the log by what serves them.
   */
  robotsRulesRefused?: string;
  /**
   * Whether every listed page asks for large image previews: on until the
   * site switches it off, so it is set only as `false`.
   */
  largeImagePreviews?: false;
}

/** One of the brand's official accounts. */
export interface SocialProfile {
  network: string;
  url: string;
}

/**
 * The one record of facts about the site's owner, for every output: its
 * name, other names, logo and profiles, and the details kept with them
 * (`brandDetails`): what it is, how to reach it, when it was founded and
 * who owns it.
 */
export interface BrandFacts extends BrandDetails {
  name?: string;
  /** Other names people search for the brand by. */
  otherNames: string[];
  logo?: PageMetadataImage;
  profiles: SocialProfile[];
  /** What kind of site it is, which decides what Google is told about it. */
  siteKind?: SiteKind;
}

/** The SEO settings as stored, as far as the readers below take them. */
type SeoSettingsDocument = Readonly<Record<string, unknown>>;

/** `{ [key]: value }` where the value is set, and nothing where it is not. */
const withDefined = <K extends string, V>(
  key: K,
  value: V | undefined
): Partial<Record<K, V>> =>
  value === undefined ? {} : ({ [key]: value } as Partial<Record<K, V>>);

/** A stored text value, trimmed, where it is not blank. */
const trimmed = (value: unknown): string | undefined => textOf(value)?.trim();

const oneOf = <T extends string>(
  values: readonly T[],
  value: unknown
): T | undefined =>
  (values as readonly unknown[]).includes(value) ? (value as T) : undefined;

/** The separator the site chose, or the default. */
function separatorOf(document: SeoSettingsDocument): Separator {
  return oneOf(SEPARATORS, document.separator) ?? "|";
}

/** What AI tools are asked to do, where the site has chosen. */
function aiCrawlersOf(
  document: SeoSettingsDocument
): AiCrawlerChoice | undefined {
  return oneOf(AI_CRAWLER_CHOICES, document.aiCrawlers);
}

/** The content types hidden from search as a whole, where the settings name any. */
function hiddenTypesOf(document: SeoSettingsDocument): string[] | undefined {
  return checked<string[]>(document.hiddenTypes, hiddenTypesProblem);
}

/**
 * A stored value read only where it passes the rule it was saved under. A
 * value written before a rule existed, or past the Single's validation, is
 * read as absent rather than half-trusted.
 */
function checked<T>(
  value: unknown,
  problem: (value: unknown) => string | null
): T | undefined {
  return value !== null && value !== undefined && problem(value) === null
    ? (value as T)
    : undefined;
}

/** Each content type's patterns, without blank ones. */
function patternsOf(
  document: SeoSettingsDocument
): Record<string, TypePatterns> {
  const stored =
    checked<Record<string, Record<string, string>>>(
      document.patterns,
      patternsProblem
    ) ?? {};
  const patterns: Record<string, TypePatterns> = {};
  for (const [type, parts] of Object.entries(stored)) {
    const title = trimmed(parts.title);
    const description = trimmed(parts.description);
    if (title === undefined && description === undefined) continue;
    patterns[type] = {
      ...(title === undefined ? {} : { title }),
      ...(description === undefined ? {} : { description }),
    };
  }
  return patterns;
}

/** Finds the share image a stored media value names. */
type ImageOf = (value: unknown) => Promise<PageMetadataImage | undefined>;

/**
 * The site's production addresses with `document` saved: core's for the
 * deploy where it names any, else the settings' own, read only where they
 * pass the rule they were saved under.
 */
function addressesOf(
  site: PluginContext["site"],
  document: SeoSettingsDocument
): string[] {
  return siteProductionAddresses(
    site,
    checked<string[]>(document.productionAddresses, productionAddressesProblem)
  );
}

/**
 * The rules a stored settings document gives, on a site whose deploy names
 * the production addresses `site` holds.
 */
async function rulesOf(
  document: SeoSettingsDocument,
  imageOf: ImageOf,
  site: PluginContext["site"]
): Promise<SeoRules> {
  const siteName = trimmed(document.siteName);
  const description = trimmed(document.description);
  const image = await imageOf(document.image);
  return {
    ...(siteName === undefined ? {} : { siteName }),
    ...(description === undefined ? {} : { description }),
    ...(image === undefined ? {} : { image }),
    productionAddresses: addressesOf(site, document),
    defaultPatterns: { title: defaultTitlePattern(separatorOf(document)) },
    ...withDefined("aiCrawlers", aiCrawlersOf(document)),
    ...withDefined("hiddenTypes", hiddenTypesOf(document)),
    ...withDefined(
      "typesWithSeoOff",
      checked<string[]>(document.typesWithSeoOff, typesWithSeoOffProblem)
    ),
    // Off unless stored as switched on: a value that is not `true` is off.
    ...withDefined("indexNow", document.indexNow === true ? true : undefined),
    ...withDefined("llmsTxt", document.llmsTxt === true ? true : undefined),
    ...withDefined(
      "llmsFullTxt",
      document.llmsFullTxt === true ? true : undefined
    ),
    ...withDefined("llmsIntro", trimmed(document.llmsIntro)),
    ...withDefined("aiFiles", storedAiFilesOf(document.aiFiles)),
    ...withDefined(
      "plainTextCopies",
      document.plainTextCopies === true ? true : undefined
    ),
    ...withDefined<"largeImagePreviews", false>(
      "largeImagePreviews",
      largeImagePreviewsOn(document.largeImagePreviews) ? undefined : false
    ),
    patterns: patternsOf(document),
    ...ownRobotsRulesOf(document),
  };
}

/** The own robots.txt lines, or why the stored ones are not served. */
function ownRobotsRulesOf(
  document: SeoSettingsDocument
): Pick<SeoRules, "robotsRules" | "robotsRulesRefused"> {
  const { rules, problem } = storedRobotsRulesOf(document.robotsRules);
  return {
    ...withDefined("robotsRules", rules),
    ...withDefined("robotsRulesRefused", problem),
  };
}

/** The brand facts a stored settings document gives. */
async function brandOf(
  document: SeoSettingsDocument,
  imageOf: ImageOf
): Promise<BrandFacts> {
  const name = trimmed(document.brandName);
  const logo = await imageOf(document.logo);
  const siteKind = oneOf(SITE_KINDS, document.siteKind);
  const otherNames = (trimmed(document.brandOtherNames) ?? "")
    .split(",")
    .map(other => other.trim())
    .filter(other => other !== "");
  return {
    // The details first: the facts named below are never among them.
    ...brandDetailsOf(document.brandDetails),
    ...(name === undefined ? {} : { name }),
    otherNames,
    ...(logo === undefined ? {} : { logo }),
    profiles:
      checked<SocialProfile[]>(
        document.socialProfiles,
        socialProfilesProblem
      )?.filter(profile => profile.url.trim() !== "") ?? [],
    ...(siteKind === undefined ? {} : { siteKind }),
  };
}

/** Images read as the resolver reads a page's: from the media library. */
const mediaImages =
  (ctx: PluginContext): ImageOf =>
  value =>
    imageOf(ctx, value);

/**
 * The settings Single's name as the host registered it, recorded when the
 * SEO plugin starts. Another plugin's context lists only its own Singles, so
 * a reader called from one could not resolve a host's rename by itself.
 */
let registeredSettingsSingle: string | undefined;

/** Records the settings Single's registered name from the SEO plugin's context. */
export function rememberSettingsSingle(ctx: Pick<PluginContext, "self">): void {
  registeredSettingsSingle =
    ctx.self.singles[SEO_SETTINGS_SLUG] ?? SEO_SETTINGS_SLUG;
}

/** The settings Single's registered name, for a read from any plugin's context. */
function settingsSingleFor(ctx: Pick<PluginContext, "self">): string {
  if (ctx.self.name === SEO_PLUGIN_NAME) {
    return ctx.self.singles[SEO_SETTINGS_SLUG] ?? SEO_SETTINGS_SLUG;
  }
  return registeredSettingsSingle ?? SEO_SETTINGS_SLUG;
}

/**
 * The field of the Single `slug` a read failed on because the site's
 * database has no column for it yet, as core names it; none for any other
 * failure, another entity's included.
 */
function unmigratedField(error: unknown, slug: string): string | undefined {
  if (!NextlyError.isCode(error, "ENTITY_NOT_MIGRATED")) return undefined;
  const data: unknown = error.publicData;
  return isRecord(data) &&
    data.reason === "column" &&
    data.kind === "single" &&
    data.slug === slug
    ? textOf(data.field)
    : undefined;
}

/** The fields already said to be waiting for a migration, said once each. */
const toldUnmigrated = new Set<string>();

/**
 * Every field the settings Single declares, as a `select` naming all but
 * `left`: a Single read reads only the columns its `select` names, so a field
 * the database has no column for yet is not asked for.
 */
function selectingAllBut(left: ReadonlySet<string>): Record<string, true> {
  return Object.fromEntries(
    seoSettingsSingle()
      .fields.flatMap(field =>
        "name" in field && typeof field.name === "string" ? [field.name] : []
      )
      .filter(name => !left.has(name))
      .map(name => [name, true])
  );
}

/**
 * The stored SEO settings in `locale`, as the system: the published values,
 * since they decide what the live site serves. Empty before anyone saves.
 *
 * A site that upgraded and has not yet run its migrations has no column for
 * a setting a newer release added. Each such field is read as unset, which is
 * its default, and the rest are read as stored, so every page keeps its SEO
 * until the migration runs; the log says which field waits. Any other failure
 * is thrown.
 */
async function readSeoSettingsDocument(
  ctx: Pick<PluginContext, "self" | "logger">,
  locale?: string
): Promise<SeoSettingsDocument> {
  if (!isNextBuild()) return readSeoSettingsNow(ctx, locale);
  // While `next build` renders the site, every page's head and structured
  // data ask for the settings several times over, each a round trip to a
  // database the build often runs far from, and nothing changes them while
  // the site is built: so each build process reads them once per language
  // and Nextly instance. While the site is served every read is made
  // afresh, so a save shows at once.
  const nextly: object = await getCachedNextly();
  let kept = settingsReadWhileBuilt.get(nextly);
  if (kept === undefined) {
    kept = new Map();
    settingsReadWhileBuilt.set(nextly, kept);
  }
  const key = `${settingsSingleFor(ctx)}\u0000${locale ?? ""}`;
  let read = kept.get(key);
  if (read === undefined) {
    read = readSeoSettingsNow(ctx, locale);
    kept.set(key, read);
    const held = kept;
    // A read that failed is not kept: the next one asks again.
    read.catch(() => held.delete(key));
  }
  return read;
}

/**
 * The settings each build process read, by Nextly instance, then by the
 * Single and the language: kept only while `next build` renders the site.
 */
const settingsReadWhileBuilt = new WeakMap<
  object,
  Map<string, Promise<SeoSettingsDocument>>
>();

/** The stored SEO settings in `locale`, read now. */
async function readSeoSettingsNow(
  ctx: Pick<PluginContext, "self" | "logger">,
  locale?: string
): Promise<SeoSettingsDocument> {
  const slug = settingsSingleFor(ctx);
  const left = new Set<string>();
  // Bounded by the Single's fields: each retry leaves one more out, and a
  // field named twice is thrown.
  for (;;) {
    try {
      return await readSettingsOnce(slug, locale, left);
    } catch (error) {
      const field = unmigratedField(error, slug);
      if (field === undefined || left.has(field)) throw error;
      left.add(field);
      sayUnmigrated(ctx, field);
    }
  }
}

/** One read of the settings, asking for every field but those `left` names. */
async function readSettingsOnce(
  slug: string,
  locale: string | undefined,
  left: ReadonlySet<string>
): Promise<SeoSettingsDocument> {
  const nextly = await getCachedNextly();
  const document: unknown = await nextly.findSingle({
    slug,
    // A read stores nothing: settings nobody has saved are read as their
    // defaults, built and not stored, so a page served on a database login
    // that may only read still has its SEO.
    createIfMissing: false,
    whenAbsent: "default",
    overrideAccess: true,
    depth: 0,
    ...(locale === undefined ? {} : { locale }),
    ...(left.size === 0 ? {} : { select: selectingAllBut(left) }),
  });
  return isRecord(document) ? document : {};
}

/** Says in the log, once per field for the process, that a setting waits. */
function sayUnmigrated(
  ctx: Pick<PluginContext, "logger">,
  field: string
): void {
  if (toldUnmigrated.has(field)) return;
  toldUnmigrated.add(field);
  ctx.logger.warn(
    `The SEO setting "${field}" is read as unset until the database is migrated for it. Run \`nextly migrate\`.`
  );
}

/**
 * The site's SEO rules in `locale`: its name, default description and share
 * image, production addresses, and each content type's patterns.
 *
 * Read while handling a request or a job, never awaited in a plugin's `init`
 * or `onReady`: the read waits for the site's start to finish.
 */
export async function readSeoRules(
  ctx: PluginContext,
  locale?: string
): Promise<SeoRules> {
  return rulesOf(
    await readSeoSettingsDocument(ctx, locale),
    mediaImages(ctx),
    ctx.site
  );
}

/**
 * Whether first-time setup still waits to be asked: fewer than its steps
 * answered, and not closed for later. The Overview sends a first visit on
 * to it. Like {@link readSeoRules}, never awaited while the site starts.
 */
export async function setupWaiting(ctx: PluginContext): Promise<boolean> {
  const document = await readSeoSettingsDocument(ctx);
  const step = typeof document.setupStep === "number" ? document.setupStep : 0;
  return step < SETUP_STEPS && document.setupDismissed !== true;
}

/**
 * The site's brand facts in `locale`, for structured data and the like. Like
 * {@link readSeoRules}, never awaited while the site starts.
 */
export async function readBrandFacts(
  ctx: PluginContext,
  locale?: string
): Promise<BrandFacts> {
  return brandOf(await readSeoSettingsDocument(ctx, locale), mediaImages(ctx));
}

/** What the SEO settings hold for structured data. */
export interface StructuredDataSettings {
  /** The production address the language is served from. */
  origin?: string;
  siteName?: string;
  /** The site's default description, which says what the site is. */
  description?: string;
  brand: Omit<BrandFacts, "siteKind">;
  /**
   * Who runs the site, from the kind of site chosen: a person for a
   * person's site, an organisation for any other kind; unset until one is
   * chosen.
   */
  ownerKind?: StructuredDataOwnerKind;
  /** The People the settings list, where they list any. */
  people?: StructuredDataPerson[];
  /** Per content type: the collection slug, or `single:<slug>` for a Single. */
  types: Readonly<Record<string, StructuredDataTypeRule>>;
}

/**
 * The production address `locale` is served from: where the site gives a
 * language its own domain and that domain is one of the addresses, that one;
 * else the first, the site's main address.
 */
async function originIn(
  addresses: readonly string[],
  locale: string | undefined
): Promise<string | undefined> {
  if (addresses.length > 1 && locale !== undefined) {
    const home = await languageAddressOf("/", locale);
    if (
      home.status === "resolved" &&
      home.origin !== undefined &&
      addresses.includes(home.origin)
    ) {
      return home.origin;
    }
  }
  return addresses[0];
}

/** The site's own name and address, as every output names the site. */
export interface SiteIdentity {
  /** The production address the language is served from. */
  origin?: string;
  siteName?: string;
}

/**
 * The site's name and the production address `locale` is served from, core's
 * addresses for the deploy winning over the settings' own.
 */
async function identityOf(
  document: SeoSettingsDocument,
  locale: string | undefined,
  site: PluginContext["site"]
): Promise<SiteIdentity> {
  const origin = await originIn(addressesOf(site, document), locale);
  const siteName = trimmed(document.siteName);
  return {
    ...(origin === undefined ? {} : { origin }),
    ...(siteName === undefined ? {} : { siteName }),
  };
}

/**
 * The site's name and the production address `locale` is served from (the
 * deploy's addresses winning, as for every output), with no media read:
 * what a page's social card names the site by. Never awaited while the site
 * starts.
 */
export async function readSiteIdentity(
  ctx: PluginContext,
  locale?: string
): Promise<SiteIdentity> {
  return identityOf(
    await readSeoSettingsDocument(ctx, locale),
    locale,
    ctx.site
  );
}

/**
 * What the SEO settings hold for structured data in `locale`, from one read:
 * the production address the language is served from (the deploy's
 * addresses winning, as for every output), the site's name, the brand facts with the
 * logo read from the media library, and each content type's choices.
 */
export async function readStructuredDataSettings(
  ctx: PluginContext,
  locale?: string
): Promise<StructuredDataSettings> {
  const document = await readSeoSettingsDocument(ctx, locale);
  const { siteKind, ...brand } = await brandOf(document, mediaImages(ctx));
  const description = trimmed(document.description);
  const people = storedPeopleOf(document.people) ?? [];
  return {
    ...(await identityOf(document, locale, ctx.site)),
    ...(description === undefined ? {} : { description }),
    brand,
    ...(siteKind === undefined
      ? {}
      : { ownerKind: siteKind === "person" ? "person" : "organization" }),
    ...(people.length === 0 ? {} : { people }),
    types:
      checked<Record<string, StructuredDataTypeRule>>(
        document.structuredData,
        structuredDataSettingsProblem
      ) ?? {},
  };
}

/**
 * The stored values already warned about, so a value refused on read is
 * logged once per process rather than on every home page it would have
 * reached. Bounded: a value edited again and again past the screen warns
 * afresh only while the set has room.
 */
const warnedVerification = new Set<string>();
const MAX_WARNED = 20;

/**
 * The verification tags the home page's head carries, by meta name, read
 * with the rule they were saved under. Nothing where none is saved, where
 * the settings were saved before the field existed, or where the stored
 * value fails its rule: that one is ignored, never emitted, with a warning.
 * Never awaited while the site starts.
 */
export async function readVerificationTags(
  ctx: PluginContext
): Promise<Record<string, string>> {
  const document = await readSeoSettingsDocument(ctx);
  return verificationTagsFrom(document.verificationCodes, message =>
    ctx.logger.warn(message)
  );
}

/** The tags a stored value gives, warning once about a value its rule refuses. */
export function verificationTagsFrom(
  stored: unknown,
  warn: (message: string) => void
): Record<string, string> {
  const problem = verificationProblem(stored);
  if (problem !== null) {
    const key = JSON.stringify(stored) ?? "";
    if (!warnedVerification.has(key) && warnedVerification.size < MAX_WARNED) {
      warnedVerification.add(key);
      warn(
        `The SEO settings' verification codes were not placed on the home page: ${problem} Save them again on Settings, Connections.`
      );
    }
    return {};
  }
  return verificationTagsOf(stored);
}
