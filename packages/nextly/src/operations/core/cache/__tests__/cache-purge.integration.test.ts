/**
 * `nextly cache purge` through the run path, against a real database and the site's own cache tag
 * expiry ledger:
 *
 * - on the person's machine, `--tag` records that tag in the ledger, which every instance's cache
 *   handlers read, so a page cached before it with that tag is rebuilt and one without it is
 *   not; a whole purge records every collection's and Single's tag and the site
 *   settings', an opted-out collection's included; a dry run records nothing;
 * - on the person's machine, `--path` is refused before anything is recorded, naming the site's
 *   door;
 * - through the site's door, with the Next.js adapter registered as it is in the running site,
 *   `--path` revalidates that path and `--tag` expires that tag through the same flush;
 * - a person who may not change settings is refused before anything is recorded.
 *
 * What separates a correct path from a plausible broken one: a purge that only answers "purged"
 * (no row in the ledger), a whole purge that skips the Singles, the site settings or an opted-out
 * collection, a dry run that records anyway, and a local `--path` answered as done while no
 * server revalidated anything.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { userWhoMay } from "../../../../__tests__/fixtures/permission-holders";
import { adapterOf } from "../../../../cli/__tests__/helpers/local-people";
import type { GateAnswer } from "../../../../cli/local-owner/setup-only";
import { defineCollection, defineSingle, text } from "../../../../config";
import { container } from "../../../../di/container";
import { NextlyError } from "../../../../errors/nextly-error";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import {
  collectionTag,
  singleTag,
} from "../../../../revalidation/compute-tags";
import type { CacheRevalidator } from "../../../../revalidation/types";
import {
  NextCacheRevalidator,
  type NextCacheModule,
} from "../../../../runtime/cache/next-cache-revalidator";
import { nextlySiteSettingsTags } from "../../../../runtime/cache/nextly-tags";
import {
  ledgerFor,
  type TagExpiryLedger,
} from "../../../../runtime/cache/tag-expiry-ledger";
import {
  TAG_LOOKUP_TTL_MS,
  isEntryExpired,
  localNow,
  publishTagExpiryLedger,
  refreshTagExpiries,
} from "../../../../runtime/cache/tag-expiry-view";
import { cacheTagExpiriesTables } from "../../../../schemas/cache-tag-expiries";
import { NO_ROWS } from "../../../__tests__/run-fixtures";
import { assembleOperationList, type OperationList } from "../../../list";
import {
  LOCAL_AND_DEPLOY_APPROVALS,
  type ApprovalDecider,
} from "../../../run/approval";
import { localCaller } from "../../../run/local-door";
import { LOCAL_SITE } from "../../../run/local-site";
import type { OperationRunOutcome, RunCaller } from "../../../run/request";
import { CACHE_OPERATIONS } from "..";

const POSTS = defineCollection({
  slug: "cpurge_posts",
  access: { read: () => true },
  fields: [text({ name: "title" })],
});

/** Opted out of automatic revalidation: a whole purge, asked for by a person, still reaches it. */
const QUIET = defineCollection({
  slug: "cpurge_quiet",
  access: { read: () => true },
  revalidate: { disable: true },
  fields: [text({ name: "title" })],
});

const HEADER = defineSingle({
  slug: "cpurge_header",
  access: { read: () => true },
  fields: [text({ name: "title" })],
});

const CONFIG = { collections: [POSTS, QUIET], singles: [HEADER] };

/** A stub site door's rules: every run goes ahead, so the door is the only difference. */
const SITE_RULES: ApprovalDecider = {
  decide: () => Promise.resolve({ kind: "run" }),
};

let t: TestNextly | undefined;
let seq = 0;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
  vi.restoreAllMocks();
});

function gateOf(id: string): GateAnswer {
  return {
    kind: "person",
    person: {
      kind: "person",
      userId: id,
      email: `${id}@example.test`,
      name: id,
      role: "",
      chosen: false,
    },
  };
}

/** A site with Sam, who may change settings, and Rae, who may only read them; the ledger empty. */
async function install(dialect: TestDialect) {
  t = await createTestNextly({
    dialect,
    collections: [POSTS, QUIET],
    singles: [HEADER],
  });
  const n = t;
  seq += 1;
  const sam = await userWhoMay(n, `sam-${seq}`, "update", ["settings"]);
  const rae = await userWhoMay(n, `rae-${seq}`, "read", ["settings"]);
  const list = await assembleOperationList({ core: [...CACHE_OPERATIONS] });
  const adapter = adapterOf(n);
  await clearLedger(n, dialect);
  return {
    n,
    list,
    sam: localCaller(adapter, gateOf(sam), CONFIG),
    rae: localCaller(adapter, gateOf(rae), CONFIG),
  };
}

