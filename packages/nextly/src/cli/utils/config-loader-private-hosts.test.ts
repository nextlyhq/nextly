/**
 * A CLI-loaded config refuses a bad `security.pluginPrivateHosts` entry with
 * the same refusal the boot gives, since both read it through
 * `pluginConsentFromConfig`.
 *
 * The bundler is stubbed, as in `config-loader-consent.test.ts`: everything
 * under test runs after it.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearFieldTypes } from "../../domains/schema/field-types/field-type-registry";
import { NextlyError } from "../../errors/nextly-error";
import { buildServiceConfig } from "../../init/build-service-config";
import type { PluginDefinition } from "../../plugins/plugin-context";
import { sanitizeConfig } from "../../shared/types/config";

import { clearConfigCache, loadConfig } from "./config-loader";

const bundleAndRequire = vi.hoisted(() => vi.fn());
vi.mock("./config-bundler", () => ({ bundleAndRequire }));

vi.mock("node:fs", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, existsSync: vi.fn(actual.existsSync) };
});

const CONFIG_PATH = resolve("/virtual/nextly.config.ts");

const ai: PluginDefinition = {
  name: "@acme/ai",
  version: "1.0.0",
  nextly: "*",
  capabilities: { net: { outbound: [] } },
};

/** What a call threw, or undefined when it did not. */
async function thrown(work: () => unknown): Promise<unknown> {
  try {
    await work();
  } catch (error) {
    return error;
  }
  return undefined;
}

beforeEach(() => {
  vi.mocked(existsSync).mockImplementation(path => path === CONFIG_PATH);
  clearConfigCache();
  clearFieldTypes();
});

afterEach(() => {
  vi.restoreAllMocks();
  bundleAndRequire.mockReset();
  clearConfigCache();
  clearFieldTypes();
});

describe("a CLI-loaded config with security.pluginPrivateHosts", () => {
  it.each([["169.254.169.254"], ["*.lan"], ["[fd20:ce::254]"]])(
    "refuses the entry %s as the boot does",
    async entry => {
      const app = {
        plugins: [ai],
        security: { pluginPrivateHosts: { "@acme/ai": [entry] } },
      };
      bundleAndRequire.mockResolvedValue({
        mod: { default: app },
        dependencies: [],
      });

      const cli = await thrown(() =>
        loadConfig({ configPath: CONFIG_PATH, cwd: "/virtual" })
      );
      const boot = await thrown(() =>
        buildServiceConfig({ config: sanitizeConfig(app) })
      );

      expect(boot).toBeInstanceOf(NextlyError);
      expect(cli).toBeInstanceOf(NextlyError);
      expect((cli as NextlyError).logContext).toMatchObject({
        reason: "invalid-private-host",
        path: ["@acme/ai", "0"],
      });
      expect((cli as NextlyError).logMessage).toBe(
        (boot as NextlyError).logMessage
      );
    }
  );

  it("loads an accepted entry into the consent it returns (the control)", async () => {
    bundleAndRequire.mockResolvedValue({
      mod: {
        default: {
          plugins: [ai],
          security: { pluginPrivateHosts: { "@acme/ai": ["localhost:11434"] } },
        },
      },
      dependencies: [],
    });
    const loaded = await loadConfig({
      configPath: CONFIG_PATH,
      cwd: "/virtual",
    });
    expect(loaded.pluginConsent.privateHosts).toEqual({
      "@acme/ai": ["localhost:11434"],
    });
  });
});
