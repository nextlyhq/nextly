/**
 * `GET` answers the note through the `"use cache: remote"` read (with Cache
 * Components on; otherwise a read like `/api/swr-note`'s).
 */
import { connection } from "next/server";

import { readSwrRemoteNote } from "../../../lib/swr-note";

export async function GET(): Promise<Response> {
  await connection();
  return Response.json({ value: await readSwrRemoteNote() });
}
