// @vitest-environment jsdom
/**
 * The plugin's own script on a page drawing one of its forms, run in a
 * document: what it does before Google's or Cloudflare's script has loaded,
 * and the browser token it makes for one response per browser.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { BOT_CHECK_SCRIPT, botCheckScriptRoute } from "./bot-check-script";
import { CHOICE_SCRIPT } from "./choice-script";
import { PREFILL_SCRIPT } from "./prefill-script";
import { UPLOAD_SCRIPT } from "./upload-script";

// A browser runs the module once per page; these tests run it once per test
// in one document. Each run's observer is recorded so it stops with its test,
// rather than readying the next test's forms as a second instance.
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
  delete (window as unknown as Record<string, unknown>).turnstile;
  document.body.innerHTML = "";
  document.head.innerHTML = "";
  delete (window as unknown as Record<string, unknown>).grecaptcha;
  localStorage.clear();
});

/** A visitor's first use of `form`: focus moving into it. */
function firstUse(form: HTMLFormElement): void {
  form.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
}

/** Run the module's body in this document. */
function run(): void {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function(BOT_CHECK_SCRIPT)();
}

describe("the forms plugin's page script", () => {
  it("holds a reCAPTCHA form's send until its token is made, even before Google's script loads", async () => {
    document.body.innerHTML = `<form><input type="hidden" name="g-recaptcha-response" value="" data-forms-bot-check="recaptcha" data-forms-site-key="site-1"></form>`;
    const form = document.querySelector("form") as HTMLFormElement;
    const send = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => undefined);
    const posted = () => send.mock.calls.length;
    run();
    // Sent before the widget's script has loaded: held, not posted empty.
    const early = new Event("submit", { cancelable: true });
    form.dispatchEvent(early);
    expect(early.defaultPrevented).toBe(true);
    expect(posted()).toBe(0);

    // The script arrives; the send goes on with its token.
    (window as unknown as Record<string, unknown>).grecaptcha = {
      ready: (callback: () => void) => callback(),
      execute: async () => "token-1",
    };
    const tag = document.head.querySelector("script");
    tag?.dispatchEvent(new Event("load"));
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect((document.querySelector("input") as HTMLInputElement).value).toBe(
      "token-1"
    );
    expect(posted()).toBe(1);
  });

  it("readies a form that arrives after it runs, and readies each form once", async () => {
    // The module is async and may be cached, so it can run before the body
    // is parsed or a streamed form arrives: forms added later still get their
    // browser token and their held send.
    const send = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => undefined);
    run();
    document.body.insertAdjacentHTML(
      "beforeend",
      `<form><input type="hidden" name="nextly-browser-token" value="" data-forms-browser-token=""><input type="hidden" name="g-recaptcha-response" value="" data-forms-bot-check="recaptcha" data-forms-site-key="site-1"></form>`
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    const token = document.querySelector(
      "input[data-forms-browser-token]"
    ) as HTMLInputElement;
    expect(token.value).not.toBe("");
    const form = document.querySelector("form") as HTMLFormElement;
    const early = new Event("submit", { cancelable: true });
    form.dispatchEvent(early);
    expect(early.defaultPrevented).toBe(true);
    // Another change to the page readies nothing twice: one listener, so
    // one send once the token is made.
    document.body.append(document.createElement("p"));
    await new Promise(resolve => setTimeout(resolve, 0));
    (window as unknown as Record<string, unknown>).grecaptcha = {
      ready: (callback: () => void) => callback(),
      execute: async () => "token-1",
    };
    document.head.querySelector("script")?.dispatchEvent(new Event("load"));
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(send.mock.calls.length).toBe(1);
  });

  it("fills a browser token, the same one each time on this browser", () => {
    const draw = () => {
      document.body.innerHTML = `<form><input type="hidden" name="nextly-browser-token" value="" data-forms-browser-token=""></form>`;
      run();
      return (document.querySelector("input") as HTMLInputElement).value;
    };
    const first = draw();
    expect(first).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(draw()).toBe(first);
  });
});

