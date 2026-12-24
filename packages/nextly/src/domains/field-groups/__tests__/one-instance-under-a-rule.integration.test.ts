/**
 * A waiting change of a field that offers several field groups and holds one, where an `update` rule
 * refuses some of its editors: whoever saves it and whoever publishes it, the guarded values stay.
 *
 * Broken by comparing the instance with the list a read gives it in. The save then drops the
 * guarded value from the change, so a publish empties it live, and somebody the rule refuses can't
 * publish a change in which nobody edited it. A change saved so before is stored without the value:
 * it is shown and published as it is live, while one emptied on purpose is stored as empty.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  number,
  text,
} from "../../../config";
import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const VERSIONS = "nextly_versions";
const PEOPLE = ["refused", "allowed"] as const;
/**
 * How a language's held text of a one-instance field group is stored: by field name at the
 * instance's top level, as the release before the instance-id keys stored it, or keyed by the id
 * of the instance it was written for (`heldOverlayOf`), as this one does.
 */
const HELD_SHAPES = ["by field name", "by instance id"] as const;
type HeldShape = (typeof HELD_SHAPES)[number];
/** A held text keyed by its instance's id: one key, an id, over a record of the texts. */
const keyedByInstance = (value: unknown): [string, Doc] | undefined => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const entries = Object.entries(value as Doc);
  if (entries.length !== 1) return undefined;
  const [[key, texts]] = entries;
  return /^[0-9a-f-]{36}$/i.test(key) &&
    texts !== null &&
    typeof texts === "object" &&
    !Array.isArray(texts)
    ? [key, texts as Doc]
    : undefined;
};
type Person = (typeof PEOPLE)[number];
const published = { status: "published" };

const access = {
  update: ({ user }: { user?: { id?: string } | null }) =>
    user?.id !== "refused",
};
const parsed = (value: unknown): Doc =>
  (typeof value === "string" ? JSON.parse(value) : value) as Doc;

