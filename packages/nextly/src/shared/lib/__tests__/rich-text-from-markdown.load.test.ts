/**
 * The Markdown parser is loaded when a text is read, and not before: a
 * process that imports the reader and reads nothing does not carry it.
 */
import { expect, it, vi } from "vitest";

const loaded = vi.hoisted(() => ({ parser: false }));

vi.mock("mdast-util-from-markdown", async original => {
  loaded.parser = true;
  return original();
});

it("loads the parser on the first text", async () => {
  const { readRichTextMarkdown } = await import("../rich-text-from-markdown");
  expect(loaded.parser).toBe(false);
  await readRichTextMarkdown("a");
  expect(loaded.parser).toBe(true);
});
