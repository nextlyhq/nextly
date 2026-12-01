/**
 * The admin's frame (the rail, the side panel and the top bar) and what draws
 * it re-render once for a change of screen, and again only when something the
 * frame shows changes, on every admin screen.
 *
 * Renders are counted from React's own commits: before the page loads, a
 * stand-in for the React DevTools hook receives every commit, and for each of
 * the frame's parts finds the component that draws it (from its element on the
 * page, as the built admin's component names are minified) and notes whether
 * that component ran in the commit. React times each component it works on
 * (`actualStartTime`, kept by development and profiling builds), including one
 * it only passes through on the way to a change below it, so a render is a
 * component worked on in this commit that also carries React's flag that its
 * function ran, as React DevTools tells them apart.
 */
import { expect, type Page, type Route } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { pngBuffer } from "./support/media-files";
import { createEntry } from "./support/runtime-collection";
import { uniqueTag } from "./support/accounts";
import { waitForShellAnswers } from "./support/shell-geometry";
import { test } from "./support/test";

/** The frame's parts, each by the element the component drawing it renders. */
const FRAME_PARTS = {
  rail: "aside[data-shell-answers]",
  panel: '[data-testid="sub-sidebar"]',
  bar: "header:has([aria-label='Open the navigation menu'])",
  frame: "main",
} as const;
type Part = keyof typeof FRAME_PARTS;
type Counts = Record<Part, number>;

declare global {
  interface Window {
    __frameRenders?: { counts: Counts; reset(): void };
  }
}

/** Install the commit counter before the admin's React loads. */
async function countFrameRenders(page: Page): Promise<void> {
  await page.addInitScript(parts => {
    const counts = Object.fromEntries(
      Object.keys(parts).map(part => [part, 0])
    ) as Record<string, number>;
    // Function, forward-ref and memo components: what a part's drawer is.
    const COMPOSITE = new Set([0, 11, 14, 15]);
    type Fiber = {
      tag: number;
      return: Fiber | null;
      alternate: Fiber | null;
      flags: number;
      actualStartTime?: number;
    };
    // React's flag on a component whose function ran in a render, as React
    // DevTools reads it; a component React only passed through has none.
    const PERFORMED_WORK = 1;
    // Every render of a commit starts after the previous commit was seen.
    let previousCommit = -1;
    /**
     * Whether a component's function ran in this commit: of its pair of
     * fibers, the one React worked on now (timed after the previous commit),
     * with the flag that its function ran rather than bailed out.
     */
    const ranThisCommit = (fiber: Fiber): boolean =>
      [fiber, fiber.alternate].some(
        f =>
          f !== null &&
          (f.actualStartTime ?? -1) > previousCommit &&
          (f.flags & PERFORMED_WORK) === PERFORMED_WORK
      );
    const fiberOf = (node: Element): Fiber | null => {
      const key = Object.keys(node).find(k => k.startsWith("__reactFiber$"));
      return key
        ? ((node as unknown as Record<string, Fiber>)[key] ?? null)
        : null;
    };
    const drawerOf = (fiber: Fiber | null): Fiber | null => {
      let at = fiber?.return ?? null;
      while (at && !COMPOSITE.has(at.tag)) at = at.return;
      return at;
    };
    const onCommit = () => {
      for (const [part, selector] of Object.entries(parts)) {
        const node = document.querySelector(selector);
        const drawer = node ? drawerOf(fiberOf(node)) : null;
        if (drawer && ranThisCommit(drawer)) counts[part] += 1;
      }
      previousCommit = performance.now();
    };
    let id = 0;
    Object.defineProperty(window, "__REACT_DEVTOOLS_GLOBAL_HOOK__", {
      configurable: true,
      value: {
        isDisabled: false,
        supportsFiber: true,
        renderers: new Map(),
        inject: () => ++id,
        onCommitFiberRoot: onCommit,
        onCommitFiberUnmount: () => {},
        onPostCommitFiberRoot: () => {},
        onScheduleFiberRoot: () => {},
        checkDCE: () => {},
      },
    });
    window.__frameRenders = {
      counts: counts as Counts,
      reset: () => {
        for (const part of Object.keys(counts)) counts[part] = 0;
      },
    };
  }, FRAME_PARTS);
}

const readCounts = (page: Page): Promise<Counts> =>
  page.evaluate(() => ({ ...window.__frameRenders!.counts }));
const resetCounts = (page: Page): Promise<void> =>
  page.evaluate(() => window.__frameRenders!.reset());

const railLink = (page: Page, name: RegExp) =>
  page.getByRole("navigation").first().getByRole("link", { name });

const MEDIA_LIST = /\/admin\/api\/media(\?|$)/;

/**
 * Hold Media's list reads until the returned release is awaited, which lets
 * every held read through and stops holding, so a read made later goes
 * straight to the server.
 */
