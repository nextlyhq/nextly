import { afterEach, describe, expect, it } from "vitest";

import {
  _resetPerLanguageStorage,
  setPerLanguageStorage,
} from "../../i18n/per-language-storage";
import { text } from "../../../config";
import {
  comparedSharedFields,
  inFieldShape,
  mayChangeShared,
  resolveDraftHold,
  type DraftHoldInput,
  type SaveAboutToWrite,
  savesLive,
  statusToStore,
  wholeChangeSharedEdits,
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
      sharedEditIsItsOwn: false,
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
      sharedEditIsItsOwn: false,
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
      sharedEditIsItsOwn: false,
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
      sharedEditIsItsOwn: false,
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
  /** A collection with Draft/Published, whose `status` is the lifecycle's. */
  const lifecycle = { status: true };

  it("says a save of fields the storage keeps translated whole changes nothing shared", () => {
    expect(
      mayChangeShared(fields, new Set(["title"]), translatedWhole, lifecycle)
    ).toBe(false);
    // Its status is judged as a publish, its password kept as a hash.
    expect(
      mayChangeShared(
        fields,
        new Set(["status", "secret"]),
        translatedWhole,
        lifecycle
      )
    ).toBe(false);
  });

  // Without a lifecycle, a field named `status` is the document's own, shared where it is stored on
  // the shared row: a save of it may change a shared value.
  it("says a save of a status field may change a shared value where there is no lifecycle", () => {
    const own = [...fields, { name: "status", type: "text" }];
    expect(
      mayChangeShared(own, new Set(["status"]), translatedWhole, {
        status: false,
      })
    ).toBe(true);
    expect(
      mayChangeShared(own, new Set(["status"]), translatedWhole, lifecycle)
    ).toBe(false);
  });

  it("says a text laid out in a group with no name, or links marked translated, may change a shared value", () => {
    expect(
      mayChangeShared(fields, new Set(["subtitle"]), translatedWhole, lifecycle)
    ).toBe(true);
    expect(
      mayChangeShared(fields, new Set(["topics"]), translatedWhole, lifecycle)
    ).toBe(true);
    expect(
      mayChangeShared(fields, new Set(["hero"]), translatedWhole, lifecycle)
    ).toBe(true);
  });
});

// Without a lifecycle a field named `status` is a value of the document's own, judged as any shared
// value is; with one it is the lifecycle's, which a publish moves and is judged as a publish.
describe("comparedSharedFields and wholeChangeSharedEdits", () => {
  const fields = [
    { name: "title", type: "text" },
    { name: "status", type: "text" },
    { name: "secret", type: "password" },
  ];
  const shared = ["status", "secret"];

  it("keeps a status field the document owns among its shared fields, and never a password", () => {
    expect(comparedSharedFields(shared, fields, { status: false })).toEqual([
      "status",
    ]);
    expect(comparedSharedFields(shared, fields, {})).toEqual(["status"]);
    expect(comparedSharedFields(shared, fields, { status: true })).toEqual([]);
  });

  it("names a change to a status field the document owns as a shared edit, and not the lifecycle's", () => {
    const judged = (entity: unknown) =>
      wholeChangeSharedEdits({
        comparison: {
          shared: ["status"],
          views: new Map(),
          live: { status: "open" },
        },
        fields,
        refs: [],
        change: { status: "closed" },
        entity,
      });
    expect(judged({ status: false })).toEqual(["status"]);
    expect(judged({ status: true })).toEqual([]);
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

  it("refuses nothing on a site with one language, unless the document can hold a draft", () => {
    const alone = { ...localized(), oneLanguage: true };
    expect(
      resolveDraftHold({ ...alone, draftsVersioningEnabled: false })
    ).toMatchObject({
      hold: false,
      refusesSharedEdit: false,
      sharedEditIsItsOwn: true,
    });
    // A document that can hold one is judged as it is with several languages.
    expect(resolveDraftHold(alone)).toEqual(resolveDraftHold(localized()));
    expect(resolveDraftHold(alone).sharedEditIsItsOwn).toBe(false);
    // Several languages, or a caller that does not say how many: refused.
    for (const oneLanguage of [false, undefined]) {
      expect(
        resolveDraftHold({
          ...localized(),
          oneLanguage,
          draftsVersioningEnabled: false,
        })
      ).toMatchObject({ refusesSharedEdit: true, sharedEditIsItsOwn: false });
    }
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

describe("savesLive", () => {
  const statuses = {
    mainStatus: "draft",
    ownStatus: null,
    locale: null,
    defaultLocale: "en",
    perLanguageStatus: false,
  };
  /** A save onto the row of a document nobody sees. */
  const save: SaveAboutToWrite = {
    hold: false,
    hasLifecycle: true,
    before: statuses,
    writtenStatus: undefined,
    changesLiveShared: false,
  };
  const live = { ...statuses, mainStatus: "published" };
  const perLanguage = { ...live, perLanguageStatus: true };

  it.each<[string, Partial<SaveAboutToWrite>]>([
    ["onto a document nobody sees", {}],
    ["naming a status visitors don't see", { writtenStatus: "draft" }],
    ["that creates a draft", { before: undefined }],
    ["held beside what is live", { hold: true, before: live }],
    [
      "in a language that isn't live while another is",
      { before: { ...perLanguage, locale: "de", ownStatus: "draft" } },
    ],
    [
      "that begins a language",
      { before: { ...perLanguage, locale: "de", ownStatus: null } },
    ],
  ])("is no for a save %s", (_, change) => {
    expect(savesLive({ ...save, ...change })).toBe(false);
  });

  it.each<[string, Partial<SaveAboutToWrite>]>([
    ["over what is live", { before: live }],
    [
      "over a live language",
      { before: { ...perLanguage, locale: "de", ownStatus: "published" } },
    ],
    ["that takes what is live down", { before: live, writtenStatus: "draft" }],
    ["that publishes", { writtenStatus: "published" }],
    [
      "that creates something live",
      { before: undefined, writtenStatus: "published" },
    ],
    [
      "that changes a shared value a live language shows",
      { changesLiveShared: true },
    ],
    [
      "over a draft a due release shows",
      { before: { ...statuses, mainRevealed: true } },
    ],
    ["without Draft/Published", { hasLifecycle: false }],
    [
      "without Draft/Published, whatever a field called status holds",
      { hasLifecycle: false, writtenStatus: "draft" },
    ],
  ])("is yes for a save %s", (_, change) => {
    expect(savesLive({ ...save, ...change })).toBe(true);
  });
});

describe("statusToStore", () => {
  it.each<[string, Record<string, unknown>, unknown]>([
    ["the status named", { title: "A", status: "draft" }, "draft"],
    ["none where none is named", { title: "A", status: undefined }, undefined],
    ["one under another spelling", { Status: "published" }, "published"],
    [
      "the public one of two, whichever comes last",
      { _status: "published", status: "draft" },
      "published",
    ],
  ])("is %s", (_, data, status) => {
    expect(statusToStore(data)).toBe(status);
  });
});
