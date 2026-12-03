/**
 * The API key expiry alert as the regular check records it, and the changes
 * that close it.
 *
 * The check runs at an instant it is given, as the job runner gives it its
 * own, so each case moves that clock past a mark instead of waiting for it:
 * a key 15 days from its expiry gets nothing; past 14 days, its owner and the
 * super admin each get one alert and an editor none; past 3 days, still one
 * alert each, rewritten and unread again; past its expiry, the alert says so
 * and stays open. A check seen again at the same stage changes nothing.
 *
 * Revoking the key closes the alert for everyone, read straight from the
 * table before anyone opens the Inbox. Keys cannot be renewed on this
 * branch, so a renewal is stood in for by moving the key's expiry in the
 * database past 14 days; the next check closes its alert, and a second key
 * still inside its window keeps its own open, so a check that closed every
 * alert fails.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { container } from "../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import { isSuperAdmin } from "../../../services/lib/permissions";
import { JobRegistry } from "../../jobs/job-registry";
import type { NoticesService } from "../../notices/notices-service";
import { registeredNoticeKind } from "../../notices/notice-kinds";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import {
  API_KEY_EXPIRY_ALERTS_JOB,
  recordApiKeyExpiryAlerts,
} from "../api-key-expiry-alerts";
import {
  API_KEY_EXPIRY_NOTICE,
  API_KEYS_TABLE,
  apiKeyExpiryWords,
  type ApiKeyExpiryNoticeData,
} from "../api-key-expiry-notice";
import type { ApiKeyService } from "../services/api-key-service";

const DAY = 24 * 60 * 60 * 1000;

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({ dialect });
  return current;
}

/**
 * The people of one site: its super admin (the first account), the person
 * who makes the key, and an editor who did not make it.
 */
async function people(t: TestNextly) {
  const admin = await seedLiveAuthor(t);
  const owner = await seedLiveAuthor(t);
  const editor = await seedLiveAuthor(t);
  // Positive control: the fixture is the site it claims to be, so an alert
  // missing for the admin, or present for the editor, is the check's doing.
  expect(await isSuperAdmin(admin)).toBe(true);
  expect(await isSuperAdmin(owner)).toBe(false);
  expect(await isSuperAdmin(editor)).toBe(false);
  return { admin, owner, editor };
}

function keysOf(t: TestNextly): ApiKeyService {
  return t.getService("apiKeyService") as unknown as ApiKeyService;
}

function noticesOf(): NoticesService {
  return container.get<NoticesService>("noticesService");
}

/** The adapter's typed update, as fixtures write one column directly. */
async function writeColumn(
  t: TestNextly,
  table: string,
  id: string,
  values: Record<string, unknown>
): Promise<void> {
  const adapter = t.adapter as unknown as {
    update: (
      table: string,
      values: Record<string, unknown>,
      where: unknown
    ) => Promise<unknown>;
  };
  await adapter.update(table, values, {
    and: [{ column: "id", op: "=", value: id }],
  });
}

/**
 * A key named `name` made by `owner`, expiring at `expiresAt`. Made through
 * the service; its expiry is then set in the database, since a key's
 * duration is chosen from fixed lengths counted from the real clock.
 */
async function keyExpiringAt(
  t: TestNextly,
  owner: string,
  name: string,
  expiresAt: Date
): Promise<string> {
  const { meta } = await keysOf(t).createApiKey(owner, {
    name,
    tokenType: "read-only",
    expiresIn: "90d",
  });
  await writeColumn(t, API_KEYS_TABLE, meta.id, { expiresAt });
  return meta.id;
}

/**
 * Now, to the whole second: SQLite keeps a key's expiry to the second, so a
 * key's expiry set from it reads back as written on every dialect.
 */
function wholeSecond(): Date {
  return new Date(Math.floor(Date.now() / 1000) * 1000);
}

/** A stored JSON value: text on SQLite, a value elsewhere. */
function parsed(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value;
}

