/**
 * The Design panel's newer controls, walked from the keyboard alone, and
 * the same controls withheld from a role that may not change the design.
 *
 * - From the Design rail item: paste five colors through "Paste colors…",
 *   choose three with Shift+Down and move them with "Move to group ▸", make
 *   "Ghost" from Outline through "+ New button style" and "Start from:",
 *   reach "← Back to block editing", then open the Style guide from the
 *   Design header, reach an item, open its editor and close the guide. Each
 *   step that changes the site is undone and redone with the keyboard's
 *   Undo and Redo, read back from the stored site style.
 * - A role that may edit pages and read the design, but not change it, is
 *   offered none of Paste colors, choosing colors, Import variables,
 *   "+ New button style" and "Add the starter spacing and radius". Each is
 *   first shown to a Design manager on the same site, so its absence is the
 *   role's doing.
 *
 * Every other check of these controls (their wording, 240px, the
 * accessibility scans and the refused writes) lives with each control's own
 * spec; this is the one walk across them.
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { emptyHomepage, openEditorWith } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { signInAsLimitedUser } from "./support/limited-user";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { countEveryPage } from "./support/usage-count";

test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const PAGES = "/admin/api/collections/pages/entries";

const NODES = [
  {
    id: "dk-button",
    type: "core/button",
    version: 1,
    props: { label: "Get started" },
  },
];

/** A color the site made, in a group. */
const colour = (slug: string, label: string, group: string, light: string) => ({
  name: `color.${slug}`,
  label,
  group,
  kind: "color",
  values: { light },
});

/** Two groups of the site's own, and no corner sizes. */
const SEEDED = {
  tokens: [
    colour("dk-sun", "Sun", "Warm", "#f59e0b"),
    colour("dk-target", "Target 1", "Target", "#aa3300"),
  ],
};

/** The five pasted lines, each named, one per line. */
const PASTED = ["#112233", "#224466", "#336699", "#4488bb", "#55aadd"].map(
  (hex, at) => `Keys ${String(at + 1)} ${hex}`
);
const PASTED_NAMES = PASTED.map((_, at) => `Keys ${String(at + 1)}`);

type Stored = Record<string, unknown>;

interface StoredToken {
  name: string;
  label?: string;
  group?: string;
}

/** A stored section, parsed where the database hands it back as text. */
function section<T>(raw: unknown): T | undefined {
  return (typeof raw === "string" ? JSON.parse(raw) : raw) as T | undefined;
}

async function stored(api: APIRequestContext): Promise<Stored> {
  const response = await api.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Stored;
  return (body.item ?? body) as Stored;
}

async function storedTokens(api: APIRequestContext): Promise<StoredToken[]> {
  return (
    section<{ tokens?: StoredToken[] }>((await stored(api)).tokens)?.tokens ??
    []
  );
}

/** Each pasted color's group, by its label, or "absent". */
async function pastedGroups(api: APIRequestContext): Promise<string[]> {
  const tokens = await storedTokens(api);
  return PASTED_NAMES.map(
    name =>
      tokens.find(token => token.label === name)?.group ?? "absent"
  );
}

async function storedStyleLabels(api: APIRequestContext): Promise<string[]> {
  const classes = section<Stored[]>((await stored(api)).classes) ?? [];
  return classes.map(entry => String(entry.label));
}

async function seed(page: Page): Promise<void> {
  await countEveryPage(page.request);
  const written = await page.request.patch(SITE_STYLE, {
    data: { tokens: SEEDED, classes: [], _overwrite: true },
  });
  expect(written.ok(), `seeding the site style: ${written.status()}`).toBe(
    true
  );
}

async function restore(page: Page, before: Stored): Promise<void> {
  await emptyHomepage(page);
  const written = await page.request.patch(SITE_STYLE, {
    data: {
      tokens: section(before.tokens) ?? null,
      classes: section(before.classes) ?? [],
      _overwrite: true,
    },
  });
  expect(written.ok(), `restoring the site style: ${written.status()}`).toBe(
    true
  );
}

