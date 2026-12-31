/**
 * Detecting a database whose core tables are behind the running code.
 *
 * Core tables are created once and never altered, so a column added in a later
 * release is absent from an existing database. These pin which differences
 * count as drift, which are ignored, and that the resulting message names both
 * the missing columns and the command that fixes them.
 */
import { describe, expect, it } from "vitest";

import type { NextlySchemaSnapshot } from "../../domains/schema/pipeline/diff/types";
import { redactCredentialsInText } from "../../observability/mask-emails";
import {
  coreSchemaFingerprint,
  findCoreSchemaDrift,
  findMissingCoreTables,
  NOTHING_MISSING,
  coreElementNames,
  formatCoreSchemaDriftWarning,
  formatCoreTablesNotUpdated,
  formatMissingCoreTablesWarning,
} from "../core-schema-drift";

function snapshot(tables: Record<string, string[]>): NextlySchemaSnapshot {
  return {
    tables: Object.entries(tables).map(([name, columns]) => ({
      name,
      columns: columns.map(c => ({ name: c, type: "text", nullable: true })),
    })),
  };
}

describe("findCoreSchemaDrift", () => {
  it("reports a column the code expects that the database lacks", () => {
    // A collection table created before the localization / config columns
    // existed. `revalidate` and `webhooks` are additive nullable registry
    // columns reported by the same generic drift check as `versions`, so an
    // install upgraded without `nextly migrate` is warned to reconcile them.
    const drift = findCoreSchemaDrift(
      snapshot({ dynamic_collections: ["id", "slug"] }),
      snapshot({
        dynamic_collections: [
          "id",
          "slug",
          "localized",
          "versions",
          "revalidate",
          "webhooks",
        ],
      })
    );

    expect(drift).toEqual([
      {
        table: "dynamic_collections",
        missingColumns: ["localized", "revalidate", "versions", "webhooks"],
      },
    ]);
  });

  it("reports nothing when the database matches", () => {
    const same = { nextly_events: ["id", "type", "retention_class"] };
    expect(findCoreSchemaDrift(snapshot(same), snapshot(same))).toEqual([]);
  });

  it("ignores extra live columns, which an upgrade does not need to act on", () => {
    const drift = findCoreSchemaDrift(
      snapshot({ media: ["id", "tags", "legacy_field"] }),
      snapshot({ media: ["id", "tags"] })
    );
    expect(drift).toEqual([]);
  });

  it("leaves a table missing entirely to the missing-table check", () => {
    // A missing table is not drift of its columns; `findMissingCoreTables`
    // names it, under its own warning.
    const drift = findCoreSchemaDrift(
      snapshot({ media: ["id"] }),
      snapshot({ media: ["id"], nextly_versions: ["id", "entity"] })
    );
    expect(drift).toEqual([]);
  });

  it("compares column names case-insensitively", () => {
    const drift = findCoreSchemaDrift(
      snapshot({ Media: ["ID", "Tags"] }),
      snapshot({ media: ["id", "tags"] })
    );
    expect(drift).toEqual([]);
  });
});

describe("coreSchemaFingerprint", () => {
  it("is stable across table and column ordering", () => {
    const a = snapshot({ b: ["y", "x"], a: ["m"] });
    const b = snapshot({ a: ["m"], b: ["x", "y"] });
    expect(coreSchemaFingerprint(a)).toBe(coreSchemaFingerprint(b));
  });

  it("changes when a column is added", () => {
    const before = coreSchemaFingerprint(snapshot({ t: ["a"] }));
    const after = coreSchemaFingerprint(snapshot({ t: ["a", "b"] }));
    expect(after).not.toBe(before);
  });

  it("does not change when only a column type changes", () => {
    // Types do not round-trip cleanly between the desired and live sides yet,
    // so including them would flag drift that is not drift.
    const base = snapshot({ t: ["a"] });
    const retyped: NextlySchemaSnapshot = {
      tables: [
        {
          name: "t",
          columns: [{ name: "a", type: "integer", nullable: true }],
        },
      ],
    };
    expect(coreSchemaFingerprint(retyped)).toBe(coreSchemaFingerprint(base));
  });
});

describe("formatCoreSchemaDriftWarning", () => {
  it("names the columns and the command to run", () => {
    const message = formatCoreSchemaDriftWarning([
      { table: "audit_log", missingColumns: ["metadata"] },
    ]);

    expect(message).toContain("audit_log.metadata");
    expect(message).toContain("nextly db:sync");
    expect(message).toContain("nextly migrate");
    // The silent-failure consequence is the reason this is worth reading.
    expect(message).toContain("silently do nothing");
  });
});

describe("findMissingCoreTables", () => {
  it("names each core table the database lacks, and only those", () => {
    expect(
      findMissingCoreTables(
        snapshot({ media: ["id"], Nextly_Versions: ["id"], legacy: ["id"] }),
        snapshot({
          media: ["id"],
          nextly_versions: ["id"],
          nextly_version_views: ["id"],
          nextly_version_pins: ["id"],
        })
      )
    ).toEqual(["nextly_version_pins", "nextly_version_views"]);
  });

  it("names nothing when every core table is there", () => {
    const same = { media: ["id"], nextly_versions: ["id"] };
    expect(findMissingCoreTables(snapshot(same), snapshot(same))).toEqual([]);
  });
});

describe("formatMissingCoreTablesWarning", () => {
  it("names every table and the command that creates them", () => {
    const message = formatMissingCoreTablesWarning([
      "nextly_version_pins",
      "nextly_version_views",
    ]);
    expect(message).toContain("  nextly_version_pins");
    expect(message).toContain("  nextly_version_views");
    expect(message).toContain("nextly migrate");
  });
});

describe("the names in every message about the core tables", () => {
  // Tables whose names read like a credential's, which the logger takes the
  // value after a colon of.
  const missing = {
    tables: ["nextly_recent_items"],
    columns: [
      { table: "api_keys", missingColumns: ["for_agent"] },
      {
        table: "nextly_cli_credentials",
        missingColumns: ["client_id", "code_challenge"],
      },
    ],
    changes: ["api_keys.key_prefix (becomes required)"],
    rules: [
      "media.uploaded_by (deleting its user empties it and keeps the row)",
    ],
    keys: [],
  };

  it.each([
    ["the columns warning", formatCoreSchemaDriftWarning(missing.columns)],
    ["the list of what was added", coreElementNames(missing).join(", ")],
    [
      "the warning of what could not be",
      formatCoreTablesNotUpdated(missing, "permission denied"),
    ],
  ])("reach the log as they are in %s", (_name, message) => {
    expect(redactCredentialsInText(message)).toBe(message);
    expect(message).toContain("api_keys.for_agent");
    expect(message).toContain("nextly_cli_credentials.code_challenge");
  });

  it("names a delete rule still to change, and never a key the database may refuse, as not up to date", () => {
    const message = formatCoreTablesNotUpdated(
      {
        ...missing,
        keys: ["media_folders.created_by (its foreign key to users)"],
      },
      "permission denied"
    );
    expect(message).toContain("media.uploaded_by");
    expect(message).not.toContain("media_folders.created_by");
  });

  it("says why it stopped, and lists nothing as missing where nothing is", () => {
    const message = formatCoreTablesNotUpdated(
      NOTHING_MISSING,
      "permission denied"
    );
    expect(message).toContain("permission denied");
    expect(message).not.toContain("Not up to date");
    // The next start sees nothing missing, so only the command helps.
    expect(message).toContain("nextly db:sync");
    expect(message).not.toContain("restart the dev server");
  });
});
