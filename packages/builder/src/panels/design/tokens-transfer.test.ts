/**
 * The token round trip, driven the way the studio drives it.
 *
 * `dtcgToTokens` and `tokensToDtcg` are the engine's and are tested there. What
 * is only true HERE is the policy around them: that an import MERGES rather
 * than replacing, that it merges on identity rather than on name, that a file
 * this site can only partly use imports partly and names the rest, and that
 * what is exported is the same text a visitor's stylesheet contains.
 *
 * Every assertion runs the real engine functions, so a change to what the
 * format can carry shows up here rather than in a fixture that agrees with an
 * old belief.
 *
 * @module tokens-transfer.test
 */
import {
  compileSiteSheet,
  dtcgToTokens,
  emitTokenBlocks,
  resolveSiteTokens,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import {
  applyImport,
  colorsWithoutAGroup,
  exportDtcg,
  exportDtcgWithTheme,
  exportForFigma,
  importDtcg,
  planImport,
  variableCss,
} from "./tokens-transfer";
import { isWidth } from "./widths";

/** A site whose second token is RENAMED, so identity and name differ. */
const SITE: SiteTokenSet = {
  tokens: [
    { name: "color.ink", kind: "color", values: { light: "#111111" } },
    {
      id: "color.primary",
      name: "brand.main",
      kind: "color",
      values: { light: "#3b82f6" },
    },
    { name: "space.4", kind: "dimension", values: { light: "1rem" } },
  ],
};

/** The document this site would hand another tool. */
const exported = (set: SiteTokenSet): string => exportDtcg(set).text;

describe("what comes out", () => {
  it("round-trips a site's own tokens without losing identity", () => {
    // The property the whole pair exists for. A renamed token carries an
    // identity distinct from its label, and a format with nowhere to put it
    // would return it as a NEW token — colliding with the one it came from.
    const back = importDtcg(exported(SITE), { tokens: [] });
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    const brand = back.tokens.tokens.find(t => t.name === "brand.main");
    expect(brand?.id).toBe("color.primary");
    expect(brand?.values.light).toBe("#3b82f6");
  });

  it("copies the DECLARATIONS a visitor's stylesheet holds", () => {
    // Asserted against the emitter rather than by repeating the same call:
    // two identical calls compared to each other agree by construction,
    // whatever either is passed, so a wrong argument would break neither
    // side. `emitTokenBlocks` is the function that decides what a token
    // declaration IS, and the site sheet is reached by a different route.
    const { css } = variableCss(SITE);
    const declared = emitTokenBlocks(SITE, ":root").css;
    expect(declared).not.toBe("");
    for (const property of [
      "--site-color-ink",
      "--site-color-primary",
      "--site-space-4",
    ]) {
      expect(declared, "the emitter writes it").toContain(property);
      expect(css, "and the copy carries it").toContain(property);
    }
  });

  it("offers a name and a type for each file", () => {
    // Part of the file rather than chrome: a download called "download" is one
    // the author has to rename before anything else will read it.
    expect(exportDtcg(SITE).filename).toBe("tokens.json");
    expect(exportDtcg(SITE).mime).toBe("application/json");
  });

  it("pretty-prints, so a diff is readable", () => {
    expect(exported(SITE)).toContain("\n  ");
  });
});

describe("what goes in", () => {
  it("MERGES: a token the file never mentions survives", () => {
    // Replacing would delete tokens blocks across the site still reference,
    // with the page rendering and no error anywhere.
    const file = exported({
      tokens: [{ name: "color.new", kind: "color", values: { light: "#0f0" } }],
    });
    const result = importDtcg(file, SITE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tokens.tokens.map(t => t.name)).toEqual([
      "color.ink",
      "brand.main",
      "space.4",
      "color.new",
    ]);
  });

  it("merges on IDENTITY, not on the label", () => {
    // The separating case, and it needs the labels to DIFFER: a file whose
    // token carries the same identity under a NEW label — a rename made in the
    // design tool. Keyed on the name that finds no match and arrives as a
    // second entry beside the one it came from, and the two then collide on
    // the single custom property they both compose.
    //
    // Measured: with the labels equal, keying on either field passes, so a
    // fixture where they match cannot tell the two implementations apart.
    const file = exported({
      tokens: [
        {
          id: "color.primary",
          name: "brand.hero",
          kind: "color",
          values: { light: "#e11d48" },
        },
      ],
    });
    const result = importDtcg(file, SITE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Three, not four: the file replaced the entry rather than joining it.
    expect(result.tokens.tokens.length).toBe(3);
    expect(result.tokens.tokens.map(t => t.name)).toEqual([
      "color.ink",
      "brand.hero",
      "space.4",
    ]);
    expect(
      result.tokens.tokens.find(t => t.id === "color.primary")?.values.light
    ).toBe("#e11d48");
  });

  it("keeps a replaced token in its place, and appends what is new", () => {
    // An import must not reshuffle a table the author has been reading.
    const file = exported({
      tokens: [
        { name: "color.ink", kind: "color", values: { light: "#000000" } },
        { name: "color.zzz", kind: "color", values: { light: "#ffffff" } },
      ],
    });
    const result = importDtcg(file, SITE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tokens.tokens.map(t => t.name)).toEqual([
      "color.ink",
      "brand.main",
      "space.4",
      "color.zzz",
    ]);
    expect(result.tokens.tokens[0]?.values.light).toBe("#000000");
  });

  it("imports what fits and NAMES what it could not", () => {
    // The engine maps seven `$type`s and the format defines more, so a file
    // from a design tool usually holds entries this site has no kind for.
    // Refusing the file for them would mean import almost never succeeds.
    const mixed = JSON.parse(exported(SITE)) as Record<string, unknown>;
    (mixed as Record<string, unknown>)["motion"] = {
      ease: { $type: "cubicBezier", $value: [0.4, 0, 0.2, 1] },
    };
    const result = importDtcg(JSON.stringify(mixed), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.imported).toBe(3);
    expect(result.skipped.join(" ")).toContain("cubicBezier");
    expect(result.skipped.join(" ")).toContain("no token kind for");
  });

  it("counts what LANDED, and names a token the file said twice", () => {
    // Two DTCG paths carrying one identity are two entries to the format and
    // one token here, because they compose a single custom property. Only the
    // last can land. Counting the file's entries would claim an arrival that
    // did not happen — two tokens in, one out, and a report saying two.
    const twice = {
      brand: {
        one: {
          $type: "color",
          $value: "#111111",
          $extensions: {
            "com.nextlyhq.nextly": {
              css: { light: "#111111" },
              kind: "color",
              id: "color.shared",
            },
          },
        },
        two: {
          $type: "color",
          $value: "#222222",
          $extensions: {
            "com.nextlyhq.nextly": {
              css: { light: "#222222" },
              kind: "color",
              id: "color.shared",
            },
          },
        },
      },
    };
    const result = importDtcg(JSON.stringify(twice), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // One token arrived, not two.
    expect(result.tokens.tokens.length).toBe(1);
    expect(result.imported).toBe(1);
    // And the loss is named rather than left for the author to notice.
    expect(result.skipped.join(" ")).toContain("one variable in that file");
    expect(result.skipped.join(" ")).toContain("color.shared");
  });

  it("refuses a token whose NAME another token here already owns", () => {
    // The studio forbids a duplicate label outright, so admitting one would
    // import a state the editor cannot create and cannot repair — and the
    // export would then place both at one DTCG path and drop one, making the
    // round trip lossy with nothing announcing it.
    const file = exported({
      tokens: [
        {
          id: "other.id",
          name: "brand.main",
          kind: "color",
          values: { light: "#e11d48" },
        },
      ],
    });
    const result = importDtcg(file, SITE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The site is untouched, and the refusal is named.
    expect(result.tokens.tokens.map(t => t.name)).toEqual([
      "color.ink",
      "brand.main",
      "space.4",
    ]);
    expect(result.imported).toBe(0);
    expect(result.skipped.join(" ")).toContain(
      "already the name of a different variable"
    );
  });

  it("still lets a file rename a token it OWNS", () => {
    // The control. Checking the name against every token including the one
    // being replaced would refuse every rename — a file is not clashing with
    // itself.
    const file = exported({
      tokens: [
        {
          id: "color.primary",
          name: "brand.hero",
          kind: "color",
          values: { light: "#e11d48" },
        },
      ],
    });
    const result = importDtcg(file, SITE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.imported).toBe(1);
    expect(result.tokens.tokens.map(t => t.name)).toEqual([
      "color.ink",
      "brand.hero",
      "space.4",
    ]);
  });

  it("refuses a token that would COLLIDE on a custom property", () => {
    // Not visible in the names: `color.primary-dark` and `color-primary.dark`
    // read as different tokens and compose the same property, so the emitter
    // writes the first and refuses the second. Accepted here, the import looks
    // successful and its value never reaches the page — discovered only on a
    // later export.
    const site: SiteTokenSet = {
      tokens: [
        {
          name: "color.primary-dark",
          kind: "color",
          values: { light: "#111111" },
        },
      ],
    };
    const file = exported({
      tokens: [
        {
          name: "color-primary.dark",
          kind: "color",
          values: { light: "#222222" },
        },
      ],
    });
    const result = importDtcg(file, site);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.imported).toBe(0);
    expect(result.tokens.tokens.map(t => t.name)).toEqual([
      "color.primary-dark",
    ]);
    expect(result.skipped.join(" ")).toContain("both become");
    // And the engine agrees the result is clean.
    expect(emitTokenBlocks(result.tokens, ":root").issues).toEqual([]);
  });

  it("applies a COORDINATED rename whichever order the file lists it in", () => {
    // A design tool emits these whenever someone reorganises a palette. Judged
    // entry by entry against a mutating destination, the outcome depends on
    // file order — and half-applying a coordinated rename is worse than
    // refusing it, because the half that lands is a rename nobody asked for on
    // its own.
    const site: SiteTokenSet = {
      tokens: [
        {
          id: "id.a",
          name: "alpha",
          kind: "color",
          values: { light: "#111111" },
        },
        {
          id: "id.b",
          name: "beta",
          kind: "color",
          values: { light: "#222222" },
        },
      ],
    };
    const shuffle = (tokens: SiteTokenSet["tokens"]) =>
      importDtcg(exported({ tokens }), site);

    for (const order of [
      [
        {
          id: "id.a",
          name: "beta",
          kind: "color" as const,
          values: { light: "#333333" },
        },
        {
          id: "id.b",
          name: "gamma",
          kind: "color" as const,
          values: { light: "#444444" },
        },
      ],
      [
        {
          id: "id.b",
          name: "gamma",
          kind: "color" as const,
          values: { light: "#444444" },
        },
        {
          id: "id.a",
          name: "beta",
          kind: "color" as const,
          values: { light: "#333333" },
        },
      ],
    ]) {
      const result = shuffle(order);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.imported, JSON.stringify(order.map(t => t.name))).toBe(2);
      expect(result.tokens.tokens.map(t => t.name)).toEqual(["beta", "gamma"]);
    }
  });

  it("keeps a token whose only clash was with one that had to be refused", () => {
    // The dependent case. `foo.bar` must fail on its name against a token this
    // file does not touch; `foo-bar` shares a custom property only with
    // `foo.bar`, so it is importable the moment that one is gone. Judged in a
    // single pass it is discarded for a conflict that does not survive.
    const site: SiteTokenSet = {
      tokens: [{ name: "taken", kind: "color", values: { light: "#111111" } }],
    };
    const file = exported({
      tokens: [
        {
          id: "foo.bar",
          name: "taken",
          kind: "color",
          values: { light: "#222222" },
        },
        {
          id: "foo-bar",
          name: "usable",
          kind: "color",
          values: { light: "#333333" },
        },
      ],
    });
    const result = importDtcg(file, site);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.imported).toBe(1);
    expect(result.tokens.tokens.map(t => t.name)).toEqual(["taken", "usable"]);
    expect(result.skipped.join(" ")).toContain(
      "already the name of a different variable"
    );
    // And the result the engine sees is clean.
    expect(emitTokenBlocks(result.tokens, ":root").issues).toEqual([]);
  });

  it("refuses BOTH when a file contradicts only itself", () => {
    // The control for the pass above. Two incoming tokens that are one token
    // here, neither clashing with the site — there is no ground to prefer
    // either, so both are refused and both are named.
    const file = exported({
      tokens: [
        { id: "a.b", name: "one", kind: "color", values: { light: "#111111" } },
        { id: "a-b", name: "two", kind: "color", values: { light: "#222222" } },
      ],
    });
    const result = importDtcg(file, { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.imported).toBe(0);
    expect(result.skipped.join(" ")).toContain("both become");
  });

  it("names an export whose vendor data will not SURVIVE being written", () => {
    // The quiet case. `JSON.stringify` succeeds and drops things on the way —
    // a `toJSON` returning undefined, a function, a symbol — so "did it throw"
    // is not the question. What rides in `$extensions` includes this system's
    // record of a token's stable identity, and losing it makes the file
    // un-round-trippable: importing it back gives the token a new identity.
    const made = exportDtcg({
      tokens: [
        {
          name: "color.ink",
          kind: "color",
          values: { light: "#111111" },
          extensions: { vendor: { toJSON: () => undefined } } as never,
        },
      ],
    });
    // The file is still written — it is lossy, not impossible.
    expect(made.text).not.toBe("");
    expect(made.skipped.join(" ")).toContain(
      "vendor data that a file cannot hold"
    );
    expect(made.skipped.join(" ")).toContain("different identity");
  });

  it("judges every kind of value a file can and cannot hold", () => {
    // Each branch is a distinct way vendor data goes missing, and each is a
    // real shape a plugin config can produce. Walked here so the rule is
    // evidence rather than assertion.
    const holds = (vendor: unknown): boolean =>
      exportDtcg({
        tokens: [
          {
            name: "color.ink",
            kind: "color",
            values: { light: "#111111" },
            extensions: { vendor } as never,
          },
        ],
      }).skipped.length === 0;

    // A file can carry these as they stand.
    for (const good of [
      "s",
      true,
      false,
      0,
      -1.5,
      null,
      [],
      {},
      [1, "a"],
      { a: { b: [true] } },
    ]) {
      expect(holds(good), JSON.stringify(good)).toBe(true);
    }
    // And these become something else, or nothing, on the way.
    for (const bad of [
      () => 1,
      Symbol("s"),
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      { toJSON: () => 1 },
      [() => 1],
      { deep: { deeper: undefined } },
    ]) {
      expect(holds(bad), String(bad)).toBe(false);
    }
  });

  it("reports an export it could not WRITE rather than throwing", () => {
    // `extensions` carries vendor data untouched, as the format requires, and
    // a site's own config can put a value in there that JSON has no form for.
    // Thrown from a click handler, nothing downloads and nothing is said.
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;
    const made = exportDtcg({
      tokens: [
        {
          name: "color.ink",
          kind: "color",
          values: { light: "#111111" },
          extensions: { vendor: cyclic },
        },
      ],
    });
    expect(made.text).toBe("");
    // In plain words, with what would work.
    expect(made.skipped).toEqual([
      "Nothing was exported: some variables carry another tool's data that a file can't hold, such as a value that refers to itself. Remove that data from the site's config, then export again.",
    ]);
  });

  it("names a preserved extension field a file cannot hold", () => {
    /*
     * `unreadExtension` reaches the file by the same route as `extensions` —
     * spread into an object `JSON.stringify` then writes — so it fails the same
     * way, and worse in one respect: it is spread into THIS system's own block,
     * so a `toJSON` there replaces the record of the token's identity and exact
     * CSS. Importing the result gives the token a new identity and every
     * document referencing the old one stops resolving.
     *
     * Population first: the export SUCCEEDS, so this is the quiet case where
     * writing drops something rather than throwing, and the report is the only
     * thing that says so.
     */
    const made = exportDtcg({
      tokens: [
        {
          name: "color.ink",
          kind: "color",
          values: { light: "#111111" },
          unreadExtension: { future: { toJSON: () => 1 } },
        },
      ],
    });
    expect(made.text).not.toBe("");
    expect(made.skipped.join(" ")).toContain("color.ink");
  });

  it("says nothing about a preserved field a file CAN hold", () => {
    // The control: ordinary preserved data is written, so a report here would
    // fire on every file carrying anything a newer build wrote.
    const made = exportDtcg({
      tokens: [
        {
          name: "color.ink",
          kind: "color",
          values: { light: "#111111" },
          unreadExtension: { future: "keep-me" },
        },
      ],
    });
    expect(made.skipped).toEqual([]);
    expect(made.text).toContain("keep-me");
  });

  it("names an entry that is neither a token nor a group", () => {
    // The engine's walk descends into every non-`$` child, and one that is not
    // an object is neither a group to descend into nor a token to read. Part of
    // the source file is gone, so the import has to say so.
    const document = JSON.parse(exported(SITE)) as Record<string, unknown>;
    document["lost"] = 42;
    (document["nested"] as unknown) = { deeper: "also lost" };

    const result = importDtcg(JSON.stringify(document), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.imported).toBe(3);
    const said = result.skipped.join(" ");
    expect(said).toContain('"lost" is neither a token nor a group');
    expect(said).toContain('"nested.deeper" is neither a token nor a group');
  });

  it("names a group's own token, which the reader cannot yet take", () => {
    // `$root` is a TOKEN name in DTCG 2025.10, not a reserved field: a group
    // carries its own token there, so `color.$root` is a real token. The shared
    // reader skips every `$` key, so it is neither imported nor mentioned —
    // silent loss arriving through the one `$` key that is not metadata.
    const document = JSON.parse(exported(SITE)) as Record<string, unknown>;
    (document["color"] as Record<string, unknown>)["$root"] = {
      $type: "color",
      $value: "#abcdef",
    };

    const result = importDtcg(JSON.stringify(document), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.skipped.join(" ")).toContain("color.$root");
    expect(result.skipped.join(" ")).toContain("group's own token");
  });

  it("names a GROUP's metadata, which the reader keeps nothing of", () => {
    // On a token these are read and carried. On a group they are not: the
    // reader flattens a group's children and keeps nothing of the group, so a
    // group's description and vendor data are gone from the next export.
    const document = JSON.parse(exported(SITE)) as Record<string, unknown>;
    const group = document["color"] as Record<string, unknown>;
    group["$description"] = "The brand palette";
    group["$extensions"] = { "com.figma": { collection: "Brand" } };

    const result = importDtcg(JSON.stringify(document), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const said = result.skipped.join(" ");
    expect(said).toContain("color.$description");
    expect(said).toContain("color.$extensions");
    expect(said).toContain("belongs to a group");
  });

  it("says NOTHING about a token's own description and extensions", () => {
    // The control, and the distinction the check turns on: a node holding
    // `$value` is a token, and its metadata is read rather than discarded.
    // Reporting it would name a loss that did not happen, on every file this
    // system itself writes.
    const result = importDtcg(exported(SITE), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.skipped).toEqual([]);
  });

  it(
    "does not spread a wide document across the argument limit",
    /*
     * A deliberate stress case with an explicit budget. Two hundred thousand
     * entries take well under a second here and were measured at nearly seven
     * on slower hardware under a full package run — past Vitest's five-second
     * default, so the suite failed for the machine rather than for the code.
     *
     * Given time rather than shrunk: the argument limit is engine-dependent
     * (about 125,000 here), so a fixture sized to just cross it would stop
     * crossing it somewhere else and quietly test nothing.
     */
    { timeout: 60_000 },
    () => {
      // A shallow file with enough top-level entries that any step passing them
      // as function ARGUMENTS — a spread into `push`, say — exceeds the
      // engine's limit and throws.
      // Asserted as a SUCCESS rather than as "does not throw". The boundary now
      // catches a `RangeError` and answers with a refusal, so not-throwing holds
      // whether the walk works or blows up and is caught — measured: with the
      // spread restored, this file is refused and `not.toThrow()` still passes.
      // Only "the import succeeded and brought everything" separates them.
      const wide: Record<string, unknown> = {};
      for (let n = 0; n < 200_000; n += 1) {
        wide[`n${String(n)}`] = { $type: "number", $value: n };
      }
      const result = importDtcg(JSON.stringify(wide), { tokens: [] });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.imported).toBe(200_000);
      expect(result.skipped).toEqual([]);
    }
  );

  it("says nothing about a well-formed document", () => {
    // The control: a detector that named everything would satisfy the test
    // above without distinguishing anything.
    const result = importDtcg(exported(SITE), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.skipped).toEqual([]);
  });

  it("REFUSES a document nested past what the reader can walk", () => {
    // The conversion recurses, so a few thousand groups — tens of kilobytes of
    // file — exhausts the stack. A `RangeError` is not something a caller can
    // act on, and past this boundary the panel would let it escape into a
    // discarded promise: nothing shown, import silently stopped.
    /*
     * Built by STRING rather than by nesting objects, and parsed by a stub
     * rather than by `JSON.parse`.
     *
     * A depth constant makes the test depend on the runtime's stack: too few
     * levels and nothing overflows, so the import succeeds and this fails; too
     * many and `JSON.parse` overflows first, so the refusal is that the file "can't be read"
     * and this fails differently. Both are intermittent CI failures about the
     * machine rather than about the code.
     *
     * The boundary is what matters — that a conversion which throws becomes a
     * refusal — so the throw is produced directly.
     */
    const proxy = new Proxy(
      {},
      {
        ownKeys: () => {
          throw new RangeError("Maximum call stack size exceeded");
        },
      }
    );
    const parse = JSON.parse;
    JSON.parse = () => proxy;
    try {
      const result = importDtcg("{}", SITE);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toContain("nested too deeply");
    } finally {
      JSON.parse = parse;
    }
  });

  it("tells a corrupt file from the wrong file", () => {
    // Different failures with different repairs: one is truncated, the other
    // is a file that was never a token document. One message covering both
    // sends the author to look in the wrong place.
    const notJson = importDtcg("{ this is not json", SITE);
    expect(notJson.ok).toBe(false);
    if (notJson.ok) return;
    expect(notJson.error).toBe(
      "That file can't be read. Choose a variables file from Nextly, Figma or another design tool."
    );

    const notTokens = importDtcg('{"hello":"world"}', SITE);
    expect(notTokens.ok).toBe(false);
    if (notTokens.ok) return;
    expect(notTokens.error).toContain("No variables in that file");
  });

  it("changes NOTHING when it refuses", () => {
    // The property that makes a refusal safe to retry.
    const before = JSON.stringify(SITE);
    importDtcg("{ broken", SITE);
    importDtcg('{"hello":"world"}', SITE);
    expect(JSON.stringify(SITE)).toBe(before);
  });

  it("carries the engine's reasons through rather than restating them", () => {
    // The messages are written for a person and were tested where they live. A
    // second wording here would drift from them and be the one an author reads.
    //
    // Asserted against the engine's OWN output rather than against a shape:
    // `Array.isArray(skipped)` holds on every return path, so it passes whether
    // or not a reason survives — a test that cannot fail.
    //
    // EQUAL rather than contained. The import adds nothing of its own about what
    // the file held — every such line is the reader's — so a second account of
    // the reader's losses written here would show up as extra entries and fail.
    const file = JSON.parse(exported(SITE)) as Record<string, unknown>;
    file["motion"] = {
      ease: { $type: "cubicBezier", $value: [0.4, 0, 0.2, 1] },
    };
    file["lost"] = 42;
    (file["color"] as Record<string, unknown>)["$description"] = "Palette";
    const document = JSON.stringify(file);

    const mine = importDtcg(document, { tokens: [] });
    expect(mine.ok).toBe(true);
    if (!mine.ok) return;

    const theirs = dtcgToTokens(JSON.parse(document)).issues.map(
      issue => issue.message
    );
    expect(theirs.length).toBeGreaterThan(2);
    expect(mine.skipped).toEqual(theirs);
  });
});

describe("what a file can and cannot carry back out", () => {
  it("refuses a collection that LOOKS like a record", () => {
    // A `Map` has no own enumerable keys, so a walk over its values finds
    // nothing and calls it safe — and `JSON.stringify` writes it as `{}`,
    // erasing everything it held. Counting keys cannot see this; the prototype
    // can, which is what the engine's own guard reads.
    const made = exportDtcg({
      tokens: [
        {
          name: "color.ink",
          kind: "color",
          values: { light: "#111111" },
          extensions: { vendor: new Map([["lost", 1]]) } as never,
        },
      ],
    });
    expect(made.skipped.join(" ")).toContain(
      "vendor data that a file cannot hold"
    );
  });

  it("does not throw when reading vendor data throws", () => {
    // The preflight reads the same values the write does, so a throwing getter
    // reaches it one line before `JSON.stringify` — a check added to stop an
    // export throwing out of a click handler, throwing out of it first.
    const hostile = {} as Record<string, unknown>;
    Object.defineProperty(hostile, "toJSON", {
      enumerable: true,
      get: () => {
        throw new Error("no");
      },
    });
    let made: ReturnType<typeof exportDtcg> | undefined;
    expect(() => {
      made = exportDtcg({
        tokens: [
          {
            name: "color.ink",
            kind: "color",
            values: { light: "#111111" },
            extensions: { vendor: hostile } as never,
          },
        ],
      });
    }).not.toThrow();
    expect(made?.text).toBe("");
    expect(made?.skipped.join(" ")).toContain("a file can't hold");
  });

  it("hands over NOTHING when there is no CSS to copy", () => {
    // A lone newline would be copied and confirmed, telling an author their
    // variables were copied when nothing was.
    expect(variableCss({ tokens: [] })).toEqual({ css: "", skipped: [] });
  });
});

describe("metadata a token loses on the way in", () => {
  it("names a $description the reader will not keep", () => {
    // The reader keeps a string and takes nothing otherwise — no message, no
    // field. The token imports looking successful and comes back out without
    // its description.
    const document = {
      foo: { $type: "number", $value: 1, $description: 42 },
    };
    const result = importDtcg(JSON.stringify(document), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.imported).toBe(1);
    expect(result.skipped.join(" ")).toContain("foo.$description");
    expect(result.skipped.join(" ")).toContain("is not a string");
  });

  it("names $extensions that are not an object", () => {
    const document = {
      foo: { $type: "number", $value: 1, $extensions: "vendor" },
    };
    const result = importDtcg(JSON.stringify(document), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.skipped.join(" ")).toContain("foo.$extensions");
    expect(result.skipped.join(" ")).toContain("is not an object");
  });

  it("says nothing about metadata the reader DOES keep", () => {
    // The control. Reporting a well-formed description would name a loss that
    // did not happen, on every file carrying one.
    const document = {
      foo: {
        $type: "number",
        $value: 1,
        $description: "fine",
        $extensions: { "com.figma": { id: 1 } },
      },
    };
    const result = importDtcg(JSON.stringify(document), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.skipped).toEqual([]);
  });
});

describe("what the reader passes over", () => {
  it("names a token written INSIDE another token", () => {
    // `dtcgToTokens` reads an entry with a `$value` and moves to the next
    // SIBLING, so a token nested in one is never reached. It is the loss this
    // walk is least able to notice, because everything about the child looks
    // importable.
    const document = {
      parent: {
        $type: "number",
        $value: 1,
        child: { $type: "number", $value: 2 },
      },
    };
    const result = importDtcg(JSON.stringify(document), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The control: the PARENT did import, so the fixture reached the reader
    // and the child's absence is the reader's decision rather than a document
    // nothing could read.
    expect(result.tokens.tokens.map(token => token.name)).toEqual(["parent"]);
    expect(result.skipped.join(" ")).toContain("parent.child");
  });

  it("names a $type the reader cannot use, and the type it fell back to", () => {
    // The token still arrives — with the GROUP's type, not the one the file
    // states — so nothing about the import looks wrong.
    const document = {
      group: { $type: "number", foo: { $type: 42, $value: 1 } },
    };
    const result = importDtcg(JSON.stringify(document), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tokens.tokens.map(token => token.kind)).toEqual(["number"]);
    expect(result.skipped.join(" ")).toContain("group.foo.$type");
  });

  it("names a reserved field it has never heard of", () => {
    // The property the allowlist buys: a field this file does not know is
    // REPORTED rather than passed over, so the walk erring costs a line of
    // noise instead of a token lost in silence.
    const document = { foo: { $type: "number", $value: 1, $deprecated: true } };
    const result = importDtcg(JSON.stringify(document), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tokens.tokens.map(token => token.name)).toEqual(["foo"]);
    expect(result.skipped.join(" ")).toContain("foo.$deprecated");
  });
});

describe("a name is also a PATH", () => {
  it("refuses a token that would make one name a token AND a group", () => {
    const into: SiteTokenSet = {
      tokens: [{ name: "brand.main", kind: "number", values: { light: "1" } }],
    };
    const document = { brand: { $type: "number", $value: 2 } };
    const result = importDtcg(JSON.stringify(document), into);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.tokens.tokens.map(token => token.name)).toEqual([
      "brand.main",
    ]);
    expect(result.imported).toBe(0);
    expect(result.skipped.join(" ")).toContain("cannot be imported beside");

    /*
     * The harm, demonstrated rather than asserted: a table holding both cannot
     * be written back out. One of the two is dropped whichever order they are
     * placed in — the exporter says "already a token" or "exported more than
     * once" depending on which it reaches first — so the LOSS is what this
     * asserts rather than either wording.
     */
    const both = exportDtcg({
      tokens: [
        ...into.tokens,
        { name: "brand", kind: "number", values: { light: "2" } },
      ],
    });
    expect(both.skipped).toHaveLength(1);
    expect(
      dtcgToTokens(JSON.parse(both.text)).tokens.map(token => token.name)
    ).toEqual(["brand.main"]);
  });

  it("still imports a name that only SHARES a group with another", () => {
    // The control. `brand.main` and `brand.dark` pass through the same group
    // and neither IS that group, so a check reading the relation too widely
    // would refuse an ordinary file.
    const into: SiteTokenSet = {
      tokens: [{ name: "brand.main", kind: "number", values: { light: "1" } }],
    };
    const document = {
      brand: { dark: { $type: "number", $value: 2 } },
    };
    const result = importDtcg(JSON.stringify(document), into);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tokens.tokens.map(token => token.name)).toEqual([
      "brand.main",
      "brand.dark",
    ]);
    expect(result.imported).toBe(1);
  });
});

describe("the export guard covers the CONVERSION too", () => {
  it("reports vendor data that throws while being COPIED", () => {
    // A getter on the extensions record itself is read by `tokensToDtcg` when
    // it spreads them — before the preflight walks them and before
    // `JSON.stringify` sees anything.
    const extensions: Record<string, unknown> = {};
    Object.defineProperty(extensions, "com.figma", {
      enumerable: true,
      get() {
        throw new Error("unreadable");
      },
    });
    const tokens: SiteTokenSet = {
      tokens: [
        { name: "foo", kind: "number", values: { light: "1" }, extensions },
      ],
    };

    const result = exportDtcg(tokens);
    expect(result.text).toBe("");
    expect(result.skipped.join(" ")).toContain("a file can't hold");
  });
});

describe("a refusal can create the next clash", () => {
  it("settles a cascade of THREE coordinated renames", () => {
    /*
     * The separating case for one round versus many. `id.a` is refused because
     * an untouched token already holds `taken`; that refusal reverts `id.a` to
     * `alpha`, which forces `id.c` out; and THAT refusal restores the stored
     * `gamma` beside the still-accepted `id.d`. Nothing in a single round looks
     * at the table the second refusal produced.
     */
    const into: SiteTokenSet = {
      tokens: [
        { id: "id.a", name: "alpha", kind: "number", values: { light: "1" } },
        { id: "id.c", name: "gamma", kind: "number", values: { light: "2" } },
        { name: "taken", kind: "number", values: { light: "3" } },
      ],
    };
    const carrying = (id: string, value: number) => ({
      $type: "number",
      $value: value,
      $extensions: { "com.nextlyhq.nextly": { id } },
    });
    const document = {
      taken: carrying("id.a", 9),
      alpha: carrying("id.c", 8),
      gamma: carrying("id.d", 7),
    };

    const result = importDtcg(JSON.stringify(document), into);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // No name twice. Asserted as a SET comparison rather than a count, because
    // a table holding one name twice has the same length as a correct one.
    const names = result.tokens.tokens.map(token => token.name);
    expect([...new Set(names)]).toEqual(names);
    expect(result.imported).toBe(0);

    // The property all of that exists for: what survives can be written out.
    expect(exportDtcg(result.tokens).skipped).toEqual([]);
  });
});

describe("vendor data that is written back CHANGED", () => {
  it("refuses a sparse array, which JSON fills with nulls", () => {
    const sparse: unknown[] = [];
    sparse.length = 2;
    sparse[1] = "here";
    const tokens: SiteTokenSet = {
      tokens: [
        {
          name: "foo",
          kind: "number",
          values: { light: "1" },
          extensions: { "com.figma": { order: sparse } },
        },
      ],
    };

    // The control on the fixture: `every` never VISITS the hole, which is
    // exactly why a walk over the values it can see could not notice this, and
    // `JSON.stringify` then invents a value that was never stored.
    let visited = 0;
    sparse.every(() => {
      visited += 1;
      return true;
    });
    expect(sparse.length).toBe(2);
    expect(visited).toBe(1);
    expect(JSON.stringify(sparse)).toBe('[null,"here"]');

    const result = exportDtcg(tokens);
    expect(result.skipped.join(" ")).toContain("foo");
  });

  it("still writes a DENSE array untouched", () => {
    // The control. An array is ordinary vendor data and refusing one would
    // report a loss on every file carrying a list.
    const tokens: SiteTokenSet = {
      tokens: [
        {
          name: "foo",
          kind: "number",
          values: { light: "1" },
          extensions: { "com.figma": { order: [1, "two", null] } },
        },
      ],
    };
    const result = exportDtcg(tokens);
    expect(result.skipped).toEqual([]);
    expect(result.text).toContain('"two"');
  });
});

describe("a cascade of refusals", () => {
  it("settles a chain thousands of renames long", { timeout: 10_000 }, () => {
    /*
     * Each refusal frees the name the NEXT rename wants, so the chain is as
     * deep as the file is long. Judging that by re-reading the whole table
     * once per refusal is quadratic: 1082ms for 2000 tokens on the main
     * thread, and roughly seventeen seconds for this input.
     *
     * The assertions below check the OUTCOME, which the slow form also got
     * right. The budget is a coarse second net, and its limits belong here
     * rather than left to read as a performance test:
     *
     * - it catches the shape this replaced, about seventeen seconds against
     *   160ms now, so a machine several times slower still separates them;
     * - it does NOT catch a merely slower one. Measured by breaking only the
     *   propagation and leaving the indexes: 1.56 seconds, a tenfold
     *   regression that passes this budget comfortably.
     *
     * A budget tight enough to catch that would be measuring the machine,
     * which is the worse trade — so the gap is named rather than closed.
     */
    const n = 8000;
    const into: SiteTokenSet = {
      tokens: [
        { name: "taken", kind: "number", values: { light: "0" } },
        ...Array.from({ length: n }, (_, index) => ({
          id: `id.${String(index)}`,
          name: `n${String(index)}`,
          kind: "number" as const,
          values: { light: "1" },
        })),
      ],
    };
    const carrying = (id: string): unknown => ({
      $type: "number",
      $value: 1,
      $extensions: { "com.nextlyhq.nextly": { id } },
    });
    const document: Record<string, unknown> = { taken: carrying("id.0") };
    for (let index = 1; index < n; index++) {
      document[`n${String(index - 1)}`] = carrying(`id.${String(index)}`);
    }

    const result = importDtcg(JSON.stringify(document), into);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Every rename in the chain is refused, and the table is left exactly as
    // it was — the correctness half, which the slow form also got right.
    expect(result.imported).toBe(0);
    expect(result.skipped).toHaveLength(n);
    const names = result.tokens.tokens.map(token => token.name);
    expect([...new Set(names)]).toEqual(names);
  });
});

describe("this system's own extension, read field by field", () => {
  it("names a dark value the reader will not take", () => {
    // The reader uses the extension's CSS only when every field it needs holds:
    // a `dark` that is not a string is dropped and the token imports with its
    // light value, looking entirely successful.
    const document = {
      brand: {
        $type: "color",
        $value: { colorSpace: "srgb", components: [0, 0, 0] },
        $extensions: {
          "com.nextlyhq.nextly": {
            css: { light: "#111111", dark: 42 },
            kind: "color",
          },
        },
      },
    };
    const result = importDtcg(JSON.stringify(document), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The control: the token DID import, so the loss is the reader's decision
    // about one field rather than a document it could not read.
    expect(result.tokens.tokens.map(token => token.name)).toEqual(["brand"]);
    expect(result.tokens.tokens[0]?.values.dark).toBeUndefined();
    expect(result.skipped.join(" ")).toContain("css.dark");
  });

  it("says nothing about an extension the reader takes whole", () => {
    /*
     * The control. Reporting a well-formed payload would name a loss that did
     * not happen, on every file this system exported itself.
     *
     * Built by EXPORTING rather than written out, because the fixture has to
     * hold a property to be a control at all: `$value` and the stored CSS must
     * agree, and hand-writing both is how they stop agreeing. The first version
     * of this test paired an srgb black `$value` with a `#111111` light value
     * and was a disagreement wearing a control's name.
     */
    const result = importDtcg(
      exportDtcg({
        tokens: [
          {
            name: "brand",
            kind: "color",
            values: { light: "#111111", dark: "#eeeeee" },
          },
        ],
      }).text,
      { tokens: [] }
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tokens.tokens[0]?.values.dark).toBe("#eeeeee");
    expect(result.skipped).toEqual([]);
  });
});

describe("what the report says about a token named twice", () => {
  it("does not claim the survivor landed when it did not", () => {
    /*
     * The choice between two entries carrying one identity is made BEFORE any
     * clash is judged, and the survivor can still be refused. A message saying
     * it "was taken" then sits in the same report as one saying it "was not
     * imported", about the same token, on an import that changed nothing.
     */
    const into: SiteTokenSet = {
      tokens: [{ name: "taken", kind: "number", values: { light: "0" } }],
    };
    const carrying = (id: string): unknown => ({
      $type: "number",
      $value: 1,
      $extensions: { "com.nextlyhq.nextly": { id } },
    });
    const document = { first: carrying("shared"), taken: carrying("shared") };

    const result = importDtcg(JSON.stringify(document), into);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.imported).toBe(0);
    const said = result.skipped.join(" ");
    // Both facts are still reported: which entry was dropped for the other,
    // and that the survivor could not be imported either.
    expect(said).toContain("dropped in favor of");
    expect(said).toContain("was not imported");
    // And nothing claims an arrival. This is the assertion that fails on the
    // wording it replaced.
    expect(said).not.toContain("was taken");
  });
});

describe("a token the reader read and the merge refused", () => {
  it("is never reported as both imported and not imported", () => {
    /*
     * The reader reports how it read a token; only the merge decides whether
     * it lands. Here the stored kind overrides the file's type — which the
     * reader names — and the token's name is already held by a different token
     * on this site, so the merge refuses it. A reader line saying the token
     * "was imported" would sit beside the refusal saying it was not.
     */
    const into: SiteTokenSet = {
      tokens: [
        { id: "other", name: "t", kind: "number", values: { light: "1" } },
      ],
    };
    const document = {
      t: {
        $type: "color",
        $value: 1,
        $extensions: {
          "com.nextlyhq.nextly": { css: { light: "5" }, kind: "number" },
        },
      },
    };
    const result = importDtcg(JSON.stringify(document), into);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The control: the refusal happened, and the reader did speak.
    expect(result.imported).toBe(0);
    const said = result.skipped.join(" ");
    expect(said).toContain("not imported");
    expect(said).toContain('the type "color"');
    expect(said).not.toMatch(/\bwas imported\b|\barrived\b/);
  });
});

describe("the reader's whole condition for stored CSS", () => {
  it("names a kind the format has no type for", () => {
    /*
     * `readToken` takes the stored CSS only when the block is an object, its
     * light value is a string AND the kind is one the format has a type for.
     * With a valid light value and an unusable kind it reads the native
     * `$value` instead — so the token imports looking successful and holds a
     * different value from the one the extension states.
     */
    const document = {
      thing: {
        $type: "number",
        $value: 1,
        $extensions: {
          "com.nextlyhq.nextly": { css: { light: "99" }, kind: "bogus" },
        },
      },
    };
    const result = importDtcg(JSON.stringify(document), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The separating observation: the value came from `$value`, not the CSS.
    expect(result.tokens.tokens[0]?.values.light).toBe("1");
    expect(result.skipped.join(" ")).toContain("com.nextlyhq.nextly");
  });

  it("says nothing about an extension carrying only an identity", () => {
    /*
     * The control, and the case that makes a blunter check unusable: a rename
     * travels as an extension holding an `id` and nothing else. It states no
     * values, so there is nothing to have lost, and reporting one would name a
     * loss on every coordinated rename a design tool emits.
     */
    const document = {
      renamed: {
        $type: "number",
        $value: 1,
        $extensions: { "com.nextlyhq.nextly": { id: "kept.identity" } },
      },
    };
    const result = importDtcg(JSON.stringify(document), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tokens.tokens[0]?.id).toBe("kept.identity");
    expect(result.skipped).toEqual([]);
  });
});

describe("vendor data whose written form is not the value", () => {
  it("refuses an ARRAY that serialises itself", () => {
    // `toJSON` belongs to any object. Asked only of records, it was never
    // reached for an array, which returned as soon as its elements checked out.
    const listing: unknown[] = [1, 2];
    (listing as { toJSON?: () => unknown }).toJSON = () => [9];
    const tokens: SiteTokenSet = {
      tokens: [
        {
          name: "foo",
          kind: "number",
          values: { light: "1" },
          extensions: { "com.figma": { order: listing } },
        },
      ],
    };

    // The control on the fixture: every element is writable on its own, and
    // the written form is still something that was never stored.
    expect(JSON.stringify(listing)).toBe("[9]");

    const result = exportDtcg(tokens);
    expect(result.skipped.join(" ")).toContain("foo");
  });
});

describe("a vendor payload the reader throws away", () => {
  it("names this system's own key when it is not an object", () => {
    /*
     * The reader DELETES this key before carrying the rest of the block
     * through, so whatever it held is gone and the next export writes a
     * generated object in its place. Absent and discarded look identical from
     * the outside, which is why it has to be said.
     */
    const document = {
      thing: {
        $type: "number",
        $value: 1,
        $extensions: { "com.nextlyhq.nextly": "future" },
      },
    };
    const result = importDtcg(JSON.stringify(document), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The control: the token itself DID import, so this is the reader dropping
    // one field rather than a document it could not read.
    expect(result.tokens.tokens.map(token => token.name)).toEqual(["thing"]);
    expect(result.skipped.join(" ")).toContain("com.nextlyhq.nextly");
  });

  it("says nothing when the key is simply absent", () => {
    // The control that stops the check firing on every file from another tool.
    const document = {
      thing: {
        $type: "number",
        $value: 1,
        $extensions: { "com.figma": { id: 7 } },
      },
    };
    const result = importDtcg(JSON.stringify(document), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.skipped).toEqual([]);
  });
});

describe("a value the file states and this site did not use", () => {
  it("carries the reader's own report through to the import", () => {
    /*
     * The engine decides this, at the point it chooses between the two forms —
     * it is the only code that knows both. What is asserted here is that the
     * verdict REACHES the author: an issue the reader raises and this layer
     * drops would be a loss reported to nobody.
     */
    const document = {
      brand: {
        $type: "color",
        $value: { colorSpace: "srgb", components: [0, 0, 0] },
        $extensions: {
          "com.nextlyhq.nextly": {
            css: { light: "#111111" },
            kind: "color",
          },
        },
      },
    };
    const result = importDtcg(JSON.stringify(document), { tokens: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tokens.tokens[0]?.values.light).toBe("#111111");
    expect(result.skipped.join(" ")).toContain("was not used");
  });
});

describe("a document nested past what the reader can name", () => {
  /** A stack of groups `levels` deep with one unreadable entry at the bottom. */
  const deep = (levels: number): string => {
    let open = "";
    let close = "";
    for (let level = 0; level < levels; level += 1) {
      open += `{"g${String(level)}":`;
      close += "}";
    }
    return `${open}{"bad":42}${close}`;
  };

  it("says it once for the whole subtree, not once per entry", () => {
    /*
     * Past the segment limit the engine refuses the branch WHOLE and says so in
     * one line, without walking on into it. Anything that reported entries
     * inside that branch would give the author a second account of a region
     * already condemned, about entries nothing was ever going to read.
     */
    const result = importDtcg(deep(70), { tokens: [] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]).toContain("groups deep");
  });

  it("still reports a shallow document fully", () => {
    /*
     * The control, and the one that matters most: a bound set too tight would
     * stop naming real losses while every assertion about a deep file kept
     * passing. An ordinary document must still be walked to the bottom.
     */
    const result = importDtcg(deep(5), { tokens: [] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.skipped.join(" ")).toContain("g0.g1.g2.g3.g4.bad");
  });
});

describe("an import is planned before anything changes", () => {
  const MINE: SiteTokenSet = {
    tokens: [
      { name: "color.ink", kind: "color", values: { light: "#111111" } },
      { name: "color.paper", kind: "color", values: { light: "#ffffff" } },
      { name: "space.4", kind: "dimension", values: { light: "1rem" } },
    ],
  };
  const FILE = exportDtcg({
    tokens: [
      // Unchanged.
      { name: "space.4", kind: "dimension", values: { light: "1rem" } },
      // Changed: adds a dark value the site lacks, clashing with nothing.
      {
        name: "color.paper",
        kind: "color",
        values: { light: "#ffffff", dark: "#0b0f19" },
      },
      // A conflict: both hold a light value, and they differ.
      { name: "color.ink", kind: "color", values: { light: "#222222" } },
      // Added.
      { name: "color.brand", kind: "color", values: { light: "#1d2b6b" } },
      // Added too: a custom value, which the format has no type for and the
      // file carries in this system's extension.
      { name: "shadow.card", kind: "custom", values: { light: "x" } },
    ],
  }).text;

  it("sorts the file into added, changed, unchanged and conflicts", () => {
    const plan = planImport(
      [{ name: "variables.tokens.json", text: FILE }],
      MINE
    );
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.added.map(t => t.name)).toEqual(["color.brand", "shadow.card"]);
    expect(plan.changed.map(t => t.name)).toEqual(["color.paper"]);
    expect(plan.unchanged.map(t => t.name)).toEqual(["space.4"]);
    expect(
      plan.conflicts.map(c => [c.mine.values.light, c.imported.values.light])
    ).toEqual([["#111111", "#222222"]]);
  });

  it("changes nothing by itself", () => {
    const before = JSON.stringify(MINE);
    planImport([{ name: "variables.tokens.json", text: FILE }], MINE);
    expect(JSON.stringify(MINE)).toBe(before);
  });

  it("applies the author's choice per conflict", () => {
    const plan = planImport(
      [{ name: "variables.tokens.json", text: FILE }],
      MINE
    );
    if (!plan.ok) throw new Error(plan.error);
    const ink = (choice: "keep" | "use") => {
      const result = applyImport(
        plan,
        MINE,
        new Map([[plan.conflicts[0]!.identity, choice]])
      );
      if (!result.ok) throw new Error(result.error);
      return result.tokens.tokens.find(t => t.name === "color.ink")?.values
        .light;
    };
    expect(ink("keep")).toBe("#111111");
    expect(ink("use")).toBe("#222222");
  });

  it("takes the imported side of a conflict when no choice was made", () => {
    const plan = planImport(
      [{ name: "variables.tokens.json", text: FILE }],
      MINE
    );
    if (!plan.ok) throw new Error(plan.error);
    const result = applyImport(plan, MINE, new Map());
    if (!result.ok) throw new Error(result.error);
    expect(result.tokens.tokens.map(t => t.name)).toEqual([
      "color.ink",
      "color.paper",
      "space.4",
      "color.brand",
      "shadow.card",
    ]);
    expect(
      result.tokens.tokens.find(t => t.name === "color.paper")?.values.dark
    ).toBe("#0b0f19");
  });

  it("lists a composite this site has no kind for as skipped", () => {
    const plan = planImport(
      [
        {
          name: "type.tokens.json",
          text: JSON.stringify({
            heading: {
              $type: "typography",
              $value: {
                fontFamily: "Inter",
                fontSize: { value: 40, unit: "px" },
              },
            },
            gap: { $type: "dimension", $value: { value: 8, unit: "px" } },
          }),
        },
      ],
      { tokens: [] }
    );
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.added.map(t => t.name)).toEqual(["gap"]);
    expect(plan.skipped.join(" ")).toMatch(/"heading".*typography/);
  });

  it("refuses a file that is not JSON, naming it", () => {
    const plan = planImport([{ name: "broken.json", text: "{" }], MINE);
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.error).toMatch(/broken\.json/);
  });

  it("reads a token file with its theme file, wherever the theme came from", () => {
    const made = exportDtcgWithTheme({
      tokens: [
        {
          name: "color.brand",
          kind: "color",
          values: { light: "#1d2b6b", dark: "#8fa7ff" },
        },
      ],
    });
    // As another tool would write it: without this system's own extension,
    // so the dark value can only come from the theme file.
    const files = made.map(file => ({
      name: file.filename,
      text: file.filename.endsWith(".resolver.json")
        ? file.text
        : JSON.stringify(JSON.parse(file.text), (key, value: unknown) =>
            key === "$extensions" ? undefined : value
          ),
    }));
    const plan = planImport(files, { tokens: [] });
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.added[0]?.values).toEqual({
      light: "#1d2b6b",
      dark: "#8fa7ff",
    });
  });

  it("reads Figma's one file per mode", () => {
    const made = exportForFigma({
      tokens: [
        {
          name: "color.brand",
          kind: "color",
          values: { light: "#1d2b6b", dark: "#8fa7ff" },
        },
      ],
    });
    const plan = planImport(
      made.map(file => ({ name: file.filename, text: file.text })),
      { tokens: [] }
    );
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.added[0]?.values).toEqual({
      light: "#1D2B6B",
      dark: "#8FA7FF",
    });
  });
});

