import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { signIn } from "../support/production-sign-in";
import { test } from "../support/visible";

/**
 * The words a form shows visitors that no form's author wrote, changed on the
 * Forms section's Visitor words screen, in a PRODUCTION build: a form placed
 * on a published page, served from the cache, shows the saved word on a
 * visit well inside a cached answer's lifetime, so the save refreshed it by
 * its tag rather than by time; cleared, the default comes back the same way.
 * A word that drops a placeholder is refused beside its box.
 *
 * Asked as a visitor with no session, as the claim is about what every
 * visitor is served. Black box like the rest of `e2e/`: no product code is
 * imported.
 *
 * @module tests/production/forms-visitor-words
 */

const API = "/admin/api";
const SCREEN = "/admin/plugins/nextlyhq-plugin-form-builder/visitor-words";
/** Distinctive per run, so finding a word cannot be a coincidence. */
const STAMP = Date.now().toString(36);
const WORD = `Pick one ${STAMP}…`;
/** The plugin's own English word for a dropdown's empty choice. */
const DEFAULT_WORD = "Choose…";
/** How long a change may take to show: well under a cached answer's life. */
const REFRESH_MS = 15_000;

/** A published form with a dropdown that names no empty choice, on a page. */
async function seed(api: APIRequestContext): Promise<string> {
  const form = await api.post(`${API}/collections/forms/entries`, {
    data: {
      name: `Visitor words ${STAMP}`,
      slug: `visitor-words-${STAMP}`,
      status: "published",
      fields: [
        {
          type: "select",
          name: "where",
          label: "Where",
          options: [
            { label: "North", value: "north" },
            { label: "South", value: "south" },
          ],
        },
      ],
    },
  });
  expect(form.ok(), `seeding the form: ${form.status()}`).toBe(true);
  const formId = String(
    ((await form.json()) as { item: { id: string } }).item.id
  );
  const slug = `visitor-words-page-${STAMP}`;
  const page = await api.post(`${API}/collections/pages/entries`, {
    data: {
      title: `Visitor words page ${STAMP}`,
      slug,
      status: "published",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "visitor-words",
            type: "core/form",
            version: 2,
            props: { form: { provider: "forms", ref: formId } },
          },
        ],
      },
    },
  });
  expect(page.ok(), `seeding the page: ${page.status()}`).toBe(true);
  return `/${slug}`;
}

/**
 * Until the anonymous page at `path` draws `word` as its dropdown's empty
 * choice, and not `gone`. Each attempt's cache state is kept, so a failure
 * says whether the cache kept serving the old page or rendered it again.
 */
async function shows(
  visitor: APIRequestContext,
  path: string,
  word: string,
  gone: string
): Promise<void> {
  const seen: string[] = [];
  const drawn = (html: string, text: string) =>
    html.includes(`>${text}</option>`);
  try {
    await expect
      .poll(
        async () => {
          const response = await visitor.get(path, { headers: { cookie: "" } });
          const html = await response.text();
          const found = drawn(html, word) && !drawn(html, gone);
          seen.push(
            `${response.status()}/${response.headers()["x-nextjs-cache"] ?? "-"}:${found ? "new" : "old"}`
          );
          return found;
        },
        { timeout: REFRESH_MS, intervals: [250, 500, 1_000] }
      )
      .toBe(true);
  } catch (error) {
    throw new Error(
      `"${word}" never showed at ${path}; each attempt: ${seen.join(" ")}`,
      { cause: error }
    );
  }
}

/** The screen's box for the dropdown's empty choice. */
const chooseBox = (page: Page) =>
  page.getByRole("textbox", { name: "Dropdown's empty choice" });

/** Save the screen's changes, and wait for the save to be answered. */
async function save(page: Page): Promise<void> {
  const answered = page.waitForResponse(
    response =>
      response.url().includes("/visitor-words") &&
      response.request().method() === "PUT"
  );
  await page.getByRole("button", { name: "Save changes" }).click();
  expect((await answered).ok()).toBe(true);
  // The latest toast: an earlier save's may still be on screen.
  await expect(
    page.getByText("Visitor words saved for English.").last()
  ).toBeVisible();
  // The save's answer is the new starting point: nothing left to save.
  await expect(
    page.getByRole("button", { name: "Save changes" })
  ).toBeDisabled();
}

test.describe("the words visitors see on forms, changed in the admin", () => {
  test("reach a cached page placing a form on its next visit, and the default comes back once cleared", async ({
    page,
    playwright,
  }, testInfo) => {
    // Two waits for a refresh, each bounded by REFRESH_MS, besides the seed,
    // the screen and the first visits.
    test.setTimeout(2 * REFRESH_MS + 90_000);
    const baseURL = testInfo.project.use.baseURL;
    if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
    const api = await signIn(page);
    const visitor = await playwright.request.newContext({ baseURL });
    const path = await seed(api);
    try {
      // Cached with the plugin's word: two visits, so the second can be the
      // cache's answer.
      await shows(visitor, path, DEFAULT_WORD, WORD);
      await shows(visitor, path, DEFAULT_WORD, WORD);

      await page.goto(SCREEN);
      const box = chooseBox(page);
      await expect(box).toHaveAttribute("placeholder", DEFAULT_WORD);

      // A word that drops a placeholder is refused beside its box.
      const hint = page.getByRole("textbox", { name: "Hint for a range" });
      await hint.fill("Choose {min} of them.");
      await expect(hint).toHaveAttribute("aria-invalid", "true");
      await expect(
        page.getByText("Keep {max}: it shows the most picks.")
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Save changes" })
      ).toBeDisabled();
      await hint.fill("");

      // Saved, the next visit shows it, well inside a cached answer's life.
      await box.fill(WORD);
      await expect(page.getByText("1 word changed in English")).toBeVisible();

      // A sidebar link with the word unsaved asks first, and staying keeps it.
      await page.getByRole("link", { name: "Submissions" }).click();
      const leaving = page.getByRole("alertdialog");
      await expect(leaving).toBeVisible();
      await leaving.getByRole("button", { name: /keep editing/i }).click();
      await expect(page).toHaveURL(new RegExp(`${SCREEN}$`));
      await expect(box).toHaveValue(WORD);
      await save(page);
      await shows(visitor, path, WORD, DEFAULT_WORD);

      // Cleared, the plugin's word comes back the same way.
      await page
        .getByRole("button", {
          name: "Use default for Dropdown's empty choice",
        })
        .click();
      await expect(box).toHaveValue("");
      await save(page);
      await shows(visitor, path, DEFAULT_WORD, WORD);
    } finally {
      // Leave the site's words as they were, whatever failed above.
      const read = await api.get(
        `${API}/plugins/@nextlyhq/plugin-form-builder/visitor-words`
      );
      if (read.ok()) {
        const { version } = (await read.json()) as { version: string | null };
        await api.put(
          `${API}/plugins/@nextlyhq/plugin-form-builder/visitor-words`,
          {
            data: { language: "en", version, words: {} },
          }
        );
      }
      await visitor.dispose();
    }
  });
});
