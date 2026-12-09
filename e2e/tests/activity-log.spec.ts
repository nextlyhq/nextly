/**
 * Settings › Activity log in a browser: an owner's changes listed newest
 * first with their Types, the Type filter kept in the address across a
 * reload, a sign-in's IP address and browser in its details, an entry's row
 * opening its History, and the page as a reader who may see it and one who
 * may not.
 *
 * Every view is narrowed to this file's own account (`who=user:<id>`), so
 * rows other files write while this one runs never push its rows away.
 *
 * @module tests/activity-log.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { uniqueTag } from "./support/accounts";
import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { signInAsLimitedUser } from "./support/limited-user";
import { LOCK } from "./support/locks";
import { createEntry, expectOk } from "./support/runtime-collection";
import { fileAccount, includingHidden, test } from "./support/test";

// The limited readers are made as roles and users. Shares state with other
// specs; see support/locks.ts for what each lock guards.
test.describe.configure({ mode: "serial", lock: [LOCK.usersRoles] });

const API = "/admin/api";
const PAGE = "/settings/activity-log";

/** What the file's account did, made once for the whole file. */
interface Made {
  me: string;
  postId: string;
  postTitle: string;
  keyName: string;
}

let made: Made | undefined;

/** The id of the person `api` is signed in as. */
async function signedInId(api: APIRequestContext): Promise<string> {
  const session = await api.get(`${API}/auth/session`);
  expect(session.ok(), await session.text()).toBe(true);
  const { user } = (await session.json()) as { user?: { id?: string } };
  expect(user?.id).toBeTruthy();
  return String(user?.id);
}

/**
 * Save a post, then make an API key and revoke it, as this file's account.
 * Its sign-in, when the file's account was made, is already in the log.
 */
async function makeChanges(api: APIRequestContext): Promise<Made> {
  const tag = uniqueTag();
  const postTitle = `Activity log post ${tag}`;
  const postId = await createEntry(api, "posts", {
    title: postTitle,
    slug: `activity-log-post-${tag}`,
    excerpt: "First words.",
  });
  await expectOk(
    await api.patch(`${API}/collections/posts/entries/${postId}`, {
      data: {
        excerpt: "Second words, never shown in the log.",
        _overwrite: true,
      },
    }),
    "saving the post"
  );
  const keyName = `Activity log key ${tag}`;
  const key = await api.post(`${API}/api-keys`, {
    data: { name: keyName, tokenType: "read-only", expiresIn: "30d" },
  });
  expect(key.status(), await key.text()).toBe(201);
  const keyId = ((await key.json()) as { item: { doc: { id: string } } }).item
    .doc.id;
  await expectOk(
    await api.delete(`${API}/api-keys/${keyId}`),
    "revoking the key"
  );
  return { me: await signedInId(api), postId, postTitle, keyName };
}

async function changes(page: Page): Promise<Made> {
  made ??= await makeChanges(page.request);
  return made;
}

/** The rows' sentences, top to bottom, from their details buttons' names. */
async function sentences(page: Page): Promise<string[]> {
  return page
    .getByRole("button", { name: /^Details: / })
    .evaluateAll(buttons =>
      buttons.map(button => button.getAttribute("aria-label") ?? "")
    );
}

/** The list's row whose sentence matches `text`. */
function row(page: Page, text: RegExp) {
  return page.locator("main li").filter({
    has: page.getByRole("button", { name: text }),
  });
}