describe("the exports' files", () => {
  const DARK: SiteTokenSet = {
    tokens: [
      {
        name: "color.brand",
        kind: "color",
        values: { light: "#1d2b6b", dark: "#8fa7ff" },
      },
    ],
  };

  it("adds a theme file to the DTCG export only when there are dark values", () => {
    expect(exportDtcgWithTheme(DARK).map(f => f.filename)).toEqual([
      "variables.tokens.json",
      "variables.resolver.json",
    ]);
    expect(exportDtcgWithTheme(SITE).map(f => f.filename)).toEqual([
      "variables.tokens.json",
    ]);
  });

  it("writes one Figma file per mode", () => {
    expect(exportForFigma(DARK).map(f => f.filename)).toEqual([
      "light.tokens.json",
      "dark.tokens.json",
    ]);
  });
});

describe("an import from Figma, which carries no identity", () => {
  it("updates a renamed variable by its name, keeping the stored id", () => {
    const site: SiteTokenSet = {
      tokens: [
        {
          id: "color.primary",
          name: "brand.main",
          kind: "color",
          values: { light: "#3b82f6" },
        },
      ],
    };
    // Figma's files hold names only: edit the light value as a designer would.
    const files = exportForFigma(site).map(file => ({
      name: file.filename,
      text: file.text
        .replaceAll("#3B82F6", "#112233")
        .replace(
          /"components": \[[^\]]*\]/,
          '"components": [0.06666666666666667, 0.13333333333333333, 0.2]'
        ),
    }));
    const plan = planImport(files, site);
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.added).toEqual([]);
    expect(plan.conflicts.map(c => c.identity)).toEqual(["color.primary"]);
    const result = applyImport(plan, site, new Map());
    if (!result.ok) throw new Error(result.error);
    expect(result.tokens.tokens).toEqual([
      {
        id: "color.primary",
        name: "brand.main",
        kind: "color",
        values: { light: "#112233" },
      },
    ]);
  });
});

