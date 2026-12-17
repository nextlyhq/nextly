/**
 * The short list of safe settings whose before and after a row may keep.
 *
 * The list is exactly four kinds of setting, and each entry is proved to be
 * the kind it says: a role's name is the roles table's short name column, a
 * role's permissions are the two facts that row already keeps, each switch
 * is a boolean column on every dialect, and the site's name is the general
 * settings' own column. Then the gate every row passes when it is written
 * and when it is read: a pair the list does not name, or of the wrong shape,
 * is dropped and named; text is cut to the cap; a credential is refused.
 *
 * @module domains/audit/__tests__/safe-values.test
 */
import { getColumns, getTableName, type Table } from "drizzle-orm";
import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";

const warn = vi.hoisted(() => vi.fn());
vi.mock("../../../observability/logger", () => ({
  getNextlyLogger: () => ({ warn, error: vi.fn(), info: vi.fn() }),
}));

import { roles as rolesMysql } from "../../../schemas/rbac/mysql";
import { roles as rolesPg } from "../../../schemas/rbac/postgres";
import { roles as rolesSqlite } from "../../../schemas/rbac/sqlite";
import { siteSettingsMysql } from "../../../schemas/site-settings/mysql";
import { siteSettingsPg } from "../../../schemas/site-settings/postgres";
import { siteSettingsSqlite } from "../../../schemas/site-settings/sqlite";
import { userFieldDefinitionsMysql } from "../../../schemas/user-field-definitions/mysql";
import { userFieldDefinitionsPg } from "../../../schemas/user-field-definitions/postgres";
import { userFieldDefinitionsSqlite } from "../../../schemas/user-field-definitions/sqlite";
import { nextlyWebhooks as webhooksMysql } from "../../../schemas/webhooks/mysql";
import { nextlyWebhooks as webhooksPg } from "../../../schemas/webhooks/postgres";
import { nextlyWebhooks as webhooksSqlite } from "../../../schemas/webhooks/sqlite";
import { LockedBaseline } from "../../../shared/lib/locked-baseline";
import { declaredFactsOf, keepDeclaredFacts } from "../activity-types";
import { holdsKnownCredential } from "../attribution";
import { CONTENT_ACTIVITY_KINDS } from "../record-activity";
import {
  SAFE_TEXT_MAX,
  SAFE_VALUE_KINDS,
  SAFE_VALUE_LIST,
  safeValueChanges,
  type RoleNameEntry,
  type SafeValueEntry,
  type SafeValueInput,
  type SafeValueKind,
  type SiteNameEntry,
} from "../safe-values";
import { SECURITY_KINDS } from "../security-kinds";
import { SETTINGS_ACTIVITY_KINDS } from "../settings-activity-namespaces";

/** A GitHub token's shape, built from parts so no scanner reads it as one. */
const TOKEN = ["ghp", "0123456789abcdefghijABCDEFGHIJ012345"].join("_");

/**
 * A signed token as one is pasted into a field: a JWT whose claims carry an
 * address, 191 characters long, built from parts so no scanner reads it as
 * one. Cut to the cap, it loses its last dot, and with it the shape that
 * marks it as a credential, while the fragment still holds the claims.
 */
const JWT = [
  Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
    "base64url"
  ),
  Buffer.from(
    JSON.stringify({
      sub: "1234567890",
      email: "jane.doe@example.com",
      name: "Jane",
      iat: 1516239022,
    })
  ).toString("base64url"),
  "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
].join(".");

/** `text` as the cap would cut it: 99 characters and an ellipsis. */
const cutAsTheCapDoes = (text: string) =>
  `${[...text].slice(0, SAFE_TEXT_MAX - 1).join("")}…`;

/** Each dialect's tables, as its schema bundle declares them. */
const DIALECT_TABLES: Readonly<Record<string, readonly Table[]>> = {
  postgresql: [rolesPg, siteSettingsPg, webhooksPg, userFieldDefinitionsPg],
  mysql: [
    rolesMysql,
    siteSettingsMysql,
    webhooksMysql,
    userFieldDefinitionsMysql,
  ],
  sqlite: [
    rolesSqlite,
    siteSettingsSqlite,
    webhooksSqlite,
    userFieldDefinitionsSqlite,
  ],
};

