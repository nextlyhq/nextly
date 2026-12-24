/**
 * The Scheduled View: the entries and Singles the reader may read that a
 * publish or an unpublish is still to run on, soonest first, each with its
 * time and, where a release carries it, the release's name.
 *
 * ## Still to run
 *
 * A member of a release in the `scheduled` state, whatever its instant: one
 * whose time has passed and that has not run yet is overdue, and still to run.
 * A document scheduled on its own is the one member of a release of kind
 * `single`, which has no name a person gave it, so its row names none.
 *
 * ## Who is answered
 *
 * Only a reader who may read releases (the releases domain's `mayRead`), the
 * rule the entry list's release filter holds too: a schedule is the releases
 * domain's record. Within it, each document is read as the reader
 * (`readableHeadings`, the read gate and the read rule) in the language the
 * member schedules, and one they may not read now is left out. Only the
 * types the reader's Content menu lists are read.
 *
 * ## Bounded
 *
 * Releases are read soonest first in runs, their members by release, and one
 * walk reads at most {@link SCHEDULED_SCAN} members before it answers: a page
 * then ends where the walk stopped, so the next one continues past what the
 * reader could not see, and the number becomes a floor. A number counts to
 * {@link ATTENTION_COUNT_CAP}, as every number in the panel does.
 *
 * @module domains/content-views/scheduled
 * @experimental
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { z } from "zod";

import { container } from "../../di/container";
import { ATTENTION_COUNT_CAP } from "../../services/dashboard/attention-source";
import {
  bootedHeadingRegistries,
  headingKey,
  readableHeadings,
  type DocumentRef,
} from "../../services/dashboard/readable-headings";
import type { ReadCaller } from "../../services/dashboard/readable-resources";
import {
  ReleasesRepository,
  type ReleaseMemberRow,
  type ReleaseRow,
} from "../releases/releases-repository";
import { callerMayReadReleases } from "../releases/releases-widget-source";

import type { ViewCount } from "./drafts";
import {
  decodePosition,
  encodePosition,
  type ContentViewPage,
  type ContentViewRow,
  type ViewTypes,
} from "./view-rows";

/** The most release members one walk reads before it answers. */
const SCHEDULED_SCAN = 1_000;

/** Releases read per run. */
const RELEASES_PER_RUN = 100;

/** The most runs of releases one walk reads. */
const MAX_RELEASE_RUNS = 50;

/** An instant as a position writes it: an ISO string, nothing longer. */
const positionInstant = z.string().max(40).datetime({ offset: true });

/** An id as a position writes it. */
const positionId = z.string().min(1).max(255);

/**
 * Where a walk stopped, as the View's own order states it: the last member's
 * release by its scheduled instant (none sorts last), its creation instant and
 * its id, then the member by when it was added and its id. A page continues
 * past this point in that order, so a release that published or was cancelled
 * since, and is no longer read, still has a place to continue from.
 *
 * Read back strictly: a value of any other shape is refused as a position
 * this list never wrote. It only says where the walk resumes; what the walk
 * then reads is still only scheduled releases, and each document is still
 * read as the reader.
 */
const scheduledPosition = z
  .object({
    at: positionInstant.nullable(),
    made: positionInstant,
    release: positionId,
    added: positionInstant,
    member: positionId,
  })
  .strict();
type ScheduledPosition = z.infer<typeof scheduledPosition>;

/** A member and the release it belongs to, in the View's order. */
interface Scheduled {
  release: ReleaseRow;
  member: ReleaseMemberRow;
}

/** What one walk found and how far it read. */
interface Walk {
  rows: ContentViewRow[];
  /** Each row's member and release, in the same order as `rows`. */
  positions: ScheduledPosition[];
  /** The walk read every scheduled member there is past its start. */
  end: boolean;
  /** The last member read, where a page that ends here continues. */
  last?: ScheduledPosition;
}

function releases(): ReleasesRepository {
  return new ReleasesRepository(container.get<DrizzleAdapter>("adapter"));
}

/** Two ids in the order the database's id tiebreakers give them. */
function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A release's members in the order they were added, then by id. */
function inAddedOrder(a: ReleaseMemberRow, b: ReleaseMemberRow): number {
  const at = a.createdAt.getTime() - b.createdAt.getTime();
  if (at !== 0) return at;
  return compareIds(a.id, b.id);
}

/** A member's place in the View's order, as a position writes it. */
function positionOf({ release, member }: Scheduled): ScheduledPosition {
  return {
    at: release.scheduledAt ? release.scheduledAt.toISOString() : null,
    made: release.createdAt.toISOString(),
    release: release.id,
    added: member.createdAt.toISOString(),
    member: member.id,
  };
}

/**
 * Two instants of a position in order; none sorts after every instant, as
 * the release order puts an unscheduled one, and two nones tie.
 */
function compareInstants(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return Date.parse(a) - Date.parse(b);
}

/**
 * Two positions in the View's order: the releases' scheduled instants, their
 * creation, their ids, then the members' added instants and ids, as
 * `findReleases`' soonest order and {@link inAddedOrder} sort them.
 */
function comparePositions(a: ScheduledPosition, b: ScheduledPosition): number {
  return (
    compareInstants(a.at, b.at) ||
    compareInstants(a.made, b.made) ||
    compareIds(a.release, b.release) ||
    compareInstants(a.added, b.added) ||
    compareIds(a.member, b.member)
  );
}

/**
 * A run's members in the View's order: release by release as the run lists
 * them, and each release's members in the order they were added.
 */
