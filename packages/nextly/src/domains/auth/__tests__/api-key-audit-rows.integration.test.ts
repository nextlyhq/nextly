/**
 * An API key created, changed or revoked is recorded in the security log, in
 * the same transaction as the change, naming who did it and the key by name,
 * id, access and expiry, and never holding any part of the key.
 *
 * Each row is scanned, every column, for the key itself, its prefix and its
 * hash: the prefix is what the keys list shows, so a row that copied the key's
 * listing would carry it. A changed description is named as a field that
 * changed, never by its text.
 */

// Sessions sign with `env.NEXTLY_SECRET`; set before any module reads env.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createHash } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { getDialectTables } from "../../../database/index";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  makeRole,
  makeUser,
  rest,
  rolledBack,
  securityRows,
  type SecurityRow,
} from "../../audit/__tests__/security-rows-fixture";
import type { ApiKeyService } from "../services/api-key-service";

const KEY_KINDS = [
  "api-key-created",
  "api-key-updated",
  "api-key-revoked",
] as const;

let handle: TestNextly | undefined;
afterEach(async () => {
  await handle?.destroy();
  handle = undefined;
});

/** A key as the create route answers it. */
interface Created {
  key: string;
  doc: {
    id: string;
    keyPrefix: string;
    expiresAt: string | null;
  };
}

async function boot(dialect: TestDialect): Promise<{ admin: string }> {
  handle = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
  // The install's first account is made super-admin by its creation.
  return { admin: await makeUser(handle, "admin@example.com") };
}

function keyRows(): Promise<SecurityRow[]> {
  return securityRows(handle!, KEY_KINDS);
}

async function create(
  admin: string,
  body: Record<string, unknown>
): Promise<Created> {
  const res = await rest({ session: admin }, "POST", ["api-keys"], body);
  expect(res.status, await res.clone().text()).toBe(201);
  return ((await res.json()) as { item: Created }).item;
}

/**
 * Every part of the key a row must not hold: the key, its prefix, its stored
 * hash, the public id it carries and its secret.
 */
function keyParts(created: Created): string[] {
  const parts = /^nx_live_([0-9a-f]{24})_(.+)$/.exec(created.key);
  expect(parts, "a key carrying an id").not.toBeNull();
  return [
    created.key,
    created.doc.keyPrefix,
    createHash("sha256").update(created.key).digest("hex"),
    parts![1],
    parts![2],
  ];
}

/** Whether any column of the row holds any of `parts`. */
function holdsAny(row: SecurityRow, parts: string[]): string[] {
  const text = Object.values(row.raw)
    .map(value =>
      typeof value === "string" ? value : JSON.stringify(value ?? null)
    )
    .join("\n");
  return parts.filter(part => text.includes(part));
}

/** The parts of a row the criteria name, for one comparison. */
function named(row: SecurityRow) {
  return {
    kind: row.kind,
    actorKind: row.actorKind,
    actorUserId: row.actorUserId,
    metadata: row.metadata,
  };
}

function apiKeys(): ApiKeyService {
  return handle!.getService("apiKeyService") as unknown as ApiKeyService;
}

