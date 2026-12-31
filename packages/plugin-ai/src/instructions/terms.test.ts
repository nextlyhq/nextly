/**
 * Which protected terms a run's content uses: a term is found as a whole
 * word or phrase in any case, in any string value at any depth, and nowhere
 * else; a term in a script written without spaces is found inside a word.
 */
import { describe, expect, it } from "vitest";

import { termsFoundIn, textsOf } from "./terms";

describe("the protected terms a run's content uses", () => {
  it("finds a term as a whole word or phrase, in any case, and keeps the owner's order and spelling", () => {
    const content = {
      title: "Back on the menu: harbor roast's richer cousin",
      body: "Ask for the NIGHT SHIFT.",
    };

    expect(
      termsFoundIn(["Night Shift", "Harbor Roast", "Roast"], content)
    ).toEqual(["Night Shift", "Harbor Roast", "Roast"]);
  });

  it("doesn't find a term inside a longer word", () => {
    expect(
      termsFoundIn(["Harbor Roast", "Shift"], {
        title: "Harbor Roasting notes, and shifts",
      })
    ).toEqual([]);
  });

  it("looks in every string value at any depth, and never in an object's keys", () => {
    const content = {
      "Driftwood Blend": "a key, not a value",
      blocks: [{ children: [{ text: "Our Night Shift crew" }] }],
      count: 3,
    };

    expect(textsOf(content)).toEqual([
      "a key, not a value",
      "Our Night Shift crew",
    ]);
    expect(termsFoundIn(["Driftwood Blend", "Night Shift"], content)).toEqual([
      "Night Shift",
    ]);
  });

  it("looks in a string however deeply it is nested, in reading order", () => {
    let deep: unknown = "the Night Shift crew";
    for (let level = 0; level < 500; level += 1) {
      deep = level % 2 === 0 ? { inner: deep } : [deep];
    }
    const content = { first: "Harbor Roast", deep, last: "Autumn Loop" };

    expect(textsOf(content)).toEqual([
      "Harbor Roast",
      "the Night Shift crew",
      "Autumn Loop",
    ]);
    expect(termsFoundIn(["Night Shift"], content)).toEqual(["Night Shift"]);
  });

  it("never runs a match from one value into the next", () => {
    expect(termsFoundIn(["Harbor Roast"], { a: "Harbor", b: "Roast" })).toEqual(
      []
    );
  });

  it("finds a term that starts or ends with a symbol, and one in a script without spaces", () => {
    expect(
      termsFoundIn(["C++", "Node.js", "珈琲"], {
        body: "Written in C++, served by Node.js, 自家焙煎珈琲店。",
      })
    ).toEqual(["C++", "Node.js", "珈琲"]);
  });

  it("finds a term whatever Unicode form either side is written in", () => {
    const composed = "Caf\u00e9 Noir";
    const decomposed = "Cafe\u0301 Noir";

    expect(termsFoundIn([composed], { title: decomposed })).toEqual([composed]);
    expect(termsFoundIn([decomposed], { title: composed })).toEqual([
      decomposed,
    ]);
  });

  it("reads a term's characters literally, never as a pattern", () => {
    expect(termsFoundIn(["a.c", "(x)"], { title: "abc and (x)" })).toEqual([
      "(x)",
    ]);
  });
});
