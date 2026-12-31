/**
 * The Activity log's export, through its route, on every configured dialect.
 *
 * - Exactly the list's rows: for an owner, an admin and an Editor given
 *   "View activity log", and for three sets of filters, the rows an export
 *   holds are the rows walking `GET /api/activity-log` with the same filters
 *   gives, in the same order. A JSON export's rows equal the list's items,
 *   times included on a site with a time zone; a CSV export's records name
 *   the same rows. The IP address and browser columns are an owner's, header
 *   included.
 * - The format: every row of an every-kind log fits `nextly-activity/1`, and
 *   the whole file does.
 * - The pace: the route answers having read one page, and reads each later
 *   page only when the file is read on; on a log of 100,000 rows the memory a
 *   whole export takes stays under a fixed bound.
 * - The record: one `activity-log-exported` row per export, there before the
 *   first byte is read, whether the export finishes, fails part-way or is
 *   stopped; none for an export refused. The exporter sees their own export,
 *   and an owner every export; any other reader, a reader of people
 *   included, does not.
 * - Who may export: a person signed in to the admin with "View activity log",
 *   by a POST from the app's own origin. A GET, a HEAD and a cross-site POST
 *   are refused, and so are an API key, a body that isn't an export's, a
 *   format, `before` and `limit` the export does not take.
 *
 * The 100,000-row case runs on SQLite and PostgreSQL every time, and on MySQL
 * on request (`NEXTLY_ACTIVITY_READ_PERF=1`), as the read's own timing does.
 * Its numbers are written where `NEXTLY_ACTIVITY_EXPORT_OUT` names, since the
 * run keeps no console output.
 *
 * @module api/__tests__/activity-log-export.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { writeFileSync } from "node:fs";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  superAdminUser,
} from "../../__tests__/fixtures/permission-holders";
import { defineCollection, text } from "../../config";
import { getDialectTables } from "../../database/index";
import { container } from "../../di/container";
import { presetHolder } from "../../domains/audit/__tests__/activity-log-viewers";
import { sessionCookie } from "../../domains/audit/__tests__/security-rows-fixture";
import { activityExportFileSchema } from "../../domains/audit/activity-export-format";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import type { GeneralSettingsService } from "../../services/general-settings/general-settings-service";
import { sanitizeConfig } from "../../shared/types/config";

import {
  at,
  emptyTheLog,
  get,
  insertActivity,
  insertSecurity,
  page,
  walk,
  type Item,
} from "./activity-log-requests";

/**
 * The read's pages, counted, made to fail on the one `failOn` names, and
 * with `beforeRead` run as each is asked for: where the large case measures
 * what the export holds while it reads.
 */
const reads = vi.hoisted(() => ({
  count: 0,
  failOn: undefined as number | undefined,
  beforeRead: undefined as (() => void) | undefined,
}));

vi.mock("../../domains/audit/activity-log-read", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("../../domains/audit/activity-log-read")
    >();
  return {
    ...actual,
    listActivityLog: (...args: Parameters<typeof actual.listActivityLog>) => {
      reads.count += 1;
      reads.beforeRead?.();
      if (reads.count === reads.failOn) {
        return Promise.reject(new Error("the page could not be read"));
      }
      return actual.listActivityLog(...args);
    },
  };
});

const POSTS = "ax_posts";
/** Its read rule admits the entries titled "open", and no other. */
const RULES = "ax_rules";
const KEY_ID = "ax-key-till-sync";
const SIGN_IN = {
  ipAddress: "203.0.113.7",
  userAgent: "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0",
};
/** Enough of the owner's saves that a whole export takes several pages. */
const SAVES = 230;

let current: TestNextly | undefined;

afterEach(async () => {
  reads.count = 0;
  reads.failOn = undefined;
  reads.beforeRead = undefined;
  await current?.destroy();
  current = undefined;
});

interface Fixture {
  t: TestNextly;
  owner: string;
  admin: string;
  /** An Editor given "View activity log". */
  editor: string;
  /** Another Editor given it. */
  editor2: string;
  /** An Editor without it. */
  outsider: string;
}

async function boot(dialect: TestDialect): Promise<Fixture> {
  const opened = { presets: ["admin", "editor"] as ("admin" | "editor")[] };
  const t = await createTestNextly({
    dialect,
    seedPublic: true,
    collections: [
      defineCollection({
        slug: POSTS,
        grants: opened,
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: RULES,
        grants: opened,
        access: { read: () => ({ title: { equals: "open" } }) },
        fields: [text({ name: "title" })],
      }),
    ],
  });
  current = t;
  const owner = await superAdminUser(t, "ax-owner");
  const admin = await presetHolder(t, "admin");
  const editor = await presetHolder(t, "editor");
  const editor2 = await presetHolder(t, "editor");
  await grantTo(t, editor, "read", ["activity-log"]);
  await grantTo(t, editor2, "read", ["activity-log"]);
  const outsider = await presetHolder(t, "editor");
  await emptyTheLog(t);
  return { t, owner, admin, editor, editor2, outsider };
}

