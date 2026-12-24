/**
 * Whether a Single's preview link names a language: the schema the admin reads
 * says so, and the mint route agrees with it, on per-language storage as every
 * installation runs it.
 *
 * Every installation keeps a translatable field's values per language, so an
 * untranslated Single with a text field holds a value in each language too, and
 * a link naming no language would reach each of them: the mint refuses one. An
 * admin that decided from the Single's own `localized` flag minted with no
 * language there, and every such link was refused. The schema read now carries
 * the mint's own answer, and the language a link names when the editor names
 * none.
 *
 * What separates the correct read from the broken one: for each kind of
 * Single, a link minted as the read says (with its language where it says one
 * is needed, without one where it says none is) is made, and one minted the
 * other way is refused where the read says a language is needed.
 *
 * @module api/__tests__/single-preview-link-language.integration.test
 */

// Sessions and preview links sign with keys derived from this; set before any
// module reads env.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../__tests__/storage-layout";
import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import { defineSingle, number, text } from "../../config";
import type { LocalizationConfig } from "../../domains/i18n/config/types";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { GET as getSchemaRoute } from "../singles-schema-detail";

// Written for per-language storage as every installation runs it (`storage-layout`).
perLanguageStorageSuite();

const SECRET = process.env.NEXTLY_SECRET;

/** Translated: a document per language. */
const TRANSLATED = "translated-page";
/** Untranslated, with a text field the site keeps per language. */
const UNTRANSLATED = "untranslated-page";
/** Untranslated, with no translatable field: the same in every language. */
const SHARED = "shared-page";

const PREVIEW = { preview: { url: () => "/" } };

function singles(localized: boolean) {
  return [
    ...(localized
      ? [
          defineSingle({
            slug: TRANSLATED,
            localized: true,
            status: true,
            fields: [text({ name: "heading" })],
            admin: PREVIEW,
          }),
        ]
      : []),
    defineSingle({
      slug: UNTRANSLATED,
      status: true,
      fields: [text({ name: "heading" })],
      admin: PREVIEW,
    }),
    defineSingle({
      slug: SHARED,
      status: true,
      fields: [number({ name: "views" })],
      admin: PREVIEW,
    }),
  ];
}

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/**
 * An install with the Singles above, a stored row for each so there is a
 * document to preview, and its first account, which is its administrator.
 */
async function boot(
  dialect: TestDialect,
  localization: LocalizationConfig | undefined
): Promise<{ founder: string; slugs: string[] }> {
  const defined = singles(localization !== undefined);
  current = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    singles: defined,
    ...(localization === undefined ? {} : { localization }),
  });
  const settings = current.getService("generalSettingsService") as unknown as {
    updateSettings: (data: Record<string, unknown>) => Promise<unknown>;
  };
  await settings.updateSettings({ siteUrl: "https://site.example" });
  const created = await (
    current.nextly as unknown as {
      users: {
        create: (a: {
          data: Record<string, unknown>;
        }) => Promise<{ item: { id: string } }>;
      };
    }
  ).users.create({
    data: {
      email: "founder@example.com",
      password: "Password123!",
      name: "Founder",
      isActive: true,
    },
  });
  for (const single of defined) {
    await current.nextly.updateSingle({
      slug: single.slug,
      data: { _overwrite: true },
    } as never);
  }
  return {
    founder: String(created.item.id),
    slugs: defined.map(single => single.slug),
  };
}

async function cookieOf(userId: string): Promise<string> {
  const token = await signAccessToken(
    buildClaims({
      userId,
      email: "founder@example.com",
      name: "Founder",
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    SECRET!
  );
  return `nextly_session=${token}`;
}

/** A request to the catch-all handler, signed in as `userId`. */
async function call(
  userId: string,
  method: "GET" | "POST",
  segments: string[],
  body?: unknown
): Promise<Response> {
  const headers: Record<string, string> = {
    cookie: await cookieOf(userId),
    origin: "http://localhost",
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  const request = new Request(`http://localhost/api/${segments.join("/")}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const context = { params: Promise.resolve({ params: segments }) };
  const handlers = createDynamicHandlers();
  return method === "GET"
    ? handlers.GET(request, context)
    : handlers.POST(request, context);
}

interface LinkLanguage {
  required: boolean;
  defaultLocale: string | null;
}

/**
 * What each road the admin reads a Single's schema by says about its links:
 * the catch-all handler's and the schema route's. Both must say it, and say
 * the same.
 */
async function linkLanguageOf(
  userId: string,
  slug: string
): Promise<LinkLanguage> {
  const dispatched = await call(userId, "GET", ["singles", slug, "schema"]);
  expect(dispatched.status, await dispatched.clone().text()).toBe(200);
  const routed = await getSchemaRoute(
    new Request(`http://localhost/api/singles/${slug}/schema`, {
      headers: { cookie: await cookieOf(userId), origin: "http://localhost" },
    }),
    { params: Promise.resolve({ slug }) }
  );
  expect(routed.status, await routed.clone().text()).toBe(200);
  const read = async (response: Response) =>
    (
      (await response.json()) as {
        previewLinkLanguage?: LinkLanguage;
      }
    ).previewLinkLanguage;
  const fromDispatcher = await read(dispatched);
  expect(fromDispatcher, `${slug}: the schema read names it`).toBeDefined();
  expect(await read(routed), `${slug}: both roads say the same`).toEqual(
    fromDispatcher
  );
  return fromDispatcher!;
}

async function mintStatus(
  userId: string,
  slug: string,
  locale: string | null
): Promise<number> {
  const response = await call(userId, "POST", ["preview-links"], {
    single: slug,
    ...(locale === null ? {} : { locale }),
  });
  return response.status;
}

describe.each(getConfiguredTestDialects())(
  "a Single's preview link language (%s)",
  dialect => {
    it.each([
      [
        "a site with languages",
        { locales: ["en", "es"], defaultLocale: "en" } as LocalizationConfig,
      ],
      ["a site that declares none", undefined],
    ])(
      "on %s, a link minted as the schema read says is made, and one naming no language where it needs one is refused",
      async (_site, localization) => {
        const { founder, slugs } = await boot(dialect, localization);
        const seen: Record<string, LinkLanguage> = {};
        for (const slug of slugs) {
          const language = await linkLanguageOf(founder, slug);
          seen[slug] = language;
          if (language.required) {
            expect(
              language.defaultLocale,
              `${slug}: a language to name`
            ).toEqual(expect.any(String));
            expect(
              await mintStatus(founder, slug, language.defaultLocale),
              `${slug}: minted with its default language`
            ).toBe(200);
            expect(
              await mintStatus(founder, slug, null),
              `${slug}: minted with no language`
            ).toBe(400);
          } else {
            expect(language.defaultLocale, `${slug}: no language`).toBeNull();
            expect(
              await mintStatus(founder, slug, null),
              `${slug}: minted with no language`
            ).toBe(200);
          }
        }
        // Each kind of Single answers as its storage says: the text an
        // untranslated Single keeps per language needs a language as surely as
        // a translated Single's does, and a Single with nothing translatable
        // needs none.
        if (localization !== undefined) {
          expect(seen[TRANSLATED]).toEqual({
            required: true,
            defaultLocale: "en",
          });
        }
        expect(seen[UNTRANSLATED]?.required).toBe(true);
        expect(seen[SHARED]).toEqual({ required: false, defaultLocale: null });
      },
      240_000
    );
  }
);
