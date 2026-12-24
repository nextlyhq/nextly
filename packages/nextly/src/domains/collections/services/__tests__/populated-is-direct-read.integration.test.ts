/**
 * A document a read populates through a relationship is the document a direct
 * read of it returns, for the same caller and language, at the depth that
 * remains: its field-group values, its translated values, its field rules'
 * answers, and what its hooks return, from code, stored and field-level.
 *
 * Its `afterRead` hooks, from code, stored and field-level, run for it once
 * per read and language, however many fields reach it, and each is told it
 * runs for a populated document (`populated`), which a direct read never
 * tells them.
 *
 * An editor who asks to see working drafts gets a populated document's
 * working draft where a direct read with the same ask shows it; a visitor
 * gets the published version, as a direct read gives them.
 *
 * A document reached twice in one read, directly and through another
 * document, is read from the database once and its hooks run once, and each
 * place expands it only as far as its own remaining depth allows.
 *
 * Every case reads the direct read first, as the oracle, and checks that the
 * oracle itself carries what each mechanism adds, so the comparison cannot
 * pass because both reads lack it.
 *
 * @module domains/collections/services/__tests__/populated-is-direct-read.integration.test
 */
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
  userWhoMay,
} from "../../../../__tests__/fixtures/permission-holders";
import { recordStatements } from "../../../../__tests__/helpers/record-statements";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  relationship,
  text,
} from "../../../../config";
import { DynamicCollectionRegistryService } from "../../../dynamic-collections/services/dynamic-collection-registry-service";
import { auditFields } from "../../../../hooks/prebuilt";
import type { HookContext } from "../../../../hooks/types";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { Logger } from "../../../../services/shared";

const CARD = "pdr_card";
const TARGETS = "pdr_targets";
const PARENTS = "pdr_parents";
const DRAFTED = "pdr_drafted";
const DRAFT_PARENTS = "pdr_draft_parents";
const HOP_LEAVES = "pdr_hop_leaves";
const HOP_TARGETS = "pdr_hop_targets";
const HOP_MIDDLES = "pdr_hop_middles";
const HOP_PARENTS = "pdr_hop_parents";
const EDITOR = "pdr-editor";
const LANGUAGES = ["en", "fr"] as const;
type Language = (typeof LANGUAGES)[number];

/** What each kind of read hook writes, so a skipped hook leaves the stored value. */
const CODE_STAMP = "set by the code hook";
const STORED_STAMP = "set by the stored hook";
const FIELD_STAMP = "set by the field hook";

/** One call of a read hook, and the documents it was handed. */
interface HookCall {
  hook: "code" | "stored" | "field";
  collection: unknown;
  ids: unknown[];
  populated: unknown;
}

const calls: HookCall[] = [];

/** The documents a read hook is handed: the page on a list, the document by id. */
const docsOf = (data: unknown): Record<string, unknown>[] =>
  (Array.isArray(data) ? data : [data]).filter(
    (doc): doc is Record<string, unknown> =>
      doc !== null && typeof doc === "object"
  );

/** Records the call and stamps each document it was handed. */
function codeHook(context: HookContext): void {
  const docs = docsOf(context.data);
  calls.push({
    hook: "code",
    collection: context.collection,
    ids: docs.map(doc => doc.id),
    populated: context.populated,
  });
  for (const doc of docs) doc.codeStamp = CODE_STAMP;
}

/** The calls of `hook` that were handed the document `id`. */
const callsFor = (hook: HookCall["hook"], id: string) =>
  calls.filter(call => call.hook === hook && call.ids.includes(id));

/** A populated document without the label expansion adds beside its fields. */
function withoutLabel(value: unknown): Record<string, unknown> {
  expect(value, "a populated document, not an id").toEqual(expect.any(Object));
  const { label: _label, ...rest } = value as Record<string, unknown>;
  return rest;
}

let t: TestNextly;

