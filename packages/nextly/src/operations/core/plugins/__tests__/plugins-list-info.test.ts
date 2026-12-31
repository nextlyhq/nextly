/**
 * `nextly plugins list` and `nextly plugins info <name>`, run through the real program as the
 * operations the list builds them from: the plugins the project's configuration registers, as a
 * table with a count and the next page, and one plugin's details; each as one JSON document under
 * `--json`; and a plugin no one registers refused with `PLUGIN_NOT_FOUND`, exit 1.
 *
 * The configuration is the loader's answer and the plugins its fold's, both stubbed, so what is
 * under test is the command: what it reads back, how it pages, what it prints and how it ends.
 *
 * What would separate a correct command from a plausible broken one: a page that drops or repeats
 * a plugin across `--after`; a count that names the page as the whole; a list whose `--json`
 * carries anything but the one document; an unknown name or cursor that ends 0 with nothing
 * printed; details that leave out the manifest an operator reviews before installing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  asPerson,
  commandPathOf,
  createProgram,
  firstNonBlankLine,
  wrongFirstLine,
} from "../../../../cli/__tests__/helpers/startup-checks";
import type { PluginInfo } from "../../../../plugins/plugin-introspection";
import { runProgram } from "../../__tests__/run-program";
import { PLUGINS_OPERATIONS } from "../index";
import { pluginInfoLines } from "../introspection";

/** The plugins the stubbed fold answers with, in the order the configuration registers them. */
const registered = vi.hoisted(() => ({ infos: [] as PluginInfo[] }));

vi.mock("../../../../cli/utils/config-loader", async original => ({
  ...(await original<object>()),
  loadConfig: () => Promise.resolve({ config: { plugins: [] } }),
}));

vi.mock("../../../../plugins/plugin-introspection", async original => ({
  ...(await original<object>()),
  collectPluginInfo: () => registered.infos,
}));

function info(overrides: Partial<PluginInfo> = {}): PluginInfo {
  return {
    name: "@nextlyhq/plugin-form-builder",
    version: "2.0.0",
    nextly: "^1.0.0",
    enabled: true,
    dependsOn: [],
    optionalDependsOn: [],
    collections: ["forms", "form-submissions"],
    singles: [],
    fieldGroups: [],
    permissions: ["export-submissions"],
    events: ["nextlyhq-plugin-form-builder.submitted"],
    principalKinds: [],
    routeCount: 1,
    adminMenuCount: 1,
    adminPageCount: 1,
    hasSettings: true,
    renamed: {},
    parts: [],
    manifest: {
      outbound: [],
      rawSql: false,
      completesLogins: false,
      issuesAiAppPasses: false,
      secrets: [],
      provides: [],
      requires: {},
    },
    ...overrides,
  };
}

const FORMS = info();
const ACME = info({
  name: "@acme/x",
  version: "0.3.1",
  enabled: false,
  collections: [],
  permissions: [],
  routeCount: 0,
});
const SEO = info({
  name: "@nextlyhq/plugin-seo",
  version: "1.4.0",
  collections: ["redirects"],
  permissions: ["manage-seo", "read-seo-report"],
  routeCount: 3,
});

