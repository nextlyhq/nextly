#!/usr/bin/env node
/**
 * Fails when an AI or MCP library is anywhere in core's dependency tree.
 *
 * Core's packages (`nextly` with its CLI, `@nextlyhq/admin` and
 * `@nextlyhq/plugin-sdk`) hold no AI SDK, provider SDK, MCP SDK or agent
 * framework, directly or through anything they depend on: those change far
 * faster than a CMS core and belong to the opt-in packages (`@nextlyhq/plugin-ai`,
 * `@nextlyhq/mcp`, `@nextlyhq/plugin-mcp`). A manifest check sees only the
 * direct dependencies, and an indirect one ships just the same, so this
 * walks the resolved tree in `pnpm-lock.yaml` and names the path that
 * brought a library in. The workspace root's packages are walked too: Node
 * resolves a bare import from a core package up through the root's
 * `node_modules`, so a library the root holds is importable from core
 * whether or not a core manifest declares it.
 *
 * Two modes:
 *
 *   node scripts/check-core-ai-libraries.mjs [--lockfile <path>]
 *     The resolved tree in `pnpm-lock.yaml` (the working directory's, or
 *     the one named) of each core package: its dependencies,
 *     optional dependencies and development dependencies, then everything
 *     those resolve to, through workspace links too.
 *
 *   node scripts/check-core-ai-libraries.mjs --installed <node_modules>
 *     The modules actually installed in a project, for a project made
 *     without the opt-in packages.
 *
 * Reads the lockfile as text with no dependencies of its own, so it runs in
 * a job that installs nothing, and a pull request's lockfile is judged by
 * the checker from the branch it merges into without running anything of
 * the change's.
 *
 * @module scripts/check-core-ai-libraries
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

/** Core's packages, by their workspace directory in the lockfile. */
export const CORE_IMPORTERS = [
  "packages/nextly",
  "packages/admin",
  "packages/plugin-sdk",
];

/**
 * The workspace root, as the lockfile names its importer. Its packages sit
 * in the root `node_modules`, which every core package resolves from.
 */
export const ROOT_IMPORTER = ".";

/** What the lockfile check walks: core's packages and the root they resolve from. */
export const WALKED_IMPORTERS = [...CORE_IMPORTERS, ROOT_IMPORTER];

/**
 * The libraries core may never hold: exact names, scopes (ending in `/`)
 * whose every package counts, and families (ending in `-`) whose every
 * name with that start counts.
 */
export const AI_LIBRARIES = [
  "ai",
  "@ai-sdk/",
  "@modelcontextprotocol/",
  "openai",
  "@anthropic-ai/",
  "@google/generative-ai",
  "@google/genai",
  "@mistralai/",
  "cohere-ai",
  "groq-sdk",
  "ollama",
  "replicate",
  "langchain",
  "@langchain/",
  "llamaindex",
  "@llamaindex/",
  // Every Bedrock client: runtime, agents, agent runtime and the rest.
  "@aws-sdk/client-bedrock",
  "@aws-sdk/client-bedrock-",
  "@azure/openai",
  "@azure/ai-inference",
  "@azure-rest/ai-inference",
  "@openai/",
  "@huggingface/inference",
  "@huggingface/transformers",
  "@mastra/",
  "@google-cloud/vertexai",
  // MCP servers and adapters outside the protocol's own scope.
  "mcp-handler",
  "@vercel/mcp-adapter",
  "fastmcp",
];

/** Whether a package name is one of {@link AI_LIBRARIES}. */
export function isAILibrary(name) {
  return AI_LIBRARIES.some(library =>
    library.endsWith("/") || library.endsWith("-")
      ? name.startsWith(library)
      : name === library
  );
}

/** A YAML scalar as pnpm writes it: plain or single-quoted. */
function unquote(text) {
  const value = text.trim();
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  if (value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1);
  return value;
}

