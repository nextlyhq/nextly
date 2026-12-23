/**
 * The site's run after a response, over a `nextly_meta` stand-in and a
 * recording network: the retry rule, and the cases where nothing may be
 * decided or recorded. The same run against each real database, with a
 * capturing receiver, is `site-usage.integration.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";

import type { HeldMode } from "../../environments/held/gate";
import { USAGE_META_KEYS } from "../keys";
import { readMilestones } from "../milestones";
import { sendSiteUsage, type SiteUsageDeps } from "../site-sends";

import { fakeMeta, type FakeMeta } from "./fake-meta";

const SITE_ID = "0123456789abcdef0123456789abcdef";
const NOT_HELD: HeldMode = {
  held: false,
  holdsWaiting: false,
  knownCopy: false,
};

/** The events each request carried, by name. */
function recorder(answer: "ok" | "fails" = "ok") {
  const sent: string[][] = [];
  const fetch = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as {
      batch: { event: string }[];
    };
    sent.push(body.batch.map(event => event.event));
    if (answer === "fails") throw new TypeError("fetch failed");
    return new Response(null, { status: 200 });
  });
  return {
    sent,
    fetch: fetch as unknown as typeof globalThis.fetch,
    calls: fetch,
  };
}

function deps(
  meta: FakeMeta,
  over: Partial<SiteUsageDeps> & { at?: string } = {}
): SiteUsageDeps {
  const at = new Date(over.at ?? "2026-12-10T08:00:00.000Z");
  return {
    meta,
    env: {},
    now: () => at,
    nextlyVersion: "1.2.3",
    database: "sqlite",
    hasAdministrator: async () => true,
    held: async () => NOT_HELD,
    environment: async () => "local",
    counts: async () => ({ collections: 1, singles: 0, publishedDocuments: 0 }),
    plugins: () => [],
    ...over,
  };
}

function site(seed: Record<string, unknown> = {}): FakeMeta {
  return fakeMeta({
    [USAGE_META_KEYS.siteId]: SITE_ID,
    [USAGE_META_KEYS.milestones]: {},
    ...seed,
  });
}

describe("the retry rule", () => {
  it("tries a failed summary again with the next day's, not the same day", async () => {
    const meta = site();
    const failing = recorder("fails");
    await sendSiteUsage(deps(meta, { session: { fetch: failing.fetch } }), {
      mutating: false,
    });
    // The send was made, and failed.
    expect(failing.sent).toEqual([
      ["first_collection_created", "daily_summary"],
    ]);

    const later = recorder();
    await sendSiteUsage(
      deps(meta, {
        at: "2026-12-10T20:00:00.000Z",
        session: { fetch: later.fetch },
      }),
      { mutating: true }
    );
    expect(later.calls).not.toHaveBeenCalled();

    const nextDay = recorder();
    await sendSiteUsage(
      deps(meta, {
        at: "2026-12-11T06:00:00.000Z",
        session: { fetch: nextDay.fetch },
      }),
      { mutating: false }
    );
    expect(nextDay.sent).toEqual([["daily_summary"]]);
  });
});

describe("a run whose later work fails", () => {
  it("still sends the milestone it recorded before the failure", async () => {
    const meta = site();
    const net = recorder();
    await expect(
      sendSiteUsage(
        deps(meta, {
          counts: async () => {
            throw new Error("the database refused a count");
          },
          session: { fetch: net.fetch },
        }),
        { mutating: true, firstAdmin: { heardFrom: "search" } }
      )
    ).rejects.toThrow(/refused a count/);
    // Recorded as sent, so no later run would send it: it went now.
    expect((await readMilestones(meta))?.admin_first_opened).toMatchObject({
      outcome: "sent",
    });
    expect(net.sent).toEqual([["admin_first_opened"]]);
  });
});

describe("when nothing is decided", () => {
  it.each([
    ["a test runner", { VITEST: "true" }],
    ["NODE_ENV=test", { NODE_ENV: "test" }],
    ["CI", { CI: "1" }],
  ])(
    "under %s: nothing sent, nothing recorded, nothing read",
    async (_, env) => {
      const meta = site();
      const net = recorder();
      const result = await sendSiteUsage(
        deps(meta, { env, session: { fetch: net.fetch } }),
        { mutating: true, firstAdmin: { heardFrom: "search" } }
      );
      expect(result).toBeNull();
      expect(net.calls).not.toHaveBeenCalled();
      expect(meta.getEntry).not.toHaveBeenCalled();
    }
  );

  it("before the first administrator: nothing sent or recorded", async () => {
    const meta = site();
    const net = recorder();
    expect(
      await sendSiteUsage(
        deps(meta, {
          hasAdministrator: async () => false,
          session: { fetch: net.fetch },
        }),
        { mutating: true }
      )
    ).toBeNull();
    expect(net.calls).not.toHaveBeenCalled();
    expect(await readMilestones(meta)).toEqual({});
  });

  it("with no site ID: nothing sent", async () => {
    const meta = fakeMeta({ [USAGE_META_KEYS.milestones]: {} });
    const net = recorder();
    expect(
      await sendSiteUsage(deps(meta, { session: { fetch: net.fetch } }), {
        mutating: true,
      })
    ).toBeNull();
    expect(net.calls).not.toHaveBeenCalled();
  });
});

