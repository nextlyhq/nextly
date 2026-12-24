/**
 * `GET ?read=immediate|window` answers the note through that check's own read
 * cached for an hour, so it starts on an entry no other check marked.
 */
import { connection } from "next/server";

import { SWR_ALONE_READS, type SwrAloneRead } from "../../../lib/swr-names";
import { readSwrAloneNote } from "../../../lib/swr-note";

function isAloneRead(value: string | null): value is SwrAloneRead {
  return value !== null && Object.hasOwn(SWR_ALONE_READS, value);
}

export async function GET(request: Request): Promise<Response> {
  await connection();
  const read = new URL(request.url).searchParams.get("read");
  if (!isAloneRead(read)) {
    return Response.json(
      { error: "read must be immediate or window" },
      { status: 400 }
    );
  }
  return Response.json({ value: await readSwrAloneNote(read) });
}
