/**
 * The Content menu group a Schema Builder settings save writes: as `admin.group`
 * in the definition file and in the registry, kept as shown, an empty one as
 * none, and replacing the older `sidebarGroup` a definition set before.
 *
 * Each save goes through the entry point the admin's settings save calls: the
 * collection update for a collection, and the Single schema route for a Single.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PATCH as patchSingleSchema } from "../../../../api/singles-schema-detail";
import { buildClaims } from "../../../../auth/jwt/claims";
import { signAccessToken } from "../../../../auth/jwt/sign";
import { createAdapter } from "../../../../database/factory";
import { dispatchCollections } from "../../../../dispatcher/handlers/collection-dispatcher";
import { dispatchSingles } from "../../../../dispatcher/handlers/single-dispatcher";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../../shared/lib/env";

const DEFINITION = "./schema/builder.json";
type Container = Parameters<typeof dispatchCollections>[0];
type Admin = Record<string, unknown> | null | undefined;

let instance: TestNextly | undefined;
let basePath: string;
const previousEnv = {
  dialect: process.env.DB_DIALECT,
  url: process.env.DATABASE_URL,
};

beforeEach(async () => {
  basePath = await mkdtemp(join(tmpdir(), "nextly-content-menu-group-"));
  // The Builder's saves write the definition file in development.
  vi.stubEnv("NODE_ENV", "development");
});

afterEach(async () => {
  await instance?.destroy();
  instance = undefined;
  vi.unstubAllEnvs();
  for (const [key, value] of [
    ["DB_DIALECT", previousEnv.dialect],
    ["DATABASE_URL", previousEnv.url],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  _resetEnvCache();
  await rm(basePath, { recursive: true, force: true });
});

describe.each(getConfiguredTestDialects())(
  "the Content menu group a Builder settings save writes (%s)",
  dialect => {
    async function boot(): Promise<TestNextly> {
      const db = { migrationsDir: "./migrations", uiSchemaFile: DEFINITION };
      if (dialect !== "sqlite") {
        instance = await createTestNextly({
          dialect: dialect as TestDialect,
          basePath,
          db,
        });
        return instance;
      }
      const url = `file:${join(basePath, "test.db")}`;
      process.env.DB_DIALECT = "sqlite";
      process.env.DATABASE_URL = url;
      _resetEnvCache();
      const adapter = await createAdapter({ type: "sqlite", url } as Parameters<
        typeof createAdapter
      >[0]);
      instance = await createTestNextly({ adapter, basePath, db });
      return instance;
    }

    const fields = [{ name: "heading", type: "text" }];

    /** The admin block the definition file holds for the entity. */
    function writtenAdmin(list: "collections" | "singles"): Admin {
      const file = JSON.parse(
        readFileSync(join(basePath, DEFINITION), "utf8")
      ) as Record<string, Array<{ slug: string; admin?: Admin }>>;
      return file[list]?.find(entity => entity.slug === "cases")?.admin;
    }

    async function createCollection(extra: Record<string, unknown>) {
      await dispatchCollections(
        {} as Container,
        "createCollection",
        {},
        { name: "cases", label: "Cases", fields, ...extra }
      );
    }

    async function updateCollection(update: Record<string, unknown>) {
      await dispatchCollections(
        {} as Container,
        "updateCollection",
        { collectionName: "cases" },
        update
      );
    }

    /** The admin block as the registry stores it, read back as the admin reads it. */
    function parsed(admin: unknown): Admin {
      return (typeof admin === "string" ? JSON.parse(admin) : admin) as Admin;
    }

    async function storedCollectionAdmin(): Promise<Admin> {
      const stored = await (instance as TestNextly)
        .getService("collectionRegistryService")
        .getCollectionBySlug("cases");
      return parsed(stored?.admin);
    }

    it("writes a collection's group as shown, in the file and the registry", async () => {
      await boot();
      await createCollection({});

      await updateCollection({ icon: "Box", group: " Online Shop " });

      expect(writtenAdmin("collections")).toMatchObject({
        group: "Online Shop",
      });
      expect(await storedCollectionAdmin()).toMatchObject({
        group: "Online Shop",
      });
    });

    it("writes back a collection's older sidebarGroup as group", async () => {
      await boot();
      await createCollection({ sidebarGroup: "shop" });

      await updateCollection({ icon: "Box", group: "Shop" });

      for (const admin of [
        writtenAdmin("collections"),
        await storedCollectionAdmin(),
      ]) {
        expect(admin).toMatchObject({ group: "Shop" });
        expect(admin).not.toHaveProperty("sidebarGroup");
      }
    });

    it("saves a cleared collection group as none", async () => {
      await boot();
      await createCollection({ group: "Shop" });

      await updateCollection({ icon: "Box", group: "" });

      for (const admin of [
        writtenAdmin("collections"),
        await storedCollectionAdmin(),
      ]) {
        expect(admin).toMatchObject({ icon: "Box" });
        expect(admin).not.toHaveProperty("group");
      }
    });

    // The admin's own save of a Single's settings: the Schema Builder's update,
    // through the route every site serves.
    it("writes back a Single's older sidebarGroup as group through the Builder's update", async () => {
      const nextly = await boot();
      await dispatchSingles(
        "createSingle",
        {},
        {
          slug: "cases",
          label: "Cases",
          fields,
          admin: { icon: "Box", sidebarGroup: "shop" },
        }
      );

      await dispatchSingles(
        "updateSingleSchema",
        { slug: "cases" },
        { admin: { group: " Shop " } }
      );

      const stored = await nextly
        .getService("singleRegistryService")
        .getSingleBySlug("cases");
      for (const admin of [writtenAdmin("singles"), parsed(stored?.admin)]) {
        expect(admin).toMatchObject({ group: "Shop", icon: "Box" });
        expect(admin).not.toHaveProperty("sidebarGroup");
      }
    });

    it("writes back a Single's older sidebarGroup as group through the route a site mounts itself", async () => {
      const nextly = await boot();
      await dispatchSingles(
        "createSingle",
        {},
        {
          slug: "cases",
          label: "Cases",
          fields,
          admin: { icon: "Box", sidebarGroup: "shop" },
        }
      );
      const founder = await (
        nextly.nextly as unknown as {
          users: {
            create: (a: {
              data: Record<string, unknown>;
            }) => Promise<{ item: { id: string } }>;
          };
        }
      ).users.create({
        data: {
          email: "founder@example.com",
          password: "Password123!",
          name: "Founder",
          isActive: true,
        },
      });
      const token = await signAccessToken(
        buildClaims({
          userId: String(founder.item.id),
          email: "founder@example.com",
          name: "Founder",
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET as string
      );

      const response = await patchSingleSchema(
        new Request("http://localhost/api/singles/cases/schema", {
          method: "PATCH",
          headers: {
            cookie: `nextly_session=${token}`,
            // From the app's own origin, as the admin's write comes.
            origin: "http://localhost",
            "content-type": "application/json",
          },
          body: JSON.stringify({ admin: { icon: "Box", group: " Shop " } }),
        }),
        { params: Promise.resolve({ slug: "cases" }) }
      );
      expect(response.status, await response.clone().text()).toBe(200);

      const stored = await nextly
        .getService("singleRegistryService")
        .getSingleBySlug("cases");
      const admin = parsed(stored?.admin);
      expect(admin).toMatchObject({ group: "Shop", icon: "Box" });
      expect(admin).not.toHaveProperty("sidebarGroup");
    });
  }
);
