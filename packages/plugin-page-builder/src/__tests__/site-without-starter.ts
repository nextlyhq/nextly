/**
 * A test site whose design record holds no variables, as a site from before
 * the starter spacing and radius has: for the suites that judge a write
 * against an empty record. A test boot starts on an empty database, so it is
 * a new site and its record is created with the starter values
 * (`site-style-starter`); this empties it again.
 *
 * @module __tests__/site-without-starter
 */
import type { TestNextly } from "@nextlyhq/plugin-sdk/testing";

import { SITE_STYLE_SLUG } from "../site-style-storage";

/** Store the site's design record with no variables, replacing what it holds. */
export async function withoutStarterValues(t: TestNextly): Promise<void> {
  await t.nextly.updateSingle({
    slug: SITE_STYLE_SLUG,
    data: { tokens: null, _overwrite: true },
    overrideAccess: true,
  } as never);
}
