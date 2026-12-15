/**
 * The site's settings over HTTP, as Settings and any API caller reach them:
 * the breakpoints change through one door, the Settings route, and the Site
 * tab is told what each role may change.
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
import { ServiceContainer } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilder } from "../plugin";
import { SITE_STYLE_SLUG } from "../site-style-storage";
import { withoutStarterValues } from "./site-without-starter";

import { PAGE_EDITOR_PERMISSIONS } from "./page-editor-permissions";

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);

const TABLET = {
  viewport: [{ id: "tablet", label: "Tablet", maxWidth: 900 }],
  container: [],
};

describe.each(getConfiguredTestDialects())(
  "the site's settings over HTTP (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    async function boot(
      options: Parameters<typeof pageBuilder>[0] = {}
    ): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        plugins: [pageBuilder(options)],
        seedPublic: true,
      });
      // The site's first user is its owner, granted everything. Made first, so
      // every person below holds only what the test gives them.
      await current.nextly.users.create({
        email: "owner@example.com",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });
      // Judged against a record holding no variables.
      await withoutStarterValues(current);
      return current;
    }

    let people = 0;
    let roles = 0;

    /** A signed-in person holding exactly the permissions named. */
    async function holding(t: TestNextly, ...slugs: string[]): Promise<string> {
      people += 1;
      const created = await t.nextly.users.create({
        email: `person-${people}@example.com`,
        password: "Password123!",
        data: { name: `Person ${people}`, isActive: true },
      });
      const userId = created.item.id;
      if (slugs.length > 0) {
        const permissions = await t.nextly.permissions.find({ limit: 500 });
        const ids = slugs.map(slug => {
          const found = permissions.items.find(item => item.slug === slug);
          if (found === undefined) throw new Error(`${slug} is not seeded`);
          return found.id;
        });
        roles += 1;
        const role = await t.nextly.roles.create({
          data: {
            name: `Role ${roles}`,
            slug: `r-${roles}`,
            permissionIds: ids,
          },
        });
        const assigned = await new ServiceContainer(
          t.adapter
        ).userRoles.assignRoleToUser(userId, role.item.id);
        expect(assigned.success).toBe(true);
      }
      const token = await signAccessToken(
        buildClaims({
          userId,
          email: created.item.email,
          name: `Person ${people}`,
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      return `nextly_session=${token}`;
    }

    /** One request through the real dispatcher, as a browser would make it. */
    async function call(
      method: "GET" | "POST" | "PATCH" | "PUT",
      path: string[],
      cookie: string,
      body?: unknown
    ): Promise<{ status: number; body: Record<string, unknown> }> {
      const handlers = createDynamicHandlers();
      const response = await handlers[method](
        new Request(`${ORIGIN}/api/${path.join("/")}`, {
          method,
          headers: {
            cookie: `${cookie}; nextly_csrf=${CSRF}`,
            "x-csrf-token": CSRF,
            origin: ORIGIN,
            "content-type": "application/json",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        { params: Promise.resolve({ params: path }) }
      );
      const text = await response.text();
      return {
        status: response.status,
        body: (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>,
      };
    }

    const plugin = (...sub: string[]) => [
      "plugins",
      ...PAGE_BUILDER_PLUGIN_NAME.split("/"),
      ...sub,
    ];

    async function storedBreakpoints(t: TestNextly): Promise<unknown> {
      const doc = (await t.nextly.findSingle({
        slug: SITE_STYLE_SLUG,
        overrideAccess: true,
      })) as Record<string, unknown> | null;
      return doc?.breakpoints ?? null;
    }

    it("refuses a breakpoint change through the Single, even holding both permissions", async () => {
      const t = await boot();
      const cookie = await holding(
        t,
        "read-site-style",
        "update-site-style",
        ...PAGE_EDITOR_PERMISSIONS,
        "manage-page-builder-site"
      );
      const answer = await call("PATCH", ["singles", SITE_STYLE_SLUG], cookie, {
        breakpoints: TABLET,
        _overwrite: true,
      });
      expect(answer.status).toBe(403);
      expect(JSON.stringify(answer.body)).toContain(
        "The site's screen sizes are changed in the page builder's Settings."
      );
      expect(await storedBreakpoints(t)).toBeNull();
    });

    it("lets the Single change its tokens, which is Design's", async () => {
      const t = await boot();
      const cookie = await holding(
        t,
        "read-site-style",
        "update-site-style",
        ...PAGE_EDITOR_PERMISSIONS
      );
      const answer = await call("PATCH", ["singles", SITE_STYLE_SLUG], cookie, {
        tokens: { tokens: [] },
        _overwrite: true,
      });
      expect(answer.status).toBe(200);
    });

    it("changes the breakpoints through Settings' route with the site permission alone", async () => {
      const t = await boot();
      const cookie = await holding(t, "manage-page-builder-site");
      const answer = await call("POST", plugin("site", "breakpoints"), cookie, {
        breakpoints: TABLET,
      });
      expect(answer.status).toBe(200);
      expect(await storedBreakpoints(t)).toMatchObject(TABLET);
    });

    it("refuses the route to a role with Design's permission but not the site's", async () => {
      const t = await boot();
      const cookie = await holding(
        t,
        "read-site-style",
        "update-site-style",
        ...PAGE_EDITOR_PERMISSIONS
      );
      const answer = await call("POST", plugin("site", "breakpoints"), cookie, {
        breakpoints: TABLET,
      });
      expect(answer.status).toBe(403);
      expect(await storedBreakpoints(t)).toBeNull();
    });

    describe("custom colors for words", () => {
      const site = plugin("site", "settings");
      const setting = plugin("site", "settings", "word-colours");
      /** What Settings is told is saved. */
      const saved = async (cookie: string) =>
        (await call("GET", setting, cookie)).body;
      /** What the editor is told its author may do. */
      const may = async (cookie: string) =>
        (await call("GET", plugin("capability"), cookie)).body
          .mayUseCustomWordColours;

      it("are off until turned on, and then for authors whose role may use custom values", async () => {
        const t = await boot();
        const manager = await holding(
          t,
          "manage-page-builder-site",
          "use-page-builder-custom-values"
        );
        const author = await holding(t, "use-page-builder-custom-values");
        const writer = await holding(t, "edit-page-builder-content");
        expect(await saved(manager)).toEqual({ customWordColours: false });
        expect(await may(manager)).toBe(false);
        expect(await may(author)).toBe(false);

        // Turned on twice: saying what already stands is no failure.
        for (let time = 0; time < 2; time += 1) {
          const answer = await call("PUT", setting, manager, {
            customWordColours: true,
          });
          expect(answer.status).toBe(200);
          expect(answer.body.item).toEqual({ customWordColours: true });
        }
        expect(await saved(manager)).toEqual({ customWordColours: true });
        expect(await may(manager)).toBe(true);
        expect(await may(author)).toBe(true);
        expect(await may(writer)).toBe(false);

        const off = await call("PUT", setting, manager, {
          customWordColours: false,
        });
        expect(off.status).toBe(200);
        expect(await may(author)).toBe(false);
      });

      it("are read and changed in Settings only by those who may manage the site", async () => {
        const t = await boot();
        const manager = await holding(t, "manage-page-builder-site");
        const designer = await holding(
          t,
          "read-site-style",
          "update-site-style"
        );
        const read = await call("GET", setting, designer);
        expect(read.status).toBe(403);
        expect(read.body).not.toHaveProperty("customWordColours");
        const refused = await call("PUT", setting, designer, {
          customWordColours: true,
        });
        expect(refused.status).toBe(403);
        expect(await saved(manager)).toEqual({ customWordColours: false });
      });

      it("take only on or off", async () => {
        const t = await boot();
        const manager = await holding(t, "manage-page-builder-site");
        for (const body of [
          {},
          { customWordColours: "true" },
          { customWordColours: true, prefix: "--brand-" },
        ]) {
          const refused = await call("PUT", setting, manager, body);
          expect(refused.status).toBe(400);
        }
        expect(await saved(manager)).toEqual({ customWordColours: false });
      });

      it("are no part of what the site's settings tell anyone", async () => {
        const t = await boot();
        const manager = await holding(t, "manage-page-builder-site");
        const author = await holding(t);
        await call("PUT", setting, manager, { customWordColours: true });
        for (const cookie of [manager, author]) {
          const answer = await call("GET", site, cookie);
          expect(answer.status).toBe(200);
          expect(JSON.stringify(answer.body)).not.toMatch(/word-?colours/i);
        }
      });
    });

    async function storedTokens(t: TestNextly): Promise<unknown> {
      const doc = (await t.nextly.findSingle({
        slug: SITE_STYLE_SLUG,
        overrideAccess: true,
      })) as Record<string, unknown> | null;
      const tokens = doc?.tokens ?? null;
      // SQLite hands a JSON column back as text.
      return typeof tokens === "string" ? JSON.parse(tokens) : tokens;
    }

    it("changes the CSS variable prefix through Settings' route with the site permission alone", async () => {
      const t = await boot();
      const cookie = await holding(t, "manage-page-builder-site");
      const dry = await call("POST", plugin("site", "css-prefix"), cookie, {
        prefix: "--brand-",
        dryRun: true,
      });
      expect(dry.status).toBe(200);
      expect(dry.body.item).toMatchObject({
        dryRun: true,
        prefix: "--brand-",
        oldPrefixUses: 0,
      });
      // The dry run saves nothing.
      expect(await storedTokens(t)).toBeNull();

      const saved = await call("POST", plugin("site", "css-prefix"), cookie, {
        prefix: "--brand-",
      });
      expect(saved.status).toBe(200);
      expect(saved.body.item).toEqual({
        prefix: { current: "--brand-", stored: "--brand-" },
      });
      expect(await storedTokens(t)).toMatchObject({ prefix: "--brand-" });
      const read = await call("GET", plugin("site", "settings"), cookie);
      expect(read.body.prefix).toEqual({
        current: "--brand-",
        stored: "--brand-",
      });

      // Back to the default clears the saved prefix rather than storing it.
      const back = await call("POST", plugin("site", "css-prefix"), cookie, {
        prefix: "--site-",
      });
      expect(back.status).toBe(200);
      expect(back.body.item).toEqual({ prefix: { current: "--site-" } });
      expect(await storedTokens(t)).not.toHaveProperty("prefix");
    });

    it("refuses the prefix route to a role with Design's permission but not the site's", async () => {
      const t = await boot();
      const cookie = await holding(
        t,
        "read-site-style",
        "update-site-style",
        ...PAGE_EDITOR_PERMISSIONS
      );
      const answer = await call("POST", plugin("site", "css-prefix"), cookie, {
        prefix: "--brand-",
      });
      expect(answer.status).toBe(403);
      expect(await storedTokens(t)).toBeNull();
    });

    it.each([
      ["--nx-", "--nx- is kept for the admin's own styles."],
      ["--tw-", "--tw- is used by Tailwind."],
      ["brand", "A prefix starts with two dashes"],
    ])("refuses the prefix %s with the reason", async (prefix, reason) => {
      const t = await boot();
      const cookie = await holding(t, "manage-page-builder-site");
      const answer = await call("POST", plugin("site", "css-prefix"), cookie, {
        prefix,
      });
      expect(answer.status).toBe(400);
      expect(JSON.stringify(answer.body)).toContain(reason);
      expect(await storedTokens(t)).toBeNull();
    });

    // Settings opens for either permission, each tab shown by its own; the
    // page lets in someone who may change only the design, so General's
    // header and footer write must still refuse them at the server. Its
    // homepage write is refused the same way in `home-page.integration`.
    it("refuses General's header and footer write to a role with Design's permission but not the site's", async () => {
      const t = await boot();
      // Both may publish components, which choosing a header asks too: only
      // the site's permission tells them apart.
      const publisher = [
        "read-components",
        "update-components",
        "publish-components",
      ];
      const designer = await holding(
        t,
        "read-site-style",
        "update-site-style",
        ...publisher
      );
      const manager = await holding(
        t,
        "manage-page-builder-site",
        ...publisher
      );
      const parts = { header: { kind: "none" } };
      expect(
        (await call("PUT", plugin("site", "parts"), designer, parts)).status
      ).toBe(403);
      // The same write goes through for the site's permission: the refusal
      // is the permission's, not the request's.
      expect(
        (await call("PUT", plugin("site", "parts"), manager, parts)).status
      ).toBe(200);
    });

    it("refuses a prefix change through the Single, even holding both permissions", async () => {
      const t = await boot();
      const cookie = await holding(
        t,
        "read-site-style",
        "update-site-style",
        ...PAGE_EDITOR_PERMISSIONS,
        "manage-page-builder-site"
      );
      const answer = await call("PATCH", ["singles", SITE_STYLE_SLUG], cookie, {
        tokens: { tokens: [], prefix: "--brand-" },
        _overwrite: true,
      });
      expect(answer.status).toBe(403);
      expect(JSON.stringify(answer.body)).toContain(
        "The CSS variable prefix is changed in Settings → Site."
      );
      expect(await storedTokens(t)).toBeNull();
    });

    it("lets Design's save carry a saved prefix through unchanged", async () => {
      const t = await boot();
      const site = await holding(t, "manage-page-builder-site");
      const set = await call("POST", plugin("site", "css-prefix"), site, {
        prefix: "--brand-",
      });
      expect(set.status).toBe(200);
      const design = await holding(
        t,
        "read-site-style",
        "update-site-style",
        ...PAGE_EDITOR_PERMISSIONS
      );
      const answer = await call("PATCH", ["singles", SITE_STYLE_SLUG], design, {
        tokens: {
          tokens: [
            { name: "color.ink", kind: "color", values: { light: "#111" } },
          ],
          prefix: "--brand-",
        },
        _overwrite: true,
      });
      expect(answer.status).toBe(200);
      expect(await storedTokens(t)).toMatchObject({ prefix: "--brand-" });
    });

    it("writes nothing when the prefix sent is the one the site already uses", async () => {
      const t = await boot();
      const cookie = await holding(t, "manage-page-builder-site");
      const answer = await call("POST", plugin("site", "css-prefix"), cookie, {
        prefix: "--site-",
      });
      expect(answer.status).toBe(200);
      expect(await storedTokens(t)).toBeNull();
    });

    it("shows a prefix the host sets in code, which a saved prefix replaces", async () => {
      const t = await boot({
        siteStyle: { tokens: { tokens: [], prefix: "--acme-" } },
      });
      const cookie = await holding(t, "manage-page-builder-site");
      const read = async () =>
        (await call("GET", plugin("site", "settings"), cookie)).body.prefix;
      expect(await read()).toEqual({ current: "--acme-", code: "--acme-" });

      const saved = await call("POST", plugin("site", "css-prefix"), cookie, {
        prefix: "--brand-",
      });
      expect(saved.status).toBe(200);
      expect(await read()).toEqual({
        current: "--brand-",
        code: "--acme-",
        stored: "--brand-",
        // The saved prefix is in use over the code's: Settings marks it.
        changed: true,
      });

      // The code's own prefix clears the saved one, so the code decides again.
      await call("POST", plugin("site", "css-prefix"), cookie, {
        prefix: "--acme-",
      });
      expect(await read()).toEqual({ current: "--acme-", code: "--acme-" });
      expect(await storedTokens(t)).not.toHaveProperty("prefix");
    });

    it("lets server code acting as nobody change the prefix", async () => {
      const t = await boot();
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: { tokens: { tokens: [], prefix: "--brand-" }, _overwrite: true },
        overrideAccess: true,
      });
      expect(await storedTokens(t)).toMatchObject({ prefix: "--brand-" });
    });

    it("counts what names a variable through the current prefix before a change", async () => {
      const t = await boot();
      const shadow = "0 1px 2px var(--site-color-brand)";
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          tokens: {
            tokens: [
              {
                name: "color.brand",
                kind: "color",
                values: { light: "#123456" },
              },
              {
                name: "shadow.card",
                kind: "shadow",
                values: { light: shadow },
              },
            ],
          },
          _overwrite: true,
        },
        overrideAccess: true,
      });
      await t.nextly.create({
        collection: "pages",
        data: {
          title: "Shadowed",
          slug: "shadowed",
          status: "published",
          content: {
            formatVersion: 1,
            kind: "page",
            nodes: [
              {
                id: "n1",
                type: "core/text",
                version: 1,
                props: { text: "Hi" },
                styles: { base: { base: { boxShadow: shadow } } },
              },
            ],
          },
        },
        overrideAccess: true,
      });
      const cookie = await holding(t, "manage-page-builder-site");
      const dry = await call("POST", plugin("site", "css-prefix"), cookie, {
        prefix: "--brand-",
        dryRun: true,
      });
      expect(dry.status).toBe(200);
      // The shadow variable and the page: each names the brand colour through
      // `var(--site-color-brand)`, which a new prefix leaves pointing at nothing.
      expect(dry.body.item).toMatchObject({ oldPrefixUses: 2 });
      expect(await storedTokens(t)).not.toHaveProperty("prefix");
    });

    it("refuses each of Settings' own routes to whoever lacks that route's own permission, whatever else they hold", async () => {
      const t = await boot();
      // Every write Settings makes of the site and its design, and the reads
      // that are for the same people alone, by the permission each asks. The
      // page opens for a holder of either, so each route still has to refuse
      // the other's holder itself, as it does someone holding neither. The
      // reads it shares with the editor have wider rules and their own tests.
      const forTheSite = [
        ["POST", plugin("site", "breakpoints")],
        ["GET", plugin("site", "breakpoints", "removal")],
        ["POST", plugin("site", "breakpoints", "removal")],
        ["POST", plugin("site", "breakpoints", "removal", "undo")],
        ["POST", plugin("site", "css-prefix")],
        ["GET", plugin("site", "parts")],
        ["PUT", plugin("site", "parts")],
        ["GET", plugin("site", "settings", "word-colours")],
        ["PUT", plugin("site", "settings", "word-colours")],
        ["GET", plugin("site", "code")],
        ["POST", plugin("site", "code")],
        ["GET", plugin("site", "css")],
        ["POST", plugin("site", "css")],
        ["POST", plugin("home-page")],
      ] as const;
      const forTheDesign = [
        ["POST", plugin("site", "fonts")],
        ["POST", plugin("variables", "remove")],
        ["POST", plugin("variables", "clean-up")],
        ["POST", plugin("site", "style", "changes", "publish")],
        ["POST", plugin("site", "style", "changes", "discard")],
        ["PATCH", ["singles", SITE_STYLE_SLUG]],
      ] as const;
      // For the design too, and only ever asked by those it refuses here: let
      // through, it would ask the font catalogue over the network.
      const catalogue = [
        ["GET", plugin("site", "fonts", "catalogue")],
      ] as const;
      // Edits and publishes pages and components, and reads the site's style.
      // So the refusals below aren't of someone with no role, nor of the second
      // permission some of these ask for: the homepage's and the header and
      // footer's publishing, and the design system switch beside the design's
      // own permission.
      const CONTENT = [
        "read-pages",
        "update-pages",
        "publish-pages",
        "read-components",
        "update-components",
        "publish-components",
        "read-site-style",
        ...PAGE_EDITOR_PERMISSIONS,
      ];
      const editor = await holding(t, ...CONTENT);
      const manager = await holding(t, ...CONTENT, "manage-page-builder-site");
      const designer = await holding(t, ...CONTENT, "update-site-style");
      type Routes = typeof forTheSite | typeof forTheDesign | typeof catalogue;
      // A change the Single takes, as its own write asks for a version first.
      const bodyOf = (method: string): unknown => {
        if (method === "GET") return undefined;
        return method === "PATCH"
          ? { tokens: { tokens: [] }, _overwrite: true }
          : {};
      };
      /** What each of `routes` answers `cookie`, by its method and path. */
      const answers = async (
        routes: Routes,
        cookie: string
      ): Promise<Record<string, number>> => {
        const found: Record<string, number> = {};
        for (const [method, path] of routes) {
          const answer = await call(method, [...path], cookie, bodyOf(method));
          found[`${method} ${path.join("/")}`] = answer.status;
        }
        return found;
      };
      const refusedAll = (routes: Routes) =>
        Object.fromEntries(
          routes.map(([method, path]) => [`${method} ${path.join("/")}`, 403])
        );

      expect(await answers(forTheSite, editor)).toEqual(refusedAll(forTheSite));
      expect(await answers(forTheDesign, editor)).toEqual(
        refusedAll(forTheDesign)
      );
      expect(await answers(forTheSite, designer)).toEqual(
        refusedAll(forTheSite)
      );
      expect(await answers(forTheDesign, manager)).toEqual(
        refusedAll(forTheDesign)
      );

      for (const cookie of [editor, manager]) {
        expect(await answers(catalogue, cookie)).toEqual(refusedAll(catalogue));
      }
      // Someone who may not even read the site's style is refused its write as
      // one to a document that isn't there.
      const unreading = await holding(
        t,
        "read-pages",
        "update-pages",
        ...PAGE_EDITOR_PERMISSIONS
      );
      const unread = await call(
        "PATCH",
        ["singles", SITE_STYLE_SLUG],
        unreading,
        bodyOf("PATCH")
      );
      expect(unread.status).toBe(404);
      // None of it stored anything.
      expect(await storedTokens(t)).toBeNull();
      expect(await storedBreakpoints(t)).toBeNull();

      // CONTROL: the same calls by someone holding the route's permission are
      // let through to the route, which answers them or finds their body
      // empty. So each address is a real one, and each 403 is about access.
      for (const statuses of [
        await answers(forTheSite, manager),
        await answers(forTheDesign, designer),
      ]) {
        for (const [route, status] of Object.entries(statuses)) {
          expect([200, 400], `${route} answered ${status}`).toContain(status);
        }
      }
      // The write refused above, made by someone who may: it stores.
      expect(await storedTokens(t)).toMatchObject({ tokens: [] });
    });

    it("tells the Site tab what each role may change", async () => {
      const t = await boot();
      const nobody = await holding(t);
      const site = await holding(t, "manage-page-builder-site");
      const chooser = await holding(
        t,
        "manage-page-builder-site",
        "update-layouts",
        ...PAGE_EDITOR_PERMISSIONS,
        "publish-layouts"
      );
      const read = async (cookie: string) =>
        (await call("GET", plugin("site", "settings"), cookie)).body;

      expect(await read(nobody)).toMatchObject({
        mayManageSite: false,
        mayChooseDefaultLayout: false,
        layouts: [],
      });
      expect(await read(site)).toMatchObject({
        mayManageSite: true,
        mayChooseDefaultLayout: false,
      });
      expect(await read(chooser)).toMatchObject({
        mayManageSite: true,
        mayChooseDefaultLayout: true,
      });
    });

    describe("settings the site's code sets", () => {
      const CODE_TABLET = {
        viewport: [{ id: "tablet", label: "Tablet", maxWidth: 1024 }],
        container: [],
      };

      it("are starting values: a change here is used and marked, and the code's value removes it", async () => {
        const t = await boot({ siteStyle: { breakpoints: CODE_TABLET } });
        const cookie = await holding(t, "manage-page-builder-site");
        const settings = async () =>
          (await call("GET", plugin("site", "settings"), cookie)).body;
        expect(await settings()).toMatchObject({
          breakpoints: CODE_TABLET,
          breakpointsFromCode: {
            code: CODE_TABLET,
            changed: false,
            locked: false,
          },
        });

        const saved = await call(
          "POST",
          plugin("site", "breakpoints"),
          cookie,
          {
            breakpoints: TABLET,
          }
        );
        expect(saved.status).toBe(200);
        expect(await settings()).toMatchObject({
          breakpoints: TABLET,
          breakpointsFromCode: { code: CODE_TABLET, changed: true },
        });

        // "Use the code value" sends the code's set: nothing is stored, so
        // a later code value reaches the site.
        const back = await call("POST", plugin("site", "breakpoints"), cookie, {
          breakpoints: CODE_TABLET,
        });
        expect(back.status).toBe(200);
        expect(await storedBreakpoints(t)).toBeNull();
        expect(await settings()).toMatchObject({
          breakpoints: CODE_TABLET,
          breakpointsFromCode: { changed: false },
        });
      });

      it("refuses a change to one the code locks from every route that writes it", async () => {
        const t = await boot({
          siteStyle: {
            breakpoints: { value: CODE_TABLET, locked: true },
            tokens: { tokens: [], prefix: { value: "--brand-", locked: true } },
          },
        });
        const cookie = await holding(
          t,
          "read-site-style",
          "update-site-style",
          ...PAGE_EDITOR_PERMISSIONS,
          "manage-page-builder-site"
        );
        const refused = (answer: { status: number; body: unknown }) => {
          expect(answer.status).toBe(403);
          expect(JSON.stringify(answer.body)).toContain(
            "set by your developer in the site's code"
          );
        };
        // Settings' routes: the screen sizes (a dry run too), their undo,
        // and the prefix (a dry run too).
        for (const body of [
          { breakpoints: TABLET, dryRun: true },
          { breakpoints: TABLET },
        ]) {
          refused(
            await call("POST", plugin("site", "breakpoints"), cookie, body)
          );
        }
        refused(
          await call(
            "POST",
            plugin("site", "breakpoints", "removal", "undo"),
            cookie,
            { runId: "run-1" }
          )
        );
        for (const body of [
          { prefix: "--acme-", dryRun: true },
          { prefix: "--acme-" },
        ]) {
          refused(
            await call("POST", plugin("site", "css-prefix"), cookie, body)
          );
        }
        // The Single's own write, as Design or any API caller makes it.
        refused(
          await call("PATCH", ["singles", SITE_STYLE_SLUG], cookie, {
            tokens: { tokens: [], prefix: "--acme-" },
            _overwrite: true,
          })
        );
        // And the server's own code.
        await expect(
          t.nextly.updateSingle({
            slug: SITE_STYLE_SLUG,
            data: { breakpoints: TABLET, _overwrite: true },
            overrideAccess: true,
          })
        ).rejects.toThrow("set by your developer in the site's code");
        expect(await storedBreakpoints(t)).toBeNull();
        expect(await storedTokens(t)).not.toMatchObject({ prefix: "--acme-" });

        // The settings read says so, and the code's values are in use.
        const read = (await call("GET", plugin("site", "settings"), cookie))
          .body;
        expect(read).toMatchObject({
          breakpoints: CODE_TABLET,
          breakpointsFromCode: { locked: true, changed: false },
          prefix: { current: "--brand-", code: "--brand-", locked: true },
        });
      });

      it("refuses the site's header and footer where its code draws them", async () => {
        const t = await boot({ siteHeaderFooter: "code" });
        const cookie = await holding(
          t,
          "manage-page-builder-site",
          "update-components",
          ...PAGE_EDITOR_PERMISSIONS,
          "publish-components"
        );
        const answer = await call("PUT", plugin("site", "parts"), cookie, {
          header: null,
          footer: null,
        });
        expect(answer.status).toBe(403);
        expect(JSON.stringify(answer.body)).toContain(
          "set by your developer in the site's code"
        );
      });
    });
  }
);