describe("what a conflict differs in", () => {
  it("names each field that differs, not only the light values", () => {
    const mine: SiteTokenSet = {
      tokens: [
        {
          name: "color.ink",
          kind: "color",
          values: { light: "#ffffff", dark: "#111111" },
        },
      ],
    };
    const file = exportDtcg({
      tokens: [
        {
          name: "color.ink",
          kind: "color",
          values: { light: "#ffffff", dark: "#222222" },
          description: "Body text",
        },
      ],
    }).text;
    const plan = planImport([{ name: "ink.tokens.json", text: file }], {
      tokens: [{ ...mine.tokens[0]!, description: "Text" }],
    });
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.conflicts[0]?.fields).toEqual([
      { field: "Dark", mine: "#111111", imported: "#222222" },
      { field: "Description", mine: "Text", imported: "Body text" },
    ]);
  });
});

describe("an import that would give two variables one name", () => {
  const site: SiteTokenSet = {
    tokens: [
      {
        name: "color.ink",
        label: "Brand",
        kind: "color",
        values: { light: "#111111" },
      },
    ],
  };
  const file = exportDtcg({
    tokens: [
      { name: "color.brand", kind: "color", values: { light: "#1d2b6b" } },
    ],
  }).text;

  it("says so in the preview", () => {
    const plan = planImport([{ name: "brand.tokens.json", text: file }], site);
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.labelClashes).toEqual(["Brand"]);
  });

  it("is refused rather than saved", () => {
    const plan = planImport([{ name: "brand.tokens.json", text: file }], site);
    if (!plan.ok) throw new Error(plan.error);
    const result = applyImport(plan, site, new Map());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/"Brand"/);
  });
});

