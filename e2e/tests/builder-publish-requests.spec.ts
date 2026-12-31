/**
 * What saving and publishing from the builder asks of the server: one write,
 * at most one read of the entry afterwards, and no media reads, with the
 * canvas left as drawn when the read matches what is on screen. And what it
 * does before sending: no walk of the whole document, since each edit was
 * judged as it was made and the save route judges what it stores.
 *
 * Counted from the press of the top bar's primary button until the editor
 * says the page is saved and the requests it started have settled. The
 * document's lock and the autosave of the working copy are left out: both run
 * on their own schedule, not because of the press.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module tests/builder-publish-requests.spec
 */
import {
  expect,
  type CDPSession,
  type Page,
  type Request,
} from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { canvasBlock, canvasFrame } from "./support/canvas-frame";
import { uploadImage } from "./support/media-upload";
import { replaceWords } from "./support/rich-field";
import { test } from "./support/test";

const PAGES = "/admin/api/collections/pages/entries";
const LEAD = "00000000-0000-4000-8000-0000000c0101";
const IMAGE = "00000000-0000-4000-8000-0000000c0102";

/** A page with a heading and an image, published or a draft. */
async function seed(
  page: Page,
  status: "published" | "draft"
): Promise<{ id: string; imageFile: string }> {
  const run = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
  const media = await uploadImage(page.request, run);
  const created = await page.request.post(PAGES, {
    data: {
      title: `Publish requests ${run}`,
      slug: `publish-requests-${run}`,
      status,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: LEAD,
            type: "core/heading",
            version: 1,
            props: { text: "A page to publish", level: "h2" },
          },
          {
            id: IMAGE,
            type: "core/image",
            version: 1,
            props: { mediaId: media.id, alt: "A swatch" },
          },
        ],
      },
    },
  });
  expect(
    created.ok(),
    `seeding the page: ${created.status()} ${await created.text()}`
  ).toBe(true);
  return {
    id: ((await created.json()) as { item: { id: string } }).item.id,
    imageFile: new URL(media.url, "http://localhost").pathname,
  };
}

/**
 * Every admin API request the page sends once `start` is called, and every
 * fetch of the image's file.
 */
function apiRequests(
  page: Page,
  imageFile: string
): { sent: string[]; imageFetches: string[]; start: () => void } {
  const sent: string[] = [];
  const imageFetches: string[] = [];
  let counting = false;
  page.on("request", (request: Request) => {
    if (!counting) return;
    const url = new URL(request.url());
    if (url.pathname === imageFile) imageFetches.push(url.href);
    if (!url.pathname.startsWith("/admin/api/")) return;
    // Taken and renewed on its own schedule.
    if (url.pathname.endsWith("/document-lock")) return;
    // The working copy's autosave runs a pause after an edit, not on a press.
    if (url.pathname.endsWith("/versions/autosave")) return;
    sent.push(`${request.method()} ${url.pathname}${url.search}`);
  });
  return {
    sent,
    imageFetches,
    start: () => {
      counting = true;
    },
  };
}

/**
 * Resolves once no admin API request has started for a second and every one
 * started from `since` on has finished. Not `networkidle`: a development
 * server holds its reload poll open for seconds at a time, so the page may
 * never go a moment without a request. A request from before `since` that is
 * still open after twenty seconds is a stream the page opened as it loaded,
 * not a read still on its way, so it is not waited for; one started from
 * `since` on always is, so a slow read after the press fails the wait rather
 * than settling it. The poll and the document's lock are left out, as the
 * count leaves them.
 */
function settling(page: Page): (since?: number) => Promise<void> {
  const inFlight = new Map<Request, number>();
  let lastStart = Date.now();
  const counts = (request: Request) => {
    const path = new URL(request.url()).pathname;
    return (
      path.startsWith("/admin/api/") &&
      !path.endsWith("/dev-reload") &&
      !path.endsWith("/document-lock")
    );
  };
  page.on("request", request => {
    if (!counts(request)) return;
    lastStart = Date.now();
    inFlight.set(request, lastStart);
  });
  const done = (request: Request) => inFlight.delete(request);
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  return (since = Number.POSITIVE_INFINITY) =>
    expect
      .poll(
        () => {
          const now = Date.now();
          const open = [...inFlight.values()].filter(
            at => at >= since || now - at < 20_000
          );
          return open.length === 0 && now - lastStart > 1_000;
        },
        {
          timeout: 60_000,
          intervals: [250],
        }
      )
      .toBe(true);
}

