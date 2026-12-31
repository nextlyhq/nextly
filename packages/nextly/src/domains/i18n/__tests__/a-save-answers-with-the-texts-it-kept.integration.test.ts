/**
 * A save of one field, or of the status alone, answers with the document's translated texts as the same caller's read gives
 * them, and that answer sent back as it is changes none of them: in a repeater, a group and a field
 * group, for a Single, with an entry beside it, in both languages and on both storage layouts.
 *
 * The plausible broken answer carries the translated values this save wrote and no others. A
 * container's rows are in it all the same, without their texts, and a container is written whole:
 * sent back, they take the stored texts of that language away. The editor's Unpublish sends the
 * status alone and starts its form from that answer.
 */

process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  number,
  repeater,
  text,
  type FieldConfig,
} from "../../../config";
import { seedPermissionsAndRolePresets } from "../../../init/seed-permissions";
import { STORAGE_MODES } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { ServiceContainer } from "../../../services/index";

type Doc = Record<string, unknown>;
type Method = "GET" | "POST" | "PATCH";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** A text everyone reads, one only who holds every right reads, and a shared value beside them. */
const texts = (): FieldConfig[] => [
  text({ name: "note", localized: true }),
  text({
    name: "closed",
    localized: true,
    access: { read: ({ roles }) => roles.includes("super-admin") },
  }),
  number({ name: "size", localized: false }),
];
const FIELDS = [
  text({ name: "title" }),
  ...texts(),
  repeater({ name: "lines", fields: texts() }),
  group({ name: "box", fields: texts() }),
  fieldGroup({ name: "hero", component: "hero" }),
];
const values = (where: string, language: string): Doc => ({
  note: `${where} ${language}`,
  closed: `closed ${where} ${language}`,
  size: 3,
});
const content = (language: string, stored: Doc = {}): Doc => {
  const ids = (stored.lines as Doc[] | undefined) ?? [];
  const hero = stored.hero as Doc | undefined;
  const inner = (hero?.lines as Doc[] | undefined) ?? [];
  const own = (row: Doc | undefined) => (row ? { id: row.id } : {});
  return {
    title: `title ${language}`,
    ...values("top", language),
    lines: ["first", "second"].map((name, at) => ({
      ...own(ids[at]),
      ...values(name, language),
    })),
    box: values("box", language),
    hero: {
      ...own(hero),
      ...values("hero", language),
      lines: [{ ...own(inner[0]), ...values("in the hero", language) }],
    },
  };
};

/** Every text and shared value by its place; nothing there reads as `null`. */
const placesOf = (document: Doc): Doc => {
  const at = (level: unknown) => {
    const { note, closed, size } = (level ?? {}) as Doc;
    return [note ?? null, closed ?? null, size ?? null];
  };
  const rows = (list: unknown) => ((list ?? []) as Doc[]).map(at);
  const hero = document.hero as Doc | undefined;
  return {
    top: at(document),
    lines: rows(document.lines),
    box: at(document.box),
    hero: at(hero),
    "lines in the hero": rows(hero?.lines),
  };
};

/** The languages a site has, and the ways a save goes that are tried with them. */
const SITES = [
  {
    languages: ["en", "de"],
    ways: ["without drafts", "published", "held as a draft", "unpublished"],
  },
  { languages: ["en"], ways: ["without drafts", "unpublished"] },
] as const;

const CASES = getConfiguredTestDialects().flatMap(dialect =>
  STORAGE_MODES.flatMap(storage =>
    (["Single", "entry"] as const).flatMap(kind =>
      SITES.flatMap(({ languages, ways }) =>
        ways.map(way => ({ dialect, storage, kind, languages, way }))
      )
    )
  )
);

