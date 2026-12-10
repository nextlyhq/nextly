/**
 * What the admin is told of a held site: each reason in a reader's terms with
 * nothing that names a project; who may adopt (a super admin as any
 * environment, an admin as staging or local, nobody for a bad setting); and
 * whom a person who may not is told to ask: up to three active people who
 * may, super admins first, each by name.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { consoleLogger } from "../../../shared/types";

const people = vi.hoisted(() => ({
  superAdmins: [] as string[],
  admins: [] as string[],
  // People holding a custom role that inherits admin: no direct assignment.
  inheritedAdmins: [] as string[],
  users: [] as Array<{ id: string; name: string | null; isActive: unknown }>,
}));

vi.mock("../../auth/api-key-expiry-alerts", () => ({
  superAdmins: async () => people.superAdmins,
  // Who holds a role directly or through a role inheriting it.
  roleHolders: async (_adapter: unknown, roleId: string) =>
    new Set(
      roleId === "role-admin"
        ? [...people.admins, ...people.inheritedAdmins]
        : []
    ),
}));
vi.mock("../../auth/services/role-service", () => ({
  RoleService: class {
    async findRoleIdBySlug(slug: string) {
      return slug === "admin" ? { id: "role-admin" } : null;
    }
  },
}));
vi.mock("../../../services/lib/permissions", () => ({
  isSuperAdmin: async (id: string) => people.superAdmins.includes(id),
  resolveUserRoles: async (id: string) => ({
    roleIds: new Set(
      [...people.admins, ...people.inheritedAdmins].includes(id)
        ? ["role-admin"]
        : []
    ),
    validUntil: undefined,
  }),
}));
vi.mock("../held/waiting", () => ({
  countHeldWaiting: async () => [
    { kind: "email", count: 3 },
    { kind: "webhook-delivery", count: 12 },
  ],
}));

import { heldReasonOf, readHeldAnswer } from "../held/answer";
import type { HeldMode } from "../held/gate";
import type { SiteEnvironmentState } from "../service";

/** The adapter the answer reads people through. */
const adapter = {
  select: async (table: string, options: { where: unknown }) => {
    if (table === "user_roles") {
      return people.admins.map(userId => ({ userId }));
    }
    if (table === "users") {
      const asked = JSON.stringify(options.where);
      return people.users.filter(user => asked.includes(`"${user.id}"`));
    }
    throw new Error(`unexpected table ${table}`);
  },
} as unknown as DrizzleAdapter;

const COPY: HeldMode = { held: true, holdsWaiting: true, knownCopy: true };
const SAME_DATABASE: HeldMode = {
  held: true,
  holdsWaiting: false,
  knownCopy: false,
};

/** A held state of `environment`, held for `heldReason`. */
function state(
  environment: SiteEnvironmentState["environment"],
  heldReason: SiteEnvironmentState["heldReason"]
): SiteEnvironmentState {
  return {
    environment,
    source: "config",
    because: "NEXTLY_ENV",
    stamp: null,
    held: heldReason !== null,
    heldReason,
    hostProject: null,
    defaults: {} as SiteEnvironmentState["defaults"],
    stampedNow: false,
  };
}

const STAGING_COPY = state("staging", {
  kind: "differs-from-stamp",
  stamped: "production",
  environment: "staging",
});
const MOVED_LIVE = state("production", {
  kind: "another-host-project",
  stamped: { host: "vercel", id: "prj_live" },
  current: { host: "vercel", id: "prj_new" },
});

function answer(
  site: SiteEnvironmentState,
  userId: string | null,
  mode: HeldMode = COPY
) {
  return readHeldAnswer({
    adapter,
    logger: consoleLogger,
    state: site,
    mode,
    userId,
  });
}

beforeEach(() => {
  people.superAdmins = ["sara"];
  people.admins = ["ali", "omar"];
  people.inheritedAdmins = [];
  people.users = [
    { id: "sara", name: "Sara Malik", isActive: true },
    { id: "ali", name: "Ali Khan", isActive: 1 },
    { id: "omar", name: "Omar Aziz", isActive: true },
    { id: "noor", name: "Noor Ahmed", isActive: true },
  ];
});

