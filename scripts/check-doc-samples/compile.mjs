/**
 * Compiling a set of samples against the workspace's built packages.
 *
 * The two-pass compile shared by the gate and the audit, the check that the
 * packages are built, the resolution tree and compiler options the samples are
 * compiled with, and the semantic and deprecation probes read from the same
 * program. Part of `scripts/check-doc-samples.mjs`, which re-exports it.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { deprecatedPropertiesOf } from "../deprecated-properties.mjs";
import { compile as compileWithTsc } from "../tsc-cli.mjs";

import { SUPPLIED_BY_THE_READER } from "./diagnostics.mjs";
import { UNPARSED, parseSample } from "./parse.mjs";
import { ROOT, extensionFor } from "./samples.mjs";

/**
 * Compile a set of samples and return the diagnostics worth reading.
 *
 * Shared by the gate and the documentation audit so both judge a sample the
 * same way; two compilers with two sets of filters would disagree and the
 * disagreement would be invisible.
 */
/**
 * Compile a set of samples and return the diagnostics worth reading.
 *
 * Uses the TypeScript compiler API rather than parsing `tsc` output, for two
 * reasons that both bit an earlier version. The API separates syntactic from
 * semantic diagnostics itself, where guessing from the error code does not:
 * TS1192, "module has no default export", is semantic despite its TS1xxx code,
 * and reading it as a parse error discarded a whole sample's real findings. And
 * a diagnostic carries the file it came from, so the sample that failed to
 * parse can be set aside on its own rather than taking its whole page with it.
 *
 * Two passes, because TypeScript stops at parse errors: one sample that does
 * not parse suppresses every semantic diagnostic in the program. Measured, not
 * assumed. One malformed block in the documentation was hiding 162 findings
 * behind a report of 7, which would have read as good news.
 *
 * Shared by the gate and the documentation audit so both judge a sample the
 * same way; two compilers with two sets of filters would disagree, and the
 * disagreement would be invisible.
 */
export function compile(samples, label, ignore = SUPPLIED_BY_THE_READER) {
  suppressedByTheReaderRule.length = 0;
  const first = compileOnce(samples, label, ignore);
  if (first.unparsed.length === 0) return first.diagnostics;
  // Only the samples that failed to parse, identified by the file TypeScript
  // named, not by the page they sit on.
  const broken = new Set(first.unparsed.map(d => d.origin));
  const rest = samples.filter(s => !broken.has(`${s.file}#${String(s.index)}`));
  return [
    ...first.unparsed.map(d => d.text),
    ...compileOnce(rest, `${label}-2`, ignore).diagnostics,
  ];
}

/**
 * Give the temporary compile directory the module tree a reader would have.
 *
 * Every entry of the repository's own `node_modules` is linked, so a sample
 * naming a real third-party dependency resolves, and every publishable package
 * in this workspace is linked under the name it publishes as, so `nextly` and
 * `@nextlyhq/*` resolve to the code in this commit.
 *
 * Linked as packages rather than mapped with `paths`, because a path mapping
 * would answer for a subpath the package does not export. The exports map is
 * exactly what a sample can get wrong: three snippets in the authentication
 * guide imported `nextly/lib/env`, which is not in it, and a reader following
 * them got ERR_PACKAGE_PATH_NOT_EXPORTED. A harness that bypassed the map
 * would have called those three fine.
 */
/**
 * Refuse to judge the documentation with the packages half-built.
 *
 * Samples resolve `nextly` through its exports map, which points at `dist`. A
 * tree that is absent, or being rewritten by a concurrent build, resolves the
 * runtime entry and not its types, and TypeScript then reports every import as
 * implicitly `any`: one run mid-build produced 182 of those and called them
 * findings against the pages. The pages were not the problem, and a check that
 * names the wrong cause is worse than one that does not run.
 */
