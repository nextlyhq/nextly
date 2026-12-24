/**
 * `GET` answers the token of the `"use cache: remote"` read (with Cache
 * Components on; otherwise a token made afresh on every request).
 */
import { connection } from "next/server";

import { readRemote } from "../../../lib/remote-read";

export async function GET(): Promise<Response> {
  // A request-time read, so the answer comes from the cache rather than a
  // response prerendered at build.
  await connection();
  return Response.json({ value: await readRemote() });
}
