/**
 * The ways into Settings › Activity log from elsewhere in the admin, each
 * opening the page already filtered: the dashboard's Team activity card,
 * a person's profile, an API key's row and an entry's History. Each test
 * follows the shortcut and checks the filters the page opens with, as its
 * controls show them; a reader without "View activity log" keeps the card's
 * rows with no way into the log.
 *
 * @module tests/activity-log-shortcuts.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { uniqueTag } from "./support/accounts";
import { gotoAdmin } from "./support/admin";
import { signInAsLimitedUser } from "./support/limited-user";
import { LOCK } from "./support/locks";
import { createEntry, expectOk } from "./support/runtime-collection";
import { fileAccount, test } from "./support/test";

// A limited reader is made as a role and a user. Shares state with other
// specs; see support/locks.ts for what each lock guards.
test.describe.configure({ mode: "serial", lock: [LOCK.usersRoles] });

const API = "/admin/api";
const LOG = "/admin/settings/activity-log";

/** What the file's account made, once for the whole file. */
interface Made {
  me: string;
  myName: string;
  postId: string;
  postTitle: string;
  keyId: string;
  keyName: string;
}

let made: Made | undefined;

/** Who `api` is signed in as. */
async function signedIn(
  api: APIRequestContext
): Promise<{ id: string; name: string }> {
  const session = await api.get(`${API}/auth/session`);
  expect(session.ok(), await session.text()).toBe(true);
  const { user } = (await session.json()) as {
    user?: { id?: string; name?: string | null; email?: string };
  };
  expect(user?.id).toBeTruthy();
  return { id: String(user?.id), name: user?.name || String(user?.email) };
}

/** A post saved twice, and an API key left active, as this file's account. */
async function makeThings(api: APIRequestContext): Promise<Made> {
  const tag = uniqueTag();
  const postTitle = `Shortcut post ${tag}`;
  const postId = await createEntry(api, "posts", {
    title: postTitle,
    slug: `shortcut-post-${tag}`,
    excerpt: "First words.",
  });
  await expectOk(
    await api.patch(`${API}/collections/posts/entries/${postId}`, {
      data: { excerpt: "Second words.", _overwrite: true },
    }),
    "saving the post"
  );
  const keyName = `Shortcut key ${tag}`;
  const key = await api.post(`${API}/api-keys`, {
    data: { name: keyName, tokenType: "read-only", expiresIn: "30d" },
  });
  expect(key.status(), await key.text()).toBe(201);
  const keyId = ((await key.json()) as { item: { doc: { id: string } } }).item
    .doc.id;
  const { id: me, name: myName } = await signedIn(api);
  return { me, myName, postId, postTitle, keyId, keyName };
}

async function things(page: Page): Promise<Made> {
  made ??= await makeThings(page.request);
  return made;
}

/** The page the shortcut opened, its heading drawn. */
async function expectTheLog(page: Page, query: RegExp): Promise<void> {
  await expect(page).toHaveURL(query);
  await expect(
    page.getByRole("heading", { level: 1, name: "Activity log" })
  ).toBeVisible();
}

/** What a filter's select shows chosen. */
function chosen(page: Page, label: string) {
  return page.getByRole("combobox", { name: label, exact: true });
}

test("the dashboard's View all opens content and settings changes by people and their agents", async ({
  page,
}) => {
  const { postTitle } = await things(page);
  await gotoAdmin(page, "/");
  // The card has rows to show: the post just saved among them.
  await expect(page.getByText(postTitle).first()).toBeVisible({
    timeout: 30_000,
  });
  await page
    .locator(`a[href^="${LOG}?"]`)
    .filter({ hasText: "View all" })
    .click();
  await expectTheLog(page, /type=content%2Csettings&source=people%2Cagents/);
  await expect(chosen(page, "Type")).toHaveText("Content and Settings");
  await expect(chosen(page, "Source")).toHaveText("People and agents");
});

test("a person's profile opens what they did, in Who", async ({ page }) => {
  const { me, myName } = await things(page);
  await gotoAdmin(page, `/users/edit/${me}`);
  await page.getByRole("link", { name: "View activity" }).click();
  await expectTheLog(page, new RegExp(`who=user%3A${me}`));
  await expect(chosen(page, "Who")).toContainText(myName);
});

test("an API key's row opens what the key did, in Who", async ({ page }) => {
  const { keyId, keyName } = await things(page);
  await gotoAdmin(page, "/settings/api-keys");
  await page
    .getByRole("table")
    .getByRole("button", { name: `Actions for ${keyName}` })
    .click();
  await page.getByRole("menuitem", { name: `Activity of ${keyName}` }).click();
  await expectTheLog(page, new RegExp(`who=key%3A${keyId}`));
  await expect(chosen(page, "Who")).toContainText(keyName);
});

test("an entry's History opens every row about that entry", async ({
  page,
}) => {
  const { postId, postTitle } = await things(page);
  await gotoAdmin(page, `/collections/posts/${postId}?history=1`);
  await page
    .getByRole("link", { name: "See this entry in the Activity log" })
    .click();
  await expectTheLog(page, new RegExp(`target=entry%3Aposts%3A${postId}`));
  await expect(
    page.getByRole("button", { name: new RegExp(`saved “${postTitle}”`) })
  ).toBeVisible({ timeout: 30_000 });
});

test("a reader without View activity log keeps the card's rows, with no View all", async ({
  browser,
  playwright,
}, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const admin = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  const { postTitle } = made ?? (await makeThings(admin));
  const reader = await signInAsLimitedUser(browser, admin, baseURL, [
    "read-posts",
  ]).finally(() => admin.dispose());
  try {
    const page = await reader.context.newPage();
    await gotoAdmin(page, "/");
    await expect(page.getByText(postTitle).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.locator(`a[href^="${LOG}"]`)).toHaveCount(0);
  } finally {
    await reader.context.close();
  }
});
