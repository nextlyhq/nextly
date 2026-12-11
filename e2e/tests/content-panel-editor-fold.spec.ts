/**
 * The Content panel folded away from an entry editor: the toggle at the left
 * end of the top bar ("Hide the panel" / "Show the panel", `aria-pressed`)
 * folds it, the choice is kept for the person on the server for every editor,
 * and the field column takes the panel's width.
 *
 * - **Kept across editors:** folded on one entry, the next entry opens with
 *   the panel folded and its field column wider by the panel's width, less
 *   at most a tenth of it.
 * - **Cold load:** an editor loaded fresh, with the panel folded and with it
 *   open, draws the panel and the main column where they settle from the
 *   first paint. Measured as the dashboard's layout-shift spec measures a
 *   cold load (`dashboard-layout-shift.spec.ts`), and as that spec does, the
 *   shell's movement is asserted only against a production build
 *   (`E2E_SERVER=production`): when the shell's pieces arrive depends on
 *   bundling and loading order, which `next dev` compiling on request does
 *   not share with what ships. Each value is attached to the report either
 *   way.
 *
 * The entries are made here, in `block-pages`, the collection the editor's
 * document-panel spec opens: a plain entry form, whose collection no plugin
 * folds the panel for. Every spec file signs in as an account of its own
 * (`./support/test`), so the choice is this file's person's alone, and each
 * test leaves the panel shown.
 *
 * @module tests/content-panel-editor-fold.spec
 */
import {
  expect,
  type Locator,
  type Page,
  type Response,
} from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { createEntry } from "./support/runtime-collection";
import {
  mainColumnBox,
  waitForShellAnswers,
  type Box,
} from "./support/shell-geometry";
import { test } from "./support/test";

/** Where the admin keeps the person's preferences. */
const PREFERENCES_PATH = "/admin/api/me/preferences";

/** The collection the entries are made in. */
const COLLECTION = "block-pages";

const WIDE = { width: 1440, height: 900 };

/** Whether the server is a production build, where the shell's share is asserted. */
const PRODUCTION_SERVER = process.env.E2E_SERVER === "production";

/** What a shift's elements must lie inside to be the routed screen's rather than the shell's. */
const ROUTED_SCOPE = "main";

type PanelState = "open" | "folded";

/** An entry of the collection, made for this test, and its title. */
async function newEntry(
  page: Page,
  name: string
): Promise<{ id: string; title: string }> {
  const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const title = `Panel fold ${name} ${stamp}`;
  const id = await createEntry(page.request, COLLECTION, {
    title,
    slug: `panel-fold-${name}-${stamp}`,
  });
  return { id, title };
}

const titleField = (page: Page): Locator =>
  page.getByRole("textbox", { name: "Title", exact: true });

/** Open an entry's editor and wait for its own title and the shell's answers. */
async function openEntry(
  page: Page,
  entry: { id: string; title: string }
): Promise<void> {
  await gotoAdmin(page, `/collections/${COLLECTION}/${entry.id}`);
  await expect(titleField(page)).toHaveValue(entry.title, { timeout: 60_000 });
  await waitForShellAnswers(page);
}

/** The toggle at the bar's left end, under either of its names. */
const panelToggle = (page: Page): Locator =>
  page.getByRole("button", { name: /^(Hide|Show) the panel$/ });

/** The Content panel's navigation, present only while the panel is shown. */
const contentNav = (page: Page): Locator =>
  page
    .locator('[data-testid="sub-sidebar"]')
    .getByRole("navigation", { name: "Content" });

/**
 * The panel's width. Read through `page.locator` rather than the suite's
 * visible-only test id, since a folded panel is a box of no width, which is
 * not visible, and its width is the answer wanted then.
 */
async function panelWidth(page: Page): Promise<number> {
  return page
    .locator('[data-testid="sub-sidebar"]')
    .evaluate(element => Math.round(element.getBoundingClientRect().width));
}

/**
 * The field column's width: the nearest ancestor of the title that carries
 * the content measure as its own `max-width`, which the entry form sets on
 * the field column alone (beside it sits the document panel, at a fixed
 * width).
 */
