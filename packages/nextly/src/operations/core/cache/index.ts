/**
 * `nextly cache purge`: expires the site's cached pages from the terminal, so visitors see what is
 * stored now on their next visit.
 *
 * - `cache purge`: every tag Nextly puts on a cached read: each collection's and Single's, with the
 *   extra tags their `revalidate.tags` name, and the site settings'. A collection or Single that
 *   opts out of automatic revalidation is purged too: the person asked for this one.
 * - `cache purge --tag <tag>`: only those tags, Nextly's own or the app's.
 * - `cache purge --path <path>`: that path, through the site's command door alone.
 *
 * One way in for every tag, on both doors: the intent goes to the revalidator the site registered,
 * as a write's does. In the running site that expires each tag in the request and records it in
 * the cache tag expiry ledger; on the person's machine, with no Next.js server in the process, the
 * hand-off revalidator records it in the ledger, which every instance's cache handlers read, so
 * no server needs to be running and every instance is reached. A path has no tag to record: only
 * the Next.js server can revalidate one, so on the person's machine `--path` is refused, naming
 * the site's door.
 *
 * @module operations/core/cache
 * @experimental
 */
import { z } from "zod";

import { container } from "../../../di/container";
import { registryRevalidateConfigs } from "../../../di/registrations/language-change-content-cache";
import { NextlyError } from "../../../errors/nextly-error";
import {
  MAX_TAG_LENGTH,
  computeCollectionRevalidation,
  computeSingleRevalidation,
} from "../../../revalidation/compute-tags";
import { readRevalidateConfig } from "../../../revalidation/intent-builders";
import { NoopRevalidator } from "../../../revalidation/noop-revalidator";
import type {
  CacheRevalidator,
  FlushOutcome,
  RevalidationIntent,
} from "../../../revalidation/types";
import { nextlySiteSettingsTags } from "../../../runtime/cache/nextly-tags";
import { expireTags } from "../../../runtime/cache/tag-expiry-view";
import {
  defineOperation,
  type Door,
  type OperationDefinition,
} from "../../definition";

/** A tag as Next.js keeps one: not blank, and no longer than it accepts. */
const TAG = z.string().trim().min(1).max(MAX_TAG_LENGTH);

/**
 * The longest path `revalidatePath` revalidates. Past it, Next.js warns and returns without
 * revalidating anything, and throws nothing, so a longer path would be reported purged.
 */
const MAX_PATH_LENGTH = 1024;

/**
 * A path on the site, as `revalidatePath` takes one: from its root, and no longer than it
 * revalidates. A route pattern (`/blog/[slug]`) is refused: it names no page without a type, and
 * a page's own path does.
 */
const PATH = z
  .string()
  .trim()
  .min(1)
  .max(MAX_PATH_LENGTH)
  .refine(path => path.startsWith("/"), {
    message: "A path starts with /, as in /blog/hello.",
  })
  .refine(path => !/[[\]]/.test(path), {
    message:
      "Give a page's own path, such as /blog/hello, not a route pattern.",
  });

/**
 * One tag, one path, or both, each a plain text field so the command line offers `--tag` and
 * `--path` for them (a list of text would only ever be a trailing argument).
 */
const INPUT = z
  .object({
    tag: TAG.optional(),
    path: PATH.optional(),
  })
  .strict();

type PurgeInput = z.output<typeof INPUT>;

const OUTPUT = z.object({
  /** `everything` when no tag or path was named, else `part`. */
  scope: z.enum(["everything", "part"]),
  tags: z.array(z.string()),
  paths: z.array(z.string()),
  /**
   * Set where the site could not expire every tag in the request and recorded it for its
   * instances instead: those pages may take a moment to change.
   */
  deferred: z.boolean(),
});

type PurgeResult = z.output<typeof OUTPUT>;

/** A change a site's settings permission covers: what visitors are shown. */
const UPDATE_SETTINGS = {
  kind: "permission",
  name: "update-settings",
} as const;

