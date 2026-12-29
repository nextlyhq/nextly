/**
 * The plugin's teardown and the start's seed of the default header and
 * footer, which runs in the background: a command booted for a plugin hook
 * clears the services as soon as the teardown returns, so the teardown waits
 * for a seed that is writing, stops one still waiting for the boot (a failed
 * boot's rollback waits for the teardown while the boot waits for it), and
 * waits for a seed that never ends for a bounded time only.
 *
 * The boot and the pass are stood in for, so each case holds the seed at the
 * point it is about: the integration suite
 * (`__tests__/start-seed-teardown.integration.test.ts`) shows what the wait
 * leaves in a real site's database.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { pageBuilder } from "../plugin";

import {
  SEED_TEARDOWN_WAIT_MS,
  seedDefaultLayoutAtStart,
  type DefaultLayoutSetup,
} from "./install";
import { ensureDefaultLayout } from "./ensure-default";

const boot = vi.hoisted(() => ({ getCachedNextly: vi.fn() }));

vi.mock("@nextlyhq/plugin-sdk", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk")>()),
  getCachedNextly: boot.getCachedNextly,
}));

vi.mock("./ensure-default", async importOriginal => ({
  ...(await importOriginal<typeof import("./ensure-default")>()),
  ensureDefaultLayout: vi.fn(),
}));

/** A promise the case settles itself. */
function held<T>(): { promise: Promise<T>; settle: (value: T) => void } {
  let settle!: (value: T) => void;
  const promise = new Promise<T>(resolve => {
    settle = resolve;
  });
  return { promise, settle };
}

/** What the seed is given: only its log is read, since the pass is stood in for. */
function setup(warn: DefaultLayoutSetup["warn"] = () => {}) {
  return { warn } as Pick<DefaultLayoutSetup, "warn"> as DefaultLayoutSetup;
}

/** Let every pending promise callback run. */
const drain = () => new Promise(resolve => setTimeout(resolve, 0));

/** The plugin's own teardown, as `destroyRegisteredPlugins` calls it. */
function tearDown(): Promise<void> {
  const { destroy } = pageBuilder();
  if (destroy === undefined) throw new Error("the plugin has no teardown");
  return Promise.resolve(destroy({} as Parameters<typeof destroy>[0]));
}

afterEach(() => {
  vi.useRealTimers();
  vi.mocked(ensureDefaultLayout).mockReset();
  boot.getCachedNextly.mockReset();
});

describe("the plugin's teardown and the start's seed", () => {
  it("waits for a seed that is writing, so it ends before the services go", async () => {
    boot.getCachedNextly.mockResolvedValue({});
    const pass = held<null>();
    vi.mocked(ensureDefaultLayout).mockReturnValue(pass.promise);
    void seedDefaultLayoutAtStart(setup());
    await drain();
    expect(ensureDefaultLayout).toHaveBeenCalledTimes(1);

    let tornDown = false;
    const teardown = tearDown().then(() => {
      tornDown = true;
    });
    await drain();
    expect(tornDown).toBe(false);

    pass.settle(null);
    await teardown;
    expect(tornDown).toBe(true);
  });

  it("stops a seed still waiting for the boot, which then writes nothing", async () => {
    const started = held<object>();
    boot.getCachedNextly.mockReturnValue(started.promise);
    void seedDefaultLayoutAtStart(setup());
    await drain();
    expect(boot.getCachedNextly).toHaveBeenCalledTimes(1);

    // Returns although the boot never finishes, as a rollback's must.
    await tearDown();
    started.settle({});
    await drain();
    expect(ensureDefaultLayout).not.toHaveBeenCalled();
  });

  it("waits at most its bound for a seed that never ends, and says so", async () => {
    vi.useFakeTimers();
    boot.getCachedNextly.mockResolvedValue({});
    vi.mocked(ensureDefaultLayout).mockReturnValue(
      new Promise<never>(() => {})
    );
    const warn = vi.fn();
    void seedDefaultLayoutAtStart(setup(warn));
    await vi.advanceTimersByTimeAsync(0);
    expect(ensureDefaultLayout).toHaveBeenCalledTimes(1);

    let tornDown = false;
    const teardown = tearDown().then(() => {
      tornDown = true;
    });
    await vi.advanceTimersByTimeAsync(SEED_TEARDOWN_WAIT_MS - 1);
    expect(tornDown).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await teardown;
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("had not finished when the plugin was stopped"),
      { waitedMs: SEED_TEARDOWN_WAIT_MS }
    );
  });
});
