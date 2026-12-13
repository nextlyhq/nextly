/**
 * `nextlyRobots`: the framework paths kept out on a path boundary and the
 * caller's own rules, in every environment, so a crawler reaches the pages of
 * a site that isn't production and reads their `noindex` (a page robots.txt
 * blocks can't show it); and the sitemap named wherever one is served, so not
 * on staging, decided when the file is asked for rather than when the helper
 * was made (a build made once is served as staging and as production).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { nextlyRobots } from "../robots";

/** The deploy's environment, as `NEXTLY_ENV` or a host's signal says it. */
function environment(variables: { NEXTLY_ENV?: string; VERCEL_ENV?: string }) {
  vi.stubEnv("NEXTLY_ENV", variables.NEXTLY_ENV);
  vi.stubEnv("VERCEL_ENV", variables.VERCEL_ENV);
  vi.stubEnv("DATABASE_URL", undefined);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("nextlyRobots on production", () => {
  beforeEach(() => environment({ NEXTLY_ENV: "production" }));

  it("disallows the /admin and /api roots on a path boundary and advertises the sitemap", async () => {
    const robots = await nextlyRobots({
      sitemap: "https://example.com/sitemap.xml",
    })();
    expect(robots).toEqual({
      rules: {
        userAgent: "*",
        disallow: ["/admin/", "/admin$", "/admin?", "/api/", "/api$", "/api?"],
      },
      sitemap: "https://example.com/sitemap.xml",
    });
  });

  it("does not blanket-exclude a similarly-prefixed content path like /administration", async () => {
    const { rules } = await nextlyRobots()();
    const disallow = rules.disallow as string[];
    // A raw `/admin` prefix would match `/administration`; the boundary forms
    // (`/admin/`, `/admin$`, `/admin?`) do not.
    expect(disallow).not.toContain("/admin");
    expect(disallow.some(rule => "/administration".startsWith(rule))).toBe(
      false
    );
  });

  it("covers the bare root, subtree, and query variants of a framework root", async () => {
    const disallow = (await nextlyRobots()()).rules.disallow as string[];
    // Subtree, exact-root ($), and query-bearing root (?) are all pinned.
    expect(disallow).toContain("/admin/");
    expect(disallow).toContain("/admin$");
    expect(disallow).toContain("/admin?");
  });

  it("merges and dedupes extra disallow paths and keeps the defaults", async () => {
    const robots = await nextlyRobots({ disallow: ["/api/", "/drafts"] })();
    expect(robots.rules).toEqual({
      userAgent: "*",
      disallow: [
        "/admin/",
        "/admin$",
        "/admin?",
        "/api/",
        "/api$",
        "/api?",
        "/drafts",
      ],
    });
  });

  it("passes through userAgent, allow, and host", async () => {
    const robots = await nextlyRobots({
      userAgent: "Googlebot",
      allow: ["/api/public"],
      host: "https://example.com",
    })();
    expect(robots.rules).toMatchObject({
      userAgent: "Googlebot",
      allow: ["/api/public"],
    });
    expect(robots.host).toBe("https://example.com");
  });

  it("omits the sitemap key when none is given", async () => {
    const robots = await nextlyRobots()();
    expect(robots).not.toHaveProperty("sitemap");
  });
});

/** Options a site gives, which off production are not what crawlers read. */
const SITE_OPTIONS = {
  sitemap: "https://example.com/sitemap.xml",
  userAgent: "Googlebot",
  allow: ["/api/public"],
  disallow: ["/drafts"],
  host: "https://example.com",
};

/** The robots file `SITE_OPTIONS` build on production. */
const LISTED = {
  rules: {
    userAgent: "Googlebot",
    allow: ["/api/public"],
    disallow: [
      "/admin/",
      "/admin$",
      "/admin?",
      "/api/",
      "/api$",
      "/api?",
      "/drafts",
    ],
  },
  sitemap: "https://example.com/sitemap.xml",
  host: "https://example.com",
};

describe.each([
  { name: "staging", variables: { NEXTLY_ENV: "staging" } },
  { name: "a Vercel preview", variables: { VERCEL_ENV: "preview" } },
])("nextlyRobots on $name", ({ variables }) => {
  it("keeps the site's rules, so crawlers reach its pages and read their noindex, and names no sitemap", async () => {
    environment(variables);

    const robots = await nextlyRobots(SITE_OPTIONS)();

    expect(robots).toEqual({ rules: LISTED.rules, host: LISTED.host });
    expect(LISTED.rules.disallow).not.toContain("/");
  });
});

describe("nextlyRobots on local", () => {
  it("keeps the site's rules and names its sitemap, which a local site serves", async () => {
    environment({ NEXTLY_ENV: "local" });

    expect(await nextlyRobots(SITE_OPTIONS)()).toEqual(LISTED);
  });
});

describe("nextlyRobots's environment", () => {
  it("is the server's when the file is asked for, not the one it was made under", async () => {
    environment({ NEXTLY_ENV: "production" });
    const robots = nextlyRobots(SITE_OPTIONS);

    environment({ NEXTLY_ENV: "staging" });
    expect(await robots()).not.toHaveProperty("sitemap");

    environment({ NEXTLY_ENV: "production" });
    expect(await robots()).toEqual(LISTED);
  });
});
