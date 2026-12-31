/**
 * Where a font is used, on Settings' Fonts tab the builder's "Manage fonts…"
 * opens, and what follows from it:
 *
 * - the jobs on top and the font's Used cell say it is the Body text font;
 * - Remove asks first, saying it is the Body text font, and Keep keeps it;
 *   for a font the site's variables use, it lists them with what their text
 *   falls back to before it removes anything;
 * - a font that finishes adding asks "Use <font> for: Body / Headings / Both
 *   / Not now": each answer is read off the canvas's paragraph and heading,
 *   and the toast's Undo puts the font back as it was.
 *
 * Fonts are added by upload, which needs no catalogue.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, type Frame, type Page } from "@playwright/test";

import { canvasRoot } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { CANVAS_FRAME } from "./support/canvas-frame";
import {
  askRemove,
  fontJobs,
  fontRow,
  fontUsed,
  manageFonts,
  uploadFont,
} from "./support/fonts-settings";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { countEveryPage } from "./support/usage-count";

// The site's fonts and variables are changed and restored.
test.describe.configure({ lock: [LOCK.siteStyle] });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FONT_FILE = path.join(
  HERE,
  "..",
  "fixtures",
  "fonts",
  "fixture-latin-wght-normal.woff2"
);

const SITE_STYLE = "/admin/api/singles/site-style";
const PAGES = "/admin/api/collections/pages/entries";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;

const TEXTS = {
  heading: "A heading for where fonts are used",
  text: "A paragraph for where fonts are used",
} as const;

const NODES = [
  {
    id: "wu-h2",
    type: "core/heading",
    version: 1,
    props: { text: TEXTS.heading, level: "h2" },
  },
  { id: "wu-text", type: "core/text", version: 1, props: { text: TEXTS.text } },
];

/** Lora, uploaded earlier, served from this site. */
const LORA = {
  family: "Lora",
  weight: "400",
  src: [{ url: "/fonts/e2e-lora-400.woff2", format: "woff2" }],
  source: { kind: "upload" },
};

interface Stored {
  tokens: unknown;
  fonts: unknown;
}

async function stored(page: Page): Promise<Stored> {
  const response = await page.request.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  const parse = (raw: unknown) =>
    (typeof raw === "string" ? JSON.parse(raw) : raw) ?? null;
  return { tokens: parse(item.tokens), fonts: parse(item.fonts) };
}

async function seed(page: Page, style: Stored): Promise<void> {
  await countEveryPage(page.request);
  const written = await page.request.patch(SITE_STYLE, {
    data: { tokens: style.tokens, fonts: style.fonts, _overwrite: true },
  });
  expect(written.ok(), `writing the site style: ${written.status()}`).toBe(
    true
  );
}

let pageId: string | undefined;

/** A page holding one heading and one paragraph, opened in the builder. */
async function openBuilder(page: Page): Promise<Frame> {
  if (pageId === undefined) {
    await gotoAdmin(page, "/");
    const created = await page.request.post(PAGES, {
      data: {
        title: `Where fonts are used ${STAMP}`,
        slug: `fonts-where-used-${STAMP}`,
        status: "published",
        content: { formatVersion: 1, kind: "page", nodes: NODES },
      },
    });
    expect(created.ok(), `seeding the page: ${await created.text()}`).toBe(
      true
    );
    pageId = ((await created.json()) as { item: { id: string } }).item.id;
  }
  await gotoAdmin(page, `/collections/pages/${pageId}/builder?field=content`);
  await expect((await canvasRoot(page)).getByText(TEXTS.text)).toBeVisible({
    timeout: 30_000,
  });
  const handle = await page.locator(CANVAS_FRAME).elementHandle();
  const frame = await handle?.contentFrame();
  if (frame === null || frame === undefined) throw new Error("no canvas frame");
  return frame;
}

/** The family the canvas draws the paragraph and the heading in. */
function canvasFonts(frame: Frame): Promise<{ heading: string; text: string }> {
  return frame.evaluate(texts => {
    const drawn = (text: string): string => {
      const holds = (each: Element) => (each.textContent ?? "").trim() === text;
      const element = [...document.body.querySelectorAll("*")].find(
        each => holds(each) && ![...each.children].some(holds)
      );
      return element === undefined ? "" : getComputedStyle(element).fontFamily;
    };
    return { heading: drawn(texts.heading), text: drawn(texts.text) };
  }, TEXTS);
}

