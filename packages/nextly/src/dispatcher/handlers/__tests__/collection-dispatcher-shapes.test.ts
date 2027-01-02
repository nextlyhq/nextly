// Regression tests for the collection-dispatcher op-types. Pin the
// canonical Response shapes per spec §5.1 so the handlers cannot
// regress.
//
// Coverage target (one representative test per op-type):
//   respondList:     listCollections, listEntries (paginated)
//   respondDoc:      getCollection, getEntry (bare doc)
//   respondMutation: createCollection (201), updateCollection (200),
//                    deleteCollection (200), createEntry (201),
//                    updateEntry (200), deleteEntry (200), duplicateEntry (201)
//   respondAction:   applySchemaChanges (composite mutation; non-CRUD)
//   respondCount:    countEntries
//   respondData:     previewSchemaChanges (custom preview payload)
//   respondBulk:     bulkDeleteEntries, bulkUpdateEntries,
//                    bulkUpdateByQuery

import {
  beforeAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

// A registry write's transaction, and the schema version stored in it, are
// the integration suite's subject (`schema-version-writers.integration.test.ts`):
// here a registry write runs on the adapter itself, as it did before it had one.
vi.mock("../../../domains/schema/schema-version", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../domains/schema/schema-version")
  >()),
  writeRegistryRows: (adapter: unknown, work: (tx: unknown) => unknown) =>
    work(adapter),
  writeRegistryRowsWith: (_adapter: unknown, work: () => unknown) => work(),
}));

// The respondAction test for applySchemaChanges and the respondData
// test for previewSchemaChanges need to drive code paths that pull
// dependencies out of the DI container (registry, adapter, migration
// journal). The CRUD handlers covered by the rest of this file go
// through the legacy `services.collections` fallback and never read DI;
// mocking the di helpers to return undefined for those (the default)
// leaves their behaviour unchanged. The schema-pipeline factories
// (createApplyDesiredSchema, previewDesiredSchema,
// translatePipelinePreviewToLegacy) are mocked so we exercise the
// dispatcher's response-shape contract without spinning up a real
// drizzle-kit pipeline.
// `buildFullDesiredSchema` reaches for the single and component registries so
// drizzle-kit sees every managed table; both preview and apply go through it.
// A factory mock replaces the WHOLE module, so an accessor missing here is not
// "undefined" (which the helper handles — it skips that entity kind) but a
// hard "No export is defined on the mock" throw before any assertion runs.
vi.mock("../../helpers/di", () => ({
  getAdapterFromDI: vi.fn(),
  getCollectionRegistryFromDI: vi.fn(),
  getCollectionsHandlerFromDI: vi.fn(),
  getMigrationJournalFromDI: vi.fn(),
  getLoggerFromDI: vi.fn(),
  getSingleRegistryFromDI: vi.fn(),
  getComponentRegistryFromDI: vi.fn(),
  getSchemaRegistryFromDI: vi.fn(),
  getConfigFromDI: vi.fn(),
}));

// The exclusion runs the guarded work at once, and says what ran inside it:
// how deep the work is, and the label each claim was taken under.
const { exclusion } = vi.hoisted(() => ({
  exclusion: { depth: 0, labels: [] as string[] },
}));
vi.mock(
  "../../../domains/schema/services/schema-change-exclusion",
  async importOriginal => ({
    ...(await importOriginal<object>()),
    withSchemaChangeExcluded: async (
      opts: { label: string },
      work: () => Promise<unknown>
    ) => {
      exclusion.depth += 1;
      exclusion.labels.push(opts.label);
      try {
        return await work();
      } finally {
        exclusion.depth -= 1;
      }
    },
  })
);

// Observed at the reader the removed-from-code mark derives its state from:
// which entities a handler asks about, and that it hands back the answer.
vi.mock(
  "../../../domains/dynamic-collections/services/removed-from-code-state",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("../../../domains/dynamic-collections/services/removed-from-code-state")
    >()),
    readRemovedFromCodeStates: vi.fn(),
  })
);

// The apply is doubled; `movedOnto`, which only reads the apply's result, is kept as it is.
vi.mock("../../../domains/schema/pipeline/apply", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../domains/schema/pipeline/apply")
  >()),
  createApplyDesiredSchema: vi.fn(),
}));

vi.mock("../../../domains/schema/pipeline/preview", () => ({
  previewDesiredSchema: vi.fn(),
}));

vi.mock("../../../domains/schema/legacy-preview/translate", () => ({
  translatePipelinePreviewToLegacy: vi.fn(),
}));

import type { ServiceContainer } from "../../../services";
import type { BulkOperationResult } from "../../../domains/collections/services/collection-types";
import {
  getAdapterFromDI,
  getCollectionRegistryFromDI,
  getMigrationJournalFromDI,
} from "../../helpers/di";
import { asCaller, sessionCaller } from "../../__tests__/request-caller";
import { createApplyDesiredSchema } from "../../../domains/schema/pipeline/apply";
import { previewDesiredSchema } from "../../../domains/schema/pipeline/preview";
import { translatePipelinePreviewToLegacy } from "../../../domains/schema/legacy-preview/translate";
import { readRemovedFromCodeStates } from "../../../domains/dynamic-collections/services/removed-from-code-state";
import { publishDeclaredEntities } from "../../../domains/dynamic-collections/services/removed-from-code-writes";
import { COLLECTION_DELETE_LIMIT } from "../../../domains/collections/collection-delete-limit";
import { dispatchCollections } from "../collection-dispatcher";
// Not mocked: the i18n enable guard reads the app config off the real
// container, so these tests register one rather than stubbing the guard.
import { container } from "../../../di/container";
import { NextlyError } from "../../../errors";
import { loadDialectTables } from "../../../database/dialect-tables";

// Each dialect's builders, which this file reaches; the unit setup loads only
// the run's own dialect, as an app's adapter would.
beforeAll(async () => {
  await Promise.all(
    ["postgresql", "mysql", "sqlite"].map(d => loadDialectTables(d))
  );
});

// Helper: build a ServiceContainer-shaped fake whose `collections`
// service-object methods are individually mockable via vi.fn(). The
// dispatcher prefers the DI-registered handler, but in tests with no DI
// setup `getCollectionsHandlerFromDI()` returns undefined and the
// fallback `services.collections` is used: exactly what we mock here.
function makeContainer(
  collections: Record<string, ReturnType<typeof vi.fn>>
): ServiceContainer {
  return {
    collections,
  } as unknown as ServiceContainer;
}

