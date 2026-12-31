/**
 * The origin a scaffolded app's `lib/site-url` gives, under the environments
 * the app runs in. The module is loaded fresh for each case, because it reads
 * its environment once, when it is first imported, as the app does.
 *
 * A wrong origin fails nowhere: the pages render while every absolute link
 * (canonicals, Open Graph tags, the sitemap) points at an address nothing
 * answers on.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const siteUrlModule = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../templates/base/src/lib/site-url.ts"
);

/** Every variable the module may read, cleared so the runner's own never leak in. */
const READ = [
  "NEXT_PUBLIC_SITE_URL",
  "NEXT_PUBLIC_APP_URL",
  "PORT",
  "VERCEL",
  "VERCEL_ENV",
  "VERCEL_PROJECT_PRODUCTION_URL",
  "NEXT_PUBLIC_VERCEL_ENV",
  "NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL",
] as const;

async function load(env: Partial<Record<(typeof READ)[number], string>>) {
  for (const key of READ) vi.stubEnv(key, env[key]);
  vi.resetModules();
  return (await import(siteUrlModule)) as {
    SITE_URL: string;
    absoluteUrl(path?: string): string;
  };
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("a scaffolded app's site address", () => {
  it("follows the port the app is served on when nothing is set", async () => {
    const site = await load({ PORT: "3001" });

    expect(site.SITE_URL).toBe("http://localhost:3001");
    expect(site.absoluteUrl("/blog")).toBe("http://localhost:3001/blog");
  });

  it("is Vercel's production address on Vercel when Nextly's are unset", async () => {
    const site = await load({
      VERCEL: "1",
      VERCEL_ENV: "production",
      VERCEL_PROJECT_PRODUCTION_URL: "my-site.vercel.app",
      PORT: "3000",
    });

    expect(site.SITE_URL).toBe("https://my-site.vercel.app");
    expect(site.absoluteUrl("/blog")).toBe("https://my-site.vercel.app/blog");
  });

  // Next.js inlines only NEXT_PUBLIC_ variables into browser code, and Vercel
  // gives the production address that way too.
  it("is Vercel's production address in the browser's copy of the variables", async () => {
    const site = await load({
      NEXT_PUBLIC_VERCEL_ENV: "preview",
      NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL: "my-site.vercel.app",
    });

    expect(site.SITE_URL).toBe("https://my-site.vercel.app");
  });

  // `vercel env pull` and `vercel dev` give a laptop Vercel's variables with
  // VERCEL_ENV=development; links there must stay on the local server.
  it("keeps the local port with Vercel's variables pulled for development", async () => {
    const site = await load({
      VERCEL_ENV: "development",
      VERCEL_PROJECT_PRODUCTION_URL: "my-site.vercel.app",
      PORT: "3001",
    });

    expect(site.SITE_URL).toBe("http://localhost:3001");
  });

  it.each([
    ["NEXT_PUBLIC_SITE_URL", "https://www.example.com"],
    ["NEXT_PUBLIC_APP_URL", "https://app.example.com"],
  ] as const)("is %s when it is set, over Vercel's", async (key, value) => {
    const site = await load({
      [key]: value,
      VERCEL: "1",
      VERCEL_ENV: "production",
      VERCEL_PROJECT_PRODUCTION_URL: "my-site.vercel.app",
    });

    expect(site.SITE_URL).toBe(value);
  });
});
