/**
 * A save held over a waiting change saves a form sent back as it was read. A group is stored whole,
 * so a form names every field in it, those its writer may not change too, and is saved with them.
 * To somebody who is shown the waiting change, a new value in a field they may not change is
 * refused.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { grantPublic } from "../../../__tests__/helpers/public-role";
import { recordStatements } from "../../../__tests__/helpers/record-statements";
import { apiKeyScope } from "../../../auth/authenticated-scope";
import {
  checkbox,
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  group,
  relationship,
  repeater,
  text,
} from "../../../config";
import type { PluginDefinition } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";

type Doc = Record<string, unknown>;

const PAGES = "heldform_pages";
const NOTES = "heldform_notes";
/** Pages where the field beside them says who reads a field. */
const SHOWN = "heldform_shown";
/** Pages a read rule limits to those that name who reads. */
const OWN = "heldform_own";
/** Pages anybody may read and update. */
const OPEN = "heldform_open";
/** The same, keeping no drafts. */
const UNDRAFTED = "heldform_undrafted";
const MEMBER = "members:member";
/** A plugin that defines a kind of person who is no user of the site. */
const membersPlugin = {
  name: "members",
  version: "1.0.0",
  nextly: "*",
  contributes: {
    principals: [
      {
        name: "member",
        attributes: {},
        resolve: async () => null,
        lookup: async (id: string) => ({ id, attributes: {} }),
      },
    ],
  },
} as unknown as PluginDefinition;
const OWNER = "heldform-owner";
const EDITOR = "heldform-editor";
/** May update and publish the pages, and not read them. */
const UNREADING = "heldform-unreading";
/** May read and publish a page of their own, and not change it. */
const PUBLISHING = "heldform-publishing";
const ACTIONS = ["read", "update", "publish"] as const;

/** What the live entry and the waiting change hold in each field of the owner's, and values neither does. */
const LIVE = "value-live";
const WAITING = "value-waiting";
const VALUES = [LIVE, WAITING, "value-sent", null];

let current: TestNextly | undefined;
/** How often a read rule was asked. */
let asked = 0;
/** How often the read rule of the pages anybody may read was asked. */
let entryAsked = 0;
/** How often the read rule that asks the site itself was asked about the editor, and answered. */
let ownAsked = 0;
/**
 * The statements an editor's save sends on SQLite, by storage: of a page nothing waits over, and of
 * one the owner's change waits over. A change here is a change of what every such save costs.
 */
const STATEMENTS: Record<
  "apart" | "together",
  { alone: number; waiting: number }
> = {
  apart: { alone: 53, waiting: 49 },
  together: { alone: 49, waiting: 44 },
};
/** What somebody else does once a save's field rules have been asked, before it writes; once. */
let meanwhile: (() => Promise<void>) | undefined;
/** The pool size the run was started with, put back after each case. */
const CALLERS_POOL_MAX = process.env.DB_POOL_MAX;
afterEach(async () => {
  const instance = current;
  current = undefined;
  meanwhile = undefined;
  if (CALLERS_POOL_MAX === undefined) delete process.env.DB_POOL_MAX;
  else process.env.DB_POOL_MAX = CALLERS_POOL_MAX;
  // Bounded: a save left waiting for a connection must not hold the file.
  if (instance) await within(instance.destroy());
});

/** `work`, or a rejection once it has not settled for 20 seconds. */
function within<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("did not settle")), 20_000);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const isOwner = ({ user }: { user?: { id?: string } | null }) =>
  user?.id === OWNER;
const ownersOnly = {
  read: (args: { user?: { id?: string } | null }) => {
    asked += 1;
    return isOwner(args);
  },
  update: isOwner,
};
const shared = (name: string, access?: Doc) =>
  text({ name, localized: false, ...(access ? { access } : {}) } as never);

/** Whether the field beside it is shown to everybody. */
const shown = () => checkbox({ name: "shown", localized: false } as never);
const whereShown = {
  read: ({ user, data }: { user?: { id?: string }; data?: Doc }) =>
    isOwner({ user }) || data?.shown === true,
  update: isOwner,
};

const whereNotPrivate = ({
  user,
  data,
}: {
  user?: { id?: string };
  data?: Doc;
}) => isOwner({ user }) || data?.kind === "public";

/** On a title: runs `meanwhile` once a save's field rules have been asked, before it writes. */
const letOthersIn = {
  beforeValidate: [
    async ({ value }: { value?: unknown }) => {
      const act = meanwhile;
      meanwhile = undefined;
      await act?.();
      return value;
    },
  ],
};

/** The holder's fields at `value`, in a group and each kind of container a group can hold. */
const holding = (value: string, related: string): Doc => ({
  note: "a note",
  seen: value,
  owned: value,
  related,
  deep: { note: "a note", owned: value },
  card: { note: "a note", owned: value },
  guests: [{ note: "a note" }, { note: "another" }],
  fixed: { note: "a note", owned: value },
  fixedRows: [{ note: "a note", owned: value }],
  fixedCard: { note: "a note", owned: value },
  fixedCards: [{ note: "a note", owned: value }],
  fixedDeep: { note: "a note", card: { note: "a note", owned: value } },
  fixedDeepRows: [{ note: "a note", card: { note: "a note", owned: value } }],
  byKind: { kind: "private", owned: value },
  kinds: [
    { kind: "private", owned: value },
    { kind: "public", owned: "for all" },
  ],
});

interface Site {
  t: TestNextly;
  h: CollectionsHandler;
  /** The note a relationship names at each value. */
  notes: ReadonlyMap<unknown, string | null>;
}