/** This key's alerts, straight from the table, sorted by person. */
async function alerts(t: TestNextly, keyId: string) {
  const rows = await t.adapter.select<{
    id: string;
    userId: string;
    data: unknown;
    readAt: unknown;
    resolvedAt: unknown;
    updatedAt: unknown;
  }>(NOTICES_TABLE, {
    columns: ["id", "userId", "data", "readAt", "resolvedAt", "updatedAt"],
    where: {
      and: [
        { column: "kind", op: "=", value: API_KEY_EXPIRY_NOTICE.key },
        { column: "subjectId", op: "=", value: keyId },
      ],
    },
  });
  return rows
    .map(row => ({
      ...row,
      data: parsed(row.data) as ApiKeyExpiryNoticeData,
      updatedAt: new Date(row.updatedAt as string | number | Date).getTime(),
    }))
    .sort((a, b) => a.userId.localeCompare(b.userId));
}

/** One run of the check at `now`, as the job runs it. */
async function check(t: TestNextly, now: Date) {
  return recordApiKeyExpiryAlerts(
    { adapter: t.adapter, notices: noticesOf() },
    now
  );
}

describe.each(getConfiguredTestDialects())(
  "the API key expiry alert (%s)",
  dialect => {
    it("is registered with the install, and its check is a sweep every jobs run asks", async () => {
      await boot(dialect);
      expect(registeredNoticeKind(API_KEY_EXPIRY_NOTICE.key)).toBe(
        API_KEY_EXPIRY_NOTICE
      );
      const sweeps = container
        .get<JobRegistry>("jobRegistry")
        .sweeps()
        .map(job => job.slug);
      expect(sweeps).toContain(API_KEY_EXPIRY_ALERTS_JOB);
    });

    it("alerts the owner and the super admin past 14 days, nobody else, and replaces it past 3 days, unread again", async () => {
      const t = await boot(dialect);
      const { admin, owner, editor } = await people(t);
      const start = wholeSecond();
      const expiresAt = new Date(start.getTime() + 15 * DAY);
      const key = await keyExpiringAt(t, owner, "Zapier", expiresAt);

      // 15 days away: no alert yet.
      await check(t, start);
      expect(await alerts(t, key)).toEqual([]);

      // Past the 14-day mark: one each, for the owner and the admin alone.
      const past14 = new Date(start.getTime() + 1.5 * DAY);
      await check(t, past14);
      const first = await alerts(t, key);
      expect(first.map(row => row.userId)).toEqual([admin, owner].sort());
      expect(first.map(row => row.userId)).not.toContain(editor);
      for (const row of first) {
        expect(row.data).toEqual({
          name: "Zapier",
          expiresAt: expiresAt.toISOString(),
          stage: "14-days",
        });
        expect(row.resolvedAt).toBeNull();
        expect(apiKeyExpiryWords(row.data, past14).title).toBe(
          "API key “Zapier” expires in 14 days"
        );
      }

      // Seen again later at the same stage, after the key is renamed:
      // nothing changes, and once read it stays read. A rename alone does
      // not bring the alert back.
      for (const row of first) {
        await noticesOf().markRead({ userId: row.userId, ids: [row.id] });
      }
      await keysOf(t).updateApiKey(key, owner, { name: "Zapier prod" });
      await check(t, new Date(start.getTime() + 5 * DAY));
      const same = await alerts(t, key);
      expect(same.map(row => row.updatedAt)).toEqual(
        first.map(row => row.updatedAt)
      );
      for (const row of same) expect(row.readAt).not.toBeNull();

      // Past the 3-day mark: still one each, the same rows, now saying 3
      // days under the key's new name, unread again.
      const past3 = new Date(start.getTime() + 12.5 * DAY);
      await check(t, past3);
      const second = await alerts(t, key);
      expect(second.map(row => row.id)).toEqual(first.map(row => row.id));
      for (const row of second) {
        expect(row.data.stage).toBe("3-days");
        expect(row.readAt).toBeNull();
        expect(row.resolvedAt).toBeNull();
        expect(apiKeyExpiryWords(row.data, past3).title).toBe(
          "API key “Zapier prod” expires in 3 days"
        );
      }
    });

    it("says the key expired once it has, and keeps the alert open", async () => {
      const t = await boot(dialect);
      const { admin, owner } = await people(t);
      const start = wholeSecond();
      const key = await keyExpiringAt(
        t,
        owner,
        "Zapier",
        new Date(start.getTime() + 2 * DAY)
      );
      await check(t, start);
      expect((await alerts(t, key)).map(row => row.data.stage)).toEqual([
        "3-days",
        "3-days",
      ]);

      const after = new Date(start.getTime() + 3 * DAY);
      await check(t, after);
      await check(t, new Date(start.getTime() + 10 * DAY));
      const rows = await alerts(t, key);
      expect(rows.map(row => row.userId)).toEqual([admin, owner].sort());
      for (const row of rows) {
        expect(row.data.stage).toBe("expired");
        expect(row.resolvedAt).toBeNull();
        expect(apiKeyExpiryWords(row.data, after).title).toBe(
          "API key “Zapier” expired"
        );
      }
    });

    it("closes the alert for everyone when the key is revoked, before anyone reads it", async () => {
      const t = await boot(dialect);
      const { owner } = await people(t);
      const start = wholeSecond();
      const key = await keyExpiringAt(
        t,
        owner,
        "Zapier",
        new Date(start.getTime() + 10 * DAY)
      );
      const other = await keyExpiringAt(
        t,
        owner,
        "Make",
        new Date(start.getTime() + 10 * DAY)
      );
      await check(t, start);
      expect(await alerts(t, key)).toHaveLength(2);

      await keysOf(t).revokeApiKey(key, owner);

      for (const row of await alerts(t, key)) {
        expect(row.resolvedAt).not.toBeNull();
      }
      // The other key's alerts are untouched.
      for (const row of await alerts(t, other)) {
        expect(row.resolvedAt).toBeNull();
      }
    });

    it("closes the alert on the next check once the key's expiry moves past 14 days, standing in for a renewal", async () => {
      const t = await boot(dialect);
      const { owner } = await people(t);
      const start = wholeSecond();
      const key = await keyExpiringAt(
        t,
        owner,
        "Zapier",
        new Date(start.getTime() + 10 * DAY)
      );
      const other = await keyExpiringAt(
        t,
        owner,
        "Make",
        new Date(start.getTime() + 10 * DAY)
      );
      await check(t, start);

      // Keys cannot be renewed here, so the expiry is moved in the database.
      await writeColumn(t, API_KEYS_TABLE, key, {
        expiresAt: new Date(start.getTime() + 90 * DAY),
      });
      const closed = await check(t, new Date(start.getTime() + DAY));

      expect(closed.closed).toBe(2);
      for (const row of await alerts(t, key)) {
        expect(row.resolvedAt).not.toBeNull();
      }
      for (const row of await alerts(t, other)) {
        expect(row.resolvedAt).toBeNull();
      }
    });

    it("closes the alert of a key that is gone, and of one made unlimited", async () => {
      const t = await boot(dialect);
      const { owner } = await people(t);
      const start = wholeSecond();
      const gone = await keyExpiringAt(
        t,
        owner,
        "Zapier",
        new Date(start.getTime() + 10 * DAY)
      );
      const unlimited = await keyExpiringAt(
        t,
        owner,
        "Make",
        new Date(start.getTime() + 10 * DAY)
      );
      await check(t, start);

      await t.adapter.delete(API_KEYS_TABLE, {
        and: [{ column: "id", op: "=", value: gone }],
      });
      await writeColumn(t, API_KEYS_TABLE, unlimited, { expiresAt: null });
      await check(t, new Date(start.getTime() + DAY));

      for (const id of [gone, unlimited]) {
        const rows = await alerts(t, id);
        expect(rows).toHaveLength(2);
        for (const row of rows) expect(row.resolvedAt).not.toBeNull();
      }
    });

    it("tells a person made super admin after the others on the next check", async () => {
      const t = await boot(dialect);
      const { admin, owner, editor } = await people(t);
      const start = wholeSecond();
      const key = await keyExpiringAt(
        t,
        owner,
        "Zapier",
        new Date(start.getTime() + 10 * DAY)
      );
      await check(t, start);
      expect((await alerts(t, key)).map(row => row.userId)).toEqual(
        [admin, owner].sort()
      );

      const superAdminRole = await t.adapter.select<{ id: unknown }>("roles", {
        columns: ["id"],
        where: { and: [{ column: "slug", op: "=", value: "super-admin" }] },
      });
      const roleId = String(superAdminRole[0]?.id);
      const users = t.nextly as unknown as {
        users: {
          update: (args: {
            id: string;
            data: Record<string, unknown>;
          }) => Promise<unknown>;
        };
      };
      await users.users.update({ id: editor, data: { roles: [roleId] } });
      expect(await isSuperAdmin(editor)).toBe(true);

      await check(t, new Date(start.getTime() + DAY));
      expect((await alerts(t, key)).map(row => row.userId)).toEqual(
        [admin, editor, owner].sort()
      );
    });
  }
);
