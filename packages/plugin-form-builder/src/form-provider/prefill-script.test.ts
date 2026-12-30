/**
 * The page module's part for hidden fields filled from the page: each one
 * takes its value from the page it is sent from (a parameter of its address,
 * its path, title, address or the page before it), filled once the module
 * runs and again as the form is sent; one whose source gives nothing is
 * left empty, so the form's own value is sent.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { botCheckScriptRoute } from "./bot-check-script";
import "./page-window.test-setup";

/** The module as the plugin's route serves it. */
async function servedModule(): Promise<string> {
  const route = botCheckScriptRoute();
  return await (await (route.handler as () => Response)()).text();
}

// A browser runs the module once per page; these tests run it once per test
// in one document, so each run's observer stops with its test.
const observers: MutationObserver[] = [];
const NativeObserver = window.MutationObserver;
window.MutationObserver = class extends NativeObserver {
  constructor(callback: MutationCallback) {
    super(callback);
    observers.push(this);
  }
};

afterEach(() => {
  for (const observer of observers.splice(0)) observer.disconnect();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  document.title = "";
  window.history.replaceState(null, "", "/");
});

/** A form with one hidden field filled from `source`. */
function formFilledFrom(source: string, param?: string): HTMLInputElement {
  const named =
    param === undefined ? "" : ` data-forms-prefill-param="${param}"`;
  document.body.innerHTML = `<form><input type="hidden" name="filled" value="" data-forms-prefill="${source}"${named}><input type="hidden" name="fixed" value=""><button>Send</button></form>`;
  return document.querySelector<HTMLInputElement>('input[name="filled"]')!;
}

describe("a hidden field filled from the page", () => {
  it("takes a parameter of the page's address", async () => {
    window.history.replaceState(
      null,
      "",
      "/pricing?utm_source=newsletter&utm_campaign=spring%20sale#top"
    );
    const filled = formFilledFrom("query", "utm_campaign");
    new Function(await servedModule())();
    expect(filled.value).toBe("spring sale");
    // A hidden field filled from nothing is left as drawn.
    expect(
      document.querySelector<HTMLInputElement>('input[name="fixed"]')!.value
    ).toBe("");
  });

  it("takes the page's path, title, address without its fragment, or the page before it", async () => {
    window.history.replaceState(null, "", "/pricing?plan=pro#faq");
    document.title = "Pricing";
    vi.spyOn(document, "referrer", "get").mockReturnValue(
      "https://search.example/"
    );
    const module = await servedModule();
    for (const [source, value] of [
      ["path", "/pricing"],
      ["title", "Pricing"],
      ["url", `${window.location.origin}/pricing?plan=pro`],
      ["referrer", "https://search.example/"],
    ] as const) {
      const filled = formFilledFrom(source);
      new Function(module)();
      expect(filled.value).toBe(value);
      for (const observer of observers.splice(0)) observer.disconnect();
    }
  });

  it("is left empty where its source gives nothing, so the form's own value is sent", async () => {
    window.history.replaceState(null, "", "/pricing?other=1");
    const filled = formFilledFrom("query", "utm_campaign");
    new Function(await servedModule())();
    expect(filled.value).toBe("");
  });

  it("is filled again as the form is sent, from the page as it is then", async () => {
    window.history.replaceState(null, "", "/pricing");
    document.title = "Pricing";
    const filled = formFilledFrom("title");
    new Function(await servedModule())();
    document.title = "Pricing, yearly";
    filled.form!.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(filled.value).toBe("Pricing, yearly");
  });

  it("keeps no more than 2,000 characters", async () => {
    window.history.replaceState(null, "", `/p?ref=${"x".repeat(3000)}`);
    const filled = formFilledFrom("query", "ref");
    new Function(await servedModule())();
    expect(filled.value).toBe("x".repeat(2000));
  });

  it("cuts a value at whole characters, never inside one", async () => {
    window.history.replaceState(
      null,
      "",
      `/p?ref=${"x".repeat(1999)}${encodeURIComponent("😀".repeat(3))}`
    );
    const filled = formFilledFrom("query", "ref");
    new Function(await servedModule())();
    expect(filled.value).toBe(`${"x".repeat(1999)}😀`);
  });

  it("fills a form that arrives after the module runs", async () => {
    window.history.replaceState(null, "", "/pricing?utm_source=ad");
    new Function(await servedModule())();
    document.body.insertAdjacentHTML(
      "beforeend",
      `<form><input type="hidden" name="source" value="" data-forms-prefill="query" data-forms-prefill-param="utm_source"></form>`
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(
      document.querySelector<HTMLInputElement>('input[name="source"]')!.value
    ).toBe("ad");
  });
});
