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
] as unknown as FieldConfig[];
const blurb = [
  { type: "text", name: "kind", required: true },
  { type: "text", name: "tone", defaultValue: "plain" },
];
const fieldsOf = (slug: string) => (slug === "blurb" ? blurb : undefined);
const UNTOUCHED = { kind: "", tone: "plain" };

const drop = (
  document: Record<string, unknown>,
  replaces: Record<string, unknown> = {},
  live?: Record<string, unknown>
) =>
  withoutUntouchedNewInstances(document, {
    fields,
    replaces,
    live: live ? () => Promise.resolve(live) : undefined,
    fieldsOf,
  });

describe("withoutUntouchedNewInstances", () => {
  it("leaves out a new instance nobody filled in, as the change found the field", async () => {
    expect(await drop({ title: "t", hero: UNTOUCHED })).toEqual({ title: "t" });
    expect(await drop({ hero: UNTOUCHED }, { hero: null })).toEqual({
      hero: null,
    });
  });

  it("keeps an instance the change replaces or live already holds", async () => {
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

  it("gives the same document back where nothing is left out", async () => {
    const document = { title: "t" };
    expect(await drop(document)).toBe(document);
  });
});