describe("dispatchCollections, paginated lists (respondList)", () => {
  it("listCollections returns Response with { items, meta } body and 200 status", async () => {
    const fakeCollections = [
      { slug: "posts", name: "posts" },
      { slug: "pages", name: "pages" },
    ];
    // Metadata service returns the legacy CollectionServiceResult shape:
    // { success, statusCode, message, data, meta }.
    const fakeServiceResult = {
      success: true,
      statusCode: 200,
      message: "Collections fetched successfully",
      data: fakeCollections,
      meta: { total: 2, page: 1, limit: 10, totalPages: 1 },
    };
    const container = makeContainer({
      listCollections: vi.fn().mockResolvedValue(fakeServiceResult),
    });

    const result = await dispatchCollections(
      container,
      "listCollections",
      { page: "1", limit: "10" },
      undefined
    );

    expect(result).toBeInstanceOf(Response);
    const response = result as Response;
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    const body = await response.json();
    expect(body).toEqual({
      items: fakeCollections,
      meta: {
        total: 2,
        page: 1,
        limit: 10,
        totalPages: 1,
        hasNext: false,
        hasPrev: false,
      },
    });
    // Regression guard: no { data } wrapper.
    expect(body).not.toHaveProperty("data");
  });

  it("listEntries returns Response with { items, meta } body and 200 status", async () => {
    const fakeEntries = [{ id: "e1" }, { id: "e2" }];
    // Entry query service returns a CollectionServiceResult wrapping a
    // PaginatedResponse: { success, data: { docs, totalDocs, limit, page,
    // totalPages, ... } }.
    const fakeServiceResult = {
      success: true,
      statusCode: 200,
      message: "Entries fetched successfully",
      data: {
        docs: fakeEntries,
        totalDocs: 2,
        limit: 10,
        page: 1,
        totalPages: 1,
        pagingCounter: 1,
        hasPrevPage: false,
        hasNextPage: false,
        prevPage: null,
        nextPage: null,
      },
    };
    const container = makeContainer({
      listEntries: vi.fn().mockResolvedValue(fakeServiceResult),
    });

    const result = await dispatchCollections(
      container,
      "listEntries",
      { collectionName: "posts", page: "1", limit: "10" },
      undefined
    );

    expect(result).toBeInstanceOf(Response);
    const response = result as Response;
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      items: fakeEntries,
      meta: {
        total: 2,
        page: 1,
        limit: 10,
        totalPages: 1,
        hasNext: false,
        hasPrev: false,
      },
    });
    expect(body).not.toHaveProperty("data");
    expect(body).not.toHaveProperty("docs");
  });
});

describe("dispatchCollections listEntries / countEntries — status forwarding", () => {
  // Why: regression coverage for the admin's "drafts disappear from the
  // entries table" bug. The list and count endpoints must forward the
  // `?status=` URL param so the admin can pass status=all and see drafts;
  // public REST callers omit it and continue to get the published-only
  // default. Same allowlist as getEntry (Task 7 PR-3) — anything else
  // dropped to undefined to prevent injection.

  const fakeListResult = {
    success: true,
    statusCode: 200,
    data: {
      docs: [],
      totalDocs: 0,
      limit: 10,
      page: 1,
      totalPages: 0,
      pagingCounter: 0,
      hasPrevPage: false,
      hasNextPage: false,
      prevPage: null,
      nextPage: null,
    },
  };

  it("listEntries forwards ?status=all to svc.listEntries", async () => {
    const listEntries = vi.fn().mockResolvedValue(fakeListResult);
    const container = makeContainer({ listEntries });

    await dispatchCollections(
      container,
      "listEntries",
      { collectionName: "posts", status: "all" },
      undefined
    );

    expect(listEntries).toHaveBeenCalledWith(
      expect.objectContaining({ status: "all" })
    );
  });

  it("listEntries forwards ?status=draft and ?status=published", async () => {
    const listEntries = vi.fn().mockResolvedValue(fakeListResult);
    const container = makeContainer({ listEntries });

    await dispatchCollections(
      container,
      "listEntries",
      { collectionName: "posts", status: "draft" },
      undefined
    );
    await dispatchCollections(
      container,
      "listEntries",
      { collectionName: "posts", status: "published" },
      undefined
    );

    expect(listEntries).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ status: "draft" })
    );
    expect(listEntries).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ status: "published" })
    );
  });

  it("listEntries rejects an unknown status value with 400 and never queries", async () => {
    const listEntries = vi.fn().mockResolvedValue(fakeListResult);
    const container = makeContainer({ listEntries });

    // An invalid status is rejected rather than silently widened to "all"
    // (which would leak drafts): the handler throws before touching the service.
    await expect(
      dispatchCollections(
        container,
        "listEntries",
        { collectionName: "posts", status: "lol-injection" },
        undefined
      )
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(listEntries).not.toHaveBeenCalled();
  });

  it("listEntries omits status when ?status= is absent (preserves default)", async () => {
    const listEntries = vi.fn().mockResolvedValue(fakeListResult);
    const container = makeContainer({ listEntries });

    await dispatchCollections(
      container,
      "listEntries",
      { collectionName: "posts" },
      undefined
    );

    expect(listEntries).toHaveBeenCalledWith(
      expect.objectContaining({ status: undefined })
    );
  });

  const fakeCountResult = {
    success: true,
    statusCode: 200,
    data: { totalDocs: 0 },
  };

  it("countEntries forwards ?status=all to svc.countEntries", async () => {
    const countEntries = vi.fn().mockResolvedValue(fakeCountResult);
    const container = makeContainer({ countEntries });

    await dispatchCollections(
      container,
      "countEntries",
      { collectionName: "posts", status: "all" },
      undefined
    );

    expect(countEntries).toHaveBeenCalledWith(
      expect.objectContaining({ status: "all" })
    );
  });

  it("countEntries rejects an unknown status value with 400 and never queries", async () => {
    const countEntries = vi.fn().mockResolvedValue(fakeCountResult);
    const container = makeContainer({ countEntries });

    await expect(
      dispatchCollections(
        container,
        "countEntries",
        { collectionName: "posts", status: "garbage" },
        undefined
      )
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(countEntries).not.toHaveBeenCalled();
  });
});

describe("dispatchCollections, single-doc reads (respondDoc)", () => {
  it("getCollection returns bare doc body", async () => {
    const fakeCollection = { slug: "posts", name: "posts", fields: [] };
    const fakeServiceResult = {
      success: true,
      statusCode: 200,
      message: "Collection fetched successfully",
      data: fakeCollection,
    };
    const container = makeContainer({
      getCollection: vi.fn().mockResolvedValue(fakeServiceResult),
    });

    const result = await dispatchCollections(
      container,
      "getCollection",
      { collectionName: "posts" },
      undefined
    );

    expect(result).toBeInstanceOf(Response);
    const response = result as Response;
    expect(response.status).toBe(200);
    const body = await response.json();
    // The collection as the collections handler's read gives it (which adds its workflow and
    // fallback, `schemaReadWorkflow`), and whether the caller is told where entries stand in
    // review, which nobody signed in is not.
    expect(body).toEqual({ ...fakeCollection, reviewShown: false });
    expect(body).not.toHaveProperty("data");
    expect(body).not.toHaveProperty("item");
  });

  it("getCollection answers the workflow fallback the collections handler's read names", async () => {
    const fallback = {
      kind: "collection" as const,
      slug: "posts",
      workflow: "legal",
      reason: "missing" as const,
      why: "the site defines no workflow named `legal`: define it in code, or name another.",
    };
    const container = makeContainer({
      getCollection: vi.fn().mockResolvedValue({
        success: true,
        statusCode: 200,
        message: "Collection fetched successfully",
        data: {
          slug: "posts",
          name: "posts",
          fields: [],
          workflowFallback: fallback,
        },
      }),
    });
    const response = (await dispatchCollections(
      container,
      "getCollection",
      { collectionName: "posts" },
      undefined
    )) as Response;
    expect((await response.json()).workflowFallback).toEqual(fallback);
  });

  it("getEntry returns bare doc body", async () => {
    const fakeEntry = { id: "e1", title: "Hello" };
    const fakeServiceResult = {
      success: true,
      statusCode: 200,
      message: "Entry fetched successfully",
      data: fakeEntry,
    };
    const container = makeContainer({
      getEntry: vi.fn().mockResolvedValue(fakeServiceResult),
    });

    const result = await dispatchCollections(
      container,
      "getEntry",
      { collectionName: "posts", entryId: "e1" },
      undefined
    );

    const response = result as Response;
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual(fakeEntry);
    expect(body).not.toHaveProperty("data");
  });
});