describe("a Turnstile form", () => {
  it("holds a send until the widget gives its token, then sends it once", async () => {
    document.body.innerHTML = `<form><input type="hidden" name="cf-turnstile-response" value="" data-forms-bot-check="turnstile" data-forms-site-key="site-1"></form>`;
    const form = document.querySelector("form") as HTMLFormElement;
    const send = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => undefined);
    const posted = () => send.mock.calls.length;
    let solved: ((token: string) => void) | undefined;
    (window as unknown as Record<string, unknown>).turnstile = {
      render: (
        _box: unknown,
        options: { callback: (token: string) => void }
      ) => {
        solved = options.callback;
      },
    };
    run();
    // Sent while Cloudflare's script loads or its check is pending: held.
    const early = new Event("submit", { cancelable: true });
    form.dispatchEvent(early);
    expect(early.defaultPrevented).toBe(true);
    expect(posted()).toBe(0);

    document.head.querySelector("script")?.dispatchEvent(new Event("load"));
    await new Promise(resolve => setTimeout(resolve, 0));
    solved?.("token-2");
    expect((document.querySelector("input") as HTMLInputElement).value).toBe(
      "token-2"
    );
    expect(posted()).toBe(1);
  });
});

describe("a token spent by a send", () => {
  /** Let a send's own turn end, as a page that answers in place goes on. */
  const after = () => new Promise(resolve => setTimeout(resolve, 0));

  it("is cleared once a Turnstile form is sent, and the widget asked for a new one", async () => {
    document.body.innerHTML = `<form><input type="hidden" name="cf-turnstile-response" value="" data-forms-bot-check="turnstile" data-forms-site-key="site-1"></form>`;
    const form = document.querySelector("form") as HTMLFormElement;
    const input = document.querySelector("input") as HTMLInputElement;
    vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(
      () => undefined
    );
    let solved: ((token: string) => void) | undefined;
    const reset = vi.fn();
    (window as unknown as Record<string, unknown>).turnstile = {
      render: (
        _box: unknown,
        options: { callback: (token: string) => void }
      ) => {
        solved = options.callback;
        return "widget-1";
      },
      reset,
    };
    run();
    // The visitor starts filling the form in, which loads the widget.
    firstUse(form);
    document.head.querySelector("script")?.dispatchEvent(new Event("load"));
    await after();
    solved?.("token-1");

    // Sent with its token, and answered without leaving the page: the
    // posted data was read during the send, so the token goes after it.
    const sent = new Event("submit", { cancelable: true });
    form.dispatchEvent(sent);
    expect(sent.defaultPrevented).toBe(false);
    expect(input.value).toBe("token-1");
    await after();
    expect(input.value).toBe("");
    expect(reset).toHaveBeenCalledWith("widget-1");

    // The next send waits for the new token, never posting the spent one.
    const next = new Event("submit", { cancelable: true });
    form.dispatchEvent(next);
    expect(next.defaultPrevented).toBe(true);
  });

  it("is cleared once a reCAPTCHA form is sent, so the next send makes its own", async () => {
    document.body.innerHTML = `<form><input type="hidden" name="g-recaptcha-response" value="token-1" data-forms-bot-check="recaptcha" data-forms-site-key="site-1"></form>`;
    const form = document.querySelector("form") as HTMLFormElement;
    const input = document.querySelector("input") as HTMLInputElement;
    run();
    const sent = new Event("submit", { cancelable: true });
    form.dispatchEvent(sent);
    expect(sent.defaultPrevented).toBe(false);
    await after();
    expect(input.value).toBe("");
    const next = new Event("submit", { cancelable: true });
    form.dispatchEvent(next);
    expect(next.defaultPrevented).toBe(true);
  });

  it("is kept by a send held before it goes", async () => {
    document.body.innerHTML = `<form><input type="hidden" name="g-recaptcha-response" value="token-1" data-forms-bot-check="recaptcha" data-forms-site-key="site-1"></form>`;
    const form = document.querySelector("form") as HTMLFormElement;
    const input = document.querySelector("input") as HTMLInputElement;
    // Another check holds the send first, as the file uploads' hold does.
    form.addEventListener("submit", event => event.preventDefault(), {
      capture: true,
    });
    run();
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await after();
    expect(input.value).toBe("token-1");
  });
});

