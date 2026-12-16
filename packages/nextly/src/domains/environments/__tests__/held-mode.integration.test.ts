/**
 * Held mode, through the real start, on every configured dialect: what a held
 * site keeps unsent, what it leaves alone, and what ends it.
 *
 * - A production-stamped copy of a database started as staging, as a Vercel
 *   preview (staging), and as production under another Vercel project, each
 *   starts held; the control, the stamping project, does not.
 * - On a held copy, the email and the webhook delivery the copy brought with
 *   it waiting are held at start; an email the site sends or queues, and a
 *   delivery for a change made on it, are held too, "held" their reason, and
 *   nothing reaches a provider or a receiver. Its content API and a jobs pass
 *   keep working.
 * - A restart while held stays held, and sends nothing.
 * - The deploy set back to the stamped environment ends held mode: the banner
 *   has nothing to say, and nothing that was held is sent.
 * - On the stamped database itself (a preview on production's database), the
 *   held site leaves production's waiting email and delivery alone, never
 *   sends them, and keeps what it sends itself held; production, started
 *   again, sends its own.
 */

// Set before anything reads it (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { count } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { defineCollection, defineConfig, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { container } from "../../../di/container";
import { getService } from "../../../di/service-access";
import { shutdownServices } from "../../../di/register";
import { getNextly, shutdownNextly, startSettled } from "../../../init";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  definePlugin,
  type PluginContext,
} from "../../../plugins/plugin-context";
import { resetDispatcherForTests } from "../../../route-handler/auth-handler";
import { _resetEnvCache } from "../../../shared/lib/env";
import { consoleLogger } from "../../../shared/types";
import { sanitizeConfig } from "../../../shared/types/config";
import { rowLockServer } from "../../audit/audit-log-writer";
import { deliveriesTableFor } from "../../email/deliveries-table";
import {
  forgetPluginSends,
  type ForgettingAdapter,
} from "../../email/plugin-send-forgetting";
import {
  attemptQueuedEmail,
  countHeldQueuedEmails,
  queuedEmailState,
  storeQueuedEmail,
} from "../../email/queued-send";
import type { EmailService } from "../../email/services/email-service";
import type { JobRegistry } from "../../jobs/job-registry";
import {
  runJobsPass,
  runSweepNow,
  type JobsPassDatabase,
} from "../../jobs/jobs-runner";
import { RELEASES_DRAIN_JOB } from "../../releases/releases-drain-job";
import { MetaService } from "../../meta/services/meta-service";
import { pluginSettingsSecrets } from "../../plugins/settings-service";
import {
  ANY_EDITABLE_STATE,
  scheduleAsItStands,
} from "../../releases/__tests__/helpers/release-writes";
import { ReleasesRepository } from "../../releases/releases-repository";
import type { DeliverTransport } from "../../webhooks/deliver";
import {
  runWebhookDrain,
  type WebhookDrainDatabase,
} from "../../webhooks/drain-runner";
import {
  WebhookEndpointRegistry,
  type WebhookEndpointReader,
} from "../../webhooks/endpoint-registry";
import { buildEnvelope } from "../../webhooks/envelope";
import { fanOutDueEvents } from "../../webhooks/fan-out";
import { recordEvent } from "../../webhooks/record-event";
import { currentSiteEnvironment } from "../current";
import { readHeldAnswer } from "../held/answer";
import { readHeldCopyMark } from "../held/copy-mark";
import { siteHeldGate } from "../held/gate";
import { countHeldWaiting } from "../held/waiting";
import type { SiteStamp } from "../stamp/shape";
import { readSiteRecord, writeFirstStamp } from "../stamp/store";
import { SchemaEventsRepository } from "../../schema/events/schema-events-repository";
import { recordPluginLifecycle } from "../../schema/ownership/plugin-lifecycle-state";

const POSTS = defineCollection({
  slug: "hm_posts",
  status: true,
  fields: [text({ name: "title" })],
  access: {
    read: () => true,
    create: () => true,
    update: () => true,
    publish: () => true,
  },
});

/** The context the probe plugin was handed, at the running site's start. */
let probe: PluginContext | undefined;

/** A plugin that only keeps its context, to send and queue as a plugin does. */
const PROBE = definePlugin({
  name: "hm-probe",
  version: "1.0.0",
  nextly: ">=0.0.0",
  init(context: PluginContext) {
    probe = context;
  },
} as never);

