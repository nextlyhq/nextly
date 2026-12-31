/**
 * The environment a deploy gives, read from the process alone, as the site's
 * Proxy and the robots and sitemap helpers read it:
 *
 * - `NEXTLY_ENV` first, then the host's signal (a Vercel preview is staging),
 *   then where the database is and the run mode, as the rule orders them;
 * - and each environment's search default: `noindex` on local, `noindex`
 *   and no sitemap on staging, normal on production.
 *
 * That a started site's environment service answers the same environment is
 * `runtime/__tests__/search-by-environment.integration.test.ts`'s, on a real
 * database.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { deployEnvironment, deploySearchDefault } from "../deploy";

/** A deploy's variables: each named one set, every other one the rule reads unset. */
function deploy(variables: {
  NEXTLY_ENV?: string;
  VERCEL_ENV?: string;
  DATABASE_URL?: string;
  NODE_ENV?: string;
}): void {
  for (const name of [
    "NEXTLY_ENV",
    "VERCEL_ENV",
    "DATABASE_URL",
    "DB_DIALECT",
  ] as const) {
    vi.stubEnv(name, variables[name as keyof typeof variables]);
  }
  vi.stubEnv("NODE_ENV", variables.NODE_ENV ?? "production");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Deploys covering each step of the rule, and the environment each gives. */
const DEPLOYS = [
  {
    name: "NEXTLY_ENV=staging",
    vars: { NEXTLY_ENV: "staging" },
    is: "staging",
  },
  { name: "NEXTLY_ENV=local", vars: { NEXTLY_ENV: "local" }, is: "local" },
  {
    name: "NEXTLY_ENV=production over a preview",
    vars: { NEXTLY_ENV: "production", VERCEL_ENV: "preview" },
    is: "production",
  },
  {
    name: "a Vercel preview deployment",
    vars: { VERCEL_ENV: "preview" },
    is: "staging",
  },
  {
    name: "a Vercel production deployment",
    vars: { VERCEL_ENV: "production" },
    is: "production",
  },
  {
    name: "a database on this machine under next dev",
    vars: { DATABASE_URL: "file:./data/site.db", NODE_ENV: "development" },
    is: "local",
  },
  {
    name: "a database on this machine under next start",
    vars: { DATABASE_URL: "file:./data/site.db" },
    is: "production",
  },
  {
    name: "a database on another machine under next dev",
    vars: {
      DATABASE_URL: "postgres://u:p@db.example.com:5432/site",
      NODE_ENV: "development",
    },
    is: "production",
  },
] as const;

describe("the environment a deploy gives", () => {
  it.each(DEPLOYS)("is $is for $name", ({ vars, is }) => {
    deploy(vars);
    expect(deployEnvironment()).toBe(is);
  });

  it("asks search engines to stay away off production, and serves no sitemap on staging", () => {
    deploy({ NEXTLY_ENV: "local" });
    expect(deploySearchDefault()).toBe("noindex");
    deploy({ NEXTLY_ENV: "staging" });
    expect(deploySearchDefault()).toBe("noindex-no-sitemap");
    deploy({ NEXTLY_ENV: "production" });
    expect(deploySearchDefault()).toBe("normal");
  });
});
