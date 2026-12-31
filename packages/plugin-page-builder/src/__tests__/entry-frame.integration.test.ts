/**
 * A shared frame around entries designed one by one, against a real
 * instance: a collection with a Page Builder field and a published template
 * whose Entry content block draws that field.
 *
 * On the site, an entry's page draws the frame's top, then the entry's own
 * design where the Entry content block sits, then the frame's bottom; a page
 * with no frame draws its own design alone; publishing the frame changes
 * every framed entry's page; and saving an entry never writes the frame.
 *
 * For the page editor, the entry designs lookup's frame (`meta.frame`)
 * answers the PUBLISHED frame, never a working draft of it, to a caller who
 * may read the entry, templates or not, and nothing to a caller who may not.
 *
 * @module __tests__/entry-frame.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createBlockResolver } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { createPublicContentPage } from "@nextlyhq/blocks-react/next";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { defineCollection, text } from "nextly/config";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { TEMPLATES_SLUG } from "../collections/templates";
import { asOverwrite } from "../document-version";
import { BLOCKS_TYPE } from "../fields/blocksField";
import { pageBuilder } from "../plugin";
import type { EntryDesignsResponse } from "../templates/entry-designs-contract";

import { pageContent } from "./entry-page-claims-harness";
import { call, holding, person } from "./transfer-harness";

/** Case studies: designed one by one, served under `/case-studies`. */
const CASES = "fr_cases";

const cases = defineCollection({
  slug: CASES,
  labels: { singular: "Case study", plural: "Case studies" },
  status: true,
  access: { read: () => true },
  fields: [
    text({ name: "title" }),
    text({ name: "slug", unique: true }),
    { name: "design", type: BLOCKS_TYPE } as never,
  ],
});

const heading = (id: string, words: string) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text: words, level: "h2" },
});

/** The component the frame places, by id, once it is made. */
let badge = "";

/** The frame: a badge, a strip, the case study's own design, related work. */
function frameDocument(strip: string) {
  return {
    formatVersion: 1,
    kind: "template",
    nodes: [
      {
        id: "frame-badge",
        type: "nextly/component-instance",
        version: 1,
        props: { componentId: badge },
      },
      heading("frame-strip", strip),
      {
        id: "frame-entry",
        type: "core/entry-content",
        version: 1,
        props: { field: "design" },
      },
      heading("frame-related", "Related case studies"),
    ],
  };
}

const designOf = (words: string) => ({
  formatVersion: 1,
  kind: "page",
  nodes: [heading("own-story", words)],
});

const idOf = (created: unknown): string =>
  String((created as { item: { id: unknown } }).item.id);

/** The words of `needles` in the order the page draws them, else -1s. */
function orderIn(html: string, needles: readonly string[]): number[] {
  return needles.map(needle => html.indexOf(needle));
}

