/**
 * A page's own header on a site with more than one language, with the
 * plugin's own components collection. A component's text fields (its title)
 * hold a value per language, but its blocks, the header every page draws,
 * are one value for all of them. So the copy holds that same header in
 * every language: an author editing German gets the header they were
 * looking at, with no blocks to carry per language.
 *
 * @module __tests__/own-header-languages.integration.test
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
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import {
  LAYOUT_NEW_ROUTE_PATH,
  type MadeOwnHeader,
} from "../layout-writes-contract";
import { pageBuilder } from "../plugin";

import { PAGE_EDITOR_PERMISSIONS } from "./page-editor-permissions";

/** The Direct API calls this suite makes, trusted. */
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
  update(args: {
    collection: string;
    id: string;
    data: Record<string, unknown>;
    locale?: string;
    overrideAccess: true;
  }): Promise<unknown>;
  find(args: {
    collection: string;
    where?: Record<string, unknown>;
    status?: string;
    locale?: string;
    fallbackLocale?: string | false;
    depth?: number;
    overrideAccess: true;
  }): Promise<{ items: Record<string, unknown>[] }>;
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

/** One POST to a plugin route through core's handler, as `key`. */
async function post(path: string, key: string, body: unknown) {
  const handlers = createDynamicHandlers();
  const segments = [
    "plugins",
    ...PAGE_BUILDER_PLUGIN_NAME.split("/"),
    ...path.slice(1).split("/"),
  ];
  const request = new Request(
    `http://localhost/api/${segments.map(encodeURIComponent).join("/")}`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }
  );
  return handlers.POST(request, {
    params: Promise.resolve({ params: segments }),
  });
}

/** A stored blocks document, whatever form the dialect hands it back in. */
function documentOf(value: unknown): { nodes: unknown[] } {
  return (typeof value === "string" ? JSON.parse(value) : value) as {
    nodes: unknown[];
  };
}

/** The site header's blocks: one text block, told apart from the starter's. */
const HEADER = {
  formatVersion: 1,
  kind: "component",
  nodes: [
    { id: "n1", type: "core/text", version: 1, props: { text: "Willkommen" } },
  ],
};

const SLUGS = {
  layouts: LAYOUTS_SLUG,
  settings: PAGE_BUILDER_SETTINGS_SLUG,
} as const;

describe.each(getConfiguredTestDialects())(
  "a page's own header on a site in several languages (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let direct: Direct;
    let maker = "";
    let siteHeader = "";

    /** A component's published row in `locale`, with no fallback. */
    async function componentIn(
      id: string,
      locale: string
    ): Promise<Record<string, unknown> | undefined> {
      return (
        await direct.find({
          collection: "components",
          where: { id: { equals: id } },
          status: "published",
          locale,
          fallbackLocale: false,
          depth: 0,
          overrideAccess: true,
        })
      ).items[0];
    }

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        seedPublic: true,
        plugins: [pageBuilder()],
        localization: { locales: ["en", "de"], defaultLocale: "en" },
      } as never);
      direct = t.nextly as unknown as Direct;
      const owner = await direct.users.create({
        data: {
          email: "owner@example.com",
          password: "Password123!",
          name: "Owner",
          isActive: true,
        },
      });
      const seeded = await direct.permissions.find({ limit: 500 });
      const permissionIds = [
        "read-layouts",
        "read-components",
        "create-layouts",
        "publish-layouts",
        "create-components",
        "publish-components",
        "update-components",
        ...PAGE_EDITOR_PERMISSIONS,
      ].map(slug => {
        const found = seeded.items.find(item => item.slug === slug);
        if (found === undefined) throw new Error(`${slug} is not seeded`);
        return found.id;
      });
      const role = await direct.roles.create({
        data: { name: "Maker", slug: "oh-languages-maker", permissionIds },
      });
      const keys = t.getService("apiKeyService") as unknown as ApiKeys;
      maker = (
        await keys.createApiKey(owner.item.id, {
          name: "maker",
          tokenType: "role-based",
          roleId: role.item.id,
          expiresIn: "unlimited",
        })
      ).key;

      // The boot seeds the default and its starter header without awaiting
      // them; wait for the header.
      for (let tries = 0; tries < 120 && siteHeader === ""; tries += 1) {
        const { defaultLayout } = await readLayoutSettings(
          t.nextly as unknown as DefaultLayoutDirectApi,
          SLUGS
        );
        if (defaultLayout !== null) {
          const set = (
            await direct.find({
              collection: LAYOUTS_SLUG,
              where: { id: { equals: defaultLayout } },
              status: "published",
              depth: 0,
              overrideAccess: true,
            })
          ).items[0];
          const raw = set?.areas;
          const rows = (typeof raw === "string" ? JSON.parse(raw) : raw) as
            | { area: string; component: unknown }[]
            | undefined;
          const header = rows?.find(row => row.area === "header")?.component;
          if (header !== undefined && header !== null) {
            siteHeader = String(
              typeof header === "object"
                ? (header as { id: unknown }).id
                : header
            );
          }
        }
        if (siteHeader === "") {
          await new Promise(resolve => setTimeout(resolve, 250));
        }
      }
      if (siteHeader === "") throw new Error("the site header never came");

      // The site header's blocks, one block, written in English.
      await direct.update({
        collection: "components",
        id: siteHeader,
        locale: "en",
        data: {
          content: HEADER,
          status: "published",
          _overwrite: true,
        },
        overrideAccess: true,
      });
      // Its German title, which is German's alone.
      await direct.update({
        collection: "components",
        id: siteHeader,
        locale: "de",
        data: { title: "Kopfzeile", status: "published", _overwrite: true },
        overrideAccess: true,
      });
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
    });

    it("draws one header in every language, and copies it into each", async () => {
      const english = await componentIn(siteHeader, "en");
      const german = await componentIn(siteHeader, "de");
      // The title is per language: the German write changed German only.
      expect(english?.title).not.toBe("Kopfzeile");
      expect(german?.title).toBe("Kopfzeile");
      // The blocks are one value: German reads English's, with no fallback.
      expect(documentOf(english?.content).nodes).toHaveLength(1);
      expect(documentOf(german?.content)).toEqual(documentOf(english?.content));

      const response = await post(LAYOUT_NEW_ROUTE_PATH, maker, {
        title: "Preise",
        start: "own-header",
      });
      expect(response.status, await response.clone().text()).toBe(201);
      const made = ((await response.json()) as { item: MadeOwnHeader }).item;
      // The copy draws the same header in both languages.
      for (const locale of ["en", "de"]) {
        const copy = await componentIn(made.header.id, locale);
        expect(documentOf(copy?.content)).toEqual(documentOf(english?.content));
      }
      expect((await componentIn(made.header.id, "en"))?.title).toBe(
        "Preise header"
      );
    });
  }
);
