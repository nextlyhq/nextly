/**
 * `nextly releases list|get|create|add|schedule|publish`: a site's releases, read and worked from
 * the terminal through the same releases service the admin uses (`nextly.releases`), as the
 * person who runs them.
 *
 * Each operation is judged on the stored release permission its service checks first
 * (`read-`, `create-` or `publish-content-releases`), so a person without it is refused before
 * anything is read; the service then makes every check it makes for the admin (a document the
 * person may not act on, a release in the wrong state, a document with a hard problem).
 *
 * - `releases list`: releases, latest first (scheduled ones soonest first), as `{ items, meta }`
 *   with a cursor (`--limit`, `--after`), narrowed by `--state` or `--search`.
 * - `releases get`: one release and its entries; the entries the person may not read counted by
 *   collection, never named.
 * - `releases create`: a new draft release. Publishes nothing.
 * - `releases add`: entries of one collection put into a release, all or none, each to go live
 *   (or, with `--action unpublish`, to come down) when the release does.
 * - `releases schedule`: commits a release to an instant in a time zone.
 * - `releases publish`: runs a release now, putting its entries live.
 *
 * Scheduling and publishing a release change the live site, so both are `critical`: on a live
 * site they wait for a person's approval. Their dry runs read the release's readiness check and
 * name every entry it stops.
 *
 * @module operations/core/releases
 * @experimental
 */
import { z } from "zod";

import { listText } from "../../../cli/render/list-text";
import type { ReadinessFinding } from "../../../domains/releases/readiness/evaluate-readiness";
import type {
  ReleaseMemberRow,
  ReleaseRow,
} from "../../../domains/releases/releases-repository";
import {
  MAX_RELEASE_TITLE_LENGTH,
  type HiddenReleaseMembers,
  type HiddenReleaseProblems,
} from "../../../domains/releases/services/releases-service";
import { NextlyError } from "../../../errors/nextly-error";
import {
  RELEASE_KINDS,
  RELEASE_MEMBER_ACTIONS,
  RELEASE_STATES,
  type ReleaseKind,
  type ReleaseMemberAction,
  type ReleaseState,
} from "../../../schemas/releases/types";
import type { VersionScopeKind } from "../../../schemas/versions/types";
import {
  defineOperation,
  type OperationContext,
  type OperationDefinition,
  type OperationEffects,
} from "../../definition";
import { LIST_PAGE_META } from "../list-page";

/** The stored permissions the releases service checks, as each operation declares its own. */
const READ_RELEASES = {
  kind: "permission",
  name: "read-content-releases",
} as const;
const CREATE_RELEASES = {
  kind: "permission",
  name: "create-content-releases",
} as const;
const PUBLISH_RELEASES = {
  kind: "permission",
  name: "publish-content-releases",
} as const;

/** Reads only. */
const READS: OperationEffects = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
};

/** The doors these run on: the person's machine, and a saved site's command door. */
const DOORS = ["local", "site"] as const;

/** A release's ID, as the site makes them. */
const RELEASE_ID = z.string().min(1).max(200);

/** An entry's ID. */
const ENTRY_ID = z.string().min(1).max(200);

/** The most entries one `releases add` takes: a release holds no more. */
const ADD_MOST = 200;

/** The most releases one page lists, and how many it lists unless told. */
const PAGE_MOST = 200;
const PAGE_DEFAULT = 20;

/** The most releases `--all` lists, a page of the most at a time: past it, the next page's cursor is given. */
const LIST_ALL_MOST = 1_000;

/** A release, as these operations answer it, at version 1. */
const RELEASE = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  state: z.enum(RELEASE_STATES as [ReleaseState, ...ReleaseState[]]),
  kind: z.enum(RELEASE_KINDS as [ReleaseKind, ...ReleaseKind[]]),
  scheduledAt: z.string().nullable(),
  timezone: z.string().nullable(),
  publishedAt: z.string().nullable(),
  createdBy: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Goes up with each change to the release, so a script can tell it changed. */
  revision: z.number(),
});

