/**
 * The consumer-build check, against output modelled for each case it must
 * report and for a build it must let through.
 *
 * Two halves. The reader is given a chunk written the way Turbopack writes
 * one, with a source map encoded here, and must find each factory, the
 * modules its code maps to and what a loader fetches. The verdict is given a
 * package graph and an output, built from a passing pair by changing one
 * thing, and must name the kind each change breaks; every refusing case names
 * its kind, so a case that failed for another reason does not pass here.
 *
 * A real Turbopack build is not a fixture: `check:consumer-bundle` builds one.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  LEXICAL_PRODUCTION_TEXT,
  PLUGIN_PAGE_KEY,
  PLUGIN_PAGE_MARK,
  conditionPairs,
  consumerFindings,
  developmentTexts,
  lexicalDevelopmentTexts,
  mappedSegments,
  mapSources,
  outputIds,
  readChunk,
  partOf,
  registryReader,
  visitSize,
} from "./check-consumer-bundle.mjs";
import { gzipSync } from "node:zlib";

// ---------------------------------------------------------------------------
// Source maps written here
// ---------------------------------------------------------------------------

const BASE64 =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function vlq(value) {
  let rest = value < 0 ? (-value << 1) | 1 : value << 1;
  let out = "";
  do {
    let digit = rest & 31;
    rest >>>= 5;
    if (rest > 0) digit |= 32;
    out += BASE64[digit];
  } while (rest > 0);
  return out;
}

/**
 * A source map placing a segment at each `[offset, source]` of `code`, every
 * one mapped to line 0, column 0 of its source.
 */
function mapFor(code, sources, placed) {
  const lineStarts = [0];
  for (let at = 0; at < code.length; at++) {
    if (code[at] === "\n") lineStarts.push(at + 1);
  }
  const lines = lineStarts.map(() => []);
  for (const [at, source] of [...placed].sort((a, b) => a[0] - b[0])) {
    const line = lineStarts.findLastIndex(start => start <= at);
    lines[line].push({ column: at - lineStarts[line], source });
  }
  let previousSource = 0;
  const mappings = lines
    .map(segments => {
      let previousColumn = 0;
      return segments
        .map(({ column, source }) => {
          const fields = [
            column - previousColumn,
            source - previousSource,
            0,
            0,
          ];
          previousColumn = column;
          previousSource = source;
          return fields.map(vlq).join("");
        })
        .join(",");
    })
    .join(";");
  return { version: 3, sources, names: [], mappings };
}

/** The offset of each occurrence of `text` in `code`. */
function offsetsOf(code, text) {
  const found = [];
  for (
    let at = code.indexOf(text);
    at !== -1;
    at = code.indexOf(text, at + 1)
  ) {
    found.push(at);
  }
  return found;
}

/** How a chunk starts registering its modules; the script it names first is not read. */
const PUSH = "(globalThis.TURBOPACK||(globalThis.TURBOPACK=[])).push([void 0,";

describe("mappedSegments", () => {
  it("places each segment at its offset into the code, across lines", () => {
    const code = "ab\ncdé\nfg";
    const map = mapFor(
      code,
      ["one", "two"],
      [
        [1, 0],
        [4, 1],
        [8, 0],
      ]
    );
    expect(mappedSegments(code, map)).toEqual([
      { at: 1, source: "one" },
      { at: 4, source: "two" },
      { at: 8, source: "one" },
    ]);
  });

  // Turbopack writes an index map since Next.js 16.5: a plain map per module,
  // each at the offset its module starts. The same placements written as one
  // plain map and as two sections must read the same. The first section starts
  // mid-line, so its first line counts from that column and its second from
  // the start of the line; the second section starts a line of its own.
  it("reads an index map's sections at their offsets, as the same plain map reads", () => {
    const code = "xxAB\nCD\nEF";
    const plain = mapFor(
      code,
      ["one", "two"],
      [
        [2, 0],
        [3, 0],
        [6, 0],
        [9, 1],
      ]
    );
    const index = {
      version: 3,
      sources: [],
      sections: [
        {
          offset: { line: 0, column: 2 },
          map: mapFor(
            "AB\nCD\n",
            ["one"],
            [
              [0, 0],
              [1, 0],
              [4, 0],
            ]
          ),
        },
        {
          offset: { line: 2, column: 0 },
          map: mapFor("EF", ["two"], [[1, 0]]),
        },
      ],
    };
    const expected = [
      { at: 2, source: "one" },
      { at: 3, source: "one" },
      { at: 6, source: "one" },
      { at: 9, source: "two" },
    ];
    expect(mappedSegments(code, plain)).toEqual(expected);
    expect(mappedSegments(code, index)).toEqual(expected);
    // An index map names no sources of its own: they are its sections'.
    expect(mapSources(index)).toEqual(["one", "two"]);
    expect(mapSources(plain)).toEqual(["one", "two"]);
  });

  it("refuses a section that is an index map itself", () => {
    const nested = {
      version: 3,
      sections: [
        {
          offset: { line: 0, column: 0 },
          map: { version: 3, sections: [] },
        },
      ],
    };
    expect(() => mappedSegments("x", nested)).toThrow(/index map itself/);
  });
});

