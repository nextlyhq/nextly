/**
 * The two ready-made client roles, judged on the server through the doors a
 * person reaches without the editor (the Direct API as that person, and
 * Nextly's REST route with a signed session), on every dialect configured.
 *
 * Content editor: words, images and links, a block style and a named value
 * picked from the site's, an entry of another collection, and a publish are
 * saved; adding, moving or removing a block, placing a component, a layout or
 * spacing value, a typed value, custom CSS, page code, making or deleting a
 * page, a Design change and changing a section or component are refused.
 * Page builder: the same, except that adding, moving and removing blocks,
 * placing a component, and making and deleting a page are saved.
 *
 * Each person holds exactly the seeded role, so what is saved or refused is
 * the role's doing; each refused page write leaves the page as it was. The
 * site's owner makes every refused page write as the control, so a refusal is
 * about the role and not a write the server cannot take.
 *
 * @module __tests__/client-roles.integration.test
 */

// Set before the harness boots: the routes verify the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  COMPONENT_INSTANCE_TYPE,
  DOCUMENT_FORMAT_VERSION,
} from "@nextlyhq/blocks-engine";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { createDynamicHandlers } from "nextly/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CONTENT_EDITOR_ROLE, PAGE_BUILDER_ROLE } from "../client-roles";
import { COMPONENTS_SLUG } from "../collections/components";
import { LAYOUTS_SLUG } from "../collections/layouts";
import { PAGES_SLUG } from "../collections/pages";
import { PATTERNS_SLUG } from "../collections/patterns";
import { TEMPLATES_SLUG } from "../collections/templates";
import { PAGE_BUILDER_SETTINGS_SLUG } from "../default-layout/settings-single";
import { ROLE_RIGHTS } from "../fields/role-rights";
import { PAGE_BUILDER_MENU, PAGE_BUILDER_PAGES } from "../overview/admin-panel";
import { OVERVIEW_ROUTE_PATH } from "../overview/contract";
import { pageBuilder } from "../plugin";
import { SITE_CODE_SLUG } from "../site-code/storage";
import { STARTER_DESIGN_VALUES } from "../site-style-starter";
import { SITE_STYLE_SLUG } from "../site-style-storage";

import { person, sessionOf } from "./transfer-harness";

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);
const ARTICLES = "articles";

type Row = Record<string, unknown>;

/** A block of `type` with `props` and anything else it carries. */
function block(id: string, type: string, props: Row, extra: Row = {}): Row {
  return { id, type, version: 1, props, ...extra };
}

const text = (id: string, words = id, extra: Row = {}) =>
  block(id, "core/text", { text: words }, extra);

/** A page holding these blocks, and `settings` where given. */
function page(nodes: Row[], settings?: Row): Row {
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes,
    ...(settings === undefined ? {} : { settings }),
  };
}

const styles = (properties: Row) => ({ base: { base: properties } });

/** A page's blocks before and after one change. */
interface Change {
  name: string;
  before: Row;
  after: Row;
}

/** A page with a paragraph, a button and an image, the start of every change. */
const START = page([
  text("t1", "Before"),
  block("b1", "core/button", { label: "Read more", href: "/old" }),
  block("i1", "core/image", { src: "/old.jpg", alt: "Old picture" }),
  text("t2", "Second"),
]);

/** Replace the block `id` in START's blocks with `next`. */
function withBlock(id: string, next: Row): Row {
  const nodes = (START.nodes as Row[]).map(node =>
    node.id === id ? next : node
  );
  return page(nodes);
}

/** The changes both roles may make. */
const WORDS_CHANGES: Change[] = [
  {
    name: "a words change",
    before: START,
    after: withBlock("t1", text("t1", "After")),
  },
  {
    name: "a link change",
    before: START,
    after: withBlock(
      "b1",
      block("b1", "core/button", { label: "Read more", href: "/new" })
    ),
  },
  {
    name: "another image",
    before: START,
    after: withBlock(
      "i1",
      block("i1", "core/image", { src: "/new.jpg", alt: "New picture" })
    ),
  },
  {
    name: "a block style from the site's list",
    before: START,
    after: withBlock(
      "b1",
      block(
        "b1",
        "core/button",
        { label: "Read more", href: "/old" },
        { classes: ["look:core/button:secondary"] }
      )
    ),
  },
  {
    name: "a named spacing step from the site's list",
    before: START,
    after: withBlock(
      "t1",
      text("t1", "Before", {
        styles: styles({ padding: { blockStart: { $token: "space.m" } } }),
      })
    ),
  },
];

/** The changes only Page builder may make. */
const BUILD_CHANGES: Change[] = [
  {
    name: "adding a block",
    before: START,
    after: page([...(START.nodes as Row[]), text("t3", "New")]),
  },
  {
    name: "moving a block",
    before: START,
    after: page([...(START.nodes as Row[])].reverse()),
  },
  {
    name: "removing a block",
    before: START,
    after: page((START.nodes as Row[]).filter(node => node.id !== "t2")),
  },
];

