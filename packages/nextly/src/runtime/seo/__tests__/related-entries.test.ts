/**
 * A page's head is refreshed by the entries it states, not only by the page.
 *
 * The cache here is a real one in small: an answer is kept under its key and
 * tags until a tag is expired, and once its time is over it is read again,
 * the old answer standing where that read fails. A read made while another is being cached
 * gives the page none of its tags, as Next.js's `unstable_cache` behaves. So a
 * provider's read made in the wrong place shows as a page nothing refreshes.
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import {
  forgetCapabilityProviders,
  recordCapabilityProviders,
} from "../../../plugins/capabilities";
import type { PluginDefinition } from "../../../plugins/plugin-context";
import {
  clearPluginServices,
  registerPluginService,
} from "../../../plugins/services/plugin-services-registry";
import {
  applyFieldReadAccess,
  clearFieldFunctions,
  registerFieldFunctions,
} from "../../../shared/lib/field-level-registry";
import { consoleLogger } from "../../../shared/types";
import type {
  PageMetadataInput,
  PageMetadataResolver,
} from "../page-metadata-contract";

interface Kept {
  value: unknown;
  tags: string[];
  /** Seconds it is kept without a write. */
  life: number;
  /** Its time is over: read again when it is next asked for. */
  stale?: boolean;
}
const kept = new Map<string, Kept>();
/** The tags the page being rendered carries. */
let pageTags = new Set<string>();
/** Seconds the page being rendered is kept: its shortest read's. */
let pageLife = Infinity;
let keys: string[][] = [];
const insideRead = new AsyncLocalStorage<true>();

vi.mock("../../cache/cached-find", () => ({
  cachedFind: async <T>(
    reader: () => Promise<T>,
    options: { keyParts: string[]; tags: string[]; revalidate?: number | false }
  ): Promise<T> => {
    if (insideRead.getStore()) return reader();
    const life = options.revalidate || Infinity;
    pageLife = Math.min(pageLife, life);
    for (const tag of options.tags) pageTags.add(tag);
    keys.push(options.keyParts);
    const key = JSON.stringify(options.keyParts);
    const hit = kept.get(key);
    if (hit !== undefined && !hit.stale) return hit.value as T;
    let value: T;
    try {
      value = await insideRead.run(true, reader);
    } catch (error) {
      if (hit === undefined) throw error;
      return hit.value as T;
    }
    // As JSON, the one form a cache keeps.
    kept.set(key, {
      value: JSON.parse(JSON.stringify(value)) as unknown,
      tags: options.tags,
      life,
    });
    return value;
  },
}));
vi.mock("../../cache/release-cache-window", () => ({
  releaseBoundedRevalidate: async (window: number | false | undefined) =>
    window ?? false,
}));
/** The fields of a page's type that are declared hidden, at its first level. */
const hidden = new Set<string>();
/** What the registry answers for a page's type; undefined for none. */
const declared = vi.fn(async (): Promise<unknown[] | undefined> => []);
vi.mock("../../routing/declared-fields", () => ({
  declaredFieldsOf: () => declared(),
  hiddenFieldPaths: async () => hidden,
  withoutHidden: (
    document: Record<string, unknown>,
    paths: ReadonlySet<string>
  ) =>
    Object.fromEntries(
      Object.entries(document).filter(([name]) => !paths.has(name))
    ),
}));
// The languages a rule is told, which a started site's registry names.
vi.mock("../../../auth/access/rule-language", async importOriginal => ({
  ...(await importOriginal<object>()),
  registeredReadLanguagesFor: (locale: string) => ({
    locale,
    locales: [locale],
  }),
  everyLanguage: () => ({ locales: ["en"] }),
}));
/** What the Public role grants. */
let granted: string[] = [];
vi.mock(
  "../../../shared/lib/field-level-registry/caller-grants",
  async importOriginal => ({
    ...(await importOriginal<object>()),
    grantsResolver: () => async () => ({ permissions: granted, roles: [] }),
    callerAccessGrants: () => async () => ({
      permissions: granted,
      roles: [],
    }),
  })
);

