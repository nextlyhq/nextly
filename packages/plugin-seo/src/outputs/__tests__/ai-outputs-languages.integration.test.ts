/**
 * Plain-text copies on a site whose languages are served on domains of their
 * own, on every configured dialect: a copy asked for on a language's domain
 * is that language's page, listed on that domain, while the site's own
 * address stays the configured one for every other host.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { defineCollection, text } from "nextly";
import { afterEach, describe, expect, it, vi } from "vitest";

import { lastCatchUp } from "../../address-record/catch-up";
import { seoPlugin } from "../../plugin";
import { SEO_SETTINGS_SLUG } from "../../settings/contract";

import { servedSite } from "./served-site";

const SITE = "https://acme.example";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    seedPublic: true,
    localization: { locales: ["en", "de"], defaultLocale: "en" },
    languageAddresses: {
      by: "domain",
      // Both on the reserved .example names, which never resolve: a copy of a page
      // with no stored words is rendered by fetching it, and a real domain would
      // answer from the internet.
      domains: { en: SITE, de: "https://acme-de.example" },
    },
    plugins: [seoPlugin({ collections: ["pages"], baseUrl: SITE })],
    collections: [
      defineCollection({
        slug: "pages",
        localized: true,
        status: true,
        access: { read: () => true },
        fields: [
          text({ name: "slug", localized: true }),
          text({ name: "title", localized: true }),
        ],
        publicAddress: "/{slug}",
      }),
    ],
  });
  const t = current;
  const about = await t.nextly.create({
    collection: "pages",
    locale: "en",
    data: { slug: "about", title: "About us", status: "published" },
  });
  await t.nextly.update({
    collection: "pages",
    id: String(about.item.id),
    locale: "de",
    data: {
      slug: "ueber",
      title: "Über uns",
      status: "published",
      _overwrite: true,
    },
  });
  await t.nextly.updateSingle({
    slug: SEO_SETTINGS_SLUG,
    data: { _overwrite: true, plainTextCopies: true },
  });
  await lastCatchUp();
  return t;
}

/** The site's Proxy, as an app wires it. */
const proxy = servedSite();

async function ask(address: string) {
  const response = await proxy(new Request(address));
  return {
    link: response?.headers.get("link") ?? null,
    body: (await response?.text()) ?? "",
  };
}

describe.each(getConfiguredTestDialects())(
  "plain-text copies on languages' own domains (%s)",
  dialect => {
    it("serves a language's copy on its own domain, naming the page there", async () => {
      await boot(dialect);

      const german = await ask("https://acme-de.example/ueber.md");
      // Front matter naming the page at its own domain, then its words.
      expect(german.body).toMatch(
        /^---\n[\s\S]*\nurl: https:\/\/acme-de\.example\/ueber\n/
      );
      expect(
        german.body.endsWith("---\n\n# Über uns\n"),
        JSON.stringify(german.body)
      ).toBe(true);
      expect(german.link).toBe(
        '<https://acme-de.example/ueber>; rel="canonical"'
      );

      const english = await ask(`${SITE}/about.md`);
      expect(english.body.endsWith("---\n\n# About us\n")).toBe(true);
      expect(english.link).toBe(`<${SITE}/about>; rel="canonical"`);
    });

    it("asks a language's own domain for the page at a .md address with no copy, and no host a request names", async () => {
      await boot(dialect);
      // The site as each of its domains serves the page at a `.md` address.
      const fetched: string[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
        const url = String(input instanceof Request ? input.url : input);
        fetched.push(url);
        return new Response(`the page at ${url}`, { status: 200 });
      });
      try {
        // A page of the German domain's own at a `.md` address: no copy.
        const german = await ask("https://acme-de.example/impressum.md");
        expect(german.body).toBe(
          "the page at https://acme-de.example/impressum.md"
        );
        // A host the site does not name is never fetched: the site's own
        // address is asked instead.
        const other = await ask("https://anyone.example/impressum.md");
        expect(other.body).toBe(`the page at ${SITE}/impressum.md`);
        expect(fetched).toEqual([
          "https://acme-de.example/impressum.md",
          `${SITE}/impressum.md`,
        ]);
      } finally {
        vi.restoreAllMocks();
      }
    });
  }
);
