/**
 * A held change's new field-group instances nobody filled in, left out of it: only an instance
 * holding nothing, only where live holds none (and, held before, nobody else's text may sit on it),
 * and only where the instance write, asked as for a new instance, leaves it absent.
 */
import { describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../collections/fields/types";
import { writeFieldGroupType } from "../storage/field-group-type-key";
import {
  leaveOutAbsentNested,
  withoutUntouchedNewInstances,
} from "../untouched-new-instances";

const fields = [
  { type: "text", name: "title" },
  { type: "fieldGroup", name: "hero", component: "blurb" },
  { type: "fieldGroup", name: "must", component: "blurb", required: true },
  { type: "fieldGroup", name: "lead", components: ["blurb"] },
] as unknown as FieldConfig[];
const blurb = [
  { type: "text", name: "kind", required: true },
  { type: "text", name: "tone", defaultValue: "plain" },
];
const fieldsOf = (slug: string) => (slug === "blurb" ? blurb : undefined);
const UNTOUCHED = { kind: "", tone: "plain" };

/** The step, with the instance write's answer standing in: it leaves `absent` absent. */
function drop(
  document: Record<string, unknown>,
  options: {
    replaces?: Record<string, unknown>;
    live?: Record<string, unknown>;
    othersHold?: boolean;
    absent?: readonly string[];
    asked?: Record<string, unknown>[];
  } = {}
) {
  return withoutUntouchedNewInstances(document, {
    fields,
    replaces: options.replaces ?? {},
    live: options.live ? () => Promise.resolve(options.live!) : undefined,
    othersMayHoldText: () => Promise.resolve(options.othersHold ?? false),
    fieldsOf,
    judgeAbsent: candidates => {
      options.asked?.push(candidates);
      return Promise.resolve(
        new Set(
          Object.keys(candidates).filter(name =>
            (options.absent ?? ["hero", "lead"]).includes(name)
          )
        )
      );
    },
  });
}

describe("withoutUntouchedNewInstances", () => {
  it("leaves out a new instance the write leaves absent, as the change found the field", async () => {
    expect(await drop({ title: "t", hero: UNTOUCHED })).toEqual({ title: "t" });
    expect(
      await drop({ hero: UNTOUCHED }, { replaces: { hero: null } })
    ).toEqual({ hero: null });
  });

  it("keeps one the write does not leave absent: its defaults satisfy it, or another rule refuses", async () => {
    expect(await drop({ hero: UNTOUCHED }, { absent: [] })).toEqual({
      hero: UNTOUCHED,
    });
  });

  it("asks the write about each candidate as a new instance, without a held id", async () => {
    const asked: Record<string, unknown>[] = [];
    const held = { id: "a", ...UNTOUCHED, kind: "Art" };
    await drop(
      { hero: { id: "a", ...UNTOUCHED } },
      { replaces: { hero: held }, live: { hero: null }, asked }
    );
    expect(asked).toEqual([{ hero: UNTOUCHED }]);
  });

  it("keeps a new instance a caller sends with an id, without asking the write", async () => {
    const asked: Record<string, unknown>[] = [];
    const named = { id: "a", ...UNTOUCHED };
    expect(await drop({ hero: named }, { asked })).toEqual({ hero: named });
    expect(asked).toEqual([]);
  });

  it("keeps an instance live holds, or the change replaces where that is live", async () => {
    const held = { id: "a", ...UNTOUCHED };
    const asked: Record<string, unknown>[] = [];
    // No live given: what the change replaces is the live document.
    expect(
      await drop({ hero: UNTOUCHED }, { replaces: { hero: held }, asked })
    ).toEqual({ hero: UNTOUCHED });
    expect(
      await drop(
        { hero: UNTOUCHED },
        { replaces: { hero: null }, live: { hero: [held] }, asked }
      )
    ).toEqual({ hero: UNTOUCHED });
    // Neither is a candidate, so the write is not asked.
    expect(asked).toEqual([]);
  });

  it("sets an instance held but not live, emptied again, back to live", async () => {
    const held = { id: "a", ...UNTOUCHED, kind: "Art" };
    const emptied = { id: "a", ...UNTOUCHED };
    expect(
      await drop(
        { hero: emptied },
        { replaces: { hero: held }, live: { hero: null } }
      )
    ).toEqual({ hero: null });
    expect(
      await drop({ hero: emptied }, { replaces: { hero: held }, live: {} })
    ).toEqual({});
  });

  it("keeps an instance held but not live where another language may hold text on it", async () => {
    const held = { id: "a", ...UNTOUCHED, kind: "Art" };
    const emptied = { id: "a", ...UNTOUCHED };
    expect(
      await drop(
        { hero: emptied },
        { replaces: { hero: held }, live: { hero: null }, othersHold: true }
      )
    ).toEqual({ hero: emptied });
  });

  it("keeps an instance holding a value, and one its field requires, without asking the write", async () => {
    const asked: Record<string, unknown>[] = [];
    const filled = { ...UNTOUCHED, kind: "k" };
    expect(await drop({ hero: filled }, { asked })).toEqual({ hero: filled });
    expect(
      await drop({ must: UNTOUCHED }, { asked, absent: ["must"] })
    ).toEqual({ must: UNTOUCHED });
    expect(asked).toEqual([]);
  });

  it("reads the field group a field offering several names", async () => {
    const named: Record<string, unknown> = { ...UNTOUCHED };
    writeFieldGroupType(named, "blurb");
    expect(await drop({ title: "t", lead: named })).toEqual({ title: "t" });
  });

  it("gives the same document back where nothing is left out", async () => {
    const document = { title: "t" };
    expect(await drop(document)).toBe(document);
  });
});

describe("leaveOutAbsentNested", () => {
  it("leaves out a field group placed in a field's one instance, in either shape, copying the field", () => {
    const card = { title: "T", badge: { label: "" } };
    const document: Record<string, unknown> = { card, lone: [{ seal: {} }] };
    leaveOutAbsentNested(document, new Set(["card.badge", "lone.seal", "top"]));
    expect(document).toEqual({ card: { title: "T" }, lone: [{}] });
    // The instance another document may share is left as it was.
    expect(card).toEqual({ title: "T", badge: { label: "" } });
  });

  it("leaves out a field group placed in one instance of a list, by its place, and no other", () => {
    const cards = [
      { title: "A", badge: { label: "" } },
      { title: "B", badge: { label: "Kept" } },
    ];
    const document: Record<string, unknown> = {
      cards,
      one: [{ badge: { label: "" } }],
    };
    leaveOutAbsentNested(
      document,
      new Set([
        "cards.0.badge",
        "cards.7.badge",
        "cards.x.badge",
        "one.0.badge",
      ])
    );
    expect(document).toEqual({
      cards: [{ title: "A" }, { title: "B", badge: { label: "Kept" } }],
      // A list of one, named by its place, is a list all the same.
      one: [{}],
    });
    expect(cards[0]).toEqual({ title: "A", badge: { label: "" } });
  });
});