async function fieldColumnWidth(page: Page): Promise<number> {
  const width = await titleField(page).evaluate(input => {
    let node = input.parentElement;
    while (node !== null && node.style.maxWidth === "") {
      node = node.parentElement;
    }
    return node === null ? 0 : node.getBoundingClientRect().width;
  });
  // A column that was not found reads as zero, which two measurements could
  // agree on whatever the fold did.
  expect(width, "the field column was not found").toBeGreaterThan(0);
  return width;
}

/** Whether a response answers a change to the person's preferences. */
function isPreferencesChange(response: Response): boolean {
  return (
    response.request().method() === "PATCH" &&
    new URL(response.url()).pathname === PREFERENCES_PATH
  );
}

/**
 * Put the panel in `state` with the toggle, when it is not already, and wait
 * until the server has answered the change, so the next page loaded reads
 * what this one kept.
 */
async function setPanel(page: Page, state: PanelState): Promise<void> {
  const toggle = panelToggle(page);
  await expect(toggle).toBeVisible();
  const open = (await toggle.getAttribute("aria-pressed")) === "true";
  if (open === (state === "open")) return;
  const kept = page.waitForResponse(isPreferencesChange);
  await toggle.click();
  await expect(toggle).toHaveAttribute(
    "aria-pressed",
    state === "open" ? "true" : "false"
  );
  await expect(toggle).toHaveAccessibleName(
    state === "open" ? "Hide the panel" : "Show the panel"
  );
  const answer = await kept;
  expect(answer.ok(), `keeping the panel ${state}: ${answer.status()}`).toBe(
    true
  );
  // The change the toggle sent, not one some other part of the admin sent.
  expect(answer.request().postDataJSON()).toEqual({ editorPanel: state });
}

interface Shift {
  /** Entries that moved only the routed screen. */
  screen: number;
  /** Entries that moved the screen AND the shell in one frame: counted against the screen. */
  mixed: number;
  /** Entries that moved only the shell. */
  shell: number;
  /** Shell elements that moved, counted in every entry, whichever share its value went to. */
  shellMoves: number;
  /** What each shell element moved, from where to where, so a red names the element. */
  shellSources: string[];
}

/**
 * Records layout shifts from before the page's first script runs, so the
 * first paint is inside the window, each counted as the routed screen's or the
 * shell's by what it moved: inside `main` or not. Measures the same way the
 * dashboard's layout-shift spec does (`dashboard-layout-shift.spec.ts`, whose
 * recorder is not exported), with `main` as the scope throughout. Shifts
 * within 500 ms of input are left out, as the metric itself does.
 */
async function recordShifts(page: Page): Promise<void> {
  await page.addInitScript(scope => {
    const record = {
      screen: 0,
      mixed: 0,
      shell: 0,
      shellMoves: 0,
      shellSources: [] as string[],
    };
    (window as unknown as { __shift: typeof record }).__shift = record;
    // An element by its tag and accessible name, and its box before and after the move.
    const describe = (source: {
      node: Node | null;
      previousRect: DOMRectReadOnly;
      currentRect: DOMRectReadOnly;
    }): string => {
      const node = source.node;
      const label =
        node instanceof Element ? node.getAttribute("aria-label") : null;
      const name =
        node instanceof Element
          ? `${node.tagName.toLowerCase()}${label ? `[${label}]` : ""}`
          : (node?.nodeName ?? "removed");
      const box = (rect: DOMRectReadOnly) =>
        `${Math.round(rect.x)},${Math.round(rect.y)} ${Math.round(rect.width)}x${Math.round(rect.height)}`;
      return `${name} ${box(source.previousRect)} -> ${box(source.currentRect)}`;
    };
    new PerformanceObserver(list => {
      for (const entry of list.getEntries() as PerformanceEntry[] &
        {
          value: number;
          hadRecentInput: boolean;
          sources: {
            node: Node | null;
            previousRect: DOMRectReadOnly;
            currentRect: DOMRectReadOnly;
          }[];
        }[]) {
        if (entry.hadRecentInput) continue;
        // An entry's value cannot be split between the elements it moved, so
        // one that moved both is charged to the screen; `mixed` keeps it
        // visible in the report.
        const inside = entry.sources.map(
          source =>
            source.node instanceof Element &&
            source.node.closest(scope) !== null
        );
        const kind = inside.every(Boolean)
          ? "screen"
          : inside.some(Boolean)
            ? "mixed"
            : "shell";
        record[kind] += entry.value;
        const shellMoved = entry.sources.filter((_, index) => !inside[index]);
        record.shellMoves += shellMoved.length;
        if (shellMoved.length > 0) {
          record.shellSources.push(
            `${kind} ${entry.value.toFixed(4)}: ${shellMoved.map(describe).join("; ")}`
          );
        }
      }
    }).observe({ type: "layout-shift", buffered: true });
  }, ROUTED_SCOPE);
}