describe("readChunk", () => {
  const code =
    `${PUSH}11,e=>{let alpha=1;let beta=2;e.s(["a",0,alpha])},` +
    `[12,13,e=>{var t=e.i(11);let gamma=3;let delta=4;e.s(["g",0,gamma,"d",0,delta],13)}],` +
    `14,e=>{e.v(t=>Promise.all(["static/chunks/b.js","static/chunks/c.js"].map(t=>e.l(t))).then(()=>t(12)))}]);`;
  const sources = [
    "turbopack:///[project]/app/node_modules/@nextlyhq/admin/dist/a-AAAAAAAA.mjs",
    "turbopack:///[project]/app/node_modules/@nextlyhq/admin/dist/b-BBBBBBBB.mjs",
  ];
  const placed = [
    ...offsetsOf(code, "alpha").map(at => [at, 0]),
    ...offsetsOf(code, "beta").map(at => [at, 0]),
    // One segment of a's carried into the next factory, onto its import binding.
    [code.indexOf("var t"), 0],
    ...offsetsOf(code, "gamma").map(at => [at, 1]),
    ...offsetsOf(code, "delta").map(at => [at, 1]),
  ];
  const chunk = readChunk(
    "static/chunks/a.js",
    code,
    mapFor(code, sources, placed)
  );

  it("reads each factory under the ids it is registered by", () => {
    expect(chunk.factories.map(factory => factory.ids)).toEqual([
      [11],
      [12, 13],
      [14],
    ]);
  });

  it("names the sources a factory's code maps to, project-relative", () => {
    expect([...chunk.factories[0].sources]).toEqual([
      "app/node_modules/@nextlyhq/admin/dist/a-AAAAAAAA.mjs",
    ]);
    expect([...chunk.sources].sort()).toEqual([
      "app/node_modules/@nextlyhq/admin/dist/a-AAAAAAAA.mjs",
      "app/node_modules/@nextlyhq/admin/dist/b-BBBBBBBB.mjs",
    ]);
  });

  it("does not place a module in a factory by a lone segment", () => {
    expect([...chunk.factories[1].sources]).toEqual([
      "app/node_modules/@nextlyhq/admin/dist/b-BBBBBBBB.mjs",
    ]);
  });

  it("reads the id a merged factory gives each module's exports under", () => {
    expect(chunk.factories[1].modules).toEqual([
      {
        id: 13,
        sources: new Set([
          "app/node_modules/@nextlyhq/admin/dist/b-BBBBBBBB.mjs",
        ]),
      },
    ]);
    const output = { chunks: new Map([[chunk.name, chunk]]) };
    expect(
      outputIds(output, "app/node_modules/@nextlyhq/admin/dist/b-BBBBBBBB.mjs")
    ).toEqual([13]);
    expect(
      outputIds(output, "app/node_modules/@nextlyhq/admin/dist/a-AAAAAAAA.mjs")
    ).toEqual([11]);
  });

  it("reads what a loader fetches and the module it runs", () => {
    expect(chunk.factories[2].loader).toEqual({
      chunks: ["static/chunks/b.js", "static/chunks/c.js"],
      target: 12,
    });
    expect(chunk.factories[0].loader).toBeNull();
  });

  it("reads no loader where the promise runs something other than one module id", () => {
    const shapes = [
      `${PUSH}1,e=>{e.v(t=>Promise.all(["static/chunks/b.js"].map(t=>e.l(t))).then(()=>{t(12)}))}]);`,
      `${PUSH}1,e=>{e.v(t=>Promise.all(["static/chunks/b.js"].map(t=>e.l(t))).then(()=>t(12,13)))}]);`,
      `${PUSH}1,e=>{e.v(t=>Promise.all(["static/chunks/b.js"].map(t=>e.l(t))).then(()=>t("12")))}]);`,
      `${PUSH}1,e=>{e.v(t=>Promise.all(["static/chunks/b.js"].map(t=>e.l(t))).then(t(12)))}]);`,
    ];
    for (const shape of shapes) {
      const read = readChunk(
        "static/chunks/x.js",
        shape,
        mapFor(shape, [], [])
      );
      expect(read.factories[0].loader).toBeNull();
    }
  });

  it("reads a chunk that registers no modules as holding none", () => {
    const runtime = readChunk(
      "static/chunks/runtime.js",
      "(()=>{self.x=1})();",
      null
    );
    expect(runtime.factories).toEqual([]);
  });

  it("refuses a chunk that registers modules with no map to name them", () => {
    expect(() => readChunk("static/chunks/a.js", code, null)).toThrow(
      /no source map/
    );
  });

  // Turbopack 16.5 writes strict modules as a call returning their list,
  // ahead of the chunk's other modules. The factories inside it are read as
  // the ones beside it are, with their sources.
  it("reads the factories a strict-mode wrapper returns, and those after it", () => {
    const strict =
      `${PUSH}(()=>{"use strict";return[21,e=>{let alpha=1;let beta=2;e.s(["a",0,alpha])}]})(),` +
      `22,e=>{let gamma=3;let delta=4;e.s(["g",0,gamma])}]);`;
    const read = readChunk(
      "static/chunks/s.js",
      strict,
      mapFor(strict, sources, [
        ...offsetsOf(strict, "alpha").map(at => [at, 0]),
        ...offsetsOf(strict, "beta").map(at => [at, 0]),
        ...offsetsOf(strict, "gamma").map(at => [at, 1]),
        ...offsetsOf(strict, "delta").map(at => [at, 1]),
      ])
    );
    expect(read.factories.map(factory => factory.ids)).toEqual([[21], [22]]);
    expect([...read.factories[0].sources]).toEqual([
      "app/node_modules/@nextlyhq/admin/dist/a-AAAAAAAA.mjs",
    ]);
  });

  it("refuses a wrapper that does more than return the list", () => {
    const more = `${PUSH}(()=>{"use strict";self.x=1;return[21,e=>{}]})()]);`;
    expect(() =>
      readChunk("static/chunks/m.js", more, mapFor(more, [], []))
    ).toThrow(/something other than a module factory/);
  });

  // Each differs from the wrapper in one respect, so each is read as an
  // element in its own right, which is not a module factory.
  it.each([
    ["is passed an argument", `(a=>{"use strict";return[21,e=>{}]})(1)`],
    ["is not a function written in place", `wrap()`],
    ["has no block body", `(()=>[21,e=>{}])()`],
    ["throws the list", `(()=>{"use strict";throw[21,e=>{}]})()`],
    ["returns something other than a list", `(()=>{"use strict";return list})()`],
  ])("refuses a call that %s", (_, call) => {
    const chunk = `${PUSH}${call}]);`;
    expect(() =>
      readChunk("static/chunks/n.js", chunk, mapFor(chunk, [], []))
    ).toThrow(/something other than a module factory/);
  });
});