describe("an import of a type size", () => {
  it("does not count a size and its paired line height as two variables with one name", () => {
    const file = exportDtcg({
      tokens: [
        {
          name: "font-size.body",
          kind: "dimension",
          values: { light: "16px" },
        },
        {
          name: "line-height.body",
          kind: "dimension",
          values: { light: "24px" },
        },
      ],
    }).text;
    const plan = planImport([{ name: "type.tokens.json", text: file }], {
      tokens: [],
    });
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.labelClashes).toEqual([]);
    expect(applyImport(plan, { tokens: [] }, new Map()).ok).toBe(true);
  });
});

describe("a file naming one variable twice", () => {
  it("previews the one that will be applied, and says the other was dropped", () => {
    const entry = (hex: string, id: string) => ({
      $type: "color",
      $value: { colorSpace: "srgb", components: [0, 0, 0], hex: "#000000" },
      $extensions: {
        "com.nextlyhq.nextly": { css: { light: hex }, kind: "color", id },
      },
    });
    const text = JSON.stringify({
      color: {
        first: entry("#111111", "color.ink"),
        second: entry("#222222", "color.ink"),
      },
    });
    const site: SiteTokenSet = {
      tokens: [
        { name: "color.ink", kind: "color", values: { light: "#111111" } },
      ],
    };
    const plan = planImport([{ name: "twice.tokens.json", text }], site);
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.unchanged).toEqual([]);
    expect(plan.conflicts.map(c => c.imported.values.light)).toEqual([
      "#222222",
    ]);
    expect(plan.skipped.join(" ")).toMatch(/color\.ink/);
  });
});

