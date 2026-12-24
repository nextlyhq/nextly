/**
 * The entry and Single forms' field groups across a save and the save after it, before the page
 * reads the document again.
 *
 * A save answers with the document as it is stored, its field groups included, each instance with
 * its `id` (docs/api-reference/rest-api.mdx, "A save answers with the document"); the server side
 * of that is held by nextly's `a-save-answers-with-its-field-groups` integration test. This holds
 * the form's side: it shows every field group from that answer, and a list changed again before
 * the page's own read comes back sends every instance with its id, so the other instances keep
 * their values and their ids.
 *
 * The server here is a small stand-in kept to that answer, so the form is the only thing under
 * test: the page's reads of the entry are held for the whole test, as a slow read would be.
 */
import { TooltipProvider } from "@nextlyhq/ui";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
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

import { useUpdateSingleDocument } from "@admin/hooks/queries/useSingles";

import { SingleForm } from "../../../singles/SingleForm";
import { EntryForm } from "../EntryForm";

type Instance = { id: string; words: string; more: string };
type Stored = {
  id: string;
  slug: string;
  title: string;
  teaser: string;
  card: Instance;
  cards: Instance[];
  _rev: string;
};

/** The collection as the schema read gives it: a field group alone and as a list. */
const collection = {
  name: "notes",
  slug: "notes",
  status: false,
  localized: false,
  fields: [
    { name: "slug", type: "text", required: true, unique: true },
    { name: "title", type: "text" },
    { name: "teaser", type: "text" },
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

/** Where each kind of document is read and saved. */
const PATHS = {
  entry: "/collections/notes/entries/e1",
  Single: "/singles/notes",
};
type Kind = keyof typeof PATHS;

/** The stored entry, and every write the form sent, in order. */
let stored: Stored;
let writes: Record<string, unknown>[];
let made: number;

/** A UUID: the server keeps a new instance's id only where it is one. */
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** What the save itself writes in a new instance's empty `more`, as a field's hook can. */
const FILLED = "filled by the save";

/**
 * An instance as stored from what a save sent: its own id kept, a new one given one. A new
 * instance's empty `more` is filled, so what a save answers is told apart from what it was sent.
 */
function storedInstance(sent: unknown): Instance {
  const value = (sent ?? {}) as Partial<Instance>;
  const known = [stored.card, ...stored.cards].some(
    each => each.id === value.id
  );
  return {
    id: value.id ?? `new-${++made}`,
    words: value.words ?? "",
    more: value.more || (known ? "" : FILLED),
  };
}

/**
 * The stand-in server. A save stores what it sends, the list replaced by the instances sent, and
 * answers with the document as stored, field groups and ids included. A read of the entry never
 * answers: the page's own read is still on its way throughout.
 */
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
  const own = Object.values(PATHS).includes(path ?? "");
  if (own && method === "PATCH") {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    writes.push(body);
    stored = {
      ...stored,
      title: String(body.title ?? stored.title),
      teaser: String(body.teaser ?? stored.teaser),
      card: storedInstance(body.card),
      cards: ((body.cards ?? []) as unknown[]).map(storedInstance),
      _rev: String(Number(stored._rev) + 1),
    };
    return json(200, { message: "Entry updated successfully", item: stored });
  }
  if (own) return new Promise<Response>(() => undefined);
  return json(404, { error: { code: "NOT_FOUND", message: "Not found." } });
}

function EntryPage({ first }: { first: Stored }) {
  const [entry] = useState(first);
  return (
    <TooltipProvider>
      <EntryForm
        collection={collection as never}
        entry={entry as never}
        mode="edit"
      />
    </TooltipProvider>
  );
}

/** A Single's page saves through its own hook, as the Single editor page does. */
function SinglePage({ first }: { first: Stored }) {
  const [document] = useState(first);
  const { mutateAsync } = useUpdateSingleDocument("notes");
  return (
    <TooltipProvider>
      <SingleForm
        schema={collection as never}
        document={document as never}
        onSubmit={(data: Record<string, unknown>) => mutateAsync(data as never)}
      />
    </TooltipProvider>
  );
}

const valuesOf = (name: string) =>
  [...document.querySelectorAll<HTMLInputElement>("input")]
    .filter(input => (input.name || input.id).split(/[:.]/).at(-1) === name)
    .map(input => input.value);

const inputsNamed = (name: string) =>
  [...document.querySelectorAll<HTMLInputElement>("input")].filter(
    input => (input.name || input.id).split(/[:.]/).at(-1) === name
  );

async function save(user: ReturnType<typeof userEvent.setup>) {
  const before = writes.length;
  const button =
    document.querySelector<HTMLButtonElement>('[data-action="save"]') ??
    screen.getByRole("button", { name: /^save( changes)?$/i });
  await user.click(button);
  await waitFor(() => expect(writes.length).toBe(before + 1));
  // The answer reaches the form after the write is counted.
  await act(() => new Promise<void>(done => setTimeout(done, 200)));
}

beforeEach(() => {
  made = 0;
  writes = [];
  stored = {
    id: "e1",
    slug: "one",
    title: "One",
    teaser: "before",
    card: { id: "c1", words: "card words", more: "card more" },
    cards: [
      { id: "i1", words: "one words", more: "one more" },
      { id: "i2", words: "two words", more: "two more" },
    ],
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

describe.each(["entry", "Single"] as const)(
  "a %s's field groups across two saves, before the page reads it again",
  (kind: Kind) => {
    it("shows every field group from a save's answer, a new instance with the id the form gave it, and a list changed again keeps them", async () => {
      const user = userEvent.setup();
      render(
        kind === "entry" ? (
          <EntryPage first={stored} />
        ) : (
          <SinglePage first={stored} />
        )
      );
      await waitFor(() => expect(inputsNamed("words")).toHaveLength(3));

      // A new instance added to the list, which the form gives a UUID of its own.
      const teaser = inputsNamed("teaser")[0]!;
      await user.clear(teaser);
      await user.type(teaser, "t1");
      await user.click(
        screen.getAllByRole("button", { name: /^add/i }).at(-1)!
      );
      await waitFor(() => expect(inputsNamed("words")).toHaveLength(4));
      await user.type(inputsNamed("words").at(-1)!, "three words");
      await save(user);
      expect(writes[0]!.cards).toHaveLength(3);
      const added = (writes[0]!.cards as { id?: string }[])[2]!.id;
      expect(added).toMatch(UUID);

      // Every field group as the answer stored it, none emptied.
      expect(valuesOf("words")).toEqual([
        "card words",
        "one words",
        "two words",
        "three words",
      ]);
      expect(valuesOf("more")).toEqual([
        "card more",
        "one more",
        "two more",
        FILLED,
      ]);

      const second = inputsNamed("words")[2]!;
      await user.clear(second);
      await user.type(second, "changed");
      await save(user);

      // The second save sent every instance with its id, the new one's the one it was added with,
      // and the value the save filled in, so nothing is stored anew.
      expect(writes[1]).toMatchObject({
        card: { id: "c1", words: "card words", more: "card more" },
        cards: [
          { id: "i1", words: "one words", more: "one more" },
          { id: "i2", words: "changed", more: "two more" },
          { id: added, words: "three words", more: FILLED },
        ],
      });
      expect(stored.card).toEqual({
        id: "c1",
        words: "card words",
        more: "card more",
      });
      expect(stored.cards).toEqual([
        { id: "i1", words: "one words", more: "one more" },
        { id: "i2", words: "changed", more: "two more" },
        { id: added, words: "three words", more: FILLED },
      ]);
    });
  }
);
