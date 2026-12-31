/**
 * A build's record of a page built in code that fails for any reason but
 * Nextly being unavailable.
 *
 * The record runs inside a cached read under Cache Components, and its
 * failure costs the record alone: the page's SEO is still read and the page
 * built. Nextly unavailable fails the build instead. Any other failure is
 * logged once per build process, so a page missing from the build's record
 * can be explained, and never once per page.
 */
import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  /** What the build record fails with, where it fails. */
  recordFails: undefined as unknown,
  warn: vi.fn(),
}));

vi.mock("@nextlyhq/plugin-sdk", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk")>()),
  getCachedNextly: async () => ({}),
}));

vi.mock("../../not-found/report", () => ({
  keptSeoContext: () =>
    ({
      self: { collections: {} },
      logger: { warn: world.warn, error: vi.fn() },
    }) as unknown as PluginContext,
}));

vi.mock("../connections", () => ({
  recordBuiltCodePage: async () => {
    if (world.recordFails !== undefined) throw world.recordFails;
  },
}));

vi.mock("../store", async importOriginal => ({
  ...(await importOriginal<typeof import("../store")>()),
  readCodePage: async () => undefined,
}));

vi.mock("nextly/runtime", () => ({
  cachedReadRegistered: () => true,
  cachedFind: async (reader: () => Promise<unknown>) => reader(),
  contentPageMetadata: async () => ({ title: "Answered" }),
  contentPageStructuredData: async () => "{}",
}));

/** The module as a fresh build process loads it. */
async function freshMetadata() {
  vi.resetModules();
  return import("../metadata");
}

beforeEach(() => {
  world.recordFails = undefined;
  world.warn.mockReset();
  vi.stubEnv("NEXT_PHASE", "phase-production-build");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** The warnings that say a page could not be recorded. */
const recordWarnings = () =>
  world.warn.mock.calls.filter(([message]) =>
    String(message).includes("could not be recorded")
  );

describe("a build record that fails while next build renders", () => {
  it("logs the failure once for the build, and still answers every page", async () => {
    const { seoMetadata, seoStructuredData } = await freshMetadata();
    world.recordFails = new Error("relation does not exist");

    expect((await seoMetadata("/shop/a")).title).toBe("Answered");
    expect((await seoMetadata("/shop/b")).title).toBe("Answered");
    expect(await seoStructuredData("/shop/c")).toBe("{}");

    const warnings = recordWarnings();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.[1]).toMatchObject({
      path: "/shop/a",
      error: world.recordFails,
    });
  });

  it("fails the page, and logs nothing of the record, where Nextly is unavailable", async () => {
    const { seoMetadata } = await freshMetadata();
    world.recordFails = NextlyError.serviceUnavailable({
      logMessage: "The database could not be reached.",
    });

    await expect(seoMetadata("/shop/a")).rejects.toThrow();

    expect(recordWarnings()).toEqual([]);
  });

  it("logs nothing where the record succeeds", async () => {
    const { seoMetadata } = await freshMetadata();

    await seoMetadata("/shop/a");

    expect(world.warn).not.toHaveBeenCalled();
  });
});
