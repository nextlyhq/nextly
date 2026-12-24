/**
 * Type-level test of `provisionTestDatabase` and the harness's `database`
 * option as `@nextlyhq/plugin-sdk/testing` re-exports them: a test asks for a
 * database on a dialect, gets its address, an adapter and a release, and
 * hands it to `createTestNextly`. Checked by `tsc --noEmit` (check-types).
 *
 * @experimental Both are experimental until a second plugin has used them;
 *   this pins their shape as it stands.
 */
import { expectTypeOf } from "vitest";

import {
  provisionTestDatabase,
  type CreateTestNextlyOptions,
  type ProvisionTestDatabaseOptions,
  type TestDatabase,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";

// Asked for by dialect, with an optional server to make it on.
expectTypeOf(provisionTestDatabase).toBeCallableWith("sqlite");
expectTypeOf(provisionTestDatabase).toBeCallableWith("postgresql", {
  serverUrl: "postgres://localhost:5432/postgres",
});
expectTypeOf<ProvisionTestDatabaseOptions["serverUrl"]>().toEqualTypeOf<
  string | undefined
>();
expectTypeOf(provisionTestDatabase).returns.toEqualTypeOf<
  Promise<TestDatabase>
>();

// It answers its dialect, its address, and a release.
expectTypeOf<TestDatabase["dialect"]>().toEqualTypeOf<TestDialect>();
expectTypeOf<TestDatabase["url"]>().toEqualTypeOf<string>();
expectTypeOf<TestDatabase["release"]>().toEqualTypeOf<() => Promise<void>>();

// The harness starts on it.
expectTypeOf<CreateTestNextlyOptions["database"]>().toEqualTypeOf<
  TestDatabase | undefined
>();
