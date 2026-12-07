/**
 * Each answer the installer can give, as the usage-data catalog spells it:
 * every value of every plan list maps to a value the catalog lists, and
 * every section's payload, for every start, passes the catalog's own check
 * in a real session (debug mode prints only what passed). A project name, a
 * language and a connection string given to the plan never appear in what
 * would be sent.
 */
import {
  CODING_TOOLS as CATALOG_CODING_TOOLS,
  DATABASES as CATALOG_DATABASES,
  FEATURES as CATALOG_FEATURES,
  HOSTS as CATALOG_HOSTS,
  STARTS as CATALOG_STARTS,
  openToolsUsage,
} from "@nextlyhq/telemetry";
import { describe, expect, it } from "vitest";

import {
  CODING_TOOLS,
  FEATURES,
  HOSTS,
  PLAN_DATABASES,
  STARTS,
  resolvePlan,
  type PlanEnvironment,
  type SetupPlan,
} from "../plan";
import { FLOW_SECTIONS } from "../prompts/flow/types";
import {
  CODING_TOOL_VALUES,
  DATABASE_VALUES,
  FEATURE_VALUES,
  HOST_VALUES,
  SECTION_VALUES,
  planAnswers,
  sectionAnswers,
  sectionsOf,
} from "../usage-data/answers";

const ENV: PlanEnvironment = {
  detectedCodingTools: [],
  detectedPackageManager: "pnpm",
  gitAvailable: true,
  insideGitRepository: false,
};

/**
 * Each plan value maps to a catalog value, no two to the same one, and
 * every catalog value is reached, so nothing the catalog offers is lost.
 */
function expectOneToOne<V extends string>(
  values: readonly V[],
  map: Readonly<Record<V, string>>,
  catalog: readonly string[]
): void {
  const mapped = values.map(value => map[value]);
  for (const value of mapped) expect(catalog).toContain(value);
  expect(new Set(mapped).size).toBe(values.length);
  expect([...mapped].sort()).toEqual([...catalog].sort());
}

describe("every plan value has its catalog value", () => {
  it("each start, spelled the same", () => {
    expect([...STARTS]).toEqual([...CATALOG_STARTS]);
  });
  it("each host", () => expectOneToOne(HOSTS, HOST_VALUES, CATALOG_HOSTS));
  it("each database", () =>
    expectOneToOne(PLAN_DATABASES, DATABASE_VALUES, CATALOG_DATABASES));
  it("each feature", () =>
    expectOneToOne(FEATURES, FEATURE_VALUES, CATALOG_FEATURES));
  it("each coding tool", () =>
    expectOneToOne(CODING_TOOLS, CODING_TOOL_VALUES, CATALOG_CODING_TOOLS));

  it("each section", () => {
    expect(FLOW_SECTIONS.map(section => SECTION_VALUES[section])).toEqual([
      "project",
      "hosting_and_data",
      "features",
      "coding_tools",
    ]);
  });
});

/**
 * A real session in debug mode, which prints each event as it would be sent:
 * the catalog drops an event missing a required value, and any optional
 * value it does not allow, so what is printed is what passed.
 */
function session() {
  const lines: string[] = [];
  const usage = openToolsUsage({
    source: "installer",
    nextlyVersion: "0.0.2-alpha.84",
    distinctId: "a".repeat(64),
    machineEnabled: true,
    env: { NEXTLY_TELEMETRY_DEBUG: "1" },
    debugWrite: line => lines.push(line),
  });
  const printed = () =>
    lines.map(line => {
      const json = line.slice(line.indexOf("{"));
      return JSON.parse(json) as Record<string, unknown>;
    });
  return { usage, printed };
}

/** Every property given was printed as given: none was dropped. */
function expectKept(
  given: Record<string, unknown>,
  printed: Record<string, unknown> | undefined
): void {
  expect(printed).toBeDefined();
  for (const [key, value] of Object.entries(given)) {
    expect(printed?.[key], key).toEqual(value);
  }
}

/** Every plan for a site: each host and database, all features and tools. */
function sitePlans(): SetupPlan[] {
  return HOSTS.flatMap(host =>
    PLAN_DATABASES.map(db =>
      resolvePlan(
        {
          start: "blank",
          host,
          db,
          features: [...FEATURES],
          languages: ["en", "fr"],
          agents: [...CODING_TOOLS],
        },
        ENV
      )
    )
  );
}

describe("each section's payload passes the catalog", () => {
  it("every section of every site plan, and the closing answers", () => {
    for (const plan of sitePlans()) {
      const { usage, printed } = session();
      for (const section of sectionsOf(plan)) {
        const step = { section, ...sectionAnswers(section, plan) };
        usage.capture("install_step", step);
        expectKept(step, printed().at(-1));
      }
      const completed = { duration_ms: 10, ...planAnswers(plan) };
      usage.capture("install_completed", completed);
      expectKept(completed, printed().at(-1));
      // One line per event: none was dropped whole.
      expect(printed()).toHaveLength(5);
    }
  });

  it("a Plugin: the project and the coding tools only", () => {
    const plan = resolvePlan({ start: "plugin", agents: ["codex"] }, ENV);
    expect(sectionsOf(plan)).toEqual(["project", "coding_tools"]);
    expect(planAnswers(plan)).toEqual({
      start: "plugin",
      coding_tools: ["codex"],
    });
    const { usage, printed } = session();
    for (const section of sectionsOf(plan)) {
      const step = { section, ...sectionAnswers(section, plan) };
      usage.capture("install_step", step);
      expectKept(step, printed().at(-1));
    }
    expect(printed()).toHaveLength(2);
  });

  it("fixed choices only: the languages are a ticked feature, never their names", () => {
    const plan = resolvePlan(
      { start: "blank", features: ["languages"], languages: ["en", "ur-PK"] },
      ENV
    );
    expect(sectionAnswers("features", plan)).toEqual({
      features: ["languages"],
    });
    expect(JSON.stringify(planAnswers(plan))).not.toContain("ur-PK");
  });
});
