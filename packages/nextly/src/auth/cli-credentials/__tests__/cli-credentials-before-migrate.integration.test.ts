/**
 * CLI sign-ins and agent passes on a database `nextly migrate` has not yet
 * brought up to this release, on every dialect.
 *
 * The table is built as a fresh site builds it, then put back in the shape
 * the release before left it: `nextly_cli_credentials` without the seven
 * columns AI-app passes added, nor the unique index on the connection. On it,
 * through the real credential service and store, a person signs in; a
 * sign-in made before the upgrade renews and makes an agent pass; both are
 * let in at the command door; and both are listed among the person's devices
 * and read as an approval request's caller. Only an AI-app pass, which needs
 * the new columns, is refused, with an error that names `nextly migrate`,
 * and nothing is stored.
 *
 * The credentials the release before made are written in the columns it had,
 * not through the store, and their access tokens signed as the site signs
 * them, so each test meets the store only in the act it is about.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { authenticateAtCommandDoor } from "../../../api/command-door/authenticate";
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

import { CLIENT as AI_APP_CLIENT } from "./ai-app-client";

const SECRET = "an-integration-secret-of-plenty-of-characters";
const PERSON = {
  id: "before-migrate-person",
  email: "before-migrate@example.com",
};
const AUDIENCE = "http://localhost/admin/api/mcp";

/** The columns AI-app passes added, which the release before did not have. */
const ADDED_COLUMNS = [
  "connection_id",
  "allowed_by_roles",
  "audience",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "scope",
];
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

    /** Write `row` as the release before wrote it, in the columns it had. */
    const storeAsEarlier = async (
      row: Record<string, string | number | null>
    ): Promise<void> => {
      await current.adapter.executeQuery(
        `INSERT INTO ${CLI_CREDENTIALS_TABLE} (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).map(literal).join(", ")})`
      );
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
      await storeAsEarlier({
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
        },
      };
    };

    const passMadeEarlier = async (
      signIn: EarlierSignIn
    ): Promise<EarlierPass> => {
      const id = newCredentialId();
      const now = Date.now();
      const endsAt = now + CLI_CREDENTIAL_LIFETIMES.agentPassMs;
      await storeAsEarlier({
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
      const consent = service.beginAiAppConsent({
        userId: PERSON.id,
        connectionId: "before-migrate-connection",
        appName: "An AI app",
        audience: AUDIENCE,
        ...AI_APP_CLIENT,
        sessionEpoch,
      });

      const refusal: unknown = await consent.then(
        result => result,
        (error: unknown) => error
      );
      expect(NextlyError.is(refusal)).toBe(true);
      expect(NextlyError.is(refusal) && refusal.publicMessage).toMatch(
        /`nextly migrate`/
      );
      expect(
        await current.adapter.select(CLI_CREDENTIALS_TABLE, {
          columns: ["id"],
          where: { and: [{ column: "userId", op: "=", value: PERSON.id }] },
        })
      ).toEqual([]);
      // Ending the connection finds no pass to end, as none can be stored.
      await expect(
        service.endAiAppConnection(
          "before-migrate-connection",
          "connection-revoked",
          [AUDIENCE]
        )
      ).resolves.toBeUndefined();
    });
  }
);
