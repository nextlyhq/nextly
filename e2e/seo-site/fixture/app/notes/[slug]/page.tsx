/**
 * A route of the site's own that waits for its address and does not say so:
 * no `instant = false`, and no boundary above it. Its shell is empty, and holds
 * the reads of the one page the build lists. After a save it must still answer,
 * with the new text, both where the text was read for this address and where
 * every page of the route reads the same.
 */
import { readFile } from "node:fs/promises";

import { cacheLife, cacheTag, unstable_cache } from "next/cache";
import { notFound } from "next/navigation";
import { getNextly } from "nextly";
import { cachedFind, nextlyTags } from "nextly/runtime";

import { WORD_FILE, WORD_TAG } from "../../../lib/word";
import config, { Posts } from "../../../nextly.config";

type Props = { params: Promise<{ slug: string }> };

/** One post's title: read for this address. */
const titleOf = (slug: string) =>
  cachedFind(
    async () => {
      const nextly = await getNextly({ config });
      const { items } = await nextly.find({
        collection: Posts.slug,
        overrideAccess: true,
        where: { slug: { equals: slug } },
        limit: 1,
      });
      return items[0] === undefined ? null : String(items[0].title);
    },
    { tags: nextlyTags(Posts.slug), keyParts: ["note", slug] }
  );

async function readTitles(): Promise<string[]> {
  const nextly = await getNextly({ config });
  const { items } = await nextly.find({
    collection: Posts.slug,
    overrideAccess: true,
    sort: "slug",
  });
  return items.map(item => String(item.title));
}

/** Every title: the same read on every page, so the shell holds it for them all. */
const allTitles = () =>
  cachedFind(readTitles, {
    tags: nextlyTags(Posts.slug),
    keyParts: ["note-titles"],
  });

/** A read made of another: it names no post itself, and holds the text of all. */
async function contents(): Promise<string> {
  "use cache";
  cacheTag("seo-site-contents");
  cacheLife("max");
  return `Contents: ${(await allTitles()).join(", ")}`;
}

/** The titles again, through the older cache, whose tags Next.js doesn't keep with a shell. */
const titlesTheOlderWay = unstable_cache(
  async () => (await readTitles()).join(" and "),
  ["note-titles-older"],
  { tags: nextlyTags(Posts.slug) }
);

/** A read of the site's own, the same on every page. */
async function word(): Promise<string> {
  "use cache";
  cacheTag(WORD_TAG);
  cacheLife("max");
  return readFile(WORD_FILE, "utf8").catch(() => "unset");
}

/** When this was read: a read that names no tag, and is good for a second. */
async function readAt(): Promise<string> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 1, expire: 3600 });
  return await Promise.resolve(String(Date.now()));
}

export const generateStaticParams = () => [{ slug: "first-post" }];

export default async function NotePage({ params }: Props) {
  const { slug } = await params;
  const title = await titleOf(slug);
  if (title === null) notFound();
  return (
    <main>
      <h1>{title}</h1>
      <p>{await contents()}</p>
      <p>Older: {await titlesTheOlderWay()}</p>
      <p>Word: {await word()}</p>
      <p>Read at: {await readAt()}</p>
    </main>
  );
}
