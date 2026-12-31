/**
 * A site for the content reads' tests, on any dialect: collections and Singles whose rules and
 * fields differ in the ways the reads must respect, the people and API keys that read them, and
 * each door they read through.
 */
import { grantPublic } from "../../../../__tests__/helpers/public-role";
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
  defineSingle,
  group,
  json,
  number,
  password,
  relationship,
  repeater,
  richText,
  text,
  textarea,
} from "../../../../config";
import {
  giveRole,
  role,
} from "../../../../domains/workflows/__tests__/helpers/step-harness";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { NO_ROWS } from "../../../__tests__/run-fixtures";
import type { OperationPlan } from "../../../definition";
import { assembleOperationList, type OperationList } from "../../../list";
import type { ApprovalDecider } from "../../../run/approval";
import { localCaller } from "../../../run/local-door";
import { LOCAL_SITE } from "../../../run/local-site";
import type {
  OperationRunOutcome,
  RunCaller,
  SiteHandles,
} from "../../../run/request";
import { CONTENT_OPERATIONS } from "../index";

/** Drafts, a field withheld from everyone but Ada and the editor, a hidden one and a password. */
export const POSTS = "cr-posts";
/** Each person reads their own entries alone, by its code rule. */
export const OWN = "cr-own";
/** 45 entries, made a minute apart. */
export const MANY = "cr-many";
/** Entries whose text passes a page's size. */
export const LONG = "cr-long";
/** Declared, and with no entry. */
export const NONE = "cr-none";
/** Read by the super-admin alone. */
export const PRIVATE = "cr-private";
export const TAGS = "cr-tags";
/** Its read hook drops the entries whose title says so from each page of a list. */
export const THINNED = "cr-thinned";
/** The same hook, on entries whose text passes a page's size. */
export const THINNED_LONG = "cr-thinned-long";
/** Its read hook turns each page of a list around, once it is read. */
export const TURNED = "cr-turned";
/** Its read hook adds an entry, titled `Added`, to each page of a list. */
export const ADDED = "cr-added";
/** Its `note` is shown on the entries that are open, and on no other. */
export const NOTED = "cr-noted";
/** Keeps no times, so its entries have no newest. */
export const UNDATED = "cr-undated";
/** Its code rule lets no one but a super-admin read it, whatever they hold. */
export const SEALED = "cr-sealed";
/** Closed to super-admins, whom no permission on it is given. */
export const CLOSED = "cr-closed";
/** In two languages, and keeps a change of a published entry as a draft. */
export const NEWS = "cr-news";
/** Keeps drafts too: read by anybody, and by a user their own entries alone. */
export const LETTERS = "cr-letters";
export const SETTINGS = "cr-settings";
/** A Single that keeps a change as a draft. */
export const BANNER = "cr-banner";
/** The same, which nobody has opened. */
export const BLANK = "cr-blank";
/** Two more nobody has opened. */
export const FRESH = ["cr-fresh-one", "cr-fresh-two"] as const;
/** As the news, with a field needed before publishing and a hidden one in a group. */
export const PAPERS = "cr-papers";
/** Texts at every depth, one of them kept from the editor; a change waits as a draft. */
export const TEXTS = "cr-texts";
/** With a required field whose default the owner alone may give. */
export const SIGNED = "cr-signed";
/** With a `name`, which a new entry's required title and its address are made from. */
export const NAMED = "cr-named";
/** Draft and published, and no version of either is kept. */
export const LOOSE = "cr-loose";
/** A change waits as a draft, and one version alone is kept. */
export const BRIEF = "cr-brief";
/** The same, with a text at every depth and a plain one. */
export const WAITING = "cr-waiting";
/** Keeps three versions. */
export const THREE = "cr-three";
/** In two languages, German read by Ada alone, with two versions kept. */
export const TONGUES = "cr-tongues";
/** Its own hook publishes whatever is saved. */
export const EAGER = "cr-eager";
/** A Single nobody has opened, so it has no document. */
export const UNOPENED = "cr-unopened";

/** Lexical JSON for one heading and one paragraph. */
export function richTextOf(heading: string, paragraph: string) {
  const textNode = (value: string) => ({
    type: "text",
    version: 1,
    text: value,
    format: 0,
    detail: 0,
    mode: "normal",
    style: "",
  });
  const block = { direction: "ltr", format: "", indent: 0, version: 1 };
  return {
    root: {
      ...block,
      type: "root",
      children: [
        {
          ...block,
          type: "heading",
          tag: "h2",
          children: [textNode(heading)],
        },
        { ...block, type: "paragraph", children: [textNode(paragraph)] },
      ],
    },
  };
}

