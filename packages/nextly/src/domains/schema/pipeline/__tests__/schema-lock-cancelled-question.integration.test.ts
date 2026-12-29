/**
 * A question cancelled (Ctrl+C) while a command holds the schema lock, on each
 * dialect: the lock is given back at once, rather than left for its lease to
 * lapse under the next command, and whoever else holds the interrupt, such as
 * an `add` with files to put back, is told after it. No signal is sent for it:
 * on Windows that ends the process with the lock still held.
 */
import * as clack from "@clack/prompts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { answered } from "../../../../cli/utils/prompt-cancelled";
import { withSchemaLock } from "../schema-lock";

import {
  LOCK_DIALECTS,
  lockWorld,
  type LockWorld,
} from "./helpers/schema-lock-world";

const quiet = { warn: () => {}, info: () => {} };

describe.each(LOCK_DIALECTS)(
  "a question cancelled under the schema lock on %s",
  dialect => {
    let world: LockWorld;
    let holder: DrizzleAdapter;
    /** Reads the lock row, and takes part in no run. */
    let observer: DrizzleAdapter;

    beforeEach(async () => {
      world = await lockWorld(dialect);
      holder = await world.connect();
      observer = await world.connect();
      await world.reset(observer);
    }, 60_000);

    afterEach(async () => {
      vi.restoreAllMocks();
      process.exitCode = undefined;
      await world.reset(observer);
      await holder.disconnect();
      await observer.disconnect();
      await world.dispose();
    }, 60_000);

    /** Who the lock row names as its holder, null when it is free. */
    async function owner(): Promise<string | null> {
      const rows = (await observer.executeQuery(
        "SELECT owner FROM nextly_schema_lock WHERE id = 1"
      )) as Array<{ owner: string | null }>;
      return rows[0]?.owner ?? null;
    }

    it("gives the lock back, then tells whoever else holds the interrupt, sending no signal", async () => {
      const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
      // The cancel ends a run nobody ended after ten seconds: this one goes on.
      const later = globalThis.setTimeout;
      vi.spyOn(globalThis, "setTimeout").mockImplementation(((
        run: () => void,
        ms?: number
      ) =>
        ms === 10_000
          ? later(() => {}, 0)
          : later(run, ms)) as typeof setTimeout);
      const listenersBefore = process.listenerCount("SIGINT");
      const told: Array<Promise<string | null>> = [];
      const other = () => {
        told.push(owner());
      };
      process.on("SIGINT", other);
      let held: string | null = null;
      try {
        // Never settles: a cancelled question is not answered.
        void withSchemaLock(
          {
            adapter: holder,
            command: "nextly migrate",
            whenHeld: "refuse",
            releaseOnInterrupt: true,
            logger: quiet,
          },
          async () => {
            held = await owner();
            await answered(clack.CANCEL_SYMBOL);
          }
        );
        await vi.waitFor(() => expect(told).toHaveLength(2), {
          timeout: 10_000,
          interval: 50,
        });
      } finally {
        process.off("SIGINT", other);
      }

      expect(held, "the lock while the question was asked").not.toBeNull();
      // Told with the cancel, and again by the lock, which was free by then.
      expect(await told[1]).toBeNull();
      expect(await owner()).toBeNull();
      expect(kill).not.toHaveBeenCalled();
      expect(process.listenerCount("SIGINT")).toBe(listenersBefore);
    }, 60_000);
  }
);
