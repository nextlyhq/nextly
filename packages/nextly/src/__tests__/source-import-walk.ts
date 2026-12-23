/**
 * A static walk over the package's source: what a file loads with it, and,
 * asked, what its `import()`s load when they run, through the repository's one
 * reader of what a file loads, with no module evaluated, so a test built on it
 * is light itself.
 *
 * Type-only references erase. An `import()` loads only when it runs, so it is
 * followed only when asked. Its limit: an `import()` that runs while the
 * module initialises (a top-level `await import()`, or one inside a function
 * called at load) is read as deferred, because telling those apart needs
 * control-flow analysis.
 *
 * Resolution is the package's own: relative paths, the `paths` in its
 * `tsconfig.json`, and explicit `.ts`/`.js` extensions. A reference it cannot
 * read or resolve is reported rather than counted as importing nothing, and so
 * is one to the package by its own name (`nextly`, `nextly/runtime`): that
 * loads a built entry, which re-exports the registry, from inside it.
 *
 * @module __tests__/source-import-walk
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep, win32 } from "node:path";
import { fileURLToPath } from "node:url";

import {
  moduleSpecifierRefs,
  UNRESOLVABLE_SPECIFIER,
} from "@nextlyhq/module-specifiers";

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const SRC = join(PACKAGE, "src");

/** A module under `src`, with `/` on every platform. */
export const fromSrc = (file: string): string =>
  relative(SRC, file).split(sep).join("/");

/** The package's own name, which a file inside it may import itself by. */
export const PACKAGE_NAME = (
  JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8")) as {
    name: string;
  }
).name;

/** Whether a specifier names this package itself, or one of its subpaths. */
export const isSelfReference = (specifier: string): boolean =>
  specifier === PACKAGE_NAME || specifier.startsWith(`${PACKAGE_NAME}/`);

/**
 * The `paths` of the package's `tsconfig.json`, longest prefix first, which is
 * the order TypeScript tries them in.
 */
const PATHS = Object.entries(
  (
    JSON.parse(readFileSync(join(PACKAGE, "tsconfig.json"), "utf8")) as {
      compilerOptions: { paths?: Record<string, string[]> };
    }
  ).compilerOptions.paths ?? {}
).sort(([a], [b]) => b.replace("*", "").length - a.replace("*", "").length);

/** The paths a non-relative specifier maps to, or undefined for a package. */
export function aliased(specifier: string): string[] | undefined {
  for (const [pattern, targets] of PATHS) {
    const star = pattern.indexOf("*");
    if (star === -1) {
      if (specifier === pattern) return targets.map(t => resolve(PACKAGE, t));
      continue;
    }
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
      const rest = specifier.slice(
        prefix.length,
        specifier.length - suffix.length
      );
      return targets.map(t => resolve(PACKAGE, t.replace("*", rest)));
    }
  }
  return undefined;
}

/**
 * The files a path may name: as written, by extension, or as a folder. A
 * folder's index is joined with the platform's separator, so on Windows it is
 * spelled as every other path in the walk is; joined with `/`, it named the
 * same file in a spelling no lookup matched, and a module loaded as a folder
 * read as never reached.
 */
export function candidatesFor(
  base: string,
  path: Pick<typeof win32, "join"> = { join }
): string[] {
  const candidates = /\.[cm]?[jt]sx?$/.test(base)
    ? [base, base.replace(/\.([cm]?)js(x?)$/, ".$1ts$2")]
    : [];
  candidates.push(
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx")
  );
  return candidates;
}

/**
 * The source file a path names, of the candidates that exist. A JSON file
 * named as written is one too, and comes first: the build bundles it as
 * data, so it is reached, and loads nothing of its own (`edgesOf`). Where
 * there is none, the path is read as any other, as a source or a folder.
 */
export function sourceFile(base: string): string | undefined {
  const candidates = [
    ...(base.endsWith(".json") ? [base] : []),
    ...candidatesFor(base),
  ];
  return candidates.find(file => existsSync(file) && statSync(file).isFile());
}