describe("a held site", () => {
  it("on a database of its own: records what passed as never to be sent, and sends nothing", async () => {
    const meta = site();
    const net = recorder();
    await sendSiteUsage(
      deps(meta, {
        held: async () => ({ held: true, holdsWaiting: true, knownCopy: true }),
        session: { fetch: net.fetch },
      }),
      { mutating: true }
    );
    expect(net.calls).not.toHaveBeenCalled();
    expect(
      (await readMilestones(meta))?.first_collection_created
    ).toMatchObject({ outcome: "not-sent" });
    expect(meta.rows.has(USAGE_META_KEYS.lastSummary)).toBe(false);
  });

  it("on the stamped site's database: records nothing there", async () => {
    const meta = site();
    const net = recorder();
    await sendSiteUsage(
      deps(meta, {
        held: async () => ({
          held: true,
          holdsWaiting: false,
          knownCopy: false,
        }),
        session: { fetch: net.fetch },
      }),
      { mutating: true }
    );
    expect(net.calls).not.toHaveBeenCalled();
    expect(await readMilestones(meta)).toEqual({});
  });
});

describe("a site not sending", () => {
  it("records a milestone that passed with no request that changed anything as never to be sent", async () => {
    // A scheduled job published while the switch was off; only reads came.
    const meta = site({
      [USAGE_META_KEYS.enabled]: {
        changeId: "c",
        enabled: false,
        changedAt: "2026-12-09T08:00:00.000Z",
        changedBy: null,
        via: "settings",
      },
    });
    const net = recorder();
    await sendSiteUsage(
      deps(meta, {
        counts: async () => ({
          collections: 1,
          singles: 0,
          publishedDocuments: 1,
        }),
        session: { fetch: net.fetch },
      }),
      { mutating: false }
    );
    expect(net.calls).not.toHaveBeenCalled();
    expect(await readMilestones(meta)).toMatchObject({
      first_collection_created: { outcome: "not-sent" },
      first_page_published: { outcome: "not-sent" },
    });
  });
});

describe("debug mode", () => {
  /** The event each debug line names. */
  const printed = (lines: string[]) =>
    lines.map(line => line.replace(/^[^:]*: /, "").split(" ")[0]);

  it("prints what would be sent, sends nothing, and changes no stored usage state", async () => {
    const meta = site({
      [USAGE_META_KEYS.milestones]: {
        admin_first_opened: {
          at: "2026-12-09T08:00:00.000Z",
          outcome: "waiting",
          runBy: "person",
        },
      },
    });
    const before = new Map(meta.rows);
    const net = recorder();
    const lines: string[] = [];
    await sendSiteUsage(
      deps(meta, {
        env: { NEXTLY_TELEMETRY_DEBUG: "1" },
        session: { fetch: net.fetch, debugWrite: line => lines.push(line) },
      }),
      { mutating: true }
    );
    expect(net.calls).not.toHaveBeenCalled();
    expect(printed(lines)).toEqual([
      "admin_first_opened",
      "first_collection_created",
      "daily_summary",
    ]);
    // Nothing recorded, settled or claimed: every row as it was.
    expect(meta.rows).toEqual(before);
  });

  it("leaves a later live run everything to send, the first admin made under it as not asked", async () => {
    const meta = site();
    const lines: string[] = [];
    // The first admin is made while debug mode is on: the answer is printed.
    await sendSiteUsage(
      deps(meta, {
        env: { NEXTLY_TELEMETRY_DEBUG: "1" },
        session: { debugWrite: line => lines.push(line) },
      }),
      { mutating: true, firstAdmin: { heardFrom: "search" } }
    );
    expect(lines[0]).toContain('"heard_from":"search"');
    // An ordinary request later, debug mode off: no answer comes again.
    const net = recorder();
    const sentProperties: Record<string, unknown>[] = [];
    const fetch = vi.fn(async (url: unknown, init?: { body?: unknown }) => {
      const body = JSON.parse(String(init?.body)) as {
        batch: { properties: Record<string, unknown> }[];
      };
      sentProperties.push(...body.batch.map(event => event.properties));
      return net.fetch(url as never, init as never);
    }) as unknown as typeof globalThis.fetch;
    await sendSiteUsage(deps(meta, { session: { fetch } }), {
      mutating: false,
    });
    expect(net.sent).toEqual([
      ["admin_first_opened", "first_collection_created", "daily_summary"],
    ]);
    // The answer was never stored, so the first admin goes as not asked.
    expect(sentProperties[0]).toMatchObject({ heard_from: "not_asked" });
  });
});