describe("what an import applies", () => {
  const site: SiteTokenSet = {
    tokens: [
      { name: "color.ink", kind: "color", values: { light: "#111111" } },
      { name: "color.paper", kind: "color", values: { light: "#ffffff" } },
    ],
  };

  it("applies and counts only what changes the site", () => {
    const file = exportDtcg({
      tokens: [
        site.tokens[0]!,
        { name: "color.brand", kind: "color", values: { light: "#1d2b6b" } },
      ],
    }).text;
    const plan = planImport([{ name: "f.tokens.json", text: file }], site);
    if (!plan.ok) throw new Error(plan.error);
    const result = applyImport(plan, site, new Map());
    if (!result.ok) throw new Error(result.error);
    expect(result.imported).toBe(1);
  });

  it("changes nothing, and says so, when nothing differs or every conflict is kept", () => {
    const same = exportDtcg(site).text;
    const plan = planImport([{ name: "same.tokens.json", text: same }], site);
    if (!plan.ok) throw new Error(plan.error);
    const result = applyImport(plan, site, new Map());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/nothing was changed/);

    const differs = exportDtcg({
      tokens: [
        { name: "color.ink", kind: "color", values: { light: "#222222" } },
      ],
    }).text;
    const conflict = planImport(
      [{ name: "d.tokens.json", text: differs }],
      site
    );
    if (!conflict.ok) throw new Error(conflict.error);
    const kept = applyImport(
      conflict,
      site,
      new Map([[conflict.conflicts[0]!.identity, "keep"]])
    );
    expect(kept.ok).toBe(false);
  });
});

