/**
 * Publish the site's design changes that wait, the way "Publish design
 * changes" does: a Design edit (through the panel or a write of the
 * `site-style` Single) is shown in the builder and in Preview at once, and
 * reaches published pages only once it is published. A spec that seeds the
 * site's design and then reads a published page publishes it first.
 *
 * @module tests/support/design-changes
 */
import { expect, type APIRequestContext } from "@playwright/test";

import { writeHeaders } from "./usage-count";

const PLUGIN = "/admin/api/plugins/@nextlyhq/plugin-page-builder";

/** One waiting change as the editor's read of the site style answers it. */
interface Waiting {
  readonly at: string;
  readonly by?: string;
}

/**
 * Publish every design change waiting, signed in as the request's session,
 * and fail loudly if the publish is refused. Answers how many it published;
 * nothing waiting publishes nothing.
 */
export async function publishDesignChanges(
  request: APIRequestContext
): Promise<number> {
  const read = await request.get(`${PLUGIN}/site/style`);
  expect(read.ok(), `reading the site style: ${read.status()}`).toBe(true);
  const body = (await read.json()) as {
    designChanges?: { pending?: Record<string, Waiting> };
  };
  const changes = Object.entries(body.designChanges?.pending ?? {}).map(
    ([key, change]) => ({
      key,
      at: change.at,
      ...(change.by === undefined ? {} : { by: change.by }),
    })
  );
  if (changes.length === 0) return 0;
  const published = await request.post(`${PLUGIN}/site/style/changes/publish`, {
    data: { changes },
    headers: await writeHeaders(request),
  });
  expect(
    published.ok(),
    `publishing the design changes: ${published.status()} ${await published.text()}`
  ).toBe(true);
  return changes.length;
}
