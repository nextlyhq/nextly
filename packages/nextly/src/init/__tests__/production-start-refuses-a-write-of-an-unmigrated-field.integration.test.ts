/**
 * After a production start, a write naming a field the configuration declares
 * and the collection's registry row lacks answers ENTITY_NOT_MIGRATED on every
 * road, on every configured dialect, whether or not the table has a column of
 * the field's name, and stores nothing.
 *
 * Each case migrates a database of its own for one build, then starts Nextly in
 * production through `getNextly()` with a newer build's configuration. The
 * start writes no registry row, so the row lacks what the newer build adds.
 *
 * - The field is named by its declared name, by its column's, or by a hook.
 * - Trusted server code is told the field; a REST caller only the collection.
 * - A name neither the configuration nor the row knows stays UNKNOWN_FIELD, as
 *   every name does on a collection handed to the Schema Builder.
 * - Of several entries only the one naming the field is refused, where the table
 *   has the columns. Where it lacks them no entry can be stored.
 * - `title`, `slug` and `status` are system columns: a write names them whether
 *   or not a field of that name is declared.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../__tests__/helpers/fresh-database";
import { defineCollection, defineConfig, text } from "../../config";
import { createAdapter } from "../../database/factory";
import { container } from "../../di/container";
import { shutdownServices } from "../../di/register";
import type { CollectionService } from "../../domains/collections/services/collection-service";
import { DEMOTED_FROM_CODE } from "../../domains/schema/pipeline/demoted-from-code";
import { NextlyError } from "../../errors/nextly-error";
import { getNextly, shutdownNextly, startSettled } from "../../init";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { resetDispatcherForTests } from "../../route-handler/auth-handler";
import { createDynamicHandlers } from "../../routeHandler";
import { _resetEnvCache } from "../../shared/lib/env";
import { sanitizeConfig } from "../../shared/types/config";

const collection = "psru_posts";
const TABLE = "dc_psru_posts";

/** A title the newer build's hook gives a `subtitle`, which nobody sent. */
const HOOKED = "hooked";

/** The collection, with `subtitle` and `metaTitle` in the newer build. */
function appCollections(newer: boolean) {
  return [
    defineCollection({
      slug: collection,
      fields: [
        text({ name: "title" }),
        text({ name: "note" }),
        // At most 5 characters: a longer value stored is one no rule judged.
        ...(newer
          ? [
              text({ name: "subtitle", maxLength: 5 }),
              text({ name: "metaTitle", maxLength: 5 }),
            ]
          : []),
      ],
      ...(newer
        ? {
            hooks: {
              beforeChange: [
                ({ data }: { data?: Record<string, unknown> }) =>
                  data?.title === HOOKED ? { ...data, subtitle: "Hook" } : data,
              ],
            },
          }
        : {}),
    }),
  ];
}

/** The collection declaring `note` alone, and in the newer build a field named `system` too. */
function declaringSystemColumn(system: string) {
  const fields = [text({ name: "note" })];
  const declared = text({ name: system });
  return {
    older: [defineCollection({ slug: collection, fields })],
    newer: [
      defineCollection({ slug: collection, fields: [...fields, declared] }),
    ],
  };
}

/** What a road answered: its code, the field it names, and a refused key's own code. */
interface Said {
  code: string;
  field?: unknown;
  issues?: unknown[];
}

function saidOf(error: unknown): Said {
  if (!NextlyError.is(error)) return { code: `untyped: ${String(error)}` };
  const data = error.publicData as
    | { field?: unknown; errors?: { path?: unknown; code?: unknown }[] }
    | undefined;
  return {
    code: error.code,
    ...(data?.field === undefined ? {} : { field: data.field }),
    ...(data?.errors === undefined
      ? {}
      : {
          issues: data.errors.map(e => `${String(e.path)} ${String(e.code)}`),
        }),
  };
}

const answerOf = (work: Promise<unknown>): Promise<Said> =>
  work.then(() => ({ code: "answered" }), saidOf);