/**
 * Refuses `--path` on the person's machine, before anything is read: only the Next.js server
 * revalidates a path, and no ledger carries one to it.
 */
function refusePathHere(door: Door, input: PurgeInput): void {
  if (door !== "local" || input.path === undefined) return;
  throw NextlyError.invalidInput({
    message:
      "A path can be revalidated only by the running site: purge it through the site's command door (`--site <name>`), or purge by tag here (`--tag`).",
    logContext: { reason: "cache-purge-path-on-local-door" },
  });
}

/**
 * What a purge of everything does not reach, said alike in its help and after it runs: a read
 * cached under one entry's own tag alone. Next.js matches tags whole, and a purge cannot name
 * every entry, so such a read keeps its copy until that entry changes.
 */
const NOT_REACHED_BY_EVERYTHING =
  "A read cached under one entry's own tag alone, as an embedded component's or layout's is, is not among them: it refreshes when that entry changes.";

/**
 * Every tag Nextly puts on a cached read, each once: every collection's and Single's, with the
 * extra tags their `revalidate.tags` name, spelled by the builders every write's tags come from,
 * and the site settings'.
 */
async function everyNextlyTag(): Promise<string[]> {
  const { collections, singles } = await registryRevalidateConfigs();
  const extra = (ref: { revalidate?: unknown }) =>
    readRevalidateConfig(ref)?.tags;
  const intents = [
    ...collections.map(c =>
      computeCollectionRevalidation({ collection: c.slug, extraTags: extra(c) })
    ),
    ...singles.map(s =>
      computeSingleRevalidation({ slug: s.slug, extraTags: extra(s) })
    ),
  ];
  return [
    ...new Set([
      ...intents.flatMap(intent => intent.tags),
      ...nextlySiteSettingsTags(),
    ]),
  ];
}

/**
 * Refuses a purge the flush did not finish, rather than reporting it done: a tag kept only in
 * this process reaches no instance and is lost when the command ends, and a path that could not
 * be revalidated has no ledger to carry it, so that page was not purged.
 */
function refuseUnfinishedPurge(outcome: FlushOutcome | void): void {
  const kept = outcome?.keptInProcess ?? [];
  if (kept.length > 0) {
    throw NextlyError.internal({
      logContext: {
        reason: "cache-purge-tags-unrecorded",
        unrecorded: kept.length,
      },
    });
  }
  const failedPaths = outcome?.failedPaths ?? [];
  if (failedPaths.length > 0) {
    throw NextlyError.internal({
      logContext: {
        reason: "cache-purge-paths-failed",
        failed: failedPaths.length,
      },
    });
  }
}

/**
 * On the site's door, Next.js's cache handlers record the purge's tags in the expiry ledger every
 * instance reads, and a write the ledger refuses is held there for a retry without a word to the
 * caller: an instance that never learns of the tags keeps serving its copy. So the purge records
 * them itself, as the handlers do (a second record of an expiry changes nothing), and refuses
 * where the ledger refused. With no ledger, or no table for it yet, there is no other instance to
 * reach. On this machine the hand-off revalidator already says what it could not record.
 */
async function refuseUnrecordedOnSite(
  door: Door,
  tags: readonly string[]
): Promise<void> {
  if (door !== "site" || tags.length === 0) return;
  if ((await expireTags(tags)) === "failed") {
    throw NextlyError.internal({
      logContext: {
        reason: "cache-purge-tags-unrecorded",
        unrecorded: tags.length,
      },
    });
  }
}

/** What one purge expires: the tag and path named, or every Nextly tag where neither is. */
async function intentOf(input: PurgeInput): Promise<RevalidationIntent> {
  const tags =
    input.tag !== undefined
      ? [input.tag]
      : input.path === undefined
        ? await everyNextlyTag()
        : [];
  return {
    tags,
    ...(input.path === undefined ? {} : { paths: [{ path: input.path }] }),
  };
}

