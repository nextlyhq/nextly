/**
 * An AI-app pass on a memory store and a fake clock: what each step takes
 * and refuses, apart from the database.
 *
 * - Its access token lasts 15 minutes, never to the pass's 90-day end.
 * - A consent is begun only for the person signed in on the request, and
 *   only on a session signed at their current epoch.
 * - The one-use code and the refresh token are each taken only where they
 *   belong, and neither kind of refresh token is read as the other's: a CLI
 *   sign-in's at the AI-app pass's renewal, or an AI-app pass's at the CLI's.
 * - The AI apps' door takes no CLI credential.
 * - A token is accepted only for the audience its pass was consented for,
 *   and a check answers when it expires.
 * - Revoking by token ends the connection for a token of this site's own,
 *   and changes nothing for anything else.
 * - A plugin checks, ends and revokes only passes for audiences it
 *   registered; another plugin's change nothing.
 * - What the person allowed is recorded with the pass and answered by a
 *   check; a consent that names no valid ceiling is refused.
 * - A pass answers only to the plugin that issued it, even once another
 *   plugin serves its audience, and one that records no issuer or no ceiling
 *   answers to nobody, though its connection can still be ended.
 * - While the site's AI access is off, or cannot be read, no pass is begun,
 *   issued, accepted or renewed, with a reason of its own given only to a
 *   code or token that is good; nothing is spent or ended by that, and the
 *   same one works once it is back on. Ending and revoking always work.
 * - The same holds for a person the site does not let connect AI apps, with
 *   another reason, and AI access off is answered first when both hold.
 * - The audience registry closes, and refuses a registration after.
 *
 * The database store, the account events and the replays are tested on
 * every dialect in `ai-app-pass.integration.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getNextlyLogger,
  setNextlyLogger,
} from "../../../observability/logger";
import { signAccessToken } from "../../jwt/sign";
import type { PluginAiAccess } from "../../plugin-ai-access";
import { aiAppAudiences, createAiAppPasses } from "../ai-app-passes";
import { aiAppPassIdOf } from "../access-claims";
import { createCliCredentialService } from "../service";

import {
  askedBy,
  CEILING,
  CLIENT,
  CLIENT_ID,
  CODE_VERIFIER,
  EXCHANGE,
  PLUGIN,
  REDIRECT_URI,
  RENEWAL,
} from "./ai-app-client";
import { memoryCliCredentialStore, signedIn } from "./memory-store";

// A fixture signing key: long enough for HS256, plainly not a real one.
const SECRET = "fixture-".repeat(6);
const MINUTE = 60 * 1000;
const START = new Date("2026-11-27T09:00:00.000Z");
// The resource the passes are consented for, and another door's.
const AUDIENCE = "https://site.example/admin/api/mcp";
const OTHER_AUDIENCE = "https://site.example/admin/api/other-door";
/** The site's configured address, as `NEXT_PUBLIC_APP_URL` gives it. */
const SITE = "https://site.example";

/** The consent page's POST, as the plugin's route receives it. */
const consentPost = () =>
  new Request("http://site/admin/api/consent", { method: "POST" });

function setup(
  options: {
    signedInAs?: string | null;
    csrfValid?: boolean;
    /** The epoch the signed-in session was signed at; zero when left out. */
    sessionEpoch?: number;
  } = {}
) {
  const signedInAs =
    options.signedInAs === undefined ? "u1" : options.signedInAs;
  const store = memoryCliCredentialStore();
  store.roles.set("u1", ["role-editor"]);
  const service = createCliCredentialService({ store, secret: SECRET });
  const audiences = aiAppAudiences();
  // How the site's settings answer, for a test to change between calls.
  const site = { aiAccess: aiOn, mayConnect: anyone };
  const passes = createAiAppPasses({
    plugin: PLUGIN,
    aiAccess: () => site.aiAccess(),
    mayConnect: userId => site.mayConnect(userId),
    credentials: () => service,
    currentSession: async () =>
      signedInAs === null
        ? null
        : { id: signedInAs, sessionEpoch: options.sessionEpoch ?? 0 },
    verifyCsrf: async () => ({ valid: options.csrfValid !== false }),
    audiences: () => audiences,
    siteOrigin: () => SITE,
  });
  passes.registerAudience("/admin/api/mcp");
  return { store, service, passes, audiences, site };
}

/** The site's AI access setting on and unpaused, as the passes ask for it. */
const aiOn = async (): Promise<PluginAiAccess> => ({
  level: "full",
  paused: false,
});

/** A site that lets everybody connect AI apps, as the passes ask it. */
const anyone = async (_userId: string): Promise<boolean> => true;

/**
 * Another plugin with the capability, over the same token service and
 * audience registry, serving a door of its own at `OTHER_AUDIENCE`.
 */
function otherPlugin(setUp: ReturnType<typeof setup>) {
  const passes = createAiAppPasses({
    plugin: "@other/ai-door",
    aiAccess: aiOn,
    mayConnect: anyone,
    credentials: () => setUp.service,
    currentSession: async () => ({ id: "u1", sessionEpoch: 0 }),
    verifyCsrf: async () => ({ valid: true }),
    audiences: () => setUp.audiences,
    siteOrigin: () => SITE,
  });
  passes.registerAudience("/admin/api/other-door");
  return passes;
}

/**
 * A plugin named `plugin` on the same site after a later start, where it is
 * the one that registered `AUDIENCE`: the same stored passes, another boot's
 * audience registry.
 */
function laterHolder(setUp: ReturnType<typeof setup>, plugin: string) {
  const audiences = aiAppAudiences();
  const passes = createAiAppPasses({
    plugin,
    aiAccess: aiOn,
    mayConnect: anyone,
    credentials: () => setUp.service,
    currentSession: async () => ({ id: "u1", sessionEpoch: 0 }),
    verifyCsrf: async () => ({ valid: true }),
    audiences: () => audiences,
    siteOrigin: () => SITE,
  });
  expect(passes.registerAudience("/admin/api/mcp")).toBe(AUDIENCE);
  return passes;
}

