#!/usr/bin/env node
/**
 * Fails when the REST endpoint list on `docs/api-reference/rest-api.mdx` is
 * not the one the OpenAPI document gives: the table between the markers is
 * regenerated (`rest-endpoint-list.mjs`) and compared with what is committed,
 * so a list a person edits, or one the document has moved on from, fails
 * here rather than misleading a reader.
 *
 * Also fails when a route is in both the generated list and the hand-kept
 * table of the admin interface's own routes: each route has one home, so an
 * operation the document starts describing has to leave the hand-kept table.
 * Routes are compared by method and path, with each path parameter's name
 * left out, as the two tables may name one parameter differently.
 *
 * Needs the packages built, as it reads the document from the built package.
 *
 * @module scripts/check-rest-endpoint-list
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  ADMIN_ROUTES_HEADING,
  BEGIN_MARKER,
  currentTable,
  END_MARKER,
  PAGE,
} from "./rest-endpoint-list.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** How many times `needle` appears in `text`. */
function occurrences(text, needle) {
  return text.split(needle).length - 1;
}

/** A route's key: its method and its path with each parameter's name blanked. */
function routeKey(method, path) {
  return `${method} ${path.replace(/\{[^}]*\}/g, "{}")}`;
}

/**
 * The routes of a Markdown table's rows: each row's methods (every
 * backticked word in its first cell, as `GET` / `HEAD`) and its path (the
 * backticked text in its second).
 */
export function tableRoutes(lines) {
  const routes = [];
  for (const line of lines) {
    if (!line.startsWith("|")) continue;
    const cells = line.split(/(?<!\\)\|/).slice(1, -1);
    if (cells.length < 2) continue;
    const methods = [...cells[0].matchAll(/`([A-Z]+)`/g)].map(m => m[1]);
    const path = /`([^`]+)`/.exec(cells[1])?.[1];
    if (methods.length === 0 || path === undefined) continue;
    for (const method of methods) routes.push(routeKey(method, path));
  }
  return routes;
}

/** The lines of the table under `heading`, up to the next heading. */
function linesUnder(page, heading) {
  const start = page.indexOf(`\n${heading}\n`);
  if (start === -1) return undefined;
  const rest = page.slice(start + heading.length + 2).split("\n");
  const end = rest.findIndex(line => /^#{1,6} /.test(line));
  return end === -1 ? rest : rest.slice(0, end);
}

/**
 * The committed list between the markers, or the problem with the markers:
 * each must appear once, the begin marker first.
 */
function committedList(page) {
  const begins = occurrences(page, BEGIN_MARKER);
  const ends = occurrences(page, END_MARKER);
  if (begins !== 1 || ends !== 1) {
    return {
      problem: `${PAGE} must hold the begin and end markers of the generated endpoint list once each; it holds ${begins} and ${ends}.`,
    };
  }
  const begin = page.indexOf(BEGIN_MARKER) + BEGIN_MARKER.length;
  const end = page.indexOf(END_MARKER);
  if (end < begin) {
    return {
      problem: `${PAGE}: the end marker comes before the begin marker.`,
    };
  }
  return { list: page.slice(begin, end).trim() };
}

/** Where the committed list first parts from the generated one, or nothing when they agree. */
function staleListProblem(committed, table) {
  if (committed === table) return undefined;
  const have = committed.split("\n");
  const want = table.split("\n");
  const at = want.findIndex((line, index) => have[index] !== line);
  const row = at === -1 ? have.length : at;
  const reads = have[row] === undefined ? "" : `, which reads:\n  ${have[row]}`;
  const gives =
    want[row] === undefined ? "" : `\nThe document gives:\n  ${want[row]}`;
  return `${PAGE}: the endpoint list is out of date from line ${row + 1} of the table${reads}${gives}\nRun pnpm docs:rest-endpoints after a build.`;
}

/** Each route the admin interface's table keeps that the generated list holds too. */
function overlapProblems(page, table) {
  const admin = linesUnder(page, ADMIN_ROUTES_HEADING);
  if (admin === undefined) {
    return [`${PAGE} has no "${ADMIN_ROUTES_HEADING}" table.`];
  }
  const generated = new Set(tableRoutes(table.split("\n")));
  return tableRoutes(admin)
    .filter(route => generated.has(route))
    .map(
      route =>
        `${PAGE}: ${route} is in both the generated list and the admin interface's table; remove its hand-kept row.`
    );
}

/**
 * What is wrong with `page` given the generated `table`: each problem in
 * words, or none. A page whose markers are wrong is judged no further.
 */
export function endpointListProblems(page, table) {
  const committed = committedList(page);
  if (committed.problem !== undefined) return [committed.problem];
  const stale = staleListProblem(committed.list, table);
  return [
    ...(stale === undefined ? [] : [stale]),
    ...overlapProblems(page, table),
  ];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const page = readFileSync(join(ROOT, PAGE), "utf8");
  const problems = endpointListProblems(page, await currentTable());
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }
  console.log(`${PAGE}: the endpoint list matches the OpenAPI document.`);
}