async function boot(
  dialect: TestDialect,
  perLanguageStorage: boolean,
  pool?: number
): Promise<Site> {
  // Read as the site starts.
  if (pool !== undefined) process.env.DB_POOL_MAX = String(pool);
  current = await createTestNextly({
    dialect,
    perLanguageStorage,
    plugins: [membersPlugin],
    seedPublic: true,
    localization: { locales: ["en", "de"], defaultLocale: "en" },
    fieldGroups: [
      defineFieldGroup({
        slug: "heldformcard",
        fields: [shared("note"), shared("owned", ownersOnly)],
      }),
      defineFieldGroup({
        slug: "heldformshown",
        fields: [shown(), shared("owned", whereShown)],
      }),
    ],
    collections: [
      defineCollection({ slug: NOTES, fields: [text({ name: "title" })] }),
      defineCollection({
        slug: OWN,
        status: true,
        versions: { drafts: true },
        access: {
          read: async ({ user }: { user?: { id?: string } }) => {
            // Asks the site itself, on whatever connection it finds.
            await current!.nextly.count({
              collection: NOTES,
              overrideAccess: true,
            } as never);
            if (user?.id === EDITOR) ownAsked += 1;
            return isOwner({ user }) || { who: { equals: user?.id ?? "" } };
          },
        } as never,
        fields: [
          text({ name: "title" }),
          text({ name: "who" }),
          group({
            name: "holder",
            fields: [shared("note"), shared("seen", { update: isOwner })],
          }),
        ],
      }),
      ...[OPEN, UNDRAFTED].map(slug =>
        defineCollection({
          slug,
          ...(slug === OPEN
            ? { status: true, versions: { drafts: true } }
            : {}),
          access: {
            read: () => {
              entryAsked += 1;
              return true;
            },
            update: () => true,
          },
          fields: [
            text({ name: "title", hooks: letOthersIn } as never),
            text({ name: "who" }),
            group({
              name: "holder",
              fields: [shared("note"), shared("seen", { update: isOwner })],
            }),
          ],
        } as never)
      ),
      defineCollection({
        slug: SHOWN,
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title", localized: true }),
          group({
            name: "plain",
            fields: [shown(), shared("owned", whereShown)],
          }),
          group({
            name: "holder",
            fields: [
              fieldGroup({ name: "card", component: "heldformshown" } as never),
            ],
          }),
          group({
            name: "said",
            fields: [
              shown(),
              text({
                name: "owned",
                localized: true,
                access: whereShown,
              } as never),
            ],
          }),
        ],
      }),
      defineCollection({
        slug: PAGES,
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({
            name: "title",
            localized: true,
            hooks: letOthersIn,
          } as never),
          group({
            name: "holder",
            fields: [
              shared("note"),
              shared("seen", { update: isOwner }),
              shared("owned", ownersOnly),
              relationship({
                name: "related",
                relationTo: NOTES,
                access: ownersOnly,
              } as never),
              group({
                name: "deep",
                fields: [shared("note"), shared("owned", ownersOnly)],
              }),
              fieldGroup({ name: "card", component: "heldformcard" } as never),
              // The owner's whole, its number of rows too.
              repeater({
                name: "guests",
                access: ownersOnly,
                fields: [shared("note")],
              } as never),
              // Seen but not changeable, with a field inside it that is not seen.
              group({
                name: "fixed",
                access: { update: isOwner },
                fields: [
                  shared("note"),
                  shared("owned", { read: ownersOnly.read }),
                ],
              } as never),
              repeater({
                name: "fixedRows",
                access: { update: isOwner },
                fields: [shared("note"), shared("owned", ownersOnly)],
              } as never),
              // A field group inside them, which a draft names by its type.
              group({
                name: "fixedDeep",
                access: { update: isOwner },
                fields: [
                  shared("note"),
                  fieldGroup({
                    name: "card",
                    component: "heldformcard",
                  } as never),
                ],
              } as never),
              repeater({
                name: "fixedDeepRows",
                access: { update: isOwner },
                fields: [
                  shared("note"),
                  fieldGroup({
                    name: "card",
                    component: "heldformcard",
                  } as never),
                ],
              } as never),
              fieldGroup({
                name: "fixedCard",
                component: "heldformcard",
                access: { update: isOwner },
              } as never),
              fieldGroup({
                name: "fixedCards",
                component: "heldformcard",
                repeatable: true,
                access: { update: isOwner },
              } as never),
              // Read for what the field beside it says.
              group({
                name: "byKind",
                fields: [
                  shared("kind"),
                  shared("owned", { read: whereNotPrivate, update: isOwner }),
                ],
              }),
              repeater({
                name: "kinds",
                access: { update: isOwner },
                fields: [
                  shared("kind"),
                  shared("owned", { read: whereNotPrivate }),
                ],
              } as never),
            ],
          }),
          group({
            name: "said",
            fields: [
              shared("note"),
              text({
                name: "owned",
                localized: true,
                access: ownersOnly,
              } as never),
            ],
          }),
        ],
      }),
    ],
  });
  for (const id of [OWNER, EDITOR]) {
    await userWhoMay(current, id, "read", [
      PAGES,
      SHOWN,
      OWN,
      OPEN,
      UNDRAFTED,
      NOTES,
    ]);
    for (const action of ["update", "publish"]) {
      await grantTo(current, id, action, [PAGES, SHOWN, OWN, OPEN, UNDRAFTED]);
    }
  }
  await userWhoMay(current, PUBLISHING, "read", [OWN]);
  await grantTo(current, PUBLISHING, "publish", [OWN]);
  await userWhoMay(current, UNREADING, "update", [PAGES, OWN]);
  await grantTo(current, UNREADING, "publish", [PAGES]);
  // A visitor holds what the Public role does, which the rules then narrow.
  await grantPublic(current, [`read-${OPEN}`, `update-${OPEN}`]);
  const notes = new Map<unknown, string | null>([[null, null]]);
  for (const value of VALUES) {
    if (value !== null)
      notes.set(value, await create(current, NOTES, { title: value }));
  }
  return {
    t: current,
    h: current.getService("collectionsHandler") as CollectionsHandler,
    notes,
  };
}

