/** Marks a tag stale with a profile, as a site's own route may: `{ tag }`. */
import { revalidateTag } from "next/cache";

export async function POST(request: Request): Promise<Response> {
  const { tag } = (await request.json()) as { tag: string };
  revalidateTag(tag, "max");
  return Response.json({ tag });
}
