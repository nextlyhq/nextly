/**
 * robots.txt, served at /robots.txt by Nextly's `nextlyRobots`: the admin and
 * the API kept out, crawlers welcome everywhere else, in every environment
 * (off production each page's `noindex` keeps it out of search), and the
 * sitemap named wherever one is served, so not on staging. It answers when
 * asked, so one production build started as staging (`NEXTLY_ENV=staging`)
 * serves staging's.
 */
import { nextlyRobots } from "nextly/runtime";

const SITE = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

export default nextlyRobots({ sitemap: `${SITE}/sitemap.xml` });