/** A consent and its exchange, through `ctx.auth.aiAppPasses`. */
async function connect(
  passes: ReturnType<typeof setup>["passes"],
  connectionId = "connection-1"
) {
  const consent = await passes.beginConsent(consentPost(), {
    connectionId,
    appName: "An AI app",
    audience: AUDIENCE,
    ...CLIENT,
  });
  if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
  const issued = await passes.issue(consent.grantCode, EXCHANGE);
  if (!issued.ok) throw new Error(`exchange refused: ${issued.reason}`);
  return { consent, issued };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("an AI-app pass's access token", () => {
  it("lasts 15 minutes, not to the pass's 90-day end", async () => {
    const { passes } = setup();
    const { issued } = await connect(passes);
    expect(issued.accessTokenExpiresAt.getTime()).toBe(
      START.getTime() + 15 * MINUTE
    );
    vi.setSystemTime(START.getTime() + 15 * MINUTE);
    expect(
      await passes.check(issued.accessToken, { audience: AUDIENCE })
    ).toEqual({
      ok: false,
      reason: "expired",
    });
  });
});

describe("a consent", () => {
  it("is begun for the person signed in on the request, with the roles they hold", async () => {
    const { passes, store } = setup();
    const { consent } = await connect(passes);
    const row = store.rows.get(consent.credentialId);
    expect(row).toMatchObject({
      purpose: "ai-app-pass",
      door: "ai-app",
      userId: "u1",
      connectionId: "connection-1",
      allowedByRoles: ["role-editor"],
      agentName: "An AI app",
      audience: AUDIENCE,
      clientId: CLIENT_ID,
      redirectUri: REDIRECT_URI,
      scope: "content:read",
      ceiling: CEILING,
      issuedBy: PLUGIN,
    });
  });

  it("is refused without a signed-in person, and records nothing", async () => {
    const { passes, store } = setup({ signedInAs: null });
    expect(
      await passes.beginConsent(consentPost(), {
        connectionId: "connection-1",
        audience: AUDIENCE,
        ...CLIENT,
      })
    ).toEqual({ ok: false, reason: "account" });
    expect(store.rows.size).toBe(0);
  });

  it("is refused for a person who is not active", async () => {
    const { passes, store } = setup();
    store.accounts.set("u1", { isActive: false, sessionEpoch: 0 });
    expect(
      await passes.beginConsent(consentPost(), {
        connectionId: "connection-1",
        audience: AUDIENCE,
        ...CLIENT,
      })
    ).toEqual({ ok: false, reason: "account" });
    expect(store.rows.size).toBe(0);
  });

  it("is refused for a session signed before the person's sessions were ended, and records nothing", async () => {
    // The session was signed at epoch 0 and the person's sessions were ended
    // since, on another instance, moving them to 1. The session check is
    // cached for a few seconds, so it can still admit the old session; the
    // consent must not found a pass on it.
    const { passes, store } = setup({ sessionEpoch: 0 });
    store.accounts.set("u1", { isActive: true, sessionEpoch: 1 });
    expect(
      await passes.beginConsent(consentPost(), {
        connectionId: "connection-1",
        audience: AUDIENCE,
        ...CLIENT,
      })
    ).toEqual({ ok: false, reason: "account" });
    expect(store.rows.size).toBe(0);
  });

  it("is begun for a session signed at the person's current epoch, and records it", async () => {
    // The control: the same person, signed in again since, consents.
    const { passes, store } = setup({ sessionEpoch: 1 });
    store.accounts.set("u1", { isActive: true, sessionEpoch: 1 });
    const consent = await passes.beginConsent(consentPost(), {
      connectionId: "connection-1",
      audience: AUDIENCE,
      ...CLIENT,
    });
    if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
    expect(store.rows.get(consent.credentialId)?.sessionEpoch).toBe(1);
  });

  it("is refused by the token service without the session's epoch", async () => {
    // No caller can found a pass on a session whose epoch it did not carry.
    const { service, store } = setup();
    expect(
      await service.beginAiAppConsent({
        userId: "u1",
        connectionId: "connection-1",
        appName: null,
        audience: AUDIENCE,
        ...CLIENT,
        issuedBy: PLUGIN,
        sessionEpoch: undefined as unknown as number,
      })
    ).toEqual({ ok: false, reason: "account" });
    expect(store.rows.size).toBe(0);
  });

  it("is refused for a connection id that is empty or longer than its column", async () => {
    const { passes, store } = setup();
    // 33 "é" are 33 characters but 66 UTF-8 bytes: the column holds 64
    // bytes on MySQL, so the limit counts bytes on every database.
    for (const connectionId of ["", "c".repeat(65), "é".repeat(33)]) {
      expect(
        await passes.beginConsent(consentPost(), {
          connectionId,
          audience: AUDIENCE,
          ...CLIENT,
        })
      ).toEqual({ ok: false, reason: "invalid" });
    }
    expect(store.rows.size).toBe(0);
  });
});

describe("each code and token is taken only where it belongs", () => {
  it("takes the one-use code only at the exchange, and leaves it usable there", async () => {
    const { passes } = setup();
    const consent = await passes.beginConsent(consentPost(), {
      connectionId: "connection-1",
      audience: AUDIENCE,
      ...CLIENT,
    });
    if (!consent.ok) throw new Error("consent refused");
    expect(await passes.rotate(consent.grantCode, RENEWAL)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect((await passes.issue(consent.grantCode, EXCHANGE)).ok).toBe(true);
  });

  it("takes the refresh token only at a renewal, and leaves it usable there", async () => {
    const { passes } = setup();
    const { issued } = await connect(passes);
    expect(await passes.issue(issued.refreshToken, EXCHANGE)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect((await passes.rotate(issued.refreshToken, RENEWAL)).ok).toBe(true);
  });

  it("reads neither kind of refresh token as the other's", async () => {
    const { service, passes, store } = setup();
    const { issued } = await connect(passes);
    const signIn = await signedIn(service, { userId: "u1", machine: null });

    expect(await service.renew(issued.refreshToken)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(await passes.rotate(signIn.refreshToken, RENEWAL)).toEqual({
      ok: false,
      reason: "invalid",
    });
    // Neither refusal ended anything: both still renew.
    expect([...store.rows.values()].every(row => row.revokedAt === null)).toBe(
      true
    );
    expect((await service.renew(signIn.refreshToken)).ok).toBe(true);
    expect((await passes.rotate(issued.refreshToken, RENEWAL)).ok).toBe(true);
  });

  it("refuses a CLI sign-in at the AI apps' door", async () => {
    const { service, passes } = setup();
    const signIn = await signedIn(service, { userId: "u1", machine: null });
    expect(
      await passes.check(signIn.accessToken, { audience: AUDIENCE })
    ).toEqual({
      ok: false,
      reason: "wrong-door",
    });
  });
});

describe("whose calls a token's are, told without the database", () => {
  it("is the pass's own id, the same after a renewal, and none for any other token", async () => {
    const { passes, service } = setup();
    const { issued } = await connect(passes);
    const idOf = (token: string, audience = AUDIENCE) =>
      aiAppPassIdOf(token, audience, SECRET);
    expect(await idOf(issued.accessToken)).toBe(issued.credentialId);
    const renewed = await passes.rotate(issued.refreshToken, RENEWAL);
    if (!renewed.ok) throw new Error(renewed.reason);
    expect(await idOf(renewed.accessToken)).toBe(issued.credentialId);

    // For another door, by another signer, of another kind, or no token at all.
    expect(await idOf(issued.accessToken, OTHER_AUDIENCE)).toBeNull();
    expect(
      await aiAppPassIdOf(issued.accessToken, AUDIENCE, "other-".repeat(8))
    ).toBeNull();
    const signIn = await signedIn(service, { userId: "u1", machine: null });
    expect(await idOf(signIn.accessToken)).toBeNull();
    expect(await idOf("not.a.token")).toBeNull();
    vi.setSystemTime(new Date(START.getTime() + 16 * MINUTE));
    expect(await idOf(renewed.accessToken)).toBeNull();
  });
});

describe("the audience", () => {
  it("accepts a token only at the audience its pass was consented for", async () => {
    const { passes } = setup();
    const { issued } = await connect(passes);
    expect(
      await passes.check(issued.accessToken, { audience: OTHER_AUDIENCE })
    ).toEqual({ ok: false, reason: "invalid" });
    expect(
      await passes.check(issued.accessToken, { audience: AUDIENCE })
    ).toMatchObject({ ok: true, pass: { audience: AUDIENCE } });
  });

  it("refuses a token signed with no audience, and one asked about with none", async () => {
    const { passes, service } = setup();
    const { issued } = await connect(passes);
    // The pass's own id and person, signed by the site but with no `aud`.
    const unaimed = await signAccessToken(
      { sub: "u1", cid: issued.credentialId },
      SECRET,
      900,
      "aiAppPass"
    );
    expect(await passes.check(unaimed, { audience: AUDIENCE })).toEqual({
      ok: false,
      reason: "invalid",
    });
    // The door's generic check names no audience, so it never accepts one.
    expect(await service.verify(issued.accessToken, "ai-app")).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("is refused by the token service when empty or longer than its column", async () => {
    const { service, store } = setup();
    // 300 "é" are 300 characters but 600 UTF-8 bytes, over the 512 bytes
    // the column holds on MySQL.
    for (const audience of [
      "",
      "a".repeat(513),
      `https://a.example/${"é".repeat(300)}`,
    ]) {
      expect(
        await service.beginAiAppConsent({
          userId: "u1",
          connectionId: "connection-1",
          appName: null,
          audience,
          ...CLIENT,
          issuedBy: PLUGIN,
          sessionEpoch: 0,
        })
      ).toEqual({ ok: false, reason: "invalid" });
    }
    expect(store.rows.size).toBe(0);
  });
});

describe("a check", () => {
  it("answers when the access token expires", async () => {
    const { passes } = setup();
    const { issued } = await connect(passes);
    const checked = await passes.check(issued.accessToken, {
      audience: AUDIENCE,
    });
    if (!checked.ok) throw new Error(`check refused: ${checked.reason}`);
    expect(checked.pass.expiresAt.getTime()).toBe(
      issued.accessTokenExpiresAt.getTime()
    );
    expect(checked.pass.expiresAt.getTime()).toBe(
      START.getTime() + 15 * MINUTE
    );
  });
});

describe("revoking by token", () => {
  it("ends the connection by its refresh token, and its access token with it", async () => {
    const { passes, store } = setup();
    const { issued } = await connect(passes);
    const other = await connect(passes, "connection-2");

    await passes.revoke(issued.refreshToken);

    expect(
      await passes.check(issued.accessToken, { audience: AUDIENCE })
    ).toEqual({ ok: false, reason: "revoked" });
    expect(store.rows.get(issued.credentialId)?.revokedReason).toBe(
      "connection-revoked"
    );
    expect(
      (await passes.check(other.issued.accessToken, { audience: AUDIENCE })).ok
    ).toBe(true);
  });

  it("ends the connection by its access token", async () => {
    const { passes, store } = setup();
    const { issued } = await connect(passes);
    await passes.revoke(issued.accessToken);
    expect(store.rows.get(issued.credentialId)?.revokedReason).toBe(
      "connection-revoked"
    );
  });

  it("changes nothing for a value that is not one of this site's AI-app tokens", async () => {
    const { service, passes, store } = setup();
    const { issued } = await connect(passes);
    const signIn = await signedIn(service, { userId: "u1", machine: null });
    // A token of the pass's shape and id, but not one the site made.
    const madeUp = `nxapp_${issued.credentialId}.1.${"a".repeat(43)}.${"b".repeat(43)}`;
    for (const value of [
      "",
      "garbage",
      "a.b.c",
      madeUp,
      signIn.accessToken,
      signIn.refreshToken,
    ]) {
      await expect(passes.revoke(value)).resolves.toBeUndefined();
    }
    expect([...store.rows.values()].every(row => row.revokedAt === null)).toBe(
      true
    );
    expect(
      (await passes.check(issued.accessToken, { audience: AUDIENCE })).ok
    ).toBe(true);
  });
});

describe("another plugin's passes", () => {
  it("are refused by its check, even naming their audience", async () => {
    const setUp = setup();
    const { issued } = await connect(setUp.passes);
    const other = otherPlugin(setUp);
    expect(
      await other.check(issued.accessToken, { audience: AUDIENCE })
    ).toEqual({ ok: false, reason: "invalid" });
    // The control: the plugin that registered the audience accepts it.
    expect(
      (await setUp.passes.check(issued.accessToken, { audience: AUDIENCE })).ok
    ).toBe(true);
  });

  it("are not ended by its end, which changes nothing quietly", async () => {
    const setUp = setup();
    const { issued, consent } = await connect(setUp.passes);
    const other = otherPlugin(setUp);
    await expect(
      other.end({ connectionId: "connection-1" })
    ).resolves.toBeUndefined();
    expect(setUp.store.rows.get(consent.credentialId)?.revokedAt).toBeNull();
    expect(
      (await setUp.passes.check(issued.accessToken, { audience: AUDIENCE })).ok
    ).toBe(true);
    expect((await setUp.passes.rotate(issued.refreshToken, RENEWAL)).ok).toBe(
      true
    );
  });

  it("are not revoked by its revoke, by any of their tokens", async () => {
    const setUp = setup();
    const { issued, consent } = await connect(setUp.passes);
    const other = otherPlugin(setUp);
    await other.revoke(issued.accessToken);
    await other.revoke(issued.refreshToken);
    expect(setUp.store.rows.get(consent.credentialId)?.revokedAt).toBeNull();
    expect(
      (await setUp.passes.check(issued.accessToken, { audience: AUDIENCE })).ok
    ).toBe(true);
    // The control: the plugin that owns the pass ends it by the same token.
    await setUp.passes.revoke(issued.refreshToken);
    expect(setUp.store.rows.get(consent.credentialId)?.revokedReason).toBe(
      "connection-revoked"
    );
  });

  it("are not exchanged by its issue, which ends nothing", async () => {
    // A plugin that somehow holds another's code and verifier is refused
    // like an unknown code, and the code stays good for its own door: a
    // foreign redeemer must not be able to end another plugin's connection.
    const setUp = setup();
    const consent = await setUp.passes.beginConsent(consentPost(), {
      connectionId: "connection-1",
      audience: AUDIENCE,
      ...CLIENT,
    });
    if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
    const other = otherPlugin(setUp);
    expect(await other.issue(consent.grantCode, EXCHANGE)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(setUp.store.rows.get(consent.credentialId)?.revokedAt).toBeNull();
    // The control: the plugin that owns the code exchanges it.
    expect((await setUp.passes.issue(consent.grantCode, EXCHANGE)).ok).toBe(
      true
    );
  });

  it("are not renewed by its rotate, which ends nothing", async () => {
    const setUp = setup();
    const { issued, consent } = await connect(setUp.passes);
    const other = otherPlugin(setUp);
    expect(await other.rotate(issued.refreshToken, RENEWAL)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(setUp.store.rows.get(consent.credentialId)?.revokedAt).toBeNull();
    // The control: the owner renews with the same, still unspent, token.
    expect((await setUp.passes.rotate(issued.refreshToken, RENEWAL)).ok).toBe(
      true
    );
  });

  it("leave the plugin's own passes to it: it ends its own connection", async () => {
    const setUp = setup();
    const other = otherPlugin(setUp);
    const mine = await connect(setUp.passes);
    const theirs = await other.beginConsent(consentPost(), {
      connectionId: "their-connection",
      audience: OTHER_AUDIENCE,
      ...CLIENT,
    });
    if (!theirs.ok) throw new Error(`consent refused: ${theirs.reason}`);

    await other.end({ connectionId: "their-connection" });

    expect(setUp.store.rows.get(theirs.credentialId)?.revokedReason).toBe(
      "connection-revoked"
    );
    expect(
      setUp.store.rows.get(mine.consent.credentialId)?.revokedAt
    ).toBeNull();
  });
});

describe("the one-use code is bound to the app that asked for it", () => {
  /** A victim's consent, its code not yet exchanged. */
  async function consented(passes: ReturnType<typeof setup>["passes"]) {
    const consent = await passes.beginConsent(consentPost(), {
      connectionId: "victim-connection",
      audience: AUDIENCE,
      ...CLIENT,
    });
    if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
    return consent;
  }

  it("issues with the app's own verifier, client and redirect address", async () => {
    const { passes } = setup();
    const consent = await consented(passes);
    expect((await passes.issue(consent.grantCode, EXCHANGE)).ok).toBe(true);
  });

  it("refuses another verifier with a victim's code, and ends the victim's connection", async () => {
    const { passes, store } = setup();
    const consent = await consented(passes);
    const attacker = "attacker-verifier-".repeat(3).slice(0, 43);
    expect(attacker).not.toBe(CODE_VERIFIER);

    expect(
      await passes.issue(consent.grantCode, {
        ...EXCHANGE,
        codeVerifier: attacker,
      })
    ).toMatchObject({ ok: false, reason: "invalid" });
    expect(store.rows.get(consent.credentialId)?.revokedReason).toBe(
      "binding-mismatch"
    );
    // The victim's own valid exchange is refused too: the code is spent.
    expect((await passes.issue(consent.grantCode, EXCHANGE)).ok).toBe(false);
  });

  it("refuses another client or another redirect address, and ends the connection", async () => {
    for (const wrong of [
      { ...EXCHANGE, clientId: "https://evil.example/client.json" },
      { ...EXCHANGE, redirectUri: `${REDIRECT_URI}x` },
      { ...EXCHANGE, codeVerifier: "short" },
    ]) {
      const { passes, store } = setup();
      const consent = await consented(passes);
      expect(await passes.issue(consent.grantCode, wrong)).toMatchObject({
        ok: false,
        reason: "invalid",
      });
      expect(store.rows.get(consent.credentialId)?.revokedReason).toBe(
        "binding-mismatch"
      );
    }
  });

  it("is refused at consent without an S256 challenge, client or redirect address", async () => {
    const { passes, store } = setup();
    for (const wrong of [
      { ...CLIENT, codeChallenge: "plain-challenge" },
      { ...CLIENT, clientId: "" },
      { ...CLIENT, redirectUri: "" },
      { ...CLIENT, scope: "s".repeat(1025) },
    ]) {
      expect(
        await passes.beginConsent(consentPost(), {
          connectionId: "connection-1",
          audience: AUDIENCE,
          ...wrong,
        })
      ).toEqual({ ok: false, reason: "invalid" });
    }
    expect(store.rows.size).toBe(0);
  });
});

describe("what a plugin with a record of its own is told", () => {
  const of = (endedNow: boolean) => ({
    connectionId: "connection-1",
    userId: "u1",
    clientId: CLIENT_ID,
    endedNow,
  });

  it("when a pass ends unused: 30 days after its renewal, never past its 90 days", async () => {
    const { passes } = setup();
    const day = 24 * 60 * MINUTE;
    const { issued } = await connect(passes);
    expect(issued.unusedEndsAt.getTime()).toBe(START.getTime() + 30 * day);
    vi.setSystemTime(START.getTime() + 29 * day);
    const second = await passes.rotate(issued.refreshToken, RENEWAL);
    if (!second.ok) throw new Error(second.reason);
    expect(second.unusedEndsAt.getTime()).toBe(START.getTime() + 59 * day);
    vi.setSystemTime(START.getTime() + 58 * day);
    const third = await passes.rotate(second.refreshToken, RENEWAL);
    if (!third.ok) throw new Error(third.reason);
    vi.setSystemTime(START.getTime() + 80 * day);
    const last = await passes.rotate(third.refreshToken, RENEWAL);
    if (!last.ok) throw new Error(last.reason);
    expect(last.unusedEndsAt).toEqual(last.passEndsAt);
  });

  it("which connection a reused token was of, whoever presents it, and that only the first return ended it", async () => {
    const { passes } = setup();
    const { consent, issued } = await connect(passes);
    const renewed = await passes.rotate(issued.refreshToken, RENEWAL);
    if (!renewed.ok) throw new Error(renewed.reason);
    // Named by the client the pass was issued to, not the one presenting it.
    const asAnother = { clientId: "https://evil.example/client.json" };
    expect(await passes.rotate(issued.refreshToken, asAnother)).toEqual({
      ok: false,
      reason: "reused",
      over: of(true),
    });
    for (const again of [
      await passes.rotate(issued.refreshToken, RENEWAL),
      await passes.issue(consent.grantCode, EXCHANGE),
    ]) {
      expect(again).toEqual({ ok: false, reason: "reused", over: of(false) });
    }
    expect(await passes.rotate(renewed.refreshToken, RENEWAL)).toEqual({
      ok: false,
      reason: "revoked",
      over: of(false),
    });
  });

  it("which connection is over for its person, its age or its holder", async () => {
    const inactive = setup();
    const first = await connect(inactive.passes);
    inactive.store.accounts.set("u1", { isActive: false, sessionEpoch: 0 });
    expect(
      await inactive.passes.rotate(first.issued.refreshToken, RENEWAL)
    ).toEqual({ ok: false, reason: "account", over: of(true) });

    const roleLost = setup();
    const second = await connect(roleLost.passes);
    roleLost.store.roles.set("u1", []);
    expect(
      await roleLost.passes.rotate(second.issued.refreshToken, RENEWAL)
    ).toEqual({ ok: false, reason: "account", over: of(true) });

    const stolen = setup();
    const third = await connect(stolen.passes);
    expect(
      await stolen.passes.rotate(third.issued.refreshToken, {
        clientId: "https://evil.example/client.json",
      })
    ).toEqual({ ok: false, reason: "invalid", over: of(true) });

    const old = setup();
    const fourth = await connect(old.passes);
    vi.setSystemTime(START.getTime() + 30 * 24 * 60 * MINUTE);
    expect(
      await old.passes.rotate(fourth.issued.refreshToken, RENEWAL)
    ).toEqual({ ok: false, reason: "expired", over: of(false) });
  });

  it("nothing of a connection for a token this site never issued", async () => {
    const { passes, store } = setup();
    const { issued } = await connect(passes);
    // The known credential's id with another secret part.
    const made = `${issued.refreshToken.slice(0, -6)}AAAAAA`;
    expect(made).not.toBe(issued.refreshToken);
    expect(await passes.rotate(made, RENEWAL)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(store.rows.get(issued.credentialId)?.revokedAt).toBeNull();
  });
});

describe("the pass's client and scope", () => {
  it("are answered by check and rotate", async () => {
    const { passes } = setup();
    const { issued } = await connect(passes);
    expect(issued).toMatchObject({
      clientId: CLIENT_ID,
      scope: "content:read",
    });
    expect(
      await passes.check(issued.accessToken, { audience: AUDIENCE })
    ).toMatchObject({
      ok: true,
      pass: { clientId: CLIENT_ID, scope: "content:read" },
    });
    expect(await passes.rotate(issued.refreshToken, RENEWAL)).toMatchObject({
      ok: true,
      clientId: CLIENT_ID,
      scope: "content:read",
    });
  });

  it("refuses a renewal by another client, and ends the connection", async () => {
    const { passes, store } = setup();
    const { issued } = await connect(passes);
    expect(
      await passes.rotate(issued.refreshToken, {
        clientId: "https://evil.example/client.json",
      })
    ).toMatchObject({ ok: false, reason: "invalid" });
    expect(store.rows.get(issued.credentialId)?.revokedReason).toBe(
      "binding-mismatch"
    );
    expect((await passes.rotate(issued.refreshToken, RENEWAL)).ok).toBe(false);
    expect(
      await passes.check(issued.accessToken, { audience: AUDIENCE })
    ).toEqual({ ok: false, reason: "revoked" });
  });
});

describe("what the person allowed", () => {
  /** A consent naming `ceiling`, whatever it is. */
  const allowing = (
    passes: ReturnType<typeof setup>["passes"],
    ceiling: unknown
  ) =>
    passes.beginConsent(consentPost(), {
      connectionId: "connection-1",
      audience: AUDIENCE,
      ...CLIENT,
      ceiling: ceiling as typeof CEILING,
    });

  it("is recorded in one form and answered by the check", async () => {
    const { passes, store } = setup();
    const consent = await allowing(passes, {
      collections: ["posts", "pages"],
      level: "draft",
    });
    if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
    const ceiling = { level: "draft", collections: ["pages", "posts"] };
    expect(store.rows.get(consent.credentialId)?.ceiling).toEqual(ceiling);
    const issued = await passes.issue(consent.grantCode, EXCHANGE);
    if (!issued.ok) throw new Error(`exchange refused: ${issued.reason}`);
    const checked = await passes.check(issued.accessToken, {
      audience: AUDIENCE,
    });
    expect(checked.ok && checked.pass.ceiling).toEqual(ceiling);
  });

  it("names no collections in the check when the person named none", async () => {
    const { passes } = setup();
    const consent = await allowing(passes, { level: "read" });
    if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
    const issued = await passes.issue(consent.grantCode, EXCHANGE);
    if (!issued.ok) throw new Error(`exchange refused: ${issued.reason}`);
    const checked = await passes.check(issued.accessToken, {
      audience: AUDIENCE,
    });
    expect(checked.ok && checked.pass.ceiling).toStrictEqual({ level: "read" });
  });

  it("refuses a consent that names no ceiling, or one core does not know, and records nothing", async () => {
    const { passes, store } = setup();
    for (const ceiling of [
      undefined,
      null,
      { level: "publish" },
      { level: "read", collections: [] },
      { level: "read", operations: ["site.read"] },
    ]) {
      expect(await allowing(passes, ceiling)).toEqual({
        ok: false,
        reason: "invalid",
      });
    }
    expect(store.rows.size).toBe(0);
  });
});

describe("the plugin that issued a pass", () => {
  it("is the only one it answers to, even once another plugin serves its audience", async () => {
    const setUp = setup();
    const { issued, consent } = await connect(setUp.passes);
    const later = laterHolder(setUp, "@other/ai-door");
    const refusal = { ok: false, reason: "invalid" };

    expect(
      await later.check(issued.accessToken, { audience: AUDIENCE })
    ).toEqual(refusal);
    expect(await later.rotate(issued.refreshToken, RENEWAL)).toEqual(refusal);
    // Each of these ends the connection when its own plugin meets it: the
    // spent code, and a refresh token from another client.
    expect(await later.issue(consent.grantCode, EXCHANGE)).toEqual(refusal);
    expect(
      await later.rotate(issued.refreshToken, {
        clientId: "https://evil.example/client.json",
      })
    ).toEqual(refusal);
    expect(setUp.store.rows.get(consent.credentialId)?.revokedAt).toBeNull();
    // The control: the plugin that issued it, at the same later start.
    const same = laterHolder(setUp, PLUGIN);
    expect(
      (await same.check(issued.accessToken, { audience: AUDIENCE })).ok
    ).toBe(true);
    expect((await same.rotate(issued.refreshToken, RENEWAL)).ok).toBe(true);
  });

  it("is the only one that ends or revokes it, even once another plugin serves its audience", async () => {
    const setUp = setup();
    const { issued, consent } = await connect(setUp.passes);
    const later = laterHolder(setUp, "@other/ai-door");

    await later.end({ connectionId: "connection-1" });
    await later.revoke(issued.accessToken);
    await later.revoke(issued.refreshToken);
    expect(setUp.store.rows.get(consent.credentialId)?.revokedAt).toBeNull();

    // The control: the plugin that issued it, at the same later start.
    await laterHolder(setUp, PLUGIN).end({ connectionId: "connection-1" });
    expect(setUp.store.rows.get(consent.credentialId)?.revokedReason).toBe(
      "connection-revoked"
    );
  });

  it("is refused by the token service when another is named, at the pass's own audience", async () => {
    const { passes, service, store } = setup();
    const { issued, consent } = await connect(passes);
    const other = askedBy(AUDIENCE, "@other/ai-door");
    expect(
      await service.verifyAiAppPass(issued.accessToken, {
        audience: AUDIENCE,
        plugin: other.plugin,
      })
    ).toEqual({ ok: false, reason: "invalid" });
    expect(
      await service.renewAiAppPass(issued.refreshToken, RENEWAL, other)
    ).toEqual({ ok: false, reason: "invalid" });
    expect(store.rows.get(consent.credentialId)?.revokedAt).toBeNull();
  });

  it("is named by core, and never by what the plugin passes at consent", async () => {
    const { passes, store } = setup();
    const named = { ...CLIENT, issuedBy: "@other/ai-door" };
    const consent = await passes.beginConsent(consentPost(), {
      connectionId: "connection-1",
      audience: AUDIENCE,
      ...named,
    });
    if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
    expect(store.rows.get(consent.credentialId)?.issuedBy).toBe(PLUGIN);
  });
});

describe("a pass that records no issuer or no ceiling", () => {
  it.each(["issuedBy", "ceiling"] as const)(
    "is refused without its %s, ending nothing, and its connection can still be ended",
    async missing => {
      const { passes, store } = setup();
      const { issued, consent } = await connect(passes);
      const row = store.rows.get(consent.credentialId);
      if (!row) throw new Error("the pass was not stored");
      row[missing] = null;
      const refusal = { ok: false, reason: "invalid" };

      expect(
        await passes.check(issued.accessToken, { audience: AUDIENCE })
      ).toEqual(refusal);
      expect(await passes.rotate(issued.refreshToken, RENEWAL)).toEqual(
        refusal
      );
      // The spent code, whose return ends the connection of a pass that
      // records both.
      expect(await passes.issue(consent.grantCode, EXCHANGE)).toEqual(refusal);
      expect(row.revokedAt).toBeNull();

      await passes.end({ connectionId: "connection-1" });
      expect(row.revokedReason).toBe("connection-revoked");
    }
  );

  it.each(["issuedBy", "ceiling"] as const)(
    "is ended by its own token without its %s",
    async missing => {
      const { passes, store } = setup();
      const { issued, consent } = await connect(passes);
      const row = store.rows.get(consent.credentialId);
      if (!row) throw new Error("the pass was not stored");
      row[missing] = null;
      await passes.revoke(issued.refreshToken);
      expect(row.revokedReason).toBe("connection-revoked");
    }
  );
});

describe("a plugin's name on a pass", () => {
  /** A consent begun by a plugin of this name, and the warnings it logged. */
  async function begunBy(plugin: string) {
    const setUp = setup();
    const warn = vi.fn<(payload: object) => void>();
    const before = getNextlyLogger();
    setNextlyLogger({ error: vi.fn(), warn, info: vi.fn(), debug: vi.fn() });
    try {
      const consent = await laterHolder(setUp, plugin).beginConsent(
        consentPost(),
        { connectionId: "connection-1", audience: AUDIENCE, ...CLIENT }
      );
      return { consent, warn, store: setUp.store };
    } finally {
      setNextlyLogger(before);
    }
  }

  it("holds 255 bytes", async () => {
    // 127 "é" are 254 UTF-8 bytes, and one letter more is 255.
    const { consent, warn } = await begunBy(`${"é".repeat(127)}a`);
    expect(consent.ok).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("over 255 bytes can't begin a consent, and the log says why", async () => {
    // 128 "é" are 128 characters but 256 bytes, one more than the column
    // holds on MySQL.
    const { consent, warn, store } = await begunBy("é".repeat(128));
    expect(consent).toEqual({ ok: false, reason: "invalid" });
    expect(store.rows.size).toBe(0);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "ai-app-plugin-name-too-long" })
    );
  });
});

describe("while the site serves a person's AI apps nothing", () => {
  type Site = ReturnType<typeof setup>["site"];
  const away = async () => {
    throw new Error("the database is away");
  };
  const OFF = { ok: false, reason: "ai-access-off" };
  const NOT_ALLOWED = { ok: false, reason: "person-not-allowed" };
  /** Each way a site's settings hold a good pass back, and the reason it gives. */
  const CLOSED: [name: string, close: Partial<Site>, answer: object][] = [
    [
      "its AI access is off",
      { aiAccess: async () => ({ level: "off", paused: false }) },
      OFF,
    ],
    [
      "its agents are paused",
      { aiAccess: async () => ({ level: "off", paused: true }) },
      OFF,
    ],
    ["its AI access cannot be read", { aiAccess: away }, OFF],
    [
      "the person may not connect AI apps",
      { mayConnect: async () => false },
      NOT_ALLOWED,
    ],
    [
      "who may connect AI apps cannot be read",
      { mayConnect: away },
      NOT_ALLOWED,
    ],
    [
      "its AI access is off and the person may not connect either",
      {
        aiAccess: async () => ({ level: "off", paused: false }),
        mayConnect: async () => false,
      },
      OFF,
    ],
  ];
  /** Both settings as they let everything through. */
  const OPEN: Site = { aiAccess: aiOn, mayConnect: anyone };
  let warn: ReturnType<typeof vi.fn<(payload: object) => void>>;
  let before: ReturnType<typeof getNextlyLogger>;
  beforeEach(() => {
    before = getNextlyLogger();
    warn = vi.fn<(payload: object) => void>();
    setNextlyLogger({ error: vi.fn(), warn, info: vi.fn(), debug: vi.fn() });
  });
  afterEach(() => setNextlyLogger(before));

  const begin = (passes: ReturnType<typeof setup>["passes"]) =>
    passes.beginConsent(consentPost(), {
      connectionId: "connection-1",
      audience: AUDIENCE,
      ...CLIENT,
    });

  it.each(CLOSED)(
    "begins no pass and records nothing when %s, and begins one once that is over",
    async (_name, close, held) => {
      const { passes, store, site } = setup();
      Object.assign(site, close);
      expect(await begin(passes)).toEqual(held);
      expect(store.rows.size).toBe(0);
      Object.assign(site, OPEN);
      expect((await begin(passes)).ok).toBe(true);
    }
  );

  it.each(CLOSED)(
    "issues nothing for a good code when %s, and the same code works once that is over",
    async (_name, close, held) => {
      const { passes, store, site } = setup();
      const consent = await begin(passes);
      if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
      const stored = { ...store.rows.get(consent.credentialId) };
      Object.assign(site, close);
      expect(await passes.issue(consent.grantCode, EXCHANGE)).toEqual(held);
      expect(store.rows.get(consent.credentialId)).toEqual(stored);
      Object.assign(site, OPEN);
      expect((await passes.issue(consent.grantCode, EXCHANGE)).ok).toBe(true);
    }
  );

  it.each(CLOSED)(
    "renews and accepts nothing when %s, and the same tokens work once that is over",
    async (_name, close, held) => {
      const { passes, store, site } = setup();
      const { issued, consent } = await connect(passes);
      const stored = { ...store.rows.get(consent.credentialId) };
      const check = () =>
        passes.check(issued.accessToken, { audience: AUDIENCE });
      Object.assign(site, close);
      expect(await check()).toEqual(held);
      expect(await passes.rotate(issued.refreshToken, RENEWAL)).toEqual(held);
      expect(store.rows.get(consent.credentialId)).toEqual(stored);
      Object.assign(site, OPEN);
      expect((await check()).ok).toBe(true);
      expect((await passes.rotate(issued.refreshToken, RENEWAL)).ok).toBe(true);
    }
  );

  it("answers an unknown, foreign, expired, lost or ended token as on an open site, and asks for no setting", async () => {
    /** Each way a token is refused for itself, on a site of its own. */
    const refusals = async (closed: boolean) => {
      const answers: unknown[] = [];
      const site = async () => {
        const setUp = setup();
        const made = await connect(setUp.passes);
        const access = vi.fn(
          async (): Promise<PluginAiAccess> => ({
            level: closed ? "off" : "full",
            paused: false,
          })
        );
        const who = vi.fn(async (_userId: string) => !closed);
        Object.assign(setUp.site, { aiAccess: access, mayConnect: who });
        return { ...setUp, ...made, asked: [access, who] };
      };
      const at = { audience: AUDIENCE };
      const evil = { clientId: "https://evil.example/client.json" };

      const unknown = await site();
      answers.push(
        await unknown.passes.check("not-a-token", at),
        await unknown.passes.rotate("not-a-token", RENEWAL),
        await unknown.passes.issue("not-a-code", EXCHANGE),
        // Of the pass's shape and id, but not one the site made.
        await unknown.passes.rotate(
          `nxapp_${unknown.consent.credentialId}.1.${"a".repeat(43)}.${"b".repeat(43)}`,
          RENEWAL
        )
      );
      const foreign = await site();
      const row = foreign.store.rows.get(foreign.consent.credentialId);
      if (!row) throw new Error("the pass was not stored");
      row.issuedBy = "@other/ai-door";
      answers.push(
        await foreign.passes.check(foreign.issued.accessToken, at),
        await foreign.passes.rotate(foreign.issued.refreshToken, RENEWAL)
      );
      const stolen = await site();
      answers.push(
        await stolen.passes.rotate(stolen.issued.refreshToken, evil),
        stolen.store.rows.get(stolen.consent.credentialId)?.revokedReason
      );
      const spent = await site();
      answers.push(
        await spent.passes.issue(spent.consent.grantCode, EXCHANGE),
        spent.store.rows.get(spent.consent.credentialId)?.revokedReason
      );
      const ended = await site();
      await ended.passes.end({ connectionId: "connection-1" });
      answers.push(
        await ended.passes.check(ended.issued.accessToken, at),
        await ended.passes.rotate(ended.issued.refreshToken, RENEWAL)
      );
      const roleLost = await site();
      roleLost.store.roles.set("u1", []);
      answers.push(
        await roleLost.passes.rotate(roleLost.issued.refreshToken, RENEWAL),
        roleLost.store.rows.get(roleLost.consent.credentialId)?.revokedReason
      );
      const inactive = await site();
      inactive.store.accounts.set("u1", { isActive: false, sessionEpoch: 0 });
      answers.push(
        await inactive.passes.check(inactive.issued.accessToken, at)
      );
      const expired = await site();
      vi.setSystemTime(START.getTime() + 15 * MINUTE);
      answers.push(await expired.passes.check(expired.issued.accessToken, at));
      vi.setSystemTime(START);
      for (const { asked } of [
        unknown,
        foreign,
        stolen,
        spent,
        ended,
        roleLost,
        inactive,
        expired,
      ]) {
        for (const setting of asked) expect(setting).not.toHaveBeenCalled();
      }
      return answers;
    };

    const open = await refusals(false);
    expect(await refusals(true)).toEqual(open);
    // The refusals themselves, so "the same" is not "the same nothing".
    const invalid = { ok: false, reason: "invalid" };
    const revoked = { ok: false, reason: "revoked" };
    expect(open).toMatchObject([
      invalid,
      invalid,
      invalid,
      invalid,
      invalid,
      invalid,
      invalid,
      "binding-mismatch",
      { ok: false, reason: "reused" },
      "refresh-reused",
      revoked,
      revoked,
      { ok: false, reason: "account" },
      "role-lost",
      { ok: false, reason: "account" },
      { ok: false, reason: "expired" },
    ]);
  });

  it.each(CLOSED)(
    "still ends a connection by its id and by its token when %s",
    async (_name, close, held) => {
      const { passes, store, site } = setup();
      const first = await connect(passes);
      const second = await connect(passes, "connection-2");
      Object.assign(site, close);
      await passes.end({ connectionId: "connection-1" });
      await passes.revoke(second.issued.refreshToken);
      for (const { consent } of [first, second]) {
        expect(store.rows.get(consent.credentialId)?.revokedReason).toBe(
          "connection-revoked"
        );
      }
    }
  );

  it("asks for both settings at every call, for the pass's person, keeping no answer", async () => {
    const { passes, site } = setup();
    const access = vi.fn(aiOn);
    const who = vi.fn(anyone);
    Object.assign(site, { aiAccess: access, mayConnect: who });
    const { issued } = await connect(passes);
    await passes.check(issued.accessToken, { audience: AUDIENCE });
    await passes.rotate(issued.refreshToken, RENEWAL);
    // Begin, issue, check and renewal: once each.
    expect(access).toHaveBeenCalledTimes(4);
    expect(who.mock.calls).toEqual([["u1"], ["u1"], ["u1"], ["u1"]]);
  });

  it("says in the log which setting could not be read, and nothing when it was", async () => {
    const { passes, site } = setup();
    Object.assign(site, CLOSED[0][1], { mayConnect: async () => false });
    await begin(passes);
    Object.assign(site, OPEN, { mayConnect: async () => false });
    await begin(passes);
    expect(warn).not.toHaveBeenCalled();
    for (const [closed, named] of [
      [{ aiAccess: away }, "AI access setting"],
      [{ mayConnect: away }, "who may connect AI apps"],
    ] as const) {
      Object.assign(site, OPEN, closed);
      warn.mockClear();
      await begin(passes);
      expect(warn.mock.calls).toEqual([
        [
          expect.objectContaining({
            kind: "ai-access-unreadable",
            plugin: PLUGIN,
            message: expect.stringContaining(named),
          }),
        ],
      ]);
    }
  });

  it("ends the connection of a person who lost a role they held at consent, allowed or not", async () => {
    // Losing the role is a refusal of the pass itself, so it comes first and
    // stays: allowing the person again brings nothing back.
    const { passes, store, site } = setup();
    const { issued, consent } = await connect(passes);
    site.mayConnect = async () => false;
    store.roles.set("u1", []);
    expect(
      await passes.check(issued.accessToken, { audience: AUDIENCE })
    ).toEqual({ ok: false, reason: "account" });
    expect(store.rows.get(consent.credentialId)?.revokedReason).toBe(
      "role-lost"
    );
    site.mayConnect = anyone;
    store.roles.set("u1", ["role-editor"]);
    expect(
      await passes.check(issued.accessToken, { audience: AUDIENCE })
    ).toEqual({ ok: false, reason: "revoked" });
  });

  it("leaves the person's own command line sign-in and agent passes as they are", async () => {
    const { service, site } = setup();
    Object.assign(site, {
      aiAccess: async () => ({ level: "off", paused: false }),
      mayConnect: async () => false,
    });
    const signIn = await signedIn(service, { userId: "u1", machine: null });
    const renewed = await service.renew(signIn.refreshToken);
    if (!renewed.ok) throw new Error(`renewal refused: ${renewed.reason}`);
    const own = await service.verify(renewed.accessToken, "command");
    if (!own.ok) throw new Error(`not let in: ${own.reason}`);
    const pass = await service.issueAgentPass({
      from: own.credential,
      agentName: null,
      machine: null,
    });
    if (!pass.ok) throw new Error(`pass refused: ${pass.reason}`);
    expect((await service.verify(pass.accessToken, "command")).ok).toBe(true);
  });

  it("refuses a forged or signed-out consent as it does while it is on, not naming the setting", async () => {
    const forged = setup({ csrfValid: false });
    Object.assign(forged.site, CLOSED[0][1]);
    expect(await begin(forged.passes)).toEqual({
      ok: false,
      reason: "invalid",
    });
    const signedOut = setup({ signedInAs: null });
    Object.assign(signedOut.site, CLOSED[0][1]);
    expect(await begin(signedOut.passes)).toEqual({
      ok: false,
      reason: "account",
    });
  });

  it.each(["read-only", "drafts", "full"] as const)(
    "is open at %s (control)",
    async level => {
      const { passes, site } = setup();
      site.aiAccess = async () => ({ level, paused: false });
      const { issued } = await connect(passes);
      expect((await passes.rotate(issued.refreshToken, RENEWAL)).ok).toBe(true);
    }
  );
});

describe("asking whether the person on a request may connect AI apps", () => {
  it("answers for the person signed in, as the site has it at each call", async () => {
    const { passes, site } = setup();
    const who = vi.fn(async (_userId: string) => false);
    site.mayConnect = who;
    expect(await passes.mayConnect(consentPost())).toBe(false);
    who.mockResolvedValue(true);
    expect(await passes.mayConnect(consentPost())).toBe(true);
    expect(who.mock.calls).toEqual([["u1"], ["u1"]]);
  });

  it("answers only who: true while AI access is off", async () => {
    const { passes, site } = setup();
    site.aiAccess = async () => ({ level: "off", paused: true });
    expect(await passes.mayConnect(consentPost())).toBe(true);
  });

  it("answers false with nobody signed in, asking nothing of the site", async () => {
    const { passes, site } = setup({ signedInAs: null });
    const who = vi.fn(anyone);
    site.mayConnect = who;
    expect(await passes.mayConnect(consentPost())).toBe(false);
    expect(who).not.toHaveBeenCalled();
  });

  it("throws when it cannot be read, since false would be said of the person", async () => {
    const { passes, site } = setup();
    site.mayConnect = async () => {
      throw new Error("the database is away");
    };
    await expect(passes.mayConnect(consentPost())).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    // And no pass is begun meanwhile.
    expect(
      await passes.beginConsent(consentPost(), {
        connectionId: "connection-1",
        audience: AUDIENCE,
        ...CLIENT,
      })
    ).toEqual({ ok: false, reason: "person-not-allowed" });
  });
});

describe("a consent is begun only on the consent page's own request", () => {
  it("refuses a GET, and records nothing", async () => {
    const { passes, store } = setup();
    expect(
      await passes.beginConsent(new Request("http://site/admin/api/consent"), {
        connectionId: "connection-1",
        audience: AUDIENCE,
        ...CLIENT,
      })
    ).toEqual({ ok: false, reason: "invalid" });
    expect(store.rows.size).toBe(0);
  });

  it("refuses a POST that fails the admin's cross-site check", async () => {
    const { passes, store } = setup({ csrfValid: false });
    expect(
      await passes.beginConsent(consentPost(), {
        connectionId: "connection-1",
        audience: AUDIENCE,
        ...CLIENT,
      })
    ).toEqual({ ok: false, reason: "invalid" });
    expect(store.rows.size).toBe(0);
  });

  it("refuses an audience the plugin did not register", async () => {
    const { passes, store } = setup();
    expect(
      await passes.beginConsent(consentPost(), {
        connectionId: "connection-1",
        audience: OTHER_AUDIENCE,
        ...CLIENT,
      })
    ).toEqual({ ok: false, reason: "invalid" });
    expect(store.rows.size).toBe(0);
  });
});

describe("an audience registry", () => {
  it("gives one audience to one plugin, and refuses a second registrant", () => {
    const audiences = aiAppAudiences();
    audiences.register(PLUGIN, AUDIENCE);
    // The same plugin again is harmless.
    audiences.register(PLUGIN, AUDIENCE);
    expect(() => audiences.register("@other/door", AUDIENCE)).toThrow();
    expect(audiences.owns(PLUGIN, AUDIENCE)).toBe(true);
    expect(audiences.owns("@other/door", AUDIENCE)).toBe(false);
  });

  it("refuses a registration once closed, and keeps what was registered before", () => {
    const audiences = aiAppAudiences();
    audiences.register(PLUGIN, AUDIENCE);
    audiences.close();
    expect(() => audiences.register(PLUGIN, OTHER_AUDIENCE)).toThrow();
    // Even the same audience again: registration has ended.
    expect(() => audiences.register(PLUGIN, AUDIENCE)).toThrow();
    expect(audiences.owns(PLUGIN, AUDIENCE)).toBe(true);
    expect(audiences.owns(PLUGIN, OTHER_AUDIENCE)).toBe(false);
    expect(audiences.heldBy(PLUGIN)).toEqual([AUDIENCE]);
  });

  it("refuses an audience that is not an absolute address", () => {
    const audiences = aiAppAudiences();
    for (const audience of [
      "",
      "not an address",
      `https://a.example/${"p".repeat(512)}`,
      // Fewer than 512 characters, more than 512 UTF-8 bytes.
      `https://a.example/${"é".repeat(300)}`,
    ]) {
      expect(() => audiences.register(PLUGIN, audience)).toThrow();
    }
  });

  it("refuses an absolute address that is not a web address, which no door serves", () => {
    // An audience names the door a token is for, so it is an http(s)
    // address: a javascript:, data: or custom-scheme value is refused.
    const audiences = aiAppAudiences();
    for (const audience of [
      "javascript:alert(1)",
      "data:text/plain,x",
      "mailto:a@b.example",
      "cursor://door",
    ]) {
      expect(() => audiences.register(PLUGIN, audience)).toThrow();
    }
    // The control: both web schemes register.
    expect(() =>
      audiences.register(PLUGIN, "https://a.example/mcp")
    ).not.toThrow();
    expect(() =>
      audiences.register(PLUGIN, "http://localhost:3000/mcp")
    ).not.toThrow();
  });
});

describe("registering a door's address", () => {
  /** A plugin's calls over a fresh registry, on a site served at `origin`. */
  function door(origin: string | null) {
    const store = memoryCliCredentialStore();
    const service = createCliCredentialService({ store, secret: SECRET });
    const audiences = aiAppAudiences();
    return createAiAppPasses({
      plugin: PLUGIN,
      aiAccess: aiOn,
      mayConnect: anyone,
      credentials: () => service,
      currentSession: async () => ({ id: "u1", sessionEpoch: 0 }),
      verifyCsrf: async () => ({ valid: true }),
      audiences: () => audiences,
      siteOrigin: () => origin,
    });
  }

  it("takes the door's path, joins the site's configured address, and answers the address it registered", () => {
    // The plugin cannot know where the site is served; core does, so the
    // plugin hands its path and reads back the one string to use everywhere.
    expect(door(SITE).registerAudience("/admin/api/mcp")).toBe(AUDIENCE);
  });

  it("answers the canonical address: scheme and host in lower case, no default port", () => {
    expect(
      door("HTTPS://Site.Example:443").registerAudience("/admin/api/mcp")
    ).toBe(AUDIENCE);
  });

  it("refuses a path that is not the canonical one, naming none of it as registered", () => {
    const passes = door(SITE);
    for (const path of [
      "admin/api/mcp",
      "/admin/api/mcp/",
      "/admin/api/mcp?door=1",
      "/admin/api/mcp#top",
      "/admin//api/mcp",
      "/admin/./api/mcp",
      "/admin/x/../api/mcp",
      "/admin/api/m%63p",
      "https://site.example/admin/api/mcp",
      "",
    ]) {
      expect(() => passes.registerAudience(path)).toThrow();
    }
  });

  it("registers nothing on a site with no configured address, answering null, and lets the site start", () => {
    // A pass is for one fixed resource (RFC 8707, RFC 9728), and a request's
    // own Host is never trusted as it: with no address the door takes no
    // pass, but nothing throws, so the site still starts.
    expect(door(null).registerAudience("/admin/api/mcp")).toBeNull();
    // A bad path is still refused before the site has an address.
    expect(() => door(null).registerAudience("/admin/api/mcp/")).toThrow();
  });
});
