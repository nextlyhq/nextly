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
 * glossary's `.cancel` or `.keep`) or by being an `AlertDialogCancel`. A row
 * with a backing-out button and an acting one must draw the first as
 * `variant="outline"` and give both the same size.
 *
 * ⚠️ Bounded: it compares the buttons of one row, as written. A size set by a
 * computed `className`, or a row split across components, walks past it.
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

/** One shared button in a row, as its source draws it. */
interface Drawn {
  readonly line: number;
  readonly backsOut: boolean;
  /** Its variant, `default` when unset, `?` when computed. */
  readonly variant: string;
  /** What decides its height: its size and any class that sets one. */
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

/** Whether a button's own children are words that back out. */
function backsOut(node: AstNode): boolean {
  if (node.type !== "JSXElement") return false;
  if (tagOf(node) === "AlertDialogCancel") return true;
  let text = "";
  for (const child of node.children) {
    if (child.type === "JSXText") {
      text += child.value;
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

/**
 * What a shared button's height comes from. The size, with the shared
 * `default` and an unset size both at the control's own height (`md`); an
 * `AlertDialog*` button takes the shared button's default size; and the
 * Design panel's editor class, which sets a height of its own.
 */
function heightOf(node: AstNode): string {
  const tag = tagOf(node);
  const size = tag === "Button" ? (attribute(node, "size") ?? "md") : "md";
  const plain = size === "default" ? "md" : size;
  const className = attribute(node, "className") ?? "";
  return className.split(/\s+/).includes("nx-vars-editor__button")
    ? `${plain} + nx-vars-editor__button`
    : plain;
}

/** The shared buttons among some children, through fragments and choices. */
function buttonsAmong(children: readonly AstNode[], into: AstNode[]): void {
  for (const child of children) {
    if (child.type === "JSXElement") {
      const tag = tagOf(child);
      if (tag !== null && BUTTONS.has(tag)) into.push(child);
    } else if (child.type === "JSXFragment") {
      buttonsAmong(child.children, into);
    } else if (child.type === "JSXExpressionContainer") {
      buttonsAmong([child.expression as AstNode], into);
    } else if (child.type === "ConditionalExpression") {
      buttonsAmong([child.consequent, child.alternate], into);
    } else if (child.type === "LogicalExpression") {
      buttonsAmong([child.right], into);
    } else if (child.type === "ParenthesizedExpression") {
      buttonsAmong([child.expression], into);
    }
  }
}

/** The line a node starts on, in a text. */
function lineOf(text: string, node: AstNode): number {
  return text.slice(0, node.start).split("\n").length;
}

/**
 * Every row in a source text whose backing-out button is not drawn as the
 * outline button at its acting neighbour's height, one line each.
 */
export function mismatchedRows(text: string, file: string): string[] {
  const found: string[] = [];
  walk(parseSource(text, file).program, (node: AstNode) => {
    if (node.type !== "JSXElement" && node.type !== "JSXFragment") return;
    const buttons: AstNode[] = [];
    buttonsAmong(node.children, buttons);
    const row: Drawn[] = buttons.map(button => ({
      line: lineOf(text, button),
      backsOut: backsOut(button),
      variant:
        tagOf(button) === "AlertDialogCancel"
          ? "outline"
          : (attribute(button, "variant") ?? "default"),
      height: heightOf(button),
    }));
    const out = row.filter(each => each.backsOut);
    // Icon buttons sit in rows for other reasons; they are not the pair.
    const acting = row.filter(
      each => !each.backsOut && !each.height.startsWith("icon")
    );
    if (out.length === 0 || acting.length === 0) return;
    for (const each of out) {
      if (each.variant !== "outline") {
        found.push(`${String(each.line)}: drawn ${each.variant}, not outline`);
      }
      for (const other of acting) {
        if (other.height !== each.height) {
          found.push(
            `${String(each.line)}: at ${each.height}, beside ${other.height} (line ${String(other.line)})`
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
    ).toEqual(["1: at md, beside sm (line 1)"]);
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
    ).toEqual(["1: at md, beside sm (line 1)"]);
    // One side carrying the editor's own height class.
    expect(
      probe(
        '<div><Button variant="outline" size="sm" className="nx-vars-editor__button">Keep</Button><Button size="sm">Go</Button></div>'
      )
    ).toEqual(["1: at sm + nx-vars-editor__button, beside sm (line 1)"]);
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
    // An icon button beside a Cancel is not its pair.
    expect(
      probe(
        '<div><Button variant="outline" size="sm">Cancel</Button><Button variant="ghost" size="icon-sm">x</Button></div>'
      )
    ).toEqual([]);
  });
});