beforeEach(() => {
  vi.stubEnv("NEXTLY_OUTPUT", undefined);
  vi.stubEnv("NEXTLY_TELEMETRY_DISABLED", "1");
  registered.infos = [FORMS, ACME, SEO];
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** The lines `nextly <args>` wrote to standard output, once it ended with 0. */
async function printed(args: readonly string[]): Promise<string[]> {
  const run = await runProgram(args);
  expect(run.code, run.stderr).toBe(0);
  return run.stdout.split("\n").filter(line => line !== "");
}

/** The one JSON document `nextly <args>` wrote to standard output, and how the run ended. */
async function documentOf(args: readonly string[]) {
  const run = await runProgram([...args, "--json"]);
  const lines = run.stdout.split("\n").filter(line => line !== "");
  expect(lines, run.stderr).toHaveLength(1);
  return {
    code: run.code,
    document: JSON.parse(lines[0] ?? "") as Record<string, unknown>,
  };
}

describe("nextly plugins list", () => {
  it("prints each registered plugin as a table row, in the order registered, with the count", async () => {
    expect(await printed(["plugins", "list"])).toEqual([
      "name                           version  enabled  collections  routes  permissions",
      "─────────────────────────────  ───────  ───────  ───────────  ──────  ───────────",
      "@nextlyhq/plugin-form-builder  2.0.0    yes      2            1       1",
      "@acme/x                        0.3.1    no       0            0       0",
      "@nextlyhq/plugin-seo           1.4.0    yes      1            3       2",
      "3 of 3.",
    ]);
  });

  it("pages with --limit and --after, naming the command that gets the next page", async () => {
    const first = await printed(["plugins", "list", "--limit", "2"]);
    expect(first.at(-1)).toBe(
      "2 of 3. Next page: nextly plugins list --no-color --limit 2 --after @acme/x"
    );
    expect(first.slice(2, 4).map(row => row.split(" ")[0])).toEqual([
      "@nextlyhq/plugin-form-builder",
      "@acme/x",
    ]);
    const second = await printed([
      "plugins",
      "list",
      "--limit",
      "2",
      "--after",
      "@acme/x",
    ]);
    expect(second.slice(2, -1).map(row => row.split(" ")[0])).toEqual([
      "@nextlyhq/plugin-seo",
    ]);
    expect(second.at(-1)).toBe("1 of 3.");
  });

  it("says no plugin is registered, and ends with 0, in a project that registers none", async () => {
    registered.infos = [];
    expect(await printed(["plugins", "list"])).toEqual([
      "No plugins registered.",
    ]);
  });

  it("refuses a cursor that names no registered plugin, exit 1", async () => {
    const run = await runProgram(["plugins", "list", "--after", "@acme/gone"]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("PLUGIN_NOT_FOUND");
    expect(run.stderr).toContain('Plugin "@acme/gone" not found.');
  });

  it("writes one document under --json: each plugin's counts and where the page ended", async () => {
    const { code, document } = await documentOf(["plugins", "list"]);
    expect(code).toBe(0);
    expect(document).toMatchObject({
      schema: "nextly.plugins.list/1",
      command: "plugins list",
      ok: true,
      exitCode: 0,
      errors: [],
      result: {
        items: [
          {
            name: "@nextlyhq/plugin-form-builder",
            version: "2.0.0",
            enabled: true,
            collections: 2,
            routes: 1,
            permissions: 1,
          },
          {
            name: "@acme/x",
            version: "0.3.1",
            enabled: false,
            collections: 0,
            routes: 0,
            permissions: 0,
          },
          {
            name: "@nextlyhq/plugin-seo",
            version: "1.4.0",
            enabled: true,
            collections: 1,
            routes: 3,
            permissions: 2,
          },
        ],
        meta: { limit: 3, next: null, total: 3, truncated: false },
      },
    });
  });

  it("gives only the fields asked for with --fields", async () => {
    const { document } = await documentOf([
      "plugins",
      "list",
      "--fields",
      "name,version",
    ]);
    expect(document.result).toMatchObject({
      items: [
        { name: "@nextlyhq/plugin-form-builder", version: "2.0.0" },
        { name: "@acme/x", version: "0.3.1" },
        { name: "@nextlyhq/plugin-seo", version: "1.4.0" },
      ],
    });
    const items = (document.result as { items: object[] }).items;
    expect(items.map(item => Object.keys(item).sort())).toEqual([
      ["name", "version"],
      ["name", "version"],
      ["name", "version"],
    ]);
  });
});

describe("nextly plugins list at a terminal", () => {
  // A terminal's text, in color: the table, then the count and the next page's command. Read from
  // the operation's own text, as the runner hands it a terminal's style.
  it("prints the table in color with the count and the next page", () => {
    const list = PLUGINS_OPERATIONS.find(op => op.id === "plugins.list");
    const text = list?.text?.(
      {
        items: [
          {
            name: "@nextlyhq/plugin-form-builder",
            version: "2.0.0",
            enabled: true,
            collections: 2,
            routes: 1,
            permissions: 1,
          },
        ],
        meta: {
          limit: 1,
          next: "@nextlyhq/plugin-form-builder",
          total: 3,
          truncated: false,
        },
      },
      { color: true, again: ["plugins", "list", "--limit", "1"] }
    );
    // Escape codes spelled out: bold column names, a dim rule, plain rows, and the next page's
    // command in cyan after the count.
    const ESC = "\u001b";
    expect(text).toEqual([
      `${ESC}[1mname                           version  enabled  collections  routes  permissions${ESC}[22m`,
      `${ESC}[2m─────────────────────────────  ───────  ───────  ───────────  ──────  ───────────${ESC}[22m`,
      "@nextlyhq/plugin-form-builder  2.0.0    yes      2            1       1",
      `1 of 3. Next page: ${ESC}[36mnextly plugins list --limit 1 --after @nextlyhq/plugin-form-builder${ESC}[39m`,
    ]);
  });
});

describe("nextly plugins info", () => {
  it("prints one plugin's details, found by its package name", async () => {
    const lines = await printed(["plugins", "info", "@nextlyhq/plugin-seo"]);
    expect(lines.slice(0, 5)).toEqual([
      "@nextlyhq/plugin-seo",
      "────────────────────",
      "  version: 1.4.0",
      "  nextly: ^1.0.0",
      "  enabled: yes",
    ]);
    expect(lines).toContain("  permissions: 2");
    expect(lines).toContain("  • read-seo-report");
  });

  it("finds a plugin by its admin slug", async () => {
    const lines = await printed(["plugins", "info", "nextlyhq-plugin-seo"]);
    expect(lines[0]).toBe("@nextlyhq/plugin-seo");
  });

  it("refuses a name no plugin has, exit 1, and says so in the one document under --json", async () => {
    const run = await runProgram(["plugins", "info", "@acme/gone"]);
    expect(run.code).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("PLUGIN_NOT_FOUND");

    const { code, document } = await documentOf([
      "plugins",
      "info",
      "@acme/gone",
    ]);
    expect(code).toBe(1);
    expect(document).toMatchObject({
      schema: "nextly.plugins.info/1",
      ok: false,
      exitCode: 1,
      result: null,
      errors: [{ code: "PLUGIN_NOT_FOUND" }],
    });
  });

  it("writes the plugin's whole declaration under --json", async () => {
    const { code, document } = await documentOf([
      "plugins",
      "info",
      "@nextlyhq/plugin-form-builder",
    ]);
    expect(code).toBe(0);
    expect(document).toMatchObject({
      schema: "nextly.plugins.info/1",
      ok: true,
      result: FORMS,
    });
  });
});

describe("the first line each prints", () => {
  // The start-up timing stops each command at its first line and holds it to the one the command
  // declares (`wrongFirstLine`), as a person's run: no coding agent's hint before it. Both read
  // the project's configuration, so both say so first, on standard error, whatever they answer:
  // a list, an empty list, a page, a plugin's details, and a name no plugin has.
  beforeEach(() => {
    const person = asPerson(process.env);
    for (const key of Object.keys(process.env)) {
      if (!(key in person)) vi.stubEnv(key, undefined);
    }
  });

  it.each([
    ["a list", ["plugins", "list"], [FORMS, ACME, SEO]],
    ["an empty list", ["plugins", "list"], []],
    ["a page", ["plugins", "list", "--limit", "1"], [FORMS, ACME, SEO]],
    ["a plugin's details", ["plugins", "info", "@acme/x"], [FORMS, ACME, SEO]],
    ["a name no plugin has", ["plugins", "info", "first-line-plugin"], []],
  ] as const)("is the line it declares, for %s", async (_case, args, infos) => {
    registered.infos = [...infos];
    const run = await runProgram(args);
    const line = firstNonBlankLine(run.stderr);
    const program = createProgram();
    expect(
      wrongFirstLine(program, commandPathOf(program, [...args]), line)
    ).toBeUndefined();
    // Never on standard output, which holds the answer alone.
    expect(line).toBe("Reading this project's plugins...");
    expect(run.stdout).not.toContain(line);
  });
});

/** `key: value` pairs of `lines`, as `pluginInfoLines` writes them without color. */
function keyValues(lines: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    lines.flatMap(line => {
      const found = /^ {2}([^:•]+): (.*)$/.exec(line);
      return found === null ? [] : [[found[1], found[2]]];
    })
  );
}

/** The `• value` lines of `lines`, by their value. */
function items(lines: readonly string[]): string[] {
  return lines.flatMap(line => {
    const found = /^ {2}• (.*)$/.exec(line);
    return found === null ? [] : [found[1] ?? ""];
  });
}

describe("pluginInfoLines", () => {
  it("says a plugin declares no schemaVersion rather than leaving it out", () => {
    expect(keyValues(pluginInfoLines(info(), false)).schemaVersion).toBe(
      "not declared"
    );
  });

  it("prints key/value details and itemized contributions", () => {
    const lines = pluginInfoLines(
      info({ renamed: { forms: "contact-forms" } }),
      false
    );
    expect(lines[0]).toBe("@nextlyhq/plugin-form-builder");
    const kv = keyValues(lines);
    expect(kv.version).toBe("2.0.0");
    expect(kv.enabled).toBe("yes");
    expect(kv.renamed).toBe("forms→contact-forms");
    expect(kv["settings page"]).toBe("yes");
    expect(items(lines)).toContain("export-submissions");
  });

  it("lists the kinds of signed-in person a plugin registers", () => {
    const lines = pluginInfoLines(
      info({ principalKinds: ["acme-accounts:account"] }),
      false
    );
    expect(keyValues(lines)["signed-in kinds"]).toBe("1");
    expect(items(lines)).toContain("acme-accounts:account");
  });

  it("prints the manifest an operator reviews before installing", () => {
    const lines = pluginInfoLines(
      info({
        manifest: {
          outbound: ["api.stripe.com"],
          timeoutSeconds: 120,
          rawSql: true,
          completesLogins: true,
          issuesAiAppPasses: false,
          secrets: ["apiKey"],
          provides: ["acme/payments"],
          requires: { "acme/webhooks": ">=2.0.0" },
          schemaVersion: 3,
        },
      }),
      false
    );
    const kv = keyValues(lines);
    expect(kv["raw SQL"]).toBe("declared");
    // Beside the hosts it applies to, since a raised limit is reach too.
    expect(kv["outbound time limit"]).toBe("120 seconds");
    expect(kv.schemaVersion).toBe("3");
    expect(kv["finishes logins"]).toBe("declared");
    expect(items(lines)).toEqual(
      expect.arrayContaining([
        "api.stripe.com",
        "apiKey",
        "acme/payments",
        "acme/webhooks >=2.0.0",
      ])
    );
  });

  it("prints no outbound time limit for a plugin the summary gives none", () => {
    expect(keyValues(pluginInfoLines(info(), false))).not.toHaveProperty(
      "outbound time limit"
    );
  });
});
