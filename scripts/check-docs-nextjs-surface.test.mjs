import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { exportedNames } from "@nextlyhq/module-specifiers/declaration-exports";
import { describe, expect, it } from "vitest";

/**
 * The Next.js entry points page names every export of Nextly's Next.js-facing subpaths, under a
 * heading for each: `nextly/next`, `nextly/runtime`, `nextly/cache-handler`,
 * `nextly/cache-handlers`, `nextly/actions`, and every package's `/next` subpath. An export the
 * page leaves out is one a reader never learns exists; a table row naming something a subpath no
 * longer exports is advice that no longer works.
 *
 * The subpaths come from each package's export map, so a package that adds a `/next` subpath is
 * checked without an edit here. Each one's names are read from the source its types target is
 * built from: CI runs the script tests before it builds, and the build keeps every exported name.
 */

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = join(
  REPO_ROOT,
  "docs",
  "api-reference",
  "nextjs-entry-points.mdx"
);
const PACKAGES = join(REPO_ROOT, "packages");

/** `nextly`'s Next.js-facing subpaths; every package's `./next` is added to them. */
const NEXTLY_SUBPATHS = [
  "./next",
  "./runtime",
  "./cache-handler",
  "./cache-handlers",
  "./actions",
];

/** The source a `dist` types target is built from: `./dist/x.d.mts` and `./dist/x/index.d.ts` from `src/x.ts` and `src/x/index.ts`. */
function sourceOf(packageDir, types) {
  const source = join(
    packageDir,
    types.replace(/^\.\/dist\//, "src/").replace(/\.d\.m?ts$/, ".ts")
  );
  if (!existsSync(source))
    throw new Error(
      `${source} is not there: ${types} is built from somewhere this check does not know`
    );
  return source;
}

/** One package's Next.js-facing subpaths, each with the names it exports, read through its export map. */
function packageSurface(packageDir, manifest) {
  const wanted = manifest.name === "nextly" ? NEXTLY_SUBPATHS : ["./next"];
  return wanted
    .filter(subpath => manifest.exports?.[subpath] !== undefined)
    .map(subpath => {
      const types = manifest.exports[subpath]?.types;
      if (typeof types !== "string")
        throw new Error(
          `${manifest.name}'s ${subpath} names no types target to read its exports from`
        );
      return [
        `${manifest.name}/${subpath.slice(2)}`,
        [...exportedNames(sourceOf(packageDir, types))].sort(),
      ];
    });
}

/**
 * Every Next.js-facing subpath, by the name a reader imports, with the names it exports, read
 * from each package's export map.
 *
 * @returns {Map<string, string[]>} `nextly/runtime` → its export names, sorted.
 */
export function nextjsSurface(packagesDir = PACKAGES) {
  const surface = new Map();
  for (const dir of readdirSync(packagesDir).sort()) {
    const manifestPath = join(packagesDir, dir, "package.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    for (const [subpath, names] of packageSurface(
      join(packagesDir, dir),
      manifest
    ))
      surface.set(subpath, names);
  }
  return surface;
}

