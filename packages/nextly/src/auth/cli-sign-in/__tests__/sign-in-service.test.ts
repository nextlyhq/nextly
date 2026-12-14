/**
 * The command line's two ways of signing in, from start to tokens.
 *
 * Browser: the command line starts a sign-in with a PKCE challenge and its
 * loopback address; the signed-in person approves it on the site's page; the
 * browser carries a one-use code back to the loopback listener; the command
 * line exchanges it with its verifier.
 *
 * Phone: the command line starts a sign-in and shows a short code and a
 * link; the person, signed in on another device, enters or follows the code,
 * compares it and approves; the command line, polling, receives its tokens
 * once.
 *
 * Both run against the real credential service over its memory store, so the
 * tokens a sign-in hands out are checked as the command door would check
 * them.
 */
import { createHash, randomBytes } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import { memoryCliCredentialStore } from "../../cli-credentials/__tests__/memory-store";
import {
  createCliCredentialService,
  type CliCredentialService,
} from "../../cli-credentials/service";
import {
  CLI_SIGN_IN_LIFETIMES,
  createCliSignInService,
  type CliSignInService,
} from "../service";
import { newUserCode } from "../user-code";

import {
  memoryCliSignInRequestStore,
  type MemoryCliSignInRequestStore,
} from "./memory-request-store";

const secret = "fixture-".repeat(6);
const person = "user-1";
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const redirectUri = "http://127.0.0.1:49152/callback";
const state = "state-of-the-command-line-0123";
const details = {
  machine: "work-laptop",
  system: "macOS 15",
  place: "Lahore, PK",
};

let clock: number;
let phoneOn: boolean;
let codes: string[];
let store: MemoryCliSignInRequestStore;
let credentials: CliCredentialService;
let accounts: ReturnType<typeof memoryCliCredentialStore>["accounts"];
let service: CliSignInService;

beforeEach(() => {
  clock = Date.UTC(2026, 10, 30, 10, 0, 0);
  phoneOn = true;
  codes = [];
  store = memoryCliSignInRequestStore();
  const credentialStore = memoryCliCredentialStore();
  accounts = credentialStore.accounts;
  credentials = createCliCredentialService({ store: credentialStore, secret });
  service = createCliSignInService({
    store,
    credentials,
    secret,
    phoneSignInAllowed: () => phoneOn,
    now: () => clock,
    // Draws from `codes` first, so a test can make two sign-ins meet.
    newUserCode: () => codes.shift() ?? newUserCode(),
  });
});

/** Start a browser sign-in and approve it; the redirect the browser follows. */
async function approvedBrowserSignIn() {
  const started = await service.startBrowser({
    codeChallenge: challenge,
    redirectUri,
    state,
    ...details,
  });
  if (!started.ok) throw new Error(started.reason);
  const approved = await service.approveBrowser({
    requestId: started.requestId,
    userId: person,
  });
  if (!approved.ok) throw new Error(approved.reason);
  const redirect = new URL(approved.redirect);
  return {
    requestId: started.requestId,
    redirect,
    code: redirect.searchParams.get("code") ?? "",
  };
}

