/**
 * The target line's environment: each environment named in capitals, `HELD`
 * after it while the site is held, in its own colour with colour on (local
 * blue, staging amber, production red, `HELD` red) and in the same words with
 * colour off. What isn't known is left out.
 *
 * What separates a correct line from a plausible broken one: one colour for
 * every environment (each case names its own code and refuses the others'),
 * colour that carries the meaning alone (the words are checked with colour
 * off, and with colour on once the codes are taken out), `HELD` dropped or
 * placed before the environment, and an environment word made up for a site
 * that said none.
 */
import { describe, expect, it } from "vitest";

import type { SiteEnvironment } from "../../../domains/environments/environments";
import { environmentMark, targetLine } from "../environment-mark";

/** The terminal's colour codes picocolors writes, by name. */
const CODE = { blue: "\u001b[34m", yellow: "\u001b[33m", red: "\u001b[31m" };

/** `text` with every colour and style code taken out. */
function words(text: string): string {
  return text.replace(/\u001b\[\d+m/g, "");
}

const CASES: ReadonlyArray<{
  environment: SiteEnvironment;
  word: string;
  colour: keyof typeof CODE;
}> = [
  { environment: "local", word: "LOCAL", colour: "blue" },
  { environment: "staging", word: "STAGING", colour: "yellow" },
  { environment: "production", word: "PRODUCTION", colour: "red" },
];

const REST = "staging.harborcafe.com · as Sara Malik";

describe("the target line's environment", () => {
  for (const { environment, word, colour } of CASES) {
    describe(environment, () => {
      it("is named in words with colour off", () => {
        const line = targetLine(
          REST,
          { environment, held: false },
          { color: false, unknown: "LIVE" }
        );
        expect(line).toBe(`● ${word} ${REST}`);
        expect(line).not.toMatch(/\u001b/);
      });

      it("is named in words, HELD after it, with colour off while held", () => {
        expect(
          targetLine(
            REST,
            { environment, held: true },
            { color: false, unknown: "LIVE" }
          )
        ).toBe(`● ${word} HELD ${REST}`);
      });

      it(`is ${colour} with colour on, the same words under the colour`, () => {
        const line = targetLine(
          REST,
          { environment, held: false },
          { color: true, unknown: "LIVE" }
        );
        expect(words(line)).toBe(`● ${word} ${REST}`);
        const mark = environmentMark({ environment, held: false }, true);
        expect(mark).toContain(`${CODE[colour]}${word}`);
        // The dot takes the environment's colour too.
        expect(line.startsWith(`${CODE[colour]}●`)).toBe(true);
        for (const other of Object.keys(CODE) as (keyof typeof CODE)[]) {
          if (other !== colour) expect(line).not.toContain(CODE[other]);
        }
        // The site's own text is never coloured.
        expect(line.endsWith(` ${REST}`)).toBe(true);
      });

      it("adds HELD in red after the environment with colour on while held", () => {
        const line = targetLine(
          REST,
          { environment, held: true },
          { color: true, unknown: "LIVE" }
        );
        expect(words(line)).toBe(`● ${word} HELD ${REST}`);
        expect(line).toContain(`${CODE.red}HELD`);
        expect(line.indexOf(word)).toBeLessThan(line.indexOf("HELD"));
      });
    });
  }

  it("names no environment a site did not say, standing `unknown` in its place", () => {
    for (const color of [false, true]) {
      const line = targetLine(
        REST,
        { environment: null, held: null },
        { color, unknown: "LIVE" }
      );
      expect(words(line)).toBe(`● LIVE ${REST}`);
      expect(line).not.toMatch(/LOCAL|STAGING|PRODUCTION|HELD/);
    }
  });

  it("says HELD for a held site that did not say its environment", () => {
    expect(
      targetLine(
        REST,
        { environment: null, held: true },
        { color: false, unknown: "LIVE" }
      )
    ).toBe(`● HELD ${REST}`);
  });

  it("is empty where nothing is known", () => {
    expect(environmentMark({ environment: null, held: null }, true)).toBe("");
    expect(environmentMark({ environment: null, held: false }, false)).toBe("");
  });
});
