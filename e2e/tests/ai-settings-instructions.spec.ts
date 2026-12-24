/**
 * Settings › AI › Instructions in the browser: listed in Settings' AI group
 * after Usage for a reader who may manage AI settings; the brand voice's
 * counter refusing a save past 2,000 characters; a brand voice, a protected
 * term, an instruction and a never-send field saved with one Save changes
 * and still there after a reload; the form worked by keyboard alone; and
 * axe's WCAG 2.2 AA scan of the page in light and dark.
 *
 * What a unit test cannot see: the page drawn at its Settings address by the
 * plugin's registered component, its writes reaching the real routes, and
 * the colours and focus the theme gives it.
 *
 * @module tests/ai-settings-instructions.spec
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin, type Theme } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { waitForShellAnswers } from "./support/shell-geometry";
import { test } from "./support/test";

const ADDRESS = "/settings/ai/instructions";

/** Opens the page in `theme` and waits for its parts to be read. */
async function openInstructions(page: Page, theme: Theme = "light") {
  await gotoAdmin(page, ADDRESS, theme);
  await expect(
    page.getByRole("heading", { level: 1, name: "AI instructions" })
  ).toBeVisible({ timeout: 30_000 });
  await expect(
    page.getByRole("textbox", { name: "Brand voice" })
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "A field to never send" })
  ).toBeVisible();
}

test("Instructions sits in Settings' AI group after Usage, and opens there", async ({
  page,
}) => {
  // The seeded user is a super admin, so holds "Manage AI settings".
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/settings");
  await waitForShellAnswers(page);
  const panel = page.getByTestId("sub-sidebar");
  const link = panel.getByRole("link", { name: "Instructions" });
  await expect(link).toBeVisible({ timeout: 30_000 });
  const usage = await panel.getByRole("link", { name: "Usage" }).boundingBox();
  const instructions = await link.boundingBox();
  expect(instructions?.y ?? 0).toBeGreaterThan(usage?.y ?? Number.NaN);
  await link.click();
  await expect(page).toHaveURL(/\/admin\/settings\/ai\/instructions$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "AI instructions" })
  ).toBeVisible();
});

test("a brand voice over 2,000 characters is counted, marked and refused", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await openInstructions(page);
  const voice = page.getByRole("textbox", { name: "Brand voice" });
  const before = await voice.inputValue();
  await voice.fill("a".repeat(2_001));
  await expect(page.getByText("2,001 / 2,000 · shorten it by 1")).toBeVisible();
  await expect(voice).toHaveAttribute("aria-invalid", "true");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(
    page.getByText(
      "Brand voice can be at most 2,000 characters. Shorten it by 1."
    )
  ).toBeVisible();
  await expect(voice).toBeFocused();
  // Nothing was saved. Leaving asks first; once left anyway, the page shows
  // the brand voice as it was.
  const asked: string[] = [];
  page.once("dialog", dialog => {
    asked.push(dialog.type());
    void dialog.accept();
  });
  await page.reload();
  expect(asked).toEqual(["beforeunload"]);
  await expect(page.getByRole("textbox", { name: "Brand voice" })).toHaveValue(
    before
  );
});

test("one Save changes keeps the brand voice, a term, an instruction and a never-send field", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openInstructions(page);
  await page
    .getByRole("textbox", { name: "Brand voice" })
    .fill("Warm, plain and brief.");

  await page
    .getByRole("textbox", { name: "Add a protected term" })
    .fill("Harbor Roast");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Remove Harbor Roast" })
  ).toBeVisible();

  await page.getByRole("button", { name: "Add instruction" }).click();
  const target = page.getByRole("combobox", { name: "For" });
  const targetName =
    (await target.locator("option:checked").textContent()) ?? "";
  await page
    .getByRole("textbox", { name: "Instruction" })
    .fill("Keep it under two sentences.");
  await page
    .getByRole("region", { name: "Instructions for collections and fields" })
    .getByRole("button", { name: "Add instruction" })
    .click();

  const picker = page.getByRole("combobox", { name: "A field to never send" });
  const fieldName =
    (await picker.locator("option:checked").textContent()) ?? "";
  await page.getByRole("button", { name: "Add field" }).click();

  await expect(page.getByText("You have unsaved changes")).toBeVisible();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(/Instructions saved\./).first()).toBeVisible({
    timeout: 30_000,
  });

  await page.reload();
  await openInstructions(page);
  await expect(page.getByRole("textbox", { name: "Brand voice" })).toHaveValue(
    "Warm, plain and brief."
  );
  await expect(
    page.getByRole("button", { name: "Remove Harbor Roast" })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: `Edit the instruction for ${targetName}` })
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: `Send ${fieldName} again when a task asks`,
    })
  ).toBeVisible();
  // The save is a version in the brand voice's history.
  await expect(
    page.getByRole("button", { name: /^History \(\d+\)$/ })
  ).toBeVisible();
});

test("the terms are added and removed by keyboard alone", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await openInstructions(page);
  await page.getByRole("textbox", { name: "Brand voice" }).focus();
  const box = page.getByRole("textbox", { name: "Add a protected term" });
  // From the brand voice, Tab reaches the term box without a pointer.
  for (let step = 0; step < 6; step += 1) {
    if (await box.evaluate(element => element === document.activeElement)) {
      break;
    }
    await page.keyboard.press("Tab");
  }
  await expect(box).toBeFocused();
  await page.keyboard.type("Flat white");
  await page.keyboard.press("Enter");
  const remove = page.getByRole("button", { name: "Remove Flat white" });
  await expect(remove).toBeVisible();
  await expect(box).toBeFocused();
  await remove.focus();
  await page.keyboard.press("Enter");
  await expect(remove).toHaveCount(0);
  await expect(box).toBeFocused();
});

for (const theme of ["light", "dark"] as const) {
  test(`the page meets WCAG 2.2 AA in ${theme}, with the instruction form open`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openInstructions(page, theme);
    await page.getByRole("button", { name: "Add instruction" }).click();
    await expect(page.getByRole("combobox", { name: "For" })).toBeFocused();
    await expectNoAxeViolations(page, { include: "main" });
  });
}