// ---------------------------------------------------------------------------
// The verdict
// ---------------------------------------------------------------------------

const ADMIN = "app/node_modules/@nextlyhq/admin";
const PLUGIN = "app/src/plugin/page.jsx";
const ROUTE = "/admin/[[...params]]";
const src = module => `${ADMIN}/dist/${module}`;
const DEVELOPMENT_TEXT = "indexPath: root is not a parent of child";

function chunk(name, factories, code = "") {
  return {
    name,
    factories,
    sources: new Set(factories.flatMap(factory => [...factory.sources])),
    code,
  };
}

function factory(ids, sources, loader = null) {
  return { ids, sources: new Set(sources), loader };
}

/**
 * A package with a shell of two modules and two pages that share a helper,
 * and an output that keeps all of it apart: the first load holds the shell,
 * the plugin page and a loader for each page, which fetches the page and the
 * shared helper.
 */
function passing() {
  const shell = ["index.mjs", "shared-SSSSSSSS.mjs"];
  const pkg = {
    shell: new Set(shell),
    routes: [
      {
        root: "page.a-AAAAAAAA.mjs",
        uses: new Set([...shell, "page.a-AAAAAAAA.mjs", "both-BBBBBBBB.mjs"]),
      },
      {
        root: "page.b-CCCCCCCC.mjs",
        uses: new Set([...shell, "page.b-CCCCCCCC.mjs", "both-BBBBBBBB.mjs"]),
      },
    ],
    modules: new Set([
      ...shell,
      "page.a-AAAAAAAA.mjs",
      "page.b-CCCCCCCC.mjs",
      "both-BBBBBBBB.mjs",
    ]),
  };
  const output = {
    chunks: new Map(
      [
        chunk("static/chunks/shell.js", [
          factory([1], [src("index.mjs")]),
          factory([2], [src("shared-SSSSSSSS.mjs")]),
          factory([3], [PLUGIN]),
          factory([4], [], {
            chunks: ["static/chunks/a.js", "static/chunks/both.js"],
            target: 10,
          }),
          factory([5], [], {
            chunks: ["static/chunks/b.js", "static/chunks/both.js"],
            target: 20,
          }),
        ]),
        chunk("static/chunks/a.js", [
          factory([10], [src("page.a-AAAAAAAA.mjs")]),
        ]),
        chunk("static/chunks/b.js", [
          factory([20], [src("page.b-CCCCCCCC.mjs")]),
        ]),
        chunk("static/chunks/both.js", [
          factory([30], [src("both-BBBBBBBB.mjs")]),
        ]),
        chunk("static/chunks/editor.js", [], `x("${LEXICAL_PRODUCTION_TEXT}")`),
      ].map(c => [c.name, c])
    ),
    firstLoads: new Map([[ROUTE, ["static/chunks/shell.js"]]]),
  };
  return {
    pkg,
    output,
    adminDir: ADMIN,
    registration: { rendered: PLUGIN_PAGE_MARK },
    developmentTexts: new Map([[DEVELOPMENT_TEXT, "lexical"]]),
    pinned: ["page.a", "page.b"],
  };
}

