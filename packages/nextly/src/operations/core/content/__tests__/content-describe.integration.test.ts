/**
 * `content.describe` on a site with a database, as people and keys through both doors: what each
 * may know of a collection's and a Single's fields.
 *
 * - a field is told of only to someone who may read it on every entry: one a rule keeps from the
 *   person, one whose rule needs the entry, and one whose rule throws are left out, for the owner
 *   too; a hidden field and a password are nobody's; the same inside a group, a repeater, a field
 *   group and one of several field groups;
 * - nothing else in the answer names what was left out: a label, a help text or a choice that says
 *   a field's name or label, a collection the person may not read, among a link's targets or in
 *   words, whether the registry holds that collection or only the configuration does; where the
 *   registry can't be read no text is told; and no default value or condition is told at all;
 * - every answer says that something may be missing, the one where nothing is as well;
 * - a key is told what the key may read, narrower than its owner;
 * - a path to a field left out is refused as one to a field that isn't there, byte for byte, and
 *   a collection one may not read as one the site doesn't have;
 * - every name marked for a filter or a sort is one `content.list` takes from that person, and
 *   every name not marked is refused;
 * - the facts of the collection: drafts, languages, what is translated;
 * - 300 fields keep to the size, every one of them named.
 *
 * What separates a correct description from a plausible broken one: one made from the schema and
 * then trimmed at the top level alone, one that leaves the field out and its name in a help text,
 * a mark taken from the field's type, and a count, or a sentence said only where something is
 * missing, which each tell what is.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { siteActorFor } from "../../../../api/command-door/site-actor";
import { requireApiKeyAuth } from "../../../../auth/middleware";
import {
  account,
  adapterOf,
  makeSuperAdmin,
  minute,
} from "../../../../cli/__tests__/helpers/local-people";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  number,
  password,
  relationship,
  repeater,
  richText,
  select,
  text,
} from "../../../../config";
import { MAY_LEAVE_OUT } from "../../../../domains/schema/describe/describe-source";
import {
  giveRole,
  role,
} from "../../../../domains/workflows/__tests__/helpers/step-harness";
import { NextlyError } from "../../../../errors/nextly-error";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { NO_ROWS } from "../../../__tests__/run-fixtures";
import { assembleOperationList, type OperationList } from "../../../list";
import { localCaller } from "../../../run/local-door";
import { LOCAL_SITE } from "../../../run/local-site";
import type { RunCaller, SiteHandles } from "../../../run/request";
import { DESCRIPTION_SIZE } from "../describe";
import { CONTENT_OPERATIONS } from "../index";
import type { DescribeOutput } from "../input";

const POSTS = "cd-posts";
const AUTHORS = "cd-authors";
const VAULT = "cd-vault";
const CLOSED = "cd-closed";
const WIDE = "cd-wide";
const PLAIN = "cd-plain";
const DRAFTED = "cd-drafted";
const SETTINGS = "cd-settings";
const CARD = "cd_card";
const QUOTE = "cd_quote";

type Asker = { user: { id: string } | null };
const onlyAda = { read: ({ user }: Asker) => user?.id === "ada" };
const hidden = { hidden: true };

/** The fields of the widest collection, and how many of them, the first ones, hold choices. */
const WIDE_FIELDS = 300;
const WIDE_CHOICES = 40;

