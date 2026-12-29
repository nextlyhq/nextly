/**
 * The words an author reads name each reusable thing one way.
 *
 * The four libraries have one plain name each: "Header & footer" (a named one
 * is a "header & footer set"), "Saved sections", "Components" and
 * "Collection templates". A design copied once and then the author's own is
 * a "Starter", and "template" means only a linked design of a collection's
 * entries. Code names stay as they are (`layout`, `pattern`, the collection
 * slugs, API paths and stored fields), so this reads only what an author can
 * see: string literals, template text and JSX text in the shipped source, and
 * the prose of the Page Builder docs.
 *
 * Read from the AST, so comments are never findings and a string split over
 * lines still is. Skipped as not shown to an author:
 * - module specifiers and literal types;
 * - object keys, and an `icon` or `logMessage` value;
 * - lower-case code names with no space (`"layout"`, `"save-as-pattern"`);
 * - log lines: a string starting "[page-builder]", and any argument of a
 *   `warn`, `error`, `info`, `debug` or `log` call on anything but `toast`.
 *
 * Every other hit must be listed in {@link ALLOWED} (the text, or the part of
 * a docs paragraph that names something else) with why it is not one
 * of the four libraries, and a listed text that no longer appears fails too,
 * so the list cannot outlive what it excuses.
 *
 * ⚠️ Bounded: a lone lower-case word ("pattern") reads as a code name, so a
 * word table that builds a sentence from it is not seen here; those tables
 * are held by their own tests.
 *
 * @module user-words.test
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { parseSource, walk } from "@nextlyhq/module-specifiers/parse-source";
import type { Node as AstNode } from "oxc-parser";
import { describe, expect, it } from "vitest";

const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const DOCS_DIR = join(SRC_DIR, "../../../docs/page-builder");

/**
 * The old and mixed-up names: "Layout(s)" for a set (say "Header & footer",
 * or "header & footer set" for a named one), "Pattern(s)" (say "Saved
 * sections"), a bare "Template(s)" (say "Collection templates"), and a
 * copied design called a template, or anything but a header, footer, page or
 * site called a starter.
 */
const RULES: readonly RegExp[] = [
  /\blayouts?\b/i,
  /\bpatterns?\b/i,
  // A bare "Template(s)" as a name; "a collection's template" in a sentence
  // is the linked design, which is what "template" means.
  /(?<![Cc]ollection )\bTemplates?\b/,
  /\b(?:starter|page|site)s? templates?\b/i,
  /\bstarters?\b(?! (?:header|footer|pages?|sites?)\b)/i,
];

/**
 * The docs' rules. In prose a lower-case layout is the site's own (a Next.js
 * layout, a CSS layout), so only the capitalised name is the old library's.
 */
const DOCS_RULES: readonly RegExp[] = [/\bLayouts?\b/, ...RULES.slice(1)];

/** A text that breaks a rule, and where. */
interface WordFinding {
  readonly file: string;
  readonly text: string;
}

const LOG_METHODS = new Set(["warn", "error", "info", "debug", "log"]);
const SKIPPED_KEYS = new Set(["icon", "logMessage"]);
/** A lower-case code name: a slug, an id, a path, a CSS class. */
const CODE_NAME = /^[a-z0-9_\-:./#@*${}…[\]]*$/;

function keyName(node: AstNode | undefined): string | null {
  if (node === undefined) return null;
  if (node.type === "Identifier") return node.name;
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  return null;
}

/** Whether a string at this place in the tree is never shown to an author. */
function notShown(node: AstNode, ancestors: readonly AstNode[]): boolean {
  const parent = ancestors.at(-1);
  if (parent === undefined) return false;
  if (parent.type === "Property" || parent.type === "TSPropertySignature") {
    if (parent.key === node) return true;
    if (SKIPPED_KEYS.has(keyName(parent.key as AstNode) ?? "")) return true;
  }
  for (const above of ancestors) {
    switch (above.type) {
      case "ImportDeclaration":
      case "ExportNamedDeclaration":
      case "ExportAllDeclaration":
      case "ImportExpression":
        if ("source" in above && above.source === node) return true;
        break;
      case "TSLiteralType":
        return true;
      case "CallExpression": {
        const callee = above.callee;
        if (
          callee.type === "MemberExpression" &&
          callee.property.type === "Identifier" &&
          LOG_METHODS.has(callee.property.name) &&
          !(
            callee.object.type === "Identifier" &&
            callee.object.name === "toast"
          )
        ) {
          return true;
        }
        break;
      }
    }
  }
  return false;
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
    if (trimmed.startsWith("[page-builder]")) return;
    if (notShown(node, ancestors)) return;
    texts.push(trimmed);
  });
  return texts;
}

