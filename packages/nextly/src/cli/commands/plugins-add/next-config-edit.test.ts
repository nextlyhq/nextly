/**
 * Wrapping a project's `next.config` export in a plugin's function: three
 * shapes of the file edited, a CommonJS one too, one left as it is because
 * it is wrapped already, and the shapes it refuses with the lines to add.
 */
import { parse } from "@babel/parser";
import { describe, expect, it } from "vitest";

import { nextConfigWrapEdit } from "./next-config-edit";

const wrap = (text: string, file = "next.config.ts") =>
  nextConfigWrapEdit({
    file,
    text,
    parser: parse,
    from: "@acme/seo/next",
    wrapper: "withSeo",
  });

describe("wrapping the next.config export", () => {
  it.each<[string, string, string]>([
    [
      "a name",
      `import type { NextConfig } from "next";

const nextConfig: NextConfig = { reactStrictMode: true };

export default nextConfig;
`,
      `import type { NextConfig } from "next";
import { withSeo } from "@acme/seo/next";

const nextConfig: NextConfig = { reactStrictMode: true };

export default withSeo(nextConfig);
`,
    ],
    [
      "an object literal that states its type",
      `import type { NextConfig } from "next";

export default {
  reactStrictMode: true,
} satisfies NextConfig;
`,
      `import type { NextConfig } from "next";
import { withSeo } from "@acme/seo/next";

export default withSeo({
  reactStrictMode: true,
} satisfies NextConfig);
`,
    ],
    [
      "a call to another wrapper",
      `import createMDX from "@next/mdx";

const withMDX = createMDX();
export default withMDX({ pageExtensions: ["ts", "tsx", "mdx"] });
`,
      `import createMDX from "@next/mdx";
import { withSeo } from "@acme/seo/next";

const withMDX = createMDX();
export default withSeo(withMDX({ pageExtensions: ["ts", "tsx", "mdx"] }));
`,
    ],
  ])("wraps %s", (_, before, after) => {
    expect(wrap(before)).toEqual({ kind: "edit", after });
  });

  it("wraps a CommonJS file's export with a require", () => {
    const before = `// @ts-check
const nextConfig = { reactStrictMode: true };
module.exports = nextConfig;
`;
    expect(wrap(before, "next.config.js")).toEqual({
      kind: "edit",
      after: `const { withSeo } = require("@acme/seo/next");
// @ts-check
const nextConfig = { reactStrictMode: true };
module.exports = withSeo(nextConfig);
`,
    });
  });

  it("uses the import the file has, under its own name", () => {
    const before = `import { withSeo as seo } from "@acme/seo/next";
const config = {};
export default config;
`;
    expect(wrap(before)).toEqual({
      kind: "edit",
      after: `import { withSeo as seo } from "@acme/seo/next";
const config = {};
export default seo(config);
`,
    });
  });

  it.each<[string, string]>([
    [
      "as the export itself",
      `import { withSeo } from "@acme/seo/next";
export default withSeo({});
`,
    ],
    [
      "inside another wrapper",
      `import { withSeo } from "@acme/seo/next";
import createMDX from "@next/mdx";
const withMDX = createMDX();
export default withMDX(withSeo({}));
`,
    ],
  ])("leaves a file wrapped already %s as it is", (_, text) => {
    expect(wrap(text)).toEqual({ kind: "wrapped" });
  });

  it.each<[string, string, RegExp]>([
    [
      "a config made by a function of the build phase",
      `export default async function config(phase: string) {
  return { reactStrictMode: phase !== "x" };
}
`,
      /exports something other than a name, an object or a call/,
    ],
    [
      "an arrow function",
      `export default (phase: string) => ({ reactStrictMode: true });\n`,
      /exports something other than a name, an object or a call/,
    ],
    [
      "a default exported by name",
      `const config = {};\nexport { config as default };\n`,
      /exports its config by name as `default`/,
    ],
    ["no export at all", `const config = {};\n`, /has no `export default`/],
    [
      "the wrapper's name taken by something else",
      `const withSeo = (c: object) => c;\nexport default withSeo({});\n`,
      /already uses the name withSeo for something else/,
    ],
    ["a file that does not parse", `export default {\n`, /could not be read/],
  ])("refuses %s, giving the lines to add", (_, text, reason) => {
    const answer = wrap(text);
    expect(answer).toEqual({
      kind: "manual",
      reason: expect.stringMatching(reason),
      lines: [
        `import { withSeo } from "@acme/seo/next";`,
        "export default withSeo(/* your config */);",
      ],
    });
    expect((answer as { reason: string }).reason).toMatch(/^next\.config\.ts /);
  });
});
