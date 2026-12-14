/**
 * Reading a plugin from the package registry before anything is installed:
 * which address is asked, how each answer is read, and which version would be
 * installed. The registry is a stand-in fetch; nothing reaches the network.
 */
import { describe, expect, it } from "vitest";

import { FIXTURE_REGISTRY } from "../__tests__/fixtures/plugins/registry";

import {
  NPM_REGISTRY,
  newestInRange,
  pluginRegistry,
  publisherOf,
  registryPackageOf,
  versionToInstall,
  type RegistryFetch,
} from "./registry-read";

/** A fetch that answers `status` with `body`, recording each address asked. */
function answering(status: number, body: unknown = {}) {
  const asked: string[] = [];
  const fetch: RegistryFetch = async url => {
    asked.push(url);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    };
  };
  return { asked, fetch };
}

describe("pluginRegistry", () => {
  it("asks npm's registry for a scoped package by its escaped name, unless the environment names another", async () => {
    const npm = answering(200, FIXTURE_REGISTRY["@acme/p"]);
    await pluginRegistry({ env: {}, fetch: npm.fetch }).read("@acme/p");
    expect(npm.asked).toEqual([`${NPM_REGISTRY}@acme%2fp`]);

    const own = answering(200, FIXTURE_REGISTRY["@acme/p"]);
    await pluginRegistry({
      env: { npm_config_registry: "http://127.0.0.1:4873" },
      fetch: own.fetch,
    }).read("@acme/p");
    expect(own.asked).toEqual(["http://127.0.0.1:4873/@acme%2fp"]);
  });

  it("reads a 404 as no such package, and any other failure as unreachable", async () => {
    const read = (fetch: RegistryFetch) =>
      pluginRegistry({ env: {}, fetch }).read("@acme/p");
    expect(await read(answering(404).fetch)).toEqual({ kind: "missing" });
    expect(await read(answering(503).fetch)).toEqual({
      kind: "unreachable",
      reason: "it answered with status 503",
    });
    expect(
      await read(async () => {
        throw new TypeError("fetch failed");
      })
    ).toEqual({ kind: "unreachable", reason: "fetch failed" });
  });

  it("reads downloads from npm's registry only", async () => {
    const npm = answering(200, { downloads: 42 });
    expect(
      await pluginRegistry({ env: {}, fetch: npm.fetch }).weeklyDownloads(
        "nextly-plugin-seo"
      )
    ).toBe(42);
    const own = answering(200, { downloads: 42 });
    expect(
      await pluginRegistry({
        env: { npm_config_registry: "http://127.0.0.1:4873/" },
        fetch: own.fetch,
      }).weeklyDownloads("nextly-plugin-seo")
    ).toBeUndefined();
    expect(own.asked).toEqual([]);
  });
});

describe("versionToInstall", () => {
  const two = registryPackageOf(FIXTURE_REGISTRY["@acme/two-versions"]);

  it("takes the latest tag when nothing is asked for", () => {
    expect(versionToInstall(two, undefined, undefined)).toBe("2.0.0");
  });

  it("takes the version, tag or newest in the range asked for", () => {
    expect(versionToInstall(two, "1.0.0", undefined)).toBe("1.0.0");
    expect(versionToInstall(two, "latest", undefined)).toBe("2.0.0");
    expect(versionToInstall(two, "^1", undefined)).toBe("1.0.0");
  });

  it("takes the pinned version when nothing is asked for, and nothing when it is not published", () => {
    expect(versionToInstall(two, undefined, "1.0.0")).toBe("1.0.0");
    expect(versionToInstall(two, undefined, "3.0.0")).toBeUndefined();
    expect(versionToInstall(two, "4.0.0", undefined)).toBeUndefined();
  });
});

describe("what else the registry says of a package", () => {
  it("names the newest version in a range, the publisher and the first publish", () => {
    const two = registryPackageOf(FIXTURE_REGISTRY["@acme/two-versions"]);
    expect(newestInRange(two, ">=1.0.0")).toBe("2.0.0");
    expect(newestInRange(two, ">=5.0.0")).toBeUndefined();
    const lookAlike = registryPackageOf(FIXTURE_REGISTRY["nextly-plugin-seo"]);
    expect(publisherOf(lookAlike, "1.0.0")).toBe("someone-else");
    expect(lookAlike.created).toBe("2026-11-02T08:00:00.000Z");
  });
});
