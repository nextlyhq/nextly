/**
 * AI-app passes in a real database, on every dialect, through the token
 * service and `ctx.auth.aiAppPasses` over it:
 *
 * - the store holds only hashes, never a code or a token;
 * - the access token lasts 15 minutes, never the pass's 90 days; the one-use
 *   code lasts 10 minutes; the refresh token is replaced on every use, ends
 *   30 days after its last use, and the pass ends 90 days after consent;
 * - a code or a refresh token presented a second time ends every token of
 *   the connection, and the row records why;
 * - ending the connection, deactivating the person, an administrator setting
 *   their password, and the person losing a role they held at consent (taken
 *   away, or lapsed by its expiry) each refuse the next call;
 * - the audience a pass was consented for is kept on its row and signed
 *   into each access token, through the exchange and every renewal;
 * - revoking by a refresh token ends the connection, access token included;
 * - a plugin checks, ends and revokes only passes for audiences it
 *   registered, decided in the store's own write;
 * - what the person allowed is kept on the row in one form, however many
 *   collections it names, and answered by the check;
 * - the plugin that issued a pass is kept on its row, byte for byte, and no
 *   other plugin checks, renews, ends or revokes it, even at its own audience;
 * - two consents racing for one connection record one pass, and the other is
 *   refused by the connection's unique index rather than failing.
 *
 * No assertion here prints a token or a hash when it fails: each compares
 * them inside the test and asserts on the answer.
 */
import { randomUUID } from "node:crypto";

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

import { getDialectTables } from "../../../database/index";
import {
  updateUserEndingSessions,
  type PasswordWriteTx,
} from "../../../domains/users/services/password-write";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { CLI_CREDENTIALS_TABLE } from "../../../schemas/cli-credentials";
import {
  aiAppAudiences,
  createAiAppPasses,
  type AiAppPasses,
} from "../ai-app-passes";
import { hashRefreshToken, parseRefreshToken } from "../refresh-token";
import {
  createCliCredentialService,
  type AiAppPassTokens,
  type CliCredentialService,
} from "../service";
import { cliCredentialStore, type CliCredentialStore } from "../store";

import {
  askedBy,
  CEILING,
  CLIENT,
  EXCHANGE,
  PLUGIN,
  RENEWAL,
} from "./ai-app-client";

const SECRET = "an-integration-secret-of-plenty-of-characters";
const PERSON = { id: "ai-app-pass-person", email: "ai-app@example.com" };
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const START = new Date("2026-11-27T09:00:00.000Z");
// The resource the passes are consented for: the AI apps' door's address.
const AUDIENCE = "https://site.example/admin/api/mcp";
const IN_AUDIENCE = { audience: AUDIENCE };
/** Another plugin, whose door is served at an address of its own. */
const OTHER_PLUGIN = "@other/ai-door";
const OTHER_AUDIENCE = "https://site.example/admin/api/other-door";

/**
 * `store`, with each read of a connection's passes held until `count` reads
 * have been made: the consents that made them have all read "no pass" before
 * any of them writes, as two requests on two instances can.
 */
function overlapping(
  store: CliCredentialStore,
  count: number
): CliCredentialStore {
  let reads = 0;
  let release: () => void = () => undefined;
  const allRead = new Promise<void>(resolve => {
    release = resolve;
  });
  return {
    ...store,
    async findForConnection(connectionId) {
      const rows = await store.findForConnection(connectionId);
      reads += 1;
      if (reads === count) release();
      await allRead;
      return rows;
    },
  };
}

/** The Drizzle handle's own transaction, as core's services open theirs. */
interface Transactor {
  transaction<T>(work: (tx: PasswordWriteTx) => Promise<T>): Promise<T>;
}

/** Move the fake clock to `ms` after the start. */
function at(ms: number) {
  vi.setSystemTime(START.getTime() + ms);
}

