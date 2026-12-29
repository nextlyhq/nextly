/**
 * On every configured dialect: a page whose route reads its links as ids names
 * whom a field links to only where visitors may read that field, whatever
 * shape holds the link. The routes are the public ones, which read the page as
 * trusted; the person linked is published and public throughout.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { PluginContext } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import {
  checkbox,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  relationship,
  repeater,
  text,
} from "nextly/config";
import {
  createDynamicHandlers,
  createPublicContentRoute,
  createPublicSingleRoute,
} from "nextly/runtime";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { lastCatchUp } from "../../address-record/catch-up";
import { seoPlugin } from "../../plugin";
import { structuredDataProblems } from "../provider";

// The site is served nowhere: no request of the plugin's leaves this test.
vi.mock("../../received/fetch", async importOriginal => ({
  ...(await importOriginal<typeof import("../../received/fetch")>()),
  fetchAs: async () => ({
    kind: "failed",
    reason: "private",
    message: "Not fetched in this test.",
    redirects: [],
    ms: 0,
  }),
}));

const PERSON = "Linked Person";
const SITE = "https://acme.example";

type Fields = Parameters<typeof defineCollection>[0]["fields"];
type Access = NonNullable<Parameters<typeof relationship>[0]["access"]>;

/** A page type: its fields beside a title, and what one page of it holds. */
interface Case {
  fields: Fields;
  holds: (person: string) => Record<string, unknown>;
  /** The field each detail is read from. */
  details?: Record<string, string>;
}

/** The link in each shape a page may hold it, its field ruled by `access`. */
const shapes = (access: Access | undefined): Record<string, Case> => {
  const ruled = access === undefined ? {} : { access };
  const link = { name: "author", relationTo: "people" } as const;
  return {
    one: {
      fields: [relationship({ ...link, ...ruled })],
      holds: person => ({ author: person }),
    },
    list: {
      fields: [relationship({ ...link, hasMany: true, ...ruled })],
      holds: person => ({ author: [person] }),
    },
    several: {
      fields: [
        relationship({
          name: "author",
          relationTo: ["people", "topics"],
          ...ruled,
        }),
      ],
      holds: person => ({ author: { relationTo: "people", value: person } }),
    },
    ingroup: {
      fields: [
        group({
          name: "credits",
          fields: [relationship({ ...link, ...ruled })],
        }),
      ],
      holds: person => ({ credits: { author: person } }),
      details: { author: "credits.author" },
    },
    ongroup: {
      fields: [
        group({ name: "credits", fields: [relationship(link)], ...ruled }),
      ],
      holds: person => ({ credits: { author: person } }),
      details: { author: "credits.author" },
    },
  };
};

const signedIn: Access = { read: ({ req }) => Boolean(req.user) };
const OPEN = shapes(undefined);
const KEPT = shapes(signedIn);

/** One link whose rule reads another value of the page. */
const bySibling = (shown: boolean): Case => ({
  fields: [
    checkbox({ name: "showAuthor" }),
    relationship({
      name: "author",
      relationTo: "people",
      access: { read: ({ data }) => Boolean(data?.showAuthor) },
    }),
  ],
  holds: person => ({ showAuthor: shown, author: person }),
});

/** The same person linked by two fields, only one of which visitors may read. */
const twice = (kept: "author" | "section", first: string): Case => {
  const field = (name: string) =>
    relationship({
      name,
      relationTo: "people",
      ...(name === kept ? { access: signedIn } : {}),
    });
  const names = ["author", "section"].sort(name => (name === first ? -1 : 1));
  return {
    fields: names.map(field),
    holds: person => ({ author: person, section: person }),
    details: { author: "author", articleSection: "section" },
  };
};

/** A page that may say it is anonymous, which nobody who reads it is told. */
const hookedAway = (anonymous: boolean): Case => ({
  fields: [
    checkbox({ name: "anonymous", hooks: { afterRead: [() => null] } }),
    relationship({
      name: "author",
      relationTo: ["people", "topics"],
      access: { read: ({ data }) => data?.anonymous !== true },
    }),
  ],
  holds: person => ({
    anonymous,
    author: { relationTo: "people", value: person },
  }),
});

const prefixed = (prefix: string, cases: Record<string, Case>) =>
  Object.fromEntries(
    Object.entries(cases).map(([name, each]) => [prefix + name, each])
  );
