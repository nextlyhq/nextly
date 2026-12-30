#!/usr/bin/env node
/**
 * Design-system lint guard.
 *
 * Enforces the theming contract documented in
 * `packages/ui/docs/plugin-ui-authoring.md` across the admin and the plugin packages:
 *
 *   1. No token wrapped in a color function — `hsl(var(--x))` / `rgb(var(--x))`. Tokens are
 *      full OKLCH colors now, so wrapping them yields invalid CSS that the browser drops.
 *      Reference tokens directly: `var(--x)`. (Zero tolerance, every file.)
 *
 *   2. No hardcoded color literals (hex, or `rgb()/rgba()/hsl()/hsla()` with literal
 *      channels) in CSS files or plugin source. Colors must come from `var(--token)` /
 *      `color-mix(...)`. Exempt: mode-invariant black/white/transparent (shadows, scrims,
 *      canvas paper), `url(...)` data URIs, `placeholder` example values, the page-theme
 *      output defaults in `style-compiler.ts`, and any line marked `design-lint-ok`.
 *
 *   3. No stray `!important` in plugin packages, but a line marked `design-lint-ok`, which
 *      says what it has to outweigh. The admin keeps a small reviewed baseline
 *      (each one documented in place); the guard fails only if that count grows.
 *
 *   4. No Tailwind palette utilities — `text-green-600`, `bg-amber-50/30`, `dark:border-rose-200`.
 *      A hue is not a meaning: two of them stood in for "success" and two for "destructive",
 *      which is how they drift apart. Use the semantic scales instead — `success-*`,
 *      `warning-*`, `destructive-*`, `primary-*` — each derived from one token, so a
 *      retheme moves the whole scale. Neutrals come from `foreground` / `muted-foreground`
 *      / `border` / `border-strong`. Rules 1 and 2 cannot see these: a utility class is not
 *      a color literal, and it lives in `.tsx`, which rule 2 only reads inside plugins.
 *
 * A genuine exception gets an inline `design-lint-ok: <reason>` comment rather than
 * silencing the whole check. Run with `pnpm lint:design`.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import {
  createColorLiteralPattern,
  createNamedColorDeclarationPattern,
  createPaletteClassPattern,
  createTokenAlphaSuffixPattern,
  createTokenWrapPattern,
  hasExemptionDirective,
  isNamedColor,
  paletteAdvice,
  stripExemptColorPieces,
} from "@nextlyhq/eslint-plugin/vocabulary";

/**
 * The scanned trees, DISCOVERED rather than listed.
 *
 * A hardcoded list is complete only against the repository it was written for.
 * Every plugin package added afterwards is outside it, and the guard then
 * reports clean on that package in exactly the same words it uses for one it
 * examined — so the coverage silently stops growing with the repo.
 *
 * `templates/plugin` is here because the exemplar every plugin author copies is
 * held to the contract it teaches. The other templates are deliberately absent:
 * they are site starters, and a palette colour on someone's own marketing page
 * is their design decision rather than a theme violation.
 */
