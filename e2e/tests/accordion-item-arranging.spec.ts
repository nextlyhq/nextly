/**
 * An Accordion question's blocks on the live page, now held in the
 * question's body.
 *
 * - A question that sets no arranging is laid out as before: its title,
 *   then its blocks a site stack apart, the first one stack below the title,
 *   inside the question's own padding and border, whether the question is
 *   styled or not; and a first block's own top margin still replaces the
 *   stack under the title. Measured in the browser, against the site's own
 *   stack.
 * - A question set to Row lays its blocks side by side under its title, a
 *   stack apart, and a question set to None is hidden whole.
 * - The summary is still the question's first child, and it still opens
 *   and closes the question by click and by keyboard.
 *
 * Each test makes its own page, named uniquely, so no lock is needed.
 *
 * @module tests/accordion-item-arranging.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { test } from "./support/test";

const PAGES = "/admin/api/collections/pages/entries";

const stamp = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

function words(text: string) {
  return {
    root: {
      type: "root",
      children: [
        { type: "paragraph", children: [{ type: "text", text, format: 0 }] },
      ],
    },
  };
}

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** A question holding two Texts, styled as given, the first as `firstStyles`. */
function question(n: number, styles?: unknown, firstStyles?: unknown) {
  return {
    id: id(10 + n),
    type: "core/accordion-item",
    version: 1,
    props: { title: `Question ${n}`, open: true },
    ...(styles === undefined ? {} : { styles }),
    slots: {
      children: [1, 2].map(k => ({
        id: id(100 + n * 10 + k),
        type: "core/text",
        version: 2,
        props: { text: words(`Answer ${n}.${k}`) },
        ...(k === 1 && firstStyles !== undefined
          ? { styles: firstStyles }
          : {}),
      })),
    },
  };
}

const at = (values: Record<string, unknown>) => ({ base: { base: values } });

const STYLED = at({
  padding: {
    blockStart: "12px",
    blockEnd: "20px",
    inlineStart: "16px",
    inlineEnd: "16px",
  },
  border: {
    width: {
      blockStart: "2px",
      blockEnd: "2px",
      inlineStart: "2px",
      inlineEnd: "2px",
    },
    style: "solid",
    color: "#475467",
  },
  backgroundColor: "#f8fafc",
});
const ROW = at({ display: "flex", flexDirection: "row" });
const HIDDEN = at({ display: "none" });

/** A published page of one accordion of these questions, and its slug. */
async function publish(
  request: APIRequestContext,
  questions: unknown[]
): Promise<string> {
  const slug = `accordion-arranging-${stamp()}`;
  const created = await request.post(PAGES, {
    data: {
      title: `Accordion arranging ${slug}`,
      slug,
      status: "published",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: id(1),
            type: "core/accordion",
            version: 1,
            props: { as: "div", contained: false, openMode: "many" },
            slots: { children: questions },
          },
        ],
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return slug;
}

interface Measured {
  /** The site's stack, as the browser resolves it. */
  readonly stack: number;
  readonly first: DOMRect;
  readonly second: DOMRect;
  readonly title: DOMRect;
  readonly question: DOMRect;
  /** The question's own border and padding, as the browser resolves them. */
  readonly inset: { top: number; left: number };
}

/** Where the nth question's title and two blocks are drawn. */
async function measure(page: Page, n: number): Promise<Measured> {
  return page
    .locator(".nx-pb-page details")
    .nth(n)
    .evaluate(details => {
      const blocks = details.querySelectorAll("p");
      const style = getComputedStyle(details);
      const probe = document.createElement("div");
      probe.style.blockSize = "var(--site-space-stack)";
      document.body.append(probe);
      const stack = probe.getBoundingClientRect().height;
      probe.remove();
      return {
        stack,
        first: blocks[0]!.getBoundingClientRect().toJSON() as DOMRect,
        second: blocks[1]!.getBoundingClientRect().toJSON() as DOMRect,
        title: details
          .querySelector(":scope > summary")!
          .getBoundingClientRect()
          .toJSON() as DOMRect,
        question: details.getBoundingClientRect().toJSON() as DOMRect,
        inset: {
          top: parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop),
          left:
            parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
        },
      };
    });
}