function kinds(input) {
  return consumerFindings(input).problems.map(problem => problem.kind);
}

/** Adds a factory, and the sources it holds, to one chunk of the output. */
function addFactory(input, name, ids, sources) {
  const target = input.output.chunks.get(name);
  target.factories.push(factory(ids, sources));
  for (const source of sources) target.sources.add(source);
}

describe("consumerFindings", () => {
  it("passes an output that keeps the shell and each route apart", () => {
    const result = consumerFindings(passing());
    expect(result.problems).toEqual([]);
    expect(result.counts).toMatchObject({
      onDemand: 2,
      pieces: 2,
      pinned: 2,
      shell: 2,
      modules: 5,
    });
    expect(result.routeNames).toEqual(["page.a", "page.b"]);
  });

  it("reports route code in the first load, naming whose code it is", () => {
    const input = passing();
    addFactory(
      input,
      "static/chunks/shell.js",
      [40],
      [src("page.a-AAAAAAAA.mjs")]
    );
    const { problems } = consumerFindings(input);
    const found = problems.find(p => p.kind === "shell-loads-route-code");
    expect(found?.message).toMatch(
      /holds page\.a-AAAAAAAA\.mjs.*code of page\.a/
    );
  });

  it("lets the first load hold the code of the kit areas the fixture plugin imports", () => {
    const input = passing();
    input.pkg.modules.add("kit/plugin-parts.mjs");
    input.pkg.modules.add("stepper-PPPPPPPP.mjs");
    input.pkg.closureOf = file =>
      new Set(
        file === "kit/plugin-parts.mjs"
          ? ["kit/plugin-parts.mjs", "stepper-PPPPPPPP.mjs"]
          : []
      );
    addFactory(
      input,
      "static/chunks/shell.js",
      [41],
      [src("kit/plugin-parts.mjs"), src("stepper-PPPPPPPP.mjs")]
    );
    input.record = {
      chunks: {
        "kit/plugin-parts.mjs": ["src/kit/plugin-parts.ts"],
        "stepper-PPPPPPPP.mjs": ["src/components/ui/stepper.tsx"],
      },
    };
    expect(kinds(input)).toEqual([]);
  });

  it("reports a part of the kit the fixture plugin does not import, naming it", () => {
    const input = passing();
    input.pkg.modules.add("media-MMMMMMMM.mjs");
    addFactory(
      input,
      "static/chunks/shell.js",
      [42],
      [src("media-MMMMMMMM.mjs")]
    );
    input.record = {
      chunks: {
        "media-MMMMMMMM.mjs": [
          "src/components/features/media-library/MediaLibrary.tsx",
        ],
      },
    };
    const { problems } = consumerFindings(input);
    const found = problems.find(
      p => p.kind === "first-load-holds-unimported-kit"
    );
    expect(found?.message).toMatch(
      /holds media-MMMMMMMM\.mjs, code of the media library/
    );
  });

  it("cannot judge the kit's areas without the build's record of its modules", () => {
    const input = passing();
    input.record = null;
    expect(kinds(input)).toContain("nothing-read");
  });

  it("reports a pinned route nothing loads on demand", () => {
    const input = passing();
    input.output.chunks.get("static/chunks/shell.js").factories.splice(3, 1);
    expect(kinds(input)).toEqual(["route-not-on-demand"]);
  });

  it("does not count a loader in a chunk the page never reaches", () => {
    const input = passing();
    const shell = input.output.chunks.get("static/chunks/shell.js");
    const [loader] = shell.factories.splice(3, 1);
    input.output.chunks.set(
      "static/chunks/orphan.js",
      chunk("static/chunks/orphan.js", [loader])
    );
    expect(kinds(input)).toEqual(["route-not-on-demand"]);
  });

  it("counts a loader in a chunk another loader fetches", () => {
    const input = passing();
    const shell = input.output.chunks.get("static/chunks/shell.js");
    const [loader] = shell.factories.splice(4, 1);
    input.output.chunks.get("static/chunks/a.js").factories.push(loader);
    const result = consumerFindings(input);
    expect(result.problems).toEqual([]);
    expect(result.counts.onDemand).toBe(2);
  });

  it("reports a pinned route the package no longer splits off", () => {
    const input = passing();
    input.pinned = [...input.pinned, "page.gone"];
    expect(kinds(input)).toEqual(["route-not-on-demand"]);
  });

  it("reports a route whose loader fetches another route's code", () => {
    const input = passing();
    addFactory(input, "static/chunks/b.js", [41], [src("page.a-AAAAAAAA.mjs")]);
    expect(kinds(input)).toContain("route-loads-foreign-code");
  });

  it("reports a module a direct visit fetches in two chunks", () => {
    const input = passing();
    addFactory(input, "static/chunks/b.js", [30], [src("both-BBBBBBBB.mjs")]);
    expect(kinds(input)).toEqual(["fetched-twice"]);
  });

  it("reports a module whose code sits in two modules of the output", () => {
    const input = passing();
    addFactory(
      input,
      "static/chunks/editor.js",
      [42],
      [src("shared-SSSSSSSS.mjs")]
    );
    expect(kinds(input)).toEqual(["module-runs-twice"]);
  });

  it("measures, and does not report, one module copied into two chunks", () => {
    const input = passing();
    addFactory(
      input,
      "static/chunks/editor.js",
      [30],
      [src("both-BBBBBBBB.mjs")]
    );
    const result = consumerFindings(input);
    expect(result.problems).toEqual([]);
    expect(result.copied).toEqual([{ module: "both-BBBBBBBB.mjs", count: 2 }]);
  });

  it("reports a registry that holds nothing for the plugin page", () => {
    const input = passing();
    input.registration = { rendered: null };
    const { problems } = consumerFindings(input);
    expect(problems.map(p => p.kind)).toEqual(["plugin-page-not-registered"]);
    expect(problems[0].message).toContain(
      `holds nothing under ${PLUGIN_PAGE_KEY}`
    );
  });

  it("reports a registry that holds another component under the key", () => {
    const input = passing();
    input.registration = { rendered: "something-else" };
    expect(kinds(input)).toEqual(["plugin-page-not-registered"]);
  });

  it("reports a registry it could not ask apart from one that said no", () => {
    const input = passing();
    input.registration = { error: "the probe gave no answer within 10 s" };
    expect(kinds(input)).toEqual(["registration-unread"]);
  });

  it("reports the workspace's admin bundled in place of the packed one", () => {
    const input = passing();
    addFactory(
      input,
      "static/chunks/editor.js",
      [43],
      ["packages/admin/dist/index.mjs"]
    );
    expect(kinds(input)).toEqual(["not-the-packed-package"]);
  });

  it("reports Lexical's development build, and an output with no Lexical to judge", () => {
    const input = passing();
    input.output.chunks.get("static/chunks/editor.js").code =
      `throw Error("${DEVELOPMENT_TEXT}")`;
    expect(kinds(input)).toEqual([
      "lexical-development-build",
      "lexical-unread",
    ]);
  });

  it("refuses to judge Lexical with no development text to look for", () => {
    const input = passing();
    input.developmentTexts = new Map();
    expect(kinds(input)).toEqual(["lexical-unread"]);
  });

  it("reports a module the packed package does not hold", () => {
    const input = passing();
    addFactory(
      input,
      "static/chunks/editor.js",
      [44],
      [src("stray-XXXXXXXX.mjs")]
    );
    expect(kinds(input)).toEqual(["unknown-module"]);
  });

  it("refuses an output it read nothing from", () => {
    const input = passing();
    input.pinned = [];
    input.output.firstLoads = new Map();
    for (const each of input.output.chunks.values()) {
      each.factories = [];
      each.sources = new Set();
    }
    const found = kinds(input);
    expect(found).toContain("nothing-read");
    expect(found).toContain("no-first-load");
  });
});

