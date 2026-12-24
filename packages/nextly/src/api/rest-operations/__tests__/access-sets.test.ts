/**
 * The access step's method sets, read from the operations table, pinned to the lists they held
 * before the table: which collection entry and Single document methods are judged on the
 * collection's or Single's own permission, and which admit a visitor.
 *
 * A row added, removed or re-marked in the table changes who may call a route, so it changes one
 * of these lists, and this test with it, in the same review. What separates a correct derivation
 * from a plausible broken one: a schema route counted as an entry route, a visitor admitted to a
 * version or a lifecycle route, or a method dropped from the set because its row's auth was
 * declared under another kind.
 */
import { describe, expect, it } from "vitest";

import {
  COLLECTION_ENTRY_METHODS,
  SINGLE_DOCUMENT_METHODS,
  servesVisitor,
} from "../../../route-handler/request/authorization";
import { REST_OPERATIONS } from "../table";

const COLLECTION_ENTRY = [
    "acceptEntrySuggestion",
    "autosaveEntry",
    "bulkDeleteEntries",
    "bulkUpdateByQuery",
    "bulkUpdateEntries",
    "countEntries",
    "createEntry",
    "deleteEntry",
    "discardSharedChanges",
    "discardWorkingDraft",
    "dismissEntrySuggestion",
    "duplicateEntry",
    "getEntry",
    "getEntryAutosave",
    "getEntrySourceChange",
    "getEntryTranslationUnits",
    "getEntryVersion",
    "getEntryVersionDiff",
    "keepEntryTranslation",
    "listEntries",
    "listEntryEvents",
    "listEntryVersions",
    "markEntryVersionSeen",
    "previewPublishAllLocales",
    "publishAllLocales",
    "publishParts",
    "restoreEntryVersion",
    "setEntryVersionLabel",
    "takeLiveSharedValues",
    "unpublishAllLocales",
    "unpublishParts",
    "updateEntry",
  ];

const SINGLE_DOCUMENT = [
    "acceptSingleSuggestion",
    "autosaveSingle",
    "discardSingleSharedChanges",
    "discardSingleWorkingDraft",
    "dismissSingleSuggestion",
    "getSingleAutosave",
    "getSingleDocument",
    "getSingleSourceChange",
    "getSingleTranslationUnits",
    "getSingleVersion",
    "getSingleVersionDiff",
    "keepSingleTranslation",
    "listSingleEvents",
    "listSingleVersions",
    "markSingleVersionSeen",
    "previewPublishAllSingleLocales",
    "publishAllSingleLocales",
    "publishSingleParts",
    "restoreSingleVersion",
    "setSingleVersionLabel",
    "takeLiveSingleSharedValues",
    "unpublishSingleParts",
    "updateSingleDocument",
  ];

const VISITOR = [
    "countEntries",
    "createEntry",
    "deleteEntry",
    "getEntry",
    "getSingleDocument",
    "listEntries",
    "updateEntry",
    "updateSingleDocument",
  ];

describe("the access step's method sets, read from the operations table", () => {
  it("judge on the entity's own permission exactly the entry and document methods", () => {
    expect([...COLLECTION_ENTRY_METHODS].sort()).toEqual(COLLECTION_ENTRY);
    expect([...SINGLE_DOCUMENT_METHODS].sort()).toEqual(SINGLE_DOCUMENT);
  });

  it("admit a visitor at exactly the entry and document reads and plain writes", () => {
    const admitted = REST_OPERATIONS.filter(operation =>
      servesVisitor(operation.service, operation.method)
    ).map(operation => operation.method);
    expect([...new Set(admitted)].sort()).toEqual(VISITOR);
  });
});
