/**
 * A form refused on its page, with JavaScript off, in a PRODUCTION build:
 * the page that answers the post carries the visitor's answers, so it must
 * never be kept by any cache, and the page itself must stay cached as it
 * was, holding no one's answers.
 *
 * - the answer to the post is `no-store` (Next.js answers every post a
 *   server function takes so; nothing stores a `no-store` answer, shared or
 *   private);
 * - a visit to the page afterwards is the page as cached, which a shared
 *   cache may keep, with no summary of refusals and none of the answers.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module tests/production/page-form-answers-never-cached
 */
import {
  expect,
  type APIRequestContext,
  type APIResponse,
} from "@playwright/test";

import { signIn } from "../support/production-sign-in";
import { test } from "../support/visible";

const API = "/admin/api";
/** Distinctive per run, so finding a text cannot be a coincidence. */
const STAMP = Date.now().toString(36);
const SLUG = `uncached-answers-${STAMP}`;
/** What the visitor types, which must come back to them and to no one else. */
const TYPED = `Typed-${STAMP}`;
const ANSWER = `${TYPED} <b>`;

async function idOf(response: APIResponse, what: string): Promise<string> {
  if (!response.ok()) {
    throw new Error(`${what}: ${response.status()} ${await response.text()}`);
  }
  const body = (await response.json()) as { item?: { id?: unknown } };
  return String(body.item?.id);
}

/** A form only the server refuses (no day ticked), on a published page. */
async function seed(api: APIRequestContext): Promise<void> {
  const formId = await idOf(
    await api.post(`${API}/collections/forms/entries`, {
      data: {
        name: `Uncached ${STAMP}`,
        slug: `uncached-${STAMP}`,
        status: "published",
        fields: [
          { type: "text", name: "name", label: "Name", required: true },
          {
            type: "select",
            name: "days",
            label: "Days",
            required: true,
            allowMultiple: true,
            options: [
              { label: "Monday", value: "mon" },
              { label: "Tuesday", value: "tue" },
            ],
          },
        ],
        settings: { confirmationType: "message", successMessage: "Thanks." },
      },
    }),
    "creating the form"
  );
  await idOf(
    await api.post(`${API}/collections/pages/entries`, {
      data: {
        title: `Uncached ${STAMP}`,
        slug: SLUG,
        status: "published",
        content: {
          formatVersion: 1,
          kind: "page",
          nodes: [
            {
              id: "uncached",
              type: "core/form",
              version: 2,
              props: { form: { provider: "forms", ref: formId } },
            },
          ],
        },
      },
    }),
    "creating the page"
  );
}

test.describe("a form refused on its page", () => {
  test("is answered so no cache keeps it, and the page stays cached without it", async ({
    page,
    browser,
    playwright,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
    await seed(await signIn(page));
    const visitor = await playwright.request.newContext({ baseURL });
    const context = await browser.newContext({
      baseURL,
      javaScriptEnabled: false,
      storageState: { cookies: [], origins: [] },
    });
    try {
      // Cached before any post, once its first render is stored: the
      // control for the same check after it.
      const cached = async () => {
        const response = await visitor.get(`/${SLUG}`, {
          headers: { cookie: "" },
        });
        expect(response.status()).toBe(200);
        return response;
      };
      await expect
        .poll(async () => (await cached()).headers()["x-nextjs-cache"], {
          timeout: 10_000,
        })
        .toBe("HIT");
      expect((await cached()).headers()["cache-control"]).toMatch(/s-maxage=/);

      const visitorPage = await context.newPage();
      await visitorPage.goto(`/${SLUG}`);
      await visitorPage.getByLabel(/^Name/).fill(ANSWER);
      const [answered] = await Promise.all([
        visitorPage.waitForResponse(
          response =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === `/${SLUG}`
        ),
        visitorPage.getByRole("button", { name: "Submit" }).click(),
      ]);
      expect(answered.status()).toBe(200);
      expect(answered.headers()["cache-control"]).toContain("no-store");
      // The answer is the visitor's own: their text, as text.
      await expect(visitorPage.getByLabel(/^Name/)).toHaveValue(ANSWER);
      await expect(
        visitorPage.locator("#form-uncached-invalid:visible")
      ).toBeVisible();

      // The page as every other visitor is served it: still cached, and
      // holding none of it.
      const after = await cached();
      expect(after.headers()["x-nextjs-cache"]).toBe("HIT");
      expect(after.headers()["cache-control"]).toMatch(/s-maxage=/);
      const html = await after.text();
      expect(html).not.toContain(TYPED);
      expect(html).not.toContain('id="form-uncached-invalid"');
    } finally {
      await context.close();
      await visitor.dispose();
    }
  });
});
