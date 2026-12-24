/**
 * Taking a text field out of a group leaves everything beside it readable.
 *
 * The removed field's text stays stored under a name the group no longer has. A list in that group
 * keeps its texts row by row, so a visitor still reads them the moment the site runs without the
 * field, in every language, and a save of something else puts them live again unchanged. The removed
 * field's own text is in no answer, and is read again once the field is back.
 *
 * Broken by taking a group's stored text for its whole value over the name it no longer has: its
 * list is then no list of rows, and every row's text reads as empty, at once and for everybody, and
 * the next publish stores that. Read at every depth a group can stand at, on entries and Singles,
 * as a visitor and as an editor.
 */
import { afterEach, expect, it, vi } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  repeater,
  text,
} from "../../../config";
import { clearServices } from "../../../di/register";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { parsedValue } from "../../../shared/lib/json-column-value";

import {
  openUpgradeDatabase,
  type UpgradeDatabase,
} from "./helpers/localisation-upgrade-fixture";

// Written for per-language storage, as every installation runs it.
perLanguageStorageSuite();

/** Each test boots its site two or three times. */
const BOOT_TIMEOUT = 180_000;

type Doc = Record<string, unknown>;

/** A text, the one taken out, and a list: what each group below holds. */
const credits = (withField: boolean) => [
  text({ name: "author" }),
  ...(withField ? [text({ name: "retired" })] : []),
  repeater({ name: "links", fields: [text({ name: "label" })] }),
];

const fieldsOf = (withField: boolean) => [
  text({ name: "title" }),
  group({ name: "credits", fields: credits(withField) }),
  group({
    name: "wrapper",
    fields: [group({ name: "credits", fields: credits(withField) })],
  }),
  repeater({
    name: "items",
    fields: [group({ name: "credits", fields: credits(withField) })],
  }),
  group({
    name: "holder",
    fields: [fieldGroup({ name: "card", component: "card" })],
  }),
  fieldGroup({ name: "panel", component: "panel" }),
];

/** A document's values in one language; `links` and `items` by the ids their rows were given. */
function values(locale: string, ids: { link?: string; item?: string } = {}) {
  const own = {
    author: `author ${locale}`,
    retired: `retired ${locale}`,
    links: [{ ...(ids.link ? { id: ids.link } : {}), label: `link ${locale}` }],
  };
  return {
    title: `title ${locale}`,
    credits: own,
    wrapper: { credits: own },
    items: [{ ...(ids.item ? { id: ids.item } : {}), credits: own }],
    holder: { card: own },
    panel: { credits: own },
  };
}

/** The texts a reader finds in each group, the removed field's where it is there. */
function textsIn(document: Doc) {
  const one = (value: unknown): Doc =>
    ((Array.isArray(value) ? value[0] : value) ?? {}) as Doc;
  const own = (value: unknown) => {
    const held = one(value);
    return [
      held.author,
      one(held.links).label,
      ...(Object.hasOwn(held, "retired") ? [held.retired] : []),
    ];
  };
  return {
    title: document.title,
    group: own(document.credits),
    "group in a group": own(one(document.wrapper).credits),
    "group in a row": own(one(document.items).credits),
    "field group in a group": own(one(document.holder).card),
    "group in a field group": own(one(document.panel).credits),
  };
}

/** What each group reads in `locale`: every text but the removed field's, or that too. */
function whole(locale: string, title = `title ${locale}`, withField = false) {
  const own = [
    `author ${locale}`,
    `link ${locale}`,
    ...(withField ? [`retired ${locale}`] : []),
  ];
  return {
    title,
    group: own,
    "group in a group": own,
    "group in a row": own,
    "field group in a group": own,
    "group in a field group": own,
  };
}

