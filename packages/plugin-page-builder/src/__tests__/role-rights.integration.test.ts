/**
 * The Page Builder switches a role holds, judged on the server: each kind of
 * change a page write makes is refused to a role without the switch that
 * covers it, with the stored page unchanged, and saved for a role with it.
 *
 * Every write goes through a door a person can reach without the editor (the
 * Direct API as that person, and Nextly's REST route with a signed session),
 * because hiding a control is not the guard: the server is. For each switch
 * the role refused holds every OTHER switch, so a refusal is about the one
 * it lacks; and the control, the same write by a role holding it, is stored,
 * so the refusal is about who asked and not about the write.
 *
 * Run on every dialect the machine reaches.
 *
 * @module __tests__/role-rights.integration.test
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
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import {
  ROLE_RIGHTS,
  roleRightSlug,
  type RoleRightName,
} from "../fields/role-rights";
import { pageBuilder } from "../plugin";
import { STARTER_DESIGN_VALUES } from "../site-style-starter";
import { SITE_STYLE_SLUG } from "../site-style-storage";

import { grant, person, sessionOf } from "./transfer-harness";
import { keyScope } from "./key-scope";

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);

/** Edits and publishes pages, the collection's own permissions. */
const EDIT_PAGES = [
  "create-pages",
  "read-pages",
  "update-pages",
  "publish-pages",
];

const ALL_RIGHTS = Object.keys(ROLE_RIGHTS) as RoleRightName[];

/** Every switch but `missing`, by slug. */
const allBut = (missing: RoleRightName) =>
  ALL_RIGHTS.filter(right => right !== missing).map(roleRightSlug);

/** A paragraph, its words and its own styles. */
function text(
  id: string,
  words = id,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    id,
    type: "core/text",
    version: 1,
    props: { text: words },
    ...extra,
  };
}

/** A page holding these blocks. */
function page(...nodes: Record<string, unknown>[]): Record<string, unknown> {
  return { formatVersion: 1, kind: "page", nodes };
}

const styles = (properties: Record<string, unknown>) => ({
  base: { base: properties },
});

