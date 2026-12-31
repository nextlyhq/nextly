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
import { CONDITION_SCRIPT } from "./condition-script";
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
  markHeld(form, false);
  if (HTMLFormElement.prototype.requestSubmit) HTMLFormElement.prototype.requestSubmit.call(form);
  else HTMLFormElement.prototype.submit.call(form);
}
// While a send is held, the visitor sees the form as being sent, as the page
// builder's form marks its own sends: a check can take seconds.
function markHeld(form, held) {
  const mark = (element, name) => {
    if (held) element.setAttribute(name, "true");
    else element.removeAttribute(name);
  };
  mark(form, "aria-busy");
  for (const button of form.querySelectorAll('[type="submit"]')) mark(button, "aria-disabled");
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
// A script that failed to load (blocked, offline) is forgotten, so asking
// again, a retry, loads it again rather than meeting the same failure.
function load(src) {
  if (!loaded.has(src)) {
    loaded.set(src, new Promise((resolve, reject) => {
      const tag = document.createElement("script");
      tag.src = src;
      tag.async = true;
      tag.onload = resolve;
      tag.onerror = error => {
        loaded.delete(src);
        tag.remove();
        reject(error);
      };
      document.head.append(tag);
    }));
  }
  return loaded.get(src);
}
// How long a send waits for its token before the visitor is told: a check
// that never answers must not hold a send without a word.
const HOLD_LIMIT_MS = 20000;
// Where the check draws for \`input\`: the empty element the page leaves
// right after it (\`data-nx-form-script-room\`), whose inside the page's
// framework never hydrates. A node added anywhere else in the form before the
// page hydrates makes hydration fail, so only a page drawn before the room
// existed gets an element of the check's own, after the input.
function roomOf(input) {
  const next = input.nextElementSibling;
  if (next && next.hasAttribute("data-nx-form-script-room")) return next;
  const own = document.createElement("div");
  input.after(own);
  return own;
}
// The visitor's word, beside the form, that its spam check couldn't finish
// and nothing was sent, with a button that runs the check again: in the
// page's language, as the form's description gave it. Said once: a retry
// leaves it as it is, so a screen reader is not told again on each attempt,
// and a token hides it. Its button takes focus only once the visitor has
// pressed Send, never as the page loads.
function failureNotice(input, room, retry) {
  const form = input.form;
  let notice;
  let sent = false;
  if (form) form.addEventListener("submit", () => { sent = true; }, true);
  return {
    show() {
      if (!notice) {
        notice = document.createElement("div");
        notice.setAttribute("role", "alert");
        notice.dataset.formsBotCheckNotice = "";
        const words = document.createElement("p");
        words.textContent = input.dataset.formsBotCheckFailed || "The spam check couldn't finish, so nothing was sent. Try again.";
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = input.dataset.formsBotCheckRetry || "Try again";
        button.addEventListener("click", () => retry());
        notice.append(words, button);
        room.append(notice);
      }
      notice.hidden = false;
      if (sent) notice.querySelector("button").focus();
    },
    hide() {
      sent = false;
      if (notice) notice.hidden = true;
    },
  };
}
// Starts the hold limit for a held send, once; \`stop\` ends it.
function holdLimit(onLapse) {
  let timer;
  return {
    start() {
      if (timer === undefined) timer = setTimeout(() => { timer = undefined; onLapse(); }, HOLD_LIMIT_MS);
    },
    stop() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}
function turnstile(input, siteKey) {
  const form = input.form;
  const room = roomOf(input);
  const box = document.createElement("div");
  room.append(box);
  // A send made before the widget gives its token is held, then sent once
  // the token arrives: a send without one is kept as spam.
  let held = false;
  let widget;
  // Asks for the widget: its script, then its render, or, once drawn, a
  // fresh check. A retry runs it again.
  // Once at a time: a retry pressed while the script still loads draws one
  // widget, not two. Each load is numbered, so one given up on (its script
  // never arriving) draws nothing if it arrives late, after a retry.
  const src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  let loading;
  let attempt = 0;
  const start = () => {
    if (widget !== undefined && window.turnstile) {
      window.turnstile.reset(widget);
      return;
    }
    if (loading) return;
    const mine = ++attempt;
    loading = load(src)
      .then(
        () => { if (mine === attempt) render(); },
        () => { if (mine === attempt) fail(); }
      )
      .finally(() => { if (mine === attempt) loading = undefined; });
  };
  const notice = failureNotice(input, room, start);
  // Wherever the visitor is told nothing was sent, the send is abandoned:
  // a token arriving later is kept for the next press, never sent on its own
  // while the visitor may be editing. Only a press on Send (after the retry,
  // or not) sends again. A script still loading is given up on too, so a
  // retry loads it again rather than waiting on the same load.
  function abandonHeldSend() {
    if (held) markHeld(form, false);
    held = false;
    limit.stop();
    attempt++;
    if (loading) {
      loading = undefined;
      loaded.delete(src);
    }
  }
  function fail() {
    abandonHeldSend();
    notice.show();
  }
  const limit = holdLimit(() => {
    if (held && input.value === "") fail();
  });
  if (form) {
    form.addEventListener("submit", event => {
      if (input.value !== "") return;
      event.preventDefault();
      held = true;
      markHeld(form, true);
      limit.start();
    });
    spentOnSend(form, input, () => {
      if (widget !== undefined && window.turnstile) window.turnstile.reset(widget);
    });
  }
  function render() {
    widget = window.turnstile.render(box, {
      sitekey: siteKey,
      "response-field": false,
      callback: token => {
        input.value = token;
        limit.stop();
        notice.hide();
        if (held && form) {
          held = false;
          resume(form);
        }
      },
      // A lapsed token is cleared and a fresh one asked for, so a send made
      // before it arrives is held, then goes with it, rather than posted
      // with a token the server refuses and keeps as spam.
      "expired-callback": () => {
        input.value = "";
        if (widget !== undefined) window.turnstile.reset(widget);
      },
      // A check that erred is cleared and the visitor told, with a retry.
      "error-callback": () => {
        input.value = "";
        fail();
      },
    });
  }
  onFirstUse(form, start);
}
function recaptcha(input, siteKey) {
  const form = input.form;
  if (!form) return;
  // The next send makes its own token, as a first one does.
  spentOnSend(form, input, () => undefined);
  // Google's script, asked for on the form's first use, which a send is;
  // \`load\` asks for it once however often it is called.
  const src = "https://www.google.com/recaptcha/api.js?render=" + encodeURIComponent(siteKey);
  // Whether Google's script has arrived: one that never fires load or error
  // is forgotten at the hold limit, so a retry injects it again.
  let arrived = false;
  const start = () => load(src).then(() => { arrived = true; });
  onFirstUse(form, start);
  // A send already waiting for its token: a second press while Google's
  // script loads is held with it, not sent again once the token is made.
  let held = false;
  // Each attempt at a token is numbered: one given up on at the hold limit
  // (Google's script, its \`ready\` or its \`execute\` never settling) is
  // released, so a retry makes a fresh attempt, and its late answer, if it
  // ever comes, is ignored.
  let attempt = 0;
  // A retry sends again, which asks for a token again.
  const notice = failureNotice(input, roomOf(input), () => resume(form));
  // As for Turnstile: wherever the visitor is told, the attempt is given up,
  // its late answer ignored, and a script that never arrived forgotten.
  function abandonHeldSend() {
    if (held) markHeld(form, false);
    held = false;
    limit.stop();
    attempt++;
    if (!arrived) loaded.delete(src);
  }
  function fail() {
    abandonHeldSend();
    notice.show();
  }
  const limit = holdLimit(() => {
    if (held && input.value === "") fail();
  });
  form.addEventListener("submit", event => {
    if (input.value !== "") return;
    // Held until the token is made, even while Google's script still loads:
    // a send without one is kept as spam.
    event.preventDefault();
    if (held) return;
    held = true;
    markHeld(form, true);
    const mine = ++attempt;
    limit.start();
    start()
      .then(() => new Promise(resolve => window.grecaptcha.ready(resolve)))
      .then(() => window.grecaptcha.execute(siteKey, { action: "submit" }))
      .then(token => {
        if (mine !== attempt) return;
        held = false;
        limit.stop();
        notice.hide();
        input.value = token;
        resume(form);
      })
      // A token that could not be made (Google's script blocked, or its
      // check failing): the visitor is told, and the next press asks again.
      .catch(() => {
        if (mine === attempt) fail();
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
// Each form's inputs are readied once, remembered here so a later pass skips
// them: never marked on the input, which the page's framework drew and is
// still to hydrate. The module is async and may come from the cache, so it
// can run before the body is parsed or a streamed form arrives: it readies
// what is there now, and then whatever the page adds.
const readied = new WeakSet();
function ready() {
  for (const input of document.querySelectorAll("input[data-forms-browser-token]")) {
    if (readied.has(input)) continue;
    readied.add(input);
    input.value = browserToken();
  }
  for (const input of document.querySelectorAll("input[data-forms-bot-check]")) {
    if (readied.has(input)) continue;
    readied.add(input);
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
 * then the hidden fields filled from the page (`prefill-script`), then the
 * conditional fields shown, hidden and required as the visitor answers
 * (`condition-script`), last so it judges the answers filled. Each part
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
        `${BOT_CHECK_SCRIPT}${UPLOAD_SCRIPT}${CHOICE_SCRIPT}${PREFILL_SCRIPT}${CONDITION_SCRIPT}`,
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
