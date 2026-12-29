/**
 * Which languages an operation involves, as its access rules are told.
 *
 * A rule may answer by language: let a translator edit French only, or keep
 * a draft language unreadable. So every rule is told the language it is
 * judging and every language the operation involves. One operation sets them
 * once, at its start, with {@link withRuleLanguage}, and every rule asked
 * inside it reads them: the collection's gate, a related row's, and each
 * field's. That keeps one answer for one operation, however many places ask.
 *
 * An operation that names no language of its own is told every configured
 * language. That is the truth about a delete or a bulk change, which act on
 * every language, and it is the safe answer for any path that forgets to
 * say: a rule that limits someone to one language refuses it rather than
 * being passed by an empty list.
 *
 * @module auth/access/rule-language
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { container } from "../../di/container";
import {
  isPlainObject,
  TRANSLATED_KEY,
} from "../../domains/collections/query/filter-shape";
import type { SanitizedLocalizationConfig } from "../../domains/i18n/config/types";
import { appLocalization } from "../../domains/i18n/configured-locales";
import {
  EVERY_LOCALE,
  EVERY_TRANSLATION,
} from "../../domains/i18n/locale-selector";
import {
  keepsContentPerLanguageIn,
  keepsStatusPerLanguageIn,
} from "../../domains/i18n/per-language-fields";
import { contentDiffersByLanguage } from "../../domains/i18n/per-language-storage";
import {
  resolveLocaleChain,
  resolveRequestedLocale,
} from "../../domains/i18n/resolve-locale";
import type { AccessRuleTarget } from "../../shared/types/access";

import { ruleLanguageKeyOf } from "./rule-language-key";

/** The languages an operation involves, and the one judged where it is one. */
export interface RuleLanguage {
  readonly locale?: string;
  readonly locales: readonly string[];
}

const NO_LANGUAGE: RuleLanguage = Object.freeze({ locales: Object.freeze([]) });

const ruleLanguage = new AsyncLocalStorage<RuleLanguage>();

/**
 * The language `requested` resolves to, as a read or a write resolves it: the
 * language itself where it is configured, else the default. None where the
 * site has no languages.
 */
function oneLanguage(
  cfg: SanitizedLocalizationConfig,
  requested: string | undefined
): RuleLanguage {
  const locale = resolveRequestedLocale(cfg, requested);
  return { locale, locales: [locale] };
}

/**
 * The languages a read asked for `requested` involves: every configured
 * language for a read of every translation (`all`), else the language it
 * reads, as the read resolves it, followed by each language a missing value
 * falls back to, in the order the read tries them. A value shown from a
 * fallback language is that language's content, so a rule judging the read
 * is told it. A read does not take the write selector, `*`: asked for it, a
 * read resolves it to the default, so it is judged so.
 *
 * A read that also reads each language's translation state is told every
 * language, still showing the one it reads: a translation overview
 * (`translationStatus`) reads every language's state, and a language filter
 * (`_translated` in `where`) picks its rows by another language's. Every
 * language rather than the one a filter names, so the filter is read in one
 * place only, by the query that applies it. A read that carries every
 * language's values beside its own (`translations: "all"`) is told every
 * language too: each one's content is in its answer.
 *
 * Except a read of one document that asks each other language alone itself
 * (`otherLanguagesAskedAlone`, with `translations: "all"`): it is told the
 * language it reads, and each language its rule refuses is withheld from its
 * answer, values and translation state alike. The translation page reads so,
 * for a translator a rule limits to the language they translate into.
 */
