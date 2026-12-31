/**
 * Guards the shared server-side entry validator: every collection and
 * single write runs these rules (required, length, range, pattern,
 * options, cardinality, nested rows) regardless of the writer, so a
 * regression here would let invalid data reach the database.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  NOT_AN_ENTRY_WRITE,
  numberRule,
  validateEntryData,
  type ValidatableField,
} from "../entry-validation";
import {
  clearFieldFunctions,
  registerFieldFunctions,
} from "../field-level-registry/registry";

const FIELDS: ValidatableField[] = [
  { name: "title", type: "text", required: true, minLength: 3, maxLength: 10 },
  { name: "contact", type: "email" },
  { name: "score", type: "number", validation: { min: 1, max: 5 } },
  { name: "active", type: "checkbox" },
  { name: "published_on", type: "date" },
  {
    name: "tier",
    type: "select",
    options: [{ value: "free" }, { value: "pro" }],
  },
  { name: "tags", type: "chips", validation: { minChips: 1, maxChips: 3 } },
  {
    name: "sections",
    type: "repeater",
    validation: { maxRows: 2 },
    fields: [{ name: "heading", type: "text", required: true }],
  },
  {
    name: "sku",
    type: "text",
    validation: {
      pattern: "^[A-Z]{3}-\\d+$",
      message: "Must look like ABC-123",
    },
  },
];

async function issuesFor(
  data: Record<string, unknown>,
  mode: "create" | "update" = "create"
) {
  return validateEntryData(data, FIELDS, { mode });
}

describe("validateEntryData", () => {
  it("passes a fully valid create", async () => {
    const issues = await issuesFor({
      title: "Hello",
      contact: "a@b.co",
      score: 3,
      active: true,
      published_on: "2026-07-17",
      tier: "pro",
      tags: ["one"],
      sections: [{ heading: "Intro" }],
      sku: "ABC-123",
    });
    expect(issues).toEqual([]);
  });

  it("reports required fields on create, all at once", async () => {
    const issues = await issuesFor({});
    expect(issues).toEqual([
      { path: "title", code: "REQUIRED", message: "title is required." },
    ]);
  });

  it("names only the title when an entry's title and address are both empty", async () => {
    // The address is made from the title once there is one, so the title is
    // the field to fill; the address is named where the title is present.
    const fields: ValidatableField[] = [
      { name: "title", type: "text", required: true },
      { name: "slug", type: "text", required: true, unique: true },
    ];
    expect(
      await validateEntryData({ title: "", slug: null }, fields, {
        mode: "create",
      })
    ).toEqual([
      { path: "title", code: "REQUIRED", message: "title is required." },
    ]);
    expect(
      await validateEntryData({ title: "Spring", slug: null }, fields, {
        mode: "create",
      })
    ).toEqual([
      { path: "slug", code: "REQUIRED", message: "slug is required." },
    ]);
  });

  it("enforces length, range, format, options, and pattern", async () => {
    const issues = await issuesFor({
      title: "ab",
      contact: "not-an-email",
      score: 9,
      active: "yes",
      published_on: "not a date at all",
      tier: "enterprise",
      tags: [],
      sku: "abc123",
    });
    const byPath = Object.fromEntries(issues.map(i => [i.path, i.code]));
    expect(byPath).toEqual({
      title: "TOO_SHORT",
      contact: "INVALID_FORMAT",
      score: "TOO_HIGH",
      active: "INVALID_TYPE",
      published_on: "INVALID_FORMAT",
      tier: "INVALID_OPTION",
      tags: "TOO_FEW_ROWS",
      sku: "INVALID_FORMAT",
    });
    // Pattern message from the schema is used verbatim (with period).
    expect(issues.find(i => i.path === "sku")?.message).toBe(
      "Must look like ABC-123."
    );
  });

  it("update mode skips absent keys but rejects emptied required fields", async () => {
    // Absent title on update: untouched, no issue.
    expect(await issuesFor({ score: 4 }, "update")).toEqual([]);
    // Explicitly emptied required field on update: violation.
    const issues = await issuesFor({ title: "" }, "update");
    expect(issues).toEqual([
      { path: "title", code: "REQUIRED", message: "title is required." },
    ]);
  });

  it("recurses into repeater rows with bracketed paths", async () => {
    const issues = await issuesFor({
      title: "Post",
      sections: [{ heading: "ok" }, {}, { heading: "also ok" }],
    });
    expect(issues).toEqual([
      {
        path: "sections",
        code: "TOO_MANY_ROWS",
        message: "sections must have at most 2 rows.",
      },
      {
        path: "sections[1].heading",
        code: "REQUIRED",
        message: "heading is required.",
      },
    ]);
  });

  it("accepts date-only strings, ISO datetimes, and Date instances", async () => {
    for (const value of ["2026-07-17", "2026-07-17T10:00:00Z", new Date()]) {
      expect(await issuesFor({ title: "Post", published_on: value })).toEqual(
        []
      );
    }
  });

  it("runs custom validate after built-in rules", async () => {
    const fields: ValidatableField[] = [
      {
        name: "code",
        type: "text",
        validate: value =>
          typeof value === "string" && value.startsWith("X")
            ? true
            : "Must start with X",
      },
    ];
    expect(
      await validateEntryData({ code: "X1" }, fields, { mode: "create" })
    ).toEqual([]);
    expect(
      await validateEntryData({ code: "Y1" }, fields, { mode: "create" })
    ).toEqual([
      { path: "code", code: "CUSTOM", message: "Must start with X." },
    ]);
  });

  it("does not reject on hostile (unsafe) stored patterns", async () => {
    const fields: ValidatableField[] = [
      {
        name: "v",
        type: "text",
        // Nested quantifier — the classic ReDoS shape; the safe-regex
        // guard must skip it rather than evaluate it.
        validation: { pattern: "^(a+)+$" },
      },
    ];
    expect(
      await validateEntryData({ v: "aaaaaaaaaaaaaaaaaaaaab" }, fields, {
        mode: "create",
      })
    ).toEqual([]);
  });

  it("enforces hasMany cardinality for text and number fields", async () => {
    const fields: ValidatableField[] = [
      { name: "tags", type: "text", hasMany: true },
      { name: "scores", type: "number", hasMany: true },
    ];
    // Scalars for hasMany fields are rejected.
    expect(
      await validateEntryData({ tags: "solo", scores: 3 }, fields, {
        mode: "create",
      })
    ).toEqual([
      { path: "tags", code: "INVALID_TYPE", message: "tags must be a list." },
      {
        path: "scores",
        code: "INVALID_TYPE",
        message: "scores must be a list.",
      },
    ]);
    // Arrays pass and each element is validated.
    expect(
      await validateEntryData({ tags: ["a", "b"], scores: [1, 2] }, fields, {
        mode: "create",
      })
    ).toEqual([]);
  });

  it("rejects malformed repeater rows instead of skipping them", async () => {
    const fields: ValidatableField[] = [
      {
        name: "sections",
        type: "repeater",
        fields: [{ name: "heading", type: "text", required: true }],
      },
    ];
    const issues = await validateEntryData(
      { sections: [{ heading: "ok" }, "bad", null, ["x"]] },
      fields,
      { mode: "create" }
    );
    expect(issues).toEqual([
      {
        path: "sections[1]",
        code: "INVALID_TYPE",
        message: "sections rows must be objects.",
      },
      {
        path: "sections[2]",
        code: "INVALID_TYPE",
        message: "sections rows must be objects.",
      },
      {
        path: "sections[3]",
        code: "INVALID_TYPE",
        message: "sections rows must be objects.",
      },
    ]);
  });

  it("judges no virtual field, in either spelling or nested in a row", async () => {
    // A virtual field stores nothing, so nothing about it can be missing or
    // malformed. The stored required field beside each is still reported.
    const issues = await validateEntryData(
      { computedTotal: "not a number" },
      [
        { name: "summary", type: "text", required: true, virtual: true },
        { name: "computedTotal", type: "number", virtual: true },
        {
          name: "stats",
          type: "group",
          options: { virtual: true },
          fields: [{ name: "views", type: "number", required: true }],
        },
        {
          name: "rows",
          type: "repeater",
          fields: [
            { name: "derived", type: "text", required: true, virtual: true },
            { name: "label", type: "text", required: true },
          ],
        },
        { name: "author", type: "text", required: true },
      ],
      { mode: "create" }
    );
    expect(issues.map(issue => issue.path)).toEqual(["author"]);

    const rowIssues = await validateEntryData(
      { author: "Ada", rows: [{}] },
      [
        {
          name: "rows",
          type: "repeater",
          fields: [
            { name: "derived", type: "text", required: true, virtual: true },
            { name: "label", type: "text", required: true },
          ],
        },
      ],
      { mode: "create" }
    );
    expect(rowIssues.map(issue => issue.path)).toEqual(["rows[0].label"]);
  });

  describe("required password on update", () => {
    const fields: ValidatableField[] = [
      { name: "email", type: "email", required: true },
      { name: "password", type: "password", required: true },
    ];

    it("keeps requiring a password on create when left empty", async () => {
      const issues = await validateEntryData(
        { email: "a@b.co", password: "" },
        fields,
        { mode: "create" }
      );
      expect(issues).toEqual([
        {
          path: "password",
          code: "REQUIRED",
          message: "password is required.",
        },
      ]);
    });

    it("treats an empty password on update as 'keep current' (no REQUIRED)", async () => {
      // The admin edit form seeds a write-only password with "" to mean
      // "leave the stored hash"; hashPasswordFieldValues drops it later.
      for (const password of ["", "   ", undefined]) {
        const issues = await validateEntryData(
          { email: "a@b.co", password },
          fields,
          { mode: "update" }
        );
        expect(issues).toEqual([]);
      }
    });

    it("still validates a non-empty password on update", async () => {
      const constrained: ValidatableField[] = [
        {
          name: "password",
          type: "password",
          required: true,
          minLength: 8,
        },
      ];
      const issues = await validateEntryData(
        { password: "short" },
        constrained,
        { mode: "update" }
      );
      expect(issues).toEqual([
        {
          path: "password",
          code: "TOO_SHORT",
          message: "password must be at least 8 characters.",
        },
      ]);
    });
  });

  describe("scalar vs list select/radio", () => {
    const scalar: ValidatableField[] = [
      {
        name: "status",
        type: "select",
        options: [{ value: "draft" }, { value: "published" }],
      },
    ];
    const multi: ValidatableField[] = [
      {
        name: "status",
        type: "select",
        hasMany: true,
        options: [{ value: "draft" }, { value: "published" }],
      },
    ];

    it("rejects an array for a scalar select even when every element is valid", async () => {
      const issues = await validateEntryData(
        { status: ["draft", "published"] },
        scalar,
        { mode: "create" }
      );
      expect(issues).toEqual([
        {
          path: "status",
          code: "INVALID_TYPE",
          message: "status must be a single option.",
        },
      ]);
    });

    it("accepts a single valid option for a scalar select", async () => {
      const issues = await validateEntryData({ status: "draft" }, scalar, {
        mode: "create",
      });
      expect(issues).toEqual([]);
    });

    it("rejects an empty array for a scalar select (not treated as absent)", async () => {
      // `[]` is empty, but for a scalar choice it is a wrong-shaped value, not
      // an absent one — it must not slip past as an empty/optional value.
      const issues = await validateEntryData({ status: [] }, scalar, {
        mode: "create",
      });
      expect(issues).toEqual([
        {
          path: "status",
          code: "INVALID_TYPE",
          message: "status must be a single option.",
        },
      ]);
    });

    it("still treats an empty array as absent for a hasMany select (optional)", async () => {
      const issues = await validateEntryData({ status: [] }, multi, {
        mode: "create",
      });
      expect(issues).toEqual([]);
    });

    it("rejects an array for a scalar select even when no options are configured", async () => {
      // Shape validity is independent of option membership, so the array
      // guard must run even when the field declares no options.
      const noOptions: ValidatableField[] = [
        { name: "status", type: "select" },
      ];
      const issues = await validateEntryData(
        { status: ["a", "b"] },
        noOptions,
        { mode: "create" }
      );
      expect(issues).toEqual([
        {
          path: "status",
          code: "INVALID_TYPE",
          message: "status must be a single option.",
        },
      ]);
    });

    it("requires an array for a hasMany select and validates each element", async () => {
      const scalarInput = await validateEntryData({ status: "draft" }, multi, {
        mode: "create",
      });
      expect(scalarInput).toEqual([
        {
          path: "status",
          code: "INVALID_TYPE",
          message: "status must be a list.",
        },
      ]);
      const ok = await validateEntryData(
        { status: ["draft", "published"] },
        multi,
        { mode: "create" }
      );
      expect(ok).toEqual([]);
      const bad = await validateEntryData(
        { status: ["draft", "nope"] },
        multi,
        {
          mode: "create",
        }
      );
      expect(bad).toEqual([
        {
          path: "status[1]",
          code: "INVALID_OPTION",
          message: "status must be one of the configured options.",
        },
      ]);
    });
  });

  // i18n M5b: `required` on a localized field is enforced only for the default-locale write
  // (enforceLocalizedRequired). Other locales may leave it blank because the value falls back to
  // the default language. Shared (non-localized) required fields are always enforced.
  describe("language-aware required (localized fields)", () => {
    const LOCALIZED_FIELDS: ValidatableField[] = [
      { name: "code", type: "text", required: true }, // shared, always required
      { name: "heading", type: "text", required: true }, // localized, default-locale only
    ];

    it("enforces a localized required field when localized-required is enforced (default locale)", async () => {
      const issues = await validateEntryData({ code: "C" }, LOCALIZED_FIELDS, {
        mode: "create",
        localizedFieldNames: new Set(["heading"]),
        enforceLocalizedRequired: true,
      });
      expect(issues).toEqual([
        { path: "heading", code: "REQUIRED", message: "heading is required." },
      ]);
    });

    it("allows a blank localized required field when not enforced (non-default locale)", async () => {
      const issues = await validateEntryData({ code: "C" }, LOCALIZED_FIELDS, {
        mode: "create",
        localizedFieldNames: new Set(["heading"]),
        enforceLocalizedRequired: false,
      });
      expect(issues).toEqual([]);
    });

    it("still enforces a SHARED required field when localized-required is off", async () => {
      const issues = await validateEntryData(
        { heading: "H" },
        LOCALIZED_FIELDS,
        {
          mode: "create",
          localizedFieldNames: new Set(["heading"]),
          enforceLocalizedRequired: false,
        }
      );
      expect(issues).toEqual([
        { path: "code", code: "REQUIRED", message: "code is required." },
      ]);
    });

    it("enforces every required field when no localization context is supplied (default)", async () => {
      const issues = await validateEntryData({}, LOCALIZED_FIELDS, {
        mode: "create",
      });
      expect(issues.map(i => i.path).sort()).toEqual(["code", "heading"]);
    });

    it("does not relax a nested sub-field that shares a top-level localized field's name", async () => {
      // `enforceLocalizedRequired: false` must only relax the TOP-LEVEL localized field, matched by
      // `path === field.name`; a same-named required field nested in a row still errors.
      const nestedFields: ValidatableField[] = [
        {
          name: "rows",
          type: "repeater",
          fields: [{ name: "heading", type: "text", required: true }],
        },
      ];
      const issues = await validateEntryData(
        { rows: [{ heading: "" }] },
        nestedFields,
        {
          mode: "create",
          localizedFieldNames: new Set(["heading"]),
          enforceLocalizedRequired: false,
        }
      );
      expect(issues).toEqual([
        {
          path: "rows[0].heading",
          code: "REQUIRED",
          message: "heading is required.",
        },
      ]);
    });
  });
});

// A draft of a collection with Draft/Published may be saved with a required field still empty;
// only publishing holds the document to `required`. Every other rule still judges the values the
// draft does hold.
describe("validateEntryData: a draft's write", () => {
  const DRAFT_FIELDS: ValidatableField[] = [
    { name: "summary", type: "text", required: true },
    { name: "rating", type: "number", required: true },
    {
      name: "tier",
      type: "select",
      required: true,
      options: [{ value: "free" }, { value: "pro" }],
    },
    { name: "launch", type: "date", required: true },
    {
      name: "author",
      type: "relationship",
      relationTo: "users",
      required: true,
    },
    {
      name: "seo",
      type: "group",
      required: true,
      fields: [{ name: "metaTitle", type: "text", required: true }],
    },
    {
      name: "code",
      type: "text",
      validation: { pattern: "^[A-Z]+$", message: "Capitals only" },
    },
  ];
  const REQUIRED_PATHS = [
    "author",
    "launch",
    "rating",
    "seo",
    "summary",
    "tier",
  ];

  it("accepts a draft whose required text, number, select, date, relation and group are empty", async () => {
    const issues = await validateEntryData({}, DRAFT_FIELDS, {
      mode: "create",
      draft: true,
    });
    expect(issues).toEqual([]);
  });

  it("accepts a draft's required field inside a group left empty, and one cleared on update", async () => {
    expect(
      await validateEntryData({ seo: { metaTitle: "" } }, DRAFT_FIELDS, {
        mode: "create",
        draft: true,
      })
    ).toEqual([]);
    expect(
      await validateEntryData({ summary: "", rating: null }, DRAFT_FIELDS, {
        mode: "update",
        draft: true,
      })
    ).toEqual([]);
  });

  it("still refuses a draft's value of the wrong type, a failed pattern or an unknown option", async () => {
    const issues = await validateEntryData(
      { rating: "five", launch: "not a date", tier: "gold", code: "abc" },
      DRAFT_FIELDS,
      { mode: "create", draft: true }
    );
    expect(Object.fromEntries(issues.map(i => [i.path, i.code]))).toEqual({
      rating: "INVALID_TYPE",
      launch: "INVALID_FORMAT",
      tier: "INVALID_OPTION",
      code: "INVALID_FORMAT",
    });
  });

  it("still requires a password on a draft, which publishing cannot read back", async () => {
    const fields: ValidatableField[] = [
      { name: "pin", type: "password", required: true },
      {
        name: "account",
        type: "group",
        fields: [{ name: "secret", type: "password", required: true }],
      },
    ];
    const issues = await validateEntryData({ account: {} }, fields, {
      mode: "create",
      draft: true,
    });
    expect(issues.map(i => [i.path, i.code])).toEqual([
      ["pin", "REQUIRED"],
      ["account.secret", "REQUIRED"],
    ]);
  });

  it("refuses the same empty fields on a write that is not a draft, naming each", async () => {
    const issues = await validateEntryData({}, DRAFT_FIELDS, {
      mode: "create",
    });
    expect(issues.every(i => i.code === "REQUIRED")).toBe(true);
    expect(issues.map(i => i.path).sort()).toEqual(REQUIRED_PATHS);
    expect(issues.find(i => i.path === "summary")?.message).toBe(
      "summary is required."
    );
    // `draft: false` is the same as leaving it out.
    expect(
      (
        await validateEntryData({}, DRAFT_FIELDS, {
          mode: "create",
          draft: false,
        })
      )
        .map(i => i.path)
        .sort()
    ).toEqual(REQUIRED_PATHS);
  });
});

describe("validateEntryData: icon fields", () => {
  const ICON_FIELDS: ValidatableField[] = [{ name: "badge", type: "icon" }];
  const iconIssues = (badge: unknown) =>
    validateEntryData({ badge }, ICON_FIELDS, { mode: "create" });

  it("accepts an icon id, including one from a set nobody registered", async () => {
    expect(await iconIssues("lucide:star")).toEqual([]);
    expect(await iconIssues("lucide:arrow-up-right")).toEqual([]);
    // Sets are registered at runtime, so an unknown set or name is stored
    // as given and reported elsewhere, never refused here.
    expect(await iconIssues("acme:not-a-real-icon")).toEqual([]);
  });

  it("refuses a value that is not an icon id's shape", async () => {
    for (const bad of ["Star", "lucide:", ":star", "lucide:Star", "a:b:c"]) {
      expect(await iconIssues(bad), bad).toEqual([
        {
          path: "badge",
          code: "INVALID_FORMAT",
          message: 'badge must be an icon id such as "lucide:star".',
        },
      ]);
    }
  });

  it("accepts a 255-character id and refuses a 256-character one, which its column cannot hold", async () => {
    const longest = `lucide:${"a".repeat(255 - "lucide:".length)}`;
    expect(await iconIssues(longest)).toEqual([]);
    expect(await iconIssues(`${longest}a`)).toEqual([
      {
        path: "badge",
        code: "INVALID_FORMAT",
        message: 'badge must be an icon id such as "lucide:star".',
      },
    ]);
  });

  it("refuses a value that is not a string", async () => {
    expect(await iconIssues(42)).toEqual([
      {
        path: "badge",
        code: "INVALID_TYPE",
        message: "badge must be an icon id.",
      },
    ]);
  });

  // A group with no name only lays fields out: its fields are stored, and judged, at the level it
  // sits in. A group with a name holds its own value, and a repeater with no name holds rows.
  describe("a group with no name", () => {
    const laidOut: ValidatableField[] = [
      { name: "title", type: "text" },
      {
        type: "group",
        fields: [
          { name: "subtitle", type: "text", required: true, maxLength: 5 },
        ],
      },
    ];

    it("judges the fields it lays out at its own level", async () => {
      expect(await validateEntryData({}, laidOut, { mode: "create" })).toEqual([
        {
          path: "subtitle",
          code: "REQUIRED",
          message: "subtitle is required.",
        },
      ]);
      expect(
        await validateEntryData({ subtitle: "far too long" }, laidOut, {
          mode: "create",
        })
      ).toEqual([expect.objectContaining({ path: "subtitle" })]);
      expect(
        await validateEntryData({ subtitle: "ok" }, laidOut, { mode: "create" })
      ).toEqual([]);
    });

    it("leaves an absent key alone on update, as at any level", async () => {
      expect(
        await validateEntryData({ title: "t" }, laidOut, { mode: "update" })
      ).toEqual([]);
    });
  });
});

/**
 * A bound is a JavaScript number, and a decimal's text is judged as the number
 * it names. MySQL's driver hands a bound beyond 9007199254740991 in a stored
 * definition back as text: it holds exactly as the number does.
 */
