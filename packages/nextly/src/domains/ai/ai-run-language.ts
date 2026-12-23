/**
 * What an AI result in one language may set: that language's own values,
 * and nothing every language shares.
 *
 * A shared field (one stored once for the entry, not per language) is shown
 * by every language, so a result for it made in a language other than the
 * site's default would change what every other language shows once a person
 * takes it, whatever language they took it in. Such a result is refused
 * before anything is sent or saved: a run in another language names, and its
 * draft saves, only that language's part. Which field is in which part is
 * {@link partKeysOf}'s answer, the one the draft storage and the draft-only
 * guard read.
 *
 * @module domains/ai/ai-run-language
 * @experimental
 */
import { runDetachedFromRequest } from "../../auth/caller-scope";
import { NextlyError } from "../../errors/nextly-error";
import type { PluginCollectionService } from "../../plugins/service-opts";
import { appLocalization } from "../i18n/configured-locales";
import { partKeysOf } from "../versions/part-drafts";
import { resolvedCollectionView } from "../versions/resolved-collection-view";

/**
 * A collection's record as the system reads it: what the site records of it,
 * not its content. Null for a slug that isn't a collection (a Single, or one
 * the site lacks).
 */
export async function collectionRecordOf(
  content: Pick<PluginCollectionService, "getCollection">,
  collection: string
): Promise<unknown> {
  return runDetachedFromRequest(() =>
    content.getCollection(collection, {})
  ).catch((error: unknown) => {
    if (NextlyError.is(error) && error.code === "NOT_FOUND") return null;
    throw error;
  });
}

/**
 * Refuses a result in `target.locale` that names a field of `names` the
 * collection's languages share, where that language isn't the site's
 * default. A target naming no language, the default language, a site with
 * no languages, or a slug that isn't a collection (a Single) is left alone.
 *
 * @throws NextlyError (`INVALID_INPUT`) naming the shared fields, never a value.
 */
export async function refuseSharedInLanguage(
  content: Pick<PluginCollectionService, "getCollection">,
  target: { readonly collection: string; readonly locale?: string | null },
  names: readonly string[]
): Promise<void> {
  const defaultLocale = appLocalization()?.defaultLocale ?? null;
  const locale = target.locale ?? null;
  if (locale === null || defaultLocale === null || locale === defaultLocale) {
    return;
  }
  const record = await collectionRecordOf(content, target.collection);
  if (record === null || typeof record !== "object") return;
  const view = resolvedCollectionView(record);
  const keys = await partKeysOf(
    view.fields,
    view.localized ? {} : { translated: false }
  );
  const shared = names.filter(
    name => keys.shared.has(name) || keys.structured.has(name)
  );
  if (shared.length === 0) return;
  throw NextlyError.invalidInput({
    message: `This result is for one language, and ${shared.join(", ")} ${shared.length === 1 ? "is" : "are"} shared by every language, so it would change every language. Make it in the site's default language.`,
    logContext: {
      reason: "ai-result-shared-field-in-language",
      collection: target.collection,
      fields: shared,
    },
  });
}