export function readLanguagesFor(
  cfg: SanitizedLocalizationConfig | undefined,
  requested: string | undefined,
  fallbackLocale?: string | false,
  asked: {
    translationStatus?: boolean;
    where?: unknown;
    translations?: "all";
    otherLanguagesAskedAlone?: boolean;
  } = {}
): RuleLanguage {
  if (!cfg) return NO_LANGUAGE;
  if (requested === EVERY_TRANSLATION) return everyLanguageOf(cfg);
  const chain = resolveLocaleChain(cfg, requested, fallbackLocale);
  const read =
    !chain || chain.length === 0
      ? oneLanguage(cfg, requested)
      : { locale: chain[0], locales: chain };
  const filtersByState =
    isPlainObject(asked.where) && TRANSLATED_KEY in asked.where;
  const readsStates =
    asked.translationStatus === true ||
    asked.translations === "all" ||
    filtersByState;
  // Only where every language is asked alone after: a read of states alone
  // asks no other language, and a filter by state is read by the query.
  const asksEachAlone =
    asked.otherLanguagesAskedAlone === true &&
    asked.translations === "all" &&
    !filtersByState;
  return readsStates && !asksEachAlone
    ? { locale: read.locale, locales: everyLanguageOf(cfg).locales }
    : read;
}

/**
 * The languages a write asked for `requested` involves: every configured
 * language for a write to every language (`*`), else the one language it
 * writes. A write does not take the read selector, `all`.
 */
export function writeLanguagesFor(
  cfg: SanitizedLocalizationConfig | undefined,
  requested: string | undefined
): RuleLanguage {
  if (!cfg) return NO_LANGUAGE;
  if (requested === EVERY_LOCALE) return everyLanguageOf(cfg);
  return oneLanguage(cfg, requested);
}

/**
 * The language a stored value was found in, as the read rules judging what
 * is told of it are told: that language itself, a configured one as a write
 * in it is told ({@link writeLanguagesFor}), and one Settings removed and
 * keeps inactive, with its content, as itself too. Never resolved as a
 * request names one, which would read an inactive language as the default
 * and judge its text by the default's rules.
 */
export function storedLanguageFor(
  cfg: SanitizedLocalizationConfig | undefined,
  stored: string
): RuleLanguage {
  if (!cfg) return NO_LANGUAGE;
  return cfg.locales.some(locale => locale.code === stored)
    ? writeLanguagesFor(cfg, stored)
    : { locale: stored, locales: [stored] };
}

/**
 * {@link writeLanguagesFor}, for a write that keeps the language as the
 * request names it rather than resolving it: an autosave, and discarding a
 * working draft, which deletes the draft stored under that name. A language
 * the site does not configure is not the default it would resolve to, so it
 * is told every language.
 */
export function writeAsNamedLanguagesFor(
  cfg: SanitizedLocalizationConfig | undefined,
  requested: string | undefined
): RuleLanguage {
  if (
    cfg &&
    requested !== undefined &&
    requested !== EVERY_LOCALE &&
    !cfg.locales.some(locale => locale.code === requested)
  ) {
    return everyLanguageOf(cfg);
  }
  return writeLanguagesFor(cfg, requested);
}

/**
 * The languages a write by query involves: every configured language, since
 * its filter may choose its rows by any language's translation state, with
 * the default judged, the language it writes. A rule refusing that language
 * refuses it; one refusing another does not.
 */
export function queryWriteLanguagesFor(
  cfg: SanitizedLocalizationConfig | undefined
): RuleLanguage {
  if (!cfg) return NO_LANGUAGE;
  return {
    locale: oneLanguage(cfg, undefined).locale,
    locales: everyLanguageOf(cfg).locales,
  };
}

/** What a collection, Single or field group declares about its languages. */
interface DeclaredContent {
  slug: string;
  localized?: boolean;
  /** Whether it has Draft/Published. */
  status?: boolean;
  fields?: readonly { type: string }[];
}

/** The parts of the registered configuration the languages are read from. */
interface RegisteredContent {
  localization?: SanitizedLocalizationConfig;
  collections?: readonly DeclaredContent[];
  singles?: readonly DeclaredContent[];
  fieldGroups?: readonly DeclaredContent[];
}

/** The configuration the services were registered with, if any yet. */
function registeredContent(): RegisteredContent | undefined {
  try {
    if (container.has("config")) {
      return container.get<RegisteredContent>("config");
    }
  } catch {
    // The container is not initialized; the site has no languages yet.
  }
  return undefined;
}

