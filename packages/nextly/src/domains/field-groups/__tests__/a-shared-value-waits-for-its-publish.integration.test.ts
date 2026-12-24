/**
 * A shared value saved in a language that is not published waits for a publish: no save writes a
 * shared value onto the live document while any language is live. It is held, and goes live only
 * with a publish that includes the shared part, which needs the publish permission.
 *
 * A publish of one language that brings or finds a shared change includes the shared part, and is
 * judged as a publish of every language.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  json,
  repeater,
  text,
} from "../../../config";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  seedBuilderCollection,
  seedBuilderSingle,
} from "../../../plugins/__tests__/seed-builder-entity";
import { NextCacheRevalidator } from "../../../runtime/cache/next-cache-revalidator";
import { CollectionMutationService } from "../../collections/services/collection-mutation-service";
import { SinglePublishAllService } from "../../singles/services/single-publish-all";
import { VersionsRepository } from "../../versions/versions-repository";

import { setWebhookAuditEnabled } from "../../webhooks/recording-activation";
import { documentRequests } from "./helpers/document-requests";
import type { Doc } from "./helpers/document-requests";

const MAKER = "shared-maker";
/** May read and save, and not publish. */
const SAVER = "shared-saver";
/** Holds publish, under a rule passing a publish of French alone. */
const FRENCH_PUBLISHER = "french-publisher";
/** Holds publish, under a rule passing a publish of English alone. */
const ENGLISH_PUBLISHER = "english-publisher";
/**
 * The publish rule: for the French publisher, where every language the publish involves is French;
 * for the English publisher, where every one is English. A super admin is never asked.
 */
const oneLanguagePublish = ({
  locales,
  user,
  target,
}: {
  locales?: readonly string[];
  user?: unknown;
  target?: { kind?: string; slug?: string };
}) => {
  const who = String((user as { id?: unknown } | undefined)?.id ?? "");
  // Asked to publish an entry's shared part, the French publisher is answered with a filter
  // rather than a no: only while its shared flag reads "mine".
  if (
    who === FRENCH_PUBLISHER &&
    target?.kind === "collection" &&
    target.slug === "wait_pages" &&
    (locales ?? []).length > 1
  ) {
    return { sharedFlag: { equals: "mine" } } as unknown as boolean;
  }
  const only =
    who === FRENCH_PUBLISHER
      ? "fr"
      : who === ENGLISH_PUBLISHER
        ? "en"
        : undefined;
  return (
    only !== undefined &&
    (locales ?? []).length > 0 &&
    (locales ?? []).every(locale => locale === only)
  );
};
/** May save and publish; a field rule lets it change the ruled containers in French, not English. */
const RULED_PUBLISHER = "ruled-publisher";
/** May save and publish; the field rule lets it change the ruled containers in every language. */
const RULED_EVERYWHERE = "ruled-everywhere";
/** The ruled containers' update rule: every language for one, every language but English otherwise. */
const ruledUpdate = ({
  locale,
  user,
}: {
  locale?: string;
  user?: { id?: unknown } | null;
}) => user?.id === RULED_EVERYWHERE || locale !== "en";
/**
 * The same rule written as a language rule is documented, as a restriction on every language the
 * operation involves: it refuses wherever English is among them.
 */
const ruledByLanguages = ({
  locales,
  user,
}: {
  locales?: readonly string[];
  user?: { id?: unknown } | null;
}) => user?.id === RULED_EVERYWHERE || !(locales ?? []).includes("en");
/**
 * What each ask of the rule on `stamped` was shown, before it changed the document it was handed:
 * a key of its own, and the first line's caption.
 */
const stampedSaw: { planted: unknown; caption: unknown }[] = [];
/**
 * A rule that changes the document it is handed, as a site's rule may (`data.x ??= ...`): it adds a
 * key and edits a row of a list, then allows.
 */
const stampedUpdate = ({ data }: { data?: Record<string, unknown> }) => {
  const lines = data?.lines as { caption?: unknown }[] | undefined;
  stampedSaw.push({ planted: data?.planted, caption: lines?.[0]?.caption });
  if (data) data.planted = "planted";
  if (lines?.[0]) lines[0].caption = "mutated";
  return true;
};
/** The banner's caption a rule reads in the document it is handed. */
const bannerCaptionOf = (data: unknown) =>
  (data as { banner?: { caption?: unknown } } | undefined)?.banner?.caption;
const HOLDERS = ["an entry", "the Single"] as const;
type Holder = (typeof HOLDERS)[number];
/** The ways a save is sent: the editor's Save draft, a status-less save, and `?draft=true`. */
const PATHS = {
  "the editor's Save draft": { query: "", body: { status: "draft" } },
  "a save naming no status": { query: "", body: {} },
  "a save asking for a draft": { query: "&draft=true", body: {} },
} as const;
type Path = keyof typeof PATHS;