describe("a send resumed once its token is made", () => {
  it("is made as a send, so every other check on the form is asked again", async () => {
    document.body.innerHTML = `<form><input type="hidden" name="g-recaptcha-response" value="" data-forms-bot-check="recaptcha" data-forms-site-key="site-1"></form>`;
    const form = document.querySelector("form") as HTMLFormElement;
    vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(
      () => undefined
    );
    run();
    // Another check on the same form, as the file uploads' is: it sees the
    // resumed send only if it is sent as a send, not posted around it.
    const seen = vi.fn();
    form.addEventListener("submit", event => {
      if ((event as SubmitEvent).defaultPrevented) return;
      seen();
      event.preventDefault();
    });
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    (window as unknown as Record<string, unknown>).grecaptcha = {
      ready: (callback: () => void) => callback(),
      execute: async () => "token-1",
    };
    document.head.querySelector("script")?.dispatchEvent(new Event("load"));
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(seen).toHaveBeenCalledTimes(1);
  });
});

describe("a Turnstile token that expires", () => {
  it("is cleared, so a send made before the next token is held, not posted stale", async () => {
    document.body.innerHTML = `<form><input type="hidden" name="cf-turnstile-response" value="" data-forms-bot-check="turnstile" data-forms-site-key="site-1"></form>`;
    const form = document.querySelector("form") as HTMLFormElement;
    const input = document.querySelector("input") as HTMLInputElement;
    vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(
      () => undefined
    );
    let options: Record<string, (token?: string) => void> = {};
    (window as unknown as Record<string, unknown>).turnstile = {
      render: (_box: HTMLElement, given: typeof options) => {
        options = given;
      },
    };
    run();
    firstUse(form);
    document.head.querySelector("script")?.dispatchEvent(new Event("load"));
    await new Promise(resolve => setTimeout(resolve, 0));
    options.callback?.("token-1");
    expect(input.value).toBe("token-1");
    // The token lapses: it must not be posted, since the server refuses it
    // and keeps the send as spam.
    options["expired-callback"]?.();
    expect(input.value).toBe("");
    const send = new Event("submit", { cancelable: true });
    form.dispatchEvent(send);
    expect(send.defaultPrevented).toBe(true);
  });
});

describe("a form with a field named submit", () => {
  it("still sends, through the form's own submit, not the field", async () => {
    const send = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => undefined);
    try {
      document.body.innerHTML = `<form><input name="submit" value="x"><input type="hidden" name="cf-turnstile-response" value="" data-forms-bot-check="turnstile" data-forms-site-key="site-1"></form>`;
      let solved: ((token: string) => void) | undefined;
      (window as unknown as Record<string, unknown>).turnstile = {
        render: (
          _box: unknown,
          options: { callback: (token: string) => void }
        ) => {
          solved = options.callback;
        },
      };
      const form = document.querySelector("form") as HTMLFormElement;
      // As a browser does: a control named `submit` is the form's `submit`.
      Object.defineProperty(form, "submit", {
        value: form.querySelector('input[name="submit"]'),
      });
      run();
      form.dispatchEvent(new Event("submit", { cancelable: true }));
      document.head.querySelector("script")?.dispatchEvent(new Event("load"));
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(() => solved?.("token-3")).not.toThrow();
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      send.mockRestore();
      delete (window as unknown as Record<string, unknown>).turnstile;
    }
  });
});

