/**
 * The queue's pieces, over their own reads: the list's sequence and its
 * notices, the item's save and its read-only state, and the pure answers the
 * run is made of. Only the requests and the reader's permissions are replaced,
 * so what is drawn of the answers and what a save sends are the code's own.
 */
import { QueryClient } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@admin/__tests__/utils";
import { parseApiError } from "@admin/lib/api/parseApiError";
import { translationAddress } from "@admin/lib/navigation/translation-address";

import {
  flattenQueueItems,
  itemKeyOf,
  nextArrivedItem,
  nextItemAfter,
  withoutItem,
  type QueueDocumentFields,
} from "../queue-items";
import {
  queueDocumentFrom,
  queueDocumentParam,
  queueTargetFrom,
  queueWorkFrom,
} from "../queue-params";
import { metadataVerdict } from "../TranslationQueue";

const api = vi.hoisted(() => ({
  findByID: vi.fn(),
  update: vi.fn(),
  entryUnits: vi.fn(),
  getDocument: vi.fn(),
  updateDocument: vi.fn(),
  singleUnits: vi.fn(),
}));
const schemas = vi.hoisted(() => ({
  collection: undefined as unknown,
  single: undefined as unknown,
  // A collection read that failed again, beside the one already answered.
  error: null as Error | null,
}));
const reader = vi.hoisted(() => ({
  update: "allowed" as "allowed" | "refused",
  readsTranslations: true,
}));
const branding = vi.hoisted(() => ({
  value: {} as Record<string, unknown>,
  status: { isPending: false, isUnavailable: false },
}));

vi.mock("@admin/services/entryApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/entryApi")>();
  return {
    ...actual,
    entryApi: {
      ...actual.entryApi,
      findByID: api.findByID,
      update: api.update,
      translationUnits: api.entryUnits,
    },
  };
});
vi.mock("@admin/services/singleApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/singleApi")>();
  return {
    ...actual,
    singleApi: {
      ...actual.singleApi,
      getDocument: api.getDocument,
      updateDocument: api.updateDocument,
      translationUnits: api.singleUnits,
    },
  };
});
vi.mock("@admin/hooks/queries/useCollections", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useCollections")
  >()),
  useCollectionSchema: (slug: string | undefined) => ({
    data: slug === undefined ? undefined : schemas.collection,
    isLoading: false,
    error: slug === undefined ? null : schemas.error,
  }),
}));
vi.mock("@admin/hooks/queries/useSingles", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/queries/useSingles")>()),
  useSingleSchema: (slug: string | undefined) => ({
    data: slug === undefined ? undefined : schemas.single,
    isLoading: false,
    error: null,
  }),
}));
vi.mock("@admin/hooks/useCanRequest", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useCanRequest")>()),
  useCanRequest: () => reader.readsTranslations,
}));
vi.mock("@admin/hooks/useUpdateAnswer", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useUpdateAnswer")>()),
  useUpdateAnswer: () => reader.update,
}));
vi.mock("@admin/hooks/queries/useDocumentLockHolder", () => ({
  useDocumentLockHolder: () => null,
}));
vi.mock("@admin/hooks/useCurrentUserId", () => ({
  useCurrentUserId: () => "me",
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => branding.value,
  useBrandingStatus: () => branding.status,
}));
// The address writes, passed through as written, so a test can ask which
// move the screen made.
const navigation = vi.hoisted(() => ({
  setSearchParams: vi.fn(),
}));
vi.mock("@admin/lib/navigation", async importOriginal => {
  const actual = await importOriginal<typeof import("@admin/lib/navigation")>();
  navigation.setSearchParams.mockImplementation(actual.setSearchParams);
  return { ...actual, setSearchParams: navigation.setSearchParams };
});
// The page's review of an out-of-date field, as the queue item offers it:
// what changed in the source, and keeping the translation as it stands.
const review = vi.hoisted(() => ({ change: vi.fn(), keep: vi.fn() }));
vi.mock("@admin/services/sourceReviewApi", () => ({
  fetchSourceChange: review.change,
  keepTranslation: review.keep,
}));

const VALUE = "v".repeat(64);
const SOURCE = "s".repeat(64);

const COLLECTION = {
  name: "pages",
  label: "Pages",
  localized: true,
  status: true,
  draftsEnabled: false,
  admin: { useAsTitle: "title" },
  fields: [
    { name: "title", type: "text", label: "Title" },
    { name: "summary", type: "textarea", label: "Summary" },
  ],
};
const PUBLISHED = { translated: true, status: "published" };
// The Spanish title was written from an older English one, which is why it is
// out of date: the item shows the older text, to be written over.
const WRITTEN = {
  id: "a1",
  title: "Sobre",
  summary: "",
  status: "published",
  _rev: "3.es:1",
  _translations: {
    en: PUBLISHED,
    es: {
      ...PUBLISHED,
      fields: { title: { origin: "person", outOfDate: true } },
    },
  },
};
const LIVE = {
  ...WRITTEN,
  _translations: undefined,
  _allLocales: {
    title: { en: "About", es: "Sobre" },
    summary: { en: "A summary", es: "" },
  },
};
const UNITS = [
  {
    address: [{ field: "title" }],
    key: "title",
    path: "title",
    value: "Sobre",
    canEdit: true,
    // The server says the source moved since this was made from it, which
    // is why the item is on the out-of-date list at all.
    outOfDate: true,
    sources: [{ locale: "en", value: "About", fingerprint: "f1" }],
    suggestion: null,
  },
  {
    address: [{ field: "summary" }],
    key: "summary",
    path: "summary",
    value: null,
    canEdit: true,
    sources: [{ locale: "en", value: "A summary", fingerprint: "f2" }],
    suggestion: null,
  },
];

const ITEM = {
  document: { kind: "collection", slug: "pages", id: "a1" } as const,
  field: "title",
  title: "About",
  collectionLabel: "Pages",
  fieldLabel: "Title",
  state: "outOfDate",
};

