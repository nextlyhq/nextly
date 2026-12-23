import { afterEach, describe, expect, it } from "vitest";

import {
  _resetPerLanguageStorage,
  setPerLanguageStorage,
} from "../../i18n/per-language-storage";
import { text } from "../../../config";
import {
  inFieldShape,
  mayChangeShared,
  resolveDraftHold,
  type DraftHoldInput,
} from "../draft-hold";

// A case that stands in for an earlier release's layout leaves the one every installation runs.
afterEach(() => _resetPerLanguageStorage());

/** An eligible, published, unlocalized document with a status-less write. */
const base = (): DraftHoldInput => ({
  collectionHasStatus: true,
  draftsVersioningEnabled: true,
  documentLocalized: false,
  fields: [text({ name: "title" })] as never,
  componentSchemas: null,
  namedStatus: undefined,
  liveStatus: "published",
});

describe("resolveDraftHold", () => {
  it("holds a status-less edit to a published document", () => {
    expect(resolveDraftHold(base())).toEqual({
      hold: true,
      draftLocale: null,
      eligible: true,
      refusesSharedEdit: false,
    });
  });

  it("does not hold a write that names a status", () => {
    // Naming a status IS the publish/unpublish intent; holding it would mean
    // the author asked to publish and nothing went live.
    expect(resolveDraftHold({ ...base(), namedStatus: "published" }).hold).toBe(
      false
    );
  });

  it("does not hold an edit to a document that is not published", () => {
    // Nothing is live to protect, so the edit belongs on the row.
    expect(resolveDraftHold({ ...base(), liveStatus: "draft" }).hold).toBe(
      false
    );
  });

  it("does not hold when the collection has no lifecycle or no drafts", () => {
    expect(
      resolveDraftHold({ ...base(), collectionHasStatus: false }).hold
    ).toBe(false);
    expect(
      resolveDraftHold({ ...base(), draftsVersioningEnabled: false }).hold
    ).toBe(false);
  });

  it("holds a localized edit under the language being written", () => {
    expect(
      resolveDraftHold({
        ...base(),
        documentLocalized: true,
        requestLocale: "es",
      })
    ).toEqual({
      hold: true,
      draftLocale: "es",
      eligible: true,
      refusesSharedEdit: false,
    });
  });

  it("refuses to hold a localized edit whose locale it cannot name", () => {
    // The case that matters: a surface with no locale concept must NOT store
    // the draft under the unlocalized slot. Nothing would read it there, and
    // the author would be told the save succeeded.
    const decision = resolveDraftHold({
      ...base(),
      documentLocalized: true,
    });
    // Eligible all the same: the document may hold drafts; this write cannot.
    expect(decision).toEqual({
      hold: false,
      draftLocale: null,
      eligible: true,
      refusesSharedEdit: false,
    });
  });

  it("ignores a locale on an unlocalized document (an earlier release's layout)", () => {
    setPerLanguageStorage(false);
    // A localization-configured app can send a locale to a collection that is
    // not localized; keying by it would strand the draft.
    expect(resolveDraftHold({ ...base(), requestLocale: "es" })).toEqual({
      hold: true,
      draftLocale: null,
      eligible: true,
      refusesSharedEdit: false,
    });
  });

  it("reports a document that may not hold drafts at all", () => {
    // A publish promotes a stored draft only while this holds, so a draft left
    // from before the document became ineligible is never published unseen.
    expect(
      resolveDraftHold({ ...base(), draftsVersioningEnabled: false })
    ).toMatchObject({ hold: false, eligible: false });
    expect(
      resolveDraftHold({ ...base(), namedStatus: "published" })
    ).toMatchObject({ hold: false, eligible: true });
  });
});

// Whether a save can change a shared value, by what the storage keeps translated whole rather
// than by what a field declares.
describe("mayChangeShared", () => {
  const fields = [
    { name: "title", type: "text" },
    {
      type: "group",
      label: "Display",
      fields: [{ name: "subtitle", type: "text" }],
    },
    {
      name: "topics",
      type: "relationship",
      localized: true,
      options: { relationType: "manyToMany", target: "topics" },
    },
    { name: "hero", type: "component", component: "hero" },
    { name: "secret", type: "password" },
  ];
  const translatedWhole = new Set(["title"]);

  it("says a save of fields the storage keeps translated whole changes nothing shared", () => {
    expect(mayChangeShared(fields, new Set(["title"]), translatedWhole)).toBe(
      false
    );
    // Its status is judged as a publish, its password kept as a hash.
    expect(
      mayChangeShared(fields, new Set(["status", "secret"]), translatedWhole)
    ).toBe(false);
  });

  it("says a text laid out in a group with no name, or links marked translated, may change a shared value", () => {
    expect(
      mayChangeShared(fields, new Set(["subtitle"]), translatedWhole)
    ).toBe(true);
    expect(mayChangeShared(fields, new Set(["topics"]), translatedWhole)).toBe(
      true
    );
    expect(mayChangeShared(fields, new Set(["hero"]), translatedWhole)).toBe(
      true
    );
  });
});

// A record's own keys alone: a name an object inherits is no value it holds.
describe("inFieldShape", () => {
  it("reads no value for a field named as an inherited key the record does not hold", () => {
    expect(
      inFieldShape([{ name: "constructor", json: false }], { title: "x" })
    ).toEqual({});
    expect(
      inFieldShape([{ name: "constructor", json: false }], {
        constructor: "held",
      })
    ).toEqual({ constructor: "held" });
  });
});

// A shared change that would wait, on a document that can keep no pending change for it.
describe("resolveDraftHold refusing a shared change that cannot wait", () => {
  const localized = (): DraftHoldInput => ({
    ...base(),
    documentLocalized: true,
    requestLocale: "fr",
    defaultLocale: "en",
    namedStatus: "draft",
    changesLiveShared: true,
  });

  it("refuses it where the document cannot keep drafts, and holds it where it can", () => {
    expect(
      resolveDraftHold({ ...localized(), draftsVersioningEnabled: false })
    ).toMatchObject({ hold: false, eligible: false, refusesSharedEdit: true });
    expect(resolveDraftHold(localized())).toMatchObject({
      hold: true,
      eligible: true,
      refusesSharedEdit: false,
    });
  });

  it("refuses nothing where no publish could take the change, or nothing shared changes", () => {
    expect(
      resolveDraftHold({
        ...localized(),
        collectionHasStatus: false,
        draftsVersioningEnabled: false,
      }).refusesSharedEdit
    ).toBe(false);
    expect(
      resolveDraftHold({
        ...localized(),
        draftsVersioningEnabled: false,
        changesLiveShared: false,
      }).refusesSharedEdit
    ).toBe(false);
    // A publish carrying it is asked as a publish of the shared part instead.
    expect(
      resolveDraftHold({
        ...localized(),
        draftsVersioningEnabled: false,
        namedStatus: "published",
      }).refusesSharedEdit
    ).toBe(false);
  });
});
