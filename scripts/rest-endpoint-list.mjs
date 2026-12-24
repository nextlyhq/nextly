#!/usr/bin/env node
/**
 * The REST endpoint list on `docs/api-reference/rest-api.mdx`, generated from
 * the core OpenAPI document: the operations table with no site collections,
 * so entry payloads stay generic and paths keep their parameters.
 *
 * The document is built by `buildOpenApiDocument` from `nextly/testing`, the
 * same builder and the same table the router answers from, so the list names
 * exactly the operations the document does, under the path a caller sends,
 * with the document's own summary and who may call each. The admin
 * interface's own routes, which the document leaves out as internal, keep a
 * hand-kept table of their own beside it (`ADMIN_ROUTES_HEADING`);
 * `check-rest-endpoint-list.mjs` fails when a route sits in both.
 *
 * Run with `pnpm docs:rest-endpoints` after a build: it reads the built
 * package, as an app resolves it, through the package's own exports map.
 *
 * @module scripts/rest-endpoint-list
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The page the list lives on, from the repository's root. */
export const PAGE = "docs/api-reference/rest-api.mdx";

/** Where the generated table starts: a comment MDX renders as nothing. */
export const BEGIN_MARKER =
  "{/* BEGIN generated: the REST endpoints, from the OpenAPI document. Run pnpm docs:rest-endpoints after a build. */}";

/** Where the generated table ends. */
export const END_MARKER = "{/* END generated: the REST endpoints */}";

/** The heading of the hand-kept table of the admin interface's own routes. */
export const ADMIN_ROUTES_HEADING = "### Routes of the admin interface";

/** The document's HTTP methods, in the order a path item lists them. */
const METHODS = ["get", "head", "post", "put", "patch", "delete", "options"];

/** A table cell's text: a pipe inside it would end the cell. */
function cell(text) {
  return String(text)
    .replace(/\|/g, "\\|")
    .replace(/\s*\n\s*/g, " ");
}

/**
 * Who may call an operation, from its `security` alternatives, the
 * permission it names and whether its handler judges the caller itself.
 */
export function whoMayCall(operation) {
  if (operation["x-nextly-checked-by-handler"] === true) {
    return "Checked by the handler";
  }
  const alternatives = (operation.security ?? []).map(requirement =>
    Object.keys(requirement).sort().join("+")
  );
  const visitor = alternatives.includes("");
  const session = alternatives.includes("session");
  const apiKey = alternatives.includes("apiKey");
  const credentials =
    session && apiKey ? "session or API key" : session ? "session only" : "";
  const permission = operation["x-nextly-permission"];
  if (permission === undefined) {
    if (credentials === "") return "Public";
    return credentials === "session only" ? "Session" : "Session or API key";
  }
  const permissions = String(permission)
    .split(" or ")
    .map(name => `\`${name}\``)
    .join(" or ");
  const by = [
    credentials,
    ...(visitor ? ["visitors by the Public role"] : []),
  ].filter(part => part !== "");
  return by.length === 0 ? permissions : `${permissions}, ${by.join("; ")}`;
}

/**
 * One row per operation and mount, in the document's own order: its paths as
 * the table lists them, each path's methods in path-item order, and each
 * operation's mounts in the order it names them.
 */
export function endpointRows(document) {
  const defaultServers = (document.servers ?? []).map(server => server.url);
  const rows = [];
  for (const [path, item] of Object.entries(document.paths ?? {})) {
    for (const method of METHODS) {
      const operation = item[method];
      if (operation === undefined) continue;
      const servers = operation.servers
        ? operation.servers.map(server => server.url)
        : defaultServers;
      for (const server of servers) {
        rows.push({
          method: method.toUpperCase(),
          path: `${server}${path}`,
          summary: operation.summary ?? "",
          auth: whoMayCall(operation),
        });
      }
    }
  }
  return rows;
}

/** The rows as a Markdown table, each column padded to its widest cell. */
export function renderTable(rows) {
  const header = ["Method", "Path", "Description", "Auth"];
  const body = rows.map(row => [
    `\`${row.method}\``,
    `\`${cell(row.path)}\``,
    cell(row.summary),
    cell(row.auth),
  ]);
  const widths = header.map((title, column) =>
    Math.max(title.length, 3, ...body.map(cells => cells[column].length))
  );
  const line = cells =>
    `| ${cells.map((text, column) => text.padEnd(widths[column])).join(" | ")} |`;
  return [
    line(header),
    line(widths.map(width => "-".repeat(width))),
    ...body.map(line),
  ].join("\n");
}

/** The page with `table` between the markers, which must each appear once. */
export function withTable(page, table) {
  const begin = page.indexOf(BEGIN_MARKER);
  const end = page.indexOf(END_MARKER);
  if (begin === -1 || end === -1 || end < begin) {
    throw new Error(
      `${PAGE} needs ${BEGIN_MARKER} and, after it, ${END_MARKER}`
    );
  }
  return `${page.slice(0, begin + BEGIN_MARKER.length)}\n\n${table}\n\n${page.slice(end)}`;
}

/**
 * The core OpenAPI document, from the built package: `nextly/testing` as the
 * package's exports map names it, so a subpath it does not export fails here
 * as it would for an app.
 */
export async function coreDocument(root = ROOT) {
  const packageDir = join(root, "packages/nextly");
  const manifest = JSON.parse(
    readFileSync(join(packageDir, "package.json"), "utf8")
  );
  const entry = manifest.exports?.["./testing"]?.import;
  if (typeof entry !== "string") {
    throw new Error("nextly's exports map names no import for ./testing");
  }
  const testing = await import(pathToFileURL(join(packageDir, entry)).href);
  return testing.buildOpenApiDocument(
    [...testing.REST_OPERATIONS, ...testing.DECLARED_OPERATIONS],
    { version: manifest.version }
  );
}

/** The generated table for the current document. */
export async function currentTable(root = ROOT) {
  return renderTable(endpointRows(await coreDocument(root)));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const path = join(ROOT, PAGE);
  const page = readFileSync(path, "utf8");
  const next = withTable(page, await currentTable());
  if (next === page) {
    console.log(`${PAGE}: the endpoint list is up to date.`);
  } else {
    writeFileSync(path, next);
    console.log(`${PAGE}: the endpoint list was regenerated.`);
  }
}
