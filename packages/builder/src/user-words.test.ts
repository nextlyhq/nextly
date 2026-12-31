/**
 * The editor's words name each reusable thing one way.
 *
 * A saved part of a page is a "saved section", never a pattern; a header and
 * footer set is never a "Layout", a word the Style tab keeps for its Layout
 * section; a design copied once is a "Starter", and "template" means only a
 * linked design of a collection's entries (a bare "Template" as a name is
 * the repository's retired-words test's, with the editor's other retired
 * words, `scripts/retired-words.test.mjs`). Code names stay as they are
 * (`"pattern"`, `"save-as-pattern"`, `kind: "pattern"`), so this reads only
 * what an author can see: string literals, template text and JSX text in the
 * shipped source.
 *
 * Read from the AST, so comments are never findings. Skipped as not shown to
 * an author: module specifiers, literal types, object keys, lower-case code
 * names with no space, and any argument of a `console` call. Every other hit
 * must be listed in {@link ALLOWED} with why it names something else, and a
 * listed text that no longer appears fails too.
 *
 * @module user-words.test
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { parseSource, walk } from "@nextlyhq/module-specifiers/parse-source";
import type { Node as AstNode } from "oxc-parser";
import { describe, expect, it } from "vitest";

import { TEST_MODULE, collectModules, modulePath } from "./source-modules";

const SRC_DIR = dirname(fileURLToPath(import.meta.url));

/** A file's path beneath `src`, with "/" as the lists here write it. */
const fromSrc = (file: string): string =>
  modulePath(SRC_DIR, file, relative, sep);

const RULES: readonly RegExp[] = [
  /\blayouts?\b/i,
  /\bpatterns?\b/i,
  /\b(?:starter|page|site)s? templates?\b/i,
  /\bstarters?\b(?! (?:header|footer|pages?|sites?)\b)/i,
];

/** A lower-case code name: a slug, an id, a path, a CSS class. */
const CODE_NAME = /^[a-z0-9_\-:./#@*${}…[\]]*$/;

/** Whether a string at this place in the tree is never shown to an author. */
function notShown(node: AstNode, ancestors: readonly AstNode[]): boolean {
  const parent = ancestors.at(-1);
  if (
    (parent?.type === "Property" || parent?.type === "TSPropertySignature") &&
    parent.key === node
  ) {
    return true;
  }
  return ancestors.some(
    above =>
      above.type === "TSLiteralType" ||
      ((above.type === "ImportDeclaration" ||
        above.type === "ExportNamedDeclaration" ||
        above.type === "ExportAllDeclaration" ||
        above.type === "ImportExpression") &&
        above.source === node) ||
      (above.type === "CallExpression" &&
        above.callee.type === "MemberExpression" &&
        above.callee.object.type === "Identifier" &&
        above.callee.object.name === "console")
  );
}

/** The texts an author could read in one source file. */
function shownTexts(source: string, fileName: string): string[] {
  const texts: string[] = [];
  walk(parseSource(source, fileName).program, (node, ancestors) => {
    let text: string | null = null;
    if (node.type === "Literal" && typeof node.value === "string") {
      text = node.value;
    } else if (node.type === "TemplateLiteral") {
      text = node.quasis.map(quasi => quasi.value.cooked ?? "").join("{…}");
    } else if (node.type === "JSXText") {
      text = node.value;
    }
    if (text === null) return;
    // A stylesheet's comments are never drawn.
    const trimmed = text
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (trimmed === "" || CODE_NAME.test(trimmed)) return;
    if (notShown(node, ancestors)) return;
    texts.push(trimmed);
  });
  return texts;
}

function brokenRules(texts: readonly string[]): string[] {
  return texts.filter(text => RULES.some(rule => rule.test(text)));
}

/**
 * Texts that match a rule but name something else, by file. Each says why.
 */
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  // A Columns block's arrangement of its columns, its Layout in Content.
  "inspector/content/columns-layout-field.tsx": [
    "Layout",
    "A layout of its own, set in Style.",
  ],
  // The same Layout control, as the settings search finds it.
  "inspector/settings-entries.ts": ["Layout"],
  "canvas/columns-layout.ts": ["Not a layout."],
  // The same arrangement, chosen on the canvas when a Columns row is added.
  "canvas/columns-layout-picker.tsx": ["Choose a layout"],
  // A new Collection list's starting arrangement of its items, as the
  // Columns picker's is: never a header & footer set.
  "canvas/collection-list-picker.tsx": ["{…} · choose a starting layout"],
  // The Style tab's Layout section, where a container's Content width is.
  "inspector/core-block-placement.fixture.ts": ["Layout"],
  // The Style tab's Layout section, which the standard groups list.
  "inspector/standard-style-groups.fixture.ts": ["Layout"],
  // A Gallery's Layout section, the one its block places "When clicked" in,
  // holding how its pictures sit: Columns and On mobile.
  "inspector/content/gallery-fields.tsx": ["Layout"],
  "inspector/inspector.ts": ["Layout"],
  // The Add panel's group of layout blocks (Section, Columns, Grid).
  "panels/add/inserter-palette.ts": ["Layout"],
  // The Style tab's Layout section.
  "inspector/inspector-sections.ts": ["Layout"],
  // How a page's blocks are arranged and spaced, as a role that can't
  // change it is told: the role editor's "Change layout and spacing".
  "glossary/words.ts": [
    "Your role can change words and images. Ask your designer to change the layout.",
  ],
  // The spacing steps and corners a new site's Design starts with, which a
  // site may add or drop: values, never a design copied once.
  "glossary/editor-words.ts": [
    "Add the starter spacing and radius",
    "Remove the starter spacing steps and corners",
    "The file brings its own spacing and radius. The starter 2XS … 3XL steps and Small … Round corners are unchanged and unused.",
    "Starter values",
    // How the page's own blocks are arranged, never a header & footer set.
    "Page content and layout",
  ],
  // A header or footer the site's own code draws around the canvas.
  "canvas/site-chrome-cues.tsx": [
    "Part of your site’s layout",
    "Part of your site’s layout. It comes from your site’s code and can’t be edited here.",
  ],
};

