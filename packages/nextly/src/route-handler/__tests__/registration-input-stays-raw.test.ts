/**
 * The handler store answers two questions with one value, and only one of them
 * is a registration input.
 *
 * `getHandlerConfig()` reports the config as it BOOTED, so the admin-meta
 * endpoint describes plugins as they actually run. Service registration reads
 * the RAW route config, because boot runs every plugin's `setup` transformer
 * over whatever it is given — and the dev recovery path re-registers within the
 * same process. Feeding boot its own output there makes an append-style
 * transformer duplicate its plugins and fail slug or route validation.
 *
 * Asserted by observing the argument `registerServices` actually receives,
 * rather than by reading module state through a seam that exists only for this
 * test.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SanitizedNextlyConfig } from "../../collections/config/define-config";
import type { NextlyServiceConfig } from "../../di/register";
import type { PluginDefinition } from "../../plugins/plugin-context";

const registerServices = vi.fn();
const isServicesRegistered = vi.fn(() => false);

/**
 * A service that answers every property and call with itself, so each step of
 * the start after registration runs through without what it reads mattering.
 * Not thenable, so awaiting it does not hang, and printable, for the start's
 * log lines.
 */
const anything: unknown = new Proxy(function anyService() {}, {
  get: (_target, key) =>
    key === "then"
      ? undefined
      : key === Symbol.toPrimitive
        ? () => "stand-in"
        : anything,
  apply: () => anything,
});

vi.mock("../../di/register", () => ({
  // Nothing is held for a development apply here, so nothing waits to run.
  readyPluginsAfterBootApply: vi.fn(async () => {}),
  registerServices: (config: unknown) => {
    registerServices(config);
    isServicesRegistered.mockReturnValue(true);
  },
  shutdownServices: vi.fn(),
}));
// The lookup the start reads, as well as the route handler: a cold request
// with a config runs `getNextly`'s start.
vi.mock("../../di/service-access", () => ({
  isServicesRegistered: () => isServicesRegistered(),
  // A permissive stub, deliberately. The assertion below is about the argument
  // `registerServices` receives, which is decided BEFORE any of these post-
  // registration steps run — so what they resolve to cannot affect it, and a
  // stub that throws only stops the walk short of the steps that follow.
  getService: () => anything,
}));

vi.mock("../../runtime/hmr-listener", () => ({ ensureHmrListener: vi.fn() }));
vi.mock("../../storage/image-processor", () => ({
  getImageProcessor: () => undefined,
}));

const { ensureServicesInitialized, setHandlerConfig, setBootedConfig } =
  await import("../auth-handler");

/**
 * A boot result in the shape `registerServices` publishes. Only the blocks the
 * store republishes matter here; the rest of `NextlyServiceConfig` is adapter
 * and processor wiring this seam never reads.
 */
function booted(config: Partial<NextlyServiceConfig>): NextlyServiceConfig {
  return config as NextlyServiceConfig;
}

function plugins(...names: string[]): PluginDefinition[] {
  return names.map(
    name => ({ name, version: "1.0.0" }) as unknown as PluginDefinition
  );
}

const raw = {
  plugins: plugins("@acme/declared"),
} as unknown as SanitizedNextlyConfig;

beforeEach(() => {
  vi.clearAllMocks();
  isServicesRegistered.mockReturnValue(false);
});

describe("the request-path registration input", () => {
  it("registers the RAW plugin list, not the one boot produced", async () => {
    setHandlerConfig(raw);
    // A previous boot in this process reported its transformed list, exactly
    // as `registerServices` does at the end of a successful registration.
    setBootedConfig(
      booted({ plugins: plugins("@acme/declared", "@acme/added-by-setup") })
    );

    await ensureServicesInitialized();

    expect(registerServices).toHaveBeenCalledTimes(1);
    const registered = registerServices.mock.calls[0][0] as {
      plugins?: PluginDefinition[];
    };
    expect(registered.plugins?.map(p => p.name)).toEqual(["@acme/declared"]);
  });

  /**
   * The other half of the same store, in the same state. Without this the
   * assertion above is satisfied by a store that simply never recorded the
   * booted list, which would be the old defect rather than the fix.
   */
  it("still reports the booted list to readers of the config", async () => {
    const { getHandlerConfig } = await import("../auth-handler");
    // The read is gated on a registered runtime, because the booted list
    // describes one. This half of the pair is about what the store RECORDS, so
    // it stands in the state where that gate is open.
    isServicesRegistered.mockReturnValue(true);

    setHandlerConfig(raw);
    setBootedConfig(
      booted({ plugins: plugins("@acme/declared", "@acme/added-by-setup") })
    );

    expect(getHandlerConfig()?.plugins?.map(p => p.name)).toEqual([
      "@acme/declared",
      "@acme/added-by-setup",
    ]);
  });
});
