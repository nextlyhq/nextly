// @vitest-environment jsdom
/**
 * The event a Form sends once a send is accepted (`nextly:form-sent`), for a
 * site's analytics: dispatched on the form, bubbling to the document, once
 * per accepted send, and never for a refused, closed or failing one.
 *
 * Two ways a send ends: a script-run send on its own page, answered in
 * place; and a plain post, after which the browser arrives back at the page
 * through the receiver's redirect, at the form's sent fragment.
 *
 * A page announces each form's arrival once per document, by its path and
 * stem, so each test that arrives draws its page at an address of its own.
 */
import type { BlockNode } from "@nextlyhq/blocks-engine";
import { act, cleanup, render } from "@testing-library/react";
import { StrictMode, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createStandaloneContext,
  type FormDrawing,
  type FormSendState,
  type PageContext,
  type PageForms,
} from "../context";
import { FORM_SENT_EVENT, onFormSent, type FormSentDetail } from "../index";

import { form, type FormProps } from "./form";

const DRAWING: FormDrawing = {
  ref: "contact",
  title: "Contact",
  fields: [{ name: "email", label: "Email", kind: "email" }],
  submitText: "Send",
  afterSending: { kind: "message", message: "Thanks." },
  encoding: "urlencoded",
};

const PICKED_DETAIL: FormSentDetail = {
  block: "f1",
  form: { provider: "acme", ref: "contact" },
};

/** Every event heard on the document, with the element it was sent on. */
let heard: { detail: FormSentDetail; target: EventTarget | null }[] = [];
const listen = (event: Event) => {
  heard.push({
    detail: (event as CustomEvent<FormSentDetail>).detail,
    target: event.target,
  });
};

/** A page address no other test arrives at. */
let pages = 0;
function freshPage(): string {
  pages += 1;
  return `/page-${pages}`;
}

beforeEach(() => {
  heard = [];
  document.addEventListener(FORM_SENT_EVENT, listen);
  window.history.replaceState(null, "", "/contact");
  window.sessionStorage.clear();
});

afterEach(() => {
  document.removeEventListener(FORM_SENT_EVENT, listen);
  cleanup();
  vi.restoreAllMocks();
});

/**
 * The forms of a page, taking its posts itself where `answer` is given: a
 * new copy of it for each send, as a server function answers.
 */
function pageForms(answer?: FormSendState): PageForms {
  const forms: PageForms = {
    action: "/forms/send",
    document: "page:p1",
    returnTo: "/contact",
    describe: () => Promise.resolve(DRAWING),
  };
  if (answer === undefined) return forms;
  return {
    ...forms,
    send: {
      action: async () => (answer === null ? null : { ...answer }),
      page: "/contact",
    },
  };
}

/** How a test draws the block: its props, list entry, context and mode. */
interface Drawn {
  readonly props?: FormProps;
  readonly itemPosition?: string;
  readonly context?: Partial<PageContext>;
  readonly strict?: boolean;
}

/** The Form block as a page draws it, mounted. */
async function drawn(
  forms: PageForms,
  {
    props = { form: { provider: "acme", ref: "contact" } },
    itemPosition,
    context = {},
    strict = false,
  }: Drawn = {}
): Promise<HTMLFormElement> {
  const node: BlockNode = {
    id: "f1",
    type: "core/form",
    version: 3,
    props: props as Record<string, unknown>,
  };
  const element = (await form.render({
    props,
    node,
    ctx: {
      ...createStandaloneContext({ forms }),
      ...(itemPosition === undefined ? {} : { itemPosition }),
      ...context,
    },
    className: "nx-form",
    partClass: part => `nx-form__${part}`,
    renderSlot: () => null,
  })) as ReactElement;
  let mounted: HTMLElement | undefined;
  await act(async () => {
    mounted = render(
      strict ? <StrictMode>{element}</StrictMode> : element
    ).container;
  });
  const drawnForm = mounted?.querySelector("form");
  if (!drawnForm) throw new Error("no form drawn");
  return drawnForm;
}

