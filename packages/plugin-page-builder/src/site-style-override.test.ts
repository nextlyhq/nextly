/**
 * What a studio may store, as against what it was handed.
 *
 * `useSiteStyle` answers with the config defaults and the stored tier already
 * merged, because that is what the canvas compiles. Nothing in that value says
 * which half it came from — so an editor that saved its working set whole would
 * copy every config-supplied token into the database, and from then on the
 * site's own code could not change those values. The failure is silent, it only
 * happens on sites that supply defaults, and it is permanent once written.
 *
 * @module site-style-override.test
 */
import {
  resolveSiteTokens,
  tokenDisplayLabel,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import {
  classOverrideOf,
  resolveSiteStyle,
  tokenOverrideOf,
  tokenSaveOutcome,
  tokensAfterRefusal,
} from "./site-style";
import { checkStoredTokens } from "./site-style-record";

const ink: SiteToken = {
  name: "color.ink",
  kind: "color",
  values: { light: "#111111" },
};
const brand: SiteToken = {
  id: "color.primary",
  name: "brand.main",
  kind: "color",
  values: { light: "#3b82f6" },
};

/** What a site's own code supplies. */
const DEFAULTS: SiteTokenSet = { tokens: [ink, brand], prefix: "--site-" };

/** The merged set a studio is actually handed. */
function merged(stored?: SiteTokenSet): SiteTokenSet {
  return resolveSiteStyle(
    { tokens: DEFAULTS },
    stored === undefined ? undefined : { tokens: stored }
  ).tokens as SiteTokenSet;
}

describe("only what differs from the site's own defaults is stored", () => {
  it("stores NOTHING when the author has changed nothing", () => {
    // The case that matters most, and the one a naive save gets wrong: opening
    // the studio and editing one unrelated thing must not persist the config.
    expect(tokenOverrideOf(DEFAULTS, merged()).tokens).toEqual([]);
  });

  it("stores only the token the author actually changed", () => {
    const edited = merged().tokens.map(token =>
      token.name === "color.ink"
        ? { ...token, values: { light: "#ff0000" } }
        : token
    );
    const override = tokenOverrideOf(DEFAULTS, { tokens: edited });
    expect(override.tokens.map(t => t.name)).toEqual(["color.ink"]);
    expect(override.tokens[0]?.values.light).toBe("#ff0000");
  });

  it("stores a token that differs ONLY in the extension fields it preserves", () => {
    /*
     * `unreadExtension` holds what a newer build of this system wrote under its
     * own extension key and this one cannot read. It is kept for exactly one
     * reason — that an export written here still carries it — and a comparison
     * blind to it would call this token identical to the default, drop it from
     * the payload, and lose the data on an edit made about a different token.
     *
     * Population first: this really is the only difference, so a pass cannot
     * come from some other field having changed too.
     */
    const edited = merged().tokens.map(token =>
      token.name === "color.ink"
        ? { ...token, unreadExtension: { future: "keep-me" } }
        : token
    );
    const changed = edited.find(token => token.name === "color.ink");
    expect({ ...changed, unreadExtension: undefined }).toEqual({
      ...ink,
      unreadExtension: undefined,
    });

    const override = tokenOverrideOf(DEFAULTS, { tokens: edited });
    expect(override.tokens.map(t => t.name)).toEqual(["color.ink"]);
    expect(override.tokens[0]?.unreadExtension).toEqual({ future: "keep-me" });
  });

  it("stores a default the author only gave a plain label", () => {
    // A label is the one field an author changes on a code-supplied variable
    // without touching its value. Compared away, the relabel is filtered out
    // of the payload and the save reports success while storing nothing.
    const relabelled = { ...ink, label: "Ink" };
    const override = tokenOverrideOf(DEFAULTS, {
      ...DEFAULTS,
      tokens: [relabelled, brand],
    });
    expect(override.tokens).toEqual([relabelled]);
  });

  it("stores a token the config never supplied", () => {
    const edited = [
      ...merged().tokens,
      {
        name: "color.new",
        kind: "color",
        values: { light: "#00ff00" },
      } as SiteToken,
    ];
    expect(
      tokenOverrideOf(DEFAULTS, { tokens: edited }).tokens.map(t => t.name)
    ).toEqual(["color.new"]);
  });

  it("matches by IDENTITY, so a renamed default is an override and not a new token", () => {
    // `brand.main` carries id `color.primary`. Renaming it must be recognised
    // as an override of that default rather than stored beside it, which would
    // leave the default in the merged list forever.
    const edited = merged().tokens.map(token =>
      token.name === "brand.main" ? { ...token, name: "brand.hero" } : token
    );
    const override = tokenOverrideOf(DEFAULTS, { tokens: edited });
    expect(override.tokens.length).toBe(1);
    expect(override.tokens[0]?.id).toBe("color.primary");
    expect(override.tokens[0]?.name).toBe("brand.hero");
  });

  it("survives a round trip through the merge", () => {
    // The property that makes the whole scheme sound: storing the override and
    // merging it back must reproduce what the author was looking at.
    const edited = merged().tokens.map(token =>
      token.name === "color.ink"
        ? { ...token, values: { light: "#ff0000" } }
        : token
    );
    const stored = tokenOverrideOf(DEFAULTS, { tokens: edited });
    expect(merged(stored).tokens).toEqual(edited);
  });

  it("does not store a prefix or dark mode the config already states", () => {
    const override = tokenOverrideOf(DEFAULTS, {
      tokens: merged().tokens,
      prefix: "--site-",
    });
    expect(override.prefix).toBeUndefined();
  });

  it("DOES store a prefix the author changed", () => {
    const override = tokenOverrideOf(DEFAULTS, {
      tokens: merged().tokens,
      prefix: "--brand-",
    });
    expect(override.prefix).toBe("--brand-");
  });

  it("compares field by field, not by serialising", () => {
    // A token that round-tripped through storage can carry its keys in another
    // order. Comparing serialised forms would call it changed, and every edit
    // anywhere would then store every config token — the exact failure this
    // exists to prevent.
    const reordered = merged().tokens.map(token => ({
      values: token.values,
      kind: token.kind,
      name: token.name,
      ...(token.id === undefined ? {} : { id: token.id }),
    })) as SiteToken[];
    expect(tokenOverrideOf(DEFAULTS, { tokens: reordered }).tokens).toEqual([]);
  });

  it("stores everything when the site supplies no defaults at all", () => {
    // The control: without it, a function that always returned an empty list
    // would satisfy the first test perfectly.
    const edited = { tokens: [ink, brand] };
    expect(tokenOverrideOf(undefined, edited).tokens.length).toBe(2);
  });
});

describe("what a refused save leaves on screen", () => {
  const a: SiteTokenSet = { tokens: [ink] };
  const b: SiteTokenSet = { tokens: [brand] };
  const stored: SiteTokenSet = { tokens: [] };

  it("rolls back when the refused edit is still what is on screen", () => {
    expect(tokensAfterRefusal(a, a, stored)).toBe(stored);
  });

  it("does NOT roll back over a newer edit", () => {
    // Saves serialise but their answers need not arrive in order. Rolling back
    // unconditionally discards the newer edit — and if the newer save then
    // succeeds, the panel shows the older set while storage holds the newer,
    // with nothing left to reconcile them.
    expect(tokensAfterRefusal(b, a, stored)).toBe(b);
  });

  it("falls back to what was STORED, not to what was on screen before", () => {
    // After an earlier refusal, the previous on-screen value is itself one the
    // site never accepted, so restoring it would show the author something no
    // storage anywhere agrees with.
    expect(tokensAfterRefusal(a, a, stored)).toBe(stored);
    expect(tokensAfterRefusal(a, a, null)).toBeNull();
  });

  it("defers to the read when this session has stored nothing", () => {
    // `null` means no local shadow, so the query's own answer is the truth.
    expect(tokensAfterRefusal(a, a, null)).toBeNull();
  });
});

describe("vendor extensions are not lost by a save about something else", () => {
  it("treats a token differing ONLY in extensions as changed", () => {
    // DTCG requires a tool to preserve extension data it does not understand.
    // Left out of the comparison, a stored override differing only in
    // extensions reads as identical to the config default — so the next edit
    // anywhere in the table filters it out of the payload and the vendor data
    // is gone, from a save the author made about a different token.
    const base: SiteToken = {
      name: "color.ink",
      kind: "color",
      values: { light: "#111111" },
    };
    const withExtensions: SiteToken = {
      ...base,
      extensions: { "com.figma": { variableId: "VariableID:1:2" } },
    };
    const override = tokenOverrideOf(
      { tokens: [base] },
      { tokens: [withExtensions] }
    );
    expect(override.tokens).toEqual([withExtensions]);
  });

  it("still treats identical extensions as unchanged, whatever the key order", () => {
    // The control, and the reason the comparison is structural rather than
    // serialised: a token that round-tripped through storage can carry its
    // extension keys in another order, and calling that changed would store
    // every config token on every edit.
    const extensions = { a: { x: 1, y: [1, 2] }, b: "s" };
    const reordered = { b: "s", a: { y: [1, 2], x: 1 } };
    const one: SiteToken = {
      name: "color.ink",
      kind: "color",
      values: { light: "#111111" },
      extensions,
    };
    const two: SiteToken = { ...one, extensions: reordered };
    expect(
      tokenOverrideOf({ tokens: [one] }, { tokens: [two] }).tokens
    ).toEqual([]);
  });

  it("tells an array from a record, and a length from a length", () => {
    // Order matters in an array and not in a record, which is the whole reason
    // they are decided apart — an equality applying one rule to both would be
    // wrong in one direction or the other.
    const of = (extensions: Record<string, unknown>): SiteToken => ({
      name: "color.ink",
      kind: "color",
      values: { light: "#111111" },
      extensions,
    });
    const differ = (a: Record<string, unknown>, b: Record<string, unknown>) =>
      tokenOverrideOf({ tokens: [of(a)] }, { tokens: [of(b)] }).tokens.length;

    expect(differ({ v: [1, 2] }, { v: [2, 1] })).toBe(1);
    expect(differ({ v: [1, 2] }, { v: [1, 2, 3] })).toBe(1);
    expect(differ({ v: [1, 2] }, { v: { 0: 1, 1: 2 } })).toBe(1);
    expect(differ({ v: 1 }, { v: "1" })).toBe(1);
    expect(differ({ v: null }, { v: {} })).toBe(1);
    expect(differ({ v: { a: 1 } }, { v: { a: 1, b: 2 } })).toBe(1);
    // And the same content, however it is spelled, is still the same.
    expect(differ({ v: [1, { a: 2 }] }, { v: [1, { a: 2 }] })).toBe(0);
  });

  it("sees a difference nested inside the extension data", () => {
    const one: SiteToken = {
      name: "color.ink",
      kind: "color",
      values: { light: "#111111" },
      extensions: { a: { deep: [1, 2, 3] } },
    };
    const two: SiteToken = { ...one, extensions: { a: { deep: [1, 2, 4] } } };
    expect(
      tokenOverrideOf({ tokens: [one] }, { tokens: [two] }).tokens
    ).toEqual([two]);
  });
});

describe("what a save's answer means", () => {
  const a: SiteTokenSet = { tokens: [ink] };
  const b: SiteTokenSet = { tokens: [brand] };
  const stored: SiteTokenSet = { tokens: [] };

  it("clears the message when the edit it answered is still on screen", () => {
    expect(tokenSaveOutcome(true, {}, a, a, stored)).toEqual({ issue: null });
  });

  it("says NOTHING about a success for a superseded edit", () => {
    // Leaving both fields alone is a third answer beside set and clear.
    expect(tokenSaveOutcome(true, {}, a, b, stored)).toEqual({});
  });

  it("rolls back and speaks when a refusal is still current", () => {
    const out = tokenSaveOutcome(false, { tokens: "no" }, a, a, stored);
    expect(out.tokens).toBe(stored);
    expect(out.issue).toBe("no");
  });

  it("neither rolls back NOR speaks for a superseded refusal", () => {
    // The sequence that made the studio announce a set it had saved as
    // unsaved: an invalid edit, a correcting edit, then the first refusal.
    expect(tokenSaveOutcome(false, { tokens: "no" }, a, b, stored)).toEqual({});
  });

  it("falls back to its own words when the validator named none", () => {
    expect(tokenSaveOutcome(false, {}, a, a, stored).issue).toBe(
      "That change was not saved."
    );
  });
});

describe("the engine's own defaults are editable without being stored wholesale", () => {
  /*
   * `resolveSiteTokens` layers `color.primary`, `color.text`, `space.4` and the
   * rest under whatever a site states, and the renderer compiles with it — so a
   * page on a site that states no tokens is still USING them. A studio showing
   * only the stated tier reports every category empty while the picker beside
   * it offers those very tokens, and they can then be neither seen nor
   * overridden.
   */
  const baseline = resolveSiteTokens(undefined);

  it("has something to show on a site that states no tokens of its own", () => {
    expect(baseline.tokens.length).toBeGreaterThan(0);
    expect(baseline.tokens.map(t => t.name)).toContain("color.primary");
  });

  it("stores NOTHING when the author has changed no default", () => {
    // Deriving the override against the config alone would write every engine
    // default into the database on the first edit — the merged-set fault, one
    // tier further down.
    expect(tokenOverrideOf(baseline, baseline).tokens).toEqual([]);
  });

  it("stores only the default the author actually changed", () => {
    const edited = {
      tokens: baseline.tokens.map(token =>
        token.name === "color.primary"
          ? { ...token, values: { light: "#ff0000" } }
          : token
      ),
    };
    const override = tokenOverrideOf(baseline, edited);
    expect(override.tokens.map(t => t.name)).toEqual(["color.primary"]);
    expect(override.tokens[0]?.values.light).toBe("#ff0000");
  });

  it("survives the round trip the renderer actually performs", () => {
    // The property that makes it sound: store the override, resolve it back
    // the way the canvas does, and the author sees what they left.
    const edited = {
      tokens: baseline.tokens.map(token =>
        token.name === "color.text"
          ? { ...token, values: { light: "#0a0a0a" } }
          : token
      ),
    };
    const stored = tokenOverrideOf(baseline, edited);
    const resolved = resolveSiteTokens(stored);
    expect(
      resolved.tokens.find(t => t.name === "color.text")?.values.light
    ).toBe("#0a0a0a");
    // And nothing else moved.
    expect(
      resolved.tokens.find(t => t.name === "color.primary")?.values.light
    ).toBe(baseline.tokens.find(t => t.name === "color.primary")?.values.light);
  });

  it("keeps what a built-in spacing value is for, changed and nothing else", () => {
    const purposeOf = (set: SiteTokenSet | undefined) =>
      set?.tokens.find(token => token.name === "space.card")?.purpose;
    // CONTROL: the built-in says nothing of its own, so what is read back
    // below is the author's choice.
    expect(baseline.tokens.map(token => token.name)).toContain("space.card");
    expect(purposeOf(baseline)).toBeUndefined();

    const edited: SiteTokenSet = {
      tokens: baseline.tokens.map(token =>
        token.name === "space.card" ? { ...token, purpose: "gap" } : token
      ),
    };
    const override = tokenOverrideOf(baseline, edited);
    expect(override.tokens.map(token => token.name)).toEqual(["space.card"]);

    // Through the save's own check and back, as the editor reads it next time.
    const checked = checkStoredTokens(override);
    expect(checked.issues).toEqual([]);
    expect(purposeOf(checked.value)).toBe("gap");
    expect(purposeOf(resolveSiteTokens(checked.value))).toBe("gap");
  });
});

describe("classOverrideOf", () => {
  const configured = {
    id: "c-card",
    slug: "card",
    orderIndex: 0,
    styles: { base: { base: { color: "#111111" } } },
  };

  it("drops an untouched copy of a configured class", () => {
    expect(classOverrideOf([configured], [configured])).toEqual([]);
  });

  it("keeps an override that only names the class, or only locks it", () => {
    // The name and the lock are what an author changes on a shared style the
    // site's code supplies; a comparison blind to them would drop the
    // override and lose the change on save.
    const named = { ...configured, label: "Card" };
    const locked = { ...configured, locked: true as const };
    expect(classOverrideOf([configured], [named])).toEqual([named]);
    expect(classOverrideOf([configured], [locked])).toEqual([locked]);
  });

  it("keeps an override that only records the sizes a fluid size was made from", () => {
    // A configured text style whose size already is the clamp "Fluid…" makes:
    // the sizes are the whole edit, and without them the size can't follow
    // a change of the site's fluid range.
    const text = {
      ...configured,
      role: "text" as const,
      styles: {
        base: { base: { fontSize: "clamp(1rem, 0.6087rem + 1.7391vw, 2rem)" } },
      },
    };
    const sized = { ...text, fluidSizes: { base: { small: 16, large: 32 } } };
    expect(classOverrideOf([text], [sized])).toEqual([sized]);
    // The same sizes in another key order are no change.
    const reordered = {
      ...sized,
      fluidSizes: { base: { large: 32, small: 16 } },
    };
    expect(classOverrideOf([sized], [reordered])).toEqual([]);
  });
});

describe("a gap variable a site stored under the name the code gave it before", () => {
  it("shows the name of now, and saves back unrefused with its keys unchanged", () => {
    // A site that gave the default gap its own value stored the whole token,
    // the name it had then with it.
    const stored: SiteTokenSet = {
      tokens: [
        {
          name: "space.stack",
          kind: "dimension",
          label: "Space between blocks",
          values: { light: "2rem" },
        },
      ],
    };
    const read = resolveSiteTokens(stored);
    const stack = read.tokens.find(token => token.name === "space.stack");
    expect(stack && tokenDisplayLabel(stack)).toBe("Default gap");
    // What the editor saves back from that read: the same name, kind and
    // value, the former name gone, and the save not refused.
    const saved = tokenOverrideOf(undefined, read).tokens.find(
      token => token.name === "space.stack"
    );
    expect(saved).toEqual({
      name: "space.stack",
      kind: "dimension",
      values: { light: "2rem" },
    });
    expect(checkStoredTokens({ tokens: [saved] }).issues).toEqual([]);
  });
});
