/**
 * The verifier per purpose: each door accepts only the purposes it is for,
 * and a credential is refused for any purpose but its own. The command door
 * takes CLI sign-ins and agent passes, the AI-app door AI-app passes
 * only, and neither takes an admin session; a CLI credential is no admin
 * session either.
 */
import { describe, expect, it } from "vitest";

import { buildClaims } from "../../jwt/claims";
import { signAccessToken } from "../../jwt/sign";
import { verifyAccessToken } from "../../jwt/verify";
import { createCliCredentialService } from "../service";
import type { CliCredentialRow } from "../store";

import { askedBy, CLIENT, EXCHANGE, PLUGIN } from "./ai-app-client";
import {
  credentialOf,
  memoryCliCredentialStore,
  signedIn,
} from "./memory-store";

// A fixture signing key: long enough for HS256, plainly not a real one.
const SECRET = "fixture-".repeat(6);
// The resource the fixture AI-app pass is consented for.
const AUDIENCE = "https://site.example/admin/api/mcp";

async function setup() {
  const store = memoryCliCredentialStore();
  const service = createCliCredentialService({ store, secret: SECRET });
  const signIn = await signedIn(service, { userId: "u1", machine: null });
  const pass = await service.issueAgentPass({
    from: await credentialOf(service, signIn.accessToken),
    agentName: "Claude Code",
    machine: null,
  });
  if (!pass.ok) throw new Error("pass refused");
  // A real AI-app pass, begun on consent and exchanged for its tokens.
  const consent = await service.beginAiAppConsent({
    userId: "u1",
    connectionId: "connection-1",
    appName: "An AI app",
    audience: AUDIENCE,
    ...CLIENT,
    issuedBy: PLUGIN,
    sessionEpoch: 0,
  });
  if (!consent.ok) throw new Error("consent refused");
  const aiApp = await service.issueAiAppPass(
    consent.grantCode,
    EXCHANGE,
    askedBy(AUDIENCE)
  );
  if (!aiApp.ok) throw new Error("AI-app pass refused");
  const aiAppRow = store.rows.get(aiApp.credentialId);
  if (!aiAppRow) throw new Error("AI-app pass not stored");
  const aiAppToken = aiApp.accessToken;
  const sessionToken = await signAccessToken(
    buildClaims({
      userId: "u1",
      email: "u1@example.com",
      name: "U1",
      image: null,
      roleIds: [],
    }),
    SECRET
  );
  return {
    store,
    service,
    signIn,
    pass,
    aiAppRow,
    aiAppToken,
    sessionToken,
  };
}

describe("the command door", () => {
  it("accepts a CLI sign-in and an agent pass, each as itself", async () => {
    const { service, signIn, pass } = await setup();

    expect(await service.verify(signIn.accessToken, "command")).toEqual({
      ok: true,
      credential: {
        credentialId: signIn.credentialId,
        purpose: "cli-sign-in",
        userId: "u1",
        familyId: signIn.credentialId,
        parentId: null,
        agentName: null,
        machine: null,
        connectionId: null,
        audience: null,
        clientId: null,
        scope: null,
        ceiling: null,
      },
    });
    expect(await service.verify(pass.accessToken, "command")).toMatchObject({
      ok: true,
      credential: {
        credentialId: pass.credentialId,
        purpose: "agent-pass",
        parentId: signIn.credentialId,
        agentName: "Claude Code",
      },
    });
  });

  it("refuses an AI-app pass", async () => {
    const { service, aiAppToken } = await setup();
    expect(await service.verify(aiAppToken, "command")).toEqual({
      ok: false,
      reason: "wrong-door",
    });
  });

  it("refuses an admin session token", async () => {
    const { service, sessionToken } = await setup();
    expect(await service.verify(sessionToken, "command")).toEqual({
      ok: false,
      reason: "invalid",
    });
  });
});

