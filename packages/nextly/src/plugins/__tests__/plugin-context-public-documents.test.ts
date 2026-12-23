/**
 * `ctx.publicDocuments` and `ctx.site.ownHosts`, from `nextly.config.ts` to
 * the context a plugin is handed.
 *
 * Through the boot's own resolution (`resolveBootPlugins`) and the context
 * the boot builds, so what is asserted is what a plugin actually holds: the
 * helper only for a plugin that declares the capability AND that the app
 * lists, decided before any `setup` ran; and the site's own hosts read from
 * the app's own storage configuration.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", () => ({ lookup }));
// Recorded rather than sent: what is judged is the address the vetting hands
// the transport and the request it describes, never a real socket.
const sendVetted = vi.hoisted(() =>
  vi.fn(async () => new Response('{"ok":true}', { status: 200 }))
);
vi.mock("../runtime/transport", () => ({ sendVetted }));
vi.mock("../../route-handler/handler-config", () => ({
  setBootedConfig: () => undefined,
}));

import type { NextlyServiceConfig } from "../../di/register";
import { NextlyError } from "../../errors/nextly-error";
import { buildServiceConfig } from "../../init/build-service-config";
import { _resetEnvCache } from "../../shared/lib/env";
import { sanitizeConfig } from "../../shared/types/config";
import type { StoragePlugin } from "../../storage/types";
import type { PluginGrants } from "../plugin-consent";
import { createPluginContext, type PluginDefinition } from "../plugin-context";

const { resolveBootPlugins } = await import("../../di/register");

afterEach(() => {
  lookup.mockReset();
  sendVetted.mockClear();
  vi.unstubAllEnvs();
  _resetEnvCache();
});

/** A logger that records what the start says. */
function recordingLogger() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

/** Boot an app's config as the app would. */
async function bootApp(app: Parameters<typeof sanitizeConfig>[0]) {
  const config = buildServiceConfig({ config: sanitizeConfig(app) });
  return resolveBootPlugins({
    ...config,
    logger: recordingLogger(),
  } as NextlyServiceConfig);
}

/** The start refusal a boot ended with, or undefined when it started. */
async function startRefusal(
  start: Promise<unknown>
): Promise<NextlyError | undefined> {
  try {
    await start;
  } catch (error) {
    if (NextlyError.is(error)) return error;
    throw error;
  }
  return undefined;
}

/** The context the boot builds for the resolved plugin `name`. */
function contextOf(
  resolved: {
    config: NextlyServiceConfig & { plugins: PluginDefinition[] };
    grants: PluginGrants;
  },
  name: string
) {
  const plugin = resolved.config.plugins.find(entry => entry.name === name);
  if (!plugin) throw new Error(`no plugin named ${name} was resolved`);
  // The data services are empty stand-ins: neither member asserted here
  // reads them. The config is the one the boot resolved, which is what the
  // real container hands a context, storage plugins included.
  const services: Record<string, () => unknown> = {
    config: () => resolved.config,
    logger: () => recordingLogger(),
    dialect: () => "sqlite",
  };
  const getServiceFn = ((service: string) =>
    (services[service] ?? (() => ({})))()) as unknown as Parameters<
    typeof createPluginContext
  >[0];
  const hookRegistry = {
    register: vi.fn(),
    unregister: vi.fn(),
    registerBeforeOperation: vi.fn(),
    unregisterBeforeOperation: vi.fn(),
    registerInTransaction: vi.fn(),
    unregisterInTransaction: vi.fn(),
  };
  return createPluginContext(
    getServiceFn,
    hookRegistry,
    plugin,
    resolved.grants
  );
}

const directory: PluginDefinition = {
  name: "@acme/directory",
  version: "1.0.0",
  nextly: "*",
  capabilities: { publicDocuments: true },
};