describe("validateEntryData: a decimal's bounds", () => {
  const weigh = async (
    bounds: Record<string, unknown>,
    weight: number | string,
    dialect?: "sqlite"
  ) =>
    (
      await validateEntryData(
        { weight },
        [
          {
            name: "weight",
            type: "number",
            dbType: "decimal",
            ...bounds,
          } as ValidatableField,
        ],
        { mode: "update", fieldGroupRow: true, ...(dialect ? { dialect } : {}) }
      )
    ).map(({ code }) => code);

  it.each([
    ["a number", 1e18],
    ["its text", "1000000000000000000"],
    ["its text with an exponent", "1e18"],
  ])("hold a maximum and a minimum given as %s", async (_, bound) => {
    const negative = typeof bound === "number" ? -bound : `-${bound}`;
    for (const write of [(v: string) => v, Number]) {
      const above = write("1000000000000001000");
      const below = write("999999999999999000");
      for (const max of [{ max: bound }, { validation: { max: bound } }]) {
        expect(await weigh(max, above)).toEqual(["TOO_HIGH"]);
        expect(await weigh(max, below)).toEqual([]);
      }
      expect(await weigh({ min: bound }, above)).toEqual([]);
      expect(await weigh({ min: bound }, below)).toEqual(["TOO_LOW"]);
      expect(
        await weigh({ min: negative }, write("-1000000000000001000"))
      ).toEqual(["TOO_LOW"]);
      expect(
        await weigh({ max: negative }, write("-999999999999999000"))
      ).toEqual(["TOO_HIGH"]);
    }
    expect(await weigh({ max: bound }, Infinity)).toEqual(["TOO_HIGH"]);
    // At the bound.
    expect(
      await weigh({ min: bound, max: bound }, "1000000000000000000")
    ).toEqual([]);
    expect(
      await weigh({ min: negative, max: negative }, "-1000000000000000000")
    ).toEqual([]);
    // Nearer to it than a JavaScript number can tell: past it by its digits, and at it where SQLite
    // keeps the value as that very number.
    for (const [at, past, pastBelow] of [
      ["1000000000000000000.000001", "TOO_HIGH", "TOO_LOW"],
      ["999999999999999999.999999", "TOO_LOW", "TOO_HIGH"],
    ] as const) {
      expect(await weigh({ min: bound, max: bound }, at), at).toEqual([past]);
      expect(await weigh({ min: bound, max: bound }, at, "sqlite"), at).toEqual(
        []
      );
      const below = `-${at}`;
      expect(
        await weigh({ min: negative, max: negative }, below),
        below
      ).toEqual([pastBelow]);
      expect(
        await weigh({ min: negative, max: negative }, below, "sqlite"),
        below
      ).toEqual([]);
    }
  });

  it("let the bound's own number pass, however SQLite spells it", async () => {
    for (const [bound, read, beyond, byDigits] of [
      [
        98765432109876.7,
        "98765432109876.703",
        "98765432109876.8",
        ["TOO_HIGH"],
      ],
      [80198430807771.8, "80198430807771.797", "80198430807771.9", ["TOO_LOW"]],
      [0.000012, "1.2e-05", "1.3e-05", []],
    ] as const) {
      // At the bound where SQLite keeps it, as the very number it reads back that way.
      expect(
        await weigh({ min: bound, max: bound }, read, "sqlite"),
        read
      ).toEqual([]);
      // Where the column keeps the digits, past it by them, unless they are the bound's own.
      expect(await weigh({ min: bound, max: bound }, read), read).toEqual(
        byDigits
      );
      expect(await weigh({ max: bound }, beyond), beyond).toEqual(["TOO_HIGH"]);
      expect(await weigh({ min: -bound }, `-${beyond}`), beyond).toEqual([
        "TOO_LOW",
      ]);
    }
  });

  it("is no rule where a number could hold it, or it is none, as before", async () => {
    for (const bound of [
      "5",
      "-5",
      "1.5",
      "9007199254740991",
      "-9007199254740991",
      "",
      " ",
      "many",
      "1,5",
      "0x10",
      "Infinity",
      "1e999",
    ]) {
      for (const weight of ["-7", "7"]) {
        expect(await weigh({ min: bound }, weight), bound).toEqual([]);
        expect(await weigh({ max: bound }, weight), bound).toEqual([]);
      }
      expect(
        numberRule({ name: "n", type: "number", max: bound } as never, "max"),
        bound
      ).toBeUndefined();
    }
  });

  it("starts no length rule given as text", async () => {
    const write = (maxLength: unknown) =>
      validateEntryData(
        { word: "longer" },
        [{ name: "word", type: "text", maxLength } as ValidatableField],
        { mode: "update" }
      );
    expect(await write("5")).toEqual([]);
    expect((await write(5)).map(({ code }) => code)).toEqual(["TOO_LONG"]);
  });
});

