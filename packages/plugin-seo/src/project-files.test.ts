/**
 * What `nextly plugins add` gives a site with the SEO plugin, from the
 * package's declaration: the site's Proxy, which serves redirects and the
 * rest of the plugin's handlers, and its `next.config` wrapped in
 * `withNextly()`, which sends `/robots.txt`, `/sitemap.xml` and `/llms.txt`
 * to the plugin.
 *
 * Without them a site that added the plugin answered 404 for its sitemap,
 * its robots.txt and its llms.txt, and saved redirects were never served.
 */
import { existsSync, readFileSync } from "node:fs";

import { nextlyProxyMatcher } from "nextly/runtime";
import { describe, expect, it } from "vitest";

const packageRoot = new URL("../", import.meta.url);

interface Manifest {
  files: string[];
  nextly: {
    files?: Array<
      | { from: string; to: string }
      | {
          edit: "wrap";
          to: string;
          wrapper: { import: string; export: string };
        }
    >;
  };
}

const manifest = JSON.parse(
  readFileSync(new URL("package.json", packageRoot), "utf8")
) as Manifest;

describe("the project files the SEO plugin adds", () => {
  it("are the site's Proxy and a wrap of its next.config in withNextly", () => {
    expect(manifest.nextly.files).toEqual([
      { from: "project-files/proxy.ts", to: "src/proxy.ts" },
      {
        edit: "wrap",
        to: "next.config.ts",
        wrapper: { import: "nextly/next", export: "withNextly" },
      },
    ]);
  });

  it("name a middleware file as a conflict, since Next.js refuses to build with it beside proxy.ts", () => {
    expect(
      manifest.nextly.conflictingFiles?.map(conflict => conflict.path)
    ).toEqual(["src/middleware.ts", "middleware.ts"]);
  });

  it("copy the Proxy from a file the package publishes", () => {
    expect(existsSync(new URL("project-files/proxy.ts", packageRoot))).toBe(
      true
    );
    expect(manifest.files).toContain("project-files");
  });

  it("give the Proxy the matcher Nextly's handlers are written for", () => {
    // Next.js reads the matcher from the file without running it, so the
    // file writes it out; it must be the pattern core holds, which reaches
    // every page address and leaves out built files and the admin.
    const source = readFileSync(
      new URL("project-files/proxy.ts", packageRoot),
      "utf8"
    );
    const written = /matcher:\s*\[\s*("(?:[^"\\]|\\.)*")/.exec(source)?.[1];
    expect(written).toBeDefined();
    expect([JSON.parse(written ?? '""') as string]).toEqual([
      ...nextlyProxyMatcher,
    ]);
  });
});
