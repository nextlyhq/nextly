/**
 * The list of components marked for an area, as a page's Header and Footer
 * rows reach it: through core's request handler, with a real API key per
 * role, against a real database. It holds only the published components
 * marked for the area, by title, with their pictures when asked, and refuses
 * a caller who may not read components.
 *
 * @module __tests__/layout-area.integration.test
 */

// Read once, when the harness validates its environment; API keys are signed
// with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { createDynamicHandlers } from "nextly/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LAYOUTS_SLUG } from "../collections/layouts";
import { PAGE_BUILDER_SETTINGS_SLUG } from "../default-layout/settings-single";
import {
  readLayoutSettings,
  type DefaultLayoutDirectApi,
} from "../default-layout/store";
import {
  areaComponentsPath,
  type AreaComponentsResponse,
} from "../layout-area-contract";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilder } from "../plugin";

import { PAGE_EDITOR_PERMISSIONS } from "./page-editor-permissions";

/** The Direct API calls this suite makes staff and content with, trusted. */
interface Direct {
  users: {
    create(args: {
      data: Record<string, unknown>;
    }): Promise<{ item: { id: string } }>;
  };
  permissions: {
    find(args: {
      limit: number;
    }): Promise<{ items: { id: string; slug: string }[] }>;
  };
  roles: {
    create(args: {
      data: Record<string, unknown>;
    }): Promise<{ item: { id: string } }>;
  };
  create(args: {
    collection: string;
    data: Record<string, unknown>;
    overrideAccess: true;
  }): Promise<{ item: { id: string | number } }>;
  findByID(args: {
    collection: string;
    id: string;
    depth?: number;
    overrideAccess: true;
  }): Promise<Record<string, unknown> | null>;
}

interface ApiKeys {
  createApiKey(
    userId: string,
    input: {
      name: string;
      tokenType: string;
      roleId?: string;
      expiresIn: string;
    }
  ): Promise<{ key: string }>;
}

/** One request to a plugin route through core's handler, as `key`. */
async function ask(
  method: "GET",
  path: string,
  key: string
): Promise<Response> {
  const handlers = createDynamicHandlers();
  const [pathname = "", search = ""] = path.split("?");
  const segments = [
    "plugins",
    ...PAGE_BUILDER_PLUGIN_NAME.split("/"),
    ...pathname.slice(1).split("/").map(decodeURIComponent),
  ];
  const request = new Request(
    `http://localhost/api/${segments.map(encodeURIComponent).join("/")}${search === "" ? "" : `?${search}`}`,
    {
      method,
      headers: { authorization: `Bearer ${key}` },
    }
  );
  return handlers[method](request, {
    params: Promise.resolve({ params: segments }),
  });
}

/** How many roles this file has made, for names that stay short. */
let rolesMade = 0;

const idOf = (created: { item: { id: string | number } }) =>
  String(created.item.id);

const SLUGS = {
  layouts: LAYOUTS_SLUG,
  settings: PAGE_BUILDER_SETTINGS_SLUG,
} as const;

