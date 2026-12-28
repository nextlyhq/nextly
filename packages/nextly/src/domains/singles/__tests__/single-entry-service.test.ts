/**
 * SingleEntryService Contract Tests
 *
 * Captures the current behavior of SingleEntryService before it is
 * decomposed into SingleQueryService and SingleMutationService.
 * These tests must pass against both the monolithic and split
 * implementations to prove the decomposition is behavior-preserving.
 *
 * Covers:
 * - get(slug, options): registry lookup, RBAC, hooks, auto-creation,
 *   JSON deserialization, component data population, error handling
 * - update(slug, data, options): registry lookup, RBAC, hooks,
 *   upload normalization, JSON serialization, component data saving,
 *   hook mutations, error handling
 * - handleError / ServiceError translation
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

import {
  callerLookupFails,
  callerMay,
  callerMayNot,
  fakeActorForUser,
  fakeUserHoldsPermission,
  resetCallerAccess,
} from "../../../auth/access/__tests__/fake-caller";

import { loadDialectTables } from "../../../database/dialect-tables";
import { NextlyError } from "../../../errors";
import { SingleEntryService } from "../services/single-entry-service";

import {
  createMockAdapter,
  createSilentLogger,
  createMockSingleRegistry,
  createMockHookRegistry,
  createMockComponentDataService,
  createMockRBACService,
  siteSettingsMeta,
  textField,
  jsonField,
  componentFieldDef,
} from "./single-test-helpers";
import { grantsNamed } from "../../../auth/__tests__/helpers/grants-named";

// ============================================================
// Test Fixture
// ============================================================

// The signed-in caller the gate looks up, set per test (`callerMay`).
vi.mock("../../../auth/access/resolve-actor", async importOriginal => {
  const fake = await import("../../../auth/access/__tests__/fake-caller");
  return {
    ...(await importOriginal<object>()),
    actorForUser: fake.fakeActorForUser,
    actorForVisitor: fake.fakeActorForVisitor,
    userHoldsPermission: fake.fakeUserHoldsPermission,
    userIsSuperAdmin: fake.fakeUserIsSuperAdmin,
  };
});

// A visitor's read with no access-control service reads the Public role on
// the service's own database, with its dialect's tables: the postgresql ones
// the mock adapter names, which the unit setup loads only for its own dialect.
beforeAll(async () => {
  await loadDialectTables("postgresql");
});

beforeEach(() => {
  resetCallerAccess();
  fakeActorForUser.mockClear();
  fakeUserHoldsPermission.mockClear();
});

/** The actions the permission check was asked about, in order. */
const actionsAsked = () =>
  fakeUserHoldsPermission.mock.calls.map(([, action]) => action);

type EntryTestCtx = {
  service: SingleEntryService;
  adapter: ReturnType<typeof createMockAdapter>;
  registry: ReturnType<typeof createMockSingleRegistry>;
  hookRegistry: ReturnType<typeof createMockHookRegistry>;
  fieldGroupDataService: ReturnType<typeof createMockComponentDataService>;
  rbac: ReturnType<typeof createMockRBACService>;
};

function createCtx(
  options: {
    adapterOverrides?: Record<string, unknown>;
    withRbac?: boolean;
  } = {}
): EntryTestCtx {
  const adapter = createMockAdapter(options.adapterOverrides ?? {});
  const registry = createMockSingleRegistry();
  const hookRegistry = createMockHookRegistry();
  const fieldGroupDataService = createMockComponentDataService();
  const rbac = createMockRBACService();
  const logger = createSilentLogger();

  const service = new SingleEntryService(
    adapter as unknown as Parameters<typeof SingleEntryService>[0],
    logger,
    registry as unknown as Parameters<typeof SingleEntryService>[2],
    hookRegistry as unknown as Parameters<typeof SingleEntryService>[3],
    fieldGroupDataService as unknown as Parameters<
      typeof SingleEntryService
    >[4],
    options.withRbac
      ? (rbac as unknown as Parameters<typeof SingleEntryService>[5])
      : undefined
  );

  return {
    service,
    adapter,
    registry,
    hookRegistry,
    fieldGroupDataService,
    rbac,
  };
}

