/**
 * A run's result kept as a draft: one field of one entry, saved as the person the run is for.
 *
 * The place is judged before a model is paid (`admitRunDraft`): what can already be told would keep
 * the result from being a draft refuses the run there. The save is an ordinary update of theirs, held
 * to a draft (`staysDraft`) and made against the version the run was admitted on, so their rules and
 * the site's hooks judge it, an edit made meanwhile refuses it, and nothing of it is ever live. What
 * the person may not change is kept back and named.
 *
 * A person's accept of a suggestion is the same save (`placeToAccept`), held to a draft too, but where
 * the entry keeps none: there it is their own live save.
 *
 * @module domains/ai/ai-run-drafts
 */
import { getService } from "../../di/service-access";
import { createErrorFromResult } from "../../direct-api/namespaces/helpers";
import { NextlyError } from "../../errors/nextly-error";
import { DOCUMENT_VERSION_KEY } from "../../lib/system-columns";
import { databaseBinderOf } from "../../plugins/plugin-database-binder";
import type { ServiceOpts } from "../../plugins/service-opts";
import { addressableFields } from "../../shared/addressable-fields";
import { withOnWritten, type OnWritten } from "../../shared/lib/on-written";
import { askKeptBack } from "../collections/services/kept-back";
import {
  refuseSaveGoingLive,
  savesLive,
  type SaveAboutToWrite,
} from "../versions/draft-hold";
import { schemaDraftSplit } from "../versions/draft-split-eligibility";
import { askSavedVersion } from "../versions/saved-version";

import type {
  AIRunDocument,
  AIRunDraftSaved,
  AIRunTarget,
  AISaveWithin,
} from "./ai-contract";
import {
  asCaller,
  collectionAt,
  entryAt,
  fieldAt,
  placeOf,
  refusePartsWithEditRules,
  refuseSharedWhileLive,
  type ResultPlace,
} from "./ai-result-place";

/** A run's place for its draft, once admitted. */
export interface AdmittedDraft {
  /** The entry as its person would edit it, the waiting draft in place: what the save is made over. */
  readonly entry: AIRunDocument;
  /** Save `value`, the task's result, into the run's field, `within` written in the same transaction. */
  save(value: unknown, within?: AISaveWithin): Promise<AIRunDraftSaved>;
}

/** Judge the place `target` names for a draft made as `caller`, reading the entry as them. */
export async function admitRunDraft(
  caller: ServiceOpts,
  target: AIRunTarget | null
): Promise<AdmittedDraft> {
  const place = placeOf(target, "draft");
  const judged = await judgedPlace(place, "draft");
  // Where no draft waits in the collection at all, the entry isn't read.
  refuseSaveGoingLive(editOver(judged), { ...place });
  const { entry, version } = await entryAt(caller, place, "draft");
  refuseSaveGoingLive(editOver(judged, entry), { ...place });
  await refuseSharedWhileLive({ ...place, id: entry.id }, judged.at, "draft");
  return Object.freeze({
    entry,
    save: (value: unknown, within?: AISaveWithin) =>
      saveInto(
        caller,
        { ...place, id: entry.id },
        {
          entry,
          version,
          required: judged.required,
          value,
          staysDraft: true,
          within,
        }
      ),
  });
}

/** A place for a person's own save of a value they accept. */
export interface PlaceToAccept extends AdmittedDraft {
  /** Whether the save is live at once (`editGoesLive`). */
  readonly goesLive: boolean;
}

/**
 * The place a person accepts a value into, judged and read as them. Where the entry keeps a draft of
 * a change, the save is held to one, as a run's is. Where it keeps none, it is their ordinary save,
 * live at once, which their own permissions and the entry's rules judge as any edit of theirs there;
 * `goesLive` says so before it is made.
 */
export async function placeToAccept(
  caller: ServiceOpts,
  place: ResultPlace
): Promise<PlaceToAccept> {
  const judged = await judgedPlace(place, "accept");
  const { entry, version } = await entryAt(caller, place, "accept");
  const goesLive = savesLive(editOver(judged, entry));
  return Object.freeze({
    entry,
    goesLive,
    save: (value: unknown, within?: AISaveWithin) =>
      saveInto(
        caller,
        { ...place, id: entry.id },
        {
          entry,
          version,
          required: judged.required,
          value,
          staysDraft: !goesLive,
          within,
        }
      ),
  });
}

