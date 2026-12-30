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
import { getService } from "../../di/service-access";
import { createErrorFromResult } from "../../direct-api/namespaces/helpers";
import { NextlyError } from "../../errors/nextly-error";
import { DOCUMENT_VERSION_KEY } from "../../lib/system-columns";
import { fieldPartsHaveEditRules } from "../../plugins/field-parts-rules";
import type { ServiceOpts } from "../../plugins/service-opts";
import { addressableFields } from "../../shared/addressable-fields";
import { askKeptBack } from "../collections/services/kept-back";
import { refuseSaveGoingLive } from "../versions/draft-hold";
import { schemaDraftSplit } from "../versions/draft-split-eligibility";
import { askSavedVersion } from "../versions/saved-version";

import type {
  AIRunDocument,
  AIRunDraftSaved,
  AIRunTarget,
} from "./ai-contract";
import {
  asCaller,
  entryAt,
  fieldAt,
  noPlace,
  placeOf,
  type ResultPlace,
} from "./ai-result-place";

/** A run's place for its draft, once admitted. */
export interface AdmittedDraft {
  /** The entry as its person would edit it, the waiting draft in place: what the save is made over. */
  readonly entry: AIRunDocument;
  /** Save `value`, the task's result, into the run's field. */
  save(value: unknown): Promise<AIRunDraftSaved>;
}

/** Judge the place `target` names for a draft made as `caller`, reading the entry as them. */
export function admitRunDraft(
  caller: ServiceOpts,
  target: AIRunTarget | null
): Promise<AdmittedDraft> {
  return draftAt(caller, placeOf(target, "draft"), "draft");
}

/** A place for a draft of `caller`'s, judged and read as them; a refusal words it as `as`. */
export async function draftAt(
  caller: ServiceOpts,
  place: ResultPlace,
  as: "draft" | "accept"
): Promise<AdmittedDraft> {
  const { holds, required } = await heldPlace(place, as);
  const { entry, version } = await entryAt(caller, place, as);
  refuseSaveGoingLive(
    {
      hold: holds,
      hasLifecycle: true,
      before: {
        mainStatus: entry.status,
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
  place: ResultPlace,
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
  // A context of this save's own, by which what it kept back and the version it recorded are told.
  const context: Record<string, unknown> = {};
  const keptBack = askKeptBack(context, {
    field,
    shown: save.entry,
    required: save.required,
  });
  const versionNo = askSavedVersion(context);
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
  return Object.freeze({
    keptBack: Object.freeze([...keptBack()]),
    versionNo: versionNo(),
  });
}

/**
 * Refuse a collection no draft can wait in, and a field a result can't be written to. Answers whether
 * a change to a live entry there waits as a draft, and which fields inside the field a row needs.
 */
async function heldPlace(
  place: ResultPlace,
  as: "draft" | "accept"
): Promise<{ holds: boolean; required: ReadonlySet<string> }> {
  const { collection, field } = place;
  const { view, declared } = await fieldAt(place, as);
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
  if (await fieldPartsHaveEditRules({ collection, field })) {
    throw noPlace(
      as,
      `parts of "${field}" have edit rules of their own, which a result from AI can't be held to yet`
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
