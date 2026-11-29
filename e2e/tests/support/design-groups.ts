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
  for (let left = await folded.count(); left > 0; left -= 1) {
    const next = folded.first();
    // By its name alone: the count beside it can change as it opens.
    const label = (await next.getAttribute("aria-label")) ?? "";
    await next.click();
    await expect(
      scope.getByRole("button", {
        name: headingName(label.replace(/, \d+$/, "")),
      })
    ).toHaveAttribute("aria-expanded", "true");
  }
  await expect(folded).toHaveCount(0);
}
