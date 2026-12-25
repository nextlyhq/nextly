/**
 * The page builder's own address, loaded directly or reloaded, on a PRODUCTION build.
 *
 * The builder opens at a document view's address (`/admin/collections/pages/<id>/builder`), and
 * document views are registered once the workspace answer arrives, after the admin has resolved
 * the address. A direct load or a reload must hold until then, never draw the not-found page, and
 * open the builder once the answer is in; a workspace request that fails must answer with an error
 * and a retry rather than a hold that never ends.
 *
 * @module tests/production/builder-address-direct-load
 */
import {
  expect,
  type APIRequestContext,
  type Page,
  type Route,
} from "@playwright/test";

import { test } from "../support/visible";
import { signIn } from "../support/production-sign-in";

const PAGES = "/admin/api/collections/pages/entries";
const WORKSPACE_PATH = "/admin-meta/workspace";

/** A draft page holding one heading, made through the API; its id. */
async function aPage(api: APIRequestContext, mark: string): Promise<string> {
  const response = await api.post(PAGES, {
    data: {
      title: `Direct load ${mark}`,
      slug: `direct-load-${mark}`,
      status: "draft",
      noHeaderFooter: true,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "00000000-0000-4000-8000-000000000b01",
            type: "core/heading",
            version: 1,
            props: { text: "Opened directly", level: "h2" },
          },
        ],
      },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { item: { id: string } }).item.id;
}

/** Whether the not-found page was ever drawn, reported to this process across loads. */
async function watchForNotFound(page: Page): Promise<() => boolean> {
  let drawn = false;
  await page.exposeFunction("reportNotFound", () => {
    drawn = true;
  });
  await page.addInitScript(() => {
    new MutationObserver(() => {
      if (document.body?.textContent?.includes("Page Not Found")) {
        (window as { reportNotFound?: () => void }).reportNotFound?.();
      }
    }).observe(document, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  return () => drawn;
}

/**
 * Holds the workspace answer until released: the admin's own request for it, and its part of the
 * startup request, which is answered as failed so the admin asks for it on its own.
 */
async function holdWorkspace(
  page: Page,
  answer: "held" | "failed"
): Promise<() => void> {
  let release = () => {};
  const released = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route(
    "**/admin/api/admin-meta/workspace",
    async (route: Route) => {
      if (answer === "failed") {
        await route.fulfill({
          status: 503,
          json: { error: { code: "UNAVAILABLE" } },
        });
        return;
      }
      await released;
      await route.continue().catch(() => undefined);
    }
  );
  await page.route("**/admin/api/startup?**", async (route: Route) => {
    try {
      const response = await route.fetch();
      const body = (await response.json()) as {
        parts?: Array<{ path: string; status: number; body: unknown }>;
      };
      for (const part of body.parts ?? []) {
        if (part.path === WORKSPACE_PATH) {
          part.status = 503;
          part.body = null;
        }
      }
      await route.fulfill({ response, json: body });
    } catch {
      await route.abort().catch(() => undefined);
    }
  });
  return release;
}

test.describe("the page builder's address, loaded directly", () => {
  test("holds, never shows not found, and opens the builder, on a load and on a reload", async ({
    page,
  }) => {
    const api = await signIn(page);
    const id = await aPage(api, String(Date.now()));
    const notFoundDrawn = await watchForNotFound(page);
    const address = `/admin/collections/pages/${id}/builder?field=content`;

    for (const visit of ["load", "reload"] as const) {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      const release = await holdWorkspace(page, "held");
      if (visit === "load") await page.goto(address);
      else await page.reload();

      // Held while the workspace answer is out: the admin's waiting state, not the 404.
      await expect(
        page.getByRole("status").filter({ hasText: "Loading" })
      ).toBeVisible({
        timeout: 30_000,
      });
      expect(notFoundDrawn(), visit).toBe(false);

      release();
      await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
        timeout: 60_000,
      });
      expect(notFoundDrawn(), visit).toBe(false);
    }
  });

  test("answers a failed workspace request with an error and a retry, not an endless hold", async ({
    page,
  }) => {
    const api = await signIn(page);
    const id = await aPage(api, `failed-${String(Date.now())}`);
    const notFoundDrawn = await watchForNotFound(page);
    await holdWorkspace(page, "failed");

    await page.goto(`/admin/collections/pages/${id}/builder?field=content`);

    // Next's route announcer is an alert on every page too, so the hold's is the alert that
    // offers to ask again: the retry is read inside it, beside its error, not anywhere on the page.
    const retry = page.getByRole("button", { name: "Try again" });
    const hold = page.getByRole("alert").filter({ has: retry });
    await expect(hold).toBeVisible({ timeout: 30_000 });
    await expect(hold).toContainText("could not be loaded");
    expect(notFoundDrawn()).toBe(false);
  });
});
