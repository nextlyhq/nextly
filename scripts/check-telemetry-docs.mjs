#!/usr/bin/env node

/**
 * The docs' telemetry page must list exactly what the usage catalog lets Nextly send.
 *
 * The catalog in `packages/telemetry/src/usage/` is the only list of events and properties
 * the installer, the CLI and a running site may send; the sender drops anything else. The page
 * is the public promise about that list, so a property added to the catalog and not to the page
 * would be sent while the docs say it is not. This script owns the page's generated regions:
 * each sits between `{/* telemetry-catalog:<name> start *\/}` and `... end *\/}` markers, is
 * rendered from the catalog's own data, and must match it byte for byte. Everything between the
 * regions is written by hand.
 *
 * The catalog has no words, only names and allowed values, so the words for each event, each
 * property and each pattern live here, keyed by the catalog's names. An event, a property or a
 * pattern with no words here is a finding that names it: the catalog cannot grow without someone
 * writing down, in this repository, what the new thing is.
 *
 * The catalog is read from its TypeScript source through tsx, as `check-cli-startup.mjs` reads
 * the CLI, so the check needs no build and runs beside the other docs checks.
 *
 * What it does not cover: the rules around those lists stay hand-written on the page, because
 * the code holds them as logic, not data. Those are: which variables a person sets to say no,
 * which values count as set, the site's `CI` and `NODE_ENV=test` rules, each agent's own
 * markers, and the order the guards decide in. So is what the sender adds beside the events:
 * each event's time and each batch's PostHog project mark, held in `session.ts` and `sender.ts`
 * as code and types rather than data. A change to `resolveToolsUsage`, `resolveSiteUsage`,
 * `env-flags.ts`, `agent.ts`, `session.ts` or `sender.ts` needs the page read again by hand.
 *
 * Usage:
 *   node scripts/check-telemetry-docs.mjs           check; exit 1 on a finding
 *   node scripts/check-telemetry-docs.mjs --write   rewrite the regions from the catalog
 * Exit 2 means the catalog could not be read, which is not a verdict on the page.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { tsImport } from "tsx/esm/api";

// Written with forward slashes so a finding names the same path on every machine; `join`
// accepts them on Windows too.
const PAGE_PATH = "docs/telemetry.mdx";
const USAGE_DIR = "packages/telemetry/src/usage";
const WRITE_HINT = "Run `pnpm check:telemetry-docs --write`.";

/** The page's generated regions, in the order they appear on it. */
export const REGION_NAMES = [
  "tools-off-rules",
  "agents",
  "tools-events",
  "site-off-rules",
  "site-events",
  "transport",
  "versions",
];

// ---------------------------------------------------------------------------
// The words. Each is checked to exist for every name the catalog holds.
// ---------------------------------------------------------------------------

/** When each event is sent. */
const EVENT_WORDS = {
  install_started: "Sent when an install starts, after the notice.",
  install_step:
    "Sent as each section of the installer is answered, by a person or by flags. Only the fixed choices are sent, never the project's name or anything typed.",
  install_completed: "Sent when an install finishes.",
  install_failed:
    "Sent when an install fails, or is cancelled after the notice.",
  command_run:
    "Sent once when a `nextly` command ends. A command that runs until it is stopped, such as `nextly mcp`, sends it when it starts, without an exit code.",
  admin_first_opened: "Sent once, when the site's first admin account is made.",
  first_collection_created:
    "Sent once, when the site's first collection is created.",
  first_page_published:
    "Sent once, when the site's first entry, Single or page is published.",
  daily_summary:
    "Sent at most once a day, and not on a day the site received no requests.",
};

/**
 * What each property is. `<context>.<property>` wins over `<property>`, where the context is
 * an event's name, or `tools` or `site` for the properties every event of that source carries.
 */
