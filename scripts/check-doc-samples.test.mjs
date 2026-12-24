import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  collectDocSamples,
  compareToBaseline,
  compile,
  contentKeyOf,
  contextOnlyWorthRecording,
  deprecationsIn,
  declaredNamesIn,
  declaredValuesIn,
  extensionFor,
  extractFrom,
  fingerprintOf,
  identityOf,
  isModule,
  located,
  normalisedSource,
  pageOf,
  positionsByKey,
  readerOwnedName,
  classifyDocDiagnostics,
  constructedInBlock,
  mentionIsReaderOwned,
  misspelledExport,
  nameIn,
  namesToRebuild,
  readerOwnedMention,
  usedOnlyAsValue,
  withDerivedCoverage,
  parseSample,
  rebaseContextDiagnostics,
  sampleKeys,
  unaccountedFor,
  unterminatedFences,
  withEarlierContext,
} from "./check-doc-samples.mjs";
import { topLevelOnly } from "./top-level-text.mjs";
import { compile as compileWithTsc } from "./tsc-cli.mjs";

/**
 * Each guard is asserted against a CONTROL that reproduces what the checker did
 * before it: the same input, scored the old way, passing. A ratchet whose
 * verdict does not move is indistinguishable from a corpus that did not move,
 * so "the count stayed the same" is not evidence that a fix works — showing the
 * old scoring accept what the new scoring rejects is.
 */

/** What the baseline held before fences were part of an identity. */
const messageOnly = line => line.slice(line.indexOf("  ") + 2);

/**
 * Export sets naming nothing, so a reader-ownership question is asked without
 * the workspace's, which needs a build.
 */
const NOTHING_EXPORTED = { names: new Set(), values: new Set() };

/** A fingerprint keyed the old way, for the control side of each comparison. */
const fingerprintBy = (key, byFile) =>
  Object.fromEntries(
    Object.entries(byFile).map(([file, lines]) => {
      const counts = {};
      for (const line of lines)
        counts[key(line)] = (counts[key(line)] ?? 0) + 1;
      return [file, counts];
    })
  );

const coverageOf = perPage => ({
  files: Object.keys(perPage),
  samples: Object.values(perPage).reduce((n, p) => n + p.samples, 0),
  compiled: Object.values(perPage).reduce((n, p) => n + p.compiled, 0),
  perPage,
});

/** Content keys for the fences the identity tests name, as the audit gives them. */
const KEYS = new Map([
  ["docs/a.mdx#1", "@111111111111"],
  ["docs/a.mdx#3", "@333333333333"],
  ["docs/a.mdx#7", "@777777777777"],
]);
const identityHere = line => identityOf(line, KEYS);

/** The identity the baseline held before content keys: the fence's ordinal and the message. */
const positionKey = line => {
  const where = line.slice(0, line.indexOf("  "));
  return `${where.slice(where.indexOf("#"), where.indexOf(":", where.indexOf("#")))} ${messageOnly(line)}`;
};

/** A docs page of TypeScript fences, as Markdown. */
const page = (...bodies) =>
  bodies.map(body => `\`\`\`ts\n${body}\n\`\`\`\n`).join("\nSome prose.\n\n");

describe("identityOf", () => {
  it("keeps the sample's content and drops the line, so an edit above a finding does not churn the baseline", () => {
    const before = identityHere(
      "docs/a.mdx#3:12  error TS2304: Cannot find name 'Post'."
    );
    const after = identityHere(
      "docs/a.mdx#3:40  error TS2304: Cannot find name 'Post'."
    );

    expect(before).toBe(after);
    expect(before).toBe("@333333333333 error TS2304: Cannot find name 'Post'.");
  });

  it("tells two samples on one page apart when they carry the same message", () => {
    const third = "docs/a.mdx#3:12  error TS2304: Cannot find name 'Post'.";
    const seventh = "docs/a.mdx#7:4  error TS2304: Cannot find name 'Post'.";

    expect(identityHere(third)).not.toBe(identityHere(seventh));
    // The control: scored on the message alone these are one identity, which is
    // what let a page trade a fixed sample for a newly broken one.
    expect(messageOnly(third)).toBe(messageOnly(seventh));
  });

  it("holds no position: the same sample at another fence is the same identity", () => {
    const moved = new Map([["docs/a.mdx#4", "@333333333333"]]);

    expect(
      identityOf(
        "docs/a.mdx#4:12  error TS2304: Cannot find name 'Post'.",
        moved
      )
    ).toBe(
      identityHere("docs/a.mdx#3:12  error TS2304: Cannot find name 'Post'.")
    );
  });

  it("strips an absolute root so a laptop and CI agree", () => {
    const onALaptop = identityOf(
      "docs/a.mdx#1:2  error TS2307: Cannot find module '/Users/me/nextly/x'.",
      KEYS,
      "/Users/me/nextly"
    );
    const inCi = identityOf(
      "docs/a.mdx#1:2  error TS2307: Cannot find module '/home/runner/work/nextly/x'.",
      KEYS,
      "/home/runner/work/nextly"
    );

    expect(onALaptop).toBe(inCi);
    expect(onALaptop).not.toContain("/Users/me");
  });

  it("holds a diagnostic with no fence by its message alone rather than an invented key", () => {
    expect(identityHere("?:0  error TS5055: Would overwrite input file.")).toBe(
      "error TS5055: Would overwrite input file."
    );
  });

  it("refuses a finding whose fence the audit did not extract, rather than keying it by position", () => {
    expect(() =>
      identityHere("docs/a.mdx#9:1  error TS2304: Cannot find name 'Post'.")
    ).toThrow("docs/a.mdx#9");
  });
});

describe("content keys", () => {
  const multiline = trailing =>
    `const banner = \`\n  Welcome${trailing}\n  aboard\n\`;\nconsole.log(banner);`;

  it("keeps a sample's key across line endings and blank lines at its very start and end", () => {
    const code = "import { a } from 'nextly';\n\nconsole.log(a);";

    expect(contentKeyOf(code.replace(/\n/g, "\r\n"))).toBe(contentKeyOf(code));
    expect(contentKeyOf(`\n\n${code}\n  \n`)).toBe(contentKeyOf(code));
    expect(normalisedSource(`\r\n${code}\r\n\r\n`)).toBe(code);
  });

  it("changes a sample's key for any edit inside its code", () => {
    const code = "import { a } from 'nextly';\nconsole.log(a);";

    expect(contentKeyOf(code.replace("console", "  console"))).not.toBe(
      contentKeyOf(code)
    );
    expect(contentKeyOf(code.replace("(a)", "(b)"))).not.toBe(
      contentKeyOf(code)
    );
    // The blank line INSIDE the code is not one at its edges, so it counts.
    expect(contentKeyOf(code.replace("\n", "\n\n"))).not.toBe(
      contentKeyOf(code)
    );
  });

  it("keeps spaces at the end of a line, which a multiline template literal holds as its value", () => {
    expect(contentKeyOf(multiline(" "))).not.toBe(contentKeyOf(multiline("")));
  });

  it("reads the source as written, so the first line's indentation is part of the key", () => {
    const [flush] = extractFrom(
      "markdown-dir",
      page("const a = 1;"),
      "docs/a.mdx"
    );
    const [indented] = extractFrom(
      "markdown-dir",
      page("  const a = 1;"),
      "docs/a.mdx"
    );

    // The extractor trims both to the same code; the key must still differ.
    expect(flush.code).toBe(indented.code);
    expect(sampleKeys([flush]).get("docs/a.mdx#0")).not.toBe(
      sampleKeys([indented]).get("docs/a.mdx#0")
    );
  });
});

