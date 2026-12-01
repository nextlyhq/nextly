/**
 * Importing a kit as people have one, in the editor.
 *
 * A file whose colors sit in groups, named with spaces and capitals, given as
 * hex, `rgb()` and `hsl()` strings, with one color in no group and one value
 * that isn't a color. The preview shows the file's new group, asks where the
 * color without a group goes, and says what would work for the bad value;
 * the group is chosen from the keyboard, the import lands as written, the
 * message about the skipped value stays in the panel until dismissed, and
 * one Undo takes the whole import back. Checked at the panel's narrowest and
 * at a wide window, in light and dark.
 */
import { expect, type Page } from "@playwright/test";

import { openEditorWith } from "./canvas/editor-driver";
import { expectNoAxeViolations } from "./support/axe";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { countEveryPage } from "./support/usage-count";

test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const NODES = [
  {
    id: "import-text",
    type: "core/text",
    version: 1,
    props: { text: "A page beside the Design panel's import" },
  },
];

/** A site with two color groups of its own. */
const SITE = {
  tokens: [
    {
      name: "color.ink",
      label: "Ink",
      kind: "color",
      group: "Basics",
      values: { light: "#111111" },
    },
    {
      name: "color.sun",
      label: "Sun",
      kind: "color",
      group: "Warm",
      values: { light: "#ffcc00" },
    },
  ],
};

/** The kit: grouped colors, names with spaces, string colors, a bad value. */
const KIT = {
  // A group the site doesn't have; "Brand" is one of its built-in groups.
  Kit: {
    "Yellow 50": { $type: "color", $value: "#FFFBE0" },
    "Deep Blue": { $type: "color", $value: "rgb(30 64 175)" },
  },
  "Accent Pink": { $type: "color", $value: "hsl(330 80% 60%)" },
  "bad one": { $type: "color", $value: "not a color" },
};

/** Every color this spec seeds or imports, by name. */
const NAMED = new Set(["Ink", "Sun", "Yellow 50", "Deep Blue", "Accent Pink"]);

const SKIPPED =
  "bad one: “not a color” isn't a color. Use a name like Brand blue and a value like #1E40AF.";

async function storedTokens(page: Page): Promise<unknown> {
  const response = await page.request.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  return item.tokens ?? null;
}

async function seed(page: Page, tokens: unknown): Promise<void> {
  await countEveryPage(page.request);
  const written = await page.request.patch(SITE_STYLE, {
    data: { tokens, _overwrite: true },
  });
  expect(written.ok(), `writing the variables: ${written.status()}`).toBe(true);
}

async function openDesign(page: Page): Promise<void> {
  const panel = page.getByRole("region", { name: "Design panel" });
  await page.getByRole("navigation", { name: "Editor panels" }).waitFor();
  if (!(await panel.isVisible())) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  await expect(panel).toBeVisible();
}

/** Choose the kit through the Design ⋯ menu's import. */
async function importKit(page: Page): Promise<void> {
  const chooser = page.waitForEvent("filechooser");
  await page
    .getByRole("region", { name: "Design panel" })
    .getByRole("button", { name: "More design actions" })
    .click();
  await page.getByRole("menuitem", { name: "Import design tokens…" }).click();
  await (
    await chooser
  ).setFiles({
    name: "kit.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(KIT)),
  });
}

/**
 * axe cannot parse a colour with a missing component, such as the canvas's
 * `oklch(0.95 0 none)`; each is restated with the zero it is drawn with,
 * which changes no pixel, so the scan measures the dialog.
 */
async function spellMissingColourComponents(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const element of document.querySelectorAll<HTMLElement>("*")) {
      const colour = getComputedStyle(element).backgroundColor;
      if (!/\bnone\b/.test(colour)) continue;
      element.style.backgroundColor = colour.replace(/\bnone\b/g, "0");
    }
  });
}

/** The colors this spec names, as label and group, in the order stored. */
async function colours(page: Page): Promise<string[][]> {
  const stored = (await storedTokens(page)) as {
    tokens?: { label?: string; group?: string; kind: string }[];
  } | null;
  return (stored?.tokens ?? [])
    .filter(token => token.kind === "color" && NAMED.has(token.label ?? ""))
    .map(token => [token.label ?? "", token.group ?? ""]);
}