const PROPERTY_WORDS = {
  "tools.source": "Which tool sent the event.",
  "site.source": "Always `site`.",
  catalog_version: "The version of this list the event was sent under.",
  nextly_version: "The version of Nextly that sent it.",
  run_by: "Whether a person or a coding agent ran it.",
  "admin_first_opened.run_by":
    "Whether a person or a coding agent made the first admin.",
  agent: "Which coding agent, when one ran it.",
  "admin_first_opened.agent":
    "Which coding agent, when one made the first admin.",
  os: "The operating system.",
  arch: "The processor type.",
  package_manager: "The package manager the tool was run with.",
  node_major: "The Node.js major version.",
  "site.environment":
    "The site's environment, as its own environment rule gives it: local, staging (a host's preview deployments included) or production.",
  "command_run.environment":
    "The environment of the site whose database the command used, as that site's own rule gives it, or `none` for a command that used no database.",
  from: "The page the install command was copied from, given by `--from`: `other` for a label not on this list, `none` when there was no label.",
  terminal: "Whether a person was at a terminal.",
  install_id:
    "The project's random install ID, made when the installer creates the project and kept in the project outside git.",
  section: "Which section was answered.",
  start: "How the project starts.",
  host: "Where the site will run.",
  database: "The database chosen.",
  "daily_summary.database": "The site's database.",
  features: "The features ticked.",
  coding_tools: "The coding tools chosen.",
  duration_ms: "How long it took, in milliseconds.",
  step: "The step it stopped at.",
  "install_failed.error_code":
    "Why it failed, as a fixed code: `cancelled` when it was cancelled, `answers_missing` when there was no terminal to ask on and answers it needed were not given.",
  command:
    "The command's name, such as `schema pull`, or as typed for a command not renamed yet, such as `migrate:status`. A command made from your schema is sent by its general shape, such as `content create`; a plugin's command by the package name for Nextly's own plugins and as `plugin command` for any other; a mistyped command as `unknown`.",
  alias: "Whether the command was called by an older name or an alias.",
  exit_code: "The exit code, once the command has ended.",
  "command_run.error_code": "The command's fixed error code, when it failed.",
  heard_from:
    'The answer to "How did you hear about Nextly?": `skipped` when it was skipped, `not_asked` when the first admin was made without the screen.',
  collections: "How many collections the site has, as a range.",
  singles: "How many Singles the site has, as a range.",
  published_documents: "How many published documents the site has, as a range.",
  plugins_official: "Nextly's own plugins that are on, by package name.",
  plugins_other: "How many other plugins are on. Their names are never sent.",
};

/**
 * Plain words for each pattern a string property must match, keyed by the exact pattern and
 * written for the stated length. The page prints the words, never the pattern, so a pattern
 * or a length that changes without its words changing is a finding.
 */
const PATTERN_WORDS = {
  "^[0-9a-f]{32}$": {
    maxLength: 32,
    words: "A random ID of 32 hexadecimal characters.",
  },
  "^\\d{1,4}\\.\\d{1,4}\\.\\d{1,6}(?:-[0-9A-Za-z]+(?:\\.[0-9A-Za-z]+)*)?$": {
    maxLength: 40,
    words: "A version number, such as `0.0.2-alpha.83`.",
  },
  "^(?:[a-z][a-z0-9:-]{0,31}(?: [a-z][a-z0-9:-]{0,31}){0,3}|@nextlyhq/[a-z0-9-]{1,60})$":
    {
      maxLength: 80,
      words:
        "Up to four lowercase words, such as `schema pull` or `migrate:status`, or a package name that starts with `@nextlyhq/`.",
    },
  "^[A-Z][A-Z0-9_]{1,63}$": {
    maxLength: 64,
    words:
      "A code in capital letters, such as `VALIDATION_ERROR`, never a message.",
  },
  "^@nextlyhq/[a-z0-9-]{1,60}$": {
    maxLength: 70,
    words:
      "Package names that start with `@nextlyhq/`, such as `@nextlyhq/plugin-seo`.",
  },
};

/** The ID each source's events are sent under, keyed like the catalog's `distinct_id`. */
const DISTINCT_ID_WORDS = {
  tools: {
    pattern: "^[0-9a-f]{64}$",
    words:
      "your machine's random ID, 64 hexadecimal characters, made on the first run and kept on your machine",
  },
  site: {
    pattern: "^[0-9a-f]{32}$",
    words:
      "the site's random ID, 32 hexadecimal characters, made when the site first starts and kept in its own database",
  },
};

/** What each instruction the sender adds to every event asks PostHog to do. */
const TRANSPORT_WORDS = {
  $process_person_profile: {
    value: false,
    words: "PostHog makes no profile of a person for the ID.",
  },
  $geoip_disable: {
    value: true,
    words: "PostHog does not work out a location from the request.",
  },
};

/** How a source is named in an event's heading. */
const SOURCE_LABELS = { installer: "installer", cli: "`nextly`", site: "site" };

/** The CI guard's catch-all entry, which names no single service. */
const CI_LABELS = { generic: "Any CI service" };

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