/**
 * How many times a function of `name` ran since the last ask, read from the
 * browser's own call counts. Asking resets every count. A function keeps its
 * name only in a development build, which is where this suite runs.
 */
async function callsSince(cdp: CDPSession, name: string): Promise<number> {
  const { result } = (await cdp.send("Profiler.takePreciseCoverage")) as {
    result: {
      functions: { functionName: string; ranges: { count: number }[] }[];
    }[];
  };
  let calls = 0;
  for (const script of result) {
    for (const fn of script.functions) {
      if (fn.functionName === name) calls += fn.ranges[0]?.count ?? 0;
    }
  }
  return calls;
}

/** The engine's whole-document survey, since the last ask. */
const surveysSince = (cdp: CDPSession): Promise<number> =>
  callsSince(cdp, "surveyDocument");

/**
 * Whether the engine's code the browser loaded declares a function of
 * `name`, read from its sources: a function that never ran has no call count
 * to be listed by, so a count of none means something only where this holds.
 */
async function engineDeclares(cdp: CDPSession, name: string): Promise<boolean> {
  const scripts: string[] = [];
  const parsed = (event: { scriptId: string; url: string }) => {
    if (event.url.includes("blocks-engine")) scripts.push(event.scriptId);
  };
  cdp.on("Debugger.scriptParsed", parsed);
  try {
    // Enabling reports every script already loaded, before it answers.
    await cdp.send("Debugger.enable");
    for (const scriptId of scripts) {
      const { scriptSource } = await cdp.send("Debugger.getScriptSource", {
        scriptId,
      });
      if (scriptSource.includes(`function ${name}(`)) return true;
    }
    return false;
  } finally {
    cdp.off("Debugger.scriptParsed", parsed);
    await cdp.send("Debugger.disable");
  }
}

/** Change the lead's text through the sidebar, and leave the field. */
async function editLead(page: Page, text: string): Promise<void> {
  await canvasBlock(page, LEAD).click();
  const field = page
    .getByRole("complementary", { name: "Right panel" })
    .getByRole("textbox", { name: "Text" });
  await replaceWords(field, text);
  await page.keyboard.press("Tab");
  await expect(canvasBlock(page, LEAD)).toHaveText(text);
}

/**
 * Counts the elements the canvas adds or removes from now on: a canvas drawn
 * again from a read of the entry replaces its blocks, and an image replaced
 * loads again. A canvas replaced whole counts too: its own observer would not
 * see that, so the count also asks whether the canvas drawn now is still the
 * one being watched.
 */
async function watchCanvas(page: Page): Promise<() => Promise<number>> {
  const handle = await canvasFrame(page).locator(".nx-canvas").elementHandle();
  if (handle === null) throw new Error("[e2e] the canvas is not drawn");
  await handle.evaluate(canvas => {
    const seen = { changed: 0 };
    (window as unknown as { __canvasChanges: typeof seen }).__canvasChanges =
      seen;
    new MutationObserver(records => {
      for (const record of records) {
        seen.changed += record.addedNodes.length + record.removedNodes.length;
      }
    }).observe(canvas, { childList: true, subtree: true });
  });
  return () =>
    handle.evaluate(canvas => {
      const changed = (
        window as unknown as { __canvasChanges: { changed: number } }
      ).__canvasChanges.changed;
      const same =
        canvas.isConnected &&
        canvas.ownerDocument.querySelector(".nx-canvas") === canvas;
      return changed + (same ? 0 : 1);
    });
}

/** One of the top bar's actions, by what it does. */
const barAction = (page: Page, action: "save" | "publish") =>
  page.locator(`[data-topbar="end"] [data-action="${action}"]`);

