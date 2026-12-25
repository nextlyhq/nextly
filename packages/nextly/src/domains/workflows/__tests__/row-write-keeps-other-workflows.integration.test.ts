/**
 * An update of a Schema Builder collection's or Single's registry row through the exported
 * collections service (`updateCollectionMetadata`) or the Single registry (`updateSingle`) is
 * refused, as a Schema Builder save is and in its words, where it would leave another entity
 * without its workflow.
 *
 * A workflow seeds a permission for each action its steps name on the entity it is attached to, and
 * no two entities may own one permission slug. `approve-legal` on `rwk-posts` and `approve` on
 * `legal-rwk-posts` are both `approve-legal-rwk-posts`, so a workflow with the first step attached
 * to posts, and one with the second attached to legal posts, cannot both stand; and
 * `publish-without-review` on `rwk-posts` is `publish` on `without-review-rwk-posts`, whatever that
 * entity names.
 *
 * Refused, with nothing written, no judgement made and the other entity's review state as it was:
 * - an update that names such a workflow, or that gives an entity naming one the drafts or the
 *   fields it needs;
 * - a rename to such a slug;
 * - a rename that would leave the renamed entity without the workflow it has;
 * - each judged from the rows as the schema lock holds them, an update that sends what it read
 *   among them where the row has changed since;
 * - any of these changes, whoever's workflow it bears on, while a migration holds that lock: the
 *   caller is told to save it again, and the same update is written once the migration ends.
 *
 * Of changes whose refreshes overlap, the newest row's workflow is in force: an update or a rename in
 * its caller's own transaction, overlapped by an update, by one in a transaction of its own, or by a
 * Schema Builder save. A refresh that outlasts the wait of a later one, or that a refresh inside a
 * transaction runs beside, publishes nothing. Review state ends in line with the workflow in force
 * whichever of two refreshes ends last, and two follows at once change and record each part once.
 *
 * Two updates of one row at once: one is written, and the other is told to save again, whichever
 * holds the row and whichever the schema lock.
 *
 * Written, each a control on the comparison or on its scope:
 * - on a site where two entities already refuse each other, an update that is not about workflows,
 *   one of another entity's workflow, a rename, and the update that frees them;
 * - an entity naming a workflow only it cannot use, which falls back;
 * - an update made while a registry cannot be read;
 * - a rename, judged without the entity's own earlier self, whose slug shares a permission with the
 *   new one;
 * - a recorded Single written as `nextly migrate` and `migrate:down` write it, and the plugin
 *   fields a development start stores, neither holding the schema lock for its workflow settings.
 *
 * @module domains/workflows/__tests__/row-write-keeps-other-workflows.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  recordTransactionEscapes,
  takeTransactionEscapes,
} from "../../../__tests__/transaction-escapes";
import { clearServices } from "../../../di/register";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { dispatchSingles } from "../../../dispatcher/handlers/single-dispatcher";
import type { PluginDefinition } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  type CreateTestNextlyOptions,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { ServiceContainer } from "../../../services";
import type { CollectionsHandler } from "../../../services/collections-handler";
import type { Logger } from "../../../shared/types";
import { NextlyError } from "../../../errors";
import type { PermissionSeedService } from "../../auth/services/permission-seed-service";
import type { PermissionService } from "../../auth/services/permission-service";
import {
  assertRowWriteTakesNoWorkflow,
  refreshAfterBuilderSave,
} from "../../dynamic-collections/services/builder-workflow-refresh";
import { DynamicCollectionRegistryService } from "../../dynamic-collections/services/dynamic-collection-registry-service";
import { DynamicCollectionService } from "../../dynamic-collections/services/dynamic-collection-service";
import { judgedByRun } from "../../dynamic-collections/services/judged-by-run";
import { withSchemaLock } from "../../schema/pipeline/schema-lock";
import { SingleRegistryService } from "../../singles/services/single-registry-service";
import { resolveBuilderVersions } from "../../versions/builder-versions";
import type { VersionsDbApi } from "../../versions/db-api";
import { defineWorkflow } from "../define-workflow";
import { followRegisteredWorkflows } from "../follow-registered";
import { workflowDefinitionHash } from "../hash";
import {
  currentWorkflowJudgement,
  publishWorkflowJudgement,
  registeredWorkflows,
  workflowAttachedTo,
  workflowFallbackOf,
} from "../registry";
import { REVIEW_STATE_EVENT_KINDS } from "../review-state-events";
import {
  createReviewState,
  deletePartReviewState,
  type ReviewStatesDb,
} from "../review-state-repository";
import { takeWorkflowStep, type WorkflowCaller } from "../steps";
import { workflowPins } from "../workflow-pins";

import {
  giveRole,
  partOf,
  person,
  stateOf,
  superAdminRole,
  versionOf,
  workflowEvents,
} from "./helpers/step-harness";

/** What each schema lock taken in this process was taken for, in order. */
const locked = vi.hoisted(() => ({
  labels: [] as string[],
  /** Run by a holder of the schema lock, before and after its work, where a test sets it. */
  taken: undefined as (() => void) | undefined,
  worked: undefined as (() => Promise<void>) | undefined,
}));
vi.mock(
  "../../schema/services/schema-change-exclusion",
  async importOriginal => {
    const actual =
      await importOriginal<
        typeof import("../../schema/services/schema-change-exclusion")
      >();
    const withSchemaChangeExcluded: typeof actual.withSchemaChangeExcluded = (
      args,
      work
    ) => {
      locked.labels.push(args.label);
      return actual.withSchemaChangeExcluded(args, async settled => {
        locked.taken?.();
        const done = await work(settled);
        await locked.worked?.();
        return done;
      });
    };
    return { ...actual, withSchemaChangeExcluded };
  }
);

