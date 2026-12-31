import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import {
  REGION_NAMES,
  checkPage,
  loadCatalog,
  run,
  writeRegions,
} from "./check-telemetry-docs.mjs";

/**
 * The telemetry page's generated parts are checked against the usage catalog.
 * Every failing case starts from the REAL catalog and the REAL page, changes
 * one thing, and asserts the finding names that thing: a check that fires on
 * anything would pass a test that only asserted "some finding", and the real
 * page passing is the control that shows the check is not simply always red.
 */

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = join(REPO_ROOT, "docs", "telemetry.mdx");

/** A deep copy, so a case can change the catalog without touching the next. */
function copy(source) {
  return structuredClone(source);
}

let real;
let page;

beforeAll(async () => {
  real = await loadCatalog(REPO_ROOT);
  page = readFileSync(PAGE, "utf-8");
});

describe("the real page and the real catalog", () => {
  it("agree", () => {
    expect(checkPage(page, real)).toEqual([]);
  });

  // That each region is present once is part of "agree": checkPage reports a
  // missing or repeated marker (the marker cases below). This holds the order
  // REGION_NAMES documents, which nothing else reads.
  it("holds the regions in the order REGION_NAMES lists them", () => {
    const at = REGION_NAMES.map(name =>
      page.indexOf(`{/* telemetry-catalog:${name} start */}`)
    );
    expect(at.every(i => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });
});

describe("a catalog that changed and a page that did not", () => {
  it("fails when an event gains a property, and names it", () => {
    const changed = copy(real);
    changed.catalog.events.command_run.optional.flavour = {
      type: "enum",
      values: ["sweet", "sour"],
    };
    const findings = checkPage(page, changed);
    // The words finding itself: a drift finding quotes the changed line, which
    // names the property too, so matching the name alone would pass without it.
    expect(findings).toContainEqual(
      expect.stringMatching(/property `flavour` of `command_run` has no words/)
    );
  });

  it("fails on the page's drift alone when the new property has its words", () => {
    // The words exist, so only the page being out of date can fail this: the
    // region-drift path, kept apart from the missing-words path below.
    const changed = copy(real);
    changed.catalog.events.command_run.optional.flavour = {
      type: "enum",
      values: ["sweet", "sour"],
    };
    changed.words = { properties: { flavour: "How the run tasted." } };
    const findings = checkPage(page, changed);
    expect(findings).toEqual([
      expect.stringMatching(/tools-events.*out of date/),
    ]);
  });

  it("fails when an enum gains a value", () => {
    const changed = copy(real);
    changed.catalog.events.install_started.required.from.values.push(
      "newsletter"
    );
    const findings = checkPage(page, changed);
    expect(findings).toEqual([
      expect.stringMatching(/tools-events.*out of date/),
    ]);
  });

  it("fails when a new event has no words, and names it", () => {
    const changed = copy(real);
    changed.catalog.events.plugin_added = {
      sources: ["cli"],
      required: {},
      optional: {},
    };
    const findings = checkPage(page, changed);
    expect(findings).toContainEqual(
      expect.stringMatching(/event `plugin_added` has no words/)
    );
  });

  it("fails when a pattern changes, though the page never prints it", () => {
    const changed = copy(real);
    changed.catalog.events.command_run.optional.error_code.pattern =
      "^[A-Z_]{1,200}$";
    const findings = checkPage(page, changed);
    expect(findings).toContainEqual(
      expect.stringMatching(
        /property `error_code` of `command_run` has a pattern with no words/
      )
    );
  });

  it("fails when a pattern changes even with words for the new one", () => {
    // The page prints the words, not the pattern, so with words for the new
    // pattern the page would not move: the length the words were written for
    // is what still catches a pattern that now allows more.
    const changed = copy(real);
    const spec = changed.catalog.events.command_run.optional.error_code;
    spec.pattern = "^[A-Z_]{1,200}$";
    spec.maxLength = 200;
    changed.words = {
      patterns: { "^[A-Z_]{1,200}$": { maxLength: 64, words: "A code." } },
    };
    const findings = checkPage(page, changed);
    expect(findings).toContainEqual(
      expect.stringMatching(
        /`error_code` of `command_run`.*at most 64.*allows 200/
      )
    );
  });

  it("fails when a notice version rises", () => {
    const changed = copy(real);
    changed.catalog.notice_versions.tools += 1;
    expect(checkPage(page, changed)).toEqual([
      expect.stringMatching(/versions.*out of date/),
    ]);
  });

  it("fails when a CI service is added to the guard", () => {
    const changed = copy(real);
    changed.lists.ci["Some CI"] = ["SOME_CI"];
    expect(checkPage(page, changed)).toEqual([
      expect.stringMatching(/tools-off-rules.*out of date/),
    ]);
  });

  it("fails when a deploy host is added to the guard", () => {
    const changed = copy(real);
    changed.lists.deploy["Some Host"] = ["SOME_HOST"];
    expect(checkPage(page, changed)).toEqual([
      expect.stringMatching(/tools-off-rules.*out of date/),
    ]);
  });

  it("fails when a test runner is added to the site's guard", () => {
    const changed = copy(real);
    changed.lists.testRunners.push("SOME_RUNNER");
    expect(checkPage(page, changed)).toEqual([
      expect.stringMatching(/site-off-rules.*out of date/),
    ]);
  });

  it("fails when an agent is added to the catalog", () => {
    // The agent list is printed in two places: its own region and the base
    // properties' table, both rendered from the one enum.
    const changed = copy(real);
    changed.catalog.base_properties.tools.optional.agent.values.push(
      "newagent"
    );
    const findings = checkPage(page, changed);
    expect(findings).toContainEqual(
      expect.stringMatching(/"agents".*out of date/)
    );
    expect(findings).toContainEqual(
      expect.stringMatching(/tools-events.*out of date/)
    );
  });

  it("fails when a site event gains a property", () => {
    const changed = copy(real);
    changed.catalog.events.daily_summary.required.locales = {
      type: "integer",
      min: 0,
      max: 10,
    };
    changed.words = { properties: { locales: "How many languages." } };
    expect(checkPage(page, changed)).toEqual([
      expect.stringMatching(/site-events.*out of date/),
    ]);
  });

  it("fails when the ID events are sent under changes", () => {
    const changed = copy(real);
    changed.catalog.distinct_id.tools.pattern = "^[0-9a-f]{32}$";
    expect(checkPage(page, changed)).toContainEqual(
      expect.stringMatching(/the ID tools events are sent under has changed/)
    );
  });

  it("fails when the sender's instructions to PostHog change", () => {
    const changed = copy(real);
    changed.catalog.transport_properties.$geoip_disable = false;
    expect(checkPage(page, changed)).toContainEqual(
      expect.stringMatching(/`\$geoip_disable: false` has no matching words/)
    );
  });

  it("fails when the sender adds an instruction to PostHog", () => {
    const changed = copy(real);
    changed.catalog.transport_properties.$ip = false;
    expect(checkPage(page, changed)).toContainEqual(
      expect.stringMatching(/`\$ip: false` has no matching words/)
    );
  });
});

describe("a page that changed and a catalog that did not", () => {
  it("fails when a property row is removed, and names the region", () => {
    const row = page
      .split("\n")
      .find(line => line.startsWith("| `nextly_version` |"));
    expect(row).toBeDefined();
    const broken = page.replace(`${row}\n`, "");
    expect(checkPage(broken, real)).toEqual([
      expect.stringMatching(/tools-events.*out of date/),
    ]);
  });

  it("fails when a region's end marker is missing", () => {
    const broken = page.replace("{/* telemetry-catalog:agents end */}", "");
    expect(checkPage(broken, real)).toEqual([
      expect.stringMatching(
        /"agents" region needs one start marker followed by one end marker; found 1 start and 0 end/
      ),
    ]);
  });

  it("fails when a region appears twice", () => {
    const start = page.indexOf("{/* telemetry-catalog:versions start */}");
    const end =
      page.indexOf("{/* telemetry-catalog:versions end */}") +
      "{/* telemetry-catalog:versions end */}".length;
    const broken = `${page}\n${page.slice(start, end)}\n`;
    expect(checkPage(broken, real)).toEqual([
      expect.stringMatching(
        /"versions" region needs one start marker followed by one end marker; found 2 start and 2 end/
      ),
    ]);
  });

  // Each region below still has one start and one end, in order, so only a
  // check across regions can see the problem.
  const AGENTS_END = "{/* telemetry-catalog:agents end */}";
  const moveAgentsEndAfter = marker => {
    const without = page.replace(`${AGENTS_END}\n`, "");
    return without.replace(marker, `${marker}\n${AGENTS_END}`);
  };

  it("fails when one region sits inside another", () => {
    const nested = moveAgentsEndAfter(
      "{/* telemetry-catalog:tools-events end */}"
    );
    expect(checkPage(nested, real)).toContainEqual(
      expect.stringMatching(/"agents" and "tools-events" regions overlap/)
    );
  });

  it("fails when two regions cross", () => {
    const crossed = moveAgentsEndAfter(
      "{/* telemetry-catalog:tools-events start */}"
    );
    expect(checkPage(crossed, real)).toContainEqual(
      expect.stringMatching(/"agents" and "tools-events" regions overlap/)
    );
  });
});

describe("--write", () => {
  it("brings an out-of-date page back into agreement, changing only regions", () => {
    const changed = copy(real);
    changed.catalog.notice_versions.site += 1;
    const { text, findings } = writeRegions(page, changed);
    expect(findings).toEqual([]);
    expect(checkPage(text, changed)).toEqual([]);
    // Outside the regions, nothing moved.
    const outside = t =>
      t.replace(
        /\{\/\* telemetry-catalog:(\S+) start \*\/\}[\s\S]*?\{\/\* telemetry-catalog:\1 end \*\/\}/g,
        ""
      );
    expect(outside(text)).toBe(outside(page));
  });

  it("refuses a page whose markers are broken", () => {
    const broken = page.replace("{/* telemetry-catalog:agents end */}", "");
    const { findings } = writeRegions(broken, real);
    expect(findings.some(f => f.includes("agents"))).toBe(true);
  });

  it("refuses, and leaves the page as it was, when two regions overlap", () => {
    // Rewriting one region would move the other's offsets, and the second
    // rewrite would then cut through markers or hand-written text.
    const AGENTS_END = "{/* telemetry-catalog:agents end */}";
    const nested = page
      .replace(`${AGENTS_END}\n`, "")
      .replace(
        "{/* telemetry-catalog:tools-events end */}",
        `{/* telemetry-catalog:tools-events end */}\n${AGENTS_END}`
      );
    const changed = copy(real);
    changed.catalog.notice_versions.site += 1;
    const { text, findings } = writeRegions(nested, changed);
    expect(findings).toContainEqual(expect.stringMatching(/overlap/));
    expect(text).toBe(nested);
  });
});

describe("run", () => {
  it("exits 0 on the real repository", async () => {
    const result = await run({ repoRoot: REPO_ROOT, write: false });
    expect(result.code).toBe(0);
  });

  it("exits 2, not 1, when the catalog cannot be read", async () => {
    // "Could not ask" is not "the page is wrong": a verdict needs a catalog.
    const result = await run({
      repoRoot: REPO_ROOT,
      write: false,
      load: async () => {
        throw new Error("no catalog here");
      },
    });
    expect(result.code).toBe(2);
    expect(result.lines.join("\n")).toMatch(/could not read the catalog/);
  });
});