/** The editor says the page is saved and has nothing left to save. */
async function expectSaved(
  page: Page,
  status: "published" | "draft"
): Promise<void> {
  await expect(barAction(page, "save")).toHaveText("Saved", {
    timeout: 30_000,
  });
  await expect(barAction(page, "save")).toBeDisabled();
  if (status === "published") {
    await expect(barAction(page, "publish")).toHaveText("Published");
  }
}

/** Publishing a published page's change, and saving a draft's. */
for (const status of ["published", "draft"] as const) {
  const verb = status === "published" ? "publishing" : "saving";
  test(`${verb} a ${status} page writes once and reads the entry at most once`, async ({
    page,
  }) => {
    // The first case compiles the builder on a cold development server.
    test.setTimeout(240_000);
    await gotoAdmin(page, "/");
    const { id, imageFile } = await seed(page, status);
    const { sent, imageFetches, start } = apiRequests(page, imageFile);
    const settled = settling(page);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: false,
    });
    await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
    await expect(canvasBlock(page, LEAD)).toBeVisible({ timeout: 60_000 });
    // The picture is the block's own root, or inside it.
    await expect(
      canvasFrame(page)
        .locator(`img[data-nx-node="${IMAGE}"], [data-nx-node="${IMAGE}"] img`)
        .first()
    ).toBeVisible();
    await settled();

    await editLead(page, "A page published once");
    await settled();
    const changes = await watchCanvas(page);
    await surveysSince(cdp);
    // Read as the write leaves, and the write held until it is read: what
    // the press did before sending it, and nothing the answer started.
    let beforeSending: number | undefined;
    await page.route(`**${PAGES}/${id}`, async route => {
      try {
        if (route.request().method() !== "PATCH") {
          await route.fallback();
          return;
        }
        beforeSending ??= await surveysSince(cdp);
        await route.continue();
      } catch (error) {
        // A route that fails takes the request with it, and Playwright then
        // prints the request in full; said briefly instead.
        throw new Error(`[e2e] holding the write failed: ${String(error)}`);
      }
    });
    const pressedAt = Date.now();
    start();
    await barAction(page, status === "published" ? "publish" : "save").click();
    await expectSaved(page, status);
    await settled(pressedAt);

    const entryPath = `${PAGES}/${id}`;
    const onEntry = (method: string) =>
      sent.filter(line => {
        const [m, url = ""] = line.split(" ");
        return m === method && url.split("?")[0] === entryPath;
      });
    expect(
      onEntry("PATCH"),
      `writes of the entry, in ${JSON.stringify(sent)}`
    ).toHaveLength(1);
    expect(
      onEntry("GET").length,
      `reads of the entry after the write, in ${JSON.stringify(sent)}`
    ).toBeLessThanOrEqual(1);
    const media = sent.filter(line =>
      (line.split(" ")[1] ?? "").startsWith("/admin/api/media")
    );
    expect(media, "media reads").toEqual([]);
    expect(imageFetches, "the image fetched again").toEqual([]);
    // No whole-document check between the press and the write: the editor
    // judged each edit as it was made, and the save route judges what enters.
    expect(beforeSending, "the write was seen leaving").toBeDefined();
    expect(beforeSending, "whole-document surveys before sending").toBe(0);
    // The controls. The counter sees the repair plan the editor makes for
    // the saved copy it moves to, so it counts calls as they happen; that
    // plan surveys nothing here, since a page no repair rule touches is
    // planned without one. And the survey is in the engine's code under its
    // name, so a count of none above is not a name the counter can't see.
    expect(
      await callsSince(cdp, "planRepair"),
      "repair plans after the write"
    ).toBeGreaterThan(0);
    expect(
      await engineDeclares(cdp, "surveyDocument"),
      "the survey is in the engine's code by its name"
    ).toBe(true);
    // The read matches what is shown: the canvas keeps its drawn blocks.
    expect(await changes(), "canvas elements replaced").toBe(0);
  });
}
