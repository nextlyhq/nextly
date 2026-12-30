/**
 * Changes the word every note shows, which no write of Nextly's knows of, and
 * marks its tag stale with a profile, as a site's own route may: `{ word }`.
 */
import { writeFile } from "node:fs/promises";

import { revalidateTag } from "next/cache";

import { WORD_FILE, WORD_TAG } from "../../../lib/word";

export async function POST(request: Request): Promise<Response> {
  const { word } = (await request.json()) as { word: string };
  await writeFile(WORD_FILE, word);
  revalidateTag(WORD_TAG, "max");
  return Response.json({ word });
}
