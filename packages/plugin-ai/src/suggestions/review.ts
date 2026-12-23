import { isDeepStrictEqual } from "node:util";

import {
  fieldPartsHaveEditRules,
  mayWriteEntry,
  NextlyError,
  type PluginRouteContext,
  type PluginTransaction,
  type ServiceOpts,
} from "@nextlyhq/plugin-sdk";
import { isUniqueViolation } from "@nextlyhq/plugin-sdk/schema";
import { savedKeptBack } from "nextly/ai-contract";

import { updateRunResult } from "../ledger/record";

import { factsOf, SUGGESTION_AUDIT_KINDS, writeActivity } from "./activity";
import { attributionOf, type AIAttribution } from "./attribution";
import { deciderOf } from "./caller";
import { contentHashOf } from "./hash";
import { insertVersionOrigin } from "./origins";
import type { SuggestionSite } from "./started";
import type { AISuggestionState } from "./states";
import {
  claimForAccept,
  completeClaim,
  findSuggestion,
  isOpenNow,
  moveSuggestion,
  openKeyOf,
  removeClaim,
  removeOpenSuggestion,
  reopenClaim,
  type ClaimHolder,
  type SuggestionRow,
} from "./store";
import { fieldShapeOf, shownWithin, type ValueShape } from "./visibility";

/** The document version key a read answers and a write hands back. */
const REV = "_rev";

/** The mark core sets on a read answered with an entry's working draft. */
const WORKING_DRAFT = "_isWorkingDraft";

/**
 * @experimental A suggestion as the routes answer it: where it goes, the
 * value proposed, its state, its review, and what made it.
 */
export interface AISuggestionView {
  readonly id: string;
  readonly collection: string;
  readonly entryId: string;
  readonly field: string;
  readonly language: string | null;
  readonly proposedValue: unknown;
  /** The field's content hash when the suggestion was made. */
  readonly contentHash: string;
  readonly state: AISuggestionState;
  readonly reviewerId: string | null;
  readonly reviewedAt: string | null;
  readonly createdAt: string;
  readonly attribution: AIAttribution;
}

/**
 * @experimental A suggestion beside its field's current value, as the caller
 * reads it now: what a person must have seen before an outdated suggestion
 * is accepted, with the hash an accept hands back to say they saw it.
 */
