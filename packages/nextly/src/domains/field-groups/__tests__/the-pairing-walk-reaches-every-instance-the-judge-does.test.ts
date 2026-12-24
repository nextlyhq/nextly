/**
 * The walk that tells each inline field-group instance against the stored document
 * (`instancesAgainstStored`) reaches every inline instance the walk that judges them
 * (`forEachFieldGroupInstance`) reaches, on a document holding every shape: a field of one field
 * group and one of several, by itself and in a list of one, a list of instances, in a named group,
 * in a repeater's rows, in a group with no name that keeps its fields on its own level, and inside
 * an inline instance at any depth. Saved unchanged, or with a change the rules allow, every one is the
 * stored instance at its place, so no ordinary save leaves an instance whose standing is unknown.
 *
 * The exceptions are a container given as JSON text, which the judging walk opens and the pairing
 * walk does not, and a shape the definitions do not place (a nameless container of another type):
 * none of their instances is known, and each is judged by its create rules and its update rules
 * both (`an-inline-instance-in-json-text-is-judged-by-both-rules.test.ts`). The same walk serves
 * entries and Singles.
 */
import { describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../collections/fields/types";
import { instancesAgainstStored } from "../../../shared/lib/denied-change";
import { shapeDefinitionsIn } from "../../versions/draft-save";
import { forEachFieldGroupInstance } from "../field-group-instances";

const gem = [
  { name: "words", type: "text" },
  { name: "one", type: "component", component: "leaf" },
  { name: "some", type: "component", components: ["leaf", "stone"] },
] as unknown as FieldConfig[];
const leaf = [{ name: "words", type: "text" }] as unknown as FieldConfig[];
const groups = new Map<string, readonly FieldConfig[]>([
  ["gem", gem],
  ["leaf", leaf],
  ["stone", leaf],
]);
const held = () => [
  { name: "lone", type: "component", component: "gem" },
  { name: "lead", type: "component", components: ["gem", "stone"] },
  { name: "many", type: "component", component: "gem", repeatable: true },
];
const fields = [
  // In tables of their own: judged by their own saves, not told here.
  { name: "own", type: "component", component: "gem" },
  { name: "box", type: "group", fields: held() },
  { name: "rows", type: "repeater", fields: held() },
  // A group with no name: its fields are on the level it sits on.
  { type: "group", fields: [{ name: "laid", type: "group", fields: held() }] },
  // A nameless container of another type, which the definitions do not place.
  {
    type: "collapsible",
    fields: [{ name: "odd", type: "group", fields: held() }],
  },
  { name: "texty", type: "group", fields: held() },
] as unknown as FieldConfig[];

let next = 0;
/** A gem instance holding a leaf by itself and another of several kinds in a list of one. */
const gemOf = (words: string, typed: boolean) => ({
  id: `g${String(next++)}`,
  ...(typed ? { _componentType: "gem" } : {}),
  words,
  one: { id: `l${String(next++)}`, words: `${words} one` },
  some: [
    {
      id: `l${String(next++)}`,
      _componentType: "leaf",
      words: `${words} some`,
    },
  ],
});
/** A container's value: one of one field group, one of several by itself, and a list. */
const container = (words: string) => ({
  lone: gemOf(`${words} lone`, false),
  lead: gemOf(`${words} lead`, true),
  many: [gemOf(`${words} many`, false), gemOf(`${words} many 2`, false)],
});
const document = (): Record<string, unknown> => ({
  own: gemOf("own", false),
  box: container("box"),
  rows: [
    { id: "r1", ...container("row") },
    // One of several in a list of one, as a read gives it.
    { id: "r2", ...container("row 2"), lead: [gemOf("row 2 lead", true)] },
  ],
  laid: container("laid"),
  odd: container("unplaced"),
  texty: JSON.stringify(container("in text")),
});

/** Every inline instance the judging walk reaches, by the words it holds. */
async function judged(doc: Record<string, unknown>) {
  const reached: Record<string, unknown>[] = [];
  await forEachFieldGroupInstance(
    doc,
    fields,
    groups,
    visit => {
      if (visit.inline) reached.push(visit.instance);
      return Promise.resolve();
    },
    { declaredComponentDecides: true }
  );
  return reached;
}

describe("the pairing walk reaches every instance the judging walk does", () => {
  const definitions = shapeDefinitionsIn(fields, slug => groups.get(slug));

  it.each([
    ["saved unchanged", (doc: Record<string, unknown>) => doc],
    [
      "saved with a changed value in every instance",
      (doc: Record<string, unknown>) =>
        JSON.parse(
          JSON.stringify(doc).replaceAll('"words":"', '"words":"changed ')
        ) as Record<string, unknown>,
    ],
  ])("%s", async (_how, change) => {
    const stored = document();
    const sent = change(structuredClone(stored));
    const against = instancesAgainstStored(
      sent,
      structuredClone(stored),
      definitions
    );
    const reached = await judged(sent);
    const inText = reached.filter(
      instance =>
        String(instance.words).includes("in text") ||
        String(instance.words).includes("unplaced")
    );
    const plain = reached.filter(instance => !inText.includes(instance));
    // Every shape is reached: 6 containers × (lone, lead, 2 many) × (the gem, its leaf by itself,
    // its leaf in a list of one), the text's and the unplaced one's included.
    expect(reached.length).toBe(6 * 4 * 3);
    // Each one outside the text is the stored instance at its place.
    expect(
      plain
        .filter(instance => !against.same.has(instance))
        .map(instance => instance.words)
    ).toEqual([]);
    // None in the text or the unplaced container is known: each is judged strictly.
    expect(inText.length).toBe(2 * 4 * 3);
    expect(inText.filter(instance => against.known.has(instance))).toEqual([]);
  });
});