type ReleaseView = z.infer<typeof RELEASE>;

const ACTION = z.enum(
  RELEASE_MEMBER_ACTIONS as [ReleaseMemberAction, ...ReleaseMemberAction[]]
);

/** What kind of document an entry is: a collection's entry, a Single, or a page. */
const SCOPE = z.enum([
  "collection",
  "single",
  "page",
]) satisfies z.ZodType<VersionScopeKind>;

/** An entry in a release, as `releases get` answers it. */
const ENTRY = z.object({
  scope: SCOPE,
  slug: z.string(),
  id: z.string(),
  /** The one language the entry goes live in, or null for the whole entry. */
  locale: z.string().nullable(),
  action: ACTION,
});

/** Entries the person may not read, counted by collection, never named. */
const HIDDEN = z.object({
  scope: SCOPE,
  slug: z.string(),
  count: z.number(),
});

const GET_OUTPUT = RELEASE.extend({
  entries: z.array(ENTRY),
  hidden: z.array(HIDDEN),
});

type ReleaseWithEntries = z.infer<typeof GET_OUTPUT>;

/** A release's fields, each as `--fields` may name it on a list. */
const LIST_FIELDS = RELEASE.keyof().options;

/** A release's fields with its entries, each as `--fields` may name it on `releases get`. */
const GET_FIELDS = GET_OUTPUT.keyof().options;

/**
 * Where a page of releases ended, as `--after` takes it: the next page's number, and the page size
 * it was counted in, so the next page starts where this one stopped whatever `--limit` says.
 */
const CURSOR = z.object({
  p: z.number().int().min(2),
  l: z.number().int().min(1).max(PAGE_MOST),
});

type Cursor = z.infer<typeof CURSOR>;