describe("dispatchCollections, mutations (respondMutation)", () => {
  it("createCollection returns { message, item } body and 201 status", async () => {
    const fakeCollection = { slug: "posts", name: "posts" };
    const fakeServiceResult = {
      success: true,
      statusCode: 201,
      message: "Collection created!",
      data: fakeCollection,
    };
    const container = makeContainer({
      createCollection: vi.fn().mockResolvedValue(fakeServiceResult),
    });

    const result = await dispatchCollections(
      container,
      "createCollection",
      {},
      { name: "posts", label: "Posts", fields: [] }
    );

    const response = result as Response;
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body).toEqual({
      message: "Collection created!",
      item: fakeCollection,
    });
    expect(body).not.toHaveProperty("data");
  });

  it("updateCollection returns { message, item } body and 200 status", async () => {
    const fakeCollection = { slug: "posts", label: "Posts (renamed)" };
    const fakeServiceResult = {
      success: true,
      statusCode: 200,
      message: "Collection updated successfully",
      data: fakeCollection,
    };
    const container = makeContainer({
      updateCollection: vi.fn().mockResolvedValue(fakeServiceResult),
    });

    const result = await dispatchCollections(
      container,
      "updateCollection",
      { collectionName: "posts" },
      { label: "Posts (renamed)" }
    );

    const response = result as Response;
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      message: "Collection updated successfully",
      item: fakeCollection,
    });
  });

  it("deleteCollection returns { message, item } body", async () => {
    const fakeCollection = { slug: "posts" };
    const fakeServiceResult = {
      success: true,
      statusCode: 200,
      message: "Collection deleted successfully",
      data: fakeCollection,
    };
    const container = makeContainer({
      deleteCollection: vi.fn().mockResolvedValue(fakeServiceResult),
    });

    const result = await dispatchCollections(
      container,
      "deleteCollection",
      { collectionName: "posts" },
      undefined
    );

    const response = result as Response;
    const body = await response.json();
    expect(body).toEqual({
      message: "Collection deleted successfully",
      item: fakeCollection,
    });
  });

  // The admin's collections list stops a selection at the same constant, so
  // the two cannot disagree: this pins the server side of it.
  it("deletes up to COLLECTION_DELETE_LIMIT collections together, and refuses one more", async () => {
    const slugs = (count: number) =>
      Array.from({ length: count }, (_, index) => `c${String(index)}`);
    const deleteCollection = vi.fn().mockResolvedValue({
      success: true,
      statusCode: 200,
      message: "Collections deleted.",
      data: { slug: "posts" },
    });
    const container = makeContainer({ deleteCollection });

    await dispatchCollections(
      container,
      "deleteCollection",
      {
        collectionName: "posts",
        together: slugs(COLLECTION_DELETE_LIMIT).join(","),
      },
      undefined
    );
    expect(deleteCollection).toHaveBeenCalledTimes(1);
    expect(deleteCollection.mock.calls[0]?.[0]).toMatchObject({
      together: slugs(COLLECTION_DELETE_LIMIT),
    });

    await expect(
      dispatchCollections(
        container,
        "deleteCollection",
        {
          collectionName: "posts",
          together: slugs(COLLECTION_DELETE_LIMIT + 1).join(","),
        },
        undefined
      )
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(deleteCollection).toHaveBeenCalledTimes(1);
  });

  it("createEntry returns { message, item } body and 201 status", async () => {
    const fakeEntry = { id: "e1", title: "Hello" };
    const fakeServiceResult = {
      success: true,
      statusCode: 201,
      message: "Entry created successfully",
      data: fakeEntry,
    };
    const container = makeContainer({
      createEntry: vi.fn().mockResolvedValue(fakeServiceResult),
    });

    const result = await dispatchCollections(
      container,
      "createEntry",
      { collectionName: "posts" },
      { title: "Hello" }
    );

    const response = result as Response;
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body).toEqual({
      message: "Entry created successfully",
      item: fakeEntry,
    });
  });

  it("createEntry forwards the authenticated caller as one built user", async () => {
    // The service is handed the user the access rules and hooks read, roles
    // and verified claims included, rather than loose id/name/role fields it
    // would have to reassemble.
    const spy = vi.fn().mockResolvedValue({
      success: true,
      statusCode: 201,
      message: "ok",
      data: { id: "e1" },
    });
    const container = makeContainer({ createEntry: spy });

    await asCaller(
      sessionCaller({
        userId: "u1",
        roles: ["editor", "author"],
        claims: { tenantId: "acme" },
      }),
      () =>
        dispatchCollections(
          container,
          "createEntry",
          { collectionName: "posts" },
          { title: "Hello" }
        )
    );

    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        collectionName: "posts",
        userId: "u1",
        user: {
          tenantId: "acme",
          id: "u1",
          name: undefined,
          email: undefined,
          roles: ["editor", "author"],
          role: "editor",
        },
      }),
      expect.anything()
    );
    expect(spy.mock.calls[0][0]).not.toHaveProperty("userRoles");
  });

  it("createEntry reads an empty role set as no roles", async () => {
    // A caller resolved to no roles hands the rules no `roles` and no `role`,
    // never an empty grant.
    const spy = vi.fn().mockResolvedValue({
      success: true,
      statusCode: 201,
      message: "ok",
      data: { id: "e1" },
    });
    const container = makeContainer({ createEntry: spy });

    await asCaller(sessionCaller({ userId: "u1", roles: [] }), () =>
      dispatchCollections(
        container,
        "createEntry",
        { collectionName: "posts" },
        { title: "Hello" }
      )
    );

    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        user: expect.objectContaining({
          id: "u1",
          roles: undefined,
          role: undefined,
        }),
      }),
      expect.anything()
    );
  });

  it("updateEntry returns { message, item } body and 200 status", async () => {
    const fakeEntry = { id: "e1", title: "Hello (updated)" };
    const fakeServiceResult = {
      success: true,
      statusCode: 200,
      message: "Entry updated successfully",
      data: fakeEntry,
    };
    const container = makeContainer({
      updateEntry: vi.fn().mockResolvedValue(fakeServiceResult),
    });

    const result = await dispatchCollections(
      container,
      "updateEntry",
      { collectionName: "posts", entryId: "e1" },
      { title: "Hello (updated)" }
    );

    const response = result as Response;
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      message: "Entry updated successfully",
      item: fakeEntry,
    });
  });

  it("deleteEntry returns { message, item } body", async () => {
    const fakeEntry = { id: "e1" };
    const fakeServiceResult = {
      success: true,
      statusCode: 200,
      message: "Entry deleted successfully",
      data: fakeEntry,
    };
    const container = makeContainer({
      deleteEntry: vi.fn().mockResolvedValue(fakeServiceResult),
    });

    const result = await dispatchCollections(
      container,
      "deleteEntry",
      { collectionName: "posts", entryId: "e1" },
      undefined
    );

    const response = result as Response;
    const body = await response.json();
    expect(body).toEqual({
      message: "Entry deleted successfully",
      item: fakeEntry,
    });
  });

  it("never takes a copy from a REST request's parameters or body", async () => {
    // A copy is minted by core from its own read of the source; the
    // dispatcher names none, and offers no method for a create from a source.
    const created = vi.fn().mockResolvedValue({
      success: true,
      statusCode: 201,
      message: "ok",
      data: { id: "e1" },
    });
    const duplicated = vi.fn().mockResolvedValue({
      success: true,
      statusCode: 201,
      message: "ok",
      data: { id: "e2" },
    });
    const fromSource = vi.fn();
    const container = makeContainer({
      createEntry: created,
      duplicateEntry: duplicated,
      createEntryFromSource: fromSource,
    });
    const claim = { collection: "posts", id: "e9", forms: ["published"] };

    await dispatchCollections(
      container,
      "createEntry",
      { collectionName: "posts", copiedFrom: claim } as never,
      { title: "Hello", copiedFrom: claim }
    );
    expect(created.mock.calls[0][0]).not.toHaveProperty("copiedFrom");
    await dispatchCollections(
      container,
      "duplicateEntry",
      { collectionName: "posts", entryId: "e1", copiedFrom: claim } as never,
      { overrides: { title: "Copy" }, copiedFrom: claim }
    );
    expect(duplicated.mock.calls[0][0]).not.toHaveProperty("copiedFrom");
    expect(duplicated.mock.calls[0][0]).not.toHaveProperty("source");
    expect(() =>
      dispatchCollections(
        container,
        "createEntryFromSource",
        { collectionName: "posts" },
        { data: {}, source: claim }
      )
    ).toThrow(/Unknown method/);
    expect(fromSource).not.toHaveBeenCalled();
  });

  it("duplicateEntry returns { message, item } body and 201 status", async () => {
    // duplicateEntry delegates to createEntry, so the shape is identical
    // to createEntry. We pin 201 explicitly since duplicate is a create.
    const fakeEntry = { id: "e2", title: "Hello (Copy)" };
    const fakeServiceResult = {
      success: true,
      statusCode: 201,
      message: "Entry created successfully",
      data: fakeEntry,
    };
    const container = makeContainer({
      duplicateEntry: vi.fn().mockResolvedValue(fakeServiceResult),
    });

    const result = await dispatchCollections(
      container,
      "duplicateEntry",
      { collectionName: "posts", entryId: "e1" },
      undefined
    );

    const response = result as Response;
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body).toEqual({
      message: "Entry created successfully",
      item: fakeEntry,
    });
  });
});