describeEachDialect("one instance under an update rule", dialect => {
  let t: TestNextly | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
  });

  /** The document live in each language, and what each person does with it as the form does. */
  async function boot(
    kind: string,
    rule: string,
    perLanguageStorage: boolean,
    locales = ["en"],
    drafts = true
  ) {
    const guarded = rule === "a field inside" ? { access } : {};
    const several = locales.length > 1;
    const options = {
      ...(several ? { localized: true } : {}),
      ...(drafts ? { status: true, versions: { drafts: true } } : {}),
      fields: [
        text({ name: "title" }),
        fieldGroup({
          name: "lead",
          components: ["quote", "note", "card"],
          ...(rule === "the whole field" ? { access } : {}),
        }),
      ],
    };
    t = await createTestNextly({
      dialect,
      perLanguageStorage,
      fieldGroups: [
        defineFieldGroup({
          slug: "quote",
          ...(several ? { localized: true } : {}),
          fields: [
            text({ name: "words" }),
            text({ name: "shut", ...guarded }),
            number({ name: "pin", localized: false, ...guarded }),
            number({ name: "size", localized: false }),
          ],
        }),
        defineFieldGroup({ slug: "note", fields: [text({ name: "words" })] }),
        // Its own defaults, which a new instance takes.
        defineFieldGroup({
          slug: "card",
          fields: [
            text({ name: "words" }),
            text({ name: "kind", required: true, defaultValue: "plain" }),
            text({ name: "tone", defaultValue: "calm" }),
            // A field group held inline, in a group of the card's.
            group({
              name: "extras",
              fields: [fieldGroup({ name: "badge", component: "badge" })],
            }),
            // A field group placed directly in the card: stored in a table of its own, under it.
            fieldGroup({ name: "seal", component: "badge" }),
          ],
        }),
        // Its label is set by whoever may create one: the refused person may change it, not set it.
        defineFieldGroup({
          slug: "badge",
          fields: [
            text({
              name: "label",
              access: {
                create: ({ user }: { user?: { id?: string } | null }) =>
                  user?.id !== "refused",
              },
            }),
            // Set once by whoever creates it, then kept from the refused person.
            text({
              name: "sealed",
              access: {
                update: ({ user }: { user?: { id?: string } | null }) =>
                  user?.id !== "refused",
              },
            }),
          ],
        }),
      ],
      collections: [defineCollection({ slug: "pages", ...options })],
      singles: [defineSingle({ slug: "home", ...options })],
      ...(several ? { localization: { locales, defaultLocale: "en" } } : {}),
    });
    for (const person of PEOPLE) await superAdminUser(t, person);
    const by = {
      refused: await documentRequests(t, "refused"),
      allowed: await documentRequests(t, "allowed"),
    };
    const at = (path: string, locale: string, more = "") =>
      `${path}?${several ? `locale=${locale}&fallback-locale=none` : "depth=0"}${more}`;
    const { ok, send } = by.allowed;
    const content = (locale: string, id?: unknown) => ({
      title: "one",
      lead: {
        ...(id ? { id } : {}),
        _componentType: "quote",
        words: `first ${locale}`,
        shut: `kept ${locale}`,
        pin: 5,
        size: 3,
      },
      ...(drafts ? published : {}),
    });
    let path = "singles/home";
    if (kind === "entry") {
      const { id } = await ok(
        send("POST", at("collections/pages/entries", "en"), content("en"))
      );
      path = `collections/pages/entries/${String(id)}`;
    } else {
      await ok(
        send("PATCH", at(path, "en"), { ...content("en"), _overwrite: true })
      );
    }
    for (const locale of locales.slice(1)) {
      const { lead } = await ok(send("GET", at(path, "en")));
      await ok(
        send("PATCH", at(path, locale), {
          ...content(locale, one(lead)?.id),
          _overwrite: true,
        })
      );
    }

    /** The field in a language: live, or as its editors are shown it. */
    const shown = async (locale = "en", waiting = false) => {
      const { lead } = await ok(
        send("GET", at(path, locale, waiting ? "&draft=1" : ""))
      );
      const { words, shut, pin } = one(lead) ?? {};
      return { words, shut: shut ?? null, pin: pin ?? null };
    };
    const live = (locale = "en", changed: Doc = {}) => ({
      words: `first ${locale}`,
      shut: `kept ${locale}`,
      pin: 5,
      ...changed,
    });
    /** The form's save: every field it draws, an empty one as `null`, the instance itself. */
    const save = async (person: Person, changed: Doc, more: Doc = {}) => {
      const { lead } = await by[person].ok(
        by[person].send("GET", at(path, "en", "&draft=1"))
      );
      const { shut = null, pin = null, ...held } = one(lead)!;
      return by[person].send("PATCH", at(path, "en"), {
        title: "two",
        lead: { ...held, shut, pin, ...changed },
        ...more,
        _overwrite: true,
      });
    };
    const publish = (person: Person) =>
      by[person].send("PATCH", at(path, "en"), {
        ...published,
        _overwrite: true,
      });
    const discard = (person: Person) =>
      by[person].send(
        "DELETE",
        at(`${path}/versions/working-draft`, "en", "&_overwrite=true")
      );
    /**
     * The waiting change as an earlier release stored it for a person a rule refused: without the
     * values of `names`, in whichever part holds them, and a language's held text in `shape`: by
     * field name at the instance's top level, as the release before instance-id keys wrote it, or
     * keyed by its instance's id, as this release writes it. Answers how many there were to leave
     * out.
     */
    const leaveOut = async (
      names: readonly string[],
      shape: HeldShape = "by instance id"
    ) => {
      const held = (
        await t!.adapter.select<{
          id: string;
          versionNo: number | null;
          snapshot: unknown;
        }>(VERSIONS)
      ).filter(row => row.versionNo == null);
      let dropped = 0;
      for (const { id, snapshot } of held) {
        const { lead, ...others } = parsed(snapshot);
        if (lead === undefined) continue;
        // A language's held text is keyed by its instance's id; the shared part's values are not.
        const keyed = keyedByInstance(lead);
        const values = keyed ? keyed[1] : (one(lead) ?? {});
        const rest = Object.fromEntries(
          Object.entries(values).filter(([name]) => !names.includes(name))
        );
        dropped += Object.keys(values).length - Object.keys(rest).length;
        const written =
          keyed && shape === "by instance id" ? { [keyed[0]]: rest } : rest;
        await t!.adapter.update(
          VERSIONS,
          { snapshot: { ...others, lead: written } },
          { and: [{ column: "id", op: "=", value: id }] }
        );
      }
      return dropped;
    };
    return { by, at, path, ok, save, publish, discard, shown, live, leaveOut };
  }

  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    describe.each(["entry", "Single"])("of a %s", kind => {
      const SAVES = ["a field inside", "the whole field"].flatMap(rule =>
        PEOPLE.flatMap(saver =>
          PEOPLE.map(publisher => ({ rule, saver, publisher }))
        )
      );
      it.each(SAVES)(
        "keeps the guarded values, the rule on $rule, saved by the $saver, published by the $publisher",
        async ({ rule, saver, publisher }) => {
          const { ok, save, publish, shown, live } = await boot(
            kind,
            rule,
            perLanguageStorage
          );
          // Where the whole field is theirs not to change, a refused person's words stay out.
          const changes = rule === "a field inside" || saver === "allowed";
          const after = live("en", changes ? { words: "new" } : {});

          await ok(save(saver, { words: "new" }));
          expect(await shown("en", true)).toEqual(after);
          expect(await shown()).toEqual(live());

          const { status } = await publish(publisher);
          // Their own words are the allowed person's edit: one the refused may not put live.
          const refused =
            rule === "the whole field" &&
            saver === "allowed" &&
            publisher === "refused";
          expect(status).toBe(refused ? 400 : 200);
          expect(await shown()).toEqual(refused ? live() : after);
        }
      );

      it.each(PEOPLE)(
        "is shown whole in both languages once the %s person discards the change",
        async person => {
          const { ok, save, discard, shown, live } = await boot(
            kind,
            "a field inside",
            perLanguageStorage,
            ["en", "de"]
          );
          await ok(save("refused", { words: "new" }));
          await ok(discard(person));
          for (const locale of ["en", "de"]) {
            expect(await shown(locale, true)).toEqual(live(locale));
          }
          await ok(save("allowed", { words: "edited" }, published));
          expect(await shown()).toEqual(live("en", { words: "edited" }));
          expect(await shown("de")).toEqual(live("de"));
        }
      );

      // Removing an instance removes it in every language: one a change holds without its id is
      // still the live instance, whose guarded value in another language a removal would take.
      it.each([
        ["clearing the field", null],
        ["putting another kind there", { _componentType: "note", words: "n" }],
      ])(
        "keeps the instance in every language where the refused person removes it by %s after a save that left the id out",
        async (_how, removal) => {
          const { by, at, path, ok, save, publish, shown, live } = await boot(
            kind,
            "a field inside",
            perLanguageStorage,
            ["en", "de"]
          );
          // A guarded value held in German alone: the shared number and the English text emptied.
          await ok(save("allowed", { shut: null, pin: null }, published));
          const { lead } = await ok(
            by.refused.send("GET", at(path, "en", "&draft=1"))
          );
          const { id: _stored, shut: _shut, pin: _pin, ...held } = one(lead)!;
          await ok(
            by.refused.send("PATCH", at(path, "en"), {
              lead: { ...held, words: "new" },
              _overwrite: true,
            })
          );
          await ok(
            by.refused.send("PATCH", at(path, "en"), {
              lead: removal,
              _overwrite: true,
            })
          );
          await ok(publish("allowed"));
          expect(await shown("de")).toEqual(live("de", { pin: null }));
          expect((await shown()).shut).toBeNull();
        }
      );

      // A new instance put in place of the stored one is judged by its update rules, and what it
      // holds inline is new with it: judged by its create rules, as the save that writes it judges.
      it("judges what a replacement holds inline as created, in a held change", async () => {
        const { by, at, path, ok, save, publish } = await boot(
          kind,
          "a field inside",
          perLanguageStorage
        );
        await ok(save("allowed", { shut: null, pin: null }, published));
        await ok(
          by.refused.send("PATCH", at(path, "en"), {
            lead: {
              id: randomUUID(),
              _componentType: "card",
              words: "switched",
              // Given, as a held save checks a new instance's required fields as sent.
              kind: "plain",
              extras: { badge: { label: "Fake" } },
            },
            _overwrite: true,
          })
        );
        await ok(publish("allowed"));
        const { lead } = await ok(by.allowed.send("GET", at(path, "en")));
        const extras = one(lead)?.extras as
          | { badge?: { label?: unknown } }
          | undefined;
        expect(one(lead)?._componentType).toBe("card");
        // The replacement itself landed, with its own values.
        expect(one(lead)?.words).toBe("switched");
        expect(typeof extras).toBe("object");
        expect(extras?.badge?.label ?? null).toBeNull();
      });

      // What a replacement holds inline is judged as created with it and, as the stored instance's
      // values are, by its update rules: a value set once and then kept from the refused person is
      // not set by replacing an instance where it is empty.
      it.each([false, true])(
        "keeps an inline value its update rule refuses out of a replacement, drafts: %s",
        async drafts => {
          const { by, at, path, ok, publish } = await boot(
            kind,
            "a field inside",
            perLanguageStorage,
            ["en"],
            drafts
          );
          // A card is live, its inline badge's sealed value empty.
          await ok(
            by.allowed.send("PATCH", at(path, "en"), {
              lead: {
                id: randomUUID(),
                _componentType: "card",
                words: "first card",
                kind: "plain",
                extras: { badge: {} },
              },
              ...(drafts ? published : {}),
              _overwrite: true,
            })
          );
          await ok(
            by.refused.send("PATCH", at(path, "en"), {
              lead: {
                id: randomUUID(),
                _componentType: "card",
                words: "switched",
                kind: "plain",
                extras: { badge: { sealed: "Fake" } },
              },
              _overwrite: true,
            })
          );
          if (drafts) await ok(publish("allowed"));
          const { lead } = await ok(by.allowed.send("GET", at(path, "en")));
          const extras = one(lead)?.extras as
            | { badge?: { sealed?: unknown } }
            | undefined;
          // A card stands there, and its sealed value is still empty.
          expect(one(lead)?._componentType).toBe("card");
          expect(typeof extras).toBe("object");
          expect(extras?.badge?.sealed ?? null).toBeNull();
        }
      );

      // A field group stored in a table of its own under a replacement is a new row with it, and is
      // judged by its update rules too, as what the replacement holds inline is.
      it.each([false, true])(
        "keeps a nested field group's value its update rule refuses out of a replacement, drafts: %s",
        async drafts => {
          const { by, at, path, ok, publish } = await boot(
            kind,
            "a field inside",
            perLanguageStorage,
            ["en"],
            drafts
          );
          // A card is live, with no nested badge: nothing of it is kept from the refused person, so
          // replacing it removes nothing they may not change.
          await ok(
            by.allowed.send("PATCH", at(path, "en"), {
              lead: {
                id: randomUUID(),
                _componentType: "card",
                words: "first card",
                kind: "plain",
              },
              ...(drafts ? published : {}),
              _overwrite: true,
            })
          );
          await ok(
            by.refused.send("PATCH", at(path, "en"), {
              lead: {
                id: randomUUID(),
                _componentType: "card",
                words: "switched",
                kind: "plain",
                seal: { sealed: "Fake" },
              },
              _overwrite: true,
            })
          );
          if (drafts) await ok(publish("allowed"));
          const { lead } = await ok(by.allowed.send("GET", at(path, "en")));
          // The replacement landed, and its nested badge's sealed value is still empty.
          expect(one(lead)).toMatchObject({
            _componentType: "card",
            words: "switched",
          });
          expect(one(one(lead)?.seal)?.sealed ?? null).toBeNull();
        }
      );

      // Put in place of the stored instance, a new instance of another kind is still a new row:
      // it takes its kind's defaults, whoever saves it.
      it("fills the defaults of another kind put in place of the instance", async () => {
        const { by, at, path, ok } = await boot(
          kind,
          "a field inside",
          perLanguageStorage,
          ["en"],
          false
        );
        await ok(
          by.allowed.send("PATCH", at(path, "en"), {
            lead: { _componentType: "card", words: "switched" },
            _overwrite: true,
          })
        );
        const { lead } = await ok(by.allowed.send("GET", at(path, "en")));
        expect(one(lead)).toMatchObject({
          _componentType: "card",
          words: "switched",
          kind: "plain",
          tone: "calm",
        });
      });

      // No change waits here: the save itself goes live, and leaves out what isn't theirs to change.
      it.each([
        ["a field inside", "without drafts", { words: "new" }],
        ["a field inside", "publishing in the same step", { words: "new" }],
        ["the whole field", "without drafts", {}],
        ["the whole field", "publishing in the same step", {}],
      ])(
        "stays live, the rule on %s, where the refused person saves %s",
        async (rule, how, changed) => {
          const drafts = how !== "without drafts";
          const { ok, save, shown, live, at, path, by } = await boot(
            kind,
            rule,
            perLanguageStorage,
            ["en"],
            drafts
          );
          await ok(
            save("refused", { words: "new" }, drafts ? published : undefined)
          );
          expect(await shown()).toEqual(live("en", changed));
          // The rest of what they sent is live.
          const { title } = await ok(by.allowed.send("GET", at(path, "en")));
          expect(title).toBe("two");
        }
      );

      // Sent without an id, an instance of the stored one's kind is the stored one: the save that
      // keeps what its writer may not change takes it so too, or judges it as a new instance and
      // parks their value in the change for the next publish to put live.
      it.each([
        ["without an id", undefined],
        ["with an empty id", ""],
      ])(
        "keeps a guarded value the refused person sends in the instance %s",
        async (_how, id) => {
          const { by, at, path, ok, publish, shown, live } = await boot(
            kind,
            "a field inside",
            perLanguageStorage
          );
          const { lead } = await ok(
            by.refused.send("GET", at(path, "en", "&draft=1"))
          );
          const { id: _stored, ...held } = one(lead)!;
          await ok(
            by.refused.send("PATCH", at(path, "en"), {
              lead: {
                ...held,
                ...(id === undefined ? {} : { id }),
                words: "new",
                shut: "Fake",
              },
              _overwrite: true,
            })
          );
          const after = live("en", { words: "new" });
          expect(await shown("en", true)).toEqual(after);

          await ok(publish("allowed"));
          expect(await shown()).toEqual(after);
        }
      );

      // A save that sends the instance without its id leaves a change that holds it so: the next
      // save of it, without its id too, is still of the stored instance, judged by its update
      // rules against the live rows, as its publish is.
      it("keeps a guarded value the refused person sends after a save that left the id out", async () => {
        const { by, at, path, ok, publish, shown, live } = await boot(
          kind,
          "a field inside",
          perLanguageStorage
        );
        const { lead } = await ok(
          by.refused.send("GET", at(path, "en", "&draft=1"))
        );
        const { id: _stored, shut: _shut, pin: _pin, ...held } = one(lead)!;
        await ok(
          by.refused.send("PATCH", at(path, "en"), {
            lead: { ...held, words: "new" },
            _overwrite: true,
          })
        );
        await ok(
          by.refused.send("PATCH", at(path, "en"), {
            lead: { _componentType: "quote", words: "new", shut: "Fake" },
            _overwrite: true,
          })
        );
        const after = live("en", { words: "new" });
        expect(await shown("en", true)).toEqual(after);

        await ok(publish("allowed"));
        expect(await shown()).toEqual(after);
      });

      // A field holding one instance replaces it in place, whatever id or kind it is sent as: the
      // instance put there is the field's one, judged by its update rules as the stored one is.
      it.each(
        [
          ["with an id of its own", ["quote"]],
          ["by another kind, then its own again", ["note", "quote"]],
        ].flatMap(([how, kinds]) =>
          [false, true].map(drafts => ({
            how,
            kinds: kinds as string[],
            drafts,
          }))
        )
      )(
        "keeps a guarded value empty where the refused person replaces the instance $how, drafts: $drafts",
        async ({ kinds, drafts }) => {
          const { by, at, path, ok, save, publish, shown, live } = await boot(
            kind,
            "a field inside",
            perLanguageStorage,
            ["en"],
            drafts
          );
          const emptied = { shut: null, pin: null };
          await ok(save("allowed", emptied, drafts ? published : {}));
          for (const each of kinds) {
            await ok(
              by.refused.send("PATCH", at(path, "en"), {
                lead: {
                  id: randomUUID(),
                  _componentType: each,
                  words: "new",
                  ...(each === "quote" ? { shut: "Fake" } : {}),
                },
                _overwrite: true,
              })
            );
          }
          // Held, the change is put live by somebody who may set the value.
          if (drafts) await ok(publish("allowed"));
          expect(await shown()).toEqual(
            live("en", { words: "new", ...emptied })
          );
        }
      );

      // A removal its guarded value refuses keeps the instance as the held change holds it: what
      // the change already edited in the instance stays, and only the guarded value is the live one.
      it("keeps the held change's edits where its removal is refused", async () => {
        const { by, at, path, ok, save, shown, live } = await boot(
          kind,
          "a field inside",
          perLanguageStorage
        );
        await ok(save("refused", { words: "edited" }));
        expect(await shown("en", true)).toEqual(
          live("en", { words: "edited" })
        );
        await ok(
          by.refused.send("PATCH", at(path, "en"), {
            lead: null,
            _overwrite: true,
          })
        );
        expect(await shown("en", true)).toEqual(
          live("en", { words: "edited" })
        );
      });

      // The held change's edits stay through what follows: the guarded value sent back changed, and
      // a publish, by somebody allowed or by the refused person themselves.
      it.each(["allowed", "refused"] as const)(
        "keeps the held change's edits through a publish by the %s person",
        async publisher => {
          const { by, at, path, ok, save, publish, shown, live } = await boot(
            kind,
            "a field inside",
            perLanguageStorage
          );
          await ok(save("refused", { words: "edited" }));
          await ok(
            by.refused.send("PATCH", at(path, "en"), {
              lead: null,
              _overwrite: true,
            })
          );
          // Sent back, changed where its rule refuses: still the held value.
          await ok(save("refused", { shut: "Fake" }));
          expect(await shown("en", true)).toEqual(
            live("en", { words: "edited" })
          );
          await ok(publish(publisher));
          expect(await shown()).toEqual(live("en", { words: "edited" }));
        }
      );

      // A field group stored in its own table inside the instance is kept the same way: cleared, its
      // guarded value keeps it, as the held change holds it.
      it("keeps the held change's edits to a nested field group whose removal is refused", async () => {
        const { by, at, path, ok } = await boot(
          kind,
          "a field inside",
          perLanguageStorage
        );
        const readSeal = async (waiting: boolean) => {
          const { lead } = await ok(
            by.allowed.send("GET", at(path, "en", waiting ? "&draft=1" : ""))
          );
          const { label, sealed } = (one(one(lead)?.seal) ?? {}) as Doc;
          return { label: label ?? null, sealed: sealed ?? null };
        };
        const card = async (person: "allowed" | "refused", seal: unknown) => {
          const { lead } = await ok(
            by[person].send("GET", at(path, "en", "&draft=1"))
          );
          const { id } = one(lead) ?? {};
          return ok(
            by[person].send("PATCH", at(path, "en"), {
              lead: {
                id,
                _componentType: "card",
                words: "a card",
                kind: "plain",
                seal,
              },
              ...(person === "allowed" ? published : {}),
              _overwrite: true,
            })
          );
        };
        // A card whose nested badge holds a sealed value, live.
        await ok(
          by.allowed.send("PATCH", at(path, "en"), {
            lead: {
              id: randomUUID(),
              _componentType: "card",
              words: "a card",
              kind: "plain",
              seal: { label: "first", sealed: "kept" },
            },
            ...published,
            _overwrite: true,
          })
        );
        const { lead } = await ok(
          by.refused.send("GET", at(path, "en", "&draft=1"))
        );
        const seal = one(one(lead)?.seal) as Doc;
        // The refused person edits the badge in a held change, then clears it.
        await card("refused", { ...seal, label: "edited" });
        await card("refused", null);
        expect(await readSeal(true)).toEqual({
          label: "edited",
          sealed: "kept",
        });
      });

      it("stays empty where somebody who may change it emptied it", async () => {
        const { ok, save, publish, shown, live } = await boot(
          kind,
          "a field inside",
          perLanguageStorage
        );
        const emptied = { shut: null, pin: null };
        await ok(save("allowed", emptied));
        expect(await shown("en", true)).toEqual(live("en", emptied));
        expect((await publish("refused")).status).toBe(400);
        await ok(publish("allowed"));
        expect(await shown()).toEqual(live("en", emptied));
      });
    });
  });

  // Kept by part, as every installation keeps its drafts, a release before stored the change of a
  // person the rule refused without the guarded values, in either part.
  describe.each(["entry", "Single"])(
    "in a change of a %s an earlier release held",
    kind => {
      it.each(
        HELD_SHAPES.flatMap(shape => PEOPLE.map(person => ({ shape, person })))
      )(
        "is shown and goes live as it is live, published by the $person person from the form (held text $shape)",
        async ({ shape, person }) => {
          const { ok, save, shown, live, leaveOut } = await boot(
            kind,
            "a field inside",
            true,
            ["en", "de"]
          );
          // An edit of the number starts the shared part, which that release wrote with every save.
          await ok(save("allowed", { pin: 7 }));
          await ok(save("refused", { words: "new" }));
          // What makes this the earlier release's change: both values were there to leave out.
          expect(await leaveOut(["shut", "pin"], shape)).toBe(2);

          expect(await shown("en", true)).toEqual(live("en", { words: "new" }));
          expect(await shown("de", true)).toEqual(live("de"));
          await ok(save(person, { words: "new" }, published));
          expect(await shown()).toEqual(live("en", { words: "new" }));
          expect(await shown("de")).toEqual(live("de"));
        }
      );

      // Only the live instance itself lends a value: another one of the same kind has its own.
      it("takes nothing from the live instance for another one put in its place", async () => {
        const { by, at, path, ok, publish } = await boot(
          kind,
          "a field inside",
          true
        );
        await ok(
          by.allowed.send("PATCH", at(path, "en"), {
            lead: { id: randomUUID(), _componentType: "quote", words: "other" },
            _overwrite: true,
          })
        );
        const values = async (more = "") => {
          const { lead } = await ok(
            by.allowed.send("GET", at(path, "en", more))
          );
          const { words, shut, pin, size } = one(lead)!;
          return [words, shut ?? null, pin ?? null, size ?? null];
        };
        expect(await values("&draft=1")).toEqual(["other", null, null, null]);
        await ok(publish("allowed"));
        expect(await values()).toEqual(["other", null, null, null]);
      });
    }
  );
});
