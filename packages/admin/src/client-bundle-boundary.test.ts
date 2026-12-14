/**
 * Nothing a browser loads may be able to reach server-only code.
 *
 * Server-only code is three kinds, and each is refused wherever a browser bundle starts: a Node
 * built-in, a database package, and a module marked with the `server-only` package. A bundle starts
 * at two kinds of place: every admin module carrying `"use client"`, and every entry `nextly` lists
 * as client-safe in its `tsdown.config.ts` (`nextly/config` among them, which a site's config file and
 * the admin's browser code both import).
 *
 * The admin is a hybrid package: most of it renders on the server and may import anything, while a
 * `"use client"` module is compiled into a browser bundle. `nextly` publishes both kinds of entry —
 * `nextly/runtime` legitimately reaches the ORM, `nextly/config` legitimately does not — so the rule
 * cannot be "the admin must not import the ORM". It is narrower, and it is about a graph.
 *
 * ## The boundary is the closure, not the directive line
 *
 * 🔴 In the App Router a `"use client"` file is where client code BEGINS, not where it ends:
 * everything it imports, and everything those import, is compiled into the same bundle. Checking
 * only the specifiers written in files carrying the directive misses every module one hop further
 * out, which is most of them — measured here at 1038 modules in the closure against the 425
 * carrying the directive. So this walks the closure, crossing into workspace packages by resolving
 * their export maps back to source.
 *
 * ## Source, not `dist`
 *
 * 🔴 A bundler can split a leak into a chunk that only loads under a condition, so a built artefact
 * can hide an import the source plainly has; and a check that reads `dist` passes whenever `dist`
 * is stale, which is what a test run usually finds it. Neither failure mode exists here, and
 * nothing needs building first. The complementary question — what a bundler INLINED, where the
 * specifier survives nowhere — is answered by reading artefacts, which
 * `packages/ui/scripts/check-server-safe-artifacts.ts` does deliberately separately.
 *
 * ## Runtime references only, from the one reader
 *
 * Specifiers come from `@nextlyhq/module-specifiers`, which is the repository's single answer to
 * "what does this file load" and already covers the forms a hand-written visitor forgets:
 * `require`, `import x = require`, `typeof import`, JSDoc `@import`, triple-slash references, and a
 * dynamic target it cannot read.
 *
 * 🔴 Filtered to the references that survive to runtime, and the filter is the whole reason that
 * reader reports a kind. An erased reference cannot put code in a bundle, so counting one fails
 * this rule over correct code: unfiltered, the same walk reports 2072 modules and ten reachable
 * database packages, every one of them behind an `import type`. A gate that fails on correct code
 * stops being read.
 *
 * @module client-bundle-boundary
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { posix, resolve as resolveNative } from "node:path";

import {
  importedSpecifiers,
  moduleSpecifierRefs,
  UNRESOLVABLE_SPECIFIER,
} from "@nextlyhq/module-specifiers";
import { parseSource } from "@nextlyhq/module-specifiers/parse-source";
import { describe, expect, it } from "vitest";

import { publishedEntries } from "../../ui/scripts/published-entries";

// Paths are walked in `/` form on every platform, so the real tree and the
// `/repo/...` trees the rule's own tests build resolve the same way. Windows
// reads a `/` path as readily as its own, and `posix.join` keeps a drive
// letter where `posix.resolve` would treat it as a relative path.
const { dirname, join } = posix;
const REPO_ROOT = resolveNative(__dirname, "../../..").replaceAll("\\", "/");
const ADMIN_SRC = join(REPO_ROOT, "packages/admin/src");
const NEXTLY_ROOT = join(REPO_ROOT, "packages/nextly");
const PACKAGES = join(REPO_ROOT, "packages");

/**
 * The path aliases a module may import through, by the package it lives in.
 *
 * `@admin/` in the admin and `@nextly/` in core both map onto their package's `src`; core's
 * tsconfig spells each `@nextly/x` as `src/x`, which `resolveSourceFile` completes to a file or an
 * `index.ts`. An alias left out here is an unresolved import, which fails the run below rather than
 * passing an unwalked subtree.
 */
const ALIASES: ReadonlyMap<string, string> = new Map([
  ["@admin/", ADMIN_SRC],
  ["@nextly/", join(NEXTLY_ROOT, "src")],
]);

/**
 * Packages that mean "this can talk to a database".
 *
 * The driver names are the ones the three adapter packages actually declare, asserted below against
 * their manifests rather than recalled, so the list cannot quietly fall behind a dialect the
 * repository gained. Each is anchored whole or at a subpath boundary: `pg` must not match `pg-boss`
 * and `postgres` must not match `postgres-array`, both ordinary libraries.
 */
const DATABASE_PACKAGE =
  /^(?:drizzle-orm(?:\/|$)|@nextlyhq\/adapter-|(?:pg|postgres|mysql2|better-sqlite3)(?:\/|$))/;

const NODE_BUILTINS: ReadonlySet<string> = new Set(builtinModules);

/**
 * What kind of server-only code a specifier names, or `null` when it names none.
 *
 * - A Node built-in, spelled `node:x` or bare (`fs`, and `fs/promises` through its first segment),
 *   read from Node's own list rather than recalled.
 * - A database package, as `DATABASE_PACKAGE` anchors it.
 * - The `server-only` package itself: importing it is how a module marks itself, as
 *   `packages/nextly/src/services/lib/permissions.ts` does, so reaching the import is reaching the
 *   module that carries it.
 */
export function serverOnlyKind(specifier: string): string | null {
  if (DATABASE_PACKAGE.test(specifier)) return "database package";
  if (
    specifier.startsWith("node:") ||
    NODE_BUILTINS.has(specifier.split("/")[0])
  ) {
    return "Node built-in";
  }
  if (specifier === "server-only") return "server-only module";
  return null;
}

/**
 * The third-party imports nextly's client-safe entries may reach, each reviewed as safe in a
 * browser, as `specifier@version`.
 *
 * 🔴 The walk stops at a third-party package: it cannot read what a published package imports in
 * turn, and walking into `node_modules` would read the Node build where a bundler takes the
 * `browser` one. So the boundary for those entries is this list, and an approval covers exactly
 * the subpath and the version that were read: another entry point of the same package, or an
 * upgrade, is a different import and fails the run until it is reviewed and added with its reason.
 * An entry no longer reached fails too, so the list never vouches for more than is used. Reviewed
 * 2026-10-15:
 */
