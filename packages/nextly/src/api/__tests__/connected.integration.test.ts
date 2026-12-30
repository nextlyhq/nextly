/**
 * `/api/ai-access/connected`, through the REST catch-all, as real people with
 * real sign-ins, agent passes and API keys.
 *
 * - An owner sees everybody's connections, each with whose it is; an editor
 *   sees their own alone, and nothing says that others exist; a person with
 *   none sees an empty list; an account with no role, a visitor, an API key,
 *   an agent's pass and a CLI sign-in are refused, the list too.
 * - Another person's id, an unknown one and one already ended are answered in
 *   the same words, and what was asked for stands as it was.
 * - Ending a sign-in ends the passes made from it, takes effect at the next
 *   call, and commits with an activity row naming who did it and whose it
 *   was. So does a person's own `DELETE /api/cli-sign-ins/:id`.
 * - "Revoke all" ends what it counted: confirmed for another state it is
 *   refused with the new numbers and ends nothing, and of two people
 *   confirming at once each connection is ended by one.
 * - An API key made for an agent is seen by whoever may see it and ended only
 *   with the API keys' own permission; "revoke all" says it was left.
 * - No answer holds an email address, a part of a key or a character that
 *   changes how the text around a name reads.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import {
  credentialOf,
  signedIn,
} from "../../auth/cli-credentials/__tests__/memory-store";
import {
  createCliCredentialService,
  type CliCredentialService,
} from "../../auth/cli-credentials/service";
import { cliCredentialStore } from "../../auth/cli-credentials/store";
import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import { seedRolePresets } from "../../database/seeders/role-presets";
import type { ApiKeyService } from "../../domains/auth/services/api-key-service";
import { seedAllPermissions } from "../../init/seed-permissions";
import { describeEachDialect } from "../../plugins/__tests__/helpers/dialect-matrix";
import { createTestNextly, type TestNextly } from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { CLI_CREDENTIALS_TABLE } from "../../schemas/cli-credentials";
import { SUPER_ADMIN_SLUG } from "../../services/access/super-admin";
import { ServiceContainer } from "../../services/index";
import { consoleLogger } from "../../shared/types";

const ORIGIN = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";
const SIGN_INS = "core:sign-ins";
const AGENT_KEYS = "core:agent-keys";

type Json = Record<string, unknown>;
type Headers = Record<string, string>;
interface Person {
  id: string;
  headers: Headers;
}
interface Answer {
  status: number;
  text: string;
  body: Json & {
    items?: Json[];
    meta?: Json;
    message?: string;
    error?: { code: string; message: string; data?: Json };
  };
}

async function rest(
  method: "GET" | "POST" | "DELETE" | "PATCH",
  path: string,
  headers: Headers,
  body?: unknown,
  origin = ORIGIN
): Promise<Answer> {
  const url = new URL(`${ORIGIN}/api/${path}`);
  const res = await createDynamicHandlers()[method](
    new Request(url, {
      method,
      headers: {
        origin,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    {
      params: Promise.resolve({
        params: url.pathname
          .replace("/api/", "")
          .split("/")
          .map(segment => decodeURIComponent(segment)),
      }),
    }
  );
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as Answer["body"] };
}

const LIST = "ai-access/connected";
const signIns = (query = "") => `${LIST}/${SIGN_INS}${query}`;
const agentKeys = (query = "") => `${LIST}/${AGENT_KEYS}${query}`;

describeEachDialect("connected apps and devices", dialect => {
  let t: TestNextly;
  let credentials: CliCredentialService;
  let keys: ApiKeyService;
  let owner: Person;
  let secondOwner: Person;
  let editor: Person;
  /** A person whose role holds Manage AI access and nothing of API keys. */
  let steward: Person;
  let stewardRole: string;
  /** An active account with no role. */
  let customer: Person;

  async function roleIdOf(slug: string): Promise<string> {
    const [row] = await t.adapter.select<{ id: unknown }>("roles", {
      columns: ["id"],
      where: { and: [{ column: "slug", op: "=", value: slug }] },
    });
    return String(row?.id);
  }

  async function person(name: string, roleId?: string): Promise<Person> {
    const email = `${name.toLowerCase().replace(" ", ".")}@connected.test`;
    const made = await t.nextly.users.create({
      email,
      password: "Password123!",
      data: { name, isActive: true },
    });
    const id = String((made.item as { id: string | number }).id);
    if (roleId !== undefined) {
      const { userRoles } = new ServiceContainer(t.adapter);
      await userRoles.assignRoleToUser(id, roleId);
    }
    const token = await signAccessToken(
      await buildClaims({
        userId: id,
        email,
        name,
        image: null,
        roleIds: roleId === undefined ? [] : [roleId],
        sessionEpoch: 0,
      }),
      SECRET
    );
    return { id, headers: { cookie: `nextly_session=${token}` } };
  }

  /** A computer signed in as `who`, with one agent's pass made from it. */
  async function computer(who: Person, machine: string, agent = "Agent") {
    const signIn = await signedIn(credentials, { userId: who.id, machine });
    const pass = await credentials.issueAgentPass({
      from: await credentialOf(credentials, signIn.accessToken),
      agentName: agent,
      machine,
    });
    if (!pass.ok) throw new Error(pass.reason);
    return { signIn, pass };
  }

  async function agentKey(who: Person, name: string) {
    return keys.createApiKey(who.id, {
      name,
      tokenType: "read-only",
      expiresIn: "30d",
      forAgent: true,
    });
  }

  /** What `who` is told of their connections, newest first. */
  const listed = async (who: Person, path = signIns()) => {
    const answer = await rest("GET", path, who.headers);
    expect(answer.status, answer.text).toBe(200);
    return answer.body.items ?? [];
  };
  const ending = async (who: Person, query = "") => {
    const answer = await rest("GET", `${LIST}/ending${query}`, who.headers);
    expect(answer.status, answer.text).toBe(200);
    return answer.body;
  };
  const stands = async (id: string) =>
    (
      await credentials.standing(
        { person: null, ids: [id] },
        { limit: 1, offset: 0 }
      )
    ).total === 1;

  /** The ends on record: who ended, and what the row says. */
  async function endsOnRecord() {
    const rows = await t.adapter.select<{
      collection: string;
      userId: string;
      metadata: unknown;
    }>("activity_log");
    return rows
      .filter(row => row.collection === "ai-access")
      .map(row => ({
        by: row.userId,
        facts: (typeof row.metadata === "string"
          ? JSON.parse(row.metadata)
          : row.metadata) as Json,
      }));
  }

  beforeAll(async () => {
    t = await createTestNextly({ dialect });
    await seedAllPermissions();
    await seedRolePresets(t.adapter, consoleLogger);
    credentials = createCliCredentialService({
      store: cliCredentialStore(t.adapter),
      secret: SECRET,
    });
    keys = t.getService("apiKeyService") as unknown as ApiKeyService;
    // The first user an install makes is its owner.
    const superAdmin = await roleIdOf(SUPER_ADMIN_SLUG);
    owner = await person("Olivia Owner", superAdmin);
    secondOwner = await person("Omar Owner", await roleIdOf(SUPER_ADMIN_SLUG));
    editor = await person("Eda Editor", await roleIdOf("editor"));
    const manages: string[] = [];
    for (let page = 1, more = true; more; page++) {
      const { items, meta } = await t.nextly.permissions.find({
        limit: 100,
        page,
      });
      manages.push(
        ...items
          .filter(each => each.slug === "manage-ai-access")
          .map(each => String(each.id))
      );
      more = meta.hasNext;
    }
    expect(manages).toHaveLength(1);
    const role = await t.nextly.roles.create({
      data: {
        name: "steward",
        slug: "steward",
        permissionIds: manages,
      },
    });
    stewardRole = String(role.item.id);
    steward = await person("Sam Steward", stewardRole);
    customer = await person("Cora Customer");
  }, 180_000);

  afterAll(async () => {
    await t?.destroy();
  });

  beforeEach(async () => {
    const everyone = { and: [{ column: "id", op: "IS NOT NULL" as const }] };
    await t.adapter.delete(CLI_CREDENTIALS_TABLE, everyone);
    await t.adapter.delete("api_keys", everyone);
    await t.adapter.delete("activity_log", everyone);
  });

  it("shows an owner everybody's, each with whose it is and the agent working through it", async () => {
    const eda = await computer(editor, "Eda's MacBook", "Coding agent");
    await computer(owner, "Olivia's desktop");

    const rows = await listed(owner);

    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      source: SIGN_INS,
      id: eda.signIn.credentialId,
      kind: "sign-in",
      person: { id: editor.id, name: "Eda Editor", you: false },
      name: "Eda's MacBook",
      address: null,
      may: { level: "person", collections: null },
      canEnd: true,
      through: [
        {
          id: eda.pass.credentialId,
          kind: "agent-pass",
          name: "Coding agent",
          may: { level: "site", collections: null },
          lastUsedAt: null,
          canEnd: true,
        },
      ],
    });
    expect(rows[0]).toMatchObject({ person: { id: owner.id, you: true } });
    expect((await rest("GET", LIST, owner.headers)).body).toMatchObject({
      everybody: true,
      sources: [
        {
          source: SIGN_INS,
          title: "Signed in from a computer",
          about: expect.stringContaining("nextly login"),
        },
        { source: AGENT_KEYS, about: "API keys marked as an agent's." },
      ],
    });
  });

  it("pages the sign-ins, each with its passes, and counts the sign-ins alone", async () => {
    for (const name of ["one", "two", "three"]) await computer(owner, name);
    const page = async (n: number) =>
      (await rest("GET", signIns(`?page=${n}&limit=2`), owner.headers)).body;

    const [first, second] = [await page(1), await page(2)];

    expect(first.meta).toMatchObject({
      total: 3,
      totalPages: 2,
      hasNext: true,
    });
    expect(second.meta).toMatchObject({ total: 3, hasNext: false });
    expect(
      [...(first.items ?? []), ...(second.items ?? [])]
        .map(row => row.name)
        .sort()
    ).toEqual(["one", "three", "two"]);
    expect(first.items?.[0]?.through).toHaveLength(1);
  });

  it("shows an editor their own alone, and nothing that says others exist", async () => {
    await computer(owner, "Olivia's desktop");
    await agentKey(owner, "Olivia's key");
    expect(await listed(editor)).toEqual([]);
    expect(await listed(editor, agentKeys())).toEqual([]);
    expect(await ending(editor)).toMatchObject({
      of: "mine",
      ends: [],
      people: 0,
      leaves: [],
      overLimit: [],
      failed: [],
    });
    const alone = await ending(editor);

    await computer(editor, "Eda's MacBook");
    expect(await listed(editor)).toMatchObject([
      { name: "Eda's MacBook", person: { you: true } },
    ]);
    expect((await rest("GET", LIST, editor.headers)).body.everybody).toBe(
      false
    );
    // Asked for by name, everybody's is refused whatever there is.
    for (const path of [
      signIns("?of=everybody"),
      `${LIST}/ending?of=everybody`,
    ]) {
      const refused = await rest("GET", path, editor.headers);
      expect(refused.status, refused.text).toBe(403);
    }
    // And the version of nothing is one value, whoever else has any.
    await credentials.end(
      (await credentials.listFor(editor.id)).map(held => held.credentialId),
      "revoked"
    );
    await computer(owner, "Another");
    expect((await ending(editor)).version).toBe(alone.version);
  });

  it("answers another person's, an unknown and an ended id alike, and leaves the other person's standing", async () => {
    const theirs = await computer(owner, "Olivia's desktop");
    const ended = await computer(editor, "Eda's old laptop");
    await credentials.end([ended.signIn.credentialId], "revoked");
    const words = new Set<string>();
    for (const id of [
      theirs.signIn.credentialId,
      theirs.pass.credentialId,
      ended.signIn.credentialId,
      ended.pass.credentialId,
      "ncc_never-was-one",
    ]) {
      const answer = await rest("DELETE", signIns(`/${id}`), editor.headers);
      expect(answer.status, id).toBe(404);
      const { code, message, data } = answer.body.error ?? {};
      words.add(JSON.stringify({ code, message, data }));
    }
    expect(words.size).toBe(1);
    expect(await stands(theirs.signIn.credentialId)).toBe(true);
    expect(await stands(theirs.pass.credentialId)).toBe(true);
    expect(await endsOnRecord()).toEqual([]);
    // A source nobody has is an unknown address, too.
    expect(
      (await rest("GET", `${LIST}/other:one`, editor.headers)).status
    ).toBe(404);
  });

  it("refuses whoever is not a signed-in person with a role, on every route", async () => {
    const { signIn, pass } = await computer(owner, "Olivia's desktop");
    const { key } = await keys.createApiKey(owner.id, {
      name: "full",
      tokenType: "full-access",
      expiresIn: "30d",
    });
    const { version } = await ending(owner);
    const appPass = await signAccessToken(
      await buildClaims({
        userId: owner.id,
        email: "olivia@connected.test",
        name: "Olivia Owner",
        image: null,
        roleIds: [await roleIdOf(SUPER_ADMIN_SLUG)],
        sessionEpoch: 0,
      }),
      SECRET,
      900,
      "aiAppPass"
    );
    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
    const callers: Array<[string, Headers, number[]]> = [
      ["a visitor", {}, [401]],
      ["an account with no role", customer.headers, [403]],
      ["an owner's full-access key", bearer(key), [403]],
      ["an agent's pass", bearer(pass.accessToken), [401, 403]],
      ["a CLI sign-in", bearer(signIn.accessToken), [401, 403]],
      ["an AI app's pass", bearer(appPass), [401, 403]],
    ];
    for (const [name, headers, statuses] of callers) {
      for (const [method, path, body] of [
        ["GET", LIST],
        ["GET", signIns()],
        ["GET", `${LIST}/ending`],
        ["DELETE", signIns(`/${signIn.credentialId}`)],
        ["POST", `${LIST}/end-all`, { of: "everybody", version }],
      ] as const) {
        const answer = await rest(method, path, headers, body);
        expect(statuses, `${name}: ${method} ${path} ${answer.text}`).toContain(
          answer.status
        );
      }
    }
    expect(await stands(signIn.credentialId)).toBe(true);
    expect(await stands(pass.credentialId)).toBe(true);
  });

  it("refuses an end asked for from another site's page", async () => {
    const { signIn } = await computer(owner, "Olivia's desktop");
    const { version } = await ending(owner);
    const from = "https://elsewhere.example";
    const one = await rest(
      "DELETE",
      signIns(`/${signIn.credentialId}`),
      owner.headers,
      undefined,
      from
    );
    const all = await rest(
      "POST",
      `${LIST}/end-all`,
      owner.headers,
      { of: "everybody", version },
      from
    );
    expect([one, all].map(each => each.body.error?.code)).toEqual([
      "CSRF_FAILED",
      "CSRF_FAILED",
    ]);
    expect(await stands(signIn.credentialId)).toBe(true);
  });

  it("ends a sign-in with its passes at once, on record with who did it and whose it was", async () => {
    const { signIn, pass } = await computer(editor, "Eda's MacBook");
    const other = await computer(editor, "Eda's desktop");

    const answer = await rest(
      "DELETE",
      signIns(`/${signIn.credentialId}`),
      owner.headers
    );

    expect(answer.status, answer.text).toBe(200);
    expect(answer.body).toMatchObject({
      message: expect.stringContaining("Nobody is signed out of the admin."),
      item: { source: SIGN_INS, id: signIn.credentialId },
    });
    for (const token of [signIn.accessToken, pass.accessToken]) {
      expect((await credentials.verify(token, "command")).ok).toBe(false);
    }
    expect((await credentials.renew(signIn.refreshToken)).ok).toBe(false);
    expect(await stands(other.signIn.credentialId)).toBe(true);
    expect(await endsOnRecord()).toEqual([
      {
        by: owner.id,
        facts: expect.objectContaining({
          connectionSource: SIGN_INS,
          person: editor.id,
          ended: 2,
          kinds: { "cli-sign-in": 1, "agent-pass": 1 },
          connections: [signIn.credentialId, pass.credentialId],
        }),
      },
    ]);
  });

  it("ends nothing when its row cannot be written, and does not say it did", async () => {
    const { signIn } = await computer(editor, "Eda's MacBook");
    const log = t.getService("activityLogService") as {
      logActivityInTx: (...args: unknown[]) => Promise<void>;
    };
    const failing = vi
      .spyOn(log, "logActivityInTx")
      .mockRejectedValue(new Error("the log is full"));
    try {
      const answer = await rest(
        "DELETE",
        signIns(`/${signIn.credentialId}`),
        owner.headers
      );
      expect(failing).toHaveBeenCalled();
      expect(answer.status, answer.text).toBe(503);
      expect(answer.text).not.toContain("the log is full");
    } finally {
      failing.mockRestore();
    }
    expect(await stands(signIn.credentialId)).toBe(true);
    expect(await endsOnRecord()).toEqual([]);
  });

  it("records a person's own end on their sign-ins' page the same way, once", async () => {
    const { signIn, pass } = await computer(editor, "Eda's MacBook");
    const end = () =>
      rest("DELETE", `cli-sign-ins/${pass.credentialId}`, editor.headers);
    expect((await end()).status).toBe(200);
    expect((await end()).status).toBe(200);
    expect(await stands(signIn.credentialId)).toBe(true);
    expect(await endsOnRecord()).toEqual([
      {
        by: editor.id,
        facts: expect.objectContaining({
          person: editor.id,
          ended: 1,
          connections: [pass.credentialId],
        }),
      },
    ]);
  });

  it("revokes everybody's as counted, and is refused with the new numbers once they changed", async () => {
    await computer(owner, "Olivia's desktop");
    const { signIn } = await computer(editor, "Eda's MacBook");
    const asked = await ending(owner);
    expect(asked).toMatchObject({
      of: "everybody",
      ends: [
        { source: SIGN_INS, kind: "sign-in", count: 2 },
        { source: SIGN_INS, kind: "agent-pass", count: 2 },
      ],
      people: 2,
      you: true,
    });
    const confirm = (version: unknown) =>
      rest("POST", `${LIST}/end-all`, owner.headers, {
        of: "everybody",
        version,
      });

    // One more, of a person who had none.
    const late = await signedIn(credentials, {
      userId: steward.id,
      machine: "late",
    });
    const refused = await confirm(asked.version);
    expect(refused.status, refused.text).toBe(409);
    expect(refused.body.error?.data).toMatchObject({
      ends: [{ count: 3 }, { count: 2 }],
      people: 3,
    });
    expect(await stands(signIn.credentialId)).toBe(true);
    expect(await endsOnRecord()).toEqual([]);

    const done = await confirm(refused.body.error?.data?.version);
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({
      ended: [{ count: 3 }, { count: 2 }],
      notEnded: [],
    });
    expect(done.body.message).toBe(
      "Revoked: 3 command-line sign-ins, 2 agent passes. Nobody is signed out of the admin."
    );
    expect(await stands(late.credentialId)).toBe(false);
    expect(await listed(owner)).toEqual([]);
    expect(
      (await endsOnRecord()).map(({ by, facts }) => [by, facts.person]).sort()
    ).toEqual(
      [owner, editor, steward].map(whose => [owner.id, whose.id]).sort()
    );
    // Each row names what ended, so one computer can be looked up in the log.
    const named = (await endsOnRecord()).flatMap(
      ({ facts }) => facts.connections as string[]
    );
    expect(named).toHaveLength(5);
    expect(named).toContain(signIn.credentialId);
    expect(named).toContain(late.credentialId);
    // The browser's session is not a connection.
    expect((await rest("GET", LIST, owner.headers)).status).toBe(200);
  });

  it("revokes a person's own alone, a holder of Manage AI access asking for theirs too", async () => {
    const mine = await computer(owner, "Olivia's desktop");
    const theirs = await computer(editor, "Eda's MacBook");
    const { version } = await ending(owner, "?of=mine");
    const done = await rest("POST", `${LIST}/end-all`, owner.headers, {
      of: "mine",
      version,
    });
    expect(done.status, done.text).toBe(200);
    expect(await stands(mine.signIn.credentialId)).toBe(false);
    expect(await stands(theirs.signIn.credentialId)).toBe(true);

    const everybody = await rest("POST", `${LIST}/end-all`, editor.headers, {
      of: "everybody",
      version: (await ending(owner)).version,
    });
    expect(everybody.status).toBe(403);
    expect(await stands(theirs.signIn.credentialId)).toBe(true);
  });

  it("ends a person's own alone when they were asked about their own and may see everybody's by now", async () => {
    const riser = await person("Rita Riser", await roleIdOf("editor"));
    const mine = await computer(riser, "Rita's laptop");
    const theirs = await computer(editor, "Eda's MacBook");
    const { userRoles } = new ServiceContainer(t.adapter);
    const asked = await ending(riser, "?of=mine");
    expect(asked).toMatchObject({ of: "mine" });

    await userRoles.assignRoleToUser(riser.id, stewardRole);
    // Counted again, one's own is what is counted, though more may be seen.
    expect(await ending(riser)).toMatchObject({ of: "everybody" });
    expect(await ending(riser, "?of=mine")).toEqual(asked);
    // The count of one's own confirms nobody else's.
    const wider = await rest("POST", `${LIST}/end-all`, riser.headers, {
      of: "everybody",
      version: asked.version,
    });
    expect(wider.status, wider.text).toBe(409);
    expect(await stands(theirs.signIn.credentialId)).toBe(true);

    const done = await rest("POST", `${LIST}/end-all`, riser.headers, {
      of: "mine",
      version: asked.version,
    });
    expect(done.status, done.text).toBe(200);
    expect(await stands(mine.signIn.credentialId)).toBe(false);
    expect(await stands(theirs.signIn.credentialId)).toBe(true);
  });

  it("refuses everybody's, and ends nothing, when the person asked may see only their own by now", async () => {
    const leaver = await person("Lena Leaver", await roleIdOf("editor"));
    const { userRoles } = new ServiceContainer(t.adapter);
    await userRoles.assignRoleToUser(leaver.id, stewardRole);
    const mine = await computer(leaver, "Lena's laptop");
    const theirs = await computer(editor, "Eda's MacBook");
    const { version } = await ending(leaver, "?of=everybody");

    await userRoles.unassignRoleFromUser(leaver.id, stewardRole);
    const again = await rest(
      "GET",
      `${LIST}/ending?of=everybody`,
      leaver.headers
    );
    expect(again.status, again.text).toBe(403);
    const refused = await rest("POST", `${LIST}/end-all`, leaver.headers, {
      of: "everybody",
      version,
    });
    expect(refused.status, refused.text).toBe(403);
    expect(await stands(mine.signIn.credentialId)).toBe(true);
    expect(await stands(theirs.signIn.credentialId)).toBe(true);
    expect(await endsOnRecord()).toEqual([]);
  });

  it("of two owners confirming at once, ends and records each connection once", async () => {
    for (const name of ["one", "two", "three"]) await computer(editor, name);
    await agentKey(editor, "Menu sync");
    const { version } = await ending(owner);
    const answers = await Promise.all(
      [owner, secondOwner].map(who =>
        rest("POST", `${LIST}/end-all`, who.headers, {
          of: "everybody",
          version,
        })
      )
    );
    // The second may find the change made already, or make none of it.
    for (const { status, text } of answers) {
      expect([200, 409], text).toContain(status);
    }
    const ended = answers
      .flatMap(({ body }) => (body.ended ?? []) as Array<{ count: number }>)
      .reduce((sum, { count }) => sum + count, 0);
    // Three sign-ins, their three passes and the key.
    expect(ended).toBe(7);
    expect(answers.flatMap(({ body }) => body.notEnded ?? [])).toEqual([]);
    const onRecord = (await endsOnRecord()).reduce(
      (sum, { facts }) => sum + Number(facts.ended),
      0
    );
    expect(onRecord).toBe(6);
  });

  it("ends an agent's key only with the API keys' own permission, and says what it left", async () => {
    const { meta, key } = await agentKey(editor, "Menu sync");
    await keys.createApiKey(editor.id, {
      name: "Website",
      tokenType: "read-only",
      expiresIn: "30d",
    });
    const rowOf = async (who: Person) => {
      const rows = await listed(who, agentKeys());
      expect(rows).toHaveLength(1);
      return rows[0];
    };
    expect(await rowOf(editor)).toMatchObject({
      id: meta.id,
      kind: "agent-key",
      name: "Menu sync",
      may: { level: "read" },
      person: { you: true },
      canEnd: false,
    });
    expect(await rowOf(steward)).toMatchObject({ canEnd: false });
    expect(await rowOf(owner)).toMatchObject({ canEnd: true });
    expect(JSON.stringify(await rowOf(owner))).not.toContain(key.slice(0, 16));

    for (const who of [editor, steward]) {
      const refused = await rest(
        "DELETE",
        agentKeys(`/${meta.id}`),
        who.headers
      );
      expect(refused.status, refused.text).toBe(403);
    }
    const left = await ending(steward);
    expect(left).toMatchObject({
      ends: [],
      leaves: [
        { source: AGENT_KEYS, kind: "agent-key", count: 1, why: "not-allowed" },
      ],
    });
    expect(
      (
        await rest("POST", `${LIST}/end-all`, steward.headers, {
          of: "everybody",
          version: left.version,
        })
      ).body
    ).toMatchObject({ ended: [], leaves: [{ why: "not-allowed" }] });
    expect(await rowOf(owner)).toMatchObject({ id: meta.id });

    const done = await rest("DELETE", agentKeys(`/${meta.id}`), owner.headers);
    expect(done.status, done.text).toBe(200);
    expect(await listed(owner, agentKeys())).toEqual([]);
    expect(
      await keys.getApiKeyById(meta.id, owner.id, { allUsers: true })
    ).toMatchObject({ isActive: false });
  });

  it("revokes agents' keys with everything else, and no other key", async () => {
    await computer(editor, "Eda's MacBook");
    const { meta } = await agentKey(editor, "Menu sync");
    const website = await keys.createApiKey(editor.id, {
      name: "Website",
      tokenType: "read-only",
      expiresIn: "30d",
    });
    const asked = await ending(owner);
    expect(asked).toMatchObject({
      ends: [
        { source: SIGN_INS, kind: "sign-in", count: 1 },
        { source: SIGN_INS, kind: "agent-pass", count: 1 },
        { source: AGENT_KEYS, kind: "agent-key", count: 1 },
      ],
      leaves: [],
    });
    const done = await rest("POST", `${LIST}/end-all`, owner.headers, {
      of: "everybody",
      version: asked.version,
    });
    expect(done.status, done.text).toBe(200);
    const active = async (id: string) =>
      (await keys.getApiKeyById(id, owner.id, { allUsers: true }))?.isActive;
    expect(await active(meta.id)).toBe(false);
    expect(await active(website.meta.id)).toBe(true);
  });

  it("leaves out what no longer stands: a person's after their account is turned off", async () => {
    const gone = await person("Gus Gone", await roleIdOf("editor"));
    await computer(gone, "Gus's laptop");
    expect(await listed(owner)).toHaveLength(1);
    await t.adapter.update(
      "users",
      { isActive: false },
      { and: [{ column: "id", op: "=", value: gone.id }] }
    );
    expect(await listed(owner)).toEqual([]);
    expect(await ending(owner)).toMatchObject({ ends: [], people: 0 });
  });

  it("answers names without an address and without a character that misleads", async () => {
    await computer(editor, "Eda\u202E's\u200B Mac\nBook", "Co\u202Eding");
    const { text } = await rest("GET", signIns(), owner.headers);
    expect(text).not.toContain("@connected.test");
    expect(text).not.toMatch(/[\u200B\u202E]|\\n/);
    expect(await listed(owner)).toMatchObject([
      { name: "Eda's Mac Book", through: [{ name: "Coding" }] },
    ]);
  });
});
