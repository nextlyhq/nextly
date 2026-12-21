/**
 * A value still being typed in the block settings panel is kept by every
 * action that reads the page, with focus still in the field:
 *
 * 1. Save from the keyboard (`mod` is Control in the suite's browser) saves
 *    what the field shows: a Form field's label, which the field writes when
 *    it is left, and a Heading's text, which it writes as it is typed. Focus
 *    stays in the field.
 * 2. On a published page, the first letter typed shows the page as having
 *    unsaved work, on Save, with focus still in the field; Publish then
 *    publishes what the field shows.
 * 3. Preview previews what the field shows.
 * 4. Save and Publish take a press straight from the field as people make one,
 *    held for a moment, wherever on the button it lands; one that lands where
 *    another control stood until just before is ignored. From a field that
 *    tells of its edit only as it is left, neither does the other's work.
 * 5. Opening another page from the Pages panel asks about the unsaved work,
 *    and Keep Editing comes back to the value as typed.
 *
 * @module builder-typed-value-kept.spec
 */
import {
  expect,
  type APIRequestContext,
  type JSHandle,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";

import { block, clickBlock, selection } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { openPanelSection } from "./support/builder-chrome";
import { storedPageNodes, storedWords } from "./support/stored-page";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const HEADING = "00000000-0000-4000-8000-00000000c731";
const FORM = "00000000-0000-4000-8000-00000000c732";

// The Form first: a selected block's toolbar and the Form's own notice sit
// above it, where they would cover a Heading drawn there.
const NODES = [
  {
    id: FORM,
    type: "core/form",
    version: 2,
    props: {
      method: "post",
      submitText: "Send",
      fields: [{ label: "Name", name: "name", type: "text", required: true }],
    },
  },
  {
    id: HEADING,
    type: "core/heading",
    version: 1,
    props: { text: "Typed heading", level: "h2" },
  },
];

/**
 * A page of its own holding the Heading and the Form, with its address and
 * its title, which is this attempt's alone: a page an earlier attempt left
 * behind has another.
 */
async function createPage(
  request: APIRequestContext,
  title: string,
  status: "draft" | "published"
): Promise<{ id: string; slug: string; title: string }> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const slug = `typed-kept-${stamp}`;
  const stamped = `${title} ${stamp}`;
  const created = await request.post(ENTRIES, {
    data: {
      title: stamped,
      slug,
      status,
      content: { formatVersion: 1, kind: "page", nodes: NODES },
    },
  });
  expect(created.ok(), `creating a page: ${created.status()}`).toBe(true);
  const body = (await created.json()) as { item: { id: string } };
  return { id: body.item.id, slug, title: stamped };
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(await block(page, HEADING)).toBeVisible({ timeout: 60_000 });
}

const bar = (page: Page): Locator => page.locator('[data-topbar="end"]');
const saveButton = (page: Page): Locator =>
  bar(page).locator('[data-action="save"]');
const inspector = (page: Page): Locator => page.getByTestId("inspector");

async function select(page: Page, id: string): Promise<void> {
  await clickBlock(page, id);
  await expect.poll(() => selection(page)).toEqual([id]);
}

/** Type `words` at the end of the Form's first field's label, staying in it. */
async function typeInLabel(page: Page, words: string): Promise<Locator> {
  await select(page, FORM);
  await openPanelSection(page, "Content", "Fields");
  const label = inspector(page).getByLabel("Label", { exact: true });
  const field = inspector(page)
    .getByRole("list", { name: "Fields" })
    .getByRole("button", { name: /^Name/ });
  await expect(field).toBeVisible();
  // Its row folds shut again on a second press.
  if (!(await label.isVisible())) await field.click();
  await label.click();
  await label.press("End");
  await label.pressSequentially(words, { delay: 40 });
  await expect(label).toBeFocused();
  return label;
}

/** Type `words` at the end of the Heading's text, staying in the field. */
async function typeInHeading(page: Page, words: string): Promise<Locator> {
  await select(page, HEADING);
  const text = inspector(page).getByRole("textbox", {
    name: "Text",
    exact: true,
  });
  await text.click();
  await text.press("End");
  await text.pressSequentially(words, { delay: 40 });
  await expect(text).toBeFocused();
  return text;
}

