/**
 * When the editor's document is merged with its stored links.
 *
 * The populated read and the depth-0 read are separate requests, and the form
 * resets whenever the document it is handed changes. A merge of two reads that
 * describe different moments would put a link back that a save just removed,
 * and the form would be reset to it. These cases drive the two reads through
 * the states a save and a refetch produce and assert what the editor is handed.
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";

/** The keys of the saves in flight, matched by prefix as React Query does. */
const { mutating } = vi.hoisted(() => ({
  mutating: { keys: [] as unknown[][] },
}));

vi.mock("@tanstack/react-query", async importOriginal => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useIsMutating: ({ mutationKey }: { mutationKey: unknown[] }) =>
    mutating.keys.filter(key =>
      mutationKey.every((part, index) => key[index] === part)
    ).length,
}));

import { parseApiError } from "@admin/lib/api/parseApiError";
import { RESTRICTED_REFERENCE } from "@admin/lib/form/stored-references";

import { useWithStoredReferences } from "../useStoredReferences";

type Doc = Record<string, unknown>;

/** The document's own query key, as the page passes it. */
const DOCUMENT = ["entries", "detail", "posts", "e"];

const FIELDS = [
  { name: "pages", type: "relationship", relationTo: "pages", hasMany: true },
] as never[];

/** A field group with a link that may name several collections. */
const LINKED_FIELDS = [
  {
    name: "card",
    type: "fieldGroup",
    fieldGroup: "card",
    componentFields: [
      { name: "link", type: "relationship", relationTo: ["pages", "notes"] },
    ],
  },
] as never[];

const pageA = { id: "a", title: "Page A" };

/** A query result as the hook reads one. */
function read(
  data: Doc | undefined,
  {
    isFetching = false,
    refetch = vi.fn(),
    error = null as Error | null,
    dataUpdatedAt = 0,
  } = {}
) {
  return {
    data,
    isFetching,
    error,
    dataUpdatedAt,
    refetch,
  } as never;
}

const populatedV1 = { id: "e", updatedAt: "v1", pages: [pageA] };
const storedV1 = { id: "e", updatedAt: "v1", pages: ["a", "hidden"] };