/** A column's Drizzle description, as much of it as these checks read. */
interface ColumnShape {
  name: string;
  columnType: string;
  length?: number;
}

/** The column `column` of the table `table` on `dialect`, by SQL names. */
function columnOf(dialect: string, table: string, column: string): ColumnShape {
  const found = DIALECT_TABLES[dialect].find(t => getTableName(t) === table);
  if (!found) throw new Error(`no ${table} table on ${dialect}`);
  const shape = Object.values(getColumns(found)).find(
    each => each.name === column
  );
  if (!shape) throw new Error(`no ${table}.${column} column on ${dialect}`);
  return shape as unknown as ColumnShape;
}

/** Drizzle's column types for a flag, per dialect. */
const BOOLEAN_TYPES: Readonly<Record<string, string>> = {
  postgresql: "PgBoolean",
  mysql: "MySqlBoolean",
  sqlite: "SQLiteBoolean",
};

/** Drizzle's column types for short text, per dialect. */
const TEXT_TYPES: Readonly<Record<string, readonly string[]>> = {
  postgresql: ["PgVarchar"],
  mysql: ["MySqlVarChar"],
  sqlite: ["SQLiteText"],
};

/** A before as a writer reads it under its lock: through a locking select. */
async function locked(value: unknown): Promise<LockedBaseline<unknown>> {
  const read = await LockedBaseline.select<unknown>(
    { select: async <R>() => [value] as R[] },
    "any",
    {}
  );
  return LockedBaseline.derive(read, rows => rows[0]);
}

beforeEach(() => warn.mockClear());

describe("the list is exactly four kinds of setting", () => {
  it("allows only a role's name, a role's permissions, a switch or the site name", () => {
    expectTypeOf<SafeValueKind>().toEqualTypeOf<
      "role-name" | "role-permissions" | "switch" | "site-name"
    >();
    expectTypeOf<SafeValueEntry["kind"]>().toEqualTypeOf<SafeValueKind>();
    expect([...SAFE_VALUE_KINDS].sort()).toEqual(
      [...new Set(SAFE_VALUE_LIST.map(entry => entry.kind))].sort()
    );
  });

  it("fixes a role name and the site name to their one field each", () => {
    expectTypeOf<RoleNameEntry["field"]>().toEqualTypeOf<"name">();
    expectTypeOf<RoleNameEntry["at"]>().toEqualTypeOf<"role-updated">();
    expectTypeOf<SiteNameEntry["field"]>().toEqualTypeOf<"applicationName">();
    expectTypeOf<SiteNameEntry["area"]>().toEqualTypeOf<"general">();
  });

  it("takes a writer's before only as a value read under the change's lock", () => {
    expectTypeOf(safeValueChanges)
      .parameter(1)
      .toEqualTypeOf<readonly SafeValueInput[]>();
    expectTypeOf<SafeValueInput["before"]>().toEqualTypeOf<
      LockedBaseline<unknown>
    >();
  });

  it("holds the list as reviewed", () => {
    expect(SAFE_VALUE_LIST).toMatchInlineSnapshot(`
      [
        {
          "at": "role-updated",
          "field": "name",
          "kind": "role-name",
          "trail": "audit",
        },
        {
          "at": "role-permissions-changed",
          "facts": [
            "added",
            "removed",
          ],
          "kind": "role-permissions",
          "trail": "audit",
        },
        {
          "area": "general",
          "at": "settings",
          "field": "applicationName",
          "kind": "site-name",
          "trail": "activity",
        },
        {
          "at": "webhooks",
          "column": {
            "name": "enabled",
            "table": "nextly_webhooks",
          },
          "field": "enabled",
          "kind": "switch",
          "trail": "activity",
        },
        {
          "at": "webhooks",
          "column": {
            "name": "send_from_staging",
            "table": "nextly_webhooks",
          },
          "field": "sendFromStaging",
          "kind": "switch",
          "trail": "activity",
        },
        {
          "area": "user-fields",
          "at": "settings",
          "column": {
            "name": "required",
            "table": "user_field_definitions",
          },
          "field": "required",
          "kind": "switch",
          "trail": "activity",
        },
        {
          "area": "user-fields",
          "at": "settings",
          "column": {
            "name": "is_active",
            "table": "user_field_definitions",
          },
          "field": "isActive",
          "kind": "switch",
          "trail": "activity",
        },
      ]
    `);
  });
});