describe("a browser sign-in", () => {
  it("shows the page what is asking, and hands tokens for the approver to the command line's verifier", async () => {
    const started = await service.startBrowser({
      codeChallenge: challenge,
      redirectUri,
      state,
      ...details,
    });
    if (!started.ok) throw new Error(started.reason);
    expect(started.expiresAt.getTime()).toBe(
      clock + CLI_SIGN_IN_LIFETIMES.requestMs
    );

    const shown = await service.describeBrowser(started.requestId);
    expect(shown).toEqual({
      ok: true,
      details: {
        flow: "browser",
        ...details,
        userCode: null,
        startedAt: new Date(clock),
        expiresAt: started.expiresAt,
      },
    });

    const approved = await service.approveBrowser({
      requestId: started.requestId,
      userId: person,
    });
    if (!approved.ok) throw new Error(approved.reason);
    const redirect = new URL(approved.redirect);
    expect(`${redirect.origin}${redirect.pathname}`).toBe(redirectUri);
    expect(redirect.searchParams.get("state")).toBe(state);

    const exchanged = await service.exchange({
      requestId: started.requestId,
      code: redirect.searchParams.get("code") ?? "",
      codeVerifier: verifier,
    });
    if (!exchanged.ok) throw new Error(exchanged.reason);
    expect(exchanged.userId).toBe(person);
    const verified = await credentials.verify(
      exchanged.tokens.accessToken,
      "command"
    );
    expect(verified).toMatchObject({
      ok: true,
      credential: {
        userId: person,
        purpose: "cli-sign-in",
        machine: details.machine,
      },
    });
  });

  it("finishes once: the same code exchanged again is refused", async () => {
    const { requestId, code } = await approvedBrowserSignIn();
    expect(
      (await service.exchange({ requestId, code, codeVerifier: verifier })).ok
    ).toBe(true);
    expect(
      await service.exchange({ requestId, code, codeVerifier: verifier })
    ).toEqual({
      ok: false,
      reason: "spent",
    });
  });

  it("makes one sign-in when two exchanges of the same code race", async () => {
    const { requestId, code } = await approvedBrowserSignIn();
    const results = await Promise.all([
      service.exchange({ requestId, code, codeVerifier: verifier }),
      service.exchange({ requestId, code, codeVerifier: verifier }),
    ]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(results.find(result => !result.ok)).toEqual({
      ok: false,
      reason: "spent",
    });
    // Whatever the losing exchange was issued is ended, not left live.
    expect(await credentials.listFor(person)).toHaveLength(1);
  });

  it("leaves an approved sign-in to finish on a retry when issuing its credential fails", async () => {
    let failNext = true;
    const flaky: CliCredentialService = {
      ...credentials,
      signIn: async input => {
        if (failNext) {
          failNext = false;
          throw new Error("the credential insert lost its connection");
        }
        return credentials.signIn(input);
      },
    };
    service = createCliSignInService({
      store,
      credentials: flaky,
      secret,
      phoneSignInAllowed: () => phoneOn,
      now: () => clock,
    });
    const { requestId, code } = await approvedBrowserSignIn();
    await expect(
      service.exchange({ requestId, code, codeVerifier: verifier })
    ).rejects.toThrow("lost its connection");
    const retried = await service.exchange({
      requestId,
      code,
      codeVerifier: verifier,
    });
    expect(retried.ok).toBe(true);
    expect(await credentials.listFor(person)).toHaveLength(1);
  });

  it("refuses a code without the command line's verifier, and the code is then spent", async () => {
    const { requestId, code } = await approvedBrowserSignIn();
    const other = randomBytes(32).toString("base64url");
    expect(
      await service.exchange({ requestId, code, codeVerifier: other })
    ).toEqual({
      ok: false,
      reason: "invalid",
    });
    // Whoever had the code without the verifier took it from the command
    // line, which now starts again rather than racing them.
    expect(
      (await service.exchange({ requestId, code, codeVerifier: verifier })).ok
    ).toBe(false);
  });

  it("refuses a made-up code and leaves the real one working", async () => {
    const { requestId, code } = await approvedBrowserSignIn();
    const madeUp = randomBytes(32).toString("base64url");
    expect(
      await service.exchange({
        requestId,
        code: madeUp,
        codeVerifier: verifier,
      })
    ).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(
      (await service.exchange({ requestId, code, codeVerifier: verifier })).ok
    ).toBe(true);
  });

  it("refuses an exchange before anyone approved", async () => {
    const started = await service.startBrowser({
      codeChallenge: challenge,
      redirectUri,
      state,
      ...details,
    });
    if (!started.ok) throw new Error(started.reason);
    expect(
      await service.exchange({
        requestId: started.requestId,
        code: "x".repeat(43),
        codeVerifier: verifier,
      })
    ).toEqual({ ok: false, reason: "invalid" });
  });

  it("ends after its minutes: no approval and no exchange past them", async () => {
    const started = await service.startBrowser({
      codeChallenge: challenge,
      redirectUri,
      state,
      ...details,
    });
    if (!started.ok) throw new Error(started.reason);
    clock += CLI_SIGN_IN_LIFETIMES.requestMs;
    expect(await service.describeBrowser(started.requestId)).toEqual({
      ok: false,
      reason: "expired",
    });
    expect(
      await service.approveBrowser({
        requestId: started.requestId,
        userId: person,
      })
    ).toEqual({
      ok: false,
      reason: "expired",
    });

    clock -= CLI_SIGN_IN_LIFETIMES.requestMs;
    const { requestId, code } = await approvedBrowserSignIn();
    clock += CLI_SIGN_IN_LIFETIMES.requestMs;
    expect(
      await service.exchange({ requestId, code, codeVerifier: verifier })
    ).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("is decided once: a second approval, and a page opened after the first, are refused", async () => {
    const { requestId } = await approvedBrowserSignIn();
    expect(
      await service.approveBrowser({ requestId, userId: "user-2" })
    ).toEqual({
      ok: false,
      reason: "decided",
    });
    expect(await service.describeBrowser(requestId)).toEqual({
      ok: false,
      reason: "decided",
    });
  });

  it("sends a denial back to the command line, which then cannot finish", async () => {
    const started = await service.startBrowser({
      codeChallenge: challenge,
      redirectUri,
      state,
      ...details,
    });
    if (!started.ok) throw new Error(started.reason);
    const denied = await service.denyBrowser(started.requestId);
    if (!denied.ok) throw new Error(denied.reason);
    const redirect = new URL(denied.redirect);
    expect(redirect.searchParams.get("error")).toBe("access_denied");
    expect(redirect.searchParams.get("state")).toBe(state);
    expect(redirect.searchParams.has("code")).toBe(false);
    expect(
      await service.approveBrowser({
        requestId: started.requestId,
        userId: person,
      })
    ).toEqual({
      ok: false,
      reason: "decided",
    });
  });

  it.each([
    [
      "a redirect off this machine",
      { redirectUri: "http://evil.example:49152/callback" },
    ],
    [
      "a redirect by host name",
      { redirectUri: "http://localhost:49152/callback" },
    ],
    ["a challenge that is not a SHA-256", { codeChallenge: "plain-verifier" }],
    ["no state", { state: "" }],
    [
      "a state with characters a URL would change",
      { state: "a b&c=d<>" + "x".repeat(16) },
    ],
  ])("refuses to start with %s", async (_case, change) => {
    const started = await service.startBrowser({
      codeChallenge: challenge,
      redirectUri,
      state,
      ...details,
      ...change,
    });
    expect(started).toEqual({ ok: false, reason: "invalid" });
    expect(store.rows.size).toBe(0);
  });

  it("refuses an approved sign-in for a person deactivated before the exchange", async () => {
    const { requestId, code } = await approvedBrowserSignIn();
    accounts.set(person, { isActive: false, sessionEpoch: 0 });
    expect(
      await service.exchange({ requestId, code, codeVerifier: verifier })
    ).toEqual({
      ok: false,
      reason: "account",
    });
  });

  it("refuses an approved sign-in once the approver's sessions are ended before the exchange", async () => {
    // Ending a person's sessions moves their session epoch: an approval made
    // before it must not turn into a sign-in after it.
    const { requestId, code } = await approvedBrowserSignIn();
    accounts.set(person, { isActive: true, sessionEpoch: 1 });
    expect(
      await service.exchange({ requestId, code, codeVerifier: verifier })
    ).toEqual({
      ok: false,
      reason: "account",
    });
    expect(await credentials.listFor(person)).toEqual([]);
  });

  it("records the approver's session epoch with the approval", async () => {
    accounts.set(person, { isActive: true, sessionEpoch: 4 });
    const { requestId } = await approvedBrowserSignIn();
    expect(store.rows.get(requestId)?.approverSessionEpoch).toBe(4);
    const { code: phoneCode } = await (async () => {
      codes.push("BCDFGHJK");
      const started = await service.startPhone(details);
      if (!started.ok) throw new Error(started.reason);
      return { code: started.userCode };
    })();
    await service.approvePhone({ userCode: phoneCode, userId: person });
    const phoneRow = [...store.rows.values()].find(row => row.flow === "phone");
    expect(phoneRow?.approverSessionEpoch).toBe(4);
  });

  it("judges an approval by the time after its lookup, so a lookup that outlasts the sign-in decides nothing", async () => {
    const started = await service.startBrowser({
      codeChallenge: challenge,
      redirectUri,
      state,
      ...details,
    });
    if (!started.ok) throw new Error(started.reason);
    // The lookup itself takes the sign-in past its end.
    const slow = {
      ...store,
      find: async (id: string) => {
        const row = await store.find(id);
        clock = started.expiresAt.getTime() + 1;
        return row;
      },
    };
    service = createCliSignInService({
      store: slow,
      credentials,
      secret,
      phoneSignInAllowed: () => phoneOn,
      now: () => clock,
    });
    expect(
      await service.approveBrowser({
        requestId: started.requestId,
        userId: person,
      })
    ).toEqual({ ok: false, reason: "expired" });
    expect(store.rows.get(started.requestId)?.approvedBy).toBeNull();
  });

  it("keeps the code and the challenge's answer out of storage", async () => {
    const { requestId, code } = await approvedBrowserSignIn();
    const stored = JSON.stringify([...store.rows.values()]);
    expect(stored).not.toContain(code);
    expect(stored).not.toContain(verifier);
    expect(store.rows.get(requestId)?.exchangeCodeHash).toMatch(
      /^[0-9a-f]{64}$/
    );
  });
});

describe("what the page shows of the device", () => {
  it.each([
    [
      "a line break, which could pass for the page's own words",
      "laptop\nApprove now",
    ],
    ["a name longer than any machine's", "m".repeat(101)],
    [
      "a right-to-left override, which shows its letters in another order",
      "laptop‮evorppa",
    ],
    ["an isolate, which reorders what follows it", "⁧laptop"],
    ["a zero-width space, which hides inside a word", "lap​top"],
    [
      "a line separator, which breaks the line as \\n does",
      "laptop Approve now",
    ],
  ])("drops %s", async (_case, machine) => {
    const started = await service.startBrowser({
      codeChallenge: challenge,
      redirectUri,
      state,
      ...details,
      machine,
    });
    if (!started.ok) throw new Error(started.reason);
    const shown = await service.describeBrowser(started.requestId);
    expect(shown.ok && shown.details.machine).toBeNull();
  });
});

describe("a phone sign-in", () => {
  async function startedPhone() {
    const started = await service.startPhone(details);
    if (!started.ok) throw new Error(started.reason);
    return started;
  }

  it("matches the typed code to the sign-in, shows it to compare, and hands the tokens to the poll once", async () => {
    codes.push("BCDFGHJK");
    const started = await startedPhone();
    expect(started.userCode).toBe("BCDF-GHJK");
    expect(started.intervalSeconds).toBe(
      CLI_SIGN_IN_LIFETIMES.pollIntervalSeconds
    );
    expect(await service.poll(started.pollToken)).toEqual({
      ok: true,
      status: "pending",
    });

    const found = await service.findPhone("bcdf ghjk");
    expect(found).toEqual({
      ok: true,
      details: {
        flow: "phone",
        ...details,
        userCode: "BCDF-GHJK",
        startedAt: new Date(clock),
        expiresAt: started.expiresAt,
      },
    });

    expect(
      await service.approvePhone({ userCode: "BCDF-GHJK", userId: person })
    ).toEqual({ ok: true });
    const polled = await service.poll(started.pollToken);
    if (!polled.ok || polled.status !== "signed-in")
      throw new Error("not signed in");
    expect(polled.userId).toBe(person);
    expect(
      await credentials.verify(polled.tokens.accessToken, "command")
    ).toMatchObject({ ok: true });

    expect(await service.poll(started.pollToken)).toEqual({
      ok: false,
      reason: "spent",
    });
  });

  it("refuses the poll once the approver's sessions are ended after the approval", async () => {
    codes.push("BCDFGHJK");
    const started = await startedPhone();
    await service.approvePhone({ userCode: "BCDFGHJK", userId: person });
    accounts.set(person, { isActive: true, sessionEpoch: 1 });
    expect(await service.poll(started.pollToken)).toEqual({
      ok: false,
      reason: "account",
    });
    expect(await credentials.listFor(person)).toEqual([]);
  });

  it("makes one sign-in when two polls race after the approval", async () => {
    codes.push("BCDFGHJK");
    const started = await startedPhone();
    await service.approvePhone({ userCode: "BCDFGHJK", userId: person });
    const results = await Promise.all([
      service.poll(started.pollToken),
      service.poll(started.pollToken),
    ]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(results.find(result => !result.ok)).toEqual({
      ok: false,
      reason: "spent",
    });
  });

  it("is a code used once: once approved it finds nothing and approves nothing", async () => {
    codes.push("BCDFGHJK");
    await startedPhone();
    expect(
      (await service.approvePhone({ userCode: "BCDFGHJK", userId: person })).ok
    ).toBe(true);
    expect(await service.findPhone("BCDFGHJK")).toEqual({
      ok: false,
      reason: "not-found",
    });
    expect(
      await service.approvePhone({ userCode: "BCDFGHJK", userId: "user-2" })
    ).toEqual({
      ok: false,
      reason: "not-found",
    });
  });

  it("is a code valid for minutes: expired, it finds nothing and the poll says so", async () => {
    codes.push("BCDFGHJK");
    const started = await startedPhone();
    clock += CLI_SIGN_IN_LIFETIMES.requestMs;
    expect(await service.findPhone("BCDFGHJK")).toEqual({
      ok: false,
      reason: "not-found",
    });
    expect(
      await service.approvePhone({ userCode: "BCDFGHJK", userId: person })
    ).toEqual({
      ok: false,
      reason: "not-found",
    });
    expect(await service.poll(started.pollToken)).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("finds nothing for a wrong code", async () => {
    codes.push("BCDFGHJK");
    await startedPhone();
    expect(await service.findPhone("BCDFGHJX")).toEqual({
      ok: false,
      reason: "not-found",
    });
    expect(await service.findPhone("not a code")).toEqual({
      ok: false,
      reason: "not-found",
    });
  });

  it("tells the poll of a denial, and never signs in after it", async () => {
    codes.push("BCDFGHJK");
    const started = await startedPhone();
    expect(await service.denyPhone("BCDFGHJK")).toEqual({ ok: true });
    expect(await service.poll(started.pollToken)).toEqual({
      ok: false,
      reason: "denied",
    });
  });

  it("refuses a poll token made up around a real sign-in's id", async () => {
    const started = await startedPhone();
    const [id] = started.pollToken.split(".");
    const forged = `${id}.${randomBytes(32).toString("base64url")}`;
    expect(await service.poll(forged)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(await service.poll("garbage")).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("draws another code when the first is held by a live sign-in", async () => {
    codes.push("BCDFGHJK", "BCDFGHJK", "CDFGHJKL");
    const first = await startedPhone();
    const second = await startedPhone();
    expect(first.userCode).toBe("BCDF-GHJK");
    expect(second.userCode).toBe("CDFG-HJKL");
  });

  it("keeps the code and the poll token out of storage", async () => {
    codes.push("BCDFGHJK");
    const started = await startedPhone();
    const stored = JSON.stringify([...store.rows.values()]);
    expect(stored).not.toContain("BCDFGHJK");
    expect(stored).not.toContain(started.pollToken.split(".")[1]);
  });

  describe("with phone sign-in turned off in the site's configuration", () => {
    it("refuses to start one", async () => {
      phoneOn = false;
      expect(await service.startPhone(details)).toEqual({
        ok: false,
        reason: "phone-sign-in-off",
      });
      expect(store.rows.size).toBe(0);
    });

    it("refuses one started before it was turned off, at every step", async () => {
      codes.push("BCDFGHJK");
      const started = await startedPhone();
      phoneOn = false;
      const off = { ok: false, reason: "phone-sign-in-off" };
      expect(await service.findPhone("BCDFGHJK")).toEqual(off);
      expect(
        await service.approvePhone({ userCode: "BCDFGHJK", userId: person })
      ).toEqual(off);
      expect(await service.poll(started.pollToken)).toEqual(off);
    });

    it("leaves browser sign-in working", async () => {
      phoneOn = false;
      const { requestId, code } = await approvedBrowserSignIn();
      expect(
        (await service.exchange({ requestId, code, codeVerifier: verifier })).ok
      ).toBe(true);
    });
  });
});

describe("the two flows' records", () => {
  it("are not interchangeable: a browser sign-in's id polls nothing, a phone's describes nothing", async () => {
    const browser = await service.startBrowser({
      codeChallenge: challenge,
      redirectUri,
      state,
      ...details,
    });
    const phone = await service.startPhone(details);
    if (!browser.ok || !phone.ok) throw new Error("not started");
    const [phoneId] = phone.pollToken.split(".");
    expect(await service.describeBrowser(phoneId)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(
      await service.approveBrowser({ requestId: phoneId, userId: person })
    ).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(
      await service.poll(
        `${browser.requestId}.${randomBytes(32).toString("base64url")}`
      )
    ).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("are swept once ended", async () => {
    await service.startPhone(details);
    clock += CLI_SIGN_IN_LIFETIMES.requestMs + 1;
    await service.startPhone(details);
    expect(store.rows.size).toBe(1);
  });
});