describeEachDialect("a shared value waits for its publish", dialect => {
  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    let t: TestNextly;
    let by: Awaited<ReturnType<typeof documentRequests>>;
    let saver: Awaited<ReturnType<typeof documentRequests>>;

    const shape = {
      localized: true,
      status: true,
      // Every version kept, so a publish can always tell which of two languages saved last.
      versions: { drafts: true, maxPerDoc: false as const },
      fields: [
        text({ name: "title" }),
        text({ name: "sharedFlag", localized: false }),
        json({ name: "sharedData", localized: false }),
        fieldGroup({ name: "hero", component: "wait_hero" }),
        fieldGroup({ name: "cards", component: "wait_card", repeatable: true }),
        // Containers keeping one structure in every language with text inside: their rows and
        // shared values are every language's, their text the language's.
        group({
          name: "banner",
          fields: [
            text({ name: "caption" }),
            text({ name: "tone", localized: false }),
          ],
        }),
        repeater({
          name: "lines",
          fields: [
            text({ name: "caption" }),
            text({ name: "tone", localized: false }),
          ],
        }),
        // A field group placed inside a named group: stored inline in the group's value, its
        // caption each language's and its tone shared.
        group({
          name: "panel",
          fields: [fieldGroup({ name: "note", component: "wait_note" })],
        }),
      ],
    };
    const access = {
      read: () => true,
      update: () => true,
      publish: oneLanguagePublish,
    };
    /** Shared fields named in each shape a name may take: a capital first, digits, an acronym. */
    const SHARED_NAMES = [
      "SharedFlag",
      "flag2",
      "SEOTitle",
      "shared_note",
    ] as const;
    const namedShape = {
      localized: true,
      status: true,
      versions: { drafts: true, maxPerDoc: false as const },
      fields: [
        text({ name: "title" }),
        ...SHARED_NAMES.map(name => text({ name, localized: false })),
      ],
    };
    // A group and a repeater each keeping one structure in every language with text inside, whose
    // changes a field rule allows in French and refuses in English.
    const ruledShape = {
      localized: true,
      status: true,
      versions: { drafts: true, maxPerDoc: false as const },
      fields: [
        text({ name: "title" }),
        // A shared field the rule lets change in French alone, refused in English.
        text({
          name: "guarded",
          localized: false,
          access: { update: ruledUpdate },
        }),
        group({
          name: "banner",
          access: { update: ruledUpdate },
          fields: [
            text({ name: "caption" }),
            text({ name: "tone", localized: false }),
          ],
        }),
        repeater({
          name: "lines",
          access: { update: ruledUpdate },
          fields: [
            text({ name: "caption" }),
            text({ name: "tone", localized: false }),
          ],
        }),
        // A field group over a component not translated: its caption is every language's where
        // components are kept as declared.
        // Its rule reads the document written: in English, the card's caption may not become
        // "held", for one the rule does not let change it in every language.
        fieldGroup({
          name: "card",
          component: "wait_plain_card",
          access: {
            update: ({
              locale,
              user,
              data,
            }: {
              locale?: string;
              user?: { id?: unknown } | null;
              data?: unknown;
            }) =>
              user?.id === RULED_EVERYWHERE ||
              locale !== "en" ||
              (data as { card?: { caption?: unknown } } | undefined)?.card
                ?.caption !== "held",
          },
        }),
        // A shared field no rule guards.
        text({ name: "plainShared", localized: false }),
        // Field groups whose shared child carries its own update rule: one reading `locale`, one
        // reading `locales`.
        fieldGroup({ name: "part", component: "wait_ruled_part" }),
        fieldGroup({ name: "scoped", component: "wait_scoped_part" }),
        // Field groups keeping their values whole, each placing one kept per language: in the
        // first, the shared caption's rule reads the note placed inside; in the second, the note
        // placed inside carries a rule of its own.
        fieldGroup({ name: "boxed", component: "wait_outer" }),
        fieldGroup({ name: "framed", component: "wait_framed" }),
        // A shared field whose rule changes the document it is handed.
        text({
          name: "stamped",
          localized: false,
          access: { update: stampedUpdate },
        }),
        // A translated audience, and a shared field whose rule reads it for everyone: no change
        // while the document's audience is private.
        text({ name: "audience" }),
        text({
          name: "pinned",
          localized: false,
          access: {
            update: ({ data }: { data?: unknown }) =>
              (data as { audience?: unknown } | undefined)?.audience !==
              "private",
          },
        }),
      ],
    };
    // A shared field the rule lets change in every language but French, for one it does not let
    // change it everywhere.
    const pricedShape = {
      localized: true,
      status: true,
      versions: { drafts: true, maxPerDoc: false as const },
      fields: [
        text({ name: "title" }),
        text({
          name: "priced",
          localized: false,
          access: {
            update: ({
              locale,
              user,
            }: {
              locale?: string;
              user?: { id?: unknown } | null;
            }) => user?.id === RULED_EVERYWHERE || locale !== "fr",
          },
        }),
      ],
    };
    const ruledAccess = {
      read: () => true,
      update: () => true,
      publish: () => true,
    };
    // A group with a translated caption and a shared tone, and shared fields whose rules, in French,
    // read that caption, French's own text: one let change only while it is "approved", one
    // refused while it is "locked".
    const vettedShape = {
      localized: true,
      status: true,
      versions: { drafts: true, maxPerDoc: false as const },
      fields: [
        text({ name: "title" }),
        group({
          name: "banner",
          fields: [
            text({ name: "caption" }),
            text({ name: "tone", localized: false }),
          ],
        }),
        text({
          name: "vetted",
          localized: false,
          access: {
            update: ({ data, locale }: { data?: unknown; locale?: string }) =>
              locale !== "fr" || bannerCaptionOf(data) === "approved",
          },
        }),
        text({
          name: "frozen",
          localized: false,
          access: {
            update: ({ data, locale }: { data?: unknown; locale?: string }) =>
              locale !== "fr" || bannerCaptionOf(data) !== "locked",
          },
        }),
      ],
    };
    // A translated value required where the language does not fall back, and a shared value.
    const requiredShape = {
      localized: true,
      status: true,
      versions: { drafts: true, maxPerDoc: false as const },
      fields: [
        text({ name: "title" }),
        text({ name: "heading", required: true }),
        text({ name: "tagline", localized: false }),
      ],
    };
    // A document that keeps no pending change: no drafts.
    const plainShape = {
      localized: true,
      status: true,
      fields: [
        text({ name: "title" }),
        text({ name: "sharedFlag", localized: false }),
      ],
    };
    // A collection carrying the system title and slug, declaring neither.
    const untitledShape = {
      localized: true,
      status: true,
      versions: { drafts: true, maxPerDoc: false as const },
      fields: [
        text({ name: "headline" }),
        text({ name: "sharedFlag", localized: false }),
      ],
    };
    // A save naming no status is made a draft, as a hook keeping restores unpublished would.
    const draftingHooks = {
      beforeChange: [
        ({ data }: { data?: unknown }): unknown => {
          const sent = (data ?? {}) as Record<string, unknown>;
          return sent.status === undefined
            ? { ...sent, status: "draft" }
            : sent;
        },
      ],
    };
    // A save that only takes the document down to a draft also stamps a shared value, as a hook
    // keeping an archive date would.
    const archiveHooks = {
      beforeChange: [
        ({ data }: { data?: unknown }): unknown => {
          const sent = (data ?? {}) as Record<string, unknown>;
          const statusOnly = Object.keys(sent).every(
            key => key === "status" || key.startsWith("_")
          );
          return sent.status === "draft" && statusOnly
            ? { ...sent, sharedFlag: "archived" }
            : sent;
        },
      ],
    };

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        // A field group with a translated heading, a shared stamp and a nested group of its own,
        // and a list of cards each holding a shared tone.
        fieldGroups: [
          defineFieldGroup({
            slug: "wait_hero",
            fields: [
              text({ name: "heading" }),
              text({ name: "stamp", localized: false }),
              fieldGroup({ name: "badge", component: "wait_badge" }),
            ],
          }),
          defineFieldGroup({
            slug: "wait_badge",
            fields: [text({ name: "tone", localized: false })],
          }),
          defineFieldGroup({
            slug: "wait_note",
            fields: [
              text({ name: "caption" }),
              text({ name: "tone", localized: false }),
            ],
          }),
          // A shared child whose own update rule lets it change in French alone.
          defineFieldGroup({
            slug: "wait_ruled_part",
            fields: [
              text({ name: "caption" }),
              text({
                name: "tone",
                localized: false,
                access: { update: ruledUpdate },
              }),
            ],
          }),
          // A shared child whose own update rule refuses wherever English is involved.
          defineFieldGroup({
            slug: "wait_scoped_part",
            fields: [
              text({ name: "caption" }),
              text({
                name: "tone",
                localized: false,
                access: { update: ruledByLanguages },
              }),
            ],
          }),
          // A translated note, in rows of its own per language.
          defineFieldGroup({
            slug: "wait_inner",
            localized: true,
            fields: [text({ name: "note" })],
          }),
          // A caption kept on the field group's one row, every language's, whose rule reads the
          // value written and the note placed inside: not "held" while the note is locked. The
          // caption as it stands passes it whatever the note says, so only the document as the
          // write leaves it, read with that language's own note, refuses.
          defineFieldGroup({
            slug: "wait_outer",
            fields: [
              text({
                name: "caption",
                access: {
                  update: ({ data }: { data?: unknown }) => {
                    const box = data as
                      | { caption?: unknown; noted?: { note?: unknown } }
                      | undefined;
                    return (
                      box?.caption !== "held" || box.noted?.note !== "locked"
                    );
                  },
                },
              }),
              fieldGroup({ name: "noted", component: "wait_inner" }),
            ],
          }),
          // A translated note whose rule lets nobody change it in English.
          defineFieldGroup({
            slug: "wait_framed_inner",
            localized: true,
            fields: [
              text({
                name: "note",
                access: {
                  update: ({ locale }: { locale?: string }) => locale !== "en",
                },
              }),
            ],
          }),
          defineFieldGroup({
            slug: "wait_framed",
            fields: [
              text({ name: "caption" }),
              fieldGroup({ name: "noted", component: "wait_framed_inner" }),
            ],
          }),
          defineFieldGroup({
            slug: "wait_plain_card",
            fields: [text({ name: "caption" }), text({ name: "label" })],
          }),
          defineFieldGroup({
            slug: "wait_card",
            fields: [
              text({ name: "caption" }),
              text({ name: "tone", localized: false }),
            ],
          }),
        ],
        collections: [
          defineCollection({
            slug: "wait_pages",
            ...shape,
            access: { create: () => true, ...access },
          }),
          defineCollection({
            slug: "wait_names",
            ...namedShape,
            access: { create: () => true, ...access },
          }),
          defineCollection({
            slug: "wait_archive",
            ...shape,
            access: { create: () => true, ...access },
            hooks: archiveHooks,
          }),
          defineCollection({
            slug: "wait_plain",
            ...plainShape,
            access: { create: () => true, ...access },
          }),
          defineCollection({
            slug: "wait_untitled",
            ...untitledShape,
            access: { create: () => true, ...access },
          }),
          defineCollection({
            slug: "wait_drafting",
            ...shape,
            access: { create: () => true, ...access },
            hooks: draftingHooks,
          }),
          defineCollection({
            slug: "wait_priced",
            ...pricedShape,
            access: { create: () => true, ...ruledAccess },
          }),
          defineCollection({
            slug: "wait_ruled",
            ...ruledShape,
            access: { create: () => true, ...ruledAccess },
          }),
          defineCollection({
            slug: "wait_vetted",
            ...vettedShape,
            access: { create: () => true, ...ruledAccess },
          }),
          defineCollection({
            slug: "wait_required",
            ...requiredShape,
            access: { create: () => true, ...ruledAccess },
          }),
        ],
        singles: [
          defineSingle({ slug: "wait_home", ...shape, access }),
          defineSingle({ slug: "wait_names_home", ...namedShape, access }),
          defineSingle({
            slug: "wait_archive_home",
            ...shape,
            access,
            hooks: archiveHooks,
          }),
          defineSingle({ slug: "wait_plain_home", ...plainShape, access }),
          defineSingle({
            slug: "wait_drafting_home",
            ...shape,
            access,
            hooks: draftingHooks,
          }),
          defineSingle({
            slug: "wait_ruled_home",
            ...ruledShape,
            access: ruledAccess,
          }),
          defineSingle({
            slug: "wait_vetted_home",
            ...vettedShape,
            access: ruledAccess,
          }),
          defineSingle({
            slug: "wait_priced_home",
            ...pricedShape,
            access: ruledAccess,
          }),
          defineSingle({
            slug: "wait_required_home",
            ...requiredShape,
            access: ruledAccess,
          }),
        ],
        localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
      });
      await superAdminUser(t, MAKER);
      const plainSlugs = ["wait_plain", "wait_plain_home", "wait_untitled"];
      await userWhoMay(t, SAVER, "read", [
        "wait_pages",
        "wait_home",
        "wait_names",
        "wait_names_home",
        ...plainSlugs,
      ]);
      await grantTo(t, SAVER, "update", [
        "wait_pages",
        "wait_home",
        "wait_names",
        "wait_names_home",
        ...plainSlugs,
      ]);
      await userWhoMay(t, FRENCH_PUBLISHER, "read", [
        "wait_pages",
        "wait_home",
        ...plainSlugs,
      ]);
      for (const publisher of [FRENCH_PUBLISHER, ENGLISH_PUBLISHER]) {
        if (publisher === ENGLISH_PUBLISHER) {
          await userWhoMay(t, publisher, "read", [
            "wait_pages",
            "wait_home",
            "wait_names",
            "wait_names_home",
          ]);
        }
        for (const action of ["update", "publish"]) {
          await grantTo(t, publisher, action, [
            "wait_pages",
            "wait_home",
            "wait_names",
            "wait_names_home",
            ...plainSlugs,
          ]);
        }
      }
      for (const person of [RULED_PUBLISHER, RULED_EVERYWHERE]) {
        const ruled = [
          "wait_ruled",
          "wait_ruled_home",
          "wait_priced",
          "wait_required",
          "wait_required_home",
          "wait_priced_home",
          "wait_vetted",
          "wait_vetted_home",
        ];
        await userWhoMay(t, person, "read", ruled);
        for (const action of ["create", "update", "publish"]) {
          await grantTo(t, person, action, ruled);
        }
      }
    }, 120_000);

    beforeEach(async () => {
      by = await documentRequests(t, MAKER);
      saver = await documentRequests(t, SAVER);
    });

    afterAll(async () => {
      await t?.destroy();
    });

    /** The Single afresh: no language live, nothing held, so a save writes in place. */
    async function singleAfresh(path: string): Promise<void> {
      const down = await by.send("POST", `${path}/unpublish`, {
        locales: "all",
        shared: true,
        _overwrite: true,
      });
      expect(down.status, JSON.stringify(down.json)).toBeLessThan(500);
      // Every change an earlier case left held, each language's and the shared part's, which no
      // request discards for a Single alone.
      await t.adapter.delete("nextly_versions", {
        and: [
          { column: "scopeKind", op: "=", value: "single" },
          { column: "scopeSlug", op: "=", value: "wait_home" },
          { column: "versionNo", op: "IS NULL" },
        ],
      });
    }

    /** An entry, or the Single, published in English only, its shared `sharedFlag` "live". */
    async function publishedInEnglish(what: Holder): Promise<string> {
      let path = "singles/wait_home";
      if (what === "an entry") {
        const created = await by.ok(
          by.send(
            "POST",
            "collections/wait_pages/entries?locale=en&fallback-locale=none",
            { title: "one", status: "published" }
          )
        );
        path = `collections/wait_pages/entries/${String(created.id)}`;
      } else {
        await singleAfresh(path);
      }
      await by.ok(
        by.save(path, "en", {
          title: "one",
          sharedFlag: "live",
          status: "published",
        })
      );
      return path;
    }

    const liveFlag = async (path: string) =>
      (await by.read(path, "en")).sharedFlag;

    it.each(
      HOLDERS.flatMap(what =>
        (Object.keys(PATHS) as Path[]).flatMap(path =>
          (
            [
              ["by one who may publish", MAKER],
              ["by one who may only save", SAVER],
            ] as const
          ).map(([who, person]) => ({ what, path, who, person }))
        )
      )
    )(
      "a French save never changes $what's live shared value: $path, $who",
      async ({ what, path: way, person }) => {
        const path = await publishedInEnglish(what);
        const as = person === MAKER ? by : saver;
        const { query, body } = PATHS[way];
        const saved = await as.send(
          "PATCH",
          `${path}?locale=fr&fallback-locale=none${query}`,
          { title: "un", sharedFlag: "held", ...body, _overwrite: true }
        );
        expect(saved.status, JSON.stringify(saved.json)).toBeLessThan(300);
        // Nothing goes live with the save.
        expect(await liveFlag(path)).toBe("live");
        // French's own draft read shows what French saved.
        expect(await by.read(path, "fr", "&status=all&draft=1")).toMatchObject({
          title: "un",
          sharedFlag: "held",
        });
        // Put live only by a publish that includes the shared part, which one who may only save
        // cannot make.
        const refused = await saver.publish(path, {
          locales: ["fr"],
          shared: true,
        });
        expect(
          refused.status,
          JSON.stringify(refused.json)
        ).toBeGreaterThanOrEqual(400);
        expect(await liveFlag(path)).toBe("live");
        const published = await by.publish(path, {
          locales: ["fr"],
          shared: true,
        });
        expect(published.status, JSON.stringify(published.json)).toBeLessThan(
          300
        );
        expect(await liveFlag(path)).toBe("held");
      }
    );

    // Kept by part, every language's draft read shows the held shared value, and says one waits.
    it.each(HOLDERS)(
      "shows %s's held shared value in every language's draft, never live",
      async what => {
        if (!perLanguageStorage) return;
        const path = await publishedInEnglish(what);
        await by.ok(
          by.save(path, "fr", {
            title: "un",
            sharedFlag: "held",
            status: "draft",
          })
        );
        for (const locale of ["en", "fr"]) {
          expect(
            await by.read(path, locale, "&status=all&draft=1")
          ).toMatchObject({
            sharedFlag: "held",
          });
        }
        expect(await liveFlag(path)).toBe("live");
      }
    );

    // A publish of French alone that brings a shared value, or finds one held, changes every language,
    // so it is judged as a publish of the shared part too.
    it.each(
      HOLDERS.flatMap(what =>
        (
          ["in the publish", "held already", "held in French's change"] as const
        ).map(shared => ({
          what,
          shared,
        }))
      )
    )(
      "a publish of French alone that changes $what's shared value asks the shared part's permission, $shared",
      async ({ what, shared }) => {
        const path = await publishedInEnglish(what);
        const frenchPublisher = await documentRequests(t, FRENCH_PUBLISHER);
        if (shared === "held already") {
          await by.ok(by.save(path, "en", { sharedFlag: "held" }));
        }
        if (shared === "held in French's change") {
          await by.ok(
            by.save(path, "fr", {
              title: "un",
              sharedFlag: "held",
              status: "draft",
            })
          );
        }
        const answer = await frenchPublisher.save(path, "fr", {
          title: "un",
          ...(shared === "in the publish" ? { sharedFlag: "brought" } : {}),
          status: "published",
        });
        // Kept whole, English's held change is English's own and a French publish leaves it held.
        if (shared !== "held already" || perLanguageStorage) {
          expect(
            answer.status,
            JSON.stringify(answer.json)
          ).toBeGreaterThanOrEqual(400);
        }
        expect(await liveFlag(path)).toBe("live");
      }
    );

    // Kept whole, French's held change carries its shared edit: a publish of French alone is
    // refused, and the refusal says who may publish the shared part with it.
    it.each(HOLDERS)(
      "refuses publishing French alone while its held change edits %s's shared value",
      async what => {
        if (perLanguageStorage) return;
        const path = await publishedInEnglish(what);
        await by.ok(
          by.save(path, "fr", {
            title: "un",
            sharedFlag: "held",
            status: "draft",
          })
        );
        const refused = await by.publish(path, { locales: ["fr"] });
        expect(
          refused.status,
          JSON.stringify(refused.json)
        ).toBeGreaterThanOrEqual(400);
        const answer = JSON.stringify(refused.json);
        expect(answer).toContain("SHARED_EDITS_PENDING");
        expect(answer).toContain(
          "Publishing the shared part needs someone allowed to publish every language; to publish French (fr) alone, discard the shared changes first."
        );
        expect(await liveFlag(path)).toBe("live");
      }
    );

    // English a draft, French live: English's shared save is held too, since French shows it.
    it.each(HOLDERS)(
      "holds %s's shared value saved in English while only French is live",
      async what => {
        const path = await publishedInEnglish(what);
        await by.ok(by.save(path, "fr", { title: "un", status: "draft" }));
        const french = await by.publish(path, { locales: ["fr"] });
        expect(french.status, JSON.stringify(french.json)).toBeLessThan(300);
        const english = await by.send("POST", `${path}/unpublish`, {
          locales: ["en"],
          _overwrite: true,
        });
        expect(english.status, JSON.stringify(english.json)).toBeLessThan(300);
        expect((await by.read(path, "fr")).sharedFlag).toBe("live");
        await by.ok(
          by.save(path, "en", { sharedFlag: "held", status: "draft" })
        );
        expect((await by.read(path, "fr")).sharedFlag).toBe("live");
      }
    );

    // Two languages save the shared field before a publish: the later save is the one held.
    it.each(HOLDERS)(
      "holds the later of two languages' saves of %s's shared value",
      async what => {
        const path = await publishedInEnglish(what);
        await by.ok(
          by.save(path, "fr", {
            title: "un",
            sharedFlag: "from fr",
            status: "draft",
          })
        );
        await by.ok(
          by.save(path, "de", {
            title: "eins",
            sharedFlag: "from de",
            status: "draft",
          })
        );
        expect(await liveFlag(path)).toBe("live");
        const published = await by.publish(path, { locales: "all" });
        expect(published.status, JSON.stringify(published.json)).toBeLessThan(
          300
        );
        expect(await liveFlag(path)).toBe("from de");
      }
    );

    // English itself, published, saving the shared field without publishing: held, as before.
    it.each(HOLDERS)(
      "holds %s's shared value saved in English while English is published",
      async what => {
        const path = await publishedInEnglish(what);
        await by.ok(by.save(path, "en", { sharedFlag: "held" }));
        expect(await liveFlag(path)).toBe("live");
      }
    );

    /** An entry, or the Single, live in English and French, its shared `sharedFlag` "live". */
    async function liveInEnglishAndFrench(what: Holder): Promise<string> {
      const path = await publishedInEnglish(what);
      await by.ok(by.save(path, "fr", { title: "un", status: "draft" }));
      const french = await by.publish(path, { locales: ["fr"] });
      expect(french.status, JSON.stringify(french.json)).toBeLessThan(300);
      return path;
    }

    // A publish of one language never puts an older shared value back over a newer live one. French
    // holds a change of its own, saved before English publishes a newer shared value. Where the
    // shared part is a draft of its own (per-language storage), French's change holds no shared
    // value: its publish puts French live and leaves the newer value, unless it carries a newer
    // shared change itself. Where each language's change is kept whole, French's holds the shared
    // value as it was when it began, and its publish is refused until it takes the live values.
    it.each(
      HOLDERS.flatMap(what =>
        (["the publish route", "a status publish"] as const).flatMap(door =>
          (["its own language", "a newer shared change"] as const).map(
            carrying => ({ what, door, carrying })
          )
        )
      )
    )(
      "keeps $what's newer live shared value when a French publish through $door carries $carrying",
      async ({ what, door, carrying }) => {
        const path = await liveInEnglishAndFrench(what);
        await by.ok(by.save(path, "fr", { title: "deux" }));
        await by.ok(
          by.save(path, "en", { sharedFlag: "newer", status: "published" })
        );
        const newest = carrying === "a newer shared change";
        let answer;
        if (door === "the publish route") {
          if (newest)
            await by.ok(by.save(path, "fr", { sharedFlag: "newest" }));
          answer = await by.publish(path, {
            locales: ["fr"],
            ...(newest ? { shared: true } : {}),
          });
        } else {
          answer = await by.save(path, "fr", {
            ...(newest ? { sharedFlag: "newest" } : {}),
            status: "published",
          });
        }
        const shared = perLanguageStorage && newest ? "newest" : "newer";
        if (perLanguageStorage) {
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        } else {
          // Refused as the publish of a change older than the shared part it would write.
          expect(answer.status, JSON.stringify(answer.json)).toBe(
            door === "the publish route" && !newest ? 400 : 409
          );
        }
        for (const locale of ["en", "fr"]) {
          expect((await by.read(path, locale)).sharedFlag).toBe(shared);
        }
        expect((await by.read(path, "fr")).title).toBe(
          perLanguageStorage ? "deux" : "un"
        );
      }
    );

    // A version restored is a save naming no status: its shared value waits as any other does.
    it.each(HOLDERS)(
      "a French version restored never changes %s's live shared value",
      async what => {
        let path = "singles/wait_home";
        if (what === "an entry") {
          const created = await by.ok(
            by.send(
              "POST",
              "collections/wait_pages/entries?locale=en&fallback-locale=none",
              { title: "one", status: "draft" }
            )
          );
          path = `collections/wait_pages/entries/${String(created.id)}`;
        } else {
          await singleAfresh(path);
        }
        // Nothing live yet: French's save writes in place, and its version records "old".
        await by.ok(
          by.save(path, "fr", {
            title: "un",
            sharedFlag: "old",
            status: "draft",
          })
        );
        await by.ok(
          by.save(path, "en", {
            title: "one",
            sharedFlag: "live",
            status: "published",
          })
        );
        expect(await liveFlag(path)).toBe("live");
        const restored = await by.restore(
          path,
          "fr",
          snapshot => snapshot.sharedFlag === "old"
        );
        expect(restored.status, JSON.stringify(restored.json)).toBeLessThan(
          300
        );
        expect(await liveFlag(path)).toBe("live");
        expect(await by.read(path, "fr", "&status=all&draft=1")).toMatchObject({
          sharedFlag: "old",
        });
      }
    );

    // Server code's own save, which no rule judges, waits for a publish of the shared part too.
    it.each(
      HOLDERS.flatMap(what =>
        (["naming no status", "naming a draft"] as const).map(named => ({
          what,
          named,
        }))
      )
    )(
      "a trusted French save never changes $what's live shared value, $named",
      async ({ what, named }) => {
        const path = await publishedInEnglish(what);
        const data = {
          title: "un",
          sharedFlag: "held",
          ...(named === "naming a draft" ? { status: "draft" } : {}),
          _overwrite: true,
        };
        if (what === "an entry") {
          await t.nextly.update({
            collection: "wait_pages",
            id: path.split("/").pop(),
            data,
            locale: "fr",
          } as never);
        } else {
          await t.nextly.updateSingle({
            slug: "wait_home",
            data,
            locale: "fr",
          } as never);
        }
        expect(await liveFlag(path)).toBe("live");
      }
    );

    // A batch, and a save on a transaction server code holds, write the default language: with
    // English a draft and French live, their shared value waits for French's sake.
    it.each(["a batch save", "a save on a held transaction"] as const)(
      "holds an entry's shared value from %s while only French is live",
      async way => {
        const path = await liveInEnglishAndFrench("an entry");
        const id = path.split("/").pop() as string;
        const english = await by.send("POST", `${path}/unpublish`, {
          locales: ["en"],
          _overwrite: true,
        });
        expect(english.status, JSON.stringify(english.json)).toBeLessThan(300);
        if (way === "a batch save") {
          const batch = await by.send(
            "POST",
            "collections/wait_pages/entries/bulk-update",
            { ids: [id], data: { sharedFlag: "held", _overwrite: true } }
          );
          expect(batch.status, JSON.stringify(batch.json)).toBeLessThan(300);
        } else {
          const service = t.getService("collectionService");
          await service.withTransaction(tx =>
            service.updateEntryInTransaction(
              tx,
              "wait_pages",
              id,
              { sharedFlag: "held", _overwrite: true },
              { overrideAccess: true } as never
            )
          );
        }
        expect((await by.read(path, "fr")).sharedFlag).toBe("live");
      }
    );

    // Taking one language down in the save that changes a shared value another live language
    // shows is refused, and nothing of it is written; taken down alone, it goes down.
    it.each(
      HOLDERS.flatMap(what =>
        (["fr", "en"] as const).map(locale => ({ what, locale }))
      )
    )(
      "refuses taking $what's $locale down with a shared change while another language is live",
      async ({ what, locale }) => {
        const path = await liveInEnglishAndFrench(what);
        const other = locale === "fr" ? "en" : "fr";
        const refused = await by.save(path, locale, {
          sharedFlag: "changed",
          status: "draft",
        });
        expect(refused.status, JSON.stringify(refused.json)).toBe(409);
        // The refusal says how to make the change instead.
        expect(JSON.stringify(refused.json)).toContain(
          "unpublish the language on its own first"
        );
        expect((await by.read(path, other)).sharedFlag).toBe("live");
        expect((await by.read(path, locale)).sharedFlag).toBe("live");
        const down = await by.send("POST", `${path}/unpublish`, {
          locales: [locale],
          _overwrite: true,
        });
        expect(down.status, JSON.stringify(down.json)).toBeLessThan(300);
        expect((await by.read(path, other)).sharedFlag).toBe("live");
      }
    );

    // A held save changes nothing a visitor sees, so no cached page of the document is expired
    // and no event says it changed.
    it.each(HOLDERS)(
      "expires no cached page of %s and records no event for a held French save",
      async what => {
        // The route registers the Next cache revalidator, made afresh on each resolve, so every
        // instance's flush is watched.
        const flush = vi.spyOn(NextCacheRevalidator.prototype, "flush");
        const flushed = () =>
          flush.mock.calls.flatMap(call =>
            (call[0] as { tags: string[] }[]).flatMap(intent => intent.tags)
          );
        try {
          const path = await publishedInEnglish(what);
          const tag =
            what === "an entry"
              ? `nextly:wait_pages:id:${path.split("/").pop() as string}`
              : "nextly:single:wait_home";
          // The publish that set it up expired its pages, so the spy sees what a save expires.
          expect(flushed()).toContain(tag);
          flush.mockClear();
          // By id, not by position: a select has no order on every dialect.
          const eventsBefore = new Set(
            (await t.adapter.select<{ id: string }>("nextly_events")).map(
              row => row.id
            )
          );
          await by.ok(
            by.save(path, "fr", {
              title: "un",
              sharedFlag: "held",
              status: "draft",
            })
          );
          // Nor does it record an event telling subscribers the document changed.
          const recorded = (
            await t.adapter.select<{ id: string; type: string }>(
              "nextly_events"
            )
          ).filter(row => !eventsBefore.has(row.id));
          expect(recorded.map(row => row.type)).toEqual([]);
          expect(await liveFlag(path)).toBe("live");
          expect(flushed().filter(name => name.startsWith(tag))).toEqual([]);
        } finally {
          flush.mockRestore();
        }
      }
    );

    // A second held save naming a status keeps what the first held, with its own change on top.
    it.each(HOLDERS)(
      "keeps %s's held change when a later French save naming a draft is held too",
      async what => {
        const path = await publishedInEnglish(what);
        await by.ok(
          by.save(path, "fr", {
            title: "un",
            sharedFlag: "first",
            status: "draft",
          })
        );
        await by.ok(
          by.save(path, "fr", { sharedFlag: "second", status: "draft" })
        );
        expect(await liveFlag(path)).toBe("live");
        expect(await by.read(path, "fr", "&status=all&draft=1")).toMatchObject({
          title: "un",
          sharedFlag: "second",
        });
      }
    );

    // A later save naming only a status folds nothing held into the live document: French's held
    // shared change stays pending, and taking French down with it waiting is refused.
    it.each(
      HOLDERS.flatMap(what =>
        (["French unpublished", "French live"] as const).map(french => ({
          what,
          french,
        }))
      )
    )(
      "keeps $what's held shared change when a later save names only a status, $french",
      async ({ what, french }) => {
        const path =
          french === "French live"
            ? await liveInEnglishAndFrench(what)
            : await publishedInEnglish(what);
        await by.ok(
          by.save(path, "fr", {
            sharedFlag: "held",
            ...(french === "French live" ? {} : { status: "draft" }),
          })
        );
        const answer = await by.save(path, "fr", { status: "draft" });
        // Kept whole, taking French down would fold its change, shared values and all, into the
        // live row, so it is refused; kept by part, the shared draft stays waiting and French goes
        // down alone.
        if (french === "French live" && what === "an entry") {
          expect(answer.status, JSON.stringify(answer.json)).toBe(
            perLanguageStorage ? 200 : 409
          );
        }
        expect(await liveFlag(path)).toBe("live");
        expect(
          (await by.read(path, "fr", "&status=all&draft=1")).sharedFlag
        ).toBe("held");
      }
    );

    // A shared JSON value sent as it is stored changes nothing, however each side carries it.
    it.each(HOLDERS)(
      "takes French down when %s's unchanged shared JSON value comes with it",
      async what => {
        const path = await publishedInEnglish(what);
        const data = { blocks: [{ kind: "hero" }] };
        await by.ok(
          by.save(path, "en", { sharedData: data, status: "published" })
        );
        await by.ok(by.save(path, "fr", { title: "un", status: "draft" }));
        const french = await by.publish(path, { locales: ["fr"] });
        expect(french.status, JSON.stringify(french.json)).toBeLessThan(300);
        const down = await by.save(path, "fr", {
          sharedData: data,
          status: "draft",
        });
        expect(down.status, JSON.stringify(down.json)).toBeLessThan(300);
        expect((await by.read(path, "en")).sharedData).toEqual(data);
      }
    );

    /** The field-group values English is published with. */
    const liveGroups = {
      hero: { heading: "H", stamp: "live", badge: { tone: "live" } },
      cards: [{ caption: "C", tone: "live" }],
    };
    /** What English's live read shows of the shared field-group values, kept by part. */
    const liveShared = async (path: string) => {
      const read = await by.read(path, "en");
      const hero = read.hero as
        | { heading?: unknown; stamp?: unknown; badge?: { tone?: unknown } }
        | undefined;
      const cards = (read.cards ?? []) as {
        tone?: unknown;
        caption?: unknown;
      }[];
      return {
        heading: hero?.heading,
        stamp: hero?.stamp,
        badgeTone: hero?.badge?.tone,
        tones: cards.map(card => card.tone),
      };
    };
    /** French's change to each kind of field-group value. */
    const GROUP_CHANGES = {
      "a field group's shared value": {
        hero: { heading: "Hfr", stamp: "held", badge: { tone: "live" } },
      },
      "a nested field group's value": {
        hero: { heading: "Hfr", stamp: "live", badge: { tone: "held" } },
      },
      "a list of field groups": {
        cards: [
          { caption: "Cfr", tone: "held" },
          { caption: "Cfr2", tone: "held" },
        ],
      },
    } as const;
    type GroupChange = keyof typeof GROUP_CHANGES;

    // A field group's shared values wait as any shared value does: kept whole, the whole group,
    // which every language shows; kept by part, its shared values, its list and its nested groups.
    it.each(
      HOLDERS.flatMap(what =>
        (Object.keys(GROUP_CHANGES) as GroupChange[]).map(change => ({
          what,
          change,
        }))
      )
    )(
      "a French save never changes $what's live field groups: $change",
      async ({ what, change }) => {
        const path = await publishedInEnglish(what);
        await by.ok(
          by.save(path, "en", { ...liveGroups, status: "published" })
        );
        const before = await liveShared(path);
        expect(before).toEqual({
          heading: "H",
          stamp: "live",
          badgeTone: "live",
          tones: ["live"],
        });
        await by.ok(
          by.save(path, "fr", {
            title: "un",
            ...GROUP_CHANGES[change],
            status: "draft",
          })
        );
        expect(await liveShared(path)).toEqual(before);
        // Neither one who may only save, nor one who may publish French alone, puts it live.
        const refused = await saver.publish(path, {
          locales: ["fr"],
          shared: true,
        });
        expect(
          refused.status,
          JSON.stringify(refused.json)
        ).toBeGreaterThanOrEqual(400);
        const frenchPublisher = await documentRequests(t, FRENCH_PUBLISHER);
        const french = await frenchPublisher.save(path, "fr", {
          status: "published",
        });
        expect(
          french.status,
          JSON.stringify(french.json)
        ).toBeGreaterThanOrEqual(400);
        expect(await liveShared(path)).toEqual(before);
        // A publish with the shared part puts it live: it was held, not lost.
        const published = await by.publish(path, {
          locales: ["fr"],
          shared: true,
        });
        expect(published.status, JSON.stringify(published.json)).toBeLessThan(
          300
        );
        expect(await liveShared(path)).not.toEqual(before);
      }
    );

    // The default language's publish that changes a shared value another live language shows is
    // asked as a publish of the shared part too: in what it sends, or in a change held already.
    it.each(
      HOLDERS.flatMap(what =>
        (["in the publish", "held already"] as const).map(shared => ({
          what,
          shared,
        }))
      )
    )(
      "an English publish that changes $what's shared value while French is live asks the shared part's permission, $shared",
      async ({ what, shared }) => {
        const path = await liveInEnglishAndFrench(what);
        if (shared === "held already") {
          await by.ok(by.save(path, "en", { sharedFlag: "held" }));
        }
        const englishPublisher = await documentRequests(t, ENGLISH_PUBLISHER);
        const answer = await englishPublisher.save(path, "en", {
          title: "two",
          ...(shared === "in the publish" ? { sharedFlag: "brought" } : {}),
          status: "published",
        });
        expect(
          answer.status,
          JSON.stringify(answer.json)
        ).toBeGreaterThanOrEqual(400);
        expect((await by.read(path, "fr")).sharedFlag).toBe("live");
      }
    );

    // Each one-language publisher may still publish its own language where no shared value moves,
    // a shared draft holding the live values included.
    it.each(HOLDERS)(
      "lets each one-language publisher publish %s's own language while nothing shared changes",
      async what => {
        const path = await liveInEnglishAndFrench(what);
        // A held shared change put back to the live value changes nothing shared.
        await by.ok(by.save(path, "en", { sharedFlag: "changed" }));
        await by.ok(by.save(path, "en", { sharedFlag: "live" }));
        const frenchPublisher = await documentRequests(t, FRENCH_PUBLISHER);
        const french = await frenchPublisher.save(path, "fr", {
          title: "deux",
          status: "published",
        });
        expect(french.status, JSON.stringify(french.json)).toBeLessThan(300);
        const englishPublisher = await documentRequests(t, ENGLISH_PUBLISHER);
        const english = await englishPublisher.save(path, "en", {
          title: "two",
          status: "published",
        });
        expect(english.status, JSON.stringify(english.json)).toBeLessThan(300);
        expect((await by.read(path, "fr")).sharedFlag).toBe("live");
      }
    );

    // A many-to-many field kept in a junction, as the Schema Builder makes one, is shared: a
    // French change to its links waits as any shared value does.
    it("a French save never changes a builder entry's live links", async () => {
      await seedBuilderCollection(t.adapter, {
        slug: "wait_topics",
        fields: [{ name: "name", type: "text" }],
      });
      await seedBuilderCollection(t.adapter, {
        slug: "wait_stories",
        status: true,
        localized: true,
        versions: {
          enabled: true,
          drafts: {
            enabled: true,
            autosave: { enabled: false, intervalMs: 2000 },
          },
          maxPerDoc: false,
        },
        fields: [
          { name: "headline", type: "text", localized: true },
          {
            name: "topics",
            type: "relationship",
            options: { relationType: "manyToMany", target: "wait_topics" },
          },
        ],
      });
      const topic = async (name: string) =>
        String(
          (
            await by.ok(
              by.send("POST", "collections/wait_topics/entries", {
                title: name,
                name,
              })
            )
          ).id
        );
      const [first, second] = [await topic("first"), await topic("second")];
      const created = await by.ok(
        by.send(
          "POST",
          "collections/wait_stories/entries?locale=en&fallback-locale=none",
          { headline: "one", topics: [first], status: "published" }
        )
      );
      const path = `collections/wait_stories/entries/${String(created.id)}`;
      const links = async () =>
        ((await by.read(path, "en")).topics as unknown[]).map(item =>
          typeof item === "object" && item !== null
            ? String((item as { id: unknown }).id)
            : String(item)
        );
      expect(await links()).toEqual([first]);
      await by.ok(
        by.save(path, "fr", {
          headline: "un",
          topics: [second],
          status: "draft",
        })
      );
      expect(await links()).toEqual([first]);
      const published = await by.publish(path, {
        locales: ["fr"],
        shared: true,
      });
      expect(published.status, JSON.stringify(published.json)).toBeLessThan(
        300
      );
      expect(await links()).toEqual([second]);
    });

    // A batch save, and a save on a transaction its caller holds, write the default language: an
    // English-only publisher's publish of a shared value French shows is asked as a publish of the
    // shared part there too.
    it.each(["a batch save", "a save on a held transaction"] as const)(
      "asks the shared part's permission of an English-only publisher's %s while French is live",
      async way => {
        const path = await liveInEnglishAndFrench("an entry");
        const id = path.split("/").pop() as string;
        const data = { sharedFlag: "brought", status: "published" };
        if (way === "a batch save") {
          const englishPublisher = await documentRequests(t, ENGLISH_PUBLISHER);
          const batch = await englishPublisher.send(
            "POST",
            "collections/wait_pages/entries/bulk-update",
            { ids: [id], data: { ...data, _overwrite: true } }
          );
          // Refused for this entry, whichever way the batch reports its items.
          expect(JSON.stringify(batch.json)).not.toContain('"brought"');
        } else {
          const service = t.getService("collectionService");
          const answer = await service
            .withTransaction(tx =>
              service.updateEntryInTransaction(
                tx,
                "wait_pages",
                id,
                { ...data, _overwrite: true },
                {
                  user: { id: ENGLISH_PUBLISHER },
                  overrideAccess: false,
                } as never
              )
            )
            .then(
              () => "written",
              () => "refused"
            );
          expect(answer).toBe("refused");
        }
        expect((await by.read(path, "fr")).sharedFlag).toBe("live");
      }
    );

    // A Single's pending change keeps no junction links, so a held save changing them is refused
    // with what to do instead, and a publish makes the change. Shown on a Schema Builder Single
    // with drafts and no languages, where an ordinary save of a published Single is held.
    it("refuses a held Single save that changes its links, and says to publish it", async () => {
      if (perLanguageStorage) return;
      await seedBuilderCollection(t.adapter, {
        slug: "board_topics",
        fields: [{ name: "name", type: "text" }],
      });
      await seedBuilderSingle(t.adapter, {
        slug: "wait_board",
        status: true,
        versions: {
          enabled: true,
          drafts: {
            enabled: true,
            autosave: { enabled: false, intervalMs: 2000 },
          },
          maxPerDoc: false,
        },
        fields: [
          { name: "label", type: "text" },
          {
            name: "topics",
            type: "relationship",
            options: { relationType: "manyToMany", target: "board_topics" },
          },
        ],
      });
      const topic = async (name: string) =>
        String(
          (
            await by.ok(
              by.send("POST", "collections/board_topics/entries", {
                title: name,
                name,
              })
            )
          ).id
        );
      const [first, second] = [await topic("first"), await topic("second")];
      const board = async () => {
        const answer = await by.send("GET", "singles/wait_board");
        const doc = answer.doc;
        return {
          label: doc.label,
          topics: ((doc.topics ?? []) as unknown[]).map(item =>
            typeof item === "object" && item !== null
              ? String((item as { id: unknown }).id)
              : String(item)
          ),
        };
      };
      await by.ok(
        by.send("PATCH", "singles/wait_board", {
          label: "one",
          topics: [first],
          status: "published",
          _overwrite: true,
        })
      );
      // A held save that changes nothing linked is held as before.
      await by.ok(
        by.send("PATCH", "singles/wait_board", {
          label: "two",
          _overwrite: true,
        })
      );
      expect(await board()).toEqual({ label: "one", topics: [first] });
      const refused = await by.send("PATCH", "singles/wait_board", {
        label: "two",
        topics: [second],
        _overwrite: true,
      });
      expect(refused.status, JSON.stringify(refused.json)).toBe(409);
      expect(JSON.stringify(refused.json)).toContain(
        "Publish the change directly"
      );
      expect(await board()).toEqual({ label: "one", topics: [first] });
      await by.ok(
        by.send("PATCH", "singles/wait_board", {
          topics: [second],
          status: "published",
          _overwrite: true,
        })
      );
      expect(await board()).toEqual({ label: "two", topics: [second] });
    });

    // A shared value laid out in a group with no name is stored on the row as any shared value is,
    // and waits as one does. Only the Schema Builder makes such a group, so a Builder entry shows
    // it: one who may only save neither changes it live nor puts it live.
    it("a French save never changes a builder entry's shared value laid out in a group with no name", async () => {
      await seedBuilderCollection(t.adapter, {
        slug: "wait_sections",
        status: true,
        localized: true,
        versions: {
          enabled: true,
          drafts: {
            enabled: true,
            autosave: { enabled: false, intervalMs: 2000 },
          },
          maxPerDoc: false,
        },
        fields: [
          { name: "headline", type: "text", localized: true },
          {
            type: "group",
            label: "Display",
            fields: [{ name: "showtitle", type: "checkbox", localized: false }],
          },
        ],
      });
      // One who may read and save the Builder collection, and not publish it.
      const sectionsSaver = await documentRequests(
        t,
        await userWhoMay(t, `sections-${SAVER}`, "read", [
          "wait_sections",
        ]).then(async id => {
          await grantTo(t, id, "update", ["wait_sections"]);
          return id;
        })
      );
      const created = await by.ok(
        by.send(
          "POST",
          "collections/wait_sections/entries?locale=en&fallback-locale=none",
          { headline: "one", showtitle: true, status: "published" }
        )
      );
      const path = `collections/wait_sections/entries/${String(created.id)}`;
      const shown = async () => (await by.read(path, "en")).showtitle;
      expect(await shown()).toBe(true);
      const saved = await sectionsSaver.save(path, "fr", {
        headline: "un",
        showtitle: false,
        status: "draft",
      });
      expect(saved.status, JSON.stringify(saved.json)).toBeLessThan(300);
      expect(await shown()).toBe(true);
      const refused = await sectionsSaver.publish(path, {
        locales: ["fr"],
        shared: true,
      });
      expect(
        refused.status,
        JSON.stringify(refused.json)
      ).toBeGreaterThanOrEqual(400);
      expect(await shown()).toBe(true);
      // A publish of French alone leaves it waiting: kept whole, French's change holds it, so that
      // publish is refused until it includes the shared part.
      const alone = await by.publish(path, { locales: ["fr"] });
      if (!perLanguageStorage) {
        expect(JSON.stringify(alone.json)).toContain("SHARED_EDITS_PENDING");
      }
      expect(await shown()).toBe(true);
      // A publish with the shared part puts it live: it was held, not lost.
      const published = await by.publish(path, {
        locales: ["fr"],
        shared: true,
      });
      expect(published.status, JSON.stringify(published.json)).toBeLessThan(
        300
      );
      expect(await shown()).toBe(false);
    });

    // A language holding a held change keeps its later saves that do not publish in that change,
    // its translated values too, so the change never hides them and a publish of it keeps them.
    it.each(HOLDERS)(
      "keeps a later French save of %s's own values in French's held change",
      async what => {
        const path = await publishedInEnglish(what);
        await by.ok(
          by.save(path, "fr", {
            title: "first",
            sharedFlag: "held",
            status: "draft",
          })
        );
        await by.ok(by.save(path, "fr", { title: "second" }));
        expect(await by.read(path, "fr", "&status=all&draft=1")).toMatchObject({
          title: "second",
          sharedFlag: "held",
        });
        expect(await liveFlag(path)).toBe("live");
        const published = await by.publish(path, {
          locales: ["fr"],
          shared: true,
        });
        expect(published.status, JSON.stringify(published.json)).toBeLessThan(
          300
        );
        expect(await by.read(path, "fr")).toMatchObject({
          title: "second",
          sharedFlag: "held",
        });
      }
    );

    // A shared publish allowed under a filter holds the publish to it: a French publish taking
    // the entry out of it is refused, and nothing of it goes live.
    it("holds a French publish carrying a shared change to the filter the shared publish answered", async () => {
      const path = await liveInEnglishAndFrench("an entry");
      await by.ok(
        by.save(path, "en", { sharedFlag: "mine", status: "published" })
      );
      expect(await liveFlag(path)).toBe("mine");
      const frenchPublisher = await documentRequests(t, FRENCH_PUBLISHER);
      const answer = await frenchPublisher.save(path, "fr", {
        sharedFlag: "theirs",
        status: "published",
      });
      expect(answer.status, JSON.stringify(answer.json)).toBeGreaterThanOrEqual(
        400
      );
      expect(await liveFlag(path)).toBe("mine");
    });

    // A container keeping one structure in every language with text inside holds its shared
    // values and rows for every language: a French change to them waits as any shared value does.
    it.each(
      HOLDERS.flatMap(what =>
        (["a group's shared value", "a repeater's rows"] as const).map(
          change => ({ what, change })
        )
      )
    )(
      "a French save never changes $what's live containers: $change",
      async ({ what, change }) => {
        const path = await publishedInEnglish(what);
        await by.ok(
          by.save(path, "en", {
            banner: { caption: "C", tone: "live" },
            lines: [{ id: "row-a", caption: "R", tone: "live" }],
            status: "published",
          })
        );
        const shown = async () => {
          const read = await by.read(path, "en");
          return {
            tone: (read.banner as { tone?: unknown } | undefined)?.tone,
            rows: ((read.lines ?? []) as { tone?: unknown }[]).map(
              row => row.tone
            ),
          };
        };
        const before = await shown();
        expect(before).toEqual({ tone: "live", rows: ["live"] });
        const saved = await saver.save(path, "fr", {
          title: "un",
          ...(change === "a group's shared value"
            ? { banner: { caption: "Cfr", tone: "held" } }
            : {
                lines: [
                  { id: "row-a", caption: "Rfr", tone: "live" },
                  { id: "row-b", caption: "Rfr2", tone: "added" },
                ],
              }),
          status: "draft",
        });
        expect(saved.status, JSON.stringify(saved.json)).toBeLessThan(300);
        expect(await shown()).toEqual(before);
        const published = await by.publish(path, {
          locales: ["fr"],
          shared: true,
        });
        expect(published.status, JSON.stringify(published.json)).toBeLessThan(
          300
        );
        expect(await shown()).not.toEqual(before);
      }
    );

    // A save on a held transaction keeps the default language's later saves in its held change.
    it("keeps a later held-transaction save of an entry's English values in English's held change", async () => {
      const path = await liveInEnglishAndFrench("an entry");
      const id = path.split("/").pop() as string;
      const english = await by.send("POST", `${path}/unpublish`, {
        locales: ["en"],
        _overwrite: true,
      });
      expect(english.status, JSON.stringify(english.json)).toBeLessThan(300);
      // The entry's own status a draft under a live French translation, as a reconcile can leave
      // it: only a shared change holds a save of it then, and what holds it after is its draft.
      await t.adapter.update(
        "dc_wait_pages",
        { status: "draft" },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      const service = t.getService("collectionService");
      for (const data of [
        { title: "first", sharedFlag: "held" },
        { title: "second" },
      ]) {
        await service.withTransaction(tx =>
          service.updateEntryInTransaction(
            tx,
            "wait_pages",
            id,
            { ...data, _overwrite: true },
            { overrideAccess: true } as never
          )
        );
      }
      expect(await by.read(path, "en", "&status=all&draft=1")).toMatchObject({
        title: "second",
        sharedFlag: "held",
      });
      // The stored shared value is untouched: read whatever the entry's status.
      expect((await by.read(path, "fr", "&status=all")).sharedFlag).toBe(
        "live"
      );
    });

    // A one-language publish is judged on what it writes: a shared value it sets back to the live
    // one changes nothing shared, so the French publisher may publish French.
    it.each(HOLDERS)(
      "lets the French publisher publish %s's French where the publish sets a held shared value back",
      async what => {
        const path = await publishedInEnglish(what);
        await by.ok(
          by.save(path, "fr", {
            title: "un",
            sharedFlag: "held",
            status: "draft",
          })
        );
        const frenchPublisher = await documentRequests(t, FRENCH_PUBLISHER);
        const french = await frenchPublisher.save(path, "fr", {
          sharedFlag: "live",
          status: "published",
        });
        expect(french.status, JSON.stringify(french.json)).toBeLessThan(300);
        expect(await liveFlag(path)).toBe("live");
        expect((await by.read(path, "fr")).title).toBe("un");
      }
    );

    // A later save setting a held shared value back to the live one goes on into the held change,
    // so it no longer holds the older value: kept by part, a change holding only shared values
    // is the shared draft alone.
    it.each(HOLDERS)(
      "keeps a later French save that sets %s's held shared value back, in the held change",
      async what => {
        const path = await publishedInEnglish(what);
        await by.ok(
          by.save(path, "fr", { sharedFlag: "held", status: "draft" })
        );
        await by.ok(
          by.save(path, "fr", { sharedFlag: "live", status: "draft" })
        );
        expect(
          (await by.read(path, "fr", "&status=all&draft=1")).sharedFlag
        ).toBe("live");
        const published = await by.publish(path, {
          locales: ["fr"],
          shared: true,
        });
        expect(published.status, JSON.stringify(published.json)).toBeLessThan(
          300
        );
        expect(await liveFlag(path)).toBe("live");
      }
    );

    // The default language's own status decides whether a save takes it down: with English alone
    // unpublished, a save naming a draft holds its shared change; with English live, the same
    // save takes it down while French shows the shared value, and is refused.
    it.each(HOLDERS)(
      "judges taking %s's default language down by that language's own status",
      async what => {
        const save = async (path: string, flag: string) => {
          if (what === "the Single") {
            return (
              await by.save(path, "en", { sharedFlag: flag, status: "draft" })
            ).status;
          }
          const service = t.getService("collectionService");
          return service
            .withTransaction(tx =>
              service.updateEntryInTransaction(
                tx,
                "wait_pages",
                path.split("/").pop() as string,
                { sharedFlag: flag, status: "draft", _overwrite: true },
                { overrideAccess: true } as never
              )
            )
            .then(
              () => 200,
              (error: { statusCode?: number }) => error.statusCode ?? 500
            );
        };
        const path = await liveInEnglishAndFrench(what);
        const english = await by.send("POST", `${path}/unpublish`, {
          locales: ["en"],
          _overwrite: true,
        });
        expect(english.status, JSON.stringify(english.json)).toBeLessThan(300);
        expect(await save(path, "held")).toBeLessThan(300);
        expect((await by.read(path, "fr")).sharedFlag).toBe("live");
        const live = await liveInEnglishAndFrench(what);
        expect(await save(live, "changed")).toBe(409);
        expect((await by.read(live, "fr")).sharedFlag).toBe("live");
      }
    );

    // Inside a named group, a field group's caption is each language's and its tone shared: a
    // French publish carrying a pending caption alone is French's to make, while one carrying a
    // pending tone is asked as a publish of the shared part.
    it.each(
      HOLDERS.flatMap(what =>
        (["its caption", "its shared tone"] as const).map(pending => ({
          what,
          pending,
        }))
      )
    )(
      "judges a French publish of $what's nested field group by what it changes: $pending",
      async ({ what, pending }) => {
        const path = await liveInEnglishAndFrench(what);
        for (const locale of ["en", "fr"]) {
          await by.ok(
            by.save(path, locale, {
              panel: { note: { caption: `C-${locale}`, tone: "live" } },
              status: "published",
            })
          );
        }
        const tone = async () =>
          (
            (await by.read(path, "en")).panel as
              | { note?: { tone?: unknown } }
              | undefined
          )?.note?.tone;
        expect(await tone()).toBe("live");
        // French is live, so its save is held as its pending change.
        await by.ok(
          by.save(path, "fr", {
            panel: {
              note:
                pending === "its caption"
                  ? { caption: "C-fr-2", tone: "live" }
                  : { caption: "C-fr", tone: "held" },
            },
          })
        );
        const frenchPublisher = await documentRequests(t, FRENCH_PUBLISHER);
        const french = await frenchPublisher.save(path, "fr", {
          status: "published",
        });
        if (pending === "its caption") {
          expect(french.status, JSON.stringify(french.json)).toBeLessThan(300);
        } else {
          expect(
            french.status,
            JSON.stringify(french.json)
          ).toBeGreaterThanOrEqual(400);
        }
        expect(await tone()).toBe("live");
      }
    );

    // A translated Schema Builder Single laid out with a group with no name: its shared value
    // waits as any shared value does, for one who may only save and for a publish of French alone.
    it("a French save never changes a builder Single's shared value laid out in a group with no name", async () => {
      await seedBuilderSingle(t.adapter, {
        slug: "wait_display",
        status: true,
        localized: true,
        versions: {
          enabled: true,
          drafts: {
            enabled: true,
            autosave: { enabled: false, intervalMs: 2000 },
          },
          maxPerDoc: false,
        },
        fields: [
          { name: "headline", type: "text", localized: true },
          {
            type: "group",
            label: "Display",
            fields: [{ name: "showtitle", type: "checkbox", localized: false }],
          },
        ],
      });
      const displaySaver = await documentRequests(
        t,
        await userWhoMay(t, `display-${SAVER}`, "read", ["wait_display"]).then(
          async id => {
            await grantTo(t, id, "update", ["wait_display"]);
            return id;
          }
        )
      );
      const path = "singles/wait_display";
      await by.ok(
        by.save(path, "en", {
          headline: "one",
          showtitle: true,
          status: "published",
        })
      );
      const shown = async () => (await by.read(path, "en")).showtitle;
      expect(await shown()).toBe(true);
      const saved = await displaySaver.save(path, "fr", {
        headline: "un",
        showtitle: false,
        status: "draft",
      });
      expect(saved.status, JSON.stringify(saved.json)).toBeLessThan(300);
      expect(await shown()).toBe(true);
      const refused = await displaySaver.publish(path, {
        locales: ["fr"],
        shared: true,
      });
      expect(
        refused.status,
        JSON.stringify(refused.json)
      ).toBeGreaterThanOrEqual(400);
      const alone = await by.publish(path, { locales: ["fr"] });
      if (!perLanguageStorage) {
        expect(JSON.stringify(alone.json)).toContain("SHARED_EDITS_PENDING");
      }
      expect(await shown()).toBe(true);
      const published = await by.publish(path, {
        locales: ["fr"],
        shared: true,
      });
      expect(published.status, JSON.stringify(published.json)).toBeLessThan(
        300
      );
      expect(await shown()).toBe(false);
    });

    // Taking every language down at once leaves none live to show a shared value a hook stamps in
    // the same save, so the save is made; taking one language down while another stays live is
    // still refused, and that language's published shared value is unchanged.
    it.each(
      HOLDERS.flatMap(what =>
        (["every language", "French alone"] as const).map(down => ({
          what,
          down,
        }))
      )
    )(
      "judges taking $what down with a shared change by the languages left live: $down",
      async ({ what, down }) => {
        let path = "singles/wait_archive_home";
        if (what === "an entry") {
          const created = await by.ok(
            by.send(
              "POST",
              "collections/wait_archive/entries?locale=en&fallback-locale=none",
              { title: "one", status: "published" }
            )
          );
          path = `collections/wait_archive/entries/${String(created.id)}`;
        }
        await by.ok(
          by.save(path, "en", {
            title: "one",
            sharedFlag: "live",
            status: "published",
          })
        );
        await by.ok(by.save(path, "fr", { title: "un", status: "published" }));
        const published = async (locale: string) =>
          by.send("GET", `${path}?locale=${locale}&fallback-locale=none`);
        expect((await published("fr")).doc.sharedFlag).toBe("live");
        const answer = await by.save(
          path,
          down === "every language" ? "*" : "fr",
          { status: "draft" }
        );
        if (down === "every language") {
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
          // No language is published any more: a visitor reads the shared value nowhere.
          for (const locale of ["en", "fr"]) {
            expect((await published(locale)).status).toBe(404);
          }
        } else {
          expect(answer.status, JSON.stringify(answer.json)).toBe(409);
          expect((await published("en")).doc.sharedFlag).toBe("live");
          expect((await published("fr")).doc.sharedFlag).toBe("live");
        }
      }
    );

    // A shared field is judged whatever shape its name takes: a French draft save never reaches
    // the live row, and a French publish carrying it is asked as a publish of the shared part.
    /** An entry, or the names Single afresh, published in English with every shared name "live". */
    async function namesPublishedInEnglish(what: Holder): Promise<string> {
      let path = "singles/wait_names_home";
      if (what === "an entry") {
        const created = await by.ok(
          by.send(
            "POST",
            "collections/wait_names/entries?locale=en&fallback-locale=none",
            { title: "one", status: "published" }
          )
        );
        path = `collections/wait_names/entries/${String(created.id)}`;
      } else {
        const down = await by.send("POST", `${path}/unpublish`, {
          locales: "all",
          shared: true,
          _overwrite: true,
        });
        expect(down.status, JSON.stringify(down.json)).toBeLessThan(500);
        await t.adapter.delete("nextly_versions", {
          and: [
            { column: "scopeKind", op: "=", value: "single" },
            { column: "scopeSlug", op: "=", value: "wait_names_home" },
            { column: "versionNo", op: "IS NULL" },
          ],
        });
      }
      await by.ok(
        by.save(path, "en", {
          title: "one",
          ...Object.fromEntries(SHARED_NAMES.map(name => [name, "live"])),
          status: "published",
        })
      );
      return path;
    }
    const NAMED_CASES = HOLDERS.flatMap(what =>
      SHARED_NAMES.map(name => ({ what, name }))
    );

    it.each(NAMED_CASES)(
      "holds a French draft save of $what's shared field named $name",
      async ({ what, name }) => {
        const path = await namesPublishedInEnglish(what);
        const published = async () => (await by.read(path, "en"))[name];
        expect(await published()).toBe("live");
        const saved = await saver.save(path, "fr", {
          title: "un",
          [name]: "held",
          status: "draft",
        });
        expect(saved.status, JSON.stringify(saved.json)).toBeLessThan(300);
        expect(await published()).toBe("live");
        expect((await by.read(path, "fr", "&status=all&draft=1"))[name]).toBe(
          "held"
        );
      }
    );

    it.each(
      NAMED_CASES.flatMap(named =>
        (["without", "with"] as const).map(change => ({ ...named, change }))
      )
    )(
      "asks a French publish of $what $change a change to the shared field named $name as a publish of the shared part",
      async ({ what, name, change }) => {
        const path = await namesPublishedInEnglish(what);
        const published = async () => (await by.read(path, "en"))[name];
        const frenchPublisher = await documentRequests(t, FRENCH_PUBLISHER);
        const french = await frenchPublisher.save(path, "fr", {
          title: "un",
          ...(change === "with" ? { [name]: "brought" } : {}),
          status: "published",
        });
        if (change === "without") {
          // French alone is the French publisher's to publish.
          expect(french.status, JSON.stringify(french.json)).toBeLessThan(300);
        } else {
          // Carrying a shared change, it is asked as a publish of every language, refused here.
          expect(
            french.status,
            JSON.stringify(french.json)
          ).toBeGreaterThanOrEqual(400);
        }
        expect(await published()).toBe("live");
      }
    );

    // Translated or shared as the storage keeps a field, whatever it declares: a text field laid
    // out in a group with no name is stored on the shared row, a many-to-many relation keeps its
    // links in one junction every language shares even marked translated, and a field group's
    // shared values are every language's. A French save of one never changes it live, and a
    // publish of French alone, through the publish route or a status publish, never puts it live.

    /** Draft versioning as the Schema Builder stores it, every version kept. */
    const BUILDER_VERSIONS = {
      enabled: true,
      drafts: {
        enabled: true,
        autosave: { enabled: false, intervalMs: 2000 },
      },
      maxPerDoc: false,
    } as const;
    /** Requests by a new person who may read and save `slugs`, and not publish them. */
    async function onlySaves(
      name: string,
      slugs: string[]
    ): Promise<Awaited<ReturnType<typeof documentRequests>>> {
      const id = await userWhoMay(t, name, "read", slugs);
      await grantTo(t, id, "update", slugs);
      return documentRequests(t, id);
    }

    // Only the Schema Builder makes a group with no name: a code-defined field needs one.
    const LAID_OUT = ["a builder entry", "a builder Single"] as const;
    type LaidOut = (typeof LAID_OUT)[number];
    let laidOutSeeds = 0;
    /**
     * A document with a translated `headline` and an unflagged text `subtitle` laid out in a group
     * with no name, published in English with `subtitle` "live", and one who may only save it.
     */
    async function laidOutLiveInEnglish(kind: LaidOut): Promise<{
      path: string;
      onlySaver: Awaited<ReturnType<typeof documentRequests>>;
    }> {
      laidOutSeeds += 1;
      const slug = `wait_laid_${laidOutSeeds}`;
      const seed =
        kind === "a builder entry" ? seedBuilderCollection : seedBuilderSingle;
      await seed(t.adapter, {
        slug,
        status: true,
        localized: true,
        versions: BUILDER_VERSIONS,
        fields: [
          { name: "headline", type: "text", localized: true },
          {
            type: "group",
            label: "Display",
            fields: [{ name: "subtitle", type: "text" }],
          },
        ],
      });
      const onlySaver = await onlySaves(`laid-saver-${laidOutSeeds}`, [slug]);
      const body = { headline: "one", subtitle: "live", status: "published" };
      if (kind === "a builder entry") {
        const created = await by.ok(
          by.send(
            "POST",
            `collections/${slug}/entries?locale=en&fallback-locale=none`,
            body
          )
        );
        return {
          path: `collections/${slug}/entries/${String(created.id)}`,
          onlySaver,
        };
      }
      const path = `singles/${slug}`;
      await by.ok(by.save(path, "en", body));
      return { path, onlySaver };
    }

    it.each(LAID_OUT)(
      "a French draft save never changes %s's unflagged text laid out in a group with no name",
      async kind => {
        const { path, onlySaver } = await laidOutLiveInEnglish(kind);
        const live = async () => (await by.read(path, "en")).subtitle;
        expect(await live()).toBe("live");
        const saved = await onlySaver.save(path, "fr", {
          headline: "un",
          subtitle: "held",
          status: "draft",
        });
        expect(saved.status, JSON.stringify(saved.json)).toBeLessThan(300);
        expect(await live()).toBe("live");
        expect(
          (await by.read(path, "fr", "&status=all&draft=1")).subtitle
        ).toBe("held");
      }
    );

    it.each(LAID_OUT)(
      "a publish of French alone never puts %s's held text laid out in a group with no name live",
      async kind => {
        const { path } = await laidOutLiveInEnglish(kind);
        const live = async () => (await by.read(path, "en")).subtitle;
        // Held, naming no status while the document is live.
        await by.ok(by.save(path, "fr", { headline: "un", subtitle: "held" }));
        expect(await live()).toBe("live");
        const alone = await by.publish(path, { locales: ["fr"] });
        expect(alone.status, JSON.stringify(alone.json)).toBeLessThan(500);
        expect(await live()).toBe("live");
        // Held, not lost: a publish with the shared part puts it live.
        const published = await by.publish(path, {
          locales: ["fr"],
          shared: true,
        });
        expect(published.status, JSON.stringify(published.json)).toBeLessThan(
          300
        );
        expect(await live()).toBe("held");
      }
    );

    let linkedSeeds = 0;
    /**
     * A builder entry, or Single, with a translated `headline` and a many-to-many `topics` marked
     * translated, published in English linking "first", with one who may only save it.
     */
    async function linkedLiveInEnglish(kind: "entry" | "Single") {
      linkedSeeds += 1;
      // Short slugs: a junction's constraint names hold both.
      const topics = `wait_tp${linkedSeeds}`;
      const slug = `wait_lk${linkedSeeds}`;
      await seedBuilderCollection(t.adapter, {
        slug: topics,
        fields: [{ name: "name", type: "text" }],
      });
      const seed = kind === "entry" ? seedBuilderCollection : seedBuilderSingle;
      await seed(t.adapter, {
        slug,
        status: true,
        localized: true,
        versions: BUILDER_VERSIONS,
        fields: [
          { name: "headline", type: "text", localized: true },
          {
            name: "topics",
            type: "relationship",
            localized: true,
            options: { relationType: "manyToMany", target: topics },
          },
        ],
      });
      const topic = async (name: string) =>
        String(
          (
            await by.ok(
              by.send("POST", `collections/${topics}/entries`, {
                title: name,
                name,
              })
            )
          ).id
        );
      const [first, second] = [await topic("first"), await topic("second")];
      const body = { headline: "one", topics: [first], status: "published" };
      let path = `singles/${slug}`;
      if (kind === "entry") {
        const created = await by.ok(
          by.send(
            "POST",
            `collections/${slug}/entries?locale=en&fallback-locale=none`,
            body
          )
        );
        path = `collections/${slug}/entries/${String(created.id)}`;
      } else {
        await by.ok(by.save(path, "en", body));
      }
      const links = async () =>
        (
          ((await by.read(path, "en")).topics as unknown[] | undefined) ?? []
        ).map(item =>
          typeof item === "object" && item !== null
            ? String((item as { id: unknown }).id)
            : String(item)
        );
      expect(await links()).toEqual([first]);
      return {
        path,
        links,
        first,
        second,
        onlySaver: await onlySaves(`linked-saver-${linkedSeeds}`, [slug]),
      };
    }

    it.each(["entry", "Single"] as const)(
      "a French draft save never changes a builder %s's links marked translated",
      async kind => {
        const { path, links, first, second, onlySaver } =
          await linkedLiveInEnglish(kind);
        const saved = await onlySaver.save(path, "fr", {
          headline: "un",
          topics: [second],
          status: "draft",
        });
        expect(await links()).toEqual([first]);
        if (kind === "entry") {
          expect(saved.status, JSON.stringify(saved.json)).toBeLessThan(300);
        } else {
          // A held Single save that changes its links is refused, and says to publish it.
          expect(JSON.stringify(saved.json)).toContain("Publish the change");
        }
      }
    );

    it("a publish of French alone never puts a builder entry's held links marked translated live", async () => {
      const { path, links, first, second } = await linkedLiveInEnglish("entry");
      await by.ok(by.save(path, "fr", { headline: "un", topics: [second] }));
      expect(await links()).toEqual([first]);
      const alone = await by.publish(path, { locales: ["fr"] });
      expect(alone.status, JSON.stringify(alone.json)).toBeLessThan(500);
      expect(await links()).toEqual([first]);
      const published = await by.publish(path, {
        locales: ["fr"],
        shared: true,
      });
      expect(published.status, JSON.stringify(published.json)).toBeLessThan(
        300
      );
      expect(await links()).toEqual([second]);
    });

    // A field group's shared value held in French, kept whole in French's change: a publish of
    // French alone through the publish route is refused, or leaves it held, never puts it live.
    it.each(HOLDERS)(
      "a publish of French alone never puts %s's held field-group change live, through the publish route or a status publish",
      async what => {
        const path = await liveInEnglishAndFrench(what);
        for (const locale of ["en", "fr"]) {
          await by.ok(
            by.save(path, locale, {
              hero: {
                heading: `H-${locale}`,
                stamp: "live",
                badge: { tone: "live" },
              },
              status: "published",
            })
          );
        }
        const stamp = async () =>
          ((await by.read(path, "en")).hero as { stamp?: unknown } | undefined)
            ?.stamp;
        await by.ok(
          by.save(path, "fr", {
            hero: { heading: "H-fr", stamp: "held", badge: { tone: "live" } },
          })
        );
        expect(await stamp()).toBe("live");
        const frenchPublisher = await documentRequests(t, FRENCH_PUBLISHER);
        const alone = await frenchPublisher.publish(path, { locales: ["fr"] });
        expect(alone.status, JSON.stringify(alone.json)).toBeLessThan(500);
        expect(await stamp()).toBe("live");
        // Its status publish of French, promoting the held change, is asked as a publish of the
        // shared part, and refused here.
        const promoted = await frenchPublisher.save(path, "fr", {
          title: "deux",
          status: "published",
        });
        expect(
          promoted.status,
          JSON.stringify(promoted.json)
        ).toBeGreaterThanOrEqual(400);
        expect(await stamp()).toBe("live");
      }
    );

    // All three in one collection: an unflagged text laid out in a group with no name, a field
    // group, and links marked translated.
    it("a French save, and a publish of French alone, never change any of a builder entry's three shared values", async () => {
      await seedBuilderCollection(t.adapter, {
        slug: "wait_mixed_topics",
        fields: [{ name: "name", type: "text" }],
      });
      await seedBuilderCollection(t.adapter, {
        slug: "wait_mixed",
        status: true,
        localized: true,
        versions: BUILDER_VERSIONS,
        fields: [
          { name: "headline", type: "text", localized: true },
          {
            type: "group",
            label: "Display",
            fields: [{ name: "subtitle", type: "text" }],
          },
          { name: "hero", type: "component", component: "wait_hero" },
          {
            name: "topics",
            type: "relationship",
            localized: true,
            options: {
              relationType: "manyToMany",
              target: "wait_mixed_topics",
            },
          },
        ],
      });
      const topic = async (name: string) =>
        String(
          (
            await by.ok(
              by.send("POST", "collections/wait_mixed_topics/entries", {
                title: name,
                name,
              })
            )
          ).id
        );
      const [first, second] = [await topic("first"), await topic("second")];
      const created = await by.ok(
        by.send(
          "POST",
          "collections/wait_mixed/entries?locale=en&fallback-locale=none",
          {
            headline: "one",
            subtitle: "live",
            hero: { heading: "H-en", stamp: "live", badge: { tone: "live" } },
            topics: [first],
            status: "published",
          }
        )
      );
      const path = `collections/wait_mixed/entries/${String(created.id)}`;
      const shared = async () => {
        const doc = await by.read(path, "en");
        return {
          subtitle: doc.subtitle,
          stamp: (doc.hero as { stamp?: unknown } | undefined)?.stamp,
          topics: ((doc.topics as unknown[] | undefined) ?? []).map(item =>
            typeof item === "object" && item !== null
              ? String((item as { id: unknown }).id)
              : String(item)
          ),
        };
      };
      const asLive = { subtitle: "live", stamp: "live", topics: [first] };
      expect(await shared()).toEqual(asLive);
      const change = {
        headline: "un",
        subtitle: "held",
        hero: { heading: "H-fr", stamp: "held", badge: { tone: "live" } },
        topics: [second],
      };
      const onlySaver = await onlySaves("mixed-saver", ["wait_mixed"]);
      const saved = await onlySaver.save(path, "fr", {
        ...change,
        status: "draft",
      });
      expect(saved.status, JSON.stringify(saved.json)).toBeLessThan(300);
      expect(await shared()).toEqual(asLive);
      const alone = await by.publish(path, { locales: ["fr"] });
      expect(alone.status, JSON.stringify(alone.json)).toBeLessThan(500);
      expect(await shared()).toEqual(asLive);
      const published = await by.publish(path, {
        locales: ["fr"],
        shared: true,
      });
      expect(published.status, JSON.stringify(published.json)).toBeLessThan(
        300
      );
      expect(await shared()).toEqual({
        subtitle: "held",
        stamp: "held",
        topics: [second],
      });
    });

    /**
     * An entry, or the ruled Single afresh, with nothing live, and requests by one the field rule
     * lets change the ruled containers in every language.
     */
    async function ruledPath(
      what: Holder,
      slugs: { collection: string; single: string; first?: Doc } = {
        collection: "wait_ruled",
        single: "wait_ruled_home",
      }
    ): Promise<{
      path: string;
      everywhere: Awaited<ReturnType<typeof documentRequests>>;
    }> {
      const everywhere = await documentRequests(t, RULED_EVERYWHERE);
      let path = `singles/${slugs.single}`;
      if (what === "an entry") {
        const created = await everywhere.ok(
          everywhere.send(
            "POST",
            `collections/${slugs.collection}/entries?locale=en&fallback-locale=none`,
            { title: "one", ...slugs.first, status: "draft" }
          )
        );
        path = `collections/${slugs.collection}/entries/${String(created.id)}`;
      } else {
        const down = await by.send("POST", `${path}/unpublish`, {
          locales: "all",
          shared: true,
          _overwrite: true,
        });
        expect(down.status, JSON.stringify(down.json)).toBeLessThan(500);
        await t.adapter.delete("nextly_versions", {
          and: [
            { column: "scopeKind", op: "=", value: "single" },
            { column: "scopeSlug", op: "=", value: slugs.single },
            { column: "versionNo", op: "IS NULL" },
          ],
        });
      }
      return { path, everywhere };
    }

    // A group or a repeater keeping text inside is translated only in its text: its structure and
    // shared values are every language's, so a publish putting a French change to them live is
    // asked each live language's field rule, English's included.
    it.each(
      HOLDERS.flatMap(what =>
        (["a group", "a repeater"] as const).flatMap(container =>
          (
            [
              "one the rule lets change it in French alone",
              "one the rule lets change it in every language",
            ] as const
          ).map(caller => ({ what, container, caller }))
        )
      )
    )(
      "asks a publish of French with the shared part, by $caller, every live language's field rule for $what's $container's changed shared value",
      async ({ what, container, caller }) => {
        const { path, everywhere } = await ruledPath(what);
        await everywhere.ok(
          everywhere.save(path, "en", {
            title: "one",
            banner: { caption: "en", tone: "live" },
            lines: [{ caption: "en", tone: "live" }],
            status: "published",
          })
        );
        const rowId = (
          (await everywhere.read(path, "en")).lines as { id?: unknown }[]
        )[0]?.id;
        await everywhere.ok(
          everywhere.save(path, "fr", {
            title: "un",
            banner: { caption: "fr", tone: "live" },
            lines: [{ id: rowId, caption: "fr", tone: "live" }],
            status: "published",
          })
        );
        // French's held change to the container's shared value.
        await everywhere.ok(
          everywhere.save(
            path,
            "fr",
            container === "a group"
              ? { banner: { caption: "fr", tone: "held" } }
              : { lines: [{ id: rowId, caption: "fr", tone: "held" }] }
          )
        );
        const tone = async () => {
          const doc = await by.read(path, "en");
          return container === "a group"
            ? (doc.banner as { tone?: unknown } | undefined)?.tone
            : (doc.lines as { tone?: unknown }[] | undefined)?.[0]?.tone;
        };
        expect(await tone()).toBe("live");
        const publisher = await documentRequests(
          t,
          caller === "one the rule lets change it in French alone"
            ? RULED_PUBLISHER
            : RULED_EVERYWHERE
        );
        const answer = await publisher.publish(path, {
          locales: ["fr"],
          shared: true,
        });
        if (caller === "one the rule lets change it in French alone") {
          expect(
            answer.status,
            JSON.stringify(answer.json)
          ).toBeGreaterThanOrEqual(400);
          expect(await tone()).toBe("live");
        } else {
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
          expect(await tone()).toBe("held");
        }
      }
    );

    // A field group over a component that is not translated: kept as declared, its text is every
    // language's, so a French change to it is a shared change, asked English's field rule.
    it.each(
      HOLDERS.flatMap(what =>
        (
          [
            "one the rule lets change it in French alone",
            "one the rule lets change it in every language",
          ] as const
        ).map(caller => ({ what, caller }))
      )
    )(
      "asks a publish of French with the shared part, by $caller, every live language's field rule for $what's field group over a component not translated",
      async ({ what, caller }) => {
        const { path, everywhere } = await ruledPath(what);
        await everywhere.ok(
          everywhere.save(path, "en", {
            title: "one",
            card: { caption: "live" },
            status: "published",
          })
        );
        await everywhere.ok(
          everywhere.save(path, "fr", {
            title: "un",
            card: { caption: "live" },
            status: "published",
          })
        );
        await everywhere.ok(
          everywhere.save(path, "fr", { card: { caption: "held" } })
        );
        const caption = async () =>
          (
            (await by.read(path, "en")).card as
              | { caption?: unknown }
              | undefined
          )?.caption;
        expect(await caption()).toBe("live");
        const frenchAlone =
          caller === "one the rule lets change it in French alone";
        const answer = await documentRequests(
          t,
          frenchAlone ? RULED_PUBLISHER : RULED_EVERYWHERE
        ).then(publisher =>
          publisher.publish(path, { locales: ["fr"], shared: true })
        );
        if (perLanguageStorage) {
          // Kept per language, the caption is French's own: nothing shared changes.
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
          expect(await caption()).toBe("live");
        } else if (frenchAlone) {
          expect(
            answer.status,
            JSON.stringify(answer.json)
          ).toBeGreaterThanOrEqual(400);
          expect(await caption()).toBe("live");
        } else {
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
          expect(await caption()).toBe("held");
        }
      }
    );

    // A restore held as the pending change, whose write a hook makes a draft: the restore's own
    // clean-up of a pending change it leaves behind never drops the change it just stored.
    it.each(HOLDERS)(
      "keeps %s's held restore through the restore's clean-up, a hook making it a draft",
      async what => {
        let path = "singles/wait_drafting_home";
        if (what === "an entry") {
          const created = await by.ok(
            by.send(
              "POST",
              "collections/wait_drafting/entries?locale=en&fallback-locale=none",
              { title: "one", status: "draft" }
            )
          );
          path = `collections/wait_drafting/entries/${String(created.id)}`;
        } else {
          const down = await by.send("POST", `${path}/unpublish`, {
            locales: "all",
            shared: true,
            _overwrite: true,
          });
          expect(down.status, JSON.stringify(down.json)).toBeLessThan(500);
          await t.adapter.delete("nextly_versions", {
            and: [
              { column: "scopeKind", op: "=", value: "single" },
              { column: "scopeSlug", op: "=", value: "wait_drafting_home" },
              { column: "versionNo", op: "IS NULL" },
            ],
          });
        }
        // Nothing live yet: French's save writes in place, and its version records "old".
        await by.ok(
          by.save(path, "fr", {
            title: "un",
            sharedFlag: "old",
            status: "draft",
          })
        );
        await by.ok(
          by.save(path, "en", {
            title: "one",
            sharedFlag: "live",
            status: "published",
          })
        );
        // French's own pending work, held.
        await by.ok(
          by.save(path, "fr", { title: "deux", sharedFlag: "pending" })
        );
        const held = async () =>
          (await by.read(path, "fr", "&status=all&draft=1")).sharedFlag;
        expect(await held()).toBe("pending");
        const restored = await by.restore(
          path,
          "fr",
          snapshot => snapshot.sharedFlag === "old"
        );
        expect(restored.status, JSON.stringify(restored.json)).toBeLessThan(
          300
        );
        expect(await liveFlag(path)).toBe("live");
        expect(await held()).toBe("old");
      }
    );

    // A French change saved between a publish's read and its lock is what goes live, so the publish
    // asks again under the lock whether a change it puts live edits a shared value.
    it.each(HOLDERS)(
      "asks again under the lock whether the French change a publish of French alone puts live edits %s's shared value",
      async what => {
        const path = await liveInEnglishAndFrench(what);
        // French's own held change: something for the publish to put live.
        await by.ok(by.save(path, "fr", { title: "deux" }));
        // A shared change saved in French once the publish has read the document.
        const slip = async () => {
          await by.ok(by.save(path, "fr", { sharedFlag: "slipped" }));
        };
        const spy =
          what === "an entry"
            ? (() => {
                const original =
                  CollectionMutationService.prototype.publishPartsReads;
                return vi
                  .spyOn(
                    CollectionMutationService.prototype,
                    "publishPartsReads"
                  )
                  .mockImplementationOnce(async function (
                    this: CollectionMutationService,
                    ...args: Parameters<
                      CollectionMutationService["publishPartsReads"]
                    >
                  ) {
                    const read = await original.apply(this, args);
                    await slip();
                    return read;
                  });
              })()
            : (() => {
                const original =
                  SinglePublishAllService.prototype.publishPartsReads;
                return vi
                  .spyOn(SinglePublishAllService.prototype, "publishPartsReads")
                  .mockImplementationOnce(async function (
                    this: SinglePublishAllService,
                    ...args: Parameters<
                      SinglePublishAllService["publishPartsReads"]
                    >
                  ) {
                    const read = await original.apply(this, args);
                    await slip();
                    return read;
                  });
              })();
        try {
          const alone = await by.publish(path, { locales: ["fr"] });
          expect(alone.status, JSON.stringify(alone.json)).toBeLessThan(500);
          expect(spy).toHaveBeenCalled();
        } finally {
          spy.mockRestore();
        }
        expect(await liveFlag(path)).toBe("live");
      }
    );

    // The system `title` and `slug` a collection's entries carry without declaring them are stored
    // on the shared row: a French change to either waits, and goes live only with the shared part.
    let untitledSeeds = 0;
    const SYSTEM_VALUES = { title: "Changed", slug: "changed-address" };
    async function untitledLiveInEnglish(
      kind: "a code entry" | "a builder entry"
    ): Promise<{
      path: string;
      onlySaver: Awaited<ReturnType<typeof documentRequests>>;
    }> {
      untitledSeeds += 1;
      let slug = "wait_untitled";
      let onlySaver = saver;
      if (kind === "a builder entry") {
        slug = `wait_ut${untitledSeeds}`;
        await seedBuilderCollection(t.adapter, {
          slug,
          status: true,
          localized: true,
          versions: BUILDER_VERSIONS,
          fields: [{ name: "headline", type: "text", localized: true }],
        });
        onlySaver = await onlySaves(`untitled-saver-${untitledSeeds}`, [slug]);
      }
      const created = await by.ok(
        by.send(
          "POST",
          `collections/${slug}/entries?locale=en&fallback-locale=none`,
          {
            headline: "one",
            title: "Title",
            slug: `title-${untitledSeeds}`,
            status: "published",
          }
        )
      );
      return {
        path: `collections/${slug}/entries/${String(created.id)}`,
        onlySaver,
      };
    }

    it.each(
      (["a code entry", "a builder entry"] as const).flatMap(kind =>
        (["title", "slug"] as const).map(name => ({ kind, name }))
      )
    )(
      "a French draft save never changes $kind's system $name live",
      async ({ kind, name }) => {
        const { path, onlySaver } = await untitledLiveInEnglish(kind);
        const live = async () => (await by.read(path, "en"))[name];
        const before = await live();
        const saved = await onlySaver.save(path, "fr", {
          headline: "un",
          [name]: SYSTEM_VALUES[name],
          status: "draft",
        });
        expect(saved.status, JSON.stringify(saved.json)).toBeLessThan(300);
        expect(await live()).toBe(before);
      }
    );

    it.each(
      (["title", "slug"] as const).flatMap(name =>
        (["in the publish", "held already"] as const).map(change => ({
          name,
          change,
        }))
      )
    )(
      "asks a French status publish with a change to a code entry's system $name, $change, as a publish of the shared part",
      async ({ name, change }) => {
        const { path } = await untitledLiveInEnglish("a code entry");
        const live = async () => (await by.read(path, "en"))[name];
        const before = await live();
        if (change === "held already") {
          await by.ok(
            by.save(path, "fr", { headline: "un", [name]: SYSTEM_VALUES[name] })
          );
        }
        const frenchPublisher = await documentRequests(t, FRENCH_PUBLISHER);
        const french = await frenchPublisher.save(path, "fr", {
          headline: "deux",
          ...(change === "in the publish"
            ? { [name]: SYSTEM_VALUES[name] }
            : {}),
          status: "published",
        });
        expect(
          french.status,
          JSON.stringify(french.json)
        ).toBeGreaterThanOrEqual(400);
        expect(await live()).toBe(before);
      }
    );

    /** An entry, or the Single afresh, kept with no drafts, live in English and French. */
    async function plainLiveInEnglishAndFrench(what: Holder): Promise<string> {
      let path = "singles/wait_plain_home";
      if (what === "an entry") {
        const created = await by.ok(
          by.send(
            "POST",
            "collections/wait_plain/entries?locale=en&fallback-locale=none",
            { title: "one", sharedFlag: "live", status: "published" }
          )
        );
        path = `collections/wait_plain/entries/${String(created.id)}`;
      } else {
        const down = await by.send("POST", `${path}/unpublish`, {
          locales: "all",
          shared: true,
          _overwrite: true,
        });
        expect(down.status, JSON.stringify(down.json)).toBeLessThan(500);
        await t.adapter.delete("nextly_versions", {
          and: [
            { column: "scopeKind", op: "=", value: "single" },
            { column: "scopeSlug", op: "=", value: "wait_plain_home" },
            { column: "versionNo", op: "IS NULL" },
          ],
        });
        await by.ok(
          by.save(path, "en", {
            title: "one",
            sharedFlag: "live",
            status: "published",
          })
        );
      }
      await by.ok(by.save(path, "fr", { title: "un", status: "published" }));
      return path;
    }

    // A document that keeps no pending change has nowhere to hold a shared change while a language
    // is live: the save is refused, never written live; its own language's values save as before.
    it.each(HOLDERS)(
      "refuses a French save of %s's shared value where the document keeps no pending change",
      async what => {
        const path = await plainLiveInEnglishAndFrench(what);
        const refused = await saver.save(path, "fr", { sharedFlag: "changed" });
        expect(refused.status, JSON.stringify(refused.json)).toBe(409);
        expect(JSON.stringify(refused.json)).toContain(
          "can't keep a pending change"
        );
        expect(await liveFlag(path)).toBe("live");
        const own = await saver.save(path, "fr", { title: "deux" });
        expect(own.status, JSON.stringify(own.json)).toBeLessThan(300);
      }
    );

    // A status publish of French is judged by the pending change it promotes: one a document that
    // can keep drafts holds, and never one left from before a document stopped keeping them,
    // which is hidden and is not promoted.
    it.each(
      HOLDERS.flatMap(what =>
        (["keeps drafts", "keeps none"] as const).map(kind => ({ what, kind }))
      )
    )(
      "judges a French status publish of $what by the pending change it promotes, where it $kind",
      async ({ what, kind }) => {
        const frenchPublisher = await documentRequests(t, FRENCH_PUBLISHER);
        if (kind === "keeps drafts") {
          const path = await liveInEnglishAndFrench(what);
          await by.ok(by.save(path, "fr", { sharedFlag: "held" }));
          const french = await frenchPublisher.save(path, "fr", {
            title: "deux",
            status: "published",
          });
          expect(
            french.status,
            JSON.stringify(french.json)
          ).toBeGreaterThanOrEqual(400);
          expect(await liveFlag(path)).toBe("live");
          return;
        }
        const path = await plainLiveInEnglishAndFrench(what);
        await new VersionsRepository(
          t.adapter as unknown as ConstructorParameters<
            typeof VersionsRepository
          >[0]
        ).upsertWorkingDraft({
          ref: {
            scopeKind: what === "an entry" ? "collection" : "single",
            scopeSlug: what === "an entry" ? "wait_plain" : "wait_plain_home",
            entryId: String((await by.read(path, "en")).id),
          },
          locale: perLanguageStorage ? null : "fr",
          snapshot: { title: "stale", sharedFlag: "stale" },
        });
        const french = await frenchPublisher.save(path, "fr", {
          title: "deux",
          status: "published",
        });
        expect(french.status, JSON.stringify(french.json)).toBeLessThan(300);
        expect(await liveFlag(path)).toBe("live");
      }
    );

    // A status publish of French putting a shared change live, in what it sends or in the held
    // change it promotes, is asked English's field rule for it, as a publish of the shared part
    // is; one changing French's own values alone asks no shared field's rule.
    it.each(
      HOLDERS.flatMap(what =>
        (
          [
            "its own values alone",
            "a shared value held already",
            "a shared value in the publish",
          ] as const
        ).map(change => ({ what, change }))
      )
    )(
      "judges a French status publish of $what with $change by English's field rule too",
      async ({ what, change }) => {
        const { path, everywhere } = await ruledPath(what);
        for (const locale of ["en", "fr"]) {
          await everywhere.ok(
            everywhere.save(path, locale, {
              title: locale === "en" ? "one" : "un",
              guarded: "live",
              status: "published",
            })
          );
        }
        const publisher = await documentRequests(t, RULED_PUBLISHER);
        await publisher.ok(
          publisher.save(path, "fr", {
            title: "deux",
            ...(change === "a shared value held already"
              ? { guarded: "held" }
              : {}),
          })
        );
        const french = await publisher.save(path, "fr", {
          ...(change === "a shared value in the publish"
            ? { guarded: "brought" }
            : {}),
          status: "published",
        });
        const guarded = async () => (await by.read(path, "en")).guarded;
        expect(await guarded()).toBe("live");
        if (change === "its own values alone") {
          expect(french.status, JSON.stringify(french.json)).toBeLessThan(300);
          expect((await by.read(path, "fr")).title).toBe("deux");
        } else {
          expect(
            french.status,
            JSON.stringify(french.json)
          ).toBeGreaterThanOrEqual(400);
        }
        // One the rule lets change it in every language publishes it.
        if (change !== "its own values alone") {
          const all = await everywhere.save(path, "fr", {
            guarded: "everywhere",
            status: "published",
          });
          expect(all.status, JSON.stringify(all.json)).toBeLessThan(300);
          expect(await guarded()).toBe("everywhere");
        }
      }
    );

    // A status publish of French sending part of a field group whose held change changes another
    // part: the change judged in English is the field group as the promotion merges it, never the
    // part sent laid over it whole.
    it.each(HOLDERS)(
      "asks English's field rule of %s's held field-group part a French status publish of another part promotes",
      async what => {
        const { path, everywhere } = await ruledPath(what);
        for (const locale of ["en", "fr"]) {
          await everywhere.ok(
            everywhere.save(path, locale, {
              title: locale === "en" ? "one" : "un",
              card: { caption: "live", label: "a" },
              status: "published",
            })
          );
        }
        const publisher = await documentRequests(t, RULED_PUBLISHER);
        await publisher.ok(
          publisher.save(path, "fr", { card: { caption: "held", label: "a" } })
        );
        const french = await publisher.save(path, "fr", {
          card: { label: "b" },
          status: "published",
        });
        const caption = async () =>
          (
            (await by.read(path, "en")).card as
              | { caption?: unknown }
              | undefined
          )?.caption;
        expect(await caption()).toBe("live");
        if (!perLanguageStorage) {
          // Kept as declared, the field group is every language's: refused in English.
          expect(
            french.status,
            JSON.stringify(french.json)
          ).toBeGreaterThanOrEqual(400);
        }
      }
    );

    // A shared change English's rules allow, put live by a French status publish, is judged on
    // English's whole document: a field it leaves out that English's rule guards is not read as
    // removed.
    it.each(HOLDERS)(
      "publishes %s's French status publish of a shared change English allows, beside a guarded field it leaves out",
      async what => {
        const { path, everywhere } = await ruledPath(what);
        for (const locale of ["en", "fr"]) {
          await everywhere.ok(
            everywhere.save(path, locale, {
              title: locale === "en" ? "one" : "un",
              guarded: "live",
              plainShared: "live",
              status: "published",
            })
          );
        }
        const publisher = await documentRequests(t, RULED_PUBLISHER);
        const french = await publisher.save(path, "fr", {
          plainShared: "brought",
          status: "published",
        });
        expect(french.status, JSON.stringify(french.json)).toBeLessThan(300);
        const english = await by.read(path, "en");
        expect(english.plainShared).toBe("brought");
        expect(english.guarded).toBe("live");
      }
    );

    // A publish by a batch save, or a save on a transaction its caller holds, writes the default
    // language: a shared change it puts live is asked each other live language's field rules too.
    it.each(
      (["a batch save", "a save on a held transaction"] as const).flatMap(way =>
        ([RULED_PUBLISHER, RULED_EVERYWHERE] as const).map(caller => ({
          way,
          caller,
        }))
      )
    )(
      "asks French's field rule of a shared change $way by $caller publishes in English while French is live",
      async ({ way, caller }) => {
        const everywhere = await documentRequests(t, RULED_EVERYWHERE);
        const created = await everywhere.ok(
          everywhere.send(
            "POST",
            "collections/wait_priced/entries?locale=en&fallback-locale=none",
            { title: "one", priced: "live", status: "published" }
          )
        );
        const id = String(created.id);
        const path = `collections/wait_priced/entries/${id}`;
        await everywhere.ok(
          everywhere.save(path, "fr", { title: "un", status: "published" })
        );
        const context = {
          user: { id: caller, email: `${caller}@example.test` },
        } as never;
        const data = {
          priced: "brought",
          status: "published",
          _overwrite: true,
        };
        const service = t.getService("collectionService");
        try {
          if (way === "a batch save") {
            await service.updateMany("wait_priced", [{ id, data }], context);
          } else {
            await service.withTransaction(tx =>
              service.updateEntryInTransaction(
                tx,
                "wait_priced",
                id,
                data,
                context
              )
            );
          }
        } catch {
          // A refusal is read off what French shows below.
        }
        expect((await by.read(path, "fr")).priced).toBe(
          caller === RULED_PUBLISHER ? "live" : "brought"
        );
      }
    );

    // A field group's shared child whose own update rule refuses it in English. A French publish
    // putting a change to it live is judged as an English save by the same caller is, and each
    // side's outcome is asserted, not only that the two agree. Where the field group keeps a value
    // per language, its rules are told the one language, and English refuses whichever way the
    // rule is written. Where it is the same in every language, they are told every language at
    // once and none alone: a rule reading `locale` sees none and lets the change through in each
    // language, English too; a rule reading `locales`, as language rules are documented, refuses
    // it in each, French too.
    const CHILDREN = [
      { field: "part", reads: "locale" },
      { field: "scoped", reads: "locales" },
    ] as const;
    type Child = (typeof CHILDREN)[number];
    const childGoesLive = (caller: string, child: Child) =>
      caller === RULED_PUBLISHER &&
      (perLanguageStorage || child.reads === "locales")
        ? "live"
        : "held";
    // How a write the child's rule refuses is answered: refused, naming the child, where the write
    // would put the change live, at every French door and on an English save the other live
    // language's rules are asked of. Answered, with the child kept at its value, where the save's
    // own rules keep it there, so it changes nothing another language is asked about: an English
    // save of a field group kept per language, and a save of one the same in every language whose
    // rule reads every language the save involves, English among them (kept whole only). A publish
    // of a held change through the publish route is the held change's, judged as it is.
    const refusedBy = (
      side: "French" | "English",
      caller: string,
      child: Child,
      door: "the publish route" | "a save"
    ) =>
      childGoesLive(caller, child) === "live" &&
      !(side === "English" && perLanguageStorage) &&
      !(door === "a save" && !perLanguageStorage && child.reads === "locales");
    /** The write's answer: refused naming the child, or answered. */
    const expectAnswer = (
      answer: { status: number; json: Record<string, unknown> },
      refused: boolean,
      child: Child
    ) => {
      if (!refused) {
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        return;
      }
      expect(answer.status, JSON.stringify(answer.json)).toBe(400);
      const named = (
        (
          answer.json.error as
            | { data?: { errors?: { path?: string; code?: string }[] } }
            | undefined
        )?.data?.errors ?? []
      ).map(issue => `${issue.path} ${issue.code}`);
      expect(named).toContain(`${child.field}.tone FORBIDDEN`);
    };

    /** `what`, live in English and French with `child`'s value at `live`. */
    async function childLiveInBoth(what: Holder, child: Child) {
      const ruled = await ruledPath(what);
      for (const locale of ["en", "fr"]) {
        await ruled.everywhere.ok(
          ruled.everywhere.save(ruled.path, locale, {
            title: locale === "en" ? "one" : "un",
            [child.field]: { caption: locale, tone: "live" },
            status: "published",
          })
        );
      }
      const tone = async () =>
        (
          (await by.read(ruled.path, "en"))[child.field] as
            | { tone?: unknown }
            | undefined
        )?.tone;
      return { ...ruled, tone };
    }

    it.each(
      HOLDERS.flatMap(what =>
        (["the publish route", "a status publish"] as const).flatMap(door =>
          ([RULED_PUBLISHER, RULED_EVERYWHERE] as const).flatMap(caller =>
            CHILDREN.map(child => ({ what, door, caller, child }))
          )
        )
      )
    )(
      "asks English's rule of $what's field-group child reading $child.reads a French publish through $door by $caller puts live",
      async ({ what, door, caller, child }) => {
        const { path, everywhere, tone } = await childLiveInBoth(what, child);
        const publisher = await documentRequests(t, caller);
        const change = { [child.field]: { caption: "fr", tone: "held" } };
        let answer;
        if (door === "the publish route") {
          await everywhere.ok(everywhere.save(path, "fr", change));
          answer = await publisher.publish(path, {
            locales: ["fr"],
            shared: true,
          });
        } else {
          answer = await publisher.save(path, "fr", {
            ...change,
            status: "published",
          });
        }
        expectAnswer(
          answer,
          refusedBy(
            "French",
            caller,
            child,
            door === "the publish route" ? door : "a save"
          ),
          child
        );
        expect(await tone()).toBe(childGoesLive(caller, child));
      }
    );

    // The control the French publish is matched with: the same change saved and published in
    // English by the same caller.
    it.each(
      HOLDERS.flatMap(what =>
        ([RULED_PUBLISHER, RULED_EVERYWHERE] as const).flatMap(caller =>
          CHILDREN.map(child => ({ what, caller, child }))
        )
      )
    )(
      "judges an English publish of $what's field-group child reading $child.reads by $caller as the French one",
      async ({ what, caller, child }) => {
        const { path, tone } = await childLiveInBoth(what, child);
        const publisher = await documentRequests(t, caller);
        const answer = await publisher.save(path, "en", {
          [child.field]: { caption: "en", tone: "held" },
          status: "published",
        });
        expectAnswer(
          answer,
          refusedBy("English", caller, child, "a save"),
          child
        );
        expect(await tone()).toBe(childGoesLive(caller, child));
      }
    );

    // A shared field whose rule reads a translated sibling the change leaves alone, by a caller
    // no other rule refuses: French's audience is public, English's private or public. A French
    // publish putting a change to it live is asked English's rule on English's own document with
    // the change laid over it, as an English publish of the same held change is, and each side's
    // outcome is asserted: refused naming the field while English's audience is private, and let
    // through while it is public.
    const AUDIENCES = ["private", "public"] as const;
    type Audience = (typeof AUDIENCES)[number];

    /** `what`, live in English (audience `english`) and French (audience public). */
    async function siblingLiveInBoth(what: Holder, english: Audience) {
      const ruled = await ruledPath(what);
      for (const locale of ["en", "fr"]) {
        await ruled.everywhere.ok(
          ruled.everywhere.save(ruled.path, locale, {
            title: locale === "en" ? "one" : "un",
            audience: "public",
            pinned: "live",
            status: "published",
          })
        );
      }
      await ruled.everywhere.ok(
        ruled.everywhere.save(ruled.path, "en", {
          audience: english,
          status: "published",
        })
      );
      const pinned = async () => (await by.read(ruled.path, "en")).pinned;
      return { ...ruled, pinned };
    }
    /** Refused naming `pinned` while `english` is private, or answered. */
    async function expectPinned(
      answer: { status: number; json: Record<string, unknown> },
      english: Audience,
      pinned: () => Promise<unknown>
    ) {
      if (english === "public") {
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        expect(await pinned()).toBe("held");
        return;
      }
      expect(answer.status, JSON.stringify(answer.json)).toBe(400);
      const named = (
        (
          answer.json.error as
            | { data?: { errors?: { path?: string; code?: string }[] } }
            | undefined
        )?.data?.errors ?? []
      ).map(issue => `${issue.path} ${issue.code}`);
      expect(named).toContain("pinned FORBIDDEN");
      expect(await pinned()).toBe("live");
    }

    it.each(
      HOLDERS.flatMap(what =>
        (["the publish route", "a status publish"] as const).flatMap(door =>
          AUDIENCES.map(english => ({ what, door, english }))
        )
      )
    )(
      "asks English's rule on English's own $english audience when a French publish of $what through $door puts a shared change live",
      async ({ what, door, english }) => {
        const { path, everywhere, pinned } = await siblingLiveInBoth(
          what,
          english
        );
        let answer;
        if (door === "the publish route") {
          await everywhere.ok(everywhere.save(path, "fr", { pinned: "held" }));
          answer = await everywhere.publish(path, {
            locales: ["fr"],
            shared: true,
          });
        } else {
          answer = await everywhere.save(path, "fr", {
            pinned: "held",
            status: "published",
          });
        }
        await expectPinned(answer, english, pinned);
      }
    );

    // The control the French publish is matched with: the same change held in English and put
    // live through the publish route. English's rule is asked on English's own document with the
    // change laid over it at each door: where it refuses `pinned`, the held save holds no change
    // to it and the publish puts none live; where it allows it, the change is held and goes live.
    it.each(
      HOLDERS.flatMap(what => AUDIENCES.map(english => ({ what, english })))
    )(
      "judges an English publish of $what's held shared change on English's own $english audience",
      async ({ what, english }) => {
        const { path, everywhere, pinned } = await siblingLiveInBoth(
          what,
          english
        );
        await everywhere.ok(everywhere.save(path, "en", { pinned: "held" }));
        if (english === "private") {
          // The held save left `pinned` out of English's held change.
          expect((await by.read(path, "en", "&draft=1")).pinned).toBe("live");
        }
        const answer = await everywhere.publish(path, {
          locales: ["en"],
          shared: true,
        });
        if (english === "public") {
          await expectPinned(answer, english, pinned);
          return;
        }
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        expect(await pinned()).toBe("live");
      }
    );

    // Each language that shows the shared part is asked its field rules for a shared change, and
    // those alone: whether a language holds its required translated values is its own publish's
    // business, judged on its own values.
    const requiredPath = (what: Holder) =>
      ruledPath(what, {
        collection: "wait_required",
        single: "wait_required_home",
        first: { heading: "one" },
      });

    it.each(HOLDERS)(
      "puts %s's shared change live in English while German shows its fallback for a required translated value",
      async what => {
        const { path, everywhere } = await requiredPath(what);
        await everywhere.ok(
          everywhere.save(path, "en", {
            heading: "one",
            tagline: "live",
            status: "published",
          })
        );
        // German goes live with no heading of its own, falling back to English's.
        await everywhere.ok(
          everywhere.save(path, "de", { status: "published" })
        );
        const answer = await everywhere.save(path, "en", {
          tagline: "changed",
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        expect((await by.read(path, "en")).tagline).toBe("changed");
        expect((await by.read(path, "de")).tagline).toBe("changed");
      }
    );

    it.each(HOLDERS)(
      "publishes %s's French held change with the shared part, its required translated value from the change",
      async what => {
        const { path, everywhere } = await requiredPath(what);
        await everywhere.ok(
          everywhere.save(path, "en", {
            heading: "one",
            tagline: "live",
            status: "published",
          })
        );
        // Held: English is live and the save changes the shared part.
        await everywhere.ok(
          everywhere.save(path, "fr", { heading: "un", tagline: "changed" })
        );
        const answer = await everywhere.publish(path, {
          locales: ["fr"],
          shared: true,
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const french = await by.read(path, "fr");
        expect(french.heading).toBe("un");
        expect(french.tagline).toBe("changed");
      }
    );

    // A field group keeping its values whole that places one kept per language: its caption is
    // every language's, the note inside each language's own. A French publish changing the caption
    // is asked English's rules on English's own note, as an English publish of the same change is.
    // Where every field group keeps its values per language, the caption is French's own, and
    // English's stays as it was.
    const NOTES = ["locked", "open"] as const;
    type Note = (typeof NOTES)[number];

    /** `what`, live in English (its note `english`) and French (its note open). */
    async function outerLiveInBoth(what: Holder, english: Note | "framed") {
      const ruled = await ruledPath(what);
      const field = english === "framed" ? "framed" : "boxed";
      const live = (locale: string, note: string) =>
        ruled.everywhere.ok(
          ruled.everywhere.save(ruled.path, locale, {
            title: locale === "en" ? "one" : "un",
            [field]: { caption: "live", noted: { note } },
            status: "published",
          })
        );
      // The caption put back while every note is open, then English's note as the case has it.
      await live("en", english === "framed" ? "open in English" : "open");
      await live("fr", "open");
      if (english === "locked") await live("en", english);
      const caption = async () =>
        ((await by.read(ruled.path, "en"))[field] as { caption?: unknown })
          .caption;
      return { ...ruled, caption };
    }

    it.each(
      HOLDERS.flatMap(what =>
        (["the publish route", "a status publish"] as const).flatMap(door =>
          NOTES.map(english => ({ what, door, english }))
        )
      )
    )(
      "asks English's rule on English's own $english note inside a field group kept whole when a French publish of $what through $door changes its caption",
      async ({ what, door, english }) => {
        const { path, everywhere, caption } = await outerLiveInBoth(
          what,
          english
        );
        const change = { boxed: { caption: "held", noted: { note: "open" } } };
        let answer;
        if (door === "the publish route") {
          await everywhere.ok(everywhere.save(path, "fr", change));
          answer = await everywhere.publish(path, {
            locales: ["fr"],
            shared: true,
          });
        } else {
          answer = await everywhere.save(path, "fr", {
            ...change,
            status: "published",
          });
        }
        await expectCaption(answer, english, caption);
      }
    );

    /**
     * Refused naming the caption while English's note is locked, where the caption is every
     * language's; else answered, English showing the new caption where it is every language's.
     */
    async function expectCaption(
      answer: { status: number; json: Record<string, unknown> },
      english: Note,
      caption: () => Promise<unknown>
    ) {
      const shared = !perLanguageStorage;
      if (english === "locked" && shared) {
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        const named = (
          (
            answer.json.error as
              | { data?: { errors?: { path?: string; code?: string }[] } }
              | undefined
          )?.data?.errors ?? []
        ).map(issue => `${issue.path} ${issue.code}`);
        expect(named).toContain("boxed.caption FORBIDDEN");
        expect(await caption()).toBe("live");
        return;
      }
      expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
      expect(await caption()).toBe(shared ? "held" : "live");
    }

    // English's note inside is no change of a French publish that changes the caption around it,
    // so the note's rule refusing every change in English is not asked of it.
    it.each(
      HOLDERS.flatMap(what =>
        (["the publish route", "a status publish"] as const).map(door => ({
          what,
          door,
        }))
      )
    )(
      "reads English's own note inside a field group kept whole as no change of a French publish of $what through $door",
      async ({ what, door }) => {
        const { path, everywhere } = await outerLiveInBoth(what, "framed");
        const change = { framed: { caption: "held", noted: { note: "open" } } };
        let answer;
        if (door === "the publish route") {
          await everywhere.ok(everywhere.save(path, "fr", change));
          answer = await everywhere.publish(path, {
            locales: ["fr"],
            shared: true,
          });
        } else {
          answer = await everywhere.save(path, "fr", {
            ...change,
            status: "published",
          });
        }
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const english = (await by.read(path, "en")).framed as {
          caption?: unknown;
          noted?: { note?: unknown };
        };
        expect(english.caption).toBe(perLanguageStorage ? "live" : "held");
        expect(english.noted?.note).toBe("open in English");
      }
    );

    // A save held as a pending change leaves the live document as it was: a batch save, or a save
    // on a transaction its caller holds, records no update event for it, as a save by request records
    // none, while one that writes the live document records its event.
    it.each(
      (
        [
          "a batch save",
          "a save on a held transaction",
          "a save by request",
        ] as const
      ).flatMap(way =>
        (["held", "published"] as const).map(outcome => ({ way, outcome }))
      )
    )(
      "records an update event for $way only where it is $outcome and writes the live document",
      async ({ way, outcome }) => {
        const everywhere = await documentRequests(t, RULED_EVERYWHERE);
        const created = await everywhere.ok(
          everywhere.send(
            "POST",
            "collections/wait_priced/entries?locale=en&fallback-locale=none",
            { title: "one", priced: "live", status: "published" }
          )
        );
        const id = String(created.id);
        const path = `collections/wait_priced/entries/${id}`;
        await everywhere.ok(
          everywhere.save(path, "fr", { title: "un", status: "published" })
        );
        const updates = async () =>
          (
            await t.adapter.select<{ type: string; resourceId: unknown }>(
              "nextly_events"
            )
          ).filter(
            row => row.type === "entry.updated" && String(row.resourceId) === id
          ).length;
        // Events recorded whether or not an endpoint listens, so one is seen where it is made;
        // counted from here, after whatever the setup's own saves recorded.
        const before = await updates();
        setWebhookAuditEnabled(true);
        try {
          await updateBy(way, outcome, { id, path, everywhere });
        } finally {
          setWebhookAuditEnabled(false);
        }
        expect((await by.read(path, "en")).priced).toBe(
          outcome === "published" ? "brought" : "live"
        );
        expect((await updates()) - before).toBe(
          outcome === "published" ? 1 : 0
        );
      }
    );

    /** A save of a shared change in English, `way`, held or published as `outcome` says. */
    async function updateBy(
      way:
        | "a batch save"
        | "a save on a held transaction"
        | "a save by request",
      outcome: "held" | "published",
      on: {
        id: string;
        path: string;
        everywhere: Awaited<ReturnType<typeof documentRequests>>;
      }
    ) {
      const { id, path, everywhere } = on;
      const data = {
        priced: "brought",
        ...(outcome === "published" ? { status: "published" } : {}),
        _overwrite: true,
      };
      const context = {
        user: {
          id: RULED_EVERYWHERE,
          email: `${RULED_EVERYWHERE}@example.test`,
        },
      } as never;
      const service = t.getService("collectionService");
      if (way === "a batch save") {
        await service.updateMany("wait_priced", [{ id, data }], context);
      } else if (way === "a save on a held transaction") {
        await service.withTransaction(tx =>
          service.updateEntryInTransaction(tx, "wait_priced", id, data, context)
        );
      } else {
        await everywhere.ok(everywhere.save(path, "en", data));
      }
    }

    // A rule is handed a copy of the document it judges: what it changes there is no part of what
    // the publish writes, of what it compares, or of what any other ask of a rule is shown, in
    // this language or another.
    it.each(
      HOLDERS.flatMap(what =>
        (["the publish route", "a status publish"] as const).map(door => ({
          what,
          door,
        }))
      )
    )(
      "keeps what a rule changes in the document it is handed out of a French publish of $what through $door",
      async ({ what, door }) => {
        const { path, everywhere } = await ruledPath(what);
        for (const locale of ["en", "fr"]) {
          await everywhere.ok(
            everywhere.save(path, locale, {
              title: locale === "en" ? "one" : "un",
              stamped: "live",
              lines: [{ id: "row-a", caption: locale, tone: "live" }],
              status: "published",
            })
          );
        }
        stampedSaw.length = 0;
        let answer;
        if (door === "the publish route") {
          await everywhere.ok(everywhere.save(path, "fr", { stamped: "held" }));
          answer = await everywhere.publish(path, {
            locales: ["fr"],
            shared: true,
          });
        } else {
          answer = await everywhere.save(path, "fr", {
            stamped: "held",
            status: "published",
          });
        }
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        // Asked in English, on English's own document, and no ask shown what another changed: a
        // save's own ask is shown what the save sends, which holds no lines.
        expect(stampedSaw.map(saw => saw.caption)).toContain("en");
        for (const saw of stampedSaw) {
          expect(saw.planted).toBeUndefined();
          expect([undefined, "en", "fr"]).toContain(saw.caption);
        }
        for (const locale of ["en", "fr"]) {
          const document = await by.read(path, locale);
          expect(document.stamped).toBe("held");
          expect(document.planted).toBeUndefined();
          expect(
            (document.lines as { caption?: unknown }[] | undefined)?.[0]
              ?.caption
          ).toBe(locale);
        }
      }
    );

    // French's held change sets the banner's caption and a shared value whose French rule reads
    // that caption, and the publish route puts French live with the shared part. Pinned as it is:
    // a "locked" caption refuses the value it guards wherever it is held; an "approved" caption
    // lets its value go live on a Single, while an entry's own promotion refuses it, its rules
    // asked of the live document too, where the caption is not yet approved.
    it.each(
      HOLDERS.flatMap(what =>
        (["approved", "locked"] as const).map(caption => ({
          what,
          caption,
          reach: perLanguageStorage
            ? "production-reachable"
            : "kept-whole only",
        }))
      )
    )(
      "judges $what's shared change with French's pending $caption caption through the publish route [$reach]",
      async ({ what, caption }) => {
        const { path, everywhere } = await ruledPath(what, {
          collection: "wait_vetted",
          single: "wait_vetted_home",
        });
        const field = caption === "approved" ? "vetted" : "frozen";
        for (const locale of ["en", "fr"]) {
          await everywhere.ok(
            everywhere.save(path, locale, {
              title: locale === "en" ? "one" : "un",
              banner: { caption: locale, tone: "live" },
              [field]: "live",
              status: "published",
            })
          );
        }
        // Held. A save's own rule reads what the save sends: the approved caption goes with the
        // value it lets change, and the locked one after the value it refuses.
        if (caption === "approved") {
          await everywhere.ok(
            everywhere.save(path, "fr", {
              [field]: "held",
              banner: { caption, tone: "live" },
            })
          );
        } else {
          await everywhere.ok(everywhere.save(path, "fr", { [field]: "held" }));
          await everywhere.ok(
            everywhere.save(path, "fr", { banner: { caption, tone: "live" } })
          );
        }
        const answer = await everywhere.publish(path, {
          locales: ["fr"],
          shared: true,
        });
        const english = await by.read(path, "en");
        if (caption === "approved" && what === "the Single") {
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
          expect(english[field]).toBe("held");
          return;
        }
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        const named = (
          (
            answer.json.error as
              | { data?: { errors?: { path?: string; code?: string }[] } }
              | undefined
          )?.data?.errors ?? []
        ).map(issue => `${issue.path} ${issue.code}`);
        expect(named).toContain(`${field} FORBIDDEN`);
        expect(english[field]).toBe("live");
      }
    );

    // A publish's preview reports what its publish refuses. English goes live with the shared part,
    // holding a change to a shared value French's rule refuses this publisher, while French is live:
    // the publish asks French's rule as French shows the change, and its preview reports that
    // refusal as a blocker before the publish gives it.
    it.each(
      HOLDERS.map(what => ({
        what,
        reach: perLanguageStorage ? "production-reachable" : "kept-whole only",
      }))
    )(
      "previews the refusal French's rule gives $what's English publish of a held shared change [$reach]",
      async ({ what }) => {
        const everywhere = await documentRequests(t, RULED_EVERYWHERE);
        let path = "singles/wait_priced_home";
        if (what === "an entry") {
          const created = await everywhere.ok(
            everywhere.send(
              "POST",
              "collections/wait_priced/entries?locale=en&fallback-locale=none",
              { title: "one", status: "draft" }
            )
          );
          path = `collections/wait_priced/entries/${String(created.id)}`;
        }
        for (const locale of ["en", "fr"]) {
          await everywhere.ok(
            everywhere.save(path, locale, {
              title: locale === "en" ? "one" : "un",
              priced: "live",
              status: "published",
            })
          );
        }
        // Held: French is live and the save changes the shared part.
        await everywhere.ok(everywhere.save(path, "en", { priced: "held" }));
        const publisher = await documentRequests(t, RULED_PUBLISHER);
        const parts = { locales: ["en"], shared: true };
        const preview = await publisher.publish(path, {
          ...parts,
          describe: true,
        });
        const named = (json: Record<string, unknown>) =>
          (
            (
              json.error as
                | { data?: { errors?: { path?: string; code?: string }[] } }
                | undefined
            )?.data?.errors ?? []
          ).map(issue => `${issue.path} ${issue.code}`);
        expect(preview.status, JSON.stringify(preview.json)).toBe(400);
        expect(named(preview.json)).toContain(
          "priced pending-change-forbidden"
        );
        const answer = await publisher.publish(path, parts);
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(named(answer.json)).toContain("priced FORBIDDEN");
        expect((await by.read(path, "en")).priced).toBe("live");
      }
    );
  });
});