/** A plain, deep copy: a reader must not change the catalog's own constants. */
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * The catalog's data and the guards' lists, read from the TypeScript source. The lists the
 * spec leaves open (CI services, deploy hosts, test runners) are the guards' own exports, so
 * the page prints the lists the code reads.
 */
export async function loadCatalog(repoRoot) {
  const load = file =>
    tsImport(
      pathToFileURL(join(repoRoot, USAGE_DIR, file)).href,
      import.meta.url
    );
  const [data, tools, site] = await Promise.all([
    load("catalog-data.ts"),
    load("guard-tools.ts"),
    load("guard-site.ts"),
  ]);
  return {
    catalog: data.usageCatalogData(),
    lists: plain({
      ci: tools.CI_MARKERS,
      deploy: tools.DEPLOY_BUILD_MARKERS,
      testRunners: site.TEST_RUNNER_MARKERS,
    }),
  };
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const code = value => `\`${value}\``;
const codeList = values => values.map(code).join(", ");
const number = n => n.toLocaleString("en-US");

/**
 * Renders the page's regions from one catalog. Words missing for any name the catalog holds
 * are collected as findings rather than thrown, so one run names every gap at once.
 */
function renderer(source) {
  const extra = source.words ?? {};
  const events = { ...EVENT_WORDS, ...extra.events };
  const properties = { ...PROPERTY_WORDS, ...extra.properties };
  const patterns = { ...PATTERN_WORDS, ...extra.patterns };
  const findings = [];

  const propertyWords = (context, name) => {
    const words = properties[`${context}.${name}`] ?? properties[name];
    if (words) return words;
    findings.push(
      `property \`${name}\` of \`${context}\` has no words in scripts/check-telemetry-docs.mjs: add what it is to PROPERTY_WORDS.`
    );
    return "(no description yet)";
  };

  const patternWords = (context, name, spec) => {
    const entry = patterns[spec.pattern];
    if (!entry) {
      findings.push(
        `property \`${name}\` of \`${context}\` has a pattern with no words in scripts/check-telemetry-docs.mjs (${spec.pattern}): add them to PATTERN_WORDS.`
      );
      return "(no description yet)";
    }
    if (entry.maxLength !== spec.maxLength) {
      findings.push(
        `property \`${name}\` of \`${context}\`: its pattern's words were written for at most ${entry.maxLength} characters, and the catalog now allows ${spec.maxLength}. Check the words in PATTERN_WORDS still hold.`
      );
    }
    return entry.words;
  };

  const values = (context, name, spec) => {
    switch (spec.type) {
      case "enum":
        return spec.values.length === 1
          ? `${code(spec.values[0])}.`
          : `One of ${codeList(spec.values)}.`;
      case "boolean":
        return "`true` or `false`.";
      case "integer":
        return `A whole number from ${number(spec.min)} to ${number(spec.max)}.`;
      case "list":
        return `Any of ${codeList(spec.values)}.`;
      case "pattern":
        return patternWords(context, name, spec);
      case "pattern-list":
        return `${patternWords(context, name, spec)} Up to ${number(spec.maxItems)}.`;
      default:
        findings.push(
          `property \`${name}\` of \`${context}\` is of a kind this page cannot describe (${spec.type}): teach scripts/check-telemetry-docs.mjs to render it.`
        );
        return "(unknown kind)";
    }
  };

  const table = (context, spec) => {
    const rows = [
      ...Object.entries(spec.required).map(([n, s]) => [n, s, "Always"]),
      ...Object.entries(spec.optional).map(([n, s]) => [
        n,
        s,
        "When it applies",
      ]),
    ];
    if (rows.length === 0) return "No properties of its own.";
    return [
      "| Property | Sent | Values | What it is |",
      "| --- | --- | --- | --- |",
      ...rows.map(
        ([n, s, sent]) =>
          `| ${code(n)} | ${sent} | ${values(context, n, s)} | ${propertyWords(context, n)} |`
      ),
    ].join("\n");
  };

  const distinctId = kind => {
    const entry = DISTINCT_ID_WORDS[kind];
    const pattern = source.catalog.distinct_id[kind]?.pattern;
    if (!entry || entry.pattern !== pattern) {
      findings.push(
        `the ID ${kind} events are sent under has changed (${pattern}): update DISTINCT_ID_WORDS in scripts/check-telemetry-docs.mjs.`
      );
    }
    return entry?.words ?? "(no description yet)";
  };

  const eventSections = sources => {
    const out = [];
    for (const [name, spec] of Object.entries(source.catalog.events)) {
      if (!spec.sources.some(s => sources.includes(s))) continue;
      const by = spec.sources.map(s => SOURCE_LABELS[s] ?? s).join(", ");
      let words = events[name];
      if (!words) {
        findings.push(
          `event \`${name}\` has no words in scripts/check-telemetry-docs.mjs: add when it is sent to EVENT_WORDS.`
        );
        words = "(no description yet)";
      }
      // A blank line after each table, or the next heading would be read as one of its rows.
      out.push(
        `#### ${code(name)} (${by})`,
        "",
        words,
        "",
        table(name, spec),
        ""
      );
    }
    return out.slice(0, -1);
  };

  const baseSection = kind =>
    [
      `Every event is sent under ${distinctId(kind)}, and carries these properties:`,
      "",
      table(kind, source.catalog.base_properties[kind]),
    ].join("\n");

  // Every event is listed under exactly one source group. One that belonged to no group would
  // be sendable and appear nowhere on the page.
  for (const [name, spec] of Object.entries(source.catalog.events)) {
    const tools = spec.sources.some(s => s === "installer" || s === "cli");
    const site = spec.sources.includes("site");
    if (!tools && !site) {
      findings.push(
        `event \`${name}\` names no source this page has a section for (${spec.sources.join(", ")}).`
      );
    }
  }

  const regions = {
    "tools-off-rules": [
      "CI services:",
      "",
      ...Object.entries(source.lists.ci).map(
        ([label, names]) => `- ${CI_LABELS[label] ?? label}: ${codeList(names)}`
      ),
      "",
      "Deploy builds:",
      "",
      ...Object.entries(source.lists.deploy).map(
        ([label, names]) => `- ${label}: ${codeList(names)}`
      ),
    ].join("\n"),
    agents: `${codeList(
      source.catalog.base_properties.tools.optional.agent?.values ?? []
    )}.`,
    "tools-events": [
      baseSection("tools"),
      "",
      ...eventSections(["installer", "cli"]),
    ].join("\n"),
    "site-off-rules": `${codeList(source.lists.testRunners)}.`,
    "site-events": [baseSection("site"), "", ...eventSections(["site"])].join(
      "\n"
    ),
    versions: [
      "| What | Version |",
      "| --- | --- |",
      `| This list of events and properties | ${source.catalog.catalog_version} |`,
      `| The installer's and the CLI's notice | ${source.catalog.notice_versions.tools} |`,
      `| A site's notice in the admin | ${source.catalog.notice_versions.site} |`,
    ].join("\n"),
    transport: Object.entries(source.catalog.transport_properties)
      .map(([name, value]) => {
        const entry = TRANSPORT_WORDS[name];
        if (!entry || entry.value !== value) {
          findings.push(
            `the sender's instruction \`${name}: ${value}\` has no matching words in scripts/check-telemetry-docs.mjs: update TRANSPORT_WORDS.`
          );
        }
        return `- ${code(`${name}: ${value}`)}: ${entry?.words ?? "(no description yet)"}`;
      })
      .join("\n"),
  };

  return { regions, findings };
}

/** Renders every region, with the findings for words that are missing. */
export function renderRegions(source) {
  return renderer(source);
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

const startMarker = name => `{/* telemetry-catalog:${name} start */}`;
const endMarker = name => `{/* telemetry-catalog:${name} end */}`;

function countOf(text, needle) {
  return text.split(needle).length - 1;
}

/**
 * Where each region sits on the page, or a finding for each region whose markers are not
 * exactly one start followed by one end. A marker naming a region this script does not know
 * is a finding too: it would otherwise sit on the page unchecked.
 */
function locate(text) {
  const findings = [];
  const spans = {};
  for (const name of REGION_NAMES) {
    const starts = countOf(text, startMarker(name));
    const ends = countOf(text, endMarker(name));
    const from = text.indexOf(startMarker(name));
    const to = text.indexOf(endMarker(name));
    if (starts !== 1 || ends !== 1 || to < from) {
      findings.push(
        `${PAGE_PATH}: the "${name}" region needs one start marker followed by one end marker; found ${starts} start and ${ends} end.`
      );
      continue;
    }
    spans[name] = { at: from, from: from + startMarker(name).length, to };
  }
  // Regions must not nest or cross. Each would still have one start before one
  // end, but a rewrite of one moves the other's offsets, and the second rewrite
  // would then cut through markers or hand-written text.
  const ordered = Object.entries(spans).sort((a, b) => a[1].at - b[1].at);
  for (let i = 1; i < ordered.length; i++) {
    const [before, prev] = ordered[i - 1];
    const [name, span] = ordered[i];
    if (span.at < prev.to) {
      findings.push(
        `${PAGE_PATH}: the "${before}" and "${name}" regions overlap; each region's end marker must come before the next region's start marker.`
      );
    }
  }
  for (const match of text.matchAll(
    /\{\/\* telemetry-catalog:(\S+) (?:start|end) \*\/\}/g
  )) {
    if (!REGION_NAMES.includes(match[1])) {
      findings.push(
        `${PAGE_PATH}: a marker names a region this check does not know: "${match[1]}".`
      );
    }
  }
  return { spans, findings };
}

/** The first line where two texts differ, for a finding a person can act on. */
function firstDifference(expected, found) {
  const a = expected.split("\n");
  const b = found.split("\n");
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      return `at the region's line ${i + 1}: expected ${JSON.stringify(a[i] ?? "(nothing)")}, found ${JSON.stringify(b[i] ?? "(nothing)")}`;
    }
  }
  return "in its whitespace";
}

