/**
 * A run's own style in the shared inline editor: set and cleared over the
 * selection, reported for it, and, for a host that stores a value no browser
 * draws, drawn live while the passage keeps the stored form.
 *
 * The host here is a stand-in with a form of its own: it stores `house(<name>)`
 * and draws it as `var(--h-<name>, house(<name>))`. Run on the real editor.
 *
 * @module lib/rich-text/inline-editor-styles.test
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  loadInlineRichTextEditor,
  type InlineAttachOptions,
  type InlineRichTextSession,
  type InlineStyleForms,
} from "../inline-editor";
import { rewriteStyles } from "../inline-styles";

// jsdom defines neither class Lexical tells a paste by (it compares names).
beforeAll(() => {
  class DragEvent extends Event {}
  class ClipboardEvent extends Event {}
  if (!("DragEvent" in globalThis)) vi.stubGlobal("DragEvent", DragEvent);
  if (!("ClipboardEvent" in globalThis))
    vi.stubGlobal("ClipboardEvent", ClipboardEvent);
});

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

const HOUSE: InlineStyleForms = {
  draw: style =>
    style.replace(/(?<!, )house\((\w+)\)/g, "var(--h-$1, house($1))"),
  store: style => style.replace(/var\(--h-\w+, (house\(\w+\))\)/g, "$1"),
  keepPasted: style =>
    /(?:^|;)\s*color: house\(\w+\)/.exec(style)?.[0].replace(/^;\s*/, "") ?? "",
};

/** A one-paragraph host whose restriction keeps whatever it is given. */
const KEEPS_ALL = {
  restrict: (value: unknown) => ({ value, dropped: false }),
};

const run = (text: string, style = "", format = 0) => ({
  type: "text",
  text,
  format,
  style,
});

const passage = (...runs: unknown[]) => ({
  root: { type: "root", children: [{ type: "paragraph", children: runs }] },
});

async function attach(
  value: unknown,
  options: InlineAttachOptions = { styles: HOUSE }
): Promise<{ session: InlineRichTextSession; element: HTMLElement }> {
  const editor = await loadInlineRichTextEditor();
  const element = document.createElement("div");
  document.body.append(element);
  const attachment = editor.attach(element, value, options);
  if (attachment.status === "refused")
    throw new Error(`the editor refused this passage: ${attachment.reason}`);
  attachment.session.focus(0);
  await settle();
  return { session: attachment.session, element };
}

/** Let the editor's queued updates land. */
async function settle(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0));
}

/** Select characters `start` to `end` across the passage's drawn text. */
function select(element: HTMLElement, start: number, end: number): void {
  const walker = document.createTreeWalker(element, 4);
  const range = document.createRange();
  let seen = 0;
  let placedStart = false;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const size = node.textContent?.length ?? 0;
    if (!placedStart && start <= seen + size) {
      range.setStart(node, start - seen);
      placedStart = true;
    }
    if (end <= seen + size) {
      range.setEnd(node, end - seen);
      break;
    }
    seen += size;
  }
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
}

interface Run {
  text: string;
  style: string;
  format: number;
}

/** The stored runs, in order. */
function runsOf(session: InlineRichTextSession): Run[] {
  const out: Run[] = [];
  const walk = (node: Record<string, unknown>): void => {
    if (typeof node.text === "string")
      out.push({
        text: node.text,
        style: String(node.style ?? ""),
        format: Number(node.format ?? 0),
      });
    for (const kid of (node.children ?? []) as Record<string, unknown>[])
      walk(kid);
  };
  walk((session.read() as { root: Record<string, unknown> }).root);
  return out;
}

/** The style each drawn run carries, by its words. */
const drawnStyle = (element: HTMLElement, text: string): string | null =>
  [...element.querySelectorAll("span")]
    .find(span => span.textContent === text)
    ?.getAttribute("style") ?? null;