/**
 * The site's languages as they are now (`appLocalization`): the language
 * registry's list once services are registered, so a site whose languages are
 * stored in Settings rather than declared in its configuration tells its rules
 * every one of them, and the configuration's block before then. None before
 * anything is registered.
 */
function registeredLocalization(): SanitizedLocalizationConfig | undefined {
  try {
    return appLocalization();
  } catch {
    // The container is not initialized; the site has no languages yet.
    return undefined;
  }
}

/**
 * Whether what `target` stores differs by language, as the registered
 * configuration declares it: a collection or Single that keeps any of its
 * content per language (`keepsContentPerLanguageIn`, the answer every
 * shared-value check reads too), whose values a read shows in the language it
 * asks for; and a field group that is localized itself, or kept per language
 * under per-language storage. `undefined` where the configuration does not
 * declare it: one built in the admin, which holds no rule that could read a
 * language.
 */
function storedByLanguage(target: AccessRuleTarget): boolean | undefined {
  const content = registeredContent();
  const declared = declaredContentOf(target, content);
  if (declared === undefined) return undefined;
  // A field group judged on its own: translated, or under `experimental.perLanguageStorage` with
  // a translatable value to keep per language.
  if (target.kind === "component") return contentDiffersByLanguage(declared);
  const bySlug = new Map(
    (content?.fieldGroups ?? []).map(group => [group.slug, group])
  );
  return (
    keepsContentPerLanguageIn(declared, slug => bySlug.get(slug) ?? null) ===
    true
  );
}

/** The collection, Single or field group `target` names, as the configuration declares it. */
function declaredContentOf(
  target: AccessRuleTarget,
  content: RegisteredContent | undefined
): DeclaredContent | undefined {
  const declaredIn = {
    collection: content?.collections,
    single: content?.singles,
    component: content?.fieldGroups,
  }[target.kind];
  return declaredIn?.find(entity => entity.slug === target.slug);
}

/**
 * Whether publishing or taking down what `target` stores moves one language alone: only where
 * each language keeps a status of its own, as its storage does (`keepsStatusPerLanguageIn`): a
 * document marked translated with a translations table to hold each language's status. One not
 * marked translated, or marked translated with no such table, keeps one status for every
 * language, even where its values differ by language, so publishing it or taking it down in one
 * language moves it in every language. `undefined` where the configuration does not declare it.
 */
function statusKeptByLanguage(target: AccessRuleTarget): boolean | undefined {
  if (target.kind === "component") return undefined;
  const declared = declaredContentOf(target, registeredContent());
  if (declared === undefined) return undefined;
  return keepsStatusPerLanguageIn(declared);
}

/**
 * `language`, for a rule judging what `target` stores. Content that is the
 * same in every language is told every language, with none judged alone: a
 * language the operation is in chooses nothing in it, so a rule admitting one
 * language must not admit it for the asking. Asked for each rule as its
 * context is built, so a related row or a field group is judged by its own
 * content, not by the entry it was reached from.
 */
export function languagesOfContent(
  target: AccessRuleTarget,
  language: RuleLanguage,
  /**
   * The operation the rule judges, where one is: a publish or an unpublish of an entity whose
   * languages share one status moves every language (`statusKeptByLanguage`), so its rule is told
   * every language as the languages it involves, whatever language the request names. The
   * language it is asked in stays: a rule asked once in each language (`askEachLanguage`) still
   * judges each, and one keyed on the language alone judges the language named.
   */
  operation?: string
): RuleLanguage {
  if (storedByLanguage(target) === false) return everyLanguage();
  if (
    (operation === "publish" || operation === "unpublish") &&
    statusKeptByLanguage(target) === false
  ) {
    const every = everyLanguage().locales;
    return every.length === 0 ? language : { ...language, locales: every };
  }
  return language;
}

/** {@link readLanguagesFor}, on the site's registered configuration. */
export function registeredReadLanguagesFor(
  requested: string | undefined,
  fallbackLocale?: string | false,
  asked?: { translationStatus?: boolean; where?: unknown }
): RuleLanguage {
  return readLanguagesFor(
    registeredLocalization(),
    requested,
    fallbackLocale,
    asked
  );
}

