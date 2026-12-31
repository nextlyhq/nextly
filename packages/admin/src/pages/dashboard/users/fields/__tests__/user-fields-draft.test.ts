/**
 * The user fields page's pending changes, read off the draft against the
 * saved fields, and the one save that makes them through the existing
 * routes: in an order each can succeed in, each with its own outcome, and
 * leaving whatever failed still pending.
 */
import { describe, expect, it } from "vitest";

import { fieldToFormValues } from "@admin/components/features/settings/UserFieldForm";
import type { UserFieldDefinitionRecord } from "@admin/services/userFieldsApi";

import {
  addField,
  changesOf,
  draftFromSaved,
  editField,
  moveField,
  removeField,
  saveChanges,
  rebaseDraft,
  type UserFieldsRoutes,
} from "../user-fields-draft";

function record(
  id: string,
  sortOrder: number,
  more: Partial<UserFieldDefinitionRecord> = {}
): UserFieldDefinitionRecord {
  return {
    id,
    name: id,
    label: id[0].toUpperCase() + id.slice(1),
    type: "text",
    required: false,
    defaultValue: null,
    options: null,
    hasMany: false,
    minLength: null,
    maxLength: null,
    minValue: null,
    maxValue: null,
    placeholder: null,
    description: null,
    sortOrder,
    source: "ui",
    isActive: true,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...more,
  };
}

const SAVED = [
  record("company", 0),
  record("phone", 1),
  record("team", 2, { source: "code" }),
];

const kinds = (changes: ReturnType<typeof changesOf>) =>
  changes.map(change => `${change.kind}:${change.label}`);

const newValues = (name: string) => ({
  ...fieldToFormValues(record(name, 0)),
});

describe("the user fields page's pending changes", () => {
  it("are none for the fields as saved", () => {
    expect(changesOf(draftFromSaved(SAVED), SAVED)).toEqual([]);
  });

  it("lists a field in its saved order, whatever order they arrive in", () => {
    const draft = draftFromSaved([SAVED[2], SAVED[0], SAVED[1]]);
    expect(draft.map(field => field.key)).toEqual(["company", "phone", "team"]);
  });

  it("are a create for a field added last, and no reorder", () => {
    const { draft } = addField(draftFromSaved(SAVED), newValues("dept"));
    expect(kinds(changesOf(draft, SAVED))).toEqual(["create:Dept"]);
  });

  it("are a create and a reorder for a field added among the others", () => {
    const { draft } = addField(draftFromSaved(SAVED), newValues("dept"), 1);
    expect(kinds(changesOf(draft, SAVED))).toEqual([
      "create:Dept",
      "reorder:The order of the fields",
    ]);
  });

  it("are an update for an edited field, and none for an edit undone", () => {
    const draft = draftFromSaved(SAVED);
    const edited = editField(draft, "company", {
      ...draft[0].values,
      label: "Employer",
    });
    expect(kinds(changesOf(edited, SAVED))).toEqual(["update:Employer"]);
    const undone = editField(edited, "company", draft[0].values);
    expect(changesOf(undone, SAVED)).toEqual([]);
  });

  // A field defined in code changes only in code; the page never sends it.
  it("never update a field defined in code", () => {
    const draft = draftFromSaved(SAVED);
    const edited = editField(draft, "team", {
      ...draft[2].values,
      label: "Squad",
    });
    expect(changesOf(edited, SAVED)).toEqual([]);
  });

  it("are a delete for a removed field", () => {
    const draft = removeField(draftFromSaved(SAVED), "phone");
    expect(kinds(changesOf(draft, SAVED))).toEqual(["delete:Phone"]);
  });

  it("are a reorder for fields moved, code-defined ones included", () => {
    const draft = moveField(draftFromSaved(SAVED), "team", 0);
    expect(kinds(changesOf(draft, SAVED))).toEqual([
      "reorder:The order of the fields",
    ]);
  });

  // Deletes first, so a new field may take a removed field's name.
  it("come in the order deletes, creates, updates, then the order", () => {
    let draft = removeField(draftFromSaved(SAVED), "phone");
    draft = editField(draft, "company", {
      ...draft[0].values,
      label: "Employer",
    });
    draft = addField(draft, newValues("phone"), 0).draft;
    expect(changesOf(draft, SAVED).map(change => change.kind)).toEqual([
      "delete",
      "create",
      "update",
      "reorder",
    ]);
  });
});