function productFiles(): string[] {
  return collectModules(
    SRC_DIR,
    at => readdirSync(at, { withFileTypes: true }),
    join
  ).filter(file => !TEST_MODULE.test(file) && !file.endsWith(".d.ts"));
}

describe("the editor's words", () => {
  const files = productFiles();
  const findings = files.flatMap(file =>
    brokenRules(shownTexts(readFileSync(file, "utf8"), file)).map(text => ({
      file: fromSrc(file),
      text,
    }))
  );

  it("reads the files it claims to", () => {
    expect(files.map(file => fromSrc(file))).toEqual(
      expect.arrayContaining([
        "glossary/editor-words.ts",
        "shell/builder-commands.ts",
        "canvas/toolbar-actions.ts",
        "panels/add/insert-panel.tsx",
      ])
    );
  });

  it("name each reusable thing one way", () => {
    expect(
      findings.filter(f => !(ALLOWED[f.file] ?? []).includes(f.text))
    ).toEqual([]);
  });

  it("allow nothing that no longer appears", () => {
    const stale = Object.entries(ALLOWED).flatMap(([file, texts]) =>
      texts
        .filter(t => !findings.some(f => f.file === file && f.text === t))
        .map(t => `${file}: ${t}`)
    );
    expect(stale).toEqual([]);
  });

  it("reads strings, template text and JSX text, not comments or code names", () => {
    const texts = shownTexts(
      [
        "// Save as pattern",
        'type Id = "save-as-pattern";',
        'const ids = { "save-as-pattern": 1, kind: "pattern" };',
        'console.warn("a pattern could not be read");',
        'const a = "Save as pattern";',
        "const b = `More ${1} patterns`;",
        "const C = () => <p>Choose a Layout</p>;",
      ].join("\n"),
      "probe.tsx"
    );
    expect(brokenRules(texts)).toEqual([
      "Save as pattern",
      "More {…} patterns",
      "Choose a Layout",
    ]);
  });
});