const collections = [
  defineCollection({
    slug: POSTS,
    dbName: "cd_posts",
    labels: { singular: "Post", plural: "Posts" },
    status: true,
    localized: true,
    fields: [
      text({
        name: "title",
        label: "Headline",
        required: true,
        admin: { description: "Shown on the page." },
      }),
      richText({ name: "body" }),
      number({
        name: "stars",
        // Names the field kept from everyone but Ada.
        admin: { description: "Leave it empty to use secretScore." },
      }),
      text({
        name: "secretScore",
        label: "Hidden rating",
        access: onlyAda,
      }),
      text({ name: "teaser", label: "Like the hidden rating" }),
      select({
        name: "orderBy",
        options: [
          { label: "By title", value: "title" },
          // One whose value names a field kept from everyone but Ada, one whose label does.
          { label: "By rank", value: "secretScore" },
          { label: "As the hidden rating", value: "rank" },
        ],
      }),
      text({
        name: "byEntry",
        access: { read: ({ data }) => data?.title === "Open" },
      }),
      text({
        name: "throwing",
        access: {
          read: () => {
            throw new Error("a rule that fails");
          },
        },
      }),
      text({ name: "internal", admin: hidden }),
      password({ name: "pin" }),
      // Readable to Ada, and no list may be ordered by it: a hook may change what is read.
      text({
        name: "masked",
        access: onlyAda,
        hooks: { afterRead: [({ value }) => value] },
      }),
      relationship({ name: "author", relationTo: AUTHORS }),
      relationship({ name: "proof", relationTo: [AUTHORS, VAULT] }),
      relationship({
        name: "origin",
        relationTo: VAULT,
        admin: { description: "Copied from the cd-vault." },
      }),
      group({
        name: "seo",
        fields: [
          text({ name: "summary" }),
          text({ name: "score", access: onlyAda }),
          text({ name: "quiet", admin: hidden }),
        ],
      }),
      repeater({
        name: "parts",
        fields: [
          text({ name: "word" }),
          text({ name: "aside", access: onlyAda }),
        ],
      }),
      fieldGroup({ name: "card", component: CARD }),
      fieldGroup({ name: "zone", components: [CARD, QUOTE], repeatable: true }),
    ],
  }),
  defineCollection({
    slug: AUTHORS,
    dbName: "cd_authors",
    fields: [text({ name: "title" })],
  }),
  defineCollection({
    slug: VAULT,
    dbName: "cd_vault",
    fields: [text({ name: "title" })],
  }),
  defineCollection({
    slug: CLOSED,
    dbName: "cd_closed",
    closedToSuperAdmin: true,
    fields: [text({ name: "title" })],
  }),
  defineCollection({
    slug: DRAFTED,
    dbName: "cd_drafted",
    status: true,
    versions: { drafts: true },
    fields: [text({ name: "title" })],
  }),
  // Drafts and published entries, with no versions: a change of a published one is live.
  defineCollection({
    slug: PLAIN,
    dbName: "cd_plain",
    status: true,
    fields: [text({ name: "title" })],
  }),
  defineCollection({
    slug: WIDE,
    dbName: "cd_wide",
    fields: Array.from({ length: WIDE_FIELDS }, (_, at) => {
      const said = {
        name: `choice${at}`,
        label: `The choice numbered ${at}`,
        admin: { description: "A help text of some length. ".repeat(6) },
      };
      // A row of a table holds few columns of text on MySQL, and many numbers.
      return at < WIDE_CHOICES
        ? select({
            ...said,
            options: Array.from({ length: 30 }, (_each, of) => ({
              label: `Option ${of}`,
              value: `option-${of}`,
            })),
          })
        : number(said);
    }),
  }),
];
const singles = [
  defineSingle({
    slug: SETTINGS,
    fields: [
      text({ name: "siteName" }),
      text({ name: "secretKey", access: onlyAda }),
    ],
  }),
];
const fieldGroups = [
  defineFieldGroup({
    slug: CARD,
    fields: [
      text({ name: "heading" }),
      text({ name: "cardSecret", access: onlyAda }),
      text({ name: "cardHidden", admin: hidden }),
    ],
  }),
  defineFieldGroup({
    slug: QUOTE,
    fields: [text({ name: "line" }), text({ name: "said", access: onlyAda })],
  }),
];

interface Reader {
  readonly caller: RunCaller;
  readonly door: "local" | "site";
  readonly site: SiteHandles;
}

const READS: [string, string][] = [
  ["read", POSTS],
  ["read", AUTHORS],
  ["read", PLAIN],
  ["read", DRAFTED],
  ["read", WIDE],
  ["read", SETTINGS],
];