describeEachDialect("a list beside a field taken out of its group", dialect => {
  let database: UpgradeDatabase | undefined;
  let t: TestNextly | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
    await database?.close();
    database = undefined;
    vi.unstubAllEnvs();
  }, BOOT_TIMEOUT);

  /** The site with the field or without it, on the test's one database. */
  async function boot(
    withField: boolean,
    locales: readonly string[]
  ): Promise<void> {
    database ??= await openUpgradeDatabase(dialect);
    clearServices();
    const lifecycle = {
      status: true,
      versions: { drafts: true },
      access: { read: () => true },
      ...(locales.length > 0 ? { localized: true } : {}),
    } as const;
    t = await createTestNextly({
      adapter: database.adapter as never,
      // Visitors read what the read rules open to everybody.
      seedPublic: true,
      fieldGroups: [
        defineFieldGroup({ slug: "card", fields: credits(withField) }),
        defineFieldGroup({
          slug: "panel",
          fields: [group({ name: "credits", fields: credits(withField) })],
        }),
      ],
      collections: [
        defineCollection({
          slug: "articles",
          ...lifecycle,
          fields: fieldsOf(withField),
        }),
      ],
      singles: [
        defineSingle({
          slug: "about",
          ...lifecycle,
          fields: fieldsOf(withField),
        }),
      ],
      ...(locales.length > 0
        ? {
            localization: {
              locales: [...locales],
              defaultLocale: locales[0],
            },
          }
        : {}),
    } as Parameters<typeof createTestNextly>[0]);
  }

  let key: string | undefined;

  /** A request as a visitor sends it, or as an editor with a key of their own. */
  async function send(
    method: "GET" | "POST" | "PATCH",
    path: string,
    { body, editor = false }: { body?: Doc; editor?: boolean } = {}
  ): Promise<{ status: number; json: Doc; document: Doc }> {
    const response = await createDynamicHandlers()[method](
      new Request(`http://localhost/api/${path}`, {
        method,
        headers: {
          origin: "http://localhost",
          "content-type": "application/json",
          ...(editor ? { authorization: `Bearer ${key}` } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      { params: Promise.resolve({ params: path.split("?")[0].split("/") }) }
    );
    const json = (await response.json()) as Doc;
    return {
      status: response.status,
      json,
      document: (json.item ?? json.data ?? json) as Doc,
    };
  }

  const within = (path: string, locale: string | undefined, more = "") =>
    `${path}?fallback-locale=none${locale ? `&locale=${locale}` : ""}${more}`;

  async function ok(answer: ReturnType<typeof send>): Promise<Doc> {
    const { status, json, document } = await answer;
    expect(status, JSON.stringify(json)).toBeLessThan(300);
    return document;
  }

  const save = (path: string, locale: string | undefined, body: Doc) =>
    ok(
      send("PATCH", within(path, locale), {
        editor: true,
        body: { ...body, _overwrite: true },
      })
    );

  /** An entry and a Single, live in each of `locales` (or in none), the field with its text. */
  async function live(
    locales: readonly (string | undefined)[]
  ): Promise<string[]> {
    const { key: made } = await t!
      .getService("apiKeyService")
      .createApiKey(await superAdminUser(t!, "editor"), {
        name: "editor",
        tokenType: "full-access",
        expiresIn: "unlimited",
      });
    key = made;
    const [first, ...others] = locales;
    const body = { ...values(first ?? "en"), status: "published" };
    const created = await ok(
      send("POST", within("collections/articles/entries", first), {
        editor: true,
        body,
      })
    );
    const paths = [
      `collections/articles/entries/${String(created.id)}`,
      "singles/about",
    ];
    await save(paths[1], first, body);
    for (const path of paths) {
      for (const locale of others) {
        // The same rows in every language: each keeps its text by the row's id.
        const held = (await ok(send("GET", within(path, first)))) as {
          credits: { links: { id: string }[] };
          items: { id: string }[];
        };
        const translated = JSON.parse(JSON.stringify(held), (_name, value) =>
          typeof value === "string"
            ? value.replace(
                new RegExp(`^(title|author|retired|link) ${first}$`),
                `$1 ${locale}`
              )
            : value
        ) as ReturnType<typeof values>;
        await save(path, locale, {
          title: translated.title,
          credits: translated.credits,
          wrapper: translated.wrapper,
          items: translated.items,
          holder: translated.holder,
          panel: translated.panel,
          status: "published",
        });
      }
    }
    return paths;
  }

  /** The documents the events of a publish carry: the Single's or the entry's, by its title. */
  async function publishedAs(single: boolean, title: string): Promise<Doc[]> {
    const events = await database!.adapter.select<{
      type: string;
      payload: unknown;
    }>("nextly_events");
    return events
      .filter(event => event.type.startsWith("single.") === single)
      .map(event => (parsedValue(event.payload) as { data: Doc }).data)
      .filter(data => data.title === title && data.status === "published");
  }

  it.each<[string, readonly string[]]>([
    ["two languages", ["en", "es"]],
    ["no languages", []],
  ])(
    "is read whole by a visitor at once, on a site with %s, and the field's own text once it is back",
    async (_site, locales) => {
      const languages = locales.length > 0 ? locales : [undefined];
      await boot(true, locales);
      const paths = await live(languages);

      await boot(false, locales);
      for (const locale of languages) {
        const said = locale ?? "en";
        for (const path of paths) {
          const answer = await send("GET", within(path, locale));
          expect(textsIn(answer.document), path).toEqual(whole(said));
          expect(JSON.stringify(answer.json)).not.toContain("retired");
        }
        const { json } = await send(
          "GET",
          within("collections/articles/entries", locale)
        );
        expect((json.items as Doc[]).map(textsIn)).toEqual([whole(said)]);
        expect(JSON.stringify(json)).not.toContain("retired");
      }

      await boot(true, locales);
      for (const locale of languages) {
        const said = locale ?? "en";
        for (const path of paths) {
          expect(
            textsIn(await ok(send("GET", within(path, locale)))),
            path
          ).toEqual(whole(said, `title ${said}`, true));
        }
      }
    },
    BOOT_TIMEOUT
  );

  it(
    "keeps its text through a save of something else, a publish, a copy and a restored version",
    async () => {
      const locales = ["en", "es"];
      await boot(true, locales);
      const paths = await live(locales);
      await boot(false, locales);

      for (const path of paths) {
        // Only the title is saved, then published.
        await save(path, "en", { title: "new" });
        expect(
          textsIn(
            await ok(
              send("GET", within(path, "en", "&draft=1"), { editor: true })
            )
          ),
          `${path}, waiting`
        ).toEqual(whole("en", "new"));
        await save(path, "en", { status: "published" });
        expect(textsIn(await ok(send("GET", within(path, "en"))))).toEqual(
          whole("en", "new")
        );
        expect(textsIn(await ok(send("GET", within(path, "es"))))).toEqual(
          whole("es")
        );
        // And so is the document the publish's events carry.
        const told = await publishedAs(path === "singles/about", "new");
        expect(told, path).not.toEqual([]);
        for (const document of told) {
          expect(textsIn(document), `${path}, event`).toEqual(
            whole("en", "new")
          );
        }

        // The version saved before the field went, restored without it.
        const { json } = await send("GET", `${path}/versions?limit=50`, {
          editor: true,
        });
        const first = Math.min(
          ...(json.items as Doc[])
            .filter(version => version.locale === "en" && version.versionNo)
            .map(version => Number(version.versionNo))
        );
        await ok(
          send("POST", `${path}/versions/${first}/restore`, {
            editor: true,
            body: { _overwrite: true },
          })
        );
        await save(path, "en", { status: "published" });
        expect(textsIn(await ok(send("GET", within(path, "en"))))).toEqual(
          whole("en")
        );
      }

      // A duplicate copies the default language.
      const copy = await ok(
        send("POST", `${paths[0]}/duplicate`, { editor: true, body: {} })
      );
      const copied = await ok(
        send(
          "GET",
          within(
            `collections/articles/entries/${String(copy.id)}`,
            "en",
            "&draft=1&status=all"
          ),
          { editor: true }
        )
      );
      expect(textsIn({ ...copied, title: "a copy" }), "copy").toEqual(
        whole("en", "a copy")
      );
    },
    BOOT_TIMEOUT
  );
});