describe("the baseline over samples that move, change and repeat", () => {
  const BROKEN = "const post: Post = load();";
  const FINE = "const answer = 42;";
  const finding = (index, message = "error TS2304: Cannot find name 'Post'.") =>
    `docs/a.mdx#${String(index)}:1  ${message}`;

  /** The comparison of a held page and a page now, each with its findings, as the gate makes it. */
  function compare(heldPage, heldLines, nowPage, nowLines) {
    const heldSamples = extractFrom("markdown-dir", heldPage, "docs/a.mdx");
    const nowSamples = extractFrom("markdown-dir", nowPage, "docs/a.mdx");
    const heldKeys = sampleKeys(heldSamples);
    const nowKeys = sampleKeys(nowSamples);
    const perPage = {
      "docs/a.mdx": { samples: nowSamples.length, compiled: nowSamples.length },
    };
    const positions = positionsByKey(nowSamples);
    return compareToBaseline({
      baseline: {
        samplesPerPage: perPage,
        pages: { "docs/a.mdx": nowLines.length },
        findings: fingerprintBy(line => identityOf(line, heldKeys), {
          "docs/a.mdx": heldLines,
        }),
      },
      coverage: coverageOf(perPage),
      counted: { "docs/a.mdx": nowLines.length },
      fingerprint: fingerprintBy(line => identityOf(line, nowKeys), {
        "docs/a.mdx": nowLines,
      }),
      locate: (file, identity) => located(file, identity, positions),
    });
  }

  it("still matches a recorded finding when a sample is added above it", () => {
    const verdict = compare(
      page(FINE, BROKEN),
      [finding(1)],
      page("const added = true;", FINE, BROKEN),
      [finding(2)]
    );

    expect(verdict.appeared).toEqual([]);
    expect(verdict.gone).toEqual([]);
    // The control: held by the fence's ordinal, as before, the same tree reads
    // as one finding gone and another appeared.
    expect(positionKey(finding(1))).not.toBe(positionKey(finding(2)));
  });

  it("treats a broken sample's findings as new once its own source changes", () => {
    const verdict = compare(
      page(FINE, BROKEN),
      [finding(1)],
      page(FINE, `${BROKEN} // edited`),
      [finding(1)]
    );

    expect(verdict.appeared).toEqual([
      "docs/a.mdx#1: error TS2304: Cannot find name 'Post'.",
    ]);
    expect(verdict.gone).toEqual([
      "docs/a.mdx (no sample on the page has this content now): error TS2304: Cannot find name 'Post'.",
    ]);
  });

  it("counts two identical failing samples apart, so fixing one while breaking another is seen", () => {
    const other = "error TS2551: Property 'sizes' does not exist.";
    const verdict = compare(
      page(BROKEN, BROKEN, FINE),
      [finding(0), finding(1)],
      page(
        BROKEN,
        "const post: string = load();",
        "const sizes = media.sizes;"
      ),
      [finding(0), finding(2, other)]
    );

    expect(verdict.appeared).toEqual([`docs/a.mdx#2: ${other}`]);
    expect(verdict.gone).toEqual([
      "docs/a.mdx#0: error TS2304: Cannot find name 'Post'.",
    ]);
    // The control: the page's finding count is 2 before and after.
    expect(verdict.worse).toEqual([]);
    expect(verdict.better).toEqual([]);
  });

  it("fingerprints an audit by content, counting two identical samples' findings as two", () => {
    const samples = extractFrom(
      "markdown-dir",
      page(BROKEN, BROKEN),
      "docs/a.mdx"
    );
    const key = sampleKeys(samples).get("docs/a.mdx#0");

    const fingerprint = fingerprintOf({
      samples,
      byFile: new Map([["docs/a.mdx", [finding(0), finding(1)]]]),
      setAside: [{ mark: "context", text: finding(1) }],
    });

    // Both samples have the same content, so one identity, counted twice; the
    // set-aside one is held apart by its mark.
    expect(fingerprint).toEqual({
      "docs/a.mdx": {
        [`${key} error TS2304: Cannot find name 'Post'.`]: 2,
        [`context ${key} error TS2304: Cannot find name 'Post'.`]: 1,
      },
    });
  });

  it("reports a gained and a lost finding by page, position now and message, never by key", () => {
    const positions = positionsByKey(
      extractFrom("markdown-dir", page(FINE, BROKEN), "docs/a.mdx")
    );
    const key = sampleKeys(
      extractFrom("markdown-dir", page(FINE, BROKEN), "docs/a.mdx")
    ).get("docs/a.mdx#1");

    const gained = located(
      "docs/a.mdx",
      `${key} error TS2304: Cannot find name 'Post'.`,
      positions
    );
    const lost = located(
      "docs/a.mdx",
      "@0123456789ab error TS2339: Property 'x' does not exist.",
      positions
    );
    const setAside = located(
      "docs/a.mdx",
      `context-only ${key} error TS2304: Cannot find name 'Post'.`,
      positions
    );

    expect([gained, lost, setAside]).toEqual([
      "docs/a.mdx#1: error TS2304: Cannot find name 'Post'.",
      "docs/a.mdx (no sample on the page has this content now): error TS2339: Property 'x' does not exist.",
      "docs/a.mdx#1: context-only error TS2304: Cannot find name 'Post'.",
    ]);
    for (const line of [gained, lost, setAside])
      expect(line).not.toMatch(/@[0-9a-f]{12}/);
  });
});

describe("compareToBaseline", () => {
  const perPage = { "docs/a.mdx": { samples: 4, compiled: 3 } };

  it("catches one sample being fixed while another breaks the same way", () => {
    const held = ["docs/a.mdx#3:12  error TS2304: Cannot find name 'Post'."];
    const now = ["docs/a.mdx#7:4  error TS2304: Cannot find name 'Post'."];
    const baseline = {
      coverage: { pages: 1, samples: 4, compiled: 3 },
      samplesPerPage: perPage,
      pages: { "docs/a.mdx": 1 },
      findings: fingerprintBy(identityHere, { "docs/a.mdx": held }),
    };

    const { appeared, gone, worse, better } = compareToBaseline({
      baseline,
      coverage: coverageOf(perPage),
      counted: { "docs/a.mdx": 1 },
      fingerprint: fingerprintBy(identityHere, { "docs/a.mdx": now }),
    });

    expect(appeared).toEqual([
      "docs/a.mdx: @777777777777 error TS2304: Cannot find name 'Post'.",
    ]);
    expect(gone).toEqual([
      "docs/a.mdx: @333333333333 error TS2304: Cannot find name 'Post'.",
    ]);
    // The control: the count is equal either way, so nothing but the identities
    // is left to notice. Scored on messages alone, this state was accepted.
    expect(worse).toEqual([]);
    expect(better).toEqual([]);
    const control = compareToBaseline({
      baseline: {
        ...baseline,
        findings: fingerprintBy(messageOnly, { "docs/a.mdx": held }),
      },
      coverage: coverageOf(perPage),
      counted: { "docs/a.mdx": 1 },
      fingerprint: fingerprintBy(messageOnly, { "docs/a.mdx": now }),
    });
    expect(control.appeared).toEqual([]);
    expect(control.gone).toEqual([]);
  });

  describe("--only", () => {
    const twoPages = {
      "docs/a.mdx": { samples: 4, compiled: 3 },
      "docs/b.mdx": { samples: 2, compiled: 2 },
    };
    const baseline = {
      coverage: { pages: 2, samples: 6, compiled: 5 },
      samplesPerPage: twoPages,
      pages: { "docs/a.mdx": 1, "docs/b.mdx": 1 },
      findings: {
        "docs/a.mdx": { "#3 error TS2304: Cannot find name 'Post'.": 1 },
        "docs/b.mdx": { "#0 error TS2339: Property 'x' does not exist.": 1 },
      },
    };

    it("charges the selected page for swapping one diagnostic for another", () => {
      const verdict = compareToBaseline({
        baseline,
        coverage: coverageOf(twoPages),
        counted: { "docs/a.mdx": 1, "docs/b.mdx": 1 },
        fingerprint: {
          "docs/a.mdx": {
            "#3 error TS2551: Property 'sizes' does not exist.": 1,
          },
          "docs/b.mdx": { "#0 error TS2339: Property 'x' does not exist.": 1 },
        },
        only: "docs/a.mdx",
      });

      expect(verdict.appeared).toEqual([
        "docs/a.mdx: #3 error TS2551: Property 'sizes' does not exist.",
      ]);
      // The control: the page's total is 1 before and after, which is the whole
      // of what --only used to compare, so it exited successfully.
      expect(verdict.worse).toEqual([]);
      expect(verdict.better).toEqual([]);
    });

    it("charges the selected page for losing a compiled fence", () => {
      const verdict = compareToBaseline({
        baseline,
        coverage: coverageOf({
          "docs/a.mdx": { samples: 4, compiled: 2 },
          "docs/b.mdx": { samples: 2, compiled: 2 },
        }),
        counted: { "docs/a.mdx": 1, "docs/b.mdx": 1 },
        fingerprint: baseline.findings,
        only: "docs/a.mdx",
      });

      expect(verdict.lost).toEqual(["docs/a.mdx: compiled was 3, now 2"]);
      expect(verdict.worse).toEqual([]);
      expect(verdict.better).toEqual([]);
    });

    it("does not charge the selected page for another page's regression", () => {
      const verdict = compareToBaseline({
        baseline,
        coverage: coverageOf(twoPages),
        counted: { "docs/a.mdx": 1, "docs/b.mdx": 9 },
        fingerprint: {
          ...baseline.findings,
          "docs/b.mdx": { "#0 error TS2339: Property 'x' does not exist.": 9 },
        },
        only: "docs/a.mdx",
      });

      expect(verdict).toEqual({
        lost: [],
        gained: [],
        appeared: [],
        gone: [],
        worse: [],
        better: [],
      });
    });

    it("still reports that regression when no page is selected", () => {
      const verdict = compareToBaseline({
        baseline,
        coverage: coverageOf(twoPages),
        counted: { "docs/a.mdx": 1, "docs/b.mdx": 9 },
        fingerprint: {
          ...baseline.findings,
          "docs/b.mdx": { "#0 error TS2339: Property 'x' does not exist.": 9 },
        },
      });

      expect(verdict.worse).toEqual(["docs/b.mdx: allowed 1, found 9"]);
    });

    it("does not charge the selected page for the repository's totals", () => {
      // Another page left the set entirely. That is a repository-wide loss and
      // the whole-repository run reports it; a person checking their own page
      // should not be handed somebody else's.
      const verdict = compareToBaseline({
        baseline,
        coverage: coverageOf({ "docs/a.mdx": { samples: 4, compiled: 3 } }),
        counted: { "docs/a.mdx": 1 },
        fingerprint: { "docs/a.mdx": baseline.findings["docs/a.mdx"] },
        only: "docs/a.mdx",
      });

      expect(verdict.lost).toEqual([]);
    });
  });

  describe("--write-baseline", () => {
    // The write path refuses on the SAME `appeared` list the comparison path
    // reports, so what one calls a regression the other cannot record silently.
    it("reports a diagnostic the held baseline does not carry", () => {
      const perPageHere = { "docs/a.mdx": { samples: 4, compiled: 3 } };
      const { appeared } = compareToBaseline({
        baseline: {
          coverage: { pages: 1, samples: 4, compiled: 3 },
          samplesPerPage: perPageHere,
          pages: { "docs/a.mdx": 1 },
          findings: {
            "docs/a.mdx": { "#3 error TS2304: Cannot find name 'Post'.": 1 },
          },
        },
        coverage: coverageOf(perPageHere),
        counted: { "docs/a.mdx": 2 },
        fingerprint: {
          "docs/a.mdx": {
            "#3 error TS2304: Cannot find name 'Post'.": 1,
            "#4 error TS2304: Cannot find name 'Page'.": 1,
          },
        },
      });

      expect(appeared).toEqual([
        "docs/a.mdx: #4 error TS2304: Cannot find name 'Page'.",
      ]);
    });

    it("reports nothing when the audit matches what the baseline holds", () => {
      const perPageHere = { "docs/a.mdx": { samples: 4, compiled: 3 } };
      const findings = {
        "docs/a.mdx": { "#3 error TS2304: Cannot find name 'Post'.": 1 },
      };

      const { appeared } = compareToBaseline({
        baseline: {
          coverage: { pages: 1, samples: 4, compiled: 3 },
          samplesPerPage: perPageHere,
          pages: { "docs/a.mdx": 1 },
          findings,
        },
        coverage: coverageOf(perPageHere),
        counted: { "docs/a.mdx": 1 },
        fingerprint: findings,
      });

      expect(appeared).toEqual([]);
    });
  });
});

