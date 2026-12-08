/**
 * Creating a collection or a Single in the Schema Builder writes one journal
 * row, as an edit does, naming the person who made it; and the journal route
 * answers with that person's name.
 *
 * The creates go through the REST calls the Builder makes (`POST
 * /api/collections`, `POST /api/singles`) as a signed-in super admin, in
 * development, where the Builder applies its saves; so the row is the one a
 * real save writes, through the transport that pins who is asking.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildClaims } from "../../../../auth/jwt/claims";
import { signAccessToken } from "../../../../auth/jwt/sign";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { _recordRegisteredLocalizationForTest } from "../../../../route-handler/auth-handler";
import { createDynamicHandlers } from "../../../../routeHandler";
import type { ServiceContainer } from "../../../../services";
import { sanitizeConfig } from "../../../../shared/types/config";
import { dispatchCollections } from "../../../../dispatcher/handlers/collection-dispatcher";
import { readSchemaProblems } from "../../events/schema-problems";
import { readJournal, type JournalRowApi } from "../read-journal";

// The save's activity row, made to fail by the one test that needs its last
// transaction rolled back: every other test writes the real one.
const activityFails = vi.hoisted(() => ({ now: false }));
vi.mock("../../builder-save/schema-activity", async importOriginal => {
  const real =
    await importOriginal<typeof import("../../builder-save/schema-activity")>();
  return {
    ...real,
    recordSchemaSave: (...args: Parameters<typeof real.recordSchemaSave>) =>
      activityFails.now
        ? Promise.reject(new Error("the activity row would not write"))
        : real.recordSchemaSave(...args),
  };
});

let projectRoot: string;
let t: TestNextly;
let ownerId: string;
let session: Record<string, string>;

/** Make a super admin named Owner, and their session's headers. */
async function signInOwner(): Promise<void> {
  const seeder = t.getService("permissionSeedService") as unknown as {
    seedSystemPermissions: () => Promise<unknown>;
  };
  await seeder.seedSystemPermissions();
  const direct = t.nextly as unknown as {
    users: {
      create(a: {
        email: string;
        password: string;
        data: Record<string, unknown>;
      }): Promise<{ item: { id: string } }>;
    };
  };
  ownerId = (
    await direct.users.create({
      email: "owner@example.com",
      password: "Password123!",
      data: { name: "Owner", isActive: true },
    })
  ).item.id;
  const token = await signAccessToken(
    buildClaims({
      userId: ownerId,
      email: "owner@example.com",
      name: "Owner",
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  session = {
    cookie: `nextly_session=${token}`,
    "content-type": "application/json",
  };
}

/** The REST handlers an app mounts, with the Builder on. */
function handlers() {
  const config = sanitizeConfig({
    collections: [],
    admin: { branding: { showBuilder: true } },
  });
  const mounted = createDynamicHandlers({ config });
  // The harness's boot records no localization; without this a development
  // request would rebuild every service on a fresh database.
  _recordRegisteredLocalizationForTest(config);
  return mounted;
}

/** Send `method` to `/api/<path>` as Owner, through the mounted handlers; it must succeed. */
async function send(
  method: "GET" | "POST",
  path: string,
  body?: unknown
): Promise<Response> {
  const response = await attempt(method, path, body);
  expect(response.status, await response.clone().text()).toBeLessThan(300);
  return response;
}

/** Send `method` to `/api/<path>` as Owner, whatever it answers. */
async function attempt(
  method: "GET" | "POST",
  path: string,
  body?: unknown
): Promise<Response> {
  const request = new Request(`http://localhost/api/${path}`, {
    method,
    headers: session,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const context = {
    params: Promise.resolve({ params: path.split("?")[0].split("/") }),
  };
  return method === "GET"
    ? handlers().GET(request, context)
    : handlers().POST(request, context);
}

/** The adapter's handle and dialect, for the ledger's own reads. */
function ledger(): { db: unknown; dialect: "postgresql" | "mysql" | "sqlite" } {
  const adapter = t.adapter as unknown as {
    getDrizzle(): unknown;
    getCapabilities(): { dialect: "postgresql" | "mysql" | "sqlite" };
  };
  return {
    db: adapter.getDrizzle(),
    dialect: adapter.getCapabilities().dialect,
  };
}

/** The journal's rows, newest first, read as the route reads them. */
async function journalRows(): Promise<JournalRowApi[]> {
  const { rows } = await readJournal({ ...ledger(), limit: 100 });
  return rows;
}

describe.each(getConfiguredTestDialects())(
  "a collection or Single created in the Schema Builder (%s)",
  dialect => {
    beforeEach(async () => {
      projectRoot = await mkdtemp(join(tmpdir(), "nextly-builder-journal-"));
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        basePath: projectRoot,
      });
      await signInOwner();
      // The Builder applies its saves, and records them, in development.
      vi.stubEnv("NODE_ENV", "development");
    });

    afterEach(async () => {
      activityFails.now = false;
      await t?.destroy();
      vi.unstubAllEnvs();
      await rm(projectRoot, { recursive: true, force: true });
    });

    it("writes one journal row for each create, naming who made it", async () => {
      await send("POST", "collections", {
        name: "authors",
        label: "Author",
        fields: [{ name: "name", type: "text" }],
      });
      await send("POST", "singles", {
        slug: "notice",
        label: "Notice",
        fields: [{ name: "heading", type: "text" }],
      });

      const rows = await journalRows();
      const forAuthors = rows.filter(
        row => row.scope?.kind === "collection" && row.scope.slug === "authors"
      );
      const forNotice = rows.filter(
        row => row.scope?.kind === "single" && row.scope.slug === "notice"
      );
      // Every row, shown on a failure, so a row filed under another scope is seen.
      const seen = JSON.stringify(rows, null, 2);
      expect(forAuthors, seen).toHaveLength(1);
      expect(forNotice, seen).toHaveLength(1);
      for (const row of [...forAuthors, ...forNotice]) {
        expect(row).toMatchObject({
          event: "ui_save",
          status: "success",
          appliedBy: { kind: "person", userId: ownerId },
        });
      }
    });

    it("answers the journal route with the maker's name", async () => {
      await send("POST", "collections", {
        name: "authors",
        label: "Author",
        fields: [{ name: "name", type: "text" }],
      });

      const response = await send("GET", "schema/journal");
      const body = (await response.json()) as {
        rows: Array<{ scope: unknown; appliedBy: unknown }>;
      };
      const row = body.rows.find(
        r =>
          JSON.stringify(r.scope) ===
          JSON.stringify({ kind: "collection", slug: "authors" })
      );
      expect(row?.appliedBy, JSON.stringify(body.rows)).toEqual({
        kind: "person",
        name: "Owner",
        standing: "found",
      });
    });

    it("writes no row for a create its last transaction took back, and reports no failed change for it", async () => {
      activityFails.now = true;

      const refused = await attempt("POST", "collections", {
        name: "authors",
        label: "Author",
        fields: [{ name: "name", type: "text" }],
      });

      // The control: the save did fail, in its last transaction.
      expect(refused.status).toBeGreaterThanOrEqual(400);
      const rows = await journalRows();
      expect(
        rows.filter(row => row.scope?.kind === "collection"),
        JSON.stringify(rows)
      ).toEqual([]);
      // System health reads failed and unfinished schema changes from the
      // same rows: a create that failed is no "last change failed" of its own.
      const problems = await readSchemaProblems(ledger());
      expect(problems.failedCollectionChanges).not.toContain("authors");
    });

    /** Add a field to `authors` as the Schema Builder's Save does. */
    async function addSummary(send: typeof attempt): Promise<Response> {
      const schema = await attempt("GET", "collections/schema/authors");
      const { schemaVersion } = (await schema.json()) as {
        schemaVersion: number;
      };
      return send("POST", "collections/schema/authors/apply", {
        fields: [
          { name: "name", type: "text" },
          { name: "summary", type: "text" },
        ],
        confirmed: true,
        schemaVersion,
      });
    }

    const authorsRows = async () =>
      (await journalRows()).filter(
        row => row.scope?.kind === "collection" && row.scope.slug === "authors"
      );

    it("writes a row for an edit as for a create, each ending after it starts", async () => {
      await send("POST", "collections", {
        name: "authors",
        label: "Author",
        fields: [{ name: "name", type: "text" }],
      });
      const edited = await addSummary(attempt);
      expect(edited.status, await edited.clone().text()).toBeLessThan(300);

      const rows = await authorsRows();
      expect(rows, JSON.stringify(rows)).toHaveLength(2);
      for (const row of rows) {
        expect(row).toMatchObject({
          event: "ui_save",
          status: "success",
          appliedBy: { kind: "person", userId: ownerId },
        });
        expect(row.endedAt, JSON.stringify(row)).not.toBeNull();
        expect(
          Date.parse(row.startedAt),
          JSON.stringify(row)
        ).toBeLessThanOrEqual(Date.parse(row.endedAt!));
      }
    });

    it("writes no row for an edit that failed after its file ran, whatever the database committed", async () => {
      await send("POST", "collections", {
        name: "authors",
        label: "Author",
        fields: [{ name: "name", type: "text" }],
      });
      // The edit's file ends in a column added, which MySQL commits at once.
      activityFails.now = true;
      const refused = await addSummary(attempt);

      // The control: the edit did fail, after its file.
      expect(refused.status).toBeGreaterThanOrEqual(400);
      const rows = await authorsRows();
      // The create's row alone.
      expect(rows, JSON.stringify(rows)).toHaveLength(1);
    });

    it("writes no row for a save no request made (a plugin's or a seed's)", async () => {
      // As a plugin's collections service or the site's own code calls it:
      // no request, so no one to name and no Schema Builder save to list.
      await dispatchCollections(
        {} as ServiceContainer,
        "createCollection",
        {},
        {
          name: "seeded",
          label: "Seeded",
          fields: [{ name: "name", type: "text" }],
        }
      );

      const rows = await journalRows();
      expect(
        rows.filter(row => row.scope?.kind === "collection"),
        JSON.stringify(rows)
      ).toEqual([]);
    });
  }
);