describe.each(getConfiguredTestDialects())(
  "a shared frame around designed entries (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let frame = "";
    let acme = "";
    let globex = "";

    async function render(slug: readonly string[]): Promise<string> {
      const route = createPublicContentPage({
        ...pageContent(t),
        pages: {
          collections: ["pages"],
          field: "content",
          nextly: t.nextly as never,
          blocks: createBlockResolver(coreBlocks),
        },
      });
      const element = (await route.ContentPage({
        params: { slug: [...slug] },
      })) as ReactElement;
      return renderToStaticMarkup(element);
    }

    async function caseStudy(slug: string, words: string): Promise<string> {
      return idOf(
        await t.nextly.create({
          collection: CASES,
          data: {
            title: slug,
            slug,
            design: designOf(words),
            status: "published",
          },
          overrideAccess: true,
        })
      );
    }

    async function storedFrame(): Promise<Record<string, unknown>> {
      return (await t.nextly.findByID({
        collection: TEMPLATES_SLUG,
        id: frame,
        overrideAccess: true,
        draft: true,
        depth: 0,
      })) as Record<string, unknown>;
    }

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        plugins: [
          pageBuilder({
            templates: { addresses: { [CASES]: "/case-studies" } },
          }),
        ],
        collections: [cases],
        seedPublic: true,
      });
      // The instance's first user is its super admin: made here, never used.
      await person(t, "owner");
      // A published component the frame places, then a working draft of it
      // that no visitor sees.
      badge = idOf(
        await t.nextly.create({
          collection: "components",
          data: {
            title: "Case badge",
            slug: "case-badge",
            content: {
              formatVersion: 1,
              kind: "component",
              nodes: [heading("badge-words", "Published badge")],
            },
            status: "published",
          },
          overrideAccess: true,
        })
      );
      await t.nextly.update({
        collection: "components",
        id: badge,
        data: asOverwrite({
          content: {
            formatVersion: 1,
            kind: "component",
            nodes: [heading("badge-words", "Draft badge")],
          },
        }),
        draft: true,
        overrideAccess: true,
      });
      frame = idOf(
        await t.nextly.create({
          collection: TEMPLATES_SLUG,
          data: {
            title: "Case study frame",
            collection: CASES,
            content: frameDocument("Client · date · industry"),
            status: "published",
          },
          overrideAccess: true,
        })
      );
      acme = await caseStudy("acme", "How Acme doubled sign-ups");
      globex = await caseStudy("globex", "Globex rebuilt its checkout");
      await t.nextly.create({
        collection: "pages",
        data: {
          title: "About",
          slug: "about",
          content: designOf("About us, on its own"),
          status: "published",
        },
        overrideAccess: true,
      });
    });

    afterAll(async () => {
      await t?.destroy();
    });

    it("draws a framed entry's page as the frame's top, its own design, then the frame's bottom", async () => {
      const html = await render(["case-studies", "acme"]);
      const [badgeAt, strip, story, related] = orderIn(html, [
        "Published badge",
        "Client · date · industry",
        "How Acme doubled sign-ups",
        "Related case studies",
      ]);
      expect(badgeAt).toBeGreaterThan(-1);
      expect(strip).toBeGreaterThan(badgeAt as number);
      expect(story).toBeGreaterThan(strip as number);
      expect(related).toBeGreaterThan(story as number);
      expect(html).not.toContain("Draft badge");
      // Its own design, not another entry's.
      expect(html).not.toContain("Globex rebuilt its checkout");
    });

    it("draws a page with no frame as its own design alone", async () => {
      const html = await render(["about"]);
      expect(html).toContain("About us, on its own");
      expect(html).not.toContain("Client · date · industry");
      expect(html).not.toContain("Related case studies");
    });

    it("never writes the frame when an entry's design is saved", async () => {
      const before = await storedFrame();
      await t.nextly.update({
        collection: CASES,
        id: acme,
        data: asOverwrite({
          design: designOf("How Acme tripled sign-ups"),
          status: "published",
        }),
        overrideAccess: true,
      });
      const after = await storedFrame();
      expect(after.content).toEqual(before.content);
      expect(after.updatedAt).toEqual(before.updatedAt);
      expect(await render(["case-studies", "acme"])).toContain(
        "How Acme tripled sign-ups"
      );
    });

    it("answers the editor the published frame, never a working draft, to a caller who may read the entry", async () => {
      // A working draft of the frame, not published: no entry's page and no
      // editor shows it.
      await t.nextly.update({
        collection: TEMPLATES_SLUG,
        id: frame,
        data: asOverwrite({ content: frameDocument("Unpublished strip") }),
        draft: true,
        overrideAccess: true,
      });
      // May update case studies and read the components pages place, as the
      // editor reads them; nothing about templates.
      const { cookie } = await holding(t, [
        `read-${CASES}`,
        `update-${CASES}`,
        "read-components",
      ]);
      const answered = await call(
        "GET",
        cookie,
        ["templates", "entry-designs"],
        {
          query: `?collection=${CASES}&entry=${acme}&frame=1`,
        }
      );
      expect(answered.status).toBe(200);
      const { meta } = answered.body as unknown as EntryDesignsResponse;
      expect(meta.frame?.id).toBe(frame);
      expect(meta.frame?.title).toBe("Case study frame");
      const words = JSON.stringify(meta.frame?.document);
      expect(words).toContain("Client · date · industry");
      expect(words).not.toContain("Unpublished strip");
      // The component it places, as visitors get it, never its draft.
      const placed = JSON.stringify(meta.frame?.definitions?.[badge]);
      expect(placed).toContain("Published badge");
      expect(placed).not.toContain("Draft badge");
      expect(await render(["case-studies", "acme"])).not.toContain(
        "Unpublished strip"
      );
    });

    it("answers no frame to a caller who may not read the entry's collection", async () => {
      const { cookie } = await holding(t, ["read-pages"]);
      const answered = await call(
        "GET",
        cookie,
        ["templates", "entry-designs"],
        {
          query: `?collection=${CASES}&entry=${acme}&frame=1`,
        }
      );
      expect(answered.status).toBe(200);
      const { meta } = answered.body as unknown as EntryDesignsResponse;
      expect(meta.frame).toBeNull();
    });

    it("changes every framed entry's page when the frame is published", async () => {
      await t.nextly.update({
        collection: TEMPLATES_SLUG,
        id: frame,
        data: asOverwrite({
          content: frameDocument("Client · year · sector"),
          status: "published",
        }),
        overrideAccess: true,
      });
      for (const [slug, own] of [
        ["acme", "How Acme tripled sign-ups"],
        ["globex", "Globex rebuilt its checkout"],
      ] as const) {
        const html = await render(["case-studies", slug]);
        const [strip, story] = orderIn(html, ["Client · year · sector", own]);
        expect(strip).toBeGreaterThan(-1);
        expect(story).toBeGreaterThan(strip as number);
        expect(html).not.toContain("Client · date · industry");
      }
      expect(globex).not.toBe("");
    });
  }
);