describe.each(getConfiguredTestDialects())(
  "describing a collection and a Single (%s)",
  dialect => {
    let t: TestNextly;
    let operations: OperationList;
    let signedIn: (id: string) => Promise<Reader>;
    let narrowKey: Reader;

    const local = (id: "ada" | "vi"): Reader => ({
      caller: localCaller(
        adapterOf(t),
        {
          kind: "person",
          person: {
            kind: "person",
            userId: id,
            email: `${id}@example.test`,
            name: id === "ada" ? "Ada" : "Vi",
            role: "",
            chosen: false,
          },
        },
        { collections, singles }
      ),
      door: "local",
      site: LOCAL_SITE,
    });

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        collections,
        singles,
        fieldGroups,
      });
      operations = await assembleOperationList({ core: CONTENT_OPERATIONS });
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      await account(t, "vi", "Vi", minute(2));
      await giveRole(t, "vi", await role(t, "cd-viewer", READS));
      const actorFor = siteActorFor(adapterOf(t));
      signedIn = async id => ({
        ...(await actorFor({
          kind: "cli",
          credential: {
            purpose: "cli-sign-in",
            userId: id,
            credentialId: `${id}-sign-in`,
          },
        } as unknown as Parameters<typeof actorFor>[0])),
        door: "site",
      });
      const keys = t.getService("apiKeyService") as unknown as {
        createApiKey(
          userId: string,
          input: Record<string, unknown>
        ): Promise<{ key: string }>;
      };
      const { key } = await keys.createApiKey("ada", {
        name: "narrow",
        tokenType: "role-based",
        roleId: await role(t, "cd-narrow", [["read", POSTS]]),
        expiresIn: "unlimited",
      });
      const made = await requireApiKeyAuth(
        new Request("http://localhost/admin/api/command", {
          headers: { authorization: `Bearer ${key}` },
        })
      );
      if (made === null || "statusCode" in made) throw new Error("no key");
      narrowKey = {
        ...(await actorFor({ kind: "api-key", key: made })),
        door: "site",
      };
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
    });

    const run = (
      { caller, door, site }: Reader,
      operation: string,
      input: unknown
    ) =>
      operations.run(
        { operation, input, door, caller },
        {
          activity: NO_ROWS,
          approval: { decide: () => Promise.resolve({ kind: "run" }) },
          site,
        }
      );

    async function describedTo(
      reader: Reader,
      input: Record<string, unknown>
    ): Promise<DescribeOutput> {
      const outcome = await run(reader, "content.describe", input);
      if (outcome.status !== "done") {
        throw new Error(`ended ${outcome.status}`, { cause: outcome.error });
      }
      return outcome.result as DescribeOutput;
    }

    async function refusalOf(reader: Reader, input: Record<string, unknown>) {
      const outcome = await run(reader, "content.describe", input);
      const { status, exitCode, result, error } = outcome;
      if (!NextlyError.is(error)) throw new Error(`ended ${status}`);
      const { code, publicMessage, publicData, statusCode } = error;
      return {
        status,
        exitCode,
        result,
        code,
        publicMessage,
        publicData,
        statusCode,
      };
    }

    const names = (described: DescribeOutput) =>
      described.fields.map(field => field.name);
    const field = (described: DescribeOutput, name: string) =>
      described.fields.find(each => each.name === name);

    /** What Vi must never see in any answer, whatever she asks. */
    const KEPT =
      /secretScore|hidden rating|byEntry|throwing|internal|\bpin\b|masked|quiet|aside|cardSecret|cardHidden|\bsaid\b|cd-vault|secretKey/i;

    describe.each([
      ["this machine", (id: "ada" | "vi") => Promise.resolve(local(id))],
      ["the site's door", (id: "ada" | "vi") => signedIn(id)],
    ] as const)("through %s", (_door, as) => {
      it("tells a person of the fields they may read, and names nothing else anywhere", async () => {
        const vi = await as("vi");
        const posts = await describedTo(vi, { collection: POSTS });
        expect(names(posts)).toEqual([
          "slug",
          "title",
          "body",
          "stars",
          "teaser",
          "orderBy",
          "author",
          "proof",
          "origin",
          "seo",
          "parts",
          "card",
          "zone",
        ]);
        expect(field(posts, "title")).toMatchObject({
          type: "text",
          label: "Headline",
          help: "Shown on the page.",
          required: true,
          translated: true,
        });
        // One address for every language, as its definition says.
        expect(field(posts, "slug")).not.toHaveProperty("translated");
        expect(field(posts, "card")?.type).toBe("fieldGroup");
        expect(field(posts, "body")).toMatchObject({ markdown: true });
        expect(field(posts, "orderBy")?.choices).toEqual([
          { value: "title", label: "By title" },
        ]);
        expect(field(posts, "stars")).not.toHaveProperty("help");
        expect(field(posts, "teaser")).not.toHaveProperty("label");
        expect(field(posts, "author")?.linksTo).toEqual([AUTHORS]);
        expect(field(posts, "proof")?.linksTo).toEqual([AUTHORS]);
        expect(field(posts, "origin")).not.toHaveProperty("linksTo");
        expect(field(posts, "origin")).not.toHaveProperty("help");
        expect(field(posts, "seo")?.holds).toEqual(["summary"]);
        expect(field(posts, "parts")).toMatchObject({
          many: true,
          holds: ["word"],
        });
        expect(field(posts, "card")?.holds).toEqual(["heading"]);
        expect(field(posts, "zone")?.accepts).toEqual([CARD, QUOTE]);
        const inside = [];
        for (const path of [
          "seo",
          "parts",
          "card",
          `zone.${CARD}`,
          `zone.${QUOTE}`,
        ]) {
          const opened = await describedTo(vi, {
            collection: POSTS,
            field: path,
          });
          inside.push([path, names(opened)]);
          expect(JSON.stringify(opened)).not.toMatch(KEPT);
        }
        expect(inside).toEqual([
          ["seo", ["summary"]],
          ["parts", ["word"]],
          ["card", ["heading"]],
          [`zone.${CARD}`, ["heading"]],
          [`zone.${QUOTE}`, ["line"]],
        ]);
        expect(JSON.stringify(posts)).not.toMatch(KEPT);
      });

      it("tells the owner of what the rules let them read, and of no hidden field", async () => {
        const posts = await describedTo(await as("ada"), { collection: POSTS });
        expect(names(posts)).toEqual(
          expect.arrayContaining(["secretScore", "masked"])
        );
        // The control for the words above: to her they name nothing kept.
        expect(field(posts, "stars")?.help).toContain("secretScore");
        expect(field(posts, "orderBy")?.choices).toHaveLength(3);
        expect(field(posts, "proof")?.linksTo).toEqual([AUTHORS, VAULT]);
        expect(field(posts, "seo")?.holds).toEqual(["summary", "score"]);
        expect(JSON.stringify(posts)).not.toMatch(
          /byEntry|throwing|internal|"pin"|quiet|cardHidden/
        );
      });

      it("marks what a list takes from this person, and nothing it refuses", async () => {
        for (const id of ["vi", "ada"] as const) {
          const reader = await as(id);
          const posts = await describedTo(reader, { collection: POSTS });
          for (const { name, filter, sort, holds, accepts } of posts.fields) {
            if (holds !== undefined || accepts !== undefined) continue;
            const filtered = await run(reader, "content.list", {
              collection: POSTS,
              where: JSON.stringify({ [name]: { exists: true } }),
            });
            const sorted = await run(reader, "content.list", {
              collection: POSTS,
              sort: name,
            });
            expect([name, filter === true, sort === true]).toEqual([
              name,
              filtered.status === "done",
              sorted.status === "done",
            ]);
          }
          // The control: the marks tell fields apart.
          expect(field(posts, "title")).toMatchObject({
            filter: true,
            sort: true,
          });
        }
        const ada = await describedTo(await as("ada"), { collection: POSTS });
        expect(field(ada, "masked")).not.toHaveProperty("sort");
      });

      it("refuses a path to a field left out as one to a field that isn't there", async () => {
        const vi = await as("vi");
        const answers = new Set<string>();
        for (const path of [
          "secretScore",
          "internal",
          "pin",
          "byEntry",
          "seo.score",
          "seo.quiet",
          `zone.${QUOTE}.said`,
          "nosuch",
          "seo.nosuch",
          "title.nosuch",
        ]) {
          answers.add(
            JSON.stringify(
              await refusalOf(vi, { collection: POSTS, field: path })
            ).replaceAll(path, "<path>")
          );
        }
        expect(answers.size).toBe(1);
        expect([...answers][0]).toContain("is not a field of");
      });

      it("refuses a collection one may not read as one the site doesn't have", async () => {
        const vi = await as("vi");
        const answers = [];
        for (const slug of [VAULT, "cd-nowhere"]) {
          answers.push(
            JSON.stringify(
              await refusalOf(vi, { collection: slug })
            ).replaceAll(slug, "<slug>")
          );
        }
        expect(answers[0]).toBe(answers[1]);
        const closed = await refusalOf(await as("ada"), { collection: CLOSED });
        expect(closed.publicMessage).toContain(`read-${CLOSED}`);
      });
    });

    it("says in every answer that something may be missing, and never that it is", async () => {
      const ada = local("ada");
      const vi = local("vi");
      const answers = [
        // Nothing is left out of the first.
        await describedTo(ada, { collection: AUTHORS }),
        await describedTo(vi, { collection: AUTHORS }),
        await describedTo(vi, { collection: POSTS }),
        await describedTo(vi, { collection: POSTS, field: "title" }),
        await describedTo(vi, { single: SETTINGS }),
      ];
      for (const answer of answers) expect(answer.note).toBe(MAY_LEAVE_OUT);
      expect(answers[1]).toEqual(answers[0]);
    });

    it("tells a key what the key may read, whatever its owner may", async () => {
      const posts = await describedTo(narrowKey, { collection: POSTS });
      // Ada's own rule lets her key's user pass; the key's collections are its own.
      expect(field(posts, "author")).not.toHaveProperty("linksTo");
      expect(JSON.stringify(posts)).not.toContain(VAULT);
      expect(
        (await refusalOf(narrowKey, { collection: AUTHORS })).publicMessage
      ).toContain(`read-${AUTHORS}`);
    });

    /**
     * What Vi and the narrow key are told while the collections' registry answers `slugs`, as it
     * does where a table could not be made or a migration is waiting.
     */
    async function whileRegistryLists(
      slugs: () => Promise<string[]>
    ): Promise<DescribeOutput[]> {
      const registry = t.getService("collectionRegistryService");
      const all = vi.spyOn(registry, "getAllSlugs").mockImplementation(slugs);
      try {
        return [
          await describedTo(local("vi"), { collection: POSTS }),
          await describedTo(await signedIn("vi"), { collection: POSTS }),
          await describedTo(narrowKey, { collection: POSTS }),
        ];
      } finally {
        all.mockRestore();
      }
    }

    it("keeps the name of a collection the site declares and the registry doesn't hold", async () => {
      const told = await whileRegistryLists(() =>
        Promise.resolve(
          collections.map(({ slug }) => slug).filter(slug => slug !== VAULT)
        )
      );
      for (const posts of told) {
        expect(field(posts, "origin")).not.toHaveProperty("help");
        expect(JSON.stringify(posts)).not.toContain(VAULT);
        // The control: a text that names nothing kept is told as ever.
        expect(field(posts, "title")?.help).toBe("Shown on the page.");
      }
    });

    it("tells no text at all while the registry can't be read", async () => {
      const told = await whileRegistryLists(() =>
        Promise.reject(new Error("the registry can't be read"))
      );
      for (const posts of told) {
        expect(names(posts)).toContain("origin");
        for (const each of posts.fields) {
          expect(each).not.toHaveProperty("help");
          expect(each).not.toHaveProperty("label");
          expect(each).not.toHaveProperty("choices");
        }
      }
    });

    it("says whether a change stays a draft, and in which languages the content is", async () => {
      const vi = local("vi");
      expect(await describedTo(vi, { collection: POSTS })).toMatchObject({
        kind: "collection",
        label: "Posts",
        publishes: true,
        languages: ["en", "de"],
        system: ["id", "status", "createdAt", "updatedAt"],
      });
      expect(await describedTo(vi, { collection: DRAFTED })).toMatchObject({
        publishes: true,
        keepsDrafts: true,
        languages: [],
      });
      expect(await describedTo(vi, { collection: PLAIN })).toMatchObject({
        publishes: true,
        keepsDrafts: false,
        languages: [],
      });
      const settings = await describedTo(vi, { single: SETTINGS });
      expect(settings).toMatchObject({
        kind: "single",
        publishes: false,
        system: ["id", "updatedAt"],
      });
      expect(names(settings)).toContain("siteName");
      expect(names(settings)).not.toContain("secretKey");
      // A Single is no list: nothing of it is filtered or sorted by.
      expect(JSON.stringify(settings)).not.toMatch(/"(filter|sort)"/);
    });

    it("keeps 300 fields to its size, naming every one, and gives one whole", async () => {
      const vi = local("vi");
      const wide = await describedTo(vi, { collection: WIDE });
      expect(JSON.stringify(wide).length).toBeLessThanOrEqual(DESCRIPTION_SIZE);
      expect(names(wide)).toEqual(
        expect.arrayContaining(
          Array.from({ length: WIDE_FIELDS }, (_, at) => `choice${at}`)
        )
      );
      expect(wide.shortened).toEqual(
        expect.arrayContaining(["help", "more choices"])
      );
      const one = await describedTo(vi, { collection: WIDE, field: "choice7" });
      expect(one.shortened).toBeUndefined();
      expect(one.fields).toHaveLength(1);
      expect(one.fields[0]?.choices).toHaveLength(30);
      expect(one.fields[0]).toMatchObject({ filter: true, sort: true });
    });

    it("changes nothing of its answer for a call that asks for trust", async () => {
      const asVisitor = await t.nextly.fields.describe({
        collection: POSTS,
        overrideAccess: true,
      });
      expect(asVisitor).toEqual({ kind: "no-such-source" });
      const asVi = await t.nextly.fields.describe({
        collection: POSTS,
        user: { id: "vi" },
        overrideAccess: true,
      });
      expect(asVi.kind).toBe("described");
      expect(JSON.stringify(asVi)).not.toMatch(KEPT);
    });
  }
);