describe("the provider's script", () => {
  /** The provider scripts the page has asked for. */
  const loaded = () =>
    [...document.head.querySelectorAll("script")].map(tag => tag.src);

  it("is not loaded with the page, only once a visitor first uses the form", () => {
    document.body.innerHTML = `<form><input name="email"><input type="hidden" name="cf-turnstile-response" value="" data-forms-bot-check="turnstile" data-forms-site-key="site-1"></form>`;
    run();
    expect(loaded()).toEqual([]);

    (
      document.querySelector('input[name="email"]') as HTMLInputElement
    ).dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(loaded()).toEqual([
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit",
    ]);
  });

  it("is loaded by a press, a key or a send as much as by focus", () => {
    for (const first of [
      new PointerEvent("pointerdown", { bubbles: true }),
      new KeyboardEvent("keydown", { bubbles: true }),
      new Event("submit", { bubbles: true, cancelable: true }),
    ]) {
      document.head.innerHTML = "";
      document.body.innerHTML = `<form><input name="email"><input type="hidden" name="g-recaptcha-response" value="" data-forms-bot-check="recaptcha" data-forms-site-key="site-1"></form>`;
      run();
      expect(loaded()).toEqual([]);
      const target =
        first.type === "submit"
          ? (document.querySelector("form") as HTMLFormElement)
          : (document.querySelector('input[name="email"]') as HTMLInputElement);
      target.dispatchEvent(first);
      expect(loaded()).toEqual([
        "https://www.google.com/recaptcha/api.js?render=site-1",
      ]);
      for (const observer of observers.splice(0)) observer.disconnect();
    }
  });

  it("is loaded once however many times and forms are used, and not for another form's use", () => {
    document.body.innerHTML = `<form id="a"><input name="email"><input type="hidden" name="cf-turnstile-response" value="" data-forms-bot-check="turnstile" data-forms-site-key="site-1"></form><form id="b"><input name="email"><input type="hidden" name="cf-turnstile-response" value="" data-forms-bot-check="turnstile" data-forms-site-key="site-1"></form><form id="c"><input name="q"></form>`;
    (window as unknown as Record<string, unknown>).turnstile = {
      render: () => "widget",
    };
    run();
    const focus = (selector: string) =>
      (document.querySelector(selector) as HTMLInputElement).dispatchEvent(
        new FocusEvent("focusin", { bubbles: true })
      );
    // A form with no check, such as a search box, loads nothing.
    focus("#c input");
    expect(loaded()).toHaveLength(0);
    focus("#a input");
    focus("#a input");
    focus("#b input");
    expect(loaded()).toHaveLength(1);
  });

  it("draws each form's widget once that form is used, not before", async () => {
    document.body.innerHTML = `<form id="a"><input name="email"><input type="hidden" name="cf-turnstile-response" value="" data-forms-bot-check="turnstile" data-forms-site-key="site-1"></form><form id="b"><input name="email"><input type="hidden" name="cf-turnstile-response" value="" data-forms-bot-check="turnstile" data-forms-site-key="site-1"></form>`;
    const render = vi.fn((_box: unknown) => "widget");
    (window as unknown as Record<string, unknown>).turnstile = { render };
    run();
    (document.querySelector("#a input") as HTMLInputElement).dispatchEvent(
      new FocusEvent("focusin", { bubbles: true })
    );
    document.head.querySelector("script")?.dispatchEvent(new Event("load"));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(render).toHaveBeenCalledTimes(1);
    expect(render.mock.calls[0]?.[0]).toBe(
      document.querySelector("#a input[type=hidden]")?.nextElementSibling
    );

    // Used again once its widget is drawn: no second widget in its box.
    (document.querySelector("#a input") as HTMLInputElement).dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true })
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("sends a reCAPTCHA form once when it is sent twice while Google's script loads", async () => {
    document.body.innerHTML = `<form><input type="hidden" name="g-recaptcha-response" value="" data-forms-bot-check="recaptcha" data-forms-site-key="site-1"></form>`;
    const form = document.querySelector("form") as HTMLFormElement;
    const send = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => undefined);
    const execute = vi.fn(async () => "token-1");
    run();
    // A double press on a slow connection: both held, one token asked for.
    for (const _ of [1, 2]) {
      const press = new Event("submit", { cancelable: true });
      form.dispatchEvent(press);
      expect(press.defaultPrevented).toBe(true);
    }
    (window as unknown as Record<string, unknown>).grecaptcha = {
      ready: (callback: () => void) => callback(),
      execute,
    };
    document.head.querySelector("script")?.dispatchEvent(new Event("load"));
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(execute).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("the module the plugin serves", () => {
  it("is the bot check, the file uploads, the choices and the filled fields, in one module", async () => {
    const route = botCheckScriptRoute();
    const answer = await (route.handler as () => Response)();
    expect(answer.headers.get("content-type")).toContain("javascript");
    expect(await answer.text()).toBe(
      `${BOT_CHECK_SCRIPT}${UPLOAD_SCRIPT}${CHOICE_SCRIPT}${PREFILL_SCRIPT}`
    );
  });
});
