/**
 * An endpoint that keeps failing, in a real browser: the Webhooks list and
 * its page show it failing with the date it will be disabled, then disabled
 * by the site with what it missed, distinct from one a person disabled; Enable
 * on its page opens the offer to resend the missed events, and resending puts
 * them in its delivery log, while declining sends nothing.
 *
 * Why the database is written at all: the site disables an endpoint only
 * after a whole day of failed deliveries, and marks it failing after twelve
 * hours, so no spec can wait for either. The endpoint is made through the
 * API, then its row is left as the failure run would leave it, and read back
 * through the API before anything is asserted, so a change to the stored
 * record fails here, loudly, rather than seeding something the screens then
 * misread. The events it missed are real: entries recorded while it is
 * disabled, fanned out by a drain pass.
 *
 * Its events are its own. A production run has two spec files at once on one
 * database, and others write posts and pages all the time, so an endpoint
 * subscribed to every event would count theirs as missed too. The endpoint
 * takes only entries created in `webhook-probes`, an e2e-only collection
 * this spec alone writes: its subscription names the one type, and its
 * filter, which the API doesn't set, is written with the rest of its row.
 *
 * Its address is rewritten to the loopback in the same write, which the
 * delivery engine refuses to send to, so no delivery leaves the machine. The
 * endpoint is made disabled, so nothing is sent to the address it was made
 * with before the write.
 *
 * Writes go ONLY to the suite's own throwaway database, `e2e.db`, which the
 * suite empties before every run (see `playwright.config.ts`).
 */
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

const API = "/admin/api";

/** The suite's own database, never the one `pnpm dev:app` uses. */
const E2E_DB = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../apps/playground/data/e2e.db"
);

const HOUR_S = 60 * 60;

/** The error a delivery to an endpoint that is off ends with. */
const ENDPOINT_OFF_ERROR = "webhook disabled";

/** The collection only this spec writes, and the one type it records. */
const PROBES = "webhook-probes";
const SUBSCRIPTION = ["entry.created"];
const FILTER = JSON.stringify({ version: 1, collections: [PROBES] });

interface Endpoint {
  id: string;
  enabled: boolean;
  failing: { since: string; switchOffAt: string } | null;
  switchedOff: {
    at: string;
    reason: string;
    missedEvents: number;
    until: string | null;
  } | null;
}

interface Delivery {
  status: string;
  lastError: string | null;
  resource: { id: string | null };
}

async function ok<T>(
  response: Awaited<ReturnType<Page["request"]["post"]>>
): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as T;
}

/** An endpoint subscribed to created entries, made disabled. */
async function makeEndpoint(page: Page, name: string): Promise<string> {
  const { item } = await ok<{ item: { doc: { id: string } } }>(
    await page.request.post(`${API}/webhooks`, {
      data: {
        name,
        // A public literal address passes the create-time check without a
        // lookup; it is replaced by the loopback before anything is sent.
        url: "https://93.184.215.14/nextly-e2e",
        eventTypes: SUBSCRIPTION,
        enabled: false,
      },
    })
  );
  return item.doc.id;
}

async function readEndpoint(page: Page, id: string): Promise<Endpoint> {
  return ok<Endpoint>(await page.request.get(`${API}/webhooks/${id}`));
}

/**
 * Leave the endpoint as the failure run would: failing for 13 hours, or
 * disabled by the site an hour ago, limited to this spec's own collection.
 * Each write must change exactly one row.
 */
function leaveAsTheFailureRunWould(
  id: string,
  state: "failing" | "disabled"
): void {
  const now = Math.floor(Date.now() / 1000);
  // The dev server holds the same file and may be writing: wait for its lock.
  const db = new DatabaseSync(E2E_DB);
  db.exec("PRAGMA busy_timeout = 5000");
  try {
    const { changes } =
      state === "failing"
        ? db
            .prepare(
              `UPDATE nextly_webhooks SET url = ?, filter = ?, enabled = 1,
                 failure_count = 5, failing_since = ? WHERE id = ?`
            )
            .run("https://127.0.0.1/nextly-e2e", FILTER, now - 13 * HOUR_S, id)
        : db
            .prepare(
              `UPDATE nextly_webhooks SET url = ?, filter = ?, enabled = 0,
                 failure_count = 9, failing_since = ?, switched_off_at = ?,
                 switched_off_reason = ?, switched_off_until = NULL
               WHERE id = ?`
            )
            .run(
              "https://127.0.0.1/nextly-e2e",
              FILTER,
              now - 26 * HOUR_S,
              now - HOUR_S,
              "503 Service Unavailable",
              id
            );
    expect(changes, `webhook ${id} was not written`).toBe(1);
  } finally {
    db.close();
  }
}

