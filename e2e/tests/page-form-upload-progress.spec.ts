/**
 * A Forms form with a file field on a page builder page: where JavaScript
 * runs, each file uploads as it is picked, showing its progress, and can be
 * removed before the form is sent; where it does not, or the forms plugin's
 * page script cannot load, the file is sent in the plain form post, as it
 * always was. A file the site cannot take is refused in the visitor's view,
 * never lost silently.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module page-form-upload-progress.spec
 */
import { expect, type Browser, type Page } from "@playwright/test";

import { includingHidden, test } from "./support/test";

const API = "/admin/api";

/** Where a form's file is sent; the address may name the page's language (`?locale=`). */
const UPLOADS = "**/forms/*/upload*";

/** A small PDF, told apart by `marker`. */
function pdf(marker: string) {
  return {
    name: `${marker}.pdf`,
    mimeType: "application/pdf",
    buffer: Buffer.from(`%PDF-1.4\n%${marker}\n%%EOF\n`),
  };
}

const stampOf = () => `${Date.now()}-${Math.round(Math.random() * 1e6)}`;

/** A published Forms form taking an email and several papers, and a published page placing it. */
async function seed(page: Page): Promise<{ formId: string; slug: string }> {
  const stamp = stampOf();
  const form = await page.request.post(`${API}/collections/forms/entries`, {
    data: {
      name: `Papers ${stamp}`,
      slug: `papers-${stamp}`,
      status: "published",
      fields: [
        { type: "email", name: "email", label: "Email", required: true },
        {
          type: "file",
          name: "papers",
          label: "Papers",
          accept: "application/pdf",
          multiple: true,
        },
      ],
      settings: {
        confirmationType: "message",
        successMessage: `Thanks ${stamp}, papers received.`,
        honeypotEnabled: false,
      },
    },
  });
  expect(form.ok(), `seeding the form: ${form.status()}`).toBe(true);
  const formId = String(
    ((await form.json()) as { item: { id: string } }).item.id
  );
  const slug = `papers-page-${stamp}`;
  const created = await page.request.post(`${API}/collections/pages/entries`, {
    data: {
      title: `Papers page ${stamp}`,
      slug,
      status: "published",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "papers",
            type: "core/form",
            version: 2,
            props: { form: { provider: "forms", ref: formId } },
          },
        ],
      },
    },
  });
  expect(created.ok(), `seeding the page: ${created.status()}`).toBe(true);
  return { formId, slug };
}

/** A visitor, signed in to nothing, with JavaScript on or off. */
async function visitor(
  browser: Browser,
  baseURL: string | undefined,
  javaScriptEnabled: boolean
) {
  const context = await browser.newContext({
    javaScriptEnabled,
    storageState: { cookies: [], origins: [] },
    ...(baseURL === undefined ? {} : { baseURL }),
  });
  return { context, page: await context.newPage() };
}

/** The submissions kept for `formId`, as the admin reads them. */
async function kept(page: Page, formId: string) {
  const read = await page.request.get(
    `${API}/collections/form-submissions/entries?where[form][equals]=${formId}&limit=10`
  );
  expect(read.ok()).toBe(true);
  return ((await read.json()) as { items: { data: Record<string, unknown> }[] })
    .items;
}

/** The page as a visitor with JavaScript sees it: the files field readied by the forms plugin's script. */
async function open(visitorPage: Page, slug: string): Promise<void> {
  await visitorPage.goto(`/${slug}`);
  await expect(visitorPage.getByLabel("Papers")).toHaveAttribute(
    "data-forms-ready",
    ""
  );
}