describe("dispatchCollections, counts (respondCount)", () => {
  it("countEntries returns { total } body and 200 status", async () => {
    // countEntries service returns CollectionServiceResult<{ totalDocs }>.
    // Wire shape canonicalises on `total` (PaginationMeta nomenclature).
    const fakeServiceResult = {
      success: true,
      statusCode: 200,
      message: "Count retrieved successfully",
      data: { totalDocs: 42 },
    };
    const container = makeContainer({
      countEntries: vi.fn().mockResolvedValue(fakeServiceResult),
    });

    const result = await dispatchCollections(
      container,
      "countEntries",
      { collectionName: "posts" },
      undefined
    );

    const response = result as Response;
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ total: 42 });
    expect(body).not.toHaveProperty("totalDocs");
  });
});

describe("dispatchCollections, bulk ops respondBulk envelope", () => {
  // Bulk ops emit the canonical respondBulk envelope
  // `{ message, items, errors }` with HTTP 200 even on partial success.
  // Per-item failures live in `errors[]` with structured `{ id, code, message }`
  // (canonical NextlyErrorCode). Status 4xx is reserved for malformed
  // request envelopes (no ids, missing data); partial success is normal data.

  it("bulkDeleteEntries returns respondBulk with all-success body", async () => {
    const fakeServiceResult: BulkOperationResult<{ id: string }> = {
      successes: [{ id: "e1" }, { id: "e2" }],
      failures: [],
      total: 2,
      successCount: 2,
      failedCount: 0,
    };
    const container = makeContainer({
      bulkDeleteEntries: vi.fn().mockResolvedValue(fakeServiceResult),
    });

    const result = await dispatchCollections(
      container,
      "bulkDeleteEntries",
      { collectionName: "posts" },
      { ids: ["e1", "e2"] }
    );

    expect(result).toBeInstanceOf(Response);
    const response = result as Response;
    expect(response.status).toBe(200);
    const body = await response.json();
    // All-success message uses singular/plural noun without "of M";
    // partial-success messages add "of M" for clarity (asserted below).
    expect(body).toEqual({
      message: "Deleted 2 entries.",
      items: [{ id: "e1" }, { id: "e2" }],
      errors: [],
    });
    // Regression guards: legacy fields must not appear on the wire.
    expect(body).not.toHaveProperty("success");
    expect(body).not.toHaveProperty("failed");
    expect(body).not.toHaveProperty("data");
  });

  it("bulkDeleteEntries surfaces partial failures as { id, code, message } in errors[]", async () => {
    const fakeServiceResult: BulkOperationResult<{ id: string }> = {
      successes: [{ id: "e1" }],
      failures: [
        {
          id: "e2",
          code: "FORBIDDEN",
          message: "You do not have permission to perform this action.",
        },
      ],
      total: 2,
      successCount: 1,
      failedCount: 1,
    };
    const container = makeContainer({
      bulkDeleteEntries: vi.fn().mockResolvedValue(fakeServiceResult),
    });

    const result = await dispatchCollections(
      container,
      "bulkDeleteEntries",
      { collectionName: "posts" },
      { ids: ["e1", "e2"] }
    );

    expect(result).toBeInstanceOf(Response);
    const response = result as Response;
    // Partial-success returns 200, not 207 or 4xx; per-item failures are data.
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.message).toBe("Deleted 1 of 2 entries.");
    expect(body.items).toEqual([{ id: "e1" }]);
    expect(body.errors).toEqual([
      {
        id: "e2",
        code: "FORBIDDEN",
        message: "You do not have permission to perform this action.",
      },
    ]);
  });

  it("bulkUpdateEntries returns respondBulk with full-record items[]", async () => {
    // Update returns FULL records in items[] (not just ids) so the
    // admin client can refresh local state without a re-fetch.
    const updatedRecord = { id: "e1", title: "Updated", status: "published" };
    const fakeServiceResult: BulkOperationResult<typeof updatedRecord> = {
      successes: [updatedRecord],
      failures: [],
      total: 1,
      successCount: 1,
      failedCount: 0,
    };
    const container = makeContainer({
      bulkUpdateEntries: vi.fn().mockResolvedValue(fakeServiceResult),
    });

    const result = await dispatchCollections(
      container,
      "bulkUpdateEntries",
      { collectionName: "posts" },
      { ids: ["e1"], data: { status: "published" } }
    );

    expect(result).toBeInstanceOf(Response);
    const response = result as Response;
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.message).toBe("Updated 1 entry.");
    expect(body.items).toEqual([updatedRecord]);
    expect(body.errors).toEqual([]);
  });

  it("bulkUpdateByQuery returns respondBulk envelope", async () => {
    const fakeServiceResult: BulkOperationResult<{
      id: string;
      status: string;
    }> = {
      successes: [
        { id: "e1", status: "published" },
        { id: "e2", status: "published" },
      ],
      failures: [],
      total: 2,
      successCount: 2,
      failedCount: 0,
    };
    const container = makeContainer({
      bulkUpdateByQuery: vi.fn().mockResolvedValue(fakeServiceResult),
    });

    const result = await dispatchCollections(
      container,
      "bulkUpdateByQuery",
      { collectionName: "posts" },
      { where: { status: { equals: "draft" } }, data: { status: "published" } }
    );

    expect(result).toBeInstanceOf(Response);
    const response = result as Response;
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.message).toBe("Updated 2 entries.");
    expect(body.items).toHaveLength(2);
    expect(body.errors).toEqual([]);
  });

  it("bulkUpdateByQuery forwards the authenticated user to the service", async () => {
    // Regression guard: the query-based bulk update must run as the
    // authenticated caller (not anonymously), so per-entry access control,
    // hooks, and response redaction resolve against the real user.
    const spy = vi.fn().mockResolvedValue({
      successes: [{ id: "e1" }],
      failures: [],
      total: 1,
      successCount: 1,
      failedCount: 0,
    });
    const container = makeContainer({ bulkUpdateByQuery: spy });

    await asCaller(
      sessionCaller({
        userId: "user-1",
        name: "Ada",
        email: "ada@example.com",
      }),
      () =>
        dispatchCollections(
          container,
          "bulkUpdateByQuery",
          { collectionName: "posts" },
          {
            where: { status: { equals: "draft" } },
            data: { status: "published" },
          }
        )
    );

    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        collectionName: "posts",
        userId: "user-1",
        user: expect.objectContaining({
          id: "user-1",
          name: "Ada",
          email: "ada@example.com",
        }),
      }),
      expect.anything()
    );
  });
});

