/**
 * CLI sign-ins and agent passes on a database `nextly migrate` has not yet
 * brought up to this release, on every dialect.
 *
 * The table is built as a fresh site builds it, then put back in the shape
 * an earlier release left it: `nextly_cli_credentials` without the nine
 * columns only AI-app passes use, nor the unique index on the connection. On it,
 * through the real credential service and store, a person signs in; a
 * sign-in made before the upgrade renews and makes an agent pass; both are
 * let in at the command door; and both are listed among the person's devices
 * and read as an approval request's caller. Only an AI-app pass, which needs
 * the new columns, is refused, with an error that names `nextly migrate`,
 * and nothing is stored.
 *
 * Then `nextly migrate` adds the columns back, as a server that read the
 * table in its earlier shape keeps running. A store made since does every
 * operation, an AI-app pass included; the store that read the earlier shape
 * reads the columns once its kept read is a minute old, moved on a clock it
 * is given rather than waited for; and ending a connection ends its pass at
 * once, reading the table again rather than the shape it kept. Each of those
 * tests' servers reads the earlier shape itself, through an adapter of its
 * own over the same database, as a server process of its own would.
 *
 * A table lacking only `ceiling` and `issued_by`, as the release that first
 * made AI-app passes left it, answers the same: the command line works, an
 * AI-app pass is not made, and one already there is refused, while its
 * connection can be ended, before the columns are added and after. Once they
 * are, a new pass stands.
 *
 * Last, a table lacking a column outside the nine, `revoked_at`, refuses
 * every statement with the `nextly migrate` error rather than reading it as
 * null, and one lacking only `scope` neither reads an AI-app pass from it
 * nor makes one, even one whose door gave no scope.
 *
 * The credentials the release before made are written in the columns it had,
 * not through the store, and their access tokens signed as the site signs
 * them, so each test meets the store only in the act it is about.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { getColumns } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { authenticateAtCommandDoor } from "../../../api/command-door/authenticate";
import { getDialectTables } from "../../../database/index";
import { callerStanding } from "../../../domains/agent-access/approvals/caller-standing";
import { liveColumnNames } from "../../../domains/schema/pipeline/diff/introspect-live";
import { NextlyError } from "../../../errors/nextly-error";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { CLI_CREDENTIALS_TABLE } from "../../../schemas/cli-credentials";
import { signAccessTokenWithExpiry } from "../../jwt/sign";
import { CLI_CREDENTIAL_LIFETIMES, doorOf, tokenPurposeOf } from "../purposes";
import {
  hashRefreshToken,
  mintRefreshToken,
  newCredentialId,
} from "../refresh-token";
import {
  createCliCredentialService,
  type CliCredentialService,
  type VerifiedCliCredential,
} from "../service";
import { cliCredentialStore, type CliCredentialStore } from "../store";

import {
  askedBy,
  CLIENT as AI_APP_CLIENT,
  EXCHANGE,
  PLUGIN,
} from "./ai-app-client";

const SECRET = "an-integration-secret-of-plenty-of-characters";
const PERSON = {
  id: "before-migrate-person",
  email: "before-migrate@example.com",
};
const AUDIENCE = "http://localhost/admin/api/mcp";

/** The columns only AI-app passes use, which an earlier release did not have. */
const ADDED_COLUMNS = [
  "connection_id",
  "allowed_by_roles",
  "audience",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "scope",
  "ceiling",
  "issued_by",
];
/** Those the release that first made AI-app passes did not have. */
const LATEST_COLUMNS = ["ceiling", "issued_by"];
/** The unique index on the connection, added with its column. */
const ADDED_INDEX = "ncc_connection_id_unique";

/** A sign-in the release before made, with the tokens it handed out. */
interface EarlierSignIn {
  id: string;
  refreshToken: string;
  accessToken: string;
  verified: VerifiedCliCredential;
}

/** An agent pass the release before made from a sign-in. */
interface EarlierPass {
  id: string;
  accessToken: string;
}