const REVIEWED_BROWSER_PACKAGES: readonly string[] = [
  // The client entries reach only the block engine's narrow `./contrast`, `./format` and
  // `./named-query` entries, which import no package, so neither `css-tree` nor `picomatch` is
  // reached through it.
  // Validation with no runtime dependencies, written to run in browsers. 4.6.7 read 2026-10-25:
  // against 4.6.2 it imports nothing but itself and no Node built-in; the changes are its own
  // check and schema logic.
  "zod@4.6.7",
];

/**
 * How the packages a walk reached differ from a reviewed list: reached but not listed, and listed
 * but not reached.
 */
export function packagesOffList(
  result: ClosureResult,
  reviewed: readonly string[]
): { unreviewed: string[]; unused: string[] } {
  return {
    unreviewed: [...result.packages]
      .filter(name => !reviewed.includes(name))
      .sort(),
    unused: reviewed.filter(name => !result.packages.has(name)),
  };
}

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"];

interface Io {
  readonly read: (file: string) => string;
  readonly exists: (file: string) => boolean;
}

/**
 * The first of a module's candidate spellings that exists.
 *
 * 🔴 A specifier ending `.js` is not a built file to look for. Under NodeNext the author writes the
 * extension the OUTPUT will have while the source beside it is `.ts`, and packages here do exactly
 * that. Treating those as missing stops the walk at the first such module and leaves everything
 * past it unexamined.
 */
export function resolveSourceFile(base: string, io: Io): string | null {
  const stems = [base];
  const withoutJs = base.replace(/\.(js|mjs|cjs)$/, "");
  if (withoutJs !== base) stems.push(withoutJs);

  for (const stem of stems) {
    for (const candidate of [
      ...SOURCE_EXTENSIONS.map(extension => `${stem}${extension}`),
      join(stem, "index.ts"),
      join(stem, "index.tsx"),
    ]) {
      if (io.exists(candidate)) return candidate;
    }
  }
  // The bare path last: a directory `x` must not win over a file `x.ts` beside it.
  return io.exists(base) ? base : null;
}

/**
 * Which built file a published subpath names.
 *
 * Conditions nest, and packages here use both shapes: `{ types, import }` and
 * `{ import: { types, default } }`. Reading only the first level resolves one and reports the other
 * as unreadable, which fails a run for a reason that is not this rule.
 */
export function pickImportCondition(target: unknown): string | null {
  if (typeof target === "string") return target;
  if (target === null || typeof target !== "object") return null;
  for (const condition of ["import", "module", "default"]) {
    if (condition in (target as Record<string, unknown>)) {
      const resolved = pickImportCondition(
        (target as Record<string, unknown>)[condition]
      );
      if (resolved !== null) return resolved;
    }
  }
  return null;
}

interface WorkspacePackage {
  readonly dir: string;
  readonly manifest: { name?: string; exports?: Record<string, unknown> };
  /**
   * The source each published subpath is built from, by its export key, for a
   * package that declares that itself. Absent, a subpath's source is found by
   * the name convention: `dist/x.mjs` is built from `src/x`.
   */
  readonly entrySources?: ReadonlyMap<string, string>;
}

/**
 * The packages that publish a subpath from a source the name convention does
 * not lead to, each read from the table its own build reads.
 *
 * `@nextlyhq/ui` builds `./color` from `src/lib/color/index.ts`, and declares
 * every entry's source in `scripts/published-entries.ts`, which its build and
 * its surface checks read. Reading the same table keeps this resolver from
 * holding a third copy, and from needing a file at `src/color.ts` that exists
 * only so a name convention finds it. A package with such a layout and no
 * table here stays unresolved, and fails, rather than going unwalked.
 */
const ENTRY_SOURCE_TABLES: ReadonlyMap<
  string,
  () => ReadonlyMap<string, string>
> = new Map([
  [
    "@nextlyhq/ui",
    () =>
      new Map(publishedEntries().map(entry => [entry.subpath, entry.source])),
  ],
]);

/** Every workspace package, by the name other packages import it as. */
export function readWorkspace(
  packagesDir: string,
  io: Io
): Map<string, WorkspacePackage> {
  const index = new Map<string, WorkspacePackage>();
  for (const name of readdirSync(packagesDir)) {
    const dir = join(packagesDir, name);
    const manifestPath = join(dir, "package.json");
    if (!io.exists(manifestPath)) continue;
    const manifest = JSON.parse(io.read(manifestPath));
    if (typeof manifest.name !== "string") continue;
    const entrySources = ENTRY_SOURCE_TABLES.get(manifest.name)?.();
    index.set(manifest.name, {
      dir,
      manifest,
      ...(entrySources === undefined ? {} : { entrySources }),
    });
  }
  return index;
}

type Resolution =
  | { kind: "file"; file: string }
  | { kind: "external"; name: string }
  | { kind: "asset" }
  | { kind: "unresolved"; specifier: string };

/**
 * Turn one specifier into the next thing to walk.
 *
 * `unresolved` is neither an answer nor nothing, and a caller must fail on it: an unresolved import
 * is an unwalked subtree, and calling it clean is how a guard passes over the thing it exists to
 * find.
 */
const asFile = (file: string | null, specifier: string): Resolution => {
  if (!file) return { kind: "unresolved", specifier };
  // A stylesheet or other asset a module imports by path ends the walk, as a workspace subpath to
  // one does below: it carries no imports and reaches no driver, and it is not a module to parse.
  return /\.(tsx?|mts|cts|jsx?|mjs|cjs)$/.test(file)
    ? { kind: "file", file }
    : { kind: "asset" };
};

/** The workspace package a specifier belongs to, longest name first. */
function ownerOf(
  specifier: string,
  workspace: Map<string, WorkspacePackage>
): string | undefined {
  // Longest first, so `@nextlyhq/adapter-drizzle/types` is not read as a subpath of some shorter
  // neighbour.
  return [...workspace.keys()]
    .filter(name => specifier === name || specifier.startsWith(`${name}/`))
    .sort((a, b) => b.length - a.length)[0];
}

