/**
 * The site's home page: an ordinary page of the Pages collection, chosen by
 * the site, served at `/` by the site's one content route.
 *
 * Through the real path: the choice is made through the plugin's route as a
 * signed-in person, the page is drawn by `createPublicContentPage` over
 * `pageBuilderContent()` inside its header and footer, and writes go through
 * the Direct API with the production revalidator recording what each one
 * expires (as `cached-site-pages.integration.test.ts` does).
 *
 * What separates a correct wiring from a plausible broken one:
 * - `/` draws the chosen page with its header and the components it places,
 *   and names `/` as its canonical address, not the page's own address;
 * - the page's own address answers with a permanent redirect to `/`, and a
 *   link to the page points at `/`;
 * - choosing another page reaches the cached `/`, and the old home page is
 *   served at its own address again;
 * - the home page cannot be deleted; unpublished, `/` answers not found (or
 *   the route's fallback), and published again it is the home page again;
 * - a person who may not publish pages cannot choose one, a document that is
 *   no page cannot be chosen, and a site that draws its home page in code
 *   refuses the choice.
 *
 * @module __tests__/home-page.integration.test
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createBlockResolver } from "@nextlyhq/blocks-react";
import { definePlugin } from "@nextlyhq/plugin-sdk";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { createPublicContentPage } from "@nextlyhq/blocks-react/next";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { container, ServiceContainer } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";
import {
  createDynamicHandlers,
  NextCacheRevalidator,
  registerCachedRead,
  runRegisteredRead,
  type NextCacheModule,
} from "nextly/runtime";
import { createElement, type ReactElement } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { claimKey, servedAddress } from "../address-claims/claim-key";
import { storedKey } from "../address-claims/claim-store";
import { ADDRESS_CLAIMS_SLUG } from "../collections/address-claims";
import { LAYOUTS_SLUG } from "../collections/layouts";
import {
  HOME_PAGE_CANDIDATE_PARAM,
  HOME_PAGE_HOLDS_PATH,
  HOME_PAGE_ROUTE_PATH,
} from "../home-page/contract";
import { HOME_PAGE_SERVICE } from "../home-page/service";
import {
  HOME_IN_CODE_REFUSAL,
  HOME_PAGE_DELETE_HINT,
  HOME_PAGE_DELETE_REFUSAL,
  HOME_PAGE_NOT_PUBLISHED,
} from "../home-page/words";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilderContent } from "../page-content";
import { pageBuilderLayouts } from "../page-layouts";
import { pageBuilder } from "../plugin";
import { loadSiteStyle } from "../site-style-load";
import { SITE_STYLE_SLUG } from "../site-style-storage";

import { PAGE_EDITOR_PERMISSIONS } from "./page-editor-permissions";

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);
const NOT_FOUND = { digest: "NEXT_HTTP_ERROR_FALLBACK;404" };

const idOf = (created: unknown) =>
  String((created as { item: { id: string | number } }).item.id);

const heading = (id: string, text: string) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text, level: "h2" },
});

/** The tags each cached read was handed, while a page is being rendered. */
let recording: Set<string> | undefined;
/** Every tag the production revalidator asked `next/cache` to expire. */
const expired: string[] = [];
const nextCache: NextCacheModule = {
  revalidateTag: tag => {
    expired.push(tag);
  },
  revalidatePath: () => {},
};

/** The digest a thrown redirect carries, or the error itself. */
async function thrown(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => "no error",
    (error: unknown) =>
      (error as { digest?: unknown } | null)?.digest ?? String(error)
  );
}

/** The production revalidator, over a `next/cache` that records. */
function useRecordingRevalidator(): void {
  container.registerSingleton(
    "cacheRevalidator",
    () => new NextCacheRevalidator(() => nextCache)
  );
}