test.describe("an Accordion question's blocks, on the live page", () => {
  test.describe.configure({ timeout: 180_000 });

  test("are laid out as before, styled or not: a stack apart, under the title", async ({
    page,
  }) => {
    const slug = await publish(page.request, [
      question(1),
      question(2, STYLED),
    ]);
    await page.goto(`/${slug}`);
    for (const n of [0, 1]) {
      const m = await measure(page, n);
      expect(m.stack).toBeGreaterThan(0);
      // The first block a stack under the title, the second a stack under it.
      expect(m.first.top - m.title.bottom).toBeCloseTo(m.stack, 0);
      expect(m.second.top - m.first.bottom).toBeCloseTo(m.stack, 0);
      // Inside the question's own border and padding, full width.
      expect(m.title.top - m.question.top).toBeCloseTo(m.inset.top, 0);
      expect(m.first.left - m.question.left).toBeCloseTo(m.inset.left, 0);
      expect(m.second.left).toBeCloseTo(m.first.left, 0);
      expect(m.first.width).toBeCloseTo(m.second.width, 0);
    }
    // The styled question's own padding is the one it stores.
    const styled = await measure(page, 1);
    expect(styled.inset).toEqual({ top: 14, left: 18 });
  });

  test("keep a first block's own top margin under the title, in place of the stack", async ({
    page,
  }) => {
    const slug = await publish(page.request, [
      question(1, STYLED, at({ margin: { blockStart: "0px" } })),
      question(2, undefined, at({ margin: { blockStart: "4px" } })),
    ]);
    await page.goto(`/${slug}`);
    const tight = await measure(page, 0);
    expect(tight.first.top - tight.title.bottom).toBeCloseTo(0, 0);
    expect(tight.second.top - tight.first.bottom).toBeCloseTo(tight.stack, 0);
    const four = await measure(page, 1);
    expect(four.first.top - four.title.bottom).toBeCloseTo(4, 0);
  });

  test("set to Row, lay out side by side under the title, a stack apart", async ({
    page,
  }) => {
    const slug = await publish(page.request, [question(1, ROW)]);
    await page.goto(`/${slug}`);
    const m = await measure(page, 0);
    expect(m.first.top).toBeCloseTo(m.second.top, 0);
    expect(m.second.left - m.first.right).toBeCloseTo(m.stack, 0);
    // The title keeps its own line above the row, a stack above it.
    expect(m.first.top - m.title.bottom).toBeCloseTo(m.stack, 0);
    expect(m.title.width).toBeGreaterThan(m.first.width + m.second.width);
  });

  test("set to None, is hidden whole, its title too", async ({ page }) => {
    const slug = await publish(page.request, [
      question(1, HIDDEN),
      question(2),
    ]);
    await page.goto(`/${slug}`);
    await expect(page.locator(".nx-pb-page details").first()).toBeHidden();
    await expect(page.getByText("Question 2")).toBeVisible();
  });

  test("keep the summary first, opening and closing by click and keyboard", async ({
    page,
  }) => {
    const slug = await publish(page.request, [question(1, ROW)]);
    await page.goto(`/${slug}`);
    const details = page.locator(".nx-pb-page details").first();
    expect(
      await details.evaluate(each => each.firstElementChild?.tagName)
    ).toBe("SUMMARY");
    const answer = page.getByText("Answer 1.1");
    await expect(answer).toBeVisible();
    const toggle = details.locator(":scope > summary");
    await toggle.click();
    await expect(answer).toBeHidden();
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(answer).toBeVisible();
    await page.keyboard.press("Space");
    await expect(answer).toBeHidden();
  });
});
