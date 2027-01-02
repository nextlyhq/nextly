/**
 * Two declared permissions with one slug between them (`read-internal` on
 * `documents`, `read` on `internal-documents`) are refused where a migration
 * is written or asked for, naming both and who declares each. A save that
 * makes an entity refuses only what that entity brings, and planning that was
 * not asked to refuse lets them through.
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { text } from "../../../../collections/fields/helpers";
import { defineCollection } from "../../../../config";
import { NextlyError } from "../../../../errors/nextly-error";
import type { CollectedPermission } from "../../../../plugins/permissions/collect-permissions";
import { uiSchemaManifest } from "../../../../schemas/_zod/ui-schema";
import { SYSTEM_PERMISSIONS } from "../../../auth/services/permission-seed-service";
import { appMigrationInputs } from "../app-migration-inputs";
import type { JudgedEntity } from "../addresses";
import type { DeclaredPermissionSources } from "../declared-permissions";
import {
  assertNoSharedPermissionSlugs,
  sharedPermissionSlugs,
} from "../shared-permission-slugs";

const custom = (
  owner: string,
  action: string,
  resource: string
): CollectedPermission => ({
  action,
  resource,
  slug: `${action}-${resource}`,
  name: `${action} ${resource}`,
  owner,
  source: owner === "app" ? "app" : "plugin",
  group: "General",
  danger: false,
});

const sources = (
  given: Partial<DeclaredPermissionSources>
): DeclaredPermissionSources => ({
  collections: [],
  singles: [],
  workflows: [],
  custom: [],
  ...given,
});

/** What a refusal says, each pair a line; empty where nothing is refused. */
function refusals(
  given: DeclaredPermissionSources,
  made?: JudgedEntity
): string[] {
  const said: string[] = [];
  const logger = {
    error: (message: string) => void said.push(message),
    warn: () => undefined,
  };
  let refused: unknown;
  try {
    assertNoSharedPermissionSlugs({
      sources: given,
      core: SYSTEM_PERMISSIONS,
      ...(made === undefined ? {} : { made }),
      logger,
    });
  } catch (error) {
    refused = error;
  }
  expect(NextlyError.isCode(refused, "VALIDATION_ERROR")).toBe(said.length > 0);
  return said;
}

const documents = { slug: "documents" };
const internal = { slug: "internal-documents" };
const readInternal = custom("app", "read-internal", "documents");
const clashing = sources({
  collections: [documents, internal],
  custom: [readInternal],
});