const isFocused = (target: Locator): Promise<boolean> =>
  target.evaluate(element => element === document.activeElement);

/**
 * Press `key` until `target` has focus, as an author would, failing if it
 * never does: a control the keyboard cannot reach is one a keyboard author
 * cannot use.
 */
async function pressTo(
  page: Page,
  target: Locator,
  key = "Tab",
  limit = 60
): Promise<void> {
  await expect(target).toBeVisible();
  for (let press = 0; press < limit; press += 1) {
    if (await isFocused(target)) return;
    await page.keyboard.press(key);
  }
  await expect(target).toBeFocused();
}

const panelOf = (page: Page): Locator =>
  page.getByRole("region", { name: "Design panel" });

/** A Design tab chosen from the keyboard: onto the tab list, then arrows. */
async function chooseTab(page: Page, name: RegExp): Promise<void> {
  const panel = panelOf(page);
  const selected = panel.getByRole("tab", { selected: true });
  await pressTo(page, selected);
  const tab = panel.getByRole("tab", { name });
  await pressTo(page, tab, "ArrowRight", 6);
  if ((await tab.getAttribute("aria-selected")) !== "true") {
    await page.keyboard.press("Enter");
  }
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/** A Design group opened from the keyboard, by its heading. */
async function openGroupByKeys(
  page: Page,
  scope: Locator,
  name: string
): Promise<void> {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const heading = scope.getByRole("button", {
    name: new RegExp(`^${escaped}, \\d+$`),
  });
  if ((await heading.getAttribute("aria-expanded")) === "true") return;
  await pressTo(page, heading);
  await page.keyboard.press("Enter");
  await expect(heading).toHaveAttribute("aria-expanded", "true");
}

/** A color's row, by the name it shows. */
const row = (panel: Locator, name: string): Locator =>
  panel.getByRole("button", { name: new RegExp(`^${name}(,|\\.| ·|$)`) });

const UNDO = "ControlOrMeta+z";
const REDO = "ControlOrMeta+Shift+z";

test("walks paste, move, a new block style and the Style guide from the keyboard alone, each change undone and redone", async ({
  page,
}) => {
  test.setTimeout(360_000);
  const before = await stored(page.request);
  try {
    await seed(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await openEditorWith(page, NODES, "dk-button");
    const panel = panelOf(page);

    // The Design rail item.
    await pressTo(
      page,
      page
        .getByRole("navigation", { name: "Editor panels" })
        .getByRole("button", { name: "Design", exact: true })
    );
    await page.keyboard.press("Enter");
    await expect(panel).toBeVisible();
    await chooseTab(page, /^Colors/);

    // Paste colors: five lines, added.
    const paste = panel.getByRole("button", { name: "Paste colors…" });
    await pressTo(page, paste);
    await page.keyboard.press("Enter");
    const box = page.getByRole("dialog", { name: "Paste colors" });
    await expect(box).toBeVisible();
    await expect(
      box.getByLabel("One color per line", { exact: true })
    ).toBeFocused();
    for (const [at, line] of PASTED.entries()) {
      if (at > 0) await page.keyboard.press("Enter");
      await page.keyboard.type(line);
    }
    await pressTo(page, box.getByRole("button", { name: "Add 5 colors" }));
    await page.keyboard.press("Enter");
    await expect(box).toBeHidden();
    await expect(paste).toBeFocused();
    await expect
      .poll(() => pastedGroups(page.request))
      .not.toContain("absent");
    const pastedInto = (await pastedGroups(page.request))[0] ?? "";
    expect(await pastedGroups(page.request)).toEqual(
      PASTED_NAMES.map(() => pastedInto)
    );
    // Undo takes all five away; Redo brings all five back.
    await page.keyboard.press(UNDO);
    await expect
      .poll(() => pastedGroups(page.request))
      .toEqual(PASTED_NAMES.map(() => "absent"));
    await page.keyboard.press(REDO);
    await expect
      .poll(() => pastedGroups(page.request))
      .toEqual(PASTED_NAMES.map(() => pastedInto));

    // Choose three with Shift+Down, and move them with "Move to group ▸".
    await openGroupByKeys(page, panel, pastedInto);
    await pressTo(page, row(panel, "Keys 1"));
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    const bar = panel.getByRole("region", { name: "Selected colors" });
    await expect(bar.locator(".nx-colour-selection__count")).toHaveText(
      "3 selected"
    );
    await expect(row(panel, "Keys 3")).toBeFocused();
    await pressTo(page, bar.getByRole("button", { name: "Move to group ▸" }));
    await page.keyboard.press("Enter");
    const target = page
      .getByRole("menu")
      .getByRole("menuitem", { name: "Target", exact: true });
    await pressTo(page, target, "ArrowDown", 10);
    await page.keyboard.press("Enter");
    const moved = [
      "Target",
      "Target",
      "Target",
      pastedInto,
      pastedInto,
    ];
    await expect.poll(() => pastedGroups(page.request)).toEqual(moved);
    // Undo puts the three back; Redo moves them again.
    await page.keyboard.press(UNDO);
    await expect
      .poll(() => pastedGroups(page.request))
      .toEqual(PASTED_NAMES.map(() => pastedInto));
    await page.keyboard.press(REDO);
    await expect.poll(() => pastedGroups(page.request)).toEqual(moved);

    // "+ New button style", named Ghost, started from Outline.
    await chooseTab(page, /^Styles/);
    const blockStyles = page.getByRole("region", { name: "Block styles" });
    await openGroupByKeys(page, blockStyles, "Button");
    const card = blockStyles.getByRole("button", { name: "New button style" });
    await pressTo(page, card);
    await page.keyboard.press("Enter");
    const editor = page.getByRole("dialog", { name: "New button style" });
    const name = editor.getByRole("textbox", { name: "Name" });
    await expect(name).toBeFocused();
    await page.keyboard.type("Ghost");
    await page.keyboard.press("Tab");
    const outline = editor
      .getByRole("group", { name: "Start from:" })
      .getByRole("radio", { name: "Outline", exact: true });
    await pressTo(page, outline, "ArrowDown", 6);
    await expect(outline).toBeChecked();
    await page.keyboard.press("Shift+Tab");
    await expect(name).toBeFocused();
    await page.keyboard.press("Enter");
    const editing = page.getByRole("group", { name: "Editing Ghost" });
    await expect(editing).toBeVisible();
    await expect
      .poll(() => storedStyleLabels(page.request))
      .toContain("Ghost");

    // "← Back to block editing" is reached and pressed.
    await pressTo(
      page,
      editing.getByRole("button", { name: /^Back to block editing/ })
    );
    await page.keyboard.press("Enter");
    await expect(editing).toHaveCount(0);
    // Undo takes Ghost away; Redo makes it again.
    await page.keyboard.press(UNDO);
    await expect
      .poll(() => storedStyleLabels(page.request))
      .not.toContain("Ghost");
    await page.keyboard.press(REDO);
    await expect
      .poll(() => storedStyleLabels(page.request))
      .toContain("Ghost");

    // The Style guide from the Design header: an item reached, its editor
    // opened and put down, then the guide closed, focus back on its button.
    const guideButton = panel.getByRole("button", { name: "Style guide" });
    await pressTo(page, guideButton);
    await page.keyboard.press("Enter");
    const guide = page.getByRole("region", { name: "Style guide" });
    await expect(guide).toBeVisible();
    const kit = page.frameLocator('iframe[title="Style guide"]');
    await expect(
      kit.getByRole("button", { name: /^Keys 1 / }).first()
    ).toBeVisible({ timeout: 20_000 });
    let reached: string | null = null;
    for (let press = 0; press < 20 && reached === null; press += 1) {
      await page.keyboard.press("Tab");
      reached = await kit.locator("body").evaluate(body => {
        const active = body.ownerDocument.activeElement;
        return active?.classList.contains("nx-guide__item") === true
          ? (active.textContent ?? "")
          : null;
      });
    }
    expect(reached, "an item of the guide takes the focus").not.toBeNull();
    await page.keyboard.press("Enter");
    const itemEditor = page.locator('[role="dialog"][data-state="open"]');
    await expect(itemEditor).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(itemEditor).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(guide).toBeHidden();
    await expect(guideButton).toBeFocused();
  } finally {
    await restore(page, before);
  }
});

test("a role that may not change the design is offered none of the newer controls a Design manager is", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const baseURL = test.info().project.use.baseURL ?? "";
  const before = await stored(page.request);
  const reader = await signInAsLimitedUser(browser, page.request, baseURL, [
    "read-pages",
    "update-pages",
    "read-components",
    "read-site-style",
  ]);
  let pageId: string | undefined;
  try {
    await seed(page);
    const created = await page.request.post(PAGES, {
      data: {
        title: "Design read-only",
        slug: `design-read-only-${String(Date.now())}`,
        content: { formatVersion: 1, kind: "page", nodes: NODES },
      },
    });
    expect(created.ok(), await created.text()).toBe(true);
    pageId = ((await created.json()) as { item: { id: string } }).item.id;
    const reviewer = await reader.context.newPage();

    // Each control as a Design manager sees it (`true`), then as the role
    // that may only read the design (`false`).
    for (const [view, offered] of [
      [page, true],
      [reviewer, false],
    ] as const) {
      const who = offered ? "the Design manager" : "the reader";
      const count = offered ? 1 : 0;
      await view.setViewportSize({ width: 1440, height: 900 });
      await gotoAdmin(
        view,
        `/collections/pages/${pageId}/builder?field=content`
      );
      await expect(view.getByRole("region", { name: "Canvas" })).toBeVisible({
        timeout: 30_000,
      });
      const panel = panelOf(view);
      await view
        .getByRole("navigation", { name: "Editor panels" })
        .getByRole("button", { name: "Design", exact: true })
        .click();
      await expect(panel).toBeVisible();

      // Colors: Paste colors, and choosing several.
      await panel.getByRole("tab", { name: /^Colors/ }).click();
      await openGroupByKeys(view, panel, "Warm");
      await openGroupByKeys(view, panel, "Target");
      await expect(
        panel.getByRole("button", { name: "Paste colors…" }),
        who
      ).toHaveCount(count);
      await row(panel, "Sun").focus();
      await view.keyboard.press("Shift+ArrowDown");
      await expect(
        panel.getByRole("region", { name: "Selected colors" }),
        who
      ).toHaveCount(count);
      await view.keyboard.press("Escape");

      // The Design menu: Paste colors and Import variables.
      await panel.getByRole("button", { name: "More design actions" }).click();
      const menu = view.getByRole("menu");
      await expect(menu).toBeVisible();
      for (const item of ["Paste colors…", "Import variables…"]) {
        await expect(
          menu.getByRole("menuitem", { name: item }),
          `${who}: ${item}`
        ).toHaveCount(count);
      }
      // The control on both sides: the menu holds Style guide for each.
      await expect(
        menu.getByRole("menuitem", { name: "Style guide" })
      ).toHaveCount(1);
      await view.keyboard.press("Escape");

      // Spacing: the empty Radius group's one-click add.
      await panel.getByRole("tab", { name: /^Spacing/ }).click();
      await openGroupByKeys(view, panel, "Radius");
      await expect(
        panel.getByRole("button", {
          name: "Add the starter spacing and radius",
        }),
        who
      ).toHaveCount(count);

      // Styles: "+ New button style".
      await panel.getByRole("tab", { name: /^Styles/ }).click();
      const blockStyles = view.getByRole("region", { name: "Block styles" });
      await openGroupByKeys(view, blockStyles, "Button");
      await expect(
        blockStyles.getByRole("button", { name: "New button style" }),
        who
      ).toHaveCount(count);
    }
    // Nothing the walk above did was stored.
    expect(await pastedGroups(page.request)).toEqual(
      PASTED_NAMES.map(() => "absent")
    );
  } finally {
    await reader.context.close();
    if (pageId !== undefined) await page.request.delete(`${PAGES}/${pageId}`);
    await restore(page, before);
  }
});
