/**
 * `nextly plugins search [words]`: Nextly's own plugins, Official and Labs, from the catalogue
 * this release ships, each with its tier and whether it fits this site.
 *
 * Project work: it reads the catalogue, the project's configuration (for the plugins it already
 * registers) and the environment's database setting, and never the site's data. It reaches no
 * network, the npm registry included, so it gives the same answer offline. Plugins made by other
 * people are never searched; the list ends by saying how to add one by its package name.
 *
 * The group also holds `nextly plugins list` and `nextly plugins info <name>`, the plugins the
 * project registers (`./introspection`).
 *
 * @module operations/core/plugins
 * @experimental
 */
import { z } from "zod";

import type {
  PluginSearchEntry,
  PluginSearchResult,
} from "../../../plugins/catalogue/search";
import { PLUGIN_TIER_LABELS } from "../../../plugins/catalogue/tier";
import { defineOperation, type OperationDefinition } from "../../definition";

import { PLUGINS_INTROSPECTION_OPERATIONS } from "./introspection";

/** The line every search ends with, as one sentence so it is said the same everywhere. */
export const PLUGINS_SEARCH_CLOSING_LINE =
  "Plugins made by other people aren't listed here yet. Add one by its full package name: nextly plugins add <package name>";

/** What a search takes: the words typed after the command, and `--all`. */
const INPUT = z.object({
  words: z
    .array(z.string())
    .default([])
    .describe("Words to match in a plugin's name, package or one line"),
  all: z
    .boolean()
    .default(false)
    .describe("List the plugins that don't fit this site too"),
});

/** One plugin as `--json` carries it. */
const ENTRY = z.object({
  package: z.string(),
  shortName: z.string(),
  tier: z.enum(["official", "labs", "community"]),
  description: z.string(),
  fits: z.boolean(),
  whyNot: z.array(z.string()).optional(),
  add: z.string(),
  /** Only on an archived Labs plugin, which `nextly plugins add` refuses. */
  archived: z.object({ reason: z.string() }).optional(),
});

/** What a search answers: its `--json` result, `nextly.plugins.search/1`. */
const OUTPUT = z.object({
  plugins: z.array(ENTRY),
  leftOut: z.number().int(),
});

/**
 * A plugin's first line: its short name, package, tier, the Archived mark on an archived Labs
 * plugin, and its fit, joined by dots; the fit stays last on the line.
 */
function headLine(entry: PluginSearchEntry): string {
  return [
    entry.shortName,
    entry.package,
    PLUGIN_TIER_LABELS[entry.tier],
    ...(entry.archived === undefined ? [] : ["Archived"]),
    entry.fits ? "fits this site" : "doesn't fit this site",
  ].join(" · ");
}

/** Why an archived plugin was archived, and that it can't be added; nothing for any other. */
function archivedLines(entry: PluginSearchEntry): string[] {
  return entry.archived === undefined
    ? []
    : [`  Archived: ${entry.archived.reason} It can't be added.`];
}

/** The sentence about the plugins left out, or none when nothing was. */
function leftOutLines(leftOut: number): string[] {
  if (leftOut === 0) return [];
  return leftOut === 1
    ? ["1 plugin that doesn't fit this site was left out; --all shows it."]
    : [
        `${leftOut} plugins that don't fit this site were left out; --all shows them.`,
      ];
}

/** The lines a person reads: each plugin, how to add one, what was left out, and the closing line. */
function searchLines(result: PluginSearchResult): string[] {
  const plugins = result.plugins.flatMap(entry => [
    headLine(entry),
    `  ${entry.description}`,
    ...archivedLines(entry),
    ...(entry.whyNot ?? []).map(reason => `  ${reason}`),
  ]);
  // A search that matched nothing says so; one whose matches were all left out says only that.
  const none =
    result.plugins.length === 0 && result.leftOut === 0
      ? ["No Official or Labs plugin matches these words."]
      : [];
  const add =
    result.plugins.length > 0
      ? ["Add one with: nextly plugins add <short name>"]
      : [];
  return [
    ...plugins,
    ...none,
    ...add,
    ...leftOutLines(result.leftOut),
    PLUGINS_SEARCH_CLOSING_LINE,
  ];
}

const pluginsSearchOperation = defineOperation({
  id: "plugins.search",
  version: 1,
  command: ["plugins", "search"],
  aliases: [],
  summary: "List Nextly's Official and Labs plugins, and whether each fits",
  description:
    "Lists Nextly's own plugins (Official and Labs) from the catalogue this release ships, those the words match in a plugin's short name, package name or one line, each with its tier, whether it fits this site (its Nextly version, database and plugins) and why not, and the command that adds it. Plugins that don't fit are left out unless `all` is set. Reads only the catalogue, the project's configuration and the database setting; reaches no network, so it answers the same offline. Plugins made by other people are never listed; add one by its full package name.",
  input: INPUT,
  output: OUTPUT,
  level: "read",
  showsSiteData: false,
  effects: {
    destroys: false,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  doors: ["local"],
  permission: {
    kind: "project",
    reason:
      "Reads the plugin catalogue shipped with Nextly and the project's configuration, never the site's data.",
  },
  dryRun: false,
  long: false,
  positional: ["words"],
  examples: [
    { summary: "Every plugin that fits this site", input: {} },
    { summary: "Plugins about SEO", input: { words: ["seo"] } },
    {
      summary: "Every plugin, those that don't fit included",
      input: { all: true },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) => {
    // Loaded when it runs, so every other command starts without reading the catalogue; the
    // site is read by the loading `plugins list` and `info` use, from the configuration file
    // `--config` names where one is named.
    const [
      { loadPluginSiteFacts },
      { PLUGIN_CATALOGUE },
      { searchPluginCatalogue },
    ] = await Promise.all([
      import("../../../cli/commands/plugins"),
      import("../../../plugins/catalogue/catalogue"),
      import("../../../plugins/catalogue/search"),
    ]);
    const site = await loadPluginSiteFacts({ config: context.configPath });
    return searchPluginCatalogue(PLUGIN_CATALOGUE, input, site);
  },
  text: result => searchLines(result),
});

/** The plugins group, as core's list holds it. */
export const PLUGINS_OPERATIONS: readonly OperationDefinition[] = [
  pluginsSearchOperation,
  ...PLUGINS_INTROSPECTION_OPERATIONS,
];
