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
type Person = (typeof PEOPLE)[number];
const published = { status: "published" };

const access = {
  update: ({ user }: { user?: { id?: string } | null }) =>
    user?.id !== "refused",
};
/** Values the refused person may not even read, told apart from everything else in an answer. */
const HIDDEN = { secret: 48_151_623, veil: "behind the veil" };
const hidden = {
  read: ({ user }: { user?: { id?: string } | null }) => user?.id !== "refused",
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
    locales = ["en"]
  ) {
    const guarded = rule === "a field inside" ? { access } : {};
    const several = locales.length > 1;
    const options = {
      ...(several ? { localized: true } : {}),
      status: true,
      versions: { drafts: true },
      fields: [
        text({ name: "title" }),
        fieldGroup({
          name: "lead",
          components: ["quote", "note"],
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
            number({ name: "secret", localized: false, access: hidden }),
            text({ name: "veil", access: hidden }),
          ],
        }),
        defineFieldGroup({ slug: "note", fields: [text({ name: "words" })] }),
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
        ...HIDDEN,
      },
      ...published,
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
     * values of `names`, in whichever part holds them. Answers how many there were to leave out.
     */
    const leaveOut = async (names: readonly string[]) => {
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
        const rest = Object.fromEntries(
          Object.entries(one(lead) ?? {}).filter(
            ([name]) => !names.includes(name)
          )
        );
        dropped +=
          Object.keys(one(lead) ?? {}).length - Object.keys(rest).length;
        await t!.adapter.update(
          VERSIONS,
          { snapshot: { ...others, lead: rest } },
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
      it.each(PEOPLE)(
        "is shown and goes live as it is live, published by the %s person from the form",
        async person => {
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
          expect(await leaveOut(["shut", "pin"])).toBe(2);

          expect(await shown("en", true)).toEqual(live("en", { words: "new" }));
          expect(await shown("de", true)).toEqual(live("de"));
          await ok(save(person, { words: "new" }, published));
          expect(await shown()).toEqual(live("en", { words: "new" }));
          expect(await shown("de")).toEqual(live("de"));
        }
      );

      // The live value stands in for the missing one, so whoever may not read it must not meet it
      // there either: not in the form's read, not in the API's, not in the history.
      it("gives a person nothing of a missing value they may not read", async () => {
        const { by, at, path, ok, save, leaveOut } = await boot(
          kind,
          "a field inside",
          true
        );
        await ok(save("allowed", { pin: 7 }));
        expect(await leaveOut(["secret", "veil"])).toBeGreaterThan(0);
        // The next save records a version of the change as it is read now.
        await ok(save("refused", { words: "new" }));

        const answers = async (person: Person) => {
          const { send } = by[person];
          const form = await send("GET", at(path, "en", "&draft=1"));
          const asked = {
            draft: true,
            status: "all" as const,
            user: { id: person },
            overrideAccess: false,
          };
          const api =
            kind === "entry"
              ? await t!.nextly.findByID({
                  collection: "pages",
                  id: path.split("/").at(-1)!,
                  ...asked,
                })
              : await t!.nextly.findSingle({ slug: "home", ...asked });
          const { json } = await send("GET", `${path}/versions?limit=50`);
          const versions = await Promise.all(
            ((json.items ?? json.data) as Doc[])
              .filter(({ versionNo }) => versionNo != null)
              .map(({ versionNo }) =>
                send("GET", `${path}/versions/${String(versionNo)}`)
              )
          );
          return {
            "the form's read": form.json,
            "the API's read": api,
            // A version names the fields it withheld in a list of its own, value or none.
            "the history": versions.map(
              ({ json: { withheld: _, ...version } }) => version
            ),
          };
        };
        // The control: whoever may read them is given both, in each of the three.
        for (const [where, answer] of Object.entries(
          await answers("allowed")
        )) {
          expect(JSON.stringify(answer), where).toContain(
            String(HIDDEN.secret)
          );
          expect(JSON.stringify(answer), where).toContain(HIDDEN.veil);
        }
        for (const [where, answer] of Object.entries(
          await answers("refused")
        )) {
          const told = JSON.stringify(answer);
          expect(told, where).toContain("new");
          for (const part of [
            String(HIDDEN.secret),
            HIDDEN.veil,
            ...Object.keys(HIDDEN),
          ]) {
            expect(told, where).not.toContain(part);
          }
        }
      });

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
          const { words, shut, pin, secret } = one(lead)!;
          return [words, shut ?? null, pin ?? null, secret ?? null];
        };
        expect(await values("&draft=1")).toEqual(["other", null, null, null]);
        await ok(publish("allowed"));
        expect(await values()).toEqual(["other", null, null, null]);
      });
    }
  );
});