describe.each(getConfiguredTestDialects())(
  "the area components route (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let direct: Direct;
    /** May read components. */
    let chooser = "";
    /** May read pages, but not components. */
    let noComponents = "";
    const ids = {
      starterHeader: "",
      ridgeline: "",
    };
    /** The seed's own starter header and footer, which every list holds. */
    const seedStarters = new Set<string>();

    async function component(
      slug: string,
      area: "header" | "footer" | null,
      status: "published" | "draft"
    ): Promise<string> {
      return idOf(
        await direct.create({
          collection: "components",
          data: {
            title: slug,
            slug,
            ...(area === null ? {} : { area }),
            content: { formatVersion: 1, kind: "component", nodes: [] },
            status,
          },
          overrideAccess: true,
        })
      );
    }

    /** The Direct API as the site's settings are read. */
    const settingsApi = () => t.nextly as unknown as DefaultLayoutDirectApi;

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        seedPublic: true,
        plugins: [pageBuilder()],
      });
      direct = t.nextly as unknown as Direct;

      // The first user is the super-admin every key is minted by; a key may
      // hold no more than its owner does.
      const owner = await direct.users.create({
        data: {
          email: "owner@example.com",
          password: "Password123!",
          name: "Owner",
          isActive: true,
        },
      });
      const seeded = await direct.permissions.find({ limit: 500 });

      /** A key whose role holds exactly the permissions named. */
      async function keyHolding(slugs: string[]): Promise<string> {
        rolesMade += 1;
        const roleTag = `la-${rolesMade}`;
        const permissionIds = slugs.map(slug => {
          const found = seeded.items.find(item => item.slug === slug);
          if (found === undefined) {
            throw new Error(`${slug} is not seeded, so a role grants nothing`);
          }
          return found.id;
        });
        const role = await direct.roles.create({
          data: {
            name: `Role ${roleTag}`,
            slug: `r-${roleTag}`,
            permissionIds,
          },
        });
        const keys = t.getService("apiKeyService") as unknown as ApiKeys;
        const { key } = await keys.createApiKey(owner.item.id, {
          name: `key ${roleTag}`,
          tokenType: "role-based",
          roleId: role.item.id,
          expiresIn: "unlimited",
        });
        return key;
      }

      chooser = await keyHolding([
        "read-components",
        ...PAGE_EDITOR_PERMISSIONS,
      ]);
      noComponents = await keyHolding([...PAGE_EDITOR_PERMISSIONS]);

      ids.starterHeader = await component("starter-h", "header", "published");
      await component("starter-f", "footer", "published");
      ids.ridgeline = await component("ridgeline", "header", "published");
      await component("unfinished", "header", "draft");
      await component("anywhere", null, "published");
      await component("plain-f", "footer", "published");

      // The seeded default set's own starter header and footer: the boot
      // has finished its seed (`testing-after-start-seed`).
      const { seededLayout } = await readLayoutSettings(settingsApi(), SLUGS);
      const seed =
        seededLayout === null
          ? undefined
          : await direct.findByID({
              collection: LAYOUTS_SLUG,
              id: seededLayout,
              depth: 0,
              overrideAccess: true,
            });
      const rows = (
        typeof seed?.areas === "string" ? JSON.parse(seed.areas) : seed?.areas
      ) as { component: unknown }[] | undefined;
      for (const row of rows ?? []) seedStarters.add(String(row.component));
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
    });

    describe("the components marked for an area", () => {
      it("lists only the published ones marked for that area, by title, with their pictures when asked", async () => {
        const response = await ask(
          "GET",
          areaComponentsPath("header", { pictures: true }),
          chooser
        );
        expect(response.status, await response.clone().text()).toBe(200);
        const body = (await response.json()) as AreaComponentsResponse;
        const own = (items: AreaComponentsResponse["items"]) =>
          items.filter(item => !seedStarters.has(item.id));
        expect(own(body.items)).toEqual([
          { id: ids.ridgeline, title: "ridgeline" },
          { id: ids.starterHeader, title: "starter-h" },
        ]);
        expect(body.meta.more).toBe(false);
        expect(
          Object.keys(body.meta.definitions)
            .filter(id => !seedStarters.has(id))
            .sort()
        ).toEqual([ids.ridgeline, ids.starterHeader].sort());

        const footers = (await (
          await ask("GET", areaComponentsPath("footer"), chooser)
        ).json()) as AreaComponentsResponse;
        expect(own(footers.items).map(item => item.title)).toEqual([
          "plain-f",
          "starter-f",
        ]);
        // Not asked for pictures: none sent.
        expect(footers.meta.definitions).toEqual({});
      });

      it("refuses a caller who may not read components", async () => {
        const response = await ask(
          "GET",
          areaComponentsPath("header"),
          noComponents
        );
        expect(response.status).toBe(403);
      });
    });
  }
);