function routes(fail: Partial<Record<keyof UserFieldsRoutes, boolean>> = {}) {
  const calls: string[] = [];
  const reply =
    <Value>(name: keyof UserFieldsRoutes, value: Value) =>
    (first: unknown): Promise<Value> => {
      calls.push(`${name}:${JSON.stringify(first)}`);
      return fail[name]
        ? Promise.reject(new Error(`${name} refused`))
        : Promise.resolve(value);
    };
  const api: UserFieldsRoutes = {
    createField: reply("createField", { id: "created-1" }),
    updateField: reply("updateField", {}),
    deleteField: reply("deleteField", {}),
    reorderFields: reply("reorderFields", {}),
  };
  return { api, calls };
}

describe("the user fields page's one save", () => {
  it("makes each change through its route, in order, and orders by the new id", async () => {
    const { draft } = addField(draftFromSaved(SAVED), newValues("dept"), 0);
    const { api, calls } = routes();
    const result = await saveChanges(draft, changesOf(draft, SAVED), api);
    expect(calls.map(call => call.split(":")[0])).toEqual([
      "createField",
      "reorderFields",
    ]);
    expect(calls[1]).toBe(
      `reorderFields:${JSON.stringify(["created-1", "company", "phone", "team"])}`
    );
    expect(result.outcomes.every(outcome => outcome.ok)).toBe(true);
    // Known by its new id from here on, as its key too.
    expect(result.draft[0]).toMatchObject({
      key: "created-1",
      id: "created-1",
    });
    // Against the fields the server now holds, nothing is pending.
    const nowSaved = [
      record("created-1", 0, { name: "dept", label: "Dept" }),
      record("company", 1),
      record("phone", 2),
      record("team", 3, { source: "code" }),
    ];
    expect(changesOf(result.draft, nowSaved)).toEqual([]);
  });

  it("says which change failed, and leaves it pending", async () => {
    let draft = draftFromSaved(SAVED);
    draft = editField(draft, "company", {
      ...draft[0].values,
      label: "Employer",
    });
    draft = removeField(draft, "phone");
    const { api } = routes({ updateField: true });
    const result = await saveChanges(draft, changesOf(draft, SAVED), api);
    expect(
      result.outcomes.map(outcome => `${outcome.change.kind}:${outcome.ok}`)
    ).toEqual(["delete:true", "update:false"]);
    // The server now holds the delete, but not the edit.
    const nowSaved = [SAVED[0], SAVED[2]];
    expect(kinds(changesOf(result.draft, nowSaved))).toEqual([
      "update:Employer",
    ]);
  });
});

describe("saved fields that change while changes wait", () => {
  it("drop a field deleted elsewhere, named, rather than saving it by sending nothing", () => {
    let draft = draftFromSaved(SAVED);
    draft = editField(draft, "phone", { ...draft[1].values, label: "Mobile" });
    const nowSaved = [SAVED[0], SAVED[2]];
    const rebased = rebaseDraft(draft, SAVED, nowSaved);
    expect(rebased.vanished).toEqual(["Mobile"]);
    expect(rebased.draft.map(field => field.key)).toEqual(["company", "team"]);
    expect(changesOf(rebased.draft, nowSaved)).toEqual([]);
  });

  // A field saved elsewhere is not one this draft deleted: taken in, it is
  // never sent as a delete.
  it("take in a field added elsewhere, so the save never deletes it", () => {
    let draft = draftFromSaved(SAVED);
    draft = editField(draft, "company", {
      ...draft[0].values,
      label: "Employer",
    });
    const nowSaved = [...SAVED, record("office", 3)];
    const rebased = rebaseDraft(draft, SAVED, nowSaved);
    expect(rebased.draft.map(field => field.key)).toEqual([
      "company",
      "phone",
      "team",
      "office",
    ]);
    expect(kinds(changesOf(rebased.draft, nowSaved))).toEqual([
      "update:Employer",
    ]);
  });

  it("leave the draft as it is when nothing changed", () => {
    const draft = draftFromSaved(SAVED);
    expect(rebaseDraft(draft, SAVED, SAVED).draft).toBe(draft);
  });
});
