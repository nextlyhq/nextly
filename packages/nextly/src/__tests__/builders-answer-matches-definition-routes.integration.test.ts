/**
 * The admin offers the Builders and Translations only to the readers who can use them, on the
 * server's answer.
 *
 * `mayChangeSchema` in the workspace answer and the definition routes ask one question, so for one
 * reader they agree: a reader holding every schema-change permission is told yes and gets past the
 * routes' permission gate; a reader holding some or none of them is told no, and the routes refuse
 * them with 403 when they try to create a collection or a Single.
 *
 * `translatableEntities` names the collections and Singles with translated fields that the reader
 * may read, and no other.
 *
 * Through the REST handler an app mounts, with real sessions and real roles, on each dialect.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { buildClaims } from "../auth/jwt/claims";
import { signAccessToken } from "../auth/jwt/sign";
import { defineCollection, defineSingle, text } from "../config";
import type { AccessRuleContext } from "../shared/types/access";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../plugins/test-nextly";
import { _recordRegisteredLocalizationForTest } from "../route-handler/auth-handler";
import { createDynamicHandlers } from "../routeHandler";
import { sanitizeConfig } from "../shared/types/config";

import { grantTo } from "./fixtures/permission-holders";

/** A localized collection with one translatable field and the access rules given. */
function translatedWith(
  slug: string,
  access: {
    read: (context: AccessRuleContext) => boolean;
    update: (context: AccessRuleContext) => boolean;
  }
) {
  return defineCollection({
    slug,
    localized: true,
    access,
    fields: [text({ name: "heading", localized: true })],
  });
}

/** The parity matrix's collections, by the languages their read rule allows. */
const PARITY: ReadonlyArray<
  [slug: string, read: (context: AccessRuleContext) => boolean]
> = [
  ["read-everywhere", () => true],
  ["read-in-french", ({ locale }) => locale === "fr"],
  ["read-in-german", ({ locale }) => locale === "de"],
  ["read-nowhere", () => false],
];

let t: TestNextly | undefined;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

const app = (): TestNextly => {
  if (t === undefined) throw new Error("not booted");
  return t;
};

async function boot(dialect: TestDialect): Promise<void> {
  t = await createTestNextly({
    dialect,
    localization: {
      locales: [
        { code: "en", label: "English" },
        { code: "fr", label: "French" },
        { code: "de", label: "German" },
      ],
      defaultLocale: "en",
    },
    collections: [
      // Translated: a localized collection with a translatable field.
      defineCollection({
        slug: "posts",
        localized: true,
        fields: [text({ name: "title", localized: true })],
      }),
      // Not translated: nothing in it is localized.
      defineCollection({ slug: "tags", fields: [text({ name: "name" })] }),
      // Translated, and its rule lets an update through only in French: a translator into French
      // may save, though the default language's update is refused.
      defineCollection({
        slug: "articles",
        localized: true,
        access: {
          read: () => true,
          update: ({ locale }: AccessRuleContext) => locale === "fr",
        },
        fields: [text({ name: "heading", localized: true })],
      }),
      // Readable only in French, editable in any language: a translator into French.
      translatedWith("reports", {
        read: ({ locale }: AccessRuleContext) => locale === "fr",
        update: () => true,
      }),
      // Readable only in French and editable only in German: no one language allows both.
      translatedWith("crossed", {
        read: ({ locale }: AccessRuleContext) => locale === "fr",
        update: ({ locale }: AccessRuleContext) => locale === "de",
      }),
      // The parity matrix: read in every language, in French alone, in German alone, or in none;
      // editable in every language.
      ...PARITY.map(([slug, read]) =>
        translatedWith(slug, { read, update: () => true })
      ),
      // Translated, and its rule throws when asked about French: that language counts as refused.
      defineCollection({
        slug: "fragile",
        localized: true,
        access: {
          read: () => true,
          update: ({ locale }: AccessRuleContext) => {
            if (locale === "fr") throw new Error("the rule could not decide");
            return false;
          },
        },
        fields: [text({ name: "heading", localized: true })],
      }),
    ],
    singles: [
      defineSingle({
        slug: "notice",
        localized: true,
        fields: [text({ name: "headline", localized: true })],
      }),
      // Readable unless German is among the languages the read is told: the worklist reads a
      // Single with every language's state, so it is told German in every target language.
      defineSingle({
        slug: "fenced-notice",
        localized: true,
        access: {
          read: ({ locales }: AccessRuleContext) =>
            !(locales ?? []).includes("de"),
          update: () => true,
        },
        fields: [text({ name: "headline", localized: true })],
      }),
    ],
  });
  const seeder = app().getService("permissionSeedService") as unknown as {
    seedSystemPermissions: () => Promise<unknown>;
  };
  await seeder.seedSystemPermissions();
  // The first person on a new site is its owner, who holds every permission: made first and
  // set aside, so each reader below holds only the grants it is given.
  await reader("owner", []);
}

