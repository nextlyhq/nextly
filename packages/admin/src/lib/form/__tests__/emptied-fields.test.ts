/**
 * How many filled fields a copy of a document's values would empty, by the
 * fields the document declares.
 */
import type { FieldConfig } from "nextly/config";
import { describe, expect, it } from "vitest";

import { takenInto } from "../emptied-fields";

const text = (name: string) => ({ name, type: "text" });
const FIELDS = [
  text("title"),
  text("author"),
  { name: "open", type: "checkbox" },
  { name: "price", type: "number" },
  { name: "body", type: "richText" },
  { name: "content", type: "blocks" },
  { name: "tags", type: "relationship", hasMany: true },
  { type: "group", fields: [text("laidOut")] },
  { name: "seo", type: "group", fields: [text("heading"), text("note")] },
  {
    name: "questions",
    type: "repeater",
    fields: [
      text("question"),
      { name: "meta", type: "group", fields: [text("hint")] },
    ],
  },
  {
    name: "card",
    type: "component",
    component: "card",
    componentFields: [text("label")],
  },
  {
    name: "cards",
    type: "component",
    component: "card",
    repeatable: true,
    componentFields: [text("label")],
  },
] as unknown as FieldConfig[];

const rich = (...children: unknown[]) => ({
  root: { type: "root", children: [{ type: "paragraph", children }] },
});
const page = (...texts: string[]) => ({
  formatVersion: 1,
  kind: "page",
  nodes: texts.map((each, at) => ({
    id: `n${String(at)}`,
    type: "core/heading",
    props: { text: each },
  })),
});

/** A document with something in every field. */
const now = () => ({
  title: "Home",
  author: "Ana",
  open: true,
  price: 0,
  body: rich({ type: "text", text: "Hello" }),
  content: page("One", "Two"),
  tags: [{ id: 1, name: "News" }],
  laidOut: "Beside the others",
  seo: { heading: "Heading", note: "Note" },
  questions: [
    { id: "q1", question: "Why?", meta: { hint: "Because" } },
    { id: "q2", question: "How?", meta: { hint: "Like this" } },
  ],
  card: { id: "c1", label: "Card" },
  cards: [
    { id: "c2", label: "First" },
    { id: "c3", label: "Second" },
  ],
});

const countEmptiedFields = (
  fields: readonly FieldConfig[],
  next: unknown,
  stored: unknown
) => takenInto(stored, next, fields).emptied;
const emptied = (change: Record<string, unknown>) =>
  countEmptiedFields(FIELDS, { ...now(), ...change }, now());

