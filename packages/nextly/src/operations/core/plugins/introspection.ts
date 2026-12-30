/**
 * `nextly plugins list` and `nextly plugins info <name>`: the plugins the project's configuration
 * registers, each with what it contributes, and one plugin's details.
 *
 * Project work: both read the project's configuration and fold each plugin's declared
 * `contributes`, never running a plugin's `init` and never reading the site's data, so they run on
 * the person's machine with no database named or opened.
 *
 * @module operations/core/plugins/introspection
 * @experimental
 */
import pc from "picocolors";
import { z } from "zod";

import { listText } from "../../../cli/render/list-text";
import type { PluginInfo } from "../../../plugins/plugin-introspection";
import { defineOperation, type OperationPermission } from "../../definition";
import { LIST_PAGE_META } from "../list-page";

/** Why neither needs a permission: they read the project's configuration only. */
const PROJECT: OperationPermission = {
  kind: "project",
  reason:
    "Reads the plugins the project's configuration registers, never the site's data.",
};

/** Reads only, and the same answer twice. */
const READS = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
} as const;

/** A listed plugin's fields, in the order the table shows them. */
const LIST_FIELDS = [
  "name",
  "version",
  "enabled",
  "collections",
  "routes",
  "permissions",
] as const;

/**
 * What `plugins list` takes: the list flags every list takes. `after` is the name of the last
 * plugin on the page before, so the next page starts after it.
 */
const LIST_INPUT = z.object({
  limit: z.number().int().min(1).optional(),
  after: z.string().min(1).optional(),
  all: z.boolean().optional(),
  fields: z.array(z.enum(LIST_FIELDS)).optional(),
});

/** One plugin as the list carries it: its counts, as the table shows them. */
const LIST_ITEM = z.object({
  name: z.string(),
  version: z.string(),
  enabled: z.boolean(),
  /** How many collections it owns. */
  collections: z.number().int(),
  /** How many HTTP routes it contributes (none while it is disabled). */
  routes: z.number().int(),
  /** How many permissions of its own it declares. */
  permissions: z.number().int(),
});

/** What `plugins list` answers: its `--json` result, `nextly.plugins.list/1`. */
const LIST_OUTPUT = z.object({
  items: z.array(LIST_ITEM.partial()),
  meta: LIST_PAGE_META,
});

type ListItem = z.output<typeof LIST_ITEM>;

/** A plugin as the list carries it. */
function listItemOf(info: PluginInfo): ListItem {
  return {
    name: info.name,
    version: info.version,
    enabled: info.enabled,
    collections: info.collections.length,
    routes: info.routeCount,
    permissions: info.permissions.length,
  };
}

/** `item` with only `fields`, or whole where none were asked for. */
function picked(
  item: ListItem,
  fields: readonly (typeof LIST_FIELDS)[number][] | undefined
): Partial<ListItem> {
  if (fields === undefined) return item;
  return Object.fromEntries(
    fields.map(field => [field, item[field]])
  ) as Partial<ListItem>;
}

/**
 * One page of `infos`, in the order the configuration registers them: from after the plugin
 * `after` names, at most `limit` of them (all of them where no limit is given, as the list has
 * always shown). A name no plugin has is refused as a plugin not found.
 */
async function pageOf(
  infos: readonly PluginInfo[],
  input: z.output<typeof LIST_INPUT>
): Promise<{ page: PluginInfo[]; limit: number; next: string | null }> {
  let from = 0;
  if (input.after !== undefined) {
    const at = infos.findIndex(info => info.name === input.after);
    if (at === -1) {
      const { pluginNotFound } = await import(
        "../../../cli/errors/areas/plugins"
      );
      throw pluginNotFound(input.after);
    }
    from = at + 1;
  }
  const rest = infos.slice(from);
  const limit =
    input.all === true || input.limit === undefined ? rest.length : input.limit;
  const page = rest.slice(0, limit);
  const last = page.at(-1);
  return {
    page,
    limit,
    next: rest.length > page.length && last !== undefined ? last.name : null,
  };
}

/** A listed plugin as a table row shows it: `enabled` as yes or no. */
function rowOf(item: Partial<ListItem>): Record<string, unknown> {
  return item.enabled === undefined
    ? item
    : { ...item, enabled: item.enabled ? "yes" : "no" };
}