/** The changes neither role may make. */
const DESIGNER_CHANGES: Change[] = [
  {
    name: "a spacing value typed by hand",
    before: START,
    after: withBlock(
      "t1",
      text("t1", "Before", {
        styles: styles({ padding: { blockStart: "13px" } }),
      })
    ),
  },
  {
    name: "a color typed by hand",
    before: START,
    after: withBlock(
      "t1",
      text("t1", "Before", { styles: styles({ color: "#ff0000" }) })
    ),
  },
  {
    name: "custom CSS on a block",
    before: START,
    after: withBlock(
      "t1",
      text("t1", "Before", { customCss: "selector { color: red; }" })
    ),
  },
  {
    name: "an HTML id on a block",
    before: START,
    after: withBlock("t1", text("t1", "Before", { cssId: "pricing" })),
  },
  {
    name: "the page's own code",
    before: START,
    after: page(START.nodes as Row[], {
      code: { head: "<script>window.x = 1</script>", body: "" },
    }),
  },
];

/** What an attempt came to: "saved", or the refusal as text. */
function outcome(run: () => Promise<unknown>): Promise<string> {
  return run().then(
    () => "saved",
    (error: unknown) => JSON.stringify(error) || String(error)
  );
}

describe.each(getConfiguredTestDialects())(
  "the ready-made client roles, judged on the server (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let owner = "";
    const people = new Map<string, string>();
    let componentId = "";

    /** A person holding the seeded role `slug` alone. */
    async function given(slug: string): Promise<string> {
      const id = await person(t, slug);
      const role = await new ServiceContainer(t.adapter).roles.findRoleIdBySlug(
        slug
      );
      if (!role) throw new Error(`the ${slug} role was not seeded`);
      const assigned = await new ServiceContainer(
        t.adapter
      ).userRoles.assignRoleToUser(id, String(role.id));
      expect(assigned.success).toBe(true);
      return id;
    }

    /** A page made by trusted code holding `content`, with `status`. */
    async function made(content: Row, status = "published"): Promise<string> {
      const slug = `page-${String(Date.now())}-${String(Math.random()).slice(2, 8)}`;
      const created = (await t.nextly.create({
        collection: PAGES_SLUG,
        data: { title: slug, slug, status, content },
        overrideAccess: true,
      })) as unknown as { item: { id: string } };
      return String(created.item.id);
    }

    /** The page's stored blocks and status, as text to compare whole. */
    async function stored(id: string): Promise<string> {
      const row = (await t.nextly.findByID({
        collection: PAGES_SLUG,
        id,
        overrideAccess: true,
        status: "all",
        depth: 0,
        draft: true,
      })) as unknown as Row;
      const content =
        typeof row.content === "string" ? JSON.parse(row.content) : row.content;
      return JSON.stringify({ content, status: row.status });
    }

    /** Save `content` on page `id` as `who`, through the Direct API. */
    function save(id: string, who: string, content: Row): Promise<string> {
      return outcome(() =>
        t.nextly.update({
          collection: PAGES_SLUG,
          id,
          data: { content, _overwrite: true },
          user: { id: who },
          overrideAccess: false,
        } as never)
      );
    }

    /** `change` saved by `who`, its words in the stored page. */
    async function expectSaved(who: string, change: Change): Promise<void> {
      const id = await made(change.before);
      expect(await save(id, who, change.after), change.name).toBe("saved");
      // Every block as written, its props, classes and styles included, in
      // order: a write that answered "saved" but kept the old values fails.
      expect(JSON.parse(await stored(id)).content.nodes, change.name).toEqual(
        (change.after.nodes as Row[]).map(node => expect.objectContaining(node))
      );
    }

    /** `change` refused to `who` with the page unchanged; then saved by the owner. */
    async function expectRefused(who: string, change: Change): Promise<void> {
      const id = await made(change.before);
      const kept = await stored(id);
      expect(await save(id, who, change.after), change.name).not.toBe("saved");
      expect(await stored(id), change.name).toBe(kept);
      // CONTROL: the write is one the server takes from someone who may.
      expect(await save(id, owner, change.after), `${change.name}, owner`).toBe(
        "saved"
      );
    }

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        plugins: [pageBuilder()],
        collections: [
          {
            slug: ARTICLES,
            fields: [{ name: "title", type: "text" }],
            grants: { presets: ["admin", "editor", "author", "viewer"] },
          },
        ],
        // The boot's own seeding: permissions, presets, then declared roles.
        seedPublic: true,
      });
      // The site's first user is its owner, granted everything.
      owner = (
        await t.nextly.users.create({
          email: "owner@example.com",
          password: "Password123!",
          data: { name: "Owner", isActive: true },
        })
      ).item.id;
      // The site's named spacing steps, which a page's values may name.
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: { tokens: { tokens: STARTER_DESIGN_VALUES }, _overwrite: true },
        overrideAccess: true,
      });
      componentId = String(
        (
          (await t.nextly.create({
            collection: COMPONENTS_SLUG,
            data: {
              title: "Site header",
              slug: "site-header",
              status: "published",
              content: {
                formatVersion: DOCUMENT_FORMAT_VERSION,
                kind: "component",
                nodes: [text("headline", "Site name")],
                exposed: [],
              },
            },
            overrideAccess: true,
          })) as unknown as { item: { id: string } }
        ).item.id
      );
      for (const slug of [CONTENT_EDITOR_ROLE, PAGE_BUILDER_ROLE]) {
        people.set(slug, await given(slug));
      }
    }, 240_000);

    afterAll(async () => {
      await t?.destroy();
    });

    it("seeds both roles built in, and gives them to nobody", async () => {
      const services = new ServiceContainer(t.adapter);
      for (const slug of [CONTENT_EDITOR_ROLE, PAGE_BUILDER_ROLE]) {
        const role = await services.roles.findRoleIdBySlug(slug);
        expect(role, slug).not.toBeNull();
        expect(
          (await services.roles.getRoleById(String(role!.id))).isSystem
        ).toBe(true);
        const rows = (await t.adapter.executeQuery(
          `SELECT COUNT(*) AS n FROM user_roles WHERE role_id = '${String(role!.id)}'`
        )) as unknown as Array<{ n: number | string }>;
        // The one person this suite gave it to, and nobody else.
        expect(Number(rows[0]!.n), slug).toBe(1);
      }
    });

    describe.each([
      { slug: CONTENT_EDITOR_ROLE, builds: false },
      { slug: PAGE_BUILDER_ROLE, builds: true },
    ])("$slug", ({ slug, builds }) => {
      const who = () => people.get(slug)!;

      it.each(WORDS_CHANGES.map(change => [change.name, change] as const))(
        "saves %s",
        async (_name, change) => {
          await expectSaved(who(), change);
        }
      );

      it.each(BUILD_CHANGES.map(change => [change.name, change] as const))(
        `${builds ? "saves" : "refuses"} %s`,
        async (_name, change) => {
          if (builds) await expectSaved(who(), change);
          else await expectRefused(who(), change);
        }
      );

      it(`${builds ? "saves" : "refuses"} placing one of the site's components`, async () => {
        const change: Change = {
          name: "placing a component",
          before: START,
          after: page([
            ...(START.nodes as Row[]),
            block("c1", COMPONENT_INSTANCE_TYPE, { componentId }),
          ]),
        };
        if (builds) await expectSaved(who(), change);
        else await expectRefused(who(), change);
      });

      it.each(DESIGNER_CHANGES.map(change => [change.name, change] as const))(
        "refuses %s",
        async (_name, change) => {
          await expectRefused(who(), change);
        }
      );

      it("publishes a draft page", async () => {
        const id = await made(START, "draft");
        expect(
          await outcome(() =>
            t.nextly.update({
              collection: PAGES_SLUG,
              id,
              data: { status: "published", _overwrite: true },
              user: { id: who() },
              overrideAccess: false,
            } as never)
          )
        ).toBe("saved");
        expect(JSON.parse(await stored(id)).status).toBe("published");
      });

      it("edits an entry of another collection", async () => {
        const entry = (await t.nextly.create({
          collection: ARTICLES,
          data: { title: "Before" },
          overrideAccess: true,
        })) as unknown as { item: { id: string } };
        expect(
          await outcome(() =>
            t.nextly.update({
              collection: ARTICLES,
              id: entry.item.id,
              data: { title: "After", _overwrite: true },
              user: { id: who() },
              overrideAccess: false,
            } as never)
          )
        ).toBe("saved");
      });

      it(`${builds ? "makes and deletes" : "is refused making or deleting"} a page`, async () => {
        const slugOf = `new-${slug}-${String(Date.now())}`;
        const make = await outcome(() =>
          t.nextly.create({
            collection: PAGES_SLUG,
            data: { title: slugOf, slug: slugOf, content: page([]) },
            user: { id: who() },
            overrideAccess: false,
          } as never)
        );
        const id = await made(START);
        const remove = await outcome(() =>
          t.nextly.delete({
            collection: PAGES_SLUG,
            id,
            user: { id: who() },
            overrideAccess: false,
          } as never)
        );
        if (builds) {
          expect(make).toBe("saved");
          expect(remove).toBe("saved");
        } else {
          expect(make).toContain('"code":"FORBIDDEN"');
          expect(remove).toContain('"code":"FORBIDDEN"');
          expect(await stored(id)).toContain("Before");
        }
      });

      it("is listed the libraries and Missing fields in the Page Builder's panel, and opens neither Settings nor Fonts", async () => {
        const services = new ServiceContainer(t.adapter);
        const role = await services.roles.findRoleIdBySlug(slug);
        const permissions = await services.rolePermissions.listRolePermissions(
          String(role!.id)
        );
        const held = new Set(
          permissions.map(({ action, resource }) => `${action}-${resource}`)
        );
        // As the admin decides it: a library for whoever may read its
        // collection, anything else for a holder of any permission it names.
        const isFor = (required: string | readonly string[] | undefined) =>
          required === undefined ||
          [required].flat().some(permission => held.has(permission));
        const listed = PAGE_BUILDER_MENU.filter(
          item =>
            isFor(item.collection && `read-${item.collection}`) &&
            isFor(item.requiredPermission)
        );
        expect(listed.map(item => item.label)).toEqual([
          "Components",
          "Sections",
          "Collection templates",
          "Missing fields",
        ]);
        const opened = PAGE_BUILDER_PAGES.filter(page =>
          isFor(page.requiredPermission)
        );
        expect(opened.map(page => page.path)).toEqual([
          OVERVIEW_ROUTE_PATH,
          "/bindings-to-fix",
        ]);
      });

      it("is refused a Design change", async () => {
        const write = await outcome(() =>
          t.nextly.updateSingle({
            slug: SITE_STYLE_SLUG,
            data: {
              tokens: {
                tokens: [
                  ...STARTER_DESIGN_VALUES,
                  {
                    name: "color.brand",
                    label: "Brand",
                    kind: "color",
                    values: { light: "#123456" },
                  },
                ],
              },
              _overwrite: true,
            },
            user: { id: who() },
            overrideAccess: false,
          } as never)
        );
        expect(write).toContain('"code":"FORBIDDEN"');
      });

      it("is refused making a template or a header & footer set, and changing the site's settings or code", async () => {
        const refused: Record<string, boolean> = {};
        for (const collection of [TEMPLATES_SLUG, LAYOUTS_SLUG]) {
          refused[collection] = (
            await outcome(() =>
              t.nextly.create({
                collection,
                data: { title: `By ${slug}` },
                user: { id: who() },
                overrideAccess: false,
              } as never)
            )
          ).includes('"code":"FORBIDDEN"');
        }
        for (const single of [PAGE_BUILDER_SETTINGS_SLUG, SITE_CODE_SLUG]) {
          refused[single] = (
            await outcome(() =>
              t.nextly.updateSingle({
                slug: single,
                data: { _overwrite: true },
                user: { id: who() },
                overrideAccess: false,
              } as never)
            )
          ).includes('"code":"FORBIDDEN"');
        }
        // Each refused for want of the permission, not for what was sent.
        expect(refused).toEqual({
          [TEMPLATES_SLUG]: true,
          [LAYOUTS_SLUG]: true,
          [PAGE_BUILDER_SETTINGS_SLUG]: true,
          [SITE_CODE_SLUG]: true,
        });
      });

      it("is refused making a section or changing a component", async () => {
        const section = await outcome(() =>
          t.nextly.create({
            collection: PATTERNS_SLUG,
            data: {
              title: `Section ${slug}`,
              slug: `section-${slug}`,
              content: {
                formatVersion: DOCUMENT_FORMAT_VERSION,
                kind: "pattern",
                nodes: [],
              },
            },
            user: { id: who() },
            overrideAccess: false,
          } as never)
        );
        expect(section).toContain('"code":"FORBIDDEN"');
        const component = await outcome(() =>
          t.nextly.update({
            collection: COMPONENTS_SLUG,
            id: componentId,
            data: { title: "Renamed", _overwrite: true },
            user: { id: who() },
            overrideAccess: false,
          } as never)
        );
        expect(component).toContain('"code":"FORBIDDEN"');
      });
    });

    it("refuses Content editor adding a block through the REST route, naming the switch", async () => {
      const who = people.get(CONTENT_EDITOR_ROLE)!;
      const cookie = await sessionOf(t, who);
      const id = await made(START);
      const kept = await stored(id);
      const params = ["collections", PAGES_SLUG, "entries", id];
      const response = await createDynamicHandlers().PATCH(
        new Request(`${ORIGIN}/api/${params.join("/")}`, {
          method: "PATCH",
          headers: {
            cookie: `${cookie}; nextly_csrf=${CSRF}`,
            "x-csrf-token": CSRF,
            origin: ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            content: page([...(START.nodes as Row[]), text("t3", "New")]),
            _overwrite: true,
          }),
        }),
        { params: Promise.resolve({ params }) }
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await response.text()).toContain(ROLE_RIGHTS.structure.label);
      expect(await stored(id)).toBe(kept);
    });
  }
);