/**
 * A log of every kind and actor, on both records, with enough of the
 * owner's saves that a whole export takes several pages, and rows about an
 * entry the Editor's and the admin's read rule refuses.
 */
async function writeFixture(f: Fixture): Promise<void> {
  const create = async (collection: string, title: string) =>
    String((await f.t.nextly.create({ collection, data: { title } })).item.id);
  const post = await create(POSTS, "Gift cards are back");
  const hidden = await create(RULES, "hidden");
  const now = new Date();
  await (
    f.t.adapter.getDrizzle() as unknown as {
      insert(table: unknown): { values(row: unknown): Promise<unknown> };
    }
  )
    .insert(getDialectTables(f.t.adapter.dialect).apiKeys)
    .values({
      id: KEY_ID,
      name: "Till sync",
      keyHash: "0".repeat(64),
      keyPrefix: "nx_live_ax",
      tokenType: "full-access",
      userId: f.owner,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
  await emptyTheLog(f.t);
  await insertActivity(f.t, [
    ...Array.from({ length: SAVES }, (_, i) => ({
      id: `a-save-${String(i).padStart(4, "0")}`,
      createdAt: at(1000 + i),
      actorType: "user",
      userId: f.owner,
      userName: f.owner,
      collection: POSTS,
      subjectKind: "collection",
      entryId: post,
      entryTitle: '=HYPERLINK("https://example.test")',
      metadata: { changedFields: ["title"] },
    })),
    ...Array.from({ length: 20 }, (_, i) => ({
      id: `a-hidden-${String(i).padStart(2, "0")}`,
      createdAt: at(900 + i),
      actorType: "user",
      userId: f.owner,
      userName: f.owner,
      collection: RULES,
      subjectKind: "collection",
      entryId: hidden,
    })),
    {
      id: "a-agent",
      createdAt: at(800),
      actorType: "user",
      userId: f.admin,
      userName: f.admin,
      agentName: "Docs Agent",
      agentSessionId: "0b1c2d3e-4f50-4617-8899-aabbccddee01",
      door: "command",
      approvedVia: "phone",
      collection: POSTS,
      subjectKind: "collection",
      entryId: post,
      metadata: { published: true, changedFields: ["status"] },
    },
    {
      id: "a-key",
      createdAt: at(790),
      actorType: "apiKey",
      userId: KEY_ID,
      action: "create",
      collection: POSTS,
      subjectKind: "collection",
      entryId: post,
    },
    {
      id: "a-settings",
      createdAt: at(780),
      actorType: "user",
      userId: f.admin,
      userName: f.admin,
      // A provider's name is a person's to choose: one that would be a
      // formula in a spreadsheet.
      entryTitle: "=SUM(1) SMTP",
      collection: "email-providers",
      subjectKind: "settings",
      metadata: { changedFields: ["host"] },
    },
    {
      id: "a-deploy",
      createdAt: at(770),
      actorType: "system",
      userId: "system",
      deploymentHost: "Vercel build",
      deploymentCommit: "3f2a1c9aa0",
      action: "run",
      collection: "database",
      subjectKind: "media",
    },
    {
      id: "a-automation",
      createdAt: at(760),
      actorType: "automation",
      userId: f.admin,
      entryTitle: "Nightly import",
      collection: "settings",
      subjectKind: "settings",
    },
    {
      id: "a-read",
      createdAt: at(750),
      actorType: "user",
      userId: f.editor,
      userName: f.editor,
      agentName: "Cursor",
      agentSessionId: "0b1c2d3e-4f50-4617-8899-aabbccddee02",
      door: "chat-app",
      action: "read",
      collection: POSTS,
      subjectKind: "collection",
      locale: "fr",
    },
  ]);
  await insertSecurity(f.t, [
    {
      id: "s-sign-in",
      kind: "login-succeeded",
      createdAt: at(1000),
      actorKind: "staff",
      actorUserId: f.editor,
      targetUserId: f.editor,
      ...SIGN_IN,
    },
    {
      id: "s-failed",
      kind: "login-failed",
      createdAt: at(700),
      actorKind: "anonymous",
      targetUserId: f.editor,
      metadata: { reason: "invalid-credentials" },
      ...SIGN_IN,
    },
    {
      id: "s-csrf",
      kind: "csrf-failed",
      createdAt: at(690),
      actorKind: "anonymous",
      metadata: { reason: "missing-token" },
    },
    {
      id: "s-role",
      kind: "role-assigned",
      createdAt: at(680),
      actorKind: "staff",
      actorUserId: f.owner,
      targetUserId: f.editor,
      metadata: { roleId: "ax-role", role: "editor" },
    },
    {
      id: "s-key",
      kind: "api-key-created",
      createdAt: at(670),
      actorKind: "staff",
      actorUserId: f.owner,
      metadata: { apiKeyId: KEY_ID, name: "Till sync" },
    },
    {
      id: "s-download",
      kind: "file.downloaded",
      createdAt: at(660),
      actorKind: "staff",
      actorUserId: f.admin,
      metadata: { collection: POSTS, id: post, delivery: "stream" },
    },
    {
      id: "s-plugin",
      kind: "acme.thing-done",
      createdAt: at(650),
      actorKind: "staff",
      actorUserId: f.owner,
      metadata: { count: 1 },
    },
  ]);
}

/** The app's own origin, as the admin's requests carry it. */
const ORIGIN = "http://localhost";

/**
 * A request to the export's address as `userId`, by `method`, with `body` as
 * its JSON and the admin's own origin unless `headers` say otherwise.
 */
async function exportRequest(
  userId: string,
  method: "GET" | "HEAD" | "POST",
  body: unknown,
  headers: Record<string, string> = {}
): Promise<Response> {
  const handlers = createDynamicHandlers({
    config: sanitizeConfig({ collections: [] }),
  });
  const path = ["activity-log", "export"];
  const request = new Request(`${ORIGIN}/api/${path.join("/")}`, {
    method,
    headers: {
      cookie: await sessionCookie(userId),
      origin: ORIGIN,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const ctx = { params: Promise.resolve({ params: path }) };
  // HEAD is answered by the GET handler, as Next answers it.
  return method === "POST"
    ? handlers.POST(request, ctx)
    : handlers.GET(request, ctx);
}

/**
 * An export as `userId`, as the admin asks one: `format`, and the list's
 * filters by their query names, in a same-origin POST.
 */
async function exportAs(
  userId: string,
  search: Record<string, string>,
  headers: Record<string, string> = {}
): Promise<Response> {
  const { format, ...filters } = search;
  return exportRequest(
    userId,
    "POST",
    { ...(format === undefined ? {} : { format }), filters },
    headers
  );
}

/** A whole export's body, failing on any answer but a file. */
async function fileOf(response: Response): Promise<string> {
  if (response.status !== 200) {
    throw new Error(
      `the export answered ${response.status}: ${await response.text()}`
    );
  }
  const bytes = await response.arrayBuffer();
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
}

/** A CSV file's records, read as a spreadsheet reads them. */
function csvRecords(text: string): string[][] {
  const body = text.startsWith("﻿") ? text.slice(1) : text;
  const records: string[][] = [];
  let cells: string[] = [];
  let i = 0;
  while (i < body.length) {
    expect(body[i], `a quoted cell at ${i}`).toBe('"');
    let cell = "";
    i += 1;
    for (;;) {
      if (body[i] === '"' && body[i + 1] === '"') {
        cell += '"';
        i += 2;
      } else if (body[i] === '"') {
        i += 1;
        break;
      } else {
        cell += body[i];
        i += 1;
      }
    }
    cells.push(cell);
    if (body[i] === ",") {
      i += 1;
    } else {
      expect(body.slice(i, i + 2)).toBe("\r\n");
      i += 2;
      records.push(cells);
      cells = [];
    }
  }
  return records;
}

/** The export rows the security log holds, oldest first. */
async function exportRows(t: TestNextly): Promise<Record<string, unknown>[]> {
  const rows = await t.adapter.select<Record<string, unknown>>("audit_log", {
    where: {
      and: [{ column: "kind", op: "=", value: "activity-log-exported" }],
    },
    // The log's own order, oldest first: by when, then by id, as the read
    // breaks a tie. MySQL keeps whole seconds, so rows written in one second
    // tie on their time and would otherwise come back in any order.
    orderBy: [
      { column: "createdAt", direction: "asc" },
      { column: "id", direction: "asc" },
    ],
  });
  return rows.map(row => ({
    ...row,
    metadata:
      typeof row.metadata === "string"
        ? (JSON.parse(row.metadata) as unknown)
        : row.metadata,
  }));
}

/** How many rows both of the log's tables hold. */
async function logSize(t: TestNextly): Promise<number> {
  return (
    (await t.adapter.select("activity_log", {})).length +
    (await t.adapter.select("audit_log", {})).length
  );
}

/** The three sets of filters every reader exports under. */
function filterSets(f: Fixture): Record<string, string>[] {
  return [
    {},
    {
      type: "security",
      from: at(0).toISOString(),
      to: at(5000).toISOString(),
    },
    { who: `user:${f.owner}`, action: "saved" },
  ];
}

describe.each(getConfiguredTestDialects())(
  "the Activity log's export (%s)",
  dialect => {
    it("holds exactly the rows the list walks, in its order, for each reader and set of filters", async () => {
      const f = await boot(dialect);
      await writeFixture(f);
      for (const [name, reader] of [
        ["owner", f.owner],
        ["admin", f.admin],
        ["editor", f.editor],
      ] as const) {
        for (const search of filterSets(f)) {
          const label = `${name} ${JSON.stringify(search)}`;
          const listed = await walk(reader, search);
          // The walk is of the list's own page size; the export's is the
          // largest, so the two agree whatever the size.
          const json = activityExportFileSchema.parse(
            JSON.parse(
              await fileOf(
                await exportAs(reader, { ...search, format: "json" })
              )
            )
          );
          expect(json.rows, label).toEqual(listed.items);
          expect(json.owner, label).toBe(name === "owner");
          // The CSV, walked again: the JSON export's own row is now in the
          // log, and in the list of anyone who reads it.
          const relisted = await walk(reader, search);
          const records = csvRecords(
            await fileOf(await exportAs(reader, { ...search, format: "csv" }))
          );
          const [header, ...rows] = records;
          const reference = header.indexOf("Reference");
          expect(
            rows.map(cells => cells[reference]),
            label
          ).toEqual(relisted.items.map(item => item.id));
          for (const cells of rows)
            expect(cells, label).toHaveLength(header.length);
          if (name === "owner") {
            expect(header.slice(-2), label).toEqual(["IP address", "Browser"]);
          } else {
            expect(header, label).not.toContain("IP address");
            expect(header, label).not.toContain("Browser");
            for (const row of json.rows) {
              expect(Object.keys(row), label).not.toContain("ipAddress");
              expect(Object.keys(row), label).not.toContain("userAgent");
            }
          }
        }
      }
      // The control: the cases reach several pages and the owner-only fields.
      const whole = await walk(f.owner, { limit: "100" });
      expect(whole.pages).toBeGreaterThan(2);
      const ownerCsv = csvRecords(
        await fileOf(await exportAs(f.owner, { format: "csv" }))
      );
      expect(ownerCsv.flat()).toContain(SIGN_IN.ipAddress);
      // The Editor's view leaves out rows the owner's holds.
      const editorIds = (await walk(f.editor, {})).items.map(i => i.id);
      expect(editorIds).not.toContain("security:s-sign-in");
      expect(editorIds).not.toContain("activity:a-hidden-00");
    });

    it("writes every row of an every-kind log in the format, guarded in the CSV", async () => {
      const f = await boot(dialect);
      await writeFixture(f);
      const file = activityExportFileSchema.parse(
        JSON.parse(await fileOf(await exportAs(f.owner, { format: "json" })))
      );
      const kinds = new Set(file.rows.map(row => row.kind.id));
      for (const kind of [
        "collection",
        "agent-read",
        "email-providers",
        "login-succeeded",
        "login-failed",
        "csrf-failed",
        "role-assigned",
        "api-key-created",
        "file.downloaded",
        "acme.thing-done",
      ]) {
        expect(kinds, kind).toContain(kind);
      }
      const csv = await fileOf(await exportAs(f.owner, { format: "csv" }));
      // An entry's title that would be a formula is written guarded.
      expect(csv).toContain(`"'=HYPERLINK(""https://example.test"")"`);
      expect(csv).not.toMatch(/(^|,)"=HYPERLINK/m);
      // A settings row names what it is about by the name its row stored,
      // whole in the JSON and guarded in the CSV.
      expect(
        file.rows.find(row => row.id === "activity:a-settings")?.target
      ).toEqual({
        kind: "settings",
        slug: "email-providers",
        label: "=SUM(1) SMTP",
      });
      expect(csv).toContain(`"'=SUM(1) SMTP"`);
      expect(csv).not.toMatch(/(^|,)"=SUM/m);
    });

    it("never writes a stored key the row's kind does not declare, in either format", async () => {
      const f = await boot(dialect);
      await writeFixture(f);
      // Rows stored with a key their kind does not declare, as a row written
      // before facts were projected, or around the projection, may be.
      const marker = "undeclared-7f3c";
      await insertSecurity(f.t, [
        {
          id: "s-undeclared",
          kind: "login-succeeded",
          createdAt: at(2000),
          actorKind: "staff",
          actorUserId: f.editor,
          targetUserId: f.editor,
          metadata: { strategy: "password", note: marker },
        },
      ]);
      await insertActivity(f.t, [
        {
          id: "a-undeclared",
          createdAt: at(2001),
          actorType: "user",
          userId: f.owner,
          userName: f.owner,
          collection: "email-providers",
          subjectKind: "settings",
          metadata: { changedFields: ["host"], note: marker },
        },
      ]);
      for (const format of ["json", "csv"]) {
        const text = await fileOf(await exportAs(f.owner, { format }));
        expect(text, format).not.toContain(marker);
        expect(text, format).not.toContain('"note"');
        // The control: the rows are in the file, with their declared facts.
        expect(text, format).toContain("security:s-undeclared");
        expect(text, format).toContain("activity:a-undeclared");
        expect(text, format).toMatch(/strategy[^,]*password/);
      }
    });

    it("gives a JSON export's rows exactly as the list does on a site with a time zone", async () => {
      const f = await boot(dialect);
      await writeFixture(f);
      await container
        .get<GeneralSettingsService>("generalSettingsService")
        .updateSettings({ timezone: "Asia/Karachi" });
      const listed = await walk(f.owner, { type: "security" });
      const text = await fileOf(
        await exportAs(f.owner, { type: "security", format: "json" })
      );
      const file = activityExportFileSchema.parse(JSON.parse(text));
      expect(file.rows).toEqual(listed.items);
      // The control: the list's times are in the site's zone, not UTC.
      expect(listed.items[0].at.endsWith("+05:00")).toBe(true);
      expect(file.exportedAt.endsWith("+05:00")).toBe(true);
    });

    it("answers having read one page, and reads each later one only as the file is read", async () => {
      const f = await boot(dialect);
      await writeFixture(f);
      for (const format of ["json", "csv"]) {
        reads.count = 0;
        const response = await exportAs(f.owner, { format });
        expect(response.status).toBe(200);
        // Nothing but the first page was read to answer: a pass that read
        // the whole body to rewrite it would have read every page.
        expect(reads.count, format).toBe(1);
        const reader = (
          response.body as ReadableStream<Uint8Array>
        ).getReader();
        let taken = 0;
        for (;;) {
          const { done } = await reader.read();
          if (done) break;
          taken += 1;
          await new Promise(resolve => setTimeout(resolve, 10));
          expect(reads.count, `${format} after ${taken}`).toBeLessThanOrEqual(
            taken + 1
          );
        }
        expect(taken, format).toBeGreaterThan(2);
        expect(reads.count, format).toBe(taken);
      }
    });

    it("records one row per export before its first byte, finished, failed or stopped", async () => {
      const f = await boot(dialect);
      await writeFixture(f);
      const browser = ["Mozilla/5.0", "(Macintosh)", "Safari/605.1.15"].join(
        " "
      );
      const sizeBefore = await logSize(f.t);

      // Finished.
      const search = { type: "content", from: at(0).toISOString() };
      const finished = await exportAs(
        f.owner,
        { ...search, format: "csv" },
        { "user-agent": browser }
      );
      expect(finished.status).toBe(200);
      // There before a byte is read.
      expect(await exportRows(f.t)).toHaveLength(1);
      await fileOf(finished);
      const [row] = await exportRows(f.t);
      // Each export's row, by the id it added: rows written in one second
      // tie on their time, so their order says nothing of which came first.
      const ids = [String(row.id)];
      const addedRow = (rows: Record<string, unknown>[]) => {
        const added = rows.filter(each => !ids.includes(String(each.id)));
        expect(added).toHaveLength(1);
        ids.push(String(added[0].id));
        return added[0];
      };
      expect(row).toMatchObject({
        kind: "activity-log-exported",
        actorKind: "staff",
        actorUserId: f.owner,
        targetUserId: null,
        userAgent: browser,
        // Proxy headers are not trusted here, so no address is read.
        ipAddress: null,
        metadata: {
          format: "csv",
          filters: {
            types: ["content"],
            sources: [],
            from: at(0).toISOString(),
            plugin: [],
          },
        },
      });
      // One row, and nothing else written.
      expect(await logSize(f.t)).toBe(sizeBefore + 1);

      // Failed on its third page.
      reads.count = 0;
      reads.failOn = 3;
      const failed = await exportAs(f.owner, { format: "json" });
      expect(failed.status).toBe(200);
      addedRow(await exportRows(f.t));
      const failedReader = (
        failed.body as ReadableStream<Uint8Array>
      ).getReader();
      const decoder = new TextDecoder();
      let partial = "";
      await expect(
        (async () => {
          for (;;) {
            const { done, value } = await failedReader.read();
            if (done) return;
            partial += decoder.decode(value, { stream: true });
          }
        })()
      ).rejects.toThrow();
      expect(partial.startsWith('{"format":"nextly-activity/1"')).toBe(true);
      expect(partial).not.toContain('"complete"');
      reads.failOn = undefined;
      expect(await exportRows(f.t)).toHaveLength(2);

      // Stopped after its first chunk.
      reads.count = 0;
      const stopped = await exportAs(f.owner, { format: "csv" });
      const stoppedReader = (
        stopped.body as ReadableStream<Uint8Array>
      ).getReader();
      await stoppedReader.read();
      await stoppedReader.cancel();
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(reads.count).toBeLessThanOrEqual(2);
      const rows = await exportRows(f.t);
      addedRow(rows);
      // The three rows in the order the exports were made.
      expect(
        ids.map(
          id =>
            (
              rows.find(each => String(each.id) === id)?.metadata as {
                format: string;
              }
            ).format
        )
      ).toEqual(["csv", "json", "csv"]);
      expect(await logSize(f.t)).toBe(sizeBefore + 3);
    });

    it("refuses an API key, a reader without the permission, and what an export does not take, recording nothing", async () => {
      const f = await boot(dialect);
      await writeFixture(f);
      const apiKeys = f.t.getService("apiKeyService") as unknown as {
        createApiKey: (
          userId: string,
          input: { name: string; tokenType: string; expiresIn: string }
        ) => Promise<{ key: string }>;
      };
      const { key } = await apiKeys.createApiKey(f.owner, {
        name: "export attempt",
        tokenType: "full-access",
        expiresIn: "unlimited",
      });
      const sizeBefore = await logSize(f.t);
      const handlers = createDynamicHandlers({
        config: sanitizeConfig({ collections: [] }),
      });
      const path = ["activity-log", "export"];
      const byKey = await handlers.POST(
        new Request(`http://localhost/api/${path.join("/")}`, {
          method: "POST",
          headers: {
            authorization: ["Bearer", key].join(" "),
            "content-type": "application/json",
          },
          body: JSON.stringify({ format: "csv" }),
        }),
        { params: Promise.resolve({ params: path }) }
      );
      expect(byKey.status).toBe(403);
      expect(await byKey.json()).toMatchObject({
        error: {
          code: "FORBIDDEN",
          message: "Only a signed-in person can export the activity log.",
        },
      });
      // The control: the same key reads the list, which records nothing.
      const listByKey = await handlers.GET(
        new Request("http://localhost/api/activity-log", {
          headers: { authorization: ["Bearer", key].join(" ") },
        }),
        { params: Promise.resolve({ params: ["activity-log"] }) }
      );
      expect(listByKey.status).toBe(200);

      expect((await exportAs(f.outsider, { format: "csv" })).status).toBe(403);
      // A cursor the list itself handed out, so only the export's own refusal
      // of paging can turn it away.
      const cursor = (await page(f.owner, { limit: "100" })).meta.nextBefore;
      expect(cursor).toBeDefined();
      const refusedSearches: Record<string, string>[] = [
        {},
        { format: "xml" },
        { format: "CSV" },
        { format: "csv", before: String(cursor) },
        { format: "json", limit: "5" },
        { format: "csv", from: "yesterday" },
      ];
      const refusedBodies: unknown[] = [
        ...refusedSearches.map(({ format, ...filters }) => ({
          ...(format === undefined ? {} : { format }),
          filters,
        })),
        // A body that isn't the export's: a stray key, a filter of no kind.
        { format: "csv", filters: {}, everything: true },
        { format: "csv", filters: { type: 3 } },
        "csv",
      ];
      for (const body of refusedBodies) {
        const refused = await exportRequest(f.owner, "POST", body);
        expect(refused.status, JSON.stringify(body)).toBe(400);
        expect(
          (await refused.json()) as { error: { code: string } },
          JSON.stringify(body)
        ).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
      }
      expect(await exportRows(f.t)).toEqual([]);
      expect(await logSize(f.t)).toBe(sizeBefore);
    });

    it("exports only for a POST from the app's own origin: a GET, a HEAD and a cross-site POST record nothing", async () => {
      const f = await boot(dialect);
      await writeFixture(f);
      const sizeBefore = await logSize(f.t);
      // A link or a navigation: refused by its method, with what is allowed.
      for (const method of ["GET", "HEAD"] as const) {
        const refused = await exportRequest(f.owner, method, undefined);
        expect(refused.status, method).toBe(405);
        expect(refused.headers.get("allow"), method).toBe("POST");
      }
      // A page on another site posting with the person's cookie, or a
      // request that says where it came from nowhere.
      const crossSite: Record<string, string>[] = [
        { origin: "https://elsewhere.example" },
        { origin: "null" },
        { origin: "", referer: "https://elsewhere.example/page" },
      ];
      for (const headers of crossSite) {
        const refused = await exportRequest(
          f.owner,
          "POST",
          { format: "csv" },
          headers
        );
        expect(refused.status, JSON.stringify(headers)).toBe(403);
        expect(
          (await refused.json()) as { error: { code: string } },
          JSON.stringify(headers)
        ).toMatchObject({ error: { code: "CSRF_FAILED" } });
      }
      expect(await exportRows(f.t)).toEqual([]);
      expect(await logSize(f.t)).toBe(sizeBefore);
      // The control: the same POST from the app's own origin exports, and is
      // recorded once.
      const same = await exportRequest(f.owner, "POST", { format: "csv" });
      expect(same.status).toBe(200);
      await fileOf(same);
      expect(await exportRows(f.t)).toHaveLength(1);
    });

    it("shows an export to the person who made it and to owners, and to no other reader", async () => {
      const f = await boot(dialect);
      await writeFixture(f);
      await fileOf(await exportAs(f.editor, { format: "csv" }));
      const exported = (items: Item[]) =>
        items.filter(item => item.kind.id === "activity-log-exported");
      // The Editor's own export is the newest row of their log.
      const own = await page(f.editor, { limit: "5" });
      expect(own.items[0]).toMatchObject({
        kind: { id: "activity-log-exported", label: "Activity log exported" },
        type: { id: "data" },
        actor: { kind: "person", words: f.editor },
        facts: { format: "csv" },
      });
      expect(own.items[0]).not.toHaveProperty("ipAddress");
      // Another Editor with the same permission does not see it.
      expect(exported((await walk(f.editor2, {})).items)).toEqual([]);
      // Nor does a reader of people: its filters may name what they may not
      // read. An owner sees it, with its address.
      expect(exported((await walk(f.admin, {})).items)).toEqual([]);
      const ownerSees = exported((await walk(f.owner, {})).items);
      expect(ownerSees).toHaveLength(1);
      expect(ownerSees[0]).toHaveProperty("userAgent");
      // Its kind is offered as a filter to the Editor, and finds their own.
      const filters = (await (
        await get(f.editor, ["activity-log", "filters"])
      ).json()) as { actions: { id: string }[] };
      expect(filters.actions.map(a => a.id)).toContain("activity-log-exported");
      expect(
        (await walk(f.editor, { action: "activity-log-exported" })).items
      ).toHaveLength(1);
    });
  }
);

/**
 * The memory the process holds for JavaScript: its heap, and the bytes of the
 * buffers outside it, where a queue of encoded chunks would sit.
 */
function heldBytes(): number {
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  return heapUsed + arrayBuffers;
}

/** The heap's own collector, which the run does not expose by default. */
function exposedGc(): () => void {
  setFlagsFromString("--expose-gc");
  return runInNewContext("gc") as () => void;
}

const LARGE_ROWS = 100_000;
/** The memory a whole export may add, whatever the log's length. */
const HEAP_BOUND_BYTES = 32 * 1024 * 1024;

describe.each(getConfiguredTestDialects())(
  "an agent's tool calls in the export and in one row's details (%s)",
  dialect => {
    it("name their document to each reader as the list does: the entry, or its collection alone", async () => {
      const f = await boot(dialect);
      const create = async (title: string) =>
        String(
          (await f.t.nextly.create({ collection: RULES, data: { title } })).item
            .id
        );
      const entries = {
        "a-call-open": await create("open"),
        "a-call-hidden": await create("hidden"),
      };
      await emptyTheLog(f.t);
      const about = { scopeKind: "collection", scopeSlug: RULES };
      await insertActivity(
        f.t,
        Object.entries(entries).map(([id, entryId], i) => ({
          id,
          createdAt: at(1000 + i),
          actorType: "user",
          userId: f.owner,
          agentName: "Menu assistant",
          door: "chat-app",
          action: "read",
          collection: "operation-runs",
          subjectKind: "settings",
          entryId: "get_review_state",
          entryTitle: "get_review_state",
          metadata: {
            tool: "get_review_state",
            outcome: "done",
            member: { ...about, entryId },
          },
        }))
      );
      const memberIn = (item: Item) =>
        (item.facts as { member?: unknown } | undefined)?.member;
      const whole = (id: keyof typeof entries) => ({
        ...about,
        entryId: entries[id],
      });
      for (const [reader, hidden] of [
        [f.owner, whole("a-call-hidden")],
        // Their read rule admits the entries titled "open" alone.
        [f.admin, about],
      ] as const) {
        const file = JSON.parse(
          await fileOf(await exportAs(reader, { format: "json" }))
        ) as { rows: Item[]; incomplete: boolean };
        const listed = (await page(reader)).items;
        for (const [id, expected] of [
          ["a-call-open", whole("a-call-open")],
          ["a-call-hidden", hidden],
        ] as const) {
          const itemId = `activity:${id}`;
          const details = (await (
            await get(reader, ["activity-log", "activity", id])
          ).json()) as Item;
          for (const items of [file.rows, listed, [details]]) {
            const item = items.find(each => each.id === itemId);
            expect(item, `${reader} ${id}`).toBeDefined();
            expect(item && memberIn(item)).toEqual(expected);
          }
        }
        expect(file.incomplete).toBe(false);
      }
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "the Activity log's export of a large log (%s)",
  dialect => {
    it.runIf(
      dialect !== "mysql" || process.env.NEXTLY_ACTIVITY_READ_PERF === "1"
    )(
      "exports 100,000 rows in bounded memory",
      async () => {
        const f = await boot(dialect);
        const seedStarted = performance.now();
        const rows = Array.from({ length: LARGE_ROWS }, (_, i) => ({
          id: `a-large-${String(i).padStart(6, "0")}`,
          createdAt: at(i),
          actorType: "user",
          userId: f.owner,
          userName: f.owner,
          collection: "email-providers",
          subjectKind: "settings",
          metadata: { changedFields: ["host", "port"] },
        }));
        for (let from = 0; from < rows.length; from += 10_000) {
          await insertActivity(f.t, rows.slice(from, from + 10_000));
        }
        rows.length = 0;
        const seedSeconds = Math.round(
          (performance.now() - seedStarted) / 1000
        );

        const gc = exposedGc();
        const measured: Record<string, unknown> = {};
        for (const format of ["csv", "json"] as const) {
          gc();
          const baseline = heldBytes();
          let peak = 0;
          // Sampled as each page is read, as well as between chunks, so what
          // the export holds while it reads (inside one pull, before a chunk
          // is handed over) is seen too. A timer would not do: a SQLite read
          // never yields to one.
          // Every tenth page: often enough to see pages held, and the time
          // the collector takes is left out of the export's own.
          let sampling = 0;
          let pagesRead = 0;
          const sample = () => {
            const from = performance.now();
            gc();
            peak = Math.max(peak, heldBytes() - baseline);
            sampling += performance.now() - from;
          };
          reads.beforeRead = () => {
            pagesRead += 1;
            if (pagesRead % 10 === 0) sample();
          };
          const started = performance.now();
          const response = await exportAs(f.owner, { format });
          expect(response.status).toBe(200);
          const reader = (
            response.body as ReadableStream<Uint8Array>
          ).getReader();
          const decoder = new TextDecoder();
          let lineEnds = 0;
          let chunks = 0;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks += 1;
            // Counted and dropped: the file is never held here.
            lineEnds += decoder.decode(value).split("\n").length - 1;
            if (chunks % 50 === 0) sample();
          }
          const exportMs = Math.round(performance.now() - started - sampling);
          reads.beforeRead = undefined;
          sample();
          measured[format] = {
            exportMs,
            chunks,
            peakHeldGrowthMb: Math.round(peak / 1024 / 1024),
          };
          expect(peak, format).toBeLessThan(HEAP_BOUND_BYTES);
          // CSV: the header and a record per row. JSON: a line per row, the
          // head's and the trailer's; its rows include the CSV export's own
          // record, written before it began.
          const rowsHeld = LARGE_ROWS + (format === "json" ? 1 : 0);
          expect(lineEnds, format).toBe(rowsHeld + (format === "csv" ? 1 : 2));
        }

        const out = process.env.NEXTLY_ACTIVITY_EXPORT_OUT;
        if (out) {
          writeFileSync(
            out.replace("{dialect}", dialect),
            JSON.stringify(
              { dialect, rows: LARGE_ROWS, seedSeconds, ...measured },
              null,
              2
            )
          );
        }
      },
      900_000
    );
  }
);