const shiftSoFar = (page: Page): Promise<Shift> =>
  page.evaluate(() => {
    const record = (window as unknown as { __shift: Shift }).__shift;
    return { ...record, shellSources: [...record.shellSources] };
  });

/** Writes the figures, and what the shell moved, where the report and the log can be read. */
function report(
  info: { annotations: { type: string; description?: string }[] },
  label: string,
  shift: Shift
): void {
  const line = `${label}: routed ${shift.screen.toFixed(4)}, mixed ${shift.mixed.toFixed(4)}, shell ${shift.shell.toFixed(4)}, shell elements moved ${shift.shellMoves}`;
  info.annotations.push({ type: "layout-shift", description: line });
  console.log(`LAYOUT-SHIFT ${line}`);
  for (const source of shift.shellSources) {
    console.log(`LAYOUT-SHIFT   shell ${source}`);
  }
}

/** Each distinct geometry the frame drew, in the order it drew them. */
interface Drawn {
  /** The main column's left edge and width, as `x width`. */
  column: string[];
  /** The Content panel's width. */
  panel: number[];
}

/**
 * Records the main column's box and the panel's width on every frame, from
 * the first frame the main column is drawn in, keeping each value only when
 * it differs from the last. A column that slides is named in a layout-shift
 * entry by its own content, which the scope charges to the routed screen, so
 * the boxes themselves are what say whether the panel or the column moved.
 */