describe("why a site is held, as the admin reads it", () => {
  it("names another project's host and whether it is the same database, never its id", () => {
    expect(heldReasonOf(MOVED_LIVE, SAME_DATABASE)).toEqual({
      kind: "another-host-project",
      host: "vercel",
      sameDatabase: true,
    });
    expect(heldReasonOf(MOVED_LIVE, COPY)).toEqual({
      kind: "another-host-project",
      host: "vercel",
      sameDatabase: false,
    });
  });

  it("is nothing for a site that is not held", () => {
    expect(heldReasonOf(state("production", null), COPY)).toBeNull();
    expect(
      heldReasonOf(STAGING_COPY, {
        held: false,
        holdsWaiting: false,
        knownCopy: false,
      })
    ).toBeNull();
  });
});

describe("who may adopt a held site, and whom to ask", () => {
  it("a super admin may, and is told nobody to ask", async () => {
    expect(await answer(STAGING_COPY, "sara")).toMatchObject({
      held: true,
      environment: "staging",
      reason: {
        kind: "differs-from-stamp",
        stamped: "production",
        environment: "staging",
      },
      waiting: [
        { kind: "email", count: 3 },
        { kind: "webhook-delivery", count: 12 },
      ],
      adopt: { may: true, ask: [] },
    });
  });

  it("an admin may adopt a copy as staging, but not as live", async () => {
    expect((await answer(STAGING_COPY, "ali")).held).toBe(true);
    expect(await answer(STAGING_COPY, "ali")).toMatchObject({
      adopt: { may: true },
    });
    expect(await answer(MOVED_LIVE, "ali")).toMatchObject({
      adopt: { may: false, ask: ["Sara Malik"] },
    });
  });

  it("an editor may not, and is told up to three people, super admins first, each by name", async () => {
    people.superAdmins = ["zed", "sara"];
    people.admins = ["ali", "omar", "bea"];
    people.users.push(
      { id: "zed", name: "Zed Qureshi", isActive: true },
      { id: "bea", name: "Bea Lane", isActive: true }
    );
    expect(await answer(STAGING_COPY, "noor")).toMatchObject({
      adopt: { may: false, ask: ["Sara Malik", "Zed Qureshi", "Ali Khan"] },
    });
  });

  it("names an admin who holds the role through a role inheriting it, as adopting counts them", async () => {
    people.superAdmins = [];
    people.admins = [];
    people.inheritedAdmins = ["omar"];
    expect(await answer(STAGING_COPY, "omar")).toMatchObject({
      adopt: { may: true },
    });
    expect(await answer(STAGING_COPY, "noor")).toMatchObject({
      adopt: { may: false, ask: ["Omar Aziz"] },
    });
  });

  it("leaves out a person who is not active or has no name", async () => {
    people.users = [
      { id: "sara", name: "Sara Malik", isActive: false },
      { id: "ali", name: null, isActive: true },
      { id: "omar", name: "Omar Aziz", isActive: 0 },
    ];
    expect(await answer(STAGING_COPY, "noor")).toMatchObject({
      adopt: { may: false, ask: [] },
    });
  });

  it("a bad NEXTLY_ENV is adopted by nobody: the fix is the deploy", async () => {
    const typo = state("production", {
      kind: "unknown-environment-value",
      value: "prod",
      allowed: ["local", "staging", "production"],
    });
    expect(await answer(typo, "sara")).toMatchObject({
      reason: { kind: "unknown-environment-value", value: "prod" },
      adopt: { may: false, ask: [] },
    });
  });

  it("says how the site was started only where the database's place decided", async () => {
    expect(await answer(STAGING_COPY, "sara")).toMatchObject({ runMode: null });
    const local = {
      ...state("local", {
        kind: "differs-from-stamp",
        stamped: "production",
        environment: "local",
      }),
      source: "database-location" as const,
    };
    // Not a production start here: `next dev`.
    expect(await answer(local, "sara")).toMatchObject({ runMode: "next dev" });
  });

  it("an API key is offered nothing", async () => {
    expect(await answer(STAGING_COPY, null)).toMatchObject({
      adopt: { may: false },
    });
  });

  it("is not held where the site is not", async () => {
    expect(
      await answer(state("production", null), "sara", {
        held: false,
        holdsWaiting: false,
        knownCopy: false,
      })
    ).toEqual({ held: false });
  });
});