/** The texts that break a rule. */
function brokenRules(
  texts: readonly string[],
  rules: readonly RegExp[] = RULES
): string[] {
  return texts.filter(text => rules.some(rule => rule.test(text)));
}

/** The prose of an `.mdx` page: no code, no link targets, no tag attributes. */
function docsProse(page: string): string[] {
  return page
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`\n]*`/g, "")
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/<[A-Za-z][^>]*>/g, "")
    .split(/\n\s*\n/)
    .map(paragraph => paragraph.replace(/\s+/g, " ").trim())
    .filter(paragraph => paragraph !== "");
}

/**
 * A relative path written with "/" whatever the platform, as the lists here
 * are: on Windows `relative` and a recursive `readdirSync` answer with "\\".
 */
function posixPath(path: string): string {
  return path.split(sep).join("/");
}

function shippedSources(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map(posixPath)
    .filter(name => /\.tsx?$/.test(name))
    .filter(
      name => !/\.test(?:-d)?\.tsx?$|\.d\.ts$|(?:^|\/)__tests__\//.test(name)
    )
    .map(name => join(dir, name));
}

/**
 * Texts that match a rule but name something else, by file. Each says why.
 */
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  // The role permission over the Style tab's Layout and Spacing sections,
  // named after them.
  "packages/plugin-page-builder/src/fields/role-rights.ts": [
    "Change layout and spacing",
  ],
  // A Next.js layout file, in a message to the site's developer.
  "packages/plugin-page-builder/src/site/index.tsx": [
    "(its Cache Components version), then import it from the layout that",
  ],
  // The Add panel's group of layout blocks, by its heading there.
  "docs/page-builder/index.mdx": ["Layout (section, box, columns"],
  // The Style tab's Layout section: where a container's Content width and
  // Arrange are, and its place in the tab's one order of sections.
  "docs/page-builder/editor.mdx": [
    "under **Style → Layout → Arrange**",
    "Every container has **Content width** under **Style → Layout**: **Boxed** or **Full width**. A new Section starts Boxed, and every other container starts Full width.",
    // The order of the Style tab's sections alone, which names its Layout
    // section; what Advanced lists after it is free to grow.
    "The Style tab lists its sections in the same order for every block: Block style, Layout, Inside its parent, Spacing, Size, Position, Text, Background, Border, Effects, Icon and CSS properties, each shown only where the block offers it.",
    // The Gallery's own Layout section in its settings (`section: "Layout"`
    // in `core/gallery`), where its columns are chosen.
    "- **Layout**: **Columns** (**2**, **3** or **4**)",
  ],
  // A button's own name in the Design panel: it adds the first spacing and
  // radius values, not a page.
  "docs/page-builder/design-panel.mdx": ["Add the starter spacing and radius"],
};

function findingsIn(
  files: readonly string[],
  read: (file: string) => readonly string[],
  rules: readonly RegExp[] = RULES
): WordFinding[] {
  return files.flatMap(file =>
    brokenRules(read(file), rules).map(text => ({
      file: posixPath(relative(join(SRC_DIR, "../../.."), file)),
      text,
    }))
  );
}

