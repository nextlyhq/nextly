/**
 * Read a subject's content events: a document's, or a release's.
 *
 * The one read REST, the Direct API and the plugin service all call, so who
 * may read a subject's events is decided in one place:
 *
 * - **A document that exists** is read through the gate its version history
 *   uses: the read permission for its collection or Single, then the document's
 *   own rules (`assertVersionDocumentReadable`). Its current life is read.
 * - **A document that no longer exists** is read through
 *   `mayReadDeletedDocument`, never by more people than could read it while it
 *   existed. The life its latest deletion ended is read.
 * - **A release** is read by whoever may read releases, through Releases' own
 *   check, whether it still exists or not.
 *
 * Every refusal is "not found", as the version history's is: a distinct
 * refusal would confirm the subject exists to a caller not allowed to know.
 *
 * @module api/subject-events
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { z } from "zod";

import type { AuthenticatedScope } from "../auth/authenticated-scope";
import {
  canReadEntity,
  readAccessCaller,
  type ReadAccessCaller,
} from "../auth/entity-read-access";
import {
  asNotMigrated,
  collectionNotMigrated,
} from "../database/with-db-errors";
import { getService } from "../di";
import { container } from "../di/container";
import { fieldTrustOf } from "../domains/collections/services/collection-query-service";
import { mayReadDeletedDocument } from "../domains/content-events/deleted-document-access";
import type { ContentEventSubject } from "../domains/content-events/record";
import {
  assertPageSize,
  ContentEventsRepository,
  type ContentEventQuery,
  type ContentEventRecord,
} from "../domains/content-events/repository";
import { RELEASE_CONTENT_EVENT_KINDS } from "../domains/releases/release-events";
import { ReleasesRepository } from "../domains/releases/releases-repository";
import { resolveSingleDocumentId } from "../domains/singles/services/single-document-access";
import type { UserContext } from "../domains/singles/types";
import { NextlyError } from "../errors/nextly-error";
import { originalErrorOf } from "../errors/original-error";
import { SHARED_PART } from "../schemas/content-events";
import { registeredSlugsOfKind } from "../services/lib/registered-content-slugs";

import type { PaginationMeta } from "./response-shapes";
import {
  assertVersionDocumentReadable,
  historyLanguagesOf,
  readableHistoryLocales,
} from "./versions-access";

/** Who is reading. */
export interface SubjectEventsCaller {
  /** Trusted server code: every access check is skipped. */
  overrideAccess?: boolean;
  /** The resolved caller, needed unless `overrideAccess`. */
  user?: UserContext;
  /** A scoped API key's own grants, when the caller is one. */
  authenticatedScope?: AuthenticatedScope;
  /** The request behind the read, handed to the document's read hooks. */
  request?: Request;
  /** The caller's hook context, handed to the document's read hooks. */
  context?: Record<string, unknown>;
}

/** What to read of a subject's events. */
export interface SubjectEventsQuery {
  /** Only events of these kinds. */
  kinds?: readonly string[];
  /** Only events that involved these parts (locale codes, or the shared part). */
  parts?: readonly string[];
  /** At most this many events, 1 to 100; 25 when absent. */
  limit?: number;
  /** Only events older than this one: the last item's id, for the next page. */
  before?: string;
}

const DEFAULT_PAGE = 25;

/** A comma-separated list, as `?kind=a,b` carries it; absent or empty is none. */
const listParam = z
  .string()
  .optional()
  .transform(value =>
    value === undefined
      ? undefined
      : value
          .split(",")
          .map(item => item.trim())
          .filter(item => item.length > 0)
  )
  .transform(items => (items?.length ? items : undefined));

/** The query a REST read takes. Bounds on `limit` are the read's own. */
const queryParams = z.object({
  kind: listParam,
  part: listParam,
  limit: z
    .string()
    .regex(/^\d+$/, "limit must be a whole number")
    .transform(Number)
    .optional(),
  before: z.string().trim().min(1).optional(),
});

