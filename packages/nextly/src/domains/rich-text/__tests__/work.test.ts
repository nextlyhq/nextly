/**
 * How much work a change of a text may take: it grows with what the text holds, whatever that is.
 * Counted, and not timed, wherever what is counted can be seen from outside: how often a unit, an
 * address or a character is looked at. A text at the bound of a call is read by the clock besides,
 * with much room, for what can't be counted.
 */
import type { RichTextNode, RichTextValue } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { alignUnits } from "../../versions/diff/align-units";
import { alignWithin, AlignWork, readPairs } from "../align-within";
import { editRichText, replaceRichText } from "../change-rich-text";
import { codesOf, placesIn } from "../places-in";
import { partsOf } from "../words";

/** Random numbers that are the same on every run. */
function random(seed: number) {
  const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  return (count: number) => Math.floor(next() * count);
}

/** A list that counts how often one of its places is read. */
function counted<T>(items: ArrayLike<T>): {
  list: ArrayLike<T>;
  reads: number;
} {
  const count = {
    reads: 0,
    list: new Proxy(items, {
      get(target, key) {
        if (typeof key === "string" && /^\d+$/.test(key)) count.reads += 1;
        return Reflect.get(target, key) as unknown;
      },
    }),
  };
  return count;
}

describe("finding words", () => {
  it("finds each place, as looking at every one does", () => {
    const below = random(3);
    let found = 0;
    for (let i = 0; i < 3000; i += 1) {
      const letters = (length: number) =>
        Array.from({ length }, () => "ab"[below(2)]).join("");
      const text = letters(below(24));
      const find = letters(1 + below(5));
      const from = below(4);
      const places = [...text].flatMap((_, at) =>
        at >= from && text.startsWith(find, at) ? [at] : []
      );
      expect(placesIn(codesOf(text), codesOf(find), { from })).toEqual(places);
      expect(placesIn(text, find, { from, most: 1 })).toEqual(
        places.slice(0, 1)
      );
      found += places.length;
    }
    expect(found).toBeGreaterThan(1000);
  });

  it.each([
    ["one letter, half as long as the text", "a".repeat(4000)],
    ["another letter before them", `b${"a".repeat(3999)}`],
    ["another letter after them", `${"a".repeat(3999)}b`],
  ])("looks at each character a few times: %s", (_, find) => {
    const text = counted("a".repeat(8000).split(""));
    placesIn(text.list, find.split(""));
    expect(text.reads).toBeLessThanOrEqual(8000 * 3);
  });
});

describe("aligning", () => {
  const below = random(9);
  const units = (length: number, kinds: number) =>
    Array.from({ length }, () => `u${below(kinds)}`);

  it("is what comparing all with all says, where that is little", () => {
    for (let i = 0; i < 1000; i += 1) {
      const before = units(below(12), 6);
      const after = units(below(12), 6);
      const work = new AlignWork();
      // Where two alignments are as good, either will do.
      expect(readPairs(alignWithin(before, after, work)).same).toHaveLength(
        readPairs(alignUnits(before, after).pairs).same.length
      );
    }
  });

  it.each<[string, (length: number) => [string[], string[]]]>([
    ["nothing alike", n => [units(n, 9), units(n, 9).map(unit => `${unit}!`)]],
    ["a few units again and again", n => [units(n, 3), units(n, 3)]],
    [
      "every unit once, in another order",
      n => {
        const all = Array.from({ length: n }, (_, i) => `u${i}`);
        return [all, [...all].reverse()];
      },
    ],
  ])("has a bound, and leaves no unit out: %s", (_, make) => {
    const [before, after] = make(20_000);
    const work = new AlignWork();
    const pairs = alignWithin(before, after, work);
    expect(work.spent).toBeLessThanOrEqual(AlignWork.MOST);
    const from = pairs.flatMap(pair =>
      pair.status === "added" ? [] : [pair.fromIndex]
    );
    const to = pairs.flatMap(pair =>
      pair.status === "removed" ? [] : [pair.toIndex]
    );
    expect(from).toEqual(before.map((_unit, i) => i));
    expect(to).toEqual(after.map((_unit, i) => i));
    for (const same of readPairs(pairs).same) {
      expect(before[same.from]).toBe(after[same.to]);
    }
  });

  it("still finds what stayed in a long list that changed in many places", () => {
    const before = Array.from({ length: 20_000 }, (_, i) => `u${i}`);
    const after = before.flatMap((unit, i) =>
      i % 100 === 50 ? ["new"] : i % 1000 === 7 ? [unit, "more"] : [unit]
    );
    const { same } = readPairs(alignWithin(before, after, new AlignWork()));
    expect(same).toHaveLength(20_000 - 200);
  });
});

