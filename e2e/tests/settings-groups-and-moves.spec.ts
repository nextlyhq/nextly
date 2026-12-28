/**
 * The main menu and the Settings panel after the moves, in a real browser:
 * Email lives under Settings › Site, the panel's groups read Site, People, AI,
 * Developers in that order, and Translations shows only on a site with more
 * than one language. User fields live under Builders, with the Schema Builder:
 * `builders-panel.spec.ts` follows them there from their old addresses.
 *
 * What a unit test cannot see: the rail and panel as the shell actually draws
 * them from the server's answers, and the Translations gate reading the
 * locales the startup request delivers.
 */
import { expect, type Page, type Route } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

const rail = (page: Page) => page.getByRole("navigation").first();
const subSidebar = (page: Page) => page.getByTestId("sub-sidebar");

/** The vertical order of texts in the Settings panel, as drawn. */
async function orderOf(page: Page, labels: string[]): Promise<string[]> {
  const tops = await Promise.all(
    labels.map(async label => {
      const box = await subSidebar(page)
        .getByText(label, { exact: true })
        .first()
        .boundingBox();
      return { label, top: box?.y ?? Number.NaN };
    })
  );
  return tops.sort((a, b) => a.top - b.top).map(each => each.label);
}

test("Settings: Site, People, AI, Developers, with Email under Site and no Email in the rail", async ({
  page,
}) => {
  await gotoAdmin(page, "/settings");
  await expect(subSidebar(page)).toBeVisible({ timeout: 30_000 });
  for (const label of ["Site", "People", "AI", "Developers"]) {
    await expect(
      subSidebar(page).getByText(label, { exact: true })
    ).toBeVisible();
  }
  expect(await orderOf(page, ["Site", "People", "AI", "Developers"])).toEqual([
    "Site",
    "People",
    "AI",
    "Developers",
  ]);
  // Email is a Settings destination, before People; User Fields is not one.
  expect(await orderOf(page, ["General", "Email", "Users"])).toEqual([
    "General",
    "Email",
    "Users",
  ]);
  await expect(
    subSidebar(page).getByRole("link", { name: "User Fields" })
  ).toHaveCount(0);
  await expect(rail(page).getByRole("link", { name: "Email" })).toHaveCount(0);

  await subSidebar(page)
    .getByRole("link", { name: "Email", exact: true })
    .click();
  await expect(page).toHaveURL(/\/admin\/settings\/email/);
});

test("Translations shows on the playground's three-language site", async ({
  page,
}) => {
  await gotoAdmin(page, "/");
  await expect(
    rail(page).getByRole("link", { name: "Translations" })
  ).toBeVisible({ timeout: 30_000 });
});

/** Cut every `locales` list in a JSON answer down to its first language. */
function oneLanguage(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(oneLanguage);
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).map(
      ([key, inner]) =>
        key === "locales" && Array.isArray(inner)
          ? [key, inner.slice(0, 1)]
          : [key, oneLanguage(inner)]
    );
    return Object.fromEntries(entries);
  }
  return value;
}

async function serveOneLanguage(route: Route): Promise<void> {
  const response = await route.fetch();
  try {
    const body = (await response.json()) as unknown;
    await route.fulfill({ response, json: oneLanguage(body) });
  } catch {
    await route.fulfill({ response });
  }
}

test("Translations hides on a site with one language", async ({ page }) => {
  // The locales arrive with the startup request and with admin-meta; both
  // are answered here as a one-language site would answer them.
  await page.route("**/admin/api/startup?**", serveOneLanguage);
  await page.route("**/admin/api/admin-meta**", serveOneLanguage);
  await gotoAdmin(page, "/");
  // The rail has settled once Media Library is drawn.
  await expect(
    rail(page).getByRole("link", { name: "Media Library" })
  ).toBeVisible({ timeout: 30_000 });
  await expect(
    rail(page).getByRole("link", { name: "Translations" })
  ).toHaveCount(0);
});
