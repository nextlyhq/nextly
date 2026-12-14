/**
 * What plugins label through their archive hook, as the outgoing filter
 * applies it: a row a rule labels runtime that a backup carries, a row a
 * rule labels none of, the plugins' settings keys, and entries of the
 * collections and Singles plugins label.
 *
 * Each case pairs what must stay with what must go under another profile, so
 * a filter that drops everything fails as surely as one that drops nothing.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { loadDialectTables } from "../../../../database/dialect-tables";
import type { RowLabel, TableLabels } from "../core-labels";
import type { OutgoingProfile } from "../labels";
import {
  createOutgoingFilter,
  type OutgoingFilterOptions,
} from "../outgoing-filter";

const EXPORT: OutgoingProfile = { kind: "export", includePersonal: false };
const PEOPLE: OutgoingProfile = { kind: "export", includePersonal: true };
const BACKUP: OutgoingProfile = { kind: "backup" };

beforeAll(async () => {
  await loadDialectTables("postgresql");
});

function filterFor(
  profile: OutgoingProfile,
  options: Omit<OutgoingFilterOptions, "dialect" | "profile"> = {}
) {
  return createOutgoingFilter({ dialect: "postgresql", profile, ...options });
}

/** A key-value table labelled row by row, with no column labels of its own. */
function optionsTable(
  labelFor: (
    value: unknown,
    row: Readonly<Record<string, unknown>>
  ) => RowLabel | null | undefined
): OutgoingFilterOptions["otherTables"] {
  const labels: TableLabels = {
    why: "a key-value store",
    columns: {},
    rows: { decidedBy: "key", labelFor },
  };
  return { p__options: { labels, columns: ["key", "value"] } };
}

describe("a row rule's labels", () => {
  const rule = (key: unknown): RowLabel | undefined =>
    key === "starter"
      ? { label: "runtime", keptInBackups: true }
      : key === "lock"
        ? "runtime"
        : key === "css"
          ? "settings"
          : undefined;

  it("carries a runtime row a backup keeps in a backup and never in an export", () => {
    const row = { key: "starter", value: "component ids" };
    const otherTables = optionsTable(rule);
    expect(filterFor(BACKUP, { otherTables }).row("p__options", row)).toEqual(
      row
    );
    expect(
      filterFor(PEOPLE, { otherTables }).row("p__options", row)
    ).toBeNull();
    // A plain runtime row goes nowhere, and a settings row everywhere.
    const lock = { key: "lock", value: "held" };
    expect(
      filterFor(BACKUP, { otherTables }).row("p__options", lock)
    ).toBeNull();
    const css = { key: "css", value: "body {}" };
    expect(filterFor(EXPORT, { otherTables }).row("p__options", css)).toEqual(
      css
    );
  });

  it("keeps a row its rule labels none of home, naming it in a warning", () => {
    const filter = filterFor(BACKUP, { otherTables: optionsTable(() => null) });

    expect(filter.row("p__options", { key: "mystery", value: "x" })).toBeNull();
    expect(filter.warnings()).toEqual([
      { table: "p__options", row: "mystery" },
    ]);
  });

  it("hands the rule the whole row, beside the deciding value", () => {
    const seen: unknown[] = [];
    const filter = filterFor(BACKUP, {
      otherTables: optionsTable((value, row) => {
        seen.push([value, row]);
        return "settings";
      }),
    });
    const row = { key: "css", value: "body {}" };
    filter.row("p__options", row);

    expect(seen).toEqual([["css", row]]);
  });
});

describe("the plugins' settings keys", () => {
  const PLUGIN = "@test/labels";
  const pluginSettings: Readonly<
    Record<string, Readonly<Record<string, RowLabel>>>
  > = {
    [PLUGIN]: {
      reportCache: "runtime",
      recipients: "personal",
      apiKey: "settings",
      starter: { label: "runtime", keptInBackups: true },
    },
  };

  function settingsRow(owner: string, key: string, isSecret = false) {
    return {
      owner,
      key,
      value: `"${key} value"`,
      is_secret: isSecret,
      updated_at: "2026-01-01",
      updated_by: null,
    };
  }

  /** Which of `keys` leave under `profile`, as the filter answers. */
  function leaving(profile: OutgoingProfile, keys: string[], owner = PLUGIN) {
    const filter = filterFor(profile, { pluginSettings });
    return keys.filter(
      key =>
        filter.row(
          "nextly_plugin_settings",
          settingsRow(owner, key, key === "apiKey")
        ) !== null
    );
  }

  it("labels each key as its plugin does, a backup keeping the runtime key it marks", () => {
    const keys = ["reportCache", "recipients", "starter"];
    expect(leaving(EXPORT, keys)).toEqual([]);
    expect(leaving(PEOPLE, keys)).toEqual(["recipients"]);
    expect(leaving(BACKUP, keys)).toEqual(["recipients", "starter"]);
  });

  it("keeps a declared secret secret whatever its label says", () => {
    expect(leaving(PEOPLE, ["apiKey"])).toEqual([]);
    expect(leaving(BACKUP, ["apiKey"])).toEqual(["apiKey"]);
  });

  it("keeps a key its plugin left unlabelled home, naming the plugin and the key", () => {
    const filter = filterFor(BACKUP, { pluginSettings });

    expect(
      filter.row("nextly_plugin_settings", settingsRow(PLUGIN, "theme"))
    ).toBeNull();
    expect(filter.warnings()).toEqual([
      { table: "nextly_plugin_settings", row: `${PLUGIN}: theme` },
    ]);
  });

  it("keeps every key of a plugin that labels none home, naming it, and its secret secret", () => {
    const OTHER = "@test/other";
    for (const profile of [EXPORT, PEOPLE, BACKUP]) {
      expect(leaving(profile, ["theme"], OTHER)).toEqual([]);
    }
    const filter = filterFor(EXPORT, { pluginSettings });
    filter.row("nextly_plugin_settings", settingsRow(OTHER, "theme"));
    expect(filter.warnings()).toEqual([
      { table: "nextly_plugin_settings", row: `${OTHER}: theme` },
    ]);
    // Its declared secret is still core's to label: in a backup, sealed.
    expect(leaving(BACKUP, ["apiKey"], OTHER)).toEqual(["apiKey"]);
    expect(leaving(EXPORT, ["apiKey"], OTHER)).toEqual([]);
    // A key named like an inherited member finds no label of the plugin's.
    expect(leaving(BACKUP, ["toString"])).toEqual([]);
  });

  it("keeps a plugin's settings home when the writer is handed no plugin labels at all", () => {
    const filter = filterFor(BACKUP);

    expect(
      filter.row("nextly_plugin_settings", settingsRow(PLUGIN, "theme"))
    ).toBeNull();
    expect(filter.warnings()).toEqual([
      { table: "nextly_plugin_settings", row: `${PLUGIN}: theme` },
    ]);
  });
});

