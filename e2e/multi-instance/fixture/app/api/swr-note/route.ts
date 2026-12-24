/**
 * `GET` answers the note through the read cached for an hour, which a stale
 * mark makes this instance serve stale while it refreshes.
 */
import { connection } from "next/server";

import { readSwrNote } from "../../../lib/swr-note";

export async function GET(): Promise<Response> {
  // A request-time read, so the answer comes from the cache rather than a
  // response prerendered at build.
  await connection();
  return Response.json({ value: await readSwrNote() });
}
