/**
 * Whether a release that is planned already publishes an entry's draft, and when. A draft saved now
 * goes live with it, so whoever saves one is told.
 *
 * Only the time is told, to somebody who may change the entry: what else the release holds, and
 * whose it is, is the releases' own to show.
 *
 * @module operations/core/content/planned-release
 * @experimental
 */
import { getService } from "../../../di/service-access";
import { appLocalization } from "../../../domains/i18n/configured-locales";
import { ReleasesRepository } from "../../../domains/releases/releases-repository";

import type { DeclaredNames } from "./field-names";

/**
 * The time of the first planned release that publishes the entry `id` in the language saved, as an
 * ISO time; undefined where none does. One of another language alone leaves this draft a draft.
 */
export async function plannedToGoLive(
  { kind, slug }: DeclaredNames["source"],
  id: string,
  locale: string | undefined
): Promise<string | undefined> {
  const language = locale ?? appLocalization()?.defaultLocale;
  const planned = await new ReleasesRepository(
    getService("adapter")
  ).scheduledMembersFor({
    documents: [{ scopeKind: kind, scopeSlug: slug, entryId: id }],
  });
  const times = planned.flatMap(({ release, members }) =>
    release.scheduledAt !== null &&
    members.some(
      ({ action, locale: of }) =>
        action === "publish" && (of === null || of === language)
    )
      ? [release.scheduledAt.toISOString()]
      : []
  );
  return times.sort()[0];
}