/**
 * Every set of words the bar's button says from now on, each once it changes.
 * Read off the bar, since the button is drawn as another element where its
 * tooltip comes or goes.
 */
function wordsSaid(
  page: Page,
  action: "save" | "publish"
): Promise<JSHandle<string[]>> {
  return bar(page).evaluateHandle((end, name) => {
    const now = () =>
      end.querySelector(`[data-action="${name}"]`)?.textContent ?? "gone";
    const said = [now()];
    new MutationObserver(() => {
      if (said.at(-1) !== now()) said.push(now());
    }).observe(end, { subtree: true, childList: true, characterData: true });
    return said;
  }, action);
}

/** Whether a request writes this page, and not something under its path. */
const isPageWrite = (request: Request, id: string): boolean =>
  new URL(request.url()).pathname.endsWith(`/entries/${id}`) &&
  ["PATCH", "PUT"].includes(request.method());

/** The write of this page, once it is stored. */
function pageWrite(page: Page, id: string) {
  return page.waitForResponse(
    response => isPageWrite(response.request(), id) && response.ok(),
    { timeout: 30_000 }
  );
}

/** Every write of this page from now on. */
function writesOf(page: Page, id: string): Request[] {
  const writes: Request[] = [];
  page.on("request", request => {
    if (isPageWrite(request, id)) writes.push(request);
  });
  return writes;
}

const statusOf = (write: Request): string | undefined =>
  (write.postDataJSON() as { status?: string }).status;

const button = (page: Page, action: "save" | "publish"): Locator =>
  bar(page).locator(`[data-action="${action}"]`);

/** Publishes what waits, if anything does, so the next edit moves the pair. */
async function published(page: Page): Promise<void> {
  const publish = button(page, "publish");
  if ((await publish.textContent()) !== "Published") await publish.click();
  await expect(publish).toHaveText("Published");
  await expect(bar(page).locator("[data-settling]")).toHaveCount(0);
}

interface Standing {
  box: { x: number; width: number };
  /** When the pair's words last changed, and when the last press was made. */
  times: JSHandle<{ changed: number; pressed: number }>;
}

/** Where a button stands before an edit, and the times of what follows. */
async function standing(
  page: Page,
  action: "save" | "publish"
): Promise<Standing> {
  const box = (await button(page, action).boundingBox())!;
  const times = await bar(page).evaluateHandle(end => {
    const at = { changed: -Infinity, pressed: NaN };
    const pair = () =>
      [...end.querySelectorAll("[data-action]")]
        .map(control => control.textContent)
        .join("|");
    let said = pair();
    new MutationObserver(() => {
      if (pair() === said) return;
      said = pair();
      // What the press itself brings about is no change it is judged by.
      if (Number.isNaN(at.pressed)) at.changed = performance.now();
    }).observe(end, { subtree: true, childList: true, characterData: true });
    window.addEventListener(
      "pointerdown",
      event => {
        if (end.contains(event.target as Node)) at.pressed = event.timeStamp;
      },
      true
    );
    return at;
  });
  return { box, times };
}

/** Presses a part of the button with the mouse, held down for `held` ms. */
async function pressOn(
  page: Page,
  action: "save" | "publish",
  part: "start" | "middle" | "end",
  held: number,
  known?: { x: number; y: number; width: number; height: number }
): Promise<number> {
  const box = known ?? (await button(page, action).boundingBox())!;
  const x =
    box.x + { start: 8, middle: box.width / 2, end: box.width - 8 }[part];
  // The pointer alone: a locator's click would wait for the button.
  await page.mouse.move(x, box.y + box.height / 2);
  await page.mouse.down();
  if (held > 0) await page.waitForTimeout(held);
  await page.mouse.up();
  return x;
}

/**
 * Whether a press at `x` is one the button takes: it stood there before the
 * edit, or had stood still for 600 ms by the time the press was made.
 */
async function pressCounts(stood: Standing, x: number): Promise<boolean> {
  const { changed, pressed } = await stood.times.jsonValue();
  const wasThere = x > stood.box.x && x < stood.box.x + stood.box.width;
  return wasThere || pressed - changed >= 600;
}

