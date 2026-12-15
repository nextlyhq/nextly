/**
 * The site's default header and footer, as the specs set them up: a header or
 * footer component made through the admin API, and the site's defaults chosen
 * through Settings' own save (`/site/parts`), then put back as they were.
 *
 * A page chooses its header and its footer separately, and the site keeps one
 * default for each, so a spec that needs a header drawn around its pages makes
 * the component and makes it the site's default (or names it on the page),
 * rather than building a header & footer set.
 *
 * @module tests/support/site-parts
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./admin";

const API = "/admin/api";
const SITE_PARTS = `${API}/plugins/@nextlyhq/plugin-page-builder/site/parts`;

/** One part of the site's default: a component, or None. */
export type SitePart = { kind: "component"; id: string } | { kind: "none" };

/** The site's default header and footer, as Settings reads them. */
export interface SiteParts {
  readonly header: SitePart | null;
  readonly footer: SitePart | null;
}

/** A component's id, from a create's answer, failing with `what` otherwise. */
async function createdId(
  answer: Awaited<ReturnType<APIRequestContext["post"]>>,
  what: string
): Promise<string> {
  expect(
    answer.ok(),
    `${what}: ${answer.status()} ${await answer.text()}`
  ).toBe(true);
  return ((await answer.json()) as { item: { id: string } }).item.id;
}

/**
 * A published component used as a header or footer, holding `nodes`. The slug
 * is the caller's, so it can be told apart from another run's.
 */
export async function partComponent(
  api: APIRequestContext,
  options: {
    readonly title: string;
    readonly slug: string;
    readonly area: "header" | "footer";
    readonly nodes: readonly object[];
  }
): Promise<string> {
  return createdId(
    await api.post(`${API}/collections/components/entries`, {
      data: {
        title: options.title,
        slug: options.slug,
        area: options.area,
        content: { formatVersion: 1, kind: "component", nodes: options.nodes },
        status: "published",
      },
    }),
    `creating ${options.title}`
  );
}

/** The site's default header and footer, as Settings reads them now. */
export async function readSiteParts(
  api: APIRequestContext
): Promise<SiteParts> {
  const answer = await api.get(SITE_PARTS);
  expect(
    answer.ok(),
    `reading the site's header and footer: ${answer.status()} ${await answer.text()}`
  ).toBe(true);
  const body = (await answer.json()) as Partial<SiteParts> & {
    item?: SiteParts;
  };
  const read = body.item ?? body;
  return { header: read.header ?? null, footer: read.footer ?? null };
}

/**
 * Set the site's default header, footer or both, through Settings' save, as
 * the signed-in user of `page`. A part left out keeps what it is.
 */
export async function setSiteParts(
  page: Page,
  parts: Partial<Record<"header" | "footer", SitePart | null>>
): Promise<void> {
  const data: Record<string, SitePart> = {};
  for (const part of ["header", "footer"] as const) {
    const chosen = parts[part];
    if (chosen !== undefined && chosen !== null) data[part] = chosen;
  }
  if (Object.keys(data).length === 0) return;
  // A plugin route checks a cookie-authenticated write's origin, which a
  // browser sends: the admin's own, so a page not yet on it goes there first.
  if (!page.url().startsWith("http")) await gotoAdmin(page, "/");
  const csrf = (await (await page.request.get(`${API}/auth/csrf`)).json()) as {
    token: string;
  };
  const saved = await page.request.put(SITE_PARTS, {
    headers: { "x-csrf-token": csrf.token, origin: new URL(page.url()).origin },
    data,
  });
  expect(
    saved.ok(),
    `saving the site's header and footer: ${saved.status()} ${await saved.text()}`
  ).toBe(true);
}

/** A component, as the site's default for a part. */
export function component(id: string): SitePart {
  return { kind: "component", id };
}

/** None, as the site's default for a part. */
export const NONE: SitePart = { kind: "none" };
