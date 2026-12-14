/**
 * The page builder with the jobs sweeps it starts held, for suites that
 * judge a moment a sweep must not have reached yet.
 *
 * A sweep is the jobs pass's work, started by a write at most once a second
 * and never awaited, so a count or a state it may or may not land in is one
 * no two runs agree on. A test boot writes too: a new site's starter header
 * and footer are created at start, and their writes start the sweep.
 *
 * @module __tests__/sweeps-held
 */
import { pageBuilder } from "../plugin";

/** The jobs service as the plugin's own context hands it over. */
type JobsService = { runSweepNow(...args: unknown[]): Promise<unknown> };

/**
 * The page builder, with each sweep it starts held until `release`, which
 * runs the held ones in the order they were started.
 */
export function withSweepsHeld(): {
  plugin: ReturnType<typeof pageBuilder>;
  release: () => Promise<void>;
} {
  const plugin = pageBuilder();
  const held: (() => Promise<unknown>)[] = [];
  const init = plugin.init;
  if (init === undefined) throw new Error("the page builder has no init");
  plugin.init = ctx => {
    const services = ctx.services as unknown as { jobs: JobsService };
    const own = Object.getOwnPropertyDescriptor(services, "jobs");
    Object.defineProperty(services, "jobs", {
      configurable: true,
      get: () => {
        const jobs = (own?.get?.call(services) ?? own?.value) as JobsService;
        return {
          ...jobs,
          runSweepNow: (...args: unknown[]) => {
            held.push(() => jobs.runSweepNow(...args));
            return Promise.resolve({ claimed: 0 });
          },
        };
      },
    });
    return init(ctx);
  };
  return {
    plugin,
    release: async () => {
      while (held.length > 0) await held.shift()?.();
    },
  };
}
