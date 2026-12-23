/**
 * `activity list` and `activity export` through the local door, on every
 * configured dialect, over the site's real Activity log:
 * - a holder of "View activity log" lists rows; a person without it is
 *   refused both, before anything is read;
 * - an export answers the file, and is recorded in the log as an export,
 *   naming who made it; a dry run plans it as `critical` and records nothing;
 * - an export holds only what its person may read: a settings change shows in
 *   the file of a person who may read the settings, and not in the file of a
 *   person who may read the log but not the settings.
 *
 * What separates a correct path from a plausible broken one: an export read
 * as no one in particular (both files would hold the settings row), an
 * export that is never recorded, and a dry run that exports.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";
import {
  codeOf,
  installSite,
  runLocal,
  type Site,
} from "../../__tests__/site-operations-harness";

let site: Site | undefined;

afterEach(async () => {
  await site?.t.destroy();
  site = undefined;
});

/** The exports the log has recorded, by who made each. */
async function exportsRecorded(s: Site): Promise<string[]> {
  // Rows come back with their columns' names in camel case.
  const rows = await s.t.adapter.select<{ actorUserId: unknown }>("audit_log", {
    where: {
      and: [{ column: "kind", op: "=", value: "activity-log-exported" }],
    },
  });
  return rows.map(row => String(row.actorUserId));
}

/** The text of an export `caller` makes, as JSON. */
async function exportFor(
  s: Site,
  caller: Parameters<typeof runLocal>[3]
): Promise<string> {
  const outcome = await runLocal(
    s,
    "activity.export",
    { format: "json" },
    caller
  );
  expect(outcome.status).toBe("done");
  return (outcome.result as { content: string }).content;
}

describe.each(getConfiguredTestDialects())("activity log (%s)", dialect => {
  it("lists rows for a holder, and refuses a person without View activity log", async () => {
    site = await installSite(dialect);
    const holder = await site.person("hol", "Hol", [["read", "activity-log"]]);
    const nobody = await site.person("nob", "Nob", [["read", "users"]]);

    const listed = await runLocal(site, "activity.list", {}, holder);
    expect(listed).toMatchObject({ status: "done", exitCode: 0 });
    expect(Array.isArray((listed.result as { items: unknown }).items)).toBe(
      true
    );

    for (const [operation, input] of [
      ["activity.list", {}],
      ["activity.export", { format: "csv" }],
    ] as const) {
      const refused = await runLocal(site, operation, input, nobody);
      expect(refused, operation).toMatchObject({
        status: "refused",
        exitCode: 2,
      });
      expect(codeOf(refused), operation).toBe("ACTING_PERSON_NOT_PERMITTED");
    }
    expect(await exportsRecorded(site)).toEqual([]);
  });

  it("records each export, naming who made it, and a dry run records nothing", async () => {
    site = await installSite(dialect);
    const planned = await runLocal(
      site,
      "activity.export",
      { format: "csv" },
      site.ada,
      { dryRun: true }
    );
    expect(planned).toMatchObject({ status: "planned", exitCode: 0 });
    expect(planned.plan?.level).toBe("critical");
    expect(await exportsRecorded(site)).toEqual([]);

    const done = await runLocal(
      site,
      "activity.export",
      { format: "csv" },
      site.ada
    );
    expect(done).toMatchObject({
      status: "done",
      result: { format: "csv" },
    });
    expect((done.result as { content: string }).content.length).toBeGreaterThan(
      0
    );
    expect(await exportsRecorded(site)).toEqual(["ada"]);
  });

  it("exports only what its person may read", async () => {
    site = await installSite(dialect);
    // A settings change, recorded in the log under the settings' area.
    expect(
      await runLocal(
        site,
        "settings.set",
        { key: "applicationName", value: "Corner Bakery" },
        site.ada
      )
    ).toMatchObject({ status: "done" });
    const logOnly = await site.person("hol", "Hol", [["read", "activity-log"]]);
    const withSettings = await site.person("set", "Set", [
      ["read", "activity-log"],
      ["read", "settings"],
    ]);

    // The control first: one who may read the settings sees the change.
    expect(await exportFor(site, withSettings)).toContain("applicationName");
    expect(await exportFor(site, logOnly)).not.toContain("applicationName");
  });
});
