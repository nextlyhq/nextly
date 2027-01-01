/**
 * The remembered verdict, and the message an operator gets when there is nothing to write to.
 *
 * No database: both are decisions made from what has already been observed, and the point of the
 * cache is that the common case reaches no database at all.
 */
import { describe, expect, it, vi } from "vitest";

import {
  cachedCompanionReadiness,
  companionFoundMissing,
  companionNotReadyMessage,
  expireCompanionReadiness,
  forgetCompanionReadiness,
  isCompanionReady,
  resolveCompanionReadiness,
  resolveCompanionsReady,
} from "./companion-readiness";

// The companion's column list, per table, as the catalogue would report it. Only the column read
// is stood in for; the table probe still goes through each test's adapter.
const companionColumns = vi.hoisted(() => new Map<string, string[]>());
const columnReads = vi.hoisted(() => ({ count: 0 }));
// A table whose column read on the pool is sent and never answered, as on a pool of one whose
// connection a transaction holds.
const poolNeverAnswers = vi.hoisted(() => new Set<string>());
vi.mock("./companion-probes", async original => ({
  ...(await original<typeof import("./companion-probes")>()),
  companionTableColumnNames: (adapter: unknown, table: string) => {
    columnReads.count += 1;
    const onTransaction =
      (
        adapter as { transactionOpenInFlow?: () => boolean }
      ).transactionOpenInFlow?.() === true;
    if (poolNeverAnswers.has(table) && !onTransaction) {
      return new Promise<string[]>(() => {});
    }
    return Promise.resolve(companionColumns.get(table) ?? []);
  },
}));

/** Counts what actually reached the database, which is the property under test. */
function countingAdapter(present: string[]) {
  const queries: string[] = [];
  return {
    queries,
    present,
    dialect: "postgresql" as const,
    executeQuery: (sql: string) => {
      queries.push(sql);
      const table = /FROM "([^"]+)"/.exec(sql)?.[1];
      if (table && present.includes(table)) return Promise.resolve([]);
      return Promise.reject(new Error(`relation "${table}" does not exist`));
    },
    getDrizzle: <T>() => ({}) as T,
  };
}

