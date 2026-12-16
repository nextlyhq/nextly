/**
 * A save the server refuses with a field's reason shows that reason on the
 * field, and keeps what the author changed.
 *
 * A page's Title is refused at the write when it is longer than 200
 * characters: the rule is a server-side hook, which the browser does not
 * run, so the form sends the save and the server answers 400 with the reason
 * on `title`. The fetcher throws that answer as an `ApiError`, and before the
 * form read one, the author got "Validation failed." in a toast and nothing
 * on the field.
 *
 * Only a browser shows this whole: the request, the refusal's body and the
 * form that reads it are three layers, and a unit test stubs at least one.
 *
 * @module tests/refused-save-field-reason.spec
 */
import { expect } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { chooseFromMainMenu } from "./support/document-bar";
import { includingHidden, test } from "./support/test";

const API = "/admin/api";
const PAGES = `${API}/collections/pages/entries`;
// Unique to this attempt: a retry seeds again.
const RUN = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;
const REASON = "Title must be 200 characters or less.";

test("a refused save puts the server's reason on its field and keeps the edit", async ({
  page,
}) => {
  await gotoAdmin(page, "/");
  const api = page.request;
  const title = `Refused ${RUN}`;
  const created = await api.post(PAGES, {
    data: {
      title,
      slug: `refused-${RUN}`,
      status: "draft",
      content: { formatVersion: 1, kind: "page", nodes: [] },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const pageId = ((await created.json()) as { item: { id: string } }).item.id;

  await gotoAdmin(page, `/collections/pages/${pageId}`);
  const main = page.locator("main");
  const titleField = main.getByRole("textbox", { name: "Title", exact: true });
  await expect(titleField).toHaveValue(title);

  // The edit the server will refuse: a title past 200 characters, which the
  // form itself does not judge.
  const tooLong = `${title} ${"t".repeat(200)}`;
  await titleField.fill(tooLong);
  await expect(titleField).toHaveValue(tooLong);

  const answer = page.waitForResponse(
    response =>
      response.request().method() === "PATCH" &&
      response.url().includes(`/collections/pages/entries/${pageId}`)
  );
  await chooseFromMainMenu(page, "Save draft");
  const refusal = await answer;

  // The server refused it, on the field, in these words.
  expect(refusal.status()).toBe(400);
  const { error } = (await refusal.json()) as {
    error: { data: { errors: { path: string; message: string }[] } };
  };
  expect(error.data.errors).toContainEqual(
    expect.objectContaining({ path: "title", message: REASON })
  );

  // The form names Title in its list of fields to fix, with the server's
  // own reason, rather than a message that only says the save failed. The
  // entry in the list is a button that takes the author to the field.
  const fix = page
    .getByRole("listitem")
    .filter({ hasText: "Please fix the following errors" });
  await expect(fix).toBeVisible();
  await expect(
    fix.getByRole("button", { name: "Title", exact: true })
  ).toBeVisible();
  await expect(fix).toContainText(REASON);
  await expect(
    includingHidden(page).getByText("Validation failed.", { exact: true })
  ).toHaveCount(0);

  // The author's edit is still there, and nothing was stored.
  await expect(titleField).toHaveValue(tooLong);
  const read = await api.get(`${PAGES}/${pageId}?status=all&depth=0`);
  expect(read.ok(), await read.text()).toBe(true);
  // A read by id answers with the document itself.
  const stored = (await read.json()) as { title: string };
  expect(stored.title).toBe(title);
});