describe("SingleEntryService", () => {
  let ctx: EntryTestCtx;

  beforeEach(() => {
    ctx = createCtx();
    ctx.registry.registerSingle("site-settings", siteSettingsMeta());
  });

  // ============================================================
  // get() — not found
  // ============================================================

  describe("get — registry lookup", () => {
    it("returns 404 when single is not in the registry", async () => {
      ctx.registry.getSingleBySlug.mockResolvedValue(null);

      const result = await ctx.service.get("missing");

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(404);
      expect(result.message).toContain("missing");
    });
  });

  // ============================================================
  // get() — happy path (document exists)
  // ============================================================

  describe("get — document exists", () => {
    it("returns deserialized document from adapter", async () => {
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        siteName: "My Site",
        tagline: "Hello",
        updated_at: "2026-01-01T00:00:00.000Z",
      });

      const result = await ctx.service.get("site-settings");

      expect(result.success).toBe(true);
      expect(result.statusCode).toBe(200);
      expect(result.data?.id).toBe("doc-1");
      expect(result.data?.siteName).toBe("My Site");
      expect(ctx.adapter.selectOne).toHaveBeenCalledWith(
        "single_site_settings",
        {}
      );
    });

    it("deserializes JSON fields defined in the schema", async () => {
      ctx.registry.registerSingle("site-settings", {
        ...siteSettingsMeta(),
        fields: [textField("siteName"), jsonField("settings")],
      });
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        siteName: "My Site",
        settings: JSON.stringify({ theme: "dark" }),
        updated_at: "2026-01-01T00:00:00.000Z",
      });

      const result = await ctx.service.get("site-settings");

      expect(result.success).toBe(true);
      expect(result.data?.settings).toEqual({ theme: "dark" });
    });

    it("populates component data when a FieldGroupDataService is provided", async () => {
      ctx.registry.registerSingle("site-settings", {
        ...siteSettingsMeta(),
        fields: [textField("siteName"), componentFieldDef("seo", "seo")],
      });
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        siteName: "My Site",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      ctx.fieldGroupDataService.populateComponentData.mockImplementation(
        async ({ entry }: { entry: Record<string, unknown> }) => ({
          ...entry,
          seo: { metaTitle: "SEO Title" },
        })
      );

      const result = await ctx.service.get("site-settings");

      expect(
        ctx.fieldGroupDataService.populateComponentData
      ).toHaveBeenCalled();
      expect(result.data?.seo).toEqual({ metaTitle: "SEO Title" });
    });
  });

  // ============================================================
  // get() — auto-creation
  // ============================================================

  describe("get — auto-creation", () => {
    it("inserts a default document when none exists", async () => {
      ctx.adapter.selectOne.mockResolvedValue(null); // no document
      ctx.adapter.insert.mockResolvedValue({
        id: "new-doc",
        siteName: "",
        tagline: "",
        updated_at: "2026-01-01T00:00:00.000Z",
      });

      const result = await ctx.service.get("site-settings");

      // The default document, then its creation in the Single's history.
      expect(
        ctx.adapter.insert.mock.calls.map(([table]: [string]) => table)
      ).toEqual(["single_site_settings", "nextly_content_events"]);
      const [tableName, defaults] = ctx.adapter.insert.mock.calls[0];
      expect(tableName).toBe("single_site_settings");
      expect(defaults).toMatchObject({
        title: "Site Settings",
        slug: "site-settings",
      });
      expect(defaults.id).toBeDefined();
      expect(defaults.created_at).toBeDefined();
      expect(defaults.updated_at).toBeDefined();
      expect(result.success).toBe(true);
      expect(result.data?.id).toBe("new-doc");
    });

    it("applies field default values on auto-creation", async () => {
      ctx.registry.registerSingle("site-settings", {
        ...siteSettingsMeta(),
        fields: [
          { name: "siteName", type: "text", defaultValue: "Default Site" },
          { name: "tagline", type: "text" },
        ],
      });
      ctx.adapter.selectOne.mockResolvedValue(null);
      ctx.adapter.insert.mockResolvedValue({
        id: "new-doc",
        siteName: "Default Site",
        updated_at: "2026-01-01T00:00:00.000Z",
      });

      await ctx.service.get("site-settings");

      const defaults = ctx.adapter.insert.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(defaults.site_name).toBe("Default Site");
    });
  });

  // ============================================================
  // get() — hooks
  // ============================================================

  describe("get — hooks", () => {
    it("invokes beforeOperation when hooks exist for that phase", async () => {
      ctx.hookRegistry.hasHooks.mockImplementation(
        (phase: string) => phase === "beforeOperation"
      );
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        siteName: "X",
        updated_at: "2026-01-01T00:00:00.000Z",
      });

      await ctx.service.get("site-settings");

      expect(ctx.hookRegistry.executeBeforeOperation).toHaveBeenCalledTimes(1);
      const call = ctx.hookRegistry.executeBeforeOperation.mock.calls[0][0];
      expect(call.collection).toBe("single:site-settings");
      expect(call.operation).toBe("read");
    });

    it("invokes beforeRead hooks when present", async () => {
      ctx.hookRegistry.hasHooks.mockImplementation(
        (phase: string) => phase === "beforeRead"
      );
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        updated_at: "2026-01-01T00:00:00.000Z",
      });

      await ctx.service.get("site-settings");

      const calls = ctx.hookRegistry.execute.mock.calls;
      expect(calls.some((c: unknown[]) => c[0] === "beforeRead")).toBe(true);
    });

    it("applies transform returned from afterRead hook", async () => {
      ctx.hookRegistry.hasHooks.mockImplementation(
        (phase: string) => phase === "afterRead"
      );
      ctx.hookRegistry.execute.mockResolvedValue({
        id: "doc-1",
        siteName: "Transformed",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        siteName: "Original",
        updated_at: "2026-01-01T00:00:00.000Z",
      });

      const result = await ctx.service.get("site-settings");

      expect(result.data?.siteName).toBe("Transformed");
    });
  });

  // ============================================================
  // get() — RBAC
  // ============================================================

  describe("get — RBAC", () => {
    it("bypasses RBAC check when overrideAccess is true", async () => {
      ctx = createCtx({ withRbac: true });
      ctx.registry.registerSingle("site-settings", siteSettingsMeta());
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        updated_at: "2026-01-01T00:00:00.000Z",
      });

      const result = await ctx.service.get("site-settings", {
        overrideAccess: true,
        user: { id: "u1" },
      });

      expect(result.success).toBe(true);
      expect(fakeUserHoldsPermission).not.toHaveBeenCalled();
      expect(fakeActorForUser).not.toHaveBeenCalled();
    });

    it("skips RBAC check when no user is provided", async () => {
      ctx = createCtx({ withRbac: true });
      ctx.registry.registerSingle("site-settings", siteSettingsMeta());
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        updated_at: "2026-01-01T00:00:00.000Z",
      });

      await ctx.service.get("site-settings");

      expect(fakeUserHoldsPermission).not.toHaveBeenCalled();
      expect(fakeActorForUser).not.toHaveBeenCalled();
    });

    it("denies with 403 when RBAC reports access denied", async () => {
      ctx = createCtx({ withRbac: true });
      ctx.registry.registerSingle("site-settings", siteSettingsMeta());
      callerMay();

      const result = await ctx.service.get("site-settings", {
        user: { id: "u1" },
      });

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(404); // May not read it either, so answered as missing.
      expect(ctx.adapter.selectOne).not.toHaveBeenCalled();
    });

    it("fails secure (500) when RBAC check throws", async () => {
      ctx = createCtx({ withRbac: true });
      ctx.registry.registerSingle("site-settings", siteSettingsMeta());
      callerLookupFails(new Error("boom"));

      const result = await ctx.service.get("site-settings", {
        user: { id: "u1" },
      });

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(500);
    });

    it("calls RBAC with operation='read'", async () => {
      ctx = createCtx({ withRbac: true });
      ctx.registry.registerSingle("site-settings", siteSettingsMeta());
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        updated_at: "2026-01-01T00:00:00.000Z",
      });

      await ctx.service.get("site-settings", { user: { id: "u1" } });

      expect(fakeUserHoldsPermission).toHaveBeenCalledWith(
        "u1",
        "read",
        "site-settings",
        { executor: undefined }
      );
    });
  });

  // ============================================================
  // get() — error translation
  // ============================================================

  describe("get — error handling", () => {
    it("translates NextlyError into SingleResult with correct status", async () => {
      ctx.adapter.selectOne.mockRejectedValue(
        new NextlyError({
          code: "VALIDATION_ERROR",
          publicMessage: "bad field",
          statusCode: 400,
        })
      );

      const result = await ctx.service.get("site-settings");

      expect(result.success).toBe(false);
      expect(result.message).toBe("bad field");
    });

    it("translates plain Error into 500", async () => {
      ctx.adapter.selectOne.mockRejectedValue(new Error("db exploded"));

      const result = await ctx.service.get("site-settings");

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(500);
      expect(result.message).toBe("db exploded");
    });
  });

  // ============================================================
  // update() — not found
  // ============================================================

  describe("update — registry lookup", () => {
    it("returns 404 when single is not in the registry", async () => {
      ctx.registry.getSingleBySlug.mockResolvedValue(null);

      const result = await ctx.service.update(
        "missing",
        { siteName: "New", _overwrite: true },
        { overrideAccess: true }
      );

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(404);
    });
  });

  // ============================================================
  // update() — happy path
  // ============================================================

  describe("update — happy path", () => {
    it("updates the document and returns deserialized result", async () => {
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        siteName: "Old",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      ctx.adapter.update.mockResolvedValue([
        {
          id: "doc-1",
          siteName: "New",
          updated_at: "2026-02-01T00:00:00.000Z",
        },
      ]);

      const result = await ctx.service.update(
        "site-settings",
        {
          siteName: "New",
          _overwrite: true,
        },
        { overrideAccess: true }
      );

      expect(result.success).toBe(true);
      expect(result.data?.siteName).toBe("New");
      const [tableName, payload] = ctx.adapter.update.mock.calls[0];
      expect(tableName).toBe("single_site_settings");
      expect(payload.site_name).toBe("New");
      expect(payload.updated_at).toBeDefined();
    });

    it("auto-creates the document if missing before updating", async () => {
      ctx.adapter.selectOne.mockResolvedValue(null);
      ctx.adapter.insert.mockResolvedValue({
        id: "new-doc",
        siteName: "",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      ctx.adapter.update.mockResolvedValue([
        {
          id: "new-doc",
          siteName: "Set",
          updated_at: "2026-02-01T00:00:00.000Z",
        },
      ]);

      const result = await ctx.service.update(
        "site-settings",
        {
          siteName: "Set",
          _overwrite: true,
        },
        { overrideAccess: true }
      );

      // The auto-created default document once, with the history and outbox
      // events appended in the same update transaction.
      const tables = ctx.adapter.insert.mock.calls.map(
        ([table]: [string]) => table
      );
      expect(tables.filter(t => t === "single_site_settings")).toHaveLength(1);
      expect(tables).toContain("nextly_content_events");
      expect(tables).toContain("nextly_events");
      expect(ctx.adapter.update).toHaveBeenCalledTimes(1);
      expect(result.data?.siteName).toBe("Set");
    });

    it("preserves a component validation error (400) the adapter wraps in the transaction", async () => {
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        siteName: "Old",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      // The real adapter classifies a callback error (a component NextlyError)
      // as a database error, preserving the original on `.cause`. Simulate that
      // wrapping so the service must recover the 400 instead of reporting 500.
      const validationError = new NextlyError({
        code: "VALIDATION_ERROR",
        publicMessage: "bad component field",
        statusCode: 400,
      });
      // The real adapter wraps whatever its transaction callback throws. Wrap
      // every transaction call so, not only the first: the reads before the
      // save run on the caller's transaction too (`readBeforeTransaction`),
      // so the first call is one of them, and the save's own write is the one
      // that throws here.
      const runOnAdapter = ctx.adapter.transaction.getMockImplementation()!;
      ctx.adapter.transaction.mockImplementation(
        async (...args: Parameters<typeof runOnAdapter>) => {
          try {
            return await runOnAdapter(...args);
          } catch (error) {
            throw Object.assign(new Error("database error"), { cause: error });
          }
        }
      );
      ctx.adapter.update.mockRejectedValueOnce(validationError);

      const result = await ctx.service.update(
        "site-settings",
        {
          siteName: "New",
          _overwrite: true,
        },
        { overrideAccess: true }
      );

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(400);
      expect(result.message).toBe("bad component field");
    });

    it("removes id and createdAt from the update payload", async () => {
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      ctx.adapter.update.mockResolvedValue([
        { id: "doc-1", updated_at: "2026-02-01T00:00:00.000Z" },
      ]);

      await ctx.service.update(
        "site-settings",
        {
          id: "should-be-stripped",
          createdAt: new Date(),
          siteName: "Keep",
          _overwrite: true,
        },
        { overrideAccess: true }
      );

      const payload = ctx.adapter.update.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(payload.id).toBeUndefined();
      expect(payload.created_at).toBeUndefined();
      expect(payload.createdAt).toBeUndefined();
      expect(payload.site_name).toBe("Keep");
    });

    it("returns 500 when the adapter reports zero updated rows", async () => {
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      ctx.adapter.update.mockResolvedValue([]);

      const result = await ctx.service.update(
        "site-settings",
        {
          siteName: "X",
          _overwrite: true,
        },
        { overrideAccess: true }
      );

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(500);
    });
  });

  // ============================================================
  // update() — JSON field serialization
  // ============================================================

  describe("update — JSON serialization", () => {
    it("serializes JSON fields to strings before storage", async () => {
      ctx.registry.registerSingle("site-settings", {
        ...siteSettingsMeta(),
        fields: [jsonField("settings")],
      });
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        settings: "{}",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      ctx.adapter.update.mockResolvedValue([
        {
          id: "doc-1",
          settings: JSON.stringify({ theme: "dark" }),
          updated_at: "2026-02-01T00:00:00.000Z",
        },
      ]);

      await ctx.service.update(
        "site-settings",
        {
          settings: { theme: "dark" },
          _overwrite: true,
        },
        { overrideAccess: true }
      );

      const payload = ctx.adapter.update.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(payload.settings).toBe(JSON.stringify({ theme: "dark" }));
    });
  });

  // ============================================================
  // update() — upload field normalization
  // ============================================================

  describe("update — upload field normalization", () => {
    it("extracts id from populated single upload object", async () => {
      ctx.registry.registerSingle("site-settings", {
        ...siteSettingsMeta(),
        fields: [{ name: "logo", type: "upload" }],
      });
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        logo: "media-1",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      ctx.adapter.update.mockResolvedValue([
        {
          id: "doc-1",
          logo: "media-2",
          updated_at: "2026-02-01T00:00:00.000Z",
        },
      ]);

      await ctx.service.update(
        "site-settings",
        {
          logo: {
            id: "media-2",
            url: "/uploads/logo.png",
            filename: "logo.png",
          },
          _overwrite: true,
        },
        { overrideAccess: true }
      );

      const payload = ctx.adapter.update.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(payload.logo).toBe("media-2");
    });

    it("extracts ids from populated hasMany upload array", async () => {
      ctx.registry.registerSingle("site-settings", {
        ...siteSettingsMeta(),
        fields: [{ name: "gallery", type: "upload", hasMany: true }],
      });
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      ctx.adapter.update.mockResolvedValue([
        {
          id: "doc-1",
          updated_at: "2026-02-01T00:00:00.000Z",
        },
      ]);

      await ctx.service.update(
        "site-settings",
        {
          gallery: [
            { id: "media-1", url: "/a.png" },
            "media-2",
            { id: "media-3", url: "/c.png" },
          ],
          _overwrite: true,
        },
        { overrideAccess: true }
      );

      const payload = ctx.adapter.update.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      // hasMany uploads are treated as JSON fields, so ids get serialized
      // into a JSON-array string after normalization.
      expect(payload.gallery).toBe(
        JSON.stringify(["media-1", "media-2", "media-3"])
      );
    });
  });

  // ============================================================
  // update() — component data
  // ============================================================

  describe("update — component data", () => {
    it("extracts component fields and saves them via FieldGroupDataService", async () => {
      ctx.registry.registerSingle("site-settings", {
        ...siteSettingsMeta(),
        fields: [textField("siteName"), componentFieldDef("seo", "seo")],
      });
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        siteName: "Old",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      ctx.adapter.update.mockResolvedValue([
        {
          id: "doc-1",
          siteName: "New",
          updated_at: "2026-02-01T00:00:00.000Z",
        },
      ]);

      await ctx.service.update(
        "site-settings",
        {
          siteName: "New",
          seo: { metaTitle: "Hello" },
          _overwrite: true,
        },
        { overrideAccess: true }
      );

      // The main update payload should NOT contain the component field
      const payload = ctx.adapter.update.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(payload.seo).toBeUndefined();

      // The component service should be called with the component data. The
      // single update now writes components inside a transaction, so the call
      // is saveComponentDataInTransaction(tx, params) — params is the 2nd arg.
      expect(
        ctx.fieldGroupDataService.saveComponentDataInTransaction
      ).toHaveBeenCalledTimes(1);
      const saveCall =
        ctx.fieldGroupDataService.saveComponentDataInTransaction.mock
          .calls[0][1];
      expect(saveCall.parentTable).toBe("single_site_settings");
      expect(saveCall.data).toEqual({ seo: { metaTitle: "Hello" } });
    });

    it("does not call saveComponentData when no component fields are present", async () => {
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        siteName: "Old",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      ctx.adapter.update.mockResolvedValue([
        {
          id: "doc-1",
          siteName: "New",
          updated_at: "2026-02-01T00:00:00.000Z",
        },
      ]);

      await ctx.service.update(
        "site-settings",
        { siteName: "New", _overwrite: true },
        { overrideAccess: true }
      );

      expect(
        ctx.fieldGroupDataService.saveComponentDataInTransaction
      ).not.toHaveBeenCalled();
    });
  });

  // ============================================================
  // update() — hooks
  // ============================================================

  describe("update — hooks", () => {
    it("invokes beforeOperation for update operations", async () => {
      ctx.hookRegistry.hasHooks.mockImplementation(
        (phase: string) => phase === "beforeOperation"
      );
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      ctx.adapter.update.mockResolvedValue([
        {
          id: "doc-1",
          siteName: "New",
          updated_at: "2026-02-01T00:00:00.000Z",
        },
      ]);

      await ctx.service.update(
        "site-settings",
        { siteName: "New", _overwrite: true },
        { overrideAccess: true }
      );

      expect(ctx.hookRegistry.executeBeforeOperation).toHaveBeenCalledTimes(1);
      const call = ctx.hookRegistry.executeBeforeOperation.mock.calls[0][0];
      expect(call.operation).toBe("update");
      expect(call.collection).toBe("single:site-settings");
    });

    it("applies transform returned from beforeUpdate hook", async () => {
      ctx.hookRegistry.hasHooks.mockImplementation(
        (phase: string) => phase === "beforeUpdate"
      );
      ctx.hookRegistry.execute.mockResolvedValue({
        siteName: "Modified by hook",
      });
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      ctx.adapter.update.mockResolvedValue([
        {
          id: "doc-1",
          siteName: "Modified by hook",
          updated_at: "2026-02-01T00:00:00.000Z",
        },
      ]);

      await ctx.service.update(
        "site-settings",
        { siteName: "Original", _overwrite: true },
        { overrideAccess: true }
      );

      const payload = ctx.adapter.update.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(payload.site_name).toBe("Modified by hook");
    });

    it("applies transform returned from afterUpdate hook", async () => {
      ctx.hookRegistry.hasHooks.mockImplementation(
        (phase: string) => phase === "afterUpdate"
      );
      ctx.hookRegistry.execute.mockResolvedValue({
        id: "doc-1",
        siteName: "After transform",
        updatedAt: "2026-02-01T00:00:00.000Z",
      });
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      ctx.adapter.update.mockResolvedValue([
        {
          id: "doc-1",
          siteName: "Original",
          updated_at: "2026-02-01T00:00:00.000Z",
        },
      ]);

      const result = await ctx.service.update(
        "site-settings",
        {
          siteName: "Whatever",
          _overwrite: true,
        },
        { overrideAccess: true }
      );

      expect(result.data?.siteName).toBe("After transform");
    });
  });

  // ============================================================
  // update() — RBAC
  // ============================================================

  describe("update — RBAC", () => {
    it("refuses an update in words, to a caller who may read the Single", async () => {
      // One it may read, the caller is told what it may not do.
      ctx = createCtx({ withRbac: true });
      ctx.registry.registerSingle("site-settings", siteSettingsMeta());
      callerMay("read");

      const result = await ctx.service.update(
        "site-settings",
        { siteName: "X", _overwrite: true },
        { user: { id: "u1" } }
      );

      expect(result.statusCode).toBe(403);
      expect(result.message).toMatch(/^You can't edit /);
      expect(ctx.adapter.update).not.toHaveBeenCalled();
    });

    it("answers a caller who may not read the Single as if it were missing", async () => {
      ctx = createCtx({ withRbac: true });
      ctx.registry.registerSingle("site-settings", siteSettingsMeta());
      callerMay();

      const result = await ctx.service.update(
        "site-settings",
        { siteName: "X", _overwrite: true },
        { user: { id: "u1" } }
      );

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(404); // May not read it either, so answered as missing.
      // The missing Single's own answer, data and all, so nothing tells the two
      // apart.
      expect(result).toMatchObject({
        statusCode: 404,
        publicData: { single: "site-settings" },
      });
      expect(ctx.adapter.update).not.toHaveBeenCalled();
    });

    it("calls RBAC with operation='update'", async () => {
      ctx = createCtx({ withRbac: true });
      ctx.registry.registerSingle("site-settings", siteSettingsMeta());
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      ctx.adapter.update.mockResolvedValue([
        {
          id: "doc-1",
          updated_at: "2026-02-01T00:00:00.000Z",
        },
      ]);

      await ctx.service.update(
        "site-settings",
        { siteName: "X", _overwrite: true },
        { user: { id: "u1" } }
      );

      expect(fakeUserHoldsPermission).toHaveBeenCalledWith(
        "u1",
        "update",
        "site-settings",
        { executor: undefined }
      );
    });
  });

  // ============================================================
  // update() — error translation
  // ============================================================

  describe("update — error handling", () => {
    it("translates NextlyError into SingleResult with correct status", async () => {
      ctx.adapter.selectOne.mockRejectedValue(
        new NextlyError({
          code: "VALIDATION_ERROR",
          publicMessage: "bad input",
          statusCode: 400,
        })
      );

      const result = await ctx.service.update(
        "site-settings",
        { _overwrite: true },
        { overrideAccess: true }
      );

      expect(result.success).toBe(false);
      expect(result.message).toBe("bad input");
    });

    it("translates plain Error into 500", async () => {
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      ctx.adapter.update.mockRejectedValue(new Error("db exploded"));

      const result = await ctx.service.update(
        "site-settings",
        {
          siteName: "X",
          _overwrite: true,
        },
        { overrideAccess: true }
      );

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(500);
      expect(result.message).toBe("db exploded");
    });
  });

  // ============================================================
  // update() — publish-transition access
  // ============================================================

  describe("update — publish transition access", () => {
    // A single with the draft/published lifecycle enabled. RBAC allows update
    // but denies the named lifecycle op, so only the transition gate can fail.
    const lifecycleCtx = (deny: "publish" | "unpublish") => {
      const ctx = createCtx({ withRbac: true });
      ctx.registry.registerSingle(
        "site-settings",
        siteSettingsMeta({ status: true })
      );
      callerMayNot(deny);
      ctx.adapter.update.mockResolvedValue([
        { id: "doc-1", siteName: "S", updated_at: "2026-02-01T00:00:00.000Z" },
      ]);
      return ctx;
    };

    it("denies a draft→published update without publish permission", async () => {
      const ctx = lifecycleCtx("publish");
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        siteName: "S",
        status: "draft",
        updated_at: "2026-01-01T00:00:00.000Z",
      });

      const result = await ctx.service.update(
        "site-settings",
        { status: "published", _overwrite: true },
        { user: { id: "u1" } }
      );

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(403);
    });

    it("denies unpublishing without the unpublish permission", async () => {
      const ctx = lifecycleCtx("unpublish");
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        siteName: "S",
        status: "published",
        updated_at: "2026-01-01T00:00:00.000Z",
      });

      const result = await ctx.service.update(
        "site-settings",
        { status: "draft", _overwrite: true },
        { user: { id: "u1" } }
      );

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(403);
    });

    it("gates a publish derived by a beforeUpdate hook, not just the body", async () => {
      // Secure-by-result: a hook the caller cannot see derives published from a
      // body that omits status; the publish permission is still required.
      const ctx = lifecycleCtx("publish");
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        siteName: "S",
        status: "draft",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      ctx.hookRegistry.hasHooks.mockImplementation(
        (phase: string) => phase === "beforeUpdate"
      );
      ctx.hookRegistry.execute.mockResolvedValue({ status: "published" });

      const result = await ctx.service.update(
        "site-settings",
        { siteName: "Body omits status", _overwrite: true },
        { user: { id: "u1" } }
      );

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(403);
    });

    it("does not gate a status change when the single has no lifecycle", async () => {
      // No `status: true` on the single → `status` is an ordinary field, so the
      // publish permission is never consulted. The single must be registered
      // (with `status` as a plain field) so update() reaches the gate instead of
      // short-circuiting on a 404 registry miss, which would make the assertion
      // vacuous.
      const ctx = createCtx({ withRbac: true });
      ctx.registry.registerSingle(
        "site-settings",
        siteSettingsMeta({
          fields: [textField("siteName"), textField("status")],
        })
      );
      callerMayNot("publish");
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        siteName: "S",
        status: "draft",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      ctx.adapter.update.mockResolvedValue([
        { id: "doc-1", siteName: "S", updated_at: "2026-02-01T00:00:00.000Z" },
      ]);

      const result = await ctx.service.update(
        "site-settings",
        { status: "published", _overwrite: true },
        { user: { id: "u1" } }
      );

      // The write reaches and passes the gate (no lifecycle to enforce), rather
      // than 404-ing on an unregistered single.
      expect(result.success).toBe(true);
      expect(actionsAsked()).toContain("update");
      expect(actionsAsked()).not.toContain("publish");
    });

    it("bypasses the transition gate under overrideAccess", async () => {
      const ctx = lifecycleCtx("publish");
      ctx.adapter.selectOne.mockResolvedValue({
        id: "doc-1",
        siteName: "S",
        status: "draft",
        updated_at: "2026-01-01T00:00:00.000Z",
      });

      const result = await ctx.service.update(
        "site-settings",
        { status: "published", _overwrite: true },
        { overrideAccess: true }
      );

      // Assert the intended success, not merely "not 403": a regression in the
      // overrideAccess bypass that returned 500 (or no status) would still pass a
      // `not.toBe(403)` check.
      expect(result.success).toBe(true);
    });

    it("does not commit the default when a first publish is denied", async () => {
      // No row yet → the update materializes the default INSIDE the write
      // transaction and enforces the publish transition against the row-locked
      // status there. When the transition is refused, the transaction throws and
      // rolls back — so the auto-created default never commits, WITHOUT a
      // compensating delete that could destroy a concurrent writer's row. (The
      // real no-row-left-behind guarantee is exercised on a live database in
      // publish-enforcement.integration.test.ts; this mock transaction has no
      // rollback to observe, so it asserts the denial and that no compensating
      // delete is issued.)
      const ctx = lifecycleCtx("publish");
      ctx.adapter.selectOne.mockResolvedValue(null);

      // The write also edits a field, so the update gate admits it and the
      // publish is refused inside the transaction. A status alone would be
      // refused by the publish gate before any default is built.
      const result = await ctx.service.update(
        "site-settings",
        { status: "published", siteName: "S2", _overwrite: true },
        { user: { id: "u1" } }
      );

      expect(result.statusCode).toBe(403);
      // The write is gated within a transaction (so the insert is rolled back on
      // denial), and no compensating delete is issued.
      expect(ctx.adapter.transaction).toHaveBeenCalled();
      // No delete of the DOCUMENT. A successful save does delete the saving
      // author's recovery point, which is the supersede that keeps a saved
      // document from offering its own saved work back, so "no deletes at all"
      // is now too broad a statement of what this test is about.
      expect(
        ctx.adapter.delete.mock.calls.filter(
          ([table]: [string]) => table !== "nextly_versions"
        )
      ).toHaveLength(0);
    });

    it("persists the default and publishes when a first publish is allowed", async () => {
      // The mirror of the denial case: when the publish IS authorized, the
      // deferred default is inserted and the write proceeds, so a legitimate
      // first-time publish is not blocked by the authorize-before-create change.
      const ctx = lifecycleCtx("unpublish"); // deny unpublish, allow publish
      ctx.adapter.selectOne.mockResolvedValue(null);
      ctx.adapter.insert.mockResolvedValue({
        id: "new-id",
        siteName: "S",
        updated_at: "2026-01-01T00:00:00.000Z",
      });

      const result = await ctx.service.update(
        "site-settings",
        { status: "published", _overwrite: true },
        { user: { id: "u1" } }
      );

      expect(result.success).toBe(true);
      // The default row was persisted (once), only after authorization. The
      // write also appends outbox and history events, so count only inserts to
      // the Single table.
      const rowInserts = ctx.adapter.insert.mock.calls.filter(
        (c: unknown[]) =>
          c[0] !== "nextly_events" &&
          c[0] !== "nextly_content_events" &&
          c[0] !== "nextly_content_event_parts"
      );
      expect(rowInserts).toHaveLength(1);
      // No delete of the DOCUMENT. A successful save does delete the saving
      // author's recovery point, which is the supersede that keeps a saved
      // document from offering its own saved work back, and rewrites the
      // record of the media the Single uses, so "no deletes at all" is now
      // too broad a statement of what this test is about.
      expect(
        ctx.adapter.delete.mock.calls.filter(
          ([table]: [string]) =>
            table !== "nextly_versions" && table !== "nextly_media_usage"
        )
      ).toHaveLength(0);
    });

    it("reuses a row a hook auto-created instead of inserting a duplicate", async () => {
      // A beforeUpdate hook that reads the Single via get() can auto-create the
      // row while `autoCreated` still reflects the earlier null read. The
      // deferred insert (now inside the update transaction) re-checks for a row
      // and reuses it, so the write does not leave two rows for the Single.
      const ctx = createCtx({ withRbac: true });
      ctx.registry.registerSingle("site-settings", siteSettingsMeta());
      // Pre-transaction read finds no row (so autoCreated); the in-transaction
      // read, a locking read of the Single's table, finds the row a hook
      // created in the meantime.
      const hookCreated = {
        id: "hook-created",
        siteName: "S",
        updated_at: "2026-01-01T00:00:00.000Z",
      };
      ctx.adapter.selectOne
        .mockResolvedValueOnce(null)
        .mockResolvedValue(hookCreated);
      const readOther = ctx.adapter.select.getMockImplementation();
      ctx.adapter.select.mockImplementation(
        async (
          table: string,
          options?: { forUpdate?: boolean; columns?: string[] }
        ) =>
          table === "single_site_settings" &&
          options?.forUpdate === true &&
          options.columns === undefined
            ? [hookCreated]
            : readOther?.(table, options)
      );
      ctx.adapter.update.mockResolvedValue([
        { id: "hook-created", siteName: "S2", updated_at: "2026-02-01" },
      ]);

      const result = await ctx.service.update(
        "site-settings",
        { siteName: "S2", _overwrite: true },
        { overrideAccess: true }
      );

      expect(result.success).toBe(true);
      // No duplicate insert — the existing (hook-created) row was reused. The
      // write still appends its events, so name the Single's own table rather
      // than listing every table a write may also insert into.
      const rowInserts = ctx.adapter.insert.mock.calls.filter(
        (c: unknown[]) => c[0] === "single_site_settings"
      );
      expect(rowInserts).toHaveLength(0);
    });

    it("does not let a super-admin-owned key bypass its own scope on update", async () => {
      // The primary update gate must also receive the API-key scope, so the
      // session super-admin bypass does not apply to a scoped key — otherwise a
      // super-admin-owned key would act on the owner's roles rather than the
      // grants stamped on it.
      const ctx = createCtx({ withRbac: true });
      ctx.registry.registerSingle("site-settings", siteSettingsMeta());
      // The key's own grant does not cover this write. Only the scope can refuse
      // it: the owner's roles say super-admin, and the owner holds every action.
      const result = await ctx.service.update(
        "site-settings",
        { siteName: "x", _overwrite: true },
        {
          user: { id: "admin-1", roles: ["super-admin"] },
          authenticatedScope: {
            actorType: "apiKey",
            permissions: ["read-site-settings"],
            grants: grantsNamed(["read-site-settings"]),
          },
        }
      );

      expect(result.statusCode).toBe(403);
    });
  });
});
