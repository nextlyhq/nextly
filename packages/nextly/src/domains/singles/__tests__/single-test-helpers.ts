/**
 * Shared mock factories for SingleEntryService and SingleRegistryService
 * contract tests.
 *
 * Captures the behavior of the two god files before decomposition so the
 * split services can be verified against the same expectations.
 */

import { vi } from "vitest";

import type { Logger } from "../../../services/shared";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MockRecord = Record<string, any>;

// ── Silent Logger ───────────────────────────────────────────────────────

export function createSilentLogger(): Logger {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as Logger;
}

// ── Mock Adapter ────────────────────────────────────────────────────────

/**
 * Create a mock DrizzleAdapter with stubbed CRUD methods.
 *
 * By default:
 * - select() → []
 * - selectOne() → null
 * - insert() → { id }
 * - update() → [{ id }]
 * - delete() → undefined
 * - tableExists() → true
 * - executeQuery() → undefined
 *
 * Override any method via the `overrides` parameter.
 */
export function createMockAdapter(overrides: MockRecord = {}): MockRecord {
  const adapter: MockRecord = {
    dialect: "postgresql",
    getCapabilities: vi.fn().mockReturnValue({
      dialect: "postgresql",
      supportsIlike: true,
      supportsReturning: true,
      supportsJsonb: true,
      supportsJson: true,
      supportsArrays: true,
      supportsSavepoints: true,
      supportsOnConflict: true,
      supportsFts: true,
    }),
    // Answered as inside a transaction, so a registry read goes to `selectOne` as these tests
    // drive it rather than to the registry row cache, which has tests of its own.
    transactionOpenInFlow: vi.fn(() => true),
    // A write reads back the document's version counter on its transaction;
    // the row these tests write is at version 1. Every other read is empty.
    select: vi
      .fn()
      .mockImplementation(
        async (_table: string, options?: { columns?: string[] }) =>
          options?.columns?.includes("_revision") ? [{ _revision: 1 }] : []
      ),
    selectOne: vi.fn().mockResolvedValue(null),
    insert: vi.fn().mockResolvedValue({ id: "new-id" }),
    update: vi.fn().mockResolvedValue([{ id: "updated-id" }]),
    delete: vi.fn().mockResolvedValue(undefined),
    tableExists: vi.fn().mockResolvedValue(true),
    executeQuery: vi.fn().mockResolvedValue(undefined),
    getDialect: vi.fn().mockReturnValue("postgresql"),
    // The webhook read-shape assembly reads components on the transaction's
    // Drizzle handle; the component mocks ignore the executor, so a stub is fine.
    getDrizzle: vi.fn().mockReturnValue({}),
    // The update takes the row lock before its prior-state read; the real
    // adapter no-ops where locking is unsupported, so a resolved stub matches.
    lockRow: vi.fn().mockResolvedValue(undefined),
    // A read's creation of a Single's default document asks whether it joins
    // a caller's transaction; none is open here, as for a plain request.
    inTransaction: vi.fn(() => false),
    // No enclosing transaction holds anything here, so an after-commit effect
    // runs at once, as on PostgreSQL and MySQL.
    afterCommit: vi.fn().mockImplementation(async (effect: () => unknown) => {
      await effect();
    }),
    ...overrides,
  };
  // Run a transaction callback with the adapter itself as the tx context, so
  // `tx.update`/`tx.insert` resolve to the same mocks the tests assert on and
  // callers that write inside `adapter.transaction(...)` behave like the real
  // adapter. Only default it when an override did not provide one.
  if (!adapter.transaction) {
    adapter.transaction = vi
      .fn()
      .mockImplementation(async (cb: (tx: MockRecord) => Promise<unknown>) =>
        cb(adapter)
      );
  }
  return adapter;
}

// ── Mock SingleRegistryService ──────────────────────────────────────────

/**
 * Create a mock SingleRegistryService that returns canned single metadata
 * keyed by slug. Use `registerSingle(slug, meta)` to add new entries.
 */
export function createMockSingleRegistry(): MockRecord {
  const singles = new Map<string, MockRecord>();

  const registerSingle = (slug: string, meta: Partial<MockRecord> = {}) => {
    singles.set(slug, {
      id: `single-${slug}`,
      slug,
      label: slug,
      tableName: `single_${slug.replace(/-/g, "_")}`,
      fields: [],
      source: "code",
      locked: true,
      schemaHash: "hash",
      schemaVersion: 1,
      migrationStatus: "applied",
      createdAt: new Date(),
      updatedAt: new Date(),
      ...meta,
    });
  };

  return {
    singles,
    registerSingle,
    getSingle: vi.fn().mockImplementation(async (slug: string) => {
      const meta = singles.get(slug);
      if (!meta) {
        throw new Error(`Single "${slug}" not found`);
      }
      return meta;
    }),
    getSingleBySlug: vi.fn().mockImplementation(async (slug: string) => {
      return singles.get(slug) ?? null;
    }),
    // The live code-first field source used to resolve `defaultValue`s that do
    // not survive serialization. Undefined by default (UI-created behavior);
    // tests that exercise function defaults override the return value.
    getCodeFirstFields: vi.fn().mockReturnValue(undefined),
  };
}

