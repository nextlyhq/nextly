/**
 * The template actions about one entry: picking which of its collection's
 * templates draws it (`pick-entry-template`), turning its existing own design
 * into a named alternate it then picks (`make-entry-design-a-template`), and
 * removing that own design (`remove-entry-design`). Nothing gives an entry a
 * new own design any more. Run by the template actions route.
 *
 * @experimental Settles when collection templates ship.
 * @module templates/template-entry-actions
 */
import {
  mayWriteEntry,
  NextlyError,
  PENDING_CHANGE_KEY,
  type PluginCollectionTransaction,
} from "@nextlyhq/plugin-sdk";

import {
  entryDesignKey,
  TEMPLATE_ALTERNATE_OF_FIELD,
  TEMPLATE_COLLECTION_FIELD,
  TEMPLATE_ENTRY_COLLECTION_FIELD,
  TEMPLATE_ENTRY_FIELD,
  TEMPLATE_ENTRY_ID_FIELD,
} from "../collections/templates";
import {
  actingCaller,
  asCaller,
  type ActionAnswer,
} from "../composition-route-kit";
import { asOverwrite } from "../document-version";
import { JUDGEMENT_CONTEXT, judgeInTransaction } from "../judged-writes";

import { MAKE_TEMPLATE_CONTEXT } from "./entry-designs";
import {
  deleteRefusals,
  dryRunAnswer,
  entryAsCaller,
  entryTitle,
  everPublished,
  idOf,
  refusalMessages,
  refusedAction,
  summaryOf,
  templateWhere,
  titleFieldOf,
  type TemplateActionsContext,
} from "./template-action-kit";
import type {
  TemplateAction,
  TemplateActionResult,
  TemplateSummary,
} from "./template-actions-contract";
import {
  ASKED_BEFORE_CONTEXT,
  noDefaultMessage,
  sameNameProblem,
  templateCollectionProblem,
  type TemplateGuardSetup,
} from "./template-guard";
import { notAnAlternate, writePick } from "./template-picks";

/**
 * `pick-entry-template`: record which of its collection's templates the
 * entry is drawn with, an alternate by id or the default as none. Asked of
 * the person as an update of the entry is asked (`mayWriteEntry`): picking an
 * entry's template is part of editing it, as choosing a post's template is,
 * so it needs no right on templates. The alternate is read as the system: an
 * author who may edit the entry picks among every template of its collection.
 */
export async function pickEntryTemplate(
  ctx: TemplateActionsContext,
  action: Extract<TemplateAction, { kind: "pick-entry-template" }>,
  dryRun: boolean,
  guard: TemplateGuardSetup
): Promise<ActionAnswer<TemplateActionResult>> {
  // Preconditions first: the type-level right, then this entry's update gate,
  // its row filter included, before anything about templates is read.
  const by = await actingCaller(ctx, [["update", action.collection]], {
    anyEntry: true,
  });
  if (!(await mayPickFor(ctx, action.collection, action.entry))) {
    throw NextlyError.forbidden({
      logContext: { reason: "template-pick-not-granted" },
    });
  }
  const templates = guard.templatesCollection;
  const picked =
    action.template === null
      ? await templateWhere(
          templates,
          { [TEMPLATE_COLLECTION_FIELD]: { equals: action.collection } },
          "all"
        )
      : await templateWhere(
          templates,
          { id: { equals: action.template } },
          "all"
        );
  const refusal =
    action.template !== null &&
    (picked === null ||
      picked[TEMPLATE_ALTERNATE_OF_FIELD] !== action.collection)
      ? notAnAlternate(action.collection)
      : null;
  const bare: TemplateSummary = {
    ...(action.template === null ? {} : { id: action.template }),
    title: "",
    collection: action.collection,
    entry: action.entry,
    status: "draft",
  };
  // A template that is none of the collection's is named back as asked,
  // never as stored: the caller may edit this entry, not read any template.
  const asked = refusal === null ? summaryOf(picked, bare) : bare;
  if (refusal !== null) {
    if (!dryRun) throw refusal;
    return dryRunAnswer(
      "pick-entry-template",
      asked,
      refusalMessages(refusal),
      by
    );
  }
  if (dryRun) return dryRunAnswer("pick-entry-template", asked, [], by);
  await withPickRetried(() =>
    ctx.services.collections.withTransaction(tx =>
      writePick(guard.picks, tx, {
        collection: action.collection,
        entry: action.entry,
        template: action.template,
      })
    )
  );
  return {
    message: "The entry's template was picked.",
    item: {
      dryRun: false,
      kind: "pick-entry-template",
      template: asked,
      refusals: [],
      by,
    },
  };
}

