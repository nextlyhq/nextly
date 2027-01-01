import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getColumnDescriptor,
  fieldsStoredOnRow,
} from "../../schema/services/field-column-descriptor";
import { uniquenessCanBeAnIndex } from "../../schema/services/index-name";
import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import {
  _resetPerLanguageStorage,
  mainTableFields,
  perLanguageStorageEnabled,
  publishesPerLanguage,
  setPerLanguageStorage,
  storesPerLanguage,
  warnPerLanguageStorageSetting,
} from "../per-language-storage";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";

// Written for per-language storage as every installation runs it (`storage-layout`).
perLanguageStorageSuite();

afterEach(() => _resetPerLanguageStorage());

/** A process that has not chosen yet: nothing pinned on `globalThis`, and a fresh module. */
async function freshProcess() {
  delete (globalThis as { __nextly_perLanguageStorage?: unknown })
    .__nextly_perLanguageStorage;
  vi.resetModules();
  return import("../per-language-storage");
}

describe("per-language storage", () => {
  it("is on for every installation, and off only where a test stands in for an earlier release", () => {
    expect(perLanguageStorageEnabled()).toBe(true);
    setPerLanguageStorage(false);
    expect(perLanguageStorageEnabled()).toBe(false);
    _resetPerLanguageStorage();
    expect(perLanguageStorageEnabled()).toBe(true);
  });

  it("stores an entity per language when it is translatable, or when the site stores every one so", () => {
    // An earlier release's layout: only a translatable entity kept its values per language.
    setPerLanguageStorage(false);
    expect(storesPerLanguage({ localized: true })).toBe(true);
    expect(storesPerLanguage({ localized: false })).toBe(false);
    expect(storesPerLanguage({})).toBe(false);
    expect(storesPerLanguage(undefined)).toBe(false);
    // Only `true` marks an entity translatable, as its stored flag is read everywhere else.
    expect(storesPerLanguage({ localized: 1 })).toBe(false);

    setPerLanguageStorage(true);
    expect(storesPerLanguage({ localized: false })).toBe(true);
    expect(storesPerLanguage({})).toBe(true);
    expect(storesPerLanguage(undefined)).toBe(true);
  });

  it("says the configuration's setting is deprecated whichever way it is set, and chooses nothing by it", () => {
    for (const setting of [true, false]) {
      const warnings: string[] = [];
      warnPerLanguageStorageSetting(setting, message => warnings.push(message));
      expect(warnings).toEqual([
        expect.stringMatching(/deprecated and has no effect/),
      ]);
      expect(perLanguageStorageEnabled()).toBe(true);
    }
    const unset: string[] = [];
    warnPerLanguageStorageSetting(undefined, message => unset.push(message));
    expect(unset).toEqual([]);
  });

  it("is one layout across every copy of the module a server loads", async () => {
    // Next.js can load a module in more than one server graph, as a module reloaded by HMR is. A
    // test standing in for an earlier release is seen by every copy, so the layout it set holds.
    const booted = await freshProcess();
    booted.setPerLanguageStorage(false);
    vi.resetModules();
    const another = await import("../per-language-storage");
    expect(another.perLanguageStorageEnabled()).toBe(false);
    expect(another.storesPerLanguage({ localized: false })).toBe(false);
  });

  it("publishes each language on its own only for a translatable entity with Draft/Published", () => {
    expect(publishesPerLanguage({ localized: true, status: true })).toBe(true);
    expect(publishesPerLanguage({ localized: true, status: false })).toBe(
      false
    );
    // Stored per language without being translatable: it publishes as a document, whatever the setting.
    setPerLanguageStorage(true);
    expect(publishesPerLanguage({ localized: false, status: true })).toBe(
      false
    );
    expect(publishesPerLanguage({ status: true })).toBe(false);
    expect(publishesPerLanguage(undefined)).toBe(false);
  });
});

// The suites run the earlier layout through a test-only hook (`__tests__/storage-layout`), so these
// two guard what that default could otherwise hide: what production runs, and that nothing but a
// test reaches the hook.
describe("the per-language storage a production process runs", () => {
  it("keeps every translatable field per language in a process no test hook has touched", async () => {
    const fresh = await freshProcess();
    expect(fresh.perLanguageStorageEnabled()).toBe(true);
    expect(fresh.storesPerLanguage({ localized: false })).toBe(true);
  });

  it("is moved only by tests: no product source calls the hook, and the module reads no environment", () => {
    const root = join(__dirname, "..", "..", "..");
    const callers: string[] = [];
    const visit = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "__tests__" && entry.name !== "node_modules") {
            visit(path);
          }
          continue;
        }
        if (
          !/\.(ts|tsx)$/.test(entry.name) ||
          /\.test(-d)?\.tsx?$/.test(entry.name)
        ) {
          continue;
        }
        const text = readFileSync(path, "utf8");
        if (/\b(setPerLanguageStorage|_resetPerLanguageStorage)\(/.test(text)) {
          callers.push(path.slice(root.length + 1));
        }
      }
    };
    visit(root);
    // The control: the scan reaches the hook's own module, which defines both.
    expect(callers).toContain(
      join("domains", "i18n", "per-language-storage.ts")
    );
    expect(
      callers.filter(
        path => path !== join("domains", "i18n", "per-language-storage.ts")
      )
    ).toEqual([]);
    expect(
      readFileSync(
        join(root, "domains", "i18n", "per-language-storage.ts"),
        "utf8"
      )
    ).not.toMatch(/process\.env/);
  });
});

// The main table's fields leave out every translated one, inside a group with no name as beside
// it: the translations table holds its column, so a check of the main table's columns, such as
// the Builder save's refusal of a unique key MySQL cannot carry, never judges it there.
describe("mainTableFields", () => {
  const blurb = { name: "blurb", type: "textarea", unique: true };
  const code = { name: "code", type: "text", localized: false, unique: true };
  const laidOut = (...fields: object[]) => ({ type: "group", fields });
  const entity = { localized: true };

  it("leaves out a translated field inside a group with no name, keeping the layout", () => {
    expect(
      mainTableFields(entity, [code, laidOut(blurb)] as FieldDefinition[])
    ).toEqual([code, laidOut()]);
    expect(
      mainTableFields(entity, [
        laidOut(code, laidOut(blurb)),
      ] as FieldDefinition[])
    ).toEqual([laidOut(code, laidOut())]);
  });

  it("leaves no translated unique TEXT for MySQL's whole-column key, as beside the group", () => {
    // The Builder save's refusal (`refuseUnenforceableUniques`): each unique field the row holds,
    // judged by the MySQL column it has on the main table.
    const refused = (fields: object[]) =>
      fieldsStoredOnRow(mainTableFields(entity, fields as FieldDefinition[]))
        .filter(field => field.unique === true && field.name !== undefined)
        .filter(field => {
          const column = getColumnDescriptor(field, "mysql", "collection");
          return (
            column !== null &&
            !uniquenessCanBeAnIndex(column.dialectType, "mysql")
          );
        })
        .map(field => field.name);

    expect(refused([blurb])).toEqual([]);
    expect(refused([laidOut(blurb)])).toEqual([]);
    expect(refused([laidOut(laidOut(blurb))])).toEqual([]);
    // The control: the same field shared is on the main table, and refused there.
    expect(refused([{ ...blurb, localized: false }])).toEqual(["blurb"]);
    expect(refused([laidOut({ ...blurb, localized: false })])).toEqual([
      "blurb",
    ]);
  });
});
