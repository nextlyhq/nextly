/**
 * Pictures of a header and of a saved section, in the real editor, hold no
 * link inside a link.
 *
 * The Pages panel's header & footer rows are links, and the Add panel's saved
 * section tiles are options an author picks; each holds a small picture drawn
 * by the canvas's renderer, whose buttons are links. Drawn as they are, those
 * links nest inside the row: invalid HTML, and React's nesting error. So the
 * pictures draw them as plain text.
 *
 * What each step asserts, and the broken version it rules out:
 *
 * - The Pages panel's sets are drawn, and the admin's document holds no link
 *   or control inside a link. A picture drawing the header's real links
 *   fails here.
 * - A saved section holding a linked button is drawn in its tile with the
 *   button's words, and the tile holds no link or button. A picture that
 *   dropped the button instead of drawing it as text fails on the words.
 * - The console reports no nesting or hydration error on either.
 *
 * The run seeds its own page and section, named uniquely, and deletes the
 * section after, so no later spec's Saved sections tab lists it.
 *
 * @module tests/builder-pictures-plain-links
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

const PAGES = "/admin/api/collections/pages/entries";
const PATTERNS = "/admin/api/collections/patterns/entries";

/** What React or the browser says when one element is nested in a wrong one. */
const NESTING = /cannot be a descendant of|cannot contain a nested|hydrat/i;