/** A module a file loads, and whether it loads only when it runs. */
type Edge =
  | { kind: "module"; target: string; dynamic: boolean }
  | {
      kind: "unread" | "unresolved" | "self-reference";
      detail: string;
      dynamic: boolean;
    };

/**
 * Each file's runtime edges, read once: every command's walk crosses the same
 * shared modules, and parsing them per walk made this test slow.
 */
const edgeCache = new Map<string, Edge[]>();

function edgesOf(file: string): Edge[] {
  const cached = edgeCache.get(file);
  if (cached) return cached;
  // Data imports nothing.
  if (file.endsWith(".json")) return [];
  const edges: Edge[] = [];
  for (const ref of moduleSpecifierRefs(readFileSync(file, "utf8"), file)) {
    if (ref.typeOnly) continue;
    const { specifier, dynamic } = ref;
    if (specifier === UNRESOLVABLE_SPECIFIER) {
      edges.push({ kind: "unread", detail: fromSrc(file), dynamic });
      continue;
    }
    if (isSelfReference(specifier)) {
      edges.push({
        kind: "self-reference",
        detail: `${fromSrc(file)}: ${specifier}`,
        dynamic,
      });
      continue;
    }
    const bases = specifier.startsWith(".")
      ? [resolve(dirname(file), specifier)]
      : aliased(specifier);
    // A package, resolved outside this source tree.
    if (bases === undefined) continue;
    const target = bases.map(sourceFile).find(found => found !== undefined);
    edges.push(
      target === undefined
        ? {
            kind: "unresolved",
            detail: `${fromSrc(file)}: ${specifier}`,
            dynamic,
          }
        : { kind: "module", target, dynamic }
    );
  }
  edgeCache.set(file, edges);
  return edges;
}

export interface Walk {
  /** Each module reached, mapped to the module that imported it. */
  from: Map<string, string | null>;
  /** References the walk could not read or resolve. */
  problems: string[];
}

/**
 * What `entry` loads. With `lazy`, an `import()` is followed too. A module in `stopAt` is reached
 * but not walked past: what it loads is left out, as for a registry whose entries load only when
 * one is chosen. `stopAt` is anything that answers `has`, so a set of modules or a rule over them,
 * such as every module outside one folder, which keeps a walk inside that folder.
 */
export function loads(
  entry: string,
  lazy = false,
  stopAt: Pick<ReadonlySet<string>, "has"> = new Set()
): Walk {
  const walk: Walk = { from: new Map([[entry, null]]), problems: [] };
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    for (const edge of edgesOf(file)) {
      const next = followEdge(walk, file, edge, lazy);
      // Reached either way; walked past only when it is not a registry the caller stops at.
      if (next !== undefined && !stopAt.has(next)) queue.push(next);
    }
  }
  return { from: walk.from, problems: [...new Set(walk.problems)] };
}

/**
 * One edge of `file`, recorded in `walk`: the module it newly reaches, or undefined for an edge the
 * walk does not follow (an `import()` when not `lazy`, a module already reached) or cannot (a
 * problem, kept in `walk.problems`).
 */
function followEdge(
  walk: Walk,
  file: string,
  edge: Edge,
  lazy: boolean
): string | undefined {
  if (edge.dynamic && !lazy) return undefined;
  if (edge.kind !== "module") {
    walk.problems.push(`${edge.kind}: ${edge.detail}`);
    return undefined;
  }
  if (walk.from.has(edge.target)) return undefined;
  walk.from.set(edge.target, file);
  return edge.target;
}

/** The import chain from the walk's entry to `module`. */
export function chainTo(walk: Walk, module: string): string {
  const chain: string[] = [];
  for (let at: string | null | undefined = module; at; at = walk.from.get(at)) {
    chain.unshift(fromSrc(at));
  }
  return chain.join(" > ");
}