/** What the site holds, and each read made of it. */
type Entries = Record<string, { id: string; title: string }>;
let people: Entries = {};
let topics: Entries = {};
/** The collections whose read throws, as one with a broken hook does. */
const failing = new Set<string>();
const find = vi.fn(
  async (args: {
    collection: string;
    where: { and: [{ id: { in: string[] } }] };
  }) => {
    if (failing.has(args.collection)) throw new Error("a broken hook");
    const held = args.collection === "topics" ? topics : people;
    const items = args.where.and[0].id.in.flatMap(id => held[id] ?? []);
    return { items, meta: { total: items.length } };
  }
);
/** The page as stored; undefined where it was never saved. */
let stored: Record<string, unknown> | undefined;
/** Core's own read of a stored document, its field rules enforced. */
const readStored =
  (kind: "collection" | "single") =>
  async (args: { collection?: string; slug?: string }) => {
    expect(args).toMatchObject({
      overrideAccess: true,
      enforceFieldAccess: true,
    });
    if (stored === undefined) throw NextlyError.notFound({});
    const entry = structuredClone(stored);
    const slug = String(args.collection ?? args.slug);
    await applyFieldReadAccess({ kind, slug, entry });
    return entry;
  };
const findByID = vi.fn(readStored("collection"));
vi.mock("../../../init", () => ({
  getCachedNextly: async () => ({
    find,
    findByID,
    findSingle: readStored("single"),
  }),
}));

const { pageMetadataFor } = await import("../page-metadata");
const { cachedRelatedEntries, readRelatedEntries } = await import(
  "../related-entries"
);

function provide(resolver: PageMetadataResolver): void {
  const name = "@test/seo";
  clearPluginServices();
  recordCapabilityProviders([
    {
      name,
      version: "1.0.0",
      nextly: ">=0.0.0",
      provides: ["page-metadata"],
      contributes: { services: { pageMetadata: () => resolver } },
    } as PluginDefinition,
  ]);
  registerPluginService(name, "pageMetadata", () => resolver);
}

/** A write to a collection: every kept read carrying its tag is dropped. */
function expire(tag: string): void {
  for (const [key, entry] of kept) {
    if (entry.tags.includes(tag)) kept.delete(key);
  }
}

/** Time passing with no write: every read kept no longer than it is stale. */
function elapse(seconds: number): void {
  for (const entry of kept.values()) entry.stale ||= entry.life <= seconds;
}

const REQUEST = {
  path: "/blog/a",
  locale: "en",
  source: {
    kind: "entry" as const,
    collection: "posts",
    entry: { id: "p1", author: "sara", topic: "guides" },
  },
  code: { title: "The route's own" },
  tags: ["nextly:posts"],
};

/** A provider titling the page by the author core read for it. */
const byAuthor = (ids: readonly string[] = ["sara"]): PageMetadataResolver => ({
  related: () => [{ field: "author", collection: "people", ids }],
  resolve: (input: PageMetadataInput) => ({
    title: String(input.related?.author?.people?.sara?.title ?? "Nobody"),
  }),
});

/** The page's title, rendered afresh: which tags it carries is told anew. */
async function titleServed(
  entry: Record<string, unknown> = REQUEST.source.entry
): Promise<unknown> {
  pageTags = new Set();
  pageLife = Infinity;
  keys = [];
  stored = entry;
  const request = { ...REQUEST, source: { ...REQUEST.source, entry } };
  return ((await pageMetadataFor(request)).title as { absolute?: string })
    .absolute;
}

beforeEach(() => {
  kept.clear();
  people = { sara: { id: "sara", title: "Sara Khan" } };
  find.mockClear();
  findByID.mockClear();
  stored = REQUEST.source.entry;
  declared.mockClear();
});
afterEach(() => {
  failing.clear();
  hidden.clear();
  declared.mockImplementation(async () => []);
  granted = [];
  clearFieldFunctions();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  clearPluginServices();
  forgetCapabilityProviders();
});