/** Where a workspace subpath's source lives, or why it could not be found. */
function resolveWorkspaceSubpath(
  specifier: string,
  owner: string,
  workspace: Map<string, WorkspacePackage>,
  io: Io
): Resolution {
  const { dir, manifest, entrySources } = workspace.get(owner)!;
  const subpath =
    specifier === owner ? "." : `.${specifier.slice(owner.length)}`;
  const distPath = pickImportCondition(manifest.exports?.[subpath]);
  if (typeof distPath !== "string") return { kind: "unresolved", specifier };
  // A stylesheet or other asset ends the walk: it carries no imports and reaches no driver.
  if (!/\.(mjs|js|cjs)$/.test(distPath)) return { kind: "asset" };

  // The package's own word for where this subpath is built from, first.
  const declared = entrySources?.get(subpath);
  if (declared !== undefined) {
    return asFile(resolveSourceFile(join(dir, declared), io), specifier);
  }

  const relativeSource = distPath
    .replace(/^\.\//, "")
    .replace(/^dist\//, "src/")
    .replace(/\.(mjs|js|cjs)$/, "");
  return asFile(resolveSourceFile(join(dir, relativeSource), io), specifier);
}

export function makeResolver(
  aliases: ReadonlyMap<string, string>,
  workspace: Map<string, WorkspacePackage>,
  io: Io
) {
  return (fromFile: string, specifier: string): Resolution => {
    if (specifier === UNRESOLVABLE_SPECIFIER) {
      return { kind: "unresolved", specifier };
    }
    if (specifier.startsWith(".")) {
      return asFile(
        resolveSourceFile(join(dirname(fromFile), specifier), io),
        specifier
      );
    }
    for (const [prefix, dir] of aliases) {
      if (specifier.startsWith(prefix)) {
        const base = join(dir, specifier.slice(prefix.length));
        return asFile(resolveSourceFile(base, io), specifier);
      }
    }
    // Server-only code is the answer wherever it lives; walking into it adds nothing.
    if (serverOnlyKind(specifier) !== null)
      return { kind: "external", name: specifier };

    const owner = ownerOf(specifier, workspace);
    if (owner === undefined) return { kind: "external", name: specifier };
    return resolveWorkspaceSubpath(specifier, owner, workspace, io);
  };
}

export interface ClosureResult {
  readonly visited: Set<string>;
  readonly violations: { package: string; kind: string; chain: string[] }[];
  readonly unresolved: { from: string; specifier: string }[];
  /**
   * The third-party imports reached, each as `specifier@version`: the subpath imported and the
   * version installed where it is imported from (`unknown` when none is). The walk stops at each
   * one, so what a package imports in turn is not seen here; a walk that must vouch for those holds
   * this set to imports reviewed as safe for its kind of bundle, and a new subpath or an upgrade is
   * a new import to review.
   */
  readonly packages: Set<string>;
}

/**
 * The version of a package installed where `fromFile` would load it: the first
 * `node_modules/<name>/package.json` found walking up from the file's directory, as Node and
 * pnpm's links resolve it.
 */
export function installedVersion(
  specifier: string,
  fromFile: string,
  io: Io
): string {
  const name = packageNameOf(specifier);
  for (let dir = dirname(fromFile); ; dir = dirname(dir)) {
    const manifest = join(dir, "node_modules", name, "package.json");
    if (io.exists(manifest)) {
      const version: unknown = JSON.parse(io.read(manifest)).version;
      return typeof version === "string" ? version : "unknown";
    }
    if (dirname(dir) === dir) return "unknown";
  }
}

/** The package a bare specifier belongs to: `@scope/name` or `name`, without a subpath. */
export function packageNameOf(specifier: string): string {
  const segments = specifier.split("/");
  return specifier.startsWith("@")
    ? segments.slice(0, 2).join("/")
    : segments[0];
}

/** Whether a package name is an AI or MCP library, as core's list says. */
type AILibraryTest = (name: string) => boolean;

/**
 * The list core may never hold: the AI SDK and its providers, other AI and agent libraries, and the
 * MCP SDK, from the root's `scripts/check-core-ai-libraries.mjs`, which holds core's dependency
 * tree to it. Read from there rather than listed here, so the admin's browser bundle and core's
 * tree are held to one list. That script is plain JavaScript outside this project, so it is loaded
 * when the suite runs and given its one function's type.
 */
export async function loadAILibraryTest(): Promise<AILibraryTest> {
  // A path from the repository root: this suite's `import.meta.url` is the
  // browser environment's address, not the file's.
  const script = join(REPO_ROOT, "scripts/check-core-ai-libraries.mjs");
  const { isAILibrary } = (await import(script)) as {
    isAILibrary: AILibraryTest;
  };
  return isAILibrary;
}

/**
 * The AI and MCP libraries a walk reached, each as `specifier@version`, sorted. `@nextlyhq/plugin-ai` is
 * the one package that depends on them, and a site adds it to have AI at all, so the admin's browser
 * bundle carries none of them on any site, with that package or without it.
 */
export function aiLibrariesReached(
  result: ClosureResult,
  isAILibrary: AILibraryTest
): string[] {
  // `packages` holds `specifier@version`; the version is everything after the last `@`, which for
  // a scoped specifier is never its leading one.
  return [...result.packages]
    .filter(entry =>
      isAILibrary(packageNameOf(entry.slice(0, entry.lastIndexOf("@"))))
    )
    .sort();
}

/**
 * Whether a resolved file is where every widget declaration is made.
 *
 * 🔴 A declaration holds server code (a data function, a query written from
 * settings, a Needs attention count), so a browser bundle that reaches one
 * carries that code. Every declaration is made by calling `defineWidget`, and
 * every route to it -- `nextly`'s root entry, or the module itself -- resolves
 * to this one file, so reaching it by value is reaching a declaration: a
 * boundary no import spelling can step around. A type-only import, which is
 * how a component reads its widget's props, is erased before this is asked.
 */
export function isWidgetDeclarationModule(file: string): boolean {
  return file.endsWith(
    "/packages/nextly/src/domains/widgets/declaration/define-widget.ts"
  );
}

/**
 * Walk everything a set of client entries pulls into a browser bundle.
 *
 * Returns the chain that reached each piece of server-only code, because "something in the admin reaches
 * drizzle" is not actionable and "this file, through these seven, does" is.
 */
export function walkClientClosure(
  entries: string[],
  resolveSpecifier: (from: string, specifier: string) => Resolution,
  io: Io
): ClosureResult {
  const parent = new Map<string, string | undefined>();
  const visited = new Set<string>();
  const unresolved: { from: string; specifier: string }[] = [];
  const violations: { package: string; kind: string; chain: string[] }[] = [];
  const packages = new Set<string>();

  const chainTo = (file: string): string[] => {
    const chain: string[] = [];
    for (
      let current: string | undefined = file;
      current !== undefined;
      current = parent.get(current)
    ) {
      chain.push(current);
    }
    return chain;
  };

  /** Record what one specifier means, and answer the file to walk next if there is one. */
  const consider = (file: string, specifier: string): string | null => {
    const next = resolveSpecifier(file, specifier);
    if (next.kind === "asset") return null;
    if (next.kind === "unresolved") {
      unresolved.push({ from: file, specifier });
      return null;
    }
    if (next.kind === "external") {
      const kind = serverOnlyKind(next.name);
      if (kind !== null) {
        violations.push({ package: next.name, kind, chain: chainTo(file) });
      } else {
        packages.add(`${next.name}@${installedVersion(next.name, file, io)}`);
      }
      return null;
    }
    if (isWidgetDeclarationModule(next.file)) {
      violations.push({
        package: "nextly (defineWidget)",
        kind: "widget declaration",
        chain: chainTo(file),
      });
      return null;
    }
    if (!parent.has(next.file)) parent.set(next.file, file);
    return next.file;
  };

  const walk = (file: string): void => {
    if (visited.has(file)) return;
    visited.add(file);
    let source: string;
    try {
      source = io.read(file);
    } catch {
      unresolved.push({ from: file, specifier: "(unreadable)" });
      return;
    }
    for (const ref of moduleSpecifierRefs(source, file)) {
      // Erased before anything runs, so it cannot put code in a bundle.
      if (ref.typeOnly) continue;
      const next = consider(file, ref.specifier);
      if (next !== null) walk(next);
    }
  };

  for (const entry of entries) {
    if (!parent.has(entry)) parent.set(entry, undefined);
    walk(entry);
  }

  return { visited, violations, unresolved, packages };
}

/**
 * Whether a module opens a browser bundle.
 *
 * 🔴 The directive must be the first STATEMENT, which is not the first line: a file may open with a
 * licence header or a doc comment and still be a client module. Anchoring on the first byte silently
 * skips those, and a guard that skips files reports a clean tree it never read.
 */
export function declaresUseClient(source: string, fileName: string): boolean {
  // The parser marks a prologue string as a directive, so this reads the directive the compiler
  // sees, not any string that happens to open the file.
  const [first] = parseSource(source, fileName).program.body;
  return (
    first?.type === "ExpressionStatement" && first.directive === "use client"
  );
}

const realIo: Io = {
  read: file => readFileSync(file, "utf8"),
  exists: file => existsSync(file) && statSync(file).isFile(),
};

const sourceFilesUnder = (dir: string): string[] => {
  const found: string[] = [];
  const walk = (current: string): void => {
    for (const name of readdirSync(current)) {
      const full = join(current, name);
      if (statSync(full).isDirectory()) {
        if (name !== "node_modules" && name !== "dist") walk(full);
        continue;
      }
      if (SOURCE_EXTENSIONS.some(extension => name.endsWith(extension)))
        found.push(full);
    }
  };
  walk(dir);
  return found;
};

/** A path under the repository, named from its root for a message. */
const fromRepo = (file: string): string =>
  file.startsWith(`${REPO_ROOT}/`) ? file.slice(REPO_ROOT.length + 1) : file;

const describeChain = (chain: string[]): string =>
  chain.map(fromRepo).join("\n      imported by ");

describe("what a browser bundle can reach", () => {
  const workspace = readWorkspace(PACKAGES, realIo);
  const resolveSpecifier = makeResolver(ALIASES, workspace, realIo);
  const entries = sourceFilesUnder(ADMIN_SRC).filter(file =>
    declaresUseClient(realIo.read(file), file)
  );
  const result = walkClientClosure(entries, resolveSpecifier, realIo);

  it("names the drivers from the adapters' own manifests", () => {
    // The pattern is a claim about which packages talk to a database. Read the adapters rather than
    // recall them, so a dialect the repository gains cannot leave it silently short.
    const declared = new Set<string>();
    for (const adapter of [
      "adapter-postgres",
      "adapter-mysql",
      "adapter-sqlite",
    ]) {
      const manifest = JSON.parse(
        realIo.read(join(PACKAGES, adapter, "package.json"))
      );
      for (const name of Object.keys(manifest.dependencies ?? {}))
        declared.add(name);
    }
    const drivers = [...declared].filter(
      name =>
        !name.startsWith("@nextlyhq/") || name.startsWith("@nextlyhq/adapter-")
    );
    expect(drivers.length).toBeGreaterThan(0);
    for (const driver of drivers) {
      expect(
        DATABASE_PACKAGE.test(driver),
        `${driver} must be recognised`
      ).toBe(true);
    }
  });

  it("walks past the directive into the whole bundle", () => {
    // The closure is the subject. If this collapses toward the entry count, the walk has stopped
    // crossing a boundary it used to cross and every assertion below is passing on a smaller tree.
    expect(entries.length).toBeGreaterThan(300);
    expect(result.visited.size).toBeGreaterThan(entries.length * 2);
  });

  it("resolves every runtime import it meets", () => {
    // An unresolved import is an unwalked subtree, and an unreadable dynamic target is a module this
    // cannot see at all. Either one makes the result below a statement about less than it claims.
    expect(
      result.unresolved.map(
        item => `${fromRepo(item.from)} -> ${item.specifier}`
      )
    ).toEqual([]);
  });

  it("reaches no server-only code", () => {
    expect(describeViolations(result)).toEqual([]);
  });

  it("reaches no AI or MCP library", async () => {
    // The walk stops at each third-party package and records it, so a library on core's list
    // anywhere in the closure, or in a workspace package the closure crosses into, is listed here.
    expect(aiLibrariesReached(result, await loadAILibraryTest())).toEqual([]);
  });
});

describe("what a plugin's widget components can reach", () => {
  const workspace = readWorkspace(PACKAGES, realIo);
  const resolveSpecifier = makeResolver(ALIASES, workspace, realIo);
  const plugin = `${REPO_ROOT}/packages/nextly/src/domains/widgets/declaration/__tests__/plugin`;

  it("reaches none of its widgets' declarations, reading their types only", () => {
    // The plugin fixture the declaration tests use: its components read their widgets' props from
    // the declarations by type, so none of the server code they hold is in a bundle.
    const result = walkClientClosure(
      [`${plugin}/admin.ts`],
      resolveSpecifier,
      realIo
    );
    expect(result.unresolved).toEqual([]);
    expect(describeViolations(result)).toEqual([]);
  });

  it("would refuse the declarations themselves, so the pass above is the rule's, not its silence", () => {
    // The positive control: walked as a browser entry, the declarations module is refused for
    // the server code it holds.
    const result = walkClientClosure(
      [`${plugin}/widgets.ts`],
      resolveSpecifier,
      realIo
    );
    expect(result.violations.map(violation => violation.kind)).toContain(
      "widget declaration"
    );
  });
});

/**
 * Each piece of server-only code reached, with the shortest chain to it, read from the reaching
 * module back to the entry: the entry and the import path are what the person fixing it needs.
 */
function describeViolations(result: ClosureResult): string[] {
  const shortest = new Map<string, { kind: string; chain: string[] }>();
  for (const violation of result.violations) {
    const existing = shortest.get(violation.package);
    if (
      existing === undefined ||
      violation.chain.length < existing.chain.length
    ) {
      shortest.set(violation.package, violation);
    }
  }
  return [...shortest.entries()].map(
    ([name, { kind, chain }]) =>
      `${name} (${kind})\n    ${describeChain(chain)}`
  );
}

/**
 * The entries `nextly` publishes as safe for a browser, read from its build config.
 *
 * 🔴 Read from the file, not restated: a copy of the list here would pass while an entry added
 * there went unchecked. Parsed rather than imported, because importing the config loads `tsdown`
 * and with it rolldown's native binding, which has no place in this package's browser-like test
 * environment.
 * The parse accepts exactly one shape, `const clientEntries = ["…", …]`, and throws on any other,
 * so a list it cannot read fails the run instead of being read as empty.
 */
export function readClientEntries(configSource: string): string[] {
  const { program } = parseSource(configSource, "tsdown.config.ts");
  for (const statement of program.body) {
    if (statement.type !== "VariableDeclaration") continue;
    for (const declaration of statement.declarations) {
      if (
        declaration.id.type !== "Identifier" ||
        declaration.id.name !== "clientEntries"
      ) {
        continue;
      }
      const list = declaration.init;
      if (list?.type !== "ArrayExpression") return refuseClientEntries();
      const paths: string[] = [];
      for (const element of list.elements) {
        // Narrowed one element at a time: a spread, a variable, a hole or a template is a list
        // this cannot read as written, and is refused below like a missing one.
        if (element?.type !== "Literal" || typeof element.value !== "string")
          return refuseClientEntries();
        paths.push(element.value);
      }
      return paths;
    }
  }
  return refuseClientEntries();
}

/** The one refusal, whichever way the list could not be read. */
function refuseClientEntries(): never {
  throw new Error(
    "tsdown.config.ts must declare `clientEntries` as an array of path strings"
  );
}

describe("what nextly's client-safe entries can reach", () => {
  const workspace = readWorkspace(PACKAGES, realIo);
  const resolveSpecifier = makeResolver(ALIASES, workspace, realIo);
  const entries = readClientEntries(
    realIo.read(join(NEXTLY_ROOT, "tsdown.config.ts"))
  ).map(entry => join(NEXTLY_ROOT, entry));
  const result = walkClientClosure(entries, resolveSpecifier, realIo);

  it("reads the list the build declares, nextly/config among it", () => {
    // If this shrinks to nothing, every assertion below passes on an empty walk.
    expect(entries).toContain(join(NEXTLY_ROOT, "src/config.ts"));
    expect(entries.length).toBeGreaterThan(10);
    for (const entry of entries) {
      expect(realIo.exists(entry), `${fromRepo(entry)} must exist`).toBe(true);
    }
    expect(result.visited.size).toBeGreaterThan(entries.length);
  });

  it("resolves every runtime import it meets", () => {
    expect(
      result.unresolved.map(
        item => `${fromRepo(item.from)} -> ${item.specifier}`
      )
    ).toEqual([]);
  });

  it("reaches no server-only code", () => {
    expect(describeViolations(result)).toEqual([]);
  });

  it("reaches only third-party packages reviewed as safe for a browser", () => {
    expect(packagesOffList(result, REVIEWED_BROWSER_PACKAGES)).toEqual({
      unreviewed: [],
      unused: [],
    });
  });
});

/**
 * The packages whose declarations a client-safe entry's types must not reach: Next's.
 *
 * `next`'s declarations carry its global types, among them a `process.env.NODE_ENV` that is
 * read-only, so a program typed against an entry that reaches them can no longer assign it. The
 * admin's own tests assign it, and so may any site's.
 */
const NEXT_DECLARATIONS = /^next(?:\/|$)/;

/**
 * Every bare specifier the built declarations of `entry` reach, through the chunks they import.
 *
 * 🔴 Read from `dist`, unlike the source walk above, because the question is the declaration
 * bundler's own: it decides which chunk holds which declaration, and an export added to one entry
 * has moved another entry's declarations into the chunk the client-safe entries share. The source
 * graph of the client-safe entries did not change when that happened; only the built chunks did.
 * The test task runs after its dependencies' builds, so `dist` is this tree's.
 */
function declarationPackages(entry: string): Set<string> {
  const packages = new Set<string>();
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of importedSpecifiers(realIo.read(file), file)) {
      if (!specifier.startsWith(".")) {
        packages.add(specifier);
        continue;
      }
      // A chunk names its sibling by the JavaScript file; its declarations sit beside it. One
      // that is missing throws on the read above, so it fails the run rather than ending the walk.
      queue.push(join(dirname(file), specifier.replace(/\.mjs$/, ".d.mts")));
    }
  }
  return packages;
}

