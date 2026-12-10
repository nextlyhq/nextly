/**
 * What a running site sends after its requests, against each configured
 * database and a capturing receiver: the three milestones once each, the
 * first administrator's answer, one summary a day, and nothing at all where
 * the site is off, held, a test run, or an existing site upgrading.
 *
 * The site is a real one (`createTestNextly`): its milestone record and its
 * summary claim are rows in its own `nextly_meta`, its counts are read from
 * its own registry and tables, and the first administrator is made through
 * the real setup route. The run is `sendSiteUsage` itself, given the site's
 * services as the after-response run gives them, with three answers given
 * in place of the running process's: the server's environment (this file runs
 * under a test runner, which keeps a site silent), and the environment
 * service's and the held gate's answers, so a held site can be shown. The
 * receiver is a local HTTP server standing in for the ingest address.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { buildAuthRouterDeps } from "../../../auth/handlers/deps-bridge";
import { handleSetup } from "../../../auth/handlers/setup";
import { defineCollection, defineSingle, text } from "../../../config";
import { getDialectTables } from "../../../database/index";
import { generateSqliteCoreTableStatements } from "../../../database/sqlite-core-tables";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { consoleLogger } from "../../../shared/types";
import type { SiteEnvironment } from "../../environments/environments";
import type { HeldMode } from "../../environments/held/gate";
import { MetaService } from "../../meta/services/meta-service";
import { administratorExists } from "../../users/services/administrator-known";
import { offerSiteUsage, resetSiteUsageOffer } from "../after-response";
import { recordUsageIdentity } from "../at-start";
import { recordHeadlessFirstAdmin } from "../headless";
import { USAGE_META_KEYS } from "../keys";
import { readMilestones } from "../milestones";
import { configuredPluginNames, readSiteCounts } from "../site-facts";
import {
  sendSiteUsage,
  type HeardFrom,
  type SiteUsageAsk,
} from "../site-sends";
import { storeFirstAdminSwitch } from "../switch";

const ORIGIN = "http://localhost:3000";
const NOT_HELD: HeldMode = {
  held: false,
  holdsWaiting: false,
  knownCopy: false,
};
const DAY_ONE = "2026-12-10T08:00:00.000Z";
const DAY_TWO = "2026-12-11T08:00:00.000Z";

/** One event as the receiver took it. */
interface Received {
  event: string;
  distinct_id: string;
  properties: Record<string, unknown>;
}

/** A local stand-in for the ingest address: answers, or never does. */
interface Receiver {
  endpoint: string;
  events: Received[];
  /** When each request arrived, by `performance.now()`. */
  arrivals: number[];
  close(): Promise<void>;
}

async function bodyOf(request: IncomingMessage): Promise<string> {
  let raw = "";
  for await (const chunk of request) raw += String(chunk);
  return raw;
}