describe.each(CASES)(
  "a $kind's answer to a save of one value ($dialect, $storage.name, $way, languages: $languages)",
  ({ dialect, storage, kind, way, languages }) => {
    const drafts = way !== "without drafts";
    const held = way === "held as a draft";
    const unpublished = way === "unpublished";
    const change: Doc = unpublished ? {} : { title: "Other" };

    async function boot() {
      const shared = {
        localized: true,
        fields: FIELDS,
        ...(drafts ? { status: true, versions: { drafts: true } } : {}),
      } as const;
      current = await createTestNextly({
        dialect,
        perLanguageStorage: storage.perLanguageStorage,
        localization: { locales: [...languages], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "hero",
            localized: true,
            fields: [...texts(), repeater({ name: "lines", fields: texts() })],
          }),
        ],
        collections: [defineCollection({ slug: "pages", ...shared } as never)],
        singles: [defineSingle({ slug: "home", ...shared } as never)],
      });
      const t = current;
      const slug = kind === "entry" ? "pages" : "home";
      await superAdminUser(t, "boss");
      const keys = t.getService("apiKeyService");
      const { key: boss } = await keys.createApiKey("boss", {
        name: "boss",
        tokenType: "full-access",
        expiresIn: "unlimited",
      });
      await seedPermissionsAndRolePresets();
      const permissions = await t.adapter.select<{ id: string; slug: string }>(
        "permissions",
        {}
      );
      const wanted = ["read", "update", "publish", "unpublish"].map(
        does => `${does}-${slug}`
      );
      const role = await new ServiceContainer(t.adapter).roles.createRole({
        name: "Editor of it",
        slug: "editor-of-it",
        permissionIds: permissions
          .filter(permission => wanted.includes(permission.slug))
          .map(permission => permission.id),
      });
      const { key: editor } = await keys.createApiKey("boss", {
        name: "editor",
        tokenType: "role-based",
        roleId: role.id,
        expiresIn: "unlimited",
      });

      const handlers = createDynamicHandlers();
      const call = async (
        as: string,
        method: Method,
        path: string,
        body?: Doc
      ) => {
        const response = await handlers[method](
          new Request(`http://localhost/api/${path}`, {
            method,
            headers: {
              origin: "http://localhost",
              "content-type": "application/json",
              authorization: `Bearer ${as}`,
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
          }),
          {
            params: Promise.resolve({ params: path.split("?")[0]!.split("/") }),
          }
        );
        const json = (await response.json()) as Doc;
        expect(response.status, JSON.stringify(json)).toBeLessThan(300);
        return (json.item ?? json.data ?? json) as Doc;
      };
      const live = drafts ? { status: "published" } : {};
      let at = "singles/home";
      if (kind === "entry") {
        const made = await call(boss, "POST", "collections/pages/entries", {
          ...content("en"),
          ...live,
          slug: "one",
        });
        at = `collections/pages/entries/${String(made.id)}`;
      }
      const read = (as: string, locale: string) =>
        call(
          as,
          "GET",
          `${at}?locale=${locale}&fallback-locale=none&depth=0${held || unpublished ? "&draft=1&status=all" : ""}`
        );
      const write = (as: string, locale: string, body: Doc) =>
        call(as, "PATCH", `${at}?locale=${locale}`, {
          ...body,
          _overwrite: true,
        });
      if (kind === "Single")
        await write(boss, "en", { ...content("en"), ...live });
      const stored = await read(boss, "en");
      if (languages.length > 1) {
        await write(boss, "de", { ...content("de", stored), ...live });
      }
      /** A save in the way of this case: live at once, or held as a draft. */
      const save = (as: string, locale: string, body: Doc) =>
        write(as, locale, {
          ...body,
          status: held ? undefined : unpublished ? "draft" : live.status,
        });
      /** Every language as who may read everything sees it. */
      const everything = async () => {
        const seen: Record<string, Doc> = {};
        for (const language of languages) {
          seen[language] = placesOf(await read(boss, language));
        }
        return seen;
      };
      const before = await everything();
      // All of it is there to lose.
      for (const language of languages) {
        expect(before[language]).toEqual(placesOf(content(language)));
      }
      return { read, save, everything, before, as: { boss, editor } };
    }

    describe.each(["boss", "editor"] as const)("to the %s", who => {
      it.each([...languages])(
        "holds what their read does, in %s",
        async locale => {
          const { read, save, as } = await boot();
          const answer = await save(as[who], locale, change);
          const told = placesOf(answer);
          expect(told).toEqual(placesOf(await read(as[who], locale)));
          if (who === "editor") {
            expect(JSON.stringify(answer)).not.toContain("closed");
          }
        }
      );

      it.each([...languages])(
        "sent back as it is, twice, takes nothing away, in %s",
        async locale => {
          const { save, everything, before, as } = await boot();
          let answer = await save(as[who], locale, change);
          expect(await everything(), "by that save").toEqual(before);
          for (const time of ["once", "twice"]) {
            answer = await save(as[who], locale, answer);
            expect(await everything(), time).toEqual(before);
          }
        }
      );
    });
  }
);
