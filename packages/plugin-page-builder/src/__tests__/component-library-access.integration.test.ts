/**
 * The component library as an author reaches it: through core's request
 * handler, with a real API key per role, against a real database.
 *
 * This read is the one catalogue the editor offers components from: the Add
 * panel's "Your components" group, the editor's search and the Components
 * panel are all handed its rows. So a component this answer leaves out is
 * offered nowhere, and what is pinned here is the line between the two
 * callers: one holding the collection's read permission is listed the
 * site's components, and one without it who may only read a page is given
 * the PUBLISHED definitions alone, so the page they look at view-only draws
 * as it does on the site: no draft, and no component never published. One
 * who may read neither is refused, so none reaches any of the three.
 *
 * @module __tests__/component-library-access.integration.test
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

import { COMPONENTS_SLUG } from "../collections/components";
import {
  COMPONENT_LIBRARY_ROUTE_PATH,
  PAGE_BUILDER_PLUGIN_NAME,
  type ComponentLibraryResponse,
} from "../library-contract";
import { pageBuilder } from "../plugin";

/** The Direct API calls this suite makes staff and content with. */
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
    overrideAccess?: boolean;
  }): Promise<{ item: { id: string | number } }>;
  update(args: {
    collection: string;
    id: string;
    data: Record<string, unknown>;
    overrideAccess?: boolean;
  }): Promise<unknown>;
  findByID(args: {
    collection: string;
    id: string;
    overrideAccess?: boolean;
    status?: "all";
  }): Promise<Record<string, unknown>>;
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

/** The route's own path segments under the dispatcher. */
const SEGMENTS = [
  "plugins",
  ...PAGE_BUILDER_PLUGIN_NAME.split("/"),
  ...COMPONENT_LIBRARY_ROUTE_PATH.slice(1).split("/"),
];

/** One request to the library through core's handler, as `key`. */
async function ask(key: string): Promise<Response> {
  const handlers = createDynamicHandlers();
  const request = new Request(`http://localhost/api/${SEGMENTS.join("/")}`, {
    method: "GET",
    headers: { authorization: `Bearer ${key}` },
  });
  return handlers.GET(request, {
    params: Promise.resolve({ params: SEGMENTS }),
  });
}

/** A component definition with one heading, as an author saves one. */
function definition(text: string): Record<string, unknown> {
  return {
    formatVersion: 1,
    kind: "component",
    nodes: [
      {
        id: "root",
        type: "core/heading",
        version: 1,
        props: { text, level: "h2" },
      },
    ],
  };
}

describe.each(getConfiguredTestDialects())(
  "the component library, read as an author (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    /** Reads pages and components. */
    let reader = "";
    /** Reads pages and not components: someone who may only look at a page. */
    let outsider = "";
    /** Reads nothing the builder opens, nor components. */
    let stranger = "";
    /** The published component given a working draft. */
    let promoId = "";

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        // A site drawing its header and footer in code: its library holds
        // only the components the cases make, no starter header or footer.
        plugins: [pageBuilder({ siteHeaderFooter: "code" })],
      });
      const direct = t.nextly as unknown as Direct;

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
        const ids = slugs.map(slug => {
          const found = seeded.items.find(item => item.slug === slug);
          if (found === undefined) {
            throw new Error(`${slug} is not seeded, so a role grants nothing`);
          }
          return found.id;
        });
        const role = await direct.roles.create({
          data: {
            name: `Role ${slugs.join(" ")}`,
            slug: `r-${slugs.join("-")}`,
            permissionIds: ids,
          },
        });
        const keys = t.getService("apiKeyService") as unknown as ApiKeys;
        const { key } = await keys.createApiKey(owner.item.id, {
          name: `key ${slugs.join(" ")}`,
          tokenType: "role-based",
          roleId: role.item.id,
          expiresIn: "unlimited",
        });
        return key;
      }

      reader = await keyHolding(["read-pages", `read-${COMPONENTS_SLUG}`]);
      outsider = await keyHolding(["read-pages"]);
      // Holds a read of something the builder never opens: its usage index.
      stranger = await keyHolding(["read-nx_pb_class_usage"]);

      for (const [title, slug] of [
        ["Promo card", "promo-card"],
        ["Call to action", "call-to-action"],
      ]) {
        const made = await direct.create({
          collection: COMPONENTS_SLUG,
          data: {
            title,
            slug,
            status: "published",
            content: definition(title),
          },
          overrideAccess: true,
        });
        if (slug === "promo-card") promoId = String(made.item.id);
      }
      // A working draft over the published promo card, as an author saves
      // one: a save of the live document naming no status.
      await direct.update({
        collection: COMPONENTS_SLUG,
        id: promoId,
        data: { content: definition("Draft wording"), _overwrite: true },
        overrideAccess: true,
      });
      // A component never published.
      await direct.create({
        collection: COMPONENTS_SLUG,
        data: {
          title: "Unpublished banner",
          slug: "unpublished-banner",
          status: "draft",
          content: definition("Unpublished banner"),
        },
        overrideAccess: true,
      });
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
    });

    it("lists the site's components to an author who may read them", async () => {
      const response = await ask(reader);
      expect(response.status, await response.clone().text()).toBe(200);
      const body = (await response.json()) as ComponentLibraryResponse;

      // Every state they may read: the never-published one too, as before.
      expect(body.items.map(item => item.title)).toEqual(
        expect.arrayContaining(["Call to action", "Promo card"])
      );
    });

    it("gives someone who may only read pages the published definitions, to draw the page", async () => {
      const response = await ask(outsider);
      expect(response.status, await response.clone().text()).toBe(200);
      const body = (await response.json()) as ComponentLibraryResponse;

      // What a placed component on their page draws from.
      expect(body.items.map(item => item.title).sort()).toEqual([
        "Call to action",
        "Promo card",
      ]);
      const text = JSON.stringify(body);
      // The published wording, not the working draft over it, and no
      // component never published.
      expect(text).toContain("Promo card");
      expect(text).not.toContain("Draft wording");
      expect(text).not.toContain("Unpublished banner");
    });

    it("refuses someone who may read nothing the builder opens", async () => {
      const response = await ask(stranger);

      expect(response.status).toBe(403);
      const text = await response.text();
      expect(text).not.toContain("Promo card");
      expect(text).not.toContain("Call to action");
    });

    it("still refuses a write to a component by someone who may only read pages", async () => {
      const handlers = createDynamicHandlers();
      const segments = ["collections", COMPONENTS_SLUG, "entries", promoId];
      const response = await handlers.PATCH(
        new Request(`http://localhost/api/${segments.join("/")}`, {
          method: "PATCH",
          headers: {
            authorization: `Bearer ${outsider}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ title: "Changed", _overwrite: true }),
        }),
        { params: Promise.resolve({ params: segments }) }
      );
      expect(response.ok, await response.clone().text()).toBe(false);
      const stored = await (t.nextly as unknown as Direct).findByID({
        collection: COMPONENTS_SLUG,
        id: promoId,
        overrideAccess: true,
        status: "all",
      });
      expect(stored.title).toBe("Promo card");
    });
  }
);
