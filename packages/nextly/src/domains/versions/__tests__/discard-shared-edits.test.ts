/**
 * The shared part's draft a discard rewrites goes only once nothing is left in it: a value a
 * publish never compares (a password), or text left in a structure it holds, keeps it.
 */
import { describe, expect, it } from "vitest";

import {
  sharedStructureShape,
  type StructuredField,
} from "../../i18n/shared-structure";
import {
  discardSharedEdits,
  holdsNothingUncompared,
  keepingLeftOverOf,
} from "../discard-shared-edits";

describe("holdsNothingUncompared", () => {
  const LINES = {
    kind: "repeater" as const,
    texts: ["caption"],
    inner: {},
  };
  const input = {
    fields: [
      { name: "sharedFlag", type: "text" },
      { name: "pin", type: "password" },
      { name: "lines", type: "repeater" },
    ],
    refs: [{ name: "lines", sharedStructure: LINES }],
    entity: {},
    comparison: {
      shared: ["sharedFlag", "pin", "lines"],
      live: {
        sharedFlag: "live",
        pin: "hash-1",
        lines: [{ id: "r1", caption: "line en", tone: "calm" }],
      },
    },
  };

  it("holds nothing where every value left is compared or as live", () => {
    expect(
      holdsNothingUncompared(
        {
          sharedFlag: "differs, but a publish compares it",
          pin: "hash-1",
          lines: [{ id: "r1", tone: "calm" }],
        },
        input
      )
    ).toBe(true);
  });

  // Broken by judging only the fields a publish compares: a password change waiting in the draft
  // would be removed with it.
  it("holds a password that differs from live", () => {
    expect(
      holdsNothingUncompared(
        { sharedFlag: "live", pin: "hash-2", lines: [{ id: "r1" }] },
        input
      )
    ).toBe(false);
  });

  // Broken by judging a structure by its structure alone: text left in it would go with the draft.
  it("holds text left in a structure", () => {
    expect(
      holdsNothingUncompared(
        {
          sharedFlag: "live",
          pin: "hash-1",
          lines: [{ id: "r1", caption: "left over", tone: "calm" }],
        },
        input
      )
    ).toBe(false);
  });

  // Broken by judging without the record: a field named `status` is the lifecycle's only where
  // there is Draft/Published; elsewhere it is a shared value a publish compares.
  it("compares a field named status only where it is not the lifecycle's", () => {
    const withStatus = {
      ...input,
      fields: [...input.fields, { name: "status", type: "text" }],
      comparison: {
        shared: [...input.comparison.shared, "status"],
        live: { ...input.comparison.live, status: "open" },
      },
    };
    const draft = {
      sharedFlag: "live",
      pin: "hash-1",
      lines: [{ id: "r1" }],
      status: "closed",
    };
    expect(holdsNothingUncompared(draft, { ...withStatus, entity: {} })).toBe(
      true
    );
    expect(
      holdsNothingUncompared(draft, { ...withStatus, entity: { status: true } })
    ).toBe(false);
  });
});

describe("discardSharedEdits", () => {
  // Broken by judging a value put back on no document, which passes it unjudged.
  it("refuses a discard kept by part where no language is configured", async () => {
    await expect(
      discardSharedEdits({} as never, {} as never, {
        ref: { scopeKind: "collection", scopeSlug: "pages", entryId: "1" },
        locale: "fr",
        pending: { sharedFlag: "held" },
        own: undefined,
        comparison: {
          live: { sharedFlag: "live" },
          shared: ["sharedFlag"],
          views: new Map(),
          byHand: new Set(),
        },
        languageLive: { sharedFlag: "live" },
        fields: [{ name: "sharedFlag", type: "text" }],
        refs: [],
        entity: {},
        createdBy: null,
        rulesIn: () => () => Promise.resolve(),
        byPart: {
          sharedRow: {} as never,
          keys: {
            language: new Set(),
            shared: new Set(["sharedFlag"]),
            structured: new Map(),
          },
          languages: [],
          removeSharedDraft: () => Promise.resolve(),
        },
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("keepingLeftOverOf", () => {
  // A field offering two field groups, held in a group. An earlier release left its instance's
  // text (`heading`) in the shared part; the shared edit the discard puts back is its `size`.
  const lead = {
    name: "lead",
    type: "component",
    components: ["hero", "quote"],
  };
  const at = { name: "at", type: "group", fields: [lead] } as StructuredField;
  const shape = sharedStructureShape(at, slug =>
    slug === "hero"
      ? [
          { name: "heading", type: "text" },
          { name: "size", type: "number" },
        ]
      : [{ name: "words", type: "text" }]
  )!;
  const refs = [{ name: "at", sharedStructure: shape }];
  const hero = { id: "i1", _componentType: "hero" };
  const sharedPart = { at: { lead: [{ ...hero, heading: "left", size: 3 }] } };
  // English waits without a text of its own there; French discards.
  const input = {
    locale: "fr",
    refs,
    byPart: {
      sharedRow: { locale: null, snapshot: sharedPart } as never,
      keys: {} as never,
      languages: [
        {
          locale: "en",
          live: {},
          own: { locale: "en", snapshot: { title: "New" } } as never,
        },
        {
          locale: "fr",
          live: {},
          own: { locale: "fr", snapshot: { title: "Nouveau" } } as never,
        },
      ],
      removeSharedDraft: () => Promise.resolve(),
    },
  };

  // Broken by writing the live structure alone: the text English still has to settle would go,
  // and with it the shared part's draft.
  it("keeps the text another language waits on, on the instance that stays", () => {
    const reset = { at: { lead: [{ ...hero, size: 2 }] } };
    const kept = keepingLeftOverOf(reset, input);
    // The one instance, whether it comes back alone or in a list of one: the same in either shape.
    const lead = (kept.at as { lead?: unknown }).lead;
    expect(Array.isArray(lead) ? lead[0] : lead).toEqual({
      ...hero,
      size: 2,
      heading: "left",
    });
    expect(
      holdsNothingUncompared(kept, {
        fields: [at],
        refs,
        entity: {},
        comparison: { shared: ["at"], live: reset },
      })
    ).toBe(false);
  });

  it("lets the text go with an instance the discard takes out", () => {
    const reset = { at: { lead: [{ id: "i2", _componentType: "quote" }] } };
    expect(keepingLeftOverOf(reset, input)).toEqual(reset);
  });

  it("leaves a change kept whole as it is", () => {
    const reset = { at: { lead: [{ ...hero, size: 2 }] } };
    expect(keepingLeftOverOf(reset, { ...input, byPart: undefined })).toBe(
      reset
    );
  });
});
