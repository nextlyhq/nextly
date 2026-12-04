/**
 * The editor's chrome is styled one way: by `nx-` classes from the plugin's
 * stylesheet and the builder's, over the `--nx-builder-*` tokens. A Tailwind
 * utility written in this folder is a second way on the same screen, so this
 * test counts every class the folder's source writes that is not an `nx-`
 * class, file by file.
 *
 * It reads each `className` (and `…ClassName`) value whole: a string, a
 * template, both branches of a choice, a helper's arguments, an object's
 * keys, and a constant the value names, in the same file or imported from a
 * relative module. A value it cannot read to its text (a parameter, a
 * property read) is reported by name, so a class cannot hide behind a
 * variable. Each such value, and each class read from a module outside this
 * folder, is allowed only as an exception listed below with its reason.
 *
 * Files still being moved onto the stylesheet are listed with the number of
 * classes they write; a count may only fall, and a file whose count reaches
 * zero leaves the list.
 *
 * @module admin/editor/chrome-classes.test
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { parseSource, walk } from "@nextlyhq/module-specifiers/parse-source";
import type { Node as AstNode } from "oxc-parser";
import { describe, expect, it } from "vitest";

const EDITOR_DIR = dirname(fileURLToPath(import.meta.url));

/**
 * The files whose classes are still Tailwind utilities, with how many each
 * writes. The editor's areas move onto the stylesheet one at a time.
 */
const UTILITY_COUNTS: Readonly<Record<string, number>> = {
  "BlocksEditor.tsx": 8,
  "PageBuilderView.tsx": 3,
  "canvas/site-canvas.tsx": 2,
  "design/design-panel.tsx": 2,
  "header-footer/double-header-notice.tsx": 2,
  "header-footer/empty-region-bands.tsx": 2,
  "header-footer/header-footer-group.tsx": 106,
  "header-footer/new-set-dialog.tsx": 25,
  "header-footer/region-card.tsx": 59,
  "header-footer/region-done-dialog.tsx": 53,
  "header-footer/set-area-picker.tsx": 22,
  "header-footer/set-builder-view.tsx": 5,
  "header-footer/set-separate-copy.tsx": 9,
  "header-footer/set-settings-panel.tsx": 29,
  "header-footer/two-regions-notice.tsx": 4,
  "header-footer/use-a-component.tsx": 17,
  "page-settings/document-settings-panel.tsx": 41,
  "page-settings/settings-code.tsx": 18,
  "page-settings/settings-dialog.tsx": 60,
  "page-settings/settings-fields.tsx": 17,
  "page-settings/settings-general.tsx": 59,
  "panels/collection-templates-group.tsx": 63,
  "panels/pages-panel.tsx": 108,
  "shared/rename-field.tsx": 4,
  "site-settings/breakpoint-removal-step.tsx": 145,
  "site-settings/breakpoint-undo-step.tsx": 54,
  "site-settings/settings-homepage.tsx": 10,
  "site-settings/settings-site.tsx": 50,
  "site-settings/site-code-settings.tsx": 222,
  "site-settings/site-css-prefix-setting.tsx": 40,
  "templates/template-preview-strip.tsx": 9,
  "top-bar/editor-more-menu.tsx": 4,
  "top-bar/editor-search.tsx": 15,
  "top-bar/editor-top-bar.tsx": 15,
  "top-bar/history-buttons.tsx": 18,
  "top-bar/page-title-switcher.tsx": 28,
  "top-bar/preview-button.tsx": 17,
};

/**
 * Values this test cannot read to their classes, and classes read from
 * outside this folder, each with the reason it stands.
 */
const EXCEPTIONS: Readonly<Record<string, string>> = {
  // The Pages panel's menu item takes its caller's classes: every caller is
  // a className in this folder, which this test reads where it is written.
  "panels/pages-panel.tsx: className":
    "a component forwarding its callers' classes, each read at its caller",
  // The plugin's one red for a destructive confirm, shared with the admin's
  // own dialogs outside the editor, which keep the admin's utilities.
  "site-settings/breakpoint-removal-step.tsx: DESTRUCTIVE_CONFIRM_CLASS (../../destructive-confirm)":
    "the plugin's destructive-confirm colour, shared with dialogs outside the editor",
};

/** What a source file's class values come to. */
interface ClassReading {
  /** Every class written, `nx-` or not. */
  readonly classes: readonly string[];
  /** The values not read to their text, by the source they name. */
  readonly unread: readonly string[];
  /** Classes read from a module outside the folder, by what names them. */
  readonly outside: readonly string[];
}

type Node = AstNode & Record<string, unknown>;

const SOURCE_EXTENSIONS = [".tsx", ".ts", "/index.tsx", "/index.ts"];

/** The file a relative specifier names, among the files that exist. */
function resolveModule(
  from: string,
  specifier: string,
  exists: (path: string) => boolean
): string | null {
  const base = resolve(dirname(from), specifier);
  for (const extension of SOURCE_EXTENSIONS) {
    if (exists(base + extension)) return base + extension;
  }
  return exists(base) ? base : null;
}

