/**
 * Nextly reads the kind of render under way from Next.js's own record of it, a module inside
 * Next.js and no public API. Pinned against the installed release, so an update that moves the
 * record or renames the kind of a render drawn for one visit fails here, loudly, rather than
 * silently making every render one that may be kept (or none).
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import { NEXT_WORK_UNIT_STORE_ENTRY, nextRenderType } from "../next-api";

const nodeRequire = createRequire(import.meta.url);

/** Next.js's own store, as its server code reaches it. */
const { workUnitAsyncStorage } = nodeRequire(NEXT_WORK_UNIT_STORE_ENTRY) as {
  workUnitAsyncStorage: {
    run<T>(store: unknown, callback: () => T): T;
  };
};

describe("the kind of render Next.js names", () => {
  it("is none outside a render", () => {
    expect(nextRenderType()).toBeUndefined();
  });

  it.each(["request", "prerender", "cache"])(
    "is %s inside a render Next.js records so",
    type => {
      expect(workUnitAsyncStorage.run({ type }, () => nextRenderType())).toBe(
        type
      );
    }
  );

  it("is none for a record without a kind", () => {
    expect(
      workUnitAsyncStorage.run({}, () => nextRenderType())
    ).toBeUndefined();
  });

  // The kinds the installed release declares: a render drawn for one visit is still "request",
  // and every kept one a kind of prerender. A new kind is read as a render that may be kept.
  it("is one of the kinds the installed release declares", () => {
    const declared = readFileSync(
      nodeRequire.resolve(NEXT_WORK_UNIT_STORE_ENTRY.replace(/\.js$/, ".d.ts")),
      "utf8"
    );
    const kinds = [...declared.matchAll(/readonly type: '([a-z-]+)';/g)].map(
      ([, kind]) => kind
    );
    expect(kinds).toContain("request");
    expect(kinds).toContain("prerender");
    expect(kinds.filter(kind => kind === "request")).toHaveLength(1);
  });
});