const CONFIG = () => defineConfig({ collections: [POSTS], plugins: [PROBE] });

/** Every variable the environment is read from, unset unless a case sets it. */
const ENVIRONMENT_VARIABLES = [
  "NEXTLY_ENV",
  "VERCEL_ENV",
  "VERCEL_TARGET_ENV",
  "VERCEL_PROJECT_ID",
] as const;

type EnvVars = Partial<Record<(typeof ENVIRONMENT_VARIABLES)[number], string>>;

/** The live site's deploy, on its own Vercel project. */
const LIVE: EnvVars = {
  VERCEL_ENV: "production",
  VERCEL_PROJECT_ID: "prj_live",
};

/** A Standard Webhooks secret, stored as it is: the drains here decrypt nothing. */
const SECRET = `whsec_${Buffer.from("secretkey").toString("base64")}`;

/** A database of the test's own, and how to remove it. */
interface OwnDatabase {
  url: string;
  drop(): Promise<void>;
}

/** A transport that records every request a drain makes, and answers 200. */
function recordingTransport(): {
  transport: DeliverTransport;
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    transport: async url => {
      calls.push(url);
      return new Response("ok", { status: 200 });
    },
  };
}

describe.each(getConfiguredTestDialects())(
  "held mode (%s)",
  (dialect: TestDialect) => {
    let own: OwnDatabase[] = [];
    let running = false;

    afterEach(async () => {
      await stop();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      _resetEnvCache();
      for (const db of own) await db.drop();
      own = [];
    }, 60_000);

    const adapterFor = (url: string): Promise<DrizzleAdapter> =>
      createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0]) as Promise<DrizzleAdapter>;

    /** Point the site at `db`, as its deploy's `DATABASE_URL` does. */
    function use(db: OwnDatabase): void {
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", db.url);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      _resetEnvCache();
    }

    /** A new database, migrated as a deploy leaves it, and never started. */
    async function newSite(name: string): Promise<OwnDatabase> {
      let db: OwnDatabase;
      if (dialect === "sqlite") {
        const dir = mkdtempSync(join(tmpdir(), `nextly-${name}-`));
        db = {
          url: `file:${join(dir, "site.db")}`,
          drop: async () => rmSync(dir, { recursive: true, force: true }),
        };
      } else {
        db = await createScratchDatabase(dialect, `nextly_${name}`);
      }
      own.push(db);
      use(db);
      vi.stubEnv("NODE_ENV", "test");
      _resetEnvCache();
      const setup = await adapterFor(db.url);
      await createTestNextly({
        adapter: setup as never,
        collections: [POSTS],
        plugins: [PROBE],
        seedPublic: true,
      });
      // The probe plugin installed, as `nextly plugins install` records it.
      await recordPluginLifecycle(
        new SchemaEventsRepository(setup.getDrizzle(), dialect),
        "hm-probe",
        { state: "installed" }
      );
      await shutdownServices();
      await setup.disconnect().catch(() => undefined);
      return db;
    }

    /** Start the site on `db` under `next start` with `env`, and leave it running. */
    async function start(db: OwnDatabase, env: EnvVars): Promise<void> {
      await stop();
      use(db);
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("NEXTLY_DISABLE_HMR", "1");
      for (const name of ENVIRONMENT_VARIABLES) vi.stubEnv(name, env[name]);
      _resetEnvCache();
      running = true;
      await getNextly({ config: sanitizeConfig(CONFIG()) as never });
      await startSettled();
    }

    async function stop(): Promise<void> {
      if (!running) return;
      running = false;
      await shutdownNextly();
      await shutdownServices();
      resetDispatcherForTests();
    }

    /** Work on `db` with an adapter of its own, the site not running. */
    async function onDatabase<T>(
      db: OwnDatabase,
      work: (adapter: DrizzleAdapter) => Promise<T>
    ): Promise<T> {
      const adapter = await adapterFor(db.url);
      try {
        return await work(adapter);
      } finally {
        await adapter.disconnect().catch(() => undefined);
      }
    }

    /** The stamp as stored. */
    function stampOf(db: OwnDatabase): Promise<SiteStamp> {
      return onDatabase(db, async adapter => {
        const found = await readSiteRecord(
          new MetaService(adapter, consoleLogger)
        );
        if (found.kind !== "present" || found.record.stamp === null) {
          throw new Error(`no stamp stored: ${JSON.stringify(found)}`);
        }
        return found.record.stamp;
      });
    }

    /**
     * The live site's database, stamped by its first start, and a copy of it:
     * a database of its own that carries the live site's stamp, the stamped
     * database's fingerprint in it, as a copy of the live database does.
     */
    async function liveAndCopy(): Promise<{
      live: OwnDatabase;
      copy: OwnDatabase;
      stamp: SiteStamp;
    }> {
      const live = await newSite("hm_live");
      await start(live, LIVE);
      await stop();
      const stamp = await stampOf(live);
      expect(stamp).toMatchObject({
        environment: "production",
        hostProject: { host: "vercel", id: "prj_live" },
      });
      const copy = await newSite("hm_copy");
      await onDatabase(copy, adapter =>
        writeFirstStamp(new MetaService(adapter, consoleLogger), stamp)
      );
      return { live, copy, stamp };
    }

    /** A webhook for `entry.updated`, made before any event it hears. */
    async function seedWebhook(adapter: DrizzleAdapter): Promise<void> {
      await adapter.insert("nextly_webhooks", {
        id: "wh_held",
        name: "Held check",
        url: "https://receiver.example.com/hook",
        enabled: true,
        event_types: ["entry.updated"],
        filter: null,
        headers: null,
        secret_hash: [SECRET],
        secret_prefix: "whsec_",
        field_allowlist: null,
        created_by: null,
        created_at: new Date("2020-01-01T00:00:00.000Z"),
        updated_at: new Date("2020-01-01T00:00:00.000Z"),
      });
    }

    /** An event the webhook hears, recorded as a content change records it. */
    async function seedEvent(
      adapter: DrizzleAdapter,
      id: string
    ): Promise<void> {
      const envelope = buildEnvelope({
        id,
        type: "entry.updated",
        timestamp: new Date(),
        resource: { kind: "entry", collection: "hm_posts", id: "p1" },
        data: { id: "p1", title: "Hello" },
      });
      await adapter.transaction(async tx =>
        recordEvent(tx as TransactionContext, { envelope })
      );
    }

    /** Fan the running site's events out into pending deliveries, sending nothing. */
    async function fanOut(): Promise<void> {
      const db = container.get<WebhookDrainDatabase>("adapter");
      await fanOutDueEvents({
        db,
        loadEndpoints: () =>
          new WebhookEndpointRegistry(
            container.get<WebhookEndpointReader>("adapter")
          ).getEnabledEndpointsFresh(),
      });
    }

    /** A queued email waiting for its first attempt, stored as the queue stores one. */
    async function seedQueuedEmail(adapter: DrizzleAdapter): Promise<string> {
      const stored = await adapter.transaction(async tx =>
        storeQueuedEmail(tx as TransactionContext, {
          scope: "core",
          message: {
            kind: "message",
            send: {
              to: "customer@example.com",
              subject: "Your order",
              html: "<p>Thanks</p>",
            },
          },
          person: null,
          secrets: pluginSettingsSecrets({
            NEXTLY_SECRET: process.env.NEXTLY_SECRET,
          }),
          lockServer: rowLockServer(adapter, dialect),
          dialect,
          now: new Date(),
        })
      );
      return stored.id;
    }

    /** Each delivery's status and reason, by id. */
    async function deliveries(
      adapter: DrizzleAdapter
    ): Promise<Array<{ status: string; lastError: string | null }>> {
      return adapter.select<{ status: string; lastError: string | null }>(
        "nextly_webhook_deliveries",
        { columns: ["status", "lastError"] }
      );
    }

    /** How many webhook events wait to be fanned out. */
    async function eventsNotFannedOut(
      adapter: DrizzleAdapter
    ): Promise<number> {
      const rows = await adapter.select<{ id: string }>("nextly_events", {
        columns: ["id"],
        where: { and: [{ column: "fannedOutAt", op: "IS NULL", value: null }] },
      });
      return rows.length;
    }

    /** How many sends the email delivery log recorded. */
    async function emailDeliveries(adapter: DrizzleAdapter): Promise<number> {
      const table = deliveriesTableFor(dialect);
      const db = adapter.getDrizzle() as {
        select: (fields: unknown) => {
          from: (table: unknown) => PromiseLike<Array<{ n: number | string }>>;
        };
      };
      const [row] = await db.select({ n: count() }).from(table);
      return Number(row?.n ?? 0);
    }

    /**
     * Start `db` as the live deploy, and leave a webhook delivery and a
     * queued email waiting in it, neither attempted; `check` sees it then.
     * Answers the queued email's id, the site stopped.
     */
    async function seeded(
      db: OwnDatabase,
      check: (adapter: DrizzleAdapter) => Promise<void>
    ): Promise<{ waiting: string; sending: string }> {
      await start(db, LIVE);
      expect(await siteHeldGate.now()).toMatchObject({ held: false });
      const adapter = getService("adapter");
      await seedWebhook(adapter);
      await seedEvent(adapter, "evt_waiting");
      await fanOut();
      // And one event recorded after the last fan-out: no delivery yet.
      await seedEvent(adapter, "evt_unfanned");
      const waiting = await seedQueuedEmail(adapter);
      // One an attempt had when the database was copied.
      const sending = await seedQueuedEmail(adapter);
      await adapter.update(
        "email_queue",
        { state: "sending" },
        { and: [{ column: "id", op: "=", value: sending }] }
      );
      await check(adapter);
      await stop();
      return { waiting, sending };
    }

    /** The job a queued email's attempts are made by. */
    async function jobOf(
      adapter: DrizzleAdapter,
      queuedId: string
    ): Promise<string | null> {
      const [row] = await adapter.select<{ jobId: string | null }>(
        "email_queue",
        {
          columns: ["jobId"],
          where: { and: [{ column: "id", op: "=", value: queuedId }] },
        }
      );
      return row?.jobId ?? null;
    }

    /** How many email jobs were ever made for the queued email `queuedId`. */
    async function jobsFor(
      adapter: DrizzleAdapter,
      queuedId: string
    ): Promise<number> {
      const jobs = await adapter.select<{ input: unknown }>("nextly_jobs", {
        columns: ["input"],
        where: { and: [{ column: "slug", op: "=", value: "email:send" }] },
      });
      return jobs.filter(job => {
        const input =
          typeof job.input === "string" ? JSON.parse(job.input) : job.input;
        return (input as { queuedId?: unknown } | null)?.queuedId === queuedId;
      }).length;
    }

    /** One pass of the running site's jobs, as its trigger runs it. */
    async function jobsPass(): Promise<void> {
      await runJobsPass(
        container.get<JobsPassDatabase>("adapter"),
        container.get<JobRegistry>("jobRegistry")
      );
    }

    /** The running site's drain, with `transport` in place of the network. */
    async function drain(transport: DeliverTransport): Promise<void> {
      const db = container.get<WebhookDrainDatabase>("adapter");
      await runWebhookDrain(
        db,
        new WebhookEndpointRegistry(
          container.get<WebhookEndpointReader>("adapter")
        ),
        {
          transport,
          decryptSecret: secret => secret,
        }
      );
    }

    it("a production-stamped copy started as staging, as a Vercel preview and under another Vercel project starts held", async () => {
      const { copy } = await liveAndCopy();
      for (const env of [
        { NEXTLY_ENV: "staging", VERCEL_PROJECT_ID: "prj_staging" },
        { ...LIVE, VERCEL_ENV: "preview" },
        { ...LIVE, VERCEL_PROJECT_ID: "prj_copy" },
      ]) {
        await start(copy, env);
        expect((await currentSiteEnvironment()).held, JSON.stringify(env)).toBe(
          true
        );
        // A copy: what it brought with it is its own to hold.
        expect(await siteHeldGate.now()).toEqual({
          held: true,
          holdsWaiting: true,
          knownCopy: true,
        });
      }
      // The control: the project that stamped it, on its own database.
      await start(copy, LIVE);
      expect(await siteHeldGate.now()).toMatchObject({ held: false });
    }, 300_000);

    it("a held copy keeps every email and webhook delivery unsent, through a restart, and the agreeing deploy sends none of them", async () => {
      const { copy } = await liveAndCopy();
      // What the copy brought with it: a delivery and an email, waiting,
      // written while it ran as the live deploy, which nothing holds.
      const copied = await seeded(copy, async adapter => {
        expect(await deliveries(adapter)).toEqual([
          { status: "pending", lastError: null },
        ]);
      });

      await start(copy, { NEXTLY_ENV: "staging" });
      const adapter = getService("adapter");
      // Held at start, before any pass could reach them: the one an attempt
      // had on the database the copy came from as well, and the delivery of
      // the event not yet fanned out, made held.
      const copiedEmail = copied.waiting;
      expect(await queuedEmailState(adapter, copiedEmail)).toBe("held");
      expect(await queuedEmailState(adapter, copied.sending)).toBe("held");
      expect(await deliveries(adapter)).toEqual([
        { status: "held", lastError: "held" },
        { status: "held", lastError: "held" },
      ]);

      // What the held site sends and queues itself.
      const email = getService("emailService") as EmailService;
      expect(
        await email.send({
          to: "someone@example.com",
          subject: "Reset your password",
          html: "<p>Reset</p>",
        })
      ).toEqual({ success: true, held: true });
      // A plugin's keyed send, kept held, is still forgotten by its key.
      const plugin = email.scopedTo("plugin:hm-forms");
      expect(
        await plugin.send({
          to: "visitor@example.com",
          subject: "Your submission",
          html: "<p>Thanks</p>",
          idempotencyKey: "submission-1",
        })
      ).toEqual({ success: true, held: true });
      expect(await countHeldQueuedEmails(adapter)).toBe(4);
      // The same keyed send again is a repeat, kept once; another message
      // under the key is refused, as a claim refuses it.
      expect(
        await plugin.send({
          to: "visitor@example.com",
          subject: "Your submission",
          html: "<p>Thanks</p>",
          idempotencyKey: "submission-1",
        })
      ).toEqual({ success: true, held: true, repeat: true });
      await expect(
        plugin.send({
          to: "visitor@example.com",
          subject: "Something else",
          html: "<p>Other</p>",
          idempotencyKey: "submission-1",
        })
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await countHeldQueuedEmails(adapter)).toBe(4);
      // A template send repeated is a repeat too, compared as it is kept.
      const reset = { url: "https://example.com/reset" };
      expect(
        await plugin.sendWithTemplate(
          "password-reset",
          "visitor@example.com",
          reset,
          {
            idempotencyKey: "reset-1",
          }
        )
      ).toEqual({ success: true, held: true });
      expect(
        await plugin.sendWithTemplate(
          "password-reset",
          "visitor@example.com",
          reset,
          {
            idempotencyKey: "reset-1",
          }
        )
      ).toMatchObject({ success: true, held: true, repeat: true });
      // Another plugin's key is its own, even where the two names differ
      // only by an accent.
      const accented = email.scopedTo("plugin:hm-café");
      const plain = email.scopedTo("plugin:hm-cafe");
      await accented.send({
        to: "a@example.com",
        subject: "One",
        html: "<p>One</p>",
        idempotencyKey: "shared-key",
      });
      expect(
        await plain.send({
          to: "b@example.com",
          subject: "Two",
          html: "<p>Two</p>",
          idempotencyKey: "shared-key",
        })
      ).toEqual({ success: true, held: true });
      expect(await countHeldQueuedEmails(adapter)).toBe(7);
      // Sends with one key at once keep it once: the rest are repeats.
      const together = await Promise.all(
        Array.from({ length: 5 }, () =>
          plugin.send({
            to: "visitor@example.com",
            subject: "Sent together",
            html: "<p>Together</p>",
            idempotencyKey: "together-1",
          })
        )
      );
      expect(together.filter(sent => sent.repeat === true)).toHaveLength(4);
      expect(await countHeldQueuedEmails(adapter)).toBe(8);
      await forgetPluginSends(
        "plugin:hm-forms",
        { idempotencyKeys: ["submission-1"] },
        {
          adapter: container.get<ForgettingAdapter>("adapter"),
          secrets: pluginSettingsSecrets({
            NEXTLY_SECRET: process.env.NEXTLY_SECRET,
          }),
        }
      );
      expect(await countHeldQueuedEmails(adapter)).toBe(7);
      const queued = await email.queue({
        to: "someone@example.com",
        subject: "Welcome",
        html: "<p>Welcome</p>",
      });
      expect(queued.state).toBe("held");
      // A change made on it, and its drain: the delivery is held, unsent.
      await seedEvent(adapter, "evt_on_copy");
      const network = recordingTransport();
      await drain(network.transport);
      expect(network.calls).toEqual([]);
      expect(await deliveries(adapter)).toEqual([
        { status: "held", lastError: "held" },
        { status: "held", lastError: "held" },
        { status: "held", lastError: "held" },
      ]);
      expect(await countHeldQueuedEmails(adapter)).toBe(8);
      expect(await emailDeliveries(adapter)).toBe(0);
      expect(await countHeldWaiting(adapter)).toEqual([
        { kind: "email", count: 8 },
        { kind: "webhook-delivery", count: 3 },
      ]);

      // An email stored waiting while held, as one queued inside a
      // transaction before the held answer was known is: its attempt holds
      // it. A jobs pass keeps working, the copied email's job finds nothing
      // to attempt, and the content API answers.
      const late = await seedQueuedEmail(adapter);
      expect(await queuedEmailState(adapter, late)).toBe("waiting");
      await jobsPass();
      expect(await queuedEmailState(adapter, late)).toBe("held");
      expect(await queuedEmailState(adapter, copiedEmail)).toBe("held");
      expect(await emailDeliveries(adapter)).toBe(0);
      const nextly = await getNextly({
        config: sanitizeConfig(CONFIG()) as never,
      });
      const created = await nextly.create({
        collection: "hm_posts",
        data: { title: "Written while held" },
        overrideAccess: true,
      });
      const found = await nextly.findByID({
        collection: "hm_posts",
        id: String(created.item.id),
        overrideAccess: true,
      });
      expect(found?.title).toBe("Written while held");

      // A scheduled publish, due, is performed by its sweep, as its author,
      // a super admin.
      const author = await superAdminUser(
        // The fixture writes through the adapter alone.
        { adapter } as unknown as TestNextly,
        "hm-author"
      );
      const draft = await nextly.create({
        collection: "hm_posts",
        data: { title: "Scheduled while held", status: "draft" },
        overrideAccess: true,
      });
      const releases = new ReleasesRepository(adapter);
      const release = await releases.createRelease({ title: "Go live" });
      await releases.addMember(
        {
          releaseId: release.id,
          scopeKind: "collection",
          scopeSlug: "hm_posts",
          entryId: String(draft.item.id),
          locale: null,
          action: "publish",
          createdBy: author,
        },
        ANY_EDITABLE_STATE
      );
      await scheduleAsItStands(
        releases,
        release.id,
        new Date("2020-01-01T00:00:00.000Z"),
        "UTC"
      );
      const ran = await runSweepNow(
        container.get<JobsPassDatabase>("adapter"),
        container.get<JobRegistry>("jobRegistry"),
        RELEASES_DRAIN_JOB
      );
      expect(ran).toMatchObject({ claimed: 1, done: 1 });
      const [row] = await adapter.select<{ status: string }>("dc_hm_posts", {
        columns: ["status"],
        where: {
          and: [{ column: "id", op: "=", value: String(draft.item.id) }],
        },
      });
      expect(row?.status).toBe("published");

      // A restart while held stays held, and sends nothing.
      await start(copy, { NEXTLY_ENV: "staging" });
      expect((await currentSiteEnvironment()).held).toBe(true);
      const again = recordingTransport();
      await drain(again.transport);
      expect(again.calls).toEqual([]);
      expect(await countHeldQueuedEmails(getService("adapter"))).toBe(9);
      // The copy is marked in its own database as one a held site ran on.
      expect(await readHeldCopyMark(getService("metaService"))).not.toBeNull();

      // A change made after the last held drain, outside a request, leaves
      // its event waiting to be fanned out by the next drain.
      const restarted = await getNextly({
        config: sanitizeConfig(CONFIG()) as never,
      });
      await restarted.update({
        collection: "hm_posts",
        id: String(created.item.id),
        data: { title: "Changed after the last drain", _overwrite: true },
        overrideAccess: true,
      });
      expect(await eventsNotFannedOut(getService("adapter"))).toBe(1);

      // The deploy that agrees with the stamp ends held mode, and sends none
      // of what was held, that change's event included: that waits for a
      // person's choice.
      await start(copy, LIVE);
      expect(await siteHeldGate.now()).toMatchObject({ held: false });
      const released = getService("adapter");
      expect(
        await readHeldAnswer({
          adapter: released,
          logger: consoleLogger,
          state: await currentSiteEnvironment(),
          mode: await siteHeldGate.now(),
          userId: null,
        })
      ).toEqual({ held: false });
      const live = recordingTransport();
      await drain(live.transport);
      expect(live.calls).toEqual([]);
      // The copied delivery, the copied event's, the change's, the
      // publish's, and the change made after the last held drain.
      expect(await deliveries(released)).toEqual([
        { status: "held", lastError: "held" },
        { status: "held", lastError: "held" },
        { status: "held", lastError: "held" },
        { status: "held", lastError: "held" },
        { status: "held", lastError: "held" },
      ]);
      expect(await eventsNotFannedOut(released)).toBe(0);
      expect(await countHeldQueuedEmails(released)).toBe(9);
      expect(await emailDeliveries(released)).toBe(0);
      // Its work held, the mark is gone: the next start is an ordinary one.
      expect(await readHeldCopyMark(getService("metaService"))).toBeNull();
    }, 300_000);

    it("forgetting sends by key reaches every held email a plugin has, past one page", async () => {
      const { copy } = await liveAndCopy();
      await start(copy, { NEXTLY_ENV: "staging" });
      const adapter = getService("adapter");
      const secrets = pluginSettingsSecrets({
        NEXTLY_SECRET: process.env.NEXTLY_SECRET,
      });
      // More held emails than one page reads, every one sent with the key.
      await adapter.transaction(async tx => {
        for (let n = 0; n < 501; n++) {
          await storeQueuedEmail(tx as TransactionContext, {
            scope: "plugin:hm-bulk",
            message: {
              kind: "message",
              send: {
                to: `visitor${n}@example.com`,
                subject: "Your submission",
                html: "<p>Thanks</p>",
                idempotencyKey: "bulk-submission",
              },
            },
            person: null,
            secrets,
            lockServer: rowLockServer(adapter, dialect),
            dialect,
            now: new Date(),
            held: true,
          });
        }
      });
      expect(await countHeldQueuedEmails(adapter)).toBe(501);
      await forgetPluginSends(
        "plugin:hm-bulk",
        { idempotencyKeys: ["bulk-submission"] },
        { adapter: container.get<ForgettingAdapter>("adapter"), secrets }
      );
      expect(await countHeldQueuedEmails(adapter)).toBe(0);
    }, 300_000);

    it("forgetting different keys of one plugin at once reaches each, none refused", async () => {
      const { copy } = await liveAndCopy();
      await start(copy, { NEXTLY_ENV: "staging" });
      const adapter = getService("adapter");
      const secrets = pluginSettingsSecrets({
        NEXTLY_SECRET: process.env.NEXTLY_SECRET,
      });
      const keys = ["race-0", "race-1", "race-2", "race-3"];
      await adapter.transaction(async tx => {
        for (const key of keys) {
          await storeQueuedEmail(tx as TransactionContext, {
            scope: "plugin:hm-race",
            message: {
              kind: "message",
              send: {
                to: `${key}@example.com`,
                subject: "Your submission",
                html: "<p>Thanks</p>",
                idempotencyKey: key,
              },
            },
            person: null,
            secrets,
            lockServer: rowLockServer(adapter, dialect),
            dialect,
            now: new Date(),
            held: true,
          });
        }
      });
      // Each forget reads every held email of the plugin, then cancels its
      // own: reading them under a shared lock, each would wait for the
      // others' to cancel its own, and the server would refuse all but one.
      const forgets = await Promise.allSettled(
        keys.map(key =>
          forgetPluginSends(
            "plugin:hm-race",
            { idempotencyKeys: [key] },
            { adapter: container.get<ForgettingAdapter>("adapter"), secrets }
          )
        )
      );
      expect(forgets.filter(f => f.status === "rejected")).toEqual([]);
      expect(await countHeldQueuedEmails(adapter)).toBe(0);
    }, 120_000);

    it("a held site on the stamped database itself leaves the live site's waiting sends alone, and keeps its own held", async () => {
      const live = await newSite("hm_shared");
      await start(live, LIVE);
      await stop();
      // The live site's own, waiting: a delivery and an email.
      const { waiting: liveEmail, sending: liveSending } = await seeded(
        live,
        async () => undefined
      );

      // A Vercel preview of the live project, pointed at the live database.
      await start(live, { ...LIVE, VERCEL_ENV: "preview" });
      const adapter = getService("adapter");
      expect(await siteHeldGate.now()).toEqual({
        held: true,
        holdsWaiting: false,
        knownCopy: false,
      });
      // The stamped database is never marked: its own site starts on it.
      expect(await readHeldCopyMark(getService("metaService"))).toBeNull();
      expect(await queuedEmailState(adapter, liveEmail)).toBe("waiting");
      expect(await queuedEmailState(adapter, liveSending)).toBe("sending");
      const network = recordingTransport();
      await drain(network.transport);
      expect(network.calls).toEqual([]);
      expect(await deliveries(adapter)).toEqual([
        { status: "pending", lastError: null },
      ]);
      // Its jobs pass hands the live email back, with a job of its own for
      // the live site to run, rather than sending or holding it.
      // The live site had tried it twice already; those attempts stay
      // counted, and the held run, which sent nothing, does not.
      const before = await jobOf(adapter, liveEmail);
      await adapter.update(
        "nextly_jobs",
        { attempt_count: 2 },
        { and: [{ column: "id", op: "=", value: String(before) }] }
      );
      await jobsPass();
      expect(await queuedEmailState(adapter, liveEmail)).toBe("waiting");
      const after = await jobOf(adapter, liveEmail);
      expect(after).not.toBe(before);
      const [job] = await adapter.select<{ attemptCount: number }>(
        "nextly_jobs",
        {
          columns: ["attemptCount"],
          where: { and: [{ column: "id", op: "=", value: String(after) }] },
        }
      );
      expect(Number(job?.attemptCount)).toBe(2);
      // The first job's run replayed (its worker stopped after the hand-back
      // committed) hands nothing back a second time: no second job is made.
      const jobsBefore = await jobsFor(adapter, liveEmail);
      expect(jobsBefore).toBe(2);
      await attemptQueuedEmail(
        {
          adapter,
          sender: () => {
            throw new Error("a held site sends nothing");
          },
          secrets: pluginSettingsSecrets({
            NEXTLY_SECRET: process.env.NEXTLY_SECRET,
          }),
          held: siteHeldGate,
        },
        { queuedId: liveEmail },
        { attempt: 3, now: new Date(), jobId: String(before) }
      );
      expect(await jobOf(adapter, liveEmail)).toBe(after);
      expect(await jobsFor(adapter, liveEmail)).toBe(jobsBefore);
      expect(await emailDeliveries(adapter)).toBe(0);
      // An email it queues inside a transaction before it knows it is held
      // (its held answer forgotten here, as at a start before it is asked)
      // is held once the transaction commits, before any attempt.
      Reflect.deleteProperty(globalThis, "__nextly_heldMode_v1");
      const site = probe;
      if (!site) throw new Error("the probe plugin did not start");
      const early = await site.db.transaction(tx =>
        site.services.email.queue({
          to: "early@example.com",
          subject: "Queued before held was known",
          html: "<p>Early</p>",
          tx,
        })
      );
      expect(early.state).toBe("waiting");
      await vi.waitFor(
        async () =>
          expect(await queuedEmailState(adapter, early.id)).toBe("held"),
        { timeout: 15_000 }
      );
      // What it sends itself is held.
      const email = getService("emailService") as EmailService;
      expect(
        await email.send({
          to: "someone@example.com",
          subject: "From the preview",
          html: "<p>Preview</p>",
        })
      ).toEqual({ success: true, held: true });
      expect(await countHeldQueuedEmails(adapter)).toBe(2);

      // The live site, started again, sends its own delivery, and not the
      // preview's held email.
      await start(live, LIVE);
      const sent = recordingTransport();
      // Its two events' deliveries, the one fanned out before and the one not.
      // The second is made by this drain's fan-out, and where the database
      // keeps whole seconds it can fall due just after the pass looked, so
      // the next pass sends it: drained until both have gone.
      await vi.waitFor(
        async () => {
          await drain(sent.transport);
          expect(sent.calls.length).toBeGreaterThanOrEqual(2);
        },
        { timeout: 15_000, interval: 1_100 }
      );
      expect(sent.calls).toEqual([
        "https://receiver.example.com/hook",
        "https://receiver.example.com/hook",
      ]);
      expect(await countHeldQueuedEmails(getService("adapter"))).toBe(2);
    }, 300_000);
  }
);