/** Which subject a read by subject names. */
const subjectParams = z.discriminatedUnion("subject", [
  z.object({
    subject: z.enum(["collection", "single"]),
    slug: z.string().trim().min(1),
    id: z.string().trim().min(1),
  }),
  z.object({ subject: z.literal("release"), id: z.string().trim().min(1) }),
]);

/** Refused input, said in one sentence a caller can act on. */
function invalid(error: z.ZodError): NextlyError {
  return NextlyError.invalidInput({
    message:
      "Read a subject's events with ?kind=, ?part=, ?limit= (1 to 100) and ?before=, each optional.",
    logContext: { issues: error.issues.map(issue => issue.message) },
  });
}

/** The read's query, from a request's search parameters. */
export function parseSubjectEventsQuery(
  params: Record<string, unknown>
): SubjectEventsQuery {
  const parsed = queryParams.safeParse({
    kind: optionalString(params.kind),
    part: optionalString(params.part),
    limit: optionalString(params.limit),
    before: optionalString(params.before),
  });
  if (!parsed.success) throw invalid(parsed.error);
  const { kind, part, limit, before } = parsed.data;
  return {
    ...(kind ? { kinds: kind } : {}),
    ...(part ? { parts: part } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(before !== undefined ? { before } : {}),
  };
}

/** The subject a read by subject names, from its search parameters. */
export function parseSubjectParam(
  params: Record<string, unknown>
): ContentEventSubject {
  const parsed = subjectParams.safeParse({
    subject: optionalString(params.subject),
    slug: optionalString(params.slug),
    id: optionalString(params.id),
  });
  if (!parsed.success) {
    throw NextlyError.invalidInput({
      message:
        "Name the subject: ?subject=collection|single with ?slug= and ?id=, or ?subject=release with ?id=.",
      logContext: { issues: parsed.error.issues.map(issue => issue.message) },
    });
  }
  return parsed.data.subject === "release"
    ? { kind: "release", id: parsed.data.id }
    : {
        kind: parsed.data.subject,
        slug: parsed.data.slug,
        id: parsed.data.id,
      };
}

/** A parameter as text, or undefined when it was not given as text. */
function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * What a document's history shows of a release that published or unpublished
 * it, beside the release named as the event's actor.
 *
 * @experimental
 */
export interface PublishingReleaseView {
  /** Whether the release's name may link to it: it exists and may be read. */
  link: boolean;
  /**
   * Who started the run, from the release's own last scheduling or Publish
   * now before the event. Null for a reader who may not read releases, or when
   * the release recorded neither.
   */
  startedBy: { how: "scheduled" | "publish-now"; name: string | null } | null;
}

/** One event of a subject's history, as the read answers it. */
export type SubjectEventItem = ContentEventRecord & {
  /** Present on an event a release made; see {@link PublishingReleaseView}. */
  release?: PublishingReleaseView;
};

/**
 * A page of a subject's events, newest first, typed as the record alone: the
 * shape the plugin service publishes. The items are the ones
 * {@link readSubjectEventItems} answers, so an event a release made still
 * carries `release` at runtime.
 */
export async function readSubjectEvents(
  subject: ContentEventSubject,
  query: SubjectEventsQuery,
  caller: SubjectEventsCaller
): Promise<{ items: ContentEventRecord[]; meta: PaginationMeta }> {
  return readSubjectEventItems(subject, query, caller);
}

/**
 * A page of a subject's events, newest first, with what a document's history
 * shows beside an event a release made (`release`).
 */
export async function readSubjectEventItems(
  subject: ContentEventSubject,
  query: SubjectEventsQuery,
  caller: SubjectEventsCaller
): Promise<{ items: SubjectEventItem[]; meta: PaginationMeta }> {
  const limit = query.limit ?? DEFAULT_PAGE;
  // Malformed paging fails before any read, by the repository's own bounds.
  assertPageSize(limit);

  const repository = new ContentEventsRepository(
    container.get<DrizzleAdapter>("adapter"),
    getService("logger")
  );
  const page = await readAuthorizedLife(
    subject,
    { ...query, limit },
    caller,
    repository
  );
  const { items, nextBefore } =
    subject.kind === "release"
      ? await visibleReleasePage(
          subject,
          { ...query, limit },
          releaseActorOf(caller),
          repository,
          page
        )
      : { items: page.items, nextBefore: page.nextBefore };
  // Loaded when history is read, not with this route module: boot loads the
  // route, and naming a holder reads the users table through the version
  // author reader, which nothing else at boot needs.
  const { nameEventPeople } = await import(
    "../domains/content-events/named-event-people"
  );
  // A document's events a release made say whether its name links and who
  // started its run; a release's own history needs neither.
  const shown =
    subject.kind === "release"
      ? items
      : await withPublishingReleases(items, caller, repository);
  return {
    // A takeover and an overwrite keep the person they displaced or replaced
    // by id; they are named here, as they are now, so a deleted account is
    // never named from the record.
    items: await nameEventPeople(shown),
    // A cursor walk: page and total describe the window returned, and the
    // next page passes the last item's id as `before`.
    meta: {
      total: items.length,
      page: 1,
      limit,
      totalPages: 1,
      hasNext: nextBefore !== null,
      hasPrev: query.before !== undefined,
      ...(nextBefore === null ? {} : { nextBefore }),
    },
  };
}

/** The release kinds that say who started a run, and how. */
const RUN_STARTERS: ReadonlyMap<string, "scheduled" | "publish-now"> = new Map([
  [RELEASE_CONTENT_EVENT_KINDS.scheduled.name, "scheduled"],
  [RELEASE_CONTENT_EVENT_KINDS.rescheduled.name, "scheduled"],
  [RELEASE_CONTENT_EVENT_KINDS.publishNow.name, "publish-now"],
]);

/**
 * The page's events a release made, each with what its history shows of the
 * release.
 *
 * A reader who may not read releases is given the name the event recorded and
 * nothing more: no link, no one who started it, and no release read for them.
 * For any other reader each release on the page is read once, whatever number
 * of its events the page holds: whether it still exists, and the scheduling
 * and Publish now events that say who started its runs.
 */
async function withPublishingReleases(
  items: ContentEventRecord[],
  caller: SubjectEventsCaller,
  repository: ContentEventsRepository
): Promise<SubjectEventItem[]> {
  const ids = [
    ...new Set(
      items.flatMap(event =>
        event.actorKind === "release" && event.actorId !== null
          ? [event.actorId]
          : []
      )
    ),
  ];
  if (ids.length === 0) return items;

  const mayRead = await getService("releasesService").mayRead(
    releaseActorOf(caller)
  );
  if (!mayRead) {
    return items.map(event =>
      event.actorKind === "release"
        ? { ...event, release: { link: false, startedBy: null } }
        : event
    );
  }

  const existing = new Set(
    (
      await new ReleasesRepository(
        container.get<DrizzleAdapter>("adapter")
      ).findReleases({ ids })
    ).map(release => release.id)
  );
  const starters = new Map(
    await Promise.all(
      ids.map(async id => [id, await runStartersOf(id, repository)] as const)
    )
  );
  return items.map(event => {
    if (event.actorKind !== "release" || event.actorId === null) return event;
    return {
      ...event,
      release: {
        link: existing.has(event.actorId),
        startedBy: startedBefore(starters.get(event.actorId) ?? [], event),
      },
    };
  });
}

/** How many of a release's scheduling events a history read looks back on. */
const RUN_STARTER_LOOKBACK = 100;

/** A release's scheduling and Publish now events, newest first, in one read. */
async function runStartersOf(
  id: string,
  repository: ContentEventsRepository
): Promise<ContentEventRecord[]> {
  const { items } = await repository.listForSubject(
    { kind: "release", id },
    { kinds: [...RUN_STARTERS.keys()], limit: RUN_STARTER_LOOKBACK }
  );
  return items;
}

/**
 * Who started the run that made `event`: the last starter recorded before it.
 * Two events can share a timestamp (SQLite keeps whole seconds), so a tie is
 * broken by the event ids, which are time-ordered: a Publish now pressed just
 * after the event, in the same second, did not start it.
 */
function startedBefore(
  starters: readonly ContentEventRecord[],
  event: Pick<ContentEventRecord, "id" | "occurredAt">
): PublishingReleaseView["startedBy"] {
  const at = event.occurredAt.getTime();
  const starter = starters.find(candidate => {
    const when = candidate.occurredAt.getTime();
    return when < at || (when === at && candidate.id < event.id);
  });
  const how =
    starter === undefined ? undefined : RUN_STARTERS.get(starter.kind);
  if (starter === undefined || how === undefined) return null;
  return { how, name: starter.actorName };
}

/**
 * How many further reads one page of a release's history may make past its
 * first, looking for events its reader may see. Bounded, so a history mostly
 * hidden from its reader costs a request a fixed number of reads; the page's
 * `nextBefore` then says where the scan stopped.
 */
const MAX_FURTHER_HISTORY_READS = 10;

/**
 * A page of a release's history as the caller may be shown it: only the
 * documents they may read, as the release's own document list does
 * (`historyVisibleTo`).
 *
 * Filled from further reads, each starting where the last ended, until it
 * holds `limit` events, the history runs out, or it has made
 * {@link MAX_FURTHER_HISTORY_READS} further reads. The cursor it answers
 * always moves on: the last event returned when the page was cut to
 * `limit`, and otherwise the last row scanned, so a walk can pass any run of
 * events the caller may not see, a bounded number of reads at a time.
 */
async function visibleReleasePage(
  subject: ContentEventSubject,
  query: ContentEventQuery,
  actor: ReturnType<typeof releaseActorOf>,
  repository: ContentEventsRepository,
  first: Awaited<ReturnType<ContentEventsRepository["listForSubject"]>>
): Promise<{ items: ContentEventRecord[]; nextBefore: string | null }> {
  const releases = getService("releasesService");
  const items = await releases.historyVisibleTo(first.items, actor);
  let next = first.nextBefore;
  for (
    let reads = 0;
    items.length < query.limit &&
    next !== null &&
    reads < MAX_FURTHER_HISTORY_READS;
    reads += 1
  ) {
    const more = await repository.listForSubject(subject, {
      ...query,
      before: next,
    });
    items.push(...(await releases.historyVisibleTo(more.items, actor)));
    next = more.nextBefore;
  }
  if (items.length > query.limit) {
    const page = items.slice(0, query.limit);
    return { items: page, nextBefore: page[page.length - 1]?.id ?? null };
  }
  return { items, nextBefore: next };
}

/** How many times a read is authorized again when a life ends under it. */
const LIFE_ATTEMPTS = 3;

/**
 * A page from the life the caller was authorized for.
 *
 * A document can be deleted and made again under the same id between the
 * authorization and the read, and its current life is then one this caller
 * was never judged against. A deletion always records a new end, so a latest
 * end unchanged after the read proves the life read is the life authorized.
 * A changed one means it may not be, so the caller is authorized again, and
 * refused if lives keep ending faster than they can be read.
 */
async function readAuthorizedLife(
  subject: ContentEventSubject,
  query: ContentEventQuery,
  caller: SubjectEventsCaller,
  repository: ContentEventsRepository
): Promise<Awaited<ReturnType<ContentEventsRepository["listForSubject"]>>> {
  for (let attempt = 1; attempt <= LIFE_ATTEMPTS; attempt += 1) {
    const { life, ended, visibleParts } = await authorizeSubject(
      subject,
      query,
      caller,
      repository
    );
    const page = await repository.listForSubject(subject, {
      ...query,
      ...(life === undefined ? {} : { life }),
      ...(visibleParts === undefined ? {} : { visibleParts }),
    });
    // Only the current life can change under a read: an ended one is named by
    // its end, and a release has one life.
    if (life !== "current") return page;
    if ((await repository.latestEnd(subject)) === ended) return page;
  }
  throw refused(subject, "document-life-ended-during-read");
}

/**
 * Refuse a caller who may not read this subject's events, and say which life
 * of it to read, with the subject's latest end as it stood before deciding,
 * and which of its parts the caller may be shown.
 */
async function authorizeSubject(
  subject: ContentEventSubject,
  query: ContentEventQuery,
  caller: SubjectEventsCaller,
  repository: ContentEventsRepository
): Promise<{
  life: ContentEventQuery["life"];
  ended: string | null;
  visibleParts?: readonly string[];
}> {
  if (subject.kind === "release") {
    await authorizeRelease(subject.id, caller);
    // A release id is never reused, so it has one life.
    return { life: undefined, ended: null };
  }
  const ended = await repository.latestEnd(subject);
  if (ended !== null && !(await documentExists(subject, caller))) {
    const life = { endedBy: ended };
    if (caller.overrideAccess) return { life, ended };
    const visibleParts = await authorizeDeletedDocument(subject, query, caller);
    return { life, ended, visibleParts };
  }
  if (caller.overrideAccess) return { life: "current", ended };
  const visibleParts = await authorizeLiveDocument(subject, query, caller);
  return { life: "current", ended, visibleParts };
}

/**
 * A deleted document's gate, and the parts its events may show.
 *
 * A row that is gone cannot be read in any language, so the languages shown
 * are those its history can be asked about (`historyLanguagesOf`), which
 * `mayReadDeletedDocument` decides alike. A
 * language no longer configured is withheld here as it is from a live
 * document's history, and a read naming one is refused.
 */
async function authorizeDeletedDocument(
  subject: Exclude<ContentEventSubject, { kind: "release" }>,
  query: ContentEventQuery,
  caller: SubjectEventsCaller
): Promise<readonly string[]> {
  if (!(await mayReadDeletedDocument(subject, readerOf(caller)))) {
    throw refused(subject, "deleted-document-not-readable");
  }
  const visibleParts = [
    ...(await historyLanguagesOf(subject.kind, subject.slug)),
    SHARED_PART,
  ];
  if ((query.parts ?? []).some(part => !visibleParts.includes(part))) {
    throw refused(subject, "deleted-document-language-not-readable");
  }
  return visibleParts;
}

/**
 * The live document's gate, as its version history has it. The coarse read
 * permission runs here too, because not every entry point has a route that ran
 * it first: the Direct API, a plugin, and the read by subject.
 *
 * Returns the parts the caller may be shown: the shared part and each
 * language they may read the document in.
 */
async function authorizeLiveDocument(
  subject: Exclude<ContentEventSubject, { kind: "release" }>,
  query: ContentEventQuery,
  caller: SubjectEventsCaller
): Promise<readonly string[]> {
  const { user } = caller;
  if (user === undefined) throw refused(subject, "anonymous");
  if (!(await canReadEntity(subject.slug, readerOf(caller), subject.kind))) {
    throw refused(subject, "document-type-not-readable");
  }
  // The hooks see what they would on the caller's own read of the document.
  const hookInputs = {
    ...(caller.request === undefined ? {} : { request: caller.request }),
    ...(caller.context === undefined ? {} : { context: caller.context }),
  };
  // Each language the read names is asked about, and any refused refuses it.
  await assertVersionDocumentReadable(
    subject.kind,
    subject.slug,
    subject.id,
    user,
    caller.authenticatedScope,
    hookInputs,
    (query.parts ?? []).filter(part => part !== SHARED_PART)
  );
  const readable = await readableHistoryLocales(
    subject.kind,
    subject.slug,
    subject.id,
    user,
    caller.authenticatedScope,
    hookInputs
  );
  return [...readable, SHARED_PART];
}

/**
 * Releases' own read check, through a read that runs it before anything else.
 * A refusal means no read authority; null means the release is gone but the
 * caller may read releases, so its events stay readable.
 */
async function authorizeRelease(
  id: string,
  caller: SubjectEventsCaller
): Promise<void> {
  try {
    await getService("releasesService").findByID(id, releaseActorOf(caller));
  } catch (error) {
    if (error instanceof NextlyError && error.code === "FORBIDDEN") {
      throw refused({ kind: "release", id }, "releases-not-readable");
    }
    throw error;
  }
}

/** The caller as Releases judges it: its read check and its document reads. */
function releaseActorOf(caller: SubjectEventsCaller) {
  return {
    userId: caller.user?.id ?? null,
    overrideAccess: caller.overrideAccess === true,
    ...(caller.authenticatedScope === undefined
      ? {}
      : { authenticatedScope: caller.authenticatedScope }),
    ...(caller.user?.roles ? { userRoles: [...caller.user.roles] } : {}),
  };
}

/**
 * Whether the document still exists, read without the caller's access.
 *
 * A database not migrated for the collection is answered ENTITY_NOT_MIGRATED
 * to `caller` by its own trust, not the lookup's: see {@link notMigratedFor}.
 */
async function documentExists(
  subject: Exclude<ContentEventSubject, { kind: "release" }>,
  caller: SubjectEventsCaller
): Promise<boolean> {
  if (subject.kind === "single") {
    return (await resolveSingleDocumentId(subject.slug)) === subject.id;
  }
  // A collection the registry no longer holds has no documents: its slug may
  // be gone, or a Single may have taken it, and the lookup would fail as a
  // fault rather than answer. Its history is then a deleted document's,
  // judged by that gate. A registry that cannot answer says nothing, so the
  // lookup decides as before.
  const collections = await registeredSlugsOfKind("collection");
  if (collections.reachable && !collections.slugs.includes(subject.slug)) {
    return false;
  }
  const result = await getService("collectionsHandler").getEntry({
    collectionName: subject.slug,
    entryId: subject.id,
    overrideAccess: true,
    status: "all",
  });
  if (result.success) return true;
  if (result.statusCode === 404) return false;
  const notMigrated = await notMigratedFor(subject.slug, result, caller);
  if (notMigrated !== undefined) throw notMigrated;
  // Anything else is a fault, not an answer about the document.
  throw NextlyError.internal({
    logContext: {
      reason: "subject-events-document-lookup-failed",
      statusCode: result.statusCode,
      scopeSlug: subject.slug,
      entryId: subject.id,
    },
  });
}

/**
 * The ENTITY_NOT_MIGRATED answer `caller` is owed for a failed lookup of a
 * document in `slug`, or undefined when the lookup failed for another reason.
 *
 * The lookup runs as trusted server code, so its own answer names the table
 * and the field; forwarding it would tell them to a caller held to access
 * rules. The driver error underneath is judged again by `asNotMigrated`, the
 * one place that decides it, with the caller's own field trust, so the reason
 * is the lookup's and the names are only what this caller may be told.
 */
async function notMigratedFor(
  slug: string,
  lookup: object,
  caller: SubjectEventsCaller
): Promise<NextlyError | undefined> {
  const original = originalErrorOf(lookup);
  // The lookup's answer chains the error it judged as its cause.
  const failure =
    NextlyError.is(original) && original.code === "ENTITY_NOT_MIGRATED"
      ? original.cause
      : original;
  const answer = await asNotMigrated(
    failure,
    collectionNotMigrated(getService("collectionRegistryService"), slug, {
      trusted: fieldTrustOf({ overrideAccess: caller.overrideAccess }),
    })
  );
  return NextlyError.is(answer) && answer.code === "ENTITY_NOT_MIGRATED"
    ? answer
    : undefined;
}

/** The caller as an entity-level read decision reads it. */
function readerOf(caller: SubjectEventsCaller): ReadAccessCaller {
  // An anonymous caller reads nothing here: events are read by people and
  // keys, and an empty id is refused by every decision below.
  const user = caller.user ?? { id: "" };
  return readAccessCaller({
    user,
    ...(caller.authenticatedScope === undefined
      ? {}
      : { authenticatedScope: caller.authenticatedScope }),
  });
}

/** "Not found", whatever the reason, with the reason kept for the log. */
function refused(subject: ContentEventSubject, reason: string): NextlyError {
  return NextlyError.notFound({
    logContext: {
      reason,
      subjectKind: subject.kind,
      ...(subject.kind === "release" ? {} : { scopeSlug: subject.slug }),
      subjectId: subject.id,
    },
  });
}
