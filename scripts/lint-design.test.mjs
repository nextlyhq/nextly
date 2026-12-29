/**
 * Controls for the design-system lint guard.
 *
 * The guard had no tests. That mattered more than an ordinary coverage gap,
 * because it is the check every other surface relies on to notice a hardcoded
 * colour — and its own failure mode is silence: a scan that reads nothing
 * reports exactly what a clean repository reports.
 *
 * The rules are exercised through the exported decisions rather than by running
 * the whole scan, so a case can be stated as one line of source and one
 * expectation. The scan itself is covered at the end by running the real
 * script, which is the only way to assert the entry guard and the summary.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import {
  auditFile,
  colorLiteralIsExempt,
  colorLiteralViolation,
  deriveRoots,
  emptyPopulations,
  isCommentLine,
  isPluginSurface,
  listFiles,
  namedColorViolation,
  paletteViolation,
  tokenAlphaSuffixViolation,
  tokenWrapViolation,
} from "./lint-design.mjs";

describe("isPluginSurface", () => {
  it("recognises a plugin package and the plugin template", () => {
    expect(isPluginSurface("packages/plugin-form-builder/src/admin/X.tsx")).toBe(true);
    expect(isPluginSurface("packages/plugin-seo/src/index.ts")).toBe(true);
    expect(isPluginSurface("templates/plugin/src/admin/SettingsPage.tsx")).toBe(true);
  });

  it("does not classify the admin, the kit, or a package that merely contains the word", () => {
    expect(isPluginSurface("packages/admin/src/x.tsx")).toBe(false);
    expect(isPluginSurface("packages/ui/src/x.tsx")).toBe(false);
    // `packages/eslint-plugin` contains "plugin" and is tooling, not a surface.
    expect(isPluginSurface("packages/eslint-plugin/src/index.js")).toBe(false);
    // The other templates are site starters, deliberately out of scope.
    expect(isPluginSurface("templates/blog/src/app/page.tsx")).toBe(false);
  });
});

describe("isCommentLine", () => {
  it("is true only for a line that is nothing but a comment", () => {
    expect(isCommentLine("  // a note")).toBe(true);
    expect(isCommentLine("   * jsdoc continuation")).toBe(true);
    expect(isCommentLine("/* opening */")).toBe(true);
    expect(isCommentLine('const a = "x"; // trailing')).toBe(false);
    expect(isCommentLine("")).toBe(false);
  });
});

describe("colorLiteralIsExempt", () => {
  const file = "packages/plugin-seo/src/x.ts";

  it("exempts a marked line, but only with a reason", () => {
    expect(colorLiteralIsExempt('a: "#ff0000" // design-lint-ok: brand swatch', file)).toBe(true);
    expect(colorLiteralIsExempt('a: "#ff0000" // design-lint-ok', file)).toBe(false);
  });

  it("exempts mode-invariant colours and content, not real ones", () => {
    expect(colorLiteralIsExempt('a: "#fff"', file)).toBe(true);
    expect(colorLiteralIsExempt('a: "#00000033"', file)).toBe(true);
    expect(colorLiteralIsExempt('a: "rgba(0,0,0,.5)"', file)).toBe(true);
    expect(colorLiteralIsExempt('a: "#1a2b3c"', file)).toBe(false);
  });

  it("exempts a token DECLARATION in the theme source only", () => {
    const theme = "packages/ui/src/styles/theme.css";
    expect(colorLiteralIsExempt("  --nx-primary: oklch(0.6 0.2 30);", theme)).toBe(true);
    // The same line anywhere else is a second definition of a themed colour.
    expect(colorLiteralIsExempt("  --nx-primary: oklch(0.6 0.2 30);", file)).toBe(false);
  });

  it("exempts the Tailwind palette scale wherever it is declared", () => {
    expect(colorLiteralIsExempt("  --color-blue-500: #3b82f6;", file)).toBe(true);
  });
});

