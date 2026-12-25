/**
 * The Layout choices route, against a real instance, through Nextly's own
 * request handler with a signed session: gated by `read` on the components
 * the parts name (or, to draw a page, on any document the builder opens),
 * read as the caller, and answering the site's default header and footer and
 * the parts a page names. The header & footer sets it once listed are gone:
 * the answer still names the old collection, and holds no set.
 *
 * @module __tests__/layout-choices.integration.test
 */

// Set before the harness boots: the routes verify the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { COMPONENT_INSTANCE_TYPE } from "@nextlyhq/blocks-engine";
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

import { PAGE_BUILDER_SETTINGS_SLUG } from "../default-layout/settings-single";
import {
  readLayoutSettings,
  writeSitePartDefault,
} from "../default-layout/store";
import {
  LAYOUT_CHOICES_PART_PARAMS,
  LAYOUT_CHOICES_ROUTE_PATH,
  type LayoutChoicesResponse,
} from "../layout-choices-contract";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilder } from "../plugin";

const SLUGS = {
  settings: PAGE_BUILDER_SETTINGS_SLUG,
} as const;
/** The name the header & footer sets were kept under, before they were dropped. */
const LAYOUTS_SLUG = "layouts";
const ORIGIN = "http://localhost";

const idOf = (created: unknown) =>
  String((created as { item: { id: string | number } }).item.id);