/**
 * Tell the server the row changed under it. The outbox records events only
 * while some endpoint wants them, a flag the server refreshes after each
 * change made through it; the write above is not one, so a change through
 * the API follows it. Its subscription is written again as it was.
 */
async function afterTheWrite(page: Page, id: string): Promise<void> {
  await ok(
    await page.request.patch(`${API}/webhooks/${id}`, {
      data: { eventTypes: SUBSCRIPTION },
    })
  );
}

/** A probe entry, recorded as an event for the endpoint. */
async function makeProbe(page: Page, title: string): Promise<string> {
  const { item } = await ok<{ item: { id: string } }>(
    await page.request.post(`${API}/collections/${PROBES}/entries`, {
      data: { title },
    })
  );
  return item.id;
}

/**
 * One drain pass: the outbox fans out to the endpoints. A person starts one
 * from the admin's own origin, which the route checks.
 */
async function drain(page: Page, origin: string): Promise<void> {
  await ok(
    await page.request.post(`${API}/webhooks/drain`, {
      headers: { Origin: origin },
    })
  );
}

/**
 * Whether the endpoint has a delivery for each entry that is a real attempt:
 * any delivery but one the switch-off ended. Before a resend a missed event
 * has none, or only the ended one; after it, it has this.
 */
async function resentProbes(
  page: Page,
  id: string,
  probeIds: readonly string[]
): Promise<string[]> {
  const { items } = await ok<{ items: Delivery[] }>(
    await page.request.get(`${API}/webhooks/${id}/deliveries?limit=100`)
  );
  return probeIds.filter(probeId =>
    items.some(
      delivery =>
        delivery.resource.id === probeId &&
        !(
          delivery.status === "failed" &&
          delivery.lastError === ENDPOINT_OFF_ERROR
        )
    )
  );
}

/**
 * An endpoint disabled by the site, with two probe entries it missed, read
 * back as the screens will read it.
 */
