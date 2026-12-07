/**
 * Visitors' files sent before they were private, moved out of the media
 * library into the plugin's private `form-files` on upgrade.
 *
 * Each such file is a media item an upload record (`form-uploads.media`)
 * names, and a submission's answer names by its id. A sweep moves them one
 * media item at a time, in steps that each leave the site whole, so a move
 * stopped anywhere carries on at the step it reached:
 *
 * 1. Copy: the item's bytes into `form-files`, under the item's name and
 *    type, marked with the item it came from (`movedFrom`). A copy an
 *    earlier run made is found by that mark and used again.
 * 2. Verify: the copy is read back and its SHA-256 compared with the
 *    original's. A copy that differs is deleted, and the item left as it was.
 * 3. Switch: for each submission, its upload records name the copy too,
 *    then its answer names the copy instead of the item.
 * 4. The original: deleted once nothing else on the site uses it (a page it
 *    was placed on, an avatar) and no notification still waiting to send
 *    names it, durably, then the records stop naming it. One kept is in the
 *    library still, and the nightly pass deletes it once nothing needs it
 *    (`freeMovedOriginals`), or deleting its submissions does.
 *
 * Nothing is deleted before its copy is verified and every answer names the
 * copy. A file `form-files` cannot take (a type a browser runs, such as SVG,
 * or one larger than `uploads.maxFileSize`) stays in the library, and so
 * does everything while this site cannot keep files privately: the admin
 * says which, and what to do about them (`planMove`).
 *
 * Only claimed uploads move. One no submission claimed is deleted within a
 * day by the nightly pass, as before.
 *
 * @module handlers/visitor-file-move
 */
import { createHash } from "node:crypto";

import {
  defineJob,
  type JobDefinition,
  NextlyError,
  type PluginContext,
  type PluginFilesApi,
} from "@nextlyhq/plugin-sdk";

import { formFilesMaxSize, formFileTypes } from "../collections/files";
import { sendsSlugOf } from "../collections/sends";
import { FORM_UPLOADS_SLUG } from "../collections/uploads";
import type { ResolvedFormBuilderConfig } from "../types";

import { asPluginSubmission } from "./prepare-submission";
import { answersOf } from "./upload-claims";
import { fileStoreProblem, formFilesSlug } from "./visitor-file-store";

/** The move's sweep: kept queued, so every run of the jobs carries it on. */
export const MOVE_VISITOR_FILES_JOB = "form-builder:move-visitor-files";

/** Upload records read at a time. */
const PAGE = 50;

/** The most media items the admin's report reads before it says "about". */
const PLAN_LIMIT = 1000;

/** An upload record, as the move reads it. */
interface UploadRow {
  id: unknown;
  media?: unknown;
  file?: unknown;
  form?: unknown;
  field?: unknown;
  submission?: unknown;
}

/** What the move reads, copies, switches and deletes with. */
export interface MoveDeps {
  own: PluginContext["services"]["ownCollections"];
  collections: Pick<PluginContext["services"]["collections"], "updateEntry">;
  media: Pick<
    PluginContext["services"]["media"],
    "findById" | "readBytes" | "isInUse" | "delete"
  >;
  files: Pick<PluginFilesApi, "store" | "read" | "delete">;
  logger: Pick<PluginContext["logger"], "warn" | "error">;
  uploadsSlug: string;
  filesSlug: string;
  submissionsSlug: string;
  /** The notifications each submission queued, and where each stands. */
  sendsSlug: string;
  /** What queues the move's continuation. */
  jobs: Pick<PluginContext["services"]["jobs"], "queue">;
  /** The types `form-files` takes. */
  accepted: ReadonlySet<string>;
  /** The largest file `form-files` takes. */
  maxSize: number;
}

/** Why a media item stays in the library rather than moving. */
export type StaysBecause = "type" | "size" | "content" | "missing";

/** What moving one media item came to. */
export type MoveOutcome =
  | "moved"
  | "kept-in-use"
  | "failed"
  | { readonly stays: StaysBecause };

function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Every claimed upload record naming media item `mediaId`, a page at a time:
 * a file trusted writes shared has a record per submission, with no limit.
 */
