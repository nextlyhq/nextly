/**
 * `GET /api/usage-data/notice` and `POST /api/usage-data/notice/dismiss`,
 * through the REST catch-all, as real people with real roles, an API key and
 * an agent pass.
 *
 * - Nothing is owed while the site sends nothing: with this release's own
 *   gate, no one is told, whatever the catalog's version.
 * - With a version in force, each person who may change general settings is
 *   owed it once: one person's dismissal leaves another still owed it, and a
 *   higher version is owed again to everyone.
 * - A person who may only read settings is never owed it and can't dismiss
 *   it; an API key holding those permissions, a super-admin's full-access key
 *   and an agent pass are each refused; a dismissal from another site's page
 *   is refused before anything is stored.
 * - Nothing is owed while the switch is off or locked.
 * - Each notice path takes one verb; any other tail is an unknown route.
 * - A site first started with no administrator under a version is not told
 *   that version is new; a site whose administrator existed first is.
 * - Two people dismissing at once both keep their dismissal, and one person
 *   dismissing twice at once is one dismissal, never a server error.
 *
 * Which version is in force is set per case by mocking the one module that
 * answers it; the case for this release's own gate runs the module unmocked.
 * Every refusal is also checked against the stored marks, so a refusal that
 * came after the write would fail here rather than pass on its status.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { SITE_NOTICE_VERSION } from "@nextlyhq/telemetry";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import type {
  ApiKeyService,
  ApiKeyTokenType,
} from "../../domains/auth/services/api-key-service";
import { MetaService } from "../../domains/meta/services/meta-service";
import { recordUsageIdentity } from "../../domains/usage-data/at-start";
import { USAGE_META_KEYS } from "../../domains/usage-data/keys";
import { noticeSeenKey } from "../../domains/usage-data/notice";
import { seedAllPermissions } from "../../init/seed-permissions";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { ServiceContainer } from "../../services/index";
import { _resetEnvCache } from "../../shared/lib/env";
import { consoleLogger } from "../../shared/types";

/**
 * The site notice version in force, as each case sets it: a number, or
 * `"release"` for this release's own answer.
 */
const inForce = vi.hoisted(() => ({ version: 1 as number | "release" }));

vi.mock("../../domains/usage-data/notice-version", async importOriginal => {
  const real =
    await importOriginal<
      typeof import("../../domains/usage-data/notice-version")
    >();
  return {
    ...real,
    siteNoticeVersionInForce: async () =>
      inForce.version === "release"
        ? real.siteNoticeVersionInForce()
        : inForce.version,
  };
});

const ORIGIN = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";

type Headers = Record<string, string>;

interface Answer {
  status: number;
  text: string;
  body: Record<string, unknown>;
}