/** A `key: value` or `key:` line, with its key unquoted. */
function keyValue(line) {
  const text = line.trim();
  // A quoted key may itself hold `: ` (`'a@1(b: c)'`), so it is read whole.
  const quoted = /^('(?:[^']|'')*'|"[^"]*")\s*:(.*)$/.exec(text);
  if (quoted) return { key: unquote(quoted[1]), value: quoted[2].trim() };
  const at = text.indexOf(":");
  if (at === -1) return null;
  return { key: text.slice(0, at), value: text.slice(at + 1).trim() };
}

const indentOf = line => line.length - line.trimStart().length;

/** The dependency groups this reads, in importers and snapshots. */
const IMPORTER_GROUPS = new Set([
  "dependencies",
  "optionalDependencies",
  "devDependencies",
]);
const SNAPSHOT_GROUPS = new Set(["dependencies", "optionalDependencies"]);

/** The document that holds the project: its importers name workspace packages. */
function projectDocument(text) {
  const documents = text.split(/^---\s*$/m).filter(doc => doc.trim() !== "");
  return (
    documents.find(doc => /^ {2}packages\//m.test(doc)) ??
    documents[documents.length - 1] ??
    ""
  );
}

/**
 * One line of `importers`, by its depth: an importer, one of its dependency
 * groups, a dependency, or the dependency's resolved `version`.
 */
function readImporterLine(state, indent, { key, value }) {
  if (indent === 2) {
    state.owner = { groups: new Map() };
    state.lock.importers.set(key, state.owner);
    state.group = state.dependency = null;
  } else if (indent === 4 && state.owner) {
    state.group = IMPORTER_GROUPS.has(key) ? new Map() : null;
    if (state.group) state.owner.groups.set(key, state.group);
    state.dependency = null;
  } else if (indent === 6 && state.group) {
    state.dependency = key;
    if (value !== "") state.group.set(key, inlineVersion(value));
  } else if (indent === 8 && state.dependency && key === "version") {
    state.group?.set(state.dependency, unquote(value));
  }
}

/**
 * The version of a dependency written on one line (`name: {specifier: x,
 * version: y}`), or none when it cannot be read: kept with none, the walk
 * reports it unresolved rather than passing it.
 */
function inlineVersion(value) {
  const version = /\bversion:\s*('(?:[^']|'')*'|"[^"]*"|[^,}\s]+)/.exec(value);
  return version ? unquote(version[1]) : "";
}

/** One line of `snapshots`: a resolved package, a group, or a dependency. */
function readSnapshotLine(state, indent, { key, value }) {
  if (indent === 2) {
    state.owner = { dependencies: new Map() };
    state.lock.snapshots.set(key, state.owner);
    state.group = null;
  } else if (indent === 4 && state.owner) {
    state.group = SNAPSHOT_GROUPS.has(key) ? state.owner.dependencies : null;
  } else if (indent === 6 && state.group) {
    state.group.set(key, unquote(value));
  }
}

const SECTION_READERS = {
  importers: readImporterLine,
  snapshots: readSnapshotLine,
};

/**
 * The project's resolved tree from `pnpm-lock.yaml`: for each importer, its
 * dependencies by group (name to resolved version); for each snapshot (a
 * resolved package, keyed `name@version`), what it depends on.
 *
 * The lockfile may hold more than one document (pnpm's own toolchain comes
 * first); the project's is the one whose importers name a workspace package.
 */
export function readLockfile(text) {
  const state = {
    lock: { importers: new Map(), snapshots: new Map() },
    reader: undefined,
    owner: null,
    group: null,
    dependency: null,
  };
  for (const raw of projectDocument(text).split("\n")) {
    if (raw.trim() === "" || raw.trimStart().startsWith("#")) continue;
    const entry = keyValue(raw);
    if (entry === null) continue;
    const indent = indentOf(raw);
    if (indent === 0) {
      state.reader = SECTION_READERS[entry.key];
      state.owner = state.group = state.dependency = null;
    } else {
      state.reader?.(state, indent, entry);
    }
  }
  return state.lock;
}