async function holdersOf(
  deps: MoveDeps,
  mediaId: string
): Promise<UploadRow[]> {
  const holders: UploadRow[] = [];
  for (;;) {
    const after = textOf(holders.at(-1)?.id);
    const { data } = await deps.own.listEntries(deps.uploadsSlug, {
      where: {
        media: { equals: mediaId },
        submission: { exists: true },
        releasedAt: { exists: false },
        ...(after === undefined ? {} : { id: { greater_than: after } }),
      },
      sort: { field: "id", direction: "asc" },
      pagination: { limit: PAGE },
      depth: 0,
    });
    holders.push(...(data as UploadRow[]));
    if (data.length < PAGE) return holders;
  }
}

/** The media item's record, or `undefined` when it is gone. */
async function mediaItem(deps: MoveDeps, mediaId: string) {
  try {
    // The move is the plugin's own work, read as itself.
    return await deps.media.findById(mediaId, { as: "system" });
  } catch (error) {
    if (NextlyError.isNotFound(error)) return undefined;
    throw error;
  }
}

/** Why `item` cannot be kept in `form-files`, or `undefined` when it can. */
function staysBecause(
  deps: MoveDeps,
  item: { mimeType: string; size: number }
): StaysBecause | undefined {
  if (!deps.accepted.has(item.mimeType.trim().toLowerCase())) return "type";
  if (item.size > deps.maxSize) return "size";
  return undefined;
}

/** The copy an earlier run made of `mediaId`, if it made one. */
async function earlierCopy(
  deps: MoveDeps,
  mediaId: string
): Promise<string | undefined> {
  const { data } = await deps.own.listEntries(deps.filesSlug, {
    where: { movedFrom: { equals: mediaId } },
    pagination: { limit: 1 },
    depth: 0,
  });
  const row = (data as Array<{ id?: unknown }>)[0];
  return row === undefined ? undefined : String(row.id);
}

/** Whether the copy `fileId` holds exactly the bytes hashing to `expected`. */
async function copyMatches(
  deps: MoveDeps,
  fileId: string,
  expected: string
): Promise<boolean> {
  const copy = await deps.files.read(deps.filesSlug, fileId);
  return copy !== null && sha256(copy.bytes) === expected;
}

/** The original's record, bytes and hash, or why it stays in the library. */
async function readOriginal(
  deps: MoveDeps,
  mediaId: string
): Promise<
  | {
      item: { filename: string; originalFilename: string; mimeType: string };
      bytes: Buffer;
      hash: string;
    }
  | { stays: StaysBecause }
> {
  const item = await mediaItem(deps, mediaId);
  if (item === undefined) return { stays: "missing" };
  const stays = staysBecause(deps, item);
  if (stays !== undefined) return { stays };
  const bytes = await deps.media.readBytes(
    mediaId,
    { maxBytes: deps.maxSize },
    { as: "system" }
  );
  if (bytes === null) return { stays: "missing" };
  return { item, bytes, hash: sha256(bytes) };
}

/** A new copy of the original in `form-files`, or why it cannot be one. */
async function storeCopy(
  deps: MoveDeps,
  mediaId: string,
  holder: UploadRow,
  original: Exclude<
    Awaited<ReturnType<typeof readOriginal>>,
    { stays: StaysBecause }
  >
): Promise<string | { stays: StaysBecause }> {
  try {
    const stored = await deps.files.store(deps.filesSlug, {
      bytes: original.bytes,
      filename: original.item.originalFilename || original.item.filename,
      mimeType: original.item.mimeType,
      data: {
        form: textOf(holder.form) ?? "",
        field: textOf(holder.field) ?? "",
        movedFrom: mediaId,
      },
    });
    return stored.id;
  } catch (error) {
    // Its bytes are not the type it was sent as: not a file to keep here.
    if (NextlyError.isCode(error, "VALIDATION_ERROR")) {
      return { stays: "content" };
    }
    throw error;
  }
}

/**
 * Steps 1 and 2: a verified copy of `mediaId` in `form-files`, its id, or
 * why there is none.
 */
async function verifiedCopy(
  deps: MoveDeps,
  mediaId: string,
  holder: UploadRow
): Promise<{ copy: string } | { stays: StaysBecause } | "failed"> {
  const earlier = await earlierCopy(deps, mediaId);
  const original = await readOriginal(deps, mediaId);
  if ("stays" in original) {
    // The original is gone, but a copy was made before it went: a record
    // that came to name it later (a submission claiming it while the move
    // freed it) is pointed at that copy rather than left naming nothing.
    if (original.stays === "missing" && earlier !== undefined) {
      return { copy: earlier };
    }
    return original;
  }

  if (earlier !== undefined) {
    if (await copyMatches(deps, earlier, original.hash)) {
      return { copy: earlier };
    }
    // The original changed after it was copied (its file replaced in the
    // media library). An answer may name the copy already, so neither is
    // deleted: both stay, and the log says so for someone to decide.
    noteChangedOriginal(deps, mediaId, earlier);
    return "failed";
  }

  const copy = await storeCopy(deps, mediaId, holder, original);
  if (typeof copy !== "string") return copy;
  if (await copyMatches(deps, copy, original.hash)) return { copy };
  await deps.files.delete(deps.filesSlug, copy);
  deps.logger.error(
    "[form-builder] A visitor's file was copied into private storage, but the copy did not match the original. The original is kept; the move tries again on its next run.",
    { mediaId }
  );
  return "failed";
}