async function holdMediaList(page: Page): Promise<() => Promise<void>> {
  const held: Route[] = [];
  let releasing = false;
  await page.route(MEDIA_LIST, route => {
    if (releasing) return route.continue();
    held.push(route);
  });
  return async () => {
    releasing = true;
    await page.unroute(MEDIA_LIST);
    // A read the page gave up on while held is gone; letting it through
    // fails, and is nothing to wait for.
    await Promise.all(
      held.splice(0).map(route => route.continue().catch(() => {}))
    );
  };
}

/** Each transition, with what the frame rendered during it. */
const profile: Array<{ step: string; counts: Counts }> = [];
async function step(page: Page, name: string, go: () => Promise<void>) {
  await resetCounts(page);
  await go();
  await waitForShellAnswers(page);
  // Let anything the screen's arrival sets off settle before reading.
  await page.waitForTimeout(1_000);
  const counts = await readCounts(page);
  profile.push({ step: name, counts });
  console.log(`FRAME_RENDERS ${name}: ${JSON.stringify(counts)}`);
  return counts;
}

test("the frame re-renders once per change of screen, not once per thing a screen does", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const tag = uniqueTag();
  const title = `Frame renders ${tag}`;
  const postId = await createEntry(page.request, "posts", {
    title,
    slug: `frame-renders-${tag}`,
    excerpt: "A post the frame is counted around.",
  });

  // A picture of its own, so Media has a tile to draw on any database.
  const uploaded = await page.request.post("/admin/api/media", {
    multipart: {
      file: {
        name: `frame-renders-${tag}.png`,
        mimeType: "image/png",
        buffer: pngBuffer(90, 0, { width: 64, height: 48 }),
      },
    },
  });
  expect(uploaded.ok(), await uploaded.text()).toBe(true);

  await countFrameRenders(page);
  await gotoAdmin(page, "/dashboard");
  await waitForShellAnswers(page);

  const release = await holdMediaList(page);
  await step(page, "dashboard → Media (list read held)", async () => {
    await railLink(page, /^Media( Library)?$/).click();
    await expect(page).toHaveURL(/\/admin\/media/);
  });
  await step(page, "Media's list released", async () => {
    await release();
    await expect(
      page.locator('div[role="button"][data-row-id]').first()
    ).toBeVisible({ timeout: 30_000 });
  });
  await step(page, "Media → Settings", async () => {
    await railLink(page, /^Settings$/).click();
    await expect(page).toHaveURL(/\/admin\/settings/);
  });
  await step(page, "Settings → Users", async () => {
    await page
      .getByRole("link", { name: "Users", exact: true })
      .first()
      .click();
    await expect(page).toHaveURL(/\/admin\/users/);
  });
  await step(page, "Users → Content", async () => {
    await railLink(page, /^Content$/).click();
    await expect(
      page.getByRole("link", { name: "Posts", exact: true }).first()
    ).toBeVisible();
  });
  await step(page, "Content → Posts list", async () => {
    await page
      .getByRole("link", { name: "Posts", exact: true })
      .first()
      .click();
    await expect(page).toHaveURL(/\/admin\/collections\/posts$/);
    await expect(page.getByRole("link", { name: title })).toBeVisible({
      timeout: 30_000,
    });
  });
  await step(page, "Posts list → a post", async () => {
    await page.getByRole("link", { name: title }).first().click();
    await expect(page).toHaveURL(
      new RegExp(`/admin/collections/posts/${postId}`)
    );
    await expect(page.getByRole("textbox").first()).toBeVisible({
      timeout: 30_000,
    });
  });

  console.log(`FRAME_RENDER_PROFILE ${JSON.stringify(profile)}`);
  // Measured on the development server: per change of screen the bar and
  // the frame render once, and the rail and the side panel three or four
  // times (once for the section they show, and around the next screen's
  // permission re-ask), where before they rendered five to eight times each;
  // a screen's data arriving renders none of them. The change-of-screen bounds
  // leave a render of headroom, so timing on a slow runner does not fail them,
  // and still fail a return to the earlier counts.
  const BOUNDS: Record<"screen" | "data", Counts> = {
    screen: { rail: 5, panel: 5, bar: 2, frame: 2 },
    // None: every measured run rendered none of them when the data arrived,
    // and one render here is exactly the regression this guards against.
    data: { rail: 0, panel: 0, bar: 0, frame: 0 },
  };
  for (const { step: name, counts } of profile) {
    const onData = name.includes("released");
    const bound = BOUNDS[onData ? "data" : "screen"];
    for (const part of Object.keys(FRAME_PARTS) as Part[]) {
      expect
        .soft(counts[part], `${part} renders during "${name}"`)
        .toBeLessThanOrEqual(bound[part]);
      // The control: a change of screen does render every part, so a counter
      // that stopped finding them (a change in React's internals) reads zero
      // and fails here, rather than passing every bound above.
      if (!onData) {
        expect
          .soft(counts[part], `${part} renders at all during "${name}"`)
          .toBeGreaterThanOrEqual(1);
      }
    }
  }
});
