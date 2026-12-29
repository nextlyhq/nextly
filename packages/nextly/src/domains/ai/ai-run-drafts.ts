/**
 * A run's result kept as a draft: one field of one entry, saved as the person the run is for.
 *
 * The place is judged before a model is paid (`admitRunDraft`): what can already be told would keep
 * the result from being a draft refuses the run there. The save is an ordinary update of theirs, held
 * to a draft (`staysDraft`) and made against the version the run was admitted on, so their rules and
 * the site's hooks judge it, an edit made meanwhile refuses it, and nothing of it is ever live. What
 * the person may not change is kept back and named.
 *
 * @module domains/ai/ai-run-drafts
 */
import { runWithAccessMemo } from "../../auth/access/request-memo";
import { runDetachedFromRequest } from "../../auth/caller-scope";
import { isVirtualField } from "../../collections/fields/virtual";
import { getService } from "../../di/service-access";
import { createErrorFromResult } from "../../direct-api/namespaces/helpers";
import { NextlyError } from "../../errors/nextly-error";
import { DOCUMENT_VERSION_KEY } from "../../lib/system-columns";
import { fieldPartsHaveEditRules } from "../../plugins/field-parts-rules";
import { runAsCalled, type ServiceOpts } from "../../plugins/service-opts";
import { addressableFields } from "../../shared/addressable-fields";
import { askKeptBack } from "../collections/services/kept-back";
import { withCurrentLanguages } from "../i18n/configured-locales";
import { readDocumentIn } from "../i18n/pipeline/document-access";
import { refuseSaveGoingLive } from "../versions/draft-hold";
import { schemaDraftSplit } from "../versions/draft-split-eligibility";
import { resolvedCollectionView } from "../versions/resolved-collection-view";
import { detachedSnapshot } from "../widgets/detached-snapshot";

import type {
  AIRunDocument,
  AIRunDraftSaved,
  AIRunTarget,
} from "./ai-contract";

/** A run's place for its draft, once admitted. */
export interface AdmittedDraft {
  /** The entry as its person would edit it, the waiting draft in place: what the save is made over. */
  readonly entry: AIRunDocument;
  /** Save `value`, the task's result, into the run's field. */
  save(value: unknown): Promise<AIRunDraftSaved>;
}

/** The one field of one entry a draft goes to. */
interface Place {
  readonly collection: string;
  readonly id: string;
  readonly field: string;
}

/** Judge the place `target` names for a draft made as `caller`, reading the entry as them. */
export async function admitRunDraft(
  caller: ServiceOpts,
  target: AIRunTarget | null
): Promise<AdmittedDraft> {
  const place = placeOf(target);
  const { holds, required } = await heldPlace(place);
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
      logContext: { reason: "ai-draft-entry-not-readable", ...place },
    });
  }
  refuseSaveGoingLive(
    {
      hold: holds,
      hasLifecycle: true,
      before: {
        mainStatus: read.status,
        ownStatus: null,
        locale: null,
        defaultLocale: null,
        perLanguageStatus: false,
      },
      writtenStatus: undefined,
      changesLiveShared: false,
    },
    { ...place }
  );
  const entry = detachedSnapshot(
    { ...read, id: String(read.id ?? place.id) },
    () => {
      throw NextlyError.internal({
        logContext: { reason: "ai-draft-entry-uncopyable", ...place },
      });
    }
  ) as AIRunDocument;
  return Object.freeze({
    entry,
    save: (value: unknown) =>
      saveDraft(
        caller,
        { ...place, id: entry.id },
        { entry, version, required, value }
      ),
  });
}