const pluginsListOperation = defineOperation({
  id: "plugins.list",
  version: 1,
  command: ["plugins", "list"],
  aliases: [],
  summary: "List installed plugins and their contributions",
  description:
    "Lists the plugins the project's configuration registers, in the order it registers them: each one's name, version, whether it is enabled, and how many collections, HTTP routes and permissions of its own it contributes. Read from each plugin's declaration, never by running it, and from the project's configuration only; reaches no database and changes nothing. `plugins info` gives one plugin's details.",
  input: LIST_INPUT,
  output: LIST_OUTPUT,
  level: "read",
  showsSiteData: false,
  effects: READS,
  doors: ["local"],
  permission: PROJECT,
  dryRun: false,
  long: false,
  examples: [{ summary: "The plugins this project registers", input: {} }],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) => {
    // Loaded when it runs, so every other command starts without reading the configuration code.
    const { loadPluginInfos } = await import("../../../cli/commands/plugins");
    // The configuration file `--config` names, where one is named.
    const infos = await loadPluginInfos({ config: context.configPath });
    const { page, limit, next } = await pageOf(infos, input);
    return {
      items: page.map(info => picked(listItemOf(info), input.fields)),
      meta: {
        limit,
        next,
        total: infos.length,
        truncated: false,
      },
    };
  },
  text: (result, style) => {
    if (result.items.length === 0 && result.meta.next === null) {
      return ["No plugins registered."];
    }
    return listText({
      items: result.items.map(rowOf),
      columns: LIST_FIELDS.filter(field =>
        result.items.some(item => field in item)
      ),
      page: result.meta,
      command: style.again,
      color: style.color,
    });
  },
});

/** What `plugins info` takes: the plugin, by its name or its admin slug. */
const INFO_INPUT = z.object({
  name: z
    .string()
    .min(1)
    .describe("The plugin's package name, or its admin slug"),
});

/** One plugin's details: its `--json` result, `nextly.plugins.info/1`. */
const INFO_OUTPUT = z.object({
  name: z.string(),
  version: z.string(),
  /** The Nextly versions it declares it runs on. */
  nextly: z.string(),
  enabled: z.boolean(),
  dependsOn: z.array(z.string()),
  optionalDependsOn: z.array(z.string()),
  collections: z.array(z.string()),
  singles: z.array(z.string()),
  fieldGroups: z.array(z.string()),
  permissions: z.array(z.string()),
  events: z.array(z.string()),
  principalKinds: z.array(z.string()),
  routeCount: z.number().int(),
  adminMenuCount: z.number().int(),
  adminPageCount: z.number().int(),
  hasSettings: z.boolean(),
  renamed: z.record(z.string(), z.string()),
  /** Its optional parts, each on where `nextly.config.ts` lists the plugin for it. */
  parts: z.array(
    z.object({
      name: z.string(),
      on: z.boolean(),
      /** The line that turns the part on. */
      configLine: z.string().optional(),
      /** For a part that is off: whether `nextly migrate` follows the line. */
      needsMigrate: z.boolean().optional(),
    })
  ),
  manifest: z.object({
    outbound: z.array(z.string()),
    timeoutSeconds: z.number().optional(),
    rawSql: z.boolean(),
    completesLogins: z.boolean(),
    issuesAiAppPasses: z.boolean(),
    secrets: z.array(z.string()),
    provides: z.array(z.string()),
    requires: z.record(z.string(), z.string()),
    schemaVersion: z.number().optional(),
  }),
});

/**
 * The lines a person reads of one plugin: its name, each detail as `key: value`, and each list a
 * plugin contributes as its count with one line per value. A list it contributes nothing to is
 * left out; the manifest's facts are shown even when absent, so "declares none" reads differently
 * from a value left out.
 */
