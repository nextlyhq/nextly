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
import {
  registeredWriteLanguagesFor,
  withRuleLanguage,
} from "../../auth/access/rule-language";
import type { AuthenticatedScope } from "../../auth/authenticated-scope";
import { runDetachedFromRequest } from "../../auth/caller-scope";
import { getConfigFromDI } from "../../dispatcher/helpers/di";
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
import { addressableFields } from "../../shared/addressable-fields";
import { withDraftOnlyWrite } from "../versions/draft-only-write";
import { schemaDraftSplit } from "../versions/draft-split-eligibility";
import { resolvedCollectionView } from "../versions/resolved-collection-view";

import {
  fieldPartsHaveEditRules,
  type AIRunDraftSaveOptions,
  type AIRunDraftSaved,
  type AIRunDraftWriter,
  type AIRunTarget,
} from "./ai-contract";
import { collectionRecordOf, refuseSharedInLanguage } from "./ai-run-language";

/**
 * Refuses, before anything is written, a draft into a field whose parts
 * have edit rules of their own ({@link fieldPartsHaveEditRules}): a field
 * group's fields the save would judge by themselves, keeping a refused part
 * as stored while it saves the rest, which the write check before the save
 * doesn't ask. A draft holds what was asked, or nothing.
 *
 * TODO: goes away once core judges field-group child rules through its
 * per-field write refusals (`entryWriteRefusals`), when the write check
 * before the save judges them too.
 *
 * @throws NextlyError (`FORBIDDEN`) naming the fields, never a value.
 */
async function refuseRuledParts(
  content: PluginCollectionService,
  collection: string,
  names: readonly string[]
): Promise<void> {
  const record = await collectionRecordOf(content, collection);
  const fields = addressableFields(isRecord(record) ? record["fields"] : []);
  const fieldGroups = getConfigFromDI()?.fieldGroups ?? [];
  const ruled = names.filter(name =>
    fieldPartsHaveEditRules(
      fields.find(each => isRecord(each) && each["name"] === name),
      fieldGroups
    )
  );
  if (ruled.length > 0) {
    throw new NextlyError({
      code: "FORBIDDEN",
      publicMessage:
        "AI can't fill this field yet, because some of its parts have their own edit rules.",
      logContext: {
        reason: "ai-draft-field-parts-ruled",
        collection,
        fields: ruled,
      },
    });
  }
}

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
  // Core's one answer to which fields a person may set here
  // (`fieldsWritable`, as a plugin's write check asks it), as the caller
  // resolved as every plugin service call resolves them, told the save's own
  // write language.
  const writable = new Set(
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
  const refused = Object.keys(values).filter(field => !writable.has(field));
  if (refused.length > 0) {
    throw new NextlyError({
      code: "FORBIDDEN",
      publicMessage: `This draft can't be saved: you may not change ${refused.join(", ")}.`,
      logContext: {
        reason: "ai-draft-field-not-writable",
        collection,
        fields: refused,
      },
    });
  }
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

  const writer: AIRunDraftWriter = {
    check: async () => {
      await holdable();
      // The field the run names, refused before a model is asked where its
      // parts have edit rules of their own.
      if (target.field !== undefined) {
        await refuseRuledParts(content, target.collection, [target.field]);
      }
    },
    save: async (
      values: Readonly<Record<string, unknown>>,
      options?: AIRunDraftSaveOptions
    ): Promise<AIRunDraftSaved> => {
      const written = checkedValues(values);
      const engine = checkedEngine(options?.machineEngine);
      const { rev, storedId } = await holdable();
      // A draft in one language saves that language's part alone: a value
      // for a field every language shares is refused before anything is
      // written.
      await refuseSharedInLanguage(content, target, Object.keys(written));
      // A field whose parts have edit rules of their own, refused before
      // anything is written.
      await refuseRuledParts(content, target.collection, Object.keys(written));
      // Refused up front, by the save's own field rules, so the one save
      // below writes every value asked or none.
      await assertWritable(target.collection, written, asCaller, storedId);
      const body = draftBody(written, rev, engine, target.locale);
      // Outside the request it may be made inside, as the run's reads are:
      // the save names the caller's own scope, and no request's other. One
      // save: its hooks run once.
      // Held to a draft in the save itself: a hook that sets `status` to
      // published has the save refused, on its final data, before anything
      // is written. The save and its hold name the entry by its stored id,
      // the one spelling the hold is matched by: a target spelled otherwise
      // (another case, where the database compares ids without it) names the
      // same entry, and must not slip past the hold.
      const result = await runDetachedFromRequest(() =>
        withDraftOnlyWrite(
          { collection: target.collection, entryId: storedId },
          () => content.updateEntry(target.collection, storedId, body, asCaller)
        )
      );
      const item: unknown = (result as { item?: unknown }).item;
      return savedOf(target.id, item, result.versions ?? []);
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
