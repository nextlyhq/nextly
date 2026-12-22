/**
 * The vision check passes only on an answer that names the tiny image's
 * colour: "red" as a whole word, whatever its case, punctuation or accents.
 * A refusal, another colour, or a word that only holds "red" is an answer
 * from a model that didn't see the image.
 */
import { describe, expect, it } from "vitest";

import { namesTinyImageColour } from "./image";

describe("an answer about the tiny image", () => {
  it("names its colour in each common form", () => {
    for (const answer of [
      "red",
      "Red.",
      "RED!",
      "The colour is red",
      "It's red.",
      "Rèd",
      "  red\n",
      "red-ish",
    ]) {
      expect(namesTinyImageColour(answer), answer).toBe(true);
    }
  });

  it("doesn't, as a refusal, another colour or a word holding red", () => {
    for (const answer of [
      "",
      "Blue.",
      "I can't see images.",
      '{"ok": true}',
      "bored",
      "reddish",
      "Fred",
    ]) {
      expect(namesTinyImageColour(answer), answer).toBe(false);
    }
  });
});