/** Whether a listed text excuses a finding: it is the text, or part of it. */
function excuses(listed: string, f: WordFinding): boolean {
  return f.text.includes(listed);
}

function notAllowed(findings: readonly WordFinding[]): WordFinding[] {
  return findings.filter(
    f => !(ALLOWED[f.file] ?? []).some(listed => excuses(listed, f))
  );
}

function staleAllowances(findings: readonly WordFinding[]): string[] {
  return Object.entries(ALLOWED).flatMap(([file, texts]) =>
    texts
      .filter(text => !findings.some(f => f.file === file && excuses(text, f)))
      .map(text => `${file}: ${text}`)
  );
}

describe("the words an author reads", () => {
  const sources = findingsIn(shippedSources(SRC_DIR), file =>
    shownTexts(readFileSync(file, "utf8"), file)
  );
  const docs = findingsIn(
    readdirSync(DOCS_DIR)
      .filter(name => name.endsWith(".mdx"))
      .map(name => join(DOCS_DIR, name)),
    file => docsProse(readFileSync(file, "utf8")),
    DOCS_RULES
  );

  it("reads the files it claims to", () => {
    // By membership, not by count: a scan reduced to a stray folder still
    // reads SOME files. These hold the library names.
    const read = shippedSources(SRC_DIR).map(file =>
      posixPath(relative(SRC_DIR, file))
    );
    expect(read).toEqual(
      expect.arrayContaining([
        "overview/admin-panel.ts",
        "admin/overview/PageBuilderOverview.tsx",
        "collections/components.ts",
        "admin/SavePatternDialog.tsx",
      ])
    );
    expect(read.some(file => file.includes(".test."))).toBe(false);
  });

  it("name each reusable thing one way in the plugin's source", () => {
    expect(notAllowed(sources)).toEqual([]);
  });

  it("name each reusable thing one way in the Page Builder docs", () => {
    expect(notAllowed(docs)).toEqual([]);
  });

  it("allow nothing that no longer appears", () => {
    expect(staleAllowances([...sources, ...docs])).toEqual([]);
  });
});

/**
 * The retired Header & footer list's names: headers and footers are listed
 * in Components, so the screens that once led to a list of their own (the
 * Page Builder menu and overview, the Components list, the builder's left
 * panels, the notices and cards that said where a header is changed) name
 * none. Read from the same scan as above, over those screens' sources; the
 * set-only screens still shipped until the sets' storage goes are not among
 * them, since nothing reaches them.
 */
const REMOVED_LIST_NAMES: readonly RegExp[] = [/\bheaders? & footers?\b/i];

/** The sources of the screens that once named the list, by path under src. */
const SCREENS_THAT_NAMED_THE_LIST: readonly string[] = [
  "overview/admin-panel.ts",
  "overview/contract.ts",
  "admin/overview/PageBuilderOverview.tsx",
  "admin/transfer-import.tsx",
  "admin/filled-default-notice.tsx",
  "default-layout/fill-notice-contract.ts",
  "admin/editor/header-footer/region-card.tsx",
];

/**
 * Texts on those screens that name a set, not the list: drawn only for a set
 * a site still holds while its carry-over to per-part choices has not
 * finished, and removed with the sets' storage. Each says where.
 */
const SET_WORDS_UNTIL_CARRIED_OVER: Readonly<
  Record<string, readonly string[]>
> = {
  // The import preview's word for a set in a file, which a file made from
  // a set never reaches now: its header and footer import as components.
  "packages/plugin-page-builder/src/admin/transfer-import.tsx": [
    "header & footer",
    "headers & footers",
  ],
  // A selected header's card on a page still drawing a set's header.
  "packages/plugin-page-builder/src/admin/editor/header-footer/region-card.tsx":
    ["From the {…} header & footer."],
};