describe("companion readiness", () => {
  it("reaches the database once and then answers from memory", async () => {
    const adapter = countingAdapter(["dc_posts_locales"]);

    expect(await isCompanionReady(adapter, "dc_posts_locales")).toBe(true);
    expect(adapter.queries).toHaveLength(1);

    // The whole point: the healthy steady state, where every localized write used to pay a round
    // trip per entity, now pays none.
    expect(await isCompanionReady(adapter, "dc_posts_locales")).toBe(true);
    expect(await isCompanionReady(adapter, "dc_posts_locales")).toBe(true);
    expect(adapter.queries).toHaveLength(1);
  });

  it("sends one probe for reads that ask together", async () => {
    // A document and the relations it populates, or two requests of one screen, arrive at once
    // after a verdict expired: they share the probe on its way rather than each sending one.
    const adapter = countingAdapter(["dc_tags_locales"]);
    const answers = await Promise.all([
      isCompanionReady(adapter, "dc_tags_locales"),
      isCompanionReady(adapter, "dc_tags_locales"),
    ]);
    expect(answers).toEqual([true, true]);
    expect(adapter.queries).toHaveLength(1);
  });

  it("never makes a read on a transaction wait for a probe on the pool", async () => {
    // On a pool of one, the pool's probe waits for the connection a transaction holds; a read in
    // that transaction joining it would wait forever. It asks the catalogue on its own connection.
    let inTransaction = false;
    let poolProbeSent: () => void = () => {};
    const sent = new Promise<void>(resolve => {
      poolProbeSent = resolve;
    });
    const adapter = {
      dialect: "postgresql" as const,
      // The pool's probe, sent and never answered.
      executeQuery: () => {
        poolProbeSent();
        return new Promise<never>(() => {});
      },
      tableExists: () => Promise.resolve(true),
      transactionOpenInFlow: () => inTransaction,
      getDrizzle: <T>() => ({}) as T,
    };
    void isCompanionReady(adapter, "dc_tags_locales");
    await sent;
    inTransaction = true;
    expect(await isCompanionReady(adapter, "dc_tags_locales")).toBe(true);
  });

  it("keeps asking while the companion is absent", async () => {
    // Deliberately not remembered. `db:sync` and `migrate` run in a different process, so a
    // remembered "not ready" would outlive the migration that made it wrong — turning a window
    // between the check and the write into one that lasts until the next reload.
    const adapter = countingAdapter([]);

    expect(await isCompanionReady(adapter, "dc_posts_locales")).toBe(false);
    expect(await isCompanionReady(adapter, "dc_posts_locales")).toBe(false);
    expect(adapter.queries).toHaveLength(2);
  });

  it("does not pay for a column introspection when only readiness is asked for", async () => {
    // Telling `pre-migration` from `broken` costs a full table introspection, and callers that
    // only branch on `ready` would be paying for an answer they discard.
    const adapter = countingAdapter([]);
    await isCompanionReady(adapter, "dc_posts_locales");
    expect(adapter.queries).toEqual([
      'SELECT 1 FROM "dc_posts_locales" LIMIT 0',
    ]);
  });

  it("reports nothing remembered until something resolves it", () => {
    // What an in-transaction caller sees. Unknown must read as not-usable: guessing provisioned
    // issues the query that aborts the transaction.
    expect(cachedCompanionReadiness({}, "dc_posts_locales")).toBeUndefined();
  });

  it("refuses a companion missing a column its translated fields are kept in, saying to migrate", async () => {
    vi.stubEnv("NODE_ENV", "production");
    companionColumns.set("dc_drift_locales", ["_parent", "_locale", "title"]);
    const adapter = countingAdapter(["dc_drift_locales"]);
    try {
      await expect(
        resolveCompanionReadiness(adapter, {
          companionTableName: "dc_drift_locales",
          mainTableName: "dc_drift",
          localizedColumns: ["title", "subtitle"],
        })
      ).rejects.toMatchObject({
        statusCode: 409,
        publicMessage: expect.stringContaining("Run `nextly migrate`"),
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reads a companion's columns once, then answers from memory", async () => {
    companionColumns.set("dc_kept_locales", ["_parent", "_locale", "title"]);
    const adapter = countingAdapter(["dc_kept_locales"]);
    const args = {
      companionTableName: "dc_kept_locales",
      mainTableName: "dc_kept",
      localizedColumns: ["title"],
    };
    const before = columnReads.count;
    expect(await resolveCompanionReadiness(adapter, args)).toBe("ready");
    expect(await resolveCompanionReadiness(adapter, args)).toBe("ready");
    expect(columnReads.count - before).toBe(1);
  });

  it("never makes a read on a transaction wait for a column read on the pool", async () => {
    // A read in a transaction joining the pool's column read would wait for the connection the
    // transaction holds; it reads the columns on its own connection instead.
    companionColumns.set("dc_txcols_locales", ["_parent", "_locale", "title"]);
    poolNeverAnswers.add("dc_txcols_locales");
    let inTransaction = false;
    const adapter = {
      ...countingAdapter(["dc_txcols_locales"]),
      tableExists: () => Promise.resolve(true),
      transactionOpenInFlow: () => inTransaction,
    };
    const args = {
      companionTableName: "dc_txcols_locales",
      mainTableName: "dc_txcols",
      localizedColumns: ["title"],
    };
    const before = columnReads.count;
    void resolveCompanionReadiness(adapter, args);
    await vi.waitFor(() => expect(columnReads.count - before).toBe(1));
    inTransaction = true;
    const answer = await Promise.race([
      resolveCompanionReadiness(adapter, args),
      new Promise(resolve => setTimeout(() => resolve("waited"), 500)),
    ]);
    expect(answer).toBe("ready");
  });

  it("sends one column read for resolves that ask together", async () => {
    // Requests arriving together after the verdict expired share the read on its way, as they
    // share the table probe, rather than each sending its own.
    companionColumns.set("dc_together_locales", [
      "_parent",
      "_locale",
      "title",
    ]);
    const adapter = countingAdapter(["dc_together_locales"]);
    const args = {
      companionTableName: "dc_together_locales",
      mainTableName: "dc_together",
      localizedColumns: ["title"],
    };
    const before = columnReads.count;
    expect(
      await Promise.all([
        resolveCompanionReadiness(adapter, args),
        resolveCompanionReadiness(adapter, args),
        resolveCompanionReadiness(adapter, args),
      ])
    ).toEqual(["ready", "ready", "ready"]);
    expect(columnReads.count - before).toBe(1);
  });

  it("forgets a verdict when the companion goes away", async () => {
    companionColumns.set("dc_posts_locales", ["_parent", "_locale", "title"]);
    const adapter = countingAdapter(["dc_posts_locales"]);
    await resolveCompanionReadiness(adapter, {
      companionTableName: "dc_posts_locales",
      mainTableName: "dc_posts",
      localizedColumns: ["title"],
    });
    expect(cachedCompanionReadiness(adapter, "dc_posts_locales")).toBe("ready");

    forgetCompanionReadiness(adapter, "dc_posts_locales");
    expect(
      cachedCompanionReadiness(adapter, "dc_posts_locales")
    ).toBeUndefined();
  });

  it("re-verifies a verdict that has gone stale", async () => {
    // A companion is dropped by a disable migration running in its own process, which cannot reach
    // into a live server's memory. Without a bound, an old worker in a rolling deployment would
    // keep querying a table the database no longer has for as long as it lives.
    const adapter = countingAdapter(["dc_posts_locales"]);
    expect(await isCompanionReady(adapter, "dc_posts_locales")).toBe(true);
    expect(adapter.queries).toHaveLength(1);

    expireCompanionReadiness(adapter);

    // Verified again, and this time the table is gone.
    adapter.present.length = 0;
    expect(await isCompanionReady(adapter, "dc_posts_locales")).toBe(false);
    expect(adapter.queries).toHaveLength(2);
    // And the expired verdict is dropped, so a caller that can only read no longer sees it.
    expect(
      cachedCompanionReadiness(adapter, "dc_posts_locales")
    ).toBeUndefined();
  });

  it("does not let one connection vouch for another", async () => {
    // A table name does not identify a table. Two adapters mean two databases, and the first one's
    // verdict must not answer for a companion the second has never provisioned — otherwise its
    // reads and writes address a table that is not there instead of taking the fallback.
    const first = countingAdapter(["dc_posts_locales"]);
    const second = countingAdapter([]);

    expect(await isCompanionReady(first, "dc_posts_locales")).toBe(true);
    expect(await isCompanionReady(second, "dc_posts_locales")).toBe(false);
    expect(
      cachedCompanionReadiness(second, "dc_posts_locales")
    ).toBeUndefined();
    // And the second connection's miss did not disturb the first's verdict.
    expect(cachedCompanionReadiness(first, "dc_posts_locales")).toBe("ready");
  });
});

describe("resolveCompanionsReady", () => {
  /** A counting adapter that also lists its tables, as every database adapter does. */
  function listingAdapter(present: string[]) {
    const counting = countingAdapter(present);
    const listings: number[] = [];
    return {
      ...counting,
      listings,
      listTables: () => {
        listings.push(1);
        return Promise.resolve([...present, "users"]);
      },
    };
  }

  it("answers every listed companion from one listing", async () => {
    const adapter = listingAdapter(["dc_posts_locales", "dc_tags_locales"]);

    await resolveCompanionsReady(adapter, [
      "dc_posts_locales",
      "dc_tags_locales",
      "dc_pages_locales",
    ]);

    expect(adapter.listings).toHaveLength(1);
    // Only the one the listing does not name is probed on its own.
    expect(adapter.queries).toEqual([
      'SELECT 1 FROM "dc_pages_locales" LIMIT 0',
    ]);
    // What a write in a transaction reads: the listed companions are ready, the missing one is
    // still unknown, so it fails closed rather than writing to a table that is not there.
    expect(cachedCompanionReadiness(adapter, "dc_posts_locales")).toBe("ready");
    expect(cachedCompanionReadiness(adapter, "dc_tags_locales")).toBe("ready");
    expect(
      cachedCompanionReadiness(adapter, "dc_pages_locales")
    ).toBeUndefined();
  });

  it("probes on its own a companion the listing does not name", async () => {
    // The listing names the current schema's tables; a probe finds one anywhere on PostgreSQL's
    // search path, so a companion kept in another schema there is still found ready.
    const adapter = {
      ...countingAdapter(["dc_posts_locales", "dc_tags_locales"]),
      listTables: () => Promise.resolve(["dc_posts_locales"]),
    };

    await resolveCompanionsReady(adapter, [
      "dc_posts_locales",
      "dc_tags_locales",
    ]);

    expect(adapter.queries).toEqual([
      'SELECT 1 FROM "dc_tags_locales" LIMIT 0',
    ]);
    expect(cachedCompanionReadiness(adapter, "dc_tags_locales")).toBe("ready");
  });

  it("asks nothing when every verdict is fresh", async () => {
    const adapter = listingAdapter(["dc_posts_locales"]);
    await resolveCompanionsReady(adapter, ["dc_posts_locales"]);
    await resolveCompanionsReady(adapter, ["dc_posts_locales"]);
    expect(adapter.listings).toHaveLength(1);
  });

  it("probes one at a time where the adapter cannot list, every one even after a failure", async () => {
    const adapter = countingAdapter(["dc_tags_locales"]);
    const failing = {
      ...adapter,
      executeQuery: (sql: string) =>
        sql.includes("dc_posts_locales")
          ? Promise.reject(new Error("connection reset"))
          : adapter.executeQuery(sql),
    };

    await expect(
      resolveCompanionsReady(failing, ["dc_posts_locales", "dc_tags_locales"])
    ).rejects.toThrow("connection reset");
    expect(cachedCompanionReadiness(failing, "dc_tags_locales")).toBe("ready");
  });
});

describe("companionFoundMissing", () => {
  /** A driver error with the code and message a dialect gives, as Drizzle wraps it. */
  function driverError(message: string, code: string): Error {
    return new Error("Failed query", {
      cause: Object.assign(new Error(message), { code }),
    });
  }

  /** A connection holding a fresh `ready` verdict for the posts companion. */
  async function readyAdapter() {
    const adapter = countingAdapter(["dc_posts_locales"]);
    expect(await isCompanionReady(adapter, "dc_posts_locales")).toBe(true);
    return adapter;
  }

  it.each([
    [
      "postgresql",
      driverError('relation "dc_posts_locales" does not exist', "42P01"),
    ],
    [
      "mysql",
      driverError(
        "Table 'nextly.dc_posts_locales' doesn't exist",
        "ER_NO_SUCH_TABLE"
      ),
    ],
    ["sqlite", driverError("no such table: dc_posts_locales", "SQLITE_ERROR")],
  ] as const)(
    "knows this companion missing on %s by its own code, and forgets its verdict",
    async (dialect, error) => {
      const adapter = await readyAdapter();
      expect(
        companionFoundMissing(adapter, dialect, "dc_posts_locales", error)
      ).toBe(true);
      expect(
        cachedCompanionReadiness(adapter, "dc_posts_locales")
      ).toBeUndefined();
    }
  );

  it("leaves another missing table, and its verdict, alone", async () => {
    // The main table gone is not the companion's to explain.
    const adapter = await readyAdapter();
    const error = driverError('relation "dc_posts" does not exist', "42P01");
    expect(
      companionFoundMissing(adapter, "postgresql", "dc_posts_locales", error)
    ).toBe(false);
    expect(cachedCompanionReadiness(adapter, "dc_posts_locales")).toBe("ready");
  });

  it("leaves a statement on the companion that finds another table missing alone", async () => {
    // A trigger on the companion reading a table that is gone: the query's
    // wrapper names the companion, and the error carrying the code names the
    // other table, which is the one missing.
    const adapter = await readyAdapter();
    const error = new Error(
      'Failed query: insert into "dc_posts_locales" ("_parent") values ($1)',
      {
        cause: Object.assign(new Error('relation "audit_log" does not exist'), {
          code: "42P01",
        }),
      }
    );
    expect(
      companionFoundMissing(adapter, "postgresql", "dc_posts_locales", error)
    ).toBe(false);
    expect(cachedCompanionReadiness(adapter, "dc_posts_locales")).toBe("ready");
  });

  it("leaves a missing table whose name only begins with the companion's alone", async () => {
    const adapter = await readyAdapter();
    const error = driverError(
      'relation "dc_posts_locales_audit" does not exist',
      "42P01"
    );
    expect(
      companionFoundMissing(adapter, "postgresql", "dc_posts_locales", error)
    ).toBe(false);
    expect(cachedCompanionReadiness(adapter, "dc_posts_locales")).toBe("ready");
  });

  it("leaves any other failure on the companion alone", async () => {
    // A missing column names the table too, and is no missing table.
    const adapter = await readyAdapter();
    const missingColumn = driverError(
      'column "title" of relation "dc_posts_locales" does not exist',
      "42703"
    );
    expect(
      companionFoundMissing(
        adapter,
        "postgresql",
        "dc_posts_locales",
        missingColumn
      )
    ).toBe(false);
    // The words alone, without the dialect's code, are not enough.
    const uncoded = new Error('relation "dc_posts_locales" does not exist');
    expect(
      companionFoundMissing(adapter, "postgresql", "dc_posts_locales", uncoded)
    ).toBe(false);
    expect(cachedCompanionReadiness(adapter, "dc_posts_locales")).toBe("ready");
  });
});

describe("companionNotReadyMessage", () => {
  const withEnv = (value: string | undefined, run: () => void) => {
    // Set NODE_ENV through Vitest's env stubbing rather than assigning
    // `process.env.NODE_ENV` directly: stubbing restores the original on
    // `unstubAllEnvs` and goes through an accessor that does not trip the
    // read-only `NODE_ENV` typing a direct assignment or `delete` runs into.
    // Passing `undefined` unsets it, covering the "NODE_ENV absent" case.
    vi.stubEnv("NODE_ENV", value);
    try {
      run();
    } finally {
      vi.unstubAllEnvs();
    }
  };

  it("names `nextly migrate` in production, where db:sync cannot help", () => {
    // Boot refuses to run DDL in production, so the development remedy is not merely unhelpful
    // there — it costs the operator the time to try it before they start looking for the answer.
    withEnv("production", () => {
      const message = companionNotReadyMessage("collection");
      expect(message).toContain("nextly migrate");
      expect(message).not.toContain("db:sync");
    });
  });

  it("names the development remedy everywhere else", () => {
    withEnv("development", () => {
      expect(companionNotReadyMessage("single")).toContain("db:sync");
    });
  });

  it("names the subject that could not be written", () => {
    withEnv("development", () => {
      expect(companionNotReadyMessage("field group")).toContain(
        "this field group"
      );
    });
  });
});
