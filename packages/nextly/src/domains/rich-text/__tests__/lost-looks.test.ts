/**
 * What a change of a stored rich text says it lost.
 *
 * The promise is that nothing is lost in silence: a look that words no longer
 * have is named with those words and the line they stand on, for as long as
 * they are in the text. Checked over thousands of random edits of documents
 * in which no word is written twice, so that every word can be followed from
 * the stored document to the new one without the code under test. An image that
 * is still in the text keeps its size, wherever an edit put it.
 */
import type { RichTextNode, RichTextValue } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { readRichTextMarkdown } from "../../../shared/lib/rich-text-from-markdown";
import {
  convertRichTextToMarkdown,
  writeRichTextMarkdown,
} from "../../../shared/lib/rich-text-markdown";
import { editRichText, replaceRichText } from "../change-rich-text";
import type { FormattingLoss } from "../looks";
import { MAX_NAMED } from "../standing-words";

type Fields = Record<string, unknown>;

const node = (type: string, children: unknown[], fields: Fields = {}) =>
  ({ type, version: 1, ...fields, children }) as unknown as RichTextNode;
const text = (value: string, fields: Fields = {}) =>
  ({
    type: "text",
    version: 1,
    text: value,
    format: 0,
    style: "",
    mode: "normal",
    detail: 0,
    ...fields,
  }) as unknown as RichTextNode;
const red = (value: string) => text(value, { style: "color: red" });
const paragraph = (children: unknown[], fields: Fields = {}) =>
  node("paragraph", children, { format: "", ...fields });
const document = (...children: unknown[]) =>
  ({
    root: { type: "root", version: 1, direction: "ltr", children },
  }) as unknown as RichTextValue;

async function change(stored: RichTextValue, markdown: string) {
  const made = await replaceRichText(stored, markdown);
  if (!made.ok) throw new Error(JSON.stringify(made.problems));
  return made;
}
const lostBy = async (stored: RichTextValue, markdown: string) =>
  (await change(stored, markdown)).lost;
const loss = (formatting: string, words: string, line: number) => ({
  formatting,
  count: 1,
  words,
  line,
});