export function requireBuiltPackages() {
  // EVERY publishable package, not just `nextly`. A partial build such as
  // `pnpm --filter nextly... build` satisfied a check that looked only at the
  // core: imports from an unbuilt sibling then emitted TS2307, the local
  // manifest showed the subpath as declared, and the diagnostic was filed
  // against the page. The tree was at fault, and the page took the blame.
  const unbuilt = [];
  for (const dirent of readdirSync(join(ROOT, "packages"), {
    withFileTypes: true,
  })) {
    if (!dirent.isDirectory()) continue;
    const dir = join(ROOT, "packages", dirent.name);
    try {
      const manifest = JSON.parse(
        readFileSync(join(dir, "package.json"), "utf-8")
      );
      if (manifest.private || !manifest.name || !manifest.types) continue;
      if (!existsSync(join(dir, manifest.types))) unbuilt.push(manifest.name);
    } catch {
      // Unreadable manifests are not packages a sample can import.
    }
  }
  if (unbuilt.length > 0) {
    console.error(
      `doc samples: ${String(unbuilt.length)} workspace package(s) have no built types, ` +
        "so a sample importing one cannot resolve it and the page would take " +
        "the blame.\n  Build first: pnpm turbo build --filter='./packages/*'\n"
    );
    for (const name of unbuilt) console.error(`  ${name}`);
    process.exit(1);
  }
  const types = join(ROOT, "packages", "nextly", "dist", "index.d.mts");
  if (existsSync(types)) return;
  console.error(
    "doc samples: packages/nextly/dist/index.d.mts is missing, so the samples " +
      "cannot resolve the types they are checked against.\n" +
      "  Build first: pnpm turbo build --filter='./packages/*'\n" +
      "  Nothing was checked, and no finding here would have been about the docs."
  );
  process.exit(1);
}

function linkResolutionTree(dir) {
  const modules = join(dir, "node_modules");
  mkdirSync(modules, { recursive: true });
  for (const entry of readdirSync(join(ROOT, "node_modules"))) {
    if (entry === ".bin") continue;
    const source = join(ROOT, "node_modules", entry);
    // A scope is copied as a directory of links rather than linked whole.
    // Linking the directory made every later write to `@nextlyhq/<pkg>` follow
    // it back into the repository's own install: a run left eighteen links
    // there that pnpm had not declared, and because this check runs before
    // lint and typecheck, those later steps could then resolve packages this
    // workspace does not depend on. A checker must not be able to change the
    // tree it is checking.
    if (entry.startsWith("@")) {
      const scope = join(modules, entry);
      mkdirSync(scope, { recursive: true });
      for (const scoped of readdirSync(source)) {
        symlinkSync(join(source, scoped), join(scope, scoped), "dir");
      }
      continue;
    }
    symlinkSync(source, join(modules, entry), "dir");
  }
  // Everything the workspace packages themselves depend on, which the root
  // does not have: pnpm installs a package's dependencies beside it, so `next`
  // lives at packages/nextly/node_modules/next and `@types/node` beside it,
  // while the workspace root has neither. Without this the checker could not
  // resolve `next`, `next/navigation` or `next/image` and reported them as
  // findings against pages that were right — a reader's project has Next.js,
  // and so does this repository, one directory further down. `types: ["node"]`
  // resolved to nothing for the same reason and blamed the docs for it.
  //
  // First writer wins, so the root's copy of a shared dependency is the one a
  // sample sees, which is the version the workspace resolves for itself.
  const linkInto = (source, target) => {
    if (existsSync(target)) return;
    symlinkSync(source, target, "dir");
  };
  for (const dirent of readdirSync(join(ROOT, "packages"), {
    withFileTypes: true,
  })) {
    const nested = join(ROOT, "packages", dirent.name, "node_modules");
    if (!dirent.isDirectory() || !existsSync(nested)) continue;
    for (const entry of readdirSync(nested)) {
      if (entry === ".bin") continue;
      if (entry.startsWith("@")) {
        const scope = join(modules, entry);
        mkdirSync(scope, { recursive: true });
        for (const scoped of readdirSync(join(nested, entry))) {
          linkInto(join(nested, entry, scoped), join(scope, scoped));
        }
        continue;
      }
      linkInto(join(nested, entry), join(modules, entry));
    }
  }
  for (const dirent of readdirSync(join(ROOT, "packages"), {
    withFileTypes: true,
  })) {
    if (!dirent.isDirectory()) continue;
    const source = join(ROOT, "packages", dirent.name);
    let manifest;
    try {
      manifest = JSON.parse(
        readFileSync(join(source, "package.json"), "utf-8")
      );
    } catch {
      continue;
    }
    // A package nobody can install is not a package a sample may import.
    if (manifest.private || !manifest.name) continue;
    const target = join(modules, manifest.name);
    // Only ever inside the temporary tree: the scope above it is a real
    // directory made here, so removing and relinking cannot reach the
    // repository's install.
    mkdirSync(dirname(target), { recursive: true });
    rmSync(target, { recursive: true, force: true });
    symlinkSync(source, target, "dir");
  }
}

/**
 * The compiler options the samples are checked under, as a tsconfig spells
 * them: the command line reads them from a written tsconfig, and the program
 * the deprecation audit asks is converted from the same object.
 */