describe("the fields another copy of the values would empty", () => {
  it("are none where nothing changed, or every change holds something", () => {
    expect(emptied({})).toBe(0);
    expect(
      emptied({
        title: "Start",
        price: 12,
        seo: { heading: "New", note: "Note" },
        questions: [...now().questions, { question: "Where?", meta: {} }],
      })
    ).toBe(0);
  });

  it.each([
    ["a text set to nothing", { title: "" }, 1],
    ["a text of spaces", { title: "  " }, 1],
    ["a text set to null", { author: null }, 1],
    ["a number set to null, a zero being a number", { price: null }, 1],
    ["rich text whose paragraph is empty", { body: rich() }, 1],
    ["every link taken out", { tags: [] }, 1],
    ["a field a nameless group lays out", { laidOut: "" }, 1],
    ["a text in a group", { seo: { heading: null, note: "Note" } }, 1],
    ["a whole group gone", { seo: null }, 2],
    [
      "texts in rows, in another order",
      {
        questions: [
          { id: "q2", question: "", meta: { hint: "" } },
          { id: "q1", question: "Why?", meta: { hint: "Because" } },
        ],
      },
      2,
    ],
    ["a list left with no row, once", { questions: [] }, 1],
    ["a list set to null, once", { questions: null }, 1],
    ["a list of field groups left with none, once", { cards: [] }, 1],
    [
      "every row there, with every text lost",
      {
        questions: now().questions.map(({ id }) => ({
          id,
          question: null,
          meta: { hint: "" },
        })),
      },
      4,
    ],
    ["a switch that was on and has no value now", { open: null }, 1],
    ["a text in a field group", { card: { id: "c1", label: "" } }, 1],
    [
      "a text in a list of field groups",
      { cards: [{ id: "c2", label: null }, now().cards[1]] },
      1,
    ],
    ["a page whose blocks are all gone", { content: page() }, 1],
  ])("count %s", (_, change, count) => {
    expect(emptied(change)).toBe(count);
  });

  it.each([
    ["a block taken out of a page, or its text", { content: page("") }],
    // Off is an answer: a form that lost the value and an author who turned
    // it off record the same.
    ["a switch turned off", { open: false }],
    ["a row taken out", { questions: [now().questions[0]] }],
    ["a field group taken out of a list", { cards: [now().cards[1]] }],
    ["one of several rows changed", { cards: [...now().cards].reverse() }],
  ])("CONTROL: do not count %s", (_, change) => {
    expect(emptied(change)).toBe(0);
  });

  it("CONTROL: do not count one of several links taken out", () => {
    const several = { tags: [{ id: 1 }, { id: 2 }] };
    expect(countEmptiedFields(FIELDS, { tags: [{ id: 2 }] }, several)).toBe(0);
  });

  it("stay where the copy leaves them out of a group, a row or a field group, and are not counted", () => {
    const { values, emptied: count } = takenInto(
      now(),
      {
        title: "Start",
        seo: { note: "Newer" },
        questions: [{ id: "q2", question: "" }, { question: "Where?" }],
        card: {},
        cards: [{ id: "c3" }],
      },
      FIELDS
    );
    expect(values).toEqual({
      title: "Start",
      seo: { heading: "Heading", note: "Newer" },
      questions: [
        { id: "q2", question: "", meta: { hint: "Like this" } },
        { question: "Where?" },
      ],
      card: { id: "c1", label: "Card" },
      cards: [{ id: "c3", label: "Second" }],
    });
    expect(count).toBe(1);
  });

  it("leave out what was empty already, and what the copy does not name", () => {
    const blank = {
      title: "",
      seo: { heading: null, note: "" },
      questions: [],
    };
    expect(countEmptiedFields(FIELDS, blank, blank)).toBe(0);
    expect(countEmptiedFields(FIELDS, { author: "Ana" }, now())).toBe(0);
  });

  describe("a page hidden from search engines, in its SEO block", () => {
    const SEO = [
      {
        name: "seo",
        type: "group",
        fields: [text("metaTitle"), { name: "noindex", type: "checkbox" }],
      },
    ] as unknown as FieldConfig[];
    const hidden = { seo: { metaTitle: "Meta", noindex: true } };
    const taken = (seo: Record<string, unknown>) =>
      takenInto(hidden, { seo }, SEO);

    it("is counted where the setting has no value any more", () => {
      expect(taken({ metaTitle: "Meta", noindex: null }).emptied).toBe(1);
      expect(taken({ metaTitle: "", noindex: null }).emptied).toBe(2);
    });

    it("stays hidden where the copy leaves the setting out, as a form that lost its texts does", () => {
      expect(taken({ metaTitle: "" })).toEqual({
        values: { seo: { metaTitle: "", noindex: true } },
        emptied: 1,
      });
    });

    it("is not counted where the setting is off, which an author may have chosen", () => {
      expect(taken({ metaTitle: "Meta", noindex: false }).emptied).toBe(0);
    });
  });

  it("count the texts a form lost, in every place at once", () => {
    // What an editor whose answer lacked its texts recorded: each null or "".
    expect(
      emptied({
        title: "",
        body: null,
        laidOut: "",
        seo: { heading: null, note: null },
        questions: now().questions.map(({ id }) => ({
          id,
          question: "",
          meta: { hint: "" },
        })),
      })
    ).toBe(9);
  });

  it("count a title the fields do not name, and never what the document keeps of itself", () => {
    const stored = {
      id: "1",
      updatedAt: "2026-12-01",
      _rev: "3",
      title: "Home",
    };
    expect(
      countEmptiedFields(
        [],
        { id: null, updatedAt: null, _rev: null, title: "" },
        stored
      )
    ).toBe(1);
  });
});
