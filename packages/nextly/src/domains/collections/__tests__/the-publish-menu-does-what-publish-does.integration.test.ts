/**
 * A document without translations is published from the menu beside Publish exactly as Publish
 * itself publishes it, on every dialect, for an entry and a Single.
 *
 * Each case makes the same document twice, publishes one each way, and compares what is live in
 * every language, what still waits and what was refused. The plausible broken versions put the
 * shared fields live without the texts, or put another language's waiting text live with them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  number,
  text,
} from "../../../config";
import { container } from "../../../di/container";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  documentRequests,
  type Doc,
} from "../../field-groups/__tests__/helpers/document-requests";
import { reviewWorkflow } from "../../workflows/preset";
import { reviewStateOf } from "../../workflows/review-api";
import { takeWorkflowStep } from "../../workflows/steps";

vi.hoisted(() => {
  process.env.NEXTLY_SECRET ??=
    "test-secret-must-be-at-least-32-characters-long!!";
});
perLanguageStorageSuite();

const LANGUAGES = ["en", "es", "fr", "pt-BR"];
const KINDS = ["entry", "Single"] as const;
type Kind = (typeof KINDS)[number];
type Way = "menu" | "Publish";
type Save = readonly [locale: string, body: Doc];
type Answer = { status: number; json: Doc };

const words = (value: string, amount: number): Doc => ({
  title: value,
  size: amount,
  box: { note: value, amount },
  card: { words: value, amount },
});
const ENGLISH: Save = [
  "en",
  { ...words("new", 2), local: { words: "new", amount: 2 } },
];
const FRENCH: Save = ["fr", { local: { words: "nouveau" } }];
const PORTUGUESE: Save = ["pt-BR", { local: { words: "novo" } }];
const MISSING = "missing";

interface Setup {
  /** The saves waiting when it is published, in order. */
  saves: readonly Save[];
  /** Saved after the approval. */
  late?: readonly Save[];
  workflow?: "approved" | "not approved";
  state?: "live" | "offline" | "never live";
  /** A site with no languages, whose document has no translated field group. */
  languages?: false;
  /** The texts are required, and those saved as `MISSING` are empty. */
  required?: true;
  /** The language the page is open in. */
  page?: string;
  /** The site's own rule for who may publish, asked of everyone but the owner. */
  mayPublish?: (asked: { locale?: string }) => boolean;
}