describe.each(getConfiguredTestDialects())(
  "a populated document is its direct read (integration, %s)",
  dialect => {
    const ids = {
      parent: "",
      first: "",
      second: "",
      draftParent: "",
      drafted: "",
      hopParent: "",
      hopTarget: "",
      hopLeaf: "",
    };

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        seedPublic: true,
        localization: { locales: [...LANGUAGES], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({ slug: CARD, fields: [text({ name: "blurb" })] }),
        ],
        collections: [
          // Each mechanism a direct read applies, one field apiece.
          defineCollection({
            slug: TARGETS,
            localized: true,
            access: { read: () => true },
            hooks: { afterRead: [codeHook] },
            fields: [
              // Translated.
              text({ name: "title" }),
              // Rewritten by the code and the stored read hook.
              text({ name: "codeStamp", localized: false }),
              text({ name: "storedStamp", localized: false }),
              // Rewritten by its own read hook.
              text({
                name: "masked",
                localized: false,
                hooks: {
                  afterRead: [
                    ({ data, collection, populated }) => {
                      calls.push({
                        hook: "field",
                        collection,
                        ids: docsOf(data).map(doc => doc.id),
                        populated,
                      });
                      return FIELD_STAMP;
                    },
                  ],
                },
              }),
              // Withheld from a visitor by its rule, shown to a signed-in user.
              text({
                name: "secret",
                localized: false,
                access: { read: ({ user }) => user !== null },
              }),
              // Kept in the field group's own table.
              fieldGroup({ name: "card", component: CARD, localized: false }),
            ],
          }),
          defineCollection({
            slug: PARENTS,
            localized: true,
            access: { read: () => true },
            fields: [
              text({ name: "title" }),
              relationship({
                name: "one",
                relationTo: TARGETS,
                localized: false,
              }),
              relationship({
                name: "many",
                relationTo: TARGETS,
                hasMany: true,
                localized: false,
              }),
            ],
          }),
          defineCollection({
            slug: DRAFTED,
            status: true,
            versions: { drafts: true },
            access: { read: () => true },
            fields: [text({ name: "title" })],
          }),
          defineCollection({
            slug: DRAFT_PARENTS,
            access: { read: () => true },
            fields: [
              text({ name: "title" }),
              relationship({ name: "one", relationTo: DRAFTED }),
            ],
          }),
          defineCollection({
            slug: HOP_LEAVES,
            access: { read: () => true },
            fields: [text({ name: "title" })],
          }),
          defineCollection({
            slug: HOP_TARGETS,
            access: { read: () => true },
            hooks: { afterRead: [codeHook] },
            fields: [
              text({ name: "title" }),
              text({ name: "codeStamp" }),
              relationship({ name: "next", relationTo: HOP_LEAVES }),
            ],
          }),
          defineCollection({
            slug: HOP_MIDDLES,
            access: { read: () => true },
            fields: [
              text({ name: "title" }),
              relationship({ name: "target", relationTo: HOP_TARGETS }),
            ],
          }),
          defineCollection({
            slug: HOP_PARENTS,
            access: { read: () => true },
            fields: [
              text({ name: "title" }),
              relationship({ name: "direct", relationTo: HOP_TARGETS }),
              relationship({ name: "via", relationTo: HOP_MIDDLES }),
            ],
          }),
        ],
      });

      // The editor reads every collection here and may edit the drafted one,
      // which is what lets a direct read show them its working draft.
      await userWhoMay(t, EDITOR, "read", [
        TARGETS,
        PARENTS,
        DRAFTED,
        DRAFT_PARENTS,
        HOP_LEAVES,
        HOP_TARGETS,
        HOP_MIDDLES,
        HOP_PARENTS,
      ]);
      await grantTo(t, EDITOR, "update", [DRAFTED]);

      // A stored read hook, configured as the admin configures one, on the
      // target's row. No pre-built hook reads, so one is borrowed and its run
      // replaced: the stored executor finds it by id and runs it in the
      // `afterRead` phase the configuration names.
      await new DynamicCollectionRegistryService(
        t.adapter,
        t.getService("logger") as Logger
      ).updateCollectionMetadata(TARGETS, {
        hooks: [
          {
            hookId: auditFields.id,
            hookType: "afterRead",
            enabled: true,
            order: 0,
            config: {},
          },
        ],
      });
      vi.spyOn(auditFields, "execute").mockImplementation(
        (_config, context) => {
          const docs = docsOf(context.data);
          calls.push({
            hook: "stored",
            collection: context.collection,
            ids: docs.map(doc => doc.id),
            populated: context.populated,
          });
          // Stamped in place: an `undefined` answer keeps the data it was handed.
          for (const doc of docs) doc.storedStamp = STORED_STAMP;
          return Promise.resolve();
        }
      );

      const target = async (title: string, frTitle: string, blurb: string) => {
        const id = String(
          (
            await t.nextly.create({
              collection: TARGETS,
              locale: "en",
              data: {
                title,
                codeStamp: "stored",
                storedStamp: "stored",
                masked: "stored",
                secret: `secret of ${title}`,
                card: { blurb },
              },
            })
          ).item.id
        );
        await t.nextly.update({
          collection: TARGETS,
          id,
          locale: "fr",
          data: { title: frTitle, _overwrite: true },
        });
        return id;
      };
      ids.first = await target("First", "Premier", "First's blurb");
      ids.second = await target("Second", "Deuxième", "Second's blurb");
      // The first target is reached through both fields.
      ids.parent = String(
        (
          await t.nextly.create({
            collection: PARENTS,
            locale: "en",
            data: {
              title: "Parent",
              one: ids.first,
              many: [ids.first, ids.second],
            },
          })
        ).item.id
      );

      // Published, then edited: the edit waits as the working draft.
      ids.drafted = String(
        (
          await t.nextly.create({
            collection: DRAFTED,
            data: { title: "Published title", status: "published" },
          })
        ).item.id
      );
      await t.nextly.update({
        collection: DRAFTED,
        id: ids.drafted,
        data: { title: "Working draft title", _overwrite: true },
      });
      ids.draftParent = String(
        (
          await t.nextly.create({
            collection: DRAFT_PARENTS,
            data: { title: "Draft parent", one: ids.drafted },
          })
        ).item.id
      );

      // The hop target is reached directly and through the middle document.
      ids.hopLeaf = String(
        (
          await t.nextly.create({
            collection: HOP_LEAVES,
            data: { title: "Leaf" },
          })
        ).item.id
      );
      ids.hopTarget = String(
        (
          await t.nextly.create({
            collection: HOP_TARGETS,
            data: {
              title: "Hop target",
              codeStamp: "stored",
              next: ids.hopLeaf,
            },
          })
        ).item.id
      );
      const middle = String(
        (
          await t.nextly.create({
            collection: HOP_MIDDLES,
            data: { title: "Middle", target: ids.hopTarget },
          })
        ).item.id
      );
      ids.hopParent = String(
        (
          await t.nextly.create({
            collection: HOP_PARENTS,
            data: { title: "Hop parent", direct: ids.hopTarget, via: middle },
          })
        ).item.id
      );
    }, 120_000);

    afterAll(async () => {
      vi.restoreAllMocks();
      await t?.destroy();
    });

    beforeEach(() => {
      calls.length = 0;
    });

    /** The two callers: a visitor, and a signed-in editor. */
    const callers = {
      visitor: { overrideAccess: false },
      editor: { overrideAccess: false, user: { id: EDITOR } },
    } as const;
    type Caller = keyof typeof callers;

    const read = async (
      collection: string,
      id: string,
      options: Record<string, unknown>
    ): Promise<Record<string, unknown>> =>
      (await t.nextly.findByID({
        collection,
        id,
        ...options,
      } as never)) as unknown as Record<string, unknown>;

    const cases = (Object.keys(callers) as Caller[]).flatMap(caller =>
      LANGUAGES.map(locale => ({ caller, locale }))
    );

    it.each(cases)(
      "gives $caller in $locale each populated document as its direct read",
      async ({ caller, locale }: { caller: Caller; locale: Language }) => {
        const asked = { ...callers[caller], locale };
        const parent = await read(PARENTS, ids.parent, { ...asked, depth: 1 });
        const many = parent.many as unknown[];
        const places: Array<[string, unknown, string]> = [
          ["one", parent.one, ids.first],
          ["many[0]", many?.[0], ids.first],
          ["many[1]", many?.[1], ids.second],
        ];
        for (const [place, populated, id] of places) {
          const direct = await read(TARGETS, id, { ...asked, depth: 0 });
          // The oracle carries what each mechanism adds.
          expect(direct.title).toBe(
            id === ids.first
              ? { en: "First", fr: "Premier" }[locale]
              : { en: "Second", fr: "Deuxième" }[locale]
          );
          expect(direct.codeStamp).toBe(CODE_STAMP);
          expect(direct.storedStamp).toBe(STORED_STAMP);
          expect(direct.masked).toBe(FIELD_STAMP);
          expect(direct.card).toMatchObject({ blurb: expect.any(String) });
          if (caller === "visitor") {
            expect(direct).not.toHaveProperty("secret");
          } else {
            expect(direct.secret).toEqual(expect.any(String));
          }

          expect(withoutLabel(populated), place).toEqual(direct);
        }
      },
      60_000
    );

    it("runs the target's read hooks once per document in a read, and tells them it is populated", async () => {
      await read(PARENTS, ids.parent, {
        ...callers.visitor,
        locale: "en",
        depth: 1,
      });
      // The first target is reached through `one` and `many`, the second
      // through `many` alone: each is handed to each hook once, and every
      // hook is told the document is a populated one.
      const hooks = ["code", "stored", "field"] as const;
      for (const id of [ids.first, ids.second]) {
        for (const hook of hooks) {
          const made = callsFor(hook, id);
          expect(made, `${hook} hook, ${id}`).toHaveLength(1);
          expect(made[0]?.populated, `${hook} hook, ${id}`).toBe(true);
        }
      }

      // A direct read of the same document runs each hook and tells none of
      // them it is populated.
      calls.length = 0;
      await read(TARGETS, ids.first, { ...callers.visitor, locale: "en" });
      for (const hook of hooks) {
        const made = callsFor(hook, ids.first);
        expect(made, `${hook} hook`).toHaveLength(1);
        expect(made[0]?.populated, `${hook} hook`).toBeUndefined();
      }
    });

    it("gives a visitor the published version, as a direct read does", async () => {
      const direct = await read(DRAFTED, ids.drafted, callers.visitor);
      expect(direct.title).toBe("Published title");
      const parent = await read(DRAFT_PARENTS, ids.draftParent, {
        ...callers.visitor,
        depth: 1,
      });
      // The version first, by its title; then the whole document.
      expect(withoutLabel(parent.one).title).toBe("Published title");
      expect(withoutLabel(parent.one)).toEqual(direct);
    });

    it("gives an editor asking for working drafts the target's working draft, as a direct read does", async () => {
      const asked = { ...callers.editor, draft: true };
      const direct = await read(DRAFTED, ids.drafted, asked);
      expect(direct.title).toBe("Working draft title");
      const parent = await read(DRAFT_PARENTS, ids.draftParent, {
        ...asked,
        depth: 1,
      });
      // The version first, by its title; then the whole document.
      expect(withoutLabel(parent.one).title).toBe("Working draft title");
      expect(withoutLabel(parent.one)).toEqual(direct);
    });

    it("gives an editor who does not ask for working drafts the published version", async () => {
      // The mirror of the case above: an editor's read without the ask is
      // answered as a visitor's, so the working draft there comes from the ask.
      // Its version is told apart by its title, before the whole document.
      const direct = await read(DRAFTED, ids.drafted, callers.editor);
      expect(direct.title).toBe("Published title");
      const parent = await read(DRAFT_PARENTS, ids.draftParent, {
        ...callers.editor,
        depth: 1,
      });
      expect(withoutLabel(parent.one).title).toBe("Published title");
      expect(withoutLabel(parent.one)).toEqual(direct);
    });

    it("reads a document reached twice once, runs its hooks once, and expands it to each place's depth", async () => {
      const recorder = await recordStatements(t.adapter, dialect);
      let parent: Record<string, unknown>;
      try {
        parent = await read(HOP_PARENTS, ids.hopParent, {
          ...callers.visitor,
          depth: 2,
        });
      } finally {
        recorder.uninstall();
      }
      // A read of the target's own table, quoted as each dialect quotes it.
      const targetReads = recorder.statements.filter(
        statement =>
          /^\s*select\b/i.test(statement) &&
          /[`"]dc_pdr_hop_targets[`"]/.test(statement)
      );
      expect(targetReads, targetReads.join("\n")).toHaveLength(1);
      expect(callsFor("code", ids.hopTarget)).toHaveLength(1);

      // Reached directly with one level left, its own relationship is
      // expanded; reached through the middle with none left, it stays an id.
      const direct = parent.direct as Record<string, unknown>;
      expect(direct.codeStamp).toBe(CODE_STAMP);
      expect(direct.next).toMatchObject({ id: ids.hopLeaf, title: "Leaf" });
      const via = parent.via as Record<string, unknown>;
      const reached = via.target as Record<string, unknown>;
      expect(reached.codeStamp).toBe(CODE_STAMP);
      expect(reached.title).toBe("Hop target");
      expect(reached.next).toBe(ids.hopLeaf);
    });
  }
);
