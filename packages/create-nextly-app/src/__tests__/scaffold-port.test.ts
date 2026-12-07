/**
 * The address a new project builds its absolute links from, as its own
 * `lib/site-url` reads the environment: no address in the env files, so in
 * development it is the port the app is served on, and on Vercel the
 * production address Vercel gives the project, until a deployment sets
 * `NEXT_PUBLIC_SITE_URL` or `NEXT_PUBLIC_APP_URL`.
 *
 * The module reads the environment as it loads, so each case loads it fresh.
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

const SITE_URL_MODULE = pathToFileURL(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../templates/base/src/lib/site-url.ts"
  )
).href;

const ADDRESS_VARIABLES = [
  "NEXT_PUBLIC_SITE_URL",
  "NEXT_PUBLIC_APP_URL",
  "NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL",
  "VERCEL_PROJECT_PRODUCTION_URL",
  "VERCEL_ENV",
  "NEXT_PUBLIC_VERCEL_ENV",
  "PORT",
] as const;

/** The module's answers with exactly `env` set among the address variables. */
async function siteUrlWith(
  env: Partial<Record<(typeof ADDRESS_VARIABLES)[number], string>>
) {
  for (const name of ADDRESS_VARIABLES) {
    // Unset, not empty: the module tells a missing variable from a set one.
    vi.stubEnv(name, undefined);
  }
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.resetModules();
  return (await import(/* @vite-ignore */ SITE_URL_MODULE)) as {
    SITE_URL: string;
    absoluteUrl: (path?: string) => string;
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("the address a new project builds its links from", () => {
  it("is the port the app is served on, when nothing sets an address", async () => {
    const { SITE_URL, absoluteUrl } = await siteUrlWith({ PORT: "3001" });
    expect(SITE_URL).toBe("http://localhost:3001");
    expect(absoluteUrl("/blog/hello")).toBe("http://localhost:3001/blog/hello");
  });

  it("is Vercel's production address on Vercel, when Nextly's two are unset", async () => {
    const { SITE_URL } = await siteUrlWith({
      VERCEL_ENV: "production",
      VERCEL_PROJECT_PRODUCTION_URL: "my-site.vercel.app",
    });
    expect(SITE_URL).toBe("https://my-site.vercel.app");
    // What a client bundle sees, through the variable Vercel exposes to it.
    const client = await siteUrlWith({
      NEXT_PUBLIC_VERCEL_ENV: "production",
      NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL: "my-site.vercel.app",
    });
    expect(client.SITE_URL).toBe("https://my-site.vercel.app");
  });

  it("stays the local port when Vercel's variables are pulled for development", async () => {
    const { SITE_URL } = await siteUrlWith({
      PORT: "3001",
      VERCEL_ENV: "development",
      VERCEL_PROJECT_PRODUCTION_URL: "my-site.vercel.app",
    });
    expect(SITE_URL).toBe("http://localhost:3001");
  });

  it("is the address a deployment sets, before Vercel's", async () => {
    const vercel = {
      VERCEL_ENV: "production",
      VERCEL_PROJECT_PRODUCTION_URL: "my-site.vercel.app",
    };
    expect(
      (
        await siteUrlWith({
          ...vercel,
          NEXT_PUBLIC_APP_URL: "https://app.example.com",
        })
      ).SITE_URL
    ).toBe("https://app.example.com");
    expect(
      (
        await siteUrlWith({
          ...vercel,
          NEXT_PUBLIC_APP_URL: "https://app.example.com",
          NEXT_PUBLIC_SITE_URL: "https://www.example.com",
        })
      ).SITE_URL
    ).toBe("https://www.example.com");
  });
});