export interface AISuggestionReview extends AISuggestionView {
  readonly currentValue: unknown;
  readonly currentHash: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A stored state, read as one of the states; anything else as outdated, never accepted. */
function stateOf(row: SuggestionRow): AISuggestionState {
  // A claim whose accept stopped mid-save is open again once its lease has
  // lapsed: shown, accepted and dismissed as waiting (a review brings it in
  // line with its field).
  if (row.state === "accepting" && isOpenNow(row)) return "waiting";
  return row.state === "waiting" ||
    row.state === "accepting" ||
    row.state === "accepted"
    ? row.state
    : "outdated";
}

/** The proposed value, unwrapped from the `{ value }` it is stored in. */
function proposedOf(row: SuggestionRow): unknown {
  return isRecord(row.proposedValue) ? row.proposedValue["value"] : null;
}

/** A suggestion as the routes answer it. */
export function suggestionView(row: SuggestionRow): AISuggestionView {
  return {
    id: row.id,
    collection: row.collection,
    entryId: row.entryId,
    field: row.field,
    language: row.language,
    proposedValue: proposedOf(row),
    contentHash: row.contentHash,
    state: stateOf(row),
    reviewerId: row.reviewerId,
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    attribution: attributionOf(row),
  };
}

/**
 * How a route's caller is named on a content read or write: as the person
 * (a key's owner, narrowed to the key's own scope where they came on one),
 * with the request, in `language` where one is named. The person is the
 * route caller's canonical identity, the verified claims their credential
 * carried included, so a field rule that reads a claim judges them as their
 * own read and save do.
 */
async function asCallerIn(
  ctx: PluginRouteContext,
  req: Request,
  language: string | null
): Promise<ServiceOpts> {
  if (ctx.user === null || ctx.caller === null) {
    throw NextlyError.authRequired({
      logContext: { reason: "ai-suggestion-no-caller" },
    });
  }
  const identity = await ctx.caller.identity();
  return {
    as: "user",
    // The same person, typed as the services take them: everything else the
    // identity carries (its verified claims) travels with it, as core reads
    // a caller's claims from the properties beside the id.
    user: { ...identity.user, id: ctx.user.id, email: ctx.user.email },
    request: req,
    ...(identity.authenticatedScope === undefined
      ? {}
      : { authenticatedScope: identity.authenticatedScope }),
    ...(language === null ? {} : { locale: language }),
  };
}

/** The refusal of a suggestion that isn't there: gone, or never one. */
function notFound(): NextlyError {
  return NextlyError.notFound({
    logContext: { reason: "ai-suggestion-not-found" },
  });
}

/**
 * The entry a suggestion goes to, read as the route's caller in its
 * language: refused as missing where they may not read it, as their own REST
 * read would be.
 */
async function readTargetAs(
  ctx: PluginRouteContext,
  req: Request,
  row: Pick<SuggestionRow, "collection" | "entryId" | "language">
): Promise<Record<string, unknown>> {
  // An editor's view, as a run hashes its target: the working draft where
  // one is held and the caller may edit it, so a pending edit to the field
  // makes the suggestion outdated and is shown beside it; relationships as
  // ids, so an edit to a related entry changes nothing.
  const entry: unknown = await ctx.services.collections.findEntryById(
    row.collection,
    row.entryId,
    { ...(await asCallerIn(ctx, req, row.language)), withWorkingDraft: true }
  );
  if (!isRecord(entry)) throw notFound();
  return entry;
}

/**
 * Whether the caller may read a suggestion's field: whether their own read
 * of its entry, in its language, answers the field at all. The entry read
 * applies the field's read rules (and every other redaction a read makes),
 * so a field they may not read is not in it, and neither its value nor a
 * proposal for it is theirs to see.
 */
function fieldReadable(
  entry: Readonly<Record<string, unknown>>,
  field: string
): boolean {
  return Object.hasOwn(entry, field);
}

/**
 * Whether the caller may see a suggestion, by their own read of its entry
 * in its language: its field is in the read, and its proposal shows nothing
 * the read leaves out, judged by the field's shape ({@link shownWithin}).
 */
function suggestionReadable(
  entry: Readonly<Record<string, unknown>>,
  row: SuggestionRow,
  shape: ValueShape
): boolean {
  return (
    fieldReadable(entry, row.field) &&
    shownWithin(proposedOf(row), entry[row.field], shape)
  );
}

/**
 * The entry a suggestion goes to, read as the route's caller, refused as
 * missing where they may not read it or its field: a suggestion for a field
 * they can't read is, to them, not there.
 */
async function readFieldAs(
  ctx: PluginRouteContext,
  req: Request,
  row: SuggestionRow
): Promise<Record<string, unknown>> {
  const entry = await readTargetAs(ctx, req, row);
  const shape = await fieldShapeOf(ctx, row.collection, row.field);
  if (!suggestionReadable(entry, row, shape)) throw notFound();
  return entry;
}

/**
 * The entry a document's lists are read for, refused as missing where the
 * caller may read it in none of the site's languages: each language is
 * asked of by their own read of the entry in it, until one answers. Asked
 * before anything the lists keep of the entry is read, so a refusal takes
 * the same reads whatever is kept of it, and its timing says nothing of
 * that; and a caller who may read the entry in one language alone (a
 * translator) is let through, to what is theirs to see in it.
 */
export async function requireReadableInSomeLanguage(
  site: SuggestionSite,
  ctx: PluginRouteContext,
  req: Request,
  collection: string,
  entryId: string
): Promise<void> {
  for (const language of site.languages()) {
    const entry = await readTargetAs(ctx, req, {
      collection,
      entryId,
      language,
    }).catch(unreadableAsNull);
    if (entry !== null) return;
  }
  throw notFound();
}

/**
 * Of `languages`, those the caller may read an entry in, each asked of by
 * their own read of the entry in it (null for the site's default language):
 * one the read refuses, or where the entry isn't there for them, is left out.
 */
export async function languagesReadable(
  ctx: PluginRouteContext,
  req: Request,
  collection: string,
  entryId: string,
  languages: readonly (string | null)[]
): Promise<(string | null)[]> {
  const readable: (string | null)[] = [];
  for (const language of languages) {
    const entry = await readTargetAs(ctx, req, {
      collection,
      entryId,
      language,
    }).catch(unreadableAsNull);
    if (entry !== null) readable.push(language);
  }
  return readable;
}

/**
 * Of one document's suggestions, those whose field the caller may read, in
 * each suggestion's language: the entry is read as them once per language,
 * and a suggestion for a field their read leaves out is left out too, as is
 * every suggestion in a language they may not read the entry in.
 */
export async function readableSuggestions(
  ctx: PluginRouteContext,
  req: Request,
  rows: readonly SuggestionRow[]
): Promise<SuggestionRow[]> {
  const reads = new Map<string, Promise<Record<string, unknown> | null>>();
  const shapes = new Map<string, Promise<ValueShape>>();
  const shown: SuggestionRow[] = [];
  for (const row of rows) {
    const key = row.language ?? "";
    let read = reads.get(key);
    if (read === undefined) {
      read = readTargetAs(ctx, req, row).catch(unreadableAsNull);
      reads.set(key, read);
    }
    const entry = await read;
    if (entry === null) continue;
    // Each field's shape read once, from its collection's record.
    const shapeKey = `${row.collection}\u0000${row.field}`;
    let shape = shapes.get(shapeKey);
    if (shape === undefined) {
      shape = fieldShapeOf(ctx, row.collection, row.field);
      shapes.set(shapeKey, shape);
    }
    if (suggestionReadable(entry, row, await shape)) {
      shown.push(asItStandsNow(row, entry));
    }
  }
  return shown;
}

/**
 * An open suggestion with its state as its field stands now in `entry`, the
 * caller's editor's view: waiting where the field's hash is still the one it
 * was made against, outdated where it moved. Worked out as the list is read
 * and not written back, so a list read writes nothing; a review or an accept
 * brings the stored state in line ({@link reconcile}). Any other state is
 * left as it is.
 */
function asItStandsNow(
  row: SuggestionRow,
  entry: Record<string, unknown>
): SuggestionRow {
  if (row.state !== "waiting" && row.state !== "outdated") return row;
  const now =
    contentHashOf(entry[row.field] ?? null) === row.contentHash
      ? "waiting"
      : "outdated";
  return now === row.state ? row : { ...row, state: now };
}

/**
 * A language the caller may not read the entry in (refused, or not there
 * for them, as a read in a language the entry isn't published in is): its
 * suggestions are left out of the list, as the entry is from their read.
 * Anything else a read meets is not a refusal, and is thrown.
 */
function unreadableAsNull(error: unknown): null {
  if (
    NextlyError.is(error) &&
    (error.code === "NOT_FOUND" || error.code === "FORBIDDEN")
  ) {
    return null;
  }
  throw error;
}

/**
 * Brings a suggestion's state in line with its field now: outdated where the
 * field's hash moved since it was made, waiting again where it moved back.
 * Each move is guarded, so a decision made meanwhile is left as it is.
 */
async function reconcile(
  site: SuggestionSite,
  row: SuggestionRow,
  currentHash: string
): Promise<SuggestionRow> {
  const changed = currentHash !== row.contentHash;
  const state = stateOf(row);
  if (changed && state === "waiting") {
    await moveSuggestion(site.db, row.id, ["waiting"], "outdated");
  } else if (!changed && state === "outdated") {
    await moveSuggestion(site.db, row.id, ["outdated"], "waiting");
  } else {
    return row;
  }
  return (await findSuggestion(site.db, row.id)) ?? row;
}

/**
 * A suggestion beside its field's current value, as the caller reads it,
 * its state brought in line with that value: refused as missing where the
 * suggestion is gone or the caller may not read its entry.
 */
export async function reviewSuggestion(
  site: SuggestionSite,
  ctx: PluginRouteContext,
  req: Request,
  id: string
): Promise<AISuggestionReview> {
  const { row, entry } = await readableAndRecovered(site, ctx, req, id);
  const currentValue = entry[row.field] ?? null;
  const currentHash = contentHashOf(currentValue);
  const now = await reconcile(site, row, currentHash);
  return { ...suggestionView(now), currentValue, currentHash };
}

/**
 * A suggestion as it stands now, a claim whose accept stopped mid-save
 * settled first: reopened where its target is still free, or, where a newer
 * suggestion took the target meanwhile, removed and its run discarded
 * ({@link putBack}). Null where it isn't there.
 */
async function recovered(
  site: SuggestionSite,
  id: string
): Promise<SuggestionRow | null> {
  const row = await findSuggestion(site.db, id);
  if (row === null || row.state !== "accepting" || !isOpenNow(row)) {
    return row;
  }
  await putBack(site, row, "waiting", "lapsed");
  return findSuggestion(site.db, id);
}

/**
 * A suggestion the caller may see, as it stands once a lapsed claim on it is
 * settled, beside the caller's read of its entry. The caller's read comes
 * first, of the row as it is found: a caller who may not read its entry or
 * field is answered as if it weren't there before anything is settled, so
 * no claim is reopened, no suggestion removed and no run discarded for one.
 * Only then is a lapsed claim settled ({@link recovered}), under its own
 * guard, as the list settles them after its own read.
 */
async function readableAndRecovered(
  site: SuggestionSite,
  ctx: PluginRouteContext,
  req: Request,
  id: string
): Promise<{ row: SuggestionRow; entry: Record<string, unknown> }> {
  const found = await findSuggestion(site.db, id);
  if (found === null) throw notFound();
  const entry = await readFieldAs(ctx, req, found);
  const row = await recovered(site, id);
  if (row === null) throw notFound();
  return { row, entry };
}

/**
 * Settles every lapsed claim among `rows` ({@link recovered}): each is put
 * back under recovery's own guard, so one an accept finished meanwhile is
 * left as it is.
 */
export async function recoverLapsedClaims(
  site: SuggestionSite,
  rows: readonly SuggestionRow[]
): Promise<void> {
  const lapsed = rows.filter(
    row => row.state === "accepting" && isOpenNow(row)
  );
  for (const row of lapsed) await putBack(site, row, "waiting", "lapsed");
}

/**
 * The answer to an accept whose claim lapsed and was taken up during its
 * save: the save is undone with the accept's transaction.
 */
function claimLost(id: string): NextlyError {
  return NextlyError.conflict({
    reason: "state",
    message:
      "The suggestion was opened again while your change was saving, so nothing was saved. Look at the field before deciding the suggestion.",
    logContext: { reason: "ai-suggestion-claim-lapsed", id },
  });
}

/**
 * An accept's save refused because the entry changed while it saved,
 * answered plainly: a save made since the person read it (`STALE_VERSION`),
 * or another save taking the version number it needed (`CONFLICT`). Since
 * the accept's transaction is undone, nothing was saved. A conflict that
 * carries what its caller needs to act on (its public data), and anything
 * else, is answered as it came.
 */
function plainConflict(error: unknown, id: string): unknown {
  if (!NextlyError.is(error)) return error;
  const raced =
    error.code === "STALE_VERSION" ||
    (error.code === "CONFLICT" && error.publicData === undefined);
  if (!raced) return error;
  return NextlyError.conflict({
    reason: "state",
    message:
      "This entry changed while the suggestion was being accepted, so nothing was saved. Look at the field again, then accept.",
    cause: error,
    logContext: { reason: "ai-suggestion-accept-conflict", id },
  });
}

/** The refusal of a suggestion someone already decided on. */
function alreadyDecided(id: string): NextlyError {
  return NextlyError.conflict({
    reason: "state",
    message: "This suggestion was already accepted or dismissed.",
    logContext: { reason: "ai-suggestion-already-decided", id },
  });
}

/**
 * The signed-in person a route serves, or the refusal that only a person may
 * accept a suggestion: an API key, a plugin-defined person or no one is
 * refused, whatever they may otherwise do.
 */
export function requirePerson(ctx: PluginRouteContext): {
  kind: "person";
  userId: string;
} {
  const decider = deciderOf(ctx);
  if (decider.kind !== "person") {
    throw NextlyError.personOnly({
      doing: "accept an AI suggestion",
      logContext: { reason: "ai-suggestion-accept-not-a-person" },
    });
  }
  return decider;
}

/**
 * Accepts a suggestion as the signed-in person the route serves: written
 * into the target's field as they would save it, through the ordinary save
 * (their permissions, the field's rules, hooks and versions), as one save
 * and so one step in the entry's history, against the version they read, and
 * held as a draft where the collection keeps drafts. The person is recorded
 * as its reviewer, with the time.
 *
 * Only a person accepts: an API key, a plugin-defined person or no one is
 * refused before anything is read. Where the field changed since the
 * suggestion was made, the accept also needs the hash of the current value
 * the person was shown (`seenHash`, which `GET /suggestions/:id` answers);
 * one missing or stale is refused, and the refusal doesn't say the hash.
 *
 * The suggestion is claimed (`accepting`) before the write, so two accepts
 * at once write once. The save, the claim made accepted, the run kept and
 * the version's origin are one transaction: a failure in any of them undoes
 * the save, puts the claim back and is answered as it came (a person who
 * lost the right to edit is refused, and the suggestion is still theirs to
 * decide; a conflict with another save is answered plainly, and nothing was
 * saved). The claim's end, either way, matches this accept's own claim, so
 * one whose lease lapsed mid-save and was taken again neither completes nor
 * reopens the newer claim, and its save is undone. The activity row is
 * written once the accept stands.
 */
export async function acceptSuggestion(
  site: SuggestionSite,
  ctx: PluginRouteContext,
  req: Request,
  id: string,
  seenHash: string | undefined
): Promise<{ suggestion: AISuggestionView; rev: string | null }> {
  const decider = requirePerson(ctx);
  const { row, entry } = await readableAndRecovered(site, ctx, req, id);
  const currentHash = contentHashOf(entry[row.field] ?? null);
  const before = stateOf(await reconcile(site, row, currentHash));
  if (before === "accepted" || before === "accepting") {
    throw alreadyDecided(id);
  }
  if (currentHash !== row.contentHash && seenHash !== currentHash) {
    throw NextlyError.conflict({
      reason: "state",
      message:
        "This field changed after the suggestion was made. Look at its current value beside the suggestion, then accept again.",
      logContext: { reason: "ai-suggestion-outdated-unseen", id },
    });
  }
  // Asked before anything is claimed or saved: whether this person may make
  // this write, as core's own write check answers it (the update gate, and
  // the field's update rule in the suggestion's language). A refusal claims
  // nothing, saves nothing and runs no hook; the suggestion stays open.
  await requireWritable(ctx, row);
  await requireFillable(row);
  // A staleness check, not an access decision: the person's right to make
  // this write was asked just above. Where their view of the entry wasn't
  // its editable one, a pending edit they haven't seen would be written
  // over, so the accept is refused before anything is claimed.
  await requireEditableViewShown(ctx, row, entry);
  // Claimed, and no longer open: its open key is released. `accepting`, not
  // yet accepted, until the save is done: nothing settles the run on a claim
  // whose save may still fail.
  const claim = await claimForAccept(site.db, id, {
    reviewerId: decider.userId,
    reviewedAt: new Date(),
  });
  if (claim === null) throw alreadyDecided(id);
  const asCaller = await asCallerIn(ctx, req, row.language);
  const lost = claimLost(id);
  let written: unknown;
  try {
    // One transaction for the accept: the person's save (core's update joins
    // it), the claim made accepted, the run kept and the version's origin.
    // All of it stands, or none of it does, so no failure leaves a save
    // without its accept, or an accept without its record.
    written = await site.db.transaction(async tx => {
      const saved = await ctx.services.collections.updateEntry(
        row.collection,
        row.entryId,
        acceptedValues(row, entry[REV]),
        asCaller
      );
      await assertStored(ctx, row, entry[row.field], saved);
      // Accepted only while this accept's claim still holds it: one whose
      // lease lapsed during the save, and that was reopened or claimed
      // again, is someone else's to decide now, and the save goes with it.
      // Another request's write to the suggestion while this transaction is
      // open lands where its database puts it: on PostgreSQL and MySQL on a
      // connection of its own, where it commits and stands; on SQLite, one
      // connection, inside this transaction, which undoes it with the save,
      // and the claim is then put back, open. Neither saves twice, and
      // either way the suggestion is still to decide: a claim left standing
      // lapses as any other does.
      if (!(await completeClaim(tx, id, claim))) throw lost;
      await recordAccepted(tx, row, decider.userId, saved);
      return saved;
    });
  } catch (error) {
    await putBack(site, row, before, claim);
    throw error === lost ? lost : plainConflict(error, id);
  }
  // Its activity row, once the accept stands: outside the transaction, so
  // the log never records an accept that was undone.
  await writeActivity(
    site.audit,
    SUGGESTION_AUDIT_KINDS.accepted,
    decider.userId,
    factsOf(attributionOf(row), placeOfRow(row), "session"),
    req
  );
  const item = isRecord(written) ? written["item"] : undefined;
  const after = isRecord(item) ? item[REV] : undefined;
  return {
    suggestion: suggestionView((await findSuggestion(site.db, id)) ?? row),
    rev: typeof after === "string" ? after : null,
  };
}

/**
 * Refuses an accept made from a view of the entry that isn't its editable
 * one. Core shows a caller whose read rule answers a row filter the live
 * row, never a working draft held beside it (the filter is judged against
 * the live row alone), so a pending edit there is one the person hasn't
 * seen, and the accept would write over it. The entry's editor view is read
 * as the system, in the suggestion's language, and only what says which
 * view it is (its revision, and whether it is a working draft) is compared
 * with the person's view: nothing else of that read is answered, logged or
 * used. A staleness check, not an access
 * decision: the person's right to make this write is asked before it.
 */
async function requireEditableViewShown(
  ctx: PluginRouteContext,
  row: SuggestionRow,
  shown: Readonly<Record<string, unknown>>
): Promise<void> {
  const editable: unknown = await ctx.services.collections.findEntryById(
    row.collection,
    row.entryId,
    {
      as: "system",
      withWorkingDraft: true,
      ...(row.language === null ? {} : { locale: row.language }),
    }
  );
  // The same view: the same revision, and a working draft in both or in
  // neither. The revision alone can't tell them apart, as a held draft
  // carries the live row's.
  const sameView =
    isRecord(editable) &&
    editable[REV] === shown[REV] &&
    (editable[WORKING_DRAFT] === true) === (shown[WORKING_DRAFT] === true);
  if (sameView) return;
  throw NextlyError.conflict({
    reason: "state",
    message:
      "This entry has a pending edit your view of it doesn't show, so the suggestion can't be accepted here. Look at the entry first.",
    logContext: { reason: "ai-suggestion-pending-edit-unseen", id: row.id },
  });
}

/**
 * Refuses, before anything is claimed or written, an accept into a field
 * whose parts have edit rules of their own (`fieldPartsHaveEditRules`): a
 * field group's fields the save judges by itself, keeping a refused part as
 * stored while it saves the rest, which core's write check before the save
 * doesn't ask.
 *
 * TODO: goes away once core judges field-group child rules through its
 * per-field write refusals (`entryWriteRefusals`), when `mayWriteEntry`
 * judges them too.
 */
async function requireFillable(row: SuggestionRow): Promise<void> {
  const ruled = await fieldPartsHaveEditRules({
    collection: row.collection,
    field: row.field,
  });
  if (!ruled) return;
  throw new NextlyError({
    code: "FORBIDDEN",
    publicMessage:
      "AI can't fill this field yet, because some of its parts have their own edit rules. The suggestion is still open.",
    logContext: { reason: "ai-suggestion-field-parts-ruled", id: row.id },
  });
}

/** The refusal of an accept whose field the person may not change. */
function notWritable(row: SuggestionRow, reason: string): NextlyError {
  return new NextlyError({
    code: "FORBIDDEN",
    publicMessage: `You may not change ${row.field}, so this suggestion can't be accepted. It is still open.`,
    logContext: { reason, id: row.id },
  });
}

/**
 * Refuses, before anything is claimed or written, an accept this person
 * couldn't save: core's write check (`mayWriteEntry`) asked for the route's
 * own caller, the suggestion's entry and language, and the one field with
 * the value proposed, so a field rule that reads the value judges it.
 */
async function requireWritable(
  ctx: PluginRouteContext,
  row: SuggestionRow
): Promise<void> {
  if (ctx.caller === null) {
    throw notWritable(row, "ai-suggestion-accept-no-caller");
  }
  if (!(await mayWriteProposal(ctx, row))) {
    throw notWritable(row, "ai-suggestion-field-not-writable");
  }
}

/**
 * Whether the route's caller may write the suggestion's proposal into its
 * field: core's write check (`mayWriteEntry`) for their identity, the
 * suggestion's entry and language, and the one field with the value
 * proposed, so a field rule that reads the value judges it.
 */
async function mayWriteProposal(
  ctx: PluginRouteContext,
  row: SuggestionRow
): Promise<boolean> {
  if (ctx.caller === null) return false;
  return mayWriteEntry(await ctx.caller.identity(), {
    collection: row.collection,
    id: row.entryId,
    fields: [row.field],
    data: { [row.field]: proposedOf(row) },
    ...(row.language === null ? {} : { locale: row.language }),
  });
}

/**
 * The final guard: refuses an accept whose save kept back any part of the
 * proposed value. The save's own field rules strip what the person may not
 * change without a word: the whole field, or a child of a group or a list's
 * row, whose stored value is kept while its siblings are saved. Thrown
 * inside the accept's transaction, so the save is undone with it, the part
 * it kept back and the parts it wrote alike; the claim is put back, and the
 * suggestion stays open.
 *
 * A leaf the proposal changed that the save left at its value from before
 * is judged refused (`savedKeptBack`, at every depth), since the field
 * rules put a refused value back as it was; a normalisation that lands
 * exactly on the previous value is refused with it, the safe reading. A
 * field stored exactly as proposed kept nothing back. Any other difference
 * may be what the save's hooks made of the proposal (a trimmed copy of it,
 * say): core's write check is asked again for that one
 * ({@link mayWriteProposal}, in the suggestion's language, with the whole
 * proposal, judged at every depth), and where the person may still write
 * all of it, the save went through as the hooks made it.
 *
 * @throws NextlyError (`FORBIDDEN`) naming the field, never a value.
 */
async function assertStored(
  ctx: PluginRouteContext,
  row: SuggestionRow,
  previous: unknown,
  written: unknown
): Promise<void> {
  const item = isRecord(written) ? written["item"] : undefined;
  if (!isRecord(item) || !Object.hasOwn(item, row.field)) {
    throw notStored(row);
  }
  // A leaf the proposal changed that the save left at its value from
  // before: the save's field rules put a refused value back as it was, so
  // it is judged refused, failing closed.
  // TODO: precise per-field write refusals from core (`entryWriteRefusals`)
  // replace this inference.
  if (savedKeptBack(proposedOf(row), previous, item[row.field])) {
    throw notStored(row);
  }
  if (isDeepStrictEqual(item[row.field], proposedOf(row))) return;
  if (!(await mayWriteProposal(ctx, row))) throw notStored(row);
}

/** The refusal of an accept whose save kept back a part of the proposal. */
function notStored(row: SuggestionRow): NextlyError {
  return new NextlyError({
    code: "FORBIDDEN",
    publicMessage: `Part of this suggestion couldn't be saved, as you may not change all of ${row.field}, so nothing was saved. It is still open.`,
    logContext: { reason: "ai-suggestion-value-not-stored", id: row.id },
  });
}

/**
 * Puts a claimed suggestion back as it was, open again with its target's
 * open key, so it is still there to decide. Where a newer suggestion took
 * the target meanwhile, this one is superseded: it is removed, and its run
 * discarded, as a replaced suggestion's is. The one rule for a claim that
 * ends without an accept: a failed save's, which ends its own claim alone,
 * and a lapsed claim's ({@link recovered}), which ends only a claim whose
 * lease has lapsed. Either way a claim someone else holds now is left.
 */
async function putBack(
  site: SuggestionSite,
  row: SuggestionRow,
  before: AISuggestionState,
  holder: ClaimHolder
): Promise<void> {
  try {
    await reopenClaim(site.db, row.id, before, openKeyOf(row), holder);
  } catch (error) {
    if (!isUniqueViolation(site.dialect, error)) throw error;
    // Removed, and its run discarded, only while `holder` still holds it,
    // in one transaction: a removal whose run couldn't be settled is undone,
    // so the claim is still there for its recovery to settle.
    await site.db.transaction(async tx => {
      const removed = await removeClaim(tx, row.id, holder);
      if (removed && row.runId !== null) {
        await updateRunResult(tx, row.runId, "discarded");
      }
    });
  }
}

/**
 * What an accept saves: the proposed value in its field, against the entry
 * version the person was shown (`rev`), so a save made since fails as stale
 * rather than being written over; and, for a value per language, the machine
 * origin with the model as its engine, as the site's provenance reads it.
 */
function acceptedValues(
  row: SuggestionRow,
  rev: unknown
): Record<string, unknown> {
  const engine = `${row.provider ?? "unknown"}:${row.model ?? "unknown"}`;
  return {
    [row.field]: proposedOf(row),
    ...(typeof rev === "string" ? { [REV]: rev } : {}),
    ...(row.language === null
      ? {}
      : {
          _provenance: {
            [row.field]: { origin: "machine", engine: engine.slice(0, 191) },
          },
        }),
  };
}

/**
 * Records an accept in the transaction its save is made in: the run's
 * ledger row kept, and what AI made the version it wrote with (and who
 * accepted it). Either failing undoes the save and the accept with it.
 */
async function recordAccepted(
  tx: PluginTransaction,
  row: SuggestionRow,
  reviewerId: string,
  written: unknown
): Promise<void> {
  if (row.runId !== null) await updateRunResult(tx, row.runId, "kept");
  await insertVersionOrigin(tx, {
    collection: row.collection,
    entryId: row.entryId,
    language: row.language,
    via: "accepted",
    attribution: row,
    // Exactly the versions the person's save recorded, as it answered them.
    versions: recordedVersionsOf(written),
    suggestionId: row.id,
    reviewerId,
  });
}

/** The durable versions a save answered it recorded (`versions`), or none. */
function recordedVersionsOf(
  written: unknown
): { versionNo: number; locale: string | null }[] {
  const versions = isRecord(written) ? written["versions"] : undefined;
  if (!Array.isArray(versions)) return [];
  return versions.flatMap((version: unknown) =>
    isRecord(version) && typeof version["versionNo"] === "number"
      ? [
          {
            versionNo: version["versionNo"],
            locale:
              typeof version["locale"] === "string" ? version["locale"] : null,
          },
        ]
      : []
  );
}

/** Where a stored suggestion goes, for a row's facts. */
function placeOfRow(row: SuggestionRow) {
  return {
    collection: row.collection,
    entryId: row.entryId,
    field: row.field,
    language: row.language,
    suggestionId: row.id,
  };
}

/**
 * Dismisses an open suggestion, removing it at once: by a signed-in person
 * who may read its entry and edit it, both in the suggestion's language, or
 * by an API key, for
 * suggestions made for the key's owner (its own, as a key acts for its
 * owner). Which key made a suggestion is recorded for attribution alone and
 * decides nothing here. An accepted suggestion is a record of a person's
 * review, and isn't dismissed.
 */
export async function dismissSuggestion(
  site: SuggestionSite,
  ctx: PluginRouteContext,
  req: Request,
  id: string
): Promise<void> {
  const decider = deciderOf(ctx);
  if (decider.kind === "principal" || decider.kind === "none") {
    throw NextlyError.personOnly({
      doing: "dismiss an AI suggestion",
      logContext: { reason: "ai-suggestion-dismiss-no-staff" },
    });
  }
  const { row } = await readableAndRecovered(site, ctx, req, id);
  // A person dismisses where they may edit the entry in the suggestion's
  // language: core's write check for this entry, asked in that language, as
  // their own save in it is judged.
  const allowed =
    decider.kind === "person"
      ? ctx.caller !== null &&
        (await mayWriteEntry(await ctx.caller.identity(), {
          collection: row.collection,
          id: row.entryId,
          ...(row.language === null ? {} : { locale: row.language }),
        }))
      : row.personId !== null && row.personId === decider.userId;
  if (!allowed) {
    throw NextlyError.forbidden({
      logContext: { reason: "ai-suggestion-dismiss-not-allowed", id },
    });
  }
  if (stateOf(row) === "accepted" || stateOf(row) === "accepting") {
    throw alreadyDecided(id);
  }
  // Removed, and its run discarded, in one transaction: a removal whose run
  // couldn't be settled is undone, so the suggestion is still there for the
  // dismissal to be tried again, and no run is left waiting on one that's
  // gone.
  const removed = await site.db.transaction(async tx => {
    if (!(await removeOpenSuggestion(tx, id))) return false;
    if (row.runId !== null) {
      await updateRunResult(tx, row.runId, "discarded");
    }
    return true;
  });
  if (!removed) throw alreadyDecided(id);
  await writeActivity(
    site.audit,
    SUGGESTION_AUDIT_KINDS.dismissed,
    decider.userId,
    factsOf(
      attributionOf(row),
      placeOfRow(row),
      decider.kind === "person" ? "session" : "api-key"
    ),
    req
  );
}
