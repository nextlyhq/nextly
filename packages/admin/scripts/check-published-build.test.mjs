/**
 * The check on what the admin publishes, against small packages built for each
 * case it must refuse and for the ones it must let through.
 *
 * Every refusing case names the kind it expects, so a check that failed for
 * another reason, such as a fixture it could not read, does not pass here.
 * The package a real development-mode build produces is not a fixture: CI
 * builds one and runs the check on it with `--must-fail-with`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  DEVELOPER_TOOLS_MARKER,
  ERROR_DETAIL_TEXTS,
  checkPublishedBuild,
  exportTargets,
  unreported,
} from "./check-published-build.mjs";

const made = [];

afterEach(() => {
  for (const directory of made.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** A package directory holding these files, named with `/`. */
function packageOf(files) {
  const directory = mkdtempSync(join(tmpdir(), "nx-published-build-"));
  made.push(directory);
  for (const [name, content] of Object.entries(files)) {
    const path = join(directory, ...name.split("/"));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return directory;
}

const MANIFEST = JSON.stringify({
  name: "fixture",
  exports: {
    ".": {
      types: "./dist/index.d.ts",
      import: "./dist/index.mjs",
      default: "./dist/index.mjs",
    },
    "./style.css": "./dist/style.css",
  },
});

/** The builder's addresses, as a source would give them: the first begins the second. */
const ADDRESSES = ["/admin/builder/things", "/admin/builder/things/new"];

/** An unminified build: the addresses are an object of constants beside the table. */
const CONSTANTS = `const R = { DASHBOARD: "/admin", BUILDER_LIST: "/admin/builder/things", BUILDER_NEW: "/admin/builder/things/new" };`;

const ROUTE_TABLE = `const table = {
  [R.DASHBOARD]: { component: Dashboard },
  [R.BUILDER_LIST]: { component: List, requiresBuilder: true },
  [R.BUILDER_NEW]: { component: lazy(() => import("./builder-new.mjs")), requiresBuilder: true },
};`;

/** What a correct build's entry does: a route table, and a stream opened only on request. */
const ENTRY = `${CONSTANTS}
${ROUTE_TABLE}
export function enableDevReload() {
  return new EventSource(window.location.origin + "/admin/api/dev-reload");
}
export { table };`;

/** A correct package, with any files replaced or added. */
function correctPackage(overrides = {}) {
  return packageOf({
    "package.json": MANIFEST,
    "dist/index.d.ts": "export {};",
    "dist/index.mjs": ENTRY,
    "dist/builder-new.mjs": "export default function BuilderNew() {}",
    "dist/style.css": ".nextly-admin{}",
    ...overrides,
  });
}

const check = directory => checkPublishedBuild(directory, ADDRESSES);

async function kindsFor(directory) {
  const { problems } = await check(directory);
  return problems.map(problem => problem.kind);
}

describe("exportTargets", () => {
  it("reads a bare string, and conditions nested under an entry", () => {
    expect(exportTargets("./dist/a.mjs")).toEqual([
      { entry: ".", target: "dist/a.mjs" },
    ]);
    expect(
      exportTargets({
        ".": { types: "./dist/a.d.ts", import: { default: "./dist/a.mjs" } },
        "./b": "./dist/b.mjs",
      })
    ).toEqual([
      { entry: ".", target: "dist/a.d.ts" },
      { entry: ".", target: "dist/a.mjs" },
      { entry: "./b", target: "dist/b.mjs" },
    ]);
  });

  it("reads a manifest with no export map as naming nothing", () => {
    expect(exportTargets(undefined)).toEqual([]);
  });
});

describe("a correct package", () => {
  it("passes, and counts the modules it reached", async () => {
    const result = await check(correctPackage());
    expect(result.problems).toEqual([]);
    expect(result.modules).toBe(2);
  });

  it("passes while holding the developer tools in a chunk nothing imports", async () => {
    const directory = correctPackage({
      "dist/orphan.mjs": `export const panel = "${DEVELOPER_TOOLS_MARKER}parent-container";`,
    });
    expect(await kindsFor(directory)).toEqual([]);
  });

  it("passes when the mode is left to the application and production drops the rest", async () => {
    const directory = correctPackage({
      "dist/index.mjs": `${ENTRY}
export function Fallback(error) {
  if (process.env.NODE_ENV === "development") return ["${ERROR_DETAIL_TEXTS[0]}", error.stack];
  return "Something went wrong";
}
export const Devtools =
  process.env.NODE_ENV !== "development" ? () => null : () => import("./devtools.mjs");`,
      "dist/devtools.mjs": `export const panel = "${DEVELOPER_TOOLS_MARKER}parent-container";`,
    });
    expect(await kindsFor(directory)).toEqual([]);
  });
});

describe("a package that would show a production user development-only behaviour", () => {
  it.each(ERROR_DETAIL_TEXTS)(
    "is refused when reached code holds the error box's text %j",
    async text => {
      const directory = correctPackage({
        "dist/index.mjs": `${ENTRY}\nexport const box = ["${text}", e => e.stack];`,
      });
      const { problems } = await check(directory);
      expect(problems.map(problem => problem.kind)).toEqual(["error-detail"]);
      expect(problems[0].message).toContain(text);
      expect(problems[0].message).toContain("dist/index.mjs");
    }
  );

  it("is refused when the mode is left to the application and production keeps the box", async () => {
    const directory = correctPackage({
      "dist/index.mjs": `${ENTRY}
export function Fallback(error) {
  if (process.env.NODE_ENV === "production") return ["${ERROR_DETAIL_TEXTS[0]}", error.stack];
  return "Something went wrong";
}`,
    });
    expect(await kindsFor(directory)).toEqual(["error-detail"]);
  });

  it("is refused when reached code loads the developer tools", async () => {
    const directory = correctPackage({
      "dist/index.mjs": `${ENTRY}\nexport const Devtools = () => import("./devtools.mjs");`,
      "dist/devtools.mjs": `export const panel = "${DEVELOPER_TOOLS_MARKER}parent-container";`,
    });
    const { problems } = await check(directory);
    expect(problems.map(problem => problem.kind)).toEqual(["developer-tools"]);
    expect(problems[0].message).toContain("dist/devtools.mjs");
  });

  it.each([
    [
      "at the top of a module",
      `const es = new EventSource("/admin/api/dev-reload");`,
    ],
    [
      "inside a condition at the top of a module",
      `if (typeof window !== "undefined") { new EventSource("/admin/api/dev-reload"); }`,
    ],
    [
      "inside a function called where it is written",
      `(() => { new EventSource("/admin/api/dev-reload"); })();`,
    ],
  ])("is refused when it opens the reload stream %s", async (_where, code) => {
    const directory = correctPackage({ "dist/index.mjs": `${ENTRY}\n${code}` });
    expect(await kindsFor(directory)).toEqual(["eager-reload-stream"]);
  });
});

/**
 * Where a build can leave the addresses, each as what it writes before the route
 * table, the keys it gives the table, and any chunk of its own. The second is
 * what this admin's build leaves today.
 */
const SHAPES = [
  ["an object of constants", CONSTANTS, ["R.BUILDER_LIST", "R.BUILDER_NEW"]],
  [
    "short names, exported from another chunk under other names",
    `import{x as q,y as z}from"./addresses.mjs";`,
    ["q", "z"],
    {
      "dist/addresses.mjs":
        "const a=`/admin/builder/things`,b=`/admin/builder/things/new`;export{b as y,a as x};",
    },
  ],
  [
    "a chunk that only passes them on",
    `import{x as q,y as z}from"./between.mjs";`,
    ["q", "z"],
    {
      "dist/between.mjs": `import{a as c}from"./addresses.mjs";export{c as x};export{b as y}from"./addresses.mjs";`,
      "dist/addresses.mjs": `export const a="/admin/builder/things",b="/admin/builder/things/new";`,
    },
  ],
  [
    "a whole module",
    `import*as R from"./addresses.mjs";`,
    ["R.LIST", 'R["NEW"]'],
    {
      "dist/addresses.mjs": `export const LIST="/admin/builder/things";export const NEW="/admin/builder/things/new";`,
    },
  ],
  [
    "the text itself, put where it is used",
    "",
    ["`/admin/builder/things`", '"/admin/builder/things/new"'],
  ],
];

/** A build of one shape that links to both pages, and serves those whose key is in `served`. */
function buildOf([, before, , files = {}], served, after = "") {
  const entries = served.map(
    key => `[${key}]:{component:L(p),requiresBuilder:!0}`
  );
  return correctPackage({
    ...files,
    "dist/index.mjs": `${before}
const table={["/admin"]:{component:h},${entries.join(",")}};
export const links=[{href:"/admin/builder/things"},{href:"/admin/builder/things/new"}];
${after}
export { table };`,
  });
}

describe.each(SHAPES)("a build that holds the addresses as %s", (...shape) => {
  const [list, create] = shape[2];

  it("passes with every page of the builder in it", async () => {
    expect((await check(buildOf(shape, [list, create]))).problems).toEqual([]);
  });

  it.each([
    ["the longer address", [list], ADDRESSES[1]],
    ["the address that begins the longer one", [create], ADDRESSES[0]],
  ])(
    "is refused without the page of %s, though its text is in a link",
    async (_which, served, address) => {
      expect((await check(buildOf(shape, served))).problems).toEqual([
        {
          kind: "missing-builder-page",
          message: `${address} has no page in the route table`,
        },
      ]);
    }
  );

  it("is refused when it deletes a page from the table as it loads", async () => {
    const directory = buildOf(
      shape,
      [list, create],
      `delete table[${create}];`
    );
    expect((await check(directory)).problems).toEqual([
      {
        kind: "missing-builder-page",
        message: `${ADDRESSES[1]} is deleted from the route table at load`,
      },
    ]);
  });
});

/** Today's shape of a build, with every page unless `served` says less, and `after` below the table. */
const buildWith = (after, served = ["q", "z"]) =>
  buildOf(SHAPES[1], served, after);

const NO_NEW_PAGE = {
  kind: "missing-builder-page",
  message: `${ADDRESSES[1]} has no page in the route table`,
};
const NEW_PAGE_DELETED = {
  kind: "missing-builder-page",
  message: `${ADDRESSES[1]} is deleted from the route table at load`,
};

describe("a page's address deleted from an object", () => {
  it.each([
    [
      "that is not the route table",
      `const cache={[z]:1,"/admin":{component:h}.x};delete cache[z];`,
    ],
    [
      "that nothing here can name",
      `const cache=makeCache();delete cache[z];delete window.seen[z];`,
    ],
    [
      "in a function nobody has called as the package loads",
      `export function unregister(){delete table[z]}export const off=()=>{delete table[z]};`,
    ],
    [
      "in a function that only it calls",
      `export function unregister(n){if(n){unregister(n-1);delete table[z]}}`,
    ],
    [
      "in a function whose own object has the table's name",
      `(function(table){delete table[z]})({});`,
    ],
  ])("is no page deleted at load: one %s", async (_which, code) => {
    expect((await check(buildWith(code))).problems).toEqual([]);
  });

  it.each([
    ["under another name", `const same=table;delete same[z];`],
    [
      "in a function called where it is written",
      `(()=>{delete table[z]})();(function(){delete table[q]})();`,
      [`${ADDRESSES[0]} is deleted from the route table at load`],
    ],
    ["in a block", `if(!globalThis.window){delete table[z]}`],
    [
      "in a block whose inner block has the letter for itself",
      `{{const z=g();use(z)}delete table[z]}`,
    ],
    [
      "in a function whose inner block has the letter for itself",
      `(()=>{for(const z of list)use(z);if(on){let z=1;use(z)}delete table[z]})();`,
    ],
    [
      "in a function called by its name",
      `function unregister(){delete table[z]}unregister();`,
    ],
    [
      "in a function kept in a variable and called by it",
      `const off=()=>{delete table[z]};setUp(()=>off());`,
    ],
    [
      "in a function called inside another",
      `(()=>{function off(){delete table[z]}off()})();`,
    ],
  ])(
    "is a page deleted at load: the route table %s",
    async (_which, code, others = []) => {
      expect((await check(buildWith(code))).problems).toEqual([
        ...others.map(message => ({ kind: "missing-builder-page", message })),
        NEW_PAGE_DELETED,
      ]);
    }
  );

  it("is one deleted by a function another chunk calls under another name", async () => {
    const directory = buildWith(
      `import"./late.mjs";export function unregister(){delete table[z]}`
    );
    writeFileSync(
      join(directory, "dist", "late.mjs"),
      `import{unregister as u}from"./index.mjs";u();`
    );
    expect((await check(directory)).problems).toEqual([NEW_PAGE_DELETED]);
  });

  it("is one deleted by another chunk that imports the table", async () => {
    const directory = buildWith(`import"./late.mjs";`);
    writeFileSync(
      join(directory, "dist", "late.mjs"),
      `import{table as t}from"./index.mjs";import{y as n}from"./addresses.mjs";delete t[n];`
    );
    expect((await check(directory)).problems).toEqual([NEW_PAGE_DELETED]);
  });
});

/*
 * A minified build gives the same few letters to a module's constants and to
 * its functions' own names, so an address's name says nothing where an inner
 * one hides it.
 */
describe("a name that an inner one hides", () => {
  it.each([
    ["a parameter", `export function f(z){return{[z]:{component:w}}}`],
    [
      "a parameter taken apart",
      `export const f=({x:[z=1]})=>({[z]:{component:w}});`,
    ],
    ["a rest parameter", `export const f=(...z)=>({[z]:{component:w}});`],
    [
      "a function around the one that uses it",
      `export function f(z){return()=>({[z]:{component:w}})}`,
    ],
    [
      "a variable declared further down",
      `export function f(){const r={[z]:{component:w}};var z=1;return r}`,
    ],
    ["a block's own", `{const z=g();use({[z]:{component:w}})}`],
    [
      "a variable declared in a block of the function",
      `export function f(){if(on){var z=1}return{[z]:{component:w}}}`,
    ],
    [
      "one of a switch",
      `switch(g()){case 1:let z=1;case 2:use({[z]:{component:w}})}`,
    ],
    ["a loop's own", `for(const z of list)use({[z]:{component:w}});`],
    ["a caught error", `try{g()}catch(z){use({[z]:{component:w}})}`],
    [
      "an inner function's",
      `export function f(){function z(){}return{[z]:{component:w}}}`,
    ],
    [
      "the function's own",
      `export const f=function z(){return{[z]:{component:w}}};`,
    ],
  ])("serves no page: %s", async (_which, code) => {
    expect((await check(buildWith(code, ["q"]))).problems).toEqual([
      NO_NEW_PAGE,
    ]);
  });

  it("is hidden by no name of the statement it stands in, at the module's top level", async () => {
    const directory = correctPackage({
      "dist/index.mjs":
        "const a=`/admin/builder/things`,b=`/admin/builder/things/new`,table={[a]:{component:h},[b]:{component:h}};export{table};",
    });
    expect((await check(directory)).problems).toEqual([]);
  });

  it("still leads to the address where another function has the name", async () => {
    const code = `export function f(z){return z}const more=(()=>({[z]:{component:w}}))();`;
    expect((await check(buildWith(code, ["q"]))).problems).toEqual([]);
  });
});

describe("a package whose builder pages cannot be read", () => {
  it("is refused when no route has an address that can be read", async () => {
    const directory = correctPackage({
      "dist/index.mjs": `export const links = ${JSON.stringify(ADDRESSES)};
export const table = { [addressOf("things")]: { component: List } };`,
    });
    expect(await kindsFor(directory)).toEqual(["builder-pages-unread"]);
  });

  it("is refused when no address of the builder is given", async () => {
    const { problems } = await checkPublishedBuild(correctPackage(), []);
    expect(problems.map(({ kind }) => kind)).toEqual(["builder-pages-unread"]);
  });

  it("is refused when names lead round to each other", async () => {
    const directory = correctPackage({
      "dist/index.mjs": `import{a}from"./round.mjs";export{a};export const table={[a]:{component:List}};`,
      "dist/round.mjs": `export{a}from"./index.mjs";`,
    });
    expect(await kindsFor(directory)).toEqual(["builder-pages-unread"]);
  });

  it("is judged by the admin's own addresses where none are given", async () => {
    const { problems } = await checkPublishedBuild(correctPackage());
    expect(problems).toContainEqual({
      kind: "missing-builder-page",
      message: "/admin/builder/collections has no page in the route table",
    });
  });
});

describe("a package with nothing to check", () => {
  it("is refused when it holds no build output", async () => {
    const directory = packageOf({ "package.json": MANIFEST });
    const kinds = await kindsFor(directory);
    expect(kinds).toContain("no-build-output");
    expect(kinds.filter(kind => kind === "missing-export-target")).toHaveLength(
      4
    );
  });

  it("is refused when it has no manifest", async () => {
    expect(await kindsFor(packageOf({}))).toEqual(["no-build-output"]);
  });

  it("is refused when the export map names a file the package does not hold", async () => {
    const directory = correctPackage();
    rmSync(join(directory, "dist", "style.css"));
    const { problems } = await check(directory);
    expect(problems).toEqual([
      {
        kind: "missing-export-target",
        message:
          'the export map\'s "./style.css" names dist/style.css, which the package does not hold',
      },
    ]);
  });

  it("is refused when reached code imports a file the package does not hold", async () => {
    const directory = correctPackage();
    rmSync(join(directory, "dist", "builder-new.mjs"));
    const { problems } = await check(directory);
    expect(problems).toEqual([
      {
        kind: "missing-module",
        message:
          "dist/builder-new.mjs is imported and the package does not hold it",
      },
    ]);
  });
});

describe("unreported", () => {
  it("names the kinds a build was expected to fail with and did not", () => {
    const problems = [{ kind: "error-detail", message: "" }];
    expect(unreported(["error-detail", "developer-tools"], problems)).toEqual([
      "developer-tools",
    ]);
    expect(unreported(["error-detail"], problems)).toEqual([]);
  });
});
