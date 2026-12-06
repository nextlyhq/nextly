/**
 * `GET /scheduled-work`: whether scheduled work is running, answered by who
 * asks. The admin's one read of it, for the warnings on Background Jobs,
 * Releases and a scheduled document.
 *
 * ## Who is told what
 *
 * - **Someone who can fix it**, a super-admin or a person who may manage
 *   background jobs (the permission Run now needs): the level, when the last
 *   pass started, and how many releases were missed.
 * - **Someone who may read releases**: only whether scheduled publishing is
 *   late or not running.
 * - **Someone who may read neither, but may read a scheduled document** named
 *   in the query: only whether that document won't go out on time, with the
 *   document it is about. Never the level, the last pass or a count.
 * - **Anyone else**: no answer, the same refusal whether or not a document was
 *   named, readable or scheduled.
 *
 * The answer is the health domain's one rule (`readScheduledWorkHealth`),
 * read at most once per request, and narrowed here by dropping fields, never
 * worked out again. A document is read through its own read gate
 * (`documentReadableIn`) as the asking person, and found scheduled by the
 * releases domain's own read of the scheduled releases holding it.
 *
 * @module api/scheduled-work
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { z } from "zod";

import { callerIsSuperAdminOrRefuse } from "../auth/entity-read-access";
import type { AuthContext } from "../auth/middleware";
import { authorizeCallerForAny, isErrorResponse } from "../auth/middleware";
import { container } from "../di/container";
import type { ScheduledWorkHealth } from "../domains/health/health-types";
import { readScheduledWorkHealth } from "../domains/health/scheduled-work-health";
import { ReleasesRepository } from "../domains/releases/releases-repository";
import { callerMayReadReleases } from "../domains/releases/releases-widget-source";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";
import type { ReadCaller } from "../services/dashboard/readable-resources";
import { documentReadableIn } from "../services/lib/document-readable-in";

import { readAccessCaller, readCaller } from "./authenticated-read";
import { privateToSession, respondData } from "./response-shapes";
import { requireRouteAuthentication } from "./route-auth";
import { withErrorHandler } from "./with-error-handler";

/** A document, as a release member names it. */
interface ScheduledWorkDocument {
  scopeKind: "collection" | "single";
  scopeSlug: string;
  entryId: string;
}

/** The answer, by who asked. */
type ScheduledWorkAnswer =
  | ({ access: "manage" } & ScheduledWorkHealth)
  | { access: "releases"; level: ScheduledWorkHealth["level"] }
  | {
      access: "document";
      document: ScheduledWorkDocument;
      /**
       * Whether this document won't go out on time: a scheduled release holds
       * it and scheduled work is late or not running. True before its release
       * is due too, since it won't go out on time unless scheduled work starts
       * running again.
       */
      delayed: boolean;
    };

/**
 * The document the query names, all three of its parts or none. A part sent
 * alone is refused rather than ignored: a document half named and dropped
 * answers a different question.
 */
const DOCUMENT_QUERY = z
  .object({
    scopeKind: z.enum(["collection", "single"]).optional(),
    scopeSlug: z.string().min(1).max(255).optional(),
    entryId: z.string().min(1).max(255).optional(),
  })
  .refine(
    query =>
      [query.scopeKind, query.scopeSlug, query.entryId].every(
        part => part === undefined
      ) ||
      [query.scopeKind, query.scopeSlug, query.entryId].every(
        part => part !== undefined
      ),
    { message: "`scopeKind`, `scopeSlug` and `entryId` go together." }
  );

/** The document a query names, or `undefined` for none. */
function documentOf(
  params: URLSearchParams
): ScheduledWorkDocument | undefined {
  const parsed = DOCUMENT_QUERY.safeParse({
    scopeKind: params.get("scopeKind") ?? undefined,
    scopeSlug: params.get("scopeSlug") ?? undefined,
    entryId: params.get("entryId") ?? undefined,
  });
  if (!parsed.success) {
    throw NextlyError.invalidInput({
      message:
        "`scopeKind` (collection or single), `scopeSlug` and `entryId` name one document, all three together.",
    });
  }
  const { scopeKind, scopeSlug, entryId } = parsed.data;
  return scopeKind === undefined ||
    scopeSlug === undefined ||
    entryId === undefined
    ? undefined
    : { scopeKind, scopeSlug, entryId };
}

/**
 * Whether the caller can fix scheduled work: a super-admin, or a holder of
 * the permission Run now asks for, by the same decision the jobs routes make.
 * Roles that cannot be read end the request rather than answering "no": a
 * super-admin would otherwise be handed a narrower answer, read as all they
 * may see.
 */
async function mayFix(auth: AuthContext, caller: ReadCaller): Promise<boolean> {
  if (await callerIsSuperAdminOrRefuse(readAccessCaller(caller))) return true;
  const verdict = await authorizeCallerForAny(auth, [
    { action: "manage", resource: "background-jobs" },
  ]);
  return !isErrorResponse(verdict);
}

/** Whether a scheduled release, single-document ones included, holds `document`. */
async function isScheduled(
  adapter: DrizzleAdapter,
  document: ScheduledWorkDocument
): Promise<boolean> {
  const holding = await new ReleasesRepository(adapter).scheduledMembersFor({
    documents: [document],
  });
  return holding.length > 0;
}

/** The refusal anyone gets who may be told nothing. */
function noAnswer(reason: string): NextlyError {
  return NextlyError.forbidden({
    logContext: { reason: `scheduled-work-${reason}` },
  });
}

/** The answer for `caller`, or the refusal they get. */
async function answerFor(
  request: Request,
  auth: AuthContext,
  caller: ReadCaller,
  document: ScheduledWorkDocument | undefined
): Promise<ScheduledWorkAnswer> {
  const adapter = container.get<DrizzleAdapter>("adapter");
  if (await mayFix(auth, caller)) {
    return { access: "manage", ...(await readScheduledWorkHealth(adapter)) };
  }
  if (await callerMayReadReleases(caller)) {
    const { level } = await readScheduledWorkHealth(adapter);
    return { access: "releases", level };
  }
  if (document === undefined) throw noAnswer("no-access");
  // Read as the person, through the document's own read gate: a refusal and
  // a missing document are one answer, so neither is told apart here.
  const readable = await documentReadableIn(
    {
      kind: document.scopeKind,
      slug: document.scopeSlug,
      entryId: document.entryId,
    },
    caller,
    null,
    { request }
  );
  if (!readable) throw noAnswer("document-unreadable");
  // Only a scheduled document carries the warning; for any other the state is
  // never read, as it says nothing about that document.
  if (!(await isScheduled(adapter, document))) {
    return { access: "document", document, delayed: false };
  }
  // Warned before its release is due as well: while scheduled work is late or
  // not running, it won't go out on time unless scheduled work starts running
  // again, and saying so early leaves time to fix it.
  const { level } = await readScheduledWorkHealth(adapter);
  return { access: "document", document, delayed: level !== "none" };
}

/**
 * The handler. Private to the session, refusals included: the answer depends
 * on who asks, so no shared cache may replay one person's answer to another.
 */
export const handleScheduledWorkRequest = privateToSession(
  withErrorHandler(async (request: Request): Promise<Response> => {
    // Authenticated before anything is read: the route handler registers
    // services on a cold worker only for a request with credentials.
    const auth = await requireRouteAuthentication(request);
    await getCachedNextly();
    const caller = await readCaller(auth);
    const document = documentOf(new URL(request.url).searchParams);
    // Spread into a plain object, which is what the response body takes.
    return respondData({
      ...(await answerFor(request, auth, caller, document)),
    });
  })
);