// Pin the canonical Response shapes for the two non-CRUD schema ops:
// applySchemaChanges -> respondAction; previewSchemaChanges ->
// respondData. We mock the DI helpers and pipeline factories so the
// dispatcher's response-shape contract is exercised in isolation (no
// real drizzle-kit, no live DB).

// Helper: build a fake registry whose getCollectionBySlug/getAllCollections
// return the seed values the apply/preview paths read out before delegating
// to the pipeline. `locked: false` is required so the handler doesn't bail
// with the "managed via code" error.
function makeFakeRegistry(seed: {
  slug: string;
  tableName: string;
  schemaVersion: number;
  fields?: unknown[];
  localized?: boolean;
}) {
  const record = {
    slug: seed.slug,
    tableName: seed.tableName,
    schemaVersion: seed.schemaVersion,
    fields: seed.fields ?? [],
    localized: seed.localized ?? false,
    locked: false,
  };
  return {
    getCollectionBySlug: vi.fn().mockResolvedValue(record),
    // The apply path also queries getAllCollections to build the FULL
    // DesiredSchema snapshot (so non-target managed tables aren't dropped).
    // The single-collection seed is enough; the loop skips the target slug.
    getAllCollections: vi.fn().mockResolvedValue([record]),
  };
}

// Helper: build a fake adapter whose surface matches what the apply +
// preview handlers touch (dialect string, getDrizzle, update). The
// `update` mock resolves to `undefined` because the dispatcher only uses
// the side-effect (writing the `fields` JSON back); the result is never
// inspected.
function makeFakeAdapter() {
  return {
    dialect: "postgresql" as const,
    // The real adapter's dialect question, asked by the translation-move precondition a localized
    // apply runs before it moves any column.
    getCapabilities: () => ({ dialect: "postgresql" as const }),
    // The index names a change takes are looked up across the schema even for a table that does
    // not exist yet: nothing holds them here, in node-postgres's `{ rows }` shape.
    getDrizzle: vi.fn().mockReturnValue({
      execute: vi.fn().mockResolvedValue({ rows: [] }),
    }),
    update: vi.fn().mockResolvedValue(undefined),
    // Asked before the apply, for the index names a change takes and for the companion.
    tableExists: vi.fn().mockResolvedValue(false),
    // Asked after the registry write (`afterEnclosingCommit`): outside a transaction here, as
    // the real adapter answers where no file's transaction encloses the write.
    inTransaction: () => false,
  };
}

beforeEach(() => {
  // Default to "DI not initialized" between tests so a leftover mock
  // from one test doesn't leak into another. Each test that needs a
  // wired-up registry/adapter overrides these explicitly.
  vi.mocked(getCollectionRegistryFromDI).mockReturnValue(undefined);
  vi.mocked(getAdapterFromDI).mockReturnValue(undefined);
  vi.mocked(getMigrationJournalFromDI).mockReturnValue(undefined);
  vi.mocked(createApplyDesiredSchema).mockReset();
  vi.mocked(previewDesiredSchema).mockReset();
  vi.mocked(translatePipelinePreviewToLegacy).mockReset();
});

describe("dispatchCollections, applySchemaChanges (respondAction)", () => {
  it("returns Response with { message, newSchemaVersion, toastSummary } body and 200 status", async () => {
    // Wire DI: registry returns a non-locked posts collection at v4.
    // Adapter exposes the postgresql dialect + a Drizzle stub + update().
    const registry = makeFakeRegistry({
      slug: "posts",
      tableName: "posts",
      schemaVersion: 4,
    });
    const adapter = makeFakeAdapter();
    vi.mocked(getCollectionRegistryFromDI).mockReturnValue(
      registry as unknown as ReturnType<typeof getCollectionRegistryFromDI>
    );
    vi.mocked(getAdapterFromDI).mockReturnValue(
      adapter as unknown as ReturnType<typeof getAdapterFromDI>
    );

    // Stub createApplyDesiredSchema so the real PushSchemaPipeline is
    // never constructed. The returned `apply` function is what the
    // dispatcher awaits; we hand it back the canonical success ApplyResult.
    const fakeApply = vi.fn().mockResolvedValue({
      success: true,
      newSchemaVersions: { posts: 5 },
      statementsExecuted: 3,
      renamesApplied: 1,
      durationMs: 12,
      summary: { added: 2, removed: 0, renamed: 1, changed: 0 },
    });
    vi.mocked(createApplyDesiredSchema).mockReturnValue(
      fakeApply as unknown as ReturnType<typeof createApplyDesiredSchema>
    );

    // No `services.collections` mock needed: applySchemaChanges does NOT
    // delegate to the legacy collections service (it owns the pipeline
    // call + post-apply metadata write directly). An empty container is
    // enough to satisfy dispatchCollections's signature.
    const container = {
      collections: {},
    } as unknown as ServiceContainer;

    const result = await dispatchCollections(
      container,
      "applySchemaChanges",
      { collectionName: "posts" },
      {
        fields: [{ name: "title", type: "text" }],
        confirmed: true,
        schemaVersion: 4,
      }
    );

    expect(result).toBeInstanceOf(Response);
    const response = result as Response;
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    const body = await response.json();
    // respondAction body shape: { message, ...result }. The result fields
    // are spread (not nested under `data`/`item`) so the admin can read
    // them directly off the Response.
    expect(body).toHaveProperty("message");
    expect(typeof body.message).toBe("string");
    expect(body.message).toContain("posts");
    expect(body).toHaveProperty("newSchemaVersion", 5);
    expect(body).toHaveProperty(
      "toastSummary",
      // formatToastSummary("2 added, 1 renamed") output, pinned here so
      // a regression in either the formatter or the dispatcher's wiring
      // surfaces as a localised diff (not a generic "string mismatch").
      "2 fields added, 1 renamed"
    );
    // Regression guards against the legacy CRUD shapes.
    expect(body).not.toHaveProperty("data");
    expect(body).not.toHaveProperty("item");
  });
});

