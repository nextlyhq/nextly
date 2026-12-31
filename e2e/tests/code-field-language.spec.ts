/**
 * A code field doesn't wait for its language. The language's grammar is a file
 * of its own, fetched when the field is drawn: until it comes, the code is
 * there to read and to type in, uncoloured; when it comes, the colours do, and
 * nothing else changes: no line moves, and what was typed stays.
 *
 * The file is held back here, so both moments are there to be measured however
 * fast the server is.
 *
 * @module tests/code-field-language.spec
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

/** A name the TypeScript grammar carries and no other script on the page does. */
const GRAMMAR = "ExportDeclaration";

const CODE = [
  "// Runs once the post is drawn.",
  "export function greet(name: string): string {",
  "  const times = 2;",
  '  return "Hello, " + name + times;',
  "}",
].join("\n");

/** Holds the script with the grammar in it back until it is let through. */
async function holdTheGrammar(page: Page) {
  let letThrough = () => {};
  const waited = new Promise<void>(resolve => {
    letThrough = resolve;
  });
  let held = 0;
  await page.route("**/_next/static/**/*.js", async route => {
    const response = await route.fetch();
    if ((await response.text()).includes(GRAMMAR)) {
      held += 1;
      await waited;
    }
    await route.fulfill({ response });
  });
  return { letThrough: () => letThrough(), held: () => held };
}

/** The editor of the field: each line's text and place, and how many colours its code shows. */
function lines(page: Page) {
  return page
    .getByRole("textbox", { name: "Custom Script", exact: true })
    .evaluate(editor => {
      const drawn = [...editor.querySelectorAll<HTMLElement>(".cm-line")];
      const ink = drawn.flatMap(line =>
        [line, ...line.querySelectorAll("span")].map(
          el => getComputedStyle(el).color
        )
      );
      return {
        text: drawn.map(line => line.textContent),
        places: drawn.map(line => {
          const { top, left, height } = line.getBoundingClientRect();
          return { top, left, height };
        }),
        colours: new Set(ink).size,
      };
    });
}

test("a code field is there to read and type in before its colours, which move nothing", async ({
  page,
}) => {
  const created = await page.request.post(
    "/admin/api/collections/posts/entries",
    {
      data: {
        title: "Code before its colours",
        slug: `code-before-its-colours-${Date.now()}`,
        customScript: CODE,
      },
    }
  );
  expect(created.ok(), await created.text()).toBe(true);
  const { item } = (await created.json()) as { item: { id: string } };

  const grammar = await holdTheGrammar(page);
  await gotoAdmin(page, `/collections/posts/${item.id}`);
  const editor = page.getByRole("textbox", {
    name: "Custom Script",
    exact: true,
  });
  await expect(editor).toContainText("greet", { timeout: 30_000 });
  await expect.poll(grammar.held).toBeGreaterThan(0);

  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("\ngreet(1);");
  const before = await lines(page);
  expect(before.text).toEqual([...CODE.split("\n"), "greet(1);"]);
  expect(before.colours).toBe(1);

  grammar.letThrough();
  await expect
    .poll(async () => (await lines(page)).colours, { timeout: 30_000 })
    .toBeGreaterThan(2);
  const after = await lines(page);
  expect(after.text).toEqual(before.text);
  // Within half a pixel: the editor lays its columns out again, a hair apart.
  expect(after.places).toHaveLength(before.places.length);
  after.places.forEach((place, line) => {
    for (const side of ["top", "left", "height"] as const) {
      expect(place[side], `line ${line + 1}, ${side}`).toBeCloseTo(
        before.places[line][side],
        0
      );
    }
  });

  // Typing goes on where it was.
  await page.keyboard.type(" // again");
  await expect(editor).toContainText("greet(1); // again");
});
