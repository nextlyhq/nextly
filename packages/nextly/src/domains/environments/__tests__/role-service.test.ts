/**
 * The role service's decision over a database's stamp, with the database
 * stood in by a `nextly_meta` fake:
 *
 * - a first start stamps an unstamped database with its role, the site ID,
 *   the time, the host's project identity and a fingerprint of the storage
 *   location (never the location), and isn't held;
 * - a start whose role differs from the stamp is held and leaves the stamp as
 *   it was; one that agrees is not held;
 * - a `NEXTLY_SITE_ROLE` that is no role is held, stamps nothing, and is
 *   named with the four roles in the start-up log;
 * - both production under another project of the same host is held; under
 *   the same project, or with no project on either side, it is not;
 * - a stamp this release can't read is held and left alone;
 * - a decision that may not stamp (`next build`) writes nothing.
 */
import { describe, expect, it, vi } from "vitest";

import { fakeMeta } from "../../usage-data/__tests__/fake-meta";
import {
  decideSiteRole,
  logSiteRole,
  type SiteRoleInputs,
} from "../role/service";
import { readSiteRecord } from "../stamp/store";
import type { SiteRole } from "../role/roles";
import type { SiteStamp } from "../stamp/shape";

const KEY = "site.stamp";
const SITE_ID = "0123456789abcdef0123456789abcdef";
const LOCATION = "s3|s3|media|https://harbor-media.s3.amazonaws.com/";
const NOW = new Date("2026-12-09T10:00:00.000Z");

function inputs(
  meta: ReturnType<typeof fakeMeta>,
  env: Record<string, string> = {},
  overrides: Partial<SiteRoleInputs> = {}
): SiteRoleInputs {
  return {
    meta,
    env,
    database: { url: "file:./data/nextly.db" },
    productionStart: false,
    mayStamp: () => true,
    stampedBy: "start",
    siteId: async () => SITE_ID,
    storageLocation: () => LOCATION,
    now: () => NOW,
    ...overrides,
  };
}

function stampOf(
  role: SiteRole,
  hostProject: SiteStamp["hostProject"] = null
): SiteStamp {
  return {
    role,
    roleSource: "database-location",
    siteId: SITE_ID,
    stampedAt: "2026-11-01T00:00:00.000Z",
    stampedBy: "start",
    hostProject,
    storageFingerprint: null,
    adoptedFrom: null,
  };
}

function stampedMeta(stamp: SiteStamp) {
  return fakeMeta({ [KEY]: { v: 1, stamp, developmentMark: null } });
}