describe.each(getConfiguredTestDialects())(
  "API key changes are recorded in the security log (%s)",
  dialect => {
    it("records a key created, renamed and revoked, and no part of the key", async () => {
      const { admin } = await boot(dialect);

      const created = await create(admin, {
        name: "frontend",
        description: "the shop's build",
        tokenType: "read-only",
        expiresIn: "30d",
      });
      const id = created.doc.id;
      const renamed = await rest(
        { session: admin },
        "PATCH",
        ["api-keys", id],
        { name: "storefront", description: "the shop's nightly build" }
      );
      expect(renamed.status, await renamed.clone().text()).toBe(200);
      const revoked = await rest({ session: admin }, "DELETE", [
        "api-keys",
        id,
      ]);
      expect(revoked.status, await revoked.clone().text()).toBe(200);

      const key = {
        apiKeyId: id,
        tokenType: "read-only",
        expiresAt: created.doc.expiresAt,
      };
      expect(created.doc.expiresAt).not.toBeNull();
      const rows = await keyRows();
      expect(rows.map(named)).toEqual([
        {
          kind: "api-key-created",
          actorKind: "staff",
          actorUserId: admin,
          metadata: { ...key, name: "frontend" },
        },
        {
          kind: "api-key-updated",
          actorKind: "staff",
          actorUserId: admin,
          metadata: {
            ...key,
            name: "storefront",
            changed: ["name", "description"],
          },
        },
        {
          kind: "api-key-revoked",
          actorKind: "staff",
          actorUserId: admin,
          metadata: { ...key, name: "storefront" },
        },
      ]);

      // The positive control for the scan below: the key's own row in the
      // keys table does hold its prefix and hash.
      const { apiKeys: table } = getDialectTables();
      const [stored] = (await (
        handle!.adapter.getDrizzle() as unknown as {
          select: () => {
            from: (t: unknown) => {
              where: (c: unknown) => Promise<Record<string, unknown>[]>;
            };
          };
        }
      )
        .select()
        .from(table)
        .where(eq(table.id, id))) as Record<string, unknown>[];
      expect(
        holdsAny(
          {
            ...rows[0],
            raw: stored,
          },
          keyParts(created)
        )
      ).toEqual(keyParts(created).slice(1, 3));

      for (const row of rows) {
        expect(holdsAny(row, keyParts(created)), row.kind).toEqual([]);
        expect(holdsAny(row, ["the shop's"]), row.kind).toEqual([]);
      }
    });

    it("names a role-based key's role, and a key that never expires", async () => {
      const { admin } = await boot(dialect);
      const role = await makeRole(handle!, "build-bot");

      const created = await create(admin, {
        name: "builder",
        tokenType: "role-based",
        roleId: role,
        expiresIn: "unlimited",
      });

      expect((await keyRows()).map(named)).toEqual([
        {
          kind: "api-key-created",
          actorKind: "staff",
          actorUserId: admin,
          metadata: {
            apiKeyId: created.doc.id,
            name: "builder",
            tokenType: "role-based",
            roleId: role,
            expiresAt: null,
          },
        },
      ]);
    });

    it("records a revocation once: revoking a revoked key records nothing", async () => {
      const { admin } = await boot(dialect);
      const created = await create(admin, {
        name: "once",
        tokenType: "read-only",
        expiresIn: "7d",
      });

      await apiKeys().revokeApiKey(created.doc.id, admin, { allUsers: true });
      await apiKeys().revokeApiKey(created.doc.id, admin, { allUsers: true });

      expect((await keyRows()).map(row => row.kind)).toEqual([
        "api-key-created",
        "api-key-revoked",
      ]);
    });

    // Creation and a change. A revocation's row is written the same way, but
    // a revocation also closes the key's expiry notice, which reads on a
    // connection of its own and so cannot run inside a caller's transaction.
    it("leaves no row for a key change rolled back", async () => {
      const { admin } = await boot(dialect);
      const created = await create(admin, {
        name: "kept",
        tokenType: "read-only",
        expiresIn: "7d",
      });

      await rolledBack(handle!, () =>
        apiKeys().createApiKey(admin, {
          name: "never",
          tokenType: "read-only",
          expiresIn: "7d",
        })
      );
      await rolledBack(handle!, () =>
        apiKeys().updateApiKey(
          created.doc.id,
          admin,
          { name: "never" },
          { allUsers: true }
        )
      );

      const keys = await apiKeys().listApiKeys(admin, { allUsers: true });
      expect(keys.map(k => [k.name, k.isActive])).toEqual([["kept", true]]);
      expect((await keyRows()).map(row => row.kind)).toEqual([
        "api-key-created",
      ]);
    });
  }
);
