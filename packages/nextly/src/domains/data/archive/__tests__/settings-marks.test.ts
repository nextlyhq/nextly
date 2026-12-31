/**
 * Every core setting is marked content (it moves with content) or site (it
 * describes this site, and travels only in a backup of it), and every table
 * holding settings goes into the archive somewhere: the settings part, or a
 * part named for it.
 *
 * The marks are read from the labels (`core-labels.ts`); these tests hold the
 * archive to them from both sides, so a settings table added to core later
 * either reaches the settings part by being labelled, or fails here until
 * someone says where it goes.
 */
import { describe, expect, it } from "vitest";

import { CORE_LABELS } from "../../secrets/core-labels";
import {
  SETTINGS_CARRIED_ELSEWHERE,
  settingsMarkOf,
  settingsPartTables,
  settingsTables,
} from "../site/settings-part";

/** Every core setting, as `table.column`. */
function everyCoreSetting(): Array<[string, string]> {
  return Object.entries(CORE_LABELS).flatMap(([table, labels]) =>
    Object.entries(labels.columns ?? {})
      .filter(([, label]) => label === "settings")
      .map(([column]): [string, string] => [table, column])
  );
}

describe("the mark of every core setting", () => {
  it("is content or site, for every one", () => {
    const settings = everyCoreSetting();
    expect(settings.length).toBeGreaterThan(50);
    for (const [table, column] of settings) {
      expect(["content", "site"], `${table}.${column}`).toContain(
        settingsMarkOf(table, column)
      );
    }
  });

  it("is site for what describes this site, and content for the rest", () => {
    expect(settingsMarkOf("site_settings", "site_url")).toBe("site");
    expect(settingsMarkOf("site_settings", "application_name")).toBe("content");
    expect(settingsMarkOf("nextly_languages", "code")).toBe("content");
    expect(settingsMarkOf("email_brand", "accent_color")).toBe("content");
  });

  it("is site for every column a table names as describing this site", () => {
    for (const [table, labels] of Object.entries(CORE_LABELS)) {
      for (const column of labels.siteSpecific ?? []) {
        if (labels.columns?.[column] !== "settings") continue;
        expect(settingsMarkOf(table, column), `${table}.${column}`).toBe(
          "site"
        );
      }
    }
  });

  it("is no mark for a value that is not a setting", () => {
    // A person's address, a secret and a column no label names are not
    // settings, whatever table they sit in.
    expect(settingsMarkOf("site_settings", "admin_email")).toBeUndefined();
    expect(settingsMarkOf("email_providers", "configuration")).toBeUndefined();
    expect(settingsMarkOf("site_settings", "no_such_column")).toBeUndefined();
    expect(settingsMarkOf("no_such_table", "id")).toBeUndefined();
  });
});

describe("where each settings table goes", () => {
  it("is the settings part, or a part named for it, for every table holding settings", () => {
    const part = new Set(settingsPartTables());
    for (const table of settingsTables()) {
      const elsewhere = Object.hasOwn(SETTINGS_CARRIED_ELSEWHERE, table);
      expect(part.has(table) !== elsewhere, table).toBe(true);
    }
    expect(part.has("site_settings")).toBe(true);
  });

  it("names elsewhere only tables that hold settings", () => {
    const tables = new Set(settingsTables());
    for (const table of Object.keys(SETTINGS_CARRIED_ELSEWHERE)) {
      expect(tables.has(table), table).toBe(true);
    }
  });
});