function samplesCompilerOptions(dir) {
  return {
    noEmit: true,
    strict: true,
    target: "es2022",
    jsx: "react-jsx",
    module: "esnext",
    moduleResolution: "bundler",
    skipLibCheck: true,
    lib: ["es2022", "dom"],
    // Named explicitly, because `typeRoots` otherwise resolves by walking up
    // from the process's directory rather than from the files being
    // compiled, and this workspace keeps type packages under `.pnpm/` with
    // no `@types` at the root. Without it every run reported "Cannot find
    // type definition file for 'node'" as a finding against the docs.
    typeRoots: [join(dir, "node_modules", "@types")],
    // Node's globals, and nothing else. These samples are Next.js and Node
    // files: they read `process.env.DATABASE_URL`, which every reader's
    // project types and this harness did not, so the audit reported `process`
    // as an error a reader would hit when the reader is the one person who
    // never sees it. Named rather than left open, because `types` with no
    // entry pulls in every @types package this site happens to install and
    // would start excusing globals a reader's project does not have.
    types: ["node"],
  };
}

/**
 * A file compiled beside the samples with one error only type-checking finds,
 * so a run says whether it type-checked at all.
 */
const SEMANTIC_PROBE = {
  file: "__semantic_probe__.ts",
  source: 'const probe: number = "";\nexport {};\n',
  code: "TS2322",
};

/**
 * A file audited beside the samples that writes one property its own type
 * deprecates, so a run says whether the deprecated-property audit could answer
 * at all: an audit that answered nothing reads exactly like a corpus with no
 * deprecated property in it.
 */
const DEPRECATION_PROBE = {
  file: "__deprecation_probe__.ts",
  source:
    "export interface Probe {\n  /** @deprecated probe */\n  old?: number;\n}\nexport const probe: Probe = { old: 1 };\n",
  name: "old",
};

/**
 * `{ file, found }` for each of `files`: the deprecated properties it writes,
 * from the compiler's language server through `audit`. The probe is audited
 * with them, and a run that did not report it, or left a file unanswered, is
 * refused.
 */
export function deprecationsIn(
  dir,
  files,
  probe,
  audit = deprecatedPropertiesOf
) {
  const found = audit(dir, [...files, probe]);
  const answered = [...files, probe].every(file => Array.isArray(found[file]));
  if (!answered || !found[probe].some(d => d.name === DEPRECATION_PROBE.name)) {
    throw new Error(
      "doc samples: the deprecated-property audit did not answer for every file and its probe, so its silence proves nothing"
    );
  }
  return files.map(file => ({ file, found: found[file] }));
}

/**
 * Whether a run type-checked, and the diagnostics that are not the probe's.
 *
 * tsc stops before type-checking when any file fails to parse, and reports the
 * parse errors alone. Which of the two happened is read off the probe: its one
 * type error appears exactly when type-checking ran. Asked of the run rather
 * than guessed from the codes, as the compiler API's own split into syntactic
 * and semantic diagnostics was. A run that did neither is refused.
 */
function readProbe(reported, isProbe) {
  const inProbe = d => d.file !== undefined && isProbe(d.file);
  const checked = reported.some(
    d => inProbe(d) && d.code === SEMANTIC_PROBE.code
  );
  const ownDiagnostics = reported.filter(d => !inProbe(d));
  if (!checked && !ownDiagnostics.some(d => d.file !== undefined)) {
    throw new Error(
      `doc samples: tsc neither type-checked the samples nor reported a parse error:\n` +
        reported.map(d => `${d.code} ${d.message}`).join("\n")
    );
  }
  return { checked, ownDiagnostics };
}