async function disabledWithMissedProbes(
  page: Page,
  origin: string,
  name: string
): Promise<{ id: string; probeIds: string[] }> {
  const id = await makeEndpoint(page, name);
  leaveAsTheFailureRunWould(id, "disabled");
  await afterTheWrite(page, id);
  const probeIds = [
    await makeProbe(page, `${name} one`),
    await makeProbe(page, `${name} two`),
  ];
  await expect
    .poll(async () => {
      await drain(page, origin);
      return (await readEndpoint(page, id)).switchedOff?.missedEvents;
    })
    .toBe(2);
  const endpoint = await readEndpoint(page, id);
  expect(endpoint.enabled).toBe(false);
  expect(endpoint.switchedOff?.until).toBeNull();
  expect(await resentProbes(page, id, probeIds)).toEqual([]);
  return { id, probeIds };
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("the list and the page show a failing endpoint as Failing, with the date it will be disabled", async ({
  page,
}) => {
  const stamp = Date.now().toString(36);
  const name = `Failing e2e ${stamp}`;
  const id = await makeEndpoint(page, name);
  leaveAsTheFailureRunWould(id, "failing");
  await afterTheWrite(page, id);
  const endpoint = await readEndpoint(page, id);
  expect(endpoint.failing).not.toBeNull();
  const offByPerson = `Off by a person e2e ${stamp}`;
  await makeEndpoint(page, offByPerson);

  await gotoAdmin(page, "/settings/webhooks");
  const row = page.getByRole("row").filter({ hasText: name });
  await expect(row.getByText("Failing", { exact: true })).toBeVisible();
  await expect(row.getByText(/^Will be disabled on /)).toBeVisible();
  // One a person disabled stays today's grey "Disabled", with no line.
  const personRow = page.getByRole("row").filter({ hasText: offByPerson });
  await expect(personRow.getByText("Disabled", { exact: true })).toBeVisible();
  await expect(personRow.getByText(/missed event/)).toBeHidden();

  await gotoAdmin(page, `/settings/webhooks/edit/${id}`);
  const notice = page.getByRole("status", {
    name: /^Failing: will be disabled on /,
  });
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(notice).toContainText("5 in a row.");
  await expect(notice.getByRole("button", { name: "Send test" })).toBeVisible();
});

test("an endpoint the site disabled is enabled from its page, its missed events resent and found in its log", async ({
  page,
  baseURL,
}) => {
  const origin = baseURL ?? "";
  const name = `Disabled e2e ${Date.now().toString(36)}`;
  const { id, probeIds } = await disabledWithMissedProbes(page, origin, name);

  await gotoAdmin(page, "/settings/webhooks");
  const row = page.getByRole("row").filter({ hasText: name });
  await expect(
    row.getByText("Disabled after failing", { exact: true })
  ).toBeVisible();
  await expect(row.getByText(/· 2 missed events$/)).toBeVisible();

  await gotoAdmin(page, `/settings/webhooks/edit/${id}`);
  const disabled = page.getByRole("status", { name: "Disabled after failing" });
  // The page's first visit in a run waits for the dev server to compile it.
  await expect(disabled).toBeVisible({ timeout: 30_000 });
  await expect(disabled).toContainText("503 Service Unavailable");
  await expect(disabled).toContainText("9 in a row, for more than a day.");
  await expect(disabled).toContainText(
    "Missed events aren’t resent unless you choose to."
  );
  await expect(
    disabled.getByRole("button", { name: "Send test" })
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Resend/ })).toBeHidden();

  await disabled.getByRole("button", { name: "Enable" }).click();
  const offer = page.getByRole("status", {
    name: "Enabled. Resend the 2 missed events?",
  });
  const resend = offer.getByRole("button", {
    name: "Resend missed events (2)",
  });
  await expect(resend).toBeFocused();
  await expect(
    offer.getByRole("button", { name: "Don’t resend" })
  ).toBeVisible();

  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("status", { name: "2 missed events queued" })
  ).toBeVisible();
  await expect(resend).toBeHidden();

  await expect.poll(() => resentProbes(page, id, probeIds)).toEqual(probeIds);
  const after = await readEndpoint(page, id);
  expect(after.enabled).toBe(true);
  expect(after.switchedOff).toBeNull();

  await gotoAdmin(page, `/settings/webhooks/${id}/deliveries`);
  await expect(page.getByRole("row").filter({ hasText: "entry." })).toHaveCount(
    2
  );
});

test("Enable from the list opens the offer on the page, and Don't resend sends nothing", async ({
  page,
  baseURL,
}) => {
  const origin = baseURL ?? "";
  const name = `Declined e2e ${Date.now().toString(36)}`;
  const { id, probeIds } = await disabledWithMissedProbes(page, origin, name);

  await gotoAdmin(page, "/settings/webhooks");
  const row = page.getByRole("row").filter({ hasText: name });
  // The row's actions button is named for its row: "Actions for <name>".
  await row
    .getByRole("button", { name: new RegExp(`^Actions for ${name}`) })
    .click();
  await page.getByRole("menuitem", { name: "Enable" }).click();

  await expect(page).toHaveURL(new RegExp(`/settings/webhooks/edit/${id}$`));
  const offer = page.getByRole("status", {
    name: "Enabled. Resend the 2 missed events?",
  });
  await expect(
    offer.getByRole("button", { name: "Resend missed events (2)" })
  ).toBeFocused();

  await offer.getByRole("button", { name: "Don’t resend" }).click();
  await expect(offer).toBeHidden();
  await expect
    .poll(async () => (await readEndpoint(page, id)).switchedOff)
    .toBeNull();
  await drain(page, origin);
  expect(await resentProbes(page, id, probeIds)).toEqual([]);
});