async function create(
  t: TestNextly,
  collection: string,
  data: Doc
): Promise<string> {
  const made = (await t.nextly.create({
    collection,
    data,
    overrideAccess: true,
  } as never)) as unknown as { item: { id: string | number } };
  return String(made.item.id);
}

/**
 * A published page at the live values with a change waiting over it: the owner's, of every value,
 * or the editor's own, of the title alone.
 */
async function pageWithAWaitingChange(
  { t, notes }: Site,
  by: typeof OWNER | typeof EDITOR = OWNER,
  also: (holder: Doc) => Doc = holder => holder
): Promise<string> {
  const id = await create(t, PAGES, {
    title: "A page",
    status: "published",
    holder: holding(LIVE, notes.get(LIVE)!),
    said: { note: "a note", owned: LIVE },
  });
  const { holder, said } = await read(t, id, OWNER);
  // The same rows and instances, each value another.
  const changed = JSON.parse(
    JSON.stringify({ holder, said })
      .replaceAll(LIVE, WAITING)
      .replaceAll(notes.get(LIVE)!, notes.get(WAITING)!)
  ) as Doc;
  await t.nextly.update({
    collection: PAGES,
    id,
    data: {
      ...(by === OWNER
        ? { ...changed, holder: also(changed.holder as Doc) }
        : { title: "Their title" }),
      _overwrite: true,
    },
    ...as(by),
  } as never);
  return id;
}

/** A published page of `who`'s at the live value, the owner's change of it waiting where `waits`. */
async function ownPage(
  t: TestNextly,
  who: string,
  { waits, collection = OWN }: { waits: boolean; collection?: string } = {
    waits: true,
  }
): Promise<string> {
  const id = await create(t, collection, {
    title: "A page",
    who,
    status: "published",
    holder: { note: "a note", seen: LIVE },
  });
  if (!waits) return id;
  await t.nextly.update({
    collection,
    id,
    data: { holder: { note: "a note", seen: WAITING }, _overwrite: true },
    ...as(OWNER),
  } as never);
  return id;
}

/** The page with its waiting change, as `who` reads it, or whole. */
async function read(t: TestNextly, id: string, who?: string): Promise<Doc> {
  return JSON.parse(
    JSON.stringify(
      await t.nextly.findByID({
        collection: PAGES,
        id,
        draft: true,
        depth: 0,
        ...(who === undefined
          ? { overrideAccess: true }
          : { overrideAccess: false, user: { id: who } }),
      } as never)
    )
  ) as Doc;
}

/** The form as the editor read it, with `value` in the field at `path`, in each row of a list. */
function sending(form: Doc, path: string, value: unknown): Doc {
  const [field, ...steps] = path.split(".") as [string, ...string[]];
  const put = (at: unknown, [step, ...rest]: string[]): unknown => {
    if (step === undefined) return value;
    if (Array.isArray(at)) return at.map(row => put(row, [step, ...rest]));
    const record = at as Doc;
    return { ...record, [step]: put(record[step], rest) };
  };
  return { [field]: put(form[field], steps) };
}

/** What a caller is told: the answer, or the refusal, without what names one entry or moment. */
async function told(work: Promise<unknown>): Promise<string> {
  const answer = await work.catch((error: unknown) => {
    const { statusCode, publicData } = error as Doc;
    return { statusCode, publicData };
  });
  return JSON.stringify(answer)
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID")
    .replace(/\d{4}-\d\d-\d\d[T ][\d:.]+Z?/g, "AT")
    .replace(/"(_rev|slug)":"[^"]*"/g, '"$1":""');
}

const RECORDS = ["nextly_versions", "nextly_events", "activity_log"];

/** Every version, event and activity row recorded during `work`. */
async function recordedBy(
  t: TestNextly,
  work: () => Promise<unknown>
): Promise<Record<string, Doc[]>> {
  const rows = async (table: string) => await t.adapter.select<Doc>(table, {});
  const before = new Map<string, Set<unknown>>();
  for (const table of RECORDS) {
    before.set(table, new Set((await rows(table)).map(row => row.id)));
  }
  await work();
  const added: Record<string, Doc[]> = {};
  for (const table of RECORDS) {
    added[table] = (await rows(table)).filter(
      row => !before.get(table)!.has(row.id)
    );
  }
  return added;
}

const as = (id: string) => ({ overrideAccess: false, user: { id } });
/** An API key's scope holding `actions` on the pages a read rule limits. */
const keyFor = (actions: readonly string[]) =>
  apiKeyScope(
    actions.map(action => ({
      slug: `${action}-${OWN}`,
      action,
      resource: OWN,
    }))
  );
const keyOfEditor = {
  ...as(EDITOR),
  actor: apiKeyScope(
    ACTIONS.map(action => ({
      slug: `${action}-${PAGES}`,
      action,
      resource: PAGES,
    }))
  ),
};

/** Each way a value can reach the save. */
const WAYS: Record<
  string,
  (site: Site, id: string, data: Doc, locale?: string) => Promise<unknown>
