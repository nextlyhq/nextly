/**
 * The restore write is reached from inside core alone, through the import
 * engine. Its seams refuse a call without its key, so what keeps it from
 * every other caller is which modules can load its key and its door. This is
 * read off the import graph itself: every product module's imports, resolved
 * to the files they load through relative paths and the package's own
 * `@nextly/*` aliases, whatever local name, barrel or form they take.
 *
 * - No product module loads the door (`restore-entry.ts`).
 * - The key's module gives its getter to the door alone and its check to the
 *   seams' opener alone. No module loads it whole, as a default, lazily or to
 *   pass it on.
 * - Nothing under REST, the route handler or the Direct API loads any of the
 *   restore write.
 * - The plugin SDK's source names none of it, and the services a plugin is
 *   handed carry none of its seams.
 *
 * Each check has a control: an edge the graph must hold, so a reader that
 * resolved nothing fails rather than passes.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { moduleSpecifierRefs } from "@nextlyhq/module-specifiers";
import { parseSource } from "@nextlyhq/module-specifiers/parse-source";
import { describe, expect, expectTypeOf, it } from "vitest";

import type { PluginContext } from "../../../../plugins/plugin-context";

const SRC = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../.."
);
const PACKAGE = path.resolve(SRC, "..");
const SDK_SRC = path.resolve(PACKAGE, "../plugin-sdk/src");
const RESTORE_WRITE = path.join(SRC, "domains/data/restore-write");
const KEY = path.join(RESTORE_WRITE, "restore-write-key.ts");
const DOOR = path.join(RESTORE_WRITE, "restore-entry.ts");

/** Every TypeScript source file under `dir`, tests left out. */
function sourcesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(
      entry =>
        entry.isFile() &&
        /\.tsx?$/.test(entry.name) &&
        !/\.test\.tsx?$/.test(entry.name) &&
        !entry.parentPath.split(path.sep).includes("__tests__")
    )
    .map(entry => path.join(entry.parentPath, entry.name));
}

const PRODUCT = sourcesUnder(SRC);

/** A file's path from `src`, as the assertions name it. */
function relative(file: string): string {
  return path.relative(SRC, file).split(path.sep).join("/");
}

/** The package's own path aliases, as its tsconfig declares them. */
const ALIASES: [string, string][] = Object.entries(
  (
    JSON.parse(
      readFileSync(path.join(PACKAGE, "tsconfig.json"), "utf8").replace(
        /^\s*\/\/.*$/gm,
        ""
      )
    ) as { compilerOptions?: { paths?: Record<string, string[]> } }
  ).compilerOptions?.paths ?? {}
).map(([alias, [target]]) => [alias, target]);