/** Run once a judgement of the workflows has read the rows, before it is published, where set. */
const judging = vi.hoisted(() => ({
  read: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("../../../di/load-dynamic-tables", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../../di/load-dynamic-tables")>();
  const judgeWorkflowsWithBuilderRows: typeof actual.judgeWorkflowsWithBuilderRows =
    async (...args) => {
      const judgement = await actual.judgeWorkflowsWithBuilderRows(...args);
      await judging.read?.();
      return judgement;
    };
  return { ...actual, judgeWorkflowsWithBuilderRows };
});

/** How long a refresh waits for its turn, where a test sets it, and what running out of it logs. */
const turn = vi.hoisted(() => ({
  waitMs: undefined as number | undefined,
  warned: [] as string[],
}));
vi.mock(
  "../../dynamic-collections/services/refresh-turns",
  async importOriginal => {
    const actual =
      await importOriginal<
        typeof import("../../dynamic-collections/services/refresh-turns")
      >();
    const refreshInTurn: typeof actual.refreshInTurn = (
      adapter,
      refresh,
      warn,
      waitMs
    ) =>
      actual.refreshInTurn(
        adapter,
        refresh,
        message => {
          turn.warned.push(message);
          warn(message);
        },
        turn.waitMs ?? waitMs
      );
    return { ...actual, refreshInTurn };
  }
);

/** How many times review state was brought into line with the workflows. */
const follows = vi.hoisted(() => ({
  made: 0,
  /** Run once, before the next follow starts, where a test sets it. */
  starts: undefined as (() => Promise<void>) | undefined,
  /** Run in the next follow's transactions, each between its question and its commit, where set. */
  asked: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("../follow-registered", async importOriginal => {
  const actual = await importOriginal<typeof import("../follow-registered")>();
  const followRegisteredWorkflows: typeof actual.followRegisteredWorkflows =
    async (adapter, ...rest) => {
      follows.made += 1;
      const { starts, asked } = follows;
      follows.starts = undefined;
      follows.asked = undefined;
      await starts?.();
      if (asked === undefined) {
        return actual.followRegisteredWorkflows(adapter, ...rest);
      }
      const pausing = new Proxy(adapter, {
        get(target, property) {
          if (property === "transaction") {
            const transaction: typeof target.transaction = (work, options) =>
              target.transaction(async tx => {
                const done = await work(tx);
                await asked();
                return done;
              }, options);
            return transaction;
          }
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      return actual.followRegisteredWorkflows(pausing, ...rest);
    };
  return { ...actual, followRegisteredWorkflows };
});

/** Told, where a test sets it, as a follow comes to stamp an entity's states with its workflow. */
const stamping = vi.hoisted(() => ({
  starts: undefined as ((slug: string, workflow: string) => void) | undefined,
}));
/** Run once a follow has listed states of an entity to change, before it does, where a test sets it. */
const listing = vi.hoisted(() => ({
  /** The same, before it lists them. */
  starts: undefined as ((slug: string) => Promise<void>) | undefined,
  read: undefined as ((slug: string) => Promise<void>) | undefined,
}));
vi.mock("../review-state-repository", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../review-state-repository")>();
  const adoptUnstampedReviewStates: typeof actual.adoptUnstampedReviewStates = (
    db,
    entity,
    workflow,
    conditions
  ) => {
    stamping.starts?.(entity.scopeSlug, workflow);
    return actual.adoptUnstampedReviewStates(db, entity, workflow, conditions);
  };
  const readEntityReviewStates: typeof actual.readEntityReviewStates = async (
    db,
    entity,
    conditions
  ) => {
    await listing.starts?.(entity.scopeSlug);
    const states = await actual.readEntityReviewStates(db, entity, conditions);
    if (states.length > 0) await listing.read?.(entity.scopeSlug);
    return states;
  };
  return { ...actual, adoptUnstampedReviewStates, readEntityReviewStates };
});

/** How many times the scheduled releases the workflows cover were checked again. */
const releaseChecks = vi.hoisted(() => ({ made: 0 }));
vi.mock("../release-recheck-signal", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../release-recheck-signal")>();
  const recheckReleasesInWorkflowScopes: typeof actual.recheckReleasesInWorkflowScopes =
    () => {
      releaseChecks.made += 1;
      return actual.recheckReleasesInWorkflowScopes();
    };
  return { ...actual, recheckReleasesInWorkflowScopes };
});

/** A workflow whose steps after the first each lead to approved, asking for one of `permissions`. */
const approvedBy = (slug: string, permissions: readonly string[]) =>
  defineWorkflow({
    slug,
    label: slug,
    stages: [
      { name: "drafting", label: "Drafting" },
      { name: "inReview", label: "In review" },
      { name: "approved", label: "Approved", allowsPublish: true },
    ],
    steps: [
      {
        name: "submit",
        label: "Submit",
        kind: "submit",
        from: "drafting",
        to: "inReview",
      },
      ...permissions.map((permission, at) => ({
        name: `approve${String(at)}`,
        label: "Approve",
        kind: "approve" as const,
        from: "inReview" as const,
        to: "approved" as const,
        permission,
        // A stage with several steps out of it marks one as its main action.
        primary: at === 0,
      })),
    ],
  });

/** Its steps ask for `approve` and `approve-legal`. */
const legal = approvedBy("rwk-legal", ["approve", "approve-legal"]);
/** Its step asks for `approve`. */
const signoff = approvedBy("rwk-signoff", ["approve"]);
/** Its steps ask for `approve` and `countersign`. */
const countersigned = approvedBy("rwk-countersigned", [
  "approve",
  "countersign",
]);
/** Its first stage took the place of one named `noted`. */
const renaming = defineWorkflow({
  slug: "rwk-renaming",
  label: "rwk-renaming",
  stages: [
    { name: "drafting", label: "Drafting", renamedFrom: "noted" },
    { name: "approved", label: "Approved", allowsPublish: true },
  ],
  steps: [
    {
      name: "submit",
      label: "Approve",
      kind: "approve",
      from: "drafting",
      to: "approved",
      permission: "approve",
    },
  ],
});

// This file's own slugs, so files sharing a database never share a table.
/** The collection on `legal` whose workflow each refused update would take. */
const POSTS = "rwk-posts";
/** On a workflow asking for `approve`, it shares `approve-legal-rwk-posts` with posts. */
const LEGAL_POSTS = `legal-${POSTS}`;
/** Whatever it names, it shares `publish-without-review-rwk-posts` with posts. */
const UNREVIEWED_POSTS = `without-review-${POSTS}`;
/** An entity that shares no permission with another. */
const NOTES = "rwk-notes";
const NOTES_RENAMED = "rwk-jottings";
/** Another that shares none, and never names a workflow. */
const MEMOS = "rwk-memos";

const FIELDS = [{ name: "title", type: "text" }];
/** Fields that cannot keep a draft beside the live version. */
const WITH_SECRET = [...FIELDS, { name: "secret", type: "password" }];
/** The history setting the Schema Builder stores for an entity on a workflow: drafts kept. */
const WITH_DRAFTS = resolveBuilderVersions(true, undefined, "review");
/** An update that puts an entity on `signoff`, with the drafts a workflow needs. */
const ON_SIGNOFF = { workflow: signoff.slug, versions: WITH_DRAFTS };
/** The same, as columns a deploy's migration sets. */
const DEPLOYED_ON_SIGNOFF = `workflow = '${signoff.slug}', versions = '${JSON.stringify(WITH_DRAFTS)}'`;
/** The read of the Singles every judgement of the workflows makes, and no other read. */
const SINGLES_AS_JUDGED = /^SELECT slug, table_name, .* FROM dynamic_singles$/;

const SILENT = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
} as unknown as Logger;

/** The warnings and errors logged since a test last emptied it. */
const logged: string[] = [];
const LOGGING = {
  ...SILENT,
  warn: (message: string) => void logged.push(message),
  error: (message: string) => void logged.push(message),
} as unknown as Logger;

type Kind = "collection" | "single";
type Doc = Record<string, unknown>;
const KINDS: Kind[] = ["collection", "single"];
const TABLE = {
  collection: "dynamic_collections",
  single: "dynamic_singles",
} as const;

let current: TestNextly | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  locked.taken = undefined;
  locked.worked = undefined;
  judging.read = undefined;
  turn.waitMs = undefined;
  turn.warned.length = 0;
  follows.starts = undefined;
  follows.asked = undefined;
  stamping.starts = undefined;
  listing.starts = undefined;
  listing.read = undefined;
  logged.length = 0;
  await current?.destroy();
  current = undefined;
});

const app = (): TestNextly => {
  if (!current) throw new Error("not booted");
  return current;
};

/** Makes a `kind` in the Schema Builder, history kept, on `workflow` where one is given. */
async function make(
  kind: Kind,
  slug: string,
  { workflow, fields = FIELDS }: { workflow?: string; fields?: Doc[] } = {}
): Promise<void> {
  const settings = {
    label: slug,
    status: true,
    versions: true,
    fields,
    ...(workflow === undefined ? {} : { workflow }),
  };
  await (kind === "collection"
    ? dispatchCollections(
        {} as ServiceContainer,
        "createCollection",
        {},
        { name: slug, ...settings }
      )
    : dispatchSingles("createSingle", {}, { slug, ...settings }));
}

/** A site that lists both workflows, with posts attached to `legal`. */
async function boot(
  dialect: TestDialect,
  options: Pick<CreateTestNextlyOptions, "adapter" | "plugins"> = {}
): Promise<void> {
  current = await createTestNextly({
    dialect,
    workflows: [legal, signoff, renaming, countersigned],
    logger: LOGGING,
    ...options,
  });
  expect(current.adapter.dialect).toBe(dialect);
}

async function bootWithPosts(dialect: TestDialect): Promise<void> {
  await boot(dialect);
  // The Builder applies what it saves only in development.
  vi.stubEnv("NODE_ENV", "development");
  await make("collection", POSTS, { workflow: legal.slug });
  expectPostsOnLegal();
}

/** Posts' workflow in force is `legal`. */
function expectPostsOnLegal(): void {
  expect(workflowAttachedTo("collection", POSTS)?.workflow.slug).toBe(
    legal.slug
  );
}

/** The Single registry, as `getService` hands it to an application. */
const singles = (): SingleRegistryService =>
  app().getService("singleRegistryService") as SingleRegistryService;

/** Updates `slug`'s registry row as an application or a plugin does. */
async function write(
  kind: Kind,
  slug: string,
  update: Doc,
  options?: Doc
): Promise<void> {
  if (kind === "single") {
    await singles().updateSingle(slug, update, options as never);
    return;
  }
  await new DynamicCollectionService(
    app().adapter,
    SILENT
  ).updateCollectionMetadata(slug, update as never);
}

/** The service that seeds an entity's permissions, the one a refresh asks. */
const permissionSeeder = (): PermissionSeedService =>
  app().getService("permissionSeedService") as unknown as PermissionSeedService;

/** Saves `slug`'s settings through the Schema Builder's own route. */
async function save(kind: Kind, slug: string, settings: Doc): Promise<void> {
  await (kind === "collection"
    ? dispatchCollections(
        {} as ServiceContainer,
        "updateCollection",
        { collectionName: slug },
        settings
      )
    : dispatchSingles("updateSingleSchema", { slug }, settings));
}

/**
 * Puts `slug` on `workflow` in a transaction of the caller's own, so the refresh runs once that
 * commits. On PostgreSQL and MySQL the row and the refresh held for the commit are made one by one:
 * the update takes the schema lock on a connection of its own while the transaction is open, which
 * the suite's guard on transactions counts (`transaction-escapes`).
 */
async function writeInTransaction(
  kind: Kind,
  slug: string,
  workflow: string
): Promise<void> {
  const { adapter } = app();
  if (adapter.dialect === "sqlite") {
    await adapter.transaction(() => write(kind, slug, { workflow }));
    return;
  }
  await deployed(kind, slug, `workflow = '${workflow}'`);
  await adapter.transaction(() =>
    adapter.afterCommit(() =>
      refreshAfterBuilderSave({ workflow }, { kind, slug })
    )
  );
}

/** The later changes a refresh is overlapped by, each putting `slug` on `signoff`. */
const LATER: Record<string, (kind: Kind, slug: string) => Promise<void>> = {
  "a later update": (kind, slug) =>
    write(kind, slug, { workflow: signoff.slug }),
  "a later update in its own caller's transaction": (kind, slug) =>
    writeInTransaction(kind, slug, signoff.slug),
  // Holds the schema lock while it waits, which no refresh asks for.
  "a later Schema Builder save": (kind, slug) =>
    save(kind, slug, { workflow: signoff.slug }),
};

/** "written", or the errors the refusal names, or what a write met by a migration is answered. */
async function outcomeOf(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
    return "written";
  } catch (error) {
    const { code, publicMessage, publicData } = error as {
      code?: unknown;
      publicMessage?: unknown;
      publicData?: { errors?: unknown };
    };
    if (code === "SERVICE_UNAVAILABLE") return { code, publicMessage };
    if (publicData?.errors === undefined) throw error;
    return publicData.errors;
  }
}

/** The refusal of a change to `slug` that would take posts' workflow. */
const takesPosts = (slug: string) => [
  {
    path: "slug",
    code: "workflow_cannot_attach",
    message: expect.stringContaining(
      `Saving \`${slug}\` would leave \`${POSTS}\` without its workflow \`${legal.slug}\`: `
    ),
  },
];

/** The refusal of a change made while a migration holds the schema lock. */
const SAVE_AGAIN = {
  code: "SERVICE_UNAVAILABLE",
  publicMessage:
    "A migration or another schema change is running on this database, so this change was " +
    "not saved. Save it again once that ends.",
};

/**
 * What ran outside this test's own transaction asks for the schema lock and nothing else: the lock
 * is asked for on a connection of its own, where a rollback of the transaction leaves it alone.
 */
function expectOnlyLockStatementsOutside(): void {
  const escapes = takeTransactionEscapes();
  recordTransactionEscapes(escapes, expect.getState().testPath);
  const unexpected = escapes.filter(
    escape => escape.accepted === undefined && !LOCK_STATEMENT.test(escape.key)
  );
  expect(unexpected.map(escape => escape.key)).toEqual([]);
}

/**
 * A statement on one of the rows the schema lock is held by, or, on MySQL, the connection its named
 * lock is held on.
 */
const LOCK_STATEMENT =
  /(?: · \w+ nextly_(?:schema|migrate|field_group)_lock|\/schema-lock\.ts#pinMysqlConnection · checkout)$/;

/** A moment one update reaches and another waits for. */
function moment(): { reached: Promise<void>; reach: () => void } {
  let reach = () => {};
  const reached = new Promise<void>(resolve => {
    reach = resolve;
  });
  return { reached, reach };
}

/** The next judgement of the workflows stops once it has read the rows, until released. */
function pausedOnce(): { read: Promise<void>; release: () => void } {
  const read = moment();
  const go = moment();
  judging.read = async () => {
    judging.read = undefined;
    read.reach();
    await go.reached;
  };
  return { read: read.reached, release: go.reach };
}

/**
 * `later` puts the entity on `signoff` while the refresh of `earlier` has read the rows and not
 * published yet: once both have ended, `signoff` is the workflow in force, and no wait ran out.
 */
async function expectNewestInForce(
  { kind, slug }: { kind: Kind; slug: string },
  earlier: () => Promise<void>,
  later: () => Promise<void>
): Promise<void> {
  const { read, release } = pausedOnce();
  const first = earlier();
  // An earlier change that fails has no refresh to wait for.
  await Promise.race([read, first]);
  const second = later();
  await vi.waitFor(
    async () => expect((await rowOf(kind, slug))?.workflow).toBe(signoff.slug),
    { timeout: 10_000 }
  );
  // The later change ends here where nothing makes its refresh wait.
  await Promise.race([second, new Promise(end => setTimeout(end, 1_000))]);
  release();
  await Promise.all([first, second]);

  expect(workflowAttachedTo(kind, slug)?.workflow.slug).toBe(signoff.slug);
  expect(turn.warned).toEqual([]);
}

/**
 * Two follows of the workflow `slug` is on at once: both list the states of `slug` they would change,
 * and one has changed them and `between` has run before the other comes to.
 */
async function followedTwiceAtOnce(
  slug: string,
  between: () => Promise<void> = () => Promise.resolve()
): Promise<void> {
  const adapter = app().adapter as unknown as DrizzleAdapter;
  const listed = moment();
  const go = moment();
  listing.read = async of => {
    if (of !== slug) return;
    listing.read = undefined;
    listed.reach();
    await go.reached;
  };
  // That workflow alone, so neither holds a lock for another collection while it waits.
  const attached = workflowAttachedTo("collection", slug);
  if (attached === null || attached === undefined)
    throw new Error("no workflow");
  const beside = followRegisteredWorkflows(adapter, [attached]);
  await listed.reached;
  await followRegisteredWorkflows(adapter, [attached]);
  await between();
  go.reach();
  await beside;
}

/** What review keeps of a draft: its state, and the versions pinned for it. */
interface Reviewed {
  state: unknown;
  pins: unknown;
}

const reviewedOf = async (slug: string, id: string): Promise<Reviewed> => ({
  state: await stateOf(app(), partOf(slug, id, null)),
  pins: await workflowPins.list(app().adapter as unknown as VersionsDbApi, {
    scopeKind: "collection",
    scopeSlug: slug,
    entryId: id,
  }),
});

/** How many workflow events of `kind` the draft `id` of the collection `slug` has. */
const recorded = async (slug: string, id: string, kind: string) =>
  (await workflowEvents(app(), slug, id)).filter(event => event.kind === kind)
    .length;

/** Runs `work` while `nextly migrate` holds the schema lock, in a claim `work` has no part in. */
async function whileMigrating<T>(work: () => Promise<T>): Promise<T> {
  let end = () => {};
  const ended = new Promise<void>(resolve => {
    end = resolve;
  });
  let begin = () => {};
  const begun = new Promise<void>(resolve => {
    begin = resolve;
  });
  const migration = withSchemaLock(
    {
      adapter: app().adapter as unknown as DrizzleAdapter,
      command: "nextly migrate",
      whenHeld: "refuse",
      releaseOnInterrupt: false,
    },
    async () => {
      begin();
      await ended;
    }
  );
  await Promise.race([begun, migration]);
  try {
    return await work();
  } finally {
    end();
    await migration;
  }
}

/** What the log says of the permission `action` on `resource` that was not made. */
const notMade = (resource: string, action: string): string[] =>
  logged.filter(message =>
    message.startsWith(
      `The permission \`${action}\` on \`${resource}\` was not made`
    )
  );

/** The permissions to `action` the collection or Single `resource`: one, or none. */
const permissionsOn = (resource: string, action: string): Promise<Doc[]> =>
  app().adapter.executeQuery<Doc>(
    `SELECT id, slug, action, resource FROM permissions WHERE resource = '${resource}' AND action = '${action}'`
  );

/** The slugs of the roles that hold the permission `id`. */
async function rolesHolding(id: string): Promise<unknown[]> {
  const rows = await app().adapter.executeQuery<Doc>(
    `SELECT r.slug AS slug FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE rp.permission_id = '${id}'`
  );
  return rows.map(row => row.slug);
}

/** `slug`'s registry row as stored, whole, or undefined. */
async function rowOf(kind: Kind, slug: string): Promise<Doc | undefined> {
  const [row] = await app().adapter.executeQuery<Doc>(
    `SELECT * FROM ${TABLE[kind]} WHERE slug = '${slug}'`
  );
  return row;
}

/** Sets `columns` of `slug`'s registry row outside this process, as a deploy's migration does. */
async function deployed(
  kind: Kind,
  slug: string,
  columns: string
): Promise<void> {
  await app().adapter.executeQuery(
    `UPDATE ${TABLE[kind]} SET ${columns} WHERE slug = '${slug}'`
  );
}

/** A draft of the collection `slug`: its id. */
async function draftOf(slug: string): Promise<string> {
  const handler = app().getService("collectionsHandler") as CollectionsHandler;
  const created = await handler.createEntry(
    { collectionName: slug, overrideAccess: true },
    { title: "First" }
  );
  const id = (created.data as { id?: unknown } | undefined)?.id;
  if (typeof id !== "string") throw new Error("no post");
  return id;
}

/** A draft of the collection `slug`, posts where none is given, submitted for review: its id. */
async function submittedPost(slug = POSTS): Promise<string> {
  const id = await draftOf(slug);
  await submit(slug, id);
  return id;
}

/** A draft of the collection `slug` whose review state is in the stage `renaming` renamed: its id. */
async function draftInRenamedStage(slug: string): Promise<string> {
  const id = await draftOf(slug);
  await createReviewState(
    app().adapter as unknown as ReviewStatesDb,
    partOf(slug, id, null),
    {
      stage: "noted",
      enteredAt: new Date(),
      definitionHash: workflowDefinitionHash(renaming),
    },
    renaming.slug
  );
  return id;
}

/** Submits the draft `id` of the collection `slug` for review. */
async function submit(slug: string, id: string): Promise<void> {
  const fresh = await stateOf(app(), partOf(slug, id, null));
  await takeWorkflowStep(app().adapter, {
    document: { scopeKind: "collection", scopeSlug: slug, entryId: id },
    step: "submit",
    parts: [null],
    seen: [
      {
        part: null,
        revision: fresh?.revision ?? 0,
        version: await versionOf(app(), slug, id, null),
      },
    ],
    caller: { kind: "system" },
  });
}

/**
 * `work` is refused with `refusal`, and leaves everything as it was: `slug`'s row, the judgement in
 * force, posts' workflow and the review state of a post submitted before it.
 */
async function expectRefusedWhole(
  kind: Kind,
  slug: string,
  work: () => Promise<unknown>,
  refusal: unknown
): Promise<void> {
  const id = await submittedPost();
  const state = await stateOf(app(), partOf(POSTS, id, null));
  expect(state).toMatchObject({ stage: "inReview", workflow: legal.slug });
  const row = await rowOf(kind, slug);
  expect(row).toBeDefined();
  const judged = currentWorkflowJudgement();

  expect(await outcomeOf(work())).toEqual(refusal);

  expect(await rowOf(kind, slug)).toEqual(row);
  expect(currentWorkflowJudgement().registered).toBe(judged.registered);
  expect(currentWorkflowJudgement().fallbacks).toBe(judged.fallbacks);
  expectPostsOnLegal();
  expect(await stateOf(app(), partOf(POSTS, id, null))).toEqual(state);
}

/**
 * Runs `update`, an update of a `kind`, with `change` made once the update has read the row and
 * before it writes anything.
 */
async function withChangeAfterRead<T>(
  kind: Kind,
  update: () => Promise<T>,
  change: () => Promise<void>
): Promise<T> {
  type Step = (...args: unknown[]) => Promise<unknown>;
  // The Single registry's read of the row, and the collections service's first step after its own.
  const [service, step] = (kind === "single"
    ? [SingleRegistryService.prototype, "getRecordForWrite"]
    : [
        DynamicCollectionRegistryService.prototype,
        "ensureGlobalSlugUniqueness",
      ]) as unknown as [Record<string, Step>, string];
  const original = service[step];
  const spy = vi.spyOn(service, step).mockImplementationOnce(async function (
    this: unknown,
    ...args
  ) {
    const answer = await original.apply(this, args);
    await change();
    return answer;
  });
  try {
    const answer = await update();
    return answer;
  } finally {
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  }
}

/** The workflows judged again with the rows as they stand, as a start judges them. */
async function judgeAgain(): Promise<void> {
  await refreshAfterBuilderSave(
    { workflow: legal.slug },
    { kind: "collection", slug: POSTS }
  );
}

/** Posts on `legal` and `kind` legal posts on `signoff`, each refusing the other as judged. */
async function bootWithBothRefused(
  dialect: TestDialect,
  kind: Kind
): Promise<void> {
  await bootWithPosts(dialect);
  await make(kind, LEGAL_POSTS);
  await deployed(kind, LEGAL_POSTS, DEPLOYED_ON_SIGNOFF);
  await judgeAgain();
  for (const [of, slug] of [
    ["collection", POSTS],
    [kind, LEGAL_POSTS],
  ] as const) {
    expect(workflowFallbackOf(of, slug)).toMatchObject({ rule: "attachment" });
  }
}

/** The schema locks held for an entity's workflow settings since `locked.labels` was cleared. */
const workflowLocks = () =>
  locked.labels.filter(label =>
    label.startsWith("change the workflow settings of")
  );

describe.each(getConfiguredTestDialects())(
  "an update of a registry row never takes another entity's workflow (%s)",
  dialect => {
    it.each(KINDS)(
      "refuses naming, on a %s, a workflow whose step permission is one another collection's workflow seeds",
      async kind => {
        await bootWithPosts(dialect);
        await make(kind, LEGAL_POSTS);

        await expectRefusedWhole(
          kind,
          LEGAL_POSTS,
          () => write(kind, LEGAL_POSTS, ON_SIGNOFF),
          takesPosts(LEGAL_POSTS)
        );
      }
    );

    it.each(KINDS)(
      "refuses giving a %s that names such a workflow the drafts it needs",
      async kind => {
        await bootWithPosts(dialect);
        await make(kind, LEGAL_POSTS);
        await deployed(
          kind,
          LEGAL_POSTS,
          `workflow = '${signoff.slug}', versions = NULL`
        );

        await expectRefusedWhole(
          kind,
          LEGAL_POSTS,
          () => write(kind, LEGAL_POSTS, { versions: WITH_DRAFTS }),
          takesPosts(LEGAL_POSTS)
        );
      }
    );

    it.each(KINDS)(
      "refuses giving a %s that names such a workflow the fields it needs",
      async kind => {
        await bootWithPosts(dialect);
        await make(kind, LEGAL_POSTS, { fields: WITH_SECRET });
        await deployed(kind, LEGAL_POSTS, DEPLOYED_ON_SIGNOFF);

        await expectRefusedWhole(
          kind,
          LEGAL_POSTS,
          () => write(kind, LEGAL_POSTS, { fields: FIELDS }),
          takesPosts(LEGAL_POSTS)
        );
      }
    );

    it.each(KINDS)(
      "refuses renaming a %s to a slug whose publish permission is one another collection's workflow seeds, as the Schema Builder refuses creating it",
      async kind => {
        await bootWithPosts(dialect);
        await make(kind, NOTES);
        const builders = await outcomeOf(make(kind, UNREVIEWED_POSTS));
        expect(builders).toEqual(takesPosts(UNREVIEWED_POSTS));

        await expectRefusedWhole(
          kind,
          NOTES,
          () => write(kind, NOTES, { slug: UNREVIEWED_POSTS }),
          builders
        );
        expect(await rowOf(kind, UNREVIEWED_POSTS)).toBeUndefined();
      }
    );

    it.each(
      KINDS.flatMap(kind =>
        (
          [
            ["names a workflow", undefined, ON_SIGNOFF],
            [
              "changes the fields beside its workflow",
              "review",
              { fields: WITH_SECRET },
            ],
            ["renames it", undefined, { slug: NOTES_RENAMED }],
          ] as const
        ).map(([what, workflow, update]) => ({ kind, what, workflow, update }))
      )
    )(
      "writes nothing of an update of a $kind that $what while a migration runs, and all of it when sent again after",
      async ({ kind, workflow, update }) => {
        await bootWithPosts(dialect);
        await make(kind, NOTES, { workflow });
        const sent = { ...update, description: "Changed" };

        await expectRefusedWhole(
          kind,
          NOTES,
          () => whileMigrating(() => write(kind, NOTES, sent)),
          SAVE_AGAIN
        );
        expect(await rowOf(kind, NOTES_RENAMED)).toBeUndefined();

        await write(kind, NOTES, sent);
        const after = "slug" in update ? update.slug : NOTES;
        expect((await rowOf(kind, after))?.description).toBe("Changed");
      }
    );

    it.each(KINDS)(
      "judges the row of a %s the schema lock holds, not the one the update read before it",
      async kind => {
        await bootWithPosts(dialect);
        await make(kind, LEGAL_POSTS);
        await deployed(
          kind,
          LEGAL_POSTS,
          "workflow = 'review', versions = NULL"
        );

        // The update reads the row on Review; the row then names `signoff`.
        expect(
          await outcomeOf(
            withChangeAfterRead(
              kind,
              () => write(kind, LEGAL_POSTS, { versions: WITH_DRAFTS }),
              () => deployed(kind, LEGAL_POSTS, `workflow = '${signoff.slug}'`)
            )
          )
        ).toEqual(takesPosts(LEGAL_POSTS));
        expect((await rowOf(kind, LEGAL_POSTS))?.versions).toBeNull();
      }
    );

    it.each(KINDS)(
      "refuses an update of a %s that sends what it read, where the row has changed since and the update would take a workflow by changing it back",
      async kind => {
        await bootWithPosts(dialect);
        await make(kind, LEGAL_POSTS);
        await deployed(kind, LEGAL_POSTS, DEPLOYED_ON_SIGNOFF);

        expect(
          await outcomeOf(
            withChangeAfterRead(
              kind,
              () => write(kind, LEGAL_POSTS, { workflow: signoff.slug }),
              () => deployed(kind, LEGAL_POSTS, "workflow = NULL")
            )
          )
        ).toEqual(takesPosts(LEGAL_POSTS));
        expect((await rowOf(kind, LEGAL_POSTS))?.workflow).toBeNull();
      }
    );

    it.each(KINDS)(
      "refuses renaming a %s to a slug that would leave it without the workflow it has, and nothing of the rename is written",
      async kind => {
        await bootWithPosts(dialect);
        await make(kind, NOTES, { workflow: "review" });
        // Its publish permission is the one Review would seed on the new slug.
        await make("collection", `without-review-${NOTES_RENAMED}`);

        await expectRefusedWhole(
          kind,
          NOTES,
          () => write(kind, NOTES, { slug: NOTES_RENAMED }),
          [
            {
              path: "slug",
              code: "workflow_cannot_attach",
              message: expect.stringContaining(
                `Renaming \`${NOTES}\` to \`${NOTES_RENAMED}\` would leave it without its workflow \`review\`: `
              ),
            },
          ]
        );
        expect(await rowOf(kind, NOTES_RENAMED)).toBeUndefined();
        expect(workflowAttachedTo(kind, NOTES)?.workflow.slug).toBe("review");

        // The control: with no workflow to lose, a rename to that slug is written. Of an entity that
        // never named one, since a workflow taken off notes leaves the permissions it seeded.
        await make(kind, MEMOS);
        await write(kind, MEMOS, { slug: NOTES_RENAMED });
        expect(await rowOf(kind, NOTES_RENAMED)).toBeDefined();
      }
    );

    it.each(KINDS)(
      "judges an update of a %s that carries a mark of the caller's own, or copies a marked one",
      async kind => {
        await bootWithPosts(dialect);
        await make(kind, LEGAL_POSTS);
        const marks = {
          judgedByRun: true,
          [Symbol("judgedByRun")]: true,
          [Symbol.for("judgedByRun")]: true,
        };

        for (const [sent, options] of [
          [{ ...ON_SIGNOFF, ...marks }, undefined],
          [ON_SIGNOFF, { source: "ui", ...marks }],
          [{ ...judgedByRun({ ...ON_SIGNOFF }) }, undefined],
        ] as const) {
          expect(
            await outcomeOf(write(kind, LEGAL_POSTS, sent, options))
          ).toEqual(takesPosts(LEGAL_POSTS));
        }

        // The control: the marked update itself is written.
        await write(kind, LEGAL_POSTS, judgedByRun({ ...ON_SIGNOFF }));
        expect((await rowOf(kind, LEGAL_POSTS))?.workflow).toBe(signoff.slug);
      }
    );
  }
);

describe.each(getConfiguredTestDialects())(
  "two updates of one registry row at once end in one written and one refused (%s)",
  dialect => {
    it.each(KINDS)(
      "refuses the update of a %s that finds the row changed while the other still holds the schema lock",
      async kind => {
        await bootWithPosts(dialect);
        await make(kind, NOTES, { workflow: "review" });
        const written = moment();
        const release = moment();
        locked.worked = async () => {
          written.reach();
          await release.reached;
        };

        let other: Promise<unknown> = Promise.resolve();
        const refused = await outcomeOf(
          withChangeAfterRead(
            kind,
            () => write(kind, NOTES, { workflow: "review" }),
            async () => {
              other = outcomeOf(write(kind, NOTES, { workflow: signoff.slug }));
              await Promise.race([written.reached, other]);
            }
          )
        );
        release.reach();

        expect(refused).toEqual(SAVE_AGAIN);
        expect(await other).toBe("written");
        expect((await rowOf(kind, NOTES))?.workflow).toBe(signoff.slug);
        expect(workflowAttachedTo(kind, NOTES)?.workflow.slug).toBe(
          signoff.slug
        );
      }
    );

    // SQLite runs one writing transaction at a time, so no other update can hold the schema lock
    // while this one's transaction is open.
    it.skipIf(dialect === "sqlite").each(KINDS)(
      "refuses the update of a %s whose transaction holds the row the other waits for with the schema lock",
      async kind => {
        await bootWithPosts(dialect);
        await make(kind, NOTES, { workflow: "review" });
        const rowHeld = moment();
        const lockHeld = moment();
        const other = rowHeld.reached.then(() => {
          locked.taken = lockHeld.reach;
          return outcomeOf(write(kind, NOTES, { workflow: signoff.slug }));
        });

        const refused = await outcomeOf(
          app().adapter.transaction(async () => {
            // Sends what the row holds: the row stays locked until this transaction ends.
            await write(kind, NOTES, { workflow: "review" });
            rowHeld.reach();
            await lockHeld.reached;
            await write(kind, NOTES, { workflow: legal.slug });
          })
        );
        const otherEnded = await other;

        expect(refused).toEqual(SAVE_AGAIN);
        expect(otherEnded).toBe("written");
        expectOnlyLockStatementsOutside();
        expect((await rowOf(kind, NOTES))?.workflow).toBe(signoff.slug);
        expect(workflowAttachedTo(kind, NOTES)?.workflow.slug).toBe(
          signoff.slug
        );
      }
    );
  }
);

describe.each(getConfiguredTestDialects())(
  "an update of a registry row that takes no workflow is written (%s)",
  dialect => {
    it.each(KINDS)(
      "puts in force the workflow an update of a %s leaves on the row, where another update changed it after this one read it",
      async kind => {
        await bootWithPosts(dialect);
        await make(kind, NOTES, { workflow: "review" });

        await withChangeAfterRead(
          kind,
          () => write(kind, NOTES, { workflow: "review" }),
          async () => {
            await write(kind, NOTES, { workflow: signoff.slug });
            expect(workflowAttachedTo(kind, NOTES)?.workflow.slug).toBe(
              signoff.slug
            );
          }
        );

        expect((await rowOf(kind, NOTES))?.workflow).toBe("review");
        expect(workflowAttachedTo(kind, NOTES)?.workflow.slug).toBe("review");
      }
    );

    it.each(KINDS)(
      "control: on a site where a %s and a collection refuse each other's workflow, updates and a rename are written, and the one that frees them attaches the workflow again",
      async kind => {
        await bootWithBothRefused(dialect, kind);
        await make(kind, NOTES);
        locked.labels.length = 0;

        // About no workflow, or sending what the row holds: written with no schema lock for them.
        await write(kind, LEGAL_POSTS, { description: "Changed" });
        await write(kind, LEGAL_POSTS, { workflow: signoff.slug });
        expect((await rowOf(kind, LEGAL_POSTS))?.description).toBe("Changed");
        expect(workflowLocks()).toEqual([]);

        // What the judgement reads changed, on one of the two and on an entity beside them.
        await write(kind, LEGAL_POSTS, { localized: true });
        expect(workflowLocks()).toHaveLength(1);
        await write(kind, NOTES, { workflow: "review", versions: WITH_DRAFTS });
        expect(workflowAttachedTo(kind, NOTES)?.workflow.slug).toBe("review");
        await write(kind, NOTES, { slug: NOTES_RENAMED });
        expect(await rowOf(kind, NOTES_RENAMED)).toBeDefined();

        await write(kind, LEGAL_POSTS, { workflow: null });
        expectPostsOnLegal();
      }
    );

    /** `kind` legal posts refused beside posts, then freed by an update that takes posts' away. */
    const freeLegalPosts = async (kind: Kind) => {
      await make(kind, LEGAL_POSTS);
      await deployed(
        kind,
        LEGAL_POSTS,
        `workflow = '${countersigned.slug}', versions = '${JSON.stringify(WITH_DRAFTS)}'`
      );
      await judgeAgain();
      expect(workflowAttachedTo(kind, LEGAL_POSTS)).toBeUndefined();
      expect(await permissionsOn(LEGAL_POSTS, "countersign")).toEqual([]);
      logged.length = 0;

      await write("collection", POSTS, { workflow: null });

      expect(workflowAttachedTo(kind, LEGAL_POSTS)?.workflow.slug).toBe(
        countersigned.slug
      );
    };

    it.each(KINDS)(
      "seeds the step permissions of a %s whose workflow an update of another entity frees, and says which one's name another permission holds",
      async kind => {
        await bootWithPosts(dialect);
        await superAdminRole(app());
        const [held] = await permissionsOn(POSTS, "approve-legal");

        await freeLegalPosts(kind);

        const [made, ...more] = await permissionsOn(LEGAL_POSTS, "countersign");
        expect(more).toEqual([]);
        expect(await rolesHolding(String(made?.id))).toEqual(["super-admin"]);
        // `approve` on legal posts and `approve-legal` on posts have one name, which posts' keeps.
        expect(await permissionsOn(LEGAL_POSTS, "approve")).toEqual([]);
        expect(await permissionsOn(POSTS, "approve-legal")).toEqual([held]);
        const said = notMade(LEGAL_POSTS, "approve");
        expect(said).toHaveLength(1);
        expect(said[0]).toContain(
          `is that of \`approve-legal\` on \`${POSTS}\``
        );
        expect(said[0]).toContain(
          `PATCH /admin/api/permissions/${held?.id}\` and a new \`slug\` in the body`
        );
      }
    );

    it("offers a new slug, and never a deletion, where the permission that has the slug is that of a workflow on hold", async () => {
      await bootWithPosts(dialect);
      // Posts keep no drafts for now, so their workflow falls back, and their row still names it.
      await deployed("collection", POSTS, "versions = NULL");
      await judgeAgain();
      expect(workflowFallbackOf("collection", POSTS)).toMatchObject({
        rule: "drafts",
      });

      await make("collection", UNREVIEWED_POSTS);

      const [said] = notMade(UNREVIEWED_POSTS, "publish");
      expect(said).toContain(
        `is that of \`publish-without-review\` on \`${POSTS}\``
      );
      // `publish` is built in, so it is not one to rename.
      expect(said).toContain(
        `Rename the action \`publish-without-review\` or \`${UNREVIEWED_POSTS}\` or \`${POSTS}\``
      );
      expect(said).toContain(
        "a new `slug` in the body: roles keep it; check the API keys that use it."
      );
      expect(said).not.toMatch(/delete/i);
    });

    it.each([
      {
        what: "says nothing of a permission another process made meanwhile",
        made: true,
        readable: true,
        said: [],
      },
      {
        what: "logs the cause where no other permission has the slug",
        made: false,
        readable: true,
        said: [expect.stringContaining("was not made: [CONFLICT]")],
      },
      {
        what: "logs the cause, and goes on, where the permissions cannot be read again",
        made: false,
        readable: false,
        said: [expect.stringContaining("was not made: [CONFLICT]")],
      },
    ])("$what", async ({ made, readable, said }) => {
      await bootWithPosts(dialect);
      const { permissionService } = permissionSeeder() as unknown as {
        permissionService: Pick<
          PermissionService,
          "ensurePermissions" | "permissionRows"
        >;
      };
      const ensure =
        permissionService.ensurePermissions.bind(permissionService);
      const refused = { error: NextlyError.conflict() };
      vi.spyOn(permissionService, "ensurePermissions").mockImplementation(
        async (declared, rows) => {
          if (!declared.some(each => each.action === "approve")) {
            return ensure(declared, rows);
          }
          const others = declared.filter(each => each.action !== "approve");
          const outcomes = await ensure(made ? declared : others, rows);
          if (!readable) {
            vi.spyOn(permissionService, "permissionRows").mockRejectedValueOnce(
              new Error("the permissions could not be read")
            );
          }
          return made
            ? outcomes.map((outcome, at) =>
                declared[at]?.action === "approve" ? refused : outcome
              )
            : declared.map(each =>
                each.action === "approve"
                  ? refused
                  : (outcomes[others.indexOf(each)] ?? refused)
              );
        }
      );

      await make("collection", NOTES, { workflow: countersigned.slug });

      expect(new Set(notMade(NOTES, "approve"))).toEqual(new Set(said));
      expect(await permissionsOn(NOTES, "approve")).toHaveLength(made ? 1 : 0);
      expect(await permissionsOn(NOTES, "countersign")).toHaveLength(1);
    });

    it("brings review state into line where the permissions of the collection an update frees could not be read, and warns of it", async () => {
      await bootWithPosts(dialect);
      const seeder = permissionSeeder();
      const seed = seeder.seedCollectionPermissions.bind(seeder);
      vi.spyOn(seeder, "seedCollectionPermissions").mockImplementation(slug =>
        slug === LEGAL_POSTS && workflowAttachedTo("collection", slug)
          ? Promise.reject(new Error("the permissions could not be read"))
          : seed(slug)
      );
      const id = await submittedPost();

      await freeLegalPosts("collection");

      // Posts' review state is gone with its workflow.
      expect(await stateOf(app(), partOf(POSTS, id, null))).toBeNull();
      expect(
        logged.filter(message =>
          message.startsWith(`The permissions of \`${LEGAL_POSTS}\``)
        )
      ).toHaveLength(1);
    });

    it("makes the step permission of a freed collection at its next save once the one that had its slug has another, for nobody but the super admin", async () => {
      await bootWithPosts(dialect);
      const superAdmin = await superAdminRole(app());
      await freeLegalPosts("collection");
      const approving = async (caller: WorkflowCaller, id: string) =>
        takeWorkflowStep(app().adapter, {
          document: {
            scopeKind: "collection",
            scopeSlug: LEGAL_POSTS,
            entryId: id,
          },
          step: "approve0",
          parts: [null],
          seen: [
            {
              part: null,
              revision: 1,
              version: await versionOf(app(), LEGAL_POSTS, id, null),
            },
          ],
          caller,
        });
      const stageOf = async (id: string) =>
        (await stateOf(app(), partOf(LEGAL_POSTS, id, null)))?.stage;
      const NOT_HELD = { publicData: { reason: "no-permission" } };
      const [held] = await permissionsOn(POSTS, "approve-legal");
      const holder = await person(app(), "rwk-holder", [
        ["approve-legal", POSTS],
      ]);
      const id = await submittedPost(LEGAL_POSTS);
      await expect(approving(holder, id)).rejects.toMatchObject(NOT_HELD);
      // A super admin can take the step meanwhile, as the log says.
      const admin = await person(app(), "rwk-admin", []);
      await giveRole(app(), "rwk-admin", superAdmin);
      const other = await submittedPost(LEGAL_POSTS);
      await approving(admin, other);
      expect(await stageOf(other)).toBe("approved");
      const permissions = new ServiceContainer(app().adapter).permissions;

      await permissions.updatePermission(String(held?.id), {
        slug: `approve-legal-earlier-${POSTS}`,
      });
      await save("collection", LEGAL_POSTS, { workflow: countersigned.slug });

      const [made, ...more] = await permissionsOn(LEGAL_POSTS, "approve");
      expect(more).toEqual([]);
      expect(await rolesHolding(String(made?.id))).toEqual(["super-admin"]);
      await expect(approving(holder, id)).rejects.toMatchObject(NOT_HELD);
      const granted = await person(app(), "rwk-granted", [
        ["approve", LEGAL_POSTS],
      ]);
      await approving(granted, id);
      expect(await stageOf(id)).toBe("approved");
      // The one that had it keeps its grants.
      expect(await rolesHolding(String(held?.id))).toContain(
        "holds-rwk-holder"
      );
    });

    it("leaves a Single alone that took the place of the one an update read", async () => {
      // A Single's id is a uuid column on PostgreSQL.
      const another = "3f0d9b52-6c1e-4a7b-9d38-5e2f7a1c4b60";
      await bootWithPosts(dialect);
      await make("single", NOTES);
      // Deleted, and another registered under its slug, once the update has read the row and checked
      // its address, before it writes.
      const registry = singles() as unknown as {
        writeSingleRow(...args: unknown[]): Promise<unknown>;
      };
      const writeRow = registry.writeSingleRow.bind(registry);
      vi.spyOn(registry, "writeSingleRow").mockImplementationOnce(
        async (...args) => {
          await deployed("single", NOTES, `id = '${another}'`);
          return writeRow(...args);
        }
      );

      await expect(
        write("single", NOTES, { description: "Changed" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });

      expect(await rowOf("single", NOTES)).toMatchObject({ id: another });
      expect((await rowOf("single", NOTES))?.description).not.toBe("Changed");
    });

    // The Single registry reads and writes its rows through the registered tables alone.
    it("writes an update through the exported collections service on a connection no table is registered on", async () => {
      await bootWithPosts(dialect);
      await make("collection", NOTES, { workflow: "review" });
      const adapter = app().adapter as unknown as DrizzleAdapter;
      const registered = vi
        .spyOn(
          adapter as unknown as { getTableObject(table: string): unknown },
          "getTableObject"
        )
        .mockReturnValue(null);
      try {
        await write("collection", NOTES, {
          workflow: "review",
          fields: [...FIELDS, { name: "summary", type: "text" }],
          description: "Changed",
        });
        await expect(adapter.selectOne("dynamic_collections")).rejects.toThrow(
          "not found in schema registry"
        );
      } finally {
        registered.mockRestore();
      }
      expect((await rowOf("collection", NOTES))?.description).toBe("Changed");
    });

    // The earlier change is made in a transaction of the caller's own, so its refresh runs once that
    // commits, with the schema lock given back; the later one overlaps it there.
    it.each(
      KINDS.flatMap(kind => Object.keys(LATER).map(by => ({ kind, by })))
    )(
      "puts in force the newest row of a $kind, where the refresh after an update is overlapped by $by and its refresh",
      async ({ kind, by }) => {
        await bootWithPosts(dialect);
        await make(kind, NOTES, { workflow: legal.slug });
        await expectNewestInForce(
          { kind, slug: NOTES },
          () => writeInTransaction(kind, NOTES, "review"),
          () => LATER[by]!(kind, NOTES)
        );
      }
    );

    // A rename in a caller's own transaction, as an application makes it, where that transaction and
    // the schema lock share the one connection.
    it.skipIf(dialect !== "sqlite").each(KINDS)(
      "puts in force the newest row of a %s, where the refresh after a rename is overlapped by a later update and its refresh",
      async kind => {
        await bootWithPosts(dialect);
        await make(kind, NOTES, { workflow: "review" });
        await expectNewestInForce(
          { kind, slug: MEMOS },
          () =>
            app().adapter.transaction(() =>
              write(kind, NOTES, { slug: MEMOS })
            ),
          () => write(kind, MEMOS, { workflow: signoff.slug })
        );
      }
    );

    it.each(KINDS)(
      "publishes nothing from the refresh of a %s that outlasts the wait of a later one, and seeds its permissions still",
      async kind => {
        await bootWithPosts(dialect);
        await make(kind, NOTES, { workflow: legal.slug });
        const { read, release } = pausedOnce();
        const earlier = writeInTransaction(kind, NOTES, "review");
        await read;

        turn.waitMs = 50;
        await write(kind, NOTES, { workflow: signoff.slug });
        const inForce = () => workflowAttachedTo(kind, NOTES)?.workflow.slug;
        expect(inForce()).toBe(signoff.slug);
        expect(turn.warned).toEqual([
          expect.stringContaining("waited 0.05 seconds"),
        ]);

        const seeded = vi.spyOn(
          permissionSeeder(),
          kind === "collection"
            ? "seedCollectionPermissions"
            : "seedSinglePermissions"
        );
        const madeBefore = follows.made;
        release();
        await earlier;

        expect(inForce()).toBe(signoff.slug);
        expect(follows.made).toBe(madeBefore);
        expect(seeded).toHaveBeenCalledWith(NOTES);
      }
    );

    it("checks the scheduled releases once for a workflow change whose refresh a later one, which changes nothing, overtook", async () => {
      await bootWithPosts(dialect);
      await make("collection", NOTES, { workflow: legal.slug });
      const seeding = moment();
      const go = moment();
      const seeder = permissionSeeder();
      const seed = seeder.seedCollectionPermissions.bind(seeder);
      vi.spyOn(seeder, "seedCollectionPermissions").mockImplementationOnce(
        async slug => {
          seeding.reach();
          await go.reached;
          return seed(slug);
        }
      );
      const madeBefore = releaseChecks.made;
      const checks = () => releaseChecks.made - madeBefore;

      // Stops once it has published the change, before it checks the releases.
      const earlier = writeInTransaction("collection", NOTES, "review");
      await seeding.reached;
      expect(checks()).toBe(0);
      turn.waitMs = 50;
      await refreshAfterBuilderSave(
        { workflow: "review" },
        { kind: "collection", slug: NOTES }
      );
      expect(checks()).toBe(1);
      go.reach();
      await earlier;

      expect(checks()).toBe(1);
    });

    it("keeps the review state of a draft submitted under the workflow in force, where the refresh for an earlier one ends after it", async () => {
      await bootWithPosts(dialect);
      await make("collection", NOTES, { workflow: legal.slug });
      const starts = moment();
      const go = moment();
      follows.starts = async () => {
        starts.reach();
        await go.reached;
      };

      // Has published `review`, and stops before it brings review state into line.
      const earlier = writeInTransaction("collection", NOTES, "review");
      await starts.reached;
      expect(workflowAttachedTo("collection", NOTES)?.workflow.slug).toBe(
        "review"
      );
      turn.waitMs = 50;
      await write("collection", NOTES, { workflow: signoff.slug });
      expect(workflowAttachedTo("collection", NOTES)?.workflow.slug).toBe(
        signoff.slug
      );
      const part = partOf(NOTES, await submittedPost(NOTES), null);
      const submitted = await stateOf(app(), part);
      expect(submitted).toMatchObject({
        stage: "inReview",
        workflow: signoff.slug,
      });
      go.reach();
      await earlier;

      expect(await stateOf(app(), part)).toEqual(submitted);
    });

    it.skipIf(dialect === "sqlite")(
      "keeps the review state and the pins of a draft submitted while the refresh for an earlier workflow has a transaction open that lists it",
      async () => {
        await boot(dialect);
        vi.stubEnv("NODE_ENV", "development");
        await make("collection", NOTES, { workflow: legal.slug });
        const open = moment();
        const go = moment();
        listing.starts = async slug => {
          if (slug !== NOTES) return;
          listing.starts = undefined;
          open.reach();
          await go.reached;
        };

        const earlier = writeInTransaction("collection", NOTES, "review");
        await open.reached;
        expect(workflowAttachedTo("collection", NOTES)?.workflow.slug).toBe(
          "review"
        );
        turn.waitMs = 50;
        await write("collection", NOTES, { workflow: signoff.slug });
        const id = await submittedPost(NOTES);
        const submitted = await reviewedOf(NOTES, id);
        expect(submitted).toMatchObject({
          state: { stage: "inReview", workflow: signoff.slug },
          pins: [expect.anything()],
        });
        const listed: string[] = [];
        listing.read = async slug => void listed.push(slug);
        go.reach();
        await earlier;

        // The earlier one's transaction found it, as a state of another workflow than its own.
        expect(listed).toEqual([NOTES]);
        expect(await reviewedOf(NOTES, id)).toEqual(submitted);
        expect(await recorded(NOTES, id, "workflow-detached")).toBe(0);
      }
    );

    // The refresh inside the transaction reads and seeds on connections of its own.
    it.skipIf(dialect === "sqlite")(
      "commits a caller's transaction whose refresh a later one overtook",
      async () => {
        await bootWithPosts(dialect);
        await make("collection", NOTES, { workflow: "review" });
        const starts = moment();
        const go = moment();
        follows.starts = async () => {
          starts.reach();
          await go.reached;
        };
        const entity = { kind: "collection" as const, slug: NOTES };

        const earlier = app().adapter.transaction(async tx => {
          await tx.update(
            TABLE.collection,
            { description: "Written in the transaction" },
            { and: [{ column: "slug", op: "=", value: POSTS }] }
          );
          await refreshAfterBuilderSave({ workflow: "review" }, entity);
        });
        await Promise.race([starts.reached, earlier]);
        await deployed("collection", NOTES, `workflow = '${signoff.slug}'`);
        await refreshAfterBuilderSave({ workflow: signoff.slug }, entity);
        expect(workflowAttachedTo("collection", NOTES)?.workflow.slug).toBe(
          signoff.slug
        );
        go.reach();
        await earlier;
        recordTransactionEscapes(
          takeTransactionEscapes(),
          expect.getState().testPath
        );

        expect((await rowOf("collection", POSTS))?.description).toBe(
          "Written in the transaction"
        );
      }
    );

    it("answers that it was overtaken where a newer judgement came into force after a follow's last question", async () => {
      await bootWithPosts(dialect);
      const adapter = app().adapter as unknown as DrizzleAdapter;
      let questions = 0;
      const never = () => {
        questions += 1;
        return false;
      };
      const opened = vi.spyOn(adapter, "transaction");
      expect(
        await followRegisteredWorkflows(adapter, registeredWorkflows(), never)
      ).toBe(true);
      const transactions = opened.mock.calls.length;
      opened.mockRestore();
      expect(transactions).toBeGreaterThan(0);
      // One for each transaction, and one at the end.
      expect(questions).toBe(transactions + 1);

      let asked = 0;
      const afterTheLast = () => (asked += 1) > transactions;

      expect(
        await followRegisteredWorkflows(
          adapter,
          registeredWorkflows(),
          afterTheLast
        )
      ).toBe(false);
    });

    it("leaves review state as it is where the judgement in force could not read a Builder registry", async () => {
      await bootWithPosts(dialect);
      await make("collection", NOTES, { workflow: legal.slug });
      const starts = moment();
      const go = moment();
      follows.starts = async () => {
        starts.reach();
        await go.reached;
      };
      const earlier = writeInTransaction("collection", NOTES, "review");
      await starts.reached;
      turn.waitMs = 50;
      await write("collection", NOTES, { workflow: signoff.slug });
      const part = partOf(NOTES, await submittedPost(NOTES), null);
      const submitted = await stateOf(app(), part);
      expect(submitted).not.toBeNull();

      publishWorkflowJudgement({
        ...currentWorkflowJudgement(),
        registered: new Map(),
        builderRowsUnread: ["dynamic_collections"],
      });
      go.reach();
      await earlier;

      expect(await stateOf(app(), part)).toEqual(submitted);
    });

    // One of the two has its transaction open while the other runs, which takes a connection of its
    // own.
    it.skipIf(dialect === "sqlite")(
      "detaches a document once where two follows run at once, and keeps the review state it begins between them",
      async () => {
        await bootWithPosts(dialect);
        await make("collection", NOTES, { workflow: signoff.slug });
        const [again, once] = [
          await submittedPost(NOTES),
          await submittedPost(NOTES),
        ];
        // As a state written before the collection moved to `signoff` reads.
        await app().adapter.executeQuery(
          `UPDATE nextly_review_states SET workflow = '${legal.slug}' WHERE scope_slug = '${NOTES}'`
        );
        const part = partOf(NOTES, again, null);
        let begun: Reviewed | undefined;

        await followedTwiceAtOnce(NOTES, async () => {
          expect(await stateOf(app(), part)).toBeNull();
          await submit(NOTES, again);
          begun = await reviewedOf(NOTES, again);
          expect(begun).toMatchObject({
            state: { stage: "inReview", workflow: signoff.slug },
            pins: [expect.anything()],
          });
        });

        expect(await reviewedOf(NOTES, again)).toEqual(begun);
        expect(await stateOf(app(), partOf(NOTES, once, null))).toBeNull();
        for (const id of [again, once]) {
          expect(await recorded(NOTES, id, "workflow-detached")).toBe(1);
        }
      }
    );

    it.skipIf(dialect === "sqlite")(
      "moves a part to its renamed stage once where two follows run at once, and no part whose review began again between them",
      async () => {
        await bootWithPosts(dialect);
        await make("collection", NOTES, { workflow: renaming.slug });
        const id = await draftInRenamedStage(NOTES);
        const again = await draftInRenamedStage(NOTES);
        const part = partOf(NOTES, again, null);
        const db = app().adapter as unknown as ReviewStatesDb;
        let begun: unknown;

        await followedTwiceAtOnce(NOTES, async () => {
          await deletePartReviewState(db, part);
          await createReviewState(
            db,
            part,
            {
              stage: "approved",
              enteredAt: new Date(),
              definitionHash: workflowDefinitionHash(renaming),
            },
            renaming.slug
          );
          begun = await stateOf(app(), part);
        });

        expect(await stateOf(app(), part)).toEqual(begun);
        expect(await stateOf(app(), partOf(NOTES, id, null))).toMatchObject({
          stage: "drafting",
          revision: 2,
        });
        for (const each of [id, again]) {
          expect(
            await recorded(
              NOTES,
              each,
              REVIEW_STATE_EVENT_KINDS.stageRenamed.name
            )
          ).toBe(1);
        }
      }
    );

    // The newer refresh publishes and reads while the older one's transaction is open, which takes a
    // connection of its own.
    it.skipIf(dialect === "sqlite")(
      "brings review state into line with the workflow in force, where the refresh for an earlier one commits after the later one has read it",
      async () => {
        await bootWithPosts(dialect);
        await make("collection", NOTES, { workflow: legal.slug });
        const id = await submittedPost(NOTES);
        // A review state that records no workflow reads as the current one's, and is stamped with it.
        await app().adapter.executeQuery(
          `UPDATE nextly_review_states SET workflow = NULL WHERE scope_slug = '${NOTES}'`
        );
        const steps: string[] = [];
        stamping.starts = (slug, workflow) => {
          if (slug === NOTES) steps.push(`${workflow} stamps`);
        };
        const asked = moment();
        const go = moment();
        follows.asked = async () => {
          // The transaction that stamps, alone.
          if (steps.at(-1) !== "review stamps") return;
          steps.push("review has asked");
          asked.reach();
          await go.reached;
          steps.push("review commits");
        };

        const earlier = writeInTransaction("collection", NOTES, "review");
        await asked.reached;
        turn.waitMs = 50;
        let laterEnded = false;
        const later = write("collection", NOTES, {
          workflow: signoff.slug,
        }).then(() => {
          laterEnded = true;
        });
        await vi.waitFor(
          () => expect(steps.at(-1)).toBe(`${signoff.slug} stamps`),
          { timeout: 10_000 }
        );
        expect(workflowAttachedTo("collection", NOTES)?.workflow.slug).toBe(
          signoff.slug
        );
        // It has read the states, and waits for the row the earlier transaction holds.
        await new Promise(end => setTimeout(end, 200));
        expect(laterEnded).toBe(false);
        go.reach();
        await Promise.all([earlier, later]);

        expect(steps).toEqual([
          "review stamps",
          "review has asked",
          `${signoff.slug} stamps`,
          "review commits",
          // The earlier refresh, with the workflow in force.
          `${signoff.slug} stamps`,
        ]);
        // Removed, as the state of a part whose collection moved to another workflow is.
        expect(await stateOf(app(), partOf(NOTES, id, null))).toBeNull();
      }
    );

    // SQLite's one connection is the one the transaction holds, so a refresh that waited there for
    // one that needs it would never run. The other dialects read it on another connection.
    it.skipIf(dialect !== "sqlite")(
      "runs a refresh asked for inside a transaction beside an earlier one, whose older rows are not published",
      async () => {
        await bootWithPosts(dialect);
        await make("collection", NOTES);
        const { read, release } = pausedOnce();
        const earlier = app().adapter.transaction(() =>
          write("collection", NOTES, {
            workflow: "review",
            versions: WITH_DRAFTS,
          })
        );
        await read;
        const inForce = () =>
          workflowAttachedTo("collection", NOTES)?.workflow.slug;

        await deployed("collection", NOTES, DEPLOYED_ON_SIGNOFF);
        await app().adapter.transaction(() =>
          refreshAfterBuilderSave(
            { workflow: signoff.slug },
            { kind: "collection", slug: NOTES }
          )
        );
        expect(inForce()).toBe(signoff.slug);
        release();
        await earlier;

        expect(inForce()).toBe(signoff.slug);
      }
    );

    it("refreshes for a later update where the one before it failed", async () => {
      await bootWithPosts(dialect);
      await make("collection", NOTES);
      judging.read = () => {
        judging.read = undefined;
        return Promise.reject(new Error("the rows could not be read"));
      };

      await write("collection", NOTES, ON_SIGNOFF);
      expect(workflowAttachedTo("collection", NOTES)).toBeUndefined();
      await write("collection", NOTES, { workflow: "review" });

      expect(workflowAttachedTo("collection", NOTES)?.workflow.slug).toBe(
        "review"
      );
    });

    it("control: writes an entity's own workflow that only it cannot use, which falls back", async () => {
      await bootWithPosts(dialect);
      await make("collection", NOTES);
      // Its publish permission is the one a workflow on notes would seed; it names none itself.
      await make("collection", `without-review-${NOTES}`);

      await write("collection", NOTES, ON_SIGNOFF);
      expect((await rowOf("collection", NOTES))?.workflow).toBe(signoff.slug);
      expect(workflowFallbackOf("collection", NOTES)).toMatchObject({
        workflow: signoff.slug,
        rule: "attachment",
      });

      await write("collection", NOTES, { workflow: "gone" });
      expect(workflowFallbackOf("collection", NOTES)).toMatchObject({
        workflow: "gone",
        reason: "missing",
      });
      expectPostsOnLegal();
    });

    it("control: judges a rename without the entity's own earlier self, which the new slug shares a permission with", async () => {
      await bootWithPosts(dialect);
      // On `legal`, notes seeds `approve-legal-rwk-notes`, and so does `legal-rwk-notes`: beside
      // notes, another entity of that slug on `legal` is refused.
      await make("collection", NOTES, { workflow: legal.slug });
      const renamedTo = `legal-${NOTES}`;
      expect(
        await outcomeOf(make("collection", renamedTo, { workflow: legal.slug }))
      ).not.toBe("written");

      // Asked of the check itself: it answers the workflows, not the rename's other steps.
      await expect(
        assertRowWriteTakesNoWorkflow(
          app().adapter as unknown as DrizzleAdapter,
          { kind: "collection", slug: NOTES, renamedTo, sent: {} }
        )
      ).resolves.toBeUndefined();
    });

    it("control: writes an update made while a registry cannot be read", async () => {
      await bootWithPosts(dialect);
      await make("collection", LEGAL_POSTS);
      const adapter = app().adapter as unknown as DrizzleAdapter;
      const read = adapter.executeQuery.bind(adapter);
      let unread = 0;
      const spy = vi
        .spyOn(adapter, "executeQuery")
        .mockImplementation(async (...args: Parameters<typeof read>) => {
          if (SINGLES_AS_JUDGED.test(args[0])) {
            unread += 1;
            throw new Error("the registry could not be read");
          }
          return read(...args);
        });
      try {
        await write("collection", LEGAL_POSTS, ON_SIGNOFF);
      } finally {
        spy.mockRestore();
      }
      expect(unread).toBeGreaterThan(0);
      expect((await rowOf("collection", LEGAL_POSTS))?.workflow).toBe(
        signoff.slug
      );
    });

    it("writes a recorded Single as `nextly migrate` and `migrate:down` write it, where its record gives it the drafts to take another entity's workflow", async () => {
      await bootWithPosts(dialect);
      await make("single", LEGAL_POSTS);
      await deployed(
        "single",
        LEGAL_POSTS,
        `workflow = '${signoff.slug}', versions = NULL`
      );
      await judgeAgain();
      expect(workflowFallbackOf("single", LEGAL_POSTS)).toMatchObject({
        rule: "drafts",
      });
      const judged = currentWorkflowJudgement();
      locked.labels.length = 0;

      // The one writer of a recorded Single, which both commands reach (`writeRegistryFromSource`).
      const outcome = await singles().writeRecordedSingle(
        {
          slug: LEGAL_POSTS,
          source: "ui",
          label: LEGAL_POSTS,
          fields: FIELDS as never,
          status: true,
          versions: WITH_DRAFTS,
        },
        { source: "ui", locked: false },
        { leavesUnsaid: true }
      );

      const row = await rowOf("single", LEGAL_POSTS);
      expect({ outcome, workflow: row?.workflow }).toEqual({
        outcome: "updated",
        workflow: signoff.slug,
      });
      expect(row?.versions).not.toBeNull();
      // Judged and followed by the run it belongs to, or by the next start.
      expect(workflowLocks()).toEqual([]);
      expect(currentWorkflowJudgement().registered).toBe(judged.registered);
      expect(currentWorkflowJudgement().fallbacks).toBe(judged.fallbacks);
    });
  }
);

// SQLite only: a second start on the same database takes the first one's adapter, and the order of
// a start's steps is the same on every dialect.
describe("a development start's own writes of the registry rows (sqlite)", () => {
  it.each(KINDS)(
    "stores the plugin fields merged onto a %s, on a site where it and a collection refuse each other's workflow",
    async kind => {
      await bootWithBothRefused("sqlite", kind);
      const adapter = app().adapter;
      const extend: PluginDefinition = {
        name: "@t/rwk-extend",
        version: "1.0.0",
        nextly: ">=0.0.0",
        contributes: {
          // A password field: the start's write changes what the `fields` rule reads of the row.
          extend: [
            {
              target: LEGAL_POSTS,
              fields: [{ name: "pin", type: "password" }],
            },
          ],
        },
      };

      clearServices();
      vi.unstubAllEnvs();
      locked.labels.length = 0;
      await boot("sqlite", { adapter, plugins: [extend] });

      const row = await rowOf(kind, LEGAL_POSTS);
      const fields = JSON.parse(String(row?.fields)) as { name?: string }[];
      expect(fields.map(field => field.name)).toContain("pin");
      expect(row?.workflow).toBe(signoff.slug);
      // Judged by the start itself, with the fields it stores.
      expect(workflowLocks()).toEqual([]);
      expect(workflowFallbackOf(kind, LEGAL_POSTS)).toMatchObject({
        rule: "fields",
      });
      expectPostsOnLegal();
    }
  );
});
