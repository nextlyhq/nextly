/**
 * The outgoing filter lets a value go only where its label says it may, and
 * keeps home, with a warning, what nobody labelled.
 *
 * Each case pairs what must stay with a neighbour that must go, so a filter
 * that drops everything fails as surely as one that drops nothing.
 */

import { beforeAll, describe, expect, it } from "vitest";

import { loadDialectTables } from "../../../../database/dialect-tables";
import { NextlyError } from "../../../../errors/nextly-error";
import { digestKeyMetaKey } from "../../../../plugins/security/keyed-digest";
import { AI_ACCESS_META_KEY } from "../../../command-door/ai-access-level";
import { CORE_LABELS, SECRET_META_KEYS } from "../core-labels";
import type { OutgoingProfile } from "../labels";
import { createOutgoingFilter, type OutgoingFilter } from "../outgoing-filter";

const EXPORT: OutgoingProfile = { kind: "export", includePersonal: false };
const EXPORT_PEOPLE: OutgoingProfile = {
  kind: "export",
  includePersonal: true,
};
const BACKUP: OutgoingProfile = { kind: "backup" };

/** A filter for PostgreSQL's columns, built once the dialects are loaded. */
let exportFilter: OutgoingFilter;
let peopleFilter: OutgoingFilter;
let backupFilter: OutgoingFilter;
beforeAll(async () => {
  await Promise.all(
    ["postgresql", "mysql", "sqlite"].map(d => loadDialectTables(d))
  );
  exportFilter = createOutgoingFilter({
    dialect: "postgresql",
    profile: EXPORT,
  });
  peopleFilter = createOutgoingFilter({
    dialect: "postgresql",
    profile: EXPORT_PEOPLE,
  });
  backupFilter = createOutgoingFilter({
    dialect: "postgresql",
    profile: BACKUP,
  });
});

/** The reason a refusal logged, which says which rule refused. */
function refusalReason(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(NextlyError);
    return (error as NextlyError).logContext?.reason;
  }
  throw new Error("expected the filter to refuse");
}

const USER = {
  id: "u1",
  name: "Sara",
  email: "sara@example.test",
  password_hash: "hash-value",
  session_epoch: 3,
};

