/**
 * The languages a read can actually be performed in.
 *
 * @module domains/i18n/configured-locales
 */

import { container } from "../../di/container";
import type { NextlyServiceConfig } from "../../di/register";

import type { SanitizedLocalizationConfig } from "./config/types";
import type { LanguageRegistry } from "./language-registry";
import { storedLanguageCodes } from "./localization-source";

/**
 * The configured locale codes, or `null` when the install configures none.
 *
 * 🔴 Needed because forwarding an unconfigured locale does NOT authorize it:
 * `resolveRequestedLocale` substitutes the configured DEFAULT for any code it
 * does not recognise. A row written under a language later removed from the
 * configuration would be judged by the default language's verdict — a row
 * exposed on a predicate never evaluated for it, which is the same defect as
 * passing no locale at all.
 */
/**
 * The site's languages as they are now: the language registry's answer once services are
 * registered, so a list changed in Settings counts; the registered configuration's block for a
 * boot that registered no registry. Undefined where localization is off or nothing is registered.
 *
 * @throws whatever the container throws when it cannot answer, which callers decide about
 */
export function appLocalization(): SanitizedLocalizationConfig | undefined {
  if (container.has("languageRegistry")) {
    return container.get<LanguageRegistry>("languageRegistry").current();
  }
  if (!container.has("config")) return undefined;
  return container.get<NextlyServiceConfig>("config").localization;
}

/**
 * The site's languages in its own order, as {@link appLocalization} lists them: the
 * configuration's order where it declares them, Settings' order otherwise. Undefined where the
 * site has none, or the container cannot answer.
 */
export function appLanguageOrder(): string[] | undefined {
  try {
    return appLocalization()?.locales.map(locale => locale.code);
  } catch {
    return undefined;
  }
}

/**
 * Every language whose content the site keeps, in its order: the active ones, as
 * {@link appLanguageOrder} lists them, then any Settings removed and keeps inactive
 * (`storedLanguageCodes`). For a judgement of what a write takes from every stored translation,
 * which a removal of a shared row prunes in each. Undefined where {@link appLanguageOrder} is.
 */
export function appStoredLanguageOrder(): string[] | undefined {
  try {
    if (!container.has("languageRegistry")) return appLanguageOrder();
    const registry = container.get<LanguageRegistry>("languageRegistry");
    return registry.current() === undefined
      ? undefined
      : storedLanguageCodes(registry);
  } catch {
    return undefined;
  }
}

export function configuredLocales(): ReadonlySet<string> | null {
  try {
    const localization = appLocalization();
    if (!localization) return null;
    return new Set(localization.locales.map(locale => locale.code));
  } catch {
    // A container that cannot answer leaves every localized row undecidable,
    // which each caller turns into "withheld" rather than "allowed".
    return null;
  }
}

/**
 * Runs one request or Direct API call with one language list from start to end: the registry is
 * brought up to date (at most one fingerprint read per interval) and the list it then holds is the
 * one every read inside `operation` sees, so a language added meanwhile reaches the next call
 * rather than the second half of this one. A call made inside another keeps the enclosing call's
 * list (`LanguageRegistry.runWithLatest`). Before services are registered there is no registry,
 * and the call runs as it is.
 */
export async function withCurrentLanguages<T>(
  operation: () => Promise<T>
): Promise<T> {
  if (!container.has("languageRegistry")) return operation();
  return container
    .get<LanguageRegistry>("languageRegistry")
    .runWithLatest(operation);
}
