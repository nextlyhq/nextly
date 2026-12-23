/**
 * A run's draft writer: saves into the run's target as the run's caller, held
 * as a draft, and never anywhere a save would change what is live.
 *
 * Kept beside the AI service rather than in it: the service builds one per
 * run, bound to the run's caller, target and lease, and hands it to the
 * provider on the run's request (`AIProviderRunRequest.drafts`).
 *
 * @module domains/ai/ai-run-drafts
 * @experimental
 */
import { isDeepStrictEqual } from "node:util";

import {
  registeredWriteLanguagesFor,
  withRuleLanguage,
} from "../../auth/access/rule-language";
import type { AuthenticatedScope } from "../../auth/authenticated-scope";
import { runDetachedFromRequest } from "../../auth/caller-scope";
import { getAdapterFromDI } from "../../dispatcher/helpers/di";
import { NextlyError } from "../../errors/nextly-error";
import { DOCUMENT_VERSION_KEY } from "../../lib/system-columns";
import { aiCallerOpts, aiCallerUser } from "../../plugins/ai-tasks/registry";
import type { AITaskClaims, AITaskPerson } from "../../plugins/ai-tasks/types";
import { fieldsWritable } from "../../plugins/entry-write-access";
import {
  runAsCalled,
  type PluginCollectionService,
  type ServiceOpts,
} from "../../plugins/service-opts";
import { runReadsInTransaction } from "../../shared/lib/read-transaction-scope";
import { withDraftOnlyWrite } from "../versions/draft-only-write";
import { schemaDraftSplit } from "../versions/draft-split-eligibility";
import { resolvedCollectionView } from "../versions/resolved-collection-view";
import { versionConflictRetries } from "../versions/version-conflict";

import {
  savedKeptBack,
  type AIRunDraftSaveOptions,
  type AIRunDraftSaved,
  type AIRunDraftWriter,
  type AIRunTarget,
} from "./ai-contract";
import { refuseRuledFieldParts } from "./ai-run-field-parts";
import { collectionRecordOf, refuseSharedInLanguage } from "./ai-run-language";

/** The longest machine engine a save may record, as value provenance allows it. */
const ENGINE_MAX = 191;

/** What one run's draft writer is bound to. */
interface RunDraftSources {
  /** The collection service a plugin is handed: every save passes its gate. */
  content: PluginCollectionService;
  /** The run's caller, as a plugin service call names them, in the run's language. */
  asCaller: ServiceOpts;
  /** The run's target entry. */
  target: { collection: string; id: string; field?: string; locale?: string };
  /**
   * Asks again whether the run's caller stands, and whether the run is still
   * going; rejects, before anything is read or written, once either isn't.
   */
  recheck: () => Promise<void>;
}