describe("what a blank line would give words typed into it", () => {
  const blank = (textStyle: string) => ({
    type: "paragraph",
    children: [],
    textStyle,
  });

  it("holds no value of the host's, stored or drawn, and keeps the rest", () => {
    const given = (...styles: string[]) => ({
      root: { type: "root", children: styles.map(blank) },
    });
    const left = (value: ReturnType<typeof given>) =>
      value.root.children.map(line => line.textStyle);
    const drawn = given("color: var(--h-red, house(red));", "font-size: 9px;");
    rewriteStyles(drawn, HOUSE.store);
    expect(left(drawn)).toEqual([undefined, "font-size: 9px;"]);
    const stored = given("color: house(red);", "font-size: 9px;");
    rewriteStyles(stored, HOUSE.draw);
    expect(left(stored)).toEqual([undefined, "font-size: 9px;"]);
  });

  it("is not given back by the editor for a line that was stored with one", async () => {
    const { session } = await attach({
      root: {
        type: "root",
        children: [
          { type: "paragraph", children: [run("Hello")] },
          blank("color: house(red);"),
        ],
      },
    });
    expect(JSON.stringify(session.read())).not.toContain("house(");
    session.detach();
  });
});

describe("a run's style stored with a priority", () => {
  it("is said as its value alone, and keeps the priority when another is set", async () => {
    const { session, element } = await attach(
      passage(run("Hello", "color: house(sea) !important"))
    );
    select(element, 0, 5);
    await settle();
    expect(session.selection()?.styles.color).toBe("house(sea)");
    session.setStyle("background-color", "house(sun)");
    const [held] = runsOf(session);
    expect(held?.style).toContain("color: house(sea) !important");
    expect(held?.style).toContain("background-color: house(sun)");
  });
});

describe("a run's style, set over the selection", () => {
  it("goes on the selected words alone and comes off again", async () => {
    const { session, element } = await attach(passage(run("Hello world")), {});
    select(element, 0, 5);
    session.setStyle("color", "#ff0000");
    expect(runsOf(session)).toEqual([
      { text: "Hello", style: "color: #ff0000;", format: 0 },
      { text: " world", style: "", format: 0 },
    ]);
    session.setStyle("color", null);
    // Equal runs join again, so nothing is left of the press.
    expect(runsOf(session)).toEqual([
      { text: "Hello world", style: "", format: 0 },
    ]);
    session.detach();
  });

  it("leaves the run's other style and its marks alone", async () => {
    const { session, element } = await attach(
      passage(run("Hello", "font-size: 20px;", 1)),
      {}
    );
    select(element, 0, 5);
    session.setStyle("color", "#ff0000");
    session.setStyle("background-color", "#ffff00");
    session.setStyle("color", null);
    expect(runsOf(session)).toEqual([
      {
        text: "Hello",
        style: "font-size: 20px;background-color: #ffff00;",
        format: 1,
      },
    ]);
    session.detach();
  });

  it("is what the next typed words take, from a caret", async () => {
    const { session } = await attach(passage(run("Hello")));
    session.setStyle("color", "house(red)");
    expect(session.selection()?.styles.color).toBe("house(red)");
    expect(runsOf(session)).toEqual([{ text: "Hello", style: "", format: 0 }]);
    session.detach();
  });
});

describe("what the selection holds of a style", () => {
  it("is the stored value, nothing, or a mix, told apart", async () => {
    const { session, element } = await attach(
      passage(
        run("red", "color: house(red);"),
        run("blue", "color: house(blue);"),
        run("none")
      )
    );
    // Let each selection land before the next, as a browser's own events do.
    const held = async (start: number, end: number) => {
      select(element, start, end);
      await settle();
      return session.selection()?.styles;
    };
    expect(await held(0, 3)).toEqual({
      color: "house(red)",
      "background-color": null,
    });
    expect((await held(7, 11))?.color).toBeNull();
    expect((await held(0, 7))?.color).toBe("mixed");
    // Colored words beside words with none differ too.
    expect((await held(4, 11))?.color).toBe("mixed");
    session.detach();
  });
});

