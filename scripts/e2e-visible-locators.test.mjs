// Under Cache Components, Next.js keeps a visited page mounted but hidden, so
// the document can hold a hidden copy of the page the browser suite is on. A
// locator that finds an element by its id matches the hidden copy's element as
// readily as the visible one's. Text, label, test-id and placeholder locators
// taken from `page` find visible elements only, through the page the suite's
// own `test` hands every spec (`tests/support/test.ts`), and a role locator
// leaves hidden elements out unless asked; an id locator does neither, unless
// it says `:visible`.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Each id-based lookup in a source that could match a hidden copy. */
export function hiddenCopyLookups(source) {
  const found = [];
  for (const [, , selector] of source.matchAll(
    /\.locator\(\s*(["'`])((?:\\.|(?!\1)[\s\S])*?)\1/g
  )) {
    // An attribute's value can hold a `#` (`a[href="#top"]`) without naming an
    // id, so ids are looked for outside the brackets, and `[id=` inside them.
    const byId =
      /\[id[\^$*~|]?=/.test(selector) ||
      /#[A-Za-z_]/.test(selector.replace(/\[[^\]]*\]/g, ""));
    if (byId && !/:visible/.test(selector)) found.push(`locator(${selector})`);
  }
  for (const [call] of source.matchAll(
    /getElementById\(|querySelector(?:All)?\(\s*["'`]#/g
  ))
    found.push(call);
  return found;
}

/** A page's locators that the suite holds to visible elements. */
const VISIBLE_ONLY =
  /^(\w*[pP]age)\.(getByText|getByLabel|getByTestId|getByPlaceholder)\(/;

/**
 * Each assertion in a source that something is absent, made on one of a
 * page's visible-only locators: `toHaveCount(0)` or `not.toBeAttached()`. Those
 * prove something was never rendered, so they must see hidden elements too,
 * through `includingHidden(page)`; on a visible-only locator a hidden element
 * the page should never have held would pass them. The subject is read
 * directly, or through a name the file binds to such a locator
 * (`const banner = () => page.getByTestId(...)`). `toBeHidden` is not
 * weighed: a visible-only locator gives it the answer it should.
 */
export function absenceOnVisibleOnlyPage(source) {
  const bound = new Set(
    [
      ...source.matchAll(
        /(?:const|let)\s+(\w+)\s*=\s*(?:\(\s*\)\s*=>\s*)?(\w*[pP]age\.(?:getByText|getByLabel|getByTestId|getByPlaceholder)\()/g
      ),
    ].map(([, name]) => name)
  );
  const found = [];
  for (const { subject, assertion } of absenceAssertions(source)) {
    const name = /^(\w+)(?:\(\s*\))?$/.exec(subject)?.[1];
    if (!VISIBLE_ONLY.test(subject) && !(name && bound.has(name))) continue;
    found.push(`${subject.split("(")[0]} ${assertion}`);
  }
  return found;
}

/**
 * Each absence assertion in a source, by its subject (the expression `expect`
 * is given), that subject read as code only ({@link codeOnly}), and its
 * assertion, `toHaveCount(0)` or `not.toBeAttached(`.
 */
function absenceAssertions(source) {
  const code = codeOnly(source);
  const found = [];
  for (const match of code.matchAll(/\bexpect\(/g)) {
    const from = match.index + match[0].length;
    const end = closingOf(code, from);
    const assertion =
      /^\s*\.(toHaveCount\(\s*0\s*\)|not\s*\.\s*toBeAttached\()/.exec(
        code.slice(end)
      );
    if (assertion) {
      // Trimmed by the code's own blanks, so the subject and its code keep
      // the same offsets: a comment at either end is blank in the code.
      const body = code.slice(from, end - 1);
      const start = from + (body.length - body.trimStart().length);
      const stop = end - 1 - (body.length - body.trimEnd().length);
      found.push({
        subject: source.slice(start, stop),
        code: code.slice(start, stop),
        assertion: assertion[1].replace(/\s+/g, ""),
      });
    }
  }
  return found;
}

/**
 * The source with every comment and the inside of every string, template and
 * regular-expression literal blanked to spaces, its length and the literals'
 * own delimiters kept: what is left is code, so a bracket, a quote or a word
 * inside a literal (`/^Where it's used/`, `"includeHidden: true"`) is never
 * read as code.
 */
export function codeOnly(source) {
  let out = "";
  let last = ""; // The last character of code read, which tells a regular expression from a division.
  for (let i = 0; i < source.length; ) {
    const end = literalOrCommentEnd(source, i, last);
    if (end === i) {
      out += source[i];
      if (!/\s/.test(source[i])) last = source[i];
      i += 1;
      continue;
    }
    const comment = source[i] === "/" && "/*".includes(source[i + 1]);
    const text = source.slice(i, end);
    // A literal keeps its delimiters, so it still reads as a value; a comment
    // keeps nothing.
    out += comment
      ? " ".repeat(text.length)
      : text.length < 2
        ? text
        : text[0] + " ".repeat(text.length - 2) + text[text.length - 1];
    if (!comment) last = text[text.length - 1];
    i = end;
  }
  return out;
}

/** Characters after which a `/` opens a regular expression, not a division. */
const BEFORE_REGEX = "(,=:[!&|?{};+-*%<>~^";

/**
 * Where the comment or literal starting at `i` ends (the index after it), or
 * `i` itself where none starts there. `last` is the last character of code
 * before it.
 */
function literalOrCommentEnd(source, i, last) {
  const c = source[i];
  const next = source[i + 1];
  if (c === "/" && next === "/") {
    const end = source.indexOf("\n", i);
    return end === -1 ? source.length : end;
  }
  if (c === "/" && next === "*") {
    const end = source.indexOf("*/", i + 2);
    return end === -1 ? source.length : end + 2;
  }
  if (c === '"' || c === "'" || c === "`") return quoteEnd(source, i);
  if (c === "/" && (last === "" || BEFORE_REGEX.includes(last))) {
    return regexEnd(source, i);
  }
  return i;
}

/** The index after the string or template literal opened at `i`. */
function quoteEnd(source, i) {
  const quote = source[i];
  for (let j = i + 1; j < source.length; j += 1) {
    if (source[j] === "\\") j += 1;
    else if (source[j] === quote) return j + 1;
  }
  return source.length;
}

/**
 * The index after the regular expression opened at `i`, its flags included.
 * A `/` inside a character class (`[/]`) does not close it.
 */
function regexEnd(source, i) {
  let inClass = false;
  for (let j = i + 1; j < source.length; j += 1) {
    const c = source[j];
    if (c === "\\") j += 1;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) {
      let k = j + 1;
      while (k < source.length && /[a-z]/i.test(source[k])) k += 1;
      return k;
    } else if (c === "\n") return j;
  }
  return source.length;
}

/**
 * Where the bracket opened just before `from` closes in code read by
 * {@link codeOnly}: the index after it. Literals are blank there, so every
 * bracket counted is code.
 */
function closingOf(code, from) {
  let depth = 1;
  let i = from;
  for (; i < code.length && depth > 0; i += 1) {
    if ("([{".includes(code[i])) depth += 1;
    else if (")]}".includes(code[i])) depth -= 1;
  }
  return i;
}

/**
 * The top level of the first object literal among a call's arguments, read as
 * code: its own properties, with every nested object, array or call blanked,
 * so an option is found only where it is the object's own.
 */
function topLevelOptions(args) {
  const open = args.indexOf("{");
  if (open === -1) return "";
  const end = closingOf(args, open + 1);
  let depth = 0;
  let out = "";
  for (const c of args.slice(open + 1, end - 1)) {
    if ("([{".includes(c)) depth += 1;
    out += depth === 0 ? c : " ";
    if (")]}".includes(c)) depth -= 1;
  }
  return out;
}

/**
 * Each absence assertion that reads through `includingHidden(...)` and then
 * leaves hidden elements out again: a role lookup in the chain without its own
 * top-level `includeHidden: true`. A role locator leaves hidden elements out
 * unless asked, so a hidden element the page should never have held would
 * pass the assertion the chain was opened to make. Read as code, so neither a
 * lookup nor an option named inside a literal counts.
 */
export function absenceDroppingHidden(source) {
  const found = [];
  for (const { subject, code, assertion } of absenceAssertions(source)) {
    if (!/^includingHidden\(/.test(code)) continue;
    for (const role of code.matchAll(/\.getByRole\(/g)) {
      const from = role.index + role[0].length;
      const end = closingOf(code, from) - 1;
      if (
        /\bincludeHidden\s*:\s*true\b/.test(
          topLevelOptions(code.slice(from, end))
        )
      ) {
        continue;
      }
      found.push(
        `includingHidden getByRole(${subject.slice(from, end).trim()}) ${assertion}`
      );
    }
  }
  return found;
}

/** The browser suite's own source files, as git tracks them. */
function browserSuiteFiles() {
  return execFileSync("git", ["ls-files", "e2e"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\n")
    .filter(file => /\.(ts|tsx|mts)$/.test(file));
}

describe("the browser suite's locators", () => {
  it("find no element by id that a hidden copy of the page could hold", () => {
    const files = browserSuiteFiles();
    expect(files.length).toBeGreaterThan(0);
    const found = files.flatMap(file =>
      hiddenCopyLookups(readFileSync(path.join(ROOT, file), "utf8")).map(
        lookup => `${file}: ${lookup}`
      )
    );
    expect(found).toEqual([]);
  });

  it("assert absence only where a hidden element would be seen too", () => {
    const found = browserSuiteFiles().flatMap(file =>
      absenceOnVisibleOnlyPage(readFileSync(path.join(ROOT, file), "utf8")).map(
        assertion => `${file}: ${assertion}`
      )
    );
    expect(found).toEqual([]);
  });

  it("keep hidden elements in a chain read through includingHidden", () => {
    const found = browserSuiteFiles().flatMap(file =>
      absenceDroppingHidden(readFileSync(path.join(ROOT, file), "utf8")).map(
        assertion => `${file}: ${assertion}`
      )
    );
    expect(found).toEqual([]);
  });

  it("read regular expressions, strings and comments as literals, never as code", () => {
    const source =
      'expect(page.getByRole("x", { name: /^Where it\'s used/ })) // a (comment\n/* ) */ "a ( b"';
    const code = codeOnly(source);
    expect(code).toHaveLength(source.length);
    // Every bracket left is code: one call, one object, balanced.
    expect(code.replace(/[^()[\]{}]/g, "")).toBe("(({}))");
    expect(code).not.toContain("Where");
    expect(code).not.toContain("comment");
  });

  it("find a role lookup's missing option past a regular expression with a quote in it", () => {
    // Fails against reading the apostrophe as an opening quote: the scan
    // would run to the end of the source and report nothing.
    expect(
      absenceDroppingHidden(
        'await expect(\n  includingHidden(page).getByRole("menuitem", { name: /^Where it\'s used/ })\n).toHaveCount(0);\nawait expect(page.getByText("after")).toBeVisible();'
      )
    ).toEqual([
      'includingHidden getByRole("menuitem", { name: /^Where it\'s used/ }) toHaveCount(0)',
    ]);
    expect(
      absenceDroppingHidden(
        'await expect(includingHidden(page).getByRole("menuitem", { name: /^Where it\'s used/, includeHidden: true })).toHaveCount(0);'
      )
    ).toEqual([]);
  });

  it("accept includeHidden only as the options' own property, and no lookup named in a literal", () => {
    // In a string, not an option: still missing.
    expect(
      absenceDroppingHidden(
        'await expect(includingHidden(page).getByRole("tab", { name: "includeHidden: true" })).toHaveCount(0);'
      )
    ).toEqual([
      'includingHidden getByRole("tab", { name: "includeHidden: true" }) toHaveCount(0)',
    ]);
    // In a nested object, not the options' own: still missing.
    expect(
      absenceDroppingHidden(
        'await expect(includingHidden(page).getByRole("tab", { filter: { includeHidden: true } })).toHaveCount(0);'
      )
    ).toEqual([
      'includingHidden getByRole("tab", { filter: { includeHidden: true } }) toHaveCount(0)',
    ]);
    // A lookup named inside a literal is no lookup.
    expect(
      absenceDroppingHidden(
        'await expect(includingHidden(page).getByText("see .getByRole(x)")).toHaveCount(0);'
      )
    ).toEqual([]);
  });

  it("tell a role lookup that drops hidden elements from one that keeps them", () => {
    expect(
      absenceDroppingHidden(
        'await expect(\n  includingHidden(page).getByTestId("s").getByRole("textbox")\n).toHaveCount(0);'
      )
    ).toEqual(['includingHidden getByRole("textbox") toHaveCount(0)']);
    expect(
      absenceDroppingHidden(
        'await expect(includingHidden(page).getByRole("tab", { name: "x" })).not.toBeAttached();'
      )
    ).toEqual([
      'includingHidden getByRole("tab", { name: "x" }) not.toBeAttached(',
    ]);
    expect(
      absenceDroppingHidden(
        'await expect(includingHidden(page).getByTestId("s").getByRole("textbox", { includeHidden: true })).toHaveCount(0);'
      )
    ).toEqual([]);
    // Not an absence, or not read through includingHidden: another rule's, or none.
    expect(
      absenceDroppingHidden(
        'await expect(includingHidden(page).getByRole("x")).toHaveCount(1);\nawait expect(page.getByRole("x")).toHaveCount(0);'
      )
    ).toEqual([]);
  });

  it("tell an absence on a visible-only locator from one that sees hidden elements", () => {
    expect(
      absenceOnVisibleOnlyPage(
        'await expect(page.getByText("secret")).toHaveCount(0);'
      )
    ).toEqual(["page.getByText toHaveCount(0)"]);
    expect(
      absenceOnVisibleOnlyPage(
        'await expect(\n  otherPage.getByTestId("x")\n).not.toBeAttached();'
      )
    ).toEqual(["otherPage.getByTestId not.toBeAttached("]);
    expect(
      absenceOnVisibleOnlyPage(
        'const banner = () => page.getByTestId("b");\nawait expect(banner()).toHaveCount(0);'
      )
    ).toEqual(["banner toHaveCount(0)"]);
    expect(
      absenceOnVisibleOnlyPage(
        'await expect(includingHidden(page).getByText("secret")).toHaveCount(0);'
      )
    ).toEqual([]);
    expect(
      absenceOnVisibleOnlyPage(
        'await expect(page.getByText("x")).toHaveCount(1);\nawait expect(page.getByText("y")).toBeHidden();\nawait expect(dialog.getByText("z")).toHaveCount(0);'
      )
    ).toEqual([]);
  });

  it("tell an id lookup from a visible-only one and from other locators", () => {
    expect(hiddenCopyLookups('page.locator("#main-content")')).toHaveLength(1);
    expect(hiddenCopyLookups("page.locator('[id=\"pane\"]')")).toHaveLength(1);
    expect(
      hiddenCopyLookups(
        "page.locator(`[id=\"${await d.getAttribute('aria-controls')}\"]`)"
      )
    ).toHaveLength(1);
    expect(
      hiddenCopyLookups('el => document.getElementById("x")')
    ).toHaveLength(1);
    expect(hiddenCopyLookups('page.locator("#main-content:visible")')).toEqual(
      []
    );
    expect(
      hiddenCopyLookups('page.getByRole("button", { name: "Save" })')
    ).toEqual([]);
    expect(hiddenCopyLookups("page.locator(\"a[href='#top']\")")).toEqual([]);
    expect(hiddenCopyLookups('page.locator("th#name")')).toHaveLength(1);
    expect(hiddenCopyLookups("page.locator('[id^=\"editor-\"]')")).toHaveLength(
      1
    );
  });
});
