/**
 * Which ids a video provider plays: the one rule the page renderer's provider
 * table and the CMS's rich-text HTML both ask before an id is placed in a
 * player address, so an id one of them plays is never one the other refuses.
 *
 * An id is held to its provider's own alphabet and length, and that is what
 * keeps a stored id from carrying anything else to the provider: a path
 * (`../`), a query (`?autoplay=1`), a fragment, or a step to one of the
 * provider's own redirecting pages. Escaping the id for HTML does not do that;
 * it only keeps the id inside its attribute.
 *
 * It imports nothing, so the format entry can carry it to readers that may not
 * load the engine's root.
 *
 * @module rich-text-video
 */

/** A YouTube video id: eleven characters of its URL-safe alphabet. */
const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** A Vimeo video id: the video's number, in ASCII digits. */
const VIMEO_VIDEO_ID = /^\d{1,12}$/;

/** Whether `id` is a YouTube video id. */
export function isYouTubeVideoId(id: unknown): id is string {
  return typeof id === "string" && YOUTUBE_VIDEO_ID.test(id);
}

/** Whether `id` is a Vimeo video id. */
export function isVimeoVideoId(id: unknown): id is string {
  return typeof id === "string" && VIMEO_VIDEO_ID.test(id);
}

/**
 * Whether `id` is a video id of `provider`, for the providers a rich-text
 * video plays from (`youtube`, `vimeo`). Any other provider plays nothing, so
 * no id of it is one.
 */
export function isVideoId(provider: unknown, id: unknown): id is string {
  if (provider === "youtube") return isYouTubeVideoId(id);
  if (provider === "vimeo") return isVimeoVideoId(id);
  return false;
}
