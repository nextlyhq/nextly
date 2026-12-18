/**
 * The image the "vision" role's check sends: a 16 by 16 PNG of one red, 79
 * bytes, bundled so the check reads no file and no content of the site.
 * The smallest image a model can see, so the check costs next to nothing.
 */
const TINY_RED_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGO4IyJHEmIY1TCqYfhqAABJUg4Q4albWwAAAABJRU5ErkJggg==";

/** The image's bytes, made afresh for each check, so no check can change another's. */
export function tinyImage(): Uint8Array {
  return Uint8Array.from(Buffer.from(TINY_RED_PNG, "base64"));
}

/** The image's media type. */
export const TINY_IMAGE_TYPE = "image/png";