describe("the AI-app door", () => {
  it("accepts an AI-app pass", async () => {
    const { service, aiAppToken, aiAppRow } = await setup();
    expect(
      await service.verifyAiAppPass(aiAppToken, {
        audience: AUDIENCE,
        plugin: PLUGIN,
      })
    ).toMatchObject({
      ok: true,
      credential: {
        credentialId: aiAppRow.id,
        purpose: "ai-app-pass",
        audience: AUDIENCE,
      },
    });
  });

  it("refuses a CLI sign-in and an agent pass", async () => {
    const { service, signIn, pass } = await setup();
    for (const token of [signIn.accessToken, pass.accessToken]) {
      expect(await service.verify(token, "ai-app")).toEqual({
        ok: false,
        reason: "wrong-door",
      });
    }
  });

  it("refuses an admin session token", async () => {
    const { service, sessionToken } = await setup();
    expect(await service.verify(sessionToken, "ai-app")).toEqual({
      ok: false,
      reason: "invalid",
    });
  });
});

describe("a credential presented for a purpose not its own", () => {
  it("is refused when its token names another purpose than its row", async () => {
    const { service, pass } = await setup();
    // An agent pass's id under the sign-in purpose: a pass passed off as the
    // person's own sign-in.
    const relabelled = await signAccessToken(
      { sub: "u1", cid: pass.credentialId },
      SECRET,
      900,
      "cliSignIn"
    );
    expect(await service.verify(relabelled, "command")).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("is refused at a door its row is not for, whatever its token says", async () => {
    const { service, store, aiAppRow } = await setup();
    // An AI-app pass row signed under the agent pass purpose, which the
    // command door takes: the row's own purpose and door still refuse it.
    const asAgent = await signAccessToken(
      { sub: "u1", cid: aiAppRow.id },
      SECRET,
      900,
      "agentPass"
    );
    expect(await service.verify(asAgent, "command")).toEqual({
      ok: false,
      reason: "invalid",
    });
    store.rows.set(aiAppRow.id, { ...aiAppRow, purpose: "agent-pass" });
    expect(await service.verify(asAgent, "command")).toEqual({
      ok: false,
      reason: "wrong-door",
    });
  });

  it("is refused when its token names another person than its row", async () => {
    const { service, signIn } = await setup();
    const otherPerson = await signAccessToken(
      { sub: "u2", cid: signIn.credentialId },
      SECRET,
      900,
      "cliSignIn"
    );
    expect(await service.verify(otherPerson, "command")).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("is refused when signed with another secret", async () => {
    const { service, signIn } = await setup();
    const forged = await signAccessToken(
      { sub: "u1", cid: signIn.credentialId },
      "another-secret-entirely-of-plenty-characters",
      900,
      "cliSignIn"
    );
    expect(await service.verify(forged, "command")).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("is refused when its credential does not exist", async () => {
    const { service } = await setup();
    const unknown = await signAccessToken(
      { sub: "u1", cid: "ncc_ffffffffffffffffffffffffffffffff" },
      SECRET,
      900,
      "cliSignIn"
    );
    expect(await service.verify(unknown, "command")).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("is refused as an admin session", async () => {
    const { signIn, pass, aiAppToken } = await setup();
    for (const token of [signIn.accessToken, pass.accessToken, aiAppToken]) {
      expect(await verifyAccessToken(token, SECRET)).toEqual({
        valid: false,
        reason: "invalid",
      });
    }
  });

  it("for another door is refused by its header, before any row is read", async () => {
    const { signIn, aiAppToken } = await setup();
    const unreadable = {
      ...memoryCliCredentialStore(),
      async find(): Promise<CliCredentialRow[]> {
        throw new Error("the store was read");
      },
    };
    const service = createCliCredentialService({
      store: unreadable,
      secret: SECRET,
    });
    expect(await service.verify(signIn.accessToken, "ai-app")).toEqual({
      ok: false,
      reason: "wrong-door",
    });
    expect(await service.verify(aiAppToken, "command")).toEqual({
      ok: false,
      reason: "wrong-door",
    });
  });

  it("is refused when it is not a token at all", async () => {
    const { service } = await setup();
    for (const token of ["", "not-a-jwt", "a.b.c"]) {
      expect(await service.verify(token, "command")).toEqual({
        ok: false,
        reason: "invalid",
      });
    }
  });
});
