/**
 * The running site's operation list (`siteOperationList`), the one the
 * command door and the approved-run runner serve, read from the configuration
 * the site started with:
 * - a plugin the site started with adds its operations after core's;
 * - a plugin turned off, or removed, adds none from the next start, whose
 *   configuration is a new one;
 * - one start's list is assembled once, and a failed one again on the next
 *   call.
 *
 * What separates a correct list from a plausible broken one: a list of core's
 * operations alone lacks the plugin's; one assembled once per process keeps a
 * plugin's operations after it was turned off; one that kept a failure would
 * refuse every later call.
 */
import { describe, expect, it } from "vitest";

import { definePlugin } from "../../../plugins/define-plugin";
import { NextlyError } from "../../../errors/nextly-error";
import {
  PAGES_PLUGIN,
  pagesOperations,
  pagesPlugin,
} from "../../../plugins/__tests__/fixtures/pages-operations-plugin";
import { siteOperationList } from "../site-actor";

/** A plugin whose operation leads with a core noun. */
const CLAIMING = "@nextly-test/plugin-claims-jobs";

/** The problems a list was refused with; fails when it assembled. */
async function problemsOf(list: Promise<unknown>): Promise<string[]> {
  const error = await list.then(
    () => undefined,
    (reason: unknown) => reason
  );
  if (!(error instanceof NextlyError)) throw new Error("the list assembled");
  return (error.logContext?.problems as unknown[]).map(String);
}

/** The IDs of the operations from `plugin` on the list a site with `config` serves. */
async function pluginIds(
  config: Parameters<typeof siteOperationList>[0],
  plugin = PAGES_PLUGIN
): Promise<string[]> {
  const list = await siteOperationList(config);
  return list.operations
    .filter(
      each => each.source.kind === "plugin" && each.source.name === plugin
    )
    .map(each => each.id)
    .sort();
}

describe("the site's operation list", () => {
  it("adds the operations of a plugin the site started with after core's", async () => {
    const config = { plugins: [pagesPlugin()] };
    expect(await pluginIds(config)).toEqual(["pages.export", "pages.import"]);
    const list = await siteOperationList(config);
    // Core's come first, as every door lists them.
    expect(list.operations[0]?.source.kind).toBe("core");
  });

  it("drops a plugin's operations from the next start once it is turned off or removed", async () => {
    expect(await pluginIds({ plugins: [pagesPlugin()] })).toEqual([
      "pages.export",
      "pages.import",
    ]);
    // Each start reads a configuration of its own.
    expect(
      await pluginIds({ plugins: [{ ...pagesPlugin(), enabled: false }] })
    ).toEqual([]);
    expect(await pluginIds({ plugins: [] })).toEqual([]);
    expect(await pluginIds({})).toEqual([]);
  });

  it("assembles one start's list once, and a list that failed again on the next call", async () => {
    const config = { plugins: [pagesPlugin()] };
    expect(siteOperationList(config)).toBe(siteOperationList(config));

    // A plugin claiming a core noun is refused, naming it, each time it is asked.
    const claiming = {
      plugins: [
        definePlugin({
          name: CLAIMING,
          version: "1.0.0",
          nextly: ">=0.0.0",
          contributes: {
            operations: [
              {
                ...pagesOperations().exportPages,
                id: "jobs.audit",
                command: ["jobs", "audit"],
                permission: {
                  kind: "own-data",
                  reason: "Reads only the plugin's own records.",
                },
              },
            ],
          },
        }),
      ],
    };
    const first = siteOperationList(claiming);
    expect(await problemsOf(first)).toEqual([
      expect.stringContaining(`plugin "${CLAIMING}"`),
    ]);
    const second = siteOperationList(claiming);
    expect(second).not.toBe(first);
    expect(await problemsOf(second)).toHaveLength(1);
  });
});