describeEachDialect("the publish menu, without translations", dialect => {
  let t: TestNextly | undefined;

  beforeEach(() => {
    // The clock alone: the site's own timers run as they do.
    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.now(),
      shouldAdvanceTime: true,
    });
  });

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
    vi.useRealTimers();
  });

  async function boot(setup: Setup) {
    const own = setup.languages === false;
    const required = setup.required === true;
    const inside = [text({ name: "words" }), number({ name: "amount" })];
    const kept = {
      status: true,
      versions: { drafts: true },
      ...(setup.workflow ? { workflow: reviewWorkflow() } : {}),
      ...(setup.mayPublish
        ? {
            access: {
              read: () => true,
              update: () => true,
              publish: setup.mayPublish,
            },
          }
        : {}),
      fields: [
        text({ name: "title", required }),
        number({ name: "size" }),
        group({
          name: "box",
          fields: [
            text({ name: "note", required }),
            number({ name: "amount" }),
          ],
        }),
        fieldGroup({ name: "card", component: "card" }),
        ...(own ? [] : [fieldGroup({ name: "local", component: "local" })]),
      ],
    };
    await t?.destroy();
    t = await createTestNextly({
      dialect,
      ...(own
        ? {}
        : { localization: { locales: LANGUAGES, defaultLocale: "en" } }),
      fieldGroups: [
        defineFieldGroup({ slug: "card", fields: inside }),
        ...(own
          ? []
          : [
              defineFieldGroup({
                slug: "local",
                localized: true,
                fields: inside,
              }),
            ]),
      ],
      collections: [defineCollection({ slug: "pages", ...kept })],
      singles: [defineSingle({ slug: "home", ...kept })],
    });
    const api = await documentRequests(t, await superAdminUser(t, "editor"));
    return { t, api };
  }

  /** The document as `setup` leaves it, ready to be published. */
  async function made(kind: Kind, setup: Setup) {
    const { t: site, api } = await boot(setup);
    const slug = kind === "entry" ? "pages" : "home";
    const own = setup.languages === false;
    const page = setup.page ?? "en";
    const neverLive = setup.state === "never live";
    const within = (locale: string) =>
      own ? "?" : `?locale=${locale}&fallback-locale=none&`;
    let path = `singles/${slug}`;
    if (kind === "entry") {
      const { id } = await api.ok(
        api.send("POST", `collections/${slug}/entries${within("en")}`, {
          ...words("live", 1),
          slug: "first",
          status: "draft",
        })
      );
      path = `collections/${slug}/entries/${String(id)}`;
    }
    const read = (locale: string, draft: boolean) =>
      api.ok(
        api.send(
          "GET",
          `${path}${within(locale)}status=all&depth=0&draft=${String(draft)}`
        )
      );
    const id = String((await read("en", true)).id);
    const patch = (locale: string, body: Doc) =>
      api.send("PATCH", `${path}${within(locale)}`, {
        ...body,
        _overwrite: true,
      });
    /** As trusted code, which may publish past a workflow with a reason. */
    const trusted = async (locale: string, body: Doc) => {
      const data = {
        ...body,
        status: "published",
        _overwrite: true,
        _withoutReview: { reason: "Checked by hand" },
      };
      const language = own ? {} : { locale };
      await (kind === "entry"
        ? site.nextly.update({
            collection: slug,
            id,
            ...language,
            data,
          } as never)
        : site.nextly.updateSingle({ slug, ...language, data } as never));
    };
    const save = async (saves: readonly Save[]) => {
      for (const [locale, { local, ...body }] of saves) {
        const status = neverLive ? { status: "draft" } : {};
        const mine = own ? {} : { local };
        await api.ok(patch(locale, { ...body, ...mine, ...status }));
      }
    };

    if (!neverLive) {
      const local = { words: "live", amount: 1 };
      await trusted("en", { ...words("live", 1), ...(own ? {} : { local }) });
      if (!own) await trusted("fr", { local: { words: "en ligne" } });
    }
    await save(setup.saves);
    if (setup.state === "offline") {
      const everything = { locales: "all", _overwrite: true };
      await api.ok(api.send("POST", `${path}/unpublish`, everything));
    }
    if (setup.required) await emptyWhatIsMissing(site, id);
    if (setup.workflow === "approved") {
      await approve(site, kind, slug, id);
      // Published in a later second, as people do: a field group's row is then written with
      // timestamps of its own, which the approved version does not hold.
      vi.setSystemTime(Date.now() + 2000);
    }
    await save(setup.late ?? []);

    const request = (body: Doc) =>
      api.send("POST", `${path}/publish`, {
        locales: [],
        shared: true,
        ...(own ? {} : { locale: page }),
        ...body,
      });
    const describeIt = (body: Doc = {}) => request({ describe: true, ...body });
    const version = async () => (await read(page, true))._rev;
    return {
      site,
      slug,
      id,
      path,
      save,
      request,
      describeIt,
      version,
      /** The English title as its editor sees it, a waiting change over what is live. */
      waitingTitle: async () => (await read("en", true)).title,
      /** The parts published by code, which hands `data` over itself. */
      byCode: (data: Doc, locale: string) => {
        const given = { overrideAccess: true, data };
        const parts = { locales: [], shared: true, locale } as const;
        const asked = { direction: "publish", ...parts } as const;
        return kind === "entry"
          ? site
              .getService("collectionsHandler")
              .publishParts(
                { collectionName: slug, entryId: id, ...given } as never,
                asked
              )
          : site
              .getService("singleEntryService")
              .publishParts({ slug, ...given } as never, asked);
      },
      /** As the window sends it: from the version of its description, refused or not. */
      menu: async (between?: () => Promise<void>) => {
        const { json } = await describeIt();
        const refused = json.error as
          | { data?: { described?: Doc } }
          | undefined;
        const from = (json.item ?? refused?.data?.described) as Doc | undefined;
        const _rev = from?._rev ?? (await version());
        await between?.();
        return request({ _rev });
      },
      /** As the editor's Publish sends it, from the version its page was read at. */
      publish: async (between?: () => Promise<void>) => {
        const _rev = await version();
        await between?.();
        return api.send("PATCH", `${path}${within(page)}`, {
          status: "published",
          _rev,
        });
      },
      publishPastReview: () => trusted(page, {}),
      /** What readers of each language see, and the languages whose change still waits. */
      outcome: async () => {
        const live: Record<string, Doc> = {};
        for (const locale of own ? ["en"] : LANGUAGES)
          live[locale] = plain(await read(locale, false));
        return { live, waiting: await waitingIn(site, id) };
      },
    };
  }

  /** The same document published each way: the answers, and what each leaves. */
  async function bothWays(kind: Kind, setup: Setup, meanwhile?: Save) {
    const by = async (way: Way) => {
      const doc = await made(kind, setup);
      const before = await doc.outcome();
      const between = meanwhile && (() => doc.save([meanwhile]));
      const answer = await (way === "menu"
        ? doc.menu(between)
        : doc.publish(between));
      const refused = refusalOf(answer);
      return {
        before,
        status: answer.status,
        refused,
        ...(await doc.outcome()),
      };
    };
    return { menu: await by("menu"), publish: await by("Publish") };
  }

  describe.each(KINDS)("%s", kind => {
    const orders: [string, readonly Save[]][] = [
      ["English, then French", [ENGLISH, FRENCH]],
      ["French, then English", [FRENCH, ENGLISH]],
      ["English alone", [ENGLISH]],
      ["French alone", [FRENCH]],
    ];

    describe.each<[string, Pick<Setup, "workflow">]>([
      ["without a workflow", {}],
      ["approved under a workflow", { workflow: "approved" }],
    ])("%s", (_name, review) => {
      it.each(orders)(
        "puts live what Publish does, and leaves the rest waiting: %s",
        async (_, saves) => {
          for (const page of ["en", "fr"]) {
            const setup = { saves, page, ...review };
            const { menu, publish } = await bothWays(kind, setup);

            expect(menu, `on the ${page} page`).toEqual(publish);
            // An approval covers the document as its reviewer read it, in the language saved last:
            // the texts another language keeps in a field group were not shown with it.
            const shown = !review.workflow || saves.at(-1)?.[0] === page;
            expect(menu.status, `on the ${page} page`).toBe(shown ? 200 : 400);
            if (!shown) expect(menu.live).toEqual(menu.before.live);
          }
        }
      );
    });

    it("puts every value of the language live, and leaves the other language's text waiting", async () => {
      const doc = await made(kind, { saves: [FRENCH, ENGLISH] });

      const answer = await doc.menu();

      expect(answer.status, JSON.stringify(answer.json)).toBe(200);
      const { live, waiting } = await doc.outcome();
      expect(live.en).toEqual({ status: "published", ...ENGLISH[1] });
      expect(live.fr!.local).toMatchObject({ words: "en ligne" });
      expect(waiting).toEqual(["fr"]);
    });

    it("tells the site's cache once, as Publish does", async () => {
      const told: number[] = [];
      for (const way of ["menu", "Publish"] as const) {
        const doc = await made(kind, { saves: [ENGLISH] });
        const flush = vi.fn();
        container.register("cacheRevalidator", () => ({ flush }));

        await (way === "menu" ? doc.menu() : doc.publish());

        told.push(flush.mock.calls.length);
      }
      expect(told).toEqual([1, 1]);
    });

    it("publishes the language its page is open in", async () => {
      const doc = await made(kind, { saves: [ENGLISH, FRENCH], page: "fr" });

      await doc.menu();

      const { live, waiting } = await doc.outcome();
      expect(live.fr!.local).toMatchObject({ words: "nouveau" });
      expect(live.en!.title).toBe("live");
      expect(waiting).toEqual(["en"]);
    });

    it("puts an approved change live, in a second later than its approval", async () => {
      const doc = await made(kind, { saves: [ENGLISH], workflow: "approved" });

      const answer = await doc.menu();

      expect(answer.status, JSON.stringify(answer.json)).toBe(200);
      const { live, waiting } = await doc.outcome();
      expect(live.en).toEqual({ status: "published", ...ENGLISH[1] });
      expect(waiting).toEqual([]);
    });

    it.each([
      ["not approved", { workflow: "not approved" }],
      ["changed since its approval", { workflow: "approved", late: [FRENCH] }],
    ] as const)("is refused as Publish is: %s", async (_, setup) => {
      const both = await bothWays(kind, { saves: [ENGLISH], ...setup });

      expect(both.menu.refused).toEqual([
        expect.objectContaining({ path: "shared", code: "NOT_APPROVED" }),
      ]);
      expect(both.menu).toEqual(both.publish);
      expect(both.menu.live).toEqual(both.menu.before.live);
    });

    it.each(["a signed-in person", "code"])(
      "goes past the review with a reason as Publish does, asked by %s",
      async who => {
        const setup = {
          saves: [FRENCH, ENGLISH],
          workflow: "not approved",
        } as const;
        const doc = await made(kind, setup);
        const caller =
          who === "code"
            ? { overrideAccess: true }
            : { overrideAccess: false, user: { id: "editor" } };
        const given = {
          ...caller,
          data:
            who === "code"
              ? { _overwrite: true }
              : { _rev: await doc.version() },
          withoutReview: { reason: "Checked by hand" },
        };
        const request = {
          direction: "publish",
          locales: [],
          shared: true,
        } as const;
        const answer = await (kind === "entry"
          ? doc.site.getService("collectionsHandler").publishParts(
              {
                collectionName: doc.slug,
                entryId: doc.id,
                ...given,
              } as never,
              request
            )
          : doc.site
              .getService("singleEntryService")
              .publishParts({ slug: doc.slug, ...given } as never, request));

        expect(answer.success, answer.message).toBe(true);
        const menu = await doc.outcome();
        const other = await made(kind, setup);
        await other.publishPastReview();
        expect(menu).toEqual(await other.outcome());
        expect(menu.waiting).toEqual(["fr"]);
      }
    );

    it.each(["live", "offline", "never live"] as const)(
      "judges the required texts as Publish does, described or done: %s",
      async state => {
        const [, whole] = ENGLISH;
        const lists: (readonly Save[])[] = [
          [ENGLISH],
          [FRENCH, ENGLISH],
          [["en", { ...whole, title: MISSING }]],
          [["en", { ...whole, box: { note: MISSING, amount: 2 } }]],
        ];
        for (const saves of lists) {
          const setup = { saves, state, required: true } as const;
          const { menu, publish } = await bothWays(kind, setup);
          const described = await (await made(kind, setup)).describeIt();

          expect(menu, JSON.stringify(saves)).toEqual(publish);
          expect(
            described.status,
            JSON.stringify([saves, described.json])
          ).toBe(publish.status);
        }
      }
    );

    it.each(["live", "offline", "never live"] as const)(
      "goes live whole on a site with no languages: %s",
      async state => {
        const setup = { saves: [ENGLISH], languages: false, state } as const;
        const { menu, publish } = await bothWays(kind, setup);

        expect(menu).toEqual(publish);
        expect(menu.live.en).toEqual({
          status: "published",
          ...words("new", 2),
        });
        expect(menu.waiting).toEqual([]);
      }
    );

    it("takes no value code hands over with the version, and judges that version", async () => {
      const setup = { saves: [ENGLISH, FRENCH], page: "fr" };
      const doc = await made(kind, setup);
      const before = await doc.outcome();
      const old = await doc.version();
      await doc.save([["fr", { local: { words: "encore" } }]]);
      const slipped = { title: "slipped in", size: 9 };

      const stale = await doc.byCode({ _rev: old, ...slipped }, "fr");
      const published = await doc.byCode(
        { _overwrite: true, ...slipped },
        "fr"
      );

      expect([stale.success, stale.statusCode]).toEqual([false, 409]);
      expect(published.success, published.message).toBe(true);
      const { live, waiting } = await doc.outcome();
      expect(live.fr!.local).toMatchObject({ words: "encore" });
      // The number every language shares goes live as it waited, and each title stays.
      for (const locale of LANGUAGES) {
        const { title } = before.live[locale]!;
        expect(live[locale], locale).toMatchObject({ title, size: 2 });
      }
      expect(await doc.waitingTitle()).toBe("new");
      expect(waiting).toEqual(["en"]);
    });

    it("says whether a change goes live and which languages stay waiting, and changes nothing", async () => {
      const said = async (
        doc: Awaited<ReturnType<typeof made>>,
        body: Doc = {}
      ) => ((await doc.describeIt(body)).json.item as Doc)?.waiting;
      const doc = await made(kind, { saves: [FRENCH, ENGLISH] });
      const before = await doc.outcome();

      expect(await said(doc)).toEqual({ goesLive: true, stays: ["fr"] });
      expect(await said(doc, { locale: "fr" })).toEqual({
        goesLive: true,
        stays: ["en"],
      });
      expect(await doc.outcome()).toEqual(before);
      expect(await said(await made(kind, { saves: [] }))).toEqual({
        goesLive: false,
        stays: [],
      });
    });

    it("is described at the version Publish is made from", async () => {
      for (const page of ["en", "fr"]) {
        const doc = await made(kind, { saves: [ENGLISH, FRENCH], page });

        const { item } = (await doc.describeIt()).json as { item: Doc };

        expect(item._rev, `on the ${page} page`).toBe(await doc.version());
      }
    });

    it.each([
      ["the same language", ["en", { title: "newer" }]],
      ["another language", ["fr", { local: { words: "encore" } }]],
    ] as [string, Save][])(
      "is refused as Publish is once somebody saved meanwhile, in %s",
      async (_name, meanwhile) => {
        const setup = { saves: [ENGLISH, FRENCH] };
        const { menu, publish } = await bothWays(kind, setup, meanwhile);

        expect(menu.status).toBe(409);
        expect(menu).toEqual(publish);
        expect(menu.live).toEqual(menu.before.live);
      }
    );

    it("takes a language by its older spelling, as Publish does for one release", async () => {
      const setup = { saves: [ENGLISH, PORTUGUESE], page: "pt_BR" };
      const doc = await made(kind, setup);

      const { item } = (await doc.describeIt()).json as { item: Doc };
      expect(item?.waiting).toEqual({ goesLive: true, stays: ["en"] });
      expect(item?._rev).toBe(await doc.version());

      const { menu, publish } = await bothWays(kind, setup);
      expect(menu.status).toBe(200);
      expect(menu).toEqual(publish);
      expect(menu.live["pt-BR"]!.local).toMatchObject({ words: "novo" });
      expect(menu.waiting).toEqual(["en"]);
    });

    it("refuses a language the site doesn't have, and still a choice of languages", async () => {
      const doc = await made(kind, { saves: [ENGLISH] });

      expect(
        refusalOf(await doc.request({ locale: "de", _overwrite: true }))
      ).toEqual([expect.objectContaining({ code: "UNKNOWN_LANGUAGE" })]);
      expect(
        refusalOf(await doc.request({ locales: ["fr"], _overwrite: true }))
      ).toEqual([expect.objectContaining({ code: "NOT_TRANSLATED" })]);
    });

    // A document with one status for every language is published only by a person who may publish
    // each of them, which its description asks alike.
    const RULES: [string, NonNullable<Setup["mayPublish"]>][] = [
      ["English alone", ({ locale }) => locale === "en"],
      ["any but French", ({ locale }) => locale !== "fr"],
      ["each by its name", ({ locale }) => LANGUAGES.includes(locale ?? "")],
    ];
    it.each(RULES)(
      "is described as Publish goes, where a person may publish %s",
      async (rule, mayPublish) => {
        // A shared value over a live document is judged under its save's lock too, told every
        // language and none by name: a description doesn't ask that, and Publish says it.
        const changes: [string, Doc | undefined][] = [
          ["a text", { local: { words: "new" } }],
          ["nothing", undefined],
          ...(rule === "each by its name"
            ? []
            : [["a number", { size: 2 }] satisfies [string, Doc]]),
        ];
        const asked = (["live", "offline"] as const).flatMap(state =>
          ["en", "fr"].flatMap(page =>
            changes.map(([change, body]) => ({ state, page, change, body }))
          )
        );
        const answers = [];
        for (const { state, page, change, body } of asked) {
          const saves: Save[] = body ? [[page, body]] : [];
          const by = async (way: Way) => {
            const doc = await made(kind, { saves, state, page, mayPublish });
            await userWhoMay(doc.site, "person", "publish", [doc.slug]);
            for (const right of ["read", "update"])
              await grantTo(doc.site, "person", right, [doc.slug]);
            const person = await documentRequests(doc.site, "person");
            const parts = { locales: [], shared: true, locale: page };
            const described = await person.publish(doc.path, {
              ...parts,
              describe: true,
            });
            const done = await (way === "menu"
              ? person.publish(doc.path, parts)
              : person.save(doc.path, page, { status: "published" }));
            return [described, done].map(({ status }) => status === 200);
          };
          const [described, menu] = await by("menu");
          const [, publish] = await by("Publish");
          answers.push({
            page: `${state}, ${page}, ${change}`,
            described,
            menu,
            publish,
          });
        }

        const goes = rule === "each by its name";
        expect(answers).toEqual(
          answers.map(({ page }) => ({
            page,
            described: goes,
            menu: goes,
            publish: goes,
          }))
        );
      }
    );

    it.each(["publish", "update"])(
      "asks the rights Publish asks, of a person who may only %s",
      async right => {
        const answers = [];
        for (const way of ["menu", "Publish"] as const) {
          const doc = await made(kind, { saves: [ENGLISH] });
          await userWhoMay(doc.site, "person", right, [doc.slug]);
          const person = await documentRequests(doc.site, "person");
          const answer = await (way === "menu"
            ? person.publish(doc.path, { locales: [], shared: true })
            : person.save(doc.path, "en", { status: "published" }));
          answers.push([answer.status, await doc.outcome()]);
        }
        expect(answers[0]).toEqual(answers[1]);
      }
    );
  });

  it.each([
    ["the language it names", { locale: "fr" }, "fr"],
    ["one by its older spelling", { locale: "pt_BR" }, "pt-BR"],
    ["the default language", {}, "en"],
  ])("is published by code in %s", async (_name, language, published) => {
    const saves = [ENGLISH, FRENCH, PORTUGUESE];
    const doc = await made("entry", { saves });

    await doc.site.nextly.publish({
      collection: doc.slug,
      id: doc.id,
      locales: [],
      shared: true,
      ...language,
      data: { _overwrite: true },
    });

    const { waiting } = await doc.outcome();
    expect(waiting).toEqual(
      ["en", "fr", "pt-BR"].filter(locale => locale !== published)
    );
  });
});

