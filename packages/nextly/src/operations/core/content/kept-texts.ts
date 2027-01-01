/**
 * Whether what an entry's text says now stands anywhere else, so that it can be had back once a
 * change is written over it: in the live entry, beside which the change waits, or in a version.
 *
 * Every save is a version where versions are kept, one of a change that waits as well. A version
 * counts that stays once the change is saved too, by the save's own retention.
 *
 * Read as trusted code reads it. Where a text stands is answered with yes or no alone, and what is
 * stored (`stored`) is for finding what a change takes away: nothing of it is shown but a text the
 * person named.
 *
 * @module operations/core/content/kept-texts
 * @experimental
 */
import { container } from "../../../di/container";
import { getService } from "../../../di/service-access";
import {
  readDocumentIn,
  type TranslatedDocument,
} from "../../../domains/i18n/pipeline/document-access";
import type { VersionsService } from "../../../domains/versions/versions-service";
import { canonicalJson } from "../../../shared/lib/canonical-json";

import type { DeclaredNames } from "./field-names";
import type { ContentItem } from "./input";

/** The entry whose texts are changed, and the language they are changed in. */
export interface EntryOfTexts {
  readonly source: DeclaredNames["source"];
  readonly before: ContentItem;
  readonly locale: string | undefined;
  /** Whether a change of it waits beside it where it is live. */
  readonly keepsDrafts: boolean;
}

/**
 * Answers for one entry, the nearest places first: it reads no further than it has to, and each
 * place once, however many texts are asked about.
 */
export function keptTexts({
  source,
  before,
  locale,
  keepsDrafts,
}: EntryOfTexts) {
  const id = typeof before.id === "string" ? before.id : "";
  const waits = before._isWorkingDraft === true;
  const document: TranslatedDocument =
    source.kind === "single"
      ? { kind: "single", slug: source.slug }
      : { kind: "collection", slug: source.slug, id };

  /**
   * The entry beside which the change waits: the one that is live, or whatever stands under a change
   * that waits already. A first change of an entry that isn't live in this language waits beside
   * nothing: it is written over the words that are there.
   */
  async function* live(): AsyncGenerator<unknown> {
    if (!waits && !keepsDrafts) return;
    yield await readDocumentIn(document, { overrideAccess: true }, locale, {
      hooksWaived: true,
      ...(waits ? {} : { published: true }),
    });
  }

  /** Each version that stays once this change is saved, whoever may read it. */
  async function* versions(): AsyncGenerator<unknown> {
    const record =
      source.kind === "single"
        ? await getService("singleRegistryService").getSingleBySlug(source.slug)
        : await getService("collectionRegistryService").getCollectionBySlug(
            source.slug
          );
    if (!record?.versions) return;
    const history = container.get<VersionsService>("versionsService");
    const ref = {
      scopeKind: source.kind,
      scopeSlug: source.slug,
      entryId: id,
    };
    const { maxPerDoc = false } = record.versions;
    // A first change beside a live entry writes over words `live` has already found there.
    const left = await history.leftByNextSave(ref, maxPerDoc, {
      besideLive: waits,
    });
    for (const versionNo of left) {
      yield (await history.get(ref, versionNo)).snapshot;
    }
  }

  /** What each place says, the nearest first. */
  async function* places(): AsyncGenerator<string> {
    for await (const place of live()) yield canonicalJson(place) ?? "";
    for await (const place of versions()) yield canonicalJson(place) ?? "";
  }
  const unread = places();
  const read: Promise<IteratorResult<string>>[] = [];
  /** What the place `at` says, read when it is first asked for; done past the last one. */
  const placeAt = (at: number) => (read[at] ??= unread.next());

  return {
    /** Whether the entry is a change that waits beside the live one. */
    waits,
    /** All that is stored of the entry, its waiting change in place. */
    async stored(): Promise<ContentItem> {
      const found = await readDocumentIn(
        document,
        { overrideAccess: true },
        locale,
        { hooksWaived: true, draft: true }
      );
      return found ?? {};
    },
    /** Whether `text`, as the entry has it now, stands anywhere else. */
    async has(text: unknown): Promise<boolean> {
      const said = canonicalJson(text);
      if (said === undefined) return false;
      for (let at = 0; ; at += 1) {
        const place = await placeAt(at);
        if (place.done === true) return false;
        if (place.value.includes(said)) return true;
      }
    },
  };
}
