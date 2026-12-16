/**
 * Adding colours in the browser.
 *
 * - Every named group ends with its own "+ Add color", which opens the one
 *   Add color form, filing the colour in that group: pressed in the first,
 *   a middle and the last group, nothing is added until the form's "Add
 *   color", the new colour then lands last in that group, and all three are
 *   where they were after a reload.
 * - The pinned "+ Add color" at the tab's foot opens the same form: Name,
 *   Color with its contrast as one badge, Cancel and Add color, with no
 *   group menu and no dark-mode switch. The colour is filed in no group,
 *   listed with the colours no group names ("Colors"), and shown selected,
 *   its own editor open, and one Undo takes it back.
 * - The pinned add works from the keyboard alone.
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { openEditorWith } from "./canvas/editor-driver";
import { openDesignGroups } from "./support/design-groups";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { countEveryPage } from "./support/usage-count";

test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const NODES = [
  {
    id: "add-text",
    type: "core/text",
    version: 1,
    props: { text: "A page beside the colours" },
  },
];

/** A third group between the site's two, so there is a middle one. */
const SEEDED = {
  tokens: [
    {
      name: "color.sun",
      kind: "color",
      group: "Accents",
      values: { light: "#f59e0b" },
    },
  ],
};

interface StoredToken {
  name: string;
  label?: string;
  group?: string;
  values: { light: string; dark?: string };
}

async function storedTokens(
  page: Page
): Promise<{ tokens?: StoredToken[] } | null> {
  const response = await page.request.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  return (item.tokens ?? null) as { tokens?: StoredToken[] } | null;
}

async function seed(page: Page, tokens: unknown): Promise<void> {
  await countEveryPage(page.request);
  const written = await page.request.patch(SITE_STYLE, {
    data: { tokens, _overwrite: true },
  });
  expect(written.ok(), `writing the variables: ${written.status()}`).toBe(true);
}

async function openColours(page: Page): Promise<Locator> {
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
  return panel;
}

/** Each named group's name and the colours it lists, as drawn. */
async function listed(panel: Locator): Promise<[string, string[]][]> {
  await openDesignGroups(panel);
  return panel
    .locator("[data-colour-group]")
    .evaluateAll(sections =>
      sections.map(section => [
        (section as HTMLElement).dataset.colourGroup ?? "",
        [...section.querySelectorAll(".nx-vars__row .nx-vars__name")].map(
          name => name.textContent ?? ""
        ),
      ])
    );
}

/**
 * Adds from a group's own row: its form adds nothing until its "Add color",
 * which adds the colour named, in that group.
 */
async function addInto(
  page: Page,
  panel: Locator,
  group: string,
  name: string
) {
  // Read from the page itself: the open form hides the panel from roles, and
  // with it whatever is looked for inside it.
  const rows = page.locator(".nx-vars__row");
  const before = await rows.count();
  await panel
    .getByRole("button", { name: `Add color to ${group}`, exact: true })
    .click();
  const form = page.getByRole("dialog", { name: "Add a color" });
  await expect(form).toBeVisible();
  const field = form.getByLabel("Name", { exact: true });
  await expect(field).toBeFocused();
  await field.fill(name);
  // Nothing added yet: as many rows as before, and no "New color".
  await expect(rows).toHaveCount(before);
  await expect(rows.getByText("New color")).toHaveCount(0);
  await form.getByRole("button", { name: "Add color", exact: true }).click();
  await expect(form).toBeHidden();
}

test("each group's own Add color adds at its end, kept across a reload", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const before = await storedTokens(page);
  try {
    await seed(page, SEEDED);
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditorWith(page, NODES, "add-text");
    let panel = await openColours(page);
    const groups = (await listed(panel)).map(([name]) => name);
    expect(groups.length).toBeGreaterThanOrEqual(3);
    const picks = [
      groups[0] ?? "",
      groups[Math.floor(groups.length / 2)] ?? "",
      groups[groups.length - 1] ?? "",
    ];
    for (const [at, group] of picks.entries()) {
      await addInto(page, panel, group, `Added ${String(at + 1)}`);
      await expect
        .poll(async () =>
          (await listed(panel)).find(([name]) => name === group)?.[1].at(-1)
        )
        .toBe(`Added ${String(at + 1)}`);
    }
    await page.reload();
    panel = await openColours(page);
    const after = await listed(panel);
    for (const [at, group] of picks.entries()) {
      expect(after.find(([name]) => name === group)?.[1].at(-1)).toBe(
        `Added ${String(at + 1)}`
      );
    }
  } finally {
    await seed(page, before ?? { tokens: [] });
  }
});