> = {
  "a person's update": ({ t }, id, data, locale) =>
    t.nextly.update({
      collection: PAGES,
      id,
      data: { ...data, _overwrite: true },
      ...(locale === undefined ? {} : { locale }),
      ...as(EDITOR),
    } as never),
  "an API key's update": ({ t }, id, data) =>
    t.nextly.update({
      collection: PAGES,
      id,
      data: { ...data, _overwrite: true },
      ...keyOfEditor,
    } as never),
  "a bulk update by ids": ({ h }, id, data) =>
    h.bulkUpdateEntries({
      collectionName: PAGES,
      ids: [id],
      data: { ...data, _overwrite: true },
      user: { id: EDITOR },
    } as never),
  "a bulk update by query": ({ h }, id, data) =>
    h.bulkUpdateByQuery({
      collectionName: PAGES,
      where: { id: { equals: id } },
      data: { ...data, _overwrite: true },
      user: { id: EDITOR },
    } as never),
};

const OWNERS_FIELDS = [
  "holder.owned",
  "holder.related",
  "holder.deep.owned",
  "holder.card.owned",
  "holder.fixed.owned",
  "holder.fixedRows.owned",
  "holder.fixedCard.owned",
  "holder.fixedCards.owned",
  "holder.byKind.owned",
  "said.owned",
];