/** A value as the statement writing an earlier row spells it; every one is the test's own. */
function literal(value: string | number | null): string {
  if (value === null) return "NULL";
  return typeof value === "number" ? String(value) : `'${value}'`;
}

/**
 * The site's adapter as a server process of its own holds it: every call
 * runs on the site's adapter, against the same database, but through another
 * object, so a store over it has read nothing of the table yet, as the store
 * keeps what it read per adapter.
 */
function asAnotherServer(adapter: DrizzleAdapter): DrizzleAdapter {
  return new Proxy(adapter, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function"
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

/** What a statement refused, naming `nextly migrate`, threw; fails otherwise. */
async function refusedForMigrate(act: Promise<unknown>): Promise<void> {
  const outcome: unknown = await act.then(
    result => result,
    (error: unknown) => error
  );
  expect(NextlyError.is(outcome)).toBe(true);
  expect(NextlyError.is(outcome) && outcome.publicMessage).toMatch(
    /`nextly migrate`/
  );
}

describeEachDialect(
  "CLI credentials on a database nextly migrate has not brought up",
  dialect => {
    let current: TestNextly;
    let store: CliCredentialStore;
    let service: CliCredentialService;
    let sessionEpoch: number;

    /** The table's columns, as the database reports them. */
    const liveColumns = async (): Promise<Set<string>> =>
      (
        await liveColumnNames(current.adapter.getDrizzle(), dialect, [
          CLI_CREDENTIALS_TABLE,
        ])
      ).get(CLI_CREDENTIALS_TABLE) ?? new Set();

    /** A stored row, in columns the release before had too. */
    const storedRow = async (id: string) => {
      const [row] = await current.adapter.select<Record<string, unknown>>(
        CLI_CREDENTIALS_TABLE,
        {
          columns: [
            "id",
            "purpose",
            "familyId",
            "parentId",
            "agentName",
            "refreshTokenHash",
            "refreshGeneration",
          ],
          where: { and: [{ column: "id", op: "=", value: id }] },
        }
      );
      return row;
    };

    /**
     * Write `row` in exactly the columns it names, not through the store: as
     * the release before wrote it, in the columns it had, or as a server
     * already on the migrated table wrote it.
     */
    const storeAsWritten = async (
      row: Record<string, string | number | null>
    ): Promise<void> => {
      await current.adapter.executeQuery(
        `INSERT INTO ${CLI_CREDENTIALS_TABLE} (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).map(literal).join(", ")})`
      );
    };

    /** The table back in the shape the release before left it. */
    const dropAddedColumns = async (): Promise<void> => {
      // The index first: SQLite refuses to drop an indexed column.
      await current.adapter.executeQuery(
        dialect === "mysql"
          ? `DROP INDEX ${ADDED_INDEX} ON ${CLI_CREDENTIALS_TABLE}`
          : `DROP INDEX ${ADDED_INDEX}`
      );
      for (const column of ADDED_COLUMNS) {
        await current.adapter.executeQuery(
          `ALTER TABLE ${CLI_CREDENTIALS_TABLE} DROP COLUMN ${column}`
        );
      }
      const earlier = await liveColumns();
      for (const column of ADDED_COLUMNS) {
        expect(earlier).not.toContain(column);
      }
      expect(earlier).toContain("refresh_token_hash");
    };

    /** Columns added, each in the type the dialect's declared table gives it. */
    const addColumns = async (names: readonly string[]): Promise<void> => {
      const declared = Object.values(
        getColumns(getDialectTables(dialect).nextlyCliCredentials)
      );
      for (const name of names) {
        const column = declared.find(candidate => candidate.name === name);
        if (column === undefined) throw new Error(`no column ${name}`);
        await current.adapter.executeQuery(
          `ALTER TABLE ${CLI_CREDENTIALS_TABLE} ADD COLUMN ${name} ${column.getSQLType()}`
        );
      }
    };

    /** The columns and the index added back, as `nextly migrate` adds them. */
    const addColumnsBack = async (): Promise<void> => {
      await addColumns(ADDED_COLUMNS);
      await current.adapter.executeQuery(
        `CREATE UNIQUE INDEX ${ADDED_INDEX} ON ${CLI_CREDENTIALS_TABLE} (connection_id)`
      );
      const migrated = await liveColumns();
      for (const column of ADDED_COLUMNS) expect(migrated).toContain(column);
    };

    /**
     * An AI-app pass for `connectionId`, as a server already on the migrated
     * table stored it: every column it is stored in but those `without`
     * names, which the table lacks, written directly.
     */
    const aiAppPassStoredElsewhere = async (
      connectionId: string,
      without: readonly string[] = []
    ): Promise<string> => {
      const id = newCredentialId();
      const now = Date.now();
      const row: Record<string, string | number | null> = {
        id,
        purpose: "ai-app-pass",
        user_id: PERSON.id,
        family_id: id,
        parent_id: null,
        agent_name: "An AI app",
        door: doorOf("ai-app-pass"),
        machine: null,
        refresh_token_hash: hashRefreshToken(mintRefreshToken(SECRET, id, 0)),
        refresh_generation: 0,
        session_epoch: sessionEpoch,
        created_at: now,
        last_used_at: now,
        idle_ends_at: now + CLI_CREDENTIAL_LIFETIMES.signInIdleMs,
        ends_at: now + CLI_CREDENTIAL_LIFETIMES.signInAbsoluteMs,
        connection_id: connectionId,
        allowed_by_roles: "[]",
        audience: AUDIENCE,
        client_id: AI_APP_CLIENT.clientId,
        redirect_uri: AI_APP_CLIENT.redirectUri,
        code_challenge: AI_APP_CLIENT.codeChallenge,
        scope: AI_APP_CLIENT.scope,
        ceiling: JSON.stringify(AI_APP_CLIENT.ceiling),
        issued_by: PLUGIN,
      };
      await storeAsWritten(
        Object.fromEntries(
          Object.entries(row).filter(([column]) => !without.includes(column))
        )
      );
      return id;
    };

    /** The ids of the person's stored credentials, sorted. */
    const storedIds = async (): Promise<string[]> =>
      (
        await current.adapter.select<{ id: unknown }>(CLI_CREDENTIALS_TABLE, {
          columns: ["id"],
          where: { and: [{ column: "userId", op: "=", value: PERSON.id }] },
        })
      )
        .map(row => String(row.id))
        .sort();

    /** Whether, when and why a stored credential was revoked. */
    const revocationOf = async (id: string) => {
      const [row] = await current.adapter.select<Record<string, unknown>>(
        CLI_CREDENTIALS_TABLE,
        {
          columns: ["revokedAt", "revokedReason"],
          where: { and: [{ column: "id", op: "=", value: id }] },
        }
      );
      return row;
    };

    /** An access token for a credential, signed as the site signs one. */
    const accessTokenFor = async (
      id: string,
      purpose: "cli-sign-in" | "agent-pass",
      endsAt: number
    ): Promise<string> =>
      (
        await signAccessTokenWithExpiry(
          { sub: PERSON.id, cid: id },
          SECRET,
          CLI_CREDENTIAL_LIFETIMES.accessTokenSeconds,
          tokenPurposeOf(purpose),
          endsAt
        )
      ).token;

    const signInMadeEarlier = async (): Promise<EarlierSignIn> => {
      const id = newCredentialId();
      const refreshToken = mintRefreshToken(SECRET, id, 0);
      const now = Date.now();
      const endsAt = now + CLI_CREDENTIAL_LIFETIMES.signInAbsoluteMs;
      await storeAsWritten({
        id,
        purpose: "cli-sign-in",
        user_id: PERSON.id,
        family_id: id,
        parent_id: null,
        agent_name: null,
        door: doorOf("cli-sign-in"),
        machine: "laptop",
        refresh_token_hash: hashRefreshToken(refreshToken),
        refresh_generation: 0,
        session_epoch: sessionEpoch,
        created_at: now,
        last_used_at: now,
        idle_ends_at: now + CLI_CREDENTIAL_LIFETIMES.signInIdleMs,
        ends_at: endsAt,
      });
      return {
        id,
        refreshToken,
        accessToken: await accessTokenFor(id, "cli-sign-in", endsAt),
        verified: {
          credentialId: id,
          purpose: "cli-sign-in",
          userId: PERSON.id,
          familyId: id,
          parentId: null,
          agentName: null,
          machine: "laptop",
          connectionId: null,
          audience: null,
          clientId: null,
          scope: null,
          ceiling: null,
        },
      };
    };

    const passMadeEarlier = async (
      signIn: EarlierSignIn
    ): Promise<EarlierPass> => {
      const id = newCredentialId();
      const now = Date.now();
      const endsAt = now + CLI_CREDENTIAL_LIFETIMES.agentPassMs;
      await storeAsWritten({
        id,
        purpose: "agent-pass",
        user_id: PERSON.id,
        family_id: signIn.id,
        parent_id: signIn.id,
        agent_name: "an agent",
        door: doorOf("agent-pass"),
        machine: null,
        refresh_token_hash: null,
        refresh_generation: 0,
        session_epoch: sessionEpoch,
        created_at: now + 1,
        last_used_at: null,
        idle_ends_at: null,
        ends_at: endsAt,
      });
      return {
        id,
        accessToken: await accessTokenFor(id, "agent-pass", endsAt),
      };
    };

    beforeAll(async () => {
      current = await createTestNextly({ dialect });
      await current.adapter.insert("users", {
        id: PERSON.id,
        email: PERSON.email,
        is_active: true,
      });
      // The control: the table a fresh site builds has every added column,
      // so "the store works without them" is a claim about their removal.
      const built = await liveColumns();
      for (const column of ADDED_COLUMNS) expect(built).toContain(column);
      await dropAddedColumns();
      // The store and the service only once the table is in its earlier
      // shape, as a server started on this release after the upgrade has it.
      store = cliCredentialStore(current.adapter);
      service = createCliCredentialService({ store, secret: SECRET });
      const epoch = await service.sessionEpochOf(PERSON.id);
      if (epoch === null) throw new Error("the person is not active");
      sessionEpoch = epoch;
    }, 120_000);

    afterAll(async () => {
      await current?.destroy();
    });

    beforeEach(async () => {
      await current.adapter.delete(CLI_CREDENTIALS_TABLE, {
        and: [{ column: "userId", op: "=", value: PERSON.id }],
      });
    });

    it("signs a person in, storing the sign-in in the columns the table has", async () => {
      const made = await service.signIn({
        userId: PERSON.id,
        machine: "laptop",
      });
      if (!made.ok) throw new Error(`sign-in refused: ${made.reason}`);

      expect(await storedRow(made.credentialId)).toMatchObject({
        purpose: "cli-sign-in",
        familyId: made.credentialId,
        refreshTokenHash: hashRefreshToken(made.refreshToken),
      });
    });

    it("renews a sign-in made before the upgrade", async () => {
      const signIn = await signInMadeEarlier();

      const renewed = await service.renew(signIn.refreshToken);
      if (!renewed.ok) throw new Error(`renewal refused: ${renewed.reason}`);

      const stored = await storedRow(signIn.id);
      expect(stored?.refreshTokenHash).toBe(
        hashRefreshToken(renewed.refreshToken)
      );
      expect(Number(stored?.refreshGeneration)).toBe(1);
    });

    it("makes an agent pass from a sign-in made before the upgrade", async () => {
      const signIn = await signInMadeEarlier();

      const issued = await service.issueAgentPass({
        from: signIn.verified,
        agentName: "an agent",
        machine: null,
      });
      if (!issued.ok) throw new Error(`pass refused: ${issued.reason}`);

      expect(await storedRow(issued.credentialId)).toMatchObject({
        purpose: "agent-pass",
        familyId: signIn.id,
        parentId: signIn.id,
        agentName: "an agent",
      });
    });

    it("lets a sign-in and its agent pass in at the command door", async () => {
      const signIn = await signInMadeEarlier();
      const pass = await passMadeEarlier(signIn);
      const authenticators = {
        credentials: service,
        apiKeys: () => {
          throw new Error("a signed token was judged as an API key");
        },
      };

      const presented: [token: string, id: string][] = [
        [signIn.accessToken, signIn.id],
        [pass.accessToken, pass.id],
      ];
      for (const [token, id] of presented) {
        const request = new Request("http://localhost/admin/api/command", {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
        });
        expect(
          await authenticateAtCommandDoor(request, authenticators)
        ).toMatchObject({
          ok: true,
          caller: {
            kind: "cli",
            credential: { credentialId: id, userId: PERSON.id },
          },
        });
      }
    });

    it("lists a person's sign-in and agent pass among their devices", async () => {
      const signIn = await signInMadeEarlier();
      const pass = await passMadeEarlier(signIn);

      const listed = await service.listFor(PERSON.id);
      expect(listed.map(held => held.credentialId).sort()).toEqual(
        [signIn.id, pass.id].sort()
      );

      const page = await service.listPageFor(PERSON.id, {
        page: 1,
        limit: 10,
      });
      expect(page.total).toBe(2);
      expect(page.items.map(held => held.credentialId)).toEqual([
        pass.id,
        signIn.id,
      ]);
    });

    it("reads an approval request's caller as standing", async () => {
      const signIn = await signInMadeEarlier();
      const pass = await passMadeEarlier(signIn);

      expect(await callerStanding(store, pass.id, Date.now())).toBe("standing");
      expect(await callerStanding(store, signIn.id, Date.now())).toBe(
        "standing"
      );
    });

    it("refuses an AI-app pass, naming nextly migrate, and stores nothing", async () => {
      await refusedForMigrate(
        service.beginAiAppConsent({
          userId: PERSON.id,
          connectionId: "before-migrate-connection",
          appName: "An AI app",
          audience: AUDIENCE,
          ...AI_APP_CLIENT,
          issuedBy: PLUGIN,
          sessionEpoch,
        })
      );
      expect(await storedIds()).toEqual([]);
      // Ending the connection finds no pass to end, as none can be stored.
      await expect(
        service.endAiAppConnection(
          "before-migrate-connection",
          "connection-revoked",
          askedBy(AUDIENCE)
        )
      ).resolves.toBeUndefined();
    });

    describe("once nextly migrate adds the columns back", () => {
      /** The clock each test's server ages what it kept by, moved by hand. */
      let clockAt = 0;
      const clock = (): number => clockAt;
      /** A server that read the table in its earlier shape and keeps running. */
      let server: DrizzleAdapter;
      let runningStore: CliCredentialStore;
      let runningService: CliCredentialService;

      beforeEach(async () => {
        if ((await liveColumns()).has("connection_id")) {
          await dropAddedColumns();
        }
        clockAt = Date.now();
        server = asAnotherServer(current.adapter);
        runningStore = cliCredentialStore(server, { now: clock });
        runningService = createCliCredentialService({
          store: runningStore,
          secret: SECRET,
        });
        // It reads the table in the shape the release before left it.
        expect(await runningStore.find([newCredentialId()])).toEqual([]);
        await addColumnsBack();
      });

      /**
       * Every operation the tests above do, now on the migrated table, and an
       * AI-app pass, which needs the added columns: consented to, exchanged
       * for its tokens, and ended with its connection.
       */
      const doesEveryOperation = async (
        withService: CliCredentialService,
        withStore: CliCredentialStore
      ): Promise<void> => {
        const made = await withService.signIn({
          userId: PERSON.id,
          machine: "laptop",
        });
        if (!made.ok) throw new Error(`sign-in refused: ${made.reason}`);
        const renewed = await withService.renew(made.refreshToken);
        if (!renewed.ok) throw new Error(`renewal refused: ${renewed.reason}`);
        const request = new Request("http://localhost/admin/api/command", {
          method: "POST",
          headers: { authorization: `Bearer ${renewed.accessToken}` },
        });
        expect(
          await authenticateAtCommandDoor(request, {
            credentials: withService,
            apiKeys: () => {
              throw new Error("a signed token was judged as an API key");
            },
          })
        ).toMatchObject({
          ok: true,
          caller: { credential: { credentialId: made.credentialId } },
        });
        const signIn = await signInMadeEarlier();
        const issued = await withService.issueAgentPass({
          from: signIn.verified,
          agentName: "an agent",
          machine: null,
        });
        if (!issued.ok) throw new Error(`pass refused: ${issued.reason}`);
        expect(
          (await withService.listFor(PERSON.id))
            .map(held => held.credentialId)
            .sort()
        ).toEqual([made.credentialId, signIn.id, issued.credentialId].sort());
        expect(
          await callerStanding(withStore, issued.credentialId, Date.now())
        ).toBe("standing");

        const consent = await withService.beginAiAppConsent({
          userId: PERSON.id,
          connectionId: "after-migrate-connection",
          appName: "An AI app",
          audience: AUDIENCE,
          ...AI_APP_CLIENT,
          issuedBy: PLUGIN,
          sessionEpoch,
        });
        if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
        const tokens = await withService.issueAiAppPass(
          consent.grantCode,
          EXCHANGE,
          askedBy(AUDIENCE)
        );
        expect(tokens).toMatchObject({
          ok: true,
          connectionId: "after-migrate-connection",
          scope: AI_APP_CLIENT.scope,
        });
        await withService.endAiAppConnection(
          "after-migrate-connection",
          "connection-revoked",
          askedBy(AUDIENCE)
        );
        expect(await revocationOf(consent.credentialId)).toMatchObject({
          revokedReason: "connection-revoked",
        });
      };

      it("does every operation through a store made since, an AI-app pass included", async () => {
        const madeSince = cliCredentialStore(server, { now: clock });

        await doesEveryOperation(
          createCliCredentialService({ store: madeSince, secret: SECRET }),
          madeSince
        );
      });

      it("reads the columns once what it kept is a minute old, and does every operation", async () => {
        const pass = await aiAppPassStoredElsewhere("stored-elsewhere");
        // Within the minute it reads the shape it kept: the pass, read
        // without its connection, is refused.
        expect(await runningStore.find([pass])).toEqual([]);

        clockAt += 60_001;

        expect(await runningStore.find([pass])).toMatchObject([
          {
            id: pass,
            connectionId: "stored-elsewhere",
            audience: AUDIENCE,
            scope: AI_APP_CLIENT.scope,
          },
        ]);
        await doesEveryOperation(runningService, runningStore);
      });

      it("ends a connection's pass at once, reading the table again rather than the shape it kept", async () => {
        const pass = await aiAppPassStoredElsewhere("stored-elsewhere");
        // What it kept still lacks the connection, and the clock has not
        // moved: only a read past what it kept finds the pass.
        expect(await runningStore.find([pass])).toEqual([]);

        await runningService.endAiAppConnection(
          "stored-elsewhere",
          "connection-revoked",
          askedBy(AUDIENCE)
        );

        const revoked = await revocationOf(pass);
        expect(revoked?.revokedReason).toBe("connection-revoked");
        expect(revoked?.revokedAt).not.toBeNull();
      });
    });

    describe("without ceiling and issued_by alone", () => {
      let clockAt = 0;
      let runningStore: CliCredentialStore;
      let runningService: CliCredentialService;

      beforeEach(async () => {
        if (!(await liveColumns()).has("connection_id")) {
          await addColumnsBack();
        }
        for (const column of LATEST_COLUMNS) {
          await current.adapter.executeQuery(
            `ALTER TABLE ${CLI_CREDENTIALS_TABLE} DROP COLUMN ${column}`
          );
        }
        const earlier = await liveColumns();
        for (const column of LATEST_COLUMNS) {
          expect(earlier).not.toContain(column);
        }
        expect(earlier).toContain("scope");
        clockAt = Date.now();
        // A server that reads the table in this shape, and keeps running.
        runningStore = cliCredentialStore(asAnotherServer(current.adapter), {
          now: () => clockAt,
        });
        runningService = createCliCredentialService({
          store: runningStore,
          secret: SECRET,
        });
      });

      afterEach(async () => {
        const now = await liveColumns();
        await addColumns(LATEST_COLUMNS.filter(column => !now.has(column)));
      });

      const consentTo = (connectionId: string) =>
        runningService.beginAiAppConsent({
          userId: PERSON.id,
          connectionId,
          appName: "An AI app",
          audience: AUDIENCE,
          ...AI_APP_CLIENT,
          issuedBy: PLUGIN,
          sessionEpoch,
        });

      it("signs in, makes an agent pass and lists both, and refuses an AI-app pass, naming nextly migrate", async () => {
        const made = await runningService.signIn({
          userId: PERSON.id,
          machine: "laptop",
        });
        if (!made.ok) throw new Error(`sign-in refused: ${made.reason}`);
        const signIn = await runningService.verify(made.accessToken, "command");
        if (!signIn.ok) throw new Error(`not let in: ${signIn.reason}`);
        const issued = await runningService.issueAgentPass({
          from: signIn.credential,
          agentName: "an agent",
          machine: null,
        });
        if (!issued.ok) throw new Error(`pass refused: ${issued.reason}`);
        const both = [made.credentialId, issued.credentialId].sort();
        expect(
          (await runningService.listFor(PERSON.id))
            .map(held => held.credentialId)
            .sort()
        ).toEqual(both);

        await refusedForMigrate(consentTo("before-ceiling"));
        expect(await storedIds()).toEqual(both);
      });

      it("ends a connection before the columns are added, by its id and by its pass's own token, for the plugin holding its audience alone", async () => {
        const byId = await aiAppPassStoredElsewhere("by-id", LATEST_COLUMNS);
        const byToken = await aiAppPassStoredElsewhere(
          "by-token",
          LATEST_COLUMNS
        );
        const token = mintRefreshToken(SECRET, byToken, 0, "ai-app-pass");
        // Another audience's holder ends neither.
        const elsewhere = askedBy("http://localhost/admin/api/other-door");
        await runningService.endAiAppConnection(
          "by-id",
          "connection-revoked",
          elsewhere
        );
        await runningService.revokeAiAppToken(token, elsewhere);
        for (const id of [byId, byToken]) {
          expect(await revocationOf(id)).toMatchObject({ revokedAt: null });
        }

        await runningService.endAiAppConnection(
          "by-id",
          "connection-revoked",
          askedBy(AUDIENCE)
        );
        expect(await revocationOf(byId)).toMatchObject({
          revokedReason: "connection-revoked",
        });
        // Each act ended its own connection and no other.
        expect(await revocationOf(byToken)).toMatchObject({ revokedAt: null });
        await runningService.revokeAiAppToken(token, askedBy(AUDIENCE));
        expect(await revocationOf(byToken)).toMatchObject({
          revokedReason: "connection-revoked",
        });
      });

      it("reads the columns within a minute of their adding: a pass from before them is refused and can be ended, and a new one stands", async () => {
        const before = await aiAppPassStoredElsewhere(
          "from-before",
          LATEST_COLUMNS
        );
        expect(await runningStore.find([before])).toMatchObject([
          { id: before, ceiling: null, issuedBy: null },
        ]);

        await addColumns(LATEST_COLUMNS);
        clockAt += 60_001;

        expect(await runningStore.find([before])).toMatchObject([
          { id: before, ceiling: null, issuedBy: null },
        ]);
        const token = (
          await signAccessTokenWithExpiry(
            { sub: PERSON.id, cid: before, aud: AUDIENCE },
            SECRET,
            CLI_CREDENTIAL_LIFETIMES.accessTokenSeconds,
            tokenPurposeOf("ai-app-pass"),
            Date.now() + CLI_CREDENTIAL_LIFETIMES.signInAbsoluteMs
          )
        ).token;
        const asked = { audience: AUDIENCE, plugin: PLUGIN };
        expect(await runningService.verifyAiAppPass(token, asked)).toEqual({
          ok: false,
          reason: "invalid",
        });
        expect(await revocationOf(before)).toMatchObject({ revokedAt: null });
        await runningService.endAiAppConnection(
          "from-before",
          "connection-revoked",
          askedBy(AUDIENCE)
        );
        expect(await revocationOf(before)).toMatchObject({
          revokedReason: "connection-revoked",
        });

        const consent = await consentTo("from-after");
        if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
        const tokens = await runningService.issueAiAppPass(
          consent.grantCode,
          EXCHANGE,
          askedBy(AUDIENCE)
        );
        if (!tokens.ok) throw new Error(`exchange refused: ${tokens.reason}`);
        expect(
          await runningService.verifyAiAppPass(tokens.accessToken, asked)
        ).toMatchObject({
          ok: true,
          credential: { ceiling: AI_APP_CLIENT.ceiling },
        });
      });
    });

    describe("without scope alone", () => {
      beforeAll(async () => {
        if (!(await liveColumns()).has("connection_id")) {
          await addColumnsBack();
        }
        await current.adapter.executeQuery(
          `ALTER TABLE ${CLI_CREDENTIALS_TABLE} DROP COLUMN scope`
        );
        expect(await liveColumns()).not.toContain("scope");
      });

      it("refuses an AI-app pass read from it, rather than reading it as one whose door gave no scope", async () => {
        const signIn = await signInMadeEarlier();
        const pass = await aiAppPassStoredElsewhere("without-scope", ["scope"]);
        const reading = cliCredentialStore(asAnotherServer(current.adapter));

        expect(
          (await reading.find([signIn.id, pass])).map(row => row.id)
        ).toEqual([signIn.id]);
      });

      it("refuses an AI-app pass consent with no scope, naming nextly migrate, and stores nothing", async () => {
        const consenting = createCliCredentialService({
          store: cliCredentialStore(asAnotherServer(current.adapter)),
          secret: SECRET,
        });

        // A pass made here could not be read back, and would hold its
        // connection id against a consent made after `nextly migrate`.
        await refusedForMigrate(
          consenting.beginAiAppConsent({
            userId: PERSON.id,
            connectionId: "without-scope-consent",
            appName: "An AI app",
            audience: AUDIENCE,
            ...AI_APP_CLIENT,
            issuedBy: PLUGIN,
            scope: null,
            sessionEpoch,
          })
        );
        expect(await storedIds()).toEqual([]);
      });
    });

    // Last: the table is left without `revoked_at`.
    describe("without revoked_at, a column outside the nine", () => {
      let refusingStore: CliCredentialStore;
      let refusingService: CliCredentialService;

      beforeAll(async () => {
        await current.adapter.executeQuery(
          `ALTER TABLE ${CLI_CREDENTIALS_TABLE} DROP COLUMN revoked_at`
        );
        expect(await liveColumns()).not.toContain("revoked_at");
        // A server that reads the table only now, as one started since.
        refusingStore = cliCredentialStore(asAnotherServer(current.adapter));
        refusingService = createCliCredentialService({
          store: refusingStore,
          secret: SECRET,
        });
      });

      it("refuses every statement, naming nextly migrate, rather than reading it as not revoked", async () => {
        const signIn = await signInMadeEarlier();
        const pass = await passMadeEarlier(signIn);

        await refusedForMigrate(
          refusingService.signIn({ userId: PERSON.id, machine: "laptop" })
        );
        await refusedForMigrate(refusingService.renew(signIn.refreshToken));
        await refusedForMigrate(
          callerStanding(refusingStore, pass.id, Date.now())
        );
        await refusedForMigrate(refusingService.listFor(PERSON.id));
        await refusedForMigrate(
          refusingService.listPageFor(PERSON.id, { page: 1, limit: 10 })
        );
        await refusedForMigrate(
          refusingService.revokeAllFor(PERSON.id, "account-ended")
        );
        await refusedForMigrate(
          refusingService.endAiAppConnection(
            "a-connection",
            "connection-revoked",
            askedBy(AUDIENCE)
          )
        );
        expect(await storedIds()).toEqual([signIn.id, pass.id].sort());
      });
    });
  }
);
