/**
 * Every popup that edits a block keeps one rule (`block-popover.tsx`): it is
 * built on `BlockPopoverContent`, so a change applies as it is made, closing
 * keeps it, one undo takes it back and Escape while typing puts the text
 * back; and none offers Save, Apply or Cancel, since there is nothing to
 * confirm or discard.
 *
 * Read from the source, because the property is about every popup there is,
 * including one added later: a popup in the block's settings drawn on the
 * builder's plain popover would follow none of the rule, and nothing that
 * renders today's popups would notice it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Where the popups that edit a block are drawn: the block's settings. */
const BLOCK_SETTINGS = ["inspector", "bindings"];

/**
 * A popup there that is not a popup that edits a block, and why: each is
 * held to the plain popover on purpose.
 */
const NOT_BLOCK_POPUPS: Readonly<Record<string, string>> = {
  // Suggestions for a colour field drawn outside it: focus stays in the
  // field, whose own Escape puts its typing back, and a pick joins that
  // field's run of typing.
  "inspector/style-inspector/typed-colour-suggestions.tsx":
    "a list of suggestions for a field outside it",
};

/** The source files under `folder`, tests left out, named with `/` on Windows too. */
function sourcesIn(folder: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(SRC, folder), {
    withFileTypes: true,
    recursive: true,
  })) {
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue;
    if (/\.(test|spec|fixture)\./.test(entry.name)) continue;
    found.push(
      relative(SRC, join(entry.parentPath, entry.name)).split(sep).join("/")
    );
  }
  return found.sort();
}

const files = BLOCK_SETTINGS.flatMap(sourcesIn).map(path => ({
  path,
  text: readFileSync(join(SRC, path), "utf8"),
}));

/**
 * Whether `text` draws its popups on the wrapper itself: no plain popover
 * tag, and the wrapper's name bound by its own import, so a plain popover
 * imported under the wrapper's name doesn't pass for it.
 */
function drawsOnWrapper(text: string): boolean {
  if (/<BuilderPopoverContent\b/.test(text)) return false;
  // Nothing else is imported under the wrapper's name.
  if (/\bas\s+BlockPopoverContent\b/.test(text)) return false;
  // And the wrapper itself is imported, from its own module.
  return /import\s*\{[^}]*\bBlockPopoverContent\b[^}]*\}\s*from\s*["'][./]*(?:popups\/)?block-popover["']/.test(
    text
  );
}

const popups = files.filter(file =>
  /<(Block|Builder)PopoverContent\b/.test(file.text)
);

describe("the popups that edit a block", () => {
  it("are found: the check reads the files that draw them", () => {
    // An empty list would pass everything below without reading anything.
    expect(popups.length).toBeGreaterThanOrEqual(10);
  });

  it("tells the wrapper from a plain popover, under its own name or the wrapper's", () => {
    const tag = '<BlockPopoverContent side="bottom">';
    expect(
      drawsOnWrapper(
        `import { BlockPopoverContent } from "../../popups/block-popover";\n${tag}`
      )
    ).toBe(true);
    expect(
      drawsOnWrapper(
        `import { BuilderPopoverContent } from "../../popups/builder-popover";\n<BuilderPopoverContent>`
      )
    ).toBe(false);
    expect(
      drawsOnWrapper(
        `import { BuilderPopoverContent as BlockPopoverContent } from "../../popups/builder-popover";\n${tag}`
      )
    ).toBe(false);
  });

  it.each(popups.map(file => [file.path, file] as const))(
    "%s draws its popups on BlockPopoverContent",
    (path, file) => {
      if (path in NOT_BLOCK_POPUPS) return;
      expect(drawsOnWrapper(file.text)).toBe(true);
    }
  );

  it.each(popups.map(file => [file.path, file] as const))(
    "%s offers no Save, Apply or Cancel",
    (_path, file) => {
      // A label of its own: the word alone as a JSX text or a string.
      expect(file.text).not.toMatch(/>\s*(Save|Apply|Cancel)\s*</);
      expect(file.text).not.toMatch(/["'`](Save|Apply|Cancel)["'`]/);
    }
  );

  it("lists only exceptions that still draw a plain popover", () => {
    for (const path of Object.keys(NOT_BLOCK_POPUPS)) {
      const file = files.find(each => each.path === path);
      expect(file?.text).toMatch(/<BuilderPopoverContent\b/);
    }
  });
});