/** {@link writeLanguagesFor}, on the site's registered configuration. */
export function registeredWriteLanguagesFor(
  requested: string | undefined
): RuleLanguage {
  return writeLanguagesFor(registeredLocalization(), requested);
}

/** {@link writeAsNamedLanguagesFor}, on the site's registered configuration. */
export function registeredWriteAsNamedLanguagesFor(
  requested: string | undefined
): RuleLanguage {
  return writeAsNamedLanguagesFor(registeredLocalization(), requested);
}

/** {@link queryWriteLanguagesFor}, on the site's registered configuration. */
export function registeredQueryWriteLanguages(): RuleLanguage {
  return queryWriteLanguagesFor(registeredLocalization());
}

/** Every language `cfg` configures, with none judged alone. */
export function everyLanguageOf(
  cfg: SanitizedLocalizationConfig | undefined
): RuleLanguage {
  return cfg
    ? { locales: cfg.locales.map(locale => locale.code) }
    : NO_LANGUAGE;
}

/** Every configured language, with none judged alone. */
export function everyLanguage(): RuleLanguage {
  return everyLanguageOf(registeredLocalization());
}

/** Runs `operation` with its rules told `language`. */
export function withRuleLanguage<T>(
  language: RuleLanguage,
  operation: () => T
): T {
  return ruleLanguage.run(language, operation);
}

/**
 * Runs `read`, a read of one stored version of a document, with its rules
 * told the language the version records, and that one alone: a version holds
 * that language's values, as a read in it returns them, so a rule answering
 * by language answers for the version as for the read. A version recording
 * none, of a document without languages, is read in the languages the
 * operation already set.
 */
export function withVersionLanguage<T>(
  locale: string | null,
  read: () => T
): T {
  return locale === null || locale === ""
    ? read()
    : withRuleLanguage({ locale, locales: [locale] }, read);
}

/**
 * Asks `ask` once for each of `languages`, each time with its rules told that
 * one language and every one of them, as an operation that takes several
 * languages at once (publishing every language) is judged: a rule answering
 * by language answers for each. Every language is asked, so a refusal names
 * them all.
 *
 * The first refusal, with every language refused, or `undefined` where none
 * refused. With no language named, `ask` is asked once, in the languages the
 * operation already set.
 */
export async function askEachLanguage<R>(
  languages: readonly string[],
  ask: () => Promise<R | null | undefined>
): Promise<{ refusal: R; refused: string[] } | undefined> {
  if (languages.length === 0) {
    const refusal = await ask();
    return refusal == null ? undefined : { refusal, refused: [] };
  }
  let first: R | undefined;
  const refused: string[] = [];
  for (const locale of languages) {
    const refusal = await withRuleLanguage(
      { locale, locales: [...languages] },
      ask
    );
    if (refusal != null) {
      first ??= refusal;
      refused.push(locale);
    }
  }
  return first === undefined ? undefined : { refusal: first, refused };
}

/**
 * The languages the current operation involves: those it set, or every
 * configured language where it set none.
 */
export function currentRuleLanguage(): RuleLanguage {
  return ruleLanguage.getStore() ?? everyLanguage();
}

/**
 * The languages rules are told now, as one key: the language judged and every
 * one involved. Two questions with the same key tell a rule the same language.
 */
export function ruleLanguageKey(): string {
  return ruleLanguageKeyOf(currentRuleLanguage());
}

/**
 * Asks `ask` about a read as a plain read is asked, in the default language
 * and its fallbacks: whether the caller can see an entry at all. A gate that
 * refused another action on one entry asks this to choose between telling the
 * caller what it may not do and answering the entry as missing.
 */
export function askReadAsPlainRead<T>(ask: (action: "read") => T): T {
  return withRuleLanguage(registeredReadLanguagesFor(undefined), () =>
    ask("read")
  );
}
