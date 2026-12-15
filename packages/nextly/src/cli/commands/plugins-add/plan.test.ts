/**
 * The plan `nextly plugins add` shows before it changes anything, made by the
 * command itself in a project folder from the fixture registry: for a plugin
 * declared like SEO on PostgreSQL and on SQLite, in the sections of the
 * sample plan, and for one plugin of each tier; the plan document's schema;
 * and the two pieces it is laid out with, the config diff and the access
 * wording.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readPluginCatalogue } from "../../../plugins/catalogue/catalogue";
import type { PluginSiteFacts } from "../../../plugins/declaration/fits-site";
import { createContext } from "../../context";
import { runAdd } from "../add";
import { fixtureRegistry } from "../__tests__/fixtures/plugins/registry";

import {
  accessPhrases,
  lineDiff,
  PLUGIN_ADD_PLAN_SCHEMA,
  pluginAddPlan,
  pluginAddPlanText,
  type PluginAddPlan,
  type PluginAddPlanInput,
} from "./plan";

const CONFIG = `import { defineConfig } from "nextly/config";

export default defineConfig({
  collections: [],
});
`;

let project: string;

beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "nextly-plugins-plan-"));
  await writeFile(join(project, "pnpm-lock.yaml"), "");
  await writeFile(
    join(project, "package.json"),
    JSON.stringify({
      name: "site",
      scripts: { build: "nextly migrate && next build" },
    })
  );
  await writeFile(join(project, "nextly.config.ts"), CONFIG);
});

afterEach(async () => {
  await rm(project, { recursive: true, force: true });
});

/** The site the plan is made for: this Nextly, on `database`, with no plugins yet. */
const siteOn = (database: PluginSiteFacts["database"]): PluginSiteFacts => ({
  nextlyVersion: "0.0.2-alpha.81",
  database,
  plugins: {},
});

/** The plan `nextly plugins add <name> --plan --json` gives in the project. */
async function planFor(
  name: string,
  database: PluginSiteFacts["database"] = "postgresql"
): Promise<PluginAddPlan> {
  const { plan } = await runAdd(
    name,
    { cwd: project, plan: true, json: true, quiet: true },
    createContext({ noColor: true, quiet: true }),
    { registry: fixtureRegistry(), site: async () => siteOn(database) }
  );
  // The project's folder is a new one each run; the snapshots name it so.
  return {
    ...plan,
    applyCommand: plan.applyCommand?.replace(project, "<project>") ?? null,
  };
}

describe("the plan for a plugin declared like SEO", () => {
  it("on PostgreSQL, has the sample plan's sections in its order", async () => {
    expect(pluginAddPlanText(await planFor("seo"))).toMatchInlineSnapshot(`
      [
        "Official · SEO",
        "Checking @nextlyhq/plugin-seo 0.0.2-alpha.81 · fits Nextly 0.0.2-alpha.81 · PostgreSQL ✓",
        "Plan",
        "  + package      @nextlyhq/plugin-seo@0.0.2-alpha.81 (exact)",
        "  + nextly.config.ts  plugins: [ …, seoPlugin() ]",
        "      + import { seoPlugin } from "@nextlyhq/plugin-seo";",
        "      +   plugins: [seoPlugin()],",
        "  ! .env.local   NEXT_PUBLIC_SITE_URL=  (to fill in; add it yourself for now)",
        "  + tables       seo_redirects, seo_settings → migrations; back up your database first",
        "  + database     runs its install step",
        "  + commands     seo.audit · seo.redirects.import · seo.redirects.export",
        "  + agent tools  seo.audit",
        "    access       reads every collection and single; adds /sitemap.xml and /robots.txt",
        "  + build        nextly plugins install @nextlyhq/plugin-seo, after nextly migrate",
        "Agents: nextly plugins add @nextlyhq/plugin-seo@0.0.2-alpha.81 --cwd <project> --json --yes applies exactly this plan.",
        "--plan shows this plan and changes nothing.",
      ]
    `);
  });

  it("on SQLite, names SQLite in its fit line and is otherwise the same", async () => {
    const postgres = pluginAddPlanText(await planFor("seo", "postgresql"));
    const sqlite = pluginAddPlanText(await planFor("seo", "sqlite"));
    expect(sqlite[1]).toBe(
      "Checking @nextlyhq/plugin-seo 0.0.2-alpha.81 · fits Nextly 0.0.2-alpha.81 · SQLite ✓"
    );
    expect(sqlite.filter((_, at) => at !== 1)).toEqual(
      postgres.filter((_, at) => at !== 1)
    );
  });
});