describe("dividing a text", () => {
  it("leaves nothing of it out", () => {
    const signs = [..."ab 1_.你好ส\u0301\u200D\uFE0F👍🏽🇵🇰\ud83d\n|"];
    const below = random(4);
    for (let i = 0; i < 2000; i += 1) {
      const text = Array.from(
        { length: below(12) },
        () => signs[below(signs.length)]
      ).join("");
      expect(partsOf(text).join("")).toBe(text);
    }
  });
});

const paragraph = (children: unknown[]) => ({
  type: "paragraph",
  version: 1,
  format: "",
  children,
});
const text = (words: string, style = "") => ({
  type: "text",
  version: 1,
  text: words,
  format: 0,
  style,
});
const document = (...children: unknown[]) =>
  ({
    root: { type: "root", version: 1, children },
  }) as unknown as RichTextValue;

describe("many of one kind in one line", () => {
  /** Nodes whose `field` is counted when it is read. */
  function watched(
    count: number,
    make: (i: number) => Record<string, unknown>,
    field: string
  ) {
    const reads = { count: 0 };
    const nodes = Array.from({ length: count }, (_, i) => {
      const { [field]: value, ...rest } = make(i);
      return Object.defineProperty(rest, field, {
        enumerable: true,
        get: () => {
          reads.count += 1;
          return value;
        },
      }) as unknown as RichTextNode;
    });
    return { nodes, reads };
  }

  it.each([
    [
      "images",
      "src",
      (i: number) => ({
        type: "image",
        src: `/${i}.png`,
        altText: "a",
        width: 5,
      }),
      (i: number) => `![b](/${i}.png)`,
    ],
    [
      "links",
      "url",
      (i: number) => ({
        type: "link",
        url: `/${i}`,
        target: "_blank",
        children: [text(`a${i}`)],
      }),
      (i: number) => `[b${i}](/${i})`,
    ],
  ])(
    "each of its %s is looked at a few times",
    async (_, field, make, write) => {
      const readsOf = async (count: number): Promise<number> => {
        const { nodes, reads } = watched(count, make, field);
        // As many as one paragraph may have, from the end of the stored ones.
        const now = Array.from({ length: 100 }, (_unit, i) =>
          write(count - 1 - i)
        ).join(" ");
        const change = await replaceRichText(document(paragraph(nodes)), now);
        expect(change.ok ? [] : change.problems).toEqual([]);
        return reads.count / count;
      };
      const few = await readsOf(100);
      expect(await readsOf(5000)).toBeLessThan(few * 1.5);
    }
  );
});

describe("a text at the bound of a call", () => {
  const red = "color: red";
  const long = 199_000;
  const signs = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) =>
      String.fromCodePoint(from + (i % 5000))
    ).join("");

  it.each<[string, RichTextValue, () => string]>([
    [
      "all of its characters words, and others now",
      document(paragraph([text(signs(0x4e00, long), red)])),
      () => signs(0x6e00, long),
    ],
    [
      "many paragraphs, each written anew",
      document(
        ...Array.from({ length: 40 }, () =>
          paragraph([text(signs(0x4e00, 4900), red)])
        )
      ),
      () => Array.from({ length: 40 }, () => signs(0x6e00, 4900)).join("\n\n"),
    ],
    [
      "one word again and again, in a list now",
      document(paragraph([text("a ".repeat(90_000), red)])),
      () => `- ${"a ".repeat(90_000)}b`,
    ],
    [
      "tags that never end",
      document(paragraph([text("x"), text("<a".repeat(40_000), red)])),
      () => `- x${"\\<a".repeat(40_000)}`,
    ],
  ])(
    "is changed in a few seconds: %s",
    async (_, stored, markdown) => {
      const now = markdown();
      const start = performance.now();
      const change = await replaceRichText(stored, now);
      expect(change.ok).toBe(true);
      expect(performance.now() - start).toBeLessThan(15_000);
    },
    60_000
  );

  it.each([
    ["one letter", "a".repeat(100_000)],
    ["another before it", `b${"a".repeat(99_000)}`],
  ])(
    "is searched in a few seconds: %s",
    async (_, find) => {
      const stored = document(paragraph([text("a".repeat(long))]));
      const start = performance.now();
      const change = await editRichText(stored, [{ find, replace: "x" }]);
      expect(change.ok).toBe(false);
      expect(performance.now() - start).toBeLessThan(5_000);
    },
    60_000
  );
});
