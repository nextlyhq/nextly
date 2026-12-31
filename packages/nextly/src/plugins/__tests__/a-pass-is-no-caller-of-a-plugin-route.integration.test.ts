/**
 * A plugin's route knows a session and an API key, and nobody else: an agent's pass and the command
 * line's own sign-in, which act for a person at the command door, are answered there as no sign-in,
 * sent as a bearer token or in a session's place. A key marked as an agent's is an API key there. So a
 * route that lets a signed-in person alone do something, as an accept of an AI suggestion, lets no
 * agent do it as that person.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, expect, it } from "vitest";

import { userWhoMay } from "../../__tests__/fixtures/permission-holders";
import { liveCliCredentials } from "../../api/cli-sign-in-wiring";
import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import { defineCollection, text } from "../../config";
import { forgetAILock, recordAILock } from "../../domains/ai/ai-switch";
import { AI_ACCESS_META_KEY } from "../../domains/command-door/ai-access-level";
import { createDynamicHandlers } from "../../routeHandler";
import { definePlugin } from "../plugin-context";
import { createTestNextly, type TestNextly } from "../test-nextly";

import { describeEachDialect } from "./helpers/dialect-matrix";

const PERSON = "pass-person";
const CSRF = "c".repeat(64);

const plugin = definePlugin({
  name: "@test/who",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    routes: [
      {
        method: "POST",
        path: "/who",
        checksAccess: true,
        handler: (_req, ctx) =>
          Promise.resolve(
            Response.json({ as: ctx.caller?.authMethod ?? "nobody" })
          ),
      },
    ],
  },
});

describeEachDialect("a pass at a plugin's route", dialect => {
  let t: TestNextly;
  const tokens: Record<string, string> = {};

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      plugins: [plugin],
      collections: [
        defineCollection({ slug: "wo_notes", fields: [text({ name: "t" })] }),
      ],
    });
    await userWhoMay(t, PERSON, "read", ["wo_notes"]);
    const credentials = liveCliCredentials();
    const signIn = await credentials.signIn({ userId: PERSON, machine: null });
    if (!signIn.ok) throw new Error(signIn.reason);
    const from = await credentials.verify(signIn.accessToken, "command");
    if (!from.ok) throw new Error(from.reason);
    const pass = await credentials.issueAgentPass({
      from: from.credential,
      agentName: "Docs Agent",
      machine: null,
    });
    if (!pass.ok) throw new Error(pass.reason);
    // A marked key is let in only while AI access is on.
    recordAILock({ environment: {} });
    await t.getService("metaService").upsert(AI_ACCESS_META_KEY, {
      changeId: "a-key-at-a-route",
      level: "full",
      changedAt: new Date().toISOString(),
      changedBy: null,
      via: "settings",
    });
    const marked = await t.getService("apiKeyService").createApiKey(PERSON, {
      name: "an agent's key",
      tokenType: "read-only",
      expiresIn: "30d",
      forAgent: true,
    });
    expect(marked.meta.forAgent).toBe(true);
    tokens.agentKey = marked.key;
    tokens.signIn = signIn.accessToken;
    tokens.pass = pass.accessToken;
    tokens.session = await signAccessToken(
      buildClaims({
        userId: PERSON,
        email: `${PERSON}@example.test`,
        name: PERSON,
        image: null,
        roleIds: [],
        sessionEpoch: 0,
      }),
      process.env.NEXTLY_SECRET ?? ""
    );
  }, 300_000);
  afterAll(async () => {
    await t?.destroy();
    forgetAILock();
  });

  const ask = async (headers: Record<string, string>) => {
    const path = "plugins/@test/who/who";
    const response = await createDynamicHandlers().POST(
      new Request(`http://localhost/api/${path}`, {
        method: "POST",
        headers: { origin: "http://localhost", ...headers },
      }),
      { params: Promise.resolve({ params: path.split("/") }) }
    );
    return { status: response.status, body: (await response.json()) as object };
  };
  const inCookie = (token = "") =>
    ask({
      cookie: `nextly_session=${token}; nextly_csrf=${CSRF}`,
      "x-csrf-token": CSRF,
    });

  it.each(["pass", "signIn"])("%s is no sign-in there", async name => {
    const token = tokens[name] ?? "";
    expect((await ask({ authorization: `Bearer ${token}` })).status).toBe(401);
    expect((await inCookie(token)).status).toBe(401);
  });

  it("knows an agent's key as an API key, never as the person", async () => {
    expect(
      await ask({ authorization: `Bearer ${tokens.agentKey ?? ""}` })
    ).toEqual({ status: 200, body: { as: "api-key" } });
    expect((await inCookie(tokens.agentKey)).status).toBe(401);
  });

  it("lets the person's own session in (control)", async () => {
    expect(await inCookie(tokens.session)).toEqual({
      status: 200,
      body: { as: "session" },
    });
  });
});