describe("dispatchCollections, applySchemaChanges under the schema lock", () => {
  it("reads the collection, checks its version, applies and writes its registry row inside one exclusion", async () => {
    // A check outside the lock, or a write after it, lets another schema
    // change land between them and the registry describe a different table.
    exclusion.labels = [];
    const registry = makeFakeRegistry({
      slug: "posts",
      tableName: "posts",
      schemaVersion: 4,
    });
    const read = registry.getCollectionBySlug;
    const readInside: number[] = [];
    registry.getCollectionBySlug = vi.fn(async (slug: string) => {
      readInside.push(exclusion.depth);
      return read(slug);
    });
    const adapter = makeFakeAdapter();
    const writtenInside: number[] = [];
    adapter.update = vi.fn(async () => {
      writtenInside.push(exclusion.depth);
    });
    vi.mocked(getCollectionRegistryFromDI).mockReturnValue(
      registry as unknown as ReturnType<typeof getCollectionRegistryFromDI>
    );
    vi.mocked(getAdapterFromDI).mockReturnValue(
      adapter as unknown as ReturnType<typeof getAdapterFromDI>
    );
    vi.mocked(createApplyDesiredSchema).mockReturnValue(
      vi.fn().mockResolvedValue({
        success: true,
        newSchemaVersions: { posts: 5 },
        statementsExecuted: 1,
        renamesApplied: 0,
        durationMs: 1,
        summary: { added: 1, removed: 0, renamed: 0, changed: 0 },
      }) as unknown as ReturnType<typeof createApplyDesiredSchema>
    );

    await dispatchCollections(
      { collections: {} } as unknown as ServiceContainer,
      "applySchemaChanges",
      { collectionName: "posts" },
      {
        fields: [{ name: "title", type: "text" }],
        confirmed: true,
        schemaVersion: 4,
      }
    );

    expect(exclusion.labels[0]).toBe(
      'apply schema changes to collection "posts"'
    );
    expect(readInside.length).toBeGreaterThan(0);
    expect(readInside.every(depth => depth > 0)).toBe(true);
    expect(writtenInside).toHaveLength(1);
    expect(writtenInside[0]).toBeGreaterThan(0);
  });
});

describe("dispatchCollections, previewSchemaChanges (respondData)", () => {
  it("returns Response with bare preview body (legacyShape + renamed + schemaVersion)", async () => {
    // Same DI wiring as the apply test, but pointing at the preview path:
    // previewDesiredSchema + translatePipelinePreviewToLegacy are mocked
    // so the dispatcher's response-shape contract is what's under test.
    const registry = makeFakeRegistry({
      slug: "posts",
      tableName: "posts",
      schemaVersion: 7,
    });
    const adapter = makeFakeAdapter();
    vi.mocked(getCollectionRegistryFromDI).mockReturnValue(
      registry as unknown as ReturnType<typeof getCollectionRegistryFromDI>
    );
    vi.mocked(getAdapterFromDI).mockReturnValue(
      adapter as unknown as ReturnType<typeof getAdapterFromDI>
    );

    // Pipeline preview returns one rename candidate; the dispatcher maps
    // candidates -> renamed[] in the response body.
    vi.mocked(previewDesiredSchema).mockResolvedValue({
      operations: [],
      events: [],
      candidates: [
        {
          tableName: "posts",
          fromColumn: "title_old",
          toColumn: "title",
          fromType: "text",
          toType: "text",
          typesCompatible: true,
          defaultSuggestion: undefined,
        },
      ],
      classification: "safe",
      liveSnapshot: {} as unknown,
    } as unknown as Awaited<ReturnType<typeof previewDesiredSchema>>);

    // Translator returns a non-empty legacyShape; the dispatcher spreads
    // it into the response body so the admin SchemaChangeDialog renders
    // the legacy 3-option resolution set unchanged.
    vi.mocked(translatePipelinePreviewToLegacy).mockResolvedValue({
      hasChanges: true,
      hasDestructiveChanges: false,
      classification: "safe",
      changes: { added: [], removed: [], changed: [], unchanged: [] },
      warnings: [],
      interactiveFields: [],
      ddlPreview: [],
    } as unknown as Awaited<
      ReturnType<typeof translatePipelinePreviewToLegacy>
    >);

    const container = {
      collections: {},
    } as unknown as ServiceContainer;

    const result = await dispatchCollections(
      container,
      "previewSchemaChanges",
      { collectionName: "posts" },
      { fields: [{ name: "title", type: "text" }] }
    );

    expect(result).toBeInstanceOf(Response);
    const response = result as Response;
    expect(response.status).toBe(200);
    const body = await response.json();
    // respondData body shape: the bare result object. Spread fields from
    // legacyShape (hasChanges/classification/changes/...) plus the two
    // dispatcher-added fields (renamed[], schemaVersion).
    expect(body).toHaveProperty("hasChanges", true);
    expect(body).toHaveProperty("classification", "safe");
    expect(body).toHaveProperty("schemaVersion", 7);
    expect(body).toHaveProperty("renamed");
    expect(Array.isArray(body.renamed)).toBe(true);
    expect(body.renamed).toHaveLength(1);
    expect(body.renamed[0]).toEqual({
      table: "posts",
      from: "title_old",
      to: "title",
      fromType: "text",
      toType: "text",
      typesCompatible: true,
      // Translator returned `defaultSuggestion: undefined`; JSON.stringify
      // drops undefined fields, so the wire body has no key for it.
    });
    // Regression guards: respondData ships the bare object, no envelope.
    expect(body).not.toHaveProperty("data");
    expect(body).not.toHaveProperty("item");
    expect(body).not.toHaveProperty("message");
  });
});