describe.each(
  getConfiguredTestDialects().flatMap(dialect =>
    ([true, false] as const).map(
      layout =>
        [
          dialect,
          layout ? "languages apart" : "languages together",
          layout,
        ] as const
    )
  )
)(
  "a save held over a waiting change (integration, %s, %s)",
  (dialect, _name, layout) => {
    /** Each value at `path`, sent for a page of its own: what was told, recorded and kept. */
    async function outcomes(
      site: Site,
      way: (typeof WAYS)[string],
      path: string,
      { also, by }: { also?: (sent: Doc) => void; by?: typeof EDITOR } = {}
    ) {
      const seen: { told: string; recorded: Record<string, number> }[] = [];
      for (const one of VALUES) {
        const id = await pageWithAWaitingChange(site, by);
        const before = await read(site.t, id);
        const value = path.endsWith("related") ? site.notes.get(one) : one;
        const sent = sending(await read(site.t, id, EDITOR), path, value);
        also?.(sent);
        let answer = "";
        const added = await recordedBy(site.t, async () => {
          answer = await told(way(site, id, sent));
        });
        seen.push({
          told: answer,
          recorded: Object.fromEntries(
            RECORDS.map(table => [table, added[table]!.length])
          ),
        });
        // Whatever was sent, the waiting change holds what it held.
        const [field] = path.split(".") as [string];
        const kept = structuredClone(before[field]) as Doc;
        if (also) (kept.byKind as Doc).kind = "public";
        expect((await read(site.t, id))[field]).toEqual(kept);
      }
      return seen;
    }

    it.each(OWNERS_FIELDS)(
      "a person's update saves a form that names %s",
      async path => {
        const site = await boot(dialect, layout);

        const seen = await outcomes(site, WAYS["a person's update"]!, path);

        expect(seen[0]!.told).toContain('"item"');
        for (const each of seen) expect(each).toEqual(seen[0]);
      },
      90_000
    );

    it.each([
      "an API key's update",
      "a bulk update by ids",
      "a bulk update by query",
    ])(
      "%s saves a form that names a field of its owner's",
      async way => {
        const site = await boot(dialect, layout);

        const seen = await outcomes(site, WAYS[way]!, "holder.owned");

        expect(seen[0]!.told).not.toContain("FORBIDDEN");
        for (const each of seen) expect(each).toEqual(seen[0]);
      },
      90_000
    );

    it("saves a form over the writer's own waiting change", async () => {
      const site = await boot(dialect, layout);

      const seen = await outcomes(
        site,
        WAYS["a person's update"]!,
        "holder.owned",
        { by: EDITOR }
      );

      expect(seen[0]!.told).toContain('"item"');
      for (const each of seen) expect(each).toEqual(seen[0]);
    }, 90_000);

    it("saves a form in a language that holds no translation of a field", async () => {
      const site = await boot(dialect, layout);
      const seen: string[] = [];
      for (const one of [null, "value-sent"]) {
        const id = await pageWithAWaitingChange(site);
        const sent = {
          title: "Seite",
          said: { note: "a note", owned: one },
        };
        seen.push(await told(WAYS["a person's update"]!(site, id, sent, "de")));
      }

      expect(seen[0]).toContain('"item"');
      expect(seen[1]).toBe(seen[0]);
    });

    it("saves a form that changes what a field's read rule looks at", async () => {
      const site = await boot(dialect, layout);

      const seen = await outcomes(
        site,
        WAYS["a person's update"]!,
        "holder.byKind.owned",
        {
          also: sent => {
            ((sent.holder as Doc).byKind as Doc).kind = "public";
          },
        }
      );

      for (const each of seen) {
        expect(each.told).not.toContain("FORBIDDEN");
        expect(each.recorded).toEqual(seen[0]!.recorded);
      }
    }, 90_000);

    it.each([
      ["a container it holds empty", "fixed", null],
      ["a row it took away", "kinds", [{ kind: "public", owned: "for all" }]],
    ] as const)(
      "saves a form over a waiting change that lacks what is live: %s",
      async (_name2, name, waiting) => {
        const site = await boot(dialect, layout);
        const { t } = site;
        const seen: string[] = [];
        for (const one of [LIVE, "value-sent"]) {
          const id = await pageWithAWaitingChange(site, OWNER, holder => ({
            ...holder,
            [name]: waiting === null ? null : (holder[name] as Doc[]).slice(1),
          }));
          const live = JSON.parse(
            JSON.stringify(
              await t.nextly.findByID({
                collection: PAGES,
                id,
                depth: 0,
                ...as(EDITOR),
              } as never)
            )
          ) as { holder: Doc };
          const held = live.holder[name] as Doc | Doc[];
          const sent = Array.isArray(held)
            ? held.map(row =>
                row.kind === "private" ? { ...row, owned: one } : row
              )
            : { ...held, owned: one };
          expect(JSON.stringify(held)).not.toContain(LIVE);
          seen.push(
            await told(
              WAYS["a person's update"]!(site, id, {
                holder: { note: "their note", [name]: sent },
              })
            )
          );
          expect(((await read(t, id)).holder as Doc)[name]).toMatchObject(
            waiting as never
          );
        }

        expect(seen[0]).toContain('"item"');
        expect(seen[1]).toBe(seen[0]);
      },
      90_000
    );

    it.each([
      ["a person who may update the entry and not read it", as(UNREADING)],
      [
        "an API key that may update the entry and not read it",
        {
          ...as(EDITOR),
          actor: apiKeyScope([
            { slug: `update-${PAGES}`, action: "update", resource: PAGES },
          ]),
        },
      ],
    ] as const)(
      "saves the form of %s",
      async (_name2, caller) => {
        const site = await boot(dialect, layout);
        const seen: string[] = [];
        for (const one of [LIVE, WAITING, "value-sent"]) {
          const id = await pageWithAWaitingChange(site);
          seen.push(
            await told(
              site.t.nextly.update({
                collection: PAGES,
                id,
                data: {
                  holder: { note: "a note", seen: one },
                  _overwrite: true,
                },
                ...caller,
              } as never)
            )
          );
          expect((await read(site.t, id)).holder).toMatchObject({
            seen: WAITING,
          });
        }

        expect(seen[0]).not.toContain("FORBIDDEN");
        expect(new Set(seen).size).toBe(1);
      },
      90_000
    );

    // None of them is shown the owner's change by their own read, which is of the live entry.
    it.each([
      ["somebody their read rule limits to this entry and others", EDITOR, {}],
      ["somebody their read rule limits to other entries", "another", {}],
      [
        "somebody who may update the entry and not read it",
        UNREADING,
        as(UNREADING),
      ],
      ["an API key of somebody so limited", EDITOR, { actor: keyFor(ACTIONS) }],
      ["an API key that may not read", EDITOR, { actor: keyFor(["update"]) }],
    ] as const)(
      "answers %s the same with a change waiting and without",
      async (_name2, who, caller) => {
        const { t } = await boot(dialect, layout);
        const answered: Doc[] = [];
        for (const waits of [false, true]) {
          for (const seen of [LIVE, WAITING, "a new value"]) {
            const id = await ownPage(t, who, { waits });
            const answer = JSON.parse(
              await told(
                t.nextly.update({
                  collection: OWN,
                  id,
                  data: {
                    holder: { note: "their note", seen },
                    _overwrite: true,
                  },
                  ...as(EDITOR),
                  ...caller,
                } as never)
              )
            ) as Doc;
            // Whole, the entry in it included: that is what their own read of it shows.
            expect(answer).toHaveProperty("item");
            answered.push(answer);
            const held = (await t.nextly.findByID({
              collection: OWN,
              id,
              draft: true,
              overrideAccess: true,
            } as never)) as unknown as Doc;
            expect(held.holder).toMatchObject({
              note: "their note",
              seen: waits ? WAITING : LIVE,
            });
          }
        }

        expect(answered[0]).toHaveProperty("message");
        for (const answer of answered) expect(answer).toEqual(answered[0]);
      },
      90_000
    );

    // Their read of the entry is allowed whole, and still never shows them what waits.
    it.each(["a visitor", "a person a plugin defines"])(
      "answers %s the same with a change waiting and without, where anybody may update",
      async who => {
        const { t } = await boot(dialect, layout);
        const caller =
          who === "a visitor"
            ? {}
            : { principal: await t.nextly.principals.byId(MEMBER, "m1") };
        const answered: Doc[] = [];
        for (const waits of [false, true]) {
          for (const seen of [LIVE, WAITING, "a new value"]) {
            const id = await ownPage(t, "", { waits, collection: OPEN });
            const answer = JSON.parse(
              await told(
                t.nextly.update({
                  collection: OPEN,
                  id,
                  data: {
                    holder: { note: "their note", seen },
                    _overwrite: true,
                  },
                  overrideAccess: false,
                  ...caller,
                } as never)
              )
            ) as Doc;
            expect(answer).toHaveProperty("item");
            answered.push(answer);
            const held = (await t.nextly.findByID({
              collection: OPEN,
              id,
              draft: true,
              overrideAccess: true,
            } as never)) as unknown as Doc;
            expect(held.holder).toMatchObject({
              note: "their note",
              seen: waits ? WAITING : LIVE,
            });
          }
        }

        expect(answered[0]).toHaveProperty("message");
        for (const answer of answered) expect(answer).toEqual(answered[0]);
      },
      90_000
    );

    it("refuses somebody who may publish the entry and not change it, with a change waiting and without", async () => {
      const { t } = await boot(dialect, layout);
      const answered: string[] = [];
      for (const waits of [false, true]) {
        for (const seen of [LIVE, WAITING, "a new value"]) {
          const id = await ownPage(t, PUBLISHING, { waits });
          answered.push(
            await told(
              t.nextly.update({
                collection: OWN,
                id,
                data: { holder: { note: "a note", seen }, _overwrite: true },
                ...as(PUBLISHING),
              } as never)
            )
          );
        }
      }

      // Their read is limited to entries of theirs, so an update they may not make is of none.
      expect(answered[0]).toContain('"statusCode":404');
      expect(new Set(answered).size).toBe(1);
    }, 90_000);

    it.each([
      ["whose fields have read rules", PAGES],
      ["whose fields have none", OPEN],
    ])(
      "saves a form while somebody changes the value that waits, in pages %s",
      async (_name2, collection) => {
        const site = await boot(dialect, layout);
        const { t } = site;
        const holderOf = async (id: string, who?: string) =>
          (
            JSON.parse(
              JSON.stringify(
                await t.nextly.findByID({
                  collection,
                  id,
                  draft: true,
                  depth: 0,
                  ...(who === undefined ? { overrideAccess: true } : as(who)),
                } as never)
              )
            ) as { holder: Doc }
          ).holder;
        const save = (id: string, who: string, data: Doc) =>
          t.nextly.update({
            collection,
            id,
            data: { ...data, _overwrite: true },
            ...as(who),
          } as never);
        const seen: string[] = [];
        for (const value of [WAITING, "a newer value", "a new value"]) {
          const id =
            collection === PAGES
              ? await pageWithAWaitingChange(site)
              : await ownPage(t, "", { waits: true, collection });
          const form = await holderOf(id, EDITOR);
          const theirs = await holderOf(id, OWNER);
          // They are shown the change that waits.
          expect(form.seen).toBe(WAITING);
          let happened = false;
          meanwhile = async () => {
            await save(id, OWNER, {
              holder: { ...theirs, seen: "a newer value" },
            });
            happened = true;
          };

          seen.push(
            await told(
              save(id, EDITOR, {
                title: "Their title",
                holder: { ...form, seen: value },
              })
            )
          );

          // The control: it came between the two.
          expect(happened).toBe(true);
          expect(await holderOf(id)).toMatchObject({ seen: "a newer value" });
        }

        expect(seen[0]).not.toContain("FORBIDDEN");
        expect(new Set(seen).size).toBe(1);
      },
      90_000
    );

    // PostgreSQL and MySQL are the evidence: whatever the save asks inside its caller's transaction
    // on another connection would wait for the one that transaction holds.
    it("saves and refuses in its caller's transaction on a pool of one", async () => {
      const site = await boot(dialect, layout, 1);
      const { t } = site;
      /** The answer to `value` in the field at `path`, and what the page then holds of it. */
      const save = async (path: string, value: unknown) => {
        const id = await pageWithAWaitingChange(site);
        const form = await read(t, id, EDITOR);
        let answer: Doc = {};
        await within(
          t.adapter.transaction(async tx => {
            answer = (await site.h.getEntryService().updateEntryInTransaction(
              tx,
              {
                collectionName: PAGES,
                entryId: id,
                user: { id: EDITOR },
                overrideAccess: false,
              },
              { ...sending(form, path, value), _overwrite: true }
            )) as unknown as Doc;
            // A refusal is the caller's to undo.
            if (answer.success !== true) throw new Error("refused");
          })
        ).catch((error: unknown) => {
          if (answer.success !== false) throw error;
        });
        const { success, statusCode, message, publicData } = answer;
        return {
          answer: { success, statusCode, message, publicData },
          holder: (await read(t, id)).holder as Doc,
        };
      };

      const saves = [];
      for (const one of VALUES) {
        saves.push(await save("holder.owned", one));
      }
      expect(saves[0]!.answer).toMatchObject({ success: true });
      for (const each of saves) {
        expect(each.answer).toEqual(saves[0]!.answer);
        expect(each.holder).toMatchObject({ owned: WAITING });
      }

      const refused = await save("holder.seen", "a new value");
      expect(refused.answer).toMatchObject({ success: false });
      expect(JSON.stringify(refused.answer)).toContain("holder.seen");
      expect(refused.holder).toMatchObject({ seen: WAITING });
    }, 90_000);

    // PostgreSQL and MySQL are the evidence, as above.
    it("saves in its caller's transaction on a pool of one, the entry's read rule asking the site", async () => {
      const site = await boot(dialect, layout, 1);
      const { t } = site;
      // Every move of the page's status allowed, so the save asks the rule for no refusal's words.
      await grantTo(t, EDITOR, "unpublish", [OWN]);
      const id = await ownPage(t, EDITOR);
      let answer: Doc = {};
      ownAsked = 0;
      await within(
        t.adapter.transaction(async tx => {
          answer = (await site.h.getEntryService().updateEntryInTransaction(
            tx,
            {
              collectionName: OWN,
              entryId: id,
              user: { id: EDITOR },
              overrideAccess: false,
            },
            {
              holder: { note: "their note", seen: LIVE },
              _overwrite: true,
            }
          )) as unknown as Doc;
        })
      );

      expect(answer).toMatchObject({ success: true });
      // Asked about what waits, and answered: a rule that never got its connection is not counted. What
      // the save answers inside its caller's transaction asks no rule.
      expect(ownAsked).toBe(1);
      const held = (await t.nextly.findByID({
        collection: OWN,
        id,
        draft: true,
        overrideAccess: true,
      } as never)) as unknown as { holder: Doc };
      expect(held.holder).toMatchObject({ note: "their note", seen: WAITING });
    }, 90_000);

    // PostgreSQL and MySQL are the evidence: a rule that asks the site while the save's transaction
    // held the pool's connection would wait for it for ever.
    it.each([1, 2])(
      "makes several such saves at once on a pool of %i, their read rule asking the site",
      async pool => {
        const { t } = await boot(dialect, layout, pool);
        const pages: string[] = [];
        for (let n = 0; n < 4; n += 1) pages.push(await ownPage(t, EDITOR));

        const answers = await within(
          Promise.all(
            pages.map(id =>
              told(
                t.nextly.update({
                  collection: OWN,
                  id,
                  data: {
                    holder: { note: "their note", seen: LIVE },
                    _overwrite: true,
                  },
                  ...as(EDITOR),
                } as never)
              )
            )
          )
        );

        for (const answer of answers) expect(answer).not.toContain("errors");
        for (const id of pages) {
          const held = (await t.nextly.findByID({
            collection: OWN,
            id,
            draft: true,
            overrideAccess: true,
          } as never)) as unknown as { holder: Doc };
          expect(held.holder).toMatchObject({
            note: "their note",
            seen: WAITING,
          });
        }
      },
      90_000
    );

    it("saves a form whose own values decide who reads a field", async () => {
      const site = await boot(dialect, layout);
      const { t } = site;
      const id = await create(t, SHOWN, {
        title: "A page",
        status: "published",
        plain: { shown: true, owned: LIVE },
      });
      const save = (data: Doc, who: string) =>
        told(
          t.nextly.update({
            collection: SHOWN,
            id,
            data: { ...data, _overwrite: true },
            ...as(who),
          } as never)
        );
      await save({ plain: { shown: true, owned: WAITING } }, OWNER);

      expect(
        await save({ plain: { shown: true, owned: "new" } }, EDITOR)
      ).toContain('"path":"plain.owned","code":"FORBIDDEN"');
      expect(
        await save({ plain: { shown: false, owned: "new" } }, EDITOR)
      ).toContain('"item"');
      const held = (await t.nextly.findByID({
        collection: SHOWN,
        id,
        draft: true,
        overrideAccess: true,
      } as never)) as unknown as { plain: Doc };
      expect(held.plain).toMatchObject({ shown: false, owned: WAITING });
    });

    it("saves a form with a list of its owner's, of any number of rows", async () => {
      const site = await boot(dialect, layout);
      const seen: string[] = [];
      for (const rows of [1, 2, 3]) {
        const id = await pageWithAWaitingChange(site);
        const form = await read(site.t, id, EDITOR);
        expect(form.holder).not.toHaveProperty("guests");
        const sent = Array.from({ length: rows }, () => ({ note: "a note" }));
        seen.push(
          await told(
            WAYS["a person's update"]!(
              site,
              id,
              sending(form, "holder.guests", sent)
            )
          )
        );
        expect((await read(site.t, id)).holder).toMatchObject({
          guests: [{ note: "a note" }, { note: "another" }],
        });
      }

      expect(seen[0]).toContain('"item"');
      expect(new Set(seen).size).toBe(1);
    });

    // The live entry and the change waiting over it say otherwise of who sees the field.
    describe.each([
      ["whose read rule answers yes live and no in the waiting change", true],
      ["whose read rule answers no live and yes in the waiting change", false],
    ] as const)("a field %s", (_name2, shownLive) => {
      it.each([
        ["in a group", "plain", undefined],
        ["in a field group", "holder.card", undefined],
        ["in another language's waiting change", "said", "de"],
      ] as const)(
        "is saved with its form, %s",
        async (_place, at, locale) => {
          const site = await boot(dialect, layout);
          const { t } = site;
          const holding = (is: boolean, owned: string): Doc => {
            const value = { shown: is, owned };
            return {
              plain: value,
              holder: { card: value },
              said: value,
            };
          };
          const field = at.split(".")[0]!;
          const inLanguage = locale === undefined ? {} : { locale };
          const readAs = async (id: string, who: string) =>
            JSON.parse(
              JSON.stringify(
                await t.nextly.findByID({
                  collection: SHOWN,
                  id,
                  draft: true,
                  depth: 0,
                  ...inLanguage,
                  ...as(who),
                } as never)
              )
            ) as Doc;
          const seen: string[] = [];
          for (const one of VALUES) {
            const id = await create(t, SHOWN, {
              title: "A page",
              status: "published",
              ...holding(shownLive, LIVE),
            });
            if (locale !== undefined) {
              await t.nextly.update({
                collection: SHOWN,
                id,
                data: {
                  title: "Eine Seite",
                  status: "published",
                  said: { shown: shownLive, owned: LIVE },
                  _overwrite: true,
                },
                overrideAccess: true,
                locale,
              } as never);
            }
            const form = await readAs(id, OWNER);
            const changed = JSON.parse(
              JSON.stringify(form[field])
                .replaceAll(LIVE, WAITING)
                .replaceAll(`"shown":${shownLive}`, `"shown":${!shownLive}`)
            ) as Doc;
            await t.nextly.update({
              collection: SHOWN,
              id,
              data: { [field]: changed, _overwrite: true },
              ...inLanguage,
              ...as(OWNER),
            } as never);
            const kept = (await readAs(id, OWNER))[field];
            expect(JSON.stringify(kept)).toContain(WAITING);
            const theirs = await readAs(id, EDITOR);
            // What the waiting change says decides what its editors are shown.
            expect(JSON.stringify(theirs[field]).includes(WAITING)).toBe(
              !shownLive
            );
            seen.push(
              await told(
                t.nextly.update({
                  collection: SHOWN,
                  id,
                  data: {
                    ...sending(theirs, `${at}.owned`, one),
                    _overwrite: true,
                  },
                  ...inLanguage,
                  ...as(EDITOR),
                } as never)
              )
            );
            expect((await readAs(id, OWNER))[field]).toEqual(kept);
          }

          expect(seen[0]).toContain('"item"');
          expect(new Set(seen).size).toBe(1);
        },
        90_000
      );
    });

    it("asks the read rules as often for every form", async () => {
      const site = await boot(dialect, layout);
      const counts: number[] = [];
      for (const one of VALUES) {
        const id = await pageWithAWaitingChange(site);
        const sent = sending(
          await read(site.t, id, EDITOR),
          "holder.owned",
          one
        );
        asked = 0;
        await told(WAYS["a person's update"]!(site, id, sent));
        counts.push(asked);
      }

      // Nothing more is asked where no change waits.
      const alone = await create(site.t, PAGES, {
        title: "A page",
        status: "published",
        holder: holding(LIVE, site.notes.get(LIVE)!),
      });
      const form = await read(site.t, alone, EDITOR);
      asked = 0;
      await told(
        WAYS["a person's update"]!(site, alone, { holder: form.holder })
      );

      expect(new Set(counts).size).toBe(1);
      expect(counts[0]).toBeGreaterThan(asked);
    });

    it("asks the entry's read rule about what waits only where something does", async () => {
      const { t } = await boot(dialect, layout);
      /**
       * How often it has been asked in the editor's save of `data`, on a page of its own, by the
       * time the save writes: beside the field rules, where what waits is judged. What a save asks
       * afterwards, to answer as its caller reads, is not counted.
       */
      const askedBy = async (
        collection: string,
        data: Doc,
        waits = false
      ): Promise<number> => {
        const id =
          collection === OPEN
            ? await ownPage(t, "", { waits, collection })
            : await create(t, collection, {
                title: "A page",
                holder: { note: "a note", seen: LIVE },
              });
        let beforeTheWrite: number | undefined;
        meanwhile = async () => {
          beforeTheWrite = entryAsked;
        };
        entryAsked = 0;
        await t.nextly.update({
          collection,
          id,
          data: { ...data, _overwrite: true },
          ...as(EDITOR),
        } as never);
        if (beforeTheWrite === undefined) throw new Error("nothing was judged");
        return beforeTheWrite;
      };
      // One save the rules keep nothing in, and one they keep a field of.
      const free = { title: "Their title" };
      const kept = (seen: string) => ({
        ...free,
        holder: { note: "a note", seen },
      });

      for (const collection of [UNDRAFTED, OPEN]) {
        const counts = [
          await askedBy(collection, kept(LIVE)),
          await askedBy(collection, free),
        ];
        expect([collection, ...counts]).toEqual([collection, 0, 0]);
      }
      // The control: it is asked, once, where a change waits over a field the rules keep.
      expect(await askedBy(OPEN, kept(WAITING), true)).toBe(1);
      expect(await askedBy(OPEN, free, true)).toBe(0);
    }, 90_000);

    it.skipIf(dialect !== "sqlite")(
      "sends as many statements as it did when they were counted",
      async () => {
        const site = await boot(dialect, layout);
        const { t } = site;
        const alonePage = () =>
          create(t, PAGES, {
            title: "A page",
            status: "published",
            holder: holding(LIVE, site.notes.get(LIVE)!),
            said: { note: "a note", owned: LIVE },
          });
        const sentBy = async (page: () => Promise<string>) => {
          const id = await page();
          const { holder } = await read(t, id, EDITOR);
          const recorder = await recordStatements(t.adapter, dialect);
          try {
            await WAYS["a person's update"]!(site, id, { holder });
            return recorder.statements.length;
          } finally {
            recorder.uninstall();
          }
        };
        // What a first save alone looks up is not counted.
        await sentBy(alonePage);
        await sentBy(() => pageWithAWaitingChange(site));

        expect({
          alone: await sentBy(alonePage),
          waiting: await sentBy(() => pageWithAWaitingChange(site)),
        }).toStrictEqual(STATEMENTS[layout ? "apart" : "together"]);
      },
      90_000
    );

    it("records the value that waits", async () => {
      const site = await boot(dialect, layout);
      const { t } = site;
      const id = await pageWithAWaitingChange(site);
      const sent = sending(
        await read(t, id, EDITOR),
        "holder.owned",
        "value-sent"
      );
      (sent.holder as Doc).note = "their note";

      let answer = "";
      const added = await recordedBy(t, async () => {
        answer = await told(WAYS["a person's update"]!(site, id, sent));
      });

      expect(answer).toContain("their note");
      const everything = JSON.stringify([answer, added]);
      expect(everything).not.toContain("value-sent");
      // The row in the activity trail names no value, and the answer none its caller can't see.
      for (const shown of [answer, JSON.stringify(added.activity_log)]) {
        expect(shown).not.toMatch(/"owned":"value-/);
      }
      const mine = JSON.stringify(await read(t, id, EDITOR));
      expect(mine).toContain("their note");
      expect(mine).not.toMatch(/"owned":"value-/);
      // The version keeps the whole document, and is read by the same rules.
      expect(JSON.stringify(added.nextly_versions)).toContain(WAITING);
      // The next save, a publish of it all by the owner, puts the waiting value live.
      await t.nextly.update({
        collection: PAGES,
        id,
        data: { status: "published", _overwrite: true },
        ...as(OWNER),
      } as never);
      expect((await read(t, id)).holder).toMatchObject({
        note: "their note",
        owned: WAITING,
      });
    });

    it.each([
      ["the owner's change of every field", OWNER],
      ["a change of the title alone", EDITOR],
    ] as const)(
      "refuses a new value in a field its caller sees but may not change, over %s",
      async (_name2, by) => {
        const site = await boot(dialect, layout);
        const refusals: string[] = [];
        const paths = [
          "seen",
          "fixed",
          "fixedRows",
          "fixedDeep",
          "fixedDeepRows",
          "fixedCard",
          "fixedCards",
        ];
        for (const name of paths) {
          const path = name === "seen" ? "holder.seen" : `holder.${name}.note`;
          const id = await pageWithAWaitingChange(site, by);
          const form = await read(site.t, id, EDITOR);
          const update = WAYS["a person's update"]!;
          refusals.push(
            await told(update(site, id, sending(form, path, "new")))
          );
          // Sent back as it is held, it is no change.
          expect(
            await told(update(site, id, { holder: form.holder }))
          ).toContain('"item"');
        }

        // Named by what was changed or the container it sits in, never by what the owner alone reads inside.
        paths.forEach((name, index) => {
          expect(refusals[index]).toContain(
            `"errors":[{"path":"holder.${name}","code":"FORBIDDEN"`
          );
          expect(refusals[index]).not.toContain("owned");
        });
      },
      90_000
    );
  }
);
