/**
 * The entry form's field groups after publishing chosen parts ("Choose what to publish", and
 * Publish when other languages changed), which answer with what each part did, not with the
 * document (`PublishPartsAnswer`): the editor's page reads the entry again instead, and the form
 * starts from that read.
 *
 * The page here is composed of the hooks the entry editor page uses (`useEntry`, `useStoredEntry`,
 * `useWithStoredReferences`), and the publish is the editor's own `usePublishParts`, so the read
 * after it is the one the publish asks for. The server is a small stand-in: a read answers with
 * the entry as stored, field groups and ids included, as nextly's reads do; a publish moves the
 * status and answers with an outcome report.
 */
import { TooltipProvider } from "@nextlyhq/ui";
import { QueryClient } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { act, render, screen, waitFor } from "@admin/__tests__/utils";

vi.mock("@admin/hooks/queries/useDocumentLock", () => ({
  useDocumentLock: () => ({
    state: { status: "held-by-me" },
    takeOver: vi.fn(),
    requestAccess: vi.fn(),
  }),
}));
vi.mock("@admin/hooks/useCan", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useCan")>()),
  useCan: () => true,
}));
vi.mock("@admin/hooks/useCanRequest", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useCanRequest")>()),
  useCanRequest: () => true,
}));

import { useEntry } from "@admin/hooks/queries/useEntry";
import {
  usePublishParts,
  type PartsMove,
} from "@admin/hooks/queries/usePublishParts";
import {
  useStoredEntry,
  useWithStoredReferences,
} from "@admin/hooks/queries/useStoredReferences";
import { entryKeys } from "@admin/services/entryApi";

import { EntryForm, getCollectionFields } from "..";

type Instance = { id: string; words: string; more: string };
type Stored = {
  id: string;
  slug: string;
  title: string;
  status: string;
  card: Instance;
  cards: Instance[];
  updatedAt: string;
  _rev: string;
};

/** A collection with a status, a field group alone and as a list. */
const collection = {
  name: "notes",
  slug: "notes",
  status: true,
  fields: [
    { name: "slug", type: "text", required: true, unique: true },
    { name: "title", type: "text" },
    {
      name: "card",
      type: "component",
      component: "words",
      componentFields: [
        { name: "words", type: "text" },
        { name: "more", type: "text" },
      ],
    },
    {
      name: "cards",
      type: "component",
      component: "words",
      repeatable: true,
      componentFields: [
        { name: "words", type: "text" },
        { name: "more", type: "text" },
      ],
    },
  ],
};

const ENTRY = "/collections/notes/entries/e1";

let stored: Stored;
let writes: { path: string; body: Record<string, unknown> }[];
let made: number;
/** The reads of the entry answered, and the version each gave. */
let reads: string[];
let publish: ((move: PartsMove) => Promise<unknown>) | undefined;

function storedInstance(sent: unknown): Instance {
  const value = (sent ?? {}) as Partial<Instance>;
  return {
    id: value.id ?? `new-${++made}`,
    words: value.words ?? "",
    more: value.more ?? "",
  };
}

/** A new version of the stored entry, as every write makes one. */
function nextVersion(change: Partial<Stored>): Stored {
  const rev = Number(stored._rev) + 1;
  return {
    ...stored,
    ...change,
    _rev: String(rev),
    updatedAt: `2026-01-01T00:00:0${rev}.000Z`,
  };
}

