/**
 * A form field's identity: the name its answers are sent under is written
 * into the field once, so it never changes when the field's label is
 * renamed, translated or moved, and a form stored before names were written
 * keeps sending under the names it sends today.
 *
 * Names are compared through `formFields`, the one reading the block draws
 * and the receiver checks a post with, so what is asserted is the name an
 * answer is sent under, not only what the stored record holds.
 */
import { migrateDocument, type BlockNode } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { migrationSourceFor, type BlockResolver } from "../resolver";

import { form } from "./form";
import { formFields, withSentNames, type FormFieldSpec } from "./form-fields";

/** The names a form's answers are sent under. */
function sentNames(fields: unknown): string[] {
  return formFields({ fields }).map(field => field.name);
}

/** `fields` once their names are written, as a list of records. */
function written(fields: readonly FormFieldSpec[]): FormFieldSpec[] {
  return withSentNames(fields) as FormFieldSpec[];
}

describe("a field's sent name, once written", () => {
  it("stays the same when its label is renamed", () => {
    const [email] = written([{ label: "Email", type: "email" }]);
    expect(sentNames([{ ...email, label: "Work email" }])).toEqual(["email"]);
  });

  it("stays the same when its label is translated", () => {
    const [email] = written([{ label: "Email", type: "email" }]);
    // Urdu for "Email": no Latin letter, so a name made from it is `field`.
    expect(sentNames([{ ...email, label: "ای میل" }])).toEqual(["email"]);
  });

  it("moves with its field above another field of the same label", () => {
    const [first, second] = written([{ label: "Email" }, { label: "Email" }]);
    expect(sentNames([first, second])).toEqual(["email", "email-2"]);
    expect(sentNames([second, first])).toEqual(["email-2", "email"]);
  });
});

describe("a form stored before names were written", () => {
  const stored: unknown[] = [
    { label: "Your email" },
    { label: "Your email" },
    // A name the receiver keeps for itself is sent as one made from the label.
    { label: "Café & menu", name: "_hp" },
    { label: "Name", name: "  kept  " },
    { label: "" },
    // A member that is no field keeps its place, unwritten.
    "not a field",
  ];

  it("keeps sending under the names it sends today, now written down", () => {
    const today = sentNames(stored);
    const next = withSentNames(stored) as unknown[];
    expect(sentNames(next)).toEqual(today);
    expect(
      next.slice(0, 5).map(field => (field as FormFieldSpec).name)
    ).toEqual(today.slice(0, 5));
    expect(next[5]).toBe("not a field");
  });

  it("keeps a long name made unique by its number when it is read again", () => {
    // Two fields of one label whose name is 63 letters: the second is sent
    // as that name and "-2", 65 characters, past the longest name kept.
    const label = "a".repeat(63);
    const legacy = [{ label }, { label }];
    const today = sentNames(legacy);
    expect(today[1]).toBe(`${label}-2`);
    expect(sentNames(withSentNames(legacy))).toEqual(today);
  });

  it("is left as it is where every name is already written", () => {
    const named = [{ label: "Email", name: "email" }];
    expect(withSentNames(named)).toBe(named);
  });

  it("is upgraded to names written in the field, as every reader upgrades it", () => {
    const resolver: BlockResolver = {
      get: name => (name === form.name ? (form as never) : undefined),
    } as BlockResolver;
    const node = {
      id: "f",
      type: form.name,
      version: 2,
      props: { fields: stored.slice(0, 5), submitText: "Send" },
    } as BlockNode;
    const { doc } = migrateDocument(
      { formatVersion: 1, kind: "page", nodes: [node] },
      migrationSourceFor(resolver)
    );
    const [upgraded] = doc.nodes;
    expect(upgraded?.version).toBe(form.version);
    const fields = upgraded?.props.fields as FormFieldSpec[];
    expect(fields.map(field => field.name)).toEqual(
      sentNames(stored.slice(0, 5))
    );
  });
});

describe("a new Form", () => {
  it("starts with its fields' names written", () => {
    const fields = form.defaultProps?.fields as FormFieldSpec[];
    expect(fields.map(field => field.name)).toEqual([
      "name",
      "email",
      "message",
    ]);
  });
});
