/**
 * The video-id rule both the page renderer's provider table and the CMS's
 * rich-text HTML ask: which ids a provider plays, and that nothing else does.
 */
import { describe, expect, it } from "vitest";

import * as format from "./format";
import * as entry from "./index";
import { isVideoId, isVimeoVideoId, isYouTubeVideoId } from "./rich-text-video";

/** Ids that would carry something besides a video to the provider, or are no id at all. */
const CRAFTED: readonly (readonly [string, unknown])[] = [
  ["a step up to another of its pages", "../redirect?u=https://evil.example"],
  ["a query", "abc?autoplay=1"],
  ["a path", "a/b"],
  ["a fragment", "dQw4w9WgXc#"],
  ["an encoded slash", "dQw4w9%2FXcQ"],
  ["a space", "dQw4w9 WgXc"],
  ["a letter outside ASCII", "dQw4w9WgXcé"],
  ["digits outside ASCII", "١٢٣٤٥٦٧٨"],
  ["half of a surrogate pair", "\ud800"],
  ["nothing", ""],
  ["not a string", 12345678901],
];

describe("which ids a video provider plays", () => {
  it("plays a YouTube id of eleven URL-safe characters, and only that", () => {
    expect(isYouTubeVideoId("dQw4w9WgXcQ")).toBe(true);
    expect(isYouTubeVideoId("a-b_c-d_e-F")).toBe(true);
    // One short and one long: the length is the alphabet's, not a minimum.
    expect(isYouTubeVideoId("dQw4w9WgXc")).toBe(false);
    expect(isYouTubeVideoId("dQw4w9WgXcQQ")).toBe(false);
  });

  it("plays a Vimeo id of its digits, and only that", () => {
    expect(isVimeoVideoId("76979871")).toBe(true);
    expect(isVimeoVideoId("1")).toBe(true);
    expect(isVimeoVideoId("1234567890123")).toBe(false);
    expect(isVimeoVideoId("76979871a")).toBe(false);
  });

  it.each(CRAFTED)("refuses %s for either provider", (_name, id) => {
    expect(isVideoId("youtube", id)).toBe(false);
    expect(isVideoId("vimeo", id)).toBe(false);
  });

  it("asks each provider's own rule, and no provider beyond the two", () => {
    expect(isVideoId("youtube", "dQw4w9WgXcQ")).toBe(true);
    expect(isVideoId("vimeo", "76979871")).toBe(true);
    // Each id is the other provider's shape, not this one's.
    expect(isVideoId("youtube", "76979871")).toBe(false);
    expect(isVideoId("vimeo", "dQw4w9WgXcQ")).toBe(false);
    expect(isVideoId("dailymotion", "x8abcde")).toBe(false);
    expect(isVideoId("__proto__", "dQw4w9WgXcQ")).toBe(false);
    expect(isVideoId(undefined, "dQw4w9WgXcQ")).toBe(false);
  });

  it("is the one rule both entries carry", () => {
    // The renderer and the CMS import it from different entries; both must be this function.
    expect(format.isVideoId).toBe(isVideoId);
    expect(entry.isVideoId).toBe(isVideoId);
    expect(format.isYouTubeVideoId).toBe(isYouTubeVideoId);
    expect(entry.isVimeoVideoId).toBe(isVimeoVideoId);
  });
});
