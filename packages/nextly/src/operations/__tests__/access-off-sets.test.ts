/**
 * Only a fixed set of core's operations, named by ID, may be declared to run
 * without access checks (`maintenance` or `project`), and the list refuses to
 * start with any other. What separates a correct check from a plausible
 * broken one: one that reads the declared kind alone lets a plugin, or a
 * content operation, declare itself schema upkeep and run for a person with
 * no permissions. So the refusals are shown on a plugin's operation, on a
 * core content operation and on a plugin claiming an ID from the set, beside
 * core's own fixtures in the set, which pass (the control).
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../errors/nextly-error";
import type { OperationDefinition } from "../definition";
import { assembleOperationList, type OperationListSources } from "../list";
import { OPERATIONS_WITHOUT_PERMISSION } from "../start-up-checks";

import { MAINTENANCE_ROWS, PROJECT_ROWS } from "./levels-table";
import { coreFixtures, newWorld, runFixtures } from "./run-fixtures";

const SEO_PLUGIN = "@nextlyhq/plugin-seo";

/** The problems assembling `sources` is refused with, or none. */
async function problemsOf(sources: OperationListSources): Promise<string[]> {
  try {
    await assembleOperationList(sources);
    return [];
  } catch (error) {
    if (!NextlyError.is(error)) throw error;
    const problems = error.logContext?.problems;
    return Array.isArray(problems) ? problems.map(String) : [];
  }
}

/** `op` renamed, as another operation declaring the same kind. */
function renamed(
  op: OperationDefinition,
  id: string,
  source: OperationDefinition["source"] = { kind: "core" }
): OperationDefinition {
  return { ...op, id, command: id.split("."), source };
}

describe("operations that run without access checks", () => {
  it("are exactly the set stated in the levels table", () => {
    expect(
      Object.entries(OPERATIONS_WITHOUT_PERMISSION)
        .filter(([, kind]) => kind === "maintenance")
        .map(([id]) => id)
        .sort()
    ).toEqual([...MAINTENANCE_ROWS].sort());
    expect(
      Object.entries(OPERATIONS_WITHOUT_PERMISSION)
        .filter(([, kind]) => kind === "project")
        .map(([id]) => id)
        .sort()
    ).toEqual([...PROJECT_ROWS].sort());
  });

  it("start for core's operations in the set (control)", async () => {
    const fixtures = runFixtures(newWorld());
    const list = await assembleOperationList({ core: coreFixtures(fixtures) });
    expect(
      list.operations
        .filter(op => op.permission.kind !== "permission")
        .map(op => op.id)
    ).toEqual(["db.reset", "migrate", "types.generate"]);
  });

  it("refuse to start with any other, core or plugin", async () => {
    const fixtures = runFixtures(newWorld());
    const problems = await problemsOf({
      core: [
        ...coreFixtures(fixtures),
        renamed(fixtures.reset, "content.purge"),
        renamed(fixtures.types, "posts.export"),
      ],
      plugins: [
        {
          name: SEO_PLUGIN,
          owns: { collections: [], permissions: [] },
          operations: [
            renamed(fixtures.reset, "seo.rebuild", {
              kind: "plugin",
              name: SEO_PLUGIN,
            }),
          ],
        },
      ],
    });
    expect(problems).toEqual([
      'Operation "content.purge" from core: it runs without access checks (maintenance), which only core\'s fixed set of maintenance operations may',
      'Operation "posts.export" from core: it runs without access checks (project), which only core\'s fixed set of project operations may',
      `Operation "seo.rebuild" from plugin "${SEO_PLUGIN}": it runs without access checks (maintenance), which only core's fixed set of maintenance operations may`,
    ]);
  });

  it("refuse a plugin claiming an ID from the set", async () => {
    const fixtures = runFixtures(newWorld());
    const problems = await problemsOf({
      core: [],
      plugins: [
        {
          name: SEO_PLUGIN,
          owns: { collections: [], permissions: [] },
          operations: [
            {
              ...fixtures.migrate,
              source: { kind: "plugin", name: SEO_PLUGIN },
            },
          ],
        },
      ],
    });
    expect(problems).toContainEqual(
      `Operation "migrate" from plugin "${SEO_PLUGIN}": it runs without access checks (maintenance), which only core's fixed set of maintenance operations may`
    );
  });

  it("refuse an operation in the set declared as the other kind", async () => {
    const fixtures = runFixtures(newWorld());
    const problems = await problemsOf({
      core: [renamed(fixtures.reset, "types.generate")],
    });
    expect(problems).toContainEqual(
      'Operation "types.generate" from core: it runs without access checks (maintenance), which only core\'s fixed set of maintenance operations may'
    );
  });
});
