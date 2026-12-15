/**
 * In every builder and editor popup and dialog, the button that backs out
 * (Cancel, Keep, Keep it) is the outline button, at the height of the button
 * beside it that acts. A ghost Cancel beside a filled main button reads as a
 * smaller, different kind of control, and one popup drawing its pair one way
 * and the next another way makes every popup look unfinished.
 *
 * Read from the AST: in each element, the buttons among its children (through
 * fragments and `cond ? <Button /> : null`), and of those, the ones that back
 * out, by their words ("Cancel", "Keep", "Keep it", "Keep editing", or a
 * glossary's `.cancel` or `.keep`, an icon beside them allowed) or by being
 * an `AlertDialogCancel`, or a component in the same file that draws one. A
 * row with a backing-out button and an acting one must draw the first as
 * `variant="outline"`, at the acting one's height: the height the shared
 * button's size gives it, unless a written class sets another (`h-…`, or
 * `h-auto` with `min-h-…`, or the Design panel's editor class).
 *
 * ⚠️ Bounded: it compares the buttons of one row, as written. A size or class
 * that is computed is reported rather than guessed, a back-out word chosen by
 * a condition is not read, and a wrapper component drawn in another file is
 * not followed.
 *
 * @module dismiss-button-rule.test
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  literalText,
  parseSource,
  walk,
} from "@nextlyhq/module-specifiers/parse-source";
import { buttonVariants } from "@nextlyhq/ui";
import type { Node as AstNode } from "oxc-parser";
import { describe, expect, it } from "vitest";

import { TEST_MODULE, collectModules, modulePath } from "./source-modules";

const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const PACKAGES = join(SRC_DIR, "..", "..");
/** The Page Builder plugin's admin code, where its editor lives. */
const EDITOR_DIR = join(PACKAGES, "plugin-page-builder", "src", "admin");

/** The shared buttons, by the name they are imported under. */
const BUTTONS = new Set(["Button", "AlertDialogCancel", "AlertDialogAction"]);

/** The words of a button that backs out without acting. */
const BACK_OUT = /^(?:Cancel|Keep|Keep it|Keep editing)$/;
/** A glossary entry spelling those words: `WORDS.cancel`, `WORDS.keep`. */
const BACK_OUT_ENTRY = new Set(["cancel", "keep"]);

/**
 * The Design panel's editor buttons are drawn at this height by
 * `styles/variables.css` (`.nx-vars-editor .nx-vars-editor__button`).
 */
const EDITOR_BUTTON_CLASS = "nx-vars-editor__button";
const EDITOR_BUTTON_HEIGHT = "1.75rem";

/** One shared button in a row, as its source draws it. */
interface Drawn {
  readonly line: number;
  readonly backsOut: boolean;
  /** Its variant, `default` when unset, `?` when computed. */
  readonly variant: string;
  /** Its size's name, `md` when unset, `?` when computed. */
  readonly size: string;
  /** The height it is drawn at, `?` where the source computes it. */
  readonly height: string;
}

/** The name a JSX tag spells, for a plain identifier. */
function tagOf(node: AstNode): string | null {
  if (node.type !== "JSXElement") return null;
  const name = node.openingElement.name;
  return name.type === "JSXIdentifier" ? name.name : null;
}

/** An attribute's literal value; `undefined` unset, `?` computed. */
function attribute(node: AstNode, name: string): string | undefined {
  if (node.type !== "JSXElement") return undefined;
  for (const each of node.openingElement.attributes) {
    if (each.type !== "JSXAttribute") continue;
    if (each.name.type !== "JSXIdentifier" || each.name.name !== name) continue;
    const value = each.value;
    if (value === null) return "true";
    const text =
      value.type === "JSXExpressionContainer"
        ? literalText(value.expression as AstNode)
        : literalText(value);
    return text ?? "?";
  }
  return undefined;
}

