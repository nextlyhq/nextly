/**
 * A page's own header, made from its "Header & footer" menu, as an author
 * reaches it: through core's request handler, with a real API key per role,
 * against a real database.
 *
 * The unit suite pins the order of the writes. This pins what they mean: the
 * new header & footer is published, named after the page, its header a new
 * component copied from the site header and its footer the site's own; the
 * site default is unchanged, as published and as saved; no page names the
 * new one until that page's own Save, so every other page keeps the site
 * header; and a caller without the rights to make and publish both a set
 * and a component is refused with nothing made.
 *
 * @module __tests__/own-header.integration.test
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
  update(args: {
    collection: string;
    id: string;
    data: Record<string, unknown>;
    draft?: boolean;
    overrideAccess: true;
  }): Promise<unknown>;
  find(args: {
    collection: string;
    where?: Record<string, unknown>;
    status?: string;
    depth?: number;
    overrideAccess: true;
  }): Promise<{ items: Record<string, unknown>[] }>;
  findByID(args: {
    collection: string;
    id: string;
    status?: string;
    draft?: boolean;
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
function blocksOf(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value;
}

let rolesMade = 0;

const SLUGS = {
  layouts: LAYOUTS_SLUG,
  settings: PAGE_BUILDER_SETTINGS_SLUG,
} as const;

describe.each(getConfiguredTestDialects())(
  "a page's own header (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let direct: Direct;
    /** May make and publish sets and components. */
    let maker = "";
    /** The maker's rights except publishing components. */
    let noComponentPublish = "";
    /** The maker's rights except making sets. */
    let noSetCreate = "";
    /** The maker's rights except publishing sets. */
    let noSetPublish = "";
    /** The maker's rights except making components. */
    let noComponentCreate = "";
    let siteDefault = "";
    const pages = { pricing: "", about: "" };

    const settingsApi = () => t.nextly as unknown as DefaultLayoutDirectApi;

    /** A set's row: its published version, or as saved. */
    async function setRow(
      id: string,
      as: "published" | "saved"
    ): Promise<Record<string, unknown> | undefined> {
      if (as === "published") {
        return (
          await direct.find({
            collection: LAYOUTS_SLUG,
            where: { id: { equals: id } },
            status: "published",
            depth: 0,
            overrideAccess: true,
          })
        ).items[0];
      }
      return (
        (await direct.findByID({
          collection: LAYOUTS_SLUG,
          id,
          status: "all",
          draft: true,
          depth: 0,
          overrideAccess: true,
        })) ?? undefined
      );
    }

    /** The areas a set names, by area. */
    async function areasOf(
      id: string,
      as: "published" | "saved" = "published"
    ): Promise<Record<string, string>> {
      const row = await setRow(id, as);
      const rows = (
        typeof row?.areas === "string" ? JSON.parse(row.areas) : row?.areas
      ) as { area: string; component: unknown }[];
      return Object.fromEntries(
        rows.map(entry => [entry.area, String(entry.component)])
      );
    }

    async function setIds(): Promise<string[]> {
      const found = await direct.find({
        collection: LAYOUTS_SLUG,
        status: "all",
        depth: 0,
        overrideAccess: true,
      });
      return found.items.map(row => String(row.id)).sort();
    }

    async function componentIds(): Promise<string[]> {
      const found = await direct.find({
        collection: "components",
        status: "all",
        depth: 0,
        overrideAccess: true,
      });
      return found.items.map(row => String(row.id)).sort();
    }

    /** What a page stores of its header & footer. */
    async function choiceOf(id: string): Promise<unknown> {
      const row = await direct.findByID({
        collection: "pages",
        id,
        status: "all",
        draft: true,
        depth: 0,
        overrideAccess: true,
      });
      return row?.layout ?? null;
    }

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        seedPublic: true,
        plugins: [pageBuilder()],
      });
      direct = t.nextly as unknown as Direct;
      const owner = await direct.users.create({
        data: {
          email: "owner@example.com",
          password: "Password123!",
          name: "Owner",
          isActive: true,
        },
      });
      const seeded = await direct.permissions.find({ limit: 1000 });
      async function keyHolding(slugs: string[]): Promise<string> {
        rolesMade += 1;
        const tag = `oh-${rolesMade}`;
        const permissionIds = slugs.map(slug => {
          const found = seeded.items.find(item => item.slug === slug);
          if (found === undefined) {
            throw new Error(`${slug} is not seeded, so a role grants nothing`);
          }
          return found.id;
        });
        const role = await direct.roles.create({
          data: { name: `Role ${tag}`, slug: `r-${tag}`, permissionIds },
        });
        const keys = t.getService("apiKeyService") as unknown as ApiKeys;
        return (
          await keys.createApiKey(owner.item.id, {
            name: `key ${tag}`,
            tokenType: "role-based",
            roleId: role.item.id,
            expiresIn: "unlimited",
          })
        ).key;
      }
      const reads = [
        "read-layouts",
        "read-components",
        ...PAGE_EDITOR_PERMISSIONS,
      ];
      const sets = ["create-layouts", "publish-layouts"];
      const components = ["create-components", "publish-components"];
      maker = await keyHolding([...reads, ...sets, ...components]);
      noComponentPublish = await keyHolding([
        ...reads,
        ...sets,
        "create-components",
      ]);
      noSetCreate = await keyHolding([
        ...reads,
        "publish-layouts",
        ...components,
      ]);
      noSetPublish = await keyHolding([
        ...reads,
        "create-layouts",
        ...components,
      ]);
      noComponentCreate = await keyHolding([
        ...reads,
        ...sets,
        "publish-components",
      ]);

      // The boot seeds the default without awaiting it; wait for it, and for
      // its starter header and footer to fill it.
      for (let tries = 0; tries < 120; tries += 1) {
        const { defaultLayout } = await readLayoutSettings(
          settingsApi(),
          SLUGS
        );
        if (defaultLayout !== null) {
          const areas = await areasOf(defaultLayout).catch(() => ({}));
          if ("header" in areas && "footer" in areas) {
            siteDefault = defaultLayout;
            break;
          }
        }
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      if (siteDefault === "") throw new Error("the site default never filled");
      for (const slug of ["pricing", "about"] as const) {
        pages[slug] = String(
          (
            await direct.create({
              collection: "pages",
              data: { title: slug, slug, status: "published" },
              overrideAccess: true,
            })
          ).item.id
        );
      }
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
    });

    it("refuses a caller missing any one of the four rights, making nothing", async () => {
      const setsBefore = await setIds();
      const componentsBefore = await componentIds();
      for (const key of [
        noComponentPublish,
        noComponentCreate,
        noSetCreate,
        noSetPublish,
      ]) {
        const response = await post(LAYOUT_NEW_ROUTE_PATH, key, {
          title: "Pricing",
          start: "own-header",
        });
        expect(response.status, await response.clone().text()).toBe(403);
      }
      expect(await setIds()).toEqual(setsBefore);
      expect(await componentIds()).toEqual(componentsBefore);
    });

    it("makes a published header & footer named after the page, its header a copy, the footer the site's, and leaves the site default and every page as they were", async () => {
      const defaultPublished = await areasOf(siteDefault);
      const defaultSaved = await setRow(siteDefault, "saved");
      // The site header's published blocks, then a saved draft of it that
      // differs, so a copy made from the draft would not match.
      const HEADER_BLOCKS = {
        formatVersion: 1,
        kind: "component",
        nodes: [
          { id: "t1", type: "core/text", version: 1, props: { text: "Live" } },
        ],
      };
      await direct.update({
        collection: "components",
        id: defaultPublished.header ?? "",
        data: { content: HEADER_BLOCKS, status: "published", _overwrite: true },
        overrideAccess: true,
      });
      await direct.update({
        collection: "components",
        id: defaultPublished.header ?? "",
        data: {
          content: { ...HEADER_BLOCKS, nodes: [] },

          _overwrite: true,
        },
        draft: true,
        overrideAccess: true,
      });
      const sourceDraft = await direct.findByID({
        collection: "components",
        id: defaultPublished.header ?? "",
        status: "all",
        draft: true,
        depth: 0,
        overrideAccess: true,
      });
      // CONTROL: the draft and the published blocks differ.
      expect(blocksOf(sourceDraft?.content)).not.toEqual(HEADER_BLOCKS);
      const response = await post(LAYOUT_NEW_ROUTE_PATH, maker, {
        title: "Pricing",
        start: "own-header",
      });
      expect(response.status, await response.clone().text()).toBe(201);
      const made = ((await response.json()) as { item: MadeOwnHeader }).item;
      expect(made.title).toBe("Pricing");
      expect(made.header.title).toBe("Pricing header");

      const own = await setRow(made.id, "published");
      expect(own?.status).toBe("published");
      expect(await areasOf(made.id)).toEqual({
        header: made.header.id,
        footer: defaultPublished.footer,
      });
      expect(made.header.id).not.toBe(defaultPublished.header);
      const copy = (
        await direct.find({
          collection: "components",
          where: { id: { equals: made.header.id } },
          status: "published",
          depth: 0,
          overrideAccess: true,
        })
      ).items[0];
      expect(copy?.title).toBe("Pricing header");
      // A copy of what visitors see: the site header's published blocks.
      expect(blocksOf(copy?.content)).toEqual(HEADER_BLOCKS);

      // The site default, published and saved, is as it was.
      expect(await areasOf(siteDefault)).toEqual(defaultPublished);
      expect(await setRow(siteDefault, "saved")).toEqual(defaultSaved);
      expect(
        (await readLayoutSettings(settingsApi(), SLUGS)).defaultLayout
      ).toBe(siteDefault);
      // No page names it until its own Save: visitors see no change.
      expect(await choiceOf(pages.pricing)).toBeNull();
      expect(await choiceOf(pages.about)).toBeNull();

      // The page's Save stores the choice; the other pages keep the site's.
      await direct.update({
        collection: "pages",
        id: pages.pricing,
        data: { layout: made.id, _overwrite: true },
        overrideAccess: true,
      });
      expect(String(await choiceOf(pages.pricing))).toBe(made.id);
      expect(await choiceOf(pages.about)).toBeNull();
      expect(await areasOf(siteDefault)).toEqual(defaultPublished);
    });
  }
);