const CASES: Record<string, Case> = {
  ...prefixed("open", OPEN),
  ...prefixed("kept", KEPT),
  siblingshown: bySibling(true),
  siblingkept: bySibling(false),
  hiddenlink: {
    fields: [
      relationship({
        name: "author",
        relationTo: "people",
        admin: { hidden: true },
      }),
    ],
    holds: person => ({ author: person }),
  },
  // The page's own link, beside a field group that holds one by the same name.
  besidefieldgroup: {
    fields: [
      relationship({ name: "author", relationTo: "people" }),
      fieldGroup({ name: "credits", component: "credit" }),
    ],
    holds: person => ({ author: person, credits: { author: person } }),
  },
  // What hides the link is on the group around it.
  hiddengroup: {
    fields: [
      group({
        name: "credits",
        admin: { hidden: true },
        fields: [relationship({ name: "author", relationTo: "people" })],
      }),
    ],
    holds: person => ({ credits: { author: person } }),
    details: { author: "credits.author" },
  },
  repeated: {
    fields: [
      repeater({
        name: "credits",
        fields: [relationship({ name: "author", relationTo: "people" })],
      }),
    ],
    holds: person => ({ credits: [{ author: person }] }),
    details: { author: "credits.author" },
  },
  // The rule reads a value the field's own read hook hides from every reader.
  anonymous: hookedAway(true),
  signed: hookedAway(false),
  throwing: shapes({
    read: () => {
      throw new Error("a broken rule");
    },
  }).one!,
  authorkeptfirst: twice("author", "author"),
  authorkeptlast: twice("author", "section"),
  sectionkeptfirst: twice("section", "section"),
  sectionkeptlast: twice("section", "author"),
};
const SHAPES = Object.keys(OPEN);
const singleOf = (name: string) => `single${name}`;
const FEEDS = SHAPES.flatMap(shape => [`open${shape}`, `kept${shape}`]);
/** A Single's link says which collection it is to where it may be to several. */
const SINGLES = ["openseveral", "keptseveral", "anonymous", "signed"];