/** The file a specifier loads from `from`, or null where it names a package. */
function resolved(from: string, specifier: string): string | null {
  let base: string | null = null;
  if (specifier.startsWith(".")) {
    base = path.resolve(path.dirname(from), specifier);
  } else {
    for (const [alias, target] of ALIASES) {
      if (alias.endsWith("/*") && specifier.startsWith(alias.slice(0, -1))) {
        base = path.resolve(
          PACKAGE,
          target.replace("*", specifier.slice(alias.length - 1))
        );
        break;
      }
      if (alias === specifier) {
        base = path.resolve(PACKAGE, target);
        break;
      }
    }
  }
  if (base === null) return null;
  const stem = base.replace(/\.(m?js|tsx?)$/, "");
  for (const candidate of [
    base,
    `${stem}.ts`,
    `${stem}.tsx`,
    path.join(base, "index.ts"),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** One module a product file loads, resolved. */
interface Edge {
  from: string;
  to: string;
  typeOnly: boolean;
  dynamic: boolean;
  /** Whether it was named through one of the package's aliases. */
  aliased: boolean;
}

const EDGES: Edge[] = PRODUCT.flatMap(file =>
  moduleSpecifierRefs(readFileSync(file, "utf8"), file).flatMap(ref => {
    const to = resolved(file, ref.specifier);
    return to === null
      ? []
      : [
          {
            from: file,
            to,
            typeOnly: ref.typeOnly,
            dynamic: ref.dynamic,
            aliased: !ref.specifier.startsWith("."),
          },
        ];
  })
);

/** The parts of a statement this reads, loosely typed as the parser gives them. */
interface Statement {
  type: string;
  source?: { value?: unknown } | null;
  importKind?: string;
  exportKind?: string;
  specifiers?: {
    type: string;
    importKind?: string;
    imported?: { name?: string; value?: string };
  }[];
}

/**
 * What `file` takes from `target` at runtime: each name it imports as a value,
 * `*` where it loads the whole module (a namespace, a bare or lazy load), and
 * `export` where it passes the module on.
 */
function takenFrom(file: string, target: string): string[] {
  const text = readFileSync(file, "utf8");
  const body = parseSource(text, file).program.body as unknown as Statement[];
  const names: string[] = [];
  for (const statement of body) {
    const from = statement.source?.value;
    if (typeof from !== "string" || resolved(file, from) !== target) continue;
    if (statement.type === "ImportDeclaration") {
      if (statement.importKind === "type") continue;
      const specifiers = statement.specifiers ?? [];
      if (specifiers.length === 0) names.push("*");
      for (const specifier of specifiers) {
        if (specifier.type === "ImportNamespaceSpecifier") names.push("*");
        else if (specifier.type === "ImportDefaultSpecifier")
          names.push("default");
        else if (specifier.importKind !== "type") {
          names.push(
            specifier.imported?.name ?? specifier.imported?.value ?? "*"
          );
        }
      }
    } else if (statement.exportKind !== "type") {
      names.push("export");
    }
  }
  if (
    EDGES.some(edge => edge.from === file && edge.to === target && edge.dynamic)
  ) {
    names.push("*");
  }
  return names.sort();
}

describe("who reaches the restore write", () => {
  it("no product module loads its door", () => {
    expect(
      EDGES.filter(edge => edge.to === DOOR).map(e => relative(e.from))
    ).toEqual([]);
  });

  it("its key's module gives its getter to the door alone and its check to the seams' opener alone", () => {
    const takers = [
      ...new Set(EDGES.filter(edge => edge.to === KEY).map(edge => edge.from)),
    ];
    const taken = Object.fromEntries(
      takers
        .map(file => [relative(file), takenFrom(file, KEY)] as const)
        .filter(([, names]) => names.length > 0)
    );
    expect(taken).toEqual({
      "domains/data/restore-write/open-seam.ts": ["assertRestoreWriteKey"],
      "domains/data/restore-write/restore-entry.ts": ["restoreWriteKey"],
    });
  });

  it("CONTROL: the graph holds the seams' own edges, aliases resolved", () => {
    const seams = [
      "domains/collections/services/collection-mutation-service.ts",
      "domains/singles/services/single-mutation-service.ts",
    ].map(file => path.join(SRC, file));
    for (const seam of seams) {
      const opener = path.join(RESTORE_WRITE, "open-seam.ts");
      expect(takenFrom(seam, opener)).toEqual(["openRestoreSeam"]);
      // The key's type alone, erased before anything runs.
      expect(
        EDGES.some(
          edge => edge.from === seam && edge.to === KEY && edge.typeOnly
        )
      ).toBe(true);
    }
    expect(EDGES.some(edge => edge.aliased)).toBe(true);
  });

  it.each(["api", "route-handler", "direct-api"])(
    "nothing under %s loads any of it",
    folder => {
      const under = path.join(SRC, folder) + path.sep;
      const from = EDGES.filter(edge => edge.from.startsWith(under));
      // The control: the folder's own imports were read.
      expect(from.length).toBeGreaterThan(0);
      expect(
        from
          .filter(edge => edge.to.startsWith(RESTORE_WRITE + path.sep))
          .map(edge => relative(edge.from))
      ).toEqual([]);
    }
  );

  it("the plugin SDK's source names none of it", () => {
    const files = sourcesUnder(SDK_SRC);
    const naming = (pattern: RegExp) =>
      files.filter(file => pattern.test(readFileSync(file, "utf8")));
    // The control: the SDK's own entry was read.
    expect(
      naming(/export\s+type\s*\{[^}]*PluginContext/).length
    ).toBeGreaterThan(0);
    expect(
      naming(
        /restoreEntry|prepareRestore|restoreWriteKey|restoreSingleOnTx|prepareSingleRestore|restore-write/
      ).map(file => path.relative(SDK_SRC, file))
    ).toEqual([]);
  });

  it("the collection service a plugin is handed has none of its seams", () => {
    type PluginCollections = PluginContext["services"]["collections"];
    expectTypeOf<PluginCollections>().not.toHaveProperty("restoreEntryOnTx");
    expectTypeOf<PluginCollections>().not.toHaveProperty("restoreSingleOnTx");
    // The control: the type is the service, which does have its create door.
    expectTypeOf<PluginCollections>().toHaveProperty("createEntry");
  });

  it("the Singles service a plugin is handed has none of its seams", () => {
    type PluginSingles = PluginContext["services"]["singles"];
    expectTypeOf<PluginSingles>().not.toHaveProperty("restoreSingleOnTx");
    expectTypeOf<PluginSingles>().not.toHaveProperty("prepareSingleRestore");
    // The control: the type is the service, which does list Singles.
    expectTypeOf<PluginSingles>().toHaveProperty("list");
  });
});
