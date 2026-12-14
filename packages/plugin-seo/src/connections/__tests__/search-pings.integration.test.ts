/**
 * Search pings by the site's environment, on every configured dialect, with
 * IndexNow switched on and its endpoint stood in for: nothing here reaches
 * the network.
 *
 * - A production site tells IndexNow of a published page, as it always has.
 * - A local site, a staging site and a Vercel preview deployment (staging)
 *   tell it nothing, and keep no attempt for the Connections tab.
 * - A held production site (its `NEXTLY_ENV` names no environment, so its
 *   environment is the host's) tells it nothing either: the notes wait,
 *   unsent, and are sent once the site the queue reads is no longer held.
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
import { afterEach, describe, expect, it, vi } from "vitest";

import { lastCatchUp } from "../../address-record/catch-up";
import { keptSeoContext } from "../../not-found/report";
import { seoPlugin } from "../../plugin";
import { SEO_SETTINGS_SLUG } from "../../settings/contract";
import { CONNECTIONS_ROUTE_PATH, type ConnectionsBody } from "../contract";
import { readSeoRules } from "../../settings/rules";
import { flushIndexNow, watchForIndexNow } from "../indexnow";
import type { IndexNowNotice } from "../indexnow-send";
import { readConnections } from "../store";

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
        // Nothing was tried, so the Connections tab keeps no attempt.
        const last = (await readConnections(seo)).indexNowLast?.result;
        expect(last).toBe(pings === "sent" ? "sent" : undefined);
        expect((await connections(plugin, seo)).searchPings).toBe(pings);
      }
    );

    it("on a held site, the notes wait, and are sent once the site is no longer held", async () => {
      const { t, seo } = await boot(dialect, {
        NEXTLY_ENV: "live",
        VERCEL_ENV: "production",
      });
      // A queue of its own, on the started site, reading a site that is
      // held until the test says otherwise. The plugin's own queue reads the
      // real site, which stays held, so it sends nothing throughout.
      const site = { held: true };
      const stop = watchForIndexNow(
        {
          ...seo,
          site: {
            read: async () => ({ environment: "production", held: site.held }),
            productionAddresses: [],
          },
        },
        { readRules: readSeoRules, origin: SITE },
        { collections: ["pages"] }
      );
      try {
        expect(await publishAndTell(t, "pricing")).toEqual([]);
        // Asked again while still held: still waiting, still unsent.
        await flushIndexNow();
        expect(indexNow.notices).toEqual([]);

        site.held = false;
        await flushIndexNow();
        expect(indexNow.notices.flatMap(notice => notice.urlList)).toEqual([
          `${SITE}/pricing`,
        ]);
      } finally {
        await stop();
      }
    });
  }
);