/**
 * The classes written in a `className`: its words, a template's fixed parts,
 * and the words of each argument of a call (`cn(…)`). A named constant
 * (`DESTRUCTIVE_CONFIRM_CLASS`) is read as no class, since it is a colour or
 * a shape the file shares, never a height here; a choice between two is
 * `?`, which can't be compared.
 */
function classesIn(node: AstNode): string {
  const literal = literalText(node);
  if (literal !== null) return literal;
  if (node.type === "TemplateLiteral") {
    const parts = node.expressions.map(classesIn);
    if (parts.includes("?")) return "?";
    return [...node.quasis.map(each => each.value.cooked ?? ""), ...parts].join(
      " "
    );
  }
  if (node.type === "Identifier" || node.type === "MemberExpression") return "";
  if (node.type === "CallExpression") {
    const parts = node.arguments.map(each => classesIn(each as AstNode));
    return parts.includes("?") ? "?" : parts.join(" ");
  }
  return "?";
}

/** A button's `className`, as {@link classesIn} reads it; `undefined` unset. */
function classNameOf(node: AstNode): string | undefined {
  if (node.type !== "JSXElement") return undefined;
  for (const each of node.openingElement.attributes) {
    if (each.type !== "JSXAttribute") continue;
    if (each.name.type !== "JSXIdentifier" || each.name.name !== "className") {
      continue;
    }
    const value = each.value;
    if (value === null) return "";
    return value.type === "JSXExpressionContainer"
      ? classesIn(value.expression as AstNode)
      : (literalText(value) ?? "?");
  }
  return undefined;
}

/**
 * The components a file defines that draw a dialog's Cancel and nothing
 * else (`function SafeButton() { return <AlertDialogCancel …/> }`), so a
 * row of them is read as a row of that Cancel.
 */
function cancelWrappers(program: AstNode): Set<string> {
  const found = new Set<string>();
  walk(program, (node: AstNode) => {
    if (node.type !== "FunctionDeclaration" || node.id === null) return;
    const body = node.body?.body ?? [];
    const last = body[body.length - 1];
    if (last?.type !== "ReturnStatement" || last.argument === null) return;
    let drawn: AstNode = last.argument;
    while (drawn.type === "ParenthesizedExpression") drawn = drawn.expression;
    if (tagOf(drawn) === "AlertDialogCancel") found.add(node.id.name);
  });
  return found;
}

/** Whether a button's own children are words that back out. */
function backsOut(node: AstNode): boolean {
  if (node.type !== "JSXElement") return false;
  let text = "";
  for (const child of node.children) {
    if (child.type === "JSXText") {
      text += child.value;
    } else if (child.type === "JSXElement") {
      // An icon beside the words draws no words of its own.
      continue;
    } else if (child.type === "JSXExpressionContainer") {
      const expression = child.expression as AstNode;
      const literal = literalText(expression);
      if (literal !== null) {
        text += literal;
      } else if (
        expression.type === "MemberExpression" &&
        !expression.computed &&
        expression.property.type === "Identifier" &&
        BACK_OUT_ENTRY.has(expression.property.name)
      ) {
        return true;
      } else {
        return false;
      }
    } else {
      return false;
    }
  }
  return BACK_OUT.test(text.replace(/\s+/g, " ").trim());
}

/** The value inside a Tailwind height class's brackets, or its scale step. */
function classValue(name: string): string {
  return name.startsWith("[") && name.endsWith("]") ? name.slice(1, -1) : name;
}

/** The sizes the shared button takes, as its own variants name them. */
type ButtonSize = NonNullable<
  NonNullable<Parameters<typeof buttonVariants>[0]>["size"]
>;

/**
 * The height the shared button's size draws, read from the button itself. A
 * size it doesn't know gives no height class, and is named instead.
 */
function sizeHeight(size: string): string {
  const classes = buttonVariants({ size: size as ButtonSize }).split(/\s+/);
  const height = classes.find(name => name.startsWith("h-"));
  return height === undefined ? `size ${size}` : classValue(height.slice(2));
}

