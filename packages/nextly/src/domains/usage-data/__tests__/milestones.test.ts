/**
 * The milestones' record: started once, each milestone recorded once by one
 * writer, a waiting one settled once, and a row this release cannot read
 * taken as every milestone passed.
 */
import { describe, expect, it } from "vitest";

import { recordHeadlessFirstAdmin } from "../headless";
import { USAGE_META_KEYS } from "../keys";
import {
  keepMilestoneBaseline,
  milestonesAlreadyPassed,
  milestonesSettled,
  readMilestones,
  recordMilestone,
  settleWaitingMilestone,
} from "../milestones";

import { fakeMeta } from "./fake-meta";

const AT = "2026-12-10T08:00:00.000Z";
const NOW = new Date(AT);

describe("the record's start", () => {
  it("is kept once: a later start does not ask again or change it", async () => {
    const meta = fakeMeta();
    await keepMilestoneBaseline(meta, async () => ["admin_first_opened"], NOW);
    let asked = false;
    await keepMilestoneBaseline(
      meta,
      async () => {
        asked = true;
        return [];
      },
      NOW
    );
    expect(asked).toBe(false);
    expect(await readMilestones(meta)).toEqual({
      admin_first_opened: { at: AT, outcome: "not-sent" },
    });
  });

  it("marks nothing passed on a site with no administrator", async () => {
    expect(
      await milestonesAlreadyPassed(
        async () => false,
        async () => ({ collections: 4, publishedDocuments: 9 })
      )
    ).toEqual([]);
  });

  it("marks what an existing site has done", async () => {
    expect(
      await milestonesAlreadyPassed(
        async () => true,
        async () => ({ collections: 2, publishedDocuments: 0 })
      )
    ).toEqual(["admin_first_opened", "first_collection_created"]);
  });

  it("marks every milestone where an existing site's counts cannot be read", async () => {
    expect(
      await milestonesAlreadyPassed(
        async () => true,
        async () => {
          throw new Error("the registry is not there yet");
        }
      )
    ).toEqual([
      "admin_first_opened",
      "first_collection_created",
      "first_page_published",
    ]);
  });
});

describe("recording a milestone", () => {
  it("records nothing before the record is started", async () => {
    const meta = fakeMeta();
    expect(
      await recordMilestone(meta, "first_collection_created", {
        at: AT,
        outcome: "sent",
      })
    ).toBe(false);
    expect(meta.rows.has(USAGE_META_KEYS.milestones)).toBe(false);
  });

  it("records each once: a second pass is refused and the first mark kept", async () => {
    const meta = fakeMeta({ [USAGE_META_KEYS.milestones]: {} });
    expect(
      await recordMilestone(meta, "first_page_published", {
        at: AT,
        outcome: "not-sent",
      })
    ).toBe(true);
    expect(
      await recordMilestone(meta, "first_page_published", {
        at: "2026-12-11T08:00:00.000Z",
        outcome: "sent",
      })
    ).toBe(false);
    expect((await readMilestones(meta))?.first_page_published).toEqual({
      at: AT,
      outcome: "not-sent",
    });
  });

  it("lets one of several writers of one milestone at once record it", async () => {
    const meta = fakeMeta({ [USAGE_META_KEYS.milestones]: {} });
    const results = await Promise.all(
      [1, 2, 3].map(() =>
        recordMilestone(meta, "first_collection_created", {
          at: AT,
          outcome: "sent",
        })
      )
    );
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("keeps two different milestones recorded at once", async () => {
    const meta = fakeMeta({ [USAGE_META_KEYS.milestones]: {} });
    const results = await Promise.all([
      recordMilestone(meta, "first_collection_created", {
        at: AT,
        outcome: "sent",
      }),
      recordMilestone(meta, "first_page_published", {
        at: AT,
        outcome: "sent",
      }),
    ]);
    expect(results).toEqual([true, true]);
    expect(Object.keys((await readMilestones(meta)) ?? {}).sort()).toEqual([
      "first_collection_created",
      "first_page_published",
    ]);
  });

  it("takes a row it cannot read as every milestone passed, and records nothing over it", async () => {
    const meta = fakeMeta({
      [USAGE_META_KEYS.milestones]: ["not", "a record"],
    });
    expect(
      await recordMilestone(meta, "admin_first_opened", {
        at: AT,
        outcome: "sent",
      })
    ).toBe(false);
    expect(milestonesSettled(await readMilestones(meta))).toBe(true);
  });
});

describe("a first administrator made headless", () => {
  it("waits, with who ran the command, while the switch was stored on", async () => {
    const meta = fakeMeta({ [USAGE_META_KEYS.milestones]: {} });
    await recordHeadlessFirstAdmin(meta, {
      enabled: true,
      env: { AI_AGENT: "codex" },
      now: NOW,
    });
    expect((await readMilestones(meta))?.admin_first_opened).toEqual({
      at: AT,
      outcome: "waiting",
      runBy: "agent",
      agent: "codex",
    });
  });

  it("is never to be sent while the switch was stored off", async () => {
    const meta = fakeMeta({ [USAGE_META_KEYS.milestones]: {} });
    await recordHeadlessFirstAdmin(meta, { enabled: false, env: {}, now: NOW });
    expect((await readMilestones(meta))?.admin_first_opened).toEqual({
      at: AT,
      outcome: "not-sent",
    });
  });

  it.each([
    ["CI", { CI: "true" }],
    ["a test runner", { VITEST: "true" }],
  ])("made under %s: recorded as never to be sent", async (_, env) => {
    const meta = fakeMeta({ [USAGE_META_KEYS.milestones]: {} });
    await recordHeadlessFirstAdmin(meta, { enabled: true, env, now: NOW });
    expect((await readMilestones(meta))?.admin_first_opened).toEqual({
      at: AT,
      outcome: "not-sent",
    });
  });

  it("starts the record as a new site's where none is", async () => {
    const meta = fakeMeta();
    await recordHeadlessFirstAdmin(meta, { enabled: true, env: {}, now: NOW });
    expect(await readMilestones(meta)).toEqual({
      admin_first_opened: { at: AT, outcome: "waiting", runBy: "person" },
    });
  });

  it("is settled once: the second server finds nothing to send", async () => {
    const meta = fakeMeta({ [USAGE_META_KEYS.milestones]: {} });
    await recordHeadlessFirstAdmin(meta, { enabled: true, env: {}, now: NOW });
    const [a, b] = await Promise.all([
      settleWaitingMilestone(meta, "admin_first_opened", "sent"),
      settleWaitingMilestone(meta, "admin_first_opened", "sent"),
    ]);
    expect([a, b].filter(mark => mark !== null)).toHaveLength(1);
    expect((await readMilestones(meta))?.admin_first_opened).toEqual({
      at: AT,
      outcome: "sent",
    });
  });
});
