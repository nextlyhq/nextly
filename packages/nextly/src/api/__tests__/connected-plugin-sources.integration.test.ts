/**
 * A plugin's connections on `/api/ai-access/connected`, through the REST
 * catch-all: listed beside core's own and revoked with them.
 *
 * - The plugin is asked with its own context and told whose: one person's for
 *   an editor, everybody's for an owner. It decides nothing about access.
 * - A row of another person, or an error, shows the plugin's part of the list
 *   as not loaded; core's own part is listed and revoked all the same, and
 *   "revoke all" names what it could not end.
 * - Core records each end with who did it and whose it was. An end whose row
 *   cannot be written stays an end, and the log says which ones they were.
 * - A plugin that is turned off has no part of the list, and neither has one
 *   whose connections come in a part the app doesn't list it for.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { signedIn } from "../../auth/cli-credentials/__tests__/memory-store";
import { createCliCredentialService } from "../../auth/cli-credentials/service";
import { cliCredentialStore } from "../../auth/cli-credentials/store";
import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import { defineCollection, text } from "../../config";
import { seedRolePresets } from "../../database/seeders/role-presets";
import type { PluginConnectionSource } from "../../domains/connected/plugin-sources";
import type { SourceRow } from "../../domains/connected/source";
import { seedAllPermissions } from "../../init/seed-permissions";
import { describeEachDialect } from "../../plugins/__tests__/helpers/dialect-matrix";
import * as observability from "../../observability/logger";
import { definePlugin } from "../../plugins/plugin-context";
import { createTestNextly, type TestNextly } from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { CLI_CREDENTIALS_TABLE } from "../../schemas/cli-credentials";
import { SUPER_ADMIN_SLUG } from "../../services/access/super-admin";
import { ServiceContainer } from "../../services/index";
import { consoleLogger } from "../../shared/types";

const ORIGIN = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";
const APPS = "@acme/apps:connections";
const LIST = "ai-access/connected";

type Json = Record<string, unknown>;
interface Person {
  id: string;
  headers: Record<string, string>;
}

/** What the plugin holds, and how it answers. */
const held: SourceRow[] = [];
const told: Array<{ own: string[]; person: string | null }> = [];
let answers: "well" | "throws" | "everybody's rows whoever is asked for" =
  "well";

const connections: PluginConnectionSource = {
  name: "connections",
  title: "Connected by web address",
  about: "Apps you approved.",
  kinds: { app: { one: "AI app", many: "AI apps" } },
  async list(ctx, { person }) {
    told.push({ own: Object.keys(ctx.self.collections), person });
    if (answers === "throws") throw new Error("the plugin's table is gone");
    const rows = held.filter(
      row => answers !== "well" || person === null || row.person === person
    );
    return { rows, total: rows.length };
  },
  async standing(_ctx, { person, ids }) {
    if (answers === "throws") throw new Error("the plugin's table is gone");
    const rows = held
      .filter(
        row => answers !== "well" || person === null || row.person === person
      )
      .filter(row => ids?.includes(row.id) ?? true)
      .map(({ id, person: whose, kind }) => ({ id, person: whose, kind }));
    return { rows, total: rows.length };
  },
  async end(_ctx, { ids }) {
    const ended = held.filter(row => ids.includes(row.id)).map(row => row.id);
    held.splice(0, held.length, ...held.filter(row => !ids.includes(row.id)));
    return { ended };
  },
};