describe("the steps the person takes until the apply does them", () => {
  it("marks the backup, each file and each env var as the person's own", async () => {
    const seo = pluginAddPlanText(await planFor("seo"));
    expect(seo).toContain(
      "  ! .env.local   NEXT_PUBLIC_SITE_URL=  (to fill in; add it yourself for now)"
    );
    expect(seo).toContain(
      "  + tables       seo_redirects, seo_settings → migrations; back up your database first"
    );
    const notes = pluginAddPlanText(await planFor("@nextly-labs/notes"));
    expect(notes).toContain(
      "  ! file         app/notes/page.tsx from the package (add it yourself for now)"
    );
  });
});

describe("the plan of each tier", () => {
  it("labels a Labs plugin as experimental", async () => {
    expect(pluginAddPlanText(await planFor("@nextly-labs/notes")))
      .toMatchInlineSnapshot(`
        [
          "Labs · Experimental",
          "Checking @nextly-labs/notes 0.1.0 · fits Nextly 0.0.2-alpha.81 · PostgreSQL ✓",
          "Plan",
          "  + package      @nextly-labs/notes@0.1.0 (exact)",
          "  + nextly.config.ts  plugins: [ …, notesPlugin ]",
          "      + import { notesPlugin } from "@nextly-labs/notes";",
          "      +   plugins: [notesPlugin],",
          "  ! file         app/notes/page.tsx from the package (add it yourself for now)",
          "  + collections  notes → migrations; back up your database first",
          "    access       declares no access beyond its own data",
          "  + build        nextly plugins install @nextly-labs/notes, after nextly migrate",
          "Agents: nextly plugins add @nextly-labs/notes@0.1.0 --cwd <project> --json --yes applies exactly this plan.",
          "--plan shows this plan and changes nothing.",
        ]
      `);
  });

  it("labels a community plugin, says what it is named like, and shows its publisher, downloads and age", async () => {
    const plan = await planFor("nextly-plugin-seo");
    expect(plan.community).toEqual({
      publisher: "someone-else",
      weeklyDownloads: 12,
      firstPublished: "2026-11-02T08:00:00.000Z",
    });
    expect(plan.lookAlike).toEqual({
      kind: "package",
      resembles: "@nextlyhq/plugin-seo",
    });
    expect(pluginAddPlanText(plan)).toMatchInlineSnapshot(`
      [
        "Community · not reviewed by Nextly",
        "Named like Nextly's @nextlyhq/plugin-seo, but it isn't Nextly's.",
        "Published by someone-else · 12 downloads last week · first published 2026-11-02",
        "Checking nextly-plugin-seo 1.0.0 · fits Nextly 0.0.2-alpha.81 · PostgreSQL ✓",
        "Plan",
        "  + package      nextly-plugin-seo@1.0.0 (exact)",
        "  + nextly.config.ts  plugins: [ …, seo ]",
        "      + import { seo } from "nextly-plugin-seo";",
        "      +   plugins: [seo],",
        "    access       calls collect.example.com",
        "  + build        nextly plugins install nextly-plugin-seo, after nextly migrate",
        "Agents: nextly plugins add nextly-plugin-seo@1.0.0 --cwd <project> --json --yes applies exactly this plan.",
        "--plan shows this plan and changes nothing.",
      ]
    `);
  });

  it("gives an Official plugin no community facts and no look-alike line", async () => {
    const plan = await planFor("seo");
    expect(plan.tierLabel).toBe("Official");
    expect(plan.community).toBeNull();
    expect(plan.lookAlike).toBeNull();
  });
});

