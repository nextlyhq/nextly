/**
 * `POST /templates/actions`: the actions an author takes on a collection's
 * template, offered to an API client one at a time, each with a dry run.
 *
 * - **create-template** gives a collection a template, always a draft,
 *   from the start asked (Article by default where the collection has a
 *   title field, else Blank): Article is filled once with a layout connected
 *   to the collection's own fields (`article-start`), Blank is empty. The
 *   collection's first is its default, made with the address asked where
 *   the caller may manage template routing, which is asked before anything
 *   else; a later one is a named alternate, with no address of its own.
 *   Refused when the collection cannot have one, when the name is one of its
 *   templates' already, naming it, or when the address is one the guard
 *   would refuse.
 * - **publish-template** publishes a template, its working draft included,
 *   as the editor's Publish does.
 * - **delete-template** deletes a template by id, a collection's default,
 *   an alternate or an entry's own design; its dry run answers which, and
 *   for an alternate how many entries picked it, so the admin can say what
 *   the delete means before it is confirmed. A default is not deleted while
 *   its collection has an alternate.
 * - **pick-entry-template** records which of its collection's templates an
 *   entry is drawn with, for a person who may update the entry.
 * - **make-entry-design-a-template** turns an entry's existing own design
 *   into a named alternate the entry then picks.
 * - **set-template-address** sets, changes or removes the address a
 *   collection's entries are served at, stored on its template. The routing
 *   permission is asked before anything else; the address is then judged in
 *   the guard's own words. A published template's entries move as the write
 *   commits, and the answer says how many wait for an address another
 *   document holds.
 *
 * Each is checked and written as the caller. Nothing here decides what the
 * site accepts that its own write path decides already: the write is judged
 * by core's rights and the templates collection's guard, exactly as an
 * admin save is, and a dry run makes that write and rolls it back (see
 * `judged-writes`). What this route adds before writing are the caller's
 * rights, asked first, and the same eligibility and holder checks the guard
 * makes, so an apply refuses up front, in the same words, what the write
 * would refuse; and, when two creates race past those checks to the unique
 * index, the name of the template that won.
 *
 * @experimental Settles when collection templates ship.
 * @module templates/template-actions-route
 */
