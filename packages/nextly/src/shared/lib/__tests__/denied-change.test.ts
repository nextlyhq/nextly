/**
 * The promotion resolver, exercised directly.
 *
 * It is a pure function answering an intricate question over four documents,
 * and the integration suites reach it only through a whole publish, one shape
 * per test at considerable cost. The hard cases are shapes a caller cannot
 * see: a `Date` that must not be rebuilt as `{}`, a container whose contents
 * have two authors, a property present only on the live side. Those belong
 * here, where a shape costs three lines.
 *
 * @module shared/lib/__tests__/denied-change.test
 */
import { describe, expect, it } from "vitest";

import {
  currentFieldGroupTypeKey,
  readFieldGroupType,
} from "../../../domains/field-groups/storage/field-group-type-key";
import { NextlyError } from "../../../errors";
import {
  declaredFieldNames,
  EVERY_FIELD,
  fieldsHiddenFrom,
  keepDeniedAtStored,
  namedApart,
  keepPendingWhereDenied,
  pathsKeptFromCaller,
  resolvePromotedDocument,
  storedProvenance,
  type ShapeDefinitions,
  withPathsMoved,
} from "../denied-change";
import { idForKind } from "../id-for-kind";

/** Removes the named top-level or nested paths, as the field rules would. */
function denies(...paths: string[]) {
  return (document: Record<string, unknown>): Promise<void> => {
    for (const path of paths) {
      const segments = path.split(".");
      let cursor: Record<string, unknown> | undefined = document;
      for (const segment of segments.slice(0, -1)) {
        const next: unknown = cursor?.[segment];
        cursor =
          typeof next === "object" && next !== null
            ? (next as Record<string, unknown>)
            : undefined;
      }
      const last = segments[segments.length - 1];
      if (cursor && last) delete cursor[last];
    }
    return Promise.resolve();
  };
}

const allow = (): Promise<void> => Promise.resolve();

/** Denies `guarded` while `kind` is private: a rule that reads a sibling. */
/** Rules removing `field` from every row of the list `list`. */
function deniesInRowsOf(list: string, field: string) {
  return (document: Record<string, unknown>): Promise<void> => {
    for (const row of (document[list] ?? []) as Record<string, unknown>[]) {
      delete row[field];
    }
    return Promise.resolve();
  };
}

function deniesGuardedWhilePrivate(
  document: Record<string, unknown>
): Promise<void> {
  if (document.kind === "private") delete document.guarded;
  return Promise.resolve();
}

/**
 * The definitions of a schema in which only the field `name` of `owner` (or of the document) holds
 * field groups, and offers several.
 */
function severalAt([owner, name]: [
  string | undefined,
  string,
]): ShapeDefinitions {
  const here = (at: string | undefined, path: readonly string[]) =>
    at === owner && path.join(".") === name;
  return byType({ oneOfSeveral: here, holdsGroups: here });
}

/**
 * `definitions` naming each instance's field group by the type it names, in a field that holds
 * field groups: these schemas declare no field of one field group whose instances name none.
 */
function byType(
  definitions: Omit<ShapeDefinitions, "groupOf" | "judgesInstances">
): ShapeDefinitions {
  return {
    ...definitions,
    judgesInstances: true,
    groupOf: (owner, path, value) =>
      definitions.holdsGroups(owner, path) &&
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value)
        ? readFieldGroupType(value)
        : undefined,
  };
}

/**
 * A schema that says nothing to narrow any field: every field holds field groups and offers
 * several, each instance of the type it names. What the cases here judge without a schema of
 * their own.
 */
const ANY_SHAPE = byType({ oneOfSeveral: () => true, holdsGroups: () => true });

/** A schema in which no field holds field groups: a value that names one is the field's own. */
const NO_GROUPS = byType({
  oneOfSeveral: () => false,
  holdsGroups: () => false,
});

function resolve(
  input: Partial<Parameters<typeof resolvePromotedDocument>[0]> & {
    before: Record<string, unknown>;
    live: Record<string, unknown>;
  }
) {
  return resolvePromotedDocument({
    applyRules: allow,
    slug: "posts",
    definitions: ANY_SHAPE,
    ...input,
  });
}

describe("keepDeniedAtStored, rows sent without ids beside stored rows the rules keep", () => {
  const denySecret = (document: Record<string, unknown>) => {
    for (const row of (document.lines ?? []) as Record<string, unknown>[]) {
      delete row.secret;
    }
    return Promise.resolve();
  };
  const stored = { lines: [{ id: "s", secret: "kept" }] };
  const update = { lines: [{ words: "new" }] };

  it("refuses a save, asking for the rows' ids", async () => {
    await expect(
      keepDeniedAtStored({
        definitions: ANY_SHAPE,
        update,
        stored,
        applyRules: denySecret,
      })
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      publicData: {
        errors: [
          {
            code: "ROW_ID_REQUIRED",
            path: "lines",
            message: expect.stringContaining("added beside them"),
          },
        ],
      },
    });
  });

  it("refuses a resend whose new rows the rules would blank, rather than blank them", async () => {
    // As a create rule judges a new row: its `secret` stripped wherever the row has no id.
    const denySecretOnNewRows = (document: Record<string, unknown>) => {
      for (const row of (document.lines ?? []) as Record<string, unknown>[]) {
        if (row.id === undefined) delete row.secret;
      }
      return Promise.resolve();
    };
    await expect(
      keepDeniedAtStored({
        definitions: ANY_SHAPE,
        update: { lines: [{ secret: "A" }] },
        stored: { lines: [{ id: "s" }] },
        applyRules: denySecretOnNewRows,
      })
    ).rejects.toMatchObject({
      // Named for what it is: nothing is kept beside these rows, so not "added beside them".
      publicData: {
        errors: [
          {
            code: "ROW_ID_REQUIRED",
            path: "lines",
            message: expect.stringContaining("the values you can't set"),
          },
        ],
      },
    });
  });

  it("names both ways out of a blanked resend: the rows' ids, or leaving out what can't be created", async () => {
    const denySecretOnNewRows = (document: Record<string, unknown>) => {
      for (const row of (document.lines ?? []) as Record<string, unknown>[]) {
        if (row.id === undefined) delete row.secret;
      }
      return Promise.resolve();
    };
    await expect(
      keepDeniedAtStored({
        definitions: ANY_SHAPE,
        update: { lines: [{ secret: "A" }] },
        stored: { lines: [{ id: "s" }] },
        applyRules: denySecretOnNewRows,
      })
    ).rejects.toMatchObject({
      publicData: {
        errors: [
          {
            message: expect.stringMatching(
              /Send each row's id \(from the last read\), or leave out the fields you can't create\.$/
            ),
          },
        ],
      },
    });
  });

  describe("a field holding one instance of several, sent back without its id", () => {
    const denyLeadSecret = (document: Record<string, unknown>) => {
      for (const row of (document.lead ?? []) as Record<string, unknown>[]) {
        delete row.secret;
      }
      return Promise.resolve();
    };
    const zoneStored = {
      lead: [{ id: "X", _componentType: "gem", secret: "s" }],
    };
    const zoneUpdate = { lead: [{ _componentType: "gem", words: "new" }] };

    it("saves it as the stored instance, its protected value kept, never refused for its id", async () => {
      const { kept } = await keepDeniedAtStored({
        update: zoneUpdate,
        stored: zoneStored,
        applyRules: denyLeadSecret,
        definitions: severalAt([undefined, "lead"]),
      });
      expect(kept).toEqual({
        lead: [{ id: "X", _componentType: "gem", secret: "s", words: "new" }],
      });
    });

    it("leaves an instance of another field group a new one", async () => {
      // Of another kind it is not the stored instance: kept beside it, the list's own rule refuses.
      await expect(
        keepDeniedAtStored({
          update: { lead: [{ _componentType: "pearl", words: "new" }] },
          stored: zoneStored,
          applyRules: denyLeadSecret,
          definitions: severalAt([undefined, "lead"]),
        })
      ).rejects.toMatchObject({
        publicData: { errors: [{ code: "ROW_ID_REQUIRED", path: "lead" }] },
      });
    });

    it("saves one sent without its id as the stored instance in a named group", async () => {
      const denyBoxLeadSecret = (document: Record<string, unknown>) => {
        const box = document.box as Record<string, unknown> | undefined;
        for (const row of (box?.lead ?? []) as Record<string, unknown>[]) {
          delete row.secret;
        }
        return Promise.resolve();
      };
      const { kept } = await keepDeniedAtStored({
        update: { box: { lead: [{ _componentType: "gem", words: "new" }] } },
        stored: {
          box: { lead: [{ id: "X", _componentType: "gem", secret: "s" }] },
        },
        applyRules: denyBoxLeadSecret,
        definitions: severalAt([undefined, "box.lead"]),
      });
      expect(kept).toEqual({
        box: {
          lead: [{ id: "X", _componentType: "gem", secret: "s", words: "new" }],
        },
      });
    });

    it("saves one sent without its id as the stored instance inside a field group's instance", async () => {
      const definitions: ShapeDefinitions = byType({
        oneOfSeveral: (owner, path) =>
          owner === "stand" && path.join(".") === "lead",
        holdsGroups: (owner, path) =>
          (owner === undefined && path.join(".") === "stand") ||
          (owner === "stand" && path.join(".") === "lead"),
      });
      const denyStandLeadSecret = (document: Record<string, unknown>) => {
        const stand = document.stand as Record<string, unknown> | undefined;
        for (const row of (stand?.lead ?? []) as Record<string, unknown>[]) {
          delete row.secret;
        }
        return Promise.resolve();
      };
      const stand = (lead: Record<string, unknown>) => ({
        id: "S1",
        _componentType: "stand",
        lead: [lead],
      });
      const { kept } = await keepDeniedAtStored({
        update: { stand: stand({ _componentType: "gem", words: "new" }) },
        stored: {
          stand: stand({ id: "X", _componentType: "gem", secret: "s" }),
        },
        applyRules: denyStandLeadSecret,
        definitions,
      });
      expect(kept).toEqual({
        stand: stand({
          id: "X",
          _componentType: "gem",
          secret: "s",
          words: "new",
        }),
      });
    });

    it("is a list like any other where the field is not one that holds one", async () => {
      await expect(
        keepDeniedAtStored({
          definitions: NO_GROUPS,
          update: zoneUpdate,
          stored: zoneStored,
          applyRules: denyLeadSecret,
        })
      ).rejects.toMatchObject({
        publicData: { errors: [{ code: "ROW_ID_REQUIRED", path: "lead" }] },
      });
    });
  });

  it("refuses a nested list of a row named by id, whose new rows the rules would blank", async () => {
    // The parent row is named, so its own list is no resend; the list inside it is, and is judged
    // as one on the document is.
    const denySecretOnNewKids = (document: Record<string, unknown>) => {
      for (const parent of (document.parents ?? []) as Record<
        string,
        unknown
      >[]) {
        for (const kid of (parent.kids ?? []) as Record<string, unknown>[]) {
          if (kid.id === undefined) delete kid.secret;
        }
      }
      return Promise.resolve();
    };
    await expect(
      keepDeniedAtStored({
        definitions: ANY_SHAPE,
        update: { parents: [{ id: "p", kids: [{ secret: "S" }] }] },
        stored: { parents: [{ id: "p", kids: [{ id: "c" }] }] },
        applyRules: denySecretOnNewKids,
      })
    ).rejects.toMatchObject({
      publicData: {
        errors: [{ code: "ROW_ID_REQUIRED", path: "parents[0].kids" }],
      },
    });
  });

  it("refuses id-less copies beside kept rows in a list under parents stored without ids", async () => {
    // Parents stored without ids pair by place, as the restoration pairs them, so the list inside
    // each is judged against its own.
    const denyKidSecret = (document: Record<string, unknown>) => {
      for (const parent of (document.parents ?? []) as Record<
        string,
        unknown
      >[]) {
        for (const kid of (parent.kids ?? []) as Record<string, unknown>[]) {
          delete kid.secret;
        }
      }
      return Promise.resolve();
    };
    await expect(
      keepDeniedAtStored({
        definitions: ANY_SHAPE,
        update: { parents: [{ kids: [{ words: "copy" }] }] },
        stored: { parents: [{ kids: [{ id: "c", secret: "S" }] }] },
        applyRules: denyKidSecret,
      })
    ).rejects.toMatchObject({
      publicData: {
        errors: [{ code: "ROW_ID_REQUIRED", path: "parents[0].kids" }],
      },
    });
  });

  it("judges a row's stored siblings as the update leaves them, though the rules strip its own id", async () => {
    // A repeater's own `id` field, protected, and a `secret` its writer may not change once the
    // row is private: the update makes the row private, so the stored secret is judged under the
    // update's `kind` and kept, not deleted as if the row were still public.
    const rules = (document: Record<string, unknown>) => {
      for (const row of (document.rows ?? []) as Record<string, unknown>[]) {
        delete row.id;
        if (row.kind === "private") delete row.secret;
      }
      return Promise.resolve();
    };
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: { rows: [{ id: "a", kind: "private" }] },
      stored: { rows: [{ id: "a", kind: "public", secret: "S" }] },
      applyRules: rules,
    });
    expect(kept.rows).toEqual([{ id: "a", kind: "private", secret: "S" }]);
  });

  it("never refuses a list the rules restore whole, saving the rest", async () => {
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: { box: { title: "new", lines: [{ words: "x" }] } },
      stored: { box: { title: "old", lines: [{ id: "s", words: "s" }] } },
      applyRules: denies("box.lines"),
    });
    expect(kept).toEqual({
      box: { title: "new", lines: [{ id: "s", words: "s" }] },
    });
  });

  it("keeps them beside the stored rows on a restore or a field rewrite, never refusing", async () => {
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update,
      stored,
      applyRules: denySecret,
      idlessCopies: "keep",
    });
    expect(kept.lines).toEqual([{ id: "s", secret: "kept" }, { words: "new" }]);
  });
});

describe("rows named alike in every document the publish judges", () => {
  /** Removes `field` from each row of `list`, as a field rule on a row's field would. */
  const deniesInRows =
    (list: string, field: string) =>
    (document: Record<string, unknown>): Promise<void> => {
      for (const row of (document[list] ?? []) as Record<string, unknown>[]) {
        delete row[field];
      }
      return Promise.resolve();
    };

  it("judges a list stored without ids by place, though the held copy has since been given ids", async () => {
    const promoted = await resolvePromotedDocument({
      definitions: ANY_SHAPE,
      applyRules: deniesInRows("lines", "secret"),
      slug: "posts",
      live: { lines: [{ secret: "A", label: "x" }] },
      before: { lines: [{ id: "new-id", secret: "A", label: "y" }] },
    });
    expect(promoted.lines).toEqual([{ id: "new-id", secret: "A", label: "y" }]);
  });

  it("keeps a row's key where the rules strip the row's own id field", async () => {
    const promoted = await resolvePromotedDocument({
      definitions: ANY_SHAPE,
      applyRules: deniesInRows("lines", "id"),
      slug: "posts",
      live: { lines: [{ id: "a", label: "old" }] },
      before: { lines: [{ id: "a", label: "new" }] },
    });
    expect(promoted.lines).toEqual([{ id: "a", label: "new" }]);
  });

  it("publishes a writable edit beside a protected own id field, sent as the publish's payload", async () => {
    // The rows the rules ran over keep the keys of the rows they ran over, so stripping `id` from
    // them is no change of the row: only `lines.#a.id` is denied, and it is unchanged.
    const sent = { lines: [{ id: "a", text: "new" }] };
    const promoted = await resolvePromotedDocument({
      definitions: ANY_SHAPE,
      applyRules: deniesInRows("lines", "id"),
      slug: "posts",
      live: { lines: [{ id: "a", text: "old" }] },
      before: sent,
      pending: sent,
      callerSupplied: sent,
      // The schema declares the rows' `id`, so it is content, judged as any field is.
      authoredFieldNames: new Set(["lines", "id", "text"]),
    });
    expect(promoted.lines).toEqual([{ id: "a", text: "new" }]);
  });

  it("refuses a real change of a protected own id field", async () => {
    // The other side of the case above: a row under another id is another row, and the protected
    // id of the live one is removed with it.
    await expect(
      resolvePromotedDocument({
        definitions: ANY_SHAPE,
        applyRules: deniesInRows("lines", "id"),
        slug: "posts",
        live: { lines: [{ id: "a", text: "old" }] },
        before: { lines: [{ id: "b", text: "old" }] },
        authoredFieldNames: new Set(["lines", "id", "text"]),
      })
    ).rejects.toMatchObject({
      publicData: {
        errors: expect.arrayContaining([
          expect.objectContaining({ path: "lines[0].id" }),
        ]),
      },
    });
  });

  it("refuses a protected list changed into an object holding its rows' keys", async () => {
    await expect(
      resolvePromotedDocument({
        definitions: ANY_SHAPE,
        applyRules: denies("payload"),
        slug: "posts",
        live: { payload: [{ id: "a", value: "x" }] },
        before: { payload: { "#a": { id: "a", value: "x" } } },
      })
    ).rejects.toBeInstanceOf(NextlyError);
  });

  it("names an object's key that starts as a row key does by the key itself", async () => {
    await expect(
      resolvePromotedDocument({
        definitions: ANY_SHAPE,
        applyRules: denies("payload"),
        slug: "posts",
        live: { payload: { "#a": "x" } },
        before: { payload: { "#a": "y" } },
      })
    ).rejects.toMatchObject({
      publicData: { errors: [expect.objectContaining({ path: "payload.#a" })] },
    });
  });
});

