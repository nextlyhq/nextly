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
 * Releases are read soonest first in runs, their members a bounded window of
 * one release at a time, and one walk reads at most {@link SCHEDULED_SCAN}
 * members of at most {@link MAX_RELEASES_READ} releases before it answers: a
 * page then ends where the walk stopped, so the next one continues past what
 * the reader could not see, and the number becomes a floor. A number counts to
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
import { inConfiguredLanguage } from "../../services/lib/document-visibility";
import { configuredLocales } from "../i18n/configured-locales";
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

/** The most runs of releases one walk reads, past those before its start. */
const MAX_RELEASE_RUNS = 50;

/** The most releases one walk reads members of before it answers. */
const MAX_RELEASES_READ = 200;

/** Members read in one window of a release. */
const MEMBER_WINDOW = 100;

/** An instant as a position writes it: an ISO string, nothing longer. */
const positionInstant = z.string().max(40).datetime({ offset: true });

/** An id as a position writes it. */
const positionId = z.string().min(1).max(255);

/**
 * A release's place in the View's order: its scheduled instant (none sorts
 * last), its creation instant and its id, as `findReleases`' soonest order
 * sorts releases. Every reader of releases sees these on the Releases page.
 */
const releasePlace = {
  at: positionInstant.nullable(),
  made: positionInstant,
  release: positionId,
};

/**
 * Past a member the reader was shown: its release's place, then the member by
 * when it was added and its id.
 */
const memberPosition = z
  .object({ ...releasePlace, added: positionInstant, member: positionId })
  .strict();

/**
 * Past the first `skip` members of a release, in the order they were added;
 * none skipped is the release's start. Written where a walk stopped on a
 * member the reader may not open, or at a release it read none of: it names
 * nothing of such a member, only how many of the release's members were
 * passed, a count the Releases page already shows every reader of releases.
 */
const skipPosition = z
  .object({ ...releasePlace, skip: z.number().int().min(0).max(1_000_000) })
  .strict();

/**
 * Where a walk stopped, in the View's own order, so a page continues past it
 * even when that release published or was cancelled since and is no longer
 * read.
 *
 * Read back strictly: a value of any other shape is refused as a position
 * this list never wrote. It only says where the walk resumes; what the walk
 * then reads is still only scheduled releases, and each document is still
 * read as the reader, so a forged or stale one only moves the start.
 */
const scheduledPosition = z.union([memberPosition, skipPosition]);
type ScheduledPosition = z.infer<typeof scheduledPosition>;
type MemberPosition = z.infer<typeof memberPosition>;
type ReleasePlace = Pick<MemberPosition, "at" | "made" | "release">;

/**
 * A member and the release it belongs to, in the View's order, with its
 * place among the release's members in the order they were added, where the
 * walk counted to it (from a release's start or a skip); unknown where the
 * walk began past a member by its values.
 */
interface Scheduled {
  release: ReleaseRow;
  member: ReleaseMemberRow;
  ordinal?: number;
}

/** What one walk found and how far it read. */
interface Walk {
  rows: ContentViewRow[];
  /** Each row's member and release, in the same order as `rows`. */
  positions: MemberPosition[];
  /** The walk read every scheduled member there is past its start. */
  end: boolean;
  /** Where a page continues when the walk stopped at a bound. */
  resume?: ScheduledPosition;
}

/** How far the releases were read: whether a bound stopped them, and the last one. */
interface Reach {
  exhausted: boolean;
  lastRelease?: ReleaseRow;
}

function releases(): ReleasesRepository {
  return new ReleasesRepository(container.get<DrizzleAdapter>("adapter"));
}

/** Two ids in the order the release order's id tiebreaker gives them. */
function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A release's place in the View's order, as a position writes it. */
function placeOf(release: ReleaseRow): ReleasePlace {
  return {
    at: release.scheduledAt ? release.scheduledAt.toISOString() : null,
    made: release.createdAt.toISOString(),
    release: release.id,
  };
}