describe("the queue's items, as a sequence", () => {
  const row: QueueDocumentFields = {
    kind: "collection",
    collection: "pages",
    collectionLabel: "Pages",
    id: "a1",
    title: "About",
    updatedAt: "2026-12-06T10:00:00.000Z",
    fields: [
      { name: "title", label: "Title", state: "missing" },
      { name: "summary", label: "Summary", state: "outOfDate" },
    ],
  };
  const single: QueueDocumentFields = {
    kind: "single",
    collection: "banner",
    collectionLabel: "Banner",
    id: "s1",
    title: "Banner",
    updatedAt: "2026-12-06T09:00:00.000Z",
    fields: [{ name: "headline", label: "Headline", state: "missing" }],
  };

  it("flattens the documents' fields in order, each naming its document", () => {
    const items = flattenQueueItems([row, single]);
    expect(items.map(i => `${i.title}/${i.field}`)).toEqual([
      "About/title",
      "About/summary",
      "Banner/headline",
    ]);
    expect(items[0].document).toEqual({
      kind: "collection",
      slug: "pages",
      id: "a1",
    });
    expect(items[2].document).toEqual({ kind: "single", slug: "banner" });
  });

  it("names the item after the one being saved, and never the saved one", () => {
    const items = flattenQueueItems([row, single]);
    const current = items[0];
    expect(nextItemAfter(items, current, itemKeyOf(current))).toEqual(items[1]);
    // At the end there is no wrap-around: undefined, and the caller says so.
    expect(nextItemAfter(items, items[2], undefined)).toBeUndefined();
    // A saved field judged gone: next skips it on the list it leaves behind.
    expect(nextItemAfter(items, items[1], itemKeyOf(items[1]))).toEqual(
      items[2]
    );
  });

  it("keeps a field's work that no text the server lists stands for", () => {
    // A translation from before origins were recorded: its field may be out
    // of date, and no text of it is listed, beside a text that is.
    const legacy: QueueDocumentFields = {
      ...row,
      fields: [
        { name: "title", label: "Title", state: "missing" },
        { name: "summary", label: "Summary", state: "mayBeOutOfDate" },
        { name: "slides", label: "Slides", state: "missing" },
      ],
      units: [
        { path: "title", label: "Title", state: "missing" },
        {
          path: "slides#b.caption",
          label: "Slides › Caption",
          state: "missing",
        },
      ],
    };
    expect(
      flattenQueueItems([legacy]).map(i => `${i.field}/${i.state}`)
    ).toEqual([
      "title/missing",
      "slides#b.caption/missing",
      "summary/mayBeOutOfDate",
    ]);
    // A document whose answer lists no text at all keeps every field.
    expect(
      flattenQueueItems([{ ...legacy, units: [] }]).map(i => i.field)
    ).toEqual(["title", "summary", "slides"]);
  });

  it("drops one item and keeps the order", () => {
    const items = flattenQueueItems([row, single]);
    const left = withoutItem(items, itemKeyOf(items[0]));
    expect(left.map(i => i.field)).toEqual(["summary", "headline"]);
    expect(withoutItem(items, "no such key")).toHaveLength(3);
  });

  it("goes on at an item a page asked for after its save lists again, and past one that page predates", () => {
    const items = flattenQueueItems([row, single]);
    // About's title was saved earlier in the run, once two pages were asked.
    const savedBefore = new Map([[itemKeyOf(items[0]), 2]]);
    const saved = "collection:pages:a1#nope";
    // A page asked for after that save lists the field again: the server says
    // it is still work, and it is let go, as the list lets it go.
    expect(
      nextArrivedItem([{ items: [row, single], asked: 3 }], saved, savedBefore)
    ).toEqual(items[0]);
    // A page the save's own count already covers cannot say so: the field
    // stays held, and the one after it is next.
    expect(
      nextArrivedItem([{ items: [row, single], asked: 2 }], saved, savedBefore)
    ).toEqual(items[1]);
    // The field just saved is never next, whatever lists it; and a field
    // saved in no run is asked nothing.
    expect(
      nextArrivedItem(
        [{ items: [row, single], asked: 3 }],
        itemKeyOf(items[0]),
        undefined
      )
    ).toEqual(items[1]);
    // A page with nothing to go on at is followed past.
    expect(
      nextArrivedItem(
        [
          { items: [], asked: 3 },
          { items: [single], asked: 4 },
        ],
        saved,
        undefined
      )
    ).toEqual(items[2]);
  });
});

describe("the queue's address", () => {
  const TARGETS = ["es", "ar"];

  it("refuses the source language, and keeps a language the queue translates into", () => {
    // `en` is the source: nothing is ever missing in it, so its queue would
    // be a confident, meaningless answer.
    expect(queueTargetFrom("en", TARGETS)).toBe("es");
    // The control: falling back every time would ignore every saved link.
    expect(queueTargetFrom("ar", TARGETS)).toBe("ar");
  });

  it("starts at the first language when the URL names none, and has none on a one-language site", () => {
    expect(queueTargetFrom(undefined, TARGETS)).toBe("es");
    expect(queueTargetFrom("en", [])).toBeUndefined();
  });

  it("reads the work a URL names, or all where it names none", () => {
    expect(queueWorkFrom(undefined)).toBe("all");
    expect(queueWorkFrom("outOfDate")).toBe("outOfDate");
    expect(queueWorkFrom("missing")).toBe("missing");
    expect(queueWorkFrom("translated")).toBe("all");
    expect(queueWorkFrom(["missing", "all"])).toBe("missing");
  });

  it("reads a document, and refuses what it cannot read as one", () => {
    const entry = { kind: "collection", slug: "pages", id: "a1" } as const;
    const singleDoc = { kind: "single", slug: "banner" } as const;
    expect(queueDocumentFrom(queueDocumentParam(entry))).toEqual(entry);
    expect(queueDocumentFrom(queueDocumentParam(singleDoc))).toEqual(singleDoc);
    expect(queueDocumentFrom(undefined)).toBeUndefined();
    expect(queueDocumentFrom("collection:pages")).toBeUndefined();
    expect(queueDocumentFrom("single:")).toBeUndefined();
    expect(queueDocumentFrom("widget:pages:1")).toBeUndefined();
  });
});

describe("the screen's verdict about its languages", () => {
  it("tells in flight, failed, and one-language apart", () => {
    expect(
      metadataVerdict({ pending: true, unavailable: false, enabled: false })
    ).toBe("pending");
    expect(
      metadataVerdict({ pending: false, unavailable: true, enabled: false })
    ).toBe("unavailable");
    expect(
      metadataVerdict({ pending: false, unavailable: false, enabled: false })
    ).toBe("single-language");
    expect(
      metadataVerdict({ pending: false, unavailable: false, enabled: true })
    ).toBe("ready");
  });
});