describe.each(getConfiguredTestDialects())(
  "the Page Builder switches a role holds, judged on the server (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    async function boot(): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        plugins: [pageBuilder()],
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
      // The site's named spacing steps, which a page's values may name.
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: { tokens: { tokens: STARTER_DESIGN_VALUES }, _overwrite: true },
        overrideAccess: true,
      });
      return t;
    }

    /** A person holding exactly `slugs`. */
    async function holding(t: TestNextly, ...slugs: string[]): Promise<string> {
      const id = await person(t, "editor");
      await grant(t, id, slugs);
      return id;
    }

    /** A page made by trusted code, holding `content`. */
    async function made(
      t: TestNextly,
      content: Record<string, unknown>
    ): Promise<string> {
      const slug = `page-${String(Date.now())}-${String(Math.random()).slice(2, 8)}`;
      const created = (await t.nextly.create({
        collection: "pages",
        data: { title: slug, slug, status: "published", content },
        overrideAccess: true,
      })) as unknown as { item?: { id: string }; id?: string };
      return String(created.item?.id ?? created.id);
    }

    /** The page's stored blocks value and status, as text to compare whole. */
    async function stored(t: TestNextly, id: string): Promise<string> {
      const row = (await t.nextly.findByID({
        collection: "pages",
        id,
        overrideAccess: true,
        status: "all",
        depth: 0,
        draft: true,
      })) as unknown as Record<string, unknown>;
      const content =
        typeof row.content === "string" ? JSON.parse(row.content) : row.content;
      return JSON.stringify({ content, status: row.status });
    }

    /** Save `content` as `who` through the Direct API: "saved", or the refusal. */
    async function save(
      t: TestNextly,
      id: string,
      who: string,
      content: Record<string, unknown>
    ): Promise<string> {
      try {
        await t.nextly.update({
          collection: "pages",
          id,
          data: { content, _overwrite: true },
          user: { id: who },
          overrideAccess: false,
        } as never);
      } catch (error) {
        return JSON.stringify(error);
      }
      return "saved";
    }

    /**
     * The write refused to a role holding every switch but `right`, with the
     * page unchanged and the switch named; then stored for a role holding it.
     */
    async function refusedWithout(
      t: TestNextly,
      right: RoleRightName,
      before: Record<string, unknown>,
      after: Record<string, unknown>
    ): Promise<void> {
      const without = await holding(t, ...EDIT_PAGES, ...allBut(right));
      const id = await made(t, before);
      const kept = await stored(t, id);
      const refusal = await save(t, id, without, after);
      expect(refusal, right).toContain(ROLE_RIGHTS[right].label);
      expect(await stored(t, id), right).toBe(kept);
      // CONTROL: the same write by a role that holds that switch too.
      const withIt = await holding(
        t,
        ...EDIT_PAGES,
        ...ALL_RIGHTS.map(roleRightSlug)
      );
      expect(await save(t, id, withIt, after), `${right}, held`).toBe("saved");
    }

    it("saves a words-only change for a role that holds only Change words, images and links", async () => {
      const t = await boot();
      const writer = await holding(t, ...EDIT_PAGES, roleRightSlug("content"));
      const id = await made(t, page(text("t1", "Before")));
      expect(await save(t, id, writer, page(text("t1", "After")))).toBe(
        "saved"
      );
      expect(await stored(t, id)).toContain("After");
    });

    it("refuses a words change without Change words, images and links", async () => {
      await refusedWithout(
        await boot(),
        "content",
        page(text("t1", "Before")),
        page(text("t1", "After"))
      );
    });

    it("refuses adding a block without Build with approved sections and components", async () => {
      await refusedWithout(
        await boot(),
        "structure",
        page(text("t1")),
        page(text("t1"), text("t2", ""))
      );
    });

    it("refuses clearing a block's spacing without Change layout and spacing, and saves a named spacing step without it", async () => {
      const t = await boot();
      const named = styles({ padding: { blockStart: { $token: "space.m" } } });
      // A named step is a pick from the site's list: words, not layout.
      const words = await holding(t, ...EDIT_PAGES, ...allBut("layout"));
      const id = await made(t, page(text("t1")));
      expect(
        await save(t, id, words, page(text("t1", "t1", { styles: named })))
      ).toBe("saved");
      await refusedWithout(
        t,
        "layout",
        page(text("t1", "t1", { styles: named })),
        page(text("t1"))
      );
    });

    it("refuses a typed value without Use custom values", async () => {
      await refusedWithout(
        await boot(),
        "customValues",
        page(text("t1")),
        page(text("t1", "t1", { styles: styles({ color: "#ff0000" }) }))
      );
    });

    it("refuses a color of their own on words without Use custom values, and saves the site's", async () => {
      const t = await boot();
      const colored = (style: string) =>
        page({
          ...text("t1"),
          props: {
            text: {
              root: {
                type: "root",
                children: [
                  {
                    type: "paragraph",
                    children: [{ type: "text", text: "Words", style }],
                  },
                ],
              },
            },
          },
        });
      await refusedWithout(
        t,
        "customValues",
        colored(""),
        colored("color: #ff0000;")
      );
      const writer = await holding(t, ...EDIT_PAGES, roleRightSlug("content"));
      const id = await made(t, colored(""));
      expect(
        await save(t, id, writer, colored("color: site-color(color.primary);"))
      ).toBe("saved");
      expect(await stored(t, id)).toContain("site-color(color.primary)");
    });

    it("refuses an HTML id without Edit code", async () => {
      await refusedWithout(
        await boot(),
        "code",
        page(text("t1")),
        page(text("t1", "t1", { cssId: "pricing" }))
      );
    });

    it("refuses custom CSS without Edit code, even with the site settings permission", async () => {
      const t = await boot();
      const manager = await holding(
        t,
        ...EDIT_PAGES,
        ...allBut("code"),
        "manage-page-builder-site"
      );
      const id = await made(t, page(text("t1")));
      const kept = await stored(t, id);
      const css = page(
        text("t1", "t1", { customCss: "selector { color: red; }" })
      );
      expect(await save(t, id, manager, css)).toContain(ROLE_RIGHTS.code.label);
      expect(await stored(t, id)).toBe(kept);
      // CONTROL: with both, as before the switch existed.
      const both = await holding(
        t,
        ...EDIT_PAGES,
        roleRightSlug("code"),
        "manage-page-builder-site"
      );
      expect(await save(t, id, both, css)).toBe("saved");
    });

    it("refuses publishing to a role without the collection's Can publish, and saves its draft", async () => {
      const t = await boot();
      const drafter = await holding(
        t,
        "read-pages",
        "update-pages",
        ...ALL_RIGHTS.map(roleRightSlug)
      );
      const id = await made(t, page(text("t1", "Before")));
      const draft = await t.nextly
        .update({
          collection: "pages",
          id,
          data: { content: page(text("t1", "Draft")), _overwrite: true },
          draft: true,
          user: { id: drafter },
          overrideAccess: false,
        } as never)
        .then(
          () => "saved",
          (error: unknown) => JSON.stringify(error)
        );
      expect(draft).toBe("saved");
      const kept = await stored(t, id);
      const published = await t.nextly
        .update({
          collection: "pages",
          id,
          data: { status: "published" },
          user: { id: drafter },
          overrideAccess: false,
        } as never)
        .then(
          () => "saved",
          (error: unknown) => JSON.stringify(error)
        );
      expect(published).not.toBe("saved");
      expect(await stored(t, id)).toBe(kept);
    });

    it("refuses a Design change without Edit the design system, and stores it with the switch", async () => {
      const t = await boot();
      const design = ["read-site-style", "update-site-style"];
      const without = await holding(t, ...design);
      const tokens = {
        tokens: [
          ...STARTER_DESIGN_VALUES,
          {
            name: "color.brand",
            label: "Brand",
            kind: "color",
            values: { light: "#123456" },
          },
        ],
      };
      const write = (who: string) =>
        t.nextly
          .updateSingle({
            slug: SITE_STYLE_SLUG,
            data: { tokens, _overwrite: true },
            user: { id: who },
            overrideAccess: false,
          } as never)
          .then(
            () => "saved",
            (error: unknown) => JSON.stringify(error)
          );
      const readTokens = async () =>
        JSON.stringify(
          (
            (await t.nextly.findSingle({
              slug: SITE_STYLE_SLUG,
              overrideAccess: true,
            })) as Record<string, unknown> | null
          )?.tokens
        );
      const kept = await readTokens();
      expect(await write(without)).not.toBe("saved");
      expect(await readTokens()).toBe(kept);
      // CONTROL: the same write by a role that also holds the switch.
      const withIt = await holding(t, ...design, roleRightSlug("designSystem"));
      expect(await write(withIt)).toBe("saved");
      expect(await readTokens()).toContain("color.brand");
    });

    it("refuses restoring a version whose change the role may not make, and restores it for a role that may", async () => {
      const t = await boot();
      const id = await made(t, page(text("t1")));
      // A second version adds a block: restoring the first removes it.
      const all = await holding(
        t,
        ...EDIT_PAGES,
        ...ALL_RIGHTS.map(roleRightSlug)
      );
      expect(await save(t, id, all, page(text("t1"), text("t2")))).toBe(
        "saved"
      );
      const versions = (await t.nextly.versions.list({
        collection: "pages",
        id,
        overrideAccess: true,
      } as never)) as unknown as { items: { versionNo: number }[] };
      const oldest = Math.min(...versions.items.map(row => row.versionNo));
      const restore = (who: string) =>
        t.nextly.versions
          .restore({
            collection: "pages",
            id,
            versionNo: oldest,
            fields: ["content"],
            _overwrite: true,
            user: { id: who },
            overrideAccess: false,
          } as never)
          .then(
            () => "saved",
            (error: unknown) => JSON.stringify(error)
          );
      const without = await holding(t, ...EDIT_PAGES, ...allBut("structure"));
      const kept = await stored(t, id);
      expect(await restore(without)).toContain(ROLE_RIGHTS.structure.label);
      // And through the REST route, as the History panel restores.
      const params = [
        "collections",
        "pages",
        "entries",
        id,
        "versions",
        String(oldest),
        "restore",
      ];
      const cookie = await sessionOf(t, without);
      const viaRest = await createDynamicHandlers().POST(
        new Request(`${ORIGIN}/api/${params.join("/")}`, {
          method: "POST",
          headers: {
            cookie: `${cookie}; nextly_csrf=${CSRF}`,
            "x-csrf-token": CSRF,
            origin: ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify({ fields: ["content"], _overwrite: true }),
        }),
        { params: Promise.resolve({ params }) }
      );
      const restText = await viaRest.text();
      expect(viaRest.status, restText).toBeGreaterThanOrEqual(400);
      expect(restText).toContain(ROLE_RIGHTS.structure.label);
      expect(await stored(t, id)).toBe(kept);
      // CONTROL: a role holding every switch restores it.
      expect(await restore(all)).toBe("saved");
      expect(await stored(t, id)).not.toContain('"t2"');
    });

    it("lists each switch as turned on by updating or creating pages, the collection its field is on", async () => {
      const t = await boot();
      // The site's owner, who reads the permission list the role editor does.
      const owners = (await t.nextly.users.find({
        where: { email: { equals: "owner@example.com" } },
      } as never)) as unknown as { items: { id: string }[] };
      const cookie = await sessionOf(t, String(owners.items[0]?.id));
      const params = ["permissions"];
      const response = await createDynamicHandlers().GET(
        new Request(`${ORIGIN}/api/permissions?limit=1000`, {
          headers: { cookie: `${cookie}; nextly_csrf=${CSRF}`, origin: ORIGIN },
        }),
        { params: Promise.resolve({ params }) }
      );
      const body = (await response.json()) as {
        items: { slug: string; turnsOnWith?: string[] }[];
      };
      expect(response.status).toBe(200);
      for (const right of ALL_RIGHTS) {
        const listed = body.items.find(
          item => item.slug === roleRightSlug(right)
        );
        expect(listed?.turnsOnWith, right).toEqual(
          expect.arrayContaining(["update-pages", "create-pages"])
        );
      }
    });

    it("refuses adding a block through the REST route, naming the switch, with the page unchanged", async () => {
      const t = await boot();
      const who = await holding(t, ...EDIT_PAGES, ...allBut("structure"));
      const cookie = await sessionOf(t, who);
      const id = await made(t, page(text("t1")));
      const kept = await stored(t, id);
      const params = ["collections", "pages", "entries", id];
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
            content: page(text("t1"), text("t2", "")),
            _overwrite: true,
          }),
        }),
        { params: Promise.resolve({ params }) }
      );
      const body = await response.text();
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(body).toContain(ROLE_RIGHTS.structure.label);
      expect(await stored(t, id)).toBe(kept);
    });

    /** Grants the Public role, which a write by nobody signed in is judged by, `slugs`. */
    async function grantPublic(t: TestNextly, slugs: readonly string[]) {
      const role = (await t.nextly.roles.find({ limit: 100 })).items.find(
        found => found.slug === "public"
      );
      if (role === undefined) throw new Error("no Public role");
      const permissions = await t.nextly.permissions.find({ limit: 1000 });
      const ids = slugs.map(slug => {
        const found = permissions.items.find(item => item.slug === slug);
        if (found === undefined) throw new Error(`${slug} is not seeded`);
        return String(found.id);
      });
      const held = await t.nextly.roles.getPermissions({ id: String(role.id) });
      await t.nextly.roles.setPermissions({
        roleId: String(role.id),
        permissionIds: [
          ...new Set([...held.map(found => String(found.id)), ...ids]),
        ],
      });
    }

    it("judges an API key by its own scope, refusing what the key may not do though its owner may", async () => {
      const t = await boot();
      // The owner holds every switch; the key, all but building.
      const owner = await holding(
        t,
        ...EDIT_PAGES,
        ...ALL_RIGHTS.map(roleRightSlug)
      );
      const id = await made(t, page(text("t1")));
      const kept = await stored(t, id);
      const handler = t.getService<{
        updateEntry: (
          params: Record<string, unknown>,
          data: Record<string, unknown>
        ) => Promise<{ success: boolean }>;
      }>("collectionsHandler");
      const byKey = (permissions: string[]) =>
        handler.updateEntry(
          {
            collectionName: "pages",
            entryId: id,
            userId: owner,
            authenticatedScope: keyScope(permissions),
          },
          { content: page(text("t1"), text("t2", "")), _overwrite: true }
        );
      const narrow = await byKey([...EDIT_PAGES, ...allBut("structure")]);
      expect(narrow.success).toBe(false);
      expect(JSON.stringify(narrow)).toContain(ROLE_RIGHTS.structure.label);
      expect(await stored(t, id)).toBe(kept);
      // CONTROL: a key holding the switch too saves the same write.
      const whole = await byKey([
        ...EDIT_PAGES,
        ...ALL_RIGHTS.map(roleRightSlug),
      ]);
      expect(whole.success).toBe(true);
    });

    /** Save `content` as nobody signed in: "saved", or the refusal. */
    async function saveAsVisitor(
      t: TestNextly,
      id: string,
      content: Record<string, unknown>
    ): Promise<string> {
      try {
        await t.nextly.update({
          collection: "pages",
          id,
          data: { content, _overwrite: true },
          overrideAccess: false,
        } as never);
      } catch (error) {
        return JSON.stringify(error);
      }
      return "saved";
    }

    it("judges a write by nobody signed in by the Public role's switches", async () => {
      const t = await boot();
      await grantPublic(t, [
        "read-pages",
        "update-pages",
        roleRightSlug("content"),
      ]);
      const id = await made(t, page(text("t1")));
      const kept = await stored(t, id);
      // Without Change structure, adding a block is refused, naming it.
      expect(
        await saveAsVisitor(t, id, page(text("t1"), text("t2", "")))
      ).toContain(ROLE_RIGHTS.structure.label);
      expect(await stored(t, id)).toBe(kept);
      // Granted it, the same write is saved.
      await grantPublic(t, [roleRightSlug("structure")]);
      expect(await saveAsVisitor(t, id, page(text("t1"), text("t2", "")))).toBe(
        "saved"
      );
      expect(await stored(t, id)).toContain('"t2"');
    });

    it("refuses a write by nobody signed in through the REST route by the Public role's switches", async () => {
      const t = await boot();
      await grantPublic(t, [
        "read-pages",
        "update-pages",
        roleRightSlug("content"),
      ]);
      const id = await made(t, page(text("t1")));
      const kept = await stored(t, id);
      const params = ["collections", "pages", "entries", id];
      const patch = () =>
        createDynamicHandlers().PATCH(
          new Request(`${ORIGIN}/api/${params.join("/")}`, {
            method: "PATCH",
            headers: { origin: ORIGIN, "content-type": "application/json" },
            body: JSON.stringify({
              content: page(text("t1"), text("t2", "")),
              _overwrite: true,
            }),
          }),
          { params: Promise.resolve({ params }) }
        );
      const refused = await patch();
      const body = await refused.text();
      expect(refused.status, body).toBeGreaterThanOrEqual(400);
      expect(body).toContain(ROLE_RIGHTS.structure.label);
      expect(await stored(t, id)).toBe(kept);
      // CONTROL: Public given the switch, the same write is saved.
      await grantPublic(t, [roleRightSlug("structure")]);
      const saved = await patch();
      expect(saved.status, await saved.text()).toBe(200);
    });
  }
);
