/**
 * `@nextlyhq/plugin-sdk/testing` as this package's integration suites import
 * it: everything unchanged, except that `createTestNextly` returns once the
 * page builder's own start-up seed has finished.
 *
 * The seed (`seedDefaultLayoutAtStart`) begins during a boot without being
 * awaited, and makes a fresh site's starter header and footer, chosen as its
 * default header and footer, once the boot hands out the instance. A real site's first request
 * usually comes after it has settled; a test acts the moment the boot
 * returns, and on PostgreSQL and MySQL the seed's writes would land in the
 * middle of the test's own, which the composition graph lock answers by
 * making one of them wait or try again. So each boot here waits for the
 * seed's run first, whatever it made.
 *
 * `vitest.integration.config.ts` points the specifier at this module. It
 * imports the harness itself from `nextly/testing`, which
 * `@nextlyhq/plugin-sdk/testing` re-exports, so the alias does not point
 * this module at itself. A suite that must race the seed imports from
 * `nextly/testing` too.
 *
 * @module __tests__/testing-after-start-seed
 */
import {
  createTestNextly as createTestNextlyNow,
  type CreateTestNextlyOptions,
  type TestNextly,
} from "nextly/testing";

import { lastSeedAtStart } from "../default-layout/install";

export * from "nextly/testing";

/** `createTestNextly`, returning once the page builder's start seed has run. */
export async function createTestNextly(
  opts?: CreateTestNextlyOptions
): Promise<TestNextly> {
  const t = await createTestNextlyNow(opts);
  // Never rejects: the seed catches and logs every failure of its own.
  await lastSeedAtStart();
  return t;
}
