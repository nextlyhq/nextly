/**
 * The rule that gives a site its environment, over every source and every way
 * they combine: `NEXTLY_ENV` first (each environment, and values that are not
 * one, `preview` among them), then the host's signal (Vercel's production,
 * preview and development deployments, a preview and every custom environment
 * being staging), then where the database is (on this machine under `next dev`
 * and `next start`, and elsewhere).
 *
 * The last part runs the place rule the CLI uses and this one over the same
 * fixtures, so a database the CLI calls local is one a site calls local or
 * production by its run mode, and a database it calls live is production
 * whatever the run mode: the two can't disagree about one database.
 */
import { describe, expect, it } from "vitest";

import { databasePlace } from "../../../shared/lib/database-place";
import { DATABASE_PLACE_FIXTURES } from "../../../shared/lib/__tests__/database-place-fixtures";
import { SITE_ENVIRONMENTS } from "../environments";
import { hostProjectOf, hostSignalOf } from "../host-signals";
import { decideEnvironment, type EnvironmentRuleInput } from "../rule";

const LOCAL_DB = { url: "file:./data/nextly.db" };
const REMOTE_DB = { url: "postgresql://app:pw@db.example.com:5432/shop" };

function input(
  env: Record<string, string>,
  database: EnvironmentRuleInput["database"] = LOCAL_DB,
  productionStart = false
): EnvironmentRuleInput {
  return { env, database, productionStart };
}

describe("the environment rule: NEXTLY_ENV", () => {
  it("the three environments, and nothing else", () => {
    expect(SITE_ENVIRONMENTS).toEqual(["local", "staging", "production"]);
  });

  it.each(SITE_ENVIRONMENTS)(
    "%s is the environment, from config, whatever the host and the database say",
    environment => {
      for (const productionStart of [false, true]) {
        for (const database of [LOCAL_DB, REMOTE_DB]) {
          for (const VERCEL_ENV of ["production", "preview", "development"]) {
            expect(
              decideEnvironment(
                input(
                  { NEXTLY_ENV: environment, VERCEL_ENV },
                  database,
                  productionStart
                )
              )
            ).toEqual({ environment, source: "config", because: "NEXTLY_ENV" });
          }
        }
      }
    }
  );

  it.each(["preview", "prod", "Production", "staging ", "live", "dev"])(
    "%j is no environment: named, and the environment comes from the next source",
    value => {
      const decided = decideEnvironment(
        input({ NEXTLY_ENV: value, VERCEL_ENV: "preview" })
      );
      expect(decided).toMatchObject({
        environment: "staging",
        source: "host",
        unknownValue: value,
      });

      const local = decideEnvironment(input({ NEXTLY_ENV: value }));
      expect(local).toMatchObject({
        environment: "local",
        source: "database-location",
        unknownValue: value,
      });
    }
  );

  it("an empty value is not set", () => {
    const decided = decideEnvironment(input({ NEXTLY_ENV: "" }));
    expect(decided.unknownValue).toBeUndefined();
    expect(decided).toMatchObject({
      environment: "local",
      source: "database-location",
    });
  });
});

describe("the environment rule: the host's signal", () => {
  it.each([
    [{ VERCEL_ENV: "production" }, "production"],
    // A preview is staging: a site has no preview environment of its own.
    [{ VERCEL_ENV: "preview" }, "staging"],
    [{ VERCEL_ENV: "development" }, "local"],
    // A custom environment is what Vercel calls it, a preview: staging, by
    // any name.
    [{ VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "staging" }, "staging"],
    [{ VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "qa" }, "staging"],
  ] as const)("%j is %s", (env, environment) => {
    // On this machine under next start, and on a remote database, alike: the
    // host decides before the database's place does.
    for (const productionStart of [false, true]) {
      for (const database of [LOCAL_DB, REMOTE_DB]) {
        expect(
          decideEnvironment(input(env, database, productionStart))
        ).toEqual({
          environment,
          source: "host",
          because: `VERCEL_ENV=${env.VERCEL_ENV}`,
        });
      }
    }
  });

  it("a VERCEL_ENV Vercel never sets is no signal", () => {
    expect(hostSignalOf({ VERCEL_ENV: "canary" })).toBeUndefined();
    expect(
      decideEnvironment(input({ VERCEL_ENV: "canary" }, REMOTE_DB))
    ).toMatchObject({
      environment: "production",
      source: "database-location",
    });
  });

  it("the project identity is the host's project ID, whatever decided the environment", () => {
    expect(hostProjectOf({ VERCEL_PROJECT_ID: "prj_abc" })).toEqual({
      host: "vercel",
      id: "prj_abc",
    });
    expect(
      hostProjectOf({ NEXTLY_ENV: "staging", VERCEL_PROJECT_ID: "prj_x" })
    ).toEqual({ host: "vercel", id: "prj_x" });
    expect(hostProjectOf({ VERCEL_ENV: "production" })).toBeNull();
    expect(hostProjectOf({ VERCEL_PROJECT_ID: "" })).toBeNull();
  });
});

describe("the environment rule: where the database is", () => {
  it("on this machine: local under next dev, production under next start", () => {
    expect(decideEnvironment(input({}, LOCAL_DB, false))).toEqual({
      environment: "local",
      source: "database-location",
      because: "the database is on this machine, under next dev",
      place: "local",
    });
    expect(decideEnvironment(input({}, LOCAL_DB, true))).toEqual({
      environment: "production",
      source: "database-location",
      because: "the database is on this machine, under next start",
      place: "local",
    });
  });

  it("anywhere else, with nothing set: production, under either run mode", () => {
    for (const productionStart of [false, true]) {
      expect(decideEnvironment(input({}, REMOTE_DB, productionStart))).toEqual({
        environment: "production",
        source: "database-location",
        because: "the database is not on this machine",
        place: "live",
      });
    }
  });

  it.each(DATABASE_PLACE_FIXTURES.map(fixture => [fixture.name, fixture]))(
    "%s: the CLI's place rule and the environment rule read it alike",
    (_name, fixture) => {
      // The CLI's rule, over the shared fixture: the fixture's own answer.
      expect(databasePlace(fixture)).toBe(fixture.place);
      // The environment rule, over the same fixture, under each run mode.
      const underDev = decideEnvironment({
        env: {},
        database: fixture,
        productionStart: false,
      });
      const underStart = decideEnvironment({
        env: {},
        database: fixture,
        productionStart: true,
      });
      expect(underDev.place).toBe(fixture.place);
      expect(underStart.place).toBe(fixture.place);
      expect(underDev.environment).toBe(
        fixture.place === "local" ? "local" : "production"
      );
      expect(underStart.environment).toBe("production");
    }
  );
});