/**
 * The revalidator the site registered: the Next.js adapter in the running site, the hand-off to
 * the ledger elsewhere. One that expires nothing is refused, rather than reporting a purge that
 * did not happen.
 */
function revalidator(): CacheRevalidator {
  const registered = container.has("cacheRevalidator")
    ? container.get<CacheRevalidator>("cacheRevalidator")
    : undefined;
  if (registered === undefined || registered instanceof NoopRevalidator) {
    throw NextlyError.internal({
      logContext: { reason: "cache-purge-without-revalidator" },
    });
  }
  return registered;
}

const purge = defineOperation({
  id: "cache.purge",
  version: 1,
  command: ["cache", "purge"],
  aliases: [],
  summary: "Purge the site's cached pages",
  description: `Expires the site's cached pages, so visitors see what is stored now on their next visit. With no tag or path: every tag Nextly puts on a cached read (each collection's and Single's, with the extra tags their revalidate settings name, and the site settings'), opted-out ones included. ${NOT_REACHED_BY_EVERYTHING} With tag: only that tag. With path: that page, through the site's command door only, since only the running Next.js server revalidates a path; on this machine a path is refused. On this machine the tags are recorded in the cache tag expiry ledger, which every running instance reads, so no server needs to be running. Stored content is not changed; dryRun lists what would be purged.`,
  input: INPUT,
  output: OUTPUT,
  level: "change",
  effects: {
    destroys: false,
    // A second purge expires the same tags again: pages rebuild once more, and nothing else.
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  doors: ["local", "site"],
  permission: UPDATE_SETTINGS,
  dryRun: true,
  long: false,
  examples: [
    { summary: "Purge every Nextly cache tag", input: {} },
    { summary: "Purge one tag", input: { tag: "nextly:posts" } },
    { summary: "Purge one page, on the site", input: { path: "/blog" } },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: async (context, input) => {
    refusePathHere(context.door, input);
    const intent = await intentOf(input);
    const paths = (intent.paths ?? []).map(target => target.path);
    return {
      steps: [
        ...(intent.tags.length === 0
          ? []
          : [
              `Expire ${intent.tags.length} cache ${intent.tags.length === 1 ? "tag" : "tags"}: ${intent.tags.join(", ")}.`,
            ]),
        ...paths.map(path => `Revalidate ${path}.`),
      ],
      triggers: [],
      target: { tags: intent.tags, paths },
    };
  },
  run: async (context, input): Promise<PurgeResult> => {
    refusePathHere(context.door, input);
    const intent = await intentOf(input);
    const outcome = await revalidator().flush([intent]);
    refuseUnfinishedPurge(outcome);
    await refuseUnrecordedOnSite(context.door, intent.tags);
    return {
      scope:
        input.tag === undefined && input.path === undefined
          ? "everything"
          : "part",
      tags: intent.tags,
      paths: (intent.paths ?? []).map(target => target.path),
      deferred: (outcome?.deferredTags.length ?? 0) > 0,
    };
  },
  text: result => [
    result.scope === "everything"
      ? `Purged every collection's, Single's and the site settings' cached reads: ${result.tags.length} cache ${result.tags.length === 1 ? "tag" : "tags"} expired.`
      : `Purged ${[
          ...(result.tags.length === 0
            ? []
            : [
                `${result.tags.length} cache ${result.tags.length === 1 ? "tag" : "tags"}`,
              ]),
          ...result.paths,
        ].join(", ")}.`,
    ...(result.scope === "everything"
      ? [`  ${NOT_REACHED_BY_EVERYTHING}`]
      : []),
    result.deferred
      ? "  Some pages may take a moment to change: the site recorded those tags for its instances."
      : "  Pages rebuild on their next visit.",
  ],
});

export const CACHE_OPERATIONS: readonly OperationDefinition[] = [purge];
