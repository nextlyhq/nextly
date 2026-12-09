/**
 * The environment service's decision over a database's stamp, with the database
 * stood in by a `nextly_meta` fake:
 *
 * - a first start stamps an unstamped database with its environment, the site ID,
 *   the time, the host's project identity and a fingerprint of the storage
 *   location (never the location), and isn't held;
 * - a start whose environment differs from the stamp is held and leaves the stamp as
 *   it was; one that agrees is not held;
 * - a `NEXTLY_ENV` that is no environment is held, stamps nothing, and is
 *   named with the three environments in the start-up log;
 * - both production under another project of the same host is held; under
 *   the same project, or with no project on either side, it is not;
 * - a stamp this release can't read is held and left alone;
 * - a decision that may not stamp (`next build`) writes nothing.
 */
import { describe, expect, it, vi } from "vitest";

import { fakeMeta } from "../../usage-data/__tests__/fake-meta";
import {
  decideSiteEnvironment,
  logSiteEnvironment,
  type SiteEnvironmentInputs,
} from "../service";
import { readSiteRecord } from "../stamp/store";
import type { SiteEnvironment } from "../environments";
import type { SiteStamp } from "../stamp/shape";

const KEY = "site.stamp";
const SITE_ID = "0123456789abcdef0123456789abcdef";
const LOCATION = "s3|s3|media|https://harbor-media.s3.amazonaws.com/";
const NOW = new Date("2026-12-09T10:00:00.000Z");

function inputs(
  meta: ReturnType<typeof fakeMeta>,
  env: Record<string, string> = {},
  overrides: Partial<SiteEnvironmentInputs> = {}
): SiteEnvironmentInputs {
  return {
    meta,
    env,
    database: { url: "file:./data/nextly.db" },
    productionStart: false,
    mayStamp: () => true,
    stampedBy: "start",
    siteId: async () => SITE_ID,
    storageLocation: () => LOCATION,
    databaseFingerprint: async () => "sha256:this-database",
    now: () => NOW,
    ...overrides,
  };
}

function stampOf(
  environment: SiteEnvironment,
  hostProject: SiteStamp["hostProject"] = null
): SiteStamp {
  return {
    environment,
    environmentSource: "database-location",
    siteId: SITE_ID,
    stampedAt: "2026-11-01T00:00:00.000Z",
    stampedBy: "start",
    hostProject,
    storageFingerprint: null,
    databaseFingerprint: "sha256:this-database",
    adoptedFrom: null,
  };
}

function stampedMeta(stamp: SiteStamp) {
  return fakeMeta({ [KEY]: { v: 1, stamp, developmentMark: null } });
}

describe("the environment service on an unstamped database", () => {
  it("a first start stamps it with everything the stamp records", async () => {
    const meta = fakeMeta();
    const state = await decideSiteEnvironment(
      inputs(meta, { VERCEL_ENV: "preview", VERCEL_PROJECT_ID: "prj_harbor" })
    );
    expect(state).toMatchObject({
      environment: "staging",
      source: "host",
      held: false,
      heldReason: null,
      stampedNow: true,
      hostProject: { host: "vercel", id: "prj_harbor" },
    });
    const found = await readSiteRecord(meta);
    if (found.kind !== "present") throw new Error("no stamp was written");
    expect(found.record.stamp).toEqual({
      environment: "staging",
      environmentSource: "host",
      siteId: SITE_ID,
      stampedAt: NOW.toISOString(),
      stampedBy: "start",
      hostProject: { host: "vercel", id: "prj_harbor" },
      storageFingerprint: expect.stringMatching(/^sha256:[0-9a-f]{32}$/),
      databaseFingerprint: "sha256:this-database",
      adoptedFrom: null,
    });
    // A fingerprint, never the place: nothing of the location is stored.
    const row = meta.rows.get(KEY) ?? "";
    expect(row).not.toContain("harbor-media");
    expect(row).not.toContain("amazonaws");
    // The same place gives the same fingerprint; another gives another.
    const again = fakeMeta();
    await decideSiteEnvironment(inputs(again));
    const other = fakeMeta();
    await decideSiteEnvironment(
      inputs(other, {}, { storageLocation: () => `${LOCATION}x` })
    );
    const fingerprint = (m: ReturnType<typeof fakeMeta>) =>
      (JSON.parse(m.rows.get(KEY) ?? "{}") as { stamp: SiteStamp }).stamp
        .storageFingerprint;
    expect(fingerprint(again)).toBe(found.record.stamp?.storageFingerprint);
    expect(fingerprint(other)).not.toBe(fingerprint(again));
  });

  it.each([
    [false, "local"],
    [true, "production"],
  ] as const)(
    "on this machine with nothing set, production start %s stamps %s",
    async (productionStart, environment) => {
      const meta = fakeMeta();
      const state = await decideSiteEnvironment(
        inputs(meta, {}, { productionStart })
      );
      expect(state).toMatchObject({
        environment,
        held: false,
        stampedNow: true,
      });
      expect(await readSiteRecord(meta)).toMatchObject({
        record: {
          stamp: { environment, environmentSource: "database-location" },
        },
      });
    }
  );

  it("an unknown NEXTLY_ENV is held and stamps nothing", async () => {
    const meta = fakeMeta();
    const state = await decideSiteEnvironment(
      inputs(meta, { NEXTLY_ENV: "prod" })
    );
    expect(state).toMatchObject({
      environment: "local",
      held: true,
      heldReason: {
        kind: "unknown-environment-value",
        value: "prod",
        allowed: ["local", "staging", "production"],
      },
      stamp: null,
      stampedNow: false,
    });
    expect(meta.rows.has(KEY)).toBe(false);
  });

  it("its answer can't be changed by a reader", async () => {
    const state = await decideSiteEnvironment(
      inputs(fakeMeta(), { VERCEL_ENV: "preview", VERCEL_PROJECT_ID: "prj" })
    );
    expect(() => {
      (state as { environment: string }).environment = "production";
    }).toThrow(TypeError);
    expect(() => {
      (state.stamp as { environment: string }).environment = "production";
    }).toThrow(TypeError);
    expect(() => {
      (state.hostProject as { id: string }).id = "other";
    }).toThrow(TypeError);
    expect(state.environment).toBe("staging");
  });

  it("a decision that may not stamp writes nothing", async () => {
    const meta = fakeMeta();
    const state = await decideSiteEnvironment(
      inputs(meta, {}, { mayStamp: () => false })
    );
    expect(state).toMatchObject({
      environment: "local",
      held: false,
      stamp: null,
    });
    expect(meta.rows.has(KEY)).toBe(false);
  });
});

