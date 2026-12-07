/**
 * A new project's `public/` holds only what the project uses. The base
 * template once carried create-next-app's five pictures, which no page of a
 * scaffolded project shows. Each start's `public/` is what the base template
 * and the start's own template lay down, so both trees are listed.
 */
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const TEMPLATES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../templates"
);

const CREATE_NEXT_APP_PICTURES = [
  "file.svg",
  "globe.svg",
  "next.svg",
  "vercel.svg",
  "window.svg",
];

/** Every file under `dir`, relative to it; none when it does not exist. */
async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, {
    recursive: true,
    withFileTypes: true,
  }).catch(() => []);
  return entries
    .filter(entry => entry.isFile())
    .map(entry => path.relative(dir, path.join(entry.parentPath, entry.name)));
}

describe("a new project's public folder", () => {
  it("holds none of create-next-app's pictures, for any start", async () => {
    const starts: Record<string, string[]> = {
      blank: ["base/public", "blank/public"],
      blog: ["base/public", "blog/public"],
      plugin: ["plugin/public", "plugin/dev/public"],
    };
    for (const [start, dirs] of Object.entries(starts)) {
      const files = (
        await Promise.all(
          dirs.map(dir => filesUnder(path.join(TEMPLATES, dir)))
        )
      ).flat();
      for (const picture of CREATE_NEXT_APP_PICTURES) {
        expect(
          files.map(file => path.basename(file)),
          `${start}: ${picture}`
        ).not.toContain(picture);
      }
    }
  });

  it("finds none of the pictures anywhere a start could copy them from", async () => {
    // Every template, whole: a scaffold that copied an asset from another
    // place in them would still find nothing to copy.
    const everything = await filesUnder(TEMPLATES);
    expect(everything.length).toBeGreaterThan(50);
    for (const picture of CREATE_NEXT_APP_PICTURES) {
      expect(
        everything.filter(file => path.basename(file) === picture),
        picture
      ).toEqual([]);
    }
  });

  it("is not what any source file a project keeps refers to", async () => {
    // The base template's own home page included: a start without a home
    // page of its own keeps it.
    let read = 0;
    for (const tree of ["base/src", "blank/src", "blog/src"]) {
      const root = path.join(TEMPLATES, tree);
      for (const file of await filesUnder(root)) {
        if (!/\.(tsx?|css|mdx?)$/.test(file)) continue;
        const text = await readFile(path.join(root, file), "utf8");
        read += 1;
        for (const picture of CREATE_NEXT_APP_PICTURES) {
          expect(text, `${tree}/${file}`).not.toContain(`/${picture}`);
        }
      }
    }
    expect(read).toBeGreaterThan(10);
  });
});
