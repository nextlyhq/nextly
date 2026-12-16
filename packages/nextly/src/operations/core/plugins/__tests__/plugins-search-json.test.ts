/**
 * The shape of `nextly plugins search --json`, stated here a second time and independently of the
 * operation's own output schema: one document named `nextly.plugins.search/1`, whose result holds
 * the plugins listed and how many were left out. Each plugin carries its package, short name,
 * tier, one line, whether it fits, why not where it doesn't (and only there), the command that
 * adds it, and on an archived Labs plugin (and only there) why it was archived. A field renamed,
 * dropped or added fails here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { PLUGIN_CATALOGUE } from "../../../../plugins/catalogue/catalogue";
import { runProgram } from "../../__tests__/run-program";

// Held below the AI plugin's floor (the release's, 0.0.2-alpha.88 or later), so the document carries a plugin that fits
// and one that doesn't.
vi.mock("../../../../plugins/core-version", () => ({
  getCoreVersion: () => "0.0.2-alpha.80",
}));

beforeEach(() => {
  vi.stubEnv("DB_DIALECT", "postgresql");
  vi.stubEnv("NEXTLY_TELEMETRY_DISABLED", "1");
});
afterEach(() => {
  vi.unstubAllEnvs();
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

/** A plugin that fits: no `whyNot`. */
const FITS = z.strictObject({
  package: z.string(),
  shortName: z.string(),
  tier: z.enum(["official", "labs"]),
  description: z.string(),
  fits: z.literal(true),
  add: z.string(),
  // Only on an archived Labs plugin, with why it was archived.
  archived: z.strictObject({ reason: z.string().min(1) }).optional(),
});

/** A plugin that doesn't fit: at least one reason why. */
const DOES_NOT_FIT = FITS.extend({
  fits: z.literal(false),
  whyNot: z.array(z.string()).min(1),
});

const DOCUMENT = z.object({
  schema: z.literal("nextly.plugins.search/1"),
  command: z.literal("plugins search"),
  ok: z.literal(true),
  exitCode: z.literal(0),
  result: z.strictObject({
    plugins: z.array(z.union([FITS, DOES_NOT_FIT])),
    leftOut: z.number().int().min(0),
  }),
  errors: z.array(z.unknown()).length(0),
});

/** The one document `nextly <args>` wrote, parsed against `DOCUMENT`. */
async function documentOf(args: readonly string[]) {
  const run = await runProgram(args);
  expect(run.code, run.stderr).toBe(0);
  const lines = run.stdout.split("\n").filter(line => line !== "");
  expect(lines).toHaveLength(1);
  return DOCUMENT.parse(JSON.parse(lines[0] ?? ""));
}

describe("nextly plugins search --json", () => {
  it("lists the fitting plugins, each with the command that adds it, and counts the rest", async () => {
    const { result } = await documentOf(["plugins", "search", "--json"]);
    expect(result.plugins.map(plugin => plugin.shortName)).toEqual([
      "forms",
      "mcp",
    ]);
    expect(result.plugins[0]).toEqual({
      package: "@nextlyhq/plugin-form-builder",
      shortName: "forms",
      tier: "official",
      description:
        "Visual form builder plugin for Nextly with Code-First and Schema Builder support",
      fits: true,
      add: "nextly plugins add forms",
    });
    expect(result.leftOut).toBe(3);
  });

  it("carries why a plugin doesn't fit under --all", async () => {
    const { result } = await documentOf([
      "plugins",
      "search",
      "plugin-ai",
      "--all",
      "--json",
    ]);
    expect(result).toEqual({
      plugins: [
        expect.objectContaining({
          shortName: "ai",
          fits: false,
          whyNot: [
            `It needs Nextly ${coreOf("ai")}, and this site has 0.0.2-alpha.80.`,
          ],
          add: "nextly plugins add ai",
        }),
      ],
      leftOut: 0,
    });
  });
});
