import { describe, expect, it } from "vitest";

import { installTarget } from "./plugins";

// `plugins list` and `info` are tested as the operations they run as, in
// `operations/core/plugins/__tests__/plugins-list-info.test.ts`.
describe("installTarget", () => {
  it("installs the named plugin", () => {
    expect(installTarget("@acme/fx", false)).toEqual({ name: "@acme/fx" });
  });

  it("installs every configured plugin with --all", () => {
    expect(installTarget(undefined, true)).toBe("all");
  });

  it("refuses both a name and --all, and neither", () => {
    // Both: which one was meant would be the parser's guess.
    expect(installTarget("@acme/fx", true)).toBeNull();
    expect(installTarget(undefined, false)).toBeNull();
  });
});