describe("pageOf", () => {
  it("takes the page off an attributed diagnostic", () => {
    expect(
      pageOf("docs/a.mdx#3:12  error TS2304: Cannot find name 'Post'.")
    ).toBe("docs/a.mdx");
  });

  it("groups an unattributed diagnostic under `?` rather than under its own message", () => {
    // A diagnostic the compiler could not place carries `?:0` and no `#`, so
    // splitting the raw line on `#` returned the whole line. That made a page
    // key out of an error message, and the gate then reported that message as a
    // page over an allowance of zero.
    const line = "?:0  error TS5055: Would overwrite input file.";

    expect(pageOf(line)).toBe("?");
    // The control: the old grouping kept the entire diagnostic.
    expect(line.split("#")[0]).toBe(line);
  });
});

describe("declaredNamesIn scope tracking", () => {
  // What the character count did, reproduced exactly, as the control.
  const blankNestedByCounting = code => {
    let depth = 0;
    return code
      .split("\n")
      .map(line => {
        const here = depth;
        for (const ch of line) {
          if (ch === "{" || ch === "(" || ch === "[") depth += 1;
          else if (ch === "}" || ch === ")" || ch === "]")
            depth = Math.max(0, depth - 1);
        }
        return here === 0 ? line : "";
      })
      .join("\n");
  };

  it("does not promote a nested name when a string contains a closing brace", () => {
    const code = 'function setup() { const marker = "}"; const hidden = {}; }';

    expect(declaredNamesIn(code).includes("setup")).toBe(true);
    expect(declaredNamesIn(code).includes("hidden")).toBe(false);
    // The control: counting characters closes on the string, so the rest of
    // the line reads as top level and `hidden` looks page-scoped. A later
    // import-free fence using it is then excused as a continuation.
    expect(blankNestedByCounting(code)).toContain("hidden");
  });

  it("does not promote a nested name when a comment contains a closing brace", () => {
    const code = [
      "function setup() {",
      "  // closes here: }",
      "  const hidden = 1;",
      "}",
    ].join("\n");

    expect(declaredNamesIn(code).includes("hidden")).toBe(false);
    expect(blankNestedByCounting(code)).toContain("hidden");
  });

  it("still reads a genuinely top-level declaration", () => {
    const code = ['const marker = "}";', "const shown = 1;"].join("\n");

    expect(declaredNamesIn(code).includes("marker")).toBe(true);
    expect(declaredNamesIn(code).includes("shown")).toBe(true);
  });
});

describe("extractFrom fence delimiters", () => {
  const body =
    'import { defineConfig } from "nextly";\nexport default defineConfig({});';

  it("reads a tilde-fenced TypeScript block", () => {
    // CommonMark allows `~~~`. Recognising only backticks made such a block
    // invisible to extraction, so publishing one that does not compile lowered
    // no coverage number and passed.
    const samples = extractFrom(
      "markdown-dir",
      `~~~ts\n${body}\n~~~\n`,
      "docs/a.mdx"
    );

    expect(samples).toHaveLength(1);
    expect(samples[0].code).toContain("defineConfig");
  });

  it("still reads a backtick-fenced block", () => {
    const samples = extractFrom(
      "markdown-dir",
      ["```ts", body, "```", ""].join("\n"),
      "docs/a.mdx"
    );

    expect(samples).toHaveLength(1);
  });

  it("does not let one delimiter family close the other", () => {
    // The closing run is a backreference, so this is an unterminated fence and
    // matches nothing rather than swallowing the rest of the page.
    expect(
      extractFrom("markdown-dir", `~~~ts\n${body}\n\`\`\`\n`, "docs/a.mdx")
    ).toEqual([]);
  });
});

describe("declaredNamesIn and regex literals", () => {
  it("does not promote a nested name when a regex contains a closing brace", () => {
    const code = "function setup() { const re = /}/; const hidden = {}; }";

    expect(declaredNamesIn(code).includes("setup")).toBe(true);
    expect(declaredNamesIn(code).includes("hidden")).toBe(false);
    expect(declaredNamesIn(code).includes("re")).toBe(false);
  });

  it("still reads division as division", () => {
    // The rescan is conditional on what precedes the slash. Treating every
    // slash as a regex would swallow the rest of the line here, and `half`
    // would disappear along with it.
    const code = ["const total = 10;", "const half = total / 2;"].join("\n");

    expect(declaredNamesIn(code).includes("total")).toBe(true);
    expect(declaredNamesIn(code).includes("half")).toBe(true);
  });

  it("reads a top-level regex without losing what follows it", () => {
    const code = ["const re = /}/;", "const after = 1;"].join("\n");

    expect(declaredNamesIn(code).includes("re")).toBe(true);
    expect(declaredNamesIn(code).includes("after")).toBe(true);
  });
});

