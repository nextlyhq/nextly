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
 *
 * And a file from another Nextly site, with a text style and the Site text
 * following it: stored in three writes, it is still one Undo, and it waits as
 * design changes.
 */
import { expect, type Page } from "@playwright/test";

import { openEditorWith } from "./canvas/editor-driver";
import { expectNoAxeViolations } from "./support/axe";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { countEveryPage } from "./support/usage-count";

test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const PLUGIN = "/admin/api/plugins/@nextlyhq/plugin-page-builder";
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

/**
 * A file another Nextly site exported: a color, a text style in that color,
 * and Heading 3 following the style.
 */
const FROM_A_SITE = {
  Kit: { "Yellow 50": { $type: "color", $value: "#FFFBE0" } },
  $extensions: {
    "com.nextlyhq.nextly": {
      site: { siteText: { h3: { textStyle: "e2e-import-lead" } } },
      textStyles: [
        {
          id: "e2e-import-lead",
          slug: "e2e-import-lead",
          label: "Imported lead",
          orderIndex: 900,
          styles: { base: { base: { fontSize: "2.731rem" } } },
        },
      ],
    },
  },
};

/** A stored section, parsed where the database hands it back as text. */
function section<T>(raw: unknown): T | null {
  return ((typeof raw === "string" ? JSON.parse(raw) : raw) ??
    null) as T | null;
}

async function storedStyle(page: Page): Promise<Record<string, unknown>> {
  const response = await page.request.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Record<string, unknown>;
  return (body.item ?? body) as Record<string, unknown>;
}

async function storedTokens(page: Page): Promise<unknown> {
  return (await storedStyle(page)).tokens ?? null;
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

/** Choose a file, the kit unless given, through the Design ⋯ menu's import. */
async function importKit(page: Page, file: unknown = KIT): Promise<void> {
  const chooser = page.waitForEvent("filechooser");
  await page
    .getByRole("region", { name: "Design panel" })
    .getByRole("button", { name: "More design actions" })
    .click();
  await page.getByRole("menuitem", { name: "Import variables…" }).click();
  await (
    await chooser
  ).setFiles({
    name: "kit.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(file)),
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

test("a file with a text style and Site text is undone in one step, and waits as design changes", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const before = await storedStyle(page);
  /** What the import brings, as the site holds it now. */
  const held = async () => {
    const style = await storedStyle(page);
    const tokens = section<{
      tokens?: { label?: string }[];
      siteText?: Record<string, unknown>;
    }>(style.tokens);
    return {
      color: tokens?.tokens?.some(each => each.label === "Yellow 50") ?? false,
      textStyle:
        section<{ id: string }[]>(style.classes)?.some(
          each => each.id === "e2e-import-lead"
        ) ?? false,
      row: JSON.stringify(tokens?.siteText?.h3 ?? null).includes(
        "e2e-import-lead"
      ),
    };
  };
  const nothing = { color: false, textStyle: false, row: false };
  try {
    await seed(page, SITE);
    await page.setViewportSize({ width: 1280, height: 720 });
    await openEditorWith(page, NODES, "import-text");
    await openDesign(page);
    await importKit(page, FROM_A_SITE);
    const preview = page.getByRole("dialog", { name: "Import variables" });
    await expect(
      preview.getByRole("heading", { name: "Text styles" }).locator("..")
    ).toContainText("Imported lead");
    // Looking at the summary stores nothing.
    expect(await held()).toEqual(nothing);

    await preview.getByRole("button", { name: "Import", exact: true }).click();
    await expect
      .poll(held, { timeout: 20_000 })
      .toEqual({ color: true, textStyle: true, row: true });
    // Waiting for "Publish design changes", not on the site's pages yet.
    const read = await page.request.get(`${PLUGIN}/site/style`);
    const { designChanges } = (await read.json()) as {
      designChanges?: { pending?: Record<string, unknown> };
    };
    expect(Object.keys(designChanges?.pending ?? {})).toEqual(
      expect.arrayContaining(["style:e2e-import-lead", "text:h3"])
    );

    // One press, all three writes.
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(held, { timeout: 20_000 }).toEqual(nothing);
  } finally {
    await countEveryPage(page.request);
    const written = await page.request.patch(SITE_STYLE, {
      data: {
        tokens: section(before.tokens),
        classes: section(before.classes) ?? [],
        _overwrite: true,
      },
    });
    expect(written.ok(), `restoring the style: ${written.status()}`).toBe(true);
  }
});