/** The package name a snapshot key names: `@a/b@1(c@2)` is `@a/b`. */
function nameOfSnapshot(key) {
  const at = key.indexOf("@", key.startsWith("@") ? 1 : 0);
  return at === -1 ? key : key.slice(0, at);
}

/**
 * Where a dependency resolves: a workspace importer for `link:`, otherwise
 * a snapshot key. An alias (`foo: real@1.0.0`) names the real package.
 */
function resolve(fromImporter, name, version) {
  if (version.startsWith("link:")) {
    const target = posix.normalize(
      posix.join(fromImporter ?? ".", version.slice("link:".length))
    );
    return { importer: target };
  }
  // An alias names the real package before its version (`real@1.0.0`); a
  // plain version holds an `@` only inside its peer suffix (`1.0.0(p@2)`).
  if (/^(@[^@/]+\/)?[^@/(]+@/.test(version.split("(")[0])) {
    return { snapshot: version };
  }
  return { snapshot: `${name}@${version}` };
}

/**
 * Every AI or MCP library in the resolved tree of `roots` (importer paths),
 * each with the path from its root that brought it in, shortest first.
 * Every workspace package's development dependencies count, not only the
 * roots': a build bundles what it imports, and a development dependency
 * inlined into `dist` ships with the package. A workspace package's peers,
 * which the lockfile does not record as peers, are read from its manifest
 * through `peersOf` where one is given (`{ name, optional }` each): one that
 * is an AI library is found by its name, and a required one is walked
 * through the version the package itself resolves it to, since an installer
 * that adds required peers ships its whole tree.
 *
 * `unresolved` lists what the tree points at that the lockfile does not
 * hold, a required peer the package does not resolve included. A subtree
 * that cannot be read is one the check cannot vouch for, so the check fails
 * on it rather than passing over it.
 */
export function walkCoreTree(
  lock,
  roots = WALKED_IMPORTERS,
  { peersOf, nameOf } = {}
) {
  const found = [];
  const unresolved = [];
  const seen = new Set();
  const queue = roots.map(root => ({
    importer: root,
    path: [root === ROOT_IMPORTER ? "the workspace root" : root],
    isRoot: true,
  }));
  while (queue.length > 0) {
    const node = queue.shift();
    const id = nodeId(node);
    if (seen.has(id)) continue;
    seen.add(id);
    const dependencies = dependenciesOf(lock, node);
    if (dependencies === undefined) {
      unresolved.push({
        entry: node.importer ?? node.snapshot,
        path: node.path,
      });
      continue;
    }
    const peers = peersOfImporter(node, peersOf);
    found.push(...peerLibraries(node, peers));
    unresolved.push(...unresolvedPeers(node, peers, dependencies));
    for (const [name, version] of dependencies) {
      const step = stepTo(node, name, version, nameOf);
      if (step.library) found.push({ library: step.library, path: step.path });
      else queue.push(step.next);
    }
  }
  return { libraries: found, unresolved, reached: seen.size };
}

/** A workspace package's peers, read through `peersOf`; none for a snapshot. */
function peersOfImporter(node, peersOf) {
  if (node.importer === undefined || peersOf === undefined) return [];
  return peersOf(node.importer);
}

/** The AI libraries among a workspace package's peers, by name. */
function peerLibraries(node, peers) {
  return peers
    .filter(peer => isAILibrary(peer.name))
    .map(peer => ({
      library: peer.name,
      path: [...node.path, `${peer.name} (peer)`],
    }));
}

/**
 * The required peers a workspace package does not resolve itself. One it
 * resolves is among its dependency groups, so its tree is walked with them;
 * one it does not has a tree the lockfile cannot show, and an installer
 * that adds required peers would ship it.
 */
function unresolvedPeers(node, peers, dependencies) {
  const resolved = new Set(dependencies.map(([name]) => name));
  return peers
    .filter(peer => !peer.optional && !resolved.has(peer.name))
    .map(peer => ({
      entry: `${peer.name} (required peer)`,
      path: [...node.path, `${peer.name} (peer)`],
    }));
}

const nodeId = node =>
  node.importer !== undefined ? `i:${node.importer}` : `s:${node.snapshot}`;

/** What a node depends on, or undefined when the lockfile does not hold it. */
function dependenciesOf(lock, node) {
  if (node.importer === undefined) {
    const snapshot = lock.snapshots.get(node.snapshot);
    return snapshot === undefined ? undefined : [...snapshot.dependencies];
  }
  const importer = lock.importers.get(node.importer);
  if (importer === undefined) return undefined;
  return [...importer.groups].flatMap(([, group]) => [...group]);
}

/**
 * One dependency of `node`: an AI library found there, or the node to walk
 * next. Each step of the path is named as the lockfile names it: a
 * workspace package by its directory, anything else by its resolved key.
 */
function stepTo(node, name, version, nameOf) {
  const next = resolve(node.importer, name, version);
  // A workspace link may be an alias too (`"llm": "workspace:openai@*"`), so
  // a linked package is named by its own manifest where it can be read.
  const realName =
    next.snapshot !== undefined
      ? nameOfSnapshot(next.snapshot)
      : (nameOf?.(next.importer) ?? name);
  const path = [...node.path, next.importer ?? next.snapshot];
  // The name that matched is the one reported: the real package's, or the
  // alias's when only the alias is a library's name.
  if (isAILibrary(realName)) return { library: realName, path };
  if (isAILibrary(name)) return { library: name, path };
  return { next: { ...next, path, isRoot: false } };
}

/**
 * Every AI or MCP library installed under `nodeModules`, by the directory
 * it is installed in: npm's nested `node_modules` included, and pnpm's
 * `.pnpm` store read through the packages it holds.
 */
export function findInstalledAILibraries(nodeModules) {
  const found = [];
  const visit = dir => {
    for (const [folder, path] of installedIn(dir)) {
      // An alias installs a package under another folder name
      // (`"llm": "npm:openai@4"`), so the manifest's name decides.
      const name = installedName(path) ?? folder;
      if (isAILibrary(name) || isAILibrary(folder)) {
        found.push({ library: name, path: [path] });
      } else {
        visit(join(path, "node_modules"));
      }
    }
  };
  visit(nodeModules);
  return found;
}

/** The `name` an installed package's manifest gives, when it can be read. */
function installedName(path) {
  try {
    const { name } = JSON.parse(
      readFileSync(join(path, "package.json"), "utf8")
    );
    return typeof name === "string" ? name : undefined;
  } catch {
    return undefined;
  }
}

/** The directories under `dir`, skipping files and `.bin`. */
function subdirectories(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter(
    entry =>
      (entry.isDirectory() || entry.isSymbolicLink()) && entry.name !== ".bin"
  );
}

/**
 * The packages installed directly in a `node_modules` directory, as
 * `[name, path]`: scoped ones under their scope, and the packages pnpm's
 * `.pnpm` store holds.
 */
function installedIn(dir) {
  return subdirectories(dir).flatMap(entry => {
    const full = join(dir, entry.name);
    if (entry.name === ".pnpm") {
      return subdirectories(full).flatMap(stored =>
        installedIn(join(full, stored.name, "node_modules"))
      );
    }
    if (entry.name.startsWith("@")) {
      return subdirectories(full).map(scoped => [
        `${entry.name}/${scoped.name}`,
        join(full, scoped.name),
      ]);
    }
    return [[entry.name, full]];
  });
}

/** The report a finding prints: the library, then the path that brought it in. */
export function describeFinding({ library, path }) {
  return `${library}: ${path.join(" > ")}`;
}

/**
 * A workspace package's peer dependencies from its manifest, each with
 * whether `peerDependenciesMeta` makes it optional: the lockfile does not
 * record a workspace package's peers, and an installer that adds required
 * peers would ship one. The root has no manifest peers to read here.
 */
function peersInManifest(dir) {
  const manifest = manifestIn(dir);
  const meta = manifest?.peerDependenciesMeta ?? {};
  return Object.keys(manifest?.peerDependencies ?? {}).map(name => ({
    name,
    optional: meta[name]?.optional === true,
  }));
}

/** A workspace package's `name`, from its manifest, when it can be read. */
function nameInManifest(dir) {
  const name = manifestIn(dir)?.name;
  return typeof name === "string" ? name : undefined;
}

/** The manifest in `dir`, or undefined when there is none to read. */
function manifestIn(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  } catch {
    return undefined;
  }
}

