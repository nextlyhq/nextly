/**
 * A `--prepare` scenario for the editor under a workflow, against the playground's
 * `reviewed-notes` collection (held by the preset `review` workflow) and, for comparison, a
 * collection with none. Each view creates its own document through the API, so no state is
 * seeded beforehand and views never share one.
 *
 * Which state a view shows is named by the `state` query of the route it captures:
 *
 * - `/admin/collections/reviewed-notes?state=header`: a note submitted for review, its editor
 *   leading with Approve, Publish held, and the status line under the title (on a phone, Approve
 *   and Request changes in the bar at the editor's foot);
 * - `?state=ready`: the same, with "Choose what to publish…" open on "Ready to publish?";
 * - `?state=reason`: the same dialog asking the reason to publish without review;
 * - `?state=held`: the note as a publisher who may not approve it sees it, Publish held and
 *   pressed, "Ready to publish?" open in its held state. The review state is answered with
 *   every step refused to this account, which is what such a publisher's read says; the page
 *   and the server are otherwise as they are;
 * - `?state=approved`: the note approved, Publish leading free and the status line's stage drawn
 *   as the approved shape;
 * - `?state=rereading`: a reviewer's edit saved, with the review state's read that follows held
 *   at the network, so Approve shows busy until it lands;
 * - `?state=changes-asked`: the note sent back with a request for changes whose comment holds a
 *   long unbroken token, so the note under the title must wrap it at every width;
 * - `?state=removed`: the note left in a stage the workflow no longer has, its status line and
 *   Review section drawing the dashed square, and the note above the form saying so;
 * - `?state=list-shapes`: the notes list, searched to five notes of the view's own, one in each
 *   kind of stage (Drafting, In review, Approved, sent back for changes, a removed stage), so the
 *   Review column draws every shape;
 * - `/admin/content/waiting?state=waiting-shapes`: "Waiting for my review", with a note in review,
 *   one approved and one sent back for changes waiting for the signed-in account, so the page
 *   draws each kind's shape; the Review column is scrolled into view where the table is wider
 *   than the window;
 * - `/admin/collections/history-notes?state=no-workflow`: an editor no workflow holds.
 *
 * A removed stage is staged in the visual check's own database (`e2e/support/removed-stage.mjs`),
 * since no request can leave a part in a stage the running workflow does not define.
 *
 *   pnpm visual-check "/admin/collections/reviewed-notes?state=header" \
 *     --prepare scripts/visual-check/scenarios/workflow-editor.mjs
 *
 * @module scripts/visual-check/scenarios/workflow-editor
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

import { leaveSharedPartInRemovedStage } from "../../../e2e/support/removed-stage.mjs";

const API = "/admin/api";

/** The visual check's own database, the production suite's: never the one `pnpm dev:app` uses. */
const CHECK_DB = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../apps/playground/data/e2e-prod.db"
);

/** A stage the review workflow does not have, as a deploy that removed it leaves a note in. */
const REMOVED = "factCheck";

/** Leaves a submitted note in {@link REMOVED}, or throws naming what failed. */
function leftInRemovedStage(id) {
  const changed = leaveSharedPartInRemovedStage(CHECK_DB, {
    collection: "reviewed-notes",
    id,
    stage: REMOVED,
  });
  if (changed !== 1) {
    throw new Error(
      `leaving note ${id} in a removed stage changed ${changed} rows`
    );
  }
}

/**
 * Five notes, one in each kind of stage, each title ending in `stamp`, one word no other view's
 * notes hold, so a search for it finds these alone: what the Review column draws a shape for.
 */
async function oneInEachKind(page, stamp) {
  const note = kind =>
    created(page, "reviewed-notes", {
      title: `Spring launch, ${kind} ${stamp}`,
      summary: "What changes for readers when the spring range goes live.",
    });
  await note("drafting");
  const review = await note("in review");
  const approved = await note("approved");
  const sentBack = await note("sent back");
  const removed = await note("removed stage");
  for (const id of [review, approved, sentBack, removed]) {
    await stepped(page, id, "submit");
  }
  await stepped(page, approved, "approve");
  await stepped(page, sentBack, "requestChanges", "Shorten the intro.");
  leftInRemovedStage(removed);
}

