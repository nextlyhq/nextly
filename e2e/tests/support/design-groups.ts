/**
 * Opening a Design group, as an author does: on a first visit only a tab's
 * first group is open, and every spec starts as a fresh profile, so a spec
 * working in another group opens it first, by its heading.
 *
 * The heading is a button named by the group's name and how many it holds
 * ("Spacing, 12"), expanded or not.
 */
import { expect, type Locator, type Page } from "@playwright/test";

/** A group heading's accessible name: "<name>, <count>". */
function headingName(name: string | RegExp): RegExp {
  if (name instanceof RegExp) return name;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped}, \\d+$`);
}

/**
 * Opens the Design group named `name`, if it is folded, and checks that it
 * is open afterwards. `scope` is the page or the Design panel.
 */
export async function openDesignGroup(
  scope: Page | Locator,
  name: string | RegExp
): Promise<void> {
  const heading = scope.getByRole("button", { name: headingName(name) });
  await expect(heading).toBeVisible();
  if ((await heading.getAttribute("aria-expanded")) === "false") {
    await heading.click();
  }
  await expect(heading).toHaveAttribute("aria-expanded", "true");
}

/**
 * Opens every folded group of the open Design tab, for a spec that works
 * across them, and checks each is open afterwards.
 */
export async function openDesignGroups(scope: Page | Locator): Promise<void> {
  const folded = scope.locator('.nx-vars__group-toggle[aria-expanded="false"]');
  // A bound on the rounds, never reached by a tab's real groups.
  for (let round = 0; round < 50 && (await folded.count()) > 0; round += 1) {
    // By its name alone: the count beside it can change as it opens.
    const label =
      (await folded
        .first()
        .getAttribute("aria-label", { timeout: 2_000 })
        .catch(() => null)) ?? "";
    const heading = scope.getByRole("button", {
      name: headingName(label.replace(/, \d+$/, "")),
    });
    // Gone already, as a group can leave the list as the tab settles: on to
    // the next. Otherwise the heading itself is clicked, by its name.
    if (label === "" || (await heading.count()) === 0) continue;
    if ((await heading.first().getAttribute("aria-expanded")) === "false") {
      // A group leaving between the look and the click is not a failure:
      // the check below takes "gone" as well as "open".
      await heading
        .first()
        .click({ timeout: 5_000 })
        .catch(() => undefined);
    }
    // Open, or gone: a group can leave the list as the tab settles, as one
    // holding only built-in colors the site hides does.
    await expect
      .poll(
        async () =>
          (await heading.count()) === 0 ||
          (await heading.first().getAttribute("aria-expanded")) === "true"
      )
      .toBe(true);
  }
  await expect(folded).toHaveCount(0);
}

/**
 * Opens a section of the Text tab, once the tab's first group, Fonts, is
 * drawn: before then the first group drawn may be the section itself, which
 * a first visit opens and folds again as Fonts arrives.
 */
export async function openTextTabGroup(
  panel: Locator,
  name: string
): Promise<void> {
  await expect(
    panel.getByRole("button", { name: headingName("Fonts") })
  ).toBeVisible({ timeout: 30_000 });
  await openDesignGroup(panel, name);
}