/** What the check read of the target: the version a save is made against. */
interface Holdable {
  rev: string | null;
  /** The id the entry is stored under, which a field rule is told. */
  storedId: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The refusal of a save that would change what is live. */
function wouldGoLive(collection: string, why: string): NextlyError {
  return NextlyError.conflict({
    reason: "state",
    message:
      "This entry's changes go live as soon as they are saved, so AI can't write a draft to it. Run the task as a suggestion instead.",
    logContext: { reason: "ai-draft-would-go-live", collection, why },
  });
}

/**
 * The fields a save names, checked: plain field names only, never the
 * lifecycle (`status`), the entry's id or a system key (`_rev`, `_provenance`
 * and the rest), which a draft writer sets itself or never at all.
 *
 * @throws NextlyError (`VALIDATION_ERROR`) naming each field refused.
 */
function checkedValues(
  values: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  if (!isRecord(values) || Object.keys(values).length === 0) {
    throw NextlyError.invalidInput({
      message: "A draft names at least one field to save.",
      logContext: { reason: "ai-draft-no-fields" },
    });
  }
  const refused = Object.keys(values).filter(
    name => name.startsWith("_") || name === "id" || name === "status"
  );
  if (refused.length > 0) {
    throw NextlyError.validation({
      errors: refused.map(name => ({
        path: name,
        code: "AI_DRAFT_FIELD_REFUSED",
        message:
          "An AI draft saves content fields only: never the status, the id or a system field.",
      })),
    });
  }
  try {
    // A copy taken now, so a provider changing its object while the save
    // waits changes nothing that is written.
    return structuredClone({ ...values });
  } catch {
    throw NextlyError.invalidInput({
      message: "A draft's values must be plain data.",
      logContext: { reason: "ai-draft-values-not-data" },
    });
  }
}

/**
 * Refuses a save naming a field the caller may not write on this entry,
 * before anything is written: the ordinary save's own field rules, asked as
 * that save would ask them (`fieldsWritable`: as the caller, in the write's
 * language, for the entry's stored id), and any field they would strip
 * refuses the draft.
 * The save itself would leave such a field out without a word; a draft holds
 * what was asked, or nothing.
 *
 * @throws NextlyError (`FORBIDDEN`) naming the fields, never a value.
 */
async function assertWritable(
  collection: string,
  values: Readonly<Record<string, unknown>>,
  asCaller: ServiceOpts,
  storedId: string
): Promise<void> {
  const writable = await writableFields(collection, values, asCaller, storedId);
  const refused = Object.keys(values).filter(field => !writable.has(field));
  if (refused.length > 0) throw draftNotWritable(collection, refused);
}

/**
 * Of `values`' fields, those the caller may set on this entry, whole at
 * every depth: core's one answer to which fields a person may set here
 * (`fieldsWritable`, as a plugin's write check asks it), as the caller
 * resolved as every plugin service call resolves them, told the save's own
 * write language.
 */
async function writableFields(
  collection: string,
  values: Readonly<Record<string, unknown>>,
  asCaller: ServiceOpts,
  storedId: string
): Promise<Set<string>> {
  return new Set(
    await runDetachedFromRequest(() =>
      withRuleLanguage(registeredWriteLanguagesFor(asCaller.locale), () =>
        runAsCalled(asCaller, async resolved =>
          resolved.user === undefined
            ? []
            : fieldsWritable(
                {
                  user: resolved.user,
                  ...(resolved.authenticatedScope === undefined
                    ? {}
                    : { authenticatedScope: resolved.authenticatedScope }),
                },
                { collection, id: storedId },
                { fields: Object.keys(values), data: values }
              )
        )
      )
    )
  );
}

/** The refusal of a draft whose save kept back part of what was asked, never a value. */
function draftKeptBack(
  collection: string,
  fields: readonly string[]
): NextlyError {
  return new NextlyError({
    code: "FORBIDDEN",
    publicMessage: `Part of this draft couldn't be saved, as you may not change all of ${fields.join(", ")}, so nothing was saved.`,
    logContext: { reason: "ai-draft-value-kept-back", collection, fields },
  });
}

/** The refusal of a draft naming fields the caller may not change, never a value. */
function draftNotWritable(
  collection: string,
  refused: readonly string[]
): NextlyError {
  return new NextlyError({
    code: "FORBIDDEN",
    publicMessage: `This draft can't be saved: you may not change ${refused.join(", ")}.`,
    logContext: {
      reason: "ai-draft-field-not-writable",
      collection,
      fields: refused,
    },
  });
}

/**
 * The final guard, inside the draft's own transaction: refuses a save that
 * kept back any part of what was asked. The field rules can answer
 * otherwise at the save than before it (a hook the save runs first may
 * change what a rule reads), and the save strips such a field, or keeps a
 * refused child of a group or a list's row as stored, while it saves the
 * rest. A leaf the draft changed that the save left at its value from
 * before is judged refused ({@link savedKeptBack}), as a refused value is
 * put back as it was. Any other field not stored exactly as asked (what the
 * save's hooks made of the value, say) has the same write check asked again
 * ({@link writableFields}, at every depth): where the caller may still set
 * it, the hooks made what's stored. Thrown inside the transaction, so
 * nothing of the save stands.
 *
 * @throws NextlyError (`FORBIDDEN`) naming the fields, never a value.
 */
async function assertStoredWhole(
  collection: string,
  values: Readonly<Record<string, unknown>>,
  item: unknown,
  previous: Readonly<Record<string, unknown>>,
  asCaller: ServiceOpts,
  storedId: string
): Promise<void> {
  const stored = isRecord(item) ? item : {};
  // A leaf the draft changed that the save left at its value from before:
  // the save's field rules put a value they refuse back as it was, so it is
  // judged refused, failing closed.
  // TODO: precise per-field write refusals from core (`entryWriteRefusals`)
  // replace this inference.
  const keptBack = Object.keys(values).filter(field =>
    savedKeptBack(values[field], previous[field], stored[field])
  );
  if (keptBack.length > 0) throw draftKeptBack(collection, keptBack);
  const differ = Object.keys(values).filter(
    field =>
      !Object.hasOwn(stored, field) ||
      !isDeepStrictEqual(stored[field], values[field])
  );
  if (differ.length === 0) return;
  const asked = Object.fromEntries(differ.map(field => [field, values[field]]));
  const writable = await writableFields(collection, asked, asCaller, storedId);
  const refused = differ.filter(field => !writable.has(field));
  if (refused.length > 0) throw draftNotWritable(collection, refused);
}

/**
 * The collection's view as the system reads its record, refused where no
 * draft could be held on its entries: a Single or a slug the site lacks, or
 * a collection with no draft lifecycle.
 */
async function lifecycleView(
  content: PluginCollectionService,
  collection: string
): Promise<ReturnType<typeof resolvedCollectionView>> {
  const record = await collectionRecordOf(content, collection);
  if (!isRecord(record)) throw wouldGoLive(collection, "not-a-collection");
  const view = resolvedCollectionView(record);
  if (view.status !== true) throw wouldGoLive(collection, "no-draft-lifecycle");
  return view;
}

/** What a check read of the entry: its version, and the id it is stored under. */
function holdableOf(entry: unknown, targetId: string): Holdable {
  const rev = isRecord(entry) ? entry[DOCUMENT_VERSION_KEY] : undefined;
  const storedId = isRecord(entry) ? entry["id"] : undefined;
  return {
    rev: typeof rev === "string" ? rev : null,
    storedId:
      typeof storedId === "string" || typeof storedId === "number"
        ? String(storedId)
        : targetId,
  };
}

/** A save's machine engine: 1 to {@link ENGINE_MAX} characters, or none. */
function checkedEngine(engine: unknown): string | undefined {
  if (engine === undefined) return undefined;
  if (
    typeof engine !== "string" ||
    engine.length === 0 ||
    engine.length > ENGINE_MAX
  ) {
    throw NextlyError.invalidInput({
      message: `A machine engine is 1 to ${ENGINE_MAX} characters.`,
      logContext: { reason: "ai-draft-engine-invalid" },
    });
  }
  return engine;
}

/**
 * What a draft save sends: the values, against the version the check read
 * (anything that moved the entry since, a publish among it, fails the save
 * as stale), and, where the run writes one language, each value recorded as
 * a machine's with its engine, as the site's provenance reads it.
 */
function draftBody(
  written: Readonly<Record<string, unknown>>,
  rev: string | null,
  engine: string | undefined,
  locale: string | undefined
): Record<string, unknown> {
  return {
    ...written,
    ...(rev === null ? {} : { [DOCUMENT_VERSION_KEY]: rev }),
    ...(engine === undefined || locale === undefined
      ? {}
      : {
          _provenance: Object.fromEntries(
            Object.keys(written).map(field => [
              field,
              { origin: "machine", engine },
            ])
          ),
        }),
  };
}

/** A save's answer: the entry, the version it now has, and the versions it recorded. */
function savedOf(
  id: string,
  item: unknown,
  versions: AIRunDraftSaved["versions"]
): AIRunDraftSaved {
  const after = isRecord(item) ? item[DOCUMENT_VERSION_KEY] : undefined;
  return Object.freeze({
    id,
    rev: typeof after === "string" ? after : null,
    versions,
  });
}

/**
 * The run's draft writer over `sources`. Each call asks `recheck` first, so
 * a caller who no longer stands, or a run that has ended, saves nothing.
 *
 * A save is held when the target's collection has the draft lifecycle
 * (`status`) and either keeps a working draft beside a published entry (the
 * split) or the entry isn't published yet. Every other save would change a
 * live document, and is refused. The check reads the entry as the caller, so
 * a caller who may not read it is refused as missing, and its version is
 * what the save is made against: a target published or edited between the
 * check and the write fails the write as stale rather than going live.
 */
function createRunDraftWriter(sources: RunDraftSources): AIRunDraftWriter {
  const { content, asCaller, target, recheck } = sources;

  const holdable = async (): Promise<Holdable> => {
    await recheck();
    const view = await lifecycleView(content, target.collection);
    // The entry as the caller reads it: refused as missing where they may
    // not, as their own REST read would be.
    const entry: unknown = await runDetachedFromRequest(() =>
      content.findEntryById(target.collection, target.id, asCaller)
    );
    if (
      isRecord(entry) &&
      entry["status"] === "published" &&
      !(await schemaDraftSplit(view)).eligible
    ) {
      throw wouldGoLive(target.collection, "published-without-drafts");
    }
    return holdableOf(entry, target.id);
  };

  // The version the run's check read, before a model was asked, and then
  // the one its own last save left: a draft is saved against it, so a save
  // another writer made meanwhile fails the draft as stale rather than being
  // written over by an answer made without it.
  let pinned: string | null | undefined;

  const writer: AIRunDraftWriter = {
    check: async () => {
      pinned = (await holdable()).rev;
      // The field the run names, refused before a model is asked where its
      // parts have edit rules of their own.
      if (target.field !== undefined) {
        await refuseRuledFieldParts(target.collection, [target.field]);
      }
    },
    save: async (
      values: Readonly<Record<string, unknown>>,
      options?: AIRunDraftSaveOptions
    ): Promise<AIRunDraftSaved> => {
      const written = checkedValues(values);
      const engine = checkedEngine(options?.machineEngine);
      // Asked again, so a caller who no longer stands, or a target that would
      // now go live, saves nothing; the version is the pinned one where the
      // run checked first.
      const fresh = await holdable();
      const rev = pinned === undefined ? fresh.rev : pinned;
      const { storedId } = fresh;
      // A draft in one language saves that language's part alone: a value
      // for a field every language shares is refused before anything is
      // written.
      await refuseSharedInLanguage(content, target, Object.keys(written));
      // A field whose parts have edit rules of their own, refused before
      // anything is written.
      await refuseRuledFieldParts(target.collection, Object.keys(written));
      // Refused up front, by the save's own field rules, so the one save
      // below writes every value asked or none.
      await assertWritable(target.collection, written, asCaller, storedId);
      const body = draftBody(written, rev, engine, target.locale);
      // The editable values as they stand before the save (the working
      // draft where one is held), what the save puts a refused value back
      // to, for the guard after it.
      const before: unknown = await runDetachedFromRequest(() =>
        content.findEntryById(target.collection, storedId, {
          ...asCaller,
          withWorkingDraft: true,
        })
      );
      // Outside the request it may be made inside, as the run's reads are:
      // the save names the caller's own scope, and no request's other. One
      // save: its hooks run once.
      // Held to a draft in the save itself: a hook that sets `status` to
      // published has the save refused, on its final data, before anything
      // is written. The save and its hold name the entry by its stored id,
      // the one spelling the hold is matched by: a target spelled otherwise
      // (another case, where the database compares ids without it) names the
      // same entry, and must not slip past the hold.
      // One transaction, the save and the guard after it: a save that kept
      // back any part of what was asked is undone whole. Tried again whole
      // where it loses a version-number race, as the save alone would be.
      const saveWhole = async () => {
        const saved = await withDraftOnlyWrite(
          { collection: target.collection, entryId: storedId },
          () => content.updateEntry(target.collection, storedId, body, asCaller)
        );
        await assertStoredWhole(
          target.collection,
          written,
          (saved as { item?: unknown }).item,
          isRecord(before) ? before : {},
          asCaller,
          storedId
        );
        return saved;
      };
      // No transaction to hold it, no draft: a save the guard couldn't undo
      // is refused rather than made.
      const adapter = getAdapterFromDI();
      if (adapter === undefined) {
        throw NextlyError.serviceUnavailable({
          logContext: { reason: "ai-draft-no-transaction" },
        });
      }
      // Every read the save and the guard make runs on the transaction too
      // (`runReadsInTransaction`), as plain reads that take no row lock, as
      // they take none made alone: on PostgreSQL and MySQL a read from the
      // pool would run on another connection, blind to what the save wrote.
      const result = await runDetachedFromRequest(() =>
        adapter.transaction(
          tx => runReadsInTransaction(tx, () => saveWhole(), "none"),
          versionConflictRetries()
        )
      );
      const item: unknown = (result as { item?: unknown }).item;
      const saved = savedOf(target.id, item, result.versions ?? []);
      // A later save of the same run is judged against what this one left.
      // A response may publish no version (`savedOf` answers null, as for a
      // row whose id a hook rewrote); the later save then sends none, and
      // core refuses an update that names no version and no overwrite
      // (`VERSION_REQUIRED`, `versionCheckFor`), so it is refused, never made
      // unpinned over a save that landed in between.
      pinned = saved.rev;
      return saved;
    },
  };
  return Object.freeze(writer);
}

/** The caller a run's draft writer saves as, as the run captured them. */
export interface RunDraftCaller {
  person: AITaskPerson;
  scope: AuthenticatedScope | null;
  claims: AITaskClaims;
}

/**
 * A run's draft writer over `content`: saves as the caller the run was asked
 * for, judged as the run's reader judges them (the person, their key's own
 * scope, their claims), into the run's target entry and language alone.
 */
export function runDraftWriter(
  content: PluginCollectionService,
  asked: RunDraftCaller,
  recheck: () => Promise<void>,
  target: AIRunTarget | null
): AIRunDraftWriter | undefined {
  // Only one entry is ever written to: a run on a whole collection or a
  // Single has no writer.
  if (target?.id === undefined) return undefined;
  const { person, scope, claims } = asked;
  return createRunDraftWriter({
    content,
    asCaller: aiCallerOpts(aiCallerUser(person, claims), scope, target.locale),
    target: { ...target, id: target.id },
    recheck,
  });
}