describe("useWithStoredReferences", () => {
  beforeEach(() => {
    mutating.keys = [];
  });

  it("is loading until both reads have arrived, then hands over the merge", () => {
    const { result, rerender } = renderHook(
      (props: { stored: Doc | undefined }) =>
        useWithStoredReferences({
          fields: FIELDS,
          documentKey: DOCUMENT,
          populated: read(populatedV1),
          stored: read(props.stored),
          scope: "e",
        }),
      { initialProps: { stored: undefined as Doc | undefined } }
    );
    expect(result.current).toMatchObject({
      document: undefined,
      isLoading: true,
    });

    rerender({ stored: storedV1 });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.document?.pages).toEqual([
      pageA,
      { id: "hidden", [RESTRICTED_REFERENCE]: true },
    ]);
  });

  it("keeps the last merge while a save is in flight", () => {
    // A save writes its payload into the populated read at once, before the
    // server answers: same version, and without the link the editor removed,
    // while the depth-0 read still lists it.
    const optimistic = { id: "e", updatedAt: "v1", pages: [] };
    const { result, rerender } = renderHook(
      (props: { populated: never }) =>
        useWithStoredReferences({
          fields: FIELDS,
          documentKey: DOCUMENT,
          populated: props.populated,
          stored: read(storedV1),
          scope: "e",
        }),
      { initialProps: { populated: read(populatedV1) } }
    );
    const first = result.current.document;

    mutating.keys = [[...DOCUMENT, "update"]];
    rerender({ populated: read(optimistic) });
    expect(result.current.document).toBe(first);
  });

  it("is not held back by a save of another document", () => {
    mutating.keys = [["entries", "detail", "posts", "other", "update"]];
    const { result } = renderHook(() =>
      useWithStoredReferences({
        fields: FIELDS,
        documentKey: DOCUMENT,
        populated: read(populatedV1),
        stored: read(storedV1),
        scope: "e",
      })
    );
    expect(result.current.isLoading).toBe(false);
    expect(result.current.document).toBeDefined();
  });

  it("counts retries afresh in another language", () => {
    const refetch = vi.fn();
    const apart = (scope: string) => ({
      scope,
      populated: read(
        { ...populatedV1, updatedAt: "v2" },
        { refetch }
      ) as never,
      stored: read(storedV1, { refetch }) as never,
    });
    const settling = (scope: string) => ({
      scope,
      populated: read(undefined, { isFetching: true }) as never,
      stored: read(undefined, { isFetching: true }) as never,
    });
    const { result, rerender } = renderHook(
      (props: { scope: string; populated: never; stored: never }) =>
        useWithStoredReferences({
          fields: FIELDS,
          documentKey: DOCUMENT,
          ...props,
        }),
      { initialProps: apart("e:en") }
    );
    for (let attempt = 0; attempt < 4; attempt += 1) {
      rerender(settling("e:en"));
      rerender(apart("e:en"));
    }
    expect(result.current.error?.message).toMatch(/kept changing/);

    refetch.mockClear();
    rerender(apart("e:es"));
    expect(result.current.error).toBeNull();
    expect(refetch).toHaveBeenCalled();
  });

  it("keeps the last merge while either read is refetching, then merges the fresh pair", () => {
    const populatedV2 = { id: "e", updatedAt: "v2", pages: [pageA] };
    const storedV2 = { id: "e", updatedAt: "v2", pages: ["a"] };
    const { result, rerender } = renderHook(
      (props: { populated: never; stored: never }) =>
        useWithStoredReferences({
          fields: FIELDS,
          documentKey: DOCUMENT,
          ...props,
          scope: "e",
        }),
      {
        initialProps: {
          populated: read(populatedV1),
          stored: read(storedV1),
        },
      }
    );
    const first = result.current.document;

    // A read that changed while the other is still being fetched: the two
    // agree on the version, but one of them is about to be replaced.
    rerender({
      populated: read({ ...populatedV1, pages: [] }),
      stored: read(storedV1, { isFetching: true }),
    });
    expect(result.current.document).toBe(first);
    rerender({
      populated: read({ ...populatedV1, pages: [] }, { isFetching: true }),
      stored: read({ ...storedV1 }),
    });
    expect(result.current.document).toBe(first);

    rerender({ populated: read(populatedV2), stored: read(storedV2) });
    expect(result.current.document?.pages).toEqual([pageA]);
  });

  it("never merges reads of two versions, and reads both again", () => {
    const refetchPopulated = vi.fn();
    const refetchStored = vi.fn();
    const { result } = renderHook(() =>
      useWithStoredReferences({
        fields: FIELDS,
        documentKey: DOCUMENT,
        populated: read(
          { ...populatedV1, updatedAt: "v2" },
          { refetch: refetchPopulated }
        ),
        stored: read(storedV1, { refetch: refetchStored }),
        scope: "e",
      })
    );
    expect(result.current.document).toBeUndefined();
    expect(refetchPopulated).toHaveBeenCalledTimes(1);
    expect(refetchStored).toHaveBeenCalledTimes(1);
  });

  it("stops handing over an earlier merge once reads stay apart after every retry", () => {
    // A save, or someone else's, leaves the two reads on different versions
    // and refetching never brings them together. The earlier merge would be
    // written back over the newer document, so the editor is told instead.
    const { result, rerender } = renderHook(
      (props: { populated: never; stored: never }) =>
        useWithStoredReferences({
          fields: FIELDS,
          documentKey: DOCUMENT,
          ...props,
          scope: "e",
        }),
      {
        initialProps: {
          populated: read(populatedV1),
          stored: read(storedV1),
        },
      }
    );
    expect(result.current.document).toBeDefined();

    const newer = { ...populatedV1, updatedAt: "v2" };
    for (let attempt = 0; attempt < 4; attempt += 1) {
      rerender({ populated: read(newer), stored: read(storedV1) });
      rerender({
        populated: read(newer, { isFetching: true }),
        stored: read(storedV1, { isFetching: true }),
      });
    }
    rerender({ populated: read(newer), stored: read(storedV1) });
    expect(result.current.document).toBeUndefined();
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error?.message).toMatch(/kept changing/);
  });

  it("does not take one timestamp for one version when the links disagree", () => {
    // Two writes in one second share a timestamp kept to the second. A row the
    // stored read lacks shows the populated read is of the later one.
    const refetch = vi.fn();
    const { result } = renderHook(() =>
      useWithStoredReferences({
        fields: FIELDS,
        documentKey: DOCUMENT,
        populated: read(
          { ...populatedV1, pages: [pageA, { id: "new", title: "New" }] },
          { refetch }
        ),
        stored: read(storedV1, { refetch }),
        scope: "e",
      })
    );
    expect(result.current.document).toBeUndefined();
    expect(refetch).toHaveBeenCalled();
  });

  it.each([
    ["an entry", ["entries", "detail", "posts", "e"]],
    ["a Single", ["singles", "document", "detail", "home"]],
  ])(
    "opens %s whose waiting change holds the entry a link names",
    (_, documentKey) => {
      const refetch = vi.fn();
      const link = { relationTo: "pages", value: pageA };
      const stored = { relationTo: "pages", value: { id: "a", title: "Then" } };
      const { result } = renderHook(() =>
        useWithStoredReferences({
          fields: LINKED_FIELDS,
          documentKey,
          populated: read({ updatedAt: "v1", card: { link } }, { refetch }),
          stored: read(
            { updatedAt: "v1", card: { link: stored } },
            { refetch }
          ),
          scope: "e",
        })
      );
      expect(result.current).toMatchObject({
        isLoading: false,
        error: null,
        document: { card: { link } },
      });
      expect(refetch).not.toHaveBeenCalled();
    }
  );

  it("does not hand over a merge made for another language", () => {
    const { result, rerender } = renderHook(
      (props: { scope: string; populated: never; stored: never }) =>
        useWithStoredReferences({
          fields: FIELDS,
          documentKey: DOCUMENT,
          ...props,
        }),
      {
        initialProps: {
          scope: "e:en",
          populated: read(populatedV1),
          stored: read(storedV1),
        },
      }
    );
    expect(result.current.document).toBeDefined();

    rerender({
      scope: "e:es",
      populated: read(undefined, { isFetching: true }),
      stored: read(undefined, { isFetching: true }),
    });
    expect(result.current).toMatchObject({
      document: undefined,
      isLoading: true,
    });
  });

  describe("a read of the document on screen that fails", () => {
    const refused = new Error("The server could not be reached.");

    it("keeps the document, with no error for the page, and says the read failed", () => {
      // React Query keeps the data it had when a refetch fails, and adds the
      // error beside it.
      const { result, rerender } = renderHook(
        (props: { populated: never }) =>
          useWithStoredReferences({
            fields: FIELDS,
            documentKey: DOCUMENT,
            populated: props.populated,
            stored: read(storedV1),
            scope: "e",
          }),
        { initialProps: { populated: read(populatedV1) } }
      );
      const onScreen = result.current.document;
      expect(result.current.latest.failed).toBe(false);

      rerender({ populated: read(populatedV1, { error: refused }) });
      expect(result.current.document).toBe(onScreen);
      expect(result.current.error).toBeNull();
      expect(result.current.isLoading).toBe(false);
      expect(result.current.latest.failed).toBe(true);

      rerender({ populated: read(populatedV1) });
      expect(result.current.latest.failed).toBe(false);
    });

    it.each([
      [403, "the editor may no longer read it"],
      [404, "it was deleted"],
    ])("ends the document when the read is refused with %i: %s", status => {
      const ended = parseApiError(
        { error: { code: "X", message: "Refused.", requestId: "r1" } },
        status
      );
      const { result, rerender } = renderHook(
        (props: { populated: never }) =>
          useWithStoredReferences({
            fields: FIELDS,
            documentKey: DOCUMENT,
            populated: props.populated,
            stored: read(storedV1),
            scope: "e",
          }),
        { initialProps: { populated: read(populatedV1) } }
      );
      expect(result.current.document).toBeDefined();

      rerender({ populated: read(populatedV1, { error: ended }) });
      expect(result.current.document).toBeUndefined();
      expect(result.current.error).toBe(ended);
      expect(result.current.latest.failed).toBe(false);
    });

    it("keeps the document through a server that answers with an error of its own", () => {
      const unreachable = parseApiError(
        { error: { code: "INTERNAL", message: "Down.", requestId: "r1" } },
        503
      );
      const { result, rerender } = renderHook(
        (props: { populated: never }) =>
          useWithStoredReferences({
            fields: FIELDS,
            documentKey: DOCUMENT,
            populated: props.populated,
            stored: read(storedV1),
            scope: "e",
          }),
        { initialProps: { populated: read(populatedV1) } }
      );
      rerender({ populated: read(populatedV1, { error: unreachable }) });
      expect(result.current.document).toBeDefined();
      expect(result.current.error).toBeNull();
      expect(result.current.latest.failed).toBe(true);
    });

    it("keeps the document when the reads stay apart because one of them failed", () => {
      // A colleague's save reaches the populated read, and the depth-0 read
      // fails out of reach: the two describe different versions however often
      // they are read again. The copy on screen stays, held read-only, rather
      // than the editor being replaced with an error and its edits lost.
      const unreachable = parseApiError(
        { error: { code: "INTERNAL", message: "Down.", requestId: "r1" } },
        503
      );
      const { result, rerender } = renderHook(
        (props: { populated: never; stored: never }) =>
          useWithStoredReferences({
            fields: FIELDS,
            documentKey: DOCUMENT,
            ...props,
            scope: "e",
          }),
        {
          initialProps: {
            populated: read(populatedV1),
            stored: read(storedV1),
          },
        }
      );
      const onScreen = result.current.document;

      const newer = { ...populatedV1, updatedAt: "v2" };
      for (let attempt = 0; attempt < 4; attempt += 1) {
        rerender({
          populated: read(newer),
          stored: read(storedV1, { error: unreachable }),
        });
        rerender({
          populated: read(newer, { isFetching: true }),
          stored: read(storedV1, { isFetching: true, error: unreachable }),
        });
      }
      rerender({
        populated: read(newer),
        stored: read(storedV1, { error: unreachable }),
      });
      expect(result.current.document).toBe(onScreen);
      expect(result.current.error).toBeNull();
      expect(result.current.latest.failed).toBe(true);
    });

    it.each([
      ["populated", "stored"],
      ["stored", "populated"],
    ])(
      "ends the document when the %s read is refused, whatever the %s read says",
      refusedRead => {
        const refused = parseApiError(
          { error: { code: "FORBIDDEN", message: "No.", requestId: "r1" } },
          403
        );
        const unreachable = parseApiError(
          { error: { code: "INTERNAL", message: "Down.", requestId: "r2" } },
          503
        );
        const { result, rerender } = renderHook(
          (props: { populated: never; stored: never }) =>
            useWithStoredReferences({
              fields: FIELDS,
              documentKey: DOCUMENT,
              ...props,
              scope: "e",
            }),
          {
            initialProps: {
              populated: read(populatedV1),
              stored: read(storedV1),
            },
          }
        );
        rerender({
          populated: read(populatedV1, {
            error: refusedRead === "populated" ? refused : unreachable,
          }),
          stored: read(storedV1, {
            error: refusedRead === "stored" ? refused : unreachable,
          }),
        });
        expect(result.current.document).toBeUndefined();
        expect(result.current.error).toBe(refused);
      }
    );

    it("is the page's error when no document ever arrived", () => {
      const { result } = renderHook(() =>
        useWithStoredReferences({
          fields: FIELDS,
          documentKey: DOCUMENT,
          populated: read(undefined, { error: refused }),
          stored: read(storedV1),
          scope: "e",
        })
      );
      expect(result.current.document).toBeUndefined();
      expect(result.current.error).toBe(refused);
      expect(result.current.isLoading).toBe(false);
      expect(result.current.latest.failed).toBe(false);
    });
  });

  it("says when the document was read, including by reads that found it unchanged", () => {
    const { result, rerender } = renderHook(
      (props: { populatedAt: number; storedAt: number }) =>
        useWithStoredReferences({
          fields: FIELDS,
          documentKey: DOCUMENT,
          populated: read(populatedV1, { dataUpdatedAt: props.populatedAt }),
          stored: read(storedV1, { dataUpdatedAt: props.storedAt }),
          scope: "e",
        }),
      { initialProps: { populatedAt: 10, storedAt: 12 } }
    );
    const onScreen = result.current.document;
    // The older of the two reads.
    expect(result.current.latest.readAt).toBe(10);

    rerender({ populatedAt: 20, storedAt: 21 });
    expect(result.current.latest.readAt).toBe(20);
    // Unchanged, so the form is not reset.
    expect(result.current.document).toBe(onScreen);
  });

  it("keeps the time it was read while either read is still being fetched", () => {
    // A read on its way says nothing yet about the document on screen; moving
    // the time then would unlock a form over the copy from before.
    const { result, rerender } = renderHook(
      (props: { populated: never }) =>
        useWithStoredReferences({
          fields: FIELDS,
          documentKey: DOCUMENT,
          populated: props.populated,
          stored: read(storedV1, { dataUpdatedAt: 12 }),
          scope: "e",
        }),
      { initialProps: { populated: read(populatedV1, { dataUpdatedAt: 10 }) } }
    );
    expect(result.current.latest.readAt).toBe(10);

    rerender({
      populated: read(populatedV1, { dataUpdatedAt: 20, isFetching: true }),
    });
    expect(result.current.latest.readAt).toBe(10);
  });

  describe("reading the document again", () => {
    const options = { cancelRefetch: true, throwOnError: true };

    function withRefetches(
      refetchPopulated: () => Promise<unknown>,
      refetchStored: () => Promise<unknown>
    ) {
      return renderHook(() =>
        useWithStoredReferences({
          fields: FIELDS,
          documentKey: DOCUMENT,
          populated: read(populatedV1, { refetch: vi.fn(refetchPopulated) }),
          stored: read(storedV1, { refetch: vi.fn(refetchStored) }),
          scope: "e",
        })
      );
    }

    it("reads both, replacing reads on their way, and resolves when both do", async () => {
      const populated = vi.fn(() => Promise.resolve());
      const stored = vi.fn(() => Promise.resolve());
      const { result } = withRefetches(populated, stored);

      await expect(result.current.latest.reload()).resolves.toBeDefined();
      expect(populated).toHaveBeenCalledWith(options);
      expect(stored).toHaveBeenCalledWith(options);
    });

    it.each([
      ["the populated read", "populated"],
      ["the stored read", "stored"],
    ])("rejects when %s fails", async (_name, failing) => {
      const refused = () => Promise.reject(new Error("unreachable"));
      const fine = () => Promise.resolve();
      const { result } = withRefetches(
        failing === "populated" ? refused : fine,
        failing === "stored" ? refused : fine
      );

      await expect(result.current.latest.reload()).rejects.toThrow(
        "unreachable"
      );
    });
  });
});