/** The submission `id`, or `undefined` when it is gone. */
async function submissionOf(
  deps: MoveDeps,
  id: string
): Promise<{ data?: unknown; _rev?: unknown } | undefined> {
  try {
    return await deps.own.findEntryById(deps.submissionsSlug, id);
  } catch (error) {
    if (NextlyError.isNotFound(error)) return undefined;
    throw error;
  }
}

/** `answer` with each mention of `from` replaced by `to`. */
function renamed(answer: unknown, from: string, to: string): unknown {
  if (answer === from) return to;
  // The same list when nothing in it changes, so an unchanged answer is
  // not written again.
  if (Array.isArray(answer) && answer.includes(from)) {
    return answer.map(item => (item === from ? to : item));
  }
  return answer;
}

/** The submission `id`'s answers, each naming `to` where they named `from`. */
async function renameInAnswers(
  deps: MoveDeps,
  submissionId: string,
  from: string,
  to: string
): Promise<void> {
  const submission = await submissionOf(deps, submissionId);
  if (submission === undefined) return;
  const answers = answersOf(submission.data);
  const next = Object.fromEntries(
    Object.entries(answers).map(([field, answer]) => [
      field,
      renamed(answer, from, to),
    ])
  );
  if (Object.keys(next).every(field => next[field] === answers[field])) return;
  // The version read: an answer edited meanwhile is not written over, and
  // the move tries this submission again on its next run.
  await deps.collections.updateEntry(
    deps.submissionsSlug,
    submissionId,
    asPluginSubmission(
      { data: next, _rev: submission._rev },
      { keepAsEvidence: false, fileMove: true }
    ),
    { as: "system" }
  );
}

/**
 * Step 3: every holder, and every answer, names the copy `fileId`: for each
 * submission, its records first, then its answer.
 *
 * In that order, the answer naming the copy is judged held by the
 * submission's own record, as the original was, rather than recorded as a
 * new holder of a file another submission holds. A switch stopped between
 * the two leaves a record naming both, which the nightly pass finishes
 * before the original goes (`freeMovedOriginals`).
 */
async function switchToCopy(
  deps: MoveDeps,
  mediaId: string,
  fileId: string,
  holders: readonly UploadRow[]
): Promise<void> {
  const bySubmission = new Map<string, UploadRow[]>();
  for (const holder of holders) {
    const id = textOf(holder.submission);
    if (id === undefined) continue;
    bySubmission.set(id, [...(bySubmission.get(id) ?? []), holder]);
  }
  for (const [submissionId, records] of bySubmission) {
    for (const record of records) {
      if (textOf(record.file) === fileId) continue;
      await deps.collections.updateEntry(
        deps.uploadsSlug,
        String(record.id),
        // Set alone, on a record only this plugin writes.
        { file: fileId, _overwrite: true },
        { as: "system" }
      );
    }
    await renameInAnswers(deps, submissionId, mediaId, fileId);
  }
}

/** Where a notification still waits to be sent, or is being sent. */
const PENDING_SENDS = ["waiting", "retrying", "sending"];

/**
 * Whether a notification one of `holders`' submissions queued is still to
 * be sent: it was queued naming the original, and reads it when it sends.
 */
async function sendPending(
  deps: MoveDeps,
  holders: readonly UploadRow[]
): Promise<boolean> {
  const submissions = [
    ...new Set(holders.flatMap(holder => textOf(holder.submission) ?? [])),
  ];
  if (submissions.length === 0) return false;
  const pending = await deps.own.count(deps.sendsSlug, {
    where: {
      submission: { in: submissions },
      state: { in: PENDING_SENDS },
    },
  });
  return pending > 0;
}

/**
 * Say that the original changed after it was copied: both are kept, for
 * someone to decide which, since an answer may name the copy already.
 */
