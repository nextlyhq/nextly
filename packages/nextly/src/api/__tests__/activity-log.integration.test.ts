/**
 * The Activity log's read, through its route, on every configured dialect.
 *
 * One fixture holds a row of every kind and every kind of actor, on both of
 * the log's records, at times the fixture states, ties included: a security
 * row and an activity row at one instant, and two activity rows at one
 * instant. What each row is filed under (its Type and its Source) is stated
 * beside it here by hand, not worked out by the code under test, so a filter
 * that drifted from the readings fails against the fixture's own words.
 *
 * - The list: both records together, newest first, ties broken the same way
 *   on every page, each row with its actor's words (a failed sign-in's
 *   included), what happened, its target, its Type and its time.
 * - Every filter on its own, a list of Types and Sources, three combined, an
 *   unknown value ignored, and the agent filter refused while AI is off.
 * - Who sees what through the route: the IP address an owner's alone, a row
 *   by id refused exactly as the list leaves it out, no permission no log.
 * - Paging: 1,200 rows walked while rows are being written, each found once;
 *   a page stopped by its work bound still moves on; a cursor is refused
 *   under other filters and for another reader.
 * - Reading records nothing: a person listing, getting and reading the log
 *   leaves both tables as they were.
 * - The filter choices: an agent's name seen only on other people's rows is
 *   never offered to a reader who may not read people.
 *
 * @module api/__tests__/activity-log.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, text } from "../../config";
import { getDialectTables } from "../../database/index";
import { POOL_WAIT_TIMEOUT_CODE } from "../../database/pool-wait-code";
import { forgetAILock, recordAILock } from "../../domains/ai/ai-switch";
import { presetHolder } from "../../domains/audit/__tests__/activity-log-viewers";
import {
  DEFAULT_AUTH_MAX_AGE_MS,
  resolveAuditRetentionConfig,
  setAuditRetention,
} from "../../domains/audit/retention-config";
import { SECURITY_KINDS } from "../../domains/audit/security-kinds";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";

import {
  at,
  emptyTheLog,
  get,
  insertActivity,
  insertSecurity,
  page,
  walk,
  type Item,
} from "./activity-log-requests";

const POSTS = "al_posts";
const RULES = "al_rules";
const HOME = "al-home";
/** Its read rule refuses everyone but an owner. */
const LOCKED = "al_locked";
/** Granted to the Admin preset alone. */
const ADMIN_ONLY = "al_admin_only";
/** Its read rule can be made unable to run. */
const FRAGILE = "al_fragile";
/** A Single the Editors read, and one whose read rule refuses everyone. */
const OPEN_SINGLE = "al-open-home";
const LOCKED_SINGLE = "al-locked-home";

/** Whether the fragile collection's read rule cannot run, as a pool wait does. */
const ruleFailure = vi.hoisted(() => ({ on: false }));
const fragileRead = (): boolean => {
  if (ruleFailure.on) {
    throw Object.assign(new Error("waited for a database connection"), {
      code: POOL_WAIT_TIMEOUT_CODE,
    });
  }
  return true;
};
const KEY_ID = "al-key-till-sync";
const ROLE_ID = "al-role-editor";
const SESSION_ONE = "0b1c2d3e-4f50-4617-8899-aabbccddee01";
const SESSION_TWO = "0b1c2d3e-4f50-4617-8899-aabbccddee02";
const SIGN_IN = {
  ipAddress: "203.0.113.7",
  userAgent: "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0",
};

let current: TestNextly | undefined;

afterEach(async () => {
  forgetAILock();
  ruleFailure.on = false;
  setAuditRetention(undefined);
  await current?.destroy();
  current = undefined;
});

interface People {
  owner: string;
  admin: string;
  /** An Editor given "View activity log". */
  editor: string;
  /** An Editor without it. */
  outsider: string;
}

async function boot(
  dialect: TestDialect
): Promise<
  People & { t: TestNextly; post: string; post2: string; hidden: string }
