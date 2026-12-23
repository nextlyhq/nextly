/**
 * The Design panel's newer writes, asked by a role that may edit pages and
 * read the site's design but not change it.
 *
 * Paste colors, moving several colors to a group, removing them, importing
 * colors into a chosen group, a new block style made from another, and the
 * starter spacing and radius added as one change each end in a write the
 * panel hides from such a role. Hiding a control is not the guard: the
 * server is. So each write is sent here to the endpoint the panel writes
 * through, the site style's section save, with a body of the shape that
 * action stores, through Nextly's own request handler with a signed
 * session:
 *
 * - by the role that may not change Design: refused as forbidden, with the
 *   stored site style unchanged byte for byte;
 * - then by a Design manager, as the control: stored, so the refusal above
 *   is about who asked and not about the write.
 *
 * The same refusals are asked of a person holding the seeded Author preset,
 * which carries the site style's reads and updates but no design switch: a
 * new Author reads Design read-only, and cannot publish a design change.
 *
 * The same role still reads the site style, which is what lets the panel
 * show all of it read-only. Run on every dialect the machine reaches.
 *
 * @module __tests__/design-permission.integration.test
 */

// Set before the harness boots: the routes verify the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import type { PluginDefinition } from "@nextlyhq/plugin-sdk";
import { ServiceContainer } from "nextly";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { roleRightSlug } from "../fields/role-rights";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilder } from "../plugin";
import { STARTER_DESIGN_VALUES } from "../site-style-starter";
import { DESIGN_CHANGES_PUBLISH_ROUTE_PATH } from "../site-style-drafts";
import { SITE_STYLE_SLUG } from "../site-style-storage";
import { USAGE_BACKFILL_JOB } from "../usage-backfill-job";

import { holding, sessionOf } from "./transfer-harness";

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);
const SINGLE = `singles/${SITE_STYLE_SLUG}`;
const VARIABLES = `plugins/${PAGE_BUILDER_PLUGIN_NAME}/variables`;

/**
 * May change the site's design: the Single's permissions and the role's
 * "Edit the design system" switch, which narrows them.
 */
const DESIGN_WITHOUT_SWITCH = ["read-site-style", "update-site-style"];
const DESIGN = [...DESIGN_WITHOUT_SWITCH, roleRightSlug("designSystem")];
/** Edits pages and reads the design, but may not change it. */
const AUTHOR = [
  "read-pages",
  "update-pages",
  "read-components",
  "read-site-style",
];

/** A color the site made, in a group. */
const colour = (slug: string, label: string, group: string, light: string) => ({
  name: `color.${slug}`,
  label,
  group,
  kind: "color",
  values: { light },
});

const SOURCE = [
  colour("source-1", "Source 1", "Source", "#204060"),
  colour("source-2", "Source 2", "Source", "#254463"),
  colour("source-3", "Source 3", "Source", "#2a4866"),
];
const TARGET = colour("target-1", "Target 1", "Target", "#aa3300");
const SITE_TOKENS = { tokens: [...SOURCE, TARGET] };

/** The built-in Outline button style's values, as the block supplies them. */
const OUTLINE_VALUES = {
  base: {
    base: {
      backgroundColor: "transparent",
      color: { $token: "color.primary" },
      border: {
        width: {
          blockStart: "1px",
          blockEnd: "1px",
          inlineStart: "1px",
          inlineEnd: "1px",
        },
        style: "solid",
        color: { $token: "color.primary" },
      },
    },
  },
};

/**
 * Each write, as the panel's action sends it: the whole section it changes,
 * built from the site's set as the test seeds it.
 */
const WRITES: readonly (readonly [string, Record<string, unknown>])[] = [
  [
    "Paste colors, five lines into a new group",
    {
      tokens: {
        tokens: [
          ...SITE_TOKENS.tokens,
          ...["#111111", "#222222", "#333333", "#444444", "#555555"].map(
            (light, at) =>
              colour(
                `color-${String(at + 1)}`,
                `Color ${String(at + 1)}`,
                "Pasted",
                light
              )
          ),
        ],
      },
      _overwrite: true,
    },
  ],
  [
    "Move to group, three chosen colors",
    {
      tokens: {
        tokens: [...SOURCE.map(each => ({ ...each, group: "Target" })), TARGET],
        order: [TARGET.name, ...SOURCE.map(each => each.name)],
      },
      _overwrite: true,
    },
  ],
  [
    "Import variables, its colors into a chosen group",
    {
      tokens: {
        tokens: [
          ...SITE_TOKENS.tokens,
          colour("brand-sky", "Brand sky", "Imported", "#38bdf8"),
          colour("brand-ink", "Brand ink", "Imported", "#0f172a"),
        ],
      },
      _overwrite: true,
    },
  ],
  [
    "Add the starter spacing and radius",
    {
      tokens: { tokens: [...SITE_TOKENS.tokens, ...STARTER_DESIGN_VALUES] },
      _overwrite: true,
    },
  ],
  [
    '+ New button style "Ghost", started from Outline',
    {
      classes: [
        {
          id: "design-permission-ghost",
          slug: "button-ghost",
          label: "Ghost",
          orderIndex: 100,
          blockType: "core/button",
          styles: OUTLINE_VALUES,
        },
      ],
      _overwrite: true,
    },
  ],
];