/** Answers the JSON of a write, or throws naming what failed. */
async function sent(response, what) {
  if (!response.ok()) {
    throw new Error(`${what}: ${response.status()} ${await response.text()}`);
  }
  return response.json();
}

/** A new document of `collection`, by its id. */
async function created(page, collection, data) {
  const { item } = await sent(
    await page.request.post(`${API}/collections/${collection}/entries`, {
      data,
    }),
    `creating a ${collection} document`
  );
  return String(item.id);
}

/** Takes `step` on a reviewed note's shared part, as it reads now, with `comment` if given. */
async function stepped(page, id, step, comment) {
  const state = await sent(
    await page.request.get(
      `${API}/workflows/review-state?collection=reviewed-notes&id=${encodeURIComponent(id)}`
    ),
    "reading the review state"
  );
  const part = state.parts.find(each => each.part === null);
  if (part === undefined) {
    throw new Error(
      `no shared part in the review state: ${JSON.stringify(state).slice(0, 300)}`
    );
  }
  await sent(
    await page.request.post(`${API}/workflows/steps`, {
      data: {
        document: { collection: "reviewed-notes", id },
        step,
        parts: [null],
        seen: [{ part: null, revision: part.revision, version: part.version }],
        ...(comment === undefined ? {} : { comment }),
      },
    }),
    `taking the ${step} step`
  );
}

/** Opens the editor of a document and waits for its header. */
async function opened(page, collection, id, ready) {
  await page.goto(`/admin/collections/${collection}/${id}`, {
    waitUntil: "load",
  });
  await ready.waitFor({ timeout: 30_000 });
}

/** Opens "Choose what to publish…" from the primary action's arrow. */
async function choosing(page) {
  await page.getByRole("button", { name: "More ways to publish" }).click();
  await page.getByRole("menuitem", { name: "Choose what to publish…" }).click();
  await page.getByRole("region", { name: "Ready to publish?" }).waitFor();
}

/**
 * Answers the review state as a publisher who may not take its steps reads it: each step
 * refused to this account. Everything else of the answer is the server's own.
 */
async function asPublisher(page) {
  await page.route("**/admin/api/workflows/review-state**", async route => {
    const response = await route.fetch();
    const json = await response.json();
    const body = json.item ?? json;
    for (const part of body.parts ?? []) {
      for (const step of part.steps ?? []) step.mayTake = false;
    }
    await route.fulfill({ response, json });
  });
}

/** Holds every later read of the review state at the network, for the capture to see the wait. */
async function holdReviewReads(page) {
  await page.route("**/admin/api/workflows/review-state**", () => {
    // Never answered: the page is closed after its capture.
  });
}

