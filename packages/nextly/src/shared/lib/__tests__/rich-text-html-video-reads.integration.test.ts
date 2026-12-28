/**
 * A stored rich-text video reaches a site's HTML read as its provider's player
 * only for an id the provider plays. A crafted id, stored as any author or
 * import could store it, draws nothing on an entry's read or a Single's, so it
 * cannot carry a path, a query or a redirect into a player address.
 *
 * @module shared/lib/__tests__/rich-text-html-video-reads.integration.test
 */
import { afterEach, describe, expect, it } from "vitest";

import type { RichTextValue } from "../../../collections/fields/types/rich-text";
import { defineCollection, defineSingle, richText } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";

const POSTS = "rtvposts";
const HOME = "rtvhome";

/** Ids a provider plays, and ids crafted to carry something else to it. */
// As the editor stores them: the pasted link beside the provider and the id it read from it.
const PLAYED = [
  {
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    provider: "youtube",
    videoId: "dQw4w9WgXcQ",
  },
  { url: "https://vimeo.com/76979871", provider: "vimeo", videoId: "76979871" },
];
const CRAFTED = [
  { provider: "youtube", videoId: "../redirect?u=https://evil.example" },
  { provider: "vimeo", videoId: "abc?autoplay=1" },
  { provider: "youtube", videoId: "a/b" },
  { provider: "vimeo", videoId: "١٢٣٤٥٦٧٨" },
];

const BODY = {
  root: {
    type: "root",
    children: [
      { type: "paragraph", children: [{ type: "text", text: "Watch" }] },
      ...[...PLAYED, ...CRAFTED].map(video => ({
        type: "video",
        version: 1,
        ...video,
      })),
    ],
  },
} as unknown as RichTextValue;

const posts = defineCollection({
  slug: POSTS,
  fields: [richText({ name: "body" })],
});
const home = defineSingle({ slug: HOME, fields: [richText({ name: "body" })] });

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** Boots with the passage stored in an entry and in the Single; the entry's id. */
async function boot(dialect: TestDialect): Promise<string> {
  current = await createTestNextly({
    dialect,
    collections: [posts],
    singles: [home],
  });
  const entries = (
    current.getService("collectionsHandler") as CollectionsHandler
  ).getEntryService();
  const created = await entries.createEntry(
    { collectionName: POSTS, overrideAccess: true },
    { body: BODY }
  );
  expect(created.success, JSON.stringify(created)).toBe(true);
  await current.nextly.updateSingle({
    slug: HOME,
    data: { body: BODY, _overwrite: true },
  });
  return (created.data as { id: string }).id;
}

/** What a site's HTML read of the passage holds: the players, and nothing crafted. */
function expectOnlyPlayed(body: unknown): void {
  expect(typeof body).toBe("string");
  const html = body as string;
  const sources = [...html.matchAll(/<iframe[^>]* src="([^"]*)"/g)].map(
    match => match[1]
  );
  expect(sources).toEqual([
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    "https://player.vimeo.com/video/76979871",
  ]);
  for (const { videoId } of CRAFTED) expect(html).not.toContain(videoId);
  expect(html).toContain("Watch");
}

const bodyOf = (doc: unknown): unknown => (doc as { body: unknown }).body;

describe.each(getConfiguredTestDialects())(
  "rich-text video ids in HTML reads on %s",
  dialect => {
    it("writes an entry's videos only for ids their providers play", async () => {
      const id = await boot(dialect);
      const nextly = current!.nextly;
      const byId = await nextly.findByID({
        collection: POSTS,
        id,
        richTextFormat: "html",
        overrideAccess: true,
      });
      expectOnlyPlayed(bodyOf(byId));
      const listed = await nextly.find({
        collection: POSTS,
        richTextFormat: "html",
        richTextStyles: "none",
        overrideAccess: true,
      });
      expectOnlyPlayed(bodyOf(listed.items[0]));
    });

    it("writes a Single's videos only for ids their providers play", async () => {
      await boot(dialect);
      const single = await current!.nextly.findSingle({
        slug: HOME,
        richTextFormat: "html",
        overrideAccess: true,
      });
      expectOnlyPlayed(bodyOf(single));
    });
  }
);
