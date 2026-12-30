/**
 * A document waiting in three languages, its blocks each of a field group whose note only some may
 * read (`notes_quote`) or of one whose note anyone may (`notes_plain`): made by someone who reads
 * every note, changed by someone who may read and update it and is not shown a quote's note, and
 * read by a visitor once it is live.
 */
import { randomUUID } from "node:crypto";

import { expect } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../../__tests__/fixtures/permission-holders";
import { defineFieldGroup, text } from "../../../../config";
import type { TestNextly } from "../../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../../routeHandler";

import { documentRequests, type Doc } from "./document-requests";

export const LOCALES = ["en", "fr", "de"] as const;
export const [FIRST, ...OTHERS] = LOCALES;

const MAKER = "notes-maker";
const EDITOR = "notes-editor";
const WRITER = "notes-writer";
/** Who is shown a quote's note: never the writer, and never a visitor. */
const SHOWN = new Set([MAKER, EDITOR]);
export const shownNotes = ({ user }: { user?: { id?: string } | null }) =>
  SHOWN.has(user?.id ?? "");

export const QUOTE = "notes_quote";
export const PLAIN = "notes_plain";
export const noteGroups = [
  defineFieldGroup({
    slug: QUOTE,
    localized: true,
    fields: [
      text({ name: "words" }),
      text({ name: "note", access: { read: shownNotes } }),
    ],
  }),
  defineFieldGroup({
    slug: PLAIN,
    localized: true,
    fields: [text({ name: "words" }), text({ name: "note" })],
  }),
];

/** A quote as one language gives it, under the id it has where it has one. */
export const quote = (locale: string, id?: unknown): Doc => ({
  _componentType: QUOTE,
  ...(id === undefined ? {} : { id }),
  words: `words ${locale}`,
  note: `kept back ${locale}`,
});

/** The people of a site whose documents `slugs` name: each made once, after its boot. */
export async function peopleOf(t: TestNextly, slugs: readonly string[]) {
  await superAdminUser(t, MAKER);
  await userWhoMay(t, EDITOR, "read", slugs);
  await grantTo(t, EDITOR, "update", slugs);
  await userWhoMay(t, WRITER, "read", slugs);
  await grantTo(t, WRITER, "update", slugs);
}

/** Those people's requests, and a visitor's read of what is live: a request with no key. */
export async function requestsOf(t: TestNextly) {
  const handlers = createDynamicHandlers();
  return {
    maker: await documentRequests(t, MAKER),
    editor: await documentRequests(t, EDITOR),
    writer: await documentRequests(t, WRITER),
    visitor: async (path: string, locale: string): Promise<Doc> => {
      const response = await handlers.GET(
        new Request(
          `http://localhost/api/${path}?locale=${locale}&fallback-locale=none`
        ),
        { params: Promise.resolve({ params: path.split("/") }) }
      );
      const json = (await response.json()) as Doc;
      expect(response.status, JSON.stringify(json)).toBe(200);
      return (json.item ?? json.data ?? json) as Doc;
    },
  };
}
export type Requests = Awaited<ReturnType<typeof requestsOf>>;

/** An entry of `pages`, or the Single `home`, live in every language with `held` in the first. */
export async function liveDocument(
  { maker }: Requests,
  at: { pages: string } | { home: string },
  held: Doc = {}
): Promise<string> {
  const start = { title: FIRST, status: "published", ...held };
  let path: string;
  if ("pages" in at) {
    const created = await maker.ok(
      maker.send(
        "POST",
        `collections/${at.pages}/entries?locale=${FIRST}&fallback-locale=none`,
        { ...start, slug: `page-${randomUUID()}` }
      )
    );
    path = `collections/${at.pages}/entries/${String(created.id)}`;
  } else {
    path = `singles/${at.home}`;
    await maker.ok(maker.save(path, FIRST, start));
  }
  for (const locale of OTHERS) {
    await maker.ok(
      maker.save(path, locale, { title: locale, status: "published" })
    );
  }
  return path;
}

/** The waiting change as `by` is shown it in `locale`. */
export const waiting = (by: Requests["maker"], path: string, locale: string) =>
  by.read(path, locale, "&draft=1");