type Asker = { user: { id: string } | null };
/** Withheld from everyone but the two who may read it. */
const secret = () =>
  text({
    name: "secret",
    access: { read: ({ user }) => user?.id === "ada" || user?.id === "ed" },
  });

/** Shown to the same two, through a hook that may change it. */
const masked = () =>
  text({
    name: "masked",
    access: { read: ({ user }) => user?.id === "ada" || user?.id === "ed" },
    hooks: { afterRead: [({ value }) => value] },
  });

/** The rows of a page but those whose title says they are dropped. */
const withoutDropped = (rows: object[]) =>
  rows.filter(
    row => !String((row as { title?: unknown }).title).endsWith("dropped")
  );

/** Hands back each page of a list as `change` makes it; one entry read alone is kept. */
const changesPages = (change: (rows: object[]) => object[]) => ({
  afterRead: [
    ({ data }: { data?: unknown }) =>
      Array.isArray(data) ? change(data as object[]) : data,
  ],
});

const collections = [
  defineCollection({
    slug: POSTS,
    dbName: "cr_posts",
    status: true,
    fields: [
      text({ name: "title" }),
      richText({ name: "body" }),
      number({ name: "stars" }),
      secret(),
      text({ name: "internal", admin: { hidden: true } }),
      password({ name: "pin" }),
      relationship({ name: "tag", relationTo: TAGS }),
      group({
        name: "seo",
        fields: [
          richText({ name: "intro" }),
          text({ name: "quiet", admin: { hidden: true } }),
        ],
      }),
      repeater({ name: "parts", fields: [richText({ name: "words" })] }),
    ],
  }),
  defineCollection({
    slug: OWN,
    dbName: "cr_own",
    access: {
      read: ({ user }: Asker) => ({ author: { equals: user?.id ?? "" } }),
    },
    fields: [text({ name: "title" }), text({ name: "author" })],
  }),
  defineCollection({
    slug: MANY,
    dbName: "cr_many",
    fields: [text({ name: "title" }), text({ name: "kind" })],
  }),
  defineCollection({
    slug: LONG,
    dbName: "cr_long",
    fields: [
      text({ name: "title" }),
      textarea({ name: "words" }),
      textarea({ name: "rest" }),
    ],
  }),
  defineCollection({
    slug: NONE,
    dbName: "cr_none",
    fields: [
      text({ name: "title" }),
      number({ name: "stars" }),
      secret(),
      masked(),
    ],
  }),
  defineCollection({
    slug: THINNED,
    dbName: "cr_thinned",
    hooks: changesPages(withoutDropped),
    fields: [text({ name: "title" })],
  }),
  defineCollection({
    slug: THINNED_LONG,
    dbName: "cr_thinned_long",
    hooks: changesPages(withoutDropped),
    fields: [text({ name: "title" }), textarea({ name: "words" })],
  }),
  defineCollection({
    slug: TURNED,
    dbName: "cr_turned",
    hooks: changesPages(rows => [...rows].reverse()),
    fields: [text({ name: "title" }), textarea({ name: "words" })],
  }),
  defineCollection({
    slug: ADDED,
    dbName: "cr_added",
    hooks: changesPages(rows =>
      rows.length === 0
        ? rows
        : [{ ...rows[0], id: "added", title: "Added" }, ...rows]
    ),
    fields: [text({ name: "title" }), textarea({ name: "words" })],
  }),
  defineCollection({
    slug: NOTED,
    dbName: "cr_noted",
    fields: [
      text({ name: "title" }),
      textarea({ name: "words" }),
      text({ name: "kind" }),
      text({
        name: "note",
        access: { read: ({ data }) => data?.kind === "open" },
      }),
      secret(),
      masked(),
      text({ name: "internal", admin: { hidden: true } }),
    ],
  }),
  defineCollection({
    slug: PRIVATE,
    dbName: "cr_private",
    fields: [text({ name: "title" })],
  }),
  defineCollection({
    slug: SEALED,
    dbName: "cr_sealed",
    access: { read: () => false },
    fields: [text({ name: "title" })],
  }),
  defineCollection({
    slug: CLOSED,
    dbName: "cr_closed",
    closedToSuperAdmin: true,
    fields: [text({ name: "title" })],
  }),
  defineCollection({
    slug: UNDATED,
    dbName: "cr_undated",
    timestamps: false,
    fields: [text({ name: "title" })],
  }),
  defineCollection({
    slug: NEWS,
    dbName: "cr_news",
    status: true,
    localized: true,
    versions: { drafts: true },
    fields: [
      text({ name: "title", localized: true }),
      richText({ name: "body", localized: true }),
      number({ name: "stars" }),
      text({
        name: "secret",
        access: { read: ({ user }) => user?.id === "ada" },
      }),
    ],
  }),
  defineCollection({
    slug: LETTERS,
    dbName: "cr_letters",
    status: true,
    versions: { drafts: true },
    access: {
      read: ({ user }: Asker) =>
        user === null || user === undefined
          ? true
          : { author: { equals: user.id } },
    },
    fields: [text({ name: "title" }), text({ name: "author" })],
  }),
  defineCollection({
    slug: PAPERS,
    dbName: "cr_papers",
    status: true,
    localized: true,
    versions: { drafts: true },
    fields: [
      text({ name: "title", localized: true }),
      richText({ name: "body", localized: true }),
      number({ name: "stars" }),
      text({
        name: "secret",
        access: { read: ({ user }) => user?.id === "ada" },
      }),
      text({ name: "summary", required: true, localized: true }),
      group({
        name: "seo",
        fields: [
          text({ name: "line" }),
          text({ name: "quiet", admin: { hidden: true } }),
        ],
      }),
    ],
  }),
  defineCollection({
    slug: SIGNED,
    dbName: "cr_signed",
    status: true,
    fields: [
      text({ name: "title" }),
      text({
        name: "approval",
        required: true,
        defaultValue: "granted",
        access: { create: ({ user }) => user?.id === "ada" },
      }),
      text({ name: "kind", required: true, defaultValue: "note" }),
    ],
  }),
  defineCollection({
    slug: NAMED,
    dbName: "cr_named",
    status: true,
    fields: [
      text({ name: "name" }),
      text({ name: "title", required: true }),
      text({ name: "slug" }),
    ],
  }),
  defineCollection({
    slug: TEXTS,
    dbName: "cr_texts",
    status: true,
    versions: { drafts: true },
    fields: [
      text({ name: "title" }),
      richText({ name: "body" }),
      text({ name: "summary", required: true }),
      text({ name: "kind", required: true, defaultValue: "note" }),
      text({
        name: "filedBy",
        defaultValue: "the desk",
        access: { read: ({ user }) => user?.id === "ada" },
      }),
      text({
        name: "shelf",
        defaultValue: "low",
        admin: { hidden: true },
      }),
      richText({
        name: "memo",
        access: { read: ({ user }) => user?.id === "ada" },
      }),
      group({
        name: "seo",
        fields: [richText({ name: "intro" }), text({ name: "line" })],
      }),
      repeater({ name: "parts", fields: [richText({ name: "words" })] }),
    ],
  }),
  defineCollection({
    slug: LOOSE,
    dbName: "cr_loose",
    status: true,
    versions: false,
    fields: [
      text({ name: "title" }),
      richText({ name: "body" }),
      richText({ name: "aside" }),
      repeater({ name: "parts", fields: [richText({ name: "words" })] }),
    ],
  }),
  defineCollection({
    slug: BRIEF,
    dbName: "cr_brief",
    status: true,
    versions: { drafts: true, maxPerDoc: 1 },
    fields: [text({ name: "title" }), richText({ name: "body" })],
  }),
  defineCollection({
    slug: WAITING,
    dbName: "cr_waiting",
    status: true,
    versions: { drafts: true, maxPerDoc: 1 },
    fields: [
      text({ name: "title" }),
      textarea({ name: "notes" }),
      json({ name: "raw" }),
      richText({ name: "body" }),
      group({
        name: "seo",
        fields: [richText({ name: "intro" }), text({ name: "line" })],
      }),
      repeater({ name: "parts", fields: [richText({ name: "words" })] }),
    ],
  }),
  defineCollection({
    slug: THREE,
    dbName: "cr_three",
    status: true,
    versions: { drafts: true, maxPerDoc: 3 },
    fields: [text({ name: "title" }), richText({ name: "body" })],
  }),
  defineCollection({
    slug: TONGUES,
    dbName: "cr_tongues",
    status: true,
    localized: true,
    versions: { drafts: true, maxPerDoc: 2 },
    access: {
      read: ({ user, locale }) => user?.id === "ada" || locale !== "de",
    },
    fields: [
      text({ name: "title", localized: true }),
      richText({ name: "body", localized: true }),
    ],
  }),
  defineCollection({
    slug: EAGER,
    dbName: "cr_eager",
    status: true,
    versions: { drafts: true },
    hooks: {
      beforeChange: [
        ({ data }: { data?: object }) => ({ ...data, status: "published" }),
      ],
    } as never,
    fields: [text({ name: "title" })],
  }),
  defineCollection({
    slug: TAGS,
    dbName: "cr_tags",
    fields: [text({ name: "title" })],
  }),
];