for (const scheme of ["light", "dark"] as const) {
  for (const width of [240, 1440] as const) {
    test(`a grouped kit imports as written, from the keyboard, undone in one step (${scheme}, ${String(width)}px)`, async ({
      page,
    }) => {
      test.setTimeout(240_000);
      const before = await storedTokens(page);
      try {
        await seed(page, SITE);
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({
          width: width === 240 ? 1280 : 1440,
          height: 900,
        });
        await openEditorWith(page, NODES, "import-text");
        await openDesign(page);
        const panel = page.getByRole("region", { name: "Design panel" });
        if (width === 240) {
          // The panel at its narrowest.
          await page
            .getByRole("separator", { name: "Panel and canvas" })
            .focus();
          await page.keyboard.press("Home");
          await expect
            .poll(async () =>
              Math.round((await panel.boundingBox())?.width ?? 0)
            )
            .toBeLessThanOrEqual(240);
        }

        await importKit(page);
        const preview = page.getByRole("dialog", { name: "Import variables" });
        await expect(preview).toBeVisible();
        // The file's group, new to the site, with its colors as written.
        const kit = preview.getByRole("listitem", { name: "Kit" });
        await expect(kit).toContainText("New group");
        await expect(kit).toContainText("Yellow 50, Deep Blue");
        // The question, starting on one of the site's groups (its last),
        // never on "New group…".
        const asked = preview.getByRole("region", {
          name: "Colors without a group",
        });
        await expect(asked).toContainText("Accent Pink");
        const menu = asked.getByRole("combobox", {
          name: "Put colors without a group in:",
        });
        await expect(menu).not.toHaveText("New group…");
        await expect(menu).not.toHaveText("Kit");
        await expect(preview).toContainText(SKIPPED);

        await spellMissingColourComponents(page);
        await expectNoAxeViolations(page, { include: ".nx-vars-import" });
        await page.screenshot({
          path: test
            .info()
            .outputPath(`import-preview-${scheme}-${String(width)}.png`),
        });

        // From the keyboard: open the menu, step to Basics, choose it, then
        // Tab on to Import and press it.
        await menu.focus();
        await page.keyboard.press("Enter");
        const basics = page.getByRole("option", { name: "Basics" });
        await expect(basics).toBeVisible();
        await expect(page.getByRole("option", { name: "Kit" })).toBeVisible();
        await expect(
          page.getByRole("option", { name: "New group…" })
        ).toBeVisible();
        // Step to Basics with the arrows, from wherever the list opened.
        for (let press = 0; press < 20; press += 1) {
          if (await basics.evaluate(o => o === document.activeElement)) break;
          await page.keyboard.press("ArrowUp");
        }
        await expect(basics).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(menu).toHaveText("Basics");
        await expect(menu).toBeFocused();
        const importButton = preview.getByRole("button", {
          name: "Import",
          exact: true,
        });
        for (let press = 0; press < 10; press += 1) {
          if (await importButton.evaluate(b => b === document.activeElement))
            break;
          await page.keyboard.press("Tab");
        }
        await expect(importButton).toBeFocused();
        await page.keyboard.press("Enter");

        // Stored as written: the file's group, names with their capitals and
        // spaces, and the chosen group for the color that had none.
        const imported = [
          ["Ink", "Basics"],
          ["Sun", "Warm"],
          ["Yellow 50", "Kit"],
          ["Deep Blue", "Kit"],
          ["Accent Pink", "Basics"],
        ];
        await expect
          .poll(() => colours(page), { timeout: 20_000 })
          .toEqual(imported);

        // The skipped value stays in the panel until dismissed.
        const notice = panel.getByRole("group", {
          name: "Imported 3 variables. 1 value was skipped:",
        });
        await expect(notice).toContainText(SKIPPED);
        await page.waitForTimeout(6_000);
        await expect(notice).toBeVisible();
        await page.screenshot({
          path: test
            .info()
            .outputPath(`import-notice-${scheme}-${String(width)}.png`),
        });
        await notice.getByRole("button", { name: "Dismiss" }).click();
        await expect(notice).toBeHidden();
        // Focus is back on the menu the import came from.
        await expect(
          panel.getByRole("button", { name: "More design actions" })
        ).toBeFocused();

        // One Undo takes the whole import back.
        await page.getByRole("button", { name: "Undo", exact: true }).click();
        await expect
          .poll(() => colours(page), { timeout: 20_000 })
          .toEqual([
            ["Ink", "Basics"],
            ["Sun", "Warm"],
          ]);
      } finally {
        await seed(page, before);
      }
    });
  }
}

test("a new import clears the last one's message", async ({ page }) => {
  test.setTimeout(180_000);
  const before = await storedTokens(page);
  try {
    await seed(page, SITE);
    await page.setViewportSize({ width: 1280, height: 900 });
    await openEditorWith(page, NODES, "import-text");
    await openDesign(page);
    await importKit(page);
    const preview = page.getByRole("dialog", { name: "Import variables" });
    await preview.getByRole("button", { name: "Import", exact: true }).click();
    const panel = page.getByRole("region", { name: "Design panel" });
    await expect(
      panel.getByRole("group").filter({ hasText: SKIPPED })
    ).toBeVisible();

    // Choosing Import again starts a new import: the message goes.
    await importKit(page);
    await expect(
      panel.getByRole("group").filter({ hasText: SKIPPED })
    ).toBeHidden();
    await expect(preview).toBeVisible();
    await preview.getByRole("button", { name: "Cancel" }).click();
  } finally {
    await seed(page, before);
  }
});
