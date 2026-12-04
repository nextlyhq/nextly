/**
 * Account settings, the signed-in person's own page.
 *
 * The avatar menu's account row opens it at `/admin/account`: titled
 * "Account settings", with that name alone as its trail, no rail item lit
 * (it sits on its own, not under Settings), drawn as a Form page. The
 * playground's admin has English alone, so its Language section is hidden;
 * with a plugin's French catalog in the admin's answer, French is offered,
 * and choosing it there is saved and read back on the next visit.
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

/**
 * A plugin with a French catalog, as an installed one could ship: its keys
 * are in its own namespace, its admin slug, as the server requires of every
 * plugin's strings. Its catalog makes French an interface language.
 */
const FRENCH_PLUGIN = {
  name: "e2e-french",
  translations: {
    en: { "e2e-french.greeting": "Hello" },
    fr: { "e2e-french.greeting": "Bonjour" },
  },
};

/** Add the French plugin to a workspace answer's installed plugins. */
function withFrench(workspace: unknown): void {
  const answer = workspace as { plugins?: Array<Record<string, unknown>> };
  answer.plugins = [...(answer.plugins ?? []), FRENCH_PLUGIN];
}

/**
 * Install the French plugin in the admin's answer, so French is offered.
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
    await page.getByRole("menuitem", { name: "Account settings" }).click();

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

  test("a language chosen there is saved, and is the one chosen on the next visit", async ({
    page,
  }) => {
    await addFrenchCatalog(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, "/account");

    const language = page.getByRole("region", { name: "Language" });
    await expect(language).toBeVisible();
    const field = language.getByRole("combobox", {
      name: "Interface language",
    });
    await expect(field).toHaveText("Follow the browser");
    await field.click();
    const saved = page.waitForResponse(
      response =>
        new URL(response.url()).pathname.endsWith("/admin/api/me") &&
        response.request().method() === "PATCH"
    );
    await page.getByRole("option", { name: "Français" }).click();

    const answer = await saved;
    expect(answer.ok()).toBe(true);
    expect(answer.request().postDataJSON()).toEqual({
      interfaceLanguage: "fr",
    });
    // Stored, not only shown: a fresh load reads French back as the choice.
    await page.reload();
    await expect(
      page
        .getByRole("region", { name: "Language" })
        .getByRole("combobox", { name: "Interface language" })
    ).toHaveText("Français");
  });
});
