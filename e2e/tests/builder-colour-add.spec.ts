/**
 * Adding colours in the browser.
 *
 * - Every named group ends with its own "+ Add color", which opens the one
 *   Add color form started on that group: pressed in the first, a middle
 *   and the last group, nothing is added until the form's "Add color", the
 *   new colour then lands last in that group, and all three are where they
 *   were after a reload.
 * - The pinned "+ Add color" at the tab's foot opens the same form: a name,
 *   a chosen group and "Different color in dark mode" make a colour with a
 *   dark value in that group, its contrast one badge, and one Undo takes it
 *   back.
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
 * Adds from a group's own row: its form, started on that group, adds
 * nothing until its "Add color", which adds the colour named.
 */
async function addInto(
  page: Page,
  panel: Locator,
  group: string,
  name: string
) {
  // Read from the page itself: the open form hides the panel from roles.
  const rows = panel.locator(".nx-vars__row");
  const before = await rows.count();
  await panel
    .getByRole("button", { name: `Add color to ${group}`, exact: true })
    .click();
  const form = page.getByRole("dialog", { name: "Add a color" });
  await expect(form).toBeVisible();
  await expect(form.getByRole("combobox", { name: /^Group, / })).toHaveText(
    group
  );
  const field = form.getByLabel("Name", { exact: true });
  await expect(field).toBeFocused();
  await field.fill(name);
  // Nothing added yet: as many rows as before, and no "New colour".
  await expect(rows).toHaveCount(before);
  await expect(panel.getByText("New colour")).toHaveCount(0);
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

test("the pinned Add color adds to the chosen group with a dark value, and one Undo takes it back", async ({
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
    const editor = page.getByRole("dialog", { name: "Add a color" });
    await expect(editor).toBeVisible();
    await editor.getByLabel("Name", { exact: true }).fill("Pinned");
    await editor.getByRole("combobox", { name: /^Group, / }).click();
    await page.getByRole("option", { name: "Accents", exact: true }).click();
    await editor
      .getByRole("switch", { name: "Different color in dark mode" })
      .click();
    await expect(editor.getByLabel("Dark", { exact: true })).toBeVisible();
    // The contrast is one badge, its details on hover.
    const badge = editor.getByRole("button", { name: /^Contrast/ });
    await expect(badge).toBeVisible();
    await badge.hover();
    await expect(page.getByRole("tooltip")).toContainText("On background");
    await editor
      .getByRole("button", { name: "Add color", exact: true })
      .click();
    await expect(editor).toBeHidden();
    await expect
      .poll(
        async () =>
          (await listed(panel)).find(([name]) => name === "Accents")?.[1]
      )
      .toContain("Pinned");
    await expect
      .poll(async () =>
        (await storedTokens(page))?.tokens?.find(
          token => token.label === "Pinned"
        )
      )
      .toMatchObject({
        group: "Accents",
        values: { dark: expect.any(String) },
      });
    // One step: the colour is gone after a single Undo.
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect
      .poll(
        async () =>
          (await listed(panel)).find(([name]) => name === "Accents")?.[1]
      )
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
    await expect
      .poll(async () => (await listed(panel)).flatMap(([, names]) => names))
      .toContain("Keys");
  } finally {
    await seed(page, before ?? { tokens: [] });
  }
});