describe("each entry is the kind it says", () => {
  it("a role's name: the role row's own name, a short text column", () => {
    const entry = SAFE_VALUE_LIST.find(each => each.kind === "role-name");
    expect(entry).toBeDefined();
    if (entry?.kind !== "role-name") return;
    expect(SECURITY_KINDS[entry.at].type).toBe("people");
    for (const dialect of Object.keys(DIALECT_TABLES)) {
      const column = columnOf(dialect, "roles", "name");
      expect(TEXT_TYPES[dialect], dialect).toContain(column.columnType);
      expect(column.length, dialect).toBeLessThanOrEqual(SAFE_TEXT_MAX);
    }
  });

  it("a role's permissions: the added and removed ids its row already keeps", () => {
    const entry = SAFE_VALUE_LIST.find(
      each => each.kind === "role-permissions"
    );
    expect(entry).toBeDefined();
    if (entry?.kind !== "role-permissions") return;
    expect(SECURITY_KINDS[entry.at].facts).toEqual(
      expect.arrayContaining([...entry.facts])
    );
  });

  it("each switch: a boolean column on every dialect, in a settings namespace", () => {
    const switches = SAFE_VALUE_LIST.filter(each => each.kind === "switch");
    for (const entry of switches) {
      if (entry.kind !== "switch") continue;
      expect(Object.keys(SETTINGS_ACTIVITY_KINDS)).toContain(entry.at);
      for (const dialect of Object.keys(DIALECT_TABLES)) {
        expect(
          columnOf(dialect, entry.column.table, entry.column.name).columnType,
          `${dialect} ${entry.column.table}.${entry.column.name}`
        ).toBe(BOOLEAN_TYPES[dialect]);
      }
    }
    // The four this release lists; a fifth is added only with sign-off.
    expect(switches).toHaveLength(4);
  });

  it("the site name: the general settings' own name column", () => {
    const entry = SAFE_VALUE_LIST.find(each => each.kind === "site-name");
    expect(entry).toBeDefined();
    for (const dialect of Object.keys(DIALECT_TABLES)) {
      expect(TEXT_TYPES[dialect], dialect).toContain(
        columnOf(dialect, "site_settings", "application_name").columnType
      );
    }
  });

  it("names no field that could hold an address, a URL, a secret or content", () => {
    const forbidden =
      /email|url|address|password|secret|token|key|header|description|content|body|html|phone|label|placeholder|default/i;
    for (const entry of SAFE_VALUE_LIST) {
      if (!("field" in entry)) continue;
      expect(entry.field).not.toMatch(forbidden);
      if (entry.kind === "switch") {
        expect(entry.column.name).not.toMatch(forbidden);
      }
    }
  });

  it("is the only way in: no kind declares `values` among its facts", () => {
    const declarations = [
      ...Object.entries(SECURITY_KINDS),
      ...Object.entries(SETTINGS_ACTIVITY_KINDS),
      ...Object.entries(CONTENT_ACTIVITY_KINDS),
    ];
    expect(declarations.length).toBeGreaterThan(30);
    for (const [kind, declaration] of declarations) {
      expect(declaration.facts as readonly string[], kind).not.toContain(
        "values"
      );
    }
  });
});

/** The warnings a write gave about dropped facts. */
function drops() {
  return warn.mock.calls
    .map(([line]) => line as Record<string, unknown>)
    .filter(line => line.kind === "activity-fact-dropped");
}

