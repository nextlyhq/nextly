import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  type APIRequestContext,
  type APIResponse,
  type Locator,
  type Page,
} from "@playwright/test";

import { gotoAdmin } from "../support/admin";
import { settleTransitions } from "../support/axe-scan.mjs";
import { test } from "../support/visible";
import { signIn } from "../support/production-sign-in";
import {
  component as siteComponent,
  readSiteParts,
  setSiteParts,
} from "../support/site-parts";

/**
 * Delete component, against a PRODUCTION build: the one way a component is
 * deleted. The document's own Delete, in its "…" menu, is "Delete
 * component…", and so is each list row's action; both open the dialog, which
 * deletes a component only while nothing uses it.
 *
 * Covered here: the dialog's refusal of a used component, from the document
 * and from the list row (the pages named, focus on Close, nothing to confirm,
 * the page's copy untouched, WCAG AA in both schemes), a component nothing
 * uses deleted to its end, a component the site uses as its default header
 * (refused, nothing to confirm), and the list's row action. The other states
 * (someone else's delete, no permission) are the unit suite's, against the
 * route's answers, and the route's behaviour is the integration suite's.
 *
 * Every component and page is made here under a unique name, so nothing
 * reads or writes what another spec owns; the site's default header, which
 * one test changes, is put back as it was.
 *
 * @module tests/production/builder-component-delete
 */

const API = "/admin/api";
const COMPONENTS = `${API}/collections/components/entries`;
const PAGES = `${API}/collections/pages/entries`;
const INSTANCE = "nextly/component-instance";

/** The WCAG 2.2 AA rule tags, as the other accessibility scans name them. */
const AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** The dialog's title once it has found a use. */
const REFUSED = "This component can't be deleted";