/**
 * The height a shared button is drawn at: its size's, unless a class written
 * on it sets another. A later class wins, as the button's class merge keeps
 * the last one; the editor class wins over both, being two classes deep.
 */
function heightOf(size: string, className: string | undefined): string {
  if (size === "?" || className === "?") return "?";
  let fixed: string | undefined;
  let auto = false;
  let least: string | undefined;
  for (const name of (className ?? "").split(/\s+/)) {
    if (name === EDITOR_BUTTON_CLASS) return EDITOR_BUTTON_HEIGHT;
    if (name === "h-auto") {
      auto = true;
      fixed = undefined;
    } else if (name.startsWith("h-")) {
      auto = false;
      fixed = classValue(name.slice(2));
    } else if (name.startsWith("min-h-")) {
      least = classValue(name.slice(6));
    }
  }
  if (fixed !== undefined) return fixed;
  if (auto) return least ?? "auto";
  return sizeHeight(size);
}

/** The shared buttons among some children, through fragments and choices. */
function buttonsAmong(
  children: readonly AstNode[],
  isButton: (tag: string) => boolean,
  into: AstNode[]
): void {
  for (const child of children) {
    if (child.type === "JSXElement") {
      const tag = tagOf(child);
      if (tag !== null && isButton(tag)) into.push(child);
    } else if (child.type === "JSXFragment") {
      buttonsAmong(child.children, isButton, into);
    } else if (child.type === "JSXExpressionContainer") {
      buttonsAmong([child.expression as AstNode], isButton, into);
    } else if (child.type === "ConditionalExpression") {
      buttonsAmong([child.consequent, child.alternate], isButton, into);
    } else if (child.type === "LogicalExpression") {
      buttonsAmong([child.right], isButton, into);
    } else if (child.type === "ParenthesizedExpression") {
      buttonsAmong([child.expression], isButton, into);
    }
  }
}

/** The line a node starts on, in a text. */
function lineOf(text: string, node: AstNode): number {
  return text.slice(0, node.start).split("\n").length;
}

/** How a button in a row is drawn, a dialog's Cancel or a wrapper of one. */
function drawnOf(text: string, button: AstNode, wrappers: Set<string>): Drawn {
  const tag = tagOf(button) ?? "";
  const line = lineOf(text, button);
  if (tag === "AlertDialogCancel" || wrappers.has(tag)) {
    // The dialog's own Cancel: the outline button at the default size.
    return {
      line,
      backsOut: true,
      variant: "outline",
      size: "md",
      height: heightOf(
        "md",
        wrappers.has(tag) ? undefined : classNameOf(button)
      ),
    };
  }
  const size = tag === "Button" ? (attribute(button, "size") ?? "md") : "md";
  return {
    line,
    backsOut: backsOut(button),
    variant: attribute(button, "variant") ?? "default",
    size,
    height: heightOf(size, classNameOf(button)),
  };
}

/**
 * Every row in a source text whose backing-out button is not drawn as the
 * outline button at its acting neighbour's height, one line each.
 */
export function mismatchedRows(text: string, file: string): string[] {
  const found: string[] = [];
  const program = parseSource(text, file).program;
  const wrappers = cancelWrappers(program);
  const isButton = (tag: string): boolean =>
    BUTTONS.has(tag) || wrappers.has(tag);
  walk(program, (node: AstNode) => {
    if (node.type !== "JSXElement" && node.type !== "JSXFragment") return;
    const buttons: AstNode[] = [];
    buttonsAmong(node.children, isButton, buttons);
    const row = buttons.map(button => drawnOf(text, button, wrappers));
    const out = row.filter(each => each.backsOut);
    // Icon buttons sit in rows for other reasons; they are not the pair.
    const acting = row.filter(
      each => !each.backsOut && !each.size.startsWith("icon")
    );
    if (out.length === 0 || acting.length === 0) return;
    for (const each of out) {
      if (each.variant !== "outline") {
        found.push(`${String(each.line)}: drawn ${each.variant}, not outline`);
      }
      for (const other of acting) {
        if (each.height === "?" || other.height === "?") {
          found.push(
            `${String(each.line)}: a computed size or class beside line ${String(other.line)}, so the heights can't be compared`
          );
        } else if (other.height !== each.height) {
          found.push(
            `${String(each.line)}: ${each.height} high, beside ${other.height} (line ${String(other.line)})`
          );
        }
      }
    }
  });
  return found;
}

