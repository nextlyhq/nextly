import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseSource, walk } from "@nextlyhq/module-specifiers/parse-source";
import { describe, expect, it } from "vitest";

/**
 * Every option `pageBuilder()` takes is documented on the options reference,
 * with its default, and the reference documents no option the type lacks.
 *
 * The options are read from the source of `PageBuilderOptions` itself, so an
 * option added to the type without a section on the page fails here, and so
 * does a section left behind for an option that was removed. Each failing case
 * starts from the REAL type and the REAL page and changes one thing; the real
 * pair agreeing is the control that shows the check is not always red.
 */

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OPTIONS_SOURCE = join(
  REPO_ROOT,
  "packages/plugin-page-builder/src/plugin-definition/options.ts"
);
const PAGE = join(REPO_ROOT, "docs/page-builder/options.mdx");

/** The section of the page that holds one subsection per option. */
const EVERY_OPTION = "## Every option";

/** The names of `PageBuilderOptions`' members, as the source declares them. */
function optionNames(source) {
  const names = [];
  let found = false;
  walk(parseSource(source, "options.ts").program, node => {
    if (
      node.type !== "TSInterfaceDeclaration" ||
      node.id.name !== "PageBuilderOptions"
    ) {
      return;
    }
    found = true;
    for (const member of node.body.body) {
      if (member.type === "TSPropertySignature" && !member.computed) {
        names.push(member.key.name ?? String(member.key.value));
      }
    }
  });
  // A rename of the interface would otherwise read as "no options", and an
  // empty list documents itself.
  if (!found) throw new Error("PageBuilderOptions is not declared");
  return names;
}

/** The page's "Every option" section, up to the next `##` heading. */
function everyOptionSection(page) {
  const start = page.indexOf(`\n${EVERY_OPTION}\n`);
  if (start < 0) throw new Error(`the page has no "${EVERY_OPTION}" section`);
  const rest = page.slice(start + EVERY_OPTION.length + 2);
  const end = rest.search(/^## /m);
  return end < 0 ? rest : rest.slice(0, end);
}

/**
 * Each option the page documents under "Every option": its `### \`name\``
 * heading, and the text up to the next heading.
 */
function documentedOptions(section) {
  const options = new Map();
  for (const part of section.split(/^### /m).slice(1)) {
    const heading = /^`([A-Za-z]+)`\n/.exec(part);
    if (heading !== null) options.set(heading[1], part);
  }
  return options;
}

/** What the page and the type disagree about, as readable findings. */
function findings(source, page) {
  const names = optionNames(source);
  const section = everyOptionSection(page);
  const documented = documentedOptions(section);
  const found = [];
  for (const name of names) {
    const text = documented.get(name);
    if (text === undefined) {
      found.push(`\`${name}\` is an option but has no section on the page`);
    } else if (!/^\*\*Default:\*\*/m.test(text)) {
      found.push(`\`${name}\`'s section states no default`);
    }
    // The section's own table, not one of the page's other tables, which
    // name some options too.
    if (!new RegExp(`^\\| \`${name}\` \\|`, "m").test(section)) {
      found.push(`\`${name}\` is missing from the table of every option`);
    }
  }
  for (const name of documented.keys()) {
    if (!names.includes(name)) {
      found.push(`\`${name}\` is documented but is not an option`);
    }
  }
  return found;
}

const realSource = readFileSync(OPTIONS_SOURCE, "utf-8");
const realPage = readFileSync(PAGE, "utf-8");

describe("the pageBuilder() options reference", () => {
  it("documents every option the type declares, and no other", () => {
    expect(findings(realSource, realPage)).toEqual([]);
  });

  it("reads the type's options from its source", () => {
    // The instrument's own control: it sees the options, not an empty list.
    const names = optionNames(realSource);
    expect(names).toContain("remotePatterns");
    expect(names).toContain("templates");
    expect(names.length).toBeGreaterThan(15);
  });

  it("fails for an option added to the type without docs, and names it", () => {
    const added = realSource.replace(
      "export interface PageBuilderOptions {",
      "export interface PageBuilderOptions {\n  newOption?: boolean;"
    );
    expect(added).not.toBe(realSource);
    expect(findings(added, realPage)).toEqual([
      "`newOption` is an option but has no section on the page",
      "`newOption` is missing from the table of every option",
    ]);
  });

  it("fails for a section left behind for an option that is gone", () => {
    const removed = realSource.replace(/^ {2}checklist\?: boolean;$/m, "");
    expect(removed).not.toBe(realSource);
    expect(findings(removed, realPage)).toEqual([
      "`checklist` is documented but is not an option",
    ]);
  });

  it("fails for a section that states no default", () => {
    const page = realPage.replace(
      "### `checklist`\n\n**Default:** `true`",
      "### `checklist`\n\n`true`"
    );
    expect(page).not.toBe(realPage);
    expect(findings(realSource, page)).toEqual([
      "`checklist`'s section states no default",
    ]);
  });

  it("fails for an option missing from the table", () => {
    const page = realPage.replace(/^\| `checklist` \|.*\n/m, "");
    expect(page).not.toBe(realPage);
    expect(findings(realSource, page)).toEqual([
      "`checklist` is missing from the table of every option",
    ]);
  });

  it("fails for an option missing from the table even where another table names it", () => {
    const section = everyOptionSection(realPage);
    const page = realPage.replace(
      section,
      section.replace(/^\| `limits` \|.*\n/m, "")
    );
    expect(page).not.toBe(realPage);
    expect(page).toMatch(/^\| `limits` \|/m);
    expect(findings(realSource, page)).toEqual([
      "`limits` is missing from the table of every option",
    ]);
  });
});