describe("the environment service on a stamped database", () => {
  it.each([
    ["production", false, "local"],
    ["local", true, "production"],
  ] as const)(
    "a %s stamp started with productionStart %s (%s) is held, the stamp unchanged",
    async (stamped, productionStart, environment) => {
      const meta = stampedMeta(stampOf(stamped));
      const before = meta.rows.get(KEY);
      const state = await decideSiteEnvironment(
        inputs(meta, {}, { productionStart })
      );
      expect(state).toMatchObject({
        environment,
        held: true,
        heldReason: { kind: "differs-from-stamp", stamped, environment },
        stamp: stampOf(stamped),
        stampedNow: false,
      });
      expect(meta.rows.get(KEY)).toBe(before);
    }
  );

  it("a Vercel preview pointed at a production-stamped database is held as staging, the stamp unchanged", async () => {
    const meta = stampedMeta(stampOf("production"));
    const before = meta.rows.get(KEY);
    const state = await decideSiteEnvironment(
      inputs(meta, { VERCEL_ENV: "preview" }, { productionStart: true })
    );
    expect(state).toMatchObject({
      environment: "staging",
      source: "host",
      held: true,
      heldReason: {
        kind: "differs-from-stamp",
        stamped: "production",
        environment: "staging",
      },
    });
    expect(meta.rows.get(KEY)).toBe(before);
  });

  it("a start that agrees with the stamp is not held", async () => {
    const meta = stampedMeta(stampOf("production"));
    const state = await decideSiteEnvironment(
      inputs(meta, { NEXTLY_ENV: "production" })
    );
    expect(state).toMatchObject({
      environment: "production",
      source: "config",
      held: false,
      stampedNow: false,
    });
  });

  it("both production under another project of the same host is held", async () => {
    const stamped = stampOf("production", { host: "vercel", id: "prj_live" });
    const env = { VERCEL_ENV: "production" };
    const other = await decideSiteEnvironment(
      inputs(stampedMeta(stamped), { ...env, VERCEL_PROJECT_ID: "prj_copy" })
    );
    expect(other).toMatchObject({
      held: true,
      heldReason: {
        kind: "another-host-project",
        stamped: { host: "vercel", id: "prj_live" },
        current: { host: "vercel", id: "prj_copy" },
      },
    });
    // The controls: the same project, and a deploy that names none.
    const same = await decideSiteEnvironment(
      inputs(stampedMeta(stamped), { ...env, VERCEL_PROJECT_ID: "prj_live" })
    );
    expect(same.held).toBe(false);
    const none = await decideSiteEnvironment(inputs(stampedMeta(stamped), env));
    expect(none.held).toBe(false);
  });

  it("a stamp this release can't read is held and left alone", async () => {
    const meta = fakeMeta({ [KEY]: { v: 9 } });
    const before = meta.rows.get(KEY);
    const state = await decideSiteEnvironment(inputs(meta));
    expect(state).toMatchObject({
      held: true,
      heldReason: { kind: "stamp-unreadable" },
    });
    expect(meta.rows.get(KEY)).toBe(before);
  });
});

describe("the start-up log", () => {
  it("names the environment and its source, and for an unknown value the value and the three environments", async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    logSiteEnvironment(await decideSiteEnvironment(inputs(fakeMeta())), logger);
    expect(logger.info).toHaveBeenCalledWith(
      "Site environment: local, from where the database is (the database is on this machine, under next dev); this start stamped the database with it."
    );
    expect(logger.warn).not.toHaveBeenCalled();

    const held = { info: vi.fn(), warn: vi.fn() };
    logSiteEnvironment(
      await decideSiteEnvironment(inputs(fakeMeta(), { NEXTLY_ENV: "prod" })),
      held
    );
    expect(held.warn).toHaveBeenCalledWith(
      'NEXTLY_ENV is "prod", which isn\'t an environment. The environments are local, staging, production. The site started held.'
    );
  });

  it("names the stamp and this start's environment when they differ", async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    logSiteEnvironment(
      await decideSiteEnvironment(inputs(stampedMeta(stampOf("production")))),
      logger
    );
    expect(logger.warn).toHaveBeenCalledWith(
      "This database is stamped production; this start says local. The stamp is unchanged. The site started held."
    );
  });
});
