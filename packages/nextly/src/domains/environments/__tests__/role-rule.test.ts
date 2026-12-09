/**
 * The rule that gives a site its role, over every source and every way they
 * combine: `NEXTLY_SITE_ROLE` first (each role, and values that are not one),
 * then the host's signal (Vercel's production, preview and development, and a
 * custom environment named `staging`), then where the database is (on this
 * machine under `next dev` and `next start`, and elsewhere).
 *
 * The last part runs the place rule the CLI uses and this one over the same
 * fixtures, so a database the CLI calls local is one a site calls local or
 * production by its run mode, and a database it calls live is production
 * whatever the run mode: the two can't disagree about one database.
 */
import { describe, expect, it } from "vitest";

import { databasePlace } from "../../../shared/lib/database-place";
import { DATABASE_PLACE_FIXTURES } from "../../../shared/lib/__tests__/database-place-fixtures";
import { hostProjectOf, hostSignalOf } from "../role/host-signals";
import { SITE_ROLES } from "../role/roles";
import { decideRole, type RoleRuleInput } from "../role/rule";

const LOCAL_DB = { url: "file:./data/nextly.db" };
const REMOTE_DB = { url: "postgresql://app:pw@db.example.com:5432/shop" };

function input(
  env: Record<string, string>,
  database: RoleRuleInput["database"] = LOCAL_DB,
  productionStart = false
): RoleRuleInput {
  return { env, database, productionStart };
}

describe("the role rule: NEXTLY_SITE_ROLE", () => {
  it.each(SITE_ROLES)(
    "%s is the role, from config, whatever the host and the database say",
    role => {
      for (const productionStart of [false, true]) {
        for (const database of [LOCAL_DB, REMOTE_DB]) {
          expect(
            decideRole(
              input(
                { NEXTLY_SITE_ROLE: role, VERCEL_ENV: "preview" },
                database,
                productionStart
              )
            )
          ).toEqual({ role, source: "config", because: "NEXTLY_SITE_ROLE" });
        }
      }
    }
  );

  it.each(["prod", "Production", "staging ", "live", "dev"])(
    "%j is no role: named, and the role comes from the next source",
    value => {
      const decided = decideRole(
        input({ NEXTLY_SITE_ROLE: value, VERCEL_ENV: "preview" })
      );
      expect(decided.unknownValue).toBe(value);
      expect(decided).toMatchObject({ role: "preview", source: "host" });

      const local = decideRole(input({ NEXTLY_SITE_ROLE: value }));
      expect(local).toMatchObject({
        role: "local",
        source: "database-location",
        unknownValue: value,
      });
    }
  );

  it("an empty value is not set", () => {
    const decided = decideRole(input({ NEXTLY_SITE_ROLE: "" }));
    expect(decided.unknownValue).toBeUndefined();
    expect(decided).toMatchObject({
      role: "local",
      source: "database-location",
    });
  });
});

describe("the role rule: the host's signal", () => {
  it.each([
    [{ VERCEL_ENV: "production" }, "production", "VERCEL_ENV=production"],
    [{ VERCEL_ENV: "preview" }, "preview", "VERCEL_ENV=preview"],
    [{ VERCEL_ENV: "development" }, "local", "VERCEL_ENV=development"],
    [
      { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "staging" },
      "staging",
      "VERCEL_TARGET_ENV=staging",
    ],
    // Another custom environment is what Vercel calls it: a preview.
    [
      { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "qa" },
      "preview",
      "VERCEL_ENV=preview",
    ],
  ] as const)("%j is %s", (env, role, setting) => {
    // On this machine under next start, and on a remote database, alike: the
    // host decides before the database's place does.
    for (const productionStart of [false, true]) {
      for (const database of [LOCAL_DB, REMOTE_DB]) {
        expect(decideRole(input(env, database, productionStart))).toEqual({
          role,
          source: "host",
          because: setting,
        });
      }
    }
  });

  it("a VERCEL_ENV Vercel never sets is no signal", () => {
    expect(hostSignalOf({ VERCEL_ENV: "canary" })).toBeUndefined();
    expect(
      decideRole(input({ VERCEL_ENV: "canary" }, REMOTE_DB))
    ).toMatchObject({ role: "production", source: "database-location" });
  });

  it("the project identity is the host's project ID, whatever decided the role", () => {
    expect(hostProjectOf({ VERCEL_PROJECT_ID: "prj_abc" })).toEqual({
      host: "vercel",
      id: "prj_abc",
    });
    expect(
      hostProjectOf({ NEXTLY_SITE_ROLE: "staging", VERCEL_PROJECT_ID: "prj_x" })
    ).toEqual({ host: "vercel", id: "prj_x" });
    expect(hostProjectOf({ VERCEL_ENV: "production" })).toBeNull();
    expect(hostProjectOf({ VERCEL_PROJECT_ID: "" })).toBeNull();
  });
});

describe("the role rule: where the database is", () => {
  it("on this machine: local under next dev, production under next start", () => {
    expect(decideRole(input({}, LOCAL_DB, false))).toEqual({
      role: "local",
      source: "database-location",
      because: "the database is on this machine, under next dev",
      place: "local",
    });
    expect(decideRole(input({}, LOCAL_DB, true))).toEqual({
      role: "production",
      source: "database-location",
      because: "the database is on this machine, under next start",
      place: "local",
    });
  });

  it("anywhere else, with nothing set: production, under either run mode", () => {
    for (const productionStart of [false, true]) {
      expect(decideRole(input({}, REMOTE_DB, productionStart))).toEqual({
        role: "production",
        source: "database-location",
        because: "the database is not on this machine",
        place: "live",
      });
    }
  });

  it.each(DATABASE_PLACE_FIXTURES.map(fixture => [fixture.name, fixture]))(
    "%s: the CLI's place rule and the role rule read it alike",
    (_name, fixture) => {
      // The CLI's rule, over the shared fixture: the fixture's own answer.
      expect(databasePlace(fixture)).toBe(fixture.place);
      // The role rule, over the same fixture, under each run mode.
      const underDev = decideRole({
        env: {},
        database: fixture,
        productionStart: false,
      });
      const underStart = decideRole({
        env: {},
        database: fixture,
        productionStart: true,
      });
      expect(underDev.place).toBe(fixture.place);
      expect(underStart.place).toBe(fixture.place);
      expect(underDev.role).toBe(
        fixture.place === "local" ? "local" : "production"
      );
      expect(underStart.role).toBe("production");
    }
  );
});
