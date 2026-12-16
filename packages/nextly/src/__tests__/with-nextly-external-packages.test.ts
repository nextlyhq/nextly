/**
 * The packages `withNextly` keeps out of an app's server bundle.
 *
 * The command line's keychain (`@napi-rs/keyring`) is a native binding, whose
 * `.node` file no bundler can place in a server chunk: a development server
 * that reached it would answer every request with an error. Nothing an app
 * loads reaches it today (`cli/__tests__/app-build-reaches-no-cli.test.ts`);
 * listing it here means a reach in some later graph loads it from
 * `node_modules` rather than failing the bundle.
 *
 * What would separate a sound list from a broken one: a wrapper that leaves
 * the binding out, and one that replaces the app's own list with its own.
 */
import { describe, expect, it } from "vitest";

import { withNextly } from "../next";

describe("withNextly's server external packages", () => {
  it("keeps the command line's keychain binding out of the bundle", () => {
    const wrapped = withNextly<Record<string, unknown>>({});
    expect(wrapped.serverExternalPackages).toContain("@napi-rs/keyring");
  });

  it("adds to the app's own list rather than replacing it", () => {
    const wrapped = withNextly({ serverExternalPackages: ["my-native-thing"] });
    expect(wrapped.serverExternalPackages).toEqual(
      expect.arrayContaining(["my-native-thing", "@napi-rs/keyring", "nextly"])
    );
  });
});