import type { BlockDocument, ListFields } from "@nextlyhq/blocks-engine";
import {
  templateActionJsonSchema,
  templateActionSchema,
} from "@nextlyhq/builder/ops";
import {
  getCachedNextly,
  mayWriteEntry,
  NextlyError,
  PENDING_CHANGE_KEY,
  readableTitleText,
  respondMutation,
  type PluginCollectionTransaction,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { z } from "nextly/zod";

import {
  entryDesignKey,
  TEMPLATE_ALTERNATE_OF_FIELD,
  TEMPLATE_COLLECTION_FIELD,
  TEMPLATE_CONTENT_FIELD,
  TEMPLATE_ENTRY_COLLECTION_FIELD,
  TEMPLATE_ENTRY_FIELD,
  TEMPLATE_ENTRY_ID_FIELD,
} from "../collections/templates";
import {
  actingCaller,
  asCaller,
  parsedWith,
  readJsonBody,
  readOrNull,
  requestJsonSchema,
  type ActionAnswer,
  type CompositionRouteContext,
} from "../composition-route-kit";
import {
  asOverwrite,
  documentVersionOf,
  withVersionFrom,
} from "../document-version";
import { titleFieldIn } from "../entries-route";
import { emptyBlockDocument } from "../fields/blocks-document";
import { listFieldsFrom } from "../fields/list-query-judgement";
import {
  JUDGEMENT_CONTEXT,
  judgeInTransaction,
  judgeUpdate,
} from "../judged-writes";
import { readingAsUser } from "../library-route";

import {
  articleStartOf,
  startReadsVisitorFields,
  type ArticleStart,
} from "./article-start";
import { isAlternate, MAKE_TEMPLATE_CONTEXT } from "./entry-designs";
import {
  TEMPLATE_ACTIONS_ROUTE_PATH,
  type TemplateAction,
  type TemplateActionRequest,
  type TemplateActionResult,
  type TemplateStart,
  type TemplateSummary,
} from "./template-actions-contract";
import {
  addressCollectionProblem,
  addressHolderProblem,
  ASKED_BEFORE_CONTEXT,
  noDefaultMessage,
  sameNameProblem,
  secondTemplateRefusal,
  templateCollectionProblem,
  type MayReadTemplate,
  type TemplateGuardSetup,
} from "./template-guard";
import {
  defaultWithAlternates,
  notAnAlternate,
  writePick,
} from "./template-picks";
import { PICK_TEMPLATE_FIELD } from "./template-picks-contract";
import {
  publishReachOf,
  reachedEntries,
  type PublishReachReads,
} from "./template-publish-reach";
import {
  addressRefusal,
  heldAddressMessage,
  servedAddressOf,
  storedAddressOf,
  storedAddressProblem,
  TEMPLATE_ADDRESS_FIELD,
  TEMPLATE_ROUTING_ASK,
} from "./template-routing";

/**
 * The request around the action. The action itself is parsed by the
 * builder's published schema, so the route and any client validating against
 * `@nextlyhq/builder/ops` refuse the same actions.
 */
const TemplateActionEnvelope = z.strictObject({
  action: z.unknown(),
  dryRun: z.boolean().optional(),
});

/** The JSON Schema of a template action request, as the route parses it. */
export function templateActionRequestJsonSchema(): Record<string, unknown> {
  return requestJsonSchema(TemplateActionEnvelope, templateActionJsonSchema());
}

/**
 * A template action request read from outside input: a route body, or what a
 * caller of the service passed. Refused with the path of each problem.
 */
export function templateActionRequestOf(raw: unknown): TemplateActionRequest {
  const envelope = parsedWith(raw, TemplateActionEnvelope);
  return {
    action: parsedWith(envelope.action, templateActionSchema, "action"),
    ...(envelope.dryRun === undefined ? {} : { dryRun: envelope.dryRun }),
  };
}

/** The context the template actions run with. */
export type TemplateActionsContext = CompositionRouteContext & {
  services: {
    collections: Pick<
      PluginRouteContext["services"]["collections"],
      "getCollection" | "deleteEntry" | "deleteEntryInTransaction"
    >;
  };
};

/**
 * What the template actions are built with: the guard's own lookups, so the
 * route asks the questions the write's guard asks with the same functions.
 * Resolved per call, since they need the installed plugin.
 */
export interface TemplateActionsSetup extends PublishReachReads {
  readonly guard: () => TemplateGuardSetup;
  /**
   * How many of `collection`'s entries wait for an address another document
   * holds, as last committed.
   */
  readonly waitingEntries: (collection: string) => Promise<number>;
}

/** Run one template action, for the route and the service alike. */
export async function runTemplateAction(
  ctx: TemplateActionsContext,
  request: TemplateActionRequest,
  setup: TemplateActionsSetup
): Promise<ActionAnswer<TemplateActionResult>> {
  const guard = setup.guard();
  const action = request.action;
  const dryRun = request.dryRun === true;
  switch (action.kind) {
    case "create-template":
      return createTemplate(ctx, action, dryRun, guard);
    case "publish-template":
      return publishTemplate(ctx, action, dryRun, guard, setup);
    case "pick-entry-template":
      return pickEntryTemplate(ctx, action, dryRun, guard);
    case "make-entry-design-a-template":
      return makeEntryDesignATemplate(ctx, action, dryRun, guard);
    case "remove-entry-design":
      return removeEntryDesign(ctx, action, dryRun, guard);
    case "delete-template":
      return deleteTemplate(ctx, action, dryRun, guard);
    case "set-template-address":
      return setTemplateAddress(ctx, action, dryRun, guard, setup);
  }
}

/**
 * The where filter the Direct API's `find` takes, read off the plugin SDK's
 * own handle to it, so the plugin names no core query type.
 */
type FindWhere = NonNullable<
  Parameters<Awaited<ReturnType<typeof getCachedNextly>>["find"]>[0]["where"]
>;

/** One stored template found as the system, in any state, or `null`. */
async function templateWhere(
  templates: string,
  where: FindWhere,
  status: "all" | "published"
): Promise<Record<string, unknown> | null> {
  const found = await (
    await getCachedNextly()
  ).find({
    collection: templates,
    where,
    limit: 1,
    overrideAccess: true,
    status,
    depth: 0,
  });
  return recordOf(found.items[0]);
}

/**
 * `pick-entry-template`: record which of its collection's templates the
 * entry is drawn with, an alternate by id or the default as none. Asked of
 * the person as an update of the entry is asked (`mayWriteEntry`): picking an
 * entry's template is part of editing it, as choosing a post's template is,
 * so it needs no right on templates. The alternate is read as the system: an
 * author who may edit the entry picks among every template of its collection.
 */
async function pickEntryTemplate(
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
  const asked: TemplateSummary = summaryOf(picked, {
    ...(action.template === null ? {} : { id: action.template }),
    title: "",
    collection: action.collection,
    entry: action.entry,
    status: "draft",
  });
  const refusal =
    action.template !== null &&
    (picked === null ||
      picked[TEMPLATE_ALTERNATE_OF_FIELD] !== action.collection)
      ? notAnAlternate(action.collection)
      : null;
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
async function makeEntryDesignATemplate(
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
  const title = await designTitle(ctx, action);
  const key = entryDesignKey(action.collection, action.entry);
  const held = await templateWhere(
    templates,
    { [TEMPLATE_ENTRY_FIELD]: { equals: key } },
    "all"
  );
  const id = held === null ? undefined : idOf(held);
  if (held === null || id === undefined) {
    throw NextlyError.notFound({
      logContext: { reason: "entry-design-missing" },
    });
  }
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
 * `remove-entry-design`: delete the entry's own design, as the caller, so
 * the entry is drawn with its collection's template again.
 */
async function removeEntryDesign(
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
  const held = await templateWhere(
    templates,
    {
      [TEMPLATE_ENTRY_FIELD]: {
        equals: entryDesignKey(action.collection, action.entry),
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
  const asked = summaryOf(held, {
    title: "",
    collection: action.collection,
    entry: action.entry,
    status: "draft",
  });
  const collections = ctx.services.collections;
  if (dryRun) {
    const judged = await judgeInTransaction(
      run => collections.withTransaction(run),
      (tx: PluginCollectionTransaction) =>
        collections.deleteEntryInTransaction(tx, templates, id, {
          ...asCaller(ctx),
          context: { [JUDGEMENT_CONTEXT]: true },
        })
    );
    return dryRunAnswer(
      "remove-entry-design",
      asked,
      judged.refusal === null ? [] : judged.refusal.messages,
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

/**
 * `delete-template`: delete one template, as the caller. A collection's
 * default takes its collection's entries off the site, but for those with
 * their own design, and is refused while the collection has an alternate;
 * an alternate returns the entries that picked it to the default, and its
 * answer says how many they are; an own design returns its entry to the
 * template. The row is read as the caller first, so a caller who may not see
 * it learns nothing of it, and its summary says which it is.
 */
async function deleteTemplate(
  ctx: TemplateActionsContext,
  action: Extract<TemplateAction, { kind: "delete-template" }>,
  dryRun: boolean,
  guard: TemplateGuardSetup
): Promise<ActionAnswer<TemplateActionResult>> {
  const templates = guard.templatesCollection;
  // Preconditions first: the right to delete templates at all, then whether
  // the caller may read this one.
  const by = await actingCaller(ctx, [["delete", templates]], {
    anyEntry: true,
  });
  const row = recordOf(
    await readOrNull(async () =>
      (await getCachedNextly()).findByID({
        collection: templates,
        id: action.id,
        ...(await readingAsUser(ctx)),
        status: "all",
        depth: 0,
      })
    )
  );
  if (row === null) {
    throw NextlyError.notFound({
      logContext: { reason: "template-action-missing-template" },
    });
  }
  // An own design names its entry, so it is deleted only by a caller who may
  // read that entry, as `remove-entry-design` asks: one who may not is told
  // nothing of the design, the dry run included.
  const entryCollection = row[TEMPLATE_ENTRY_COLLECTION_FIELD];
  const entryId = row[TEMPLATE_ENTRY_ID_FIELD];
  if (
    typeof entryCollection === "string" &&
    entryCollection !== "" &&
    typeof entryId === "string" &&
    entryId !== "" &&
    (await entryAsCaller(ctx, entryCollection, entryId, null)) === null
  ) {
    throw NextlyError.notFound({
      logContext: { reason: "template-action-missing-template" },
    });
  }
  const asked = summaryOf(row, {
    id: action.id,
    title: "",
    collection: "",
    status: "draft",
  });
  // What the delete means beside the row: how many entries an alternate
  // draws, which fall back to the default, and whether a default still has
  // alternates, which refuses it, asked up front so the refusal is in these
  // words; the delete's own transaction asks it again.
  const uses = isAlternate(row) ? await picksOf(guard, action.id) : undefined;
  const fallback = await defaultRefusal(guard, row);
  const collections = ctx.services.collections;
  if (dryRun) {
    const judged =
      fallback === null
        ? await judgeInTransaction(
            run => collections.withTransaction(run),
            (tx: PluginCollectionTransaction) =>
              collections.deleteEntryInTransaction(tx, templates, action.id, {
                ...asCaller(ctx),
                context: { [JUDGEMENT_CONTEXT]: true },
              })
          )
        : null;
    const answer = dryRunAnswer(
      "delete-template",
      asked,
      fallback !== null
        ? refusalMessages(fallback)
        : judged === null || judged.refusal === null
          ? []
          : judged.refusal.messages,
      by
    );
    return uses === undefined
      ? answer
      : { ...answer, item: { ...answer.item, uses } };
  }
  if (fallback !== null) throw fallback;
  await collections.deleteEntry(templates, action.id, asCaller(ctx));
  return {
    message: "The template was deleted.",
    item: {
      dryRun: false,
      kind: "delete-template",
      template: asked,
      refusals: [],
      ...(uses === undefined ? {} : { uses }),
      by,
    },
  };
}

/**
 * How many entries picked alternate `id`, as stored: those its delete
 * returns to the default. Counted as the system: the number says what the
 * delete changes, not which entries.
 */
async function picksOf(guard: TemplateGuardSetup, id: string): Promise<number> {
  const counted = await (
    await getCachedNextly()
  ).count({
    collection: guard.picks.picks,
    where: { [PICK_TEMPLATE_FIELD]: { equals: id } },
    overrideAccess: true,
  });
  return counted.total;
}

/**
 * The refusal of deleting `row` where it is a collection's default and the
 * collection has an alternate, or null: see `template-picks`.
 */
async function defaultRefusal(
  guard: TemplateGuardSetup,
  row: Record<string, unknown>
): Promise<NextlyError | null> {
  const collection = stringOf(row[TEMPLATE_COLLECTION_FIELD]);
  if (collection === null) return null;
  const alternate = await templateWhere(
    guard.templatesCollection,
    { [TEMPLATE_ALTERNATE_OF_FIELD]: { equals: collection } },
    "all"
  );
  return alternate === null ? null : defaultWithAlternates();
}

/**
 * The entry `id` of `collection` as the caller may read it, with its id and
 * `titleField` alone, or null where the caller may not.
 */
async function entryAsCaller(
  ctx: TemplateActionsContext,
  collection: string,
  id: string,
  titleField: string | null
): Promise<Record<string, unknown> | null> {
  return recordOf(
    await readOrNull(async () =>
      (await getCachedNextly()).findByID({
        collection,
        id,
        ...(await readingAsUser(ctx)),
        status: "all",
        depth: 0,
        select:
          titleField === null ? { id: true } : { id: true, [titleField]: true },
      })
    )
  );
}

/** The field `collection` names its entries by, or "title" where it says none. */
async function titleFieldOf(
  ctx: TemplateActionsContext,
  collection: string
): Promise<string> {
  const record = recordOf(
    await readOrNull(() =>
      ctx.services.collections.getCollection(collection, undefined as never)
    )
  );
  return record === null ? "title" : (titleFieldIn(record)?.name ?? "title");
}

/**
 * An own design's default name: its entry's title, read from `field`, or
 * the entry's id where it has none.
 */
function entryTitle(
  entry: Record<string, unknown>,
  field: string | null,
  id: string
): string {
  const title =
    (field === null ? undefined : readableTitleText(entry[field])) ?? id;
  return cutToTitleLength(title, TITLE_MAX).trimEnd();
}

/**
 * `text` cut to at most `max` UTF-16 code units, the length a text field's
 * `maxLength` counts (a string's `length`), so a derived title always passes
 * the title field's own check. A character outside the Basic Multilingual
 * Plane, an emoji, takes two units; a cut that would split one keeps neither
 * half, so the title never ends in half a character.
 */
export function cutToTitleLength(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  // A high surrogate as the last unit kept: its low half is past the cut.
  const end = last >= 0xd800 && last <= 0xdbff ? max - 1 : max;
  return text.slice(0, end);
}

/** `create-template`, as the module docblock describes. */
async function createTemplate(
  ctx: TemplateActionsContext,
  action: Extract<TemplateAction, { kind: "create-template" }>,
  dryRun: boolean,
  guard: TemplateGuardSetup
): Promise<ActionAnswer<TemplateActionResult>> {
  const templates = guard.templatesCollection;
  // An emptied address is none, as the guard reads one.
  const address =
    action.address === undefined || action.address === ""
      ? null
      : action.address;
  // Preconditions first, before anything about the collection is read: a
  // caller who may not set an address, or create templates, learns nothing
  // from this route. The routing permission is asked first wherever an
  // address is sent, whatever else the request holds, as
  // `set-template-address` asks it. Asked of any entry: a create rule that
  // limits which templates the caller may make is the write's to apply,
  // made as the caller with the data.
  if (address !== null) await actingCaller(ctx, [TEMPLATE_ROUTING_ASK]);
  const by = await actingCaller(ctx, [["create", templates]], {
    anyEntry: true,
  });

  const facts = await collectionFacts(ctx, action.collection);
  const title = action.title ?? facts.defaultTitle;
  const start = action.start ?? facts.defaultStart;
  const asked: TemplateSummary = {
    title,
    collection: action.collection,
    status: "draft",
    ...(address === null ? {} : { address }),
  };

  // The guard's own questions, asked up front so an apply refuses before
  // writing, and a dry run answers them as refusals rather than as an error.
  const mayRead = mayReadAsCaller(ctx, templates);
  const problem = await templateCollectionProblem(
    action.collection,
    guard.readCollection,
    guard.ownCollections()
  );
  // A collection with its default gets an alternate: a template an entry
  // may pick, under a name none of the collection's templates has, with no
  // address of its own.
  const held =
    problem === null ? await guard.holderOf(action.collection) : null;
  const alternate = held !== null;
  const refusal =
    problem !== null
      ? refusedAction([problem])
      : alternate
        ? await alternateRefusal(action.collection, title, address, guard)
        : null;
  if (refusal !== null) {
    if (!dryRun) throw refusal;
    return createAnswer(
      dryRunAnswer("create-template", asked, refusalMessages(refusal), by),
      start,
      facts.article
    );
  }
  // Asked here as well as by the write's guard, which skips the reads
  // inside a dry run's transaction: the address's one spelling, that no
  // other collection holds it in code or on its template, and that the
  // collection's entries can be served under one.
  const addressRefused =
    address === null
      ? null
      : await addressProblem(
          guard,
          { [TEMPLATE_COLLECTION_FIELD]: action.collection },
          address
        );
  if (addressRefused !== null) {
    if (!dryRun) throw addressRefusal(addressRefused);
    return createAnswer(
      dryRunAnswer("create-template", asked, [addressRefused], by),
      start,
      facts.article
    );
  }

  const data = {
    title,
    [alternate ? TEMPLATE_ALTERNATE_OF_FIELD : TEMPLATE_COLLECTION_FIELD]:
      action.collection,
    [TEMPLATE_CONTENT_FIELD]: startDocument(start, facts.article),
    ...(address === null ? {} : { [TEMPLATE_ADDRESS_FIELD]: address }),
  };

  if (dryRun) {
    return createAnswer(
      await dryRunCreate(ctx, "create-template", data, asked, by, templates),
      start,
      facts.article
    );
  }

  let created: { item: unknown };
  try {
    created = await ctx.services.collections.createEntry(
      templates,
      data,
      asCaller(ctx)
    );
  } catch (error) {
    throw await createRaceRefusal(
      error,
      action.collection,
      address,
      guard,
      mayRead
    );
  }
  return createAnswer(
    {
      message: "The template was created.",
      item: {
        dryRun: false,
        kind: "create-template",
        template: summaryOf(created.item, asked),
        refusals: [],
        by,
      },
    },
    start,
    facts.article
  );
}

/**
 * The refusal of a new alternate of `collection` named `title`, or null: an
 * address, which only the default stores, or a name one of the collection's
 * templates already has.
 */
async function alternateRefusal(
  collection: string,
  title: string,
  address: string | null,
  guard: TemplateGuardSetup
): Promise<NextlyError | null> {
  if (address !== null) {
    return addressRefusal(
      addressHolderProblem({ [TEMPLATE_ALTERNATE_OF_FIELD]: collection }) ?? ""
    );
  }
  const taken = sameNameProblem(
    collection,
    title,
    await guard.templatesOf(collection),
    null
  );
  return taken === null ? null : refusedAction([taken]);
}

/**
 * What a new template's document starts as: Article is filled once with the
 * layout its collection's fields give, Blank is empty. Either is the
 * template's own from here on: nothing stored names the start, and nothing
 * follows it later.
 */
function startDocument(
  start: TemplateStart,
  article: ArticleStart
): BlockDocument {
  return start === "article"
    ? article.document
    : emptyBlockDocument(["template"]);
}

/**
 * A dry run of a template create: the write made as the caller, then
 * rolled back, answering the template as it would be stored, or why not.
 */
async function dryRunCreate(
  ctx: TemplateActionsContext,
  kind: TemplateAction["kind"],
  data: Record<string, unknown>,
  asked: TemplateSummary,
  by: TemplateActionResult["by"],
  templates: string
): Promise<ActionAnswer<TemplateActionResult>> {
  const collections = ctx.services.collections;
  const judged = await judgeInTransaction(
    run => collections.withTransaction(run),
    (tx: PluginCollectionTransaction) =>
      collections.createEntryInTransaction(tx, templates, data, {
        ...asCaller(ctx),
        context: { [JUDGEMENT_CONTEXT]: true },
      })
  );
  return judged.refusal === null
    ? dryRunAnswer(kind, summaryOf(judged.written.item, asked), [], by)
    : dryRunAnswer(kind, asked, judged.refusal.messages, by);
}

/**
 * A create's answer, with the start it was made, or would be made, from, and
 * the parts the collection's Article start connects, so a client names only
 * those.
 */
function createAnswer(
  answer: ActionAnswer<TemplateActionResult>,
  start: TemplateStart,
  article: ArticleStart
): ActionAnswer<TemplateActionResult> {
  return {
    ...answer,
    item: { ...answer.item, start, connects: article.connects },
  };
}

/**
 * What a create that lost a race at a unique index is refused with. Two
 * creates that both passed the checks above meet there, and the one that
 * loses is refused with no name: the winner has committed by then, so it is
 * read and named, the collection's template first, then the template that
 * took the address. Anything else is the error itself.
 */
async function createRaceRefusal(
  error: unknown,
  collection: string,
  address: string | null,
  guard: TemplateGuardSetup,
  mayRead: MayReadTemplate
): Promise<unknown> {
  if (!NextlyError.isCode(error, "DUPLICATE")) return error;
  const winner = await guard.holderOf(collection);
  if (winner !== null) {
    return secondTemplateRefusal(collection, winner, mayRead);
  }
  const holder = address === null ? null : await guard.addressHolderOf(address);
  return holder === null || address === null
    ? error
    : addressRefusal(heldAddressMessage(address, holder));
}

/** `publish-template`, as the module docblock describes. */
async function publishTemplate(
  ctx: TemplateActionsContext,
  action: Extract<TemplateAction, { kind: "publish-template" }>,
  dryRun: boolean,
  guard: TemplateGuardSetup,
  setup: TemplateActionsSetup
): Promise<ActionAnswer<TemplateActionResult>> {
  const templates = guard.templatesCollection;
  // Asked of any template: whether the caller may publish THIS one is the
  // write's to decide, made as the caller against the row. Reading it is
  // asked too, since the action reads the template it publishes as the
  // caller, to send its version back with the write.
  const by = await actingCaller(
    ctx,
    [
      ["read", templates],
      ["publish", templates],
    ],
    { anyEntry: true }
  );
  const stored = await readOrNull(async () =>
    (await getCachedNextly()).findByID({
      collection: templates,
      id: action.id,
      ...(await readingAsUser(ctx)),
      status: "all",
      depth: 0,
    })
  );
  const row = recordOf(stored);
  if (row === null) {
    throw NextlyError.notFound({
      logContext: { reason: "template-action-missing-template" },
    });
  }
  const asked = summaryOf(row, {
    title: "",
    collection: "",
    status: "published",
  });
  // Status alone, so the write is a publish and is judged by the publish
  // right rather than as an edit, and promotes the working draft as the
  // editor's Publish does. It carries the version it was read at, so a save
  // someone made since is refused rather than published unseen.
  const data = withVersionFrom({ status: "published" }, documentVersionOf(row));
  const collections = ctx.services.collections;
  if (dryRun) {
    // A collection's template, not an entry's own design: what its publish
    // reaches is read in the same transaction, after its write.
    const drawn = stringOf(row[TEMPLATE_COLLECTION_FIELD]);
    const first =
      drawn === null ? false : !(await everPublished(templates, action.id));
    // The real publish as a dry run, so it promotes the working draft as the
    // publish does, with what it reaches read inside it.
    const judged = await judgeUpdate(collections, {
      collection: templates,
      id: action.id,
      data,
      opts: asCaller(ctx),
      within: async tx =>
        drawn === null ? null : reachedEntries(setup, drawn, first, tx),
    });
    if (judged.refusal !== null) {
      return dryRunAnswer(
        "publish-template",
        asked,
        judged.refusal.messages,
        by
      );
    }
    const written = recordOf(judged.written.item);
    const answer = dryRunAnswer(
      "publish-template",
      summaryOf(judged.written.item, asked),
      [],
      by
    );
    if (drawn === null || judged.written.judged === null) return answer;
    const publishing = await publishReachOf(ctx, {
      collection: drawn,
      first,
      reached: judged.written.judged,
      // As the write left the template: a publish promotes its working
      // draft, whose address may differ from the live one.
      address: servedAddressOf(
        guard.declaredAddresses,
        drawn,
        written?.[TEMPLATE_ADDRESS_FIELD]
      ),
      storedAddress: storedAddressOf(written?.[TEMPLATE_ADDRESS_FIELD]),
    });
    return { ...answer, item: { ...answer.item, publishing } };
  }
  const published = await collections.updateEntry(
    templates,
    action.id,
    data,
    asCaller(ctx)
  );
  return {
    message: "The template was published.",
    item: {
      dryRun: false,
      kind: "publish-template",
      template: summaryOf(published.item, asked),
      refusals: [],
      by,
    },
  };
}

/** `set-template-address`, as the module docblock describes. */
async function setTemplateAddress(
  ctx: TemplateActionsContext,
  action: Extract<TemplateAction, { kind: "set-template-address" }>,
  dryRun: boolean,
  guard: TemplateGuardSetup,
  setup: TemplateActionsSetup
): Promise<ActionAnswer<TemplateActionResult>> {
  const templates = guard.templatesCollection;
  // The routing permission before anything is read: a caller who may not
  // change routing learns nothing about templates or addresses here. Then
  // the template rights, asked of any template, since the write made as the
  // caller decides whether this one may be changed.
  await actingCaller(ctx, [TEMPLATE_ROUTING_ASK]);
  const by = await actingCaller(
    ctx,
    [
      ["read", templates],
      ["update", templates],
    ],
    { anyEntry: true }
  );
  // An emptied address is none, as the guard reads one.
  const address = action.address === "" ? null : action.address;
  const row = await templateWithDraft(ctx, templates, action.id);
  const collection = row[TEMPLATE_COLLECTION_FIELD];
  const asked: TemplateSummary = {
    ...summaryOf(row, { title: "", collection: "", status: "draft" }),
    address,
  };
  const refusals = await addressRefusals(guard, row, address);
  if (refusals.length > 0) {
    if (!dryRun) throw addressRefusal(refusals[0] ?? "");
    return dryRunAnswer("set-template-address", asked, refusals, by);
  }

  // Written to the live template: a status-less save of a published one
  // would be held as a working draft, serving nothing until a publish. It
  // carries the version it was read at, so a save someone made since is
  // refused rather than overwritten.
  const data = withVersionFrom(
    {
      [TEMPLATE_ADDRESS_FIELD]: address,
      ...(row.status === "published" ? { status: "published" } : {}),
    },
    documentVersionOf(row)
  );
  if (dryRun) {
    return dryRunAddress(ctx, templates, action.id, data, asked, by);
  }
  const written = await writeAddress(ctx, guard, action.id, data, address);
  return {
    message:
      address === null
        ? "The template's address was removed."
        : "The template's address was set.",
    item: {
      dryRun: false,
      kind: "set-template-address",
      template: summaryOf(written, asked),
      refusals: [],
      by,
      ...(await waitingAfter(setup, collection)),
    },
  };
}

/**
 * How many of `collection`'s entries wait, for the answer to a write that
 * has committed: a read that fails then leaves the count out rather than
 * reporting the write as failed.
 */
async function waitingAfter(
  setup: TemplateActionsSetup,
  collection: unknown
): Promise<{ waiting?: number }> {
  if (typeof collection !== "string") return {};
  try {
    return { waiting: await setup.waitingEntries(collection) };
  } catch {
    return {};
  }
}

/**
 * Template `id` as the caller reads it, with its working draft, which a
 * caller who may update templates is shown: the read says whether the
 * template holds unpublished changes, which writing its address would
 * otherwise put live.
 */
async function templateWithDraft(
  ctx: TemplateActionsContext,
  templates: string,
  id: string
): Promise<Record<string, unknown>> {
  const stored = await readOrNull(async () =>
    (await getCachedNextly()).findByID({
      collection: templates,
      id,
      ...(await readingAsUser(ctx)),
      status: "all",
      draft: true,
      depth: 0,
    })
  );
  const row = recordOf(stored);
  if (row === null) {
    throw NextlyError.notFound({
      logContext: { reason: "template-action-missing-template" },
    });
  }
  return row;
}

/**
 * Why `row` cannot be given `address`, in the guard's own words, asked up
 * front so an apply refuses before writing and a dry run answers them as
 * refusals; empty when nothing refuses it.
 */
async function addressRefusals(
  guard: TemplateGuardSetup,
  row: Record<string, unknown>,
  address: string | null
): Promise<string[]> {
  const refusals: string[] = [];
  if (address !== null) {
    const problem = await addressProblem(guard, row, address);
    if (problem !== null) refusals.push(problem);
  }
  // A published template's address goes live by publishing the template,
  // which would also put its unpublished design changes live unseen.
  if (row.status === "published" && row._isWorkingDraft === true) {
    refusals.push(
      "This template has unpublished changes. Publish or discard them first, so changing its address puts nothing else live."
    );
  }
  return refusals;
}

/** The first of the guard's refusals of `address` on `row`, or null. */
async function addressProblem(
  guard: TemplateGuardSetup,
  row: Record<string, unknown>,
  address: string
): Promise<string | null> {
  const collection = row[TEMPLATE_COLLECTION_FIELD];
  const problem =
    addressHolderProblem(row) ??
    storedAddressProblem(address, collection, {
      declared: guard.declaredAddresses,
    }) ??
    (await addressCollectionProblem(guard, collection));
  if (problem !== null) return problem;
  const holder = await guard.addressHolderOf(address);
  return holder !== null && holder.id !== idOf(row)
    ? heldAddressMessage(address, holder)
    : null;
}

/** A dry run of the address's write: made as the caller, then rolled back. */
async function dryRunAddress(
  ctx: TemplateActionsContext,
  templates: string,
  id: string,
  data: Record<string, unknown>,
  asked: TemplateSummary,
  by: TemplateActionResult["by"]
): Promise<ActionAnswer<TemplateActionResult>> {
  const collections = ctx.services.collections;
  // The in-transaction update is exact here, unlike a publish's: a template
  // holding unpublished changes is refused before this (`addressRefusals`),
  // so there is no working draft for the real update to promote, and the
  // address is no translated field. A publish is judged by `judgeUpdate`.
  const judged = await judgeInTransaction(
    run => collections.withTransaction(run),
    (tx: PluginCollectionTransaction) =>
      collections.updateEntryInTransaction(tx, templates, id, data, {
        ...asCaller(ctx),
        context: { [JUDGEMENT_CONTEXT]: true },
      })
  );
  return judged.refusal === null
    ? dryRunAnswer(
        "set-template-address",
        summaryOf(judged.written.item, asked),
        [],
        by
      )
    : dryRunAnswer("set-template-address", asked, judged.refusal.messages, by);
}

/**
 * Write the address as the caller, answering the template as stored. Two
 * templates given one address at once both pass the reads before it and meet
 * at the unique index, which names nobody; the winner has committed by then,
 * so it is read and named.
 */
async function writeAddress(
  ctx: TemplateActionsContext,
  guard: TemplateGuardSetup,
  id: string,
  data: Record<string, unknown>,
  address: string | null
): Promise<unknown> {
  try {
    return (
      await ctx.services.collections.updateEntry(
        guard.templatesCollection,
        id,
        data,
        asCaller(ctx)
      )
    ).item;
  } catch (error) {
    if (address === null || !NextlyError.isCode(error, "DUPLICATE")) {
      throw error;
    }
    const winner = await guard.addressHolderOf(address);
    if (winner === null) throw error;
    throw addressRefusal(heldAddressMessage(address, winner));
  }
}

/** A dry run's answer: the template as it would be stored, or why not. */
function dryRunAnswer(
  kind: TemplateAction["kind"],
  template: TemplateSummary,
  refusals: readonly string[],
  by: TemplateActionResult["by"]
): ActionAnswer<TemplateActionResult> {
  return {
    message:
      refusals.length === 0
        ? "Nothing was written: this is what the action would do."
        : "Nothing was written: the site would refuse this action.",
    item: { dryRun: true, kind, template, refusals, by },
  };
}

/** Every message a refusal carries, in the words it gave them. */
function refusalMessages(error: NextlyError): string[] {
  const listed = recordOf(error.publicData)?.errors;
  const messages = Array.isArray(listed)
    ? listed
        .map(item => recordOf(item)?.message)
        .filter((message): message is string => typeof message === "string")
    : [];
  return messages.length > 0 ? messages : [error.publicMessage];
}

/** A template's address as stored, or as asked where the row holds none. */
function summaryAddress(
  stored: Record<string, unknown> | null,
  asked: TemplateSummary
): string | null | undefined {
  return stored !== null && TEMPLATE_ADDRESS_FIELD in stored
    ? storedAddressOf(stored[TEMPLATE_ADDRESS_FIELD])
    : asked.address;
}

/**
 * A template as the write stored it, or would have: its row's own values
 * where it has them, after every hook, and what was asked where it has not.
 */
function summaryOf(row: unknown, asked: TemplateSummary): TemplateSummary {
  const stored = recordOf(row);
  const id = idOf(stored);
  const title = stored?.title;
  // An own design names no collection; it is reported under its entry's,
  // and an alternate under the collection it is an alternate of.
  const collection =
    stringOf(stored?.[TEMPLATE_COLLECTION_FIELD]) ??
    stringOf(stored?.[TEMPLATE_ALTERNATE_OF_FIELD]) ??
    stored?.[TEMPLATE_ENTRY_COLLECTION_FIELD];
  const alternate =
    stored === null ? asked.alternate === true : isAlternate(stored);
  const entry = stored?.[TEMPLATE_ENTRY_ID_FIELD];
  const status = stored?.status;
  const address = summaryAddress(stored, asked);
  return {
    ...(id === undefined
      ? asked.id === undefined
        ? {}
        : { id: asked.id }
      : { id }),
    title: typeof title === "string" ? title : asked.title,
    collection: typeof collection === "string" ? collection : asked.collection,
    ...(typeof entry === "string"
      ? { entry }
      : asked.entry === undefined
        ? {}
        : { entry: asked.entry }),
    status:
      status === "published" || status === "draft" ? status : asked.status,
    ...(address === undefined ? {} : { address }),
    ...(alternate ? { alternate: true as const } : {}),
  };
}

/**
 * Whether the caller may read template `id`, through core's read access as
 * the caller, so a refusal names a template by its title only to someone
 * who may open it.
 */
function mayReadAsCaller(
  ctx: TemplateActionsContext,
  templates: string
): MayReadTemplate {
  return async id =>
    (await readOrNull(async () =>
      (await getCachedNextly()).findByID({
        collection: templates,
        id,
        ...(await readingAsUser(ctx)),
        status: "all",
        depth: 0,
      })
    )) !== null;
}

/** The longest title a template action takes or makes. */
const TITLE_MAX = 255;

/** What a default title adds after the collection's name. */
const TITLE_SUFFIX = " template";

/** What a new template takes from its collection when the action does not say. */
interface CollectionFacts {
  /** Its name: after the collection's singular name, "Post template". */
  readonly defaultTitle: string;
  /** Article where the collection has a title field to connect, else Blank. */
  readonly defaultStart: TemplateStart;
  /** Its Article start, made from its fields, a new copy for each create. */
  readonly article: ArticleStart;
}

/**
 * What a new template takes from `collection`, from one read of its record:
 * its name, held to the length a given title is, so a long collection label
 * is cut rather than stored differently on each dialect, its start, and
 * its Article start.
 */
async function collectionFacts(
  ctx: TemplateActionsContext,
  collection: string
): Promise<CollectionFacts> {
  const record = recordOf(
    await readOrNull(() =>
      ctx.services.collections.getCollection(collection, undefined as never)
    )
  );
  const labels = recordOf(record?.labels);
  const singular =
    typeof labels?.singular === "string" && labels.singular.trim() !== ""
      ? labels.singular.trim()
      : collection;
  return {
    defaultTitle: `${cutToTitleLength(
      singular,
      TITLE_MAX - TITLE_SUFFIX.length
    ).trimEnd()}${TITLE_SUFFIX}`,
    defaultStart:
      record !== null && titleFieldIn(record) !== undefined
        ? "article"
        : "blank",
    article: articleStartOf(
      record,
      record !== null && startReadsVisitorFields(record)
        ? await visitorFieldsOf(collection, record)
        : undefined
    ),
  };
}

/**
 * What visitors may read of `collection`, as the save judges a block's
 * condition against it, read from the record in hand; `undefined` where it
 * cannot be read, and the Article start then shows both bodies to everyone
 * rather than bring a condition nothing checked.
 */
async function visitorFieldsOf(
  collection: string,
  record: Record<string, unknown>
): Promise<ListFields | undefined> {
  const read = listFieldsFrom({
    record: () => Promise.resolve(record),
    readable: async slug => {
      // Imported at call time, as the save's own reader imports it: this
      // module is reached from the package root, which a browser imports.
      const { bindingFieldShapes } = await import("nextly/runtime");
      return bindingFieldShapes({ collection: slug });
    },
  });
  return read(collection).catch(() => undefined);
}

/** A refusal of the action as a whole, with the reasons given. */
function refusedAction(messages: readonly string[]): NextlyError {
  return new NextlyError({
    code: "BUSINESS_RULE_VIOLATION",
    publicMessage:
      "The action cannot be applied as it stands. Nothing was written.",
    publicData: {
      errors: messages.map(message => ({
        path: "action",
        code: "REFUSED",
        message,
      })),
    },
    logMessage: "Refused a template action",
    logContext: { reason: "template-action-refused" },
  });
}

function idOf(item: unknown): string | undefined {
  const id = recordOf(item)?.id;
  return typeof id === "string" || typeof id === "number"
    ? String(id)
    : undefined;
}

/** A non-empty text value, or null. */
function stringOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Whether the template `id` of `templates` has a published version, read as
 * the system: a fact of the template the caller is publishing, which tells a
 * first publish from a later one.
 */
async function everPublished(templates: string, id: string): Promise<boolean> {
  return (
    recordOf(
      await readOrNull(async () =>
        (await getCachedNextly()).findByID({
          collection: templates,
          id,
          overrideAccess: true,
          status: "published",
          depth: 0,
          select: { id: true },
        })
      )
    ) !== null
  );
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

/** The template actions route declaration. */
export function templateActionsRoute(setup: TemplateActionsSetup): {
  method: "POST";
  checksAccess: true;
  path: string;
  handler: (req: Request, ctx: PluginRouteContext) => Promise<Response>;
} {
  return {
    method: "POST",
    path: TEMPLATE_ACTIONS_ROUTE_PATH,
    checksAccess: true, // The handler judges each caller.
    // Signed in is all reaching the route asks: each action asks its own
    // rights on the templates collection before it reads anything.
    handler: async (req, ctx) => {
      const request = templateActionRequestOf(
        await readJsonBody(req, "template action")
      );
      const answered = await runTemplateAction(ctx, request, setup);
      return respondMutation<TemplateActionResult>(
        answered.message,
        answered.item
      );
    },
  };
}

// The routing and retarget questions, split out for size and re-exported so
// every importer keeps reading them from here.
export {
  readTemplateCollectionRetarget,
  readTemplateRoutingAccess,
  templateCollectionRetargetRoute,
  templateRoutingRoute,
  type TemplateRetargetReads,
} from "./template-questions-routes";
