/**
 * The words authors save on the Visitor words screen, against a real
 * database, on every dialect configured: kept per language through the
 * plugin's route, refused to a person without the permission and to any
 * other way in, refused when someone else saved first, and read by the next
 * description of a placed form, kept under the tag a save expires, the
 * default back once a word is cleared.
 *
 * The page builder is stood in for by a plugin under its name offering its
 * `forms` service, so this plugin is tested without importing it.
 */

// Read once, when the harness validates its environment; sessions are signed
// with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { definePlugin } from "@nextlyhq/plugin-sdk";
import type { FormProvider } from "@nextlyhq/plugin-sdk/blocks";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FORMS_PROVIDER_ID } from "../form-provider/provider";
import { formBuilder } from "../plugin";
import {
  VISITOR_WORDS_SLUG,
  visitorWordsCacheTags,
} from "../utils/saved-visitor-words";
import type { VisitorWordsRead } from "../visitor-words-contract";

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);
const ROUTE = "plugins/@nextlyhq/plugin-form-builder/visitor-words";

/** The providers registered with the stand-in page builder, this boot. */
const registered: FormProvider[] = [];

/** A page builder offering only its `forms` service, as the real one does. */
const pageBuilderStandIn = definePlugin({
  name: "@nextlyhq/plugin-page-builder",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    services: {
      forms: () => ({
        register: (provider: FormProvider) => {
          registered.push(provider);
        },
      }),
    },
  },
} as never);

