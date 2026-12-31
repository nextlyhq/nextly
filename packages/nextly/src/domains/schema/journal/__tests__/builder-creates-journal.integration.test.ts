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

// The save's activity row, made to fail by the tests that need its last
// transaction rolled back: every other test writes the real one. Each failure
// it makes is counted with whether a transaction was open, so a test can tell
// the failure it injected from a request refused for another reason.
const activityFails = vi.hoisted(() => ({
  now: false,
  failures: [] as Array<{ inTransaction: boolean }>,
}));
vi.mock("../../builder-save/schema-activity", async importOriginal => {
  const real =
    await importOriginal<typeof import("../../builder-save/schema-activity")>();
  return {
    ...real,
    recordSchemaSave: (...args: Parameters<typeof real.recordSchemaSave>) => {
      if (!activityFails.now) return real.recordSchemaSave(...args);
      activityFails.failures.push({ inTransaction: args[0].inTransaction() });
      return Promise.reject(new Error("the activity row would not write"));
    },
  };
});

// The check a collection's or a Single's create makes of the table its file
// built, made to fail by the tests of a create that ran its file and then
// failed: the registry then records the create as failed.
const tableCheckFails = vi.hoisted(() => ({ now: false }));
vi.mock("../../services/created-table-shape", async importOriginal => {
  const real =
    await importOriginal<typeof import("../../services/created-table-shape")>();
  return {
    ...real,
    columnsTheCreateLeftOut: (
      ...args: Parameters<typeof real.columnsTheCreateLeftOut>
    ) =>
      tableCheckFails.now
        ? Promise.reject(new Error("the table's columns would not read"))
        : real.columnsTheCreateLeftOut(...args),
  };
});

// A field group's companion, the step after its file, made to fail the same way.
const companionFails = vi.hoisted(() => ({ now: false }));
vi.mock(
  "../../../field-groups/services/field-group-table-provisioning",
  async importOriginal => {
    const real =
      await importOriginal<
        typeof import("../../../field-groups/services/field-group-table-provisioning")
      >();
    return {
      ...real,
      reconcileComponentCompanion: (
        ...args: Parameters<typeof real.reconcileComponentCompanion>
      ) =>
        companionFails.now
          ? Promise.reject(new Error("the companion would not provision"))
          : real.reconcileComponentCompanion(...args),
    };
  }
);

// The registry row's write, which a create makes after its file has run and
// committed, made to fail by the tests of a create that throws then. Counted,
// so a test can tell that its failure is the one it injected.
const registryWriteFails = vi.hoisted(() => ({ now: false, failures: 0 }));
vi.mock("../../schema-version", async importOriginal => {
  const real = await importOriginal<typeof import("../../schema-version")>();
  const refused = () => {
    registryWriteFails.failures += 1;
    return Promise.reject(new Error("the registry row would not write"));
  };
  return {
    ...real,
    writeRegistryRows: (...args: Parameters<typeof real.writeRegistryRows>) =>
      registryWriteFails.now ? refused() : real.writeRegistryRows(...args),
    writeRegistryRowsWith: (
      ...args: Parameters<typeof real.writeRegistryRowsWith>
    ) =>
      registryWriteFails.now ? refused() : real.writeRegistryRowsWith(...args),
  };
});

// The database's "does this table exist" read, made to reject by the test of a field group create
// whose check of its new table throws. Armed only once the save writer has returned, so it fails
// after the create's file has run and committed, never before.
const tableExistsFails = vi.hoisted(() => ({
  armOnSave: false,
  now: false,
  failures: 0,
}));
vi.mock("../../builder-save/collection-save", async importOriginal => {
  const real =
    await importOriginal<typeof import("../../builder-save/collection-save")>();
  return {
    ...real,
    writeCollectionSave: async (
      ...args: Parameters<typeof real.writeCollectionSave>
    ) => {
      const written = await real.writeCollectionSave(...args);
      if (tableExistsFails.armOnSave) tableExistsFails.now = true;
      return written;
    },
  };
});