/**
 * Rows the rule knows of and leaves, each with why. The Settings screen's
 * CSS prefix row is a field on a page, not a popup or a dialog: its Cancel
 * puts the field back, beside the field's own button.
 */
const LEFT_AS_THEY_ARE: readonly string[] = [
  "plugin-page-builder/src/admin/editor/site-settings/site-css-prefix-setting.tsx",
];

/** The shipped modules under a directory, by the shared rule. */
function productFiles(dir: string): string[] {
  return collectModules(
    dir,
    at => readdirSync(at, { withFileTypes: true }),
    join
  ).filter(file => !TEST_MODULE.test(file) && file.endsWith(".tsx"));
}

/** A file's path beneath `packages`, with "/" as the lists here write it. */
const fromPackages = (file: string): string =>
  modulePath(PACKAGES, file, relative, sep);

describe("a popup's Cancel matches its main button", () => {
  const files = [...productFiles(SRC_DIR), ...productFiles(EDITOR_DIR)];
  const paths = files.map(fromPackages);

  it("reads the files it claims to", () => {
    // Popups and dialogs with a Cancel, in each tree, so a walk reduced to
    // one tree is seen.
    expect(paths).toEqual(
      expect.arrayContaining([
        "builder/src/panels/design/paste-colours.tsx",
        "builder/src/panels/design/variable-adds.tsx",
        "builder/src/shell/repair-notice.tsx",
        "plugin-page-builder/src/admin/editor/header-footer/new-set-dialog.tsx",
        "plugin-page-builder/src/admin/editor/panels/pages-panel.tsx",
      ])
    );
  });

  it("draws every Cancel as the outline button, at its main button's height", () => {
    const offenders = files.flatMap(file =>
      mismatchedRows(readFileSync(file, "utf8"), file).map(
        line => `${fromPackages(file)}:${line}`
      )
    );
    const left = (line: string): boolean =>
      LEFT_AS_THEY_ARE.some(path => line.startsWith(`${path}:`));
    expect(offenders.filter(line => !left(line))).toEqual([]);
    // Each row left is still found, so the list loses an entry once its row
    // is drawn as the rest are, and the scan is seen to have read them.
    expect(
      LEFT_AS_THEY_ARE.filter(path =>
        offenders.every(line => !line.startsWith(`${path}:`))
      )
    ).toEqual([]);
  });

  it("finds a row drawn otherwise, however its words are written", () => {
    const probe = (jsx: string): string[] =>
      mismatchedRows(`const x = (${jsx});`, "probe.tsx");

    // A ghost Cancel.
    expect(
      probe(
        '<div><Button variant="ghost" size="sm">Cancel</Button><Button size="sm">Add</Button></div>'
      )
    ).toEqual(["1: drawn ghost, not outline"]);
    // An outline Cancel a size apart, its words from a glossary.
    expect(
      probe(
        '<div><Button variant="outline">{WORDS.cancel}</Button><Button size="sm">Add</Button></div>'
      )
    ).toEqual([
      "1: var(--nx-control-height) high, beside var(--nx-control-height-md) (line 1)",
    ]);
    // "Keep it" beside a destructive button, inside a fragment and a choice.
    expect(
      probe(
        '<div><>{busy ? null : <Button variant="ghost" size="sm">Keep it</Button>}</><Button variant="destructive" size="sm">Remove</Button></div>'
      )
    ).toEqual(["1: drawn ghost, not outline"]);
    // A dialog's own Cancel beside a small button.
    expect(
      probe(
        '<div><AlertDialogCancel>Cancel</AlertDialogCancel><Button size="sm">Go</Button></div>'
      )
    ).toEqual([
      "1: var(--nx-control-height) high, beside var(--nx-control-height-md) (line 1)",
    ]);
    // One side carrying the editor's own height class.
    expect(
      probe(
        '<div><Button variant="outline" size="sm" className="nx-vars-editor__button">Keep</Button><Button size="sm">Go</Button></div>'
      )
    ).toEqual(["1: 1.75rem high, beside var(--nx-control-height-md) (line 1)"]);
    // A height class written on the main button, as a wrapping one takes.
    expect(
      probe(
        '<div><AlertDialogCancel>Cancel</AlertDialogCancel><Button variant="destructive" className="h-auto min-h-9 py-2">Go</Button></div>'
      )
    ).toEqual(["1: var(--nx-control-height) high, beside 9 (line 1)"]);
    expect(
      probe(
        '<div><Button variant="outline" className="h-8">Cancel</Button><Button>Go</Button></div>'
      )
    ).toEqual(["1: 8 high, beside var(--nx-control-height) (line 1)"]);
    // A size the source computes can't be compared, so it is said.
    expect(
      probe(
        '<div><Button variant="outline" size={a ? "sm" : "md"}>Cancel</Button><Button size={b ? "lg" : "sm"}>Go</Button></div>'
      )
    ).toEqual([
      "1: a computed size or class beside line 1, so the heights can't be compared",
    ]);
    // An icon beside the words.
    expect(
      probe(
        '<div><Button variant="ghost" size="sm"><X aria-hidden="true" />Cancel</Button><Button size="sm">Go</Button></div>'
      )
    ).toEqual(["1: drawn ghost, not outline"]);
    // A component of the file that draws the dialog's Cancel.
    expect(
      mismatchedRows(
        [
          "function SafeButton({ label }) {",
          "  return <AlertDialogCancel>{label}</AlertDialogCancel>;",
          "}",
          'const x = (<><SafeButton label="Cancel" /><Button size="sm">Go</Button></>);',
        ].join("\n"),
        "probe.tsx"
      )
    ).toEqual([
      "4: var(--nx-control-height) high, beside var(--nx-control-height-md) (line 4)",
    ]);
  });

  it("passes a matching pair, and leaves rows with no Cancel alone", () => {
    const probe = (jsx: string): string[] =>
      mismatchedRows(`const x = (${jsx});`, "probe.tsx");

    expect(
      probe(
        '<div><Button variant="outline" size="sm">Cancel</Button><Button size="sm">Add colors</Button></div>'
      )
    ).toEqual([]);
    // `default` and an unset size are one height.
    expect(
      probe(
        '<div><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction>Delete</AlertDialogAction><Button size="default">Go</Button></div>'
      )
    ).toEqual([]);
    // No Cancel: a ghost secondary choice is not a Cancel.
    expect(
      probe(
        '<div><Button size="sm">Add links</Button><Button variant="ghost" size="sm">Start empty</Button></div>'
      )
    ).toEqual([]);
    // A main button that may wrap, at least the Cancel's height.
    expect(
      probe(
        '<div><AlertDialogCancel>Cancel</AlertDialogCancel><Button variant="destructive" className="h-auto min-h-[var(--nx-control-height)] whitespace-normal">Go</Button></div>'
      )
    ).toEqual([]);
    // An icon button beside a Cancel is not its pair.
    expect(
      probe(
        '<div><Button variant="outline" size="sm">Cancel</Button><Button variant="ghost" size="icon-sm">x</Button></div>'
      )
    ).toEqual([]);
  });
});