/** The page's section for each subpath: the text under its `` ## `subpath` `` heading, up to the next `## ` heading of any kind. */
export function pageSections(page) {
  const sections = new Map();
  const headings = [...page.matchAll(/^## .*$/gm)];
  headings.forEach((heading, at) => {
    const subpath = /^## `([^`]+)`\s*$/.exec(heading[0])?.[1];
    if (subpath === undefined) return;
    const end = headings[at + 1]?.index ?? page.length;
    sections.set(subpath, page.slice(heading.index + heading[0].length, end));
  });
  return sections;
}

/**
 * What the page gets wrong about the surface: a subpath with no section, an export with no row
 * of its own in that section's tables, a row naming something the subpath does not export, and
 * a section for a subpath no package exports.
 * A row, not a mention: an export named only inside another one's description is not
 * documented.
 */
export function surfaceFindings(page, surface) {
  const sections = pageSections(page);
  const findings = [];
  for (const [subpath, names] of surface) {
    const section = sections.get(subpath);
    if (section === undefined) {
      findings.push(`${subpath}: the page has no section for it`);
      continue;
    }
    // Each table row's first cell, however wide a formatter pads it.
    const rows = [...section.matchAll(/^\| `([^`]+)`\s*\|/gm)].map(match =>
      match[1].replace(/\(\)$/, "")
    );
    const listed = new Set(rows);
    for (const name of names)
      if (!listed.has(name))
        findings.push(`${subpath}: the page has no row for \`${name}\``);
    const exported = new Set(names);
    for (const name of rows)
      if (!exported.has(name))
        findings.push(
          `${subpath}: the page lists \`${name}\`, which it does not export`
        );
  }
  // A section for a subpath no package exports any more documents an entry point nobody can
  // import, as a stale row documents a name nobody can import.
  for (const subpath of sections.keys())
    if (!surface.has(subpath))
      findings.push(
        `${subpath}: the page has a section for it, but no package exports it`
      );
  return findings;
}

describe("the Next.js entry points page", () => {
  const page = readFileSync(PAGE, "utf8");
  const surface = nextjsSurface();

  it("reads every Next.js-facing subpath the packages export", () => {
    expect([...surface.keys()]).toEqual(
      expect.arrayContaining([
        "nextly/next",
        "nextly/runtime",
        "nextly/cache-handler",
        "nextly/cache-handlers",
        "nextly/actions",
        "@nextlyhq/blocks-react/next",
      ])
    );
    for (const [subpath, names] of surface)
      expect(names.length, subpath).toBeGreaterThan(0);
  });

  it("gives every export of each subpath a row under its own heading, and lists nothing a subpath does not export", () => {
    expect(surfaceFindings(page, surface)).toEqual([]);
  });

  it("fails when an export is left off the page, naming it", () => {
    const [subpath, names] = [...surface].find(([, list]) =>
      list.includes("withNextly")
    );
    // Its row removed; the name is still mentioned elsewhere on the page.
    const without = page.replace(/^\| `withNextly`\s*\|.*\n/m, "");
    expect(without).not.toEqual(page);
    expect(without).toContain("`withNextly()`");
    expect(surfaceFindings(without, surface)).toEqual([
      `${subpath}: the page has no row for \`withNextly\``,
    ]);
    expect(names).toContain("withNextly");
  });

  it("fails a section for a subpath no package exports any more", () => {
    // As if @nextlyhq/plugin-seo dropped its `./next` export: its section stays on the page.
    const removed = new Map(surface);
    expect(removed.delete("@nextlyhq/plugin-seo/next")).toBe(true);
    expect(surfaceFindings(page, removed)).toEqual([
      "@nextlyhq/plugin-seo/next: the page has a section for it, but no package exports it",
    ]);
  });

  it("fails when a subpath has no section, or a table lists what it does not export", () => {
    const surfaceOf = new Map([["nextly/actions", ["withAction"]]]);
    expect(surfaceFindings("# Page\n", surfaceOf)).toEqual([
      "nextly/actions: the page has no section for it",
    ]);
    expect(
      surfaceFindings(
        "## `nextly/actions`\n\n| Export | For |\n|---|---|\n| `withAction` | wraps |\n| `gone()` | removed |\n",
        surfaceOf
      )
    ).toEqual([
      "nextly/actions: the page lists `gone`, which it does not export",
    ]);
    // A row whose cells a formatter padded is read as well.
    expect(
      surfaceFindings(
        "## `nextly/actions`\n\n| Export       | For     |\n|---|---|\n| `withAction` | wraps   |\n| `gone`       | removed |\n",
        surfaceOf
      )
    ).toEqual([
      "nextly/actions: the page lists `gone`, which it does not export",
    ]);
  });
});
