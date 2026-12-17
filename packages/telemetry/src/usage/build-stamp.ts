import type { UsageProject } from "./sender.js";

// Which PostHog project this build's usage data goes to: production only from
// a published release, the test project from every other build.
//
// Every build carries the placeholder below. A release's publish step
// rewrites it in the package's built files just before they are packed for
// npm (`scripts/release/stamp-usage-build.mjs`, the `prepublishOnly` of each
// package that bundles this code). Nothing else runs that step: not a
// workspace build, `pnpm pack`, a scratch app linked to the workspace, nor a
// test that spawns a CLI, so their events go to the test project however they
// are started. A missing or damaged stamp reads as unreleased, never as a
// release, and no setting can stand in for it.
//
// The stamp is read when the code runs rather than compared when it is built:
// the bundler copies the string into the package's files unchanged, where the
// publish step finds it, whereas a comparison it could work out itself would
// leave nothing to stamp. The publish step refuses a package in which it finds
// no stamp.
const BUILD_STAMP: string = "nextly-usage-build=unreleased";

/** The project this build sends to. */
export function buildProject(): UsageProject {
  const [key, value] = BUILD_STAMP.split("=");
  return key === "nextly-usage-build" && value === "release"
    ? "production"
    : "test";
}