/** The Heading's text and the Form's first label, as `nodes` hold them. */
function wordsOf(nodes: readonly Record<string, unknown>[]): {
  heading: unknown;
  label: unknown;
} {
  const props = (id: string) =>
    (nodes.find(node => node.id === id)?.props ?? {}) as Record<
      string,
      unknown
    >;
  const fields = props(FORM).fields as { label?: unknown }[] | undefined;
  return {
    heading: storedWords(props(HEADING).text),
    label: fields?.[0]?.label,
  };
}

/** What the page holds as saved, its working draft laid over it. */
async function savedWords(page: Page, id: string) {
  return wordsOf(await storedPageNodes(page.request, ENTRIES, id));
}

/** What the published row holds, without the working draft. */
async function publishedWords(page: Page, id: string) {
  const response = await page.request.get(
    `${ENTRIES}/${encodeURIComponent(id)}`
  );
  expect(response.ok(), await response.text()).toBe(true);
  const body = (await response.json()) as {
    content?: { nodes?: Record<string, unknown>[] };
  };
  return wordsOf(body.content?.nodes ?? []);
}

test.describe("a value still being typed in the panel", () => {
  test.describe.configure({ timeout: 240_000 });

  test("Save from the keyboard saves what the field shows, and focus stays in it", async ({
    page,
  }) => {
    const { id } = await createPage(page.request, "Typed save", "draft");
    await openBuilder(page, id);

    // A label, which its field writes when it is left.
    const label = await typeInLabel(page, " here");
    let written = pageWrite(page, id);
    await page.keyboard.press("Control+s");
    await written;
    await expect(label).toBeFocused();
    await expect(label).toHaveValue("Name here");
    expect((await savedWords(page, id)).label).toBe("Name here");

    // A Heading's text, which its field writes as it is typed.
    const text = await typeInHeading(page, " kept");
    written = pageWrite(page, id);
    await page.keyboard.press("Control+s");
    await written;
    await expect(text).toBeFocused();
    expect(await savedWords(page, id)).toEqual({
      heading: "Typed heading kept",
      label: "Name here",
    });
  });

  for (const field of ["label", "heading"] as const) {
    test(`one letter in the ${field} field of a published page shows unsaved work at once`, async ({
      page,
    }) => {
      const { id } = await createPage(
        page.request,
        "Typed status",
        "published"
      );
      await openBuilder(page, id);
      await expect(saveButton(page)).toHaveText("Saved");

      const typed =
        field === "label"
          ? await typeInLabel(page, "s")
          : await typeInHeading(page, "s");
      await expect(saveButton(page)).toHaveText("Save");
      await expect(typed).toBeFocused();
      const bar = page.locator("[data-topbar]");
      await expect(bar.getByText("Unsaved changes")).toHaveCount(0);
      await expect(bar.getByText("Modified")).toHaveCount(0);

      // Publish, pressed from the field, publishes what it shows.
      const published = pageWrite(page, id);
      await page.locator('[data-topbar="end"] [data-action="publish"]').click();
      await published;
      const words = await publishedWords(page, id);
      expect(field === "label" ? words.label : words.heading).toBe(
        field === "label" ? "Names" : "Typed headings"
      );
    });
  }

  for (const action of ["publish", "save"] as const) {
    test(`${action} takes a mouse press straight from the field, held as people hold one, wherever on the button it lands`, async ({
      page,
    }) => {
      // Leaving the field is the press's own first half. Between its two
      // halves the button is drawn pressed, a little smaller, and the page
      // writes what the field held.
      const { id } = await createPage(page.request, "Typed press", "published");
      await openBuilder(page, id);
      const writes = writesOf(page, id);
      let typed = "Name";
      for (const when of ["at once", "settled"] as const) {
        for (const part of ["start", "middle", "end"] as const) {
          for (const held of [0, 100, 200]) {
            await test.step(`${when}, ${part}, held ${held} ms`, async () => {
              await published(page);
              const stood = await standing(page, action);
              const letters = typed === "Name" ? " abc" : "abc";
              await typeInLabel(page, letters);
              typed += letters;
              if (when === "settled") {
                await expect(bar(page).locator("[data-settling]")).toHaveCount(
                  0
                );
              }
              const words = await wordsSaid(page, action);
              const before = writes.length;
              const point = await pressOn(page, action, part, held);
              const counts = await pressCounts(stood, point);
              // Nothing but a press that came at once, where something else
              // stood, may be ignored.
              if (when === "settled" || part === "end") {
                expect(counts).toBe(true);
              }
              if (counts) {
                await expect.poll(() => writes.length).toBe(before + 1);
              } else {
                await page.waitForTimeout(700);
                expect(writes.length).toBe(before);
                await pressOn(page, action, part, held);
              }
              await expect(button(page, action)).toHaveText(
                action === "publish" ? "Published" : "Saved"
              );
              // One press, one write: publishing only from Publish.
              expect(writes.slice(before).map(statusOf)).toEqual([
                action === "publish" ? "published" : undefined,
              ]);
              const kept = await (action === "publish"
                ? publishedWords(page, id)
                : savedWords(page, id));
              expect(kept.label).toBe(typed);
              // From its own words to what the press does, nothing between.
              expect((await words.jsonValue()).slice(0, 2)).toEqual(
                action === "publish"
                  ? ["Publish changes", "Publishing…"]
                  : ["Save", "Saving…"]
              );
            });
          }
        }
      }
    });
  }

  test("a press counts on a page kept busy as the field is left, and once its time is over though the page draws that late", async ({
    page,
  }) => {
    const { id } = await createPage(page.request, "Typed busy", "published");
    await openBuilder(page, id);
    const writes = writesOf(page, id);

    // Busy for 300 ms right as the field is left.
    const label = await typeInLabel(page, "s");
    await label.evaluate(field => {
      field.addEventListener(
        "focusout",
        () => {
          const until = performance.now() + 300;
          while (performance.now() < until);
        },
        { once: true }
      );
    });
    await pressOn(page, "publish", "end", 100);
    await expect.poll(() => writes.length).toBe(1);
    await published(page);

    // Busy from before Publish's time is over until after it, so the page
    // hears the press before it can draw that Publish stands still.
    const stood = await standing(page, "publish");
    await bar(page).evaluate(end => {
      new MutationObserver((_, watch) => {
        watch.disconnect();
        setTimeout(() => {
          const until = performance.now() + 600;
          while (performance.now() < until);
        }, 400);
      }).observe(end, { subtree: true, childList: true, characterData: true });
    });
    await typeInLabel(page, "s");
    await page.waitForFunction(
      () =>
        document.querySelector('[data-action="publish"]')?.textContent ===
        "Publish changes"
    );
    const box = (await button(page, "publish").boundingBox())!;
    await page.mouse.move(box.x + 8, box.y + box.height / 2);
    await page.waitForTimeout(650);
    const point = await pressOn(page, "publish", "start", 0, box);
    expect(await pressCounts(stood, point)).toBe(true);
    await expect.poll(() => writes.length).toBe(2);
    expect((await publishedWords(page, id)).label).toBe("Namess");
  });

  for (const action of ["publish", "save"] as const) {
    test(`a held press on ${action}, straight from a field that tells of its edit only as it is left, never does the other`, async ({
      page,
    }) => {
      const { id } = await createPage(page.request, "Typed CSS", "published");
      await openBuilder(page, id);
      const writes = writesOf(page, id);
      await select(page, HEADING);
      await page.getByRole("tab", { name: "Advanced" }).click();
      await openPanelSection(page, "Advanced", "Custom CSS");
      const css = page
        .getByRole("tabpanel", { name: "Advanced" })
        .getByRole("textbox", { name: "Custom CSS" });
      for (const part of ["start", "middle", "end"] as const) {
        await test.step(part, async () => {
          await published(page);
          await css.click();
          await css.press("ControlOrMeta+End");
          await css.pressSequentially("selector{opacity:.9}", { delay: 10 });
          // Nothing tells of the edit yet.
          await expect(button(page, "save")).toHaveText("Saved");
          await expect(button(page, "publish")).toHaveText("Published");
          const before = writes.length;
          await pressOn(page, action, part, 100);
          // Past the moment in which a moved control takes no press.
          await page.waitForTimeout(700);
          const done = writes.slice(before).map(statusOf);
          if (action === "publish") {
            expect(done).toEqual(["published"]);
            await expect(button(page, "publish")).toHaveText("Published");
            return;
          }
          // Publish grows as the box is left and may push Save from under the
          // pointer. Then nothing is sent, and Save says it waits.
          expect(done.filter(status => status !== undefined)).toEqual([]);
          await expect(button(page, "save")).toHaveText(
            done.length === 0 ? "Save" : "Saved"
          );
          await expect(button(page, "publish")).toHaveText("Publish changes");
          test.info().annotations.push({
            type: "save from a silent field",
            description: `${part}: ${done.length} sent`,
          });
        });
      }
    });
  }

  test.describe("by touch", () => {
    test.use({ hasTouch: true });

    test("a tap publishes once, and one that turns into a scroll does nothing", async ({
      page,
    }) => {
      const { id } = await createPage(page.request, "Typed touch", "published");
      await openBuilder(page, id);
      const writes = writesOf(page, id);
      await typeInLabel(page, "s");
      const box = (await button(page, "publish").boundingBox())!;
      const x = box.x + box.width - 8;
      const y = box.y + box.height / 2;

      const touch = await page.context().newCDPSession(page);
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x, y }],
      });
      for (const moved of [20, 60, 120]) {
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x, y: y + moved }],
        });
      }
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await page.waitForTimeout(700);
      expect(writes).toHaveLength(0);
      await expect(button(page, "publish")).toHaveText("Publish changes");

      await page.touchscreen.tap(x, y);
      await expect(button(page, "publish")).toHaveText("Published");
      expect(writes.map(statusOf)).toEqual(["published"]);
      expect((await publishedWords(page, id)).label).toBe("Names");
    });
  });

  test("leaving one field for another keeps both values, and Save stays offered throughout", async ({
    page,
  }) => {
    const { id } = await createPage(page.request, "Typed across", "published");
    await openBuilder(page, id);
    await typeInLabel(page, "s");
    const save = saveButton(page);
    await expect(save).toHaveText("Save");
    const words = await wordsSaid(page, "save");
    await typeInHeading(page, "s");
    expect(await words.jsonValue()).toEqual(["Save"]);

    const written = pageWrite(page, id);
    await page.keyboard.press("Control+s");
    await written;
    expect(await savedWords(page, id)).toEqual({
      heading: "Typed headings",
      label: "Names",
    });
  });

  test("Preview from the field previews what it shows", async ({
    page,
    context,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL!;
    const site = await page.request.patch("/admin/api/general-settings", {
      data: { siteUrl: baseURL },
    });
    expect(site.ok(), `saving the site URL: ${site.status()}`).toBe(true);
    const { id, slug } = await createPage(
      page.request,
      "Typed preview",
      "published"
    );
    await openBuilder(page, id);

    await typeInLabel(page, " previewed");
    const [tab] = await Promise.all([
      context.waitForEvent("page"),
      bar(page).getByRole("button", { name: "Preview", exact: true }).click(),
    ]);
    await expect(tab.getByText("Name previewed")).toBeVisible({
      timeout: 90_000,
    });
    expect(new URL(tab.url()).pathname).toBe(`/${slug}`);
    await tab.close();
  });

  test("opening another page asks first, and Keep Editing keeps the value as typed", async ({
    page,
  }) => {
    const { id } = await createPage(page.request, "Typed switch", "draft");
    const other = await createPage(page.request, "Typed other", "draft");
    await openBuilder(page, id);

    await typeInLabel(page, " switched");
    const panelButton = page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Pages" });
    if ((await panelButton.getAttribute("aria-pressed")) !== "true") {
      await panelButton.click();
    }
    const pages = page.getByRole("region", { name: "Pages" }).first();
    await pages
      .getByRole("textbox", { name: "Search pages" })
      .fill(other.title);
    await pages.getByRole("button", { name: other.title, exact: true }).click();

    const question = page.getByRole("alertdialog", { name: "Unsaved Changes" });
    await expect(question).toBeVisible();
    await question.getByRole("button", { name: "Keep Editing" }).click();
    await expect(question).toBeHidden();
    await expect(page).toHaveURL(
      new RegExp(`/collections/pages/${id}/builder\\?field=content$`)
    );
    expect(page.url()).not.toContain(other.id);
    await expect(await block(page, FORM)).toContainText("Name switched");
  });
});
