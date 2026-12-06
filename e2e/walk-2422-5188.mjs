// Scratch capture walk for the editor's Languages button (design-fidelity check).
// Kept out of every commit; delete with the worktree when the check closes.
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";

const BASE = process.env.WALK_BASE ?? "http://localhost:3106";
const OUT =
  process.env.WALK_OUT ?? "C:/Users/Revnix/Desktop/work/nextly-auto/captures-2422/5188";
const EMAIL = "dev@nextly.local";
const PASSWORD = "DevPassword123!";
const AUTHORS = "http://localhost:3106/admin/api/collections/authors/entries";
const LANGUAGES = "http://localhost:3106/admin/api/languages";

mkdirSync(OUT, { recursive: true });
const notes = [];
const shot = (page, name) => page.screenshot({ path: `${OUT}/${name}.png` });
const languagesButton = (page) =>
  page.getByRole("button", { name: /^Languages(,| with|$)/ });

const browser = await chromium.launch();

async function signIn(page) {
  await page.goto(`${BASE}/admin`);
  await page.getByRole("textbox", { name: /email/i }).fill(EMAIL);
  await page.getByRole("textbox", { name: /password/i }).fill(PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page
    .getByRole("textbox", { name: /email/i })
    .waitFor({ state: "hidden", timeout: 30000 });
}

for (const scheme of ["light", "dark"]) {
  const context = await browser.newContext({
    colorScheme: scheme,
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  await signIn(page);

  // An author to edit, published in English.
  const made = await page.request.post(AUTHORS, {
    data: {
      title: `Button walk author ${scheme}`,
      status: "published",
      bio: "Wrote the first published program.",
    },
  });
  if (!made.ok()) throw new Error(`create failed: ${made.status()}`);
  const { item } = await made.json();

  // The entry editor: one Languages button in the title bar, beside History.
  await page.goto(`${BASE}/admin/collections/authors/${item.id}`);
  await page.locator("[data-slot=language-button], [role=button]:has-text(\"Languages\"), h1").first().waitFor({ timeout: 30000 }).catch(() => notes.push("wait missed at " + page.url()));
  await shot(page, `editor-entry-1440-${scheme}`);

  // Its menu: each language with its state and its word.
  await languagesButton(page).click();
  await page.getByRole("menu").waitFor();
  await shot(page, `menu-entry-1440-${scheme}`);
  const rows = await page.getByRole("menuitem").allTextContents();
  notes.push(`menu rows (${scheme}): ${JSON.stringify(rows)}`);
  await page.keyboard.press("Escape");

  // Nine languages: the menu opens a field that narrows them.
  for (const [code, label] of [
    ["fr", "French"],
    ["de", "German"],
    ["it", "Italian"],
    ["ja", "Japanese"],
    ["ko", "Korean"],
    ["pt", "Portuguese"],
    ["nl", "Dutch"],
  ]) {
    const added = await page.request.post(LANGUAGES, {
      data: { kind: "add", code, label },
    });
    if (!added.ok()) notes.push(`add ${code} refused: ${added.status()}`);
  }
  await page.reload();
  await languagesButton(page).click();
  const filter = page.getByRole("searchbox", { name: "Filter languages" });
  if (await filter.isVisible().catch(() => false)) {
    await shot(page, `menu-filter-1440-${scheme}`);
    await filter.fill("span");
    await page.waitForTimeout(200);
    await shot(page, `menu-filter-typed-1440-${scheme}`);
  } else {
    notes.push(`filter not drawn (${scheme})`);
  }
  await page.keyboard.press("Escape");

  // Back to three languages, so the states below read as seeded.
  for (const code of ["fr", "de", "it", "ja", "ko", "pt", "nl"]) {
    await page.request.post(LANGUAGES, { data: { kind: "remove", code } });
  }

  // A Single: the same button in its title bar.
  await page.goto(`${BASE}/admin/singles/announcement`);
  await page.waitForTimeout(1500);
  const singleButton = await languagesButton(page).count();
  notes.push(`single button present (${scheme}): ${singleButton === 1}`);
  await shot(page, `editor-single-1440-${scheme}`);

  // The page builder's bar draws no button (the recorded difference).
  const pagesList = await page.request.get(`${BASE}/admin/api/collections/pages/entries`);
  if (pagesList.ok()) {
    const { items } = await pagesList.json();
    const first = items?.[0];
    if (first?.id !== undefined) {
      await page.goto(`${BASE}/admin/collections/pages/${first.id}/builder`);
      await page.waitForTimeout(3000);
      const inBuilder = await languagesButton(page).count();
      notes.push(`builder button present (${scheme}): ${inBuilder}`);
      await shot(page, `builder-1440-${scheme}`);
    } else {
      notes.push(`no page entries to open the builder with (${scheme})`);
    }
  } else {
    notes.push(`pages list refused: ${pagesList.status()}`);
  }

  // Posts is not translated: no button.
  const posts = await page.request.get(`${BASE}/admin/api/collections/posts/entries`);
  if (posts.ok()) {
    const { items } = await posts.json();
    const first = items?.[0];
    if (first?.id !== undefined) {
      await page.goto(`${BASE}/admin/collections/posts/${first.id}`);
      await page.waitForTimeout(1500);
      const onPosts = await languagesButton(page).count();
      notes.push(`posts button present (${scheme}): ${onPosts}`);
      await shot(page, `editor-posts-1440-${scheme}`);
    }
  }

  // A phone: the bar keeps the word where it fits.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/admin/collections/authors/${item.id}`);
  await page.locator("[data-slot=language-button], [role=button]:has-text(\"Languages\"), h1").first().waitFor({ timeout: 30000 }).catch(() => notes.push("wait missed at " + page.url()));
  await shot(page, `editor-entry-390-${scheme}`);

  // By keyboard: the button takes Tab, Enter opens the menu, the rows take
  // the arrows, Escape closes it.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BASE}/admin/collections/authors/${item.id}`);
  await page.locator("[data-slot=language-button], [role=button]:has-text(\"Languages\"), h1").first().waitFor({ timeout: 30000 }).catch(() => notes.push("wait missed at " + page.url()));
  await page.getByRole("button", { name: /History/ }).focus();
  await page.keyboard.press("Tab");
  const keyboardButton = await languagesButton(page).evaluate(
    node => node === document.activeElement
  );
  notes.push(`button on the keyboard's path: ${keyboardButton}`);
  if (keyboardButton) {
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    try {
      await menu.waitFor({ timeout: 5000 });
      const first = page.getByRole("menuitem").first();
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(200);
      notes.push(
        `menu opens by keyboard, first row reachable: ${await first.evaluate(el => el === document.activeElement || el.contains(document.activeElement))}`
      );
      await page.keyboard.press("Escape");
    } catch {
      notes.push("menu did not open by keyboard");
    }
  }

  await context.close();
}

// One language: the same editor draws no button at all.
{
  const context = await browser.newContext({
    colorScheme: "light",
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  await signIn(page);
  for (const code of ["es", "ar"]) {
    const removed = await page.request.post(LANGUAGES, {
      data: { kind: "remove", code },
    });
    if (!removed.ok()) notes.push(`remove ${code} refused: ${removed.status()}`);
  }
  const made = await page.request.post(AUTHORS, {
    data: { title: "One language walk", status: "published" },
  });
  if (made.ok()) {
    const { item } = await made.json();
    await page.goto(`${BASE}/admin/collections/authors/${item.id}`);
    await page.getByRole("heading", { name: /One language walk/ }).waitFor({ timeout: 30000 }).catch(() => notes.push("one-language heading missed at " + page.url()));
    const none = await languagesButton(page).count();
    notes.push(`one-language button present: ${none}`);
    await shot(page, "editor-one-language-1440-light");
  } else {
    notes.push(`one-language create refused: ${made.status()}`);
  }
  // Leave the site as it was seeded, so a rerun of this walk sees three.
  for (const [code, label, rtl] of [
    ["es", "Spanish", false],
    ["ar", "Arabic", true],
  ]) {
    await page.request.post(LANGUAGES, {
      data: { kind: "add", code, label, ...(rtl ? { rtl: true } : {}) },
    });
  }
  await context.close();
}

await browser.close();
console.log(notes.join("\n"));
console.log(`captures in ${OUT}`);
