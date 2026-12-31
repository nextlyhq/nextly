/**
 * The approval page in a real browser: a request opened by the person it was
 * made for, by someone else, and by a visitor who isn't signed in.
 *
 * - Its person reads it as drawn: the site with its LIVE mark, who asks and
 *   what, the detail, who it is for and when it was asked, that it can't be
 *   undone, its full list one tap away, and "Don't allow" before "Approve",
 *   neither focused. Saying no ends it: the page says nothing was changed and
 *   moves focus there, and the site records it decided in a browser.
 * - Someone else, an owner included, reads that it isn't for them and nothing
 *   of it, and their decision is not found.
 * - A visitor who isn't signed in is asked to sign in, and once signed in as
 *   its person reads the request. Only on the production server: the dev
 *   server signs every visitor in as its seeded user, so it never draws the
 *   sign-in form (`README.md`).
 * - axe holds the waiting request to WCAG 2.2 AA, in light and dark.
 *
 * The requests are written to the suite's own database, as
 * `jobs-retry-and-cancel.spec.ts` writes its jobs: no operation the site
 * serves yet waits for this page, so nothing a request can make leaves one
 * waiting. Each is this run's own, for a person this file makes, and is taken
 * down after the file. Approving is left to the integration suite, where the
 * held run is a real plan: a written request holds no plan the site could
 * check, so an approval here could only end as out of date.
 *
 * @module tests/approval-page.spec
 */
import { randomUUID } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect, type Browser, type Page } from "@playwright/test";

import {
  createSignedInUser,
  OWN_PASSWORD,
  superAdminRoleId,
  uniqueTag,
  type SignedInUser,
} from "./support/accounts";
import { ADMIN, gotoAdmin, type Theme } from "./support/admin";
import { emptyScanReason, scanAxe } from "./support/axe-scan.mjs";
import { test } from "./support/test";

/** The suite's own database, never the one `pnpm dev:app` uses. */
const E2E_DB = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../apps/playground/data/e2e.db"
);

/** Whether the suite runs against a production server, which draws sign-in. */
const PRODUCTION = process.env.E2E_SERVER === "production";

const MINUTE = 60_000;

/** The person a request is for, and the one it isn't, by name. */
const PERSON = "Sara Malik";
const SOMEONE_ELSE = "Omar Khan";

/** What the requests ask, as the agreed picture of the page draws it. */
const AGENT = "Claude Code";
const HEADING = `${AGENT} wants to permanently delete 40 form submissions`;
const DETAIL = "From ‘Contact’, older than 2025-01-01";
const MACHINE = "Sara’s MacBook Pro";
const STEPS = [
  "Find the submissions of the Contact form sent before 2025-01-01",
  "Delete those 40 submissions for good",
  "Record the deletion in the Activity log",
];

/** Every request this file wrote, so it is taken down after the file. */
const written: string[] = [];

