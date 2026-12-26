/**
 * An entry whose name visitors may not read is not named, whether the route
 * or core read it. One whose `name` they may read is, whatever else of it
 * they may not.
 */
import type { PageMetadataInput, PluginContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import { buildStructuredData } from "../graph";
import { heldUnread, holdsUnnamed, namedOf, namesOf } from "../values";

vi.mock("@nextlyhq/plugin-sdk", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk")>()),
  publicAddressOf: async (_: unknown, entry?: { slug?: string }) => ({
    status: "resolved",
    path: `/people/${String(entry?.slug)}`,
  }),
  languageAddressOf: async (path: string) => ({ status: "resolved", path }),
}));
vi.mock("../../address-record/store", async importOriginal => ({
  ...(await importOriginal()),
  ...(await import("../../address-record/__tests__/record-double"))
    .recordDouble,
}));

const text = (...names: string[]) =>
  names.map(name => ({ name, type: "text" }));
const DECLARED: Record<string, unknown[]> = {
  posts: [
    { name: "one", type: "relationship", relationTo: "people" },
    { name: "many", type: "relationship", relationTo: "people" },
    {
      name: "mixed",
      type: "relationship",
      relationTo: ["people", "topics", "columnists"],
    },
    { name: "venue", type: "relationship", relationTo: "people" },
  ],
  columnists: text("title", "slug", "fullName"),
  people: text("title", "slug", "name", "fullName"),
  topics: text("title", "slug"),
};
const getCollection = vi.fn(async (slug: string) => ({
  schemaDefinition: { fields: DECLARED[slug] },
}));
const ctx = {
  self: { collections: {} },
  config: {},
  publicAddresses: { defaultLanguage: async () => "en" },
  services: {
    collections: { getCollection },
    ownCollections: { listEntries: async () => ({ data: [] }) },
  },
} as unknown as PluginContext;
const input: PageMetadataInput = {
  locale: "en",
  source: { kind: "entry", collection: "posts", entry: { id: "p1" } },
  code: {},
  derived: {},
};

/** Entries as a read gives them: every declared field, empty ones as null. */
const OPEN = {
  id: "1",
  title: "Editor",
  slug: "sara",
  name: "Sara Khan",
  fullName: null,
};
const { name: _name, ...NAME_KEPT } = OPEN;
const { fullName: _fullName, ...FULL_NAME_KEPT } = { ...OPEN, name: null };
const { title: _title, ...TITLE_KEPT } = OPEN;
const BLANK = { ...OPEN, name: null };

const named = (field: string, value: unknown) =>
  namedOf(ctx, input, { field, value }, "https://example.com");

describe.each([
  ["to one collection", "one", (entry: unknown) => entry],
  [
    "to several collections",
    "mixed",
    (entry: unknown) => ({ relationTo: "people", value: entry }),
  ],
])("an entry linked by a relationship %s", (_, field, holding) => {
  it.each([
    ["name", NAME_KEPT],
    ["full name", FULL_NAME_KEPT],
  ])("goes unnamed where its %s was kept back", async (_kept, entry) => {
    const read = { field, value: holding(entry) };
    expect(await named(field, read.value)).toBeUndefined();
    expect(await namesOf(ctx, input, read)).toEqual([]);
    // How a venue asks, and why the detail is said to be missing.
    expect(await holdsUnnamed(ctx, input, read)).toBe(true);
    expect(await heldUnread(ctx, input, "author", read)).toBe("access");
  });

  it("is named by its name where only another name field was kept back", async () => {
    const read = { field, value: holding(TITLE_KEPT) };
    expect(await named(field, read.value)).toMatchObject({
      name: "Sara Khan",
    });
    expect(await namesOf(ctx, input, read)).toEqual(["Sara Khan"]);
    expect(await holdsUnnamed(ctx, input, read)).toBe(false);
  });

  it("is named as before where nothing was kept back, by its title where its name is empty", async () => {
    expect(await named(field, holding(OPEN))).toEqual({
      name: "Sara Khan",
      url: "https://example.com/people/sara",
    });
    expect(await named(field, holding(BLANK))).toMatchObject({
      name: "Editor",
    });
    expect(
      await holdsUnnamed(ctx, input, { field, value: holding(OPEN) })
    ).toBe(false);
  });
});