/** The region's body as the page must hold it: the rendered text between blank lines. */
const body = rendered => `\n\n${rendered}\n\n`;

/** Every disagreement between the page and the catalog, as findings. Empty when they agree. */
export function checkPage(pageText, source) {
  const text = pageText.replace(/\r\n/g, "\n");
  const { regions, findings } = renderer(source);
  const located = locate(text);
  findings.push(...located.findings);
  for (const [name, span] of Object.entries(located.spans)) {
    const found = text.slice(span.from, span.to);
    const expected = body(regions[name]);
    if (found !== expected) {
      findings.push(
        `${PAGE_PATH}: the "${name}" region is out of date with the usage catalog, ${firstDifference(
          expected.trim(),
          found.trim()
        )}. ${WRITE_HINT}`
      );
    }
  }
  return findings;
}

/**
 * The page with every region rewritten from the catalog. Refuses, returning findings and the
 * page unchanged, when a region's markers are broken or words are missing: writing around a
 * broken marker could swallow hand-written text.
 */
export function writeRegions(pageText, source) {
  const text = pageText.replace(/\r\n/g, "\n");
  const { regions, findings } = renderer(source);
  const located = locate(text);
  findings.push(...located.findings);
  if (findings.length > 0) return { text: pageText, findings };
  let out = text;
  // From the last region to the first, so earlier offsets stay valid.
  const ordered = Object.entries(located.spans).sort(
    (a, b) => b[1].from - a[1].from
  );
  for (const [name, span] of ordered) {
    out = out.slice(0, span.from) + body(regions[name]) + out.slice(span.to);
  }
  return { text: out, findings: [] };
}