/** The plugin's homepage service, as server code of the site reaches it. */
function homePageServiceOf(t: TestNextly): {
  choose(id: string | null): Promise<unknown>;
} {
  const plugins = (t.nextly as unknown as { plugins: Record<string, unknown> })
    .plugins;
  return (plugins[PAGE_BUILDER_PLUGIN_NAME] as Record<string, never>)[
    HOME_PAGE_SERVICE
  ];
}

/** A signed-in session for `userId`, as the admin's cookie carries it. */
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

let roles = 0;

/** A person holding a role with exactly the permissions named. */
async function personWith(
  t: TestNextly,
  name: string,
  slugs: readonly string[]
): Promise<string> {
  const created = await t.nextly.users.create({
    email: `${name}@example.com`,
    password: "Password123!",
    data: { name, isActive: true },
  });
  const userId = created.item.id;
  const permissions = await t.nextly.permissions.find({ limit: 500 });
  const ids = slugs.map(slug => {
    const found = permissions.items.find(item => item.slug === slug);
    if (found === undefined) throw new Error(`${slug} is not seeded`);
    return found.id;
  });
  roles += 1;
  const role = await t.nextly.roles.create({
    data: {
      name: `Home role ${roles}`,
      slug: `home-r-${roles}`,
      permissionIds: ids,
    },
  });
  const assigned = await new ServiceContainer(
    t.adapter
  ).userRoles.assignRoleToUser(userId, role.item.id);
  expect(assigned.success).toBe(true);
  return sessionOf(t, userId);
}