describe("the queue's list", () => {
  const row: QueueDocumentFields = {
    kind: "collection",
    collection: "pages",
    collectionLabel: "Pages",
    id: "a1",
    title: "About",
    updatedAt: "2026-12-06T10:00:00.000Z",
    fields: [{ name: "title", label: "Title", state: "missing" }],
  };

  it("draws a row per field, and hands the clicked one back", async () => {
    const onSelect = vi.fn();
    const { QueueList } = await import("../QueueList");
    renderWithProviders(
      <QueueList
        pages={[{ documents: [row], meta: { total: 1 } }]}
        selected={undefined}
        removedKeys={new Set()}
        isLoading={false}
        isError={false}
        errorMessage={undefined}
        isFetchingNextPage={false}
        hasNextPage={false}
        onLoadMore={() => {}}
        onSelect={onSelect}
      />
    );
    const button = screen.getByRole("button", {
      name: "About, Missing, Pages · Title",
    });
    // The name starts with the words the button shows, read as a reader meets
    // them in the markup: nothing put between them that the page does not
    // hold, and punctuation aside.
    const words = (text: string | null) =>
      (text ?? "")
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
        .toLowerCase();
    const shown = words(button.textContent);
    expect(shown).toBe("about missing pages title");
    expect(words(button.getAttribute("aria-label")).startsWith(shown)).toBe(
      true
    );
    // The state is one of the admin's badges, in a look the badge has: a
    // variant it does not have would draw as plain words.
    expect(
      within(button).getByText("Missing").closest("[data-slot]")
    ).toHaveAttribute("data-slot", "badge.default");
    await userEvent.click(button);
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ field: "title", title: "About" })
    );
  });

  it("says when there is nothing, and hedges it while some source went unchecked", async () => {
    const { QueueList } = await import("../QueueList");
    const nothing = (notConsulted: string[]) => (
      <QueueList
        pages={[{ documents: [], meta: { total: 0, notConsulted } }]}
        selected={undefined}
        removedKeys={new Set()}
        isLoading={false}
        isError={false}
        errorMessage={undefined}
        isFetchingNextPage={false}
        hasNextPage={false}
        onLoadMore={() => {}}
        onSelect={() => {}}
      />
    );
    const view = renderWithProviders(nothing([]));
    expect(screen.getByText("Nothing is left to translate here.")).toBeTruthy();

    // The same list, answered with a source it did not cover: "nothing"
    // narrows, and the claim about everything is gone.
    view.rerender(nothing(["secrets"]));
    expect(screen.getByText(/Not everything was checked/)).toBeTruthy();
    expect(
      screen.getByText(
        /Nothing was found in the sources that could be checked\./
      )
    ).toBeTruthy();
    expect(screen.queryByText("Nothing is left to translate here.")).toBeNull();
  });

  it("offers Load more while the cursor says more is known", async () => {
    const onLoadMore = vi.fn();
    const { QueueList } = await import("../QueueList");
    renderWithProviders(
      <QueueList
        pages={[
          {
            documents: [row],
            meta: { total: 3, nextCursor: "abc" },
          },
        ]}
        selected={undefined}
        removedKeys={new Set()}
        isLoading={false}
        isError={false}
        errorMessage={undefined}
        isFetchingNextPage={false}
        hasNextPage
        onLoadMore={onLoadMore}
        onSelect={() => {}}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(onLoadMore).toHaveBeenCalledOnce();
  });

  it("keeps Load more on a page with no fields that still names a next one", async () => {
    const onLoadMore = vi.fn();
    const { QueueList } = await import("../QueueList");
    renderWithProviders(
      <QueueList
        pages={[
          {
            documents: [],
            meta: { total: 3, nextCursor: "abc" },
          },
        ]}
        selected={undefined}
        removedKeys={new Set()}
        isLoading={false}
        isError={false}
        errorMessage={undefined}
        isFetchingNextPage={false}
        hasNextPage
        onLoadMore={onLoadMore}
        onSelect={() => {}}
      />
    );
    // Not the end of the queue: the next page may hold the work.
    expect(screen.queryByText("Nothing is left to translate here.")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(onLoadMore).toHaveBeenCalledOnce();
  });

  it("keeps the loaded rows where a later page failed, and offers Load more again", async () => {
    const onLoadMore = vi.fn();
    const { QueueList } = await import("../QueueList");
    const failedRead = (pages: Parameters<typeof QueueList>[0]["pages"]) => (
      <QueueList
        pages={pages}
        selected={undefined}
        removedKeys={new Set()}
        isLoading={false}
        isError
        errorMessage="The server didn't answer."
        isFetchingNextPage={false}
        hasNextPage={pages.length > 0}
        onLoadMore={onLoadMore}
        onSelect={() => {}}
      />
    );
    const { unmount } = renderWithProviders(
      failedRead([{ documents: [row], meta: { total: 3, nextCursor: "abc" } }])
    );
    expect(
      screen.getByRole("button", { name: "About, Missing, Pages · Title" })
    ).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(
      /Couldn.t load the queue\. The server didn't answer\./
    );
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(onLoadMore).toHaveBeenCalledOnce();
    unmount();

    // A first read that failed has no rows, and the error stands alone.
    renderWithProviders(failedRead([]));
    expect(screen.getByRole("alert").textContent).toMatch(
      /Couldn.t load the queue\. The server didn't answer\./
    );
    expect(screen.queryByRole("list", { name: "Translation work" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });
});

describe("the queue's item", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, "", "/admin/translations?locale=es");
    branding.value = {
      plugins: [],
      locales: {
        defaultLocale: "en",
        fallback: true,
        locales: [
          { code: "en", label: "English", rtl: false, fallbackLocale: [] },
          { code: "es", label: "Spanish", rtl: false, fallbackLocale: ["en"] },
        ],
      },
    };
    branding.status = { isPending: false, isUnavailable: false };
    reader.update = "allowed";
    reader.readsTranslations = true;
    schemas.collection = COLLECTION;
    schemas.single = undefined;
    api.entryUnits.mockResolvedValue(UNITS);
    api.singleUnits.mockResolvedValue([]);
    api.findByID.mockImplementation(
      (_slug: string, _id: string, read: { everyLanguage?: boolean }) =>
        Promise.resolve(read.everyLanguage ? LIVE : WRITTEN)
    );
    api.update.mockResolvedValue({ item: { ...WRITTEN, _rev: "3.es:2" } });
    review.change.mockResolvedValue({
      available: true,
      sourceLocale: "en",
      before: "About",
      after: "About, changed",
      valueFingerprint: VALUE,
      sourceFingerprint: SOURCE,
    });
    review.keep.mockResolvedValue({});
  });

  it("shows the source beside the field, marks it out of date, and saves one field", async () => {
    const { QueueItem } = await import("../QueueItem");
    const onSaved = vi.fn();
    renderWithProviders(
      <QueueItem
        item={ITEM}
        target={{ code: "es", label: "Spanish", rtl: false }}
        defaultLocale="en"
        onSaved={onSaved}
        onSkipped={() => {}}
        onDirtyChange={() => {}}
      />
    );
    const group = await screen.findByRole("group", { name: "Title" });
    // The source is beside the text being written, and the mark says why the
    // item is here.
    await within(group).findByText("About");
    expect(within(group).getByText("out of date")).toBeTruthy();

    const input = within(group).getByRole("textbox", { name: "Title" });
    await userEvent.clear(input);
    await userEvent.type(input, "Acerca");
    await userEvent.click(
      screen.getByRole("button", { name: "Save and next" })
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    // One changed field, where it came from, and the version it was read at:
    // not the document restated.
    const payloads = api.update.mock.calls.map(([, , payload]) => payload);
    expect(payloads[0]).toMatchObject({
      title: "Acerca",
      _rev: "3.es:1",
      _provenance: { title: { origin: "translated", sourceLocale: "en" } },
    });
    expect(Object.keys(payloads[0])).not.toContain("summary");
  });

  it("names where the text is, heads it with its field, and opens the editor in its language", async () => {
    schemas.collection = {
      ...COLLECTION,
      fields: [
        {
          name: "title",
          type: "text",
          label: "Title",
          admin: { description: "Shown on the page's tab." },
        },
        COLLECTION.fields[1],
      ],
    };
    const { QueueItem } = await import("../QueueItem");
    renderWithProviders(
      <QueueItem
        item={ITEM}
        target={{ code: "es", label: "Spanish", rtl: false }}
        defaultLocale="en"
        onSaved={() => {}}
        onSkipped={() => {}}
        onDirtyChange={() => {}}
      />
    );
    expect(screen.getByText("Pages › About")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Title" })
    ).toBeInTheDocument();
    const group = await screen.findByRole("group", { name: "Title" });
    expect(
      screen.getByRole("link", { name: "Open in the editor" })
    ).toHaveAttribute(
      "href",
      expect.stringContaining(
        translationAddress(ITEM.document, { target: "es" })
      )
    );
    // The note is said once, in the column beside the text, and not under
    // the control as well.
    const column = screen.getByRole("complementary", {
      name: "About this field",
    });
    expect(within(column).getByText("Shown on the page's tab.")).toBeTruthy();
    expect(within(group).queryByText("Shown on the page's tab.")).toBeNull();
  });

  it("writes a text inside a repeater as an item of its own, and saves it with the page's save", async () => {
    const FINGERPRINT = "f".repeat(64);
    schemas.collection = {
      ...COLLECTION,
      fields: [
        ...COLLECTION.fields,
        {
          name: "slides",
          type: "repeater",
          label: "Slides",
          labels: { singular: "Slide", plural: "Slides" },
          fields: [{ name: "caption", type: "text", label: "Caption" }],
        },
      ],
    };
    const slides = (captions: { a: string | null; b: string | null }) => [
      { id: "a", caption: captions.a },
      { id: "b", caption: captions.b },
    ];
    const written = { ...WRITTEN, slides: slides({ a: "Uno", b: null }) };
    const live = {
      ...LIVE,
      slides: written.slides,
      _allLocales: {
        ...LIVE._allLocales,
        slides: {
          en: slides({ a: "One", b: "Two" }),
          es: written.slides,
        },
      },
    };
    api.findByID.mockImplementation(
      (_slug: string, _id: string, read: { everyLanguage?: boolean }) =>
        Promise.resolve(read.everyLanguage ? live : written)
    );
    const caption = (id: string) => ({
      address: [{ field: "slides" }, { row: id }, { field: "caption" }],
      path: `slides#${id}.caption`,
      canEdit: true,
      sources: [
        { locale: "en", value: `Listed ${id}`, fingerprint: FINGERPRINT },
      ],
      suggestion: null,
    });
    api.entryUnits.mockResolvedValue([...UNITS, caption("a"), caption("b")]);
    const { QueueItem } = await import("../QueueItem");
    const onSaved = vi.fn();
    renderWithProviders(
      <QueueItem
        item={{
          ...ITEM,
          field: "slides#b.caption",
          fieldLabel: "Slides › Caption",
          state: "missing",
        }}
        target={{ code: "es", label: "Spanish", rtl: false }}
        defaultLocale="en"
        onSaved={onSaved}
        onSkipped={() => {}}
        onDirtyChange={() => {}}
      />
    );
    // The one text, beside its own source, and no other text of the
    // repeater.
    const text = await screen.findByRole("group", {
      name: "Slide 2, Caption",
    });
    expect(within(text).getByText("Listed b")).toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: "Slide 1, Caption" })
    ).not.toBeInTheDocument();
    await userEvent.type(within(text).getByRole("textbox"), "Dos");
    await userEvent.click(
      screen.getByRole("button", { name: "Save and next" })
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    // The page's save of a text inside a container: the container with that
    // text changed, claimed by the text's own path.
    const payload = api.update.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(payload).toMatchObject({
      slides: slides({ a: "Uno", b: "Dos" }),
      _rev: "3.es:1",
      _provenance: {
        "slides#b.caption": {
          origin: "translated",
          sourceLocale: "en",
          sourceFingerprint: FINGERPRINT,
        },
      },
    });
    expect(Object.keys(payload)).not.toContain("title");
  });

  describe("a text inside a repeater, as its item", () => {
    const FINGERPRINT = "f".repeat(64);
    const slides = (captions: { a?: string | null; b?: string | null }) =>
      Object.entries(captions).map(([id, caption]) => ({ id, caption }));
    const caption = (id: string) => ({
      address: [{ field: "slides" }, { row: id }, { field: "caption" }],
      path: `slides#${id}.caption`,
      canEdit: true,
      sources: [
        { locale: "en", value: `Listed ${id}`, fingerprint: FINGERPRINT },
      ],
      suggestion: null,
    });
    const nestedItem = {
      ...ITEM,
      field: "slides#b.caption",
      fieldLabel: "Slides › Caption",
      state: "missing",
    };
    const serve = (captions: { a?: string | null; b?: string | null }) => {
      const written = { ...WRITTEN, slides: slides(captions) };
      const live = {
        ...LIVE,
        slides: written.slides,
        _allLocales: {
          ...LIVE._allLocales,
          slides: { en: slides({ a: "One", b: "Two" }), es: written.slides },
        },
      };
      api.findByID.mockImplementation(
        (_slug: string, _id: string, read: { everyLanguage?: boolean }) =>
          Promise.resolve(read.everyLanguage ? live : written)
      );
    };
    beforeEach(() => {
      schemas.collection = {
        ...COLLECTION,
        fields: [
          ...COLLECTION.fields,
          {
            name: "slides",
            type: "repeater",
            label: "Slides",
            labels: { singular: "Slide", plural: "Slides" },
            fields: [{ name: "caption", type: "text", label: "Caption" }],
          },
        ],
      };
      serve({ a: "Uno", b: null });
      api.entryUnits.mockResolvedValue([...UNITS, caption("a"), caption("b")]);
    });
    const draw = async (
      onSaved = vi.fn(),
      queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
    ) => {
      const { QueueItem } = await import("../QueueItem");
      renderWithProviders(
        <QueueItem
          item={nestedItem}
          target={{ code: "es", label: "Spanish", rtl: false }}
          defaultLocale="en"
          onSaved={onSaved}
          onSkipped={() => {}}
          onDirtyChange={() => {}}
        />,
        { queryClient }
      );
      const text = await screen.findByRole("group", {
        name: "Slide 2, Caption",
      });
      return within(text).getByRole("textbox");
    };

    it("stays, and says nothing was saved, where a text was typed and put back", async () => {
      const onSaved = vi.fn();
      const box = await draw(onSaved);
      await userEvent.type(box, "Dos");
      await userEvent.clear(box);
      await userEvent.click(
        screen.getByRole("button", { name: "Save and next" })
      );
      expect(
        await screen.findByText(/^Nothing was changed, so nothing was saved/)
      ).toBeInTheDocument();
      expect(onSaved).not.toHaveBeenCalled();
      expect(api.update).not.toHaveBeenCalled();
    });

    it("keeps the words typed where a fresh read no longer lists the text", async () => {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const box = await draw(vi.fn(), queryClient);
      await userEvent.type(box, "Dos");
      // Read again, the units no longer list the repeater's texts.
      api.entryUnits.mockResolvedValue(UNITS);
      await queryClient.invalidateQueries();
      expect(
        await screen.findByText(/no longer lists this text/)
      ).toBeInTheDocument();
      expect(screen.getByDisplayValue("Dos")).toBeInTheDocument();
    });

    it("keeps the words typed where a fresh read finds the repeater emptied", async () => {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const box = await draw(vi.fn(), queryClient);
      await userEvent.type(box, "Dos");
      // Someone else cleared the repeater in every language meanwhile.
      const live = {
        ...LIVE,
        slides: null,
        _allLocales: { ...LIVE._allLocales, slides: { en: null, es: null } },
      };
      api.findByID.mockImplementation(
        (_slug: string, _id: string, read: { everyLanguage?: boolean }) =>
          Promise.resolve(
            read.everyLanguage ? live : { ...WRITTEN, slides: null }
          )
      );
      api.entryUnits.mockResolvedValue(UNITS);
      await queryClient.invalidateQueries();
      expect(
        await screen.findByText(/no longer lists this text/)
      ).toBeInTheDocument();
      expect(screen.getByDisplayValue("Dos")).toBeInTheDocument();
    });

    it("does not move on where Save anyway no longer has the text to write", async () => {
      const { parseApiError } = await import("@admin/lib/api/parseApiError");
      const onSaved = vi.fn();
      api.update.mockRejectedValueOnce(
        parseApiError(
          {
            error: {
              code: "STALE_VERSION",
              message: "The document changed.",
              data: { currentVersion: "3.es:2" },
            },
          },
          409
        )
      );
      const box = await draw(onSaved);
      await userEvent.type(box, "Dos");
      await userEvent.click(
        screen.getByRole("button", { name: "Save and next" })
      );
      // Someone removed the row the text was in, and kept the repeater.
      serve({ a: "Uno" });
      await userEvent.click(
        await screen.findByRole("button", { name: "Save anyway" })
      );
      const replace = await screen
        .findByRole(
          "button",
          { name: "Replace their changes" },
          { timeout: 2000 }
        )
        .catch(() => undefined);
      if (replace !== undefined) await userEvent.click(replace);
      expect(
        await screen.findByText(/wasn.t saved: its row was removed/)
      ).toBeInTheDocument();
      expect(onSaved).not.toHaveBeenCalled();
    });
  });

  it("drops a saved field from its own language's list and no other", async ({
    onTestFinished,
  }) => {
    branding.value = {
      plugins: [],
      locales: {
        defaultLocale: "en",
        fallback: true,
        locales: [
          { code: "en", label: "English", rtl: false, fallbackLocale: [] },
          { code: "es", label: "Spanish", rtl: false, fallbackLocale: ["en"] },
          { code: "fr", label: "French", rtl: false, fallbackLocale: ["en"] },
        ],
      },
    };
    // Every language's queue holds the same field, as it does before anyone
    // translates it.
    const { protectedApi } = await import("@admin/lib/api/protectedApi");
    const realGet = protectedApi.get;
    const queuePage = {
      items: [
        {
          kind: "collection",
          collection: "pages",
          collectionLabel: "Pages",
          id: "a1",
          title: "About",
          updatedAt: "2026-12-06T10:00:00.000Z",
          fields: [{ name: "title", label: "Title", state: "missing" }],
        },
      ],
      meta: { total: 1, limit: 50 },
    };
    // Once it is saved in Spanish, the Spanish answer no longer lists it.
    const savedInSpanish = (path: string) =>
      path.includes("locale=es") && api.update.mock.calls.length > 0;
    const get = vi
      .spyOn(protectedApi, "get")
      .mockImplementation(
        <T,>(path: string): Promise<T> =>
          path.startsWith("/translations/fields")
            ? Promise.resolve(
                (savedInSpanish(path)
                  ? { items: [], meta: { total: 0, limit: 50 } }
                  : queuePage) as T
              )
            : realGet<T>(path)
      );
    onTestFinished(() => get.mockRestore());
    const { TranslationQueue } = await import("../TranslationQueue");
    const view = renderWithProviders(
      <TranslationQueue
        localeParam="es"
        work="missing"
        documentParam={{ kind: "collection", slug: "pages", id: "a1" }}
        fieldParam="title"
      />
    );
    const listed = { name: "About, Missing, Pages · Title" };
    const group = await screen.findByRole("group", { name: "Title" });
    const input = within(group).getByRole("textbox", { name: "Title" });
    await userEvent.clear(input);
    await userEvent.type(input, "Acerca");
    await userEvent.click(
      screen.getByRole("button", { name: "Save and next" })
    );
    // Saved in Spanish: the Spanish list no longer offers it.
    await waitFor(() =>
      expect(screen.queryByRole("button", listed)).toBeNull()
    );

    view.rerender(
      <TranslationQueue
        localeParam="fr"
        work="missing"
        documentParam={undefined}
        fieldParam={undefined}
      />
    );
    // Still missing in French, so the French list still offers it.
    expect(await screen.findByRole("button", listed)).toBeTruthy();
  });

  it("keeps the item, and says so, where Save and next found nothing changed", async () => {
    const { QueueItem } = await import("../QueueItem");
    const onSaved = vi.fn();
    renderWithProviders(
      <QueueItem
        item={ITEM}
        target={{ code: "es", label: "Spanish", rtl: false }}
        defaultLocale="en"
        onSaved={onSaved}
        onSkipped={() => {}}
        onDirtyChange={() => {}}
      />
    );
    await screen.findByRole("group", { name: "Title" });
    await userEvent.click(
      screen.getByRole("button", { name: "Save and next" })
    );
    // Nothing was sent, so the out-of-date field is still out of date: the
    // run must not drop it.
    await screen.findByText(/Nothing was changed, so nothing was saved/);
    expect(api.update).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("moves on where Save anyway's save takes", async () => {
    const { parseApiError } = await import("@admin/lib/api/parseApiError");
    const { QueueItem } = await import("../QueueItem");
    const onSaved = vi.fn();
    // Someone saved the document after it was read: the first save is
    // refused, and the one made over theirs is stored.
    api.update.mockRejectedValueOnce(
      parseApiError(
        {
          error: {
            code: "STALE_VERSION",
            message: "The document changed.",
            data: { currentVersion: "3.es:2" },
          },
        },
        409
      )
    );
    renderWithProviders(
      <QueueItem
        item={ITEM}
        target={{ code: "es", label: "Spanish", rtl: false }}
        defaultLocale="en"
        onSaved={onSaved}
        onSkipped={() => {}}
        onDirtyChange={() => {}}
      />
    );
    const group = await screen.findByRole("group", { name: "Title" });
    const input = within(group).getByRole("textbox", { name: "Title" });
    await userEvent.clear(input);
    await userEvent.type(input, "Acerca");
    await userEvent.click(
      screen.getByRole("button", { name: "Save and next" })
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Save anyway" })
    );
    // Refused, and nothing chosen yet: the run waits.
    expect(onSaved).not.toHaveBeenCalled();
    await userEvent.click(
      await screen.findByRole("button", { name: "Replace their changes" })
    );
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(2));
    expect(api.update.mock.calls[1]?.[2]).toMatchObject({
      title: "Acerca",
      _overwrite: true,
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
  });

  it("offers the page's review under an out-of-date field, and a kept translation moves the run on", async () => {
    const { QueueItem } = await import("../QueueItem");
    const onSaved = vi.fn();
    renderWithProviders(
      <QueueItem
        item={ITEM}
        target={{ code: "es", label: "Spanish", rtl: false }}
        defaultLocale="en"
        onSaved={onSaved}
        onSkipped={() => {}}
        onDirtyChange={() => {}}
      />
    );
    const group = await screen.findByRole("group", { name: "Title" });
    const toggle = within(group).getByRole("button", {
      name: "What changed: Title",
    });
    // Nothing is read of the source until the review is opened.
    expect(review.change).not.toHaveBeenCalled();
    await userEvent.click(toggle);
    await screen.findByRole("group", { name: "Out of date: Title" });
    expect(review.change).toHaveBeenCalledWith({
      document: ITEM.document,
      locale: "es",
      field: "title",
    });

    // The translation is still right: kept as it stands, with no edit made
    // for it, and marked reviewed against what was shown.
    await userEvent.click(
      screen.getByRole("button", { name: "Keep current: Title" })
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(review.keep).toHaveBeenCalledWith(
      { document: ITEM.document, locale: "es", field: "title" },
      { valueFingerprint: VALUE, sourceFingerprint: SOURCE }
    );
    expect(api.update).not.toHaveBeenCalled();
  });

  it("keeps the item for words typed while Keep current was on its way", async () => {
    const { QueueItem } = await import("../QueueItem");
    const onSaved = vi.fn();
    // The request that marks the translation reviewed answers once the test
    // lets it, as a slow one would.
    let answered: () => void = () => {};
    review.keep.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          answered = resolve;
        })
    );
    renderWithProviders(
      <QueueItem
        item={ITEM}
        target={{ code: "es", label: "Spanish", rtl: false }}
        defaultLocale="en"
        onSaved={onSaved}
        onSkipped={() => {}}
        onDirtyChange={() => {}}
      />
    );
    const group = await screen.findByRole("group", { name: "Title" });
    await userEvent.click(
      within(group).getByRole("button", { name: "What changed: Title" })
    );
    await screen.findByRole("group", { name: "Out of date: Title" });
    await userEvent.click(
      screen.getByRole("button", { name: "Keep current: Title" })
    );
    await waitFor(() => expect(review.keep).toHaveBeenCalledOnce());
    // The field stays editable while the request is on its way, and the
    // translator goes on typing into it.
    const input = within(group).getByRole("textbox", { name: "Title" });
    await userEvent.type(input, " más");
    await screen.findByText(
      "You've changed this translation. Saving it marks it up to date."
    );

    // Kept, and the document read again for it.
    const reads = api.findByID.mock.calls.length;
    answered();
    await waitFor(() =>
      expect(api.findByID.mock.calls.length).toBeGreaterThan(reads)
    );
    await new Promise(resolve => setTimeout(resolve, 100));
    // The run stays: the words typed since are not saved.
    expect(onSaved).not.toHaveBeenCalled();
    expect(input).toHaveValue("Sobre más");
  });

  it("offers no review under a field that is not out of date", async () => {
    api.entryUnits.mockResolvedValue([
      { ...UNITS[0], outOfDate: false },
      UNITS[1],
    ]);
    const { QueueItem } = await import("../QueueItem");
    renderWithProviders(
      <QueueItem
        item={ITEM}
        target={{ code: "es", label: "Spanish", rtl: false }}
        defaultLocale="en"
        onSaved={() => {}}
        onSkipped={() => {}}
        onDirtyChange={() => {}}
      />
    );
    const group = await screen.findByRole("group", { name: "Title" });
    expect(
      within(group).queryByRole("button", { name: "What changed: Title" })
    ).toBeNull();
  });

  it("offers a reader who may not write no way to keep the translation", async () => {
    reader.update = "refused";
    const { QueueItem } = await import("../QueueItem");
    const onSaved = vi.fn();
    renderWithProviders(
      <QueueItem
        item={ITEM}
        target={{ code: "es", label: "Spanish", rtl: false }}
        defaultLocale="en"
        onSaved={onSaved}
        onSkipped={() => {}}
        onDirtyChange={() => {}}
      />
    );
    const group = await screen.findByRole("group", { name: "Title" });
    await userEvent.click(
      within(group).getByRole("button", { name: "What changed: Title" })
    );
    await screen.findByRole("group", { name: "Out of date: Title" });
    expect(
      screen.queryByRole("button", { name: "Keep current: Title" })
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit: Title" })).toBeNull();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("offers no save for a field the server says may not be changed, and keeps Skip", async () => {
    // The document may be changed; this one field may not.
    api.entryUnits.mockResolvedValue([
      { ...UNITS[0], canEdit: false },
      UNITS[1],
    ]);
    const { QueueItem } = await import("../QueueItem");
    renderWithProviders(
      <QueueItem
        item={ITEM}
        target={{ code: "es", label: "Spanish", rtl: false }}
        defaultLocale="en"
        onSaved={() => {}}
        onSkipped={() => {}}
        onDirtyChange={() => {}}
      />
    );
    await screen.findByRole("group", { name: "Title" });
    const button = (name: string) =>
      screen.getByRole("button", { name }) as HTMLButtonElement;
    expect(button("Save and next").disabled).toBe(true);
    expect(button("Skip").disabled).toBe(false);
  });

  it("keeps the words typed where a read fails again over one already answered", async ({
    onTestFinished,
  }) => {
    onTestFinished(() => {
      schemas.error = null;
    });
    const { QueueItem } = await import("../QueueItem");
    const item = () => (
      <QueueItem
        item={ITEM}
        target={{ code: "es", label: "Spanish", rtl: false }}
        defaultLocale="en"
        onSaved={() => {}}
        onSkipped={() => {}}
        onDirtyChange={() => {}}
      />
    );
    const view = renderWithProviders(item());
    const group = await screen.findByRole("group", { name: "Title" });
    const input = within(group).getByRole("textbox", { name: "Title" });
    await userEvent.clear(input);
    await userEvent.type(input, "Acerca");

    // The collection is read again and that read fails; the last one stays.
    schemas.error = new Error("The server didn't answer.");
    view.rerender(item());
    expect(await screen.findByText(/from the last read/)).toBeTruthy();
    expect(screen.getByDisplayValue("Acerca")).toBeTruthy();
  });

  it("offers no save to a reader who may only look, and says so", async () => {
    reader.update = "refused";
    const { QueueItem } = await import("../QueueItem");
    renderWithProviders(
      <QueueItem
        item={ITEM}
        target={{ code: "es", label: "Spanish", rtl: false }}
        defaultLocale="en"
        onSaved={() => {}}
        onSkipped={() => {}}
        onDirtyChange={() => {}}
      />
    );
    await screen.findByRole("group", { name: "Title" });
    expect(screen.getByText(/view this, but not change it/)).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Save and next",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
  });

  it("goes on to the next page's first field when the loaded items run out", async ({
    onTestFinished,
  }) => {
    // Two pages of one document each: the second only by the first's cursor.
    const queuePage = (id: string, title: string, nextCursor?: string) => ({
      items: [
        {
          kind: "collection",
          collection: "pages",
          collectionLabel: "Pages",
          id,
          title,
          updatedAt: "2026-12-06T10:00:00.000Z",
          fields: [{ name: "title", label: "Title", state: "outOfDate" }],
        },
      ],
      meta: {
        total: 2,
        limit: 50,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      },
    });
    const { protectedApi } = await import("@admin/lib/api/protectedApi");
    const realGet = protectedApi.get;
    const get = vi
      .spyOn(protectedApi, "get")
      .mockImplementation(
        <T,>(path: string): Promise<T> =>
          path.startsWith("/translations/fields")
            ? Promise.resolve(
                (path.includes("cursor=next")
                  ? queuePage("a2", "Contact")
                  : queuePage("a1", "About", "next")) as T
              )
            : realGet<T>(path)
      );
    onTestFinished(() => get.mockRestore());
    const { TranslationQueue } = await import("../TranslationQueue");
    renderWithProviders(
      <TranslationQueue
        localeParam="es"
        work="outOfDate"
        documentParam={{ kind: "collection", slug: "pages", id: "a1" }}
        fieldParam="title"
      />
    );
    const group = await screen.findByRole("group", { name: "Title" });
    const input = within(group).getByRole("textbox", { name: "Title" });
    await userEvent.clear(input);
    await userEvent.type(input, "Acerca");
    await userEvent.click(
      screen.getByRole("button", { name: "Save and next" })
    );
    // The saved field was the last one loaded; the run carries on with the
    // next page's first field rather than ending. Asked of the move the screen
    // makes: the item's unsaved-changes guard owns the history writes here,
    // and the screen reads its selection from its props, not the address.
    await waitFor(
      () =>
        expect(navigation.setSearchParams).toHaveBeenCalledWith({
          document: "collection:pages:a2",
          field: "title",
        }),
      { timeout: 5000 }
    );
    // The control: the run did not end there.
    expect(navigation.setSearchParams).not.toHaveBeenCalledWith({
      document: null,
      field: null,
    });
  });

  it("goes on to an item a page asked for after an earlier save lists again, though that save held it", async ({
    onTestFinished,
  }) => {
    const document = (id: string, title: string) => ({
      kind: "collection",
      collection: "pages",
      collectionLabel: "Pages",
      id,
      title,
      updatedAt: "2026-12-06T10:00:00.000Z",
      fields: [{ name: "title", label: "Title", state: "outOfDate" }],
    });
    const page = (
      items: ReturnType<typeof document>[],
      nextCursor?: string
    ) => ({
      items,
      meta: {
        total: 3,
        limit: 50,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      },
    });
    // About's title is saved first: the first page, asked for again after
    // that save, no longer lists it, so it stays held off the list. Contact's
    // is saved next, which asks for the second page: that lists About again,
    // still work, and Deals after it.
    let saved = 0;
    api.update.mockImplementation(() => {
      saved += 1;
      return Promise.resolve({ item: { ...WRITTEN, _rev: "3.es:2" } });
    });
    const { protectedApi } = await import("@admin/lib/api/protectedApi");
    const realGet = protectedApi.get;
    const get = vi
      .spyOn(protectedApi, "get")
      .mockImplementation(
        <T,>(path: string): Promise<T> =>
          !path.startsWith("/translations/fields")
            ? realGet<T>(path)
            : Promise.resolve(
                (path.includes("cursor=next")
                  ? page([document("a1", "About"), document("a3", "Deals")])
                  : saved === 0
                    ? page(
                        [document("a1", "About"), document("a2", "Contact")],
                        "next"
                      )
                    : page([document("a2", "Contact")], "next")) as T
              )
      );
    onTestFinished(() => get.mockRestore());
    const { TranslationQueue } = await import("../TranslationQueue");
    const view = renderWithProviders(
      <TranslationQueue
        localeParam="es"
        work="outOfDate"
        documentParam={{ kind: "collection", slug: "pages", id: "a1" }}
        fieldParam="title"
      />
    );
    let group = await screen.findByRole("group", { name: "Title" });
    await userEvent.type(
      within(group).getByRole("textbox", { name: "Title" }),
      " (1)"
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Save and next" })
    );
    await waitFor(() => expect(api.update).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(
        screen.queryByRole("button", {
          name: "About, Out of date, Pages · Title",
        })
      ).toBeNull()
    );

    view.rerender(
      <TranslationQueue
        localeParam="es"
        work="outOfDate"
        documentParam={{ kind: "collection", slug: "pages", id: "a2" }}
        fieldParam="title"
      />
    );
    group = await screen.findByRole("group", { name: "Title" });
    await waitFor(() =>
      expect(within(group).getByRole("textbox", { name: "Title" })).toHaveValue(
        "Sobre"
      )
    );
    await userEvent.type(
      within(group).getByRole("textbox", { name: "Title" }),
      " (2)"
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Save and next" })
    );
    // The second page lists About again, asked for after its save: it is the
    // next item, not one the earlier hold skips in favour of Deals.
    await waitFor(
      () =>
        expect(navigation.setSearchParams).toHaveBeenCalledWith({
          document: "collection:pages:a1",
          field: "title",
        }),
      { timeout: 5000 }
    );
    expect(navigation.setSearchParams).not.toHaveBeenCalledWith({
      document: "collection:pages:a3",
      field: "title",
    });
  });

  it("keeps the item where a save was refused for its own rules", async () => {
    const { QueueItem } = await import("../QueueItem");
    const onSaved = vi.fn();
    api.update.mockRejectedValue({
      response: {
        status: 400,
        data: {
          errors: [{ path: "title", code: "invalid", message: "Too long." }],
        },
      },
    });
    renderWithProviders(
      <QueueItem
        item={ITEM}
        target={{ code: "es", label: "Spanish", rtl: false }}
        defaultLocale="en"
        onSaved={onSaved}
        onSkipped={() => {}}
        onDirtyChange={() => {}}
      />
    );
    const group = await screen.findByRole("group", { name: "Title" });
    const input = within(group).getByRole("textbox", { name: "Title" });
    await userEvent.clear(input);
    await userEvent.type(input, "Acerca");
    await userEvent.click(
      screen.getByRole("button", { name: "Save and next" })
    );
    // The save did not take, so the run does not advance.
    await waitFor(() => expect(api.update).toHaveBeenCalledOnce());
    expect(onSaved).not.toHaveBeenCalled();
  });

  it.each([
    ["a container of texts", "intro", "Introduction"],
    ["a field with an editor of its own", "layout", "Layout"],
  ])(
    "sends %s to the translation page, with no editor and no save",
    async (_kind, field, fieldLabel) => {
      schemas.collection = {
        ...COLLECTION,
        fields: [
          ...COLLECTION.fields,
          {
            name: "intro",
            type: "group",
            label: "Introduction",
            fields: [{ name: "lead", type: "textarea", label: "Lead" }],
          },
          { name: "layout", type: "blocks", label: "Layout" },
        ],
      };
      const served = {
        ...LIVE,
        _allLocales: {
          ...LIVE._allLocales,
          intro: { en: { lead: "Lead in English" }, es: null },
          layout: { en: { nodes: [] }, es: null },
        },
      };
      api.findByID.mockImplementation(
        (_slug: string, _id: string, read: { everyLanguage?: boolean }) =>
          Promise.resolve(read.everyLanguage ? served : WRITTEN)
      );
      const { QueueItem } = await import("../QueueItem");
      const onSkipped = vi.fn();
      renderWithProviders(
        <QueueItem
          item={{ ...ITEM, field, fieldLabel, state: "missing" }}
          target={{ code: "es", label: "Spanish", rtl: false }}
          defaultLocale="en"
          onSaved={() => {}}
          onSkipped={onSkipped}
          onDirtyChange={() => {}}
        />
      );
      const open = await screen.findByRole("link", {
        name: "Open on the translation page",
      });
      expect(open.getAttribute("href")).toBe(
        "/admin/translations/collections/pages/a1?locale=es"
      );
      expect(
        screen.queryByRole("button", { name: "Save and next" })
      ).toBeNull();
      expect(screen.queryByText(/isn.t one you can read here/)).toBeNull();

      await userEvent.click(screen.getByRole("button", { name: "Skip" }));
      expect(onSkipped).toHaveBeenCalledOnce();
      expect(api.update).not.toHaveBeenCalled();
    }
  );

  it("writes another language in a form of its own, not over the words typed in the last", async () => {
    branding.value = {
      plugins: [],
      locales: {
        defaultLocale: "en",
        fallback: true,
        locales: [
          { code: "en", label: "English", rtl: false, fallbackLocale: [] },
          { code: "es", label: "Spanish", rtl: false, fallbackLocale: ["en"] },
          { code: "fr", label: "French", rtl: false, fallbackLocale: ["en"] },
        ],
      },
    };
    const french = {
      ...WRITTEN,
      title: "Qui sommes-nous",
      _rev: "3.fr:1",
      _translations: { en: PUBLISHED, fr: PUBLISHED },
    };
    api.findByID.mockImplementation(
      (
        _slug: string,
        _id: string,
        read: { everyLanguage?: boolean; locale?: string }
      ) =>
        Promise.resolve(
          read.everyLanguage ? LIVE : read.locale === "fr" ? french : WRITTEN
        )
    );
    // Reads are kept once nothing shows them, as the admin keeps them, so a
    // language gone back to is drawn at once from what was read before.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const { QueueItem } = await import("../QueueItem");
    const itemIn = (code: string, label: string) => (
      <QueueItem
        item={ITEM}
        target={{ code, label, rtl: false }}
        defaultLocale="en"
        onSaved={() => {}}
        onSkipped={() => {}}
        onDirtyChange={() => {}}
      />
    );
    const view = renderWithProviders(itemIn("es", "Spanish"), { queryClient });
    await screen.findByDisplayValue("Sobre");
    // French once and back, so both languages' reads are held.
    view.rerender(itemIn("fr", "French"));
    await screen.findByDisplayValue("Qui sommes-nous");
    view.rerender(itemIn("es", "Spanish"));
    const input = await screen.findByDisplayValue("Sobre");
    await userEvent.clear(input);
    await userEvent.type(input, "Acerca");

    // The Spanish words are not carried into French, where a save would
    // write them.
    view.rerender(itemIn("fr", "French"));
    expect(await screen.findByDisplayValue("Qui sommes-nous")).toBeTruthy();
    expect(screen.queryByDisplayValue("Acerca")).toBeNull();
  });

  it("keeps the field being written when a refresh takes it off the list, then goes on at the list's first item", async ({
    onTestFinished,
  }) => {
    const queuePage = (id: string, title: string) => ({
      items: [
        {
          kind: "collection",
          collection: "pages",
          collectionLabel: "Pages",
          id,
          title,
          updatedAt: "2026-12-06T10:00:00.000Z",
          fields: [{ name: "title", label: "Title", state: "outOfDate" }],
        },
      ],
      meta: { total: 1, limit: 50 },
    });
    // The server's answer, until someone else saves the field being written.
    let answer = queuePage("a1", "About");
    const { protectedApi } = await import("@admin/lib/api/protectedApi");
    const realGet = protectedApi.get;
    const get = vi
      .spyOn(protectedApi, "get")
      .mockImplementation(
        <T,>(path: string): Promise<T> =>
          path.startsWith("/translations/fields")
            ? Promise.resolve(answer as T)
            : realGet<T>(path)
      );
    onTestFinished(() => get.mockRestore());
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { TranslationQueue } = await import("../TranslationQueue");
    renderWithProviders(
      <TranslationQueue
        localeParam="es"
        work="outOfDate"
        documentParam={{ kind: "collection", slug: "pages", id: "a1" }}
        fieldParam="title"
      />,
      { queryClient }
    );
    const group = await screen.findByRole("group", { name: "Title" });
    const input = within(group).getByRole("textbox", { name: "Title" });
    await userEvent.clear(input);
    await userEvent.type(input, "Acerca");

    // Someone else saved the field, and a refresh in the background brings
    // the list without it.
    answer = queuePage("a2", "Contact");
    void queryClient.invalidateQueries({ queryKey: ["translations", "queue"] });
    await screen.findByRole("button", {
      name: "Contact, Out of date, Pages · Title",
    });
    expect(
      screen.queryByRole("button", {
        name: "About, Out of date, Pages · Title",
      })
    ).toBeNull();
    // The words typed are still there, unsaved.
    expect(screen.getByDisplayValue("Acerca")).toBeTruthy();

    // Saved, the run goes on at the list's first item: the field just saved
    // has no place left in the list's order to go forward from.
    await userEvent.click(
      screen.getByRole("button", { name: "Save and next" })
    );
    await waitFor(() =>
      expect(navigation.setSearchParams).toHaveBeenCalledWith({
        document: "collection:pages:a2",
        field: "title",
      })
    );
    expect(api.update).toHaveBeenCalledOnce();
  });

  it("lists a saved field again once an answer asked after the save says it is still work", async ({
    onTestFinished,
  }) => {
    const queuePage = (state: string) => ({
      items: [
        {
          kind: "collection",
          collection: "pages",
          collectionLabel: "Pages",
          id: "a1",
          title: "About",
          updatedAt: "2026-12-06T10:00:00.000Z",
          fields: [{ name: "title", label: "Title", state }],
        },
      ],
      meta: { total: 1, limit: 50 },
    });
    // Before the save the field is out of date. The save clears it, so the
    // answers asked after it list the field as missing, and they are held
    // until the test lets them through.
    let saved = false;
    const held: (() => void)[] = [];
    api.update.mockImplementation(() => {
      saved = true;
      return Promise.resolve({ item: { ...WRITTEN, _rev: "3.es:2" } });
    });
    const { protectedApi } = await import("@admin/lib/api/protectedApi");
    const realGet = protectedApi.get;
    const get = vi.spyOn(protectedApi, "get").mockImplementation(
      <T,>(path: string): Promise<T> =>
        !path.startsWith("/translations/fields")
          ? realGet<T>(path)
          : saved
            ? new Promise<T>(resolve => {
                held.push(() => resolve(queuePage("missing") as T));
              })
            : Promise.resolve(queuePage("outOfDate") as T)
    );
    onTestFinished(() => get.mockRestore());
    const { TranslationQueue } = await import("../TranslationQueue");
    renderWithProviders(
      <TranslationQueue
        localeParam="es"
        work="all"
        documentParam={{ kind: "collection", slug: "pages", id: "a1" }}
        fieldParam="title"
      />
    );
    const group = await screen.findByRole("group", { name: "Title" });
    await userEvent.clear(
      within(group).getByRole("textbox", { name: "Title" })
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Save and next" })
    );

    // The answer from before the save still lists the field, and it stays
    // off the list while the next answer is on its way.
    await waitFor(() => expect(held.length).toBeGreaterThan(0));
    expect(
      screen.queryByRole("button", {
        name: "About, Out of date, Pages · Title",
      })
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "About, Missing, Pages · Title" })
    ).toBeNull();

    // The answer asked after the save lists it as missing: it is back.
    for (const answer of held) answer();
    expect(
      await screen.findByRole("button", {
        name: "About, Missing, Pages · Title",
      })
    ).toBeTruthy();
  });

  it("follows the cursor past a page with no fields to the next field", async ({
    onTestFinished,
  }) => {
    // Three pages: one field, then a page whose documents the server dropped
    // after choosing them, then the next field.
    const queuePage = (
      documents: { id: string; title: string }[],
      nextCursor?: string
    ) => ({
      items: documents.map(({ id, title }) => ({
        kind: "collection",
        collection: "pages",
        collectionLabel: "Pages",
        id,
        title,
        updatedAt: "2026-12-06T10:00:00.000Z",
        fields: [{ name: "title", label: "Title", state: "outOfDate" }],
      })),
      meta: {
        total: 2,
        limit: 50,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      },
    });
    const { protectedApi } = await import("@admin/lib/api/protectedApi");
    const realGet = protectedApi.get;
    const get = vi
      .spyOn(protectedApi, "get")
      .mockImplementation(
        <T,>(path: string): Promise<T> =>
          !path.startsWith("/translations/fields")
            ? realGet<T>(path)
            : Promise.resolve(
                (path.includes("cursor=second")
                  ? queuePage([], "third")
                  : path.includes("cursor=third")
                    ? queuePage([{ id: "a2", title: "Contact" }])
                    : queuePage([{ id: "a1", title: "About" }], "second")) as T
              )
      );
    onTestFinished(() => get.mockRestore());
    const { TranslationQueue } = await import("../TranslationQueue");
    renderWithProviders(
      <TranslationQueue
        localeParam="es"
        work="outOfDate"
        documentParam={{ kind: "collection", slug: "pages", id: "a1" }}
        fieldParam="title"
      />
    );
    const group = await screen.findByRole("group", { name: "Title" });
    const input = within(group).getByRole("textbox", { name: "Title" });
    await userEvent.clear(input);
    await userEvent.type(input, "Acerca");
    await userEvent.click(
      screen.getByRole("button", { name: "Save and next" })
    );
    // The empty page did not end the run: it went on to the third page's
    // field.
    await waitFor(
      () =>
        expect(navigation.setSearchParams).toHaveBeenCalledWith({
          document: "collection:pages:a2",
          field: "title",
        }),
      { timeout: 5000 }
    );
    expect(navigation.setSearchParams).not.toHaveBeenCalledWith({
      document: null,
      field: null,
    });
  });
});