describeEachDialect("AI-app passes", dialect => {
  let current: TestNextly;
  let service: CliCredentialService;
  let passes: AiAppPasses;
  /** Another plugin with the capability, serving `OTHER_AUDIENCE`. */
  let otherPasses: AiAppPasses;
  let roleId: string;

  /** Every stored row, every column, as the adapter reads it. */
  // The rows as stored, read past the store. MySQL keeps the connection id,
  // the audience and the issuing plugin as bytes and may hand them back so;
  // they are decoded as the store decodes them, so each dialect's rows
  // compare as text.
  const storedRows = async () =>
    (
      await current.adapter.select<Record<string, unknown>>(
        CLI_CREDENTIALS_TABLE,
        {}
      )
    ).map(
      // Typed as the row it came from: spreading a record into a literal
      // would keep only the three keys written here, and every other column
      // would read as missing.
      (row): Record<string, unknown> => ({
        ...row,
        connectionId:
          row.connectionId instanceof Uint8Array
            ? new TextDecoder().decode(row.connectionId)
            : row.connectionId,
        audience:
          row.audience instanceof Uint8Array
            ? new TextDecoder().decode(row.audience)
            : row.audience,
        issuedBy:
          row.issuedBy instanceof Uint8Array
            ? new TextDecoder().decode(row.issuedBy)
            : row.issuedBy,
      })
    );
  const storedRow = async (id: string) =>
    (await storedRows()).find(row => row.id === id);

  /** A role assignment for the person, lapsing at `expiresAt` when given. */
  async function assignRole(expiresAt: Date | null): Promise<void> {
    await current.adapter.insert("user_roles", {
      id: randomUUID(),
      userId: PERSON.id,
      roleId,
      expiresAt,
      createdAt: new Date(),
    });
  }

  /**
   * The person's session epoch as it stands, as a session they sign in with
   * now carries it: the tests below raise it, and each consents afresh.
   */
  async function epoch(): Promise<number> {
    const standing = await service.sessionEpochOf(PERSON.id);
    if (standing === null) throw new Error("the person is not active");
    return standing;
  }

  async function removeRoles(): Promise<void> {
    await current.adapter.delete("user_roles", {
      and: [{ column: "userId", op: "=", value: PERSON.id }],
    });
  }

  /**
   * A pass for `connectionId`, consented to as the person and exchanged for
   * its first tokens, as the AI apps' door would do it.
   */
  async function connected(connectionId: string): Promise<AiAppPassTokens> {
    const consent = await service.beginAiAppConsent({
      userId: PERSON.id,
      connectionId,
      appName: "An AI app",
      audience: AUDIENCE,
      ...CLIENT,
      issuedBy: PLUGIN,
      sessionEpoch: await epoch(),
    });
    if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
    const issued = await service.issueAiAppPass(
      consent.grantCode,
      EXCHANGE,
      askedBy(AUDIENCE)
    );
    if (!issued.ok) throw new Error(`exchange refused: ${issued.reason}`);
    return issued;
  }

  beforeAll(async () => {
    current = await createTestNextly({ dialect });
    await current.adapter.insert("users", {
      id: PERSON.id,
      email: PERSON.email,
      is_active: true,
    });
    roleId = `ai-app-pass-role-${dialect}`;
    const now = new Date();
    await current.adapter.insert("roles", {
      id: roleId,
      name: roleId,
      slug: roleId,
      level: 10,
      isSystem: false,
      createdAt: now,
      updatedAt: now,
    });
    service = createCliCredentialService({
      store: cliCredentialStore(current.adapter),
      secret: SECRET,
    });
    const audiences = aiAppAudiences();
    passes = createAiAppPasses({
      plugin: PLUGIN,
      credentials: () => service,
      currentSession: async () => ({
        id: PERSON.id,
        sessionEpoch: await epoch(),
      }),
      verifyCsrf: async () => ({ valid: true }),
      aiAccess: async () => ({ level: "full", paused: false }),
      mayConnect: async () => true,
      audiences: () => audiences,
      siteOrigin: () => "https://site.example",
    });
    expect(passes.registerAudience("/admin/api/mcp")).toBe(AUDIENCE);
    otherPasses = createAiAppPasses({
      plugin: OTHER_PLUGIN,
      credentials: () => service,
      currentSession: async () => ({
        id: PERSON.id,
        sessionEpoch: await epoch(),
      }),
      verifyCsrf: async () => ({ valid: true }),
      aiAccess: async () => ({ level: "full", paused: false }),
      mayConnect: async () => true,
      audiences: () => audiences,
      siteOrigin: () => "https://site.example",
    });
    expect(otherPasses.registerAudience("/admin/api/other-door")).toBe(
      OTHER_AUDIENCE
    );
  });
  afterAll(async () => {
    await current?.destroy();
  });
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(START);
    await current.adapter.delete(CLI_CREDENTIALS_TABLE, {
      and: [{ column: "userId", op: "=", value: PERSON.id }],
    });
    await removeRoles();
    await assignRole(null);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("the stored rows", () => {
    it("hold only a hash of the current refresh token, and nothing of any code or token", async () => {
      const consent = await service.beginAiAppConsent({
        userId: PERSON.id,
        connectionId: "store-connection",
        appName: "An AI app",
        audience: AUDIENCE,
        ...CLIENT,
        issuedBy: PLUGIN,
        sessionEpoch: await epoch(),
      });
      if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
      const issued = await service.issueAiAppPass(
        consent.grantCode,
        EXCHANGE,
        askedBy(AUDIENCE)
      );
      if (!issued.ok) throw new Error(`exchange refused: ${issued.reason}`);
      at(MINUTE);
      const renewed = await service.renewAiAppPass(
        issued.refreshToken,
        RENEWAL,
        askedBy(AUDIENCE)
      );
      if (!renewed.ok) throw new Error(`renewal refused: ${renewed.reason}`);

      const rows = await storedRows();
      expect(rows).toHaveLength(1);
      const [row] = rows;
      // Every secret part of the code and each token, and each one whole.
      const refreshes = [
        consent.grantCode,
        issued.refreshToken,
        renewed.refreshToken,
      ];
      const accesses = [issued.accessToken, renewed.accessToken];
      const secrets = [
        ...refreshes,
        ...accesses,
        ...refreshes.flatMap(token => {
          const parsed = parseRefreshToken(token, "ai-app-pass");
          return parsed ? [parsed.random, parsed.tag] : [];
        }),
        ...accesses.map(token => token.split(".")[2]),
        // The app's PKCE verifier: core keeps only its challenge.
        EXCHANGE.codeVerifier,
      ];
      expect(secrets).toHaveLength(14);
      expect(secrets.every(secret => secret.length >= 32)).toBe(true);
      // The columns holding any of them, by name only, so a failure never
      // prints a secret.
      const holding = Object.entries(row ?? {})
        .filter(([, value]) =>
          secrets.some(secret => String(value).includes(secret))
        )
        .map(([column]) => column);
      expect(holding).toEqual([]);
      // The one hash is the current refresh token's, and it is a hash.
      expect(
        row?.refreshTokenHash === hashRefreshToken(renewed.refreshToken)
      ).toBe(true);
      expect(/^[0-9a-f]{64}$/.test(String(row?.refreshTokenHash))).toBe(true);
      expect(row).toMatchObject({
        purpose: "ai-app-pass",
        door: "ai-app",
        connectionId: "store-connection",
        agentName: "An AI app",
        audience: AUDIENCE,
        refreshGeneration: 2,
      });
      expect(JSON.parse(String(row?.allowedByRoles))).toEqual([roleId]);
    });
  });

  describe("its lifetimes", () => {
    it("gives an access token that lasts 15 minutes, never the pass's 90 days", async () => {
      const issued = await connected("access-connection");
      expect(issued.accessTokenExpiresAt.getTime()).toBe(
        START.getTime() + 15 * MINUTE
      );
      // The token's own `exp` says the same, read from its payload.
      const payload = JSON.parse(
        Buffer.from(
          issued.accessToken.split(".")[1] ?? "",
          "base64url"
        ).toString("utf8")
      ) as { exp?: number };
      expect(payload.exp).toBe((START.getTime() + 15 * MINUTE) / 1000);
      expect(issued.passEndsAt.getTime()).toBe(START.getTime() + 90 * DAY);

      at(15 * MINUTE - 1000);
      expect((await passes.check(issued.accessToken, IN_AUDIENCE)).ok).toBe(
        true
      );
      at(15 * MINUTE);
      expect(await passes.check(issued.accessToken, IN_AUDIENCE)).toEqual({
        ok: false,
        reason: "expired",
      });
    });

    it("takes the one-use code only within 10 minutes of consent", async () => {
      const early = await service.beginAiAppConsent({
        userId: PERSON.id,
        connectionId: "code-in-time",
        appName: null,
        audience: AUDIENCE,
        ...CLIENT,
        issuedBy: PLUGIN,
        sessionEpoch: await epoch(),
      });
      const late = await service.beginAiAppConsent({
        userId: PERSON.id,
        connectionId: "code-too-late",
        appName: null,
        audience: AUDIENCE,
        ...CLIENT,
        issuedBy: PLUGIN,
        sessionEpoch: await epoch(),
      });
      if (!early.ok || !late.ok) throw new Error("consent refused");
      at(10 * MINUTE - 1000);
      expect((await passes.issue(early.grantCode, EXCHANGE)).ok).toBe(true);
      at(10 * MINUTE);
      expect(await passes.issue(late.grantCode, EXCHANGE)).toMatchObject({
        ok: false,
        reason: "expired",
      });
    });

    it("ends its refresh token 30 days after its last use, and renews it until then", async () => {
      const issued = await connected("idle-connection");
      at(29 * DAY);
      const renewed = await passes.rotate(issued.refreshToken, RENEWAL);
      if (!renewed.ok) throw new Error(`renewal refused: ${renewed.reason}`);
      at(29 * DAY + 30 * DAY - 1000);
      const again = await passes.rotate(renewed.refreshToken, RENEWAL);
      if (!again.ok) throw new Error(`renewal refused: ${again.reason}`);
      at(29 * DAY + 30 * DAY - 1000 + 30 * DAY);
      expect(await passes.rotate(again.refreshToken, RENEWAL)).toMatchObject({
        ok: false,
        reason: "expired",
      });
    });

    it("ends 90 days after consent, however recently it was renewed", async () => {
      let tokens = await connected("absolute-connection");
      for (let day = 20; day < 90; day += 20) {
        at(day * DAY);
        const renewed = await passes.rotate(tokens.refreshToken, RENEWAL);
        if (!renewed.ok) throw new Error(`renewal refused: ${renewed.reason}`);
        tokens = renewed;
      }
      at(90 * DAY - 1000);
      const last = await passes.rotate(tokens.refreshToken, RENEWAL);
      if (!last.ok) throw new Error(`renewal refused: ${last.reason}`);
      // Its access token, issued a second before the end, ends with the pass.
      expect(last.accessTokenExpiresAt.getTime()).toBeLessThanOrEqual(
        START.getTime() + 90 * DAY
      );
      at(90 * DAY);
      expect(await passes.rotate(last.refreshToken, RENEWAL)).toMatchObject({
        ok: false,
        reason: "expired",
      });
    });
  });

  describe("a code or refresh token presented twice", () => {
    it("ends every token of the connection when a replaced refresh token returns, and records why", async () => {
      const issued = await connected("replayed-connection");
      const other = await connected("untouched-connection");
      const renewed = await passes.rotate(issued.refreshToken, RENEWAL);
      if (!renewed.ok) throw new Error(`renewal refused: ${renewed.reason}`);

      expect(await passes.rotate(issued.refreshToken, RENEWAL)).toEqual({
        ok: false,
        reason: "reused",
        over: {
          connectionId: "replayed-connection",
          userId: PERSON.id,
          clientId: CLIENT.clientId,
          endedNow: true,
        },
      });
      expect(await passes.rotate(issued.refreshToken, RENEWAL)).toMatchObject({
        reason: "reused",
        over: { endedNow: false },
      });
      expect(await passes.check(renewed.accessToken, IN_AUDIENCE)).toEqual({
        ok: false,
        reason: "revoked",
      });
      expect((await passes.rotate(renewed.refreshToken, RENEWAL)).ok).toBe(
        false
      );
      const row = await storedRow(issued.credentialId);
      expect(row?.revokedReason).toBe("refresh-reused");
      expect(row?.revokedAt).not.toBeNull();
      // Another connection of the same person stands.
      expect((await passes.check(other.accessToken, IN_AUDIENCE)).ok).toBe(
        true
      );
    });

    it("ends the connection when its spent one-use code returns", async () => {
      const consent = await service.beginAiAppConsent({
        userId: PERSON.id,
        connectionId: "code-replayed",
        appName: null,
        audience: AUDIENCE,
        ...CLIENT,
        issuedBy: PLUGIN,
        sessionEpoch: await epoch(),
      });
      if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
      const issued = await passes.issue(consent.grantCode, EXCHANGE);
      if (!issued.ok) throw new Error(`exchange refused: ${issued.reason}`);

      expect(await passes.issue(consent.grantCode, EXCHANGE)).toMatchObject({
        ok: false,
        reason: "reused",
      });
      expect((await passes.check(issued.accessToken, IN_AUDIENCE)).ok).toBe(
        false
      );
      expect((await storedRow(issued.credentialId))?.revokedReason).toBe(
        "refresh-reused"
      );
    });
  });

  describe("the next call is refused", () => {
    /**
     * The write core makes for a new password or a deactivation, in a
     * transaction opened as the user service opens it.
     */
    const endSessions = async (
      set: { passwordHash: string } | { isActive: false; deactivatedAt: Date }
    ) => {
      const write = (tx: PasswordWriteTx) =>
        updateUserEndingSessions(tx, getDialectTables(dialect), dialect, {
          userId: PERSON.id,
          set,
          adapter: current.adapter,
        });
      if (dialect === "sqlite") {
        await current.adapter.transaction(() =>
          write(current.adapter.getDrizzle() as unknown as PasswordWriteTx)
        );
        return;
      }
      const db = current.adapter.getDrizzle() as unknown as Transactor;
      await db.transaction(write);
    };

    afterEach(async () => {
      // Back to an active person for the next test; the epoch stays raised,
      // as it does on a real site, and each test consents afresh.
      await current.adapter.update(
        "users",
        { is_active: true, deactivated_at: null },
        { and: [{ column: "id", op: "=", value: PERSON.id }] }
      );
    });

    it("once its connection is ended, and no other connection's", async () => {
      const issued = await connected("ended-connection");
      const other = await connected("standing-connection");
      const checked = await passes.check(issued.accessToken, IN_AUDIENCE);
      expect(checked).toMatchObject({
        ok: true,
        pass: {
          credentialId: issued.credentialId,
          connectionId: "ended-connection",
          userId: PERSON.id,
          appName: "An AI app",
          audience: AUDIENCE,
        },
      });

      await passes.end({ connectionId: "ended-connection" });

      expect(await passes.check(issued.accessToken, IN_AUDIENCE)).toEqual({
        ok: false,
        reason: "revoked",
      });
      expect((await passes.rotate(issued.refreshToken, RENEWAL)).ok).toBe(
        false
      );
      expect((await storedRow(issued.credentialId))?.revokedReason).toBe(
        "connection-revoked"
      );
      expect((await passes.check(other.accessToken, IN_AUDIENCE)).ok).toBe(
        true
      );
    });

    it("once its person is deactivated, and stays refused after a reactivation", async () => {
      const issued = await connected("deactivated-connection");
      await endSessions({ isActive: false, deactivatedAt: new Date() });
      expect(await passes.check(issued.accessToken, IN_AUDIENCE)).toEqual({
        ok: false,
        reason: "account",
      });
      await current.adapter.update(
        "users",
        { is_active: true, deactivated_at: null },
        { and: [{ column: "id", op: "=", value: PERSON.id }] }
      );
      expect(await passes.check(issued.accessToken, IN_AUDIENCE)).toEqual({
        ok: false,
        reason: "account",
      });
      expect(await passes.rotate(issued.refreshToken, RENEWAL)).toMatchObject({
        ok: false,
        reason: "account",
      });
      expect((await storedRow(issued.credentialId))?.revokedReason).toBe(
        "account-ended"
      );
    });

    it("once an administrator sets its person's password", async () => {
      const issued = await connected("password-connection");
      await endSessions({ passwordHash: "a-new-password-hash" });
      expect(await passes.check(issued.accessToken, IN_AUDIENCE)).toEqual({
        ok: false,
        reason: "account",
      });
      expect(await passes.rotate(issued.refreshToken, RENEWAL)).toMatchObject({
        ok: false,
        reason: "account",
      });
    });

    it("once its person loses a role they held at consent, and a reassignment brings none of it back", async () => {
      const issued = await connected("role-removed-connection");
      expect((await passes.check(issued.accessToken, IN_AUDIENCE)).ok).toBe(
        true
      );

      await removeRoles();

      expect(await passes.check(issued.accessToken, IN_AUDIENCE)).toEqual({
        ok: false,
        reason: "account",
      });
      expect((await storedRow(issued.credentialId))?.revokedReason).toBe(
        "role-lost"
      );
      await assignRole(null);
      expect((await passes.check(issued.accessToken, IN_AUDIENCE)).ok).toBe(
        false
      );
      expect((await passes.rotate(issued.refreshToken, RENEWAL)).ok).toBe(
        false
      );
    });

    it("once a role they held at consent lapses by its expiry", async () => {
      await removeRoles();
      await assignRole(new Date(START.getTime() + 10 * MINUTE));
      const issued = await connected("role-lapsed-connection");
      expect(
        JSON.parse(
          String((await storedRow(issued.credentialId))?.allowedByRoles)
        )
      ).toEqual([roleId]);

      at(10 * MINUTE - 1000);
      expect((await passes.check(issued.accessToken, IN_AUDIENCE)).ok).toBe(
        true
      );
      at(10 * MINUTE + 1000);
      expect(await passes.check(issued.accessToken, IN_AUDIENCE)).toEqual({
        ok: false,
        reason: "account",
      });
      expect((await storedRow(issued.credentialId))?.revokedReason).toBe(
        "role-lost"
      );
    });
  });

  describe("the audience", () => {
    /** The `aud` claim an access token was signed with. */
    const audienceOf = (token: string): unknown =>
      (
        JSON.parse(
          Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")
        ) as { aud?: unknown }
      ).aud;

    it("is kept on the row and signed into every access token, through the exchange and each renewal", async () => {
      const issued = await connected("audience-connection");
      expect(audienceOf(issued.accessToken)).toBe(AUDIENCE);
      at(MINUTE);
      const renewed = await passes.rotate(issued.refreshToken, RENEWAL);
      if (!renewed.ok) throw new Error(`renewal refused: ${renewed.reason}`);
      expect(audienceOf(renewed.accessToken)).toBe(AUDIENCE);
      expect((await storedRow(issued.credentialId))?.audience).toBe(AUDIENCE);
      expect(
        await passes.check(renewed.accessToken, IN_AUDIENCE)
      ).toMatchObject({ ok: true, pass: { audience: AUDIENCE } });
      expect(
        await passes.check(renewed.accessToken, {
          audience: "https://other.example/admin/api/mcp",
        })
      ).toEqual({ ok: false, reason: "invalid" });
    });
  });

  describe("the consented ceiling", () => {
    /** `count` different slugs, each 50 characters long, in order. */
    const slugs = (count: number): string[] =>
      Array.from({ length: count }, (_, n) =>
        `c${String(n).padStart(4, "0")}`.padEnd(50, "x")
      );

    const consentAllowing = async (connectionId: string, ceiling: unknown) =>
      service.beginAiAppConsent({
        userId: PERSON.id,
        connectionId,
        appName: null,
        audience: AUDIENCE,
        ...CLIENT,
        ceiling: ceiling as typeof CEILING,
        issuedBy: PLUGIN,
        sessionEpoch: await epoch(),
      });

    it("is kept in one form and read back whole, 500 collections included", async () => {
      const consent = await consentAllowing("widest-ceiling", {
        collections: slugs(500).reverse(),
        level: "draft",
      });
      if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
      expect((await storedRow(consent.credentialId))?.ceiling).toBe(
        JSON.stringify({ level: "draft", collections: slugs(500) })
      );
      const issued = await passes.issue(consent.grantCode, EXCHANGE);
      if (!issued.ok) throw new Error(`exchange refused: ${issued.reason}`);
      const checked = await passes.check(issued.accessToken, IN_AUDIENCE);
      expect(checked.ok && checked.pass.ceiling).toEqual({
        level: "draft",
        collections: slugs(500),
      });
    });

    it("is refused before anything is written when it is not one", async () => {
      for (const ceiling of [
        undefined,
        { level: "publish" },
        { level: "draft", collections: slugs(501) },
      ]) {
        expect(await consentAllowing("no-ceiling", ceiling)).toEqual({
          ok: false,
          reason: "invalid",
        });
      }
      expect(await storedRows()).toEqual([]);
    });
  });

  describe("the issuing plugin", () => {
    /** A plugin of this name that registered `AUDIENCE` at a later start. */
    const laterHolder = (plugin: string): AiAppPasses => {
      const audiences = aiAppAudiences();
      const later = createAiAppPasses({
        plugin,
        credentials: () => service,
        currentSession: async () => ({
          id: PERSON.id,
          sessionEpoch: await epoch(),
        }),
        verifyCsrf: async () => ({ valid: true }),
        aiAccess: async () => ({ level: "full", paused: false }),
        mayConnect: async () => true,
        audiences: () => audiences,
        siteOrigin: () => "https://site.example",
      });
      expect(later.registerAudience("/admin/api/mcp")).toBe(AUDIENCE);
      return later;
    };

    const consentIssuedBy = async (connectionId: string, issuedBy: string) =>
      service.beginAiAppConsent({
        userId: PERSON.id,
        connectionId,
        appName: null,
        audience: AUDIENCE,
        ...CLIENT,
        issuedBy,
        sessionEpoch: await epoch(),
      });

    it("is refused at the same audience when it is not the one that issued the pass, and ends nothing", async () => {
      const issued = await connected("issuer-connection");
      const refusal = { ok: false, reason: "invalid" };
      // One differing only in case, one only in a trailing space, both of
      // which MySQL's usual collations read as the same name, and another.
      for (const plugin of [PLUGIN.toUpperCase(), `${PLUGIN} `, OTHER_PLUGIN]) {
        const later = laterHolder(plugin);
        expect(await later.check(issued.accessToken, IN_AUDIENCE)).toEqual(
          refusal
        );
        expect(await later.rotate(issued.refreshToken, RENEWAL)).toEqual(
          refusal
        );
        await later.end({ connectionId: "issuer-connection" });
        await later.revoke(issued.accessToken);
        await later.revoke(issued.refreshToken);
        expect((await storedRow(issued.credentialId))?.revokedAt).toBeNull();
      }
      // The control: the plugin that issued it, at the same later start.
      const same = laterHolder(PLUGIN);
      expect((await same.check(issued.accessToken, IN_AUDIENCE)).ok).toBe(true);
      await same.end({ connectionId: "issuer-connection" });
      expect((await storedRow(issued.credentialId))?.revokedReason).toBe(
        "connection-revoked"
      );
    });

    it("is kept byte for byte up to 255 bytes, and refused over them before anything is written", async () => {
      // 127 "é" are 254 UTF-8 bytes; one letter more is 255, one "é" 256.
      const longest = `${"é".repeat(127)}a`;
      const consent = await consentIssuedBy("longest-name", longest);
      if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
      expect((await storedRow(consent.credentialId))?.issuedBy).toBe(longest);

      expect(await consentIssuedBy("name-too-long", "é".repeat(128))).toEqual({
        ok: false,
        reason: "invalid",
      });
      expect(await storedRows()).toHaveLength(1);
    });

    it("is refused, but can still end the connection, for a pass that records no issuer and no ceiling", async () => {
      const issued = await connected("unrecorded-connection");
      await current.adapter.update(
        CLI_CREDENTIALS_TABLE,
        { issuedBy: null, ceiling: null },
        { and: [{ column: "id", op: "=", value: issued.credentialId }] }
      );
      const refusal = { ok: false, reason: "invalid" };
      expect(await passes.check(issued.accessToken, IN_AUDIENCE)).toEqual(
        refusal
      );
      expect(await passes.rotate(issued.refreshToken, RENEWAL)).toEqual(
        refusal
      );
      expect((await storedRow(issued.credentialId))?.revokedAt).toBeNull();

      await passes.end({ connectionId: "unrecorded-connection" });
      expect((await storedRow(issued.credentialId))?.revokedReason).toBe(
        "connection-revoked"
      );
    });
  });

  describe("the one-use code's binding", () => {
    it("refuses a victim's code with an attacker's own verifier, and ends the victim's connection", async () => {
      const consent = await service.beginAiAppConsent({
        userId: PERSON.id,
        connectionId: "victim-connection",
        appName: null,
        audience: AUDIENCE,
        ...CLIENT,
        issuedBy: PLUGIN,
        sessionEpoch: await epoch(),
      });
      if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);

      expect(
        await passes.issue(consent.grantCode, {
          ...EXCHANGE,
          codeVerifier: "attacker-verifier-".repeat(3).slice(0, 43),
        })
      ).toMatchObject({ ok: false, reason: "invalid" });
      const row = await storedRow(consent.credentialId);
      expect(row?.revokedReason).toBe("binding-mismatch");
      expect(row?.revokedAt).not.toBeNull();
      // The victim's own exchange, with the right verifier, is refused too.
      expect((await passes.issue(consent.grantCode, EXCHANGE)).ok).toBe(false);
    });

    it("issues with the app's own verifier, client and redirect address, and keeps the client and scope", async () => {
      const issued = await connected("bound-connection");
      expect(issued).toMatchObject({
        clientId: CLIENT.clientId,
        scope: CLIENT.scope,
      });
      expect(await storedRow(issued.credentialId)).toMatchObject({
        clientId: CLIENT.clientId,
        redirectUri: CLIENT.redirectUri,
        codeChallenge: CLIENT.codeChallenge,
        scope: CLIENT.scope,
      });
    });

    it("refuses a renewal by another client, and ends the connection", async () => {
      const issued = await connected("wrong-client-renewal");
      expect(
        await passes.rotate(issued.refreshToken, {
          clientId: "https://evil.example/client.json",
        })
      ).toMatchObject({ ok: false, reason: "invalid" });
      expect((await storedRow(issued.credentialId))?.revokedReason).toBe(
        "binding-mismatch"
      );
      expect(await passes.check(issued.accessToken, IN_AUDIENCE)).toEqual({
        ok: false,
        reason: "revoked",
      });
    });
  });

  describe("revoking by token", () => {
    it("ends the connection by its refresh token, access token included, and nothing else", async () => {
      const issued = await connected("revoked-by-token");
      const other = await connected("not-revoked-by-token");

      await passes.revoke(issued.refreshToken);
      await passes.revoke("not-a-token-at-all");

      expect(await passes.check(issued.accessToken, IN_AUDIENCE)).toEqual({
        ok: false,
        reason: "revoked",
      });
      expect((await storedRow(issued.credentialId))?.revokedReason).toBe(
        "connection-revoked"
      );
      expect((await passes.check(other.accessToken, IN_AUDIENCE)).ok).toBe(
        true
      );
      expect((await storedRow(other.credentialId))?.revokedAt).toBeNull();
    });
  });

  describe("another plugin's passes", () => {
    it("are neither checked, ended nor revoked by it, and stand for the plugin that owns them", async () => {
      const issued = await connected("owned-connection");

      expect(await otherPasses.check(issued.accessToken, IN_AUDIENCE)).toEqual({
        ok: false,
        reason: "invalid",
      });
      await otherPasses.end({ connectionId: "owned-connection" });
      await otherPasses.revoke(issued.accessToken);
      await otherPasses.revoke(issued.refreshToken);

      expect((await storedRow(issued.credentialId))?.revokedAt).toBeNull();
      expect((await passes.check(issued.accessToken, IN_AUDIENCE)).ok).toBe(
        true
      );
      // The control: the plugin that registered the audience ends it.
      await passes.end({ connectionId: "owned-connection" });
      expect((await storedRow(issued.credentialId))?.revokedReason).toBe(
        "connection-revoked"
      );
    });

    it("leave each plugin its own: a plugin ends its own connection and no other", async () => {
      const mine = await connected("my-connection");
      const theirs = await service.beginAiAppConsent({
        userId: PERSON.id,
        connectionId: "their-connection",
        appName: null,
        audience: OTHER_AUDIENCE,
        ...CLIENT,
        issuedBy: OTHER_PLUGIN,
        sessionEpoch: await epoch(),
      });
      if (!theirs.ok) throw new Error(`consent refused: ${theirs.reason}`);

      await otherPasses.end({ connectionId: "their-connection" });

      expect((await storedRow(theirs.credentialId))?.revokedReason).toBe(
        "connection-revoked"
      );
      expect((await storedRow(mine.credentialId))?.revokedAt).toBeNull();
    });

    it("tells each plugin the credentials of its own connections, ended ones too, and of no other's", async () => {
      const mine = await connected("named-connection");
      const theirs = await service.beginAiAppConsent({
        userId: PERSON.id,
        connectionId: "their-named-connection",
        appName: null,
        audience: OTHER_AUDIENCE,
        ...CLIENT,
        issuedBy: OTHER_PLUGIN,
        sessionEpoch: await epoch(),
      });
      if (!theirs.ok) throw new Error(`consent refused: ${theirs.reason}`);
      const asked = [
        "named-connection",
        "their-named-connection",
        "NAMED-CONNECTION",
        "no-connection",
      ];

      const own = new Map([["named-connection", mine.credentialId]]);
      expect(await passes.credentialIds(asked)).toEqual(own);
      expect(await otherPasses.credentialIds(asked)).toEqual(
        new Map([["their-named-connection", theirs.credentialId]])
      );
      await passes.end({ connectionId: "named-connection" });
      expect(await passes.credentialIds(asked)).toEqual(own);
      expect(await passes.credentialIds([])).toEqual(new Map());
    });

    it("compares connection ids and audiences exactly, letter case included, on every database", async () => {
      // MySQL's usual collations compare text without letter case: an id or
      // an audience differing only in case must still be another one, or a
      // plugin whose door differs only in case could end this one's pass.
      const lower = await connected("case-connection");
      const upper = await service.beginAiAppConsent({
        userId: PERSON.id,
        connectionId: "CASE-CONNECTION",
        appName: null,
        audience: AUDIENCE,
        ...CLIENT,
        issuedBy: PLUGIN,
        sessionEpoch: await epoch(),
      });
      // A connection id differing only in case is another connection.
      expect(upper.ok).toBe(true);

      // An audience differing only in case is another plugin's: ending
      // under it changes nothing.
      await service.endAiAppConnection(
        "case-connection",
        "connection-revoked",
        askedBy(AUDIENCE.toUpperCase())
      );
      expect((await storedRow(lower.credentialId))?.revokedAt).toBeNull();

      // The control: under the pass's own audience, only that connection ends.
      await service.endAiAppConnection(
        "case-connection",
        "connection-revoked",
        askedBy(AUDIENCE)
      );
      expect((await storedRow(lower.credentialId))?.revokedReason).toBe(
        "connection-revoked"
      );
      if (upper.ok) {
        expect((await storedRow(upper.credentialId))?.revokedAt).toBeNull();
      }
    });
  });

  describe("a consent", () => {
    it("binds a connection to one pass only", async () => {
      await connected("bound-once");
      expect(
        await service.beginAiAppConsent({
          userId: PERSON.id,
          connectionId: "bound-once",
          appName: null,
          audience: AUDIENCE,
          ...CLIENT,
          issuedBy: PLUGIN,
          sessionEpoch: await epoch(),
        })
      ).toEqual({ ok: false, reason: "invalid" });
    });

    it("records one pass for two consents racing for one connection, and refuses the other", async () => {
      // Both consents read "no pass" before either writes, so only the
      // connection's unique index can tell them apart.
      const racing = createCliCredentialService({
        store: overlapping(cliCredentialStore(current.adapter), 2),
        secret: SECRET,
      });
      const sessionEpoch = await epoch();
      const consent = () =>
        racing.beginAiAppConsent({
          userId: PERSON.id,
          connectionId: "raced-connection",
          appName: null,
          audience: AUDIENCE,
          ...CLIENT,
          issuedBy: PLUGIN,
          sessionEpoch,
        });

      const answers = await Promise.all([consent(), consent()]);

      expect(answers.filter(answer => answer.ok)).toHaveLength(1);
      expect(answers.filter(answer => !answer.ok)).toEqual([
        { ok: false, reason: "invalid" },
      ]);
      expect(
        (await storedRows()).filter(
          row => row.connectionId === "raced-connection"
        )
      ).toHaveLength(1);
    });

    it("is not listed among the person's command-line credentials", async () => {
      const issued = await connected("not-listed");
      const page = await service.listPageFor(PERSON.id, { page: 1, limit: 10 });
      expect(page.items.map(item => item.credentialId)).not.toContain(
        issued.credentialId
      );
      expect(page.total).toBe(0);
      expect(
        (await service.listFor(PERSON.id)).map(item => item.credentialId)
      ).not.toContain(issued.credentialId);
    });
  });
});