const singles = [
  defineSingle({
    slug: SETTINGS,
    fields: [
      text({ name: "siteName" }),
      secret(),
      text({ name: "internal", admin: { hidden: true } }),
    ],
  }),
  defineSingle({
    slug: BANNER,
    status: true,
    versions: { drafts: true },
    fields: [text({ name: "headline" })],
  }),
  defineSingle({
    slug: BLANK,
    status: true,
    versions: { drafts: true },
    fields: [text({ name: "headline" })],
  }),
  ...FRESH.map(slug =>
    defineSingle({
      slug,
      status: true,
      versions: { drafts: true },
      fields: [text({ name: "headline" })],
    })
  ),
  defineSingle({ slug: UNOPENED, fields: [text({ name: "siteName" })] }),
];

/** Approval rules that let every run go ahead: these tests are about what a read shows. */
const EVERY_RUN: ApprovalDecider = {
  decide: () => Promise.resolve({ kind: "run" }),
};

/** Who a run acts as, through which door, with that door's handle to the site. */
export interface Reader {
  readonly caller: RunCaller;
  readonly door: "local" | "site" | "chat";
  readonly site: SiteHandles;
  /** Whether the request says that it was made at a terminal. */
  readonly atTerminal?: boolean;
  /** Whether the door says that an agent makes the run. */
  readonly byAgent?: boolean;
}

