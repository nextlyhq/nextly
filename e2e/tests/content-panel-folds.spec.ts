/**
 * A heading the person folds in the Content panel is kept for them on the
 * server, so a second browser signed in as the same person draws it folded
 * from its first paint: never drawn open and then folded.
 *
 * The playground names no content group of its own (no collection or Single
 * sets `admin.group`), so the panel's headings are "Collections" and
 * "Singles", the plugin groups after them. "Singles" is the heading folded
 * here: it starts open, and a plugin group starts folded instead.
 *
 * The second browser starts with nothing on the device: only its cookies are
 * the person's, so the fold it draws can only have come from the server.
 * Every spec file signs in as an account of its own (`./support/test`), so the
 * fold is this file's person's alone, and it is unfolded again at the end.
 *
 * @module tests/content-panel-folds.spec
 */
import {
  expect,
  type Locator,
  type Page,
  type Response,
} from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { waitForShellAnswers } from "./support/shell-geometry";
import { fileAccount, test } from "./support/test";

/** Where the admin keeps the person's preferences. */
const PREFERENCES_PATH = "/admin/api/me/preferences";

/** The heading folded, as the panel labels it, and the key it is kept under. */
const HEADING = "Singles";
const FOLD_KEY = "singles";

const WIDE = { width: 1440, height: 900 };

/** The panel's list of content, where its headings and links are. */
function contentList(page: Page): Locator {
  return page
    .getByTestId("sub-sidebar")
    .getByRole("navigation", { name: "Content" });
}

/**
 * The heading's button. Named "Singles, 4" once its list has arrived and
 * "Singles" before, so either name finds it at its first appearance.
 */
function heading(page: Page): Locator {
  return contentList(page).getByRole("button", {
    name: new RegExp(`^${HEADING}(, \\d+)?$`),
  });
}

/** Whether a response answers a change to the person's preferences. */
function isPreferencesChange(response: Response): boolean {
  return (
    response.request().method() === "PATCH" &&
    new URL(response.url()).pathname === PREFERENCES_PATH
  );
}

/**
 * Press the heading and wait until the server has answered the change it
 * sends, so what a second browser reads is what this one kept.
 */
async function pressAndKeep(page: Page, folded: boolean): Promise<void> {
  const kept = page.waitForResponse(isPreferencesChange);
  await heading(page).click();
  await expect(heading(page)).toHaveAttribute(
    "aria-expanded",
    folded ? "false" : "true"
  );
  const answer = await kept;
  expect(answer.ok(), `keeping the fold: ${answer.status()}`).toBe(true);
  // The change this press sent, not one some other part of the admin sent.
  expect(answer.request().postDataJSON()).toEqual({
    contentFolds: { [FOLD_KEY]: folded },
  });
  const { item } = (await answer.json()) as {
    item: { contentFolds: string[] };
  };
  expect(item.contentFolds.includes(FOLD_KEY)).toBe(folded);
}

/**
 * Records every `aria-expanded` value the heading holds from the moment it is
 * first inserted, before the page's own scripts run: the value it is drawn
 * with, and each value an attribute change replaced. A heading drawn open and
 * folded a moment later leaves "true" here even when both happen between two
 * of the test's own reads.
 */
async function recordHeadingStates(page: Page): Promise<void> {
  await page.addInitScript(label => {
    const seen: string[] = [];
    (window as unknown as { __headingStates: string[] }).__headingStates = seen;
    // The panel's heading of that label: a fold's button, inside the Content
    // navigation, whose first span is the label it shows.
    const isHeading = (node: Node): node is HTMLButtonElement =>
      node instanceof HTMLButtonElement &&
      node.hasAttribute("aria-expanded") &&
      node.closest('nav[aria-label="Content"]') !== null &&
      node.querySelector("span")?.textContent === label;
    // An attribute change on the heading: the value replaced first, then the
    // value now held, so a flip and back within one batch still shows both.
    const recordChange = (record: MutationRecord): void => {
      if (!isHeading(record.target)) return;
      seen.push(record.oldValue ?? "none");
      seen.push(record.target.getAttribute("aria-expanded") ?? "none");
    };
    // A heading inserted, alone or inside what was added: the value drawn.
    const recordInserted = (added: Node): void => {
      if (!(added instanceof Element)) return;
      for (const button of [added, ...added.querySelectorAll("button")]) {
        if (isHeading(button)) {
          seen.push(button.getAttribute("aria-expanded") ?? "none");
        }
      }
    };
    new MutationObserver(records => {
      for (const record of records) {
        if (record.type === "attributes") recordChange(record);
        else record.addedNodes.forEach(recordInserted);
      }
    }).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-expanded"],
      attributeOldValue: true,
    });
  }, HEADING);
}

const headingStates = (page: Page): Promise<string[]> =>
  page.evaluate(() => [
    ...(window as unknown as { __headingStates: string[] }).__headingStates,
  ]);

test.afterEach(async ({ page }, info) => {
  // A run that stopped before unfolding leaves the heading as it was found.
  if (info.status === info.expectedStatus) return;
  await page.request.patch(PREFERENCES_PATH, {
    data: { contentFolds: { [FOLD_KEY]: false } },
  });
});

test("a heading folded in one browser is drawn folded from the first paint in another", async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");

  await page.setViewportSize(WIDE);
  await gotoAdmin(page, "/content");
  await waitForShellAnswers(page);
  // A person who never folded it finds it open.
  await expect(heading(page)).toHaveAttribute("aria-expanded", "true");
  await pressAndKeep(page, true);

  // The same person in a second browser, with only their session cookies:
  // nothing this browser kept on the device reaches it.
  const person = await fileAccount(baseURL, testInfo);
  const second = await browser.newContext({
    baseURL,
    viewport: WIDE,
    storageState: { cookies: person.cookies, origins: [] },
  });
  try {
    const fresh = await second.newPage();
    await recordHeadingStates(fresh);
    await gotoAdmin(fresh, "/content");

    // Read the moment the heading is first found: folded already.
    const drawn = heading(fresh);
    await drawn.waitFor({ state: "visible", timeout: 60_000 });
    expect(
      await drawn.getAttribute("aria-expanded"),
      "the heading's state when it is first found"
    ).toBe("false");

    await waitForShellAnswers(fresh);
    await expect(drawn).toHaveAttribute("aria-expanded", "false");
    await expect(
      contentList(fresh).getByRole("link", { name: "Homepage", exact: true })
    ).toBeHidden();

    // Everything the heading held since it was inserted: the recorder saw it
    // (the control), the first value was folded, and it was never open.
    const states = await headingStates(fresh);
    expect(states.length, "the recorder saw the heading").toBeGreaterThan(0);
    expect(states[0], `drawn as ${states.join(" -> ")}`).toBe("false");
    expect(states, `drawn as ${states.join(" -> ")}`).not.toContain("true");
  } finally {
    await second.close();
  }

  // Unfolded again, and kept, so the person is left as they were found.
  await pressAndKeep(page, false);
});