> {
  const opened = { presets: ["admin", "editor"] as ("admin" | "editor")[] };
  const t = await createTestNextly({
    dialect,
    seedPublic: true,
    collections: [
      defineCollection({
        slug: POSTS,
        grants: opened,
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: RULES,
        grants: opened,
        access: { read: () => ({ title: { equals: "open" } }) },
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: LOCKED,
        grants: opened,
        access: { read: () => false },
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: ADMIN_ONLY,
        grants: { presets: ["admin"] },
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: FRAGILE,
        grants: opened,
        access: { read: fragileRead },
        fields: [text({ name: "title" })],
      }),
    ],
    singles: [
      defineSingle({ slug: HOME, fields: [text({ name: "headline" })] }),
      defineSingle({ slug: OPEN_SINGLE, fields: [text({ name: "headline" })] }),
      defineSingle({
        slug: LOCKED_SINGLE,
        access: { read: () => false },
        fields: [text({ name: "headline" })],
      }),
    ],
  });
  current = t;
  const owner = await superAdminUser(t, "al-owner");
  const admin = await presetHolder(t, "admin");
  const editor = await presetHolder(t, "editor");
  // The log, and both Singles alike, so only the locked one's rule tells
  // them apart.
  await grantTo(t, editor, "read", [
    "activity-log",
    OPEN_SINGLE,
    LOCKED_SINGLE,
  ]);
  const outsider = await presetHolder(t, "editor");
  const create = async (collection: string, title: string) =>
    String((await t.nextly.create({ collection, data: { title } })).item.id);
  const post = await create(POSTS, "Gift cards are back");
  const post2 = await create(POSTS, "Spring menu");
  const hidden = await create(RULES, "hidden");
  const tables = getDialectTables(t.adapter.dialect);
  const now = new Date();
  await (
    t.adapter.getDrizzle() as unknown as {
      insert(table: unknown): { values(row: unknown): Promise<unknown> };
    }
  )
    .insert(tables.apiKeys)
    .values({
      id: KEY_ID,
      name: "Till sync",
      keyHash: randomUUID().replaceAll("-", "").padEnd(64, "0"),
      keyPrefix: "nx_live_al",
      tokenType: "full-access",
      userId: owner,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
  await emptyTheLog(t);
  return { t, owner, admin, editor, outsider, post, post2, hidden };
}

/** The display names the people of a case are given, apart from their ids. */
const NAMES = {
  owner: "Olivia Owner",
  admin: "Adam Admin",
  editor: "Edith Editor",
} as const;

/**
 * Gives the fixture's people display names that differ from their ids, so an
 * answer that gives an id where a name belongs, or the reverse, is told apart.
 */
async function nameThePeople(t: TestNextly, people: People): Promise<void> {
  for (const who of ["owner", "admin", "editor"] as const) {
    await t.adapter.update(
      "users",
      { name: NAMES[who] },
      { and: [{ column: "id", op: "=", value: people[who] }] }
    );
  }
}

/** What a fixture row is filed under, stated by hand. */
interface Expect {
  type: string;
  source: string;
}

/**
 * The fixture: every kind and actor, both records, at stated times. Seconds
 * count up to newer. `A3`/`A2` share an instant (activity ties, by id), and
 * `S1`/`A1` share one (the security row first).
 */
async function writeFixture(
  t: TestNextly,
  p: People & { post: string; post2: string }
): Promise<Map<string, Expect>> {
  const expected = new Map<string, Expect>();
  const activity = (
    label: string,
    seconds: number,
    e: Expect,
    row: Record<string, unknown>
  ) => {
    expected.set(label, e);
    return {
      id: `a-${label}`,
      createdAt: at(seconds),
      entryTitle: label,
      ...row,
    };
  };
  const security = (
    label: string,
    seconds: number,
    e: Expect,
    row: Record<string, unknown> & { kind: string }
  ) => {
    expected.set(label, e);
    return { id: `s-${label}`, createdAt: at(seconds), ...row };
  };
  await insertActivity(t, [
    activity(
      "post-saved",
      100,
      { type: "content", source: "people" },
      {
        actorType: "user",
        userId: p.owner,
        userName: p.owner,
        collection: POSTS,
        subjectKind: "collection",
        entryId: p.post,
        metadata: { changedFields: ["title"] },
      }
    ),
    // Two activity rows at one instant: the larger id first.
    activity(
      "post-created-by-key",
      90,
      { type: "content", source: "keys" },
      {
        id: "a-90-b",
        actorType: "apiKey",
        userId: KEY_ID,
        action: "create",
        collection: POSTS,
        subjectKind: "collection",
        entryId: p.post2,
      }
    ),
    activity(
      "post-published-by-agent",
      90,
      { type: "content", source: "agents" },
      {
        id: "a-90-a",
        actorType: "user",
        userId: p.admin,
        userName: p.admin,
        agentName: "Claude Code",
        agentSessionId: SESSION_ONE,
        door: "command",
        approvedVia: "phone",
        collection: POSTS,
        subjectKind: "collection",
        entryId: p.post,
        metadata: { published: true, changedFields: ["status"] },
      }
    ),
    activity(
      "home-saved",
      80,
      { type: "content", source: "people" },
      {
        actorType: "user",
        userId: p.owner,
        userName: p.owner,
        collection: HOME,
        subjectKind: "single",
        metadata: { changedFields: ["headline"] },
      }
    ),
    activity(
      "providers-changed",
      70,
      { type: "settings", source: "people" },
      {
        actorType: "user",
        userId: p.admin,
        userName: p.admin,
        collection: "email-providers",
        subjectKind: "settings",
        metadata: { changedFields: ["host"] },
      }
    ),
    activity(
      "release-renamed",
      60,
      { type: "content", source: "people" },
      {
        actorType: "user",
        userId: p.owner,
        userName: p.owner,
        collection: "content-releases",
        subjectKind: "settings",
      }
    ),
    activity(
      "address-search",
      50,
      { type: "data", source: "people" },
      {
        actorType: "user",
        userId: p.owner,
        userName: p.owner,
        action: "read",
        collection: "email-deliveries",
        subjectKind: "settings",
      }
    ),
    activity(
      "agent-read",
      40,
      { type: "agents", source: "agents" },
      {
        actorType: "user",
        userId: p.editor,
        userName: p.editor,
        agentName: "Cursor",
        agentSessionId: SESSION_TWO,
        door: "chat-app",
        action: "read",
        collection: POSTS,
        subjectKind: "collection",
      }
    ),
    activity(
      "automation-ran",
      35,
      { type: "settings", source: "automations" },
      {
        actorType: "automation",
        userId: p.admin,
        entryTitle: "Nightly import",
        collection: "settings",
        subjectKind: "settings",
      }
    ),
    activity(
      "release-published",
      30,
      { type: "content", source: "automations" },
      {
        actorType: "release",
        userId: p.owner,
        entryTitle: "Spring launch",
        collection: POSTS,
        subjectKind: "collection",
        entryId: p.post,
        metadata: { published: true, changedFields: ["status"] },
      }
    ),
    activity(
      "plugin-wrote",
      25,
      { type: "settings", source: "system" },
      {
        actorType: "plugin",
        userId: "acme-seo",
        collection: "settings",
        subjectKind: "settings",
      }
    ),
    activity(
      "deploy",
      20,
      { type: "data", source: "system" },
      {
        actorType: "system",
        userId: "system",
        deploymentHost: "Vercel build",
        deploymentCommit: "3f2a1c9aa0",
        action: "run",
        collection: "database",
        subjectKind: "media",
      }
    ),
    activity(
      "undeclared-area",
      15,
      { type: "data", source: "people" },
      {
        actorType: "user",
        userId: p.owner,
        userName: p.owner,
        collection: "al-not-declared",
        subjectKind: "settings",
      }
    ),
  ]);
  await insertSecurity(t, [
    security(
      "sign-in",
      100,
      { type: "security", source: "people" },
      {
        kind: "login-succeeded",
        actorKind: "staff",
        actorUserId: p.editor,
        targetUserId: p.editor,
        ...SIGN_IN,
      }
    ),
    security(
      "failed-sign-in",
      95,
      { type: "security", source: "people" },
      {
        kind: "login-failed",
        actorKind: "anonymous",
        targetUserId: p.editor,
        metadata: { reason: "invalid-credentials" },
        ...SIGN_IN,
      }
    ),
    security(
      "csrf",
      85,
      { type: "security", source: "system" },
      {
        kind: "csrf-failed",
        actorKind: "anonymous",
        metadata: { reason: "missing-token" },
      }
    ),
    security(
      "role-given",
      75,
      { type: "people", source: "people" },
      {
        kind: "role-assigned",
        actorKind: "staff",
        actorUserId: p.owner,
        targetUserId: p.editor,
        metadata: { roleId: ROLE_ID, role: "editor" },
      }
    ),
    security(
      "key-made",
      65,
      { type: "people", source: "people" },
      {
        kind: "api-key-created",
        actorKind: "staff",
        actorUserId: p.owner,
        metadata: { apiKeyId: KEY_ID, name: "Till sync" },
      }
    ),
    security(
      "role-taken-by-key",
      55,
      { type: "people", source: "keys" },
      {
        kind: "role-revoked",
        actorKind: "apiKey",
        actorUserId: p.owner,
        targetUserId: p.editor,
        metadata: { roleId: ROLE_ID, role: "editor", apiKeyId: KEY_ID },
      }
    ),
    security(
      "download",
      45,
      { type: "security", source: "people" },
      {
        kind: "file.downloaded",
        actorKind: "staff",
        actorUserId: p.admin,
        metadata: { collection: POSTS, id: p.post, delivery: "stream" },
      }
    ),
    security(
      "plugin-kind",
      10,
      { type: "data", source: "people" },
      {
        kind: "acme.thing-done",
        actorKind: "staff",
        actorUserId: p.owner,
        metadata: { count: 1 },
      }
    ),
    // A security row about a whole collection, naming it in its facts.
    security(
      "closure",
      5,
      { type: "people", source: "people" },
      {
        kind: "collection-super-admin-access-changed",
        actorKind: "staff",
        actorUserId: p.owner,
        metadata: { collection: POSTS, before: "open", after: "closed" },
      }
    ),
  ]);
  return expected;
}

/**
 * `count` rows naming the ruled collection's hidden entry, from `start`
 * seconds on: rows the Editor may not see.
 */
function hiddenRows(
  f: { owner: string; hidden: string },
  count: number,
  start: number
) {
  return Array.from({ length: count }, (_, i) => ({
    id: `rules-hidden-${String(start + i).padStart(5, "0")}`,
    createdAt: at(start + i),
    actorType: "user",
    userId: f.owner,
    collection: RULES,
    subjectKind: "collection",
    entryId: f.hidden,
  }));
}

/** The fixture label of an item, from the id the fixture gave its row. */
function labelOf(item: Item): string {
  const id = item.id.slice(item.id.indexOf(":") + 1);
  if (id === "a-90-b") return "post-created-by-key";
  if (id === "a-90-a") return "post-published-by-agent";
  return id.slice(2);
}

const labels = (items: Item[]) => items.map(labelOf);
const sorted = (values: Iterable<string>) => [...values].sort();

/** The labels of every page `userId` reads with `search`, sorted. */
async function seen(
  userId: string,
  search: Record<string, string> = {}
): Promise<string[]> {
  return sorted(labels((await walk(userId, search)).items));
}

/** The fixture labels whose stated filing passes `keep`. */
function where(
  expected: Map<string, Expect>,
  keep: (e: Expect) => boolean
): string[] {
  return sorted([...expected].filter(([, e]) => keep(e)).map(([l]) => l));
}

describe.each(getConfiguredTestDialects())(
  "the Activity log's read (%s)",
  dialect => {
    it("lists both records together, newest first, ties broken one way, each row worded", async () => {
      const f = await boot(dialect);
      const expected = await writeFixture(f.t, f);
      const read = await page(f.owner, { limit: "100" });
      expect(labels(read.items)).toEqual([
        "sign-in",
        "post-saved",
        "failed-sign-in",
        "post-created-by-key",
        "post-published-by-agent",
        "csrf",
        "home-saved",
        "role-given",
        "providers-changed",
        "key-made",
        "release-renamed",
        "role-taken-by-key",
        "address-search",
        "download",
        "agent-read",
        "automation-ran",
        "release-published",
        "plugin-wrote",
        "deploy",
        "undeclared-area",
        "plugin-kind",
        "closure",
      ]);
      expect(read.meta).toMatchObject({ hasNext: false, incomplete: false });
      const byLabel = new Map(read.items.map(item => [labelOf(item), item]));
      // Each row's Type and Source, as the fixture states them.
      for (const [label, e] of expected) {
        const item = byLabel.get(label);
        expect(item?.type.id, label).toBe(e.type);
        expect(item?.actor.source, label).toBe(e.source);
        expect(item?.at, label).toMatch(/^2026-11-20T/);
      }
      const words = (label: string) => byLabel.get(label)?.actor.words;
      // A failed sign-in is someone who never signed in, which only its kind
      // says; any other row naming nobody recorded no actor.
      expect(words("failed-sign-in")).toBe("Someone (not signed in)");
      expect(words("csrf")).toBe("Unknown (not recorded)");
      expect(words("post-saved")).toBe(f.owner);
      expect(words("post-published-by-agent")).toBe(
        `Claude Code, for ${f.admin}, approved on phone`
      );
      expect(words("post-created-by-key")).toBe("API key Till sync");
      expect(words("automation-ran")).toBe(`Nightly import, for ${f.admin}`);
      expect(words("release-published")).toBe("Release Spring launch");
      expect(words("plugin-wrote")).toBe("Plugin acme-seo");
      expect(words("deploy")).toBe("Deployment (Vercel build, commit 3f2a1c9)");
      expect(byLabel.get("post-published-by-agent")).toMatchObject({
        what: { action: "update", event: "published" },
        type: { id: "content", label: "Content" },
        target: { kind: "entry", slug: POSTS, id: f.post, exists: true },
      });
      expect(byLabel.get("role-given")).toMatchObject({
        what: { action: "role-assigned" },
        kind: { id: "role-assigned", label: "Role given" },
        target: { kind: "user", id: f.editor, label: f.editor, exists: true },
      });
      expect(byLabel.get("key-made")?.target).toMatchObject({
        kind: "key",
        id: KEY_ID,
        label: "Till sync",
      });
      expect(byLabel.get("providers-changed")).toMatchObject({
        target: { kind: "settings", slug: "email-providers" },
        changedFields: ["host"],
      });
      // An agent's read is filed under Agents and AI access; a person's
      // recorded read keeps its area's Type.
      expect(byLabel.get("agent-read")?.kind.id).toBe("agent-read");
      expect(byLabel.get("address-search")?.type.id).toBe("data");
      // An owner is given the IP address and browser.
      expect(byLabel.get("sign-in")).toMatchObject(SIGN_IN);
    });

    it("filters by each Type and each Source as the fixture files them, and by lists of them", async () => {
      const f = await boot(dialect);
      const expected = await writeFixture(f.t, f);
      for (const type of [
        "content",
        "settings",
        "people",
        "security",
        "agents",
        "data",
      ]) {
        expect(await seen(f.owner, { type }), type).toEqual(
          where(expected, e => e.type === type)
        );
      }
      for (const source of [
        "people",
        "agents",
        "keys",
        "automations",
        "system",
      ]) {
        expect(await seen(f.owner, { source }), source).toEqual(
          where(expected, e => e.source === source)
        );
      }
      // OR within a filter, AND across: the dashboard card's "View all".
      expect(
        await seen(f.owner, {
          type: "content,settings",
          source: "people,agents",
        })
      ).toEqual(
        where(
          expected,
          e =>
            ["content", "settings"].includes(e.type) &&
            ["people", "agents"].includes(e.source)
        )
      );
      // A value this version does not know is ignored.
      expect(await seen(f.owner, { type: "content,telepathy" })).toEqual(
        await seen(f.owner, { type: "content" })
      );
      expect(await seen(f.owner, { type: "telepathy" })).toEqual(
        sorted(expected.keys())
      );
    });

    it("filters by date, who, target, action and the agent filter, and by three at once", async () => {
      const f = await boot(dialect);
      await writeFixture(f.t, f);
      const o = (search: Record<string, string>) => seen(f.owner, search);
      expect(
        await o({ from: at(40).toISOString(), to: at(80).toISOString() })
      ).toEqual(
        sorted([
          "home-saved",
          "role-given",
          "providers-changed",
          "key-made",
          "release-renamed",
          "role-taken-by-key",
          "address-search",
          "download",
          "agent-read",
        ])
      );
      // A person's own rows and their agents', never an automation run for them.
      expect(await o({ who: `user:${f.admin}` })).toEqual(
        sorted(["post-published-by-agent", "providers-changed", "download"])
      );
      expect(await o({ who: `key:${KEY_ID}` })).toEqual(
        sorted(["post-created-by-key", "role-taken-by-key"])
      );
      expect(await o({ target: `entry:${POSTS}:${f.post}` })).toEqual(
        sorted([
          "post-saved",
          "post-published-by-agent",
          "release-published",
          "download",
        ])
      );
      expect(await o({ target: `collection:${POSTS}` })).toEqual(
        sorted([
          "post-saved",
          "post-created-by-key",
          "post-published-by-agent",
          "agent-read",
          "release-published",
          "download",
          // A row about the whole collection, naming it only in its facts.
          "closure",
        ])
      );
      expect(await o({ target: `single:${HOME}` })).toEqual(["home-saved"]);
      expect(await o({ target: "settings:email-providers" })).toEqual([
        "providers-changed",
      ]);
      expect(await o({ target: `user:${f.editor}` })).toEqual(
        sorted(["sign-in", "failed-sign-in", "role-given", "role-taken-by-key"])
      );
      expect(await o({ target: `role:${ROLE_ID}` })).toEqual(
        sorted(["role-given", "role-taken-by-key"])
      );
      expect(await o({ target: `key:${KEY_ID}` })).toEqual(["key-made"]);
      expect(await o({ action: "published" })).toEqual(
        sorted(["post-published-by-agent", "release-published"])
      );
      expect(await o({ action: "saved" })).toEqual(
        sorted(["post-saved", "home-saved"])
      );
      expect(await o({ action: "created" })).toEqual(["post-created-by-key"]);
      expect(await o({ action: "read" })).toEqual(
        sorted(["address-search", "agent-read"])
      );
      expect(await o({ action: "settings" })).toEqual(
        sorted([
          "providers-changed",
          "release-renamed",
          "automation-ran",
          "plugin-wrote",
          "undeclared-area",
        ])
      );
      expect(await o({ action: "login-failed" })).toEqual(["failed-sign-in"]);
      // An action no declaration knows is still applied, as the exact kind a
      // row records: a removed plugin's rows are found by it, and one no row
      // holds finds none, never every row.
      expect(await o({ action: "acme.thing-done" })).toEqual(["plugin-kind"]);
      expect(await o({ action: "acme.never-recorded" })).toEqual([]);
      expect(await o({ agent: "Cursor" })).toEqual(["agent-read"]);
      expect(await o({ agents: "only" })).toEqual(
        sorted(["post-published-by-agent", "agent-read"])
      );
      expect(await o({ for: f.admin })).toEqual(["post-published-by-agent"]);
      expect(await o({ door: "chat-app" })).toEqual(["agent-read"]);
      expect(await o({ session: SESSION_ONE.toUpperCase() })).toEqual([
        "post-published-by-agent",
      ]);
      // Three at once.
      expect(
        await o({
          type: "content",
          who: `user:${f.owner}`,
          action: "saved",
        })
      ).toEqual(sorted(["post-saved", "home-saved"]));
      expect(
        await o({
          source: "agents",
          target: `collection:${POSTS}`,
          from: at(85).toISOString(),
        })
      ).toEqual(["post-published-by-agent"]);
      // A value no row could hold is refused rather than answered.
      const malformed: Record<string, string>[] = [
        { from: "yesterday" },
        { door: "window" },
        { session: "not an id" },
        { limit: "0" },
        { limit: "101" },
      ];
      for (const search of malformed) {
        const response = await get(f.owner, ["activity-log"], search);
        expect(response.status, JSON.stringify(search)).toBe(400);
      }
      // A filter of a form the read cannot take is refused, naming it, and
      // never dropped: dropped, the read would answer every row the reader
      // may see, as though they had asked for them all.
      const unreadable: [string, string][] = [
        ["who", "user:"],
        ["who", "team:t1"],
        ["who", "u1"],
        ["target", "entry:posts"],
        ["target", "collection:"],
        ["target", "galaxy:g1"],
        ["action", ""],
      ];
      for (const [name, value] of unreadable) {
        const response = await get(f.owner, ["activity-log"], {
          [name]: value,
        });
        const label = `${name}=${value}`;
        expect(response.status, label).toBe(400);
        const body = (await response.json()) as {
          error: { data?: { errors?: { path: string }[] } };
        };
        expect(
          (body.error.data?.errors ?? []).map(error => error.path),
          label
        ).toEqual([name]);
      }
    });

    it("refuses the agent filter while AI is off, and still lists agents' rows under their Types", async () => {
      const f = await boot(dialect);
      await writeFixture(f.t, f);
      recordAILock({ environment: { NEXTLY_AI: "off" } });
      const agentFilters: Record<string, string>[] = [
        { source: "agents" },
        { source: "people,agents" },
        { agent: "Cursor" },
        { agents: "only" },
        { door: "command" },
        { session: SESSION_ONE },
        { for: f.admin },
      ];
      for (const search of agentFilters) {
        const response = await get(f.owner, ["activity-log"], search);
        expect(response.status, JSON.stringify(search)).toBe(400);
        expect(await response.text()).toMatch(/AI is turned off/);
      }
      expect(await seen(f.owner, { type: "content" })).toContain(
        "post-published-by-agent"
      );
      const choices = (await (
        await get(f.owner, ["activity-log", "filters"])
      ).json()) as Record<string, unknown> & {
        sources: { id: string }[];
      };
      expect(choices.sources.map(s => s.id)).not.toContain("agents");
      expect(choices).not.toHaveProperty("agents");
      expect(choices).not.toHaveProperty("doors");
    });

    it("offers an owner every declared security kind under its own label", async () => {
      const f = await boot(dialect);
      const choices = (await (
        await get(f.owner, ["activity-log", "filters"])
      ).json()) as { actions: { id: string; label: string }[] };
      // Read from the declarations, so a kind declared later is offered the
      // day it is declared, without a list here to keep up.
      for (const [kind, declared] of Object.entries(SECURITY_KINDS)) {
        expect(choices.actions, kind).toContainEqual({
          id: kind,
          label: declared.label,
        });
      }
    });

    it("shows each reader their rows through the route: IP addresses to owners, nothing without the permission", async () => {
      const f = await boot(dialect);
      await writeFixture(f.t, f);
      const admin = await page(f.admin, { limit: "100" });
      const adminLabels = labels(admin.items);
      // A row naming nobody and no document, and one nothing can judge, are
      // an owner's.
      expect(adminLabels).not.toContain("csrf");
      expect(adminLabels).not.toContain("undeclared-area");
      expect(adminLabels).toContain("sign-in");
      const signIn = admin.items.find(i => labelOf(i) === "sign-in");
      expect(signIn).not.toHaveProperty("ipAddress");
      expect(signIn).not.toHaveProperty("userAgent");
      // An Editor given the permission reads content, not people's rows.
      const editor = await seen(f.editor);
      expect(editor).toContain("post-saved");
      expect(editor).not.toContain("sign-in");
      expect(editor).not.toContain("role-given");
      // Without it, the log is refused as any missing permission is.
      const refused = await get(f.outsider, ["activity-log"]);
      expect(refused.status).toBe(403);
      expect((await get(f.outsider, ["activity-log", "filters"])).status).toBe(
        403
      );
      expect(
        (await get(f.outsider, ["activity-log", "security", "s-sign-in"]))
          .status
      ).toBe(403);
    });

    it("answers one row by id exactly when the list shows it", async () => {
      const f = await boot(dialect);
      await writeFixture(f.t, f);
      const ownerRow = await get(f.owner, [
        "activity-log",
        "security",
        "s-sign-in",
      ]);
      expect(ownerRow.status).toBe(200);
      expect(await ownerRow.json()).toMatchObject({
        id: "security:s-sign-in",
        ...SIGN_IN,
      });
      const adminRow = await get(f.admin, [
        "activity-log",
        "security",
        "s-sign-in",
      ]);
      expect(adminRow.status).toBe(200);
      expect(await adminRow.json()).not.toHaveProperty("ipAddress");
      for (const [record, id] of [
        ["security", "s-csrf"],
        ["activity", "a-undeclared-area"],
        ["activity", "a-no-such-row"],
        ["elsewhere", "s-sign-in"],
      ]) {
        const response = await get(f.admin, ["activity-log", record, id]);
        expect(response.status, `${record}/${id}`).toBe(404);
      }
    });

    it("records nothing when a person lists, gets and reads the log", async () => {
      const f = await boot(dialect);
      await writeFixture(f.t, f);
      const count = async () =>
        (await f.t.adapter.select("activity_log", {})).length +
        (await f.t.adapter.select("audit_log", {})).length;
      const before = await count();
      expect(
        (await get(f.editor, ["collections", POSTS, "entries"])).status
      ).toBe(200);
      expect(
        (await get(f.editor, ["collections", POSTS, "entries", f.post])).status
      ).toBe(200);
      await page(f.owner);
      await get(f.owner, ["activity-log", "filters"]);
      await get(f.owner, ["activity-log", "security", "s-sign-in"]);
      expect(await count()).toBe(before);
    });

    it("never offers a reader who may not read people an agent seen only on other people's rows", async () => {
      const f = await boot(dialect);
      await writeFixture(f.t, f);
      // Agents named only on rows of a collection whose read rule refuses
      // everyone but an owner: one acting for the admin, one for the Editor.
      // Neither row is shown to them, so neither name is offered to them.
      await insertActivity(f.t, [
        {
          createdAt: at(30),
          actorType: "user",
          userId: f.admin,
          agentName: "Locked Agent",
          action: "update",
          collection: LOCKED,
          subjectKind: "collection",
        },
        {
          createdAt: at(31),
          actorType: "user",
          userId: f.editor,
          agentName: "Editor's Locked Agent",
          action: "update",
          collection: LOCKED,
          subjectKind: "collection",
        },
      ]);
      type Choices = { agents?: string[]; targets: { collections: string[] } };
      const choicesOf = async (userId: string) =>
        (await (
          await get(userId, ["activity-log", "filters"])
        ).json()) as Choices;
      // The admin reads people, so every agent named on a row they are shown
      // is offered, and the one named only on the locked row is not.
      expect(sorted((await choicesOf(f.admin)).agents ?? [])).toEqual([
        "Claude Code",
        "Cursor",
      ]);
      // The Editor reads no one but themselves: Cursor acted for them;
      // Claude Code only ever acted for the admin.
      const editor = await choicesOf(f.editor);
      expect(editor.agents).toEqual(["Cursor"]);
      // An owner is shown every row, so is offered every agent.
      expect(sorted((await choicesOf(f.owner)).agents ?? [])).toEqual([
        "Claude Code",
        "Cursor",
        "Editor's Locked Agent",
        "Locked Agent",
      ]);
      expect(
        ((await choicesOf(f.admin)) as Choices & { incomplete: boolean })
          .incomplete
      ).toBe(false);

      // More agents' rows the admin may not see than one read takes: the
      // choices stop there, and say some may be missing.
      await insertActivity(
        f.t,
        Array.from({ length: 2_100 }, (_, i) => ({
          createdAt: at(40 + i),
          actorType: "user",
          userId: f.admin,
          agentName: "Locked Agent",
          action: "update",
          collection: LOCKED,
          subjectKind: "collection",
        }))
      );
      const capped = (await choicesOf(f.admin)) as Choices & {
        incomplete: boolean;
      };
      expect(capped.agents ?? []).not.toContain("Locked Agent");
      expect(capped.incomplete).toBe(true);
      expect(editor.targets.collections).toContain(POSTS);
    });

    it("offers only the collections and Singles the access decision lets the reader read", async () => {
      const f = await boot(dialect);
      type Choices = {
        targets: { collections: string[]; singles: string[] };
        incomplete: boolean;
      };
      const choicesOf = async (userId: string) =>
        (await (
          await get(userId, ["activity-log", "filters"])
        ).json()) as Choices;
      const editor = await choicesOf(f.editor);
      // What the Editor reads, a filtered read included, and nothing else:
      // not a collection whose rule refuses them, nor one they hold no grant
      // on, whatever the database's narrowing keeps for them.
      expect(editor.targets.collections).toEqual(
        expect.arrayContaining([POSTS, RULES, FRAGILE])
      );
      expect(editor.targets.collections).not.toContain(LOCKED);
      expect(editor.targets.collections).not.toContain(ADMIN_ONLY);
      // Singles alike: the one they may read, not the one its rule refuses.
      expect(editor.targets.singles).toContain(OPEN_SINGLE);
      expect(editor.targets.singles).not.toContain(LOCKED_SINGLE);
      expect(editor.incomplete).toBe(false);
      // The Admin holds the grant the Editor lacks.
      expect((await choicesOf(f.admin)).targets.collections).toContain(
        ADMIN_ONLY
      );
      // A collection whose check cannot run is not offered, and the answer
      // says some may be missing.
      ruleFailure.on = true;
      const failing = await choicesOf(f.editor);
      expect(failing.targets.collections).not.toContain(FRAGILE);
      expect(failing.targets.collections).toContain(POSTS);
      expect(failing.incomplete).toBe(true);
    });

    it("pages through 1,200 rows while rows are written, finding each exactly once", async () => {
      const f = await boot(dialect);
      // 600 rows on each record, three to a second, so most pages end
      // inside a tie, on both records at once.
      const rows = Array.from({ length: 600 }, (_, i) => Math.floor(i / 3));
      await insertActivity(
        f.t,
        rows.map((second, i) => ({
          id: `walk-a-${String(i).padStart(4, "0")}`,
          createdAt: at(second),
          collection: "email-providers",
          subjectKind: "settings",
          actorType: "user",
          userId: f.owner,
        }))
      );
      await insertSecurity(
        f.t,
        rows.map((second, i) => ({
          id: `walk-s-${String(i).padStart(4, "0")}`,
          createdAt: at(second),
          kind: "login-succeeded",
          actorKind: "staff",
          actorUserId: f.owner,
        }))
      );
      let written = 0;
      // Between pages, rows arrive on both records, newer than every row
      // walked: above the cursor, so neither repeated nor in the way.
      const write = async () => {
        written += 1;
        await insertActivity(f.t, [
          {
            id: `new-a-${written}`,
            createdAt: new Date(),
            collection: "email-providers",
            subjectKind: "settings",
          },
        ]);
        await insertSecurity(f.t, [
          {
            id: `new-s-${written}`,
            createdAt: new Date(),
            kind: "login-succeeded",
          },
        ]);
      };
      const walked = await walk(f.owner, { limit: "50" }, write);
      const ids = walked.items.map(item => item.id);
      expect(new Set(ids).size, "no row twice").toBe(ids.length);
      expect(ids).toHaveLength(1_200);
      expect(sorted(ids)).toEqual(
        sorted([
          ...rows.map(
            (_, i) => `activity:walk-a-${String(i).padStart(4, "0")}`
          ),
          ...rows.map(
            (_, i) => `security:walk-s-${String(i).padStart(4, "0")}`
          ),
        ])
      );
      expect(walked.pages).toBeGreaterThanOrEqual(24);
      expect(written).toBeGreaterThan(20);

      // A page's cursor opens for its own filters and reader alone.
      const first = await page(f.owner, { limit: "50" });
      const before = first.meta.nextBefore ?? "";
      expect(
        (await get(f.owner, ["activity-log"], { limit: "50", before })).status
      ).toBe(200);
      expect(
        (
          await get(f.owner, ["activity-log"], {
            limit: "50",
            before,
            type: "security",
          })
        ).status
      ).toBe(400);
      expect(
        (await get(f.admin, ["activity-log"], { limit: "50", before })).status
      ).toBe(400);
    });

    it("reads no more rows for a page than the bound, even when one record ends first", async () => {
      const f = await boot(dialect);
      await emptyTheLog(f.t);
      // A security record that ends after one short batch, of rows the
      // database keeps for the Editor (preview links in the ruled
      // collection) and its rule refuses, and more activity rows the Editor
      // may not see than one page reads.
      await insertSecurity(
        f.t,
        Array.from({ length: 50 }, (_, i) => ({
          kind: "preview-link-minted",
          createdAt: at(3_000 + i),
          actorKind: "staff",
          actorUserId: f.owner,
          metadata: {
            scope: "collection",
            collection: RULES,
            entryId: f.hidden,
            linkId: `pl-hidden-${i}`,
            generation: 1,
            expiresAt: "2026-12-31T00:00:00.000Z",
          },
        }))
      );
      await insertActivity(f.t, hiddenRows(f, 2_300, 1));
      let rowsRead = 0;
      const select = f.t.adapter.select.bind(f.t.adapter);
      const spy = vi
        .spyOn(f.t.adapter, "select")
        .mockImplementation(async (table, options) => {
          const rows = await select(table, options);
          if (table === "activity_log" || table === "audit_log") {
            rowsRead += rows.length;
          }
          return rows;
        });
      try {
        const first = await page(f.editor, { limit: "10" });
        expect(first.items).toEqual([]);
        expect(first.meta.hasNext).toBe(true);
      } finally {
        spy.mockRestore();
      }
      // The control: the page read up to the bound, so the count sees its
      // reads; and never past it.
      expect(rowsRead).toBeGreaterThan(1_800);
      expect(rowsRead).toBeLessThanOrEqual(2_000);
    });

    it("moves past a long run of rows its reader may not see, a bounded step at a time", async () => {
      const f = await boot(dialect);
      // The Editor reads the ruled collection, whose rule admits only the
      // entry titled "open": every row here names the hidden one but the
      // oldest, which names an open one. More hidden rows than one page reads.
      const open = String(
        (
          await f.t.nextly.create({
            collection: RULES,
            data: { title: "open" },
          })
        ).item.id
      );
      await emptyTheLog(f.t);
      await insertActivity(f.t, [
        {
          id: "rules-open",
          createdAt: at(0),
          actorType: "user",
          userId: f.owner,
          collection: RULES,
          subjectKind: "collection",
          entryId: open,
        },
        ...hiddenRows(f, 2_300, 1),
      ]);
      const first = await page(f.editor, { limit: "10" });
      // A page's worth of rows read, none of them shown: short, and more.
      expect(first.items).toEqual([]);
      expect(first.meta.hasNext).toBe(true);
      const walked = await walk(f.editor, { limit: "10" });
      expect(walked.items.map(item => item.id)).toEqual([
        "activity:rules-open",
      ]);
      expect(walked.pages).toBeGreaterThan(1);
    });

    it("words a plugin-defined person as their kind with a mark, never their id, and an erased one as erased", async () => {
      const f = await boot(dialect);
      await emptyTheLog(f.t);
      const row = (
        id: string,
        second: number,
        columns: Record<string, unknown>
      ) => ({
        id,
        kind: "shop.order-placed",
        createdAt: at(second),
        ...columns,
      });
      const customer = (principalId: string) => ({
        actorKind: "shop:customer",
        actorPrincipalKind: "shop:customer",
        actorPrincipalId: principalId,
      });
      await insertSecurity(f.t, [
        row("ana", 4, customer("ana@example.com")),
        row("ben", 3, customer("ben@example.com")),
        row("gone", 2, {
          ...customer("digest-of-an-erased-customer"),
          identityErasedAt: at(1),
        }),
        row("staff", 1, { actorKind: "staff", actorUserId: f.editor }),
      ]);
      const read = await page(f.owner, { limit: "10" });
      const words = new Map(
        read.items.map(item => [
          item.id.replace("security:", ""),
          item.actor.words,
        ])
      );
      expect(words.get("ana")).toMatch(/^Customer [0-9a-f]{6} \(shop\)$/);
      expect(words.get("ben")).toMatch(/^Customer [0-9a-f]{6} \(shop\)$/);
      // Two people of one kind are told apart, and neither's id is shown.
      expect(words.get("ana")).not.toBe(words.get("ben"));
      expect([...words.values()].join(" ")).not.toMatch(/example\.com/);
      expect(words.get("gone")).toBe("Deleted user");
      // A person's row is worded as before: by their name now.
      expect(words.get("staff")).not.toBe("Deleted user");
      expect(words.get("staff")).toBe(f.editor);
    });

    it("answers the same whatever the page's size and however many rows it may not see, under the bound", async () => {
      const f = await boot(dialect);
      await emptyTheLog(f.t);
      // Two stretches of rows the Editor may not see, ten and seven hundred,
      // both under what one page reads, and nothing they may see.
      await insertActivity(f.t, [
        ...hiddenRows(f, 10, 0),
        ...hiddenRows(f, 700, 1_000),
      ]);
      const stretch = (from: number, to: number) => ({
        from: at(from).toISOString(),
        to: at(to).toISOString(),
      });
      const answers = [];
      for (const window of [stretch(0, 999), stretch(1_000, 1_999)]) {
        for (const limit of ["1", "10", "100"]) {
          const read = await page(f.editor, { ...window, limit });
          answers.push({ items: read.items, hasNext: read.meta.hasNext });
        }
      }
      // A page of one reads as far as a page of a hundred, so neither the
      // page's size nor the number of hidden rows changes the answer.
      for (const answer of answers) {
        expect(answer).toEqual({ items: [], hasNext: false });
      }
    });

    it("names the person and the key a row is by, only where its words already name them", async () => {
      const f = await boot(dialect);
      await nameThePeople(f.t, f);
      const keysReader = await userWhoMay(f.t, "al-keys-reader", "read", [
        "activity-log",
        POSTS,
        "api-keys",
      ]);
      const onPost = {
        collection: POSTS,
        subjectKind: "collection",
        entryId: f.post,
      };
      await insertActivity(f.t, [
        {
          id: "by-editor",
          createdAt: at(9),
          actorType: "user",
          userId: f.editor,
          userName: NAMES.editor,
          ...onPost,
        },
        {
          id: "agent-for-admin",
          createdAt: at(8),
          actorType: "user",
          userId: f.admin,
          userName: NAMES.admin,
          agentName: "Claude Code",
          door: "command",
          ...onPost,
        },
        {
          id: "agent-through-key",
          createdAt: at(7),
          actorType: "apiKey",
          userId: KEY_ID,
          agentName: "Claude Code",
          door: "command",
          ...onPost,
        },
        {
          id: "by-key",
          createdAt: at(6),
          actorType: "apiKey",
          userId: KEY_ID,
          ...onPost,
        },
        {
          id: "by-deleted-person",
          createdAt: at(5),
          actorType: "user",
          userId: "al-no-such-person",
          ...onPost,
        },
      ]);
      const customer = (principalId: string) => ({
        kind: "shop.order-placed",
        actorKind: "shop:customer",
        actorPrincipalKind: "shop:customer",
        actorPrincipalId: principalId,
      });
      await insertSecurity(f.t, [
        { id: "customer", createdAt: at(4), ...customer("ana@example.com") },
        {
          id: "erased-customer",
          createdAt: at(3),
          ...customer("digest-of-an-erased-customer"),
          identityErasedAt: at(1),
        },
      ]);

      // Every reader: a person or key named is one the words already name.
      const byReader = new Map<string, Map<string, Item>>();
      for (const reader of [f.owner, f.admin, f.editor, keysReader]) {
        const read = await page(reader, { limit: "100" });
        const items = new Map(
          read.items.map(item => [item.id.replace(/^[a-z]+:/, ""), item])
        );
        byReader.set(reader, items);
        for (const item of read.items) {
          const actor = item.actor as Item["actor"] & {
            person?: { id: string | null; name: string };
            key?: { id: string; name: string | null; madeBy: string | null };
          };
          if (actor.person) {
            expect(actor.words, item.id).toContain(actor.person.name);
          }
          // A key the words do not name goes only to a reader of API key
          // changes, which the Editor is not.
          if (reader === f.editor && actor.key) {
            expect(actor.words, item.id).toContain(actor.key.name);
          }
        }
      }

      const owner = byReader.get(f.owner) as Map<string, Item>;
      const actorOf = (id: string) =>
        (owner.get(id) as Item).actor as Item["actor"] & {
          person?: { id: string | null; name: string };
        };
      expect(actorOf("by-editor")).toMatchObject({
        person: { id: f.editor, name: NAMES.editor },
      });
      expect(actorOf("by-editor")).not.toHaveProperty("key");
      // An agent's person is the one it acted for.
      expect(actorOf("agent-for-admin")).toMatchObject({
        person: { id: f.admin, name: NAMES.admin },
      });
      // Through a key, the key's maker, as the words name them.
      expect(actorOf("agent-through-key")).toMatchObject({
        person: { id: f.owner, name: NAMES.owner },
        key: { id: KEY_ID, name: "Till sync", madeBy: NAMES.owner },
      });
      // A key's own row names no person.
      expect(actorOf("by-key")).not.toHaveProperty("person");
      expect(actorOf("by-key")).toMatchObject({
        key: { id: KEY_ID, name: "Till sync" },
      });
      // A person whose account is gone is named by no one.
      expect(actorOf("by-deleted-person").words).toBe("Deleted user");
      expect(actorOf("by-deleted-person")).not.toHaveProperty("person");
      // A plugin-defined person by the words they are shown, never an id.
      expect(actorOf("customer").person).toEqual({
        id: null,
        name: actorOf("customer").words,
      });
      expect(actorOf("erased-customer").words).toBe("Deleted user");
      expect(actorOf("erased-customer")).not.toHaveProperty("person");
      // The Editor reads the agent's row through the key, without the key.
      const editorRow = byReader
        .get(f.editor)
        ?.get("agent-through-key") as Item;
      expect(editorRow.actor.words).toBe(actorOf("agent-through-key").words);
      expect(editorRow.actor).not.toHaveProperty("key");
      expect(
        (byReader.get(keysReader)?.get("agent-through-key") as Item).actor
      ).toMatchObject({ key: { id: KEY_ID, name: "Till sync" } });
    });

    it("says who made a key on its own row only to a reader who may read API key changes", async () => {
      const f = await boot(dialect);
      await nameThePeople(f.t, f);
      const keysReader = await userWhoMay(f.t, "al-keys-reader", "read", [
        "activity-log",
        POSTS,
        "api-keys",
      ]);
      await insertActivity(f.t, [
        {
          id: "by-key",
          createdAt: at(6),
          actorType: "apiKey",
          userId: KEY_ID,
          collection: POSTS,
          subjectKind: "collection",
          entryId: f.post,
        },
      ]);
      await insertSecurity(f.t, [
        {
          id: "key-made",
          kind: "api-key-created",
          createdAt: at(5),
          actorKind: "staff",
          actorUserId: f.owner,
          metadata: { apiKeyId: KEY_ID, name: "Till sync" },
        },
      ]);
      const keyRowOf = async (reader: string) => {
        const read = await page(reader, { limit: "100" });
        return {
          ids: read.items.map(item => item.id),
          actor: read.items.find(item => item.id === "activity:by-key")
            ?.actor as Item["actor"] & {
            key?: { id: string; name: string | null; madeBy: string | null };
          },
        };
      };
      const lister = await keyRowOf(keysReader);
      const editor = await keyRowOf(f.editor);
      const owner = await keyRowOf(f.owner);
      // The control: the same rule shows the key's change to the reader of
      // the API keys list and the owner, and not to the Editor.
      expect(lister.ids).toContain("security:key-made");
      expect(owner.ids).toContain("security:key-made");
      expect(editor.ids).not.toContain("security:key-made");
      // Both read the key's own row, worded alike.
      expect(editor.actor.words).toBe(lister.actor.words);
      expect(lister.actor.key).toEqual({
        id: KEY_ID,
        name: "Till sync",
        madeBy: NAMES.owner,
      });
      expect(owner.actor.key?.madeBy).toBe(NAMES.owner);
      expect(editor.actor.key).toEqual({
        id: KEY_ID,
        name: "Till sync",
        madeBy: null,
      });
    });

    it("says a deleted entry's target is gone, with no id or title, and a live one's is not", async () => {
      const f = await boot(dialect);
      const gone = String(
        (
          await f.t.nextly.create({
            collection: POSTS,
            data: { title: "Gone" },
          })
        ).item.id
      );
      await f.t.nextly.delete({ collection: POSTS, id: gone });
      await insertActivity(f.t, [
        {
          id: "gone-saved",
          createdAt: at(9),
          actorType: "user",
          userId: f.owner,
          collection: POSTS,
          subjectKind: "collection",
          entryId: gone,
          entryTitle: "Gone",
        },
        {
          id: "live-saved",
          createdAt: at(8),
          actorType: "user",
          userId: f.owner,
          collection: POSTS,
          subjectKind: "collection",
          entryId: f.post,
          entryTitle: "Gift cards are back",
        },
      ]);
      await insertSecurity(f.t, [
        {
          id: "gone-previewed",
          kind: "preview-link-minted",
          createdAt: at(7),
          actorKind: "staff",
          actorUserId: f.owner,
          metadata: {
            scope: "collection",
            collection: POSTS,
            entryId: gone,
            linkId: "pl-gone",
            generation: 1,
            expiresAt: "2026-12-31T00:00:00.000Z",
          },
        },
      ]);
      const goneTarget = { kind: "entry", slug: POSTS, exists: false };
      for (const reader of [f.owner, f.editor]) {
        const read = await page(reader, { limit: "100" });
        const targetOf = (id: string) =>
          read.items.find(item => item.id === id)?.target;
        expect(targetOf("activity:gone-saved"), reader).toEqual(goneTarget);
        expect(targetOf("activity:live-saved"), reader).toEqual({
          kind: "entry",
          slug: POSTS,
          id: f.post,
          label: "Gift cards are back",
          exists: true,
        });
      }
      // The owner is shown the deleted entry's preview link too, as gone.
      const owner = await page(f.owner, { limit: "100" });
      expect(
        owner.items.find(item => item.id === "security:gone-previewed")?.target
      ).toEqual(goneTarget);
    });

    it("offers the retention windows the site prunes with: its configured ones, else a reloaded one", async () => {
      const f = await boot(dialect);
      const retentionOf = async () =>
        (
          (await (await get(f.editor, ["activity-log", "filters"])).json()) as {
            retention: unknown;
          }
        ).retention;
      const DAY = 24 * 60 * 60 * 1000;
      // This test app configures no retention, so nothing is pruned: kept
      // forever, the agents' reads' built-in window aside.
      // Agents' reads are content activity, kept as long as it is: no pass
      // prunes them apart, so no window of their own is claimed.
      expect(await retentionOf()).toEqual({
        activityMaxAgeMs: false,
        securityMaxAgeMs: false,
        agentReadsMaxAgeMs: false,
      });
      // The windows the site was configured with, defaults included.
      const config = f.t.getService("config");
      config.auditRetention = resolveAuditRetentionConfig({
        activityMaxAgeMs: 30 * DAY,
      });
      expect(await retentionOf()).toEqual({
        activityMaxAgeMs: 30 * DAY,
        securityMaxAgeMs: DEFAULT_AUTH_MAX_AGE_MS,
        agentReadsMaxAgeMs: 30 * DAY,
      });
      // A configuration saved since boot is the one the passes prune with.
      setAuditRetention(
        resolveAuditRetentionConfig({
          activityMaxAgeMs: 365 * DAY,
          authMaxAgeMs: false,
        })
      );
      expect(await retentionOf()).toEqual({
        activityMaxAgeMs: 365 * DAY,
        securityMaxAgeMs: false,
        agentReadsMaxAgeMs: 365 * DAY,
      });
    });

    it("says the agent choices are incomplete when there are more agents than it offers", async () => {
      const f = await boot(dialect);
      const agentRows = (from: number, count: number) =>
        Array.from({ length: count }, (_, i) => ({
          createdAt: at(from + i),
          actorType: "user",
          userId: f.admin,
          agentName: `Agent ${String(from + i).padStart(4, "0")}`,
          collection: POSTS,
          subjectKind: "collection",
        }));
      type Choices = { agents?: string[]; incomplete: boolean };
      const choicesOf = async (userId: string) =>
        (await (
          await get(userId, ["activity-log", "filters"])
        ).json()) as Choices;
      // The control: as many agents as are offered, every one offered, and
      // the answer whole, to an owner and to a reader of people alike.
      await insertActivity(f.t, agentRows(0, 500));
      for (const reader of [f.owner, f.admin]) {
        const whole = await choicesOf(reader);
        expect(whole.agents, reader).toHaveLength(500);
        expect(whole.incomplete, reader).toBe(false);
      }
      // One more: still five hundred offered, and the answer says some are
      // missing.
      await insertActivity(f.t, agentRows(500, 1));
      for (const reader of [f.owner, f.admin]) {
        const cut = await choicesOf(reader);
        expect(cut.agents, reader).toHaveLength(500);
        expect(cut.incomplete, reader).toBe(true);
      }
    });

    it("says whether each row names who acted, by structure rather than words", async () => {
      const f = await boot(dialect);
      await insertActivity(f.t, [
        {
          id: "by-editor",
          createdAt: at(9),
          actorType: "user",
          userId: f.editor,
          userName: f.editor,
          collection: POSTS,
          subjectKind: "collection",
        },
        {
          id: "by-system",
          createdAt: at(8),
          actorType: "system",
          userId: "system",
          collection: POSTS,
          subjectKind: "collection",
        },
      ]);
      await insertSecurity(f.t, [
        {
          id: "failed-sign-in",
          kind: "login-failed",
          createdAt: at(7),
          actorKind: "anonymous",
        },
        { id: "unrecorded", kind: "csrf-failed", createdAt: at(6) },
      ]);
      const read = await page(f.owner, { limit: "100" });
      const actorOf = (id: string) =>
        read.items.find(item => item.id === id)?.actor as Item["actor"] & {
          variant?: string;
        };
      expect(actorOf("activity:by-editor")).toMatchObject({
        kind: "person",
        variant: "named",
      });
      expect(actorOf("activity:by-system")).toMatchObject({
        kind: "system",
        variant: "named",
      });
      expect(actorOf("security:failed-sign-in")).toMatchObject({
        kind: "person",
        variant: "anonymous",
      });
      expect(actorOf("security:unrecorded")).toMatchObject({
        kind: "system",
        variant: "unrecorded",
      });
    });

    it("offers a reader without the settings permission the site's time zone, or none where none is set", async () => {
      const f = await boot(dialect);
      const timezoneOf = async () =>
        (
          (await (await get(f.editor, ["activity-log", "filters"])).json()) as {
            timezone: unknown;
          }
        ).timezone;
      // The control: the Editor may not read the settings.
      expect(
        (await get(f.editor, ["general-settings"])).status
      ).toBeGreaterThanOrEqual(400);
      // None set: none, so days group in the reader's own zone.
      expect(await timezoneOf()).toBeNull();
      await f.t
        .getService("generalSettingsService")
        .updateSettings({ timezone: "Asia/Karachi" });
      expect(await timezoneOf()).toBe("Asia/Karachi");
    });

    it("narrows the Editor to a colleague's rows they could already see, and no others", async () => {
      const f = await boot(dialect);
      // The Admin acted on a collection the Editor reads, and on one whose
      // rule refuses the Editor; the owner acted on the first.
      await insertActivity(f.t, [
        {
          id: "a-admin-post",
          createdAt: at(9),
          actorType: "user",
          userId: f.admin,
          collection: POSTS,
          subjectKind: "collection",
        },
        {
          id: "a-admin-locked",
          createdAt: at(8),
          actorType: "user",
          userId: f.admin,
          collection: LOCKED,
          subjectKind: "collection",
        },
        {
          id: "a-owner-post",
          createdAt: at(7),
          actorType: "user",
          userId: f.owner,
          collection: POSTS,
          subjectKind: "collection",
        },
      ]);
      const seenAll = await seen(f.editor);
      // The control: the Editor sees the colleagues' rows on posts, and not
      // the Admin's on the locked collection.
      expect(seenAll).toEqual(
        expect.arrayContaining(["admin-post", "owner-post"])
      );
      expect(seenAll).not.toContain("admin-locked");
      // By the Admin's id, as an item gives it: only the Admin's rows the
      // Editor could already see.
      const byAdmin = await seen(f.editor, { who: `user:${f.admin}` });
      expect(byAdmin).toEqual(["admin-post"]);
      for (const label of byAdmin) expect(seenAll).toContain(label);
    });

    it("shows an entry's row, a Single's row and an agent's read only the facts their kinds declare", async () => {
      const f = await boot(dialect);
      // Raw rows, each with a key its kind does not declare beside ones it
      // does, as a row written around the projection would hold them.
      const planted = { planted: "a value nobody reviewed" };
      // A Single's row names its document, as its writer records it.
      const single = await f.t.nextly.updateSingle({
        slug: OPEN_SINGLE,
        data: { headline: "Open on Sunday", _overwrite: true },
      });
      await insertActivity(f.t, [
        {
          id: "entry-saved",
          createdAt: at(9),
          actorType: "user",
          userId: f.owner,
          collection: POSTS,
          subjectKind: "collection",
          entryId: f.post,
          metadata: { published: true, changedFields: ["title"], ...planted },
        },
        {
          id: "single-saved",
          createdAt: at(8),
          actorType: "user",
          userId: f.owner,
          collection: OPEN_SINGLE,
          subjectKind: "single",
          entryId: String(single.item.id),
          metadata: { locales: ["en"], ...planted },
        },
        {
          id: "agent-read",
          createdAt: at(7),
          actorType: "user",
          userId: f.owner,
          action: "read",
          agentName: "Cursor",
          door: "command",
          collection: POSTS,
          subjectKind: "collection",
          entryId: f.post,
          metadata: { shared: true, ...planted },
        },
      ]);
      const read = await page(f.owner, { limit: "100" });
      const factsOf = (id: string) =>
        read.items.find(item => item.id === `activity:${id}`)?.facts;
      // The control: the agent's read is one, filed under its own kind.
      expect(
        read.items.find(item => item.id === "activity:agent-read")?.kind.id
      ).toBe("agent-read");
      expect(factsOf("entry-saved")).toEqual({ published: true });
      expect(factsOf("single-saved")).toEqual({ locales: ["en"] });
      expect(factsOf("agent-read")).toEqual({ shared: true });
      expect(JSON.stringify(read.items)).not.toContain("a value nobody");
    });
  }
);