// i18n: the Schema Builder sends the toggle as it stands in the unsaved form,
// so one save can flip Internationalization AND change fields. These pin the
// three places that has to hold together: the apply must diff with the sent
// flag, PERSIST it, and reject a non-boolean rather than reading it as a
// disable; the preview must diff with the same flag the apply will use.
describe("dispatchCollections, i18n request flag", () => {
  const LOCALIZATION = {
    locales: [{ code: "en", label: "English", rtl: false, fallbackLocale: [] }],
    defaultLocale: "en",
    fallback: true,
  };

  beforeEach(() => {
    // The enable guard reads the app config straight off the container.
    container.register("config", () => ({ localization: LOCALIZATION }));
  });

  afterEach(() => {
    container.clear();
  });

  function wire(localized: boolean) {
    const registry = makeFakeRegistry({
      slug: "posts",
      tableName: "posts",
      schemaVersion: 4,
      localized,
    });
    // A localized apply runs the companion transition before the metadata
    // write, so this fake has to answer the questions that plan asks. The
    // companion is reported as already present and the statements as no-ops:
    // what is under test here is which flag the apply diffed and stored, not
    // the reconcile SQL (covered by the i18n migration suites).
    const adapter = {
      ...makeFakeAdapter(),
      tableExists: vi.fn().mockResolvedValue(true),
      getDrizzle: vi.fn().mockReturnValue({
        all: vi.fn().mockResolvedValue([]),
        run: vi.fn().mockResolvedValue(undefined),
        // `{ rows }` because this fake is postgres and node-postgres returns a QueryResult, not
        // an array. The companion capability probe introspects through this handle and reads
        // `.rows`, so a bare `[]` here is not "no columns" -- it is a shape the reader cannot
        // walk, and it fails the whole apply with an opaque internal error.
        execute: vi.fn().mockResolvedValue({ rows: [] }),
      }),
      execute: vi.fn().mockResolvedValue(undefined),
      executeQuery: vi.fn().mockResolvedValue([]),
      raw: vi.fn().mockResolvedValue(undefined),
    };
    vi.mocked(getCollectionRegistryFromDI).mockReturnValue(
      registry as unknown as ReturnType<typeof getCollectionRegistryFromDI>
    );
    vi.mocked(getAdapterFromDI).mockReturnValue(
      adapter as unknown as ReturnType<typeof getAdapterFromDI>
    );
    return adapter;
  }

  function stubApply() {
    const fakeApply = vi.fn().mockResolvedValue({
      success: true,
      newSchemaVersions: { posts: 5 },
      statementsExecuted: 3,
      renamesApplied: 0,
      durationMs: 12,
      summary: { added: 1, removed: 0, renamed: 0, changed: 0 },
    });
    vi.mocked(createApplyDesiredSchema).mockReturnValue(
      fakeApply as unknown as ReturnType<typeof createApplyDesiredSchema>
    );
  }

  // The apply performs the false→true companion transition. If it does not
  // also store the flag, the settings write that follows reads ANOTHER
  // false→true transition and reconciles the companion a second time.
  it("persists the localized state the apply ran with", async () => {
    const adapter = wire(false);
    stubApply();

    await dispatchCollections(
      { collections: {} } as unknown as ServiceContainer,
      "applySchemaChanges",
      { collectionName: "posts" },
      {
        fields: [{ name: "title", type: "text" }],
        confirmed: true,
        schemaVersion: 4,
        localized: true,
      }
    );

    expect(adapter.update).toHaveBeenCalledWith(
      "dynamic_collections",
      expect.objectContaining({ localized: true }),
      expect.anything()
    );
  });

  it("leaves the stored flag alone when the request sends none", async () => {
    const adapter = wire(true);
    stubApply();

    await dispatchCollections(
      { collections: {} } as unknown as ServiceContainer,
      "applySchemaChanges",
      { collectionName: "posts" },
      {
        fields: [{ name: "title", type: "text" }],
        confirmed: true,
        schemaVersion: 4,
      }
    );

    expect(adapter.update).toHaveBeenCalledWith(
      "dynamic_collections",
      expect.objectContaining({ localized: true }),
      expect.anything()
    );
  });

  // `"false"` under a `=== true` read would mean DISABLE — restoring the
  // companion's columns onto the main table and archiving it — from a request
  // that never asked for one.
  it("rejects a non-boolean localized instead of reading it as a disable", async () => {
    wire(true);
    stubApply();

    await expect(
      dispatchCollections(
        { collections: {} } as unknown as ServiceContainer,
        "applySchemaChanges",
        { collectionName: "posts" },
        {
          fields: [{ name: "title", type: "text" }],
          confirmed: true,
          schemaVersion: 4,
          localized: "false",
        }
      )
    ).rejects.toThrow(NextlyError);
  });

  // The preview collects the resolutions the apply then runs with, so a
  // preview that diffed against the PERSISTED flag could miss a required
  // column prompt the apply needs, failing the save after confirmation.
  it("previews against the request's flag, not the persisted one", async () => {
    wire(true);
    vi.mocked(previewDesiredSchema).mockResolvedValue({
      operations: [],
      events: [],
      candidates: [],
      classification: "safe",
      liveSnapshot: {} as unknown,
    } as unknown as Awaited<ReturnType<typeof previewDesiredSchema>>);
    vi.mocked(translatePipelinePreviewToLegacy).mockResolvedValue({
      hasChanges: false,
      hasDestructiveChanges: false,
      classification: "safe",
      changes: { added: [], removed: [], changed: [], unchanged: [] },
      warnings: [],
      interactiveFields: [],
      ddlPreview: [],
    } as unknown as Awaited<
      ReturnType<typeof translatePipelinePreviewToLegacy>
    >);

    await dispatchCollections(
      { collections: {} } as unknown as ServiceContainer,
      "previewSchemaChanges",
      { collectionName: "posts" },
      { fields: [{ name: "title", type: "text" }], localized: false }
    );

    const passed = vi.mocked(previewDesiredSchema).mock.calls[0][0] as {
      desired: { collections: Record<string, { localized?: boolean }> };
    };
    expect(passed.desired.collections.posts.localized).toBe(false);
  });
});

// Persisting the flag is not bookkeeping when the flag MOVED: the DDL above
// has already relocated the translatable columns, and the stored flag is what
// every later process reads to decide which table those columns live in.
// Losing that write leaves the registry describing a layout the database no
// longer has, so the apply must not report success.
describe("dispatchCollections, localized persistence failure", () => {
  const LOCALIZATION = {
    locales: [{ code: "en", label: "English", rtl: false, fallbackLocale: [] }],
    defaultLocale: "en",
    fallback: true,
  };

  beforeEach(() => {
    container.register("config", () => ({ localization: LOCALIZATION }));
  });

  afterEach(() => {
    container.clear();
  });

  function wireFailingUpdate(storedLocalized: boolean) {
    const registry = makeFakeRegistry({
      slug: "posts",
      tableName: "posts",
      schemaVersion: 4,
      localized: storedLocalized,
    });
    const adapter = {
      dialect: "postgresql" as const,
      // Asked by the translation-move precondition, as on the real adapter.
      getCapabilities: () => ({ dialect: "postgresql" as const }),
      tableExists: vi.fn().mockResolvedValue(true),
      // Asked after the registry write (`afterEnclosingCommit`): outside a transaction here.
      inTransaction: () => false,
      getDrizzle: vi.fn().mockReturnValue({
        all: vi.fn().mockResolvedValue([]),
        run: vi.fn().mockResolvedValue(undefined),
        // `{ rows }` because this fake is postgres and node-postgres returns a QueryResult, not
        // an array. The companion capability probe introspects through this handle and reads
        // `.rows`, so a bare `[]` here is not "no columns" -- it is a shape the reader cannot
        // walk, and it fails the whole apply with an opaque internal error.
        execute: vi.fn().mockResolvedValue({ rows: [] }),
      }),
      execute: vi.fn().mockResolvedValue(undefined),
      executeQuery: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockRejectedValue(new Error("registry write failed")),
    };
    vi.mocked(getCollectionRegistryFromDI).mockReturnValue(
      registry as unknown as ReturnType<typeof getCollectionRegistryFromDI>
    );
    vi.mocked(getAdapterFromDI).mockReturnValue(
      adapter as unknown as ReturnType<typeof getAdapterFromDI>
    );
    vi.mocked(createApplyDesiredSchema).mockReturnValue(
      vi.fn().mockResolvedValue({
        success: true,
        newSchemaVersions: { posts: 5 },
        statementsExecuted: 3,
        renamesApplied: 0,
        durationMs: 12,
        summary: { added: 1, removed: 0, renamed: 0, changed: 0 },
      }) as unknown as ReturnType<typeof createApplyDesiredSchema>
    );
  }

  it("refuses success when a localization transition could not be stored", async () => {
    wireFailingUpdate(false);

    await expect(
      dispatchCollections(
        { collections: {} } as unknown as ServiceContainer,
        "applySchemaChanges",
        { collectionName: "posts" },
        {
          fields: [{ name: "title", type: "text" }],
          confirmed: true,
          schemaVersion: 4,
          localized: true,
        }
      )
    ).rejects.toThrow(NextlyError);
  });

  // Without a transition the write carries only `fields`/`schema_version`, and
  // losing it leaves the admin showing stale names over a correct database —
  // the long-standing non-fatal case, which must stay non-fatal.
  it("still reports success when no transition was involved", async () => {
    wireFailingUpdate(true);

    const result = await dispatchCollections(
      { collections: {} } as unknown as ServiceContainer,
      "applySchemaChanges",
      { collectionName: "posts" },
      {
        fields: [{ name: "title", type: "text" }],
        confirmed: true,
        schemaVersion: 4,
        localized: true,
      }
    );

    expect(result).toBeInstanceOf(Response);
    expect((result as Response).status).toBe(200);
  });
});