describe("an import that changes only a variable's vendor data", () => {
  it("counts as a change, is previewed as one, and is stored", () => {
    const site: SiteTokenSet = {
      tokens: [
        { name: "color.ink", kind: "color", values: { light: "#111111" } },
      ],
    };
    const file = exportDtcg({
      tokens: [
        {
          ...site.tokens[0]!,
          extensions: { "com.figma.variableId": "VariableID:9:9" },
        },
      ],
    }).text;
    const plan = planImport([{ name: "ink.tokens.json", text: file }], site);
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.unchanged).toEqual([]);
    expect(plan.changed.map(t => t.name)).toEqual(["color.ink"]);
    const result = applyImport(plan, site, new Map());
    if (!result.ok) throw new Error(result.error);
    expect(result.imported).toBe(1);
    expect(result.tokens.tokens[0]?.extensions).toEqual({
      "com.figma.variableId": "VariableID:9:9",
    });
  });
});

describe("an import that leaves out a variable's optional fields", () => {
  const stored: SiteTokenSet = {
    tokens: [
      {
        name: "color.ink",
        label: "Ink",
        kind: "color",
        values: { light: "#111111" },
        extensions: { "com.figma.variableId": "VariableID:1:1" },
      },
    ],
  };
  const sparse = (values: { light: string; dark?: string }) =>
    exportDtcg({
      tokens: [{ name: "color.ink", kind: "color", values }],
    }).text;

  it("is unchanged when nothing it does state differs", () => {
    const plan = planImport(
      [{ name: "ink.tokens.json", text: sparse({ light: "#111111" }) }],
      stored
    );
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.unchanged.map(t => t.name)).toEqual(["color.ink"]);
    expect(plan.changed).toEqual([]);
  });

  it("keeps the site's label and vendor data when it changes something else", () => {
    const plan = planImport(
      [
        {
          name: "ink.tokens.json",
          text: sparse({ light: "#111111", dark: "#eeeeee" }),
        },
      ],
      stored
    );
    if (!plan.ok) throw new Error(plan.error);
    const result = applyImport(plan, stored, new Map());
    if (!result.ok) throw new Error(result.error);
    expect(result.tokens.tokens[0]).toEqual({
      ...stored.tokens[0],
      values: { light: "#111111", dark: "#eeeeee" },
    });
  });
});