/** The folders whose every source is such a screen. */
const FOLDERS_THAT_NAMED_THE_LIST: readonly string[] = [
  "admin/components-list/",
  "admin/editor/panels/",
];

describe("the retired Header & footer list", () => {
  const screens = shippedSources(SRC_DIR).filter(file => {
    const path = posixPath(relative(SRC_DIR, file));
    return (
      SCREENS_THAT_NAMED_THE_LIST.includes(path) ||
      FOLDERS_THAT_NAMED_THE_LIST.some(folder => path.startsWith(folder))
    );
  });

  it("reads the screens it claims to", () => {
    const read = screens.map(file => posixPath(relative(SRC_DIR, file)));
    expect(read).toEqual(
      expect.arrayContaining([...SCREENS_THAT_NAMED_THE_LIST])
    );
    for (const folder of FOLDERS_THAT_NAMED_THE_LIST) {
      expect(
        read.some(path => path.startsWith(folder)),
        folder
      ).toBe(true);
    }
  });

  it("is named on none of the screens that once led to it", () => {
    const findings = findingsIn(
      screens,
      file => shownTexts(readFileSync(file, "utf8"), file),
      REMOVED_LIST_NAMES
    );
    expect(
      findings.filter(
        f => !(SET_WORDS_UNTIL_CARRIED_OVER[f.file] ?? []).includes(f.text)
      )
    ).toEqual([]);
    // Each excused text still appears, so the list cannot outlive it.
    for (const [file, texts] of Object.entries(SET_WORDS_UNTIL_CARRIED_OVER)) {
      for (const text of texts) {
        expect(
          findings.some(f => f.file === file && f.text === text),
          `${file}: ${text}`
        ).toBe(true);
      }
    }
  });

  it("is caught by the scan wherever it is named", () => {
    expect(
      brokenRules(
        [
          "Header & footer",
          "Header & footers",
          "New header & footer",
          "Manage headers & footers",
          "Change in Header & footer",
          "Site header",
          "Headers",
        ],
        REMOVED_LIST_NAMES
      )
    ).toEqual([
      "Header & footer",
      "Header & footers",
      "New header & footer",
      "Manage headers & footers",
      "Change in Header & footer",
    ]);
  });
});

describe("the words scan", () => {
  it("reads strings, template text and JSX text, and skips comments", () => {
    const texts = shownTexts(
      [
        "// Save as pattern",
        'const a = "Save as pattern";',
        "const b = `${1} Layouts use it`;",
        "const C = () => <p>Choose a Layout</p>;",
      ].join("\n"),
      "probe.tsx"
    );
    expect(brokenRules(texts)).toEqual([
      "Save as pattern",
      "{…} Layouts use it",
      "Choose a Layout",
    ]);
  });

  it("skips code names, keys, icons, imports and log lines", () => {
    const texts = shownTexts(
      [
        'import { x } from "./layout";',
        'type K = "pattern" | "layout";',
        'const m = { layouts: "x y", icon: "Layout", kind: "pattern" };',
        'deps.warn("a Layout could not be read");',
        'toast.error("The Layout could not be read");',
      ].join("\n"),
      "probe.ts"
    );
    expect(brokenRules(texts)).toEqual(["The Layout could not be read"]);
  });

  it("keeps a collection's template and a starter header, and refuses the rest", () => {
    expect(
      brokenRules([
        "Collection templates",
        "Every post is shown with this template.",
        "Starter header",
        "Templates",
        "Starter template",
        "Pick a starter",
      ])
    ).toEqual(["Templates", "Starter template", "Pick a starter"]);
  });

  it("reads docs prose, not code", () => {
    expect(
      docsProse(
        "---\ntitle: Layouts\n---\n\nUse `layouts` here.\n\n```ts\nconst layout = 1;\n```\n\nSee [the API](/docs/layouts)."
      )
    ).toEqual(["--- title: Layouts ---", "Use here.", "See [the API]."]);
  });
});
