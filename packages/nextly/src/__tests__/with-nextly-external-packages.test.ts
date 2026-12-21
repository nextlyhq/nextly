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
import type { NextConfig } from "next";
import { describe, expect, it } from "vitest";

import { withNextly } from "../next";

describe("withNextly's server external packages", () => {
  it("keeps the command line's keychain binding out of the bundle", () => {
    const wrapped = withNextly<Record<string, unknown>>({});
    expect(wrapped.serverExternalPackages).toContain("@napi-rs/keyring");
  });

  it("keeps out the packages Nextly loads at run time that a bundle breaks: the password hasher, the image library and the config compiler", () => {
    // A config wrapped in withNextly with no list of its own, as the docs
    // write one, must still have them: a new project's config lists them,
    // and a development server whose bundle took them in failed to start.
    const wrapped = withNextly<Record<string, unknown>>({});
    expect(wrapped.serverExternalPackages).toEqual(
      expect.arrayContaining(["bcryptjs", "sharp", "esbuild"])
    );
  });

  it("keeps the SVG sanitiser out of the bundle, so a worker can load it from the deployed files", () => {
    // Where require(esm) is off, the sanitiser runs in a worker thread that
    // loads the package from disk; a bundled package is not in the trace.
    const wrapped = withNextly<Record<string, unknown>>({});
    expect(wrapped.serverExternalPackages).toContain("isomorphic-dompurify");
  });

  it("takes a config typed as Next.js types it, as a new project's next.config.ts declares one", () => {
    // `NextConfig` is an interface with no index signature, so a wrapper that
    // asks for `Record<string, unknown>` failed `next build`'s type check on
    // `withNextly(nextConfig)`; the check-types run over this file is what
    // holds it. The wrapped config keeps the config's own type.
    const nextConfig: NextConfig = { serverExternalPackages: ["pg"] };
    const wrapped: NextConfig = withNextly(nextConfig);
    expect(wrapped.serverExternalPackages).toEqual(
      expect.arrayContaining(["pg", "nextly"])
    );
  });

  it("refuses a config written as a function, whose settings would otherwise be lost without a word", () => {
    // Next.js also takes a function of the build phase. Spread as an object
    // it would leave none of the app's settings; the function's own result is
    // what to wrap.
    const phased: object = async () => ({ reactStrictMode: true });
    expect(() => withNextly(phased)).toThrow(
      expect.objectContaining({
        logMessage: expect.stringContaining("the object it returns"),
      })
    );
  });

  it("adds to the app's own list rather than replacing it", () => {
    const wrapped = withNextly({ serverExternalPackages: ["my-native-thing"] });
    expect(wrapped.serverExternalPackages).toEqual(
      expect.arrayContaining(["my-native-thing", "@napi-rs/keyring", "nextly"])
    );
  });
});