describe("keepDeniedAtStored, a resend inside rows that repeat an id", () => {
  it("judges each repeated row's own list, refusing id-less copies beside its kept rows", async () => {
    const denyKidsSecret = (document: Record<string, unknown>) => {
      for (const parent of (document.parents ?? []) as Record<
        string,
        unknown
      >[]) {
        for (const kid of (parent.kids ?? []) as Record<string, unknown>[]) {
          delete kid.secret;
        }
      }
      return Promise.resolve();
    };
    await expect(
      keepDeniedAtStored({
        definitions: ANY_SHAPE,
        update: {
          parents: [
            { id: "a", kids: [] },
            { id: "a", kids: [{ words: "copy" }] },
          ],
        },
        stored: {
          parents: [
            { id: "a", kids: [] },
            { id: "a", kids: [{ id: "n", secret: "S" }] },
          ],
        },
        applyRules: denyKidsSecret,
      })
    ).rejects.toMatchObject({
      publicData: {
        errors: [{ code: "ROW_ID_REQUIRED", path: "parents[1].kids" }],
      },
    });
  });
});

describe("storedProvenance: the rows the restoration put back, and the update's own", () => {
  it("takes a row past the rows the rules left, which no restoration put back, for the caller's", () => {
    // Fails closed: told as stored, the row's values would skip the rules that judge a writer's.
    const restored = { rows: [{ id: "a" }, { id: "b" }, { n: 2.5 }] };
    const permitted = { rows: [{ id: "a" }, { id: "b" }] };
    expect([...storedProvenance(restored, permitted, new Set()).paths]).toEqual(
      []
    );
  });

  const denyRowsField = (field: string) => deniesInRowsOf("rows", field);

  it("records only the stored row put back, never the caller's new row", async () => {
    const { kept, permitted, restoredRows } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: { rows: [{ id: "a" }, { words: "new" }] },
      stored: { rows: [{ id: "s", secret: "kept" }, { id: "a" }] },
      applyRules: denyRowsField("secret"),
      idlessCopies: "keep",
    });
    expect(kept.rows).toEqual([
      { id: "s", secret: "kept" },
      { id: "a" },
      { words: "new" },
    ]);
    expect([...storedProvenance(kept, permitted, restoredRows).paths]).toEqual([
      "rows[0]",
    ]);
  });

  // A repeater's own `id` field, protected: the rules strip it from every row, and a caller may send
  // a new row under an id of its own, or repeat a stored one. None of it is taken for stored content.
  it.each([
    ["sent without an id", { quantity: 2.5 }],
    ["sent under a new id of its own", { id: "c", quantity: 2.5 }],
    ["sent repeating a stored id", { id: "a", quantity: 2.5 }],
  ])(
    "records the protected id and the stored row kept, never a new row %s",
    async (_, added) => {
      const { kept, permitted, restoredRows } = await keepDeniedAtStored({
        definitions: ANY_SHAPE,
        update: { rows: [{ id: "a", quantity: 1 }, added] },
        stored: {
          rows: [
            { id: "a", quantity: 1 },
            { id: "b", quantity: 1 },
          ],
        },
        applyRules: denyRowsField("id"),
        idlessCopies: "keep",
      });
      const paths = [...storedProvenance(kept, permitted, restoredRows).paths];
      expect(paths).not.toContain("rows[2]");
      expect(paths).not.toContain("rows[2].quantity");
      expect(paths).toContain("rows[1]");
    }
  );
});

