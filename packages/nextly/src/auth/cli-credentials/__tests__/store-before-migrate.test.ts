/**
 * Ending an AI app's connection on a table `nextly migrate` has not yet given
 * the issuing plugin: a pass there names no issuer, and a pass naming none is
 * ended for the plugin that holds its audience, by its connection and by its
 * own token. The write is what is asserted, so this needs no database; the
 * same is held on every dialect in
 * `cli-credentials-before-migrate.integration.test.ts`.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { getColumns } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getDialectTables } from "../../../database/index";
import { liveColumnNames } from "../../../domains/schema/pipeline/diff/introspect-live";
import { CLI_CREDENTIALS_TABLE } from "../../../schemas/cli-credentials/table-name";
import { hashRefreshToken, mintRefreshToken } from "../refresh-token";
import { createCliCredentialService } from "../service";
import { cliCredentialStore } from "../store";

import { askedBy, CLIENT, PLUGIN, RENEWAL } from "./ai-app-client";

vi.mock(
  import("../../../domains/schema/pipeline/diff/introspect-live"),
  async importActual => ({
    ...(await importActual()),
    liveColumnNames: vi.fn(),
  })
);

// A fixture signing key: long enough for HS256, plainly not a real one.
const SECRET = "fixture-".repeat(6);
const AUDIENCE = "https://site.example/admin/api/mcp";
const PASS_ID = "ncc_00000000000000000000000000000001";

/** The table's columns, by their names in the database, but `without`. */
function tableWithout(...without: string[]): void {
  const names = Object.values(
    getColumns(getDialectTables("sqlite").nextlyCliCredentials)
  ).map(column => column.name);
  vi.mocked(liveColumnNames).mockResolvedValue(
    new Map([
      [
        CLI_CREDENTIALS_TABLE,
        new Set(names.filter(name => !without.includes(name))),
      ],
    ])
  );
}

/** One stored pass, read as a table without the newest columns holds it. */
function siteWithOnePass() {
  const refreshToken = mintRefreshToken(SECRET, PASS_ID, 1, "ai-app-pass");
  const now = Date.now();
  const stored = {
    id: PASS_ID,
    purpose: "ai-app-pass",
    userId: "u1",
    familyId: PASS_ID,
    door: "ai-app",
    refreshTokenHash: hashRefreshToken(refreshToken),
    refreshGeneration: 1,
    sessionEpoch: 0,
    createdAt: now,
    idleEndsAt: now + 60_000,
    endsAt: now + 60_000,
    connectionId: "connection-1",
    allowedByRoles: "[]",
    audience: AUDIENCE,
    clientId: CLIENT.clientId,
    redirectUri: CLIENT.redirectUri,
    codeChallenge: CLIENT.codeChallenge,
    scope: null,
  };
  const updateCount =
    vi.fn<(table: string, set: object, where: object) => Promise<number>>();
  updateCount.mockResolvedValue(1);
  const adapter = {
    getDrizzle: () => ({}),
    getCapabilities: () => ({ dialect: "sqlite" }),
    select: async () => [stored],
    updateCount,
  } as unknown as DrizzleAdapter;
  const service = createCliCredentialService({
    store: cliCredentialStore(adapter),
    secret: SECRET,
  });
  return { service, updateCount, refreshToken };
}

/** The write that ends the connection's pass on such a table. */
const ENDED = [
  CLI_CREDENTIALS_TABLE,
  expect.objectContaining({ revokedReason: "connection-revoked" }),
  {
    and: [
      { column: "connectionId", op: "=", value: "connection-1" },
      { column: "audience", op: "IN", value: [AUDIENCE] },
      { column: "revokedAt", op: "IS NULL" },
    ],
  },
];

beforeEach(() => {
  tableWithout("ceiling", "issued_by");
});

describe("on a table without the ceiling and the issuing plugin", () => {
  it("ends a connection's pass, by its audience alone", async () => {
    const { service, updateCount } = siteWithOnePass();
    await service.endAiAppConnection(
      "connection-1",
      "connection-revoked",
      askedBy(AUDIENCE)
    );
    expect(updateCount.mock.calls).toEqual([ENDED]);
  });

  it("ends it by its own token too", async () => {
    const { service, updateCount, refreshToken } = siteWithOnePass();
    await service.revokeAiAppToken(refreshToken, askedBy(AUDIENCE));
    expect(updateCount.mock.calls).toEqual([ENDED]);
  });

  it("still refuses to renew the pass, and writes nothing", async () => {
    const { service, updateCount, refreshToken } = siteWithOnePass();
    expect(
      await service.renewAiAppPass(refreshToken, RENEWAL, askedBy(AUDIENCE))
    ).toEqual({ ok: false, reason: "invalid" });
    expect(updateCount).not.toHaveBeenCalled();
  });
});

describe("on a table with them", () => {
  it("names the issuing plugin in the write", async () => {
    tableWithout();
    const { service, updateCount } = siteWithOnePass();
    await service.endAiAppConnection(
      "connection-1",
      "connection-revoked",
      askedBy(AUDIENCE)
    );
    expect(updateCount.mock.calls[0]?.[2]).toMatchObject({
      and: expect.arrayContaining([
        {
          or: [
            { column: "issuedBy", op: "=", value: PLUGIN },
            { column: "issuedBy", op: "IS NULL" },
          ],
        },
      ]),
    });
  });
});

describe("on a table without the connection", () => {
  it("writes nothing, since no pass can be stored there", async () => {
    tableWithout("connection_id", "ceiling", "issued_by");
    const { service, updateCount } = siteWithOnePass();
    await service.endAiAppConnection(
      "connection-1",
      "connection-revoked",
      askedBy(AUDIENCE)
    );
    expect(updateCount).not.toHaveBeenCalled();
  });
});
