/**
 * What a run kind's declaration is held to, and a run's counts in the order
 * they are shown.
 *
 * PostgreSQL's `jsonb` and MySQL's JSON give an object's keys back shorter
 * first, so counts stored as `{ entries, media }` come back as
 * `{ media, entries }`. The input here is in that stored order, so a reader
 * that kept the object's own order would show it.
 */
import { describe, expect, it } from "vitest";

import { progressLine } from "../../../../cli/data-run-local";
import {
  countsByName,
  defineRunKind,
  type RunAsNeeds,
  type RunCounts,
} from "../run-kinds";

const asStored: RunCounts = {
  media: { done: 1, total: 3 },
  entries: { done: 10, total: 30 },
  pages: { done: 2, total: null },
};

describe("what a kind that runs as its starter needs", () => {
  const kindWith = (runAs: unknown) =>
    defineRunKind({
      kind: "test.as-starter",
      runAs: runAs as RunAsNeeds,
      start: async () => ({ position: {}, stage: "s", counts: {} }),
      step: async () => ({ position: {}, stage: "s", counts: {} }),
    });

  it("is at least one permission, each named: a kind that names none is refused", () => {
    for (const runAs of [
      {},
      { permissions: [] },
      { permissions: [" "] },
      { permissions: ["read-posts", ""] },
      { permissions: "read-posts" },
      { permissions: [null] },
    ]) {
      expect(() => kindWith(runAs), JSON.stringify(runAs)).toThrow(
        /names the permissions they must hold/
      );
    }
  });

  it("keeps each permission once, and takes claims left out only where it says so exactly", () => {
    expect(
      kindWith({ permissions: [" read-posts ", "read-posts"] }).runAs
    ).toEqual({ permissions: ["read-posts"] });
    const permissions = ["read-posts"];
    expect(kindWith({ permissions, withoutClaims: true }).runAs).toEqual({
      permissions,
      withoutClaims: true,
    });
    expect(kindWith({ permissions, withoutClaims: "yes" }).runAs).toEqual({
      permissions,
    });
  });
});

describe("a run's counts", () => {
  it("come in name order, whatever order the database gave them in", () => {
    expect(countsByName(asStored).map(([name]) => name)).toEqual([
      "entries",
      "media",
      "pages",
    ]);
  });

  it("show in name order on a progress line", () => {
    expect(
      progressLine({ stage: "copying", state: "running", counts: asStored })
    ).toBe("copying: entries 10 of 30, media 1 of 3, pages 2");
  });
});
