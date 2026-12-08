/**
 * The fingerprint a bound run is checked against. What separates a correct
 * one from a plausible broken one: it must change whenever the target or the
 * input does (one over the input alone lets an edited entry through), and it
 * must NOT change when nothing did (one that took in a time or the plan's ID
 * would refuse every bound run). Key order is not a change, a Date is not the
 * text of its time, and a value with no stable written form is refused rather
 * than dropped, since a dropped value is one whose change would go unseen.
 */
import { describe, expect, it } from "vitest";

import { fingerprintOf, type FingerprintParts } from "../run/fingerprint";

const PARTS: FingerprintParts = {
  operationId: "posts.publish",
  version: 1,
  input: { id: "128" },
  target: { status: "draft", title: "Spring menu", updatedAt: "2026-12-01" },
  steps: ['Publish "Spring menu"'],
  triggers: [{ kind: "webhook", count: 1 }],
};

describe("the fingerprint", () => {
  it("is sha256 hex", () => {
    expect(fingerprintOf(PARTS)).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("is the same for the same parts, whatever the order of their keys", () => {
    const reordered: FingerprintParts = {
      target: {
        updatedAt: "2026-12-01",
        title: "Spring menu",
        status: "draft",
      },
      input: { id: "128" },
      triggers: [{ count: 1, kind: "webhook" }],
      steps: ['Publish "Spring menu"'],
      version: 1,
      operationId: "posts.publish",
    };
    expect(fingerprintOf(reordered)).toBe(fingerprintOf(PARTS));
  });

  it("is the same for nested objects whose keys come in another order", () => {
    const a = { ...PARTS, target: { entry: { a: 1, b: [1, { c: 2, d: 3 }] } } };
    const b = { ...PARTS, target: { entry: { b: [1, { d: 3, c: 2 }], a: 1 } } };
    expect(fingerprintOf(a)).toBe(fingerprintOf(b));
  });

  const LISTED: FingerprintParts = { ...PARTS, target: { ids: ["1", "2"] } };

  it.each([
    [
      "the target's value",
      PARTS,
      { target: { ...PARTS.target, title: "Summer" } },
    ],
    [
      "a key the target gains",
      PARTS,
      { target: { ...PARTS.target, extra: null } },
    ],
    ["the input", PARTS, { input: { id: "129" } }],
    ["the operation", PARTS, { operationId: "posts.unpublish" }],
    ["the version", PARTS, { version: 2 }],
    [
      "what it sets off",
      PARTS,
      { triggers: [{ kind: "webhook", count: 5000 }] },
    ],
    [
      "a step",
      PARTS,
      { steps: ['Publish "Spring menu" and email 5000 people'] },
    ],
    ["an array's order", LISTED, { target: { ids: ["2", "1"] } }],
  ] satisfies [string, FingerprintParts, Partial<FingerprintParts>][])(
    "changes with %s",
    (_what, base, change) => {
      expect(fingerprintOf({ ...base, ...change })).not.toBe(
        fingerprintOf(base)
      );
    }
  );

  it("tells a Date from the text of its time, and a bigint from its number", () => {
    const when = new Date("2026-12-01T10:00:00.000Z");
    expect(fingerprintOf({ ...PARTS, target: { at: when } })).not.toBe(
      fingerprintOf({ ...PARTS, target: { at: when.toISOString() } })
    );
    expect(fingerprintOf({ ...PARTS, target: { n: 5n } })).not.toBe(
      fingerprintOf({ ...PARTS, target: { n: 5 } })
    );
    expect(fingerprintOf({ ...PARTS, target: { n: 5n } })).not.toBe(
      fingerprintOf({ ...PARTS, target: { n: "5" } })
    );
  });

  it("reads a Date by its time, a bigint by its value and bytes by their content", () => {
    const at = (iso: string) => ({ ...PARTS, target: { at: new Date(iso) } });
    expect(fingerprintOf(at("2026-12-01T10:00:00.000Z"))).toBe(
      fingerprintOf(at("2026-12-01T10:00:00.000Z"))
    );
    expect(fingerprintOf(at("2026-12-01T10:00:00.000Z"))).not.toBe(
      fingerprintOf(at("2026-12-01T10:00:00.001Z"))
    );
    expect(fingerprintOf({ ...PARTS, target: { n: 2n ** 70n } })).not.toBe(
      fingerprintOf({ ...PARTS, target: { n: 2n ** 70n + 1n } })
    );
    const bytes = (...values: number[]) => ({
      ...PARTS,
      target: { hash: Uint8Array.from(values) },
    });
    expect(fingerprintOf(bytes(1, 2))).toBe(fingerprintOf(bytes(1, 2)));
    expect(fingerprintOf(bytes(1, 2))).not.toBe(fingerprintOf(bytes(1, 3)));
  });

  it("tells true from false and from the numbers a database may store them as, and reads -0 as 0", () => {
    const of = (value: unknown) =>
      fingerprintOf({ ...PARTS, target: { value } });
    const answers = [of(true), of(false), of(1), of(0), of("true")];
    expect(new Set(answers).size).toBe(answers.length);
    expect(of(-0)).toBe(of(0));
  });

  it("leaves out a key whose value is undefined, as a stored row would", () => {
    expect(
      fingerprintOf({ ...PARTS, target: { ...PARTS.target, gone: undefined } })
    ).toBe(fingerprintOf(PARTS));
  });

  it("tells null from a missing key", () => {
    expect(
      fingerprintOf({ ...PARTS, target: { ...PARTS.target, gone: null } })
    ).not.toBe(fingerprintOf(PARTS));
  });

  it.each([
    ["a function", () => undefined],
    ["a symbol", Symbol("x")],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["an invalid Date", new Date("not a date")],
    ["a Map", new Map([["a", 1]])],
  ])("refuses %s rather than dropping it", (_what, value) => {
    expect(() => fingerprintOf({ ...PARTS, target: { value } })).toThrowError(
      /fingerprint/
    );
  });

  it("refuses a target that holds itself", () => {
    const target: Record<string, unknown> = { a: 1 };
    target.self = target;
    expect(() => fingerprintOf({ ...PARTS, target })).toThrowError(
      /fingerprint/
    );
  });
});