/** The site, and how to read it. */
export interface ContentSite {
  readonly t: TestNextly;
  readonly operations: OperationList;
  /** Who asks at a terminal here: `ada` the super-admin, `ed` the editor, `vi` the viewer. */
  local(id: keyof typeof NAMES): Reader;
  /** The same person, signed in, through the site's door. */
  signedIn(id: keyof typeof NAMES): Promise<Reader>;
  /** An agent's pass made from that sign-in, through the same door. */
  agentPass(id: keyof typeof NAMES): Promise<Reader>;
  /** A key of Ed's holding only `grants`, or of Ada's holding all she does, through that door. */
  key(
    name: string,
    grants: [string, string][] | "all of Ada's"
  ): Promise<Reader>;
  /** A run as `reader`. */
  run(
    reader: Reader,
    operation: `content.${"list" | "get" | "create" | "update"}`,
    input: unknown,
    more?: {
      readonly dryRun?: boolean;
      readonly approval?: ApprovalDecider;
      /** What the person answers a question of the run; yes where they are at a terminal. */
      readonly confirm?: (plan: OperationPlan) => Promise<boolean>;
      /** Another list than core's own. */
      readonly operations?: OperationList;
    }
  ): Promise<OperationRunOutcome>;
  destroy(): Promise<void>;
}

const NAMES = { ada: "Ada", ed: "Ed", vi: "Vi" } as const;

/** What the editor and the viewer both hold: the difference between them is what they may change. */
const READS: [string, string][] = [
  ["read", POSTS],
  ["read", OWN],
  ["read", MANY],
  ["read", LONG],
  ["read", NONE],
  ["read", THINNED],
  ["read", THINNED_LONG],
  ["read", TURNED],
  ["read", ADDED],
  ["read", NOTED],
  ["read", NEWS],
  ["read", PAPERS],
  ["read", TEXTS],
  ["read", LOOSE],
  ["read", BRIEF],
  ["read", WAITING],
  ["read", THREE],
  ["read", TONGUES],
  ["read", LETTERS],
  ["read", BANNER],
  ["read", SETTINGS],
  ["read", UNOPENED],
];