test("the pinned Add color files the colour in no group, shows it selected, and one Undo takes it back", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const before = await storedTokens(page);
  try {
    await seed(page, SEEDED);
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditorWith(page, NODES, "add-text");
    const panel = await openColours(page);
    await panel.getByRole("button", { name: "Add color", exact: true }).click();
    const form = page.getByRole("dialog", { name: "Add a color" });
    await expect(form).toBeVisible();
    // Its title, Name, Color, Cancel and Add color: no preview, no group
    // menu, no dark switch.
    await expect(form.getByText("New color", { exact: true })).toBeVisible();
    await expect(form.getByRole("combobox")).toHaveCount(0);
    await expect(form.getByRole("switch")).toHaveCount(0);
    await expect(form.getByLabel("Color", { exact: true })).toBeVisible();
    await form.getByLabel("Name", { exact: true }).fill("Pinned");
    // The contrast is one badge naming the pair it checked; its whole table
    // opens on hover and stays once the pointer has left it.
    const badge = form.getByRole("button", { name: /^Contrast/ });
    await expect(badge).toContainText(/Text on (Page background|this color)/);
    await badge.hover();
    const contrast = page.getByRole("dialog", { name: "Contrast" });
    await expect(contrast).toContainText("On background");
    await form.getByText("New color", { exact: true }).hover();
    await page.waitForTimeout(500);
    await expect(contrast).toBeVisible();
    // Inside the badge's box the color's value is still whole.
    expect(
      await form
        .getByLabel("Color", { exact: true })
        .evaluate(input => input.scrollWidth <= input.clientWidth)
    ).toBe(true);
    await page.keyboard.press("Escape");
    await expect(contrast).toBeHidden();
    await expect(form).toBeVisible();
    await form.getByRole("button", { name: "Add color", exact: true }).click();
    await expect(form).toBeHidden();
    // Shown selected: its own editor open beside its row, which keeps its
    // ⋯ and so Move to group….
    const own = page.getByRole("dialog", { name: "Edit Pinned" });
    await expect(own).toBeVisible();
    await expect(own.getByLabel("Light", { exact: true })).toBeVisible();
    // From the page itself: its open editor hides the panel from roles.
    const row = page.locator('[data-variable-key="color.pinned"]');
    await expect(row).toHaveAttribute("data-open");
    await expect
      .poll(async () => {
        const token = (await storedTokens(page))?.tokens?.find(
          each => each.label === "Pinned"
        );
        return token === undefined ? "missing" : (token.group ?? "no group");
      })
      .toBe("no group");
    await page.keyboard.press("Escape");
    await expect(own).toBeHidden();
    // Listed last with the colours no group names, "Colors", which comes
    // first: not in the last group.
    await expect
      .poll(async () => {
        const [name, names] = (await listed(panel))[0] ?? ["", []];
        return [name, names.at(-1)];
      })
      .toEqual(["Colors", "Pinned"]);
    // One step: the colour is gone after a single Undo.
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect
      .poll(async () => (await listed(panel)).flatMap(([, names]) => names))
      .not.toContain("Pinned");
  } finally {
    await seed(page, before ?? { tokens: [] });
  }
});

test("the pinned Add color works from the keyboard alone", async ({ page }) => {
  test.setTimeout(300_000);
  const before = await storedTokens(page);
  try {
    await seed(page, SEEDED);
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditorWith(page, NODES, "add-text");
    const panel = await openColours(page);
    const pinned = panel.getByRole("button", {
      name: "Add color",
      exact: true,
    });
    await pinned.focus();
    // Closed with Escape, focus is back on Add color, ready to open it again.
    await page.keyboard.press("Enter");
    const editor = page.getByRole("dialog", { name: "Add a color" });
    await expect(editor).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(editor).toBeHidden();
    await expect(pinned).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(editor).toBeVisible();
    const name = editor.getByLabel("Name", { exact: true });
    await expect(name).toBeFocused();
    await page.keyboard.type("Keys");
    const add = editor.getByRole("button", { name: "Add color", exact: true });
    for (let step = 0; step < 20; step += 1) {
      if (await add.evaluate(button => button === document.activeElement))
        break;
      await page.keyboard.press("Tab");
    }
    await expect(add).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(editor).toBeHidden();
    // Its own editor opens with the focus, and Escape closes it onto its row.
    const own = page.getByRole("dialog", { name: "Edit Keys" });
    await expect(own).toBeVisible();
    await expect(own.locator(":focus")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(own).toBeHidden();
    await expect(
      panel.locator('[data-variable-key="color.keys"]')
    ).toBeFocused();
    await expect
      .poll(async () => (await listed(panel)).flatMap(([, names]) => names))
      .toContain("Keys");
  } finally {
    await seed(page, before ?? { tokens: [] });
  }
});
