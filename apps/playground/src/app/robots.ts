/**
 * robots.txt, served at /robots.txt by Nextly's `nextlyRobots`: on
 * production it keeps the admin and the API out of the index and names the
 * sitemap, crawlers welcome everywhere else; on a local or staging site it
 * keeps every crawler out of everything. It answers when asked, so one
 * production build started as staging (`NEXTLY_ENV=staging`) serves staging's.
 */
import { nextlyRobots } from "nextly/runtime";

const SITE = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

export default nextlyRobots({ sitemap: `${SITE}/sitemap.xml` });
