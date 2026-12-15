/**
 * The reads behind the Components list, against a real instance, through
 * Nextly's own request handler with a signed session:
 *
 * - `GET /components/used-on`: how many pages use each component, by the
 *   same count the component's own view says (the facts route), the site's
 *   default header included; a component placed on one page, or named as one
 *   page's header, used on exactly one.
 * - `GET /site/parts/defaults`: the site's default header and footer ids to a
 *   reader of components who may not open Settings (whose own read refuses
 *   them), and nothing else of the settings.
 * - Both refused to a signed-in person who may not read components.
 *
 * @module __tests__/library-lists.integration.test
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
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LAYOUTS_SLUG } from "../collections/layouts";
import { componentUsageIndex } from "../component-usage";
import { PAGE_BUILDER_SETTINGS_SLUG } from "../default-layout/settings-single";
import {
  readLayoutSettings,
  writeSitePartDefault,
} from "../default-layout/store";
import {
  componentFactsPath,
  PAGE_BUILDER_PLUGIN_NAME,
  SITE_PARTS_ROUTE_PATH,
  type ComponentFactsResponse,
} from "../library-contract";
import {
  COMPONENT_USED_ON_ROUTE_PATH,
  SITE_DEFAULTS_ROUTE_PATH,
  USED_ON_IDS_PARAM,
} from "../library-lists-contract";
import { pageBuilder } from "../plugin";
import { USAGE_BACKFILL_JOB } from "../usage-backfill-job";
import {
  USAGE_HEALTH_SERVICE,
  type UsageHealthService,
} from "../usage-health-service";
import { indexIsWhole } from "../usage-index-health";

const SLUGS = {
  layouts: LAYOUTS_SLUG,
  settings: PAGE_BUILDER_SETTINGS_SLUG,
} as const;
const ORIGIN = "http://localhost";

const idOf = (created: unknown) =>
  String((created as { item: { id: string | number } }).item.id);

describe.each(getConfiguredTestDialects())(
  "the Components list's reads (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let plugin = pageBuilder();
    /** Reads components, and may not open the site's settings. */
    let reader = "";
    /** Signed in, with no permission at all. */
    let nobody = "";
    const ids = { siteHeader: "", promo: "", card: "", unused: "" };

    /** A signed-in person holding `permissions` (by slug), as a cookie. */
    async function signedIn(
      email: string,
      permissions: readonly string[]
    ): Promise<string> {
      const created = await t.nextly.users.create({
        email,
        password: "Password123!",
        data: { name: email, isActive: true },
      });
      const userId = created.item.id;
      if (permissions.length > 0) {
        const seeded = await t.nextly.permissions.find({ limit: 500 });
        const permissionIds = permissions.map(slug => {
          const found = seeded.items.find(item => item.slug === slug);
          if (found === undefined) throw new Error(`${slug} is not seeded`);
          return found.id;
        });
        const role = await t.nextly.roles.create({
          data: { name: email, slug: email.split("@")[0], permissionIds },
        });
        const assigned = await new ServiceContainer(
          t.adapter
        ).userRoles.assignRoleToUser(userId, role.item.id);
        expect(assigned.success).toBe(true);
      }
      const token = await signAccessToken(
        buildClaims({
          userId,
          email,
          name: email,
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      return `nextly_session=${token}`;
    }

    /** One GET of a page builder route, as `cookie`. */
    async function get(
      cookie: string,
      pathAndQuery: string
    ): Promise<{ status: number; text: string; body: unknown }> {
      const handlers = createDynamicHandlers();
      const [path = "", query = ""] = pathAndQuery.split("?");
      const sub = path.split("/").filter(Boolean);
      const url = `${ORIGIN}/api/plugins/${PAGE_BUILDER_PLUGIN_NAME}/${sub.join("/")}${query === "" ? "" : `?${query}`}`;
      const response = await handlers.GET(
        new Request(url, { headers: { cookie, origin: ORIGIN } }),
        {
          params: Promise.resolve({
            params: ["plugins", ...PAGE_BUILDER_PLUGIN_NAME.split("/"), ...sub],
          }),
        }
      );
      const text = await response.text();
      const parsed: unknown = text === "" ? {} : JSON.parse(text);
      const body =
        typeof parsed === "object" && parsed !== null && "item" in parsed
          ? parsed.item
          : parsed;
      return { status: response.status, text, body };
    }

    function usedOnPath(...asked: string[]): string {
      return `${COMPONENT_USED_ON_ROUTE_PATH}?${new URLSearchParams({
        [USED_ON_IDS_PARAM]: asked.join(","),
      }).toString()}`;
    }

    async function component(
      title: string,
      area: "header" | "footer" | ""
    ): Promise<string> {
      return idOf(
        await t.nextly.create({
          collection: "components",
          data: {
            title,
            slug: title.toLowerCase().replaceAll(" ", "-"),
            area,
            content: { formatVersion: 1, kind: "component", nodes: [] },
            status: "published",
          },
          overrideAccess: true,
        })
      );
    }

    async function page(
      slug: string,
      choice: Record<string, unknown>,
      places?: string
    ): Promise<void> {
      await t.nextly.create({
        collection: "pages",
        data: {
          title: `Title ${slug}`,
          slug,
          content: {
            formatVersion: 1,
            kind: "page",
            nodes:
              places === undefined
                ? []
                : [
                    {
                      id: `${slug}-card`,
                      type: COMPONENT_INSTANCE_TYPE,
                      version: 1,
                      props: { componentId: places },
                    },
                  ],
          },
          ...choice,
          status: "published",
        },
        overrideAccess: true,
      });
    }

    /** The usage index swept until whole, as a running site keeps it. */
    async function indexSettled(): Promise<void> {
      const job = plugin.contributes?.jobs?.find(
        entry => entry.slug === USAGE_BACKFILL_JOB
      );
      const health = plugin.contributes?.services?.[
        USAGE_HEALTH_SERVICE
      ]?.() as UsageHealthService | undefined;
      if (job === undefined || health === undefined) {
        throw new Error("the page builder contributed no backfill job");
      }
      for (let tick = 0; tick < 20; tick += 1) {
        if (indexIsWhole(await health.read(componentUsageIndex))) return;
        await job.handler(
          null as never,
          {
            user: null,
            now: new Date(),
            deadline: new Date(Date.now() + 60_000),
            content: {},
          } as never
        );
      }
      throw new Error("the usage index never became whole");
    }

    beforeAll(async () => {
      plugin = pageBuilder();
      t = await createTestNextly({
        dialect,
        plugins: [plugin],
        seedPublic: true,
      });
      ids.siteHeader = await component("Main header", "header");
      ids.promo = await component("Promo header", "header");
      ids.card = await component("Feature card", "");
      ids.unused = await component("Spare card", "");
      // The site's header is Main header; its footer is None.
      await writeSitePartDefault(
        t.nextly,
        SLUGS,
        await readLayoutSettings(t.nextly, SLUGS),
        "header",
        { kind: "component", id: ids.siteHeader }
      );
      await writeSitePartDefault(
        t.nextly,
        SLUGS,
        await readLayoutSettings(t.nextly, SLUGS),
        "footer",
        { kind: "none" }
      );
      // Two pages follow the site's header; Black Friday names its own and
      // places the card.
      await page("home", {});
      await page("about", {});
      await page("black-friday", { header: ids.promo }, ids.card);
      await indexSettled();
      // The site's first person, so neither below is the site's owner.
      await signedIn("owner@example.com", []);
      reader = await signedIn("reader@example.com", ["read-components"]);
      nobody = await signedIn("nobody@example.com", []);
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
    });

    it("counts the pages using each component, as the component's own view counts them", async () => {
      const answer = await get(
        reader,
        usedOnPath(ids.siteHeader, ids.promo, ids.card, ids.unused)
      );
      expect(answer.status, answer.text).toBe(200);
      const body = answer.body as Record<
        string,
        { pages: number; floor: boolean }
      >;
      expect(body[ids.promo]).toEqual({ pages: 1, floor: false });
      expect(body[ids.card]).toEqual({ pages: 1, floor: false });
      expect(body[ids.unused]).toEqual({ pages: 0, floor: false });
      // The site's header: every page following the default, by the one
      // count the component's view says too.
      const facts = await get(reader, componentFactsPath(ids.siteHeader));
      expect(facts.status, facts.text).toBe(200);
      const pages = (facts.body as ComponentFactsResponse).pages;
      expect(pages?.complete).toBe(true);
      expect(body[ids.siteHeader]).toEqual({
        pages: pages?.count,
        floor: false,
      });
      expect(body[ids.siteHeader]?.pages).toBeGreaterThanOrEqual(2);
    });

    it("answers nothing for an id that names no component", async () => {
      const answer = await get(reader, usedOnPath(ids.promo, "no-such-id"));
      expect(answer.status, answer.text).toBe(200);
      expect(Object.keys(answer.body as object)).toEqual([ids.promo]);
    });

    it("tells a reader of components the site's default header and footer, and nothing else", async () => {
      // Settings' own read asks the site permission, which they lack.
      const settings = await get(reader, SITE_PARTS_ROUTE_PATH);
      expect(settings.status, settings.text).toBe(403);

      const defaults = await get(reader, SITE_DEFAULTS_ROUTE_PATH);
      expect(defaults.status, defaults.text).toBe(200);
      expect(defaults.body).toStrictEqual({
        header: ids.siteHeader,
        footer: null,
      });
    });

    it("refuses both reads to someone who may not read components", async () => {
      const usedOn = await get(nobody, usedOnPath(ids.promo));
      expect(usedOn.status, usedOn.text).toBe(403);
      expect(usedOn.text).not.toContain(ids.promo);
      const defaults = await get(nobody, SITE_DEFAULTS_ROUTE_PATH);
      expect(defaults.status, defaults.text).toBe(403);
      expect(defaults.text).not.toContain(ids.siteHeader);
    });
  }
);