describe("an entry of a collection or Single a plugin labels", () => {
  const items = {
    why: "a plugin's items",
    label: "content" as const,
    fields: { ownerEmail: "personal" as const },
    siteSpecific: ["verification"],
    declared: ["title", "ownerEmail", "verification"],
  };
  const entities: OutgoingFilterOptions["entities"] = {
    collections: {
      items,
      submissions: { why: "sent", label: "personal", declared: ["email"] },
      sends: {
        why: "replies",
        label: "runtime",
        keptInBackups: true,
        declared: ["reply"],
      },
      partial: { why: "half", fields: { a: "content" }, declared: ["a", "b"] },
    },
    singles: { site: { why: "site", declared: ["name"] } },
  };
  const entry = {
    id: "e1",
    title: "Title",
    ownerEmail: "owner@example.test",
    verification: "code",
  };
  const collection = (slug: string) => ({ kind: "collection" as const, slug });

  it("lets each value go as its field's label or the entity's says", () => {
    expect(
      filterFor(EXPORT, { entities }).entry(collection("items"), entry)
    ).toEqual({ id: "e1", title: "Title" });
    expect(
      filterFor(PEOPLE, { entities }).entry(collection("items"), entry)
    ).toEqual({ id: "e1", title: "Title", ownerEmail: "owner@example.test" });
    // What describes this site goes in a backup of it, and nowhere else.
    expect(
      filterFor(BACKUP, { entities }).entry(collection("items"), entry)
    ).toEqual(entry);
  });

  it("keeps a wholly personal entry out of an export without people, and a runtime one kept in backups out of every export", () => {
    const sent = { id: "s1", email: "a@example.test" };
    expect(
      filterFor(EXPORT, { entities }).entry(collection("submissions"), sent)
    ).toBeNull();
    expect(
      filterFor(PEOPLE, { entities }).entry(collection("submissions"), sent)
    ).toEqual(sent);
    const reply = { id: "r1", reply: "250 OK" };
    expect(
      filterFor(PEOPLE, { entities }).entry(collection("sends"), reply)
    ).toBeNull();
    expect(
      filterFor(BACKUP, { entities }).entry(collection("sends"), reply)
    ).toEqual(reply);
  });

  it("keeps a declared field with no label home, with a warning, and lets core's own values travel as content", () => {
    const filter = filterFor(BACKUP, { entities });

    expect(
      filter.entry(collection("partial"), { id: "p1", a: 1, b: 2 })
    ).toEqual({ id: "p1", a: 1 });
    expect(
      filter.entry({ kind: "single", slug: "site" }, { name: "N" })
    ).toBeNull();
    expect(filter.warnings()).toEqual([
      { collection: "partial", field: "b" },
      { single: "site", field: "name" },
    ]);
  });

  it("lets an entity nobody labelled travel whole, as an app's collections do", () => {
    const values = { id: "x1", body: "text" };
    expect(
      filterFor(EXPORT, { entities }).entry(collection("pages"), values)
    ).toEqual(values);
  });

  it("keeps a value keyed __proto__ a value", () => {
    const values = JSON.parse('{"id":"x2","__proto__":"kept"}') as Record<
      string,
      unknown
    >;
    const kept = filterFor(BACKUP, {
      entities: {
        collections: { odd: { why: "odd", label: "content", declared: [] } },
      },
    }).entry(collection("odd"), values);

    expect(kept === null ? [] : Object.keys(kept)).toEqual(["id", "__proto__"]);
  });

  it("tells a writer the profile it was built for", () => {
    expect(filterFor(PEOPLE).profile).toEqual(PEOPLE);
  });
});