function noteChangedOriginal(
  deps: MoveDeps,
  mediaId: string,
  copy: string | undefined
): void {
  deps.logger.error(
    "[form-builder] A visitor's file in the media library changed after it was copied into private storage. Both are kept; the move leaves this file until someone decides which to keep.",
    { mediaId, copy }
  );
}

/**
 * Whether the original still holds the bytes its copy does, read just
 * before the original is deleted: one replaced in the media library since
 * it was copied is kept, with its copy, and the log says so for someone to
 * decide which to keep.
 */
async function stillTheCopy(
  deps: MoveDeps,
  mediaId: string,
  copy: string
): Promise<boolean> {
  const original = await readOriginal(deps, mediaId);
  const same =
    !("stays" in original) && (await copyMatches(deps, copy, original.hash));
  if (!same) noteChangedOriginal(deps, mediaId, copy);
  return same;
}

/**
 * Step 4: the original deleted once nothing else uses it and no
 * notification waits to send it, then no longer named by the records.
 * Answers whether it was.
 */
async function freeOriginal(
  deps: MoveDeps,
  mediaId: string,
  holders: readonly UploadRow[],
  fileId: string
): Promise<boolean> {
  if ((await mediaItem(deps, mediaId)) !== undefined) {
    if (await sendPending(deps, holders)) return false;
    if (await deps.media.isInUse(mediaId, { as: "system" })) return false;
    if (!(await stillTheCopy(deps, mediaId, fileId))) return false;
    // The original is the plugin's own upload, deleted as itself.
    await deps.media.delete(mediaId, { as: "system" });
  }
  for (const holder of holders) {
    await deps.collections.updateEntry(
      deps.uploadsSlug,
      String(holder.id),
      { media: null, _overwrite: true },
      { as: "system" }
    );
  }
  return true;
}

/** Move the media item `mediaId` the claimed records name. */
export async function moveMediaItem(
  deps: MoveDeps,
  mediaId: string
): Promise<MoveOutcome> {
  const holders = await holdersOf(deps, mediaId);
  if (holders.length === 0) return "moved";
  const copied = holders.map(holder => textOf(holder.file));
  let fileId = copied.find(Boolean);
  if (fileId === undefined || copied.some(id => id !== fileId)) {
    const copy = await verifiedCopy(deps, mediaId, holders[0]);
    if (copy === "failed" || "stays" in copy) return copy;
    fileId = copy.copy;
  }
  await switchToCopy(deps, mediaId, fileId, holders);
  return (await freeOriginal(deps, mediaId, holders, fileId))
    ? "moved"
    : "kept-in-use";
}

function pastDeadline(deadline: Date | undefined): boolean {
  return deadline !== undefined && Date.now() >= deadline.getTime();
}

/** A page of the upload records `where` selects, after the record `after`. */
async function recordsAfter(
  deps: MoveDeps,
  where: Record<string, unknown>,
  after: string | undefined
): Promise<UploadRow[]> {
  const { data } = await deps.own.listEntries(deps.uploadsSlug, {
    where: {
      ...where,
      media: { exists: true },
      releasedAt: { exists: false },
      ...(after === undefined ? {} : { id: { greater_than: after } }),
    },
    sort: { field: "id", direction: "asc" },
    pagination: { limit: PAGE },
    depth: 0,
  });
  return data;
}

/** Where a walk through the records stopped, or that it went through all. */
type Walked =
  | { readonly complete: true }
  | { readonly complete: false; readonly after?: string };

/**
 * Each media item the upload records `where` selects name, once, in the
 * records' id order from just after the record `from`: `visit` is handed
 * its id and the first record naming it, and answers `false` to stop. Stops
 * at `deadline` too, saying after which record, so a later walk carries on.
 */
async function eachMediaItem(
  deps: MoveDeps,
  where: Record<string, unknown>,
  visit: (mediaId: string, row: UploadRow) => Promise<boolean | void>,
  deadline?: Date,
  from?: string
): Promise<Walked> {
  const seen = new Set<string>();
  let after = from;
  for (;;) {
    const rows = await recordsAfter(deps, where, after);
    for (const row of rows) {
      if (pastDeadline(deadline)) return { complete: false, after };
      after = String(row.id);
      const mediaId = textOf(row.media) ?? "";
      if (seen.has(mediaId)) continue;
      seen.add(mediaId);
      if ((await visit(mediaId, row)) === false) {
        return { complete: false, after };
      }
    }
    if (rows.length < PAGE) return { complete: true };
  }
}

/**
 * Move one media item, a failure of its own logged and passed over rather
 * than stopping the run: the next run tries it again, and the files after
 * it are reached.
 */
