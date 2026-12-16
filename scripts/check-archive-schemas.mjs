#!/usr/bin/env node

/**
 * The archive format's published JSON Schemas must be the ones the code uses.
 *
 * A `.nextly` file is checked against zod schemas in
 * `packages/nextly/src/domains/data/archive/schemas/` when it is written and when it is read.
 * The format is published as JSON Schema under `docs/data/archive-format/`, for anyone who
 * reads or writes the file without Nextly, so the published files are made from those zod
 * schemas (`archiveJsonSchemas()` in `published.ts`) and must match them byte for byte. This
 * check makes them again and fails on any file that differs, is missing, or is published with
 * no schema behind it: a change to the format cannot reach the code without reaching the
 * published schema in the same change.
 *
 * The schemas are read from their TypeScript source through tsx, as `check-telemetry-docs.mjs`
 * reads the usage catalog, so the check needs no build and runs beside the other docs checks.
 *
 * Usage:
 *   node scripts/check-archive-schemas.mjs           check; exit 1 on a finding
 *   node scripts/check-archive-schemas.mjs --write   write the published files from the code
 * Exit 2 means the schemas could not be read, which is not a verdict on the published files.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { format, resolveConfig } from "prettier";
import { tsImport } from "tsx/esm/api";

// Forward slashes, so a finding names the same path on every machine.
const SCHEMAS_SOURCE =
  "packages/nextly/src/domains/data/archive/schemas/published.ts";
export const PUBLISHED_DIR = "docs/data/archive-format";
const WRITE_HINT = "Run `pnpm check:archive-schemas --write`.";

/**
 * The published files the code makes, by file name, as their text: laid out as the
 * repository's formatter lays a JSON file out, so committing one through the commit hook
 * leaves it as this check expects it.
 */
export async function loadSchemas(repoRoot) {
  const published = await tsImport(
    pathToFileURL(join(repoRoot, SCHEMAS_SOURCE)).href,
    import.meta.url
  );
  const out = {};
  for (const [name, schema] of Object.entries(published.archiveJsonSchemas())) {
    const filepath = join(repoRoot, PUBLISHED_DIR, name);
    out[name] = await format(JSON.stringify(schema), {
      ...(await resolveConfig(filepath)),
      filepath,
    });
  }
  return out;
}

/** The schema files published now, by file name. */
function publishedFiles(dir) {
  if (!existsSync(dir)) return {};
  return Object.fromEntries(
    readdirSync(dir)
      .filter(name => name.endsWith(".schema.json"))
      .map(name => [name, readFileSync(join(dir, name), "utf-8")])
  );
}

/** Every way the published files differ from the ones the code makes. */
export function findingsFor(expected, published) {
  const findings = [];
  for (const [name, text] of Object.entries(expected)) {
    if (!(name in published)) {
      findings.push(`${PUBLISHED_DIR}/${name} is missing. ${WRITE_HINT}`);
    } else if (published[name] !== text) {
      findings.push(
        `${PUBLISHED_DIR}/${name} differs from the schema the code uses. ${WRITE_HINT}`
      );
    }
  }
  for (const name of Object.keys(published)) {
    if (!(name in expected)) {
      findings.push(
        `${PUBLISHED_DIR}/${name} is published, but the code defines no such schema: remove it, or publish it from schemas/published.ts.`
      );
    }
  }
  return findings;
}

export async function run({ repoRoot, write, load = loadSchemas }) {
  let expected;
  try {
    expected = await load(repoRoot);
  } catch (error) {
    return {
      code: 2,
      lines: [
        `check-archive-schemas: could not read the schemas in ${SCHEMAS_SOURCE}: ${error instanceof Error ? error.message : String(error)}`,
        "This is not a verdict on the published files.",
      ],
    };
  }
  const dir = join(repoRoot, PUBLISHED_DIR);
  if (write) {
    mkdirSync(dir, { recursive: true });
    const published = publishedFiles(dir);
    const changed = Object.entries(expected).filter(
      ([name, text]) => published[name] !== text
    );
    for (const [name, text] of changed) writeFileSync(join(dir, name), text);
    const stray = Object.keys(published).filter(name => !(name in expected));
    return {
      code: stray.length > 0 ? 1 : 0,
      lines: [
        changed.length === 0
          ? `check-archive-schemas: ${PUBLISHED_DIR} already matches the code.`
          : `check-archive-schemas: wrote ${changed.map(([name]) => name).join(", ")}.`,
        ...stray.map(
          name =>
            `${PUBLISHED_DIR}/${name} is published, but the code defines no such schema: remove it by hand.`
        ),
      ],
    };
  }
  const findings = findingsFor(expected, publishedFiles(dir));
  if (findings.length > 0) {
    return {
      code: 1,
      lines: [
        `check-archive-schemas: ${findings.length} finding(s).`,
        ...findings.map(f => `- ${f}`),
      ],
    };
  }
  return {
    code: 0,
    lines: [
      `check-archive-schemas: the ${Object.keys(expected).length} schemas in ${PUBLISHED_DIR} match the code.`,
    ],
  };
}

// Run as a command; imported by its test, it only exports.
if (process.argv[1]?.endsWith("check-archive-schemas.mjs")) {
  const { code, lines } = await run({
    repoRoot: fileURLToPath(new URL("..", import.meta.url)),
    write: process.argv.includes("--write"),
  });
  (code === 0 ? console.log : console.error)(lines.join("\n"));
  process.exitCode = code;
}