/** Save `value` into its place, as the caller, over the version the run was admitted on. */
async function saveDraft(
  caller: ServiceOpts,
  place: Place,
  save: {
    entry: AIRunDocument;
    version: string;
    required: ReadonlySet<string>;
    value: unknown;
  }
): Promise<AIRunDraftSaved> {
  const { collection, id, field } = place;
  if (save.value === undefined) {
    throw NextlyError.externalService({
      publicMessage: "The AI task gave no result. Nothing was saved.",
      logContext: { reason: "ai-draft-no-value", ...place },
    });
  }
  // A context of this save's own, by which what it kept back is told.
  const context: Record<string, unknown> = {};
  const keptBack = askKeptBack(context, {
    field,
    shown: save.entry,
    required: save.required,
  });
  const result = await asCaller(caller, resolved =>
    getService("collectionsHandler").updateEntry(
      {
        collectionName: collection,
        entryId: id,
        user: resolved.user,
        overrideAccess: false,
        authenticatedScope: resolved.authenticatedScope,
        actor: resolved.actor,
        context,
        depth: 0,
        staysDraft: true,
      },
      { [field]: save.value, [DOCUMENT_VERSION_KEY]: save.version }
    )
  );
  if (!result.success) throw createErrorFromResult(result);
  return Object.freeze({ keptBack: Object.freeze([...keptBack()]) });
}

/** Run `work` as the caller, outside whatever request the run may be made inside. */
function asCaller<T>(
  caller: ServiceOpts,
  work: Parameters<typeof runAsCalled<T>>[1]
): Promise<T> {
  return runDetachedFromRequest(() =>
    runWithAccessMemo(() =>
      withCurrentLanguages(() => runAsCalled(caller, work))
    )
  );
}

/** The entry and field `target` names, or a refusal saying what is missing. */
function placeOf(target: AIRunTarget | null): Place {
  if (!target?.id) {
    throw noPlace("this run names no entry");
  }
  if (!target.field) {
    throw noPlace("this run names no field");
  }
  return { collection: target.collection, id: target.id, field: target.field };
}

/** Refuse a run whose result has no place to be kept as a draft. */
function noPlace(why: string): NextlyError {
  return NextlyError.invalidInput({
    message: `This AI task keeps its result as a draft in one field of one entry, and ${why}. Nothing was sent to a model.`,
    logContext: { reason: "ai-draft-no-place" },
  });
}

/**
 * Refuse a collection no draft can wait in, and a field a result can't be written to. Answers whether
 * a change to a live entry there waits as a draft, and which fields inside the field a row needs.
 */
async function heldPlace(
  place: Place
): Promise<{ holds: boolean; required: ReadonlySet<string> }> {
  const { collection, field } = place;
  const found = await getService("collectionsHandler").getCollection({
    collectionName: collection,
  });
  if (!found.success) throw createErrorFromResult(found);
  const view = resolvedCollectionView(found.data);
  if (view.status !== true) {
    refuseSaveGoingLive(
      {
        hold: false,
        hasLifecycle: false,
        writtenStatus: undefined,
        changesLiveShared: false,
      },
      { ...place }
    );
  }
  const declared = addressableFields(view.fields).find(
    each => (each as { name?: unknown }).name === field
  ) as { type?: unknown; virtual?: unknown; options?: unknown } | undefined;
  if (
    declared === undefined ||
    field === "status" ||
    declared.type === "password" ||
    isVirtualField(declared)
  ) {
    throw noPlace(`"${field}" isn't a field of "${collection}" it can go to`);
  }
  if (await fieldPartsHaveEditRules({ collection, field })) {
    throw noPlace(
      `parts of "${field}" have edit rules of their own, which a draft from AI can't be held to yet`
    );
  }
  return {
    holds: (await schemaDraftSplit(view)).eligible,
    required: new Set(requiredInside(declared, field)),
  };
}

/** The required fields inside the field at `path`, at any depth, each by its own path. */
function requiredInside(field: unknown, path: string): string[] {
  return addressableFields((field as { fields?: unknown }).fields).flatMap(
    each => {
      const { name, required } = each as { name?: string; required?: unknown };
      const at = `${path}.${name}`;
      return [...(required === true ? [at] : []), ...requiredInside(each, at)];
    }
  );
}
