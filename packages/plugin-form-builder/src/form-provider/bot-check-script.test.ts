/**
 * The plugin's own script on a page drawing one of its forms, run in a
 * document: what it does before Google's or Cloudflare's script has loaded,
 * and the browser token it makes for one response per browser.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { BOT_CHECK_SCRIPT, botCheckScriptRoute } from "./bot-check-script";
import { CHOICE_SCRIPT } from "./choice-script";
import { CONDITION_SCRIPT } from "./condition-script";
import { PREFILL_SCRIPT } from "./prefill-script";
import { UPLOAD_SCRIPT } from "./upload-script";
import "./page-window.test-setup";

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
    // Drawn inside the element after the field: the page's room, or, on a
    // page drawn before rooms, one of the check's own.
    expect(render.mock.calls[0]?.[0]).toBe(
      document.querySelector("#a input[type=hidden]")?.nextElementSibling
        ?.firstElementChild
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

describe("a held send, as the visitor sees it", () => {
  const html = (check: string) =>
    `<form><input type="hidden" name="token" value="" data-forms-bot-check="${check}" data-forms-site-key="site-1"><button type="submit">Send</button></form>`;
  const marks = () => [
    document.querySelector("form")?.getAttribute("aria-busy"),
    document.querySelector("button")?.getAttribute("aria-disabled"),
  ];
  const press = () =>
    document
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { cancelable: true }));
  const turns = async () => {
    for (let turn = 0; turn < 3; turn++) {
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  };

  it.each(["recaptcha", "turnstile"])(
    "is marked as being sent until its %s token is there, then handed on unmarked",
    async check => {
      document.body.innerHTML = html(check);
      const markedAtSend: unknown[] = [];
      vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(
        () => void markedAtSend.push(marks())
      );
      run();
      expect(marks()).toEqual([null, null]);
      press();
      expect(marks()).toEqual(["true", "true"]);

      let give: (token: string) => void = () => undefined;
      Object.assign(window, {
        grecaptcha: {
          ready: (callback: () => void) => callback(),
          execute: () => new Promise<string>(resolve => (give = resolve)),
        },
        turnstile: {
          render: (_box: unknown, options: { callback: typeof give }) => {
            give = options.callback;
            return "widget-1";
          },
          reset: () => undefined,
        },
      });
      document.head.querySelector("script")?.dispatchEvent(new Event("load"));
      await turns();
      expect(marks()).toEqual(["true", "true"]);
      give("token-1");
      await turns();
      expect(markedAtSend).toEqual([[null, null]]);
    }
  );

  it("is unmarked where the check fails and the visitor is told so", async () => {
    document.body.innerHTML = html("turnstile");
    run();
    press();
    expect(marks()).toEqual(["true", "true"]);
    document.head.querySelector("script")?.dispatchEvent(new Event("error"));
    await turns();
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    expect(marks()).toEqual([null, null]);
  });

  it("leaves the marks of a send on its way alone when the next token fails", async () => {
    document.body.innerHTML = html("turnstile");
    run();
    const sending = document.querySelector("form") as HTMLFormElement;
    firstUse(sending);
    sending.setAttribute("aria-busy", "true");
    document.head.querySelector("script")?.dispatchEvent(new Event("error"));
    await turns();
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    expect(sending.getAttribute("aria-busy")).toBe("true");
  });
});

describe("the module the plugin serves", () => {
  it("is the bot check, the file uploads, the choices, the filled fields and the conditions, in one module", async () => {
    const route = botCheckScriptRoute();
    const answer = await (route.handler as () => Response)();
    expect(answer.headers.get("content-type")).toContain("javascript");
    expect(await answer.text()).toBe(
      `${BOT_CHECK_SCRIPT}${UPLOAD_SCRIPT}${CHOICE_SCRIPT}${PREFILL_SCRIPT}${CONDITION_SCRIPT}`
    );
  });
});

describe("a spam check that can't finish", () => {
  /** Let the page's own turns run. */
  const after = () => new Promise(resolve => setTimeout(resolve, 0));
  const FAILED =
    "The spam check couldn't finish, so nothing was sent. Try again.";

  /** A form whose check is `provider`, carrying its words as the provider adds them. */
  function formWith(provider: "turnstile" | "recaptcha"): {
    form: HTMLFormElement;
    input: HTMLInputElement;
  } {
    const name =
      provider === "turnstile"
        ? "cf-turnstile-response"
        : "g-recaptcha-response";
    document.body.innerHTML = `<form><input type="text" name="email"><input type="hidden" name="${name}" value="" data-forms-bot-check="${provider}" data-forms-site-key="site-1" data-forms-bot-check-failed="${FAILED}" data-forms-bot-check-retry="Try again"><button type="submit">Send</button></form>`;
    return {
      form: document.querySelector("form") as HTMLFormElement,
      input: document.querySelector(
        "input[data-forms-bot-check]"
      ) as HTMLInputElement,
    };
  }

  /** The visitor's word that the check couldn't finish, if shown. */
  const notice = () =>
    document.querySelector('[role="alert"]') as HTMLElement | null;
  const retryButton = () =>
    notice()?.querySelector("button") as HTMLButtonElement | null;

  /** A Turnstile stand-in recording what the script asked of it. */
  function fakeTurnstile() {
    const calls: { options?: Record<string, (token?: string) => void> } = {};
    const reset = vi.fn();
    (window as unknown as Record<string, unknown>).turnstile = {
      render: (
        _box: unknown,
        options: Record<string, (token?: string) => void>
      ) => {
        calls.options = options;
        return "widget-1";
      },
      reset,
    };
    return { calls, reset };
  }

  it("says so, with a retry that loads the script again, when Cloudflare's script is blocked", async () => {
    const { form } = formWith("turnstile");
    run();
    firstUse(form);
    const first = document.head.querySelector("script") as HTMLScriptElement;
    first.dispatchEvent(new Event("error"));
    await after();
    expect(notice()?.textContent).toContain(FAILED);
    // Its retry asks for the script again rather than the failed load.
    retryButton()?.click();
    const tags = document.head.querySelectorAll("script");
    expect(tags.length).toBeGreaterThan(0);
    expect(tags[tags.length - 1]).not.toBe(first);
  });

  it("says so when Turnstile's check errs, and its retry resets the widget", async () => {
    const { form, input } = formWith("turnstile");
    const { calls, reset } = fakeTurnstile();
    run();
    firstUse(form);
    document.head.querySelector("script")?.dispatchEvent(new Event("load"));
    await after();
    calls.options?.["error-callback"]?.();
    expect(input.value).toBe("");
    expect(notice()?.textContent).toContain(FAILED);
    retryButton()?.click();
    expect(reset).toHaveBeenCalledWith("widget-1");
    // A token after the retry clears the word.
    calls.options?.callback?.("token-1");
    expect(notice()?.hidden ?? true).toBe(true);
  });

  it("asks for a fresh token when Turnstile's lapses, and a held send goes with it", async () => {
    const { form, input } = formWith("turnstile");
    const { calls, reset } = fakeTurnstile();
    const send = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => undefined);
    run();
    firstUse(form);
    document.head.querySelector("script")?.dispatchEvent(new Event("load"));
    await after();
    calls.options?.callback?.("token-1");
    calls.options?.["expired-callback"]?.();
    expect(input.value).toBe("");
    expect(reset).toHaveBeenCalledWith("widget-1");
    // A send now waits for the fresh token, then goes with it.
    const held = new Event("submit", { cancelable: true });
    form.dispatchEvent(held);
    expect(held.defaultPrevented).toBe(true);
    calls.options?.callback?.("token-2");
    expect(send).toHaveBeenCalledTimes(1);
    expect(notice()).toBeNull();
  });

  it("says so when reCAPTCHA can't make a token, and moves focus to the retry the visitor needs", async () => {
    const { form } = formWith("recaptcha");
    const send = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => undefined);
    (window as unknown as Record<string, unknown>).grecaptcha = {
      ready: (callback: () => void) => callback(),
      execute: async () => {
        throw new Error("reCAPTCHA couldn't run");
      },
    };
    run();
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    document.head.querySelector("script")?.dispatchEvent(new Event("load"));
    await after();
    await after();
    expect(notice()?.textContent).toContain(FAILED);
    // The visitor pressed Send, so the retry has focus.
    expect(document.activeElement).toBe(retryButton());
    // Its retry sends again, which asks for a token again.
    retryButton()?.click();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("says so once, not again on each failed retry, and takes no focus before a send", async () => {
    const { form } = formWith("turnstile");
    const { calls } = fakeTurnstile();
    run();
    firstUse(form);
    document.head.querySelector("script")?.dispatchEvent(new Event("load"));
    await after();
    calls.options?.["error-callback"]?.();
    const shown = notice();
    // Nothing was sent: the page keeps its focus where the visitor left it.
    expect(document.activeElement).not.toBe(retryButton());
    retryButton()?.click();
    calls.options?.["error-callback"]?.();
    expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(notice()).toBe(shown);
    expect(notice()?.hidden).toBe(false);
  });

  it("gives up a reCAPTCHA attempt that never answers, so its retry makes a fresh one", async () => {
    vi.useFakeTimers();
    try {
      const { form } = formWith("recaptcha");
      // The retry's send, carried through as the form's own send.
      vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(
        function (this: HTMLFormElement) {
          this.dispatchEvent(new Event("submit", { cancelable: true }));
        }
      );
      const execute = vi.fn(() => new Promise<string>(() => undefined));
      (window as unknown as Record<string, unknown>).grecaptcha = {
        ready: (callback: () => void) => callback(),
        execute,
      };
      run();
      form.dispatchEvent(new Event("submit", { cancelable: true }));
      document.head.querySelector("script")?.dispatchEvent(new Event("load"));
      await vi.advanceTimersByTimeAsync(0);
      expect(execute).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(notice()?.textContent).toContain(FAILED);
      retryButton()?.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(execute).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up a Turnstile script that never arrives, so its retry loads it again", async () => {
    vi.useFakeTimers();
    try {
      const { form } = formWith("turnstile");
      run();
      form.dispatchEvent(new Event("submit", { cancelable: true }));
      const first = document.head.querySelector("script");
      await vi.advanceTimersByTimeAsync(20_000);
      expect(notice()?.textContent).toContain(FAILED);
      retryButton()?.click();
      const tags = document.head.querySelectorAll("script");
      expect(tags[tags.length - 1]).not.toBe(first);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up a Google script that never arrives, so its retry loads it again", async () => {
    vi.useFakeTimers();
    try {
      const { form } = formWith("recaptcha");
      vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(
        function (this: HTMLFormElement) {
          this.dispatchEvent(new Event("submit", { cancelable: true }));
        }
      );
      run();
      form.dispatchEvent(new Event("submit", { cancelable: true }));
      // Google's script fires neither load nor error.
      const first = document.head.querySelector("script");
      await vi.advanceTimersByTimeAsync(20_000);
      expect(notice()?.textContent).toContain(FAILED);
      retryButton()?.click();
      await vi.advanceTimersByTimeAsync(0);
      const tags = document.head.querySelectorAll("script");
      expect(tags[tags.length - 1]).not.toBe(first);
    } finally {
      vi.useRealTimers();
    }
  });

  it("abandons a Turnstile send at the limit: a token arriving later never sends it unasked", async () => {
    vi.useFakeTimers();
    try {
      const { form, input } = formWith("turnstile");
      const { calls } = fakeTurnstile();
      const send = vi
        .spyOn(HTMLFormElement.prototype, "requestSubmit")
        .mockImplementation(() => undefined);
      run();
      form.dispatchEvent(new Event("submit", { cancelable: true }));
      document.head.querySelector("script")?.dispatchEvent(new Event("load"));
      await vi.advanceTimersByTimeAsync(20_000);
      expect(notice()?.textContent).toContain(FAILED);
      // The token comes late, perhaps while the visitor is editing.
      calls.options?.callback?.("late-token");
      expect(send).not.toHaveBeenCalled();
      // It is kept for the visitor's next press, which goes with it.
      expect(input.value).toBe("late-token");
      const next = new Event("submit", { cancelable: true });
      form.dispatchEvent(next);
      expect(next.defaultPrevented).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("abandons a Turnstile send when the check errs: a token arriving later never sends it unasked", async () => {
    const { form, input } = formWith("turnstile");
    const { calls } = fakeTurnstile();
    const send = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => undefined);
    run();
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    document.head.querySelector("script")?.dispatchEvent(new Event("load"));
    await after();
    calls.options?.["error-callback"]?.();
    expect(notice()?.textContent).toContain(FAILED);
    // A token comes before the 20 seconds are up, with no press.
    calls.options?.callback?.("late-token");
    expect(send).not.toHaveBeenCalled();
    expect(input.value).toBe("late-token");
  });

  it("never holds a send silently: no token in 20 seconds says so", async () => {
    vi.useFakeTimers();
    try {
      const { form } = formWith("turnstile");
      fakeTurnstile();
      run();
      const held = new Event("submit", { cancelable: true });
      form.dispatchEvent(held);
      expect(held.defaultPrevented).toBe(true);
      // The widget never answers.
      await vi.advanceTimersByTimeAsync(20_000);
      expect(notice()?.textContent).toContain(FAILED);
    } finally {
      vi.useRealTimers();
    }
  });
});

// The page's framework drew the form and is still to hydrate it: a node the
// script adds anywhere in it but the empty room the page leaves for it
// (`data-nx-form-script-room`) makes hydration fail.
describe("the room the page leaves for the check", () => {
  const after = () => new Promise(resolve => setTimeout(resolve, 0));
  const ROOM = '<div data-nx-form-script-room=""></div>';

  function formWithRoom(provider: "turnstile" | "recaptcha"): {
    form: HTMLFormElement;
    input: HTMLInputElement;
    room: HTMLElement;
  } {
    const name =
      provider === "turnstile"
        ? "cf-turnstile-response"
        : "g-recaptcha-response";
    document.body.innerHTML = `<form><input type="text" name="email"><input type="hidden" name="${name}" value="" data-forms-bot-check="${provider}" data-forms-site-key="site-1" data-forms-bot-check-failed="Not sent." data-forms-bot-check-retry="Try again">${ROOM}<button type="submit">Send</button></form>`;
    return {
      form: document.querySelector("form") as HTMLFormElement,
      input: document.querySelector(
        "input[data-forms-bot-check]"
      ) as HTMLInputElement,
      room: document.querySelector("[data-nx-form-script-room]") as HTMLElement,
    };
  }

  /** The form's own children, by tag, as the page drew them. */
  const childrenOf = (form: HTMLFormElement) =>
    [...form.children].map(child => child.tagName);

  it("draws Turnstile's widget inside the room, adding nothing else to the form", async () => {
    const { form, input, room } = formWithRoom("turnstile");
    const drawn = childrenOf(form);
    let box: unknown;
    (window as unknown as Record<string, unknown>).turnstile = {
      render: (into: unknown) => {
        box = into;
        return "widget-1";
      },
    };
    run();
    firstUse(form);
    document.head.querySelector("script")?.dispatchEvent(new Event("load"));
    await after();
    expect(box).toBeInstanceOf(HTMLElement);
    expect((box as HTMLElement).parentElement).toBe(room);
    expect(childrenOf(form)).toEqual(drawn);
    expect(input.nextElementSibling).toBe(room);
  });

  it("says a check couldn't finish inside the room", async () => {
    const { form, room } = formWithRoom("recaptcha");
    const drawn = childrenOf(form);
    (window as unknown as Record<string, unknown>).grecaptcha = {
      ready: (callback: () => void) => callback(),
      execute: async () => {
        throw new Error("reCAPTCHA couldn't run");
      },
    };
    run();
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    document.head.querySelector("script")?.dispatchEvent(new Event("load"));
    await after();
    await after();
    const notice = document.querySelector('[role="alert"]');
    expect(notice?.parentElement).toBe(room);
    expect(childrenOf(form)).toEqual(drawn);
  });

  it("readies each input without writing on it", () => {
    document.body.innerHTML = `<form><input type="hidden" name="nextly-browser-token" value="" data-forms-browser-token=""><input type="hidden" name="cf-turnstile-response" value="" data-forms-bot-check="turnstile" data-forms-site-key="site-1">${ROOM}</form>`;
    run();
    for (const input of document.querySelectorAll("input")) {
      expect(input.getAttributeNames().sort()).toEqual(
        input.hasAttribute("data-forms-browser-token")
          ? ["data-forms-browser-token", "name", "type", "value"]
          : [
              "data-forms-bot-check",
              "data-forms-site-key",
              "name",
              "type",
              "value",
            ]
      );
    }
  });
});