describe("the gate a row passes when written", () => {
  const ROLE = { trail: "audit", kind: "role-updated" } as const;
  const ROLE_FACTS = SECURITY_KINDS["role-updated"].facts;

  it("keeps a listed pair as given", () => {
    expect(
      keepDeclaredFacts(
        {
          role: "editors",
          values: { name: { before: "Editors", after: "Content editors" } },
        },
        ROLE_FACTS,
        ROLE
      )
    ).toEqual({
      role: "editors",
      values: { name: { before: "Editors", after: "Content editors" } },
    });
    expect(drops()).toEqual([]);
  });

  it("drops an unlisted field passed with a value, names it, and still writes the row", () => {
    expect(
      keepDeclaredFacts(
        {
          role: "editors",
          values: {
            name: { before: "Editors", after: "Content editors" },
            description: { before: "Writes posts", after: "Writes pages" },
          },
        },
        ROLE_FACTS,
        ROLE
      )
    ).toEqual({
      role: "editors",
      values: { name: { before: "Editors", after: "Content editors" } },
    });
    expect(drops()).toEqual([
      {
        kind: "activity-fact-dropped",
        trail: "audit",
        activityKind: "role-updated",
        reason: "unlisted",
        facts: ["values.description"],
      },
    ]);
  });

  it("drops `values` on a kind the list has no entry for", () => {
    for (const at of [
      { trail: "audit", kind: "role-created" },
      { trail: "activity", kind: "collection" },
      { trail: "activity", kind: "system-runs" },
      { trail: "audit", kind: "acme.linked" },
    ] as const) {
      expect(
        keepDeclaredFacts(
          { values: { name: { before: "a", after: "b" } } },
          [],
          at
        ),
        at.kind
      ).toEqual({});
    }
  });

  it("drops a listed field filed under another area", () => {
    const pair = { applicationName: { before: "Acme", after: "Acme Studio" } };
    const facts = SETTINGS_ACTIVITY_KINDS.settings.facts;
    const at = { trail: "activity", kind: "settings" } as const;
    expect(
      keepDeclaredFacts({ area: "general", values: pair }, facts, at)
    ).toEqual({ area: "general", values: pair });
    expect(
      keepDeclaredFacts({ area: "sidebar-groups", values: pair }, facts, at)
    ).toEqual({ area: "sidebar-groups" });
  });

  it("drops a switch that is not true or false, and a name that is not text", () => {
    const webhooks = { trail: "activity", kind: "webhooks" } as const;
    for (const side of ["true", 1, {}, null]) {
      expect(
        keepDeclaredFacts(
          { values: { enabled: { before: side, after: false } } },
          [],
          webhooks
        )
      ).toEqual({});
    }
    for (const side of [3, { first: "a" }, ["a"], true]) {
      expect(
        keepDeclaredFacts(
          { values: { name: { before: side, after: "b" } } },
          ROLE_FACTS,
          ROLE
        )
      ).toEqual({});
    }
    expect(
      keepDeclaredFacts(
        { values: { name: { before: "a", after: "b", note: "c" } } },
        ROLE_FACTS,
        ROLE
      )
    ).toEqual({});
  });

  it("drops a pair whose before and after are the same", () => {
    expect(
      keepDeclaredFacts(
        { values: { name: { before: "Editors", after: "Editors" } } },
        ROLE_FACTS,
        ROLE
      )
    ).toEqual({});
  });

  it("cuts a value over the cap to one short of it, ending in an ellipsis", () => {
    const long = "A".repeat(150);
    const kept = keepDeclaredFacts(
      {
        area: "general",
        values: { applicationName: { before: null, after: long } },
      },
      SETTINGS_ACTIVITY_KINDS.settings.facts,
      { trail: "activity", kind: "settings" }
    );
    const after = (
      kept?.values as Record<string, { after: string }> | undefined
    )?.applicationName.after;
    expect(after).toBe(`${"A".repeat(SAFE_TEXT_MAX - 1)}…`);
    expect([...(after ?? "")]).toHaveLength(SAFE_TEXT_MAX);
  });

  it("drops a pair that reads the same once cut", () => {
    const stem = "B".repeat(120);
    expect(
      keepDeclaredFacts(
        {
          area: "general",
          values: {
            applicationName: { before: `${stem}one`, after: `${stem}two` },
          },
        },
        SETTINGS_ACTIVITY_KINDS.settings.facts,
        { trail: "activity", kind: "settings" }
      )
    ).toEqual({ area: "general" });
  });

  it("refuses a long credential whole, never keeping the cut fragment", () => {
    // The control: the whole token is a credential, and the fragment the cap
    // would leave is not one to the check, though it holds the address.
    expect([...JWT]).toHaveLength(191);
    expect(holdsKnownCredential(JWT)).toBe(true);
    const fragment = cutAsTheCapDoes(JWT);
    expect(holdsKnownCredential(fragment)).toBe(false);
    const general = { trail: "activity", kind: "settings" } as const;
    const facts = SETTINGS_ACTIVITY_KINDS.settings.facts;
    for (const values of [
      { applicationName: { before: "Acme", after: JWT } },
      { applicationName: { before: JWT, after: "Acme" } },
    ]) {
      warn.mockClear();
      const kept = keepDeclaredFacts(
        { area: "general", values },
        facts,
        general
      );
      expect(kept).toEqual({ area: "general" });
      expect(JSON.stringify(kept)).not.toContain(fragment.slice(0, 40));
      expect(drops()).toEqual([
        expect.objectContaining({
          reason: "credential",
          facts: ["values.applicationName"],
        }),
      ]);
    }
  });

  it("refuses it on the writer's whole path, from the helper through the gate", async () => {
    const changes = safeValueChanges(
      { trail: "activity", kind: "settings", area: "general" },
      [{ field: "applicationName", before: await locked("Acme"), after: JWT }]
    );
    expect(
      keepDeclaredFacts(
        { area: "general", values: changes?.pairs },
        SETTINGS_ACTIVITY_KINDS.settings.facts,
        { trail: "activity", kind: "settings" }
      )
    ).toEqual({ area: "general" });
  });

  it("refuses a name holding a credential", () => {
    expect(
      keepDeclaredFacts(
        { values: { name: { before: "Editors", after: TOKEN } } },
        ROLE_FACTS,
        ROLE
      )
    ).toEqual({});
    expect(drops()).toEqual([
      expect.objectContaining({
        reason: "credential",
        facts: ["values.name"],
      }),
    ]);
  });
});