/** The value after `flag` in `argv`, `missing` when the flag is absent. */
function option(argv, flag, missing) {
  const at = argv.indexOf(flag);
  return at === -1 ? missing : argv[at + 1];
}

/** `--installed <node_modules>`: the modules a project installed. */
export function checkInstalled(dir) {
  if (dir === undefined || !existsSync(dir)) {
    console.error(
      `core AI libraries: no installed modules at ${dir ?? "(none given)"}.`
    );
    return 1;
  }
  return report(findInstalledAILibraries(dir), `none installed in ${dir}`);
}

/** The lockfile's resolved tree of core's packages. */
export function checkLockfile(lockfile) {
  if (lockfile === undefined || !existsSync(lockfile)) {
    console.error(
      `core AI libraries: no lockfile at ${lockfile ?? "(none given)"}.`
    );
    return 1;
  }
  const root = dirname(lockfile);
  const tree = walkCoreTree(
    readLockfile(readFileSync(lockfile, "utf8")),
    WALKED_IMPORTERS,
    {
      peersOf: importer => peersInManifest(join(root, importer)),
      nameOf: importer => nameInManifest(join(root, importer)),
    }
  );
  if (tree.unresolved.length > 0) {
    // The libraries already found are named too, so one run shows both.
    if (tree.libraries.length > 0) report(tree.libraries, "");
    console.error(
      "core AI libraries: the lockfile does not hold what these point at, so their trees were not read:"
    );
    for (const finding of tree.unresolved) {
      console.error(
        `  ${describeFinding({ library: finding.entry, path: finding.path })}`
      );
    }
    return 1;
  }
  return report(
    tree.libraries,
    `none among the ${tree.reached} packages in the resolved tree of ${CORE_IMPORTERS.join(", ")} and the workspace root`
  );
}

function main(argv) {
  return argv.includes("--installed")
    ? checkInstalled(option(argv, "--installed"))
    : checkLockfile(
        option(argv, "--lockfile", join(process.cwd(), "pnpm-lock.yaml"))
      );
}

/** Print the findings, or the clean line; the exit code they mean. */
function report(findings, clean) {
  if (findings.length === 0) {
    console.log(`core AI libraries: ${clean}.`);
    return 0;
  }
  console.error(
    "AI or MCP libraries belong to the opt-in packages (@nextlyhq/plugin-ai, @nextlyhq/mcp, @nextlyhq/plugin-mcp), never to core:"
  );
  for (const finding of findings)
    console.error(`  ${describeFinding(finding)}`);
  return 1;
}

/**
 * Whether this module is the command being run. Compared by real path: Node
 * runs a script reached through a symbolic link from its real path, while
 * `argv[1]` keeps the link, and a check that does not run must never exit 0
 * as though it had passed.
 */
function runAsCommand() {
  if (!process.argv[1]) return false;
  try {
    return (
      realpathSync(process.argv[1]) ===
      realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (runAsCommand()) {
  process.exitCode = main(process.argv.slice(2));
}