describe("createOutgoingFilter", () => {
  it("lets content go in every profile", () => {
    const row = { id: "m1", filename: "a.jpg", alt_text: "A" };
    expect(exportFilter.row("media", row)).toEqual(row);
    expect(backupFilter.row("media", row)).toEqual(row);
  });

  it("keeps people out of an export unless asked, and keeps their password hash for the backup", () => {
    expect(exportFilter.row("users", USER)).toBeNull();
    expect(peopleFilter.row("users", USER)).toEqual({
      id: "u1",
      name: "Sara",
      email: "sara@example.test",
    });
    expect(backupFilter.row("users", USER)).toEqual({
      id: "u1",
      name: "Sara",
      email: "sara@example.test",
      password_hash: "hash-value",
    });
  });

  it("keeps a credential table's rows home in an export and carries them in a backup", () => {
    const key = { id: "k1", key_hash: "h", name: "deploy" };
    expect(exportFilter.row("api_keys", key)).toBeNull();
    expect(peopleFilter.row("api_keys", key)).toBeNull();
    expect(backupFilter.row("api_keys", key)).toEqual(key);
  });

  it.each([
    ["nextly_jobs", { id: "j1", slug: "send", input: "{}", last_error: "x" }],
    ["nextly_events", { id: "e1", type: "entry.created", payload: "{}" }],
    ["nextly_plugin_events", { id: "p1", owner: "forms", payload: "{}" }],
    [
      "nextly_webhook_deliveries",
      { id: "d1", last_error: "x", attempts: "[]", last_response_snippet: "y" },
    ],
    [
      "nextly_schema_events",
      { id: "s1", error_message: "x", error_json: "{}" },
    ],
    ["email_deliveries", { id: "d1", error: "x" }],
  ])(
    "keeps %s, which holds text written outside core, home in every profile",
    (table, row) => {
      expect(exportFilter.row(table, row)).toBeNull();
      expect(backupFilter.row(table, row)).toBeNull();
    }
  );

  it.each(["audit_log", "activity_log"])(
    "carries %s in a backup only",
    table => {
      const row = { id: "a1", created_at: "2026-01-01" };
      expect(exportFilter.row(table, row)).toBeNull();
      expect(peopleFilter.row(table, row)).toBeNull();
      expect(backupFilter.row(table, row)).toEqual(row);
    }
  );

  it("carries a trash record in a backup only: its kept entry is one JSON value no column label reaches", () => {
    const record = {
      id: "t1",
      kind: "collection-entry",
      scope_slug: "posts",
      item_id: "p1",
      label: "Hello",
      // A hidden field's value, kept with the rest of the entry.
      stored: '{"tables":[{"table":"dc_posts","rows":[{"token":"s3cr3t"}]}]}',
      trashed_at: "2026-01-01",
      purge_at: "2026-01-31",
    };
    expect(exportFilter.row("nextly_trash", record)).toBeNull();
    expect(peopleFilter.row("nextly_trash", record)).toBeNull();
    expect(backupFilter.row("nextly_trash", record)).toEqual(record);
  });

  it("keeps a webhook, address and headers included, out of every export", () => {
    const hook = {
      id: "w1",
      name: "Chat",
      url: "https://receiver.example.test/hook",
      headers: "{}",
    };
    expect(exportFilter.row("nextly_webhooks", hook)).toBeNull();
    expect(peopleFilter.row("nextly_webhooks", hook)).toBeNull();
    expect(backupFilter.row("nextly_webhooks", hook)).toEqual(hook);
  });

  it("leaves the site's own address and admin out of an export, and carries them in a backup", () => {
    const row = {
      id: "s",
      application_name: "Harbor",
      site_url: "https://harbor.example.test",
      admin_email: "admin@example.test",
      preview_token_generation: 4,
    };
    expect(peopleFilter.row("site_settings", row)).toEqual({
      id: "s",
      application_name: "Harbor",
    });
    expect(backupFilter.row("site_settings", row)).toEqual({
      id: "s",
      application_name: "Harbor",
      site_url: "https://harbor.example.test",
      admin_email: "admin@example.test",
    });
  });

  it.each([true, 1, "1", null, "yes"])(
    "keeps a plugin setting flagged %j out of an export and in a backup",
    flag => {
      const row = {
        owner: "forms",
        key: "api-key",
        value: "sealed",
        is_secret: flag,
      };
      expect(exportFilter.row("nextly_plugin_settings", row)).toBeNull();
      expect(backupFilter.row("nextly_plugin_settings", row)).toEqual(row);
    }
  );

  it.each([false, 0, "0", "false"])(
    "lets a plugin setting flagged %j go as the label its plugin gives it",
    flag => {
      const row = {
        owner: "forms",
        key: "title",
        value: "Hi",
        is_secret: flag,
      };
      // Not secret, so its plugin's label decides; one it labels nothing
      // would stay home.
      const labelled = createOutgoingFilter({
        dialect: "postgresql",
        profile: { kind: "export", includePersonal: false },
        pluginSettings: { forms: { title: "settings" } },
      });
      expect(labelled.row("nextly_plugin_settings", row)).toEqual(row);
      expect(exportFilter.row("nextly_plugin_settings", row)).toBeNull();
    }
  );

  it.each([...SECRET_META_KEYS, digestKeyMetaKey("forms")])(
    "carries the meta key %s in a backup only",
    key => {
      const row = { key, value: "{}" };
      expect(exportFilter.row("nextly_meta", row)).toBeNull();
      expect(backupFilter.row("nextly_meta", row)).toEqual(row);
    }
  );

  it("keeps a plain meta marker home, as the site's own state", () => {
    const row = { key: "public-role-created", value: "true" };
    expect(exportFilter.row("nextly_meta", row)).toBeNull();
    expect(backupFilter.row("nextly_meta", row)).toBeNull();
  });

  it("keeps the AI access level home, in an export and a backup alike", () => {
    // A copy carrying a staging site's Full onto production would open it:
    // the level is the site's own runtime state, never moved.
    const row = {
      key: AI_ACCESS_META_KEY,
      value: JSON.stringify({ level: "full" }),
    };
    expect(exportFilter.row("nextly_meta", row)).toBeNull();
    expect(backupFilter.row("nextly_meta", row)).toBeNull();
  });

  it("refuses a row of a deciding table that leaves out the deciding column", () => {
    expect(
      refusalReason(() => exportFilter.row("nextly_meta", { value: "{}" }))
    ).toBe("row-without-deciding-column");
  });

  it("refuses a core row keyed by property names rather than column names", () => {
    expect(
      refusalReason(() => exportFilter.row("media", { id: "m1", altText: "A" }))
    ).toBe("row-keys-are-not-column-names");
  });

  it("keeps a table nobody labelled home, and warns once", () => {
    const filter = createOutgoingFilter({
      dialect: "postgresql",
      profile: BACKUP,
    });
    expect(filter.row("loyalty_stamps", { id: "1", card: "x" })).toBeNull();
    expect(filter.rows("loyalty_stamps", [{ id: "2" }, { id: "3" }])).toEqual(
      []
    );
    expect(filter.warnings()).toEqual([{ table: "loyalty_stamps" }]);
  });

  it("applies a plugin's labels for its own table", () => {
    const filter = createOutgoingFilter({
      dialect: "postgresql",
      profile: EXPORT,
      otherTables: {
        forms_submissions: {
          columns: ["id", "form", "answers", "token"],
          labels: {
            why: "fixture",
            columns: {
              id: "content",
              form: "content",
              answers: "personal",
              token: "credential",
            },
          },
        },
      },
    });
    expect(
      filter.row("forms_submissions", {
        id: "s1",
        form: "contact",
        answers: "{}",
        token: "t",
      })
    ).toEqual({ id: "s1", form: "contact" });
  });

  it("keeps an unlabelled column of a plugin's own table home, and warns", () => {
    const filter = createOutgoingFilter({
      dialect: "postgresql",
      profile: BACKUP,
      otherTables: {
        forms_submissions: {
          columns: ["id", "answers"],
          labels: { why: "fixture", columns: { id: "content" } },
        },
      },
    });
    expect(filter.row("forms_submissions", { id: "1", answers: "{}" })).toEqual(
      { id: "1" }
    );
    expect(filter.warnings()).toEqual([
      { table: "forms_submissions", column: "answers" },
    ]);
  });

  it("leaves site-specific columns out of an export even when a row's own label lets it go", () => {
    const filter = createOutgoingFilter({
      dialect: "postgresql",
      profile: EXPORT,
      otherTables: {
        shop_settings: {
          columns: ["key", "value", "site_address"],
          labels: {
            why: "fixture",
            rest: "runtime",
            rows: { decidedBy: "key", labelFor: () => "settings" },
            siteSpecific: ["site_address"],
          },
        },
      },
    });
    expect(
      filter.row("shop_settings", {
        key: "theme",
        value: "dark",
        site_address: "https://shop.example.test",
      })
    ).toEqual({ key: "theme", value: "dark" });
  });

  it("keeps each person's dashboard layout out of an export without people", () => {
    const row = { id: "l1", scope_kind: "user", scope_id: "u1", layout: "[]" };
    expect(exportFilter.row("nextly_widget_layout", row)).toBeNull();
    expect(peopleFilter.row("nextly_widget_layout", row)).toEqual(row);
  });

  it("refuses a plugin table's row keyed by property names", () => {
    const filter = createOutgoingFilter({
      dialect: "postgresql",
      profile: EXPORT,
      otherTables: {
        forms_submissions: {
          columns: ["id", "form_id"],
          labels: {
            why: "fixture",
            columns: { id: "content", form_id: "content" },
          },
        },
      },
    });
    expect(
      refusalReason(() =>
        filter.row("forms_submissions", { id: "1", formId: "2" })
      )
    ).toBe("row-keys-are-not-column-names");
  });

  it("refuses a plugin's labels naming a column its table lacks", () => {
    expect(
      refusalReason(() =>
        createOutgoingFilter({
          dialect: "postgresql",
          profile: EXPORT,
          otherTables: {
            forms_submissions: {
              columns: ["id"],
              labels: {
                why: "fixture",
                columns: { id: "content", gone: "content" },
              },
            },
          },
        })
      )
    ).toBe("labels-name-a-column-the-table-lacks");
  });

  it("refuses a second set of labels for a core table", () => {
    expect(
      refusalReason(() =>
        createOutgoingFilter({
          dialect: "postgresql",
          profile: EXPORT,
          otherTables: {
            api_keys: {
              columns: ["id"],
              labels: { why: "fixture", columns: { id: "content" } },
            },
          },
        })
      )
    ).toBe("labels-for-a-core-table");
  });

  it("keeps a column a plugin added without a label home, warns, and lets a labelled one go", () => {
    const filter = createOutgoingFilter({
      dialect: "postgresql",
      profile: EXPORT,
      contributedColumns: {
        media: [{ name: "credit", label: "content" }, { name: "internal_ref" }],
      },
    });
    expect(
      filter.row("media", { id: "m1", credit: "Photo: A", internal_ref: "x" })
    ).toEqual({ id: "m1", credit: "Photo: A" });
    expect(filter.warnings()).toEqual([
      { table: "media", column: "internal_ref" },
    ]);
  });

  it.each([
    [
      { api_keys: [{ name: "extra" }] },
      "contribution-to-a-table-that-takes-none",
    ],
    [{ users: [{ name: "email" }] }, "contribution-reuses-a-core-column"],
  ])(
    "refuses a contribution it cannot place (%j)",
    (contributedColumns, reason) => {
      expect(
        refusalReason(() =>
          createOutgoingFilter({
            dialect: "postgresql",
            profile: EXPORT,
            contributedColumns,
          })
        )
      ).toBe(reason);
    }
  );

  it("refuses a registry name that is another core table's", () => {
    expect(
      refusalReason(() =>
        createOutgoingFilter({
          dialect: "sqlite",
          profile: EXPORT,
          fieldGroupRegistryTable: "api_keys",
        })
      )
    ).toBe("registry-name-is-a-core-table");
  });

  it("labels the field-group registry under the name the database gives it", () => {
    const renamed = createOutgoingFilter({
      dialect: "sqlite",
      profile: EXPORT,
      fieldGroupRegistryTable: "nextly_field_groups",
    });
    const row = { id: "g1", slug: "hero" };
    expect(renamed.row("nextly_field_groups", row)).toEqual(row);
  });

  it.each(["mysql", "sqlite"] as const)(
    "reads %s's columns for the same table",
    dialect => {
      const other = createOutgoingFilter({ dialect, profile: EXPORT });
      expect(other.row("media", { id: "m1", filename: "a.jpg" })).toEqual({
        id: "m1",
        filename: "a.jpg",
      });
    }
  );

  it("lets nothing labelled credential, secret or runtime go in any export", () => {
    // Over every core table: build a row of each labelled column with a
    // marker value, and check no marker of those labels survives.
    for (const [table, labels] of Object.entries(CORE_LABELS)) {
      const row = Object.fromEntries(
        Object.keys(labels.columns ?? {}).map(column => [
          column,
          `${table}.${column}`,
        ])
      );
      if (labels.rows) row[labels.rows.decidedBy] ??= "plain";
      const kept = peopleFilter.row(table, row) ?? {};
      for (const [column, label] of Object.entries(labels.columns ?? {})) {
        if (
          label === "credential" ||
          label === "secret" ||
          label === "runtime"
        ) {
          expect(kept).not.toHaveProperty(column);
        }
      }
    }
  });
});