describe("what a spacing value is for, through an import", () => {
  const card: SiteTokenSet["tokens"][number] = {
    name: "space.card",
    kind: "dimension",
    values: { light: "24px" },
  };
  const site: SiteTokenSet = { tokens: [{ ...card, purpose: "gap" }] };
  const planned = (token: typeof card) => {
    const plan = planImport(
      [{ name: "kit.json", text: exportDtcg({ tokens: [token] }).text }],
      site
    );
    if (!plan.ok) throw new Error(plan.error);
    return plan;
  };
  const imported = (token: typeof card) => {
    const plan = planned(token);
    const result = applyImport(plan, site, new Map());
    if (!result.ok) throw new Error(result.error);
    return { plan, token: result.tokens.tokens[0] };
  };

  it("is the file's where the file says, and a change of it alone counts", () => {
    const { plan, token } = imported({ ...card, purpose: "margin" });
    expect(plan.changed.map(each => each.name)).toEqual(["space.card"]);
    expect(token?.purpose).toBe("margin");
  });

  it("stays the site's where the file doesn't say", () => {
    // Leaving it out is no change: a file that says nothing new has nothing
    // to import.
    const plan = planned(card);
    expect(plan.changed).toEqual([]);
    expect(plan.unchanged.map(each => each.purpose)).toEqual(["gap"]);
    expect(
      imported({ ...card, values: { light: "24px", dark: "20px" } }).token
        ?.purpose
    ).toBe("gap");
  });
});

describe("a site's widths, through an export and an import", () => {
  it("are written as dimensions, and come back as widths under any name", () => {
    const widths: SiteTokenSet = {
      tokens: [
        {
          name: "content.width",
          kind: "dimension",
          values: { light: "72rem" },
        },
        {
          name: "size.article",
          label: "Article",
          kind: "dimension",
          values: { light: "720px" },
          purpose: "width",
        },
      ],
    };
    const { text } = exportDtcg(widths);
    const file = JSON.parse(text) as Record<
      string,
      Record<string, { $type?: string }>
    >;
    expect(file.content?.width?.$type).toBe("dimension");
    expect(file.size?.article?.$type).toBe("dimension");

    const plan = planImport([{ name: "kit.json", text }], { tokens: [] });
    if (!plan.ok) throw new Error(plan.error);
    const result = applyImport(plan, { tokens: [] }, new Map());
    if (!result.ok) throw new Error(result.error);
    expect(result.tokens.tokens.filter(isWidth).map(each => each.name)).toEqual(
      ["content.width", "size.article"]
    );
    // CONTROL: without what it says, its name would not make it one.
    expect(isWidth({ name: "size.article", kind: "dimension" })).toBe(false);
  });
});

describe("what an export says it did not write", () => {
  const SHADOW: SiteTokenSet = {
    tokens: [
      { name: "color.ink", kind: "color", values: { light: "#111111" } },
      {
        name: "shadow.card",
        label: "Card shadow",
        kind: "shadow",
        values: { light: "0 1px 2px rgb(0 0 0 / 0.2)" },
      },
    ],
  };

  it("lists a shadow as left out of Figma, saying why in plain words", () => {
    const gaps = exportForFigma(SHADOW).flatMap(file => file.gaps);
    expect(gaps).toEqual([
      {
        name: "shadow.card",
        label: "Card shadow",
        outcome: "left-out",
        why: "Figma keeps these as effect styles and text styles; the variables they use are in the file",
      },
    ]);
  });

  it("lists a value the token file keeps only as Nextly data", () => {
    const gaps = exportDtcgWithTheme({
      tokens: [
        { name: "space.4", kind: "dimension", values: { light: "1rem" } },
        { name: "space.lead", kind: "dimension", values: { light: "1.5em" } },
      ],
    }).flatMap(file => file.gaps);
    expect(gaps).toEqual([
      {
        name: "space.lead",
        label: "Lead",
        outcome: "kept",
        why: "Design tools take sizes in px or rem only.",
      },
    ]);
  });

  it("lists a dark value only the token file's Nextly data holds", () => {
    // The light value is one the format types, so the variable is in the
    // token file as other tools read it; its dark value is not, so the theme
    // file has no dark value for it and other tools use the light one.
    const files = exportDtcgWithTheme({
      tokens: [
        {
          name: "space.lead",
          kind: "dimension",
          values: { light: "16px", dark: "2em" },
        },
        {
          name: "space.4",
          kind: "dimension",
          values: { light: "1rem", dark: "1.5rem" },
        },
      ],
    });
    expect(files.flatMap(file => file.gaps)).toEqual([
      {
        name: "space.lead",
        label: "Lead",
        outcome: "kept",
        why: "Its dark value is kept for Nextly only, so design tools use its light value in dark mode. Design tools take sizes in px or rem only.",
      },
    ]);
  });

  it("names a variable once when both its values are Nextly data", () => {
    const gaps = exportDtcgWithTheme({
      tokens: [
        {
          name: "space.lead",
          kind: "dimension",
          values: { light: "1.5em", dark: "2em" },
        },
      ],
    }).flatMap(file => file.gaps);
    expect(gaps).toEqual([
      {
        name: "space.lead",
        label: "Lead",
        outcome: "kept",
        why: "Design tools take sizes in px or rem only.",
      },
    ]);
  });

  it("says a variable that lost only its vendor data was exported without it", () => {
    const gaps = exportDtcg({
      tokens: [
        {
          name: "color.ink",
          label: "Ink",
          kind: "color",
          values: { light: "#111111" },
          extensions: { vendor: new Map([["lost", 1]]) } as never,
        },
      ],
    }).gaps;
    expect(gaps).toEqual([
      {
        name: "color.ink",
        label: "Ink",
        outcome: "without-data",
        why: "It holds data from another tool that a file can't store, so the file has its value but not that data. Importing the file back treats it as a new variable.",
      },
    ]);
  });

  it("never calls a value kept for Nextly left out because its vendor data was lost", () => {
    const gaps = exportDtcg({
      tokens: [
        {
          name: "space.lead",
          label: "Lead",
          kind: "dimension",
          values: { light: "1.5em" },
          extensions: { vendor: new Map([["lost", 1]]) } as never,
        },
      ],
    }).gaps;
    expect(gaps.map(gap => gap.outcome).sort()).toEqual([
      "kept",
      "without-data",
    ]);
  });

  it("names nothing when every variable was written", () => {
    expect(exportDtcgWithTheme(SITE).flatMap(file => file.gaps)).toEqual([]);
    expect(exportForFigma(SITE).flatMap(file => file.gaps)).toEqual([]);
  });

  it("says why in plain words for each reason Figma gives", () => {
    const why = (token: SiteTokenSet["tokens"][number]): string | undefined =>
      exportForFigma({ tokens: [token] })[0]?.gaps[0]?.why;
    expect(
      why({ name: "space.x", kind: "dimension", values: { light: "2em" } })
    ).toBe(
      "Figma takes sizes in px or rem, and fluid sizes that end in px or rem."
    );
    expect(
      why({
        name: "color.mix",
        kind: "color",
        values: { light: "color-mix(in srgb, red, blue)" },
      })
    ).toBe("Figma takes colors written as hex or rgb().");
    expect(
      why({ name: "time.slow", kind: "duration", values: { light: "slow" } })
    ).toBe("Figma takes durations in ms or s.");
    // The words never say "token": the author's word is "variable".
    const named = (tokens: SiteTokenSet["tokens"]): string[] => [
      ...exportForFigma({ tokens })[0]!.gaps.map(gap => gap.why),
      ...exportDtcg({ tokens }).gaps.map(gap => gap.why),
    ];
    const badName = named([
      { name: "bad name", kind: "number", values: { light: "1" } },
    ]);
    expect(badName).toEqual([
      "Its code name can't be written to a file.",
      "Its code name can't be written to a file.",
    ]);
    const underAVariable = named([
      { name: "color.ink", kind: "color", values: { light: "#111111" } },
      { name: "color.ink.soft", kind: "color", values: { light: "#333333" } },
    ]);
    expect(underAVariable).toEqual([
      "Another variable's group already uses this name.",
      '"color.ink" is a variable, so nothing can sit under its name.',
    ]);
    for (const why of [...badName, ...underAVariable]) {
      expect(why).not.toMatch(/token/i);
    }
  });

  it("names a default site's one kept value, so its export has a list", () => {
    const gaps = exportDtcgWithTheme(resolveSiteTokens(undefined)).flatMap(
      file => file.gaps
    );
    expect(gaps.map(gap => [gap.name, gap.outcome])).toEqual([
      ["space.paragraph", "kept"],
    ]);
  });
});