/** The constants a module declares, by name, with what they are set to. */
function constantsOf(program: Node): Map<string, Node> {
  const constants = new Map<string, Node>();
  walk(program, node => {
    const n = node as Node;
    if (n.type !== "VariableDeclarator") return;
    const id = n.id as Node;
    if (id.type === "Identifier" && n.init) {
      constants.set(id.name as string, n.init as Node);
    }
  });
  return constants;
}

/** The names a module imports from relative specifiers, and from where. */
function relativeImportsOf(
  program: Node
): Map<string, { specifier: string; imported: string }> {
  const imports = new Map<string, { specifier: string; imported: string }>();
  for (const statement of program.body as Node[]) {
    if (statement.type !== "ImportDeclaration") continue;
    const specifier = (statement.source as Node).value as string;
    if (!specifier.startsWith(".")) continue;
    for (const each of statement.specifiers as Node[]) {
      if (each.type !== "ImportSpecifier") continue;
      const imported = each.imported as Node;
      imports.set((each.local as Node).name as string, {
        specifier,
        imported: (imported.name ?? imported.value) as string,
      });
    }
  }
  return imports;
}

/**
 * Every class a source file writes in its class values, what it could not
 * read, and what it read from outside `folder`.
 */
function readClasses(
  file: string,
  text: string,
  folder: string,
  load: (path: string) => string | null
): ClassReading {
  const classes: string[] = [];
  const unread: string[] = [];
  const outside: string[] = [];
  const parsed = (path: string, source: string) => {
    const program = parseSource(source, path).program as unknown as Node;
    return {
      program,
      constants: constantsOf(program),
      imports: relativeImportsOf(program),
    };
  };
  const root = parsed(file, text);
  const split = (value: string, into: string[]) =>
    into.push(...value.split(/\s+/).filter(Boolean));

  const read = (
    expression: Node | null | undefined,
    scope: ReturnType<typeof parsed>,
    path: string,
    source: string,
    into: string[],
    seen: Set<string>
  ): void => {
    if (!expression) return;
    switch (expression.type) {
      case "Literal":
        if (typeof expression.value === "string") {
          split(expression.value, into);
        }
        return;
      case "TemplateLiteral":
        for (const quasi of expression.quasis as Node[]) {
          split((quasi.value as { cooked: string }).cooked, into);
        }
        for (const each of expression.expressions as Node[]) {
          read(each, scope, path, source, into, seen);
        }
        return;
      case "ConditionalExpression":
        read(expression.consequent as Node, scope, path, source, into, seen);
        read(expression.alternate as Node, scope, path, source, into, seen);
        return;
      case "LogicalExpression":
        // `on && "x"` draws "x" or nothing: its left side is a condition.
        // `a ?? "x"` and `a || "x"` draw either side.
        if (expression.operator !== "&&") {
          read(expression.left as Node, scope, path, source, into, seen);
        }
        read(expression.right as Node, scope, path, source, into, seen);
        return;
      case "CallExpression":
        for (const each of expression.arguments as Node[]) {
          read(each, scope, path, source, into, seen);
        }
        return;
      case "ArrayExpression":
        for (const each of expression.elements as Node[]) {
          read(each, scope, path, source, into, seen);
        }
        return;
      case "ObjectExpression":
        for (const property of expression.properties as Node[]) {
          if (property.type !== "Property") {
            unread.push(source.slice(property.start, property.end));
            continue;
          }
          const key = property.key as Node;
          if (key.type === "Identifier" && !property.computed) {
            into.push(key.name as string);
          } else {
            read(key, scope, path, source, into, seen);
          }
        }
        return;
      case "ParenthesizedExpression":
      case "TSAsExpression":
      case "TSSatisfiesExpression":
      case "TSNonNullExpression":
        read(expression.expression as Node, scope, path, source, into, seen);
        return;
      case "Identifier": {
        const name = expression.name as string;
        if (name === "undefined") return;
        const key = `${path}#${name}`;
        if (seen.has(key)) return;
        seen.add(key);
        const constant = scope.constants.get(name);
        if (constant) {
          read(constant, scope, path, source, into, seen);
          return;
        }
        const imported = scope.imports.get(name);
        const target =
          imported &&
          resolveModule(
            path,
            imported.specifier,
            candidate => load(candidate) !== null
          );
        const targetText = target ? load(target) : null;
        if (imported && target && targetText !== null) {
          const targetScope = parsed(target, targetText);
          const value = targetScope.constants.get(imported.imported);
          if (value) {
            const inFolder = !relative(folder, target).startsWith("..");
            const found: string[] = [];
            read(value, targetScope, target, targetText, found, seen);
            if (inFolder) into.push(...found);
            else
              outside.push(
                ...found.map(cls => `${name} (${imported.specifier}): ${cls}`)
              );
            return;
          }
        }
        unread.push(name);
        return;
      }
      default:
        unread.push(source.slice(expression.start, expression.end));
    }
  };

  walk(root.program, node => {
    const n = node as Node;
    if (n.type !== "JSXAttribute") return;
    const name = n.name as Node;
    if (name.type !== "JSXIdentifier") return;
    if (!/^(?:className|[A-Za-z]+ClassName)$/.test(name.name as string)) return;
    const value = n.value as Node | null;
    if (!value) return;
    const expression =
      value.type === "JSXExpressionContainer"
        ? (value.expression as Node)
        : value;
    read(expression, root, file, text, classes, new Set());
  });
  return { classes, unread, outside };
}

