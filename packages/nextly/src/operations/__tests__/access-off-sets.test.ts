/**
 * Only the fixed maintenance and project sets may be declared to run without
 * access checks. Core's list is empty today, so the check is shown on an
 * assembled list holding core's operations and fixtures, and asserted to have
 * read those fixtures: a check over an empty list would pass by finding
 * nothing. The control is a content operation declared `maintenance`, which
 * passes every other check the list makes and must be named here.
 */
import { describe, expect, it } from "vitest";

import { CORE_OPERATIONS } from "../core";
import { assembleOperationList } from "../list";

import { accessOffProblems } from "./levels-table";
import { coreFixtures, newWorld, runFixtures } from "./run-fixtures";

async function listWith(...extra: ReturnType<typeof coreFixtures>) {
  return assembleOperationList({ core: [...CORE_OPERATIONS, ...extra] });
}

describe("operations that run without access checks", () => {
  it("are only those of the fixed maintenance and project sets, in core's list and the fixtures", async () => {
    const fixtures = runFixtures(newWorld());
    const list = await listWith(...coreFixtures(fixtures));
    const unchecked = list.operations
      .filter(
        op =>
          op.permission.kind === "maintenance" ||
          op.permission.kind === "project"
      )
      .map(op => op.id);
    // The population read: at least the fixtures of each kind.
    expect(unchecked).toEqual(
      expect.arrayContaining(["db.reset", "migrate", "types.generate"])
    );
    expect(accessOffProblems(list.operations)).toEqual([]);
  });

  it("names a content operation declared maintenance to skip the checks (control)", async () => {
    const fixtures = runFixtures(newWorld());
    const purge = {
      ...fixtures.reset,
      id: "content.purge",
      command: ["content", "purge"],
    };
    const project = {
      ...fixtures.types,
      id: "posts.export",
      command: ["posts", "export"],
    };
    const list = await listWith(...coreFixtures(fixtures), purge, project);
    expect(accessOffProblems(list.operations)).toEqual([
      '"content.purge" is declared maintenance, which only the fixed maintenance set may be',
      '"posts.export" is declared project, which only the fixed project set may be',
    ]);
  });
});