function cursorOf(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

/** The page a cursor names, or undefined where it is not one this list gave. */
function cursorRead(cursor: string): Cursor | undefined {
  try {
    const parsed = CURSOR.safeParse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** `item` with only `fields`, where some are named. */
function picked<T extends object>(
  item: T,
  fields: readonly string[] | undefined
): Partial<T> {
  if (fields === undefined) return item;
  return Object.fromEntries(
    Object.entries(item).filter(([key]) => fields.includes(key))
  ) as Partial<T>;
}

const LIST_INPUT = z
  .object({
    state: z
      .enum(RELEASE_STATES as [ReleaseState, ...ReleaseState[]])
      .optional(),
    /** Text in the name or the description, case ignored. */
    search: z.string().min(1).max(200).optional(),
    limit: z.number().int().min(1).max(PAGE_MOST).optional(),
    after: z
      .string()
      .refine(cursor => cursorRead(cursor) !== undefined, {
        message: "is not a cursor `nextly releases list` gave",
      })
      .optional(),
    /** Every page, up to a thousand releases. */
    all: z.boolean().optional(),
    fields: z.array(z.enum(LIST_FIELDS)).min(1).optional(),
  })
  .strict();

const LIST_OUTPUT = z.object({
  items: z.array(RELEASE.partial()),
  meta: LIST_PAGE_META,
});

const ONE_INPUT = z.object({ id: RELEASE_ID }).strict();

const GET_INPUT = z
  .object({
    id: RELEASE_ID,
    fields: z.array(z.enum(GET_FIELDS)).min(1).optional(),
  })
  .strict();

const CREATE_INPUT = z
  .object({
    name: z.string().trim().min(1).max(MAX_RELEASE_TITLE_LENGTH),
    description: z.string().max(10_000).optional(),
  })
  .strict();

const ADD_INPUT = z
  .object({
    release: RELEASE_ID,
    /** The collection the entries are in, by its slug. */
    collection: z.string().min(1).max(200),
    ids: z.array(ENTRY_ID).min(1).max(ADD_MOST),
    /** Whether each entry goes live (the default) or comes down when the release runs. */
    action: ACTION.optional(),
    /** Only this language of each entry, where the collection keeps one per language. */
    locale: z.string().min(1).max(35).optional(),
  })
  .strict();

const SCHEDULE_INPUT = z
  .object({
    id: RELEASE_ID,
    /** The instant, as an ISO 8601 date and time with its offset (`2027-01-05T09:00:00+01:00`). */
    at: z.string().datetime({ offset: true }),
    /** The time zone the instant was chosen in (`Europe/Berlin`), kept with the release. */
    timezone: z.string().min(1).max(100),
  })
  .strict();

/** The Direct API the door handed the run, held to the person: a door that gave none is a defect. */
function releasesOf(context: OperationContext) {
  if (context.site === null) {
    throw NextlyError.internal({
      logContext: {
        reason: "releases-operation-without-site",
        door: context.door,
      },
    });
  }
  return context.site.nextly.releases;
}

/** A stored instant as text: the boundary may hand a date or its ISO text. */
function instant(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

/** A release as these operations answer it: its stored row, with its title as its name. */
function releaseView(row: ReleaseRow): ReleaseView {
  return {
    id: row.id,
    name: row.title,
    description: row.description,
    state: row.state,
    kind: row.kind,
    scheduledAt: instant(row.scheduledAt),
    timezone: row.timezone,
    publishedAt: instant(row.publishedAt),
    createdBy: row.createdBy,
    createdAt: instant(row.createdAt) ?? "",
    updatedAt: instant(row.updatedAt) ?? "",
    revision: row.revision,
  };
}

/** The release `id` names, read as the person; one they can't find is refused as not found. */
async function releaseNamed(
  context: OperationContext,
  id: string
): Promise<ReleaseRow> {
  const row = await releasesOf(context).findByID({ id });
  if (row === null) {
    throw NextlyError.notFound({
      logContext: { reason: "release-not-found", releaseId: id },
    });
  }
  return row;
}

/** What a plan holds of a release, so a run bound to it stops once the release has changed. */
function releaseTarget(row: ReleaseRow) {
  return {
    id: row.id,
    state: row.state,
    revision: row.revision,
    scheduledAt: instant(row.scheduledAt),
    timezone: row.timezone,
  };
}

/** An entry as a plan's step names it: its collection, its id and, where it has one, its language. */
function entryWords(entry: {
  readonly scopeSlug: string;
  readonly entryId: string;
  readonly locale?: string | null;
}): string {
  return `${entry.scopeSlug} ${entry.entryId}${entry.locale == null ? "" : ` (${entry.locale})`}`;
}

/** The lines `releases get` and the writers print for one release. */
function releaseLines(release: ReleaseView): string[] {
  const lines = [
    `Release ${release.id} · ${release.state}`,
    `  ${release.name}`,
  ];
  if (release.description !== null && release.description !== "") {
    lines.push(`  ${release.description}`);
  }
  if (release.scheduledAt !== null) {
    lines.push(
      `  Scheduled for ${release.scheduledAt}${release.timezone === null ? "" : ` (${release.timezone})`}`
    );
  }
  if (release.publishedAt !== null) {
    lines.push(`  Published at ${release.publishedAt}`);
  }
  return lines;
}

/** Hidden entries, as a person reads them: how many of which collection they may not read. */
function hiddenWords(count: number, slug: string): string {
  return `${count} ${count === 1 ? "entry" : "entries"} in ${slug} you may not read`;
}

/** A release and its entries as the person may read them, as `releases get` answers it. */
async function releaseWithEntries(
  context: OperationContext,
  id: string
): Promise<ReleaseWithEntries> {
  const release = await releaseNamed(context, id);
  const { items, hidden } = await releasesOf(context).membersOf({
    releaseId: release.id,
  });
  return {
    ...releaseView(release),
    entries: items.map(member => ({
      scope: member.scopeKind,
      slug: member.scopeSlug,
      id: member.entryId,
      locale: member.locale,
      action: member.action,
    })),
    hidden: hidden.map(group => ({
      scope: group.scopeKind,
      slug: group.scopeSlug,
      count: group.count,
    })),
  };
}

/** Whether a release read through `--fields` still holds every field, so it reads as lines. */
function isWhole(
  result: Partial<ReleaseWithEntries>
): result is ReleaseWithEntries {
  return GET_FIELDS.every(field => field in result);
}

/** The lines a release and its entries print as. */
function releaseWithEntriesLines(result: ReleaseWithEntries): string[] {
  return [
    ...releaseLines(result),
    ...(result.entries.length === 0 && result.hidden.length === 0
      ? ["  No entries."]
      : [
          ...result.entries.map(
            entry =>
              `  ${entry.action === "publish" ? "Goes live" : "Comes down"}: ${entry.slug} ${entry.id}${entry.locale === null ? "" : ` (${entry.locale})`}`
          ),
          ...result.hidden.map(
            group => `  ${hiddenWords(group.count, group.slug)}`
          ),
        ]),
  ];
}

const releasesListOperation = defineOperation({
  id: "releases.list",
  version: 1,
  command: ["releases", "list"],
  aliases: [],
  summary: "List the site's releases",
  description:
    "Lists the site's releases, latest first (scheduled ones soonest first), each with its id, name, state (draft, scheduled, published, cancelled, blocked), kind and scheduled time. Narrow with state or search (text in the name or description); pages with limit and after. Reads only. Call releases get for one release's entries.",
  input: LIST_INPUT,
  output: LIST_OUTPUT,
  level: "read",
  effects: READS,
  doors: [...DOORS],
  permission: READ_RELEASES,
  dryRun: false,
  long: false,
  examples: [
    { summary: "The newest releases", input: {} },
    { summary: "Only the scheduled ones", input: { state: "scheduled" } },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) => {
    const cursor =
      input.after === undefined ? undefined : cursorRead(input.after);
    // A cursor keeps the page size it was counted in; `--all` reads the largest pages.
    const size =
      cursor?.l ??
      (input.all === true ? PAGE_MOST : (input.limit ?? PAGE_DEFAULT));
    const most = input.all === true ? LIST_ALL_MOST : size;
    const releases = releasesOf(context);
    const items: ReleaseView[] = [];
    let page = cursor?.p ?? 1;
    let more = true;
    let total: number | null = null;
    // One page unless `--all`, which follows the pages up to its most.
    while (more && items.length < most) {
      const found = await releases.find({
        page,
        limit: size,
        ...(input.state === undefined ? {} : { state: input.state }),
        ...(input.search === undefined ? {} : { search: input.search }),
      });
      items.push(...found.items.map(releaseView));
      total = found.meta.total;
      more = found.meta.hasNext;
      page += 1;
    }
    return {
      items: items.map(item => picked(item, input.fields)),
      meta: {
        limit: most,
        next: more ? cursorOf({ p: page, l: size }) : null,
        total,
        truncated: false,
      },
    };
  },
  text: (result, style) =>
    result.items.length === 0 && result.meta.next === null
      ? ["No releases."]
      : listText({
          items: result.items,
          columns: ["id", "name", "state", "scheduledAt", "timezone"],
          page: result.meta,
          command: style.again,
          color: style.color,
        }),
});

const releasesGetOperation = defineOperation({
  id: "releases.get",
  version: 1,
  command: ["releases", "get"],
  // The release's ID is the word after the command: `nextly releases get <id>`.
  positional: ["id"],
  aliases: [],
  summary: "Show one release and its entries",
  description:
    "Reads one release by its id: its name, state and scheduled time, and its entries in the order they were added, each with its collection, id, language and whether it goes live or comes down. Entries you may not read are counted by collection, never named. Reads only.",
  input: GET_INPUT,
  output: GET_OUTPUT.partial(),
  level: "read",
  effects: READS,
  doors: [...DOORS],
  permission: READ_RELEASES,
  dryRun: false,
  long: false,
  examples: [
    {
      summary: "A release and its entries",
      input: { id: "0193f1c2-7a4b-7c3d-9e8f-1a2b3c4d5e6f" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) =>
    picked(await releaseWithEntries(context, input.id), input.fields),
  // A release read whole as lines; one narrowed by `--fields` as the fields it holds.
  text: result =>
    isWhole(result)
      ? releaseWithEntriesLines(result)
      : JSON.stringify(result, null, 2).split("\n"),
});

const releasesCreateOperation = defineOperation({
  id: "releases.create",
  version: 1,
  command: ["releases", "create"],
  aliases: [],
  summary: "Create a draft release",
  description:
    "Creates a new draft release with a name and an optional description, and answers it with its id. A draft release changes nothing on the site: add entries with releases add, then schedule or publish it. Each run creates another release.",
  input: CREATE_INPUT,
  output: RELEASE,
  level: "draft",
  // Each run makes another release.
  effects: { ...READS, idempotent: false },
  doors: [...DOORS],
  permission: CREATE_RELEASES,
  dryRun: true,
  long: false,
  examples: [
    {
      summary: "A release for the spring launch",
      input: { name: "Spring launch" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  // Reads nothing: the release does not exist yet.
  plan: (_context, input) =>
    Promise.resolve({
      steps: [`Create a draft release named "${input.name}".`],
      triggers: [],
      // Nothing exists yet for the release to be compared with: the plan holds what it asks for.
      target: { name: input.name, description: input.description ?? null },
      removesForGood: false,
      summary: {
        action: "Create",
        count: 1,
        unit: { one: "release", other: "releases" },
      },
    }),
  run: async (context, input) =>
    releaseView(
      await releasesOf(context).create({
        title: input.name,
        description: input.description ?? null,
      })
    ),
  text: release => [
    ...releaseLines(release),
    `Created draft release ${release.id}.`,
  ],
});

const releasesAddOperation = defineOperation({
  id: "releases.add",
  version: 1,
  command: ["releases", "add"],
  // `nextly releases add <release> <collection> <id> [<id> ...]`.
  positional: ["release", "collection", "ids"],
  aliases: [],
  summary: "Add entries of a collection to a release",
  description:
    "Puts entries of one collection into a draft or scheduled release, all of them or none, each to go live when the release runs (or to come down, with action unpublish). Refused for an entry you may not publish or read, a collection that keeps no drafts, an entry already in it, more than the release has room for, or, in a scheduled release, an entry with a problem that would stop it. Changes nothing on the site until the release runs.",
  input: ADD_INPUT,
  output: GET_OUTPUT,
  level: "draft",
  // Adding an entry already in the release is refused: a second run adds nothing.
  effects: READS,
  doors: [...DOORS],
  permission: CREATE_RELEASES,
  dryRun: true,
  long: false,
  examples: [
    {
      summary: "Two posts, to go live with the release",
      input: {
        release: "0193f1c2-7a4b-7c3d-9e8f-1a2b3c4d5e6f",
        collection: "posts",
        ids: ["42", "43"],
      },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: async (context, input) => {
    const release = await releaseNamed(context, input.release);
    const action = input.action ?? "publish";
    const each = action === "publish" ? "to go live" : "to come down";
    return {
      steps: input.ids.map(
        id =>
          `Add ${entryWords({ scopeSlug: input.collection, entryId: id, locale: input.locale ?? null })} to release "${release.title}" (${release.state}), ${each}.`
      ),
      triggers: [],
      target: {
        release: releaseTarget(release),
        collection: input.collection,
        ids: [...input.ids],
        action,
        locale: input.locale ?? null,
      },
      removesForGood: false,
      summary: {
        action: "Add",
        count: input.ids.length,
        unit: { one: "entry", other: "entries" },
        detail: `To release "${release.title}"`,
      },
    };
  },
  run: async (context, input) => {
    const action = input.action ?? "publish";
    await releasesOf(context).addMembers({
      releaseId: input.release,
      members: input.ids.map(id => ({
        scopeKind: "collection" as const,
        scopeSlug: input.collection,
        entryId: id,
        locale: input.locale ?? null,
        action,
      })),
    });
    // The release as it now reads, its entries with it, as `releases get` answers it.
    return releaseWithEntries(context, input.release);
  },
  text: result => releaseWithEntriesLines(result),
});

/**
 * The readiness check's findings for a release, read as the person, and the release's entries,
 * so a plan can name each entry the check stops: the same check the service runs before it
 * schedules or publishes.
 */
async function readinessOf(context: OperationContext, release: ReleaseRow) {
  const releases = releasesOf(context);
  const [members, readiness] = await Promise.all([
    releases.membersOf({ releaseId: release.id }),
    releases.readiness({ releaseId: release.id }),
  ]);
  return { members, readiness };
}

/** The steps naming what the readiness check found: a hard problem stops the release. */
function readinessSteps(
  members: readonly ReleaseMemberRow[],
  hard: readonly ReadinessFinding[],
  soft: readonly ReadinessFinding[],
  hidden: readonly HiddenReleaseProblems[]
): string[] {
  const byId = new Map(members.map(member => [member.id, member]));
  const named = (finding: ReadinessFinding) =>
    entryWords(byId.get(finding.memberId) ?? finding);
  return [
    ...hard.map(finding => `Stopped: ${named(finding)}, ${finding.code}.`),
    ...soft.map(finding => `Note: ${named(finding)}, ${finding.code}.`),
    ...hidden
      .filter(group => group.hard > 0)
      .map(
        group =>
          `Stopped: ${group.hard} ${group.hard === 1 ? "entry" : "entries"} in ${group.scopeSlug} you may not read.`
      ),
  ];
}

/** How many entries a release holds, hidden ones counted. */
function entryCount(
  members: readonly ReleaseMemberRow[],
  hidden: readonly HiddenReleaseMembers[]
) {
  return members.length + hidden.reduce((sum, group) => sum + group.count, 0);
}

const releasesScheduleOperation = defineOperation({
  id: "releases.schedule",
  version: 1,
  command: ["releases", "schedule"],
  // `nextly releases schedule <id> --at <instant> --timezone <zone>`.
  positional: ["id"],
  aliases: [],
  summary: "Schedule a release to go live at an instant",
  description:
    "Commits a draft or scheduled release to an instant (at, ISO 8601 with its offset) in a time zone (timezone, such as Europe/Berlin, kept with the release), when its entries go live together. Refused while an entry has a problem that would stop it; the dry run names each such entry. Puts the site's content live at that instant, so on a live site it waits for a person's approval.",
  input: SCHEDULE_INPUT,
  output: RELEASE,
  level: "critical",
  // What the publish it commits to will do, with no further approval at that instant: each
  // entry's draft replaces what is live, and what goes live sets off the site's webhooks.
  // Scheduling it again for the same instant changes nothing more.
  effects: { ...READS, destroys: true, outside: true },
  doors: [...DOORS],
  permission: PUBLISH_RELEASES,
  dryRun: true,
  long: false,
  examples: [
    {
      summary: "At 9 in the morning, Berlin time",
      input: {
        id: "0193f1c2-7a4b-7c3d-9e8f-1a2b3c4d5e6f",
        at: "2027-01-05T09:00:00+01:00",
        timezone: "Europe/Berlin",
      },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: async (context, input) => {
    const release = await releaseNamed(context, input.id);
    const { members, readiness } = await readinessOf(context, release);
    const count = entryCount(members.items, members.hidden);
    return {
      steps: [
        `Schedule release "${release.title}" (${release.state}) for ${new Date(input.at).toISOString()} (${input.timezone}): ${count} ${count === 1 ? "entry" : "entries"}.`,
        ...readinessSteps(
          members.items,
          readiness.hard,
          readiness.soft,
          readiness.hidden
        ),
      ],
      triggers: [],
      target: releaseTarget(release),
      // Left unstated, as publish leaves it: what the publish it commits to replaces is judged
      // by its effects.
      summary: {
        action: "Schedule",
        count,
        unit: { one: "entry", other: "entries" },
        detail: `Release "${release.title}" at ${new Date(input.at).toISOString()}`,
      },
    };
  },
  run: async (context, input) => {
    await releasesOf(context).schedule({
      id: input.id,
      at: new Date(input.at),
      timezone: input.timezone,
    });
    return releaseView(await releaseNamed(context, input.id));
  },
  text: release => [
    ...releaseLines(release),
    `Scheduled release ${release.id}.`,
  ],
});

const releasesPublishOperation = defineOperation({
  id: "releases.publish",
  version: 1,
  command: ["releases", "publish"],
  // The release's ID is the word after the command: `nextly releases publish <id>`.
  positional: ["id"],
  aliases: [],
  summary: "Publish a release now",
  description:
    "Runs a draft or scheduled release now, with the same checks and the same all-together run as at its scheduled time: its entries go live (or come down) as each one's author. Answers the release as it then stands: published, or still scheduled where the runner finishes the rest. Refused for a stopped, published or cancelled release. The dry run names each entry the readiness check stops. Changes the live site, so on a live site it waits for a person's approval.",
  input: ONE_INPUT,
  output: RELEASE,
  level: "critical",
  // Live content is replaced by each entry's draft; a published release never runs again, and
  // what goes live sets off the site's webhooks.
  effects: { ...READS, destroys: true, outside: true },
  doors: [...DOORS],
  permission: PUBLISH_RELEASES,
  dryRun: true,
  long: false,
  examples: [
    {
      summary: "Publish a release now",
      input: { id: "0193f1c2-7a4b-7c3d-9e8f-1a2b3c4d5e6f" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: async (context, input) => {
    const release = await releaseNamed(context, input.id);
    const { members, readiness } = await readinessOf(context, release);
    const stopped = new Set(readiness.hard.map(finding => finding.memberId));
    const count = entryCount(members.items, members.hidden);
    return {
      steps: [
        `Publish release "${release.title}" (${release.state}) now: ${count} ${count === 1 ? "entry" : "entries"}.`,
        // Each entry the check passes, by what the release does to it; a stopped one is named
        // once, below, with the reason.
        ...members.items
          .filter(member => !stopped.has(member.id))
          .map(
            member =>
              `${member.action === "publish" ? "Goes live" : "Comes down"}: ${entryWords(member)}.`
          ),
        ...members.hidden.map(
          group => `Also ${hiddenWords(group.count, group.scopeSlug)}.`
        ),
        ...readinessSteps(
          members.items,
          readiness.hard,
          readiness.soft,
          readiness.hidden
        ),
      ],
      triggers: [],
      target: releaseTarget(release),
      summary: {
        action: "Publish",
        count,
        unit: { one: "entry", other: "entries" },
        detail: `Release "${release.title}"`,
      },
    };
  },
  run: async (context, input) =>
    releaseView(await releasesOf(context).publishNow({ id: input.id })),
  text: release => [
    ...releaseLines(release),
    release.state === "published"
      ? `Published release ${release.id}.`
      : `Release ${release.id} is ${release.state}: the runner finishes the rest.`,
  ],
});

/** The operations on the site's releases. */
export const RELEASES_OPERATIONS: readonly OperationDefinition[] = [
  releasesListOperation,
  releasesGetOperation,
  releasesCreateOperation,
  releasesAddOperation,
  releasesScheduleOperation,
  releasesPublishOperation,
];