/** A member's place in the View's order, as a position writes it. */
function positionOf({ release, member }: Scheduled): MemberPosition {
  return {
    ...placeOf(release),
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
 * Two releases' places in order: scheduled instant, creation, then id, as
 * `findReleases`' soonest order sorts them.
 */
function comparePlaces(a: ReleasePlace, b: ReleasePlace): number {
  return (
    compareInstants(a.at, b.at) ||
    compareInstants(a.made, b.made) ||
    compareIds(a.release, b.release)
  );
}

/** A member by the order's own values: when it was added, then its id. */
interface MemberCursor {
  createdAt: Date;
  id: string;
}

/**
 * Where a release's members are read from: past a member by its values, with
 * no place counted; or past the first `skip` members, counted from there; or,
 * with no start inside this release, from its first member, counted from 0.
 */
function windowStart(start: ScheduledPosition | undefined): {
  after?: MemberCursor;
  ordinal?: number;
} {
  if (start === undefined) return { ordinal: 0 };
  if ("member" in start) {
    return { after: { createdAt: new Date(start.added), id: start.member } };
  }
  return { ordinal: start.skip };
}

/**
 * A window's members with their release, each with its place among the
 * release's members where the walk counted to them (`from` the first's).
 */
function numbered(
  release: ReleaseRow,
  members: readonly ReleaseMemberRow[],
  from: number | undefined
): Scheduled[] {
  return members.map((member, index) =>
    from === undefined
      ? { release, member }
      : { release, member, ordinal: from + index }
  );
}

/**
 * One release's members in the order they were added, {@link MEMBER_WINDOW}
 * at a time, from `start` when the walk resumes inside this release: past a
 * member by its added instant and id, or past the first `skip` members. Each
 * window is one bounded read, and no window is read once the walk stops.
 */
async function* releaseWindows(
  repository: ReleasesRepository,
  release: ReleaseRow,
  start: ScheduledPosition | undefined
): AsyncGenerator<Scheduled[]> {
  const begin = windowStart(start);
  // The first window starts past a member or past `skip` of them; each later
  // one past the last member of the window before.
  let after = begin.after;
  let ordinal = begin.ordinal;
  const offset = ordinal ?? 0;
  for (;;) {
    const window = await repository.listMembersWindow(release.id, {
      ...(after !== undefined ? { after } : { offset }),
      limit: MEMBER_WINDOW,
    });
    if (window.length > 0) yield numbered(release, window, ordinal);
    if (ordinal !== undefined) ordinal += window.length;
    const last = window[window.length - 1];
    if (window.length < MEMBER_WINDOW || last === undefined) return;
    after = { createdAt: last.createdAt, id: last.id };
  }
}

/**
 * The scheduled members after `after`, soonest release first, a bounded
 * window of one release's members at a time.
 *
 * The releases are read from `after`'s scheduled instant on, so a later page
 * starts its reading where the page before stopped; releases sharing that
 * instant and coming before `after` are passed over by their place. At most
 * {@link MAX_RELEASES_READ} releases are read into, and `reach` says when that
 * bound, or the runs of releases, stopped the walk before the releases ended.
 */
async function* scheduledWindows(
  after: ScheduledPosition | undefined,
  reach: Reach
): AsyncGenerator<Scheduled[]> {
  const repository = releases();
  let visited = 0;
  for await (const release of scheduledReleases(repository, after, reach)) {
    const order =
      after === undefined ? 1 : comparePlaces(placeOf(release), after);
    if (order < 0) continue;
    if (visited >= MAX_RELEASES_READ) {
      reach.exhausted = true;
      return;
    }
    visited += 1;
    reach.lastRelease = release;
    yield* releaseWindows(repository, release, order === 0 ? after : undefined);
  }
}

/**
 * The scheduled releases, soonest first, from `after`'s scheduled instant on,
 * {@link RELEASES_PER_RUN} a read and at most {@link MAX_RELEASE_RUNS} reads;
 * `reach` says when the reads ran out before the releases did. A run is read
 * only once the one before has been walked.
 */
async function* scheduledReleases(
  repository: ReleasesRepository,
  after: ScheduledPosition | undefined,
  reach: Reach
): AsyncGenerator<ReleaseRow> {
  const from =
    after === undefined || after.at === null
      ? {}
      : { scheduledAfter: new Date(after.at) };
  for (let run = 0; run < MAX_RELEASE_RUNS; run++) {
    const batch = await repository.findReleases({
      state: "scheduled",
      order: "soonest",
      ...from,
      limit: RELEASES_PER_RUN,
      offset: run * RELEASES_PER_RUN,
    });
    yield* batch;
    if (batch.length < RELEASES_PER_RUN) return;
  }
  reach.exhausted = true;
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
    scheduleId: member.id,
    release:
      release.kind === "release"
        ? { id: release.id, title: release.title }
        : null,
  };
}

/**
 * Whether the walk lists a member: one of a type the reader's menu draws, in
 * a language the site configures. A member in a language the site removed is
 * never read: a read in it falls back to the default language, which cannot
 * answer for the translation it schedules. The languages are read once, for
 * the whole walk.
 */
function listedFor(types: ViewTypes): (member: ReleaseMemberRow) => boolean {
  const collections = new Set(types.collections);
  const singles = new Set(types.singles);
  const locales = configuredLocales();
  return member =>
    inConfiguredLanguage(member.locale, locales) &&
    (member.scopeKind === "single" ? singles : collections).has(
      member.scopeSlug
    );
}

/**
 * Each of a window's members' heading as the reader reads it, in one read:
 * none for a member the walk does not list or the reader may not open.
 */
async function windowHeadings(
  window: readonly Scheduled[],
  listed: (member: ReleaseMemberRow) => boolean,
  caller: ReadCaller
): Promise<
  (each: Scheduled) => { title: string; status?: string } | undefined
> {
  const shown = window.filter(each => listed(each.member));
  const headings = await readableHeadings(
    shown.map(each => refOf(each.member)),
    caller,
    bootedHeadingRegistries()
  );
  return each =>
    listed(each.member)
      ? headings.get(headingKey(refOf(each.member)))
      : undefined;
}

/** The last member a walk read, and whether the reader was shown it. */
interface LastRead {
  each: Scheduled;
  shown: boolean;
}

/**
 * How a walk that read every window it was handed ends: at the end where the
 * releases ended; otherwise a bound stopped them, and the next page starts
 * past the last member read when it was in the last release read into, or
 * else at that release, which held none.
 */
async function walkEnded(
  found: Pick<Walk, "rows" | "positions">,
  last: LastRead | undefined,
  reach: Reach
): Promise<Walk> {
  if (!reach.exhausted) return { ...found, end: true };
  const resume =
    last !== undefined && last.each.release.id === reach.lastRelease?.id
      ? await resumeAt(last)
      : reach.lastRelease === undefined
        ? undefined
        : { ...placeOf(reach.lastRelease), skip: 0 };
  return { ...found, end: false, ...(resume ? { resume } : {}) };
}

/**
 * Walk the scheduled members after `after` until `want` rows the reader may
 * read are in hand, or {@link SCHEDULED_SCAN} members, or
 * {@link MAX_RELEASES_READ} releases, were read.
 */
async function walkScheduled(
  caller: ReadCaller,
  types: ViewTypes,
  after: ScheduledPosition | undefined,
  want: number
): Promise<Walk> {
  const listed = listedFor(types);
  const rows: ContentViewRow[] = [];
  const positions: MemberPosition[] = [];
  let read = 0;
  let last: LastRead | undefined;
  const reach: Reach = { exhausted: false };
  for await (const window of scheduledWindows(after, reach)) {
    const taken = window.slice(0, SCHEDULED_SCAN - read);
    const headingOf = await windowHeadings(taken, listed, caller);
    for (const each of taken) {
      read += 1;
      const heading = headingOf(each);
      last = { each, shown: heading !== undefined };
      if (heading !== undefined) {
        rows.push(rowOf(each, heading));
        positions.push(positionOf(each));
      }
      if (rows.length >= want) return { rows, positions, end: false };
    }
    if (read >= SCHEDULED_SCAN && last !== undefined) {
      return { rows, positions, end: false, resume: await resumeAt(last) };
    }
  }
  return walkEnded({ rows, positions }, last, reach);
}

/**
 * Where a page continues after a walk stopped at a bound: past the last member
 * it read. By that member's own values when the reader was shown it;
 * otherwise by how many of its release's members come up to it, a count the
 * Releases page shows every reader of releases. So a position never carries
 * anything of a member the reader may not open.
 */
async function resumeAt(last: LastRead): Promise<ScheduledPosition> {
  const { release, member, ordinal } = last.each;
  if (last.shown) return positionOf(last.each);
  const skip =
    ordinal !== undefined
      ? ordinal + 1
      : await releases().countMembersThrough(release.id, {
          createdAt: member.createdAt,
          id: member.id,
        });
  return { ...placeOf(release), skip };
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
  // walk stopped before filling the page, where `resumeAt` puts it.
  const more = walk.rows.length > options.limit || !walk.end;
  if (!more) return { rows };
  const position: ScheduledPosition | undefined =
    walk.rows.length > options.limit
      ? walk.positions[options.limit - 1]
      : walk.resume;
  return position ? { rows, next: encodePosition(position) } : { rows };
}