/**
 * Whether an edit of `entry`, as its editor reads it, is live at once: its collection has
 * Draft/Published off, or the entry is published and its collection keeps no drafts beside one.
 */
export async function editGoesLive(
  collection: string,
  entry: Readonly<Record<string, unknown>>
): Promise<boolean> {
  const drafts = await draftsOf(await collectionAt(collection));
  return savesLive(editOver(drafts, entry));
}

/** Save `value` into its place, as the caller, over the version the place was judged on. */
async function saveInto(
  caller: ServiceOpts,
  place: ResultPlace,
  save: {
    entry: AIRunDocument;
    version: string;
    required: ReadonlySet<string>;
    value: unknown;
    /** Whether the save is refused where it would change what visitors see. */
    staysDraft: boolean;
    /** What the plugin the save is made for writes in its transaction. */
    within?: AISaveWithin;
  }
): Promise<AIRunDraftSaved> {
  const { collection, id, field } = place;
  const { within } = save;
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
  let written = within === undefined;
  const onWritten =
    within &&
    writing(within, versionNo, () => {
      written = true;
    });
  const result = await asCaller(caller, resolved =>
    getService("collectionsHandler").updateEntry(
      withOnWritten(
        {
          collectionName: collection,
          entryId: id,
          user: resolved.user,
          overrideAccess: false,
          authenticatedScope: resolved.authenticatedScope,
          actor: resolved.actor,
          context,
          depth: 0,
          staysDraft: save.staysDraft,
        },
        onWritten
      ),
      { [field]: save.value, [DOCUMENT_VERSION_KEY]: save.version }
    )
  );
  if (!result.success) throw createErrorFromResult(result);
  // A save that found nothing to write skips it, and then nothing was saved to write beside.
  if (!written) {
    throw NextlyError.internal({
      logContext: { reason: "ai-save-without-what-goes-with-it", ...place },
    });
  }
  return Object.freeze({
    keptBack: Object.freeze([...keptBack()]),
    versionNo: versionNo(),
  });
}

/**
 * `within` as the save runs it, told the version the save has recorded by then, `done` told once it
 * has run. Refused before anything is saved where its database is no plugin's.
 */
function writing(
  within: AISaveWithin,
  versionNo: () => number | null,
  done: () => void
): OnWritten {
  const bind = databaseBinderOf(within.db);
  return async tx => {
    await bind(tx, db => within.write(db, { versionNo: versionNo() }));
    done();
  };
}

/** Whether a collection has Draft/Published, and whether a change to a live entry there waits as a draft. */
interface Drafts {
  readonly hasLifecycle: boolean;
  readonly holds: boolean;
}

/** Judged once for a run, an accept, and what somebody is told before one. */
async function draftsOf(
  view: Awaited<ReturnType<typeof collectionAt>>
): Promise<Drafts> {
  return {
    hasLifecycle: view.status === true,
    holds: (await schemaDraftSplit(view)).eligible,
  };
}

/** An edit that names no status, as it is told before it is made: over `entry`, or of the collection alone. */
function editOver(
  { hasLifecycle, holds }: Drafts,
  entry?: Readonly<Record<string, unknown>>
): SaveAboutToWrite {
  return {
    hold: holds,
    hasLifecycle,
    ...(entry === undefined
      ? {}
      : {
          before: {
            mainStatus: entry.status,
            ownStatus: null,
            locale: null,
            defaultLocale: null,
            perLanguageStatus: false,
          },
        }),
    writtenStatus: undefined,
    changesLiveShared: false,
  };
}

/**
 * Refuse a field a result can't be written to. Answers what drafts its collection keeps, and which
 * fields inside the field a row needs.
 */
async function judgedPlace(
  place: ResultPlace,
  as: "draft" | "accept"
): Promise<
  Drafts & {
    readonly required: ReadonlySet<string>;
    /** The field as its collection declares it. */
    readonly at: Awaited<ReturnType<typeof fieldAt>>;
  }
> {
  const at = await fieldAt(place, as);
  const { view, declared } = at;
  await refusePartsWithEditRules(place, as);
  return {
    ...(await draftsOf(view)),
    required: new Set(requiredInside(declared, place.field)),
    at,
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
