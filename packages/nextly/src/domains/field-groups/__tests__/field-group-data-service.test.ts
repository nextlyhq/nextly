import { tableNotRegisteredError } from "@nextlyhq/adapter-drizzle/types";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { missingSchemaObject } from "../../../database/missing-column";
import { NextlyError } from "../../../errors/nextly-error";
import { introspectLiveColumns } from "../../schema/pipeline/diff/introspect-live";
import {
  _resetPerLanguageStorage,
  setPerLanguageStorage,
} from "../../i18n/per-language-storage";
import {
  clearFieldFunctions,
  registerFieldFunctions,
} from "../../../shared/lib/field-level-registry";
import { FieldGroupDataService } from "../../../services/field-groups/field-group-data-service";

import {
  createSilentLogger,
  createMockAdapter,
  createMockTxContext,
  createMockComponentRegistry,
  createMockRelationshipService,
  TX_DRIZZLE_HANDLE,
  seoComponentField,
  repeatableComponentField,
  multiComponentField,
  seoComponentMeta,
  featureComponentMeta,
  heroComponentMeta,
  ctaComponentMeta,
} from "./field-group-test-helpers";

vi.mock("../../schema/pipeline/diff/introspect-live", async original => ({
  ...(await original<
    typeof import("../../schema/pipeline/diff/introspect-live")
  >()),
  introspectLiveColumns: vi.fn(),
}));

/** Makes the catalog hold `tables` alone, each with a discriminator under its current name. */
function catalogHolds(...tables: string[]): void {
  vi.mocked(introspectLiveColumns).mockImplementation(
    async (_db, _dialect, names) =>
      ({
        tables: names
          .filter(name => tables.includes(name))
          .map(name => ({ name, columns: [{ name: "_field_group_type" }] })),
      }) as never
  );
}

/**
 * Trusted server code: these cases are about how instances are stored, so
 * every save is made with no field rules to judge.
 */
const TRUSTED = { overrideAccess: true } as const;

type ComponentDataTestCtx = {
  service: FieldGroupDataService;
  adapter: ReturnType<typeof createMockAdapter>;
  registry: ReturnType<typeof createMockComponentRegistry>;
  relationship: ReturnType<typeof createMockRelationshipService>;
};

function createCtx(
  adapterOverrides: Record<string, unknown> = {}
): ComponentDataTestCtx {
  const adapter = createMockAdapter(adapterOverrides);
  const registry = createMockComponentRegistry();
  const relationship = createMockRelationshipService();
  const logger = createSilentLogger();

  const service = new FieldGroupDataService(
    adapter as unknown as ConstructorParameters<
      typeof FieldGroupDataService
    >[0],
    logger,
    registry as unknown as ConstructorParameters<
      typeof FieldGroupDataService
    >[2],
    relationship as unknown as ConstructorParameters<
      typeof FieldGroupDataService
    >[3]
  );

  return { service, adapter, registry, relationship };
}

type WhereCondition = { column: string; value?: unknown };

/**
 * A select that answers each table's stored rows to a read of the instances under the entry's own
 * table, and nothing to a read beneath them: none of these field groups holds another, so a row
 * names the entry as its parent and never an instance.
 */
function storedUnderEntry(
  rowsOf: (table: string) => Record<string, unknown>[]
): (
  table: string,
  options?: { where?: { and?: WhereCondition[] } }
) => Promise<Record<string, unknown>[]> {
  return (table, options) =>
    Promise.resolve(
      options?.where?.and?.some(
        condition =>
          condition.column === "_parent_table" && condition.value === "dc_pages"
      )
        ? rowsOf(table)
        : []
    );
}