describe("a host whose stored value no browser draws", () => {
  const STORED = [
    { text: "Plain ", style: "", format: 0 },
    { text: "red", style: "color: house(red);", format: 0 },
  ];

  it("is drawn live on attaching, and read back exactly as stored", async () => {
    const { session, element } = await attach(
      passage(run("Plain "), run("red", "color: house(red);"))
    );
    expect(drawnStyle(element, "red")).toContain("var(--h-red");
    expect(runsOf(session)).toEqual(STORED);
    session.detach();
  });

  it("is drawn live when it is set, and undone as one change", async () => {
    const { session, element } = await attach(passage(run("Hello")));
    select(element, 0, 5);
    await settle();
    session.setStyle("background-color", "house(sun)");
    expect(drawnStyle(element, "Hello")).toContain("var(--h-sun");
    expect(runsOf(session)[0]?.style).toBe("background-color: house(sun);");
    element.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "z",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
    );
    await settle();
    expect(runsOf(session)).toEqual([{ text: "Hello", style: "", format: 0 }]);
    session.detach();
  });

  it("is told to a one-paragraph host as stored, and its answer is drawn", async () => {
    const told: unknown[] = [];
    const restrict = vi.fn((value: unknown) => {
      const text = JSON.stringify(value);
      // Nothing of the drawn form reaches the host.
      expect(text).not.toContain("var(--h-");
      // Leaves underlined words out of it, as a restriction that drops would.
      const kept = text.includes('"format":8')
        ? passage(run("red", "color: house(red);"))
        : undefined;
      return kept === undefined
        ? { value, dropped: false }
        : { value: kept, dropped: true };
    });
    const { session, element } = await attach(
      passage(run("red", "color: house(red);"), run("under", "", 8)),
      { styles: HOUSE, paragraph: { restrict, onChange: v => told.push(v) } }
    );
    select(element, 0, 3);
    session.format("bold");
    await settle();
    expect(restrict).toHaveBeenCalled();
    expect(runsOf(session).map(each => each.style)).toEqual([
      "color: house(red);",
    ]);
    expect(drawnStyle(element, "red")).toContain("var(--h-red");
    expect(JSON.stringify(told)).not.toContain("var(--h-");
    session.detach();
  });
});

describe("a passage held to one paragraph", () => {
  it("keeps a fixed color its words have as they are edited, though a paste of one is not kept", async () => {
    const told: unknown[] = [];
    const { session, element } = await attach(
      passage(run("fixed", "color: #123456;"), run(" plain")),
      {
        styles: HOUSE,
        paragraph: { ...KEEPS_ALL, onChange: v => told.push(v) },
      }
    );
    expect(drawnStyle(element, "fixed")).toContain("color");
    select(element, 0, 5);
    session.format("bold");
    await settle();
    expect(runsOf(session)).toEqual([
      { text: "fixed", style: "color: #123456;", format: 1 },
      { text: " plain", style: "", format: 0 },
    ]);
    expect(JSON.stringify(told.at(-1))).toContain("color: #123456;");
    session.detach();
  });
});

describe("a paste of words with a style", () => {
  /** A copy from another passage of this editor, as the clipboard carries it. */
  async function pasteRuns(element: HTMLElement, runs: unknown[]) {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    const data: Record<string, string> = {
      "application/x-lexical-editor": JSON.stringify({
        namespace: "nextly-canvas-inline",
        nodes: runs,
      }),
      "text/plain": "pasted",
    };
    Object.defineProperty(event, "clipboardData", {
      value: {
        types: Object.keys(data),
        files: [],
        items: [],
        getData: (type: string) => data[type] ?? "",
      },
    });
    element.dispatchEvent(event);
    await settle();
  }

  const COPIED = [
    {
      ...run("pasted", "color: var(--h-red, house(red));font-size: 40px;"),
      detail: 0,
      mode: "normal",
      version: 1,
    },
    {
      ...run(" fixed", "color: #123456;"),
      detail: 0,
      mode: "normal",
      version: 1,
    },
  ];

  it.each<[string, InlineAttachOptions]>([
    ["a whole passage", { styles: HOUSE }],
    ["one paragraph", { styles: HOUSE, paragraph: KEEPS_ALL }],
  ])(
    "keeps only what the host names in %s, and draws it",
    async (_, options) => {
      const { session, element } = await attach(passage(), options);
      await pasteRuns(element, COPIED);
      expect(runsOf(session)).toEqual([
        { text: "pasted", style: "color: house(red)", format: 0 },
        { text: " fixed", style: "", format: 0 },
      ]);
      expect(drawnStyle(element, "pasted")).toContain("var(--h-red");
      session.detach();
    }
  );

  it("CONTROL: keeps no style for a host that names none", async () => {
    const { session, element } = await attach(passage(), {});
    await pasteRuns(element, COPIED);
    expect(runsOf(session)).toEqual([
      { text: "pasted fixed", style: "", format: 0 },
    ]);
    session.detach();
  });
});
