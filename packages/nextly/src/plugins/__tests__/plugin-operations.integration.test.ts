/**
 * A plugin's operations run as core's do, on every configured dialect: a
 * fixture plugin contributes a read (`pages export`) and a write (`pages
 * import`) through `contributes.operations`, and each runs through the list's
 * one run path, on the `local` door and on a stub `site` door, as the person
 * the run acts as:
 * - a person without the write's permission is refused, the permission named,
 *   with the plugin's code never called and nothing stored; a person who holds
 *   it stores the pages (the control);
 * - a dry run of the write plans without storing anything;
 * - the stub site door, with its own caller and only the list's `run`, gets
 *   the same results and asks the same permissions as the local door.
 *
 * What separates a correct seam from a plausible broken one: a seam that ran
 * a plugin's code without the run path (a door calling `run` itself) would
 * store the refused person's pages, and one that handed the plugin a trusted
 * handle would let the reader without `read-pages` see them.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  account,
  adapterOf,
  makeSuperAdmin,
  minute,
} from "../../cli/__tests__/helpers/local-people";
import { CliError } from "../../cli/errors/cli-error";
import type { GateAnswer } from "../../cli/local-owner/setup-only";
import {
  giveRole,
  role,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import { NO_ROWS } from "../../operations/__tests__/run-fixtures";
import { CORE_OPERATIONS } from "../../operations/core";
import {
  assembleOperationList,
  type OperationList,
} from "../../operations/list";
import {
  LOCAL_AND_DEPLOY_APPROVALS,
  type ApprovalDecider,
} from "../../operations/run/approval";
import { localCaller } from "../../operations/run/local-door";
import { LOCAL_SITE } from "../../operations/run/local-site";
import type {
  OperationRunOutcome,
  RunCaller,
} from "../../operations/run/request";
import { pluginOperationSources } from "../plugin-operations";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

import {
  PAGES,
  pagesOperations,
  pagesPlugin,
} from "./fixtures/pages-operations-plugin";

let t: TestNextly | undefined;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

/** The gate's answer for a person it settled. */
function gateOf(id: string, name: string): GateAnswer {
  return {
    kind: "person",
    person: {
      kind: "person",
      userId: id,
      email: `${id}@example.test`,
      name,
      role: "",
      chosen: false,
    },
  };
}

/** The code of the CLI error an outcome ended with. */
function codeOf(outcome: OperationRunOutcome): string | undefined {
  return outcome.error instanceof CliError ? outcome.error.code : undefined;
}

/**
 * A site running the fixture plugin, with Ed, who may read the pages and not
 * create them, and Cy, who may do both; and the list made from core's
 * operations and the plugin's declarations.
 */
async function install(dialect: TestDialect) {
  const operations = pagesOperations();
  const plugin = pagesPlugin(Object.values(operations));
  t = await createTestNextly({ dialect, plugins: [plugin] });
  const n = t;
  await account(n, "ada", "Ada", minute(1));
  await makeSuperAdmin(n, "ada");
  await account(n, "ed", "Ed", minute(2));
  await giveRole(n, "ed", await role(n, "reader", [["read", PAGES]]));
  await account(n, "cy", "Cy", minute(3));
  await giveRole(
    n,
    "cy",
    await role(n, "writer", [
      ["read", PAGES],
      ["create", PAGES],
    ])
  );
  const list = await assembleOperationList({
    core: CORE_OPERATIONS,
    plugins: pluginOperationSources([plugin]),
  });
  const adapter = adapterOf(n);
  const config = { collections: plugin.contributes?.collections ?? [] };
  /** The person the local door's gate settled, as its caller. */
  const as = (id: string, name: string) =>
    localCaller(adapter, gateOf(id, name), config);
  return { n, list, operations, as };
}

/** A run of `operation` through the local door, as the command line makes it. */
function local(
  list: OperationList,
  operation: string,
  input: unknown,
  caller: RunCaller,
  dryRun = false
) {
  return list.run(
    { operation, input, door: "local", caller, dryRun },
    {
      activity: NO_ROWS,
      approval: LOCAL_AND_DEPLOY_APPROVALS,
      site: LOCAL_SITE,
    }
  );
}

/** Every stored page's title, read as trusted test code. */
async function storedTitles(n: TestNextly): Promise<string[]> {
  const found = await n.nextly.find({ collection: PAGES });
  return (found.items as { title?: unknown }[])
    .map(page => String(page.title))
    .sort();
}