describe("the entries a page's provider asks for", () => {
  it.each([
    ["renamed", () => (people.sara!.title = "Sara Malik"), "Sara Malik"],
    ["unpublished or deleted", () => delete people.sara, "Nobody"],
  ])("refresh the page once one is %s", async (_, change, title) => {
    provide(byAuthor());
    expect(await titleServed()).toBe("Sara Khan");
    expect(pageTags).toEqual(new Set(["nextly:posts", "nextly:people"]));

    change();
    // Kept until the write's tag expires it, so the cache is what is tested.
    expect(await titleServed()).toBe("Sara Khan");
    expire("nextly:people");
    expect(await titleServed()).toBe(title);
  });

  it("are read once for a page, and not at all while it is cached", async () => {
    provide(byAuthor());
    await titleServed();
    await titleServed();
    expect(find).toHaveBeenCalledTimes(1);
  });

  it("are read in the page's language, once each, the first hundred asked", async () => {
    const ids = Array.from({ length: 150 }, (_, at) => `t${at}`);
    provide(byAuthor(["sara", ...ids, "sara"]));
    await titleServed({ id: "p1", author: ["sara", ...ids] });

    expect(find).toHaveBeenCalledTimes(1);
    expect(find.mock.calls[0]?.[0]).toMatchObject({
      collection: "people",
      locale: "en",
      status: "published",
      overrideAccess: false,
      depth: 0,
      limit: 100,
    });
    const asked = find.mock.calls[0]![0].where.and[0].id.in;
    expect(asked).toEqual(["sara", ...ids.slice(0, 99)].sort());
    expect(keys).toContainEqual([
      "nextly-page-related",
      "en",
      "people",
      ...asked,
    ]);
  });

  it("are none for a collection visitors may not read, and the page is still answered", async () => {
    find.mockRejectedValueOnce(NextlyError.authRequired());
    provide(byAuthor());
    expect(await titleServed()).toBe("Nobody");
  });

  it("cost the page only their own names where a collection's read fails, and only until it is read", async () => {
    const logged = vi.spyOn(consoleLogger, "error").mockReturnValue(undefined);
    topics = { guides: { id: "guides", title: "Guides" } };
    failing.add("people");
    provide({
      related: () => [
        { field: "author", collection: "people", ids: ["sara"] },
        { field: "topic", collection: "topics", ids: ["guides"] },
      ],
      resolve: ({ related }) => ({
        title: `${String(related?.author?.people?.sara?.title)}, ${String(related?.topic?.topics?.guides?.title)}`,
        canonical: "/blog/a",
        robots: { index: false, follow: true },
      }),
    });

    const head = await pageMetadataFor(REQUEST);
    expect(head.title).toEqual({ absolute: "undefined, Guides" });
    expect(head.alternates?.canonical).toBe("/blog/a");
    expect(head.robots).toMatchObject({ index: false });
    // The log names the collection, never the entry that was asked for.
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0]?.[1]).toMatchObject({ collection: "people" });
    expect(JSON.stringify(logged.mock.calls)).not.toContain("sara");

    failing.clear();
    expect(await titleServed()).toBe("Sara Khan, Guides");
  });

  it("fail a production render that would be kept while the database is unavailable", async () => {
    vi.spyOn(consoleLogger, "error").mockReturnValue(undefined);
    vi.stubEnv("NODE_ENV", "production");
    find.mockRejectedValueOnce(NextlyError.serviceUnavailable({}));
    provide(byAuthor());
    await expect(pageMetadataFor(REQUEST)).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    expect(await titleServed()).toBe("Sara Khan");
  });

  it("let Next.js's own signals through", async () => {
    const signal = Object.assign(new Error("NEXT_REDIRECT"), {
      digest: "NEXT_REDIRECT;replace;/elsewhere;307;",
    });
    find.mockRejectedValueOnce(signal);
    provide(byAuthor());
    await expect(pageMetadataFor(REQUEST)).rejects.toBe(signal);
  });

  it("are left out of a preview too where their collection's read fails", async () => {
    vi.spyOn(consoleLogger, "error").mockReturnValue(undefined);
    topics = { guides: { id: "guides", title: "Guides" } };
    failing.add("people");
    expect(
      await readRelatedEntries(REQUEST, [
        { field: "author", collection: "people", ids: ["sara"] },
        { field: "topic", collection: "topics", ids: ["guides"] },
      ])
    ).toEqual({
      author: {},
      topic: { topics: { guides: { id: "guides", title: "Guides" } } },
    });
  });

  it("cost a provider that asks for none nothing", async () => {
    let seen: PageMetadataInput | undefined;
    provide({
      resolve: input => {
        seen = input;
        return { title: "Plain" };
      },
    });
    expect(await titleServed()).toBe("Plain");
    expect(keys.map(([kind]) => kind)).toEqual(["nextly-page-metadata"]);
    expect(seen).not.toHaveProperty("related");
    expect(find).not.toHaveBeenCalled();
  });
});