function stamp(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function created(
  page: Page,
  url: string,
  data: Record<string, unknown>
): Promise<string> {
  const answer = await page.request.post(url, { data });
  expect(answer.ok(), `seeding ${url}: ${answer.status()}`).toBe(true);
  return ((await answer.json()) as { item: { id: string } }).item.id;
}

function railButton(page: Page, name: string): Locator {
  return page
    .getByRole("navigation", { name: "Editor panels" })
    .getByRole("button", { name, exact: true });
}

async function openPanel(page: Page, name: string): Promise<void> {
  const button = railButton(page, name);
  if ((await button.getAttribute("aria-pressed")) !== "true") {
    await button.click();
  }
  await expect(button).toHaveAttribute("aria-pressed", "true");
}

/** Every link or control inside a link, in the admin's own document. */
function nestedControls(page: Page): Locator {
  return page.locator(
    "a a, a button, a input, a select, a textarea, [role='option'] a, [role='option'] button"
  );
}

/**
 * Where a picture's plain copy differs from the drawing it was made from,
 * element by element: their layout boxes (offsets, which a picture's scale
 * does not change) and the look a link's or a button's tag gives it. Both are
 * laid out at the same width, so a copy that looks the same differs nowhere.
 */
async function differencesFromDrawing(picture: Locator): Promise<string[]> {
  return picture.evaluate(frame => {
    const id = frame.getAttribute("data-nx-picture");
    const source = frame.ownerDocument.querySelector(
      `[data-nx-picture-source="${id}"]`
    );
    const copy = frame.querySelector(".nx-picture__page");
    const drawn = source?.querySelector(".nx-picture__page");
    if (copy === null || drawn === null || drawn === undefined) {
      return ["no copy or no drawing to compare"];
    }
    // The drawing's sheets style the copy from where they are and are left
    // out of it, so both sides are compared without them.
    const drawnElements = (root: Element) =>
      [...root.querySelectorAll<HTMLElement>("*")].filter(
        element => !element.matches('style, link[rel="stylesheet"]')
      );
    const copies = drawnElements(copy);
    const originals = drawnElements(drawn);
    if (copies.length !== originals.length) {
      return [`${copies.length} elements copied of ${originals.length}`];
    }
    const view = frame.ownerDocument.defaultView;
    const looks = [
      "color",
      "background-color",
      "font-size",
      "font-weight",
      "text-decoration-line",
      "display",
    ];
    const found: string[] = [];
    originals.forEach((original, index) => {
      const copied = copies[index];
      if (copied === undefined || view === null) return;
      const box = (element: HTMLElement) =>
        [
          element.offsetLeft,
          element.offsetTop,
          element.offsetWidth,
          element.offsetHeight,
        ].join(",");
      if (box(original) !== box(copied)) {
        found.push(`${original.tagName} ${box(original)} → ${box(copied)}`);
      }
      const was = view.getComputedStyle(original);
      const is = view.getComputedStyle(copied);
      for (const look of looks) {
        const before = was.getPropertyValue(look);
        const after = is.getPropertyValue(look);
        if (before !== after) {
          found.push(`${original.tagName} ${look}: ${before} → ${after}`);
        }
      }
    });
    return found;
  });
}

test.describe("pictures drawn inside a link or an option", () => {
  test.describe.configure({ timeout: 180_000 });

  test("hold no link or control, keep the words, and log no nesting error", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("console", message => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", error => errors.push(error.message));

    const t = stamp();
    const title = `Linked section ${t}`;
    const sectionId = await created(page, PATTERNS, {
      title,
      slug: `linked-section-${t}`,
      granularity: "section",
      status: "published",
      content: {
        formatVersion: 1,
        kind: "pattern",
        nodes: [
          {
            id: "00000000-0000-4000-8000-0000000c4001",
            type: "core/button",
            version: 1,
            props: { label: "Book a visit", href: "/book" },
          },
        ],
      },
    });
    // Inside the cleanup's reach from here on: a page that fails to seed
    // still leaves the section deleted.
    let pageId: string | undefined;
    let embedId: string | undefined;
    const embedTitle = `Video section ${t}`;
    try {
      pageId = await created(page, PAGES, {
        title: `Plain links ${t}`,
        slug: `plain-links-${t}`,
        status: "draft",
        content: { formatVersion: 1, kind: "page", nodes: [] },
      });
      await gotoAdmin(
        page,
        `/collections/pages/${pageId}/builder?field=content`
      );
      await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
        timeout: 60_000,
      });

      // The Pages panel: its header & footer rows are links around pictures.
      await openPanel(page, "Pages");
      const sets = page.getByRole("list", { name: "Headers & footers" });
      // The site default's row, the starter header with its links and
      // buttons: other specs' sets sort before it, some holding a heading
      // alone.
      const picture = sets
        .getByRole("listitem")
        .filter({ has: page.getByRole("link", { name: /^Site default/ }) })
        .locator('.nx-picture[data-drawn="true"]');
      await expect(picture).toBeVisible({ timeout: 30_000 });
      // The header's drawing holds a link or a button once its blocks have
      // settled (a button's link to an entry is read after it is drawn): so
      // "no control in the row" below is the copy's doing, not a header with
      // nothing to draw. Then the row holds none, and the copy looks as the
      // settled drawing does.
      await expect
        .poll(
          () =>
            picture.evaluate(frame => {
              const id = frame.getAttribute("data-nx-picture");
              return frame.ownerDocument.querySelectorAll(
                `[data-nx-picture-source="${id}"] :is(a, button)`
              ).length;
            }),
          { timeout: 15_000 }
        )
        .toBeGreaterThan(0);
      await expect(nestedControls(page)).toHaveCount(0);
      await expect
        .poll(() => differencesFromDrawing(picture), { timeout: 5_000 })
        .toEqual([]);

      // The Add panel's saved sections: options around pictures.
      await openPanel(page, "Add");
      await page.getByRole("tab", { name: "Saved sections" }).click();
      const tile = page.getByRole("option", {
        name: `${title}, Copy`,
        exact: true,
      });
      await tile.scrollIntoViewIfNeeded();
      const drawn = tile.locator(
        '.nx-picture[data-drawn="true"] .nx-picture__page'
      );
      await expect(drawn).toBeVisible({ timeout: 30_000 });
      await expect(drawn).toContainText("Book a visit");
      await expect(tile.locator("a, button")).toHaveCount(0);
      expect(
        await differencesFromDrawing(tile.locator(".nx-picture").first())
      ).toEqual([]);
      await expect(nestedControls(page)).toHaveCount(0);

      // A section holding a video: its click-to-load poster is drawn as
      // plain content (its title and provider), with no frame in the copy.
      embedId = await created(page, PATTERNS, {
        title: embedTitle,
        slug: `embed-section-${t}`,
        granularity: "section",
        status: "published",
        content: {
          formatVersion: 1,
          kind: "pattern",
          nodes: [
            {
              id: "00000000-0000-4000-8000-0000000c4002",
              type: "core/embed",
              version: 1,
              props: {
                src: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                title: "Spring tour",
                load: "click",
              },
            },
          ],
        },
      });
      await page.reload();
      await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
        timeout: 60_000,
      });
      await openPanel(page, "Add");
      await page.getByRole("tab", { name: "Saved sections" }).click();
      const video = page.getByRole("option", {
        name: `${embedTitle}, Copy`,
        exact: true,
      });
      await video.scrollIntoViewIfNeeded();
      const poster = video.locator(
        '.nx-picture[data-drawn="true"] .nx-picture__page'
      );
      await expect(poster).toContainText("Spring tour", { timeout: 30_000 });
      await expect(poster).toContainText("YouTube");
      await expect(poster.locator("iframe, a, button")).toHaveCount(0);

      expect(errors.filter(text => NESTING.test(text))).toEqual([]);
    } finally {
      await page.request.delete(`${PATTERNS}/${sectionId}`);
      if (embedId !== undefined) {
        await page.request.delete(`${PATTERNS}/${embedId}`);
      }
      if (pageId !== undefined) {
        await page.request.delete(`${PAGES}/${pageId}`);
      }
    }
  });

  test("copies twenty pictures quickly", async ({ page }) => {
    // What the plain copies cost where many are shown at once: twenty saved
    // sections, each with a linked button, drawn in the Saved sections tab.
    const t = stamp();
    const titles = Array.from(
      { length: 20 },
      (_, index) => `Timed section ${String(index + 1).padStart(2, "0")} ${t}`
    );
    const sectionIds: string[] = [];
    let pageId: string | undefined;
    try {
      for (const [index, title] of titles.entries()) {
        sectionIds.push(
          await created(page, PATTERNS, {
            title,
            slug: `timed-section-${String(index)}-${t}`,
            granularity: "section",
            status: "published",
            content: {
              formatVersion: 1,
              kind: "pattern",
              nodes: [
                {
                  id: `00000000-0000-4000-8000-0000000c5${String(index).padStart(3, "0")}`,
                  type: "core/button",
                  version: 1,
                  props: { label: `Book ${String(index + 1)}`, href: "/book" },
                },
              ],
            },
          })
        );
      }
      pageId = await created(page, PAGES, {
        title: `Timed pictures ${t}`,
        slug: `timed-pictures-${t}`,
        status: "draft",
        content: { formatVersion: 1, kind: "page", nodes: [] },
      });
      await gotoAdmin(
        page,
        `/collections/pages/${pageId}/builder?field=content`
      );
      await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
        timeout: 60_000,
      });
      await openPanel(page, "Add");
      // The browser's own record of long frames, from here on: a measure
      // that exists whether the pictures are copies or not, so a run without
      // them can be compared.
      await page.evaluate(() => {
        const frames: number[] = [];
        Object.assign(window, { nxLongFrames: frames });
        new PerformanceObserver(list => {
          for (const entry of list.getEntries()) frames.push(entry.duration);
        }).observe({ type: "long-animation-frame" });
      });
      // The copies' timings are recorded only where the page asks, and from
      // a clean timeline, before the tab draws any picture.
      await page.evaluate(() => {
        document.documentElement.setAttribute("data-nx-picture-timings", "");
        performance.clearMeasures();
      });
      await page.getByRole("tab", { name: "Saved sections" }).click();
      for (const title of titles) {
        const tile = page.getByRole("option", {
          name: `${title}, Copy`,
          exact: true,
        });
        await tile.scrollIntoViewIfNeeded();
        await expect(
          tile.locator('.nx-picture[data-drawn="true"] .nx-picture__page')
        ).toContainText("Book", { timeout: 30_000 });
      }
      // Each copy's time in all and in its steps: settling the page's
      // pending style and layout (the frame's own work, for the first copy
      // in a frame), cloning the drawing, placing the copy and matching its
      // looks. Copies are grouped by the frame they ran in.
      const copies = await page.evaluate(() => {
        const named = (step: string) =>
          performance.getEntriesByName(`nx-picture-copy${step}`);
        const totals = named("");
        const steps = ["-settle", "-clone", "-insert", "-match"].map(named);
        return totals.map((total, index) => ({
          frame: String(
            (total as PerformanceMeasure).detail?.frame ?? `copy ${index}`
          ),
          total: total.duration,
          settle: steps[0]?.[index]?.duration ?? 0,
          clone: steps[1]?.[index]?.duration ?? 0,
          insert: steps[2]?.[index]?.duration ?? 0,
          match: steps[3]?.[index]?.duration ?? 0,
        }));
      });
      const timings = copies.map(copy => copy.total);
      const own = copies.map(copy => copy.total - copy.settle);
      const frames = new Map<string, typeof copies>();
      for (const copy of copies) {
        frames.set(copy.frame, [...(frames.get(copy.frame) ?? []), copy]);
      }
      const ms = (value: number) => `${value.toFixed(1)} ms`;
      const longestOf = (values: number[]) =>
        values.length === 0 ? 0 : Math.max(...values);
      const perFrame = [...frames.values()].map(
        group =>
          `${String(group.length)} copies: ${ms(group.reduce((sum, copy) => sum + copy.total, 0))} with settles ${group.map(copy => copy.settle.toFixed(1)).join("/")}`
      );
      const longFrames = await page.evaluate(
        () =>
          (window as unknown as { nxLongFrames?: number[] }).nxLongFrames ?? []
      );
      const summary = [
        `long frames ${String(longFrames.length)}, longest ${(longFrames.length === 0 ? 0 : Math.max(...longFrames)).toFixed(1)} ms, all ${longFrames.reduce((sum, value) => sum + value, 0).toFixed(1)} ms`,
        `${String(copies.length)} copies in ${String(frames.size)} frames`,
        `own cost longest ${ms(longestOf(own))}`,
        `steps longest: settle ${ms(longestOf(copies.map(copy => copy.settle)))}, clone ${ms(longestOf(copies.map(copy => copy.clone)))}, insert ${ms(longestOf(copies.map(copy => copy.insert)))}, match ${ms(longestOf(copies.map(copy => copy.match)))}`,
        `all copies ${ms(timings.reduce((sum, value) => sum + value, 0))}`,
        `per frame: ${perFrame.join(" | ")}`,
      ].join("; ");
      const longest = longestOf(own);
      test.info().annotations.push({
        type: "copy timings",
        description: summary,
      });
      console.log(`picture copies — ${summary}`);
      // A baseline is a build whose saved-section pictures do not ask for
      // plain copies (made by editing that one call before the build): it
      // reports the panel's long frames for comparison. The run proves it is
      // one: no tile's picture is a plain copy.
      if (process.env.NEXTLY_E2E_PICTURE_BASELINE === "1") {
        const copied = await page
          .getByRole("option")
          .locator(".nx-picture[data-nx-picture]")
          .count();
        expect(copied, "a baseline build draws no plain copies").toBe(0);
        return;
      }
      expect(timings.length).toBeGreaterThanOrEqual(20);
      // A frame's budget: no copy's own work (settling aside) holds the
      // panel up for longer.
      // Wall-clock time depends on the machine and what else runs on it (CI
      // runs two workers), so the budget is held only where a run asks for
      // it, on a quiet machine; every run reports the numbers.
      if (process.env.NEXTLY_E2E_PICTURE_BUDGET === "1") {
        expect(longest).toBeLessThan(16);
      }
    } finally {
      for (const id of sectionIds) {
        await page.request.delete(`${PATTERNS}/${id}`);
      }
      if (pageId !== undefined) {
        await page.request.delete(`${PAGES}/${pageId}`);
      }
    }
  });
});