describe.each(getConfiguredTestDialects())(
  "a write of a field a production start's database is not migrated for (%s)",
  (dialect: TestDialect) => {
    let url: string;
    let drop: () => Promise<void>;

    const adapterFor = (): Promise<DrizzleAdapter> =>
      createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0]) as Promise<DrizzleAdapter>;

    beforeEach(async () => {
      if (dialect === "sqlite") {
        const dir = mkdtempSync(join(tmpdir(), "nextly-psru-"));
        url = `file:${join(dir, "start.db")}`;
        drop = async () => rmSync(dir, { recursive: true, force: true });
      } else {
        const scratch = await createScratchDatabase(dialect, "nextly_psru");
        url = scratch.url;
        drop = scratch.drop;
      }
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      // A production start validates its address before it opens the database.
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      vi.stubEnv("NODE_ENV", "test");
      _resetEnvCache();
    }, 180_000);

    afterEach(async () => {
      await shutdownNextly();
      await shutdownServices();
      resetDispatcherForTests();
      vi.unstubAllEnvs();
      _resetEnvCache();
      await drop();
    });

    /** An API key whose role holds every permission on the collection. */
    async function editorKey(handle: TestNextly): Promise<string> {
      const api = handle.nextly;
      const owner = await api.users.create({
        email: "owner@example.com",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });
      const permissions = await api.permissions.find({ limit: 500 });
      const granted = permissions.items.filter(p =>
        p.slug.endsWith(`-${collection}`)
      );
      expect(granted.map(p => p.slug)).toEqual(
        expect.arrayContaining([`create-${collection}`, `update-${collection}`])
      );
      const role = await api.roles.create({
        data: {
          name: "PSRU writer",
          slug: "psru-writer",
          permissionIds: granted.map(p => p.id),
        },
      });
      const apiKeys = handle.getService("apiKeyService") as unknown as {
        createApiKey(
          userId: string,
          input: {
            name: string;
            tokenType: string;
            roleId: string;
            expiresIn: string;
          }
        ): Promise<{ key: string }>;
      };
      const { key } = await apiKeys.createApiKey(owner.item.id, {
        name: "psru-writer",
        tokenType: "role-based",
        roleId: role.item.id,
        expiresIn: "unlimited",
      });
      return key;
    }

    /** The older build's database, served by the newer build's production start. */
    async function startNewerBuild(
      tableHasColumns: boolean,
      builds = { older: appCollections(false), newer: appCollections(true) },
      beforeStart: (database: DrizzleAdapter) => Promise<void> = async () => {}
    ) {
      const older = await createTestNextly({
        adapter: (await adapterFor()) as never,
        collections: builds.older,
        seedPublic: true,
      });
      const key = await editorKey(older);
      // Made before the start, so an update has an entry in either state of the table.
      const { item: made } = await older.nextly.create({
        overrideAccess: true,
        collection,
        data: { title: "kept", note: "as made" },
      });
      await shutdownServices();
      const database = await adapterFor();
      if (tableHasColumns) {
        for (const column of ["subtitle", "meta_title"]) {
          await database.executeQuery(
            `ALTER TABLE ${TABLE} ADD COLUMN ${column} ${
              dialect === "mysql" ? "varchar(255)" : "text"
            }`
          );
        }
      }
      await beforeStart(database);

      vi.stubEnv("NODE_ENV", "production");
      _resetEnvCache();
      const config = sanitizeConfig(
        defineConfig({ collections: builds.newer })
      ) as never;
      const nextly = await getNextly({ config });
      await startSettled();

      const [row] = await database.executeQuery<{ fields: unknown }>(
        `SELECT fields FROM dynamic_collections WHERE slug = '${collection}'`
      );
      const fields = (
        typeof row.fields === "string" ? JSON.parse(row.fields) : row.fields
      ) as { name: string }[];
      expect(fields.map(f => f.name)).toContain("note");
      expect(fields.map(f => f.name)).not.toContain("subtitle");
      expect(fields.map(f => f.name)).not.toContain("metaTitle");

      const handlers = createDynamicHandlers({ config });
      const rest = async (
        method: "PATCH" | "POST",
        path: string[],
        body: unknown
      ) => {
        const response = await handlers[method](
          new Request(`http://localhost/api/${path.join("/")}`, {
            method,
            headers: {
              authorization: `Bearer ${key}`,
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          }),
          { params: Promise.resolve({ params: path }) }
        );
        const answer = await response.text();
        return {
          status: response.status,
          answer,
          code: (JSON.parse(answer) as { error?: { code?: string } }).error
            ?.code,
        };
      };

      /** Every row as stored, by title, without the system's own columns. */
      const stored = async () => {
        const rows = await database.executeQuery<Record<string, unknown>>(
          `SELECT * FROM ${TABLE} ORDER BY title`
        );
        return rows.map(({ title, note, subtitle, meta_title }) => ({
          title,
          note,
          subtitle: subtitle ?? null,
          metaTitle: meta_title ?? null,
        }));
      };

      return {
        nextly,
        id: String(made.id),
        rev: (made as { _rev?: string })._rev ?? "",
        rest,
        stored,
        service: container.get<CollectionService>("collectionService"),
        adapter: container.get<DrizzleAdapter>("adapter"),
        database,
        disconnect: () => database.disconnect().catch(() => undefined),
      };
    }

    const trusted = { overrideAccess: true } as const;
    const entries = ["collections", collection, "entries"];

    describe.each([
      ["has the columns", true],
      ["lacks the columns", false],
    ] as const)("the table %s", (_state, tableHasColumns) => {
      it.each([
        ["its declared name", "subtitle", "subtitle"],
        ["its column's name", "meta_title", "metaTitle"],
      ] as const)(
        "refuses a create and an update naming the field by %s, on every road",
        async (_spelling, sent, field) => {
          const started = await startNewerBuild(tableHasColumns);
          const { nextly, id, rest, stored, service, adapter } = started;
          const value = "Longer than its rule allows";
          const notMigrated = { code: "ENTITY_NOT_MIGRATED", field };

          const before = await stored();
          expect(before).toEqual([
            { title: "kept", note: "as made", subtitle: null, metaTitle: null },
          ]);

          const roads: Record<string, () => Promise<unknown>> = {
            create: () =>
              nextly.create({
                ...trusted,
                collection,
                data: { title: "new", [sent]: value },
              }),
            "create in a caller's transaction": () =>
              adapter.transaction(tx =>
                service.createEntryInTransaction(
                  tx,
                  collection,
                  { title: "new", [sent]: value },
                  trusted
                )
              ),
            duplicate: () =>
              nextly.duplicate({
                ...trusted,
                collection,
                id,
                overrides: { [sent]: value },
              }),
            update: () =>
              nextly.update({
                ...trusted,
                collection,
                id,
                data: { note: "changed", [sent]: value, _overwrite: true },
              }),
            "update in a caller's transaction": () =>
              adapter.transaction(tx =>
                service.updateEntryInTransaction(
                  tx,
                  collection,
                  id,
                  { note: "changed", [sent]: value, _overwrite: true },
                  trusted
                )
              ),
          };
          // In a transaction the write first reads the table by every column the configuration
          // declares, and is answered by the first one the table lacks.
          const inTransaction = tableHasColumns ? field : "subtitle";
          for (const [road, write] of Object.entries(roads)) {
            expect.soft(await answerOf(write()), road).toEqual({
              ...notMigrated,
              field: road.includes("transaction") ? inTransaction : field,
            });
          }

          // One entry of several is refused alone; the other is stored where the table can.
          const several = {
            create: await service.createMany(
              collection,
              [{ title: "new", [sent]: value }, { title: "new too" }],
              trusted
            ),
            update: await service.updateMany(
              collection,
              [{ id, data: { [sent]: value, _overwrite: true } }],
              trusted
            ),
          };
          for (const [road, { successful, errors }] of Object.entries(
            several
          )) {
            expect
              .soft(successful, `${road} of several`)
              .toBe(road === "create" && tableHasColumns ? 1 : 0);
            expect
              .soft(new Set(errors.map(e => e.code)), `${road} of several`)
              .toEqual(new Set(["ENTITY_NOT_MIGRATED"]));
            expect.soft(errors[0]?.error).toContain(`"${inTransaction}"`);
          }
          await started.database.executeQuery(
            `DELETE FROM ${TABLE} WHERE title = 'new too'`
          );

          // A REST caller is told the collection, never the field.
          const overRest = {
            create: await rest("POST", entries, {
              title: "new",
              [sent]: value,
            }),
            update: await rest("PATCH", [...entries, id], {
              note: "changed",
              [sent]: value,
              _overwrite: true,
            }),
          };
          for (const [road, { status, code, answer }] of Object.entries(
            overRest
          )) {
            expect
              .soft({ status, code }, `REST ${road}`)
              .toEqual({ status: 409, code: "ENTITY_NOT_MIGRATED" });
            expect.soft(answer, `REST ${road}`).toContain(collection);
            expect.soft(answer, `REST ${road}`).not.toContain(sent);
            expect.soft(answer, `REST ${road}`).not.toContain(field);
          }
          // A bulk update answers for each entry it names.
          const bulk = await rest("POST", [...entries, "bulk-update"], {
            ids: [id],
            data: { note: "changed", [sent]: value, _overwrite: true },
          });
          expect
            .soft(bulk.answer, "REST bulk update")
            .toContain("ENTITY_NOT_MIGRATED");
          expect.soft(bulk.answer, "REST bulk update").not.toContain(field);

          expect(await stored()).toEqual(before);
          await started.disconnect();
        },
        240_000
      );

      it("refuses a write whose hook names the field, keeps an unknown name UNKNOWN_FIELD, and saves a write without the field", async () => {
        const started = await startNewerBuild(tableHasColumns);
        const { nextly, id, rest, stored, service, adapter } = started;

        // Named by the newer build's hook alone, never by the caller.
        const hooked: Record<string, () => Promise<unknown>> = {
          create: () =>
            nextly.create({ ...trusted, collection, data: { title: HOOKED } }),
          "create in a caller's transaction": () =>
            adapter.transaction(tx =>
              service.createEntryInTransaction(
                tx,
                collection,
                { title: HOOKED },
                trusted
              )
            ),
          "update in a caller's transaction": () =>
            adapter.transaction(tx =>
              service.updateEntryInTransaction(
                tx,
                collection,
                id,
                { title: HOOKED, _overwrite: true },
                trusted
              )
            ),
        };
        for (const [road, write] of Object.entries(hooked)) {
          expect
            .soft(await answerOf(write()), `${road}, by a hook`)
            .toEqual({ code: "ENTITY_NOT_MIGRATED", field: "subtitle" });
        }

        const unknown = {
          code: "VALIDATION_ERROR",
          issues: ["nowhere UNKNOWN_FIELD"],
        };
        expect
          .soft(
            await answerOf(
              nextly.create({
                ...trusted,
                collection,
                data: { title: "new", nowhere: "x" },
              })
            )
          )
          .toEqual(unknown);
        expect
          .soft(
            await answerOf(
              nextly.update({
                ...trusted,
                collection,
                id,
                data: { nowhere: "x", _overwrite: true },
              })
            )
          )
          .toEqual(unknown);

        // Without the field nothing refuses the body. Where the table has the columns both are
        // saved; where it lacks them, the write's own read of the entry it stored asks for every
        // declared column, and the write is answered as not migrated and rolled back.
        const without: Record<string, () => Promise<unknown>> = {
          create: () =>
            nextly.create({
              ...trusted,
              collection,
              data: { title: "made", note: "one" },
            }),
          "create in a caller's transaction": () =>
            adapter.transaction(tx =>
              service.createEntryInTransaction(
                tx,
                collection,
                { title: "made in a transaction", note: "two" },
                trusted
              )
            ),
          update: () =>
            nextly.update({
              ...trusted,
              collection,
              id,
              data: { note: "changed", _overwrite: true },
            }),
        };
        for (const [road, write] of Object.entries(without)) {
          expect
            .soft(await answerOf(write()), `${road} without the field`)
            .toEqual(
              tableHasColumns
                ? { code: "answered" }
                : { code: "ENTITY_NOT_MIGRATED", field: "subtitle" }
            );
        }
        expect
          .soft(
            (await rest("POST", entries, { title: "made over REST" })).status
          )
          .toBe(tableHasColumns ? 201 : 409);

        const none = { subtitle: null, metaTitle: null };
        expect(await stored()).toEqual(
          tableHasColumns
            ? [
                { title: "kept", note: "changed", ...none },
                { title: "made", note: "one", ...none },
                { title: "made in a transaction", note: "two", ...none },
                { title: "made over REST", note: null, ...none },
              ]
            : [{ title: "kept", note: "as made", ...none }]
        );
        await started.disconnect();
      }, 240_000);
    });

    it("answers UNKNOWN_FIELD on a collection handed to the Schema Builder", async () => {
      const started = await startNewerBuild(true, undefined, async database => {
        await database.executeQuery(
          `UPDATE dynamic_collections SET source = 'ui', config_path = '${DEMOTED_FROM_CODE}' WHERE slug = '${collection}'`
        );
      });
      const { nextly, id } = started;
      const unknown = {
        code: "VALIDATION_ERROR",
        issues: ["subtitle UNKNOWN_FIELD"],
      };
      const data = { title: "new", subtitle: "x" };
      expect
        .soft(await answerOf(nextly.create({ ...trusted, collection, data })))
        .toEqual(unknown);
      expect
        .soft(
          await answerOf(
            nextly.update({
              ...trusted,
              collection,
              id,
              data: { ...data, _overwrite: true },
            })
          )
        )
        .toEqual(unknown);
      await started.disconnect();
    }, 240_000);

    it.each([
      ["title", "a title"],
      ["slug", "an-address"],
    ] as const)(
      "takes a create and an update naming %s, which the newer build declares and the row lacks",
      async (system, value) => {
        const started = await startNewerBuild(
          false,
          declaringSystemColumn(system)
        );
        const { nextly, id, service, adapter, database } = started;
        const column = async (entry: unknown) => {
          const [row] = await database.executeQuery<Record<string, unknown>>(
            `SELECT ${system} FROM ${TABLE} WHERE id = '${String(entry)}'`
          );
          return row?.[system];
        };
        // A value of its own for each, since a slug is one entry's alone.
        const made = await nextly.create({
          ...trusted,
          collection,
          data: { title: "one", [system]: `${value}-1` },
        });
        expect.soft(await column(made.item.id), "create").toBe(`${value}-1`);
        const madeInTx = await adapter.transaction(tx =>
          service.createEntryInTransaction(
            tx,
            collection,
            { title: "two", [system]: `${value}-2` },
            trusted
          )
        );
        expect
          .soft(await column(madeInTx.id), "create in a transaction")
          .toBe(`${value}-2`);
        await nextly.update({
          ...trusted,
          collection,
          id,
          data: { [system]: `${value}-3`, _overwrite: true },
        });
        expect.soft(await column(id), "update").toBe(`${value}-3`);
        await adapter.transaction(tx =>
          service.updateEntryInTransaction(
            tx,
            collection,
            id,
            { [system]: `${value}-4`, _overwrite: true },
            trusted
          )
        );
        expect
          .soft(await column(id), "update in a transaction")
          .toBe(`${value}-4`);
        await started.disconnect();
      },
      240_000
    );

    // A collection with drafts may declare no field named `status`, and the table of one without
    // them has no such column until it is migrated. The body is taken, and the statement naming
    // the column is what answers.
    it("answers a create and an update naming status, which the newer build declares, by the column the table lacks", async () => {
      const started = await startNewerBuild(
        false,
        declaringSystemColumn("status")
      );
      const { nextly, id, service, adapter, stored } = started;
      const before = await stored();
      const status = "open";
      const roads: Record<string, () => Promise<unknown>> = {
        create: () =>
          nextly.create({
            ...trusted,
            collection,
            data: { title: "new", status },
          }),
        "create in a caller's transaction": () =>
          adapter.transaction(tx =>
            service.createEntryInTransaction(
              tx,
              collection,
              { title: "new", status },
              trusted
            )
          ),
        update: () =>
          nextly.update({
            ...trusted,
            collection,
            id,
            data: { status, _overwrite: true },
          }),
        "update in a caller's transaction": () =>
          adapter.transaction(tx =>
            service.updateEntryInTransaction(
              tx,
              collection,
              id,
              { status, _overwrite: true },
              trusted
            )
          ),
      };
      for (const [road, write] of Object.entries(roads)) {
        expect
          .soft(await answerOf(write()), road)
          .toEqual({ code: "ENTITY_NOT_MIGRATED", field: "status" });
      }
      expect(await stored()).toEqual(before);
      await started.disconnect();
    }, 240_000);
  }
);