describe("isModule", () => {
  it("counts a dynamic import, which loads a package like the declaration does", () => {
    expect(isModule('const nx = await import("nextly");')).toBe(true);
    // The control: the rule this replaced saw only declarations, exports and
    // require, so such a fence was extracted and never compiled.
    const declarationsOnly = c =>
      /^\s*import\b/m.test(c) ||
      /^\s*export\b/m.test(c) ||
      /(?:^|[^.\w])require\s*\(/m.test(c);
    expect(declarationsOnly('const nx = await import("nextly");')).toBe(false);
  });

  it("does not count a property access that happens to be named import", () => {
    expect(isModule("registry.import(thing);")).toBe(false);
    expect(isModule("const a = 1;")).toBe(false);
  });
});

describe("unterminatedFences", () => {
  const body = 'import { defineConfig } from "nextly";';

  it("reports a TypeScript fence that never closes", () => {
    expect(
      unterminatedFences(
        ["```ts", body, "", "prose that never closes"].join("\n")
      )
    ).toEqual(["```ts"]);
  });

  it("reports nothing for a fence that does close", () => {
    expect(
      unterminatedFences(["```ts", body, "```", "", "prose"].join("\n"))
    ).toEqual([]);
  });

  it("ignores an unclosed fence that is not TypeScript", () => {
    // The gate compiles TypeScript. An unclosed shell block is a rendering
    // problem for somebody else to care about, and refusing on it would make
    // this check fail for reasons it cannot act on.
    expect(
      unterminatedFences(["```bash", "echo hi", "", "prose"].join("\n"))
    ).toEqual([]);
  });

  it("reports an unclosed tilde fence too", () => {
    expect(unterminatedFences(["~~~ts", body, "", "prose"].join("\n"))).toEqual(
      ["~~~ts"]
    );
  });
});

describe("extensionFor", () => {
  const jsx = "const a = <div />;";

  it("lets a stated .ts filename beat an inference from the body", () => {
    // A fence headed `ts title="nextly.config.ts"` names the file a reader
    // pastes into. Compiling it as tsx because it holds an angle bracket
    // checks it under rules that reader never gets.
    expect(
      extensionFor({ lang: "ts", meta: ' title="nextly.config.ts"', code: jsx })
    ).toBe("ts");
    expect(
      extensionFor({ lang: "ts", meta: ' title="app/page.tsx"', code: jsx })
    ).toBe("tsx");
  });

  it("infers from the body when no filename is stated", () => {
    expect(extensionFor({ lang: "ts", meta: "", code: jsx })).toBe("tsx");
    expect(extensionFor({ lang: "ts", meta: "", code: "const a = 1;" })).toBe(
      "ts"
    );
  });

  it("ignores a stated filename on a rebuilt sample", () => {
    // A rebuilt sample carries the original fence's metadata while being a
    // concatenation that title does not describe. Forcing `.ts` on one whose
    // pasted prefix holds JSX makes it fail to parse for a reason the page
    // does not have.
    expect(
      extensionFor({
        lang: "ts",
        meta: ' title="nextly.config.ts"',
        code: jsx,
        prependedLines: 4,
      })
    ).toBe("tsx");
  });
});

describe("declaredNamesIn and imports that are not declarations", () => {
  it("does not bind a name from an import inside a block comment", () => {
    const code = [
      "/*",
      'import { ghost } from "pkg";',
      "*/",
      "const real = 1;",
    ].join("\n");

    expect(declaredNamesIn(code)).toEqual(["real"]);
    // The control: the pattern this replaced read the raw text and could not
    // tell a comment from a statement, so a later fence using `ghost` was
    // excused as a continuation of a page that never bound it.
    const byPattern = [...code.matchAll(/^\s*import\s+([^;]*?)\s+from\s/gms)]
      .length;
    expect(byPattern).toBe(1);
  });

  it("still binds every form a real import declares", () => {
    // A parser swap can quietly lose a shape, so all four are asserted.
    const wrapped = [
      "import {",
      "  defineConfig,",
      "  type Foo,",
      '} from "nextly";',
    ].join("\n");
    expect(declaredNamesIn(wrapped).sort()).toEqual(["Foo", "defineConfig"]);
    expect(declaredNamesIn('import D, * as NS from "p";').sort()).toEqual([
      "D",
      "NS",
    ]);
    expect(declaredNamesIn('import { a as b } from "p";')).toEqual(["b"]);
  });
});

describe("withDerivedCoverage", () => {
  // Two branches that each add a sample to a different page merge cleanly in
  // the per-page map. A stored total keeps one branch's number, and the gate
  // then reports a gain on every pull request after the merge.
  const merged = {
    coverage: { pages: 2, samples: 5, compiled: 4 },
    samplesPerPage: {
      "docs/a.mdx": { samples: 3, compiled: 2 },
      "docs/b.mdx": { samples: 3, compiled: 3 },
    },
    pages: {},
    findings: {},
  };

  it("sums the totals from the pages, whatever total is stored", () => {
    expect(withDerivedCoverage(merged).coverage).toEqual({
      pages: 2,
      samples: 6,
      compiled: 5,
    });
  });

  it("reports no gain for a merge that only combined two pages' entries", () => {
    const { gained, lost } = compareToBaseline({
      baseline: withDerivedCoverage(merged),
      coverage: {
        files: Object.keys(merged.samplesPerPage),
        samples: 6,
        compiled: 5,
        perPage: merged.samplesPerPage,
      },
      counted: {},
      fingerprint: {},
    });

    expect(gained).toEqual([]);
    expect(lost).toEqual([]);
  });

  it("leaves a baseline with no per-page map as it is", () => {
    const old = { coverage: { pages: 1, samples: 1, compiled: 1 } };
    expect(withDerivedCoverage(old)).toBe(old);
  });
});

describe("compareToBaseline and coverage gains", () => {
  const perPage = { "docs/a.mdx": { samples: 4, compiled: 3 } };
  const baseline = {
    coverage: { pages: 1, samples: 4, compiled: 3 },
    samplesPerPage: perPage,
    pages: {},
    findings: {},
  };
  const coverageOf = p => ({
    files: Object.keys(p),
    samples: Object.values(p).reduce((n, x) => n + x.samples, 0),
    compiled: Object.values(p).reduce((n, x) => n + x.compiled, 0),
    perPage: p,
  });

  it("asks for a rewrite when a page gains a sample", () => {
    // A gain the baseline is never told about is not protected: the fence can
    // be deleted again tomorrow, every count returns to what is recorded, and
    // both changes pass.
    const grown = { "docs/a.mdx": { samples: 5, compiled: 4 } };
    const { gained, lost } = compareToBaseline({
      baseline,
      coverage: coverageOf(grown),
      counted: {},
      fingerprint: {},
    });

    expect(gained.length).toBeGreaterThan(0);
    expect(lost).toEqual([]);
  });

  it("asks for a rewrite when a page the baseline never saw appears", () => {
    const withNewPage = {
      "docs/a.mdx": { samples: 4, compiled: 3 },
      "docs/b.mdx": { samples: 2, compiled: 2 },
    };
    const { gained } = compareToBaseline({
      baseline,
      coverage: coverageOf(withNewPage),
      counted: {},
      fingerprint: {},
    });

    expect(gained.join("\n")).toContain("docs/b.mdx");
  });

  it("says nothing when coverage matches what is recorded", () => {
    const { gained, lost } = compareToBaseline({
      baseline,
      coverage: coverageOf(perPage),
      counted: {},
      fingerprint: {},
    });

    expect(gained).toEqual([]);
    expect(lost).toEqual([]);
  });
});

describe("isModule reads the tree, not the text", () => {
  const cases = [
    [
      '// dynamically import("nextly")\nconst a = { b: 1 };',
      false,
      "a mention in a comment",
    ],
    ['const s = "import(x)";', false, "a mention in a string"],
    ['const nx = await import("nextly");', true, "a real dynamic import"],
    ['const c = require("crypto");', true, "a require call"],
    ["registry.require(thing);", false, "a property access named require"],
    ['import x from "nextly";', true, "a declaration"],
    ["export const a = 1;", true, "an export modifier"],
    ["export default {};", true, "an export assignment"],
    ['export { a } from "m";', true, "a re-export"],
    ["const a = 1;", false, "a plain fragment"],
  ];

  for (const [code, want, what] of cases) {
    it(`answers ${String(want)} for ${what}`, () => {
      expect(isModule(code)).toBe(want);
    });
  }

  it("differs from the text pattern it replaced", () => {
    // The control. A pattern cannot tell a call from a mention, so a comment
    // made a fragment look like a module and the audit compiled a block it
    // deliberately excludes.
    const mention = '// dynamically import("nextly")\nconst a = { b: 1 };';
    expect(/(?:^|[^.\w])import\s*\(/m.test(mention)).toBe(true);
    expect(isModule(mention)).toBe(false);
  });
});

describe("declaredNamesIn under the right grammar", () => {
  const code = [
    "const id = <T>(x: T) => x;",
    'import { defineConfig } from "nextly";',
  ].join("\n");

  it("keeps the imports of a .ts sample that TSX would misparse", () => {
    // `<T>(x: T) => x` is a generic arrow in .ts and an unclosed element in
    // .tsx. Parsing a .ts sample as TSX yields a recovery tree that drops every
    // import after it, so the names went missing while the fence still
    // compiled, and a later fence using one was reported as undefined.
    expect(declaredNamesIn(code, "ts").sort()).toEqual(["defineConfig", "id"]);
    // The control: the grammar this used unconditionally loses the import.
    expect(declaredNamesIn(code, "tsx")).toEqual(["id"]);
  });
});

describe("declaredNamesIn on a sample that parses", () => {
  // Each sample is a program the text reading gets wrong about one name, which
  // the control shows: a slash after `!` that a later slash on the line makes
  // look like a regular expression, an apostrophe in JSX text read as opening
  // a string, and a declaration written inside a top-level template literal.
  it.each([
    [
      "function f(value: number) { const x = (value! / 2) / 3; }\nconst pageValue = 1;",
      ["f", "pageValue"],
      "pageValue",
    ],
    [
      "function f() { return <p>Don't</p>; }\nconst pageValue = 1;",
      ["f", "pageValue"],
      "pageValue",
    ],
    ["const doc = `\nconst ghost = 1;\n`;", ["doc"], "ghost"],
  ])(
    "reads its top-level declarations from the parse: %s",
    (code, names, misread) => {
      expect(declaredNamesIn(code).sort()).toEqual(names);
      // The control: the top-level text has the name exactly when the program
      // does not declare it there.
      expect(new RegExp(`\\b${misread}\\b`).test(topLevelOnly(code))).toBe(
        !names.includes(misread)
      );
    }
  );

  it("reads every binding of a pattern and which names are values", () => {
    const code = [
      "const { a, b: { c }, ...rest } = obj;",
      "export default function Shown() {}",
      "interface Shape {}",
      "enum Mode { A }",
    ].join("\n");

    expect(declaredNamesIn(code).sort()).toEqual(
      ["Mode", "Shape", "Shown", "a", "c", "rest"].sort()
    );
    expect(declaredValuesIn(code).sort()).toEqual(
      ["Shown", "a", "c", "rest"].sort()
    );
  });
});

describe("unaccountedFor", () => {
  const complete = {
    total: 10,
    real: 4,
    continued: 2,
    readerFiles: 2,
    readerNames: 0,
    uninstalled: 1,
    implicitAny: 1,
  };

  it("is zero when every diagnostic went somewhere", () => {
    expect(unaccountedFor(complete)).toBe(0);
  });

  it("counts what a forgotten bucket would leave behind", () => {
    // The case this exists for: a future bucket reported to the console and
    // left out of both the findings and the set-aside list.
    expect(unaccountedFor({ ...complete, uninstalled: 0 })).toBe(1);
  });

  it("would not have noticed with a surplus term in the sum", () => {
    // Why the comparison is exact rather than "at least". Adding a term that
    // is not part of the partition, as counting the whole set-aside list did,
    // lets a missing bucket hide behind it.
    const withSurplus = {
      ...complete,
      uninstalled: 0,
      real: complete.real + 1,
    };
    expect(unaccountedFor(withSurplus)).toBe(0);
  });
});

describe("unterminatedFences and closing lines", () => {
  it("does not accept a delimiter carrying attributes as a closer", () => {
    // ```` ```{.foo} ```` has an empty language capture, so checking only that
    // capture treated it as a closer. `extractFrom` rejects the same line,
    // because a closing fence may hold only the delimiter and whitespace, so
    // the sample went neither extracted nor reported.
    const page = ["```ts", "const a = 1;", "```{.foo}", "", "prose"].join("\n");

    expect(unterminatedFences(page)).toEqual(["```ts"]);
    expect(extractFrom("markdown-dir", page, "d.mdx")).toEqual([]);
  });

  it("still accepts a plain closer, and one with trailing whitespace", () => {
    expect(
      unterminatedFences(["```ts", "const a = 1;", "```", ""].join("\n"))
    ).toEqual([]);
    expect(
      unterminatedFences(["```ts", "const a = 1;", "```   ", ""].join("\n"))
    ).toEqual([]);
  });
});

describe("isModule answers as TypeScript decides a file is a module", () => {
  it("compiles a fence whose only module syntax is import.meta", () => {
    // TypeScript calls a file with `import.meta` a module, so the compiler that
    // would compile this fence treats it as one. A list of declaration kinds
    // read it as a fragment.
    const code = "const here = import.meta.url;\nconsole.log(here);\n";
    expect(isModule(code, "ts")).toBe(true);
  });

  it("leaves a namespace alias alone, and loads through an import equals", () => {
    // `import A = N.M` names an existing namespace rather than loading a
    // module, and TypeScript does not call the file a module for it; the
    // `require` form loads one, and it does.
    expect(isModule("import A = N.M;\n", "ts")).toBe(false);
    expect(isModule('import fs = require("node:fs");\n', "ts")).toBe(true);
    expect(isModule("const a = 1;\nexport = a;\n", "ts")).toBe(true);
  });

  it("does not take top-level await for module syntax", () => {
    // The parser's own "has module syntax" counts top-level `await`, which
    // TypeScript does not, and the Direct API pages are full of fragments that
    // await a call. Read that way, sixty of them became modules.
    const code = "const posts = await nextly.find({ collection: 'posts' });\n";
    expect(isModule(code, "ts")).toBe(false);
    expect(parseSample(code, "ts").module.hasModuleSyntax).toBe(true);
  });

  it("reads a fence that does not parse as declaring and loading nothing", () => {
    // The parser answers a syntax error with an empty program, not a partial
    // one, so a placeholder fragment is a fragment.
    const code = 'import { a } from "b";\nconst c = { ... };\n';
    expect(parseSample(code, "ts").program.body).toEqual([]);
    expect(isModule(code, "ts")).toBe(false);
  });

  it("still answers for the cases the list got right", () => {
    // The control on the control: a predicate that answered false to
    // everything would satisfy two of the three assertions above.
    expect(isModule('import x from "nextly";', "ts")).toBe(true);
    expect(isModule("export const a = 1;", "ts")).toBe(true);
    expect(isModule("const a = 1;", "ts")).toBe(false);
  });
});

describe("rebaseContextDiagnostics accounts for every line", () => {
  const prependedByOrigin = new Map([["docs/p.mdx#3", 4]]);
  const at = (lineNo, message) => `docs/p.mdx#3:${String(lineNo)}  ${message}`;

  it("returns a diagnostic about a pasted declaration instead of dropping it", () => {
    // Line 2 is inside the four prepended lines, and the message is neither an
    // artefact of pasting nor an implicit any. Only the origin used to come
    // back: the report named the sample unchecked and the line itself reached
    // nothing the gate compares, so a fence could stop being checked while
    // every number stood still.
    const line = at(2, "error TS2304: Cannot find name 'PluginDefinition'.");
    const result = rebaseContextDiagnostics({
      lines: [line],
      prependedByOrigin,
    });
    expect(result.contextOnly).toEqual([line]);
    expect([...result.unresolvedInContext]).toEqual(["docs/p.mdx#3"]);
    // The control: it is still not rebased onto the reader's page, because it
    // belongs to a block that is not the one being reported.
    expect(result.lines).toEqual([]);
  });

  it("puts every line in exactly one bucket", () => {
    const lines = [
      at(1, "error TS2300: Duplicate identifier 'adapter'."),
      at(2, "error TS7006: Parameter 'doc' implicitly has an 'any' type."),
      at(3, "error TS2304: Cannot find name 'PluginDefinition'."),
      at(9, "error TS2551: Property 'connectTypo' does not exist."),
    ];
    const result = rebaseContextDiagnostics({ lines, prependedByOrigin });
    const partitioned =
      result.lines.length +
      result.artefacts.length +
      result.implicitAnyInContext.length +
      result.contextOnly.length;
    expect(partitioned).toBe(lines.length);
    // Named, not just counted: four equal totals can be reached by putting two
    // lines in one bucket and none in another.
    expect(result.artefacts).toHaveLength(1);
    expect(result.implicitAnyInContext).toHaveLength(1);
    expect(result.contextOnly).toHaveLength(1);
    expect(result.lines).toHaveLength(1);
    // The one past the prepended region is the reader's, rebased onto their
    // own line numbering.
    expect(result.lines[0]).toContain("docs/p.mdx#3:5");
  });
});

describe("a fence whose only module syntax is a namespace export", () => {
  const namespaceOnly =
    "export as namespace Nextly;\ndeclare const a: number;\n";

  it("stays a fragment", () => {
    expect(isModule(namespaceOnly, "ts")).toBe(false);
  });

  it("is not invisible, because an uncompiled fence still counts as a sample", () => {
    // The reason the line above is deliberate rather than a hole. Coverage is
    // ratcheted per page in both directions, so a page that gains a fence the
    // gate cannot compile fails on its sample count until somebody rewrites the
    // baseline. Asserted through the comparison the gate actually runs.
    const coverage = {
      files: ["docs/a.mdx"],
      samples: 2,
      compiled: 1,
      perPage: { "docs/a.mdx": { samples: 2, compiled: 1 } },
    };
    const baseline = {
      coverage: { pages: 1, samples: 1, compiled: 1 },
      samplesPerPage: { "docs/a.mdx": { samples: 1, compiled: 1 } },
      counted: {},
      findings: {},
    };
    const { gained } = compareToBaseline({
      baseline,
      coverage,
      counted: {},
      fingerprint: {},
    });
    expect(gained.join("\n")).toContain("samples was 1, now 2");
  });

  it("would be counted as compiled while checking nothing, if it were compiled", () => {
    // The other half of the reason. `compileOnce` runs with `skipLibCheck`,
    // under which a declaration file's body reports nothing at all, and it
    // appends `export {}` to every sample, which makes a namespace-only
    // declaration file valid and erases the one error a reader would meet.
    const broken = "export interface Thing { a: NoSuchTypeAnywhere }\n";
    const asScript = compile(
      [{ file: "docs/a.mdx", index: 0, lang: "ts", meta: "", code: broken }],
      "test-script-checks"
    );
    expect(asScript.join("\n")).toContain("TS2304");
    // The control: the same body under the options a declaration file would get
    // is silent, so "compiled" would not mean "checked".
    const dir = mkdtempSync(join(tmpdir(), "declaration-probe-"));
    try {
      writeFileSync(join(dir, "probe.d.ts"), `${broken}\nexport {};\n`);
      writeFileSync(
        join(dir, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            noEmit: true,
            strict: true,
            skipLibCheck: true,
            target: "es2022",
            lib: ["es2022"],
            types: [],
          },
          files: ["probe.d.ts"],
        })
      );
      expect(compileWithTsc(["-p", join(dir, "tsconfig.json")], dir)).toEqual(
        []
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("compiling the samples on the compiler's command line", () => {
  const sample = (index, code) => ({
    file: "docs/a.mdx",
    index,
    lang: "ts",
    meta: "",
    code,
  });

  it("still type-checks the other samples when one does not parse", () => {
    // tsc reports only parse errors while any file fails to parse, so one
    // malformed block would hide every type error on every other page. The
    // run is repeated without it; reading the first run as complete reports
    // the parse error alone.
    const reported = compile(
      [sample(0, "const broken = ;"), sample(1, 'const wrong: number = "x";')],
      "test-parse-and-type"
    ).join("\n");
    expect(reported).toContain("docs/a.mdx#0:1  error TS1109");
    expect(reported).toContain("docs/a.mdx#1:1  error TS2322");
  });

  it("writes a message chain on one line, each step at its depth", () => {
    // The baseline's identities are read from this text, so it must say what
    // the compiler API's flattened message said: a step keeps its indentation.
    const reported = compile(
      [sample(0, "const f: (x: number) => void = (x: string) => {};")],
      "test-chain"
    ).join("\n");
    expect(reported).toContain(
      "is not assignable to type '(x: number) => void'.   Types of parameters 'x' and 'x' are incompatible.     Type 'number' is not assignable to type 'string'."
    );
  });
});

describe("withEarlierContext says which fence each pasted line came from", () => {
  const page = [
    {
      file: "docs/p.mdx",
      index: 0,
      lang: "ts",
      code: "const first = 1;\nconst unused = 2;",
    },
    { file: "docs/p.mdx", index: 1, lang: "ts", code: "const second = first;" },
    { file: "docs/p.mdx", index: 2, lang: "ts", code: "console.log(second);" },
  ];

  it("maps a prepended line back to its block and that block's own numbering", () => {
    const rebuilt = withEarlierContext(page[2], ["second"], page);
    // Both earlier blocks are pulled in: the nearest one declares `second`, and
    // it needs `first` from the one before it.
    expect(rebuilt.pastedFrom.map(r => r.origin)).toEqual([
      "docs/p.mdx#0",
      "docs/p.mdx#1",
    ]);
    // Block 0 has two lines, then the join's blank line, so block 1 starts on
    // line 4 of the prefix.
    expect(rebuilt.pastedFrom[0]).toMatchObject({ from: 1, to: 2 });
    expect(rebuilt.pastedFrom[1]).toMatchObject({ from: 4, to: 4 });
    // The control: the ranges have to describe the prefix that was actually
    // built, not an assumed one.
    expect(rebuilt.code.split("\n").slice(0, 4)).toEqual([
      "const first = 1;",
      "const unused = 2;",
      "",
      "const second = first;",
    ]);
  });

  it("reports a diagnostic in the pasted region against the block that made it", () => {
    const rebuilt = withEarlierContext(page[2], ["second"], page);
    const result = rebaseContextDiagnostics({
      lines: ["docs/p.mdx#2:4  error TS2304: Cannot find name 'first'."],
      prependedByOrigin: new Map([["docs/p.mdx#2", rebuilt.prependedLines]]),
      pastedFromByOrigin: new Map([["docs/p.mdx#2", rebuilt.pastedFrom]]),
    });
    // Line 4 of the rebuilt file is line 1 of block 1.
    expect(result.contextOnly).toEqual([
      "docs/p.mdx#1:1  error TS2304: Cannot find name 'first'.",
    ]);
    // The control: without the ranges it can only report the fence that
    // inherited the declaration, which is not the one with the problem.
    const unattributed = rebaseContextDiagnostics({
      lines: ["docs/p.mdx#2:4  error TS2304: Cannot find name 'first'."],
      prependedByOrigin: new Map([["docs/p.mdx#2", rebuilt.prependedLines]]),
    });
    expect(unattributed.contextOnly).toEqual([
      "docs/p.mdx#2:4  error TS2304: Cannot find name 'first'.",
    ]);
  });
});

describe("contextOnlyWorthRecording deduplicates on identity", () => {
  const missingFoo = (origin, line) =>
    `${origin}:${String(line)}  error TS2304: Cannot find name 'Foo'.`;

  it("keeps a diagnostic another page happens to share a message with", () => {
    // The defect this replaced: the first pass was searched by message text
    // alone, across the whole corpus, so an unrelated page saying the same
    // thing silently swallowed a real context diagnostic. `Cannot find name`
    // is the commonest message in this corpus, so the collision is the rule
    // rather than the exception.
    const contextOnly = [missingFoo("docs/a.mdx#1", 3)];
    const firstPass = [missingFoo("docs/elsewhere.mdx#7", 12)];

    expect(contextOnlyWorthRecording({ contextOnly, firstPass })).toEqual(
      contextOnly
    );
    // The control: matched the old way, this one disappears.
    const messageOf = line => line.split("  ").slice(1).join("  ");
    expect(
      new Set(firstPass.map(messageOf)).has(messageOf(contextOnly[0]))
    ).toBe(true);
  });

  it("drops one the same fence already reported", () => {
    // A pasted block that was itself a module was compiled and judged on its
    // own, so the recompile saying it again adds nothing.
    const contextOnly = [missingFoo("docs/a.mdx#1", 3)];
    const firstPass = [missingFoo("docs/a.mdx#1", 3)];
    expect(contextOnlyWorthRecording({ contextOnly, firstPass })).toEqual([]);
  });

  it("does not confuse the same sample on two pages", () => {
    // `identityOf` returns `<content key> <message>`, which the baseline scopes
    // by storing it under a page. Used on its own as a key it makes one sample
    // copied onto two pages one diagnostic, so an unrelated page reporting the
    // same thing for the same code would swallow this one.
    const contextOnly = [missingFoo("docs/a.mdx#1", 3)];
    const firstPass = [missingFoo("docs/elsewhere.mdx#1", 9)];
    expect(contextOnlyWorthRecording({ contextOnly, firstPass })).toEqual(
      contextOnly
    );
    // The control: the two really do share an identity, so only the page
    // separates them.
    const sameSample = new Map([
      ["docs/a.mdx#1", "@aaaaaaaaaaaa"],
      ["docs/elsewhere.mdx#1", "@aaaaaaaaaaaa"],
    ]);
    expect(identityOf(contextOnly[0], sameSample)).toBe(
      identityOf(firstPass[0], sameSample)
    );
  });

  it("keeps two occurrences in one fence as two", () => {
    // `identityOf` drops the line number on purpose, so a finding that moves
    // down a fence stays the same finding. As a dedup key that is wrong: one
    // fence saying `Cannot find name 'Foo'` on two lines is two occurrences,
    // and the fingerprint downstream counts occurrences, so collapsing them
    // meant a second identical error moved nothing the gate compares.
    const contextOnly = [
      missingFoo("docs/a.mdx#1", 3),
      missingFoo("docs/a.mdx#1", 7),
    ];
    expect(contextOnlyWorthRecording({ contextOnly, firstPass: [] })).toEqual(
      contextOnly
    );
    // The control: the two really do share a baseline identity, so only the
    // location separates them.
    const oneSample = new Map([["docs/a.mdx#1", "@aaaaaaaaaaaa"]]);
    expect(identityOf(contextOnly[0], oneSample)).toBe(
      identityOf(contextOnly[1], oneSample)
    );
  });

  it("records a block pasted into several continuations once", () => {
    const contextOnly = [
      missingFoo("docs/a.mdx#1", 3),
      missingFoo("docs/a.mdx#1", 3),
    ];
    expect(
      contextOnlyWorthRecording({ contextOnly, firstPass: [] })
    ).toHaveLength(1);
  });
});

// Which properties the audit reports, and on what the compiler's language
// server answers, is `deprecated-properties.test.mjs`'s question: the cases
// once asked of the checker here are asked of the server there, with the
// control that the compiler reports none of them itself.
describe("a sample that writes a property the API has deprecated", () => {
  it("refuses an audit that did not report its probe, or left a file unanswered", () => {
    const answered = { name: "old", start: 0, line: 1, note: "probe" };
    // Silence about the probe is an audit that could not answer, not a clean
    // corpus.
    expect(() =>
      deprecationsIn("/d", ["/d/a.ts"], "/d/probe.ts", () => ({
        "/d/a.ts": [],
        "/d/probe.ts": [],
      }))
    ).toThrow(/did not answer/);
    expect(() =>
      deprecationsIn("/d", ["/d/a.ts"], "/d/probe.ts", () => ({
        "/d/probe.ts": [answered],
      }))
    ).toThrow(/did not answer/);
    // The control: the same audit with the probe answered is read.
    expect(
      deprecationsIn("/d", ["/d/a.ts"], "/d/probe.ts", () => ({
        "/d/a.ts": [],
        "/d/probe.ts": [answered],
      }))
    ).toEqual([{ file: "/d/a.ts", found: [] }]);
  });

  it("is charged to its page with the deprecation's own note", () => {
    const code = [
      "interface Plugin {",
      "  /** @deprecated Prefer contributes.collections */",
      "  collections?: string[];",
      "  admin?: { order?: number };",
      "}",
      'export const p: Plugin = { collections: ["a"], admin: { order: 1 } };',
    ].join("\n");
    const lines = compile(
      [{ file: "docs/a.mdx", index: 0, lang: "ts", meta: "", code }],
      "test-deprecated"
    );
    expect(lines).toEqual([
      "docs/a.mdx#0:6  error TS6385: 'collections' is deprecated. Prefer contributes.collections",
    ]);
  }, 60_000);
});

describe("a missing name the reader owns", () => {
  // An explicit set, so these state the RULE rather than the workspace. Reading
  // the workspace here made them depend on whether a build had run: CI runs the
  // script suite before the build step, the set came back empty, and every name
  // read as the reader's.
  const exported = new Set(["Media", "Skeleton", "Nextly", "NextlyError"]);
  const owned = name => readerOwnedName(name, exported);

  it("sets aside a type the reader's own project declares", () => {
    // `nextly generate:types` writes these into a reader's project, and a
    // component is theirs to write. Nothing in this workspace can define one,
    // so a page mentioning it is not broken.
    for (const name of ["Posts", "Users", "Page", "MyCollection", "Chart"]) {
      expect(owned(name)).toBe(true);
    }
  });

  it("keeps a name this workspace actually exports", () => {
    // The case that decides the rule. `Media` and `Skeleton` look exactly like
    // the names above and are the opposite: both ARE exported, from `nextly`
    // and `@nextlyhq/ui`, so a sample using one without importing it is a
    // defect a reader meets. A rule keyed on the shape alone would have
    // silenced five findings in the current corpus.
    for (const name of ["Media", "Skeleton", "Nextly", "NextlyError"]) {
      expect(owned(name)).toBe(false);
    }
  });

  it("leaves a value alone, whatever it is called", () => {
    // The shape narrows the question to names a reader DECLARES. An undefined
    // `orderData` or a bare `a` is an example that was left unfinished, which
    // is a finding.
    for (const name of ["orderData", "where", "a", "getPostBySlug"]) {
      expect(owned(name)).toBe(false);
    }
  });

  it("differs from the shape rule it replaces", () => {
    // The control. Both halves are load-bearing and this shows which half each
    // name needs: the shape rule alone accepts `Media`, and the export rule
    // alone accepts `orderData`.
    const looksOwned = name => /^[A-Z][A-Za-z0-9]*$/.test(name);
    expect(looksOwned("Media")).toBe(true);
    expect(owned("Media")).toBe(false);
    expect(looksOwned("orderData")).toBe(false);
    expect(owned("orderData")).toBe(false);
  });
});

// The workspace's own export sets are held to names whose answer is known by
// `workspaceSetProblems` in check-doc-samples.mjs, which the gate runs before
// judging any page: the sets are read from the published declarations, and CI
// runs this suite before the build.

describe("a name this workspace does not export", () => {
  // Not exporting a name is not the same as the reader owning it, and treating
  // the two as one made the gate accept samples that are simply broken.

  it("reads a qualified constructor by the name it needs in scope", () => {
    // `new AWS.S3Client()` needs `AWS`, not `S3Client`: the constructor is
    // reached through a namespace, and the namespace is the import the sample
    // forgot. Reading only a bare identifier missed every one of these.
    expect(
      constructedInBlock("const s = new AWS.S3Client();", "AWS", "ts")
    ).toBe(true);
    expect(
      constructedInBlock("const s = new AWS.deep.S3();", "AWS", "ts")
    ).toBe(true);
    // Wrappers that change nothing about which binding has to be in scope.
    expect(
      constructedInBlock(
        "const s = new (AWS.S3Client as new () => object)();",
        "AWS",
        "ts"
      )
    ).toBe(true);
    expect(
      constructedInBlock("const s = new AWS!.S3Client();", "AWS", "ts")
    ).toBe(true);
    // The control: the qualifier is what has to be in scope, not the property.
    expect(
      constructedInBlock("const s = new AWS.S3Client();", "S3Client", "ts")
    ).toBe(false);
    expect(
      readerOwnedMention("AWS", "const s = new AWS.S3Client();", "ts")
    ).toBe(false);
  });

  it("reads a constructed name as a class the sample forgot to import", () => {
    // `nextly generate:types` writes types, and a reader authors components.
    // Neither is a thing you call `new` on, so a constructed name is a runtime
    // class the sample did not import.
    expect(
      constructedInBlock("const s = new S3Client({});", "S3Client", "ts")
    ).toBe(true);
    // The controls: the same name used as a value is not construction, and a
    // name the block never mentions cannot be constructed by it.
    expect(constructedInBlock("const s = [S3Client];", "S3Client", "ts")).toBe(
      false
    );
    expect(constructedInBlock("const s = new Date();", "S3Client", "ts")).toBe(
      false
    );
  });

  it("reads one of our own names with a letter wrong as a misspelling", () => {
    const exported = new Set([
      "NextlyError",
      "Skeleton",
      "User",
      "Post",
      "users",
    ]);
    expect(misspelledExport("NextlyEror", exported)).toBe(true);
    expect(misspelledExport("Skelton", exported)).toBe(true);
  });

  it("does not read a short name that merely collides as a misspelling", () => {
    // One edit is a wide net over short names, and it was catching the reader.
    // Each of these is a name someone would plausibly give a component, and
    // each sits one substitution from something this workspace exports.
    const exported = new Set(["POST", "Cast", "Card", "Form", "List", "Post"]);
    for (const name of ["Host", "Cost", "Past", "Cart", "Fork", "Last"]) {
      expect(misspelledExport(name, exported)).toBe(false);
    }
  });

  it("still reads a long enough name as a misspelling", () => {
    // The control for the test above: the rule has to stay able to say yes.
    const exported = new Set(["POST", "NextlyError", "Skeleton"]);
    expect(misspelledExport("NextlyEror", exported)).toBe(true);
    expect(misspelledExport("Skelton", exported)).toBe(true);
  });

  it("catches a typo made in the first characters", () => {
    // Length is the discriminator rather than a shared opening, which this
    // first tried. A shared opening also discards a mistake made at the start
    // of the word, so `NNextlyError` read as a name the reader had declared.
    const exported = new Set(["NextlyError"]);
    expect(misspelledExport("NNextlyError", exported)).toBe(true);
    expect(
      readerOwnedMention("NNextlyError", "const e: NNextlyError = x;", "ts", {
        names: exported,
        values: exported,
      })
    ).toBe(false);
  });

  it("does not read a plural or a capital as a misspelling", () => {
    // The two that decide the rule. A generated collection type is the plural
    // of a model this workspace exports, so `Users` sits one character from
    // `User` and `Posts` one from `Post`; and `Users` sits one capital from an
    // internal `users`. Those are the names the exemption exists for.
    const exported = new Set([
      "NextlyError",
      "Skeleton",
      "User",
      "Post",
      "users",
    ]);
    expect(misspelledExport("Users", exported)).toBe(false);
    expect(misspelledExport("Posts", exported)).toBe(false);
    expect(misspelledExport("Page", exported)).toBe(false);
  });

  it("asks the set it was given", () => {
    // The control for the ones above: an injectable set that failed to apply
    // would leave them reading the workspace and passing for the wrong reason.
    // Long enough to keep an opening, since a name that shares fewer than four
    // leading characters is not read as a misspelling at all.
    expect(misspelledExport("Zzzzy", new Set(["Zzzzz"]))).toBe(true);
    expect(misspelledExport("NextlyEror", new Set())).toBe(false);
  });
});

describe("a missing name in object shorthand", () => {
  // `{ Page }` is the same missing name as `Page`, and TypeScript reports it as
  // TS18004 rather than TS2304. Reading only TS2304 meant the same reader-owned
  // name was charged or set aside according to the punctuation around it.
  const shorthand = name =>
    `docs/x.mdx#0  #0:1  error TS18004: No value exists in scope for the ` +
    `shorthand property '${name}'. Either declare one or provide an initializer.`;
  const samples = [
    {
      file: "docs/x.mdx",
      index: 0,
      code: "export const components = { Page, baseUrl };",
      lang: "ts",
    },
  ];

  it("answers for both spellings, everywhere the answer is needed", () => {
    // One place, because three asked the same question and they drifted: the
    // classifier learned the shorthand first, then the rebuild, while the
    // survivor pass still read TS2304 alone. A rebased shorthand was dropped as
    // already-reported and its continuation stayed excused without ever having
    // been recompiled.
    expect(
      nameIn("docs/x.mdx#0  #0:1  error TS2304: Cannot find name 'Page'.")
    ).toBe("Page");
    expect(nameIn(shorthand("Page"))).toBe("Page");
    // The control: a diagnostic about something else names nothing missing, so
    // the two above are the pattern matching rather than the string.
    expect(
      nameIn(
        "docs/x.mdx#0  #0:1  error TS2322: Type 'a' is not assignable to type 'b'."
      )
    ).toBeUndefined();
  });

  it("hands a shorthand name to the rebuild like any other", () => {
    // A continuation is excused on the strength of being recompiled with the
    // declaration it inherited. Collecting only TS2304 names for that rebuild
    // excused a shorthand without ever recompiling it, so whatever the pasted
    // declaration would have revealed stayed behind an unresolved `any`.
    const collected = lines => [...namesToRebuild(lines).values()].flat();
    expect(collected([shorthand("Page")])).toEqual(["Page"]);
    // The control: the spelling this always collected still arrives, so the
    // assertion above is the new branch and not the old one.
    expect(
      collected(["docs/y.mdx#1  #1:1  error TS2304: Cannot find name 'Page'."])
    ).toEqual(["Page"]);
  });

  it("is read the way the same name is read anywhere else", async () => {
    const { readerNames, real } = await classifyDocDiagnostics({
      diagnostics: [shorthand("Page"), shorthand("baseUrl")],
      samples,
      exported: NOTHING_EXPORTED,
    });
    const named = lines => lines.map(l => /property '([^']+)'/.exec(l)[1]);
    // The reader's own component, set aside.
    expect(named(readerNames)).toEqual(["Page"]);
    // The separating control: a lowercase shorthand is an unfinished example,
    // and stays a finding, so this is a rule about ownership rather than a
    // blanket exemption for the syntax.
    expect(named(real)).toEqual(["baseUrl"]);
  });
});

describe("TypeScript 7's spellings of the same diagnostics", () => {
  const samples = [
    {
      file: "docs/x.mdx",
      index: 0,
      code: 'import "./generated/admin-imports";\nimport { Posts } from "./collections/Posts";\nexport const components = [MyCollection, baseUrl, Posts];',
      lang: "ts",
    },
  ];
  const at = rest => `docs/x.mdx#0  #0:1  error ${rest}`;

  it("reads a missing name with a spelling suggestion as the missing name", async () => {
    // TypeScript 7 adds "Did you mean" far more often, which turns TS2304 into
    // TS2552. Read as anything else, a reader's own name was charged or set
    // aside according to whether the compiler found a lookalike.
    const suggested = name =>
      at(`TS2552: Cannot find name '${name}'. Did you mean 'HTMLCollection'?`);
    expect(nameIn(suggested("MyCollection"))).toBe("MyCollection");
    const { readerNames, real } = await classifyDocDiagnostics({
      diagnostics: [suggested("MyCollection"), suggested("baseUrl")],
      samples,
      exported: NOTHING_EXPORTED,
    });
    const named = lines => lines.map(l => /name '([^']+)'/.exec(l)[1]);
    expect(named(readerNames)).toEqual(["MyCollection"]);
    // The control: a lowercase name is still an unfinished example.
    expect(named(real)).toEqual(["baseUrl"]);
  });

  it("reads an unresolved side-effect import of the reader's file as one, leaving the sample unchecked", async () => {
    // TypeScript 7 checks side-effect imports by default and reports TS2882,
    // where TypeScript 5 said nothing. It binds no names, but it can load
    // global or module augmentations, so the sample is unchecked exactly as
    // one with an unresolved import that binds is.
    const readAs = async line =>
      classifyDocDiagnostics({
        diagnostics: [line],
        samples,
        exported: NOTHING_EXPORTED,
      });
    for (const line of [
      at(
        "TS2882: Cannot find module or type declarations for side-effect import of './generated/admin-imports'."
      ),
      at(
        "TS2307: Cannot find module './collections/Posts' or its corresponding type declarations."
      ),
    ]) {
      const read = await readAs(line);
      expect(read.readerFiles).toEqual([line]);
      expect([...read.uncheckedSamples]).toEqual(["docs/x.mdx#0"]);
    }
    // The control: a diagnostic about something other than a module is no
    // reader file and leaves the sample checked.
    const other = await readAs(
      at("TS2322: Type 'string' is not assignable to type 'number'.")
    );
    expect(other.readerFiles).toEqual([]);
    expect([...other.uncheckedSamples]).toEqual([]);
  });
});

describe("a diagnostic whose block cannot be found", () => {
  it("keeps its finding rather than reading the name alone", () => {
    // Two of the three tests need the block, so answering from the name alone
    // was the permissive direction: a constructed name and a misspelled export
    // would both have been set aside there.
    expect(
      mentionIsReaderOwned("Posts", "docs/nope.mdx", 0, [], NOTHING_EXPORTED)
    ).toBe(false);
    // The control: with the block present the same name is the reader's, so
    // the line above is the fallback answering and not the rule.
    expect(
      mentionIsReaderOwned(
        "Posts",
        "docs/a.mdx",
        0,
        [
          {
            file: "docs/a.mdx",
            index: 0,
            code: "const c = [Posts];",
            lang: "ts",
          },
        ],
        NOTHING_EXPORTED
      )
    ).toBe(true);
  });
});

describe("how a block used a name", () => {
  it("tells a value position from a type position", () => {
    expect(usedOnlyAsValue("const a = [Media];", "Media", "ts")).toBe(true);
    expect(usedOnlyAsValue("declare const m: Media;", "Media", "ts")).toBe(
      false
    );
    // `typeof X` is written in a type position and reads X out of the VALUE
    // namespace, so it is a value use however it looks. This assertion used to
    // record the opposite.
    expect(usedOnlyAsValue("type X = typeof Media;", "Media", "ts")).toBe(true);
  });

  it("keeps the finding when a block uses the name both ways", () => {
    // The loud direction. Setting it aside would silence the type reference,
    // which is one a reader would meet.
    expect(usedOnlyAsValue("const m: Media = Media;", "Media", "ts")).toBe(
      false
    );
  });

  it("answers no for a name the block never mentions", () => {
    // The control for the two above: `mentioned` is load-bearing, so an absent
    // name cannot read as a value use.
    expect(usedOnlyAsValue("const a = 1;", "Media", "ts")).toBe(false);
  });
});

describe("the population includes package and template READMEs", () => {
  const samples = collectDocSamples();

  it("collects samples at all, so the checks below are not vacuous", () => {
    // The control. An absence assertion over a list that came back empty
    // passes perfectly, and this one reads the filesystem.
    expect(samples).not.toBeNull();
    expect(samples.length).toBeGreaterThan(100);
  });

  it("reads a README, which nothing compiled before", () => {
    // A README is the first code a reader copies: `check-docs-compile` reads
    // `docs/` and so did this gate, so package install and usage examples were
    // the only ones no gate had an opinion about. Named rather than counted,
    // because a count agrees with itself while the walk quietly stops
    // descending.
    const files = new Set(samples.map(s => s.file));
    expect(files).toContain("packages/nextly/README.md");
    expect(files).toContain("packages/plugin-sdk/README.md");
  });

  it("reads a TEMPLATE README too, which is a separate root", () => {
    // `templates/` is walked by its own loop, so a package README arriving
    // says nothing about whether templates do.
    const files = [...new Set(samples.map(s => s.file))];
    expect(files.some(f => f.startsWith("templates/"))).toBe(true);
  });

  it("still reads the docs pages, which the READMEs must not displace", () => {
    // The other direction. A collector rewritten to return only READMEs
    // satisfies both cases above and silently drops 51 pages of coverage.
    const files = [...new Set(samples.map(s => s.file))];
    expect(files.some(f => f.startsWith("docs/"))).toBe(true);
  });
});
