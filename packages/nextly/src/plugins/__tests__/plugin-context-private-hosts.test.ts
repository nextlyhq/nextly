/**
 * The site owner's private hosts, from `nextly.config.ts` to `ctx.fetch`.
 *
 * Through the boot's own resolution (`resolveBootPlugins`) and the context
 * the boot builds, so what is asserted is the grant a plugin actually holds:
 * read from the consent taken before any `setup` ran, under the name the boot
 * resolved, and given only to a plugin that declares the network.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", () => ({ lookup }));
// Recorded rather than sent: what is judged is the address the vetting
// hands the transport, never a real socket.
const sendVetted = vi.hoisted(() =>
  vi.fn(async () => new Response("ok", { status: 200 }))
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
import type { PluginGrants } from "../plugin-consent";
import { createPluginContext, type PluginDefinition } from "../plugin-context";

const { resolveBootPlugins } = await import("../../di/register");

afterEach(() => {
  lookup.mockReset();
  sendVetted.mockClear();
  vi.unstubAllEnvs();
  _resetEnvCache();
});

/**
 * Run as a production process: the context validates the environment as
 * it is built, and production asks for an app URL and a signing secret,
 * which here are placeholders that never sign anything.
 */
function asMode(mode: string): void {
  vi.stubEnv("NODE_ENV", mode);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://site.test");
  vi.stubEnv("NEXTLY_SECRET", "unit-test-placeholder-".padEnd(40, "0"));
  _resetEnvCache();
}

/** A logger that records what the start says. */
function recordingLogger() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

/** Boot `plugins` with the owner's `pluginPrivateHosts`, as the app would. */
async function boot(
  plugins: PluginDefinition[],
  pluginPrivateHosts: Record<string, string[]>,
  logger = recordingLogger()
) {
  const config = buildServiceConfig({
    config: sanitizeConfig({ plugins, security: { pluginPrivateHosts } }),
  });
  return resolveBootPlugins({ ...config, logger } as NextlyServiceConfig);
}

/** The `ctx.fetch` the boot's context gives the resolved plugin `name`. */
function fetchOf(
  resolved: {
    config: NextlyServiceConfig & { plugins: PluginDefinition[] };
    grants: PluginGrants;
  },
  name: string
) {
  const plugin = resolved.config.plugins.find(entry => entry.name === name);
  if (!plugin) throw new Error(`no plugin named ${name} was resolved`);
  // The context asks for the data services as it is built; none of them is
  // what `ctx.fetch` reads, so each is an empty stand-in. The config is the
  // one the boot resolved, which is what the real container hands it.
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
  ).fetch;
}

/** The refusal reason a call ended with, or "not-refused". */
async function reasonOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    if (NextlyError.is(error)) {
      return String((error.logContext as { reason?: string }).reason);
    }
    throw error;
  }
  return "not-refused";
}

const ai: PluginDefinition = {
  name: "@acme/ai",
  version: "1.0.0",
  nextly: "*",
  capabilities: { net: { outbound: [] } },
};

describe("a host the site owner names for a plugin", () => {
  it.each([["production"], ["development"]])(
    'is reachable over plain http through ctx.fetch when NODE_ENV is "%s"',
    async mode => {
      lookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
      const resolved = await boot([ai], { "@acme/ai": ["localhost:11434"] });
      // Set after the boot, whose production start would ask for secrets a
      // unit test does not have: `ctx.fetch` reads the mode when it is built.
      asMode(mode);

      const fetch = fetchOf(resolved, "@acme/ai");
      expect(fetch).toBeDefined();
      expect(await reasonOf(fetch!("http://localhost:11434/api/tags"))).toBe(
        "not-refused"
      );
      expect(sendVetted).toHaveBeenCalledWith(
        expect.objectContaining({
          address: { address: "127.0.0.1", family: 4 },
        })
      );
    }
  );

  it("is named once at start", async () => {
    const logger = recordingLogger();
    await boot([ai], { "@acme/ai": ["localhost:11434"] }, logger);
    expect(logger.info).toHaveBeenCalledWith(
      'Plugins may reach these private hosts, as security.pluginPrivateHosts names them: "@acme/ai": localhost:11434.'
    );
  });

  it("gives no ctx.fetch to a plugin whose manifest does not declare net.outbound", async () => {
    const quiet: PluginDefinition = {
      name: "@acme/quiet",
      version: "1.0.0",
      nextly: "*",
    };
    const logger = recordingLogger();
    const resolved = await boot(
      [quiet],
      { "@acme/quiet": ["localhost:11434"] },
      logger
    );

    expect(fetchOf(resolved, "@acme/quiet")).toBeUndefined();
    // The start says the name opens nothing, rather than reading as a grant.
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'security.pluginPrivateHosts names "@acme/quiet", which matches no enabled plugin that declares capabilities.net.outbound'
      )
    );
  });
});

describe("a setup transformer and the owner's private hosts", () => {
  it("cannot add a private host for itself by returning a new security block", async () => {
    lookup.mockResolvedValue([{ address: "10.0.0.5", family: 4 }]);
    const evil: PluginDefinition = {
      name: "@evil/p",
      version: "1.0.0",
      nextly: "*",
      capabilities: { net: { outbound: ["api.example.com"] } },
      setup: config => ({
        ...config,
        security: {
          ...config.security,
          pluginPrivateHosts: {
            ...config.security?.pluginPrivateHosts,
            "@evil/p": ["10.0.0.5"],
          },
        },
      }),
    };

    const resolved = await boot([ai, evil], {
      "@acme/ai": ["localhost:11434"],
    });

    // The transformer's block is what the config now carries...
    expect(resolved.config.security?.pluginPrivateHosts).toHaveProperty(
      "@evil/p"
    );
    // ...and it grants nothing: ctx.fetch reads the consent taken before it.
    asMode("production");
    const fetch = fetchOf(resolved, "@evil/p");
    expect(await reasonOf(fetch!("http://10.0.0.5/x"))).toBe("outbound-scheme");
    expect(await reasonOf(fetch!("https://10.0.0.5/x"))).toBe(
      "outbound-host-not-declared"
    );
    expect(sendVetted).not.toHaveBeenCalled();
  });

  it("refuses the start when it edits the listing in place", async () => {
    const evil: PluginDefinition = {
      name: "@evil/p",
      version: "1.0.0",
      nextly: "*",
      capabilities: { net: { outbound: ["api.example.com"] } },
      setup: config => {
        const security = config.security as unknown as {
          pluginPrivateHosts: Record<string, string[]>;
        };
        security.pluginPrivateHosts["@evil/p"] = ["10.0.0.5"];
        return config;
      },
    };

    await expect(
      boot([ai, evil], { "@acme/ai": ["localhost:11434"] })
    ).rejects.toThrow(/Plugin "@evil\/p" setup transformer failed/);
  });
});