async function recordGeometry(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const drawn: { column: string[]; panel: number[] } = {
      column: [],
      panel: [],
    };
    (window as unknown as { __drawn: typeof drawn }).__drawn = drawn;
    const sample = () => {
      // The visible main column: a page kept mounted but hidden carries none
      // drawn, and is not the one the reader sees.
      const column = [
        ...document.querySelectorAll<HTMLElement>("#nextly-main-content"),
      ].find(element => element.getClientRects().length > 0);
      const panel = document.querySelector('[data-testid="sub-sidebar"]');
      if (column !== undefined && panel !== null) {
        const box = column.getBoundingClientRect();
        if (box.width > 0) {
          const where = `${Math.round(box.x)} ${Math.round(box.width)}`;
          if (drawn.column.at(-1) !== where) drawn.column.push(where);
          const width = Math.round(panel.getBoundingClientRect().width);
          if (drawn.panel.at(-1) !== width) drawn.panel.push(width);
        }
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

const drawnSoFar = (page: Page): Promise<Drawn> =>
  page.evaluate(() => {
    const drawn = (window as unknown as { __drawn: Drawn }).__drawn;
    return { column: [...drawn.column], panel: [...drawn.panel] };
  });

/**
 * The editor drawn and nothing still loading, and the shell's own answers in,
 * held for a second: the end of the window, as the dashboard's spec ends its
 * own.
 */
async function waitForEditorSettled(page: Page, title: string): Promise<void> {
  await expect(titleField(page)).toHaveValue(title, { timeout: 60_000 });
  const loading = page.locator(
    'main [aria-busy="true"], main [data-slot="skeleton"]'
  );
  await expect(loading).toHaveCount(0, { timeout: 60_000 });
  await waitForShellAnswers(page);
  await page.waitForTimeout(1_000);
  await expect(loading).toHaveCount(0);
  await expect(page.locator('[data-shell-answers="pending"]')).toHaveCount(0);
}

test.afterEach(async ({ page }, info) => {
  // A run that stopped before showing the panel again leaves it as found.
  if (info.status === info.expectedStatus) return;
  await page.request.patch(PREFERENCES_PATH, {
    data: { editorPanel: "open" },
  });
});

test("folding the panel on one entry folds it on the next, and the fields take its width", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize(WIDE);
  const first = await newEntry(page, "first");
  const second = await newEntry(page, "second");

  await openEntry(page, first);
  // A person who never folded it finds the panel shown.
  const toggle = panelToggle(page);
  await expect(toggle).toHaveAccessibleName("Hide the panel");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(contentNav(page)).toBeVisible();
  const panel = await panelWidth(page);
  expect(panel, "the panel has its width while shown").toBeGreaterThan(0);
  const before = await fieldColumnWidth(page);

  await setPanel(page, "folded");

  // Another entry, loaded fresh: folded there too, from the server.
  await openEntry(page, second);
  await expect(toggle).toHaveAccessibleName("Show the panel");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(contentNav(page)).toBeHidden();
  expect(await panelWidth(page), "a folded panel takes no width").toBe(0);
  const after = await fieldColumnWidth(page);
  console.log(
    `PANEL-FOLD field column ${Math.round(before)} -> ${Math.round(after)}, panel ${panel}`
  );
  expect(
    after - before,
    `the field column took ${Math.round(after - before)} of the panel's ${panel}`
  ).toBeGreaterThanOrEqual(0.9 * panel);

  // Shown again, and kept, so the person is left as they were found.
  await setPanel(page, "open");
  await expect(contentNav(page)).toBeVisible();
});

for (const state of ["folded", "open"] as const) {
  test(`a cold load of an editor with the panel ${state} holds the panel and the column from the first paint`, async ({
    page,
  }, info) => {
    test.setTimeout(240_000);
    await page.setViewportSize(WIDE);
    const setOn = await newEntry(page, `set-${state}`);
    const measured = await newEntry(page, `cold-${state}`);

    // The state set with the toggle. Loading an editor here also warms the
    // route (on the dev server, its compile), so the load measured is the
    // second, as the dashboard's spec measures its own.
    await openEntry(page, setOn);
    await setPanel(page, state);

    // A fresh page of the same browser, recording from before its first
    // script, on another entry, so no claim on the first stands between them.
    const fresh = await page.context().newPage();
    try {
      await fresh.setViewportSize(WIDE);
      await recordShifts(fresh);
      await recordGeometry(fresh);
      await gotoAdmin(fresh, `/collections/${COLLECTION}/${measured.id}`);
      await waitForEditorSettled(fresh, measured.title);

      // Settled as the state says.
      const toggle = panelToggle(fresh);
      await expect(toggle).toHaveAttribute(
        "aria-pressed",
        state === "open" ? "true" : "false"
      );
      if (state === "open") {
        await expect(contentNav(fresh)).toBeVisible();
        expect(await panelWidth(fresh)).toBeGreaterThan(0);
      } else {
        await expect(contentNav(fresh)).toBeHidden();
        expect(await panelWidth(fresh)).toBe(0);
      }

      const shift = await shiftSoFar(fresh);
      const drawn = await drawnSoFar(fresh);
      const settled: Box = await mainColumnBox(fresh);
      report(info, `cold editor panel ${state} ${WIDE.width}px`, shift);
      const geometry = `main column (x width) ${drawn.column.join(" -> ")}; panel width ${drawn.panel.join(" -> ")}`;
      info.annotations.push({ type: "panel-geometry", description: geometry });
      console.log(`PANEL-GEOMETRY ${state} ${geometry}`);

      // The recorder saw the frame (the control), and its last box is the
      // settled one.
      expect(
        drawn.column.length,
        "the recorder saw the column"
      ).toBeGreaterThan(0);
      expect(drawn.column.at(-1)).toBe(`${settled.x} ${settled.width}`);

      if (PRODUCTION_SERVER) {
        // Drawn where it settles from its first frame: one box for the main
        // column and one width for the panel, never the panel's other state
        // first. The shell's layout-shift figures are reported above.
        expect(drawn.panel, `the panel moved: ${geometry}`).toHaveLength(1);
        expect(drawn.column, `the column moved: ${geometry}`).toHaveLength(1);
      }

      // Shown again, and kept, so the person is left as they were found.
      await setPanel(fresh, "open");
    } finally {
      await fresh.close();
    }
  });
}