describe.each(getConfiguredTestDialects())(
  "the Design panel's writes and who may make them (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    /** The plugin's usage backfill, run once: a removal is judged on counted pages. */
    let countPages: () => Promise<unknown> = async () => undefined;

    async function boot(): Promise<TestNextly> {
      const plugin: PluginDefinition = pageBuilder();
      const job = plugin.contributes?.jobs?.find(
        entry => entry.slug === USAGE_BACKFILL_JOB
      );
      if (job === undefined)
        throw new Error("the page builder has no backfill");
      countPages = async () =>
        job.handler(
          null as never,
          {
            user: null,
            now: new Date(),
            deadline: new Date(Date.now() + 60_000),
            content: {},
          } as never
        );
      current = await createTestNextly({
        dialect,
        plugins: [plugin],
        seedPublic: true,
      });
      const t = current;
      // The site's first user is its owner, granted everything. Made first,
      // so every person below holds only what the test gives them.
      await t.nextly.users.create({
        email: "owner@example.com",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });
      await seed(t);
      return t;
    }

    /** The colors as the test starts them, and no block styles. */
    async function seed(t: TestNextly): Promise<void> {
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: { tokens: SITE_TOKENS, classes: [], _overwrite: true },
        overrideAccess: true,
      });
    }

    /** The stored variables and block styles, as text to compare whole. */
    async function stored(t: TestNextly): Promise<string> {
      const doc = (await t.nextly.findSingle({
        slug: SITE_STYLE_SLUG,
        overrideAccess: true,
      })) as Record<string, unknown> | null;
      const read = (raw: unknown) =>
        typeof raw === "string" ? JSON.parse(raw) : raw;
      return JSON.stringify({
        tokens: read(doc?.tokens),
        classes: read(doc?.classes),
      });
    }

    /** One request through the real dispatcher, as a browser would make it. */
    async function call(
      method: "GET" | "POST" | "PATCH",
      path: string,
      cookie: string,
      body?: unknown
    ): Promise<{ status: number; body: Record<string, unknown> }> {
      const params = path.split("/").filter(Boolean);
      const response = await createDynamicHandlers()[method](
        new Request(`${ORIGIN}/api/${params.join("/")}`, {
          method,
          headers: {
            cookie: `${cookie}; nextly_csrf=${CSRF}`,
            "x-csrf-token": CSRF,
            origin: ORIGIN,
            "content-type": "application/json",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        { params: Promise.resolve({ params }) }
      );
      const text = await response.text();
      return {
        status: response.status,
        body: (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>,
      };
    }

    it("refuses each write to an author who may not change Design, and stores it for a Design manager", async () => {
      const t = await boot();
      const author = (await holding(t, AUTHOR)).cookie;
      const designer = (await holding(t, DESIGN)).cookie;

      for (const [action, body] of WRITES) {
        await seed(t);
        const before = await stored(t);
        const refused = await call("PATCH", SINGLE, author, body);
        expect(refused.status, `the author: ${action}`).toBe(403);
        expect(await stored(t), `the author: ${action}`).toBe(before);

        // CONTROL: the same write by a Design manager is stored.
        const accepted = await call("PATCH", SINGLE, designer, body);
        expect(accepted.status, `the designer: ${action}`).toBe(200);
        const after = JSON.parse(await stored(t)) as Record<string, unknown>;
        const { _overwrite: _, ...written } = body;
        expect(after, `the designer: ${action}`).toMatchObject(written);
      }
    });

    it("refuses an author the selection bar's Remove, on the remove route and the clean-up alike, and lets a Design manager remove", async () => {
      const t = await boot();
      // Every page counted, so a removal is judged on who asks.
      await countPages();
      const author = (await holding(t, AUTHOR)).cookie;
      const designer = (await holding(t, DESIGN)).cookie;
      const before = await stored(t);
      const chosen = SOURCE.map(each => each.name);

      const removed = await call("POST", `${VARIABLES}/remove`, author, {
        ids: chosen,
      });
      expect(removed.status).toBe(403);
      const cleaned = await call("POST", `${VARIABLES}/clean-up`, author, {
        ids: chosen,
      });
      expect(cleaned.status).toBe(403);
      expect(await stored(t)).toBe(before);

      // CONTROL: the same removal by a Design manager goes ahead, so the
      // refusals above are about who asked and not about the route.
      const allowed = await call("POST", `${VARIABLES}/remove`, designer, {
        ids: chosen,
      });
      expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
      const left = JSON.parse(await stored(t)) as {
        tokens: { tokens: { name: string }[] };
      };
      expect(left.tokens.tokens.map(each => each.name)).toEqual([TARGET.name]);
    });

    it("refuses a Design manager without the design switch each Design write, on the Single and the removal routes alike", async () => {
      const t = await boot();
      await countPages();
      const manager = (await holding(t, DESIGN_WITHOUT_SWITCH)).cookie;
      const before = await stored(t);
      const [, body] = WRITES[0];
      expect((await call("PATCH", SINGLE, manager, body)).status).toBe(403);
      const chosen = SOURCE.map(each => each.name);
      expect(
        (await call("POST", `${VARIABLES}/remove`, manager, { ids: chosen }))
          .status
      ).toBe(403);
      expect(
        (await call("POST", `${VARIABLES}/clean-up`, manager, { ids: chosen }))
          .status
      ).toBe(403);
      expect(await stored(t)).toBe(before);
    });

    it("still lets that author read the site style, so the panel shows it read-only", async () => {
      const t = await boot();
      const author = (await holding(t, AUTHOR)).cookie;

      const read = await call("GET", SINGLE, author);
      expect(read.status).toBe(200);
      // SQLite hands the section back as text, so it is matched as text.
      expect(JSON.stringify(read.body)).toContain("color.source-1");
    });

    /** The service container a boot's own rows are read through. */
    const servicesOf = (t: TestNextly) => new ServiceContainer(t.adapter);

    /** The slugs the seeded preset role `slug` holds, sorted. */
    async function presetHolds(t: TestNextly, slug: string): Promise<string[]> {
      const role = await servicesOf(t).roles.findRoleIdBySlug(slug);
      if (!role) throw new Error(`the ${slug} preset was not seeded`);
      return (
        await servicesOf(t).rolePermissions.listRolePermissions(String(role.id))
      )
        .map(p => `${p.action}-${p.resource}`)
        .sort();
    }

    /** A signed-in person holding the seeded preset role `preset` alone. */
    async function personWithPreset(
      t: TestNextly,
      preset: string
    ): Promise<string> {
      const role = await servicesOf(t).roles.findRoleIdBySlug(preset);
      if (!role) throw new Error(`the ${preset} preset was not seeded`);
      const email = `${preset}@design-permission.test`;
      const made = await t.nextly.users.create({
        email,
        password: "Password123!",
        data: { name: preset, isActive: true },
      });
      const assigned = await servicesOf(t).userRoles.assignRoleToUser(
        made.item.id,
        String(role.id)
      );
      if (!assigned.success) throw new Error("the role was not assigned");
      return sessionOf(t, made.item.id);
    }

    it("seeds a new Author Design read-only: no design switch, the site style's read and update kept", async () => {
      const t = await boot();
      const holds = await presetHolds(t, "author");
      // A new site's Author holds no switch: an author writes content, and
      // one design change affects every page. A role that held it keeps it
      // (the seeding preserves what is held); this install never held one.
      expect(holds).not.toContain(roleRightSlug("designSystem"));
      // Reading Design is what read-only needs, and the Single's update is
      // kept, so the refusals in the next test are the switch's doing, not
      // the permission gate's.
      expect(holds).toEqual(
        expect.arrayContaining(["read-site-style", "update-site-style"])
      );
    });

    it("refuses a newly seeded Author a design write and the publish of design changes", async () => {
      const t = await boot();
      const author = await personWithPreset(t, "author");

      // A design write through the section save, as the panel sends it.
      await seed(t);
      const before = await stored(t);
      const refused = await call("PATCH", SINGLE, author, WRITES[0]![1]);
      expect(refused.status).toBe(403);
      expect(await stored(t)).toBe(before);

      // Publishing design changes, on its route: refused like the write. The
      // author holds the Single's update, so the switch is the only
      // permission missing on either door; the publish door asks its rules
      // early, so it refuses in the Single's own words.
      const publish = await call(
        "POST",
        `plugins/${PAGE_BUILDER_PLUGIN_NAME}${DESIGN_CHANGES_PUBLISH_ROUTE_PATH}`,
        author,
        { all: true }
      );
      expect(publish.status).toBe(403);
    });
  }
);
