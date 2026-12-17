/**
 * The command line's waiting sign-ins in a real database, on every dialect:
 * both ways of signing in from start to tokens, the stored rows holding
 * hashes only, a code finished once even when two finishes race, a short
 * code held by one live sign-in at a time, and ended sign-ins swept away.
 */
import { createHash, randomBytes } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { CLI_CREDENTIALS_TABLE } from "../../../schemas/cli-credentials";
import { CLI_SIGN_IN_REQUESTS_TABLE } from "../../../schemas/cli-sign-in-requests";
import {
  createCliCredentialService,
  type CliCredentialService,
} from "../../cli-credentials/service";
import { cliCredentialStore } from "../../cli-credentials/store";
import { cliSignInRequestStore } from "../database-store";
import {
  CLI_SIGN_IN_LIFETIMES,
  createCliSignInService,
  type CliSignInService,
} from "../service";
import type { CliSignInRequestRow, CliSignInRequestStore } from "../store";

const SECRET = "an-integration-secret-of-plenty-of-characters";
const PERSON = { id: "cli-sign-in-person", email: "sign-in@example.com" };
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const redirectUri = "http://127.0.0.1:49152/callback";
const state = "state-of-the-command-line-0123";
const device = { machine: "laptop", system: "Darwin 25", place: "Lahore, PK" };