describe("a look whose words are still in the text", () => {
  it("is named for the half of a split paragraph that has it no more", async () => {
    const stored = document(
      paragraph([red("one two, three four")], { format: "center" })
    );
    expect(await lostBy(stored, "one two,\n\nthree four")).toEqual([
      loss("alignment", "three four", 3),
      loss("text colour", "three four", 3),
    ]);
  });

  it("is named for a word that moved, once, and not for those that kept it", async () => {
    const stored = document(
      paragraph([text("a "), red("b c"), text(" d")]),
      paragraph([text("e f")])
    );
    expect(await lostBy(stored, "a c d\n\ne b f")).toEqual([
      loss("text colour", "b", 3),
    ]);
  });

  it("is named for what stays of a link whose address Markdown doesn't write", async () => {
    const link = node("link", [text("foo bar")], { url: "javascript:x" });
    const stored = document(paragraph([text("see "), link, text(" now")]));
    expect(await lostBy(stored, "see foo now")).toEqual([
      loss("link address", "foo", 1),
    ]);
    expect(await lostBy(stored, "look foo bar now")).toEqual([]);
  });

  it("says the line inside a list, a table and a paragraph with breaks", async () => {
    const stored = document(paragraph([red("one two three")]));
    expect(await lostBy(stored, "- x\n- y one\n- z")).toEqual([
      loss("text colour", "one", 2),
    ]);
    expect(
      await lostBy(stored, "p\n\n| a |\n| --- |\n| b |\n| q two |")
    ).toEqual([loss("text colour", "two", 6)]);
    expect(
      await lostBy(
        stored,
        'one [two](/three "three")\n\na\\\n[b](/three)\\\n[c](/d) three e'
      )
    ).toEqual([loss("text colour", "three", 5)]);
  });

  it("follows a part of a word, a sign and a script without spaces, and leaves an image its size", async () => {
    const image = { type: "image", src: "/a.png", altText: "a", width: 5 };
    const stored = document(
      paragraph([red("un"), text("told "), red("!!"), text(" x")]),
      paragraph([red("今日は晴れ")]),
      paragraph([text("y "), image])
    );
    expect(
      await lostBy(
        stored,
        "x\n\n今日は\n\ny\n\n- p untold\n- q !!\n- r 晴れ\n- s ![a](/a.png)"
      )
    ).toEqual([
      loss("text colour", "untold", 7),
      loss("text colour", "!!", 8),
      loss("text colour", "晴れ", 9),
    ]);
  });

  it("is named by the words beside an image, and by the image where it has none", async () => {
    const image = { type: "image", src: "/a.png", altText: "a" };
    const centred = { format: "center" };
    for (const line of [
      [image, text(" one two")],
      [text("one two "), image],
    ]) {
      const stored = document(paragraph(line, centred));
      const [words] = await lostBy(stored, "- one two ![a](/a.png)");
      expect(words).toEqual(loss("alignment", "one two", 1));
    }
    expect(
      await lostBy(document(paragraph([image], centred)), "- ![a](/a.png)")
    ).toEqual([loss("alignment", "/a.png", 1)]);
  });

  it("says the line of words beside an image with a caption", async () => {
    const image = {
      type: "image",
      src: "/a.png",
      altText: "a",
      caption: "Our house",
    };
    const stored = document(paragraph([image, red(" one two")]));
    const markdown =
      "- x\n- ![a](/a.png)<figcaption>Our house</figcaption> one";
    expect(await lostBy(stored, `${markdown} y`)).toEqual([
      loss("text colour", "one", 2),
    ]);
  });

  it("is lost to half a word too", async () => {
    const stored = document(paragraph([red("untold"), text(" x")]));
    const half = document(
      paragraph([red("un"), text("told a")]),
      paragraph([red("untold b")])
    );
    expect(await lostBy(stored, "untold\n\n- x")).toEqual([]);
    // The half that was red is lost with the paragraph, and the whole stays.
    expect(await lostBy(half, "untold b\n\n- untold a")).toEqual([
      loss("text colour", "untold", 3),
    ]);
    // Red on its first letters alone, as the rest is the plain word after it.
    const joined = document(paragraph([red("untold "), text("told")]));
    expect(await lostBy(joined, "**un**told")).toEqual([
      loss("text colour", "untold", 1),
    ]);
  });

  it("is told apart where its words are written more than once", async () => {
    const stored = document(
      paragraph([text("the a "), red("the"), text(" b the c")])
    );
    // The red one went, and the plain ones stand as they did.
    expect(await lostBy(stored, "the a b the c")).toEqual([]);
    // It moved.
    expect(await lostBy(stored, "the a b the c\n\n- d the")).toEqual([
      loss("text colour", "the", 3),
    ]);
    // It stayed, and a new one was written below.
    const alone = document(
      paragraph([text("a the b")]),
      paragraph([red("the")])
    );
    expect(await lostBy(alone, "the\n\nq the r")).toEqual([]);
    // Of two new ones, the one with its neighbours is it.
    const beside = document(
      paragraph([red("the"), text(" a")]),
      paragraph([text("u "), red("the"), text(" v")])
    );
    expect(await lostBy(beside, "the a\n\n- q the r\n- u the v")).toEqual([
      loss("text colour", "the", 4),
    ]);
    // Of two lines that say the same, the second.
    const twice = document(
      paragraph([text("u the v")]),
      paragraph([text("u "), red("the"), text(" v")])
    );
    expect(await lostBy(twice, "- u the v\n- u the v")).toEqual([
      loss("text colour", "the", 2),
    ]);
  });

  it("is not lost where the Markdown says how the column is aligned", async () => {
    const cell = (value: string) =>
      node("tablecell", [paragraph([text(value)], { format: "right" })], {
        headerState: 1,
      });
    const stored = document(
      node("table", [node("tablerow", [cell("a"), cell("b")])])
    );
    expect(await lostBy(stored, "| a | b |\n| :-: | --- |")).toEqual([]);
  });

  it("is cut short on many words, and counted beyond a number of places", async () => {
    const words = Array.from({ length: 200 }, (_, i) => `w${i}`);
    const stored = document(paragraph([red(words.join(" "))]));
    const [one, ...none] = await lostBy(stored, `- ${words.join(" ")}`);
    expect(none).toEqual([]);
    expect(one).toMatchObject({ formatting: "text colour", line: 1 });
    expect(one?.words).toMatch(/^w0 w1 .*\.\.\.$/);
    expect(one?.words).toHaveLength(80);
    const apart = await lostBy(stored, `- ${words.join("\n- ")}`);
    expect(apart).toHaveLength(MAX_NAMED + 1);
    expect(apart.at(-1)).toEqual({
      formatting: "text colour",
      count: words.length - MAX_NAMED,
    });
  });
});

