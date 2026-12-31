import {
  expect,
  type APIRequestContext,
  type APIResponse,
} from "@playwright/test";

import { test } from "../support/visible";
import { signIn } from "../support/production-sign-in";
import {
  component,
  partComponent,
  readSiteParts,
  setSiteParts,
} from "../support/site-parts";

/**
 * A published page is served between its header and its footer, from a
 * PRODUCTION build.
 *
 * The playground's page route draws a page's parts with the plugin's
 * provider, so a page that chooses neither part is drawn inside the site's
 * default header and default footer: the header component, the page, then
 * the footer component. Each part is the page's own to switch off, the other
 * kept. Everything is authored
 * through the API the editor writes with, and read back as an anonymous
 * visitor, because the claim is about what the product serves for content the
 * product accepted.
 *
 * The route answers visitors from the cache, so what it shows is that the
 * cached page is refreshed by that component's publish, which is the tag doing
 * its work in a real build. Which pages each write reaches, and how many
 * times, is measured over the tag sets in
 * `packages/blocks-react/src/next.layouts.test.ts`.
 *
 * @module tests/production/pages-in-their-layout
 */

const API = "/admin/api";

/** Distinctive per run, so finding a text cannot be a coincidence. */
const STAMP = Date.now().toString(36);
const HEADER_ONE = `Site header one ${STAMP}`;
const HEADER_TWO = `Site header two ${STAMP}`;
const FOOTER = `Site footer ${STAMP}`;
const BODY = `Page between its parts ${STAMP}`;
const SLUG = `in-its-parts-${STAMP}`;

const headingDocument = (
  kind: "page" | "component",
  id: string,
  text: string
) => ({
  formatVersion: 1,
  kind,
  nodes: [
    { id, type: "core/heading", version: 1, props: { text, level: "h2" } },
  ],
});

/** Fail with the server's message rather than with a bare status code. */
async function itemOf(
  response: APIResponse,
  what: string
): Promise<{ id: string }> {
  if (!response.ok()) {
    throw new Error(
      `${what} failed: ${response.status()} ${await response.text()}`
    );
  }
  const body = (await response.json()) as { item?: { id?: unknown } };
  const id = body.item?.id;
  if (typeof id !== "string") {
    throw new Error(`${what} answered no id: ${JSON.stringify(body)}`);
  }
  return { id };
}

/** The page as an anonymous visitor gets it. */
async function served(request: APIRequestContext): Promise<string> {
  const response = await request.get(`/${SLUG}`, { headers: { cookie: "" } });
  expect(response.status()).toBe(200);
  return await response.text();
}

/** How long a write may take to show: well under a cached answer's life. */
const REFRESH_MS = 15_000;

/**
 * The page as served once a write has shown: polled for `REFRESH_MS`.
 *
 * A page published after the build is answered from its route's fallback
 * shell, and Next.js renders the path's own page in the background as it
 * does. A visit made while that render is still running shares it, so the
 * first visit after a write can still show the page from before the write.
 * The render that shared it is not kept, so the next visit is fresh. The
 * guarantee is a refresh within `REFRESH_MS`, not on the very next visit.
 */
async function servedOnceShown(
  request: APIRequestContext,
  shown: (html: string) => boolean
): Promise<string> {
  let html = "";
  await expect
    .poll(
      async () => {
        html = await served(request);
        return shown(html);
      },
      { timeout: REFRESH_MS }
    )
    .toBe(true);
  return html;
}

/**
 * The drawn markup only. The response also carries the React payload in
 * inline scripts, which names the page's title and its whole tree again,
 * ahead of where the markup draws them, so positions are read without it.
 */
function drawnMarkup(html: string): string {
  return html
    .replace(/<script[^>]*>[\s\S]*?<\/script>/g, "")
    .replace(/<title>[\s\S]*?<\/title>/g, "");
}

/** The page's own None for each part, published. */
async function switchParts(
  api: APIRequestContext,
  id: string,
  parts: { noHeader: boolean; noFooter: boolean },
  what: string
): Promise<void> {
  const answer = await api.patch(`${API}/collections/pages/entries/${id}`, {
    data: { ...parts, status: "published", _overwrite: true },
  });
  expect(
    answer.ok(),
    `${what}: ${answer.status()} ${await answer.text()}`
  ).toBe(true);
}

