/**
 * What the admin knows of the server's upload limits before a file is sent:
 * the types it accepts and the per-file size, and how to say both to a
 * person. The library's drop-anywhere and the media picker's drop area read
 * them from here, so the two refuse the same files for the same reasons.
 *
 * The types are DERIVED from the list the server validates against
 * (`DEFAULT_ACCEPTED_FORMATS` from `nextly/config`). The size is the server's
 * DEFAULT `limits.fileSize`: the configured value is not sent to the admin,
 * so an install that changes it is judged here by the default, and the
 * server's own answer, which is authoritative, shows on the file's row.
 */

import { DEFAULT_ACCEPTED_FORMATS } from "nextly/config";
import type { Accept, FileError } from "react-dropzone";

import { formatFileSize } from "@admin/lib/media-utils";

/**
 * The families the DEFAULT map offers by wildcard.
 *
 * The wildcard stays permissive on purpose: an install that widens
 * `additionalMimeTypes` (adding `image/heic`, say) accepts types this build
 * cannot know, and an exact-type map built from this build's defaults would
 * refuse them in the browser before a request existed. Matching the family
 * lets them through to the server that configured them, which is the
 * authority.
 *
 * Fonts are deliberately not among them: `font/*` would admit TTF and OTF,
 * which the server refuses because nothing converts them — a file accepted
 * here and rejected there is a rejection an author only meets after the
 * upload.
 */
const FAMILY_PREFIXES = ["image/", "video/", "audio/"] as const;

/**
 * The accept entries one requested type stands for, DERIVED from what the
 * server actually accepts.
 *
 * React Dropzone takes a file whose type OR suffix matches an entry, and a
 * browser reporting no type — which it does for any format its platform does
 * not register, `.woff2` on many — has only the suffix left. So every accepted
 * format carries its suffixes, on its EXACT type. Not on the family wildcard:
 * since react-dropzone 18.0.1 a wildcard paired with suffixes means only those
 * suffixes (`{ "image/*": [".png"] }` takes a PNG and nothing else), which
 * would turn the permissive family above into the build's own list. So a
 * wildcard is given no suffix and stays the whole family, and its known
 * formats ride beside it.
 *
 * Written by hand, the list disagreed with the server in both directions: it
 * offered AVI and MOV, which the allowlist refuses, and withheld AVIF, SVG,
 * WebM and every audio format, which the allowlist accepts. Reading the same
 * list the server validates against is what stops the two drifting again.
 */
function acceptEntriesFor(type: string): Accept {
  if (type.endsWith("/*")) {
    const family = type.slice(0, -1);
    return {
      [type]: [],
      ...Object.fromEntries(
        DEFAULT_ACCEPTED_FORMATS.filter(format =>
          format.mimeType.startsWith(family)
        ).map(format => [format.mimeType, [...format.extensions]])
      ),
    };
  }
  return { [type]: extensionsForExactType(type) };
}

/**
 * Default accepted file types for dropzone: the image, video and audio
 * families, and every format the server accepts by its exact type and its
 * suffixes. The families come first so the copy an author reads lists images,
 * then video, then audio, then the rest (PDF, the web fonts).
 */
export const DEFAULT_ACCEPTED_FILE_TYPES: Accept = Object.fromEntries(
  [
    ...FAMILY_PREFIXES.map(family => `${family}*`),
    ...DEFAULT_ACCEPTED_FORMATS.filter(
      format => !FAMILY_PREFIXES.some(f => format.mimeType.startsWith(f))
    ).map(format => format.mimeType),
  ].flatMap(type => Object.entries(acceptEntriesFor(type)))
);

/**
 * What a file too large to upload is told, with the limit where it is known:
 * the dropzone's own refusal and a refusal from the server or its host read
 * alike.
 */
export function tooLargeText(maxSize: number | undefined): string {
  return maxSize === undefined
    ? "File is too large"
    : `File is too large (max ${formatFileSize(maxSize)})`;
}

/**
 * The suffixes one exact type admits, or none for a type nothing here knows —
 * which leaves Dropzone matching on the MIME type alone.
 */