describe("a look whose words went", () => {
  const stored = document(paragraph([text("a "), red("word"), text(" b")]));

  it("is counted where an image or a break stands in their place", async () => {
    const lost = [{ formatting: "text colour", count: 1 }];
    expect(await lostBy(stored, "a ![x](/i.png) b")).toEqual(lost);
    expect(await lostBy(stored, "a \\\n b")).toEqual(lost);
  });

  it("is not where they were only taken out", async () => {
    expect(await lostBy(stored, "a b")).toEqual([]);
  });
});

// ============================================================
// Random edits
// ============================================================

/** Random numbers that are the same on every run. */
function random(seed: number) {
  const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const below = (count: number) => Math.floor(next() * count);
  return {
    below,
    one: <T>(from: readonly T[]): T => from[below(from.length)] as T,
  };
}

/** One word: `w` and a number, or one character of a script without spaces. */
const WORD =
  /(?<![a-z\d_])w\d+(?![a-z\d_])|[\p{sc=Han}\p{sc=Hiragana}\p{sc=Thai}]\p{M}*/u;
const EVERY_WORD = new RegExp(WORD, "gu");

/**
 * Documents of every kind of block, with looks here and there. No word of them is written twice,
 * those of a script without spaces for as long as it has characters.
 */
function documents({ below, one }: ReturnType<typeof random>) {
  let count = 0;
  const word = () => `w${count++}`;
  let character = 0;
  const unspaced = () =>
    Array.from({ length: 1 + below(5) }, () =>
      String.fromCodePoint(0x4e00 + (character++ % 0x5000))
    ).join("");
  const spaced = () => Array.from({ length: 1 + below(4) }, word).join(" ");
  const styled = (words = below(4) === 0 ? unspaced() : spaced()) =>
    text(words, {
      format: one([0, 0, 0, 1, 2]),
      style: one(["", "", "color: red", "color: blue"]),
    });
  const image = () => {
    const name = `i${count++}`;
    return {
      type: "image",
      version: 1,
      src: `/${name}.png`,
      altText: name,
      width: 1 + below(900),
      ...(below(3) > 0 ? {} : { caption: `about-${name}` }),
    };
  };
  const line = () =>
    Array.from({ length: 1 + below(4) }, (_, i) => [
      ...(i > 0 ? [text(" ")] : []),
      // Side by side without a space, each with its own look.
      ...(below(5) === 0 ? [styled(unspaced()), styled(unspaced())] : []),
      below(8) === 0
        ? image()
        : below(6) > 0
          ? styled()
          : node("link", [styled()], {
              url: `https://e.x/${count}`,
              target: one([null, "_blank"]),
            }),
    ]).flat();
  const cell = (headerState: number) =>
    node("tablecell", [paragraph([styled()])], {
      headerState,
      backgroundColor: one([null, "red"]),
    });
  const block = () => {
    const settings = { format: one(["", "", "center"]), indent: 0 };
    const kind = below(10);
    if (kind === 9) return line();
    if (kind === 8) return image();
    if (kind === 4) return node("heading", line(), { tag: "h2", ...settings });
    if (kind === 5) return node("quote", line(), settings);
    if (kind === 6) {
      return node(
        "list",
        Array.from({ length: 1 + below(3) }, (_, i) =>
          node("listitem", line(), { value: i + 1, indent: 0 })
        ),
        { listType: "bullet", start: 1, tag: "ul" }
      );
    }
    if (kind === 7) {
      return node(
        "table",
        Array.from({ length: 2 + below(2) }, (_, row) =>
          node("tablerow", [cell(row ? 0 : 1), cell(row ? 0 : 1)])
        )
      );
    }
    return paragraph(line(), settings);
  };
  return {
    word,
    next: () => document(...Array.from({ length: 1 + below(4) }, block).flat()),
  };
}