async function rest(
  method: "GET" | "POST" | "DELETE",
  path: string,
  { headers }: Person,
  body?: unknown
) {
  const res = await createDynamicHandlers()[method](
    new Request(`${ORIGIN}/api/${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    {
      params: Promise.resolve({
        params: (path.split("?")[0] ?? "").split("/").map(decodeURIComponent),
      }),
    }
  );
  return { status: res.status, body: (await res.json()) as Json };
}

describeEachDialect("a plugin's connections on the list", dialect => {
  let t: TestNextly;
  let owner: Person;
  let editor: Person;

  async function person(name: string, slug: string): Promise<Person> {
    const [role] = await t.adapter.select<{ id: unknown }>("roles", {
      columns: ["id"],
      where: { and: [{ column: "slug", op: "=", value: slug }] },
    });
    const roleId = String(role?.id);
    const email = `${name}@connected.test`;
    const made = await t.nextly.users.create({
      email,
      password: "Password123!",
      data: { name, isActive: true },
    });
    const id = String((made.item as { id: string | number }).id);
    await new ServiceContainer(t.adapter).userRoles.assignRoleToUser(
      id,
      roleId
    );
    const token = await signAccessToken(
      await buildClaims({
        userId: id,
        email,
        name,
        image: null,
        roleIds: [roleId],
        sessionEpoch: 0,
      }),
      SECRET
    );
    return { id, headers: { cookie: `nextly_session=${token}` } };
  }

  const app = (id: string, who: Person): SourceRow => ({
    id,
    kind: "app",
    person: who.id,
    name: `App ${id}`,
    address: "app.example",
    may: { level: "draft", collections: ["posts"] },
    madeAt: "2027-01-02T03:04:05.000Z",
    lastUsedAt: null,
    endsAt: null,
  });
  const computer = (who: Person) =>
    signedIn(
      createCliCredentialService({
        store: cliCredentialStore(t.adapter),
        secret: SECRET,
      }),
      { userId: who.id, machine: "laptop" }
    );
  const endsOnRecord = async () =>
    (
      await t.adapter.select<{
        collection: string;
        userId: string;
        metadata: unknown;
      }>("activity_log")
    )
      .filter(row => row.collection === "ai-access")
      .map(row => ({
        by: row.userId,
        facts: (typeof row.metadata === "string"
          ? JSON.parse(row.metadata)
          : row.metadata) as Json,
      }));

  beforeAll(async () => {
    const plugin = (name: string, enabled: boolean) =>
      definePlugin({
        name,
        version: "1.0.0",
        nextly: ">=0.0.0",
        enabled,
        contributes: {
          connections: [connections],
          // What `ctx.self` tells the plugin asked by, from any other.
          collections: enabled
            ? [
                defineCollection({
                  slug: "acme-notes",
                  fields: [text({ name: "title" })],
                }),
              ]
            : [],
        },
      });
    const unlisted = definePlugin({
      name: "@acme/unlisted",
      version: "1.0.0",
      nextly: ">=0.0.0",
      whenAllowed: {
        aiAppPasses: {
          capabilities: { auth: { aiAppPasses: true } },
          contributes: { connections: [connections] },
        },
      },
    });
    t = await createTestNextly({
      dialect,
      plugins: [
        plugin("@acme/apps", true),
        plugin("@acme/off", false),
        unlisted,
      ],
    });
    await seedAllPermissions();
    await seedRolePresets(t.adapter, consoleLogger);
    owner = await person("olivia", SUPER_ADMIN_SLUG);
    editor = await person("eda", "editor");
  }, 180_000);

  afterAll(async () => {
    await t?.destroy();
  });

  beforeEach(async () => {
    const everyone = { and: [{ column: "id", op: "IS NOT NULL" as const }] };
    await t.adapter.delete(CLI_CREDENTIALS_TABLE, everyone);
    await t.adapter.delete("activity_log", everyone);
    held.splice(0, held.length, app("o1", owner), app("e1", editor));
    told.length = 0;
    answers = "well";
  });

  it("lists them beside core's, telling the plugin whose to answer", async () => {
    expect((await rest("GET", LIST, owner)).body.sources).toMatchObject([
      { source: "core:sign-ins" },
      { source: "core:agent-keys" },
      {
        source: APPS,
        title: "Connected by web address",
        about: "Apps you approved.",
      },
    ]);
    const all = await rest("GET", `${LIST}/${APPS}`, owner);
    const own = await rest(
      "GET",
      `${LIST}/${encodeURIComponent(APPS)}`,
      editor
    );
    expect(all.body.items).toMatchObject([{ id: "o1" }, { id: "e1" }]);
    expect(own.body.items).toMatchObject([
      {
        source: APPS,
        id: "e1",
        person: { id: editor.id, name: "eda", you: true },
        address: "app.example",
        may: { level: "draft", collections: ["posts"] },
        canEnd: true,
      },
    ]);
    expect(told).toEqual([
      { own: ["acme-notes"], person: null },
      { own: ["acme-notes"], person: editor.id },
    ]);
  });

  it("ends a person's own on record, and answers another's as an unknown one", async () => {
    const end = (id: string) => rest("DELETE", `${LIST}/${APPS}/${id}`, editor);
    const [theirs, unknown] = [await end("o1"), await end("nobody")];
    expect([theirs.status, unknown.status]).toEqual([404, 404]);
    expect(held).toHaveLength(2);
    expect((await end("e1")).status).toBe(200);
    expect(held.map(row => row.id)).toEqual(["o1"]);
    expect(await endsOnRecord()).toEqual([
      {
        by: editor.id,
        facts: expect.objectContaining({
          connectionSource: APPS,
          person: editor.id,
          kinds: { app: 1 },
          connections: ["e1"],
        }),
      },
    ]);
  });

  it("revokes them with core's own in one call, and records whose they were", async () => {
    await computer(editor);
    const { body: asked } = await rest("GET", `${LIST}/ending`, owner);
    expect(asked).toMatchObject({
      ends: [{ count: 1 }, { source: APPS, count: 2 }],
      people: 2,
    });
    const done = await rest("POST", `${LIST}/end-all`, owner, {
      of: "everybody",
      version: asked.version,
    });
    expect(done.body).toMatchObject({
      message:
        "Revoked: 1 command-line sign-in, 2 AI apps. Nobody is signed out of the admin.",
      notEnded: [],
    });
    expect(held).toEqual([]);
    const facts = (await endsOnRecord()).filter(
      row => row.facts.connectionSource === APPS
    );
    expect(facts.map(row => row.facts.person).sort()).toEqual(
      [owner.id, editor.id].sort()
    );
  });

  it("stays ended when its row cannot be written: the answer says so, and the error is logged", async () => {
    const log = t.getService("activityLogService") as {
      logActivityInTx: (...args: unknown[]) => Promise<void>;
    };
    const failing = vi
      .spyOn(log, "logActivityInTx")
      .mockRejectedValue(new Error("the log is full"));
    const said = vi.fn();
    const logging = vi
      .spyOn(observability, "getNextlyLogger")
      .mockReturnValue({ ...observability.getNextlyLogger(), error: said });
    try {
      const one = await rest("DELETE", `${LIST}/${APPS}/e1`, owner);
      expect(one.status).toBe(200);
      expect(one.body).toMatchObject({ item: { source: APPS, id: "e1" } });

      const { body: asked } = await rest("GET", `${LIST}/ending`, owner);
      const all = await rest("POST", `${LIST}/end-all`, owner, {
        of: "everybody",
        version: asked.version,
      });
      expect(all.status).toBe(200);
      expect(all.body).toMatchObject({
        ended: [{ source: APPS, kind: "app", count: 1 }],
        notEnded: [],
      });
      expect(JSON.stringify([one.body, all.body])).not.toContain("full");
      expect(failing).toHaveBeenCalledTimes(2);
    } finally {
      failing.mockRestore();
      logging.mockRestore();
    }
    expect(held).toEqual([]);
    expect(await endsOnRecord()).toEqual([]);
    const lost = said.mock.calls
      .map(([entry]) => entry as Json)
      .filter(entry => entry.kind === "connections-ended-unrecorded");
    expect(lost).toHaveLength(2);
    expect(lost[0]).toMatchObject({
      source: APPS,
      connections: ["e1"],
      error: "the log is full",
    });
  });

  it.each(["throws", "everybody's rows whoever is asked for"] as const)(
    "that %s: its part is not loaded, and core's is listed and revoked",
    async how => {
      answers = how;
      const { credentialId } = await computer(editor);
      const own = await rest("GET", `${LIST}/${APPS}`, editor);
      expect(own.status).toBe(503);
      expect(JSON.stringify(own.body)).not.toMatch(/table is gone|App o1/);
      expect(
        (await rest("GET", `${LIST}/core:sign-ins`, editor)).body.items
      ).toMatchObject([{ id: credentialId }]);
      const { body: asked } = await rest("GET", `${LIST}/ending`, editor);
      expect(asked).toMatchObject({ ends: [{ count: 1 }], failed: [APPS] });
      const done = await rest("POST", `${LIST}/end-all`, editor, {
        of: "mine",
        version: asked.version,
      });
      expect(done.body).toMatchObject({
        ended: [{ source: "core:sign-ins", count: 1 }],
        notEnded: [{ source: APPS, why: "failed" }],
        message: expect.stringContaining(
          "Not all could be revoked: Connected by web address."
        ),
      });
      expect(held).toHaveLength(2);
    }
  );
});