describe("a queue item for a translator who may read only the language they write", () => {
  /** Spanish as the server answers it for them: no other language's state. */
  const OWN = { ...WRITTEN, _translations: undefined };
  const sent = () => api.update.mock.calls[0]?.[2] as Record<string, unknown>;

  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, "", "/admin/translations?locale=es");
    branding.value = {
      plugins: [],
      locales: {
        defaultLocale: "en",
        fallback: true,
        locales: [
          { code: "en", label: "English", rtl: false, fallbackLocale: [] },
          { code: "es", label: "Spanish", rtl: false, fallbackLocale: ["en"] },
        ],
      },
    };
    branding.status = { isPending: false, isUnavailable: false };
    reader.update = "allowed";
    reader.readsTranslations = false;
    schemas.collection = COLLECTION;
    // The read of every language is refused them.
    api.findByID.mockImplementation(
      (_slug: string, _id: string, read: { everyLanguage?: boolean }) =>
        read.everyLanguage
          ? Promise.reject(
              parseApiError(
                { error: { code: "FORBIDDEN", message: "You may not." } },
                403
              )
            )
          : Promise.resolve(OWN)
    );
    api.update.mockResolvedValue({ item: { ...OWN, _rev: "3.es:2" } });
  });

  /** Opens the item's field, changes it and saves; what was sent. */
  async function changeAndSave(onSaved: () => void): Promise<void> {
    const { QueueItem } = await import("../QueueItem");
    renderWithProviders(
      <QueueItem
        item={ITEM}
        target={{ code: "es", label: "Spanish", rtl: false }}
        defaultLocale="en"
        onSaved={onSaved}
        onSkipped={() => {}}
        onDirtyChange={() => {}}
      />
    );
    // Opens on the language's own read: the refusal is their access, not a
    // read that failed.
    const group = await screen.findByRole("group", { name: "Title" });
    const input = within(group).getByRole("textbox", { name: "Title" });
    expect(input).toHaveValue("Sobre");
    expect(screen.queryByText("You may not.")).toBeNull();
    await userEvent.clear(input);
    await userEvent.type(input, "Acerca");
    await userEvent.click(
      screen.getByRole("button", { name: "Save and next" })
    );
    await waitFor(() => expect(api.update).toHaveBeenCalledOnce());
  }

  it("says of a saved text what the list says of its source", async () => {
    // The list names the source they may read the title from.
    api.entryUnits.mockResolvedValue([
      {
        address: [{ field: "title" }],
        path: "title",
        canEdit: true,
        sources: [{ locale: "en", value: "About", fingerprint: "f1" }],
      },
    ]);
    const onSaved = vi.fn();
    await changeAndSave(onSaved);
    expect(sent()).toMatchObject({
      title: "Acerca",
      _provenance: {
        title: {
          origin: "translated",
          sourceLocale: "en",
          sourceFingerprint: "f1",
        },
      },
    });
    // Saved, the run moves on as from any item.
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
  });

  it("writes a text the list names no source of as original content", async () => {
    api.entryUnits.mockResolvedValue([
      {
        address: [{ field: "title" }],
        path: "title",
        canEdit: true,
        sources: [],
      },
    ]);
    await changeAndSave(() => {});
    expect(sent()).toMatchObject({
      _provenance: { title: { origin: "original" } },
    });
  });

  it("claims nothing of a text the list does not name, whose sources it cannot know", async () => {
    api.entryUnits.mockResolvedValue([]);
    await changeAndSave(() => {});
    expect(sent()).not.toHaveProperty("_provenance");
  });
});
