/**
 * A route that waits for its address, as `/notes/[slug]` does, whose one read
 * names no tag and is good for a second: no write expires it, only its time.
 * Apart from the notes, since a page is due again as soon as a read of it is.
 */
import { cacheLife } from "next/cache";

type Props = { params: Promise<{ slug: string }> };

/** When this was read. */
async function readAt(): Promise<string> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 1, expire: 3600 });
  return await Promise.resolve(String(Date.now()));
}

export const generateStaticParams = () => [{ slug: "built" }];

export default async function MomentPage({ params }: Props) {
  const { slug } = await params;
  return (
    <main>
      <h1>{slug}</h1>
      <p>Read at: {await readAt()}</p>
    </main>
  );
}
