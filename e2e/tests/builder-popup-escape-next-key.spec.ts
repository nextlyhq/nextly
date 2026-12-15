/**
 * A key pressed straight after Escape closes a builder popup reaches the
 * control the focus went back to, not the page.
 *
 * The Design panel's pinned "Add color" opens its form in a popover. Escape
 * closes it and gives the focus back to the button by the time the browser
 * has finished handling the Escape, so an Enter pressed with no pause after
 * it opens the form again. The focus is read at the end of the Escape's own
 * handling, the earliest moment a next key could come, rather than when the
 * next key happens to arrive, which a test's own delay would set.
 *
 * Read only: nothing is added, and the site's colours are left as they are.
 * Black box like the rest of `e2e/`: no product code is imported.
 */
import { expect } from "@playwright/test";

import { openEditorWith } from "./canvas/editor-driver";
import { openDesignGroups } from "./support/design-groups";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const NODES = [
  {
    id: "escape-text",
    type: "core/text",
    version: 1,
    props: { text: "A page beside the colours" },
  },
];

test("Enter pressed straight after Escape closes the Add color form opens it again", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openEditorWith(page, NODES, "escape-text");
  const panel = page.getByRole("region", { name: "Design panel" });
  await page.getByRole("navigation", { name: "Editor panels" }).waitFor();
  if (!(await panel.isVisible())) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  await panel.getByRole("tab", { name: /^Colors/ }).click();
  await openDesignGroups(panel);
  const pinned = panel.getByRole("button", { name: "Add color", exact: true });
  const form = page.getByRole("dialog", { name: "Add a color" });
  const name = form.getByLabel("Name", { exact: true });

  // For each key, where it lands as the browser sends it, and where the
  // focus is once the page has finished handling it: the moment a next key
  // could come.
  await pinned.evaluate(button => {
    const where = (target: EventTarget | null): string =>
      target === button
        ? "Add color"
        : target instanceof Element &&
            target.closest('[role="dialog"]') !== null
          ? "in the form"
          : target === null || target === document.body
            ? "on the page"
            : "elsewhere";
    const keys: string[] = [];
    Object.assign(window, { escapeProbeKeys: keys });
    document.addEventListener(
      "keydown",
      event => keys.push(`${event.key} lands ${where(event.target)}`),
      true
    );
    // On the document, after the page's own listener there: a handler that
    // stops the key going further still leaves this one to run.
    document.addEventListener("keydown", event =>
      keys.push(`after ${event.key}, focus ${where(document.activeElement)}`)
    );
  });
  const keys = (): Promise<string[]> =>
    page.evaluate(
      () => (window as unknown as { escapeProbeKeys: string[] }).escapeProbeKeys
    );

  for (let round = 0; round < 3; round += 1) {
    await pinned.focus();
    await page.keyboard.press("Enter");
    await expect(form).toBeVisible();
    await expect(name).toBeFocused();
    const before = (await keys()).length;
    // The two keys back to back, with nothing awaited between them.
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    // The Escape had given the focus back to Add color by the time the
    // browser finished with it, and the Enter reached it and opened the
    // form again.
    expect((await keys()).slice(before, before + 3)).toEqual([
      "Escape lands in the form",
      "after Escape, focus Add color",
      "Enter lands Add color",
    ]);
    await expect(form).toHaveAttribute("data-state", "open");
    await expect(name).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(form).toBeHidden();
    await expect(pinned).toBeFocused();
  }
});
