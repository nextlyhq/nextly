/**
 * A credential asked about by its id, with no token presented, over a memory store: refused for
 * everything its door refuses its token for, and for what a door meets only at a renewal.
 *
 * What separates a correct answer from a plausible broken one: a sign-in unused past its idle end
 * still standing (its row is neither revoked nor past its last day), an id of another kind or
 * another person's taken for the one asked about, and a pass that records nothing of what its
 * person allowed let through.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { CLI_CREDENTIAL_LIFETIMES } from "../purposes";
import { createCliCredentialService, credentialRefusal } from "../service";

import { askedBy, CLIENT, EXCHANGE, PLUGIN } from "./ai-app-client";
import {
  credentialOf,
  memoryCliCredentialStore,
  signedIn,
  type MemoryCliCredentialStore,
} from "./memory-store";

const AUDIENCE = "https://site.example/admin/api/mcp";

let store: MemoryCliCredentialStore;
let signInId: string;
let passId: string;
let appId: string;

beforeEach(async () => {
  store = memoryCliCredentialStore();
  const service = createCliCredentialService({
    store,
    secret: "fixture-".repeat(6),
  });
  const signIn = await signedIn(service, { userId: "u1", machine: null });
  signInId = signIn.credentialId;
  const pass = await service.issueAgentPass({
    from: await credentialOf(service, signIn.accessToken),
    agentName: null,
    machine: null,
  });
  if (!pass.ok) throw new Error("pass refused");
  passId = pass.credentialId;
  const consent = await service.beginAiAppConsent({
    userId: "u1",
    connectionId: "connection-1",
    appName: null,
    audience: AUDIENCE,
    ...CLIENT,
    issuedBy: PLUGIN,
    sessionEpoch: 0,
  });
  if (!consent.ok) throw new Error("consent refused");
  const app = await service.issueAiAppPass(
    consent.grantCode,
    EXCHANGE,
    askedBy(AUDIENCE)
  );
  if (!app.ok) throw new Error("exchange refused");
  appId = app.credentialId;
});

const signIn = (now = Date.now()) =>
  credentialRefusal(
    store,
    { id: signInId, purpose: "cli-sign-in", userId: "u1" },
    now
  );
const pass = () =>
  credentialRefusal(
    store,
    { id: passId, purpose: "agent-pass", userId: "u1" },
    Date.now()
  );
const app = () =>
  credentialRefusal(
    store,
    { id: appId, purpose: "ai-app-pass", userId: "u1" },
    Date.now()
  );

describe("a credential asked about by its id", () => {
  it("stands while its door would take its token (control)", async () => {
    expect([await signIn(), await pass(), await app()]).toEqual([
      null,
      null,
      null,
    ]);
  });

  it("has ended once unused past its idle end, though its last day is weeks off", async () => {
    const idle = Date.now() + CLI_CREDENTIAL_LIFETIMES.signInIdleMs;
    expect(await signIn(idle - 60_000)).toBeNull();
    expect(await signIn(idle + 60_000)).toBe("expired");
  });

  it("is refused with the sign-in it came from, and with its person's sessions", async () => {
    await store.revoke({ id: signInId }, Date.now(), "revoked");
    expect(await pass()).toBe("revoked");
    // An AI app's pass comes from no sign-in.
    expect(await app()).toBeNull();
    store.accounts.set("u1", { isActive: true, sessionEpoch: 1 });
    expect(await app()).toBe("account");
  });

  it("is refused for another kind's id, another person's, or one that isn't there", async () => {
    for (const asked of [
      { id: passId, purpose: "cli-sign-in", userId: "u1" },
      { id: signInId, purpose: "cli-sign-in", userId: "u2" },
      { id: "gone", purpose: "cli-sign-in", userId: "u1" },
    ] as const) {
      expect(await credentialRefusal(store, asked, Date.now())).toBe("invalid");
    }
  });

  it("is refused for an AI app's pass that doesn't record what its person allowed", async () => {
    const row = store.rows.get(appId);
    if (row === undefined) throw new Error("no such pass");
    row.ceiling = null;
    expect(await app()).toBe("invalid");
  });
});