function extensionsForExactType(type: string): string[] {
  // A type the server names, such as `application/pdf` or `font/woff2` (the
  // web fonts are part of the same list).
  const exact = DEFAULT_ACCEPTED_FORMATS.find(
    format => format.mimeType === type
  );
  if (exact !== undefined) return [...exact.extensions];

  if (type.startsWith("image/")) {
    const subtype = type.split("/")[1] ?? "";
    // `image/jpeg` is written both ways on disk, and a picker naming the type
    // should accept the file however the author's camera spelled it.
    return subtype === "jpeg" ? [".jpeg", ".jpg"] : [`.${subtype}`];
  }

  return [];
}

/**
 * Convert MIME type string to react-dropzone Accept format
 *
 * Each type stands for what `acceptEntriesFor` says, the rule the default
 * map is built from, so a filter and the default agree on what one type takes:
 * - "image/*" -> { "image/*": [], "image/jpeg": [".jpg", ".jpeg"], "image/png": [".png"], ... }
 * - "image/png,image/jpeg" -> { "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"] }
 * - "application/pdf" -> { "application/pdf": [".pdf"] }
 */
export function parseAcceptString(acceptString?: string): Accept | undefined {
  if (!acceptString) return undefined;

  const accept: Accept = Object.fromEntries(
    acceptString
      .split(",")
      .map(t => t.trim())
      .flatMap(type => Object.entries(acceptEntriesFor(type)))
  );

  return Object.keys(accept).length > 0 ? accept : undefined;
}

/**
 * Formats whose own spelling is not simply their extension in capitals.
 *
 * Presentation only, and deliberately separate from the map above: WHICH
 * formats are offered stays derived, so an entry missing from here costs a
 * capital letter rather than an omission an author acts on.
 */
const EXTENSION_CASING: Record<string, string> = { webp: "WebP" };

/**
 * Name the formats an accept map actually admits.
 *
 * DERIVED from the map rather than restated beside it. The hand-written
 * version had already drifted: the map accepted WOFF and the copy named only
 * WOFF2, so an author holding a `.woff` read that it was unsupported and did
 * not try. A format the dropzone accepts but the copy omits is a format nobody
 * uses, and the two lists have no mechanism keeping them level.
 *
 * Extensions rather than mime types, because that is what an author sees on
 * their own file. Deduplicated through a Set: several entries can name the
 * same extension, and a repeated one reads as a mistake in the copy.
 */
function describeAcceptedTypes(accept: Accept): string {
  const labels = new Set<string>();
  for (const value of Object.values(accept)) {
    // React Dropzone takes one suffix as a bare string as well as a list;
    // iterated as it is, a string would give its characters.
    const extensions = typeof value === "string" ? [value] : value;
    for (const extension of extensions) {
      const bare = extension.replace(/^\./, "");
      labels.add(EXTENSION_CASING[bare] ?? bare.toUpperCase());
    }
  }
  return [...labels].join(", ");
}

/**
 * Get human-readable file type description from accept string
 */
export function getAcceptDescription(
  acceptString: string | undefined,
  maxSize: number | undefined
): string {
  const sizeLimit =
    maxSize === undefined ? "" : ` up to ${formatFileSize(maxSize)}`;

  if (!acceptString) {
    return `${describeAcceptedTypes(DEFAULT_ACCEPTED_FILE_TYPES)}${sizeLimit}`;
  }

  const types: string[] = [];
  if (acceptString.includes("image/*")) {
    types.push("Images");
  } else if (acceptString.includes("image/")) {
    types.push("Images");
  }
  if (acceptString.includes("video/*")) {
    types.push("Videos");
  }
  if (acceptString.includes("audio/*")) {
    types.push("Audio");
  }
  if (acceptString.includes("application/pdf")) {
    types.push("PDF");
  }
  if (acceptString.includes("font/")) {
    types.push("Fonts");
  }

  if (types.length === 0) {
    return `Files${sizeLimit}`;
  }

  return `${types.join(", ")}${sizeLimit}`;
}

/**
 * Map react-dropzone rejection codes to human-readable copy. Raw library
 * defaults leak byte counts ("File is larger than 5242880 bytes"), so every
 * known code gets explicit wording; unknown codes fall through to the
 * library's message rather than hiding it.
 */
export function describeFileError(
  error: FileError,
  maxSize: number | undefined
): string {
  switch (error.code) {
    case "file-too-large":
      return tooLargeText(maxSize);
    case "file-invalid-type":
      return "File type is not supported";
    case "file-too-small":
      return "File is too small";
    default:
      return error.message;
  }
}
