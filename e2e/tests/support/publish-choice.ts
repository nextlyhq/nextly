/**
 * What the specs of "Choose what to publish…" share: their components and
 * pages, seeded through the admin API, and the dialog opened as an author
 * opens it.
 *
 * @module tests/support/publish-choice
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

export const API = "/admin/api";

/** A suffix no other run's records share. */
export const stamp = () =>
  `${Date.now().toString(36)}${Math.round(Math.random() * 1e4).toString(36)}`;

/** Fails naming `what`, the status and the body, unless `response` is ok. */
export async function ok(
  response: { ok(): boolean; status(): number; text(): Promise<string> },
  what: string
): Promise<void> {
  expect(
    response.ok(),
    `${what}: ${response.status()} ${await response.text()}`
  ).toBe(true);
}

/** A draft component, by id. */
export async function draftComponent(
  api: APIRequestContext,
  title: string
): Promise<string> {
  const created = await api.post(`${API}/collections/components/entries`, {
    data: {
      title,
      slug: title.toLowerCase().replaceAll(" ", "-"),
      content: {
        formatVersion: 1,
        kind: "component",
        nodes: [
          {
            id: "h",
            type: "core/heading",
            version: 1,
            props: { text: title, level: "h2" },
          },
        ],
      },
      status: "draft",
    },
  });
  await ok(created, `creating ${title}`);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/** A page document placing each of the components `ids`, in order. */
export const placing = (ids: readonly string[]) => ({
  formatVersion: 1,
  kind: "page",
  nodes: ids.map((componentId, i) => ({
    id: `place-${String(i)}`,
    type: "nextly/component-instance",
    version: 1,
    props: { componentId },
  })),
});

/** A component's status, read in any status. */
export async function statusOf(
  api: APIRequestContext,
  id: string
): Promise<unknown> {
  const read = await api.get(
    `${API}/collections/components/entries/${id}?status=all`
  );
  await ok(read, `reading component ${id}`);
  const body = (await read.json()) as {
    item?: { status?: unknown };
    status?: unknown;
  };
  return body.item?.status ?? body.status;
}

/** Opens "Choose what to publish…" from the editor on screen. */
export async function openChoice(page: Page): Promise<void> {
  await page.getByRole("button", { name: "More ways to publish" }).click();
  await page.getByRole("menuitem", { name: /Choose what to publish/ }).click();
}

/** The dialog, with English chosen once it has described the parts. */
export async function chosenDialog(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Choose what to publish" });
  await expect(dialog).toBeVisible();
  // A first publish takes the shared fields itself: once the dialog has
  // described the parts they are chosen and cannot be unticked, so only
  // English is ticked by hand.
  await expect(
    dialog.getByText(/a first publish always takes them/)
  ).toBeVisible();
  const english = dialog.getByRole("checkbox", { name: "English" });
  if (!(await english.isChecked())) await english.click();
  return dialog;
}
