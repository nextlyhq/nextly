/**
 * The one instance a field offering several field groups holds is the same one in whichever shape
 * it is sent: as the list a read gives it in, or by itself.
 *
 * From a request and from the site's own code, live and in a restored version, and under the rules
 * of the fields inside it. Broken by a step that takes the list for something else than the
 * instance: it is deleted with its text, or a permitted change of it is dropped without a word.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  json,
  number,
  text,
} from "../../../config";
import { container } from "../../../di/container";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import type { CollectionsHandler } from "../../../services/collections-handler";
import type { SingleEntryService } from "../../../services/singles/single-entry-service";
import type { LocaleTranslationMeta } from "../../i18n/companion-join";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const EDITOR = "editor-in-part";
/** A person who may change everything but the JSON field. */
const JSON_EDITOR = "editor-but-json";
const published = { status: "published" };
const quote = (words: string, more: Doc = {}): Doc => ({
  _componentType: "quote",
  words,
  ...more,
});

/** Each shape the instance can be sent in, from what a read gave. */
const SHAPES: [string, (read: unknown) => unknown][] = [
  ["as it was read", read => read],
  ["as a list of one", read => [one(read)]],
  ["by itself", read => one(read)],
];

describeEachDialect("one instance, sent back", dialect => {
  let t: TestNextly | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
  });

  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    describe.each(["entry", "Single"])("of a %s", kind => {
      async function boot({ languages = false, drafts = false } = {}) {
        const options = {
          ...(languages ? { localized: true } : {}),
          ...(drafts ? { status: true, versions: { drafts: true } } : {}),
          fields: [
            text({ name: "title" }),
            // JSON that happens to look like an instance: an object and a list of one differ there.
            json({
              name: "extra",
              access: {
                update: ({ user }: { user?: { id?: string } | null }) =>
                  user?.id !== JSON_EDITOR,
              },
            }),
            fieldGroup({ name: "fixed", component: "quote" }),
            fieldGroup({ name: "lead", components: ["quote", "note"] }),
            fieldGroup({
              name: "many",
              components: ["quote", "note"],
              repeatable: true,
            }),
            group({
              name: "box",
              fields: [
                fieldGroup({ name: "lead", components: ["quote", "note"] }),
              ],
            }),
          ],
        };
        t = await createTestNextly({
          dialect,
          perLanguageStorage,
          fieldGroups: [
            defineFieldGroup({
              slug: "quote",
              // Its text is a language's on both layouts.
              ...(languages ? { localized: true } : {}),
              fields: [
                text({ name: "words", required: true }),
                number({
                  name: "weight",
                  localized: false,
                  dbType: "decimal",
                  precision: 20,
                  scale: 6,
                }),
                text({
                  name: "shut",
                  localized: false,
                  access: { update: () => false },
                }),
              ],
            }),
            defineFieldGroup({
              slug: "note",
              fields: [text({ name: "words" })],
            }),
            // Named by an object a JSON value holds: its own field is no field of that JSON.
            defineFieldGroup({
              slug: "card",
              fields: [
                fieldGroup({ name: "lead", components: ["quote", "note"] }),
              ],
            }),
          ],
          collections: [defineCollection({ slug: "pages", ...options })],
          singles: [defineSingle({ slug: "home", ...options })],
          ...(languages
            ? { localization: { locales: ["en", "de"], defaultLocale: "en" } }
            : {}),
        });
        const { nextly } = t;
        const data = {
          title: "one",
          fixed: { words: "first" },
          lead: quote("first", { shut: "kept" }),
          many: [quote("first")],
          box: { lead: quote("first") },
          ...(drafts ? published : {}),
        };
        let id = "";
        if (kind === "entry") {
          const { item } = await nextly.create({ collection: "pages", data });
          id = String(item.id);
        } else {
          await nextly.updateSingle({
            slug: "home",
            data: { ...data, _overwrite: true },
          });
        }
        const path =
          kind === "entry" ? `collections/pages/entries/${id}` : "singles/home";
        /** Reads and saves from the site's own code. */
        const code = {
          read: async () =>
            (kind === "entry"
              ? await nextly.findByID({ collection: "pages", id })
              : await nextly.findSingle({ slug: "home" })) as unknown as Doc,
          save: (sent: Doc) =>
            kind === "entry"
              ? nextly.update({
                  collection: "pages",
                  id,
                  data: { ...sent, _overwrite: true },
                })
              : nextly.updateSingle({
                  slug: "home",
                  data: { ...sent, _overwrite: true },
                }),
        };
        return { path, code };
      }

      describe.each([
        ["of a site without languages", false],
        ["of a site with two", true],
      ])("%s", (_site, languages) => {
        it.each(
          ["a request", "the site's code"].flatMap(door =>
            [...SHAPES, ["left out", undefined] as const].map(
              ([shape, send]) => ({ door, shape, send })
            )
          )
        )("is the stored one, sent $shape by $door", async ({ door, send }) => {
          const { path, code } = await boot({ languages });
          const { ok, send: request } = await documentRequests(t!);
          const byRequest = {
            read: () => ok(request("GET", path)),
            save: (sent: Doc) =>
              ok(request("PATCH", path, { ...sent, _overwrite: true })),
          };
          const { read, save } = door === "a request" ? byRequest : code;
          const before = one((await code.read()).lead);
          const { lead } = await read();

          await save({ title: "two", ...(send ? { lead: send(lead) } : {}) });

          const after = await code.read();
          expect(after.title).toBe("two");
          expect(after.lead).toHaveLength(1);
          expect(one(after.lead)).toMatchObject({
            id: before!.id,
            words: "first",
            shut: "kept",
          });
        });

        it.each(["only the title", "every text"])(
          "comes back with a version the server restores, where %s changed since",
          async changed => {
            const { path, code } = await boot({ languages, drafts: true });
            const { ok, send, restore } = await documentRequests(t!);
            const later = {
              fixed: { words: "later" },
              lead: quote("later"),
              many: [quote("later")],
              box: { lead: quote("later") },
            };
            await code.save({
              title: "two",
              ...(changed === "every text" ? later : {}),
              ...published,
            });
            await ok(
              restore(
                path,
                languages ? "en" : undefined,
                ({ title }) => title === "one"
              )
            );
            await ok(send("PATCH", path, { ...published, _overwrite: true }));

            const doc = await code.read();
            const words = (value: unknown) => one(value)?.words;
            expect({
              title: doc.title,
              fixed: words(doc.fixed),
              lead: words(doc.lead),
              many: words(doc.many),
              inside: words(one(doc.box)?.lead),
            }).toEqual({
              title: "one",
              fixed: "first",
              lead: "first",
              many: "first",
              inside: "first",
            });
          }
        );
      });

      describe.each(SHAPES)("%s", (_shape, send) => {
        async function asEditor(drafts = false) {
          const { path, code } = await boot({ drafts });
          await userWhoMay(t!, EDITOR, "read", ["pages", "home"]);
          await grantTo(t!, EDITOR, "update", ["pages", "home"]);
          await grantTo(t!, EDITOR, "publish", ["pages", "home"]);
          const { send: request } = await documentRequests(t!, EDITOR);
          const stored = one((await code.read()).lead)!;
          const save = (lead: unknown) =>
            request("PATCH", path, { lead, _overwrite: true });
          /** The instance as the editor reads it, with `change` in it. */
          const changed = async (change: Doc) => {
            const { doc } = await request("GET", path);
            const held = Array.isArray(doc.lead)
              ? [{ ...one(doc.lead), ...change }]
              : { ...(doc.lead as Doc), ...change };
            return send(held);
          };
          const publish = () =>
            request("PATCH", path, { ...published, _overwrite: true });
          return { code, stored, save, changed, publish };
        }

        // The waiting change and the live document may hold the instance in different shapes: the
        // value is compared as the same one, or its publish is refused for an edit nobody made.
        it("goes live from a waiting change beside a value its writer may not change", async () => {
          const { code, stored, save, changed, publish } = await asEditor(true);
          const { status } = await save(
            await changed({ words: "theirs", shut: "opened" })
          );
          expect(status).toBe(200);
          expect(one((await code.read()).lead)).toMatchObject({
            words: "first",
          });

          const { status: live, json } = await publish();
          expect(live, JSON.stringify(json)).toBe(200);
          expect(one((await code.read()).lead)).toMatchObject({
            id: stored.id,
            words: "theirs",
            shut: "kept",
          });
        });

        it("takes a permitted change beside a value its writer may not change", async () => {
          const { code, stored, save, changed } = await asEditor();
          const { status } = await save(
            await changed({ words: "theirs", shut: "opened" })
          );
          expect(status).toBe(200);
          expect(one((await code.read()).lead)).toMatchObject({
            id: stored.id,
            words: "theirs",
            shut: "kept",
          });
        });

        it("is validated like any instance", async () => {
          const { code, stored, save, changed } = await asEditor();
          const { status, json } = await save(await changed({ words: "" }));
          expect(status).toBe(400);
          expect(JSON.stringify(json)).toContain("words");
          expect(one((await code.read()).lead)).toMatchObject({
            id: stored.id,
            words: "first",
          });
        });
      });

      // Sent without its id, an instance of the stored one's kind is the stored one: every pass of the
      // save takes it so, the one that keeps a value its writer may not change among them.
      it.each([
        ["with its id", true],
        ["without its id", false],
      ])(
        "takes a permitted change sent %s, beside a value its writer may not change",
        async (_how, withId) => {
          const { path, code } = await boot();
          await userWhoMay(t!, EDITOR, "read", ["pages", "home"]);
          await grantTo(t!, EDITOR, "update", ["pages", "home"]);
          const { send } = await documentRequests(t!, EDITOR);
          const stored = one((await code.read()).lead)!;
          const { id: _id, ...withoutId } = stored;
          const { status, json } = await send("PATCH", path, {
            lead: { ...(withId ? stored : withoutId), words: "theirs" },
            _overwrite: true,
          });
          expect(status, JSON.stringify(json)).toBe(200);
          expect(one((await code.read()).lead)).toMatchObject({
            id: stored.id,
            words: "theirs",
            shut: "kept",
          });
        }
      );

      // The other shape of what is stored is no change: no version, no field an event names, no
      // translation made again. `fixed` offers one field group and is the control.
      describe.each(SHAPES)("is no change sent %s", (_shape, send) => {
        async function unchanged(languages = false) {
          const { path, code } = await boot({ languages, drafts: true });
          const { ok, send: request } = await documentRequests(t!);
          const at = (locale: string) =>
            languages ? `${path}?locale=${locale}&fallback-locale=none` : path;
          const save = (sent: Doc, locale = "en") =>
            ok(request("PATCH", at(locale), { ...sent, _overwrite: true }));
          const read = (locale = "en") => ok(request("GET", at(locale)));
          const versions = async () => {
            const { json } = await request("GET", `${path}/versions?limit=50`);
            return ((json.items ?? json.data) as Doc[]).filter(
              ({ versionNo }) => versionNo != null
            ).length;
          };
          /** Every event recorded so far, by what it holds. */
          const events = async () =>
            (
              await t!.adapter.select<{
                id: string;
                type: string;
                payload: unknown;
              }>("nextly_events")
            ).map(
              ({ id, type, payload }) =>
                ({
                  ...((typeof payload === "string"
                    ? JSON.parse(payload)
                    : payload) as Doc),
                  rowId: id,
                  type,
                }) as Doc & {
                  rowId: string;
                  type: string;
                  changedFields: string[];
                }
            );
          /**
           * The fields named as changed by the one update event `act` records. Told apart by id: a
           * database needn't hand the rows back in the order they were written.
           */
          const named = async (act: () => Promise<unknown>) => {
            const before = new Set((await events()).map(({ rowId }) => rowId));
            await act();
            const updates = (await events()).filter(
              event =>
                !before.has(event.rowId) && event.type.endsWith(".updated")
            );
            expect(updates).toHaveLength(1);
            return updates[0].changedFields.filter(name =>
              ["title", "lead", "fixed", "many", "box"].includes(name)
            );
          };
          /** Every field group as it was read, the one instance in this shape. */
          const sent = async (locale = "en"): Promise<Doc> => {
            const { lead, fixed, many, box } = await read(locale);
            return { lead: send(lead), fixed, many, box };
          };
          return { code, save, read, sent, versions, named };
        }

        it("to the history of a waiting change or a live one", async () => {
          const { save, sent, versions } = await unchanged();
          const before = await versions();
          await save({ ...(await sent()), ...published });
          expect(await versions()).toBe(before);

          await save(await sent());
          expect(await versions()).toBe(before);
          await save({ ...(await sent()), title: "two" });
          expect(await versions()).toBe(before + 1);
          const { lead } = await sent();
          await save({
            title: "two",
            lead: Array.isArray(lead) ? one(lead) : [lead],
          });
          expect(await versions()).toBe(before + 1);
        });

        it("to the fields an event names", async () => {
          const { save, sent, named } = await unchanged();
          expect(
            await named(async () =>
              save({ ...(await sent()), title: "two", ...published })
            )
          ).toEqual(["title"]);

          // What a held save itself records is followed up on its own; here only the publish counts.
          await save({ ...(await sent()), title: "three" });
          expect(await named(() => save(published))).toEqual(["title"]);
        });

        it.each([true, false])(
          "to what a translation was made from, out of date: %s",
          async outOfDate => {
            const { code, save, sent } = await unchanged(true);
            const id = String((await code.read()).id);
            const inGerman = { ...one((await sent()).lead), words: "erst" };
            await save(
              { ...(await sent()), lead: send([inGerman]), ...published },
              "de"
            );
            if (outOfDate) {
              const english = { ...one((await sent()).lead), words: "changed" };
              await save({ lead: send([english]), ...published });
            }
            await save({ ...(await sent("de")), title: "neu" }, "de");
            await save(published, "de");

            const as = {
              overrideAccess: true,
              locale: "en",
              status: "all" as const,
              translationStatus: true,
            };
            const { data } =
              kind === "Single"
                ? await container
                    .get<SingleEntryService>("singleEntryService")
                    .get("home", as)
                : await container
                    .get<CollectionsHandler>("collectionsHandler")
                    .getEntry({ collectionName: "pages", entryId: id, ...as });
            const { de } = (data as unknown as Doc)._translations as Record<
              string,
              LocaleTranslationMeta
            >;
            const texts = Object.values(de!.fields?.lead?.texts ?? {});
            expect(texts.map(text => text.outOfDate)).toEqual([outOfDate]);
          }
        );
      });

      // Both at once: read in a list with "1.250000", and sent by itself with 1.25. Each alone is no
      // change; compared one after the other, the two together would count as one.
      describe.each(["fixed", "lead"])("a decimal in `%s`", name => {
        it.each([false, true])(
          "is no change in the other shape and written another way, with languages: %s",
          async languages => {
            const { path } = await boot({ languages, drafts: true });
            const { ok, send } = await documentRequests(t!);
            const at = languages ? `${path}?locale=en` : path;
            const instance = one((await ok(send("GET", at)))[name])!;
            const save = (weight: unknown, inList: boolean, more: Doc = {}) => {
              const sent = { ...instance, weight };
              return ok(
                send("PATCH", at, {
                  // A field of one field group takes no list.
                  [name]: inList && name === "lead" ? [sent] : sent,
                  ...more,
                  _overwrite: true,
                })
              );
            };
            /**
             * The numbered versions. Whether such a save starts a waiting change of the shared part
             * is followed up on its own.
             */
            const recorded = async () =>
              (
                await t!.adapter.select<{ versionNo: number | null }>(
                  "nextly_versions",
                  {}
                )
              ).filter(row => row.versionNo !== null).length;
            await save("1.250000", true, published);
            // What sending the stored value back as it is leaves.
            await save("1.250000", true);
            const before = await recorded();
            for (const [weight, inList] of [
              [1.25, false],
              ["1.250000", true],
              ["1.25", false],
              [1.25, true],
              ["01.2500", false],
            ] as const) {
              await save(weight, inList);
              expect(await recorded(), `${weight}, list ${inList}`).toEqual(
                before
              );
            }
            // The control: another number, in the other shape, is a change.
            await save("1.250001", true);
            expect(await recorded()).toBe(before + 1);
          }
        );
      });

      /**
       * A JSON value with an object that names a field group changed to a list of one: at its top,
       * or inside an object naming a field group whose own field of that name offers several. Either
       * way the value is JSON's, and the list of one is not the object.
       */
      const JSON_CHANGES: [string, unknown, unknown][] = [
        ["at its top", quote("first"), [quote("first")]],
        [
          "inside it",
          { _componentType: "card", lead: quote("first") },
          { _componentType: "card", lead: [quote("first")] },
        ],
      ];

      // A publisher the rule refuses may not put a JSON value changed from an object to a list of
      // one live: only a field offering several field groups holds its instance in either shape.
      it.each(JSON_CHANGES)(
        "refuses to publish a JSON value changed from an object to a list of one %s",
        async (_where, like, changed) => {
          const { path, code } = await boot({ drafts: true });
          const { ok, send } = await documentRequests(t!);
          await ok(
            send("PATCH", path, { extra: like, ...published, _overwrite: true })
          );
          await ok(send("PATCH", path, { extra: changed, _overwrite: true }));
          await userWhoMay(t!, JSON_EDITOR, "read", ["pages", "home"]);
          await grantTo(t!, JSON_EDITOR, "update", ["pages", "home"]);
          await grantTo(t!, JSON_EDITOR, "publish", ["pages", "home"]);
          const editor = await documentRequests(t!, JSON_EDITOR);
          const { status } = await editor.send("PATCH", path, {
            ...published,
            _overwrite: true,
          });
          expect(status).toBe(400);
          expect((await code.read()).extra).toEqual(like);
        }
      );

      // Only a field offering several field groups holds its instance in either shape.
      it.each(
        JSON_CHANGES.flatMap(([where, like, changed]) =>
          (
            [
              ["waiting", {}],
              ["published", published],
            ] as const
          ).map(([how, more]) => [where, how, like, changed, more] as const)
        )
      )(
        "records a version of a JSON value changed from an object to a list of one %s, %s",
        async (_where, _how, like, changed, more) => {
          const { path } = await boot({ drafts: true });
          const { ok, send } = await documentRequests(t!);
          const versions = async () =>
            (
              await t!.adapter.select<{ versionNo: number | null }>(
                "nextly_versions",
                {}
              )
            ).filter(row => row.versionNo !== null).length;
          await ok(
            send("PATCH", path, { extra: like, ...published, _overwrite: true })
          );
          const before = await versions();
          await ok(
            send("PATCH", path, { extra: changed, ...more, _overwrite: true })
          );
          expect(await versions()).toBe(before + 1);
        }
      );

      it.each([
        ["null", null],
        ["an empty list", []],
      ])(
        "stays when somebody who may not change a value in it sends %s",
        async (_what, lead) => {
          const { path, code } = await boot();
          await userWhoMay(t!, EDITOR, "read", ["pages", "home"]);
          await grantTo(t!, EDITOR, "update", ["pages", "home"]);
          const { send } = await documentRequests(t!, EDITOR);
          await send("PATCH", path, { title: "two", lead, _overwrite: true });
          const after = await code.read();
          expect(after.title).toBe("two");
          expect(one(after.lead)).toMatchObject({
            words: "first",
            shut: "kept",
          });
        }
      );
    });
  });
});
