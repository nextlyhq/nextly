/**
 * Account settings, the signed-in person's own page.
 *
 * The avatar menu's account row opens it at `/admin/account`: titled
 * "Account settings", with that name alone as its trail, no rail item lit
 * (it sits on its own, not under Settings), drawn as a Form page. The
 * playground's admin has English alone, so its Language section is hidden;
 * with a second catalog in the admin's answer, choosing that language there
 * turns the admin into it.
 *
 * @module tests/account-settings.spec
 */
import { expect, type Page, type Route } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { waitForShellAnswers } from "./support/shell-geometry";
import { ownSeat, test } from "./support/test";

/** The rail's items, whichever is lit. */
function litRailItems(page: Page) {
  return page.locator('aside nav [data-active="true"]');
}

/** Give a workspace answer's first plugin French strings, or add a plugin. */
function withFrench(workspace: unknown): void {
  const answer = workspace as { plugins?: Array<Record<string, unknown>> };
  const french = {
    translations: { fr: { "nextly.account.title": "Paramètres du compte" } },
  };
  const plugins = answer.plugins ?? [];
  if (plugins.length === 0) plugins.push({ name: "@e2e/french", ...french });
  else plugins[0] = { ...plugins[0], ...french };
  answer.plugins = plugins;
}

/**
 * Give the admin a French catalog, as an installed plugin's would, for one
 * key the page shows, so its title tells which language the admin speaks.
 *
 * The admin reads its workspace answer inside its one startup request, and on
 * its own afterwards, so both are answered with the catalog added.
 */
async function addFrenchCatalog(page: Page): Promise<void> {
  await page.route(
    url =>
      url.pathname.endsWith("/admin-meta/workspace") ||
      (url.pathname.endsWith("/startup") &&
        url.searchParams
          .getAll("path")
          .some(path => path.includes("/admin-meta/workspace"))),
    async (route: Route) => {
      if (route.request().method() !== "GET") return route.fallback();
      // Aborted rather than thrown when the read is given up: a throw out of
      // the handler prints the request, session cookie included.
      let response: Awaited<ReturnType<Route["fetch"]>>;
      try {
        response = await route.fetch();
      } catch {
        await route.abort().catch(() => {});
        return;
      }
      const body = (await response.json()) as {
        parts?: Array<{ path: string; body: unknown }>;
      };
      if (Array.isArray(body.parts)) {
        for (const part of body.parts) {
          if (part.path.includes("/admin-meta/workspace"))
            withFrench(part.body);
        }
      } else {
        withFrench(body);
      }
      await route.fulfill({ response, json: body }).catch(() => {});
    }
  );
}

test.describe("Account settings", () => {
  test("the avatar menu's account row opens it, on its own and as a Form page", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, "/");
    await waitForShellAnswers(page);
    // The positive control: on the dashboard its rail item is the one lit.
    await expect(litRailItems(page)).toHaveCount(1);

    await page
      .getByTestId("rail-account")
      .getByRole("button", { name: "User profile menu" })
      .click();
    await page.getByRole("menuitem", { name: "My Account" }).click();

    await expect(page).toHaveURL(/\/admin\/account$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Account settings" })
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Breadcrumb" })
    ).toHaveText("Account settings");
    await expect(litRailItems(page)).toHaveCount(0);
    await expect(page.locator('[data-page-type="form"]')).toBeVisible();
    // Profile shows, and with one interface language there is no Language.
    await expect(page.getByRole("region", { name: "Profile" })).toBeVisible();
    await expect(page.getByLabel("Name")).toBeVisible();
    await expect(page.getByRole("region", { name: "Language" })).toHaveCount(0);
  });
});

test.describe("Account settings' Language", () => {
  // An account of its own: the language it stores is never another test's.
  ownSeat(1);

  test("choosing a language there turns the admin into it", async ({
    page,
  }) => {
    await addFrenchCatalog(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, "/account");

    const language = page.getByRole("region", { name: "Language" });
    await expect(language).toBeVisible();
    await language
      .getByRole("combobox", { name: "Interface language" })
      .click();
    await page.getByRole("option", { name: "Français" }).click();

    await expect(
      page.getByRole("heading", { level: 1, name: "Paramètres du compte" })
    ).toBeVisible();
    // Stored, not only shown: a fresh load speaks French too.
    await page.reload();
    await expect(
      page.getByRole("heading", { level: 1, name: "Paramètres du compte" })
    ).toBeVisible();
  });
});
