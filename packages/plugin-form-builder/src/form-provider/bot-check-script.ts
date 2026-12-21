/**
 * The forms plugin's own script for its forms on a page builder page: it
 * draws the bot check's widget (Cloudflare Turnstile, or Google reCAPTCHA v3)
 * into the hidden answer the form's description adds for it, so the token
 * is posted with the form, and fills the browser's own token for a form
 * taking one response per browser.
 *
 * Served by one public route of the plugin, as a module the page builder
 * adds only to pages drawing a form that has a bot check. A form with none
 * needs no script, and the page carries none.
 *
 * The provider's own script (Google's or Cloudflare's, the heavy part) is
 * loaded only once a visitor first uses a form that needs it: a focus, a
 * press or a key inside it, or its send. A page whose forms nobody touches
 * never loads it, and a send made before it is ready is held until its
 * token is made.
 *
 * Without JavaScript no token is sent, and the plugin keeps such a send as
 * spam, as it does at its JSON address.
 *
 * @module form-provider/bot-check-script
 */
import type { PluginRoute } from "nextly";

import { CHOICE_SCRIPT } from "./choice-script";
import { PREFILL_SCRIPT } from "./prefill-script";
import { UPLOAD_SCRIPT } from "./upload-script";

/** Where the module is served, within the plugin's routes. */
export const BOT_CHECK_SCRIPT_PATH = "/page-forms/bot-check.js";

/**
 * The module. Plain browser JavaScript, written once: it reads only the
 * `data-forms-*` values the form's description put on its hidden answer.
 */
