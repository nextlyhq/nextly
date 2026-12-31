/**
 * Each code language is read by a grammar of its own, fetched by itself, and a
 * language nothing here reads is told apart from one whose file is on its way.
 */
import { describe, expect, it } from "vitest";

import { codeLanguageSupport } from "../code-language";

describe("codeLanguageSupport", () => {
  it.each([
    ["javascript", "javascript"],
    ["jsx", "javascript"],
    ["typescript", "typescript"],
    ["tsx", "typescript"],
    ["json", "json"],
    ["html", "html"],
    ["css", "css"],
    ["scss", "css"],
    ["less", "css"],
    ["python", "python"],
    ["sql", "sql"],
    ["yaml", "yaml"],
    ["markdown", "markdown"],
    ["xml", "xml"],
  ])("reads %s with the %s grammar", async (language, grammar) => {
    const support = await codeLanguageSupport(language);
    expect(support?.language.name).toBe(grammar);
  });

  it("answers null for a language nothing here reads", async () => {
    await expect(codeLanguageSupport("rust")).resolves.toBeNull();
    await expect(codeLanguageSupport("plaintext")).resolves.toBeNull();
    // A name every object has is no language of the table's.
    await expect(codeLanguageSupport("constructor")).resolves.toBeNull();
  });

  it("gives each editor a grammar of its own", async () => {
    const [one, other] = await Promise.all([
      codeLanguageSupport("json"),
      codeLanguageSupport("json"),
    ]);
    expect(one).not.toBe(other);
  });
});
