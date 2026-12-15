/**
 * Pasting a whole list of colors in the browser.
 *
 * - Twenty lines pasted into a new group land there in the pasted order, as
 *   one change: a single Undo of the editor puts the kit back as it was.
 * - From the keyboard alone: "Paste colors…" in the Colors tab's foot, the
 *   text, the group, and "Add N colors".
 * - "Paste colors…" in the Design ⋯ menu opens the same box.
 * - The box passes the accessibility scan in the admin's light and dark.
 * - A role that may read Design but not change it is offered no Paste
 *   colors, and the write a paste makes refuses it.
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { openEditorWith } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { openDesignGroups } from "./support/design-groups";
import {
  PAGE_EDITOR_PERMISSIONS,
  signInAsLimitedUser,
} from "./support/limited-user";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { countEveryPage, writeHeaders } from "./support/usage-count";

test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const PAGES = "/admin/api/collections/pages/entries";
const NODES = [
  {
    id: "paste-text",
    type: "core/text",
    version: 1,
    props: { text: "A page beside the colors" },
  },
];

/** A kit with two groups, so "Put new colors in:" has a choice. */
const SEEDED = {
  tokens: [
    {
      name: "color.sun",
      label: "Sun",
      kind: "color",
      group: "Warm",
      values: { light: "#f59e0b" },
    },
    {
      name: "color.sea",
      label: "Sea",
      kind: "color",
      group: "Cool",
      values: { light: "#0ea5e9" },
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

/** Each named group's name and the colors it lists, as drawn. */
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

/** Twenty lines in the agreed forms, each named, in a known order. */
const TWENTY = Array.from({ length: 20 }, (_, at) => {
  const n = String(at + 1).padStart(2, "0");
  const hex = (at * 12 + 16).toString(16).padStart(2, "0");
  const forms = [
    `Tone ${n} #${hex}${hex}a0`,
    `Tone ${n}: #${hex}a0${hex}`,
    `--tone-${n}: #a0${hex}${hex};`,
    `tone-${n} = rgb(${String(at * 12 + 16)} 120 200)`,
  ];
  return forms[at % forms.length] ?? "";
});
const TWENTY_NAMES = TWENTY.map((_, at) => {
  const n = String(at + 1).padStart(2, "0");
  return at % 4 < 2 ? `Tone ${n}` : `tone-${n}`;
});

test("twenty pasted lines land in a new group in order, and one Undo puts the kit back", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const before = await storedTokens(page);
  try {
    await seed(page, SEEDED);
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditorWith(page, NODES, "paste-text");
    const panel = await openColours(page);
    const kit = await listed(panel);

    await panel.getByRole("button", { name: "Paste colors…" }).click();
    const box = page.getByRole("dialog", { name: "Paste colors" });
    await expect(box).toBeVisible();
    await box
      .getByLabel("One color per line", { exact: true })
      .fill([...TWENTY, "not a color"].join("\n"));
    await expect(box.getByText("21 lines read")).toBeVisible();
    await expect(box.getByText("Can't read this line")).toBeVisible();
    await box.getByRole("combobox", { name: "Put new colors in:" }).click();
    await page.getByRole("option", { name: "New group…" }).click();
    await box.getByRole("textbox", { name: "Group name" }).fill("Tones");
    await box.getByRole("button", { name: "Add 20 colors" }).click();
    await expect(box).toBeHidden();

    await expect
      .poll(async () => (await listed(panel)).find(([g]) => g === "Tones")?.[1])
      .toEqual(TWENTY_NAMES);
    await expect
      .poll(async () =>
        (await storedTokens(page))?.tokens
          ?.filter(token => token.group === "Tones")
          .map(token => token.label)
      )
      .toEqual(TWENTY_NAMES);

    // One step: the editor's Undo (not the toast's) takes all twenty back.
    await page.locator('button[aria-label="Undo"]').click();
    await expect.poll(async () => listed(panel)).toEqual(kit);
    await expect
      .poll(async () =>
        (await storedTokens(page))?.tokens?.map(token => token.name)
      )
      .toEqual(SEEDED.tokens.map(token => token.name));
  } finally {
    await seed(page, before ?? { tokens: [] });
  }
});

test("pastes colors from the keyboard alone, and from the Design menu", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const before = await storedTokens(page);
  try {
    await seed(page, SEEDED);
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditorWith(page, NODES, "paste-text");
    const panel = await openColours(page);
    const paste = panel.getByRole("button", { name: "Paste colors…" });
    const box = page.getByRole("dialog", { name: "Paste colors" });

    // Escape closes it, adding nothing, with focus back on its button.
    await paste.focus();
    await page.keyboard.press("Enter");
    await expect(box).toBeVisible();
    const text = box.getByLabel("One color per line", { exact: true });
    await expect(text).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(box).toBeHidden();
    await expect(paste).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(text).toBeFocused();
    await page.keyboard.type("Keys one #112233");
    await page.keyboard.press("Enter");
    await page.keyboard.type("#445566");
    const add = box.getByRole("button", { name: "Add 2 colors" });
    for (let step = 0; step < 30; step += 1) {
      if (await add.evaluate(button => button === document.activeElement))
        break;
      await page.keyboard.press("Tab");
    }
    await expect(add).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(box).toBeHidden();
    await expect
      .poll(async () => (await listed(panel)).flatMap(([, names]) => names))
      .toEqual(expect.arrayContaining(["Keys one", "Color 1"]));

    // The Design menu opens the same box.
    await page.getByRole("button", { name: "More design actions" }).click();
    await page.getByRole("menuitem", { name: "Paste colors…" }).click();
    await expect(box).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(box).toBeHidden();
  } finally {
    await seed(page, before ?? { tokens: [] });
  }
});

test("the Paste colors box passes the accessibility scan in light and dark", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const before = await storedTokens(page);
  try {
    await seed(page, SEEDED);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openEditorWith(page, NODES, "paste-text");
    const panel = await openColours(page);
    await panel.getByRole("button", { name: "Paste colors…" }).click();
    const box = page.getByRole("dialog", { name: "Paste colors" });
    // Every kind of line: new, an update and one it can't read.
    await box
      .getByLabel("One color per line", { exact: true })
      .fill("Fresh #123456\nSun #ffcc00\nnot a color");
    await expect(box.getByText("Updates Sun")).toBeVisible();
    await expectNoAxeViolations(page, { include: ".nx-paste" });
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    try {
      await expectNoAxeViolations(page, { include: ".nx-paste" });
    } finally {
      await page.evaluate(() =>
        document.documentElement.classList.remove("dark")
      );
    }
    await page.keyboard.press("Escape");
  } finally {
    await seed(page, before ?? { tokens: [] });
  }
});

