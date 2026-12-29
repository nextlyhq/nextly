/**
 * DrizzleMigrationJournal now writes to `nextly_schema_events` (Plan C1).
 * The MigrationJournal interface is unchanged; only the backing store moved.
 *
 * @module domains/schema/journal/__tests__/migration-journal
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

import { createTestDb, type TestDb } from "../../../../__tests__/fixtures/db";
import { runWithRequestCaller } from "../../../../auth/caller-scope";
import { SchemaEventsRepository } from "../../events/schema-events-repository";
import { DrizzleMigrationJournal } from "../migration-journal";
import { afterSchemaChangeApplied } from "../schema-change-notice";

// The super admins' item is the recorder's own, tested beside it: here only
// whether the journal asks for it, and when.
vi.mock("../schema-change-notice", () => ({
  afterSchemaChangeApplied: vi.fn(() => Promise.resolve(true)),
}));

describe("DrizzleMigrationJournal → nextly_schema_events", () => {
  let testDb: TestDb;
  let journal: DrizzleMigrationJournal;
  let repo: SchemaEventsRepository;

  beforeEach(async () => {
    testDb = await createTestDb();
    journal = new DrizzleMigrationJournal({
      db: testDb.db,
      dialect: "sqlite",
      logger: {},
    });
    repo = new SchemaEventsRepository(testDb.db, "sqlite");
    vi.mocked(afterSchemaChangeApplied).mockClear();
  });

  it("recordStart writes an in_progress dev_push event for source=code", async () => {
    const id = await journal.recordStart({
      source: "code",
      statementsPlanned: 2,
    });
    const row = await repo.findById(id);
    expect(row?.status).toBe("in_progress");
    expect(row?.eventType).toBe("dev_push");
  });

  it("recordStart maps source=ui → ui_save + scope", async () => {
    const id = await journal.recordStart({
      source: "ui",
      statementsPlanned: 1,
      scope: { kind: "collection", slug: "posts" },
    });
    const row = await repo.findById(id);
    expect(row?.eventType).toBe("ui_save");
    expect(row?.scopeKind).toBe("collection");
    expect(row?.scopeSlug).toBe("posts");
  });

  it("recordEnd(success) marks the event applied", async () => {
    const id = await journal.recordStart({
      source: "code",
      statementsPlanned: 1,
    });
    await journal.recordEnd(id, { success: true, statementsExecuted: 1 });
    const row = await repo.findById(id);
    expect(row?.status).toBe("applied");
    expect(row?.statementsExecuted).toBe(1);
  });

  it("recordEnd(failure) marks the event failed", async () => {
    const id = await journal.recordStart({
      source: "code",
      statementsPlanned: 1,
    });
    await journal.recordEnd(id, {
      success: false,
      statementsExecuted: 0,
      error: new Error("boom"),
    });
    const row = await repo.findById(id);
    expect(row?.status).toBe("failed");
  });

  it("maps scope.kind=fresh-push → events scopeKind=global", async () => {
    const id = await journal.recordStart({
      source: "code",
      statementsPlanned: 0,
      scope: { kind: "fresh-push" },
    });
    const row = await repo.findById(id);
    expect(row?.scopeKind).toBe("global");
  });

  it("records the person a request's save was made by", async () => {
    const id = await runWithRequestCaller(
      { userId: "user-sara", actor: { type: "user", id: "user-sara" } },
      () =>
        journal.recordStart({
          source: "ui",
          statementsPlanned: 1,
          scope: { kind: "collection", slug: "posts" },
        })
    );
    const row = await repo.findById(id);
    expect(row?.appliedBy).toBe("person:user-sara");
  });

  it("records an API key's save under the key's maker, as a key", async () => {
    const id = await runWithRequestCaller(
      { userId: "user-sara", actor: { type: "apiKey", id: "key-1" } },
      () => journal.recordStart({ source: "ui", statementsPlanned: 1 })
    );
    const row = await repo.findById(id);
    expect(row?.appliedBy).toBe("api-key:user-sara");
  });

  it("names no one for a push with no request behind it (code, db:sync)", async () => {
    const id = await journal.recordStart({
      source: "code",
      statementsPlanned: 1,
    });
    const row = await repo.findById(id);
    expect(row?.appliedBy).toBeNull();
  });

  it("names no one for a push from code, even one run while a request is served", async () => {
    // The schema it applies is the code's, not the requester's.
    const id = await runWithRequestCaller(
      { userId: "user-sara", actor: { type: "user", id: "user-sara" } },
      () => journal.recordStart({ source: "code", statementsPlanned: 1 })
    );
    const row = await repo.findById(id);
    expect(row?.appliedBy).toBeNull();
  });

  it("names no one for a request made as no staff user or key", async () => {
    const id = await runWithRequestCaller(
      { userId: "system", actor: { type: "system" } },
      () => journal.recordStart({ source: "ui", statementsPlanned: 1 })
    );
    const row = await repo.findById(id);
    expect(row?.appliedBy).toBeNull();
  });

  it("asks for the super admins' item once a change is applied, after the row says so", async () => {
    const id = await journal.recordStart({
      source: "code",
      statementsPlanned: 1,
    });
    // Captured inside, asserted after: recordEnd catches what its recorder
    // throws, so an assertion inside the mock would fail unseen.
    let statusWhenAsked: unknown;
    vi.mocked(afterSchemaChangeApplied).mockImplementationOnce(async () => {
      statusWhenAsked = (await repo.findById(id))?.status;
      return true;
    });
    await journal.recordEnd(id, { success: true, statementsExecuted: 1 });
    expect(afterSchemaChangeApplied).toHaveBeenCalledTimes(1);
    // The recorder reads the journal, so the row must be applied by then.
    expect(statusWhenAsked).toBe("applied");
  });

  it("asks for no item when the apply failed", async () => {
    const id = await journal.recordStart({
      source: "code",
      statementsPlanned: 1,
    });
    await journal.recordEnd(id, {
      success: false,
      statementsExecuted: 0,
      error: new Error("boom"),
    });
    expect(afterSchemaChangeApplied).not.toHaveBeenCalled();
  });

  it("leaves the change applied when asking for the item fails", async () => {
    vi.mocked(afterSchemaChangeApplied).mockRejectedValueOnce(
      new Error("notices are down")
    );
    const id = await journal.recordStart({
      source: "code",
      statementsPlanned: 1,
    });
    await expect(
      journal.recordEnd(id, { success: true, statementsExecuted: 1 })
    ).resolves.toBeUndefined();
    expect((await repo.findById(id))?.status).toBe("applied");
  });

  it("recordEnd on a failed-sentinel id is a no-op (does not throw)", async () => {
    await expect(
      journal.recordEnd("journal-failed-xyz", {
        success: true,
        statementsExecuted: 0,
      })
    ).resolves.toBeUndefined();
  });
});