/** Empties the ledger, so a row found later was recorded by the purge. */
async function clearLedger(n: TestNextly, dialect: TestDialect): Promise<void> {
  const table = cacheTagExpiriesTables(dialect).nextlyCacheTagExpiries;
  await n.adapter
    .getDrizzle<{ delete(table: unknown): PromiseLike<unknown> }>()
    .delete(table);
}

/** Which of `tags` the ledger holds an expiry of. */
async function recorded(n: TestNextly, tags: string[]): Promise<string[]> {
  const expiries = await ledgerFor(n.adapter).expiriesOf(tags);
  return tags.filter(tag => expiries?.expired.has(tag) ?? false);
}

function run(
  list: OperationList,
  operation: string,
  input: unknown,
  caller: RunCaller,
  options: { dryRun?: boolean; door?: "local" | "site" } = {}
): Promise<OperationRunOutcome> {
  const door = options.door ?? "local";
  return list.run(
    {
      operation,
      input,
      door,
      caller,
      ...(options.dryRun === true ? { dryRun: true } : {}),
    },
    {
      activity: NO_ROWS,
      approval: door === "site" ? SITE_RULES : LOCAL_AND_DEPLOY_APPROVALS,
      site: LOCAL_SITE,
    }
  );
}

const POSTS_TAG = collectionTag(POSTS.slug);
const EVERY_TAG = [
  POSTS_TAG,
  collectionTag(QUIET.slug),
  singleTag(HEADER.slug),
  ...nextlySiteSettingsTags(),
];