test("lists the owner's changes newest first, each with its Type", async ({
  page,
}) => {
  const { me, postTitle, keyName } = await changes(page);
  await gotoAdmin(page, `${PAGE}?who=user:${me}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Activity log" })
  ).toBeVisible();
  const revoked = new RegExp(`revoked the API key ${keyName}`);
  const created = new RegExp(`made the API key ${keyName}`);
  const saved = new RegExp(`saved “${postTitle}”`);
  const signedIn = /signed in/;
  await expect(page.getByRole("button", { name: revoked })).toBeVisible({
    timeout: 30_000,
  });
  const order = await sentences(page);
  const at = (pattern: RegExp) => order.findIndex(each => pattern.test(each));
  for (const pattern of [revoked, created, saved, signedIn]) {
    expect(at(pattern), String(pattern)).toBeGreaterThanOrEqual(0);
  }
  // Newest first: each row's instant is no later than the one above it.
  // Changes made within one second share an instant, and their order is
  // the read's own tie-break, so the rows are compared by time, not name.
  const instants = await page
    .locator("main li")
    .evaluateAll(rows =>
      rows.map(each => each.querySelector("time")?.getAttribute("datetime"))
    );
  const times = instants.flatMap(each => (each ? [Date.parse(each)] : []));
  expect(times.length).toBe(order.length);
  expect([...times].sort((x, y) => y - x)).toEqual(times);
  // The sign-in that made this file's account came no later than its
  // changes. Compared by time, not by place: rows written in one second hold
  // the same instant on SQLite and MySQL, which keep whole seconds, and the
  // read orders a tie by record (the security record first) and then by id,
  // never by when each was written.
  expect(times[at(signedIn)]).toBeLessThanOrEqual(times[at(saved)]);
  await expect(row(page, saved)).toContainText("Content");
  await expect(row(page, created)).toContainText("People and access");
  await expect(row(page, signedIn).first()).toContainText(
    "Sign-ins and security"
  );
  // What the post said is never in the log: only that it changed.
  await expect(includingHidden(page).getByText("Second words")).toHaveCount(0);
  await expectNoAxeViolations(page);
});

test("Type keeps sign-ins alone, in the address across a reload, with an owner's IP address", async ({
  page,
}) => {
  const { me } = await changes(page);
  await gotoAdmin(page, `${PAGE}?who=user:${me}`);
  await page.getByRole("combobox", { name: "Type" }).click();
  await page.getByRole("option", { name: "Sign-ins and security" }).click();
  await expect(page).toHaveURL(/[?&]type=security/);
  await expect(
    page.getByRole("button", { name: /^Details: / }).first()
  ).toBeVisible();
  // Every row shown is a sign-in or security row, the file's own sign-in
  // among them, and nothing of another Type.
  const rows = page.locator("main li");
  await expect(rows.first()).toBeVisible();
  for (const each of await rows.all()) {
    await expect(each).toContainText("Sign-ins and security");
  }
  expect((await sentences(page)).some(each => /signed in/.test(each))).toBe(
    true
  );

  await page.reload();
  await expect(page.getByRole("combobox", { name: "Type" })).toHaveText(
    /Sign-ins and security/,
    { timeout: 30_000 }
  );
  await page
    .getByRole("button", { name: /^Details: .*signed in/ })
    .first()
    .click();
  const panel = page.getByRole("dialog");
  const details = panel.getByRole("region", { name: "Sign-in details" });
  await expect(details).toContainText("IP address");
  await expect(details).toContainText("Browser");
  await expectNoAxeViolations(page, { include: "[role=dialog]" });
});

test("an entry's row names the fields it changed and opens its History", async ({
  page,
}) => {
  const { postId } = await changes(page);
  await gotoAdmin(page, `${PAGE}?target=entry:posts:${postId}`);
  await page
    .getByRole("button", { name: /^Details: .*saved/ })
    .first()
    .click();
  const panel = page.getByRole("dialog");
  const fields = panel.getByRole("region", { name: "Changed fields" });
  await expect(fields).toContainText("excerpt", { ignoreCase: true });
  await expect(fields).not.toContainText("Second words");
  await panel.getByRole("link", { name: "Open its History" }).click();
  await expect(page).toHaveURL(
    new RegExp(`/admin/collections/posts/${postId}\\?.*history=1`)
  );
});

test("a reader given View activity log finds it in Settings, without owners' details", async ({
  browser,
  playwright,
}, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const admin = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  const { me, keyName, postTitle } = made ?? (await makeChanges(admin));
  const reader = await signInAsLimitedUser(browser, admin, baseURL, [
    "read-activity-log",
    "read-posts",
  ]).finally(() => admin.dispose());
  try {
    const page = await reader.context.newPage();
    await gotoAdmin(page, PAGE);
    await expect(page.locator(`a[href="/admin${PAGE}"]`).first()).toBeVisible();
    await gotoAdmin(page, `${PAGE}?who=user:${me}`);
    await expect(
      page.getByRole("button", { name: new RegExp(`saved “${postTitle}”`) })
    ).toBeVisible({ timeout: 30_000 });
    // Keys and sign-ins are another reader's to see.
    await expect(includingHidden(page).getByText(keyName)).toHaveCount(0);
    const answer = await page.request.get(`${API}/activity-log?who=user:${me}`);
    const { items } = (await answer.json()) as {
      items: Array<Record<string, unknown>>;
    };
    expect(items.length).toBeGreaterThan(0);
    expect(items.some(each => "ipAddress" in each)).toBe(false);
  } finally {
    await reader.context.close();
  }
});

test("a reader without it has no Activity log in Settings, and its address refuses them", async ({
  browser,
  playwright,
}, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const admin = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  const reader = await signInAsLimitedUser(browser, admin, baseURL, [
    "read-posts",
  ]).finally(() => admin.dispose());
  try {
    const page = await reader.context.newPage();
    await gotoAdmin(page, PAGE);
    await expect(
      page.getByRole("heading", { name: "You don't have access to this page" })
    ).toBeVisible();
    await expect(page.locator(`a[href="/admin${PAGE}"]`)).toHaveCount(0);
  } finally {
    await reader.context.close();
  }
});