/**
 * Whether the person may pick the entry's template: whether they may update
 * this entry, its row filter included, as the update itself would ask. An
 * entry they may not write, or one that is not there, answers no.
 */
async function mayPickFor(
  ctx: TemplateActionsContext,
  collection: string,
  entry: string
): Promise<boolean> {
  const caller = ctx.caller;
  if (caller === null) return false;
  return mayWriteEntry(await caller.identity(), { collection, id: entry });
}

/**
 * Run a pick's write, once more where it lost a race at the unique key of
 * the entry's pick: the winner has committed by then, so the second run finds
 * its row and changes it, and the newest pick is the one kept.
 */
async function withPickRetried(write: () => Promise<unknown>): Promise<void> {
  try {
    await write();
  } catch (error) {
    if (!NextlyError.isCode(error, "DUPLICATE")) throw error;
    await write();
  }
}

/**
 * `make-entry-design-a-template`: turn the entry's own design into a named
 * alternate of its collection, in place, so its blocks, drafts and history
 * stay, and have the entry pick it, in one transaction, so the site draws
 * the entry as it did. Needs the rights giving an entry its own design
 * needed, creating templates, and updating them, since the row is changed;
 * the entry is read as the caller, so a caller who may not read it learns
 * nothing of its design.
 */
export async function makeEntryDesignATemplate(
  ctx: TemplateActionsContext,
  action: Extract<TemplateAction, { kind: "make-entry-design-a-template" }>,
  dryRun: boolean,
  guard: TemplateGuardSetup
): Promise<ActionAnswer<TemplateActionResult>> {
  const templates = guard.templatesCollection;
  const by = await actingCaller(
    ctx,
    [
      ["create", templates],
      ["update", templates],
    ],
    { anyEntry: true }
  );
  // The entry's pick changes with it, so this entry's own update gate too.
  if (!(await mayPickFor(ctx, action.collection, action.entry))) {
    throw NextlyError.forbidden({
      logContext: { reason: "make-template-not-granted" },
    });
  }
  const title = await designTitle(ctx, action);
  const { held, id } = await heldDesign(templates, action);
  const asked: TemplateSummary = {
    id,
    title,
    collection: action.collection,
    status: held.status === "published" ? "published" : "draft",
    alternate: true,
  };
  const refusals = await makeTemplateRefusals(
    action.collection,
    title,
    id,
    guard
  );
  if (refusals.length > 0) {
    if (!dryRun) throw refusedAction(refusals);
    return dryRunAnswer("make-entry-design-a-template", asked, refusals, by);
  }
  const collections = ctx.services.collections;
  // The live row itself, written as published where it is published, so
  // the write moves the row the site reads rather than a working draft over
  // it. A design with a working draft waiting is refused, read on the
  // write's own transaction: publishing the row would take those unfinished
  // edits live with it.
  const data = asOverwrite({
    title,
    [TEMPLATE_ENTRY_FIELD]: null,
    [TEMPLATE_ENTRY_COLLECTION_FIELD]: null,
    [TEMPLATE_ENTRY_ID_FIELD]: null,
    [TEMPLATE_ALTERNATE_OF_FIELD]: action.collection,
    ...(held.status === "published" ? { status: "published" } : {}),
  });
  const convert = async (tx: PluginCollectionTransaction) => {
    if (await hasWaitingDraft(guard, tx, id)) throw waitingDraftRefusal();
    return collections.updateEntryInTransaction(tx, templates, id, data, {
      ...asCaller(ctx),
      context: {
        [ASKED_BEFORE_CONTEXT]: true,
        [MAKE_TEMPLATE_CONTEXT]: true,
        ...(dryRun ? { [JUDGEMENT_CONTEXT]: true } : {}),
      },
    });
  };
  if (dryRun) {
    const judged = await judgeInTransaction(
      run => collections.withTransaction(run),
      convert
    );
    return dryRunAnswer(
      "make-entry-design-a-template",
      asked,
      judged.refusal === null ? [] : judged.refusal.messages,
      by
    );
  }
  await collections.withTransaction(async tx => {
    await convert(tx);
    // The entry picks what it is now drawn with, so the site draws it as
    // before: the design it had, now a template of its collection.
    await writePick(guard.picks, tx, {
      collection: action.collection,
      entry: action.entry,
      template: id,
    });
  });
  return {
    message: "The entry's design was made a template.",
    item: {
      dryRun: false,
      kind: "make-entry-design-a-template",
      template: asked,
      refusals: [],
      by,
    },
  };
}

/**
 * Why an own design cannot be made a template of `collection` named
 * `title`, in the guard's words: a collection that may not have a template,
 * one with no default to be an alternate to, or one whose default is not
 * published, since an alternate draws only entries the default makes pages,
 * and the entry would stop being one; or a name another of its templates has.
 */