/** The page's fields, `author` with a read rule of its own. */
const authorRead = (read: (args: never) => boolean): void =>
  registerFieldFunctions("collection", "posts", [
    { name: "showAuthor", type: "checkbox" },
    { name: "author", type: "relationship", access: { read } },
  ]);
type Rule = (args: {
  data?: Record<string, unknown>;
  permissions: string[];
}) => boolean;
const ruled = (rule: Rule): void => authorRead(rule as never);

describe("a link in a field of the page", () => {
  const POST = REQUEST.source.entry;

  it.each<[string, () => void, Record<string, unknown>, string]>([
    ["with no rule", () => undefined, POST, "Sara Khan"],
    [
      "whose rule lets visitors read it",
      () => ruled(() => true),
      POST,
      "Sara Khan",
    ],
    ["whose rule keeps visitors out", () => ruled(() => false), POST, "Nobody"],
    [
      "whose rule reads another value of the page, and allows",
      () => ruled(({ data }) => data?.showAuthor === true),
      { ...POST, showAuthor: true },
      "Sara Khan",
    ],
    [
      "whose rule reads another value of the page, and refuses",
      () => ruled(({ data }) => data?.showAuthor === true),
      { ...POST, showAuthor: false },
      "Nobody",
    ],
    [
      "whose rule throws",
      () =>
        ruled(() => {
          throw new Error("a broken rule");
        }),
      POST,
      "Nobody",
    ],
    ["that is hidden", () => void hidden.add("author"), POST, "Nobody"],
    [
      "of a type the site does not declare",
      () => void declared.mockResolvedValueOnce(undefined),
      POST,
      "Nobody",
    ],
  ])("%s", async (_, arrange, entry, title) => {
    arrange();
    provide(byAuthor());
    expect(await titleServed(entry)).toBe(title);
    // No entry is read for a field no visitor may read.
    expect(find).toHaveBeenCalledTimes(title === "Nobody" ? 0 : 1);
  });

  it.each([
    ["the link inside a group", true],
    ["the group holding it", false],
  ])("is not followed where the rule is on %s", async (_, inside) => {
    const access = { read: () => false };
    registerFieldFunctions("collection", "posts", [
      {
        name: "credits",
        type: "group",
        ...(inside ? {} : { access }),
        fields: [
          {
            name: "author",
            type: "relationship",
            ...(inside ? { access } : {}),
          },
        ],
      },
    ]);
    const entry = { id: "p1", credits: { author: "sara", role: "Editor" } };
    stored = entry;
    expect(
      await readRelatedEntries(
        { source: { kind: "entry", collection: "posts", entry } },
        [{ field: "credits.author", collection: "people", ids: ["sara"] }]
      )
    ).toEqual({});
  });

  it("is judged by a Single's own rules", async () => {
    registerFieldFunctions("single", "about", [
      { name: "author", access: { read: () => false } },
    ]);
    const document = { id: "s1", author: "sara", editor: "sara" };
    stored = document;
    expect(
      await readRelatedEntries(
        { source: { kind: "single", slug: "about", document } },
        [
          { field: "author", collection: "people", ids: ["sara"] },
          { field: "editor", collection: "people", ids: ["sara"] },
        ]
      )
    ).toEqual({ editor: { people: { sara: people.sara } } });
  });

  it.each([
    ["first", ["author", "editor"]],
    ["last", ["editor", "author"]],
  ])(
    "is named only through a field visitors may read, where one they may not links the same entry and is asked %s",
    async (_, fields) => {
      ruled(() => false);
      const entry = { id: "p1", author: "sara", editor: "sara" };
      stored = entry;
      const read = await readRelatedEntries(
        { source: { kind: "entry", collection: "posts", entry } },
        fields.map(field => ({ field, collection: "people", ids: ["sara"] }))
      );
      expect(read).toEqual({ editor: { people: { sara: people.sara } } });
      expect(find).toHaveBeenCalledTimes(1);
    }
  );

  it("is not followed where its field cannot be judged, which is logged and tried again", async () => {
    const logged = vi.spyOn(consoleLogger, "error").mockReturnValue(undefined);
    declared.mockRejectedValueOnce(new Error("a fault"));
    provide(byAuthor());
    expect(await titleServed()).toBe("Nobody");
    expect(find).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0]?.[1]).toMatchObject({ type: "posts" });
    expect(JSON.stringify(logged.mock.calls)).not.toContain("sara");

    expect(await titleServed()).toBe("Sara Khan");
  });

  it("fails a production render that would be kept where the database cannot be asked", async () => {
    vi.spyOn(consoleLogger, "error").mockReturnValue(undefined);
    vi.stubEnv("NODE_ENV", "production");
    declared.mockRejectedValueOnce(NextlyError.serviceUnavailable({}));
    provide(byAuthor());
    await expect(pageMetadataFor(REQUEST)).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
  });

  it("stops being named once a value its rule reads changes", async () => {
    ruled(({ data }) => data?.showAuthor === true);
    provide(byAuthor());
    const shown = { ...POST, showAuthor: true };
    expect(await titleServed(shown)).toBe("Sara Khan");
    // The page as its next read gives it: the document is in the key.
    expect(await titleServed({ ...shown, showAuthor: false })).toBe("Nobody");
  });

  it("stops being named once the Public role no longer grants what its rule asks", async () => {
    ruled(({ permissions }) => permissions.includes("read-bylines"));
    granted = ["read-bylines"];
    provide(byAuthor());
    expect(await titleServed()).toBe("Sara Khan");

    granted = [];
    // Kept until the page's tag expires, so the cache is what is tested. A
    // change to grants expires every collection's and Single's.
    expect(await titleServed()).toBe("Sara Khan");
    expire("nextly:posts");
    expect(await titleServed()).toBe("Nobody");
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["an id it does not link to", { author: "omar" }, "author"],
    [
      "an entry of another collection",
      { author: { relationTo: "topics", value: "sara" } },
      "author",
    ],
    ["what a field of another kind holds", { title: "A page" }, "title"],
    ["an inherited name", {}, "constructor"],
    ["an inherited name", {}, "__proto__"],
  ])("gives nothing for %s", async (_, values, field) => {
    const source = {
      kind: "entry" as const,
      collection: "posts",
      entry: { id: "p1", ...values },
    };
    const requests = [{ field, collection: "people", ids: ["sara"] }];
    const read = await readRelatedEntries({ source }, requests);
    expect(JSON.stringify(read)).not.toContain("Sara");
    expect(find).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ["an id", "sara"],
    ["a list", ["omar", "sara"]],
    ["one of several collections", { relationTo: "people", value: "sara" }],
    ["the entry read with it", { id: "sara", title: "Sara Khan" }],
  ])("is found where the field holds %s", async (_, author) => {
    provide(byAuthor());
    expect(await titleServed({ id: "p1", author })).toBe("Sara Khan");
  });

  it("is the stored one on a page served, and the typed one in a preview", async () => {
    ruled(() => true);
    stored = { id: "p1", author: "omar" };
    const page = {
      source: {
        kind: "entry" as const,
        collection: "posts",
        entry: { id: "p1", author: "sara" },
      },
    };
    const requests = [{ field: "author", collection: "people", ids: ["sara"] }];
    expect(await readRelatedEntries(page, requests)).toEqual({
      author: { people: { sara: people.sara } },
    });
    const cached = { keyParts: ["page"], tags: [] };
    expect(await cachedRelatedEntries(page, requests, cached, false)).toEqual({
      author: {},
    });
  });
});