/** A document's values, without the ids and stamps of its rows. */
function plain(doc: Doc): Doc {
  const inner = (value: unknown) => {
    const { note, words: said, amount } = (value ?? {}) as Doc;
    const held = Object.entries({ note, words: said, amount });
    return Object.fromEntries(held.filter(([, one]) => one !== undefined));
  };
  const { status, title, size, box, card, local } = doc;
  return {
    status,
    title,
    size,
    box: inner(box),
    card: inner(card),
    ...("local" in doc ? { local: inner(local) } : {}),
  };
}

/** What a refusal names, or undefined for an answer that refuses nothing. */
function refusalOf({ json }: Answer): unknown {
  const error = json.error as
    | { code: string; message: string; data?: { errors?: unknown[] } }
    | undefined;
  return error && (error.data?.errors ?? [error.code, error.message]);
}

/** The document's waiting changes, by the language each is kept under. */
async function heldChanges(t: TestNextly, id: string) {
  return t.adapter.select<{
    id: string;
    locale: string | null;
    snapshot: unknown;
  }>("nextly_versions", {
    where: {
      and: [
        { column: "entryId", op: "=", value: id },
        { column: "versionNo", op: "IS NULL" },
      ],
    },
  });
}

async function waitingIn(t: TestNextly, id: string): Promise<string[]> {
  const held = await heldChanges(t, id);
  return held.map(({ locale }) => locale ?? "shared").sort();
}