describe("what each exported file holds, in words", () => {
  const DARK: SiteTokenSet = {
    tokens: [
      {
        name: "color.brand",
        kind: "color",
        values: { light: "#1d2b6b", dark: "#8fa7ff" },
      },
    ],
  };

  it("names the variables and the theme file's dark values", () => {
    expect(exportDtcgWithTheme(DARK).map(file => file.label)).toEqual([
      "variables",
      "dark values in a theme file",
    ]);
  });

  it("names each Figma file by its mode", () => {
    expect(exportForFigma(DARK).map(file => file.label)).toEqual([
      "light mode",
      "dark mode",
    ]);
  });
});

describe("the CSS variables an author copies", () => {
  const DARK: SiteTokenSet = {
    tokens: [
      {
        name: "color.brand",
        kind: "color",
        values: { light: "#1d2b6b", dark: "#8fa7ff" },
      },
      { name: "space.4", kind: "dimension", values: { light: "1rem" } },
    ],
  };

  it("are the site sheet's own variable blocks, light and dark", () => {
    const copied = variableCss(DARK).css;
    const sheet = compileSiteSheet(
      { tokens: DARK, breakpoints: { viewport: [], container: [] } },
      {}
    ).css;
    expect(sheet).toContain(copied.trimEnd());
    expect(copied).toContain("--site-color-brand:#1d2b6b");
    expect(copied).toContain("--site-color-brand:#8fa7ff");
    expect(copied).toContain("prefers-color-scheme:dark");
    // Variables only: the sheet's content-width rule is not a variable.
    expect(copied).not.toContain(".nx-pb-page");
  });

  it("follow the site's prefix", () => {
    const copied = variableCss({ ...DARK, prefix: "--brand-" }).css;
    expect(copied).toContain("--brand-color-brand:");
    expect(copied).not.toContain("--site-");
  });
});

describe("colors a file adds with no group", () => {
  /** A site with a group of its own and a color the file names again. */
  const KIT_SITE: SiteTokenSet = {
    tokens: [
      {
        name: "brand.deep-blue",
        label: "Deep Blue",
        kind: "color",
        group: "Mine",
        values: { light: "#000080" },
      },
      { name: "color.ink", kind: "color", values: { light: "#111111" } },
    ],
  };
  const FILE = JSON.stringify({
    Brand: {
      "Deep Blue": { $type: "color", $value: "#1E40AF" },
      "Yellow 50": { $type: "color", $value: "#FFFBE0" },
    },
    "Accent Pink": { $type: "color", $value: "#E85C9F" },
    "Stack M": { $type: "dimension", $value: { value: 16, unit: "px" } },
  });
  const plan = planImport([{ name: "kit.json", text: FILE }], KIT_SITE);
  if (!plan.ok) throw new Error(plan.error);

  it("are the colors the site doesn't have yet, with no group of their own", () => {
    expect(colorsWithoutAGroup(plan).map(token => token.label)).toEqual([
      "Accent Pink",
    ]);
  });

  it("go in the group chosen, and nothing else moves or changes", () => {
    const applied = applyImport(plan, KIT_SITE, new Map(), {
      ungroupedInto: "Mine",
    });
    if (!applied.ok) throw new Error(applied.error);
    const byName = new Map(applied.tokens.tokens.map(t => [t.name, t]));
    expect(byName.get("accent-pink")?.group).toBe("Mine");
    expect(byName.get("brand.yellow-50")?.group).toBe("Brand");
    // The site's own color is updated in place: its value as the author was
    // asked (keep or use, which an unanswered question takes), its group as
    // it was.
    expect(byName.get("brand.deep-blue")).toMatchObject({
      group: "Mine",
      values: { light: "#1e40af" },
    });
    expect(byName.get("color.ink")).toEqual(KIT_SITE.tokens[1]);
    expect(byName.get("stack-m")).not.toHaveProperty("group");
  });

  it("never move a color the site has to another group", () => {
    // Only its value differs, which is the one question asked.
    expect(plan.conflicts.map(conflict => conflict.fields)).toEqual([
      [{ field: "Light", mine: "#000080", imported: "#1e40af" }],
    ]);
  });

  it("keep the site's color whole where the author keeps it", () => {
    const applied = applyImport(
      plan,
      KIT_SITE,
      new Map([["brand.deep-blue", "keep"]]),
      { ungroupedInto: "Brand" }
    );
    if (!applied.ok) throw new Error(applied.error);
    expect(
      applied.tokens.tokens.find(t => t.name === "brand.deep-blue")
    ).toEqual(KIT_SITE.tokens[0]);
  });

  it("are left as an import always left them where no group is chosen", () => {
    const applied = applyImport(plan, KIT_SITE, new Map());
    if (!applied.ok) throw new Error(applied.error);
    expect(
      applied.tokens.tokens.find(t => t.name === "accent-pink")
    ).not.toHaveProperty("group");
  });
});

describe("a color the site has, in a file that puts it in another group", () => {
  it("is updated in place from this site's own file, keeping the site's group", () => {
    // Another site's export names the same color in its own group, Brand.
    const theirs: SiteTokenSet = {
      tokens: [
        {
          name: "color.brand",
          kind: "color",
          group: "Brand",
          values: { light: "#1e40af" },
        },
      ],
    };
    const mine: SiteTokenSet = {
      tokens: [
        {
          name: "color.brand",
          kind: "color",
          group: "Mine",
          values: { light: "#000080" },
        },
      ],
    };
    const plan = planImport(
      [{ name: "variables.tokens.json", text: exported(theirs) }],
      mine
    );
    if (!plan.ok) throw new Error(plan.error);
    const applied = applyImport(plan, mine, new Map());
    if (!applied.ok) throw new Error(applied.error);
    expect(applied.tokens.tokens).toEqual([
      {
        name: "color.brand",
        kind: "color",
        group: "Mine",
        values: { light: "#1e40af" },
      },
    ]);
  });
});

describe("a file that can't be read", () => {
  it("is named, with the kind of file that would work", () => {
    const plan = planImport([{ name: "kit.json", text: "{ nope" }], SITE);
    expect(plan.ok).toBe(false);
    if (plan.ok) return;
    expect(plan.error).toBe(
      "kit.json can't be read. Choose a variables file from Nextly, Figma or another design tool."
    );
  });
});

describe("where the colors without a group come from", () => {
  it("asks nothing of this site's own file, whose colors land as they always did", () => {
    // A site whose second color sits in Brand by following the first, with
    // no group of its own, exported and imported into another site.
    const source: SiteTokenSet = {
      tokens: [
        {
          name: "color.a",
          kind: "color",
          group: "Brand",
          values: { light: "#111111" },
        },
        { name: "color.b", kind: "color", values: { light: "#222222" } },
      ],
    };
    const plan = planImport(
      [{ name: "variables.tokens.json", text: exported(source) }],
      SITE
    );
    if (!plan.ok) throw new Error(plan.error);
    expect(colorsWithoutAGroup(plan)).toEqual([]);
  });

  it("finds this site's own data in a theme file's inline source too", () => {
    const source: SiteTokenSet = {
      tokens: [
        {
          name: "color.a",
          kind: "color",
          group: "Brand",
          values: { light: "#111111" },
        },
        { name: "color.b", kind: "color", values: { light: "#222222" } },
      ],
    };
    const theme = {
      version: "2025.10",
      sets: { base: { sources: [JSON.parse(exported(source)) as unknown] } },
      resolutionOrder: [{ $ref: "#/sets/base" }],
    };
    const plan = planImport(
      [{ name: "variables.resolver.json", text: JSON.stringify(theme) }],
      SITE
    );
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.added.map(token => token.name)).toEqual(["color.a", "color.b"]);
    expect(colorsWithoutAGroup(plan)).toEqual([]);
  });

  it("puts a file's group in the site's group of the same name, however written", () => {
    const site: SiteTokenSet = {
      tokens: [
        {
          name: "color.ink",
          kind: "color",
          group: "Brand",
          values: { light: "#111111" },
        },
      ],
    };
    const plan = planImport(
      [
        {
          name: "kit.json",
          text: JSON.stringify({
            brand: { Sky: { $type: "color", $value: "#87ceeb" } },
          }),
        },
      ],
      site
    );
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.added.map(token => token.group)).toEqual(["Brand"]);
  });
});