describe("a validation that leaves a field's own validate to the save", () => {
  afterEach(() => {
    clearFieldFunctions();
  });

  it("runs none at any depth, and judges every other rule", async () => {
    const run: string[] = [];
    const own = (name: string) => ({
      name,
      type: "text",
      maxLength: 4,
      validate: () => {
        run.push(name);
        return "Not this";
      },
    });
    registerFieldFunctions("fieldGroup", "card", [own("inCard")]);
    const judge = (value: string, options: { ownValidators?: boolean }) =>
      validateEntryData(
        { top: value, box: { inBox: value, card: { inCard: value } } },
        [
          own("top"),
          {
            name: "box",
            type: "group",
            fields: [
              own("inBox"),
              { name: "card", type: "component", component: "card" },
            ],
          },
        ] as ValidatableField[],
        {
          mode: "create",
          write: NOT_AN_ENTRY_WRITE,
          componentFields: () =>
            [
              { name: "inCard", type: "text", maxLength: 4 },
            ] as ValidatableField[],
          ...options,
        }
      );
    const places = ["top", "box.inBox", "box.card.inCard"];

    expect(await judge("ok", { ownValidators: false })).toEqual([]);
    const long = await judge("too long", { ownValidators: false });
    expect(long.map(({ path, code }) => [path, code])).toEqual(
      places.map(path => [path, "TOO_LONG"])
    );
    expect(run).toEqual([]);

    // The control: a validation that says nothing of them runs each.
    const asked = await judge("ok", {});
    expect(asked.map(({ path, code }) => [path, code])).toEqual(
      places.map(path => [path, "CUSTOM"])
    );
    expect(run).toEqual(["top", "inBox", "inCard"]);
  });
});
