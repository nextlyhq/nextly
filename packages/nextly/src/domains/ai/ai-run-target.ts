/**
 * A run's target as core admits it: the field and language it names checked
 * before anything else is, so a provider is never handed a language the site
 * doesn't configure, nor a field name no field could have.
 *
 * @module domains/ai/ai-run-target
 * @experimental
 */
import { NextlyError } from "../../errors/nextly-error";

import { AI_RUN_TARGET_FIELD_MAX, type AIRunTarget } from "./ai-contract";

/**
 * A result's target with the language it is for named: its own, or the
 * site's default where it names none. Resolved once, when the run is asked
 * for, so a suggestion or draft for the default language says which language
 * that was (a later change of the default can't redirect it), and naming the
 * default and naming none are one target. A copy; a target naming no field
 * (a run whose result goes back to its caller) is left as it is.
 */
export function withEffectiveLanguage(
  target: AIRunTarget,
  defaultLocale: string | null
): AIRunTarget {
  return target.field !== undefined &&
    target.locale === undefined &&
    defaultLocale !== null
    ? { ...target, locale: defaultLocale }
    : { ...target };
}

/**
 * Refuses a target whose field or language can't be one: a field that isn't
 * a non-empty name of at most {@link AI_RUN_TARGET_FIELD_MAX} characters, or
 * a language the site doesn't configure (`locales`, null where it configures
 * none). A read in an unconfigured language would quietly answer the default
 * language's content, so it is refused rather than read.
 *
 * @throws NextlyError (`INVALID_INPUT`) naming what is wrong, never echoing it.
 */
export function checkRunTarget(
  target: AIRunTarget | null,
  locales: ReadonlySet<string> | null
): void {
  if (target === null) return;
  const { field, locale } = target;
  if (
    field !== undefined &&
    (typeof field !== "string" ||
      field.length === 0 ||
      field.length > AI_RUN_TARGET_FIELD_MAX)
  ) {
    throw NextlyError.invalidInput({
      message: `A run's target field is a field name of 1 to ${AI_RUN_TARGET_FIELD_MAX} characters.`,
      logContext: { reason: "ai-run-target-field-invalid" },
    });
  }
  if (
    locale !== undefined &&
    (typeof locale !== "string" || locales === null || !locales.has(locale))
  ) {
    throw NextlyError.invalidInput({
      message: "A run's target language must be one of the site's languages.",
      logContext: { reason: "ai-run-target-locale-unknown" },
    });
  }
}