/** An image as Markdown writes it, with its caption. */
const IMAGE = /!\[[^\]]*\]\([^)]*\)(?:<figcaption>[^<]*<\/figcaption>)?/;

/** One edit such as people make, on a random place of the Markdown. */
function edited(
  markdown: string,
  { below, one }: ReturnType<typeof random>,
  word: () => string
): string {
  const blocks = markdown.split("\n\n");
  const at = below(blocks.length);
  const block = blocks[at] ?? "";
  const parts = block.split(" ");
  const kinds = ["split", "join", "swap", "word", "move", "remove"];
  const inside = /(?<=\p{sc=Han})(?=\p{sc=Han})/u.exec(block)?.index;
  if (inside !== undefined) kinds.push("cut", "between");
  const [image] = IMAGE.exec(block) ?? [];
  switch (one(image ? [...kinds, "beside", "alone"] : kinds)) {
    case "beside":
      blocks[at] = block.replace("![", `${word()} ![`);
      break;
    case "cut":
      blocks[at] = `${block.slice(0, inside)}\n\n${block.slice(inside)}`;
      break;
    case "between":
      blocks[at] = block.slice(0, inside) + word() + block.slice(inside);
      break;
    case "alone":
      blocks.splice(at, 1, block.replace(IMAGE, "").trim(), image ?? "");
      break;
    case "split": {
      const cut = 1 + below(parts.length);
      blocks[at] =
        `${parts.slice(0, cut).join(" ")}\n\n${parts.slice(cut).join(" ")}`;
      break;
    }
    case "join":
      if (at + 1 < blocks.length) {
        blocks.splice(at, 2, `${block} ${blocks[at + 1]}`);
      }
      break;
    case "swap":
      blocks.splice(at, 1);
      blocks.splice(below(blocks.length + 1), 0, block);
      break;
    case "word":
      blocks[at] = block.replace(WORD, word());
      break;
    case "move": {
      const [moved = ""] = parts.splice(below(parts.length), 1);
      parts.splice(below(parts.length + 1), 0, moved);
      blocks[at] = parts.join(" ");
      break;
    }
    default:
      blocks.splice(at, 1);
  }
  return blocks.join("\n\n");
}

/** The looks each word wears, read off the document without the code under test. */
function looksByWord(root: unknown): Map<string, Map<string, string>> {
  const found = new Map<string, Map<string, string>>();
  const read = (item: Fields, around: Map<string, string>): void => {
    const looks = new Map(around);
    if (item.style) looks.set("text colour", String(item.style));
    if (item.target) looks.set("link target", String(item.target));
    if (item.backgroundColor) {
      looks.set("cell colour", String(item.backgroundColor));
    }
    if (item.format === "center") looks.set("alignment", "center");
    if (typeof item.text === "string") {
      for (const word of item.text.match(EVERY_WORD) ?? []) {
        found.set(word, looks);
      }
    }
    for (const child of (item.children ?? []) as Fields[]) read(child, looks);
  };
  read(root as Fields, new Map());
  return found;
}

/** The width of each image, and how many siblings it stands beside. */
function imagesByAddress(
  root: unknown
): Map<string, { width: unknown; beside: number }> {
  const found = new Map<string, { width: unknown; beside: number }>();
  const read = (children: Fields[]): void => {
    for (const child of children) {
      if (child.type === "image") {
        const { src, width } = child;
        found.set(String(src), { width, beside: children.length - 1 });
      } else read((child.children ?? []) as Fields[]);
    }
  };
  // One alone at the top stands beside nothing, however many blocks there are.
  for (const block of (root as { children: Fields[] }).children) read([block]);
  return found;
}

/** Whether a loss is told of so that the word can be found by it. */
const tells = (
  { formatting, words, line }: FormattingLoss,
  look: string,
  word: string,
  lines: readonly string[]
): boolean => {
  if (formatting !== look || words === undefined || line === undefined) {
    return false;
  }
  const isWhole = new RegExp(
    word.startsWith("w") ? `(?<![a-z\\d])${word}(?!\\d)` : word
  );
  return (
    isWhole.test(lines[line - 1] ?? "") &&
    (isWhole.test(words) || words.endsWith("..."))
  );
};