/** Send `drawnForm` with its script, and let the answer settle. */
async function send(drawnForm: HTMLFormElement): Promise<void> {
  drawnForm.noValidate = true;
  await act(async () => {
    drawnForm.requestSubmit();
    for (let turn = 0; turn < 5; turn++) {
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  });
}

/** The browser's account of how the page was reached. */
function arrivedBy(type: string, redirectCount: number): void {
  vi.spyOn(performance, "getEntriesByType").mockImplementation(kind =>
    kind === "navigation"
      ? [{ type, redirectCount } as unknown as PerformanceEntry]
      : []
  );
}

/** At `path`'s form message, reached through the receiver's redirect. */
function arriveAt(path: string, hash = "#form-f1-sent"): void {
  window.history.replaceState(null, "", `${path}${hash}`);
  arrivedBy("navigate", 1);
}

// The sent message hides the fields (`FORM_RESULT_CSS`): without a floor the
// form would shrink to one line and move everything below it up.
describe("a send answered on its own page, going to the form's own message", () => {
  /**
   * `drawnForm` laid out `height` tall (its `offsetHeight`, border box), with
   * `box` as its `box-sizing` and 10px of padding and 1px of border above and
   * below; `scaled`, as a `scale(0.5)` on an ancestor draws it, half as tall
   * on screen.
   */
  function standing(
    drawnForm: HTMLFormElement,
    height: number,
    box: "content-box" | "border-box" = "content-box",
    scaled = false
  ): void {
    vi.spyOn(drawnForm, "offsetHeight", "get").mockReturnValue(height);
    vi.spyOn(drawnForm, "getBoundingClientRect").mockReturnValue({
      height: scaled ? height / 2 : height,
    } as DOMRect);
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation(element =>
      element === drawnForm
        ? ({
            boxSizing: box,
            paddingTop: "10px",
            paddingBottom: "10px",
            borderTopWidth: "1px",
            borderBottomWidth: "1px",
          } as CSSStyleDeclaration)
        : real(element)
    );
  }

  it("keeps the form as tall as it was, so nothing below it moves", async () => {
    const drawnForm = await drawn(
      pageForms({ kind: "go", location: "#form-f1-sent", sent: true })
    );
    standing(drawnForm, 640);
    await send(drawnForm);

    // `min-height` sizes the content box: its padding and border come off.
    expect(drawnForm.style.minHeight).toBe("618px");
    expect(window.location.hash).toBe("#form-f1-sent");
  });

  it("takes the whole height for a form sized by its border box", async () => {
    const drawnForm = await drawn(
      pageForms({ kind: "go", location: "#form-f1-sent", sent: true })
    );
    standing(drawnForm, 640, "border-box");
    await send(drawnForm);

    expect(drawnForm.style.minHeight).toBe("640px");
  });

  it("reads the form's own height, not the one a transform draws", async () => {
    const drawnForm = await drawn(
      pageForms({ kind: "go", location: "#form-f1-sent", sent: true })
    );
    standing(drawnForm, 640, "border-box", true);
    await send(drawnForm);

    expect(drawnForm.style.minHeight).toBe("640px");
  });

  it("leaves the form as it is for another of its messages", async () => {
    const drawnForm = await drawn(
      pageForms({ kind: "go", location: "#form-f1-error" })
    );
    standing(drawnForm, 640);
    await send(drawnForm);

    expect(drawnForm.style.minHeight).toBe("");
    expect(window.location.hash).toBe("#form-f1-error");
  });
});

describe("a send answered on its own page", () => {
  it("sends the event on the form once the send is accepted, before going on", async () => {
    let hashWhenHeard: string | undefined;
    document.addEventListener(
      FORM_SENT_EVENT,
      () => {
        hashWhenHeard = window.location.hash;
      },
      { once: true }
    );
    const drawnForm = await drawn(
      pageForms({ kind: "go", location: "#form-f1-sent", sent: true })
    );
    await send(drawnForm);

    expect(heard).toEqual([{ detail: PICKED_DETAIL, target: drawnForm }]);
    // Heard before the page moved to the form's message.
    expect(hashWhenHeard).toBe("");
    expect(window.location.hash).toBe("#form-f1-sent");
  });

  it("sends one event for each accepted send", async () => {
    const drawnForm = await drawn(
      pageForms({ kind: "go", location: "#form-f1-sent", sent: true })
    );
    await send(drawnForm);
    await send(drawnForm);

    expect(heard).toHaveLength(2);
  });

  it("sends nothing for a refused send, or one closed or failing", async () => {
    const refused = await drawn(
      pageForms({
        kind: "refused",
        refused: [{ field: 0, name: "email", message: "No." }],
        answers: { email: ["x"] },
      })
    );
    await send(refused);
    for (const location of ["#form-f1-closed", "#form-f1-error"]) {
      cleanup();
      await send(await drawn(pageForms({ kind: "go", location })));
    }

    expect(heard).toEqual([]);
  });

  it("names a simple form by its block alone, and a list's copy by its entry", async () => {
    const simple = await drawn(
      pageForms({ kind: "go", location: "#form-f1-2-sent", sent: true }),
      {
        props: { fields: [{ label: "Email", name: "email", type: "email" }] },
        itemPosition: "2",
      }
    );
    await send(simple);

    expect(heard.map(each => each.detail)).toEqual([
      { block: "f1", item: "2" },
    ]);
  });

  it("sends no second event from the page load its move to the message makes", async () => {
    // The visitor's address carries a query the form's own path does not,
    // so going on to the message loads the page again.
    const path = freshPage();
    window.history.replaceState(null, "", `${path}?from=ad`);
    const location = `${path}#form-f1-sent`;
    // jsdom loads no other document: the address stays as it was.
    await send(await drawn(pageForms({ kind: "go", location, sent: true })));
    expect(heard).toHaveLength(1);

    // The load it makes: reached through no redirect of the receiver's, but
    // a site's own redirect (a trailing slash) may stand in the way.
    cleanup();
    arriveAt(path);
    await drawn(pageForms());
    expect(heard).toHaveLength(1);
  });

  it("sends no second event when a move within the app draws the page again after it", async () => {
    // The document itself was reached through a redirect of the site's own.
    const path = freshPage();
    window.history.replaceState(null, "", path);
    arrivedBy("navigate", 1);
    await send(
      await drawn(
        pageForms({ kind: "go", location: "#form-f1-sent", sent: true })
      )
    );
    expect(window.location.hash).toBe("#form-f1-sent");
    // The app moves away and back to the form's message.
    cleanup();
    await drawn(pageForms());

    expect(heard).toHaveLength(1);
  });

  it("leaves no mark behind once the page load it marked arrives with no redirect", async () => {
    const path = freshPage();
    window.history.replaceState(null, "", `${path}?from=ad`);
    await send(
      await drawn(
        pageForms({
          kind: "go",
          location: `${path}#form-f1-sent`,
          sent: true,
        })
      )
    );
    // The load it makes, reached directly, as is usual.
    cleanup();
    window.history.replaceState(null, "", `${path}#form-f1-sent`);
    arrivedBy("navigate", 0);
    await drawn(pageForms());
    expect(heard).toHaveLength(1);

    // A later plain post on another load of the page is heard.
    cleanup();
    vi.restoreAllMocks();
    const later = freshPage();
    arriveAt(later);
    await drawn(pageForms());
    expect(heard).toHaveLength(2);
  });
});

describe("a form with a field named as a form's own method", () => {
  it("still sends its event and goes on, its field not standing in for the method", async () => {
    // A control named `dispatchEvent` is the form's `dispatchEvent`.
    const drawnForm = await drawn(
      pageForms({ kind: "go", location: "#form-f1-sent", sent: true }),
      {
        props: {
          fields: [{ label: "Event", name: "dispatchEvent", type: "text" }],
        },
      }
    );
    // As a browser does (jsdom does not): the control stands in for it.
    Object.defineProperty(drawnForm, "dispatchEvent", {
      value: drawnForm.querySelector('[name="dispatchEvent"]'),
    });
    await send(drawnForm);

    expect(heard).toEqual([{ detail: { block: "f1" }, target: drawnForm }]);
    expect(window.location.hash).toBe("#form-f1-sent");
  });
});

describe("a plain post, arriving back at the page", () => {
  it("sends the event once the receiver's redirect brings the page back at the sent message", async () => {
    arriveAt(freshPage());
    const drawnForm = await drawn(pageForms());

    expect(heard).toEqual([{ detail: PICKED_DETAIL, target: drawnForm }]);
  });

  it("sends it on a form posting to its own page too, sent before its script ran", async () => {
    arriveAt(freshPage());
    await drawn(pageForms(null));

    expect(heard).toHaveLength(1);
  });

  it("sends one event under React's strict mode, which runs each effect twice", async () => {
    arriveAt(freshPage());
    await drawn(pageForms(), { strict: true });

    expect(heard).toHaveLength(1);
  });

  it("sends no second event when a move within the app draws the page again", async () => {
    arriveAt(freshPage());
    await drawn(pageForms());
    // The app moves away and back: the document, and how it was reached,
    // are the same.
    cleanup();
    await drawn(pageForms());

    expect(heard).toHaveLength(1);
  });

  it("sends nothing on a reload, a move back, or an address opened as it is", async () => {
    for (const [type, redirects] of [
      ["reload", 1],
      ["back_forward", 1],
      ["navigate", 0],
    ] as const) {
      window.history.replaceState(null, "", `${freshPage()}#form-f1-sent`);
      arrivedBy(type, redirects);
      await drawn(pageForms());
      cleanup();
      vi.restoreAllMocks();
    }

    expect(heard).toEqual([]);
  });

  it("sends nothing for another outcome, or another form's", async () => {
    for (const hash of ["#form-f1-error", "#form-f2-sent", ""]) {
      arriveAt(freshPage(), hash);
      await drawn(pageForms());
      cleanup();
    }

    expect(heard).toEqual([]);
  });

  it("sends nothing on the editor's canvas, which draws the form but sends nothing", async () => {
    arriveAt(freshPage());
    await drawn(pageForms(), { context: { canvas: true } });
    cleanup();
    arriveAt(freshPage());
    await drawn(pageForms(null), { context: { canvas: true } });

    expect(heard).toEqual([]);
  });
});

describe("onFormSent", () => {
  it("hands the listener each accepted send's detail and form, until stopped", async () => {
    const calls: [FormSentDetail, HTMLFormElement][] = [];
    const stop = onFormSent((detail, sentForm) => {
      calls.push([detail, sentForm]);
    });
    const drawnForm = await drawn(
      pageForms({ kind: "go", location: "#form-f1-sent", sent: true })
    );
    await send(drawnForm);
    stop();
    await send(drawnForm);

    // The second send was heard on the page, and not by the stopped listener.
    expect(heard).toHaveLength(2);
    expect(calls).toEqual([[PICKED_DETAIL, drawnForm]]);
  });
});