test("a role that may read Design but not change it is offered no Paste colors, and the write refuses it", async ({
  browser,
  page,
}) => {
  test.setTimeout(180_000);
  const baseURL = test.info().project.use.baseURL ?? "";
  const before = await storedTokens(page);
  const reader = await signInAsLimitedUser(browser, page.request, baseURL, [
    "read-pages",
    "update-pages",
    ...PAGE_EDITOR_PERMISSIONS,
    "read-components",
    "read-site-style",
  ]);
  let created: string | undefined;
  try {
    await seed(page, SEEDED);
    const made = await page.request.post(PAGES, {
      data: {
        title: "Paste colors read-only",
        slug: `paste-colors-read-only-${String(Date.now())}`,
        content: { formatVersion: 1, kind: "page", nodes: NODES },
      },
    });
    expect(made.ok(), await made.text()).toBe(true);
    created = ((await made.json()) as { item: { id: string } }).item.id;
    const view = await reader.context.newPage();
    await view.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(
      view,
      `/collections/pages/${created}/builder?field=content`
    );
    await expect(view.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 30_000,
    });
    const panel = await openColours(view);
    await expect(panel.getByText("Sun", { exact: true })).toBeVisible();
    await expect(
      view.getByRole("button", { name: "Paste colors…" })
    ).toHaveCount(0);
    await view.getByRole("button", { name: "More design actions" }).click();
    await expect(view.getByRole("menu")).toBeVisible();
    await expect(
      view.getByRole("menuitem", { name: "Paste colors…" })
    ).toHaveCount(0);
    await view.keyboard.press("Escape");

    // The write a paste makes: the kit with new colors added.
    const refused = await reader.context.request.patch(SITE_STYLE, {
      headers: await writeHeaders(reader.context.request),
      data: {
        tokens: {
          tokens: [
            ...SEEDED.tokens,
            {
              name: "color.pasted",
              label: "Pasted",
              kind: "color",
              group: "Warm",
              values: { light: "#123456" },
            },
          ],
        },
        _overwrite: true,
      },
    });
    expect(refused.status(), await refused.text()).toBe(403);
    expect(
      (await storedTokens(page))?.tokens?.map(token => token.name)
    ).toEqual(SEEDED.tokens.map(token => token.name));
  } finally {
    if (created !== undefined) await page.request.delete(`${PAGES}/${created}`);
    await reader.context.close();
    await seed(page, before ?? { tokens: [] });
  }
});