describe("two declared permissions with one slug", () => {
  it("names both, and who declares each", () => {
    expect(refusals(clashing)).toEqual([
      'Two permissions would both be stored as "read-internal-documents": "read" on "internal-documents" (declared by the collection "internal-documents") and "read-internal" on "documents" (declared by the app). Only one of them can be, so no role could be given the other. Give the app\'s own another action or resource, then give the renamed permission to the roles that need it: they keep the old one.',
    ]);
  });

  it("finds a pair of two plugins, of one plugin alone, and with one of Nextly's own", () => {
    const pairOf = (...permissions: CollectedPermission[]) =>
      sharedPermissionSlugs(
        sources({ custom: permissions }),
        SYSTEM_PERMISSIONS
      ).map(({ slug, pair }) => [slug, ...pair.map(({ by }) => by)]);

    expect(
      pairOf(
        custom("a", "export-data", "reports"),
        custom("b", "export", "data-reports")
      )
    ).toEqual([["export-data-reports", 'the plugin "a"', 'the plugin "b"']]);
    expect(
      pairOf(
        custom("a", "export-data", "reports"),
        custom("a", "export", "data-reports")
      )
    ).toEqual([["export-data-reports", 'the plugin "a"', 'the plugin "a"']]);

    // One of Nextly's own whose resource is of two words, met by an action of two.
    const own = SYSTEM_PERMISSIONS.find(p => p.resource.includes("-"))!;
    const cut = own.resource.indexOf("-");
    expect(
      pairOf(
        custom(
          "a",
          `${own.action}-${own.resource.slice(0, cut)}`,
          own.resource.slice(cut + 1)
        )
      )
    ).toEqual([[own.slug, "Nextly", 'the plugin "a"']]);
  });

  it("finds none in Nextly's own list, nor in one permission declared twice", () => {
    expect(sharedPermissionSlugs(sources({}), SYSTEM_PERMISSIONS)).toEqual([]);
    expect(
      sharedPermissionSlugs(
        sources({
          collections: [{ slug: "posts" }],
          custom: [custom("app", "Read", "posts")],
        }),
        SYSTEM_PERMISSIONS
      )
    ).toEqual([]);
  });

  it("refuses, for an entity a save makes, only what its own permissions bring", () => {
    expect(
      refusals(clashing, { kind: "collection", slug: internal.slug })
    ).toHaveLength(1);
    // The app's permission is on this one, but `read-internal` isn't the collection's own.
    for (const made of [
      { kind: "collection", slug: documents.slug },
      { kind: "collection", slug: "posts" },
      // Another kind that shares the slug: a Single of its own, a field group with no permission.
      { kind: "single", slug: internal.slug },
      { kind: "fieldGroup", slug: internal.slug },
    ] as const) {
      expect(refusals(clashing, made), made.kind).toEqual([]);
    }
  });

  it("warns, and refuses nothing, where a plugin alone can change the pair", () => {
    const plugins = sources({
      custom: [
        custom("@acme/a", "export-data", "reports"),
        custom("@acme/b", "export", "data-reports"),
      ],
    });
    const warned: string[] = [];
    assertNoSharedPermissionSlugs({
      sources: plugins,
      core: SYSTEM_PERMISSIONS,
      logger: { error: () => undefined, warn: line => void warned.push(line) },
    });
    expect(warned).toEqual([
      'Two permissions would both be stored as "export-data-reports": "export-data" on "reports" (declared by the plugin "@acme/a") and "export" on "data-reports" (declared by the plugin "@acme/b"). Only one of them can be, so no role could be given the other. `nextly migrate` ends with exit code 1 until one of the two has another action or resource. A plugin\'s permission is its author\'s to change.',
    ]);
  });

  it("names each further permission of one slug", () => {
    const three = sources({
      collections: [{ slug: "b-c-d" }],
      custom: [custom("app", "read-b", "c-d"), custom("app", "read-b-c", "d")],
    });
    expect(refusals(three)).toHaveLength(2);
  });
});

describe("a migration planned over such a configuration", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "nextly-shared-slugs-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const plan = (
    permissions: { action: string; resource: string }[],
    how: { refuseSharedPermissionSlugs?: boolean; judged?: JudgedEntity } = {
      refuseSharedPermissionSlugs: true,
    }
  ) =>
    appMigrationInputs({
      ...how,
      config: {
        collections: [documents, internal].map(({ slug }) =>
          defineCollection({ slug, fields: [text({ name: "title" })] })
        ),
        singles: [],
        fieldGroups: [],
        plugins: [],
        permissions,
        localization: undefined,
        db: { uiSchemaFile: "./ui-schema.json", migrationsDir: dir },
      } as unknown as Parameters<typeof appMigrationInputs>[0]["config"],
      projectRoot: dir,
      manifest: uiSchemaManifest.parse({}),
      migrationsDir: dir,
      dialect: "postgresql",
      logger: { warn: () => undefined, error: () => undefined },
    });

  it("is refused before a file is written, and planned once one of the two is renamed", async () => {
    await expect(
      plan([{ action: "read-internal", resource: "documents" }])
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      publicData: { errors: [{ code: "PERMISSION_SLUG_SHARED" }] },
    });
    expect(await readdir(dir)).toEqual([]);

    // What applies migrations doesn't ask, so it is never stopped before its work.
    await expect(
      plan([{ action: "read-internal", resource: "documents" }], {})
    ).resolves.toBeDefined();

    await expect(
      plan([{ action: "read-private", resource: "documents" }])
    ).resolves.toBeDefined();
  });
});
