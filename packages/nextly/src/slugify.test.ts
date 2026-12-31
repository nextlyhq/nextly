/**
 * `nextly/slugify`: core's one slug rule, published as a leaf a browser bundle
 * may import, so a plugin's dialog previews an address by the very function
 * the server makes it with rather than by a copy of it.
 *
 * What separates it from a plausible broken entry: the root's `slugify` and
 * the auto-slug hook's are this function, not an equal one; the module
 * imports nothing, so a browser takes nothing more; and the export map and
 * the build both name it, since either alone publishes an entry that is
 * missing on install.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { importedSpecifiers } from "@nextlyhq/module-specifiers";
import { describe, expect, it } from "vitest";

import { slugify as hookSlugify } from "./hooks/prebuilt";
import {
  SLUG_SEGMENT_MAX_BYTES,
  SLUG_SEGMENT_MAX_GRAPHEMES,
  SLUG_SEGMENT_MAX_LENGTH,
  slugify,
  slugPart,
  slugWithin,
  slugWithSuffix,
} from "./slugify";

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * The rule as it stood before addresses kept every script, copied here so the
 * Latin-only setting is held to it address for address rather than to a
 * second reading of it.
 */
function latinRuleAsBefore(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

/** Grapheme clusters, the characters a person sees. */
function graphemes(value: string): number {
  return [
    ...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
      value
    ),
  ].length;
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

const ZWNJ = "‌";
const ZWJ = "‍";

describe("core's slug rule", () => {
  it("is the auto-slug hook's own function, which the root publishes", () => {
    expect(hookSlugify).toBe(slugify);
  });

  it("lowers and joins every run of other characters with one hyphen", () => {
    expect(slugify("Hello World!")).toBe("hello-world");
    expect(slugify("  Multiple   Spaces  ")).toBe("multiple-spaces");
    expect(slugify("Why <h1> matters")).toBe("why-h1-matters");
    expect(slugify("snake_case title")).toBe("snake-case-title");
  });

  it("keeps the letters and marks of every script, lowercased where the script has case", () => {
    expect(slugify("Café & menu")).toBe("café-menu");
    expect(slugify("ہمارے بارے میں")).toBe("ہمارے-بارے-میں");
    expect(slugify("مرحبا بالعالم")).toBe("مرحبا-بالعالم");
    // Arabic vowel marks are combining marks, kept with their letters.
    expect(slugify("مَرحَبا")).toBe("مَرحَبا");
    expect(slugify("关于我们")).toBe("关于我们");
    expect(slugify("ΑΘΗΝΑ")).toBe("αθηνα");
    expect(slugify("Über 東京 2024!")).toBe("über-東京-2024");
    expect(slugify("नमस्ते दुनिया")).toBe("नमस्ते-दुनिया");
  });

  it("gives a decomposed accent the address its composed form gets, composed", () => {
    const decomposed = slugify("Café");
    expect(decomposed).toBe(slugify("Café"));
    expect(decomposed).toBe("café");
  });

  it("drops what nobody sees, and a mark with no letter to sit on", () => {
    expect(slugify("‏مرحبا‎")).toBe("مرحبا");
    // Invisible characters Unicode counts as letters or marks: the Hangul
    // fillers, the combining grapheme joiner, a variation selector.
    expect(slugify("a\u3164b")).toBe("ab");
    expect(slugify("a\u115Fb\uFFA0c")).toBe("abc");
    expect(slugify("a\u034Fb")).toBe("ab");
    expect(slugify("1\uFE0F\u20E3 step")).toBe("1-step");
    expect(slugify(`a${ZWNJ}b`)).toBe("ab");
    expect(slugify("́abc")).toBe("abc");
  });

  it("keeps a joiner only where Unicode's identifier rules allow one", () => {
    // ZWNJ between two joining Persian letters: a meaningful break in the join.
    const persian = `می${ZWNJ}خواهم`;
    expect(slugify(persian)).toBe(persian);
    // ZWNJ after a right-joining letter breaks nothing, so it goes.
    expect(slugify(`ا${ZWNJ}ب`)).toBe("اب");
    // ZWNJ and ZWJ after a virama (Devanagari): half forms.
    const half = `क्${ZWJ}ष`;
    expect(slugify(half)).toBe(half);
    const explicit = `क्${ZWNJ}ष`;
    expect(slugify(explicit)).toBe(explicit);
    // ZWJ between Latin letters or inside an emoji sequence is not kept.
    expect(slugify(`a${ZWJ}b`)).toBe("ab");
    expect(slugify(`👨${ZWJ}👩${ZWJ}👧`)).toBe("");
  });

  it("is empty for a title of emoji or symbols, and gives the fallback asked for", () => {
    expect(slugify("🚀🎉")).toBe("");
    expect(slugify("########")).toBe("");
    expect(slugify("🚀🎉", { fallback: "page" })).toBe("page");
    expect(slugify("🚀 Launch", { fallback: "page" })).toBe("launch");
  });

  it("reads a joiner's context with what nobody sees already gone", () => {
    // A direction mark between a joiner and a dependent vowel: once the mark
    // goes, the joiner stands before the vowel, where it is not kept.
    const made = slugify("\u0915\u094D\u200D\u200E\u093F");
    expect(made).toBe("\u0915\u094D\u093F");
    expect(slugPart(made)).toBe(made);
    // A second joiner in the same place: the first is judged by the letters
    // it ends up between, not by the joiner that goes.
    const doubled = slugify("\u0915\u094D\u200D\u200D\u093F");
    expect(doubled).toBe("\u0915\u094D\u093F");
    expect(slugPart(doubled)).toBe(doubled);
    // A zero-width space in the same place.
    const spaced = slugify("\u0915\u094D\u200D\u200B\u093F");
    expect(spaced).toBe("\u0915\u094D\u093F");
    expect(slugPart(spaced)).toBe(spaced);
    // The joiner a half form needs stays.
    expect(slugify("\u0915\u094D\u200D\u0937")).toBe(
      "\u0915\u094D\u200D\u0937"
    );
  });

  it("cuts to wider limits a caller asks for", () => {
    expect(slugify("a".repeat(240), { limits: { graphemes: 255 } })).toBe(
      "a".repeat(240)
    );
  });

  it("joins words with one hyphen once a mark with no letter is gone", () => {
    expect(slugify("a-\u0301-b")).toBe("a-b");
    expect(slugify("a \u0301 b")).toBe("a-b");
    expect(slugPart("a-\u0301-b")).toBe("a-b");
    expect(slugPart(slugify("a-\u0301-b"))).toBe(slugify("a-\u0301-b"));
  });

  it("composes again once an invisible character between a letter and its mark is gone", () => {
    // U+034F between `a` and a combining acute: removed, the two compose.
    expect(slugify("a\u034F\u0301")).toBe("\u00E1");
    expect(slugPart("a\u034F\u0301")).toBe("\u00E1");
    expect(slugPart(slugify("Ca\u034F\u0301fe"))).toBe(
      slugify("Ca\u034F\u0301fe")
    );
  });

  it("never leaves a joiner its own rule would drop where it cuts", () => {
    // A non-joiner between two Persian letters, the second one past the cut.
    const made = slugify(
      `${"\u0628".repeat(199)}\u06CC\u200C\u062E\u0648\u0627\u0647\u0645`
    );
    expect(made.endsWith("\u200C")).toBe(false);
    expect(slugPart(made)).toBe(made);
    expect(slugify(made)).toBe(made);
    expect(slugWithSuffix(made, 2)).not.toContain("\u200C-");
  });

  it("is idempotent, so an address it made passes through it unchanged", () => {
    for (const title of [
      "Café & menu",
      "ہمارے بارے میں",
      "关于我们",
      `می${ZWNJ}خواهم`,
    ]) {
      const once = slugify(title);
      expect(slugify(once)).toBe(once);
      expect(slugPart(once)).toBe(once);
    }
  });

  it("cuts at a whole character, inside 200 characters, 512 bytes and the column", () => {
    expect(SLUG_SEGMENT_MAX_GRAPHEMES).toBe(200);
    expect(SLUG_SEGMENT_MAX_BYTES).toBe(512);
    expect(SLUG_SEGMENT_MAX_LENGTH).toBe(255);
    expect(slugify("a".repeat(300))).toBe("a".repeat(200));
    // Three bytes a character: the byte bound is the tighter.
    const chinese = slugify("字".repeat(300));
    expect(utf8Bytes(chinese)).toBeLessThanOrEqual(512);
    expect(chinese).toBe("字".repeat(170));
    // Four code units a character, and 255 is no multiple of four, so a cut
    // by code units would split one; the column bound is the tighter.
    const stacked = slugify("q\u0301\u0302\u0303".repeat(150));
    expect(stacked).toBe("q\u0301\u0302\u0303".repeat(63));
    // Devanagari clusters are never split.
    const hindi = slugify("क्षि".repeat(200));
    expect(hindi.length % "क्षि".length).toBe(0);
    expect(utf8Bytes(hindi)).toBeLessThanOrEqual(512);
    // No hyphen is left at the cut.
    expect(slugify(`${"ab ".repeat(150)}`).endsWith("-")).toBe(false);
  });

  it("cuts to a product's tighter limits at a whole character", () => {
    expect(slugWithin("a".repeat(120), { graphemes: 80 })).toBe("a".repeat(80));
    expect(slugWithin("ab-cd", { graphemes: 3 })).toBe("ab");
    const hindi = "क्षि".repeat(30);
    const cut = slugWithin(hindi, { graphemes: 80, length: 21 });
    expect(cut).toBe("क्षि".repeat(5));
  });

  it("numbers an address within the same bounds, the suffix included", () => {
    expect(slugWithSuffix("about", 2)).toBe("about-2");
    const full = slugify("a".repeat(300));
    const second = slugWithSuffix(full, 2);
    expect(second).toBe(`${"a".repeat(198)}-2`);
    expect(graphemes(second)).toBeLessThanOrEqual(200);
    const urdu = slugify("ہمارے بارے میں ".repeat(40));
    const numbered = slugWithSuffix(urdu, 51);
    expect(numbered.endsWith("-51")).toBe(true);
    expect(utf8Bytes(numbered)).toBeLessThanOrEqual(512);
    expect(graphemes(numbered)).toBeLessThanOrEqual(200);
    expect(numbered.length).toBeLessThanOrEqual(255);
    // Exactly the longest whole-character prefix that leaves room for `-51`.
    let longest = "";
    for (const { segment } of new Intl.Segmenter(undefined, {
      granularity: "grapheme",
    }).segment(urdu)) {
      const next = longest + segment;
      if (
        utf8Bytes(next) + 3 > 512 ||
        graphemes(next) + 3 > 200 ||
        next.length + 3 > 255
      ) {
        break;
      }
      longest = next;
    }
    expect(numbered).toBe(`${longest.replace(/-+$/, "")}-51`);
  });

  it("keeps today's rule, address for address, for a collection set to Latin-only addresses", () => {
    const titles = [
      "Hello World!",
      "Café & Restaurant",
      "Why <h1> matters",
      "ہمارے بارے میں",
      "关于我们",
      "Straße",
      "🚀 Launch",
      "snake_case title",
      "a".repeat(300),
      "Über uns",
    ];
    for (const title of titles) {
      expect(slugify(title, { letters: "latin" }), title).toBe(
        latinRuleAsBefore(title)
      );
    }
    expect(
      slugify("ہمارے بارے میں", { letters: "latin", fallback: "page" })
    ).toBe("page");
  });
});

describe("a typed address part", () => {
  it("passes every address stored under the old rules through unchanged", () => {
    for (const stored of ["about", "my_page", "2024-recap", "a_-_b", "x"]) {
      expect(slugPart(stored)).toBe(stored);
    }
  });

  it("keeps underscores, and otherwise reads as a title does", () => {
    expect(slugPart("My_Page")).toBe("my_page");
    expect(slugPart("Café Menu")).toBe("café-menu");
    expect(slugPart("Café")).toBe("café");
    expect(slugPart("ہمارے بارے میں")).toBe("ہمارے-بارے-میں");
    expect(slugPart("你好")).toBe("你好");
    expect(slugPart("!!!")).toBe("");
  });

  it("keeps the old rule for a Latin-only collection", () => {
    expect(slugPart("Café Menu", "latin")).toBe("caf-menu");
    expect(slugPart("My_Page", "latin")).toBe("my_page");
    expect(slugPart("你好", "latin")).toBe("");
  });
});

describe("core's slug rule, as published", () => {
  it("imports nothing, so a browser bundle reaching it takes nothing more", () => {
    const file = resolve(HERE, "slugify.ts");
    expect(importedSpecifiers(readFileSync(file, "utf8"), file)).toEqual([]);
  });

  it("is published as `nextly/slugify`, and built as a client-safe entry", () => {
    const pkg = JSON.parse(
      readFileSync(resolve(HERE, "../package.json"), "utf8")
    ) as { exports: Record<string, { types?: string; import?: string }> };
    expect(pkg.exports["./slugify"]).toEqual({
      types: "./dist/slugify.d.mts",
      import: "./dist/slugify.mjs",
    });
    const build = readFileSync(resolve(HERE, "../tsdown.config.ts"), "utf8");
    const client = build.slice(
      build.indexOf("const clientEntries = ["),
      build.indexOf("];", build.indexOf("const clientEntries = ["))
    );
    expect(client).toContain('"src/slugify.ts"');
  });
});