async function moveOne(deps: MoveDeps, mediaId: string): Promise<void> {
  try {
    noteStaying(deps, mediaId, await moveMediaItem(deps, mediaId));
  } catch (error) {
    deps.logger.error(
      "[form-builder] A visitor's file sent before files were private could not be moved this time; the move tries it again on its next run.",
      { mediaId, error: error instanceof Error ? error.message : "unknown" }
    );
  }
}

/** Say in the log why a file stays that the admin's report cannot tell. */
function noteStaying(deps: MoveDeps, mediaId: string, outcome: MoveOutcome) {
  if (typeof outcome === "string") return;
  if (outcome.stays !== "missing" && outcome.stays !== "content") return;
  deps.logger.warn(
    outcome.stays === "missing"
      ? "[form-builder] A visitor's file sent before files were private could not be moved: its stored file is missing from the media library."
      : "[form-builder] A visitor's file sent before files were private stays in the media library: its contents are not the type it was sent as.",
    { mediaId }
  );
}

/**
 * Move the claimed visitors' files still in the media library, until
 * `deadline`, from just after the record `from`. A media item that stays (a
 * type or size `form-files` cannot take, bytes not its type, gone) is passed
 * over, and stays in the library. A run stopped at its deadline queues its
 * continuation from where it stopped, so files past a long run of ones that
 * stay are reached; one continuation per place, by its dedupe key.
 */
async function runMove(
  deps: MoveDeps,
  deadline: Date,
  from?: string
): Promise<void> {
  const walked = await eachMediaItem(
    deps,
    { file: { exists: false }, submission: { exists: true } },
    mediaId => moveOne(deps, mediaId),
    deadline,
    from
  );
  if (walked.complete || walked.after === undefined) return;
  await deps.jobs.queue({
    task: MOVE_VISITOR_FILES_JOB,
    input: { after: walked.after },
    dedupeKey: `${MOVE_VISITOR_FILES_JOB}:${walked.after}`,
  });
}

/**
 * The nightly part: originals a move kept because something needed them,
 * deleted once nothing does. Until `deadline`, from just after the record
 * `from`. Answers "done", or after which record to carry on.
 */
export async function freeMovedOriginals(
  deps: MoveDeps,
  deadline: Date,
  from?: string
): Promise<"done" | { afterOriginal?: string }> {
  const walked = await eachMediaItem(
    deps,
    { file: { exists: true } },
    // The whole move again, not only its last step: one stopped while
    // switching its records finishes the switch before the original goes.
    mediaId => moveOne(deps, mediaId),
    deadline,
    from
  );
  if (walked.complete) return "done";
  return walked.after === undefined ? {} : { afterOriginal: walked.after };
}

/**
 * What the move works with, from the plugin's context and its resolved
 * configuration: the slugs as this site installed them, and the types and
 * size `form-files` takes, read from the one place that decides them.
 */
export function moveDepsOf(
  ctx: Pick<PluginContext, "self" | "services" | "logger" | "files">,
  config: ResolvedFormBuilderConfig
): MoveDeps | undefined {
  if (!ctx.files) return undefined;
  const installed = (declared: string) =>
    ctx.self.collections[declared] ?? declared;
  return {
    own: ctx.services.ownCollections,
    collections: ctx.services.collections,
    media: ctx.services.media,
    files: ctx.files,
    logger: ctx.logger,
    uploadsSlug: installed(FORM_UPLOADS_SLUG),
    filesSlug: formFilesSlug(ctx),
    submissionsSlug: installed(config.formSubmissionOverrides.slug),
    sendsSlug: sendsSlugOf(ctx),
    jobs: ctx.services.jobs,
    accepted: new Set(formFileTypes(config.uploads.allowedMimeTypes)),
    maxSize: formFilesMaxSize(config),
  };
}

/** The move's sweep, run by `run` until the deadline the runner gives it. */
export function moveVisitorFilesJob(
  run: (deadline: Date, from: string | undefined) => Promise<void>
): JobDefinition {
  return defineJob<{ after?: string } | null>({
    slug: MOVE_VISITOR_FILES_JOB,
    sweep: true,
    // The sweep starts afresh; a continuation carries on after a record.
    handler: async (input, context) => {
      const after =
        input !== null && typeof input.after === "string"
          ? input.after
          : undefined;
      await run(context.deadline, after);
    },
  });
}

