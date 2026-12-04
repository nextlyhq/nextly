// @vitest-environment jsdom
/**
 * The page module's part for choices: a set of checkboxes asking for a
 * number of picks says so in the browser before the form is sent, and a
 * shuffled list is put in a new order for each visitor, "Other" kept last.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { botCheckScriptRoute } from "./bot-check-script";

/** The module as the plugin's route serves it. */
async function servedModule(): Promise<string> {
  // The route answers with the module alone, reading nothing it is handed.
  const route = botCheckScriptRoute();
  return await (await (route.handler as () => Response)()).text();
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

/** A set of checkboxes as the Form block draws a provider's. */
function choices(data: string, values: string[], other = false): string {
  const boxes = values
    .map(
      value =>
        `<label class="choice"><input type="checkbox" name="toppings" value="${value}">${value}</label>`
    )
    .join("");
  const last = other
    ? `<div data-nx-choice-other=""><label class="choice"><input type="checkbox" name="toppings" value="__other">Other</label><input type="text" name="toppings:other"></div>`
    : "";
  return `<form><fieldset ${data} aria-describedby="f-error"><legend>Toppings</legend><div data-nx-choices="list" ${data.includes("shuffle") ? "data-nx-shuffle" : ""}>${boxes}${last}</div><p id="f-error" data-nx-form-error="" hidden></p></fieldset><button>Send</button></form>`;
}

const ticked = (value: string) =>
  document.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;

describe("the number of picks, in the browser", () => {
  it("holds the send until the count fits, with the rule's own words", async () => {
    document.body.innerHTML = choices(
      'data-forms-picks-min="2" data-forms-picks-max="3" data-forms-picks-message="Please choose 2 to 3."',
      ["ham", "egg", "kale", "corn"]
    );
    new Function(await servedModule())();
    ticked("ham").click();
    expect(ticked("ham").validationMessage).toBe("Please choose 2 to 3.");
    expect(document.querySelector("form")!.checkValidity()).toBe(false);

    ticked("egg").click();
    expect(document.querySelector("form")!.checkValidity()).toBe(true);

    ticked("kale").click();
    ticked("corn").click();
    expect(document.querySelector("form")!.checkValidity()).toBe(false);
  });

  it("leaves none picked to the field's own requirement", async () => {
    document.body.innerHTML = choices(
      'data-forms-picks-min="2" data-forms-picks-message="Please choose at least 2."',
      ["ham", "egg"]
    );
    new Function(await servedModule())();
    expect(document.querySelector("form")!.checkValidity()).toBe(true);
  });

  it("marks nothing on the page it readies, so the page stays as drawn", async () => {
    document.body.innerHTML = choices(
      'data-forms-picks-min="2" data-forms-picks-message="Please choose at least 2."',
      ["ham", "egg"]
    );
    const before = document.body.innerHTML;
    new Function(await servedModule())();
    expect(document.body.innerHTML).toBe(before);
  });
});

describe("shuffled choices", () => {
  /** What each slot of the list's shadow root was given, in order. */
  const assigned = new WeakMap<HTMLSlotElement, Element[]>();
  beforeEach(() => {
    // jsdom has shadow roots but no manual slot assignment; the stand-in
    // records what each slot is given, as a browser renders it.
    Object.defineProperty(HTMLSlotElement.prototype, "assign", {
      configurable: true,
      value(this: HTMLSlotElement, ...nodes: Element[]) {
        assigned.set(this, nodes);
      },
    });
  });

  const shownOrder = () => {
    const host = document.querySelector<HTMLElement>("[data-nx-shuffle]")!;
    return [...(host.shadowRoot?.querySelectorAll("slot") ?? [])].map(
      slot =>
        (assigned.get(slot)?.[0] as HTMLElement | undefined)
          ?.querySelector("input")
          ?.getAttribute("value") ?? "?"
    );
  };

  it("shows the choices in a new order, Other kept last, never moving them", async () => {
    document.body.innerHTML = choices(
      "data-forms-shuffle",
      ["a", "b", "c", "d", "e"],
      true
    );
    const drawn = document.body.innerHTML;
    // A fixed run of draws, so the new order is known.
    const draws = [0.1, 0.9, 0.3, 0.7, 0.5];
    vi.spyOn(Math, "random").mockImplementation(() => draws.shift() ?? 0.5);
    new Function(await servedModule())();
    const order = shownOrder();
    // Must-be-found: every choice is shown, once.
    expect([...order].sort()).toEqual(["__other", "a", "b", "c", "d", "e"]);
    expect(order.slice(0, 5)).not.toEqual(["a", "b", "c", "d", "e"]);
    expect(order.at(-1)).toBe("__other");
    // The page's own nodes are exactly as drawn.
    expect(document.body.innerHTML).toBe(drawn);
  });

  it("shows the list once ordered, by a rule the document adopts", async () => {
    // jsdom has no constructed style sheets; the stand-in keeps the rules.
    const rules: string[] = [];
    class FakeSheet {
      cssRules = rules;
      insertRule(rule: string, at: number) {
        rules.splice(at, 0, rule);
        return at;
      }
    }
    vi.stubGlobal("CSSStyleSheet", FakeSheet);
    Object.defineProperty(document, "adoptedStyleSheets", {
      configurable: true,
      writable: true,
      value: [],
    });
    document.body.innerHTML = choices("data-forms-shuffle", ["a", "b"]);
    const drawn = document.body.innerHTML;
    new Function(await servedModule())();
    expect(rules).toEqual([
      'fieldset:has(> [id="f-error"]) > [data-nx-shuffle]{opacity:1;animation:none}',
    ]);
    expect(document.body.innerHTML).toBe(drawn);
  });
});