describe("the individual rules", () => {
  it("tokenWrapViolation reports a token wrapped in a colour function", () => {
    expect(tokenWrapViolation("f:1", "color: hsl(var(--nx-primary));")).toContain("token wrapped");
    expect(tokenWrapViolation("f:1", "color: var(--nx-primary);")).toBeNull();
  });

  it("tokenAlphaSuffixViolation reports an alpha glued onto a token", () => {
    expect(tokenAlphaSuffixViolation("f:1", 'a = "var(--nx-primary)20"')).toMatch(
      /alpha suffix/
    );
    // One digit is the four-digit-hex spelling of the same mistake.
    expect(tokenAlphaSuffixViolation("f:1", 'a = "var(--nx-primary)2"')).toMatch(
      /alpha suffix/
    );
    // A percentage is how CSS says "some of this colour", and a length after a
    // token is a length — neither is the defect.
    expect(tokenAlphaSuffixViolation("f:1", "  border: var(--nx-primary) 20%;")).toBeNull();
    expect(tokenAlphaSuffixViolation("f:1", "  gap: var(--nx-space)2px;")).toBeNull();
    expect(
      tokenAlphaSuffixViolation(
        "f:1",
        "  color: color-mix(in oklch, var(--nx-primary) 12%, transparent);"
      )
    ).toBeNull();
    expect(
      tokenAlphaSuffixViolation("f:1", 'a = "var(--nx-primary)20" // design-lint-ok: external embed')
    ).toBeNull();
  });

  it("namedColorViolation reads CSS only, and both declaration forms", () => {
    // A real property taking a name.
    expect(namedColorViolation("f:1", "  color: rebeccapurple;", { isCss: true })).toMatch(
      /named colour/
    );
    // A TOKEN DEFINED as a name — the form that ends the aliasing a whole
    // namespace depends on.
    expect(
      namedColorViolation("f:1", "  --nx-builder-surface: rebeccapurple;", { isCss: true })
    ).toMatch(/defined as the named colour/);
    // Referencing a token is the correct form, in both shapes.
    expect(namedColorViolation("f:1", "  color: var(--nx-foreground);", { isCss: true })).toBeNull();
    expect(
      namedColorViolation("f:1", "  --nx-builder-surface: var(--nx-muted);", { isCss: true })
    ).toBeNull();
    // Mode-invariant names stay exempt, as their hex spellings are.
    expect(namedColorViolation("f:1", "  color: black;", { isCss: true })).toBeNull();
    expect(namedColorViolation("f:1", "  border: 1px solid transparent;", { isCss: true })).toBeNull();
    // `.tsx` is the published ESLint rule's job; this must not double-report.
    expect(namedColorViolation("f:1", "  color: rebeccapurple;", { isCss: false })).toBeNull();
  });

  it("colorLiteralViolation applies to CSS and plugin source, not admin tsx", () => {
    const line = 'const a = "#1a2b3c";';
    expect(colorLiteralViolation("f:1", line, "a.css", { isCss: true, isPlugin: false })).toContain("hardcoded color");
    expect(colorLiteralViolation("f:1", line, "p.ts", { isCss: false, isPlugin: true })).toContain("hardcoded color");
    expect(colorLiteralViolation("f:1", line, "a.tsx", { isCss: false, isPlugin: false })).toBeNull();
  });

  it("paletteViolation names the replacement scale, and skips prose and the theme", () => {
    const found = paletteViolation("f:1", '<div className="bg-red-500" />', { isThemeSource: false });
    expect(found).toContain("destructive-*");
    // A hue named in a whole-line comment styles nothing.
    expect(paletteViolation("f:1", "// we used bg-red-500 here once", { isThemeSource: false })).toBeNull();
    // The theme file is where the scales are declared.
    expect(paletteViolation("f:1", '"bg-red-500"', { isThemeSource: true })).toBeNull();
    // A marked exception with a reason.
    expect(
      paletteViolation("f:1", '"bg-red-500" // design-lint-ok: external brand', { isThemeSource: false })
    ).toBeNull();
  });
});