/** A person with the grants given, and their session's headers. */
async function reader(
  id: string,
  grants: ReadonlyArray<[action: string, resources: string[]]>
): Promise<Record<string, string>> {
  const direct = app().nextly as unknown as {
    users: {
      create(a: {
        email: string;
        password: string;
        data: Record<string, unknown>;
      }): Promise<{ item: { id: string } }>;
    };
  };
  const email = `${id}@example.test`;
  const userId = (
    await direct.users.create({
      email,
      password: "Password123!",
      data: { name: id, isActive: true },
    })
  ).item.id;
  for (const [action, resources] of grants) {
    await grantTo(app(), userId, action, resources);
  }
  const token = await signAccessToken(
    buildClaims({
      userId,
      email,
      name: id,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  return {
    cookie: `nextly_session=${token}`,
    origin: "http://localhost",
    "content-type": "application/json",
  };
}

/** The REST handlers an app mounts, with the builder on. */
function handlers() {
  const config = sanitizeConfig({
    collections: [],
    admin: { branding: { showBuilder: true } },
  });
  const mounted = createDynamicHandlers({ config });
  // Keeps the first request from rebuilding every service: the harness's boot records no
  // localization of its own.
  _recordRegisteredLocalizationForTest(config);
  return mounted;
}

async function send(
  headers: Record<string, string>,
  method: "GET" | "POST",
  path: string,
  body?: unknown
): Promise<Response> {
  const request = new Request(`http://localhost/api/${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return handlers()[method](request, {
    // The route's segments, without the query the URL carries.
    params: Promise.resolve({ params: path.split("?")[0].split("/") }),
  });
}

/** The reader's workspace answer. */
async function workspaceOf(headers: Record<string, string>): Promise<{
  mayChangeSchema?: unknown;
  translatableEntities?: unknown;
}> {
  const response = await send(headers, "GET", "admin-meta/workspace");
  expect(response.status).toBe(200);
  const body = (await response.json()) as Record<string, unknown>;
  return (body.data ?? body) as {
    mayChangeSchema?: unknown;
    translatableEntities?: unknown;
  };
}

/**
 * The status the definition routes answer the reader's create of a collection and of a Single.
 * The bodies are empty, so a reader past the permission gate is refused for the body (400), and
 * nothing is written either way.
 */
async function definitionAnswers(headers: Record<string, string>) {
  return {
    collection: (await send(headers, "POST", "collections", {})).status,
    single: (await send(headers, "POST", "singles", {})).status,
  };
}

const EVERY_SCHEMA_CHANGE: Array<[string, string[]]> = [
  ["create", ["settings"]],
  ["update", ["settings"]],
  ["delete", ["settings"]],
];

describe.each(getConfiguredTestDialects())(
  "who may use the Builders and Translations (%s)",
  dialect => {
    it("tells a reader holding every schema-change permission yes, and the routes let them in", async () => {
      await boot(dialect);
      const builder = await reader("builder", EVERY_SCHEMA_CHANGE);

      expect((await workspaceOf(builder)).mayChangeSchema).toBe(true);
      const answers = await definitionAnswers(builder);
      expect(answers.collection).not.toBe(403);
      expect(answers.single).not.toBe(403);
      expect(answers).toEqual({ collection: 400, single: 400 });
    });

    it("tells an author no, and the routes refuse their collection and Single", async () => {
      await boot(dialect);
      const author = await reader("author", [
        ["read", ["posts"]],
        ["update", ["posts"]],
      ]);

      expect((await workspaceOf(author)).mayChangeSchema).toBe(false);
      expect(await definitionAnswers(author)).toEqual({
        collection: 403,
        single: 403,
      });
    });

    // Someone who manages the user fields, whose screens ask settings permissions of their own:
    // the admin still offers them those, and the schema's routes still refuse them.
    it("tells a reader holding only some of the schema-change permissions no, as the routes refuse them", async () => {
      await boot(dialect);
      const partial = await reader("user-fields-manager", [
        ["read", ["settings", "users"]],
        ["update", ["settings"]],
      ]);

      expect((await workspaceOf(partial)).mayChangeSchema).toBe(false);
      expect(await definitionAnswers(partial)).toEqual({
        collection: 403,
        single: 403,
      });
    });

    it("names a collection whose rule lets the reader update only in French, a language they translate into", async () => {
      await boot(dialect);
      const frenchTranslator = await reader("french-translator", [
        ["read", ["articles"]],
        ["update", ["articles"]],
      ]);

      // The default language's update is refused, so a check in the page's language would hide it.
      expect(
        (await workspaceOf(frenchTranslator)).translatableEntities
      ).toEqual(["articles"]);
    });

    it("names a collection the reader may read only in French, a language they translate into", async () => {
      await boot(dialect);
      const frenchReader = await reader("french-reader", [
        ["read", ["reports"]],
        ["update", ["reports"]],
      ]);

      expect((await workspaceOf(frenchReader)).translatableEntities).toEqual([
        "reports",
      ]);
    });

    it("names nothing the reader may read in one language and update only in another", async () => {
      await boot(dialect);
      const crossedReader = await reader("crossed-reader", [
        ["read", ["crossed"]],
        ["update", ["crossed"]],
      ]);

      expect((await workspaceOf(crossedReader)).translatableEntities).toEqual(
        []
      );
    });

    // The menu and the screen it opens answer one question: what the menu names is exactly what
    // the worklist lists work for in at least one target language, the update being open.
    it("names what the worklist lists work for in some target language, over a matrix of read rules", async () => {
      await boot(dialect);
      const slugs = PARITY.map(([slug]) => slug);
      for (const slug of slugs) {
        await app().nextly.create({
          collection: slug,
          locale: "en",
          data: { heading: `About ${slug}` },
          overrideAccess: true,
        } as never);
      }
      const translator = await reader("matrix-translator", [
        ["read", slugs],
        ["update", slugs],
      ]);

      const listed = new Set<string>();
      for (const target of ["fr", "de"]) {
        const response = await send(
          translator,
          "GET",
          `translations?locale=${target}`
        );
        expect(response.status).toBe(200);
        const body = (await response.json()) as {
          items?: Array<{ collection: string }>;
        };
        for (const row of body.items ?? []) listed.add(row.collection);
      }
      const named = (
        (await workspaceOf(translator)).translatableEntities as string[]
      ).filter(slug => slugs.includes(slug));

      expect(named).toEqual([...listed].filter(s => slugs.includes(s)).sort());
      // The matrix reaches the mechanism: some are named and some are not.
      expect(named).toEqual([
        "read-everywhere",
        "read-in-french",
        "read-in-german",
      ]);
    });

    it("names nothing a reader may read but update in no language", async () => {
      await boot(dialect);
      const readerOnly = await reader("reader-only", [["read", ["posts"]]]);

      expect((await workspaceOf(readerOnly)).translatableEntities).toEqual([]);
    });

    it("counts a language whose rule throws as refused, and still answers with the rest", async () => {
      await boot(dialect);
      const both = await reader("fragile-and-posts", [
        ["read", ["fragile", "posts"]],
        ["update", ["fragile", "posts"]],
      ]);

      // `workspaceOf` asserts the answer is a 200: one entity's rule throwing fails nothing.
      expect((await workspaceOf(both)).translatableEntities).toEqual(["posts"]);
    });

    it("names the Singles the worklist lists work for, its read told the same languages", async () => {
      await boot(dialect);
      for (const slug of ["notice", "fenced-notice"]) {
        await app().nextly.updateSingle({
          slug,
          locale: "en",
          // A first write of a Single's document: nothing read before, so nothing to keep.
          data: { headline: `About ${slug}`, _overwrite: true },
          overrideAccess: true,
        } as never);
      }
      const singles = ["notice", "fenced-notice"];
      const translator = await reader("fenced-translator", [
        ["read", singles],
        ["update", singles],
      ]);

      const listed = new Set<string>();
      for (const target of ["fr", "de"]) {
        const response = await send(
          translator,
          "GET",
          `translations?locale=${target}`
        );
        expect(response.status).toBe(200);
        const body = (await response.json()) as {
          items?: Array<{ kind: string; collection: string }>;
        };
        for (const row of body.items ?? []) {
          if (row.kind === "single") listed.add(row.collection);
        }
      }
      const named = (
        (await workspaceOf(translator)).translatableEntities as string[]
      ).filter(slug => singles.includes(slug));

      expect(named).toEqual([...listed].sort());
      // The control: one Single is named and listed, the fenced one neither.
      expect(named).toEqual(["notice"]);
    });

    it("names the translated collections and Singles the reader may update, and no other", async () => {
      await boot(dialect);
      const translator = await reader("translator", [
        ["read", ["posts", "tags"]],
        ["update", ["posts"]],
      ]);
      const singleTranslator = await reader("single-translator", [
        ["read", ["notice"]],
        ["update", ["notice"]],
      ]);
      const none = await reader("none", []);

      // `tags` may be updated but has nothing to translate, so it is not named.
      expect((await workspaceOf(translator)).translatableEntities).toEqual([
        "posts",
      ]);
      expect(
        (await workspaceOf(singleTranslator)).translatableEntities
      ).toEqual(["notice"]);
      expect((await workspaceOf(none)).translatableEntities).toEqual([]);
    });
  }
);
