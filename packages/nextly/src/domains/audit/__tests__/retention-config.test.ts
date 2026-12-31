/**
 * Resolving the configured retention windows.
 *
 * A window that is neither a positive finite number nor `false` has to read as
 * unset. `Infinity` is the case that matters: it is a positive number, so it
 * passes a naive check, then yields an Invalid Date cutoff that the pass
 * swallows as a failure — retention that looks configured and silently never
 * runs, which is the same shape as having no retention at all.
 */
import { readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { parseSource, walk } from "@nextlyhq/module-specifiers/parse-source";
import { describe, expect, it } from "vitest";

import { pruneAuditDataSafely } from "../prune";
import {
  agentReadsMaxAgeMs,
  DEFAULT_ACTIVITY_MAX_AGE_MS,
  DEFAULT_AGENT_READ_MAX_AGE_MS,
  DEFAULT_AUDIT_MAX_BATCHES_PER_RUN,
  DEFAULT_AUDIT_RETENTION_INTERVAL_MS,
  DEFAULT_AUTH_MAX_AGE_MS,
  resolveAuditRetentionConfig,
} from "../retention-config";
import { RETENTION_WINDOWS_META_KEY } from "../retention-window-check";

import { productSourceFiles } from "./log-writes-scan";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("the retention windows' defaults", () => {
  it("keep activity 90 days, security 180 days and agents' reads 30 days", () => {
    expect(DEFAULT_ACTIVITY_MAX_AGE_MS).toBe(90 * DAY_MS);
    expect(DEFAULT_AUTH_MAX_AGE_MS).toBe(180 * DAY_MS);
    expect(DEFAULT_AGENT_READ_MAX_AGE_MS).toBe(30 * DAY_MS);
    // And a configuration that says nothing runs with them.
    const resolved = resolveAuditRetentionConfig(undefined);
    expect(resolved.activityMaxAgeMs).toBe(90 * DAY_MS);
    expect(resolved.authMaxAgeMs).toBe(180 * DAY_MS);
  });
});

describe("agentReadsMaxAgeMs", () => {
  it.each([
    ["the default activity window", undefined, 30 * DAY_MS],
    ["a longer one", 365 * DAY_MS, 30 * DAY_MS],
    ["a shorter one", 7 * DAY_MS, 7 * DAY_MS],
    ["an activity log kept forever", false as const, false],
  ])("with %s", (_name, activityMaxAgeMs, expected) => {
    expect(
      agentReadsMaxAgeMs(resolveAuditRetentionConfig({ activityMaxAgeMs }))
    ).toBe(expected);
  });
});

/** The package's source tree. */
const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/**
 * The product files that name any of `names`, as an identifier or a string
 * (an import, a call, a key), comments aside.
 */
function filesNaming(names: readonly string[]): Record<string, string[]> {
  const found: Record<string, Set<string>> = {};
  for (const file of productSourceFiles(SRC)) {
    const text = readFileSync(file, "utf8");
    if (!names.some(name => text.includes(name))) continue;
    const where = relative(SRC, file).split(sep).join("/");
    walk(parseSource(text, file).program, node => {
      const name =
        node.type === "Identifier"
          ? node.name
          : node.type === "Literal" && typeof node.value === "string"
            ? node.value
            : null;
      if (name !== null && names.includes(name)) {
        (found[name] ??= new Set()).add(where);
      }
    });
  }
  return Object.fromEntries(
    Object.entries(found).map(([name, files]) => [name, [...files].sort()])
  );
}

/**
 * Only configuration sets a window. Read over the whole package, so no route,
 * Direct API call, CLI command or agent operation can reach a door that
 * changes one: the windows are resolved from the config, republished by a
 * config reload alone (and cleared on teardown), and the record of the
 * windows a site last started with is written by the start check alone.
 */
describe("only configuration changes a window", () => {
  it("is resolved, republished and recorded in one place each", () => {
    expect(
      filesNaming([
        "resolveAuditRetentionConfig",
        "setAuditRetention",
        "publishRetentionPolicies",
        "RETENTION_WINDOWS_META_KEY",
        RETENTION_WINDOWS_META_KEY,
      ])
    ).toEqual({
      // Defined, called by the config's sanitizer, and asked by the start
      // check for the defaults, to compare a first start's windows with.
      resolveAuditRetentionConfig: [
        "domains/audit/retention-config.ts",
        "domains/audit/retention-window-check.ts",
        "shared/types/config.ts",
      ],
      // Defined, and called only by the reload's publisher.
      setAuditRetention: [
        "domains/audit/retention-config.ts",
        "domains/retention/published-policies.ts",
      ],
      // The publisher, a config reload, and the container's teardown, which
      // passes nothing and so restores the configured windows.
      publishRetentionPolicies: [
        "di/boot/teardown.ts",
        "domains/retention/published-policies.ts",
        "init/reload-config.ts",
      ],
      RETENTION_WINDOWS_META_KEY: ["domains/audit/retention-window-check.ts"],
      [RETENTION_WINDOWS_META_KEY]: ["domains/audit/retention-window-check.ts"],
    });
  });
});

describe("resolveAuditRetentionConfig", () => {
  it("keeps everything when a window outruns what a cutoff can express", () => {
    // Not the default, which is SHORTER — substituting it would delete what the
    // configuration asked to retain. A window past the range is a request to
    // keep essentially everything, and `false` is how that is expressed.
    // Past the 1970 floor of the narrowest column a cutoff is compared against.
    const millennia = 2000 * 365 * 24 * 60 * 60 * 1000;
    const resolved = resolveAuditRetentionConfig({
      activityMaxAgeMs: millennia,
      authMaxAgeMs: millennia,
    });
    expect(resolved.activityMaxAgeMs).toBe(false);
    expect(resolved.authMaxAgeMs).toBe(false);
  });

  it("reads an infinite window as keeping everything", () => {
    // `Infinity` and the 2000-year window in the test above are the SAME
    // request — keep rows longer than a cutoff can express — and this file used
    // to answer them differently: the finite one kept everything while the
    // infinite one fell back to a default that DELETES after 90 days. The
    // stronger spelling of "keep forever" was the destructive one.
    const resolved = resolveAuditRetentionConfig({
      activityMaxAgeMs: Infinity,
      authMaxAgeMs: Infinity,
    });
    expect(resolved.activityMaxAgeMs).toBe(false);
    expect(resolved.authMaxAgeMs).toBe(false);
  });

  it("falls back when a window is not a finite positive number", () => {
    // Every value here asks for LESS retention than the default, or asks for
    // nothing coherent — so falling back cannot delete more than honouring it
    // would. `Infinity` is deliberately not in this list; it is the one input
    // that asks for MORE, and it is covered above.
    for (const bad of [-Infinity, NaN, 0, -1]) {
      const resolved = resolveAuditRetentionConfig({
        activityMaxAgeMs: bad,
        authMaxAgeMs: bad,
        intervalMs: bad,
      });
      expect(resolved.activityMaxAgeMs).toBe(DEFAULT_ACTIVITY_MAX_AGE_MS);
      expect(resolved.authMaxAgeMs).toBe(DEFAULT_AUTH_MAX_AGE_MS);
      expect(resolved.intervalMs).toBe(DEFAULT_AUDIT_RETENTION_INTERVAL_MS);
    }

    // An interval has no "keep forever" reading, so an unusable one falls back
    // to the default: it prunes more often, never more than the windows allow.
    expect(
      resolveAuditRetentionConfig({ intervalMs: Number.MAX_SAFE_INTEGER })
        .intervalMs
    ).toBe(DEFAULT_AUDIT_RETENTION_INTERVAL_MS);
  });

  it("keeps a long window every column can still store", () => {
    // The bound is representability, not taste. Substituting the default for a
    // valid window would be worse than honouring it: the default is SHORTER, so
    // a configuration asking to keep decades would have them deleted on the
    // first pass.
    const century = 40 * 365 * 24 * 60 * 60 * 1000;
    expect(
      resolveAuditRetentionConfig({ activityMaxAgeMs: century })
        .activityMaxAgeMs
    ).toBe(century);
  });

  it("keeps `false`, which is how keeping forever is expressed", () => {
    const resolved = resolveAuditRetentionConfig({
      activityMaxAgeMs: false,
      authMaxAgeMs: false,
    });
    expect(resolved.activityMaxAgeMs).toBe(false);
    expect(resolved.authMaxAgeMs).toBe(false);
  });

  it("resolves a batch count to a whole number of batches", () => {
    expect(
      resolveAuditRetentionConfig({ maxBatchesPerRun: 2.7 }).maxBatchesPerRun
    ).toBe(2);
    expect(
      resolveAuditRetentionConfig({ maxBatchesPerRun: 0.4 }).maxBatchesPerRun
    ).toBe(DEFAULT_AUDIT_MAX_BATCHES_PER_RUN);
    expect(
      resolveAuditRetentionConfig({ maxBatchesPerRun: Infinity })
        .maxBatchesPerRun
    ).toBe(DEFAULT_AUDIT_MAX_BATCHES_PER_RUN);
  });

  it("disables both windows when the block itself is false", () => {
    const resolved = resolveAuditRetentionConfig(false);
    expect(resolved.activityMaxAgeMs).toBe(false);
    expect(resolved.authMaxAgeMs).toBe(false);
  });
});

/**
 * The two trails have independent windows and independent budgets. Independent
 * failures are what make that real: one try around both meant a role holding
 * DELETE on one table and not the other lost retention on BOTH, every interval,
 * silently.
 */
describe("pruneAuditDataSafely", () => {
  it("prunes the auth trail when the activity trail fails", async () => {
    const adapter = {
      select: async <T>(table: string): Promise<T[]> => {
        if (table === "activity_log") {
          throw new Error("permission denied for table activity_log");
        }
        return [{ id: "a" }] as T[];
      },
      delete: async (): Promise<number> => 1,
    };

    const result = await pruneAuditDataSafely(
      { adapter },
      resolveAuditRetentionConfig(),
      1
    );

    expect(result.activity).toBe(0);
    expect(result.auth).toBe(1);
  });

  it("ends a pass at a batch the database deletes nothing of", async () => {
    // A database that keeps younger rows than the site does (a delete policy)
    // answers a delete of them with none deleted and no error, so the next
    // read would find the same rows again.
    const reads: Record<string, number> = {};
    const adapter = {
      select: async <T>(table: string): Promise<T[]> => {
        reads[table] = (reads[table] ?? 0) + 1;
        return Array.from({ length: 500 }, (_, i) => ({ id: `${i}` })) as T[];
      },
      delete: async (): Promise<number> => 0,
    };

    const result = await pruneAuditDataSafely(
      { adapter },
      resolveAuditRetentionConfig()
    );

    expect(result).toEqual({ activity: 0, auth: 0 });
    // Once for the activity window and once for agents' reads.
    expect(reads).toEqual({ activity_log: 2, audit_log: 1 });
  });

  it("prunes the activity log when agents' reads can't be, and says which failed", async () => {
    const warned: unknown[] = [];
    const adapter = {
      select: async <T>(
        _table: string,
        options?: { where?: { and: unknown[] } }
      ): Promise<T[]> => {
        // Agents' reads are asked for with more than their age.
        if ((options?.where?.and.length ?? 0) > 1) {
          throw new Error("a record is deleted only past its window");
        }
        return [{ id: "a" }] as T[];
      },
      delete: async (): Promise<number> => 1,
    };

    const result = await pruneAuditDataSafely(
      {
        adapter,
        logger: {
          debug: () => undefined,
          info: () => undefined,
          warn: (_message: string, context?: unknown) => {
            warned.push(context);
          },
          error: () => undefined,
        },
      },
      resolveAuditRetentionConfig(),
      1
    );

    expect(result).toEqual({ activity: 1, auth: 1 });
    expect(warned).toEqual([
      {
        trail: "agent-reads",
        error: "a record is deleted only past its window",
      },
    ]);
  });
});

/**
 * A budget bounds the work a pass does; a deadline bounds the time it takes,
 * and only the second is what a serverless invocation is killed for. The drain
 * makes a wall-clock promise to a cron route, so a pass it starts has to stop
 * within it rather than spending a full budget past it.
 */
describe("pruneAuditDataSafely — deadline", () => {
  it("stops between batches once the deadline passes", async () => {
    let reads = 0;
    const adapter = {
      select: async <T>(): Promise<T[]> => {
        reads += 1;
        // A full batch every time, so nothing but the deadline can end this.
        return Array.from({ length: 500 }, (_, i) => ({
          id: `r-${reads}-${i}`,
        })) as T[];
      },
      delete: async (): Promise<number> => 500,
    };

    // Time advances one minute per reading, so the deadline lands after the
    // first batch of each trail.
    let ticks = 0;
    const start = new Date("2026-08-04T00:00:00.000Z");
    const now = (): Date => new Date(start.getTime() + ticks++ * 60_000);

    const result = await pruneAuditDataSafely(
      { adapter, now, deadline: new Date(start.getTime() + 90_000) },
      resolveAuditRetentionConfig()
    );

    // Far short of the 20-batch budget each trail was allowed.
    expect(reads).toBeLessThan(6);
    expect(result.activity + result.auth).toBeGreaterThan(0);
  });
});
