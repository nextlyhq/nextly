/**
 * `POST { tags, profile }` calls `revalidateTag(tag, profile)` for each tag,
 * as a site's own code does: a cron's `"max"` sweep, a webhook's
 * `{ expire: 0 }`, or a short window. It needs the `x-fixture-secret` header,
 * as the note's write does.
 */
import { revalidateTag } from "next/cache";

import { writeBody } from "../../../lib/note";

/** The profiles the driver sends: Next.js's `"max"`, or an `expire` in seconds. */
type Profile = "max" | { expire: number };

function profileOf(value: unknown): Profile | null {
  if (value === "max") return value;
  if (typeof value !== "object" || value === null) return null;
  const expire = (value as { expire?: unknown }).expire;
  return typeof expire === "number" ? { expire } : null;
}

export async function POST(request: Request): Promise<Response> {
  const body = await writeBody(request);
  if (body instanceof Response) return body;
  const tags = Array.isArray(body.tags)
    ? body.tags.filter((tag): tag is string => typeof tag === "string")
    : [];
  const profile = profileOf(body.profile);
  if (tags.length === 0 || profile === null) {
    return Response.json(
      { error: "tags and a profile are required" },
      { status: 400 }
    );
  }
  for (const tag of tags) revalidateTag(tag, profile);
  return Response.json({ marked: tags });
}