// ---------------------------------------------------------------------------
// Lexical's development-only texts
// ---------------------------------------------------------------------------

describe("developmentTexts", () => {
  const builds = [
    {
      from: "lexical",
      development:
        "function a(){throw Error(formatDev(`indexPath: root is not a parent of child ${1}`))}" +
        'const shared="a message both builds keep in full";' +
        'const short="too short";' +
        'const quoted="a message with a \\"quote\\" inside it";',
      production:
        'function a(){throw Error(formatProd(12))};const shared="a message both builds keep in full";',
    },
    {
      from: "@lexical/list",
      development: "const m=`ListItemNode must have a ListNode parent`;",
      production: "const m=0;",
    },
  ];

  it("keeps the text only a development build holds, with its package", () => {
    expect(developmentTexts(builds)).toEqual(
      new Map([
        ["indexPath: root is not a parent of child ", "lexical"],
        ["ListItemNode must have a ListNode parent", "@lexical/list"],
      ])
    );
  });

  it("drops a text any production build holds, not only its own", () => {
    const withShared = [
      ...builds,
      {
        from: "@lexical/table",
        development: "",
        production: "x=`ListItemNode must have a ListNode parent`",
      },
    ];
    expect([...developmentTexts(withShared).keys()]).toEqual([
      "indexPath: root is not a parent of child ",
    ]);
  });

  /*
   * Against the Lexical this package installs: the texts are read from its
   * real development builds, so a release that rewords them moves them here.
   * Each package the admin bundles that has development-only messages must
   * contribute; one missing from the result would go unrecognised.
   */
  it("reads the installed Lexical's development builds, its packages' own included", () => {
    const texts = lexicalDevelopmentTexts();
    const from = new Set(texts.values());
    expect(texts.get("indexPath: root is not a parent of child")).toBe(
      "lexical"
    );
    // @lexical/html is not named by the admin: lexical's packages depend on
    // it, so it is found only by following their own dependencies.
    for (const name of [
      "lexical",
      "@lexical/list",
      "@lexical/table",
      "@lexical/extension",
      "@lexical/html",
    ]) {
      expect(from).toContain(name);
    }
  });
});

