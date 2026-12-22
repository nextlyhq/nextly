/**
 * The schema-change item's kind and its recorder, without a database.
 *
 * - The kind is a For-you item, for super admins only: a person who stops
 *   being one stops seeing it. Its email is off by default and a person may
 *   turn it on (not a kind that is never emailed).
 * - Its text names who applied the hour's changes, or a deploy, how many,
 *   and what they touched.
 * - The recorder never throws into the apply it reports: when the notices
 *   service fails, it still resolves, and says so once in a warning. It did
 *   try to record, so the test fails for a recorder that never reached the
 *   write as well as for one that let the failure through.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it, vi } from "vitest";

import { container } from "../../../../di/container";
import { noticeEmailTiming } from "../../../notices/notice-kinds";
import type { NoticesService } from "../../../notices/notices-service";
import {
  catchUpSchemaChangeNotices,
  recordSchemaChangeNotices,
  SCHEMA_CHANGED_NOTICE,
  type SchemaChangedData,
} from "../schema-change-notice";

const SUPER_ADMINS = new Set(["admin-a", "admin-b"]);

vi.mock("../../../../services/lib/permissions", async original => ({
  ...(await original<typeof import("../../../../services/lib/permissions")>()),
  isSuperAdmin: (userId: string) => Promise.resolve(SUPER_ADMINS.has(userId)),
}));
vi.mock("../../../auth/api-key-expiry-alerts", async original => ({
  ...(await original<typeof import("../../../auth/api-key-expiry-alerts")>()),
  superAdmins: () => Promise.resolve([...SUPER_ADMINS]),
}));
/** The database's stamp as the mocked read answers it, and how often it was read. */
const stamp = vi.hoisted(() => ({
  environment: "production" as string,
  reads: 0,
}));
vi.mock("../../../environments/this-database", () => ({
  readThisDatabaseEnvironment: () => {
    stamp.reads += 1;
    return Promise.resolve({
      environment: stamp.environment,
      held: false,
      stampUnreadable: false,
    });
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  container.clear();
  stamp.environment = "production";
  stamp.reads = 0;
});

function text(data: SchemaChangedData) {
  return SCHEMA_CHANGED_NOTICE.render(data, { subjectGone: false });
}

describe("the schema-change kind", () => {
  it("is a For-you item that no one is emailed by default, and may be", () => {
    expect(SCHEMA_CHANGED_NOTICE.key).toBe("schema.changed");
    expect(SCHEMA_CHANGED_NOTICE.intent).toBe("activity");
    // Off, and a choice: `"never"` would lock the switch off for everyone.
    expect(SCHEMA_CHANGED_NOTICE.channels?.email).toBe(false);
    expect(SCHEMA_CHANGED_NOTICE.channels?.inApp).not.toBe(false);
    // Turned on, it is summed up hourly, which the notices service queues
    // with the item: "if unread after 1 hour" needs a sender this kind has
    // not, so turning it on would send nothing.
    expect(noticeEmailTiming(SCHEMA_CHANGED_NOTICE)).toBe("hourly");
  });

  it("is seen by super admins only, so one who stops being one stops seeing it", async () => {
    const visible = SCHEMA_CHANGED_NOTICE.visible;
    expect(visible).toBeDefined();
    expect(await visible?.("admin-a")).toBe(true);
    expect(await visible?.("editor")).toBe(false);
  });
});

describe("what the item says", () => {
  it("names the one person and what they changed", () => {
    expect(
      text({
        people: ["Sara"],
        byDeploy: false,
        changed: ["Posts"],
        changes: 1,
      })
    ).toEqual({ title: "Schema changed by Sara", body: "Posts" });
  });

  it("names a deploy where no person applied the change", () => {
    expect(
      text({
        people: [],
        byDeploy: true,
        changed: ["20261218_add_tags"],
        changes: 1,
      })
    ).toEqual({
      title: "Schema changed by a deploy",
      body: "20261218_add_tags",
    });
  });

  it("counts the others and the changes, and the rest of what changed", () => {
    expect(
      text({
        people: ["Sara", "Omar"],
        byDeploy: false,
        changed: ["Posts", "Pages", "Authors"],
        changes: 4,
      })
    ).toEqual({
      title: "Schema changed by Sara and 1 other · 4 changes",
      body: "Posts, and 2 more",
    });
  });

  it("counts a deploy among the others, and says others for more than one", () => {
    expect(
      text({
        people: ["Sara", "Omar"],
        byDeploy: true,
        changed: ["Posts"],
        changes: 3,
      }).title
    ).toBe("Schema changed by Sara and 2 others · 3 changes");
    expect(
      text({
        people: ["Sara"],
        byDeploy: false,
        changed: ["Posts"],
        changes: 2,
      }).title
    ).toBe("Schema changed by Sara · 2 changes");
  });
});

/**
 * An adapter whose journal read answers `rows`, its `select` answering the
 * users read with `users` and anything else with nothing; each read counted.
 */
function fakeAdapter(
  rows: Record<string, unknown>[],
  users: Record<string, unknown>[] = []
) {
  const journal = vi.fn(() => Promise.resolve(rows));
  const select = vi.fn((table: string) =>
    Promise.resolve(table === "users" ? users : [])
  );
  const adapter = {
    dialect: "sqlite",
    tableExists: () => Promise.resolve(true),
    select,
    getDrizzle: () => ({
      select: () => ({ from: () => ({ where: journal }) }),
    }),
  };
  return { adapter, journal, select };
}

/** A journal row the read hands back, applied this hour by `by` (or no one). */
function appliedRow(by: string | null, slug = "posts") {
  return {
    status: "applied",
    filename: null,
    scopeKind: "collection",
    scopeSlug: slug,
    appliedBy: by === null ? null : `person:${by}`,
    endedAt: new Date("2026-12-18T05:20:01.000Z"),
    readAt: 1_797_000_000_000,
  };
}

const QUIET_LOGGER = {
  warn: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
};

describe("who an item names", () => {
  it("counts two people of one name as two", async () => {
    const { adapter } = fakeAdapter(
      [appliedRow("sara-1"), appliedRow("sara-2", "pages")],
      [
        { id: "sara-1", name: "Sara", email: "sara1@example.com" },
        { id: "sara-2", name: "Sara", email: "sara2@example.com" },
      ]
    );
    const record = vi.fn(() => Promise.resolve({ created: true, id: "n" }));
    await recordSchemaChangeNotices({
      adapter: adapter as unknown as DrizzleAdapter,
      logger: QUIET_LOGGER,
      notices: { record } as unknown as NoticesService,
      at: new Date("2026-12-18T05:30:00.000Z"),
    });
    const titles = (
      record.mock.calls as unknown as [{ data: SchemaChangedData }][]
    ).map(([input]) => text(input.data).title);
    expect(titles).toEqual([
      "Schema changed by Sara and 1 other · 2 changes",
      "Schema changed by Sara and 1 other · 2 changes",
    ]);
  });
});

describe("recording never fails the apply it reports", () => {
  it("resolves, and warns once, when the notices service throws", async () => {
    const at = new Date("2026-12-18T05:30:00.000Z");
    // One change applied this hour, by no one: a deploy.
    const adapter = fakeAdapter([appliedRow(null)])
      .adapter as unknown as DrizzleAdapter;
    const record = vi.fn().mockRejectedValue(new Error("notices are down"));
    const notices = {
      record,
      ready: () => Promise.resolve(true),
    } as unknown as NoticesService;
    const warn = vi.fn();
    const logger = { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() };

    await expect(
      recordSchemaChangeNotices({ adapter, logger, notices, at })
    ).resolves.toBe(false);
    // It reached the write, so the failure it survived was the service's.
    expect(record).toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("what a site's catch-up costs", () => {
  /** A site's adapter with a journal that holds nothing: its reads counted. */
  function site(): { select: ReturnType<typeof vi.fn> } {
    const { adapter, journal } = fakeAdapter([]);
    container.registerSingleton("adapter", () => adapter);
    container.registerSingleton("logger", () => ({
      warn: vi.fn(),
      info: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    }));
    return { select: journal };
  }

  it("reads only the stamp at a start on a database that is not production's", async () => {
    stamp.environment = "local";
    const { select } = site();
    await catchUpSchemaChangeNotices("start");
    expect(stamp.reads).toBe(1);
    // Fails against reading the journal before the stamp says production.
    expect(select).not.toHaveBeenCalled();
  });

  it("reads the stamp and one journal query at a start on production's, once per process", async () => {
    const { select } = site();
    await catchUpSchemaChangeNotices("start");
    expect([stamp.reads, select.mock.calls.length]).toEqual([1, 1]);
    // The first version read of a request-path process counts as the start
    // too: whichever comes second costs nothing.
    await catchUpSchemaChangeNotices("start");
    expect([stamp.reads, select.mock.calls.length]).toEqual([1, 1]);
    // A version found moved catches up each time.
    await catchUpSchemaChangeNotices("version-moved");
    await catchUpSchemaChangeNotices("version-moved");
    expect([stamp.reads, select.mock.calls.length]).toEqual([3, 3]);
  });

  it("gives a failed start's turn back, so a later start tries again, never two at once", async () => {
    const { select } = site();
    select.mockRejectedValueOnce(new Error("the journal is unreachable"));
    await catchUpSchemaChangeNotices("start");
    expect(select).toHaveBeenCalledTimes(1);
    // Two starts at once after the failure: one reads, the other waits its
    // turn out.
    await Promise.all([
      catchUpSchemaChangeNotices("start"),
      catchUpSchemaChangeNotices("start"),
    ]);
    expect(select).toHaveBeenCalledTimes(2);
    // Finished this time: its turn is used.
    await catchUpSchemaChangeNotices("start");
    expect(select).toHaveBeenCalledTimes(2);
  });

  it("reads nothing and records nothing in `next build`, whichever path asks", async () => {
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    try {
      const { select } = site();
      await catchUpSchemaChangeNotices("version-moved");
      await catchUpSchemaChangeNotices("start");
      // Not even the stamp: a build's content read is its first version
      // read, which a running site takes for its start.
      expect([stamp.reads, select.mock.calls.length]).toEqual([0, 0]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