/** One request through the REST catch-all, to `/api/usage-data/<tail>`. */
async function rest(
  method: "GET" | "POST" | "PUT",
  tail: string[],
  headers: Headers,
  body?: unknown,
  origin: string = ORIGIN
): Promise<Answer> {
  const params = ["usage-data", ...tail];
  const req = new Request(`${ORIGIN}/api/${params.join("/")}`, {
    method,
    headers: {
      origin,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined
      ? { body: typeof body === "string" ? body : JSON.stringify(body) }
      : {}),
  });
  const res = await createDynamicHandlers()[method](req, {
    params: Promise.resolve({ params }),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // Not JSON: the status says enough.
  }
  return { status: res.status, text, body: parsed };
}

const readNotice = (headers: Headers) => rest("GET", ["notice"], headers);
const dismiss = (headers: Headers, body: unknown = { version: 1 }) =>
  rest("POST", ["notice", "dismiss"], headers, body);

/** The version a read says is owed, or `null`. */
async function owed(headers: Headers): Promise<unknown> {
  const answer = await readNotice(headers);
  expect(answer.status, answer.text).toBe(200);
  return answer.body.version;
}

const errorOf = (answer: Answer) =>
  (answer.body.error ?? {}) as { code?: string; message?: string };

/** A person with a role of their own holding `slugs`, signed in. */
interface Person {
  headers: Headers;
  id: string;
  roleId: string;
}

/** Makes people, keys and passes on one test site. */
function peopleOn(t: TestNextly) {
  const services = new ServiceContainer(t.adapter);

  async function permissionIds(slugs: string[]): Promise<string[]> {
    const ids: string[] = [];
    for (let page = 1; ; page++) {
      const found = await t.nextly.permissions.find({ limit: 100, page });
      ids.push(
        ...found.items
          .filter(p => slugs.includes(p.slug))
          .map(p => String(p.id))
      );
      if (!found.meta.hasNext) break;
    }
    expect(ids).toHaveLength(slugs.length);
    return ids;
  }

  const claimsFor = (id: string, name: string, roleId: string) =>
    buildClaims({
      userId: id,
      email: `${name}@usage-notice.test`,
      name,
      image: null,
      roleIds: [roleId],
      sessionEpoch: 0,
    });

  return {
    async user(name: string): Promise<string> {
      const made = await t.nextly.users.create({
        email: `${name}@usage-notice.test`,
        password: "Password123!",
        data: { name, isActive: true },
      });
      return String((made.item as { id: string | number }).id);
    },
    async person(name: string, slugs: string[]): Promise<Person> {
      const role = await t.nextly.roles.create({
        data: { name, slug: name, permissionIds: await permissionIds(slugs) },
      });
      const roleId = String(role.item.id);
      const id = await this.user(name);
      await services.userRoles.assignRoleToUser(id, roleId);
      const token = await signAccessToken(
        await claimsFor(id, name, roleId),
        SECRET
      );
      return { headers: { cookie: `nextly_session=${token}` }, id, roleId };
    },
    async key(
      userId: string,
      tokenType: ApiKeyTokenType,
      roleId?: string
    ): Promise<string> {
      const keys = t.getService("apiKeyService") as unknown as ApiKeyService;
      const { key } = await keys.createApiKey(userId, {
        name: `${tokenType} key`,
        tokenType,
        ...(roleId ? { roleId } : {}),
        expiresIn: "unlimited",
      });
      return key;
    },
    async agentPass(of: Person, name: string): Promise<string> {
      return signAccessToken(
        await claimsFor(of.id, name, of.roleId),
        SECRET,
        900,
        "agentPass"
      );
    },
  };
}

const UPDATE = ["read-settings", "update-settings"];

for (const dialect of getConfiguredTestDialects()) {
  describe(`/api/usage-data/notice — ${dialect}`, () => {
    let t: TestNextly;
    let meta: MetaService;
    /** Two people who may change general settings. */
    let a: Person;
    let b: Person;
    /** May read general settings, not change them. */
    let reader: Person;
    /** A role-based key whose role reads and changes settings. */
    let settingsKey: string;
    /** The super-admin's full-access key. */
    let superAdminKey: string;
    /** An agent pass minted for `a`. */
    let agentPass: string;

    /** Every person's stored mark, by key. */
    async function marks(): Promise<Record<string, unknown>> {
      const rows = await meta.entriesWithPrefix(
        USAGE_META_KEYS.noticeSeenPrefix
      );
      return Object.fromEntries(rows.map(row => [row.key, row.value]));
    }

    beforeAll(async () => {
      t = await createTestNextly({ dialect });
      await seedAllPermissions();
      const people = peopleOn(t);
      // The first user an install makes is its super-admin.
      const rootId = await people.user("un-root");
      a = await people.person("un-a", UPDATE);
      b = await people.person("un-b", UPDATE);
      reader = await people.person("un-reader", ["read-settings"]);
      settingsKey = await people.key(a.id, "role-based", a.roleId);
      superAdminKey = await people.key(rootId, "full-access");
      agentPass = await people.agentPass(a, "un-a");
      meta = new MetaService(t.adapter, consoleLogger);
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
    });

    // The read follows the switch's lock, which the server's environment
    // sets: each case starts unlocked, with version 1 in force and no
    // marks, and sets what it needs.
    beforeEach(async () => {
      vi.stubEnv("NEXTLY_TELEMETRY_DISABLED", "");
      vi.stubEnv("DO_NOT_TRACK", "");
      vi.stubEnv("NEXTLY_USAGE_DATA_START", "");
      _resetEnvCache();
      inForce.version = 1;
      for (const key of Object.keys(await marks())) await meta.delete(key);
      await meta.delete(USAGE_META_KEYS.noticeBaseline);
      await meta.delete(USAGE_META_KEYS.enabled);
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      _resetEnvCache();
    });

    it("owes each person this release's version, as this release sends a site's usage data", async () => {
      inForce.version = "release";
      expect(await owed(a.headers)).toBe(SITE_NOTICE_VERSION);
      expect(await owed(b.headers)).toBe(SITE_NOTICE_VERSION);
    });

    it("owes no one anything while no version is in force", async () => {
      inForce.version = 0;
      expect(await owed(a.headers)).toBeNull();
      expect(await owed(b.headers)).toBeNull();
      // A dismissal of a version not in force is refused and stores nothing.
      expect((await dismiss(a.headers)).status).toBe(400);
      expect(await marks()).toEqual({});
    });

    it("is owed once per person: one person's dismissal leaves the other still owed it", async () => {
      expect(await owed(a.headers)).toBe(1);
      expect(await owed(b.headers)).toBe(1);

      const answer = await dismiss(a.headers);
      expect(answer.status, answer.text).toBe(200);
      expect(answer.body).toEqual({
        message: "Usage data notice dismissed.",
        item: { version: null },
      });

      expect(await owed(a.headers)).toBeNull();
      expect(await owed(b.headers)).toBe(1);
      expect(await marks()).toEqual({ [noticeSeenKey(a.id)]: 1 });
    });

    it("is owed again to everyone when a higher version is in force", async () => {
      expect((await dismiss(a.headers)).status).toBe(200);
      expect((await dismiss(b.headers)).status).toBe(200);
      expect(await owed(a.headers)).toBeNull();

      inForce.version = 2;
      expect(await owed(a.headers)).toBe(2);
      expect(await owed(b.headers)).toBe(2);
      expect((await dismiss(a.headers, { version: 2 })).status).toBe(200);
      expect(await owed(a.headers)).toBeNull();
      expect(await owed(b.headers)).toBe(2);
    });

    it("answers a repeated dismissal the same, keeping one mark", async () => {
      const first = await dismiss(a.headers);
      const again = await dismiss(a.headers);
      expect(again.status).toBe(200);
      expect(again.body).toEqual(first.body);
      expect(await marks()).toEqual({ [noticeSeenKey(a.id)]: 1 });
    });

    it("keeps a higher dismissal over a later, lower one", async () => {
      inForce.version = 2;
      expect((await dismiss(a.headers, { version: 2 })).status).toBe(200);
      const lower = await dismiss(a.headers, { version: 1 });
      expect(lower.status).toBe(200);
      expect(lower.body.item).toEqual({ version: null });
      expect(await marks()).toEqual({ [noticeSeenKey(a.id)]: 2 });
    });

    it("is never owed to a person who may only read settings, who can't dismiss it either", async () => {
      // The control: the version is owed to someone who may change settings.
      expect(await owed(a.headers)).toBe(1);
      expect((await readNotice(reader.headers)).status).toBe(403);
      expect((await dismiss(reader.headers)).status).toBe(403);
      expect(await marks()).toEqual({});
    });

    it("refuses a caller with no session", async () => {
      expect((await readNotice({})).status).toBe(401);
      expect((await dismiss({})).status).toBe(401);
      expect(await marks()).toEqual({});
    });

    it.each([
      [
        "an API key holding read-settings and update-settings",
        () => settingsKey,
      ],
      ["a super-admin's full-access key", () => superAdminKey],
    ])("refuses %s, reading or dismissing", async (_name, key) => {
      const headers = { authorization: `Bearer ${key()}` };
      const read = await readNotice(headers);
      expect(read.status).toBe(403);
      expect(errorOf(read).message).toBe(
        "Only a signed-in person can manage usage data."
      );
      const change = await dismiss(headers);
      expect(change.status).toBe(403);
      expect(errorOf(change).message).toBe(
        "Only a signed-in person can manage usage data."
      );
      expect(await marks()).toEqual({});
    });

    it.each([
      ["as a bearer token", () => ({ authorization: `Bearer ${agentPass}` })],
      [
        "as the session cookie",
        () => ({ cookie: `nextly_session=${agentPass}` }),
      ],
    ])("refuses an agent pass %s", async (_name, headers) => {
      expect((await readNotice(headers())).status).toBe(401);
      expect((await dismiss(headers())).status).toBe(401);
      expect(await marks()).toEqual({});
    });

    it("refuses a dismissal from another site's page before anything is stored", async () => {
      const answer = await rest(
        "POST",
        ["notice", "dismiss"],
        a.headers,
        { version: 1 },
        "https://elsewhere.example"
      );
      expect(answer.status).toBe(403);
      expect(errorOf(answer).code).toBe("CSRF_FAILED");
      expect(await marks()).toEqual({});
      expect(await owed(a.headers)).toBe(1);
    });

    it.each([
      ["a version not yet in force", { version: 2 }],
      ["version 0", { version: 0 }],
      ["a version as text", { version: "1" }],
      ["a field it does not take", { version: 1, userId: "someone" }],
      ["no field", {}],
      ["text that is not JSON", "{"],
    ])("refuses %s, and nothing is stored", async (_name, body) => {
      const answer = await dismiss(a.headers, body);
      expect(answer.status).toBe(400);
      expect(await marks()).toEqual({});
    });

    it("is owed to no one while the switch is off, and again once it is back on", async () => {
      // Turned off as Settings turns it off, through the switch's own route.
      const patched = await createDynamicHandlers().PATCH(
        new Request(`${ORIGIN}/api/usage-data`, {
          method: "PATCH",
          headers: {
            origin: ORIGIN,
            "content-type": "application/json",
            ...a.headers,
          },
          body: JSON.stringify({ enabled: false }),
        }),
        { params: Promise.resolve({ params: ["usage-data"] }) }
      );
      expect(patched.status).toBe(200);
      expect(await owed(a.headers)).toBeNull();
      expect(await owed(b.headers)).toBeNull();
      await meta.delete(USAGE_META_KEYS.enabled);
      expect(await owed(a.headers)).toBe(1);
    });

    it.each(["NEXTLY_TELEMETRY_DISABLED", "DO_NOT_TRACK"])(
      "is owed to no one while %s locks the switch",
      async variable => {
        vi.stubEnv(variable, "1");
        expect(await owed(a.headers)).toBeNull();
      }
    );

    it("keeps both of two people's dismissals sent at once, and one person's two as one", async () => {
      // Several rounds, since which way a race falls varies.
      for (let round = 0; round < 6; round++) {
        for (const key of Object.keys(await marks())) await meta.delete(key);
        const both = await Promise.all([
          dismiss(a.headers),
          dismiss(b.headers),
        ]);
        expect(
          both.map(answer => answer.status),
          `round ${round}: ${both.map(answer => answer.text).join(" | ")}`
        ).toEqual([200, 200]);
        expect(await marks(), `round ${round}`).toEqual({
          [noticeSeenKey(a.id)]: 1,
          [noticeSeenKey(b.id)]: 1,
        });

        await meta.delete(noticeSeenKey(a.id));
        const twice = await Promise.all([
          dismiss(a.headers),
          dismiss(a.headers),
        ]);
        expect(
          twice.map(answer => answer.status),
          `round ${round}: ${twice.map(answer => answer.text).join(" | ")}`
        ).toEqual([200, 200]);
        expect(await marks(), `round ${round}`).toEqual({
          [noticeSeenKey(a.id)]: 1,
          [noticeSeenKey(b.id)]: 1,
        });
      }
    });

    it("answers a verb a notice route does not serve as not allowed, and another tail as an unknown route", async () => {
      expect((await rest("PUT", ["notice"], a.headers)).status).toBe(405);
      expect((await rest("GET", ["notice", "dismiss"], a.headers)).status).toBe(
        405
      );
      // The router's answer for a path it serves nothing at.
      const other = await rest("POST", ["notice", "other"], a.headers, {
        version: 1,
      });
      expect(other.status).toBe(400);
      expect(other.text).toContain("Invalid REST route format");
      expect(await marks()).toEqual({});
    });
  });

  describe(`the usage data notice on a site first started on the release — ${dialect}`, () => {
    let t: TestNextly;
    let meta: MetaService;

    beforeAll(async () => {
      t = await createTestNextly({ dialect });
      await seedAllPermissions();
      meta = new MetaService(t.adapter, consoleLogger);
    }, 180_000);

    afterAll(async () => {
      inForce.version = 1;
      await t?.destroy();
    });

    beforeEach(() => {
      vi.stubEnv("NEXTLY_TELEMETRY_DISABLED", "");
      vi.stubEnv("DO_NOT_TRACK", "");
      _resetEnvCache();
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      _resetEnvCache();
    });

    it("tells a site's people nothing of the version it was first started under, and the next one again; a site whose administrator came first is told", async () => {
      // A site never started: no site ID, no baseline, and no administrator.
      await meta.delete(USAGE_META_KEYS.siteId);
      await meta.delete(USAGE_META_KEYS.noticeBaseline);
      inForce.version = 1;

      await recordUsageIdentity(meta, {});
      const baseline = await meta.getEntry(USAGE_META_KEYS.noticeBaseline);
      expect(baseline).toEqual({ present: true, value: 1 });

      // Its first administrator, then a person who may change settings.
      const people = peopleOn(t);
      await people.user("unb-root");
      const updater = await people.person("unb-updater", UPDATE);
      expect(await owed(updater.headers)).toBeNull();

      // A later release that sends more is news to them.
      inForce.version = 2;
      expect(await owed(updater.headers)).toBe(2);

      // A later start keeps the baseline it found.
      await recordUsageIdentity(meta, {});
      expect(await meta.getEntry(USAGE_META_KEYS.noticeBaseline)).toEqual({
        present: true,
        value: 1,
      });

      // The control: the same first start on a site whose administrator
      // already exists (an existing site upgrading) keeps no baseline, so
      // its people are told.
      await meta.delete(USAGE_META_KEYS.siteId);
      await meta.delete(USAGE_META_KEYS.noticeBaseline);
      inForce.version = 1;
      await recordUsageIdentity(meta, {});
      expect((await meta.getEntry(USAGE_META_KEYS.siteId)).present).toBe(true);
      expect(
        (await meta.getEntry(USAGE_META_KEYS.noticeBaseline)).present
      ).toBe(false);
      expect(await owed(updater.headers)).toBe(1);
    }, 120_000);
  });
}