/** `MISSING` emptied where it waits, as a text saved before the field was required. */
async function emptyWhatIsMissing(t: TestNextly, id: string): Promise<void> {
  for (const { id: part, snapshot } of await heldChanges(t, id)) {
    const stored =
      typeof snapshot === "string" ? snapshot : JSON.stringify(snapshot);
    await t.adapter.update(
      "nextly_versions",
      { snapshot: stored.replaceAll(`"${MISSING}"`, '""') },
      { and: [{ column: "id", op: "=", value: part }] }
    );
  }
}

/** Submitted and approved as it stands. */
async function approve(
  t: TestNextly,
  kind: Kind,
  scopeSlug: string,
  entryId: string
): Promise<void> {
  const scopeKind = kind === "entry" ? "collection" : "single";
  const document = { scopeKind, scopeSlug, entryId } as const;
  const caller = { kind: "user", userId: "editor" } as const;
  for (const step of ["submit", "approve"]) {
    const { parts } = await reviewStateOf(t.adapter as never, document, caller);
    const { revision, version } = parts[0]!;
    await takeWorkflowStep(
      t.adapter as never,
      {
        document,
        step,
        parts: [null],
        seen: [{ part: null, revision, version }],
        comment: "Checked",
        caller,
      } as never
    );
  }
}