/** Distinctive per call, so finding a text cannot be a coincidence. */
const stamp = () =>
  `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

// The delete walks every document on the site in steps, so a test gives it
// room; one worker runs the file's tests in order.
test.describe.configure({ timeout: 240_000 });

/** Fail with the server's message rather than with a bare status code. */
async function idOf(response: APIResponse, what: string): Promise<string> {
  if (!response.ok()) {
    throw new Error(
      `${what} failed: ${response.status()} ${await response.text()}`
    );
  }
  const body = (await response.json()) as { item?: { id?: unknown } };
  const id = body.item?.id;
  if (typeof id !== "string") {
    throw new Error(`${what} answered no id: ${JSON.stringify(body)}`);
  }
  return id;
}

/** A published component holding one heading; answers its id and title. */
async function component(
  api: APIRequestContext,
  text: string
): Promise<{ id: string; title: string }> {
  const tag = stamp();
  const title = `Delete me ${tag}`;
  const id = await idOf(
    await api.post(COMPONENTS, {
      data: {
        title,
        slug: `delete-me-${tag}`,
        status: "published",
        content: {
          formatVersion: 1,
          kind: "component",
          nodes: [
            {
              id: "cd-heading",
              type: "core/heading",
              version: 1,
              props: { text, level: "h2" },
            },
          ],
        },
      },
    }),
    "creating the component"
  );
  return { id, title };
}

/** A published page placing the component; answers its id and title. */
async function pagePlacing(
  api: APIRequestContext,
  componentId: string
): Promise<{ id: string; title: string }> {
  const tag = stamp();
  const title = `Places it ${tag}`;
  const id = await idOf(
    await api.post(PAGES, {
      data: {
        title,
        slug: `places-it-${tag}`,
        status: "published",
        content: {
          formatVersion: 1,
          kind: "page",
          nodes: [
            {
              id: "cd-place",
              type: INSTANCE,
              version: 1,
              props: { componentId },
            },
          ],
        },
      },
    }),
    "creating the page"
  );
  return { id, title };
}

/** Open a component's edit screen and its Delete component dialog. */
async function openDelete(
  page: Page,
  id: string,
  scheme: "light" | "dark" = "light"
): Promise<Locator> {
  await gotoAdmin(page, `/collections/components/${id}`, scheme);
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete component…" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await checked(dialog);
  return dialog;
}

/**
 * Wait until the dry run has read every slice of the site: on a production
 * build with the suite's seed that can take longer than an expectation's
 * default wait.
 */
async function checked(dialog: Locator): Promise<void> {
  await expect(dialog).not.toContainText(/Checking where|Still checking/, {
    timeout: 120_000,
  });
}

/** Every node type a stored document holds, nested slots included. */
function nodeTypes(nodes: unknown): string[] {
  if (!Array.isArray(nodes)) return [];
  return nodes.flatMap(node => {
    const typed = node as { type?: unknown; slots?: Record<string, unknown> };
    const own = typeof typed.type === "string" ? [typed.type] : [];
    const nested = Object.values(typed.slots ?? {}).flatMap(nodeTypes);
    return [...own, ...nested];
  });
}

test.describe("Delete component", () => {
  test("is the editor's own Delete, refuses a used component listing the page, and starts on Close", async ({
    page,
  }) => {
    const api = await signIn(page);
    const used = await component(api, `Copy ${stamp()}`);
    const placing = await pagePlacing(api, used.id);

    await gotoAdmin(page, `/collections/components/${used.id}`);
    // The editor's own Delete is Delete component: a component's own
    // delete is refused unless it is Delete component's last step.
    await page.getByRole("button", { name: "More actions" }).click();
    await expect(
      page.getByRole("menuitem", { name: "Delete", exact: true })
    ).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Delete component…" }).click();
    const dialog = page.getByRole("alertdialog", { name: REFUSED });
    await checked(dialog);
    await expect(dialog).toContainText(
      "is used on 1 page, so it can't be deleted"
    );
    const link = dialog.getByRole("link", { name: placing.title });
    await expect(link).toHaveAttribute(
      "href",
      `/admin/collections/pages/${placing.id}`
    );
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(
      dialog.getByRole("button", { name: "Delete component" })
    ).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();

    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
    const still = await api.get(`${COMPONENTS}/${used.id}`);
    expect(still.status()).toBe(200);
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`refuses in words and colours that pass WCAG AA (${scheme})`, async ({
      page,
    }) => {
      const api = await signIn(page);
      const used = await component(api, `Copy ${stamp()}`);
      await pagePlacing(api, used.id);
      await page.emulateMedia({ reducedMotion: "reduce" });

      const dialog = await openDelete(page, used.id, scheme);
      await expect(
        dialog.getByRole("button", { name: "Check again" })
      ).toBeVisible();
      await settleTransitions(page);

      const results = await new AxeBuilder({ page })
        .include('[role="alertdialog"]')
        .withTags(AA_TAGS)
        .analyze();
      expect(results.violations).toEqual([]);
    });
  }

  test("refuses a used component from its list row too, and leaves the page's copy as it was", async ({
    page,
  }) => {
    const api = await signIn(page);
    const text = `Kept on the page ${stamp()}`;
    const used = await component(api, text);
    const placing = await pagePlacing(api, used.id);

    await gotoAdmin(page, "/collections/components");
    const row = page.locator("tr", { hasText: used.title });
    await row.getByRole("button", { name: /^Actions for / }).click();
    await page.getByRole("menuitem", { name: "Delete component…" }).click();
    const dialog = page.getByRole("alertdialog", { name: REFUSED });
    await checked(dialog);
    await expect(
      dialog.getByRole("link", { name: placing.title })
    ).toBeVisible();

    const still = await api.get(`${COMPONENTS}/${used.id}`);
    expect(still.status()).toBe(200);
    // The page still places the component: nothing was turned into blocks.
    const read = await api.get(`${PAGES}/${placing.id}`);
    expect(read.ok()).toBe(true);
    type Stored = { content?: { nodes?: unknown } };
    const body = (await read.json()) as Stored & { item?: Stored };
    expect(nodeTypes((body.item ?? body).content?.nodes)).toEqual([INSTANCE]);
  });

  test("deletes a component nothing uses once the author confirms", async ({
    page,
  }) => {
    const api = await signIn(page);
    const unused = await component(api, `Unused ${stamp()}`);

    const dialog = await openDelete(page, unused.id);
    await expect(dialog).toContainText("Nothing uses this component");
    await dialog.getByRole("button", { name: "Delete component" }).click();
    await expect(
      page.getByRole("alertdialog", { name: "Component deleted" })
    ).toBeVisible({ timeout: 120_000 });

    const gone = await api.get(`${COMPONENTS}/${unused.id}`);
    expect(gone.status()).toBe(404);
  });

  test("refuses a component the site uses as its default header, saying so, with nothing to confirm", async ({
    page,
  }) => {
    const api = await signIn(page);
    const header = await component(api, `Header ${stamp()}`);
    const previous = await readSiteParts(api);
    await setSiteParts(page, { header: siteComponent(header.id) });

    try {
      await openDelete(page, header.id);
      const refused = page.getByRole("alertdialog", {
        name: "This component can't be deleted yet",
      });
      await expect(
        refused.getByRole("list", { name: "Documents that stop the delete" })
      ).toContainText(
        "The site uses the component as its default header or footer."
      );
      await expect(
        refused.getByRole("button", { name: "Delete component" })
      ).toHaveCount(0);
      const still = await api.get(`${COMPONENTS}/${header.id}`);
      expect(still.status()).toBe(200);
    } finally {
      // The site's default header as it was, so a later test reads its own.
      await setSiteParts(page, previous);
    }
  });

  test("is offered on each row of the Components list, which offers no Delete of its own", async ({
    page,
  }) => {
    const api = await signIn(page);
    const listed = await component(api, `Listed ${stamp()}`);

    await gotoAdmin(page, "/collections/components");
    // A list row is a button (it opens the entry), not a `row`, so it is
    // found as the table row holding the title.
    const row = page.locator("tr", { hasText: listed.title });
    await row.getByRole("button", { name: /^Actions for / }).click();
    await expect(
      page.getByRole("menuitem", { name: "Delete component…" })
    ).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /^Delete$/ })).toHaveCount(
      0
    );
    await page.getByRole("menuitem", { name: "Delete component…" }).click();

    const dialog = page.getByRole("alertdialog", { name: "Delete component" });
    await checked(dialog);
    await expect(dialog).toContainText(listed.title);
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  });
});