/** Lora as the site's Body font, and a Display variable naming it first. */
function loraTokens(role: "body" | "none"): unknown {
  return {
    tokens: [
      ...(role === "body"
        ? [
            {
              name: "font.body",
              kind: "fontFamily",
              values: { light: '"Lora", serif' },
            },
          ]
        : []),
      {
        name: "font.display",
        label: "Display",
        kind: "fontFamily",
        values: { light: '"Lora", Georgia, serif' },
      },
    ],
    ...(role === "body"
      ? { siteText: { body: { fontFamily: { $token: "font.body" } } } }
      : {}),
  };
}

test("the jobs and the font's Used cell say it is the Body text font", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const before = await stored(page);
  try {
    await seed(page, { tokens: loraTokens("body"), fonts: [LORA] });
    await openBuilder(page);
    const fonts = await manageFonts(page);
    await expect(
      fontJobs(fonts).getByRole("listitem").filter({ hasText: "Body text" })
    ).toContainText("Lora");
    await expect(fontUsed(fonts, "Lora")).toContainText("Body text");
  } finally {
    await seed(page, before);
  }
});

test("Remove asks before removing the Body text font, saying so, and Keep keeps it", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const before = await stored(page);
  try {
    await seed(page, { tokens: loraTokens("body"), fonts: [LORA] });
    await openBuilder(page);
    const fonts = await manageFonts(page);
    const ask = await askRemove(fonts, "Lora");
    await expect(ask).toContainText("It’s used for Body text.");
    await ask.getByRole("button", { name: "Keep" }).click();
    await expect(ask).toHaveCount(0);
    // Nothing was removed.
    await expect(fontRow(fonts, "Lora")).toHaveCount(1);
    expect(JSON.stringify((await stored(page)).fonts)).toContain("Lora");
  } finally {
    await seed(page, before);
  }
});

test("Remove lists the variables using a font and their fallback, then removes it", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const before = await stored(page);
  try {
    await seed(page, { tokens: loraTokens("none"), fonts: [LORA] });
    await openBuilder(page);
    const fonts = await manageFonts(page);
    const confirm = await askRemove(fonts, "Lora");
    await expect(confirm).toContainText("These variables will fall back:");
    await expect(confirm.getByRole("listitem")).toHaveText([
      "Display falls back to “Georgia, serif”",
    ]);
    await confirm.getByRole("button", { name: "Remove Lora" }).click();
    await expect(fontRow(fonts, "Lora")).toHaveCount(0, { timeout: 30_000 });
  } finally {
    await seed(page, before);
  }
});

for (const [answer, sets] of [
  ["Body", { text: true, heading: true }],
  ["Headings", { text: false, heading: true }],
  ["Both", { text: true, heading: true }],
  ["Not now", { text: false, heading: false }],
] as const) {
  test(`a font that finishes adding asks how to use it: ${answer}`, async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const before = await stored(page);
    const family = `Wu ${answer.replace(" ", "")} ${STAMP}`;
    try {
      await seed(page, { tokens: before.tokens, fonts: before.fonts });
      const frame = await openBuilder(page);
      const was = await canvasFonts(frame);
      const fonts = await manageFonts(page);
      const editor = await uploadFont(page, fonts, family, FONT_FILE);
      const asked = editor.getByRole("group", { name: `Use ${family} for:` });
      await expect(asked).toBeVisible();
      await asked.getByRole("button", { name: answer, exact: true }).click();
      await expect(asked).toHaveCount(0);
      // The canvas follows: a heading with no font of its own is drawn in
      // the Body font, so Body reaches it too.
      const drawsIt = (font: string) => font.includes(family);
      await expect
        .poll(async () => drawsIt((await canvasFonts(frame)).text))
        .toBe(sets.text);
      await expect
        .poll(async () => drawsIt((await canvasFonts(frame)).heading))
        .toBe(sets.heading);
      if (answer === "Not now") return;
      const toast = page
        .locator("[data-sonner-toast]")
        .filter({ hasText: `${family} is now your` });
      await expect(toast).toBeVisible();
      await toast.getByRole("button", { name: "Undo" }).click();
      await expect.poll(async () => canvasFonts(frame)).toEqual(was);
    } finally {
      await seed(page, before);
    }
  });
}
