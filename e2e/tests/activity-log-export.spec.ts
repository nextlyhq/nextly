/**
 * Exporting the Activity log in a browser: an owner downloads the view as
 * CSV and as JSON, the confirmation names as many rows as the file holds, the
 * export's own row is then the newest in the log, and a reader who isn't an
 * owner exports sign-ins without IP addresses or browsers.
 *
 * Every view is narrowed to this file's own account (`who=user:<id>`), so
 * rows other files write while this one runs never change what it exports.
 *
 * @module tests/activity-log-export.spec
 */
import { readFile } from "node:fs/promises";

import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { uniqueTag } from "./support/accounts";
import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { signInAsLimitedUser } from "./support/limited-user";
import { LOCK } from "./support/locks";
import { createEntry } from "./support/runtime-collection";
import { fileAccount, test } from "./support/test";

// The limited reader is made as a role and a user. Shares state with other
// specs; see support/locks.ts for what each lock guards.
test.describe.configure({ mode: "serial", lock: [LOCK.usersRoles] });

const API = "/admin/api";
const PAGE = "/settings/activity-log";

/** The id of the person `api` is signed in as. */
async function signedInId(api: APIRequestContext): Promise<string> {
  const session = await api.get(`${API}/auth/session`);
  expect(session.ok(), await session.text()).toBe(true);
  const { user } = (await session.json()) as { user?: { id?: string } };
  expect(user?.id).toBeTruthy();
  return String(user?.id);
}

let me: string | undefined;
let postTitle: string | undefined;

/** This file's account, with one post it made, so its view has rows. */
async function account(api: APIRequestContext): Promise<string> {
  if (me) return me;
  const tag = uniqueTag();
  postTitle = `Export post ${tag}`;
  await createEntry(api, "posts", {
    title: postTitle,
    slug: `export-post-${tag}`,
    excerpt: "Words never exported.",
  });
  me = await signedInId(api);
  return me;
}

/** Exports the page's view in `format`, returning the saved file's text and the confirmation. */
async function exportView(
  page: Page,
  format: "CSV" | "JSON"
): Promise<{ text: string; name: string; confirmed: string }> {
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Export this view" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("radio", { name: format }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: `Export ${format}` }).click(),
  ]);
  const path = await download.path();
  const text = await readFile(path, "utf8");
  const toast = page.getByText(/^Exported [\d,]+ rows? as /);
  await expect(toast).toBeVisible();
  await expect(dialog).toBeHidden();
  // Back on Export once the dialog has closed.
  await expect(
    page.getByRole("button", { name: "Export", exact: true })
  ).toBeFocused();
  return {
    text,
    name: download.suggestedFilename(),
    confirmed: (await toast.textContent()) ?? "",
  };
}

/** The rows a CSV file holds: its records, less the header, outside quotes. */
function csvRows(text: string): string[][] {
  const records: string[][] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      cells.push(cell);
      cell = "";
    } else if (char === "\n") {
      cells.push(cell.replace(/\r$/, ""));
      records.push(cells);
      cells = [];
      cell = "";
    } else cell += char;
  }
  return records;
}

/** The number a confirmation names: "Exported 1,204 rows as CSV" → 1204. */
const countIn = (confirmed: string) =>
  Number(/Exported ([\d,]+)/.exec(confirmed)?.[1].replaceAll(",", ""));

test("an owner exports the view as CSV, and the export is the newest row", async ({
  page,
}) => {
  const who = await account(page.request);
  await gotoAdmin(page, `${PAGE}?who=user:${who}`);
  await expect(
    page.getByRole("button", { name: /^Details: / }).first()
  ).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await expectNoAxeViolations(page, { include: "[role=dialog]" });
  await page.keyboard.press("Escape");

  const { text, name, confirmed } = await exportView(page, "CSV");
  expect(name).toMatch(/^activity-log-\d{4}-\d{2}-\d{2}\.csv$/);
  // A byte-order mark, so a spreadsheet opens names as written.
  expect(text.startsWith("\uFEFF")).toBe(true);
  const [header, ...rows] = csvRows(text.slice(1));
  expect(header.slice(0, 3)).toEqual(["When", "Type", "What"]);
  // An owner's file has the owners' columns.
  expect(header.slice(-2)).toEqual(["IP address", "Browser"]);
  expect(rows.length).toBe(countIn(confirmed));
  expect(rows.some(cells => cells.includes(postTitle ?? ""))).toBe(true);
  expect(text).not.toContain("Words never exported.");
  expect(confirmed).toContain(" as CSV");

  // The export is recorded: once the list is read again, its row is first.
  await expect(
    page.getByRole("button", { name: /^Details: / }).first()
  ).toHaveAccessibleName(/exported the activity log as CSV/);
});

test("an owner exports the view as nextly-activity/1 JSON", async ({
  page,
}) => {
  const who = await account(page.request);
  await gotoAdmin(page, `${PAGE}?who=user:${who}`);
  await expect(
    page.getByRole("button", { name: /^Details: / }).first()
  ).toBeVisible({ timeout: 30_000 });
  const { text, name, confirmed } = await exportView(page, "JSON");
  expect(name).toMatch(/\.json$/);
  expect(text.startsWith('{"format":"nextly-activity/1"')).toBe(true);
  const file = JSON.parse(text) as {
    owner: boolean;
    rows: { id: string; kind: { id: string } }[];
    complete: boolean;
    filters: { who?: { kind: string; id: string } };
  };
  expect(file.complete).toBe(true);
  expect(file.owner).toBe(true);
  expect(file.filters.who).toEqual({ kind: "user", id: who });
  expect(file.rows.length).toBe(countIn(confirmed));
  // The CSV export before it is in the view now, and so in the file.
  expect(file.rows[0].kind.id).toBe("activity-log-exported");
  await expect(
    page.getByRole("button", { name: /^Details: / }).first()
  ).toHaveAccessibleName(/exported the activity log as JSON/);
});

test("a reader who isn't an owner exports sign-ins without IP addresses or browsers", async ({
  browser,
  playwright,
}, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const admin = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  const who = await account(admin);
  const reader = await signInAsLimitedUser(browser, admin, baseURL, [
    "read-activity-log",
    "read-users",
  ]).finally(() => admin.dispose());
  try {
    const page = await reader.context.newPage();
    await gotoAdmin(page, `${PAGE}?who=user:${who}&type=security`);
    await expect(
      page.getByRole("button", { name: /^Details: .*signed in/ }).first()
    ).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText(
      "It has no IP addresses or browsers. Only owners’ exports include them."
    );
    await page.keyboard.press("Escape");
    const { text, confirmed } = await exportView(page, "CSV");
    const [header, ...rows] = csvRows(text.slice(1));
    expect(header).not.toContain("IP address");
    expect(header).not.toContain("Browser");
    expect(rows.length).toBe(countIn(confirmed));
    expect(rows.length).toBeGreaterThan(0);
  } finally {
    await reader.context.close();
  }
});
