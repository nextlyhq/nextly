/**
 * A save the server refuses with a field's reason shows that reason on the
 * field, and keeps what the author changed.
 *
 * A header & footer's Header picker is refused at the write when the
 * component it names no longer exists: the rule is a server-side hook, which
 * the browser does not run, so the form sends the save and the server
 * answers 400 with the reason on the row's component. The fetcher throws
 * that answer as an `ApiError`, and before the form read one, the author got
 * "Validation failed." in a toast and nothing on the field.
 *
 * Only a browser shows this whole: the request, the refusal's body and the
 * form that reads it are three layers, and a unit test stubs at least one.
 *
 * @module tests/refused-save-field-reason.spec
 */
import { expect, type APIRequestContext } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { includingHidden, test } from "./support/test";
import { chooseFromMainMenu } from "./support/document-bar";

const API = "/admin/api";
// Unique to this attempt: a retry seeds again.
const RUN = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;
const REASON =
  "The header names a component that doesn't exist. Choose another component for the header.";

/** A published component, made through the API, by its id. */
async function madeComponent(
  api: APIRequestContext,
  title: string,
  slug: string
): Promise<string> {
  const component = await api.post(`${API}/collections/components/entries`, {
    data: {
      title,
      slug,
      status: "published",
      content: {
        formatVersion: 1,
        kind: "component",
        nodes: [
          {
            id: "t",
            type: "core/heading",
            version: 1,
            props: { text: title, level: "h2" },
          },
        ],
      },
    },
  });
  expect(component.ok(), await component.text()).toBe(true);
  return ((await component.json()) as { item: { id: string } }).item.id;
}

test("a refused save puts the server's reason on its field and keeps the edit", async ({
  page,
}) => {
  await gotoAdmin(page, "/");
  const api = page.request;
  // Two components, and a header & footer whose header and footer are the
  // first.
  const componentId = await madeComponent(api, `Band ${RUN}`, `band-${RUN}`);
  const goneTitle = `Gone ${RUN}`;
  const goneId = await madeComponent(api, goneTitle, `gone-${RUN}`);
  const layout = await api.post(`${API}/collections/layouts/entries`, {
    data: {
      title: `Two rows ${RUN}`,
      slug: `two-rows-${RUN}`,
      areas: [
        { area: "header", component: componentId },
        { area: "footer", component: componentId },
      ],
      status: "draft",
    },
  });
  expect(layout.ok(), await layout.text()).toBe(true);
  const layoutId = ((await layout.json()) as { item: { id: string } }).item.id;

  await gotoAdmin(page, `/collections/layouts/${layoutId}`);
  const main = page.locator("main");
  // A Header picker and a Footer picker, and no list of areas.
  const header = main.getByLabel("Header", { exact: true });
  await expect(header).toContainText(`Band ${RUN}`);
  await expect(main.getByLabel("Footer", { exact: true })).toContainText(
    `Band ${RUN}`
  );
  await expect(main.getByRole("combobox", { name: "Area" })).toHaveCount(0);

  // The edit the server will refuse: the header names a component that is
  // gone by the time the save reaches the server. A component is deleted
  // only through Delete component, so the save names an id that never
  // existed in its place, as a component deleted meanwhile would read.
  await header.click();
  await page.getByRole("option", { name: new RegExp(goneTitle) }).click();
  await expect(header).toContainText(goneTitle);
  const missing = `missing-${RUN}`;
  await page.route(
    `**/collections/layouts/entries/${layoutId}**`,
    async route => {
      try {
        const request = route.request();
        const body = request.postData();
        if (request.method() !== "PATCH" || body === null) {
          await route.continue();
          return;
        }
        await route.continue({ postData: body.split(goneId).join(missing) });
      } catch {
        // The page went away with the request held: nothing is left to answer.
      }
    }
  );

  const answer = page.waitForResponse(
    response =>
      response.request().method() === "PATCH" &&
      response.url().includes(`/collections/layouts/entries/${layoutId}`)
  );
  await chooseFromMainMenu(page, "Save draft");
  const refusal = await answer;

  // The server refused it, on the field, in these words.
  expect(refusal.status()).toBe(400);
  const { error } = (await refusal.json()) as {
    error: { data: { errors: { path: string; message: string }[] } };
  };
  expect(error.data.errors).toContainEqual(
    expect.objectContaining({ path: "areas[0].component", message: REASON })
  );

  // The form says it under the Header picker, as a field's own error (the
  // alert a field draws under itself), not in a toast that only says the
  // save failed. The save state's announcement carries the reason too, but as a
  // live region rather than an alert, so finding the words anywhere on the
  // page would prove nothing.
  await expect(
    main.getByRole("alert").filter({ hasText: REASON })
  ).toBeVisible();
  await expect(
    includingHidden(page).getByText("Validation failed.", { exact: true })
  ).toHaveCount(0);

  // The author's edit is still there, and nothing was stored.
  await expect(header).toContainText(goneTitle);
  const read = await api.get(
    `${API}/collections/layouts/entries/${layoutId}?status=all&depth=0`
  );
  expect(read.ok(), await read.text()).toBe(true);
  // A read by id answers with the document itself.
  const stored = (await read.json()) as {
    areas: { area: string; component: string }[];
  };
  expect(stored.areas.map(row => [row.area, row.component])).toEqual([
    ["header", componentId],
    ["footer", componentId],
  ]);
});