describe.each(getConfiguredTestDialects())(
  "a plugin's operations (%s)",
  dialect => {
    it("refuse a person without the write's permission, naming it, with the plugin's code never called and nothing stored", async () => {
      const { n, list, operations, as } = await install(dialect);
      const refused = await local(
        list,
        "pages.import",
        { titles: ["Home"] },
        as("ed", "Ed")
      );
      expect(refused).toMatchObject({ status: "refused", exitCode: 2 });
      expect(codeOf(refused)).toBe("ACTING_PERSON_NOT_PERMITTED");
      expect((refused.error as CliError).what).toContain(`\`create-${PAGES}\``);
      expect(operations.importPages.plan).not.toHaveBeenCalled();
      expect(operations.importPages.run).not.toHaveBeenCalled();
      expect(await storedTitles(n)).toEqual([]);

      // The control: the person who holds it stores the pages, through the
      // plugin's own code.
      const done = await local(
        list,
        "pages.import",
        { titles: ["Home", "About"] },
        as("cy", "Cy")
      );
      expect(done).toMatchObject({ status: "done", result: { created: 2 } });
      expect(await storedTitles(n)).toEqual(["About", "Home"]);
    });

    it("read as the person, through the handle the door gives", async () => {
      const { n, list, as } = await install(dialect);
      await n.nextly.create({ collection: PAGES, data: { title: "Home" } });
      const asEd = await local(list, "pages.export", {}, as("ed", "Ed"));
      expect(asEd).toMatchObject({
        status: "done",
        result: { titles: ["Home"] },
      });
      // A person without `read-pages` is refused before the plugin's code
      // reads anything.
      await account(n, "zed", "Zed", minute(4));
      const asZed = await local(list, "pages.export", {}, as("zed", "Zed"));
      expect(asZed).toMatchObject({ status: "refused", exitCode: 2 });
      expect(JSON.stringify(asZed.result)).not.toContain("Home");
    });

    it("plan a dry run of the write without storing anything", async () => {
      const { n, list, operations, as } = await install(dialect);
      const planned = await local(
        list,
        "pages.import",
        { titles: ["Home"] },
        as("cy", "Cy"),
        true
      );
      expect(planned).toMatchObject({ status: "planned", exitCode: 0 });
      expect(planned.plan?.steps).toEqual(['Create the page "Home"']);
      expect(operations.importPages.run).not.toHaveBeenCalled();
      expect(await storedTitles(n)).toEqual([]);
    });

    it("give a stub site door the same results and the same permission checks as the local door", async () => {
      const { n, list, as } = await install(dialect);
      /** A person through a door's own caller, recording each permission asked. */
      function recording(
        id: string,
        name: string,
        checks: string[]
      ): RunCaller {
        const inner = as(id, name);
        if (inner.kind !== "person") throw new Error("no person");
        return {
          ...inner,
          holds: async permission => {
            checks.push(`${name}:${permission}`);
            return inner.holds(permission);
          },
        };
      }
      // The site door's own approval rules are not built: this stub lets
      // every run go ahead, so the two doors differ only in the door itself.
      const siteRules: ApprovalDecider = {
        decide: () => Promise.resolve({ kind: "run" }),
      };
      const runs = [
        ["ed", "Ed", "pages.import", { titles: ["By Ed"] }],
        ["cy", "Cy", "pages.import", { titles: ["By Cy"] }],
        ["ed", "Ed", "pages.export", {}],
      ] as const;
      const results: Record<"local" | "site", unknown[]> = {
        local: [],
        site: [],
      };
      const checks: Record<"local" | "site", string[]> = {
        local: [],
        site: [],
      };
      for (const door of ["local", "site"] as const) {
        for (const [id, name, operation, input] of runs) {
          const caller = recording(id, name, checks[door]);
          const outcome =
            door === "local"
              ? await local(list, operation, input, caller)
              : await list.run(
                  { operation, input, door: "site", caller },
                  { activity: NO_ROWS, approval: siteRules, site: LOCAL_SITE }
                );
          results[door].push({
            operation,
            status: outcome.status,
            code: codeOf(outcome) ?? null,
            result: outcome.result,
          });
        }
        // Each door starts from no pages, so their reads compare.
        const stored = await n.nextly.find({ collection: PAGES });
        for (const page of stored.items as { id: string }[]) {
          await n.nextly.delete({ collection: PAGES, id: page.id });
        }
      }
      expect(results.site).toEqual(results.local);
      expect(results.local).toEqual([
        {
          operation: "pages.import",
          status: "refused",
          code: "ACTING_PERSON_NOT_PERMITTED",
          result: null,
        },
        {
          operation: "pages.import",
          status: "done",
          code: null,
          result: { created: 1 },
        },
        {
          operation: "pages.export",
          status: "done",
          code: null,
          result: { titles: ["By Cy"] },
        },
      ]);
      expect(checks.site).toEqual(checks.local);
      expect(checks.local).toEqual([
        `Ed:create-${PAGES}`,
        `Cy:create-${PAGES}`,
        `Ed:read-${PAGES}`,
      ]);
    });
  }
);
