/**
 * `nextly plugins search [words]` lists Nextly's own plugins from the catalogue this release
 * ships, each with its tier and whether it fits this site, and ends with the line saying plugins
 * made by other people aren't listed yet. Run through the real program, as the operation the list
 * builds it from.
 *
 * This Nextly is held at 0.0.2-alpha.80, so the plugins whose declarations take the release's
 * floor (SEO, Page Builder, AI; 0.0.2-alpha.88 or later) don't fit and Forms (from alpha.21) and MCP (from alpha.65) do: a
 * search must hide the first three until `--all`, and say why when it shows them. Nothing may
 * reach the network: `fetch` and the registry client throw, and the answer is the same.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PLUGIN_CATALOGUE } from "../../../../plugins/catalogue/catalogue";
import { runProgram } from "../../__tests__/run-program";
import { PLUGINS_OPERATIONS, PLUGINS_SEARCH_CLOSING_LINE } from "../index";

vi.mock("../../../../plugins/core-version", () => ({
  getCoreVersion: () => "0.0.2-alpha.80",
}));

// The one client in the CLI that asks the npm registry, made to fail if anything asks it.
vi.mock("../../../../cli/commands/upgrade-packages/registry-releases", () => {
  throw new Error("the registry client was loaded");
});

/**
 * The Nextly floor a catalogue plugin declares, read from the catalogue the release stamps, so
 * these expectations hold at every version.
 */
function coreOf(shortName: string): string {
  const declaration = PLUGIN_CATALOGUE.find(
    entry => entry.shortName === shortName
  )?.declaration;
  if (declaration?.kind !== "declared") {
    throw new Error(`the catalogue's ${shortName} has no declaration`);
  }
  return declaration.declaration.core;
}

/** Any use of the network ends the test. */
const fetchSpy = vi.fn(() => {
  throw new Error("fetch was called");
});

beforeEach(() => {
  vi.stubGlobal("fetch", fetchSpy);
  vi.stubEnv("DB_DIALECT", "sqlite");
  vi.stubEnv("NEXTLY_OUTPUT", undefined);
  vi.stubEnv("NEXTLY_TELEMETRY_DISABLED", "1");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fetchSpy.mockClear();
});

/** The lines `nextly <args>` wrote to standard output, once it ended with 0. */
async function printed(args: readonly string[]): Promise<string[]> {
  const run = await runProgram(args);
  expect(run.code, run.stderr).toBe(0);
  return run.stdout.split("\n").filter(line => line !== "");
}

describe("nextly plugins search", () => {
  it("lists the plugins that fit, with their tier, and says how many were left out", async () => {
    const lines = await printed(["plugins", "search"]);
    expect(lines).toEqual([
      "forms · @nextlyhq/plugin-form-builder · Official · fits this site",
      "  Visual form builder plugin for Nextly with Code-First and Schema Builder support",
      expect.stringMatching(
        /^mcp · @nextlyhq\/plugin-mcp · Official · fits this site$/
      ),
      expect.stringMatching(/^ {2}Serves a Model Context Protocol endpoint/),
      "Add one with: nextly plugins add <short name>",
      "3 plugins that don't fit this site were left out; --all shows them.",
      PLUGINS_SEARCH_CLOSING_LINE,
    ]);
  });

  it("matches the words in any case, hiding a plugin that doesn't fit until --all shows it with why", async () => {
    expect(await printed(["plugins", "search", "SEO"])).toEqual([
      "1 plugin that doesn't fit this site was left out; --all shows it.",
      PLUGINS_SEARCH_CLOSING_LINE,
    ]);
    expect(await printed(["plugins", "search", "SEO", "--all"])).toEqual([
      "seo · @nextlyhq/plugin-seo · Official · doesn't fit this site",
      "  First-party SEO plugin for Nextly: adds an SEO meta field group to content collections",
      `  It needs Nextly ${coreOf("seo")}, and this site has 0.0.2-alpha.80.`,
      "Add one with: nextly plugins add <short name>",
      PLUGINS_SEARCH_CLOSING_LINE,
    ]);
  });

  it("says when no plugin of Nextly's matches, and still ends with the closing line", async () => {
    expect(await printed(["plugins", "search", "no-such-plugin"])).toEqual([
      "No Official or Labs plugin matches these words.",
      PLUGINS_SEARCH_CLOSING_LINE,
    ]);
  });

  it("reaches no network: fetch and the registry client are never used", async () => {
    const lines = await printed(["plugins", "search", "--all"]);
    expect(fetchSpy).not.toHaveBeenCalled();
    // Every plugin of the catalogue, from the catalogue alone.
    expect(lines.filter(line => line.includes(" · Official · "))).toEqual([
      expect.stringMatching(/^seo · /),
      expect.stringMatching(/^forms · /),
      expect.stringMatching(/^page-builder · /),
      expect.stringMatching(/^mcp · /),
      expect.stringMatching(/^ai · /),
    ]);
    expect(lines.at(-1)).toBe(PLUGINS_SEARCH_CLOSING_LINE);
  });
});

describe("an archived Labs plugin in the search's text", () => {
  it("is marked Archived beside its tier, with the reason under its one line", () => {
    const search = PLUGINS_OPERATIONS.find(
      operation => operation.id === "plugins.search"
    );
    const lines = search?.text?.(
      {
        plugins: [
          {
            package: "@nextly-labs/charts",
            shortName: "charts",
            tier: "labs",
            description: "Charts on a page",
            archived: { reason: "Nextly's own charts do this now." },
            fits: true,
            add: "nextly plugins add charts",
          },
        ],
        leftOut: 0,
      },
      { color: false, again: [] }
    );
    expect(lines?.slice(0, 3)).toEqual([
      "charts · @nextly-labs/charts · Labs · Experimental · Archived · fits this site",
      "  Charts on a page",
      "  Archived: Nextly's own charts do this now. It can't be added.",
    ]);
  });
});