async function startReceiver(answer: "ok" | "never" = "ok"): Promise<Receiver> {
  const events: Received[] = [];
  const arrivals: number[] = [];
  const open = new Set<import("node:http").ServerResponse>();
  const server: Server = createServer((request, response) => {
    arrivals.push(performance.now());
    void bodyOf(request).then(raw => {
      events.push(...(JSON.parse(raw) as { batch: Received[] }).batch);
      if (answer === "ok") response.end("{}");
      else open.add(response);
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}/`,
    events,
    arrivals,
    close: async () => {
      for (const response of open) response.destroy();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

const FIRST_PARTY = definePlugin({
  name: "@nextlyhq/plugin-usage-probe",
  version: "1.0.0",
  nextly: ">=0.0.0",
});
const THIRD_PARTY = [
  definePlugin({
    name: "acme-usage-probe",
    version: "1.0.0",
    nextly: ">=0.0.0",
  }),
  definePlugin({
    name: "@acme/private-usage-probe",
    version: "1.0.0",
    nextly: ">=0.0.0",
  }),
];

let current: TestNextly | undefined;
let receivers: Receiver[] = [];
afterEach(async () => {
  resetSiteUsageOffer();
  for (const receiver of receivers) await receiver.close();
  receivers = [];
  await current?.destroy();
  current = undefined;
});

async function boot(
  dialect: TestDialect,
  plugins: ReturnType<typeof definePlugin>[] = []
): Promise<TestNextly> {
  current = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    plugins,
    collections: [
      defineCollection({
        slug: "usg_posts",
        status: true,
        access: { read: () => true },
        fields: [text({ name: "title" })],
      }),
    ],
    singles: [
      defineSingle({
        slug: "usg_banner",
        status: true,
        access: { read: () => true },
        fields: [text({ name: "headline" })],
      }),
    ],
  });
  if (dialect === "sqlite") {
    for (const statement of generateSqliteCoreTableStatements()) {
      await current.adapter.executeQuery(statement);
    }
  }
  return current;
}

const metaOf = (t: TestNextly) =>
  t.getService("metaService") as unknown as MetaService;

const hasAdministratorOf = (t: TestNextly) => () =>
  administratorExists(t.adapter, getDialectTables(t.adapter.dialect));

const countsOf = (t: TestNextly) => () => readSiteCounts(t.adapter);

/** The site's own first start, as both cold boots make it. */
async function start(t: TestNextly): Promise<void> {
  await recordUsageIdentity(metaOf(t), {}, hasAdministratorOf(t), countsOf(t));
}

/** What one run after a response is given. */
interface RunOptions {
  at?: string;
  env?: Record<string, string>;
  held?: HeldMode;
  environment?: SiteEnvironment;
  meta?: MetaService;
}

async function receiver(answer: "ok" | "never" = "ok"): Promise<Receiver> {
  const r = await startReceiver(answer);
  receivers.push(r);
  return r;
}

/** One run after a response, as the after-response run gives it the site. */
function runAfter(t: TestNextly, to: Receiver, options: RunOptions = {}) {
  const at = new Date(options.at ?? DAY_ONE);
  return (ask: SiteUsageAsk) =>
    sendSiteUsage(
      {
        meta: options.meta ?? metaOf(t),
        env: options.env ?? {},
        now: () => at,
        nextlyVersion: "1.2.3",
        database: t.adapter.dialect,
        hasAdministrator: hasAdministratorOf(t),
        held: async () => options.held ?? NOT_HELD,
        environment: async () => options.environment ?? "local",
        counts: countsOf(t),
        plugins: () =>
          configuredPluginNames(
            (
              t.getService("config") as unknown as {
                plugins?: { name: string }[];
              }
            ).plugins
          ),
        session: { endpoint: to.endpoint },
      },
      ask
    );
}

/**
 * Make the first administrator through the real setup route, answering the
 * route's hand-off with what it handed: the answer to pass to the run.
 */
async function makeFirstAdmin(
  t: TestNextly,
  body: Record<string, unknown> = {}
): Promise<HeardFrom> {
  let handed: HeardFrom | undefined;
  const res = await handleSetup(
    new Request(`${ORIGIN}/admin/api/auth/setup`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: ORIGIN,
        cookie: "nextly_csrf=tok",
      },
      body: JSON.stringify({
        csrfToken: "tok",
        email: "owner@example.com",
        name: "Owner",
        password: "Str0ng-P@ssw0rd!",
        ...body,
      }),
    }),
    {
      ...buildAuthRouterDeps(t.getService as unknown as (n: string) => unknown),
      firstAdminMilestone: answer => {
        handed = answer;
      },
    }
  );
  expect(res.status).toBe(201);
  if (handed === undefined) throw new Error("setup handed no milestone");
  return handed;
}

async function publishPost(t: TestNextly, title: string): Promise<void> {
  await t.nextly.create({
    collection: "usg_posts" as never,
    data: { title, status: "published" } as never,
  });
}

const names = (events: Received[]) => events.map(e => e.event);

describe.each(getConfiguredTestDialects())(
  "a running site's usage data (%s)",
  (dialect: TestDialect) => {
    it("sends each milestone once, with the screen's answer, and one summary a day", async () => {
      const t = await boot(dialect);
      await start(t);
      const to = await receiver();
      const heardFrom = await makeFirstAdmin(t, { heardFrom: "youtube" });
      expect(heardFrom).toBe("youtube");

      await runAfter(t, to)({ mutating: true, firstAdmin: { heardFrom } });
      expect(names(to.events)).toEqual([
        "admin_first_opened",
        "first_collection_created",
        "daily_summary",
      ]);
      const siteId = (await metaOf(t).getEntry(USAGE_META_KEYS.siteId)) as {
        value: string;
      };
      for (const sent of to.events) {
        expect(sent.distinct_id).toBe(siteId.value);
        expect(sent.properties).toMatchObject({
          source: "site",
          environment: "local",
          nextly_version: "1.2.3",
        });
        expect(sent.properties).not.toHaveProperty("role");
      }
      expect(to.events[0]?.properties).toMatchObject({
        heard_from: "youtube",
        run_by: "person",
      });

      // A draft is not published.
      await t.nextly.create({
        collection: "usg_posts" as never,
        data: { title: "Draft", status: "draft" } as never,
      });
      await runAfter(t, to)({ mutating: true });
      expect(to.events).toHaveLength(3);

      await publishPost(t, "First");
      await runAfter(t, to)({ mutating: true });
      expect(names(to.events).slice(3)).toEqual(["first_page_published"]);

      // The second publish, and a Single published, send nothing.
      await publishPost(t, "Second");
      await t.nextly.updateSingle({
        slug: "usg_banner",
        data: { headline: "Hello", status: "published", _overwrite: true },
      } as never);
      await runAfter(t, to)({ mutating: true });
      await runAfter(t, to, { at: "2026-12-10T22:00:00.000Z" })({
        mutating: false,
      });
      expect(to.events).toHaveLength(4);

      // The next day: its summary, counting what is published now.
      await runAfter(t, to, { at: DAY_TWO })({ mutating: false });
      expect(names(to.events).slice(4)).toEqual(["daily_summary"]);
      expect(to.events[4]?.properties).toMatchObject({
        collections: "1-10",
        singles: "1-10",
        published_documents: "1-10",
      });
      expect(to.events[2]?.properties).toMatchObject({
        published_documents: "0",
      });
    });

    it("sends each milestone and the day's summary once from two servers on one database", async () => {
      const t = await boot(dialect);
      await start(t);
      await makeFirstAdmin(t);
      // The administrator was made headless, so the site still owes its
      // milestone: two servers find it waiting at once.
      await metaOf(t).set(USAGE_META_KEYS.milestones, {});
      await recordHeadlessFirstAdmin(metaOf(t), { enabled: true, env: {} });
      await publishPost(t, "First");
      const to = await receiver();
      const second = new MetaService(t.adapter, consoleLogger);
      await Promise.all([
        runAfter(t, to)({ mutating: true }),
        runAfter(t, to, { meta: second })({ mutating: true }),
      ]);
      expect(names(to.events).sort()).toEqual([
        "admin_first_opened",
        "daily_summary",
        "first_collection_created",
        "first_page_published",
      ]);
      expect(
        to.events.find(e => e.event === "admin_first_opened")?.properties
      ).toMatchObject({ heard_from: "not_asked", run_by: "person" });
    });

    it("never sends a milestone that passed while the switch was off, even once it is on", async () => {
      const t = await boot(dialect);
      await start(t);
      const to = await receiver();
      const heardFrom = await makeFirstAdmin(t, { shareUsageData: false });
      await publishPost(t, "First");
      await runAfter(t, to)({ mutating: true, firstAdmin: { heardFrom } });
      expect(to.events).toEqual([]);
      expect(await readMilestones(metaOf(t))).toMatchObject({
        admin_first_opened: { outcome: "not-sent" },
        first_collection_created: { outcome: "not-sent" },
        first_page_published: { outcome: "not-sent" },
      });

      await storeFirstAdminSwitch(metaOf(t), {
        enabled: true,
        via: "first-admin",
      });
      await runAfter(t, to, { at: DAY_TWO })({ mutating: true });
      expect(names(to.events)).toEqual(["daily_summary"]);
    });

    it.each([
      ["NEXTLY_TELEMETRY_DISABLED", { NEXTLY_TELEMETRY_DISABLED: "1" }, true],
      ["DO_NOT_TRACK", { DO_NOT_TRACK: "true" }, true],
      ["a test runner", { VITEST: "true" }, false],
      ["CI", { CI: "true" }, false],
    ])(
      "sends nothing with %s set",
      async (_, env: Record<string, string>, records: boolean) => {
        const t = await boot(dialect);
        await start(t);
        const to = await receiver();
        const heardFrom = await makeFirstAdmin(t);
        await runAfter(t, to, { env })({
          mutating: true,
          firstAdmin: { heardFrom },
        });
        await runAfter(t, to, { env, at: DAY_TWO })({ mutating: false });
        expect(to.events).toEqual([]);
        // A person's variable: what passed is kept as never to be sent. A
        // test run: nothing is recorded at all.
        expect(await readMilestones(metaOf(t))).toEqual(
          records
            ? {
                admin_first_opened: expect.objectContaining({
                  outcome: "not-sent",
                }),
                first_collection_created: expect.objectContaining({
                  outcome: "not-sent",
                }),
              }
            : {}
        );
        expect(
          (await metaOf(t).getEntry(USAGE_META_KEYS.lastSummary)).present
        ).toBe(false);
      }
    );

    it("never stores the answer to how the first administrator heard of Nextly", async () => {
      const t = await boot(dialect);
      await start(t);
      const to = await receiver();
      const heardFrom = await makeFirstAdmin(t, { heardFrom: "ai_assistant" });
      await runAfter(t, to)({ mutating: true, firstAdmin: { heardFrom } });
      // The control: the answer was there to be stored, and was sent.
      expect(to.events[0]?.properties.heard_from).toBe("ai_assistant");
      const tables = await t.adapter.listTables();
      expect(tables.length).toBeGreaterThan(10);
      for (const table of tables) {
        const quoted =
          t.adapter.dialect === "mysql" ? `\`${table}\`` : `"${table}"`;
        const rows = await t.adapter.executeQuery(`SELECT * FROM ${quoted}`);
        expect(JSON.stringify(rows), table).not.toContain("ai_assistant");
      }
    });

    it("sends a summary of only the catalog's properties, naming Nextly's own plugins and counting the rest", async () => {
      const t = await boot(dialect, [FIRST_PARTY, ...THIRD_PARTY]);
      await start(t);
      const to = await receiver();
      await makeFirstAdmin(t);
      await runAfter(t, to)({ mutating: false });
      const summary = to.events.find(e => e.event === "daily_summary");
      const { usageCatalogData } = await import("@nextlyhq/telemetry");
      const catalog = usageCatalogData();
      const allowed = [
        ...Object.keys(catalog.base_properties.site.required),
        ...Object.keys(catalog.events.daily_summary?.required ?? {}),
        "distinct_id",
        "$process_person_profile",
        "$geoip_disable",
      ].sort();
      expect(Object.keys(summary?.properties ?? {}).sort()).toEqual(allowed);
      expect(summary?.properties).toMatchObject({
        database: t.adapter.dialect,
        collections: "1-10",
        singles: "1-10",
        published_documents: "0",
        plugins_official: ["@nextlyhq/plugin-usage-probe"],
        plugins_other: 2,
        catalog_version: catalog.catalog_version,
      });
      expect(JSON.stringify(to.events)).not.toContain("acme");
    });

    it("sends nothing while held, and nothing for the held days once adopted", async () => {
      const t = await boot(dialect);
      await start(t);
      const to = await receiver();
      const heardFrom = await makeFirstAdmin(t);
      const held: HeldMode = {
        held: true,
        holdsWaiting: true,
        knownCopy: true,
      };
      await runAfter(t, to, { held })({
        mutating: true,
        firstAdmin: { heardFrom },
      });
      await publishPost(t, "While held");
      await runAfter(t, to, { held })({ mutating: true });
      expect(to.events).toEqual([]);

      // Adopted as staging: the next request's summary, and nothing more.
      await runAfter(t, to, { at: DAY_TWO, environment: "staging" })({
        mutating: true,
      });
      expect(names(to.events)).toEqual(["daily_summary"]);
      expect(to.events[0]?.properties.environment).toBe("staging");
    });

    it("an existing site upgrading reports none of the milestones it had passed", async () => {
      const t = await boot(dialect);
      // Made before this release: an administrator, a collection and a
      // published document, and no milestone record.
      await makeFirstAdmin(t);
      await publishPost(t, "Old");
      expect(
        (await metaOf(t).getEntry(USAGE_META_KEYS.milestones)).present
      ).toBe(false);
      await start(t);
      const to = await receiver();
      await runAfter(t, to)({ mutating: true });
      expect(names(to.events)).toEqual(["daily_summary"]);
    });

    it("sends the first administrator made headless from the site, as not asked", async () => {
      const t = await boot(dialect);
      await start(t);
      await makeFirstAdmin(t);
      await metaOf(t).set(USAGE_META_KEYS.milestones, {});
      await recordHeadlessFirstAdmin(metaOf(t), {
        enabled: true,
        env: { AI_AGENT: "codex" },
      });
      const to = await receiver();
      await runAfter(t, to)({ mutating: false });
      expect(to.events[0]).toMatchObject({
        event: "admin_first_opened",
        properties: {
          heard_from: "not_asked",
          run_by: "agent",
          agent: "codex",
        },
      });
    });

    it("answers a request at once while a receiver never answers", async () => {
      const t = await boot(dialect);
      await start(t);
      await makeFirstAdmin(t);
      const to = await receiver("never");
      // A request handler as the REST routes end one: its response, then the
      // offer. The run starts once the handler has returned.
      const handler = async (): Promise<Response> => {
        offerSiteUsage(
          { mutating: true },
          { run: async ask => void (await runAfter(t, to)(ask)) }
        );
        return new Response("ok");
      };
      const started = performance.now();
      const res = await handler();
      const answered = performance.now();
      expect(await res.text()).toBe("ok");
      expect(answered - started).toBeLessThan(100);
      // The control: the run did reach the receiver, after the answer, and
      // gave up on it within its budget.
      const deadline = Date.now() + 5_000;
      while (to.arrivals.length === 0 && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      expect(to.arrivals[0]).toBeGreaterThan(answered);
    });
  }
);