describe("resolvePromotedDocument", () => {
  describe("rows lined up by id", () => {
    const a = { id: "a", text: "A" };
    const b = { id: "b", text: "B" };

    it("takes a one-of-several field's instance sent back without its id for the live one", async () => {
      // A read gives the field's one instance as a list of one, and a client may send it back
      // without its id: the save stores it as the live instance, so its protected value is no
      // deletion, and nothing is refused.
      const denySecret = (document: Record<string, unknown>) => {
        for (const row of (document.lead ?? []) as Record<string, unknown>[]) {
          delete row.secret;
        }
        return Promise.resolve();
      };
      const sent = {
        lead: [{ _componentType: "gem", secret: "s", words: "new" }],
      };
      await expect(
        resolve({
          before: sent,
          live: {
            lead: [
              { id: "X", _componentType: "gem", secret: "s", words: "old" },
            ],
          },
          pending: sent,
          applyRules: denySecret,
          definitions: severalAt([undefined, "lead"]),
        })
      ).resolves.toBeDefined();
    });

    it("writes a one-of-several field's instance sent without its id as the live one, its protected value kept", async () => {
      // The instance is named as the live one once, for the judge and for the document written
      // alike: written from the unnamed copy, the live instance (kept for its protected value)
      // would sit beside a new one, two instances in a field that holds one.
      const denySecret = (document: Record<string, unknown>) => {
        for (const row of (document.lead ?? []) as Record<string, unknown>[]) {
          delete row.secret;
        }
        return Promise.resolve();
      };
      const sent = {
        lead: [{ _componentType: "gem", secret: "s", words: "new" }],
      };
      const promoted = await resolve({
        before: sent,
        live: {
          lead: [{ id: "X", _componentType: "gem", secret: "s", words: "old" }],
        },
        pending: sent,
        callerSupplied: sent,
        applyRules: denySecret,
        definitions: severalAt([undefined, "lead"]),
      });
      expect(promoted).toEqual({
        lead: [{ id: "X", _componentType: "gem", secret: "s", words: "new" }],
      });
    });

    it("refuses a one-of-several field's instance sent without its id or its protected value, as a deletion", async () => {
      // Named as the live instance, the one it is, its missing protected value is a deletion of a
      // value its publisher may not change, refused as one inside a group is. Unnamed, it was a new
      // instance beside the live one, which the publish wrote as two instances in a field holding one.
      const denySecret = (document: Record<string, unknown>) => {
        for (const row of (document.lead ?? []) as Record<string, unknown>[]) {
          delete row.secret;
        }
        return Promise.resolve();
      };
      const sent = { lead: [{ _componentType: "gem", words: "new" }] };
      await expect(
        resolve({
          before: sent,
          live: { lead: [{ id: "X", _componentType: "gem", secret: "s" }] },
          pending: sent,
          callerSupplied: sent,
          applyRules: denySecret,
          definitions: severalAt([undefined, "lead"]),
        })
      ).rejects.toMatchObject({
        publicData: { errors: [{ path: "lead[0].secret" }] },
      });
    });

    it("takes a one-of-several field's instance sent without its id for the live one in a named group", async () => {
      const denyLeadSecret = (document: Record<string, unknown>) => {
        const box = document.box as Record<string, unknown> | undefined;
        for (const row of (box?.lead ?? []) as Record<string, unknown>[]) {
          delete row.secret;
        }
        return Promise.resolve();
      };
      const promoted = await resolve({
        before: {
          box: { lead: [{ _componentType: "gem", secret: "s", words: "new" }] },
        },
        live: {
          box: {
            lead: [
              { id: "X", _componentType: "gem", secret: "s", words: "old" },
            ],
          },
        },
        applyRules: denyLeadSecret,
        definitions: severalAt([undefined, "box.lead"]),
      });
      expect(promoted).toEqual({
        box: {
          lead: [{ id: "X", _componentType: "gem", secret: "s", words: "new" }],
        },
      });
    });

    it("takes a one-of-several field's instance sent without its id for the live one in a field group's instance", async () => {
      // `cards` holds instances of `card`, whose own `lead` offers several field groups.
      const definitions: ShapeDefinitions = byType({
        oneOfSeveral: (owner, path) =>
          owner === "card" && path.join(".") === "lead",
        holdsGroups: (owner, path) =>
          (owner === undefined && path.join(".") === "cards") ||
          (owner === "card" && path.join(".") === "lead"),
      });
      const denyLeadSecret = (document: Record<string, unknown>) => {
        for (const card of (document.cards ?? []) as Record<
          string,
          unknown
        >[]) {
          for (const row of (card.lead ?? []) as Record<string, unknown>[]) {
            delete row.secret;
          }
        }
        return Promise.resolve();
      };
      const card = (lead: Record<string, unknown>) => ({
        id: "c1",
        _componentType: "card",
        lead: [lead],
      });
      const promoted = await resolve({
        before: {
          cards: [card({ _componentType: "gem", secret: "s", words: "new" })],
        },
        live: {
          cards: [
            card({ id: "X", _componentType: "gem", secret: "s", words: "old" }),
          ],
        },
        applyRules: denyLeadSecret,
        definitions,
      });
      expect(promoted).toEqual({
        cards: [
          card({ id: "X", _componentType: "gem", secret: "s", words: "new" }),
        ],
      });
    });

    it("refuses a protected value changed into a container of another kind whose values are empty", async () => {
      await expect(
        resolve({
          before: { payload: { v: null } },
          live: { payload: [null] },
          applyRules: denies("payload"),
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      await expect(
        resolve({
          before: { box: { inner: { v: null } } },
          live: { box: { inner: [null] } },
          applyRules: denies("box"),
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      // A list whose rows carry ids, keyed by them, is a list still.
      await expect(
        resolve({
          before: { payload: { v: null } },
          live: { payload: [{ id: "a", secret: null }] },
          applyRules: denies("payload"),
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      // And the same list unchanged publishes.
      await expect(
        resolve({
          before: { payload: [{ id: "a", secret: null }] },
          live: { payload: [{ id: "a", secret: null }] },
          applyRules: denies("payload"),
        })
      ).resolves.toEqual({ payload: [{ id: "a", secret: null }] });
    });

    it("refuses a reorder of a list its publisher may not change at all", async () => {
      await expect(
        resolve({
          before: { lines: [b, a] },
          live: { lines: [a, b] },
          applyRules: denies("lines"),
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("refuses a reorder of an id-keyed list inside rows that carry no ids, under a denied list", async () => {
      await expect(
        resolve({
          before: { lines: [{ items: [{ id: "y" }, { id: "x" }] }] },
          live: { lines: [{ items: [{ id: "x" }, { id: "y" }] }] },
          applyRules: denies("lines"),
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("refuses a reorder of id-keyed rows inside a protected JSON array whose rows carry no ids", async () => {
      await expect(
        resolve({
          before: { payload: [{ nested: [{ id: "b" }, { id: "a" }] }] },
          live: { payload: [{ nested: [{ id: "a" }, { id: "b" }] }] },
          applyRules: denies("payload"),
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("refuses a reorder of id-keyed rows inside a row without an id, beside rows with ids", async () => {
      // A list holding rows with ids and rows without: each row is walked by the key the judge
      // gives it, a row without an id by its place, so the list inside it is checked too.
      const rows = [
        { id: "a", text: "A" },
        { id: "b", text: "B" },
      ];
      await expect(
        resolve({
          before: { box: [{ id: "z" }, { rows: [...rows].reverse() }] },
          live: { box: [{ id: "z" }, { rows }] },
          applyRules: denies("box"),
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("refuses a reorder of rows whose ids hold a NUL character, under a denied list", async () => {
      // Joined into one text, `a` and `a\u0000a` read alike in either order.
      const first = { id: "a", text: "A" };
      const second = { id: "a\u0000a", text: "B" };
      await expect(
        resolve({
          before: { payload: [second, first] },
          live: { payload: [first, second] },
          applyRules: denies("payload"),
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("refuses a row with an id moved across an empty slot, under a denied list", async () => {
      // Keyed, the slot without an id compares by place, and an empty one equals an absent one:
      // only the row's index tells that it moved.
      const a = { id: "a", text: "A" };
      await expect(
        resolve({
          before: { payload: [null, a] },
          live: { payload: [a, null] },
          applyRules: denies("payload"),
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("refuses a row added or removed anywhere in a denied list, an empty one included", async () => {
      // At the front, in the middle and at the end alike: an empty row holds no value a leaf could
      // name, so the list's length tells it.
      const a = { id: "a", text: "A" };
      const b = { id: "b", text: "B" };
      for (const sent of [
        [null, a, b],
        [a, null, b],
        [a, b, null],
        [a, b, {}],
        [a],
        [b],
      ]) {
        await expect(
          resolve({
            before: { payload: sent },
            live: { payload: [a, b] },
            applyRules: denies("payload"),
          })
        ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      }
      // In a denied list of rows without ids, too.
      await expect(
        resolve({
          before: { payload: [{ text: "A" }, null] },
          live: { payload: [{ text: "A" }] },
          applyRules: denies("payload"),
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      // And the list unchanged publishes.
      await expect(
        resolve({
          before: { payload: [a, b] },
          live: { payload: [a, b] },
          applyRules: denies("payload"),
        })
      ).resolves.toEqual({ payload: [a, b] });
    });

    it("refuses slots without ids whose values were swapped, under a denied list", async () => {
      // Each slot without an id is a slot, compared by place, beside rows with ids or alone.
      await expect(
        resolve({
          before: { payload: [{ id: "a" }, { text: "y" }, { text: "x" }] },
          live: { payload: [{ id: "a" }, { text: "x" }, { text: "y" }] },
          applyRules: denies("payload"),
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      await expect(
        resolve({
          before: { payload: [{ text: "y" }, { text: "x" }] },
          live: { payload: [{ text: "x" }, { text: "y" }] },
          applyRules: denies("payload"),
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("publishes many rows each swapping an inner list beside an unchanged protected value", async () => {
      // Each denied path is looked up once among the moved lists and what holds them, not checked
      // against every moved list.
      const count = 2_000;
      const live = Array.from({ length: count }, (_, i) => ({
        id: `r${String(i)}`,
        secret: "kept",
        inner: [
          { id: "a", text: "A" },
          { id: "b", text: "B" },
        ],
      }));
      const before = live.map(row => ({
        ...row,
        inner: [...row.inner].reverse(),
      }));
      const promoted = await resolve({
        before: { lines: before },
        live: { lines: live },
        applyRules: deniesInRowsOf("lines", "secret"),
      });
      expect((promoted.lines as Array<{ inner: unknown }>)[0]?.inner).toEqual(
        before[0]?.inner
      );
    });

    it("names a row of a list inside a row stored without an id by both places", async () => {
      // `outer` keeps no ids, so its rows stay a list in the keyed document: the path holds a place
      // and a row key, and both are named as places.
      const denyInnerSecret = (document: Record<string, unknown>) => {
        for (const row of (document.outer ?? []) as Record<string, unknown>[]) {
          for (const inner of (row.rows ?? []) as Record<string, unknown>[]) {
            delete inner.secret;
          }
        }
        return Promise.resolve();
      };
      await expect(
        resolve({
          before: { outer: [{ rows: [{ id: "a", secret: "B" }] }] },
          live: { outer: [{ rows: [{ id: "a", secret: "A" }] }] },
          applyRules: denyInnerSecret,
        })
      ).rejects.toMatchObject({
        publicData: {
          errors: [
            expect.objectContaining({ path: "outer[0].rows[0].secret" }),
          ],
        },
      });
    });

    it("refuses each of many denied row changes, naming each row by its place", async () => {
      // Every refusal names its row through one index of the list, not a scan per refusal.
      const count = 2_000;
      const live = Array.from({ length: count }, (_, i) => ({
        id: `r${String(i)}`,
        secret: "old",
      }));
      const before = live.map(row => ({ ...row, secret: "new" }));
      let paths: string[] = [];
      await resolve({
        before: { lines: before },
        live: { lines: live },
        applyRules: deniesInRowsOf("lines", "secret"),
      }).catch(
        (error: { publicData?: { errors?: Array<{ path: string }> } }) => {
          paths = (error.publicData?.errors ?? []).map(issue => issue.path);
        }
      );
      expect(new Set(paths)).toEqual(
        new Set(live.map((_, i) => `lines[${String(i)}].secret`))
      );
    });

    it("lines up a one-instance field inside a row stored without ids, by the row's place", async () => {
      // Live's rows carry no ids and hold the instance by itself; the draft has since given the row
      // an id and holds the instance in a list of one. Live is the stored side, so the rows pair by
      // place and the instance's two shapes line up: its protected value is unchanged, and the
      // allowed label edit publishes.
      const denyZoneSecret = (document: Record<string, unknown>) => {
        for (const row of (document.lines ?? []) as Record<string, unknown>[]) {
          const zone = row.zone;
          const instances = Array.isArray(zone) ? zone : zone ? [zone] : [];
          for (const instance of instances as Record<string, unknown>[]) {
            delete instance.secret;
          }
        }
        return Promise.resolve();
      };
      const promoted = await resolve({
        before: {
          lines: [
            {
              id: "r1",
              label: "new",
              zone: [{ _componentType: "gem", secret: "s" }],
            },
          ],
        },
        live: {
          lines: [
            { label: "old", zone: { _componentType: "gem", secret: "s" } },
          ],
        },
        applyRules: denyZoneSecret,
        definitions: severalAt([undefined, "lines.zone"]),
      });
      expect((promoted.lines as Record<string, unknown>[])[0]?.label).toBe(
        "new"
      );
    });

    it("still refuses a change of the protected value of that instance", async () => {
      // The other side of the case above: lined up by place, a changed protected value is a change.
      const denyZoneSecret = (document: Record<string, unknown>) => {
        for (const row of (document.lines ?? []) as Record<string, unknown>[]) {
          const zone = row.zone;
          const instances = Array.isArray(zone) ? zone : zone ? [zone] : [];
          for (const instance of instances as Record<string, unknown>[]) {
            delete instance.secret;
          }
        }
        return Promise.resolve();
      };
      await expect(
        resolve({
          before: {
            lines: [
              {
                id: "r1",
                label: "new",
                zone: [{ _componentType: "gem", secret: "changed" }],
              },
            ],
          },
          live: {
            lines: [
              { label: "old", zone: { _componentType: "gem", secret: "s" } },
            ],
          },
          applyRules: denyZoneSecret,
          definitions: severalAt([undefined, "lines.zone"]),
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("lets rows without ids beside rows with ids stand, their inner lists in order", async () => {
      // The control for the case above: nothing moved, nothing is refused.
      const live = {
        box: [{ id: "z" }, { rows: [{ id: "a" }, { id: "b" }] }],
      };
      await expect(
        resolve({ before: live, live, applyRules: denies("box") })
      ).resolves.toEqual(live);
    });

    it("refuses a reorder of a list inside a group its publisher may not change", async () => {
      await expect(
        resolve({
          before: { box: { lines: [b, a] } },
          live: { box: { lines: [a, b] } },
          applyRules: denies("box"),
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("lets a publisher denied one field of each row reorder the rows", async () => {
      const denySecret = (document: Record<string, unknown>) => {
        for (const row of (document.lines ?? []) as Record<string, unknown>[]) {
          delete row.secret;
        }
        return Promise.resolve();
      };
      const x = { id: "x", secret: 1 };
      const y = { id: "y", secret: 2 };
      await expect(
        resolve({
          before: { lines: [y, x] },
          live: { lines: [x, y] },
          applyRules: denySecret,
        })
      ).resolves.toEqual({ lines: [y, x] });
    });

    it.each([
      ["a dot", "r.1", [], 0],
      ["brackets", "r[0]", [], 0],
      [
        "a repeat's key",
        "a~2",
        [
          { id: "a", secret: "1" },
          { id: "a", secret: "2" },
        ],
        2,
      ],
      ["a hash", "#x", [], 0],
      ["a slash", "a/b", [], 0],
      ["text beyond ascii", "ü😀", [], 0],
      ["what reads like an escape", "%41", [{ id: "A", secret: "1" }], 1],
      [
        "half of a surrogate pair, stored before ids were checked",
        "\ud800x",
        [],
        0,
      ],
    ] as const)(
      "refuses a protected pending edit on a row whose id holds %s",
      async (_, id, before, at) => {
        const denySecret = (document: Record<string, unknown>) => {
          for (const row of (document.lines ?? []) as Record<
            string,
            unknown
          >[]) {
            delete row.secret;
          }
          return Promise.resolve();
        };
        const edited = { lines: [...before, { id, secret: "new" }] };
        await expect(
          resolve({
            before: edited,
            live: { lines: [...before, { id, secret: "old" }] },
            pending: edited,
            applyRules: denySecret,
          })
        ).rejects.toMatchObject({
          code: "VALIDATION_ERROR",
          publicData: { errors: [{ path: `lines[${String(at)}].secret` }] },
        });
      }
    );

    it("refuses a pending deletion of a protected row, whatever order the caller sends", async () => {
      // An allowed writer deleted `a`, which holds a secret the publisher may not change; the
      // publisher sends rows in another order, and the field gate puts `a` back. The deletion is
      // judged by `a`'s id, not by where each document holds it.
      const denySecret = (document: Record<string, unknown>) => {
        for (const row of (document.lines ?? []) as Record<string, unknown>[]) {
          delete row.secret;
        }
        return Promise.resolve();
      };
      await expect(
        resolve({
          before: {
            lines: [{ id: "a", secret: "A" }, { id: "c" }, { id: "b" }],
          },
          live: { lines: [{ id: "a", secret: "A" }, { id: "b" }] },
          pending: { lines: [{ id: "b" }] },
          callerSupplied: { lines: [{ id: "c" }, { id: "b" }] },
          applyRules: denySecret,
        })
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        publicData: { errors: [{ path: "lines[0].secret" }] },
      });
    });

    it("refuses a protected value on a row the pending change adds, whatever order the caller sends", async () => {
      const denySecret = (document: Record<string, unknown>) => {
        for (const row of (document.lines ?? []) as Record<string, unknown>[]) {
          delete row.secret;
        }
        return Promise.resolve();
      };
      const a = { id: "a", secret: "A" };
      const b = { id: "b", secret: "B" };
      const n = { id: "n", secret: "X" };
      await expect(
        resolve({
          before: { lines: [b, a, n] },
          live: { lines: [a, b] },
          pending: { lines: [a, b, n] },
          callerSupplied: { lines: [{ id: "b" }, { id: "a" }, { id: "n" }] },
          applyRules: denySecret,
        })
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        publicData: { errors: [{ path: "lines[2].secret" }] },
      });
    });

    it("judges the pending change against live lined up with it, not with the caller's order", async () => {
      // The pending change swaps the two rows' secrets; the caller, who may not write `secret`,
      // sends the rows in the other order. Lined up with the caller's order, both secrets would
      // read as unchanged.
      const denySecret = (document: Record<string, unknown>) => {
        for (const row of (document.lines ?? []) as Record<string, unknown>[]) {
          delete row.secret;
        }
        return Promise.resolve();
      };
      const live = {
        lines: [
          { id: "a", secret: 1 },
          { id: "b", secret: 2 },
        ],
      };
      const pending = {
        lines: [
          { id: "a", secret: 2 },
          { id: "b", secret: 1 },
        ],
      };
      const sent = { lines: [{ id: "b" }, { id: "a" }] };
      await expect(
        resolve({
          before: {
            lines: [
              { id: "b", secret: 1 },
              { id: "a", secret: 2 },
            ],
          },
          live,
          pending,
          callerSupplied: sent,
          applyRules: denySecret,
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });
  });

  it("returns the promotion unchanged when nothing is denied", async () => {
    const out = await resolve({
      before: { title: "new", body: "new body" },
      live: { title: "old", body: "old body" },
    });
    expect(out).toEqual({ title: "new", body: "new body" });
  });

  it("holds a denied field at its live value rather than dropping it", async () => {
    const out = await resolve({
      before: { title: "new", guarded: "live" },
      live: { title: "old", guarded: "live" },
      applyRules: denies("guarded"),
    });
    // Present, and at what the row already holds. Dropped instead, the write
    // clears a column nobody asked it to.
    expect(out).toEqual({ title: "new", guarded: "live" });
  });

  // A JSON value may hold an object that names a field group: there a list of one isn't the
  // object, and a publisher the field's rule refuses may not put the change live.
  it("refuses a denied JSON value changed from an object to a list of one", async () => {
    const hero = { [currentFieldGroupTypeKey]: "hero", heading: "Hello" };
    await expect(
      resolve({
        before: { title: "new", settings: [hero] },
        live: { title: "old", settings: hero },
        applyRules: denies("settings"),
        definitions: NO_GROUPS,
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  // Where the definitions say the field offers several field groups, the same instance in either
  // shape is no change, so a publisher its rule refuses may still publish the rest.
  it("publishes the same instance of several field groups given in the other shape", async () => {
    const hero = { [currentFieldGroupTypeKey]: "hero", heading: "Hello" };
    const out = await resolve({
      before: { title: "new", lead: [hero] },
      live: { title: "old", lead: hero },
      applyRules: denies("lead"),
      definitions: severalAt([undefined, "lead"]),
    });
    expect(out.title).toBe("new");
  });

  // Inside a JSON value, an object that names a field group is still JSON: its fields are not that
  // field group's, though the definitions say the group's own field of that name offers several.
  it("refuses a denied JSON value changed inside an object that names a field group", async () => {
    const hero = { [currentFieldGroupTypeKey]: "hero", heading: "Hello" };
    const card = (lead: unknown) => ({
      [currentFieldGroupTypeKey]: "card",
      lead,
    });
    await expect(
      resolve({
        before: { title: "new", extra: card([hero]) },
        live: { title: "old", extra: card(hero) },
        applyRules: denies("extra"),
        // `extra` is JSON: no field groups, where `card`'s `lead` offers several.
        definitions: severalAt(["card", "lead"]),
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("refuses when the promotion CHANGES a denied field", async () => {
    await expect(
      resolve({
        before: { guarded: "edited" },
        live: { guarded: "live" },
        applyRules: denies("guarded"),
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("keeps a denied child inside an allowed container", async () => {
    const out = await resolve({
      before: { seo: { title: "new", secret: "live" } },
      live: { seo: { title: "old", secret: "live" } },
      applyRules: denies("seo.secret"),
    });
    expect(out).toEqual({ seo: { title: "new", secret: "live" } });
  });

  it("treats a Date as a value, not a container to rebuild", async () => {
    const when = new Date("2026-09-09T09:09:09.000Z");
    const out = await resolve({
      before: { goesLive: when, guarded: "live" },
      live: { goesLive: new Date("2026-01-01T00:00:00.000Z"), guarded: "live" },
      applyRules: denies("guarded"),
    });
    // Rebuilt as an object it becomes `{}`, and the driver refuses the write
    // with "value.getTime is not a function".
    expect(out.goesLive).toBeInstanceOf(Date);
    expect((out.goesLive as Date).toISOString()).toBe(
      "2026-09-09T09:09:09.000Z"
    );
  });

  it("does not read a Date as an edit when both sides mean the same instant", async () => {
    // A pending change is JSON, so it carries the ISO string; the row comes
    // back from the driver as a Date.
    const out = await resolve({
      before: { guarded: "2026-01-02T03:04:05.000Z" },
      live: { guarded: new Date("2026-01-02T03:04:05.000Z") },
      applyRules: denies("guarded"),
    });
    expect(out).toBeDefined();
  });

  it("drops the CALLER's own denied edit back to live instead of refusing", async () => {
    // Allowed on the caller's payload alone, which carries no `kind`, and
    // denied once the pending change's `kind` is folded in: the caller's own
    // input, which the publish may drop.
    const out = await resolve({
      before: { kind: "private", guarded: "caller wrote this" },
      live: { kind: "private", guarded: "live" },
      callerSupplied: { guarded: "caller wrote this" },
      applyRules: deniesGuardedWhilePrivate,
    });
    expect(out).toEqual({ kind: "private", guarded: "live" });
  });

  it("does not credit the caller with a value the rules deny them", async () => {
    // The field gate keeps a protected child of a group the caller sent at its
    // stored value, so their payload carries it although they may not write
    // it. Credited, the pending change's edit of it would be dropped to live
    // while the publish consumes the draft.
    await expect(
      resolve({
        before: { seo: { title: "caller", secret: "live" } },
        live: { seo: { title: "old", secret: "live" } },
        callerSupplied: { seo: { title: "caller", secret: "live" } },
        pending: { seo: { title: "draft", secret: "pending" } },
        applyRules: denies("seo.secret"),
      })
    ).rejects.toMatchObject({
      publicData: { errors: [{ path: "seo.secret" }] },
    });
  });

  it("judges a denied value the caller's group replaced as the PENDING change holds it", async () => {
    // The caller's group carries the protected child at its live value, and
    // the pending change left it alone: nothing the caller is denied changes.
    const out = await resolve({
      before: { seo: { title: "caller", secret: "live" } },
      live: { seo: { title: "old", secret: "live" } },
      callerSupplied: { seo: { title: "caller", secret: "live" } },
      pending: { seo: { title: "draft", secret: "live" } },
      applyRules: denies("seo.secret"),
    });
    expect(out).toEqual({ seo: { title: "caller", secret: "live" } });
  });

  it("refuses a protected value the pending change ADDS inside a group the caller replaced", async () => {
    // Neither the promoted document nor live holds it, so only the pending
    // change on its own names it.
    await expect(
      resolve({
        before: { seo: { title: "caller" } },
        live: { seo: { title: "old" } },
        callerSupplied: { seo: { title: "caller" } },
        pending: { seo: { title: "draft", secret: "pending" } },
        applyRules: denies("seo.secret"),
      })
    ).rejects.toMatchObject({
      publicData: { errors: [{ path: "seo.secret" }] },
    });
  });

  it("still refuses a sibling the caller did NOT supply, inside the same container", async () => {
    // The removal is reported at the container, and its contents have two
    // authors: exempting the whole subtree loses the pending change's sibling.
    // The rule reads the pending change's `kind`, so the caller's payload alone
    // is allowed and the folded document is not.
    await expect(
      resolve({
        before: {
          kind: "private",
          promo: { label: "caller", tagline: "draft" },
        },
        live: {
          kind: "private",
          promo: { label: "live", tagline: "live tagline" },
        },
        callerSupplied: { promo: { label: "caller" } },
        applyRules: document => {
          if (document.kind === "private") delete document.promo;
          return Promise.resolve();
        },
      })
    ).rejects.toMatchObject({
      publicData: { errors: [{ path: "promo.tagline" }] },
    });
  });

  it("refuses a denied property the promotion DELETES", async () => {
    // Absent from the promotion, so the rules never judged it there: it is the
    // live-side pass that puts it in the denied set at all.
    await expect(
      resolve({
        before: { seo: { title: "new" } },
        live: { seo: { title: "old", secret: "live" } },
        applyRules: denies("seo.secret"),
      })
    ).rejects.toMatchObject({
      publicData: { errors: [{ path: "seo.secret" }] },
    });
  });

  it("refuses when a stale live verdict denies a field the final document allows", async () => {
    // A KNOWN over-refusal, pinned so it cannot change unnoticed. Live says
    // `kind: "private"`, which denies `guarded`; the pending change sets `kind`
    // to `public` and edits `guarded`, which the final document would allow.
    // The live verdict is kept whole because a path is a position, so this
    // refuses. It fails closed: nothing is lost, the publish is refused and the
    // pending change is kept. Judging rows by identity and siblings on the final
    // document is what would allow it.
    await expect(
      resolve({
        before: { kind: "public", guarded: "edited" },
        live: { kind: "private", guarded: "live" },
        applyRules: deniesGuardedWhilePrivate,
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("refuses deleting a field the final document's siblings would allow", async () => {
    // A KNOWN over-refusal, pinned so it cannot change unnoticed: the same rule,
    // with the pending change deleting `guarded` rather than editing it. A
    // deleted field is absent from the promotion, so the live row's verdict is
    // the only one that names it, and that verdict reads the live siblings. It
    // fails closed: the publish is refused and the pending change is kept.
    // Judging a deleted field against the promoted siblings is what would allow
    // it.
    await expect(
      resolve({
        before: { kind: "public" },
        live: { kind: "private", guarded: "live" },
        applyRules: deniesGuardedWhilePrivate,
      })
    ).rejects.toMatchObject({
      publicData: { errors: [{ path: "guarded" }] },
    });
  });

  it("refuses a deleted child even when the live rule denies its whole container", async () => {
    // The live rule removes `seo` entirely, so the live denial names the
    // container while the promotion keeps `seo` and drops `secret` from it. The
    // dropped child must be judged. Its sibling `title` is refused as well, since
    // the whole-container verdict is not narrowed by what the final document
    // would allow, which fails closed; this asserts the child it exists for.
    const rulesByKind = (document: Record<string, unknown>): Promise<void> => {
      if (document.kind === "private") delete document.seo;
      return Promise.resolve();
    };
    let paths: string[] = [];
    await resolve({
      before: { kind: "public", seo: { title: "new" } },
      live: { kind: "private", seo: { title: "old", secret: "live" } },
      applyRules: rulesByKind,
    }).catch((error: { publicData?: { errors?: Array<{ path: string }> } }) => {
      paths = (error.publicData?.errors ?? []).map(issue => issue.path);
    });
    expect(paths).toContain("seo.secret");
  });

  it("refuses deleting a protected repeater row when a later row takes its index", async () => {
    // Paths are positions. The pending change deletes live row 0, which is
    // private and so denies `secret`, and the public row shifts into index 0.
    // `rows[0].secret` still exists in the promotion, so a check asking only
    // whether a denied path survived would let the protected row's deletion
    // through; the refusal comes from the live verdict kept whole.
    const rowRule = (document: Record<string, unknown>): Promise<void> => {
      const rows = document.rows;
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (
            row &&
            typeof row === "object" &&
            (row as Record<string, unknown>).kind === "private"
          ) {
            delete (row as Record<string, unknown>).secret;
          }
        }
      }
      return Promise.resolve();
    };
    await expect(
      resolve({
        before: { rows: [{ kind: "public", secret: "s1" }] },
        live: {
          rows: [
            { kind: "private", secret: "s0" },
            { kind: "public", secret: "s1" },
          ],
        },
        applyRules: rowRule,
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("keeps an own __proto__ key instead of invoking the prototype setter", async () => {
    const before: Record<string, unknown> = { guarded: "live" };
    Object.defineProperty(before, "__proto__", {
      value: { evil: true },
      enumerable: true,
      writable: true,
      configurable: true,
    });
    const out = await resolve({
      before,
      live: { guarded: "live" },
      applyRules: denies("guarded"),
    });
    expect(Object.prototype.hasOwnProperty.call(out, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
  });

  it("judges a declared field named like a store column", async () => {
    // `id` is one of the store's own column names, and the name list exists so
    // a denied component's own row identity and timestamps do not refuse every
    // publish. A collection that DECLARES a field called `id` means it, and
    // skipping that one lets an edit the rules deny reach the row.
    await expect(
      resolve({
        before: { meta: { id: "draft wrote this" } },
        live: { meta: { id: "live" } },
        authoredFieldNames: new Set(["meta", "id"]),
        applyRules: denies("meta.id"),
      })
    ).rejects.toMatchObject({
      publicData: { errors: [{ path: "meta.id" }] },
    });
  });

  it("still skips a store column the schema does NOT declare", async () => {
    // The control for the test above. A component row carries its own `id` and
    // timestamps beside the author's fields, and a snapshot's never match the
    // row's, so counted as content a denied component refuses every publish.
    const out = await resolve({
      before: { promo: { label: "live", id: "row-1", updated_at: "T1" } },
      live: { promo: { label: "live", id: "row-1", updated_at: "T2" } },
      authoredFieldNames: new Set(["promo", "label"]),
      applyRules: denies("promo"),
    });
    expect(out).toBeDefined();
  });

  it("collects a name declared inside a NAMED container", async () => {
    // `addressableFields` pushes a named field and stops, so a set built from
    // it holds the top level only, and the nested name the metadata list is
    // meant to defer to is exactly the one it misses.
    const names = declaredFieldNames([
      { name: "title", type: "text" },
      { name: "meta", type: "group", fields: [{ name: "id", type: "text" }] },
      {
        type: "row",
        fields: [
          {
            name: "rows",
            type: "repeater",
            fields: [{ name: "updatedAt", type: "text" }],
          },
        ],
      },
    ]);
    expect(names.has("meta")).toBe(true);
    expect(names.has("id")).toBe(true);
    expect(names.has("updatedAt")).toBe(true);
  });

  it("leaves an allowed deletion deleted", async () => {
    const out = await resolve({
      before: { title: "new" },
      live: { title: "old", subtitle: "going away" },
    });
    expect(Object.prototype.hasOwnProperty.call(out, "subtitle")).toBe(false);
  });
});

describe("keepDeniedAtStored", () => {
  // Lined up with the update only to be compared: a value the rules deny goes back as it is stored.
  // JSON may hold an object that names a field group, and there a list of one is not the object.
  it("puts a denied value back in the shape it is stored in", async () => {
    const key = currentFieldGroupTypeKey;
    const stored = { panel: { settings: [{ [key]: "hero", label: "old" }] } };
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: { panel: { settings: { [key]: "hero", label: "new" } } },
      stored,
      applyRules: denies("panel.settings"),
    });
    expect(kept.panel).toEqual(stored.panel);
  });

  /** Removes `locked` from every row of `rows`, as a rule denying it would. */
  const deniesLockedRows = (document: Record<string, unknown>) => {
    const rows = document.rows;
    for (const row of Array.isArray(rows) ? rows : []) {
      delete (row as Record<string, unknown>).locked;
    }
    return Promise.resolve();
  };

  it("keeps each denied value on its own row when the rows are reordered", async () => {
    // A container written whole: the update swaps the rows and sends a
    // forged `locked` on one. Each row keeps its own stored value.
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: {
        rows: [
          { id: "b", heading: "b2", locked: "forged" },
          { id: "a", heading: "a2" },
        ],
      },
      stored: {
        rows: [
          { id: "a", heading: "a", locked: "locked-a" },
          { id: "b", heading: "b", locked: "locked-b" },
        ],
      },
      applyRules: deniesLockedRows,
    });

    expect(kept.rows).toEqual([
      { id: "b", heading: "b2", locked: "locked-b" },
      { id: "a", heading: "a2", locked: "locked-a" },
    ]);
  });

  it("gives a row repeating another's id no stored value", async () => {
    // One id names one stored row: the first row sent with it is that row,
    // and a later one repeating it is new, so it takes none of its values.
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: {
        rows: [
          { id: "a", heading: "a2" },
          { id: "a", heading: "copy" },
        ],
      },
      stored: { rows: [{ id: "a", heading: "a", locked: "locked-a" }] },
      applyRules: deniesLockedRows,
    });

    expect(kept.rows).toEqual([
      { id: "a", heading: "a2", locked: "locked-a" },
      { id: "a", heading: "copy" },
    ]);
  });

  it("pairs rows sharing an id with stored rows sharing it, in order", async () => {
    // A list already stored with a repeated id: the first row naming it is
    // the first stored row with it, the second the second. Neither stored row
    // is left over to be put back beside the rows sent.
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: {
        rows: [
          { id: "a", heading: "x" },
          { id: "a", heading: "y" },
        ],
      },
      stored: {
        rows: [
          { id: "a", heading: "a", locked: "locked-1" },
          { id: "a", heading: "copy", locked: "locked-2" },
        ],
      },
      applyRules: deniesLockedRows,
    });

    expect(kept.rows).toEqual([
      { id: "a", heading: "x", locked: "locked-1" },
      { id: "a", heading: "y", locked: "locked-2" },
    ]);
  });

  it("judges a row by its own siblings when the update repeats another's id", async () => {
    // `child` may not change while its row is closed. The update sends the
    // open row twice and the closed one without its child: the closed row is
    // judged as the update leaves it, not with the siblings of whichever row
    // sits at its index, so its child stays.
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: {
        rows: [
          { id: "a", mode: "open" },
          { id: "a", mode: "open" },
          { id: "b", mode: "closed" },
        ],
      },
      stored: {
        rows: [
          { id: "a", mode: "open" },
          { id: "b", mode: "closed", child: "keep" },
        ],
      },
      applyRules: document => {
        const rows = document.rows;
        for (const row of Array.isArray(rows) ? rows : []) {
          const record = row as Record<string, unknown>;
          if (record.mode === "closed") delete record.child;
        }
        return Promise.resolve();
      },
    });

    expect(kept.rows).toEqual([
      { id: "a", mode: "open" },
      { id: "a", mode: "open" },
      { id: "b", mode: "closed", child: "keep" },
    ]);
  });

  it("gives a new row no stored value when the stored rows carry ids", async () => {
    // A row without an id, added ahead of rows that keep theirs, is new: the
    // stored row at its index is the one the next row names, not this one.
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: {
        rows: [
          { heading: "new" },
          { id: "a", heading: "a2" },
          { id: "b", heading: "b2" },
        ],
      },
      stored: {
        rows: [
          { id: "a", heading: "a", locked: "locked-a" },
          { id: "b", heading: "b", locked: "locked-b" },
        ],
      },
      applyRules: deniesLockedRows,
    });

    expect(kept.rows).toEqual([
      { heading: "new" },
      { id: "a", heading: "a2", locked: "locked-a" },
      { id: "b", heading: "b2", locked: "locked-b" },
    ]);
  });

  it("judges a container with the siblings the update adds to it", async () => {
    // `a` is writable only while `b` is not "x". The update writes the group
    // whole with `b` set and `a` left out, which as the update leaves it the
    // rule denies, so the stored `a` stays rather than being cleared.
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: { g: { b: "x" } },
      stored: { g: { a: "old" } },
      applyRules: document => {
        const group = document.g as Record<string, unknown> | undefined;
        if (group?.b === "x") delete group.a;
        return Promise.resolve();
      },
    });

    expect(kept.g).toEqual({ b: "x", a: "old" });
  });

  it("keeps a branch the update leaves out when it holds a denied value", async () => {
    // The group is written whole without `inner`, whose `locked` the writer
    // may not change: leaving `inner` out would delete it.
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: { g: { other: "x" } },
      stored: { g: { other: "o", inner: { heading: "h", locked: "L" } } },
      applyRules: document => {
        const group = document.g as Record<string, unknown> | undefined;
        const inner = group?.inner as Record<string, unknown> | undefined;
        if (inner) delete inner.locked;
        return Promise.resolve();
      },
    });

    expect(kept.g).toEqual({
      other: "x",
      inner: { heading: "h", locked: "L" },
    });
  });

  it("keeps a row the update leaves out when it holds a denied value", async () => {
    // `b` holds a value the writer may not change, so leaving it out of a
    // list written whole would delete it; `c` holds none, and goes.
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: { rows: [{ id: "a", heading: "a2" }] },
      stored: {
        rows: [
          { id: "a", heading: "a", locked: "locked-a" },
          { id: "b", heading: "b", locked: "locked-b" },
          { id: "c", heading: "c" },
        ],
      },
      applyRules: deniesLockedRows,
    });

    expect(kept.rows).toEqual([
      { id: "a", heading: "a2", locked: "locked-a" },
      { id: "b", heading: "b", locked: "locked-b" },
    ]);
  });

  it("judges a stored row with its own siblings when an id-less row is inserted ahead of it", async () => {
    // `child` may be written only while its row's `mode` is open. The update
    // inserts a new row first and closes `a`'s mode, leaving `child` out of a
    // list written whole: judged with `a`'s own new mode, it is denied and
    // stays, rather than judged with the inserted row's.
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: {
        rows: [{ heading: "new" }, { id: "a", mode: "closed" }],
      },
      stored: { rows: [{ id: "a", mode: "open", child: "keep" }] },
      applyRules: document => {
        const rows = document.rows;
        for (const row of Array.isArray(rows) ? rows : []) {
          const record = row as Record<string, unknown>;
          if (record.mode !== "open") delete record.child;
        }
        return Promise.resolve();
      },
    });

    expect(kept.rows).toEqual([
      { heading: "new" },
      { id: "a", mode: "closed", child: "keep" },
    ]);
  });

  it("lets a write drop a row whose denied field holds nothing", async () => {
    // `c` carries `locked` only as an empty value: there is nothing the writer
    // may not change, so leaving `c` out removes it.
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: { rows: [{ id: "a", heading: "a2" }] },
      stored: {
        rows: [
          { id: "a", heading: "a" },
          { id: "c", heading: "c", locked: null },
        ],
      },
      applyRules: deniesLockedRows,
    });

    expect(kept.rows).toEqual([{ id: "a", heading: "a2" }]);
  });

  it("pairs rows by position when they carry no id", async () => {
    // The control: rows that cannot be told apart keep the value at their
    // index, as they always have.
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: {
        rows: [{ heading: "x2" }, { heading: "y2", locked: "forged" }],
      },
      stored: {
        rows: [
          { heading: "x", locked: "locked-x" },
          { heading: "y", locked: "locked-y" },
        ],
      },
      applyRules: deniesLockedRows,
    });

    expect(kept.rows).toEqual([
      { heading: "x2", locked: "locked-x" },
      { heading: "y2", locked: "locked-y" },
    ]);
  });
});

it("storedProvenance marks the restored paths, with the values the row holds", async () => {
  const { kept, permitted, restoredRows } = await keepDeniedAtStored({
    definitions: ANY_SHAPE,
    update: { meta: { label: "edited" }, rows: [{ id: "b", n: 2 }] },
    stored: {
      meta: { label: "kept", rating: 2.5 },
      rows: [
        { id: "a", n: 2.5 },
        { id: "b", n: 2 },
      ],
    },
    applyRules: document => {
      const meta = document.meta as Record<string, unknown> | undefined;
      if (meta) delete meta.rating;
      const rows = document.rows as Array<Record<string, unknown>> | undefined;
      if (rows) {
        document.rows = rows.filter(row => row.id !== "a");
      }
      return Promise.resolve();
    },
  });
  const { paths, values } = storedProvenance(kept, permitted, restoredRows);
  expect(paths.has("meta.rating")).toBe(true);
  expect(values.get("meta.rating")).toBe(2.5);
  // The restored row among kept ones is its own path; the kept row is
  // not marked — it is the caller's own.
  expect(paths.has("rows[0]")).toBe(true);
  expect(values.get("rows[0]")).toEqual({ id: "a", n: 2.5 });
  expect(paths.has("rows[1]")).toBe(false);
  expect(paths.has("meta.label")).toBe(false);
});

it("pathsKeptFromCaller names the values kept over a different one, or over none", async () => {
  const update = {
    card: { label: "new", locked: "taken" },
    other: { label: "new", sealed: "same" },
  };
  const { kept, permitted, restoredRows } = await keepDeniedAtStored({
    definitions: ANY_SHAPE,
    update,
    stored: {
      card: { label: "old", locked: "keep", hidden: "keep" },
      other: { label: "old", sealed: "same" },
    },
    applyRules: document => {
      const card = document.card as Record<string, unknown> | undefined;
      if (card) {
        delete card.locked;
        delete card.hidden;
      }
      const other = document.other as Record<string, unknown> | undefined;
      if (other) delete other.sealed;
      return Promise.resolve();
    },
  });
  // POPULATION CONTROL: every denied path holds the row's own value.
  const { paths, values } = storedProvenance(kept, permitted, restoredRows);
  expect([...paths].sort()).toEqual([
    "card.hidden",
    "card.locked",
    "other.sealed",
  ]);
  // Changed (`locked`) and left out (`hidden`) are kept from the caller; a
  // value sent as the row holds it (`sealed`) is no change of theirs.
  expect(pathsKeptFromCaller({ paths, values }, update)).toEqual([
    "card.hidden",
    "card.locked",
  ]);
});

// A save held over another writer's pending change keeps that change's value of each field the
// writer may not write, and refuses a value there that neither the live row nor the change holds.
describe("keepDeniedAtStored keeps what the writer may not read", () => {
  /** Opens a field's stored text the way a read serves it, where it parses. */
  function openJsonText(value: string): unknown {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  }

  /**
   * The opener the unit's schema builds: exactly the named fields' stored
   * strings are opened. The fixtures hold `meta` and `rows` in memory, where
   * opening either is a no-op, and a test whose field must not be opened
   * passes a set without it.
   */
  const openStoredAsRead =
    (openedFields: ReadonlySet<string>) =>
    (document: Record<string, unknown>): Record<string, unknown> =>
      Object.fromEntries(
        Object.entries(document).map(([key, value]) => [
          key,
          openedFields.has(key) && typeof value === "string"
            ? openJsonText(value)
            : value,
        ])
      );

  /**
   * A save of `update` over `stored`, by a writer whose read rules are `reads`.
   * `openedFields` names the fields of `stored` the schema declares
   * JSON-backed.
   */
  async function saved(
    update: Record<string, unknown>,
    stored: Record<string, unknown>,
    reads: (document: Record<string, unknown>) => Promise<void>,
    rules: (document: Record<string, unknown>) => Promise<void> = allow,
    openedFields: ReadonlySet<string> = new Set(["meta", "rows"]),
    definitions: ShapeDefinitions = ANY_SHAPE
  ): Promise<Record<string, unknown>> {
    const { kept } = await keepDeniedAtStored({
      definitions,
      update,
      stored,
      applyRules: rules,
      unread: {
        stored,
        applyRules: reads,
        openStored: openStoredAsRead(openedFields),
      },
    });
    return kept;
  }

  /** Hides `secret` in every row of `rows`. */
  const hidesRowSecrets = (
    document: Record<string, unknown>
  ): Promise<void> => {
    for (const row of (document.rows ?? []) as Record<string, unknown>[]) {
      delete row.secret;
    }
    return Promise.resolve();
  };

  // A field's one instance arrives in either shape, as a read gives it or by itself: the value it
  // hides is kept wherever the update sends the instance in the other shape.
  it.each([
    ["by itself, stored in a list of one", "list", "one"],
    ["in a list of one, stored by itself", "one", "list"],
  ])(
    "keeps a hidden field of an inline instance the update sends %s",
    async (_how, storedAs, sentAs) => {
      const quote = (more: Record<string, unknown>) => ({
        [currentFieldGroupTypeKey]: "quote",
        id: "q1",
        ...more,
      });
      const shaped = (shape: string, value: Record<string, unknown>) =>
        shape === "list" ? [value] : value;
      const stored = {
        meta: { lead: shaped(storedAs, quote({ words: "a", secret: "s" })) },
      };
      // The read rules hide the instance's `secret` from this writer, in either shape.
      const hidesSecret = (document: Record<string, unknown>) => {
        const lead = (document.meta as { lead?: unknown } | undefined)?.lead;
        const instance = (Array.isArray(lead) ? lead[0] : lead) as
          | Record<string, unknown>
          | undefined;
        if (instance) delete instance.secret;
        return Promise.resolve();
      };
      const kept = await saved(
        { meta: { lead: shaped(sentAs, quote({ words: "b" })) } },
        stored,
        hidesSecret,
        allow,
        new Set(["meta"]),
        severalAt([undefined, "meta.lead"])
      );
      const lead = (kept.meta as { lead: unknown }).lead;
      expect(Array.isArray(lead) ? lead[0] : lead).toEqual(
        quote({ words: "b", secret: "s" })
      );
    }
  );

  // An instance under another id is another instance, in either shape: what the stored one hides
  // is its own, and none of it is put on the instance that replaces it.
  it.each([
    ["by itself, stored in a list of one", "list", "one"],
    ["in a list of one, stored by itself", "one", "list"],
    ["by itself, stored by itself", "one", "one"],
  ])(
    "puts no hidden field on another instance the update sends %s",
    async (_how, storedAs, sentAs) => {
      const quote = (id: string, more: Record<string, unknown>) => ({
        [currentFieldGroupTypeKey]: "quote",
        id,
        ...more,
      });
      const shaped = (shape: string, value: Record<string, unknown>) =>
        shape === "list" ? [value] : value;
      const stored = {
        meta: {
          lead: shaped(storedAs, quote("q1", { words: "a", secret: "s" })),
        },
      };
      const hidesSecret = (document: Record<string, unknown>) => {
        const lead = (document.meta as { lead?: unknown } | undefined)?.lead;
        const instance = (Array.isArray(lead) ? lead[0] : lead) as
          | Record<string, unknown>
          | undefined;
        if (instance) delete instance.secret;
        return Promise.resolve();
      };
      const kept = await saved(
        { meta: { lead: shaped(sentAs, quote("q2", { words: "new" })) } },
        stored,
        hidesSecret,
        allow,
        new Set(["meta"]),
        severalAt([undefined, "meta.lead"])
      );
      const lead = (kept.meta as { lead: unknown }).lead;
      expect(Array.isArray(lead) ? lead[0] : lead).toEqual(
        quote("q2", { words: "new" })
      );
    }
  );

  // A read rule reads the stored document as a read serves it: one that looks into a sibling
  // instance in its list still hides what it hides when the update sends that instance by itself.
  it("keeps a value a rule hides by a sibling instance read in its stored shape", async () => {
    const quote = {
      [currentFieldGroupTypeKey]: "quote",
      id: "q1",
      audience: "private",
    };
    const stored = { meta: { lead: [quote], secret: "s" } };
    const hidesWhenPrivate = (document: Record<string, unknown>) => {
      const meta = document.meta as Record<string, unknown> | undefined;
      const lead = meta?.lead as Record<string, unknown>[] | undefined;
      if (meta && lead?.[0]?.audience === "private") delete meta.secret;
      return Promise.resolve();
    };
    const kept = await saved(
      { meta: { lead: quote } },
      stored,
      hidesWhenPrivate
    );
    expect((kept.meta as Record<string, unknown>).secret).toBe("s");
  });

  // The document as the update leaves it carries the update's own change, whichever shape the
  // update sends the instance in: a value hidden only once that change is made is still kept.
  it.each([
    ["by itself over a list of one", "list", "one"],
    ["in a list of one over the instance by itself", "one", "list"],
  ])(
    "keeps a value the update's own change to a sibling instance hides, sent %s",
    async (_how, storedAs, sentAs) => {
      const quote = (audience: string) => ({
        [currentFieldGroupTypeKey]: "quote",
        id: "q1",
        audience,
      });
      const shaped = (shape: string, value: Record<string, unknown>) =>
        shape === "list" ? [value] : value;
      const stored = {
        meta: { lead: shaped(storedAs, quote("public")), secret: "s" },
      };
      // The rule reads the sibling in whichever shape the document holds it.
      const hidesWhenPrivate = (document: Record<string, unknown>) => {
        const meta = document.meta as Record<string, unknown> | undefined;
        const lead = meta?.lead;
        const one = (Array.isArray(lead) ? lead[0] : lead) as
          | Record<string, unknown>
          | undefined;
        if (meta && one?.audience === "private") delete meta.secret;
        return Promise.resolve();
      };
      const kept = await saved(
        { meta: { lead: shaped(sentAs, quote("private")) } },
        stored,
        hidesWhenPrivate
      );
      expect((kept.meta as Record<string, unknown>).secret).toBe("s");
    }
  );

  it("keeps a hidden field the update leaves out of a group, and one it sends as sent", async () => {
    const stored = { meta: { note: "n", secret: "s" } };
    const hidden = denies("meta.secret");
    expect(await saved({ meta: { note: "m" } }, stored, hidden)).toEqual({
      meta: { note: "m", secret: "s" },
    });
    // Theirs to write, though they may not read it: cleared, and set.
    for (const secret of ["t", null]) {
      expect(
        await saved({ meta: { note: "m", secret } }, stored, hidden)
      ).toEqual({ meta: { note: "m", secret } });
    }
  });

  it("deletes a field its writer could read and left out", async () => {
    expect(
      await saved(
        { meta: { note: "m" } },
        { meta: { note: "n", seen: "s" } },
        allow
      )
    ).toEqual({ meta: { note: "m" } });
  });

  it("keeps the hidden part alone of a group left out of a group", async () => {
    const stored = {
      meta: {
        note: "n",
        inner: { seen: "a", secret: "s" },
        list: [{ id: "1" }],
      },
    };
    expect(
      await saved({ meta: { note: "m" } }, stored, denies("meta.inner.secret"))
    ).toEqual({ meta: { note: "m", inner: { secret: "s" } } });
  });

  it("keeps the hidden part of a field group left out of a group with its id and type", async () => {
    const type = currentFieldGroupTypeKey;
    const stored = {
      meta: {
        note: "n",
        zone: { id: "z", [type]: "card", seen: "a", secret: "s" },
      },
    };
    expect(
      await saved({ meta: { note: "m" } }, stored, denies("meta.zone.secret"))
    ).toEqual({
      meta: { note: "m", zone: { id: "z", [type]: "card", secret: "s" } },
    });
  });

  it("clears a whole container the update clears", async () => {
    expect(
      await saved(
        { meta: null },
        { meta: { note: "n", secret: "s" } },
        denies("meta.secret")
      )
    ).toEqual({ meta: null });
  });

  it("keeps each row's own, as rows are reordered, added and removed", async () => {
    const stored = {
      rows: [
        { id: "a", label: "A", secret: "sa" },
        { id: "b", label: "B", secret: "sb" },
        { id: "c", label: "C", secret: "sc" },
      ],
    };
    expect(
      await saved(
        {
          rows: [
            { id: "c", label: "C2" },
            { label: "new" },
            { id: "a", label: "A2" },
          ],
        },
        stored,
        hidesRowSecrets
      )
    ).toEqual({
      rows: [
        { id: "c", label: "C2", secret: "sc" },
        { label: "new" },
        { id: "a", label: "A2", secret: "sa" },
      ],
    });
  });

  it("takes no value for a row sent without its id, or one repeating another's", async () => {
    const stored = { rows: [{ id: "a", label: "A", secret: "sa" }] };
    expect(
      await saved(
        { rows: [{ label: "A" }, { id: "a", label: "A" }, { id: "a" }] },
        stored,
        hidesRowSecrets
      )
    ).toEqual({
      rows: [
        { label: "A" },
        { id: "a", label: "A", secret: "sa" },
        { id: "a" },
      ],
    });
  });

  it("keeps what a read rule reading its siblings hid before the update, or hides after it", async () => {
    /** Hides `secret` while `kind` is private. */
    const hiddenWhilePrivate = (
      document: Record<string, unknown>
    ): Promise<void> => {
      const meta = document.meta as Record<string, unknown>;
      if (meta.kind === "private") delete meta.secret;
      return Promise.resolve();
    };
    expect(
      await saved(
        { meta: { kind: "private" } },
        { meta: { kind: "public", secret: "s" } },
        hiddenWhilePrivate
      )
    ).toEqual({ meta: { kind: "private", secret: "s" } });
    // Not shown to its writer, so not sent back: the save that shows it deletes nothing.
    expect(
      await saved(
        { meta: { kind: "public" } },
        { meta: { kind: "private", secret: "s" } },
        hiddenWhilePrivate
      )
    ).toEqual({ meta: { kind: "public", secret: "s" } });
    // Shown before and after, and left out: a deletion of theirs.
    expect(
      await saved(
        { meta: { kind: "public" } },
        { meta: { kind: "public", secret: "s" } },
        hiddenWhilePrivate
      )
    ).toEqual({ meta: { kind: "public" } });
  });

  // Broken by opening every stored string that parses as JSON before the rules
  // run: the rule was then handed an object where an ordinary read serves the
  // string, judged the group readable, and the save deleted what its writer was
  // never shown.
  it("judges a text holding JSON syntax as the string an ordinary read serves", async () => {
    /** Hides `meta` whole while the sibling text `config` holds this exact text. */
    const hiddenWhileConfigHoldsIt = (
      document: Record<string, unknown>
    ): Promise<void> => {
      // The text reaches the rules as it is stored, not as what it parses to.
      expect(document.config).toBe('{"private":true}');
      if (document.config === '{"private":true}') delete document.meta;
      return Promise.resolve();
    };
    expect(
      await saved(
        { meta: { note: "m" } },
        { config: '{"private":true}', meta: { note: "n", secret: "s" } },
        hiddenWhileConfigHoldsIt,
        allow,
        new Set(["meta"])
      )
    ).toEqual({ meta: { note: "m", secret: "s" } });
  });

  it("judges a text holding JSON syntax by its type as a read serves it", async () => {
    /** Hides `meta` whole while the sibling `config` is a string. */
    const hiddenWhileConfigIsText = (
      document: Record<string, unknown>
    ): Promise<void> => {
      expect(typeof document.config).toBe("string");
      if (typeof document.config === "string") delete document.meta;
      return Promise.resolve();
    };
    expect(
      await saved(
        { meta: { note: "m" } },
        { config: '{"private":true}', meta: { note: "n", secret: "s" } },
        hiddenWhileConfigIsText,
        allow,
        new Set(["meta"])
      )
    ).toEqual({ meta: { note: "m", secret: "s" } });
  });

  // The control: the same rule over a plain text, which no opening ever touched.
  it("hides a group beside the plain text its rule reads, and keeps it", async () => {
    /** Hides `meta` whole while the sibling text `config` is private. */
    const hiddenWhileConfigIsPrivate = (
      document: Record<string, unknown>
    ): Promise<void> => {
      if (document.config === "private") delete document.meta;
      return Promise.resolve();
    };
    expect(
      await saved(
        { meta: { note: "m" } },
        { config: "private", meta: { note: "n", secret: "s" } },
        hiddenWhileConfigIsPrivate,
        allow,
        new Set(["meta"])
      )
    ).toEqual({ meta: { note: "m", secret: "s" } });
  });

  it("keeps each row's own in a list whose rows carry no ids, by position", async () => {
    expect(
      await saved(
        { rows: [{ label: "A2" }, { label: "B2" }] },
        {
          rows: [
            { label: "A", secret: "sa" },
            { label: "B", secret: "sb" },
          ],
        },
        hidesRowSecrets
      )
    ).toEqual({
      rows: [
        { label: "A2", secret: "sa" },
        { label: "B2", secret: "sb" },
      ],
    });
  });

  it("keeps a row's own by an id of its own field where it stays in place, and none where it moved", async () => {
    const stored = {
      rows: [
        { id: 7, label: "A", secret: "sa" },
        { id: 8, label: "B", secret: "sb" },
      ],
    };
    expect(
      await saved(
        {
          rows: [
            { id: 7, label: "A2" },
            { id: 8, label: "B2" },
          ],
        },
        stored,
        hidesRowSecrets
      )
    ).toEqual({
      rows: [
        { id: 7, label: "A2", secret: "sa" },
        { id: 8, label: "B2", secret: "sb" },
      ],
    });
    expect(
      await saved(
        { rows: [{ id: 8, label: "B2" }, { label: "new" }] },
        stored,
        hidesRowSecrets
      )
    ).toEqual({ rows: [{ id: 8, label: "B2" }, { label: "new" }] });
  });

  it("shows the read rules the whole document, not the update's keys alone", async () => {
    const hiddenUnlessAnns = (
      document: Record<string, unknown>
    ): Promise<void> => {
      if (document.owner !== "ann") {
        delete (document.meta as Record<string, unknown>).secret;
      }
      return Promise.resolve();
    };
    const stored = { owner: "ann", meta: { note: "n", secret: "s" } };
    // Shown to its writer, who left it out: a deletion of theirs.
    expect(
      await saved({ meta: { note: "m" } }, stored, hiddenUnlessAnns)
    ).toEqual({ meta: { note: "m" } });
  });

  it("keeps what the pending change its editors are shown holds, over the row's", async () => {
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: {
        rows: [
          { id: "a", label: "A2" },
          { id: "p", label: "P2" },
        ],
      },
      stored: { rows: [{ id: "a", label: "A", secret: "live" }] },
      applyRules: allow,
      unread: {
        stored: {
          rows: JSON.stringify([
            { id: "a", label: "A", secret: "held" },
            { id: "p", label: "P", secret: "held too" },
          ]),
        },
        // A repeater is JSON-backed, so its stored text is opened for the rules.
        openStored: openStoredAsRead(new Set(["rows"])),
        applyRules: hidesRowSecrets,
      },
    });
    expect(kept).toEqual({
      rows: [
        { id: "a", label: "A2", secret: "held" },
        { id: "p", label: "P2", secret: "held too" },
      ],
    });
  });

  it("gives a component of another type none of the stored one's values", async () => {
    const type = currentFieldGroupTypeKey;
    expect(
      await saved(
        { rows: [{ id: "a", [type]: "quote" }] },
        { rows: [{ id: "a", [type]: "card", secret: "s" }] },
        hidesRowSecrets
      )
    ).toEqual({ rows: [{ id: "a", [type]: "quote" }] });
  });

  // A field that offers `quote` alone: an instance of any other kind is of none it offers.
  const OFFERS_QUOTE: ShapeDefinitions = {
    ...ANY_SHAPE,
    groupOf: (_owner, _path, value) =>
      readFieldGroupType(value) === "quote" ? "quote" : undefined,
  };
  it.each([
    ["the kind stored, under its id", "card", "a", true],
    ["no kind, as a read gives it", undefined, undefined, true],
    ["another kind it does not offer", "note", "a", false],
    ["a kind it offers", "quote", "a", false],
    ["the kind stored, under another id", "card", "b", false],
  ])(
    "keeps a hidden value of an instance of a kind its field does not offer, sent %s: %s, %s, kept %s",
    async (_what, kind, id, keeps) => {
      const type = currentFieldGroupTypeKey;
      const stored = { spot: { [type]: "card", id: "a", secret: "s" } };
      const sent = {
        spot: {
          ...(kind === undefined ? {} : { [type]: kind, id }),
          words: "w",
        },
      };
      const { kept } = await keepDeniedAtStored({
        definitions: OFFERS_QUOTE,
        update: sent,
        stored,
        applyRules: allow,
        unread: {
          stored,
          openStored: document => document,
          // A read gives nothing an instance of such a kind holds.
          applyRules: document => {
            document.spot = {};
            return Promise.resolve();
          },
        },
      });
      expect(kept).toEqual(
        keeps ? { spot: { ...stored.spot, words: "w" } } : sent
      );
    }
  );

  // Rows stored before rows were given ids pair by place, where they are of one kind.
  it.each([
    ["the same kind", "quote", [{ kind: "quote", words: "w", seal: "s" }]],
    [
      "another kind",
      "card",
      [
        { kind: "quote", seal: "s" },
        { kind: "card", words: "w" },
      ],
    ],
  ])(
    "keeps a refused value stored without ids where a row of %s is sent in its place",
    async (_what, kind, expected) => {
      const type = currentFieldGroupTypeKey;
      const row = ({ kind: of, ...more }: Record<string, unknown>) => ({
        [type]: of,
        ...more,
      });
      const rowsOfSeveral = byType({
        oneOfSeveral: () => false,
        holdsGroups: (_owner, path) => path.join(".") === "rows",
      });
      const { kept } = await keepDeniedAtStored({
        definitions: rowsOfSeveral,
        replacedAsNew: rowsOfSeveral,
        update: { rows: [row({ kind, words: "w" })] },
        stored: { rows: [row({ kind: "quote", seal: "s" })] },
        // A quote's seal is not this writer's to change.
        applyRules: document => {
          for (const each of document.rows as Record<string, unknown>[]) {
            if (each[type] === "quote") delete each.seal;
          }
          return Promise.resolve();
        },
      });
      expect(kept).toEqual({ rows: expected.map(row) });
    }
  );

  it("keeps a value its writer may neither read nor change, whatever they send there", async () => {
    expect(
      await saved(
        { meta: { note: "m", secret: "theirs" } },
        { meta: { note: "n", secret: "s" } },
        denies("meta.secret"),
        denies("meta.secret")
      )
    ).toEqual({ meta: { note: "m", secret: "s" } });
  });

  it("reaches neither the row nor the update it was given", async () => {
    const stored = { meta: { note: "n", inner: { secret: "s" } } };
    const update = { meta: { note: "m" } };
    const kept = await saved(update, stored, denies("meta.inner"));
    (kept.meta as { inner: { secret: string } }).inner.secret = "changed";
    expect(stored.meta.inner.secret).toBe("s");
    expect(update).toEqual({ meta: { note: "m" } });
  });

  it("names what it kept as the row's own", async () => {
    const stored = { meta: { note: "n", secret: "s" } };
    const { kept, permitted, restoredRows } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: { meta: { note: "m" } },
      stored,
      applyRules: allow,
      unread: {
        stored,
        applyRules: denies("meta.secret"),
        openStored: openStoredAsRead(new Set(["meta"])),
      },
    });
    expect([...storedProvenance(kept, permitted, restoredRows).paths]).toEqual([
      "meta.secret",
    ]);
  });
});

// A field that holds one of several field groups: a read gives the instance in a list, the form
// sends the instance itself. In either shape it is the same one.
describe("one instance, stored in one shape and sent in the other", () => {
  const spot = (heading: string, locked?: string) => ({
    id: "i1",
    [currentFieldGroupTypeKey]: "hero",
    heading,
    ...(locked === undefined ? {} : { locked }),
  });
  /** Takes `locked` out of the instance, in whichever shape it stands. */
  const denied = (document: Record<string, unknown>) => {
    for (const one of [document.spot].flat()) {
      delete (one as Record<string, unknown> | undefined)?.locked;
    }
    return Promise.resolve();
  };
  const SHAPES: [string, unknown, unknown, unknown][] = [
    [
      "a list, sent by itself",
      [spot("old", "kept")],
      spot("new", "forged"),
      spot("new", "kept"),
    ],
    [
      "by itself, sent as a list",
      spot("old", "kept"),
      [spot("new", "forged")],
      [spot("new", "kept")],
    ],
  ];

  it.each(SHAPES)(
    "keeps its denied value, stored as %s",
    async (_what, stored, sent, written) => {
      const { kept } = await keepDeniedAtStored({
        definitions: ANY_SHAPE,
        update: { spot: sent },
        stored: { spot: stored },
        applyRules: denied,
      });
      expect(kept.spot).toEqual(written);
    }
  );

  it.each(SHAPES)(
    "is published where its denied value is unchanged, stored as %s",
    async (_what, live, _sent, pending) => {
      const before = { spot: pending };
      await expect(
        resolvePromotedDocument({
          before,
          live: { spot: live },
          pending: { spot: pending },
          applyRules: denied,
          // As the definitions say: `spot` offers several field groups.
          definitions: severalAt([undefined, "spot"]),
          slug: "pages",
        })
      ).resolves.toEqual(before);
    }
  );

  it.each(SHAPES)(
    "is refused where its denied value is changed, stored as %s",
    async (_what, live, changed) => {
      await expect(
        resolvePromotedDocument({
          definitions: ANY_SHAPE,
          before: { spot: changed },
          live: { spot: live },
          applyRules: denied,
          slug: "pages",
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    }
  );

  it("leaves a list of other records a list", async () => {
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: { links: { href: "new" } },
      stored: { links: [{ href: "old", locked: "kept" }] },
      applyRules: () => Promise.resolve(),
    });
    expect(kept.links).toEqual({ href: "new" });
  });
});

describe("fieldsHiddenFrom", () => {
  type Doc = Record<string, unknown>;
  const judged = (
    applyRules: (document: Doc) => void,
    documents: Record<"stored" | "live" | "sent", Doc>
  ) =>
    fieldsHiddenFrom(
      {
        stored: documents.stored,
        openStored: document => document,
        applyRules: document => Promise.resolve(applyRules(document)),
      },
      documents
    );
  /** `group.secret`, hidden unless the field beside it says it is shown. */
  const unlessShown = (document: Doc) => {
    const group = document.group as Doc | null | undefined;
    if (group && group.shown !== true) delete group.secret;
  };
  const seen = { group: { shown: true, secret: "a" } };
  const unseen = { group: { shown: false, secret: "b" } };

  it.each(["stored", "live", "sent"] as const)(
    "names a field the rules take out of one of the documents alone: %s",
    async which => {
      const all = { stored: seen, live: seen, sent: seen };

      expect(await judged(unlessShown, all)).toEqual(new Set());
      expect(await judged(unlessShown, { ...all, [which]: unseen })).toEqual(
        new Set(["group.secret"])
      );
    }
  );

  it("asks of a value that only the live document, or only the save, holds", async () => {
    const none = { group: null };
    const partly = { group: { shown: false } };

    expect(
      await judged(unlessShown, { stored: none, live: unseen, sent: {} })
    ).toEqual(new Set(["group.secret"]));
    expect(
      await judged(unlessShown, {
        stored: none,
        live: partly,
        sent: { group: { secret: "c" } },
      })
    ).toEqual(new Set(["group.secret"]));
  });

  it("names a list whole where the rules take rows out of it", async () => {
    const dropRows = (document: Doc) => {
      document.rows = (document.rows as { mine?: boolean }[]).filter(
        row => row.mine
      );
    };
    const at = (rows: Doc[]) => ({
      stored: { rows },
      live: { rows },
      sent: {},
    });
    const mine = { mine: true, note: "a" };

    expect(await judged(dropRows, at([mine, { note: "b" }]))).toEqual(
      new Set(["rows"])
    );
    expect(await judged(dropRows, at([mine]))).toEqual(new Set());
  });
});

describe("withPathsMoved", () => {
  it("tells one field group from another, by whichever name each side has its type", () => {
    const hidden = new Set<string>();
    const typed = (key: string, type: string) => ({
      box: { [key]: type, a: 1 },
    });
    const from = typed("_componentType", "hero");

    expect(
      withPathsMoved(hidden, ["box"], {
        from,
        to: typed("_fieldGroupType", "quote"),
      })
    ).toEqual(new Set(["box"]));
    expect(
      withPathsMoved(hidden, ["box"], {
        from,
        to: typed("_fieldGroupType", "hero"),
      })
    ).toBe(hidden);
  });

  const paths = ["box.a", "box.b"];
  const from = { box: { a: 1, b: 2 } };

  it("adds a path whose value stands otherwise than it was judged", () => {
    const hidden = new Set(["title"]);

    expect(
      withPathsMoved(hidden, paths, { from, to: { box: { a: 1, b: 3 } } })
    ).toEqual(new Set(["title", "box.b"]));
    expect(withPathsMoved(hidden, paths, { from, to: from })).toBe(hidden);
    expect(withPathsMoved(EVERY_FIELD, paths, { from, to: {} })).toBe(
      EVERY_FIELD
    );
  });

  it("takes an instance named by its type on one side alone for the same one", () => {
    const hidden = new Set<string>();
    const at = (card: Record<string, unknown>) => ({
      box: { rows: [{ card }] },
    });
    const plain = at({ note: "a" });
    const marked = at({ _componentType: "card", note: "a" });

    for (const [one, other] of [
      [plain, marked],
      [marked, plain],
    ] as const) {
      expect(withPathsMoved(hidden, ["box"], { from: one, to: other })).toBe(
        hidden
      );
    }
    expect(
      withPathsMoved(hidden, ["box"], {
        from: marked,
        to: at({ _componentType: "other", note: "a" }),
      })
    ).toEqual(new Set(["box"]));
  });
});

describe("keepPendingWhereDenied", () => {
  const live = { note: "live-note", runbook: "live-runbook" };
  const pending = { ops: { note: "live-note", runbook: "author-runbook" } };
  const run = (
    sentRunbook: string | undefined,
    hidden: ReadonlySet<string> = new Set()
  ) => {
    const sent: Record<string, unknown> = {
      ops:
        sentRunbook === undefined
          ? { note: "editor-note" }
          : { note: "editor-note", runbook: sentRunbook },
    };
    // As the rules leave the held save: the denied child at the live value.
    const document = { ops: { note: "editor-note", runbook: live.runbook } };
    keepPendingWhereDenied({
      slug: "posts",
      document,
      pending,
      kept: {
        paths: new Set(["ops.runbook"]),
        values: new Map([["ops.runbook", live.runbook]]),
        sent,
        hidden,
      },
    });
    return document;
  };

  it("keeps the pending value where the save sent the pending one, the live one, or none", () => {
    for (const sentRunbook of ["author-runbook", "live-runbook", undefined]) {
      expect(run(sentRunbook)).toEqual({
        ops: { note: "editor-note", runbook: "author-runbook" },
      });
    }
  });

  it("refuses a value that neither the live row nor the pending change holds", () => {
    let refused: unknown;
    try {
      run("editor-runbook");
    } catch (error) {
      refused = error;
    }
    expect(NextlyError.isValidation(refused)).toBe(true);
    expect(
      (
        refused as {
          publicData?: { errors?: { path: string; code: string }[] };
        }
      ).publicData?.errors
    ).toEqual([
      expect.objectContaining({ path: "ops.runbook", code: "FORBIDDEN" }),
    ]);
  });

  it.each([
    ["the field is", new Set(["ops.runbook"])],
    ["its group is", new Set(["ops"])],
    ["every field is", EVERY_FIELD],
  ])(
    "keeps the pending value where %s among the fields its writer doesn't read",
    (_name, hidden) => {
      for (const sentRunbook of ["author-runbook", "editor-runbook"]) {
        expect(run(sentRunbook, hidden)).toEqual({
          ops: { note: "editor-note", runbook: "author-runbook" },
        });
      }
    }
  );

  it("compares a group kept whole by what its writer may see of it", () => {
    const save = (note: string, secret: string) => {
      const document = { ops: { note: "live", secret: "live" } };
      keepPendingWhereDenied({
        slug: "posts",
        document,
        pending: { ops: { note: "pending", secret: "pending" } },
        kept: {
          paths: new Set(["ops"]),
          values: new Map([["ops", { note: "live", secret: "live" }]]),
          sent: { ops: { note, secret } },
          hidden: new Set(["ops.secret"]),
        },
      });
      return document;
    };
    const pending = { ops: { note: "pending", secret: "pending" } };

    expect(save("pending", "pending")).toEqual(pending);
    expect(save("pending", "other")).toEqual(pending);
    expect(() => save("changed", "pending")).toThrow();
  });

  it("leaves a path inside a list, and one the pending change does not hold, at the live value", () => {
    const document = {
      rows: [{ secret: "live" }],
      ops: { runbook: "live-runbook" },
    };
    keepPendingWhereDenied({
      slug: "posts",
      document,
      pending: { rows: [{ secret: "pending" }] },
      kept: {
        paths: new Set(["rows[0].secret", "ops.runbook"]),
        values: new Map<string, unknown>([
          ["rows[0].secret", "live"],
          ["ops.runbook", "live-runbook"],
        ]),
        sent: {},
        hidden: new Set(),
      },
    });
    expect(document).toEqual({
      rows: [{ secret: "live" }],
      ops: { runbook: "live-runbook" },
    });
  });
});

// A rule reads the document's other fields. A pending value is judged on the document the
// publish produces, so a sibling the publish itself changes is read as the publish writes it.
describe("resolvePromotedDocument judges a pending value by the document it produces", () => {
  // `guarded` may be written only where `kind` is "public".
  const kindRule = (document: Record<string, unknown>): Promise<void> => {
    if (document.kind !== "public") delete document.guarded;
    return Promise.resolve();
  };
  const live = { kind: "public", guarded: "old" };

  it("allows a pending value the produced document allows, though the draft alone denies it", async () => {
    const pending = { kind: "private", guarded: "new" };
    const callerSupplied = { kind: "public" };
    const out = await resolvePromotedDocument({
      definitions: ANY_SHAPE,
      slug: "posts",
      applyRules: kindRule,
      before: { ...pending, ...callerSupplied },
      live,
      pending,
      callerSupplied,
    });
    expect(out).toEqual({ kind: "public", guarded: "new" });
  });

  it("refuses a pending value the produced document denies, though the draft alone allows it", async () => {
    const pending = { kind: "public", guarded: "new" };
    const callerSupplied = { kind: "private" };
    let refused: unknown;
    try {
      await resolvePromotedDocument({
        definitions: ANY_SHAPE,
        slug: "posts",
        applyRules: kindRule,
        before: { ...pending, ...callerSupplied },
        live,
        pending,
        callerSupplied,
      });
    } catch (error) {
      refused = error;
    }
    expect(NextlyError.isValidation(refused)).toBe(true);
    expect(
      (
        refused as { publicData?: { errors?: { path: string }[] } }
      ).publicData?.errors?.map(e => e.path)
    ).toEqual(["guarded"]);
  });

  it("still refuses a protected value the caller's group replaced, which the rule denies wherever it is", async () => {
    // The rule denies `ops.runbook` to this caller whatever its siblings say.
    const denyRunbook = (document: Record<string, unknown>): Promise<void> => {
      const ops = document.ops as Record<string, unknown> | undefined;
      if (ops) delete ops.runbook;
      return Promise.resolve();
    };
    const pending = { ops: { note: "n", runbook: "author" } };
    const callerSupplied = { ops: { note: "caller" } };
    let refused: unknown;
    try {
      await resolvePromotedDocument({
        definitions: ANY_SHAPE,
        slug: "posts",
        applyRules: denyRunbook,
        // The caller's group replaced the pending one; the gate kept the live runbook there.
        before: { ops: { note: "caller", runbook: "live" } },
        live: { ops: { note: "n", runbook: "live" } },
        pending,
        callerSupplied,
      });
    } catch (error) {
      refused = error;
    }
    expect(
      (
        refused as { publicData?: { errors?: { path: string }[] } }
      ).publicData?.errors?.map(e => e.path)
    ).toEqual(["ops.runbook"]);
  });
  it("refuses a protected child inside a container the produced document allows, though the draft alone denied the container", async () => {
    // `ops` may be written only where `kind` is "public"; `ops.runbook` is always denied.
    const rules = (document: Record<string, unknown>): Promise<void> => {
      if (document.kind !== "public") delete document.ops;
      const ops = document.ops as Record<string, unknown> | undefined;
      if (ops) delete ops.runbook;
      return Promise.resolve();
    };
    const pending = {
      kind: "private",
      ops: { note: "draft", runbook: "protected edit" },
    };
    const callerSupplied = { kind: "public", ops: { note: "caller" } };
    let refused: unknown;
    try {
      await resolvePromotedDocument({
        definitions: ANY_SHAPE,
        slug: "posts",
        applyRules: rules,
        before: { kind: "public", ops: { note: "caller" } },
        live: { kind: "public", ops: { note: "live" } },
        pending,
        callerSupplied,
      });
    } catch (error) {
      refused = error;
    }
    expect(
      (
        refused as { publicData?: { errors?: { path: string }[] } }
      ).publicData?.errors?.map(e => e.path)
    ).toEqual(["ops.runbook"]);
  });
  it("refuses a pending child whose return makes the rules remove its container", async () => {
    // `ops.secret` is always denied; `ops` is denied where `kind` is not "public" and it holds one.
    const rules = (document: Record<string, unknown>): Promise<void> => {
      const ops = document.ops as Record<string, unknown> | undefined;
      if (ops && document.kind !== "public" && "secret" in ops) {
        delete document.ops;
      } else if (ops) {
        delete ops.secret;
      }
      return Promise.resolve();
    };
    const pending = {
      kind: "public",
      ops: { note: "draft", secret: "pending edit" },
    };
    const callerSupplied = { kind: "private", ops: { note: "caller" } };
    let refused: unknown;
    try {
      await resolvePromotedDocument({
        definitions: ANY_SHAPE,
        slug: "posts",
        applyRules: rules,
        before: { kind: "private", ops: { note: "caller" } },
        live: { kind: "public", ops: { note: "live" } },
        pending,
        callerSupplied,
      });
    } catch (error) {
      refused = error;
    }
    expect(
      (
        refused as { publicData?: { errors?: { path: string }[] } }
      ).publicData?.errors?.map(e => e.path)
    ).toEqual(["ops.secret"]);
  });
  it("judges a pending child against the siblings the publish writes, not the pending change's", async () => {
    // `ops` needs `kind` "public"; `ops.secret` needs its sibling `mode` to be "allow".
    const rules = (document: Record<string, unknown>): Promise<void> => {
      const ops = document.ops as Record<string, unknown> | undefined;
      if (!ops) return Promise.resolve();
      if (document.kind !== "public") delete document.ops;
      else if (ops.mode !== "allow") delete ops.secret;
      return Promise.resolve();
    };
    const pending = {
      kind: "private",
      ops: { mode: "allow", secret: "protected edit" },
    };
    const callerSupplied = { kind: "public", ops: { mode: "deny" } };
    let refused: unknown;
    try {
      await resolvePromotedDocument({
        definitions: ANY_SHAPE,
        slug: "posts",
        applyRules: rules,
        before: { kind: "public", ops: { mode: "deny" } },
        live: { kind: "public", ops: { mode: "deny" } },
        pending,
        callerSupplied,
      });
    } catch (error) {
      refused = error;
    }
    expect(
      (
        refused as { publicData?: { errors?: { path: string }[] } }
      ).publicData?.errors?.map(e => e.path)
    ).toEqual(["ops.secret"]);
  });
  // The pending change's group is denied on its own, so every change it makes inside it is refused:
  // the deletion of the protected value, and the sibling it changed.
  it("refuses a pending deletion of a protected value inside a group the pending change is denied", async () => {
    // `ops` needs `kind` "public"; `ops.secret` needs its sibling `mode` to be "allow".
    const rules = (document: Record<string, unknown>): Promise<void> => {
      const ops = document.ops as Record<string, unknown> | undefined;
      if (!ops) return Promise.resolve();
      if (document.kind !== "public") delete document.ops;
      else if (ops.mode !== "allow") delete ops.secret;
      return Promise.resolve();
    };
    const pending = { kind: "private", ops: { mode: "deny" } };
    const callerSupplied = { kind: "public" };
    let refused: unknown;
    try {
      await resolvePromotedDocument({
        definitions: ANY_SHAPE,
        slug: "posts",
        applyRules: rules,
        before: { kind: "public", ops: { mode: "deny" } },
        live: { kind: "public", ops: { mode: "allow", secret: "live secret" } },
        pending,
        callerSupplied,
      });
    } catch (error) {
      refused = error;
    }
    expect(
      (
        refused as { publicData?: { errors?: { path: string }[] } }
      ).publicData?.errors?.map(e => e.path)
    ).toEqual(["ops.mode", "ops.secret"]);
  });

  it("never writes a pending value's __proto__ key onto the shared prototype", async () => {
    const rules = (document: Record<string, unknown>): Promise<void> => {
      if (document.kind !== "public") delete document.payload;
      return Promise.resolve();
    };
    const pending = JSON.parse(
      '{"kind":"private","payload":{"__proto__":{"reviewProbe":"injected"}}}'
    ) as Record<string, unknown>;
    const callerSupplied = { kind: "public", payload: {} };
    const refused = await resolvePromotedDocument({
      definitions: ANY_SHAPE,
      slug: "posts",
      applyRules: rules,
      before: { kind: "public", payload: {} },
      live: { kind: "public", payload: {} },
      pending,
      callerSupplied,
    }).catch((error: unknown) => error);
    expect(NextlyError.isValidation(refused)).toBe(true);
    expect(({} as Record<string, unknown>).reviewProbe).toBeUndefined();
  });
  // Live's sibling is not put back: the group the pending change is denied stays denied, so its
  // protected child, and the sibling it deleted, are refused.
  it("refuses a pending child whose sibling the pending change deleted, though live holds it", async () => {
    // `ops` needs `kind` "public"; `ops.secret` needs its sibling `mode` to be "allow".
    const rules = (document: Record<string, unknown>): Promise<void> => {
      const ops = document.ops as Record<string, unknown> | undefined;
      if (!ops) return Promise.resolve();
      if (document.kind !== "public") delete document.ops;
      else if (ops.mode !== "allow") delete ops.secret;
      return Promise.resolve();
    };
    const pending = { kind: "private", ops: { secret: "pending edit" } };
    const callerSupplied = { kind: "public", ops: { note: "caller" } };
    let refused: unknown;
    try {
      await resolvePromotedDocument({
        definitions: ANY_SHAPE,
        slug: "posts",
        applyRules: rules,
        before: { kind: "public", ops: { note: "caller" } },
        live: { kind: "public", ops: { mode: "allow" } },
        pending,
        callerSupplied,
      });
    } catch (error) {
      refused = error;
    }
    expect(
      (
        refused as { publicData?: { errors?: { path: string }[] } }
      ).publicData?.errors?.map(e => e.path)
    ).toEqual(["ops.mode", "ops.secret"]);
  });

  it("refuses a pending value whose component the publish replaces with another type", async () => {
    const type = currentFieldGroupTypeKey;
    // A `secure` component's `secret` may never be written; an `open` component has no such rule.
    const rules = (document: Record<string, unknown>): Promise<void> => {
      const zone = (document.box as Record<string, unknown> | undefined)
        ?.zone as Record<string, unknown> | undefined;
      if (zone?.[type] === "secure") delete zone.secret;
      return Promise.resolve();
    };
    const pending = { box: { zone: { [type]: "secure", secret: "pending" } } };
    const callerSupplied = { box: { zone: { [type]: "open" } } };
    let refused: unknown;
    try {
      await resolvePromotedDocument({
        definitions: ANY_SHAPE,
        slug: "posts",
        applyRules: rules,
        before: { box: { zone: { [type]: "open" } } },
        live: { box: { zone: { [type]: "open" } } },
        pending,
        callerSupplied,
      });
    } catch (error) {
      refused = error;
    }
    expect(
      (
        refused as { publicData?: { errors?: { path: string }[] } }
      ).publicData?.errors?.map(e => e.path)
    ).toContain("box.zone.secret");
  });

  it("does not judge again a pending value the row already holds", async () => {
    // `guarded` may be written only where `kind` is "public".
    let passes = 0;
    const rules = (document: Record<string, unknown>): Promise<void> => {
      passes++;
      if (document.kind !== "public") delete document.guarded;
      return Promise.resolve();
    };
    const pending = { kind: "private", guarded: "old" };
    const callerSupplied = { kind: "public" };
    const out = await resolvePromotedDocument({
      definitions: ANY_SHAPE,
      slug: "posts",
      applyRules: rules,
      before: { kind: "public", guarded: "old" },
      live: { kind: "public", guarded: "old" },
      pending,
      callerSupplied,
    });
    expect(out).toEqual({ kind: "public", guarded: "old" });
    // The produced document, live, the pending change and the caller's payload: one pass each.
    expect(passes).toBe(4);
  });

  it("refuses a pending value whose allowing sibling the publish puts back at live", async () => {
    // `kind` may be written only while `guarded` is empty; a `guarded` value needs `kind` "public".
    const rules = (document: Record<string, unknown>): Promise<void> => {
      const guardedSet = document.guarded != null;
      const kindDenied = guardedSet && "kind" in document;
      const guardedDenied = guardedSet && document.kind !== "public";
      if (kindDenied) delete document.kind;
      if (guardedDenied) delete document.guarded;
      return Promise.resolve();
    };
    const pending = { kind: "private", guarded: "new" };
    const callerSupplied = { kind: "public" };
    let refused: unknown;
    let written: unknown;
    try {
      written = await resolvePromotedDocument({
        definitions: ANY_SHAPE,
        slug: "posts",
        applyRules: rules,
        before: { kind: "public", guarded: "new" },
        live: { kind: "private", guarded: null },
        pending,
        callerSupplied,
      });
    } catch (error) {
      refused = error;
    }
    // The publish would write `kind` back at live "private", where `guarded` is denied.
    expect(written).toBeUndefined();
    expect(
      (
        refused as { publicData?: { errors?: { path: string }[] } }
      ).publicData?.errors?.map(e => e.path)
    ).toContain("guarded");
  });
});

describe("resolvePromotedDocument, a field's one instance replaced by another", () => {
  // The save removes the live instance, in every language, and creates the new one: the judge
  // asks each of its own rules (the create rule of the new instance, the update rule of the live
  // one), and never compares one instance's value with the other's at the same path.
  const LIVE_ID = "first";
  /** The field group's rules on `lead`, as the save tells them: a new instance's create rule, the live one's update rule. */
  const rulesOf =
    (deny: { create?: string[]; update?: string[] }) =>
    (document: Record<string, unknown>): Promise<void> => {
      const lead = document.lead as Record<string, unknown> | undefined;
      if (lead !== undefined && lead !== null) {
        const denied = lead.id === LIVE_ID ? deny.update : deny.create;
        for (const key of denied ?? []) delete lead[key];
      }
      return Promise.resolve();
    };
  const live = {
    lead: { id: LIVE_ID, _componentType: "gem", words: "first", note: "live" },
  };
  const several = severalAt([undefined, "lead"]);
  const pathsOf = (error: unknown) =>
    (
      error as { publicData?: { errors?: { path: string }[] } }
    ).publicData?.errors?.map(issue => issue.path);

  it("lets a new instance replace the live one where the create rule denies a value it leaves empty, and writes it without the live one's", async () => {
    const replacement = {
      lead: { id: "second", _componentType: "gem", words: "new", note: null },
    };
    const written = await resolve({
      before: replacement,
      live,
      pending: replacement,
      applyRules: rulesOf({ create: ["note"] }),
      definitions: several,
    });
    // The live instance's value goes with it. The new instance is written as the save creates
    // it, without the value its create rule denies: never with the live instance's in its place.
    expect(written).toEqual({
      lead: { id: "second", _componentType: "gem", words: "new" },
    });
  });

  it("refuses a new instance carrying a value its create rule denies", async () => {
    const replacement = {
      lead: { id: "second", _componentType: "gem", words: "new", note: "x" },
    };
    const refused = await resolve({
      before: replacement,
      live,
      pending: replacement,
      applyRules: rulesOf({ create: ["note"] }),
      definitions: several,
    }).catch((error: unknown) => error);
    expect(pathsOf(refused)).toEqual(["lead.note"]);
  });

  it("refuses a replacement that removes a value the live instance's update rule keeps, though the new one holds the same", async () => {
    // The live instance and its value go: removing a value the update rule keeps is refused, as
    // the save keeps such an instance, whatever the new instance holds at the same path.
    for (const note of [null, "live"]) {
      const replacement = {
        lead: { id: "second", _componentType: "gem", words: "new", note },
      };
      const refused = await resolve({
        before: replacement,
        live,
        pending: replacement,
        callerSupplied: replacement,
        applyRules: rulesOf({ update: ["note"] }),
        definitions: several,
      }).catch((error: unknown) => error);
      expect(pathsOf(refused), String(note)).toEqual(["lead.note"]);
    }
  });

  it("judges an edit of the live instance by path: a kept value left as it is changes nothing, and one changed is refused", async () => {
    const edit = {
      lead: {
        id: LIVE_ID,
        _componentType: "gem",
        words: "edited",
        note: "live",
      },
    };
    await expect(
      resolve({
        before: edit,
        live,
        pending: edit,
        applyRules: rulesOf({ update: ["note"] }),
        definitions: several,
      })
    ).resolves.toEqual(edit);
    const changed = { lead: { ...edit.lead, note: "other" } };
    const refused = await resolve({
      before: changed,
      live,
      pending: changed,
      applyRules: rulesOf({ update: ["note"] }),
      definitions: several,
    }).catch((error: unknown) => error);
    expect(pathsOf(refused)).toEqual(["lead.note"]);
  });

  it("judges a field of one field group by path, whatever id its instance comes with", async () => {
    // Such a field's one instance is updated in place under any id, so it is no replacement.
    const one: ShapeDefinitions = byType({
      oneOfSeveral: () => false,
      holdsGroups: (owner, path) =>
        owner === undefined && path.join(".") === "lead",
    });
    const sent = {
      lead: { id: "second", _componentType: "gem", words: "new", note: null },
    };
    const refused = await resolve({
      before: sent,
      live,
      pending: sent,
      applyRules: rulesOf({ create: ["note"] }),
      definitions: one,
    }).catch((error: unknown) => error);
    expect(pathsOf(refused)).toEqual(["lead.note"]);
  });
});

describe("keepDeniedAtStored, a field's one instance replaced by another", () => {
  // The rules deny `seal` on a new instance (one live does not hold), as a create rule does.
  const denySealOnNew = (document: Record<string, unknown>): Promise<void> => {
    const lead = document.lead as Record<string, unknown> | undefined;
    if (lead !== undefined && lead.id !== "first") delete lead.seal;
    return Promise.resolve();
  };
  const stored = {
    lead: { id: "first", _componentType: "gem", words: "old", seal: "s" },
  };
  const update = {
    lead: { id: "second", _componentType: "gem", words: "new", seal: "x" },
  };
  const several = severalAt([undefined, "lead"]);

  it("keeps the new instance as the field-group save writes it: a denied value left out, none of the stored one's", async () => {
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update,
      stored,
      applyRules: denySealOnNew,
      replacedAsNew: several,
    });
    expect(kept).toEqual({
      lead: { id: "second", _componentType: "gem", words: "new" },
    });
  });

  it("pairs it with the stored one by path where it is not asked to", async () => {
    // A judgement of a write that keeps a denied value at the row's, as an inline container's is.
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update,
      stored,
      applyRules: denySealOnNew,
    });
    expect(kept).toEqual({
      lead: { id: "second", _componentType: "gem", words: "new", seal: "s" },
    });
  });

  it("keeps an edit of the stored instance paired with it, a denied value kept at the row's", async () => {
    const denySeal = (document: Record<string, unknown>): Promise<void> => {
      const lead = document.lead as Record<string, unknown> | undefined;
      if (lead !== undefined) delete lead.seal;
      return Promise.resolve();
    };
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: { lead: { ...update.lead, id: "first" } },
      stored,
      applyRules: denySeal,
      replacedAsNew: several,
    });
    expect(kept).toEqual({
      lead: { id: "first", _componentType: "gem", words: "new", seal: "s" },
    });
  });
});

describe("keepDeniedAtStored, the live instance held back in place of another held one", () => {
  it("keeps the live instance at live's values, though the held change it is laid over holds another", async () => {
    // A held change put another kind in the field's place; this save holds the live instance back,
    // by its id, with a value its writer may not change: kept at live's, as a save of it keeps it.
    const denyGuard = (document: Record<string, unknown>): Promise<void> => {
      const lead = document.lead as Record<string, unknown> | undefined;
      if (lead !== undefined) delete lead.guard;
      return Promise.resolve();
    };
    const live = {
      lead: { id: "first", _componentType: "gem", words: "old", guard: "v" },
    };
    const held = {
      lead: { id: "other", _componentType: "stone", words: "t" },
    };
    const several = severalAt([undefined, "lead"]);
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: {
        lead: { id: "first", _componentType: "gem", words: "back", guard: "w" },
      },
      stored: held,
      live,
      applyRules: denyGuard,
      replacedAsNew: several,
    });
    expect(kept).toEqual({
      lead: { id: "first", _componentType: "gem", words: "back", guard: "v" },
    });
  });
});

describe("keepDeniedAtStored, inside the live instance held back in place of another held one", () => {
  // `lead` offers several field groups on the document, and so does `inner` on a `gem`.
  const nested: ShapeDefinitions = byType({
    oneOfSeveral: (owner, path) =>
      (owner === undefined && path.join(".") === "lead") ||
      (owner === "gem" && path.join(".") === "inner"),
    holdsGroups: (owner, path) =>
      (owner === undefined && path.join(".") === "lead") ||
      (owner === "gem" && path.join(".") === "inner"),
  });
  const innerOf = (document: Record<string, unknown>) => {
    const lead = document.lead as Record<string, unknown> | undefined;
    const inner = lead?.inner;
    return (Array.isArray(inner) ? inner[0] : inner) as
      | Record<string, unknown>
      | undefined;
  };
  // Live reads the inner instance in a list of one; the held change holds another kind in `lead`.
  const live = {
    lead: {
      id: "first",
      _componentType: "gem",
      words: "old",
      inner: [{ id: "m0", _componentType: "chip", seal: "s0" }],
    },
  };
  const held = { lead: { id: "other", _componentType: "stone", words: "t" } };

  it("keeps a value inside it its writer may not change at live's, the inner instance sent by itself", async () => {
    const denySeal = (document: Record<string, unknown>): Promise<void> => {
      const inner = innerOf(document);
      if (inner !== undefined) delete inner.seal;
      return Promise.resolve();
    };
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: {
        lead: {
          id: "first",
          _componentType: "gem",
          words: "back",
          inner: { id: "m0", _componentType: "chip", seal: "x" },
        },
      },
      stored: held,
      live,
      applyRules: denySeal,
      replacedAsNew: nested,
    });
    expect(innerOf(kept)).toEqual({
      id: "m0",
      _componentType: "chip",
      seal: "s0",
    });
  });

  it("keeps a new instance inside it as new: nothing of live's inner instance kept in it", async () => {
    // A value the rules deny on a new inner instance (one live does not hold), as a create rule.
    const denySealOnNew = (
      document: Record<string, unknown>
    ): Promise<void> => {
      const inner = innerOf(document);
      if (inner !== undefined && inner.id !== "m0") delete inner.seal;
      return Promise.resolve();
    };
    const { kept } = await keepDeniedAtStored({
      definitions: ANY_SHAPE,
      update: {
        lead: {
          id: "first",
          _componentType: "gem",
          words: "back",
          inner: { id: "m1", _componentType: "chip", seal: "x" },
        },
      },
      stored: held,
      live,
      applyRules: denySealOnNew,
      replacedAsNew: nested,
    });
    expect(innerOf(kept)).toEqual({ id: "m1", _componentType: "chip" });
  });
});

// A list `rows` of cards and heroes, each holding one button or link in `lead`.
describe("a row of another kind than the stored one under its id", () => {
  const type = currentFieldGroupTypeKey;
  const definitions = (judgesInstances = true): ShapeDefinitions => ({
    ...byType({
      oneOfSeveral: (owner, path) => owner !== undefined && path[0] === "lead",
      holdsGroups: (owner, path) =>
        path.length === 1 &&
        path[0] === (owner === undefined ? "rows" : "lead"),
    }),
    judgesInstances,
  });

  it("is judged as created in place of the live one by a publish", async () => {
    // A card's note is not the publisher's to set; the live hero under its id holds the same one.
    await expect(
      resolvePromotedDocument({
        before: { rows: [{ id: "a", [type]: "card", note: "same" }] },
        live: { rows: [{ id: "a", [type]: "hero", note: "same" }] },
        slug: "posts",
        definitions: definitions(false),
        applyRules: document => {
          for (const row of document.rows as Record<string, unknown>[]) {
            if (row[type] === "card") delete row.note;
          }
          return Promise.resolve();
        },
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("gives the instance it holds no id of the stored row's", async () => {
    const lead = (more: Record<string, unknown>) => ({
      lead: [{ [type]: "button", ...more }],
    });
    const update = { rows: [{ [type]: "card", ...lead({ label: "x" }) }] };
    const { kept } = await keepDeniedAtStored({
      definitions: definitions(),
      replacedAsNew: definitions(),
      update,
      // Stored before rows were given ids, so the two pair by place.
      stored: { rows: [{ [type]: "hero", ...lead({ id: "b", label: "y" }) }] },
      applyRules: allow,
    });
    expect(kept).toEqual(update);
  });

  it("is named apart once, and any other document is given back as it is", () => {
    const stored = {
      rows: [
        { id: "a", [type]: "hero" },
        { id: "b", [type]: "card" },
      ],
    };
    const own = {
      rows: [
        { id: "b", [type]: "card" },
        { id: "c", [type]: "hero" },
      ],
    };
    expect(namedApart(own, stored, definitions())).toBe(own);
    const sent = { rows: [{ id: "a", [type]: "card" }, ...own.rows] };
    expect(namedApart(sent, stored, definitions(false))).toBe(sent);
    const named = namedApart(sent, stored, definitions());
    const [row] = named.rows as Record<string, unknown>[];
    expect(row.id).not.toBe("a");
    // Named already, against the same document or the one a save of it leaves.
    expect(namedApart(named, stored, definitions())).toBe(named);
    expect(namedApart(named, named, definitions())).toBe(named);
    // Sent again under the first id, it is the row the save before named.
    const again = namedApart(
      sent,
      { rows: [...stored.rows, row] },
      definitions()
    );
    expect((again.rows as Record<string, unknown>[])[0].id).toBe(row.id);
  });
});

// What names an instance's kind says nothing where no field holds field groups: the document
// itself, a plain group, a repeater's row.
describe("a type key where no field holds field groups", () => {
  const type = currentFieldGroupTypeKey;
  const definitions = byType({
    oneOfSeveral: () => false,
    holdsGroups: (_owner, path) => path.at(-1) === "rows",
  });
  const rows = (kind: string) => ({ rows: [{ id: "a", [type]: kind }] });

  it.each([
    ["the document", (level: Record<string, unknown>) => level],
    ["a group", (level: Record<string, unknown>) => ({ box: level })],
    [
      "a repeater's row",
      (level: Record<string, unknown>) => ({ lines: [{ id: "l", ...level }] }),
    ],
  ])("names a row of another kind apart all the same, in %s", (_where, at) => {
    const sent = at({ [type]: "any", ...rows("card") });
    const named = namedApart(sent, at(rows("hero")), definitions);
    expect(named).not.toBe(sent);
    expect(JSON.stringify(named)).not.toContain('"id":"a"');
  });

  it.each([
    ["sent", { [type]: "any" }, {}],
    ["stored", {}, { [type]: "any" }],
    ["sent and stored as two", { [type]: "any" }, { [type]: "other" }],
  ])(
    "keeps a hidden value of a group and of a repeater's row, %s",
    async (_what, sent, stored) => {
      const level = { id: "1", words: "w", secret: "s", ...stored };
      const live = { box: level, lines: [level] };
      const { kept } = await keepDeniedAtStored({
        definitions,
        update: {
          // A group's own `id` is a field like any other.
          box: { id: "2", words: "x", ...sent },
          lines: [{ id: "1", words: "x", ...sent }],
        },
        stored: live,
        applyRules: allow,
        unread: {
          stored: live,
          openStored: document => document,
          applyRules: document => {
            delete (document.box as Record<string, unknown>).secret;
            for (const row of document.lines as Record<string, unknown>[]) {
              delete row.secret;
            }
            return Promise.resolve();
          },
        },
      });
      expect(kept.box).toMatchObject({ words: "x", secret: "s" });
      expect(kept.lines).toMatchObject([{ words: "x", secret: "s" }]);
    }
  );
});

describe("the id a row of another kind is given", () => {
  const type = currentFieldGroupTypeKey;
  const definitions = byType({
    oneOfSeveral: () => false,
    holdsGroups: (_owner, path) => path.at(-1) === "rows",
  });
  const card = { rows: [{ id: "a", [type]: "card" }] };
  /** Heroes stored under "a" and under each of the first `taken` ids a card sent as "a" is given. */
  const heroes = (taken: number) => {
    const ids = ["a"];
    while (ids.length <= taken) {
      ids.push(idForKind(ids[ids.length - 1], "card"));
    }
    return { ids, rows: ids.map(id => ({ id, [type]: "hero" })) };
  };

  it("is one no row of another kind is stored under", () => {
    const { ids, rows } = heroes(2);
    const named = namedApart(card, { rows }, definitions);
    const [{ id }] = named.rows as { id: string }[];
    expect(ids).not.toContain(id);
    expect(id).toBe(idForKind(ids[2], "card"));
    // The same for every save that sends it.
    expect(namedApart(card, { rows }, definitions)).toEqual(named);
  });

  it("is none another row of the list is sent under, and the same for one sent again", () => {
    const own = idForKind("a", "card");
    const hero = { id: "a", [type]: "hero" };
    const kept = { id: own, [type]: "card", words: "kept" };
    const both = { rows: [...card.rows, kept] };
    const named = namedApart(both, { rows: [hero, kept] }, definitions);
    const [added, same] = named.rows as Record<string, unknown>[];
    expect(same).toBe(kept);
    expect(added.id).toBe(idForKind(own, "card"));
    // Whichever of the two is sent first.
    const turned = namedApart(
      { rows: [...both.rows].reverse() },
      { rows: [hero, kept] },
      definitions
    );
    expect(turned.rows).toEqual([kept, added]);
    // Sent again as before, each is the row the save before stored it as.
    const stored = { rows: [hero, added, kept] };
    expect(namedApart(both, stored, definitions)).toEqual(named);
    // Two sent under one id stay two under one, for the write to refuse or to tell apart.
    const twice = { rows: [...card.rows, ...card.rows] };
    const ids = (
      namedApart(twice, { rows: [hero] }, definitions).rows as Record<
        string,
        unknown
      >[]
    ).map(row => row.id);
    expect(ids).toEqual([own, own]);
  });

  it("is one of its own for each row sent under another id, in whichever order they are sent", () => {
    const next = idForKind("a", "card");
    const stored = {
      rows: ["a", next].map(id => ({ id, [type]: "hero" })),
    };
    const sent = ["a", next].map(id => ({ id, [type]: "card", words: id }));
    const byWords = (document: Record<string, unknown>) =>
      Object.fromEntries(
        (document.rows as Record<string, string>[]).map(row => [
          row.words,
          row.id,
        ])
      );
    const named = namedApart({ rows: sent }, stored, definitions);
    const ids = byWords(named);
    expect(new Set([...Object.values(ids), "a", next]).size).toBe(4);
    const turned = namedApart(
      { rows: [...sent].reverse() },
      stored,
      definitions
    );
    expect(byWords(turned)).toEqual(ids);
    // Sent again as before, over what that save stored.
    const after = {
      rows: [...stored.rows, ...(named.rows as Record<string, unknown>[])],
    };
    expect(byWords(namedApart({ rows: sent }, after, definitions))).toEqual(
      ids
    );
  });

  it("is refused, naming the row, where each it could be given is another row's", () => {
    expect(() =>
      namedApart(card, { rows: heroes(20).rows }, definitions)
    ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));
    // Another row it is sent beside counts as one stored.
    const beside = heroes(20)
      .rows.slice(1)
      .map(row => ({ ...row, [type]: "card" }));
    expect(() =>
      namedApart(
        { rows: [...card.rows, ...beside] },
        { rows: heroes(0).rows },
        definitions
      )
    ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));
    // One sent under an id of its own keeps it, whatever the ids derived from it name.
    const free = { rows: heroes(20).rows.slice(1) };
    expect(namedApart(card, free, definitions)).toBe(card);
  });
});
