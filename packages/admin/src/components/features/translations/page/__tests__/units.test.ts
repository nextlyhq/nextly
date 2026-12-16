/**
 * The server names a text by its row's id and the form by its place: each text
 * has the answer of its own row, wherever the row stands, and one the server
 * does not list has none.
 */
import { describe, expect, it } from "vitest";

import type {
  TranslationUnit,
  UnitSegment,
} from "@admin/services/translationUnits";

import { unitAt, unitsByAddress } from "../units";

const unit = (path: string, address: UnitSegment[]): TranslationUnit => ({
  address,
  path,
  canEdit: true,
  sources: [],
});

const UNITS = unitsByAddress([
  unit("title", [{ field: "title" }]),
  unit("intro#.lead", [{ field: "intro" }, { field: "lead" }]),
  unit("slides#a.caption", [
    { field: "slides" },
    { row: "a" },
    { field: "caption" },
  ]),
  unit("slides#7.caption", [
    { field: "slides" },
    { row: "7" },
    { field: "caption" },
  ]),
  unit("slides#a#p.note", [
    { field: "slides" },
    { row: "a" },
    { field: "points" },
    { row: "p" },
    { field: "note" },
  ]),
]);

const A = { id: "a", caption: "Uno", points: [{ id: "p", note: "Nota" }] };
const at = (path: string, slides: unknown = [{ id: 7, caption: "x" }, A]) =>
  unitAt(UNITS, path, { title: "t", intro: { lead: null }, slides })?.path;

describe("unitAt", () => {
  it("is a field's own, and a group's inside it", () => {
    expect(at("title")).toBe("title");
    expect(at("intro.lead")).toBe("intro#.lead");
  });

  it("is the row's by its id, wherever the form has it", () => {
    expect(at("slides.1.caption")).toBe("slides#a.caption");
    expect(at("slides.0.caption", [A])).toBe("slides#a.caption");
    expect(at("slides.1.points.0.note")).toBe("slides#a#p.note");
  });

  it("knows a number of an id by its text", () => {
    expect(at("slides.0.caption")).toBe("slides#7.caption");
  });

  it("is none for a row it does not list, or that no id tells apart", () => {
    expect(at("slides.0.caption", [{ id: "new", caption: "" }])).toBe(
      undefined
    );
    expect(at("slides.0.caption", [{ caption: "" }])).toBe(undefined);
    // The second of two rows with one id keeps no language's text.
    expect(at("slides.1.caption", [A, A])).toBe(undefined);
  });

  it("is none for a text it does not list", () => {
    expect(at("summary")).toBe(undefined);
  });
});