describe.each(getConfiguredTestDialects())(
  "a page's link, for visitors (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let ctx: PluginContext;
    let person = "";
    /** Each type's page. */
    const pages: Record<string, string> = {};

    beforeAll(async () => {
      const typeOf = ({ details = { author: "author" } }: Case) => ({
        type: "techArticle" as const,
        // A copy: the plugin's options hold each object once.
        details: { techArticle: { ...details } },
      });
      const seo = seoPlugin({
        collections: Object.keys(CASES),
        singles: SINGLES.map(singleOf),
        baseUrl: SITE,
        structuredData: {
          brand: { name: "Acme" },
          types: {
            ...Object.fromEntries(
              Object.entries(CASES).map(([name, each]) => [name, typeOf(each)])
            ),
            ...Object.fromEntries(
              SINGLES.map(name => [
                `single:${singleOf(name)}`,
                typeOf(CASES[name]!),
              ])
            ),
          },
        },
        feeds: Object.fromEntries(
          FEEDS.map(name => [
            name,
            { path: `/${name}/feed.xml`, sources: [name] },
          ])
        ),
      });
      const named = (slug: string) =>
        defineCollection({
          slug,
          status: true,
          access: { read: () => true },
          fields: [text({ name: "name" })],
        });
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        // The Public role a visitor is judged by, as a site's boot grants it.
        seedPublic: true,
        plugins: [
          {
            ...seo,
            init(context) {
              ctx = context;
              return seo.init?.(context);
            },
          },
        ],
        fieldGroups: [
          defineFieldGroup({
            slug: "credit",
            fields: [relationship({ name: "author", relationTo: "people" })],
          }),
        ],
        collections: [
          named("people"),
          named("topics"),
          ...Object.entries(CASES).map(([slug, { fields }]) =>
            defineCollection({
              slug,
              status: true,
              access: { read: () => true },
              fields: [
                text({ name: "title" }),
                text({ name: "slug" }),
                ...fields,
              ],
              publicAddress: `/${slug}/{slug}`,
            })
          ),
        ],
        singles: SINGLES.map(name =>
          defineSingle({
            slug: singleOf(name),
            access: { read: () => true },
            publicAddress: `/${singleOf(name)}`,
            fields: [text({ name: "title" }), ...CASES[name]!.fields],
          })
        ),
      });
      const { item } = await t.nextly.create({
        collection: "people",
        data: { name: PERSON, status: "published" },
        overrideAccess: true,
      });
      person = String(item.id);
      for (const [collection, { holds }] of Object.entries(CASES)) {
        const page = await t.nextly.create({
          collection,
          data: {
            title: "A page",
            slug: "page",
            status: "published",
            ...holds(person),
          },
          overrideAccess: true,
        });
        pages[collection] = String(page.item.id);
      }
      for (const name of SINGLES) {
        await t.nextly.updateSingle({
          slug: singleOf(name),
          data: {
            title: "A single",
            ...CASES[name]!.holds(person),
            _overwrite: true,
          },
          overrideAccess: true,
        });
      }
      await lastCatchUp();
    }, 240_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** What a page's route serves: its article, and all of its head and graph. */
    function servedAs(head: unknown, structuredData: unknown) {
      const graph = (
        JSON.parse(String(structuredData || "{}")) as {
          "@graph"?: Record<string, unknown>[];
        }
      )["@graph"];
      return {
        article: graph?.find(node => node["@type"] === "TechArticle"),
        all: JSON.stringify([head, graph]),
      };
    }

    async function entry(name: string) {
      const route = createPublicContentRoute({
        collections: [name],
        mountPath: `/${name}`,
        nextly: t.nextly,
        depth: 0,
        trustedCollections: [name, "people", "topics"],
        render: (_, context) => context.structuredData ?? "",
      });
      const params = { slug: ["page"] };
      return servedAs(
        await route.generateMetadata({ params }),
        await route.ContentPage({ params })
      );
    }

    async function single(name: string) {
      const route = createPublicSingleRoute({
        slug: singleOf(name),
        nextly: t.nextly,
        depth: 0,
        trustedCollections: ["people", "topics"],
        render: (_, context) => context.structuredData ?? "",
      });
      return servedAs(await route.generateMetadata(), await route.SinglePage());
    }

    async function feed(name: string): Promise<string> {
      const parts = ["feed-files", name, "feed.xml"];
      const response = await createDynamicHandlers().GET(
        new Request(`${SITE}/admin/api/${parts.join("/")}`),
        { params: Promise.resolve({ params: parts }) }
      );
      return response.text();
    }

    /** Asserts that a page names the person, or says nothing of them. */
    function expectNamed(
      { article, all }: Awaited<ReturnType<typeof entry>>,
      named: boolean
    ) {
      expect(article).toBeDefined();
      if (named) {
        expect(article?.author).toMatchObject({ name: PERSON });
        return;
      }
      expect(article).not.toHaveProperty("author");
      expect(all).not.toContain(PERSON);
      expect(all).not.toContain(person);
    }

    it.each(SHAPES)(
      "names whom it links to only where they may read its field (%s)",
      async shape => {
        expectNamed(await entry(`open${shape}`), true);
        expectNamed(await entry(`kept${shape}`), false);
        expect(await feed(`open${shape}`)).toContain(PERSON);
        const kept = await feed(`kept${shape}`);
        expect(kept).toContain("<item>");
        expect(kept).not.toContain(PERSON);
      }
    );

    it("names whom a Single links to only where they may read its field", async () => {
      expectNamed(await single("openseveral"), true);
      expectNamed(await single("keptseveral"), false);
    });

    it("is judged on what the page stores, not on what a read hook answers", async () => {
      expectNamed(await entry("signed"), true);
      expectNamed(await entry("anonymous"), false);
      expectNamed(await single("signed"), true);
      expectNamed(await single("anonymous"), false);
    });

    it.each([
      ["a rule that reads another value and allows", "siblingshown", true],
      ["a rule that reads another value and refuses", "siblingkept", false],
      ["its own field beside a field group", "besidefieldgroup", true],
      ["a hidden field", "hiddenlink", false],
      ["a field in a hidden group", "hiddengroup", false],
      ["a field repeated on the page", "repeated", false],
      ["a rule that throws", "throwing", false],
    ])("is judged on the page itself: %s", async (_, name, named) => {
      const { article, all } = await entry(name);
      expect(article).toBeDefined();
      expect(all.includes(PERSON)).toBe(named);
    });

    it.each(["authorkeptfirst", "authorkeptlast"])(
      "is named only through the field they may read, where two link the same person (%s)",
      async name => {
        const { article } = await entry(name);
        expect(article).toMatchObject({ articleSection: PERSON });
        expect(article).not.toHaveProperty("author");
      }
    );

    it.each(["sectionkeptfirst", "sectionkeptlast"])(
      "is named only through the field they may read, where two link the same person (%s)",
      async name => {
        const { article } = await entry(name);
        expect(article?.author).toMatchObject({ name: PERSON });
        expect(article).not.toHaveProperty("articleSection");
      }
    );

    it.each([
      ["the page's field", "keptone", "field"],
      ["the entry it links to", "openone", "access"],
    ])(
      "is a problem that says whether visitors can't read %s",
      async (_, collection, fix) => {
        // Nobody by this id: what a visitor may not read, and what is gone,
        // are one answer.
        const author = fix === "field" ? person : "no-such-person";
        const problems = await structuredDataProblems(
          ctx,
          {
            source: {
              kind: "entry",
              collection,
              entry: {
                // The saved page, linking to someone not saved yet.
                id: pages[collection],
                title: "A page",
                slug: "page",
                status: "published",
                author,
              },
            },
            code: {},
            derived: {},
          },
          {
            readStructuredDataRules: async () => ({
              origin: SITE,
              brand: { name: "Acme" },
              types: {
                [collection]: {
                  type: "profilePage",
                  details: { profilePage: { person: "author" } },
                },
              },
            }),
          }
        );
        expect(problems.map(each => [each.detail, each.fix])).toEqual([
          ["person", fix],
        ]);
      }
    );
  }
);