function compileOnce(samples, label, ignore = SUPPLIED_BY_THE_READER) {
  const dir = mkdtempSync(join(tmpdir(), `nextly-${label}-`));
  // Flattened temp names are unreadable in a diagnostic, so keep the way back
  // to the file a person can open.
  const origin = new Map();
  const fileNames = [];
  // The samples the deprecated-property audit can read: it parses each one, and
  // a sample that does not parse has its parse error reported by the compile.
  const parsed = [];
  try {
    // A counter, not the path with its punctuation replaced. That mapping is
    // not injective — `guides/foo-bar.mdx` and `guides/foo/bar.mdx` both become
    // `guides_foo_bar_mdx` — so two samples could land on one filename, the
    // second overwriting the first while both were counted as compiled. The
    // readable part is kept as a prefix, and the number makes it unique.
    let n = 0;
    for (const s of samples) {
      n += 1;
      const readable = s.file.replace(/[^\w]/g, "_");
      const full = join(
        dir,
        `${readable}__${String(s.index)}__${String(n)}.${extensionFor(s)}`
      );
      origin.set(full, `${s.file}#${String(s.index)}`);
      // `export {}` makes every file a module, whatever it contains. A file
      // with no import or export is a SCRIPT, and every script in one Program
      // shares a global scope: a declaration on one page could satisfy a
      // missing name on another, or change its inferred type, and two pages
      // declaring the same name produced clashes this then discarded as
      // harness artefacts. Appended, so no diagnostic's line number moves.
      writeFileSync(full, `${s.code}\n\nexport {};\n`);
      fileNames.push(full);
      if (parseSample(s.code, extensionFor(s)) !== UNPARSED) parsed.push(full);
    }
    linkResolutionTree(dir);

    const options = samplesCompilerOptions(dir);
    const probe = join(dir, SEMANTIC_PROBE.file);
    writeFileSync(probe, SEMANTIC_PROBE.source);
    const deprecationProbe = join(dir, DEPRECATION_PROBE.file);
    writeFileSync(deprecationProbe, DEPRECATION_PROBE.source);
    const config = join(dir, "tsconfig.json");
    writeFileSync(
      config,
      JSON.stringify({
        compilerOptions: options,
        files: [...fileNames, probe, deprecationProbe],
      })
    );
    // The compiler's command line, which every TypeScript version answers the
    // same way, rather than its JavaScript API.
    const { checked, ownDiagnostics } = readProbe(
      compileWithTsc(["-p", config], dir),
      file => resolve(dir, file) === probe
    );

    const render = d => {
      const file = d.file === undefined ? undefined : resolve(dir, d.file);
      const where = file === undefined ? "?" : (origin.get(file) ?? file);
      // The chain on one line, each step after the first keeping its depth,
      // as the compiler API's `flattenDiagnosticMessageText(text, " ")` wrote
      // it: identities in the baseline are read from this text.
      const message = [d.message.split("\n")[0], ...d.chain].join(" ");
      return {
        origin: where,
        text: `${where}:${String(d.line ?? 0)}  error ${d.code}: ${message}`,
      };
    };

    // Suppressed diagnostics are counted, not vanished. Each pattern here is
    // keyed on `unknown` or `{}`, which in these pages comes from document
    // fields a reader's `nextly generate:types` would answer and this checkout
    // cannot. Nothing in a diagnostic proves that origin, though, so a genuine
    // mistake that happens to involve `unknown` would be dropped too — and a
    // suppression nobody can see is the one kind this gate must not have. The
    // report says how many were suppressed and by which rule, so the number is
    // available to argue with.
    const keep = d => {
      const rule = ignore.find(re => re.test(d.text));
      if (!rule) return true;
      suppressedByTheReaderRule.push({ rule: String(rule), text: d.text });
      return false;
    };

    // The compiler's own complaints about its setup, which name no file. A
    // production-only install without @types/node reports TS2688 here and
    // nothing anywhere else, so an otherwise simple sample would compile to an
    // empty diagnostics list and the gate would report success having loaded
    // neither the Node types it asked for nor the standard library.
    const setup = ownDiagnostics
      .filter(d => d.file === undefined)
      .map(render)
      .filter(keep);
    const inFiles = ownDiagnostics
      .filter(d => d.file !== undefined)
      .map(render)
      .filter(keep);
    // A run that never reached type-checking reported parse errors only.
    const unparsed = checked ? [] : inFiles;
    // Deprecations, asked of the compiler's language server rather than read
    // off the diagnostics: the compiler reports none for a deprecated property
    // written in an object literal (`deprecated-properties.mjs` says why).
    // Rendered in the same shape as everything else and put in the same list,
    // so the classifier charges the page and the conservation count downstream
    // sees it without a bucket of its own. TS6385 is TypeScript's own code for
    // this sentence, used rather than an invented one so a reader can look it
    // up.
    const deprecated = deprecationsIn(dir, parsed, deprecationProbe).flatMap(
      ({ file, found }) => {
        const where = origin.get(file) ?? file;
        return found.map(d => ({
          origin: where,
          text:
            `${where}:${String(d.line)}  error TS6385: '${d.name}' is deprecated.` +
            (d.note ? ` ${d.note}` : ""),
        }));
      }
    );
    const diagnostics = [
      ...setup.map(d => d.text),
      ...inFiles.map(d => d.text),
      ...deprecated.filter(keep).map(d => d.text),
    ];
    return { unparsed, diagnostics };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * What the reader-supplied rules dropped in the last compile.
 *
 * Module-level rather than returned, so the many callers of `compile` do not
 * all have to thread it through; the audit reads it straight after the compile
 * it belongs to.
 */
export const suppressedByTheReaderRule = [];
