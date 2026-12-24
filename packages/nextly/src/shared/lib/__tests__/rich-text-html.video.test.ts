/**
 * A video in rich text is written as its provider's player only for an id the
 * provider plays, by the rule the page renderer asks too. Any other id draws
 * nothing, so a crafted one cannot carry a path, a query or a redirect into
 * the player address.
 *
 * @module shared/lib/__tests__/rich-text-html.video.test
 */
import { describe, expect, it } from "vitest";

import type { RichTextValue } from "../../../collections/fields/types/rich-text";
import { convertRichTextToHtml } from "../rich-text-html";

/** A passage holding one video node, between two words, as the editor stores it. */
function withVideo(fields: Record<string, unknown>): RichTextValue {
  return {
    root: {
      type: "root",
      children: [
        { type: "paragraph", children: [{ type: "text", text: "Before" }] },
        { type: "video", caption: "Its caption", ...fields },
        { type: "paragraph", children: [{ type: "text", text: "after" }] },
      ],
    },
  } as unknown as RichTextValue;
}

/**
 * The passage's HTML. The converter answers `null` only for a value that is no passage, which
 * this never is; the empty string stands in so every assertion below still reads text, and the
 * words around the video, asserted in each case, would be missing from it.
 */
const html = (fields: Record<string, unknown>): string =>
  convertRichTextToHtml(withVideo(fields), { styles: "none" }) ?? "";

/** Ids that would carry something besides a video to the provider. */
const CRAFTED: readonly (readonly [string, string])[] = [
  ["a step up to a redirecting page", "../redirect?u=https://evil.example"],
  ["a query", "abc?autoplay=1"],
  ["a path", "a/b"],
  ["a too-long id", "dQw4w9WgXcQdQw4w9WgXcQ"],
  ["a letter outside ASCII", "dQw4w9WgXcé"],
  ["digits outside ASCII", "١٢٣٤٥٦٧٨"],
  ["markup", '"><script>alert(1)</script>'],
];

describe("a video in rich-text HTML", () => {
  it("writes a YouTube video's privacy player from its id", () => {
    expect(html({ provider: "youtube", videoId: "dQw4w9WgXcQ" })).toContain(
      'src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"'
    );
  });

  it.each([
    [
      "a watch page",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "dQw4w9WgXcQ",
    ],
    ["a share link", "https://youtu.be/a-b_c-d_e-F", "a-b_c-d_e-F"],
    [
      "an embed address",
      "https://www.youtube.com/embed/Zz9_-Aa0Bb1",
      "Zz9_-Aa0Bb1",
    ],
  ])(
    "plays the video the editor stores from %s, by the id it parsed",
    (_shape, url, videoId) => {
      // The editor keeps the pasted link and the eleven-character id it read from it; the HTML
      // is built from the id, which every link shape the editor accepts yields.
      expect(html({ url, provider: "youtube", videoId })).toContain(
        `src="https://www.youtube-nocookie.com/embed/${videoId}"`
      );
    }
  );

  it("writes a Vimeo video's player from its id", () => {
    expect(html({ provider: "vimeo", videoId: "76979871" })).toContain(
      'src="https://player.vimeo.com/video/76979871"'
    );
  });

  describe.each(["youtube", "vimeo"])("for %s", provider => {
    it.each(CRAFTED)("draws nothing for %s", (_name, videoId) => {
      const out = html({ provider, videoId });
      expect(out).not.toContain("<iframe");
      // Nothing of the video at all: no box, no caption, nothing of the id.
      expect(out).not.toContain("Its caption");
      expect(out).not.toContain(videoId);
      // The prose around it is untouched.
      expect(out).toContain("Before");
      expect(out).toContain("after");
    });
  });

  it("draws nothing for a provider it does not play, or an id that is not text", () => {
    for (const fields of [
      { provider: "dailymotion", videoId: "x8abcde" },
      { provider: "unknown", videoId: "dQw4w9WgXcQ" },
      { videoId: "dQw4w9WgXcQ" },
      { provider: "youtube" },
      { provider: "youtube", videoId: 12345678901 },
    ]) {
      expect(html(fields), JSON.stringify(fields)).not.toContain("<iframe");
    }
  });
});