export function pluginInfoLines(info: PluginInfo, color: boolean): string[] {
  const paint = pc.createColors(color);
  const lines = [
    paint.bold(paint.cyan(info.name)),
    paint.gray("─".repeat(info.name.length)),
  ];
  const keyValue = (key: string, value: string): void => {
    lines.push(`  ${paint.gray(`${key}:`)} ${value}`);
  };
  const list = (label: string, values: readonly string[]): void => {
    if (values.length === 0) return;
    keyValue(label, String(values.length));
    for (const value of values) lines.push(`  ${paint.gray("•")} ${value}`);
  };
  keyValue("version", info.version);
  keyValue("nextly", info.nextly);
  keyValue("enabled", info.enabled ? "yes" : "no");
  if (info.dependsOn.length > 0)
    keyValue("dependsOn", info.dependsOn.join(", "));
  if (info.optionalDependsOn.length > 0) {
    keyValue("optionalDependsOn", info.optionalDependsOn.join(", "));
  }
  const renamed = Object.entries(info.renamed);
  if (renamed.length > 0) {
    keyValue(
      "renamed",
      renamed.map(([from, to]) => `${from}→${to}`).join(", ")
    );
  }
  list("collections", info.collections);
  list("singles", info.singles);
  list("field groups", info.fieldGroups);
  list("permissions", info.permissions);
  list("events", info.events);
  // Who besides staff the plugin lets sign in, which an operator weighs as they weigh its
  // permissions.
  list("signed-in kinds", info.principalKinds);
  keyValue("routes", String(info.routeCount));
  keyValue("admin menu items", String(info.adminMenuCount));
  keyValue("admin pages", String(info.adminPageCount));
  keyValue("settings page", info.hasSettings ? "yes" : "no");
  // Beside what it brings today: what one line in the configuration would add.
  for (const part of info.parts) {
    const until =
      part.on || part.configLine === undefined
        ? ""
        : `; to turn it on, add this line to nextly.config.ts${part.needsMigrate === true ? " and run nextly migrate before the next start" : ""}: ${part.configLine}`;
    keyValue(`part ${part.name}`, `${part.on ? "on" : "off"}${until}`);
  }
  // The manifest, which is what an operator reviews before installing: a reach the plugin
  // declared but nobody can see is not reviewable.
  const { manifest } = info;
  list("outbound hosts", manifest.outbound);
  // Beside the hosts it applies to: how long a request to them may be held.
  if (manifest.timeoutSeconds !== undefined) {
    keyValue("outbound time limit", `${manifest.timeoutSeconds} seconds`);
  }
  keyValue("raw SQL", manifest.rawSql ? "declared" : "no");
  keyValue("finishes logins", manifest.completesLogins ? "declared" : "no");
  keyValue(
    "issues AI-app passes",
    manifest.issuesAiAppPasses ? "declared" : "no"
  );
  keyValue(
    "schemaVersion",
    manifest.schemaVersion === undefined
      ? "not declared"
      : String(manifest.schemaVersion)
  );
  list("secret settings", manifest.secrets);
  list("provides", manifest.provides);
  list(
    "requires",
    Object.entries(manifest.requires).map(
      ([capability, range]) => `${capability} ${range}`
    )
  );
  return lines;
}

const pluginsInfoOperation = defineOperation({
  id: "plugins.info",
  version: 1,
  command: ["plugins", "info"],
  // The plugin is the word after the command: `nextly plugins info <name>`.
  positional: ["name"],
  aliases: [],
  summary:
    "Show one plugin's details (collections, permissions, routes, admin)",
  description:
    "Shows one plugin the project's configuration registers, found by its package name or its admin slug: its version, the Nextly versions it runs on, whether it is enabled, what it depends on, each collection, Single, field group, permission, event and kind of signed-in person it contributes, its routes and admin screens, each optional part with whether it is on and the line that turns it on, and what its manifest declares about its reach (outbound hosts and their time limit, raw SQL, finishing logins, secret settings, what it provides and requires). Read from its declaration, never by running it; reaches no database and changes nothing.",
  input: INFO_INPUT,
  output: INFO_OUTPUT,
  level: "read",
  showsSiteData: false,
  effects: READS,
  doors: ["local"],
  permission: PROJECT,
  dryRun: false,
  long: false,
  examples: [
    {
      summary: "One plugin's details",
      input: { name: "@nextlyhq/plugin-form-builder" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) => {
    const [{ loadPluginInfos }, { pluginAdminSlug }, { pluginNotFound }] =
      await Promise.all([
        import("../../../cli/commands/plugins"),
        import("../../../plugins/plugin-slug"),
        import("../../../cli/errors/areas/plugins"),
      ]);
    const infos = await loadPluginInfos({ config: context.configPath });
    // By its exact name first, then by its admin slug.
    const info =
      infos.find(each => each.name === input.name) ??
      infos.find(each => pluginAdminSlug(each.name) === input.name);
    if (info === undefined) throw pluginNotFound(input.name);
    return info;
  },
  text: (info, style) => pluginInfoLines(info, style.color),
});

/** `plugins list` and `plugins info`, as the plugins group holds them. */
export const PLUGINS_INTROSPECTION_OPERATIONS = [
  pluginsListOperation,
  pluginsInfoOperation,
] as const;