function inRunOrder(
  batch: ReleaseRow[],
  members: ReleaseMemberRow[]
): Scheduled[] {
  return batch.flatMap(release =>
    members
      .filter(member => member.releaseId === release.id)
      .sort(inAddedOrder)
      .map(member => ({ release, member }))
  );
}

/**
 * Whether a member lies past `after` in the View's order; every member does
 * with no `after`. Judged by the order's values, not by meeting `after`'s own
 * member again, which may have left the scheduled set since.
 */
function pastStart(
  after: ScheduledPosition | undefined
): (each: Scheduled) => boolean {
  return each =>
    after === undefined || comparePositions(positionOf(each), after) > 0;
}

/**
 * The scheduled members after `after`, soonest release first, in runs: each
 * run one read of releases and one of their members.
 */
async function* scheduledRuns(
  after: ScheduledPosition | undefined
): AsyncGenerator<Scheduled[]> {
  const repository = releases();
  const past = pastStart(after);
  for (let run = 0; run < MAX_RELEASE_RUNS; run++) {
    const batch = await repository.findReleases({
      state: "scheduled",
      order: "soonest",
      limit: RELEASES_PER_RUN,
      offset: run * RELEASES_PER_RUN,
    });
    if (batch.length === 0) return;
    const members = await repository.listMembersOf(batch.map(r => r.id));
    const scheduled = inRunOrder(batch, members).filter(past);
    if (scheduled.length > 0) yield scheduled;
    if (batch.length < RELEASES_PER_RUN) return;
  }
}

/** The document a member names, in the language it schedules. */
function refOf(member: ReleaseMemberRow): DocumentRef {
  return {
    kind: member.scopeKind === "single" ? "single" : "collection",
    slug: member.scopeSlug,
    entryId: member.scopeKind === "single" ? "" : member.entryId,
    locale: member.locale,
  };
}

/** The member as a row, under its heading. */
function rowOf(
  { release, member }: Scheduled,
  heading: { title: string; status?: string }
): ContentViewRow {
  const ref = refOf(member);
  return {
    kind: ref.kind,
    slug: ref.slug,
    entryId: ref.entryId,
    locale: member.locale,
    title: heading.title,
    ...(heading.status === undefined ? {} : { status: heading.status }),
    at: (release.scheduledAt ?? release.createdAt).toISOString(),
    action: member.action,
    release:
      release.kind === "release"
        ? { id: release.id, title: release.title }
        : null,
  };
}

/**
 * Walk the scheduled members after `after` until `want` rows the reader may
 * read are in hand, or {@link SCHEDULED_SCAN} members were read.
 */
async function walkScheduled(
  caller: ReadCaller,
  types: ViewTypes,
  after: ScheduledPosition | undefined,
  want: number
): Promise<Walk> {
  const collections = new Set(types.collections);
  const singles = new Set(types.singles);
  const listed = (member: ReleaseMemberRow) =>
    member.scopeKind === "single"
      ? singles.has(member.scopeSlug)
      : collections.has(member.scopeSlug);
  const rows: ContentViewRow[] = [];
  const positions: ScheduledPosition[] = [];
  let read = 0;
  let last: ScheduledPosition | undefined;
  for await (const run of scheduledRuns(after)) {
    const taken = run.slice(0, SCHEDULED_SCAN - read);
    const shown = taken.filter(each => listed(each.member));
    const headings = await readableHeadings(
      shown.map(each => refOf(each.member)),
      caller,
      bootedHeadingRegistries()
    );
    for (const each of taken) {
      read += 1;
      last = positionOf(each);
      const heading = listed(each.member)
        ? headings.get(headingKey(refOf(each.member)))
        : undefined;
      if (heading !== undefined) {
        rows.push(rowOf(each, heading));
        positions.push(last);
      }
      if (rows.length >= want) return { rows, positions, end: false, last };
    }
    if (read >= SCHEDULED_SCAN) return { rows, positions, end: false, last };
  }
  return { rows, positions, end: true, ...(last ? { last } : {}) };
}

/**
 * How many documents the reader may read are scheduled, to the cap; `null`
 * for a reader who may not read releases, for whom the View is absent.
 *
 * @experimental
 */
export async function scheduledCount(
  caller: ReadCaller,
  types: ViewTypes
): Promise<ViewCount | null> {
  if (!(await callerMayReadReleases(caller))) return null;
  const walk = await walkScheduled(
    caller,
    types,
    undefined,
    ATTENTION_COUNT_CAP + 1
  );
  return {
    count: Math.min(walk.rows.length, ATTENTION_COUNT_CAP),
    atLeast: walk.rows.length > ATTENTION_COUNT_CAP || !walk.end,
  };
}

/**
 * One page of the reader's scheduled documents, soonest first, after
 * `before` when it is given; `null` for a reader who may not read releases.
 *
 * @experimental
 */
export async function scheduledPage(
  caller: ReadCaller,
  types: ViewTypes,
  options: { limit: number; before?: string }
): Promise<ContentViewPage | null> {
  if (!(await callerMayReadReleases(caller))) return null;
  const after =
    options.before === undefined
      ? undefined
      : decodePosition(options.before, scheduledPosition);
  const walk = await walkScheduled(caller, types, after, options.limit + 1);
  const rows = walk.rows.slice(0, options.limit);
  // More past this page: a row beyond it was found, or the walk stopped at
  // its bound. The next page starts after the last row shown, or, when the
  // walk stopped before filling the page, after the last member it read.
  const more = walk.rows.length > options.limit || !walk.end;
  if (!more) return { rows };
  const position: ScheduledPosition | undefined =
    walk.rows.length > options.limit
      ? walk.positions[options.limit - 1]
      : walk.last;
  return position ? { rows, next: encodePosition(position) } : { rows };
}
