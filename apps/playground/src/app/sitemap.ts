/**
 * sitemap.xml, served by Nextly's `nextlySitemap`: the home page, on local and
 * production; on a staging site, not found. It answers when asked, so one
 * production build started as staging (`NEXTLY_ENV=staging`) serves none.
 */
import { nextlySitemap } from "nextly/runtime";

const SITE = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

export default nextlySitemap({
  entries: () => [{ url: `${SITE}/`, changeFrequency: "daily", priority: 1 }],
});