describe("how long a page keeps whom it names", () => {
  it.each([
    ["refuses", true, "Sara Khan", "Nobody"],
    ["allows", false, "Nobody", "Sara Khan"],
  ])(
    "is 5 minutes where a field rule decided it, so one that now %s is followed",
    async (_, first, before, after) => {
      let allows = first;
      ruled(() => allows);
      provide(byAuthor());
      expect(await titleServed()).toBe(before);
      expect(pageLife).toBe(300);
      allows = !first;
      elapse(299);
      expect(await titleServed()).toBe(before);
      elapse(300);
      expect(await titleServed()).toBe(after);
    }
  );

  it("is the page's own where no field rule is set, so a field hidden later shows until then", async () => {
    provide(byAuthor());
    expect(await titleServed()).toBe("Sara Khan");
    expect(pageLife).toBe(Infinity);
    expect(findByID).not.toHaveBeenCalled();
    hidden.add("author");
    elapse(300);
    expect(await titleServed()).toBe("Sara Khan");
    expire("nextly:posts");
    expect(await titleServed()).toBe("Nobody");
  });

  it("is the page's own where a field rule is set and nothing is linked", async () => {
    ruled(() => true);
    provide({ ...byAuthor(), related: () => [] });
    expect(await titleServed()).toBe("Nobody");
    expect(pageLife).toBe(Infinity);
  });

  it("is the route's where that is shorter", async () => {
    ruled(() => true);
    provide(byAuthor());
    pageLife = Infinity;
    await pageMetadataFor({ ...REQUEST, revalidate: 60 });
    expect(pageLife).toBe(60);
  });

  /** What fails, and the switch that ends it. */
  const FAILURES: [string, () => () => void][] = [
    [
      "a rule that threw",
      () => {
        let broken = true;
        ruled(() => {
          if (broken) throw new Error("a query failed");
          return true;
        });
        provide(byAuthor());
        return () => void (broken = false);
      },
    ],
    [
      "a read of the entries that failed",
      () => {
        failing.add("people");
        provide(byAuthor());
        return () => void failing.delete("people");
      },
    ],
    [
      "a provider that could not say whom it needs",
      () => {
        let broken = true;
        const { related, resolve } = byAuthor();
        provide({
          resolve,
          related: input => {
            if (broken) throw new Error("a query failed");
            return related!(input);
          },
        });
        return () => void (broken = false);
      },
    ],
  ];
  it.each(FAILURES)(
    "is 5 minutes after %s, and it names them then, with nothing written",
    async (_, fail) => {
      vi.spyOn(consoleLogger, "error").mockReturnValue(undefined);
      const mend = fail();
      // However often it fails, the page is rendered no sooner.
      for (let render = 0; render < 2; render++) {
        expect(await titleServed()).toBe("Nobody");
        expect(pageLife).toBe(300);
        elapse(300);
      }
      mend();
      expect(await titleServed()).toBe("Sara Khan");
    }
  );

  it("is 5 minutes at most once a rule that named someone throws", async () => {
    let broken = false;
    ruled(() => {
      if (broken) throw new Error("a query failed");
      return true;
    });
    provide(byAuthor());
    expect(await titleServed()).toBe("Sara Khan");
    broken = true;
    elapse(300);
    expect(await titleServed()).toBe("Nobody");
    expect(pageLife).toBe(300);
    broken = false;
    elapse(300);
    expect(await titleServed()).toBe("Sara Khan");
  });

  it("is the same for the links a rule that throws does not guard", async () => {
    ruled(() => {
      throw new Error("a broken rule");
    });
    const entry = { id: "p1", author: "sara", editor: "sara" };
    stored = entry;
    const requests = ["author", "editor"].map(field => ({
      field,
      collection: "people",
      ids: ["sara"],
    }));
    const page = {
      source: { kind: "entry" as const, collection: "posts", entry },
    };
    const cached = { keyParts: ["page"], tags: [] };
    expect(await cachedRelatedEntries(page, requests, cached, false)).toEqual({
      editor: { people: { sara: people.sara } },
    });
  });
});

it.each<[string, PageMetadataResolver["related"]]>([
  [
    "throws",
    () => {
      throw new Error("a broken provider");
    },
  ],
  ["answers in a bad shape", () => [{ collection: "people" }] as never],
  ["asks for entries its answer then fails with", byAuthor().related],
])(
  "a page stays out of search results where the provider's related %s",
  async (_, related) => {
    vi.spyOn(consoleLogger, "error").mockReturnValue(undefined);
    const robots = { index: false, follow: true };
    pageLife = Infinity;
    provide({
      related,
      resolve: input => {
        if (input.related !== undefined) throw new Error("no name");
        return { canonical: "/a", robots };
      },
    });
    const head = await pageMetadataFor(REQUEST);
    expect(head.robots).toMatchObject({ index: false });
    expect(head.alternates?.canonical).toBe("/a");
    expect(pageLife).toBe(300);
  }
);
