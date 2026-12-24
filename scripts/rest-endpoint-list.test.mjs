/**
 * The REST endpoint list's generator and its check, on documents and pages
 * built here: how each operation becomes a row, and which committed pages the
 * check refuses. The check itself runs on the real document in CI, after the
 * build, so these cases need nothing built.
 */
import { describe, expect, it } from "vitest";

import {
  endpointListProblems,
  tableRoutes,
} from "./check-rest-endpoint-list.mjs";
import {
  ADMIN_ROUTES_HEADING,
  BEGIN_MARKER,
  END_MARKER,
  endpointRows,
  renderTable,
  whoMayCall,
  withTable,
} from "./rest-endpoint-list.mjs";

/** A document of three operations, one of them on the public mount too. */
const DOCUMENT = {
  servers: [{ url: "/admin/api" }],
  paths: {
    "/collections/{collectionName}/entries": {
      get: {
        summary: "List a collection's entries.",
        security: [{}, { session: [] }, { apiKey: [] }],
        "x-nextly-permission": "read-{entity}",
      },
      post: {
        summary: "Create an entry.",
        security: [{ session: [] }, { apiKey: [] }],
        "x-nextly-permission": "create-{entity}",
      },
    },
    "/media/{id}": {
      get: {
        summary: "A media file's details | its URL.",
        servers: [{ url: "/api" }, { url: "/admin/api" }],
        security: [{}],
      },
    },
  },
};

/** A page holding `table` between the markers, and an admin table of `adminRows`. */
function page(
  table,
  adminRows = ["| `GET` | `/admin/api/workflows` | x | y |"]
) {
  return [
    "## Endpoint inventory",
    "",
    BEGIN_MARKER,
    "",
    table,
    "",
    END_MARKER,
    "",
    ADMIN_ROUTES_HEADING,
    "",
    "| Method | Path | Description | Auth |",
    "| ------ | ---- | ----------- | ---- |",
    ...adminRows,
    "",
    "## Per-section detail",
    "",
  ].join("\n");
}

const TABLE = renderTable(endpointRows(DOCUMENT));

describe("the generated rows", () => {
  it("are one per operation and mount, in the document's order, with the full path", () => {
    expect(
      endpointRows(DOCUMENT).map(row => `${row.method} ${row.path}`)
    ).toEqual([
      "GET /admin/api/collections/{collectionName}/entries",
      "POST /admin/api/collections/{collectionName}/entries",
      "GET /api/media/{id}",
      "GET /admin/api/media/{id}",
    ]);
  });

  it("say who may call each, from its security and permission", () => {
    expect(whoMayCall({ security: [{}] })).toBe("Public");
    expect(whoMayCall({ security: [{ session: [] }] })).toBe("Session");
    expect(whoMayCall({ security: [{ session: [] }, { apiKey: [] }] })).toBe(
      "Session or API key"
    );
    expect(
      whoMayCall({
        security: [{}, { session: [] }, { apiKey: [] }],
        "x-nextly-permission": "read-{entity}",
      })
    ).toBe("`read-{entity}`, session or API key; visitors by the Public role");
    expect(
      whoMayCall({
        security: [{ session: [] }],
        "x-nextly-permission": "read-settings or update-settings",
      })
    ).toBe("`read-settings` or `update-settings`, session only");
    expect(
      whoMayCall({ security: [{}], "x-nextly-checked-by-handler": true })
    ).toBe("Checked by the handler");
  });

  it("render as a padded table, a pipe in a summary escaped", () => {
    const lines = TABLE.split("\n");
    expect(lines[0]).toMatch(
      /^\| Method +\| Path +\| Description +\| Auth +\|$/
    );
    expect(new Set(lines.map(line => line.length)).size).toBe(1);
    expect(TABLE).toContain("A media file's details \\| its URL.");
    expect(renderTable(endpointRows(DOCUMENT))).toBe(TABLE);
  });

  it("are written between the markers, and only there", () => {
    const stale = page("| old |");
    const written = withTable(stale, TABLE);
    expect(written).toBe(page(TABLE));
    expect(() => withTable("no markers", TABLE)).toThrow(/needs/);
  });
});

describe("the check", () => {
  it("passes a page holding the current list", () => {
    expect(endpointListProblems(page(TABLE), TABLE)).toEqual([]);
  });

  it("fails a list with a row removed, changed or added by hand", () => {
    const lines = TABLE.split("\n");
    const removed = [...lines.slice(0, 3), ...lines.slice(4)].join("\n");
    const changed = TABLE.replace("Create an entry.", "Create one entry.");
    const added = `${TABLE}\n| \`GET\` | \`/admin/api/extra\` | x | Public |`;
    for (const stale of [removed, changed, added]) {
      const problems = endpointListProblems(page(stale), TABLE);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/out of date.*Run pnpm docs:rest-endpoints/s);
    }
  });

  it("fails a page whose markers are missing, doubled or out of order", () => {
    const missing = page(TABLE).replace(END_MARKER, "");
    const doubled = page(TABLE).replace(
      END_MARKER,
      `${END_MARKER}\n${BEGIN_MARKER}`
    );
    const swapped = page(TABLE)
      .replace(BEGIN_MARKER, "<<B>>")
      .replace(END_MARKER, BEGIN_MARKER)
      .replace("<<B>>", END_MARKER);
    expect(endpointListProblems(missing, TABLE)[0]).toMatch(
      /markers .* once each/
    );
    expect(endpointListProblems(doubled, TABLE)[0]).toMatch(
      /markers .* once each/
    );
    expect(endpointListProblems(swapped, TABLE)[0]).toMatch(/before the begin/);
  });

  it("fails a route kept in both tables, whatever its parameter is named", () => {
    const both = page(TABLE, [
      "| `GET` / `HEAD` | `/admin/api/collections/{slug}/entries` | x | y |",
    ]);
    const problems = endpointListProblems(both, TABLE);
    expect(problems).toEqual([
      expect.stringContaining(
        "GET /admin/api/collections/{}/entries is in both"
      ),
    ]);
  });

  it("fails a page with no table of the admin interface's routes", () => {
    const without = page(TABLE).replace(
      ADMIN_ROUTES_HEADING,
      "### Something else"
    );
    expect(endpointListProblems(without, TABLE)).toEqual([
      expect.stringContaining(`no "${ADMIN_ROUTES_HEADING}" table`),
    ]);
  });

  it("reads each row's methods and path, an escaped pipe inside a cell kept", () => {
    expect(
      tableRoutes([
        "| `GET` / `HEAD` | `/api/health` | a \\| b | Public |",
        "| Method | Path | Description | Auth |",
        "not a row",
      ])
    ).toEqual(["GET /api/health", "HEAD /api/health"]);
  });
});