/**
 * A listing or schema read of a collection or Single removed from code (a
 * code row whose slug the published configuration no longer declares) marks
 * it, with where its retirement stands, and leaves every other row's body as
 * it was: a Builder row, a plugin row and a declared code row are never
 * marked. The state is the reader's answer, handed back as it is.
 */
const fakeRetirementAdapter = {
  dialect: "sqlite" as const,
  tableExists: vi.fn(),
  getDrizzle: vi.fn(),
};

function answerRemovedStates(): void {
  vi.mocked(readRemovedFromCodeStates).mockReset();
  vi.mocked(readRemovedFromCodeStates).mockImplementation(
    async ({ entities }) =>
      new Map(
        entities.map(entity => [
          `${entity.kind}:${entity.slug}`,
          entity.kind === "single"
            ? { state: "half-retired" as const }
            : { state: "drop-pending" as const, migration: "0002_drop.sql" },
        ])
      )
  );
}

describe("dispatchCollections, the removed-from-code mark", () => {
  const rows = [
    { slug: "posts", name: "posts", source: "code", tableName: "dc_posts" },
    { slug: "pages", name: "pages", source: "code", tableName: "dc_pages" },
    { slug: "drafts", name: "drafts", source: "ui", tableName: "dc_drafts" },
    { slug: "forms", name: "forms", source: "plugin", tableName: "dc_forms" },
  ];
  const container = () =>
    makeContainer({
      listCollections: vi.fn().mockResolvedValue({
        success: true,
        statusCode: 200,
        message: "ok",
        data: rows,
        meta: { total: 4, page: 1, limit: 10, totalPages: 1 },
      }),
      getCollection: vi.fn(
        async ({ collectionName }: { collectionName: string }) => ({
          success: true,
          statusCode: 200,
          message: "ok",
          data: rows.find(row => row.slug === collectionName),
        })
      ),
    });
  const bodyOf = async (result: unknown) =>
    (await (result as Response).json()) as Record<string, unknown>;

  beforeEach(() => {
    publishDeclaredEntities({ collections: [{ slug: "posts" }], singles: [] });
    vi.mocked(getAdapterFromDI).mockReturnValue(fakeRetirementAdapter as never);
    answerRemovedStates();
  });

  afterEach(() => {
    publishDeclaredEntities(undefined);
    vi.mocked(getAdapterFromDI).mockReset();
  });

  it("listCollections marks the removed collection with its state, and no other", async () => {
    const body = await bodyOf(
      await dispatchCollections(container(), "listCollections", {}, undefined)
    );
    const items = body.items as Array<Record<string, unknown>>;
    expect(items.map(item => [item.slug, item.removedFromCode])).toEqual([
      ["posts", undefined],
      ["pages", true],
      ["drafts", undefined],
      ["forms", undefined],
    ]);
    expect(items[1]!.removedFromCodeState).toEqual({
      state: "drop-pending",
      migration: "0002_drop.sql",
    });
    for (const kept of [items[0], items[2], items[3]]) {
      expect(kept).not.toHaveProperty("removedFromCodeState");
    }
    // Only the removed row's state is read.
    expect(readRemovedFromCodeStates).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(readRemovedFromCodeStates).mock.calls[0]![0].entities
    ).toEqual([{ kind: "collection", slug: "pages", tableName: "dc_pages" }]);
    expect(Object.keys(body).sort()).toEqual(["items", "meta"]);
  });

  /**
   * A departed plugin's collection is marked with the plugin, which the admin
   * names with the way on (adding it back), rather than with a retirement
   * step: its data is kept until someone chooses to drop it, so no migration
   * state is read for it.
   */
  it("listCollections marks a departed plugin's collection with its plugin, reading no retirement state", async () => {
    const withPlugin = [
      ...rows,
      {
        slug: "orders",
        name: "orders",
        source: "plugin:@acme/shop",
        tableName: "dc_orders",
      },
    ];
    const body = await bodyOf(
      await dispatchCollections(
        makeContainer({
          listCollections: vi.fn().mockResolvedValue({
            success: true,
            statusCode: 200,
            message: "ok",
            data: withPlugin,
            meta: { total: 5, page: 1, limit: 10, totalPages: 1 },
          }),
        }),
        "listCollections",
        {},
        undefined
      )
    );
    const orders = (body.items as Array<Record<string, unknown>>).find(
      item => item.slug === "orders"
    );
    expect(orders).toMatchObject({
      removedFromCode: true,
      removedFromCodeState: { state: "plugin-removed", plugin: "@acme/shop" },
    });
    expect(
      vi.mocked(readRemovedFromCodeStates).mock.calls[0]![0].entities
    ).toEqual([{ kind: "collection", slug: "pages", tableName: "dc_pages" }]);
  });

  it("getCollection marks the removed collection, and leaves a declared one as it was", async () => {
    expect(
      await bodyOf(
        await dispatchCollections(
          container(),
          "getCollection",
          { collectionName: "pages" },
          undefined
        )
      )
    ).toMatchObject({
      slug: "pages",
      removedFromCode: true,
      removedFromCodeState: {
        state: "drop-pending",
        migration: "0002_drop.sql",
      },
    });
    vi.mocked(readRemovedFromCodeStates).mockClear();
    const declared = await bodyOf(
      await dispatchCollections(
        container(),
        "getCollection",
        { collectionName: "posts" },
        undefined
      )
    );
    expect(declared).not.toHaveProperty("removedFromCode");
    expect(readRemovedFromCodeStates).not.toHaveBeenCalled();
  });

  it("marks nothing while no configuration is published", async () => {
    publishDeclaredEntities(undefined);
    const body = await bodyOf(
      await dispatchCollections(container(), "listCollections", {}, undefined)
    );
    expect(
      (body.items as Array<Record<string, unknown>>).filter(
        item => "removedFromCode" in item
      )
    ).toEqual([]);
  });
});