async function serve(url: unknown, init?: RequestInit): Promise<Response> {
  const path = String(url)
    .replace(/^https?:\/\/[^/]+/, "")
    .replace(/^.*?\/api\//, "/")
    .split("?")[0];
  const method = init?.method ?? "GET";
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const body =
    typeof init?.body === "string"
      ? (JSON.parse(init.body) as Record<string, unknown>)
      : {};
  if (path === `${ENTRY}/publish` && method === "POST") {
    writes.push({ path: path ?? "", body });
    // A publish can change what it puts live, as a hook may: one instance's text, so the form
    // shows the read only if it starts from it.
    stored = nextVersion({
      status: "published",
      cards: [
        { ...stored.cards[0]!, more: "one more, live" },
        stored.cards[1]!,
      ],
    });
    // What each part did, never the document.
    return json(200, {
      message: "Published.",
      item: {
        id: stored.id,
        languages: [],
        shared: { changes: true, added: true },
      },
    });
  }
  if (path === ENTRY && method === "PATCH") {
    writes.push({ path: path ?? "", body });
    stored = nextVersion({
      title: String(body.title ?? stored.title),
      card: storedInstance(body.card),
      cards: ((body.cards ?? []) as unknown[]).map(storedInstance),
    });
    return json(200, { message: "Entry updated successfully", item: stored });
  }
  if (path === ENTRY && method === "GET") {
    reads.push(stored._rev);
    return json(200, stored);
  }
  return json(404, { error: { code: "NOT_FOUND", message: "Not found." } });
}

/** The entry editor page's composition, with its publish of chosen parts handed out. */
function Page() {
  const at = { collectionSlug: "notes", entryId: "e1", draft: true };
  const populated = useEntry({
    ...at,
    depth: 2,
    enabled: true,
    carriesStored: true,
  });
  const storedRead = useStoredEntry({ ...at, enabled: true });
  const { document, latest } = useWithStoredReferences({
    fields: getCollectionFields(collection as never),
    populated: populated as never,
    stored: storedRead as never,
    scope: JSON.stringify(["notes", "e1"]),
    documentKey: entryKeys.detail("notes", "e1"),
  });
  const parts = usePublishParts({
    target: { kind: "collection", slug: "notes", id: "e1" },
    direction: "publish",
  });
  publish = parts.mutateAsync;
  if (!document) return <div>loading</div>;
  return (
    <TooltipProvider>
      <EntryForm
        collection={collection as never}
        entry={document as never}
        latest={latest as never}
        mode="edit"
      />
    </TooltipProvider>
  );
}

const inputsNamed = (name: string) =>
  [...document.querySelectorAll<HTMLInputElement>("input")].filter(
    input => (input.name || input.id).split(/[:.]/).at(-1) === name
  );
const valuesOf = (name: string) => inputsNamed(name).map(input => input.value);

beforeEach(() => {
  made = 0;
  reads = [];
  writes = [];
  publish = undefined;
  stored = {
    id: "e1",
    slug: "one",
    title: "One",
    status: "draft",
    card: { id: "c1", words: "card words", more: "card more" },
    cards: [
      { id: "i1", words: "one words", more: "one more" },
      { id: "i2", words: "two words", more: "two more" },
    ],
    updatedAt: "2026-01-01T00:00:01.000Z",
    _rev: "1",
  };
  for (const name of [
    "hasPointerCapture",
    "setPointerCapture",
    "releasePointerCapture",
    "scrollIntoView",
  ] as const) {
    Element.prototype[name] = (() => false) as never;
  }
  vi.stubGlobal("fetch", vi.fn(serve));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("an entry's field groups after publishing chosen parts", () => {
  it("shows every field group from the read after it, and a list changed then keeps its other instance", async () => {
    const user = userEvent.setup();
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: 5 * 60_000 },
        mutations: { retry: false },
      },
    });
    render(<Page />, { queryClient: client });
    await waitFor(() => expect(inputsNamed("words")).toHaveLength(3));

    await act(async () => {
      await publish!({ locales: "all" });
    });
    // The page read the entry again once the publish was answered, and got the published version.
    await waitFor(() => expect(reads).toContain("2"));
    await act(() => new Promise<void>(done => setTimeout(done, 300)));
    expect(writes.map(write => write.path)).toEqual([`${ENTRY}/publish`]);
    expect(valuesOf("words")).toEqual(["card words", "one words", "two words"]);
    expect(valuesOf("more")).toEqual([
      "card more",
      "one more, live",
      "two more",
    ]);

    const last = inputsNamed("words").at(-1)!;
    await user.clear(last);
    await user.type(last, "changed");
    const button =
      document.querySelector<HTMLButtonElement>('[data-action="save"]') ??
      screen.getByRole("button", { name: /^save( changes)?$/i });
    await user.click(button);
    await waitFor(() => expect(writes).toHaveLength(2));

    expect(writes[1]!.body).toMatchObject({
      card: { id: "c1", words: "card words", more: "card more" },
      cards: [
        { id: "i1", words: "one words", more: "one more, live" },
        { id: "i2", words: "changed", more: "two more" },
      ],
    });
    expect(stored.cards).toEqual([
      { id: "i1", words: "one words", more: "one more, live" },
      { id: "i2", words: "changed", more: "two more" },
    ]);
  });
});