describe("the role service on an unstamped database", () => {
  it("a first start stamps it with everything the stamp records", async () => {
    const meta = fakeMeta();
    const state = await decideSiteRole(
      inputs(meta, { VERCEL_ENV: "preview", VERCEL_PROJECT_ID: "prj_harbor" })
    );
    expect(state).toMatchObject({
      role: "preview",
      source: "host",
      held: false,
      heldReason: null,
      stampedNow: true,
      hostProject: { host: "vercel", id: "prj_harbor" },
    });
    const found = await readSiteRecord(meta);
    if (found.kind !== "present") throw new Error("no stamp was written");
    expect(found.record.stamp).toEqual({
      role: "preview",
      roleSource: "host",
      siteId: SITE_ID,
      stampedAt: NOW.toISOString(),
      stampedBy: "start",
      hostProject: { host: "vercel", id: "prj_harbor" },
      storageFingerprint: expect.stringMatching(/^sha256:[0-9a-f]{32}$/),
      adoptedFrom: null,
    });
    // A fingerprint, never the place: nothing of the location is stored.
    const row = meta.rows.get(KEY) ?? "";
    expect(row).not.toContain("harbor-media");
    expect(row).not.toContain("amazonaws");
    // The same place gives the same fingerprint; another gives another.
    const again = fakeMeta();
    await decideSiteRole(inputs(again));
    const other = fakeMeta();
    await decideSiteRole(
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
    async (productionStart, role) => {
      const meta = fakeMeta();
      const state = await decideSiteRole(inputs(meta, {}, { productionStart }));
      expect(state).toMatchObject({ role, held: false, stampedNow: true });
      expect(await readSiteRecord(meta)).toMatchObject({
        record: { stamp: { role, roleSource: "database-location" } },
      });
    }
  );

  it("an unknown NEXTLY_SITE_ROLE is held and stamps nothing", async () => {
    const meta = fakeMeta();
    const state = await decideSiteRole(
      inputs(meta, { NEXTLY_SITE_ROLE: "prod" })
    );
    expect(state).toMatchObject({
      role: "local",
      held: true,
      heldReason: {
        kind: "unknown-role-value",
        value: "prod",
        allowed: ["local", "preview", "staging", "production"],
      },
      stamp: null,
      stampedNow: false,
    });
    expect(meta.rows.has(KEY)).toBe(false);
  });

  it("its answer can't be changed by a reader", async () => {
    const state = await decideSiteRole(
      inputs(fakeMeta(), { VERCEL_ENV: "preview", VERCEL_PROJECT_ID: "prj" })
    );
    expect(() => {
      (state as { role: string }).role = "production";
    }).toThrow(TypeError);
    expect(() => {
      (state.stamp as { role: string }).role = "production";
    }).toThrow(TypeError);
    expect(() => {
      (state.hostProject as { id: string }).id = "other";
    }).toThrow(TypeError);
    expect(state.role).toBe("preview");
  });

  it("a decision that may not stamp writes nothing", async () => {
    const meta = fakeMeta();
    const state = await decideSiteRole(
      inputs(meta, {}, { mayStamp: () => false })
    );
    expect(state).toMatchObject({ role: "local", held: false, stamp: null });
    expect(meta.rows.has(KEY)).toBe(false);
  });
});

describe("the role service on a stamped database", () => {
  it.each([
    ["production", false, "local"],
    ["local", true, "production"],
  ] as const)(
    "a %s stamp started with productionStart %s (%s) is held, the stamp unchanged",
    async (stamped, productionStart, role) => {
      const meta = stampedMeta(stampOf(stamped));
      const before = meta.rows.get(KEY);
      const state = await decideSiteRole(inputs(meta, {}, { productionStart }));
      expect(state).toMatchObject({
        role,
        held: true,
        heldReason: { kind: "differs-from-stamp", stamped, role },
        stamp: stampOf(stamped),
        stampedNow: false,
      });
      expect(meta.rows.get(KEY)).toBe(before);
    }
  );

  it("a start that agrees with the stamp is not held", async () => {
    const meta = stampedMeta(stampOf("production"));
    const state = await decideSiteRole(
      inputs(meta, { NEXTLY_SITE_ROLE: "production" })
    );
    expect(state).toMatchObject({
      role: "production",
      source: "config",
      held: false,
      stampedNow: false,
    });
  });

  it("both production under another project of the same host is held", async () => {
    const stamped = stampOf("production", { host: "vercel", id: "prj_live" });
    const env = { VERCEL_ENV: "production" };
    const other = await decideSiteRole(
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
    const same = await decideSiteRole(
      inputs(stampedMeta(stamped), { ...env, VERCEL_PROJECT_ID: "prj_live" })
    );
    expect(same.held).toBe(false);
    const none = await decideSiteRole(inputs(stampedMeta(stamped), env));
    expect(none.held).toBe(false);
  });

  it("a stamp this release can't read is held and left alone", async () => {
    const meta = fakeMeta({ [KEY]: { v: 9 } });
    const before = meta.rows.get(KEY);
    const state = await decideSiteRole(inputs(meta));
    expect(state).toMatchObject({
      held: true,
      heldReason: { kind: "stamp-unreadable" },
    });
    expect(meta.rows.get(KEY)).toBe(before);
  });
});

describe("the start-up log", () => {
  it("names the role and its source, and for an unknown value the value and the four roles", async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    logSiteRole(await decideSiteRole(inputs(fakeMeta())), logger);
    expect(logger.info).toHaveBeenCalledWith(
      "Site role: local, from where the database is (the database is on this machine, under next dev); this start stamped the database with it."
    );
    expect(logger.warn).not.toHaveBeenCalled();

    const held = { info: vi.fn(), warn: vi.fn() };
    logSiteRole(
      await decideSiteRole(inputs(fakeMeta(), { NEXTLY_SITE_ROLE: "prod" })),
      held
    );
    expect(held.warn).toHaveBeenCalledWith(
      'NEXTLY_SITE_ROLE is "prod", which isn\'t a role. The roles are local, preview, staging, production. The site started held.'
    );
  });

  it("names the stamp and this start's role when they differ", async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    logSiteRole(
      await decideSiteRole(inputs(stampedMeta(stampOf("production")))),
      logger
    );
    expect(logger.warn).toHaveBeenCalledWith(
      "This database is stamped production; this start says local. The stamp is unchanged. The site started held."
    );
  });
});
