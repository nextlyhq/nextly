/**
 * An AI job over many entries in the browser, on the fixture page that draws
 * the AI package's two parts as a feature would: the question with its
 * estimate, then the job under way, paused, resumed, cancelled and at its end.
 * Worked by keyboard alone, fitting a phone, a tablet and a desktop, and held
 * to axe's WCAG 2.2 AA scan in light and dark.
 *
 * The package's routes are answered here, so each state is drawn as it is
 * wanted and no model is asked; the package's own integration suite covers
 * what the routes answer. What a component test cannot see: the parts styled
 * by the admin around them, where the focus goes, and whether anything runs
 * off a narrow screen.
 *
 * @module tests/ai-bulk-jobs.spec
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin, type Theme } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { test } from "./support/test";

const SCREEN = "/plugins/ai-jobs-fixture/images";
const WIDTHS = [390, 1024, 1440] as const;
const THEMES: readonly Theme[] = ["light", "dark"];

type Job = Record<string, unknown>;

const RUNNING: Job = {
  id: "job-1",
  task: { owner: "ai-jobs-fixture", name: "alt-text" },
  target: { collection: "media", field: "alt" },
  state: "running",
  stopping: false,
  waitsForTurn: false,
  pause: null,
  newPrice: null,
  error: null,
  runnerStopped: false,
  noRunner: null,
  startedBy: "u1",
  startedAt: "2026-11-12T10:00:00.000Z",
  endedAt: null,
  entries: 214,
  done: 120,
  saved: 38,
  failed: 2,
  left: 92,
  failures: [
    {
      code: "AI_ANSWER_UNUSABLE",
      why: "The answer couldn't be used: it didn't match the expected shape",
      entries: 2,
      costMicroUsd: 4_000,
      unpriced: 0,
    },
  ],
  costMicroUsd: 410_000,
  waitingForReview: 120,
  unpriced: false,
  maySteer: true,
  managesSettings: true,
  startedByYou: true,
  behindPaused: false,
};
const PAUSED: Job = {
  ...RUNNING,
  state: "paused",
  pause: {
    code: "site_budget_used_up",
    text: "November 2026's site budget is used up. Resume it from 1 December 2026, or after the budget is raised.",
  },
};
const DONE: Job = {
  ...RUNNING,
  state: "done",
  done: 210,
  failed: 4,
  left: 0,
  waitingForReview: 210,
  costMicroUsd: 710_000,
};
const STATES: Readonly<Record<string, Job>> = {
  running: RUNNING,
  // As a pass leaves one that found a paused job in front of it.
  waiting: { ...RUNNING, waitsForTurn: true, behindPaused: true },
  "whose runner stopped": { ...RUNNING, runnerStopped: true },
  "asking about a new price": {
    ...RUNNING,
    state: "paused",
    pause: {
      code: "price_changed",
      text: "The price changed. An entry is estimated at $0.0061 now, and was at $0.0042. Resume to go on at the new price.",
    },
    newPrice: {
      entryMicroUsd: 6_100,
      wasMicroUsd: 4_200,
      leftMicroUsd: 561_200,
    },
  },
  "with entries too long for its budget": {
    ...RUNNING,
    state: "paused",
    pause: {
      code: "entries_too_long",
      text: "Several entries need more than is left of November 2026's site budget. Raise it and resume, or just resume: the others go first, and one still too long fails.",
    },
  },
  "without a runner": {
    ...RUNNING,
    noRunner: "https://nextlyhq.com/docs/background-jobs",
  },
  paused: PAUSED,
  stopped: {
    ...RUNNING,
    state: "failed",
    error:
      "FORBIDDEN: This job stopped: the person who started it lost a right.",
  },
  cancelled: { ...RUNNING, state: "cancelled" },
  done: DONE,
};
const ESTIMATE = {
  task: { owner: "ai-jobs-fixture", name: "alt-text", title: "Alt text" },
  target: { collection: "media", field: "alt" },
  entries: 214,
  saved: 38,
  cannotRun: 0,
  notLooked: 0,
  toSend: 176,
  role: "vision",
  provider: "openai",
  model: "gpt-5.1-mini",
  costMicroUsd: 9_400_000,
  budgets: [
    {
      budget: "site",
      applies: true,
      limitMicroUsd: 20_000_000,
      leftMicroUsd: 7_600_000,
      over: true,
    },
    {
      budget: "person",
      applies: false,
      limitMicroUsd: null,
      leftMicroUsd: null,
      over: false,
    },
    {
      budget: "task",
      applies: false,
      limitMicroUsd: null,
      leftMicroUsd: null,
      over: false,
    },
  ],
  overBudget: "site",
  confirm: "the-estimate",
};

/** Answers the package's job routes from `now`, which a write moves on. */
async function answerFrom(page: Page, first: Job | null) {
  const state: { now: Job | null; asked: string[] } = { now: first, asked: [] };
  await page.route(/\/plugins\/[^?]*plugin-ai\/bulk\//, async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^.*\/bulk/, "");
    state.asked.push(`${request.method()} ${path}`);
    if (path === "/estimate") return route.fulfill({ json: ESTIMATE });
    if (request.method() === "GET" && path === "/jobs") {
      return route.fulfill({
        json: { items: state.now === null ? [] : [state.now], meta: {} },
      });
    }
    if (request.method() === "GET") return route.fulfill({ json: state.now });
    if (path === "/jobs" || path.endsWith("/resume")) state.now = RUNNING;
    if (path.endsWith("/cancel"))
      state.now = { ...RUNNING, state: "cancelled" };
    return route.fulfill({ json: { message: "Done.", item: state.now } });
  });
  return state;
}

