/**
 * A held change's new field-group instances nobody filled in, left out of it: only where the field
 * holds no instance in what the change replaces nor live, and only an instance holding nothing.
 */
import { describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../collections/fields/types";
import { writeFieldGroupType } from "../storage/field-group-type-key";
import { withoutUntouchedNewInstances } from "../untouched-new-instances";

const fields = [
  { type: "text", name: "title" },
  { type: "fieldGroup", name: "hero", component: "blurb" },
  { type: "fieldGroup", name: "must", component: "blurb", required: true },
  { type: "fieldGroup", name: "lead", components: ["blurb"] },
  { type: "fieldGroup", name: "plain", component: "settled" },
  { type: "fieldGroup", name: "tagged", component: "tagged" },
] as unknown as FieldConfig[];
const blurb = [
  { type: "text", name: "kind", required: true },
  { type: "text", name: "tone", defaultValue: "plain" },
];
// Its required field filled by its own default: nothing refuses it, so it is created.
const settled = [
  { type: "text", name: "kind", required: true, defaultValue: "set" },
];
// A list with a minimum: an empty one is refused by more than `required`.
const tagged = [
  { type: "text", name: "kind", required: true },
  { type: "chips", name: "tags", minChips: 1 },
];
const fieldsOf = (slug: string) =>
  ({ blurb, settled, tagged })[slug] as typeof blurb | undefined;
const UNTOUCHED = { kind: "", tone: "plain" };

const drop = (
  document: Record<string, unknown>,
  replaces: Record<string, unknown> = {},
  live?: Record<string, unknown>,
  othersHold = false
) =>
  withoutUntouchedNewInstances(document, {
    fields,
    replaces,
    live: live ? () => Promise.resolve(live) : undefined,
    othersMayHoldText: () => Promise.resolve(othersHold),
    fieldsOf,
  });

describe("withoutUntouchedNewInstances", () => {
  it("leaves out a new instance nobody filled in, as the change found the field", async () => {
    expect(await drop({ title: "t", hero: UNTOUCHED })).toEqual({ title: "t" });
    expect(await drop({ hero: UNTOUCHED }, { hero: null })).toEqual({
      hero: null,
    });
  });

  it("keeps an instance live holds, or the change replaces where that is live", async () => {
    const held = { id: "a", ...UNTOUCHED };
    expect(await drop({ hero: UNTOUCHED }, { hero: held })).toEqual({
      hero: UNTOUCHED,
    });
    expect(
      await drop({ hero: UNTOUCHED }, { hero: null }, { hero: [held] })
    ).toEqual({
      hero: UNTOUCHED,
    });
  });

  it("sets an instance held but not live, emptied again, back to live", async () => {
    const held = { id: "a", ...UNTOUCHED, kind: "Art" };
    const emptied = { id: "a", ...UNTOUCHED };
    expect(
      await drop({ hero: emptied }, { hero: held }, { hero: null })
    ).toEqual({ hero: null });
    expect(await drop({ hero: emptied }, { hero: held }, {})).toEqual({});
  });

  it("keeps an instance held but not live where another language may hold text on it", async () => {
    const held = { id: "a", ...UNTOUCHED, kind: "Art" };
    const emptied = { id: "a", ...UNTOUCHED };
    expect(
      await drop({ hero: emptied }, { hero: held }, { hero: null }, true)
    ).toEqual({ hero: emptied });
  });

  it("keeps an instance holding a value, and one its field requires", async () => {
    const filled = { ...UNTOUCHED, kind: "k" };
    expect(await drop({ hero: filled })).toEqual({ hero: filled });
    expect(await drop({ must: UNTOUCHED })).toEqual({ must: UNTOUCHED });
  });

  it("reads the field group a field offering several names", async () => {
    const named: Record<string, unknown> = { ...UNTOUCHED };
    writeFieldGroupType(named, "blurb");
    expect(await drop({ title: "t", lead: named })).toEqual({ title: "t" });
  });

  it("keeps one its defaults satisfy, and one another rule refuses", async () => {
    expect(await drop({ plain: { kind: "set" } })).toEqual({
      plain: { kind: "set" },
    });
    expect(await drop({ tagged: { kind: "", tags: [] } })).toEqual({
      tagged: { kind: "", tags: [] },
    });
  });

  it("gives the same document back where nothing is left out", async () => {
    const document = { title: "t" };
    expect(await drop(document)).toBe(document);
  });
});