describe("conditionPairs", () => {
  it("pairs each development build with its production build from the exports map, once", () => {
    // Shaped as Lexical publishes since 0.51: `.js` builds, every subpath
    // also exported under a `.js` alias naming the same files.
    const exportsField = {
      ".": {
        types: "./dist/index.d.ts",
        development: "./dist/Lexical.dev.js",
        production: "./dist/Lexical.prod.js",
        default: "./dist/Lexical.js",
      },
      "./Extension": {
        development: "./dist/LexicalExtension.dev.js",
        production: "./dist/LexicalExtension.prod.js",
      },
      "./Extension.js": {
        development: "./dist/LexicalExtension.dev.js",
        production: "./dist/LexicalExtension.prod.js",
      },
      // Nested under another condition, as other packages write theirs.
      "./nested": {
        import: {
          development: "./dist/Nested.dev.js",
          production: "./dist/Nested.prod.js",
        },
      },
      // A subpath with only one of the two conditions has no pair to compare.
      "./only-default": { default: "./dist/Only.js" },
    };
    expect(conditionPairs(exportsField)).toEqual([
      {
        development: "./dist/Lexical.dev.js",
        production: "./dist/Lexical.prod.js",
      },
      {
        development: "./dist/LexicalExtension.dev.js",
        production: "./dist/LexicalExtension.prod.js",
      },
      {
        development: "./dist/Nested.dev.js",
        production: "./dist/Nested.prod.js",
      },
    ]);
  });

  it("finds nothing in a package with no exports map", () => {
    expect(conditionPairs(undefined)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The registry's reader, as the package publishes it
// ---------------------------------------------------------------------------

describe("registryReader", () => {
  function packageWith(entry) {
    const dir = mkdtempSync(join(tmpdir(), "nx-registry-reader-"));
    mkdirSync(join(dir, "dist", "lib", "plugins"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        exports: {
          "./lib/component-registry": {
            import: "./dist/lib/plugins/component-registry.mjs",
          },
        },
      })
    );
    writeFileSync(
      join(dir, "dist", "lib", "plugins", "component-registry.mjs"),
      entry
    );
    return dir;
  }

  it("follows the published entry to the minified module and its export name", () => {
    const dir = packageWith(
      'export{c as registerComponents,r as getComponent}from"../../component-registry-AAAA.mjs";'
    );
    try {
      expect(registryReader(dir)).toEqual({
        module: "component-registry-AAAA.mjs",
        name: "r",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses an entry that does not export the reader", () => {
    const dir = packageWith(
      'export{c as registerComponents}from"../../a.mjs";'
    );
    try {
      expect(() => registryReader(dir)).toThrow(/does not export getComponent/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("visitSize", () => {
  const ADMIN_DIR = "app/node_modules/@nextlyhq/admin";

  it("names whose code a module is, by its sources", () => {
    expect(partOf(new Set([`${ADMIN_DIR}/dist/index.mjs`]), ADMIN_DIR)).toBe(
      "admin"
    );
    expect(partOf(new Set(["packages/ui/dist/button.mjs"]), ADMIN_DIR)).toBe(
      "@nextlyhq/ui"
    );
    expect(
      partOf(
        new Set([
          "node_modules/.pnpm/react-dom@19.3.0/node_modules/react-dom/cjs/x.js",
        ]),
        ADMIN_DIR
      )
    ).toBe("react and next");
    expect(
      partOf(new Set(["node_modules/next/dist/client/x.js"]), ADMIN_DIR)
    ).toBe("react and next");
    expect(
      partOf(new Set(["node_modules/lucide-react/dist/x.js"]), ADMIN_DIR)
    ).toBe("other");
  });

  it("shares each chunk's gzipped size between its modules by their bytes, the rest to the runtime", () => {
    const code = "a".repeat(600) + "b".repeat(300) + "c".repeat(100);
    const output = {
      chunks: new Map([
        [
          "static/chunks/one.js",
          {
            code,
            factories: [
              { bytes: 600, sources: new Set([`${ADMIN_DIR}/dist/a.mjs`]) },
              { bytes: 300, sources: new Set(["packages/ui/dist/b.mjs"]) },
            ],
          },
        ],
      ]),
    };
    const size = visitSize(
      output,
      ["static/chunks/one.js", "static/chunks/one.js"],
      ADMIN_DIR
    );
    const zipped = gzipSync(code).length;
    expect(size).toMatchObject({ chunks: 1, bytes: 1000, gzipped: zipped });
    expect(size.parts.admin).toBeCloseTo(zipped * 0.6);
    expect(size.parts["@nextlyhq/ui"]).toBeCloseTo(zipped * 0.3);
    expect(size.parts["react and next"]).toBeCloseTo(zipped * 0.1);
    expect(size.parts.other).toBe(0);
  });
});