// ── Mock HookRegistry ───────────────────────────────────────────────────

/**
 * Create a mock HookRegistry. By default `hasHooks()` returns false so
 * tests don't need to stub every possible hook phase. Override per-test
 * as needed.
 */
export function createMockHookRegistry(): MockRecord {
  return {
    hasHooks: vi.fn().mockReturnValue(false),
    execute: vi.fn().mockResolvedValue(undefined),
    executeBeforeOperation: vi.fn().mockResolvedValue(undefined),
    // No in-transaction handler, so a save never loads that phase.
    hasInTransaction: vi.fn().mockReturnValue(false),
    inTransactionRunners: vi.fn().mockReturnValue([]),
  };
}

// ── Mock FieldGroupDataService ───────────────────────────────────────────

export function createMockComponentDataService(): MockRecord {
  return {
    populateComponentData: vi
      .fn()
      .mockImplementation(
        async ({ entry }: { entry: Record<string, unknown> }) => entry
      ),
    // The read of one entry's components in several languages, which every
    // component read goes through: one copy of the entry per language asked.
    populateComponentDataByLanguage: vi
      .fn()
      .mockImplementation(
        async ({
          entry,
          languages,
        }: {
          entry: Record<string, unknown>;
          languages: readonly unknown[];
        }) => languages.map(() => ({ ...entry }))
      ),
    saveComponentData: vi.fn().mockResolvedValue(undefined),
    saveComponentDataInTransaction: vi.fn().mockResolvedValue(undefined),
    // Asked before the caller opens its transaction, and its result is handed
    // to `saveComponentDataInTransaction`. An empty map is what production
    // returns when no localization is configured, which is the shape these
    // suites exercise. Built per call so one test cannot mutate another's.
    assertLocalizedFieldGroupsWritable: vi
      .fn()
      .mockImplementation(async () => new Map<string, boolean>()),
    deleteComponentData: vi.fn().mockResolvedValue(undefined),
    // The webhook field tree expands component references to find nested
    // secrets; null = no nested component schema for this slug in the mock.
    getComponentFields: vi.fn().mockResolvedValue(null),
    // Every save asks whether the Single keeps any content per language, which
    // a field group storing its values per language makes it do
    // (`keepsContentPerLanguage`): each field group read from the schemas the
    // save resolved, and otherwise through its definition. null = no
    // definition registered for this slug in the mock, so none does.
    getComponentDefinition: vi.fn().mockResolvedValue(null),
    // A save asks which columns are named other than their fields: undefined, as the service
    // answers where it must read the definitions to know; and no field here is kept per language.
    getColumnsNamedApart: vi.fn().mockResolvedValue(undefined),
    getTranslatedFieldNames: vi.fn().mockResolvedValue(undefined),
  };
}

// ── Mock RBACAccessControlService ───────────────────────────────────────

export function createMockRBACService(): MockRecord {
  const getRegisteredAccess = vi.fn().mockReturnValue(undefined);
  return {
    // Answers `undefined`: no code-defined rule governs the operation for an
    // anonymous caller, who then falls through to the public default.
    checkAnonymousCodeAccess: vi.fn().mockResolvedValue(undefined),
    // Consulted by the API-key scope path to evaluate a code-defined access
    // rule; no rule by default.
    getRegisteredAccess,
    // Derived from `getRegisteredAccess`, as the service derives it, so a rule a test
    // registers there reaches every caller that asks for the target.
    getRegisteredTarget: (slug: string) => {
      const access: unknown = getRegisteredAccess(slug);
      return access ? { kind: "single", slug, access } : undefined;
    },
  };
}

// ── Mock PermissionSeedService ──────────────────────────────────────────

export function createMockPermissionSeedService(): MockRecord {
  return {
    seedSinglePermissions: vi.fn().mockResolvedValue({
      created: 0,
      skipped: 0,
      newPermissionIds: [],
    }),
    assignNewPermissionsToSuperAdmin: vi.fn().mockResolvedValue(undefined),
    deletePermissionsForResource: vi
      .fn()
      .mockResolvedValue({ created: 0, skipped: 0 }),
  };
}

// ── Sample Single Field Definitions ─────────────────────────────────────

export function textField(name: string = "siteName") {
  return { name, type: "text" as const };
}

export function richTextField(name: string = "body") {
  return { name, type: "richText" as const };
}

export function jsonField(name: string = "settings") {
  return { name, type: "json" as const };
}

export function uploadField(name: string = "logo", hasMany = false) {
  return { name, type: "upload" as const, hasMany };
}

export function componentFieldDef(name: string = "seo", component = "seo") {
  return { name, type: "component" as const, component };
}

// ── Sample Single Metadata ──────────────────────────────────────────────

export function siteSettingsMeta(overrides: Partial<MockRecord> = {}) {
  return {
    id: "single-site-settings",
    slug: "site-settings",
    label: "Site Settings",
    tableName: "single_site_settings",
    fields: [textField("siteName"), textField("tagline")],
    source: "code" as const,
    locked: true,
    schemaHash: "hash",
    schemaVersion: 1,
    migrationStatus: "applied" as const,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}
