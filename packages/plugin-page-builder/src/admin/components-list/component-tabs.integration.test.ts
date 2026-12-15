/**
 * The Components list's tabs against a real database, through core's own
 * entries routes, read with a real API key: each tab's filter is one the
 * list's REST read accepts, its count is what that read lists (drafts
 * included, as the admin's list shows them), and All, Headers, Footers and
 * Other cover every component exactly once, whether its "Use as" is a
 * header, a footer, cleared back to Anywhere (empty) or never set.
 *
 * @module admin/components-list/component-tabs.integration.test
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

import { COMPONENTS_SLUG } from "../../collections/components";
import { pageBuilder } from "../../plugin";

import {
  COMPONENT_TABS,
  componentTabWhere,
  WHERE_PARAM,
  type ComponentTab,
} from "./use-as-tabs";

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

/** The site's components: title, its "Use as" (absent: never set), status. */
const SITE: readonly {
  readonly title: string;
  readonly area?: string;
  readonly status: "published" | "draft";
}[] = [
  { title: "Site header", area: "header", status: "published" },
  { title: "Promo header", area: "header", status: "draft" },
  { title: "Site footer", area: "footer", status: "published" },
  { title: "Feature card", area: "", status: "published" },
  { title: "Call to action", status: "draft" },
];

/** What each tab lists, by title, as a person reads the list. */
const LISTED: Readonly<Record<ComponentTab, readonly string[]>> = {
  all: SITE.map(component => component.title),
  headers: ["Site header", "Promo header"],
  footers: ["Site footer"],
  other: ["Feature card", "Call to action"],
};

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

/** One GET through core's handler as `key`, of the components' `path`. */
async function read(
  key: string,
  path: "entries" | "entries/count",
  tab: ComponentTab
): Promise<Response> {
  const handlers = createDynamicHandlers();
  const query = new URLSearchParams({ status: "all", limit: "50" });
  const where = componentTabWhere(tab);
  if (where !== undefined) query.set(WHERE_PARAM, JSON.stringify(where));
  const segments = ["collections", COMPONENTS_SLUG, ...path.split("/")];
  const request = new Request(
    `http://localhost/api/${segments.join("/")}?${query.toString()}`,
    { method: "GET", headers: { authorization: `Bearer ${key}` } }
  );
  return handlers.GET(request, {
    params: Promise.resolve({ params: segments }),
  });
}

describe.each(getConfiguredTestDialects())(
  "the Components list's tabs (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    /** Reads components and nothing else. */
    let reader = "";

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        // A site drawing its header and footer in code: no starter header or
        // footer is added, so the components are exactly the ones below.
        plugins: [pageBuilder({ siteHeaderFooter: "code" })],
      });
      const direct = t.nextly as unknown as Direct;
      const owner = await direct.users.create({
        data: {
          email: "owner@example.com",
          password: "Password123!",
          name: "Owner",
          isActive: true,
        },
      });
      const seeded = await direct.permissions.find({ limit: 500 });
      const readComponents = seeded.items.find(
        item => item.slug === `read-${COMPONENTS_SLUG}`
      );
      if (readComponents === undefined) {
        throw new Error("read-components is not seeded");
      }
      const role = await direct.roles.create({
        data: {
          name: "Component reader",
          slug: "component-reader",
          permissionIds: [readComponents.id],
        },
      });
      const keys = t.getService("apiKeyService") as unknown as ApiKeys;
      reader = (
        await keys.createApiKey(owner.item.id, {
          name: "component reader",
          tokenType: "role-based",
          roleId: role.item.id,
          expiresIn: "unlimited",
        })
      ).key;

      for (const [index, component] of SITE.entries()) {
        await direct.create({
          collection: COMPONENTS_SLUG,
          data: {
            title: component.title,
            slug: `component-${index}`,
            status: component.status,
            content: definition(component.title),
            ...(component.area === undefined ? {} : { area: component.area }),
          },
          overrideAccess: true,
        });
      }
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
    });

    it.each(COMPONENT_TABS)(
      "lists and counts the %s tab's components, drafts included",
      async tab => {
        const listed = await read(reader, "entries", tab);
        expect(listed.status, await listed.clone().text()).toBe(200);
        const body = (await listed.json()) as {
          items: { title: string }[];
        };
        expect(body.items.map(item => item.title).sort()).toEqual(
          [...LISTED[tab]].sort()
        );

        const counted = await read(reader, "entries/count", tab);
        expect(counted.status, await counted.clone().text()).toBe(200);
        expect(await counted.json()).toEqual({ total: LISTED[tab].length });
      }
    );

    it("lists every component under exactly one of Headers, Footers and Other", () => {
      const sorted = [
        ...LISTED.headers,
        ...LISTED.footers,
        ...LISTED.other,
      ].sort();
      expect(sorted).toEqual([...LISTED.all].sort());
    });
  }
);