export default async (page, { route }) => {
  const state = new URL(route, "http://capture").searchParams.get("state");
  if (state === null) return;
  if (state === "no-workflow") {
    const id = await created(page, "history-notes", {
      title: "Autumn opening hours",
    });
    await opened(
      page,
      "history-notes",
      id,
      page.getByRole("button", { name: /^publish$/i }).first()
    );
    return;
  }
  if (state === "waiting-shapes") {
    const stamp = `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const note = kind =>
      created(page, "reviewed-notes", {
        title: `Spring launch, ${kind} ${stamp}`,
        summary: "What changes for readers when the spring range goes live.",
      });
    const review = await note("in review");
    const approved = await note("approved");
    const sentBack = await note("sent back");
    for (const id of [review, approved, sentBack]) {
      await stepped(page, id, "submit");
    }
    await stepped(page, approved, "approve");
    await stepped(page, sentBack, "requestChanges", "Shorten the intro.");
    await page.goto("/admin/content/waiting", { waitUntil: "load" });
    const table = page.getByRole("table", { name: "Waiting for my review" });
    await table
      .getByRole("row")
      .filter({ hasText: stamp })
      .first()
      .waitFor({ timeout: 30_000 });
    // The Review column is the third: brought into view where the table scrolls sideways.
    await table
      .getByRole("columnheader", { name: "Review" })
      .evaluate(cell =>
        cell.scrollIntoView({ inline: "center", block: "nearest" })
      );
    return;
  }
  if (state === "list-shapes") {
    const stamp = `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    await oneInEachKind(page, stamp);
    await page.goto("/admin/collections/reviewed-notes", { waitUntil: "load" });
    await page.locator("[data-entry-search-input]").fill(stamp);
    // The search lands after a pause: wait until every row drawn is one of this view's five.
    await page.waitForFunction(
      token => {
        // The callback runs in the page, where `document` is a global the scripts lint cannot see.
        const rows = [
          ...globalThis.document.querySelectorAll("[data-row-id]"),
        ].filter(row => row.checkVisibility());
        return (
          rows.length === 5 &&
          rows.every(row => row.textContent.includes(token))
        );
      },
      stamp,
      { timeout: 30_000 }
    );
    // The Review column is the table's last, past the edge of a desktop window: the table is
    // scrolled to its end, as a reader scrolls to it, so the capture shows the column.
    await page.evaluate(() => {
      for (const table of globalThis.document.querySelectorAll("table")) {
        let box = table.parentElement;
        while (box !== null && box.scrollWidth <= box.clientWidth) {
          box = box.parentElement;
        }
        if (box !== null) box.scrollLeft = box.scrollWidth;
      }
    });
    return;
  }
  const id = await created(page, "reviewed-notes", {
    title: "Spring launch notes",
    summary: "What changes for readers when the spring range goes live.",
  });
  await stepped(page, id, "submit");
  if (state === "removed") {
    leftInRemovedStage(id);
    await opened(
      page,
      "reviewed-notes",
      id,
      // The note above the form, drawn at every width (the Review section's
      // square is in a panel a phone and a tablet keep closed).
      page.getByRole("region", { name: /no longer exists$/ })
    );
    return;
  }
  if (state === "changes-asked") {
    await stepped(
      page,
      id,
      "requestChanges",
      "Check the link https://example.com/spring-range/launch-notes/2026/final-copy-approved-by-legal-and-marketing-please-confirm before this goes out."
    );
    await opened(
      page,
      "reviewed-notes",
      id,
      page.getByRole("note").filter({ hasText: "Changes requested" })
    );
    return;
  }
  if (state === "approved") {
    await stepped(page, id, "approve");
    await opened(
      page,
      "reviewed-notes",
      id,
      page.locator('[data-stage-glyph="approved"]').first()
    );
    return;
  }
  if (state === "held") {
    await asPublisher(page);
    const publish = page.locator('[data-action="publish"][data-held]');
    await opened(page, "reviewed-notes", id, publish);
    await publish.click();
    await page.getByRole("dialog", { name: "Ready to publish?" }).waitFor();
    return;
  }
  await opened(
    page,
    "reviewed-notes",
    id,
    page.getByRole("button", { name: "Approve" }).first()
  );
  if (state === "header") return;
  if (state === "rereading") {
    await page
      .getByRole("textbox", { name: "Summary" })
      .fill(
        "What changes for readers when the spring range goes live, in May."
      );
    await holdReviewReads(page);
    await page.getByRole("button", { name: "More ways to publish" }).click();
    await page
      .getByRole("menuitem", { name: /^(Save draft|Save changes|Save)$/ })
      .click();
    await page
      .locator('[data-action="review-step:approve"][aria-busy="true"]')
      .waitFor();
    return;
  }
  await choosing(page);
  if (state === "ready") return;
  await page.getByRole("button", { name: "Publish without review…" }).click();
  await page
    .getByRole("textbox", { name: "Reason" })
    .fill("The embargo lifts at noon and legal approved the copy by phone.");
};