describe("FieldGroupDataService", () => {
  let ctx: ComponentDataTestCtx;

  beforeEach(() => {
    ctx = createCtx();
    ctx.registry.registerComponent("seo", seoComponentMeta());
    ctx.registry.registerComponent("feature", featureComponentMeta());
    ctx.registry.registerComponent("hero", heroComponentMeta());
    ctx.registry.registerComponent("cta", ctaComponentMeta());
  });

  describe("getComponentTableName", () => {
    it("returns the registry's physical name for a non-derived table", async () => {
      // A row written before names resolved canonically points at a table the
      // slug does not reconstruct, so callers addressing its storage (filter
      // subqueries) must read the name from the registry.
      ctx.registry.registerComponent("legal", {
        slug: "legal",
        tableName: "legal_blocks",
      });

      await expect(ctx.service.getComponentTableName("legal")).resolves.toBe(
        "legal_blocks"
      );
    });

    it("returns null for an unknown component", async () => {
      await expect(
        ctx.service.getComponentTableName("ghost")
      ).resolves.toBeNull();
    });
  });

  describe("isComponentLocalized", () => {
    afterEach(() => _resetPerLanguageStorage());

    it("answers whether the component's translatable values are stored per language", async () => {
      // Not marked translatable, so its values are shared, unless the site keeps every
      // translatable value per language.
      await expect(ctx.service.isComponentLocalized("seo")).resolves.toBe(
        false
      );
      setPerLanguageStorage(true);
      await expect(ctx.service.isComponentLocalized("seo")).resolves.toBe(true);
    });
  });

  describe("saveComponentData (single component)", () => {
    it("inserts a new instance when none exists", async () => {
      ctx.adapter.select.mockResolvedValue([]); // no existing

      await ctx.service.saveComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [seoComponentField()],
        data: { seo: { metaTitle: "About Us" } },
      });

      expect(ctx.adapter.insert).toHaveBeenCalledTimes(1);
      const [tableName, row] = ctx.adapter.insert.mock.calls[0];
      expect(tableName).toBe("comp_seo");
      expect(row).toMatchObject({
        _parent_id: "entry-1",
        _parent_table: "dc_pages",
        _parent_field: "seo",
        _order: 0,
        _component_type: null,
        meta_title: "About Us",
      });
      expect(row.id).toBeDefined();
      expect(row.created_at).toBeDefined();
      expect(row.updated_at).toBeDefined();
    });

    it("does not name a virtual component field in the row it writes", async () => {
      // The component table has no column for a virtual field, so naming it
      // would fail the write. `metaTitle` is the control: it must still land.
      ctx.registry.registerComponent("seo", {
        ...seoComponentMeta(),
        fields: [
          ...seoComponentMeta().fields,
          { name: "previewLine", type: "text", virtual: true },
        ],
      });
      ctx.adapter.select.mockResolvedValue([]);

      await ctx.service.saveComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [seoComponentField()],
        data: { seo: { metaTitle: "About Us", previewLine: "Computed" } },
      });

      const [, row] = ctx.adapter.insert.mock.calls[0];
      expect(row.meta_title).toBe("About Us");
      expect(row).not.toHaveProperty("preview_line");
      expect(row).not.toHaveProperty("previewLine");
    });

    it("updates an existing instance in-place (preserves id)", async () => {
      ctx.adapter.select.mockResolvedValue([
        {
          id: "seo-instance-1",
          _parent_id: "entry-1",
          _parent_table: "dc_pages",
          _parent_field: "seo",
          _order: 0,
          _component_type: null,
          meta_title: "Old Title",
        },
      ]);

      await ctx.service.saveComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [seoComponentField()],
        data: { seo: { metaTitle: "New Title" } },
      });

      expect(ctx.adapter.insert).not.toHaveBeenCalled();
      expect(ctx.adapter.update).toHaveBeenCalledTimes(1);
      const [tableName, updateData] = ctx.adapter.update.mock.calls[0];
      expect(tableName).toBe("comp_seo");
      expect(updateData).toMatchObject({ meta_title: "New Title" });
      expect(updateData.updated_at).toBeDefined();
    });

    it("skips component fields not in the data", async () => {
      await ctx.service.saveComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [seoComponentField()],
        data: { title: "Hello" }, // no seo
      });

      expect(ctx.adapter.select).not.toHaveBeenCalled();
      expect(ctx.adapter.insert).not.toHaveBeenCalled();
      expect(ctx.adapter.update).not.toHaveBeenCalled();
    });

    it("deletes existing data when the field value is explicitly null", async () => {
      await ctx.service.saveComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [seoComponentField()],
        data: { seo: null },
      });

      expect(ctx.adapter.delete).toHaveBeenCalledTimes(1);
      const [tableName] = ctx.adapter.delete.mock.calls[0];
      expect(tableName).toBe("comp_seo");
    });

    it("skips non-component fields", async () => {
      await ctx.service.saveComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [{ name: "title", type: "text" }],
        data: { title: "Hello" },
      });

      expect(ctx.adapter.insert).not.toHaveBeenCalled();
    });
  });

  describe("saveComponentData (repeatable component)", () => {
    it("inserts all new instances with ascending _order", async () => {
      ctx.adapter.select.mockResolvedValue([]);

      await ctx.service.saveComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [repeatableComponentField()],
        data: {
          features: [
            { title: "First", description: "A" },
            { title: "Second", description: "B" },
            { title: "Third", description: "C" },
          ],
        },
      });

      expect(ctx.adapter.insert).toHaveBeenCalledTimes(3);
      const rows = ctx.adapter.insert.mock.calls.map(
        (c: unknown[]) => c[1] as Record<string, unknown>
      );
      expect(rows.map(r => r._order)).toEqual([0, 1, 2]);
      expect(rows.map(r => r._parent_field)).toEqual([
        "features",
        "features",
        "features",
      ]);
    });

    it("updates existing instances by id and preserves ids", async () => {
      ctx.adapter.select.mockResolvedValue([
        {
          id: "feat-a",
          _parent_id: "entry-1",
          _parent_table: "dc_pages",
          _parent_field: "features",
          _order: 0,
          _component_type: null,
          title: "Old A",
        },
        {
          id: "feat-b",
          _parent_id: "entry-1",
          _parent_table: "dc_pages",
          _parent_field: "features",
          _order: 1,
          _component_type: null,
          title: "Old B",
        },
      ]);

      await ctx.service.saveComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [repeatableComponentField()],
        data: {
          features: [
            { id: "feat-a", title: "New A" },
            { id: "feat-b", title: "New B" },
          ],
        },
      });

      expect(ctx.adapter.update).toHaveBeenCalledTimes(2);
      expect(ctx.adapter.insert).not.toHaveBeenCalled();
      expect(ctx.adapter.delete).not.toHaveBeenCalled();
    });

    it("deletes existing instances that are not present in incoming data", async () => {
      const stored = [
        {
          id: "feat-a",
          _parent_id: "entry-1",
          _parent_table: "dc_pages",
          _parent_field: "features",
          _order: 0,
          title: "A",
        },
        {
          id: "feat-b",
          _parent_id: "entry-1",
          _parent_table: "dc_pages",
          _parent_field: "features",
          _order: 1,
          title: "B",
        },
      ];
      ctx.adapter.select.mockImplementation(storedUnderEntry(() => stored));

      await ctx.service.saveComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [repeatableComponentField()],
        data: {
          features: [{ id: "feat-a", title: "A" }],
        },
      });

      expect(ctx.adapter.delete).toHaveBeenCalledTimes(1);
    });

    it("handles mixed create/update/delete correctly", async () => {
      ctx.adapter.select.mockImplementation(
        storedUnderEntry(() => [
          { id: "feat-a", _parent_id: "entry-1", _order: 0, title: "A" },
          { id: "feat-b", _parent_id: "entry-1", _order: 1, title: "B" },
        ])
      );

      await ctx.service.saveComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [repeatableComponentField()],
        data: {
          features: [
            { id: "feat-a", title: "A updated" }, // update
            { title: "New feature" }, // create
          ],
        },
      });

      expect(ctx.adapter.update).toHaveBeenCalledTimes(1);
      expect(ctx.adapter.insert).toHaveBeenCalledTimes(1);
      expect(ctx.adapter.delete).toHaveBeenCalledTimes(1);
    });

    it("warns and returns when data is not an array", async () => {
      await ctx.service.saveComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [repeatableComponentField()],
        data: { features: "not-an-array" },
      });

      expect(ctx.adapter.insert).not.toHaveBeenCalled();
      expect(ctx.adapter.update).not.toHaveBeenCalled();
    });
  });

  describe("saveComponentData (multi-component)", () => {
    it("inserts instances into the correct table based on _componentType", async () => {
      ctx.adapter.select.mockResolvedValue([]);

      await ctx.service.saveComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [multiComponentField()],
        data: {
          layout: [
            { _componentType: "hero", heading: "Welcome" },
            { _componentType: "cta", label: "Buy" },
          ],
        },
      });

      expect(ctx.adapter.insert).toHaveBeenCalledTimes(2);
      const rows = ctx.adapter.insert.mock.calls.map((c: unknown[]) => ({
        table: c[0],
        row: c[1] as Record<string, unknown>,
      }));
      expect(rows[0].table).toBe("comp_hero");
      expect(rows[0].row._component_type).toBe("hero");
      expect(rows[0].row._order).toBe(0);
      expect(rows[1].table).toBe("comp_cta");
      expect(rows[1].row._component_type).toBe("cta");
      expect(rows[1].row._order).toBe(1);
    });

    it("skips instances with invalid _componentType (not in allowed components)", async () => {
      ctx.adapter.select.mockResolvedValue([]);

      await ctx.service.saveComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [multiComponentField()],
        data: {
          layout: [
            { _componentType: "invalid-slug", heading: "X" },
            { _componentType: "hero", heading: "Valid" },
          ],
        },
      });

      expect(ctx.adapter.insert).toHaveBeenCalledTimes(1);
      expect(ctx.adapter.insert.mock.calls[0][0]).toBe("comp_hero");
    });

    it("skips instances missing _componentType", async () => {
      ctx.adapter.select.mockResolvedValue([]);

      await ctx.service.saveComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [multiComponentField()],
        data: {
          layout: [{ heading: "Missing type" }],
        },
      });

      expect(ctx.adapter.insert).not.toHaveBeenCalled();
    });

    it("deletes removed instances across all component tables", async () => {
      // Existing in comp_hero
      ctx.adapter.select.mockImplementation(
        storedUnderEntry(table => {
          if (table === "comp_hero") {
            return [
              {
                id: "hero-1",
                _parent_id: "entry-1",
                _order: 0,
                _component_type: "hero",
                heading: "Old",
              },
            ];
          }
          if (table === "comp_cta") {
            return [
              {
                id: "cta-1",
                _parent_id: "entry-1",
                _order: 1,
                _component_type: "cta",
                label: "Old",
              },
            ];
          }
          return [];
        })
      );

      await ctx.service.saveComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [multiComponentField()],
        data: {
          layout: [{ id: "hero-1", _componentType: "hero", heading: "New" }],
        },
      });

      // hero-1 should be updated, cta-1 should be deleted
      expect(ctx.adapter.update).toHaveBeenCalledTimes(1);
      expect(ctx.adapter.delete).toHaveBeenCalledTimes(1);
      expect(ctx.adapter.delete.mock.calls[0][0]).toBe("comp_cta");
    });
  });

  describe("saveComponentDataInTransaction", () => {
    it("uses the transaction context instead of the adapter", async () => {
      const tx = createMockTxContext({
        select: vi.fn().mockResolvedValue([]),
      });

      await ctx.service.saveComponentDataInTransaction(
        tx as unknown as Parameters<
          typeof ctx.service.saveComponentDataInTransaction
        >[0],
        {
          parentId: "entry-1",
          parentTable: "dc_pages",
          access: TRUSTED,
          fields: [seoComponentField()],
          data: { seo: { metaTitle: "About" } },
        }
      );

      expect(tx.insert).toHaveBeenCalledTimes(1);
      expect(ctx.adapter.insert).not.toHaveBeenCalled();
    });

    // A field group's table this running instance has not registered: the
    // instances already stored cannot be read, so the save cannot tell an
    // update from a create. Taking it for a create wrote a second instance
    // beside the one it never saw.
    describe("when the instance table is not registered", () => {
      const txSave = (
        tx: ReturnType<typeof createMockTxContext>,
        fields: unknown[],
        data: Record<string, unknown>,
        validateOnly = false
      ) => {
        const params = {
          parentId: "entry-1",
          parentTable: "dc_pages",
          access: TRUSTED,
          fields,
          data,
        } as unknown as Parameters<
          typeof ctx.service.saveComponentDataInTransaction
        >[1];
        const handle = tx as unknown as Parameters<
          typeof ctx.service.saveComponentDataInTransaction
        >[0];
        return (
          validateOnly
            ? ctx.service.validateComponentDataInTransaction(handle, params)
            : ctx.service.saveComponentDataInTransaction(handle, params)
        ).then(
          () => undefined,
          (error: unknown) => error
        );
      };

      it.each([
        [
          "a single instance",
          [seoComponentField()],
          { seo: { metaTitle: "About" } },
        ],
        [
          "repeatable instances",
          [repeatableComponentField()],
          { features: [{ title: "One" }] },
        ],
        [
          "multi-component instances",
          [multiComponentField()],
          { layout: [{ _componentType: "hero", heading: "Welcome" }] },
        ],
      ])("refuses %s and writes nothing", async (_shape, fields, data) => {
        const tx = createMockTxContext({
          select: vi
            .fn()
            .mockImplementation((table: string) =>
              Promise.reject(tableNotRegisteredError(table))
            ),
        });
        const error = await txSave(tx, fields, data);
        expect(missingSchemaObject(error)?.object).toBe("unregistered");
        expect(tx.insert).not.toHaveBeenCalled();
        expect(tx.update).not.toHaveBeenCalled();
        expect(tx.delete).not.toHaveBeenCalled();
      });

      it("refuses a validation-only pass for the same reason", async () => {
        const tx = createMockTxContext({
          select: vi
            .fn()
            .mockRejectedValue(tableNotRegisteredError("comp_seo")),
        });
        const error = await txSave(
          tx,
          [seoComponentField()],
          { seo: { metaTitle: "About" } },
          true
        );
        expect(missingSchemaObject(error)?.object).toBe("unregistered");
      });

      it("still treats any other failed read of the instances as none stored", async () => {
        const tx = createMockTxContext({
          select: vi.fn().mockRejectedValue(new Error("connection reset")),
        });
        await expect(
          txSave(tx, [seoComponentField()], { seo: { metaTitle: "About" } })
        ).resolves.toBeUndefined();
        expect(tx.insert).toHaveBeenCalledTimes(1);
      });
    });

    // A save on the caller's transaction that meets a table the storage migration moved holds the
    // transaction's connection: on a pool of one, a read on another connection waits for it for
    // ever. The registry's own listing never answers here, so a save that followed the move before
    // refusing would never settle.
    describe("when the storage migration moved its table", () => {
      beforeEach(() => {
        Object.assign(ctx.adapter, {
          dialect: "sqlite",
          afterRollback: vi.fn(),
        });
      });

      it.each([
        [
          "a single instance",
          [seoComponentField()],
          { seo: { metaTitle: "About" } },
        ],
        [
          "repeatable instances",
          [repeatableComponentField()],
          { features: [{ title: "One" }] },
        ],
        [
          "multi-component instances",
          [multiComponentField()],
          { layout: [{ _componentType: "hero", heading: "Welcome" }] },
        ],
      ])(
        "refuses %s to be retried, reading nothing more while it holds the transaction",
        async (_shape, fields, data) => {
          ctx.registry.getAllComponents = vi.fn(
            () => new Promise<never>(() => {})
          );
          catalogHolds("fg_moved");
          const tx = createMockTxContext({
            insert: vi
              .fn()
              .mockRejectedValue(new Error("no such table: comp_moved")),
          });

          const error = await ctx.service
            .saveComponentDataInTransaction(
              tx as unknown as Parameters<
                typeof ctx.service.saveComponentDataInTransaction
              >[0],
              {
                parentId: "entry-1",
                parentTable: "dc_pages",
                access: TRUSTED,
                fields,
                data,
              } as unknown as Parameters<
                typeof ctx.service.saveComponentDataInTransaction
              >[1]
            )
            .then(
              () => undefined,
              (caught: unknown) => caught
            );

          expect(
            (error as { publicData?: unknown } | undefined)?.publicData
          ).toMatchObject({ errors: [{ code: "FIELD_GROUP_STORAGE_MOVING" }] });
          // The names are followed once the transaction has rolled back, and not before.
          expect(ctx.adapter.afterRollback).toHaveBeenCalledTimes(1);
          expect(ctx.registry.getAllComponents).not.toHaveBeenCalled();
        }
      );

      it("keeps the save's own error when no migration has made its table yet", async () => {
        catalogHolds();
        const tx = createMockTxContext({
          insert: vi
            .fn()
            .mockRejectedValue(new Error("no such table: comp_moved")),
        });

        const error = await ctx.service
          .saveComponentDataInTransaction(
            tx as unknown as Parameters<
              typeof ctx.service.saveComponentDataInTransaction
            >[0],
            {
              parentId: "entry-1",
              parentTable: "dc_pages",
              access: TRUSTED,
              fields: [seoComponentField()],
              data: { seo: { metaTitle: "About" } },
            } as unknown as Parameters<
              typeof ctx.service.saveComponentDataInTransaction
            >[1]
          )
          .then(
            () => undefined,
            (caught: unknown) => caught
          );

        expect(error).toBeInstanceOf(Error);
        expect(JSON.stringify(error)).not.toContain(
          "FIELD_GROUP_STORAGE_MOVING"
        );
      });
    });
  });

  describe("a virtual field-group field", () => {
    // Stores nothing: its value is computed on read, so a payload carrying it
    // must not become instance rows. `seo` beside it is the control — the same
    // call must still write that one, so the absence is the rule and not a
    // save that wrote nothing at all.
    const virtualHero = { ...seoComponentField(), name: "hero", virtual: true };

    it("is not written by a pooled save", async () => {
      ctx.adapter.select.mockResolvedValue([]);

      await ctx.service.saveComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [seoComponentField(), virtualHero],
        data: {
          seo: { metaTitle: "About" },
          hero: { metaTitle: "Computed" },
        },
      });

      const written = ctx.adapter.insert.mock.calls.map(
        ([, row]) => (row as Record<string, unknown>)._parent_field
      );
      expect(written).toEqual(["seo"]);
    });

    it("is not written by a save inside a transaction", async () => {
      const tx = createMockTxContext({
        select: vi.fn().mockResolvedValue([]),
      });

      await ctx.service.saveComponentDataInTransaction(
        tx as unknown as Parameters<
          typeof ctx.service.saveComponentDataInTransaction
        >[0],
        {
          parentId: "entry-1",
          parentTable: "dc_pages",
          access: TRUSTED,
          fields: [seoComponentField(), virtualHero],
          data: {
            seo: { metaTitle: "About" },
            hero: { metaTitle: "Computed" },
          },
        }
      );

      const written = tx.insert.mock.calls.map(
        ([, row]) => (row as Record<string, unknown>)._parent_field
      );
      expect(written).toEqual(["seo"]);
    });
  });

  describe("deleteComponentData", () => {
    it("deletes all component instances for a parent across all component fields", async () => {
      await ctx.service.deleteComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        fields: [seoComponentField(), repeatableComponentField()],
      });

      expect(ctx.adapter.delete).toHaveBeenCalledTimes(2);
      const tables = ctx.adapter.delete.mock.calls.map((c: unknown[]) => c[0]);
      expect(tables).toContain("comp_seo");
      expect(tables).toContain("comp_feature");
    });

    it("deletes from all allowed tables for multi-component fields", async () => {
      await ctx.service.deleteComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        fields: [multiComponentField()],
      });

      expect(ctx.adapter.delete).toHaveBeenCalledTimes(2);
      const tables = ctx.adapter.delete.mock.calls.map((c: unknown[]) => c[0]);
      expect(tables).toContain("comp_hero");
      expect(tables).toContain("comp_cta");
    });

    it("ignores errors from missing component tables", async () => {
      ctx.adapter.delete.mockRejectedValueOnce(new Error("table missing"));

      await expect(
        ctx.service.deleteComponentData({
          parentId: "entry-1",
          parentTable: "dc_pages",
          fields: [seoComponentField()],
        })
      ).resolves.toBeUndefined();
    });

    it("skips non-component fields", async () => {
      await ctx.service.deleteComponentData({
        parentId: "entry-1",
        parentTable: "dc_pages",
        fields: [{ name: "title", type: "text" }],
      });

      expect(ctx.adapter.delete).not.toHaveBeenCalled();
    });
  });

  describe("deleteComponentDataInTransaction", () => {
    it("uses the transaction context instead of the adapter", async () => {
      const tx = createMockTxContext();

      await ctx.service.deleteComponentDataInTransaction(
        tx as unknown as Parameters<
          typeof ctx.service.deleteComponentDataInTransaction
        >[0],
        {
          parentId: "entry-1",
          parentTable: "dc_pages",
          fields: [seoComponentField()],
        }
      );

      expect(tx.delete).toHaveBeenCalledTimes(1);
      expect(ctx.adapter.delete).not.toHaveBeenCalled();

      // The component is resolved on the TRANSACTION's connection, not the
      // pool's. On a single-connection pool the delete transaction already
      // holds the only connection, so a pooled registry read here waits on
      // itself and the delete hangs. Asserted on the handle rather than on
      // "some second argument", because the pool's handle would satisfy that
      // and is exactly the value that deadlocks.
      expect(ctx.registry.getComponent).toHaveBeenCalledWith(
        "seo",
        TX_DRIZZLE_HANDLE
      );
    });
  });

  describe("populateComponentData (single entry)", () => {
    it("populates a single (non-repeatable) component field as an object", async () => {
      ctx.adapter.select.mockResolvedValue([
        {
          id: "seo-1",
          _parent_id: "entry-1",
          _parent_table: "dc_pages",
          _parent_field: "seo",
          _order: 0,
          _component_type: null,
          meta_title: "Hello",
          meta_description: "World",
          created_at: "2026-01-01",
          updated_at: "2026-01-01",
        },
      ]);

      const result = await ctx.service.populateComponentData({
        entry: { id: "entry-1", title: "Page" },
        parentTable: "dc_pages",
        fields: [seoComponentField()],
      });

      expect(result.seo).toMatchObject({
        id: "seo-1",
        metaTitle: "Hello",
        metaDescription: "World",
      });
      // Internal columns should be stripped
      expect(result.seo).not.toHaveProperty("_parent_id");
      expect(result.seo).not.toHaveProperty("_parent_table");
      expect(result.seo).not.toHaveProperty("_parent_field");
      expect(result.seo).not.toHaveProperty("_order");
    });

    it("returns null for single component field when no instance exists", async () => {
      ctx.adapter.select.mockResolvedValue([]);

      const result = await ctx.service.populateComponentData({
        entry: { id: "entry-1" },
        parentTable: "dc_pages",
        fields: [seoComponentField()],
      });

      expect(result.seo).toBeNull();
    });

    it("populates a repeatable component field as an array ordered by _order", async () => {
      ctx.adapter.select.mockResolvedValue([
        {
          id: "f1",
          _parent_id: "entry-1",
          _order: 0,
          title: "First",
        },
        {
          id: "f2",
          _parent_id: "entry-1",
          _order: 1,
          title: "Second",
        },
      ]);

      const result = await ctx.service.populateComponentData({
        entry: { id: "entry-1" },
        parentTable: "dc_pages",
        fields: [repeatableComponentField()],
      });

      expect(Array.isArray(result.features)).toBe(true);
      expect(result.features).toHaveLength(2);
      expect(
        (result.features as Array<{ id: string; title: string }>)[0]
      ).toMatchObject({
        id: "f1",
        title: "First",
      });
    });

    it("returns empty array for repeatable field when no instances exist", async () => {
      ctx.adapter.select.mockResolvedValue([]);

      const result = await ctx.service.populateComponentData({
        entry: { id: "entry-1" },
        parentTable: "dc_pages",
        fields: [repeatableComponentField()],
      });

      expect(result.features).toEqual([]);
    });

    it("populates multi-component field with _componentType discriminator", async () => {
      ctx.adapter.select.mockImplementation(async (table: string) => {
        if (table === "comp_hero") {
          return [
            {
              id: "hero-1",
              _parent_id: "entry-1",
              _order: 0,
              _component_type: "hero",
              heading: "Hi",
            },
          ];
        }
        if (table === "comp_cta") {
          return [
            {
              id: "cta-1",
              _parent_id: "entry-1",
              _order: 1,
              _component_type: "cta",
              label: "Click",
            },
          ];
        }
        return [];
      });

      const result = await ctx.service.populateComponentData({
        entry: { id: "entry-1" },
        parentTable: "dc_pages",
        fields: [multiComponentField()],
      });

      expect(Array.isArray(result.layout)).toBe(true);
      expect(result.layout).toHaveLength(2);
      const layout = result.layout as Array<{ _componentType: string }>;
      expect(layout[0]._componentType).toBe("hero");
      expect(layout[1]._componentType).toBe("cta");
    });

    it("sorts multi-component results by _order across tables", async () => {
      ctx.adapter.select.mockImplementation(async (table: string) => {
        if (table === "comp_hero") {
          return [
            {
              id: "hero-1",
              _parent_id: "entry-1",
              _order: 2,
              _component_type: "hero",
              heading: "Third",
            },
          ];
        }
        if (table === "comp_cta") {
          return [
            {
              id: "cta-1",
              _parent_id: "entry-1",
              _order: 0,
              _component_type: "cta",
              label: "First",
            },
            {
              id: "cta-2",
              _parent_id: "entry-1",
              _order: 1,
              _component_type: "cta",
              label: "Second",
            },
          ];
        }
        return [];
      });

      const result = await ctx.service.populateComponentData({
        entry: { id: "entry-1" },
        parentTable: "dc_pages",
        fields: [multiComponentField()],
      });

      const layout = result.layout as Array<{ id: string }>;
      expect(layout.map(l => l.id)).toEqual(["cta-1", "cta-2", "hero-1"]);
    });

    it("returns entry unchanged when entry.id is missing", async () => {
      const entry = { title: "No id" };
      const result = await ctx.service.populateComponentData({
        entry,
        parentTable: "dc_pages",
        fields: [seoComponentField()],
      });

      expect(result).toBe(entry);
      expect(ctx.adapter.select).not.toHaveBeenCalled();
    });

    it("returns default value on populate failure", async () => {
      ctx.adapter.select.mockRejectedValue(new Error("table missing"));

      const result = await ctx.service.populateComponentData({
        entry: { id: "entry-1" },
        parentTable: "dc_pages",
        fields: [seoComponentField()],
      });

      // Single field default = null
      expect(result.seo).toBeNull();
    });

    it("returns empty array default on repeatable populate failure", async () => {
      ctx.adapter.select.mockRejectedValue(new Error("table missing"));

      const result = await ctx.service.populateComponentData({
        entry: { id: "entry-1" },
        parentTable: "dc_pages",
        fields: [repeatableComponentField()],
      });

      expect(result.features).toEqual([]);
    });

    it("respects select whitelist and skips non-selected fields", async () => {
      ctx.adapter.select.mockResolvedValue([]);

      await ctx.service.populateComponentData({
        entry: { id: "entry-1" },
        parentTable: "dc_pages",
        fields: [seoComponentField(), repeatableComponentField()],
        select: { seo: true }, // only seo, skip features
      });

      // Only seo table queried
      const tables = ctx.adapter.select.mock.calls.map((c: unknown[]) => c[0]);
      expect(tables).toContain("comp_seo");
      expect(tables).not.toContain("comp_feature");
    });

    it("populates all fields when select is not provided", async () => {
      ctx.adapter.select.mockResolvedValue([]);

      await ctx.service.populateComponentData({
        entry: { id: "entry-1" },
        parentTable: "dc_pages",
        fields: [seoComponentField(), repeatableComponentField()],
      });

      const tables = ctx.adapter.select.mock.calls.map((c: unknown[]) => c[0]);
      expect(tables).toContain("comp_seo");
      expect(tables).toContain("comp_feature");
    });

    it("parses JSON-type field values during deserialization", async () => {
      ctx.registry.registerComponent("seo", {
        ...seoComponentMeta(),
        fields: [
          { name: "metaTitle", type: "text" },
          { name: "keywords", type: "json" },
        ],
      });

      ctx.adapter.select.mockResolvedValue([
        {
          id: "seo-1",
          _parent_id: "entry-1",
          _order: 0,
          meta_title: "Hello",
          keywords: '["tag1","tag2"]',
        },
      ]);

      const result = await ctx.service.populateComponentData({
        entry: { id: "entry-1" },
        parentTable: "dc_pages",
        fields: [seoComponentField()],
      });

      expect((result.seo as Record<string, unknown>).keywords).toEqual([
        "tag1",
        "tag2",
      ]);
    });

    it("calls relationshipService.expandRelationships when service is available", async () => {
      ctx.adapter.select.mockResolvedValue([
        { id: "seo-1", _parent_id: "entry-1", _order: 0, meta_title: "X" },
      ]);

      await ctx.service.populateComponentData({
        entry: { id: "entry-1" },
        parentTable: "dc_pages",
        fields: [seoComponentField()],
        depth: 2,
      });

      expect(ctx.relationship.expandRelationships).toHaveBeenCalled();
    });

    it("carries the caller down to the related row's own field rules", async () => {
      // A component's relationship fields copy whole rows out of the TARGET
      // collection. Neither the parent entity's field registry nor the
      // component's describes that collection's fields, so without the caller
      // reaching the expansion a field the target protects is returned inside
      // the populated component to anyone who reads the parent.
      ctx.adapter.select.mockResolvedValue([
        { id: "seo-1", _parent_id: "entry-1", _order: 0, meta_title: "X" },
      ]);

      await ctx.service.populateComponentData({
        entry: { id: "entry-1" },
        parentTable: "dc_pages",
        fields: [seoComponentField()],
        depth: 2,
        access: {
          enforceFieldAccess: true,
          user: { id: "u1", roles: ["editor"] },
        },
      });

      const options = ctx.relationship.expandRelationships.mock.calls[0][3];
      expect(options.enforceFieldAccess).toBe(true);
      expect(options.user).toMatchObject({ id: "u1" });
    });

    it("leaves enforcement off for a caller that supplies no access context", async () => {
      // Write-side callers assembling a payload pass no caller. Enforcing for
      // them would judge everyone anonymous and strip protected related fields
      // from a response returned to the very user who just wrote it.
      ctx.adapter.select.mockResolvedValue([
        { id: "seo-1", _parent_id: "entry-1", _order: 0, meta_title: "X" },
      ]);

      await ctx.service.populateComponentData({
        entry: { id: "entry-1" },
        parentTable: "dc_pages",
        fields: [seoComponentField()],
        depth: 2,
      });

      const options = ctx.relationship.expandRelationships.mock.calls[0][3];
      expect(options.enforceFieldAccess).toBeFalsy();
    });

    it("skips relationship expansion when depth is 0", async () => {
      ctx.adapter.select.mockResolvedValue([
        { id: "seo-1", _parent_id: "entry-1", _order: 0, meta_title: "X" },
      ]);

      await ctx.service.populateComponentData({
        entry: { id: "entry-1" },
        parentTable: "dc_pages",
        fields: [seoComponentField()],
        depth: 0,
      });

      expect(ctx.relationship.expandRelationships).not.toHaveBeenCalled();
    });
  });

  // A caller judging documents by what they hold (a publish) reads strictly:
  // a field it failed to read must not stand in as an empty one, which an
  // optional field or a permissive validator would then accept.
  describe("a read on a write's transaction meeting a table the storage migration moved", () => {
    const read = () => {
      Object.assign(ctx.adapter, { dialect: "sqlite", afterRollback: vi.fn() });
      ctx.adapter.select.mockRejectedValue(
        new Error("no such table: comp_seo")
      );
      return ctx.service.populateComponentDataByLanguage({
        entry: { id: "entry-1" },
        parentTable: "dc_pages",
        fields: [seoComponentField()] as never,
        executor: TX_DRIZZLE_HANDLE,
        strict: true,
        depth: 0,
        languages: [{}],
      });
    };

    it("refuses the write to be retried, following the table after the rollback", async () => {
      catalogHolds("fg_seo");
      await expect(read()).rejects.toMatchObject({
        publicData: { errors: [{ code: "FIELD_GROUP_STORAGE_MOVING" }] },
      });
      expect(ctx.adapter.afterRollback).toHaveBeenCalledTimes(1);
    });

    it("reads the group as empty when no migration has made its table yet", async () => {
      catalogHolds();
      await expect(read()).resolves.toMatchObject([{ seo: null }]);
    });
  });

  describe("a delete on a transaction meeting a table that is missing", () => {
    const remove = () => {
      Object.assign(ctx.adapter, { dialect: "sqlite", afterRollback: vi.fn() });
      return ctx.service.deleteComponentDataInTransaction(
        createMockTxContext({
          select: vi
            .fn()
            .mockRejectedValue(new Error("no such table: comp_seo")),
        }) as never,
        {
          parentId: "entry-1",
          parentTable: "dc_pages",
          fields: [seoComponentField()] as never,
        }
      );
    };

    it("is refused when the migration moved it, rather than leaving its rows behind", async () => {
      catalogHolds("fg_seo");
      await expect(remove()).rejects.toMatchObject({
        publicData: { errors: [{ code: "FIELD_GROUP_STORAGE_MOVING" }] },
      });
    });

    it("has nothing to delete when no migration has made it yet", async () => {
      catalogHolds();
      await expect(remove()).resolves.toBeUndefined();
    });
  });

  describe("populateComponentDataMany (batch), strict", () => {
    const strictRead = (fields: Record<string, unknown>[]) =>
      ctx.service.populateComponentDataMany({
        entries: [{ id: "entry-1" }, { id: "entry-2" }],
        parentTable: "dc_pages",
        fields: fields as never,
        strict: true,
      });

    it("refuses a component field whose instances could not be read", async () => {
      ctx.adapter.select.mockRejectedValue(new Error("connection reset"));

      await expect(strictRead([seoComponentField()])).rejects.toThrow(
        "connection reset"
      );
    });

    it("refuses a zone whose instances could not be read", async () => {
      ctx.adapter.select.mockRejectedValue(new Error("connection reset"));

      await expect(strictRead([multiComponentField()])).rejects.toThrow(
        "connection reset"
      );
    });

    it("refuses a zone whose component cannot be looked up, even when the error names a missing relation", async () => {
      // Every lookup fails: a registry that moved is looked up once more under the name it holds
      // now, so only a lookup that still fails then is the failure this refuses.
      ctx.registry.getComponent.mockRejectedValue(
        new Error('relation "dynamic_components" does not exist')
      );

      await expect(strictRead([multiComponentField()])).rejects.toThrow(
        "dynamic_components"
      );
    });

    it("reads a zone whose component table is not there yet as holding nothing", async () => {
      ctx.adapter.select.mockRejectedValue(
        new Error("no such table: comp_hero")
      );

      const result = await strictRead([multiComponentField()]);

      expect(result.map(entry => entry.layout)).toEqual([[], []]);
    });
  });

  describe("populateComponentDataMany (batch)", () => {
    it("populates multiple entries with one query per component field (N+1 prevention)", async () => {
      ctx.adapter.select.mockResolvedValue([
        {
          id: "seo-1",
          _parent_id: "entry-1",
          _order: 0,
          meta_title: "One",
        },
        {
          id: "seo-2",
          _parent_id: "entry-2",
          _order: 0,
          meta_title: "Two",
        },
      ]);

      const result = await ctx.service.populateComponentDataMany({
        entries: [
          { id: "entry-1", title: "Page 1" },
          { id: "entry-2", title: "Page 2" },
        ],
        parentTable: "dc_pages",
        fields: [seoComponentField()],
      });

      // One query for all entries (N+1 prevention)
      expect(ctx.adapter.select).toHaveBeenCalledTimes(1);
      expect(result).toHaveLength(2);
      expect((result[0].seo as Record<string, unknown>).metaTitle).toBe("One");
      expect((result[1].seo as Record<string, unknown>).metaTitle).toBe("Two");
    });

    it("returns entries unchanged when the entries array is empty", async () => {
      const result = await ctx.service.populateComponentDataMany({
        entries: [],
        parentTable: "dc_pages",
        fields: [seoComponentField()],
      });

      expect(result).toEqual([]);
      expect(ctx.adapter.select).not.toHaveBeenCalled();
    });

    // A field group placed directly in another is read a level down, after the outer instances.
    it("defaults a field whose nested level could not be read, as a one-entry read does", async () => {
      ctx.registry.registerComponent("seo", {
        ...seoComponentMeta(),
        fields: [
          { name: "metaTitle", type: "text" },
          { name: "badge", type: "component", component: "badge" },
        ],
      });
      ctx.adapter.select.mockResolvedValue([
        { id: "seo-1", _parent_id: "entry-1", _order: 0, meta_title: "One" },
      ]);
      // The outer instances read; the lookup a level down then fails.
      const lookUp = ctx.registry.getComponent.getMockImplementation();
      ctx.registry.getComponent
        .mockImplementationOnce(lookUp)
        .mockRejectedValueOnce(new Error("lookup failed"));

      const result = await ctx.service.populateComponentDataMany({
        entries: [{ id: "entry-1", title: "Page 1" }],
        parentTable: "dc_pages",
        fields: [seoComponentField()],
      });

      expect(result[0].seo).toBeNull();
    });

    it("applies default values to entries without matching component data", async () => {
      ctx.adapter.select.mockResolvedValue([
        { id: "seo-1", _parent_id: "entry-1", _order: 0, meta_title: "One" },
      ]);

      const result = await ctx.service.populateComponentDataMany({
        entries: [
          { id: "entry-1", title: "Page 1" },
          { id: "entry-2", title: "Page 2" }, // no data
        ],
        parentTable: "dc_pages",
        fields: [seoComponentField()],
      });

      expect(result[0].seo).toBeDefined();
      expect(result[1].seo).toBeNull(); // default for single mode
    });

    it("groups repeatable component data by parent id", async () => {
      ctx.adapter.select.mockResolvedValue([
        { id: "f1", _parent_id: "entry-1", _order: 0, title: "1a" },
        { id: "f2", _parent_id: "entry-1", _order: 1, title: "1b" },
        { id: "f3", _parent_id: "entry-2", _order: 0, title: "2a" },
      ]);

      const result = await ctx.service.populateComponentDataMany({
        entries: [{ id: "entry-1" }, { id: "entry-2" }],
        parentTable: "dc_pages",
        fields: [repeatableComponentField()],
      });

      expect((result[0].features as unknown[]).length).toBe(2);
      expect((result[1].features as unknown[]).length).toBe(1);
    });

    it("respects select whitelist in batch mode", async () => {
      ctx.adapter.select.mockResolvedValue([]);

      await ctx.service.populateComponentDataMany({
        entries: [{ id: "entry-1" }],
        parentTable: "dc_pages",
        fields: [seoComponentField(), repeatableComponentField()],
        select: { seo: true },
      });

      const tables = ctx.adapter.select.mock.calls.map((c: unknown[]) => c[0]);
      expect(tables).toContain("comp_seo");
      expect(tables).not.toContain("comp_feature");
    });

    it("filters out entries without ids before batch query", async () => {
      ctx.adapter.select.mockResolvedValue([]);

      await ctx.service.populateComponentDataMany({
        entries: [{ title: "No id" }, { id: "entry-1" }],
        parentTable: "dc_pages",
        fields: [seoComponentField()],
      });

      // Only one id passed to query
      const args = ctx.adapter.select.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      const where = args.where as Record<string, unknown>;
      const andArr = where.and as Array<Record<string, unknown>>;
      const inCond = andArr.find(c => c.op === "IN");
      expect(inCond?.value).toEqual(["entry-1"]);
    });
  });

  describe("component schema enforcement (validate, hash, redact)", () => {
    const accountField = () => ({
      name: "account",
      type: "component",
      component: "account",
    });

    it("hashes a password field inside a component instance before persisting", async () => {
      ctx.registry.registerComponent("account", {
        slug: "account",
        tableName: "comp_account",
        fields: [
          { name: "email", type: "text" },
          { name: "secret", type: "password" },
        ],
      });
      ctx.adapter.select.mockResolvedValue([]);

      await ctx.service.saveComponentData({
        parentId: "e1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [accountField()],
        data: { account: { email: "a@b.co", secret: "PlainText123" } },
      });

      expect(ctx.adapter.insert).toHaveBeenCalledTimes(1);
      const row = ctx.adapter.insert.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      // The plaintext must never reach the column; bcrypt hashes start "$2".
      expect(row.secret).not.toBe("PlainText123");
      expect(typeof row.secret).toBe("string");
      expect((row.secret as string).startsWith("$2")).toBe(true);
    });

    it("rejects a non-object component instance with a validation error (not a 500)", async () => {
      // A primitive would make the field validator's `field.name in data`
      // throw a TypeError, surfacing as a 500; guard it as a validation error.
      ctx.registry.registerComponent("account", {
        slug: "account",
        tableName: "comp_account",
        fields: [{ name: "email", type: "text" }],
      });
      ctx.adapter.select.mockResolvedValue([]);

      await expect(
        ctx.service.saveComponentData({
          parentId: "e1",
          parentTable: "dc_pages",
          access: TRUSTED,
          fields: [accountField()],
          data: { account: "oops" },
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      expect(ctx.adapter.insert).not.toHaveBeenCalled();
    });

    it("rejects a component instance that violates its schema (required field)", async () => {
      ctx.registry.registerComponent("account", {
        slug: "account",
        tableName: "comp_account",
        fields: [
          { name: "email", type: "text", required: true },
          { name: "label", type: "text" },
        ],
      });
      ctx.adapter.select.mockResolvedValue([]);

      // An instance holding a value without its required field: one holding nothing is none.
      await expect(
        ctx.service.saveComponentData({
          parentId: "e1",
          parentTable: "dc_pages",
          access: TRUSTED,
          fields: [accountField()],
          data: { account: { label: "L" } },
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      expect(ctx.adapter.insert).not.toHaveBeenCalled();
    });

    it("never returns a component password field on read", async () => {
      ctx.registry.registerComponent("account", {
        slug: "account",
        tableName: "comp_account",
        fields: [
          { name: "email", type: "text" },
          { name: "secret", type: "password" },
        ],
      });
      ctx.adapter.select.mockResolvedValue([
        {
          id: "a1",
          _parent_id: "e1",
          _order: 0,
          email: "a@b.co",
          secret: "$2b$12$storedhashstoredhashstored",
        },
      ]);

      const result = await ctx.service.populateComponentData({
        entry: { id: "e1" },
        parentTable: "dc_pages",
        fields: [accountField()],
      });

      expect(result.account).toMatchObject({ email: "a@b.co" });
      expect(result.account).not.toHaveProperty("secret");
    });

    it("keeps a stored component password when an update sends it empty", async () => {
      ctx.registry.registerComponent("account", {
        slug: "account",
        tableName: "comp_account",
        fields: [{ name: "secret", type: "password", required: true }],
      });
      ctx.adapter.select.mockResolvedValue([
        {
          id: "a1",
          _parent_id: "e1",
          _parent_table: "dc_pages",
          _parent_field: "account",
          _order: 0,
          secret: "$2b$12$existinghashexistinghash",
        },
      ]);

      await ctx.service.saveComponentData({
        parentId: "e1",
        parentTable: "dc_pages",
        access: TRUSTED,
        fields: [accountField()],
        data: { account: { secret: "" } },
      });

      // Update path: empty write-only password means "keep current", so no
      // REQUIRED error and the column is not overwritten.
      expect(ctx.adapter.update).toHaveBeenCalledTimes(1);
      const updateData = ctx.adapter.update.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(updateData).not.toHaveProperty("secret");
    });
  });

  describe("setRelationshipService", () => {
    it("allows late injection when not provided at construction", async () => {
      const registry = createMockComponentRegistry();
      registry.registerComponent("seo", seoComponentMeta());
      const adapter = createMockAdapter();
      adapter.select.mockResolvedValue([
        { id: "seo-1", _parent_id: "entry-1", _order: 0, meta_title: "X" },
      ]);

      const logger = createSilentLogger();
      const service = new FieldGroupDataService(
        adapter as unknown as ConstructorParameters<
          typeof FieldGroupDataService
        >[0],
        logger,
        registry as unknown as ConstructorParameters<
          typeof FieldGroupDataService
        >[2]
      );

      const lateRelationship = createMockRelationshipService();
      service.setRelationshipService(
        lateRelationship as unknown as Parameters<
          typeof service.setRelationshipService
        >[0]
      );

      await service.populateComponentData({
        entry: { id: "entry-1" },
        parentTable: "dc_pages",
        fields: [seoComponentField()],
        depth: 2,
      });

      expect(lateRelationship.expandRelationships).toHaveBeenCalled();
    });

    it("does not overwrite an existing relationship service", async () => {
      // ctx already has a relationship service
      const other = createMockRelationshipService();
      ctx.service.setRelationshipService(
        other as unknown as Parameters<
          typeof ctx.service.setRelationshipService
        >[0]
      );

      ctx.adapter.select.mockResolvedValue([
        { id: "seo-1", _parent_id: "entry-1", _order: 0, meta_title: "X" },
      ]);

      await ctx.service.populateComponentData({
        entry: { id: "entry-1" },
        parentTable: "dc_pages",
        fields: [seoComponentField()],
        depth: 2,
      });

      expect(ctx.relationship.expandRelationships).toHaveBeenCalled();
      expect(other.expandRelationships).not.toHaveBeenCalled();
    });
  });

  describe("field rules on a save made as a caller", () => {
    /** A checked caller, whose rules are judged; no rule here reads grants. */
    const CHECKED = {
      overrideAccess: false,
      user: { id: "u1" },
      grants: () => Promise.resolve({ permissions: [], roles: [] }),
    };

    afterEach(() => clearFieldFunctions());

    it("does not store a field its create rule denies from the field's default", async () => {
      ctx.registry.registerComponent("stamp", {
        slug: "stamp",
        tableName: "comp_stamp",
        fields: [
          { name: "title", type: "text" },
          { name: "stamped", type: "text", defaultValue: "from-default" },
        ],
      });
      registerFieldFunctions("fieldGroup", "stamp", [
        { name: "stamped", access: { create: () => false } },
      ]);
      ctx.adapter.select.mockResolvedValue([]);

      await ctx.service.saveComponentData({
        parentId: "e1",
        parentTable: "dc_pages",
        access: CHECKED,
        fields: [{ name: "stamp", type: "component", component: "stamp" }],
        data: { stamp: { title: "t" } },
      });

      const row = ctx.adapter.insert.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(row.title).toBe("t");
      expect(row.stamped ?? null).toBeNull();
    });

    it("does not show a create rule the id a new instance was sent with", async () => {
      // The id is the client's: a new instance is stored under one of its own.
      ctx.registry.registerComponent("gated", {
        slug: "gated",
        tableName: "comp_gated",
        fields: [
          { name: "title", type: "text" },
          { name: "code", type: "text" },
        ],
      });
      registerFieldFunctions("fieldGroup", "gated", [
        {
          name: "code",
          access: { create: ({ id }: { id?: string }) => id === "chosen" },
        },
      ]);
      ctx.adapter.select.mockResolvedValue([]);

      await ctx.service.saveComponentData({
        parentId: "e1",
        parentTable: "dc_pages",
        access: CHECKED,
        fields: [
          {
            name: "gated",
            type: "component",
            component: "gated",
            repeatable: true,
          },
        ],
        data: { gated: [{ id: "chosen", title: "t", code: "C" }] },
      });

      const row = ctx.adapter.insert.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(row.title).toBe("t");
      expect(row.id).not.toBe("chosen");
      expect(row.code ?? null).toBeNull();
    });

    it("keeps a denied child of a container column at its stored value", async () => {
      // `meta` is one JSON column, written whole: a denied child removed from
      // the update would be erased from the row.
      ctx.registry.registerComponent("boxed", {
        slug: "boxed",
        tableName: "comp_boxed",
        fields: [
          {
            name: "meta",
            type: "group",
            fields: [
              { name: "public", type: "text" },
              { name: "secret", type: "text" },
            ],
          },
        ],
      });
      registerFieldFunctions("fieldGroup", "boxed", [
        {
          name: "meta",
          type: "group",
          fields: [
            { name: "public", type: "text" },
            { name: "secret", type: "text", access: { update: () => false } },
          ],
        },
      ]);
      ctx.adapter.select.mockResolvedValue([
        {
          id: "b-1",
          _parent_id: "e1",
          _order: 0,
          meta: JSON.stringify({ public: "old", secret: "S" }),
        },
      ]);

      await ctx.service.saveComponentData({
        parentId: "e1",
        parentTable: "dc_pages",
        access: CHECKED,
        fields: [{ name: "boxed", type: "component", component: "boxed" }],
        data: { boxed: { meta: { public: "new", secret: "forged" } } },
      });

      const meta = (
        ctx.adapter.update.mock.calls[0][1] as Record<string, unknown>
      ).meta;
      expect(typeof meta === "string" ? JSON.parse(meta) : meta).toEqual({
        public: "new",
        secret: "S",
      });
    });

    it("judges a nested field group a container's default brings in", async () => {
      // `box` defaults to a value holding an `inner` instance, whose `secret`
      // no create may set: the default must not carry it past that rule.
      ctx.registry.registerComponent("innerg", {
        slug: "innerg",
        tableName: "comp_innerg",
        fields: [
          { name: "heading", type: "text" },
          { name: "secret", type: "text" },
        ],
      });
      registerFieldFunctions("fieldGroup", "innerg", [
        { name: "secret", access: { create: () => false } },
      ]);
      ctx.registry.registerComponent("outerg", {
        slug: "outerg",
        tableName: "comp_outerg",
        fields: [
          { name: "title", type: "text" },
          {
            name: "box",
            type: "group",
            defaultValue: { inner: { heading: "h", secret: "from-default" } },
            fields: [{ name: "inner", type: "component", component: "innerg" }],
          },
        ],
      });
      ctx.adapter.select.mockResolvedValue([]);

      await ctx.service.saveComponentData({
        parentId: "e1",
        parentTable: "dc_pages",
        access: CHECKED,
        fields: [{ name: "outer", type: "component", component: "outerg" }],
        data: { outer: { title: "t" } },
      });

      const box = (
        ctx.adapter.insert.mock.calls[0][1] as Record<string, unknown>
      ).box;
      const parsed = (typeof box === "string" ? JSON.parse(box) : box) as {
        inner?: Record<string, unknown>;
      };
      expect(parsed.inner?.heading).toBe("h");
      expect(parsed.inner).not.toHaveProperty("secret");
    });

    it("keeps a denied password in a container column as the stored hash", async () => {
      const storedHash =
        "$2b$12$storedhashstoredhashstoredhashstoredhashstoredhashstor";
      ctx.registry.registerComponent("pw", {
        slug: "pw",
        tableName: "comp_pw",
        fields: [
          {
            name: "meta",
            type: "group",
            fields: [
              { name: "label", type: "text" },
              { name: "pass", type: "password" },
            ],
          },
        ],
      });
      registerFieldFunctions("fieldGroup", "pw", [
        {
          name: "meta",
          type: "group",
          fields: [
            { name: "label", type: "text" },
            { name: "pass", type: "password", access: { update: () => false } },
          ],
        },
      ]);
      ctx.adapter.select.mockResolvedValue([
        {
          id: "p-1",
          _parent_id: "e1",
          _order: 0,
          meta: JSON.stringify({ label: "old", pass: storedHash }),
        },
      ]);

      await ctx.service.saveComponentData({
        parentId: "e1",
        parentTable: "dc_pages",
        access: CHECKED,
        fields: [{ name: "pw", type: "component", component: "pw" }],
        data: { pw: { meta: { label: "new" } } },
      });

      const meta = (
        ctx.adapter.update.mock.calls[0][1] as Record<string, unknown>
      ).meta;
      // Kept as stored, not hashed again: a hash of the hash would never
      // verify the password it was made from.
      expect(typeof meta === "string" ? JSON.parse(meta) : meta).toEqual({
        label: "new",
        pass: storedHash,
      });
    });

    describe("a single field group's stored instance", () => {
      /** A stored `owned` instance, and a rule writable only for `allowedId`. */
      function storedOwned(allowedId: string) {
        ctx.registry.registerComponent("owned", {
          slug: "owned",
          tableName: "comp_owned",
          fields: [
            { name: "title", type: "text" },
            { name: "code", type: "text" },
          ],
        });
        registerFieldFunctions("fieldGroup", "owned", [
          {
            name: "code",
            access: { update: ({ id }: { id?: string }) => id === allowedId },
          },
        ]);
        ctx.adapter.select.mockResolvedValue([
          { id: "real-1", _parent_id: "e1", _order: 0, code: "C0" },
        ]);
      }
      const save = (data: Record<string, unknown>) =>
        ctx.service.saveComponentData({
          parentId: "e1",
          parentTable: "dc_pages",
          access: CHECKED,
          fields: [{ name: "owned", type: "component", component: "owned" }],
          data: { owned: data },
        });
      const written = () =>
        ctx.adapter.update.mock.calls.map(
          ([table, row]: unknown[]) =>
            [table, (row as Record<string, unknown>).code] as const
        );

      it("is judged by the stored row's id, not an id the caller sends", async () => {
        // Allowed only for an id the caller can name but the row does not have.
        storedOwned("spoofed");
        await save({ id: "spoofed", title: "t", code: "X" });
        expect(written()).toEqual([["comp_owned", undefined]]);
      });

      it("tells a rule the stored row's id when the caller sends none", async () => {
        storedOwned("real-1");
        await save({ title: "t", code: "Y" });
        expect(written()).toEqual([["comp_owned", "Y"]]);
      });
    });

    it("does not update a stored block through a type it was not stored as", async () => {
      ctx.registry.registerComponent("secure", {
        slug: "secure",
        tableName: "comp_secure",
        fields: [{ name: "heading", type: "text" }],
      });
      ctx.registry.registerComponent("open", {
        slug: "open",
        tableName: "comp_open",
        fields: [{ name: "heading", type: "text" }],
      });
      registerFieldFunctions("fieldGroup", "secure", [
        { name: "heading", access: { update: () => false } },
      ]);
      ctx.adapter.select.mockImplementation(async (table: string) =>
        table === "comp_secure"
          ? [
              {
                id: "s-1",
                _parent_id: "e1",
                _order: 0,
                _component_type: "secure",
                heading: "Old",
              },
            ]
          : []
      );

      await ctx.service.saveComponentData({
        parentId: "e1",
        parentTable: "dc_pages",
        access: CHECKED,
        fields: [
          {
            name: "zone",
            type: "component",
            components: ["secure", "open"],
            repeatable: true,
          },
        ],
        // The stored block's id, claiming the type whose rules allow it.
        data: {
          zone: [{ id: "s-1", _componentType: "open", heading: "Hacked" }],
        },
      });

      const written = ctx.adapter.update.mock.calls.filter(
        ([table, row]: unknown[]) =>
          table === "comp_secure" &&
          (row as Record<string, unknown>).heading === "Hacked"
      );
      expect(written).toEqual([]);
      // The block is a new one of the type it claims.
      expect(
        ctx.adapter.insert.mock.calls.map(([table]: unknown[]) => table)
      ).toEqual(["comp_open"]);
    });
  });
});