/** Fill the email and send, then see the form's own thanks. */
async function sendAndSeeThanks(visitorPage: Page): Promise<void> {
  await visitorPage
    .getByRole("textbox", { name: "Email (required)" })
    .fill("ada@example.com");
  await visitorPage.getByRole("button", { name: "Submit" }).click();
  await expect(visitorPage).toHaveURL(/#form-papers-sent$/);
  await expect(visitorPage.locator("#form-papers-sent:visible")).toContainText(
    "papers received."
  );
}

test.describe("a page form's files, with JavaScript on", () => {
  test("upload as they are picked, show their progress, can be removed, and are sent with the form", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    const { formId, slug } = await seed(page);
    const { context, page: visitorPage } = await visitor(
      browser,
      baseURL,
      true
    );
    try {
      // A slow connection: each upload's answer waits.
      let heldBack = 0;
      await visitorPage.route(UPLOADS, async route => {
        heldBack += 1;
        try {
          await new Promise(resolve => setTimeout(resolve, 1500));
          await route.continue();
        } catch {
          // The visitor removed the file: the request is gone.
        }
      });
      await open(visitorPage, slug);
      await visitorPage
        .getByLabel("Papers")
        .setInputFiles([pdf("first"), pdf("second")]);

      // Each file shows its own progress while it uploads.
      await expect(
        visitorPage.getByRole("progressbar", { name: "Uploading first.pdf" })
      ).toBeVisible();
      await expect(
        visitorPage.getByRole("progressbar", { name: "Uploading second.pdf" })
      ).toBeVisible();
      await expect
        .poll(() => heldBack, { message: "an upload was held back" })
        .toBeGreaterThan(0);

      // Removed while it uploads: it is gone, and never sent.
      await visitorPage
        .getByRole("button", { name: "Remove first.pdf" })
        .click();
      await expect(
        includingHidden(visitorPage).getByText("first.pdf")
      ).toHaveCount(0);

      await expect(
        visitorPage.getByRole("listitem").filter({ hasText: "second.pdf" })
      ).toContainText("Uploaded");
      await sendAndSeeThanks(visitorPage);

      const [submission] = await kept(page, formId);
      const papers = submission?.data.papers;
      expect(Array.isArray(papers) ? papers : []).toHaveLength(1);
    } finally {
      await context.close();
    }
  });

  test("hold a send made while a file still uploads, and send it once the file is in", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    const { formId, slug } = await seed(page);
    const { context, page: visitorPage } = await visitor(
      browser,
      baseURL,
      true
    );
    try {
      await visitorPage.route(UPLOADS, async route => {
        try {
          await new Promise(resolve => setTimeout(resolve, 2500));
          await route.continue();
        } catch {
          // The page went away mid-upload.
        }
      });
      await open(visitorPage, slug);
      await visitorPage.getByLabel("Papers").setInputFiles([pdf("late")]);
      await visitorPage
        .getByRole("textbox", { name: "Email (required)" })
        .fill("ada@example.com");
      await visitorPage.getByRole("button", { name: "Submit" }).click();
      await expect(
        visitorPage.getByRole("button", { name: "Uploading files…" })
      ).toBeVisible();

      await expect(visitorPage).toHaveURL(/#form-papers-sent$/, {
        timeout: 15_000,
      });
      const [submission] = await kept(page, formId);
      expect(submission?.data.papers).toHaveLength(1);
    } finally {
      await context.close();
    }
  });

  test("show the site's refusal when a file cannot be kept, and do not send the form", async ({
    page,
    browser,
    baseURL,
  }) => {
    const { formId, slug } = await seed(page);
    const { context, page: visitorPage } = await visitor(
      browser,
      baseURL,
      true
    );
    const refusal =
      "File uploads are not available on this site right now. Please try again later or contact the site.";
    try {
      // The site losing its private storage after the page was drawn: the
      // upload route refuses as it does then.
      await visitorPage.route(UPLOADS, route =>
        route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "SERVICE_UNAVAILABLE", message: refusal },
          }),
        })
      );
      await open(visitorPage, slug);
      await visitorPage.getByLabel("Papers").setInputFiles([pdf("kept-out")]);
      await expect(
        visitorPage.getByRole("listitem").filter({ hasText: "kept-out.pdf" })
      ).toContainText(refusal);

      await visitorPage
        .getByRole("textbox", { name: "Email (required)" })
        .fill("ada@example.com");
      await visitorPage.getByRole("button", { name: "Submit" }).click();
      await expect(visitorPage).not.toHaveURL(/#form-papers-sent$/);
      expect(await kept(page, formId)).toHaveLength(0);
    } finally {
      await context.close();
    }
  });
});

test.describe("a page form's files, without the page script", () => {
  test("are sent in the plain form post with JavaScript off", async ({
    page,
    browser,
    baseURL,
  }) => {
    const { formId, slug } = await seed(page);
    const { context, page: visitorPage } = await visitor(
      browser,
      baseURL,
      false
    );
    try {
      await visitorPage.goto(`/${slug}`);
      await visitorPage.getByLabel("Papers").setInputFiles([pdf("plain")]);
      await sendAndSeeThanks(visitorPage);
      const [submission] = await kept(page, formId);
      expect(submission?.data.papers).toHaveLength(1);
    } finally {
      await context.close();
    }
  });

  test("are sent in the plain form post when the forms plugin's script cannot load", async ({
    page,
    browser,
    baseURL,
  }) => {
    const { formId, slug } = await seed(page);
    const { context, page: visitorPage } = await visitor(
      browser,
      baseURL,
      true
    );
    try {
      await visitorPage.route("**/page-forms/*.js", route => route.abort());
      await visitorPage.goto(`/${slug}`);
      await visitorPage.getByLabel("Papers").setInputFiles([pdf("blocked")]);
      await expect(visitorPage.getByRole("progressbar")).toHaveCount(0);
      await sendAndSeeThanks(visitorPage);
      const [submission] = await kept(page, formId);
      expect(submission?.data.papers).toHaveLength(1);
    } finally {
      await context.close();
    }
  });
});
