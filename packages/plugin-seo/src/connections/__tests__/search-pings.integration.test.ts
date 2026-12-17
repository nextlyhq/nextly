/**
 * Search pings by the site's environment, on every configured dialect, with
 * IndexNow switched on and its endpoint stood in for: nothing here reaches
 * the network.
 *
 * - A production site tells IndexNow of a published page, as it always has.
 * - A local site, a staging site and a Vercel preview deployment (staging)
 *   tell it nothing, and keep no attempt for the Connections tab.
 * - A held production site (its `NEXTLY_ENV` names no environment, so its
 *   environment is the host's) tells it nothing either: what it noted waits
 *   in the plugin's settings, counted in the held banner's answer as search
 *   pings, and none of it is kept on any other site.
 * - What waited is told with the next notice of a production site that isn't
 *   held, and then waits no more.
 * - The Connections route, which the Overview reads, says which of these the
 *   site is.
 *
 * Search Console only reads from Google, with read-only access, and submits
 * nothing, so it has no ping to hold.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type {
  PluginContext,
  PluginDefinition,
  PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { defineCollection, text } from "nextly";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { lastCatchUp } from "../../address-record/catch-up";
import { keptSeoContext } from "../../not-found/report";
import { seoPlugin } from "../../plugin";
import { SEO_SETTINGS_SLUG } from "../../settings/contract";
import { CONNECTIONS_ROUTE_PATH, type ConnectionsBody } from "../contract";
import { flushIndexNow } from "../indexnow";
import type { IndexNowNotice } from "../indexnow-send";
import { readConnections, writeConnections } from "../store";

/** What the stand-in IndexNow endpoint was sent. */
const indexNow = vi.hoisted(() => ({ notices: [] as IndexNowNotice[] }));

vi.mock("../indexnow-send", async importOriginal => {
  const real = await importOriginal<typeof import("../indexnow-send")>();
  return {
    ...real,
    sendIndexNow: async (_fetch: unknown, notice: IndexNowNotice) => {
      indexNow.notices.push(notice);
      return 200;
    },
  };
});

const SITE = "https://acme.example";

/** The deploys, the environment each gives, and whether the site starts held. */
const DEPLOYS = [
  {
    name: "NEXTLY_ENV=production",
    env: { NEXTLY_ENV: "production" },
    pings: "sent",
  },
  { name: "NEXTLY_ENV=local", env: { NEXTLY_ENV: "local" }, pings: "local" },
  {
    name: "NEXTLY_ENV=staging",
    env: { NEXTLY_ENV: "staging" },
    pings: "staging",
  },
  {
    name: "a Vercel preview deployment",
    env: { NEXTLY_ENV: "", VERCEL_ENV: "preview" },
    pings: "staging",
  },
  // A value that is no environment starts the site held, its environment
  // the host's: Vercel's production.
  {
    name: "a held production site",
    env: { NEXTLY_ENV: "live", VERCEL_ENV: "production" },
    pings: "held",
  },
] as const;

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  indexNow.notices.length = 0;
  vi.unstubAllEnvs();
});

/** Boot a site with the SEO plugin, as `env` deploys it, IndexNow on. */
async function boot(dialect: TestDialect, env: Record<string, string>) {
  for (const [name, value] of Object.entries(env)) {
    vi.stubEnv(name, value);
  }
  if (!("VERCEL_ENV" in env)) vi.stubEnv("VERCEL_ENV", undefined);
  const plugin = seoPlugin({ collections: ["pages"], baseUrl: SITE });
  const t = await createTestNextly({
    dialect,
    plugins: [plugin],
    collections: [
      defineCollection({
        slug: "pages",
        status: true,
        access: { read: () => true },
        fields: [text({ name: "title" }), text({ name: "slug" })],
        publicAddress: "/{slug}",
      }),
    ],
  });
  current = t;
  await lastCatchUp();
  const seo = keptSeoContext();
  if (seo === undefined) throw new Error("the SEO plugin never started");
  await t.nextly.updateSingle({
    slug: SEO_SETTINGS_SLUG,
    data: { _overwrite: true, productionAddresses: [SITE], indexNow: true },
  });
  return { t, plugin, seo };
}

/** Publish a page, and send what IndexNow noted at once: what it was told. */
async function publishAndTell(t: TestNextly, slug: string): Promise<string[]> {
  await t.nextly.create({
    collection: "pages",
    data: { title: slug, slug, status: "published" },
  });
  // Saves announce their addresses once they commit; then the notes are
  // sent at once rather than once they settle.
  await t.events.settle();
  await flushIndexNow();
  return indexNow.notices.flatMap(notice => notice.urlList);
}

