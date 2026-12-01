/**
 * The admin options document `group` as the one Content menu group setting and
 * mark `sidebarGroup` `@deprecated`, on collections and Singles alike.
 *
 * The tag is what an editor shows as a strike-through and what a linter warns
 * on, and no type assertion can observe it, so it is read from each
 * declaration's own doc comment, parsed rather than searched for: the comment
 * must be the one directly above that property of that interface.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseSource, walk } from "@nextlyhq/module-specifiers/parse-source";
import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The doc comment directly above `property` of the interface `owner`, or "". */
function docOf(file: string, owner: string, property: string): string {
  const text = readFileSync(file, "utf8");
  const parsed = parseSource(text, path.basename(file));
  let start: number | undefined;
  walk(parsed.program, node => {
    if (node.type === "TSInterfaceDeclaration" && node.id.name === owner) {
      for (const member of node.body.body) {
        if (
          member.type === "TSPropertySignature" &&
          member.key.type === "Identifier" &&
          member.key.name === property
        ) {
          start = member.start;
        }
      }
      return false;
    }
    return undefined;
  });
  expect(start, `${owner}.${property} is declared in ${file}`).toBeDefined();
  const nearest = parsed.comments
    .filter(comment => comment.end <= (start ?? 0))
    .at(-1);
  if (nearest === undefined) return "";
  const adjacent = text.slice(nearest.end, start).trim() === "";
  return adjacent && nearest.type === "Block" && nearest.value.startsWith("*")
    ? nearest.value
    : "";
}

const OPTIONS = [
  ["CollectionAdminOptions", path.join(here, "../define-collection.ts")],
  ["SingleAdminOptions", path.join(here, "../../../singles/config/types.ts")],
] as const;

describe.each(OPTIONS)("%s", (owner, file) => {
  it("marks sidebarGroup deprecated in favor of group", () => {
    const doc = docOf(file, owner, "sidebarGroup");
    expect(doc).toMatch(/@deprecated\s+Use `group`/);
  });

  it("describes group as the one Content menu group setting, not deprecated", () => {
    const doc = docOf(file, owner, "group");
    expect(doc).toContain("The Content menu group");
    expect(doc).toContain("This is the one group setting");
    expect(doc).not.toMatch(/@deprecated/);
  });
});