describe("the gate a row passes when read", () => {
  it("hides a stored long credential whole, never the cut fragment", () => {
    const stored = {
      area: "general",
      values: { applicationName: { before: "Acme", after: JWT } },
    };
    const read = declaredFactsOf(
      stored,
      SETTINGS_ACTIVITY_KINDS.settings.facts,
      {
        trail: "activity",
        kind: "settings",
      }
    );
    expect(read).toEqual({ area: "general" });
    expect(JSON.stringify(read)).not.toContain(JWT.slice(0, 40));
  });

  it("hides a pair the list does not name, on a row written past the writer", () => {
    const stored = {
      role: "editors",
      values: {
        name: { before: "Editors", after: "Content editors" },
        description: { before: "Writes posts", after: "Writes pages" },
      },
    };
    expect(
      declaredFactsOf(stored, SECURITY_KINDS["role-updated"].facts, {
        trail: "audit",
        kind: "role-updated",
      })
    ).toEqual({
      role: "editors",
      values: { name: { before: "Editors", after: "Content editors" } },
    });
    // The same pair on a content row is not kept at all.
    expect(
      declaredFactsOf(stored, [], { trail: "activity", kind: "collection" })
    ).toEqual({});
    expect(drops()).toEqual([]);
  });
});

describe("a writer's pairs", () => {
  it("turn a switch's stored 0 or 1 into off or on, and leave out what did not move", async () => {
    const changes = safeValueChanges({ trail: "activity", kind: "webhooks" }, [
      { field: "enabled", before: await locked(0), after: true },
    ]);
    expect(changes?.pairs).toEqual({
      enabled: { before: false, after: true },
    });
    expect(
      safeValueChanges({ trail: "activity", kind: "webhooks" }, [
        { field: "enabled", before: await locked(1), after: true },
      ])
    ).toBeUndefined();
  });

  it("keep none for a name that was never set, and a long one whole for the gate to cut", async () => {
    const changes = safeValueChanges(
      { trail: "activity", kind: "settings", area: "general" },
      [
        {
          field: "applicationName",
          before: await locked(undefined),
          after: "C".repeat(200),
        },
      ]
    );
    // Whole here: the row's gate reads it for a credential, then cuts it.
    expect(changes?.pairs).toEqual({
      applicationName: { before: null, after: "C".repeat(200) },
    });
    expect(
      keepDeclaredFacts(
        { area: "general", values: changes?.pairs },
        SETTINGS_ACTIVITY_KINDS.settings.facts,
        { trail: "activity", kind: "settings" }
      )
    ).toEqual({
      area: "general",
      values: {
        applicationName: { before: null, after: `${"C".repeat(99)}…` },
      },
    });
  });
});
