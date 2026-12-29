/**
 * How a description is kept to its size: whole where it fits; else one kind of thing after another
 * is left out, each said, the most helpful last, and every field stays named whatever its size, so
 * that one can be asked for by its path.
 */
import { describe, expect, it } from "vitest";

import { DESCRIPTION_SIZE, withinSize } from "../describe";
import { SHORTENINGS, type DescribeOutput } from "../input";

/** A description of `count` fields, each with everything a field can say. */
function descriptionOf(count: number): DescribeOutput {
  return {
    kind: "collection",
    slug: "wide",
    publishes: true,
    keepsDrafts: true,
    languages: ["en"],
    system: ["id"],
    fields: Array.from({ length: count }, (_, at) => ({
      name: `field${at}`,
      type: "select",
      label: `Field ${at}`,
      help: "What it is for. ".repeat(10),
      required: true as const,
      filter: true as const,
      sort: true as const,
      choices: Array.from({ length: 25 }, (_each, of) => ({
        value: `value-${of}`,
        label: `Value ${of}`,
      })),
      holds: ["one", "two"],
    })),
    note: "Something may be missing.",
  };
}

const length = (value: unknown) => JSON.stringify(value).length;

describe("the size of a description", () => {
  it("leaves one that fits as it is", () => {
    const small = descriptionOf(2);
    expect(withinSize(small)).toBe(small);
  });

  it("leaves out one kind of thing after another, said in their order, until it fits", () => {
    const whole = descriptionOf(40);
    const steps = new Set<number>();
    for (let size = length(whole); size > 2_000; size -= 500) {
      const { shortened = [], fields } = withinSize(whole, size);
      steps.add(shortened.length);
      expect(shortened).toEqual(SHORTENINGS.slice(0, shortened.length));
      expect(fields.map(field => field.name)).toEqual(
        whole.fields.map(field => field.name)
      );
    }
    // Each step was the last one needed for some size.
    expect([...steps].sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("says how many choices are not shown, however often some were left out", () => {
    const [some] = withinSize(descriptionOf(1), 900).fields;
    expect(some?.choices).toHaveLength(20);
    expect(some?.moreChoices).toBe(5);
    const [none] = withinSize(descriptionOf(1), 330).fields;
    expect(none).not.toHaveProperty("choices");
    expect(none?.moreChoices).toBe(25);
  });

  it("keeps every name of a schema wider than any size allows", () => {
    const { fields, shortened } = withinSize(descriptionOf(1_000));
    expect(fields).toHaveLength(1_000);
    expect(fields[999]).toEqual({ name: "field999", type: "select" });
    expect(shortened).toEqual([...SHORTENINGS]);
    // Past the size it is kept to, and still well under what one answer may hold.
    expect(length(fields)).toBeLessThan(2 * DESCRIPTION_SIZE);
  });
});