/** Opens the suite's database, waiting on the server's lock. */
function openDatabase(): DatabaseSync {
  const db = new DatabaseSync(E2E_DB);
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

/**
 * Writes a request waiting for `personId`, as the site leaves one an agent's
 * run on the live site was held for: asked two minutes ago, ending in the
 * rest of its hour. Its credential is this run's own and names no sign-in,
 * which only an approval reads. Answers its id.
 */
function writeWaitingRequest(personId: string): string {
  const id = randomUUID();
  const now = Date.now();
  const unit = { one: "form submission", other: "form submissions" };
  const summary = {
    action: "Permanently delete",
    count: 40,
    unit,
    detail: DETAIL,
  };
  const items = [
    {
      operation: "forms.submissions.purge",
      command: ["forms", "submissions", "purge"],
      input: { form: "contact", before: "2025-01-01" },
      planId: `e2e-plan-${id}`,
      fingerprint: `e2e-fingerprint-${id}`,
      level: "critical",
      cannotBeUndone: true,
      group: "cannot-be-undone",
      steps: STEPS,
      summary,
    },
  ];
  const db = openDatabase();
  try {
    // Times in milliseconds and JSON as text, as SQLite keeps this table.
    const { changes } = db
      .prepare(
        `INSERT INTO nextly_approval_requests (id, state, person_id, caller_kind,
          credential_id, credential_family_id, agent_name, door, machine, environment,
          items, summary, created_at, ends_at, updated_at)
         VALUES (?, 'waiting', ?, 'agent-pass', ?, ?, ?, 'site', ?, 'production', ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        personId,
        `e2e-pass-${id}`,
        `e2e-pass-${id}`,
        AGENT,
        MACHINE,
        JSON.stringify(items),
        JSON.stringify({
          title: "Permanently delete 40 form submissions",
          detail: DETAIL,
          counts: [{ action: "Permanently delete", count: 40, unit }],
          cannotBeUndone: true,
        }),
        now - 2 * MINUTE,
        now + 58 * MINUTE,
        now - 2 * MINUTE
      );
    expect(changes, `request ${id} was not written`).toBe(1);
    written.push(id);
  } finally {
    db.close();
  }
  return id;
}

test.afterAll(() => {
  if (written.length === 0) return;
  const db = openDatabase();
  try {
    const remove = db.prepare(
      "DELETE FROM nextly_approval_requests WHERE id = ?"
    );
    for (const id of written) remove.run(id);
  } finally {
    db.close();
  }
});

/**
 * A super-admin named `name`, made by the file's own account (`page`'s). An
 * owner, so the page refusing them a request that isn't theirs is about whose
 * it is, not what they may do.
 */
async function personNamed(
  page: Page,
  baseURL: string,
  name: string
): Promise<SignedInUser> {
  return createSignedInUser(page.request, baseURL, {
    email: `approval-${uniqueTag()}@nextly.local`,
    name,
    roleIds: [await superAdminRoleId(page.request)],
  });
}

/** A page of its own, signed in as `user`, or signed out with none. */
async function pageAs(
  browser: Browser,
  baseURL: string,
  user: SignedInUser | null
): Promise<Page> {
  // A context from `browser` inherits none of the test's options: an empty
  // jar is said outright, as is the address.
  const context = await browser.newContext({
    baseURL,
    storageState: user?.storageState ?? { cookies: [], origins: [] },
  });
  return context.newPage();
}

/** The suite's address, which every config sets. */
function baseURLOf(url: string | undefined): string {
  if (url === undefined) throw new Error("[e2e] No baseURL configured.");
  return url;
}

/** The approval page of request `id`, under the admin. */
function pagePath(id: string): string {
  return `/approvals/${id}`;
}

/** The request as `page`'s person reads it from the page's own route. */
async function readOver(
  page: Page,
  id: string
): Promise<Record<string, unknown>> {
  const read = await page.request.get(`${ADMIN}/api/approvals/${id}`);
  expect(read.ok(), await read.text()).toBe(true);
  return (await read.json()) as Record<string, unknown>;
}

test("its person reads the request as drawn, and saying no ends it with nothing changed", async ({
  page,
  browser,
}, testInfo) => {
  const baseURL = baseURLOf(testInfo.project.use.baseURL);
  const person = await personNamed(page, baseURL, PERSON);
  const id = writeWaitingRequest(person.userId);
  const own = await pageAs(browser, baseURL, person);
  try {
    await gotoAdmin(own, pagePath(id));

    const heading = own.getByRole("heading", { level: 1 });
    await expect(heading).toHaveText(HEADING);
    // The site it would run on, marked live, with its own host: the mark and
    // the host are one line, so the host's line is read for the mark.
    const host = own.getByText(new URL(baseURL).host, { exact: true });
    await expect(host).toBeVisible();
    await expect(host.locator("..")).toContainText(/^LIVE/);
    await expect(own.getByText(DETAIL)).toBeVisible();
    await expect(own.getByText(/^For Sara Malik · requested \d/)).toBeVisible();
    await expect(own.getByText("This can’t be undone")).toBeVisible();
    await expect(own.getByText(`Asked from ${MACHINE} · ends`)).toBeVisible();
    await expect(
      own.getByRole("img", { name: `Signed in as ${PERSON}` })
    ).toBeVisible();

    // The full list, one tap away.
    await expect(own.getByText(STEPS[1])).toHaveCount(0);
    await own.getByRole("button", { name: "Show all 3" }).click();
    const list = own.getByRole("region", { name: "All 3" });
    for (const step of STEPS) await expect(list.getByText(step)).toBeVisible();

    // "Don't allow" first, by reading order and by Tab; neither focused.
    const refuse = own.getByRole("button", { name: "Don’t allow" });
    const approve = own.getByRole("button", { name: "Approve" });
    await expect(refuse).not.toBeFocused();
    await expect(approve).not.toBeFocused();
    const refuseFirst = await refuse.evaluate(
      (node, other) =>
        other !== null &&
        (node.compareDocumentPosition(other) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0,
      await approve.elementHandle()
    );
    expect(refuseFirst, "Don't allow comes before Approve").toBe(true);
    await refuse.focus();
    await own.keyboard.press("Tab");
    await expect(approve).toBeFocused();

    await refuse.click();
    const result = own.getByRole("status").filter({ hasText: "Not allowed" });
    await expect(result).toContainText(
      `Nothing was changed. ${AGENT} has been told.`
    );
    await expect(result).toBeFocused();
    await expect(refuse).toHaveCount(0);
    await expect(approve).toHaveCount(0);

    // Recorded as refused, decided in a browser.
    const stored = await readOver(own, id);
    expect(stored.state).toBe("refused");
    expect(stored.decidedVia).toBe("browser");
    expect(typeof stored.decidedAt).toBe("string");
  } finally {
    await own.context().close();
  }
});

test("someone else reads that it isn't for them and nothing of it, and can't decide it", async ({
  page,
  browser,
}, testInfo) => {
  const baseURL = baseURLOf(testInfo.project.use.baseURL);
  const person = await personNamed(page, baseURL, PERSON);
  const other = await personNamed(page, baseURL, SOMEONE_ELSE);
  const id = writeWaitingRequest(person.userId);
  const theirs = await pageAs(browser, baseURL, other);
  try {
    await gotoAdmin(theirs, pagePath(id));
    await expect(theirs.getByRole("heading", { level: 1 })).toHaveText(
      "This request isn’t for you"
    );
    await expect(
      theirs.getByText(`You’re signed in as ${SOMEONE_ELSE}.`, { exact: false })
    ).toBeVisible();
    // Nothing of the request: not who asks, what, for whom, or from where.
    const shown = (await theirs.locator("main").innerText()).toLowerCase();
    for (const part of [
      AGENT,
      "form submissions",
      "contact",
      PERSON,
      MACHINE,
    ]) {
      expect(shown, `the page shows "${part}"`).not.toContain(
        part.toLowerCase()
      );
    }
    await expect(theirs.getByRole("button", { name: "Approve" })).toHaveCount(
      0
    );

    // The route says the same: who is signed in, and nothing else.
    expect(await readOver(theirs, id)).toEqual({
      view: "not-you",
      signedInAs: SOMEONE_ELSE,
    });
    // Their decision is not found, from the site's own origin, and the
    // request still waits for its person.
    const decided = await theirs.request.post(
      `${ADMIN}/api/approvals/${id}/decision`,
      { headers: { Origin: baseURL }, data: { approve: true } }
    );
    expect(decided.status(), await decided.text()).toBe(404);
  } finally {
    await theirs.context().close();
  }
  const own = await pageAs(browser, baseURL, person);
  try {
    expect((await readOver(own, id)).state).toBe("waiting");
  } finally {
    await own.context().close();
  }
});

test("a visitor who isn't signed in is asked to sign in, then reads the request as its person", async ({
  page,
  browser,
}, testInfo) => {
  test.skip(
    !PRODUCTION,
    "The dev server signs every visitor in as its seeded user, so it never draws sign-in."
  );
  const baseURL = baseURLOf(testInfo.project.use.baseURL);
  const person = await personNamed(page, baseURL, PERSON);
  const id = writeWaitingRequest(person.userId);
  const visitor = await pageAs(browser, baseURL, null);
  try {
    await gotoAdmin(visitor, pagePath(id));
    // Asked to sign in, with nothing of the request shown first.
    const email = visitor.getByRole("textbox", { name: /email/i });
    await expect(email).toBeVisible();
    await expect(visitor.getByText(HEADING)).toHaveCount(0);
    await email.fill(person.email);
    // By role, since a label match also finds the "Show password" toggle.
    await visitor
      .getByRole("textbox", { name: /password/i })
      .fill(OWN_PASSWORD);
    await visitor.getByRole("button", { name: /sign in|log in/i }).click();

    await expect(visitor.getByRole("heading", { level: 1 })).toHaveText(
      HEADING,
      { timeout: 30_000 }
    );
    await expect(visitor).toHaveURL(new RegExp(`${ADMIN}${pagePath(id)}$`));
    await expect(
      visitor.getByRole("button", { name: "Don’t allow" })
    ).toBeVisible();
  } finally {
    await visitor.context().close();
  }
});

for (const theme of ["light", "dark"] as Theme[]) {
  test(`a waiting request passes axe (${theme})`, async ({
    page,
    browser,
  }, testInfo) => {
    const baseURL = baseURLOf(testInfo.project.use.baseURL);
    const person = await personNamed(page, baseURL, PERSON);
    const id = writeWaitingRequest(person.userId);
    const own = await pageAs(browser, baseURL, person);
    try {
      await gotoAdmin(own, pagePath(id), theme);
      await expect(own.getByRole("heading", { level: 1 })).toHaveText(HEADING);
      // Its list open too, so its rows are measured as well.
      await own.getByRole("button", { name: "Show all 3" }).click();
      await expect(own.getByRole("region", { name: "All 3" })).toBeVisible();
      const { results, findings } = await scanAxe(own);
      expect(emptyScanReason(results)).toBeNull();
      expect(
        findings,
        `axe reported ${findings.length} violation(s):\n${JSON.stringify(findings, null, 2)}`
      ).toEqual([]);
    } finally {
      await own.context().close();
    }
  });
}