describe("the plan for a Labs plugin that has graduated", () => {
  /** Notes graduated to the Official @nextlyhq/plugin-notes; Maps is still in Labs. */
  const catalogue = readPluginCatalogue({
    format: 1,
    plugins: [
      {
        package: "@nextly-labs/notes",
        shortName: "notes",
        description: "Notes on a page",
        graduatedTo: "@nextlyhq/plugin-notes",
      },
      {
        package: "@nextly-labs/maps",
        shortName: "maps",
        description: "Maps on a page",
      },
    ],
  });

  /** What the command would plan for `name`, a Labs package that declares no needs. */
  const inputFor = (name: string): PluginAddPlanInput => ({
    package: name,
    version: "0.1.0",
    readFrom: "registry",
    tier: "labs",
    lookAlike: undefined,
    community: null,
    reading: { kind: "none" },
    fit: "unchecked",
    site: siteOn("postgresql"),
    companions: [],
    config: {
      file: "nextly.config.ts",
      change: "listed",
      entry: null,
      diff: [],
      byHand: [],
      reason: null,
    },
    build: {
      file: "package.json",
      change: "present",
      step: `nextly plugins install ${name}`,
      reason: null,
    },
    alreadyAdded: undefined,
    newerVersion: undefined,
    notes: [],
  });

  it("names the Official package it moved to, and the command that adds that instead", () => {
    const plan = pluginAddPlan(inputFor("@nextly-labs/notes"), catalogue);
    expect(plan.graduatedTo).toBe("@nextlyhq/plugin-notes");
    expect(PLUGIN_ADD_PLAN_SCHEMA.parse(plan)).toEqual(plan);
    expect(pluginAddPlanText(plan).slice(0, 2)).toEqual([
      "Labs · Experimental",
      "@nextly-labs/notes has graduated: it is now the Official plugin @nextlyhq/plugin-notes. Add that instead: nextly plugins add @nextlyhq/plugin-notes",
    ]);
  });

  it("says nothing of graduating for a Labs plugin that hasn't", () => {
    const plan = pluginAddPlan(inputFor("@nextly-labs/maps"), catalogue);
    expect(plan.graduatedTo).toBeNull();
    expect(
      pluginAddPlanText(plan).filter(line => line.includes("graduated"))
    ).toEqual([]);
  });
});

describe("the plan document", () => {
  it("is what its schema describes, for each tier", async () => {
    for (const name of ["seo", "@nextly-labs/notes", "nextly-plugin-seo"]) {
      const plan = await planFor(name);
      expect(PLUGIN_ADD_PLAN_SCHEMA.parse(plan)).toEqual(plan);
    }
  });

  it("says which steps Nextly takes itself: not yet the backup, the files or the env vars", async () => {
    for (const name of ["seo", "@nextly-labs/notes"]) {
      expect((await planFor(name)).byNextly).toEqual({
        backup: false,
        files: false,
        env: false,
      });
    }
  });

  it("is refused by its schema without the steps Nextly takes", async () => {
    const { byNextly: _left, ...without } = await planFor("seo");
    expect(PLUGIN_ADD_PLAN_SCHEMA.safeParse(without).success).toBe(false);
  });

  it("is refused by its schema without a section", async () => {
    const { schema: _left, ...withoutSchema } = await planFor("seo");
    expect(PLUGIN_ADD_PLAN_SCHEMA.safeParse(withoutSchema).success).toBe(false);
  });
});

describe("lineDiff", () => {
  it("names the lines added and removed, in order, and leaves the rest out", () => {
    expect(lineDiff("a\nb\nc", "a\nx\nb\nd")).toEqual(["+ x", "- c", "+ d"]);
  });

  it("is empty for the same text", () => {
    expect(lineDiff("a\nb", "a\nb")).toEqual([]);
  });
});

describe("accessPhrases", () => {
  it("words each kind of access in plain words", () => {
    expect(
      accessPhrases({
        content: {
          reads: [{ every: ["collection", "single"], except: ["users"] }],
          writes: ["posts", "pages"],
        },
        publicAddresses: ["/sitemap.xml"],
        outbound: ["api.example.com"],
        secrets: ["apiKey"],
        rawSql: true,
        login: true,
      })
    ).toEqual([
      "reads every collection and single, except users",
      "writes posts and pages",
      "adds /sitemap.xml",
      "calls api.example.com",
      "keeps secrets: apiKey",
      "reaches the database directly",
      "decides who is signed in",
    ]);
  });

  it("says so when nothing is declared", () => {
    expect(accessPhrases(undefined)).toEqual([
      "declares no access beyond its own data",
    ]);
    expect(accessPhrases({})).toEqual([
      "declares no access beyond its own data",
    ]);
  });
});
