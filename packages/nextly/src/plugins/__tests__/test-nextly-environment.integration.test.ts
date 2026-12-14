/**
 * `createTestNextly` booted twice on one adapter the caller made: each boot is
 * a start of its own, so the site's environment is decided afresh with that
 * boot's config. The plausible broken boot keeps the decision the first one
 * made for the adapter, and with it the safety defaults the first config set.
 *
 * On in-memory SQLite whatever the dialect under test: what is checked is the
 * process's own record of the decision, which no database holds.
 */
import { afterEach, beforeEach, expect, it } from "vitest";

import { createAdapter } from "../../database/factory";
import { currentSiteEnvironment } from "../../domains/environments/current";
import { _resetEnvCache } from "../../shared/lib/env";
import { createTestNextly, type TestNextly } from "../test-nextly";

let environmentBefore: string | undefined;
let t: TestNextly | undefined;

beforeEach(() => {
  environmentBefore = process.env.NEXTLY_ENV;
  process.env.NEXTLY_ENV = "local";
  _resetEnvCache();
});

afterEach(async () => {
  await t?.destroy();
  t = undefined;
  if (environmentBefore === undefined) delete process.env.NEXTLY_ENV;
  else process.env.NEXTLY_ENV = environmentBefore;
  _resetEnvCache();
});

it("decides the environment of a caller's adapter afresh at each boot, with that boot's config", async () => {
  // `memory: true` is honoured by the SQLite adapter but not declared by the
  // factory's config type, as in createTestNextly's own SQLite boot.
  const adapter = await createAdapter({
    type: "sqlite",
    memory: true,
  } as Parameters<typeof createAdapter>[0]);

  t = await createTestNextly({ adapter });
  expect((await currentSiteEnvironment()).defaults.email).toBe("log");
  await t.destroy();
  // Reused as a caller reuses one: a teardown leaves it disconnected.
  await adapter.connect();

  t = await createTestNextly({
    adapter,
    environment: { defaults: { local: { email: "normal" } } },
  });
  expect((await currentSiteEnvironment()).defaults.email).toBe("normal");
  await t.destroy();
  await adapter.connect();

  // And back: a change the config no longer makes is gone with it.
  t = await createTestNextly({ adapter });
  expect((await currentSiteEnvironment()).defaults.email).toBe("log");
});