/** Opens the page in `theme` with the job `job` there, or none. */
async function open(page: Page, job: Job | null, theme: Theme = "light") {
  const state = await answerFrom(page, job);
  await gotoAdmin(page, SCREEN, theme);
  await expect(
    page.getByRole("heading", { level: 1, name: "Test images" })
  ).toBeVisible({ timeout: 30_000 });
  return state;
}

/**
 * Nothing runs past the right edge: neither of the page, where a dialog is
 * drawn, nor of the admin's own content region, which scrolls by itself, so
 * that a card too wide for it never widens the page.
 */
async function expectNoSidewaysScroll(page: Page) {
  for (const region of ["html", "main"]) {
    const past = await page
      .locator(region)
      .evaluate(each => each.scrollWidth - each.clientWidth);
    expect(past, region).toBeLessThanOrEqual(0);
  }
}

test("the question is asked, answered and started by keyboard alone, and starts one job", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  const state = await open(page, null);
  await page.getByRole("button", { name: "Write alt text…" }).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", {
    name: "Write alt text for 214 images?",
  });
  await expect(dialog.getByText("$9.40")).toBeVisible();
  await expect(
    dialog.getByText("This is more than the site budget has left")
  ).toBeVisible();
  expect(state.asked.some(each => each === "POST /jobs")).toBe(false);

  const start = dialog.getByRole("button", { name: "Start" });
  for (let steps = 0; steps < 6; steps += 1) {
    if (await start.evaluate(each => each === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(start).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("heading", { name: "Writing alt text for 214 images" })
  ).toBeVisible();
  expect(state.asked.filter(each => each === "POST /jobs")).toHaveLength(1);
});

test("a cancel is asked first, and hands the focus to the job's new title", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await open(page, RUNNING);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Cancel this job?" });
  await expect(dialog).toContainText("The 120 finished results are kept");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Cancel", exact: true })
  ).toBeFocused();

  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "Cancel job" }).click();
  await expect(page.getByRole("heading", { name: "Cancelled" })).toBeFocused();
});

test("a paused job says why in plain words, and goes on only when it is resumed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  const state = await open(page, PAUSED);
  await expect(
    page.getByRole("heading", {
      name: "Paused: November 2026's site budget is used up",
    })
  ).toBeVisible();
  // Longer than the card waits between two looks at a job that moves.
  await page.waitForTimeout(6_000);
  expect(state.asked.filter(each => each.startsWith("POST"))).toEqual([]);
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(
    page.getByRole("heading", { name: "Writing alt text for 214 images" })
  ).toBeFocused();
  // Watched, it is moved along.
  await expect
    .poll(() => state.asked.includes("POST /jobs/job-1/advance"), {
      timeout: 15_000,
    })
    .toBe(true);
});

for (const theme of THEMES) {
  test(`the question fits every width and passes axe in ${theme}`, async ({
    page,
  }) => {
    await open(page, null, theme);
    await page.getByRole("button", { name: "Write alt text…" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Estimated cost")).toBeVisible();
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await expectNoSidewaysScroll(page);
      const box = await dialog.boundingBox();
      expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
      await expect(
        dialog.getByRole("button", { name: "Start" })
      ).toBeInViewport();
      await expectNoAxeViolations(page, { include: '[role="dialog"]' });
    }
  });

  for (const [name, job] of Object.entries(STATES)) {
    test(`a job ${name} fits every width and passes axe in ${theme}`, async ({
      page,
    }) => {
      await open(page, job, theme);
      const card = page.getByRole("heading", { level: 2 }).first();
      await expect(card).toBeVisible();
      const why = page.getByRole("button", { name: /^Why \d+ failed$/ });
      await why.click();
      await expect(why).toHaveAttribute("aria-expanded", "true");
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await expectNoSidewaysScroll(page);
        await expectNoAxeViolations(page);
      }
    });
  }
}