describe("what nextly's client-safe entries' declarations can reach", () => {
  const declarationFiles = readClientEntries(
    realIo.read(join(NEXTLY_ROOT, "tsdown.config.ts"))
  ).map(entry =>
    join(
      NEXTLY_ROOT,
      entry.replace(/^src\//, "dist/").replace(/\.ts$/, ".d.mts")
    )
  );

  it("reaches none of Next's types", () => {
    const reached = declarationFiles.flatMap(file =>
      [...declarationPackages(file)]
        .filter(specifier => NEXT_DECLARATIONS.test(specifier))
        .map(specifier => `${fromRepo(file)} -> ${specifier}`)
    );
    expect(reached).toEqual([]);
  });

  it("is the control: nextly/runtime's declarations do reach them", () => {
    // Without this the assertion above passes as well on a walk that reads nothing past each
    // entry's first line. The runtime entry's route helpers are typed by Next's metadata types.
    const runtime = declarationPackages(
      join(NEXTLY_ROOT, "dist/runtime.d.mts")
    );
    expect(
      [...runtime].some(specifier => NEXT_DECLARATIONS.test(specifier))
    ).toBe(true);
    expect(declarationFiles).toContain(join(NEXTLY_ROOT, "dist/config.d.mts"));
    expect(declarationFiles).toContain(
      join(NEXTLY_ROOT, "dist/domains/ai/ai-contract.d.mts")
    );
  });
});

/**
 * The control.
 *
 * 🔴 An empty result is not evidence: a walk that resolves nothing reports the same clean answer as
 * one that resolved everything. These feed the same functions a tree that MUST fail, so the green
 * above means the rule ran rather than that it found nothing to say.
 */
describe("the rule can fail", () => {
  const fakeIo = (files: Record<string, string>): Io => ({
    read: file => {
      if (!(file in files)) throw new Error(`ENOENT ${file}`);
      return files[file];
    },
    exists: file => file in files,
  });

  const build = (files: Record<string, string>) => {
    const io = fakeIo(files);
    const workspace = new Map<string, WorkspacePackage>([
      [
        "@nextlyhq/admin",
        { dir: "/repo/packages/admin", manifest: { name: "@nextlyhq/admin" } },
      ],
    ]);
    return {
      io,
      resolve: makeResolver(
        new Map([
          ["@admin/", "/repo/packages/admin/src"],
          ["@nextly/", "/repo/packages/nextly/src"],
        ]),
        workspace,
        io
      ),
    };
  };

  it("fails on a component that reaches a widget's declaration, wherever it imports it from", () => {
    // A declaration's data function is server code; a component that value-imports its
    // declarations carries it into the bundle, however many files lie between.
    const { io, resolve } = build({
      "/repo/packages/admin/src/Card.tsx":
        '"use client";\nimport { orders } from "./widgets";\nexport const Card = () => orders.id;',
      "/repo/packages/admin/src/widgets.ts":
        'import { defineWidget } from "@nextly/domains/widgets/declaration/define-widget";\nexport const orders = defineWidget({ id: "acme/orders" });',
      "/repo/packages/nextly/src/domains/widgets/declaration/define-widget.ts":
        "export const defineWidget = (d) => d;",
    });
    const { violations } = walkClientClosure(
      ["/repo/packages/admin/src/Card.tsx"],
      resolve,
      io
    );
    expect(violations).toEqual([
      {
        package: "nextly (defineWidget)",
        kind: "widget declaration",
        chain: [
          "/repo/packages/admin/src/widgets.ts",
          "/repo/packages/admin/src/Card.tsx",
        ],
      },
    ]);
  });

  it("passes a component that reads its widget's types only, as a component should", () => {
    const { io, resolve } = build({
      "/repo/packages/admin/src/Card.tsx":
        '"use client";\nimport type { orders } from "./widgets";\nimport type { WidgetProps } from "@nextly/domains/widgets/declaration/define-widget";\nexport type P = WidgetProps<typeof orders>;',
      "/repo/packages/admin/src/widgets.ts":
        'import { defineWidget } from "@nextly/domains/widgets/declaration/define-widget";\nexport const orders = defineWidget({ id: "acme/orders" });',
      "/repo/packages/nextly/src/domains/widgets/declaration/define-widget.ts":
        "export const defineWidget = (d) => d;",
    });
    const { violations, visited } = walkClientClosure(
      ["/repo/packages/admin/src/Card.tsx"],
      resolve,
      io
    );
    expect(violations).toEqual([]);
    expect(visited.has("/repo/packages/admin/src/widgets.ts")).toBe(false);
  });

  it("fails on a driver several hops past the directive", () => {
    // 🔴 The case this whole file exists for, and the one the first version of it missed.
    const { io, resolve } = build({
      "/repo/packages/admin/src/Entry.tsx":
        '"use client";\nimport { h } from "./helper";\nexport { h };',
      "/repo/packages/admin/src/helper.ts":
        'import { deep } from "./deep";\nexport const h = deep;',
      "/repo/packages/admin/src/deep.ts":
        'import { sql } from "drizzle-orm";\nexport const deep = sql;',
    });
    const { violations } = walkClientClosure(
      ["/repo/packages/admin/src/Entry.tsx"],
      resolve,
      io
    );
    expect(violations).toHaveLength(1);
    expect(violations[0].package).toBe("drizzle-orm");
    expect(violations[0].chain).toEqual([
      "/repo/packages/admin/src/deep.ts",
      "/repo/packages/admin/src/helper.ts",
      "/repo/packages/admin/src/Entry.tsx",
    ]);
  });

  it.each([
    [
      "a Node built-in, with its prefix",
      'import { createHash } from "node:crypto";',
      "node:crypto",
      "Node built-in",
    ],
    [
      "a Node built-in, bare",
      'import { readFileSync } from "fs";',
      "fs",
      "Node built-in",
    ],
    [
      "a Node built-in's subpath",
      'import { readFile } from "fs/promises";',
      "fs/promises",
      "Node built-in",
    ],
    [
      "a module marked server-only",
      'import "server-only";\nexport const secret = 1;',
      "server-only",
      "server-only module",
    ],
    [
      "a database package",
      'import { sql } from "drizzle-orm";',
      "drizzle-orm",
      "database package",
    ],
  ])(
    "fails on %s, naming the entry and the path to it",
    (_label, planted, name, kind) => {
      // A client-safe entry two hops from the planted import, through the core alias, as
      // `nextly/config` reaches `layout.ts`.
      const { io, resolve } = build({
        "/repo/packages/nextly/src/config.ts":
          'export { LIMIT } from "@nextly/domains/limits";',
        "/repo/packages/nextly/src/domains/limits.ts": `${planted}\nexport const LIMIT = 1;`,
      });
      const result = walkClientClosure(
        ["/repo/packages/nextly/src/config.ts"],
        resolve,
        io
      );
      expect(result.unresolved).toEqual([]);
      expect(result.violations).toEqual([
        {
          package: name,
          kind,
          chain: [
            "/repo/packages/nextly/src/domains/limits.ts",
            "/repo/packages/nextly/src/config.ts",
          ],
        },
      ]);
    }
  );

  it("reads the entry list as written, and refuses a shape it cannot read", () => {
    expect(
      readClientEntries(
        'const other = ["x"];\nconst clientEntries = [\n  // a note\n  "src/a.ts",\n  "src/b.ts",\n];'
      )
    ).toEqual(["src/a.ts", "src/b.ts"]);
    expect(() =>
      readClientEntries('const clientEntries = [...base, "src/a.ts"];')
    ).toThrow(/array of path strings/);
    expect(() => readClientEntries("const entries = [];")).toThrow(
      /array of path strings/
    );
  });

  it("names a third-party import no one has reviewed, and a listed one no longer reached", () => {
    // The case the list exists for: a package whose own imports the walk cannot see.
    const { io, resolve } = build({
      "/repo/packages/nextly/src/config.ts":
        'import { pick } from "leaky-lib/sub";\nimport { z } from "zod";\nexport { pick, z };',
      "/repo/packages/nextly/node_modules/leaky-lib/package.json":
        '{ "version": "1.0.0" }',
      "/repo/packages/nextly/node_modules/zod/package.json":
        '{ "version": "4.6.2" }',
    });
    const result = walkClientClosure(
      ["/repo/packages/nextly/src/config.ts"],
      resolve,
      io
    );
    expect(result.violations).toEqual([]);
    expect(
      packagesOffList(result, ["zod@4.6.2", "leaky-lib/sub@1.0.0"])
    ).toEqual({ unreviewed: [], unused: [] });
    expect(packagesOffList(result, ["zod@4.6.2", "gone@1.0.0"])).toEqual({
      unreviewed: ["leaky-lib/sub@1.0.0"],
      unused: ["gone@1.0.0"],
    });
    // An approval of one subpath does not cover another, and an approval of one version does not
    // cover the next: each is a new import to review.
    expect(packagesOffList(result, ["zod@4.6.1", "leaky-lib@1.0.0"])).toEqual({
      unreviewed: ["leaky-lib/sub@1.0.0", "zod@4.6.2"],
      unused: ["zod@4.6.1", "leaky-lib@1.0.0"],
    });
  });

  it("reads the version installed nearest the importing file", () => {
    const io = fakeIo({
      "/repo/node_modules/zod/package.json": '{ "version": "3.0.0" }',
      "/repo/packages/nextly/node_modules/zod/package.json":
        '{ "version": "4.6.2" }',
    });
    expect(
      installedVersion("zod", "/repo/packages/nextly/src/a/b.ts", io)
    ).toBe("4.6.2");
    expect(installedVersion("zod", "/repo/packages/admin/src/c.ts", io)).toBe(
      "3.0.0"
    );
    expect(installedVersion("absent", "/repo/x.ts", io)).toBe("unknown");
  });

  it("names a scoped package without its subpath", () => {
    expect(packageNameOf("@scope/pkg/deep/path")).toBe("@scope/pkg");
    expect(packageNameOf("pkg/deep")).toBe("pkg");
  });

  it("names the AI libraries a component reaches, however far past the directive", async () => {
    // A provider two hops out and the SDK's subpath one hop out are both AI libraries; a package
    // whose name only starts with "ai" is not one.
    const { io, resolve } = build({
      "/repo/packages/admin/src/Panel.tsx":
        '"use client";\nimport { stream } from "ai/rsc";\nimport { model } from "./model";\nimport { pick } from "aim";\nexport { stream, model, pick };',
      "/repo/packages/admin/src/model.ts":
        'import { openai } from "@ai-sdk/openai";\nexport const model = openai;',
      "/repo/node_modules/ai/package.json": '{ "version": "7.0.0" }',
      "/repo/node_modules/@ai-sdk/openai/package.json":
        '{ "version": "4.0.0" }',
      "/repo/node_modules/aim/package.json": '{ "version": "1.0.0" }',
    });
    const result = walkClientClosure(
      ["/repo/packages/admin/src/Panel.tsx"],
      resolve,
      io
    );
    expect(result.violations).toEqual([]);
    expect(aiLibrariesReached(result, await loadAILibraryTest())).toEqual([
      "@ai-sdk/openai@4.0.0",
      "ai/rsc@7.0.0",
    ]);
  });

  it("passes an entry whose closure is all import-free leaves", () => {
    // The other direction: the fix this rule asks for, a value moved to a module with no
    // imports, must satisfy it.
    const { io, resolve } = build({
      "/repo/packages/nextly/src/config.ts":
        'export { LIMIT } from "./limits";',
      "/repo/packages/nextly/src/limits.ts": "export const LIMIT = 1;",
    });
    const result = walkClientClosure(
      ["/repo/packages/nextly/src/config.ts"],
      resolve,
      io
    );
    expect(result.violations).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it("ends the walk at a stylesheet a module imports by path", () => {
    // A stylesheet is not a module, and the reader refuses text it cannot parse, so reaching one
    // has to be an asset rather than the next file to walk. The CSS here would fail the parse.
    const { io, resolve } = build({
      "/repo/packages/admin/src/layout.tsx":
        'import "../styles/globals.css";\nimport { x } from "@admin/x";',
      "/repo/packages/admin/styles/globals.css":
        "@layer base { a { color: red } }",
      "/repo/packages/admin/src/x.ts": "export const x = 1;",
    });
    const result = walkClientClosure(
      ["/repo/packages/admin/src/layout.tsx"],
      resolve,
      io
    );
    expect(result.unresolved).toEqual([]);
    expect([...result.visited]).toEqual([
      "/repo/packages/admin/src/layout.tsx",
      "/repo/packages/admin/src/x.ts",
    ]);
  });

  it("fails on a CommonJS load", () => {
    // `require`, `import x = require` and `module.require` reach a module exactly as an import
    // does, and a visitor written by hand forgets them.
    for (const form of [
      'const db = require("drizzle-orm");',
      'import db = require("drizzle-orm");',
      'const db = module.require("drizzle-orm");',
      'const db = module["require"]("drizzle-orm");',
    ]) {
      const { io, resolve } = build({
        "/repo/packages/admin/src/Entry.ts": `"use client";\n${form}`,
      });
      const { violations } = walkClientClosure(
        ["/repo/packages/admin/src/Entry.ts"],
        resolve,
        io
      );
      expect(
        violations.map(v => v.package),
        form
      ).toEqual(["drizzle-orm"]);
    }
  });

  it("fails on a dynamic import", () => {
    const { io, resolve } = build({
      "/repo/packages/admin/src/Entry.ts":
        '"use client";\nconst f = () => import("drizzle-orm");',
    });
    const { violations } = walkClientClosure(
      ["/repo/packages/admin/src/Entry.ts"],
      resolve,
      io
    );
    expect(violations.map(v => v.package)).toEqual(["drizzle-orm"]);
  });

  it("fails on a target it cannot read", () => {
    // A guard that approves what it could not read approves anything.
    const { io, resolve } = build({
      "/repo/packages/admin/src/Entry.ts":
        '"use client";\nconst f = (n: string) => import(n);',
    });
    const { unresolved } = walkClientClosure(
      ["/repo/packages/admin/src/Entry.ts"],
      resolve,
      io
    );
    expect(unresolved).toHaveLength(1);
    expect(unresolved[0].specifier).toBe(UNRESOLVABLE_SPECIFIER);
  });

  it("passes an erased reference", () => {
    // The other direction, so the rule cannot be satisfied by refusing everything.
    const { io, resolve } = build({
      "/repo/packages/admin/src/Entry.ts":
        '"use client";\nimport type { SQL } from "drizzle-orm";\nexport type T = SQL;',
    });
    const { violations, unresolved } = walkClientClosure(
      ["/repo/packages/admin/src/Entry.ts"],
      resolve,
      io
    );
    expect(violations).toEqual([]);
    expect(unresolved).toEqual([]);
  });

  it("says nothing about a server module the client never reaches", () => {
    const { io, resolve } = build({
      "/repo/packages/admin/src/Entry.tsx":
        '"use client";\nexport const a = 1;',
      "/repo/packages/admin/src/server.ts":
        'import { sql } from "drizzle-orm";\nexport const s = sql;',
    });
    const { violations } = walkClientClosure(
      ["/repo/packages/admin/src/Entry.tsx"],
      resolve,
      io
    );
    expect(violations).toEqual([]);
  });

  it("recognises the directive behind a doc comment", () => {
    expect(declaresUseClient('/** doc */\n"use client";\n', "C.tsx")).toBe(
      true
    );
    expect(
      declaresUseClient(
        'import x from "y";\nconst t = \'"use client"\';',
        "C.ts"
      )
    ).toBe(false);
  });

  it("resolves a published subpath through its package's own entry table", () => {
    // `./color` builds `dist/color.mjs` from `src/lib/color/index.ts`: no name
    // convention leads from one to the other, so only the package's table can.
    const ui = {
      dir: "/repo/packages/ui",
      manifest: {
        name: "@x/ui",
        exports: { "./color": { import: { default: "./dist/color.mjs" } } },
      },
    };
    const io = fakeIo({ "/repo/packages/ui/src/lib/color/index.ts": "" });
    const resolve = (entrySources?: ReadonlyMap<string, string>) =>
      makeResolver(
        new Map(),
        new Map([
          ["@x/ui", { ...ui, ...(entrySources ? { entrySources } : {}) }],
        ]),
        io
      )("/repo/packages/admin/src/a.ts", "@x/ui/color");
    expect(resolve(new Map([["./color", "src/lib/color/index.ts"]]))).toEqual({
      kind: "file",
      file: "/repo/packages/ui/src/lib/color/index.ts",
    });
    // The control: by the name convention alone it is unresolved, and fails.
    expect(resolve()).toEqual({ kind: "unresolved", specifier: "@x/ui/color" });
  });

  it("resolves the design system's nested subpaths in this repository", () => {
    const workspace = readWorkspace(PACKAGES, realIo);
    const resolve = makeResolver(new Map(), workspace, realIo);
    expect(
      resolve(join(PACKAGES, "admin/src/a.ts"), "@nextlyhq/ui/color")
    ).toEqual({
      kind: "file",
      file: join(PACKAGES, "ui/src/lib/color/index.ts"),
    });
  });

  it("resolves a NodeNext .js specifier to the .ts beside it", () => {
    const io = fakeIo({ "/p/banner.ts": "" });
    expect(resolveSourceFile("/p/banner.js", io)).toBe("/p/banner.ts");
  });

  it("reads both export-condition shapes", () => {
    expect(pickImportCondition({ types: "./d.d.ts", import: "./d.mjs" })).toBe(
      "./d.mjs"
    );
    expect(
      pickImportCondition({ import: { types: "./d.d.ts", default: "./d.mjs" } })
    ).toBe("./d.mjs");
  });

  it.each([
    "pg-boss",
    "postgres-array",
    "react",
    "nextly/config",
    "@scope/fs",
    "fs-extra-like",
    "server-only-ish",
  ])("leaves %s alone", name => expect(serverOnlyKind(name)).toBe(null));
});
