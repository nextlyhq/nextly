/**
 * A key's standing read by its id gives the verdict authentication gives the
 * same key presented raw, for every state a key can be in: active, revoked,
 * expired, its creator deactivated, and never issued.
 *
 * The two paths share one judgement of the key's row, so this table is what
 * holds them to it: a check added to one path and not the other, or the two
 * asked in a different order, shows here as a row where they disagree. The
 * active row also pins the role and the grants the id path reports to what
 * authentication resolves the same key to, so a change to either is seen by
 * comparing them.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { resetSessionStandingForTests } from "../../../../auth/session/session-standing";
import { defineCollection, text } from "../../../../config";
import { getDialectTables } from "../../../../database/index";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import {
  generateApiKey,
  resolveKeyCaller,
  type ApiKeyRefusalCause,
  type ApiKeyService,
} from "../api-key-service";

/** The part of the Direct API these tests drive, typed where the shim is not. */
interface Direct {
  users: {
    create(a: {
      email: string;
      password: string;
      data: Record<string, unknown>;
    }): Promise<{ item: { id: string } }>;
    update(a: { id: string; data: Record<string, unknown> }): Promise<unknown>;
  };
  permissions: {
    create(a: { data: Record<string, unknown> }): Promise<{
      item: { id: string };
    }>;
  };
  roles: {
    create(a: { data: Record<string, unknown> }): Promise<{
      item: { id: string };
    }>;
  };
}

const STATES = [
  "active",
  "revoked",
  "expired",
  "creator-inactive",
  "unknown",
] as const;
type KeyState = (typeof STATES)[number];
type Verdict = "active" | ApiKeyRefusalCause;

describe.each(getConfiguredTestDialects())(
  "a key's standing by its id and by its raw key (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let service: ApiKeyService;
    let roleId: string;
    /** Each state's key: its id, and the raw key authentication is handed. */
    const keys = {} as Record<KeyState, { id: string; raw: string }>;

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        collections: [
          defineCollection({
            slug: "posts",
            fields: [text({ name: "title" })],
          }),
        ],
      });
      const direct = t.nextly as unknown as Direct;
      service = t.getService("apiKeyService") as unknown as ApiKeyService;

      // The install's first account holds super-admin and may not be
      // deactivated while it is the only one, so the creators are others.
      await direct.users.create({
        email: "root@example.com",
        password: "Str0ng-P@ssw0rd!",
        data: { name: "Root", isActive: true },
      });
      const readPosts = await direct.permissions.create({
        data: {
          name: "read-posts",
          slug: "read-posts",
          action: "read",
          resource: "posts",
        },
      });
      const role = await direct.roles.create({
        data: {
          name: "Readers",
          slug: "readers",
          permissionIds: [readPosts.item.id],
        },
      });
      roleId = role.item.id;
      const creator = async (name: string) =>
        (
          await direct.users.create({
            email: `${name}@example.com`,
            password: "Str0ng-P@ssw0rd!",
            data: { name, isActive: true, roles: [roleId] },
          })
        ).item.id;
      const standing = await creator("standing");
      const leaving = await creator("leaving");

      const issue = async (userId: string, name: string) => {
        const made = await service.createApiKey(userId, {
          name,
          tokenType: "role-based",
          roleId,
          expiresIn: "unlimited",
        });
        return { id: String(made.meta.id), raw: made.key };
      };
      keys.active = await issue(standing, "active");
      keys.revoked = await issue(standing, "revoked");
      keys.expired = await issue(standing, "expired");
      keys["creator-inactive"] = await issue(leaving, "creator inactive");
      // Never issued: neither its id nor its hash is stored.
      keys.unknown = { id: randomUUID(), raw: generateApiKey().fullKey };

      await service.revokeApiKey(keys.revoked.id, standing);
      const { apiKeys } = getDialectTables(dialect);
      const db = t.adapter.getDrizzle() as unknown as {
        update(table: unknown): {
          set(values: Record<string, unknown>): {
            where(condition: unknown): Promise<unknown>;
          };
        };
      };
      await db
        .update(apiKeys)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(apiKeys.id, keys.expired.id));
      await direct.users.update({ id: leaving, data: { isActive: false } });
    }, 180_000);

    afterAll(async () => {
      resetSessionStandingForTests();
      await t?.destroy();
    });

    /** What authentication says of the raw key. */
    async function byHash(raw: string): Promise<Verdict> {
      let cause: ApiKeyRefusalCause | undefined;
      const accepted = await service.authenticateApiKey(raw, refused => {
        cause = refused;
      });
      if (accepted !== null) return "active";
      if (cause === undefined) throw new Error("refused with no cause");
      return cause;
    }

    it("gives the same verdict by id as by raw key, in every state", async () => {
      const table = { hash: {}, id: {} } as Record<
        "hash" | "id",
        Partial<Record<KeyState, Verdict>>
      >;
      for (const state of STATES) {
        table.hash[state] = await byHash(keys[state].raw);
        table.id[state] = (
          await service.keyStandingById(keys[state].id)
        ).verdict;
      }
      const expected = Object.fromEntries(STATES.map(state => [state, state]));
      expect(table).toEqual({ hash: expected, id: expected });
    });

    it("reports an active key's role and grants as authentication resolves them", async () => {
      const accepted = await service.authenticateApiKey(keys.active.raw);
      if (accepted === null) throw new Error("the active key was refused");
      const resolved = await resolveKeyCaller(service, accepted);
      const standing = await service.keyStandingById(keys.active.id);
      if (standing.verdict !== "active") {
        throw new Error(`the active key stands as ${standing.verdict}`);
      }
      expect(standing.roleId).toBe(roleId);
      expect(standing.roleId).toBe(accepted.roleId);
      expect(standing.userId).toBe(accepted.userId);
      expect(standing.tokenType).toBe(accepted.tokenType);
      expect(standing.roles).toEqual(resolved.roles);
      expect(standing.grants).toEqual(resolved.grants);
      expect(standing.grants.map(grant => grant.slug)).toEqual(["read-posts"]);
    });
  }
);