/** One request through core's handler, signed in with `cookie`. */
function rest(
  method: "GET" | "PUT" | "PATCH",
  path: string,
  cookie: string,
  body?: unknown
): Promise<Response> {
  const headers: Record<string, string> = {
    origin: ORIGIN,
    cookie: `${cookie}; nextly_csrf=${CSRF}`,
    "x-csrf-token": CSRF,
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  return createDynamicHandlers()[method](
    new Request(`${ORIGIN}/api/${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ params: path.split("?")[0]!.split("/") }) }
  );
}

describe.each(getConfiguredTestDialects())(
  "the words authors save for visitors (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let services: ServiceContainer;
    let owner: string;
    let formId: string;
    let provider: FormProvider;

    /** A signed-in person: the owner, or one holding the preset `preset`. */
    async function person(name: string, preset?: string): Promise<string> {
      const email = `${name}@visitor-words.test`;
      const made = await t.nextly.users.create({
        email,
        password: "Password123!",
        data: { name, isActive: true },
      });
      if (preset !== undefined) {
        const role = await services.roles.findRoleIdBySlug(preset);
        if (!role) throw new Error(`the ${preset} preset was not seeded`);
        const assigned = await services.userRoles.assignRoleToUser(
          made.item.id,
          String(role.id)
        );
        if (!assigned.success) throw new Error("the role was not assigned");
      }
      const token = await signAccessToken(
        buildClaims({
          userId: made.item.id,
          email,
          name,
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      return `nextly_session=${token}`;
    }

    /** One language's words, as the screen reads them. */
    async function read(language: string): Promise<VisitorWordsRead> {
      const response = await rest(
        "GET",
        `${ROUTE}?language=${language}`,
        owner
      );
      expect(response.status).toBe(200);
      return (await response.json()) as VisitorWordsRead;
    }

    /** A save of one language's words, from the version just read. */
    async function save(
      language: string,
      words: Record<string, string>,
      cookie = owner
    ): Promise<Response> {
      const { version } = await read(language);
      return rest("PUT", ROUTE, cookie, { language, version, words });
    }

    /** The word the next description of the placed form shows in `locale`. */
    async function described(locale: string): Promise<string | undefined> {
      const description = await provider.describe(formId, {
        access: { as: "public" },
        locale,
      });
      if ("unavailable" in description) throw new Error("described as gone");
      return description.words?.choose;
    }

    beforeAll(async () => {
      registered.length = 0;
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        plugins: [pageBuilderStandIn, formBuilder().plugin],
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
        seedPublic: true,
      });
      services = new ServiceContainer(t.adapter);
      // The instance's first user is its super-admin.
      owner = await person("owner");
      formId = String(
        (
          await t.nextly.create({
            collection: "forms",
            data: {
              name: "Contact",
              slug: "contact",
              status: "published",
              fields: [
                {
                  type: "select",
                  name: "topic",
                  label: "Topic",
                  options: [{ value: "sales", label: "Sales" }],
                },
              ],
            },
          })
        ).item.id
      );
      const found = registered.find(each => each.id === FORMS_PROVIDER_ID);
      if (found === undefined) throw new Error("no provider registered");
      provider = found;
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
    });

    it("keeps each language's words apart, read back per language", async () => {
      expect((await save("fr", { choose: "Faites votre choix…" })).status).toBe(
        200
      );
      expect((await save("en", { other: "Something else" })).status).toBe(200);
      const french = await read("fr");
      const english = await read("en");
      const saved = (each: VisitorWordsRead, key: string) =>
        each.words.find(word => word.key === key)?.saved;
      expect(saved(french, "choose")).toBe("Faites votre choix…");
      expect(saved(french, "other")).toBe("");
      expect(saved(english, "other")).toBe("Something else");
      expect(saved(english, "choose")).toBe("");
      // Stored as one value keyed by language.
      const stored = await t.nextly.findSingle({
        slug: VISITOR_WORDS_SLUG,
        overrideAccess: true,
        depth: 0,
      });
      expect((stored as { words?: unknown }).words).toEqual({
        fr: { choose: "Faites votre choix…" },
        en: { other: "Something else" },
      });
    });

    it("reaches the next description of a placed form, and the default comes back once cleared", async () => {
      expect((await save("fr", { choose: "Faites votre choix…" })).status).toBe(
        200
      );
      expect(await described("fr")).toBe("Faites votre choix…");
      // Never lent to another language.
      expect(await described("en")).toBe("Choose…");
      expect((await save("fr", { choose: "" })).status).toBe(200);
      expect(await described("fr")).toBe("Sélectionnez…");
    });

    it("is kept under the tag a save of the words expires, beside the form's own", () => {
      // The Single expires these tags on every write (its `revalidate.tags`,
      // `utils/saved-visitor-words.test.ts`); a placed form's description is
      // kept under them, so a save refreshes every page that draws a form.
      expect(provider.cacheTags?.(formId)).toEqual([
        `nextly:forms:id:${formId}`,
        ...visitorWordsCacheTags(),
      ]);
    });

    it("answers a save with the version it made, which the next save is made from", async () => {
      const first = await save("en", { other: "First" });
      expect(first.status).toBe(200);
      const { item } = (await first.json()) as { item: VisitorWordsRead };
      expect(item.version).toBe((await read("en")).version);
      const second = await rest("PUT", ROUTE, owner, {
        language: "en",
        version: item.version,
        words: { other: "Second" },
      });
      expect(second.status).toBe(200);
    });

    it("refuses a save made from a version someone else's save replaced", async () => {
      const { version } = await read("fr");
      expect((await save("en", { submit: "Ask us" })).status).toBe(200);
      const late = await rest("PUT", ROUTE, owner, {
        language: "fr",
        version,
        words: { other: "Trop tard" },
      });
      expect(late.status).toBe(409);
      expect(JSON.stringify(await late.json())).toContain(
        "Someone else saved these words; reload to see their changes."
      );
      const french = await read("fr");
      expect(french.words.find(word => word.key === "other")?.saved).not.toBe(
        "Trop tard"
      );
    });

    it("refuses a word that drops a placeholder, and a language the site doesn't serve", async () => {
      const dropped = await save("fr", { hintRange: "Choisissez {min}." });
      expect(dropped.status).toBe(400);
      expect(JSON.stringify(await dropped.json())).toContain("Keep {max}");
      const { version } = await read("en");
      const elsewhere = await rest("PUT", ROUTE, owner, {
        language: "de",
        version,
        words: {},
      });
      expect(elsewhere.status).toBe(400);
    });

    it("refuses a person without the permission, reading or saving", async () => {
      // An Editor may change forms, and not the words every form shows.
      const editor = await person("editor", "editor");
      expect((await rest("GET", ROUTE, editor)).status).toBe(403);
      const { version } = await read("en");
      const refused = await rest("PUT", ROUTE, editor, {
        language: "en",
        version,
        words: { submit: "Hijacked" },
      });
      expect(refused.status).toBe(403);
      expect(
        (await read("en")).words.find(word => word.key === "submit")?.saved
      ).not.toBe("Hijacked");
    });

    it("refuses a write to the Single that does not come through the route", async () => {
      await expect(
        t.nextly.updateSingle({
          slug: VISITOR_WORDS_SLUG,
          data: {
            words: { en: { hintRange: "No numbers" } },
            _overwrite: true,
          },
          overrideAccess: true,
        })
      ).rejects.toThrow(/Visitor words are changed in Forms/);
    });
  }
);