async function makeTemplateRefusals(
  collection: string,
  title: string,
  self: string,
  guard: TemplateGuardSetup
): Promise<string[]> {
  const problem = await templateCollectionProblem(
    collection,
    guard.readCollection,
    guard.ownCollections()
  );
  if (problem !== null) return [problem];
  const fallback = await templateWhere(
    guard.templatesCollection,
    { [TEMPLATE_COLLECTION_FIELD]: { equals: collection } },
    "all"
  );
  if (fallback === null) return [noDefaultMessage(collection)];
  if (!(await everPublished(guard.templatesCollection, idOf(fallback) ?? ""))) {
    return [
      `The collection "${collection}"'s default template is not published yet. Publish it first: an entry is a page while its collection's default template is published.`,
    ];
  }
  const taken = sameNameProblem(
    collection,
    title,
    await guard.templatesOf(collection),
    self
  );
  return taken === null ? [] : [taken];
}

/**
 * Whether template `id` holds a working draft not yet published, read on
 * `tx` with a shared lock, so a save of one meanwhile waits for the write.
 */
async function hasWaitingDraft(
  guard: TemplateGuardSetup,
  tx: PluginCollectionTransaction,
  id: string
): Promise<boolean> {
  const found = await guard.picks.list(tx, guard.templatesCollection, {
    where: { id: { equals: id }, [PENDING_CHANGE_KEY]: true },
    pagination: { limit: 1 },
    depth: 0,
  });
  return found.data.length > 0;
}

/** The refusal of making a template of a design with unpublished changes. */
function waitingDraftRefusal(): NextlyError {
  return refusedAction([
    "This design has unpublished changes. Publish or discard them first, so the template is made from the design the site shows.",
  ]);
}

/**
 * The name an own design made a template takes: the one the action gives,
 * or its entry's title. The entry is read as the caller, its id and title
 * field alone, and a caller who may not read it is answered not found.
 */
async function designTitle(
  ctx: TemplateActionsContext,
  action: {
    readonly collection: string;
    readonly entry: string;
    readonly title?: string;
  }
): Promise<string> {
  const titleField =
    action.title === undefined
      ? await titleFieldOf(ctx, action.collection)
      : null;
  const entry = await entryAsCaller(
    ctx,
    action.collection,
    action.entry,
    titleField
  );
  if (entry === null) {
    throw NextlyError.notFound({
      logContext: { reason: "entry-design-missing-entry" },
    });
  }
  return action.title ?? entryTitle(entry, titleField, action.entry);
}

/**
 * The entry's own design, read as the system in any state by the unique key
 * its entry makes, and its id; not found where the entry has none.
 */
async function heldDesign(
  templates: string,
  entry: { readonly collection: string; readonly entry: string }
): Promise<{ held: Record<string, unknown>; id: string }> {
  const held = await templateWhere(
    templates,
    {
      [TEMPLATE_ENTRY_FIELD]: {
        equals: entryDesignKey(entry.collection, entry.entry),
      },
    },
    "all"
  );
  const id = held === null ? undefined : idOf(held);
  if (held === null || id === undefined) {
    throw NextlyError.notFound({
      logContext: { reason: "entry-design-missing" },
    });
  }
  return { held, id };
}

/**
 * `remove-entry-design`: delete the entry's own design, as the caller, so
 * the entry is drawn with its collection's template again.
 */
export async function removeEntryDesign(
  ctx: TemplateActionsContext,
  action: Extract<TemplateAction, { kind: "remove-entry-design" }>,
  dryRun: boolean,
  guard: TemplateGuardSetup
): Promise<ActionAnswer<TemplateActionResult>> {
  const templates = guard.templatesCollection;
  const by = await actingCaller(ctx, [["delete", templates]], {
    anyEntry: true,
  });
  // The entry read as the caller first, as giving one a design reads it: a
  // caller who may not read the entry learns nothing of its design, and
  // removes none.
  if (
    (await entryAsCaller(ctx, action.collection, action.entry, null)) === null
  ) {
    throw NextlyError.notFound({
      logContext: { reason: "entry-design-missing-entry" },
    });
  }
  const { held, id } = await heldDesign(templates, action);
  const asked = summaryOf(held, {
    title: "",
    collection: action.collection,
    entry: action.entry,
    status: "draft",
  });
  const collections = ctx.services.collections;
  if (dryRun) {
    return dryRunAnswer(
      "remove-entry-design",
      asked,
      await deleteRefusals(ctx, templates, id),
      by
    );
  }
  await collections.deleteEntry(templates, id, asCaller(ctx));
  return {
    message: "The entry's own design was removed.",
    item: {
      dryRun: false,
      kind: "remove-entry-design",
      template: asked,
      refusals: [],
      by,
    },
  };
}