export const BOT_CHECK_SCRIPT = `
// The form's own send, called on it: a control named \`submit\` or
// \`requestSubmit\` is the form's property of that name, and would be called
// in its place. Made as a send (\`requestSubmit\`), so every other check on
// the form (a file still uploading) is asked again; posted directly only in
// a browser without it.
function resume(form) {
  if (HTMLFormElement.prototype.requestSubmit) HTMLFormElement.prototype.requestSubmit.call(form);
  else HTMLFormElement.prototype.submit.call(form);
}
// A token is spent by the send it went with: the provider checks it once. A
// page that answers a send in place, leaving the visitor on the form, would
// otherwise post the spent token again, and its send be kept as spam. So once
// a send goes with a token (nothing held it before this listener), the token
// is cleared, after the send has read the form's answers: a plain post has
// left the page by then, and a page answering in place reads them as the
// send starts. \`renew\` asks for the next token.
function spentOnSend(form, input, renew) {
  form.addEventListener("submit", event => {
    if (event.defaultPrevented || input.value === "") return;
    setTimeout(() => {
      input.value = "";
      renew();
    }, 0);
  });
}
// The first use of a form: a focus, a press or a key inside it, or its
// send. \`start\` runs once, on the first of them; the listeners are on the
// capture phase, so a field that stops an event's bubbling still counts.
// A check with no form to watch starts at once.
const FIRST_USE = ["focusin", "pointerdown", "keydown", "submit"];
function onFirstUse(form, start) {
  if (!form) {
    start();
    return;
  }
  let started = false;
  const begin = () => {
    if (started) return;
    started = true;
    for (const type of FIRST_USE) form.removeEventListener(type, begin, true);
    start();
  };
  for (const type of FIRST_USE) form.addEventListener(type, begin, true);
}
const loaded = new Map();
function load(src) {
  if (!loaded.has(src)) {
    loaded.set(src, new Promise((resolve, reject) => {
      const tag = document.createElement("script");
      tag.src = src;
      tag.async = true;
      tag.onload = resolve;
      tag.onerror = reject;
      document.head.append(tag);
    }));
  }
  return loaded.get(src);
}
function turnstile(input, siteKey) {
  const form = input.form;
  const box = document.createElement("div");
  input.after(box);
  // A send made before the widget gives its token is held, then sent once
  // the token arrives: a send without one is kept as spam.
  let held = false;
  let widget;
  if (form) {
    form.addEventListener("submit", event => {
      if (input.value !== "") return;
      event.preventDefault();
      held = true;
    });
    spentOnSend(form, input, () => {
      if (widget !== undefined && window.turnstile) window.turnstile.reset(widget);
    });
  }
  onFirstUse(form, () => load("https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit").then(() => {
    widget = window.turnstile.render(box, {
      sitekey: siteKey,
      "response-field": false,
      callback: token => {
        input.value = token;
        if (held && form) {
          held = false;
          resume(form);
        }
      },
      // A lapsed or failed token is cleared, so a send made before the
      // widget's next one is held rather than posted with a token the
      // server refuses and keeps as spam.
      "expired-callback": () => {
        input.value = "";
      },
      "error-callback": () => {
        input.value = "";
      },
    });
  }));
}
function recaptcha(input, siteKey) {
  const form = input.form;
  if (!form) return;
  // The next send makes its own token, as a first one does.
  spentOnSend(form, input, () => undefined);
  // Google's script, asked for on the form's first use, which a send is;
  // \`load\` asks for it once however often it is called.
  const start = () => load("https://www.google.com/recaptcha/api.js?render=" + encodeURIComponent(siteKey));
  onFirstUse(form, start);
  // A send already waiting for its token: a second press while Google's
  // script loads is held with it, not sent again once the token is made.
  let held = false;
  form.addEventListener("submit", event => {
    if (input.value !== "") return;
    // Held until the token is made, even while Google's script still loads:
    // a send without one is kept as spam.
    event.preventDefault();
    if (held) return;
    held = true;
    start()
      .then(() => new Promise(resolve => window.grecaptcha.ready(resolve)))
      .then(() => window.grecaptcha.execute(siteKey, { action: "submit" }))
      .then(token => {
        held = false;
        input.value = token;
        resume(form);
      })
      // A token that could not be made: the next press asks again.
      .catch(() => {
        held = false;
      });
  });
}
function browserToken() {
  const key = "nextly-forms-browser-token";
  try {
    const kept = localStorage.getItem(key);
    if (kept && /^[A-Za-z0-9_-]{16,128}$/.test(kept)) return kept;
  } catch {}
  const made = typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  try { localStorage.setItem(key, made); } catch {}
  return made;
}
// Each form's inputs are readied once, marked so a later pass skips them.
// The module is async and may come from the cache, so it can run before the
// body is parsed or a streamed form arrives: it readies what is there now,
// and then whatever the page adds.
function ready() {
  for (const input of document.querySelectorAll("input[data-forms-browser-token]:not([data-forms-ready])")) {
    input.dataset.formsReady = "";
    input.value = browserToken();
  }
  for (const input of document.querySelectorAll("input[data-forms-bot-check]:not([data-forms-ready])")) {
    input.dataset.formsReady = "";
    const siteKey = input.dataset.formsSiteKey;
    if (!siteKey) continue;
    if (input.dataset.formsBotCheck === "turnstile") turnstile(input, siteKey);
    else if (input.dataset.formsBotCheck === "recaptcha") recaptcha(input, siteKey);
  }
}
ready();
new MutationObserver(ready).observe(document.documentElement, { childList: true, subtree: true });
`;

/**
 * The public route serving the plugin's one page module: the bot check and
 * browser token ({@link BOT_CHECK_SCRIPT}), then the file uploads
 * (`upload-script`), then the choices' order and count (`choice-script`),
 * then the hidden fields filled from the page (`prefill-script`). Each part
 * readies only the inputs it is for, so one
 * module serves every form that needs any of them.
 */
export function botCheckScriptRoute(): PluginRoute {
  return {
    method: "GET",
    path: BOT_CHECK_SCRIPT_PATH,
    public: true,
    handler: () =>
      new Response(
        `${BOT_CHECK_SCRIPT}${UPLOAD_SCRIPT}${CHOICE_SCRIPT}${PREFILL_SCRIPT}`,
        {
          status: 200,
          headers: {
            "content-type": "text/javascript; charset=utf-8",
            "cache-control": "public, max-age=3600",
          },
        }
      ),
  };
}