/** Runs the check or the rewrite, returning the exit code and the lines to print. */
export async function run({ repoRoot, write, load = loadCatalog }) {
  const pagePath = join(repoRoot, PAGE_PATH);
  let source;
  try {
    source = await load(repoRoot);
  } catch (error) {
    return {
      code: 2,
      lines: [
        `check-telemetry-docs: could not read the catalog in ${USAGE_DIR}: ${error instanceof Error ? error.message : String(error)}`,
        "This is not a verdict on the page.",
      ],
    };
  }
  const page = readFileSync(pagePath, "utf-8");
  if (write) {
    const { text, findings } = writeRegions(page, source);
    if (findings.length > 0) {
      return {
        code: 1,
        lines: ["check-telemetry-docs: not written.", ...findings],
      };
    }
    if (text !== page) writeFileSync(pagePath, text);
    return {
      code: 0,
      lines: [
        text === page
          ? `check-telemetry-docs: ${PAGE_PATH} already matches the catalog.`
          : `check-telemetry-docs: rewrote the generated regions of ${PAGE_PATH}.`,
      ],
    };
  }
  const findings = checkPage(page, source);
  if (findings.length > 0) {
    return {
      code: 1,
      lines: [
        `check-telemetry-docs: ${findings.length} finding(s).`,
        ...findings.map(f => `- ${f}`),
      ],
    };
  }
  return {
    code: 0,
    lines: [`check-telemetry-docs: ${PAGE_PATH} matches the usage catalog.`],
  };
}

const invokedDirectly =
  process.argv[1] && process.argv[1].endsWith("check-telemetry-docs.mjs");

if (invokedDirectly) {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const result = await run({
    repoRoot,
    write: process.argv.includes("--write"),
  });
  const print = result.code === 0 ? console.log : console.error;
  for (const line of result.lines) print(line);
  process.exitCode = result.code;
}