/** How many claimed visitors' files are still in the media library. */
async function filesLeftToMove(
  deps: Pick<MoveDeps, "own" | "uploadsSlug">
): Promise<number> {
  return deps.own.count(deps.uploadsSlug, {
    where: {
      media: { exists: true },
      file: { exists: false },
      submission: { exists: true },
      releasedAt: { exists: false },
    },
  });
}

/** What the move would do, as the Forms admin reports it. */
export interface MovePlan {
  /** Files that will move, their originals deleted. */
  readonly willMove: number;
  /** Files that will move, their originals kept: the site uses them. */
  readonly willMoveKeepOriginal: number;
  /** Moved files whose originals the site still uses, kept in the library. */
  readonly originalsInUse: number;
  /** Files that stay in the library, by why. */
  readonly stay: Readonly<Record<"type" | "size" | "missing", number>>;
  /** Whether every file was read; on a very large site, only the first ones. */
  readonly complete: boolean;
}

/** Where one media item falls in the dry run. */
type PlanEntry =
  | "willMove"
  | "willMoveKeepOriginal"
  | "originalsInUse"
  | "type"
  | "size"
  | "missing";

/** Where the media item `mediaId`, as the record `row` names it, falls. */
async function planEntryOf(
  deps: MoveDeps,
  mediaId: string,
  row: UploadRow
): Promise<PlanEntry> {
  if (textOf(row.file) !== undefined) return "originalsInUse";
  const item = await mediaItem(deps, mediaId);
  if (item === undefined) return "missing";
  const stays = staysBecause(deps, item);
  if (stays === "type" || stays === "size") return stays;
  return (await deps.media.isInUse(mediaId, { as: "system" }))
    ? "willMoveKeepOriginal"
    : "willMove";
}

/**
 * The dry run: what the move would do now, without writing anything. Reads
 * at most {@link PLAN_LIMIT} media items, and says when it stopped short.
 */
export async function planMove(deps: MoveDeps): Promise<MovePlan> {
  const counts: Record<PlanEntry, number> = {
    willMove: 0,
    willMoveKeepOriginal: 0,
    originalsInUse: 0,
    type: 0,
    size: 0,
    missing: 0,
  };
  let read = 0;
  const walked = await eachMediaItem(
    deps,
    { submission: { exists: true } },
    async (mediaId, row) => {
      if (read >= PLAN_LIMIT) return false;
      read++;
      counts[await planEntryOf(deps, mediaId, row)]++;
      return true;
    }
  );
  return {
    willMove: counts.willMove,
    willMoveKeepOriginal: counts.willMoveKeepOriginal,
    originalsInUse: counts.originalsInUse,
    stay: { type: counts.type, size: counts.size, missing: counts.missing },
    complete: walked.complete,
  };
}

/** What the start and the sweep need of the plugin's context. */
type MoveContext = Pick<PluginContext, "self" | "files" | "logger">;

/** Whether this server has said what the move has to do. */
let announced = false;

/**
 * Run the move until `deadline`, where this site can keep visitors' files:
 * never into a disk a serverless host discards, or a storage that cannot
 * keep them private. There the files stay in the library until it can.
 *
 * The first run on a server says, once, in the log, how many files are left
 * to move: said here rather than as the plugin starts, so a start reads
 * nothing for it.
 */
export async function moveWhereKept(
  ctx: MoveContext,
  deps: MoveDeps | undefined,
  deadline: Date,
  from?: string
): Promise<void> {
  if (deps === undefined) return;
  if (!announced) {
    announced = true;
    announceMove(ctx, deps);
  }
  if (fileStoreProblem(ctx) !== undefined) return;
  await runMove(deps, deadline, from);
}

/**
 * The one line about the move: how many visitors' files will move, or that
 * they wait for private storage. Nothing when none are left. Never holds up
 * or fails the run it is said in.
 */
export function announceMove(ctx: MoveContext, deps: MoveDeps): void {
  void filesLeftToMove(deps)
    .then(count => {
      if (count === 0) return;
      const files =
        count === 1 ? "1 visitor's file" : `${count} visitors' files`;
      if (fileStoreProblem(ctx) !== undefined) {
        ctx.logger.warn(
          `[form-builder] ${files} sent before files were private ${count === 1 ? "is" : "are"} still in the media library, and will move into private storage once this site can keep files privately.`
        );
        return;
      }
      ctx.logger.info(
        `[form-builder] ${files} sent before files were private will move from the media library into private storage, in the background. The Forms admin shows what will move and what stays.`
      );
    })
    .catch(() => undefined);
}