describe.each(getConfiguredTestDialects())("cache purge (%s)", dialect => {
  it("records a named tag in the ledger on this machine, so a page cached with it is rebuilt; a dry run records nothing", async () => {
    const site = await install(dialect);
    // A page cached now with the posts tag, and one with only the header's, as the cache handler
    // judges them: both fresh before the purge.
    const cachedAt = localNow();
    const headerTag = singleTag(HEADER.slug);
    await refreshTagExpiries([POSTS_TAG, headerTag]);
    expect(isEntryExpired([POSTS_TAG], cachedAt)).toBe(false);
    expect(isEntryExpired([headerTag], cachedAt)).toBe(false);

    const planned = await run(
      site.list,
      "cache.purge",
      { tag: POSTS_TAG },
      site.sam,
      { dryRun: true }
    );
    expect(planned).toMatchObject({ status: "planned", exitCode: 0 });
    expect(planned.plan?.steps.join(" ")).toContain(POSTS_TAG);
    expect(await recorded(site.n, [POSTS_TAG])).toEqual([]);

    const purged = await run(
      site.list,
      "cache.purge",
      { tag: POSTS_TAG },
      site.sam
    );
    expect(purged).toMatchObject({
      status: "done",
      exitCode: 0,
      result: { scope: "part", tags: [POSTS_TAG], paths: [] },
    });
    expect(await recorded(site.n, EVERY_TAG)).toEqual([POSTS_TAG]);
    // The cache handler, asking the ledger again, rebuilds the posts page and keeps the other.
    await new Promise(resolve => setTimeout(resolve, TAG_LOOKUP_TTL_MS + 50));
    await refreshTagExpiries([POSTS_TAG, headerTag]);
    expect(isEntryExpired([POSTS_TAG], cachedAt)).toBe(true);
    expect(isEntryExpired([headerTag], cachedAt)).toBe(false);
  });

  it("purges every Nextly tag with no tag named, an opted-out collection's included", async () => {
    const site = await install(dialect);

    const purged = await run(site.list, "cache.purge", {}, site.sam);
    expect(purged).toMatchObject({
      status: "done",
      result: { scope: "everything" },
    });
    const tags = (purged.result as { tags: string[] }).tags;
    expect(tags).toEqual(expect.arrayContaining(EVERY_TAG));
    expect(await recorded(site.n, EVERY_TAG)).toEqual(EVERY_TAG);
  });

  it("refuses a path on this machine before recording anything, naming the site's door", async () => {
    const site = await install(dialect);

    const refused = await run(
      site.list,
      "cache.purge",
      { path: "/blog", tag: POSTS_TAG },
      site.sam
    );
    expect(refused.status).not.toBe("done");
    expect(refused.error).toBeInstanceOf(NextlyError);
    expect((refused.error as NextlyError).code).toBe("INVALID_INPUT");
    expect((refused.error as NextlyError).publicMessage).toContain(
      "--site <name>"
    );
    expect(await recorded(site.n, [POSTS_TAG])).toEqual([]);
  });

  it("revalidates a path and expires a tag through the site's door, in one flush", async () => {
    const site = await install(dialect);
    // The running site's adapter, over a stand-in for `next/cache`, as its registration installs it.
    const next = {
      revalidateTag:
        vi.fn<(tag: string, profile?: string | { expire?: number }) => void>(),
      revalidatePath: vi.fn<(path: string, type?: "page" | "layout") => void>(),
    } satisfies NextCacheModule;
    // `register`, not `registerSingleton`: the boot already made and cached the hand-off
    // revalidator under this name, and a new singleton factory would hand that one back.
    const nextAdapter = new NextCacheRevalidator(() => next);
    container.register<CacheRevalidator>("cacheRevalidator", () => nextAdapter);

    const purged = await run(
      site.list,
      "cache.purge",
      { path: "/blog", tag: POSTS_TAG },
      site.sam,
      { door: "site" }
    );
    expect(purged).toMatchObject({
      status: "done",
      result: { scope: "part", tags: [POSTS_TAG], paths: ["/blog"] },
    });
    expect(next.revalidatePath).toHaveBeenCalledWith("/blog", undefined);
    expect(next.revalidateTag).toHaveBeenCalledWith(POSTS_TAG, {
      expire: 0,
    });
  });

  it("fails a path purge the site could not revalidate, rather than reporting the page purged", async () => {
    const site = await install(dialect);
    // A `next/cache` whose path revalidation fails every time, the retry included.
    const next = {
      revalidateTag:
        vi.fn<(tag: string, profile?: string | { expire?: number }) => void>(),
      revalidatePath: vi.fn<(path: string, type?: "page" | "layout") => void>(
        () => {
          throw new Error("revalidatePath failed");
        }
      ),
    } satisfies NextCacheModule;
    const nextAdapter = new NextCacheRevalidator(() => next);
    container.register<CacheRevalidator>("cacheRevalidator", () => nextAdapter);

    const purged = await run(
      site.list,
      "cache.purge",
      { path: "/blog" },
      site.sam,
      { door: "site" }
    );
    expect(next.revalidatePath).toHaveBeenCalledTimes(2);
    expect(purged).toMatchObject({ status: "failed", exitCode: 1 });
  });

  it("fails a tag purge on the site whose ledger refuses the write, rather than reporting it done", async () => {
    const site = await install(dialect);
    const next = {
      revalidateTag:
        vi.fn<(tag: string, profile?: string | { expire?: number }) => void>(),
      revalidatePath: vi.fn<(path: string, type?: "page" | "layout") => void>(),
    } satisfies NextCacheModule;
    const nextAdapter = new NextCacheRevalidator(() => next);
    container.register<CacheRevalidator>("cacheRevalidator", () => nextAdapter);
    // The ledger every instance reads, refusing the write, as a database that does not answer
    // does. Next.js still accepts the tag: only the ledger says the other instances were missed.
    const record = vi.fn<TagExpiryLedger["record"]>(() =>
      Promise.reject(new Error("the database refused the write"))
    );
    const refusing: TagExpiryLedger = {
      record,
      expiriesOf: () => Promise.resolve(undefined),
      prune: () => Promise.resolve(0),
    };
    publishTagExpiryLedger(refusing);

    const purged = await run(
      site.list,
      "cache.purge",
      { tag: POSTS_TAG },
      site.sam,
      { door: "site" }
    );
    expect(next.revalidateTag).toHaveBeenCalledWith(POSTS_TAG, { expire: 0 });
    expect(record).toHaveBeenCalled();
    expect(purged).toMatchObject({ status: "failed", exitCode: 1 });
  });

  it("refuses a person who may not change settings before recording anything", async () => {
    const site = await install(dialect);

    const refused = await run(site.list, "cache.purge", {}, site.rae);
    expect(refused).toMatchObject({ status: "refused", exitCode: 2 });
    expect(await recorded(site.n, EVERY_TAG)).toEqual([]);
  });
});
