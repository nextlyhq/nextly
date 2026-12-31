/**
 * The reader of the admin's addresses: it answers what the source writes, whole,
 * and refuses what it cannot read rather than answering fewer addresses.
 */
import { describe, expect, it } from "vitest";

import { addressesNamed, builderAddresses } from "./route-addresses.mjs";

const PATHS = "route-paths.ts";
const NAMED = /^BUILDER_/;

describe("the addresses of one kind", () => {
  it("are every exported one of that name, each with its literal path", () => {
    const source = `import x from "y";
export const HOME = "/a";
export const BUILDER_LIST = "/a/builder" as const;
const BUILDER_OWN = "/a/not-exported";
export const BUILDER_NEW = \`/a/builder/new\`, BUILDER_EDIT = "/a/builder/[id]";
`;
    expect([...addressesNamed(source, PATHS, NAMED)]).toEqual([
      ["BUILDER_LIST", "/a/builder"],
      ["BUILDER_NEW", "/a/builder/new"],
      ["BUILDER_EDIT", "/a/builder/[id]"],
    ]);
  });

  it("are refused where one is no literal path, and where there is none", () => {
    const computed = `export const BUILDER_LIST = "/a"; export const BUILDER_NEW = base + "/new";`;
    expect(() => addressesNamed(computed, PATHS, NAMED)).toThrow(/BUILDER_NEW/);
    expect(() =>
      addressesNamed(`export const HOME = "/a";`, PATHS, NAMED)
    ).toThrow(/BUILDER_/);
  });

  it("are read for the schema builder from the admin's own source", () => {
    const addresses = [...builderAddresses().values()];
    expect(addresses).toContain("/admin/builder/collections");
    expect(addresses).toContain("/admin/builder/collections/[slug]");
    expect(new Set(addresses).size).toBe(addresses.length);
  });
});