test.describe("a page served between its header and its footer", () => {
  test("draws the site's default header and footer, drops each when switched off, and follows a header publish", async ({
    page,
    request,
  }, testInfo) => {
    // 1. Signed in as the file's one sign-in; dev auto-login is blocked here.
    await signIn(page);
    const api = page.request;

    // 2. A header and a footer component, made the site's default header and
    //    default footer through Settings' own save.
    const header = await partComponent(api, {
      title: `Header ${STAMP}`,
      slug: `header-${STAMP}`,
      area: "header",
      nodes: headingDocument("component", "hdr", HEADER_ONE).nodes,
    });
    const footer = await partComponent(api, {
      title: `Footer ${STAMP}`,
      slug: `footer-${STAMP}`,
      area: "footer",
      nodes: headingDocument("component", "ftr", FOOTER).nodes,
    });
    const previous = await readSiteParts(api);
    await setSiteParts(page, {
      header: component(header),
      footer: component(footer),
    });

    try {
      // 3. A published page choosing neither part: it uses the defaults.
      const created = await itemOf(
        await api.post(`${API}/collections/pages/entries`, {
          data: {
            title: `Between its parts ${STAMP}`,
            slug: SLUG,
            content: headingDocument("page", "body", BODY),
            status: "published",
          },
        }),
        "creating the page"
      );

      const html = await served(request);
      // Kept with the run, so a failure below can be read against what was
      // served.
      await testInfo.attach("served.html", {
        body: html,
        contentType: "text/html",
      });
      // The population first, so the region assertions cannot pass on an
      // empty page.
      expect(html).toContain(BODY);
      expect(html).toContain('data-nextly-region="header"');
      expect(html).toContain('data-nextly-region="footer"');
      const drawn = drawnMarkup(html);
      const at = (text: string) => drawn.indexOf(text);
      expect(at(HEADER_ONE)).toBeGreaterThan(-1);
      expect(at(HEADER_ONE)).toBeLessThan(at(BODY));
      expect(at(FOOTER)).toBeGreaterThan(at(BODY));
      // One site sheet for the header, the page and the footer together.
      expect(drawn.match(/data-nx-site-sheet=/g) ?? []).toHaveLength(1);
      // The landmarks a visitor's screen reader moves by, in the browser.
      await page.goto(`/${SLUG}`);
      await expect(
        page.getByRole("banner").getByRole("heading", { name: HEADER_ONE })
      ).toBeVisible();
      await expect(
        page.getByRole("contentinfo").getByRole("heading", { name: FOOTER })
      ).toBeVisible();

      // 4. The header switched off on the page: the footer is still served
      //    after the page, and no header is.
      await switchParts(
        api,
        created.id,
        { noHeader: true, noFooter: false },
        "switching the header off"
      );
      const footerOnly = await servedOnceShown(
        request,
        html => !html.includes('data-nextly-region="header"')
      );
      expect(footerOnly).toContain(BODY);
      expect(footerOnly).not.toContain(HEADER_ONE);
      expect(footerOnly).toContain('data-nextly-region="footer"');
      const footerOnlyDrawn = drawnMarkup(footerOnly);
      expect(footerOnlyDrawn.indexOf(FOOTER)).toBeGreaterThan(
        footerOnlyDrawn.indexOf(BODY)
      );

      // 5. The footer switched off too: neither is served.
      await switchParts(
        api,
        created.id,
        { noHeader: true, noFooter: true },
        "switching the footer off"
      );
      const bare = await servedOnceShown(
        request,
        html => !html.includes("data-nextly-region")
      );
      expect(bare).toContain(BODY);
      expect(bare).not.toContain("data-nextly-region");
      expect(bare).not.toContain(HEADER_ONE);
      expect(bare).not.toContain(FOOTER);

      // 6. Both back on, then a new revision of the header published: the
      //    page serves the new header, through the cached component read its
      //    publish revalidated.
      await switchParts(
        api,
        created.id,
        { noHeader: false, noFooter: false },
        "switching both back on"
      );
      await servedOnceShown(
        request,
        html => html.includes(HEADER_ONE) && html.includes(FOOTER)
      );

      const revised = await api.patch(
        `${API}/collections/components/entries/${header}`,
        {
          data: {
            content: headingDocument("component", "hdr", HEADER_TWO),
            status: "published",
            _overwrite: true,
          },
        }
      );
      expect(
        revised.ok(),
        `publishing the header: ${revised.status()} ${await revised.text()}`
      ).toBe(true);
      const after = await servedOnceShown(request, html =>
        html.includes(HEADER_TWO)
      );
      expect(after).toContain(HEADER_TWO);
      expect(after).not.toContain(HEADER_ONE);
    } finally {
      // The site's defaults as they were, so a later spec reads its own.
      await setSiteParts(page, previous);
    }
  });
});