/** Call the plugin's home page route as the session's owner. */
async function homeRoute(
  cookie: string,
  method: "GET" | "POST",
  body?: unknown,
  query = ""
): Promise<{ status: number; body: Record<string, unknown> }> {
  const handlers = createDynamicHandlers();
  const sub = HOME_PAGE_ROUTE_PATH.split("/").filter(part => part !== "");
  const url = `${ORIGIN}/api/plugins/${PAGE_BUILDER_PLUGIN_NAME}/${sub.join("/")}${query}`;
  const response = await handlers[method](
    new Request(url, {
      method,
      headers: {
        cookie: `${cookie}; nextly_csrf=${CSRF}`,
        "x-csrf-token": CSRF,
        origin: ORIGIN,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    {
      params: Promise.resolve({
        params: ["plugins", ...PAGE_BUILDER_PLUGIN_NAME.split("/"), ...sub],
      }),
    }
  );
  const text = await response.text();
  // A request served through the dispatcher installs the runtime's own
  // revalidator, over the real `next/cache`; the recording one is put back
  // for the writes the test makes next.
  useRecordingRevalidator();
  return {
    status: response.status,
    body: (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>,
  };
}

/** What may choose the home page: the site's settings, and publishing pages. */
/** The title a read hook hides from every read but the system's own. */
const SECRET_TITLE = "Secret draft title";

/**
 * A plugin whose read hook hides a page's title from the reads it runs on,
 * as a site's field rule or tenant scoping would: a read that waives the
 * hooks (the system's) still sees it.
 */
const redactingReads = definePlugin({
  name: "@t/redacting-reads",
  version: "1.0.0",
  nextly: ">=0.0.0",
  init(ctx) {
    ctx.hooks.on("afterRead", "pages", hook => {
      const data = (hook as { data?: unknown }).data;
      const rows = Array.isArray(data) ? data : data == null ? [] : [data];
      for (const row of rows as Record<string, unknown>[]) {
        if (row.title === SECRET_TITLE) row.title = "Hidden";
      }
      return data;
    });
  },
});

const MAY_CHOOSE = [
  "manage-page-builder-site",
  "read-pages",
  "update-pages",
  ...PAGE_EDITOR_PERMISSIONS,
  "publish-pages",
] as const;

describe.each(getConfiguredTestDialects())(
  "the site's home page (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let manager = "";
    let homeId = "";
    let otherId = "";
    let headerId = "";
    let partId = "";
    let layoutId = "";
    /** The tags `/` is cached under, from its last render. */
    let rootTags = new Set<string>();

    async function component(slug: string, text: string): Promise<string> {
      return idOf(
        await t.nextly.create({
          collection: "components",
          data: {
            title: slug,
            slug,
            content: {
              formatVersion: 1,
              kind: "component",
              nodes: [heading(`${slug}-h`, text)],
            },
            status: "published",
          },
          overrideAccess: true,
        })
      );
    }

    async function page(
      title: string,
      slug: string,
      text: string,
      layout: string
    ): Promise<string> {
      return idOf(
        await t.nextly.create({
          collection: "pages",
          data: {
            title,
            slug,
            content: {
              formatVersion: 1,
              kind: "page",
              nodes: [
                heading(`${slug}-body`, text),
                {
                  id: `${slug}-place`,
                  type: "nextly/component-instance",
                  version: 1,
                  props: { componentId: partId },
                },
              ],
            },
            layout,
            status: "published",
          },
          overrideAccess: true,
        })
      );
    }

    /** The site's one content route, as the docs show it. */
    function route(
      home?: Parameters<typeof createPublicContentPage>[0]["home"]
    ) {
      return createPublicContentPage({
        ...pageBuilderContent({ nextly: t.nextly as never }),
        pages: {
          collections: ["pages"],
          field: "content",
          nextly: t.nextly as never,
          blocks: createBlockResolver(coreBlocks),
          layouts: pageBuilderLayouts({ nextly: t.nextly as never }),
          siteStyles: {
            read: () => loadSiteStyle({ nextly: t.nextly as never }),
            singles: [SITE_STYLE_SLUG],
          },
          metadata: (_entry, _context, derived) => ({
            ...(derived.canonical
              ? { alternates: { canonical: derived.canonical } }
              : {}),
          }),
        },
        ...(home === undefined ? {} : { home }),
      });
    }

    /** `segments` as the route draws it, recording `/`'s tags. */
    async function render(
      segments: string[],
      home?: Parameters<typeof route>[0]
    ): Promise<string> {
      recording = new Set();
      try {
        const element = (await route(home).ContentPage({
          params: { slug: segments },
        })) as ReactElement;
        if (segments.length === 0) rootTags = recording;
        return renderToStaticMarkup(element);
      } finally {
        recording = undefined;
      }
    }

    /**
     * `segments` as the route draws it, its async parts awaited: a list
     * reads its entries as it draws, which a static render cannot wait for.
     */
    async function streamed(segments: string[]): Promise<string> {
      const element = (await route().ContentPage({
        params: { slug: segments },
      })) as ReactElement;
      const stream = await renderToReadableStream(element, {
        onError(error) {
          throw error;
        },
      });
      await stream.allReady;
      return await new Response(stream).text();
    }

    /** Runs `write`, and answers whether it expired a tag `/` carries. */
    async function reachesRoot(
      write: () => Promise<unknown>
    ): Promise<boolean> {
      expired.length = 0;
      await write();
      expect(expired.length).toBeGreaterThan(0);
      return expired.some(tag => rootTags.has(tag));
    }

    /** The root claims, as `[locale, holder id]`. */
    async function rootClaims(): Promise<string[]> {
      const found = await t.nextly.find({
        collection: ADDRESS_CLAIMS_SLUG,
        overrideAccess: true,
        depth: 0,
        limit: 500,
      });
      return (found.items as Record<string, unknown>[])
        .filter(row => row.kind === "address" && row.path === "/")
        .map(row => `${String(row.locale)} ${String(row.holderId)}`)
        .sort();
    }

    beforeAll(async () => {
      useRecordingRevalidator();
      registerCachedRead(async (key, tags) => {
        const value = await runRegisteredRead(key);
        for (const tag of tags) recording?.add(tag);
        return value;
      }, true);
      t = await createTestNextly({
        dialect,
        plugins: [pageBuilder(), redactingReads],
        seedPublic: true,
      });
      headerId = await component("home-header", "Site header text");
      partId = await component("home-part", "Placed part text");
      layoutId = idOf(
        await t.nextly.create({
          collection: LAYOUTS_SLUG,
          data: {
            title: "Home layout",
            slug: "home-layout",
            areas: [{ area: "header", component: headerId }],
            status: "published",
          },
          overrideAccess: true,
        })
      );
      homeId = await page("Home", "home", "Welcome text", layoutId);
      otherId = await page("Other", "other", "Other text", layoutId);
      manager = await personWith(t, "home-manager", MAY_CHOOSE);
    });

    afterAll(async () => {
      registerCachedRead(async () => undefined, false);
      await t?.destroy();
    });

    it("answers / not found while no page is home, or draws the route's fallback", async () => {
      await expect(render([])).rejects.toMatchObject(NOT_FOUND);
      const html = await render([], {
        fallback: () => createElement("p", null, "Welcome to your new site"),
      });
      expect(html).toContain("Welcome to your new site");
      const head = await route({
        fallback: () => createElement("p", null, "Welcome to your new site"),
        metadata: async () => ({ title: "Welcome" }),
      }).generateMetadata({ params: Promise.resolve({ slug: [] }) } as never);
      expect(head.title).toBe("Welcome");
      const answer = await homeRoute(manager, "GET");
      expect(answer.status).toBe(200);
      expect(answer.body).toMatchObject({ page: null, mode: "pages" });
    });

    it("chooses a page as home: / draws it inside its header, with what it places, its canonical /", async () => {
      const chosen = await homeRoute(manager, "POST", { page: homeId });
      expect(chosen.status).toBe(200);
      const html = await render([]);
      expect(html).toContain("Welcome text");
      expect(html).toContain("Site header text");
      expect(html).toContain("Placed part text");
      const metadata = await route().generateMetadata({
        params: Promise.resolve({ slug: [] }),
      } as never);
      expect(metadata.alternates?.canonical).toBe("/");
      const answer = await homeRoute(manager, "GET");
      expect(answer.body).toMatchObject({
        page: { id: homeId, title: "Home", slug: "home" },
      });
    });

    it("redirects the home page's own address to /, and links to it point at /", async () => {
      expect(await thrown(render(["home"]))).toMatch(
        /^NEXT_REDIRECT;.*;\/;308;/
      );
      const content = pageBuilderContent({ nextly: t.nextly as never });
      expect(await content.entryPath("pages", homeId, undefined)).toBe("/");
      expect(await content.entryPath("pages", otherId, undefined)).toBe(
        "/other"
      );
      const batch = await content.entryPaths(
        "pages",
        [homeId, otherId],
        undefined
      );
      expect(batch.get(homeId)).toBe("/");
      expect(batch.get(otherId)).toBe("/other");
    });

    it("pre-renders / beside the pages", async () => {
      const params = await route().generateStaticParams();
      expect(params).toContainEqual({ slug: [] });
    });

    it("holds / in the address store for the home page alone", async () => {
      expect(await rootClaims()).toEqual([`en ${homeId}`]);
    });

    it("tells the admin the homepage's Delete is held and what its Unpublish asks, and nothing of other pages", async () => {
      const handlers = createDynamicHandlers();
      const sub = HOME_PAGE_HOLDS_PATH.split("/").filter(part => part !== "");
      const response = await handlers.GET(
        new Request(
          `${ORIGIN}/api/plugins/${PAGE_BUILDER_PLUGIN_NAME}/${sub.join("/")}?ids=${homeId},${otherId}`,
          { headers: { cookie: manager } }
        ),
        {
          params: Promise.resolve({
            params: ["plugins", ...PAGE_BUILDER_PLUGIN_NAME.split("/"), ...sub],
          }),
        }
      );
      useRecordingRevalidator();
      expect(response.status).toBe(200);
      const body = (await response.json()) as { items: unknown[] };
      expect(body.items).toEqual([
        { id: homeId, action: "delete", reason: HOME_PAGE_DELETE_HINT },
        {
          id: homeId,
          action: "unpublish",
          title: "Unpublish the homepage?",
          text: "Visitors to / will see “Page not found” until you publish it again or set another homepage.",
        },
      ]);
    });

    it("refuses to delete the home page", async () => {
      await expect(
        t.nextly.delete({
          collection: "pages",
          id: homeId,
          overrideAccess: true,
        })
      ).rejects.toThrow(HOME_PAGE_DELETE_REFUSAL);
      expect(await render([])).toContain("Welcome text");
    });

    it("answers / not found while the home page is unpublished, and it is home again once published", async () => {
      const status = (value: "draft" | "published") =>
        t.nextly.update({
          collection: "pages",
          id: homeId,
          data: { status: value, _overwrite: true },
          overrideAccess: true,
        });
      await render([]);
      expect(await reachesRoot(() => status("draft"))).toBe(true);
      await expect(render([])).rejects.toMatchObject(NOT_FOUND);
      expect(await rootClaims()).toEqual([`en ${homeId}`]);
      await status("published");
      expect(await render([])).toContain("Welcome text");
    });

    it("choosing another page reaches /, and the old home page is served at its own address again", async () => {
      await render([]);
      // Through the service the route sets it by, outside a request, where
      // the recording revalidator sees what the change expires.
      expect(
        await reachesRoot(() => homePageServiceOf(t).choose(otherId))
      ).toBe(true);
      expect(await render([])).toContain("Other text");
      expect(await render(["home"])).toContain("Welcome text");
      expect(await thrown(render(["other"]))).toMatch(/;\/;308;/);
      expect(await rootClaims()).toEqual([`en ${otherId}`]);
      // No longer the home page, so it may be deleted.
      const spare = await page("Spare", "spare", "Spare text", layoutId);
      await homeRoute(manager, "POST", { page: spare });
      await t.nextly.delete({
        collection: "pages",
        id: otherId,
        overrideAccess: true,
      });
      await homeRoute(manager, "POST", { page: homeId });
      await t.nextly.delete({
        collection: "pages",
        id: spare,
        overrideAccess: true,
      });
    });

    it("Set as homepage… writes the one value Settings › General reads, and says it changed the homepage", async () => {
      // A page of its own: an earlier case deletes the other page it uses.
      const chosen = await page(
        "Chosen from the list",
        "chosen-from-the-list",
        "Chosen text",
        layoutId
      );
      // "Set as homepage…" on a row of the Pages list: its write, as its
      // dialog sends it.
      const set = await homeRoute(manager, "POST", { page: chosen });
      expect(set.status).toBe(200);
      expect(set.body.message).toBe("Homepage updated.");
      // General reads the homepage through the same route the list's badge
      // and the builder read: that page, and no other.
      const read = await homeRoute(manager, "GET");
      expect(read.status).toBe(200);
      expect((read.body.page as { id?: unknown } | null)?.id).toBe(chosen);
      // One stored value: the root claim, held by that page alone.
      expect(await rootClaims()).toEqual([`en ${chosen}`]);
      // Chosen in General (the same write) and read back by the list.
      await homeRoute(manager, "POST", { page: homeId });
      const back = await homeRoute(manager, "GET");
      expect((back.body.page as { id?: unknown } | null)?.id).toBe(homeId);
      expect(await rootClaims()).toEqual([`en ${homeId}`]);
    });

    it("clears the home page: / answers not found, and the page keeps its own address", async () => {
      expect((await homeRoute(manager, "POST", { page: null })).status).toBe(
        200
      );
      expect(await rootClaims()).toEqual([]);
      await expect(render([])).rejects.toMatchObject(NOT_FOUND);
      expect(await render(["home"])).toContain("Welcome text");
      await homeRoute(manager, "POST", { page: homeId });
    });

    // Settings opens for someone who may change only the site's design, on
    // Fonts; General's homepage write still refuses them at the server, even
    // holding every page permission the choice asks besides the site's.
    it("refuses a person who may change the design and publish pages but not manage the site", async () => {
      const designer = await personWith(t, "home-designer", [
        "read-site-style",
        "update-site-style",
        "read-pages",
        "update-pages",
        "publish-pages",
      ]);
      expect(
        (await homeRoute(designer, "POST", { page: otherId })).status
      ).toBe(403);
    });

    it("refuses a person who may not publish pages, and a document that is no page", async () => {
      const editor = await personWith(t, "home-editor", [
        "manage-page-builder-site",
        "read-pages",
        "update-pages",
        ...PAGE_EDITOR_PERMISSIONS,
      ]);
      expect((await homeRoute(editor, "POST", { page: otherId })).status).toBe(
        403
      );
      expect(
        (await homeRoute(manager, "POST", { page: headerId })).status
      ).toBe(404);
      expect(
        (await homeRoute(manager, "POST", { page: "missing" })).status
      ).toBe(404);
      expect(await rootClaims()).toEqual([`en ${homeId}`]);
    });

    it("names a page to a reader only as the reader's own reads may see it", async () => {
      const secret = idOf(
        await t.nextly.create({
          collection: "pages",
          data: {
            title: SECRET_TITLE,
            slug: "secret-draft",
            content: { formatVersion: 1, kind: "page", nodes: [] },
            status: "draft",
          },
          overrideAccess: true,
        })
      );
      const reader = await personWith(t, "home-reader", ["read-pages"]);
      const asked = await homeRoute(
        reader,
        "GET",
        undefined,
        `?${HOME_PAGE_CANDIDATE_PARAM}=${encodeURIComponent(secret)}`
      );
      expect(asked.status).toBe(200);
      // The reader's own read hides the title; the route names the page as
      // that read does, never as the system sees it.
      expect(JSON.stringify(asked.body)).not.toContain(SECRET_TITLE);
      expect(asked.body).toMatchObject({ candidate: { title: "Hidden" } });
      await t.nextly.delete({
        collection: "pages",
        id: secret,
        overrideAccess: true,
      });
    });

    it("refuses a page that is not published, saying to publish it first", async () => {
      const draft = idOf(
        await t.nextly.create({
          collection: "pages",
          data: {
            title: "Draft",
            slug: "draft-home",
            content: { formatVersion: 1, kind: "page", nodes: [] },
            status: "draft",
          },
          overrideAccess: true,
        })
      );
      const refused = await homeRoute(manager, "POST", { page: draft });
      expect(refused.status).toBe(409);
      expect(JSON.stringify(refused.body)).toContain(HOME_PAGE_NOT_PUBLISHED);
      expect(await rootClaims()).toEqual([`en ${homeId}`]);
    });

    it("splits a list on the homepage into pages: / is the first, its own address's spaces the rest", async () => {
      const newsId = idOf(
        await t.nextly.create({
          collection: "pages",
          data: {
            title: "News",
            slug: "news",
            content: {
              formatVersion: 1,
              kind: "page",
              nodes: [
                heading("news-body", "News text"),
                {
                  id: "news-list",
                  type: "core/collection-loop",
                  version: 1,
                  props: { collection: "pages", limit: 1, paginate: true },
                  slots: { children: [], empty: [] },
                },
              ],
            },
            status: "published",
          },
          overrideAccess: true,
        })
      );
      await homeRoute(manager, "POST", { page: newsId });
      const first = await streamed([]);
      expect(first).toContain("News text");
      // The list's later pages are the ones the store gives the page, under
      // its own address; none of them is under the root.
      expect(first).toContain('href="/news/page/2"');
      expect(first).not.toContain('href="/page/2"');
      expect(await streamed(["news", "page", "2"])).toContain("News text");
      await homeRoute(manager, "POST", { page: homeId });
      await t.nextly.delete({
        collection: "pages",
        id: newsId,
        overrideAccess: true,
      });
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a site that draws its home page in code (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        plugins: [pageBuilder({ siteHomePage: "code" })],
        seedPublic: true,
      });
    });

    afterAll(async () => {
      await t?.destroy();
    });

    it("refuses to choose a page as home, and says so", async () => {
      const cookie = await personWith(t, "code-manager", MAY_CHOOSE);
      const created = idOf(
        await t.nextly.create({
          collection: "pages",
          data: {
            title: "Home",
            slug: "home",
            content: { formatVersion: 1, kind: "page", nodes: [] },
            status: "published",
          },
          overrideAccess: true,
        })
      );
      const read = await homeRoute(cookie, "GET");
      expect(read.body).toMatchObject({ page: null, mode: "code" });
      const refused = await homeRoute(cookie, "POST", { page: created });
      expect(refused.status).toBe(409);
      expect(JSON.stringify(refused.body)).toContain(HOME_IN_CODE_REFUSAL);
    });

    it("lets a page that was the homepage before the code took / over be cleared and deleted", async () => {
      const cookie = await personWith(t, "code-clearer", MAY_CHOOSE);
      const former = idOf(
        await t.nextly.create({
          collection: "pages",
          data: {
            title: "Former home",
            slug: "former-home",
            content: { formatVersion: 1, kind: "page", nodes: [] },
            status: "published",
          },
          overrideAccess: true,
        })
      );
      // The root it held while the site chose its homepage among its pages.
      const root = servedAddress("en", "/");
      if (root === null) throw new Error("/ names no address");
      const claim = {
        collection: ADDRESS_CLAIMS_SLUG,
        data: {
          claimKey: storedKey(claimKey("address", root)),
          kind: "address",
          locale: "en",
          path: "/",
          holderCollection: "pages",
          holderId: former,
        },
        overrideAccess: true,
      } as never;
      await t.nextly.create(claim);
      // The root is the code's: the page is still served at its own
      // address, and links to it name that address, not `/`.
      const content = pageBuilderContent({ nextly: t.nextly as never });
      expect(await content.entryPath("pages", former, undefined)).toBe(
        "/former-home"
      );
      const route = createPublicContentPage({
        ...content,
        pages: {
          collections: ["pages"],
          field: "content",
          nextly: t.nextly as never,
          blocks: createBlockResolver(coreBlocks),
        },
      });
      expect(
        await thrown(
          route.ContentPage({ params: { slug: ["former-home"] } } as never)
        )
      ).toBe("no error");
      // Clearing is allowed: the choice is given up, and nothing is set.
      const cleared = await homeRoute(cookie, "POST", { page: null });
      expect(cleared.status).toBe(200);
      // And a root left behind holds nothing back: `/` is the code's.
      await t.nextly.create(claim);
      await t.nextly.delete({
        collection: "pages",
        id: former,
        overrideAccess: true,
      });
      const left = await t.nextly.find({
        collection: ADDRESS_CLAIMS_SLUG,
        where: { holderId: { equals: former } },
        overrideAccess: true,
        depth: 0,
      });
      expect(left.items).toEqual([]);
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "the home page on a site in two languages (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let homeId = "";

    /** The site's one content route under a `[locale]` segment. */
    function route() {
      return createPublicContentPage({
        ...pageBuilderContent({ nextly: t.nextly as never }),
        pages: {
          collections: ["pages"],
          field: "content",
          nextly: t.nextly as never,
          blocks: createBlockResolver(coreBlocks),
          locale: "en",
        },
      });
    }

    /** `segments` in `locale`, as the route under `[locale]` draws it. */
    async function render(locale: string, segments: string[]) {
      const element = (await route().ContentPage({
        params: Promise.resolve({ locale, slug: segments }),
      } as never)) as ReactElement;
      return renderToStaticMarkup(element);
    }

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        plugins: [pageBuilder()],
        seedPublic: true,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
      } as never);
      homeId = idOf(
        await t.nextly.create({
          collection: "pages",
          data: {
            title: "Home",
            slug: "home",
            content: {
              formatVersion: 1,
              kind: "page",
              nodes: [heading("home-body", "Welcome text")],
            },
            status: "published",
          },
          locale: "en",
          overrideAccess: true,
        } as never)
      );
      // Its German version, with its own title and address as a translated
      // page has; its blocks are one document for every language.
      await t.nextly.update({
        collection: "pages",
        id: homeId,
        data: {
          title: "Startseite",
          slug: "home",
          status: "published",
          _overwrite: true,
        },
        locale: "de",
        overrideAccess: true,
      } as never);
      const manager = await personWith(t, "lang-manager", MAY_CHOOSE);
      expect((await homeRoute(manager, "POST", { page: homeId })).status).toBe(
        200
      );
    });

    afterAll(async () => {
      await t?.destroy();
    });

    it("serves each language's home page at its own home root", async () => {
      // A page's blocks are one document for every language, so each
      // language's home root draws the same page, read in that language.
      expect(await render("en", [])).toContain("Welcome text");
      expect(await render("de", [])).toContain("Welcome text");
    });

    it("redirects the page's own address in each language to that language's home root", async () => {
      // Under a `[locale]` segment every language's address carries its
      // language, the site's default included, as its other pages' do.
      expect(await thrown(render("en", ["home"]))).toMatch(/;\/en;308;/);
      expect(await thrown(render("de", ["home"]))).toMatch(/;\/de;308;/);
    });

    it("names the root as the page's address in each language", async () => {
      const content = pageBuilderContent({ nextly: t.nextly as never });
      expect(await content.entryPath("pages", homeId, "en")).toBe("/");
      expect(await content.entryPath("pages", homeId, "de")).toBe("/");
    });

    it("takes the root in a language it lacks when the homepage is saved", async () => {
      // As a homepage unpublished when a language was added stands: its
      // root held in English alone.
      const roots = await t.nextly.find({
        collection: ADDRESS_CLAIMS_SLUG,
        where: { holderId: { equals: homeId } },
        overrideAccess: true,
        depth: 0,
        limit: 50,
      });
      const german = (roots.items as Record<string, unknown>[]).find(
        row => row.kind === "address" && row.path === "/" && row.locale === "de"
      );
      expect(german).toBeDefined();
      await t.nextly.delete({
        collection: ADDRESS_CLAIMS_SLUG,
        id: String(german?.id),
        overrideAccess: true,
      });
      await t.nextly.update({
        collection: "pages",
        id: homeId,
        data: { title: "Home", status: "published", _overwrite: true },
        locale: "en",
        overrideAccess: true,
      } as never);
      expect(await render("de", [])).toContain("Welcome text");
    });

    it("gives up the old homepage's root in a language the site no longer serves", async () => {
      // The root the homepage held in a language since removed from the
      // site: kept by its own saves, which never give up a root.
      const root = servedAddress("fr", "/");
      if (root === null) throw new Error("/ names no address");
      await t.nextly.create({
        collection: ADDRESS_CLAIMS_SLUG,
        data: {
          claimKey: storedKey(claimKey("address", root)),
          kind: "address",
          locale: "fr",
          path: "/",
          holderCollection: "pages",
          holderId: homeId,
        },
        overrideAccess: true,
      } as never);
      const otherId = idOf(
        await t.nextly.create({
          collection: "pages",
          data: {
            title: "Other",
            slug: "other",
            content: { formatVersion: 1, kind: "page", nodes: [] },
            status: "published",
          },
          locale: "en",
          overrideAccess: true,
        } as never)
      );
      const manager = await personWith(t, "lang-chooser", MAY_CHOOSE);
      expect((await homeRoute(manager, "POST", { page: otherId })).status).toBe(
        200
      );
      // Left there, the old homepage would still read as home, and take the
      // root back in every language the next time its claims are settled.
      const found = await t.nextly.find({
        collection: ADDRESS_CLAIMS_SLUG,
        overrideAccess: true,
        depth: 0,
        limit: 500,
      });
      const roots = (found.items as Record<string, unknown>[])
        .filter(row => row.kind === "address" && row.path === "/")
        .map(row => `${String(row.locale)} ${String(row.holderId)}`)
        .sort();
      expect(roots).toEqual([`de ${otherId}`, `en ${otherId}`]);
    });
  }
);
