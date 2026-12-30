/**
 * A detail mapped to a field inside a field group is read as one inside a group is: a link there
 * names the entry it leads to, its id names nobody, and text is the name it says.
 */
import type { PageMetadataInput, PluginContext } from "@nextlyhq/plugin-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { relatedRequestsOf } from "../related";
import type { StructuredDataRules } from "../rules";
import { keepsDayAlone, namedOf, namesOf, readDetail } from "../values";

const findBySlug = vi.hoisted(() => vi.fn());
vi.mock("@nextlyhq/plugin-sdk", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk")>()),
  getCachedNextly: async () => ({ fieldGroups: { findBySlug } }),
  publicAddressOf: async () => ({ status: "none" }),
}));

const text = (name: string) => ({ name, type: "text" });
const link = (name: string, relationTo: unknown = "people") => ({
  name,
  type: "relationship",
  relationTo,
});
const placed = (name: string, more: object) => ({
  name,
  type: "component",
  ...more,
});
const GROUPS: Record<string, unknown[]> = {
  credit: [text("words"), link("who"), link("any", ["people", "teams"])],
  quote: [text("words"), text("who")],
  deeper: [placed("credit", { component: "credit" })],
  crew: [link("who", "teams"), { name: "on", type: "date" }],
};
const FIELDS = [
  link("author"),
  placed("top", { component: "credit" }),
  {
    name: "box",
    type: "group",
    fields: [
      placed("credit", { component: "credit" }),
      placed("deeper", { component: "deeper" }),
      placed("either", { components: ["quote", "credit"] }),
      placed("gone", { component: "gone" }),
      placed("crew", { component: "crew" }),
      placed("crews", { component: "crew", repeatable: true }),
    ],
  },
];
const ctx = {
  self: { collections: {} },
  services: {
    collections: {
      getCollection: async (slug: string) => ({
        schemaDefinition: {
          fields: slug === "posts" ? FIELDS : [text("name")],
        },
      }),
    },
  },
} as unknown as PluginContext;

const ID = "0b6c7a52-person";
const PERSON = { id: ID, name: "Sara Named" };
const page = (path: string, value: unknown): PageMetadataInput => {
  const entry = path
    .split(".")
    .reduceRight<unknown>((held, part) => ({ [part]: held }), value);
  return {
    locale: "en",
    source: {
      kind: "entry",
      collection: "posts",
      entry: { id: "p1", ...(entry as object) },
    },
    code: {},
    derived: {},
  };
};
/** The rules of a site whose posts take their author from `path`. */
const mapped = (path: string) =>
  ({
    types: {
      posts: {
        type: "techArticle",
        details: { techArticle: { author: path } },
      },
    },
  }) as unknown as StructuredDataRules;

/** Who a page names as its author, mapped to `path`, alone and in a list. */
async function named(path: string, value: unknown) {
  const input = page(path, value);
  const { entry } = input.source as { entry: Record<string, unknown> };
  const read = readDetail(entry, "author", path);
  const one = await namedOf(ctx, input, read, "https://example.com");
  return { one: one?.name, list: await namesOf(ctx, input, read) };
}

beforeEach(() => {
  findBySlug.mockReset();
  findBySlug.mockImplementation(async ({ slug }: { slug: string }) =>
    slug in GROUPS ? { slug, fields: GROUPS[slug] } : null
  );
});

describe("a name in a field group", () => {
  const LINKS = ["top.who", "box.credit.who", "box.deeper.credit.who"];

  it.each(LINKS)("is the linked entry's, and never its id: %s", async path => {
    expect(await named(path, PERSON)).toEqual({
      one: "Sara Named",
      list: ["Sara Named"],
    });
    expect(await named(path, ID)).toEqual({ one: undefined, list: [] });
  });

  it.each(["box.credit.any", "top.any"])(
    "is the entry's of a link to several collections: %s",
    async path => {
      const filled = { relationTo: "people", value: PERSON };
      expect((await named(path, filled)).one).toBe("Sara Named");
      const byId = { relationTo: "people", value: ID };
      expect(await named(path, byId)).toEqual({ one: undefined, list: [] });
    }
  );

  it.each(["top.words", "box.credit.words"])(
    "is the text a text field holds: %s",
    async path => {
      expect(await named(path, "Written by hand")).toEqual({
        one: "Written by hand",
        list: ["Written by hand"],
      });
    }
  );

  it("is nobody's where the field group isn't registered", async () => {
    expect(await named("box.gone.who", ID)).toEqual({
      one: undefined,
      list: [],
    });
  });

  it.each(["box.either.who", "box.crews.who"])(
    "is said without an address, and its id names nobody, where no path names one value: %s",
    async path => {
      const input = page(path, PERSON);
      const read = { value: PERSON, field: path };
      expect(await namedOf(ctx, input, read, "https://example.com")).toEqual({
        name: "Sara Named",
      });
      expect(await named(path, ID)).toEqual({ one: undefined, list: [] });
      expect(
        await relatedRequestsOf(ctx, page(path, ID), mapped(path))
      ).toEqual([]);
    }
  );

  it.each([
    ["author", []],
    ["top.who", ["credit"]],
    ["box.deeper.credit.who", ["deeper", "credit"]],
    ["box.either.who", []],
  ])("reads only the field groups on its path: %s", async (path, slugs) => {
    findBySlug.mockImplementation(async ({ slug }: { slug: string }) => {
      if (!slugs.includes(slug)) throw new Error(`${slug} was read`);
      return { slug, fields: GROUPS[slug] };
    });
    expect((await named(path, PERSON)).one).toBe("Sara Named");
    const asked = findBySlug.mock.calls.map(([{ slug }]) => slug as string);
    expect(new Set(asked)).toEqual(new Set(slugs));
  });

  it("is asked of core by the id the page holds", async () => {
    expect(
      await relatedRequestsOf(
        ctx,
        page("box.credit.who", ID),
        mapped("box.credit.who")
      )
    ).toEqual([{ field: "box.credit.who", collection: "people", ids: [ID] }]);
  });
});

describe("a date in a field group", () => {
  it("is the day alone where its field keeps no time", async () => {
    expect(await keepsDayAlone(FIELDS, "box.crew.on")).toBe(true);
    expect(await keepsDayAlone(FIELDS, "top.words")).toBe(false);
  });
});