/**
 * What the held banner counts as waiting (`GET /api/environment/held`),
 * asked as a signed-in key, as every signed-in person may.
 */
async function heldBannerWaiting(
  t: TestNextly
): Promise<{ count: number; words?: { one: string } }[]> {
  const owner = await t.nextly.users.create({
    data: {
      email: "owner@example.com",
      password: "Password123!",
      name: "Owner",
      isActive: true,
    },
  });
  // A role that may read the site's pages: any signed-in caller is told.
  const seeded = await t.nextly.permissions.find({ limit: 500 });
  const readPages = seeded.items.find(item => item.slug === "read-pages");
  if (readPages === undefined) throw new Error("read-pages is not seeded");
  const role = await t.nextly.roles.create({
    data: { name: "Reader", slug: "reader", permissionIds: [readPages.id] },
  });
  const keys = t.getService("apiKeyService") as unknown as {
    createApiKey(
      userId: string,
      input: {
        name: string;
        tokenType: string;
        roleId: string;
        expiresIn: string;
      }
    ): Promise<{ key: string }>;
  };
  const { key } = await keys.createApiKey(String(owner.item.id), {
    name: "reader",
    tokenType: "role-based",
    roleId: String(role.item.id),
    expiresIn: "unlimited",
  });
  const segments = ["environment", "held"];
  const response = await createDynamicHandlers().GET(
    new Request(`${SITE}/admin/api/${segments.join("/")}`, {
      headers: { authorization: `Bearer ${key}` },
    }),
    { params: Promise.resolve({ params: segments }) }
  );
  const body = (await response.json()) as {
    waiting?: { count: number; words?: { one: string } }[];
    data?: { waiting?: { count: number; words?: { one: string } }[] };
  };
  return body.waiting ?? body.data?.waiting ?? [];
}

/** The Connections route's answer, as the Overview reads it. */
async function connections(
  plugin: PluginDefinition,
  seo: PluginContext
): Promise<ConnectionsBody> {
  const route = plugin.contributes?.routes?.find(
    each => each.method === "GET" && each.path === CONNECTIONS_ROUTE_PATH
  );
  if (route === undefined) throw new Error("no connections route");
  const ctx = {
    ...seo,
    caller: { can: async () => true },
    params: {},
  } as unknown as PluginRouteContext;
  const response = await route.handler(
    new Request(`${SITE}/admin/api/plugins/@nextlyhq/plugin-seo/connections`),
    ctx
  );
  return (await response.json()) as ConnectionsBody;
}

describe.each(getConfiguredTestDialects())(
  "search pings by environment (%s)",
  (dialect: TestDialect) => {
    it.each(DEPLOYS)(
      "on $name: IndexNow is told only by a production site that isn't held",
      async ({ env, pings }) => {
        const { t, plugin, seo } = await boot(dialect, env);
        // The site is what the deploy says, as core decided it.
        const site = await seo.site.read();
        expect(site.held).toBe(pings === "held");
        expect(site.environment).toBe(
          pings === "sent" || pings === "held" ? "production" : pings
        );

        expect(await publishAndTell(t, "pricing")).toEqual(
          pings === "sent" ? [`${SITE}/pricing`] : []
        );
        // Nothing was tried, so the Connections tab keeps no attempt; only a
        // held site keeps what it noted, waiting.
        const stored = await readConnections(seo);
        expect(stored.indexNowLast?.result).toBe(
          pings === "sent" ? "sent" : undefined
        );
        expect(stored.indexNowWaiting).toEqual(
          pings === "held" ? [{ locale: "en", path: "/pricing" }] : undefined
        );
        expect((await connections(plugin, seo)).searchPings).toBe(pings);
        if (pings === "held") {
          expect(
            (await heldBannerWaiting(t)).find(
              kind => kind.words?.one === "search ping"
            )?.count
          ).toBe(1);
        }
      }
    );

    it("tells what waited from a held time with the next notice once the site isn't held, then no more", async () => {
      const { t, seo } = await boot(dialect, { NEXTLY_ENV: "production" });
      // As a held process of this site left it, before a deploy that agrees
      // with the stamp.
      await writeConnections(seo, {
        indexNowWaiting: [{ locale: "en", path: "/about" }],
      });

      expect((await publishAndTell(t, "pricing")).sort()).toEqual([
        `${SITE}/about`,
        `${SITE}/pricing`,
      ]);
      expect((await readConnections(seo)).indexNowWaiting).toBeUndefined();
      indexNow.notices.length = 0;
      expect(await publishAndTell(t, "contact")).toEqual([`${SITE}/contact`]);
    });
  }
);