/** Make the adapter's `tableExists` reject while armed, where its prototype chain defines it. */
function failTableExistsWhenArmed(adapter: object): () => void {
  type Reads = { tableExists(name: string): Promise<boolean> };
  let owner: object | null = adapter;
  while (owner !== null && !Object.hasOwn(owner, "tableExists")) {
    owner = Object.getPrototypeOf(owner) as object | null;
  }
  if (owner === null) throw new Error("the adapter has no tableExists");
  const reads = owner as Reads;
  const original = reads.tableExists;
  const spy = vi.spyOn(reads, "tableExists").mockImplementation(function (
    this: unknown,
    name: string
  ) {
    if (!tableExistsFails.now) return original.call(this, name);
    tableExistsFails.failures += 1;
    return Promise.reject(new Error("the table's presence would not read"));
  });
  return () => spy.mockRestore();
}

// The journal's own insert, made to fail by the test of a create whose row
// cannot be written: every other write of the ledger is the real one.
const journalInsertFails = vi.hoisted(() => ({ now: false }));
vi.mock("../../events/schema-events-repository", async importOriginal => {
  const real =
    await importOriginal<
      typeof import("../../events/schema-events-repository")
    >();
  class SchemaEventsRepository extends real.SchemaEventsRepository {
    override insertEvent(values: Record<string, unknown>): Promise<string> {
      return journalInsertFails.now
        ? Promise.reject(new Error("the journal row would not write"))
        : super.insertEvent(values);
    }
  }
  return { ...real, SchemaEventsRepository };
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
    // The admin's own origin, as its pages name it: a write the session
    // makes from nowhere the site accepts is refused before it runs.
    origin: "http://localhost",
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
      activityFails.failures = [];
      tableCheckFails.now = false;
      companionFails.now = false;
      journalInsertFails.now = false;
      registryWriteFails.now = false;
      registryWriteFails.failures = 0;
      tableExistsFails.armOnSave = false;
      tableExistsFails.now = false;
      tableExistsFails.failures = 0;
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

      // The control: the save did fail, in its last transaction, at the
      // activity row this test made fail and not for another reason.
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(activityFails.failures).toEqual([{ inTransaction: true }]);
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
      // Read as Owner and answered: the edit below is the Save, not a refusal of its read.
      const schema = await attempt("GET", "collections/schema/authors");
      expect(schema.status, await schema.clone().text()).toBe(200);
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

    // As the Builder's new-collection dialog sends it: labels, and no field yet.
    it("writes a row for a collection created with no field, then one for its first field", async () => {
      await send("POST", "collections", {
        name: "changes_probe",
        labels: { singular: "Changes probe", plural: "Changes probe" },
        fields: [],
      });
      const schema = await send("GET", "collections/schema/changes_probe");
      const { schemaVersion } = (await schema.json()) as {
        schemaVersion: number;
      };
      await send("POST", "collections/schema/changes_probe/apply", {
        fields: [
          {
            name: "headline",
            type: "text",
            label: "Headline",
            required: false,
            unique: false,
            index: false,
          },
        ],
        confirmed: true,
        schemaVersion,
      });

      const rows = (await journalRows()).filter(
        row =>
          row.scope?.kind === "collection" && row.scope.slug === "changes_probe"
      );
      expect(rows, JSON.stringify(rows)).toHaveLength(2);
      for (const row of rows) {
        expect(row).toMatchObject({
          event: "ui_save",
          appliedBy: { kind: "person", userId: ownerId },
        });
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

      // The control: the edit did fail, after its file, at the activity row
      // this test made fail, in the transaction that records the file.
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(activityFails.failures).toEqual([{ inTransaction: true }]);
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

    /** The journal's rows filed under `kind` and `slug`. */
    const rowsFor = async (kind: string, slug: string) =>
      (await journalRows()).filter(
        row =>
          row.scope !== null &&
          "slug" in row.scope &&
          row.scope.kind === kind &&
          row.scope.slug === slug
      );

    /** The row of a create that ran its file and then failed, read alone. */
    async function onlyFailedRow(kind: string, slug: string, reason: string) {
      const rows = await rowsFor(kind, slug);
      const seen = JSON.stringify(rows, null, 2);
      // One row, the outcome the create's own check decided: never a
      // success for a create the registry records as failed.
      expect(rows, seen).toHaveLength(1);
      expect(rows[0], seen).toMatchObject({
        event: "ui_save",
        status: "failed",
        appliedBy: { kind: "person", userId: ownerId },
      });
      expect(rows[0].errorMessage, seen).toContain(reason);
    }

    it("records a Single create whose table check failed after its file ran as one failed row", async () => {
      tableCheckFails.now = true;

      await attempt("POST", "singles", {
        slug: "notice",
        label: "Notice",
        fields: [{ name: "heading", type: "text" }],
      });

      await onlyFailedRow(
        "single",
        "notice",
        "the table's columns would not read"
      );
    });

    it("records a collection create whose table check failed after its file ran as one failed row", async () => {
      tableCheckFails.now = true;

      await attempt("POST", "collections", {
        name: "authors",
        label: "Author",
        fields: [{ name: "name", type: "text" }],
      });

      await onlyFailedRow(
        "collection",
        "authors",
        "the table's columns would not read"
      );
    });

    it("records a field group create whose companion failed after its file ran as one failed row", async () => {
      companionFails.now = true;

      await attempt("POST", "field-groups", {
        slug: "seo",
        label: "SEO",
        fields: [{ name: "title", type: "text" }],
      });

      await onlyFailedRow(
        "component",
        "seo",
        "the companion would not provision"
      );
    });

    it("records a field group create that landed as one row, naming who made it", async () => {
      await send("POST", "field-groups", {
        slug: "seo",
        label: "SEO",
        fields: [{ name: "title", type: "text" }],
      });

      const rows = await rowsFor("component", "seo");
      expect(rows, JSON.stringify(rows)).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        event: "ui_save",
        status: "success",
        appliedBy: { kind: "person", userId: ownerId },
      });
    });

    // A create that THROWS after its file committed (its registry row would not write) still
    // gets its one row, failed with what was thrown, and answers as it did before.
    it.each([
      {
        what: "collection",
        path: "collections",
        body: {
          name: "authors",
          label: "Author",
          fields: [{ name: "name", type: "text" }],
        },
        kind: "collection",
        slug: "authors",
      },
      {
        what: "Single",
        path: "singles",
        body: {
          slug: "notice",
          label: "Notice",
          fields: [{ name: "heading", type: "text" }],
        },
        kind: "single",
        slug: "notice",
      },
      {
        what: "field group",
        path: "field-groups",
        body: {
          slug: "seo",
          label: "SEO",
          fields: [{ name: "title", type: "text" }],
        },
        kind: "component",
        slug: "seo",
      },
    ])(
      "records a $what create that threw after its file ran as one failed row",
      async ({ path, body, kind, slug }) => {
        registryWriteFails.now = true;

        const refused = await attempt("POST", path, body);

        // The control: the create failed at the registry write this test made fail, and
        // answers as such a failure always has.
        expect(refused.status, await refused.clone().text()).toBe(500);
        expect(registryWriteFails.failures).toBeGreaterThan(0);
        registryWriteFails.now = false;
        await onlyFailedRow(kind, slug, "the registry row would not write");
      }
    );

    it("records a field group create whose table check threw after its file ran as one failed row", async () => {
      const restore = failTableExistsWhenArmed(t.adapter as unknown as object);
      try {
        tableExistsFails.armOnSave = true;

        const refused = await attempt("POST", "field-groups", {
          slug: "seo",
          label: "SEO",
          fields: [{ name: "title", type: "text" }],
        });

        // The control: the check of the table the file built threw, after the file ran, and the
        // create answers as such a failure always has.
        expect(refused.status, await refused.clone().text()).toBe(500);
        expect(tableExistsFails.failures).toBeGreaterThan(0);
        tableExistsFails.armOnSave = false;
        tableExistsFails.now = false;
      } finally {
        restore();
      }
      await onlyFailedRow(
        "component",
        "seo",
        "the table's presence would not read"
      );
    });

    it("keeps a create whose journal row could not be written", async () => {
      journalInsertFails.now = true;

      // The create stands: its row is a record of it, not part of it.
      await send("POST", "collections", {
        name: "authors",
        label: "Author",
        fields: [{ name: "name", type: "text" }],
      });

      journalInsertFails.now = false;
      const schema = await attempt("GET", "collections/schema/authors");
      expect(schema.status, await schema.clone().text()).toBe(200);
      const rows = await rowsFor("collection", "authors");
      expect(rows, JSON.stringify(rows)).toEqual([]);
    });
  }
);