describe("auditFile", () => {
  it("reports across rules and returns the plugin classification", () => {
    const result = auditFile(
      "packages/plugin-seo/src/x.ts",
      ['const a = "#1a2b3c";', 'const b = "bg-red-500";'].join("\n")
    );
    expect(result.isPlugin).toBe(true);
    expect(result.violations).toHaveLength(2);
    expect(result.violations[0]).toContain(":1");
    expect(result.violations[1]).toContain(":2");
  });

  it("BANS !important in a plugin and COUNTS it in the admin", () => {
    const plugin = auditFile("packages/plugin-seo/src/x.ts", ".a { color: red !important; }");
    expect(plugin.violations.some(v => v.includes("!important not allowed"))).toBe(true);
    expect(plugin.adminImportant).toBe(0);

    const admin = auditFile("packages/admin/src/styles/globals.css", ".a { color: red !important; }");
    expect(admin.violations.some(v => v.includes("!important not allowed"))).toBe(false);
    expect(admin.adminImportant).toBe(1);
  });

  it("lets a plugin's !important pass with a reason, and only with one", () => {
    const important = 'rules.push("{display:none!important}");';
    const file = "packages/plugin-seo/src/x.ts";
    const said = auditFile(file, `${important} // design-lint-ok: outweighs the site's display`);
    expect(said.violations).toEqual([]);
    // It is no part of the admin's baseline either.
    expect(said.adminImportant).toBe(0);
    for (const unsaid of ["", " // design-lint-ok", " // design-lint-ok:"]) {
      expect(auditFile(file, important + unsaid).violations).toHaveLength(1);
    }
  });

  it("is clean on token-driven source", () => {
    const result = auditFile(
      "packages/admin/src/x.tsx",
      '<div className="bg-background text-muted-foreground" />'
    );
    expect(result.violations).toEqual([]);
  });
});

describe("emptyPopulations", () => {
  it("names each population that would make the run blind", () => {
    expect(emptyPopulations({ files: 0, pluginClassified: 0 })).toEqual([
      "no files",
      "no plugin-surface files",
    ]);
    // Files read but nothing classified: every plugin-only rule is inert while
    // the summary would still read as a pass.
    expect(emptyPopulations({ files: 10, pluginClassified: 0 })).toEqual([
      "no plugin-surface files",
    ]);
    expect(emptyPopulations({ files: 10, pluginClassified: 2 })).toEqual([]);
  });
});

describe("deriveRoots", () => {
  it("discovers every plugin package rather than naming a fixed list", () => {
    const roots = deriveRoots();
    expect(roots).toContain("packages/admin/src");
    expect(roots).toContain("packages/ui/src");
    expect(roots).toContain("templates/plugin/src");
    // Discovered, not listed: these are exactly the packages a hardcoded list
    // was missing before the roots were derived.
    expect(roots).toContain("packages/plugin-sdk/src");
    expect(roots).toContain("packages/plugin-seo/src");
  });
});

describe("listFiles", () => {
  // A tree with one of each case: nested sources of each kind, a test, a
  // declaration file, a `__tests__` file, another extension and a link.
  const base = mkdtempSync(join(tmpdir(), "lint-design-list-"));
  afterAll(() => rmSync(base, { recursive: true, force: true }));
  const root = relative(process.cwd(), join(base, "src")).split("\\").join("/");
  const files = {
    "a.css": "",
    "deep/b.tsx": "",
    "deep/deeper/c.ts": "",
    "d.test.ts": "",
    "e.d.ts": "",
    "deep/__tests__/f.ts": "",
    "g.js": "",
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(base, "src", name, ".."), { recursive: true });
    writeFileSync(join(base, "src", name), text);
  }
  // Windows lets only an administrator or Developer Mode make a link. Where it
  // can't be made, the case is absent and the expectation is the same.
  try {
    symlinkSync(join(base, "src", "a.css"), join(base, "src", "linked.css"), "file");
  } catch {
    // No link on this machine; the files above still cover every other case.
  }

  it("lists the sources under a root as find did, sorted, with `/` whatever the platform", () => {
    expect(listFiles([root])).toEqual([`${root}/a.css`, `${root}/deep/b.tsx`, `${root}/deep/deeper/c.ts`]);
  });
});

describe("the script as a whole", () => {
  it("runs, passes on this repository, and prints the population it read", () => {
    const out = execFileSync("node", ["scripts/lint-design.mjs"], { encoding: "utf8" });
    expect(out).toContain("Design lint passed");
    // The population is part of the output on purpose: a scan that read nothing
    // must not be indistinguishable from a clean tree.
    expect(out).toMatch(/\d+ files across \d+ roots/);
    expect(out).toMatch(/\(\d+ plugin-surface\)/);
    expect(out).toContain("roots:");
  });
});