describe.each(getConfiguredTestDialects())(
  "the Layout choices route (%s)",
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
      // The boot's own seed has run (`testing-after-start-seed`), so the
      // site's defaults are settled before the first case asks about them.
      return current;
    }

    async function person(t: TestNextly, name: string): Promise<string> {
      const created = await t.nextly.users.create({
        email: `${name}@example.com`,
        password: "Password123!",
        data: { name, isActive: true },
      });
      return created.item.id;
    }

    let roles = 0;
    async function grant(t: TestNextly, userId: string, slugs: string[]) {
      const permissions = await t.nextly.permissions.find({ limit: 500 });
      const ids = slugs.map(slug => {
        const found = permissions.items.find(item => item.slug === slug);
        if (found === undefined) throw new Error(`${slug} is not seeded`);
        return found.id;
      });
      roles += 1;
      const role = await t.nextly.roles.create({
        data: { name: `Role ${roles}`, slug: `r-${roles}`, permissionIds: ids },
      });
      const assigned = await new ServiceContainer(
        t.adapter
      ).userRoles.assignRoleToUser(userId, role.item.id);
      expect(assigned.success).toBe(true);
    }

    async function sessionOf(t: TestNextly, userId: string): Promise<string> {
      const user = await t.nextly.users.findByID({ id: userId });
      if (user === null) throw new Error(`no user ${userId}`);
      const token = await signAccessToken(
        buildClaims({
          userId,
          email: user.email,
          name: user.name ?? "",
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      return `nextly_session=${token}`;
    }

    async function choices(
      cookie: string,
      parts: Partial<Record<"header" | "footer", string>> = {}
    ): Promise<{ status: number; body: LayoutChoicesResponse }> {
      const handlers = createDynamicHandlers();
      const sub = LAYOUT_CHOICES_ROUTE_PATH.split("/").filter(Boolean);
      const query = new URLSearchParams();
      for (const part of ["header", "footer"] as const) {
        const id = parts[part];
        if (id !== undefined) query.set(LAYOUT_CHOICES_PART_PARAMS[part], id);
      }
      const search = query.toString();
      const url = `${ORIGIN}/api/plugins/${PAGE_BUILDER_PLUGIN_NAME}/${sub.join("/")}${search === "" ? "" : `?${search}`}`;
      const response = await handlers.GET(
        new Request(url, { headers: { cookie, origin: ORIGIN } }),
        {
          params: Promise.resolve({
            params: ["plugins", ...PAGE_BUILDER_PLUGIN_NAME.split("/"), ...sub],
          }),
        }
      );
      const text = await response.text();
      return {
        status: response.status,
        body: (text === "" ? {} : JSON.parse(text)) as LayoutChoicesResponse,
      };
    }

    async function component(
      t: TestNextly,
      slug: string,
      nodes: unknown[]
    ): Promise<string> {
      return idOf(
        await t.nextly.create({
          collection: "components",
          data: {
            title: slug,
            slug,
            content: { formatVersion: 1, kind: "component", nodes },
            status: "published",
          },
          overrideAccess: true,
        })
      );
    }

    /**
     * A site with a known default header and footer, the header placing
     * another component, and one edit saved to the header that has not gone
     * live.
     */
    async function site(t: TestNextly) {
      const logo = await component(t, "logo", []);
      const header = await component(t, "header", [
        {
          id: "logo-at",
          type: COMPONENT_INSTANCE_TYPE,
          version: 1,
          props: { componentId: logo },
        },
      ]);
      const footer = await component(t, "footer", []);
      // An edit saved to a published component, naming no status, waits as
      // its working draft while the published version stays live.
      await t.nextly.update({
        collection: "components",
        id: header,
        data: { title: "header, edited", _overwrite: true },
        overrideAccess: true,
      });
      await writeSitePartDefault(
        t.nextly,
        SLUGS,
        await readLayoutSettings(t.nextly, SLUGS),
        "header",
        { kind: "component", id: header }
      );
      await writeSitePartDefault(
        t.nextly,
        SLUGS,
        await readLayoutSettings(t.nextly, SLUGS),
        "footer",
        { kind: "component", id: footer }
      );
      return { logo, header, footer };
    }

    it("answers an author who may read components, as that author", async () => {
      const t = await boot();
      const { logo, header, footer } = await site(t);
      await person(t, "owner");
      const editor = await person(t, "editor");
      await grant(t, editor, ["read-components"]);

      const answer = await choices(await sessionOf(t, editor));

      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      // The sets are gone: no rows, and nothing is the default. The set
      // fields of the answer stay, so an editor opened before the upgrade
      // still reads it.
      expect(answer.body.items).toEqual([]);
      expect(answer.body.meta.defaultLayout).toBeNull();
      expect(answer.body.meta.layoutsCollection).toBe(LAYOUTS_SLUG);
      expect(answer.body.meta.canUpdateLayouts).toBe(false);
      // The site's own defaults, as this author reads them.
      expect(answer.body.meta.siteParts).toEqual({
        defaultHeader: header,
        noDefaultHeader: false,
        defaultFooter: footer,
        noDefaultFooter: false,
      });
      const parts = answer.body.meta.partComponents ?? {};
      expect(parts[header]).toMatchObject({
        title: "header",
        published: true,
      });
      expect(parts[footer]).toMatchObject({
        title: "footer",
        published: true,
      });
      // The regions the defaults draw, the nested one included.
      expect(Object.keys(answer.body.meta.regionComponents).sort()).toEqual(
        [header, footer].sort()
      );
      expect(Object.keys(answer.body.meta.regionDefinitions).sort()).toEqual(
        [header, footer, logo].sort()
      );
    });

    it("answers the parts a page names on its own, beside the site's defaults", async () => {
      const t = await boot();
      const { header, footer } = await site(t);
      const promo = await component(t, "promo-header", []);
      await person(t, "owner");
      const editor = await person(t, "editor");
      await grant(t, editor, ["read-components"]);

      const answer = await choices(await sessionOf(t, editor), {
        header: promo,
      });

      expect(answer.status).toBe(200);
      expect((answer.body.meta.partComponents ?? {})[promo]).toMatchObject({
        title: "promo-header",
        published: true,
      });
      expect(answer.body.meta.siteParts?.defaultHeader).toBe(header);
      // The page's own choice is drawn beside the site's defaults.
      expect(Object.keys(answer.body.meta.regionComponents).sort()).toEqual(
        [header, footer, promo].sort()
      );
      expect(Object.keys(answer.body.meta.regionDefinitions)).toContain(promo);
    });

    it("tells an author who may update a component of the edits not live in the region it draws", async () => {
      const t = await boot();
      const { header, footer } = await site(t);
      await person(t, "owner");
      const editor = await person(t, "editor");
      await grant(t, editor, ["read-components", "update-components"]);

      const answer = await choices(await sessionOf(t, editor));

      expect(answer.status).toBe(200);
      const regions = answer.body.meta.regionComponents;
      expect(regions[header]?.draftChangesNotLive).toBe(true);
      expect(regions[footer]?.draftChangesNotLive).toBe(false);
    });

    it("tells an author who may only read the component nothing of its edits", async () => {
      const t = await boot();
      const { header } = await site(t);
      await person(t, "owner");
      const reader = await person(t, "reader");
      await grant(t, reader, ["read-components"]);

      const answer = await choices(await sessionOf(t, reader));

      expect(answer.status).toBe(200);
      expect(
        answer.body.meta.regionComponents[header]?.draftChangesNotLive
      ).toBe(false);
    });

    it("gives someone who may only read pages the site's parts, to draw the page", async () => {
      const t = await boot();
      const { logo, header, footer } = await site(t);
      await person(t, "owner");
      const reader = await person(t, "pagereader");
      await grant(t, reader, ["read-pages"]);

      const answer = await choices(await sessionOf(t, reader));

      expect(answer.status).toBe(200);
      // As a visitor is drawn them: the published parts, and nothing of the
      // edit waiting on the header.
      expect(answer.body.meta.siteParts).toEqual({
        defaultHeader: header,
        noDefaultHeader: false,
        defaultFooter: footer,
        noDefaultFooter: false,
      });
      expect(
        answer.body.meta.regionComponents[header]?.draftChangesNotLive
      ).toBe(false);
      expect(Object.keys(answer.body.meta.regionDefinitions).sort()).toEqual(
        [header, footer, logo].sort()
      );
    });

    it("refuses someone who may read neither components nor anything the builder opens", async () => {
      const t = await boot();
      await site(t);
      await person(t, "owner");
      const blind = await person(t, "blind");
      // A read of something the builder never opens: its usage index.
      await grant(t, blind, ["read-nx_pb_class_usage"]);

      const answer = await choices(await sessionOf(t, blind));

      expect(answer.status).toBe(403);
    });
  }
);
