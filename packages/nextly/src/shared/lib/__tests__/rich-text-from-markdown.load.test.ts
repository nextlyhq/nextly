/**
 * When the Markdown parser is loaded: with the first text that is read, not
 * before, and again after a load that failed.
 */
import { beforeEach, expect, it, vi } from "vitest";

const PARSER = "../rich-text-from-markdown-parser";
let loads = 0;

/** What the next load of the parser's file does. A mock keeps its first answer. */
function nextLoad(fails = false): void {
  vi.doMock(PARSER, async original => {
    loads += 1;
    if (fails) throw new Error("too many open files");
    return original();
  });
}

beforeEach(() => {
  vi.resetModules();
  loads = 0;
  nextLoad();
});

it("loads the parser with the first text, and once", async () => {
  const { readRichTextMarkdown } = await import("../rich-text-from-markdown");
  expect(loads).toBe(0);
  await readRichTextMarkdown("a");
  expect(loads).toBe(1);
  nextLoad();
  await readRichTextMarkdown("b");
  expect(loads).toBe(1);
});

it("loads nothing for a text that is refused for its size", async () => {
  const { readRichTextMarkdown } = await import("../rich-text-from-markdown");
  await readRichTextMarkdown("a".repeat(200_001));
  expect(loads).toBe(0);
});

it("tries again after a load that failed", async () => {
  const { readRichTextMarkdown } = await import("../rich-text-from-markdown");
  nextLoad(true);
  await expect(readRichTextMarkdown("a")).rejects.toThrow();
  nextLoad();
  await expect(readRichTextMarkdown("a")).resolves.toMatchObject({ ok: true });
  expect(loads).toBe(2);
});