/** The site on `dialect`, with its people and no entries. */
export async function contentSite(dialect: TestDialect): Promise<ContentSite> {
  const t = await createTestNextly({
    dialect,
    // The Public role, whose right to read is what a visitor reads by.
    seedPublic: true,
    localization: { locales: ["en", "de"], defaultLocale: "en" },
    collections,
    singles,
  });
  const operations = await assembleOperationList({ core: CONTENT_OPERATIONS });
  await account(t, "ada", NAMES.ada, minute(1));
  await makeSuperAdmin(t, "ada");
  await account(t, "ed", NAMES.ed, minute(2));
  await giveRole(
    t,
    "ed",
    await role(t, "content-editor", [
      ...READS,
      // Held, and refused all the same by the collection's own rule.
      ["read", SEALED],
      ["update", POSTS],
      ["create", POSTS],
      ["publish", POSTS],
      ["update", NEWS],
      ["publish", NEWS],
      ["update", LETTERS],
      ["update", BANNER],
      ["create", PAPERS],
      ["update", PAPERS],
      ["read", SIGNED],
      ["create", SIGNED],
      ["read", NAMED],
      ["create", NAMED],
      ["create", TEXTS],
      ["update", TEXTS],
      ["create", LOOSE],
      ["update", LOOSE],
      ["update", BRIEF],
      ["update", WAITING],
      ["update", THREE],
      ["update", TONGUES],
      ["create", MANY],
      ["update", MANY],
      ["create", EAGER],
      ["update", EAGER],
      ["read", EAGER],
      ["read", BLANK],
      ["update", BLANK],
      ["update", UNOPENED],
      ...FRESH.flatMap((slug): [string, string][] => [
        ["read", slug],
        ["update", slug],
      ]),
    ])
  );
  await account(t, "vi", NAMES.vi, minute(3));
  await giveRole(t, "vi", await role(t, "content-viewer", READS));
  await grantPublic(t, [`read-${LETTERS}`]);
  const actorFor = siteActorFor(adapterOf(t));

  return {
    t,
    operations,
    local: id => ({
      caller: localCaller(
        adapterOf(t),
        {
          kind: "person",
          person: {
            kind: "person",
            userId: id,
            email: `${id}@example.test`,
            name: NAMES[id],
            role: "",
            chosen: false,
          },
        },
        { collections, singles }
      ),
      door: "local",
      site: LOCAL_SITE,
      atTerminal: true,
    }),
    agentPass: async id => ({
      ...(await actorFor({
        kind: "cli",
        credential: {
          purpose: "agent-pass",
          userId: id,
          credentialId: `${id}-agent-pass`,
          agentName: "Coding tool",
        },
      } as unknown as Parameters<typeof actorFor>[0])),
      door: "site",
      byAgent: true,
    }),
    signedIn: async id => ({
      ...(await actorFor({
        kind: "cli",
        credential: {
          purpose: "cli-sign-in",
          userId: id,
          credentialId: `${id}-sign-in`,
        },
      } as unknown as Parameters<typeof actorFor>[0])),
      door: "site",
    }),
    key: async (name, grants) => {
      const service = t.getService("apiKeyService") as unknown as {
        createApiKey: (
          userId: string,
          input: Record<string, unknown>
        ) => Promise<{ key: string }>;
      };
      const whole = grants === "all of Ada's";
      const made = await service.createApiKey(whole ? "ada" : "ed", {
        name,
        expiresIn: "unlimited",
        ...(whole
          ? { tokenType: "full-access" }
          : {
              tokenType: "role-based",
              roleId: await role(t, name, grants),
            }),
      });
      const key = await requireApiKeyAuth(
        new Request("http://localhost/admin/api/command", {
          headers: { authorization: `Bearer ${made.key}` },
        })
      );
      if (key === null || "statusCode" in key) throw new Error("no key");
      return { ...(await actorFor({ kind: "api-key", key })), door: "site" };
    },
    run: (
      { caller, door, site, atTerminal, byAgent },
      operation,
      input,
      more = {}
    ) =>
      (more.operations ?? operations).run(
        {
          operation,
          input,
          door,
          caller,
          ...(more.dryRun === true ? { dryRun: true } : {}),
          ...(atTerminal === undefined ? {} : { atTerminal }),
          ...(byAgent === undefined ? {} : { byAgent }),
        },
        {
          activity: NO_ROWS,
          approval: more.approval ?? EVERY_RUN,
          site,
          ...(atTerminal === true
            ? { confirm: more.confirm ?? (() => Promise.resolve(true)) }
            : {}),
        }
      ),
    destroy: () => t.destroy(),
  };
}

/** What a test makes of an entry: its values, stored as trusted code stores them. */
export async function made(
  { t }: ContentSite,
  collection: string,
  data: Record<string, unknown>
): Promise<string> {
  const { item } = await t.nextly.create({ collection, data });
  return String((item as { id: unknown }).id);
}
