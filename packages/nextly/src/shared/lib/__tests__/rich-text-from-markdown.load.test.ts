/**
 * When the Markdown parser is loaded: with the first text that is read, not
 * before, and again after a load that failed.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const loads = vi.hoisted(() => ({ tried: 0, failing: false }));

vi.mock("../rich-text-from-markdown-parser", async original => {
  loads.tried += 1;
  if (loads.failing) throw new Error("too many open files");
  return original();
});

beforeEach(() => {
  vi.resetModules();
  loads.tried = 0;
});
afterEach(() => {
  loads.failing = false;
});

it("loads the parser with the first text, and once", async () => {
  const { readRichTextMarkdown } = await import("../rich-text-from-markdown");
  expect(loads.tried).toBe(0);
  await readRichTextMarkdown("a");
  expect(loads.tried).toBe(1);
  await readRichTextMarkdown("b");
  expect(loads.tried).toBe(1);
});

it("loads nothing for a text that is refused for its size", async () => {
  const { readRichTextMarkdown } = await import("../rich-text-from-markdown");
  await readRichTextMarkdown("a".repeat(200_001));
  expect(loads.tried).toBe(0);
});

it("tries again after a load that failed", async () => {
  const { readRichTextMarkdown } = await import("../rich-text-from-markdown");
  loads.failing = true;
  await expect(readRichTextMarkdown("a")).rejects.toThrow();
  loads.failing = false;
  await expect(readRichTextMarkdown("a")).resolves.toMatchObject({ ok: true });
});
