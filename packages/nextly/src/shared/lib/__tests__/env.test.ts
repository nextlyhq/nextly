// Why: Nextly uses 100% custom auth (email + password, JWT, sessions, API
// keys, RBAC). The runtime env schema must NOT declare OAuth provider
// variables — they were never read by any production code and previously
// misled users into thinking social login was supported. This test locks the
// rule so future edits can't silently re-introduce them.
//
// Approach: rely on Zod's default strip behavior. If a key is declared on the
// schema's inner object, validateEnvObject's output will preserve it; if it
// is not declared, the key is stripped. We also assert error-free parsing of
// the minimum required env so a regression here surfaces clearly.
import { describe, expect, it } from "vitest";

import { environmentProblems, validateEnvObject } from "../env";

const OAUTH_KEYS = [
  "AUTH_GOOGLE_ID",
  "AUTH_GOOGLE_SECRET",
  "AUTH_GITHUB_ID",
  "AUTH_GITHUB_SECRET",
] as const;

describe("env schema OAuth removal", () => {
  it("strips OAuth keys from validateEnvObject output (schema must not declare them)", () => {
    const parsed = validateEnvObject({
      NODE_ENV: "development",
      DB_DIALECT: "sqlite",
      SQLITE_PATH: "./tmp.db",
      AUTH_GOOGLE_ID: "should-be-stripped",
      AUTH_GOOGLE_SECRET: "should-be-stripped",
      AUTH_GITHUB_ID: "should-be-stripped",
      AUTH_GITHUB_SECRET: "should-be-stripped",
    });
    for (const key of OAUTH_KEYS) {
      expect(
        Object.prototype.hasOwnProperty.call(parsed, key),
        `${key} should not be present on the validated env object — Nextly uses 100% custom auth and the schema must not declare OAuth provider keys.`
      ).toBe(false);
    }
  });
});

// A production server refuses a secret it cannot sign with. The example env
// files a new project gets carry an EMPTY NEXTLY_SECRET as their placeholder,
// so a copied example file cannot start a deployment; an earlier placeholder
// was 34 characters long and passed this check.
describe("the production NEXTLY_SECRET check", () => {
  const production = {
    NODE_ENV: "production",
    DB_DIALECT: "sqlite",
    SQLITE_PATH: "./tmp.db",
    NEXT_PUBLIC_APP_URL: "https://example.com",
  };

  it.each([
    ["the empty placeholder of a new project's example env file", ""],
    ["a secret shorter than 32 characters", "short-secret"],
  ])("refuses %s", (_label, secret) => {
    expect(() =>
      validateEnvObject({ ...production, NEXTLY_SECRET: secret })
    ).toThrow(/NEXTLY_SECRET of at least 32 characters/);
  });

  it("accepts a secret of 32 characters", () => {
    // The control: the same environment with a usable secret parses, so the
    // refusals above are about the secret and nothing else.
    expect(() =>
      validateEnvObject({ ...production, NEXTLY_SECRET: "s".repeat(32) })
    ).not.toThrow();
  });
});

// A site works on whatever address it is served on, so production starts
// without a fixed one. Outbound links resolve it per request instead, and
// refuse with the setting to add when the request's address is not the
// site's own (see `get-base-url`).
describe("the production app address", () => {
  const production = {
    NODE_ENV: "production",
    DB_DIALECT: "sqlite",
    SQLITE_PATH: "./tmp.db",
    NEXTLY_SECRET: "s".repeat(32),
  };

  it("is not required to start", () => {
    expect(() => validateEnvObject(production)).not.toThrow();
  });

  it("is still checked as an address when set", () => {
    // The control: the field is still validated, so the case above passes
    // because the requirement went, not because the field stopped being read.
    expect(() =>
      validateEnvObject({ ...production, NEXT_PUBLIC_APP_URL: "not a url" })
    ).toThrow();
  });
});

// What keeps an environment from starting Nextly, by variable name, answered
// without throwing, so the site's Proxy can stand aside where the start
// cannot succeed rather than send a request into a Nextly that never starts.
describe("the variables keeping Nextly from starting", () => {
  it("names the missing database where none is configured", () => {
    // A preview built without a database: PostgreSQL by default, no URL.
    expect(environmentProblems({ NODE_ENV: "development" })).toEqual([
      "DATABASE_URL",
    ]);
  });

  it("names the variable alone, never its value", () => {
    const problems = environmentProblems({
      NODE_ENV: "production",
      DB_DIALECT: "sqlite",
      SQLITE_PATH: "./tmp.db",
      NEXTLY_SECRET: "too-short-a-secret",
    });
    expect(problems).toEqual(["NEXTLY_SECRET"]);
    expect(problems.join(" ")).not.toContain("too-short-a-secret");
  });

  it("names nothing where the environment starts Nextly", () => {
    // The control: the same validation accepts it, so the cases above are
    // refusals of what they name and not of every environment.
    const startable = {
      NODE_ENV: "development",
      DATABASE_URL: "postgres://user:pass@localhost:5432/site",
    };
    expect(environmentProblems(startable)).toEqual([]);
    expect(() => validateEnvObject(startable)).not.toThrow();
  });
});

describe("NEXTLY_ALLOWED_ORIGINS", () => {
  const base = {
    NODE_ENV: "development",
    DB_DIALECT: "sqlite",
    SQLITE_PATH: "./tmp.db",
  };

  it("reads each entry as the origin a browser sends, whatever slash, path or case it is written with", () => {
    const parsed = validateEnvObject({
      ...base,
      NEXTLY_ALLOWED_ORIGINS:
        " https://Admin.example.com/ ,https://site.example/blog,http://localhost:3001",
    });
    expect(parsed.NEXTLY_ALLOWED_ORIGINS_PARSED).toEqual([
      "https://admin.example.com",
      "https://site.example",
      "http://localhost:3001",
    ]);
  });

  it("keeps an entry that is not a URL as written, and drops empty ones", () => {
    const parsed = validateEnvObject({
      ...base,
      NEXTLY_ALLOWED_ORIGINS: "admin.example.com,,",
    });
    expect(parsed.NEXTLY_ALLOWED_ORIGINS_PARSED).toEqual(["admin.example.com"]);
  });
});
