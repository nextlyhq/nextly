/**
 * A production start reads whether any outgoing webhook endpoint exists only
 * once it has finished. The read holds a pooled connection, nothing the start
 * does needs its answer, and the recording gate fails open until it lands. The
 * read still runs after the start, so the gate answers from it for the first
 * event after the start: recorded where an endpoint exists, skipped where none
 * does. On every configured dialect, through `getNextly`, with every statement
 * the driver is handed recorded and marked with whether a start was in flight.
 */

// Set before anything reads it (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import {
  recordStatements,
  type StatementRecorder,
} from "../../../__tests__/helpers/record-statements";
import { defineCollection, defineConfig, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { shutdownServices } from "../../../di/register";
import { getService } from "../../../di/service-access";
import { getNextly, shutdownNextly, startSettled } from "../../../init";
import { startInFlight } from "../../../init/start-in-flight";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
} from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import { sanitizeConfig } from "../../../shared/types/config";
import { WebhookEndpointRegistry } from "../endpoint-registry";
import { resetWebhookActivation } from "../recording-activation";

const POSTS = defineCollection({
  slug: "wepr_posts",
  fields: [text({ name: "title" })],
});

/** A statement reading the endpoints table, not a table named after it. */
const READS_ENDPOINTS = /\bfrom\s+["`]?nextly_webhooks["`]?(?!\w)/i;

/** A database of the test's own, and how to remove it. */
interface OwnDatabase {
  url: string;
  drop(): Promise<void>;
}

async function ownDatabase(dialect: TestDialect): Promise<OwnDatabase> {
  if (dialect === "sqlite") {
    const dir = mkdtempSync(join(tmpdir(), "nextly-wepr-"));
    return {
      url: `file:${join(dir, "site.db")}`,
      drop: async () => rmSync(dir, { recursive: true, force: true }),
    };
  }
  return createScratchDatabase(dialect, "nextly_wepr");
}

describe.each(getConfiguredTestDialects())(
  "the webhook endpoint read at a production start (%s)",
  dialect => {
    let own: OwnDatabase | undefined;
    let probe: DrizzleAdapter | undefined;
    let recorder: StatementRecorder | undefined;
    let presenceReads:
      | MockInstance<WebhookEndpointRegistry["hasEndpointsToRecordFor"]>
      | undefined;
    /** For each read of endpoint presence the gate began, whether a start was in flight. */
    let presenceReadDuringStart: boolean[] = [];

    const adapterFor = (url: string): Promise<DrizzleAdapter> =>
      createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0]) as Promise<DrizzleAdapter>;

    afterEach(async () => {
      recorder?.uninstall();
      recorder = undefined;
      presenceReads?.mockRestore();
      presenceReads = undefined;
      presenceReadDuringStart = [];
      await shutdownNextly();
      await shutdownServices();
      resetWebhookActivation();
      vi.unstubAllEnvs();
      _resetEnvCache();
      await probe?.disconnect().catch(() => undefined);
      probe = undefined;
      await own?.drop();
      own = undefined;
    });

    /**
     * A database migrated as a deployment leaves it, with one enabled endpoint
     * where `withEndpoint` says, and the environment pointed at it.
     */
    async function deployed(withEndpoint: boolean): Promise<string> {
      own = await ownDatabase(dialect);
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", own.url);
      // A production start validates its address before it opens the database.
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      vi.stubEnv("NODE_ENV", "test");
      _resetEnvCache();
      const setup = await adapterFor(own.url);
      await createTestNextly({ adapter: setup as never, collections: [POSTS] });
      if (withEndpoint) {
        await setup.insert("nextly_webhooks", {
          id: "wepr-1",
          name: "wepr-1",
          url: "https://example.com/wepr-1",
          enabled: true,
          event_types: ["entry.created"],
          filter: null,
          headers: null,
          secret_hash: [],
          secret_prefix: "whsec_",
          field_allowlist: null,
          created_by: null,
          created_at: new Date("2020-01-01T00:00:00.000Z"),
          updated_at: new Date("2020-01-01T00:00:00.000Z"),
        });
      }
      await shutdownServices();
      await setup.disconnect().catch(() => undefined);
      // As a new process finds it: the gate not yet told whether any endpoint
      // exists.
      resetWebhookActivation();
      return own.url;
    }

    /**
     * A production start through `getNextly`, every statement recorded and
     * marked with whether a start was in flight when the driver was handed it.
     */
    async function productionStart(url: string): Promise<void> {
      probe = await adapterFor(url);
      recorder = await recordStatements(probe, dialect, {
        context: () => startInFlight() !== null,
      });
      // Watched, not replaced: each read still runs, and the test learns when
      // the gate began it and can wait for its answer.
      const read = WebhookEndpointRegistry.prototype.hasEndpointsToRecordFor;
      presenceReads = vi
        .spyOn(WebhookEndpointRegistry.prototype, "hasEndpointsToRecordFor")
        .mockImplementation(function (this: WebhookEndpointRegistry) {
          presenceReadDuringStart.push(startInFlight() !== null);
          return read.call(this);
        });
      vi.stubEnv("NODE_ENV", "production");
      _resetEnvCache();
      await getNextly({
        config: sanitizeConfig(defineConfig({ collections: [POSTS] })) as never,
      });
      await startSettled();
    }

    /** The endpoint reads recorded, during a start or after it. */
    function endpointReads(duringStart: boolean): string[] {
      return (recorder?.calls ?? [])
        .filter(call => call.context === duringStart)
        .map(call => call.text)
        .filter(text => READS_ENDPOINTS.test(text));
    }

    /**
     * Until every endpoint read the instance has begun has answered, and the
     * answer has reached the recording gate.
     */
    async function answered(): Promise<void> {
      await Promise.allSettled(
        (presenceReads?.mock.results ?? []).map(result => result.value)
      );
      await new Promise<void>(resolve => setImmediate(resolve));
    }

    async function makePost(): Promise<void> {
      await getService("collectionsHandler").createEntry(
        { collectionName: POSTS.slug, overrideAccess: true },
        { title: "first" }
      );
    }

    /** The events recorded, read through the started instance's own adapter. */
    async function eventCount(): Promise<number> {
      const rows = await getService("adapter").select<{
        id: string;
      }>("nextly_events");
      return rows.length;
    }

    it("reads no endpoint while the start is under way, reads them once it has finished, and records the first event after it", async () => {
      await productionStart(await deployed(true));

      // The gate's read, once the start has finished, and none during it.
      await vi.waitFor(() => expect(presenceReadDuringStart).toContain(false), {
        timeout: 10_000,
      });
      expect(presenceReadDuringStart).not.toContain(true);
      // No statement reading the endpoints, whoever sent it, while the start ran.
      expect(endpointReads(true)).toEqual([]);
      // The control: statements were recorded while the start ran.
      expect(
        (recorder?.calls ?? []).filter(call => call.context === true).length
      ).toBeGreaterThan(0);

      await answered();
      const before = await eventCount();
      await makePost();
      expect((await eventCount()) - before).toBe(1);
    }, 120_000);

    it("skips the first event after the start where no endpoint exists, the read having answered", async () => {
      await productionStart(await deployed(false));

      // The gate's read, once the start has finished, and none during it.
      await vi.waitFor(() => expect(presenceReadDuringStart).toContain(false), {
        timeout: 10_000,
      });
      expect(presenceReadDuringStart).not.toContain(true);
      // No statement reading the endpoints, whoever sent it, while the start ran.
      expect(endpointReads(true)).toEqual([]);

      await answered();
      const before = await eventCount();
      await makePost();
      expect((await eventCount()) - before).toBe(0);
    }, 120_000);
  }
);
