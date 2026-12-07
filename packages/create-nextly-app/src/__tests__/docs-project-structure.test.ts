/**
 * The docs' project-structure page draws the tree of a project the
 * installer makes, so its top folder is the folder a run that is given no
 * name makes, the installer's own default.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { DEFAULT_PROJECT_NAME } from "../prompts/project-name";

const PAGE = new URL(
  "../../../../docs/getting-started/project-structure.mdx",
  import.meta.url
);

describe("docs/getting-started/project-structure.mdx", () => {
  it("names the installer's default folder at the top of its tree", () => {
    const page = readFileSync(PAGE, "utf8");
    const tree = page.slice(page.indexOf("```\n") + 4);
    expect(tree.split("\n")[0]).toBe(`${DEFAULT_PROJECT_NAME}/`);
  });
});