it("says the page's field is what visitors can't read only where core was asked for its link", async () => {
  // Core answered for this page, and nothing for any field of it.
  const answered = { ...input, related: {} };
  const why = (
    detail: Parameters<typeof heldUnread>[2],
    field: string,
    value: unknown
  ) => heldUnread(ctx, answered, detail, { field, value });
  expect(await why("author", "one", "1")).toBe("field");
  expect(
    await why("author", "mixed", { relationTo: "people", value: "1" })
  ).toBe("field");
  // An id whose collection the field does not say can be read by the route alone.
  expect(await why("author", "mixed", "1")).toBe("route");
  // A detail named from no entry and an entry the route read were never asked for.
  expect(await why("startDate", "one", "1")).toBe("access");
  expect(await why("author", "one", NAME_KEPT)).toBe("access");
  const whyOf = (related: PageMetadataInput["related"]) =>
    heldUnread(ctx, { ...input, related }, "author", {
      field: "one",
      value: "1",
    });
  // Asked for and answered: its entry is what visitors may not read.
  expect(await whyOf({ one: { people: {} } })).toBe("access");
  // Nothing could be read of it, or nothing was answered at all: neither says
  // that visitors may not read it.
  expect(await whyOf({ one: {} })).toBe("retry");
  expect(await whyOf(undefined)).toBe("retry");
});

it("leaves the unnamed ones out of a list that names others", async () => {
  expect(
    await namesOf(ctx, input, {
      field: "mixed",
      value: [
        { relationTo: "people", value: NAME_KEPT },
        { relationTo: "topics", value: { id: "2", title: "SEO", slug: "seo" } },
        { relationTo: "people", value: OPEN },
      ],
    })
  ).toEqual(["SEO", "Sara Khan"]);
});

it("goes unnamed where the one name field its collection declares was kept back", async () => {
  const entry = { id: "3", title: "entry-3", slug: "entry-3" };
  const value = { relationTo: "columnists", value: entry };
  expect(await named("mixed", value)).toBeUndefined();
  expect(await namesOf(ctx, input, { field: "mixed", value })).toEqual([]);
});

it.each([
  ["its name may be read", TITLE_KEPT, "Sara Khan"],
  ["its name was kept back", NAME_KEPT, undefined],
])("states an event's venue only where %s", async (_, venue, name) => {
  const address = { street: "1 Main Road", city: "Lahore" };
  const entry = {
    id: "p1",
    title: "Meetup",
    startDate: "2026-12-30",
    venue: { ...venue, address },
  };
  const { nodes } = await buildStructuredData(
    ctx,
    { ...input, source: { kind: "entry", collection: "posts", entry } },
    { title: "Meetup", canonical: "/events/meetup" },
    {
      origin: "https://example.com",
      brand: { name: "Acme" },
      types: { posts: { type: "event" } },
    }
  );
  const event = nodes.find(node => node["@type"] === "Event");
  expect((event?.location as { name?: string } | undefined)?.name).toBe(name);
  if (name === undefined) {
    expect(JSON.stringify(nodes)).not.toMatch(/Editor|sara|Main Road/);
  }
});

it("looks up what an entry's collection declares only where its name says nothing", async () => {
  getCollection.mockClear();
  await named("mixed", { relationTo: "people", value: OPEN });
  expect(getCollection).not.toHaveBeenCalledWith("people", expect.anything());
  await named("mixed", { relationTo: "people", value: BLANK });
  expect(getCollection).toHaveBeenCalledWith("people", expect.anything());
});
