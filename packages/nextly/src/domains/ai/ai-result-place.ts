/**
 * The one field of one entry a task's result goes to, kept there as a draft or beside it as a
 * suggestion: judged before a model is paid, and read as the person the run is for.
 *
 * @module domains/ai/ai-result-place
 */
import { runWithAccessMemo } from "../../auth/access/request-memo";
import { runDetachedFromRequest } from "../../auth/caller-scope";
import type { FieldConfig } from "../../collections/fields/types";
import { isVirtualField } from "../../collections/fields/virtual";
import { getService } from "../../di/service-access";
import { createErrorFromResult } from "../../direct-api/namespaces/helpers";
import { NextlyError } from "../../errors/nextly-error";
import { DOCUMENT_VERSION_KEY } from "../../lib/system-columns";
import { fieldPartsHaveEditRules } from "../../plugins/field-parts-rules";
import { runAsCalled, type ServiceOpts } from "../../plugins/service-opts";
import { addressableFields } from "../../shared/addressable-fields";
import {
  appLocalization,
  withCurrentLanguages,
} from "../i18n/configured-locales";
import {
  hasOneLanguage,
  keepsContentPerLanguage,
} from "../i18n/per-language-fields";
import { readDocumentIn } from "../i18n/pipeline/document-access";
import {
  translatedAsStored,
  translationColumnsOf,
} from "../i18n/translated-as-stored";
import { schemaDraftSplit } from "../versions/draft-split-eligibility";
import { resolvedCollectionView } from "../versions/resolved-collection-view";
import { detachedSnapshot } from "../widgets/detached-snapshot";

import type { AIRunDocument, AIRunTarget } from "./ai-contract";

/** What a result is kept as, in a refusal's words; `accept` for a suggestion a person puts in its field. */
export type KeptAs = "draft" | "suggestion" | "accept";

export interface ResultPlace {
  readonly collection: string;
  readonly id: string;
  readonly field: string;
}

/** The entry and field `target` names, or a refusal saying what is missing. */
export function placeOf(target: AIRunTarget | null, as: KeptAs): ResultPlace {
  if (!target?.id) {
    throw noPlace(as, "this run names no entry");
  }
  if (!target.field) {
    throw noPlace(as, "this run names no field");
  }
  return { collection: target.collection, id: target.id, field: target.field };
}

/** Refuse a run whose result has no place to be kept. */
export function noPlace(as: KeptAs, why: string): NextlyError {
  return NextlyError.invalidInput({
    message:
      as === "accept"
        ? `This suggestion can't be accepted: ${why}. Nothing was saved.`
        : `This AI task keeps its result as a ${as} ${as === "draft" ? "in" : "beside"} one field of one entry, and ${why}. Nothing was sent to a model.`,
    logContext: { reason: `ai-${as}-no-place` },
  });
}

/** The collection `collection` as its registry holds it, or the refusal of one that isn't there. */
export async function collectionAt(
  collection: string
): Promise<ReturnType<typeof resolvedCollectionView>> {
  const found = await getService("collectionsHandler").getCollection({
    collectionName: collection,
  });
  if (!found.success) throw createErrorFromResult(found);
  return resolvedCollectionView(found.data);
}

/** The place's collection and the field as it declares it, or a refusal where a result can't go to it. */
export async function fieldAt(
  { collection, field }: ResultPlace,
  as: KeptAs
): Promise<{
  view: ReturnType<typeof resolvedCollectionView>;
  declared: object;
}> {
  const view = await collectionAt(collection);
  const declared = addressableFields(view.fields).find(
    each => (each as { name?: unknown }).name === field
  ) as { type?: unknown; virtual?: unknown; options?: unknown } | undefined;
  if (
    declared === undefined ||
    field === "status" ||
    declared.type === "password" ||
    isVirtualField(declared)
  ) {
    throw noPlace(
      as,
      `"${field}" isn't a field of "${collection}" it can go to`
    );
  }
  return { view, declared };
}

/** Refuse a field that holds a field group whose own fields have edit rules. */
export async function refusePartsWithEditRules(
  { collection, field }: ResultPlace,
  as: KeptAs
): Promise<void> {
  if (await fieldPartsHaveEditRules({ collection, field })) {
    throw noPlace(
      as,
      `parts of "${field}" have edit rules of their own, which a result from AI can't be held to yet`
    );
  }
}

/**
 * Refuse a field every language shows, in an entry that is live, where its collection keeps no draft
 * for a change to wait in: a save of such a change alone is refused there
 * (`DraftHoldDecision.refusesSharedEdit`), so no model is asked for one.
 */
export async function refuseSharedWhileLive(
  { collection, id, field }: ResultPlace,
  { view, declared }: Awaited<ReturnType<typeof fieldAt>>,
  as: KeptAs
): Promise<void> {
  if (view.status !== true || hasOneLanguage(appLocalization())) return;
  const readGroup = (slug: string) =>
    getService("fieldGroupDataService").getComponentDefinition(slug);
  if (!(await keepsContentPerLanguage(view, readGroup))) return;
  const { names } = translatedAsStored(
    translationColumnsOf(view.fields),
    view.fields
  );
  if (
    names.has(field) ||
    (await keepsContentPerLanguage(
      { fields: [declared as FieldConfig] },
      readGroup
    )) ||
    (await schemaDraftSplit(view)).eligible ||
    (await getService("collectionsHandler").saveKeepsDraft({
      collectionName: collection,
      entryId: id,
    }))
  ) {
    return;
  }
  throw noPlace(
    as,
    `"${field}" is the same in every language of an entry that is published, whose collection keeps no draft for such a change to wait in`
  );
}

/** The entry as `caller` would edit it, any waiting draft in place, and the version it was read at. */
export async function entryAt(
  caller: ServiceOpts,
  place: ResultPlace,
  as: KeptAs
): Promise<{ entry: AIRunDocument; version: string }> {
  const read = await asCaller(caller, ({ user, authenticatedScope }) =>
    readDocumentIn(
      { kind: "collection", slug: place.collection, id: place.id },
      { user, authenticatedScope },
      undefined,
      { draft: true }
    )
  );
  const version = read?.[DOCUMENT_VERSION_KEY];
  if (!read || typeof version !== "string") {
    throw NextlyError.notFound({
      logContext: { reason: `ai-${as}-entry-not-readable`, ...place },
    });
  }
  const stored = read.id;
  const id =
    typeof stored === "string" || typeof stored === "number"
      ? String(stored)
      : place.id;
  const entry = detachedSnapshot({ ...read, id }, () => {
    throw NextlyError.internal({
      logContext: { reason: `ai-${as}-entry-uncopyable`, ...place },
    });
  }) as AIRunDocument;
  return { entry, version };
}

/** Run `work` as the caller, outside whatever request the run may be made inside. */
export function asCaller<T>(
  caller: ServiceOpts,
  work: Parameters<typeof runAsCalled<T>>[1]
): Promise<T> {
  return runDetachedFromRequest(() =>
    runWithAccessMemo(() =>
      withCurrentLanguages(() => runAsCalled(caller, work))
    )
  );
}