/** The folder's source files, by their path inside it, with `/` between. */
function sourceFiles(): string[] {
  return readdirSync(EDITOR_DIR, { recursive: true, encoding: "utf8" })
    .filter(
      file =>
        /\.tsx?$/.test(file) &&
        !/\.test\.tsx?$/.test(file) &&
        !file.endsWith(".d.ts")
    )
    .map(file => file.split(sep).join("/"))
    .sort();
}

function loadFile(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** What the folder writes today: utility counts and exceptions found. */
function folderReading(): {
  counts: Record<string, number>;
  found: Set<string>;
} {
  const counts: Record<string, number> = {};
  const found = new Set<string>();
  for (const file of sourceFiles()) {
    const path = join(EDITOR_DIR, file);
    const reading = readClasses(
      path,
      readFileSync(path, "utf8"),
      EDITOR_DIR,
      loadFile
    );
    const utilities = reading.classes.filter(cls => !cls.startsWith("nx-"));
    if (utilities.length > 0) counts[file] = utilities.length;
    for (const name of reading.unread) found.add(`${file}: ${name}`);
    for (const name of new Set(
      reading.outside.map(each => each.slice(0, each.indexOf(": ")))
    )) {
      found.add(`${file}: ${name}`);
    }
  }
  return { counts, found };
}

describe("the editor's class values", () => {
  const read = (text: string) =>
    readClasses("/editor/probe.tsx", text, "/editor", () => null);

  it("reads strings, templates, choices, helpers' arguments and objects' keys", () => {
    const reading = read(
      [
        'const A = () => <p className="nx-pb-a flex" />;',
        'const B = (on: boolean) => <p className={`nx-pb-b ${on ? "gap-2" : "nx-pb-off"}`} />;',
        'const C = (on: boolean) => <p className={cn("px-2", on && "text-sm", { "font-medium": on, rounded: on })} />;',
        'const D = () => <Icon iconClassName="size-4" />;',
      ].join("\n")
    );
    expect(reading.classes).toEqual([
      "nx-pb-a",
      "flex",
      "nx-pb-b",
      "gap-2",
      "nx-pb-off",
      "px-2",
      "text-sm",
      "font-medium",
      "rounded",
      "size-4",
    ]);
    expect(reading.unread).toEqual([]);
  });

  it("follows a constant the value names, and names one it cannot follow", () => {
    const reading = read(
      [
        'const ROW = "nx-pb-row hover:bg-muted";',
        "const A = () => <p className={ROW} />;",
        "const B = ({ className }: { className?: string }) => <p className={`nx-pb-b ${className}`} />;",
        "const C = (props: { tone: string }) => <p className={props.tone} />;",
      ].join("\n")
    );
    expect(reading.classes).toEqual(["nx-pb-row", "hover:bg-muted", "nx-pb-b"]);
    expect(reading.unread).toEqual(["className", "props.tone"]);
  });

  it("follows an import inside the folder, and keeps one from outside apart", () => {
    const files: Record<string, string> = {
      "/editor/look.ts": 'export const INSIDE = "nx-pb-in flex";',
      "/admin/shared.ts": 'export const OUTSIDE = "bg-destructive-700";',
    };
    const reading = readClasses(
      "/editor/probe.tsx",
      [
        'import { INSIDE } from "./look";',
        'import { OUTSIDE } from "../admin/shared";',
        "const A = () => <p className={`${INSIDE} ${OUTSIDE}`} />;",
      ].join("\n"),
      "/editor",
      path => files[path] ?? null
    );
    expect(reading.classes).toEqual(["nx-pb-in", "flex"]);
    expect(reading.outside).toEqual([
      "OUTSIDE (../admin/shared): bg-destructive-700",
    ]);
    expect(reading.unread).toEqual([]);
  });
});

describe("the editor's chrome", () => {
  const { counts, found } = folderReading();

  it("writes no utility class outside the files still listed, and no more there", () => {
    expect(counts).toEqual(UTILITY_COUNTS);
  });

  it("reads every class value, apart from the listed exceptions", () => {
    expect([...found].sort()).toEqual(Object.keys(EXCEPTIONS).sort());
  });
});