export function deriveRoots() {
  const roots = [];
  const add = path => {
    if (existsSync(path)) roots.push(path);
  };

  add("packages/admin/src");
  // The shared token source is covered too, so token-consistency bugs (e.g. a
  // shadow that hardcodes a color instead of deriving from its token) can't ship
  // in the file every consumer depends on.
  add("packages/ui/src");
  for (const entry of readdirSync("packages", { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith("plugin-")) {
      add(`packages/${entry.name}/src`);
    }
  }
  // The builder paints admin chrome through its own `--nx-builder-*`
  // namespace, which is deliberate and stays. What a separate namespace does
  // NOT change is whether a colour may be written down instead of referenced,
  // and these rules are namespace-agnostic — they hold here exactly as in the
  // admin. Added because this was the largest first-party UI surface no guard
  // read at all: 48 files, ~10k lines, the editor's entire interface.
  add("packages/builder/src");
  add("templates/plugin/src");

  return roots;
}

// Files whose color literals are page-theme output defaults, not admin UI theming.
const FILE_ALLOWLIST = ["plugin-page-builder/src/core/style-compiler.ts"];

/**
 * Whether a file is a plugin surface, which decides the stricter rules.
 *
 * Matched on the path SHAPE rather than on a `"packages/plugin-"` substring.
 * The substring answers "no" for `templates/plugin/src/admin/SettingsPage.tsx`
 * — the one file the plugin rules most need to reach, since it is what every
 * third-party plugin is copied from — and it answers no silently, leaving the
 * exemplar exempt from the contract it demonstrates.
 */
const PLUGIN_SURFACE_RE =
  /(?:^|\/)(?:packages\/plugin-[^/]+|templates\/plugin)\//;

/** Whether this path is a plugin surface, and so subject to the stricter rules. */
export function isPluginSurface(file) {
  return PLUGIN_SURFACE_RE.test(file);
}

// The reviewed `!important` baseline outside plugins: the admin's
// (packages/admin/src/styles/globals.css) and the builder's canvas-only
// overrides, among them the entrance-animation replay rule in
// packages/builder/src/canvas/appear-replay.ts, which must outweigh a block's
// compiled timeline whatever its selector's weight, and the four on a builder
// popup while it is being placed (packages/builder/src/styles/popups.css): two
// outrank the room limits the popover writes inline on the element, and two
// outrank its opening animation, so the popup is measured unseen at full size.
// The guard fails if this grows; lower it when overrides are removed.
const ADMIN_IMPORTANT_BASELINE = 40;

const TOKEN_WRAP_RE = createTokenWrapPattern();
const COLOR_LITERAL_RE = createColorLiteralPattern();
const PALETTE_CLASS_RE = createPaletteClassPattern();
const TOKEN_ALPHA_RE = createTokenAlphaSuffixPattern();
const NAMED_COLOR_DECL_RE = createNamedColorDeclarationPattern();
/** `--some-token: <value>` — the custom-property form of a declaration. */
const CUSTOM_PROP_DECL_RE = /^\s*(--[\w-]+)\s*:\s*([^;]+);?/;

/** True for a line that is nothing but a comment — `//`, `/* … *​/`, or a JSDoc `*`. */
export function isCommentLine(line) {
  const t = line.trim();
  return t.startsWith("//") || t.startsWith("*") || t.startsWith("/*");
}

/**
 * The source files under the roots: `.css`, `.tsx` and `.ts`, leaving out
 * tests, declaration files and anything under `__tests__`.
 *
 * Read with Node rather than `find`, which on Windows is a different program
 * that rejects these arguments. Each path is written with `/` on every
 * platform, because the allowlists and exemptions compare path endings such as
 * `ui/src/styles/theme.css`. Sorted, so the report reads the same on every
 * machine. Like `find -type f`, a symbolic link is not a file here.
 */
export const listFiles = roots =>
  roots
    .flatMap(root =>
      readdirSync(root, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile() && /\.(css|tsx|ts)$/.test(entry.name))
        .map(entry => `${root}/${relative(root, join(entry.parentPath, entry.name)).split(sep).join("/")}`)
    )
    .filter(f => !/\.test\.|\.d\.ts$|__tests__/.test(f))
    .sort();

/** A color-literal line is exempt when nothing but mode-invariant black/white/transparent
 *  (or an allowed construct) remains after stripping the permitted pieces. */
export function colorLiteralIsExempt(line, file) {
  if (hasExemptionDirective(line)) return true;
  if (FILE_ALLOWLIST.some((f) => file.endsWith(f))) return true;
  // The Tailwind palette scale (`--color-blue-500: #3b82f6`) is the literal
  // source of truth in theme.css; only these `--color-*` scale definitions are
  // allowed to hardcode. Semantic tokens and shadows must still derive from them.
  if (/--color-[a-z]+-\d+\s*:/.test(line)) return true;
  // A custom-property DECLARATION in the theme source is the definition every
  // other file refers to through `var()`, so it is the one place a colour is
  // written down rather than referenced. Scoped to that file: the same line
  // anywhere else is a second definition of a colour the tokens already carry.
  if (
    file.endsWith("ui/src/styles/theme.css") &&
    /^\s*--[\w-]+\s*:/.test(line)
  ) {
    return true;
  }
  // The mode-invariant strip is shared with the published ESLint rules, so the
  // two guards cannot disagree about which literals are legitimate.
  return !COLOR_LITERAL_RE.test(stripExemptColorPieces(line));
}

/**
 * Refuse, rather than report, when the run read nothing.
 *
 * Separate from the violation list because the two are different outcomes: no
 * violations is a verdict, and nothing scanned is the absence of one. Reporting
 * the second as the first is the failure this guard is meant not to have.
 */
function refuse(missing) {
  console.error(
    `\n✖ Design lint could not run: ${missing.join(", ")}.\n\n` +
      "  This is not a pass. The guard reports nothing when it reads nothing,\n" +
      "  so an empty population is a tooling failure rather than a clean tree.\n"
  );
  process.exit(1);
}

/**
 * The six rules, each as its own decision so the reason a line is reported is
 * separable from the loop that visits lines. Each returns the violation text,
 * or `null` when the line is clean under that rule.
 */
export function tokenWrapViolation(at, line) {
  if (!TOKEN_WRAP_RE.test(line)) return null;
  return `${at}  token wrapped in color fn — use var(--token): ${line.trim()}`;
}

/**
 * A token with an alpha suffix glued on — `var(--nx-primary)20`.
 *
 * The sibling of {@link tokenWrapViolation}: both are idioms that were correct
 * while colours were hex and produce invalid CSS once they are tokens, and both
 * fail by the browser DROPPING the declaration rather than by anything raising.
 * The element loses its colour and the code still reads like the version that
 * worked.
 */
export function tokenAlphaSuffixViolation(at, line) {
  if (!TOKEN_ALPHA_RE.test(line)) return null;
  if (hasExemptionDirective(line)) return null;
  return `${at}  token with an alpha suffix — use color-mix(in oklch, var(--token) N%, transparent): ${line.trim()}`;
}

/**
 * A CSS declaration assigning a colour by NAME — `color: rebeccapurple`.
 *
 * Rule 2 reads hex and the colour functions, so a name slipped past it entirely:
 * `rebeccapurple` is as fixed as `#663399` and follows a retheme no better. The
 * published ESLint rules already decide this for `.ts`/`.tsx`; this is the same
 * vocabulary applied to the stylesheets they cannot see, so the two guards
 * cannot disagree about what counts.
 *
 * Custom properties are checked separately because the shared pattern keys on
 * real CSS property names and `--nx-builder-surface` is not one. That form is
 * where it matters most: a token DEFINITION is the one place a colour is
 * written down rather than referenced, so a named colour there silently ends
 * the aliasing that carries every downstream contrast guarantee.
 */
export function namedColorViolation(at, line, { isCss }) {
  if (!isCss) return null;
  if (hasExemptionDirective(line)) return null;

  const declared = NAMED_COLOR_DECL_RE.exec(line);
  if (declared) {
    return `${at}  named colour \`${declared[2]}\` — use var(--token): ${line.trim()}`;
  }

  const custom = CUSTOM_PROP_DECL_RE.exec(line);
  if (custom && isNamedColor(custom[2].trim())) {
    return `${at}  token \`${custom[1]}\` is defined as the named colour \`${custom[2].trim()}\` — define it from another token, e.g. var(--nx-muted): ${line.trim()}`;
  }

  return null;
}

export function colorLiteralViolation(at, line, file, { isCss, isPlugin }) {
  if (!isCss && !isPlugin) return null;
  if (!COLOR_LITERAL_RE.test(line)) return null;
  if (colorLiteralIsExempt(line, file)) return null;
  return `${at}  hardcoded color — use var(--token)/color-mix: ${line.trim()}`;
}

export function paletteViolation(at, line, { isThemeSource }) {
  if (isThemeSource || isCommentLine(line)) return null;
  const match = PALETTE_CLASS_RE.exec(line);
  if (!match || hasExemptionDirective(line)) return null;
  return `${at}  palette class \`${match[1]}\` — ${paletteAdvice(match[1])}: ${line.trim()}`;
}

/**
 * Audit one file's source.
 *
 * Takes the SOURCE rather than reading it, so the rules can be exercised
 * without a fixture on disk — the reason this was previously untestable was
 * that the only way to reach it was to run the whole scan.
 *
 * `!important` is counted rather than reported outside a plugin, because the
 * admin carries a reviewed baseline that this returns for the caller to ratchet.
 */
export function auditFile(file, source) {
  const isCss = file.endsWith(".css");
  const isPlugin = isPluginSurface(file);
  // The theme declares the palette scales themselves; it is the one place the
  // hue names are the subject rather than a shortcut past the tokens.
  const isThemeSource = file.endsWith("ui/src/styles/theme.css");

  const violations = [];
  let adminImportant = 0;

  source.split("\n").forEach((line, index) => {
    const at = `${file}:${index + 1}`;

    for (const found of [
      tokenWrapViolation(at, line),
      tokenAlphaSuffixViolation(at, line),
      namedColorViolation(at, line, { isCss }),
      colorLiteralViolation(at, line, file, { isCss, isPlugin }),
      paletteViolation(at, line, { isThemeSource }),
    ]) {
      if (found) violations.push(found);
    }

    if (line.includes("!important")) {
      if (isPlugin && !hasExemptionDirective(line)) {
        violations.push(`${at}  !important not allowed in plugins: ${line.trim()}`);
      } else if (!isPlugin) {
        adminImportant += 1;
      }
    }
  });

  return { violations, adminImportant, isPlugin };
}

/**
 * The populations whose emptiness means the run could not look, rather than
 * that it looked and found nothing. Returned rather than printed so the caller
 * decides, and so a test can ask without catching `process.exit`.
 */
export function emptyPopulations({ files, pluginClassified }) {
  return [
    ["files", files],
    ["plugin-surface files", pluginClassified],
  ]
    .filter(([, count]) => count === 0)
    .map(([label]) => `no ${label}`);
}

function main() {
  const roots = deriveRoots();
  // Checked before `listFiles`, so that no roots is refused with its reason
  // rather than reported as a scan that looked and found nothing.
  if (roots.length === 0) refuse(["no roots"]);

  const files = listFiles(roots);

  const violations = [];
  let adminImportant = 0;
  let pluginClassified = 0;

  for (const file of files) {
    const result = auditFile(file, readFileSync(file, "utf8"));
    violations.push(...result.violations);
    adminImportant += result.adminImportant;
    if (result.isPlugin) pluginClassified += 1;
  }

  const empty = emptyPopulations({
    files: files.length,
    pluginClassified,
  });
  if (empty.length > 0) refuse(empty);

  report({ roots, files, violations, adminImportant, pluginClassified });
}

function report({ roots, files, violations, adminImportant, pluginClassified }) {
if (adminImportant > ADMIN_IMPORTANT_BASELINE) {
  violations.push(
    `admin: ${adminImportant} \`!important\` exceed the reviewed baseline of ${ADMIN_IMPORTANT_BASELINE}. ` +
      `Remove the new one(s) or, if justified, document it and raise the baseline in scripts/lint-design.mjs.`
  );
}

if (violations.length) {
  console.error(`\n✖ Design lint failed (${violations.length}):\n`);
  for (const v of violations) console.error("  " + v);
  console.error(
    "\nSee packages/ui/docs/plugin-ui-authoring.md. Mark a genuine exception with a `design-lint-ok: <reason>` comment.\n"
  );
  process.exit(1);
}

console.log(
  `✓ Design lint passed — ${files.length} files across ${roots.length} roots ` +
    `(${pluginClassified} plugin-surface), admin \`!important\`: ` +
    `${adminImportant}/${ADMIN_IMPORTANT_BASELINE}.`
);
console.log(`  roots: ${roots.join(", ")}`);
}

// Runs only when invoked directly, so importing this module for tests does not
// scan the repository or call `process.exit`. Matched on the script NAME rather
// than by comparing `import.meta.url` to `process.argv[1]`: that comparison is
// sensitive to how the path was resolved — a symlinked prefix breaks it, and
// resolving with `realpathSync` breaks the opposite case, because
// `--preserve-symlinks-main` is settable through `NODE_OPTIONS`.
if (process.argv[1] && process.argv[1].endsWith("lint-design.mjs")) {
  main();
}
