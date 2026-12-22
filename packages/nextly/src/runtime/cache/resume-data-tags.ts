/**
 * The tags of the cached reads a stored page carries for its own resumption.
 *
 * Under Cache Components, a page Next.js prerenders with a part left to the
 * request is stored with its postponed state, and that state holds the cached
 * reads the prerender made, each with its tags. A path no build listed is
 * served from its route's fallback shell, and the build can fill that shell's
 * reads from another page of the route. The shell's own tags then miss them:
 * it can carry none of the site style's tags while it holds a read of the site
 * style, and a design change would not reach it until something else expired
 * it. Judged by its reads' tags too, the page is rendered again once any of
 * them expires.
 *
 * The postponed state is read as the installed Next.js writes it
 * (`serializePostponedState` and `stringifyResumeDataCache`):
 * `<length>:<postponed string><resume data>`, the resume data `null`, JSON, or
 * JSON compressed with zlib and written in base64. A state in any other form
 * adds no tags, so the page is judged as before.
 *
 * @module runtime/cache/resume-data-tags
 */

import { inflateSync } from "node:zlib";

import { getNextlyLogger } from "../../observability/logger";

/**
 * The most the resume data may grow to when decompressed. Next.js allows five
 * times its 100 MB postponed state; the reads of one page are far smaller, so
 * a state past this is left unread rather than held in memory.
 */
const MAX_RESUME_DATA_BYTES = 64 * 1024 * 1024;

/** Whether an unreadable state has been reported in this process. */
let reported = false;

/**
 * The tags named by the cached reads in `value`'s postponed state: every tag
 * once, in the order first named. Empty where the value has no postponed
 * state, its state holds no reads, or the state is in a form not known here.
 */
export function resumeDataTags(value: unknown): string[] {
  const postponed = (value as { postponed?: unknown } | null)?.postponed;
  if (typeof postponed !== "string") return [];
  const length = /^([0-9]+):/.exec(postponed)?.[1];
  if (length === undefined) return [];
  const resumeData = postponed.slice(length.length + 1 + Number(length));
  if (resumeData === "" || resumeData === "null") return [];
  try {
    const text = resumeData.startsWith("{")
      ? resumeData
      : inflateSync(Buffer.from(resumeData, "base64"), {
          maxOutputLength: MAX_RESUME_DATA_BYTES,
        }).toString("utf8");
    const store = (JSON.parse(text) as { store?: unknown }).store as
      | { cache?: unknown; fetch?: unknown }
      | undefined;
    const tags = new Set<string>();
    for (const read of Object.values(objectOr(store?.cache))) {
      addTags(
        tags,
        (read as { entry?: { tags?: unknown } } | null)?.entry?.tags
      );
    }
    for (const read of Object.values(objectOr(store?.fetch))) {
      addTags(tags, (read as { tags?: unknown } | null)?.tags);
    }
    return [...tags];
  } catch (error) {
    if (!reported) {
      reported = true;
      getNextlyLogger().debug({
        kind: "resume-data-unreadable",
        message:
          "A stored page's postponed state could not be read, so it is judged by its own tags alone.",
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return [];
  }
}

function objectOr(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

function addTags(into: Set<string>, tags: unknown): void {
  if (!Array.isArray(tags)) return;
  for (const tag of tags) if (typeof tag === "string") into.add(tag);
}