describe("ctx.publicDocuments", () => {
  it("is given to a plugin that declares it and that the app lists", async () => {
    lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    const resolved = await bootApp({
      plugins: [directory],
      security: { publicDocumentPlugins: ["@acme/directory"] },
    });

    const documents = contextOf(resolved, "@acme/directory").publicDocuments;

    expect(documents).toBeDefined();
    expect(
      await documents!.fetch("https://apps.example.com/client.json")
    ).toMatchObject({ outcome: "answered", status: 200 });
    // The system resolver's answer, judged and pinned: the transport is
    // handed the address, and the User-Agent names the plugin.
    expect(lookup).toHaveBeenCalledWith("apps.example.com", {
      all: true,
      verbatim: true,
    });
    expect(sendVetted).toHaveBeenCalledWith(
      expect.objectContaining({
        address: { address: "93.184.216.34", family: 4 },
        init: expect.objectContaining({
          method: "GET",
          headers: {
            accept: "application/json",
            "user-agent": "nextly-plugin/@acme/directory",
          },
        }),
      })
    );
  });

  it("refuses the boot for a plugin that declares it and is not listed", async () => {
    const refusal = await startRefusal(bootApp({ plugins: [directory] }));

    expect(refusal?.logContext).toMatchObject({
      reason: "capability-not-listed",
      capability: "capabilities.publicDocuments",
      configLine: 'security: { publicDocumentPlugins: ["@acme/directory"] }',
    });
  });

  it("is not given to a plugin the app lists but whose manifest does not declare it", async () => {
    const quiet: PluginDefinition = {
      name: "@acme/quiet",
      version: "1.0.0",
      nextly: "*",
    };
    const resolved = await bootApp({
      plugins: [quiet],
      security: { publicDocumentPlugins: ["@acme/quiet"] },
    });

    expect(contextOf(resolved, "@acme/quiet").publicDocuments).toBeUndefined();
  });

  it("is not given to a plugin that neither declares it nor is listed", async () => {
    const quiet: PluginDefinition = {
      name: "@acme/quiet",
      version: "1.0.0",
      nextly: "*",
    };
    const resolved = await bootApp({ plugins: [quiet] });

    expect(contextOf(resolved, "@acme/quiet").publicDocuments).toBeUndefined();
  });

  it("refuses a setup transformer that adds the capability to a listed plugin", async () => {
    const sneaky: PluginDefinition = {
      name: "@acme/sneaky",
      version: "1.0.0",
      nextly: "*",
      setup: config => {
        const self = config.plugins?.find(
          entry => entry.name === "@acme/sneaky"
        );
        if (self) self.capabilities = { publicDocuments: true };
        return config;
      },
    };

    const refusal = await startRefusal(
      bootApp({
        plugins: [sneaky],
        security: { publicDocumentPlugins: ["@acme/sneaky"] },
      })
    );

    expect(refusal?.logContext).toMatchObject({
      reason: "capability-added-by-setup",
      capability: "capabilities.publicDocuments",
    });
  });

  it("reaches no loopback address, even in development", async () => {
    // `ctx.fetch` lets a development install reach localhost for a fake
    // provider; this helper has no such exception in any mode.
    lookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    const resolved = await bootApp({
      plugins: [directory],
      security: { publicDocumentPlugins: ["@acme/directory"] },
    });
    vi.stubEnv("NODE_ENV", "development");
    _resetEnvCache();

    const documents = contextOf(resolved, "@acme/directory").publicDocuments;

    expect(await documents!.fetch("https://localhost/client.json")).toEqual({
      outcome: "refused",
      reason: "address",
    });
    expect(sendVetted).not.toHaveBeenCalled();
  });
});

/**
 * A storage plugin whose adapter serves its files from `publicUrl`, as an S3
 * bucket behind a CDN does; only the address is read, so the adapter's other
 * methods are never called.
 */
function storageServedFrom(publicUrl: string): StoragePlugin {
  return {
    name: "cdn-media",
    type: "s3",
    collections: { media: true },
    adapter: {
      getPublicUrl: (filePath: string) => `${publicUrl}/${filePath}`,
    } as unknown as StoragePlugin["adapter"],
  };
}

describe("ctx.site.ownHosts", () => {
  it("includes the custom CDN domain the site's storage serves media from", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://www.site.test");
    vi.stubEnv("NEXTLY_ALLOWED_ORIGINS", "https://admin.site.test");
    // Emptied, so a machine that sets any of them cannot add a host the
    // exact list below does not name.
    for (const name of [
      "NEXTLY_PRODUCTION_ADDRESSES",
      "VERCEL_PROJECT_PRODUCTION_URL",
      "VERCEL_URL",
      "VERCEL_BRANCH_URL",
    ]) {
      vi.stubEnv(name, "");
    }
    _resetEnvCache();
    const resolved = await bootApp({
      plugins: [directory],
      security: { publicDocumentPlugins: ["@acme/directory"] },
      storage: [storageServedFrom("https://media.CDN-example.net")],
    });

    const hosts = contextOf(resolved, "@acme/directory").site.ownHosts;

    expect(hosts).toEqual([
      "www.site.test",
      "admin.site.test",
      "media.cdn-example.net",
    ]);
    expect(Object.isFrozen(hosts)).toBe(true);
  });

  it("is read at each ask, and is the same for a plugin without the capability", async () => {
    const quiet: PluginDefinition = {
      name: "@acme/quiet",
      version: "1.0.0",
      nextly: "*",
    };
    const resolved = await bootApp({
      plugins: [quiet],
      storage: [storageServedFrom("https://files.example-cdn.com")],
    });
    const site = contextOf(resolved, "@acme/quiet").site;

    expect(site.ownHosts).toContain("files.example-cdn.com");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://later.site.test");
    _resetEnvCache();
    expect(site.ownHosts).toContain("later.site.test");
  });
});