describe("random edits", () => {
  it("lose no look in silence, name none that stayed, and write what was asked for", async () => {
    const dice = random(7);
    const { next, word } = documents(dice);
    const wordsOf = (markdown: string) =>
      markdown.replace(/[*\\<>[\]()]|https:\S+/g, "").match(/\S+/g);
    const silent: unknown[] = [];
    const wrong: unknown[] = [];
    let made = 0;
    let lost = 0;
    const shrunk: unknown[] = [];
    const moved = { intoLine: 0, outOfLine: 0 };
    for (let i = 0; i < 5000; i += 1) {
      const stored = next();
      const written = writeRichTextMarkdown(stored);
      const markdown = edited(written?.markdown ?? "", dice, word);
      const result = await replaceRichText(stored, markdown);
      if (!result.ok) continue;
      made += 1;
      const plain = await readRichTextMarkdown(markdown);
      expect(wordsOf(result.markdown)).toEqual(
        wordsOf(plain.ok ? (convertRichTextToMarkdown(plain.value) ?? "") : "")
      );
      // As it reads: a letter beside emphasis can be written by its number.
      const lines = result.markdown.replaceAll("&#119;", "w").split("\n");
      // Two words that were joined are another word now.
      const standing = new Set(
        lines.join("\n").replace(/[*_]/g, "").match(EVERY_WORD)
      );
      const before = looksByWord(stored.root);
      const after = looksByWord(result.value.root);
      for (const [name, looks] of after) {
        if (!standing.has(name)) continue;
        for (const [look, setting] of before.get(name) ?? []) {
          if (looks.get(look) === setting) continue;
          lost += 1;
          if (!result.lost.some(told => tells(told, look, name, lines))) {
            silent.push({ look, name, markdown, lost: result.lost });
          }
        }
      }
      const images = imagesByAddress(stored.root);
      for (const [src, now] of imagesByAddress(result.value.root)) {
        const was = images.get(src);
        if (now.width !== was?.width) shrunk.push({ src, was, now, markdown });
        if (was?.beside === 0 && now.beside > 0) moved.intoLine += 1;
        if (was && was.beside > 0 && now.beside === 0) moved.outOfLine += 1;
      }
      for (const told of result.lost) {
        const whole = told.words?.replace(/w?\d*\.\.\.$/, "");
        for (const name of whole?.match(EVERY_WORD) ?? []) {
          const had = before.get(name)?.get(told.formatting);
          const has = after.get(name)?.get(told.formatting);
          if (had === undefined || had === has) {
            wrong.push({ told, name, markdown });
          }
        }
      }
    }
    expect(silent.slice(0, 3)).toEqual([]);
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(shrunk.slice(0, 3)).toEqual([]);
    // The edits do what they are here for.
    expect(made).toBeGreaterThan(4800);
    expect(lost).toBeGreaterThan(1000);
    expect(moved.intoLine).toBeGreaterThan(100);
    expect(moved.outOfLine).toBeGreaterThan(100);
  });

  it("that move a block are the same made as edits and as the whole text", async () => {
    const dice = random(11);
    const { next } = documents(dice);
    const different: unknown[] = [];
    let across = 0;
    for (let i = 0; i < 1500; i += 1) {
      const stored = next();
      const blocks = (writeRichTextMarkdown(stored)?.markdown ?? "").split(
        "\n\n"
      );
      const from = dice.below(blocks.length);
      const to = dice.below(blocks.length);
      const [block = "", goal = ""] = [blocks[from], blocks[to]];
      // The block, with the empty line that sets it apart.
      const cut =
        from === 0
          ? { find: `${block}\n\n`, replace: "" }
          : { find: `\n\n${block}`, replace: "" };
      if (from === to) continue;
      const change = await editRichText(stored, [
        cut,
        { find: goal, replace: `${goal}\n\n${block}` },
      ]);
      if (!change.ok) continue;
      if (Math.abs(from - to) > 2) across += 1;
      const whole = await replaceRichText(stored, change.markdown);
      if (JSON.stringify(whole) !== JSON.stringify(change)) {
        different.push({ whole, change });
      }
    }
    expect(across).toBeGreaterThan(50);
    expect(different.slice(0, 2)).toEqual([]);
  });
});