describeEachDialect("the command line's waiting sign-ins", dialect => {
  let current: TestNextly;
  let store: CliSignInRequestStore;
  let credentials: CliCredentialService;
  let clock: number;
  let codes: string[];
  let service: CliSignInService;

  const storedRows = async () =>
    current.adapter.select<Record<string, unknown>>(
      CLI_SIGN_IN_REQUESTS_TABLE,
      {}
    );

  beforeAll(async () => {
    current = await createTestNextly({ dialect });
    await current.adapter.insert("users", {
      id: PERSON.id,
      email: PERSON.email,
      is_active: true,
    });
    store = cliSignInRequestStore(current.adapter);
    credentials = createCliCredentialService({
      store: cliCredentialStore(current.adapter),
      secret: SECRET,
    });
  });
  afterAll(async () => {
    await current?.destroy();
  });
  beforeEach(async () => {
    await current.adapter.delete(CLI_SIGN_IN_REQUESTS_TABLE, {
      and: [{ column: "createdAt", op: ">=", value: 0 }],
    });
    await current.adapter.delete(CLI_CREDENTIALS_TABLE, {
      and: [{ column: "userId", op: "=", value: PERSON.id }],
    });
    // Whole seconds: SQLite and MySQL keep these as integers either way,
    // and a whole second reads back the same on every dialect.
    clock = Math.floor(Date.now() / 1000) * 1000;
    codes = [];
    service = createCliSignInService({
      store,
      credentials,
      secret: SECRET,
      phoneSignInAllowed: () => true,
      now: () => clock,
      newUserCode: () => codes.shift() ?? "BCDFGHJK",
    });
  });

  async function approvedBrowser() {
    const started = await service.startBrowser({
      codeChallenge: challenge,
      redirectUri,
      state,
      ...device,
    });
    if (!started.ok) throw new Error(started.reason);
    const approved = await service.approveBrowser({
      requestId: started.requestId,
      userId: PERSON.id,
    });
    if (!approved.ok) throw new Error(approved.reason);
    const code = new URL(approved.redirect).searchParams.get("code") ?? "";
    return { requestId: started.requestId, code };
  }

  it("signs in through the browser for the approver, keeping only hashes", async () => {
    const { requestId, code } = await approvedBrowser();
    const finished = await service.exchange({
      requestId,
      code,
      codeVerifier: verifier,
    });
    if (!finished.ok) throw new Error(finished.reason);
    expect(
      await credentials.verify(finished.tokens.accessToken, "command")
    ).toMatchObject({ ok: true, credential: { userId: PERSON.id } });

    const [row] = await storedRows();
    expect(row?.exchangeCodeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(code);
    expect(row?.approvedBy).toBe(PERSON.id);
    expect(row?.approverSessionEpoch).toBe(0);
    expect(row?.spentAt).not.toBeNull();
  });

  it("finishes once when two exchanges of the same code race", async () => {
    const { requestId, code } = await approvedBrowser();
    const results = await Promise.all([
      service.exchange({ requestId, code, codeVerifier: verifier }),
      service.exchange({ requestId, code, codeVerifier: verifier }),
    ]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
  });

  it("is decided once when two approvals race", async () => {
    const started = await service.startBrowser({
      codeChallenge: challenge,
      redirectUri,
      state,
      ...device,
    });
    if (!started.ok) throw new Error(started.reason);
    const results = await Promise.all([
      service.approveBrowser({
        requestId: started.requestId,
        userId: PERSON.id,
      }),
      service.denyBrowser(started.requestId),
    ]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
  });

  it("signs in by phone: the code finds the sign-in, and the poll gets its tokens once", async () => {
    codes.push("BCDFGHJK");
    const started = await service.startPhone(device);
    if (!started.ok) throw new Error(started.reason);
    const found = await service.findPhone("bcdf-ghjk");
    expect(found).toMatchObject({
      ok: true,
      details: { flow: "phone", ...device },
    });
    expect(
      await service.approvePhone({ userCode: "BCDFGHJK", userId: PERSON.id })
    ).toEqual({ ok: true });
    const polled = await service.poll(started.pollToken);
    expect(polled).toMatchObject({ ok: true, status: "signed-in" });
    expect(await service.poll(started.pollToken)).toEqual({
      ok: false,
      reason: "spent",
    });
    const stored = JSON.stringify(await storedRows());
    expect(stored).not.toContain("BCDFGHJK");
    expect(stored).not.toContain(started.pollToken.split(".")[1]);
  });

  it("gives a live sign-in's code to no second sign-in, which draws another", async () => {
    codes.push("BCDFGHJK", "BCDFGHJK", "CDFGHJKL");
    const first = await service.startPhone(device);
    const second = await service.startPhone(device);
    expect(first).toMatchObject({ ok: true, userCode: "BCDF-GHJK" });
    expect(second).toMatchObject({ ok: true, userCode: "CDFG-HJKL" });
  });

  it("refuses a step past the sign-in's minutes, and sweeps ended sign-ins", async () => {
    codes.push("BCDFGHJK");
    const started = await service.startPhone(device);
    if (!started.ok) throw new Error(started.reason);
    clock += CLI_SIGN_IN_LIFETIMES.requestMs;
    expect(await service.findPhone("BCDFGHJK")).toEqual({
      ok: false,
      reason: "not-found",
    });
    expect(await service.poll(started.pollToken)).toEqual({
      ok: false,
      reason: "expired",
    });
    clock += 1000;
    expect(await store.sweep(clock)).toBe(1);
    expect(await storedRows()).toEqual([]);
  });

  it("reads back every column as it was written", async () => {
    const row: CliSignInRequestRow = {
      id: "ncr_0123456789abcdef0123456789abcdef",
      flow: "browser",
      codeChallenge: challenge,
      redirectUri,
      state,
      userCodeHash: null,
      pollTokenHash: null,
      ...device,
      createdAt: clock,
      expiresAt: clock + CLI_SIGN_IN_LIFETIMES.requestMs,
      approvedBy: null,
      approvedAt: null,
      approverSessionEpoch: null,
      deniedAt: null,
      exchangeCodeHash: null,
      spentAt: null,
    };
    expect(await store.insert(row)).toBe(true);
    expect(await store.find(row.id)).toEqual(row);
    // The approval's epoch is read back as the number it was written as.
    expect(
      await store.decide(
        row.id,
        {
          approvedBy: PERSON.id,
          approvedAt: clock,
          approverSessionEpoch: 7,
          exchangeCodeHash: null,
        },
        clock
      )
    ).toBe(true);
    expect((await store.find(row.id))?.approverSessionEpoch).toBe(7);
  });
});
