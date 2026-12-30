import type { SanitizedNextlyConfig } from "./config";

// The sanitized config's `db` as a consumer may build it by hand: every
// setting it held before the transaction bounds and the MySQL options were
// added, and not those.
// It must still be one: `sanitizeConfig` fills the bounds, but the published
// type keeps them optional so such a literal keeps compiling.
//
// In a `.test-d.ts` rather than a `.test.ts` because tsconfig excludes the
// latter: type-level assertions in a normal test file are transpiled away by
// the runner and check nothing. `pnpm check-types` compiles this one.
declare const builtBeforeTheBounds: Omit<
  SanitizedNextlyConfig["db"],
  "transactionBounds" | "mysql"
>;

export const stillASanitizedDb: SanitizedNextlyConfig["db"] =
  builtBeforeTheBounds;
